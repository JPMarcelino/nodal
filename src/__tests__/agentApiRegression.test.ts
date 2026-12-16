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
const { setAgent } = await import('../agent/state');
const { clearSteps, agentPast } = await import('../agent/tx');

beforeEach(() => {
  store.replaceDoc(createDoc('Test'));
  store.set({ viewOnly: false, viewMode: false });
  clearSteps();
  setAgent({ status: 'idle', owned: new Set(), page: undefined, guard: 'items', follow: false, log: [], cursor: null });
  installGuard();
});

const wireCount = () => Object.values(store.S().doc.items).filter((i) => i.type === 'wire').length;

describe('wires.connectMany', () => {
  it('fails (and rolls back) instead of reporting a null id as success for a degenerate wire', async () => {
    const r = await runCall('batch', {
      calls: [
        { method: 'components.place', params: { symbol: 'resistor', x: 0, y: 0 } },
        { method: 'components.place', params: { symbol: 'resistor', x: 0, y: 120, rot: 90 } },
        {
          method: 'wires.connectMany',
          params: {
            wires: [
              { from: { comp: '$0.id', port: '2' }, to: { comp: '$1.id', port: '1' } },
              { from: { comp: '$0.id', port: '1' }, to: { comp: '$0.id', port: '1' } },
            ],
          },
        },
      ],
    });
    expect(r.error?.code).toBe('degenerate');
    expect(r.error?.message).toContain('wires[1]');
    // nothing of the batch reached the circuit or the agent's undo
    expect(Object.keys(store.S().doc.items)).toHaveLength(0);
    expect(agentPast).toHaveLength(0);
  });

  it('returns only real wire ids on success', async () => {
    const r = await runCall('batch', {
      calls: [
        { method: 'components.place', params: { symbol: 'resistor', x: 0, y: 0 } },
        { method: 'components.place', params: { symbol: 'resistor', x: 0, y: 120, rot: 90 } },
        { method: 'wires.connectMany', params: { wires: [{ from: { comp: '$0.id', port: '2' }, to: { comp: '$1.id', port: '1' } }] } },
      ],
    });
    expect(r.error).toBeUndefined();
    const out = (r.result as { results: { ids: string[]; merged?: string[] }[] }).results[2];
    expect(out.ids).toHaveLength(1);
    expect(out.merged).toBeUndefined();
    expect(store.S().doc.items[out.ids[0]]?.type).toBe('wire');
    expect(wireCount()).toBe(1);
  });
});

it('keeps generated wiring handles invisible until a name is supplied', async () => {
  const placed = await runCall('components.place', { symbol: 'opamp', x: 0, y: 0 });
  expect(placed.error).toBeUndefined();
  const { id } = placed.result as { id: string };
  expect(store.S().doc.items[id]).toMatchObject({ autoRef: true, ref: 'U1', value: '' });
  const edit = await runCall('items.update', { ids: [id], patch: { ref: 'U1', value: 'LM358' } });
  expect(edit.error).toBeUndefined();
  expect(store.S().doc.items[id]).not.toHaveProperty('autoRef');
  expect(store.S().doc.items[id]).toMatchObject({ ref: 'U1', showRef: true, value: 'LM358', showValue: true });
  const clear = await runCall('items.update', { ids: [id], unset: ['ref', 'value'] });
  expect(clear.error).toBeUndefined();
  expect(store.S().doc.items[id]).toMatchObject({ autoRef: true, ref: 'U1', value: '' });
});
