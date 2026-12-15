import { produce } from 'immer';
import { uid } from './doc';
import { eq, simplify } from './geometry';
import { cleanup, splitWire } from './ops';
import type { CircuitDoc, Endpoint, Point, WireItem } from './types';
import { pointAlong, projectAlong, wirePolyline } from './wires';

const LABEL_FIELDS = ['label', 'labelAt', 'labelSide', 'labelHidden', 'labelStyle'] as const;

function clearLabel(w: WireItem) {
  for (const k of LABEL_FIELDS) delete w[k];
}

function copyLabel(src: Partial<WireItem>, dst: WireItem, spot: Point | null, dstPoly: Point[]) {
  for (const k of LABEL_FIELDS) {
    if (src[k] !== undefined) (dst as unknown as Record<string, unknown>)[k] = src[k];
    else delete dst[k];
  }
  if (spot && src.labelAt !== undefined) {
    const pr = projectAlong(dstPoly, spot);
    if (pr) dst.labelAt = pr.t;
  }
}

/** Whether absorbing `cut` completely into `other` would lose a distinct net name, style, hop layer or group. */
function preservesMetadataOnAbsorb(cut: WireItem, other: WireItem): boolean {
  const named = (x: WireItem) => (x.label ?? '').trim();
  if (named(cut) && named(other) && named(cut) !== named(other)) return false;
  if ((cut.hopLayer ?? 0) !== (other.hopLayer ?? 0)) return false;
  if ((cut.group ?? null) !== (other.group ?? null)) return false;
  if (JSON.stringify(cut.style ?? null) !== JSON.stringify(other.style ?? null)) return false;
  return true;
}

/*
 * Two wires never run on top of each other: where an edit leaves part of a
 * wire lying along another one, that stretch is taken out of the wire that
 * changed and what is left of it joins the other wire with junctions. What
 * looks connected is connected, and nothing is drawn twice.
 */

const EPS = 0.01;
const sub = (a: Point, b: Point) => ({ x: a.x - b.x, y: a.y - b.y });
const cross = (a: Point, b: Point) => a.x * b.y - a.y * b.x;
const dot = (a: Point, b: Point) => a.x * b.x + a.y * b.y;

interface Overlap {
  /** Wire to cut, and which of its segments overlaps. */
  wire: string;
  seg: number;
  /** Ends of the shared stretch, in the cut wire's direction. */
  p: Point;
  q: Point;
  /** The wire it lies on. */
  other: string;
}

/** Shared stretch of two segments, if they lie on one line and overlap by more than a point. */
function segOverlap(a1: Point, a2: Point, b1: Point, b2: Point): [Point, Point] | null {
  const d = sub(a2, a1);
  const len2 = dot(d, d);
  if (len2 < EPS) return null;
  const len = Math.sqrt(len2);
  if (Math.abs(cross(d, sub(b1, a1))) / len > EPS || Math.abs(cross(d, sub(b2, a1))) / len > EPS) return null;
  const t = (p: Point) => dot(sub(p, a1), d) / len2;
  const lo = Math.max(0, Math.min(t(b1), t(b2)));
  const hi = Math.min(1, Math.max(t(b1), t(b2)));
  if ((hi - lo) * len <= EPS) return null;
  const at = (k: number) => ({ x: Math.round((a1.x + d.x * k) * 1000) / 1000, y: Math.round((a1.y + d.y * k) * 1000) / 1000 });
  return [at(lo), at(hi)];
}

function findOverlap(doc: CircuitDoc, changed: Set<string>): Overlap | null {
  const wires = Object.values(doc.items).filter((i): i is WireItem => i.type === 'wire' && !i.hidden);
  const polys = new Map(wires.map((w) => [w.id, wirePolyline(doc, w)]));
  for (const w of wires) {
    if (!changed.has(w.id)) continue;
    const pw = polys.get(w.id)!;
    for (const o of wires) {
      if (o.id === w.id) continue;
      // a locked wire is an anchor: never cut it, and never let it be the run
      // another wire is folded onto (that would edit it just the same)
      if (w.locked || o.locked) continue;
      const po = polys.get(o.id)!;
      for (let i = 0; i < pw.length - 1; i++) {
        for (let j = 0; j < po.length - 1; j++) {
          const hit = segOverlap(pw[i], pw[i + 1], po[j], po[j + 1]);
          if (!hit) continue;
          // when both changed, the later one gives way
          const cand =
            changed.has(o.id) && o.id > w.id
              ? { wire: o.id, seg: j, ...orient(po[j], po[j + 1], hit), other: w.id }
              : { wire: w.id, seg: i, p: hit[0], q: hit[1], other: o.id };
          const cutW = doc.items[cand.wire] as WireItem;
          const otherW = doc.items[cand.other] as WireItem;
          const cutPoly = polys.get(cand.wire)!;
          const fullCover = cutPoly.length === 2 && cand.seg === 0 && eq(cutPoly[0], cand.p) && eq(cutPoly[1], cand.q);
          if (fullCover && !preservesMetadataOnAbsorb(cutW, otherW)) continue;
          return cand;
        }
      }
    }
  }
  return null;
}

