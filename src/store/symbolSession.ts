import { fitView } from './actions';
import { current } from 'immer';
import { calloutAnchor } from '../model/callout';
import { detachConnector, isConnector } from '../model/connectors';
import { groupChain, uid } from '../model/doc';
import { cleanup, followParts } from '../model/ops';
import { replaceWithInstance } from '../model/fromSelection';
import { getSymbol } from '../model/registry';
import { PIN_SYMBOL, pagePins, pageOf, pageToSymbol, pinId, storedPage, symbolDoc, type SymbolPage } from '../model/symbolPage';
import { compileSource, primsToDsl, sourceOf, type SymbolSource } from '../model/symbols/dsl';
import { portPosition, wirePolyline } from '../model/wires';
import type { CircuitDoc, Item, SymbolDef, VariantRef } from '../model/types';
import { S, symbolDraftHook, deleteUserSymbol, endGesture, inGesture, mergeUserSymbols, mutate, readOnly, readOnlyNotice, saveUserSymbol, set, toast, type SymbolSession } from './store';

/*
 * The symbol editor works on the canvas itself: the open circuit is set aside
 * and the symbol opens as a page of its own, with every tool, the library and
 * the side panels (see model/symbolPage). Saving turns the page back into the
 * symbol and brings the circuit back; Cancel just brings the circuit back.
 */

/**
 * Unsaved work on a symbol page, kept so a reload (or a crash) loses nothing.
 * One draft per symbol (`DRAFT_KEY:<symbol id>`, '' = a new symbol), so opening or
 * closing one symbol never touches another's. A draft kept by an older version sits
 * in the bare `DRAFT_KEY` slot and is still read (and replaced on the next write).
 */
const DRAFT_KEY = 'nodal.symbolPageDraft';
const draftSlot = (key: string) => `${DRAFT_KEY}:${encodeURIComponent(key)}`;
export interface SymbolDraft {
  /** Symbol being edited, or '' for a new one. */
  key: string;
  t: number;
  meta: SymbolSource;
  page: SymbolPage;
  originalPorts?: Record<string, string>;
}

function parseDraft(raw: string | null): SymbolDraft | null {
  try {
    const d = JSON.parse(raw ?? 'null') as SymbolDraft | null;
    if (!d || typeof d !== 'object' || typeof d.meta !== 'object' || !d.meta || typeof d.page !== 'object' || !d.page?.items) return null;
    return { ...d, key: typeof d.key === 'string' ? d.key : '' };
  } catch {
    return null;
  }
}

const readSlot = (slot: string): SymbolDraft | null => {
  try {
    return parseDraft(localStorage.getItem(slot));
  } catch {
    return null;
  }
};

/** Every draft kept, newest first. */
function allDrafts(): SymbolDraft[] {
  const out: SymbolDraft[] = [];
  try {
    for (let i = 0; i < localStorage.length; i++) {
      const slot = localStorage.key(i);
      if (slot === DRAFT_KEY || slot?.startsWith(`${DRAFT_KEY}:`)) {
        const d = readSlot(slot);
        if (d) out.push(d);
      }
    }
  } catch {
    /* storage unavailable */
  }
  return out.sort((x, y) => (y.t || 0) - (x.t || 0));
}

/** The kept draft of symbol `key` ('' = a new symbol); with no key, the most recent one. */
export function readSymbolDraft(key?: string): SymbolDraft | null {
  if (key === undefined) return allDrafts()[0] ?? null;
  const own = readSlot(draftSlot(key));
  const old = readSlot(DRAFT_KEY);
  const legacy = old && old.key === key ? old : null;
  return own && legacy ? (legacy.t > own.t ? legacy : own) : own ?? legacy;
}

const removeSlot = (slot: string) => {
  try {
    localStorage.removeItem(slot);
  } catch {
    /* storage unavailable: nothing to remove */
  }
};

