import { produce } from 'immer';
import { describe, expect, it } from 'vitest';
import { createDoc, makeComponent, makeShape } from '../model/doc';
import { findTouches } from '../model/hotspots';
import { computeNets } from '../model/netlist';
import { cleanup, deleteWirePart, extractFragment, insertFragment, splitWire, translateDetached, translateItems } from '../model/ops';
import { planQuickAdd } from '../model/quickAdd';
import { settleEdit } from '../model/settle';
import { pageOf } from '../model/symbolPage';
import { compileSource, parseDraw, primsToDsl } from '../model/symbols/dsl';
import type { CircuitDoc, ComponentItem, Endpoint, Item, Point, ShapeItem, WireItem } from '../model/types';
import { moveWireSegment, reconnectWireEnd, resolveWireEndpoint } from '../model/wireCommit';
import { portPosition, wirePolyline } from '../model/wires';

// the store touches window / localStorage when it loads
const g = globalThis as unknown as Record<string, unknown>;
g.window ??= globalThis;
(g.window as Record<string, unknown>).addEventListener ??= () => {};
const mem = new Map<string, string>();
g.localStorage ??= { getItem: (k: string) => mem.get(k) ?? null, setItem: (k: string, v: string) => void mem.set(k, v), removeItem: (k: string) => void mem.delete(k) };

const F = (x: number, y: number): Endpoint => ({ kind: 'free', x, y });
const J = (id: string): Endpoint => ({ kind: 'junction', id });
const P = (comp: string, port: string): Endpoint => ({ kind: 'port', comp, port });
const wire = (id: string, a: Endpoint, b: Endpoint, pts: Point[] = [], extra: Partial<WireItem> = {}): WireItem => ({ id, type: 'wire', a, b, pts, ...extra });
const junction = (id: string, x: number, y: number, extra: Partial<Item> = {}): Item => ({ id, type: 'junction', x, y, ...extra }) as Item;

function docWith(items: Item[]): CircuitDoc {
  const d = createDoc();
  for (const it of items) d.items[it.id] = it;
  return d;
}
const wires = (d: CircuitDoc) => Object.values(d.items).filter((i): i is WireItem => i.type === 'wire');
const polysOf = (d: CircuitDoc) => new Map(wires(d).map((w) => [w.id, wirePolyline(d, w)]));
const resistor = (d: CircuitDoc, x: number, y: number, rot: 0 | 90 | 180 | 270 = 0) => {
  const c = makeComponent(d, 'resistor', x, y, rot);
  d.items[c.id] = c;
  return c;
};
const pinsOf = (d: CircuitDoc, c: ComponentItem) => ['1', '2'].map((p) => portPosition(d, c, p)!.pt);
/** Whether two pins of a part end up on one net (shorted). */
const shorted = (d: CircuitDoc, comp: string) => computeNets(d).some((n) => n.pins.filter((p) => p.comp === comp).length > 1);

/* ------------------------------------------------------------------ */
/* Model: touches, landed pins, settle                                 */
/* ------------------------------------------------------------------ */

describe('touches', () => {
  it('a two-way dot lying on a wire is not a touch (an unsoldered crossing stays apart)', () => {
    const d = docWith([junction('j', 100, 0), wire('a', F(0, 0), J('j')), wire('b', J('j'), F(100, 100)), wire('x', F(50, 0), F(200, 0))]);
    // the dot lies on x's run, but only joins a and b
    expect(findTouches(d, polysOf(d)).filter((t) => t.kind === 'dot')).toEqual([]);
  });

  it('a three-way dot lying on a wire still is', () => {
    const d = docWith([
      junction('j', 100, 0),
      wire('a', F(0, -50), J('j'), [{ x: 0, y: 0 }]),
      wire('b', J('j'), F(100, 100)),
      wire('c', J('j'), F(100, -100)),
      wire('x', F(50, 0), F(200, 0)),
    ]);
    expect(findTouches(d, polysOf(d)).filter((t) => t.kind === 'dot')).toHaveLength(1);
  });
});