/** The overlap's ends ordered along segment a1 → a2. */
function orient(a1: Point, a2: Point, [p, q]: [Point, Point]) {
  const d = sub(a2, a1);
  return dot(sub(p, a1), d) <= dot(sub(q, a1), d) ? { p, q } : { p: q, q: p };
}

/**
 * Makes `pt` (on wire `onto`, or on what it has been split into) a connection
 * point and returns the endpoint other wires should use there. `prefer` is the
 * cut wire's own endpoint at that spot, kept when it is a pin or junction.
 */
function connectionAt(doc: CircuitDoc, pt: Point, onto: string[], prefer: Endpoint | null): Endpoint {
  for (const id of onto) {
    const w = doc.items[id];
    if (w?.type !== 'wire') continue;
    const full = wirePolyline(doc, w);
    for (const end of ['a', 'b'] as const) {
      if (!eq(end === 'a' ? full[0] : full[full.length - 1], pt)) continue;
      const ep = w[end];
      if (ep.kind !== 'free') return ep;
      if (prefer && prefer.kind !== 'free') return (w[end] = prefer);
      const jid = uid('j');
      doc.items[jid] = { id: jid, type: 'junction', x: pt.x, y: pt.y, group: w.group };
      return (w[end] = { kind: 'junction', id: jid });
    }
    for (let i = 0; i < full.length - 1; i++) {
      if (!onSegment(pt, full[i], full[i + 1])) continue;
      const jid = prefer?.kind === 'junction' ? prefer.id : uid('j');
      splitWire(doc, id, i, pt, jid);
      if (prefer?.kind === 'port') {
        // the pin itself joins the two halves
        delete doc.items[jid];
        for (const x of Object.values(doc.items)) {
          if (x.type !== 'wire') continue;
          if (x.a.kind === 'junction' && x.a.id === jid) x.a = prefer;
          if (x.b.kind === 'junction' && x.b.id === jid) x.b = prefer;
        }
        return prefer;
      }
      return { kind: 'junction', id: jid };
    }
  }
  return prefer ?? { kind: 'free', ...pt };
}

function onSegment(p: Point, a: Point, b: Point) {
  const d = sub(b, a);
  const len2 = dot(d, d);
  if (len2 < EPS) return eq(p, a);
  const t = dot(sub(p, a), d) / len2;
  return t > -EPS && t < 1 + EPS && Math.abs(cross(d, sub(p, a))) / Math.sqrt(len2) <= EPS;
}

/** Ids of the wire pieces `id` may have been split into (same net run, created during this pass). */
const piecesOf = (doc: CircuitDoc, id: string, before: Set<string>) => [id, ...Object.keys(doc.items).filter((k) => !before.has(k) && doc.items[k].type === 'wire')];

