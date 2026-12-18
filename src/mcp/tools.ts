import { Buffer } from 'node:buffer';
import { exportDxf, selectionDoc } from '../io/export';
import { createDoc } from '../model/doc';
import { computeNets, toBomCsv, toKicadNetlist, toSpiceNetlist } from '../model/netlist';
import { deletePage, duplicatePage } from '../model/pageOps';
import { addPage, docPages, renamePage, viewDoc } from '../model/pages';
import { getSymbol, librarySymbols } from '../model/registry';
import { MISSING_SYMBOL } from '../model/symbols';
import { sourceOf } from '../model/symbols/dsl';
import type { App } from './app';
import { OPS, defineSymbol, runOps } from './build';
import { DSL_DOC, INSTRUCTIONS, OPS_DOC } from './docs';
import { Engine, NodalError, editDistance, fail, r1, resolveIds, type P } from './engine';
import { describeSelection, groundAll, type HumanEvent } from './human';
import { diagnostics, ercIssues, ercView, healthSummary, inspect, layoutIssues, netsView } from './inspect';
import { rasterScale, sceneSvg, viewSvg, type Theme } from './render';
import type { CircuitDoc } from '../model/types';

/**
 * The lean, agent-first tool surface: a handful of high-leverage tools instead
 * of one per editor command. Results are compact JSON; every result carries a
 * `_human_feedback` hint when the human has marked up something new.
 */

export interface ToolContent {
  type: 'text' | 'image';
  text?: string;
  data?: string;
  mimeType?: string;
}

export interface ToolResult {
  content: ToolContent[];
  isError?: boolean;
}

export interface ToolCtx {
  /** Reports progress while a call waits (keeps clients from timing out). */
  progress?: (message: string) => void;
  /** Aborted when the client cancels the request (notifications/cancelled). */
  signal?: AbortSignal;
}

interface ToolDef {
  name: string;
  title: string;
  description: string;
  inputSchema: Record<string, unknown>;
  annotations?: Record<string, boolean>;
}

const S = (type: string, description?: string, extra: Record<string, unknown> = {}) => ({ type, ...(description ? { description } : {}), ...extra });
const ids = S('array', 'item ids or part refs', { items: { type: 'string' } });
const page = S('string', 'page id or name (default: the working page)');
const theme = S('string', 'light (default) or dark', { enum: ['light', 'dark'] });

