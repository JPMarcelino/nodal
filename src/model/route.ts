import { componentBounds, toWorld } from './geometry';
import { instanceSymbol } from './registry';
import type { CircuitDoc, Point, Rect } from './types';
import { wirePolyline } from './wires';

/**
 * Orthogonal wire router (Cadence "full" route method): finds the cheapest
 * horizontal/vertical path between two points that never crosses an instance
 * body, never touches a terminal it isn't meant to connect to, and stays off
 * existing wires. Cost = length + a penalty per bend, so a free L-shape always
 * wins and detours only appear when something is in the way.
 */

export interface RouteObstacles {
  /** Instance bodies (closed rectangles). */
  rects: Rect[];
  /** Terminals: pins of every instance. */
  pins: Point[];
  /** Existing wire vertices and junctions (passing through one would connect to it). */
  nodes: Point[];
  /** Existing horizontal wire runs, keyed by y. */
  hRuns: Map<number, [number, number][]>;
  /** Existing vertical wire runs, keyed by x. */
  vRuns: Map<number, [number, number][]>;
}

export interface RouteOptions {
  grid: number;
  /** Preferred axis of the first leg (the "posture"); only breaks ties. */
  hFirst: boolean;
  /** Outward direction of a pin the route starts on: the route leaves along it. */
  startDir?: Point;
  /** Outward direction of a pin the route ends on: the route arrives against it. */
  endDir?: Point;
  /** Direction of the leg drawn just before this one: the route never doubles back over it. */
  prevDir?: Point;
}

const EPS = 0.01;
const key = (v: number) => Math.round(v * 100) / 100;

/** Obstacles of a document, for routing new wires. */
export function routeObstacles(doc: CircuitDoc, excludeWires?: Set<string>): RouteObstacles {
  const rects: Rect[] = [];
  const pins: Point[] = [];
  const nodes: Point[] = [];
  const hRuns = new Map<number, [number, number][]>();
  const vRuns = new Map<number, [number, number][]>();
  const push = (m: Map<number, [number, number][]>, k: number, a: number, b: number) => {
    const list = m.get(key(k)) ?? [];
    list.push([Math.min(a, b), Math.max(a, b)]);
    m.set(key(k), list);
  };
  for (const it of Object.values(doc.items)) {
    if (it.hidden) continue;
    if (it.type === 'component') {
      const def = instanceSymbol(doc, it);
      rects.push(componentBounds(it, def));
      for (const p of def.ports) pins.push(toWorld(it, def, p.x, p.y));
    } else if (it.type === 'junction') nodes.push({ x: it.x, y: it.y });
    else if (it.type === 'wire') {
      const pts = wirePolyline(doc, it);
      if (excludeWires?.has(it.id)) {
        // excluded wires are about to be rerouted, so skip their runs/bends,
        // but keep their fixed free ends as obstacles so other rerouted wires don't short onto them
        if (it.a.kind === 'free' && pts.length) nodes.push(pts[0]);
        if (it.b.kind === 'free' && pts.length) nodes.push(pts[pts.length - 1]);
        continue;
      }
      for (let i = 0; i < pts.length; i++) {
        nodes.push(pts[i]);
        if (i === 0) continue;
        const a = pts[i - 1];
        const b = pts[i];
        if (Math.abs(a.y - b.y) < EPS) push(hRuns, a.y, a.x, b.x);
        else if (Math.abs(a.x - b.x) < EPS) push(vRuns, a.x, a.y, b.y);
      }
    }
  }
  return { rects, pins, nodes, hRuns, vRuns };
}

const inside = (p: Point, r: Rect) => p.x >= r.x - EPS && p.x <= r.x + r.w + EPS && p.y >= r.y - EPS && p.y <= r.y + r.h + EPS;
const strictlyInside = (p: Point, r: Rect) => p.x > r.x + EPS && p.x < r.x + r.w - EPS && p.y > r.y + EPS && p.y < r.y + r.h - EPS;
const near = (a: Point, b: Point) => Math.abs(a.x - b.x) < EPS && Math.abs(a.y - b.y) < EPS;

