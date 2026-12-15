import { produce } from 'immer';
import { describe, expect, it } from 'vitest';
import { createDoc, makeComponent } from '../model/doc';
import { projectOnSegment, segmentIntersectsRect } from '../model/geometry';
import { computeNets } from '../model/netlist';
import { cleanup, flipItems, rotateItems, translateItems } from '../model/ops';
import { instanceSymbol } from '../model/registry';
import { routeLeg, routeObstacles } from '../model/route';
import { settleEdit } from '../model/settle';
import { compileSource } from '../model/symbols/dsl';
import type { CircuitDoc, ComponentItem, Endpoint, Item, Point, WireItem } from '../model/types';
import { moveWireSegment, resolveWireEndpoint } from '../model/wireCommit';
import { adjustWireForMove, endpointInfo, unfoldSelfOverlaps, wirePolyline } from '../model/wires';

const F = (x: number, y: number): Endpoint => ({ kind: 'free', x, y });
const J = (id: string): Endpoint => ({ kind: 'junction', id });
const P = (comp: string, port: string): Endpoint => ({ kind: 'port', comp, port });
const wire = (id: string, a: Endpoint, b: Endpoint, extra: Partial<WireItem> = {}): WireItem => ({ id, type: 'wire', a, b, pts: [], ...extra });

function docWith(items: Item[]): CircuitDoc {
  const d = createDoc();
  for (const it of items) d.items[it.id] = it;
  return d;
}
const wires = (d: CircuitDoc) => Object.values(d.items).filter((i): i is WireItem => i.type === 'wire');
const polyLen = (pts: Point[]) => pts.slice(1).reduce((n, p, i) => n + Math.hypot(p.x - pts[i].x, p.y - pts[i].y), 0);
const portsOf = (d: CircuitDoc, comp: string, port: string) => {
  const n = computeNets(d).find((x) => x.pins.some((p) => p.comp === comp && p.port === port))!;
  return n.pins.filter((p) => p.comp === comp).map((p) => p.port).sort();
};

function overlaps(a1: Point, a2: Point, b1: Point, b2: Point): number {
  const dx = a2.x - a1.x;
  const dy = a2.y - a1.y;
  const len = Math.hypot(dx, dy);
  if (len < 0.01) return 0;
  const cross = (p: Point) => Math.abs(dx * (p.y - a1.y) - dy * (p.x - a1.x)) / len;
  if (cross(b1) > 0.01 || cross(b2) > 0.01) return 0;
  const t = (p: Point) => ((p.x - a1.x) * dx + (p.y - a1.y) * dy) / (len * len);
  return Math.max(0, Math.min(1, Math.max(t(b1), t(b2))) - Math.max(0, Math.min(t(b1), t(b2)))) * len;
}

function addSymbol(d: CircuitDoc, id: string, w: number, h: number, ports: string) {
  const def = compileSource({ id, name: id, category: 'My symbols', w, h, draw: `L 0 ${h / 2} ${w} ${h / 2}`, ports, prefix: 'U', value: '', fields: '', keywords: '' });
  d.symbols[def.id] = def;
  return def;
}

