# PulseDeck mobile app

This is the standalone Flutter app for Android and iOS. It has its own Dart package, dependencies, and platform projects. The Windows app remains in `desktop/`; the browser dashboard source remains in `frontend/`. Mobile packages a separate build of the existing React dashboard in a Flutter WebView, so mobile has the same controls and visual layout without sharing generated build output with the browser or desktop apps.

## Set up

Install Flutter and Android Studio, then from this folder run:

```powershell
flutter pub get
flutter run
```

The Android and iOS platform runners are already generated inside this project. iOS builds and simulator runs require macOS with Xcode; Android can be built from Windows.

The companion app uses a dedicated HTTPS phone API on the PC (port 8002). QR pairing provisions a scoped phone session and pins the PC certificate fingerprint; Wi-Fi discovery uses mDNS first and subnet scanning as a fallback. Android USB debugging can provide an ADB reverse route to the same API. The app shows the active route and reconnects when it changes. On iOS, the app declares `NSLocalNetworkUsageDescription` for local-network discovery.

The current `flutter_secure_storage` release requires Android API 23 or newer. Keep the generated Android `minSdk` at 23 or above.

Android predictive back is enabled in the launcher app manifest. The root screen leaves back handling to Android so users get the system back-to-home preview; route changes use Flutter's default predictive page transition. Screen content and controls are inset from system gesture areas.

The app is locked to landscape and uses safe-area insets so dashboard controls stay clear of system bars, cutouts, and gesture areas. Configure workspaces, pages, templates, widget placement, and workspace app launchers from the Windows PulseDeck editor. The phone displays the saved deck and does not include layout editing. The editor preview renders the phone dashboard with current PulseDeck data. Settings are stored by the PC backend and read by the paired phone. The dashboard streams status updates while visible and pauses its stream while backgrounded. Flutter serves the dashboard bundle on loopback; the Windows host address is injected as the API base and the scoped API token remains synchronized with Flutter secure storage.

## Current mobile slice

The sign-in screen supports QR pairing and PulseDeck account credentials. Host discovery checks the USB loopback route first, then mDNS, with subnet scanning as a fallback; there is no manual address entry. Wi-Fi pairing works when the phone is on Wi-Fi and the PC is on Ethernet, provided the router bridges both onto the same local network and does not isolate clients. For USB, connect the phone, enable USB debugging, accept the PC authorization prompt, and choose **Connect USB phone** in the PC connection dialog. PulseDeck uses `adb reverse` to route the phone's `127.0.0.1:8002` to the PC's HTTPS phone API; USB tethering is not used. Android Platform Tools must be installed and discoverable through `ANDROID_SDK_ROOT`, `ANDROID_HOME`, the standard SDK location, or `PATH`. To refresh the packaged web UI after frontend changes, run `powershell -ExecutionPolicy Bypass -File scripts/Build-Mobile-Web.ps1` from `mobile/`. The script builds into `mobile/.web-build/`, copies into `mobile/assets/web/`, and leaves `frontend/dist/` and `desktop/` untouched.

## Isolation rules

- Run Flutter commands from `mobile/`; do not place Dart imports or Flutter build hooks in `frontend/` or `desktop/`.
- Keep generated Flutter output (`mobile/build/`, `.dart_tool/`, and platform-local settings) inside this project.
- Keep the API contract in the FastAPI backend. The mobile app must never write into the React `frontend/dist/` directory used by the browser and Tauri desktop builds.

