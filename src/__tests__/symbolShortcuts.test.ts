import { describe, expect, it } from 'vitest';

// the store touches window / localStorage when it loads
const g = globalThis as unknown as Record<string, unknown>;
g.window ??= globalThis;
(g.window as Record<string, unknown>).addEventListener ??= () => {};
const mem = new Map<string, string>();
g.localStorage ??= {
  getItem: (k: string) => mem.get(k) ?? null,
  setItem: (k: string, v: string) => void mem.set(k, v),
  removeItem: (k: string) => void mem.delete(k),
};

async function load() {
  const store = await import('../store/store');
  const cmds = await import('../store/commands');
  const sess = await import('../store/symbolSession');
  const A = await import('../store/actions');
  const { createDoc, makeShape } = await import('../model/doc');
  const { PIN_SYMBOL, isPin } = await import('../model/symbolPage');
  return { ...store, ...cmds, ...sess, A, createDoc, makeShape, PIN_SYMBOL, isPin };
}

type M = Awaited<ReturnType<typeof load>>;

/** Fresh circuit, Nodal scheme, no session, no armed tool. */
async function reset(scheme: 'nodal' | 'cadence' = 'nodal'): Promise<M> {
  const m = await load();
  if (m.S().symbolSession) m.closeSymbolEditor();
  m.set({ doc: m.createDoc(), page: undefined, scope: undefined, selection: [], placing: null, tool: 'select', highlight: null, past: [], future: [] });
  m.setPrefs({ toolLock: false, shortcuts: scheme, keymap: {}, keymapCadence: {} });
  return m;
}

/** Opens the symbol editor on a blank page and draws one shape so it can be saved. */
function openWithShape(m: M) {
  if (!m.openSymbolEditor()) throw new Error('symbol editor did not open');
  m.mutate((d) => {
    const s = m.makeShape(d as never, 'ellipse', 20, 0, 40, 40);
    d.items[s.id] = s;
  });
}

const pins = (m: M) => Object.values(m.S().doc.items).filter((it) => m.isPin(it));
const pinCount = (m: M) => pins(m).length;
const claimants = (m: M, combo: string) => m.COMMANDS.filter((c) => m.keysFor(c.id).includes(combo)).map((c) => c.id);


describe('symbol editor: N and P place real symbol pins (Nodal N, Cadence P)', () => {
  it('Nodal N inside the symbol editor arms a pin instead of highlighting a net', async () => {
    const m = await reset('nodal');
    openWithShape(m);
    expect(m.findCommand('N')?.id).toBe('wire.highlightNet');
    m.findCommand('N')!.run();
    expect(m.S().placing?.symbol).toBe(m.PIN_SYMBOL);
    expect(m.S().highlight).toBeNull();
    expect(m.S().symbolSession).not.toBeNull();
    m.closeSymbolEditor();
  });

  it('placing a pin puts a real pin component on the symbol page and keeps the pin tool armed', async () => {
    const m = await reset('nodal');
    openWithShape(m);
    const before = pinCount(m);
    m.findCommand('N')!.run();
    const id = m.A.placeArmed(10, 10);
    expect(id).toBeTruthy();
    expect(m.S().doc.items[id!]).toMatchObject({ type: 'component', symbol: m.PIN_SYMBOL });
    expect(pinCount(m)).toBe(before + 1);
    // pins come in sets: still armed after a drop, until Esc
    expect(m.S().placing?.symbol).toBe(m.PIN_SYMBOL);
    m.A.placeArmed(30, 10);
    expect(pinCount(m)).toBe(before + 2);
    m.closeSymbolEditor();
  });

  it('pressing N again while the pin is armed disarms it', async () => {
    const m = await reset('nodal');
    openWithShape(m);
    m.findCommand('N')!.run();
    m.findCommand('N')!.run();
    expect(m.S().placing).toBeNull();
    m.closeSymbolEditor();
  });

  it('Cadence P inside the symbol editor arms a pin, not a circuit port', async () => {
    const m = await reset('cadence');
    openWithShape(m);
    expect(m.findCommand('P')?.id).toBe('tool.pin');
    m.findCommand('P')!.run();
    expect(m.S().placing?.symbol).toBe(m.PIN_SYMBOL);
    m.A.placeArmed(10, 10);
    expect(pins(m).length).toBeGreaterThan(0);
    m.closeSymbolEditor();
  });

  it('outside the symbol editor, Cadence P still arms the circuit port', async () => {
    const m = await reset('cadence');
    m.findCommand('P')!.run();
    expect(m.S().placing?.symbol).toBe('port-in');
    expect(m.S().placing?.symbol).not.toBe(m.PIN_SYMBOL);
    m.set({ placing: null });
  });

  it('outside the symbol editor, Nodal N does not arm a pin', async () => {
    const m = await reset('nodal');
    m.findCommand('N')!.run(); // no wire selected: only a toast
    expect(m.S().placing).toBeNull();
    expect(m.S().symbolSession).toBeNull();
  });
});

