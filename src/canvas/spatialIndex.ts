import { itemBounds } from '../model/doc';
import { dist, polylineBounds, pointInRect } from '../model/geometry';
import { measureRich } from '../model/richText';
import { fromShapeFrame, shapeRot } from '../model/rotation';
import type { CircuitDoc, ComponentItem, JunctionItem, Point, Rect, ShapeItem, WireItem } from '../model/types';
import { wireStyle } from '../model/wires';
import type { HotSpot } from '../model/hotspots';
import { frameTag, hasMovableTitle, shapeTitle, wireLabelAt, wireLabelLook } from './Scene';

const DEFAULT_CELL = 128;
/** Rects spanning more cells than this live in the overflow list instead of flooding the hash map. */
const MAX_RECT_CELLS = 64;

const cellKey = (cx: number, cy: number): number => {
  // Pack signed 24-bit grid coordinates into a safe JS integer (covers ±8M cells ≈ ±1B world units).
  return (cx + 0x800000) * 0x1000000 + (cy + 0x800000);
};

/**
 * Lightweight 2D uniform-grid spatial index for world-space point and rect queries.
 * Built once per immutable document/overlay snapshot and queried in O(local cells) on pointer moves.
 */
export class GridIndex<T> {
  private readonly cell: number;
  private readonly cells = new Map<number, T[]>();
  private readonly overflow: T[] = [];

  constructor(cell = DEFAULT_CELL) {
    this.cell = cell;
  }

  insertPoint(x: number, y: number, item: T): void {
    const k = cellKey(Math.floor(x / this.cell), Math.floor(y / this.cell));
    let bucket = this.cells.get(k);
    if (!bucket) {
      bucket = [];
      this.cells.set(k, bucket);
    }
    bucket.push(item);
  }

  insertRect(r: Rect, item: T): void {
    const x0 = Math.floor(r.x / this.cell);
    const y0 = Math.floor(r.y / this.cell);
    const x1 = Math.floor((r.x + r.w) / this.cell);
    const y1 = Math.floor((r.y + r.h) / this.cell);
    const count = (x1 - x0 + 1) * (y1 - y0 + 1);
    if (count > MAX_RECT_CELLS || ![x0, x1, y0, y1].every(Number.isSafeInteger)) {
      this.overflow.push(item);
      return;
    }
    for (let cx = x0; cx <= x1; cx++) {
      for (let cy = y0; cy <= y1; cy++) {
        const k = cellKey(cx, cy);
        let bucket = this.cells.get(k);
        if (!bucket) {
          bucket = [];
          this.cells.set(k, bucket);
        }
        bucket.push(item);
      }
    }
  }

  /** Returns all candidate items whose indexed point/rect intersects [p.x - pad, p.x + pad] × [p.y - pad, p.y + pad]. */
  queryPoint(p: Point, pad: number): readonly T[] {
    const x0 = Math.floor((p.x - pad) / this.cell);
    const y0 = Math.floor((p.y - pad) / this.cell);
    const x1 = Math.floor((p.x + pad) / this.cell);
    const y1 = Math.floor((p.y + pad) / this.cell);

    // Fast path: single cell and no overflow — zero allocations.
    if (x0 === x1 && y0 === y1 && this.overflow.length === 0) {
      return this.cells.get(cellKey(x0, y0)) ?? EMPTY_LIST;
    }

    const seen = new Set<T>();
    // Huge imported coordinates and very large junction radii must not
    // cause an unbounded walk through empty cells.
    if ((x1 - x0 + 1) * (y1 - y0 + 1) > 1024 || ![x0, x1, y0, y1].every(Number.isSafeInteger)) {
      for (const bucket of this.cells.values()) for (const item of bucket) seen.add(item);
      for (const item of this.overflow) seen.add(item);
      return [...seen];
    }
    for (let cx = x0; cx <= x1; cx++) {
      for (let cy = y0; cy <= y1; cy++) {
        const bucket = this.cells.get(cellKey(cx, cy));
        if (!bucket) continue;
        for (let i = 0; i < bucket.length; i++) seen.add(bucket[i]);
      }
    }
    for (let i = 0; i < this.overflow.length; i++) seen.add(this.overflow[i]);
    return seen.size ? Array.from(seen) : EMPTY_LIST;
  }
}

const EMPTY_LIST: readonly never[] = [];

/* ------------------------------------------------------------------ */
/* Port spatial index                                                  */
/* ------------------------------------------------------------------ */

export interface IndexedPort {
  comp: string;
  port: string;
  pt: Point;
  dir: Point;
}

export interface PortIndex<P extends IndexedPort = IndexedPort> {
  grid: GridIndex<P>;
}

