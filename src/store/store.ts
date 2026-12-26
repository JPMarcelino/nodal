import { produce, type Draft } from 'immer';
import { create } from 'zustand';
import { createDoc, groupMembers, normalizeDoc, topGroup, type ShapeTool, type ShapeToolStyle } from '../model/doc';
import { setUserLibrary, usedSymbols } from '../model/registry';
import { sampleDoc } from '../model/sample';
import type { SelectionDrawing } from '../model/fromSelection';
import type { SymbolSource } from '../model/symbols/dsl';
import type { SymbolDraft } from './symbolSession';
import type { CircuitDoc, Dash, Item, Point, Rect, SymbolDef, Tool, WireAngle } from '../model/types';
import { settleEdit } from '../model/settle';
import { editPage, itemPage, mergeView, multiPage, normalizePages, resolvePage, viewDoc } from '../model/pages';

export interface View {
  x: number;
  y: number;
  zoom: number;
}

/** Pending "draw a rectangle and export its contents" job (the Export dialog then previews it). */
export interface ExportAreaJob {
  kind: 'png' | 'svg';
}

/** What the Export dialog exports and previews: the page (empty), some items, or a drawn area. */
export interface ExportScope {
  ids?: string[];
  clip?: Rect;
  /** The Export dialog opens on "All pages" (a picture of every page, in one .zip). */
  allPages?: boolean;
}

export interface Placing {
  symbol: string;
  rot: 0 | 90 | 180 | 270;
  flipX: boolean;
  /** Keep placing copies after each click. */
  repeat: boolean;
}

/** A node or segment of a wire, or a polygon corner (edit points tool), selected for deletion. */
export interface WirePartSel {
  /** Wire or polygon id. */
  wire: string;
  kind: 'node' | 'segment';
  index: number;
}

export interface ContextMenuState {
  x: number;
  y: number;
  world: Point;
  target: string | null;
}

export type Dialog = null | 'palette' | 'find' | 'shortcuts' | 'settings' | 'symbol-editor' | 'about' | 'export' | 'share' | 'video';

export interface Prefs {
  theme: 'dark' | 'light';
  keymap: Record<string, string[]>;
  /** Custom keys of the Cadence scheme. */
  keymapCadence: Record<string, string[]>;
  wheel: 'zoom' | 'pan';
  /** What one finger does on a touch screen: draw (use tools), pan, or pan once a stylus has been used. */
  touch: 'auto' | 'draw' | 'pan';
  autosave: boolean;
  showMinimap: boolean;
  showPortMarkers: boolean;
  uiScale: number;
  /** Shortcut scheme: Nodal's own, or Cadence Virtuoso schematic bindkeys. */
  shortcuts: 'nodal' | 'cadence';
  /** New wires route around instances and stay off unrelated terminals. */
  wireAvoid: boolean;
  /** Alignment guides (and snapping to them) while moving. */
  alignGuides: boolean;
  /** Equal-spacing guides (and snapping to them) while moving. */
  spacingGuides: boolean;
  /** Part names and values line up with guides too, and get guides when dragged. */
  labelGuides: boolean;
  /** Widths of the library (left) and properties (right) panels, in px. */
  leftWidth: number;
  rightWidth: number;
  /** Angles new wires are drawn at. */
  wireAngle: WireAngle;
  /** Image exports: paint the canvas colour behind the drawing (unset = yes), and the PNG resolution (unset = 3×). */
  exportBackground?: boolean;
  exportScale?: number;
  /** PNG and SVG exports carry the circuit so they can be opened again (unset = yes). */
  exportScene?: boolean;
  /** Theme of every image export (unset = the app's theme). */
  exportTheme?: 'light' | 'dark';
  /** The drawing format the Export dialog has picked (unset = PNG). */
  exportFormat?: 'png' | 'svg' | 'dxf';
  /** Tool lock: placing a part keeps the part armed instead of returning to Select. */
  toolLock: boolean;
  /** The quiet hint line at the bottom of the canvas: the next useful action for the tool in hand. */
  showHints: boolean;
  /** Settings of each shape tool, for the shapes it draws next (the side panel shows them while the tool is in hand). */
  toolStyles?: Partial<Record<ShapeTool, ShapeToolStyle>>;
  /** A wire started on another wire (or its junction, end, or a pin it is on) takes that wire's style. */
  wireMatchStart?: boolean;
}


