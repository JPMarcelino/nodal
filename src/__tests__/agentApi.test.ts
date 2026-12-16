import { beforeEach, describe, expect, it } from 'vitest';

// the store touches window / localStorage when it loads
const g = globalThis as unknown as Record<string, unknown>;
g.window ??= globalThis;
(g.window as Record<string, unknown>).addEventListener ??= () => {};
g.localStorage ??= { getItem: () => null, setItem: () => {}, removeItem: () => {} };

const { createDoc } = await import('../model/doc');
const store = await import('../store/store');
const { runCall } = await import('../agent/run');
const { installGuard } = await import('../agent/guard');
const { A, setAgent } = await import('../agent/state');
const { clearSteps } = await import('../agent/tx');
const { default: catalog } = await import('../agent/catalog.json');
const { METHODS } = await import('../agent/api');
const { paramSchema, methodSchema, toolResult } = await import('../../agent-bridge/nodal-agent.mjs');

const { S, mutate, undo, beginGesture, gestureUpdate, endGesture } = store;

/** Runs a call and returns its result, failing the test on an error. */
async function call<T = Record<string, unknown>>(method: string, params: Record<string, unknown> = {}): Promise<T> {
  const r = await runCall(method, params);
  if (r.error) throw new Error(`${method}: ${r.error.code} ${r.error.message}`);
  return r.result as T;
}

beforeEach(() => {
  store.replaceDoc(createDoc('Test'));
  store.set({ viewOnly: false, viewMode: false });
  clearSteps();
  setAgent({ status: 'idle', owned: new Set(), page: undefined, guard: 'items', follow: false, log: [], cursor: null });
  installGuard();
});

describe('agent catalog', () => {
  it('has a handler for every method and a method for every handler', () => {
    const names = catalog.methods.map((m) => m.name).sort();
    expect(Object.keys(METHODS).sort()).toEqual(names);
    expect(new Set(names).size).toBe(names.length);
  });

  it('turns compact parameter specs into JSON schemas', () => {
    expect(paramSchema('number — centre')).toEqual({ type: 'number', description: 'centre' });
    expect(paramSchema('0|90|180|270')).toEqual({ type: 'number', enum: [0, 90, 180, 270] });
    expect(paramSchema('ortho|45|any')).toEqual({ type: 'string', enum: ['ortho', '45', 'any'] });
    expect(paramSchema('string[]')).toEqual({ type: 'array', items: { type: 'string' } });
    expect(paramSchema('any — doc')).toEqual({ description: 'doc' });
    const s = methodSchema({ params: { 'ids': 'string[]', 'page?': 'string' } });
    expect(s.required).toEqual(['ids']);
    for (const m of catalog.methods) expect(() => methodSchema(m as unknown as { params: Record<string, string> })).not.toThrow();
  });

  it('gives MCP an image for screenshots and an error flag for failures', () => {
    const img = toolResult({ result: { mime: 'image/png', base64: 'AAA', bounds: { x: 0 } } });
    expect(img.content[0]).toMatchObject({ type: 'image', mimeType: 'image/png', data: 'AAA' });
    expect(toolResult({ error: { code: 'x', message: 'y' } }).isError).toBe(true);
  });
});

