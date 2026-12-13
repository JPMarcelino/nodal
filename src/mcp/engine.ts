import { produce, type Draft } from 'immer';
import { createDoc, normalizeDoc } from '../model/doc';
import { docPages, editPage, itemPage, normalizePages, resolvePage } from '../model/pages';
import { instanceSymbol } from '../model/registry';
import { settleEdit } from '../model/settle';
import type { CircuitDoc, ComponentItem, Item, Point } from '../model/types';

/**
 * The headless circuit engine behind the agent-first MCP server: it owns one
 * Nodal document in memory and edits it with Nodal's own model code (the same
 * functions the canvas uses), so routing, pin contacts, junctions, nets, the
 * rules check and exports behave exactly as in the app — without a browser.
 */

export class NodalError extends Error {
  constructor(
    public code: string,
    message: string,
  ) {
    super(message);
  }
}

export const fail = (code: string, message: string): never => {
  throw new NodalError(code, message);
};

/* eslint-disable @typescript-eslint/no-explicit-any */
export type P = Record<string, any>;

export const r1 = (v: number) => Math.round(v * 100) / 100;

export function num(v: unknown, what: string): number {
  if (typeof v === 'number' && Number.isFinite(v)) return v;
  if (typeof v === 'string' && v.trim() && Number.isFinite(Number(v))) return Number(v);
  return fail('bad_params', `${what} must be a number`);
}

/** A point from [x, y], {x, y} or "x,y". */
export function point(v: unknown, what: string): Point {
  if (Array.isArray(v) && v.length >= 2) return { x: num(v[0], `${what}[0]`), y: num(v[1], `${what}[1]`) };
  if (typeof v === 'string' && /^\s*-?[\d.]+\s*,\s*-?[\d.]+\s*$/.test(v)) {
    const [x, y] = v.split(',').map(Number);
    return { x, y };
  }
  if (v && typeof v === 'object') return { x: num((v as P).x, `${what}.x`), y: num((v as P).y, `${what}.y`) };
  return fail('bad_params', `${what} must be a point [x, y]`);
}

export const isPoint = (v: unknown) =>
  (Array.isArray(v) && v.length >= 2 && v.every((n) => typeof n === 'number')) ||
  (!!v && typeof v === 'object' && !Array.isArray(v) && typeof (v as P).x === 'number' && typeof (v as P).y === 'number' && (v as P).ref === undefined && (v as P).wire === undefined);

export const xy = (p: Point): [number, number] => [r1(p.x), r1(p.y)];

/** Levenshtein distance (small strings: refs, symbol ids, words). */
export function editDistance(a: string, b: string): number {
  let prev = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const cur = [i];
    for (let j = 1; j <= b.length; j++) cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    prev = cur;
  }
  return prev[b.length];
}

/** Refs of the parts (on `page` first), the closest to `key` first: for "did you mean" errors. */
export function suggestRefs(doc: CircuitDoc, key: string, page?: string): { near: string[]; all: string[] } {
  const parts = Object.values(doc.items).filter((i): i is ComponentItem => i.type === 'component' && !!i.ref);
  const on = page ? parts.filter((c) => itemPage(doc, c) === page) : parts;
  const all = [...new Set((on.length ? on : parts).map((c) => c.ref))].sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));
  const k = key.toLowerCase();
  const near = all
    .map((r) => ({ r, d: editDistance(k, r.toLowerCase()) }))
    .filter(({ r, d }) => d <= Math.max(1, Math.floor(r.length / 3)) || (k.length >= 2 && r.toLowerCase().startsWith(k)))
    .sort((a, b) => a.d - b.d)
    .slice(0, 5)
    .map(({ r }) => r);
  return { near, all };
}

