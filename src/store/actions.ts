import { current } from 'immer';
import { PIN_SYMBOL, makePin, pagePins } from '../model/symbolPage';
import { docBounds, groupChain, itemBounds, makeComponent, makeShape, topGroup } from '../model/doc';
import { pulseAt } from '../canvas/pulses';
import { inkAverageWidth, inkPoints, packInk, recognizeShape, shapePoints } from '../model/ink';
import { calloutAnchor, makeAnchor, nextStep } from '../model/callout';
import { wirePolyline } from '../model/wires';
import { withContents } from '../model/containers';
import { PRESET_SIZE, getPreset, makePresetShape } from '../model/shapePresets';
import { nextPresentationStep } from '../model/presentation';
import { snap, unionRects } from '../model/geometry';
import { sheetRect } from '../model/sheet';
import { QUICK_DIRS, planQuickAdd, quickAddFields, type QuickDir } from '../model/quickAdd';
import { commitWire } from '../model/wireCommit';
import {
  alignItems,
  annotate,
  cleanup,
  deleteItems,
  deleteWirePart,
  distributeItems,
  matchSizes,
  extractFragment,
  flipItems,
  followParts,
  groupItems,
  insertFragment,
  restackItems,
  rotateItems,
  routeWireAround,
  translateItems,
  turnPivot,
  ungroupItems,
  type AlignMode,
  type SizeMode,
  type Fragment,
  type StackMove,
} from '../model/ops';
import { adoptKicadSymbol, getSymbol } from '../model/registry';
import { incrementLabels } from '../model/increment';
import { deletePolyCorner } from '../model/polygon';
import { canConvertToPath, convertToPath, hasHeads, pathNodes, setNodeKind, setPathNodes } from '../model/path';
import { resolveConnector } from '../model/connectors';
import type { CircuitDoc, Item, Point, Rect, ShapeItem, Tool, WireAngle } from '../model/types';
import { PASTE_IMAGE_RE, pasteClipboardContent } from '../io/clipboardPaste';
import { fragmentFromText, writePictureClipboard } from '../io/clipboardCopy';
import { viewCentre } from '../io/importFiles';
import { S, activePage, inGesture, mutate, pushRecent, readOnly, readOnlyNotice, viewModeKey, select, set, setPage, setPrefs, toast, vdoc, imageExportOptions, type View } from './store';
import { addPage, docPages, editPage, movePage, pageIndex, pageItemIds, renamePage } from '../model/pages';
import { deletePage, duplicatePage, moveItemsToPage } from '../model/pageOps';
import { confirmDelete } from '../ui/Ask';
import { X, isExplainTool, setX } from './explain';

const sel = () => new Set(S().selection);
const editable = () => S().selection.filter((id) => vdoc().items[id] && !vdoc().items[id].locked && !vdoc().items[id].hidden);

/* ------------------------------------------------------------------ */
/* Tools & placement                                                   */
/* ------------------------------------------------------------------ */

/* ------------------------------------------------------------------ */
/* View mode                                                           */
/* ------------------------------------------------------------------ */

/** Tools that only look (select, pan, trace a net, laser pointer): the ones View mode keeps. */
export const VIEW_TOOLS: ReadonlySet<Tool> = new Set<Tool>(['select', 'pan', 'trace', 'laser']);

/** Tells the user why an edit did nothing while the circuit is read-only (see store.readOnlyNotice). */
export { readOnlyNotice } from './store';

/**
 * Turns View mode on or off (toggles without an argument). On: back to the
 * Select tool, nothing armed. A session guest stays read-only either way.
 */
export function setViewMode(on = !S().viewMode) {
  if (on === S().viewMode) return;
  if (on) {
    const keep = VIEW_TOOLS.has(S().tool);
    set({ viewMode: true, placing: null, shapePreset: null, contextMenu: null, wirePart: null, altMove: false, ...(keep ? {} : { tool: 'select' as Tool }) });
    const k = viewModeKey.label();
    toast(`View mode: look, select, find and export${k ? ` · ${k} to edit` : ''}`, 'info');
    return;
  }
  set({ viewMode: false });
  if (S().viewOnly) toast('Still view-only: this live session can’t be edited from here', 'info');
  else toast('Editing', 'info');
}

/** Opens or closes the floating stats panel. */
export function toggleStats() {
  set((s) => ({ statsOpen: !s.statsOpen }));
}

export function setTool(tool: Tool) {
  if (readOnly() && !VIEW_TOOLS.has(tool)) return readOnlyNotice();
  set({ tool, altMove: false, placing: null, shapePreset: null, contextMenu: null });
  if (isExplainTool(tool)) setX({ lastTool: tool });
}

/** Explain mode on/off: back to the last explain tool, or back to editing. */
export function toggleExplain() {
  setTool(isExplainTool(S().tool) ? 'select' : X().lastTool);
}

/** Select tool in alt-move mode: only the selection moves, connections to it are left behind. */
export function setAltMove() {
  if (readOnly()) return readOnlyNotice();
  set({ tool: 'select', altMove: true, placing: null, contextMenu: null });
}

export const WIRE_ANGLES: { value: WireAngle; label: string; title: string }[] = [
  { value: 'ortho', label: '90°', title: 'Orthogonal wires (square elbows)' },
  { value: '45', label: '45°', title: '45° wires: straight runs and diagonals that keep bends on the grid' },
  { value: 'any', label: 'Any', title: 'Free-angle wires: straight lines between grid points' },
];

/** Sets (or cycles to the next) angle new wires are drawn at. */
export function setWireAngle(to?: WireAngle) {
  const i = WIRE_ANGLES.findIndex((a) => a.value === S().prefs.wireAngle);
  const next = to ?? WIRE_ANGLES[(i + 1) % WIRE_ANGLES.length].value;
  setPrefs({ wireAngle: next });
  toast(WIRE_ANGLES.find((a) => a.value === next)!.title);
}