describe('agent edits', () => {
  it('places parts, wires them by pin and reads the net back', async () => {
    await call('session.start', { name: 'Tester', goal: 'RC filter' });
    const r = await call<{ id: string; ref: string; pins: { id: string; x: number; y: number }[] }>('components.place', { symbol: 'resistor', x: 100, y: 100, value: '10k' });
    const c = await call<{ id: string; ref: string }>('components.place', { symbol: 'capacitor', x: 260, y: 160, rot: 90, value: '100n' });
    expect(r.ref).toBe('R1');
    expect(r.pins.length).toBe(2);
    const w = await call<{ id: string }>('wires.connect', { from: { ref: 'R1', port: '2' }, to: { ref: c.ref, port: 1 }, label: 'OUT' });
    const doc = S().doc;
    expect(doc.items[w.id]).toMatchObject({ type: 'wire', label: 'OUT', a: { kind: 'port', comp: r.id }, b: { kind: 'port', comp: c.id } });
    const net = await call<{ name: string; pins: string[] }>('nets.of', { comp: 'R1', port: '2' });
    expect(net.pins.sort()).toEqual(['C1.1', 'R1.2'].sort());
    // the user's selection, tool and undo stack are untouched
    expect(S().selection).toEqual([]);
    expect(S().past.length).toBe(0);
    expect(A().owned.has(r.id) && A().owned.has(w.id)).toBe(true);
  });

  it('runs a batch as one step, with references to earlier results', async () => {
    const res = await call<{ results: { id: string }[] }>('batch', {
      label: 'divider',
      calls: [
        { method: 'components.place', params: { symbol: 'resistor', x: 0, y: 0 } },
        { method: 'components.place', params: { symbol: 'resistor', x: 0, y: 120, rot: 90 } },
        { method: 'wires.connect', params: { from: { comp: '$0.id', port: '2' }, to: { comp: '$1.id', port: '1' } } },
      ],
    });
    expect(res.results).toHaveLength(3);
    expect(S().doc.items[res.results[2].id]?.type).toBe('wire');
    expect((await call<unknown[]>('history.steps')).length).toBe(1);
  });

  it('rolls a failing batch back completely', async () => {
    const r = await runCall('batch', { calls: [{ method: 'components.place', params: { symbol: 'resistor', x: 0, y: 0 } }, { method: 'items.delete', params: { ids: ['nope'] } }] });
    expect(r.error?.message).toMatch(/calls\[1\]/);
    expect(Object.keys(S().doc.items)).toHaveLength(0);
  });

  it('keeps its own undo apart from the user’s', async () => {
    const { id } = await call<{ id: string }>('components.place', { symbol: 'resistor', x: 0, y: 0 });
    // the user's own edit, then the user's undo: the agent's part stays
    mutate((d) => void (d.name = 'Renamed by user'));
    undo();
    expect(S().doc.items[id]).toBeTruthy();
    await call('history.undo');
    expect(S().doc.items[id]).toBeUndefined();
    await call('history.redo');
    expect(S().doc.items[id]).toBeTruthy();
  });

  it('refuses to undo over the user’s later change unless forced', async () => {
    setAgent({ guard: 'off' });
    const { id } = await call<{ id: string }>('components.place', { symbol: 'resistor', x: 0, y: 0 });
    mutate((d) => void ((d.items[id] as { value: string }).value = '1M'));
    const r = await runCall('history.undo');
    expect(r.error?.code).toBe('conflict');
    await call('history.undo', { force: true });
    expect(S().doc.items[id]).toBeUndefined();
  });

  it('works on its own page without moving the user', async () => {
    const pg = await call<{ id: string }>('pages.add', { name: 'Power' });
    await call('session.setPage', { page: 'power' });
    const { id } = await call<{ id: string }>('components.place', { symbol: 'resistor', x: 0, y: 0 });
    expect(S().doc.items[id].page).toBe(pg.id);
    expect(store.activePage()).not.toBe(pg.id);
    const listed = await call<{ id: string; agentPage: boolean }[]>('pages.list');
    expect(listed.find((p) => p.id === pg.id)?.agentPage).toBe(true);
  });

  it('updates, moves, styles and deletes by id or reference', async () => {
    const { id } = await call<{ id: string }>('components.place', { symbol: 'resistor', x: 0, y: 0 });
    await call('items.update', { ids: ['R1'], patch: { value: '47k', props: {} } });
    await call('items.move', { ids: [id], dx: 20, dy: 10 });
    await call('items.style', { ids: [id], look: { line: '#ff0000' } });
    const it = S().doc.items[id] as { value: string; x: number; y: number; color?: string };
    expect(it).toMatchObject({ value: '47k', x: 20, y: 10, color: '#ff0000' });
    await call('items.delete', { ids: ['R1'] });
    expect(S().doc.items[id]).toBeUndefined();
  });

  it('adds shapes, connectors and notes', async () => {
    const a = await call<{ id: string }>('shapes.add', { kind: 'rect', x: 0, y: 0, w: 100, h: 60, text: 'Input' });
    const b = await call<{ id: string }>('shapes.add', { kind: 'ellipse', x: 300, y: 0, w: 80, h: 80 });
    const arrow = await call<{ id: string }>('shapes.connect', { from: a.id, to: b.id });
    expect(S().doc.items[arrow.id]).toMatchObject({ kind: 'arrow', from: { id: a.id }, to: { id: b.id } });
    const poly = await call<{ id: string }>('shapes.add', { kind: 'polygon', points: [{ x: 0, y: 0 }, { x: 40, y: 0 }, { x: 20, y: 30 }] });
    expect((S().doc.items[poly.id] as { poly: number[] }).poly).toHaveLength(6);
    const note = await call<{ id: string }>('shapes.note', { ids: [a.id], text: 'Signal enters here' });
    expect(S().doc.items[note.id]).toMatchObject({ kind: 'callout', text: 'Signal enters here' });
  });

  it('creates a custom symbol from DSL and places it', async () => {
    const s = await call<{ id: string; pins: unknown[] }>('symbols.create', { name: 'Box', w: 40, h: 40, draw: 'R 0 0 40 40', ports: 'in:0,20 out:40,20', saveToLibrary: false });
    expect(s.pins).toHaveLength(2);
    const p = await call<{ pins: { name: string }[] }>('components.place', { symbol: s.id, x: 0, y: 0 });
    expect(p.pins.map((q) => q.name)).toEqual(['in', 'out']);
  });

  it('copies items out as a template and back in', async () => {
    await call('components.place', { symbol: 'resistor', x: 0, y: 0 });
    await call('components.place', { symbol: 'resistor', x: 200, y: 0 });
    await call('wires.connect', { from: { ref: 'R1', port: '2' }, to: { ref: 'R2', port: '1' } });
    const all = Object.keys(S().doc.items);
    const tpl = await call('items.template', { ids: all });
    const back = await call<{ ids: string[] }>('doc.insert', { doc: tpl, dy: 200 });
    expect(back.ids.length).toBe(all.length);
    expect(Object.keys(S().doc.items).length).toBe(all.length * 2);
  });

  it('cuts a wire segment and turns a box into a path', async () => {
    const w = await call<{ id: string }>('wires.path', { points: [{ x: 0, y: 0 }, { x: 100, y: 0 }, { x: 100, y: 100 }, { x: 200, y: 100 }] });
    await call('wires.deletePart', { id: w.id, kind: 'segment', index: 1 });
    expect(Object.values(S().doc.items).filter((i) => i.type === 'wire')).toHaveLength(2);
    const r = await call<{ id: string }>('shapes.add', { kind: 'rect', x: 0, y: 0, w: 50, h: 50 });
    await call('shapes.toPath', { ids: [r.id] });
    expect(S().doc.items[r.id]).toMatchObject({ kind: 'polygon' });
  });

  it('reports errors with codes', async () => {
    expect((await runCall('nope.nope')).error?.code).toBe('unknown_method');
    expect((await runCall('components.place', { symbol: 'no-such-symbol', x: 0, y: 0 })).error?.code).toBe('not_found');
    expect((await runCall('wires.connect', { from: { ref: 'R9', port: 1 }, to: { x: 0, y: 0 } })).error?.code).toBe('not_found');
  });

  it('respects a read-only app', async () => {
    store.set({ viewMode: true });
    expect((await runCall('components.place', { symbol: 'resistor', x: 0, y: 0 })).error?.code).toBe('read_only');
    // reading still works
    expect((await runCall('doc.summary')).error).toBeUndefined();
  });
});

