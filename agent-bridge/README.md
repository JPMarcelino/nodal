# Nodal agent bridge

Lets AI agents drive a running Nodal window, web or desktop. Agents connect over **MCP**, **HTTP** or the **command line**. Everything an agent does shows up live on the user's canvas: its own cursor with its name and messages, an outline around what it just changed, and an activity log in the agent panel.

```
agent ──MCP / HTTP / CLI──▶ nodal-agent.mjs (127.0.0.1:47821) ──WebSocket──▶ Nodal (File → AI agent link)
```

There are no dependencies. It needs Node 18 or newer.

> **Two MCP servers, two names.** This bridge is **`nodal-editor`**: it drives the full open editor. The lightweight headless alternative is [`nodal-mcp.mjs`](../src/mcp/README.md), registered as **`nodal`**. They can be installed side by side.

## Quick start

1. In Nodal: **File → AI agent link**. You can also open the app with `?agent` in the address, or `?agent=<port>` for another port. The agent panel appears at the top right and waits for the bridge.

   **No repository needed.** The app serves the bridge as one file, with the method catalog built in: <https://jpmarcelino.github.io/nodal/nodal-agent.mjs>. The panel has a download link and the commands for your system. **Copy setup for your AI agent** copies instructions you can paste to ChatGPT/Codex, Claude or any other agent that can run commands; it then downloads the bridge, starts it and connects by itself. For example, in PowerShell:
   ```powershell
   iwr https://jpmarcelino.github.io/nodal/nodal-agent.mjs -OutFile "$env:USERPROFILE\nodal-agent.mjs"
   node "$env:USERPROFILE\nodal-agent.mjs"
   ```
   Pass call params from a file (`call components.place "@params.json"`) or from stdin (`-`); this avoids shell quoting problems.
2. Hook up your agent:

   **Claude Code** (or any MCP client):
   ```bash
   claude mcp add nodal-editor -- node /path/to/nodal-agent.mjs mcp
   ```
   The MCP server starts the bridge itself, or uses one that is already running. Each method below becomes a tool: `components_place`, `wires_connect`, `doc_screenshot`, and so on. The server's instructions carry the guide (coordinates, item model, wiring tips, the symbol DSL).

   **Anything else:** run the bridge, then call it.
   ```bash
   node agent-bridge/nodal-agent.mjs            # or: npm run agent
   node agent-bridge/nodal-agent.mjs call components.place '{"symbol":"resistor","x":100,"y":100,"value":"10k"}'
   curl -s localhost:47821/rpc -H "authorization: Bearer $(node agent-bridge/nodal-agent.mjs token)" \
        -d '{"method":"doc.summary","params":{}}'
   ```

## Command line

```
node nodal-agent.mjs [serve] [--port=N]        start the bridge (default)
node nodal-agent.mjs mcp                        MCP server on stdio (starts or reuses the bridge)
node nodal-agent.mjs call <method> ['params' | @file.json | -]
node nodal-agent.mjs methods                    list every method
node nodal-agent.mjs schema                     print the MCP tool schemas
node nodal-agent.mjs events                     stream the activity feed
node nodal-agent.mjs token                      print the HTTP token
node nodal-agent.mjs stop                       shut the bridge down cleanly
```

`--port=N` (or `NODAL_AGENT_PORT`) moves the bridge off its default port. `call` accepts inline JSON, a file, or stdin. `mcp` never waits for a browser: it starts the bridge if needed and waits for a Nodal window to link.

## How agent work relates to the user

