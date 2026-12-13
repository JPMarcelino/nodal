import { itemBounds } from '../model/doc';
import { projectOnSegment, rectsIntersect, segmentIntersectsRect } from '../model/geometry';
import { computeNets } from '../model/netlist';
import { docPages, viewDoc } from '../model/pages';
import { instanceSymbol } from '../model/registry';
import type { CircuitDoc, ComponentItem, Point, Rect, WireItem } from '../model/types';
import { portPosition, wirePolyline } from '../model/wires';
import { r1 } from './engine';
import { netIndex, wireNets } from './inspect';

/**
 * What the human puts on the circuit in the viewer — freehand redline strokes
 * and numbered pinned notes — plus the messages they send ("Send to Agent",
 * "Approve") and the parts they selected. Everything is in world coordinates,
 * so it can be grounded against the circuit: which parts a stroke circles,
 * which pin or net a note sits on, where a rough wire starts and ends.
 */

export interface Stroke {
  id: string;
  kind: 'stroke';
  color: string;
  width: number;
  pts: [number, number][];
  page: string;
  seq: number;
  t: number;
}

export interface Note {
  id: string;
  kind: 'note';
  n: number;
  at: [number, number];
  text: string;
  color: string;
  /** An item the note was dropped on. */
  target?: string;
  page: string;
  seq: number;
  t: number;
}

export type Annotation = Stroke | Note;

export interface HumanEvent {
  seq: number;
  kind: 'message' | 'approve';
  text: string;
  /** Parts / items the human had selected. */
  refs: string[];
  /** Annotations on the circuit when it was sent. */
  annotations: string[];
  t: number;
}

export interface AgentStatus {
  text: string;
  kind: 'info' | 'working' | 'waiting' | 'done' | 'error';
  t: number;
}

type Listener = (what: 'annotations' | 'selection' | 'event' | 'status') => void;