export const TOOLS: ToolDef[] = [
  {
    name: 'circuit_inspect',
    title: 'Inspect circuit',
    description:
      'One-call overview of the page: parts {ref, symbol, value, at, rot, box, pins {"id[:name]": [x, y, net|null]}}, nets {name: ["R1.1", …]}, optional ERC, layout issues (overlaps, off-grid, loose ends, wires through parts) and the human\'s current markup. detail:"full" adds wires, junctions, shapes.',
    inputSchema: { type: 'object', properties: { page, electrical: S('boolean', 'include ERC if requested'), detail: S('string', 'brief (default) or full', { enum: ['brief', 'full'] }), ids: { ...ids, description: 'only these items' } } },
    annotations: { readOnlyHint: true },
  },
  {
    name: 'circuit_build',
    title: 'Build / edit circuit',
    description: `Atomic batch editor: runs ops in order as ONE undoable step (any error rolls everything back). Returns each op's result (placed ids + pin coords, wire ids), layout (electrical checks opt-in) and delta {fixed, introduced} vs before.\n${OPS_DOC}`,
    inputSchema: {
      type: 'object',
      properties: {
        ops: S('array', 'operations, each {op, ...}', { items: { type: 'object', properties: { op: { type: 'string', enum: [...OPS] } }, required: ['op'] } }),
        page,
        say: S('string', 'short narration shown to the human in the viewer'),
        electrical: S('boolean', 'include ERC and loose ends if requested'),
        dry_run: S('boolean', 'try the ops on a copy: results + health delta, nothing kept'),
      },
      required: ['ops'],
    },
  },
  {
    name: 'circuit_check',
    title: 'Check circuit',
    description: 'Electrical rules check (unconnected pins, shorted rails, loose ends, duplicate refs, single-pin nets…) + full netlist + layout diagnostics. ignore / unignore take ERC issue keys.',
    inputSchema: { type: 'object', properties: { page, ignore: S('array', 'ERC keys to ignore', { items: { type: 'string' } }), unignore: S('array', 'ERC keys to check again', { items: { type: 'string' } }) } },
  },
  {
    name: 'circuit_export',
    title: 'Export circuit',
    description: 'Exports svg (Nodal rendering), spice, kicad (netlist), bom (CSV), dxf, nodal (JSON file) or png (needs an open viewer). With path the file is written and only its path/size returned (saves tokens).',
    inputSchema: {
      type: 'object',
      properties: {
        format: S('string', undefined, { enum: ['svg', 'png', 'spice', 'kicad', 'bom', 'dxf', 'nodal'] }),
        path: S('string', 'write to this file'),
        page,
        theme,
        ids: { ...ids, description: 'only these items (all formats but nodal)' },
        max_size: S('number', 'png: longest side in px (default 2000)'),
      },
      required: ['format'],
    },
    annotations: { readOnlyHint: true },
  },
  {
    name: 'circuit_view',
    title: 'View circuit',
    description: "Picture of the page with the human's sketches and notes drawn on top. PNG image when a viewer tab is open (it rasterizes), else the SVG text. grid:true adds world-coordinate rulers, annotate:true part ref/(x,y) tags and pin labels. ERC markers only with electrical:true.",
    inputSchema: {
      type: 'object',
      properties: {
        page,
        theme,
        annotations: S('boolean', 'draw human markup (default true)'),
        ids: { ...ids, description: 'crop to these items' },
        grid: S('boolean', 'coordinate rulers'),
        annotate: S('boolean', 'ref/(x,y) and pin labels'),
        electrical: S('boolean', 'with annotate: also mark ERC issues (default off)'),
        max_size: S('number', 'longest PNG side in px (default 1400)'),
        format: S('string', 'auto (default), png or svg', { enum: ['auto', 'png', 'svg'] }),
      },
    },
    annotations: { readOnlyHint: true },
  },
  {
    name: 'circuit_file',
    title: 'File, history, pages',
    description:
      'action: new {name?, overwrite?} | open {path} | save {path?} | load {json} | undo | redo | history | pages | page_add {name?} | page_use {page} | page_rename {page, name} | page_delete {page} | page_duplicate {page, name?} | rename {name} | settings {settings?: {grid, titleBlock, …}}. With --file the circuit autosaves after every change (new detaches an existing file unless overwrite:true).',
    inputSchema: {
      type: 'object',
      properties: {
        action: S('string', undefined, { enum: ['new', 'open', 'save', 'load', 'undo', 'redo', 'history', 'pages', 'page_add', 'page_use', 'page_rename', 'page_delete', 'page_duplicate', 'rename', 'settings'] }),
        path: S('string'),
        name: S('string'),
        page: S('string'),
        json: S('string', 'a .nodal document as JSON text'),
        settings: S('object'),
        overwrite: S('boolean', 'new: keep writing to the attached file'),
      },
      required: ['action'],
    },
  },
  {
    name: 'symbols_search',
    title: 'Search symbols',
    description: 'Searches the built-in + custom symbol library (EE aliases like nmos, cap, op-amp, 555 work; typos fall back to fuzzy matches). Returns id, name, prefix, size [w,h] and pins {"id[:name]": [x, y, side]} (symbol-local offsets, origin top-left). With id: one symbol in full, incl. its DSL source. No query: categories.',
    inputSchema: { type: 'object', properties: { query: S('string', 'words, e.g. "npn transistor"'), category: S('string'), id: S('string'), limit: S('number', 'default 12') } },
    annotations: { readOnlyHint: true },
  },
  {
    name: 'symbol_define',
    title: 'Define custom symbol',
    description: `Creates or replaces a custom symbol (stored in the circuit; place it with op place {symbol:id}).\n${DSL_DOC}`,
    inputSchema: {
      type: 'object',
      properties: {
        name: S('string'),
        w: S('number'),
        h: S('number'),
        draw: S('string', 'symbol DSL'),
        ports: S('string', '"name:x,y name2:x,y"'),
        prefix: S('string', 'ref prefix, e.g. U'),
        value: S('string'),
        id: S('string', 'default user-<name>'),
        category: S('string'),
        fields: S('string', '"key:Label=default, …"'),
        keywords: S('string'),
        hideLabels: S('boolean', 'hide ref/value labels'),
      },
      required: ['name', 'w', 'h', 'draw', 'ports'],
    },
  },
  {
    name: 'viewer_open',
    title: 'Open human viewer',
    description: 'Returns the URL of the live viewer (starts it if needed); open:true also opens it in the user\'s browser. The human sees every change live and can select, sketch, pin notes, and Send / Approve.',
    inputSchema: { type: 'object', properties: { open: S('boolean', 'open the browser (default false)'), say: S('string', 'status line shown in the viewer') } },
  },
  {
    name: 'human_feedback',
    title: 'Read human feedback',
    description:
      'Reads the human\'s markup with spatial grounding (what each loop encircles, what a line connects, which pin/net a note is on), their selection and messages. wait:true shows prompt in the viewer and blocks until the human presses Send / Approve (or timeout_s). image:true attaches a PNG of the marked-up circuit.',
    inputSchema: {
      type: 'object',
      properties: { wait: S('boolean'), prompt: S('string', 'what you ask the human (shown in the viewer)'), timeout_s: S('number', 'default 300 (1-1800)'), image: S('boolean', 'attach an annotated picture (needs a viewer tab)') },
    },
  },
  {
    name: 'human_clear',
    title: 'Clear human markup',
    description: 'Removes resolved annotations (ids) or all of them, so the human sees what is left.',
    inputSchema: { type: 'object', properties: { ids: S('array', 'annotation ids (default: all)', { items: { type: 'string' } }), say: S('string', 'status line shown in the viewer') } },
  },
];