/** Forgets the draft of symbol `key`; with no key, every draft. */
export function clearSymbolDraft(key?: string) {
  if (key === undefined) {
    try {
      const slots: string[] = [];
      for (let i = 0; i < localStorage.length; i++) {
        const slot = localStorage.key(i);
        if (slot === DRAFT_KEY || slot?.startsWith(`${DRAFT_KEY}:`)) slots.push(slot);
      }
      slots.forEach(removeSlot);
    } catch {
      removeSlot(DRAFT_KEY);
    }
    return;
  }
  removeSlot(draftSlot(key));
  if (readSlot(DRAFT_KEY)?.key === key) removeSlot(DRAFT_KEY);
}

let draftTimer: ReturnType<typeof setTimeout> | undefined;

function writeSymbolDraft() {
  draftTimer = undefined;
  const s = S().symbolSession;
  // a "from selection" page isn't the symbol it will become: it keeps no draft
  if (!s || s.seedIds || s.draft) return;
  const key = s.editing ?? '';
  // edits undone back to clean: the draft kept for them is stale now
  if (!pageChanged()) {
    clearSymbolDraft(key);
    return;
  }
  try {
    localStorage.setItem(draftSlot(key), JSON.stringify({ key, t: Date.now(), meta: s.meta, originalPorts: s.originalPorts, page: pageOf(S().doc) } satisfies SymbolDraft));
  } catch {
    /* storage full or unavailable: the draft just isn't kept */
    return;
  }
  // the older bare slot for this symbol is superseded
  if (readSlot(DRAFT_KEY)?.key === key) removeSlot(DRAFT_KEY);
}

/** Keeps the page's unsaved work (debounced). */
export function scheduleSymbolDraft() {
  clearTimeout(draftTimer);
  draftTimer = setTimeout(writeSymbolDraft, 500);
}

// an edit made just before the page goes away is still drafted
if (typeof window !== 'undefined')
  window.addEventListener('pagehide', () => {
    if (draftTimer === undefined) return;
    clearTimeout(draftTimer);
    writeSymbolDraft();
  });

symbolDraftHook.run = scheduleSymbolDraft;

function frameSymbolPage() {
  const page = S().doc;
  setTimeout(() => {
    if (S().symbolSession && S().doc === page) fitView();
  }, 0);
}

const blankMeta = (): SymbolSource => ({
  id: '',
  name: 'New symbol',
  category: 'My symbols',
  w: 80,
  h: 40,
  draw: '',
  ports: '',
  prefix: 'U',
  value: '',
  fields: '',
  keywords: '',
  variantOf: '',
  variantName: '',
});

/** A blank symbol starts as a little two-pin part, so there is something to shape. */
const STARTER = 'L 0 20 20 20\nRB 20 10 40 20 3\nL 60 20 80 20';

export interface OpenSymbolOptions {
  /** Symbol to edit; unset = a new symbol. */
  editing?: string | null;
  /** Items of the open circuit to start from ("Create symbol from selection"); saving swaps them for the symbol. */
  fromSelection?: string[];
}

