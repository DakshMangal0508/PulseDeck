const nativeApiBase = (() => {
  try {
    if (!window.localStorage.getItem('pulsedeck-mobile-proxy-key')) return '';
    return window.localStorage.getItem('pulsedeck-native-api-base') || '';
  } catch { return ''; }
})();
const configuredApiBase = (nativeApiBase || import.meta.env.VITE_API_BASE_URL || '').trim().replace(/\/+$/, '');
const isTauriDesktop = window.location.hostname === 'tauri.localhost' || window.location.protocol === 'tauri:';
export const API_BASE = configuredApiBase || (isTauriDesktop
  ? 'http://127.0.0.1:8000'
  : `${window.location.protocol}//${window.location.hostname}:8000`);
export function isDocumentVisible() {
  return document.visibilityState !== 'hidden' && window.__pulsedeckAppVisible !== false;
}
const TOKEN_KEY = 'pulsedeck-api-token';
const USERNAME_KEY = 'pulsedeck-account-username';
const PHONE_PROXY_KEY = 'pulsedeck-mobile-proxy-key';

export function withPhoneProxyKey(headers = {}) {
  try {
    const key = window.localStorage.getItem(PHONE_PROXY_KEY);
    return key ? { ...headers, 'X-PulseDeck-Local-Proxy': key } : headers;
  } catch {
    return headers;
  }
}

function notifyNativeSession(event, token = '', username = '') {
  try {
    window.PulseDeckNative?.postMessage(JSON.stringify({ event, token, username }));
  } catch { /* The browser and desktop app do not install the mobile bridge. */ }
}

export function notifyNativeDashboardConnection(connected, message = '') {
  try {
    window.PulseDeckNative?.postMessage(JSON.stringify({
      event: 'dashboard_connection',
      connected: Boolean(connected),
      message: String(message).slice(0, 180),
    }));
  } catch { /* The browser and desktop app do not install the mobile bridge. */ }
}

export function notifyNativePhoneSettings(available, workspaceCount = 0, layoutCount = 0, message = '') {
  try {
    window.PulseDeckNative?.postMessage(JSON.stringify({
      event: 'phone_settings_sync',
      available: Boolean(available),
      workspaceCount: Math.max(0, Number(workspaceCount) || 0),
      layoutCount: Math.max(0, Number(layoutCount) || 0),
      message: String(message).slice(0, 160),
    }));
  } catch { /* The browser and desktop app do not install the mobile bridge. */ }
}

export function getApiToken() {
  try {
    return window.localStorage.getItem(TOKEN_KEY) || window.sessionStorage.getItem(TOKEN_KEY) || '';
  } catch {
    return '';
  }
}

export function saveApiToken(token, remember = true) {
  try {
    if (remember) {
      window.localStorage.setItem(TOKEN_KEY, token.trim());
      window.sessionStorage.removeItem(TOKEN_KEY);
    } else {
      window.localStorage.removeItem(TOKEN_KEY);
      window.sessionStorage.setItem(TOKEN_KEY, token.trim());
    }
  } catch {
    // The session still works in browsers where local storage is disabled.
  }
}

export function saveAccountSession(token, username, remember = true) {
  saveApiToken(token, remember);
  try {
    const storage = remember ? window.localStorage : window.sessionStorage;
    const otherStorage = remember ? window.sessionStorage : window.localStorage;
    storage.setItem(USERNAME_KEY, username);
    otherStorage.removeItem(USERNAME_KEY);
  } catch { /* The session still works if local storage is unavailable. */ }
  notifyNativeSession('signed_in', token.trim(), username);
}

export function getAccountUsername() {
  try {
    return window.localStorage.getItem(USERNAME_KEY) || window.sessionStorage.getItem(USERNAME_KEY) || '';
  } catch {
    return '';
  }
}

export function updateAccountUsername(username) {
  try {
    const storage = window.localStorage.getItem(TOKEN_KEY) ? window.localStorage : window.sessionStorage;
    storage.setItem(USERNAME_KEY, username);
  } catch { /* The active session remains valid when storage is unavailable. */ }
}