describe('parts landing on wires', () => {
  it('a part dropped onto a free wire whose two ends both meet its pins is not shorted by it', () => {
    const prev = createDoc();
    const scratch = createDoc();
    const probe = resistor(scratch, 160, 100);
    const [p1, p2] = pinsOf(scratch, probe);
    // a wire running round below, its ends exactly where the pins will land
    prev.items.w = wire('w', F(p1.x, p1.y), F(p2.x, p2.y), [{ x: p1.x, y: p1.y + 60 }, { x: p2.x, y: p2.y + 60 }]);
    const next = produce(prev, (d) => void (d.items[probe.id] = probe));
    const out = settleEdit(prev, next);
    expect(shorted(out, probe.id)).toBe(false);
  });

  it('a turned part does not short itself on its own lead running across its other pin', () => {
    const prev = createDoc();
    const r = resistor(prev, 100, 100);
    const [p1, p2] = pinsOf(prev, r);
    // a lead from pin 2 heading right, far beyond both pins
    prev.items.lead = wire('lead', P(r.id, '2'), F(p2.x + 200, p2.y));
    expect(p1.y).toBe(p2.y);
    // turned half way round: pin 2 is now where pin 1 was, so its lead runs across pin 1
    const next = produce(prev, (d) => void ((d.items[r.id] as ComponentItem).rot = 180));
    const turned = next.items[r.id] as ComponentItem;
    expect(pinsOf(next, turned)[1]).toEqual(p1);
    const out = settleEdit(prev, next);
    // the settle records no piece running between the part's own pins (nothing is split onto pin 1)
    expect(wires(out)).toHaveLength(1);
    expect((out.items.lead as WireItem).b).toEqual(F(p2.x + 200, p2.y));
    // the lead is not left locked by the settle
    expect(wires(out).some((w) => w.locked)).toBe(false);
  });

  it('a wire dragged across a part still connects to both pins (as drawn)', () => {
    const prev = createDoc();
    const r = resistor(prev, 100, 100);
    const [p1] = pinsOf(prev, r);
    prev.items.w = wire('w', F(0, p1.y + 50), F(400, p1.y + 50));
    const next = produce(prev, (d) => void Object.assign(d.items.w, { a: F(0, p1.y), b: F(400, p1.y) }));
    expect(shorted(settleEdit(prev, next), r.id)).toBe(true);
  });
});

/* ------------------------------------------------------------------ */
/* Model: wire commits                                                 */
/* ------------------------------------------------------------------ */