/* ------------------------------------------------------------------ */

const json = (v: unknown): ToolContent => ({ type: 'text', text: JSON.stringify(v) });

function themeOf(v: unknown): Theme {
  return v === 'dark' ? 'dark' : 'light';
}

function pageOf(app: App, v: unknown): string {
  if (v === undefined || v === null || v === '') return app.engine.page;
  const pages = docPages(app.engine.doc);
  const key = String(v);
  return (pages.find((p) => p.id === key) ?? pages.find((p) => p.name.toLowerCase() === key.toLowerCase()) ?? (/^\d+$/.test(key) ? pages[Number(key) - 1] : undefined))?.id ?? fail('bad_page', `No page "${key}" (pages: ${pages.map((p) => p.name).join(', ')})`);
}

function humanSection(app: App) {
  const h = app.human;
  const doc = app.engine.doc;
  if (!h.annotations.length && !h.selection.length && !h.events.length) return undefined;
  const last = h.events[h.events.length - 1];
  return {
    annotations: groundAll(doc, h.annotations.slice(-30)),
    ...(h.selection.length ? { selection: describeSelection(doc, h.selection) } : {}),
    ...(last ? { last: { kind: last.kind, text: last.text, ago_s: Math.round((Date.now() - last.t) / 1000) } } : {}),
  };
}

function symbolBrief(d: ReturnType<typeof getSymbol>) {
  return {
    id: d.id,
    name: d.name,
    prefix: d.prefix,
    size: [d.w, d.h],
    pins: Object.fromEntries(d.ports.map((p) => [p.name && p.name !== p.id ? `${p.id}:${p.name}` : p.id, [p.x, p.y, p.side]])),
    ...(d.value ? { value: d.value } : {}),
    ...(d.variants?.length ? { types: d.variants.map((v) => v.id) } : {}),
    ...(d.custom ? { custom: true } : {}),
  };
}

async function rasterOrNull(app: App, svg: string, box: { x: number; y: number; w: number; h: number }, max: number) {
  const v = app.viewer;
  if (!v || !v.clients()) return null;
  try {
    return await v.rasterize(svg, box, max);
  } catch {
    return null;
  }
}

/** ERC findings and layout issues as comparable strings (for a before / after delta). */
function issueSet({ active, layout: l }: ReturnType<typeof diagnostics>): Set<string> {
  const out = new Set<string>();
  for (const i of active) out.add(`${i.severity}: ${i.message}`);
  for (const [a, b] of l.overlaps) out.add(`overlap: ${a} / ${b}`);
  for (const x of l.labelCollisions) out.add(`label collision: ${x}`);
  for (const x of l.offGrid) out.add(`off-grid: ${x}`);
  for (const x of l.looseEnds) out.add(`loose end: ${x}`);
  for (const x of l.wiresThroughParts) out.add(`wire through part: ${x}`);
  return out;
}

function issueDelta(before: Set<string>, after: Set<string>) {
  const fixed = [...before].filter((k) => !after.has(k));
  const introduced = [...after].filter((k) => !before.has(k));
  return { fixed: fixed.slice(0, 20), introduced: introduced.slice(0, 20), ...(fixed.length > 20 || introduced.length > 20 ? { truncated: true } : {}) };
}

/** Common EE words → library ids / words. */
const ALIASES: Record<string, string[]> = {
  nmos: ['nmos'],
  pmos: ['pmos'],
  mosfet: ['nmos', 'pmos'],
  fet: ['nmos', 'pmos', 'njfet'],
  jfet: ['njfet', 'pjfet'],
  bjt: ['npn', 'pnp'],
  transistor: ['npn', 'pnp', 'nmos'],
  cap: ['capacitor'],
  caps: ['capacitor'],
  electrolytic: ['capacitor-polarized'],
  res: ['resistor'],
  resistance: ['resistor'],
  pot: ['potentiometer'],
  ind: ['inductor'],
  coil: ['inductor'],
  'op-amp': ['opamp'],
  op_amp: ['opamp'],
  amp: ['opamp'],
  '555': ['ne555'],
  timer: ['ne555'],
  ground: ['gnd'],
  earth: ['gnd-earth'],
  supply: ['vcc', 'vee'],
  rail: ['vcc', 'gnd'],
  vdd: ['vcc'],
  vss: ['gnd', 'vee'],
  power: ['vcc', 'dc-source'],
  battery: ['battery'],
  source: ['dc-source', 'ac-source'],
  ic: ['ic-dip8', 'mcu-generic'],
  chip: ['ic-dip8'],
  mcu: ['mcu-generic'],
  label: ['net-label'],
  netlabel: ['net-label'],
  switch: ['switch-spst'],
  button: ['pushbutton-no'],
  regulator: ['regulator', 'ldo-en'],
  ldo: ['ldo-en', 'regulator'],
};