describe('router pathing edge cases', () => {
  it('avoids unrelated off-grid pins instead of routing straight through them', () => {
    const d = createDoc();
    addSymbol(d, 'leadsup', 20, 20, '1:-20,-10 2:40,-10');
    const c = makeComponent(d, 'leadsup', 205, 125); // pins at (175,105), (235,105)
    d.items[c.id] = c;
    const obs = routeObstacles(d);
    const pts = routeLeg(obs, { x: 100, y: 105 }, { x: 300, y: 105 }, { grid: 10, hFirst: true })!;
    expect(pts).toBeTruthy();
    for (const pin of obs.pins) {
      expect(pts.slice(1).some((q, i) => projectOnSegment(pin, pts[i], q).d < 0.5)).toBe(false);
    }
  });

  it('escapes a pin located strictly inside its own component body', () => {
    const d = createDoc();
    addSymbol(d, 'inset', 80, 40, '1:20,20 2:60,20');
    const c = makeComponent(d, 'inset', 200, 100); // body 160..240 x 80..120; pin 2 at (220,100) pointing right
    d.items[c.id] = c;
    const obs = routeObstacles(d);
    const p2 = endpointInfo(d, P(c.id, '2'))!;
    const pts = routeLeg(obs, p2.pt, { x: 320, y: 100 }, { grid: 10, hFirst: true, startDir: p2.dir });
    expect(pts).toBeTruthy();
    expect(pts![0]).toEqual(p2.pt);
    expect(pts![pts!.length - 1]).toEqual({ x: 320, y: 100 });
  });

  it('never cuts backward through a narrow component body from an edge pin', () => {
    const obs = {
      rects: [{ x: 200, y: 90, w: 10, h: 20 }],
      pins: [{ x: 200, y: 100 }],
      nodes: [],
      hRuns: new Map<number, [number, number][]>(),
      vRuns: new Map<number, [number, number][]>(),
    };
    const pts = routeLeg(obs, { x: 200, y: 100 }, { x: 260, y: 100 }, { grid: 10, hFirst: true, startDir: { x: -1, y: 0 } })!;
    expect(pts).toBeTruthy();
    expect(pts[1].x).toBeLessThan(200);
    const inner = { x: 200.5, y: 90.5, w: 9, h: 19 };
    expect(pts.slice(1).some((q, i) => segmentIntersectsRect(pts[i], q, inner))).toBe(false);
  });

  it('returns null for coincident endpoints instead of a zero-length polyline', () => {
    expect(routeLeg(routeObstacles(createDoc()), { x: 50, y: 50 }, { x: 50, y: 50 }, { grid: 10, hFirst: true })).toBeNull();
  });
});

describe('conflict resolution & overlap metadata preservation', () => {
  it('preserves distinct net labels when one labelled wire is moved completely onto another', () => {
    const base = docWith([wire('A', F(0, 0), F(200, 0), { label: 'NET_A' }), wire('B', F(0, 20), F(200, 20), { label: 'NET_B' })]);
    const next = produce(base, (d) => translateItems(base, d as CircuitDoc, new Set(['B']), 0, -20));
    const out = settleEdit(base, next);
    expect(wires(out).map((w) => w.label).filter(Boolean)).toEqual(expect.arrayContaining(['NET_A', 'NET_B']));
  });

  it('transfers label when a labelled wire is absorbed into an unlabelled wire', () => {
    const base = docWith([wire('A', F(0, 0), F(200, 0)), wire('B', F(0, 20), F(200, 20), { label: 'SIG' })]);
    const next = produce(base, (d) => translateItems(base, d as CircuitDoc, new Set(['B']), 0, -20));
    const out = settleEdit(base, next);
    expect(wires(out)).toHaveLength(1);
    expect(wires(out)[0].label).toBe('SIG');
  });

  it('preserves style, hopLayer and group when a styled/grouped wire lands onto a plain wire', () => {
    const base = docWith([
      wire('A', F(0, 0), F(200, 0)),
      wire('B', F(0, 20), F(200, 20), { style: { color: '#ff0000', width: 5 }, hopLayer: 3, group: 'g1' }),
    ]);
    base.groups.g1 = { id: 'g1', name: 'G' };
    const next = produce(base, (d) => translateItems(base, d as CircuitDoc, new Set(['B']), 0, -20));
    const out = settleEdit(base, next);
    expect(wires(out).some((w) => w.style?.color === '#ff0000')).toBe(true);
    expect(wires(out).some((w) => w.hopLayer === 3)).toBe(true);
    expect(wires(out).some((w) => w.group === 'g1')).toBe(true);
  });

  it('does not leave stale label metadata on split continuation pieces after partial overlap', () => {
    const base = docWith([
      wire('A', F(100, 0), F(200, 0)),
      wire('B', F(0, 20), F(300, 20), { label: 'CLK', labelAt: 0.9, labelSide: 'below' }),
    ]);
    const next = produce(base, (d) => translateItems(base, d as CircuitDoc, new Set(['B']), 0, -20));
    const out = settleEdit(base, next);
    const labelled = wires(out).filter((w) => w.label === 'CLK');
    const unlabelled = wires(out).filter((w) => !w.label);
    expect(labelled).toHaveLength(1);
    for (const w of unlabelled) {
      expect(w.labelAt).toBeUndefined();
      expect(w.labelSide).toBeUndefined();
    }
  });
});