export function renameGroup(gid: string, name: string) {
  const v = name.trim();
  if (!v || !vdoc().groups[gid] || vdoc().groups[gid].name === v) return;
  mutate((d) => void (d.groups[gid].name = v));
}

/** Arms a library shape: click for the default size, drag for a box of your own. */
export function armShape(id: string) {
  if (readOnly()) return readOnlyNotice();
  set({ tool: 'rect', altMove: false, placing: null, shapePreset: id, contextMenu: null });
}

/** Adds a library shape centred on `at`, at `size` (default 80×60). Returns its id. */
export function addPresetShape(id: string, at: Point, size: { w: number; h: number } = PRESET_SIZE): string | null {
  const preset = getPreset(id);
  if (!preset) return null;
  const g = vdoc().settings.grid;
  const side = Math.min(size.w, size.h);
  const box = preset.square ? { w: side, h: side } : size;
  let out = '';
  const ok = mutate((d) => {
    const s = makePresetShape(d as CircuitDoc, preset, snap(at.x - box.w / 2, g), snap(at.y - box.h / 2, g), box.w, box.h, S().prefs.theme);
    s.group = S().scope;
    d.items[s.id] = s;
    out = s.id;
  });
  // a refused edit (View mode, a drag running) added nothing to select
  if (!ok || !out || !vdoc().items[out]) return null;
  set({ selection: [out] });
  return out;
}

export function startPlacing(symbol: string) {
  if (readOnly()) return readOnlyNotice();
  // the part joins "Recently used" when it is placed: adding it now would push a new row in
  // above the tile just clicked, moving the tile out from under a double-click
  set({ placing: { symbol, rot: 0, flipX: false, repeat: true }, tool: 'select', contextMenu: null });
}

/**
 * Whether placing goes on after a part is dropped: with the tool lock on,
 * with Shift held, or in the Cadence scheme (which places copies until Esc).
 * Otherwise one part is placed and the pointer returns to Select.
 */
export function keepsPlacing(shift = false): boolean {
  const p = S().prefs;
  return shift || p.toolLock || p.shortcuts === 'cadence';
}

/** Drops the part being placed at (x, y); placement then ends unless keepsPlacing. Returns the new part's id. */
export function placeArmed(x: number, y: number, shift = false): string | null {
  const pl = S().placing;
  if (!pl) return null;
  const id = placeComponent(pl.symbol, x, y, pl.rot, pl.flipX);
  // pins come in sets: the pin tool stays armed until Esc
  if (!keepsPlacing(shift) && pl.symbol !== PIN_SYMBOL) set({ placing: null });
  return id;
}

/** Tool lock on/off: keep the armed part after each click (drawing tools already stay active). */
export function toggleToolLock() {
  const on = !S().prefs.toolLock;
  setPrefs({ toolLock: on });
  toast(on ? 'Tool lock on: placing goes on after each click (Esc returns to Select)' : 'Tool lock off');
}

export function placeComponent(symbol: string, x: number, y: number, rot: 0 | 90 | 180 | 270 = 0, flipX = false) {
  const { scope, userLibrary } = S();
  if (symbol === PIN_SYMBOL && pagePins(vdoc()).some(pin => Math.hypot(pin.x - x, pin.y - y) < 0.5)) {
    toast('A pin is already here');
    return '';
  }
  let id = '';
  const ok = mutate((d) => {
    // copy user symbols into the document so files are self-contained
    if (userLibrary[symbol] && !d.symbols[symbol]) d.symbols[symbol] = userLibrary[symbol];
    // a user-defined "type" also brings its base override along, so its type picker works elsewhere
    const placed = userLibrary[symbol];
    if (placed?.variantOf && userLibrary[placed.variantOf] && !d.symbols[placed.variantOf]) {
      d.symbols[placed.variantOf] = userLibrary[placed.variantOf];
    }
    // a KiCad part brings its drawing and all its units along
    adoptKicadSymbol(d as CircuitDoc, symbol);
    const c = symbol === PIN_SYMBOL ? makePin(d as CircuitDoc, { x, y }) : makeComponent(d as CircuitDoc, symbol, x, y, rot, flipX);
    c.group = scope;
    d.items[c.id] = c;
    id = c.id;
  });
  // a refused edit (View mode, a drag running) placed nothing: '' rather than an id that isn't there
  if (!ok || !id || !vdoc().items[id]) return '';
  set({ selection: [id] });
  if (symbol !== PIN_SYMBOL) pushRecent(symbol);
  const placed = vdoc().items[id];
  const b = placed && itemBounds(vdoc(), placed);
  if (b) pulseAt(b.x + b.w / 2, b.y + b.h / 2, 'place');
  return id;
}

/** Places a symbol at the centre of the visible canvas. */
export function placeAtCenter(symbol: string) {
  const { view, canvasSize, doc } = S();
  const g = doc.settings.grid;
  const x = snap((canvasSize.w / 2 - view.x) / view.zoom, g * 2);
  const y = snap((canvasSize.h / 2 - view.y) / view.zoom, g * 2);
  placeComponent(symbol, x, y);
}

/** The one unlocked part selected (outside any group not entered), for quick add. */
function quickAddSource() {
  const s = S();
  if (readOnly(s) || s.placing || X().presenting !== null || s.selection.length !== 1) return null;
  const doc = vdoc();
  const c = doc.items[s.selection[0]];
  if (c?.type !== 'component' || c.locked || topGroup(doc, c, s.scope)) return null;
  return c;
}

/** Whether quick add applies: exactly one unlocked part is selected and the document can be edited. */
export const canQuickAdd = () => !!quickAddSource();

/**
 * Quick add: places a copy of the selected part one short wire away in a
 * direction, wired pin to pin (turned so a pin faces back), and selects it,
 * so pressing again builds a chain. One undo step for the part and its wire.
 */
