import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { App } from '../mcp/app';
import { Engine } from '../mcp/engine';
import { Human, groundAll } from '../mcp/human';
import { handleMessage } from '../mcp/server';
import { TOOLS, callTool, readResource } from '../mcp/tools';
import { Viewer } from '../mcp/viewer';
import { sampleDoc } from '../model/sample';
import type { ComponentItem } from '../model/types';

/* eslint-disable @typescript-eslint/no-explicit-any */
const data = (r: { content: { type: string; text?: string }[] }) => JSON.parse(r.content.find((c) => c.type === 'text')!.text!);

const RC = [
  { op: 'place', symbol: 'dc-source', ref: 'V1', value: '5V', at: [100, 200] },
  { op: 'place', symbol: 'resistor', ref: 'R1', value: '1k', at: [220, 120] },
  { op: 'place', symbol: 'capacitor', ref: 'C1', value: '100n', at: [340, 200], rot: 90 },
  { op: 'place', symbol: 'gnd', at: [100, 300] },
  { op: 'place', symbol: 'gnd', at: [340, 300] },
  { op: 'connect', from: 'V1.+', to: 'R1.1' },
  { op: 'connect', from: 'R1.2', to: 'C1.1', label: 'OUT' },
  { op: 'connect', from: 'V1.-', to: '$3.1' },
  { op: 'connect', from: 'C1.2', to: '$4.1' },
];

async function rcApp() {
  const app = new App();
  const r = await callTool(app, 'circuit_build', { ops: RC });
  expect(r.isError).toBeFalsy();
  return { app, build: data(r) };
}

