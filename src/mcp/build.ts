import { current, type Draft } from 'immer';
import { makeAnchor, nextStep } from '../model/callout';
import { docBounds, itemBounds, makeComponent, makeShape, uid } from '../model/doc';
import { eq, projectOnSegment, snap } from '../model/geometry';
import { getPreset, makePresetShape, SHAPE_PRESETS } from '../model/shapePresets';
import { measureTextShape } from '../model/shapeText';
import { computeNets } from '../model/netlist';
import { packInk } from '../model/ink';
import {
  alignItems,
  annotate,
  deleteItems,
  distributeItems,
  extractFragment,
  flipItems,
  followParts,
  groupItems,
  insertFragment,
  rotateItems,
  routeWireAround,
  solderWires,
  translateDetached,
  translateItems,
  turnPivot,
  ungroupItems,
  unsolderJunction,
  unsolderPort,
  type AlignMode,
} from '../model/ops';
import { docPages as docPagesOf, itemPage, viewDoc } from '../model/pages';
import { getSymbol, instanceSymbol, librarySymbols } from '../model/registry';
import { rectCentre } from '../model/rotation';
import { MISSING_SYMBOL } from '../model/symbols';
import { compileSource, type SymbolSource } from '../model/symbols/dsl';
import type { CircuitDoc, ComponentItem, Item, Point, Rect, ShapeItem, ShapeKind, WireItem, WireStyle } from '../model/types';
import { commitWire, type WireTarget } from '../model/wireCommit';
import { hitWire, portPosition, wirePolyline } from '../model/wires';
import { editDistance, fail, findPort, isPoint, num, parsePinRef, point, r1, resolveId, resolveIds, suggestRefs, type P, type Tx, xy, NodalError } from './engine';
import { drawSchematic } from '../model/schematic';
import { flow } from './flow';
import { partView } from './inspect';

/**
 * circuit_build: a list of operations run as ONE atomic, undoable step. Later
 * operations can use what earlier ones made: "$0" (the result of op #0, e.g.
 * its id), "$0.ref", or pin shorthand "$0.2" (pin 2 of the part op #0 placed).
 * Any error rolls the whole list back.
 */

export const OPS = [
  'place',
  'connect',
  'net',
  'wire',
  'junction',
  'label',
  'move',
  'rotate',
  'flip',
  'align',
  'distribute',
  'update',
  'delete',
  'swap',
  'visibility',
  'schematic',
  'flow',
  'shape',
  'note',
  'reroute',
  'unsolder',
  'symbol',
  'annotate',
  'rail',
  'duplicate',
  'group',
  'ungroup',
] as const;

type Op = (tx: Tx, p: P) => unknown;

const ROTS = [0, 90, 180, 270] as const;
function rotOf(v: unknown): ComponentItem['rot'] {
  if (v === undefined || v === null) return 0;
  const r = ((Math.round(Number(v)) % 360) + 360) % 360;
  return (ROTS as readonly number[]).includes(r) ? (r as ComponentItem['rot']) : fail('bad_params', 'rot must be 0, 90, 180 or 270');
}

/** Words within a small edit distance (typos), for "did you mean". */
function close(a: string, b: string): boolean {
  if (Math.abs(a.length - b.length) > 2 || a.length < 4) return false;
  return editDistance(a, b) <= (a.length > 6 ? 2 : 1);
}

/** A symbol id that exists, or an error naming close matches. */
export function needSymbol(doc: CircuitDoc, id: unknown): string {
  const key = String(id ?? '').trim();
  if (!key) return fail('bad_params', 'symbol is required');
  if (getSymbol(doc, key) !== MISSING_SYMBOL) return key;
  const words = key.toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);
  const near = librarySymbols({ symbols: doc.symbols })
    .map((d) => {
      const hay = `${d.id} ${d.name} ${d.keywords ?? ''}`.toLowerCase();
      const tokens = hay.split(/[^a-z0-9]+/).filter(Boolean);
      // whole words found, plus typo-near words ("resistr" → resistor)
      const score = words.reduce((n, w) => n + (hay.includes(w) ? 2 : tokens.some((t) => close(w, t)) ? 1 : 0), 0);
      return { d, score };
    })
    .filter((x) => x.score)
    .sort((a, b) => b.score - a.score)
    .slice(0, 6)
    .map((x) => x.d.id);
  return fail('not_found', `No symbol "${key}"${near.length ? ` (did you mean: ${near.join(', ')}?)` : ' (symbols_search lists them)'}`);
}

const pinsOf = (doc: CircuitDoc, id: string) => {
  const c = doc.items[id] as ComponentItem;
  return partView(doc, c).pins;
};

/* ------------------------------------------------------------------ */
/* Placement                                                           */
/* ------------------------------------------------------------------ */

/** Where a part's centre must go so that one of its pins lands on `target`. */
function centreForPin(doc: CircuitDoc, symbol: string, rot: ComponentItem['rot'], flip: boolean, pin: unknown, target: Point): Point {
  const probe = makeComponent(doc, symbol, 0, 0, rot, flip);
  const port = findPort(doc, probe, pin);
  const pos = portPosition(doc, probe, port) ?? fail('not_found', `no pin ${pin}`);
  return { x: target.x - pos.pt.x, y: target.y - pos.pt.y };
}