- **Independent of the user's input.** Calls never use the user's selection, tool, page or viewport. They take explicit ids, references (`R1`, any case), coordinates and pages. Each call, or a whole `batch`, is applied in one go, the same way a live-session collaborator's edit is. It does not interrupt a drag the user is in the middle of, and it lands in neither the user's undo stack nor their selection. The agent has its own undo (`history.undo` / `history.redo`). That undo refuses to run over items the user has changed since, unless you pass `force`.
- **Its own page.** `session.setPage` picks the page the agent works on. The user can keep looking at another page; the panel tells them where the agent is working.
- **Visible.** Every call is written to the activity log; clicking an entry selects what it touched. The agent's cursor moves to each edit. `session.say` shows a message beside it. `session.progress` fills the progress bar. With **Follow** on (the default), the user's view frames the agent's drawing. Follow pauses for a few seconds after the user moves the view.
- **Guard.** Between `session.start` and `session.done`, the user's own edits can be kept off the agent's drawing. The user picks the mode in the panel:
  - **Its work** (default): the user can't change items the agent made or changed.
  - **Everything**: the circuit is read-only for the user.
  - **Off**: no protection.

  Blocked edits explain themselves. The guard lifts when the agent calls `session.done`, or when the user presses **Mark done**. It is never stored, so reloading the app clears it.
- **Questions.** `session.waitForUser {question, choices?}` shows a reply box in the panel and waits for the user's answer. The wait is non-blocking for the bridge: the agent can keep looking, drawing and checking while it waits. If the client cancels the call, the question is withdrawn cleanly.
- **Safe replacement.** `doc.new`, `doc.load` and `versions.restore` first save the open circuit as a version in its history.
- **Read-only respected.** A guest in a view-only live session, or the user's View mode, makes every edit fail with `read_only`.

## Agent Panel & live collaboration

The panel is a draggable HUD — drag its header anywhere on the canvas; double-click the header to reset its position.

- **Live status:** connection, session status, progress bar, goal and the active call, plus the activity log. Click a log entry to show what it touched.
- **Undo / Redo step:** undo or redo the agent's last step without touching your own undo history. If you changed the same items since, Undo explains the conflict and offers **Force undo**; **Keep** leaves your work alone.
- **Jump to agent:** moves your view to the agent's cursor.
- **Send a note to the agent:** the box at the bottom of the log sends feedback immediately without stopping the session; the agent sees it on its event feed.
- **Setup, one click:** copy the setup commands or the whole *Copy setup for your AI agent* prompt, or open the bridge settings to change its URL or stop the bridge process.
- **Guard:** *Protect: Its work / Everything / Off*. A lock badge appears in the header when protecting **Everything** makes the circuit read-only for you.
- **Done:** after `session.done` the guard lifts, the panel reports completion, and the agent's cursor fades out cleanly.

## Methods

`nodal.describe` returns the guide and every method with its parameters. `node nodal-agent.mjs methods` lists them, and `schema` prints the MCP tool schemas. There are **110 methods**, plus the `bridge_status` MCP tool = **111 MCP tools**.

**nodal**: `describe`, `ping`

**session**: `start`, `status`, `say`, `progress`, `done`, `setPage`, `pointAt`, `log`, `waitForUser` (questions with optional `choices`; non-blocking, cancellable)

**app**: `state` (what the user is doing), `prefs`, `setPrefs`, `toast`, `commands`, `runCommand` (any menu or palette command)

