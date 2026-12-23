import React, { lazy, Suspense, useState, useEffect, useRef } from 'react';
import { AnimatePresence, MotionConfig, motion } from 'motion/react';
import PulseDeckMark from './PulseDeckMark.jsx';
import AppearancePopover from './AppearancePopover.jsx';
import { loadAppearance, normalizeAppearance, saveAppearance } from './appearance.js';
import SpringButton from './SpringButton.jsx';
import { API_BASE, apiRequest, clearAccountSession, getApiToken, isDocumentVisible, notifyNativeDashboardConnection, notifyNativePhoneSettings, streamRequest, withPhoneProxyKey } from './api.js';
import PROFILES from './profiles.js';
import TouchVolumePill from './VolumeControl.jsx';
import SportsScores from './SportsScores.jsx';
import {
  Activity, ArrowDown, ArrowUp, Battery, Bluetooth, CalendarDays, Check, ChevronRight, Clock3, GripVertical, LoaderCircle,
  MoreHorizontal, Palette, Pause, Play, Plus, RefreshCw, Shapes, SkipBack, SkipForward,
  Volume2, Wifi, Smartphone, Pencil, Trash2, X, Save, Music2, UserRound, Copy,
  Globe2, Code2, Folder, FileText, House, Minus, Square,
} from 'lucide-react';
import {
  ArrowClockwise, ArrowCounterClockwise, Check as PhosphorCheck, CircleHalf,
  ClipboardText, Copy as PhosphorCopy, Crop as PhosphorCrop, Eye as PhosphorEye,
  GameController, GitBranch as PhosphorGitBranch, Lightning, LockKey, SlidersHorizontal,
  Sparkle, SpeakerHigh, Stack, Sun as PhosphorSun, TerminalWindow, VideoCamera,
} from '@phosphor-icons/react';

const QRCodeSVG = lazy(() => import('qrcode.react').then(({ QRCodeSVG: Component }) => ({ default: Component })));

function setIfJsonChanged(setter, next) {
  const serialized = JSON.stringify(next);
  setter((current) => JSON.stringify(current) === serialized ? current : next);
}

function acceptPhoneDashboardRevision(revisionRef, candidate) {
  if (!candidate || typeof candidate.instance_id !== 'string'
    || typeof candidate.generation !== 'string' || !Number.isInteger(candidate.revision)) return true;
  const current = revisionRef.current;
  const generationOrder = !current.generation || candidate.generation > current.generation
    ? 1 : candidate.generation < current.generation ? -1 : 0;
  if (generationOrder < 0) return false;
  if (generationOrder === 0 && candidate.instance_id !== current.instance_id
    && candidate.instance_id < current.instance_id) return false;
  if (candidate.instance_id === current.instance_id && candidate.revision < current.revision) return false;
  revisionRef.current = candidate;
  return true;
}

const LAUNCHER_APPS = [
  { id: 'spotify', label: 'Spotify', Icon: Music2 },
  { id: 'chrome', label: 'Chrome', Icon: Globe2 },
  { id: 'edge', label: 'Edge', Icon: Globe2 },
  { id: 'vscode', label: 'VS Code', Icon: Code2 },
  { id: 'explorer', label: 'Explorer', Icon: Folder },
  { id: 'notepad', label: 'Notepad', Icon: FileText },
];
const DEFAULT_LAUNCHER_APP_IDS = ['spotify', 'chrome', 'vscode', 'explorer', 'notepad'];
function loadLauncherAppsByProfile() {
  const clean = (value) => Array.isArray(value)
    ? value.filter((id, index) => typeof id === 'string' && value.indexOf(id) === index)
    : null;
  try {
    const saved = JSON.parse(window.localStorage.getItem('pulsedeck-launcher-apps-by-profile') || 'null');
    if (saved && typeof saved === 'object' && !Array.isArray(saved)) {
      return Object.fromEntries(Object.entries(saved).map(([profile, apps]) => [profile, clean(apps) || DEFAULT_LAUNCHER_APP_IDS]));
    }
    const legacy = clean(JSON.parse(window.localStorage.getItem('pulsedeck-launcher-apps') || 'null'));
    if (legacy) {
      const profile = window.localStorage.getItem('pulsedeck-mobile-profile') || 'windows';
      return { [profile]: legacy };
    }
  } catch {}
  return {};
}
const SAFE_SHORTCUTS = [
  ['alt+f10', 'Alt + F10'], ['alt+r', 'Alt + R'], ['f15', 'F15'],
  ['windows+print screen', 'Windows + Print Screen'], ['windows+l', 'Windows + L'],
  ['shift+m', 'Shift + M'], ['m', 'M'], ['r', 'R'], ['v', 'V'],
  ['ctrl+shift+c', 'Ctrl + Shift + C'], ['ctrl+shift+v', 'Ctrl + Shift + V'],
  ['ctrl+`', 'Ctrl + `'], ['ctrl+z', 'Ctrl + Z'], ['ctrl+shift+z', 'Ctrl + Shift + Z'],
  ['ctrl+shift+g', 'Ctrl + Shift + G'], ['ctrl+shift+p', 'Ctrl + Shift + P'], ['ctrl+s', 'Ctrl + S'],
  ['duck_spotify', 'Duck Spotify to 15%'],
];
function formatShortcutLabel(shortcut) {
  const formatKey = (part) => part === 'windows' ? 'Win' : part === 'ctrl' ? 'Ctrl' : part.charAt(0).toUpperCase() + part.slice(1);
  return SAFE_SHORTCUTS.find(([value]) => value === shortcut)?.[1]
    || shortcut.split(',').map((chord) => chord.trim().split('+').map(formatKey).join(' + ')).join(' → ');
}

function hydrateProfiles(saved) {
  const defaults = Object.values(PROFILES);
  if (!Array.isArray(saved)) return defaults;
  const savedById = new Map(saved.filter((item) => item && typeof item.id === 'string').map((item) => [item.id, item]));
  const merged = defaults.map((base) => {
    const custom = savedById.get(base.id);
    savedById.delete(base.id);
    if (!custom) return base;
    const customMacros = Array.isArray(custom.macros) ? custom.macros : [];
    return { ...base, ...custom, icon: base.icon, macros: customMacros.map((macro) => ({
      ...base.macros.find((item) => item.id === macro.id), ...macro,
      icon: base.macros.find((item) => item.id === macro.id)?.icon || Shapes,
    })) };
  });
  savedById.forEach((item) => {
    if (!item || typeof item.label !== 'string' || !Array.isArray(item.macros)) return;
    merged.push({ ...item, icon: Shapes, macros: item.macros.map((macro) => ({ ...macro, icon: Shapes })) });
  });
  return merged;
}

function serializeWorkspaceProfiles(profiles) {
  return profiles.map((item) => ({
    id: item.id,
    label: item.label,
    app: item.app || '',
    matchApps: Array.isArray(item.matchApps) ? item.matchApps : [],
    macros: (item.macros || []).map((macro) => ({
      id: macro.id,
      label: macro.label,
      sub: macro.sub || '',
      shortcut: macro.shortcut || '',
      color: macro.color || '',
      bg: macro.bg || '',
    })),
  }));
}

function loadProfiles() {
  try { return hydrateProfiles(JSON.parse(window.localStorage.getItem('pulsedeck-profiles') || 'null')); }
  catch { return hydrateProfiles(null); }
}

const PHOSPHOR_PROFILE_ICONS = {
  windows: Globe2,
  gaming: GameController,
  photo: SlidersHorizontal,
  dev: TerminalWindow,
};
const PHOSPHOR_MACRO_ICONS = {
  clip_60s: VideoCamera,
  audio_duck: SpeakerHigh,
  nvidia_overlay: Lightning,
  screenshot: PhosphorEye,
  lock_pc: LockKey,
  lr_radial: PhosphorSun,
  lr_linear: Stack,
  lr_crop: PhosphorCrop,
  lr_bw: CircleHalf,
  lr_copy: PhosphorCopy,
  lr_paste: ClipboardText,
  dev_term: TerminalWindow,
  dev_undo: ArrowCounterClockwise,
  dev_redo: ArrowClockwise,
  dev_git: PhosphorGitBranch,
  dev_cmd: Sparkle,
  dev_save: PhosphorCheck,
};

const MOBILE_SECTIONS = [
  ['player', 'Music'], ['clock', 'Clock'], ['timer', 'Focus timer'], ['checklist', 'Checklist'], ['notes', 'Notes'], ['volume', 'Volume'],
  ['shortcuts', 'Shortcuts'], ['apps', 'Apps'], ['obs', 'OBS'], ['home_assistant', 'Home Assistant'], ['mqtt', 'MQTT'], ['custom_actions', 'Custom actions'], ['discord', 'Discord'],
];
const DEFAULT_MOBILE_SECTIONS = ['player', 'clock', 'volume', 'shortcuts', 'apps'];
const ALL_PHONE_WIDGET_IDS = MOBILE_SECTIONS.map(([id]) => id);
const PHONE_GRID_COLUMNS = 12;
const PHONE_GRID_ROWS = 6;
const PHONE_GRID_WIDTHS = [3, 4, 6, 8, 12];
const DEFAULT_WIDGET_SIZE = {
  // A balanced 12 by 6 landscape deck: media and volume at left, clock in
  // the center, and quick actions at right. Explicit coordinates keep the
  // default page inside the phone viewport instead of relying on auto-flow.
  player: { w: 6, h: 3, x: 0, y: 0 },
  clock: { w: 3, h: 6, x: 6, y: 0 },
  volume: { w: 6, h: 3, x: 0, y: 3 },
  shortcuts: { w: 3, h: 3, x: 9, y: 0 },
  apps: { w: 3, h: 3, x: 9, y: 3 },
  timer: { w: 4, h: 3 }, checklist: { w: 4, h: 3 }, notes: { w: 6, h: 3 },
  obs: { w: 6, h: 3 }, home_assistant: { w: 6, h: 3 }, mqtt: { w: 6, h: 3 },
  custom_actions: { w: 6, h: 3 }, discord: { w: 6, h: 3 },
};
const LEGACY_WIDGET_SIZE = { player: { w: 12, h: 8 }, clock: { w: 12, h: 5 }, timer: { w: 6, h: 10 }, checklist: { w: 6, h: 10 }, notes: { w: 12, h: 12 }, volume: { w: 12, h: 12 }, shortcuts: { w: 12, h: 16 }, apps: { w: 12, h: 8 }, obs: { w: 12, h: 16 }, home_assistant: { w: 12, h: 16 }, mqtt: { w: 12, h: 12 }, custom_actions: { w: 12, h: 12 }, discord: { w: 12, h: 8 } };
function normalizeWidgetPlacement(id, saved, allowControl = false) {
  const base = DEFAULT_WIDGET_SIZE[id] || { w: 6, h: 2 };
  const legacy = LEGACY_WIDGET_SIZE[id] || { w: 12, h: 8 };
  const hasCoordinates = Number.isInteger(Number(saved?.x)) && saved?.x !== null && Number.isInteger(Number(saved?.y)) && saved?.y !== null;
  const savedWidth = Number(saved?.w);
  const savedHeight = Number(saved?.h);
  const width = !hasCoordinates && savedWidth === legacy.w ? base.w : Number.isInteger(savedWidth) ? Math.max(3, Math.min(PHONE_GRID_COLUMNS, savedWidth)) : base.w;
  const height = !hasCoordinates && savedHeight === legacy.h ? base.h : Math.min(PHONE_GRID_ROWS, Math.max(1, savedHeight > PHONE_GRID_ROWS ? Math.ceil(savedHeight / 3) : savedHeight || base.h));
  return { w: width, h: height, ...(hasCoordinates ? { x: Math.max(0, Math.min(PHONE_GRID_COLUMNS - width, Number(saved.x))), y: Math.max(0, Math.min(PHONE_GRID_ROWS - height, Number(saved.y))) } : {}), ...(allowControl ? { allow_control: saved?.allow_control === true } : {}) };
}
const PHONE_PAGE_TEMPLATES = [
  { id: 'home', name: 'Home', visible: DEFAULT_MOBILE_SECTIONS, order: DEFAULT_MOBILE_SECTIONS },
  { id: 'music', name: 'Music', visible: ['player', 'volume', 'clock'], order: ['player', 'volume', 'clock', ...DEFAULT_MOBILE_SECTIONS.filter((id) => !['player', 'volume', 'clock'].includes(id))] },
  { id: 'stream', name: 'Stream deck', visible: ['shortcuts', 'apps', 'obs', 'home_assistant', 'mqtt', 'custom_actions', 'discord', 'volume'], order: ['shortcuts', 'apps', 'obs', 'home_assistant', 'mqtt', 'custom_actions', 'discord', 'volume', ...DEFAULT_MOBILE_SECTIONS.filter((id) => !['shortcuts', 'apps', 'volume'].includes(id))] },
  { id: 'gaming', name: 'Gaming', visible: ['player', 'volume', 'shortcuts', 'apps', 'discord'], order: ['player', 'volume', 'shortcuts', 'apps', 'discord', 'clock', 'obs', 'home_assistant', 'mqtt', 'custom_actions'] },
  { id: 'smart-home', name: 'Smart home', visible: ['home_assistant', 'clock', 'shortcuts'], order: ['home_assistant', 'clock', 'shortcuts', 'player', 'volume', 'apps', 'obs', 'mqtt', 'custom_actions', 'discord'] },
  { id: 'productivity', name: 'Productivity', visible: ['clock', 'shortcuts', 'apps', 'player'], order: ['clock', 'shortcuts', 'apps', 'player', 'volume', 'obs', 'home_assistant', 'mqtt', 'custom_actions', 'discord'] },
  { id: 'creator', name: 'Creator', visible: ['player', 'volume', 'obs', 'shortcuts', 'apps'], order: ['obs', 'player', 'volume', 'shortcuts', 'apps', 'clock', 'home_assistant', 'mqtt', 'custom_actions', 'discord'] },
  { id: 'focus', name: 'Focus', visible: ['timer', 'notes', 'shortcuts', 'clock'], order: ['timer', 'notes', 'shortcuts', 'clock', 'player', 'checklist', 'volume', 'apps', 'obs', 'home_assistant', 'mqtt', 'custom_actions', 'discord'] },
  { id: 'daily', name: 'Daily', visible: ['clock', 'checklist', 'timer', 'notes'], order: ['clock', 'checklist', 'timer', 'notes', 'shortcuts', 'apps', 'player', 'volume', 'obs', 'home_assistant', 'mqtt', 'custom_actions', 'discord'] },
];
const DEFAULT_PHONE_PAGES = [{ id: 'home', name: 'Home', order: DEFAULT_MOBILE_SECTIONS, visible: DEFAULT_MOBILE_SECTIONS }];
const MOBILE_LAYOUT_PRESETS = [
  { id: 'music', label: 'Music', visible: ['player', 'volume', 'apps', 'shortcuts'], order: ['player', 'volume', 'apps', 'shortcuts', 'clock'] },
  { id: 'gaming', label: 'Gaming', visible: ['volume', 'shortcuts', 'apps', 'obs', 'home_assistant', 'mqtt', 'custom_actions', 'discord', 'player'], order: ['volume', 'shortcuts', 'apps', 'obs', 'home_assistant', 'mqtt', 'custom_actions', 'discord', 'player', 'clock'] },
  { id: 'quick', label: 'Quick controls', visible: ['player', 'shortcuts', 'volume'], order: ['player', 'shortcuts', 'volume', 'apps', 'clock'] },
  { id: 'creator', label: 'Creator', visible: ['player', 'volume', 'obs', 'shortcuts', 'apps'], order: ['obs', 'player', 'volume', 'shortcuts', 'apps', 'clock'] },
  { id: 'smart-home', label: 'Smart home', visible: ['home_assistant', 'clock', 'shortcuts'], order: ['home_assistant', 'clock', 'shortcuts', 'apps', 'player', 'volume'] },
  { id: 'productivity', label: 'Productivity', visible: ['clock', 'shortcuts', 'apps', 'player'], order: ['clock', 'shortcuts', 'apps', 'player', 'volume'] },
  { id: 'focus', label: 'Focus', visible: ['timer', 'notes', 'shortcuts', 'clock'], order: ['timer', 'notes', 'shortcuts', 'clock', 'player', 'checklist'] },
  { id: 'daily', label: 'Daily', visible: ['clock', 'checklist', 'timer', 'notes'], order: ['clock', 'checklist', 'timer', 'notes', 'shortcuts', 'apps'] },
];
function normalizeMobileLayout(layout) {
  const order = Array.isArray(layout?.order)
    ? [...new Set(layout.order.filter((id) => MOBILE_SECTIONS.some(([section]) => section === id)))]
    : [];
  const completeOrder = [...order, ...ALL_PHONE_WIDGET_IDS.filter((id) => !order.includes(id))];
  const visible = Array.isArray(layout?.visible)
    ? [...new Set(layout.visible.filter((id) => completeOrder.includes(id)))]
    : DEFAULT_MOBILE_SECTIONS;
  const normalizedPages = Array.isArray(layout?.pages) && layout.pages.length
    ? layout.pages.filter((page) => page && typeof page.id === 'string').slice(0, 48).map((page, index) => {
      const pageOrder = Array.isArray(page.order) ? [...new Set(page.order.filter((id) => MOBILE_SECTIONS.some(([section]) => section === id)))] : completeOrder;
      const fullPageOrder = [...pageOrder, ...ALL_PHONE_WIDGET_IDS.filter((id) => !pageOrder.includes(id))];
      const orientationOrder = (savedOrder) => {
        const clean = Array.isArray(savedOrder) ? [...new Set(savedOrder.filter((id) => MOBILE_SECTIONS.some(([section]) => section === id)))] : fullPageOrder;
        return [...clean, ...ALL_PHONE_WIDGET_IDS.filter((id) => !clean.includes(id))];
      };
      const pageVisible = Array.isArray(page.visible)
        ? [...new Set(page.visible.filter((id) => fullPageOrder.includes(id)))]
        : DEFAULT_MOBILE_SECTIONS;
      const normalizePlacements = (savedPlacements) => Object.fromEntries(MOBILE_SECTIONS.map(([id]) => {
        const saved = savedPlacements?.[id] || page.placements?.[id] || DEFAULT_WIDGET_SIZE[id] || { w: 12, h: 8 };
        return [id, normalizeWidgetPlacement(id, saved)];
      }));
      return {
        id: page.id,
        name: typeof page.name === 'string' ? page.name.slice(0, 32) : `Page ${index + 1}`,
        shown: page.shown !== false,
        order: fullPageOrder,
        landscape_order: orientationOrder(page.landscape_order || page.portrait_order),
        visible: pageVisible.length ? pageVisible : DEFAULT_MOBILE_SECTIONS,
        placements: Object.fromEntries(MOBILE_SECTIONS.map(([id]) => {
          const saved = page.placements?.[id] || DEFAULT_WIDGET_SIZE[id] || { w: 12, h: 8 };
          return [id, normalizeWidgetPlacement(id, saved, true)];
        })),
        landscape_placements: normalizePlacements(page.landscape_placements || page.portrait_placements),
      };
    })
    : DEFAULT_PHONE_PAGES.map((page) => ({ ...page, shown: true, order: completeOrder, visible: visible.length ? visible : DEFAULT_MOBILE_SECTIONS, placements: DEFAULT_WIDGET_SIZE, landscape_placements: DEFAULT_WIDGET_SIZE }));
  const activePage = normalizedPages.some((page) => page.id === layout?.active_page) ? layout.active_page : normalizedPages[0].id;
  const selected = normalizedPages.find((page) => page.id === activePage) || normalizedPages[0];
  const homePage = normalizedPages.some((page) => page.id === layout?.home_page && page.shown) ? layout.home_page : normalizedPages.find((page) => page.shown)?.id || normalizedPages[0].id;
  const returnHomeAfter = Number(layout?.return_home_after_seconds);
  return {
    order: selected.order,
    visible: selected.visible,
    pages: normalizedPages,
    active_page: activePage,
    home_page: homePage,
    return_home_after_seconds: [0, 30, 60, 90, 120, 300].includes(returnHomeAfter) ? returnHomeAfter : 0,
  };
}
function resolvePhoneGridPlacements(page, orientation, priorityId = '') {
  const saved = page?.[`${orientation}_placements`] || page?.placements || {};
  const order = page?.[`${orientation}_order`] || page?.order || ALL_PHONE_WIDGET_IDS;
  const ids = [...new Set([...(priorityId ? [priorityId] : []), ...order.filter((id) => page?.visible?.includes(id))])];
  const occupied = Array.from({ length: PHONE_GRID_ROWS }, () => Array(PHONE_GRID_COLUMNS).fill(false));
  const placements = {};
  const fits = (x, y, w, h) => x >= 0 && y >= 0 && x + w <= PHONE_GRID_COLUMNS && y + h <= PHONE_GRID_ROWS
    && Array.from({ length: h }, (_, row) => Array.from({ length: w }, (_, col) => occupied[y + row]?.[x + col] !== true).every(Boolean)).every(Boolean);
  const reserve = (x, y, w, h) => { for (let row = y; row < y + h; row += 1) { occupied[row] ||= Array(PHONE_GRID_COLUMNS).fill(false); for (let col = x; col < x + w; col += 1) occupied[row][col] = true; } };
  ids.forEach((widgetId) => {
    const base = DEFAULT_WIDGET_SIZE[widgetId] || { w: 6, h: 2 };
    const placement = saved[widgetId] || base;
    const w = Math.min(PHONE_GRID_COLUMNS, Math.max(3, Number(placement.w) || base.w));
    const h = Math.min(PHONE_GRID_ROWS, Math.max(1, Number(placement.h) || base.h));
    let resolvedWidth = w;
    let resolvedHeight = h;
    const findPosition = (width, height) => {
      if (Number.isInteger(placement.x) && Number.isInteger(placement.y) && fits(placement.x, placement.y, width, height)) return { x: placement.x, y: placement.y };
      for (let y = 0; y <= PHONE_GRID_ROWS - height; y += 1) {
        for (let x = 0; x <= PHONE_GRID_COLUMNS - width; x += 1) if (fits(x, y, width, height)) return { x, y };
      }
      return null;
    };
    let position = findPosition(w, h);
    if (!position) {
      for (let height = h; height >= 1 && !position; height -= 1) {
        const widths = [w, ...PHONE_GRID_WIDTHS.filter((width) => width < w).sort((a, b) => b - a)];
        for (const width of widths) {
          position = findPosition(width, height);
          if (position) { resolvedWidth = width; resolvedHeight = height; break; }
        }
      }
    }
    if (!position) { placements[widgetId] = { ...placement, w: resolvedWidth, h: resolvedHeight, overflow: true }; return; }
    reserve(position.x, position.y, resolvedWidth, resolvedHeight);
    placements[widgetId] = { ...placement, ...position, w: resolvedWidth, h: resolvedHeight };
  });
  return placements;
}
function getWidgetPlacement(page, id, orientation) {
  const resolved = resolvePhoneGridPlacements(page, orientation);
  return resolved[id]
    || page?.[`${orientation}_placements`]?.[id]
    || page?.placements?.[id]
    || DEFAULT_WIDGET_SIZE[id]
    || { w: 6, h: 2, x: 0, y: 0 };
}
function getPhonePageLabel(page, pages) {
  const matchingPages = pages.filter((item) => item.name.trim().toLowerCase() === page.name.trim().toLowerCase());
  if (matchingPages.length < 2) return page.name || 'Untitled page';
  return `${page.name || 'Untitled page'} ${matchingPages.findIndex((item) => item.id === page.id) + 1}`;
}
function updateWidgetPlacement(page, id, orientation, changes) {
  const key = `${orientation}_placements`;
  const next = {
    ...page,
    [key]: {
      ...(page[key] || {}),
      [id]: { ...getWidgetPlacement(page, id, orientation), ...changes },
    },
  };
  const resolved = resolvePhoneGridPlacements(next, orientation, id);
  return { ...next, [key]: { ...next[key], ...Object.fromEntries(Object.entries(resolved).map(([widgetId, placement]) => [widgetId, { ...next[key]?.[widgetId], x: placement.x, y: placement.y }])) } };
}
function loadMobileLayouts() {
  try {
    const saved = JSON.parse(window.localStorage.getItem('pulsedeck-mobile-layouts') || 'null');
    if (saved && typeof saved === 'object' && !Array.isArray(saved)) {
      return Object.fromEntries(Object.entries(saved).map(([id, layout]) => [id, normalizeMobileLayout(layout)]));
    }
  } catch {}
  // Migrate the original single phone layout to the workspace that was active.
  try {
    const visible = JSON.parse(window.localStorage.getItem('pulsedeck-mobile-sections') || 'null');
    const order = JSON.parse(window.localStorage.getItem('pulsedeck-mobile-section-order') || 'null');
    const profile = window.localStorage.getItem('pulsedeck-mobile-profile') || 'windows';
    if (Array.isArray(visible) || Array.isArray(order)) {
      return { [profile]: normalizeMobileLayout({ visible, order: Array.isArray(order) ? order : visible }) };
    }
  } catch {}
  return {};
}

