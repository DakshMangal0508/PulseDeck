# PulseDeck

PulseDeck pairs a Windows deck editor with a landscape phone control surface. Configure workspaces, pages, widget layouts, and app choices on the PC; the paired phone reads those settings and renders the live deck. Controls include Windows media, audio volume, shortcuts, apps, OBS, and configured integrations. The React frontend and FastAPI backend can also be built and deployed independently.

## Repository layout

- `frontend/` — React, Vite, and static-host build files.
- `backend/` — FastAPI server, Windows integrations, Python requirements, and its launcher scripts.
- `backend/Server.py` serves `frontend/dist` when it exists, so the combined local setup remains available.

## Requirements

- Windows 10/11
- Python 3.10 through 3.14 for Windows media and audio support (3.14 recommended)
- Node.js 18 or newer

## Build and run PulseDeck

From the repository root, install backend dependencies and build the frontend:

```powershell
py install 3.14
py -3.14 -m venv .venv314
.venv314\Scripts\python.exe -m pip install -r desktop\requirements-build.txt
Push-Location frontend
npm ci
npm run build
Pop-Location
.venv314\Scripts\python.exe backend\Server.py
```

For local use, the backend serves the built interface and API on port 8000. PulseDeck opens a separate account page for setup and sign-in. Create the single account there the first time with a username and a password of at least 10 characters. The PC remembers its sign-in across Windows restarts. For a split deployment, remote first-time account setup is disabled by default; enable it with `PULSEDECK_ALLOW_REMOTE_SETUP=true` only while setting up a private deployment.

Keep the backend running in your signed-in Windows session. To start it hidden, run `backend\Start-PulseDeck.ps1`; logs go to `backend\backend.log` and `backend\backend-error.log`. To start it at Windows sign-in, run `backend\Install-PulseDeck-AutoStart.ps1`; remove the task with `backend\Uninstall-PulseDeck-AutoStart.ps1`. The PC dashboard is available at `http://localhost:8000`; the paired phone connects through the dedicated HTTPS API on port 8002. Windows media and volume controls require the backend to run as your signed-in user, not as a Windows service.

## Windows desktop app (Tauri v2)

The Tauri v2 Windows app opens directly into the phone deck editor. Create workspaces and pages, choose templates, search and arrange widgets, resize cards, select apps, and save settings for the paired phone. The editor's live preview renders the actual landscape dashboard with current PulseDeck data. Phone layout customization is PC-only.

To rebuild the Windows installer, install Python 3.14, Rust with the MSVC toolchain, the Visual Studio C++ Build Tools and Windows SDK, then install the Tauri CLI with `cargo install tauri-cli --version "^2" --locked`. Create `.venv314` with Python 3.14 and install `desktop\requirements-build.txt` into it; this includes both backend dependencies and PyInstaller. From `desktop/`, run `cargo tauri dev` for development or `cargo tauri build` to create the NSIS installer. The packaging script checks the Python version because Pycaw's supported Windows matrix currently covers Python 3.10 through 3.14. Installer signing and optional Windows sign-in startup remain later setup work.

## Flutter mobile app

The Android and iOS companion app is in the independent `mobile/` Flutter project. It runs in landscape, pairs through a QR code, discovers the host over mDNS with subnet scanning as a fallback, and uses an app-specific HTTPS API with a pinned certificate and scoped phone credentials. Wi-Fi and ADB USB reverse are routes to that same API; the phone reconnects when the active route changes. Install Flutter and the Android toolchain, then see `mobile/README.md` for setup. iOS builds require macOS and Xcode.

## Deploy the frontend and backend separately

### Frontend

Deploy the `frontend/` folder as a static site. Use `npm ci` as the install command and `npm run build` as the build command; publish `dist/`. Set `VITE_API_BASE_URL` to the backend's HTTPS URL, for example `https://api.example.com`. The static host must rewrite `/account` and other non-file paths to `/index.html` for client-side routing. A sample variable file is in `frontend/.env.example`.

### Backend

Deploy the `backend/` folder to a **Windows host or Windows VM** that runs in the signed-in desktop session. This backend uses Windows APIs for audio, keyboard, app launching, and media controls, so a generic Linux Python container cannot provide those features. Set `PULSEDECK_ALLOWED_ORIGINS` to the exact frontend origin (scheme and host), `PULSEDECK_FRONTEND_URL` to the public frontend URL, and `PULSEDECK_ALLOW_REMOTE_SETUP=true` if the first account will be created through the separately hosted frontend. Add other comma-separated frontend origins if needed. A sample is in `backend/.env.example`; configure these values in the platform's environment settings.

