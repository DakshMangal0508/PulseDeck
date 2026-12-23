<div align="center">

<img src="assets/pulsedeck-banner.png" alt="PulseDeck — Windows Deck Editor and Landscape Phone Control Surface" width="100%" />

<br />

<p>Configure workspaces, pages, widget layouts, and launchers on your PC — then control media, volume, shortcuts, apps, OBS, Home Assistant, MQTT, and Discord straight from your phone.</p>

<p>
  <a href="https://github.com/DakshMangal0508/PulseDeck/actions/workflows/ci.yml"><img alt="CI" src="https://github.com/DakshMangal0508/PulseDeck/actions/workflows/ci.yml/badge.svg?style=for-the-badge&labelColor=18181f" /></a>
  <img alt="Version" src="https://img.shields.io/badge/version-0.1.20-a98bcf?style=for-the-badge&labelColor=18181f" />
  <img alt="Platform" src="https://img.shields.io/badge/Windows-10%20%2F%2011-b9a2d5?style=for-the-badge&logo=windows&logoColor=white&labelColor=18181f" />
  <img alt="Mobile" src="https://img.shields.io/badge/Flutter-Android%20%26%20iOS-b9a2d5?style=for-the-badge&logo=flutter&logoColor=white&labelColor=18181f" />
  <img alt="Desktop" src="https://img.shields.io/badge/Tauri%20v2-Desktop-a98bcf?style=for-the-badge&logo=tauri&logoColor=white&labelColor=18181f" />
  <img alt="Backend" src="https://img.shields.io/badge/FastAPI-Python%203.10--3.14-b9a2d5?style=for-the-badge&logo=fastapi&logoColor=white&labelColor=18181f" />
  <img alt="Frontend" src="https://img.shields.io/badge/React%2018-Vite-a98bcf?style=for-the-badge&logo=react&logoColor=white&labelColor=18181f" />
</p>

