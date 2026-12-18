import { describe, expect, it } from 'vitest';
import { App } from '../mcp/app';
import { healthSummary } from '../mcp/inspect';
import { viewSvg, viewerMeta } from '../mcp/render';
import { callTool, readResource } from '../mcp/tools';
import { Viewer } from '../mcp/viewer';

/* eslint-disable @typescript-eslint/no-explicit-any */
const data = (r: { content: { type: string; text?: string }[] }) => JSON.parse(r.content.find((c) => c.type === 'text')!.text!);

/** Tidy and on-grid, but electrically invalid: two unconnected resistors, and a lone capacitor. */
async function invalidApp() {
  const app = new App();
  const r = await callTool(app, 'circuit_build', {
    ops: [
      { op: 'place', symbol: 'resistor', ref: 'R1', at: [100, 100] },
      { op: 'place', symbol: 'resistor', ref: 'R2', at: [300, 100] },
      { op: 'place', symbol: 'capacitor', ref: 'C1', at: [500, 100] },
    ],
  });
  expect(r.isError).toBeFalsy();
  return { app, build: data(r) };
}

const ERC_MARK = 'stroke-dasharray="3 2"';

const last = (a: any[]) => a[a.length - 1];
describe('electrical checks are opt-in in the MCP', () => {
  it('keeps build, dry run, inspect and view quiet by default', async () => {
    const { app, build } = await invalidApp();
    expect(build.health.erc).toBeUndefined();
    expect(build.health.nets).toBeUndefined();
    expect(JSON.stringify(build.delta)).not.toMatch(/unconnected|duplicate|loose end|single/i);
    const dry = data(await callTool(app, 'circuit_build', { dry_run: true, ops: [{ op: 'place', symbol: 'resistor', ref: 'R9', at: [700, 100] }] }));
    expect(dry.health.erc).toBeUndefined();
    expect(JSON.stringify(dry.delta)).not.toMatch(/unconnected|duplicate|loose end/i);
    const ins = data(await callTool(app, 'circuit_inspect', {}));
    expect(ins.erc).toBeUndefined();
    expect(ins.layout.looseEnds).toEqual([]);
    const view = await callTool(app, 'circuit_view', { annotate: true, grid: true, format: 'svg' });
    const svg = view.content.map((c) => c.text ?? '').join('');
    expect(svg).toContain('agent-vision-annotate');
    expect(svg).not.toContain(ERC_MARK);
    expect(app.engine.doc.settings.ercIgnored ?? []).toEqual([]);
  });

  it('shows ERC only when asked', async () => {
    const { app } = await invalidApp();
    const ins = data(await callTool(app, 'circuit_inspect', { electrical: true }));
    expect(ins.erc.errors + ins.erc.warnings).toBeGreaterThan(0);
    const build = data(await callTool(app, 'circuit_build', { electrical: true, ops: [{ op: 'place', symbol: 'resistor', ref: 'R9', at: [700, 100] }] }));
    expect(build.health.erc.errors + build.health.erc.warnings).toBeGreaterThan(0);
    const check = data(await callTool(app, 'circuit_check', {}));
    expect(check.erc.issues.length).toBeGreaterThan(0);
    expect(JSON.parse(readResource(app, 'nodal://circuit/erc').text).length).toBeGreaterThan(0);
    const view = await callTool(app, 'circuit_view', { annotate: true, electrical: true, format: 'svg' });
    expect(view.content.map((c) => c.text ?? '').join('')).toContain(ERC_MARK);
    // electrical alone (no annotate) draws nothing extra
    const plain = await callTool(app, 'circuit_view', { electrical: true, format: 'svg' });
    expect(plain.content.map((c) => c.text ?? '').join('')).not.toContain(ERC_MARK);
  });

  it('still reports layout problems without electrical checks', async () => {
    const app = new App();
    await callTool(app, 'circuit_build', {
      ops: [
        { op: 'place', symbol: 'resistor', ref: 'R1', at: [100, 100] },
        { op: 'place', symbol: 'resistor', ref: 'R2', at: [105, 100], snap: false },
      ],
    });
    const ins = data(await callTool(app, 'circuit_inspect', {}));
    expect(ins.erc).toBeUndefined();
    expect(ins.layout.overlaps).toEqual([['R1', 'R2']]);
    expect(ins.layout.offGrid.join()).toMatch(/R2/);
    expect(healthSummary(app.engine.doc, app.engine.page).layout).not.toBe('clean');
    const b = data(await callTool(app, 'circuit_build', { ops: [{ op: 'place', symbol: 'resistor', ref: 'R3', at: [107, 100], snap: false }] }));
    expect(b.health.erc).toBeUndefined();
    expect(b.delta.introduced.join()).toMatch(/overlap|off-grid/);
  });

  it('keeps ERC out of the viewer scene until a tab turns it on', async () => {
    const { app } = await invalidApp();
    const doc = app.engine.doc;
    expect(viewerMeta(doc, app.engine.page).erc).toEqual([]);
    expect(viewerMeta(doc, app.engine.page).ercOn).toBe(false);
    expect(viewerMeta(doc, app.engine.page, true).erc.length).toBeGreaterThan(0);
    expect(viewSvg(doc, app.engine.page, [], 'light', { annotate: true }).svg).not.toContain(ERC_MARK);

    const WS = (globalThis as any).WebSocket;
    if (!WS) return;
    const v = new Viewer(app, { port: 0 });
    app.viewer = v;
    await v.start();
    try {
      const ws = new WS(v.url.replace('http://', 'ws://').replace('/?k=', '/ws?k='));
      const scenes: any[] = [];
      ws.onmessage = (e: any) => {
        const m = JSON.parse(e.data);
        if (m.t === 'scene') scenes.push(m);
      };
      await new Promise((r) => (ws.onopen = r));
      await new Promise((r) => setTimeout(r, 100));
      expect(last(scenes).meta).toMatchObject({ erc: [], ercOn: false });
      ws.send(JSON.stringify({ t: 'erc', on: true }));
      await new Promise((r) => setTimeout(r, 100));
      expect(last(scenes).meta.ercOn).toBe(true);
      expect(last(scenes).meta.erc.length).toBeGreaterThan(0);
      ws.send(JSON.stringify({ t: 'erc', on: false }));
      await new Promise((r) => setTimeout(r, 100));
      expect(last(scenes).meta.erc).toEqual([]);
      ws.close();
    } finally {
      v.stop();
    }
  });
});