/** The symbol editor page in use (see store/symbolSession): the circuit is set aside meanwhile. */
export interface SymbolSession {
  /** Symbol being edited; null = a new one. */
  editing: string | null;
  /** The symbol's own fields (name, prefix, value…); its drawing and pins come from the page when saved. */
  meta: SymbolSource;
  /** Original port ids keyed by editor marker id, stable through pin renames and swaps. */
  originalPorts: Record<string, string>;
  /** Items of the circuit the page was made from; saving swaps them for one instance of the symbol. */
  seedIds: string[] | null;
  /** Editing a built-in symbol: saving makes a custom copy (swapped in for selected parts using it). */
  customising: boolean;
  /** The fields were changed. */
  metaDirty: boolean;
  /** Unsaved work kept from an earlier visit, offered for restoring. */
  draft: SymbolDraft | null;
  /** The circuit as it was when the page opened, with its history and view. */
  stash: Pick<AppState, 'doc' | 'page' | 'past' | 'future' | 'dirty' | 'filePath' | 'view' | 'selection' | 'scope'>;
}

export interface Toast {
  id: number;
  text: string;
  kind: 'info' | 'error' | 'success';
  /** How long it stays up, in ms. */
  ms?: number;
}

export interface AppState {
  doc: CircuitDoc;
  /** Page shown on the canvas (view state: not undoable, not saved in the file); unset = the first page. */
  page?: string;
  selection: string[];
  /** A node or segment of the selected wire, for part-level deletion. */
  wirePart: WirePartSel | null;
  /** Group currently entered (double-click into a group). */
  scope?: string;
  tool: Tool;
  /** Alt move (Shift+M): moving leaves connections behind instead of dragging wires along. */
  altMove: boolean;
  view: View;
  past: CircuitDoc[];
  future: CircuitDoc[];
  dirty: boolean;
  filePath: string | null;
  placing: Placing | null;
  /** Shape preset armed for drawing (id in model/shapePresets); the rect tool draws it. */
  shapePreset: string | null;
  highlight: Set<string> | null;
  /** Items hovered in the layers panel (outlined on the canvas). */
  layerHover: string[];
  contextMenu: ContextMenuState | null;
  dialog: Dialog;
  editingSymbol: string | null;
  /** The symbol editor page is open in place of the circuit. */
  symbolSession: SymbolSession | null;
  /** Drawing made from a selection, opened in the symbol editor; saving replaces those items with the new symbol. */
  symbolSeed: (SelectionDrawing & { ids: string[] }) | null;
  leftPanel: boolean;
  rightPanel: boolean;
  ercMarkers: boolean;
  ercErrorsOnly: boolean;
  leftTab: 'library' | 'layers' | 'nets' | 'check' | 'history';
  prefs: Prefs;
  userLibrary: Record<string, SymbolDef>;
  favorites: string[];
  recent: string[];
  toasts: Toast[];
  cursor: Point;
  /** Whether the mouse is over the canvas (so paste can land under it). */
  pointerOnCanvas: boolean;
  canvasSize: { w: number; h: number };
  /** Wire style applied to newly drawn wires. */
  wireBrush: { color?: string; width?: number; radius?: number; dash?: Dash } | null;
  /** When set, the next drag on the canvas defines an export rectangle. */
  exportArea: ExportAreaJob | null;
  exportScope: ExportScope | null;
  /** Viewing someone else's live session: the circuit can't be changed. */
  viewOnly: boolean;
  /**
   * View mode, the user's own read-only switch: look, select, find, trace and
   * export, but nothing changes the circuit. Separate from `viewOnly` (which
   * the live session owns), so turning it off never lets a session guest edit.
   */
  viewMode: boolean;
  /** The floating stats panel is open. */
  statsOpen: boolean;
}

const LS = {
  doc: 'nodal.doc',
  prefs: 'nodal.prefs',
  lib: 'nodal.library',
  fav: 'nodal.favorites',
  recent: 'nodal.recent',
  /** Last page open per document id. */
  pages: 'nodal.pages',
};

