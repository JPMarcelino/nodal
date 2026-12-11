import { docBounds, itemBounds } from '../model/doc';
import { runErc, splitIgnored, type ErcIssue } from '../model/erc';
import { rectsIntersect, segmentIntersectsRect } from '../model/geometry';
import { computeNets, type Net } from '../model/netlist';
import { docPages, viewDoc } from '../model/pages';
import { instanceSymbol } from '../model/registry';
import type { CircuitDoc, ComponentItem, Endpoint, JunctionItem, Rect, ShapeItem, WireItem } from '../model/types';
import { portPosition, wirePolyline } from '../model/wires';
import { r1, xy } from './engine';

/**
 * Compact, agent-sized views of a circuit: parts with absolute pin positions
 * and the net each pin is on, nets as pin lists, the rules check, and layout
 * problems (overlapping parts, off-grid parts, loose wire ends, wires running
 * through part bodies). Coordinates are world px, y down.
 */

export const box = (b: Rect | null) => (b ? [r1(b.x), r1(b.y), r1(b.w), r1(b.h)] : null);

export function netIndex(nets: Net[]): Map<string, string> {
  const m = new Map<string, string>();
  for (const n of nets) for (const p of n.pins) m.set(`${p.comp}:${p.port}`, n.name);
  return m;
}

export function wireNets(nets: Net[]): Map<string, string> {
  const m = new Map<string, string>();
  for (const n of nets) for (const w of n.wires) m.set(w, n.name);
  return m;
}

const pinKey = (id: string, name: string) => (name && name !== id ? `${id}:${name}` : id);

/** A part: ref, symbol, value, centre, rotation, box and pins {"id[:name]": [x, y, net|null]}. */
export function partView(doc: CircuitDoc, c: ComponentItem, pinNets?: Map<string, string>) {
  const def = instanceSymbol(doc, c);
  const pins: Record<string, [number, number, string | null]> = {};
  for (const p of def.ports) {
    const pos = portPosition(doc, c, p.id);
    if (!pos) continue;
    pins[pinKey(p.id, p.name)] = [r1(pos.pt.x), r1(pos.pt.y), pinNets?.get(`${c.id}:${p.id}`) ?? null];
  }
  return {
    ref: c.ref,
    id: c.id,
    symbol: c.symbol,
    ...(c.value ? { value: c.value } : {}),
    at: [r1(c.x), r1(c.y)],
    ...(c.rot ? { rot: c.rot } : {}),
    ...(c.flipX ? { flip: true } : {}),
    box: box(itemBounds(doc, c)),
    pins,
  };
}

export function endpointText(doc: CircuitDoc, e: Endpoint): string {
  if (e.kind === 'port') {
    const c = doc.items[e.comp];
    if (c?.type !== 'component') return `${e.comp}.${e.port}`;
    const port = instanceSymbol(doc, c).ports.find((p) => p.id === e.port);
    return `${c.ref}.${port && port.name && port.name !== port.id ? port.name : e.port}`;
  }
  if (e.kind === 'junction') return `junction ${e.id}`;
  return `(${r1(e.x)},${r1(e.y)})`;
}

export function wireView(doc: CircuitDoc, w: WireItem, nets?: Map<string, string>) {
  return {
    id: w.id,
    from: endpointText(doc, w.a),
    to: endpointText(doc, w.b),
    ...(nets?.get(w.id) ? { net: nets.get(w.id) } : {}),
    ...(w.label ? { label: w.label } : {}),
    pts: wirePolyline(doc, w).map(xy),
  };
}

export function shapeView(doc: CircuitDoc, s: ShapeItem) {
  return { id: s.id, kind: s.kind, ...(s.text ? { text: s.text.length > 120 ? `${s.text.slice(0, 120)}…` : s.text } : {}), box: box(itemBounds(doc, s)) };
}

export function netsView(nets: Net[]): Record<string, string[]> {
  const out: Record<string, string[]> = {};
  for (const n of nets) out[n.name] = n.pins.map((p) => `${p.ref || p.comp}.${p.portName || p.port}`);
  return out;
}

export function ercIssues(doc: CircuitDoc) {
  const { active, ignored } = splitIgnored(runErc(doc), doc.settings.ercIgnored);
  return { active, ignored };
}

export function ercView(doc: CircuitDoc, issues: ErcIssue[]) {
  const name = (id: string) => {
    const it = doc.items[id];
    return it?.type === 'component' ? it.ref || id : id;
  };
  return issues.map((i) => ({
    sev: i.severity,
    rule: i.rule,
    msg: i.message,
    ...(i.at ? { at: xy(i.at) } : {}),
    items: i.items.slice(0, 8).map(name),
    key: i.key,
  }));
}