describe('nodal-mcp tool surface', () => {
  it('stays lean: a dozen tools with schemas', () => {
    expect(TOOLS.length).toBeGreaterThanOrEqual(10);
    expect(TOOLS.length).toBeLessThanOrEqual(18);
    for (const t of TOOLS) expect(t.inputSchema.type).toBe('object');
    expect(JSON.stringify(TOOLS).length).toBeLessThan(14000);
  });

  it('speaks MCP: initialize, tools/list, unknown methods', async () => {
    const app = new App();
    const init: any = await handleMessage(app, { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18' } });
    expect(init.result.protocolVersion).toBe('2025-06-18');
    expect(init.result.capabilities.tools).toBeTruthy();
    expect(init.result.instructions).toMatch(/circuit_build/);
    const list: any = await handleMessage(app, { jsonrpc: '2.0', id: 2, method: 'tools/list' });
    expect(list.result.tools.map((t: any) => t.name)).toContain('human_feedback');
    expect(await handleMessage(app, { jsonrpc: '2.0', method: 'notifications/initialized' })).toBeNull();
    const nope: any = await handleMessage(app, { jsonrpc: '2.0', id: 3, method: 'nope/nope' });
    expect(nope.error.code).toBe(-32601);
    const call: any = await handleMessage(app, { jsonrpc: '2.0', id: 4, method: 'tools/call', params: { name: 'symbols_search', arguments: { query: 'npn' } } });
    expect(data(call.result).symbols.length).toBeGreaterThan(0);
  });
});

describe('circuit_build', () => {
  it('builds an RC filter in one call with nets, ERC and pin coords', async () => {
    const { app, build } = await rcApp();
    expect(build.results).toHaveLength(RC.length);
    expect(build.results[1].pins['1']).toEqual([expect.any(Number), expect.any(Number), null]);
    expect(build.health.erc).toBeUndefined();
    expect(data(await callTool(app, 'circuit_inspect', { electrical: true })).erc.errors).toBe(0);
    expect(build.health.layout).toBe('clean');
    const ins = data(await callTool(app, 'circuit_inspect', {}));
    expect(ins.counts.parts).toBe(5);
    expect(ins.nets.OUT.sort()).toEqual(['C1.1', 'R1.2']);
    expect(ins.nets.GND.sort()).toEqual(['C1.2', 'V1.-']);
    const r1 = ins.parts.find((p: any) => p.ref === 'R1');
    expect(r1.pins['2'][2]).toBe('OUT');
  });

  it('is atomic: a failing op rolls the whole batch back, with a helpful error', async () => {
    const { app } = await rcApp();
    const before = app.engine.doc;
    const r = await callTool(app, 'circuit_build', { ops: [{ op: 'place', symbol: 'resistor', ref: 'R2' }, { op: 'connect', from: 'R2.1', to: 'R99.1' }] });
    expect(r.isError).toBe(true);
    expect(data(r).error.message).toMatch(/ops\[1\] connect: .*no part "R99"/);
    expect(app.engine.doc).toBe(before);
    const bad = data(await callTool(app, 'circuit_build', { ops: [{ op: 'place', symbol: 'resistr' }] }));
    expect(bad.error.message).toMatch(/did you mean: .*resistor/);
  });

  it('joins many pins with net, places beside, and moves / rotates / updates / deletes', async () => {
    const app = new App();
    const r = data(
      await callTool(app, 'circuit_build', {
        ops: [
          { op: 'place', symbol: 'resistor', ref: 'R1', at: [100, 100] },
          { op: 'place', symbol: 'resistor', ref: 'R2', beside: { of: 'R1', side: 'right', gap: 60 } },
          { op: 'place', symbol: 'resistor', ref: 'R3', beside: { of: 'R1', side: 'below', gap: 60 } },
          { op: 'net', pins: ['R1.2', 'R2.1', 'R3.1'], label: 'MID' },
        ],
      }),
    );
    expect(r.results[3].wires.length).toBe(2);
    const r2 = app.engine.doc.items[r.results[1].id] as ComponentItem;
    expect(r2.x).toBeGreaterThan(100);
    const nets = data(await callTool(app, 'circuit_check', {})).nets;
    const mid = Object.values(nets).find((pins: any) => pins.includes('R2.1')) as string[];
    expect(mid.sort()).toEqual(['R1.2', 'R2.1', 'R3.1']);
    const e = data(
      await callTool(app, 'circuit_build', {
        ops: [
          { op: 'move', ids: ['R3'], by: [0, 40] },
          { op: 'rotate', ids: ['R2'], deg: 90 },
          { op: 'update', ids: ['R1'], set: { value: '4.7k' } },
          { op: 'note', target: 'R1', text: 'pull-up' },
          { op: 'delete', ids: ['R3'] },
        ],
      }),
    );
    expect(e.ok).toBe(true);
    const doc = app.engine.doc;
    const parts = Object.values(doc.items).filter((i): i is ComponentItem => i.type === 'component');
    expect(parts.map((p) => p.ref).sort()).toEqual(['R1', 'R2']);
    expect(parts.find((p) => p.ref === 'R1')!.value).toBe('4.7k');
    expect(parts.find((p) => p.ref === 'R2')!.rot).toBe(90);
    expect(Object.values(doc.items).some((i) => i.type === 'shape' && i.kind === 'callout' && i.text === 'pull-up')).toBe(true);
  });

  it('undoes and redoes whole builds', async () => {
    const { app } = await rcApp();
    await callTool(app, 'circuit_build', { ops: [{ op: 'delete', ids: ['C1'] }] });
    expect(Object.values(app.engine.doc.items).some((i) => i.type === 'component' && i.ref === 'C1')).toBe(false);
    expect(data(await callTool(app, 'circuit_file', { action: 'undo' })).undone).toBe('delete');
    expect(Object.values(app.engine.doc.items).some((i) => i.type === 'component' && i.ref === 'C1')).toBe(true);
    expect(data(await callTool(app, 'circuit_file', { action: 'redo' })).redone).toBe('delete');
    expect(data(await callTool(app, 'circuit_file', { action: 'history' })).steps).toHaveLength(2);
  });

  it('defines custom symbols with the DSL and places them', async () => {
    const app = new App();
    const s = data(await callTool(app, 'symbol_define', { name: 'Fuse', w: 60, h: 20, draw: 'L 0 10 15 10; R 15 4 30 12 2; L 45 10 60 10', ports: '1:0,10 2:60,10', prefix: 'F' }));
    expect(s.id).toBe('user-fuse');
    expect(s.pins['1']).toEqual([0, 10, 'left']);
    const b = data(await callTool(app, 'circuit_build', { ops: [{ op: 'place', symbol: 'user-fuse', at: [100, 100] }] }));
    expect(b.results[0].ref).toBe('F1');
    const bad = data(await callTool(app, 'symbol_define', { name: 'X', w: 20, h: 20, draw: 'Q 1 2', ports: '' }));
    expect(bad.error.message).toMatch(/Symbol DSL/);
  });
});

describe('analysis and exports', () => {
  it('exports SVG, SPICE, KiCad, BOM, DXF and .nodal headlessly', async () => {
    const { app } = await rcApp();
    const svg = (await callTool(app, 'circuit_export', { format: 'svg' })).content[0].text!;
    expect(svg).toMatch(/^<\?xml[\s\S]*<svg[\s\S]*<\/svg>$/);
    expect(svg).toContain('>R1<');
    expect(svg).toContain('>1k<');
    await callTool(app, 'circuit_build', { ops: [{ op: 'visibility', refs: false, values: false }] });
    const hidden = (await callTool(app, 'circuit_export', { format: 'svg' })).content[0].text!;
    expect(hidden).not.toContain('>R1<');
    expect(hidden).not.toContain('>1k<');
    await callTool(app, 'circuit_build', { ops: [{ op: 'visibility', refs: true, values: true }] });
    const labelled = (await callTool(app, 'circuit_export', { format: 'svg' })).content[0].text!;
    expect(labelled).toContain('>R1<');
    expect(labelled).toContain('>1k<');
    const spice = (await callTool(app, 'circuit_export', { format: 'spice' })).content[0].text!;
    expect(spice).toMatch(/R1 \S+ OUT 1k/);
    expect((await callTool(app, 'circuit_export', { format: 'kicad' })).content[0].text).toMatch(/\(export/);
    expect((await callTool(app, 'circuit_export', { format: 'bom' })).content[0].text).toMatch(/R1/);
    expect((await callTool(app, 'circuit_export', { format: 'dxf' })).content[0].text).toMatch(/SECTION/);
    const nodal = JSON.parse((await callTool(app, 'circuit_export', { format: 'nodal' })).content[0].text!);
    expect(nodal.format).toBe('nodal');
    // PNG needs a viewer tab; it says so instead of failing silently
    expect(data(await callTool(app, 'circuit_export', { format: 'png' })).error.code).toBe('no_viewer');
  });

  it('reports ERC problems and layout issues', async () => {
    const app = new App();
    await callTool(app, 'circuit_build', {
      ops: [
        { op: 'place', symbol: 'resistor', ref: 'R1', at: [100, 100] },
        { op: 'place', symbol: 'resistor', ref: 'R2', at: [105, 100], snap: false },
      ],
    });
    const c = data(await callTool(app, 'circuit_check', {}));
    expect(c.erc.warnings).toBeGreaterThan(0);
    expect(c.layout.overlaps).toEqual([['R1', 'R2']]);
    expect(c.layout.offGrid.join()).toMatch(/R2/);
  });

  it('serves resources', async () => {
    const { app } = await rcApp();
    expect(JSON.parse(readResource(app, 'nodal://circuit/nets').text).OUT).toBeTruthy();
    expect(readResource(app, 'nodal://circuit/svg').text).toContain('<svg');
    expect(readResource(app, 'nodal://docs/symbol-dsl').text).toMatch(/ports/);
  });
});

describe('human markup', () => {
  it('grounds loops, lines and notes against the circuit', () => {
    const e = new Engine(sampleDoc());
    const h = new Human();
    const u1 = Object.values(e.doc.items).find((i): i is ComponentItem => i.type === 'component' && i.symbol === 'ne555')!;
    const loop = Array.from({ length: 30 }, (_, i) => [u1.x + 80 * Math.cos((i / 29) * 2 * Math.PI), u1.y + 70 * Math.sin((i / 29) * 2 * Math.PI)]);
    h.add({ kind: 'stroke', id: 'L', pts: loop }, e.page);
    h.add({ kind: 'note', id: 'N', at: [u1.x, u1.y], text: 'swap for a CMOS 555' }, e.page);
    h.add({ kind: 'note', id: 'bad', at: ['x', 1], text: 'no' }, e.page);
    h.add({ kind: 'stroke', id: 'bad2', pts: [[1, 1]] }, e.page);
    expect(h.annotations.map((a) => a.id)).toEqual(['L', 'N']);
    const g = groundAll(e.doc, h.annotations) as any[];
    expect(g[0].shape).toBe('loop');
    expect(g[0].encircles.join()).toMatch(/U1/);
    expect(g[1].near.part).toMatch(/U1/);
  });

  it('flags new markup on every tool result until read, and wakes waiting human_feedback', async () => {
    const { app } = await rcApp();
    app.human.add({ kind: 'note', at: [220, 120], text: 'make R1 4.7k' }, app.engine.page);
    const c = data(await callTool(app, 'circuit_check', {}));
    expect(c._human_feedback.new_notes).toBe(1);
    const waiting = callTool(app, 'human_feedback', { wait: true, timeout_s: 10, prompt: 'Review please' });
    await new Promise((r) => setTimeout(r, 20));
    expect(app.human.waiting).toBe('Review please');
    app.human.submit('message', 'and R1 to 4.7k please', []);
    const fb = data(await waiting);
    expect(fb.status).toBe('message');
    expect(fb.message).toBe('and R1 to 4.7k please');
    expect(fb.annotations[0].near.part).toMatch(/R1/);
    expect(data(await callTool(app, 'circuit_check', {}))._human_feedback).toBeUndefined();
    expect(data(await callTool(app, 'human_clear', {})).removed).toBe(1);
    const t = data(await callTool(app, 'human_feedback', { wait: true, timeout_s: 1 }));
    expect(t.status).toBe('timeout');
  }, 10000);
});

describe('files', () => {
  let dir = '';
  beforeAll(() => void (dir = mkdtempSync(`${tmpdir()}/nodal-mcp-`)));
  afterAll(() => rmSync(dir, { recursive: true, force: true }));

  it('autosaves to --file and reopens it', async () => {
    const file = `${dir}/rc.nodal`;
    const app = new App({ file });
    await callTool(app, 'circuit_build', { ops: RC });
    const saved = JSON.parse(readFileSync(file, 'utf8'));
    expect(Object.values(saved.items).filter((i: any) => i.type === 'component')).toHaveLength(5);
    const again = new App({ file });
    expect(data(await callTool(again, 'circuit_inspect', {})).counts.parts).toBe(5);
    const out = data(await callTool(again, 'circuit_export', { format: 'spice', path: `${dir}/rc.cir` }));
    expect(readFileSync(out.path, 'utf8')).toMatch(/C1 OUT 0 100n/);
  });
});

describe('viewer (HTTP + WebSocket)', () => {
  const WS = (globalThis as any).WebSocket;
  it.skipIf(!WS)('streams the scene, takes markup and rasterizes for circuit_view', async () => {
    const { app } = await rcApp();
    const v = new Viewer(app, { port: 0 });
    app.viewer = v;
    await v.start();
    try {
      const page = await fetch(v.url);
      expect(page.status).toBe(200);
      expect(await page.text()).toContain('Send to Agent');
      expect((await fetch(v.url.replace(/k=.*/, 'k=nope'))).status).toBe(403);
      const ws = new WS(v.url.replace('http://', 'ws://').replace('/?k=', '/ws?k='));
      const got: any[] = [];
      ws.onmessage = (e: any) => {
        const m = JSON.parse(e.data);
        got.push(m);
        if (m.t === 'raster') ws.send(JSON.stringify({ t: 'raster.result', id: m.id, png: 'data:image/png;base64,iVBORw0KGgo=' }));
      };
      await new Promise((r) => (ws.onopen = r));
      await new Promise((r) => setTimeout(r, 100));
      const scene = got.find((m) => m.t === 'scene');
      expect(scene.meta.parts).toHaveLength(5);
      expect(scene.svg).toContain('<svg');
      ws.send(JSON.stringify({ t: 'ann.add', ann: { kind: 'note', id: 'n1', at: [220, 120], text: 'hello' } }));
      ws.send(JSON.stringify({ t: 'select', ids: [scene.meta.parts[0].id] }));
      await new Promise((r) => setTimeout(r, 50));
      expect(app.human.annotations).toHaveLength(1);
      expect(app.human.selection).toHaveLength(1);
      // an edit streams a new scene
      const n = got.filter((m) => m.t === 'scene').length;
      await callTool(app, 'circuit_build', { ops: [{ op: 'update', ids: ['R1'], set: { value: '2k' } }] });
      await new Promise((r) => setTimeout(r, 120));
      expect(got.filter((m) => m.t === 'scene').length).toBe(n + 1);
      const view = await callTool(app, 'circuit_view', {});
      expect(view.content[0]).toMatchObject({ type: 'image', mimeType: 'image/png' });
      ws.close();
    } finally {
      v.stop();
    }
  });
});

describe('circuit_build upgrades', () => {
  it('fills "$0" with the id and leaves literal text alone', async () => {
    const { fillRefs } = await import('../mcp/build');
    const results = [{ id: 'c1', ref: 'R1' }];
    expect(fillRefs('$0', results)).toBe('c1');
    expect(fillRefs('$0.ref', results)).toBe('R1');
    expect(fillRefs({ text: '$0' }, results)).toEqual({ text: '$0' });
    expect(fillRefs({ value: '$5' }, results)).toEqual({ value: '$5' });
  });

  it('ties pins to rails, places by pin, duplicates and groups', async () => {
    const app = new App();
    const r = data(
      await callTool(app, 'circuit_build', {
        ops: [
          { op: 'place', symbol: 'resistor', ref: 'R1', at: [200, 200] },
          { op: 'rail', pins: ['R1.2'], symbol: 'gnd' },
          { op: 'place', symbol: 'capacitor', ref: 'C1', pin_at: { pin: '1', at: [400, 200] } },
        ],
      }),
    );
    expect(r.results[1].rails[0].wire).toBeTruthy();
    const c1 = r.results[2];
    const pin1 = Object.entries(c1.pins).find(([k]) => k === '1' || k.startsWith('1:'))![1] as number[];
    expect([pin1[0], pin1[1]]).toEqual([400, 200]);
    const ins = data(await callTool(app, 'circuit_inspect', {}));
    expect(Object.values(ins.nets).some((pins: any) => pins.includes('R1.2'))).toBe(true);
    const dup = data(await callTool(app, 'circuit_build', { ops: [{ op: 'duplicate', ids: ['R1', 'C1'] }, { op: 'group', ids: ['R1', 'C1'], name: 'pair' }] }));
    expect(dup.results[0].refs).toHaveLength(2);
    expect(dup.results[0].refs).not.toContain('R1');
    expect(dup.results[1].id).toBeTruthy();
  });

  it('dry-runs a build: results and a health delta, nothing kept', async () => {
    const { app } = await rcApp();
    const before = app.engine.doc;
    const r = data(await callTool(app, 'circuit_build', { dry_run: true, electrical: true, ops: [{ op: 'place', symbol: 'resistor', ref: 'R9', at: [600, 600] }] }));
    expect(r.dry_run).toBe(true);
    expect(r.delta).toHaveProperty('introduced');
    expect(r.delta.introduced.length).toBeGreaterThan(0);
    expect(app.engine.doc).toBe(before);
  });

  it('explains a cross-page connect and suggests near refs', async () => {
    const { app } = await rcApp();
    await callTool(app, 'circuit_file', { action: 'page_add', name: 'Two' });
    await callTool(app, 'circuit_build', { ops: [{ op: 'place', symbol: 'resistor', ref: 'R5', at: [0, 0] }] });
    const r = await callTool(app, 'circuit_build', { ops: [{ op: 'connect', from: 'R5.1', to: 'C1.1' }] });
    expect(r.isError).toBe(true);
    expect(JSON.stringify(data(r))).toMatch(/page/i);
    const typo = await callTool(app, 'circuit_build', { ops: [{ op: 'update', ids: ['R55'], set: { value: '1' } }] });
    expect(JSON.stringify(data(typo))).toMatch(/R5/);
  });

  it('exports only the given ids and manages pages', async () => {
    const { app } = await rcApp();
    const spice = (await callTool(app, 'circuit_export', { format: 'spice', ids: ['R1'] })).content[0].text!;
    expect(spice).toMatch(/R1/);
    expect(spice).not.toMatch(/C1 /);
    const two = data(await callTool(app, 'circuit_file', { action: 'page_duplicate', page: app.engine.page, name: 'Copy' }));
    expect(two.pages.length).toBe(2);
    const del = data(await callTool(app, 'circuit_file', { action: 'page_delete', page: two.id }));
    expect(del.pages.length).toBe(1);
    expect((await callTool(app, 'circuit_file', { action: 'page_delete', page: app.engine.page })).isError).toBe(true);
    const bad = data(await callTool(app, 'circuit_file', { action: 'settings', settings: { nope: 1 } }));
    expect(JSON.stringify(bad)).toMatch(/grid/);
  });

  it('finds symbols by EE alias and by a misspelling', async () => {
    const app = new App();
    const nmos = data(await callTool(app, 'symbols_search', { query: 'mosfet' }));
    expect(nmos.symbols.length).toBeGreaterThan(0);
    const typo = data(await callTool(app, 'symbols_search', { query: 'resistr' }));
    expect(typo.symbols.map((s: any) => s.id)).toContain('resistor');
  });
});

describe('files: new detaches', () => {
  it('does not overwrite the attached file with a blank circuit', async () => {
    const dir = mkdtempSync(`${tmpdir()}/nodal-mcp-new-`);
    try {
      const file = `${dir}/keep.nodal`;
      const app = new App({ file });
      await callTool(app, 'circuit_build', { ops: RC });
      const r = data(await callTool(app, 'circuit_file', { action: 'new', name: 'Blank' }));
      expect(r.detached_file).toBe(file);
      await callTool(app, 'circuit_build', { ops: [{ op: 'place', symbol: 'resistor', at: [0, 0] }] });
      const saved = JSON.parse(readFileSync(file, 'utf8'));
      expect(Object.values(saved.items).filter((i: any) => i.type === 'component')).toHaveLength(5);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('MCP cancellation and human markup', () => {
  it('drops the answer of a cancelled human_feedback', async () => {
    const app = new App();
    const ac = new AbortController();
    const waiting = handleMessage(app, { jsonrpc: '2.0', id: 9, method: 'tools/call', params: { name: 'human_feedback', arguments: { wait: true, timeout_s: 30 } } }, () => {}, ac.signal);
    await new Promise((r) => setTimeout(r, 20));
    ac.abort();
    const res: any = await waiting;
    expect(res === null || /cancel/.test(JSON.stringify(res))).toBe(true);
  });

  it('grounds an arrow by what it points at, and moves notes', () => {
    const e = new Engine(sampleDoc());
    const h = new Human();
    const u1 = Object.values(e.doc.items).find((i): i is ComponentItem => i.type === 'component' && i.symbol === 'ne555')!;
    const tip = [u1.x - 10, u1.y];
    const shaft = Array.from({ length: 12 }, (_, i) => [u1.x - 200 + (i * 190) / 11, u1.y]);
    h.add({ kind: 'stroke', id: 'A', pts: [...shaft, [tip[0] - 12, tip[1] - 10]] }, e.page);
    const g = groundAll(e.doc, h.annotations) as any[];
    expect(g[0].shape).toBe('arrow');
    expect(JSON.stringify(g[0].pointing_at)).toMatch(/U1/);
    h.add({ kind: 'note', id: 'N', at: [0, 0], text: 'here' }, e.page);
    expect(h.moveNote('N', [10, 20], null)).toBe(true);
    expect((h.annotations.find((a) => a.id === 'N') as any).at).toEqual([10, 20]);
    expect(h.moveNote('N', ['x', 1])).toBe(false);
  });

  it('keeps unread messages after circuit_inspect and human_clear', async () => {
    const { app } = await rcApp();
    app.human.submit('message', 'hello', []);
    await callTool(app, 'circuit_inspect', {});
    await callTool(app, 'human_clear', {});
    const fb = data(await callTool(app, 'human_feedback', {}));
    expect(JSON.stringify(fb)).toMatch(/hello/);
  });
});

describe('viewer download', () => {
  it('serves the circuit as .nodal and SVG with the key only', async () => {
    const { app } = await rcApp();
    const v = new Viewer(app, { port: 0 });
    await v.start();
    try {
      const base = v.url.replace(/\/\?k=.*/, '');
      const key = new URL(v.url).searchParams.get('k')!;
      const nodal = await fetch(`${base}/download?k=${key}&format=nodal`);
      expect(nodal.status).toBe(200);
      expect(nodal.headers.get('content-disposition')).toMatch(/attachment/);
      expect(Object.keys(JSON.parse(await nodal.text()).items).length).toBeGreaterThan(5);
      const svg = await fetch(`${base}/download?k=${key}&format=svg`);
      expect(await svg.text()).toContain('<svg');
      expect((await fetch(`${base}/download?k=nope&format=svg`)).status).toBe(403);
    } finally {
      v.stop();
    }
  });
});

describe('agent drawing regressions', () => {
  it('lays out a feedback loop, exposes glued endpoints, and undoes the entire graph', async () => {
    const app = new App();
    const flow = { op: 'flow', nodes: ['Start', { id: 'q', kind: 'diamond', text: 'Ready?' }, 'Edit', 'Done'],
      edges: [['Start','q'], ['q','Edit','No'], ['Edit','q','Retry'], ['q','Done','Yes']] };
    const build = data(await callTool(app, 'circuit_build', { ops: [flow, { op: 'move', ids: ['$0.nodes.q'], by: [10,0] }] }));
    expect(build.health).toMatchObject({ shapes: 8, layout: 'clean' });
    const { nodes, edges } = build.results[0];
    const ins = data(await callTool(app, 'circuit_inspect', {}));
    expect(ins.shapes).toContainEqual(expect.objectContaining({ id: edges[2], from: nodes.Edit, to: nodes.q, text: 'Retry' }));
    expect(app.engine.undo()).toBe('flow, move');
    expect(app.engine.doc.items).toEqual({});
    const bad = await callTool(app, 'circuit_build', { ops: [flow, { ...flow, edges: [['Start','missing']] }] });
    expect(data(bad).error.message).toMatch(/edges\[0\]/);
    expect(app.engine.doc.items).toEqual({});
  });

  it('supports editor presets and keeps explicit bends between glued ends', async () => {
    const app = new App();
    const result = data(await callTool(app, 'circuit_build', { ops: [
      { op: 'shape', preset: 'flow-decision', text: 'Ready?' },
      { op: 'shape', preset: 'flow-database', at: [300, 180] },
      { op: 'shape', kind: 'arrow', from: '$0', to: '$1', points: [[370, 40]], text: 'Save' },
    ] }));
    const [a, b, edge] = result.results;
    expect(app.engine.doc.items[a.id]).toMatchObject({ kind: 'polygon', align: 'middle' });
    expect(app.engine.doc.items[edge.id]).toMatchObject({ from: { id: a.id }, to: { id: b.id }, pts: [{ x: 370, y: 40 }] });
  });

  it('reports overlapping diagram nodes and respects explicit fills and alignment', async () => {
    const app = new App();
    const rect = { op: 'shape', kind: 'rect', fill: '#aabbcc', align: 'middle', valign: 'middle' };
    const result = data(await callTool(app, 'circuit_build', { ops: [rect, { ...rect, at: [15,30], fillOpacity: 0 }] }));
    const [a,b] = result.results;
    expect(result.health.layout.overlaps).toEqual([[a.id,b.id]]);
    expect(app.engine.doc.items[a.id]).toMatchObject({ fillOpacity: 1, align: 'middle', valign: 'middle' });
    expect(app.engine.doc.items[b.id]).toMatchObject({ fillOpacity: 0 });
  });

  it('keeps an aligned output straight and reports the net on power terminals', async () => {
    const app = new App();
    const ops = [RC[0], { ...RC[1], at: [220,200] }, { ...RC[2], at: undefined, pin_at: { pin: '1', at: [340,200] } },
      { op: 'rail', pins: ['V1.-','C1.2'], symbol: 'gnd' }, RC[5], RC[6]];
    expect((await callTool(app,'circuit_build',{ ops })).isError).toBeFalsy();
    const ins = data(await callTool(app,'circuit_inspect',{ detail: 'full' }));
    expect(ins.wires.find((w: any) => w.net === 'OUT').pts).toHaveLength(2);
    const rails = ins.parts.filter((c: any) => c.symbol === 'gnd');
    expect(rails).toHaveLength(2);
    for (const c of rails) expect(Object.values(c.pins)[0]).toEqual([expect.any(Number),expect.any(Number),'GND']);
  });
});

describe('drawing-first tools', () => {
  it('creates an editable grid sketch in one step and rolls back an invalid branch', async () => {
    const app = new App();
    const sketch = { op: 'schematic', nodes: { a: [0,0], b: [1,0], c: [1,1] },
      branches: [['a','b','R1','1k'], ['b','c','C1','10n']], grounds: ['c'], labels: { b: 'OUT' } };
    const build = data(await callTool(app, 'circuit_build', { ops: [sketch] }));
    expect(build.results[0].nodes.b).toEqual([160, 0]);
    expect(app.engine.doc.items[build.results[0].parts.R1]).toMatchObject({ x: 80, y: 0, value: '1k' });
    expect(app.engine.doc.items[build.results[0].parts.C1]).toMatchObject({ x: 160, y: 80, rot: 90 });
    const report = data(await callTool(app, 'circuit_inspect', {}));
    expect(report.erc).toBeUndefined();
    expect(report.layout.looseEnds).toEqual([]);
    expect(report.visibility).toEqual({ refs: true, values: true });
    expect(report.shapes[0].text).toBe('OUT');
    app.engine.undo();
    expect(app.engine.doc.items).toEqual({});
    const bad = { ...sketch, branches: [...sketch.branches, ['a','missing']] };
    expect((await callTool(app, 'circuit_build', { ops: [bad] })).isError).toBe(true);
    expect(app.engine.doc.items).toEqual({});
  });

  it('checks collisions only for visible part labels', async () => {
    const app = new App();
    const ops = [{ op: 'place', symbol: 'resistor', at: [100,100] },
      { op: 'shape', kind: 'text', at: [90,65], text: 'Overlay', fontSize: 14 }];
    expect(data(await callTool(app, 'circuit_build', { ops })).health.layout).toBe('clean');
    const on = data(await callTool(app, 'circuit_build', { ops: [{ op: 'visibility', refs: true }] }));
    expect(on.health.layout).toBe('clean');
    const named = data(await callTool(app, 'circuit_build', { ops: [{ op: 'update', ids: ['R1'], set: { ref: 'R1' } }] }));
    expect(named.health.layout.labelCollisions[0]).toContain('R1.ref');
  });
});