function load<T>(key: string, fallback: T): T {
  try {
    const raw = localStorage.getItem(key);
    return raw ? (JSON.parse(raw) as T) : fallback;
  } catch {
    return fallback;
  }
}

const DEFAULT_PREFS: Prefs = {
  theme: 'dark',
  keymap: {},
  keymapCadence: {},
  wheel: 'zoom',
  touch: 'auto',
  autosave: true,
  showMinimap: true,
  showPortMarkers: false,
  uiScale: 1,
  shortcuts: 'nodal',
  wireAvoid: true,
  alignGuides: true,
  spacingGuides: true,
  labelGuides: true,
  leftWidth: 280,
  rightWidth: 290,
  wireAngle: 'ortho',
  toolLock: false,
  showHints: true,
};

/** Nothing kept from an earlier visit: this is someone's first look (they get the example and an intro). */
export const firstVisit = (() => {
  try {
    return !localStorage.getItem(LS.doc) && !localStorage.getItem(LS.prefs);
  } catch {
    return false;
  }
})();

function initialDoc(): CircuitDoc {
  try {
    const raw = localStorage.getItem(LS.doc);
    if (raw) return normalizeDoc(JSON.parse(raw));
  } catch {
    /* ignore corrupt autosave */
  }
  return sampleDoc();
}

const userLibrary = load<Record<string, SymbolDef>>(LS.lib, {});
setUserLibrary(userLibrary);

/** The page last open in a document (restored when it is opened again). */
function lastPage(doc: CircuitDoc): string | undefined {
  const p = doc.id ? load<Record<string, string>>(LS.pages, {})[doc.id] : undefined;
  return p && resolvePage(doc, p) === p ? p : undefined;
}

const startDoc = initialDoc();

export const useStore = create<AppState>(() => ({
  doc: startDoc,
  page: lastPage(startDoc),
  selection: [],
  wirePart: null,
  scope: undefined,
  tool: 'select',
  altMove: false,
  view: { x: 0, y: 0, zoom: 1 },
  past: [],
  future: [],
  dirty: false,
  filePath: null,
  placing: null,
  shapePreset: null,
  highlight: null,
  layerHover: [],
  contextMenu: null,
  dialog: null,
  editingSymbol: null,
  symbolSession: null,
  symbolSeed: null,
  leftPanel: true,
  rightPanel: true,
  ercMarkers: false,
  ercErrorsOnly: false,
  leftTab: 'library',
  prefs: { ...DEFAULT_PREFS, ...load<Partial<Prefs>>(LS.prefs, {}) },
  userLibrary,
  favorites: load<string[]>(LS.fav, []),
  recent: load<string[]>(LS.recent, []),
  toasts: [],
  cursor: { x: 0, y: 0 },
  pointerOnCanvas: false,
  canvasSize: { w: 800, h: 600 },
  wireBrush: null,
  exportArea: null,
  exportScope: null,
  viewOnly: false,
  viewMode: false,
  statsOpen: false,
}));

export const S = () => useStore.getState();

/** Key of the View mode command, for messages (set by the command table, which knows the bindings). */
export const viewModeKey = { label: () => '' };

/** Whether the circuit can't be changed right now: View mode, or a view-only live session. */
export const readOnly = (s: Pick<AppState, 'viewOnly' | 'viewMode'> = S()) => s.viewOnly || s.viewMode;
export const set = (p: Partial<AppState> | ((s: AppState) => Partial<AppState>)) => useStore.setState(p);

let lastReadOnlyNotice = 0;
/**
 * Tells the user why an edit did nothing while the circuit is read-only (at
 * most every few seconds). Lives in the store so the file / import code can
 * use it without importing the action layer (which imports them).
 */
export function readOnlyNotice() {
  if (Date.now() - lastReadOnlyNotice < 3000) return;
  lastReadOnlyNotice = Date.now();
  if (S().viewOnly) return toast('This live session is view-only. Leave it to work on your own circuit.', 'info');
  const k = viewModeKey.label();
  toast(`View mode: the circuit can’t be changed${k ? ` (${k} to edit)` : ''}`, 'info');
}

/** The circuit itself, also while the symbol editor page stands in for it (live sessions share this one). */
export const sharedDoc = (s: Pick<AppState, 'doc' | 'symbolSession'> = S()) => s.symbolSession?.stash.doc ?? s.doc;

