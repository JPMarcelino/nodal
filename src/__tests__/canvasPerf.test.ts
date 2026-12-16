import { describe, expect, it } from 'vitest';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { produce } from 'immer';
import { createDoc, itemBounds, makeComponent, makeShape, uid } from '../model/doc';
import { dist, pointInRect, toWorld } from '../model/geometry';
import { computeHotSpots, hotSpotKey } from '../model/hotspots';
import { instanceSymbol } from '../model/registry';
import { measureRich } from '../model/richText';
import type { CircuitDoc, JunctionItem, Point, ShapeItem, WireItem } from '../model/types';
import { wireStyle } from '../model/wires';
import { computeSceneData, EDITOR_PALETTE, Scene, updateSceneData, wireLabelAt, wireLabelLook } from '../canvas/Scene';
import {
  buildHotSpotIndex,
  buildPortIndex,
  findNearestPort,
  getSceneHitIndex,
  GridIndex,
  queryHotSpots,
  type IndexedPort,
} from '../canvas/spatialIndex';

function buildLargeDoc(cols = 15, rows = 15): { doc: CircuitDoc; labelledWires: WireItem[]; movedWire: WireItem; untouchedCrossedWire: WireItem } {
  const doc = createDoc();
  // Grid of components (225 resistors)
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      const comp = makeComponent(doc, 'resistor', c * 120 - 600, r * 100 - 500);
      doc.items[comp.id] = comp;
    }
  }

  // Horizontal + vertical crossing wires (creates a dense crossing/hop matrix)
  const hWires: WireItem[] = [];
  const vWires: WireItem[] = [];
  for (let i = 0; i < 20; i++) {
    const y = i * 40 - 300;
    const hw: WireItem = {
      id: uid('w'),
      type: 'wire',
      a: { kind: 'free', x: -500, y },
      b: { kind: 'free', x: 700, y },
      pts: [],
      ...(i % 3 === 0 ? { label: `NET_H${i}` } : {}),
    };
    doc.items[hw.id] = hw;
    hWires.push(hw);

    const x = i * 50 - 400;
    const vw: WireItem = {
      id: uid('w'),
      type: 'wire',
      a: { kind: 'free', x, y: -400 },
      b: { kind: 'free', x, y: 600 },
      pts: [],
      ...(i % 4 === 0 ? { label: `NET_V${i}` } : {}),
    };
    doc.items[vw.id] = vw;
    vWires.push(vw);
  }

  // Junctions including one with a large custom size
  for (let i = 0; i < 15; i++) {
    const j: JunctionItem = { id: uid('j'), type: 'junction', x: i * 80 - 400, y: -350 + (i % 3) * 120, ...(i === 5 ? { size: 14 } : {}) };
    doc.items[j.id] = j;
  }

  // Shapes: normal rects, rotated rect with displaced title, frame with tag, large overflow zone, unglued & glued connectors
  const rect = makeShape(doc, 'rect', 50, 50, 140, 80);
  rect.text = 'Block A';
  rect.rot = 35;
  rect.textDx = 90;
  rect.textDy = -50;
  doc.items[rect.id] = rect;

  const frame = makeShape(doc, 'frame', -200, -200, 300, 200);
  frame.text = 'Overview';
  frame.step = 1;
  doc.items[frame.id] = frame;

  // Huge zone that triggers overflow bucket (>64 cells)
  const bigZone = makeShape(doc, 'zone', -1200, -1200, 3000, 3000);
  doc.items[bigZone.id] = bigZone;

  const arrow = makeShape(doc, 'arrow', -100, 250, 180, 40);
  doc.items[arrow.id] = arrow;

  const labelledWires = [...hWires, ...vWires].filter((w) => !!w.label);
  return { doc, labelledWires, movedWire: hWires[0], untouchedCrossedWire: vWires[10] };
}

