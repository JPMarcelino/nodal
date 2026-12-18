import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// framing the page needs the canvas
vi.mock('../store/actions', () => ({ fitView: () => {}, default: {} }));

// the store touches window / localStorage when it loads
const g = globalThis as unknown as Record<string, unknown>;
const listeners = new Map<string, Array<() => void>>();
g.window = globalThis;
(g.window as Record<string, unknown>).addEventListener = (type: string, fn: () => void) => listeners.set(type, [...(listeners.get(type) ?? []), fn]);

const mem = new Map<string, string>();
let failSet = false;
let failRemove = false;
let failGet = false;
g.localStorage = {
  getItem: (k: string) => {
    if (failGet) throw new Error('denied');
    return mem.get(k) ?? null;
  },
  setItem: (k: string, v: string) => {
    if (failSet) throw new Error('QuotaExceededError');
    mem.set(k, v);
  },
  removeItem: (k: string) => {
    if (failRemove) throw new Error('denied');
    mem.delete(k);
  },
  key: (i: number) => [...mem.keys()][i] ?? null,
  get length() {
    return mem.size;
  },
};

const LEGACY = 'nodal.symbolPageDraft';
const slot = (key: string) => `${LEGACY}:${encodeURIComponent(key)}`;
const drafts = () => [...mem.keys()].filter((k) => k === LEGACY || k.startsWith(`${LEGACY}:`));

async function load() {
  vi.resetModules();
  listeners.clear();
  const store = await import('../store/store');
  const sess = await import('../store/symbolSession');
  const { createDoc } = await import('../model/doc');
  store.set({ doc: createDoc(), past: [], future: [], symbolSession: null, selection: [] });
  return { ...store, ...sess };
}

/** Draws something on the open symbol page (an undo step, so the page counts as changed). */
function draw(m: Awaited<ReturnType<typeof load>>, id = 'x1') {
  m.mutate((d) => {
    d.items[id] = { id, type: 'shape', kind: 'rect', x: 0, y: 0, w: 10, h: 10 } as never;
  });
}

const flush = () => vi.advanceTimersByTime(600);

beforeEach(() => {
  vi.useFakeTimers();
  mem.clear();
  failSet = failRemove = failGet = false;
});
afterEach(async () => {
  await vi.runOnlyPendingTimersAsync(); // the deferred "frame the page" step
  vi.useRealTimers();
});