/** An item id, or a part's reference (R1; any case) — preferring parts on `page`. */
export function resolveId(doc: CircuitDoc, key: unknown, page?: string): string {
  if (key && typeof key === 'object' && typeof (key as P).id === 'string') key = (key as P).id;
  if (typeof key !== 'string' && typeof key !== 'number') return fail('bad_params', `expected an item id or part ref, got ${JSON.stringify(key)}`);
  const k = String(key).trim();
  if (doc.items[k]) return k;
  const parts = Object.values(doc.items).filter((i): i is ComponentItem => i.type === 'component');
  let refs = parts.filter((c) => c.ref === k);
  if (!refs.length) refs = parts.filter((c) => c.ref.toLowerCase() === k.toLowerCase());
  if (refs.length) return (refs.find((c) => !page || itemPage(doc, c) === page) ?? refs[0]).id;
  const { near, all } = suggestRefs(doc, k, page);
  const hint = near.length ? ` — did you mean ${near.join(', ')}?` : '';
  const list = all.length ? ` (parts: ${all.slice(0, 40).join(', ')}${all.length > 40 ? ', …' : ''})` : ' (no parts yet)';
  return fail('not_found', `No item or part "${k}"${hint}${list}`);
}

export function resolveIds(doc: CircuitDoc, keys: unknown, what = 'ids'): string[] {
  const list = Array.isArray(keys) ? keys : keys === undefined || keys === null ? fail('bad_params', `${what} is required`) : [keys];
  return [...new Set(list.map((k) => resolveId(doc, k)))];
}

/** The port id of a part for a pin given by id, name (any case) or 1-based index. */
export function findPort(doc: CircuitDoc, c: ComponentItem, port: unknown): string {
  const def = instanceSymbol(doc, c);
  if (port === undefined || port === null || port === '') return fail('bad_params', `${c.ref}: which pin? (pins: ${pinList(doc, c)})`);
  const key = String(port);
  const hit =
    def.ports.find((p) => p.id === key) ??
    def.ports.find((p) => p.name === key) ??
    def.ports.find((p) => p.id.toLowerCase() === key.toLowerCase() || p.name.toLowerCase() === key.toLowerCase()) ??
    (/^\d+$/.test(key) ? def.ports[Number(key) - 1] : undefined);
  return hit?.id ?? fail('not_found', `${c.ref} has no pin "${key}" (pins: ${pinList(doc, c)})`);
}

export function pinList(doc: CircuitDoc, c: ComponentItem): string {
  return instanceSymbol(doc, c)
    .ports.map((p) => (p.name && p.name !== p.id ? `${p.id}:${p.name}` : p.id))
    .join(', ');
}

/** "R1.2" / "U1.TRIG" → part id + pin id, when the text names a pin. */
export function parsePinRef(doc: CircuitDoc, text: string): { comp: string; port: string } | null {
  const s = text.trim();
  for (let i = s.indexOf('.'); i > 0; i = s.indexOf('.', i + 1)) {
    const head = s.slice(0, i);
    let id: string;
    try {
      id = resolveId(doc, head);
    } catch {
      continue;
    }
    const c = doc.items[id];
    if (c.type !== 'component') return fail('bad_params', `${head} is not a part`);
    return { comp: id, port: findPort(doc, c, s.slice(i + 1)) };
  }
  return null;
}

export interface Step {
  label: string;
  doc: CircuitDoc;
}

const STEP_LIMIT = 200;

/** One open edit: a working copy of the document, folded in as one undo step (or dropped on error). */
export class Tx {
  doc: CircuitDoc;
  constructor(
    base: CircuitDoc,
    public page: string,
  ) {
    this.doc = base;
  }

  resolvePage(page?: unknown): string {
    if (page === undefined || page === null || page === '') return this.page;
    const doc = this.doc;
    const key = String(page);
    const pages = docPages(doc);
    const hit = pages.find((p) => p.id === key) ?? pages.find((p) => p.name.toLowerCase() === key.toLowerCase()) ?? (/^\d+$/.test(key) ? pages[Number(key) - 1] : undefined);
    return hit?.id ?? fail('bad_page', `No page "${key}" (pages: ${pages.map((p) => p.name).join(', ')})`);
  }

  /** Edits one page (default the working one) and settles connections, as the canvas does after a gesture. */
  edit(page: string | undefined, recipe: (d: Draft<CircuitDoc>, view: CircuitDoc) => void, settle = true): CircuitDoc {
    this.doc = editPage(this.doc, page ?? this.page, recipe, settle ? settleEdit : undefined);
    return this.doc;
  }

  /** Edits the whole document (settings, page list, symbols). */
  editAll(recipe: (d: Draft<CircuitDoc>) => void): CircuitDoc {
    this.doc = produce(this.doc, (d) => void recipe(d));
    return this.doc;
  }