describe('wire edits and locks', () => {
  it('a segment drag keeps a junction holding a locked wire in place', () => {
    const base = docWith([
      junction('j', 100, 0),
      wire('a', F(0, 0), J('j')),
      wire('b', J('j'), F(200, 0)),
      wire('c', J('j'), F(100, 100), [], { locked: true }),
    ]);
    const next = produce(base, (d) => void moveWireSegment(d as CircuitDoc, 'a', wirePolyline(base, base.items.a as WireItem), 0, 0, 40, base));
    expect(next.items.j).toMatchObject({ x: 100, y: 0 });
    // the dragged wire keeps its end on the dot through a stub
    expect(wirePolyline(next, next.items.a as WireItem).slice(-1)[0]).toEqual({ x: 100, y: 0 });
  });

  it('a segment drag carrying both junctions of a parallel wire moves that wire once, both ends together', () => {
    const base = docWith([
      junction('j1', 0, 0),
      junction('j2', 100, 0),
      wire('a', J('j1'), J('j2')),
      wire('par', J('j1'), J('j2'), [{ x: 0, y: -40 }, { x: 100, y: -40 }]),
      wire('l', F(-100, 0), J('j1')),
      wire('r', J('j2'), F(200, 0)),
    ]);
    const next = produce(base, (d) => void moveWireSegment(d as CircuitDoc, 'a', wirePolyline(base, base.items.a as WireItem), 0, 0, 20, base));
    expect(next.items.j1).toMatchObject({ x: 0, y: 20 });
    expect(next.items.j2).toMatchObject({ x: 100, y: 20 });
    const par = wirePolyline(next, next.items.par as WireItem);
    expect(par[0]).toEqual({ x: 0, y: 20 });
    expect(par[par.length - 1]).toEqual({ x: 100, y: 20 });
    for (let i = 1; i < par.length; i++) expect(par[i].x === par[i - 1].x || par[i].y === par[i - 1].y).toBe(true);
  });

  it('a locked wire is never reconnected or split onto at its end', () => {
    const d = docWith([wire('w', F(0, 0), F(100, 0), [], { locked: true })]);
    expect(reconnectWireEnd(d, 'w', 'b', { kind: 'grid', pt: { x: 100, y: 100 } })).toBe(false);
    expect(resolveWireEndpoint(d, { kind: 'wireEnd', wire: 'w', end: 'b', pt: { x: 100, y: 0 } })).toEqual(F(100, 0));
    expect((d.items.w as WireItem).b).toEqual(F(100, 0));
    expect(Object.values(d.items).some((i) => i.type === 'junction')).toBe(false);
  });
});

/* ------------------------------------------------------------------ */
/* Model: wire labels through splits, merges and deletes               */
/* ------------------------------------------------------------------ */

describe('wire names stay where they are drawn', () => {
  it('a split after the name rescales it onto the shorter first piece', () => {
    const d = docWith([wire('w', F(0, 0), F(400, 0), [], { label: 'N', labelAt: 0.25 })]);
    splitWire(d, 'w', 0, { x: 200, y: 0 });
    const w = d.items.w as WireItem;
    expect(w.label).toBe('N');
    expect(w.labelAt).toBeCloseTo(0.5);
  });

  it('joining two wires keeps the name on its spot (reversed half, length share)', () => {
    // n runs from the junction back to x=0 (reversed), name at 3/4 along it: x=25
    const d = docWith([junction('j', 100, 0), wire('n', J('j'), F(0, 0), [], { label: 'N', labelAt: 0.75 }), wire('m', J('j'), F(400, 0))]);
    cleanup(d);
    const all = wires(d);
    expect(all).toHaveLength(1);
    const w = all[0];
    const pts = wirePolyline(d, w);
    const len = 400;
    const spotX = pts[0].x + (pts[pts.length - 1].x - pts[0].x) * w.labelAt!;
    expect(Math.abs(pts[pts.length - 1].x - pts[0].x)).toBe(len);
    expect(spotX).toBeCloseTo(25);
  });

  it('deleting a middle segment hands the name to the half it is drawn on', () => {
    const d = docWith([wire('w', F(0, 0), F(300, 100), [{ x: 100, y: 0 }, { x: 100, y: 100 }], { label: 'N', labelAt: 0.9 })]);
    deleteWirePart(d, { wire: 'w', kind: 'segment', index: 1 });
    const named = wires(d).filter((w) => w.label === 'N');
    expect(named).toHaveLength(1);
    expect(named[0].id).not.toBe('w');
    // still drawn at x=260 on the far piece (100→300 at y=100)
    const pts = wirePolyline(d, named[0]);
    expect(pts[0].x + (pts[pts.length - 1].x - pts[0].x) * named[0].labelAt!).toBeCloseTo(260);
  });

  it('a locked wire keeps its nodes and segments', () => {
    const d = docWith([wire('w', F(0, 0), F(300, 100), [{ x: 100, y: 0 }, { x: 100, y: 100 }], { locked: true })]);
    const before = structuredClone(d.items.w);
    deleteWirePart(d, { wire: 'w', kind: 'segment', index: 1 });
    deleteWirePart(d, { wire: 'w', kind: 'node', index: 1 });
    expect(d.items.w).toEqual(before);
  });
});