[Features](#features) · [Architecture](#architecture) · [Quick Start](#quick-start) · [Connect Your Phone](#connect-your-phone) · [Integrations](#integrations) · [Security](#security) · [Troubleshooting](#troubleshooting)

</div>

---

## Features

| Category | What you get |
| --- | --- |
| **PC Deck Editor** | 12 × 6 landscape canvas with drag-and-drop, snapping, collision-aware reflow, corner resizing, templates, duplicate/clear, import/export, return-home timing, and a live preview inside the Tauri v2 app. |
| **Phone Control Surface** | Landscape-only Flutter companion with bundled web UI. Displays workspaces, pages, and launchers synced directly from the PC — layout editing stays PC-only. |
| **Windows Media & Audio** | Live metadata, artwork, playback state, seek, play/pause/next/prev through Windows media sessions (Spotify, browsers, VLC), optional Spotify Web API fallback, plus master and active per-app volume sliders. |
| **Shortcuts & Apps** | Allowlisted presets and recorded sequences (up to 5 chords with `Ctrl` / `Alt` / `Shift` / `Win`), auto-switching profiles by app, and Windows Start Menu app launching per workspace. |
| **Built-in Widgets** | Media player, adaptive clock, focus timer, checklist, notes, volume mixer, shortcuts, app launcher, and optional sports scores (football & cricket). |
| **Smart Integrations** | OBS Studio, Home Assistant, MQTT publish actions, Discord mute/deafen keybinds, and multi-step custom actions — all with per-page phone-control permissions. |
| **Private Connectivity** | Single-use QR pairing, pinned TLS certificate on HTTPS port `8002`, scoped phone tokens, mDNS discovery with subnet-scan fallback, and ADB USB reverse support. |

---

## Architecture

```mermaid
flowchart LR
    subgraph PC["Windows PC (Signed-in Session)"]
        Editor["Tauri v2 Editor<br/>React 18 + Vite"]
        API["FastAPI Host<br/>Port 8000 (Local) · Port 8002 (HTTPS Phone API)"]
        Win["Windows APIs<br/>Media · Audio (Pycaw) · Keys · Apps"]
        Editor <-->|"HTTP localhost:8000"| API
        API <--> Win
    end

    subgraph Phone["Phone Companion (Flutter Landscape)"]
        App["PulseDeck Mobile<br/>Bundled Web Dashboard"]
    end

    subgraph Services["Optional Integrations"]
        OBS["OBS WebSocket"]
        HA["Home Assistant"]
        MQTT["MQTT Broker"]
        DC["Discord Keybinds"]
        SP["Spotify Web API"]
    end

    App <-->|"Pinned TLS · Port 8002<br/>Wi-Fi (mDNS) or USB (ADB)"| API
    API <--> OBS
    API <--> HA
    API <--> MQTT
    API <--> DC
    API <--> SP
```

### Repository layout

| Folder | Role |
| --- | --- |
| [`frontend/`](frontend/) | React 18, Vite 6, and Tailwind CSS deck editor and dashboard. |
| [`backend/`](backend/) | FastAPI server, Windows integrations, payload validation, and launcher scripts. Serves `frontend/dist` when present. |
| [`desktop/`](desktop/) | Tauri v2 Windows app, PyInstaller backend spec, and NSIS installer with firewall hooks. |
| [`mobile/`](mobile/) | Flutter Android/iOS companion app with bundled web assets (`mobile/assets/web/`). |

---

## Quick Start

**Requirements:** Windows 10/11 · Python 3.10–3.14 (`3.14` recommended for Pycaw compatibility) · Node.js 18+

### Run locally (Web + Backend)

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

Open `http://localhost:8000` and create the single local account (password of at least 10 characters).

> [!IMPORTANT]
> Run the backend in your signed-in Windows session (not as a Windows service) so Windows media and audio controls can access your desktop session.

To start hidden or at sign-in, use `backend\Start-PulseDeck.ps1` (logs to `backend\backend.log` and `backend\backend-error.log`) or `backend\Install-PulseDeck-AutoStart.ps1` (remove with `backend\Uninstall-PulseDeck-AutoStart.ps1`).

### Build the Windows desktop app (Tauri v2)

Install Python 3.14, Rust (MSVC toolchain), Visual Studio C++ Build Tools + Windows SDK, and `cargo install tauri-cli --version "^2" --locked`. Ensure `.venv314` has `desktop\requirements-build.txt` installed, then from `desktop/`:

```powershell
npm run tauri:dev      # development
npm run tauri:build    # builds NSIS installer under src-tauri/target/release/bundle/nsis/
```

### Build the Flutter mobile app

Install Flutter and the Android toolchain, then see [`mobile/README.md`](mobile/README.md). iOS builds require macOS and Xcode.

```powershell
Push-Location mobile
powershell -ExecutionPolicy Bypass -File scripts/Build-Mobile-Web.ps1
Push-Location android
.\gradlew.bat assembleRelease
Pop-Location
Pop-Location
```

### Run checks

```powershell
Push-Location frontend
npm run build
Pop-Location
.venv314\Scripts\python.exe -m unittest discover -s backend/tests -v
```

---

## Connect Your Phone

1. Put your phone and PC on the same trusted local network (Ethernet on PC + Wi-Fi on phone works as long as the router doesn't isolate clients), **or** connect over USB with Android USB debugging enabled.
2. Open PulseDeck on the PC and sign in. The PC remembers its sign-in across restarts.
3. Open the connection panel and scan the **pairing QR code** using the PulseDeck mobile app.
   - Single-use codes expire after **5 minutes** and refresh while the panel is open.
   - Pairing pins the host certificate and issues scoped credentials for HTTPS port `8002`.
   - Host discovery checks USB (`adb reverse`), then **mDNS**, with **subnet scanning** as fallback (no manual URL entry required).
4. For USB connections, choose **Connect USB phone** in the PC connection dialog (uses `adb reverse` on `127.0.0.1:8002`; requires Android Platform Tools).
5. Use **Sign out** on a device to revoke its session. Keep the PC awake while controlling it from your phone.

> [!TIP]
> The NSIS installer automatically adds Windows Firewall rules for **TCP `8002`** (Phone API) and **UDP `5353`** (mDNS discovery) scoped to the local subnet. If running from source, allow Python on **private networks only**. Do not forward either port from your router.

---

## Integrations

All integrations are configured on the PC inside **Customize phone dashboard**. Secrets are protected with **Windows DPAPI**, and phone control starts **disabled** until you toggle **Allow phone control** on each widget/page.

<details>
<summary><strong>OBS Studio</strong> — scenes, streaming, and recording</summary>

Enable WebSocket under **Tools → WebSocket Server Settings** (built into OBS 28+), then enter the local WebSocket port and password in PulseDeck. Currently connects to OBS on the same PC only.
</details>

<details>
<summary><strong>Home Assistant</strong> — lights, switches, scenes, and scripts</summary>

Enable Home Assistant, enter your server URL and a long-lived access token, and list the entity IDs to expose (e.g., `light.desk_lamp, switch.fan, scene.movie_time`). HTTP is allowed only for local/private-network addresses; use HTTPS remotely.
</details>

<details>
<summary><strong>MQTT</strong> — named publish actions</summary>

Configure broker host, port, optional username/password, and TLS. Add named actions with topic, payload, and QoS. The phone receives only action IDs and labels; the PC publishes the saved message when triggered.
</details>

<details>
<summary><strong>Discord</strong> — desktop mute & deafen keybinds</summary>

Enable Discord controls and match your keybinds under **Discord User Settings → Keybinds** (defaults: `ctrl+shift+m` and `ctrl+shift+d`). Reports whether Discord is running; does not read live mute/deafen state.
</details>

<details>
<summary><strong>Custom phone actions</strong> — multi-step macros</summary>

Chain up to 5 allowlisted shortcut, app-launch, or media-control steps per workspace. The phone can never supply arbitrary commands, paths, or key sequences.
</details>

<details>
<summary><strong>Optional Spotify Web API</strong> — fallback media metadata & controls</summary>

Create an app in the [Spotify Developer Dashboard](https://developer.spotify.com/dashboard), register `http://127.0.0.1:8000/api/spotify/callback` (or your HTTPS callback when deployed separately), then set:

```powershell
$env:PULSEDECK_SPOTIFY_CLIENT_ID = "your-client-id"
$env:PULSEDECK_SPOTIFY_CLIENT_SECRET = "your-client-secret"
```

Restart the host and click **Connect** on the Spotify card. Refresh tokens are stored in PulseDeck's data directory.
</details>

<details>
<summary><strong>Sports scores</strong> — optional football & cricket widgets</summary>

Click **Add team score** below the date to follow a football team/league or cricket team. Refreshes every minute from ESPN's public football scoreboard and ESPNcricinfo's current-match feed while the PC has internet access.
</details>

---

## Security

- **Local accounts:** Salted password hashes stored in SQLite; never stored in plaintext.
- **Scoped phone access:** QR pairing issues a certificate-pinned HTTPS session limited to allowed phone API endpoints on port `8002`.
- **Allowlisted host control:** Shortcuts (`backend/validation.py`), built-in/Start Menu apps, media actions, and active audio session IDs only — no arbitrary commands from the phone.
- **DPAPI-protected secrets:** Integration passwords and tokens are encrypted with Windows DPAPI.
- **Local network first:** Plain HTTP on `localhost:8000` is for the PC host only. Never expose ports `8000` or `8002` directly to the public internet.

<details>
<summary><strong>Account recovery & SMTP setup</strong></summary>

For the installed Windows app, SMTP settings live in `%LOCALAPPDATA%\com.pulsedeck.desktop\PulseDeck\.env` (a Gmail-ready template is generated on first launch).

For Gmail, enable 2-Step Verification and create an app password, then set:
- `PULSEDECK_SMTP_USERNAME` & `PULSEDECK_SMTP_FROM` — your Gmail address
- `PULSEDECK_SMTP_PASSWORD` — your Google app password
- `smtp.gmail.com`, port `587`, `PULSEDECK_SMTP_USE_SSL=false`, `PULSEDECK_SMTP_STARTTLS=true`

Add/verify a recovery email during setup or under **Connection → Recovery email**. Password reset links expire in 30 minutes and sign out existing devices.
</details>

<details>
<summary><strong>Deploy frontend & backend separately</strong></summary>

- **Frontend (`frontend/`):** Static host running `npm ci && npm run build`, publishing `dist/`. Set `VITE_API_BASE_URL` to the backend's HTTPS URL and rewrite `/account` and non-file paths to `/index.html`. See `frontend/.env.example`.
- **Backend (`backend/`):** Must run on a **Windows host/VM** in the signed-in desktop session (Linux containers cannot access Windows audio/media/keyboard APIs). Set `PULSEDECK_ALLOWED_ORIGINS`, `PULSEDECK_FRONTEND_URL`, `PULSEDECK_DATA_DIR` (persistent storage), and optionally `PULSEDECK_ALLOW_REMOTE_SETUP=true` only during initial setup. Keep behind an authenticated HTTPS proxy or VPN. See `backend/.env.example`.
- **Spotify callback:** Set `PULSEDECK_SPOTIFY_REDIRECT_URI=https://api.example.com/api/spotify/callback`.
</details>

---

## Troubleshooting

| Symptom | Fix |
| --- | --- |
| Phone cannot find PC over Wi-Fi | Confirm both devices are on the same network without client isolation, allow TCP `8002` and UDP `5353` on private networks in Windows Firewall, and retry QR pairing. |
| Phone signed out after PC restart | Scan a fresh QR code from the PC. (PC sign-in survives restarts.) |
| App volume missing | Play audio in that app so Windows creates an active audio session. |
| `404` page in combined local mode | Run `npm run build` in `frontend/` before starting `backend\Server.py`. |
| Dev frontend blocked by CORS | Add the exact dev origin (e.g. `http://<PC-IP>:5173`) to `PULSEDECK_ALLOWED_ORIGINS` before starting the backend. |