describe('symbol draft persistence', () => {
  it('keeps edits as a draft after the debounce, and restores them when the symbol is reopened', async () => {
    const m = await load();
    expect(m.openSymbolEditor()).toBe(true);
    draw(m);
    expect(drafts()).toEqual([]); // debounced
    flush();
    expect(drafts()).toEqual([slot('')]);
    const d = m.readSymbolDraft('')!;
    expect(d.key).toBe('');
    expect(Object.keys(d.page.items)).toContain('x1');
  });

  it('writes nothing for an untouched page', async () => {
    const m = await load();
    m.openSymbolEditor();
    flush();
    expect(drafts()).toEqual([]);
  });

  it('offers the draft of a new symbol when the editor is opened again after a reload', async () => {
    const m = await load();
    m.openSymbolEditor();
    draw(m);
    flush();
    // a reload: fresh modules, same storage
    const m2 = await load();
    m2.openSymbolEditor();
    expect(m2.S().symbolSession?.draft?.key).toBe('');
    expect(m2.symbolDirty()).toBe(true);
    m2.restoreSymbolDraft();
    expect(m2.S().symbolSession?.draft).toBeNull();
    expect(m2.S().doc.items.x1).toBeTruthy();
  });

  it('closing (cancel) forgets this symbol’s draft and cancels a pending write', async () => {
    const m = await load();
    m.openSymbolEditor();
    draw(m);
    flush();
    expect(drafts().length).toBe(1);
    draw(m, 'x2'); // pending write...
    m.closeSymbolEditor();
    flush(); // ...must not resurrect the draft
    expect(drafts()).toEqual([]);
  });

  it('dismissing a recovered draft clears it', async () => {
    const m = await load();
    m.openSymbolEditor();
    draw(m);
    flush();
    m.closeSymbolEditor();
    mem.set(slot(''), JSON.stringify({ key: '', t: 1, meta: { name: 'N' }, page: { items: {}, symbols: {}, groups: {} } }));
    m.openSymbolEditor();
    expect(m.S().symbolSession?.draft).toBeTruthy();
    m.dismissSymbolDraft();
    expect(m.S().symbolSession?.draft).toBeNull();
    expect(drafts()).toEqual([]);
  });

  it('undoing back to a clean page drops the stale draft', async () => {
    const m = await load();
    m.openSymbolEditor();
    draw(m);
    flush();
    expect(drafts().length).toBe(1);
    m.undo();
    expect(m.S().past.length).toBe(0);
    flush();
    expect(drafts()).toEqual([]);
  });

  it('undo to clean keeps a recovered draft that is still waiting to be restored or dismissed', async () => {
    const m = await load();
    mem.set(slot(''), JSON.stringify({ key: '', t: 1, meta: { name: 'N' }, page: { items: { a: { id: 'a' } }, symbols: {}, groups: {} } }));
    m.openSymbolEditor();
    expect(m.S().symbolSession?.draft).toBeTruthy();
    draw(m);
    m.undo();
    flush();
    expect(drafts()).toEqual([slot('')]);
  });

  it('keeps one draft per symbol and closing one does not touch another', async () => {
    const m = await load();
    m.openSymbolEditor(); // new symbol
    draw(m);
    flush();
    m.closeSymbolEditor();
    // closing wiped the new-symbol draft; rebuild two drafts by hand-seeding one and editing another
    const seeded = JSON.stringify({ key: 'other', t: 5, meta: { name: 'Other' }, page: { items: { a: { id: 'a' } }, symbols: {}, groups: {} } });
    mem.set(slot('other'), seeded);
    m.openSymbolEditor(); // '' again: must not offer or lose the 'other' draft
    expect(m.S().symbolSession?.draft).toBeNull();
    draw(m, 'x9');
    flush();
    expect(drafts().sort()).toEqual([slot(''), slot('other')].sort());
    m.closeSymbolEditor();
    expect(mem.get(slot('other'))).toBe(seeded);
    expect(drafts()).toEqual([slot('other')]);
  });

  it('opening another symbol only offers a draft that belongs to it', async () => {
    const m = await load();
    mem.set(slot('other'), JSON.stringify({ key: 'other', t: 5, meta: { name: 'Other' }, page: { items: { a: { id: 'a' } }, symbols: {}, groups: {} } }));
    m.openSymbolEditor();
    expect(m.S().symbolSession?.draft).toBeNull();
    expect(m.symbolDirty()).toBe(false);
    m.closeSymbolEditor();
    expect(drafts()).toEqual([slot('other')]);
    expect(m.readSymbolDraft('other')?.meta.name).toBe('Other');
    expect(m.readSymbolDraft('missing')).toBeNull();
    expect(m.readSymbolDraft()?.key).toBe('other'); // no key: the most recent
  });

  it('a "from selection" page keeps no draft and does not drop the new symbol’s draft when closed', async () => {
    const m = await load();
    const seeded = JSON.stringify({ key: '', t: 5, meta: { name: 'N' }, page: { items: { a: { id: 'a' } }, symbols: {}, groups: {} } });
    mem.set(slot(''), seeded);
    m.mutate((d) => {
      d.items.s1 = { id: 's1', type: 'shape', kind: 'rect', x: 0, y: 0, w: 10, h: 10 } as never;
    });
    m.openSymbolEditor({ fromSelection: ['s1'] });
    expect(m.S().symbolSession?.draft).toBeNull();
    draw(m, 'x3');
    flush();
    expect(mem.get(slot(''))).toBe(seeded);
    m.closeSymbolEditor();
    expect(mem.get(slot(''))).toBe(seeded);
  });

  it('still reads (and then replaces) a draft kept by an older version', async () => {
    const m = await load();
    mem.set(LEGACY, JSON.stringify({ key: '', t: 1, meta: { name: 'Old' }, page: { items: { a: { id: 'a' } }, symbols: {}, groups: {} } }));
    expect(m.readSymbolDraft('')?.meta.name).toBe('Old');
    expect(m.readSymbolDraft('other')).toBeNull();
    m.openSymbolEditor();
    expect(m.S().symbolSession?.draft?.meta.name).toBe('Old');
    m.restoreSymbolDraft();
    draw(m);
    flush();
    expect(drafts()).toEqual([slot('')]); // the bare slot is superseded
    m.closeSymbolEditor();
    expect(drafts()).toEqual([]);
  });

  it('closing clears a legacy draft of the same symbol but leaves another symbol’s', async () => {
    const m = await load();
    mem.set(LEGACY, JSON.stringify({ key: 'other', t: 1, meta: { name: 'Old' }, page: { items: { a: { id: 'a' } }, symbols: {}, groups: {} } }));
    m.openSymbolEditor();
    m.closeSymbolEditor();
    expect(drafts()).toEqual([LEGACY]);
    m.openSymbolEditor();
    mem.set(LEGACY, JSON.stringify({ key: '', t: 1, meta: { name: 'Old' }, page: { items: { a: { id: 'a' } }, symbols: {}, groups: {} } }));
    m.closeSymbolEditor();
    expect(drafts()).toEqual([]);
  });

  it('clearSymbolDraft() with no key forgets every draft', async () => {
    const m = await load();
    mem.set(LEGACY, '{}');
    mem.set(slot('a'), '{}');
    mem.set(slot(''), '{}');
    mem.set('unrelated', 'keep');
    m.clearSymbolDraft();
    expect([...mem.keys()]).toEqual(['unrelated']);
  });

  it('ignores corrupt drafts', async () => {
    const m = await load();
    for (const bad of ['not json', 'null', '42', '{}', JSON.stringify({ key: '', page: { items: {} } }), JSON.stringify({ key: '', meta: {}, page: {} })]) {
      mem.set(slot(''), bad);
      expect(m.readSymbolDraft('')).toBeNull();
    }
    expect(m.readSymbolDraft()).toBeNull();
    m.openSymbolEditor();
    expect(m.S().symbolSession?.draft).toBeNull();
  });

  describe('storage failures', () => {
    it('a full or blocked storage does not break editing', async () => {
      const m = await load();
      m.openSymbolEditor();
      failSet = true;
      expect(() => {
        draw(m);
        flush();
      }).not.toThrow();
      expect(drafts()).toEqual([]);
      expect(m.S().doc.items.x1).toBeTruthy();
      // and the old draft is kept when a newer one can't be written
      failSet = false;
      draw(m, 'x2');
      flush();
      const kept = mem.get(slot(''));
      failSet = true;
      draw(m, 'x3');
      flush();
      expect(mem.get(slot(''))).toBe(kept);
    });

    it('a failing write leaves the older bare draft in place', async () => {
      const m = await load();
      const old = JSON.stringify({ key: '', t: 1, meta: { name: 'Old' }, page: { items: { a: { id: 'a' } }, symbols: {}, groups: {} } });
      mem.set(LEGACY, old);
      m.openSymbolEditor();
      m.restoreSymbolDraft();
      failSet = true;
      draw(m);
      flush();
      expect(mem.get(LEGACY)).toBe(old);
    });

    it('unreadable storage reads as no draft and opening still works', async () => {
      const m = await load();
      failGet = true;
      expect(m.readSymbolDraft('')).toBeNull();
      expect(m.readSymbolDraft()).toBeNull();
      expect(m.openSymbolEditor()).toBe(true);
      expect(m.S().symbolSession?.draft).toBeNull();
    });

    it('failing removal does not stop dismissing, closing or undoing', async () => {
      const m = await load();
      m.openSymbolEditor();
      draw(m);
      flush();
      failRemove = true;
      m.undo();
      expect(() => flush()).not.toThrow();
      expect(() => m.dismissSymbolDraft()).not.toThrow();
      expect(() => m.clearSymbolDraft()).not.toThrow();
      expect(() => m.closeSymbolEditor()).not.toThrow();
      expect(m.S().symbolSession).toBeNull();
    });
  });

  describe('pagehide', () => {
    it('flushes an edit still waiting on the debounce', async () => {
      const m = await load();
      m.openSymbolEditor();
      draw(m);
      expect(drafts()).toEqual([]);
      listeners.get('pagehide')!.forEach((f) => f());
      expect(drafts()).toEqual([slot('')]);
      // the timer was cancelled: nothing more happens
      flush();
      expect(drafts()).toEqual([slot('')]);
    });

    it('does nothing when nothing is pending, outside a session, or after the page was closed', async () => {
      const m = await load();
      const fire = () => listeners.get('pagehide')!.forEach((f) => f());
      fire();
      expect(drafts()).toEqual([]);
      m.openSymbolEditor();
      draw(m);
      m.closeSymbolEditor();
      fire();
      expect(drafts()).toEqual([]);
    });

    it('an edit undone before pagehide leaves no draft', async () => {
      const m = await load();
      m.openSymbolEditor();
      draw(m);
      flush();
      m.undo();
      listeners.get('pagehide')!.forEach((f) => f());
      expect(drafts()).toEqual([]);
    });

    it('survives storage failing during pagehide', async () => {
      const m = await load();
      m.openSymbolEditor();
      draw(m);
      failSet = true;
      expect(() => listeners.get('pagehide')!.forEach((f) => f())).not.toThrow();
    });
  });
});

describe('leaving a symbol page', () => {
  it('cancels a floating move before restoring the circuit', async () => {
    const m = await load();
    const circuit = m.S().doc;
    m.openSymbolEditor();
    m.beginGesture();
    m.closeSymbolEditor();
    expect(m.inGesture()).toBe(false);
    m.endGesture(false);
    expect(m.S().doc).toBe(circuit);
  });

  it('keeps the session and draft when library storage is full', async () => {
    const m = await load();
    m.openSymbolEditor();
    m.setSymbolMeta({ name: 'Keep me' });
    flush();
    const library = m.S().userLibrary;
    failSet = true;
    expect(m.saveSymbolEditor()).toMatch(/storage/);
    expect(m.S().userLibrary).toBe(library);
    expect(m.S().symbolSession?.meta.name).toBe('Keep me');
    expect(m.readSymbolDraft('')?.meta.name).toBe('Keep me');
  });
});