describe('the guard', () => {
  it('keeps the user’s edits off the agent’s items while it works', async () => {
    await call('session.start', { name: 'Tester' });
    const { id } = await call<{ id: string }>('components.place', { symbol: 'resistor', x: 0, y: 0 });
    expect(mutate((d) => void ((d.items[id] as { value: string }).value = 'user'))).toBe(false);
    expect((S().doc.items[id] as { value: string }).value).not.toBe('user');
    // other edits are fine
    expect(mutate((d) => void (d.name = 'mine'))).toBe(true);
    // a drag of the agent's part is held back, and dropped on release
    beginGesture();
    gestureUpdate((d) => void ((d.items[id] as { x: number }).x = 500));
    endGesture();
    expect((S().doc.items[id] as { x: number }).x).toBe(0);
    // done lifts it
    await call('session.done', { summary: 'ok' });
    expect(mutate((d) => void ((d.items[id] as { value: string }).value = 'user'))).toBe(true);
  });

  it('locks the whole circuit in "all" mode and nothing when off', async () => {
    await call('session.start');
    setAgent({ guard: 'all' });
    expect(mutate((d) => void (d.name = 'x'))).toBe(false);
    setAgent({ guard: 'off' });
    expect(mutate((d) => void (d.name = 'x'))).toBe(true);
  });
});