/** The document as the canvas sees it: only the active page's items (see model/pages). */
export const vdoc = () => viewDoc(S().doc, S().page);
/** Hook form of vdoc. */
export const useViewDoc = () => useStore((s) => viewDoc(s.doc, s.page));
/** The active page's id (always one that exists). */
export const activePage = () => resolvePage(S().doc, S().page);

/**
 * Shows the page holding `ids` (staying on the active page when some of them
 * are on it) and returns those of them on the page shown.
 */
export function goToItems(ids: string[]): string[] {
  const doc = S().doc;
  const here = activePage();
  const known = ids.filter((id) => doc.items[id]);
  const on = (p: string) => known.filter((id) => itemPage(doc, doc.items[id]) === p);
  if (!known.length || on(here).length) return on(here);
  const p = itemPage(doc, doc.items[known[0]]);
  setPage(p);
  return on(p);
}

/** Pan and zoom each page was last seen at (this session only), keyed by document and page. */
const pageViews = new Map<string, View>();

/**
 * Shows another page; the selection and anything tied to the old page are
 * dropped. Each page comes back where it was last seen; returns false when
 * this page has not been shown yet (the view is left as it is).
 */
export function setPage(page: string): boolean {
  // a drag edits the page it started on (gestureUpdate folds into gestureBase);
  // switching under it would discard the running drag or edit the wrong page
  if (inGesture()) return false;
  const s = S();
  const p = resolvePage(s.doc, page);
  const cur = resolvePage(s.doc, s.page);
  if (p === cur) return true;
  pageViews.set(`${s.doc.id}:${cur}`, s.view);
  const seen = pageViews.get(`${s.doc.id}:${p}`);
  set({ page: p, selection: [], wirePart: null, highlight: null, layerHover: [], contextMenu: null, scope: undefined, placing: null, exportArea: null, exportScope: null, ...(seen ? { view: seen } : {}) });
  if (!s.doc.id) return !!seen;
  const all = load<Record<string, string>>(LS.pages, {});
  delete all[s.doc.id];
  // newest last; only the most recent documents are remembered
  const kept = Object.entries({ ...all, [s.doc.id]: p }).slice(-50);
  try {
    localStorage.setItem(LS.pages, JSON.stringify(Object.fromEntries(kept)));
  } catch {
    /* ignore */
  }
  return !!seen;
}

/* ------------------------------------------------------------------ */
/* History-aware mutation                                              */
/* ------------------------------------------------------------------ */

const HISTORY_LIMIT = 300;

/**
 * Set by agent/guard: why a local edit from `before` to `after` may not go
 * ahead (it would change work an AI agent is still doing), or null. Checked by
 * every local edit path; the agent's own changes come in through applyExternal.
 */
export const editGuard: { check?: (before: CircuitDoc, after: CircuitDoc) => string | null; notice?: (why: string) => void } = {};

function guarded(before: CircuitDoc, after: CircuitDoc): boolean {
  if (before === after || !editGuard.check) return false;
  const why = editGuard.check(before, after);
  if (why) editGuard.notice?.(why);
  return !!why;
}

let gestureBase: CircuitDoc | null = null;
let allowGestureMutate = false;

/**
 * Runs `fn` with doc edits allowed despite a running gesture. Only the
 * gesture's own flows may use it (rotating a pointer-carried move); any other
 * edit now would be discarded by the gesture's next update.
 */
export function withGestureMutate<T>(fn: () => T): T {
  if (!gestureBase) return fn();
  allowGestureMutate = true;
  try {
    return fn();
  } finally {
    allowGestureMutate = false;
  }
}

/**
 * Records an edit as one undo step. It applies to the active page only (the
 * draft holds just that page's items; anything added lands on it), unless
 * `allPages` is set: page edits and document-wide changes such as renumbering.
 * Returns false when the edit was refused (View mode, read-only session, running gesture).
 */