function placeAt(tx: Tx, page: string, p: P, size: { w: number; h: number }, symbol: string, rot: ComponentItem['rot']): Point {
  const view = viewDoc(tx.doc, page);
  if (p.pin_at !== undefined || p.pinAt !== undefined) {
    const pa = (p.pin_at ?? p.pinAt) as P;
    if (!pa || typeof pa !== 'object' || pa.pin === undefined) fail('bad_params', 'pin_at needs {pin: "1", at: [x, y]}');
    return centreForPin(tx.doc, symbol, rot, !!(p.flip ?? p.flipX), pa.pin, point(pa.at, 'pin_at.at'));
  }
  if (p.at !== undefined) return point(p.at, 'at');
  if (p.x !== undefined || p.y !== undefined) return { x: num(p.x ?? 0, 'x'), y: num(p.y ?? 0, 'y') };
  if (p.beside) {
    const b = p.beside as P;
    const of = resolveId(view, b.of ?? b.ref ?? b.id ?? fail('bad_params', 'beside needs of: "R1"'), page);
    const ob = itemBounds(view, view.items[of]) ?? fail('bad_params', 'beside.of has no box');
    const gap = b.gap === undefined ? 40 : num(b.gap, 'beside.gap');
    const side = String(b.side ?? 'right');
    const cx = ob.x + ob.w / 2;
    const cy = ob.y + ob.h / 2;
    switch (side) {
      case 'right':
        return { x: ob.x + ob.w + gap + size.w / 2, y: cy };
      case 'left':
        return { x: ob.x - gap - size.w / 2, y: cy };
      case 'above':
      case 'top':
        return { x: cx, y: ob.y - gap - size.h / 2 };
      case 'below':
      case 'bottom':
        return { x: cx, y: ob.y + ob.h + gap + size.h / 2 };
      default:
        return fail('bad_params', 'beside.side must be right, left, above or below');
    }
  }
  // nothing given: to the right of what is there
  const all = docBounds(view);
  return all ? { x: all.x + all.w + 60 + size.w / 2, y: all.y + size.h / 2 } : { x: 200, y: 200 };
}

const place: Op = (tx, p) => {
  const symbol = needSymbol(tx.doc, p.symbol);
  const page = tx.resolvePage(p.page);
  const def = getSymbol(tx.doc, symbol);
  // The model stores only a horizontal mirror. A vertical mirror also turns 180°.
  const rot = rotOf(rotOf(p.rot) + (p.flip === 'y' ? 180 : 0));
  const size = rot % 180 ? { w: def.h, h: def.w } : { w: def.w, h: def.h };
  let at = placeAt(tx, page, p, size, symbol, rot);
  const grid = tx.doc.settings.grid || 10;
  // pin_at means exactly there; parts whose pins sit off the grid would otherwise miss the spot
  if (p.snap !== false && p.pin_at === undefined && p.pinAt === undefined) at = { x: snap(at.x, grid), y: snap(at.y, grid) };
  if (p.ref !== undefined) {
    const ref = String(p.ref);
    const taken = Object.values(viewDoc(tx.doc, page).items).find((i) => i.type === 'component' && i.ref === ref);
    if (taken) fail('ref_taken', `ref "${ref}" is already used (${taken.id}); pick another or update the existing part`);
  }
  let id = '';
  tx.edit(page, (d) => {
    const c = makeComponent(d as CircuitDoc, symbol, at.x, at.y, rot, !!(p.flip ?? p.flipX));
    if (p.ref !== undefined) c.ref = String(p.ref);
    if (p.value !== undefined) {
      c.value = String(p.value);
      if (c.value) c.showValue = true;
    }
    if (p.showValue !== undefined) c.showValue = !!p.showValue;
    if (p.showRef !== undefined) c.showRef = !!p.showRef;
    if (p.props && typeof p.props === 'object') c.props = { ...c.props, ...Object.fromEntries(Object.entries(p.props as P).map(([k, v]) => [k, String(v)])) };
    for (const k of ['color', 'fill', 'lineWidth', 'scale', 'labelColor'] as const) if (p[k] !== undefined) (c as P)[k] = p[k];
    d.items[c.id] = c;
    id = c.id;
  });
  const c = tx.doc.items[id] as ComponentItem;
  return { id, ref: c.ref, at: [c.x, c.y], pins: pinsOf(viewDoc(tx.doc, page), id) };
};

/* ------------------------------------------------------------------ */
/* Wiring                                                              */
/* ------------------------------------------------------------------ */

function onWire(doc: CircuitDoc, w: WireItem, p: Point): WireTarget {
  const pts = wirePolyline(doc, w);
  let best: { seg: number; pt: Point; d: number } | null = null;
  for (let i = 0; i < pts.length - 1; i++) {
    const h = projectOnSegment(p, pts[i], pts[i + 1]);
    if (!best || h.d < best.d) best = { seg: i, pt: h.pt, d: h.d };
  }
  if (!best) return { kind: 'grid', pt: p };
  if (eq(best.pt, pts[0])) return { kind: 'wireEnd', wire: w.id, end: 'a', pt: pts[0] };
  if (eq(best.pt, pts[pts.length - 1])) return { kind: 'wireEnd', wire: w.id, end: 'b', pt: pts[pts.length - 1] };
  return { kind: 'wire', wire: w.id, seg: best.seg, pt: best.pt };
}

/** What lies at a point: a pin, a junction, a wire, or nothing (a loose end). */
function targetAt(doc: CircuitDoc, p: Point): WireTarget {
  for (const it of Object.values(doc.items)) if (it.type === 'junction' && eq(it, p, 0.5)) return { kind: 'junction', id: it.id, pt: { x: it.x, y: it.y } };
  for (const it of Object.values(doc.items)) {
    if (it.type !== 'component') continue;
    for (const port of instanceSymbol(doc, it).ports) {
      const pos = portPosition(doc, it, port.id);
      if (pos && eq(pos.pt, p, 0.5)) return { kind: 'port', comp: it.id, port: port.id, pt: pos.pt, dir: pos.dir };
    }
  }
  const polys = new Map<string, Point[]>();
  for (const it of Object.values(doc.items)) if (it.type === 'wire' && !it.hidden) polys.set(it.id, wirePolyline(doc, it));
  const hit = hitWire(polys, p, 0.5);
  if (hit) return onWire(doc, doc.items[hit.wire] as WireItem, p);
  return { kind: 'grid', pt: p };
}

function portTarget(doc: CircuitDoc, comp: string, port: string): WireTarget {
  const pos = portPosition(doc, doc.items[comp] as ComponentItem, port) ?? fail('not_found', `no pin ${port}`);
  return { kind: 'port', comp, port, pt: pos.pt, dir: pos.dir };
}

