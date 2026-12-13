import { produce } from 'immer';
import { eq, projectOnSegment } from './geometry';
import { cleanup, foldJunctionsAtPins, splitWire } from './ops';
import { instanceSymbol } from './registry';
import type { CircuitDoc, ComponentItem, Endpoint, Point, WireItem } from './types';
import { portPosition, wirePolyline } from './wires';

/** Parts that are new in `next`, or were moved, turned, flipped, resized or swapped since `prev`. */
export function landedParts(prev: CircuitDoc, next: CircuitDoc): ComponentItem[] {
  const out: ComponentItem[] = [];
  for (const it of Object.values(next.items)) {
    if (it.type !== 'component' || it.hidden) continue;
    const p = prev.items[it.id];
    if (p === it) continue;
    if (!p || p.type !== 'component' || p.x !== it.x || p.y !== it.y || p.rot !== it.rot || !!p.flipX !== !!it.flipX || (p.scale ?? 1) !== (it.scale ?? 1) || p.symbol !== it.symbol) out.push(it);
  }
  return out;
}

const onPort = (ep: Endpoint, comp: string, port: string) => ep.kind === 'port' && ep.comp === comp && ep.port === port;
const onPart = (ep: Endpoint, comp: string) => ep.kind === 'port' && ep.comp === comp;

/**
 * Connects the pins of parts that were just placed or moved to wires they now
 * sit on: a pin exactly on a loose wire end takes that end, and a pin on the
 * middle of a wire splits it there so both halves end on the pin. A wire piece
 * left running between two pins of the same part (a part dropped onto a wire)
 * is removed, so the part sits in series instead of being shorted.
 *
 * Wires dragged over pins connect too, once the edit settles (see
 * joinTouches); this only handles the parts that moved, which is where a
 * shorting piece can be taken out. Returns `next` unchanged when nothing
 * connects.
 */
export function attachLandedPins(prev: CircuitDoc, next: CircuitDoc): CircuitDoc {
  const parts = landedParts(prev, next);
  if (!parts.length || !Object.values(next.items).some((i) => i.type === 'wire')) return next;
  // quick reject: does any pin of a landed part touch any wire at all?
  const pins: { comp: string; port: string; pt: Point }[] = [];
  for (const c of parts) {
    for (const p of instanceSymbol(next, c).ports) {
      const at = portPosition(next, c, p.id);
      if (at) pins.push({ comp: c.id, port: p.id, pt: at.pt });
    }
  }
  const wires = Object.values(next.items).filter((i): i is WireItem => i.type === 'wire' && !i.hidden);
  // each wire's route (and its box) once, not once per pin: dropping a big selection would
  // otherwise route every wire for every pin and stall the drop
  const routes = wires.map((w) => {
    const pts = wirePolyline(next, w);
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    for (const q of pts) {
      if (q.x < x0) x0 = q.x;
      if (q.x > x1) x1 = q.x;
      if (q.y < y0) y0 = q.y;
      if (q.y > y1) y1 = q.y;
    }
    return { pts, x0: x0 - 0.01, y0: y0 - 0.01, x1: x1 + 0.01, y1: y1 + 0.01 };
  });
  const touchesAny = (pt: Point) =>
    routes.some((r) => pt.x >= r.x0 && pt.x <= r.x1 && pt.y >= r.y0 && pt.y <= r.y1 && r.pts.some((q, i, all) => i > 0 && projectOnSegment(pt, all[i - 1], q).d < 0.01));
  // only pins on some wire can connect (splitting a wire keeps its pieces on the same path)
  const landed = pins.filter((pin) => touchesAny(pin.pt));
  if (!landed.length) return next;

  // wires already on a landed part before this settle (not the pieces split off here)
  const leads = new Set(wires.filter((w) => parts.some((c) => onPart(w.a, c.id) || onPart(w.b, c.id))).map((w) => w.id));
  const ownLead = (w: WireItem, comp: string) => leads.has(w.id) && (onPart(w.a, comp) || onPart(w.b, comp));
  return produce(next, (d) => {
    const doc = d as CircuitDoc;
    /** Wire pieces created here, to drop the ones that end up shorting a part. */
    const made = new Set<string>();
    for (const pin of landed) {
      const port: Endpoint = { kind: 'port', comp: pin.comp, port: pin.port };
      for (const w of Object.values(doc.items)) {
        if (w.type !== 'wire' || w.hidden || w.locked) continue;
        // the part's own wires: a turn or flip can lay a lead across another of its pins, which must not swap its nets
        if (onPort(w.a, pin.comp, pin.port) || onPort(w.b, pin.comp, pin.port) || ownLead(w, pin.comp)) continue;
        const full = wirePolyline(doc, w);
        if (full.length < 2) continue;
        for (const end of ['a', 'b'] as const) {
          if (w[end].kind !== 'free' || !eq(end === 'a' ? full[0] : full[full.length - 1], pin.pt)) continue;
          // keep the drawn route: only the end's connection changes
          w.pts = full.slice(1, -1);
          w[end] = port;
          // a free wire whose two ends both land on this part's pins would short it
          made.add(w.id);
        }
        if (onPort(w.a, pin.comp, pin.port) || onPort(w.b, pin.comp, pin.port)) continue;
        if (eq(full[0], pin.pt) || eq(full[full.length - 1], pin.pt)) continue; // an end attached elsewhere
        const seg = full.findIndex((q, i) => i < full.length - 1 && projectOnSegment(pin.pt, q, full[i + 1]).d < 0.01);
        if (seg < 0) continue;
        // split at the pin: both halves end on it
        const jid = splitWire(doc, w.id, seg, pin.pt);
        delete doc.items[jid];
        for (const x of Object.values(doc.items)) {
          if (x.type !== 'wire') continue;
          if (x.a.kind === 'junction' && x.a.id === jid) (x.a = port), made.add(x.id);
          if (x.b.kind === 'junction' && x.b.id === jid) (x.b = port), made.add(x.id);
        }
      }
    }
    // a pin that landed exactly on a solder dot is that dot's connection: fold
    // the dot into the pin first, so a piece left between two pins is seen
    // (including the one running through the part from the dot to its other pin)
    foldJunctionsAtPins(doc, made, new Set(pins.map((p) => `${p.comp}:${p.port}`)));
    // a part dropped across a wire: the piece between its own pins would short it
    for (const id of made) {
      const w = doc.items[id];
      if (w?.type === 'wire' && w.a.kind === 'port' && w.b.kind === 'port' && w.a.comp === w.b.comp && w.a.port !== w.b.port) delete doc.items[id];
    }
    // folding a dot onto a pin can leave a wire running nowhere (a self-loop on the pin, a
    // zero-length piece between two stacked pins) or dots stacked on one spot: tidy those away
    if (needsCleanup(doc)) cleanup(doc);
  });
}