export function clearAccountSession() {
  try {
    window.localStorage.removeItem(TOKEN_KEY);
    window.localStorage.removeItem(USERNAME_KEY);
    window.sessionStorage.removeItem(TOKEN_KEY);
    window.sessionStorage.removeItem(USERNAME_KEY);
  } catch { /* Keep the in-memory logout state if local storage is unavailable. */ }
  notifyNativeSession('signed_out');
}

export async function authRequest(endpoint, body) {
  let response;
  try {
    response = await fetch(`${API_BASE}${endpoint}`, {
      method: body ? 'POST' : 'GET',
      headers: withPhoneProxyKey(body ? { 'Content-Type': 'application/json' } : {}),
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
  } catch (error) {
    if (error instanceof TypeError) {
      throw new Error(`Could not reach the PulseDeck backend at ${API_BASE}. Check the backend address, that the host is online, and that its CORS settings allow this page.`);
    }
    throw error;
  }
  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    const error = new Error(data.detail || `Request failed (${response.status})`);
    error.status = response.status;
    throw error;
  }
  return data;
}

export async function apiRequest(endpoint, { method = 'GET', body, timeoutMs = 8000 } = {}) {
  const token = getApiToken();
  if (!token) throw new Error('Sign in to control this PC');

  const controller = new AbortController();
  const timeout = window.setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetch(`${API_BASE}${endpoint}`, {
      method,
      headers: withPhoneProxyKey({ 'X-API-Token': token, ...(body ? { 'Content-Type': 'application/json' } : {}) }),
      ...(body ? { body: JSON.stringify(body) } : {}),
      signal: controller.signal,
    });
    if (!response.ok) {
      let message = `Request failed (${response.status})`;
      try {
        const data = await response.json();
        if (data.detail) message = data.detail;
      } catch { /* Keep the status message. */ }
      const error = new Error(message);
      error.status = response.status;
      throw error;
    }
    return await response.json();
  } catch (error) {
    if (error.name === 'AbortError') throw new Error('Host request timed out');
    throw error;
  } finally {
    window.clearTimeout(timeout);
  }
}

export async function streamRequest(endpoint, onMessage, signal) {
  const token = getApiToken();
  if (!token) throw new Error('Sign in to control this PC');
  const controller = new AbortController();
  const abortStream = () => controller.abort();
  if (signal?.aborted) controller.abort();
  else signal?.addEventListener('abort', abortStream, { once: true });
  let reader;
  let connectTimer;
  try {
    connectTimer = window.setTimeout(() => controller.abort(), 8000);
    const response = await fetch(`${API_BASE}${endpoint}`, {
      headers: withPhoneProxyKey({ 'X-API-Token': token, Accept: 'text/event-stream' }),
      cache: 'no-store',
      signal: controller.signal,
    });
    window.clearTimeout(connectTimer);
    connectTimer = null;
    if (!response.ok || !response.body) {
      const data = await response.json().catch(() => ({}));
      throw new Error(data.detail || `Live connection failed (${response.status})`);
    }
    reader = response.body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';
    const dispatchEvent = (frame) => {
      let eventName = 'message';
      const dataLines = [];
      for (const line of frame.split(/\r?\n/)) {
        if (!line || line.startsWith(':')) continue;
        if (line.startsWith('event:')) eventName = line.slice(6).trimStart() || 'message';
        else if (line.startsWith('data:')) dataLines.push(line.slice(5).replace(/^ /, ''));
      }
      if (dataLines.length) onMessage(JSON.parse(dataLines.join('\n')), eventName);
    };
    while (true) {
      let idleTimer;
      const idleTimeout = new Promise((_, reject) => {
        idleTimer = window.setTimeout(() => {
          controller.abort();
          reject(new Error('Live status stream stalled'));
        }, 15000);
      });
      let chunk;
      try {
        chunk = await Promise.race([reader.read(), idleTimeout]);
      } finally {
        window.clearTimeout(idleTimer);
      }
      const { value, done } = chunk;
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      let boundary;
      while ((boundary = /\r?\n\r?\n/.exec(buffer))) {
        dispatchEvent(buffer.slice(0, boundary.index));
        buffer = buffer.slice(boundary.index + boundary[0].length);
      }
    }
  } finally {
    if (connectTimer) window.clearTimeout(connectTimer);
    signal?.removeEventListener('abort', abortStream);
    if (reader) {
      if (controller.signal.aborted) reader.cancel().catch(() => {});
      reader.releaseLock();
    }
  }
}