/** A wire end from agent terms: "R1.2", {ref, pin}, [x, y], {junction}, {wire, at}. */
export function wireTarget(doc: CircuitDoc, t: unknown, what: string): WireTarget {
  if (typeof t === 'string') {
    const pin = parsePinRef(doc, t);
    if (pin) return portTarget(doc, pin.comp, pin.port);
    const it = doc.items[t.trim()];
    if (it?.type === 'junction') return { kind: 'junction', id: it.id, pt: { x: it.x, y: it.y } };
    if (/^\s*-?[\d.]+\s*,\s*-?[\d.]+\s*$/.test(t)) return targetAt(doc, point(t, what));
    const refs = Object.values(doc.items).flatMap((i) => (i.type === 'component' ? [i.ref] : []));
    if (t.includes('.')) {
      const head = t.slice(0, t.indexOf('.'));
      const { near } = suggestRefs(doc, head);
      return fail('not_found', `${what}: no part "${head}"${near.length ? ` — did you mean ${near.join(', ')}?` : ''} (parts: ${refs.slice(0, 40).join(', ') || 'none yet'})`);
    }
    return fail('bad_params', `${what}: "${t}" is not a pin like "R1.2" (part ref + "." + pin id or name)`);
  }
  if (isPoint(t)) return targetAt(doc, point(t, what));
  if (!t || typeof t !== 'object') return fail('bad_params', `${what} must be a pin "R1.2", a point [x,y], {junction} or {wire, at}`);
  const o = t as P;
  if (o.junction !== undefined) {
    const j = doc.items[String(o.junction)];
    if (j?.type !== 'junction') fail('not_found', `${what}: no junction "${o.junction}"`);
    return { kind: 'junction', id: j.id, pt: { x: (j as P).x, y: (j as P).y } };
  }
  if (o.wire !== undefined) {
    const w = doc.items[resolveId(doc, o.wire)];
    if (w?.type !== 'wire') fail('not_found', `${what}: "${o.wire}" is not a wire`);
    return onWire(doc, w as WireItem, o.at !== undefined ? point(o.at, `${what}.at`) : wirePolyline(doc, w as WireItem)[0]);
  }
  const key = o.ref ?? o.comp ?? o.part ?? o.id;
  if (key !== undefined) {
    const id = resolveId(doc, key);
    const c = doc.items[id];
    if (c.type !== 'component') fail('bad_params', `${what}: ${key} is not a part`);
    return portTarget(doc, id, findPort(doc, c as ComponentItem, o.pin ?? o.port));
  }
  return fail('bad_params', `${what}: unknown target ${JSON.stringify(t)}`);
}

function wireStyle(v: unknown): Partial<WireStyle> | undefined {
  if (!v || typeof v !== 'object') return undefined;
  const s = v as P;
  const out: Partial<WireStyle> = {};
  if (s.color !== undefined) out.color = String(s.color);
  if (s.width !== undefined) out.width = num(s.width, 'style.width');
  if (s.radius !== undefined) out.radius = num(s.radius, 'style.radius');
  if (s.dash !== undefined) out.dash = s.dash;
  return out;
}

/** The page of the first part / junction / wire a target names. */
function targetPage(tx: Tx, p: P, ...targets: unknown[]): string {
  if (p.page !== undefined) return tx.resolvePage(p.page);
  for (const t of targets) {
    let key: unknown;
    if (typeof t === 'string') {
      const s = t.trim();
      key = tx.doc.items[s] ? s : s.includes('.') ? s.slice(0, s.indexOf('.')) : undefined;
    } else if (t && typeof t === 'object' && !Array.isArray(t)) key = (t as P).ref ?? (t as P).comp ?? (t as P).part ?? (t as P).id ?? (t as P).junction ?? (t as P).wire;
    if (key === undefined) continue;
    try {
      return itemPage(tx.doc, tx.doc.items[resolveId(tx.doc, key)]);
    } catch {
      /* reported when the target is resolved */
    }
  }
  return tx.page;
}

/** A wire end on `page`, explaining a part that is on another page (wires never cross pages). */
function pageTarget(view: CircuitDoc, tx: Tx, page: string, t: unknown, what: string): WireTarget {
  try {
    return wireTarget(view, t, what);
  } catch (e) {
    if (!(e instanceof NodalError) || e.code !== 'not_found') throw e;
    const key = typeof t === 'string' && t.includes('.') ? t.slice(0, t.indexOf('.')).trim() : t && typeof t === 'object' && !Array.isArray(t) ? ((t as P).ref ?? (t as P).comp ?? (t as P).part) : undefined;
    if (typeof key !== 'string') throw e;
    const other = Object.values(tx.doc.items).find((i): i is ComponentItem => i.type === 'component' && i.ref.toLowerCase() === key.toLowerCase() && itemPage(tx.doc, i) !== page);
    if (!other) throw e;
    const pages = new Map(docPagesOf(tx.doc).map((pg) => [pg.id, pg.name]));
    return fail('cross_page', `${what}: ${other.ref} is on page '${pages.get(itemPage(tx.doc, other))}' but this wire is on page '${pages.get(page)}' — wires can't cross pages: put matching net-label symbols (same value) on both pages, e.g. op rail {pins:["${other.ref}.1"], symbol:"net-label", value:"SIG"}`);
  }
}

function connectOne(tx: Tx, p: P, from: unknown, to: unknown): string | null {
  const page = targetPage(tx, p, from, to);
  let id: string | null = null;
  tx.edit(page, (d) => {
    const view = current(d) as CircuitDoc;
    const start = pageTarget(view, tx, page, from, 'from');
    const end = pageTarget(view, tx, page, to, 'to');
    const via = Array.isArray(p.via) ? (p.via as unknown[]).map((v, i) => point(v, `via[${i}]`)) : [];
    const angle = p.angle === '45' || p.angle === 45 || p.angle === 'any' ? (String(p.angle) as '45' | 'any') : 'ortho';
    id = commitWire(d as CircuitDoc, start, end, {
      via,
      hFirst: p.hFirst ?? p.h_first ?? true,
      angle,
      style: wireStyle(p.style),
      routeGrid: p.route === false || via.length ? undefined : (d as CircuitDoc).settings.grid,
    });
    if (id && p.label) (d.items[id] as WireItem).label = String(p.label);
  });
  return id;
}