export function mutate(recipe: (d: Draft<CircuitDoc>) => void, selection?: string[], opts?: { allPages?: boolean; settle?: boolean }): boolean {
  const s = S();
  if (readOnly(s)) {
    if (selection) set({ selection });
    return false;
  }
  // A running drag rebuilds the doc from its base on every move; any other
  // edit now would be discarded by the next update (or land in a stray undo
  // step), so it is ignored. The gesture's own flows opt back in above.
  if (gestureBase && !allowGestureMutate) return false;
  // the recipe's return value is ignored on purpose: Immer would otherwise use it as the new
  // document (e.g. `(d) => (d.settings.hops = 'arc')` returns 'arc' when nothing changed)
  const next = opts?.allPages
    ? produce(s.doc, (d) => {
        recipe(d);
      })
    : // parts placed or moved onto wires connect to them (not mid-drag: only when the edit is committed)
      editPage(s.doc, s.page, (d) => recipe(d), gestureBase || opts?.settle === false ? undefined : settleEdit);
  if (next === s.doc) {
    if (selection) set({ selection });
    return true;
  }
  if (guarded(s.doc, next)) return false;
  set({
    doc: next,
    past: gestureBase ? s.past : [...s.past.slice(-HISTORY_LIMIT), s.doc],
    future: gestureBase ? s.future : [],
    dirty: true,
    ...(selection ? { selection } : {}),
  });
  return true;
}

/** Starts a continuous edit (drag); intermediate states are not recorded. */
/** Document to restore on cancel / record for undo; differs from gestureBase when the gesture started from a staged change (a copy being placed). */
let gestureUndo: CircuitDoc | null = null;

export function beginGesture(undoBase?: CircuitDoc) {
  gestureBase = S().doc;
  gestureUndo = undoBase ?? gestureBase;
}

/** Makes the current document the base later gestureUpdate calls apply to (undo still returns to where the gesture began). */
export function rebaseGesture() {
  if (gestureBase) gestureBase = S().doc;
}

/** Re-applies a recipe against the gesture's starting document. */
export function gestureUpdate(recipe: (d: Draft<CircuitDoc>, base: CircuitDoc) => void) {
  if (!gestureBase || readOnly()) return;
  const base = gestureBase;
  const next = editPage(base, S().page, recipe);
  if (guarded(base, next)) return;
  set({ doc: next });
}

/** Settles a committed gesture on the active page (see settleEdit). */
function settlePage(base: CircuitDoc, doc: CircuitDoc): CircuitDoc {
  const page = S().page;
  const view = viewDoc(doc, page);
  return mergeView(doc, view, settleEdit(viewDoc(base, page), view), page);
}

export function endGesture(commit = true) {
  const base = gestureUndo;
  gestureBase = null;
  gestureUndo = null;
  if (!base) return;
  const s = S();
  // going back to where the gesture began: anything it created (a placed copy) is gone again
  const restore = () => set({ doc: base, selection: s.selection.filter((id) => base.items[id]) });
  if (!commit || readOnly(s)) {
    restore();
    return;
  }
  if (s.doc === base) return;
  const settled = settlePage(base, s.doc);
  if (guarded(base, settled)) {
    restore();
    return;
  }
  set({ doc: settled, past: [...s.past.slice(-HISTORY_LIMIT), base], future: [], dirty: true });
}

export const inGesture = () => gestureBase !== null;

/** Document the running gesture applies its updates to. */
export const gestureBaseDoc = () => gestureBase;

/** After undo / redo: shows the page the change was on when none of it is on the page in view. */
function followChange(from: CircuitDoc, to: CircuitDoc) {
  if (!multiPage(to) || from.items === to.items) return;
  const pages = new Set<string>();
  const note = (it: Item | undefined) => it && pages.add(itemPage(to, it));
  for (const id in to.items) {
    if (from.items[id] === to.items[id]) continue;
    note(to.items[id]);
    note(from.items[id]);
  }
  for (const id in from.items) if (!(id in to.items)) note(from.items[id]);
  if (pages.size && !pages.has(activePage())) setPage([...pages][0]);
}

/** The entered group, if it still exists in `doc` (undo can take a group away while you're inside it). */
const liveScope = (scope: string | undefined, doc: CircuitDoc) => (scope && doc.groups?.[scope] ? scope : undefined);

/** Told when undo / redo dropped a running drag, so the canvas lets go of it too (set by the canvas). */
export const gestureAbortHook: { run: (() => void) | null } = { run: null };

