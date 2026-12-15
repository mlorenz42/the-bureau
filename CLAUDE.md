# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

The Bureau is a macOS Electron app (Apple Silicon): a walkable 2D office in which every coding agent
running in [Herdr](https://herdr.dev) is a character at a desk. The window holds three panes: the
Herdr client (left), shell tabs (top right) and the office canvas (bottom right).

## Commands

```bash
npm ci                 # install; no package runs install scripts ("allowScripts": node-pty false)
npm start              # run from source (electron .)
npm run install-app    # package (darwin arm64) and replace /Applications/The Bureau.app; deletes dist/
npm run hooks:install  # Claude Code SubagentStart/Stop hooks into ~/.claude/settings.local.json
```

There is no test suite, linter or build step. Check syntax with `node --check <file>`. The layout
code in `src/renderer/world.js` is pure and can be run in Node by stubbing
`global.window = { I18n: { t: (k) => k } }` before requiring it, then calling
`World.planForAspect(agents, {}, aspect)`, `World.buildWorld(plan)` and `World.findPath(...)`,
e.g. to check that every desk, lounge seat and pod seat is still reachable after a layout change.

Environment variables for development:
- `HERDR_BIN`, `HERDR_SOCKET`: which Herdr to use (`HERDR_BIN=/nonexistent` runs without one).
- `OFFICE_HOOK_PORT` (default 47321): port of the local hook server; change it to run a second
  instance next to the installed app.
- `OFFICE_LANG=en|de`: interface language (default: macOS language).
- `OFFICE_FAKE_STATUS=<paneId>=<status>,...`: override agent statuses.
- `OFFICE_SCREENSHOT=<file.png>` (+ `OFFICE_SCREENSHOT_DELAY` ms): capture the window and quit.
- `OFFICE_HERDR_CLIENT`: shell command to run in the Herdr pane instead of `herdr`.

## Architecture

**Main process (`src/main/`)**
- `herdr.js` reads agents, tabs and spaces with the `herdr` CLI (JSON output) and listens on the
  Herdr socket for structure and status events; `main.js` refreshes on events (debounced 120 ms)
  and at least every 5 s, and sends the snapshot to the renderer.
- `main.js` also owns the menus, settings IPC, the node-pty terminals (it strips `HERDR_*`
  variables so the embedded Herdr client doesn't refuse to start as "nested"), and an HTTP hook
  server on 127.0.0.1 that receives subagent start/stop events from `scripts/hooks.py` (only
  requests without an Origin and with `Content-Type: application/json`).
- `roster.js` gives agents stable names (Mulder and Scully first, then `settings.json` "names",
  then built-in names; recycled only after 24 h), stored in `roster.json` in the userData folder.
- `speaker.js` announces "done"/"needs you" through `speak.jxa.js` (JXA, AVSpeechSynthesizer,
  IPA pronunciations for German voices).
- `preload.js` exposes the IPC API as `window.office`; the window has context isolation and blocks
  navigation and new windows.

**Renderer (`src/renderer/`)**: plain scripts loaded in order by `index.html` (no bundler, no
modules), each publishing a global: `i18n.js` → `window.I18n`, `layout.js` → `Layout` (splitters,
pane toggles, state in localStorage), `world.js` → `World`, `sprites.js` → `Sprites`,
`terminals.js` → `Terminals` (xterm.js panes), `office.js` (simulation and rendering loop).
- `world.js` is the floor plan in tiles (`TILE` = 32 px). `planForAspect` tries widths and team
  depths (2–4 rows) and picks the plan that shows largest in the pane, preferring room for at
  least three meeting pods and fewer holes in the team bands; trial plans must work on a copy of
  the seat memory. Teams grow in whole rows, rooms along the top are capped in size, pods form one
  block. `buildWorld(plan)` produces the grid, decor, desks, seats and pods.
- `office.js` assigns targets (desks, lounge seats, my office for waiting agents, pods for
  subagent groups), moves characters along `findPath`, follows the focused Herdr tab, and renders.
  Planning only reruns when agents, teams, tab order or the pane's shape change. Floors, walls,
  decor and chairs are drawn into a cached static layer; everything in it must be part of its cache
  key in `drawStaticLayer`. Frame rate: 30 fps while something walks, 8 when idle or in the
  background, none while hidden; with animations off it renders only on change.
- `sprites.js` draws everything. World objects are in world pixels; text that must stay readable
  (name tags, plates, room names) is sized in screen pixels by dividing by `scale`.

**Visual rules** (keep them when adding things):
- Colour means status only: blue working, grey idle, green done, orange needs you
  (`theme.cubicleTints`, `STATUS_COLORS`). Decor stays muted and out of those hues. Light and dark
  themes live in `THEMES` in `sprites.js`.
- The one exception is the interaction accent `#d97757` (muted terracotta, distinct from the
  status orange `#f97316`): it marks what you are doing right now — splitters on hover and drag,
  the active shell tab, the focused agent's name tag, the drop bar while dragging a space or tab.
- Three corner radii: small ones on furniture, `AREA_RADIUS` for everything on the floor,
  `floatRadius()` for everything floating (pill when one line high). One `floatShadow()` for
  floating things; floor items cast none. Two font weights: 400 for text, 600 for names and titles.
- Furniture nobody uses (empty desks, empty pods, free waiting chairs) is drawn at `UNUSED_ALPHA`.

`src/shared/i18n.js` holds all German and English strings for both processes.