const connect: Op = (tx, p) => {
  const id = connectOne(tx, p, p.from, p.to);
  if (!id) return fail('degenerate', 'Nothing to draw: both ends are at the same spot');
  const w = tx.doc.items[id] as WireItem | undefined;
  // settling may merge the new wire into others; report what is there
  return w ? { id, pts: wirePolyline(tx.doc, w).map(xy) } : { id, merged: true };
};

/** Joins many pins into one net with the shortest tree of wires (Prim's algorithm on pin positions). */
const net: Op = (tx, p) => {
  const ends = Array.isArray(p.pins) ? (p.pins as unknown[]) : fail('bad_params', 'net needs pins: ["R1.2", "C1.1", …]');
  if (ends.length < 2) fail('bad_params', 'net needs at least 2 pins');
  const view = viewDoc(tx.doc, targetPage(tx, p, ...ends));
  const pos = ends.map((e, i) => wireTarget(view, e, `pins[${i}]`).pt);
  const inTree = [0];
  const rest = new Set(ends.map((_, i) => i).slice(1));
  const wires: string[] = [];
  while (rest.size) {
    let best: [number, number, number] | null = null;
    for (const u of rest) for (const c of inTree) {
      const dd = Math.abs(pos[u].x - pos[c].x) + Math.abs(pos[u].y - pos[c].y);
      if (!best || dd < best[2]) best = [u, c, dd];
    }
    const [u, c] = best!;
    const id = connectOne(tx, { ...p, label: wires.length ? undefined : p.label }, ends[u], ends[c]);
    if (id) wires.push(id);
    rest.delete(u);
    inTree.push(u);
  }
  return { wires };
};

const wire: Op = (tx, p) => {
  const pts = Array.isArray(p.points) ? (p.points as unknown[]).map((q, i) => point(q, `points[${i}]`)) : fail('bad_params', 'wire needs points [[x,y], …]');
  if (pts.length < 2) fail('bad_params', 'wire needs at least 2 points');
  const square = pts.every((q, i) => i === 0 || q.x === pts[i - 1].x || q.y === pts[i - 1].y);
  const id = connectOne(tx, { ...p, via: pts.slice(1, -1).map(xy), angle: square ? 'ortho' : 'any', route: false, hFirst: pts[1].y === pts[0].y }, xy(pts[0]), xy(pts[pts.length - 1]));
  if (!id) fail('degenerate', 'Nothing to draw');
  return { id };
};

const junction: Op = (tx, p) => {
  const at = point(p.at ?? p, 'at');
  const page = tx.resolvePage(p.page);
  let jid: string | null = null;
  tx.edit(page, (d) => {
    const view = current(d) as CircuitDoc;
    const wires: string[] = [];
    for (const it of Object.values(view.items)) {
      if (it.type !== 'wire') continue;
      const pts = wirePolyline(view, it);
      if (pts.some((q, i) => i > 0 && projectOnSegment(at, pts[i - 1], q).d < 0.5)) wires.push(it.id);
    }
    if (wires.length) jid = solderWires(d as CircuitDoc, wires, at);
    else {
      jid = uid('j');
      d.items[jid] = { id: jid, type: 'junction', x: at.x, y: at.y };
    }
  });
  return { id: jid };
};

const label: Op = (tx, p) => {
  const text = String(p.text ?? p.label ?? '');
  let wid: string;
  if (p.wire !== undefined) wid = resolveId(tx.doc, p.wire);
  else if (p.pin !== undefined) {
    const pin = parsePinRef(tx.doc, String(p.pin)) ?? fail('bad_params', `pin "${p.pin}" is not like "R1.2"`);
    const w = Object.values(tx.doc.items).find((i): i is WireItem => i.type === 'wire' && [i.a, i.b].some((e) => e.kind === 'port' && e.comp === pin.comp && e.port === pin.port));
    // reached through a junction or a touch: label a wire of the pin's net, on the pin's page
    const net = w ? null : computeNets(tx.doc).find((n) => n.pins.some((q) => q.comp === pin.comp && q.port === pin.port));
    const pg = itemPage(tx.doc, tx.doc.items[pin.comp]);
    const viaNet = net?.wires.find((id) => tx.doc.items[id] && itemPage(tx.doc, tx.doc.items[id]) === pg);
    wid = w?.id ?? viaNet ?? fail('not_found', `no wire on ${p.pin}'s net to label (wire it first, or use op rail {pins:["${p.pin}"], symbol:"net-label", value:"${String(p.text ?? p.label ?? 'NAME')}"})`);
  } else return fail('bad_params', 'label needs wire or pin');
  if (tx.doc.items[wid]?.type !== 'wire') fail('bad_params', `${wid} is not a wire`);
  tx.editItems([wid], (d) => {
    const w = d.items[wid] as WireItem;
    w.label = text;
    if (p.at !== undefined) w.labelAt = Math.max(0, Math.min(1, num(p.at, 'at')));
  });
  return { id: wid };
};

/* ------------------------------------------------------------------ */
/* Transforms                                                          */
/* ------------------------------------------------------------------ */

const ids = (tx: Tx, p: P) => resolveIds(tx.doc, p.ids ?? p.id ?? p.refs, 'ids');

const move: Op = (tx, p) => {
  const on = ids(tx, p);
  if (!on.length) return { ids: [], by: [0, 0] };
  let dx: number;
  let dy: number;
  if (p.to !== undefined) {
    const to = point(p.to, 'to');
    const first = tx.doc.items[on[0]];
    const at = first.type === 'wire' ? wirePolyline(tx.doc, first)[0] : { x: (first as P).x, y: (first as P).y };
    [dx, dy] = [to.x - at.x, to.y - at.y];
  } else {
    const by = point(p.by ?? [p.dx ?? 0, p.dy ?? 0], 'by');
    [dx, dy] = [by.x, by.y];
  }
  tx.editItems(on, (d, these, base) => (p.detach ? translateDetached : translateItems)(base, d as CircuitDoc, new Set(these), dx, dy));
  return { ids: on, by: [r1(dx), r1(dy)] };
};