/** The selection kept after undo / redo: only items still there and on the page that ends up shown. */
function liveSelection(selection: string[], doc: CircuitDoc): string[] {
  const view = viewDoc(doc, activePage());
  return selection.filter((id) => view.items[id]);
}

export function undo() {
  // a drag in progress is dropped first (back to where it began), then the last step is undone
  if (inGesture()) {
    endGesture(false);
    gestureAbortHook.run?.();
  }
  const s = S();
  if (!s.past.length || readOnly(s)) return;
  const prev = s.past[s.past.length - 1];
  if (guarded(s.doc, prev)) return;
  set({ doc: prev, past: s.past.slice(0, -1), future: [s.doc, ...s.future], dirty: true, wirePart: null, scope: liveScope(s.scope, prev) });
  followChange(s.doc, prev);
  set({ selection: liveSelection(s.selection, prev) });
}

export function redo() {
  if (inGesture()) {
    endGesture(false);
    gestureAbortHook.run?.();
  }
  const s = S();
  if (!s.future.length || readOnly(s)) return;
  const next = s.future[0];
  if (guarded(s.doc, next)) return;
  set({ doc: next, future: s.future.slice(1), past: [...s.past, s.doc], dirty: true, wirePart: null, scope: liveScope(s.scope, next) });
  followChange(s.doc, next);
  set({ selection: liveSelection(s.selection, next) });
}

/**
 * Applies a change made by someone else in a live session. It is not undoable,
 * and it is written into the undo history too, so undo only ever reverts the
 * local user's own edits.
 */
export function applyExternal(patch: (doc: CircuitDoc) => CircuitDoc) {
  const s = S();
  const sym = s.symbolSession;
  if (sym) {
    // the symbol page is open: the change goes to the circuit set aside behind it
    const st = sym.stash;
    const doc = patch(st.doc);
    set({ symbolSession: { ...sym, stash: { ...st, doc, past: st.past.map(patch), future: st.future.map(patch), selection: st.selection.filter((id) => doc.items[id]), scope: liveScope(st.scope, doc) } } });
    return;
  }
  if (gestureBase) {
    const same = gestureUndo === gestureBase;
    gestureBase = patch(gestureBase);
    gestureUndo = same ? gestureBase : gestureUndo && patch(gestureUndo);
  }
  const doc = patch(s.doc);
  // a node/segment sub-selection only survives if its wire was left untouched
  const wirePart = s.wirePart && doc.items[s.wirePart.wire] === s.doc.items[s.wirePart.wire] ? s.wirePart : null;
  set({ doc, past: s.past.map(patch), future: s.future.map(patch), selection: s.selection.filter((id) => doc.items[id]), wirePart, scope: liveScope(s.scope, doc) });
}

let autosavePaused = false;
/** Stops autosave from overwriting the local circuit (e.g. while a shared one is open). */
export function pauseAutosave(paused: boolean) {
  autosavePaused = paused;
}

export function replaceDoc(doc: CircuitDoc, filePath: string | null = null) {
  // the incoming document has nothing to do with a running drag: drop the
  // gesture instead of letting its next update clobber the new document
  if (inGesture()) endGesture(false);
  if (S().symbolSession) toast('Closed the symbol editor without saving', 'info');
  set({ ...(S().leftTab === 'check' ? { leftTab: 'library' as const } : {}), symbolSession: null, placing: null, doc, page: lastPage(doc), past: [], future: [], selection: [], scope: undefined, dirty: false, filePath, highlight: null, wirePart: null, exportArea: null, exportScope: null });
}

export function newDoc() {
  replaceDoc(createDoc());
}

/* ------------------------------------------------------------------ */
/* Selection                                                           */
/* ------------------------------------------------------------------ */

/** Expands ids to whole groups relative to the current scope. */
export function expandToGroups(ids: string[]): string[] {
  const { scope } = S();
  const doc = vdoc();
  const out = new Set<string>();
  for (const id of ids) {
    const it = doc.items[id];
    if (!it) continue;
    const g = topGroup(doc, it, scope);
    // hidden members of a group are not shown, so they are not picked either
    if (g) groupMembers(doc, g).forEach((m) => !doc.items[m]?.hidden && out.add(m));
    else out.add(id);
  }
  return [...out];
}

