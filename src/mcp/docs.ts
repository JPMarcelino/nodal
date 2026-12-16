/** Text an agent reads: the MCP `instructions`, and the docs resources. Kept short on purpose (tokens). */

export const INSTRUCTIONS = `Nodal MCP: a circuit drawing tool (Nodal's real model: symbols, routing, nets, ERC, exports) plus a live browser viewer where a human reviews, sketches and pins notes.

Coordinates: world px, x right, y DOWN, grid 10. A part's "at" is its centre. 2-pin passives are ~60-80 px long; leave 40-80 px between parts. rot 0/90/180/270 clockwise.
Pins: "R1.2" or "U1.TRIG" = part ref + "." + pin id or name.

Prioritize the requested picture. Only check electrical correctness if asked. Use circuit_build op schematic for aligned branches, flow for flowcharts. For custom layouts:
1. symbols_search to find symbol ids + pin names (resistor, capacitor, led, npn, nmos, opamp, ne555, gnd, vcc, net-label...; aliases like cap, op-amp, 555 work).
2. circuit_build with ALL ops in one call: place parts (at / beside / pin_at), then connect / net pins (auto-routed around parts). Tie pins to rails with op rail (gnd / vcc / net-label symbols placed off each pin and wired) instead of long supply wires; net-labels with the same value join nets, also across pages. Later ops may use "$0" (id of op 0), "$0.2" (pin 2 of the part op 0 placed). dry_run:true tries ops without keeping them.
3. Review layout and use circuit_inspect for pin positions. circuit_file supports undo/redo. Only use electrical:true or circuit_check on request.
4. viewer_open (give the URL to the human) and circuit_view to see the drawing (PNG when a viewer tab is open; grid / annotate overlay coordinates, refs, pins, ERC).
5. human_feedback {wait:true, prompt:"..."} to let the human mark up the circuit and press Send/Approve. Annotations come grounded (what a loop encircles, what a line/arrow joins or points at, which pin/net a note sits on). Adapt, then human_clear the resolved ones.
If any result contains _human_feedback, the human added something: call human_feedback before continuing.`;

export const OPS_DOC = `ops for circuit_build (each {op, ...}; all run as one undoable step, any error rolls back all):
visibility {refs?:boolean, values?:boolean} document-wide. Both on in new drawings. Only supplied refs and values appear. Omit ref to get an invisible wiring handle.
schematic {nodes:{a:[0,0],b:[1,0],c:[1,1]}, branches:[["a","b","R1","1k"],["b","c","C1","10n"]], grounds:["c"], labels:{b:"OUT"}, step?:160, at?, showRefs?} aligned grid [col,row]. Branch [from,to] wire or [from,to,ref,value,symbol?] two-pin part (infer R,C,L,D,V,LED). Returns $0.parts.R1 and $0.nodes.b.
place {symbol, ref?, value?, showRef?, showValue?, at:[x,y] | beside:{of:"R1", side:right|left|above|below, gap?:40} | pin_at:{pin:"1", at:[x,y]}, rot?, flip?:true|x|y, props?, snap?=true}
connect {from, to, via?:[[x,y]...], angle?: ortho|45|any, route?=true, label?}  ends: "R1.2" | [x,y] (snaps to pin/wire/junction there) | {wire:id, at:[x,y]} | {junction:id}
net {pins:["R1.2","C1.1","U1.IN"], label?}  joins pins with the shortest wire tree
rail {pins:["V1.-","C1.2"], symbol?:gnd|vcc|vee|net-label, value?:"+5V", gap?:30}  a rail symbol off each pin, wired
wire {points:[[x,y],...], label?}  explicit path
junction {at:[x,y]}   label {wire:id | pin:"R1.2", text}
move {ids, by:[dx,dy] | to:[x,y], detach?}   rotate {ids, deg:90|-90|180}   flip {ids, axis:x|y}
align {ids, mode:left|hcenter|right|top|vcenter|bottom}   distribute {ids, axis:x|y}
update {ids, set:{value, ref, at, rot, flip, props, ...}, unset?}   swap {id, symbol}   delete {ids}
duplicate {ids, by?:[dx,dy]}  copies with their wires, fresh refs   group {ids, name?}   ungroup {id: group id | ids}
flow {nodes:["Start",{id:"q",text:"Ready?",kind:"diamond"}], edges:[["Start","q"],["q","Start","Retry"]], direction?:TB|LR|BT|RL, at?} auto-layout editable nodes (rect|ellipse|diamond) + attached arrows. Use "$0.nodes.q" later.
shape {kind:rect|zone|ellipse|polygon|line|arrow|text|ink|callout|frame, at:[x,y], size:[w,h], text?, points?, from?, to?, fill?, fillOpacity?, stroke?, dash?, align?, valign?, fontSize?, bold?} from/to accept item ids for glued arrows. Rect defaults: dashed, start/top. Or use preset:"flow-decision" in place of kind. With from+to, points are bends.
note {text, target:"R1" | at:[x,y]}  numbered callout
reroute {ids?}  (all wires of the page by default)   unsolder {junction | pin:"R1.2"}
symbol {name, w, h, draw, ports, prefix?, id?}  (see symbol_define)   annotate {}  renumber refs
ids accept item ids or part refs.`;

export const DSL_DOC = `Nodal symbol DSL (symbol_define / op "symbol"). One command per line (or ';'). Symbol-local px, origin top-left, y down. Keep w, h and pins on the 10 px grid; put pins on the outline edges.
W w            stroke width (default 2)
SC colour|-    line colour (- = theme ink)      FC colour|-   fill colour
DA 1|0         dashed outlines on/off
L x1 y1 x2 y2 ...   polyline            D ...  dashed polyline
G x1 y1 ...    closed polygon (GF filled, GB background-filled)
R x y w h [rx] rectangle (RF, RB)       C cx cy r  circle (CF, CB)
E cx cy rx ry  ellipse (EF, EB)         A cx cy r a1 a2  arc, degrees clockwise from +x
P <svg path>   raw path (PF, PB)        T x y size s|m|e text   text anchored start/middle/end
# comment
ports: "name:x,y name2:x,y" (side inferred from the nearest edge; "_" in names shows as space).
Example (2-pin fuse 60x20): draw "L 0 10 15 10; R 15 4 30 12 2; L 45 10 60 10", ports "1:0,10 2:60,10", prefix "F".`;