type Handler = (app: App, a: P, ctx: ToolCtx) => Promise<ToolResult | unknown> | ToolResult | unknown;

const HANDLERS: Record<string, Handler> = {
  circuit_inspect(app, a) {
    const doc = app.engine.doc;
    const pg = pageOf(app, a.page);
    const only = a.ids ? new Set(resolveIds(doc, a.ids)) : undefined;
    const out = { ...inspect(doc, { page: pg, electrical: a.electrical === true, detail: a.detail === 'full' ? 'full' : 'brief', only }), human: humanSection(app) };
    // the markup is in the answer; a message the human sent stays unread until human_feedback reads it
    app.human.markAnnotationsRead();
    return out;
  },

  circuit_build(app, a) {
    const names = Array.isArray(a.ops) ? (a.ops as P[]).map((o) => String(o?.op ?? '?')) : [];
    const counts = new Map<string, number>();
    for (const n of names) counts.set(n, (counts.get(n) ?? 0) + 1);
    const label = [...counts].map(([n, c]) => (c > 1 ? `${n}×${c}` : n)).join(', ');
    const pg = pageOf(app, a.page);
    const before = issueSet(diagnostics(app.engine.doc, pg, a.electrical === true));
    if (a.dry_run) {
      const { out, doc } = app.engine.dryRun((tx) => runOps(tx, a.ops), a.page);
      const after = diagnostics(doc, pg, a.electrical === true);
      return { ok: true, dry_run: true, results: out, health: healthSummary(doc, pg, after), delta: issueDelta(before, issueSet(after)) };
    }
    app.human.setStatus(a.say ? String(a.say) : `Working: ${label}`, 'working');
    let results: unknown[];
    try {
      results = app.engine.transact(label || 'build', (tx) => runOps(tx, a.ops), a.page);
    } catch (e) {
      app.human.setStatus(`Edit failed: ${(e as Error).message}`, 'error');
      throw e;
    }
    const doc = app.engine.doc;
    const after = diagnostics(doc, pg, a.electrical === true);
    const health = healthSummary(doc, pg, after);
    app.human.setStatus(a.say ? String(a.say) : `Done: ${label}`, 'info');
    return { ok: true, results, health, delta: issueDelta(before, issueSet(after)), ...(app.lastSaveError ? { save_error: app.lastSaveError } : {}) };
  },

  circuit_check(app, a) {
    const pg = pageOf(app, a.page);
    if (Array.isArray(a.ignore) || Array.isArray(a.unignore)) {
      app.engine.transact('ERC ignore', (tx) =>
        tx.editAll((d) => {
          const cur = new Set(d.settings.ercIgnored ?? []);
          for (const k of (a.ignore as unknown[]) ?? []) cur.add(String(k));
          for (const k of (a.unignore as unknown[]) ?? []) cur.delete(String(k));
          d.settings.ercIgnored = [...cur];
        }),
      );
    }
    const doc = app.engine.doc;
    const nets = computeNets(doc);
    const { active, ignored } = ercIssues(doc, nets);
    return {
      erc: {
        errors: active.filter((i) => i.severity === 'error').length,
        warnings: active.filter((i) => i.severity === 'warning').length,
        issues: ercView(doc, active),
        ...(ignored.length ? { ignored: ercView(doc, ignored) } : {}),
      },
      nets: netsView(nets),
      layout: layoutIssues(doc, pg),
    };
  },

  async circuit_export(app, a) {
    const doc = app.engine.doc;
    const fmt = String(a.format ?? '');
    const pg = pageOf(app, a.page);
    const sel = Array.isArray(a.ids) ? (a.ids.length ? resolveIds(doc, a.ids) : fail('bad_params', 'ids is empty')) : a.ids !== undefined ? resolveIds(doc, a.ids) : undefined;
    // netlists of a selection: just those parts (and the wires between them)
    const part = sel ? selectionDoc(doc, sel) : doc;
    let text: string | null = null;
    let png: string | null = null;
    let mime = 'text/plain';
    switch (fmt) {
      case 'svg':
        text = sceneSvg(doc, pg, themeOf(a.theme), sel ? { ids: sel } : {}).svg;
        mime = 'image/svg+xml';
        break;
      case 'png': {
        const { svg, box } = sceneSvg(doc, pg, themeOf(a.theme), sel ? { ids: sel } : {});
        png = await rasterOrNull(app, svg, box, Math.min(4096, Math.max(100, Number(a.max_size) || 2000)));
        if (!png) fail('no_viewer', 'PNG needs an open viewer tab to rasterize (viewer_open), or export svg instead');
        mime = 'image/png';
        break;
      }
      case 'spice':
        text = toSpiceNetlist(part);
        break;
      case 'kicad':
        text = toKicadNetlist(part);
        break;
      case 'bom':
        text = toBomCsv(part);
        mime = 'text/csv';
        break;
      case 'dxf': {
        const view = viewDoc(doc, pg);
        text = exportDxf(sel ? selectionDoc(view, sel) : view);
        mime = 'application/dxf';
        break;
      }
      case 'nodal':
      case 'json':
        text = app.engine.toText();
        mime = 'application/json';
        break;
      default:
        fail('bad_params', 'format must be svg, png, spice, kicad, bom, dxf or nodal');
    }
    if (a.path) {
      const data = png ? Buffer.from(png, 'base64') : text!;
      const path = app.write(String(a.path), data);
      return { format: fmt, path, bytes: typeof data === 'string' ? new TextEncoder().encode(data).length : data.length };
    }
    if (png) return { content: [{ type: 'image', data: png, mimeType: mime }] } satisfies ToolResult;
    return { content: [{ type: 'text', text: text! }], raw: true } as ToolResult;
  },

  async circuit_view(app, a) {
    const doc = app.engine.doc;
    const pg = pageOf(app, a.page);
    const th = themeOf(a.theme);
    const sel = a.ids ? resolveIds(doc, a.ids) : undefined;
    const { svg, box } = viewSvg(doc, pg, a.annotations === false ? [] : app.human.annotations, th, { ids: sel, grid: !!a.grid, annotate: !!a.annotate, electrical: a.electrical === true });
    const max = Math.min(4096, Math.max(200, Number(a.max_size) || 1400));
    const info = { box: [r1(box.x), r1(box.y), r1(box.w), r1(box.h)], annotations: app.human.annotations.filter((x) => x.page === pg).length };
    if (a.format !== 'svg') {
      const png = await rasterOrNull(app, svg, box, max);
      if (png) return { content: [{ type: 'image', data: png, mimeType: 'image/png' }, json({ ...info, scale: r1(rasterScale(box, max)), note: 'PNG of world box; pixel = (world - box.xy) * scale' })] };
      if (a.format === 'png') fail('no_viewer', 'PNG needs an open viewer tab (viewer_open, then have the human open the URL); format svg works headless');
    }
    return { content: [json({ ...info, format: 'svg', note: app.viewer?.clients() ? undefined : 'no viewer tab connected: returning SVG (open the viewer for PNG)' }), { type: 'text', text: svg }] };
  },

  circuit_file(app, a) {
    const e = app.engine;
    const action = String(a.action ?? '');
    const pageList = () => docPages(e.doc).map((p) => ({ id: p.id, name: p.name, current: p.id === e.page }));
    switch (action) {
      case 'new': {
        // a fresh circuit must not overwrite the saved one on disk: detach the file unless asked to keep it
        let detached: string | null = null;
        if (app.file && app.autosave && !a.overwrite) {
          detached = app.file;
          app.file = null;
          app.autosave = false;
        }
        e.replace(createDoc(a.name ? String(a.name) : 'Untitled circuit'), 'new circuit');
        return { ok: true, name: e.doc.name, ...(detached ? { detached_file: detached, note: 'the old file is kept; circuit_file save {path} to write this one' } : {}) };
      }
      case 'open':
        return { ok: true, path: app.open(String(a.path ?? fail('bad_params', 'open needs path'))), parts: Object.values(e.doc.items).filter((i) => i.type === 'component').length };
      case 'save':
        return { ok: true, path: app.save(a.path ? String(a.path) : undefined) };
      case 'load':
        e.replace(Engine.parse(String(a.json ?? fail('bad_params', 'load needs json'))), 'load circuit');
        return { ok: true, name: e.doc.name, items: Object.keys(e.doc.items).length };
      case 'undo':
        return { undone: e.undo(), health: healthSummary(e.doc, e.page) };
      case 'redo':
        return { redone: e.redo(), health: healthSummary(e.doc, e.page) };
      case 'history':
        return { steps: e.past.map((s) => s.label), redo: e.future.map((s) => s.label).reverse() };
      case 'pages':
        return { pages: pageList() };
      case 'page_add': {
        let id = '';
        e.transact('add page', (tx) => tx.editAll((d) => void (id = addPage(d, a.name ? String(a.name) : undefined))));
        e.setPage(id);
        return { id, pages: docPages(e.doc).map((p) => p.name) };
      }
      case 'page_use': {
        const id = e.setPage(pageOf(app, a.page ?? a.name));
        app.human.setStatus(`Page ${docPages(e.doc).find((p) => p.id === id)?.name}`);
        return { page: id };
      }
      case 'page_rename': {
        const id = pageOf(app, a.page);
        e.transact('rename page', (tx) => tx.editAll((d) => renamePage(d, id, String(a.name ?? fail('bad_params', 'name needed')))));
        return { id, name: String(a.name) };
      }
      case 'page_delete': {
        const id = pageOf(app, a.page ?? fail('bad_params', 'page_delete needs page'));
        if (docPages(e.doc).length < 2) fail('bad_params', 'the last page can\'t be deleted');
        e.transact('delete page', (tx) => tx.editAll((d) => void deletePage(d as CircuitDoc, id)));
        return { deleted: id, pages: pageList() };
      }
      case 'page_duplicate': {
        const src = pageOf(app, a.page ?? fail('bad_params', 'page_duplicate needs page'));
        let id = '';
        e.transact('duplicate page', (tx) => tx.editAll((d) => void (id = duplicatePage(d as CircuitDoc, src, a.name ? String(a.name) : undefined))));
        e.setPage(id);
        return { id, pages: pageList() };
      }
      case 'rename':
        e.transact('rename', (tx) => tx.editAll((d) => void (d.name = String(a.name ?? fail('bad_params', 'name needed')))));
        return { name: e.doc.name };
      case 'settings': {
        if (a.settings && typeof a.settings === 'object') {
          const extra = ['gridStyle', 'hideRefs', 'hideValues', 'hideWireLabels', 'sheet'];
          e.transact('settings', (tx) =>
            tx.editAll((d) => {
              for (const [k, v] of Object.entries(a.settings as P)) {
                if (!(k in d.settings) && !extra.includes(k)) fail('bad_params', `Unknown setting "${k}" (settings: ${[...new Set([...Object.keys(d.settings), ...extra])].filter((x) => x !== 'ercIgnored').join(', ')})`);
                (d.settings as P)[k] = v && typeof v === 'object' && !Array.isArray(v) && (d.settings as P)[k] ? { ...(d.settings as P)[k], ...v } : v;
              }
            }),
          );
        }
        return e.doc.settings;
      }
      default:
        return fail('bad_params', `unknown action "${action}" (new, open, save, load, undo, redo, history, pages, page_add, page_use, page_rename, page_delete, page_duplicate, rename, settings)`);
    }
  },

  symbols_search(app, a) {
    const doc = app.engine.doc;
    if (a.id) {
      const d = getSymbol(doc, String(a.id));
      if (d === MISSING_SYMBOL) fail('not_found', `No symbol "${a.id}"`);
      const src = sourceOf(d);
      return { ...symbolBrief(d), category: d.category, ...(d.fields?.length ? { fields: d.fields } : {}), dsl: { draw: src.draw, ports: src.ports } };
    }
    const all = librarySymbols({ symbols: doc.symbols });
    const q = a.query ? String(a.query).toLowerCase().split(/\s+/).filter(Boolean) : [];
    const cat = a.category ? String(a.category).toLowerCase() : '';
    if (!q.length && !cat) {
      const counts = new Map<string, string[]>();
      for (const d of all) counts.set(d.category, [...(counts.get(d.category) ?? []), d.id]);
      return { categories: [...counts].map(([c, list]) => ({ category: c, count: list.length, e_g: list.slice(0, 6) })), hint: 'pass query or category' };
    }
    // EE shorthand: nmos → mosfet-n, cap → capacitor, 555 → ne555, …
    const words = [...new Set(q.flatMap((w) => [w, ...(ALIASES[w] ?? [])]))];
    const hayOf = (d: (typeof all)[number]) => `${d.id} ${d.name} ${d.category} ${d.keywords ?? ''}`.toLowerCase();
    const score = (d: (typeof all)[number]) => {
      const hay = hayOf(d);
      // every word given (or one of its aliases) is found
      const hits = q.filter((w) => hay.includes(w) || (ALIASES[w] ?? []).some((x) => hay.includes(x))).length;
      const exact = words.some((w) => d.id === w || d.id.split('-').includes(w)) ? 1 : 0;
      return { hits, s: hits * 2 + exact };
    };
    let scored = all
      .map((d) => ({ d, ...score(d) }))
      .filter(({ d, hits }) => (!cat || d.category.toLowerCase().includes(cat)) && (!q.length || hits >= q.length || (q.length > 1 && hits >= 1)))
      .sort((x, y) => y.s - x.s);
    let fuzzy = false;
    if (!scored.length && q.length) {
      // typos: the closest words in ids, names and keywords
      const near = (w: string, hay: string) => hay.split(/[^a-z0-9]+/).filter(Boolean).reduce((m, t) => Math.min(m, editDistance(w, t)), Infinity);
      scored = all
        .filter((d) => !cat || d.category.toLowerCase().includes(cat))
        .map((d) => ({ d, hits: 0, s: -q.reduce((n, w) => n + near(w, hayOf(d)), 0) }))
        .filter(({ s }) => -s <= q.reduce((n, w) => n + Math.max(1, Math.floor(w.length / 3)), 0))
        .sort((x, y) => y.s - x.s);
      fuzzy = scored.length > 0;
    }
    const limit = Math.min(60, Math.max(1, Number(a.limit) || 12));
    return { total: scored.length, ...(fuzzy ? { fuzzy: true } : {}), symbols: scored.slice(0, limit).map(({ d }) => symbolBrief(d)) };
  },

  symbol_define(app, a) {
    return app.engine.transact(`define symbol ${a.name}`, (tx) => defineSymbol(tx, a));
  },

  async viewer_open(app, a) {
    const v = await app.ensureViewer();
    if (!v) return fail('no_viewer', 'The viewer is disabled (--no-viewer)');
    if (a.say) app.human.setStatus(String(a.say));
    const opened = a.open ? v.openInBrowser() : false;
    return { url: v.url, connected_tabs: v.clients(), opened, tell_human: `Open ${v.url} to watch the circuit live, sketch on it, pin notes, then press Send or Approve.` };
  },

  async human_feedback(app, a, ctx) {
    const h = app.human;
    let event: HumanEvent | null = h.unread.events.slice(-1)[0] ?? null;
    let status: string = event ? (event.kind === 'approve' ? 'approved' : 'message') : 'no_new_message';
    if (a.wait && !event) {
      await app.ensureViewer().catch(() => null);
      const prompt = a.prompt ? String(a.prompt) : 'The agent is waiting for your review: sketch / pin notes, then press Send or Approve.';
      h.setWaiting(prompt);
      h.setStatus('Waiting for your review', 'waiting');
      const ms = Math.min(1800, Math.max(1, Number(a.timeout_s) || 300)) * 1000;
      const tick = setInterval(() => ctx.progress?.('waiting for the human to press Send or Approve'), 15000);
      try {
        event = await h.waitForSubmit(ms, ctx.signal);
      } finally {
        clearInterval(tick);
      }
      if (!event) {
        h.setWaiting(null);
        if (ctx.signal?.aborted) {
          h.setStatus('The agent stopped waiting', 'info');
          return { status: 'cancelled' };
        }
        status = 'timeout';
        h.setStatus('The agent stopped waiting (timeout) — you can still send', 'info');
      } else status = event.kind === 'approve' ? 'approved' : 'message';
    }
    const doc = app.engine.doc;
    const out = {
      status,
      ...(event ? { message: event.text || null, sent_selection: describeSelection(doc, event.refs) } : {}),
      selection: describeSelection(doc, h.selection),
      annotations: groundAll(doc, h.annotations),
      ...(app.viewer ? { viewer: app.viewer.url, tabs: app.viewer.clients() } : { viewer: null }),
    };
    h.markRead();
    if (status === 'approved') h.setStatus('Approved — thanks!', 'done');
    else if (status === 'message') h.setStatus('Got it — working on your feedback', 'working');
    if (a.image) {
      // the page the human marked up last (else the working page)
      const newest = h.annotations.reduce<(typeof h.annotations)[number] | null>((m, x) => (!m || x.seq > m.seq ? x : m), null);
      const pg = newest && docPages(doc).some((p) => p.id === newest.page) ? newest.page : app.engine.page;
      const { svg, box } = viewSvg(doc, pg, h.annotations, 'light');
      const png = await rasterOrNull(app, svg, box, 1400);
      if (png) return { content: [json(out), { type: 'image', data: png, mimeType: 'image/png' }] };
      return { ...out, image: 'unavailable: no viewer tab to rasterize' };
    }
    return out;
  },

  human_clear(app, a) {
    const n = Array.isArray(a.ids) && a.ids.length ? app.human.remove(a.ids) : app.human.clear();
    if (a.say) app.human.setStatus(String(a.say));
    // unread messages stay unread: only the markup is settled
    app.human.markAnnotationsRead();
    return { removed: n, left: app.human.annotations.length };
  },
};