export function quickAdd(dir: QuickDir) {
  const src = quickAddSource();
  if (!src) return;
  const doc = vdoc();
  const grid = doc.settings.grid;
  const d = QUICK_DIRS[dir];
  const plan = planQuickAdd(doc, src, d, grid);
  if (typeof plan === 'string') return toast(plan);
  const { scope, wireBrush } = S();
  let id = '';
  mutate((dd) => {
    const c = makeComponent(dd as CircuitDoc, src.symbol, plan.x, plan.y, plan.rot, !!src.flipX);
    Object.assign(c, quickAddFields(src, plan.rot));
    c.group = scope;
    dd.items[c.id] = c;
    id = c.id;
    commitWire(dd as CircuitDoc, { kind: 'port', comp: src.id, ...plan.from }, { kind: 'port', comp: c.id, ...plan.to }, {
      hFirst: d.x !== 0,
      group: scope,
      routeGrid: plan.route ? grid : undefined,
      ...(wireBrush ? { style: { ...wireBrush } } : {}),
    });
  });
  if (id && vdoc().items[id]) set({ selection: [id] });
}

/* ------------------------------------------------------------------ */
/* Edit                                                                */
/* ------------------------------------------------------------------ */

/* ------------------------------ paths ------------------------------ */

const selectedPolygons = () =>
  editable().filter((id) => {
    const it = vdoc().items[id];
    return it.type === 'shape' && it.kind === 'polygon';
  });

/** Convert to path: boxes, ellipses and loose lines / arrows in the selection become editable outlines that look the same. */
export function convertSelectionToPath() {
  const ids = editable().filter((id) => {
    const it = vdoc().items[id];
    return it.type === 'shape' && canConvertToPath(it);
  });
  if (!ids.length) {
    const headed = editable().some((id) => {
      const it = vdoc().items[id];
      return it.type === 'shape' && hasHeads(it);
    });
    toast(headed ? 'Remove the arrowheads first: a path can’t draw them' : 'Select a rectangle, ellipse or unattached line to convert');
    return;
  }
  mutate((d) => {
    for (const id of ids) {
      const s = d.items[id] as ShapeItem;
      convertToPath(s, s.kind === 'line' || s.kind === 'arrow' ? resolveConnector(d as CircuitDoc, s) : undefined);
    }
  });
}

/** Closes or opens the selected outlines (opening drops the stretch from the last node back to the first). */
export function setPathClosed(closed: boolean) {
  const ids = selectedPolygons();
  if (!ids.length) return;
  mutate((d) => {
    for (const id of ids) {
      const s = d.items[id] as ShapeItem;
      const nodes = pathNodes(s);
      if (closed ? !s.open || nodes.length < 3 : s.open) continue;
      setPathNodes(s, nodes, !closed);
    }
  });
}

/** Corner / smooth for the picked node (edit points tool), or every node of the selected outlines. */
export function setPathNodeKind(kind: 'corner' | 'smooth') {
  const ids = selectedPolygons();
  if (!ids.length) return;
  const wp = S().wirePart;
  const picked = wp && wp.kind === 'node' && ids.length === 1 && wp.wire === ids[0] ? wp.index : null;
  mutate((d) => {
    for (const id of ids) {
      const s = d.items[id] as ShapeItem;
      let nodes = pathNodes(s);
      for (let i = 0; i < nodes.length; i++) if (picked === null || picked === i) nodes = setNodeKind(nodes, s.open, i, kind);
      setPathNodes(s, nodes);
    }
  });
}

export function deleteSelection() {
  // a selected wire node/segment deletes just that part
  const wp = S().wirePart;
  // (a locked wire or polygon keeps its parts: nothing below deletes it either)
  if (wp && S().selection.length === 1 && S().selection[0] === wp.wire && vdoc().items[wp.wire] && !vdoc().items[wp.wire].locked) {
    // a polygon corner picked in the edit points tool: remove it (a polygon keeps three); elsewhere Del removes the polygon
    if (vdoc().items[wp.wire].type === 'shape') {
      set({ wirePart: null });
      if (S().tool === 'node') {
        if (wp.kind === 'node') mutate((d) => void deletePolyCorner(d.items[wp.wire] as ShapeItem, wp.index));
        return;
      }
    } else {
      mutate((d) => deleteWirePart(d as CircuitDoc, wp));
      set({ wirePart: null });
      return;
    }
  }
  const ids = editable();
  if (!ids.length) return;
  mutate((d) => deleteItems(d as CircuitDoc, ids), []);
}

let clipboard: Fragment | null = null;
let pasteCount = 0;

export function copySelection() {
  if (!S().selection.length) return;
  clipboard = extractFragment(vdoc(), sel());
  pasteCount = 0;
  // other apps get a picture of the selection; pasting back here restores the items
  const { theme, background } = imageExportOptions();
  const count = S().selection.length;
  void writePictureClipboard(vdoc(), { theme, background, padding: 10, ids: S().selection, scale: 2 }, clipboard).then((ok) =>
    toast(ok ? `Copied ${count} item${count > 1 ? 's' : ''}` : 'The clipboard is not available here — use Export instead', ok ? 'info' : 'error'),
  );
}

export function cutSelection() {
  // cut moves what it can remove: whole items (not just a picked wire part), never locked ones
  const ids = editable();
  if (!ids.length) return toast('Locked items can’t be cut — copy them instead');
  set({ selection: ids, wirePart: null });
  copySelection();
  deleteSelection();
}