/* ------------------------------------------------------------------ */
/* Model: moves, glue and fragments                                    */
/* ------------------------------------------------------------------ */

describe('moves keep glue to what moves along', () => {
  it('moving a whole group keeps a connector glued to a shape inside it', () => {
    const d = createDoc();
    const box = makeShape(d, 'rect', 0, 0, 40, 40);
    const out = makeShape(d, 'rect', 200, 0, 40, 40);
    const arrow = makeShape(d, 'arrow', 40, 20, 160, 0);
    arrow.from = { id: box.id, fx: 1, fy: 0.5 } as ShapeItem['from'];
    arrow.to = { id: out.id, fx: 0, fy: 0.5 } as ShapeItem['to'];
    for (const s of [box, arrow]) s.group = 'g';
    d.groups = { g: { id: 'g' } as CircuitDoc['groups'][string] };
    for (const s of [box, out, arrow]) d.items[s.id] = s;
    const next = produce(d, (dd) => void translateItems(d, dd as CircuitDoc, new Set([box.id, arrow.id]), 0, 100));
    const a = next.items[arrow.id] as ShapeItem;
    expect(a.from?.id).toBe(box.id);
    // glued to something outside the group: let go
    expect(a.to).toBeUndefined();
  });

  it('an Alt move does not cut wires off a locked part that stays put', () => {
    const d = createDoc();
    const r = resistor(d, 100, 100);
    r.locked = true;
    d.items.w = wire('w', P(r.id, '2'), F(400, 100));
    const next = produce(d, (dd) => void translateDetached(d, dd as CircuitDoc, new Set([r.id]), 0, 100));
    expect((next.items.w as WireItem).a).toEqual(P(r.id, '2'));
  });

  it('a copied callout whose part stayed behind points at the same spot, not at the original', () => {
    const d = createDoc();
    const r = resistor(d, 100, 100);
    const c = makeShape(d, 'callout', 200, 0, 24, 24);
    c.anchor = { id: r.id, dx: 5, dy: 5, x: 0, y: 0 };
    d.items[c.id] = c;
    const frag = extractFragment(d, new Set([c.id]));
    const fc = frag.items.find((i) => i.id === c.id) as ShapeItem;
    expect(fc.anchor?.id).toBeUndefined();
    const ids = insertFragment(d, frag, 20, 0);
    const copy = d.items[ids[0]] as ShapeItem;
    expect(copy.anchor?.id).toBeUndefined();
    // a hand-made fragment naming a target that is not copied lets go too
    const frag2 = { ...frag, items: [{ ...fc, anchor: { id: r.id, dx: 0, dy: 0, x: 7, y: 8 } }] };
    const ids2 = insertFragment(d, frag2, 0, 0);
    expect((d.items[ids2[0]] as ShapeItem).anchor).toEqual({ dx: 0, dy: 0, x: 7, y: 8 });
  });
});

describe('quick add', () => {
  it('routes the wire when its straight run would pass over a solder dot', () => {
    const d = createDoc();
    const r = resistor(d, 0, 0);
    const grid = d.settings.grid;
    const clear = planQuickAdd(d, r, { x: 1, y: 0 }, grid);
    expect(typeof clear).not.toBe('string');
    if (typeof clear === 'string') return;
    expect(clear.route).toBe(false);
    const mid = { x: (clear.from.pt.x + clear.to.pt.x) / 2, y: clear.from.pt.y };
    d.items.j = junction('j', Math.round(mid.x / grid) * grid, mid.y);
    const plan = planQuickAdd(d, r, { x: 1, y: 0 }, grid);
    if (typeof plan === 'string') return;
    expect(plan.route).toBe(true);
  });
});

/* ------------------------------------------------------------------ */
/* Symbol DSL and pages                                                */
/* ------------------------------------------------------------------ */