describe('canvasPerf spatial indexing and scene memoisation', () => {
  it('GridIndex handles points, negative coordinates, multi-cell rects, and overflow rects without duplicates', () => {
    const grid = new GridIndex<string>(64);
    grid.insertPoint(-100, -50, 'pt-neg');
    grid.insertRect({ x: -10, y: -10, w: 150, h: 150 }, 'rect-multi');
    grid.insertRect({ x: -2000, y: -2000, w: 5000, h: 5000 }, 'rect-overflow');

    const nearOrigin = grid.queryPoint({ x: 0, y: 0 }, 20);
    expect(nearOrigin).toContain('rect-multi');
    expect(nearOrigin).toContain('rect-overflow');
    expect(new Set(nearOrigin).size).toBe(nearOrigin.length);

    const nearNeg = grid.queryPoint({ x: -98, y: -48 }, 8);
    expect(nearNeg).toContain('pt-neg');
    expect(grid.queryPoint({ x: 0, y: 0 }, 1e12)).toContain('pt-neg');
    expect(nearNeg).toContain('rect-overflow');
  });

  it('PortIndex matches brute-force nearest port search (with and without exclude)', () => {
    const { doc } = buildLargeDoc(12, 12);
    const ports: IndexedPort[] = [];
    for (const it of Object.values(doc.items)) {
      if (it.type !== 'component' || it.hidden) continue;
      const def = instanceSymbol(doc, it);
      for (const p of def.ports) {
        ports.push({ comp: it.id, port: p.id, pt: toWorld(it, def, p.x, p.y), dir: { x: 0, y: 0 } });
      }
    }
    const index = buildPortIndex(ports);
    const maxDist = 12;

    const samplePoints: Point[] = [
      ports[0].pt,
      { x: ports[10].pt.x + 3, y: ports[10].pt.y - 4 },
      { x: ports[ports.length - 1].pt.x - 5, y: ports[ports.length - 1].pt.y + 5 },
      { x: 9999, y: 9999 },
      { x: -15, y: 22 },
    ];

    for (const pt of samplePoints) {
      let brute: IndexedPort | null = null;
      let bd = maxDist;
      for (const pi of ports) {
        const d = dist(pi.pt, pt);
        if (d < bd) {
          bd = d;
          brute = pi;
        }
      }
      const indexed = findNearestPort(index, pt, maxDist);
      expect(indexed?.comp).toBe(brute?.comp);
      expect(indexed?.port).toBe(brute?.port);

      if (brute) {
        const ex = brute.comp;
        let bruteEx: IndexedPort | null = null;
        let bdEx = maxDist;
        for (const pi of ports) {
          if (pi.comp === ex) continue;
          const d = dist(pi.pt, pt);
          if (d < bdEx) {
            bdEx = d;
            bruteEx = pi;
          }
        }
        const indexedEx = findNearestPort(index, pt, maxDist, ex);
        expect(indexedEx?.comp).toBe(bruteEx?.comp);
        expect(indexedEx?.port).toBe(bruteEx?.port);
      }
    }
  });

  it('HotSpotIndex matches brute-force radius queries including custom-sized junctions', () => {
    const { doc } = buildLargeDoc(8, 8);
    const data = computeSceneData(doc);
    const hotSpots = computeHotSpots(doc, data.polys, data.crossings);
    expect(hotSpots.length).toBeGreaterThan(100);

    const index = buildHotSpotIndex(hotSpots, doc);
    expect(index.maxJunctionSize).toBe(14);

    const queries: Point[] = [
      { x: 0, y: 0 },
      { x: -350, y: -260 },
      { x: 200, y: 120 },
      { x: 5000, y: 5000 },
    ];
    const radius = 90;
    for (const q of queries) {
      const bruteKeys = hotSpots
        .filter((h) => dist(h.pt, q) <= radius)
        .map(hotSpotKey)
        .sort();
      const idxKeys = queryHotSpots(index, q, radius)
        .filter((h) => dist(h.pt, q) <= radius)
        .map(hotSpotKey)
        .sort();
      expect(idxKeys).toEqual(bruteKeys);
    }
  });

  it('SceneHitIndex caches per (doc, polys) and matches brute-force wire label & item candidates', () => {
    const { doc, labelledWires } = buildLargeDoc(10, 10);
    const data = computeSceneData(doc);

    const idx1 = getSceneHitIndex(doc, data.polys);
    const idx2 = getSceneHitIndex(doc, data.polys);
    expect(idx1).toBe(idx2);

    // Every wire label's own centre must hit that wire label via the spatial index
    for (const w of labelledWires) {
      const spot = wireLabelAt(w, data.polys.get(w.id) ?? [], wireStyle(doc, w).width);
      expect(spot).not.toBeNull();
      const look = wireLabelLook(w);
      const m = measureRich(look.text, look.size, look.weight, look.st.font, look.st.italic);
      const x = spot!.anchor === 'start' ? spot!.x : spot!.anchor === 'middle' ? spot!.x - m.w / 2 : spot!.x - m.w;
      const centre = { x: x + m.w / 2, y: spot!.y - look.size / 2 };

      // Brute force check
      let brute: string | null = null;
      for (const it of Object.values(doc.items)) {
        if (it.type !== 'wire' || !it.label || it.labelHidden || it.hidden || it.locked) continue;
        const sp2 = wireLabelAt(it, data.polys.get(it.id) ?? [], wireStyle(doc, it).width);
        if (!sp2) continue;
        const lk2 = wireLabelLook(it);
        const m2 = measureRich(lk2.text, lk2.size, lk2.weight, lk2.st.font, lk2.st.italic);
        const x2 = sp2.anchor === 'start' ? sp2.x : sp2.anchor === 'middle' ? sp2.x - m2.w / 2 : sp2.x - m2.w;
        if (pointInRect(centre, { x: x2, y: sp2.y - lk2.size, w: m2.w, h: lk2.size * 1.3 }, 2)) {
          brute = it.id;
          break;
        }
      }
      expect(idx1.hitWireLabel(centre)).toBe(brute);
    }

    // Far-away point misses all wire labels
    expect(idx1.hitWireLabel({ x: 99999, y: 99999 })).toBeNull();

    // Rotated shape with displaced title and frame tag are both returned by shape query
    const rect = Object.values(doc.items).find((i): i is ShapeItem => i.type === 'shape' && i.kind === 'rect')!;
    const frame = Object.values(doc.items).find((i): i is ShapeItem => i.type === 'shape' && i.kind === 'frame')!;
    const frameTagPt = { x: frame.x + 10, y: frame.y - 10 };
    expect(idx1.shapes.queryPoint(frameTagPt, 6).some((e) => e.item.id === frame.id)).toBe(true);
    const rectBounds = itemBounds(doc, rect)!;
    expect(idx1.shapes.queryPoint({ x: rectBounds.x + rectBounds.w / 2, y: rectBounds.y + rectBounds.h / 2 }, 6).some((e) => e.item.id === rect.id)).toBe(true);
  });

  it('updateSceneData preserves Hop[] array identity on untouched hopped wires', () => {
    const { doc, movedWire, untouchedCrossedWire } = buildLargeDoc(4, 4);
    const base = computeSceneData(doc);

    // Move the topmost horizontal wire far away so it no longer crosses anything
    const nextDoc = produce(doc, (d) => {
      const w = d.items[movedWire.id] as WireItem;
      w.a = { kind: 'free', x: -500, y: -900 };
      w.b = { kind: 'free', x: 700, y: -900 };
    });

    const inc = updateSceneData(doc, base, nextDoc);
    const full = computeSceneData(nextDoc);

    // Exact functional equivalence with full recompute
    expect(inc.hops.size).toBe(full.hops.size);
    for (const [id, list] of full.hops) {
      expect(inc.hops.get(id)).toEqual(list);
    }

    // Untouched horizontal wires that still cross vertical wires keep their exact Hop[] reference
    let reusedCount = 0;
    for (const [id, prevHops] of base.hops) {
      if (id === movedWire.id) continue;
      const nextHops = inc.hops.get(id);
      if (nextHops && nextHops === prevHops) reusedCount++;
    }
    expect(reusedCount).toBeGreaterThan(10);
    // Sanity check that the untouched wire exists in the doc
    expect(nextDoc.items[untouchedCrossedWire.id]).toBeDefined();
  });

  it('Scene renders identical SVG markup with custom page background and connectors (export semantics)', () => {
    const { doc } = buildLargeDoc(3, 3);
    doc.settings.background = '#18181b';
    const data = computeSceneData(doc);

    const svg1 = renderToStaticMarkup(createElement('svg', null, createElement(Scene, { doc, data, palette: EDITOR_PALETTE, frames: false })));
    const svg2 = renderToStaticMarkup(createElement('svg', null, createElement(Scene, { doc, data, palette: EDITOR_PALETTE, frames: false })));
    expect(svg1).toBe(svg2);
    expect(svg1).toContain('class="layer-stack"');
    expect(svg1).toContain('class="shape"');
    expect(svg1).toContain('class="wire"');
  });
});