export async function paste(at?: { x: number; y: number }) {
  // nothing pasted could land, so don't ask for clipboard permission either
  if (readOnly()) return readOnlyNotice();
  let text: string | null = null;
  try {
    text = (await navigator.clipboard?.readText()) ?? null;
  } catch {
    /* clipboard permission denied: fall back below */
  }
  // A Nodal fragment in the text always wins, so skip the permission-gated
  // read() when one is already present.
  let imageBlob: Blob | null = null;
  let svgText: string | null = null;
  if (!fragmentFromText(text)) {
    const cb = navigator.clipboard as unknown as { read?: () => Promise<ClipboardItem[]> } | undefined;
    if (typeof cb?.read === 'function') {
      try {
        for (const item of await cb.read()) {
          const types: readonly string[] = item.types ?? [];
          if (!imageBlob) {
            const raster = types.find((t) => PASTE_IMAGE_RE.test(t));
            if (raster) {
              try {
                imageBlob = await item.getType(raster);
              } catch {
                /* unreadable item: try the rest */
              }
            }
          }
          if (!svgText && types.includes('image/svg+xml')) {
            try {
              svgText = await (await item.getType('image/svg+xml')).text();
            } catch {
              /* unreadable item: try the rest */
            }
          }
          if (imageBlob && svgText) break;
        }
      } catch {
        /* denied or unsupported (Tauri/WebKitGTK/Firefox): fall back below */
      }
    }
  }
  if ((await pasteClipboardContent({ text, imageBlob, svgText }, at)) !== 'none') return;
  const frag = clipboard;
  if (!frag || !frag.items.length) return;
  pasteFragment(frag, at);
}

/** Where Ctrl+V pastes: under the mouse when it is over the canvas, else the middle of the view. */
export const pastePoint = () => (S().pointerOnCanvas ? S().cursor : viewCentre());

export function pasteFragment(frag: Fragment, at?: { x: number; y: number }) {
  const g = vdoc().settings.grid;
  let dx: number, dy: number;
  // the fragment's own symbols, so parts from another circuit measure (and their wires resolve) as they will look
  const tmp = { ...vdoc(), symbols: { ...frag.symbols, ...vdoc().symbols }, items: Object.fromEntries(frag.items.map((i) => [i.id, i])) } as CircuitDoc;
  const b = docBounds(tmp);
  if (at && b) {
    dx = snap(at.x - (b.x + b.w / 2), g);
    dy = snap(at.y - (b.y + b.h / 2), g);
  } else {
    pasteCount++;
    dx = dy = g * 2 * pasteCount;
  }
  let ids: string[] = [];
  if (
    !mutate(
      (d) => {
        ids = placeFragment(d as CircuitDoc, frag, dx, dy);
      },
      undefined,
      // a paste stepped off the original must not wire itself into it; one dropped at the pointer is placed on purpose
      { settle: !!at },
    )
  )
    return;
  // settling can fold away pieces (a junction merged into another): select only what is there
  set({ selection: ids.filter((id) => vdoc().items[id]) });
}

/** Inserts a fragment and tidies its junctions (ones that came without all their wires); returns the ids still there. */
function placeFragment(d: CircuitDoc, frag: Fragment, dx: number, dy: number): string[] {
  const ids = insertFragment(d, frag, dx, dy, S().scope);
  cleanup(d);
  return ids.filter((id) => d.items[id]);
}

export function duplicateSelection() {
  if (!S().selection.length) return;
  const frag = extractFragment(vdoc(), sel());
  const g = vdoc().settings.grid * 2;
  let ids: string[] = [];
  // the copy lands next to the original: it must not connect to it
  if (
    !mutate(
      (d) => {
        ids = placeFragment(d as CircuitDoc, frag, g, g);
      },
      undefined,
      { settle: false },
    )
  )
    return;
  set({ selection: ids });
}

/** Duplicates the selection one row down, bumping trailing numbers (D0 → D1); one undo step. */
export function duplicateIncrementSelection() {
  if (!S().selection.length) return;
  const frag = extractFragment(vdoc(), sel());
  const g = vdoc().settings.grid * 2;
  let ids: string[] = [];
  let bumped = false;
  if (
    !mutate(
      (d) => {
        ids = placeFragment(d as CircuitDoc, frag, 0, g);
        bumped = incrementLabels(d, ids);
      },
      undefined,
      { settle: false },
    )
  )
    return;
  set({ selection: ids });
  if (!bumped) toast('No numbered labels to increment — duplicated as is');
}

/** Stages an exact copy of the selection on top of the original (no undo step) and selects it; for placing with the pointer. */
export function copyInPlace(): string[] {
  if (!S().selection.length || readOnly()) return [];
  // a container is copied with what sits inside it, like a move carries it
  const frag = extractFragment(vdoc(), withContents(vdoc(), sel()));
  let ids: string[] = [];
  const next = editPage(S().doc, S().page, (d) => {
    ids = placeFragment(d as CircuitDoc, frag, 0, 0);
  });
  set({ doc: next, selection: ids });
  return ids;
}

export function selectAll() {
  const { scope } = S();
  const doc = vdoc();
  const ids = Object.values(doc.items)
    .filter((i) => !i.hidden && !i.locked && (!scope || groupChain(doc, i.group).includes(scope)))
    .map((i) => i.id);
  select(ids);
}

export function nudge(dx: number, dy: number) {
  const sel = editable();
  if (!sel.length) {
    set((s) => ({ view: { ...s.view, x: s.view.x - dx * 4, y: s.view.y - dy * 4 } }));
    return;
  }
  const base = vdoc();
  const ids = withContents(base, sel);
  mutate((d) => translateItems(base, d as CircuitDoc, ids, dx, dy));
}

/* ------------------------------------------------------------------ */
/* Arrange                                                             */
/* ------------------------------------------------------------------ */

/**
 * The last turn or flip: pressing R / X / Y again on what it left keeps the
 * same pivot, so four turns or two flips always come back to the start.
 */
let lastTurn: { key: string; doc: CircuitDoc; pivot: Point } | null = null;