describe('symbol DSL', () => {
  it('keeps a ; inside text through a round trip', () => {
    const prims = parseDraw('L 0 0 10 0; T 5 5 8 m a\\;b; C 1 1 1');
    expect(prims.map((p) => (p.t === 'text' ? p.text : p.t))).toEqual(['line', 'a;b', 'circle']);
    const text = { t: 'text' as const, x: 1, y: 2, size: 8, anchor: 'middle' as const, text: 'a;b \\ c' };
    const back = parseDraw(primsToDsl([text, { t: 'circle', cx: 1, cy: 1, r: 1, fill: 'none' }]));
    expect(back[0]).toMatchObject({ t: 'text', text: 'a;b \\ c' });
    expect(back[1]).toMatchObject({ t: 'circle' });
  });

  it('still splits built-in style lines with text in them', () => {
    const prims = parseDraw('T 12 7 7 m R; T 12 37 7 m G; L 0 0 1 1');
    expect(prims.map((p) => (p.t === 'text' ? p.text : p.t))).toEqual(['R', 'G', 'line']);
  });

  it('takes CSS colour functions but nothing that could escape them', () => {
    expect(parseDraw('SC rgb(10, 20, 30)\nL 0 0 1 1')[0]).toMatchObject({ color: 'rgb(10, 20, 30)' });
    expect(parseDraw('FC oklch(70% 0.1 200)\nCF 0 0 1')[0]).toMatchObject({ fc: 'oklch(70% 0.1 200)' });
    expect(() => parseDraw('SC url(x)')).toThrow();
    expect(() => parseDraw('SC rgb(1,2,3)"onload')).toThrow();
    expect(() => parseDraw('SC red}')).toThrow();
  });

  it("a symbol page's nested symbols are saved without their own pages", () => {
    const d = createDoc();
    const inner = compileSource({ id: 'user-inner', name: 'Inner', category: 'My symbols', w: 40, h: 20, draw: 'L 0 10 40 10', ports: '1:0,10 2:40,10', prefix: 'U', value: '', fields: '', keywords: '' });
    expect(inner.source).toBeTruthy();
    d.symbols[inner.id] = inner;
    const c = makeComponent(d, inner.id, 0, 0);
    d.items[c.id] = c;
    const page = pageOf(d);
    expect(page.symbols[inner.id]).toBeTruthy();
    expect(page.symbols[inner.id].source).toBeUndefined();
    // the document's own copy is left as it was
    expect(d.symbols[inner.id].source).toBeTruthy();
  });
});

/* ------------------------------------------------------------------ */
/* Store, actions and commands                                         */
/* ------------------------------------------------------------------ */

async function setup() {
  const store = await import('../store/store');
  const A = await import('../store/actions');
  store.set({ doc: createDoc(), page: undefined, scope: undefined, selection: [], past: [], future: [], viewOnly: false, viewMode: false, placing: null, wirePart: null, symbolSession: null });
  return { ...store, A };
}