Mount persistent storage and set `PULSEDECK_DATA_DIR` to it. PulseDeck stores the account database, OAuth refresh tokens, and uploaded sounds there; ephemeral storage loses them when the service is replaced. Use HTTPS for both sites and keep the backend private behind an authenticated HTTPS proxy or VPN. A public frontend calling a plain HTTP backend will be blocked by browsers as mixed content.

For Spotify OAuth, set `PULSEDECK_SPOTIFY_REDIRECT_URI` to `https://api.example.com/api/spotify/callback` and register that exact URL in the Spotify Developer Dashboard. 
The host still accepts only the shortcuts listed in `backend/validation.py`, known media actions, and Windows audio session identifiers returned by the status endpoint, plus the master volume target. The Volume mixer lists apps that currently have an active Windows audio session; an app disappears when its session stops producing audio.

### Account recovery

PulseDeck stores a salted password hash in its local SQLite account database; it never stores the account password in plaintext. For the installed Windows app, SMTP settings live in `%LOCALAPPDATA%\com.pulsedeck.desktop\PulseDeck\.env`. PulseDeck creates a Gmail-ready template there the first time it starts. Set `PULSEDECK_SMTP_USERNAME` and `PULSEDECK_SMTP_FROM` to your Gmail address, and `PULSEDECK_SMTP_PASSWORD` to a Google app password. Keep that app password in this local file; do not commit or share it. Restart PulseDeck after saving.

For Gmail, enable 2-Step Verification on the Google account and create an app password. Use `smtp.gmail.com`, port `587`, `PULSEDECK_SMTP_USE_SSL=false`, and `PULSEDECK_SMTP_STARTTLS=true`. Google may hide app passwords for accounts using certain security configurations. `PULSEDECK_FRONTEND_URL` must be the reachable frontend URL so email links open the correct site; for local use, leave it unset to use the backend URL.

New accounts can add an optional recovery email during setup. Existing users can sign in on the PC, open **Connection → Recovery email**, and verify an address. From then on, **Forgot password?** emails a one-time link that expires in 30 minutes; using it signs out existing devices. If email recovery is unavailable, the password can only be reset locally from the PC running PulseDeck.

The track card follows the currently playing Windows media session, showing its player name, metadata, artwork, playback state, and timeline when the player exposes them. Play, pause, next, previous, and seek are sent through Windows media controls, so compatible players such as Spotify, browsers, and VLC work without separate account permissions. Spotify OAuth remains an optional fallback for Spotify-specific cases. Run the host in the signed-in desktop session; restricted or service-run processes cannot access the user's media session.

### Optional Spotify Web API connection