function turnSelection(ids: Set<string>, apply: (d: CircuitDoc, pivot: Point) => void) {
  const key = [...ids].sort().join(' ');
  const pivot = lastTurn && lastTurn.key === key && lastTurn.doc === S().doc ? lastTurn.pivot : turnPivot(vdoc(), ids);
  if (mutate((d) => apply(d as CircuitDoc, pivot))) lastTurn = { key, doc: S().doc, pivot };
}

export function rotateSelection(deg: 90 | -90) {
  const p = S().placing;
  if (p) {
    set({ placing: { ...p, rot: ((((p.rot + deg) % 360) + 360) % 360) as 0 | 90 | 180 | 270 } });
    return;
  }
  // like a move, a turn carries whatever sits inside a selected container
  const ids = withContents(vdoc(), editable());
  if (ids.size) turnSelection(ids, (d, pivot) => rotateItems(d, ids, deg, pivot));
}

export function flipSelection(axis: 'x' | 'y') {
  const p = S().placing;
  if (p) {
    // the same mirror on screen as flipping a placed part: parts are drawn mirrored first, then turned
    set({ placing: { ...p, flipX: !p.flipX, rot: (((axis === 'x' ? 360 : 540) - p.rot) % 360) as 0 | 90 | 180 | 270 } });
    return;
  }
  const ids = withContents(vdoc(), editable());
  if (ids.size) turnSelection(ids, (d, pivot) => flipItems(d, ids, axis, pivot));
}

export function groupSelection() {
  const ids = S().selection;
  if (ids.length < 2) return toast('Select at least two items to group');
  let gid: string | null = null;
  mutate((d) => {
    gid = groupItems(d as CircuitDoc, ids, S().scope);
  });
  if (gid) toast('Grouped', 'success');
}

export function ungroupSelection() {
  let n = 0;
  mutate((d) => {
    n = ungroupItems(d as CircuitDoc, S().selection, S().scope);
  });
  toast(n ? `Ungrouped ${n} group${n > 1 ? 's' : ''}` : 'Nothing to ungroup');
}

export function enterGroup(itemId: string) {
  const { scope } = S();
  const doc = vdoc();
  const it = doc.items[itemId];
  if (!it) return;
  const g = topGroup(doc, it, scope);
  if (!g) return;
  set({ scope: g });
  select([itemId]);
}

export function exitGroup() {
  const { scope } = S();
  const doc = vdoc();
  if (!scope) return false;
  const parent = doc.groups[scope]?.group;
  set({ scope: parent });
  return true;
}

export function align(mode: AlignMode) {
  const ids = editable();
  if (ids.length < 2) return toast('Select at least two items to align');
  mutate((d) => alignItems(d as CircuitDoc, ids, mode));
}

export function distribute(axis: 'x' | 'y') {
  const ids = editable();
  if (ids.length < 3) return toast('Select at least three items to distribute');
  mutate((d) => distributeItems(d as CircuitDoc, ids, axis));
}

/** Make same width / height / size: the selected shapes take the first one's size. */
export function matchSize(mode: SizeMode) {
  const ids = editable();
  const shapes = ids.filter((id) => vdoc().items[id].type === 'shape');
  if (shapes.length < 2) return toast('Select at least two shapes to match sizes');
  mutate((d) => void matchSizes(d as CircuitDoc, ids, mode));
}

export function reorder(dir: StackMove) {
  const ids = S().selection.filter((id) => vdoc().items[id] && vdoc().items[id].type !== 'junction' && !vdoc().items[id].locked);
  if (!ids.length) return toast('Select something to move it forward or back');
  mutate((d) => void restackItems(d as CircuitDoc, ids, dir));
}

export function toggleLock() {
  const ids = S().selection;
  if (!ids.length) return;
  const lock = !ids.every((id) => vdoc().items[id]?.locked);
  mutate((d) => ids.forEach((id) => d.items[id] && (d.items[id].locked = lock)));
  // a picked wire node/segment can't be edited on a locked wire
  if (lock) set({ wirePart: null });
  toast(lock ? 'Locked' : 'Unlocked');
}

export function toggleHidden(ids: string[]) {
  const targets = ids.filter((id) => vdoc().items[id] && !vdoc().items[id].locked);
  if (!targets.length) return;
  const hide = !targets.every((id) => vdoc().items[id]?.hidden);
  mutate((d) => targets.forEach((id) => d.items[id] && (d.items[id].hidden = hide)));
}

export function rerouteWires() {
  const wires = S().selection.filter((id) => vdoc().items[id]?.type === 'wire');
  const ids = wires.filter((id) => !vdoc().items[id]?.locked);
  if (!ids.length) return toast(wires.length ? 'Locked wires can’t be re-routed' : 'Select wires to re-route');
  // square runs around parts and other wires; with no clean route, a plain elbow as before
  mutate((d) => {
    const pending = new Set(ids);
    for (const id of ids) {
      const w = d.items[id];
      pending.delete(id);
      if (w?.type !== 'wire') continue;
      if (!routeWireAround(d as CircuitDoc, w as Extract<Item, { type: 'wire' }>, pending)) {
        w.pts = [];
        delete w.routing;
      }
    }
  });
}

export function annotateAll() {
  mutate((d) => annotate(d as CircuitDoc), undefined, { allPages: true });
  toast('Reference designators renumbered', 'success');
}

/** Applies a patch to each given item that isn't locked, as one undo step. */
export function updateItems(ids: Iterable<string>, patch: (it: Item) => void, opts?: { allPages?: boolean }) {
  const list = [...ids];
  mutate((d) => {
    const base = current(d) as CircuitDoc;
    for (const id of list) {
      const it = d.items[id];
      if (it && !it.locked) patch(it as Item);
    }
    // parts moved, turned, flipped or resized by a field take their wires along
    followParts(base, d as CircuitDoc, new Set(list));
  }, undefined, opts);
}

/* ------------------------------------------------------------------ */
/* View                                                                */
/* ------------------------------------------------------------------ */