/** Opens the symbol editor page. Returns false when it can't open (read-only circuit, a drag running). */
export function openSymbolEditor(opts: OpenSymbolOptions = {}): boolean {
  // a drag running on the circuit would be cut off half-done (and its next update land on the symbol page)
  if (inGesture()) return false;
  if (readOnly(S())) {
    readOnlyNotice();
    return false;
  }
  if (S().symbolSession) {
    // switching symbols (a type of the one open, say): only once this one is saved or dropped
    if (symbolDirty()) {
      toast('Save or cancel the symbol you are editing first', 'info');
      return false;
    }
    closeSymbolEditor();
  }
  // read after the page above was closed: the stash must snapshot the real circuit, not a symbol page
  const s = S();
  const editing = opts.editing ?? null;
  const original: SymbolDef | null = editing ? getSymbol(S().doc, editing) : null;
  let meta: SymbolSource;
  let doc: CircuitDoc;
  if (original) {
    const src = sourceOf(original);
    const keep = original.custom || !!original.variantOf; // editing a type keeps its id/name
    meta = {
      ...src,
      id: keep ? original.id : '',
      name: keep ? original.name : `${original.name} (custom)`,
      category: keep ? original.category : 'My symbols',
    };
    doc = symbolDoc(meta.name, original.prims, original.ports, storedPage(src));
  } else if (opts.fromSelection?.length) {
    meta = blankMeta();
    doc = selectionDoc(S().doc, opts.fromSelection);
  } else {
    meta = blankMeta();
    const starter = compileSource({ ...meta, draw: STARTER, ports: '1:0,20 2:80,20' });
    doc = symbolDoc(meta.name, starter.prims, starter.ports);
  }
  delete meta.page;
  doc.settings = { ...doc.settings, grid: S().doc.settings.grid, snap: true, titleBlock: false };
  doc.name = meta.name;
  const draft = opts.fromSelection?.length ? null : readSymbolDraft(editing ?? '');
  const session: SymbolSession = {
    editing,
    meta,
    originalPorts: Object.fromEntries(pagePins(doc).filter(p => !p.hidden).map(p => [p.id, pinId(p.ref)])),
    seedIds: opts.fromSelection?.length ? [...opts.fromSelection] : null,
    customising: !!original && !original.custom && !original.variantOf,
    metaDirty: false,
    draft,
    stash: { doc: s.doc, page: s.page, past: s.past, future: s.future, dirty: s.dirty, filePath: s.filePath, view: s.view, selection: s.selection, scope: s.scope },
  };
  set({
    ...(s.leftTab === 'check' ? { leftTab: 'library' as const } : {}),
    symbolSession: session,
    doc,
    page: undefined,
    past: [],
    future: [],
    selection: [],
    scope: undefined,
    wirePart: null,
    highlight: null,
    placing: null,
    tool: 'select',
    contextMenu: null,
    dialog: null,
    editingSymbol: null,
    symbolSeed: null,
    rightPanel: typeof window === 'undefined' || !(window.innerWidth < 680),
  });
  // frame the symbol once the canvas has the new page
  frameSymbolPage();
  return true;
}

/** The selected items of `src`, copied into a page of their own (connections to anything left out come loose where they were). */
function selectionDoc(src: CircuitDoc, ids: string[]): CircuitDoc {
  const doc = symbolDoc('New symbol', [], []);
  const take = new Set(ids.filter((id) => src.items[id] && !src.items[id].hidden));
  for (const id of take) {
    const it = structuredClone(src.items[id]) as Item;
    delete it.page;
    if (it.type === 'wire') {
      const orig = src.items[id];
      // the route as drawn: an end let go below must not re-route the wire
      if (orig.type === 'wire' && [orig.a, orig.b].some((ep) => (ep.kind === 'port' && !take.has(ep.comp)) || (ep.kind === 'junction' && !take.has(ep.id))))
        it.pts = wirePolyline(src, orig).slice(1, -1);
      for (const end of ['a', 'b'] as const) {
        const ep = it[end];
        if (ep.kind === 'port' && !take.has(ep.comp)) {
          const c = src.items[ep.comp];
          const pos = c?.type === 'component' ? portPosition(src, c, ep.port) : null;
          it[end] = pos ? { kind: 'free', x: pos.pt.x, y: pos.pt.y } : { kind: 'free', x: 0, y: 0 };
        } else if (ep.kind === 'junction' && !take.has(ep.id)) {
          const j = src.items[ep.id];
          it[end] = j?.type === 'junction' ? { kind: 'free', x: j.x, y: j.y } : { kind: 'free', x: 0, y: 0 };
        }
      }
    }
    if (it.type === 'shape') {
      // ends glued to something left behind stay where they are drawn
      if (isConnector(it)) detachConnector(src, it, { from: !!it.from && !take.has(it.from.id), to: !!it.to && !take.has(it.to.id) });
      if (it.anchor?.id && !take.has(it.anchor.id)) {
        const at = calloutAnchor(src, src.items[id] as typeof it);
        it.anchor = at ? { dx: 0, dy: 0, x: at.x, y: at.y } : { dx: 0, dy: 0, x: it.anchor.x, y: it.anchor.y };
      }
      if (it.from && !take.has(it.from.id)) delete it.from;
      if (it.to && !take.has(it.to.id)) delete it.to;
    }
    if (it.type === 'component') {
      const def = src.symbols[it.symbol];
      if (def) doc.symbols[def.id] = def;
      if (def?.variantOf && src.symbols[def.variantOf]) doc.symbols[def.variantOf] = src.symbols[def.variantOf];
    }
    doc.items[id] = it;
  }
  for (const it of Object.values(doc.items)) {
    if (!it.group) continue;
    for (const g of groupChain(src, it.group)) if (src.groups[g]) doc.groups[g] = structuredClone(src.groups[g]);
  }
  return doc;
}

