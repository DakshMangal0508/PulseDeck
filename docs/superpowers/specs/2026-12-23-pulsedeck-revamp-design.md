# PulseDeck UI/UX Revamp Design

Date: 2026-12-23  
Stitch project: `PulseDeck Revamp` (`https://stitch.google.com/projects/4311149922721876320`)  
Canvas nodes:
- **PC Deck Editor** (`1440×960`): `node_13449641866975265176` (`screens/pc-deck-editor/PcDeckEditor.html`)
- **Landscape Phone Deck** (`915×412`): `node_8412735319720938494` (`screens/landscape-phone-deck/LandscapePhoneDeck.html`)
- **Design System**: `node_13577089108400491570` (`DESIGN.md`)

## Intent and why
PulseDeck's current PC deck editor stacks four chrome bars above the 12×6 canvas (top bar, sync status line, workspace bar, and a tall page-settings card), duplicates the layout-preset strip in both editor views, and carries two small UI bugs (`↑` on the "Move page later" button and a garbled drag-grip glyph). Meanwhile, the paired landscape phone deck needs tighter surface hierarchy, cleaner touch spacing, and visual alignment with the new Concept C (`PulseDeckMark`) charcoal and dusty-purple identity.

## Goals
- Make the **12×6 landscape canvas** the unmistakable centerpiece above the fold in the PC editor (`1440×960` and down to `1180px` desktop widths).
- Consolidate the PC editor chrome into **one unified top bar** (brand + inline workspace switcher + connection status pill + `Connect phone`, `Integrations`, `Revert`, primary `Save`, and Tauri min/max/close controls).
- Switch the PC editor workbench to a **3-column layout**: compact left pages rail | center hero stage (slim page header + canvas/preview + single preset bar) | compact right inspector rail (searchable widget palette + selected widget settings).
- Keep the **landscape phone deck** on the exact same `DESIGN.md` token system (`#101014`–`#1d1c26` surfaces, `#a98bcf`/`#b9a2d5` accents, `#252230`/`#383346` hairline borders, `#4ea87a` restrained connected dot, `tabular-nums` on timers/percentages/clocks).
- Fix the existing UI bugs in `frontend/App.jsx` (`ArrowUp`/`ArrowDown` page reorder buttons, `GripVertical` drag handle, single layout-preset bar).

## Non-goals
- No backend API, auth, pairing, or database changes (`backend/Server.py` untouched).
- No new dependencies (reuse existing React 18, Lucide icons, `PulseDeckMark`, CSS tokens).
- No architectural rewrite of `Server.py` / `App.jsx` / `main.dart` in this pass.
- No AI widgets, system-monitoring widgets, or layout editing controls on the phone.

## Anti-goals
- Do not lose any existing editor capability (duplicate, clear, set home, replace template, export/import JSON, return-home timer, delete, per-widget `allow_control`, keyboard resize, drag-and-drop).
- Do not break Tauri frameless window dragging or minimize/maximize/close actions.
- Do not introduce harsh neon colors, redundant subtitles, or extra visual clutter.

## Approaches considered
1. **Stitch-guided UI/CSS revamp in place (Selected)** — Apply the Stitch `DESIGN.md` tokens, unified top bar, 3-column PC editor workbench, and refined landscape phone deck styling inside `frontend/App.jsx` and `frontend/phone-editor.css`, then rebuild `mobile/assets/web/`. Minimal regression risk, keeps the existing backend and Tauri integration untouched.
2. **Full architectural refactor + revamp** — Split `Server.py`, `App.jsx`, `style.css`, and `main.dart` while redesigning. Cleaner long-term, but mixes behavioral risk with visual polish; deferred as a follow-up.
3. **Design-only in Stitch** — Stop at canvas mockups. Rejected because the user asked to implement the revamp in React/CSS after designing in Stitch.

## Design decisions (from Stitch + user choices)
- **Design tokens (`phone-editor.css`)**: Adopt the Stitch `DESIGN.md` color variables (`--pd-surface-deep`, `--pd-surface`, `--pd-container`, `--pd-container-high`, `--pd-outline`, `--pd-primary`, `--pd-primary-soft`, `--pd-connected`, `--pd-destructive`) scoped cleanly under `.deck-shell`.
- **Unified PC editor top bar**: Single compact sticky header (`min-height: 52px`) merging brand mark (`PulseDeckMark`), inline workspace pills (`+ Manage` / `+ Workspace`), phone connection status pill (with subtle `#4ea87a` dot), `Connect phone`, `Integrations`, `Revert`, primary `Save`, and Tauri window controls. Sync status shifts into a compact inline indicator next to Save / top bar tooltip (and expands clearly when saving, dirty, or errored so errors are never hidden).
- **Slim page header + overflow menu**: Replace the tall multi-row `phone-page-settings-card` with a single compact header row containing the editable page title input, `Shown on phone` toggle, `Layout` / `Live preview` segmented switch, `ArrowUp`/`ArrowDown` reorder buttons, and a compact `⋯` `<details>` menu housing `Replace with template`, `Duplicate page`, `Clear widgets`, `Set as home`, `Export page`, `Return to home after`, and `Delete page`.
- **3-column workbench**: Left pages rail (`200px`), center hero stage (`minmax(0, 1fr)` with crisp grid-guide 12×6 canvas, `GripVertical` handle, corner resize handle, and a single layout-preset bar beneath the canvas/preview), right inspector rail (`280px` with searchable widget palette + selected widget settings). Collapses gracefully at `<= 1180px` and `<= 760px`.
- **Landscape phone deck (`data-mobile-app="true"` / `data-phone-preview="true"`)**: Apply the refined matte charcoal-violet card surfaces, cleaner hairline borders, balanced `Now Playing` / `Volume Mixer` / `Clock` / `Shortcuts` / `Open Apps` spacing, `tabular-nums`, and slim bottom page-switcher dock with a subtle connection dot.

## Left to the builder
- Exact responsive breakpoints below `1180px` so no buttons clip at `960×680` (`tauri.conf.json` minimum window size).
- Keeping dirty/error sync messages immediately visible even with the unified top bar.
- Preserving every `aria-label`, `role`, `data-*` attribute, and keyboard shortcut.