export function select(ids: string[], mode: 'replace' | 'add' | 'toggle' = 'replace') {
  const expanded = expandToGroups(ids);
  const cur = new Set(S().selection);
  // selecting items always drops any node/segment sub-selection
  if (mode === 'replace') return set({ selection: expanded, wirePart: null });
  if (mode === 'add') {
    expanded.forEach((id) => cur.add(id));
    return set({ selection: [...cur], wirePart: null });
  }
  const allIn = expanded.every((id) => cur.has(id));
  expanded.forEach((id) => (allIn ? cur.delete(id) : cur.add(id)));
  set({ selection: [...cur], wirePart: null });
}

/* ------------------------------------------------------------------ */
/* Notifications                                                       */
/* ------------------------------------------------------------------ */

let toastId = 0;
export function toast(text: string, kind: Toast['kind'] = 'info') {
  const id = ++toastId;
  const ms = kind === 'error' ? 6000 : 2600;
  // the same message again replaces the old one instead of stacking, and only the last few stay up
  set((s) => ({ toasts: [...s.toasts.filter((t) => t.text !== text), { id, text, kind, ms }].slice(-4) }));
  setTimeout(() => dismissToast(id), ms);
}

export function dismissToast(id: number) {
  set((s) => (s.toasts.some((t) => t.id === id) ? { toasts: s.toasts.filter((t) => t.id !== id) } : {}));
}

/* ------------------------------------------------------------------ */
/* Preferences & persistence                                           */
/* ------------------------------------------------------------------ */

/**
 * Theme, background and PNG resolution of every image export (dialog, menus,
 * shortcuts, right-click, area, clipboard), as last chosen in the Export
 * dialog; until a theme is chosen there it follows the app's, so the picture
 * looks like the canvas.
 */
export function imageExportOptions(): { theme: 'light' | 'dark'; background: boolean; scale: number; scene: boolean } {
  const p = S().prefs;
  return { theme: p.exportTheme ?? p.theme, background: p.exportBackground ?? true, scale: p.exportScale ?? 3, scene: p.exportScene ?? true };
}

/** Switches the theme with a quick cross-fade where the browser can (View Transitions), at once elsewhere. */
let themeTarget: Prefs['theme'] | null = null;
/** The theme being switched to, or the current one: a second quick toggle flips back from where the first is going. */
export const nextTheme = (): Prefs['theme'] => ((themeTarget ?? S().prefs.theme) === 'dark' ? 'light' : 'dark');

export function setTheme(theme: Prefs['theme']) {
  if (theme === (themeTarget ?? S().prefs.theme)) return;
  themeTarget = theme;
  const apply = () => {
    themeTarget = null;
    document.documentElement.dataset.theme = theme;
    setPrefs({ theme });
  };
  const doc = typeof document !== 'undefined' ? (document as Document & { startViewTransition?: (cb: () => void) => unknown }) : null;
  const still = typeof window !== 'undefined' && window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
  if (doc?.startViewTransition && !still) doc.startViewTransition(apply);
  else if (doc) apply();
  else setPrefs({ theme });
}

/** The settings a shape tool has for the next shape it draws. */
export const toolPreset = (tool: string): ShapeToolStyle | undefined => S().prefs.toolStyles?.[tool as ShapeTool];

export function setPrefs(p: Partial<Prefs>) {
  set((s) => ({ prefs: { ...s.prefs, ...p } }));
  localStorage.setItem(LS.prefs, JSON.stringify(S().prefs));
}

export function saveUserSymbol(def: SymbolDef) {
  mergeUserSymbols({ [def.id]: def });
}

/** Merges a set of symbols into "My symbols" (used by share / import). */
export function mergeUserSymbols(incoming: Record<string, SymbolDef>): void {
  const lib = { ...S().userLibrary, ...incoming };
  localStorage.setItem(LS.lib, JSON.stringify(lib));
  setUserLibrary(lib);
  set({ userLibrary: lib });
}

export function deleteUserSymbol(id: string) {
  const lib = { ...S().userLibrary };
  delete lib[id];
  setUserLibrary(lib);
  set({ userLibrary: lib });
  localStorage.setItem(LS.lib, JSON.stringify(lib));
}

/**
 * Deletes a symbol (and its extra types) from "My symbols". The open circuit
 * keeps its copy only while parts still use it; otherwise that copy goes too,
 * or the library tile would stay (the library also lists circuit symbols).
 */