const rotate: Op = (tx, p) => {
  const on = ids(tx, p);
  if (!on.length) return { ids: [] };
  const deg = Number(p.deg ?? 90);
  if (![90, -90, 180, -180, 270].includes(deg)) fail('bad_params', 'deg must be 90, -90, 180 or 270');
  tx.editItems(on, (d, these, base) => {
    const set = new Set(these);
    const pivot = p.pivot ? point(p.pivot, 'pivot') : turnPivot(base, set);
    if (Math.abs(deg) === 180) {
      rotateItems(d as CircuitDoc, set, 90, pivot);
      rotateItems(d as CircuitDoc, set, 90, pivot);
    } else rotateItems(d as CircuitDoc, set, deg === 270 ? -90 : (deg as 90 | -90), pivot);
  });
  return { ids: on };
};

const flip: Op = (tx, p) => {
  const on = ids(tx, p);
  if (!on.length) return { ids: [] };
  tx.editItems(on, (d, these) => flipItems(d as CircuitDoc, new Set(these), p.axis === 'y' ? 'y' : 'x'));
  return { ids: on };
};

const ALIGN: AlignMode[] = ['left', 'hcenter', 'right', 'top', 'vcenter', 'bottom'];
const align: Op = (tx, p) => {
  const on = ids(tx, p);
  if (!on.length) return { ids: [] };
  const mode = String(p.mode ?? '') as AlignMode;
  if (!ALIGN.includes(mode)) fail('bad_params', `mode must be ${ALIGN.join(', ')}`);
  tx.editItems(on, (d, these) => alignItems(d as CircuitDoc, these, mode));
  return { ids: on };
};

const distribute: Op = (tx, p) => {
  const on = ids(tx, p);
  if (!on.length) return { ids: [] };
  tx.editItems(on, (d, these) => distributeItems(d as CircuitDoc, these, p.axis === 'y' ? 'y' : 'x'));
  return { ids: on };
};

const NESTED = new Set(['style', 'labelStyle', 'refStyle', 'valueStyle', 'props', 'gradient', 'anchor']);
const LOCKED = new Set(['id', 'type', 'page', 'a', 'b']);
const update: Op = (tx, p) => {
  const on = ids(tx, p);
  if (!on.length) return { ids: [] };
  const patch = (p.set ?? p.patch ?? {}) as P;
  if (typeof patch !== 'object') fail('bad_params', 'set must be an object');
  const unset = Array.isArray(p.unset) ? (p.unset as unknown[]).map(String) : [];
  for (const k of Object.keys(patch)) if (LOCKED.has(k)) fail('bad_params', `${k} can't be changed with update`);
  if (patch.symbol !== undefined) needSymbol(tx.doc, patch.symbol);
  tx.editItems(on, (d, these, base) => {
    for (const id of these) {
      const it = d.items[id] as P;
      for (const [k, v] of Object.entries(patch)) {
        if (k === 'rot' && it.type === 'component') it.rot = rotOf(v);
        else if ((k === 'flip' || k === 'flipX') && it.type === 'component') {
          if (v) it.flipX = true;
          else delete it.flipX;
        }
        else if (k === 'at' && (it.type === 'component' || it.type === 'junction' || it.type === 'shape')) Object.assign(it, point(v, 'set.at'));
        else if (k === 'props' && v && typeof v === 'object') it.props = { ...(it.props ?? {}), ...Object.fromEntries(Object.entries(v as P).map(([pk, pv]) => [pk, String(pv)])) };
        else if (NESTED.has(k) && v && typeof v === 'object' && !Array.isArray(v) && it[k] && typeof it[k] === 'object') it[k] = { ...it[k], ...v };
        else it[k] = v;
        if (k === 'value' && it.type === 'component' && v) it.showValue = it.showValue || patch.showValue === undefined;
      }
      for (const k of unset) if (!LOCKED.has(k)) delete it[k];
    }
    followParts(base, d as CircuitDoc, new Set(these));
  });
  return { ids: on };
};

const del: Op = (tx, p) => {
  const on = ids(tx, p);
  if (!on.length) return { deleted: [] };
  tx.editItems(on, (d, these) => deleteItems(d as CircuitDoc, these));
  return { deleted: on.filter((id) => !tx.doc.items[id]) };
};

const swap: Op = (tx, p) => {
  const id = resolveId(tx.doc, p.id ?? p.ref);
  if (tx.doc.items[id].type !== 'component') fail('bad_params', `${p.id ?? p.ref} is not a part`);
  const symbol = needSymbol(tx.doc, p.symbol);
  tx.editItems([id], (d, these, base) => {
    (d.items[id] as ComponentItem).symbol = symbol;
    followParts(base, d as CircuitDoc, new Set(these));
  });
  return { id, pins: pinsOf(viewDoc(tx.doc, itemPage(tx.doc, tx.doc.items[id])), id) };
};

const reroute: Op = (tx, p) => {
  const doc = tx.doc;
  const on =
    p.ids !== undefined
      ? resolveIds(doc, p.ids)
      : Object.values(viewDoc(doc, tx.resolvePage(p.page)).items)
          .filter((i) => i.type === 'wire')
          .map((i) => i.id);
  tx.editItems(on, (d, these) => {
    const pending = new Set(these);
    for (const id of these) {
      const w = d.items[id];
      pending.delete(id);
      if (w?.type !== 'wire' || w.locked) continue;
      if (!routeWireAround(d as CircuitDoc, w as WireItem, pending)) {
        w.pts = [];
        delete w.routing;
      }
    }
  });
  return { ids: on };
};

const unsolder: Op = (tx, p) => {
  if (p.junction !== undefined) {
    const j = String(p.junction);
    if (tx.doc.items[j]?.type !== 'junction') fail('not_found', `No junction "${j}"`);
    let r: unknown = null;
    tx.editItems([j], (d) => void (r = unsolderJunction(d as CircuitDoc, j)));
    return r ?? { through: 0, detached: 0 };
  }
  const pin = parsePinRef(tx.doc, String(p.pin ?? '')) ?? fail('bad_params', 'unsolder needs junction or pin ("R1.2")');
  let r: unknown = null;
  tx.editItems([pin.comp], (d) => void (r = unsolderPort(d as CircuitDoc, pin.comp, pin.port)));
  return r ?? { through: 0, detached: 0 };
};