function pageChanged(): boolean {
  const s = S();
  return !!s.symbolSession && (s.past.length > 0 || s.symbolSession.metaDirty);
}

/** Whether closing the symbol page would lose something: edits, or a recovered draft not yet restored or dismissed. */
export function symbolDirty(): boolean {
  return pageChanged() || !!S().symbolSession?.draft;
}

/** Changes the symbol's own fields (name, prefix, …). */
export function setSymbolMeta(patch: Partial<SymbolSource>) {
  const s = S().symbolSession;
  if (!s) return;
  set({ symbolSession: { ...s, meta: { ...s.meta, ...patch }, metaDirty: true } });
  if (patch.name !== undefined) set((st) => ({ doc: { ...st.doc, name: patch.name! } }));
  scheduleSymbolDraft();
}

/** Puts the kept unsaved page back. */
export function restoreSymbolDraft() {
  const s = S().symbolSession;
  const d = s?.draft;
  if (!s || !d) return;
  const doc = symbolDoc(d.meta.name, [], [], d.page);
  doc.settings = S().doc.settings;
  set({ symbolSession: { ...s, originalPorts: d.originalPorts ?? s.originalPorts, meta: { ...d.meta }, metaDirty: true, draft: null }, past: [...S().past, S().doc], future: [], doc, selection: [] });
  frameSymbolPage();
}

export function dismissSymbolDraft() {
  const s = S().symbolSession;
  if (!s) return;
  clearSymbolDraft(s.editing ?? '');
  set({ symbolSession: { ...s, draft: null } });
  if (pageChanged()) scheduleSymbolDraft();
}

/** Leaves the symbol page without saving; the circuit comes back as it was. */
export function closeSymbolEditor() {
  const s = S().symbolSession;
  if (!s) return;
  clearTimeout(draftTimer);
  draftTimer = undefined;
  // a "from selection" page keeps no draft of its own, so it must not drop the new symbol's
  if (!s.seedIds) clearSymbolDraft(s.editing ?? '');
  // A floating copy may still hold a symbol-page snapshot. Cancel it before restoring the circuit.
  if (inGesture()) endGesture(false);
  const st = s.stash;
  set({
    symbolSession: null,
    doc: st.doc,
    page: st.page,
    past: st.past,
    future: st.future,
    dirty: st.dirty,
    filePath: st.filePath,
    view: st.view,
    selection: st.selection.filter((id) => st.doc.items[id]),
    scope: st.scope,
    wirePart: null,
    highlight: null,
    placing: null,
    tool: 'select',
    contextMenu: null,
  });
}

export function symbolProblem(doc = S().doc): string | null {
  try {
    const built = pageToSymbol(doc);
    return built && (built.prims.length || built.ports.length) ? null : 'Draw a shape or add a pin to save';
  } catch (e) {
    return (e as Error).message;
  }
}

const slug = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 24) || 'symbol';

/**
 * Saves the page as the symbol (a copy with `asNew`) and goes back to the
 * circuit. Returns an error message instead when the page can't become a symbol.
 */