export function buildPortIndex<P extends IndexedPort>(ports: readonly P[]): PortIndex<P> {
  const grid = new GridIndex<P>(DEFAULT_CELL);
  for (let i = 0; i < ports.length; i++) {
    const pi = ports[i];
    grid.insertPoint(pi.pt.x, pi.pt.y, pi);
  }
  return { grid };
}

export function findNearestPort<P extends IndexedPort>(index: PortIndex<P>, p: Point, maxDist: number, exclude?: string): P | null {
  const cands = index.grid.queryPoint(p, maxDist);
  let best: P | null = null;
  let bd = maxDist;
  for (let i = 0; i < cands.length; i++) {
    const pi = cands[i];
    if (exclude && pi.comp === exclude) continue;
    const d = dist(pi.pt, p);
    if (d < bd) {
      bd = d;
      best = pi;
    }
  }
  return best;
}

/* ------------------------------------------------------------------ */
/* Hot-spot spatial index                                              */
/* ------------------------------------------------------------------ */

export interface HotSpotIndex {
  grid: GridIndex<HotSpot>;
  maxJunctionSize: number;
}

export function buildHotSpotIndex(hotSpots: readonly HotSpot[], doc: CircuitDoc): HotSpotIndex {
  const grid = new GridIndex<HotSpot>(DEFAULT_CELL);
  let maxJunctionSize = doc.settings.junctionSize;
  for (let i = 0; i < hotSpots.length; i++) {
    const h = hotSpots[i];
    grid.insertPoint(h.pt.x, h.pt.y, h);
    if (h.kind === 'junction') {
      const sz = (doc.items[h.id] as { size?: number } | undefined)?.size;
      if (sz !== undefined && sz > maxJunctionSize) maxJunctionSize = sz;
    }
  }
  return { grid, maxJunctionSize };
}

export function queryHotSpots(index: HotSpotIndex, p: Point, radius: number): readonly HotSpot[] {
  return index.grid.queryPoint(p, radius);
}

/* ------------------------------------------------------------------ */
/* Scene item spatial index (components, wires, junctions, shapes,     */
/* free wire ends, and lazily indexed wire labels)                     */
/* ------------------------------------------------------------------ */

export interface IndexedComponent {
  item: ComponentItem;
  bounds: Rect;
}

export interface IndexedWire {
  id: string;
  item: WireItem;
  pts: Point[];
  bounds: Rect;
}

export interface IndexedJunction {
  item: JunctionItem;
  radius: number;
}

export interface IndexedShape {
  item: ShapeItem;
  bounds: Rect;
}

export interface IndexedFreeWireEnd {
  wire: string;
  end: 'a' | 'b';
  pt: Point;
}

export interface IndexedWireLabel {
  id: string;
  rect: Rect;
}

function unionRect(a: Rect, b: Rect): Rect {
  const x1 = Math.min(a.x, b.x);
  const y1 = Math.min(a.y, b.y);
  const x2 = Math.max(a.x + a.w, b.x + b.w);
  const y2 = Math.max(a.y + a.h, b.y + b.h);
  return { x: x1, y: y1, w: x2 - x1, h: y2 - y1 };
}

function expandRect(r: Rect, pad: number): Rect {
  return { x: r.x - pad, y: r.y - pad, w: r.w + 2 * pad, h: r.h + 2 * pad };
}

/** Conservative world-space AABB covering everything `shapeHit` can match (body, stroke, rotated title, frame tag). */
function shapeHitBounds(doc: CircuitDoc, s: ShapeItem): Rect | null {
  const base = itemBounds(doc, s);
  if (!base) return null;
  let r = expandRect(base, Math.max(4, s.strokeWidth));
  if (hasMovableTitle(s)) {
    const tb = expandRect(shapeTitle(s).box, 3);
    if (shapeRot(s) !== 0) {
      const corners = [
        fromShapeFrame(s, { x: tb.x, y: tb.y }),
        fromShapeFrame(s, { x: tb.x + tb.w, y: tb.y }),
        fromShapeFrame(s, { x: tb.x + tb.w, y: tb.y + tb.h }),
        fromShapeFrame(s, { x: tb.x, y: tb.y + tb.h }),
      ];
      const xs = corners.map((c) => c.x);
      const ys = corners.map((c) => c.y);
      r = unionRect(r, { x: Math.min(...xs), y: Math.min(...ys), w: Math.max(...xs) - Math.min(...xs), h: Math.max(...ys) - Math.min(...ys) });
    } else {
      r = unionRect(r, tb);
    }
  }
  if (s.kind === 'frame') {
    r = unionRect(r, expandRect(frameTag(s), 2));
  }
  return r;
}