  /** Runs a page edit for each page the items are on. */
  editItems(ids: string[], recipe: (d: Draft<CircuitDoc>, on: string[], base: CircuitDoc) => void) {
    const by = new Map<string, string[]>();
    for (const id of ids) {
      const p = itemPage(this.doc, this.doc.items[id]);
      by.set(p, [...(by.get(p) ?? []), id]);
    }
    for (const [page, on] of by) this.edit(page, (d, view) => recipe(d, on, view));
  }
}

export class Engine {
  doc: CircuitDoc;
  /** The page edits go to when a call names none. */
  page: string;
  past: Step[] = [];
  future: Step[] = [];
  /** Bumped on every change (viewers re-render on it). */
  rev = 0;
  private listeners = new Set<(why: string) => void>();

  constructor(doc?: CircuitDoc) {
    this.doc = doc ? normalizeDoc(doc) : createDoc('Untitled circuit');
    this.page = docPages(this.doc)[0].id;
  }

  onChange(fn: (why: string) => void): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  private emit(why: string) {
    this.rev++;
    for (const fn of this.listeners) fn(why);
  }

  /** Runs an edit as one undoable step; nothing changes when it throws. */
  transact<T>(label: string, fn: (tx: Tx) => T, page?: unknown): T {
    const { out, doc } = this.dryRun(fn, page);
    this.commit(label, doc);
    return out;
  }

  /** Runs an edit on a copy and returns what it would make, without keeping it. */
  dryRun<T>(fn: (tx: Tx) => T, page?: unknown): { out: T; doc: CircuitDoc } {
    const tx = new Tx(this.doc, this.page);
    if (page !== undefined && page !== null && page !== '') tx.page = tx.resolvePage(page);
    const out = fn(tx);
    return { out, doc: tx.doc };
  }

  /** Changes the working page (viewers showing the agent's page follow). */
  setPage(id: string) {
    const page = resolvePage(this.doc, id);
    if (page === this.page) return page;
    this.page = page;
    this.emit(`page ${page}`);
    return page;
  }

  commit(label: string, next: CircuitDoc) {
    if (next === this.doc) return;
    this.past.push({ label, doc: this.doc });
    if (this.past.length > STEP_LIMIT) this.past.shift();
    this.future.length = 0;
    this.doc = next;
    this.page = resolvePage(next, this.page);
    this.emit(label);
  }

  undo(): string {
    const step = this.past.pop() ?? fail('nothing', 'Nothing to undo');
    this.future.push({ label: step.label, doc: this.doc });
    this.doc = step.doc;
    this.page = resolvePage(this.doc, this.page);
    this.emit(`undo ${step.label}`);
    return step.label;
  }

  redo(): string {
    const step = this.future.pop() ?? fail('nothing', 'Nothing to redo');
    this.past.push({ label: step.label, doc: this.doc });
    this.doc = step.doc;
    this.page = resolvePage(this.doc, this.page);
    this.emit(`redo ${step.label}`);
    return step.label;
  }

  /** Replaces the whole document (new / open) as an undoable step. */
  replace(doc: CircuitDoc, label: string) {
    const next = normalizeDoc(JSON.parse(JSON.stringify(doc)));
    this.past.push({ label, doc: this.doc });
    this.future.length = 0;
    this.doc = next;
    this.page = docPages(next)[0].id;
    this.emit(label);
  }

  /** The document as a .nodal file. */
  toText(): string {
    return JSON.stringify(normalizePages(this.doc), null, 2);
  }

  static parse(text: string): CircuitDoc {
    let raw: unknown;
    try {
      raw = JSON.parse(text);
    } catch (e) {
      return fail('bad_file', `Not JSON: ${(e as Error).message}`);
    }
    try {
      return normalizeDoc(raw);
    } catch (e) {
      return fail('bad_file', (e as Error).message);
    }
  }
}

/** Short human label of an item: R1 (resistor 10k), wire w…, … */
export function describe(doc: CircuitDoc, it: Item | undefined): string {
  if (!it) return '?';
  if (it.type === 'component') {
    const def = instanceSymbol(doc, it);
    return `${it.ref || def.name}${it.value ? ` ${it.value}` : ''} (${def.id})`;
  }
  if (it.type === 'shape') return `${it.kind}${it.text ? ` "${it.text.slice(0, 40)}"` : ''}`;
  return `${it.type} ${it.id}`;
}