describe('dropping and moving parts on wires', () => {
  it('preserves a wire label when it sits between the two pins of a dropped resistor', () => {
    const base = docWith([wire('w', F(0, 100), F(400, 100), { label: 'SIG', labelAt: 0.375 })]);
    const r = makeComponent(base, 'resistor', 150, 100);
    const out = settleEdit(base, produce(base, (d) => void (d.items[r.id] = r)));
    expect(wires(out).map((w) => w.label).filter(Boolean)).toContain('SIG');
  });

  it('breaks the short when a resistor is dropped across a junction between its pins', () => {
    const base = docWith([
      { id: 'j', type: 'junction', x: 150, y: 100 },
      wire('w1', F(0, 100), J('j')),
      wire('w2', J('j'), F(400, 100)),
      wire('branch', J('j'), F(150, 0)),
    ]);
    const r = makeComponent(base, 'resistor', 150, 100);
    const out = settleEdit(base, produce(base, (d) => void (d.items[r.id] = r)));
    expect(portsOf(out, r.id, '1')).toEqual(['1']);
    expect(portsOf(out, r.id, '2')).toEqual(['2']);
  });

  it('breaks the short when a resistor is dropped with one pin stacked on another part pin and the other on its wire', () => {
    const base = createDoc();
    const r1 = makeComponent(base, 'resistor', 60, 100); // pin 2 at (100,100)
    const r2 = makeComponent(base, 'resistor', 340, 100); // pin 1 at (300,100)
    base.items[r1.id] = r1;
    base.items[r2.id] = r2;
    base.items.w = wire('w', P(r1.id, '2'), P(r2.id, '1'));
    const r3 = makeComponent(base, 'resistor', 140, 100); // pin 1 at (100,100) on r1.2, pin 2 at (180,100) on wire
    const out = settleEdit(base, produce(base, (d) => void (d.items[r3.id] = r3)));
    expect(portsOf(out, r3.id, '1')).toEqual(['1']);
    expect(portsOf(out, r3.id, '2')).toEqual(['2']);
  });

  it('collapses zero-length wires when a wired pin is dragged onto its neighbour pin', () => {
    const base = createDoc();
    const r1 = makeComponent(base, 'resistor', 200, 100);
    const r2 = makeComponent(base, 'resistor', 380, 100);
    base.items[r1.id] = r1;
    base.items[r2.id] = r2;
    base.items.w = wire('w', P(r1.id, '2'), P(r2.id, '1'));
    const next = produce(base, (d) => translateItems(base, d as CircuitDoc, new Set([r2.id]), -100, 0));
    const out = settleEdit(base, next);
    for (const w of wires(out)) expect(polyLen(wirePolyline(out, w))).toBeGreaterThan(0.01);
  });

  it('does not solder an own lead free end onto another pin of the same moved part', () => {
    const base = createDoc();
    const r = makeComponent(base, 'resistor', 200, 100); // pins at 160 and 240
    base.items[r.id] = r;
    // dangling lead from pin 1 ending at (320, 100)
    base.items.lead = wire('lead', P(r.id, '1'), F(320, 100), { pts: [{ x: 160, y: 140 }, { x: 320, y: 140 }] });
    // move resistor right by 80 so pin 2 (now 320,100) lands right on its own lead's free end
    const next = produce(base, (d) => translateItems(base, d as CircuitDoc, new Set([r.id]), 80, 0));
    const out = settleEdit(base, next);
    expect((out.items.lead as WireItem).b).toEqual(F(320, 100));
    expect((out.items.lead as WireItem).locked).toBeFalsy();
  });

  it('rotates a wired op-amp repeatedly without merging its + and - nets', () => {
    const d = createDoc();
    const c = makeComponent(d, 'opamp', 300, 200);
    d.items[c.id] = c;
    for (const p of ['-', '+'] as const) {
      const at = endpointInfo(d, P(c.id, p))!;
      d.items[`w_${p}`] = wire(`w_${p}`, P(c.id, p), F(at.pt.x + at.dir.x * 80, at.pt.y + at.dir.y * 80));
    }
    let cur = d;
    for (let k = 0; k < 4; k++) {
      const prev = cur;
      cur = settleEdit(prev, produce(prev, (draft) => rotateItems(draft as CircuitDoc, new Set([c.id]), 90)));
      expect(portsOf(cur, c.id, '-')).toEqual(['-']);
      expect(portsOf(cur, c.id, '+')).toEqual(['+']);
    }
  });
});