export function removeSymbolFromLibrary(id: string): { inUse: number } {
  const { doc, userLibrary } = S();
  const ids = [id, ...Object.values({ ...doc.symbols, ...userLibrary }).filter((d) => d.variantOf === id).map((d) => d.id)];
  // same fold as registry.usedSymbols: a base counts as used while any of its types is placed
  const used = usedSymbols(doc);
  for (const sid of ids) deleteUserSymbol(sid);
  const unused = ids.filter((sid) => doc.symbols[sid] && !used.has(sid));
  if (unused.length) mutate((d) => unused.forEach((sid) => delete d.symbols[sid]));
  // distinct parts using the family (a part placed as a type counts once, not twice)
  const family = new Set(ids);
  const inUse = Object.values(doc.items).filter((it) => {
    if (it.type !== 'component') return false;
    if (family.has(it.symbol)) return true;
    const base = doc.symbols[it.symbol]?.variantOf;
    return !!base && family.has(base);
  }).length;
  return { inUse };
}

export function toggleFavorite(id: string) {
  const fav = S().favorites.includes(id) ? S().favorites.filter((f) => f !== id) : [...S().favorites, id];
  set({ favorites: fav });
  localStorage.setItem(LS.fav, JSON.stringify(fav));
}

export function pushRecent(id: string) {
  const recent = [id, ...S().recent.filter((r) => r !== id)].slice(0, 8);
  set({ recent });
  localStorage.setItem(LS.recent, JSON.stringify(recent));
}

let saveTimer: ReturnType<typeof setTimeout> | undefined;
useStore.subscribe((s, prev) => {
  // the symbol editor page keeps its own draft (store/symbolSession); the circuit set aside is unchanged
  if (s.symbolSession && prev.symbolSession && s.doc !== prev.doc) symbolDraftHook.run?.();
  if (sharedDoc(s) === sharedDoc(prev) || !s.prefs.autosave || autosavePaused) return;
  clearTimeout(saveTimer);
  saveTimer = setTimeout(autosaveNow, 600);
});

/** Set by store/symbolSession (which imports this module) to keep the page's draft. */
export const symbolDraftHook: { run?: () => void } = {};

function autosaveNow() {
  saveTimer = undefined;
  const doc = sharedDoc();
  // never overwrite the last good autosave with something that isn't a circuit
  if (!doc || typeof doc !== 'object' || doc.format !== 'nodal' || typeof doc.items !== 'object' || !doc.settings) return;
  try {
    localStorage.setItem(LS.doc, JSON.stringify(normalizePages(doc)));
    autosaveFailed = false;
  } catch {
    // quota exceeded (big pictures): say so once, and let the unload guard warn
    if (!autosaveFailed) toast('This circuit is too big to keep in the browser — save it to a file', 'error');
    autosaveFailed = true;
  }
}
let autosaveFailed = false;

if (typeof window !== 'undefined') {
  // an edit made just before the page goes away is still written
  window.addEventListener('pagehide', () => saveTimer !== undefined && (clearTimeout(saveTimer), autosaveNow()));
  // leaving with changes that exist nowhere else (autosave off, or not yet saved to the open file)
  window.addEventListener('beforeunload', (e) => {
    const s = S();
    // the symbol editor page keeps its own draft, but the circuit set aside behind it (and work
    // that is not drafted, a symbol made from the selection) still needs the warning
    const sym = s.symbolSession;
    // unsaved symbol work that no draft keeps (one made from a selection is never drafted)
    const symbolWork = !!sym && (!!sym.seedIds && (s.past.length > 0 || sym.metaDirty || s.dirty));
    const dirty = sym ? sym.stash.dirty || symbolWork : s.dirty;
    const doc = sharedDoc(s);
    // an empty circuit has nothing to lose, unless it is about to overwrite a file with nothing
    if (!dirty || (!Object.keys(doc.items).length && !(sym ? sym.stash.filePath : s.filePath)) || (s.prefs.autosave && !s.filePath && !autosaveFailed && !symbolWork)) return;
    e.preventDefault();
    e.returnValue = '';
  });
}

if (import.meta.env.DEV) (window as unknown as { __nodal: unknown }).__nodal = { S, set };