/** Layout problems on one page (the drawing, not the electrics). */
export function layoutIssues(doc: CircuitDoc, page: string) {
  const view = viewDoc(doc, page);
  const grid = view.settings.grid || 10;
  const items = Object.values(view.items).filter((i) => !i.hidden);
  const comps = items.filter((i): i is ComponentItem => i.type === 'component');
  const wires = items.filter((i): i is WireItem => i.type === 'wire');
  const junctions = items.filter((i): i is JunctionItem => i.type === 'junction');
  const shrink = (r: Rect, m: number): Rect => ({ x: r.x + m, y: r.y + m, w: Math.max(0, r.w - 2 * m), h: Math.max(0, r.h - 2 * m) });
  const boxes = comps.map((c) => ({ c, b: itemBounds(view, c) })).filter((x): x is { c: ComponentItem; b: Rect } => !!x.b);

  const overlaps: [string, string][] = [];
  for (let i = 0; i < boxes.length; i++) {
    const a = shrink(boxes[i].b, 3);
    if (a.w <= 0 || a.h <= 0) continue;
    for (let j = i + 1; j < boxes.length; j++) {
      const b = shrink(boxes[j].b, 3);
      if (b.w > 0 && b.h > 0 && rectsIntersect(a, b)) overlaps.push([boxes[i].c.ref || boxes[i].c.id, boxes[j].c.ref || boxes[j].c.id]);
    }
  }

  const off = (v: number) => Math.abs(v - Math.round(v / grid) * grid) > 0.25;
  const offGrid: string[] = [];
  for (const c of comps) if (off(c.x) || off(c.y)) offGrid.push(`${c.ref || c.id} at (${r1(c.x)},${r1(c.y)})`);
  for (const j of junctions) if (off(j.x) || off(j.y)) offGrid.push(`junction ${j.id} at (${r1(j.x)},${r1(j.y)})`);

  const looseEnds: string[] = [];
  const throughParts: string[] = [];
  for (const w of wires) {
    const pts = wirePolyline(view, w);
    if (w.a.kind === 'free' && pts.length) looseEnds.push(`${w.id} end a at (${r1(pts[0].x)},${r1(pts[0].y)})`);
    if (w.b.kind === 'free' && pts.length) looseEnds.push(`${w.id} end b at (${r1(pts[pts.length - 1].x)},${r1(pts[pts.length - 1].y)})`);
    const hit = new Set<string>();
    for (const { c, b } of boxes) {
      const def = instanceSymbol(view, c);
      // rails, labels and tiny parts are drawn onto wires on purpose
      if (def.prefix.startsWith('#') || b.w < 14 || b.h < 14) continue;
      const inner = shrink(b, 4);
      for (let i = 1; i < pts.length; i++) {
        if (segmentIntersectsRect(pts[i - 1], pts[i], inner)) {
          hit.add(c.ref || c.id);
          break;
        }
      }
    }
    if (hit.size) throughParts.push(`${w.id} (${endpointText(view, w.a)} → ${endpointText(view, w.b)}) crosses ${[...hit].join(', ')}`);
  }
  return { overlaps, offGrid, looseEnds, wiresThroughParts: throughParts };
}

export const issueCount = (l: ReturnType<typeof layoutIssues>) => l.overlaps.length + l.offGrid.length + l.looseEnds.length + l.wiresThroughParts.length;

export interface InspectOpts {
  page: string;
  /** brief: parts + nets + issues; full: also wires, junctions and shapes. */
  detail?: 'brief' | 'full';
  /** Only these items (ids). */
  only?: Set<string>;
}

/** The one-call overview of a page. */
export function inspect(doc: CircuitDoc, opts: InspectOpts) {
  const view = viewDoc(doc, opts.page);
  const nets = computeNets(doc);
  const pinNets = netIndex(nets);
  const wNets = wireNets(nets);
  const all = Object.values(view.items).filter((i) => !opts.only || opts.only.has(i.id));
  const comps = all.filter((i): i is ComponentItem => i.type === 'component');
  const wires = all.filter((i): i is WireItem => i.type === 'wire');
  const shapes = all.filter((i): i is ShapeItem => i.type === 'shape');
  const juncs = all.filter((i): i is JunctionItem => i.type === 'junction');
  const { active, ignored } = ercIssues(doc);
  const onPage = active.filter((i) => !i.items.length || i.items.some((id) => view.items[id]));
  const layout = layoutIssues(doc, opts.page);
  const pages = docPages(doc);
  const used = new Set(comps.map((c) => c.id));
  const pageNets = opts.only ? nets.filter((n) => n.pins.some((p) => used.has(p.comp))) : nets.filter((n) => n.pins.some((p) => view.items[p.comp]) || n.wires.some((w) => view.items[w]));
  return {
    name: doc.name,
    page: pages.length > 1 ? { id: opts.page, name: pages.find((p) => p.id === opts.page)?.name, of: pages.map((p) => p.name) } : undefined,
    grid: view.settings.grid,
    bounds: box(docBounds(view)),
    counts: { parts: comps.length, wires: wires.length, junctions: juncs.length, shapes: shapes.length, nets: pageNets.length },
    parts: comps.map((c) => partView(view, c, pinNets)),
    nets: netsView(pageNets),
    ...(opts.detail === 'full'
      ? {
          wires: wires.map((w) => wireView(view, w, wNets)),
          junctions: juncs.map((j) => ({ id: j.id, at: [r1(j.x), r1(j.y)] })),
          shapes: shapes.map((s) => shapeView(view, s)),
        }
      : shapes.length
        ? { shapes: shapes.map((s) => shapeView(view, s)) }
        : {}),
    erc: {
      errors: onPage.filter((i) => i.severity === 'error').length,
      warnings: onPage.filter((i) => i.severity === 'warning').length,
      ...(ignored.length ? { ignored: ignored.length } : {}),
      issues: ercView(doc, onPage),
    },
    layout,
  };
}

/** One-line health summary returned after every edit. */
export function healthSummary(doc: CircuitDoc, page: string) {
  const { active } = ercIssues(doc);
  const layout = layoutIssues(doc, page);
  const view = viewDoc(doc, page);
  const items = Object.values(view.items);
  return {
    parts: items.filter((i) => i.type === 'component').length,
    wires: items.filter((i) => i.type === 'wire').length,
    nets: computeNets(doc).length,
    erc: {
      errors: active.filter((i) => i.severity === 'error').length,
      warnings: active.filter((i) => i.severity === 'warning').length,
      top: active.slice(0, 5).map((i) => `${i.severity}: ${i.message}`),
    },
    layout: issueCount(layout) ? Object.fromEntries(Object.entries(layout).filter(([, v]) => v.length)) : 'clean',
  };
}