describe('Cadence N stays Text', () => {
  it('N is the text tool in Cadence, inside and outside the symbol editor', async () => {
    const m = await reset('cadence');
    expect(m.findCommand('N')?.id).toBe('tool.text');
    m.findCommand('N')!.run();
    expect(m.S().tool).toBe('text');
    m.A.setTool('select');
    openWithShape(m);
    expect(m.findCommand('N')?.id).toBe('tool.text');
    m.findCommand('N')!.run();
    expect(m.S().tool).toBe('text');
    expect(m.S().placing).toBeNull();
    m.closeSymbolEditor();
  });
});

describe('Escape cancels a pin in progress', () => {
  it('Escape clears the armed pin and leaves the symbol editor open', async () => {
    const m = await reset('nodal');
    openWithShape(m);
    m.findCommand('N')!.run();
    m.A.placeArmed(10, 10);
    const count = pinCount(m);
    expect(m.findCommand('Escape')?.id).toBe('edit.deselect');
    m.cancel();
    expect(m.S().placing).toBeNull();
    expect(m.S().symbolSession).not.toBeNull();
    expect(pinCount(m)).toBe(count);
    m.closeSymbolEditor();
  });

  it('Escape cancels an armed pin in Cadence too', async () => {
    const m = await reset('cadence');
    openWithShape(m);
    m.findCommand('P')!.run();
    expect(m.S().placing?.symbol).toBe(m.PIN_SYMBOL);
    m.cancel();
    expect(m.S().placing).toBeNull();
    m.closeSymbolEditor();
  });
});

describe('custom bindings', () => {
  it('symbolPinKey shows the custom Nodal key of the highlight command (the pin key)', async () => {
    const m = await reset('nodal');
    m.setPrefs({ keymap: { 'wire.highlightNet': ['Shift+Y'] } });
    expect(m.symbolPinKey()).toBe(m.prettyKey('Shift+Y'));
    expect(claimants(m, 'N')).toEqual([]);
  });

  it('a custom Nodal key arms a pin inside the symbol editor', async () => {
    const m = await reset('nodal');
    m.setPrefs({ keymap: { 'wire.highlightNet': ['Shift+Y'] } });
    openWithShape(m);
    expect(m.findCommand('Shift+Y')?.id).toBe('wire.highlightNet');
    m.findCommand('Shift+Y')!.run();
    expect(m.S().placing?.symbol).toBe(m.PIN_SYMBOL);
    m.closeSymbolEditor();
  });

  it('symbolPinKey shows the custom Cadence key of the pin command', async () => {
    const m = await reset('cadence');
    m.setPrefs({ keymapCadence: { 'tool.pin': ['Shift+Y'] } });
    expect(m.symbolPinKey()).toBe(m.prettyKey('Shift+Y'));
  });

  it('a custom Cadence key on the pin command does not leak into the Nodal scheme', async () => {
    const m = await reset('nodal');
    m.setPrefs({ keymapCadence: { 'tool.pin': ['Shift+Y'] } });
    expect(m.symbolPinKey()).toBe(m.prettyKey('N'));
    expect(m.findCommand('Shift+Y')).toBeUndefined();
  });

  it('symbolPinKey follows the active scheme', async () => {
    const m = await reset('nodal');
    expect(m.symbolPinKey()).toBe(m.prettyKey('N'));
    m.setPrefs({ shortcuts: 'cadence' });
    expect(m.symbolPinKey()).toBe(m.prettyKey('P'));
  });
});