**user** (acts on the user's view, on purpose): `select`, `show`, `setPage`, `setFollow`

**doc**: `get`, `summary`, `inspect` (full layout diagnostics: overlapping parts, off-grid items, label collisions, wires through part bodies, optional loose ends and ERC with `includeErc:true`), `new`, `load`, `rename`, `settings`, `setSettings`, `insert`, `save`, `export` (svg / png / dxf / spice / kicad / bom / json), `screenshot` (PNG, which MCP clients receive as an image; `viewport` captures exactly what the user sees, `grid` adds coordinate rulers, `annotate` adds ref/(x,y), and pin badges, `includeErc:true` adds ERC markers, `ids` / `rect` crop the shot), `stats`

**pages**: `list`, `add`, `rename`, `delete`, `duplicate`, `move`

**items**: `list`, `get`, `create` (raw items, full control), `update`, `delete`, `move`, `moveTo`, `rotate` (`90 | -90 | 180 | 270`), `rotateShape`, `flip`, `scale`, `align`, `distribute`, `matchSize`, `restack`, `duplicate`, `moveToPage`, `lock`, `hide`, `style`, `getStyle`, `find`, `template`

**groups**: `list`, `create`, `ungroup`, `rename`

**components**: `schematic` (see the [grid example](../examples/ladder.json), omit the op field), `place`, `placeMany`, `ports`, `setSymbol`, `annotate`. `place` and `placeMany` accept `at: {x, y}` or `beside: {of, side, gap}`, return pins with absolute positions, and suggest close symbol ids for a typo. Methods that take a part id also accept its reference in any case (`ports`, `setSymbol`, …).

**wires**: `connect` (pin to pin, routed around parts; `hFirst` leaves the start horizontally first), `connectMany`, `net` (joins any number of pins with the shortest wire tree), `path` (exact points), `reroute`, `junction`, `unsolder`, `label`, `deletePart`. The `"R1.2"` / `"U1.VCC"` pin shorthand works across `connect`, `connectMany`, `unsolder` and `nets.of`.

**shapes**: `add` (rect, zone, ellipse, polygon, line, arrow, text, image, ink, callout, frame; line / arrow take `bends`, callouts take `anchor`, images take `src`), `presets`, `addPreset`, `connect` (glued connector), `note`, `toPath`

**symbols**: `list`, `categories`, `get`, `create` (symbol DSL), `fromSvg`, `fromItems` (with `ports` and `saveToLibrary`), `delete`, `importLibrary`, `exportLibrary`

**nets**: `list`, `of` · **check**: `run`, `ignore` · **history**: `undo`, `redo`, `steps` · **versions**: `save`, `list`, `restore` · **symbolEditor**: `open`, `close`

**batch** `{calls: [{method, params}], label?, includeHealth?}` runs many calls as one step. `includeHealth: true` appends the rule-check health (`{errors, warnings, issues}`). Strings like `"$0.id"` or `"$1.pins.0.x"` refer to earlier results. If any call fails, the whole batch is rolled back.

MCP also exposes `bridge_status`, which returns immediately with whether a Nodal window is linked (and the bridge's port / app info) without waiting.

The bridge publishes six MCP resources:

| URI | Content |
| --- | --- |
| `nodal://doc/summary` | compact circuit overview (pages, bounds, parts, wires, nets) |
| `nodal://doc/nets` | every electrical net with its connected pins and labels |
| `nodal://doc/check` | current ERC errors and warnings |
| `nodal://doc/inspect` | full spatial inspection with pin coordinates and layout issues |
| `nodal://app/state` | what the user is looking at: page, selection, tool, viewport, theme, read-only state |
| `nodal://session/status` | agent session, guard mode, working page and writable status |

Errors come back as `{"error": {"code", "message"}}`. The method codes are `bad_params`, `not_found`, `unavailable`, `read_only`, `conflict`, `degenerate`, `unknown_method`, `no_app`, `app_gone`, `timeout`, `cancelled`, `bridge_stopped` and `internal`. On `timeout`, a call that hadn't started in Nodal yet is cancelled; one that was already running may still have taken effect, so check before retrying. `cancelled` means the client (MCP `notifications/cancelled` or HTTP `/cancel`) withdrew it.

### Example: an RC low-pass filter

```json
{"method": "batch", "params": {"label": "RC filter", "calls": [
  {"method": "components.place", "params": {"symbol": "dc-source", "x": 100, "y": 200, "value": "5V"}},
  {"method": "components.place", "params": {"symbol": "resistor", "x": 220, "y": 120, "value": "10k"}},
  {"method": "components.place", "params": {"symbol": "capacitor", "x": 340, "y": 200, "rot": 90, "value": "100n"}},
  {"method": "components.place", "params": {"symbol": "gnd", "x": 100, "y": 300}},
  {"method": "components.place", "params": {"symbol": "gnd", "x": 340, "y": 300}},
  {"method": "wires.connect", "params": {"from": "V1.+", "to": "R1.1"}},
  {"method": "wires.connect", "params": {"from": "R1.2", "to": "C1.1", "label": "OUT"}},
  {"method": "wires.connect", "params": {"from": "V1.-", "to": {"comp": "$3.id", "port": "GND"}}},
  {"method": "wires.connect", "params": {"from": "C1.2", "to": {"comp": "$4.id", "port": "GND"}}}
]}}
```

Shorthand pins (`"V1.+"`, `"R1.2"`) keep the batch readable; `$3` / `$4` refer to the ground parts placed earlier.

## HTTP

The server listens on `127.0.0.1` only.

| Route | Token | |
| --- | --- | --- |
| `GET /health` | no | `{ok, bridge, app}`: whether a Nodal window is linked |
| `GET /methods` | no | the catalog (guide and methods) |
| `POST /rpc` `{method, params, cancelKey?}` | yes | `{result}` or `{error}` |
| `POST /cancel` `{cancelKey}` | yes | cancels the `/rpc` call sent with that key |
| `GET /events` | yes | server-sent events: the activity feed (the user marking work done, blocked edits, connects, notes) |
| `POST /shutdown` | yes | cleanly stops the bridge (used by `node nodal-agent.mjs stop`) |

The token is created on first run in `~/.config/nodal-agent/token` (mode 600). Send it as `Authorization: Bearer <token>`. Requests from web pages whose origin isn't allowed are refused, so a website can't drive Nodal through the bridge. The app socket (`/app`) only accepts Nodal itself: a connection with no `Origin` header, or one that isn't allowed, is refused.

## Configuration

| Variable | Default | |
| --- | --- | --- |
| `NODAL_AGENT_PORT` (or `--port`) | `47821` | port for HTTP and the app's socket |
| `NODAL_AGENT_ORIGINS` | | extra origins allowed to connect as the app, comma-separated (e.g. a self-hosted copy) |
| `NODAL_AGENT_HOME` | `~/.config/nodal-agent` | where the token lives |
| `NODAL_AGENT_WAIT_MS` | `15000` | how long a call waits for a Nodal window to link |
| `NODAL_AGENT_CALL_TIMEOUT_MS` | `120000` | how long a normal call waits for Nodal's answer (`session.waitForUser` adds 10 s to its own timeout, capped at ~10 min) |

The app accepts connections from local dev servers, the desktop app and the published web app. In the panel you can point the app at another bridge URL.

The published web app reaches the bridge at `ws://127.0.0.1`. Browsers treat that address as secure, so it works from the HTTPS page. Chrome may first ask the user to allow access to devices on the local network.

## Wire protocol (bridge ↔ app)

The app sends `{type:"hello", role, version, catalogVersion, methods, catalog, doc}` when it connects, so the bridge can adopt the app's exact method catalog. The bridge sends `{type:"call", id, method, params}`, and the app answers `{type:"result", id, result | error}`. The app also sends `{type:"event", entry}` for the activity feed. The bridge sends `{type:"clients", count}` and, when another window takes the link, `{type:"standby"}` (calls still waiting on the old window then fail with `app_gone`). When a call times out the bridge sends `{type:"cancel", id}`, and the app skips it if it hasn't started. The app can send `{type:"shutdown"}` when the user stops the bridge from the panel. Calls are run one at a time, in order, except status reads and `session.waitForUser`, which don't block the queue.

The app side lives in `src/agent/`:

| File | Role |
| --- | --- |
| `catalog.json` | the methods (shared with this bridge) |
| `api.ts` | the handlers |
| `run.ts` | transactions, logging, follow |
| `tx.ts` | diffs and the agent's undo |
| `guard.ts` | the guard |
| `link.ts` | the WebSocket |
| `vision.ts` | screenshots and vision overlays |
| `overlay.ts` | canvas overlays for the agent's cursor, flashes and scan |
| `setup.ts` | bridge download URL, setup commands and the copyable agent prompt |
| `url.ts` | loopback URL validation |
| `state.ts` | the agent store (session, guard, log, panel position) |
| `AgentPanel.tsx`, `AgentPresence.tsx` | the panel and the on-canvas cursor |
| `agent.css` | panel, cursor and overlay styles |