const COLOURS = new Set(['#e5484d', '#f5a524', '#3e8ef7', '#30a46c', '#8e4ec6', '#000000', '#ffffff']);
const cleanColour = (c: unknown) => (typeof c === 'string' && (COLOURS.has(c) || /^#[0-9a-f]{6}$/i.test(c)) ? c : '#e5484d');
const MAX_ANNOTATIONS = 500;
const MAX_POINTS = 4000;

export class Human {
  annotations: Annotation[] = [];
  events: HumanEvent[] = [];
  selection: string[] = [];
  status: AgentStatus = { text: 'Ready', kind: 'info', t: Date.now() };
  /** What the agent is waiting on, shown prominently in the viewer. */
  waiting: string | null = null;
  seq = 0;
  /** Annotations up to this seq have been reported to the agent. */
  seen = 0;
  /** Messages (Send / Approve) up to this seq have been reported to the agent. */
  seenEvents = 0;
  private nextNote = 1;
  private listeners = new Set<Listener>();
  private waiters = new Set<(e: HumanEvent | null) => void>();

  onChange(fn: Listener): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  private emit(what: Parameters<Listener>[0]) {
    for (const fn of this.listeners) fn(what);
  }

  /** Adds a stroke or note from the viewer (validated: it is untrusted input). */
  add(raw: unknown, page: string): Annotation | null {
    if (!raw || typeof raw !== 'object') return null;
    const a = raw as Record<string, unknown>;
    const id = typeof a.id === 'string' && /^[\w-]{1,40}$/.test(a.id) ? a.id : `a${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
    if (this.annotations.some((x) => x.id === id)) return null;
    if (this.annotations.length >= MAX_ANNOTATIONS) this.annotations.shift();
    const finite = (v: unknown) => typeof v === 'number' && Number.isFinite(v);
    let out: Annotation;
    if (a.kind === 'stroke') {
      const pts = (Array.isArray(a.pts) ? a.pts : [])
        .slice(0, MAX_POINTS)
        .filter((q): q is [number, number] => Array.isArray(q) && finite(q[0]) && finite(q[1]))
        .map(([x, y]) => [r1(x), r1(y)] as [number, number]);
      if (pts.length < 2) return null;
      out = { id, kind: 'stroke', color: cleanColour(a.color), width: finite(a.width) ? Math.min(20, Math.max(1, a.width as number)) : 3, pts, page, seq: ++this.seq, t: Date.now() };
    } else if (a.kind === 'note') {
      const at = Array.isArray(a.at) && finite(a.at[0]) && finite(a.at[1]) ? ([r1(a.at[0] as number), r1(a.at[1] as number)] as [number, number]) : null;
      const text = typeof a.text === 'string' ? a.text.trim().slice(0, 2000) : '';
      if (!at || !text) return null;
      out = { id, kind: 'note', n: this.nextNote++, at, text, color: cleanColour(a.color), ...(typeof a.target === 'string' ? { target: a.target.slice(0, 60) } : {}), page, seq: ++this.seq, t: Date.now() };
    } else return null;
    this.annotations.push(out);
    this.emit('annotations');
    return out;
  }

  /** Edits a note's text. */
  editNote(id: unknown, text: unknown): boolean {
    const n = this.annotations.find((a) => a.id === id && a.kind === 'note') as Note | undefined;
    if (!n || typeof text !== 'string' || !text.trim()) return false;
    n.text = text.trim().slice(0, 2000);
    n.seq = ++this.seq;
    this.emit('annotations');
    return true;
  }

  /** Moves a pinned note (dragged in the viewer); `target` re-binds it to the item it now sits on (null: none). */
  moveNote(id: unknown, at: unknown, target?: unknown): boolean {
    const n = this.annotations.find((a) => a.id === id && a.kind === 'note') as Note | undefined;
    const finite = (v: unknown) => typeof v === 'number' && Number.isFinite(v);
    if (!n || !Array.isArray(at) || !finite(at[0]) || !finite(at[1])) return false;
    n.at = [r1(at[0] as number), r1(at[1] as number)];
    if (typeof target === 'string' && target) n.target = target.slice(0, 60);
    else if (target === null) delete n.target;
    n.seq = ++this.seq;
    this.emit('annotations');
    return true;
  }

  remove(ids: unknown): number {
    const set = new Set((Array.isArray(ids) ? ids : [ids]).map(String));
    const before = this.annotations.length;
    this.annotations = this.annotations.filter((a) => !set.has(a.id));
    if (this.annotations.length !== before) this.emit('annotations');
    return before - this.annotations.length;
  }

  clear(): number {
    const n = this.annotations.length;
    this.annotations = [];
    this.nextNote = 1;
    if (n) this.emit('annotations');
    return n;
  }

  select(ids: unknown) {
    this.selection = (Array.isArray(ids) ? ids : [])
      .filter((x): x is string => typeof x === 'string')
      .slice(0, 200)
      .map((x) => x.slice(0, 60));
    this.emit('selection');
  }

  /** "Send to Agent" / "Approve" from the viewer: wakes a waiting human_feedback call. */
  submit(kind: HumanEvent['kind'], text: unknown, refs?: unknown): HumanEvent {
    if (Array.isArray(refs)) this.select(refs);
    const e: HumanEvent = {
      seq: ++this.seq,
      kind,
      text: typeof text === 'string' ? text.trim().slice(0, 4000) : '',
      refs: [...this.selection],
      annotations: this.annotations.map((a) => a.id),
      t: Date.now(),
    };
    this.events.push(e);
    if (this.events.length > 200) this.events.shift();
    this.waiting = null;
    this.emit('event');
    for (const w of [...this.waiters]) w(e);
    return e;
  }

  setStatus(text: string, kind: AgentStatus['kind'] = 'info') {
    this.status = { text: text.slice(0, 500), kind, t: Date.now() };
    this.emit('status');
  }

  setWaiting(prompt: string | null) {
    this.waiting = prompt ? prompt.slice(0, 1000) : null;
    this.emit('status');
  }

  /** Resolves with the next Send / Approve, or null after the timeout (or when `signal` aborts). */
  waitForSubmit(ms: number, signal?: AbortSignal): Promise<HumanEvent | null> {
    return new Promise((resolve) => {
      const done = (e: HumanEvent | null) => {
        clearTimeout(timer);
        this.waiters.delete(done);
        signal?.removeEventListener('abort', abort);
        resolve(e);
      };
      const abort = () => done(null);
      const timer = setTimeout(() => done(null), ms);
      this.waiters.add(done);
      if (signal?.aborted) abort();
      else signal?.addEventListener('abort', abort);
    });
  }

  get unread() {
    const anns = this.annotations.filter((a) => a.seq > this.seen);
    const evs = this.events.filter((e) => e.seq > this.seenEvents);
    return { notes: anns.filter((a) => a.kind === 'note').length, strokes: anns.filter((a) => a.kind === 'stroke').length, events: evs };
  }

  /** A short hint for tool results when the human did something the agent has not read yet (null when nothing new). */
  hint(): Record<string, unknown> | null {
    const u = this.unread;
    if (!u.notes && !u.strokes && !u.events.length) return null;
    const last = u.events[u.events.length - 1];
    return {
      new_notes: u.notes || undefined,
      new_sketches: u.strokes || undefined,
      ...(last ? { [last.kind === 'approve' ? 'approved' : 'message']: last.text || true } : {}),
      do: 'call human_feedback to read and ground them, then adapt the circuit',
    };
  }

  /** Everything (markup and messages) has been reported. */
  markRead() {
    this.seen = this.seq;
    this.seenEvents = this.seq;
  }

  /** The markup has been shown to the agent, but messages it has not read stay unread (they wake human_feedback). */
  markAnnotationsRead() {
    this.seen = this.seq;
  }
}

/* ------------------------------------------------------------------ */
/* Grounding                                                           */
/* ------------------------------------------------------------------ */

interface Ctx {
  view: CircuitDoc;
  parts: { c: ComponentItem; b: Rect; label: string }[];
  pins: { label: string; pt: Point; net: string | null }[];
  wires: { id: string; pts: Point[]; net: string | null; label: string }[];
}

function context(doc: CircuitDoc, page: string): Ctx {
  const view = viewDoc(doc, page);
  const nets = computeNets(doc);
  const pinNet = netIndex(nets);
  const wNet = wireNets(nets);
  const parts: Ctx['parts'] = [];
  const pins: Ctx['pins'] = [];
  const wires: Ctx['wires'] = [];
  for (const it of Object.values(view.items)) {
    if (it.hidden) continue;
    if (it.type === 'component') {
      const def = instanceSymbol(view, it);
      const b = itemBounds(view, it);
      if (b) parts.push({ c: it, b, label: `${it.ref || def.name}${it.value ? ` ${it.value}` : ''} (${def.id})` });
      for (const p of def.ports) {
        const pos = portPosition(view, it, p.id);
        if (pos) pins.push({ label: `${it.ref}.${p.name && p.name !== p.id ? p.name : p.id}`, pt: pos.pt, net: pinNet.get(`${it.id}:${p.id}`) ?? null });
      }
    } else if (it.type === 'wire') {
      const net = wNet.get(it.id) ?? null;
      wires.push({ id: it.id, pts: wirePolyline(view, it as WireItem), net, label: net ? `net ${net}` : `wire ${it.id}` });
    }
  }
  return { view, parts, pins, wires };
}

const distToRect = (p: Point, r: Rect) => Math.hypot(Math.max(r.x - p.x, 0, p.x - (r.x + r.w)), Math.max(r.y - p.y, 0, p.y - (r.y + r.h)));
const distToPoly = (p: Point, pts: Point[]) => {
  let d = Infinity;
  for (let i = 1; i < pts.length; i++) d = Math.min(d, projectOnSegment(p, pts[i - 1], pts[i]).d);
  return d;
};

function pointInPolygon(p: Point, poly: Point[]): boolean {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const a = poly[i];
    const b = poly[j];
    if (a.y > p.y !== b.y > p.y && p.x < ((b.x - a.x) * (p.y - a.y)) / (b.y - a.y) + a.x) inside = !inside;
  }
  return inside;
}

/** The closest thing at a point: pin (within 25 px), part (within 40), wire (within 20), and the net it is on. */
function nearest(ctx: Ctx, p: Point) {
  const pin = ctx.pins.map((q) => ({ q, d: Math.hypot(q.pt.x - p.x, q.pt.y - p.y) })).sort((a, b) => a.d - b.d)[0];
  const part = ctx.parts.map((q) => ({ q, d: distToRect(p, q.b) })).sort((a, b) => a.d - b.d)[0];
  const wire = ctx.wires.map((q) => ({ q, d: distToPoly(p, q.pts) })).sort((a, b) => a.d - b.d)[0];
  const out: Record<string, string> = {};
  if (part && part.d <= 40) out.part = part.d === 0 ? part.q.label : `${part.q.label}, ${Math.round(part.d)}px away`;
  if (pin && pin.d <= 25) out.pin = `${pin.q.label}${pin.q.net ? ` [net ${pin.q.net}]` : ' [unconnected]'}`;
  if (wire && wire.d <= 20) out.wire = wire.q.label;
  const net = (pin && pin.d <= 25 && pin.q.net) || (wire && wire.d <= 20 && wire.q.net) || null;
  if (net) out.net = net;
  return Object.keys(out).length ? out : null;
}

/** Proper crossing of two segments (touching ends count). */
function segmentsCross(a: Point, b: Point, c: Point, d: Point): boolean {
  const o = (p: Point, q: Point, r: Point) => Math.sign((q.x - p.x) * (r.y - p.y) - (q.y - p.y) * (r.x - p.x));
  const o1 = o(a, b, c);
  const o2 = o(a, b, d);
  const o3 = o(c, d, a);
  const o4 = o(c, d, b);
  if (o1 !== o2 && o3 !== o4) return true;
  const on = (p: Point, q: Point, r: Point) => Math.min(p.x, r.x) <= q.x && q.x <= Math.max(p.x, r.x) && Math.min(p.y, r.y) <= q.y && q.y <= Math.max(p.y, r.y);
  return (o1 === 0 && on(a, c, b)) || (o2 === 0 && on(a, d, b)) || (o3 === 0 && on(c, a, d)) || (o4 === 0 && on(c, b, d));
}

const polyCrosses = (pts: Point[], other: Point[]) => {
  for (let i = 1; i < pts.length; i++) for (let j = 1; j < other.length; j++) if (segmentsCross(pts[i - 1], pts[i], other[j - 1], other[j])) return true;
  return false;
};

const pathLen = (pts: Point[]) => pts.reduce((n, q, i) => (i ? n + Math.hypot(q.x - pts[i - 1].x, q.y - pts[i - 1].y) : 0), 0);

const bboxOf = (pts: Point[]): Rect => {
  const xs = pts.map((p) => p.x);
  const ys = pts.map((p) => p.y);
  const x = Math.min(...xs);
  const y = Math.min(...ys);
  return { x, y, w: Math.max(...xs) - x, h: Math.max(...ys) - y };
};

/** What a stroke looks like: a loop around something, a straight line, an arrow (a line with a head), or a scribble. */
function strokeShape(pts: Point[]): 'loop' | 'line' | 'arrow' | 'scribble' | 'dot' {
  const len = pathLen(pts);
  const b = bboxOf(pts);
  const diag = Math.hypot(b.w, b.h);
  if (diag < 8) return 'dot';
  const ends = Math.hypot(pts[0].x - pts[pts.length - 1].x, pts[0].y - pts[pts.length - 1].y);
  // a head drawn back from the tip (one barb still leaves the stroke nearly straight): an arrow, not a line
  if (arrowTip(pts) !== null) return 'arrow';
  if (ends / Math.max(len, 1) > 0.85) return 'line';
  if (ends < diag * 0.35 && len > diag * 1.8) return 'loop';
  return 'scribble';
}

/** Index of an arrow's tip: a straight shaft from the start, then a short head drawn back from the tip. */
function arrowTip(pts: Point[]): number | null {
  if (pts.length < 3) return null;
  let tip = 0;
  let far = -1;
  for (let i = 0; i < pts.length; i++) {
    const d = Math.hypot(pts[i].x - pts[0].x, pts[i].y - pts[0].y);
    if (d > far) [far, tip] = [d, i];
  }
  if (tip === pts.length - 1 || tip === 0 || far < 30) return null;
  const shaft = pathLen(pts.slice(0, tip + 1));
  const head = pathLen(pts.slice(tip));
  return far / Math.max(shaft, 1) > 0.88 && head > 6 && head < shaft * 0.6 ? tip : null;
}

/** One annotation, with what it is on / around / near. */
export function ground(doc: CircuitDoc, a: Annotation, ctx?: Ctx) {
  const c = ctx ?? context(doc, a.page);
  if (a.kind === 'note') {
    const at = { x: a.at[0], y: a.at[1] };
    const target = a.target ? c.view.items[a.target] : undefined;
    const near = nearest(c, at);
    return {
      id: a.id,
      kind: 'note',
      n: a.n,
      text: a.text,
      at: a.at,
      ...(target ? { on: target.type === 'component' ? target.ref : `${target.type} ${target.id}` } : {}),
      ...(target?.type === 'wire' ? { net: c.wires.find((w) => w.id === target.id)?.net ?? null } : {}),
      near,
    };
  }
  const pts = a.pts.map(([x, y]) => ({ x, y }));
  const b = bboxOf(pts);
  const shape = strokeShape(pts);
  const out: Record<string, unknown> = { id: a.id, kind: 'sketch', shape, color: a.color, box: [r1(b.x), r1(b.y), r1(b.w), r1(b.h)] };
  if (shape === 'loop') {
    const inside = c.parts.filter((q) => pointInPolygon({ x: q.b.x + q.b.w / 2, y: q.b.y + q.b.h / 2 }, pts)).map((q) => q.label);
    const pinsIn = c.pins.filter((q) => pointInPolygon(q.pt, pts)).map((q) => q.label);
    out.encircles = inside.length ? inside : null;
    if (!inside.length && pinsIn.length) out.encircles_pins = pinsIn.slice(0, 12);
    if (!inside.length && !pinsIn.length) {
      const closed = [...pts, pts[0]];
      const w = c.wires.filter((q) => q.pts.some((p) => pointInPolygon(p, pts)) || q.pts.some((p, i) => i > 0 && pointInPolygon({ x: (p.x + q.pts[i - 1].x) / 2, y: (p.y + q.pts[i - 1].y) / 2 }, pts)) || polyCrosses(closed, q.pts));
      if (w.length) out.encircles_wires = [...new Set(w.map((q) => q.label))];
    }
  } else if (shape === 'line' || shape === 'arrow') {
    const tipAt = shape === 'arrow' ? arrowTip(pts)! : pts.length - 1;
    const shaft = pts.slice(0, tipAt + 1);
    const start = pts[0];
    const end = pts[tipAt];
    out.from = { at: [r1(start.x), r1(start.y)], near: nearest(c, start) };
    out.to = { at: [r1(end.x), r1(end.y)], near: nearest(c, end) };
    if (shape === 'arrow') out.pointing_at = nearest(c, end);
    const crosses = c.parts.filter((q) => shaft.some((p, i) => i > 0 && segmentIntersectsRect(shaft[i - 1], p, q.b))).map((q) => q.label);
    if (crosses.length) out.crosses = crosses;
    const wires = c.wires.filter((q) => polyCrosses(shaft, q.pts)).map((q) => q.label);
    if (wires.length) out.crosses_wires = [...new Set(wires)].slice(0, 12);
  } else {
    const grow = { x: b.x - 10, y: b.y - 10, w: b.w + 20, h: b.h + 20 };
    const over = c.parts.filter((q) => rectsIntersect(grow, q.b)).map((q) => q.label);
    out.over = over.length ? over : null;
    const ctr = { x: b.x + b.w / 2, y: b.y + b.h / 2 };
    out.near = nearest(c, ctr);
    if (shape === 'scribble' && over.length === 1 && b.w < 200 && b.h < 200) out.maybe = 'crossing out / marking that part';
  }
  return out;
}

/** All annotations grounded against the circuit (one context per page; the page is named when there are several). */
export function groundAll(doc: CircuitDoc, list: Annotation[]) {
  const ctxs = new Map<string, Ctx>();
  const pages = docPages(doc);
  const names = pages.length > 1 ? new Map(pages.map((p) => [p.id, p.name])) : null;
  return list.map((a) => {
    let c = ctxs.get(a.page);
    if (!c) ctxs.set(a.page, (c = context(doc, a.page)));
    const g = ground(doc, a, c);
    return names ? { ...g, page: names.get(a.page) ?? a.page } : g;
  });
}

/** Refs/labels for selected item ids. */
export function describeSelection(doc: CircuitDoc, ids: string[]) {
  return ids
    .map((id) => doc.items[id])
    .filter(Boolean)
    .map((it) => (it.type === 'component' ? `${it.ref}${it.value ? ` ${it.value}` : ''} (${it.symbol})` : `${it.type} ${it.id}`));
}