/** Runs one tool; errors come back as isError results (never thrown). */
export async function callTool(app: App, name: string, args: unknown, ctx: ToolCtx = {}): Promise<ToolResult> {
  const fn = HANDLERS[name];
  if (!fn) return { content: [{ type: 'text', text: `Unknown tool "${name}". Tools: ${TOOLS.map((t) => t.name).join(', ')}` }], isError: true };
  try {
    const raw = await fn(app, args && typeof args === 'object' ? (args as P) : {}, ctx);
    const isResult = raw && typeof raw === 'object' && Array.isArray((raw as ToolResult).content);
    // exported text (an SVG, a netlist) is file content: nothing is spliced into it
    const verbatim = isResult && (raw as { raw?: boolean }).raw === true;
    const result: ToolResult = isResult ? { content: (raw as ToolResult).content, ...((raw as ToolResult).isError ? { isError: true } : {}) } : { content: [json(raw)] };
    if (name !== 'human_feedback' && name !== 'human_clear') {
      const hint = app.human.hint();
      if (hint) {
        const first = result.content[0];
        const tag = JSON.stringify(hint);
        if (!verbatim && !isResult && first?.type === 'text' && first.text?.startsWith('{') && first.text.endsWith('}')) {
          first.text = first.text === '{}' ? `{"_human_feedback":${tag}}` : `${first.text.slice(0, -1)},"_human_feedback":${tag}}`;
        } else result.content.push(json({ _human_feedback: hint }));
      }
    }
    return result;
  } catch (e) {
    const err = e as NodalError;
    return { content: [json({ error: { code: err.code ?? 'error', message: err.message } })], isError: true };
  }
}