/* ------------------------------------------------------------------ */
/* Camera                                                              */
/* ------------------------------------------------------------------ */

let glideFrame = 0;
/** Where the running zoom step is heading (null for any other glide). */
let stepTarget: View | null = null;
/** The view the running glide set last; anything else setting the view (a pan, a wheel) stops it. */
let glideLast: View | null = null;

const canGlide = () =>
  typeof requestAnimationFrame === 'function' && typeof window !== 'undefined' && !window.matchMedia?.('(prefers-reduced-motion: reduce)').matches && !document.hidden;

/**
 * Moves the camera to `to` over a short ease, zooming about the path between
 * the two views (zoom is eased in log space so it feels even). Jumps straight
 * there where animation isn't possible or wanted; a pan or zoom by the user
 * mid-way takes over.
 */
export function glideView(to: View, ms = 280) {
  if (glideFrame) cancelAnimationFrame(glideFrame);
  glideFrame = 0;
  // only a zoom step's own glide may be built on by the next step
  stepTarget = null;
  // a camera move replaces a wheel zoom still easing in
  wheelGlide = null;
  const from = S().view;
  const { canvasSize } = S();
  const same = Math.abs(from.zoom - to.zoom) < 1e-4 && Math.abs(from.x - to.x) < 0.5 && Math.abs(from.y - to.y) < 0.5;
  if (same || !canGlide()) return set({ view: to });
  // the world point at the middle of the screen, before and after
  const cx = canvasSize.w / 2;
  const cy = canvasSize.h / 2;
  const a = { x: (cx - from.x) / from.zoom, y: (cy - from.y) / from.zoom };
  const b = { x: (cx - to.x) / to.zoom, y: (cy - to.y) / to.zoom };
  const lz0 = Math.log(from.zoom);
  const lz1 = Math.log(to.zoom);
  const t0 = performance.now();
  glideLast = from;
  const step = (now: number) => {
    if (S().view !== glideLast) {
      glideFrame = 0;
      return; // someone else moved the view
    }
    const t = Math.min(1, (now - t0) / ms);
    const e = 1 - Math.pow(1 - t, 3);
    const zoom = Math.exp(lz0 + (lz1 - lz0) * e);
    const wx = a.x + (b.x - a.x) * e;
    const wy = a.y + (b.y - a.y) * e;
    const v = t >= 1 ? to : { zoom, x: cx - wx * zoom, y: cy - wy * zoom };
    glideLast = v;
    set({ view: v });
    glideFrame = t < 1 ? requestAnimationFrame(step) : 0;
  };
  glideFrame = requestAnimationFrame(step);
}

function zoomedView(factor: number, cx?: number, cy?: number): View {
  const { view, canvasSize } = S();
  const px = cx ?? canvasSize.w / 2;
  const py = cy ?? canvasSize.h / 2;
  const zoom = Math.min(8, Math.max(0.1, view.zoom * factor));
  const k = zoom / view.zoom;
  return { zoom, x: px - (px - view.x) * k, y: py - (py - view.y) * k };
}

/** Zooms about a point at once (pinch, trackpad). */
export function zoomBy(factor: number, cx?: number, cy?: number) {
  wheelGlide = null;
  set({ view: zoomedView(factor, cx, cy) });
}

/** A mouse wheel's zoom on its way: the zoom the notches so far add up to, about the latest cursor. */
let wheelGlide: { zoom: number; px: number; py: number; last: View; frame: number; t: number } | null = null;

/**
 * Zooms about a point for a mouse-wheel notch: rather than jumping a whole step
 * per notch, the view chases the zoom the notches add up to, so spinning the
 * wheel reads as one continuous zoom. Anything else moving the view stops it.
 */
export function zoomSmooth(factor: number, px: number, py: number) {
  if (!canGlide()) return zoomBy(factor, px, py);
  if (glideFrame) cancelAnimationFrame(glideFrame);
  glideFrame = 0;
  stepTarget = null;
  const v = S().view;
  const going = wheelGlide && wheelGlide.last === v ? wheelGlide : null;
  const zoom = Math.min(8, Math.max(0.1, (going ? going.zoom : v.zoom) * factor));
  if (going) {
    Object.assign(going, { zoom, px, py });
    return;
  }
  if (wheelGlide?.frame) cancelAnimationFrame(wheelGlide.frame);
  const w = (wheelGlide = { zoom, px, py, last: v, frame: 0, t: performance.now() });
  const step = (now: number) => {
    const cur = S().view;
    if (wheelGlide !== w || cur !== w.last) {
      if (wheelGlide === w) wheelGlide = null;
      return; // a pan, pinch or other camera move took over
    }
    // an exponential chase (about 70ms to cover most of the way), framerate-independent
    const k = 1 - Math.exp(-Math.max(0, now - w.t) / 70);
    w.t = now;
    const l0 = Math.log(cur.zoom);
    const l1 = Math.log(w.zoom);
    const done = Math.abs(l1 - l0) < 0.003;
    const zoom = done ? w.zoom : Math.exp(l0 + (l1 - l0) * k);
    const r = zoom / cur.zoom;
    const next = { zoom, x: w.px - (w.px - cur.x) * r, y: w.py - (w.py - cur.y) * r };
    w.last = next;
    set({ view: next });
    if (done) wheelGlide = null;
    else w.frame = requestAnimationFrame(step);
  };
  w.frame = requestAnimationFrame(step);
}

/** One zoom step from a key or button, eased; repeated presses build on where the glide is heading. */
export function zoomStep(factor: number) {
  const base = glideFrame && stepTarget ? stepTarget : S().view;
  const { canvasSize } = S();
  const zoom = Math.min(8, Math.max(0.1, base.zoom * factor));
  const k = zoom / base.zoom;
  const px = canvasSize.w / 2;
  const py = canvasSize.h / 2;
  const target = { zoom, x: px - (px - base.x) * k, y: py - (py - base.y) * k };
  glideView(target, 180);
  stepTarget = target;
}