describe('agent setup', () => {
  it('gives PowerShell steps on Windows and shell steps elsewhere', async () => {
    const { agentSetupPrompt, setupSteps } = await import('../agent/setup');
    const win = setupSteps('windows');
    expect(win.download).toMatch(/^iwr https:\/\/jpmarcelino\.github\.io\/nodal\/nodal-agent\.mjs -OutFile "\$env:USERPROFILE\\nodal-agent\.mjs"$/);
    expect(win.run).toBe('Start-Process node -ArgumentList "$env:USERPROFILE\\nodal-agent.mjs" -WindowStyle Hidden');
    expect(setupSteps('unix').download).toBe('curl -fsSL https://jpmarcelino.github.io/nodal/nodal-agent.mjs -o ~/nodal-agent.mjs');
    setAgent({ url: 'ws://127.0.0.1:5000/app' });
    expect(setupSteps('windows').call).toBe('node "$env:USERPROFILE\\nodal-agent.mjs" --port 5000 call');
    expect(agentSetupPrompt('windows')).toContain('http://127.0.0.1:5000/rpc');
    setAgent({ url: 'ws://127.0.0.1:47821/app' });
  });
});

describe('agent vision and presence', () => {
  it('doc.inspect returns parts with pin coords, layout issues, user view, and ERC in one call', async () => {
    await call('components.place', { symbol: 'resistor', ref: 'R1', value: '10k', x: 100, y: 100 });
    await call('components.place', { symbol: 'resistor', ref: 'R2', value: '10k', x: 103, y: 102 }); // overlapping + off-grid
    const report = await call<{
      parts: { ref: string; pins: { id: string; x: number; y: number }[] }[];
      layoutIssues: { overlaps: { a: string; b: string }[]; offGrid: { ref?: string }[] };
      userView: { viewport: { w: number; h: number }; selection: unknown[] };
      erc: { errors: number; warnings: number };
    }>('doc.inspect', { includeErc: true });
    expect(report.parts).toHaveLength(2);
    expect(report.parts[0].pins.length).toBeGreaterThanOrEqual(2);
    expect(report.layoutIssues.overlaps.length).toBe(1);
    expect(report.layoutIssues.offGrid.some((o) => o.ref === 'R2')).toBe(true);
    expect(report.userView.viewport).toBeDefined();
    expect(report.erc).toBeDefined();
  });

  it('buildVisionOverlay renders coordinate grid rulers and pin/component annotations', async () => {
    const { buildVisionOverlay } = await import('../agent/vision');
    await call('components.place', { symbol: 'resistor', ref: 'R1', x: 100, y: 100 });
    const svg = buildVisionOverlay(S().doc, { x: 0, y: 0, w: 300, h: 200 }, { grid: true, annotate: true, theme: 'dark' });
    expect(svg).toContain('agent-vision-grid');
    expect(svg).toContain('agent-vision-annotate');
    expect(svg).toContain('R1 (100,100)');
  });

  it('tracks typed flash (added vs wires), motion trail, and live action chip for visual presence', async () => {
    await call('session.start', { name: 'Claude', goal: 'Build divider' });
    const r1 = await call<{ id: string }>('components.place', { symbol: 'resistor', ref: 'R1', x: 100, y: 100 });
    expect(A().flash?.added).toContain(r1.id);
    expect(A().action?.text).toContain('R1');
    await call<{ id: string }>('components.place', { symbol: 'resistor', ref: 'R2', x: 300, y: 100 });
    expect(A().prevCursor).toBeTruthy();
    const w = await call<{ id: string }>('wires.connect', { from: { ref: 'R1', port: '2' }, to: { ref: 'R2', port: '1' } });
    expect(A().flash?.wires).toContain(w.id);
  });
});