/* ------------------------------------------------------------------ */
/* Shapes and notes                                                    */
/* ------------------------------------------------------------------ */

const SHAPE_KINDS: ShapeKind[] = ['rect', 'zone', 'ellipse', 'polygon', 'line', 'arrow', 'text', 'ink', 'callout', 'frame'];
const SHAPE_LOCKED = new Set(['id', 'type', 'page']);

function boundsOf(points: Point[]): Rect {
  const xs = points.map((q) => q.x);
  const ys = points.map((q) => q.y);
  const x = Math.min(...xs);
  const y = Math.min(...ys);
  return { x, y, w: Math.max(...xs) - x, h: Math.max(...ys) - y };
}

function connectorEnd(doc: CircuitDoc, v: unknown, what: string): { at: Point; attach?: { id: string } } {
  if (isPoint(v)) return { at: point(v, what) };
  const id = resolveId(doc, typeof v === 'object' && v ? ((v as P).id ?? (v as P).ref) : v);
  const b = itemBounds(doc, doc.items[id]) ?? fail('bad_params', `${what}: nothing to glue to`);
  return { at: rectCentre(b), attach: { id } };
}

function addShape(d: Draft<CircuitDoc>, p: P): ShapeItem {
  const doc = d as CircuitDoc;
  const view = current(d) as CircuitDoc;
  const kind = String(p.kind ?? '') as ShapeKind;
  const preset = getPreset(p.preset ?? (SHAPE_KINDS.includes(kind) ? undefined : kind));
  if (!preset && (p.preset !== undefined || !SHAPE_KINDS.includes(kind))) {
    fail('bad_params', `Use kind: ${SHAPE_KINDS.join(', ')} or preset: ${SHAPE_PRESETS.map(s => s.id).join(', ')}`);
  }
  const pts: Point[] | null = Array.isArray(p.points) ? (p.points as unknown[]).map((q, i) => point(q, `points[${i}]`)) : null;
  let s: ShapeItem;
  if (preset) {
    const at = point(p.at ?? [p.x ?? 0, p.y ?? 0], 'at');
    const size = point(p.size ?? [p.w ?? 140, p.h ?? 80], 'size');
    s = makePresetShape(doc, preset, at.x, at.y, size.x, size.y, 'light');
    Object.assign(s, { dash: 'solid', align: 'middle', valign: 'middle' });
  } else if (kind === 'line' || kind === 'arrow') {
    const a = p.from !== undefined ? connectorEnd(view, p.from, 'from') : pts?.length ? { at: pts[0] } : fail('bad_params', 'line / arrow need from and to (points or item refs)');
    const b = p.to !== undefined ? connectorEnd(view, p.to, 'to') : pts && pts.length > 1 ? { at: pts[pts.length - 1] } : fail('bad_params', 'line / arrow need from and to');
    s = makeShape(doc, kind, a.at.x, a.at.y, b.at.x - a.at.x, b.at.y - a.at.y);
    if (pts) s.pts = pts.slice(p.from === undefined ? 1 : 0, p.to === undefined ? -1 : undefined);
    if (a.attach) s.from = a.attach;
    if (b.attach) s.to = b.attach;
  } else if (kind === 'polygon') {
    if (!pts || pts.length < 3) fail('bad_params', 'polygon needs 3+ points');
    const b = boundsOf(pts!);
    s = makeShape(doc, kind, b.x, b.y, b.w, b.h);
    s.poly = pts!.flatMap((q) => [b.w ? (q.x - b.x) / b.w : 0, b.h ? (q.y - b.y) / b.h : 0]);
  } else if (kind === 'ink') {
    if (!pts || pts.length < 2) fail('bad_params', 'ink needs points');
    const packed = packInk(pts!.map((q) => ({ x: q.x, y: q.y, p: 0.5 })));
    s = makeShape(doc, kind, packed.x, packed.y, packed.w, packed.h);
    Object.assign(s, packed);
  } else {
    const at = p.at !== undefined ? point(p.at, 'at') : { x: num(p.x ?? 0, 'x'), y: num(p.y ?? 0, 'y') };
    const size = p.size !== undefined ? point(p.size, 'size') : { x: p.w ?? (kind === 'text' ? 0 : kind === 'callout' ? 24 : 120), y: p.h ?? (kind === 'text' ? 0 : kind === 'callout' ? 24 : 80) };
    s = makeShape(doc, kind, at.x, at.y, num(size.x, 'w'), num(size.y, 'h'));
  }
  if (p.text !== undefined) s.text = String(p.text);
  if (p.fill && p.fill !== 'none') s.fillOpacity = 1;
  if (kind === 'callout') s.step = nextStep(doc);
  // the look first: a text box is measured in its own font, size and weight
  for (const k of ['fill', 'stroke', 'strokeWidth', 'fontSize', 'textColor', 'bold', 'italic', 'font', 'dash', 'radius', 'fillOpacity', 'align', 'valign', 'route', 'headStart', 'headEnd'] as const) if (p[k] !== undefined) (s as P)[k] = p[k];
  if (p.props && typeof p.props === 'object') for (const [k, v] of Object.entries(p.props as P)) if (!SHAPE_LOCKED.has(k)) (s as P)[k] = v;
  if (kind === 'text' && !s.w) {
    const m = measureTextShape(s);
    s.w = Math.ceil(m.w);
    s.h = Math.ceil(m.h);
  }
  d.items[s.id] = s;
  return s;
}

const shape: Op = (tx, p) => {
  let id = '';
  tx.edit(tx.resolvePage(p.page), (d) => void (id = addShape(d, p).id));
  return { id };
};