export function zoomTo(zoom: number) {
  glideView(zoomedView(zoom / S().view.zoom));
}

/** The view that fits the page (or `ids`) on screen. */
function fitTarget(ids?: string[]): View {
  const { canvasSize } = S();
  const doc = vdoc();
  const whole = !ids || !ids.length;
  const b = whole ? unionRects([docBounds(doc), sheetRect(doc.settings)].filter((r): r is Rect => !!r)) : docBounds(doc, ids);
  if (!b) return { x: canvasSize.w / 2, y: canvasSize.h / 2, zoom: 1 };
  // The symbol bar and tool rail occupy the top of the canvas.
  const top = S().symbolSession ? Math.min(125, canvasSize.h * 0.25) : 0;
  const pad = S().symbolSession ? Math.min(70, canvasSize.w * 0.16, canvasSize.h * 0.12) : 60;
  const zoom = Math.min(3, Math.max(0.1, Math.min((canvasSize.w - pad * 2) / Math.max(b.w, 1), (canvasSize.h - top - pad * 2) / Math.max(b.h, 1))));
  return {
    zoom,
    x: canvasSize.w / 2 - (b.x + b.w / 2) * zoom,
    y: (canvasSize.h + top) / 2 - (b.y + b.h / 2) * zoom,
  };
}

/** Fits the page (or `ids`) on screen at once: for a circuit that was just opened. */
export function fitView(ids?: string[]) {
  set({ view: fitTarget(ids) });
}

/** Fits the page (or `ids`) on screen with an eased camera move: for the zoom-to-fit commands. */
export function glideFit(ids?: string[]) {
  glideView(fitTarget(ids));
}

/** Brings items (or a point) into view at a readable zoom, without zooming in further than needed. */
export function revealItems(ids: string[], at?: Point | null) {
  const { canvasSize, view } = S();
  const doc = vdoc();
  const b = ids.length ? docBounds(doc, ids) : null;
  const box = b ?? (at ? { x: at.x - 40, y: at.y - 40, w: 80, h: 80 } : null);
  if (!box) return;
  const pad = 80;
  const fit = Math.min((canvasSize.w - pad * 2) / Math.max(box.w, 1), (canvasSize.h - pad * 2) / Math.max(box.h, 1));
  const zoom = Math.min(Math.max(view.zoom, 1), Math.max(0.15, fit), 2.5);
  const c = at && b && box.w * zoom > canvasSize.w - pad * 2 ? at : { x: box.x + box.w / 2, y: box.y + box.h / 2 };
  glideView({ zoom, x: canvasSize.w / 2 - c.x * zoom, y: canvasSize.h / 2 - c.y * zoom });
}

export function symbolOfSelection() {
  // a symbol pin (the symbol editor's own marker) is not a symbol to edit
  const c = S().selection.map((id) => vdoc().items[id]).find((i) => i?.type === 'component' && i.symbol !== PIN_SYMBOL);
  return c && c.type === 'component' ? getSymbol(vdoc(), c.symbol) : null;
}

/* ------------------------------------------------------------------ */
/* Presentation frames                                                 */
/* ------------------------------------------------------------------ */

/** What is on screen right now, slightly inset (a click with the frame tool frames this). */
export function visibleFrameRect(): Rect {
  const { view, canvasSize } = S();
  const inset = 0.06;
  const w = canvasSize.w / view.zoom;
  const h = canvasSize.h / view.zoom;
  return { x: -view.x / view.zoom + w * inset, y: -view.y / view.zoom + h * inset, w: w * (1 - 2 * inset), h: h * (1 - 2 * inset) };
}

/** Adds a presentation frame as the last step; returns its id. */
export function addFrame(r: Rect): string {
  let id = '';
  mutate((d) => {
    const s = makeShape(d as CircuitDoc, 'frame', r.x, r.y, r.w, r.h);
    s.group = S().scope;
    s.step = nextPresentationStep(d as CircuitDoc);
    d.items[s.id] = s;
    id = s.id;
  });
  return id;
}

/* ------------------------------------------------------------------ */
/* Pages                                                               */
/* ------------------------------------------------------------------ */

/** Hooks into the page bar (inline renaming lives there). */
export const pageBar: { rename: ((id: string) => void) | null } = { rename: null };

/** Shows a page; one not seen yet this session is zoomed to fit. Ignored mid-drag (setPage blocks it). */
export function showPage(id: string) {
  if (inGesture()) return;
  if (!setPage(id)) setTimeout(() => fitView(), 0);
}

/** Shows the next (+1) or previous (-1) page. */
export function stepPage(by: 1 | -1) {
  const pages = docPages(S().doc);
  const i = pageIndex(S().doc, S().page) + by;
  if (i >= 0 && i < pages.length) showPage(pages[i].id);
}

/** Adds an empty page at the end and shows it. */
export function newPage() {
  let id = '';
  mutate((d) => void (id = addPage(d as CircuitDoc)), undefined, { allPages: true });
  if (id) showPage(id);
}

export function renamePageTo(id: string, name: string) {
  const v = name.trim();
  if (!v || docPages(S().doc).find((p) => p.id === id)?.name === v) return;
  mutate((d) => renamePage(d as CircuitDoc, id, v), undefined, { allPages: true });
}

export function duplicatePageCmd(id = activePage()) {
  let copy = '';
  mutate((d) => void (copy = duplicatePage(d as CircuitDoc, id)), undefined, { allPages: true });
  if (copy) showPage(copy);
}