describe('agent api upgrades', () => {
  it('reads "R1.2" pin shorthand in wires.connect, nets.of and wires.unsolder', async () => {
    await call('components.place', { symbol: 'resistor', x: 100, y: 100 });
    await call('components.place', { symbol: 'resistor', x: 260, y: 100 });
    const w = await call<{ id: string }>('wires.connect', { from: 'R1.2', to: 'r2.1' });
    expect(S().doc.items[w.id]?.type).toBe('wire');
    const net = await call<{ pins: string[] }>('nets.of', { pin: 'R2.1' });
    expect(net.pins.sort()).toEqual(['R1.2', 'R2.1']);
    await call('wires.unsolder', { pin: 'R1.2' });
    const after = await call<{ pins: string[] } | null>('nets.of', { pin: 'R1.2' });
    expect(after?.pins ?? ['R1.2']).not.toContain('R2.1');
    expect((await runCall('wires.connect', { from: 'R1', to: 'R2.1' })).error?.code).toBe('bad_params');
  });

  it('suggests near refs and symbols on a typo', async () => {
    await call('components.place', { symbol: 'resistor', x: 0, y: 0 });
    const r = await runCall('items.get', { ids: ['R11'] });
    expect(r.error?.message).toMatch(/did you mean R1/);
    const s = await runCall('components.place', { symbol: 'resistr', x: 0, y: 0 });
    expect(s.error?.message).toMatch(/did you mean resistor/);
  });

  it('places a part beside another, clear of it', async () => {
    const a = await call<{ id: string }>('components.place', { symbol: 'resistor', x: 100, y: 100 });
    const b = await call<{ id: string; x: number; y: number }>('components.place', { symbol: 'capacitor', beside: { of: 'R1', side: 'right' } });
    const doc = S().doc;
    const { itemBounds } = await import('../model/doc');
    const ba = itemBounds(doc, doc.items[a.id])!;
    const bb = itemBounds(doc, doc.items[b.id])!;
    expect(bb.x).toBeGreaterThanOrEqual(ba.x + ba.w);
    expect(b.x % 10).toBe(0);
    expect(Math.abs(bb.y + bb.h / 2 - (ba.y + ba.h / 2))).toBeLessThanOrEqual(10);
  });

  it('wires a whole net with wires.net (n-1 wires, one net)', async () => {
    await call('components.placeMany', {
      parts: [
        { symbol: 'resistor', x: 0, y: 0 },
        { symbol: 'resistor', x: 200, y: 0 },
        { symbol: 'resistor', x: 400, y: 0 },
      ],
    });
    const r = await call<{ ids: string[] }>('wires.net', { pins: ['R1.2', 'R2.1', 'R3.1'], label: 'BUS' });
    expect(r.ids.length).toBeGreaterThanOrEqual(1);
    const net = await call<{ pins: string[] }>('nets.of', { pin: 'R3.1' });
    expect(net.pins.sort()).toEqual(['R1.2', 'R2.1', 'R3.1']);
    expect(A().log.filter((e) => e.method === 'wires.net')).toHaveLength(1);
  });

  it('returns rule-check health from a batch with includeHealth', async () => {
    const res = await call<{ results: unknown[]; health: { errors: number; warnings: number; issues: unknown[] } }>('batch', {
      includeHealth: true,
      calls: [{ method: 'components.place', params: { symbol: 'resistor', x: 0, y: 0 } }],
    });
    expect(res.results).toHaveLength(1);
    expect(typeof res.health.errors).toBe('number');
    expect(Array.isArray(res.health.issues)).toBe(true);
  });

  it('refuses document-replacing calls and history inside a batch', async () => {
    for (const method of ['doc.new', 'history.undo', 'history.redo']) {
      const r = await runCall('batch', { calls: [{ method, params: {} }] });
      expect(r.error?.message).toMatch(/batch/);
    }
  });

  it('refuses doc.new and undo in View mode', async () => {
    await call('components.place', { symbol: 'resistor', x: 0, y: 0 });
    store.set({ viewMode: true });
    expect((await runCall('doc.new')).error?.code).toBe('read_only');
    expect((await runCall('history.undo')).error?.code).toBe('read_only');
    store.set({ viewMode: false });
  });

  it('logs an undo and a redo once each', async () => {
    await call('components.place', { symbol: 'resistor', x: 0, y: 0 });
    setAgent({ log: [] });
    await call('history.undo');
    await call('history.redo');
    const lines = A().log.filter((e) => e.method === 'history.undo' || e.method === 'history.redo');
    expect(lines.map((e) => e.method)).toEqual(['history.undo', 'history.redo']);
    expect(lines[0].text).toMatch(/^Undid: /);
  });

  it('rejects empty id lists where something is needed', async () => {
    for (const [method, params] of [
      ['items.moveTo', { ids: [], x: 0, y: 0 }],
      ['items.duplicate', { ids: [] }],
      ['session.pointAt', { ids: [] }],
      ['symbols.fromItems', { ids: [], name: 'X' }],
      ['wires.junction', { wires: [], x: 0, y: 0 }],
    ] as const) {
      const r = await runCall(method, params);
      expect(r.error?.code, method).toBe('bad_params');
    }
  });

  it('keeps a symbol out of the user library when its batch fails', async () => {
    const before = Object.keys(S().userLibrary).length;
    const r = await runCall('batch', {
      calls: [
        { method: 'symbols.create', params: { name: 'Box', w: 40, h: 40, draw: 'rect 0 0 40 40', ports: '' } },
        { method: 'items.delete', params: { ids: ['nope'] } },
      ],
    });
    expect(r.error).toBeTruthy();
    expect(Object.keys(S().userLibrary).length).toBe(before);
  });

  it('measures a text shape in its own font size', async () => {
    const small = await call<{ id: string }>('shapes.add', { kind: 'text', text: 'Hello world', x: 0, y: 0 });
    const big = await call<{ id: string }>('shapes.add', { kind: 'text', text: 'Hello world', x: 0, y: 100, fontSize: 32 });
    const doc = S().doc;
    expect((doc.items[big.id] as { w: number }).w).toBeGreaterThan((doc.items[small.id] as { w: number }).w * 1.5);
  });

  it('notes a name change as an undo conflict', async () => {
    const { conflicts } = await import('../agent/tx');
    const doc = S().doc;
    expect(conflicts(doc, { items: {}, groups: {}, symbols: {}, name: 'Other' })).toEqual(['name']);
    expect(conflicts(doc, { items: {}, groups: {}, symbols: {}, name: doc.name })).toEqual([]);
  });

  it('turns "string|object" specs into JSON-type unions for MCP', () => {
    expect(paramSchema('string|object — target')).toEqual({ type: ['string', 'object'], description: 'target' });
    expect(paramSchema('(string|object)[]')).toEqual({ type: 'array', items: { type: ['string', 'object'] } });
  });
});

it('draws grid branches in the live editor without unsolicited electrical checks', async () => {
  const result = await call<{ parts: Record<string, string> }>('components.schematic', {
    nodes: { a: [0, 0], b: [1, 0] }, branches: [['a', 'b', 'R1', '1k']],
  });
  expect(store.S().doc.items[result.parts.R1]).toMatchObject({ ref: 'R1', x: 80 });
  expect(await call('doc.inspect')).not.toHaveProperty('erc');
});
