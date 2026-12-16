import { itemBounds } from './doc';
import { polylineBounds, rectsIntersect, segmentIntersectsRect } from './geometry';
import { partLabelRects } from './labels';
import { instanceSymbol } from './registry';
import type { CircuitDoc, Item, Point, Rect } from './types';
import { wirePolyline } from './wires';

const inset = (r: Rect, m: number) => ({ x: r.x + m, y: r.y + m, w: r.w - 2*m, h: r.h - 2*m });

/** Check only nearby pairs. Keep diagnostic order stable even if an item moves. */
export function layoutChecks(view: CircuitDoc, items: Item[]) {
  type Entry = { box: Rect; index: number; name: string; inner?: Rect; pts?: Point[]; shape?: boolean; label?: boolean };
  const entries: Entry[] = [];
  const overlaps: [Entry, Entry][] = [];
  const labelCollisions: string[] = [];
  const hits = new Map<Entry, Entry[]>();
  items.forEach((it, index) => {
    if (it.hidden) return;
    if (it.type === 'wire') {
      const pts = wirePolyline(view, it);
      if (pts.length > 1) entries.push({ box: polylineBounds(pts), index, name: it.id, pts });
      return;
    }
    if (it.type === 'component') {
      for (const { rect, which } of partLabelRects(view, it)) {
        entries.push({ box: inset(rect, 1), index, name: `${it.ref}.${which}`, label: true });
      }
    }
    if (it.type === 'shape' && it.kind === 'text') {
      const box = itemBounds(view, it);
      if (box) entries.push({ box: inset(box, 1), index, name: it.id, label: true });
      return;
    }
    const shape = it.type === 'shape' && !it.container && ['rect', 'ellipse', 'polygon'].includes(it.kind);
    if (!shape && it.type !== 'component') return;
    const b = itemBounds(view, it);
    if (!b || b.w <= 6 || b.h <= 6) return;
    const body = it.type === 'component' && b.w >= 14 && b.h >= 14 && !instanceSymbol(view, it).prefix.startsWith('#');
    entries.push({ box: inset(b, 3), index, shape, name: it.type === 'component' && it.ref || it.id, inner: body ? inset(b, 4) : undefined });
  });
  const order = (a: Entry, b: Entry) => a.index - b.index;
  entries.sort((a, b) => a.box.x - b.box.x);
  for (let i = 0; i < entries.length; i++) {
    const a = entries[i];
    for (let j = i + 1; j < entries.length; j++) {
      const b = entries[j];
      if (b.box.x > a.box.x + a.box.w) break;
      if (!rectsIntersect(a.box, b.box)) continue;
      if (a.label || b.label) {
        const [text, other] = a.label ? [a, b] : [b, a];
        if (other.shape || (text.index === other.index && !other.label)) continue;
        if (other.pts && !other.pts.some((q, k, pts) => k > 0 && segmentIntersectsRect(pts[k - 1], q, text.box))) continue;
        labelCollisions.push(`${text.name} / ${other.name}`);
        continue;
      }
      if (!a.pts && !b.pts) {
        // Outlines drawn around components are intentional.
        if (a.shape === b.shape) overlaps.push(order(a,b) < 0 ? [a,b] : [b,a]);
        continue;
      }
      const [wire, part] = a.pts ? [a,b] : [b,a];
      const inner = part.inner;
      if (!inner || !wire.pts!.some((q, k, pts) => k > 0 && segmentIntersectsRect(pts[k-1], q, inner))) continue;
      if (!hits.has(wire)) hits.set(wire, []);
      hits.get(wire)!.push(part);
    }
  }
  return {
    labelCollisions,
    overlaps: overlaps.sort(([a,b],[c,d]) => order(a,c) || order(b,d)).map(([a,b]) => ({ a: a.name, b: b.name })),
    wiresThroughParts: [...hits.keys()].sort(order).map(w => ({ id: w.name, crosses: hits.get(w)!.sort(order).map(c => c.name) })),
  };
}