/** Deletes a page, asking first when something is on it; the last page can't go. */
export async function deletePageCmd(id = activePage()) {
  const doc = S().doc;
  const pages = docPages(doc);
  if (pages.length < 2) return toast('A circuit needs at least one page');
  const page = pages.find((p) => p.id === id);
  if (!page) return;
  const n = pageItemIds(doc, id).length;
  if (n && !(await confirmDelete(`Delete “${page.name}”?`, `Everything on it (${n} item${n === 1 ? '' : 's'}) is deleted too. Undo brings it back.`))) return;
  const i = pages.indexOf(page);
  if (id === activePage()) showPage(pages[i + 1]?.id ?? pages[i - 1].id);
  mutate((d) => void deletePage(d as CircuitDoc, id), undefined, { allPages: true });
}

/** Moves a page along the tab row: by -1 / +1, or to an index with `to`. */
export function movePageBy(id: string, by: number) {
  const i = pageIndex(S().doc, id);
  if (i < 0) return;
  mutate((d) => movePage(d as CircuitDoc, id, i + by), undefined, { allPages: true });
}

export function movePageTo(id: string, to: number) {
  mutate((d) => movePage(d as CircuitDoc, id, to), undefined, { allPages: true });
}

/** Moves the selection to another page (a new one with `page` null); see moveItemsToPage for what happens to wires. */
export function moveSelectionToPage(page: string | null) {
  const ids = S().selection;
  if (!ids.length) return toast('Select something to move first');
  // the selection may hold ids from another page, so count locks in the full doc
  const locked = ids.filter((id) => S().doc.items[id]?.locked);
  let target = page ?? '';
  let moved: string[] = [];
  const ok = mutate(
    (d) => {
      // an all-locked selection moves nothing: don't leave a blank page behind
      if (!target && !ids.some((id) => d.items[id] && !d.items[id].locked)) return;
      if (!target) target = addPage(d as CircuitDoc);
      moved = moveItemsToPage(d as CircuitDoc, ids, target);
    },
    [],
    { allPages: true },
  );
  if (!ok) return;
  const name = docPages(S().doc).find((p) => p.id === target)?.name ?? 'page';
  if (!moved.length) {
    if (locked.length) toast('Locked items stay on their page');
    return;
  }
  toast(`Moved ${moved.length} item${moved.length === 1 ? '' : 's'} to ${name}${locked.length ? ` (${locked.length} locked stayed)` : ''}`, 'success');
}

/* ------------------------------------------------------------------ */
/* Annotations                                                         */
/* ------------------------------------------------------------------ */

/** Hand-drawn strokes in `ids` that could still be cleaned up into a shape. */
export function rawInk(ids: string[]): string[] {
  const d = vdoc();
  return ids.filter((id) => {
    const it = d.items[id];
    return it?.type === 'shape' && it.kind === 'ink' && !it.inkShape && !it.locked;
  });
}

/**
 * Cleans finished ink strokes up into the line, arrow, arc, ellipse, box or
 * polygon each looks like (as holding the pen still does while drawing),
 * keeping their weight.
 */
export function snapInkToShapes(ids = S().selection) {
  if (readOnly()) return readOnlyNotice();
  const raw = rawInk(ids);
  if (!raw.length) return toast('Select hand-drawn ink to snap it into a shape');
  let n = 0;
  mutate((d) => {
    for (const id of raw) {
      const s = d.items[id] as ShapeItem;
      const pts = inkPoints(s);
      const shape = recognizeShape(pts);
      if (!shape) continue;
      const width = s.highlighter ? s.strokeWidth : inkAverageWidth(pts, s.strokeWidth);
      Object.assign(s, packInk(shapePoints(shape)), { strokeWidth: Math.round(width * 100) / 100, inkShape: shape.kind });
      n++;
    }
  });
  toast(n ? `Snapped ${n === 1 ? 'the stroke' : `${n} strokes`} into ${n === 1 ? 'a shape' : 'shapes'}` : 'No clean shape found in that ink', n ? 'success' : 'info');
}

/** Lets the selected callouts' leaders stop following their parts: they stay where they point now. */
export function detachCallouts(ids = S().selection) {
  mutate((d) => {
    for (const id of ids) {
      const s = d.items[id];
      if (s?.type !== 'shape' || s.kind !== 'callout' || !s.anchor?.id || s.locked) continue;
      const at = calloutAnchor(d as CircuitDoc, s);
      if (at) s.anchor = { dx: 0, dy: 0, x: at.x, y: at.y };
    }
  });
}

/**
 * Pins a numbered note to the selected part or wire (the first one), next to
 * it, and opens it for typing — the callout tool's job, without switching tools.
 */
export function addNoteToSelection() {
  if (readOnly()) return readOnlyNotice();
  const d0 = vdoc();
  const target = S().selection.map((id) => d0.items[id]).find((it) => it && (it.type === 'component' || it.type === 'wire'));
  if (!target) return toast('Select a part or wire to add a note to it');
  const box = itemBounds(d0, target);
  if (!box) return;
  // a part: its middle; a wire: the middle of its middle segment, so the leader lands on the wire
  let at = { x: box.x + box.w / 2, y: box.y + box.h / 2 };
  if (target.type === 'wire') {
    const pts = wirePolyline(d0, target);
    const i = Math.max(0, Math.floor((pts.length - 2) / 2));
    if (pts.length >= 2) at = { x: (pts[i].x + pts[i + 1].x) / 2, y: (pts[i].y + pts[i + 1].y) / 2 };
  }
  let id = '';
  const ok = mutate((d) => {
    const s = makeShape(d as CircuitDoc, 'callout', box.x + box.w + 24, box.y - 36, 24, 24);
    s.stroke = X().color;
    s.step = nextStep(d as CircuitDoc);
    s.anchor = makeAnchor(d as CircuitDoc, d.items[target.id] as Item, at);
    s.group = S().scope;
    d.items[s.id] = s;
    id = s.id;
  });
  if (!ok || !id || !vdoc().items[id]) return;
  set({ selection: [id] });
  setX({ editing: id });
}