export function saveSymbolEditor(asNew = false): string | null {
  const s = S().symbolSession;
  if (!s) return null;
  if (readOnly(S())) {
    readOnlyNotice();
    return 'The circuit can’t be changed right now';
  }
  if (s.draft) return 'Restore or discard the recovered draft before saving';
  if (inGesture()) return 'Finish placing or moving the selection before saving';
  let built;
  try {
    built = pageToSymbol(S().doc);
  } catch (e) {
    return (e as Error).message;
  }
  if (!built || (!built.prims.length && !built.ports.length)) return 'Draw something first: the symbol is empty';
  const page = pageOf(S().doc);
  const renamed = new Map<string, string | null>();
  for (const pin of pagePins(page)) {
    const old = s.originalPorts[pin.id];
    if (!pin.hidden && old && old !== pinId(pin.ref)) renamed.set(old, pinId(pin.ref));
  }
  // A surviving marker can take a deleted pin's name. Do not silently
  // connect both old leads to it. A regenerated page still matches by name.
  for (const name of renamed.values()) {
    if (name && !renamed.has(name)) renamed.set(name, null);
  }
  const src: SymbolSource = {
    ...s.meta,
    w: built.w,
    h: built.h,
    draw: primsToDsl(built.prims),
    ports: built.ports.map((p) => `${p.id}:${p.x},${p.y}`).join(' '),
    page,
  };
  const { meta, seedIds, customising } = s;
  const originalId = s.editing;
  const origin = built.origin;
  // the circuit the symbol goes back into (set aside while the page is open)
  const circuit = s.stash.doc;

  // build (and so check) the symbol while the page is still open: a failure keeps the editor and its draft
  let variant: { def: SymbolDef; mergedBase: SymbolDef; variantName: string } | null = null;
  let def: SymbolDef;
  try {
    if (meta.variantOf) {
      // ---- an extra "type" of an existing symbol ----
      const base = getSymbol(circuit, meta.variantOf);
      const variantName = (meta.variantName ?? '').trim() || `Type ${(base.variants?.length ?? 0) + 2}`;
      const vid = !asNew && meta.id ? meta.id : `user-type-${slug(variantName)}-${uid('').slice(-5)}`;
      def = compileSource({ ...src, id: vid, name: base.name, category: base.category, prefix: base.prefix, value: meta.value || base.value || '', variants: undefined });
      // the type inherits the base's identity, labels and fields
      def.name = base.name;
      def.category = base.category;
      def.prefix = base.prefix;
      def.fields = base.fields;
      def.hideLabels = base.hideLabels;
      def.valueIsLabel = base.valueIsLabel;
      def.variantOf = base.id;
      def.variantName = variantName;
      const ref: VariantRef = { id: vid, name: variantName };
      variant = { def, mergedBase: { ...base, variants: [...(base.variants ?? []).filter((v) => v.id !== ref.id), ref] }, variantName };
    } else {
      // ---- a standalone symbol ----
      const id = !asNew && meta.id ? meta.id : `user-${slug(meta.name)}-${uid('').slice(-5)}`;
      // keep the current type list only when overwriting the same symbol; a copy starts without its types
      const existing = !asNew && meta.id ? getSymbol(circuit, id) : null;
      def = compileSource({ ...src, id, variants: existing?.id === id ? existing.variants : undefined });
    }
  } catch (e) {
    return (e as Error).message || 'This symbol can’t be saved';
  }

  // Persist the whole family atomically before dropping the draft or changing the circuit.
  try {
    mergeUserSymbols(variant ? { [def.id]: def, [variant.mergedBase.id]: variant.mergedBase } : { [def.id]: def });
  } catch {
    return 'Couldn’t save to this device. Check available storage and browser permissions. Your drawing is still open.';
  }
  closeSymbolEditor();

  if (variant) {
    const { def: vdef, mergedBase, variantName } = variant;
    mutate((d) => {
      const before = current(d) as CircuitDoc;
      const had = !!d.symbols[vdef.id];
      d.symbols[vdef.id] = vdef;
      d.symbols[mergedBase.id] = mergedBase;
      if (had) followSymbol(before, d as CircuitDoc, vdef.id, renamed);
    }, undefined, { allPages: true });
    toast(`Added “${variantName}” as a type of ${mergedBase.name}`, 'success');
    return null;
  }

  const id = def.id;
  // made from a selection: one undoable step swaps those items for the new symbol, where they were
  if (seedIds) {
    let placed = '';
    mutate((d) => void (placed = replaceWithInstance(d as CircuitDoc, seedIds, def, origin)));
    set({ selection: placed ? [placed] : [] });
    toast(`Saved “${def.name}” and placed it in place of the selection`, 'success');
    return null;
  }
  // keep the document copy in sync so placed parts update; their wires follow pins that moved,
  // and ends on pins that are gone let go instead of hanging on to nothing
  if (S().doc.symbols[id])
    mutate((d) => {
      const before = current(d) as CircuitDoc;
      d.symbols[id] = def;
      followSymbol(before, d as CircuitDoc, id, renamed);
    }, undefined, { allPages: true });
  // customising a built-in symbol for selected parts swaps it in for them
  if (customising && originalId) {
    const targets = S().selection.filter((sid) => {
      const it = S().doc.items[sid];
      return it?.type === 'component' && it.symbol === originalId;
    });
    if (targets.length) {
      mutate((d) => {
        const before = current(d) as CircuitDoc;
        d.symbols[id] = def;
        for (const t of targets) {
          const c = d.items[t];
          if (c.type === 'component') c.symbol = id;
        }
        followParts(before, d as CircuitDoc, new Set(targets), false, renamed);
        cleanup(d as CircuitDoc);
      });
    }
  }
  toast(`Saved “${def.name}” to My symbols`, 'success');
  return null;
}