describe('store', () => {
  it('undo keeps only selected items on the page it ends up showing', async () => {
    const { S, set, mutate, undo, setPage } = await setup();
    const { addPage, docPages } = await import('../model/pages');
    const doc = createDoc();
    const p2 = addPage(doc, 'Two');
    const p1 = docPages(doc)[0].id;
    const a = makeShape(doc, 'rect', 0, 0, 20, 20);
    a.page = p1;
    doc.items[a.id] = a;
    set({ doc, page: p2, past: [], future: [], selection: [] });
    // an edit on page two, then a stray selection id from page one
    mutate((d) => {
      const b = makeShape(d as CircuitDoc, 'rect', 0, 0, 20, 20);
      d.items[b.id] = b;
    });
    setPage(p2);
    set({ selection: [a.id] });
    undo();
    expect(S().page).toBe(p2);
    expect(S().selection).toEqual([]);
  });

  it('a gesture cancelled at its end gives back a selection of items that are still there', async () => {
    const { S, set, beginGesture, gestureUpdate, endGesture } = await setup();
    beginGesture();
    let id = '';
    gestureUpdate((d) => {
      const s = makeShape(d as CircuitDoc, 'rect', 0, 0, 20, 20);
      d.items[s.id] = s;
      id = s.id;
    });
    set({ selection: [id] });
    endGesture(false);
    expect(S().selection).toEqual([]);
  });

  it('selecting a group leaves out its hidden members', async () => {
    const { S, set, select } = await setup();
    const doc = createDoc();
    const a = makeShape(doc, 'rect', 0, 0, 20, 20);
    const b = makeShape(doc, 'rect', 40, 0, 20, 20);
    a.group = b.group = 'g';
    b.hidden = true;
    doc.groups = { g: { id: 'g' } as CircuitDoc['groups'][string] };
    doc.items[a.id] = a;
    doc.items[b.id] = b;
    set({ doc });
    select([a.id]);
    expect(S().selection).toEqual([a.id]);
  });

  it('placing in View mode selects nothing and reports nothing placed', async () => {
    const { S, set, A } = await setup();
    set({ viewMode: true, selection: [] });
    expect(A.placeComponent('resistor', 0, 0)).toBe('');
    expect(A.addPresetShape('rect', { x: 0, y: 0 })).toBeNull();
    expect(S().selection).toEqual([]);
    expect(Object.keys(S().doc.items)).toHaveLength(0);
    set({ viewMode: false });
  });

  it('locking drops a picked wire node or segment', async () => {
    const { S, set, mutate, A } = await setup();
    mutate((d) => void (d.items.w = wire('w', F(0, 0), F(100, 0))));
    set({ selection: ['w'], wirePart: { wire: 'w', kind: 'segment', index: 0 } });
    A.toggleLock();
    expect(S().wirePart).toBeNull();
    // Delete with a stale part on a locked wire removes nothing
    set({ wirePart: { wire: 'w', kind: 'segment', index: 0 } });
    A.deleteSelection();
    expect(S().doc.items.w).toBeTruthy();
  });

  it('a symbol pin is not a symbol to edit', async () => {
    const { set, mutate, A } = await setup();
    const { PIN_SYMBOL } = await import('../model/symbols');
    let id = '';
    mutate((d) => {
      const c = makeComponent(d as CircuitDoc, PIN_SYMBOL, 0, 0);
      d.items[c.id] = c;
      id = c.id;
    });
    set({ selection: [id] });
    expect(A.symbolOfSelection()).toBeNull();
  });

  it('detaching callouts leaves locked ones alone', async () => {
    const { S, set, mutate, A } = await setup();
    let rid = '';
    let cid = '';
    mutate((d) => {
      const r = makeComponent(d as CircuitDoc, 'resistor', 100, 100);
      d.items[r.id] = r;
      const c = makeShape(d as CircuitDoc, 'callout', 200, 0, 24, 24);
      c.anchor = { id: r.id, dx: 0, dy: 0, x: 0, y: 0 };
      c.locked = true;
      d.items[c.id] = c;
      rid = r.id;
      cid = c.id;
    });
    set({ selection: [cid] });
    A.detachCallouts();
    expect((S().doc.items[cid] as ShapeItem).anchor?.id).toBe(rid);
  });
});

describe('commands', () => {
  it('guards edits that were missing from View mode and binds Shift+= to zoom in', async () => {
    await setup();
    const { COMMANDS, EDIT_COMMANDS } = await import('../store/commands');
    for (const id of ['insert.equation', 'view.gridStyle', 'symbols.new']) expect(EDIT_COMMANDS.has(id)).toBe(true);
    const zoom = COMMANDS.find((c) => c.id === 'view.zoomIn')!;
    expect(zoom.keys).toEqual(expect.arrayContaining(['Shift+=', 'Mod+Shift+=']));
    expect(zoom.cadence).toEqual(expect.arrayContaining(['Shift+=', 'Mod+Shift+=']));
  });

  it('no symbol from a selection while the symbol page is open', async () => {
    const { set } = await setup();
    const { COMMANDS } = await import('../store/commands');
    const cmd = COMMANDS.find((c) => c.id === 'symbols.fromSelection')!;
    set({ symbolSession: { stash: { doc: createDoc() } } as never });
    expect(cmd.when?.()).toBe(false);
    set({ symbolSession: null });
    expect(cmd.when?.()).toBe(true);
  });
});