/* ------------------------------------------------------------------ */
/* Resources                                                           */
/* ------------------------------------------------------------------ */

export const RESOURCES = [
  { uri: 'nodal://circuit/inspect', name: 'circuit-inspect', title: 'Circuit overview', mimeType: 'application/json', description: 'Same as circuit_inspect (working page).' },
  { uri: 'nodal://circuit/svg', name: 'circuit-svg', title: 'Circuit drawing', mimeType: 'image/svg+xml', description: 'The working page rendered by Nodal.' },
  { uri: 'nodal://circuit/nets', name: 'circuit-nets', title: 'Netlist', mimeType: 'application/json', description: 'Nets as pin lists.' },
  { uri: 'nodal://circuit/erc', name: 'circuit-erc', title: 'Rules check', mimeType: 'application/json', description: 'Electrical rules check issues.' },
  { uri: 'nodal://circuit/file', name: 'circuit-file', title: '.nodal document', mimeType: 'application/json', description: 'The whole document as a .nodal file.' },
  { uri: 'nodal://human/annotations', name: 'human-annotations', title: 'Human markup', mimeType: 'application/json', description: 'Grounded sketches, notes, selection and messages.' },
  { uri: 'nodal://docs/guide', name: 'guide', title: 'How to use Nodal MCP', mimeType: 'text/markdown', description: 'Workflow and conventions.' },
  { uri: 'nodal://docs/ops', name: 'ops', title: 'circuit_build ops', mimeType: 'text/markdown', description: 'Every op and its fields.' },
  { uri: 'nodal://docs/symbol-dsl', name: 'symbol-dsl', title: 'Symbol DSL', mimeType: 'text/markdown', description: 'How to draw custom symbols.' },
];