export class SceneHitIndex {
  readonly components = new GridIndex<IndexedComponent>(DEFAULT_CELL);
  readonly wires = new GridIndex<IndexedWire>(DEFAULT_CELL);
  readonly junctions = new GridIndex<IndexedJunction>(DEFAULT_CELL);
  readonly shapes = new GridIndex<IndexedShape>(DEFAULT_CELL);
  readonly freeWireEnds = new GridIndex<IndexedFreeWireEnd>(DEFAULT_CELL);
  readonly maxJunctionRadius: number;

  private readonly doc: CircuitDoc;
  private readonly polys: Map<string, Point[]>;
  private wireLabelsGrid: GridIndex<IndexedWireLabel> | null = null;
  private hasWireLabels = false;

  constructor(doc: CircuitDoc, polys: Map<string, Point[]>) {
    this.doc = doc;
    this.polys = polys;
    let maxJR = doc.settings.junctionSize + 2;

    for (const it of Object.values(doc.items)) {
      if (it.hidden) continue;
      if (it.type === 'component') {
        const bounds = itemBounds(doc, it);
        if (bounds) this.components.insertRect(bounds, { item: it, bounds });
      } else if (it.type === 'junction') {
        const radius = (it.size ?? doc.settings.junctionSize) + 2;
        if (radius > maxJR) maxJR = radius;
        this.junctions.insertPoint(it.x, it.y, { item: it, radius });
      } else if (it.type === 'shape') {
        const bounds = shapeHitBounds(doc, it);
        if (bounds) this.shapes.insertRect(bounds, { item: it, bounds });
      } else if (it.type === 'wire') {
        const pts = polys.get(it.id);
        if (pts && pts.length >= 2) {
          const bounds = polylineBounds(pts);
          this.wires.insertRect(bounds, { id: it.id, item: it, pts, bounds });
        }
        if (!it.locked) {
          if (it.a.kind === 'free') this.freeWireEnds.insertPoint(it.a.x, it.a.y, { wire: it.id, end: 'a', pt: { x: it.a.x, y: it.a.y } });
          if (it.b.kind === 'free') this.freeWireEnds.insertPoint(it.b.x, it.b.y, { wire: it.id, end: 'b', pt: { x: it.b.x, y: it.b.y } });
        }
      }
    }
    this.maxJunctionRadius = maxJR;
  }

  /** Lazily indexes visible, unlocked wire net labels so `hitWireLabel` never scans or calls `measureRich` per frame. */
  hitWireLabel(p: Point): string | null {
    if (this.doc.settings.hideWireLabels) return null;
    if (!this.wireLabelsGrid) {
      const grid = new GridIndex<IndexedWireLabel>(DEFAULT_CELL);
      for (const it of Object.values(this.doc.items)) {
        if (it.type !== 'wire' || !it.label || it.labelHidden || it.hidden || it.locked) continue;
        const spot = wireLabelAt(it, this.polys.get(it.id) ?? [], wireStyle(this.doc, it).width);
        if (!spot) continue;
        const look = wireLabelLook(it);
        const m = measureRich(look.text, look.size, look.weight, look.st.font, look.st.italic);
        const x = spot.anchor === 'start' ? spot.x : spot.anchor === 'middle' ? spot.x - m.w / 2 : spot.x - m.w;
        const rect: Rect = { x, y: spot.y - look.size, w: m.w, h: look.size * 1.3 };
        grid.insertRect(rect, { id: it.id, rect });
        this.hasWireLabels = true;
      }
      this.wireLabelsGrid = grid;
    }
    if (!this.hasWireLabels) return null;
    const cands = this.wireLabelsGrid.queryPoint(p, 2);
    for (let i = 0; i < cands.length; i++) {
      if (pointInRect(p, cands[i].rect, 2)) return cands[i].id;
    }
    return null;
  }
}

const sceneIndexCache = new WeakMap<CircuitDoc, WeakMap<Map<string, Point[]>, SceneHitIndex>>();

/** Returns the lazily-built spatial hit index for `(doc, polys)`, cached by reference identity. */
export function getSceneHitIndex(doc: CircuitDoc, polys: Map<string, Point[]>): SceneHitIndex {
  let byPolys = sceneIndexCache.get(doc);
  if (!byPolys) {
    byPolys = new WeakMap();
    sceneIndexCache.set(doc, byPolys);
  }
  let idx = byPolys.get(polys);
  if (!idx) {
    idx = new SceneHitIndex(doc, polys);
    byPolys.set(polys, idx);
  }
  return idx;
}