/** A numbered callout next to an item (or a point), pointing at it. */
const note: Op = (tx, p) => {
  const page = tx.resolvePage(p.page);
  let id = '';
  tx.edit(page, (d) => {
    const view = current(d) as CircuitDoc;
    const targetKey = p.target ?? p.on ?? p.ref ?? p.id;
    const target: Item | null = targetKey !== undefined ? view.items[resolveId(view, Array.isArray(targetKey) ? targetKey[0] : targetKey)] : null;
    const tb = target ? itemBounds(view, target) : null;
    const at = tb ? rectCentre(tb) : point(p.at ?? fail('bad_params', 'note needs target (a ref/id) or at [x,y]'), 'at');
    const s = makeShape(d as CircuitDoc, 'callout', (tb ? tb.x + tb.w : at.x) + 24, (tb ? tb.y : at.y) - 36, 24, 24);
    s.text = String(p.text ?? fail('bad_params', 'note needs text'));
    s.step = nextStep(d as CircuitDoc);
    s.anchor = makeAnchor(view, target, at);
    d.items[s.id] = s;
    id = s.id;
  });
  return { id };
};

/* ------------------------------------------------------------------ */
/* Symbols                                                             */
/* ------------------------------------------------------------------ */

/** Compiles a custom symbol from the symbol DSL and stores it in the document. */
export function defineSymbol(tx: Tx, p: P) {
  const name = String(p.name ?? fail('bad_params', 'symbol needs a name'));
  const slug = name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'symbol';
  const id = p.id ? String(p.id) : `user-${slug}`;
  const src: SymbolSource = {
    id,
    name,
    category: p.category ? String(p.category) : 'Custom',
    w: num(p.w, 'w'),
    h: num(p.h, 'h'),
    draw: String(p.draw ?? fail('bad_params', 'symbol needs draw (DSL)')),
    ports: String(p.ports ?? ''),
    prefix: p.prefix ? String(p.prefix) : 'U',
    value: p.value ? String(p.value) : '',
    fields: p.fields ? String(p.fields) : '',
    keywords: p.keywords ? String(p.keywords) : '',
    ...(p.hideLabels ? { hideLabels: true } : {}),
  };
  let def;
  try {
    def = compileSource(src);
  } catch (e) {
    return fail('bad_params', `Symbol DSL: ${(e as Error).message}`);
  }
  // parts already using the id pick up the new drawing; wire ends follow pins by id
  tx.editAll((d) => void (d.symbols[id] = def));
  return { id, size: [def.w, def.h], pins: Object.fromEntries(def.ports.map((q) => [q.name && q.name !== q.id ? `${q.id}:${q.name}` : q.id, [q.x, q.y, q.side]])) };
}

const symbolOp: Op = (tx, p) => defineSymbol(tx, p);

const annotateOp: Op = (tx) => {
  tx.editAll((d) => annotate(d as CircuitDoc));
  return { refs: Object.values(tx.doc.items).flatMap((i) => (i.type === 'component' ? [i.ref] : [])) };
};

/* ------------------------------------------------------------------ */
/* Rails, copies, groups                                               */
/* ------------------------------------------------------------------ */

const SIDE_VEC: Record<string, Point> = { left: { x: -1, y: 0 }, right: { x: 1, y: 0 }, top: { x: 0, y: -1 }, bottom: { x: 0, y: 1 } };
/** A vector turned clockwise on screen (y down) by rot degrees. */
const turn = (v: Point, rot: number): Point => {
  let o = v;
  for (let i = 0; i < ((rot / 90) % 4 + 4) % 4; i++) o = { x: -o.y, y: o.x };
  return o;
};

/**
 * A ground / supply / net-label symbol off each pin, its body pointing away
 * from the part, wired to the pin: the clean way to tie pins to a rail
 * without long supply wires.
 */
const rail: Op = (tx, p) => {
  const pins = Array.isArray(p.pins) ? (p.pins as unknown[]) : p.pin !== undefined ? [p.pin] : fail('bad_params', 'rail needs pins: ["V1.-", "C1.2"]');
  if (!pins.length) fail('bad_params', 'rail needs at least one pin');
  const symbol = needSymbol(tx.doc, p.symbol ?? 'gnd');
  const def = getSymbol(tx.doc, symbol);
  if (def.ports.length !== 1) fail('bad_params', `rail symbol must have one pin (${symbol} has ${def.ports.length}): use gnd, vcc, vee, net-label…`);
  const port = def.ports[0];
  const gap = p.gap === undefined ? 30 : num(p.gap, 'gap');
  const grid = tx.doc.settings.grid || 10;
  const out: { pin: string; id: string; ref: string; wire: string | null }[] = [];
  for (const [i, raw] of pins.entries()) {
    const page = targetPage(tx, p, raw);
    const view = viewDoc(tx.doc, page);
    const t = wireTarget(view, raw, `pins[${i}]`);
    if (t.kind !== 'port') return fail('bad_params', `pins[${i}] must be a pin like "R1.2"`);
    const dir = t.dir ?? { x: 0, y: 1 };
    // the symbol's body lies opposite its pin's outward side; keep it upright unless that points back into the part
    const body0 = { x: -SIDE_VEC[port.side].x, y: -SIDE_VEC[port.side].y };
    const rot = ([0, 90, 180, 270] as const).find((r) => {
      if (r === 0 && body0.x * dir.x + body0.y * dir.y >= 0) return true;
      const b = turn(body0, r);
      return b.x === dir.x && b.y === dir.y;
    }) ?? 0;
    const target = { x: snap(t.pt.x + dir.x * gap, grid), y: snap(t.pt.y + dir.y * gap, grid) };
    const at = centreForPin(tx.doc, symbol, rot, false, port.id, target);
    const placed = place(tx, { symbol, at: [at.x, at.y], rot, snap: false, page, ...(p.value !== undefined ? { value: p.value } : {}) }) as { id: string; ref: string };
    const wid = connectOne(tx, { page, angle: 'ortho' }, raw, `${placed.id}.${port.id}`);
    out.push({ pin: String(typeof raw === 'string' ? raw : JSON.stringify(raw)), id: placed.id, ref: placed.ref, wire: wid });
  }
  return { rails: out };
};