describe('circuit modes are unchanged', () => {
  it('Nodal circuit: N still means highlight net, never a pin', async () => {
    const m = await reset('nodal');
    expect(m.findCommand('N')?.id).toBe('wire.highlightNet');
    expect(m.S().symbolSession).toBeNull();
    const n = pinCount(m);
    m.findCommand('N')!.run();
    expect(m.S().placing).toBeNull();
    expect(pinCount(m)).toBe(n);
  });

  it('Cadence circuit: X is the check, Shift+X is check and save, and both stay unbound from pins', async () => {
    const m = await reset('cadence');
    expect(m.findCommand('X')?.id).toBe('view.check');
    expect(m.findCommand('Shift+X')?.id).toBe('view.checkSave');
    expect(m.symbolPinKey()).toBe(m.prettyKey('P'));
  });

  it('Nodal Shift+X is still the no-connect flag, also inside the symbol editor', async () => {
    const m = await reset('nodal');
    openWithShape(m);
    expect(m.findCommand('Shift+X')?.id).toBe('tool.junction');
    m.findCommand('Shift+X')!.run();
    expect(m.S().placing?.symbol).toBe('no-connect');
    expect(m.S().symbolSession).not.toBeNull();
    m.closeSymbolEditor();
  });
});

describe('Cadence Shift+X checks and saves a symbol', () => {
  it('saves the open symbol and closes the editor', async () => {
    const m = await reset('cadence');
    openWithShape(m);
    expect(m.findCommand('Shift+X')?.id).toBe('view.checkSave');
    m.findCommand('Shift+X')!.run();
    expect(m.S().symbolSession).toBeNull();
  });

  it('an empty symbol is not saved: the editor stays open with the reason', async () => {
    const m = await reset('cadence');
    if (!m.openSymbolEditor()) throw new Error('symbol editor did not open');
    m.set({ doc: { ...m.S().doc, items: {} } as never });
    m.findCommand('Shift+X')!.run();
    expect(m.S().symbolSession).not.toBeNull();
    expect(m.S().toasts.slice(-1)[0]?.kind).toBe('error');
    m.closeSymbolEditor();
  });

  it('Cadence X in the symbol editor only checks (the editor stays open)', async () => {
    const m = await reset('cadence');
    openWithShape(m);
    m.findCommand('X')!.run();
    expect(m.S().symbolSession).not.toBeNull();
    m.closeSymbolEditor();
  });
});

describe('scheme collisions', () => {
  it('Nodal N, P, Escape and Shift+X each have exactly one owner', async () => {
    const m = await reset('nodal');
    for (const combo of ['N', 'P', 'Escape', 'Shift+X']) expect(claimants(m, combo)).toHaveLength(1);
  });

  it('Cadence N, P, Escape, X and Shift+X each have exactly one owner', async () => {
    const m = await reset('cadence');
    for (const combo of ['N', 'P', 'Escape', 'X', 'Shift+X']) expect(claimants(m, combo)).toHaveLength(1);
    expect(claimants(m, 'N')).toEqual(['tool.text']);
    expect(claimants(m, 'P')).toEqual(['tool.pin']);
  });

  it('rebinding a key the way the keymap editor does leaves it with one owner, and the other scheme is unaffected', async () => {
    const m = await reset('nodal');
    // mirrors the keymap editor (Dialogs.tsx): the combo is taken away from whoever held it
    const combo = 'Shift+X';
    const recording = 'wire.highlightNet';
    const conflicts = m.COMMANDS.filter((c) => c.id !== recording && m.keysFor(c.id).includes(combo));
    const next: Record<string, string[]> = { ...m.activeKeymap(), [recording]: [combo] };
    for (const c of conflicts) next[c.id] = m.keysFor(c.id).filter((k) => k !== combo);
    m.setActiveKeymap(next);
    expect(claimants(m, combo)).toEqual([recording]);
    expect(m.findCommand(combo)?.id).toBe(recording);
    // the Cadence keymap is separate: its Shift+X is still the check and save
    m.setPrefs({ shortcuts: 'cadence' });
    expect(claimants(m, combo)).toEqual(['view.checkSave']);
  });
});