describe('symbol editor', () => {
  it('does not open mid-drag', async () => {
    const { beginGesture, endGesture } = await setup();
    const { openSymbolEditor } = await import('../store/symbolSession');
    beginGesture();
    expect(openSymbolEditor()).toBe(false);
    endGesture(false);
  });

  it('a symbol that fails to build keeps the editor (and its work) open', async () => {
    const { S, set, mutate } = await setup();
    const { openSymbolEditor, saveSymbolEditor, closeSymbolEditor } = await import('../store/symbolSession');
    expect(openSymbolEditor()).toBe(true);
    mutate((d) => {
      const s = makeShape(d as CircuitDoc, 'ellipse', 20, 0, 40, 40);
      d.items[s.id] = s;
    });
    const sess = S().symbolSession!;
    set({ symbolSession: { ...sess, meta: { ...sess.meta, closed: 'NOT A COMMAND' } } });
    const err = saveSymbolEditor();
    expect(err).toBeTruthy();
    expect(S().symbolSession).not.toBeNull();
    closeSymbolEditor();
  });

  it('refuses to save in a view-only session', async () => {
    const { S, set } = await setup();
    const { openSymbolEditor, saveSymbolEditor, closeSymbolEditor } = await import('../store/symbolSession');
    expect(openSymbolEditor()).toBe(true);
    set({ viewOnly: true });
    expect(saveSymbolEditor()).toBeTruthy();
    expect(S().symbolSession).not.toBeNull();
    set({ viewOnly: false });
    closeSymbolEditor();
  });

  it('saving a symbol whose pin is gone lets go of the wire on it in the circuit', async () => {
    const { S, set, mutate } = await setup();
    const { openSymbolEditor, saveSymbolEditor } = await import('../store/symbolSession');
    const def = compileSource({ id: 'user-two', name: 'Two', category: 'My symbols', w: 40, h: 20, draw: 'L 0 10 40 10', ports: '1:0,10 2:40,10', prefix: 'U', value: '', fields: '', keywords: '' });
    let cid = '';
    mutate((d) => {
      d.symbols[def.id] = def;
      const c = makeComponent(d as CircuitDoc, def.id, 100, 100);
      d.items[c.id] = c;
      cid = c.id;
      d.items.w = wire('w', P(c.id, '2'), F(400, 100));
    });
    set({ selection: [] });
    expect(openSymbolEditor({ editing: def.id })).toBe(true);
    // drop pin 2 from the page
    const pin2 = Object.values(S().doc.items).find((i) => i.type === 'component' && (i.value === '2' || i.ref === '2'));
    expect(pin2).toBeTruthy();
    mutate((d) => void delete d.items[pin2!.id]);
    expect(saveSymbolEditor()).toBeNull();
    const w = S().doc.items.w as WireItem | undefined;
    // the wire no longer claims a pin that is not there
    if (w) expect(w.a.kind === 'port' && w.a.comp === cid && w.a.port === '2').toBe(false);
  });
});

describe('importing pictures', () => {
  it('reports nothing inserted when the edit is refused', async () => {
    const { set } = await setup();
    const { insertPictures } = await import('../io/imageImport');
    set({ viewMode: true });
    expect(insertPictures([{ src: 'data:image/png;base64,AAAA', w: 10, h: 10 }], { x: 0, y: 0 })).toEqual([]);
    set({ viewMode: false });
  });
});