describe('wire segment drag, foldbacks, locks and target resolution', () => {
  it('collapses self-overlapping foldbacks when dragging a wire segment past an anchor', () => {
    const base = createDoc();
    const r = makeComponent(base, 'resistor', 200, 100);
    base.items[r.id] = r;
    base.items.w = wire('w', P(r.id, '2'), F(380, 100), {
      pts: [{ x: 300, y: 100 }, { x: 300, y: 80 }, { x: 340, y: 80 }, { x: 340, y: 100 }],
    });
    const full = wirePolyline(base, base.items.w as WireItem);
    const seg = full.findIndex((p, i) => i < full.length - 1 && p.x === 340 && full[i + 1].x === 340);
    const next = produce(base, (d) => {
      moveWireSegment(d as CircuitDoc, 'w', full, seg, -80, 0, base);
      cleanup(d as CircuitDoc);
    });
    const drawn = wirePolyline(next, next.items.w as WireItem);
    let worst = 0;
    for (let i = 0; i < drawn.length - 1; i++)
      for (let j = i + 2; j < drawn.length - 1; j++) worst = Math.max(worst, overlaps(drawn[i], drawn[i + 1], drawn[j], drawn[j + 1]));
    expect(worst).toBeLessThan(0.01);
  });

  it('preserves non-overlapping U-detours and closed loops in unfoldSelfOverlaps', () => {
    const detour = [{ x: 0, y: 0 }, { x: 40, y: 0 }, { x: 40, y: 40 }, { x: 80, y: 40 }, { x: 80, y: 0 }, { x: 120, y: 0 }];
    expect(unfoldSelfOverlaps(detour)).toEqual(detour);
    const loop = [{ x: 0, y: 0 }, { x: 100, y: 0 }, { x: 100, y: 100 }, { x: 0, y: 100 }, { x: 0, y: 0 }];
    expect(unfoldSelfOverlaps(loop)).toEqual(loop);
  });

  it('keeps an L-wire orthogonal when both ends move independently onto the same row', () => {
    const full = [{ x: 0, y: 0 }, { x: 100, y: 0 }, { x: 100, y: 80 }];
    const moved = adjustWireForMove(full, { x: 0, y: 80 }, { x: 40, y: 0 }, true);
    for (let i = 1; i < moved.length; i++) {
      expect(moved[i].x === moved[i - 1].x || moved[i].y === moved[i - 1].y).toBe(true);
    }
  });

  it('prefers the targeted wire id at a wire crossing in resolveWireEndpoint', () => {
    const d = docWith([
      wire('wH', F(0, 100), F(200, 100)),
      wire('wV', F(100, 0), F(100, 200)),
    ]);
    const ep = resolveWireEndpoint(d, { kind: 'wire', wire: 'wV', seg: 0, pt: { x: 100, y: 100 } });
    expect(ep.kind).toBe('junction');
    // wV should be split at the crossing, leaving wH untouched
    expect(wirePolyline(d, d.items.wH as WireItem)).toEqual([{ x: 0, y: 100 }, { x: 200, y: 100 }]);
    expect(wires(d)).toHaveLength(3);
  });

  it('cleanup does not delete locked zero-length wires or merge two locked wires at a junction', () => {
    const d = docWith([
      { id: 'j', type: 'junction', x: 100, y: 0 },
      wire('l1', F(0, 0), J('j'), { locked: true }),
      wire('l2', J('j'), F(200, 0), { locked: true }),
      wire('zero', F(50, 50), F(50, 50), { locked: true }),
    ]);
    cleanup(d);
    expect(d.items.l1).toBeTruthy();
    expect(d.items.l2).toBeTruthy();
    expect(d.items.j).toBeTruthy();
    expect(d.items.zero).toBeTruthy();
  });

  it('foldJunctionsAtPins does not rewrite a locked wire attached to a junction on a pin', () => {
    const d = createDoc();
    const r = makeComponent(d, 'resistor', 140, 100); // pin 1 at 100,100
    d.items[r.id] = r;
    d.items.j = { id: 'j', type: 'junction', x: 100, y: 100 };
    d.items.w1 = wire('w1', F(0, 100), J('j'), { locked: true });
    d.items.w2 = wire('w2', J('j'), F(100, 0));
    d.items.w3 = wire('w3', J('j'), F(100, 200));
    cleanup(d);
    expect(d.items.j).toBeTruthy();
    expect((d.items.w1 as WireItem).b).toEqual(J('j'));
  });
});

