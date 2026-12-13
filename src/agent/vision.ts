import { docBounds, itemBounds } from '../model/doc';
import { runErc, splitIgnored } from '../model/erc';
import { rectsIntersect, segmentIntersectsRect } from '../model/geometry';
import { computeNets } from '../model/netlist';
import { resolvePage, viewDoc } from '../model/pages';
import { instanceSymbol } from '../model/registry';
import type { CircuitDoc, ComponentItem, JunctionItem, Rect, WireItem } from '../model/types';
import { portPosition, wirePolyline } from '../model/wires';
import { S, sharedDoc } from '../store/store';

export { buildVisionOverlay, niceStep, type VisionOpts } from './overlay';

const r1 = (v: number) => Math.round(v * 100) / 100;

/**
 * Single-call spatial + electrical inspection for AI agents: combines bounds,
 * user viewport & selection, all parts with pin coordinates + nets, layout
 * quality checks (overlaps, off-grid items, dangling wires), and ERC results.
 */
export function inspectLayout(doc: CircuitDoc, page: string, includeErc = true) {
  const view = viewDoc(doc, page);
  const grid = view.settings.grid || 10;
  const nets = computeNets(doc);
  const items = Object.values(view.items).filter((i) => !i.hidden);
  const comps = items.filter((i): i is ComponentItem => i.type === 'component');
  const wires = items.filter((i): i is WireItem => i.type === 'wire');
  const junctions = items.filter((i): i is JunctionItem => i.type === 'junction');

  // Parts with pin positions and net names
  const partBoxes: { id: string; ref: string; box: Rect }[] = [];
  const parts = comps.map((c) => {
    const def = instanceSymbol(view, c);
    const b = itemBounds(view, c);
    if (b) partBoxes.push({ id: c.id, ref: c.ref, box: b });
    const pins = def.ports.map((p) => {
      const pos = portPosition(view, c, p.id)!;
      const net = nets.find((n) => n.pins.some((q) => q.comp === c.id && q.port === p.id));
      const side = pos.dir.x < 0 ? 'left' : pos.dir.x > 0 ? 'right' : pos.dir.y < 0 ? 'top' : 'bottom';
      return { id: p.id, name: p.name, x: r1(pos.pt.x), y: r1(pos.pt.y), side, net: net?.name ?? null };
    });
    return {
      id: c.id,
      ref: c.ref,
      symbol: c.symbol,
      value: c.value,
      x: r1(c.x),
      y: r1(c.y),
      rot: c.rot,
      ...(c.flipX ? { flipX: true } : {}),
      bounds: b ? { x: r1(b.x), y: r1(b.y), w: r1(b.w), h: r1(b.h) } : null,
      pins,
    };
  });

  // Detect overlapping component bounding boxes (shrunk slightly so touching edges don't false-positive)
  const overlaps: { a: string; b: string }[] = [];
  const shrink = (r: Rect, m: number): Rect => ({ x: r.x + m, y: r.y + m, w: Math.max(0, r.w - 2 * m), h: Math.max(0, r.h - 2 * m) });
  for (let i = 0; i < partBoxes.length; i++) {
    const ai = shrink(partBoxes[i].box, 3);
    if (ai.w <= 0 || ai.h <= 0) continue;
    for (let j = i + 1; j < partBoxes.length; j++) {
      const bj = shrink(partBoxes[j].box, 3);
      if (bj.w > 0 && bj.h > 0 && rectsIntersect(ai, bj)) {
        overlaps.push({ a: partBoxes[i].ref || partBoxes[i].id, b: partBoxes[j].ref || partBoxes[j].id });
      }
    }
  }

  // Detect off-grid components / junctions
  const isOff = (v: number) => Math.abs(v - Math.round(v / grid) * grid) > 0.25;
  const offGrid: { id: string; ref?: string; x: number; y: number }[] = [];
  for (const c of comps) {
    if (isOff(c.x) || isOff(c.y)) offGrid.push({ id: c.id, ref: c.ref, x: r1(c.x), y: r1(c.y) });
  }
  for (const j of junctions) {
    if (isOff(j.x) || isOff(j.y)) offGrid.push({ id: j.id, x: r1(j.x), y: r1(j.y) });
  }

  // Detect dangling free wire ends
  const danglingWires: { id: string; end: 'a' | 'b'; x: number; y: number }[] = [];
  for (const w of wires) {
    const pts = wirePolyline(view, w);
    if (w.a.kind === 'free' && pts[0]) danglingWires.push({ id: w.id, end: 'a', x: r1(pts[0].x), y: r1(pts[0].y) });
    if (w.b.kind === 'free' && pts.length) {
      const last = pts[pts.length - 1];
      danglingWires.push({ id: w.id, end: 'b', x: r1(last.x), y: r1(last.y) });
    }
  }

  // Wires drawn straight through a part's body (rails, labels and tiny parts sit on wires on purpose)
  const wiresThroughParts: { id: string; crosses: string[] }[] = [];
  const bodies = comps.flatMap((c) => {
    const b = itemBounds(view, c);
    if (!b || instanceSymbol(view, c).prefix.startsWith('#') || b.w < 14 || b.h < 14) return [];
    return [{ c, inner: shrink(b, 4) }];
  });
  for (const w of wires) {
    const pts = wirePolyline(view, w);
    const hit = bodies.filter(({ inner }) => pts.some((q, i) => i > 0 && segmentIntersectsRect(pts[i - 1], q, inner))).map(({ c }) => c.ref || c.id);
    if (hit.length) wiresThroughParts.push({ id: w.id, crosses: hit });
  }

  // User's live viewport & selection context
  const s = S();
  const userPage = resolvePage(sharedDoc(), s.page);
  const zoom = s.view.zoom || 1;
  const viewport: Rect = {
    x: r1(-s.view.x / zoom),
    y: r1(-s.view.y / zoom),
    w: r1(s.canvasSize.w / zoom),
    h: r1(s.canvasSize.h / zoom),
  };
  const userSelection = s.selection
    .map((id) => doc.items[id])
    .filter(Boolean)
    .map((it) => ({
      id: it.id,
      type: it.type,
      ...(it.type === 'component' ? { ref: it.ref, symbol: it.symbol, value: it.value } : {}),
      ...(it.type === 'wire' && it.label ? { label: it.label } : {}),
      ...(it.type === 'shape' && it.text ? { text: it.text.slice(0, 80) } : {}),
    }));

  const b = docBounds(view);
  const out: Record<string, unknown> = {
    page,
    grid,
    bounds: b ? { x: r1(b.x), y: r1(b.y), w: r1(b.w), h: r1(b.h) } : null,
    counts: { parts: comps.length, wires: wires.length, junctions: junctions.length, shapes: items.filter((i) => i.type === 'shape').length, nets: nets.length },
    userView: { page: userPage, samePage: userPage === page, zoom: r1(zoom), viewport, selection: userSelection },
    parts,
    layoutIssues: { overlaps, offGrid, danglingWires, wiresThroughParts },
  };

  if (includeErc) {
    const { active, ignored } = splitIgnored(runErc(doc), doc.settings.ercIgnored);
    const onPage = active.filter((i) => !i.items.length || i.items.some((id) => view.items[id]));
    out.erc = {
      errors: onPage.filter((i) => i.severity === 'error').length,
      warnings: onPage.filter((i) => i.severity === 'warning').length,
      ignored: ignored.length,
      issues: onPage,
    };
  }

  return out;
}
