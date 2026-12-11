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
    expect(build.health.erc.errors).toBe(0);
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
    expect(svg).toContain('R1');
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