/** Copies items (with the wires and junctions between them) with fresh refs, offset by `by`. */
const duplicate: Op = (tx, p) => {
  const on = ids(tx, p);
  if (!on.length) return { ids: [] };
  const from = itemPage(tx.doc, tx.doc.items[on[0]]);
  const page = p.page !== undefined ? tx.resolvePage(p.page) : from;
  const view = viewDoc(tx.doc, from);
  const set = new Set(on.filter((id) => itemPage(tx.doc, tx.doc.items[id]) === from));
  // wires running between two copied items come along
  for (const it of Object.values(view.items)) {
    if (it.type !== 'wire') continue;
    const inside = (e: WireItem['a']) => (e.kind === 'port' && set.has(e.comp)) || (e.kind === 'junction' && set.has(e.id));
    if (inside(it.a) && inside(it.b)) set.add(it.id);
  }
  const frag = extractFragment(view, set);
  const g = (tx.doc.settings.grid || 10) * 4;
  const by = p.by !== undefined ? point(p.by, 'by') : { x: num(p.dx ?? (page === from ? g : 0), 'dx'), y: num(p.dy ?? (page === from ? g : 0), 'dy') };
  let made: string[] = [];
  tx.edit(page, (d) => void (made = insertFragment(d as CircuitDoc, frag, by.x, by.y)));
  const refs = made.flatMap((id) => {
    const it = tx.doc.items[id];
    return it?.type === 'component' ? [it.ref] : [];
  });
  return { ids: made.filter((id) => tx.doc.items[id]), refs };
};

const group: Op = (tx, p) => {
  const on = ids(tx, p);
  if (on.length < 2) fail('bad_params', 'group needs at least 2 items');
  const pages = new Set(on.map((id) => itemPage(tx.doc, tx.doc.items[id])));
  if (pages.size > 1) fail('bad_params', 'the items of a group must be on one page');
  let gid: string | null = null;
  tx.editItems(on, (d, these) => void (gid = groupItems(d as CircuitDoc, these, undefined, p.name !== undefined ? String(p.name) : undefined)));
  return { id: gid, members: on };
};

const ungroup: Op = (tx, p) => {
  // a group id, or items of groups
  const key = p.id ?? p.group;
  let on: string[];
  if (typeof key === 'string' && tx.doc.groups[key]) on = Object.values(tx.doc.items).filter((i) => i.group === key).map((i) => i.id);
  else on = ids(tx, p);
  if (!on.length) return { ungrouped: 0 };
  let n = 0;
  tx.editItems(on, (d, these) => void (n += ungroupItems(d as CircuitDoc, these)));
  return { ungrouped: n };
};

export const OP_HANDLERS: Record<(typeof OPS)[number], Op> = {
  place,
  connect,
  net,
  wire,
  junction,
  label,
  move,
  rotate,
  flip,
  align,
  distribute,
  update,
  delete: del,
  swap,
  visibility(tx, p) {
    tx.editAll(d => {
      for (const [field, key] of [['refs', 'hideRefs'], ['values', 'hideValues']] as const) {
        if (p[field] === undefined) continue;
        if (typeof p[field] !== 'boolean') fail('bad_params', field + ' must be boolean');
        d.settings[key] = !p[field];
      }
    });
    return { refs: !tx.doc.settings.hideRefs, values: !tx.doc.settings.hideValues };
  },
  schematic(tx, p) {
    let result;
    tx.edit(tx.resolvePage(p.page), d => {
      try { result = drawSchematic(d, p); }
      catch (e) { fail('bad_params', (e as Error).message); }
    });
    return result;
  },
  flow,
  shape,
  note,
  reroute,
  unsolder,
  symbol: symbolOp,
  annotate: annotateOp,
  rail,
  duplicate,
  group,
  ungroup,
};

/** Keys whose strings are literal text ("$5" is a price, not a reference). */
const LITERAL = new Set(['text', 'draw', 'say', 'name', 'ports', 'fields', 'keywords', 'prompt']);
/** Keys where "$n.path" is filled only when it names something real (else kept: "$5.99"). */
const SOFT = new Set(['value', 'label']);

/**
 * Fills "$n" / "$n.path" strings with earlier results: "$0" is op 0's id (or
 * its whole result when it made no single item), "$0.ref" a field of it, and
 * "$0.<pin>" becomes "<id of op 0>.<pin>".
 */
export function fillRefs(v: unknown, results: unknown[], key?: string): unknown {
  if (typeof v === 'string') {
    if (key && LITERAL.has(key)) return v;
    const m = /^\$(\d+)((?:\.[^.]+)*)$/.exec(v);
    if (!m) return v;
    const n = Number(m[1]);
    const path = m[2].split('.').filter(Boolean);
    const soft = !!key && SOFT.has(key);
    if (n >= results.length) return soft ? v : fail('bad_params', `${v}: op #${n} has not run yet (only earlier ops can be referenced)`);
    const res = results[n];
    if (soft && !path.length) return v;
    if (!path.length) return res && typeof res === 'object' && typeof (res as P).id === 'string' ? (res as P).id : res;
    let out: unknown = res;
    for (const k of path) out = out && typeof out === 'object' ? (out as P)[k] : undefined;
    if (out !== undefined) return out;
    if (soft) return v;
    const id = (res as P)?.id;
    if (typeof id === 'string') return `${id}.${path.join('.')}`;
    return fail('bad_params', `${v}: nothing at that path`);
  }
  if (Array.isArray(v)) return v.map((x) => fillRefs(x, results, key));
  if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, fillRefs(x, results, k)]));
  return v;
}

/** Runs the ops on a transaction; throws (nothing is kept) on the first failure. */
export function runOps(tx: Tx, ops: unknown): unknown[] {
  if (!Array.isArray(ops) || !ops.length) fail('bad_params', 'ops must be a non-empty list of {op, …}');
  const results: unknown[] = [];
  for (const [i, raw] of (ops as P[]).entries()) {
    const name = String(raw?.op ?? '');
    const fn = OP_HANDLERS[name as (typeof OPS)[number]];
    try {
      if (!Object.prototype.hasOwnProperty.call(OP_HANDLERS, name)) fail('bad_params', `unknown op "${name}" (ops: ${OPS.join(', ')})`);
      const p = fillRefs(raw, results) as P;
      results.push(fn(tx, p) ?? null);
    } catch (e) {
      const err = e as NodalError;
      throw new NodalError(err.code ?? 'error', `ops[${i}] ${name || '?'}: ${err.message}`);
    }
  }
  return results;
}
