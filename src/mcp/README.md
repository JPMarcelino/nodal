# nodal-mcp — Nodal for AI agents

One file, `nodal-mcp.mjs` (Node ≥ 18, no npm dependencies), that gives an agent Nodal's
whole circuit engine **headless** and gives the human a **live review window** to check,
sketch on and annotate what the agent draws.

- The agent owns the document in memory and edits it with Nodal's own model code
  (`src/model/*`): the ~240-part symbol library and the symbol DSL, orthogonal / 45°
  routing around parts, pin contacts and junctions, nets, the electrical rules check,
  layout checks, SVG (Nodal's real renderer) / SPICE / KiCad / BOM / DXF / `.nodal`
  export, and undo / redo. No browser is involved in any of that.
- The viewer is a ~48 KB vanilla page served on `127.0.0.1` (random key in the URL).
  It streams Nodal's rendering on every change, keeps your pan / zoom, and has only the
  review tools: select / inspect, sketch (red / amber / blue), pinned notes, eraser,
  undo / redo, clear, fit, grid, ERC markers and light / dark, plus a feedback bar with
  the agent's status, *Send to Agent* and *Approve*.
- **Live review window:** the **ERC · N** badge opens an interactive issues popover —
  click an issue to pan and zoom to it, and hover a marker for its rule-check tip. Click
  a pin or wire to highlight its entire connected net. Changes pulse on arrival (green
  for added, blue for modified). Double-click a pinned note to edit it, drag its pin to
  reposition it, and use full local undo / redo for your own markup — erased and cleared
  marks included. Download the circuit as `.nodal` or this page as SVG in one click
  (`GET /download`). The view auto-fits the first circuit and supports full two-finger
  pinch and pan.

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
node nodal-mcp.mjs [-f c.nodal] [--port 47822] [--open] [--no-viewer] [--demo]   MCP on stdio (+ viewer)
node nodal-mcp.mjs viewer [-f c.nodal] [--demo] [--open]                          just the viewer
node nodal-mcp.mjs call circuit_inspect '{}' -f c.nodal                           one tool call
node nodal-mcp.mjs tools | --help | --version
```

`--file` / `-f` loads the circuit (when it exists) and saves it after every change.
`--port` / `-p` picks the viewer port. The viewer prefers port 47822 and takes any free
port when that is busy; `viewer_open` tells the agent the URL (with its key) to hand to you.

## Tools

| tool | what it does |
| --- | --- |
| `circuit_inspect` | parts with exact pin coordinates and nets, nets as pin lists, layout issues (overlaps, label collisions, off-grid items, wires through parts), optional ERC and loose ends via `electrical:true`, the human's grounded markup; `detail:"full"` adds wires, junctions and shapes |
| `circuit_build` | atomic batch of ops (`schematic`, `visibility`, `flow`, `place`, `connect`, `net`, `wire`, `junction`, `label`, `move`, `rotate`, `flip`, `align`, `distribute`, `update`, `swap`, `delete`, `shape`, `note`, `reroute`, `unsolder`, `symbol`, `annotate`). `place` supports `pin_at` (put a named pin at a point) and `beside` (place next to another part); `rail` ties pins to gnd / vcc / net-label symbols; `duplicate` copies parts with their wires; `group` / `ungroup`; `dry_run` tries the ops without keeping them. Every call returns per-op results, the circuit health and the delta `{fixed, introduced}`; `"$0"` / `"$0.2"` refer to earlier ops; any error rolls everything back |
| `circuit_check` | full ERC (with ignore / unignore keys), netlist and layout diagnostics |
| `circuit_export` | `svg`, `png` (via a viewer tab), `spice`, `kicad`, `bom`, `dxf`, `nodal`; optional `path`. `ids` works across `svg`, `png`, `spice`, `kicad`, `bom` and `dxf`, and `max_size` caps the longest side of a PNG |
| `circuit_view` | picture of the page with the human's sketches and notes on top (PNG when a viewer tab is open, else SVG); `grid` adds world-coordinate rulers, `annotate` adds ref/(x,y) tags and pin labels (ERC circles only with `electrical:true`); `ids` crops, `max_size` caps the PNG |
| `circuit_file` | `new {name?, overwrite?}` / `open` / `save` / `load` / `undo` / `redo` / `history` / `pages` / `page_add` / `page_use` / `page_rename` / `page_delete` / `page_duplicate` / `rename` / `settings`. With `--file` the circuit autosaves after every change; `new` detaches an existing file by default (pass `overwrite:true` to keep writing to it), so a fresh circuit never overwrites your saved one |
| `symbols_search` | library search with sizes and pin offsets. Common EE aliases work (`nmos`, `pmos`, `cap`, `res`, `op-amp`, `555`, `ground`, …), and typos fall back to fuzzy matches; `id` gives one symbol in full with its DSL |
| `symbol_define` | custom symbol from the symbol DSL; `hideLabels` hides its ref / value labels |
| `viewer_open` | the review window's URL (optionally opens the browser) |
| `human_feedback` | the human's markup, grounded: what a loop encircles, where a line starts and ends, what an arrow is `pointing_at`, which parts and wires it crosses, and the pin / net a note sits on; page names when the circuit has several pages. Also their selection and messages. `wait:true` blocks until *Send* / *Approve* (honours `notifications/cancelled`), `image:true` attaches a PNG |
| `human_clear` | removes resolved markup |

Resources: `nodal://circuit/{inspect,svg,nets,erc,file}`, `nodal://human/annotations`,
`nodal://docs/{guide,ops,symbol-dsl}`. Whenever the human adds something the agent has not
read, every tool result carries a short `_human_feedback` hint.

## Draw circuits on a grid

Try the [two-stage filter](../../examples/ladder.json), [amplifier](../../examples/amplifier.json) or [LED flasher](../../examples/astable.json).
From a checkout, use a fresh filename for each example.

```sh
npm run build:mcp
node dist-mcp/nodal-mcp.mjs call circuit_build "$(cat examples/ladder.json)" -f filter.nodal
node dist-mcp/nodal-mcp.mjs call circuit_export '{"format":"svg","path":"filter.svg"}' -f filter.nodal
```

The `schematic` op takes named grid points in `nodes` and a list of `branches`.
Use `[from,to]` for wire and `[from,to,ref,value,symbol?]` for a two-pin part.
The first pin faces the starting point. R, C, L, D, V and LED references infer
the symbol. Use aligned endpoints and a corner node for each bend. The default
`step` is 160 pixels and `at` sets the origin. `grounds` lists nodes with a
ground symbol below them. `labels` maps nodes to free-text captions.
Use `place` and `connect` for multi-pin symbols or custom routing.

Omit `ref` and `value` to draw an unlabelled part. Its generated reference still
works for wiring. Supplying a name or value displays it. Use `showRef:false`
for a named wiring handle without a caption, or
`{"op":"visibility","refs":false,"values":false}` to hide labels across the document.
Electrical checks are optional and off by default, even for electrically invalid
drawings. Request `electrical:true` in build, inspect or `circuit_view` (with
`annotate`), or use `circuit_check` for a full report. The viewer's **ERC** badge
stays `off` until you tick *check* in its popover. Layout diagnostics (overlaps,
off-grid, wires through parts) always run.

## Draw a flowchart with circuit_build

```json
{"ops":[
  {"op":"flow","nodes":[{"id":"Start","kind":"ellipse"},{"id":"q","kind":"diamond","text":"Valid?"},
    "Reserve stock","Confirm order",{"id":"Done","kind":"ellipse"},"Request clarification"],
   "edges":[["Start","q"],["q","Reserve stock","Yes"],["Reserve stock","Confirm order"],
     ["Confirm order","Done"],["q","Request clarification","No"],["Request clarification","q","Revised"]]}
]}
```

Use a string for a rectangle, or supply a unique `id` and optional `text` and `kind`
(`rect`, `ellipse` or `diamond`). Each edge takes two node ids and an optional label.
Set `direction` to `TB` (default), `LR`, `BT` or `RL` and `at` to the layout origin.
The limit per operation is 250 nodes and 500 edges. Dagre calculates the layout once.
The returned `nodes` map and `edges` array contain ordinary shape ids. A later operation
such as `{"op":"move","ids":["$0.nodes.q"],"by":[20,0]}` moves the decision and its
attached arrow ends. Bends remain editable. Review the SVG after large moves or on
dense graphs. Overlap checks compare bounding boxes of non-container rectangles,
ellipses and polygons. They do not measure text collisions or edge crossings.

## Build an RC low-pass in one call

```json
{"ops": [
  {"op": "place", "symbol": "dc-source", "ref": "V1", "value": "5V", "at": [100, 200]},
  {"op": "place", "symbol": "resistor", "ref": "R1", "value": "1k", "beside": {"of": "V1", "side": "right", "gap": 60}},
  {"op": "place", "symbol": "capacitor", "ref": "C1", "value": "100n", "pin_at": {"pin": "1", "at": [340, 200]}, "rot": 90},
  {"op": "rail", "pins": ["V1.-", "C1.2"], "symbol": "gnd", "gap": 30},
  {"op": "connect", "from": "V1.+", "to": "R1.1"},
  {"op": "net", "pins": ["R1.2", "C1.1"], "label": "OUT"}
]}
```

`beside`, `pin_at` and `rail` keep the call short and readable; `net` joins the remaining
pins with the shortest wire tree instead of spelling out each connection.

## Notes

- Text is measured with an estimate in Node, so label boxes can differ by a few pixels
  from the app; LaTeX formulas show their source (MathJax is not bundled).
- KiCad library symbols (fetched by the app) are not available headless; built-in and
  custom DSL symbols are.
- This is the lightweight headless `nodal` server. To drive the full open Nodal editor
  instead, use [the agent bridge (`agent-bridge/nodal-agent.mjs`)](../../agent-bridge/README.md)
  as the `nodal-editor` MCP server (`claude mcp add nodal-editor -- node …/nodal-agent.mjs mcp`).
  The two server names differ on purpose, so `nodal` and `nodal-editor` can coexist.
