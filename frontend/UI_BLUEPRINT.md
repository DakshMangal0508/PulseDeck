# PulseDeck interface blueprint

## Product model

The Windows companion is the deck editor and the phone's live preview. The paired phone is the control surface. Keep settings and layout changes PC-owned and sync them to the phone.

The phone runs in landscape only. Its dashboard is built on a fixed 12 by 6 grid. The phone has no layout editor.

## Windows editor

~~~text
+--------------------------------------------------------------------------------+
| PulseDeck · connection state       Connect · Integrations · Revert · Save · □ X |
+--------------------------------------------------------------------------------+
| Workspaces: Windows | Gaming | Lightroom | Dev & Code                          |
+----------------------+---------------------------------------------------------+
| Pages rail           | Page title, layout / live preview, page settings         |
| Home                 |                                                         |
| Music                | 12 × 6 landscape phone canvas or actual live deck        |
| Gaming               |                                                         |
| + New page           | Widget settings and searchable widget palette            |
+----------------------+---------------------------------------------------------+
~~~

The title bar, connection status, and workspace controls stay in fixed rows. Page and canvas content scroll independently beneath them. This prevents page headings from sliding underneath the app header.

### Pages and workspaces

- Each workspace has separate phone pages, layout, and launcher choices.
- Pages can be named, reordered, shown or hidden, duplicated, cleared, replaced from a template, imported, and exported.
- A workspace can choose its home page and the delay before returning home.
- Page management should stay compact and secondary to the canvas.

### Canvas and preview

- Keep a 12-column by 6-row grid and the 16:9 landscape frame.
- Drag widgets to move them. Snap to grid cells and resolve collisions without overlap.
- Drag the corner grip to resize. Provide keyboard and settings controls as accessible alternatives.
- Click a widget to edit its options. Search or browse the palette to add widgets.
- Layout and Live preview are editor views of the same saved page. Live preview renders the actual phone dashboard and current PulseDeck data, not a mock-up.
- Small widgets must adapt their content to their bounds. A short clock tile centers a digital time; larger tiles can show its ring and date.

## Phone experience

- Keep the screen landscape-only and fit navigation within the visible width.
- Give sliders, transport, lights, shortcuts, and page navigation generous touch areas.
- Preserve the charcoal and dusty-purple palette with restrained ambient light around active controls.
- Avoid clipped cards and navigation. Let content inside a widget adapt before shrinking touch controls.
- Respect reduced-motion preferences.

## Widget catalog

The catalog focuses on everyday and PC-control uses:

- Media playback and player selection
- Master and per-app audio
- Shortcuts and app launchers
- Clock, focus timer, checklist, and notes
- OBS controls
- Home Assistant lights, switches, scenes, and scripts
- MQTT publish actions
- Custom actions and Discord keybinds

Integrations need explicit setup, clear connection state, protected credentials, and per-widget phone-control permissions. Do not add AI or system-monitoring widgets.

## Visual system

- Base: charcoal surfaces over a near-black background.
- Accent: dusty purple with soft, low-contrast ambient gradients and slider halos.
- Use glow to show state or interaction; keep inactive surfaces quiet.
- Keep labels readable and use tabular numerals for time, durations, and percentages.
- Disable ambient animation when reduced motion is requested.

## Responsive behavior

- Windows: reserve the header and workspace rows; scroll the workbench content without moving it underneath the header.
- Phone: landscape only, with safe-area insets and a fixed six-row canvas.
- At narrow widths, preserve usable controls and scroll the relevant pane instead of squeezing labels and touch targets.