/** Takes the shared stretch out of the cut wire and joins what is left to the other wire. */
function resolve(doc: CircuitDoc, o: Overlap, changed: Set<string>) {
  const w = doc.items[o.wire] as WireItem;
  const full = wirePolyline(doc, w);
  const savedLabel = w.label ? { label: w.label, labelAt: w.labelAt, labelSide: w.labelSide, labelHidden: w.labelHidden, labelStyle: w.labelStyle } : null;
  const labelSpot = savedLabel && w.labelAt !== undefined ? pointAlong(full, w.labelAt)?.pt ?? null : null;
  const startsAtP = eq(full[0], o.p) && o.seg === 0;
  const endsAtQ = eq(full[full.length - 1], o.q) && o.seg === full.length - 2;
  const beforeRaw = startsAtP ? null : [...full.slice(0, o.seg + 1), o.p];
  const afterRaw = endsAtQ ? null : [o.q, ...full.slice(o.seg + 1)];
  const before = beforeRaw ? simplify(beforeRaw) : null;
  const after = afterRaw ? simplify(afterRaw) : null;
  const hasBefore = !!before && before.length >= 2;
  const hasAfter = !!after && after.length >= 2;
  const known = new Set(Object.keys(doc.items));
  const epP = connectionAt(doc, o.p, piecesOf(doc, o.other, known), startsAtP ? w.a : null);
  const epQ = connectionAt(doc, o.q, piecesOf(doc, o.other, known), endsAtQ ? w.b : null);
  const origB = w.b;
  if (hasBefore) {
    w.b = epP;
    w.pts = before!.slice(1, -1);
    if (hasAfter) {
      const w2: WireItem = { ...(JSON.parse(JSON.stringify(w)) as WireItem), id: uid('w'), a: epQ, b: origB, pts: after!.slice(1, -1) };
      clearLabel(w2);
      if (savedLabel && labelSpot) {
        const dBefore = projectAlong(before!, labelSpot)?.d ?? Infinity;
        const dAfter = projectAlong(after!, labelSpot)?.d ?? Infinity;
        if (dAfter < dBefore) {
          clearLabel(w);
          copyLabel(savedLabel, w2, labelSpot, after!);
        } else {
          copyLabel(savedLabel, w, labelSpot, before!);
        }
      }
      doc.items[w2.id] = w2;
      changed.add(w2.id);
    } else if (savedLabel && labelSpot) {
      copyLabel(savedLabel, w, labelSpot, before!);
    }
  } else if (hasAfter) {
    w.a = epQ;
    w.pts = after!.slice(1, -1);
    if (savedLabel && labelSpot) copyLabel(savedLabel, w, labelSpot, after!);
  } else {
    // entire wire absorbed: hand its label to an unlabelled piece of the absorbing run
    if (savedLabel) {
      let best: { target: WireItem; poly: Point[]; d: number } | null = null;
      for (const id of piecesOf(doc, o.other, known)) {
        const piece = doc.items[id];
        if (piece?.type !== 'wire' || piece.label) continue;
        const poly = wirePolyline(doc, piece);
        if (poly.length < 2) continue;
        const d = labelSpot ? projectAlong(poly, labelSpot)?.d ?? Infinity : 0;
        if (!best || d < best.d) best = { target: piece, poly, d };
      }
      if (best) copyLabel(savedLabel, best.target, labelSpot, best.poly);
    }
    delete doc.items[w.id];
  }
}

/** Wires that are new in `next` or changed since `prev`. */
function changedWires(prev: CircuitDoc, next: CircuitDoc): Set<string> {
  const out = new Set<string>();
  for (const it of Object.values(next.items)) if (it.type === 'wire' && prev.items[it.id] !== it) out.add(it.id);
  // wires whose shape follows a moved part or junction change without being edited themselves
  for (const it of Object.values(next.items)) {
    if (it.type !== 'wire' || out.has(it.id)) continue;
    for (const ep of [it.a, it.b]) {
      const owner = ep.kind === 'port' ? ep.comp : ep.kind === 'junction' ? ep.id : null;
      if (owner && prev.items[owner] !== next.items[owner]) out.add(it.id);
    }
  }
  return out;
}

/** Removes overlaps an edit created between wires. Returns `next` unchanged when there are none. */
export function resolveWireOverlaps(prev: CircuitDoc, next: CircuitDoc): CircuitDoc {
  const changed = changedWires(prev, next);
  if (!changed.size || !findOverlap(next, changed)) return next;
  return produce(next, (d) => {
    const doc = d as CircuitDoc;
    const shape = (w: WireItem) => JSON.stringify([w.a, w.b, w.pts]);
    for (let guard = 0; guard < 50; guard++) {
      const o = findOverlap(doc, changed);
      if (!o) break;
      const before = new Map(Object.values(doc.items).flatMap((i) => (i.type === 'wire' ? [[i.id, shape(i)] as const] : [])));
      resolve(doc, o, changed);
      // the wire it was joined to was split or given a junction too: an
      // overlap that wire already had would now end on a dot, so look at it again
      for (const it of Object.values(doc.items)) if (it.type === 'wire' && before.get(it.id) !== shape(it)) changed.add(it.id);
    }
    cleanup(doc);
  });
}