/** After a symbol's drawing changed: the wires on every part using it follow its pins (on every page). */
function followSymbol(before: CircuitDoc, d: CircuitDoc, symbolId: string, renamed: ReadonlyMap<string, string | null>) {
  const parts = Object.values(d.items).filter((it) => it.type === 'component' && it.symbol === symbolId).map((it) => it.id);
  if (!parts.length) return;
  followParts(before, d, new Set(parts), false, renamed);
  cleanup(d);
}

/** Removes a type from a base symbol; parts using it fall back to the base drawing. */
export function removeSymbolType(baseId: string, vid: string) {
  const s = S().symbolSession;
  const docOf = () => s?.stash.doc ?? S().doc;
  const base = getSymbol(docOf(), baseId);
  const merged: SymbolDef = { ...base, variants: (base.variants ?? []).filter((v) => v.id !== vid) };
  saveUserSymbol(merged);
  deleteUserSymbol(vid);
  const before = docOf();
  const strip = (d: CircuitDoc) => {
    d.symbols[baseId] = merged;
    delete d.symbols[vid];
    const parts = new Set<string>();
    for (const it of Object.values(d.items)) {
      if (it.type !== 'component' || it.symbol !== vid) continue;
      it.symbol = baseId;
      parts.add(it.id);
    }
    followParts(before, d, parts, false);
  };
  if (s) {
    // the circuit is set aside while the page is open: change it there (an undo step of its own)
    const next = structuredClone(s.stash.doc);
    strip(next);
    set({ symbolSession: { ...s, stash: { ...s.stash, doc: next, past: [...s.stash.past, s.stash.doc], future: [], dirty: true } } });
  } else mutate((d) => strip(d as CircuitDoc), undefined, { allPages: true });
  toast(`Removed that type of ${base.name}`, 'success');
}

export { PIN_SYMBOL };

/** Replaces everything on the symbol page with a drawing and its pins (chip builder, SVG import, code). One undo step. */
export function replaceSymbolPage(prims: import('../model/types').Prim[], ports: import('../model/types').PortDef[], generator?: CircuitDoc['generator'], pinLabels?: number[]) {
  if (!S().symbolSession) return;
  mutate(
    (d) => {
      for (const id of Object.keys(d.items)) delete d.items[id];
      d.groups = {};
      d.generator = generator;
      const fresh = symbolDoc('', prims, ports);
      // Generated primitives convert one-to-one into shapes. Keep a link to the
      // name text so a pin rename leaves the number and title alone.
      if (pinLabels) {
        const shapes = Object.values(fresh.items);
        pagePins(fresh).forEach((pin, i) => { pin.pinLabelId = shapes[pinLabels[i]]?.id; });
      }
      // ids are fresh: copy them over as they are
      for (const [id, it] of Object.entries(fresh.items)) d.items[id] = it;
    },
    [],
    { allPages: true },
  );
  frameSymbolPage();
}

/** The page as symbol code (drawing and pin list), for the Code tab. */
export function symbolCode(): { draw: string; ports: string } {
  try {
    const s = pageToSymbol(S().doc);
    if (!s) return { draw: '', ports: '' };
    return { draw: primsToDsl(s.prims), ports: s.ports.map((p) => `${p.id}:${p.x},${p.y}`).join(' ') };
  } catch {
    return { draw: '', ports: '' };
  }
}
