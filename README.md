# Nodal — circuit & schematic designer

[![CI](https://github.com/JPMarcelino/nodal/actions/workflows/ci.yml/badge.svg)](https://github.com/JPMarcelino/nodal/actions/workflows/ci.yml)
[![Release](https://img.shields.io/github/v/release/JPMarcelino/nodal)](https://github.com/JPMarcelino/nodal/releases/latest)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue)](LICENSE)

Nodal is a fast, good-looking schematic editor. It's one React + TypeScript codebase that runs as:

- a **desktop app for Windows and Linux** (Tauri: small native installers), and
- a **web app**: <https://jpmarcelino.github.io/nodal/>

![Nodal editor](docs/screenshot.png)

**Download:** [latest release](https://github.com/JPMarcelino/nodal/releases/latest). On Windows use the `-setup.exe`; on Linux use the `.AppImage` (`chmod +x`, then run it), `.deb` or `.rpm`.

**[Pin schedule](docs/Pin-schedule.md)** is built into File → Export. Compare two saves, review changed connections and export a filtered CSV or PDF. It works offline.

<!-- optional-coffee -->
If Nodal helps you, thank you for using it. Sharing it with someone who could use it is always appreciated.
<!-- /optional-coffee -->

## Features

### Built-in symbol library (~240 parts)
- **Passive:** resistors (US and IEC), variable resistors, potentiometers, trimmers, NTC/PTC thermistors, LDRs, varistors, resistor networks, 4-terminal current-sense resistors, capacitors (ceramic, polarized, bipolar, variable), inductors, coupled inductors, ferrite beads, transformers (center-tapped, dual secondary), crystals, resonators, fuses, polyfuses, spark gaps, gas discharge tubes, antennas
- **Semiconductors:** diodes, dual diodes, LEDs, Zener, Schottky, tunnel, TVS, varactor, photodiode, laser diode, DIAC, bridge rectifier, NPN/PNP (plain and circled), Darlington, phototransistor, N/P MOSFETs, depletion MOSFET, N/P JFETs, IGBT, SCR, TRIAC, UJT, optocouplers (transistor and TRIAC output), gate driver, vacuum tubes (triode, pentode)
- **ICs and analog:** op-amps (single and dual), comparator, TL431 shunt reference, voltage reference, LDO with enable, oscillator module, instrumentation amp, 555, linear and adjustable regulators, buck converter, generic 8/14/16-pin ICs, ATmega328P, generic MCU, EEPROM, ADC, DAC, H-bridge, USB-UART
- **Logic:** AND/NAND/OR/NOR/XOR/XNOR (2, 3 and 4 inputs), Schmitt NAND, NOT, buffers, Schmitt triggers, tri-state, D/JK/T flip-flops, SR latch, multiplexers, demux, 3→8 decoder, adders, counter, 74HC595, clock source, tie-high/low
- **Power and sources:** ground (signal, chassis, earth), supply rails, cells and batteries, DC/AC/pulse/current sources, dependent sources (including a 4-terminal VCCS), solar cell, generator, power flag
- **Switches and relays:** SPST, SPDT, DPST, DPDT, push buttons (NO/NC, 4-pin tactile), rotary encoder, reed, limit, rotary, DIP, relay coil, SPDT/DPDT/solid-state relays, breaker, contactor, thermal switch, e-stop
- **Output and sensors:** lamp, neon lamp, photo interrupter, RGB LED, 7-segment, buzzer, speaker, microphone, piezo, DC/AC/stepper motors, servo, solenoid, heater, fan, bell, headphones, thermocouple, Hall, temperature, PIR, ultrasonic, IMU, LCD 16×2, OLED
- **Meters and test:** volt/am/ohm/watt meters, galvanometer, oscilloscope, frequency counter, function generator, test point, probe
- **Connectors and labels:** net labels, global labels, in/out/bidirectional ports, off-page connector, no-connect flag, terminals, terminal blocks, pin headers (1×2 to 1×12, 2×3 to 2×10), D-sub 9, SMA, bus entry, DC jack, 3.5 mm audio jack, USB, USB-C, RJ45, BNC, plug and socket, banana jack, mounting hole, fiducial

You can search the library, mark favourites (★), and see recently used parts. Click a part to place it, or drag it onto the canvas.

### KiCad library (22,900+ parts)
The whole official KiCad symbol library (10.0.8) is built in, in the Library panel under **KiCad library**: generic parts (Device, power) and specific ones from 223 libraries — op-amps, comparators, 74xx/4000 logic, ADCs/DACs, regulators and converters, MCUs, FPGAs, memories, interfaces, RF modules, sensors, displays, relays, connectors, valves and SPICE sources. Search finds them below the built-in parts; browse them by group and library. Nothing is downloaded until you search or open a library, then only the symbols shown.
- Every pin lands on the 10 px grid (KiCad's 50 mil grid maps to one step), however the part is placed or turned.
- Parts with several units (the gates of a 7400, the halves of a dual op-amp, a power unit) are one part with each unit as a **type**.
- A placed part is copied into the circuit, so the file opens anywhere, offline too. Description, datasheet and footprint come along as fields.
- **Import your own KiCad libraries:** drop a `.kicad_sym` file on the canvas (or *File → Import…*) and its parts join *My symbols*.
- The symbols are © the KiCad library contributors, CC-BY-SA 4.0; designs that use them are not affected (see `kicad/LICENSE.md` on the site). The library is rebuilt with `npx vite-node scripts/build-kicad-library.ts`.

### Symbol types (several drawings per part)
Many parts can be drawn more than one way. A symbol with types shows a small **types badge** on its tile; **hover** it for a clean popup preview, and **click** it to open a type picker. N- and P-channel MOSFETs default to the clean **simple-arrow** drawing (**Type A · standard**), with **Type B · source arrow** (3-pin) and **Type C · classic substrate arrow** as alternates; diodes, capacitors and inductors have alternates too. The same preview appears on hover in the command palette, and the type travels with the part.

### Making your own symbols
Open **My symbols → + New** or press **Ctrl+Shift+N**. Choose a template, draw on the canvas or import SVG. The symbol has its own undo history. **Save** returns to the circuit. **Back to circuit** asks before discarding changes.

- **Generate** builds a block, amplifier or source. Type names on each side, or paste two columns with **Paste pin table**. For example, try the rows below. You can paste directly from a spreadsheet with tabs between columns.
- **Bus ranges** preserve order and notation. `D[3:0]` expands to `D[3]`, `D[2]`, `D[1]`, `D[0]`. Angle brackets and padded indices work too. Each pin needs a unique ID. The generator accepts up to 1,024 pins.
- **Revise a generated symbol** by opening Generate again, even after saving. It starts with the last generator inputs. Regenerating replaces manual canvas edits. Undo restores the previous drawing.
- **Add pin** uses **N** in Nodal and **P** in the Cadence preset. Click near a lead end to snap to it. Press **Esc** when finished. Double-click a pin to rename it or edit its coordinates. With more than six pins, search the Pins section and press Enter to locate a match.
- **Recovery** keeps separate local drafts for each symbol and one for a new symbol, subject to available browser storage. Save errors keep the editor open. Symbols created from a selection use the original circuit as their starting point and have no recovery draft.
- **Types** lets you add a drawing to an existing symbol's type picker. Deleting a type after confirmation changes the library immediately.

```csv
Name,Side
DATA<7:0>,left
CLK,left
Q[0:7],right
VDD,top
VSS,bottom
```

Choose **? → Cadence** to use the Virtuoso-style shortcuts. **M** moves with wires attached, **Shift+M** moves without them, **C** copies, **Q** opens properties, **U** undoes and **F** fits the drawing. Right-drag to zoom into an area. A right-click still opens the context menu, rotates a part during placement or changes the wire bend while wiring. **N** adds text, **Alt+L** draws a line and **Alt+E** edits points. On symbol pages **X** checks the symbol and **Shift+X** checks and saves it.

Your symbols are kept in *My symbols*. Every circuit file also stores a copy of the symbols it uses, so files open correctly on other machines.

### Sharing & collaboration
**Live collaboration.** Click **Share** in the top bar, then **Start live session**. A link is copied for you; anyone who opens it watches the circuit live as you edit it:
- **The link is view-only.** Only you, in the browser that started the session, can change the circuit; the relay rejects edits from anyone else. Guests don't keep the circuit: when they leave, their own circuit comes back, and nothing from the session goes into their version history. Guests can choose **Leave and keep a copy** to keep the shared circuit as their own new circuit.
- Everyone's **cursor and name** are shown live, along with what they have selected. Pick your own name and colour in the Share dialog.
- The avatars in the top bar show who is here. **Click someone's avatar to follow their view**; panning or zooming yourself stops following.
- The session is **end-to-end encrypted**. The key is in the part of the link after `#`, which never reaches the server, so only people with the link can read the circuit. The room keeps an encrypted copy, so if you drop out or close the tab the link keeps working and you can pick up editing from the same browser.
- **Leaving ends the session.** When you click **End session** (you're asked to confirm), everyone watching is disconnected, the link stops working and the stored copy is deleted. If you close the tab, an unattended room expires on its next 24-hour cleanup check. A connected room can stay open longer.
- In the desktop app, paste a session link into *Share → Join*.

You can draw, export, share files and join live sessions without an account. The hosted relay can limit **new** rooms to five per shared network in a rolling 24 hours. If that happens, Nodal shows when you can start again. Joining and reconnecting still work. You can also [run your own relay](collab-server) without this limit.

You can also share without a live session. Open **File → Share & collaborate…** to:
- **Share your whole symbol library** as copy-paste text or a `.json` file, and import someone else's (imports *merge*, never overwrite).
- **Add a library by link:** host the saved `.json` anywhere that serves it over https and allows downloads from other sites (a gist's *Raw* link, GitHub Pages…), paste its address under *Copy library link…*, and send the link. Opening `…/nodal/#addLibrary=<url-encoded https URL>` downloads it (up to 5 MB, 15 s), asks *"Add N symbols from host?"* and merges them into My symbols — never replacing a symbol you have or a built-in one. Each symbol is rebuilt from known fields only (plain colours, plain path data), so nothing in the file can run or load anything. The link is cleared from the address bar afterwards, so a reload doesn't ask again.
- **Share any part of a circuit as a reusable template** — select it and send it; the template carries its parts, wiring and custom symbols, and lands correctly on another machine.

### Wiring
- In the **Select** tool, pressing a pin moves its part; **Alt-drag** from a pin draws a wire. Press **W** to draw wires click-to-click or drag, with bends. Wires stay orthogonal; press **Space** to flip the elbow and **Backspace** to remove the last bend.
- **Quick add (chain parts):** with one part selected, **Ctrl+Shift+←/→/↑/↓** places a copy of it (same value, fields and style; next reference designator) a short wire away in that direction, wired from the pin facing that way (turned if needed so a pin faces back, e.g. a resistor chained downward stands up), skipping occupied spots. The copy is selected, so pressing again builds a chain; one undo removes the part and its wire.
- **If it touches, it's connected, unless it hops** (as in Cadence and KiCad). A wire end, a pin or a junction dot connects to whatever it lands on: another wire's end, a bend or the middle of a wire, a pin or a dot. Two wires crossing are the only things that touch without connecting, and they are drawn with a hop. Wires stay separate pieces; touching only puts them on the same net, which the Nets panel, net highlighting, wire names, the ERC and every netlist export all use.
- Ending a wire on another wire creates a **junction** automatically, and so does any touch left by an edit (moving, pasting, importing), so the dot is drawn and the wires follow when a part or junction is dragged. **Alt-drag** on a wire starts a branch from it.
- **Crossings hop:** where wires cross without connecting, a small arc is drawn (you can switch to a gap or a plain crossing).
- **Placing parts onto wires connects them:** a pin set down exactly on a loose wire end takes that end, and a part dropped across a wire is inserted into it (the wire is split at its pins, and the piece that would short the part is removed). A wire dragged across a pin touches it, so it connects there.
- **Unsolder** a junction or pin from its hover menu: wires running straight through become one crossing wire again, and every other branch is pulled back a grid step so it really lets go.
- **Wires never lie on top of each other:** if a wire is drawn, dragged or moved along another one, the shared stretch is merged into a single run with junctions at its ends, so what looks connected is connected.
- Dragging a segment that ends at a junction takes the junction along; the other wires there bend to stay attached.
- Junction dots appear wherever three or more conductors meet. Deleting a branch merges the remaining wire back into one.
- To reshape a selected wire, drag one of its segments. To reconnect it, drag an end handle. To **move it whole, keeping its shape**, drag anywhere else inside its selection box: wires moved on their own let go of the pins they leave, and ends set down exactly on a pin, junction or wire end connect there.
- **Wire style is fully customisable**, both per wire and as the document default: colour, thickness, sharp or rounded corners (with a radius), and solid/dashed/dotted lines. "Use for new wires" turns the current style into a brush, and "Apply style to whole net" restyles a net in one click.
- **Wire tool settings:** with the wire tool in hand and nothing selected, the side panel shows the style the next wires get (start from the circuit's default; *Use the default* goes back to it). Turn on **Match the wire I start from** to have a wire started on another wire, its end or junction, or a pin it is on take that wire's colour, width, corners and line style (off by default).
- Wire labels (net names): **drag a label along its wire, onto any other wire of the same net, and to either side** (above, below, left, right), set its side and position in the inspector, or hide it while it still names the net. **Double-click a wire label to edit it** in place. Wires with the same label are connected. Net-label, port and rail symbols can hide their name too, and their name can be dragged. Ctrl+Alt+D (or Insert) duplicates the selected labels one row down with the next number: D0 → D1.
- Net highlighting (**N**), and a list of the pins on each net
- Unconnected pins are marked, so dangling connections are easy to spot

### Zones, shapes and annotation
- Outline **rectangles** (**B**) and **filled zones** (**Z**) for highlighting areas, each with an optional title (ellipses and polygons can have one too). New zones cycle through a palette of colours, so neighbouring zones stand apart. Shapes, wires and parts share one stacking order (the layers panel): areas start at the back, annotations in front, and **Ctrl+]** / **Ctrl+[** (or the inspector's order buttons) move anything forward or back.
- Ellipses, lines, arrows and free text
- Stroke, fill, opacity, corner radius and dash settings; z-ordering within each layer
- **Tool settings:** with a drawing tool in hand (rectangle, zone, ellipse, polygon, path, line, arrow, text) and nothing selected, the side panel shows that tool's settings: line colour, width and style, corner radius, arrowheads, fill, and the font, size, bold/italic/underline, colour and alignment of its text. The next shapes you draw get them, and they are remembered between sessions. *Reset to defaults* clears them; the *Document* tab is beside the tool's.
- Locking a zone lets clicks pass through it

### Explaining a circuit
The **Explain** button at the end of the tool rail opens a toolbar of annotation tools.
- **Pen** (**D**): freehand ink, pressure-sensitive with a stylus. Hold still at the end of a stroke to snap it to a clean shape (a faint preview shows what it will snap to just before it does): a line, a run of straight lines (an L, a zigzag), an arrow (draw the shaft and flick back a barb or two), an arc, an ellipse (tilted too), a box (level or turned) or a polygon (triangle, diamond, pentagon, hexagon, star…); a loose squiggle stays as drawn. The clean shape keeps the weight you drew with (an even stroke with no tapered ends or seam), and while you keep holding you can move the pen to resize and turn it about its centre; **Shift** makes it a perfect circle, square or regular polygon and turns in 15° steps (the end of a line or arrow snaps to 15° too). One undo turns a snapped shape back into the stroke you drew. Strokes drawn earlier can be snapped later: right-click → *Annotation → Snap ink to shapes*, or the inspector. **Shift** while drawing draws straight lines: pause for a moment to fix a corner and carry on in a new direction, and end back on the first corner to close the shape. **1**–**7** pick a colour, **[** / **]** change the size. Optional vanishing ink fades after a few seconds.
- **Highlighter** (**I**): translucent marker drawn under the circuit.
- **Laser pointer** (**K**): marks stay while you keep pointing and fade out together a moment after you stop, so a circle drawn round something stays whole. Visible to others in a live session.
- **Eraser** (**U**): drag over ink or callouts.
- **Trace net** (**Q**): click a wire or pin to highlight its net, with an animation along the wires starting from the click. Click a part to highlight all its nets. A panel lists the pins on each highlighted net.
- **Numbered callouts** (**C**): click a part, pin or wire to attach a numbered note; drag to place it. The leader follows the part when it moves, and the note sits on the side away from it so the leader never crosses it. With the callout tool, click a note to edit it and drag it to move it; with the select tool, double-click to edit, drag the round handle at the leader's end onto another part, pin or wire to re-point it, and drag the note's outer edge to set the width it wraps at (long notes wrap at 280 px on their own). While typing, **Tab** / **Shift+Tab** save and move to the next or previous note. Without switching tools, right-click a part or wire → *Annotation → Add a note* (or the palette) pins a note to it. Deleting the part a note points at leaves the leader where it was; *Stop following* pins it in place. Notes support `$LaTeX$`.
- **Present** (**F5** / **Shift+P**): full screen, steps through the callouts in order, zooming to each target (a wire's net is traced), with the note as a caption. **→** / **Space** next, **←** back. Pen strokes vanish while presenting.

Ink and callouts are saved with the circuit and exported. Traced nets are temporary; **Esc** clears them.

### Checking the circuit
- **Electrical checks are optional.** Open **Check** (**Ctrl+Alt+R**) to inspect a circuit. Select **Mark on canvas** to show locations or **Errors only** to hide warnings. Switch tabs or choose **Stop checking** to turn checks off. Checks never block saving, drawing or exporting. The symbol editor checks only whether it can save the symbol.
- **Find** (**Ctrl+F**): jump to any part (by reference, value or any field), net, label or text.
- Pins of two parts that touch are connected, just as if a wire joined them.

### Part details and manufacturing
- Every part has **footprint, manufacturer, part number, supplier, supplier part number and datasheet** fields (the datasheet opens from the inspector), plus any **fields of your own**.
- **Do not populate**: the part stays in the drawing (dimmed, tagged DNP) but is left out of the SPICE netlist and listed separately in the BOM.

### Drawing frame and title block
Turn on **Drawing frame** in the document properties for a sheet border with zone markers (1, 2, 3… / A, B, C…) and a title block (company, title, description, author, date, size, revision, sheet number). Sizes A5–A0, US Letter/Legal/Tabloid and ANSI C–E, landscape or portrait. With a frame, exports use the sheet as the page and printing uses its paper size.

### Maths (LaTeX)
Write `$…$` for inline maths or `$$…$$` for display maths in free text, zone/shape titles, wire labels and part values, e.g. `$f_c = \frac{1}{2\pi RC}$` or `$R_{load}$`. Formulas are typeset with MathJax as vector paths, so they look the same in SVG, PNG and PDF exports. Type `\$` for a literal dollar sign. As in pandoc and Obsidian, an inline formula can't start or end with a space and the closing `$` can't be followed by a digit, so prices like "$5 and $10" stay as text. A `$$…$$` formula can span several lines (e.g. an `aligned` block). The common siunitx commands work too: `$\SI{10}{\kilo\ohm}$`, `$\si{\micro\farad}$`, `\ohm`, `\volt`, `\hertz`, `\celsius` and so on. A formula with a mistake shows its source in red; hover it to see the error.

**Equation editor (like Word's).** Press **Alt+=** in a text, title, label, value or note to open a math zone at the caret (Alt+= on the canvas drops a new equation where the pointer is). The equation is built up as you type:
- `\name` then **Space** becomes its symbol or structure: `\Omega` → Ω, `\alpha`, `\pm`, `\to`, `\infty`, `\sqrt`, `\sum`, `\int`, `\hat`, `\matrix`… (names it doesn't know are kept as typed).
- `_` starts a subscript and `^` a superscript; **Space** leaves it. `x_i^2` puts both on x.
- `/` turns what is before it into a numerator (`1/2\pi RC` → a fraction; `(a+b)/c` drops the brackets). Brackets `( [ { |` grow with their contents and close with their closing bracket.
- `sin`, `cos`, `log`, `lim`, `max`… turn upright, and `<=`, `>=`, `!=`, `->`, `+-` become ≤ ≥ ≠ → ±.
- The **Equation** ribbon above the zone has symbol galleries (Basic Math, Greek, Letter-like, Operators, Arrows) and structures (Fraction, Script, Radical, Integral, Large Operator, Bracket, Function, Accent, Limit and Log, Matrix); empty slots show as dotted boxes. Selected maths goes into the structure you pick.
- Arrows, Home/End, Shift+arrows, Backspace, Ctrl+Z/Y, Ctrl+A and copy/paste work inside it; arrowing past either end, **Enter** or **Esc** leaves it. The options menu (▾) switches between inline and display (an equation alone on its line starts as display), or lets you edit the LaTeX directly.
- The equation is saved as ordinary `$…$` LaTeX. To edit one again, put the caret in it and press **Alt+=**. Select some text and press Alt+= to turn it into an equation.

### Colour, fill and size
- The **Style** section of the inspector works on anything selected (one part, or a mix of parts, wires and shapes) and changes them all at once. It covers line colour, fill colour and opacity, line width, solid/dashed/dotted lines, and text/label colour, with one-click swatches or any colour.
- Parts can be coloured individually: line colour, a fill for their bodies, line width, dashes and label colour.
- **Eyedropper:** in browsers that support it (Chrome, Edge, the Windows app) every colour picker has a pipette button that picks a colour from anywhere on the screen. Esc cancels.
- **Copy style** / **Paste style** (Ctrl+Shift+Alt+C / V) carries a look from one item to others.
- **Resize parts:** drag a corner handle of a selected part (in quarter steps; Shift for any size), or set *Size* in the inspector. The drawing, pins and text scale together and keep their aspect ratio, while line widths stay the same so the part still matches the rest of the schematic. Wires stay connected.
- Parts start unnamed and without values. Enter a name or value to show it. *View → Show part names* (Alt+N) and *Show part values* (Alt+U) toggle only the labels you entered. Net labels and supply names remain visible.

### Organising
- **Groups** (**Ctrl+G** / **Ctrl+Shift+G**), including nested groups. Double-click a grouped item to enter the group.
- **Layers** panel: tree of groups and items, with show/hide and lock
- **Nets** panel: every net in the circuit with its pin and wire counts; click a net to select and zoom to it, or click a page badge on a multi-page circuit to open that page with the net selected and highlighted
- Align and distribute, rotate (**R**), flip (**X**/**Y**), nudge with the arrow keys
- Copy/paste between windows (the clipboard holds JSON); **Ctrl+V pastes under the mouse pointer**, **Ctrl+Shift+V** pastes next to the original; duplicate
- Automatic reference designators (R1, C2…), plus a renumber command
- Box select: drag right to select items fully inside, drag left to select anything touched
- **Right-click inside a multi-selection's bounding box** keeps the selection and opens its menu (group, align, copy, delete…)

### Files and export
- Native open/save dialogs on desktop (`.nodal` files), with autosave and restore
- **Combine circuits:** drag a `.nodal` file onto the canvas (or use *File → Import…*) to **add** it to the open circuit at that spot, as one group named after it; a circuit with several pages keeps them — its first drawing lands at that spot and the other pages come along as new pages. Its custom symbols come along and clashing references are renumbered. *File → Open* still opens a circuit on its own; opening a symbol library, template or plain SVG there offers to import it instead of replacing what is open.
- **No accidental data loss:** New or Open with unsaved changes asks whether to save first. Deleting library symbols or named versions asks for confirmation. Closing the page warns when changes exist nowhere else. A restore point is saved whenever you switch away, and *History → Other circuits on this device* reopens any circuit you closed or replaced.
- Export to **PNG** (1–4×, light/dark), **SVG**, **DXF** (layered, for AutoCAD/LibreCAD), **SPICE netlist** (correct transistor pin order, engineering values such as `4k7` converted), **KiCad netlist** (parts, footprints and nets for PCB layout), **bill of materials (CSV)** with footprints, part numbers and DNP, and **JSON**; print or save as PDF. Files are named after the page being exported (or the circuit, when it has one page); a selection adds *(selection)* and an area its top-left corner, e.g. `Power supply (area 120,340).svg`. The theme, background and PNG resolution chosen in the Export dialog are remembered and used by every image export — menu, shortcut, right-click and Copy — while a document page colour (Inspector → Background) wins over the theme. Printing is always light on paper.
- **Re-editable pictures:** exported PNG and SVG images carry the circuit inside (*Include circuit*, on by default). The picture carries only what it shows — the page on screen, or just the selected items or area — so opening, dropping or pasting it can never pile another page's drawing on top. *File → Open* on such an image opens that circuit; dropping, importing or pasting one adds it as a group, like a `.nodal` file. A picture exported before this was scoped still imports the page it shows (matched by the picture's own window, its SVG title or its file name). Images without it import as pictures as before.
- Buses: draw a thick wire as the bus and attach signals with **bus entry** symbols; signals connect by their net labels
- Copy the selection as SVG or as a PNG image to paste into other apps

### Version history
- The **History** tab (clock icon, **Ctrl+Alt+H**) keeps restore points of each circuit on this device. A version is saved automatically every few minutes while you edit and whenever you open another circuit; **Ctrl+Alt+V** saves a named one.
- Click a version to preview it and see what changed since (added, removed and changed items). **Restore** puts it back as an ordinary edit, so Undo returns to where you were, and in a live session everyone gets it. **Save copy** writes it out as a separate file. Double-click a version to name it.
- Named versions are kept forever; automatic ones thin out over time (recent ones, then one per hour, then one per day for a month).

### AI agents
For a [flowchart](src/mcp/README.md#draw-a-flowchart-with-circuit_build), give the standalone server named nodes and labelled edges in a single `flow` operation. It lays out branches and feedback loops, then creates editable shapes and attached arrows.

Two agent workflows, with **different MCP server names**, so you can install both without one overwriting the other.

| | **Standalone headless — `nodal`** | **Live editor bridge — `nodal-editor`** |
| --- | --- | --- |
| What runs | `nodal-mcp.mjs`: one ~510 KB file (Node ≥ 18, no npm packages), no app or browser needed | `nodal-agent.mjs`: a local bridge that drives a Nodal window you have open |
| Best for | Claude Code, Codex, Cursor, Claude Desktop and other MCP clients that just need a circuit built and checked | Watching and steering an agent inside the full editor, with KiCad symbols and every drawing tool |
| Tools | 11 lean tools; `circuit_build` places and wires a whole schematic in one atomic call | 110 methods + `bridge_status` = **111 MCP tools** |
| Seeing it | `circuit_view` with `grid` / `annotate` vision overlays, plus a live browser **review window** | The real canvas, `doc.inspect`, and `doc.screenshot` with `viewport` / `grid` / `annotate` |
| Install | `claude mcp add nodal …` | `claude mcp add nodal-editor …` |

- **Standalone headless (`nodal`) — the best default for Claude Code / Codex / Cursor / Claude Desktop.** One ~510 KB file (Node ≥ 18, no npm packages) runs Nodal's real circuit engine headless — symbol library and DSL, routing around parts, junctions, nets, rule check, SVG/SPICE/KiCad/BOM/DXF export, undo — behind 11 lean tools. `circuit_build` is a single atomic call with `pin_at` and `beside` placement, `rail` tying pins to supplies, `duplicate`, `group`/`ungroup`, `dry_run`, and a health delta `{fixed, introduced}`. `circuit_view` adds `grid` and `annotate` vision overlays (coordinate rulers, pin labels, ref/coord tags and optional ERC circles). It also serves a live browser **review window** on `127.0.0.1`: watch the circuit update, use the interactive **ERC · N** popover and click an issue to zoom to it, hover pins for their net, click a pin or wire to highlight its whole net, see live change pulsing (green added, blue modified), double-click pinned notes to edit and drag their pins, undo/redo your markup (including erased and cleared marks), and download the circuit as `.nodal` or SVG in one click. One line installs it ([details](src/mcp/README.md)):
  ```bash
  mkdir -p ~/.nodal && curl -fsSLo ~/.nodal/nodal-mcp.mjs https://jpmarcelino.github.io/nodal/nodal-mcp.mjs && claude mcp add nodal -- node ~/.nodal/nodal-mcp.mjs
  ```
- **Live editor bridge (`nodal-editor`) — the best choice when you want the agent working inside the full open Nodal editor.** *File → AI agent link* connects it to the app. Through it, Claude Code and other MCP clients — or any program, over HTTP or the command line — can do everything Nodal does: place and wire parts, draw shapes and notes, make symbols, manage pages, run the rule check, read nets, export and take screenshots. There are 110 methods plus the `bridge_status` tool = 111 MCP tools, including KiCad symbols, full live visual canvas editing, `doc.inspect` layout diagnostics, `doc.screenshot` with `viewport` / `grid` / `annotate`, `wires.net`, `"R1.2"` pin shorthand, `beside` placement, and `batch` with `includeHealth` ([details](agent-bridge/README.md)).
  ```bash
  claude mcp add nodal-editor -- node /path/to/nodal/agent-bridge/nodal-agent.mjs mcp
  ```
- **Agent Panel:** drag the HUD anywhere on the canvas (double-click its header to reset it). It shows live status, progress and the active call, with **Undo** / **Redo** step buttons and **Force undo** when the agent and your own changes conflict. **Jump to agent** follows its cursor, the spontaneous *Send a note to the agent* box passes feedback without stopping it, and one-click copy buttons give you the setup commands. A lock badge shows when *Protect: Everything* makes the circuit read-only for you, and the agent's cursor fades out cleanly after `session.done`.
- **No setup beyond Node.js:** the agent panel links to the bridge as a single file (`nodal-agent.mjs`, served by the app itself) and shows the commands to run it. *Copy setup for your AI agent* copies instructions that ChatGPT/Codex, Claude or any agent with a shell can follow to download the bridge, start it and connect.
- **You see what it does:** the agent has its own cursor with its name and messages. Each change is briefly outlined. The agent panel shows its goal, progress and every step as it happens; click a step to select what it touched. With *Follow* on, your view keeps the agent's drawing in frame.
- **It works on its own:** the agent never uses your selection, tool, page or view, and its edits stay off your undo history (it has its own undo). You can keep working, even on another page.
- **Guard:** while the agent is working, *Protect* keeps your own edits off what it made (*Its work*), off the whole circuit (*Everything*), or not at all (*Off*). It lifts when the agent says it is done, or when you press *Mark done*.
- The agent can ask you a question in the panel and wait for your reply. Replacing the open circuit saves it as a version first.

### iPad, tablets and touch
- **Pinch** to zoom and drag with **two fingers** to pan. **Long-press** opens the context menu.
- **Two-finger tap** undoes (or cancels the wire you are drawing), **three-finger tap** redoes.
- With an **Apple Pencil** or other stylus, the pen draws and uses the tools while a finger moves the canvas. *Settings → One finger* sets what a single finger does.
- Larger buttons and touch targets on touch screens.

### Install as an app
The web app can be installed (Chrome/Edge: the install icon in the address bar; iPad/iPhone Safari: **Share → Add to Home Screen**). It then opens in its own window and works offline.

### Interface
- Dark and light themes, compact/normal/large UI sizes, minimap (click or drag it to move the view), focus mode
- **Menus work from the keyboard:** **Esc** closes them, the arrow keys walk the items and the neighbouring menus, and any other shortcut closes the menu and runs. Dialogs keep **Tab** inside them and hand focus back when they close.
- **Large circuits stay responsive:** a thousand parts and wires open, select, drag and undo without stalling.
- **Command palette** (**Ctrl+K**): run any command or place any part by name. Results are ranked (label and word starts first) with the matched letters highlighted; with nothing typed it lists what you used recently, then every command by menu. Parts show a thumbnail, on/off commands show their state, and **Find** (**Ctrl+F**) works the same way.
- **Double-click empty canvas** to search for a part and place it right where you clicked (recently used and common parts are listed before you type).
- **Tooltips** name every button with its shortcut drawn as keys; the tool rail's also say what the tool does. Moving along the rail hands the tooltip from button to button without waiting again.
- **Smooth camera**: zoom to fit, zoom to selection, the zoom keys and every jump from Find, Check, Nets or Layers glide there. The zoom level in the top bar opens a zoom menu (fit, selection, 50–400 %). Wheel and pinch zoom stay immediate; *reduce motion* in your system settings turns the glides off.
- **Customisable keyboard shortcuts** (Settings → Keyboard shortcuts)
- **Tool lock** (padlock at the left of the tool rail, **Shift+Q**): placing a part keeps it armed for the next click instead of returning to Select (the drawing tools — wire, shapes, text — already stay active). **Esc** returns to Select. Remembered between sessions.
- **Hint line**: a quiet line at the bottom of the canvas names the next useful step for the tool and selection in hand, with its keys drawn as keycaps (your own bindings). Turn it off in Settings → *Show hints*.
- **View mode** (**Alt+Shift+R**, or *View → View mode*): the circuit becomes read-only — select, hover, pan, zoom, find, trace and highlight nets, copy and export all still work, but nothing moves, gets deleted, wired, placed, pasted, edited in the inspector or undone. The tool rail keeps only Select and Pan, edit commands hide from the palette and menus, and a **View mode** pill in the top bar (click to edit again) and the hint line say so. It isn't remembered after a reload. Guests of a view-only live session are read-only regardless.
- **Stats** (**Alt+/**, or *View → Stats*): a small floating panel with the selection's item count, bounding box (X, Y, W × H in px, as in the inspector) and a lone part's rotation; and for the page and the whole circuit the number of parts (power symbols, net labels, ports and flags are counted separately), wires and their total length, nets that join something, and pages.
- **Welcome screen** on an empty page: place a part, open or import a file, the command palette, the example circuit or a live session, your most recent circuits on this device (with thumbnails), and a row of common parts that you can place with one click. It goes as soon as anything is placed. A first visit opens the example circuit with a small card that offers a blank one instead.
- **Feedback as you work**: a short ring where a part is set down or a wire snaps onto a pin; dragging a part from the library shows it snapped where it will land; double-click or **F2** jumps to the value field with a glow; a tick replaces the unsaved dot after saving; inside a group a breadcrumb shows where you are and leaves any level in one click.

## Security and privacy

Nodal is built so circuits can stay on your machine.

- **No telemetry.** No analytics, crash reporting, tracking or update checks. Fonts and libraries are bundled, so the app loads nothing from third-party CDNs.
- **Your circuits stay local.** Autosave, version history and your symbol library live in the browser's storage on this device (or in files you save, in the desktop app). Nothing is uploaded unless you start a live session.
- **What does go over the network,** and only when you use it:
  - *KiCad library:* the web app reads the part index and the symbols you open from its own site. The desktop app reads them from `jpmarcelino.github.io` (only which symbols you browse is visible there, never your circuit).
  - *Live sessions:* only when you click **Start live session** or open a session link. The circuit is end-to-end encrypted (AES-GCM with a random 128-bit key per room, kept in the link's `#fragment`, which browsers never send to a server). The relay stores the encrypted drawing and a hash of the host’s edit token. Share links are view-only. Ending the session removes the drawing and leaves a closed-room marker for 24 hours. While a connection stays open, cleanup is deferred.
  - *Hosted limits:* Cloudflare receives the connection address. When limits are enabled, the relay groups starts by public IPv4 address or IPv6 /64. It keeps start times under a network-derived identifier for up to 24 hours after the last accepted start. People on the same office or home network can share a limit. Self-hosted relays have metering off by default.
  - *Add-library links:* a `#addLibrary=` link downloads that one file after you confirm; symbols are rebuilt from plain fields, so nothing in it can run.
  - *AI agent link:* off unless you turn it on, and it only ever connects to a bridge **on this computer** (`ws://127.0.0.1` / `localhost`). The bridge listens on 127.0.0.1 only, needs a token for every call, and refuses requests from other websites.
- **Content-Security-Policy:** the built app runs only its own scripts and can't load plugins. Nothing injected through a file, symbol or link can run code.
- **Imported files are sanitised:** SVGs lose scripts, event handlers and external references; colours are plain values only; PNG/SVG pictures carry only the circuit they show.

### Company builds

Build the web or desktop app with these variables (in the environment or a `.env.production` file) to keep everything in-house:

| Variable | Effect |
| --- | --- |
| `VITE_COLLAB_URL=off` | Turns live sessions off completely: the relay address isn't even in the build, and the Share dialog says so. |
| `VITE_COLLAB_URL=wss://relay.example.com` | Uses your own relay instead (deploy [`collab-server/`](collab-server) to your own Cloudflare account with `npx wrangler deploy`). |
| `VITE_PUBLIC_APP_URL=https://nodal.example.com/` | Where share links made in the desktop app point. |
| `VITE_KICAD_URL=https://nodal.example.com/kicad/` | Where the desktop app reads the KiCad library (host the `kicad-library/` folder there). |

For example: `VITE_COLLAB_URL=off npm run build:web`, then host `dist/` (plus `kicad-library/` as `kicad/`) on an internal server.

## Keyboard shortcuts

Press **?** in the app for the full list. You can rebind any shortcut in Settings.

| Action | Keys | Action | Keys |
| --- | --- | --- | --- |
| Select / Pan tool | `M` / `H` (or hold `Space`) | Wire tool | `W` |
| Rectangle / Zone | `B` / `Z` | Ellipse / Line / Arrow / Text | `O` / `L` / `A` / `T` |
| Rotate / Rotate back | `R` / `Alt+R` | Flip horizontal / vertical | `X` / `Y` |
| Group / Ungroup | `Ctrl+G` / `Ctrl+Shift+G` | Lock | `Ctrl+Shift+L` |
| Copy / Cut / Paste / Duplicate | `Ctrl+C` / `Ctrl+X` / `Ctrl+V` / `Ctrl+D` | Delete | `Del` / `Backspace` |
| Duplicate and increment | `Ctrl+Alt+D` / `Insert` | | |
| Undo / Redo | `Ctrl+Z` / `Ctrl+Shift+Z` or `Ctrl+Y` | Select all | `Ctrl+A` |
| Place resistor / capacitor | `Shift+R` / `Shift+C` | Place ground / supply / net label | `Shift+G` / `Shift+V` / `Shift+L` |
| Place last used part | `P` | Search library | `/` |
| Tool lock (keep placing) | `Shift+Q` | Quick add a wired copy of the part | `Ctrl+Shift+←/→/↑/↓` |
| Zoom in | `=` / `+` / `Ctrl+=` / `Ctrl++` | Zoom out | `-` / `Ctrl+-` |
| Zoom to fit / 100% | `F` (or `Shift+1`) / `Ctrl+0` | Zoom to selection | `Shift+2` |
| Grid / Snap | `G` / `Ctrl+'` | Grid size finer / coarser | `[` / `]` |
| Minimap | `Alt+M` | | |
| Bring to front / send to back | `Ctrl+Shift+]` / `Ctrl+Shift+[` | Bring forward / back | `Ctrl+]` / `Ctrl+[` |
| Align left/right/top/bottom | `Alt+←/→/↑/↓` | Distribute H / V | `Alt+Shift+H` / `Alt+Shift+V` |
| Highlight net | `N` | Re-route wire | `Shift+W` |
| Command palette | `Ctrl+K` | Save / Open / Export | `Ctrl+S` / `Ctrl+O` / `Ctrl+E` |
| Find | `Ctrl+F` | Check circuit | `Ctrl+Alt+R` |
| New symbol | `Ctrl+Shift+N` | Library / Properties panel | `Ctrl+B` / `Ctrl+I` |
| View mode (read-only) | `Alt+Shift+R` | Stats panel | `Alt+/` |

## Development

```bash
npm install
npm run dev        # web app at http://localhost:1420
npm test           # unit tests (geometry, junctions, symbol grid checks)
npm run tauri dev  # desktop app (needs Rust + the Tauri system dependencies)
npm run agent      # the AI agent bridge (see agent-bridge/README.md)
npm run build:mcp  # the standalone agent-first MCP server -> dist-mcp/nodal-mcp.mjs (see src/mcp/README.md)
npm run mcp        # build and run that standalone server
```

```bash
npm run deploy:web # build the web app and publish it to the gh-pages branch (GitHub Pages)
```

Releases: `.github/workflows/release.yml` builds the Windows (NSIS) and Linux (AppImage/deb/rpm) installers for a pushed `v*` tag and attaches them to a GitHub release. While Actions is switched off for this repository, the same installers are built locally in Docker (Linux natively, Windows with `cargo-xwin`, so there is no `.msi`) and uploaded with `gh release`, and the web app is published with `npm run deploy:web`.

### Adding a built-in symbol
Symbols use a small drawing language (see `src/model/symbols/dsl.ts`):

```ts
sym('resistor', 'Resistor', 'Passive', {
  w: 80, h: 20, prefix: 'R', value: '10kΩ',
  draw: 'L 0 10 20 10 23 3 30 17 37 3 43 17 50 3 57 17 60 10 80 10',
  ports: '1:0,10 2:80,10',
});
```

For box-style parts, `chip()` in `src/model/symbols/chip.ts` takes pin-name lists. A test checks that every symbol's pins land on the 10 px grid.
