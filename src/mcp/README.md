# nodal-mcp — Nodal for AI agents

One file, `nodal-mcp.mjs` (Node ≥ 18, no npm dependencies), that gives an agent Nodal's
whole circuit engine **headless** and gives the human a **live review window** to check,
sketch on and annotate what the agent draws.

- The agent owns the document in memory and edits it with Nodal's own model code
  (`src/model/*`): the ~240-part symbol library and the symbol DSL, orthogonal / 45°
  routing around parts, pin contacts and junctions, nets, the electrical rules check,
  layout checks, SVG (Nodal's real renderer) / SPICE / KiCad / BOM / DXF / `.nodal`
  export, and undo / redo. No browser is involved in any of that.
- The viewer is a ~29 KB vanilla page served on `127.0.0.1` (random key in the URL).
  It streams Nodal's rendering on every change, keeps your pan / zoom, and has only the
  review tools: select / inspect (hover a pin for its net), sketch (red / amber / blue),
  pinned notes, eraser, undo, clear, fit, grid, ERC markers, light / dark — plus a
  feedback bar with the agent's status, *Send to Agent* and *Approve*.

## Install

```bash
mkdir -p ~/.nodal && curl -fsSLo ~/.nodal/nodal-mcp.mjs https://jpmarcelino.github.io/nodal/nodal-mcp.mjs
claude mcp add nodal -- node ~/.nodal/nodal-mcp.mjs              # Claude Code
codex mcp add nodal -- node ~/.nodal/nodal-mcp.mjs               # Codex CLI
```

Any other MCP client (Cursor, Claude Desktop, …):

```json
{ "mcpServers": { "nodal": { "command": "node", "args": ["/home/you/.nodal/nodal-mcp.mjs", "--file", "/home/you/circuits/amp.nodal"] } } }
```

From a checkout: `npm run build:mcp` writes `dist-mcp/nodal-mcp.mjs`; every web build also
publishes it next to the app as `./nodal-mcp.mjs`.

## Command line

```
node nodal-mcp.mjs [--file c.nodal] [--port 47822] [--open] [--no-viewer] [--demo]   MCP on stdio (+ viewer)
node nodal-mcp.mjs viewer [--file c.nodal] [--demo] [--open]                          just the viewer
node nodal-mcp.mjs call circuit_inspect '{}' --file c.nodal                           one tool call
node nodal-mcp.mjs tools | --help | --version
```

`--file` loads the circuit (when it exists) and saves it after every change. The viewer
prefers port 47822 and takes any free port when that is busy; `viewer_open` tells the agent
the URL (with its key) to hand to you.

## Tools

| tool | what it does |
| --- | --- |
| `circuit_inspect` | parts with exact pin coordinates and nets, nets as pin lists, ERC and layout issues, the human's grounded markup |
| `circuit_build` | atomic batch of ops (`place`, `connect`, `net`, `wire`, `junction`, `label`, `move`, `rotate`, `flip`, `align`, `distribute`, `update`, `swap`, `delete`, `shape`, `note`, `reroute`, `unsolder`, `symbol`, `annotate`); `"$0"` / `"$0.2"` refer to earlier ops; any error rolls everything back |
| `circuit_check` | full ERC (with ignore / unignore), netlist and layout diagnostics |
| `circuit_export` | `svg`, `png` (via a viewer tab), `spice`, `kicad`, `bom`, `dxf`, `nodal`; optional `path` |
| `circuit_view` | picture of the page with the human's sketches and notes on top (PNG when a viewer tab is open, else SVG) |
| `circuit_file` | new / open / save / load / undo / redo / history / pages / rename / settings |
| `symbols_search` | library search with sizes and pin offsets; `id` gives one symbol with its DSL |
| `symbol_define` | custom symbol from the symbol DSL |
| `viewer_open` | the review window's URL (optionally opens the browser) |
| `human_feedback` | the human's markup, grounded (what a loop encircles, what a line joins, which pin / net a note is on), selection and messages; `wait:true` blocks until *Send* / *Approve* |
| `human_clear` | removes resolved markup |

Resources: `nodal://circuit/{inspect,svg,nets,erc,file}`, `nodal://human/annotations`,
`nodal://docs/{guide,ops,symbol-dsl}`. Whenever the human adds something the agent has not
read, every tool result carries a short `_human_feedback` hint.

Example — an RC low-pass in one call:

```json
{"ops": [
  {"op": "place", "symbol": "dc-source", "ref": "V1", "value": "5V", "at": [100, 200]},
  {"op": "place", "symbol": "resistor", "ref": "R1", "value": "1k", "at": [220, 120]},
  {"op": "place", "symbol": "capacitor", "ref": "C1", "value": "100n", "at": [340, 200], "rot": 90},
  {"op": "place", "symbol": "gnd", "at": [100, 300]},
  {"op": "place", "symbol": "gnd", "at": [340, 300]},
  {"op": "connect", "from": "V1.+", "to": "R1.1"},
  {"op": "connect", "from": "R1.2", "to": "C1.1", "label": "OUT"},
  {"op": "connect", "from": "V1.-", "to": "$3.1"},
  {"op": "connect", "from": "C1.2", "to": "$4.1"}
]}
```

## Notes

- Text is measured with an estimate in Node, so label boxes can differ by a few pixels
  from the app; LaTeX formulas show their source (MathJax is not bundled).
- KiCad library symbols (fetched by the app) are not available headless; built-in and
  custom DSL symbols are.
- The older `agent-bridge/nodal-agent.mjs` still drives a full open Nodal window; use it
  when you want the agent in the full editor.