describe('randomized chaos fuzz invariants', () => {
  it('survives 60 random weird placements, moves, rotations, flips and segment drags with valid geometry', () => {
    let seed = 0x51a7c0de;
    const rand = () => ((seed = (seed * 1664525 + 1013904223) >>> 0) / 0x100000000);
    const pick = <T,>(arr: T[]) => arr[Math.floor(rand() * arr.length)];
    let doc = createDoc();
    const syms = ['resistor', 'capacitor', 'diode', 'opamp'];
    for (let i = 0; i < 6; i++) {
      const c = makeComponent(doc, syms[i % syms.length], 100 + (i % 3) * 140, 100 + Math.floor(i / 3) * 140);
      doc.items[c.id] = c;
    }
    const comps = () => Object.values(doc.items).filter((i): i is ComponentItem => i.type === 'component');
    for (let i = 0; i < 8; i++) {
      const a = pick(comps());
      const b = pick(comps());
      if (a.id === b.id) continue;
      const pa = pick(instanceSymbol(doc, a).ports).id;
      const pb = pick(instanceSymbol(doc, b).ports).id;
      const id = `w_${i}`;
      doc.items[id] = wire(id, P(a.id, pa), P(b.id, pb));
    }

    for (let step = 0; step < 60; step++) {
      const prev = doc;
      const op = Math.floor(rand() * 5);
      const next = produce(prev, (d) => {
        const draft = d as CircuitDoc;
        const cs = Object.values(draft.items).filter((i): i is ComponentItem => i.type === 'component');
        const ws = Object.values(draft.items).filter((i): i is WireItem => i.type === 'wire');
        if (op === 0 && cs.length) {
          const c = pick(cs);
          translateItems(prev, draft, new Set([c.id]), (Math.floor(rand() * 9) - 4) * 20, (Math.floor(rand() * 9) - 4) * 20);
        } else if (op === 1 && cs.length) {
          const c = pick(cs);
          rotateItems(draft, new Set([c.id]), rand() < 0.5 ? 90 : -90);
        } else if (op === 2 && cs.length) {
          const c = pick(cs);
          flipItems(draft, new Set([c.id]), rand() < 0.5 ? 'x' : 'y');
        } else if (op === 3 && ws.length) {
          const w = pick(ws);
          const full = wirePolyline(prev, prev.items[w.id] as WireItem);
          if (full.length >= 2) {
            const seg = Math.floor(rand() * (full.length - 1));
            moveWireSegment(draft, w.id, full, seg, (Math.floor(rand() * 7) - 3) * 20, (Math.floor(rand() * 7) - 3) * 20, prev);
          }
        } else if (op === 4 && cs.length < 10) {
          const c = makeComponent(draft, pick(syms), 80 + Math.floor(rand() * 18) * 20, 80 + Math.floor(rand() * 14) * 20);
          draft.items[c.id] = c;
        }
      });
      doc = settleEdit(prev, next);

      // Invariants after every chaotic edit:
      for (const w of wires(doc)) {
        const a = endpointInfo(doc, w.a);
        const b = endpointInfo(doc, w.b);
        expect(a, `dangling a on ${w.id} at step ${step}`).toBeTruthy();
        expect(b, `dangling b on ${w.id} at step ${step}`).toBeTruthy();
        const pts = wirePolyline(doc, w);
        expect(pts.length, `degenerate wire ${w.id} at step ${step}`).toBeGreaterThanOrEqual(2);
        expect(polyLen(pts), `zero-length wire ${w.id} at step ${step}`).toBeGreaterThan(0.01);
        for (const p of pts) {
          expect(Number.isFinite(p.x) && Number.isFinite(p.y)).toBe(true);
        }
      }
    }
  });
});