/** A wire of zero length (both ends on one spot, no route in between), or two dots on one spot. */
function needsCleanup(doc: CircuitDoc): boolean {
  const dots = new Set<string>();
  for (const it of Object.values(doc.items)) {
    if (it.type === 'junction') {
      const k = `${it.page ?? ''}\0${it.x},${it.y}`;
      if (dots.has(k)) return true;
      dots.add(k);
    }
    if (it.type !== 'wire') continue;
    const pts = wirePolyline(doc, it);
    if (pts.length < 2 || pts.every((q) => eq(q, pts[0]))) return true;
  }
  return false;
}

/**
 * Wires that were already on a part that just landed (turned, flipped, moved) and whose route
 * now runs across another pin of that same part. Such a lead touches the pin only by accident of
 * the turn: recording that touch would short the part.
 */
export function ownLeadsAcrossPins(prev: CircuitDoc, next: CircuitDoc): Set<string> {
  const out = new Set<string>();
  const parts = landedParts(prev, next);
  if (!parts.length) return out;
  for (const c of parts) {
    const pins: Point[] = [];
    for (const p of instanceSymbol(next, c).ports) {
      const at = portPosition(next, c, p.id);
      if (at) pins.push(at.pt);
    }
    if (pins.length < 2) continue;
    for (const w of Object.values(next.items)) {
      if (w.type !== 'wire' || w.hidden || w.locked || !(onPart(w.a, c.id) || onPart(w.b, c.id))) continue;
      const before = prev.items[w.id];
      if (before?.type !== 'wire' || !(onPart(before.a, c.id) || onPart(before.b, c.id))) continue;
      const full = wirePolyline(next, w);
      if (full.length < 2) continue;
      const first = full[0];
      const last = full[full.length - 1];
      const across = pins.some((pt) => !eq(pt, first) && !eq(pt, last) && full.some((q, i) => i > 0 && projectOnSegment(pt, full[i - 1], q).d < 0.5));
      if (across) out.add(w.id);
    }
  }
  return out;
}