The Spotify Web API can provide current-track metadata and playback controls when the Windows media session is unavailable. Create an app in the [Spotify Developer Dashboard](https://developer.spotify.com/dashboard), add `http://127.0.0.1:8000/api/spotify/callback` as its redirect URI for local use, then set these variables in the PowerShell session that starts PulseDeck:

```powershell
$env:PULSEDECK_SPOTIFY_CLIENT_ID = "your-client-id"
$env:PULSEDECK_SPOTIFY_CLIENT_SECRET = "your-client-secret"
```

For a separate deployment, use the public HTTPS callback described above. Restart the host, open PulseDeck, and choose **Connect** on the Spotify card. Approve the requested playback read and control access. PulseDeck stores the refresh token in its data directory and refreshes access tokens automatically. Keep the client secret private. Spotify account and app restrictions may apply to playback controls.


## Connect your phone on the same local network

1. Connect your phone and PC to the same trusted local network. The PC can use Ethernet while the phone uses Wi-Fi; avoid guest Wi-Fi or router client isolation.
2. On the PC, create the account the first time, then sign in. The PC remembers its sign-in across PulseDeck and Windows restarts.
3. Expand PulseDeck's connection panel and scan a QR code with your phone. The one-use pairing code signs the phone in and keeps it signed in until the server restarts. Codes expire after five minutes and refresh while the panel is open. Keep the QR visible only to people you trust.
4. If you open PulseDeck directly on your phone instead, sign in on its account page. Manual phone sign-in lasts for that browser session; after closing the browser, sign in again or scan the PC's QR code. QR-paired phone sessions last until the server restarts, including when the phone browser is closed and reopened.

The account password is hashed and stored in the PC's local PulseDeck data folder. Use **Sign out** on a device to revoke that device's session.

The PC must stay awake while you use the phone controls. Wi-Fi requires both devices on a reachable local network; USB uses Android USB debugging and ADB reverse.

If Windows Firewall prompts you, allow Python on **private networks only**. The desktop dashboard/account API uses port 8000; the companion phone API uses HTTPS on port 8002 and advertises its certificate fingerprint for pinning. Do not forward either port from your router.

During development, run `npm run dev -- --host 0.0.0.0` from `frontend/`. For phone access to that development page, add its exact origin (including the PC's IP and port 5173) to `PULSEDECK_ALLOWED_ORIGINS` before starting the backend.

PulseDeck uses its dark theme and Phosphor shortcut icons by default.

Sports scores are optional. Choose **Add team score** below the date to follow a football or cricket team; football also asks for a league. The selection is saved in that browser, refreshes every minute, and can be changed or removed from the score card. Scores come from ESPN's public football scoreboard and ESPNcricinfo's current-match feed, so a score appears only when the selected team has a recent/upcoming football fixture or a current cricket match in the feed. The PC host needs internet access while the feature is in use.

Use **Manage** beside the workspace tabs to rename the selected profile, edit or remove its shortcut cards, and set app names for automatic profile switching. **Add profile** creates another workspace. Profile edits are saved in that browser's local storage. Choose a preset action or record a sequence of up to five key chords with Ctrl, Alt, Shift, and Win modifiers. If the host does not detect the Windows key, click **Win** to add it to the next chord. While recording, keyboard input is suppressed on the host PC so the chord does not also trigger its normal action. Pause for four seconds to finish; press Escape to cancel. Recording automatically stops after 20 seconds. Arbitrary text is not accepted.

The **Open apps** pane launches built-in apps and shortcuts discovered from the host's Windows Start Menu. Select **Edit**, then **Add app** to choose another entry; the app list comes from the host and the selected launcher list is saved on the PC per workspace and shared with the paired phone. Built-in launch requests use a fixed application allowlist; Start Menu entries launch only their discovered shortcut.

### OBS Studio controls

In **Customize phone dashboard**, configure the local OBS WebSocket port and password under **OBS Studio**, then choose the OBS widget for a phone page. OBS WebSocket is included in OBS Studio 28 and newer; enable it under **Tools → WebSocket Server Settings**. The password is protected with Windows DPAPI. Phone control starts disabled; enable **Allow phone control** on the OBS widget for each page that should control scenes, streaming, and recording. PulseDeck currently connects to OBS on the same PC only.

### Home Assistant controls

In **Customize phone dashboard**, enable **Home Assistant**, enter the server URL and a Home Assistant long-lived access token, then add the entity IDs to expose (for example `light.desk_lamp, switch.fan, scene.movie_time`). Tokens are protected with Windows DPAPI. HTTP is accepted only for local or private-network addresses; use HTTPS for a remote server. Add the Home Assistant widget to a page and turn on **Allow phone control** for that page to let the phone toggle lights and switches or run scenes and scripts. The editor shows connection status and the phone widget shows the selected entities' current state.

### MQTT controls

In **Customize phone dashboard**, enter the broker host and port, optional username/password, and enable TLS when the broker supports it. Add named publish actions with a topic, payload, and QoS. The password is protected with Windows DPAPI. The phone receives only action IDs and labels; the PC publishes the saved topic and payload after the action is invoked. Add the MQTT widget to a page and enable **Allow phone control** there before phone actions are accepted.

### Custom phone actions

In **Customize phone dashboard**, create actions for the selected workspace from up to five shortcut, app-launch, or media-control steps. These actions run through PulseDeck's existing allowlisted controls; the phone cannot supply commands, app paths, or keyboard sequences. Add the Custom actions widget to a page and enable **Allow phone control** for that page. The PC stores the workspace actions and exposes only their labels and IDs to the phone.

### Discord controls

In **Customize phone dashboard**, enable Discord controls and confirm the mute/deafen keybinds under Discord User Settings → Keybinds. The defaults are `ctrl+shift+m` and `ctrl+shift+d`. PulseDeck reports whether the Discord desktop process is running; the buttons send those keybinds and do not read Discord's current mute/deafen state. Add the Discord widget to a phone page and enable **Allow phone control** for that page.

## Network security

PulseDeck uses a local account and session token. In the combined local setup, the PC dashboard and account API on port 8000 use plain HTTP; the phone API on port 8002 uses HTTPS with QR-paired certificate pinning and scoped phone credentials. Allow the phone API through Windows Firewall on private networks and do not forward either port from your router. For separate hosting, use HTTPS for both frontend and backend and keep the backend behind an authenticated HTTPS proxy or VPN. Keep account credentials and platform secrets private.

## Troubleshooting

- **Phone cannot connect locally:** confirm the phone and PC are on the same reachable local network, retry QR or mDNS discovery, and allow PulseDeck's HTTPS phone API on port 8002 through Windows Firewall. For manual entry, use `https://<PC IPv4 address>:8002`.
- **Phone sign-in required after a server restart:** scan a fresh QR from the PC. The PC's remembered sign-in survives server restarts.
- **Page not found in combined local mode:** run `npm run build` from `frontend/` before starting the backend.
- **App volume is unavailable:** start audio in that app so Windows creates an active audio session.

## Checks

```powershell
cd frontend
npm run check
```

This builds the frontend and runs the backend payload validation unit tests.