/** Sorted unique coordinates. */
function axis(values: number[]): number[] {
  const s = [...new Set(values.map(key))].sort((a, b) => a - b);
  return s;
}

const DIRS: Point[] = [
  { x: 1, y: 0 },
  { x: -1, y: 0 },
  { x: 0, y: 1 },
  { x: 0, y: -1 },
];
const dirIndex = (d?: Point) => (!d || (!d.x && !d.y) ? -1 : d.x > 0 ? 0 : d.x < 0 ? 1 : d.y > 0 ? 2 : 3);

const MAX_AXIS = 320;
const MAX_EXPAND = 250_000;

const SPOT_TOL = 0.5;

/**
 * Routes one orthogonal leg from `from` to `to`. Returns the full polyline
 * (both ends included, collinear points removed) or null when no clean route
 * exists in the search window.
 */
export function routeLeg(obs: RouteObstacles, from: Point, to: Point, opts: RouteOptions): Point[] | null {
  const g = Math.max(1, opts.grid);
  if (near(from, to)) return null;

  // instance bodies the route may start or end inside (a click on a body, not a pin) don't block it
  const sDir = dirIndex(opts.startDir);
  const eDir = dirIndex(opts.endDir);
  const rects = obs.rects.filter((r) => !((sDir < 0 && strictlyInside(from, r)) || (eDir < 0 && strictlyInside(to, r))));

  // search window: the two ends plus every body in the way, with room to go around
  let x1 = Math.min(from.x, to.x) - 4 * g;
  let x2 = Math.max(from.x, to.x) + 4 * g;
  let y1 = Math.min(from.y, to.y) - 4 * g;
  let y2 = Math.max(from.y, to.y) + 4 * g;
  for (let pass = 0; pass < 3; pass++) {
    for (const r of rects) {
      if (r.x > x2 || r.x + r.w < x1 || r.y > y2 || r.y + r.h < y1) continue;
      x1 = Math.min(x1, r.x - 2 * g);
      x2 = Math.max(x2, r.x + r.w + 2 * g);
      y1 = Math.min(y1, r.y - 2 * g);
      y2 = Math.max(y2, r.y + r.h + 2 * g);
    }
  }
  const winRects = rects.filter((r) => !(r.x > x2 || r.x + r.w < x1 || r.y > y2 || r.y + r.h < y1));
  const gridLine = (lo: number, hi: number, dim: 'x' | 'y') => {
    const first = Math.ceil(lo / g);
    const last = Math.floor((hi + EPS) / g);
    const ends = [from[dim], to[dim]];
    if (last - first <= MAX_AXIS) {
      return axis([...ends, ...Array.from({ length: last - first + 1 }, (_, i) => (first + i) * g)]);
    }
    // Long runs only need turning lanes near the terminals and obstacles.
    // Keep the search bounded even when the sheet spans millions of grid steps.
    const lanes = [first * g, last * g];
    const before = (v: number) => (Math.ceil((v - EPS) / g) - 1) * g;
    const after = (v: number) => (Math.floor((v + EPS) / g) + 1) * g;
    for (const v of [from[dim], to[dim]]) ends.push(before(v), after(v), before(v) - g, after(v) + g);
    for (const r of winRects) {
      lanes.push(before(r[dim]), after(r[dim] + (dim === 'x' ? r.w : r.h)));
    }
    const sorted = axis(lanes.filter(v => v >= lo && v <= hi));
    const stride = Math.ceil(sorted.length / (MAX_AXIS - ends.length));
    return axis([...ends, ...sorted.filter((_, i) => i % stride === 0 || i === sorted.length - 1)]);
  };
  const xs = gridLine(x1, x2, 'x');
  const ys = gridLine(y1, y2, 'y');
  const W = xs.length;
  const H = ys.length;
  const xi = new Map(xs.map((v, i) => [v, i]));
  const yi = new Map(ys.map((v, i) => [v, i]));
  const at = (i: number): Point => ({ x: xs[i % W], y: ys[Math.floor(i / W)] });
  const startCell = yi.get(key(from.y))! * W + xi.get(key(from.x))!;
  const endCell = yi.get(key(to.y))! * W + xi.get(key(to.x))!;

  // blocked cells: bodies (edges included) and every terminal / wire node that isn't an end of this route
  const blocked = new Uint8Array(W * H);
  // Check each step against just the bodies on its row or column. Include
  // narrow bodies even if there is no grid point inside them.
  const rows: Rect[][] = Array.from({ length: H }, () => []);
  const cols: Rect[][] = Array.from({ length: W }, () => []);
  for (const r of winRects) {
    let left = 0;
    while (left < W && xs[left] < r.x - EPS) left++;
    let right = left;
    while (right < W && xs[right] <= r.x + r.w + EPS) cols[right++].push(r);
    for (let j = 0; j < H; j++) {
      if (ys[j] < r.y - EPS || ys[j] > r.y + r.h + EPS) continue;
      rows[j].push(r);
      blocked.fill(1, j * W + left, j * W + right);
    }
  }
  // index unrelated pins/nodes in the window by rounded X/Y so off-grid spots are blocked along any step
  const spotsByX = new Map<number, Point[]>();
  const spotsByY = new Map<number, Point[]>();
  const addBucket = (m: Map<number, Point[]>, k: number, p: Point) => {
    const list = m.get(k);
    if (list) list.push(p);
    else m.set(k, [p]);
  };
  for (const p of [...obs.pins, ...obs.nodes]) {
    if (near(p, from) || near(p, to)) continue;
    if (p.x < x1 - SPOT_TOL || p.x > x2 + SPOT_TOL || p.y < y1 - SPOT_TOL || p.y > y2 + SPOT_TOL) continue;
    addBucket(spotsByX, Math.floor(p.x), p);
    addBucket(spotsByY, Math.floor(p.y), p);
    const i = xi.get(key(p.x));
    const j = yi.get(key(p.y));
    if (i !== undefined && j !== undefined) blocked[j * W + i] = 1;
  }
  const hitsSpot = (a: Point, b: Point, d: number): boolean => {
    if (d < 2) {
      const lo = Math.min(a.x, b.x) - SPOT_TOL;
      const hi = Math.max(a.x, b.x) + SPOT_TOL;
      const fy = Math.floor(a.y);
      for (let k = fy - 1; k <= fy + 1; k++) {
        const list = spotsByY.get(k);
        if (!list) continue;
        for (const p of list) if (Math.abs(p.y - a.y) < SPOT_TOL && p.x >= lo && p.x <= hi) return true;
      }
      return false;
    }
    const lo = Math.min(a.y, b.y) - SPOT_TOL;
    const hi = Math.max(a.y, b.y) + SPOT_TOL;
    const fx = Math.floor(a.x);
    for (let k = fx - 1; k <= fx + 1; k++) {
      const list = spotsByX.get(k);
      if (!list) continue;
      for (const p of list) if (Math.abs(p.x - a.x) < SPOT_TOL && p.y >= lo && p.y <= hi) return true;
    }
    return false;
  };
  const spotAt = (p: Point): boolean => {
    const fx = Math.floor(p.x);
    for (let k = fx - 1; k <= fx + 1; k++) {
      const list = spotsByX.get(k);
      if (!list) continue;
      for (const s of list) if (Math.abs(s.x - p.x) < SPOT_TOL && Math.abs(s.y - p.y) < SPOT_TOL) return true;
    }
    return false;
  };

  // a pin escapes only the body rect(s) that contain it, along its outward direction
  const startRects = new Set(winRects.filter((r) => inside(from, r)));
  const endRects = new Set(winRects.filter((r) => inside(to, r)));
  const startEscape = new Set<number>([startCell]);
  const endEscape = new Set<number>([endCell]);
  const escape = (cell: number, d: number, ownRects: Set<Rect>, corridor: Set<number>) => {
    blocked[cell] = 0;
    if (d < 0 || !ownRects.size) return;
    let c = cell;
    for (let k = 0; k < Math.max(W, H); k++) {
      const p = at(c);
      let inOwn = false;
      for (const r of ownRects) if (inside(p, r)) inOwn = true;
      if (!inOwn) break;
      if (k > 0 && (spotAt(p) || winRects.some((r) => !ownRects.has(r) && inside(p, r)))) break;
      blocked[c] = 0;
      corridor.add(c);
      const i = (c % W) + DIRS[d].x;
      const j = Math.floor(c / W) + DIRS[d].y;
      if (i < 0 || j < 0 || i >= W || j >= H) break;
      c = j * W + i;
    }
  };
  escape(startCell, sDir, startRects, startEscape);
  escape(endCell, eDir, endRects, endEscape);

  const reverse = (d: number) => d ^ 1;
  const onRun = (runs: [number, number][] | undefined, v: number) => !!runs && runs.some(([a, b]) => v > a + EPS && v < b - EPS);
  /** Extra cost of a step; Infinity when the step cuts through a body or unrelated pin/node. */
  const stepCost = (cA: number, cB: number, a: Point, b: Point, d: number) => {
    if (hitsSpot(a, b, d)) return Infinity;
    const xLo = Math.min(a.x, b.x);
    const xHi = Math.max(a.x, b.x);
    const yLo = Math.min(a.y, b.y);
    const yHi = Math.max(a.y, b.y);
    for (const r of d < 2 ? rows[Math.floor(cA / W)] : cols[cA % W]) {
      // A single step can span a whole body between two grid lines.
      const cuts =
        d < 2
          ? a.y >= r.y - EPS && a.y <= r.y + r.h + EPS && xHi > r.x + EPS && xLo < r.x + r.w - EPS
          : a.x >= r.x - EPS && a.x <= r.x + r.w + EPS && yHi > r.y + EPS && yLo < r.y + r.h - EPS;
      if (!cuts) continue;
      const escapingStart = startRects.has(r) && d === sDir && startEscape.has(cA);
      const enteringEnd = endRects.has(r) && d === reverse(eDir) && endEscape.has(cB);
      if (!escapingStart && !enteringEnd) return Infinity;
    }
    const mid = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
    const len = Math.abs(b.x - a.x) + Math.abs(b.y - a.y);
    // running along an existing wire would short onto it
    const overlap = d < 2 ? onRun(obs.hRuns.get(key(a.y)), mid.x) : onRun(obs.vRuns.get(key(a.x)), mid.y);
    return overlap ? len * 20 + 10 * g : len;
  };

  // An aligned pair can meet at a right angle to a lead. Prefer the
  // direct segment when it is clear, without allocating the search heap.
  if (!opts.prevDir && (from.x === to.x || from.y === to.y)) {
    const horizontal = from.y === to.y;
    const d = horizontal ? (from.x < to.x ? 0 : 1) : (from.y < to.y ? 2 : 3);
    const runs = horizontal ? obs.hRuns.get(key(from.y)) : obs.vRuns.get(key(from.x));
    const lo = horizontal ? Math.min(from.x, to.x) : Math.min(from.y, to.y);
    const hi = horizontal ? Math.max(from.x, to.x) : Math.max(from.y, to.y);
    if (!runs?.some(([a,b]) => a < hi && b > lo) && !hitsSpot(from, to, d)) {
      const blockedBody = winRects.some(r => {
        const axis = horizontal ? r.x : r.y;
        const span = horizontal ? r.w : r.h;
        const across = horizontal ? from.y - r.y : from.x - r.x;
        const depth = horizontal ? r.h : r.w;
        if (across < -EPS || across > depth + EPS || axis + span <= lo || axis >= hi) return false;
        // Only a terminal on its own outline can run along that edge.
        return (across > EPS && across < depth - EPS) || !(startRects.has(r) || endRects.has(r));
      });
      if (!blockedBody) return [from, to];
    }
  }

  const BEND = 2 * g;
  const POSTURE = 0.25 * g;
  const PIN_DIR = 3 * g;
  const pDir = dirIndex(opts.prevDir);

  const N = W * H * 4;
  const best = new Float64Array(N).fill(Infinity);
  const parent = new Int32Array(N).fill(-1);
  // a binary min-heap of states with their priorities kept alongside: re-pushing a state at a
  // better cost must not rewrite the priority of its stale copy already in the heap
  const heap: number[] = [];
  const heapF: number[] = [];
  const closed = new Uint8Array(N);
  // A remaining displacement across the current heading requires at least one bend.
  const hOf = (c: number, dir: number) => {
    const dx = Math.abs(xs[c % W] - to.x);
    const dy = Math.abs(ys[Math.floor(c / W)] - to.y);
    return dx + dy + ((dir < 2 ? dy : dx) > EPS ? BEND : 0);
  };
  const push = (s: number, f: number) => {
    heap.push(s);
    heapF.push(f);
    let i = heap.length - 1;
    while (i > 0) {
      const p = (i - 1) >> 1;
      if (heapF[p] <= f) break;
      heap[i] = heap[p];
      heapF[i] = heapF[p];
      i = p;
    }
    heap[i] = s;
    heapF[i] = f;
  };
  const pop = () => {
    const top = heap[0];
    const last = heap.pop()!;
    const f = heapF.pop()!;
    if (heap.length) {
      let i = 0;
      for (;;) {
        let c = 2 * i + 1;
        if (c >= heap.length) break;
        if (c + 1 < heap.length && heapF[c + 1] < heapF[c]) c++;
        if (heapF[c] >= f) break;
        heap[i] = heap[c];
        heapF[i] = heapF[c];
        i = c;
      }
      heap[i] = last;
      heapF[i] = f;
    }
    return top;
  };

  // first steps out of the start cell
  for (let d = 0; d < 4; d++) {
    if (d === reverse(pDir)) continue;
    const i = (startCell % W) + DIRS[d].x;
    const j = Math.floor(startCell / W) + DIRS[d].y;
    if (i < 0 || j < 0 || i >= W || j >= H) continue;
    const c = j * W + i;
    if (blocked[c] && c !== endCell) continue;
    let cost = stepCost(startCell, c, from, at(c), d);
    if (!isFinite(cost)) continue;
    if ((d < 2) !== opts.hFirst) cost += POSTURE;
    if (sDir >= 0 && d !== sDir) cost += PIN_DIR;
    const s = c * 4 + d;
    if (cost < best[s]) {
      best[s] = cost;
      parent[s] = -2;
      push(s, cost + hOf(c, d));
    }
  }

  let found = -1;
  let expanded = 0;
  while (heap.length) {
    const s = pop();
    const c = s >> 2;
    const d = s & 3;
    const gS = best[s];
    if (closed[s]) continue; // stale duplicate
    closed[s] = 1;
    if (c === endCell) {
      found = s;
      break;
    }
    if (++expanded > MAX_EXPAND) break;
    for (let nd = 0; nd < 4; nd++) {
      if (nd === reverse(d)) continue;
      const i = (c % W) + DIRS[nd].x;
      const j = Math.floor(c / W) + DIRS[nd].y;
      if (i < 0 || j < 0 || i >= W || j >= H) continue;
      const n = j * W + i;
      if (blocked[n] && n !== endCell) continue;
      let cost = stepCost(c, n, at(c), at(n), nd);
      if (!isFinite(cost)) continue;
      if (nd !== d) cost += BEND;
      if (n === endCell && eDir >= 0 && nd !== reverse(eDir)) cost += PIN_DIR;
      const ns = n * 4 + nd;
      const ng = gS + cost;
      if (ng < best[ns] - EPS) {
        best[ns] = ng;
        parent[ns] = s;
        push(ns, ng + hOf(n, nd));
      }
    }
  }
  if (found < 0) return null;

  const cells: Point[] = [];
  for (let s = found; s >= 0; s = parent[s]) cells.push(at(s >> 2));
  cells.push(from);
  cells.reverse();
  cells[cells.length - 1] = { ...to };
  // keep only the corners
  const out: Point[] = [cells[0]];
  for (let i = 1; i < cells.length - 1; i++) {
    const a = out[out.length - 1];
    const b = cells[i];
    const c = cells[i + 1];
    const collinear = (Math.abs(a.x - b.x) < EPS && Math.abs(b.x - c.x) < EPS) || (Math.abs(a.y - b.y) < EPS && Math.abs(b.y - c.y) < EPS);
    if (!collinear) out.push(b);
  }
  out.push(cells[cells.length - 1]);
  return out;
}