export function readResource(app: App, uri: string): { uri: string; mimeType: string; text: string } {
  const doc = app.engine.doc;
  const pg = app.engine.page;
  const res = RESOURCES.find((r) => r.uri === uri) ?? fail('not_found', `No resource ${uri}`);
  let text: string;
  switch (uri) {
    case 'nodal://circuit/inspect':
      text = JSON.stringify(inspect(doc, { page: pg }));
      break;
    case 'nodal://circuit/svg':
      text = sceneSvg(doc, pg, 'light').svg;
      break;
    case 'nodal://circuit/nets':
      text = JSON.stringify(netsView(computeNets(doc)));
      break;
    case 'nodal://circuit/erc':
      text = JSON.stringify(ercView(doc, ercIssues(doc).active));
      break;
    case 'nodal://circuit/file':
      text = app.engine.toText();
      break;
    case 'nodal://human/annotations':
      text = JSON.stringify({ annotations: groundAll(doc, app.human.annotations), selection: describeSelection(doc, app.human.selection), events: app.human.events.slice(-20) });
      break;
    case 'nodal://docs/guide':
      text = INSTRUCTIONS;
      break;
    case 'nodal://docs/ops':
      text = OPS_DOC;
      break;
    default:
      text = DSL_DOC;
  }
  return { uri, mimeType: res.mimeType, text };
}
