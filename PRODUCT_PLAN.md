# PulseDeck product plan

Updated: 2026-12-23

## Product direction

PulseDeck is a landscape phone control deck designed and configured from the Windows companion. The Windows app is an editor with a live view of the actual phone deck; the phone is the control surface. Keep PulseDeck's charcoal and dusty-purple look with restrained ambient lighting. Prioritize controls that work quickly and reliably over matching another product's widget count.

## Product boundaries

- The Windows companion opens directly into the deck editor. It does not need a separate PC control dashboard.
- Workspaces and pages are configured on the PC and synced from the PC to the paired phone.
- The phone app is landscape-only. It displays and operates the saved deck; layout customization stays on the PC.
- Exclude AI and system-monitoring widgets.
- Keep a browser dashboard for local development and separately hosted deployments.

## Current implementation

### PC editor

- Workspaces each have their own pages, templates, page visibility and home-page selection, launcher choices, and widget arrangement.
- The 12 by 6 landscape canvas supports pointer dragging, grid snapping, collision-aware reflow, and corner resizing.
- The searchable palette adds widgets by click or drag. Page controls include duplicate, clear, rename, template replacement, import/export, and return-home timing.
- Layout and Live preview are separate editor views. Live preview embeds the real dashboard with current PulseDeck data.
- The editor uses fixed header/workspace rows and a separately scrolling work area to keep controls from overlapping the page content.
- Saving, reverting, connection state, pairing, and integration setup are available from the editor.

### Phone deck and controls

- The Flutter app locks to landscape and renders the dashboard from bundled web assets.
- The PC owns workspace, page, layout, and launcher settings; the paired phone reads them through its authenticated API.
- The current catalog covers media, clock, focus timer, checklist, notes, audio volume, shortcuts, apps, OBS, Home Assistant, MQTT, custom actions, and Discord.
- The clock adapts to its tile size; short tiles use a centered digital readout.
- Theme styling uses charcoal, dusty purple, subtle ambient gradients, and reduced-motion handling.

### Host data and connectivity

- Windows media and audio are served from a cached host snapshot. Player selection can follow the active Windows media session, with Spotify API support as a fallback.
- Status updates use authenticated SSE with reconnect and polling fallback; phone updates pause in the background.
- QR pairing issues scoped credentials. The phone uses a pinned HTTPS API over Wi-Fi or ADB USB reverse, with mDNS discovery, subnet scanning fallback, and route-aware reconnect.
- OBS, Home Assistant, MQTT, Discord, and custom actions have PC setup, status reporting, and per-widget phone-control permissions.

## Next priorities

1. Check the packaged PC editor at common window sizes: title bar, window controls, page rail, fixed header, scrolling, canvas drag/reflow, resize, save, revert, and phone pairing.
2. Check the live preview and physical phone in landscape, especially clock and other widgets at minimum and maximum sizes, navigation fit, and touch targets.
3. Exercise page templates, duplicate/clear, visibility, home selection, JSON import/export, return-home timing, and per-workspace launcher sync end to end.
4. Verify Windows media selection and controls across available players, plus master and per-app volume.
5. Verify each integration against its actual service, including offline, bad-credential, and denied-phone-control states.
6. Check physical Wi-Fi/USB discovery and route switching. Verify Bonjour discovery and pinned TLS on an iOS device when a macOS/Xcode build machine is available.
7. Measure update latency and host load with several phones and slow or unavailable media providers.

## Verification status

- Windows NSIS installer config, Tauri `Cargo.toml`, `frontend/package.json`, and Flutter `pubspec.yaml` are synced at `0.1.20`.
- Latest built binaries on disk are Windows installer `0.1.19` and Android APK `0.1.20` (both predate the Concept C logo and SVG brand mark — rebuild both for a clean `0.1.20` release).
- Concept C Bento Control Surface logo, multi-resolution Windows `.ico`, Android/iOS icons, SVG favicon, in-app `PulseDeckMark`, GitHub hero banner, and GitHub Actions CI are in place.
- Backend tests cover payload validation (`test_validation.py`) and Windows server helpers (`test_server_helpers.py`).
- Earlier Android API 36 emulator sessions verified QR sign-in, authenticated settings reads, and USB/Wi-Fi route handoff. The latest editor and clock layout fixes still need a visual pass in the packaged PC app and on a physical phone.
- Live service checks for OBS, Home Assistant, MQTT, and Discord remain outstanding. iOS device checks require macOS and Xcode.

## Build reference

From the repository root:

~~~powershell
Push-Location frontend
npm ci
npm run build
Pop-Location
~~~

Build the Windows installer from desktop with npm run tauri:build. The installer is written under desktop/src-tauri/target/release/bundle/nsis/.

Refresh the phone's embedded dashboard from mobile with powershell -ExecutionPolicy Bypass -File scripts/Build-Mobile-Web.ps1. Build the Android release APK from mobile/android with .\gradlew.bat assembleRelease.