function LocalTimePane({ style, canvasProps, resizeControls, showFocusControls = false }) {
  const [now, setNow] = useState(() => new Date());
  const [focusSeconds, setFocusSeconds] = useState(25 * 60);
  const [focusRunning, setFocusRunning] = useState(false);
  useEffect(() => {
    const timer = window.setInterval(() => setNow(new Date()), 1000);
    return () => window.clearInterval(timer);
  }, []);
  useEffect(() => {
    if (!focusRunning) return undefined;
    const timer = window.setInterval(() => setFocusSeconds((remaining) => Math.max(0, remaining - 1)), 1000);
    return () => window.clearInterval(timer);
  }, [focusRunning]);
  useEffect(() => {
    if (focusRunning && focusSeconds === 0) setFocusRunning(false);
  }, [focusRunning, focusSeconds]);
  const time = new Intl.DateTimeFormat(undefined, { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(now);
  const seconds = new Intl.DateTimeFormat(undefined, { second: '2-digit' }).format(now);
  const date = new Intl.DateTimeFormat(undefined, { weekday: 'long', month: 'short', day: 'numeric' }).format(now);
  const focusLabel = `${String(Math.floor(focusSeconds / 60)).padStart(2, '0')}:${String(focusSeconds % 60).padStart(2, '0')}`;
  const clockSweep = focusRunning || focusSeconds < 25 * 60 ? ((25 * 60 - focusSeconds) / (25 * 60)) * 360 : now.getSeconds() * 6;

  return (
    <aside className="time-pane surface-card" aria-label="Local date and time" style={style} {...canvasProps}>
      {resizeControls}
      <div className="time-pane-label"><span className="section-icon icon-cyan time-pane-header-icon"><Clock3 className="h-4 w-4" /></span><span>LOCAL TIME</span></div>
      <div className="time-center">
        <div className={`clock-orbit${focusRunning ? ' is-focus-running' : ''}`} style={{ '--clock-sweep': `${clockSweep}deg` }}>
          <div className="time-readout" aria-live="off">
            <span>{time}</span>
            <span key={seconds} className="time-seconds">:{seconds}</span>
          </div>
        </div>
        <div className="time-period">{focusRunning ? 'FOCUS SESSION' : focusSeconds === 0 ? 'SESSION COMPLETE' : '24-HOUR FORMAT'}</div>
      </div>
      <div className="time-date-block">
        <div className="time-rule" />
        <div className="time-date-icon"><CalendarDays className="h-4 w-4" /></div>
        <div className="time-weekday">{date.split(',')[0]}</div>
        <div className="time-date">{date.includes(',') ? date.slice(date.indexOf(',') + 2) : date}</div>
        {showFocusControls && <div className="clock-focus-controls"><span>{focusSeconds === 25 * 60 ? '25 min focus' : focusLabel}</span><button type="button" onClick={() => { if (focusSeconds === 0) setFocusSeconds(25 * 60); setFocusRunning((running) => !running); }} aria-label={focusRunning ? 'Pause focus timer' : 'Start 25 minute focus timer'}>{focusRunning ? <Pause className="h-3.5 w-3.5" /> : <Play className="h-3.5 w-3.5" />}{focusRunning ? 'Pause' : 'Focus'}</button><button type="button" onClick={() => { setFocusRunning(false); setFocusSeconds(25 * 60); }} aria-label="Reset focus timer"><RefreshCw className="h-3.5 w-3.5" /></button></div>}
        <div id="sports-score-slot" />
      </div>
    </aside>
  );
}



function PhoneCanvasResizeGrip({ id, placement, onResize }) {
  const dragRef = useRef(null);
  const finish = (event) => {
    if (dragRef.current?.pointerId === event.pointerId) dragRef.current = null;
    if (event.currentTarget.hasPointerCapture?.(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId);
  };
  return <button type="button" className="phone-canvas-resize-grip" aria-label={`Resize ${id} widget by dragging`} title="Drag to resize" draggable={false}
    onPointerDown={(event) => {
      event.preventDefault();
      event.stopPropagation();
      const card = event.currentTarget.closest('[data-phone-widget]');
      const grid = card?.closest('.deck-layout');
      if (!grid) return;
      const computed = window.getComputedStyle(grid);
      const gapX = Number.parseFloat(computed.columnGap) || 8;
      const gapY = Number.parseFloat(computed.rowGap) || 8;
      const cellWidth = (grid.clientWidth - gapX * (PHONE_GRID_COLUMNS - 1)) / PHONE_GRID_COLUMNS + gapX;
      const cellHeight = (grid.clientHeight - gapY * (PHONE_GRID_ROWS - 1)) / PHONE_GRID_ROWS + gapY;
      dragRef.current = { pointerId: event.pointerId, startX: event.clientX, startY: event.clientY, width: placement.w, height: placement.h, cellWidth, rowStep: cellHeight, lastWidth: placement.w, lastHeight: placement.h };
      event.currentTarget.setPointerCapture(event.pointerId);
    }}
    onPointerMove={(event) => {
      const drag = dragRef.current;
      if (!drag || drag.pointerId !== event.pointerId) return;
      const dx = event.clientX - drag.startX;
      const dy = event.clientY - drag.startY;
      const width = Math.max(3, Math.min(PHONE_GRID_COLUMNS, drag.width + Math.round(dx / drag.cellWidth)));
      const height = Math.max(1, Math.min(PHONE_GRID_ROWS, drag.height + Math.round(dy / drag.rowStep)));
      if (width === drag.lastWidth && height === drag.lastHeight) return;
      drag.lastWidth = width;
      drag.lastHeight = height;
      onResize({ w: width, h: height });
    }}
    onPointerUp={finish}
    onPointerCancel={finish}
    onClick={(event) => { event.preventDefault(); event.stopPropagation(); }}
  />;
}

function PhoneFocusTimer({ storageKey, style, canvasProps, resizeControls }) {
  const [timer, setTimer] = useState({ duration: 25 * 60, seconds: 25 * 60, deadline: 0, loadedKey: '' });
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    let saved = null;
    try { saved = JSON.parse(window.localStorage.getItem(storageKey) || 'null'); } catch {}
    const duration = Number.isFinite(saved?.duration) ? Math.max(60, Math.min(2 * 60 * 60, saved.duration)) : 25 * 60;
    const savedDeadline = Number.isFinite(saved?.deadline) && saved.deadline > 0 ? saved.deadline : 0;
    const deadline = savedDeadline > Date.now() ? savedDeadline : 0;
    const seconds = deadline ? Math.max(0, Math.ceil((deadline - Date.now()) / 1000)) : savedDeadline ? 0 : Number.isFinite(saved?.seconds) ? Math.max(0, Math.min(duration, saved.seconds)) : duration;
    setTimer({ duration, seconds, deadline, loadedKey: storageKey });
    setNow(Date.now());
  }, [storageKey]);
  const running = timer.deadline > 0;
  useEffect(() => {
    if (!running) return undefined;
    const tick = () => setNow(Date.now());
    tick();
    const interval = window.setInterval(tick, 250);
    return () => window.clearInterval(interval);
  }, [running]);
  const remaining = running ? Math.max(0, Math.ceil((timer.deadline - now) / 1000)) : timer.seconds;
  useEffect(() => {
    if (running && remaining === 0) setTimer((current) => ({ ...current, seconds: 0, deadline: 0 }));
  }, [running, remaining]);
  useEffect(() => {
    if (timer.loadedKey !== storageKey) return;
    try { window.localStorage.setItem(storageKey, JSON.stringify({ duration: timer.duration, seconds: remaining, deadline: timer.deadline })); } catch {}
  }, [remaining, storageKey, timer.deadline, timer.duration, timer.loadedKey]);
  const display = `${String(Math.floor(remaining / 60)).padStart(2, '0')}:${String(remaining % 60).padStart(2, '0')}`;
  const choose = (minutes) => setTimer({ duration: minutes * 60, seconds: minutes * 60, deadline: 0, loadedKey: storageKey });
  const toggle = () => setTimer((current) => current.deadline
    ? { ...current, seconds: remaining, deadline: 0 }
    : remaining > 0 ? { ...current, seconds: remaining, deadline: Date.now() + remaining * 1000 } : current);
  const reset = () => setTimer((current) => ({ ...current, seconds: current.duration, deadline: 0 }));
  return <article className="surface-card phone-focus-timer" aria-label="Focus timer" style={style} {...canvasProps}>
    {resizeControls}
    <div className="phone-utility-heading"><span className="section-icon icon-violet"><RefreshCw className="h-4 w-4" /></span><div><h2 className="section-title">Focus timer</h2><p className="section-subtitle">{running ? 'Session in progress' : remaining === 0 ? 'Session complete' : 'Ready when you are'}</p></div></div>
    <div className="phone-timer-readout" role="timer" aria-live="off">{display}</div>
    <div className="phone-timer-controls">
      <div className="phone-timer-presets" aria-label="Timer duration">{[5, 25, 50].map((minutes) => <button type="button" key={minutes} aria-pressed={timer.duration === minutes * 60} onClick={() => choose(minutes)} disabled={running}>{minutes}m</button>)}</div>
      <div className="phone-timer-actions"><button type="button" className="phone-timer-primary" onClick={toggle} disabled={!running && remaining === 0}>{running ? <Pause className="h-4 w-4" /> : <Play className="h-4 w-4" />}{running ? 'Pause' : 'Start'}</button><button type="button" onClick={reset} aria-label="Reset timer"><RefreshCw className="h-4 w-4" /></button></div>
    </div>
  </article>;
}

function PhoneChecklistWidget({ storageKey, style, canvasProps, resizeControls }) {
  const [items, setItems] = useState([]);
  const [draft, setDraft] = useState('');
  const [loadedKey, setLoadedKey] = useState('');
  useEffect(() => {
    let saved = [];
    try { saved = JSON.parse(window.localStorage.getItem(storageKey) || '[]'); } catch {}
    setItems(Array.isArray(saved) ? saved.filter((item) => item && typeof item.id === 'string' && typeof item.label === 'string').slice(0, 12) : []);
    setLoadedKey(storageKey);
  }, [storageKey]);
  useEffect(() => {
    if (loadedKey !== storageKey) return;
    try { window.localStorage.setItem(storageKey, JSON.stringify(items)); } catch {}
  }, [items, loadedKey, storageKey]);
  const addItem = (event) => {
    event.preventDefault();
    const label = draft.trim().slice(0, 48);
    if (!label || items.length >= 12) return;
    setItems((current) => [...current, { id: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`, label, done: false }]);
    setDraft('');
  };
  return <article className="surface-card phone-checklist-widget" aria-label="Checklist" style={style} {...canvasProps}>
    {resizeControls}
    <div className="phone-utility-heading"><span className="section-icon icon-violet"><Check className="h-4 w-4" /></span><div><h2 className="section-title">Checklist</h2><p className="section-subtitle">{items.filter((item) => item.done).length} of {items.length} complete</p></div></div>
    <div className="phone-checklist-items">{items.map((item) => <div className={`phone-checklist-item${item.done ? ' is-done' : ''}`} key={item.id}><label><input type="checkbox" checked={item.done} onChange={() => setItems((current) => current.map((entry) => entry.id === item.id ? { ...entry, done: !entry.done } : entry))} /><span>{item.label}</span></label><button type="button" onClick={() => setItems((current) => current.filter((entry) => entry.id !== item.id))} aria-label={`Remove ${item.label}`}><X className="h-3.5 w-3.5" /></button></div>)}{items.length === 0 && <p className="phone-checklist-empty">Add a few things to keep in reach.</p>}</div>
    <form className="phone-checklist-add" onSubmit={addItem}><input aria-label="New checklist item" placeholder="Add an item" value={draft} maxLength={48} onChange={(event) => setDraft(event.target.value)} disabled={items.length >= 12} /><button type="submit" aria-label="Add checklist item" disabled={!draft.trim() || items.length >= 12}><Plus className="h-4 w-4" /></button></form>
  </article>;
}

function PhoneNotesWidget({ storageKey, style, canvasProps, resizeControls }) {
  const [note, setNote] = useState('');
  const [loadedKey, setLoadedKey] = useState('');
  useEffect(() => {
    try { setNote(window.localStorage.getItem(storageKey) || ''); } catch { setNote(''); }
    setLoadedKey(storageKey);
  }, [storageKey]);
  useEffect(() => {
    if (loadedKey !== storageKey) return;
    try { window.localStorage.setItem(storageKey, note.slice(0, 8000)); } catch {}
  }, [loadedKey, note, storageKey]);
  return <article className="surface-card phone-notes-widget" aria-label="Quick notes" style={style} {...canvasProps}>
    {resizeControls}
    <div className="phone-utility-heading"><span className="section-icon icon-violet"><FileText className="h-4 w-4" /></span><div><h2 className="section-title">Quick notes</h2><p className="section-subtitle">Saved on this phone</p></div><span className="phone-note-count">{note.length}/8000</span></div>
    <textarea aria-label="Write a note" placeholder="Write a quick note..." maxLength={8000} value={note} onChange={(event) => setNote(event.target.value)} />
  </article>;
}

const formatMediaTime = (seconds) => {
  const safeSeconds = Number.isFinite(seconds) ? Math.max(0, Math.floor(seconds)) : 0;
  const minutes = Math.floor(safeSeconds / 60);
  const remainingSeconds = safeSeconds % 60;
  return `${minutes}:${String(remainingSeconds).padStart(2, '0')}`;
};

const WAVEFORM_PEAKS = [0.42, 0.76, 0.58, 1, 0.48, 0.86, 0.62, 0.94, 0.4];
function AudioWaveform({ active }) {
  return (
    <div className={`audio-waveform${active ? ' is-active' : ''}`} aria-hidden="true">
      {WAVEFORM_PEAKS.map((peak, index) => (
        <motion.span
          key={index}
          animate={{ scaleY: active ? [0.16, peak, Math.max(0.24, peak * 0.48), 0.16] : 0.12 }}
          transition={active
            ? { duration: 0.72 + (index % 4) * 0.13, delay: index * 0.045, repeat: Infinity, ease: 'easeInOut' }
            : { type: 'spring', stiffness: 380, damping: 26 }}
          style={{ transformOrigin: '50% 100%' }}
        />
      ))}
    </div>
  );
}

export default function PulseDeck() {
  const isTauriDesktop = Boolean(window.__TAURI__);
  const isMobileCompanion = new URLSearchParams(window.location.search).get('pulsedeckMobile') === '1';
  const isPhonePreview = new URLSearchParams(window.location.search).get('pulsedeckPreview') === '1';
  const showDesktopTools = isTauriDesktop && !isPhonePreview;
  const [phoneConnectionRoute] = useState(() => {
    if (!isMobileCompanion) return '';
    try { return window.localStorage.getItem('pulsedeck-mobile-connection-route') || ''; } catch { return ''; }
  });
  const [phonePreviewDraft, setPhonePreviewDraft] = useState(() => {
    try { return JSON.parse(window.localStorage.getItem('pulsedeck-phone-preview-draft') || 'null'); } catch { return null; }
  });
  const [phonePreviewSelectedWidget, setPhonePreviewSelectedWidget] = useState('');
  const [profiles, setProfiles] = useState(() => (isMobileCompanion ? hydrateProfiles(null) : loadProfiles()));
  const [phoneDashboardSettings, setPhoneDashboardSettings] = useState(() => ({
    layouts: isMobileCompanion ? {} : loadMobileLayouts(),
    launcher_apps: isMobileCompanion ? {} : loadLauncherAppsByProfile(),
    workspaces: isMobileCompanion ? [] : serializeWorkspaceProfiles(profiles),
  }));
  const [phoneDashboardSettingsLoaded, setPhoneDashboardSettingsLoaded] = useState(false);
  const [phoneDashboardStreamActive, setPhoneDashboardStreamActive] = useState(false);
  const [phoneDashboardSettingsAvailable, setPhoneDashboardSettingsAvailable] = useState(false);
  const [phoneDashboardSettingsLoadError, setPhoneDashboardSettingsLoadError] = useState('');
  const [phoneDashboardSettingsDirty, setPhoneDashboardSettingsDirty] = useState(false);
  const [phoneDashboardSaveError, setPhoneDashboardSaveError] = useState('');
  const phonePreviewRef = useRef(null);
  const phonePageImportRef = useRef(null);
  const [selectedPhoneWidgetId, setSelectedPhoneWidgetId] = useState('');
  const [draggingPhoneWidgetId, setDraggingPhoneWidgetId] = useState('');
  const phoneLayoutDragRef = useRef(null);
  const phoneSettingsSaveQueue = useRef(Promise.resolve());
  const phoneDashboardSettingsDirtyRef = useRef(false);
  const phoneDashboardSavedSnapshot = useRef(null);
  const phoneDashboardSettingsRevision = useRef({ instance_id: '', generation: '', revision: -1 });
  const [phoneDashboardSaving, setPhoneDashboardSaving] = useState(false);
  const [obsConfig, setObsConfig] = useState({ enabled: false, host: '127.0.0.1', port: 4455, configured: false });
  const obsConfigDraftDirty = useRef(false);
  const [obsPassword, setObsPassword] = useState('');
  const [obsStatus, setObsStatus] = useState({ enabled: false, configured: false, connected: false, message: 'OBS integration is not configured', scenes: [] });
  const [obsConfigBusy, setObsConfigBusy] = useState(false);
  const [homeAssistantConfig, setHomeAssistantConfig] = useState({ enabled: false, base_url: '', token_configured: false, entities: [] });
  const [homeAssistantToken, setHomeAssistantToken] = useState('');
  const [homeAssistantEntitiesText, setHomeAssistantEntitiesText] = useState('');
  const [homeAssistantEntities, setHomeAssistantEntities] = useState([]);
  const [homeAssistantEntitySearch, setHomeAssistantEntitySearch] = useState('');
  const [homeAssistantSettingsLoaded, setHomeAssistantSettingsLoaded] = useState(false);
  const [homeAssistantStatus, setHomeAssistantStatus] = useState({ enabled: false, configured: false, connected: false, message: 'Home Assistant is not configured', entities: [] });
  const [homeAssistantConfigBusy, setHomeAssistantConfigBusy] = useState(false);
  const [mqttConfig, setMqttConfig] = useState({ enabled: false, host: '', port: 1883, username: '', password_configured: false, tls: false, actions: [] });
  const [mqttPassword, setMqttPassword] = useState('');
  const [mqttActionsDraft, setMqttActionsDraft] = useState([]);
  const [mqttSettingsLoaded, setMqttSettingsLoaded] = useState(false);
  const [mqttStatus, setMqttStatus] = useState({ enabled: false, configured: false, connected: false, message: 'MQTT is not configured', actions: [] });
  const [mqttConfigBusy, setMqttConfigBusy] = useState(false);
  const [customActionWorkspaces, setCustomActionWorkspaces] = useState({});
  const [customPhoneActions, setCustomPhoneActions] = useState([]);
  const [customActionsLoaded, setCustomActionsLoaded] = useState(false);
  const [customActionsBusy, setCustomActionsBusy] = useState(false);
  const [discordConfig, setDiscordConfig] = useState({ enabled: false, mute_shortcut: 'ctrl+shift+m', deafen_shortcut: 'ctrl+shift+d' });
  const [discordStatus, setDiscordStatus] = useState({ enabled: false, connected: false, app_running: false, message: 'Open the Discord desktop app on this PC' });
  const [discordSettingsLoaded, setDiscordSettingsLoaded] = useState(false);
  const [discordConfigBusy, setDiscordConfigBusy] = useState(false);
  const [launcherEditing, setLauncherEditing] = useState(false);
  const [appCatalog, setAppCatalog] = useState(LAUNCHER_APPS);
  const [activeProfile, setActiveProfile] = useState(() => {
    if (!isMobileCompanion) return 'windows';
    try { return window.localStorage.getItem('pulsedeck-mobile-profile') || 'windows'; } catch { return 'windows'; }
  });
  const [mobileSelectedPageId, setMobileSelectedPageId] = useState(() => {
    try { return window.localStorage.getItem('pulsedeck-mobile-page') || ''; } catch { return ''; }
  });
  const savedLauncherAppsByProfile = phoneDashboardSettings.launcher_apps || {};
  const launcherAppsByProfile = isPhonePreview && phonePreviewDraft?.launcher_apps
    ? phonePreviewDraft.launcher_apps : savedLauncherAppsByProfile;
  const launcherApps = launcherAppsByProfile[activeProfile] || DEFAULT_LAUNCHER_APP_IDS;
  const savedMobileLayouts = phoneDashboardSettings.layouts || {};
  const mobileLayouts = isPhonePreview && phonePreviewDraft?.profile && phonePreviewDraft?.layout
    ? { ...savedMobileLayouts, [phonePreviewDraft.profile]: phonePreviewDraft.layout }
    : savedMobileLayouts;
  const [mobileLayoutOpen, setMobileLayoutOpen] = useState(showDesktopTools);
  const [phoneIntegrationsOpen, setPhoneIntegrationsOpen] = useState(false);
  const [phoneEditorView, setPhoneEditorView] = useState('layout');
  const [phonePreviewInteractive, setPhonePreviewInteractive] = useState(false);
  const [appearance, setAppearance] = useState(() => loadAppearance());
  const [appearanceOpen, setAppearanceOpen] = useState(false);
  const updateAppearance = (next) => {
    const clean = saveAppearance(next);
    setAppearance(clean);
  };
  useEffect(() => {
    const frame = phonePreviewRef.current;
    if (!frame || !showDesktopTools) return;
    frame.contentWindow?.postMessage({ type: 'pulsedeck-appearance', appearance }, window.location.origin);
  }, [appearance, showDesktopTools, phoneEditorView]);
  useEffect(() => {
    const handleMessage = (event) => {
      if (event.origin !== window.location.origin) return;
      if (event.data?.type === 'pulsedeck-appearance') {
        setAppearance(normalizeAppearance(event.data.appearance));
      }
    };
    const handleStorage = (event) => {
      if (event.key === 'pulsedeck-appearance-v1' && event.newValue) {
        try { setAppearance(normalizeAppearance(JSON.parse(event.newValue))); } catch { /* ignore */ }
      }
    };
    window.addEventListener('message', handleMessage);
    window.addEventListener('storage', handleStorage);
    return () => {
      window.removeEventListener('message', handleMessage);
      window.removeEventListener('storage', handleStorage);
    };
  }, []);
  const [openPhoneIntegration, setOpenPhoneIntegration] = useState('');
  const [widgetSearch, setWidgetSearch] = useState('');
  const [profileEditorOpen, setProfileEditorOpen] = useState(false);
  const [profileDraft, setProfileDraft] = useState(null);
  const [recordingShortcutIndex, setRecordingShortcutIndex] = useState(null);
  const [recordWinModifier, setRecordWinModifier] = useState(false);
  const [autoSwitch, setAutoSwitch] = useState(true);
  const [connectionUrls, setConnectionUrls] = useState([]);
  const [connectionUrlError, setConnectionUrlError] = useState('');
  const [pairingRefresh, setPairingRefresh] = useState(0);
  const [phoneQrOpen, setPhoneQrOpen] = useState(false);
  const [phoneConnectionMethod, setPhoneConnectionMethod] = useState('qr');
  const [phoneLinkCopied, setPhoneLinkCopied] = useState(false);
  const [usbConnectionPending, setUsbConnectionPending] = useState(false);
  const [usbConnectionMessage, setUsbConnectionMessage] = useState('');
  const [phoneBluetoothMessage, setPhoneBluetoothMessage] = useState('');
  const iconPack = 'phosphor';
  const [isPlaying, setIsPlaying] = useState(null);
  const [track, setTrack] = useState({ title: 'Nothing playing', artist: 'Start music on your PC', source: 'No player', artwork: '' });
  const [mediaPlayers, setMediaPlayers] = useState([]);
  const [selectedMediaPlayer, setSelectedMediaPlayer] = useState(() => {
    try { return window.localStorage.getItem('pulsedeck-media-player') || ''; } catch { return ''; }
  });
  const [mediaTimeline, setMediaTimeline] = useState({ position: 0, duration: 0, seekMin: 0, seekMax: 0, seekable: false, updatedAt: Date.now() });
  const [online, setOnline] = useState(false);
  const [connectedPhones, setConnectedPhones] = useState([]);
  const [phoneListRefresh, setPhoneListRefresh] = useState(0);
  const [phoneActionPending, setPhoneActionPending] = useState('');
  const [toast, setToast] = useState('Connecting to PC…');
  const [busyMacroId, setBusyMacroId] = useState(null);

  const performDesktopWindowAction = async (action) => {
    try {
      const appWindow = window.__TAURI__?.window?.getCurrentWindow?.();
      if (!appWindow) throw new Error('PulseDeck could not access its desktop window. Restart the updated app.');
      if (action === 'minimize') await appWindow.minimize();
      else if (action === 'toggle-maximize') await appWindow.toggleMaximize();
      else if (action === 'close') await appWindow.close();
      else throw new Error('Unknown window action.');
    } catch (error) {
      console.error(`PulseDeck window action failed (${action}).`, error);
      setToast(error?.message || `Could not ${action} the PulseDeck window.`);
    }
  };

  const [volumes, setVolumes] = useState({ apps: [], master: null });
  const [apiToken, setApiToken] = useState(getApiToken);
  const volumeTimers = useRef({});
  const pendingVolumes = useRef({});
  const volumeRevisions = useRef({});
  const pendingPlayback = useRef(null);
  const pendingSeek = useRef(null);
  const phoneSettingsSaveRevision = useRef(0);
  const legacyPhoneSettings = useRef(phoneDashboardSettings);
  const seekTimer = useRef(null);

  useEffect(() => {
    // The Flutter host injects its scoped session after the first document
    // finishes loading. Keep the phone-mode query intact during that bootstrap;
    // use a root query route for sign-in so the desktop WebView serves its SPA.
    const nativeSessionReady = window.__pulsedeckNativeSessionReady === true;
    if (!apiToken && (!isMobileCompanion || nativeSessionReady)) window.location.replace('/?view=signin');
  }, [apiToken, isMobileCompanion]);

  useEffect(() => {
    const result = new URLSearchParams(window.location.search).get('spotify');
    if (!result) return;
    setToast(result === 'connected' ? 'Spotify connected' : result === 'denied' ? 'Spotify connection cancelled' : 'Spotify connection failed');
    window.history.replaceState({}, '', `${window.location.pathname}${window.location.hash}`);
  }, []);

  useEffect(() => {
    if (!isTauriDesktop || !online || !apiToken) {
      setConnectionUrls([]);
      setConnectionUrlError(!online ? 'PulseDeck is still connecting to this PC.' : 'Sign in to PulseDeck to pair a phone.');
      return undefined;
    }
    let active = true;
    let fetching = false;
    let serverInstanceId = null;
    let pairingCode = '';
    let pairingCodeRefreshAt = 0;
    const refreshPairingCode = async () => {
      if (!apiToken) {
        setConnectionUrls([]);
        return;
      }
      if (fetching) return;
      fetching = true;
      try {
        setConnectionUrlError('');
        const addressesResponse = await fetch(`${API_BASE}/api/connect-info`, { cache: 'no-store', headers: withPhoneProxyKey() });
        if (!addressesResponse.ok) throw new Error('Could not get connection addresses');
        const addresses = await addressesResponse.json();
        const serverRestarted = serverInstanceId !== null && serverInstanceId !== addresses.server_instance_id;
        serverInstanceId = addresses.server_instance_id;
        if (!pairingCode || serverRestarted || Date.now() >= pairingCodeRefreshAt) {
          const pairing = await apiRequest('/api/auth/pairing', { method: 'POST', body: {} });
          pairingCode = pairing.code;
          pairingCodeRefreshAt = Date.now() + 300_000;
        }
        if (active) {
          setConnectionUrls((addresses.urls || []).slice(0, 1).map((url) => ({
            url,
            fingerprint: addresses.certificate_sha256 || '',
            pairingUrl: `${url}/#pair=${encodeURIComponent(pairingCode)}&fingerprint=${encodeURIComponent(addresses.certificate_sha256 || '')}`,
          })));
        }
      } catch (error) {
        if (active) {
          setConnectionUrls([]);
          setConnectionUrlError(error?.message || 'Could not prepare phone connection methods.');
        }
      } finally {
        fetching = false;
      }
    };
    refreshPairingCode();
    const refreshTimer = window.setInterval(refreshPairingCode, 5_000);
    return () => {
      active = false;
      window.clearInterval(refreshTimer);
    };
  }, [isTauriDesktop, online, apiToken, pairingRefresh]);

  useEffect(() => {
    if (!isTauriDesktop || !online || !apiToken) {
      setConnectedPhones([]);
      return undefined;
    }
    let active = true;
    let fetching = false;
    const refresh = async () => {
      if (fetching) return;
      fetching = true;
      try {
        const data = await apiRequest('/api/phones');
        if (active) setConnectedPhones(Array.isArray(data.phones) ? data.phones : []);
      } catch {
        if (active) setConnectedPhones([]);
      } finally {
        fetching = false;
      }
    };
    refresh();
    const timer = window.setInterval(refresh, 5000);
    return () => { active = false; window.clearInterval(timer); };
  }, [isTauriDesktop, online, apiToken, phoneListRefresh]);

  const profile = profiles.find((item) => item.id === activeProfile) || profiles[0] || PROFILES.windows;
  const currentWorkspaceCustomActions = customActionWorkspaces[activeProfile] || [];
  const mobileLayout = normalizeMobileLayout(mobileLayouts[activeProfile]);
  const shownPhonePages = mobileLayout.pages.filter((page) => page.shown !== false);
  const shownPhonePageIds = shownPhonePages.map((page) => page.id).join('|');
  const requestedPhonePage = shownPhonePages.find((page) => page.id === mobileSelectedPageId);
  const pageId = isMobileCompanion
    ? requestedPhonePage?.id || (shownPhonePages.some((page) => page.id === mobileLayout.active_page) ? mobileLayout.active_page : mobileLayout.home_page)
    : mobileLayout.active_page;
  const activePhonePage = mobileLayout.pages.find((page) => page.id === pageId) || mobileLayout.pages[0];
  const designOrientation = 'landscape';
  useEffect(() => {
    if (!showDesktopTools || !phonePreviewRef.current) return undefined;
    const frame = phonePreviewRef.current;
    const sendMode = () => frame.contentWindow?.postMessage({ type: 'pulsedeck-phone-preview-mode', interactive: phoneEditorView === 'preview' }, window.location.origin);
    frame.addEventListener('load', sendMode);
    sendMode();
    return () => frame.removeEventListener('load', sendMode);
  }, [activeProfile, phoneEditorView, showDesktopTools]);
  const mobileSections = activePhonePage.visible;
  const mobileSectionOrder = activePhonePage[`${designOrientation}_order`] || activePhonePage.order;
  const selectedPhoneWidget = mobileSections.includes(selectedPhoneWidgetId) ? selectedPhoneWidgetId : mobileSections[0] || '';
  const canControlObs = activePhonePage.placements?.obs?.allow_control === true;
  const canControlHomeAssistant = activePhonePage.placements?.home_assistant?.allow_control === true;
  const canControlMqtt = activePhonePage.placements?.mqtt?.allow_control === true;
  const canControlCustomActions = activePhonePage.placements?.custom_actions?.allow_control === true;
  const canControlDiscord = activePhonePage.placements?.discord?.allow_control === true;
  const updatePreviewLayout = (update) => {
    const layout = normalizeMobileLayout(mobileLayout);
    const pages = layout.pages.map((page) => page.id === pageId ? update(page) : page);
    const selected = pages.find((page) => page.id === pageId) || pages[0];
    const nextLayout = { ...layout, pages, active_page: pageId, order: selected.order, visible: selected.visible };
    const draft = { ...(phonePreviewDraft || {}), profile: activeProfile, page: pageId, layout: nextLayout, launcher_apps: launcherAppsByProfile };
    setPhonePreviewDraft(draft);
    window.parent.postMessage({ type: 'pulsedeck-phone-layout-change', profile: activeProfile, page: pageId, layout: nextLayout }, window.location.origin);
  };
  const canvasProps = (id) => isPhonePreview ? {
    'data-phone-widget': id,
    'data-phone-widget-selected': phonePreviewSelectedWidget === id ? 'true' : undefined,
    draggable: phonePreviewInteractive ? undefined : true,
    onClick: phonePreviewInteractive ? undefined : () => window.parent.postMessage({ type: 'pulsedeck-phone-widget-select', widget: id }, window.location.origin),
    onDragStart: phonePreviewInteractive ? undefined : (event) => { event.dataTransfer.setData('text/plain', id); event.dataTransfer.effectAllowed = 'move'; },
    onDragOver: phonePreviewInteractive ? undefined : (event) => event.preventDefault(),
    onDrop: phonePreviewInteractive ? undefined : (event) => {
      event.preventDefault();
      const dragged = event.dataTransfer.getData('text/plain');
      if (!dragged || dragged === id) return;
      updatePreviewLayout((page) => {
        const key = `${designOrientation}_order`;
        const order = [...(page[key] || page.order)];
        const from = order.indexOf(dragged);
        const to = order.indexOf(id);
        if (to < 0) return page;
        let visible = page.visible;
        if (from < 0) {
          if (!ALL_PHONE_WIDGET_IDS.includes(dragged) || visible.includes(dragged)) return page;
          order.splice(to, 0, dragged);
          visible = [...visible, dragged];
        } else {
          order.splice(to, 0, ...order.splice(from, 1));
        }
        const targetPlacement = getWidgetPlacement(page, id, designOrientation);
        const placed = updateWidgetPlacement(page, dragged, designOrientation, { x: targetPlacement.x, y: targetPlacement.y });
        return { ...placed, order, [key]: order, visible };
      });
    },
  } : undefined;
  const resizeControls = (id) => isPhonePreview && !phonePreviewInteractive ? <>
    <div className="phone-canvas-resize" aria-label={`Resize ${id} widget`}>
      <button type="button" aria-label={`Make ${id} half width`} onClick={(event) => { event.stopPropagation(); updatePreviewLayout((page) => updateWidgetPlacement(page, id, designOrientation, { w: 6 })); }}>½</button>
      <button type="button" aria-label={`Make ${id} full width`} onClick={(event) => { event.stopPropagation(); updatePreviewLayout((page) => updateWidgetPlacement(page, id, designOrientation, { w: 12 })); }}>↔</button>
      <button type="button" aria-label={`Shorten ${id} widget`} onClick={(event) => { event.stopPropagation(); updatePreviewLayout((page) => updateWidgetPlacement(page, id, designOrientation, { h: Math.max(1, getWidgetPlacement(page, id, designOrientation).h - 1) })); }}>−</button>
      <button type="button" aria-label={`Grow ${id} widget`} onClick={(event) => { event.stopPropagation(); updatePreviewLayout((page) => updateWidgetPlacement(page, id, designOrientation, { h: Math.min(PHONE_GRID_ROWS, getWidgetPlacement(page, id, designOrientation).h + 1) })); }}>+</button>
    </div>
    <PhoneCanvasResizeGrip id={id} placement={getWidgetPlacement(activePhonePage, id, designOrientation)} onResize={(changes) => updatePreviewLayout((page) => updateWidgetPlacement(page, id, designOrientation, changes))} />
  </> : null;
  const widgetGridStyle = (id) => {
    if (!isMobileCompanion && !isPhonePreview) return undefined;
    const placement = getWidgetPlacement(activePhonePage, id, designOrientation);
    return {
      gridColumn: `${placement.x + 1} / span ${placement.w}`,
      gridRow: `${placement.y + 1} / span ${placement.h}`,
    };
  };
  const activeMobilePreset = MOBILE_LAYOUT_PRESETS.find((preset) =>
    JSON.stringify(preset.order) === JSON.stringify(mobileSectionOrder)
    && preset.visible.length === mobileSections.length
    && preset.visible.every((id) => mobileSections.includes(id))
  );
  const updatePhoneDashboardSettings = (update) => {
    phoneSettingsSaveRevision.current += 1;
    setPhoneDashboardSaveError('');
    setPhoneDashboardSettings((current) => update(current));
    phoneDashboardSettingsDirtyRef.current = true;
    setPhoneDashboardSettingsDirty(true);
  };
  const savePhoneDashboardSettings = async () => {
    if (!isTauriDesktop || !online || phoneDashboardSaving || !phoneDashboardSettingsLoaded || !phoneDashboardSettingsAvailable) return;
    const revision = phoneSettingsSaveRevision.current;
    // Older installed builds can leave unused workspace layouts with an empty
    // or duplicate top-level visible list. Normalize every workspace at the
    // save boundary, not only the workspace currently open in the editor.
    const layouts = Object.fromEntries(Object.entries(phoneDashboardSettings.layouts || {})
      .map(([id, layout]) => [id, normalizeMobileLayout(layout)]));
    const payload = { ...phoneDashboardSettings, layouts, workspaces: serializeWorkspaceProfiles(profiles) };
    setPhoneDashboardSaving(true);
    setPhoneDashboardSaveError('');
    try {
      const request = phoneSettingsSaveQueue.current.catch(() => {}).then(() =>
        apiRequest('/api/phone-dashboard', { method: 'PUT', body: payload }));
      phoneSettingsSaveQueue.current = request;
      const saved = await request;
      const snapshot = {
        layouts: saved.layouts && typeof saved.layouts === 'object' ? saved.layouts : payload.layouts || {},
        launcher_apps: saved.launcher_apps && typeof saved.launcher_apps === 'object' ? saved.launcher_apps : payload.launcher_apps || {},
        workspaces: Array.isArray(saved.workspaces) ? saved.workspaces : payload.workspaces,
      };
      phoneDashboardSavedSnapshot.current = JSON.parse(JSON.stringify(snapshot));
      if (revision === phoneSettingsSaveRevision.current) {
        setPhoneDashboardSettings(snapshot);
        phoneDashboardSettingsDirtyRef.current = false;
        setPhoneDashboardSettingsDirty(false);
        setProfiles(hydrateProfiles(snapshot.workspaces));
      }
    } catch (error) {
      setPhoneDashboardSaveError(error.message || 'The PC did not accept these settings.');
    } finally {
      setPhoneDashboardSaving(false);
    }
  };
  const revertPhoneDashboardSettings = () => {
    const snapshot = phoneDashboardSavedSnapshot.current;
    if (!snapshot) return;
    phoneSettingsSaveRevision.current += 1;
    setPhoneDashboardSettings(JSON.parse(JSON.stringify(snapshot)));
    setProfiles(hydrateProfiles(snapshot.workspaces));
    phoneDashboardSettingsDirtyRef.current = false;
    setPhoneDashboardSettingsDirty(false);
    setPhoneDashboardSaveError('');
  };
  const updateMobileLayout = (update) => updatePhoneDashboardSettings((current) => ({
    ...current,
    layouts: (() => {
      const layout = normalizeMobileLayout(current.layouts?.[activeProfile]);
      const pages = layout.pages.map((page) => {
        if (page.id !== pageId) return page;
        const changed = update(page);
        const orientationKey = `${designOrientation}_order`;
        const order = changed[orientationKey] !== page[orientationKey]
          ? changed[orientationKey]
          : changed.order !== page.order ? changed.order : page[orientationKey] || page.order;
        const added = order.filter((id) => !page.order.includes(id));
        const landscapeOrder = changed.landscape_order !== page.landscape_order
          ? changed.landscape_order
          : changed.order !== page.order ? changed.order : page.landscape_order || page.order;
        return { ...changed, order: landscapeOrder, landscape_order: landscapeOrder, landscape_placements: changed.landscape_placements || changed.placements };
      });
      const selected = pages.find((page) => page.id === pageId) || pages[0];
      return { ...(current.layouts || {}), [activeProfile]: { ...layout, pages, active_page: pageId, order: selected.order, visible: selected.visible } };
    })(),
  }));
  const startPhoneWidgetMove = (event, id, placement) => {
    if (event.button !== 0 || event.isPrimary === false || event.target.closest?.('.phone-layout-widget-resize')) return;
    const grid = event.currentTarget.closest('.phone-layout-grid');
    if (!grid) return;
    event.preventDefault();
    const gridBounds = grid.getBoundingClientRect();
    const widgetBounds = event.currentTarget.getBoundingClientRect();
    const gridStyle = window.getComputedStyle(grid);
    const paddingLeft = Number.parseFloat(gridStyle.paddingLeft) || 0;
    const paddingRight = Number.parseFloat(gridStyle.paddingRight) || 0;
    const paddingTop = Number.parseFloat(gridStyle.paddingTop) || 0;
    const paddingBottom = Number.parseFloat(gridStyle.paddingBottom) || 0;
    const gapX = Number.parseFloat(gridStyle.columnGap) || 0;
    const gapY = Number.parseFloat(gridStyle.rowGap) || 0;
    const contentLeft = gridBounds.left + (Number.parseFloat(gridStyle.borderLeftWidth) || 0) + paddingLeft;
    const contentTop = gridBounds.top + (Number.parseFloat(gridStyle.borderTopWidth) || 0) + paddingTop;
    const cellWidth = (grid.clientWidth - paddingLeft - paddingRight - gapX * (PHONE_GRID_COLUMNS - 1)) / PHONE_GRID_COLUMNS;
    const cellHeight = (grid.clientHeight - paddingTop - paddingBottom - gapY * (PHONE_GRID_ROWS - 1)) / PHONE_GRID_ROWS;
    const pointerId = event.pointerId;
    phoneLayoutDragRef.current = {
      id,
      pointerId,
      contentLeft,
      contentTop,
      cellWidth,
      cellHeight,
      gapX,
      gapY,
      grabX: event.clientX - widgetBounds.left,
      grabY: event.clientY - widgetBounds.top,
      startX: event.clientX,
      startY: event.clientY,
      lastX: placement.x,
      lastY: placement.y,
      moved: false,
    };
    setSelectedPhoneWidgetId(id);
    event.currentTarget.setPointerCapture(pointerId);
  };
  const movePhoneWidget = (event, id) => {
    const drag = phoneLayoutDragRef.current;
    if (!drag || drag.id !== id || drag.pointerId !== event.pointerId) return;
    if (!drag.moved && Math.hypot(event.clientX - drag.startX, event.clientY - drag.startY) < 4) return;
    if (!drag.moved) {
      drag.moved = true;
      setDraggingPhoneWidgetId(id);
    }
    const current = getWidgetPlacement(activePhonePage, id, designOrientation);
    const strideX = Math.max(1, drag.cellWidth + drag.gapX);
    const strideY = Math.max(1, drag.cellHeight + drag.gapY);
    const rawX = Math.round((event.clientX - drag.grabX - drag.contentLeft) / strideX);
    const rawY = Math.round((event.clientY - drag.grabY - drag.contentTop) / strideY);
    const x = Math.max(0, Math.min(PHONE_GRID_COLUMNS - current.w, rawX));
    const y = Math.max(0, Math.min(PHONE_GRID_ROWS - current.h, rawY));
    if (x === drag.lastX && y === drag.lastY) return;
    drag.lastX = x;
    drag.lastY = y;
    updateMobileLayout((page) => updateWidgetPlacement(page, id, designOrientation, { x, y }));
  };
  const finishPhoneWidgetMove = (event, id) => {
    const drag = phoneLayoutDragRef.current;
    if (!drag || drag.id !== id || drag.pointerId !== event.pointerId) return;
    phoneLayoutDragRef.current = null;
    setDraggingPhoneWidgetId('');
    if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId);
  };
  const selectPhonePage = (id) => {
    if (isPhonePreview) {
      const nextLayout = { ...mobileLayout, active_page: id };
      const draft = { ...(phonePreviewDraft || {}), profile: activeProfile, page: id, layout: nextLayout, launcher_apps: launcherAppsByProfile };
      setPhonePreviewDraft(draft);
      window.parent.postMessage({ type: 'pulsedeck-phone-layout-change', profile: activeProfile, page: id, layout: nextLayout }, window.location.origin);
      return;
    }
    if (isMobileCompanion) {
      setMobileSelectedPageId(id);
      try { window.localStorage.setItem(`pulsedeck-mobile-page-${activeProfile}`, id); } catch {}
      return;
    }
    updatePhoneDashboardSettings((current) => {
      const layout = normalizeMobileLayout(current.layouts?.[activeProfile]);
      if (!layout.pages.some((page) => page.id === id)) return current;
      return { ...current, layouts: { ...(current.layouts || {}), [activeProfile]: { ...layout, active_page: id } } };
    });
  };
  const addPhonePage = (template) => updatePhoneDashboardSettings((current) => {
    const layout = normalizeMobileLayout(current.layouts?.[activeProfile]);
    if (layout.pages.length >= 48) return current;
    const id = `${template.id}-${Date.now().toString(36)}`;
    const page = { ...template, id, shown: true, name: template.name, order: template.order, landscape_order: template.order, visible: template.visible };
    return { ...current, layouts: { ...(current.layouts || {}), [activeProfile]: { ...layout, pages: [...layout.pages, page], active_page: id, order: page.order, visible: page.visible } } };
  });
  const duplicatePhonePage = () => updatePhoneDashboardSettings((current) => {
    const layout = normalizeMobileLayout(current.layouts?.[activeProfile]);
    if (layout.pages.length >= 48) return current;
    const source = layout.pages.find((page) => page.id === pageId) || layout.pages[0];
    const id = `page-${Date.now().toString(36)}`;
    const page = { ...JSON.parse(JSON.stringify(source)), id, name: `${source.name} copy`.slice(0, 32), shown: true };
    const pages = [...layout.pages, page];
    return { ...current, layouts: { ...(current.layouts || {}), [activeProfile]: { ...layout, pages, active_page: id, order: page.order, visible: page.visible } } };
  });
  const replacePhonePage = (template) => updatePhoneDashboardSettings((current) => {
    const layout = normalizeMobileLayout(current.layouts?.[activeProfile]);
    const pages = layout.pages.map((page) => page.id === pageId ? {
      ...page,
      order: template.order,
      landscape_order: template.order,
      visible: template.visible,
      placements: {},
      landscape_placements: {},
    } : page);
    return { ...current, layouts: { ...(current.layouts || {}), [activeProfile]: { ...layout, pages } } };
  });
  const movePhonePage = (id, direction) => updatePhoneDashboardSettings((current) => {
    const layout = normalizeMobileLayout(current.layouts?.[activeProfile]);
    const index = layout.pages.findIndex((page) => page.id === id);
    const target = index + direction;
    if (index < 0 || target < 0 || target >= layout.pages.length) return current;
    const pages = [...layout.pages];
    [pages[index], pages[target]] = [pages[target], pages[index]];
    return { ...current, layouts: { ...(current.layouts || {}), [activeProfile]: { ...layout, pages } } };
  });
  const setPhoneHomePage = (id) => updatePhoneDashboardSettings((current) => {
    const layout = normalizeMobileLayout(current.layouts?.[activeProfile]);
    if (!layout.pages.some((page) => page.id === id && page.shown)) return current;
    return { ...current, layouts: { ...(current.layouts || {}), [activeProfile]: { ...layout, home_page: id } } };
  });
  const setPhonePageShown = (id, shown) => updatePhoneDashboardSettings((current) => {
    const layout = normalizeMobileLayout(current.layouts?.[activeProfile]);
    if (!shown && layout.pages.filter((page) => page.shown).length <= 1) return current;
    const pages = layout.pages.map((page) => page.id === id ? { ...page, shown } : page);
    const homePage = pages.some((page) => page.id === layout.home_page && page.shown) ? layout.home_page : pages.find((page) => page.shown)?.id;
    const activePage = pages.some((page) => page.id === layout.active_page && page.shown) ? layout.active_page : homePage;
    return { ...current, layouts: { ...(current.layouts || {}), [activeProfile]: { ...layout, pages, home_page: homePage, active_page: activePage } } };
  });
  const clearPhonePage = () => updateMobileLayout((page) => ({ ...page, visible: ['player'] }));
  const exportPhonePage = () => {
    const contents = JSON.stringify({ version: 1, page: activePhonePage }, null, 2);
    const objectUrl = URL.createObjectURL(new Blob([contents], { type: 'application/json' }));
    const link = document.createElement('a');
    link.href = objectUrl;
    link.download = `${activePhonePage.name.toLowerCase().replace(/[^a-z0-9]+/g, '-') || 'phone-page'}.pulsedeck-page.json`;
    link.click();
    URL.revokeObjectURL(objectUrl);
  };
  const importPhonePage = async (event) => {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file) return;
    try {
      if (file.size > 256_000) throw new Error('Page files must be smaller than 256 KB.');
      const data = JSON.parse(await file.text());
      const imported = data?.page && typeof data.page === 'object' ? data.page : data;
      if (!imported || typeof imported !== 'object' || Array.isArray(imported)) throw new Error('This file does not contain a PulseDeck page.');
      if (mobileLayout.pages.length >= 48) throw new Error('A workspace can have at most 48 deck pages.');
      updatePhoneDashboardSettings((current) => {
        const layout = normalizeMobileLayout(current.layouts?.[activeProfile]);
        if (layout.pages.length >= 48) return current;
        const id = `import-${Date.now().toString(36)}`;
        const name = String(imported.name || 'Imported page').trim().slice(0, 32) || 'Imported page';
        const page = normalizeMobileLayout({ pages: [{ ...imported, id, name, shown: true }] }).pages[0];
        const pages = [...layout.pages, page];
        return { ...current, layouts: { ...(current.layouts || {}), [activeProfile]: { ...layout, pages, active_page: id } } };
      });
      setToast(`Imported "${String(imported.name || 'Imported page').trim().slice(0, 32)}" to ${profile.label}`);


    } catch (error) {
      setToast(error.message || 'Could not import this phone page.');
    }
  };
  const removePhonePage = () => updatePhoneDashboardSettings((current) => {
    const layout = normalizeMobileLayout(current.layouts?.[activeProfile]);
    if (layout.pages.length <= 1) return current;
    const pages = layout.pages.filter((page) => page.id !== pageId);
    const homePage = pages.find((page) => page.id === layout.home_page && page.shown) || pages.find((page) => page.shown) || pages[0];
    const selected = pages.find((page) => page.shown) || pages[0];
    return { ...current, layouts: { ...(current.layouts || {}), [activeProfile]: { ...layout, pages, home_page: homePage.id, active_page: selected.id, order: selected.order, visible: selected.visible } } };
  });
  const setPhoneReturnHome = (seconds) => updatePhoneDashboardSettings((current) => {
    const layout = normalizeMobileLayout(current.layouts?.[activeProfile]);
    return { ...current, layouts: { ...(current.layouts || {}), [activeProfile]: { ...layout, return_home_after_seconds: seconds } } };
  });
  const layoutClass = 'grid-cols-1';
  const estimatedPosition = mediaTimeline.position + (isPlaying === true ? Math.max(0, (Date.now() - mediaTimeline.updatedAt) / 1000) : 0);
  const currentPosition = Math.min(mediaTimeline.duration, estimatedPosition);
  const seekMin = Math.min(mediaTimeline.seekMin, mediaTimeline.duration);
  const seekMax = Math.max(seekMin, Math.min(mediaTimeline.duration, mediaTimeline.seekMax || mediaTimeline.duration));
  const displayedSeekPosition = Math.max(seekMin, Math.min(seekMax, currentPosition));
  const activePhone = connectedPhones.find((phone) => phone.connected) || connectedPhones[0] || null;

  useEffect(() => {
    if (!isTauriDesktop) return undefined;
    let active = true;
    let unlistenData;
    let unlistenStatus;
    window.__TAURI__?.event?.listen('phone-ble-data', async (event) => {
      if (!active) return;
      try {
        const payload = typeof event.payload === 'string' ? JSON.parse(event.payload) : event.payload;
        await apiRequest('/api/phones/ble-presence', { method: 'POST', body: payload });
        setPhoneListRefresh((value) => value + 1);
      } catch (error) {
        setPhoneBluetoothMessage(String(error));
      }
    }).then((stop) => { unlistenData = stop; });
    window.__TAURI__?.event?.listen('phone-ble-status', (event) => {
      if (active) setPhoneBluetoothMessage(String(event.payload?.message || event.payload));
    }).then((stop) => { unlistenStatus = stop; });
    return () => {
      active = false;
      unlistenData?.();
      unlistenStatus?.();
    };
  }, [isTauriDesktop]);

  const startPhoneBluetooth = async () => {
    setPhoneBluetoothMessage('Searching for nearby PulseDeck phones...');
    try {
      await window.__TAURI__.core.invoke('start_phone_bluetooth');
    } catch (error) {
      setPhoneBluetoothMessage(String(error));
    }
  };

  const removePhone = async (phone) => {
    setPhoneActionPending(phone.id);
    try {
      await apiRequest(`/api/phones/${encodeURIComponent(phone.id)}/remove`, { method: 'POST', body: {} });
      setConnectedPhones((current) => current.filter((item) => item.id !== phone.id));
      setToast(`${phone.name} unpaired`);
    } catch (error) {
      setToast(error.message || 'Could not unpair this phone');
    } finally {
      setPhoneActionPending('');
    }
  };

  useEffect(() => {
    let active = true;
    let polling = false;
    let streamController = null;
    let reconnectTimer = null;
    let reconnectAttempt = 0;
    let fallbackTimer = null;
    let lastNativeConnection = null;
    const reportDashboardConnection = (connected, message = '') => {
      const next = `${connected ? 'online' : 'offline'}:${message}`;
      if (next === lastNativeConnection) return;
      lastNativeConnection = next;
      notifyNativeDashboardConnection(connected, message);
    };
    const applyStatus = (data) => {
      if (!active) return;
        setOnline(true);
        reportDashboardConnection(true);
        if (Array.isArray(data.media_players)) setMediaPlayers((current) => {
          const next = data.media_players;
          return current.length === next.length && current.every((player, index) =>
            player.id === next[index]?.id && player.name === next[index]?.name) ? current : next;
        });
        const media = data.media || data.spotify;
        if (media) {
          setTrack((current) => {
            const nextTrack = {
              title: media.title || 'Nothing playing',
              artist: media.artist || 'Start music on your PC',
              source: media.source || 'Spotify',
              artwork: media.artwork || (current.title === (media.title || 'Nothing playing')
                && current.artist === (media.artist || 'Start music on your PC')
                && current.source === (media.source || 'Spotify') ? current.artwork : ''),
            };
            return current.title === nextTrack.title
              && current.artist === nextTrack.artist && current.source === nextTrack.source
              && current.artwork === nextTrack.artwork ? current : nextTrack;
          });
          if (typeof media.is_playing === 'boolean') {
            const playing = media.is_playing;
            const pending = pendingPlayback.current;
            if (!pending || pending.expiresAt <= Date.now() || pending.value === playing) {
              pendingPlayback.current = null;
              setIsPlaying(playing);
            }
          } else if (!pendingPlayback.current || pendingPlayback.current.expiresAt <= Date.now()) {
            pendingPlayback.current = null;
            setIsPlaying(null);
          }
          const observedPosition = Number.isFinite(media.position) ? media.position : 0;
          const pending = pendingSeek.current;
          let position = observedPosition;
          if (pending && pending.expiresAt > Date.now() && Math.abs(observedPosition - pending.value) > 1) {
            position = pending.value;
          } else if (pending) {
            pendingSeek.current = null;
          }
          const nextTimeline = {
            position,
            duration: Number.isFinite(media.duration) ? Math.max(0, media.duration) : 0,
            seekMin: Number.isFinite(media.seek_min) ? Math.max(0, media.seek_min) : 0,
            seekMax: Number.isFinite(media.seek_max) ? Math.max(0, media.seek_max) : 0,
            seekable: Boolean(media.seekable),
            updatedAt: Date.now(),
          };
          setMediaTimeline((current) => current.duration === nextTimeline.duration
            && current.seekMin === nextTimeline.seekMin && current.seekMax === nextTimeline.seekMax
            && current.seekable === nextTimeline.seekable && Math.abs(current.position - position) < 1.2
            ? current : nextTimeline);
        }
        if (data.volumes) {
          setVolumes((current) => {
            const apps = (data.volumes.apps || []).map((audioApp) => {
              const observed = Math.round(audioApp.volume * 100);
              const pending = pendingVolumes.current[audioApp.id];
              if (pending && pending.expiresAt > Date.now() && observed !== pending.value) {
                return { ...audioApp, volume: pending.value };
              }
              if (pending) delete pendingVolumes.current[audioApp.id];
              return { ...audioApp, volume: observed };
            });
            const observedMaster = data.volumes.master == null ? null : Math.round(data.volumes.master * 100);
            const pendingMaster = pendingVolumes.current.master;
            let master = observedMaster;
            if (pendingMaster && pendingMaster.expiresAt > Date.now() && observedMaster !== pendingMaster.value) {
              master = pendingMaster.value;
            } else if (pendingMaster) {
              delete pendingVolumes.current.master;
            }
            if (current.master === master && current.apps.length === apps.length
              && current.apps.every((app, index) => app.id === apps[index].id
                && app.name === apps[index].name && app.volume === apps[index].volume)) return current;
            return { apps, master };
          });
        }
        if (data.active_app) {
          if (autoSwitch) {
            const activeApp = data.active_app.toLowerCase();
            const matched = profiles.find((item) => (item.matchApps || []).includes(activeApp));
            if (matched) setActiveProfile(matched.id);
            else if (activeApp === 'desktop') setActiveProfile('windows');
          }
        }
    };
    const fetchStatus = async () => {
      if (!apiToken || polling || (isMobileCompanion && !isDocumentVisible())) return;
      polling = true;
      try {
        const data = await apiRequest(`/api/status${selectedMediaPlayer ? `?player_id=${encodeURIComponent(selectedMediaPlayer)}` : ''}`);
        applyStatus(data);
      } catch (error) {
        if (!active) return;
        setOnline(false);
        reportDashboardConnection(false, error?.message || 'The PC status request failed.');
        const tokenRejected = /401|sign in|token rejected/i.test(error?.message || '');
        if (tokenRejected) {
          clearAccountSession();
          setApiToken('');
          setToast('Sign in again to control this PC');
          return;
        }
        setToast(!apiToken
          ? 'Create an account or sign in to connect'
          : tokenRejected
            ? 'Host token rejected'
            : 'Host unavailable — start the PulseDeck backend');
      } finally {
        polling = false;
      }
    };
    const connectStream = () => {
      if (!active || !apiToken || (isMobileCompanion && !isDocumentVisible())) return;
      if (isMobileCompanion) setPhoneDashboardStreamActive(false);
      streamController?.abort();
      streamController = new AbortController();
      const query = selectedMediaPlayer ? `?player_id=${encodeURIComponent(selectedMediaPlayer)}` : '';
      const signal = streamController.signal;
      const scheduleReconnect = () => {
        if (!active || signal.aborted) return;
        const delay = Math.min(30000, 1000 * (2 ** Math.min(reconnectAttempt, 5)));
        reconnectAttempt += 1;
        reconnectTimer = window.setTimeout(() => {
          reconnectTimer = null;
          if (fallbackTimer) window.clearInterval(fallbackTimer);
          fallbackTimer = null;
          connectStream();
        }, Math.round(delay * (0.85 + Math.random() * 0.3)));
      };
      streamRequest(`/api/stream${query}`, (data, eventName) => {
        if (eventName === 'auth-error') {
          if (isMobileCompanion) setPhoneDashboardStreamActive(false);
          streamController?.abort();
          clearAccountSession();
          setApiToken('');
          setOnline(false);
          setToast(data?.message || 'This device session is no longer active. Pair again from the PC.');
          return;
        }
        if (eventName === 'phone-dashboard') {
          if (!isMobileCompanion) return;
          setPhoneDashboardStreamActive(true);
          if (!acceptPhoneDashboardRevision(phoneDashboardSettingsRevision, data?.revision)) return;
          const settings = {
            layouts: data.layouts && typeof data.layouts === 'object' ? data.layouts : {},
            launcher_apps: data.launcher_apps && typeof data.launcher_apps === 'object' ? data.launcher_apps : {},
            workspaces: Array.isArray(data.workspaces) ? data.workspaces : [],
          };
          setIfJsonChanged(setPhoneDashboardSettings, settings);
          setPhoneDashboardSettingsAvailable(true);
          setPhoneDashboardSettingsLoadError('');
          setPhoneDashboardSettingsLoaded(true);
          notifyNativePhoneSettings(true, settings.workspaces.length, Object.keys(settings.layouts).length);
          return;
        }
        if (eventName === 'status-error') {
          if (!fallbackTimer) fallbackTimer = window.setInterval(fetchStatus, isMobileCompanion ? 10000 : 5000);
          fetchStatus();
          return;
        }
        if (eventName !== 'status' && eventName !== 'message') return;
        reconnectAttempt = 0;
        if (fallbackTimer) window.clearInterval(fallbackTimer);
        fallbackTimer = null;
        applyStatus(data);
      }, signal).then(() => {
        if (isMobileCompanion) setPhoneDashboardStreamActive(false);
        if (active && !signal.aborted) {
          if (!fallbackTimer) fallbackTimer = window.setInterval(fetchStatus, isMobileCompanion ? 10000 : 5000);
          scheduleReconnect();
        }
      }).catch((error) => {
        if (isMobileCompanion) setPhoneDashboardStreamActive(false);
        if (!active || signal.aborted) return;
        if (!fallbackTimer) fallbackTimer = window.setInterval(fetchStatus, isMobileCompanion ? 10000 : 5000);
        fetchStatus();
        scheduleReconnect();
      });
    };
    const onVisibilityChange = () => {
      if (!isDocumentVisible()) {
        if (isMobileCompanion) setPhoneDashboardStreamActive(false);
        streamController?.abort();
        if (reconnectTimer) window.clearTimeout(reconnectTimer);
        reconnectTimer = null;
        if (fallbackTimer) window.clearInterval(fallbackTimer);
        fallbackTimer = null;
      } else {
        fetchStatus();
        connectStream();
      }
    };
    if (!apiToken) {
      setOnline(false);
      reportDashboardConnection(false, 'The dashboard did not receive the paired phone API token.');
    } else connectStream();
    document.addEventListener('visibilitychange', onVisibilityChange);
    return () => {
      active = false;
      streamController?.abort();
      if (reconnectTimer) window.clearTimeout(reconnectTimer);
      if (fallbackTimer) window.clearInterval(fallbackTimer);
      document.removeEventListener('visibilitychange', onVisibilityChange);
    };
  }, [autoSwitch, apiToken, profiles, isMobileCompanion, selectedMediaPlayer]);

  useEffect(() => {
    try {
      if (selectedMediaPlayer) window.localStorage.setItem('pulsedeck-media-player', selectedMediaPlayer);
      else window.localStorage.removeItem('pulsedeck-media-player');
    } catch {}
  }, [selectedMediaPlayer]);

  useEffect(() => {
    if (!online) return undefined;
    let active = true;
    const appsUrl = isMobileCompanion
      ? `/api/apps?workspace=${encodeURIComponent(activeProfile)}`
      : '/api/apps';
    apiRequest(appsUrl).then((data) => {
      if (active && Array.isArray(data.apps)) setAppCatalog(data.apps);
    }).catch(() => {});
    return () => { active = false; };
  }, [online, isMobileCompanion, activeProfile, launcherApps]);

  useEffect(() => {
    if (!isTauriDesktop || !online || isPhonePreview || !mobileLayoutOpen || !phoneIntegrationsOpen) return undefined;
    let active = true;
    let pending = false;
    const loadObsConfig = async () => {
      try {
        const config = await apiRequest('/api/integrations/obs/config');
        if (active && !obsConfigDraftDirty.current) setObsConfig(config);
      } catch {}
    };
    const refreshObs = async () => {
      if (pending) return;
      pending = true;
      try {
        const status = await apiRequest('/api/integrations/obs/status');
        if (active) setIfJsonChanged(setObsStatus, status);
      } catch {}
      finally { pending = false; }
    };
    loadObsConfig();
    refreshObs();
    const timer = window.setInterval(refreshObs, 7000);
    return () => { active = false; window.clearInterval(timer); };
  }, [isTauriDesktop, isPhonePreview, mobileLayoutOpen, online, phoneIntegrationsOpen]);

  const phoneObsVisible = isMobileCompanion && mobileSections.includes('obs');
  useEffect(() => {
    if (!phoneObsVisible || !online) return undefined;
    let active = true;
    let pending = false;
    const refreshObs = async () => {
      if (pending || !isDocumentVisible()) return;
      pending = true;
      try {
        const status = await apiRequest('/api/integrations/obs/status');
        if (active) setIfJsonChanged(setObsStatus, status);
      } catch {}
      finally { pending = false; }
    };
    refreshObs();
    const timer = window.setInterval(refreshObs, 6000);
    document.addEventListener('visibilitychange', refreshObs);
    return () => {
      active = false;
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', refreshObs);
    };
  }, [phoneObsVisible, online]);

  useEffect(() => {
    if (!isTauriDesktop || !online || isPhonePreview || !mobileLayoutOpen || !phoneIntegrationsOpen) return undefined;
    let active = true;
    let pending = false;
    const refreshHomeAssistant = async () => {
      if (pending) return;
      pending = true;
      try {
        const status = await apiRequest('/api/integrations/home-assistant/status');
        if (active) setIfJsonChanged(setHomeAssistantStatus, status);
      } catch {}
      finally { pending = false; }
    };
    if (!homeAssistantSettingsLoaded) {
      apiRequest('/api/integrations/home-assistant/config').then((config) => {
        if (!active) return;
        setHomeAssistantConfig(config);
        setHomeAssistantEntitiesText((config.entities || []).join(', '));
        setHomeAssistantSettingsLoaded(true);
        if (config.enabled && config.token_configured) {
          apiRequest('/api/integrations/home-assistant/entities').then((data) => setHomeAssistantEntities(data.entities || [])).catch(() => {});
        }
      }).catch(() => {});
    }
    refreshHomeAssistant();
    const timer = window.setInterval(refreshHomeAssistant, 9000);
    return () => { active = false; window.clearInterval(timer); };
  }, [homeAssistantSettingsLoaded, isTauriDesktop, isPhonePreview, mobileLayoutOpen, online, phoneIntegrationsOpen]);

  const phoneHomeAssistantVisible = isMobileCompanion && mobileSections.includes('home_assistant');
  useEffect(() => {
    if (!phoneHomeAssistantVisible || !online) return undefined;
    let active = true;
    let pending = false;
    const refreshHomeAssistant = async () => {
      if (pending || !isDocumentVisible()) return;
      pending = true;
      try {
        const status = await apiRequest('/api/integrations/home-assistant/status');
        if (active) setIfJsonChanged(setHomeAssistantStatus, status);
      } catch {}
      finally { pending = false; }
    };
    refreshHomeAssistant();
    const timer = window.setInterval(refreshHomeAssistant, 7000);
    document.addEventListener('visibilitychange', refreshHomeAssistant);
    return () => {
      active = false;
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', refreshHomeAssistant);
    };
  }, [phoneHomeAssistantVisible, online]);

  useEffect(() => {
    if (!isTauriDesktop || !online || isPhonePreview || !mobileLayoutOpen || !phoneIntegrationsOpen) return undefined;
    let active = true;
    let pending = false;
    const refreshMqttStatus = async () => {
      if (pending) return;
      pending = true;
      try {
        const status = await apiRequest('/api/integrations/mqtt/status');
        if (active) setIfJsonChanged(setMqttStatus, status);
      } catch {}
      finally { pending = false; }
    };
    if (!mqttSettingsLoaded) {
      apiRequest('/api/integrations/mqtt/config').then((config) => {
        if (!active) return;
        setMqttConfig(config);
        setMqttActionsDraft(config.actions || []);
        setMqttSettingsLoaded(true);
      }).catch(() => {});
    }
    refreshMqttStatus();
    const timer = window.setInterval(refreshMqttStatus, 9000);
    return () => { active = false; window.clearInterval(timer); };
  }, [isTauriDesktop, isPhonePreview, mobileLayoutOpen, mqttSettingsLoaded, online, phoneIntegrationsOpen]);

  const phoneMqttVisible = isMobileCompanion && mobileSections.includes('mqtt');
  useEffect(() => {
    if (!phoneMqttVisible || !online) return undefined;
    let active = true;
    let pending = false;
    const refreshMqttStatus = async () => {
      if (pending || !isDocumentVisible()) return;
      pending = true;
      try {
        const status = await apiRequest('/api/integrations/mqtt/status');
        if (active) setIfJsonChanged(setMqttStatus, status);
      } catch {}
      finally { pending = false; }
    };
    refreshMqttStatus();
    const timer = window.setInterval(refreshMqttStatus, 7000);
    document.addEventListener('visibilitychange', refreshMqttStatus);
    return () => {
      active = false;
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', refreshMqttStatus);
    };
  }, [phoneMqttVisible, online]);

  useEffect(() => {
    if (!isTauriDesktop || !online || !mobileLayoutOpen || !phoneIntegrationsOpen || customActionsLoaded) return undefined;
    let active = true;
    apiRequest('/api/custom-actions').then((data) => {
      if (!active) return;
      setCustomActionWorkspaces(data.workspaces || {});
      setCustomActionsLoaded(true);
    }).catch(() => {});
    return () => { active = false; };
  }, [customActionsLoaded, isTauriDesktop, mobileLayoutOpen, online, phoneIntegrationsOpen]);

  const phoneCustomActionsVisible = isMobileCompanion && mobileSections.includes('custom_actions');
  useEffect(() => {
    if (!phoneCustomActionsVisible || !online) return undefined;
    let active = true;
    apiRequest(`/api/custom-actions?workspace=${encodeURIComponent(activeProfile)}`).then((data) => {
      if (active) setCustomPhoneActions(data.actions || []);
    }).catch(() => { if (active) setCustomPhoneActions([]); });
    return () => { active = false; };
  }, [activeProfile, online, phoneCustomActionsVisible]);

  useEffect(() => {
    if (!isTauriDesktop || !online || !mobileLayoutOpen || !phoneIntegrationsOpen || discordSettingsLoaded) return undefined;
    let active = true;
    apiRequest('/api/integrations/discord/config').then((config) => {
      if (!active) return;
      setDiscordConfig(config);
      setDiscordSettingsLoaded(true);
    }).catch(() => {});
    return () => { active = false; };
  }, [discordSettingsLoaded, isTauriDesktop, mobileLayoutOpen, online, phoneIntegrationsOpen]);

  const phoneDiscordVisible = isMobileCompanion && mobileSections.includes('discord');
  useEffect(() => {
    const desktopDiscordVisible = isTauriDesktop && !isPhonePreview && mobileLayoutOpen && phoneIntegrationsOpen;
    if ((!desktopDiscordVisible && !phoneDiscordVisible) || (isPhonePreview && !phoneDiscordVisible)) return undefined;
    if (!online) return undefined;
    let active = true;
    let pending = false;
    const refreshDiscordStatus = async () => {
      if (pending || !isDocumentVisible()) return;
      pending = true;
      try {
        const status = await apiRequest('/api/integrations/discord/status');
        if (active) setIfJsonChanged(setDiscordStatus, status);
      } catch {}
      finally { pending = false; }
    };
    refreshDiscordStatus();
    const timer = window.setInterval(refreshDiscordStatus, 7000);
    document.addEventListener('visibilitychange', refreshDiscordStatus);
    return () => {
      active = false;
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', refreshDiscordStatus);
    };
  }, [isPhonePreview, isTauriDesktop, mobileLayoutOpen, online, phoneDiscordVisible, phoneIntegrationsOpen]);


  useEffect(() => () => {
    Object.values(volumeTimers.current).forEach(clearTimeout);
    clearTimeout(seekTimer.current);
  }, []);

  useEffect(() => {
    if (isMobileCompanion) return;
    try { window.localStorage.setItem('pulsedeck-profiles', JSON.stringify(serializeWorkspaceProfiles(profiles))); }
    catch { /* Keep profile edits in memory when browser storage is unavailable. */ }
  }, [profiles, isMobileCompanion]);

  useEffect(() => {
    if (!online || !apiToken) return undefined;
    let active = true;
    let fetching = false;
    let timer = null;
    const refreshSettings = async () => {
      if (fetching || (isMobileCompanion && !isDocumentVisible())) return;
      fetching = true;
      const revisionAtStart = phoneSettingsSaveRevision.current;
      try {
        const saved = await apiRequest(`/api/phone-dashboard?refresh=${Date.now()}`);
        let next = {
          layouts: saved.layouts && typeof saved.layouts === 'object' ? saved.layouts : {},
          launcher_apps: saved.launcher_apps && typeof saved.launcher_apps === 'object' ? saved.launcher_apps : {},
          workspaces: Array.isArray(saved.workspaces) ? saved.workspaces : [],
        };
        if (isTauriDesktop) {
          const legacy = legacyPhoneSettings.current;
          const shouldMigrate = !Object.keys(next.layouts).length && Object.keys(legacy.layouts || {}).length
            || !Object.keys(next.launcher_apps).length && Object.keys(legacy.launcher_apps || {}).length
            || !next.workspaces.length && (legacy.workspaces || []).length;
          if (shouldMigrate) {
            next = await apiRequest('/api/phone-dashboard', { method: 'PUT', body: {
              layouts: Object.keys(next.layouts).length ? next.layouts : legacy.layouts || {},
              launcher_apps: Object.keys(next.launcher_apps).length ? next.launcher_apps : legacy.launcher_apps || {},
              workspaces: next.workspaces.length ? next.workspaces : legacy.workspaces || [],
            } });
          }
        }
        if (active) {
          const revisionIsCurrent = !isMobileCompanion
            || acceptPhoneDashboardRevision(phoneDashboardSettingsRevision, saved.revision);
          if (!revisionIsCurrent) {
            setPhoneDashboardSettingsAvailable(true);
            setPhoneDashboardSettingsLoadError('');
            setPhoneDashboardSettingsLoaded(true);
            return;
          }
          const localSettingsChanged = isTauriDesktop && (
            phoneDashboardSettingsDirtyRef.current
            || phoneSettingsSaveRevision.current !== revisionAtStart
          );
          if (!localSettingsChanged) {
            setIfJsonChanged(setPhoneDashboardSettings, next);
            phoneDashboardSavedSnapshot.current = JSON.parse(JSON.stringify(next));
            setPhoneDashboardSettingsDirty(false);
            phoneDashboardSettingsDirtyRef.current = false;
          } else if (phoneDashboardSettingsDirtyRef.current) {
            setPhoneDashboardSettingsDirty(true);
          }
          setPhoneDashboardSettingsAvailable(true);
          setPhoneDashboardSettingsLoadError('');
          setPhoneDashboardSettingsLoaded(true);
          if (isMobileCompanion) notifyNativePhoneSettings(true, next.workspaces.length, Object.keys(next.layouts).length);
        }
      } catch (error) {
        if (active) {
          setPhoneDashboardSettingsAvailable(false);
          const message = error?.message || 'The PC did not return phone layout settings.';
          setPhoneDashboardSettingsLoadError(message);
          setPhoneDashboardSettingsLoaded(true);
          if (isMobileCompanion) notifyNativePhoneSettings(false, 0, 0, message);
        }
      } finally {
        fetching = false;
      }
    };
    const onVisibilityChange = () => {
      if (!isMobileCompanion) return;
      if (!isDocumentVisible()) {
        if (timer) window.clearInterval(timer);
        timer = null;
        return;
      }
      if (phoneDashboardStreamActive) {
        if (timer) window.clearInterval(timer);
        timer = null;
        return;
      }
      refreshSettings();
      if (!timer) timer = window.setInterval(refreshSettings, 8000);
    };
    if (isMobileCompanion) {
      document.addEventListener('visibilitychange', onVisibilityChange);
      onVisibilityChange();
    } else {
      refreshSettings();
    }
    return () => {
      active = false;
      if (timer) window.clearInterval(timer);
      if (isMobileCompanion) document.removeEventListener('visibilitychange', onVisibilityChange);
    };
  }, [online, apiToken, isTauriDesktop, isMobileCompanion, phoneDashboardStreamActive]);

  useEffect(() => {
    if (!isMobileCompanion || !phoneDashboardSettingsLoaded || !phoneDashboardSettingsAvailable) return;
    const savedWorkspaces = Array.isArray(phoneDashboardSettings.workspaces) ? phoneDashboardSettings.workspaces : [];
    const authoritativeProfiles = hydrateProfiles(savedWorkspaces);
    if (JSON.stringify(serializeWorkspaceProfiles(profiles)) !== JSON.stringify(serializeWorkspaceProfiles(authoritativeProfiles))) {
      setProfiles(authoritativeProfiles);
    }
  }, [isMobileCompanion, phoneDashboardSettingsLoaded, phoneDashboardSettingsAvailable, phoneDashboardSettings.workspaces, profiles]);

  useEffect(() => {
    if (!isTauriDesktop || isPhonePreview || !phoneDashboardSettingsLoaded || !phoneDashboardSettingsAvailable) return;
    const workspaces = serializeWorkspaceProfiles(profiles);
    if (JSON.stringify(phoneDashboardSettings.workspaces || []) === JSON.stringify(workspaces)) return;
    phoneSettingsSaveRevision.current += 1;
    setPhoneDashboardSettings((current) => ({ ...current, workspaces }));
    phoneDashboardSettingsDirtyRef.current = true;
    setPhoneDashboardSettingsDirty(true);
  }, [profiles, isTauriDesktop, isPhonePreview, phoneDashboardSettingsLoaded, phoneDashboardSettingsAvailable, phoneDashboardSettings.workspaces]);

  useEffect(() => {
    if (!isMobileCompanion) return;
    const selected = profiles.some((item) => item.id === activeProfile) ? activeProfile : 'windows';
    if (selected !== activeProfile) setActiveProfile(selected);
    try { window.localStorage.setItem('pulsedeck-mobile-profile', selected); } catch {}
  }, [activeProfile, isMobileCompanion, profiles]);

  useEffect(() => {
    if (!isMobileCompanion) return;
    let saved = '';
    try { saved = window.localStorage.getItem(`pulsedeck-mobile-page-${activeProfile}`) || ''; } catch {}
    const selected = shownPhonePages.some((page) => page.id === saved)
      ? saved : shownPhonePages.some((page) => page.id === mobileLayout.active_page)
        ? mobileLayout.active_page : mobileLayout.home_page;
    setMobileSelectedPageId(selected);
    try { window.localStorage.setItem(`pulsedeck-mobile-page-${activeProfile}`, selected); } catch {}
  }, [activeProfile, isMobileCompanion, mobileLayout.active_page, mobileLayout.home_page, shownPhonePageIds]);

  useEffect(() => {
    const seconds = mobileLayout.return_home_after_seconds;
    if (!isMobileCompanion || !phoneDashboardSettingsLoaded || !seconds || pageId === mobileLayout.home_page) return undefined;
    let timer = null;
    const scheduleReturn = () => {
      if (timer) window.clearTimeout(timer);
      timer = null;
      if (document.visibilityState === 'hidden') return;
      timer = window.setTimeout(() => {
        setMobileSelectedPageId(mobileLayout.home_page);
        try { window.localStorage.setItem(`pulsedeck-mobile-page-${activeProfile}`, mobileLayout.home_page); } catch {}
      }, seconds * 1000);
    };
    scheduleReturn();
    document.addEventListener('visibilitychange', scheduleReturn);
    return () => {
      if (timer) window.clearTimeout(timer);
      document.removeEventListener('visibilitychange', scheduleReturn);
    };
  }, [activeProfile, isMobileCompanion, mobileLayout.home_page, mobileLayout.return_home_after_seconds, pageId, phoneDashboardSettingsLoaded]);

  useEffect(() => {
    if (!isPhonePreview) return undefined;
    const receiveSelection = (event) => {
      if (event.origin !== window.location.origin || event.source !== window.parent) return;
      if (event.data?.type === 'pulsedeck-phone-preview-mode') {
        setPhonePreviewInteractive(event.data.interactive === true);
        return;
      }
      if (event.data?.type !== 'pulsedeck-phone-widget-selection') return;
      setPhonePreviewSelectedWidget(typeof event.data.widget === 'string' ? event.data.widget : '');
    };
    const handlePreviewDraft = (event) => {
      if (event.key !== 'pulsedeck-phone-preview-draft' || !event.newValue) return;
      try {
        const draft = JSON.parse(event.newValue);
        if (!draft || typeof draft.profile !== 'string') return;
        setPhonePreviewDraft(draft);
        setActiveProfile(draft.profile);
        if (typeof draft.page === 'string') setMobileSelectedPageId(draft.page);
      } catch {}
    };
    window.addEventListener('message', receiveSelection);
    window.addEventListener('storage', handlePreviewDraft);
    return () => {
      window.removeEventListener('message', receiveSelection);
      window.removeEventListener('storage', handlePreviewDraft);
    };
  }, [isPhonePreview]);

  useEffect(() => {
    if (!isTauriDesktop || isPhonePreview || !mobileLayout.pages.some((page) => page.id === pageId)) return;
    const draft = {
      profile: activeProfile,
      page: pageId,
      layout: mobileLayout,
      launcher_apps: phoneDashboardSettings.launcher_apps || {},
    };
    try {
      window.localStorage.setItem('pulsedeck-mobile-profile', activeProfile);
      window.localStorage.setItem(`pulsedeck-mobile-page-${activeProfile}`, pageId);
      window.localStorage.setItem('pulsedeck-phone-preview-draft', JSON.stringify(draft));
    } catch {}
  }, [activeProfile, isTauriDesktop, isPhonePreview, mobileLayout, pageId, phoneDashboardSettings.launcher_apps]);

  useEffect(() => {
    if (!showDesktopTools) return undefined;
    const receiveCanvasEdit = (event) => {
      const message = event.data;
      if (event.origin !== window.location.origin || event.source !== phonePreviewRef.current?.contentWindow) return;
      if (message?.type === 'pulsedeck-phone-widget-select' && ALL_PHONE_WIDGET_IDS.includes(message.widget)) {
        setSelectedPhoneWidgetId(message.widget);
        event.source.postMessage({ type: 'pulsedeck-phone-widget-selection', widget: message.widget }, window.location.origin);
        document.querySelector(`[data-phone-widget-editor="${message.widget}"]`)?.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
        return;
      }
      if (message?.type !== 'pulsedeck-phone-layout-change' || typeof message.profile !== 'string' ||
          typeof message.page !== 'string' || !message.layout) return;
      updatePhoneDashboardSettings((current) => {
        const layout = normalizeMobileLayout(message.layout);
        return { ...current, layouts: { ...(current.layouts || {}), [message.profile]: layout } };
      });
    };
    window.addEventListener('message', receiveCanvasEdit);
    return () => window.removeEventListener('message', receiveCanvasEdit);
  }, [showDesktopTools]);

  const openProfileEditor = (item = null) => {
    setRecordingShortcutIndex(null);
    setRecordWinModifier(false);
    setProfileDraft(item ? {
      id: item.id, label: item.label, app: item.app || '',
      matchApps: (item.matchApps || []).join(', '),
      macros: item.macros.map(({ id, label, sub, shortcut }) => ({ id, label, sub, shortcut })),
    } : { id: '', label: '', app: '', matchApps: '', macros: [] });
    setProfileEditorOpen(true);
  };

  const startShortcutRecording = async (index) => {
    if (recordingShortcutIndex !== null) {
      try { await apiRequest('/api/shortcuts/record/stop', { method: 'POST', body: {} }); } catch { /* Stop locally even if the host disconnected. */ }
      setRecordingShortcutIndex(null);
      return;
    }
    try {
      await apiRequest('/api/shortcuts/record/start', { method: 'POST', body: {} });
      setRecordingShortcutIndex(index);
      setRecordWinModifier(false);
      setToast('Recording · use Win toggle if the Windows key is not detected');
    } catch (error) {
      setToast(error.message || 'Could not start shortcut recording');
    }
  };

  const stopShortcutRecording = async () => {
    try { await apiRequest('/api/shortcuts/record/stop', { method: 'POST', body: {} }); } catch { /* Stop locally even if the host disconnected. */ }
    setRecordingShortcutIndex(null);
    setRecordWinModifier(false);
    setToast('Shortcut recording cancelled');
  };

  const toggleRecordWinModifier = async () => {
    const win = !recordWinModifier;
    try {
      const result = await apiRequest('/api/shortcuts/record/modifier', { method: 'POST', body: { win } });
      setRecordWinModifier(Boolean(result.win));
      setToast(result.win ? 'Win will be added to the next chord' : 'Win modifier cleared');
    } catch (error) {
      setToast(error.message || 'Could not set the Win modifier');
    }
  };

  const closeProfileEditor = () => {
    setProfileEditorOpen(false);
    if (recordingShortcutIndex !== null) stopShortcutRecording();
  };

  useEffect(() => {
    if (recordingShortcutIndex === null) return undefined;
    let active = true;
    let pollTimer;
    const pollRecording = async () => {
      try {
        const status = await apiRequest('/api/shortcuts/record/status');
        if (!active) return;
        setRecordWinModifier(Boolean(status.force_windows_modifier));
        if (status.active) {
          const capturedSteps = [...(status.strokes || []), ...(status.current_stroke ? [status.current_stroke] : [])];
          if (capturedSteps.length) setToast(`Recording · ${formatShortcutLabel(capturedSteps.join(', '))}`);
          pollTimer = window.setTimeout(pollRecording, 100);
          return;
        }
        if (status.shortcut) {
          const shortcut = status.shortcut;
          setProfileDraft((draft) => draft && ({
              ...draft,
              macros: draft.macros.map((macro, index) => index === recordingShortcutIndex ? {
                ...macro,
                shortcut,
                sub: !macro.sub || macro.sub === formatShortcutLabel(macro.shortcut) ? formatShortcutLabel(shortcut) : macro.sub,
              } : macro),
            }));
          setToast(`Recorded ${formatShortcutLabel(shortcut)}`);
        } else if (status.error) setToast(status.error);
        else if (status.cancelled) setToast('Shortcut recording cancelled');
        setRecordingShortcutIndex(null);
        setRecordWinModifier(false);
      } catch (error) {
        if (active) {
          setToast(error.message || 'Shortcut recording stopped');
          setRecordingShortcutIndex(null);
        }
      }
    };
    pollRecording();
    return () => {
      active = false;
      window.clearTimeout(pollTimer);
      apiRequest('/api/shortcuts/record/stop', { method: 'POST', body: {} }).catch(() => {});
    };
  }, [recordingShortcutIndex]);

  const saveProfileDraft = (event) => {
    event.preventDefault();
    const label = profileDraft.label.trim();
    if (!label || !profileDraft.macros.length || profileDraft.macros.some((macro) => !macro.shortcut)) return;
    const id = profileDraft.id || `custom-${Date.now().toString(36)}`;
    const existing = profiles.find((item) => item.id === id);
    const macros = profileDraft.macros.map((macro, index) => {
      const original = existing?.macros.find((item) => item.id === macro.id);
      const shortcutLabel = SAFE_SHORTCUTS.find(([value]) => value === macro.shortcut)?.[1] || macro.shortcut;
      return {
        ...original,
        id: macro.id || `custom-action-${Date.now().toString(36)}-${index}`,
        label: macro.label.trim(), sub: macro.sub.trim() || shortcutLabel,
        shortcut: macro.shortcut, icon: original?.icon || Shapes,
        color: original?.color || 'text-[#b9a2d5]', bg: original?.bg || 'bg-[#b9a2d5]/10 border-[#b9a2d5]/20',
      };
    });
    const saved = {
      ...(existing || {}), id, label, app: profileDraft.app.trim() || `${label}.exe`,
      matchApps: profileDraft.matchApps.split(',').map((name) => name.trim().toLowerCase()).filter(Boolean),
      icon: existing?.icon || Shapes, accent: existing?.accent || 'from-[#b9a2d5]/20 via-[#b9a2d5]/10 to-transparent', macros,
    };
    setProfiles((current) => existing ? current.map((item) => item.id === id ? saved : item) : [...current, saved]);
    setActiveProfile(id);
    setAutoSwitch(false);
    setProfileEditorOpen(false);
    setRecordingShortcutIndex(null);
    setToast(`Profile saved · ${label}`);
  };

  const deleteProfile = (id) => {
    if (Object.prototype.hasOwnProperty.call(PROFILES, id)) return;
    setProfiles((current) => current.filter((item) => item.id !== id));
    if (activeProfile === id) setActiveProfile('windows');
    setProfileEditorOpen(false);
    setRecordingShortcutIndex(null);
    setToast('Custom profile deleted');
  };

  const saveObsIntegration = async () => {
    setObsConfigBusy(true);
    try {
      const status = await apiRequest('/api/integrations/obs/config', {
        method: 'PUT',
        body: { enabled: obsConfig.enabled, host: obsConfig.host, port: Number(obsConfig.port), password: obsPassword },
      });
      const config = await apiRequest('/api/integrations/obs/config');
      setIfJsonChanged(setObsStatus, status);
      obsConfigDraftDirty.current = false;
      setObsConfig(config);
      setObsPassword('');
      setToast(status.connected ? 'OBS connected' : status.message || 'OBS settings saved');
    } catch (error) {
      setToast(`OBS settings could not be saved · ${error.message}`);
    } finally {
      setObsConfigBusy(false);
    }
  };

  const controlObs = async (action, scene = '') => {
    const ok = await triggerBackend('/api/integrations/obs/action', { action, scene, workspace: activeProfile, page_id: pageId });
    if (ok) {
      try { setIfJsonChanged(setObsStatus, await apiRequest('/api/integrations/obs/status')); }
      catch {}
    }
  };

  const saveHomeAssistantIntegration = async () => {
    setHomeAssistantConfigBusy(true);
    try {
      const entities = [...new Set(homeAssistantEntitiesText.split(/[\s,;]+/).map((id) => id.trim()).filter(Boolean))];
      const result = await apiRequest('/api/integrations/home-assistant/config', {
        method: 'PUT',
        body: { enabled: homeAssistantConfig.enabled, base_url: homeAssistantConfig.base_url, token: homeAssistantToken, entities },
      });
      const config = await apiRequest('/api/integrations/home-assistant/config');
      setIfJsonChanged(setHomeAssistantStatus, result);
      setHomeAssistantConfig(config);
      setHomeAssistantEntitiesText((config.entities || []).join(', '));
      setHomeAssistantSettingsLoaded(true);
      setHomeAssistantToken('');
      if (config.enabled && config.token_configured) {
        try {
          const available = await apiRequest('/api/integrations/home-assistant/entities');
          setHomeAssistantEntities(available.entities || []);
        } catch { setHomeAssistantEntities([]); }
      } else {
        setHomeAssistantEntities([]);
      }
      setToast(result.connected ? 'Home Assistant connected' : result.message || 'Home Assistant settings saved');
    } catch (error) {
      setToast(`Home Assistant settings could not be saved · ${error.message}`);
    } finally {
      setHomeAssistantConfigBusy(false);
    }
  };

  const controlHomeAssistant = async (entityId, action = 'toggle', value) => {
    const ok = await triggerBackend('/api/integrations/home-assistant/action', {
      entity_id: entityId,
      action,
      ...(action === 'brightness' ? { brightness: value } : action === 'color_temp' ? { color_temp_kelvin: value } : {}),
      workspace: activeProfile,
      page_id: pageId,
    });
    if (ok) {
      try { setIfJsonChanged(setHomeAssistantStatus, await apiRequest('/api/integrations/home-assistant/status')); }
      catch {}
    }
  };

  const saveMqttIntegration = async () => {
    setMqttConfigBusy(true);
    try {
      const actions = mqttActionsDraft.filter((item) => item.label?.trim() && item.topic?.trim()).map((item) => ({
        id: item.id || `mqtt-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`,
        label: item.label.trim(), topic: item.topic.trim(), payload: item.payload || '', qos: Number(item.qos) === 1 ? 1 : 0,
      }));
      const status = await apiRequest('/api/integrations/mqtt/config', {
        method: 'PUT',
        body: { enabled: mqttConfig.enabled, host: mqttConfig.host, port: Number(mqttConfig.port), username: mqttConfig.username, password: mqttPassword, tls: mqttConfig.tls, actions },
      });
      const config = await apiRequest('/api/integrations/mqtt/config');
      setIfJsonChanged(setMqttStatus, status);
      setMqttConfig(config);
      setMqttActionsDraft(config.actions || []);
      setMqttPassword('');
      setMqttSettingsLoaded(true);
      setToast(status.connected ? 'MQTT broker connected' : status.message || 'MQTT settings saved');
    } catch (error) {
      setToast(`MQTT settings could not be saved · ${error.message}`);
    } finally {
      setMqttConfigBusy(false);
    }
  };

  const controlMqtt = async (actionId) => {
    const ok = await triggerBackend('/api/integrations/mqtt/action', {
      action_id: actionId, workspace: activeProfile, page_id: pageId,
    });
    if (ok) setToast('MQTT action sent');
  };

  const updateWorkspaceCustomActions = (update) => setCustomActionWorkspaces((current) => ({
    ...current,
    [activeProfile]: update([...(current[activeProfile] || [])]),
  }));

  const addCustomAction = () => updateWorkspaceCustomActions((actions) => [...actions, {
    id: `action-${Date.now().toString(36)}`,
    label: 'New action',
    steps: [{ kind: 'shortcut', shortcut: 'alt+f10', app_id: '', media_action: 'play_pause', player_id: '' }],
  }]);

  const saveCustomActions = async () => {
    setCustomActionsBusy(true);
    try {
      const result = await apiRequest('/api/custom-actions', { method: 'PUT', body: { workspaces: customActionWorkspaces } });
      setCustomActionWorkspaces(result.workspaces || {});
      setCustomActionsLoaded(true);
      setToast('Custom actions saved to this PC');
    } catch (error) {
      setToast(`Custom actions could not be saved · ${error.message}`);
    } finally {
      setCustomActionsBusy(false);
    }
  };

  const controlCustomAction = async (actionId) => {
    const ok = await triggerBackend('/api/custom-actions/run', { action_id: actionId, workspace: activeProfile, page_id: pageId });
    if (ok) setToast('Custom action completed');
  };

  const saveDiscordIntegration = async () => {
    setDiscordConfigBusy(true);
    try {
      const status = await apiRequest('/api/integrations/discord/config', { method: 'PUT', body: discordConfig });
      const config = await apiRequest('/api/integrations/discord/config');
      setIfJsonChanged(setDiscordStatus, status);
      setDiscordConfig(config);
      setDiscordSettingsLoaded(true);
      setToast(status.app_running ? 'Discord controls are ready' : status.message);
    } catch (error) {
      setToast(`Discord settings could not be saved · ${error.message}`);
    } finally {
      setDiscordConfigBusy(false);
    }
  };

  const controlDiscord = async (action) => {
    const ok = await triggerBackend('/api/integrations/discord/action', { action, workspace: activeProfile, page_id: pageId });
    if (ok) setToast(action === 'mute' ? 'Discord mute keybind sent' : 'Discord deafen keybind sent');
  };

  const triggerBackend = async (endpoint, payload = {}) => {
    if (isPhonePreview) return false;
    try {
      await apiRequest(endpoint, { method: 'POST', body: payload });
      return true;
    } catch (error) {
      setToast(error.message || 'Command failed');
      return false;
    }
  };

  const fireMacro = async (macro) => {
    setBusyMacroId(macro.id);
    if (navigator.vibrate) navigator.vibrate(20);
    setToast(`${macro.label} · ${macro.sub}`);
    try {
      if (macro.shortcut === 'duck_spotify') handleVolume('spotify', 15);
      else {
        const ok = await triggerBackend('/api/hotkey', { shortcut: macro.shortcut, label: macro.label });
        if (ok && macro.shortcut === 'windows+print screen') setToast('Screenshot saved to Pictures\\Screenshots');
        else if (ok && macro.shortcut === 'windows+l') setToast('Locking PC');
      }
    } finally {
      window.setTimeout(() => setBusyMacroId((current) => current === macro.id ? null : current), 240);
    }
  };

  const launchApp = async (appItem) => {
    setToast(`Opening ${appItem.label}…`);
    if (await triggerBackend('/api/apps/open', { app_id: appItem.id, workspace: activeProfile })) {
      setToast(`${appItem.label} opened`);
    }
  };

  const saveLauncherApps = (nextApps) => updatePhoneDashboardSettings((current) => ({
    ...current,
    launcher_apps: { ...(current.launcher_apps || {}), [activeProfile]: nextApps },
  }));

  const handleMedia = (action, label) => {
    if (navigator.vibrate) navigator.vibrate(15);
    const previousPlaying = isPlaying;
    if (action === 'play_pause') {
      const nextPlaying = !previousPlaying;
      pendingPlayback.current = { value: nextPlaying, expiresAt: Date.now() + 5000 };
      setIsPlaying(nextPlaying);
    }
    setToast(label);
    triggerBackend('/api/media', { action, player_id: selectedMediaPlayer || null }).then((ok) => {
      if (!ok && action === 'play_pause') {
        pendingPlayback.current = null;
        setIsPlaying(previousPlaying);
      }
    });
  };


  const handleVolume = (target, val) => {
    const revision = (volumeRevisions.current[target] || 0) + 1;
    volumeRevisions.current[target] = revision;
    pendingVolumes.current[target] = { revision, value: val, expiresAt: Date.now() + 5000 };
    setVolumes((current) => ({
      ...current,
      master: target === 'master' ? val : current.master,
      apps: current.apps.map((audioApp) => audioApp.id === target ? { ...audioApp, volume: val } : audioApp),
    }));
    clearTimeout(volumeTimers.current[target]);
    volumeTimers.current[target] = setTimeout(() => {
      triggerBackend('/api/volume', { target, level: val / 100 }).then((ok) => {
        if (volumeRevisions.current[target] !== revision) return;
        if (!ok) delete pendingVolumes.current[target];
      });
    }, 180);
  };

  const handleSeek = (position) => {
    const value = Number(position);
    pendingSeek.current = { value, expiresAt: Date.now() + 5000 };
    setMediaTimeline((current) => ({ ...current, position: value, updatedAt: Date.now() }));
    clearTimeout(seekTimer.current);
    seekTimer.current = setTimeout(() => {
      triggerBackend('/api/media', { action: 'seek', position: value, player_id: selectedMediaPlayer || null }).then((ok) => {
        if (!ok) pendingSeek.current = null;
      });
    }, 220);
  };

  const frameWidth = showDesktopTools ? '' : 'max-w-[1440px]';

  return (
    <MotionConfig reducedMotion="user">
    <main data-theme="dark" data-palette={appearance.theme} data-font={appearance.font} data-bg={appearance.bg} data-mobile-app={isMobileCompanion || isPhonePreview ? 'true' : undefined} data-phone-preview={isPhonePreview ? 'true' : undefined} data-phone-preview-interactive={phonePreviewInteractive ? 'true' : undefined} data-phone-configurator={showDesktopTools ? 'true' : undefined} className="deck-shell min-h-screen overflow-x-clip px-3 py-4 text-zinc-100 sm:px-6 sm:py-6 lg:px-10 lg:py-8">
      <div className="pd-bg-layer" aria-hidden="true" />
      <div className="deck-orb deck-orb-one" />
      <div className="deck-orb deck-orb-two" />
      {appearanceOpen && <AppearancePopover appearance={appearance} onChange={updateAppearance} onClose={() => setAppearanceOpen(false)} />}
      <div className={`deck-content relative z-10 mx-auto flex min-h-[calc(100vh-2rem)] w-full flex-col ${frameWidth}${showDesktopTools ? ' tauri-app-layout' : ''}`}>
        {showDesktopTools && <aside className="phone-link-sidebar" aria-label="Connected phone status">
          <div className="phone-sidebar-heading">
            <div className="flex min-w-0 items-center gap-2.5">
              <div className="section-icon icon-violet"><Smartphone className="h-4 w-4" /></div>
              <div className="min-w-0">
                <h2 className="section-title">Connected phone</h2>
                <p className="section-subtitle">Your device</p>
              </div>
            </div>
            <SpringButton type="button" className="icon-button" disabled={!online} onClick={() => setPhoneListRefresh((value) => value + 1)} aria-label="Refresh connected phone status" title="Refresh phone status">
              <RefreshCw className="h-4 w-4" />
            </SpringButton>
          </div>

          {activePhone ? <>
            <div className="phone-sidebar-device">
              <div className={`connection-icon ${activePhone.connected ? 'connected' : ''}`}><Smartphone className="h-4 w-4" /></div>
              <div className="min-w-0 flex-1">
                <p className="truncate text-sm font-semibold text-zinc-100">{activePhone.name}</p>
                <p className="mt-0.5 text-[10px] text-zinc-500">{activePhone.connected ? 'Connected to this PC' : activePhone.last_seen ? `Last connected ${new Date(activePhone.last_seen * 1000).toLocaleString(undefined, { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' })}` : 'Paired with this PC'}</p>
              </div>
              <SpringButton type="button" className="connection-action" disabled={phoneActionPending === activePhone.id} onClick={() => removePhone(activePhone)}>
                {phoneActionPending === activePhone.id ? 'Removing…' : 'Unpair'}
              </SpringButton>
            </div>
            <div className="phone-device-indicators" aria-label="Phone details">
              <div><Wifi className="h-4 w-4" /><span>Wi-Fi</span><strong>{activePhone.wifi_connected == null ? 'No phone report yet' : activePhone.wifi_connected ? 'Connected' : 'Off'}</strong></div>
              <div><Bluetooth className="h-4 w-4" /><span>Bluetooth</span><strong>{activePhone.bluetooth_enabled == null ? 'No phone report yet' : activePhone.bluetooth_enabled ? 'On' : 'Off'}</strong></div>
              <div><Battery className="h-4 w-4" /><span>Battery</span><strong>{Number.isInteger(activePhone.battery) ? `${activePhone.battery}%` : 'No phone report yet'}</strong></div>
            </div>
            {connectedPhones.length > 1 && <p className="phone-extra-count">+ {connectedPhones.length - 1} more paired phone{connectedPhones.length === 2 ? '' : 's'}</p>}
            <p className="phone-data-note">{activePhone.connection_type ? `Phone API route · ${activePhone.connection_type.toUpperCase()}` : activePhone.presence_updated_at ? 'Phone details are syncing.' : 'Open the PulseDeck app on this phone to start syncing its details.'}</p>
          </> : <div className="phone-sidebar-empty">
            <div className="phone-sidebar-empty-icon"><Smartphone className="h-7 w-7" /></div>
            <p className="text-sm font-semibold text-zinc-200">No phone connected</p>
            <p className="text-xs leading-relaxed text-zinc-500">Scan this code with your phone on the same local network. A wired PC connection works too.</p>
          </div>}

          {!activePhone && <div className="phone-pair-card">
            <p className="text-xs leading-relaxed text-zinc-400">Connect your phone to PulseDeck to see its status here.</p>
            <SpringButton type="button" className="phone-qr-open" onClick={() => setPhoneQrOpen(true)}>Open QR code</SpringButton>
          </div>}
        </aside>}
        {showDesktopTools && phoneQrOpen && <div className="phone-qr-backdrop" role="presentation" onMouseDown={(event) => { if (event.target === event.currentTarget) setPhoneQrOpen(false); }}>
          <section className="phone-qr-dialog" role="dialog" aria-modal="true" aria-labelledby="phone-qr-title">
            <button type="button" className="phone-qr-close" aria-label="Close QR code" onClick={() => setPhoneQrOpen(false)}><X className="h-4 w-4" /></button>
            <h2 id="phone-qr-title">{activePhone?.name ? `Reconnect ${activePhone.name}` : 'Connect your phone'}</h2>
            <p className="phone-qr-description">Choose how your phone will reach PulseDeck on this PC.</p>
            <div className="phone-connection-tabs" role="tablist" aria-label="Phone connection methods">
              <button type="button" role="tab" aria-selected={phoneConnectionMethod === 'qr'} className={phoneConnectionMethod === 'qr' ? 'is-selected' : ''} onClick={() => setPhoneConnectionMethod('qr')}>QR</button>
              <button type="button" role="tab" aria-selected={phoneConnectionMethod === 'wifi'} className={phoneConnectionMethod === 'wifi' ? 'is-selected' : ''} onClick={() => setPhoneConnectionMethod('wifi')}>Wi-Fi</button>
              <button type="button" role="tab" aria-selected={phoneConnectionMethod === 'usb'} className={phoneConnectionMethod === 'usb' ? 'is-selected' : ''} onClick={() => setPhoneConnectionMethod('usb')}>USB</button>
              <button type="button" role="tab" aria-selected={phoneConnectionMethod === 'bluetooth'} className={phoneConnectionMethod === 'bluetooth' ? 'is-selected' : ''} onClick={() => setPhoneConnectionMethod('bluetooth')}>Bluetooth</button>
            </div>
            {phoneConnectionMethod === 'bluetooth' ? <div className="phone-connect-info"><strong>Connect an Android phone over Bluetooth LE</strong><span>Start the Bluetooth link in Phone tools, then scan for the phone here. Bluetooth carries live device status; dashboard controls continue over Wi-Fi or USB.</span><button type="button" className="phone-qr-dismiss" onClick={startPhoneBluetooth}>Find phone over Bluetooth</button>{phoneBluetoothMessage && <span role="status">{phoneBluetoothMessage}</span>}</div> : phoneConnectionMethod === 'usb' ? <div className="phone-connect-info"><strong>Connect directly over USB</strong><span>Connect your Android phone, enable USB debugging, and accept this PCÃƒÂ¢Ã¢â€šÂ¬Ã¢â€žÂ¢s authorization prompt. This uses ADB port reversal; USB tethering is not used.</span><button type="button" className="phone-qr-dismiss" disabled={usbConnectionPending} onClick={async () => { setUsbConnectionPending(true); setUsbConnectionMessage(''); try { const message = await window.__TAURI__.core.invoke('connect_usb_phone'); setUsbConnectionMessage(message); } catch (error) { setUsbConnectionMessage(String(error)); } finally { setUsbConnectionPending(false); } }}>{usbConnectionPending ? 'Connecting…' : 'Connect USB phone'}</button>{usbConnectionMessage && <span role="status">{usbConnectionMessage}</span>}</div> : connectionUrls.length ? phoneConnectionMethod === 'qr' ? (
              <div className="phone-qr-codes">{connectionUrls.map(({ url, pairingUrl, fingerprint }) => <div className="phone-qr-option" key={url}><div className="phone-qr-code"><Suspense fallback={<span className="phone-qr-loading" role="status">Preparing QR code…</span>}><QRCodeSVG value={pairingUrl} size={150} level="M" /></Suspense></div><span>{url.split('//').pop()}</span><small className="phone-cert-fingerprint">SHA-256 {fingerprint}</small></div>)}</div>
            ) : (
              <div className="phone-link-options">{connectionUrls.map(({ url, pairingUrl }) => <div className="phone-link-option" key={url}><div><strong>{url.split('//').pop()}</strong><span>Phone and PC must be on the same local network</span></div><button type="button" onClick={async () => { try { await navigator.clipboard.writeText(pairingUrl); setPhoneLinkCopied(true); window.setTimeout(() => setPhoneLinkCopied(false), 1800); } catch { setToast('Clipboard access is unavailable. Use the QR code instead.'); } }}>{phoneLinkCopied ? 'Copied' : <><Copy className="h-3.5 w-3.5" /> Copy link</>}</button></div>)}</div>
            ) : <div className="phone-qr-wait" role="status"><span>{connectionUrlError || (online ? 'Preparing paired connection methods…' : 'Sign in to PulseDeck to connect a phone.')}</span><button type="button" onClick={() => setPairingRefresh((value) => value + 1)} disabled={!online}>Retry</button></div>}
            <button type="button" className="phone-qr-dismiss" onClick={() => setPhoneQrOpen(false)}>Close</button>
          </section>
        </div>}
        <div className="tauri-app-main">
        <header className="deck-main-header mb-5 flex flex-wrap items-center justify-between gap-4 border-b border-white/[0.07] pb-5 sm:mb-7 sm:pb-6">
          <div className="flex items-center gap-3">
            <div className="brand-mark"><PulseDeckMark className="h-6 w-6" /></div>
            <div>
              <div className="flex items-center gap-2">
                <h1 className="text-sm font-bold tracking-[0.2em] text-white">PULSE<span className="brand-accent" style={{ color: '#b9a2d5' }}>DECK</span></h1>
                <span className="rounded-full border border-white/10 px-1.5 py-0.5 text-[9px] font-semibold tracking-wider text-zinc-500">BETA</span>
              </div>
              <p className="mt-0.5 text-[11px] text-zinc-500">{isMobileCompanion && !isPhonePreview
                ? online ? `PC connected · ${phoneConnectionRoute || 'secure API'}` : 'Reconnecting to PC…'
                : isPhonePreview ? 'Live phone preview' : 'Desktop control surface'}</p>
            </div>
          </div>

          {showDesktopTools && <div className="tauri-titlebar-drag-region" data-tauri-drag-region onDoubleClick={() => { void performDesktopWindowAction('toggle-maximize'); }} aria-hidden="true" />}
          <div className="deck-header-actions">
            {isMobileCompanion && <SpringButton type="button" className="pd-mobile-style-btn" aria-label="Appearance settings" title="Themes, fonts & background" onClick={() => setAppearanceOpen(true)}><Palette className="h-4 w-4" /></SpringButton>}
            {isMobileCompanion && <SpringButton type="button" className="icon-button" aria-label="Phone connection tools" title="Phone connection tools" onClick={() => window.PulseDeckNative?.postMessage(JSON.stringify({ event: 'phone_tools' }))}><SlidersHorizontal className="h-4 w-4" /></SpringButton>}
            {showDesktopTools && <SpringButton type="button" className="dashboard-editor-launch" onClick={() => setMobileLayoutOpen(true)} title="Edit the phone dashboard"><SlidersHorizontal className="h-4 w-4" /><span>Edit phone dashboard</span></SpringButton>}
            <SpringButton type="button" className="icon-button" aria-label="Open account" title="Account" onClick={() => window.location.assign('/?view=profile')}><UserRound className="h-4 w-4" /></SpringButton>
            {showDesktopTools && <div className="tauri-window-controls" aria-label="Window controls"><button type="button" className="tauri-window-control" aria-label="Minimize window" title="Minimize" onClick={() => { void performDesktopWindowAction('minimize'); }}><Minus className="h-4 w-4" /></button><button type="button" className="tauri-window-control" aria-label="Maximize or restore window" title="Maximize or restore" onClick={() => { void performDesktopWindowAction('toggle-maximize'); }}><Square className="h-3.5 w-3.5" /></button><button type="button" className="tauri-window-control tauri-window-close" aria-label="Close window" title="Close" onClick={() => { void performDesktopWindowAction('close'); }}><X className="h-4 w-4" /></button></div>}
          </div>
        </header>
        {showDesktopTools && activePhone && !activePhone.connected && <div className="phone-reconnect-banner" role="status">
          <div><strong>Cannot find {activePhone.name} right now.</strong><span>Open PulseDeck on your phone and connect both devices to the same local network, then scan the QR code to reconnect.</span></div>
          <button type="button" onClick={() => setPhoneQrOpen(true)}>Open QR code</button>
        </div>}





        {showDesktopTools && mobileLayoutOpen && <section className="mobile-layout-tools is-open" aria-label="Phone dashboard layout">
          <div className="mobile-layout-options phone-dashboard-editor">
            <header className="phone-editor-topbar pd-unified-topbar">
              <div className="tauri-titlebar-drag-region" data-tauri-drag-region onDoubleClick={() => { void performDesktopWindowAction('toggle-maximize'); }} aria-hidden="true" />
              <div className="pd-topbar-left">
                <div className="phone-editor-brand"><div className="phone-editor-brand-mark"><PulseDeckMark className="h-6 w-6" /></div><div><strong>PULSE<span>DECK</span></strong></div></div>
                <span className="pd-topbar-divider pd-hide-compact" aria-hidden="true" />
                <nav className="pd-inline-workspaces" aria-label="Deck workspaces">
                  {profiles.map((item) => {
                    const Icon = PHOSPHOR_PROFILE_ICONS[item.id] || item.icon || Shapes;
                    return <button type="button" key={item.id} aria-pressed={activeProfile === item.id} className={activeProfile === item.id ? 'is-active' : ''} onClick={() => { setAutoSwitch(false); setActiveProfile(item.id); }}><Icon className="h-3.5 w-3.5" /><span>{item.label}</span></button>;
                  })}
                  <button type="button" className="pd-ws-action" onClick={() => openProfileEditor(profile)} title="Manage current workspace"><Pencil className="h-3 w-3" /><span className="pd-hide-compact">Manage</span></button>
                  <button type="button" className="pd-ws-action" onClick={() => openProfileEditor()} title="Add workspace"><Plus className="h-3 w-3" /></button>
                </nav>
              </div>
              <div className="pd-topbar-right">
                <div className={`phone-editor-connection pd-status-pill pd-hide-compact${activePhone?.connected ? ' is-connected' : ''}`} role="status"><span />{activePhone?.connected ? `Connected · ${(activePhone.connection_type || 'wi-fi').toUpperCase()}` : activePhone ? 'Phone offline' : 'No phone'}</div>
                <button type="button" className="pd-topbar-btn is-accent" onClick={() => setAppearanceOpen(true)} title="Themes, fonts & background"><Palette className="h-3.5 w-3.5" /><span className="pd-hide-compact">Style</span></button>
                <button type="button" className="pd-topbar-btn" onClick={() => setPhoneQrOpen(true)}>{activePhone ? 'Reconnect' : 'Connect'}</button>
                <button type="button" className="pd-topbar-btn" onClick={() => setPhoneIntegrationsOpen((open) => !open)} aria-expanded={phoneIntegrationsOpen}><SlidersHorizontal className="h-3.5 w-3.5" /><span className="pd-hide-compact">Integrations</span></button>
                <button type="button" className="pd-topbar-btn" onClick={revertPhoneDashboardSettings} disabled={!phoneDashboardSettingsDirty || phoneDashboardSaving} title="Revert unsaved changes">Revert</button>
                <button type="button" className="pd-topbar-btn pd-primary-save" onClick={() => void savePhoneDashboardSettings()} disabled={!online || !phoneDashboardSettingsLoaded || !phoneDashboardSettingsAvailable || !phoneDashboardSettingsDirty || phoneDashboardSaving}><Save className="h-3.5 w-3.5" /><span>{phoneDashboardSaving ? 'Saving…' : 'Save'}</span></button>
                <div className="tauri-window-controls" aria-label="Window controls"><button type="button" className="tauri-window-control" aria-label="Minimize window" title="Minimize" onClick={() => { void performDesktopWindowAction('minimize'); }}><Minus className="h-4 w-4" /></button><button type="button" className="tauri-window-control" aria-label="Maximize or restore window" title="Maximize or restore" onClick={() => { void performDesktopWindowAction('toggle-maximize'); }}><Square className="h-3.5 w-3.5" /></button><button type="button" className="tauri-window-control tauri-window-close" aria-label="Close window" title="Close" onClick={() => { void performDesktopWindowAction('close'); }}><X className="h-4 w-4" /></button></div>
              </div>
            </header>
            {(!online || !phoneDashboardSettingsLoaded || !phoneDashboardSettingsAvailable || phoneDashboardSaveError || phoneDashboardSaving || phoneDashboardSettingsDirty) && (
              <div className={`pd-sync-banner${phoneDashboardSaveError || !phoneDashboardSettingsAvailable ? ' is-error' : ''}`} role="status">
                <span>{!online ? 'Connect PulseDeck to save your deck.' : !phoneDashboardSettingsLoaded ? 'Loading deck settings…' : !phoneDashboardSettingsAvailable ? `Deck settings unavailable: ${phoneDashboardSettingsLoadError || 'check the PC connection and try again.'}` : phoneDashboardSaveError ? `Could not save: ${phoneDashboardSaveError}` : phoneDashboardSaving ? 'Saving changes to this PC…' : 'Unsaved changes · press Save to sync them to your phone.'}</span>
                {phoneDashboardSaveError && <button type="button" onClick={() => void savePhoneDashboardSettings()}>Retry</button>}
              </div>
            )}
            <div className="phone-editor-workbench pd-three-col">
              <aside className="phone-editor-pages-panel" aria-label="Phone pages">
                <div className="phone-editor-panel-heading"><h2>Pages</h2><span>{shownPhonePages.length} shown</span></div>
                <div className="phone-page-tabs" role="tablist" aria-label="Phone pages">{mobileLayout.pages.map((page, index) => {
                  const label = getPhonePageLabel(page, mobileLayout.pages);
                  const isHome = page.id === mobileLayout.home_page;
                  return <button key={page.id} type="button" role="tab" aria-selected={page.id === pageId} aria-label={`${label}${isHome ? ', home page' : ''}${page.shown ? '' : ', hidden from phone'}`} className={`${page.id === pageId ? 'is-active' : ''}${isHome ? ' is-home' : ''}${page.shown ? '' : ' is-hidden'}`} onClick={() => selectPhonePage(page.id)}><small>{index + 1}</small><span>{label}</span>{isHome && <House className="phone-page-home-icon" aria-label="Home page" />}<em>{page.visible.length}</em></button>;
                })}</div>
                <select className="phone-editor-new-page" aria-label="Add page from template" value="" onChange={(event) => { const template = PHONE_PAGE_TEMPLATES.find((item) => item.id === event.target.value); if (template) addPhonePage(template); }} disabled={mobileLayout.pages.length >= 48}><option value="">＋ Add from template…</option>{PHONE_PAGE_TEMPLATES.map((template) => <option value={template.id} key={template.id}>{template.name}</option>)}</select>
                <button type="button" className="phone-editor-import-page" onClick={() => phonePageImportRef.current?.click()} disabled={mobileLayout.pages.length >= 48}>Import page</button>
                <input ref={phonePageImportRef} type="file" accept="application/json,.json" hidden onChange={importPhonePage} />
                <div className="phone-editor-page-note">First shown page opens on connect.</div>
              </aside>
              <main className="phone-editor-main pd-stage-main">
                <div className="pd-page-bar">
                  <div className="pd-page-bar-left">
                    <span className="phone-editor-eyebrow">{profile.label}</span>
                    <input className="pd-page-title-input" aria-label="Page name" value={activePhonePage.name} maxLength={32} onChange={(event) => updateMobileLayout((page) => ({ ...page, name: event.target.value }))} />
                    <label className="pd-page-shown-toggle"><input type="checkbox" checked={activePhonePage.shown} disabled={activePhonePage.shown && mobileLayout.pages.filter((page) => page.shown).length <= 1} onChange={(event) => setPhonePageShown(activePhonePage.id, event.target.checked)} /><span>{activePhonePage.shown ? 'Shown' : 'Hidden'}</span></label>
                  </div>
                  <div className="pd-page-bar-right">
                    <div className="phone-editor-view-switch" role="tablist" aria-label="Editor view"><button type="button" role="tab" aria-selected={phoneEditorView === 'layout'} className={phoneEditorView === 'layout' ? 'is-active' : ''} onClick={() => setPhoneEditorView('layout')}>Layout</button><button type="button" role="tab" aria-selected={phoneEditorView === 'preview'} className={phoneEditorView === 'preview' ? 'is-active' : ''} onClick={() => setPhoneEditorView('preview')}>Live preview</button></div>
                    <div className="pd-reorder-group">
                      <button type="button" className="pd-icon-btn" aria-label="Move page earlier" title="Move page earlier" onClick={() => movePhonePage(activePhonePage.id, -1)} disabled={mobileLayout.pages.findIndex((page) => page.id === activePhonePage.id) === 0}><ArrowUp className="h-3.5 w-3.5" /></button>
                      <button type="button" className="pd-icon-btn" aria-label="Move page later" title="Move page later" onClick={() => movePhonePage(activePhonePage.id, 1)} disabled={mobileLayout.pages.findIndex((page) => page.id === activePhonePage.id) === mobileLayout.pages.length - 1}><ArrowDown className="h-3.5 w-3.5" /></button>
                    </div>
                    <details className="pd-page-overflow">
                      <summary aria-label="More page actions" title="More page actions"><MoreHorizontal className="h-4 w-4" /></summary>
                      <div className="pd-page-overflow-menu">
                        <select aria-label="Replace page with template" value="" onChange={(event) => { const template = PHONE_PAGE_TEMPLATES.find((item) => item.id === event.target.value); if (template) replacePhonePage(template); }}><option value="">Replace with template…</option>{PHONE_PAGE_TEMPLATES.map((template) => <option value={template.id} key={template.id}>{template.name}</option>)}</select>
                        <button type="button" onClick={duplicatePhonePage} disabled={mobileLayout.pages.length >= 48}>Duplicate page</button>
                        <button type="button" onClick={clearPhonePage}>Clear widgets</button>
                        <button type="button" onClick={() => setPhoneHomePage(activePhonePage.id)} disabled={activePhonePage.id === mobileLayout.home_page || !activePhonePage.shown}>Set as home</button>
                        <button type="button" onClick={exportPhonePage}>Export page JSON</button>
                        <label className="pd-overflow-field">Return to home after<select aria-label="Return to home after" value={mobileLayout.return_home_after_seconds} onChange={(event) => setPhoneReturnHome(Number(event.target.value))}><option value={0}>Never</option><option value={30}>30 seconds</option><option value={60}>1 minute</option><option value={90}>1.5 minutes</option><option value={120}>2 minutes</option><option value={300}>5 minutes</option></select></label>
                        <button type="button" className="is-danger" onClick={removePhonePage} disabled={mobileLayout.pages.length <= 1}>Delete page</button>
                      </div>
                    </details>
                  </div>
                </div>
                <div className={`phone-editor-layout-row is-${phoneEditorView}`}>
                  <section className="phone-editor-live-stage" aria-label="Live phone deck preview">
                    <div className="phone-editor-canvas-heading"><div><span className="phone-editor-eyebrow">LIVE DECK PREVIEW</span><strong>{profile.label} · {getPhonePageLabel(activePhonePage, mobileLayout.pages)}</strong></div><span>Interactive 16:9</span></div>
                    <div className="phone-preview-device is-landscape"><iframe ref={phonePreviewRef} className="phone-live-preview" key={profile.id} title={`${profile.label} live landscape phone deck preview`} src="/?pulsedeckMobile=1&pulsedeckPreview=1" loading="lazy" /></div>
                  </section>
                  <section className="phone-editor-canvas-panel" aria-label="Phone dashboard canvas">
                    <div className="phone-editor-canvas-heading"><div><span className="phone-editor-eyebrow">12 × 6 CANVAS</span><strong>{getPhonePageLabel(activePhonePage, mobileLayout.pages)}</strong></div><span>{mobileSections.length} widgets · drag or resize</span></div>
                    <div className="phone-layout-grid is-landscape" data-dragging-widget={draggingPhoneWidgetId || undefined} onDragOver={(event) => event.preventDefault()} onDrop={(event) => {
                      event.preventDefault();
                      const dragged = event.dataTransfer.getData('text/plain');
                      if (!dragged || !ALL_PHONE_WIDGET_IDS.includes(dragged)) return;
                      if (mobileSections.includes(dragged)) return;
                      const bounds = event.currentTarget.getBoundingClientRect();
                      const cellWidth = (bounds.width - 28 - 11 * 8) / PHONE_GRID_COLUMNS;
                      const cellHeight = (bounds.height - 28 - 5 * 8) / PHONE_GRID_ROWS;
                      const rawX = Math.floor((event.clientX - bounds.left - 14) / (cellWidth + 8));
                      const rawY = Math.floor((event.clientY - bounds.top - 14) / (cellHeight + 8));
                      updateMobileLayout((page) => {
                        const key = `${designOrientation}_order`;
                        const order = [...(page[key] || page.order)];
                        order.push(dragged);
                        const nextPage = { ...page, order, [key]: order, visible: [...page.visible, dragged] };
                        const current = getWidgetPlacement(nextPage, dragged, designOrientation);
                        return updateWidgetPlacement(nextPage, dragged, designOrientation, { x: Math.max(0, Math.min(PHONE_GRID_COLUMNS - current.w, rawX)), y: Math.max(0, Math.min(PHONE_GRID_ROWS - current.h, rawY)) });
                      });
                      setSelectedPhoneWidgetId(dragged);
                    }}>
                      {mobileSectionOrder.filter((id) => mobileSections.includes(id)).map((id) => {
                        const label = MOBILE_SECTIONS.find(([sectionId]) => sectionId === id)?.[1] || id;
                        const Icon = ({ player: Music2, clock: Clock3, volume: Volume2, shortcuts: Lightning, apps: Shapes, obs: Activity, home_assistant: House, mqtt: Globe2, custom_actions: Plus, discord: Globe2 })[id] || Shapes;
                        const placement = getWidgetPlacement(activePhonePage, id, designOrientation);
                        return <button type="button" key={id} className={`phone-layout-widget${selectedPhoneWidget === id ? ' is-selected' : ''}${draggingPhoneWidgetId === id ? ' is-dragging' : ''}`} style={{ gridColumn: `${placement.x + 1} / span ${placement.w}`, gridRow: `${placement.y + 1} / span ${placement.h}` }} onClick={() => setSelectedPhoneWidgetId(id)} onPointerDown={(event) => startPhoneWidgetMove(event, id, placement)} onPointerMove={(event) => movePhoneWidget(event, id)} onPointerUp={(event) => finishPhoneWidgetMove(event, id)} onPointerCancel={(event) => finishPhoneWidgetMove(event, id)}><Icon className="phone-layout-widget-icon" /><span className="phone-layout-widget-copy"><strong>{label}</strong><small>{`${placement.w} × ${placement.h} · col ${placement.x + 1}, row ${placement.y + 1}`}</small></span><span className="phone-layout-widget-grip" aria-hidden="true"><GripVertical className="h-3.5 w-3.5" /></span><span className="phone-layout-widget-resize" role="slider" tabIndex={0} aria-label={`Resize ${label} widget`} aria-valuemin={1} aria-valuemax={PHONE_GRID_ROWS} aria-valuenow={placement.h} title="Drag to resize" onKeyDown={(event) => { if (!['ArrowUp', 'ArrowDown'].includes(event.key)) return; event.preventDefault(); updateMobileLayout((page) => updateWidgetPlacement(page, id, designOrientation, { h: Math.min(PHONE_GRID_ROWS, Math.max(1, placement.h + (event.key === 'ArrowUp' ? 1 : -1))) })); }} onPointerDown={(event) => {
                          event.preventDefault(); event.stopPropagation();
                          const handle = event.currentTarget;
                          const pointerId = event.pointerId;
                          const startX = event.clientX;
                          const startY = event.clientY;
                          const grid = handle.closest('.phone-layout-grid');
                          const columnSize = grid ? (grid.clientWidth - 28 - 11 * 8) / PHONE_GRID_COLUMNS : 40;
                          const rowSize = grid ? (grid.clientHeight - 28 - 5 * 8) / PHONE_GRID_ROWS : 40;
                          let lastWidth = placement.w;
                          let lastHeight = placement.h;
                          handle.setPointerCapture(pointerId);
                          const onMove = (moveEvent) => {
                            if (moveEvent.pointerId !== pointerId) return;
                            const width = Math.min(PHONE_GRID_COLUMNS, Math.max(3, Math.round(placement.w + (moveEvent.clientX - startX) / Math.max(1, columnSize))));
                            const height = Math.min(PHONE_GRID_ROWS, Math.max(1, Math.round(placement.h + (moveEvent.clientY - startY) / Math.max(1, rowSize))));
                            if (width === lastWidth && height === lastHeight) return;
                            lastWidth = width; lastHeight = height;
                            updateMobileLayout((page) => updateWidgetPlacement(page, id, designOrientation, { w: width, h: height }));
                          };
                          const stopMove = (moveEvent) => {
                            if (moveEvent.pointerId !== pointerId) return;
                            window.removeEventListener('pointermove', onMove);
                            window.removeEventListener('pointerup', stopMove);
                            window.removeEventListener('pointercancel', stopMove);
                            if (handle.hasPointerCapture(pointerId)) handle.releasePointerCapture(pointerId);
                          };
                          window.addEventListener('pointermove', onMove);
                          window.addEventListener('pointerup', stopMove);
                          window.addEventListener('pointercancel', stopMove);
                        }} /></button>;
                      })}
                      {mobileSections.length === 0 && <div className="phone-layout-empty">Add a widget from the catalog to start this page.</div>}
                    </div>
                  </section>
                </div>
                <div className="pd-preset-bar">
                  <div className="pd-preset-bar-label"><span>Layout preset</span><strong>{activeMobilePreset?.label || 'Custom'}</strong></div>
                  <div className="pd-preset-bar-buttons">{MOBILE_LAYOUT_PRESETS.map((preset) => <button type="button" key={preset.id} aria-pressed={activeMobilePreset?.id === preset.id} className={activeMobilePreset?.id === preset.id ? 'is-active' : ''} onClick={() => { if (!online || !phoneDashboardSettingsLoaded) return; updateMobileLayout((page) => ({ ...page, order: preset.order, landscape_order: preset.order, visible: preset.visible })); setToast(`${preset.label} layout applied to ${profile.label}`); }} disabled={!online || !phoneDashboardSettingsLoaded || !phoneDashboardSettingsAvailable}>{preset.label}</button>)}</div>
                </div>
              </main>
              <aside className="phone-editor-inspector pd-right-rail" aria-label="Widget options and catalog">
                <section className="phone-editor-inspector-card"><div className="phone-widget-catalog-heading"><div><span className="phone-editor-eyebrow">WIDGET PALETTE</span><p>Add a widget</p></div><input type="search" aria-label="Search phone widgets" placeholder="Search…" value={widgetSearch} onChange={(event) => setWidgetSearch(event.target.value)} /></div><div className="phone-widget-catalog">{MOBILE_SECTIONS.filter(([id, label]) => !mobileSections.includes(id) && `${id} ${label}`.toLowerCase().includes(widgetSearch.toLowerCase())).map(([id, label]) => <button type="button" key={id} draggable={online && phoneDashboardSettingsLoaded && phoneDashboardSettingsAvailable} onDragStart={(event) => { event.dataTransfer.setData('text/plain', id); event.dataTransfer.effectAllowed = 'copy'; }} onClick={() => { setSelectedPhoneWidgetId(id); updateMobileLayout((page) => ({ ...page, order: [...(page[`${designOrientation}_order`] || page.order), id], visible: [...page.visible, id] })); }} disabled={!online || !phoneDashboardSettingsLoaded || !phoneDashboardSettingsAvailable} aria-label={`Add ${label} widget`}><Plus className="h-3.5 w-3.5" /><span>{label}</span></button>)}</div>{MOBILE_SECTIONS.every(([id]) => mobileSections.includes(id)) && <p className="phone-widget-catalog-empty">All widgets are on this page.</p>}</section>
                {selectedPhoneWidget && (() => {
                  const id = selectedPhoneWidget;
                  const label = MOBILE_SECTIONS.find(([sectionId]) => sectionId === id)?.[1] || id;
                  const placement = getWidgetPlacement(activePhonePage, id, designOrientation);
                  const orderIndex = mobileSectionOrder.indexOf(id);
                  return <section className="phone-editor-inspector-card phone-editor-widget-settings" data-phone-widget-editor={id}><div><span className="phone-editor-eyebrow">WIDGET SETTINGS</span><h2>{label}</h2></div><label className="phone-editor-option"><span>Show on phone</span><input type="checkbox" checked={mobileSections.includes(id)} disabled={!online || !phoneDashboardSettingsLoaded || !phoneDashboardSettingsAvailable} onChange={() => updateMobileLayout((page) => ({ ...page, visible: page.visible.includes(id) ? (page.visible.length > 1 ? page.visible.filter((item) => item !== id) : page.visible) : [...page.visible, id] }))} /></label>{['obs', 'home_assistant', 'mqtt', 'custom_actions', 'discord'].includes(id) && <label className="phone-editor-option"><span>Allow phone controls</span><input type="checkbox" checked={activePhonePage.placements?.[id]?.allow_control === true} disabled={!online || !phoneDashboardSettingsLoaded || !phoneDashboardSettingsAvailable} onChange={(event) => updateMobileLayout((page) => ({ ...page, placements: { ...page.placements, [id]: { ...(page.placements?.[id] || DEFAULT_WIDGET_SIZE[id]), allow_control: event.target.checked } } }))} /></label>}<div className="phone-editor-size-row"><label>Width<select value={placement.w} onChange={(event) => updateMobileLayout((page) => updateWidgetPlacement(page, id, designOrientation, { w: Number(event.target.value) }))} disabled={!online || !phoneDashboardSettingsLoaded || !phoneDashboardSettingsAvailable}><option value={12}>Full width</option><option value={8}>Two thirds</option><option value={6}>Half width</option><option value={4}>One third</option><option value={3}>Quarter width</option></select></label><label>Height<select value={placement.h} onChange={(event) => updateMobileLayout((page) => updateWidgetPlacement(page, id, designOrientation, { h: Number(event.target.value) }))} disabled={!online || !phoneDashboardSettingsLoaded || !phoneDashboardSettingsAvailable}><option value={1}>1 row</option><option value={2}>2 rows</option><option value={3}>3 rows</option><option value={4}>4 rows</option><option value={5}>5 rows</option><option value={6}>6 rows</option></select></label></div><div className="phone-editor-widget-actions"><button type="button" disabled={!online || !phoneDashboardSettingsLoaded || !phoneDashboardSettingsAvailable || orderIndex <= 0} onClick={() => updateMobileLayout((page) => { const key = `${designOrientation}_order`; const order = [...(page[key] || page.order)]; [order[orderIndex - 1], order[orderIndex]] = [order[orderIndex], order[orderIndex - 1]]; return { ...page, order, [key]: order }; })}>Move earlier</button><button type="button" disabled={!online || !phoneDashboardSettingsLoaded || !phoneDashboardSettingsAvailable || orderIndex < 0 || orderIndex >= mobileSectionOrder.length - 1} onClick={() => updateMobileLayout((page) => { const key = `${designOrientation}_order`; const order = [...(page[key] || page.order)]; [order[orderIndex], order[orderIndex + 1]] = [order[orderIndex + 1], order[orderIndex]]; return { ...page, order, [key]: order }; })}>Move later</button></div></section>;
                })()}
              </aside>
            </div>            <details className="phone-integration-accordion" open={phoneIntegrationsOpen} onToggle={(event) => {
              const open = event.currentTarget.open;
              setPhoneIntegrationsOpen(open);
              if (!open) setOpenPhoneIntegration('');
            }}>
              <summary><span>Connections and widget setup</span><small>OBS · Home Assistant · MQTT · Discord · custom actions</small></summary>
              <div className="phone-integration-accordion-body">
            <details className="phone-integration-setup" aria-label="OBS connection settings" open={openPhoneIntegration === 'obs'} onToggle={(event) => {
              event.stopPropagation();
              const isOpen = event.currentTarget.open;
              setOpenPhoneIntegration((current) => isOpen ? 'obs' : current === 'obs' ? '' : current);
            }}>
              <summary className="phone-integration-heading"><div><p>INTEGRATION</p><h3><VideoCamera className="h-4 w-4" /> OBS Studio</h3></div><span className={`integration-status-led ${obsStatus.connected ? 'is-connected' : ''}`} /><strong>{obsStatus.connected ? 'Connected' : obsConfig.enabled ? 'Offline' : 'Not set up'}</strong></summary>
              <p>Enable WebSocket Server in OBS under Tools → WebSocket Server Settings. PulseDeck connects to OBS on this PC.</p>
              <label className="phone-integration-enabled"><input type="checkbox" checked={obsConfig.enabled} disabled={obsConfigBusy} onChange={(event) => { obsConfigDraftDirty.current = true; setObsConfig((current) => ({ ...current, enabled: event.target.checked })); }} /> Enable OBS controls</label>
              <div className="phone-integration-fields">
                <label>Host<select value={obsConfig.host} disabled={obsConfigBusy} onChange={(event) => { obsConfigDraftDirty.current = true; setObsConfig((current) => ({ ...current, host: event.target.value })); }}><option value="127.0.0.1">This PC (127.0.0.1)</option><option value="localhost">This PC (localhost)</option><option value="::1">This PC (::1)</option></select></label>
                <label>Port<input type="number" min="1" max="65535" value={obsConfig.port} disabled={obsConfigBusy} onChange={(event) => { obsConfigDraftDirty.current = true; setObsConfig((current) => ({ ...current, port: event.target.value })); }} /></label>
                <label className="phone-integration-password">WebSocket password<input type="password" autoComplete="new-password" value={obsPassword} disabled={obsConfigBusy} onChange={(event) => setObsPassword(event.target.value)} placeholder={obsConfig.configured ? 'Saved securely · blank keeps current' : 'Enter OBS WebSocket password'} maxLength={256} /></label>
              </div>
              <div className="phone-integration-footer"><span role="status">{obsStatus.message}</span><button type="button" onClick={saveObsIntegration} disabled={!online || obsConfigBusy}>{obsConfigBusy ? 'Connecting…' : 'Save and test'}</button></div>
            </details>
            <details className="phone-integration-setup" aria-label="Home Assistant connection settings" open={openPhoneIntegration === 'home_assistant'} onToggle={(event) => {
              event.stopPropagation();
              const isOpen = event.currentTarget.open;
              setOpenPhoneIntegration((current) => isOpen ? 'home_assistant' : current === 'home_assistant' ? '' : current);
            }}>
              <summary className="phone-integration-heading"><div><p>INTEGRATION</p><h3><Globe2 className="h-4 w-4" /> Home Assistant</h3></div><span className={`integration-status-led ${homeAssistantStatus.connected ? 'is-connected' : ''}`} /><strong>{homeAssistantStatus.connected ? 'Connected' : homeAssistantConfig.enabled ? 'Offline' : 'Not set up'}</strong></summary>
              <p>Connect to your Home Assistant server and select the light, switch, scene, or script entities available on phone pages.</p>
              <label className="phone-integration-enabled"><input type="checkbox" checked={homeAssistantConfig.enabled} onChange={(event) => setHomeAssistantConfig((current) => ({ ...current, enabled: event.target.checked }))} /> Enable Home Assistant controls</label>
              <div className="phone-integration-fields">
                <label className="phone-integration-password">Server URL<input type="url" value={homeAssistantConfig.base_url} onChange={(event) => setHomeAssistantConfig((current) => ({ ...current, base_url: event.target.value }))} placeholder="http://homeassistant.local:8123" maxLength={512} /></label>
                <label className="phone-integration-password">Long-lived access token<input type="password" autoComplete="new-password" value={homeAssistantToken} onChange={(event) => setHomeAssistantToken(event.target.value)} placeholder={homeAssistantConfig.token_configured ? 'Saved securely · blank keeps current' : 'Paste a Home Assistant token'} maxLength={4096} /></label>
                <label className="phone-integration-password">Selected entity IDs<input value={homeAssistantEntitiesText} onChange={(event) => setHomeAssistantEntitiesText(event.target.value)} placeholder="Choose below or enter IDs" /><small>Up to 24 lights, switches, scenes, or scripts.</small></label>
              </div>
              <div className="home-assistant-picker-heading"><strong>Available entities</strong><button type="button" onClick={async () => { try { const data = await apiRequest('/api/integrations/home-assistant/entities'); setHomeAssistantEntities(data.entities || []); } catch (error) { setToast(error.message || 'Could not load Home Assistant entities'); } }} disabled={!online || !homeAssistantConfig.enabled || !homeAssistantConfig.token_configured}>Refresh list</button></div>
              <input className="home-assistant-search" type="search" aria-label="Search Home Assistant entities" value={homeAssistantEntitySearch} onChange={(event) => setHomeAssistantEntitySearch(event.target.value)} placeholder="Filter by name or entity ID" />
              <div className="home-assistant-entity-picker">{homeAssistantEntities.filter((entity) => `${entity.name} ${entity.entity_id}`.toLowerCase().includes(homeAssistantEntitySearch.toLowerCase())).map((entity) => {
                const selectedIds = homeAssistantEntitiesText.split(/[\s,;]+/).filter(Boolean);
                const checked = selectedIds.includes(entity.entity_id);
                return <label key={entity.entity_id}><input type="checkbox" checked={checked} onChange={() => setHomeAssistantEntitiesText([...new Set(checked ? selectedIds.filter((id) => id !== entity.entity_id) : [...selectedIds, entity.entity_id])].slice(0, 24).join(', '))} /><span><strong>{entity.name}</strong><small>{entity.entity_id} · {entity.state}</small></span></label>;
              })}{!homeAssistantEntities.length && <p>Save a valid server URL and token, then refresh the list.</p>}</div>
              <div className="phone-integration-footer"><span role="status">{homeAssistantStatus.message}</span><button type="button" onClick={saveHomeAssistantIntegration} disabled={!online || homeAssistantConfigBusy}>{homeAssistantConfigBusy ? 'Connecting…' : 'Save and test'}</button></div>
            </details>
            <details className="phone-integration-setup" aria-label="MQTT broker settings" open={openPhoneIntegration === 'mqtt'} onToggle={(event) => {
              event.stopPropagation();
              const isOpen = event.currentTarget.open;
              setOpenPhoneIntegration((current) => isOpen ? 'mqtt' : current === 'mqtt' ? '' : current);
            }}>
              <summary className="phone-integration-heading"><div><p>INTEGRATION</p><h3><Globe2 className="h-4 w-4" /> MQTT broker</h3></div><span className={`integration-status-led ${mqttStatus.connected ? 'is-connected' : ''}`} /><strong>{mqttStatus.connected ? 'Connected' : mqttConfig.enabled ? 'Offline' : 'Not set up'}</strong></summary>
              <p>Configure fixed publish actions here; phone controls can trigger only these saved topics and payloads.</p>
              <label className="phone-integration-enabled"><input type="checkbox" checked={mqttConfig.enabled} onChange={(event) => setMqttConfig((current) => ({ ...current, enabled: event.target.checked }))} /> Enable MQTT controls</label>
              <div className="phone-integration-fields mqtt-broker-fields">
                <label>Broker host<input value={mqttConfig.host} onChange={(event) => setMqttConfig((current) => ({ ...current, host: event.target.value }))} placeholder="192.168.1.30 or mqtt.local" maxLength={253} /></label>
                <label>Port<input type="number" min="1" max="65535" value={mqttConfig.port} onChange={(event) => setMqttConfig((current) => ({ ...current, port: event.target.value }))} /></label>
                <label>Username<input value={mqttConfig.username} onChange={(event) => setMqttConfig((current) => ({ ...current, username: event.target.value }))} maxLength={128} /></label>
                <label>Password<input type="password" autoComplete="new-password" value={mqttPassword} onChange={(event) => setMqttPassword(event.target.value)} placeholder={mqttConfig.password_configured ? 'Saved securely · blank keeps current' : 'Optional broker password'} maxLength={512} /></label>
                <label className="phone-integration-enabled"><input type="checkbox" checked={mqttConfig.tls} onChange={(event) => setMqttConfig((current) => ({ ...current, tls: event.target.checked }))} /> Use TLS</label>
              </div>
              <div className="mqtt-action-list">{mqttActionsDraft.map((action, index) => <div className="mqtt-action-row" key={action.id || index}>
                <label>Button label<input value={action.label || ''} onChange={(event) => setMqttActionsDraft((current) => current.map((item, i) => i === index ? { ...item, label: event.target.value } : item))} placeholder="Desk lamp" maxLength={48} /></label>
                <label>Publish topic<input value={action.topic || ''} onChange={(event) => setMqttActionsDraft((current) => current.map((item, i) => i === index ? { ...item, topic: event.target.value } : item))} placeholder="home/lamp/set" maxLength={256} /></label>
                <label>Payload<input value={action.payload ?? ''} onChange={(event) => setMqttActionsDraft((current) => current.map((item, i) => i === index ? { ...item, payload: event.target.value } : item))} placeholder="ON or JSON" maxLength={512} /></label>
                <label>QoS<select value={action.qos ?? 0} onChange={(event) => setMqttActionsDraft((current) => current.map((item, i) => i === index ? { ...item, qos: Number(event.target.value) } : item))}><option value={0}>0</option><option value={1}>1</option></select></label>
                <button type="button" aria-label={`Remove MQTT action ${action.label || index + 1}`} onClick={() => setMqttActionsDraft((current) => current.filter((_, i) => i !== index))}><Trash2 className="h-4 w-4" /></button>
              </div>)}
                <button type="button" className="mqtt-add-action" onClick={() => setMqttActionsDraft((current) => [...current, { id: `mqtt-${Date.now().toString(36)}`, label: '', topic: '', payload: '', qos: 0 }])} disabled={mqttActionsDraft.length >= 16}><Plus className="h-3.5 w-3.5" /> Add publish action</button>
              </div>
              <div className="phone-integration-footer"><span role="status">{mqttStatus.message}</span><button type="button" onClick={saveMqttIntegration} disabled={!online || mqttConfigBusy}>{mqttConfigBusy ? 'Connecting…' : 'Save and test'}</button></div>
            </details>
            <details className="phone-integration-setup" aria-label="Custom phone actions" open={openPhoneIntegration === 'custom_actions'} onToggle={(event) => {
              event.stopPropagation();
              const isOpen = event.currentTarget.open;
              setOpenPhoneIntegration((current) => isOpen ? 'custom_actions' : current === 'custom_actions' ? '' : current);
            }}>
              <summary className="phone-integration-heading"><div><p>PHONE ACTIONS · {profile.label.toUpperCase()}</p><h3><Shapes className="h-4 w-4" /> Custom actions</h3></div><strong>{currentWorkspaceCustomActions.length} configured</strong></summary>
              <p>Build named phone buttons from approved PulseDeck shortcuts, app launches, and media controls. Each action can contain up to five steps.</p>
              <div className="custom-action-editor-list">{currentWorkspaceCustomActions.map((action, actionIndex) => <section className="custom-action-editor" key={action.id}>
                <div className="custom-action-editor-title"><input aria-label="Custom action button label" value={action.label} onChange={(event) => updateWorkspaceCustomActions((actions) => actions.map((item, index) => index === actionIndex ? { ...item, label: event.target.value } : item))} maxLength={48} /><button type="button" aria-label={`Remove custom action ${action.label}`} onClick={() => updateWorkspaceCustomActions((actions) => actions.filter((_, index) => index !== actionIndex))}><Trash2 className="h-4 w-4" /></button></div>
                {action.steps.map((step, stepIndex) => <div className="custom-action-step" key={`${action.id}-${stepIndex}`}>
                  <select aria-label="Custom action step type" value={step.kind} onChange={(event) => updateWorkspaceCustomActions((actions) => actions.map((item, index) => index !== actionIndex ? item : { ...item, steps: item.steps.map((current, i) => i !== stepIndex ? current : { kind: event.target.value, shortcut: 'alt+f10', app_id: appCatalog[0]?.id || '', media_action: 'play_pause', player_id: '' }) }))}><option value="shortcut">Shortcut</option><option value="app">Launch app</option><option value="media">Media control</option></select>
                  {step.kind === 'shortcut' && <select value={step.shortcut} onChange={(event) => updateWorkspaceCustomActions((actions) => actions.map((item, index) => index !== actionIndex ? item : { ...item, steps: item.steps.map((current, i) => i === stepIndex ? { ...current, shortcut: event.target.value } : current) }))}>{SAFE_SHORTCUTS.filter(([value]) => value !== 'duck_spotify').map(([value, label]) => <option key={value} value={value}>{label}</option>)}</select>}
                  {step.kind === 'app' && <select value={step.app_id} onChange={(event) => updateWorkspaceCustomActions((actions) => actions.map((item, index) => index !== actionIndex ? item : { ...item, steps: item.steps.map((current, i) => i === stepIndex ? { ...current, app_id: event.target.value } : current) }))}><option value="">Choose app</option>{appCatalog.map((app) => <option key={app.id} value={app.id}>{app.label}</option>)}</select>}
                  {step.kind === 'media' && <select value={step.media_action} onChange={(event) => updateWorkspaceCustomActions((actions) => actions.map((item, index) => index !== actionIndex ? item : { ...item, steps: item.steps.map((current, i) => i === stepIndex ? { ...current, media_action: event.target.value } : current) }))}><option value="play_pause">Play / pause</option><option value="next">Next track</option><option value="prev">Previous track</option></select>}
                  <button type="button" aria-label="Remove custom action step" onClick={() => updateWorkspaceCustomActions((actions) => actions.map((item, index) => index === actionIndex ? { ...item, steps: item.steps.filter((_, i) => i !== stepIndex) } : item))} disabled={action.steps.length <= 1}><Trash2 className="h-3.5 w-3.5" /></button>
                </div>)}
                <button type="button" className="custom-action-add-step" onClick={() => updateWorkspaceCustomActions((actions) => actions.map((item, index) => index === actionIndex ? { ...item, steps: [...item.steps, { kind: 'shortcut', shortcut: 'alt+f10', app_id: '', media_action: 'play_pause', player_id: '' }] } : item))} disabled={action.steps.length >= 5}><Plus className="h-3 w-3" /> Add step</button>
              </section>)}</div>
              <div className="custom-action-footer"><button type="button" onClick={addCustomAction} disabled={!online || currentWorkspaceCustomActions.length >= 16}><Plus className="h-3.5 w-3.5" /> Add action</button><button type="button" onClick={saveCustomActions} disabled={!online || !customActionsLoaded || customActionsBusy}>{customActionsBusy ? 'Saving…' : 'Save custom actions'}</button></div>
              <span className="custom-action-status" role="status">{!online ? 'Connect to PulseDeck to configure actions.' : customActionsLoaded ? 'Actions are stored on this PC.' : 'Loading custom actions…'}</span>
            </details>
            <details className="phone-integration-setup" aria-label="Discord controls settings" open={openPhoneIntegration === 'discord'} onToggle={(event) => {
              event.stopPropagation();
              const isOpen = event.currentTarget.open;
              setOpenPhoneIntegration((current) => isOpen ? 'discord' : current === 'discord' ? '' : current);
            }}>
              <summary className="phone-integration-heading"><div><p>INTEGRATION</p><h3><Globe2 className="h-4 w-4" /> Discord</h3></div><span className={`integration-status-led ${discordStatus.connected ? 'is-connected' : ''}`} /><strong>{discordStatus.connected ? 'Desktop running' : discordConfig.enabled ? 'Offline' : 'Not set up'}</strong></summary>
              <p>PulseDeck sends Discord desktop keybinds for mute and deafen. Check the matching binds in Discord User Settings → Keybinds.</p>
              <label className="phone-integration-enabled"><input type="checkbox" checked={discordConfig.enabled} onChange={(event) => setDiscordConfig((current) => ({ ...current, enabled: event.target.checked }))} /> Enable Discord controls</label>
              <div className="phone-integration-fields">
                <label>Toggle mute keybind<input value={discordConfig.mute_shortcut} onChange={(event) => setDiscordConfig((current) => ({ ...current, mute_shortcut: event.target.value }))} placeholder="ctrl+shift+m" maxLength={40} /></label>
                <label>Toggle deafen keybind<input value={discordConfig.deafen_shortcut} onChange={(event) => setDiscordConfig((current) => ({ ...current, deafen_shortcut: event.target.value }))} placeholder="ctrl+shift+d" maxLength={40} /></label>
              </div>
              <div className="phone-integration-footer"><span role="status">{discordStatus.message}</span><button type="button" onClick={saveDiscordIntegration} disabled={!online || discordConfigBusy}>{discordConfigBusy ? 'Saving…' : 'Save Discord controls'}</button></div>
            </details>
              </div>
            </details>
          </div>
        </section>}

        <nav className="mb-5 flex shrink-0 items-center gap-1.5 overflow-x-auto pb-1 sm:mb-7" aria-label="Control profiles">
          <span className="mr-2 hidden text-[10px] font-semibold uppercase tracking-[0.16em] text-zinc-600 sm:inline">Workspace</span>
          {profiles.map((item) => {
            const Icon = iconPack === 'phosphor' ? PHOSPHOR_PROFILE_ICONS[item.id] || item.icon : item.icon;
            const selected = activeProfile === item.id;
            return (
              <motion.button
                type="button"
                key={item.id}
                layout
                transition={{ type: 'spring', stiffness: 420, damping: 30 }}
                whileHover={{ y: -1 }}
                whileTap={{ scale: 0.96, y: 1 }}
                aria-pressed={selected}
                onClick={() => {
                  setAutoSwitch(false);
                  setActiveProfile(item.id);
                  setToast(`Profile selected · ${item.label}`);
                }}
                className={`profile-tab ${selected ? 'profile-tab-selected' : ''}`}
              >
                <Icon className="h-3.5 w-3.5" />
                <span>{item.label}</span>
                {selected && <motion.span layoutId="profile-tab-indicator" className="profile-tab-dot" transition={{ type: 'spring', stiffness: 500, damping: 34 }} />}
              </motion.button>
            );
          })}
          {!isMobileCompanion && <SpringButton type="button" className="profile-tab profile-manage-button" onClick={() => openProfileEditor(profile)} title="Edit the selected profile and its shortcuts">
            <Pencil className="h-3.5 w-3.5" /><span>Manage</span>
          </SpringButton>}
          {!isMobileCompanion && <SpringButton type="button" className="profile-tab profile-add-button" onClick={() => openProfileEditor()} title="Add a work profile">
            <Plus className="h-3.5 w-3.5" /><span>Add profile</span>
          </SpringButton>}
          {!isMobileCompanion && !isPhonePreview && <SportsScores />}
        </nav>

        {(isMobileCompanion || isPhonePreview) && shownPhonePages.length > 1 && <nav className="phone-page-navigation" aria-label="Phone dashboard pages">{shownPhonePages.map((page) => <button type="button" key={page.id} aria-current={page.id === pageId ? 'page' : undefined} className={page.id === pageId ? 'is-active' : ''} onClick={() => selectPhonePage(page.id)}>{getPhonePageLabel(page, shownPhonePages)}</button>)}</nav>}

        {!isMobileCompanion && profileEditorOpen && profileDraft && <div className="profile-editor-backdrop" role="presentation" onMouseDown={(event) => { if (event.target === event.currentTarget) closeProfileEditor(); }}>
          <section className="profile-editor surface-card" role="dialog" aria-modal="true" aria-labelledby="profile-editor-title">
            <div className="profile-editor-heading">
              <div><p className="eyebrow">WORKSPACE SETUP</p><h2 id="profile-editor-title">{profileDraft.id ? 'Edit profile' : 'Create profile'}</h2></div>
              <SpringButton type="button" className="icon-button" onClick={closeProfileEditor} aria-label="Close profile editor"><X className="h-4 w-4" /></SpringButton>
            </div>
            <form onSubmit={saveProfileDraft}>
              <div className="profile-editor-fields">
                <label>Profile name<input required maxLength="32" value={profileDraft.label} onChange={(event) => setProfileDraft((draft) => ({ ...draft, label: event.target.value }))} placeholder="e.g. Writing" /></label>
                <label>Primary app<input maxLength="80" value={profileDraft.app} onChange={(event) => setProfileDraft((draft) => ({ ...draft, app: event.target.value }))} placeholder="e.g. Word.exe" /></label>
                <label className="profile-app-matches">Auto-switch app names<input value={profileDraft.matchApps} onChange={(event) => setProfileDraft((draft) => ({ ...draft, matchApps: event.target.value }))} placeholder="word.exe, winword.exe (comma separated)" /><small>Use executable names. Leave blank to select this profile manually.</small></label>
              </div>
              <div className="profile-shortcut-heading"><div><h3>Shortcut cards</h3><p>Enter the sequence and pause 4 seconds to finish. Use Win toggle if the Windows key is not detected. Keyboard input is blocked; Escape cancels.</p></div>
                <SpringButton type="button" className="editor-add-action" onClick={() => setProfileDraft((draft) => ({ ...draft, macros: [...draft.macros, { id: '', label: '', sub: '', shortcut: '' }] }))}><Plus className="h-3.5 w-3.5" /> Add shortcut</SpringButton>
              </div>
              <div className="profile-shortcut-list">
                {profileDraft.macros.map((macro, index) => <div className={`profile-shortcut-row ${recordingShortcutIndex === index ? 'profile-shortcut-recording' : ''}`} key={macro.id || `new-${index}`}>
                  <label>Card name<input required maxLength="40" value={macro.label} onChange={(event) => setProfileDraft((draft) => ({ ...draft, macros: draft.macros.map((item, i) => i === index ? { ...item, label: event.target.value } : item) }))} placeholder="e.g. Save document" /></label>
                  <label>Hint<input maxLength="40" value={macro.sub} onChange={(event) => setProfileDraft((draft) => ({ ...draft, macros: draft.macros.map((item, i) => i === index ? { ...item, sub: event.target.value } : item) }))} placeholder="Shown under the card name" /></label>
                  <label>Action<div className="shortcut-recorder-controls">
                    <select value={macro.shortcut} onChange={(event) => setProfileDraft((draft) => ({ ...draft, macros: draft.macros.map((item, i) => i === index ? {
                      ...item,
                      shortcut: event.target.value,
                      sub: !item.sub || item.sub === formatShortcutLabel(item.shortcut) ? formatShortcutLabel(event.target.value) : item.sub,
                    } : item) }))}>
                      <option value="" disabled>Choose or record</option>
                      {SAFE_SHORTCUTS.map(([value, text]) => <option value={value} key={value}>{text}</option>)}
                      {macro.shortcut && !SAFE_SHORTCUTS.some(([value]) => value === macro.shortcut) && <option value={macro.shortcut}>{formatShortcutLabel(macro.shortcut)}</option>}
                    </select>
                    <SpringButton type="button" className={`shortcut-record-button ${recordingShortcutIndex === index ? 'shortcut-recording-active' : ''}`} onClick={() => recordingShortcutIndex === index ? stopShortcutRecording() : startShortcutRecording(index)} aria-pressed={recordingShortcutIndex === index}>{recordingShortcutIndex === index ? 'Cancel' : 'Record'}</SpringButton>
                    {recordingShortcutIndex === index && <SpringButton type="button" className={`shortcut-win-toggle ${recordWinModifier ? 'shortcut-win-selected' : ''}`} onClick={toggleRecordWinModifier} aria-pressed={recordWinModifier}>Win</SpringButton>}
                  </div></label>
                  <SpringButton type="button" className="editor-remove-action" aria-label={`Remove ${macro.label || 'shortcut'}`} onClick={() => setProfileDraft((draft) => ({ ...draft, macros: draft.macros.filter((_, i) => i !== index) }))}><Trash2 className="h-4 w-4" /></SpringButton>
                </div>)}
                {profileDraft.macros.length === 0 && <p className="profile-editor-empty">Add at least one shortcut card to save this profile.</p>}
              </div>
              <div className="profile-editor-footer">
                {profileDraft.id && !Object.prototype.hasOwnProperty.call(PROFILES, profileDraft.id) && <SpringButton type="button" className="editor-delete-profile" onClick={() => deleteProfile(profileDraft.id)}><Trash2 className="h-3.5 w-3.5" /> Delete profile</SpringButton>}
                <SpringButton type="button" className="editor-cancel" onClick={closeProfileEditor}>Cancel</SpringButton>
                <SpringButton type="submit" className="editor-save" disabled={recordingShortcutIndex !== null || !profileDraft.label.trim() || profileDraft.macros.length === 0 || profileDraft.macros.some((macro) => !macro.shortcut)}><Save className="h-3.5 w-3.5" /> Save profile</SpringButton>
              </div>
            </form>
          </section>
        </div>}

        <div className="tauri-app-scroll-area">
          <motion.div layout data-mobile-sections={isMobileCompanion || isPhonePreview ? mobileSections.join(' ') : undefined} style={isMobileCompanion || isPhonePreview ? { '--phone-grid-areas': mobileSectionOrder.filter((id) => mobileSections.includes(id)).map((id) => `"${id}"`).join(' ') } : undefined} className={`deck-layout grid flex-1 gap-4 ${layoutClass}`} transition={{ type: 'spring', stiffness: 300, damping: 32 }}>
          <section className="flex min-w-0 flex-col gap-4" aria-label="Media and audio controls">
            <motion.article layout className={`surface-card player-card${isPlaying === true ? ' player-card-streaming' : ''}`} style={widgetGridStyle('player')} {...canvasProps('player')} whileTap={{ scale: 0.998 }} transition={{ type: 'spring', stiffness: 420, damping: 28 }}>
              {resizeControls('player')}
              {track.artwork && <div className="player-art-backdrop" style={{ backgroundImage: `url("${track.artwork}")` }} />}
              <div className="player-heading relative z-10 flex items-center justify-between">
                <div className="eyebrow"><span className={`status-led ${isPlaying ? 'is-online' : ''}`} /> MUSIC</div>
                <div className="flex items-center gap-2">
                  <label className="media-player-picker"><span className="sr-only">Media player</span><select value={selectedMediaPlayer} onChange={(event) => setSelectedMediaPlayer(event.target.value)} disabled={!online} aria-label="Choose a Windows media player"><option value="">Follow active player</option>{selectedMediaPlayer && !mediaPlayers.some((item) => item.id === selectedMediaPlayer) && <option value={selectedMediaPlayer}>Selected player unavailable</option>}{mediaPlayers.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}</select></label>
                  {!selectedMediaPlayer && <span className="media-source-tag">{track.source || 'NO PLAYER'}</span>}
                  <AudioWaveform active={isPlaying === true} />
                </div>
              </div>
              <div className="player-main relative z-10 mt-5 flex min-w-0 items-center gap-4">
                {track.artwork ? (
                  <div className={`album-disc${isPlaying === true ? ' album-disc-playing' : ''}`}>
                  <motion.img
                    key={`${track.title}-${track.artist}-${track.artwork}`}
                    src={track.artwork}
                    alt={`${track.title} album artwork`}
                    onError={() => setTrack((current) => ({ ...current, artwork: '' }))}
                    className="album-art"
                    initial={{ opacity: 0, scale: 0.88, rotate: -4 }}
                    animate={{ opacity: 1, scale: 1, rotate: 0 }}
                    transition={{ type: 'spring', stiffness: 300, damping: 24 }}
                  />
                  </div>
                ) : (
                  <div className="album-art album-art-placeholder"><Wifi className="h-7 w-7 rotate-45" /></div>
                )}
                <div className="min-w-0">
                  <h2 className="track-title">{track.title}</h2>
                  <p className="mt-1 truncate text-sm text-zinc-400">{track.artist}</p>
                </div>
              </div>
              <div className="player-footer relative z-10 mt-5 flex items-center justify-between border-t border-white/10 pt-4">
                <span className="text-[10px] text-zinc-500">{isPlaying === null ? 'Playback state unavailable' : isPlaying ? 'Playing on your PC' : 'Playback paused'}</span>
                <div className="flex items-center gap-2">
                  <motion.button type="button" aria-label={`Previous track on ${track.source || 'active player'}`} title="Previous track" onClick={() => handleMedia('prev', 'Previous track')} className="transport-button" whileHover={{ y: -1 }} whileTap={{ scale: 0.9, y: 1 }} transition={{ type: 'spring', stiffness: 480, damping: 25 }}>
                    <SkipBack className="h-4 w-4" />
                  </motion.button>
                  <motion.button type="button" aria-label={isPlaying ? `Pause ${track.source || 'active player'}` : `Play ${track.source || 'active player'}`} title={isPlaying ? 'Pause' : 'Play'} onClick={() => handleMedia('play_pause', isPlaying ? 'Pause playback' : 'Start playback')} className="transport-primary" whileHover={{ y: -2, scale: 1.035 }} whileTap={{ scale: 0.92, y: 1 }} transition={{ type: 'spring', stiffness: 520, damping: 22 }}>
                    {isPlaying ? <Pause className="h-4 w-4 fill-current" /> : <Play className="ml-0.5 h-4 w-4 fill-current" />}
                  </motion.button>
                  <motion.button type="button" aria-label={`Next track on ${track.source || 'active player'}`} title="Next track" onClick={() => handleMedia('next', 'Next track')} className="transport-button" whileHover={{ y: -1 }} whileTap={{ scale: 0.9, y: 1 }} transition={{ type: 'spring', stiffness: 480, damping: 25 }}>
                    <SkipForward className="h-4 w-4" />
                  </motion.button>
                </div>
              </div>
              <div className="player-timeline relative z-10" aria-label={`${track.source || 'Media'} playback position`}>
                <div className="player-timeline-times">
                  <span>{formatMediaTime(currentPosition)}</span>
                  <span>{mediaTimeline.duration ? `-${formatMediaTime(mediaTimeline.duration - currentPosition)}` : '--:--'}</span>
                </div>
                <motion.input
                  type="range"
                  min={seekMin}
                  max={seekMax || 1}
                  step="1"
                  value={displayedSeekPosition}
                  disabled={!online || !mediaTimeline.seekable || mediaTimeline.duration <= 0}
                  aria-label={`Seek ${track.source || 'media'} track`}
                  aria-valuetext={`${formatMediaTime(currentPosition)} of ${formatMediaTime(mediaTimeline.duration)}`}
                  onChange={(event) => handleSeek(event.target.value)}
                  style={{ '--seek-progress': `${mediaTimeline.duration ? (displayedSeekPosition / mediaTimeline.duration) * 100 : 0}%` }}
                  className="player-seek-range"
                  whileTap={{ scaleY: 1.25 }}
                  transition={{ type: 'spring', stiffness: 480, damping: 24 }}
                />
              </div>
            </motion.article>


            <article className="surface-card volume-mixer-pane p-4 sm:p-5" style={widgetGridStyle('volume')} {...canvasProps('volume')}>
              {resizeControls('volume')}
              <div className="section-heading mb-4">
                <div className="flex items-center gap-2.5">
                  <div className="section-icon icon-cyan"><Volume2 className="h-4 w-4" /></div>
                  <div><h2 className="section-title">Volume mixer</h2></div>
                </div>
                <span className="tiny-label">LIVE</span>
              </div>
              <div className="volume-mixer-list flex min-h-0 flex-1 flex-col gap-2.5">
                {volumes.apps.map((audioApp, index) => (
                  <TouchVolumePill
                    key={audioApp.id}
                    label={audioApp.name}
                    target={audioApp.id}
                    value={audioApp.volume}
                    onChange={handleVolume}
                    colorClass={['bg-emerald-400/20', 'bg-violet-400/20', 'bg-sky-400/20', 'bg-amber-400/20'][index % 4]}
                    icon={Volume2}
                  />
                ))}
                {volumes.apps.length === 0 && <p className="rounded-xl border border-dashed border-white/10 px-3 py-3 text-[11px] text-zinc-500">No active app audio sessions</p>}
                <TouchVolumePill label="Master output" target="master" value={volumes.master} onChange={handleVolume} colorClass="bg-cyan-400/20" icon={Volume2} />
              </div>
            </article>
          </section>

          <LocalTimePane style={widgetGridStyle('clock')} canvasProps={canvasProps('clock')} resizeControls={resizeControls('clock')} showFocusControls={showDesktopTools} />
          {(isMobileCompanion || isPhonePreview) && mobileSections.includes('timer') && <PhoneFocusTimer storageKey={`pulsedeck-phone-timer-${activeProfile}-${pageId}`} style={widgetGridStyle('timer')} canvasProps={canvasProps('timer')} resizeControls={resizeControls('timer')} />}
          {(isMobileCompanion || isPhonePreview) && mobileSections.includes('checklist') && <PhoneChecklistWidget storageKey={`pulsedeck-phone-checklist-${activeProfile}-${pageId}`} style={widgetGridStyle('checklist')} canvasProps={canvasProps('checklist')} resizeControls={resizeControls('checklist')} />}
          {(isMobileCompanion || isPhonePreview) && mobileSections.includes('notes') && <PhoneNotesWidget storageKey={`pulsedeck-phone-notes-${activeProfile}-${pageId}`} style={widgetGridStyle('notes')} canvasProps={canvasProps('notes')} resizeControls={resizeControls('notes')} />}

          <section className="shortcut-app-stack flex min-w-0 flex-col gap-4" aria-label="Shortcuts and apps">
            <motion.div layout className="surface-card shortcut-panel flex min-w-0 flex-col p-4 sm:p-5 lg:p-6" style={widgetGridStyle('shortcuts')} {...canvasProps('shortcuts')} aria-label={`${profile.label} shortcuts`} transition={{ type: 'spring', stiffness: 300, damping: 32 }}>
              {resizeControls('shortcuts')}
              <div className="section-heading mb-3">
                <div className="flex min-w-0 items-center gap-2.5">
                  <div className="section-icon icon-cyan"><Shapes className="h-4 w-4" /></div>
                  <div className="min-w-0"><h2 className="section-title">Shortcuts</h2><p className="section-subtitle truncate">{profile.label} profile</p></div>
                </div>
                {!isMobileCompanion && !isPhonePreview && <SpringButton type="button" className="shortcut-edit-button" onClick={() => openProfileEditor(profile)} aria-label={`Edit ${profile.label} app shortcuts`} title="Edit app shortcuts"><Pencil className="h-3.5 w-3.5" /></SpringButton>}
              </div>
              <AnimatePresence mode="wait" initial={false}>
              <motion.div key={profile.id} layout className="macro-grid grid flex-1 content-start gap-3 sm:grid-cols-2 xl:grid-cols-3" initial={{ opacity: 0, x: 14 }} animate={{ opacity: 1, x: 0 }} exit={{ opacity: 0, x: -14 }} transition={{ type: 'spring', stiffness: 340, damping: 30 }}>
                {profile.macros.map((macro, index) => {
                  const Icon = iconPack === 'phosphor' ? PHOSPHOR_MACRO_ICONS[macro.id] || macro.icon : macro.icon;
                  return (
                    <SpringButton
                      type="button"
                      key={macro.id}
                      onClick={(event) => {
                        void fireMacro(macro);
                        // Clear the browser's pressed/focus styling after a pointer activation.
                        if (event.detail > 0) event.currentTarget.blur();
                      }}
                      className="macro-card group"
                      disabled={!online || busyMacroId === macro.id}
                      style={{ '--macro-delay': `${index * 35}ms` }}
                    >
                      <div className={`macro-icon ${macro.bg}`}><Icon className={`h-[18px] w-[18px] ${macro.color}`} {...(iconPack === 'phosphor' ? { weight: 'regular' } : {})} /></div>
                      <div className="min-w-0 flex-1 pr-4">
                        <div className="truncate text-sm font-semibold text-zinc-100">{macro.label}</div>
                        <div className="mt-1 truncate font-mono text-[11px] text-zinc-400">{macro.sub}</div>
                      </div>
                      {busyMacroId === macro.id ? <LoaderCircle className="macro-arrow h-4 w-4 animate-spin" /> : <ChevronRight className="macro-arrow h-4 w-4" />}
                    </SpringButton>
                  );
                })}
              </motion.div>
              </AnimatePresence>
            </motion.div>

            <article className="surface-card app-launcher-pane" style={widgetGridStyle('apps')} {...canvasProps('apps')} aria-label="Apps">
              {resizeControls('apps')}
              <div className="app-launcher-heading">
                <div className="section-icon icon-cyan"><Shapes className="h-4 w-4" /></div>
                <div><h2 className="section-title">Apps</h2><p className="section-subtitle">{profile.label} workspace</p></div>
              </div>
              <div className="app-launcher-grid">
                {launcherApps.map((id) => {
                  const app = appCatalog.find((item) => item.id === id);
                  if (!app) return null;
                  const label = app.label || id;
                  const Icon = app.Icon || LAUNCHER_APPS.find((item) => item.id === id)?.Icon || Shapes;
                  return (
                  <SpringButton type="button" key={id} className="app-launcher-button" onClick={() => launcherEditing ? saveLauncherApps(launcherApps.filter((appId) => appId !== id)) : launchApp({ id, label })} disabled={!launcherEditing && !online} aria-label={launcherEditing ? `Remove ${label}` : `Open ${label} on your PC`} title={launcherEditing ? `Remove ${label}` : `Open ${label}`}>
                    <Icon className="h-4 w-4" aria-hidden="true" />
                    <span>{label}</span>
                    {launcherEditing && <X className="launcher-remove-icon h-3 w-3" aria-hidden="true" />}
                  </SpringButton>
                ); })}
                {launcherEditing && launcherApps.length < appCatalog.length && (
                  <label className="launcher-add-wrap">
                    <Plus className="h-4 w-4" aria-hidden="true" />
                    <select aria-label="Add an app" value="" onChange={(event) => event.target.value && saveLauncherApps([...launcherApps, event.target.value])}>
                      <option value="" disabled>Add app</option>
                      {appCatalog.filter((app) => !launcherApps.includes(app.id)).map((app) => <option key={app.id} value={app.id}>{app.label}</option>)}
                    </select>
                  </label>
                )}
              </div>
              {showDesktopTools && <SpringButton type="button" className="launcher-edit-toggle" onClick={() => setLauncherEditing((editing) => !editing)} aria-pressed={launcherEditing} disabled={!online || !phoneDashboardSettingsLoaded || !phoneDashboardSettingsAvailable}>
                {launcherEditing ? <Check className="h-3.5 w-3.5" /> : <Pencil className="h-3.5 w-3.5" />}
                <span>{launcherEditing ? 'Done' : 'Edit'}</span>
              </SpringButton>}
            </article>          </section>
          {isMobileCompanion && mobileSections.includes('obs') && <article className="surface-card obs-phone-widget" aria-label="OBS controls" style={widgetGridStyle('obs')} {...canvasProps('obs')}>
            {resizeControls('obs')}
            <div className="obs-phone-heading"><div><div className="section-icon icon-violet"><VideoCamera className="h-4 w-4" /></div><div><h2 className="section-title">OBS Studio</h2><p className="section-subtitle">{obsStatus.connected ? `Connected · ${obsStatus.obs_version || 'WebSocket'}` : obsStatus.enabled ? obsStatus.message : 'Set up OBS from the PC editor'}</p></div></div><span className={`integration-status-led ${obsStatus.connected ? 'is-connected' : ''}`} /></div>
            {obsStatus.connected ? <>
              <label className="obs-scene-picker">Program scene<select value={obsStatus.scenes?.find((scene) => scene.current)?.name || ''} disabled={!online || !canControlObs} onChange={(event) => event.target.value && controlObs('scene', event.target.value)}><option value="" disabled>Choose scene</option>{(obsStatus.scenes || []).map((scene) => <option key={scene.name} value={scene.name}>{scene.name}</option>)}</select></label>
              <div className="obs-output-controls"><button type="button" className={obsStatus.streaming ? 'is-active' : ''} disabled={!online || !canControlObs} onClick={() => controlObs(obsStatus.streaming ? 'stream_stop' : 'stream_start')}>{obsStatus.streaming ? 'Stop stream' : 'Start stream'}</button><button type="button" className={obsStatus.recording ? 'is-active' : ''} disabled={!online || !canControlObs} onClick={() => controlObs(obsStatus.recording ? 'record_stop' : 'record_start')}>{obsStatus.recording ? 'Stop recording' : 'Start recording'}</button></div>
              {!canControlObs && <p className="obs-phone-permission-note">Allow phone control for this OBS widget in the PC editor.</p>}
            </> : <p className="obs-phone-empty">{obsStatus.message || 'OBS is offline. Check its WebSocket server settings on the PC.'}</p>}
          </article>}
          {isMobileCompanion && mobileSections.includes('home_assistant') && <article className="surface-card home-assistant-widget" aria-label="Home Assistant controls" style={widgetGridStyle('home_assistant')} {...canvasProps('home_assistant')}>
            {resizeControls('home_assistant')}
            <div className="obs-phone-heading"><div><div className="section-icon icon-violet"><Globe2 className="h-4 w-4" /></div><div><h2 className="section-title">Home Assistant</h2><p className="section-subtitle">{homeAssistantStatus.connected ? homeAssistantStatus.message : homeAssistantStatus.enabled ? homeAssistantStatus.message : 'Set up Home Assistant from the PC editor'}</p></div></div><span className={`integration-status-led ${homeAssistantStatus.connected ? 'is-connected' : ''}`} /></div>
            {homeAssistantStatus.connected && homeAssistantStatus.entities?.length ? <div className="home-assistant-entity-list">{homeAssistantStatus.entities.map((entity) => {
              const runnable = ['scene', 'script'].includes(entity.domain);
              const isLight = entity.domain === 'light';
              const active = ['on', 'open', 'playing', 'home'].includes(String(entity.state).toLowerCase());
              return <div className="home-assistant-entity-card" key={entity.entity_id}>
                <button type="button" className={`home-assistant-entity${active ? ' is-active' : ''}`} disabled={!online || !canControlHomeAssistant} onClick={() => controlHomeAssistant(entity.entity_id, runnable ? 'run' : 'toggle')}><span><strong>{entity.name}</strong><small>{entity.entity_id} · {entity.state}</small></span><b>{runnable ? 'Run' : active ? 'On' : 'Off'}</b></button>
                {isLight && <label className="home-assistant-brightness"><span>Brightness <b>{entity.brightness_pct ?? 0}%</b></span><input type="range" min="0" max="100" step="1" value={entity.brightness_pct ?? 0} aria-label={`Brightness for ${entity.name}`} style={{ '--light-slider-value': `${entity.brightness_pct ?? 0}%` }} disabled={!online || !canControlHomeAssistant} onChange={(event) => { const brightness_pct = Number(event.target.value); setHomeAssistantStatus((current) => ({ ...current, entities: current.entities.map((item) => item.entity_id === entity.entity_id ? { ...item, brightness_pct } : item) })); }} onPointerUp={(event) => { if (canControlHomeAssistant) void controlHomeAssistant(entity.entity_id, 'brightness', Number(event.currentTarget.value)); }} onKeyUp={(event) => { if (canControlHomeAssistant && ['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) void controlHomeAssistant(entity.entity_id, 'brightness', Number(event.currentTarget.value)); }} /></label>}
                {isLight && entity.supports_color_temp && <label className="home-assistant-brightness"><span>Color temperature <b>{entity.color_temp_kelvin ?? 4000} K</b></span><input type="range" min={entity.min_color_temp_kelvin ?? 2000} max={entity.max_color_temp_kelvin ?? 6500} step="50" value={entity.color_temp_kelvin ?? 4000} aria-label={`Color temperature for ${entity.name}`} style={{ '--light-slider-value': `${((entity.color_temp_kelvin ?? 4000) - (entity.min_color_temp_kelvin ?? 2000)) / Math.max(1, (entity.max_color_temp_kelvin ?? 6500) - (entity.min_color_temp_kelvin ?? 2000)) * 100}%` }} disabled={!online || !canControlHomeAssistant} onChange={(event) => { const color_temp_kelvin = Number(event.target.value); setHomeAssistantStatus((current) => ({ ...current, entities: current.entities.map((item) => item.entity_id === entity.entity_id ? { ...item, color_temp_kelvin } : item) })); }} onPointerUp={(event) => { if (canControlHomeAssistant) void controlHomeAssistant(entity.entity_id, 'color_temp', Number(event.currentTarget.value)); }} onKeyUp={(event) => { if (canControlHomeAssistant && ['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) void controlHomeAssistant(entity.entity_id, 'color_temp', Number(event.currentTarget.value)); }} /></label>}
              </div>;
            })}</div> : <p className="obs-phone-empty">{homeAssistantStatus.connected ? 'Add entity IDs in the PC editor to show controls here.' : homeAssistantStatus.message || 'Select entities in the PC editor to show them here.'}</p>}
            {!canControlHomeAssistant && <p className="obs-phone-permission-note">Allow phone control for this Home Assistant widget in the PC editor.</p>}
          </article>}
          {isMobileCompanion && mobileSections.includes('mqtt') && <article className="surface-card mqtt-phone-widget" aria-label="MQTT controls" style={widgetGridStyle('mqtt')} {...canvasProps('mqtt')}>
            {resizeControls('mqtt')}
            <div className="obs-phone-heading"><div><div className="section-icon icon-violet"><Globe2 className="h-4 w-4" /></div><div><h2 className="section-title">MQTT controls</h2><p className="section-subtitle">{mqttStatus.connected ? `${mqttStatus.actions?.length || 0} actions · broker connected` : mqttStatus.message || 'Set up MQTT from the PC editor'}</p></div></div><span className={`integration-status-led ${mqttStatus.connected ? 'is-connected' : ''}`} /></div>
            {mqttStatus.connected && mqttStatus.actions?.length ? <div className="mqtt-phone-actions">{mqttStatus.actions.map((action) => <button type="button" key={action.id} disabled={!online || !canControlMqtt} onClick={() => controlMqtt(action.id)}>{action.label}</button>)}</div> : <p className="obs-phone-empty">{mqttStatus.message || 'Add publish actions in the PC editor.'}</p>}
            {!canControlMqtt && <p className="obs-phone-permission-note">Allow phone control for this MQTT widget in the PC editor.</p>}
          </article>}
          {isMobileCompanion && mobileSections.includes('custom_actions') && <article className="surface-card custom-actions-phone-widget" aria-label="Custom actions" style={widgetGridStyle('custom_actions')} {...canvasProps('custom_actions')}>
            {resizeControls('custom_actions')}
            <div className="obs-phone-heading"><div><div className="section-icon icon-violet"><Shapes className="h-4 w-4" /></div><div><h2 className="section-title">Custom actions</h2><p className="section-subtitle">{online ? `${customPhoneActions.length} actions · PC connected` : 'PC offline'}</p></div></div><span className={`integration-status-led ${online ? 'is-connected' : ''}`} /></div>
            {customPhoneActions.length ? <div className="custom-actions-phone-list">{customPhoneActions.map((action) => <button type="button" key={action.id} disabled={!online || !canControlCustomActions} onClick={() => controlCustomAction(action.id)}>{action.label}</button>)}</div> : <p className="obs-phone-empty">No custom actions configured for this workspace on the PC.</p>}
            {!canControlCustomActions && <p className="obs-phone-permission-note">Allow phone control for custom actions on this page in the PC editor.</p>}
          </article>}
          {isMobileCompanion && mobileSections.includes('discord') && <article className="surface-card discord-phone-widget" aria-label="Discord controls" style={widgetGridStyle('discord')} {...canvasProps('discord')}>
            {resizeControls('discord')}
            <div className="obs-phone-heading"><div><div className="section-icon icon-violet"><Globe2 className="h-4 w-4" /></div><div><h2 className="section-title">Discord</h2><p className="section-subtitle">{discordStatus.app_running ? 'Discord desktop is running' : 'Open Discord on this PC'}</p></div></div><span className={`integration-status-led ${discordStatus.app_running && discordStatus.enabled ? 'is-connected' : ''}`} /></div>
            <div className="discord-phone-controls"><button type="button" disabled={!online || !discordStatus.enabled || !discordStatus.app_running || !canControlDiscord} onClick={() => controlDiscord('mute')}>Toggle mute</button><button type="button" disabled={!online || !discordStatus.enabled || !discordStatus.app_running || !canControlDiscord} onClick={() => controlDiscord('deafen')}>Toggle deafen</button></div>
            <p className="discord-keybind-note">Keybinds: {discordStatus.mute_shortcut} · {discordStatus.deafen_shortcut}</p>
            {!canControlDiscord && <p className="obs-phone-permission-note">Allow phone control for Discord on this page in the PC editor.</p>}
          </article>}
        </motion.div>
        </div>
        </div>
      </div>
    </main>
    </MotionConfig>
  );
}
