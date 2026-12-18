import { ArrowLeft, Circle, Code2, Cpu, History, Layers, Pencil, Pin, Plus, Save, Square, Trash2, Triangle, Upload, Wand2 } from 'lucide-react';
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { generateSymbol, parsePinLists, parsePinTable, type BodyShape, type GeneratorDraft } from '../model/symbols/generator';
import { symbolPinKey } from '../store/commands';
import { SymbolBody, SymbolPreview } from '../canvas/SymbolGraphic';
import { compileSource, parseDraw, parsePorts } from '../model/symbols/dsl';
import { baseSymbols, getSymbol, variantDefs } from '../model/registry';
import { measureText } from '../model/geometry';
import { CATEGORY_ORDER } from '../model/symbols';
import { PIN_SYMBOL, isPin, makePin, nextPinName, pagePins, pageToSymbol, pinId, primsToShapes } from '../model/symbolPage';
import { inferSide } from '../model/symbols/dsl';
import type { CircuitDoc, ComponentItem, PortDef, Prim, Side, SymbolDef } from '../model/types';
import * as A from '../store/actions';
import { S, mutate, select, set, toast, useStore } from '../store/store';
import {
  closeSymbolEditor,
  dismissSymbolDraft,
  openSymbolEditor,
  removeSymbolType,
  replaceSymbolPage,
  restoreSymbolDraft,
  saveSymbolEditor,
  setSymbolMeta,
  symbolCode,
  symbolDirty,
  symbolProblem,
} from '../store/symbolSession';
import { svgToPrims } from '../io/svgImport';
import { confirmDelete } from './Ask';
import { Modal } from './Dialogs';
import { useModalOpen } from './modalState';
import { Field, NumberInput, Section, TextInput, shortcutHint } from './controls';

/*
 * The symbol editor is a page on the canvas (see store/symbolSession): every
 * drawing tool, the parts library and the side panels work on it as on any
 * circuit. This file holds its bar along the top of the canvas, the Symbol tab
 * of the right panel (name, prefix, types…), the pin panel and the generator
 * tools (chip builder, SVG import, code).
 */

type ToolTab = 'chip' | 'svg' | 'code';

/** The strip along the top of the canvas while a symbol is open: pins, generators, cancel and save. */
export function SymbolBar() {
  const session = useStore((s) => s.symbolSession);
  const doc = useStore((s) => s.doc);
  const placingPins = useStore((s) => s.placing?.symbol === PIN_SYMBOL);
  const idle = useStore(s => s.tool === 'select' && !s.placing && !s.selection.length);
  const pinKey = useStore(() => symbolPinKey());
  const past = useStore((s) => s.past.length);
  const [tools, setTools] = useState<ToolTab | null>(null);
  const [confirm, setConfirm] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [quickDismissed, setQuickDismissed] = useState(false);
  const pins = useMemo(() => pagePins(doc), [doc]);
  // once anything has been drawn the start card stays gone, even when Undo empties the page again
  useEffect(() => {
    if (past > 0 || !idle) setQuickDismissed(true);
  }, [past, idle]);
  // the unsaved-changes question is a modal: Esc keeps editing, Tab stays inside it, no shortcut reaches the canvas behind
  useModalOpen(confirm);
  useEffect(() => {
    if (!confirm) return;
    const onKey = (e: KeyboardEvent) => {
      e.stopImmediatePropagation();
      if (e.key === 'Escape') {
        e.preventDefault();
        setConfirm(false);
      } else if (e.key === 'Tab') {
        const all = [...document.querySelectorAll<HTMLElement>('.se-confirm button:not(:disabled)')];
        if (!all.length) return e.preventDefault();
        const inside = !!document.activeElement?.closest('.se-confirm');
        const edge = e.shiftKey ? all[0] : all[all.length - 1];
        if (!inside || document.activeElement === edge) {
          e.preventDefault();
          (e.shiftKey ? all[all.length - 1] : all[0]).focus();
        }
      }
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [confirm]);
  // the tool rail and other overlays along the top of the canvas sit below the bar, however many rows it wraps to
  const barRef = useRef<HTMLDivElement>(null);
  // the room the bar has (side panels can float over the canvas): labels give way to icons as it narrows
  const [fit, setFit] = useState<'' | ' compact' | ' tiny'>('');
  useLayoutEffect(() => {
    const bar = barRef.current;
    const stage = bar?.parentElement;
    if (!bar || !stage) return;
    const place = () => {
      const w = bar.clientWidth;
      setFit(w < 625 ? ' tiny' : w < 1080 ? ' compact' : '');
      stage.style.setProperty('--symbar', `${Math.ceil(bar.offsetTop + bar.offsetHeight)}px`);
    };
    place();
    const ro = new ResizeObserver(place);
    ro.observe(bar);
    return () => {
      ro.disconnect();
      stage.style.removeProperty('--symbar');
    };
  }, [session !== null]);
  const problem = useMemo(() => symbolProblem(doc), [doc]);
  useEffect(() => setError(null), [doc, session?.meta]);
  if (!session) return null;
  const { meta, editing, seedIds, draft } = session;
  const title = seedIds ? 'New symbol from the selection' : editing ? (session.customising ? `Customising “${getSymbol(session.stash.doc, editing).name}”` : 'Editing symbol') : 'New symbol';
  const save = (asNew = false) => {
    const err = saveSymbolEditor(asNew);
    setError(err);
    if (err) toast(err, 'error');
  };
  const cancel = () => (symbolDirty() ? setConfirm(true) : closeSymbolEditor());
  const togglePins = () => (placingPins ? set({ placing: null }) : A.startPlacing(PIN_SYMBOL));
  // a brand-new symbol nobody has touched yet (empty, or still the starter drawing it opens with)
  const blank = !editing && !seedIds && !draft && idle && !quickDismissed && !tools && (Object.keys(doc.items).length === 0 || past === 0);
  return (
    <>
    <div className={`symbol-bar${fit}`} role="toolbar" aria-label="Symbol editor" ref={barRef}>
      <button className="secondary-btn" aria-label="Back to circuit" onClick={cancel} title="Back to the circuit without saving">
        <ArrowLeft size={14} /> <span className="sb-label">Circuit</span>
      </button>
      <div className="symbol-bar-title">
        <span className="symbol-bar-kicker">{title}</span>
        <span className="symbol-bar-ident">
          <input onFocus={e => e.currentTarget.select()} onKeyDown={e => { if (e.key === 'Enter' || e.key === 'Escape') e.currentTarget.blur(); }} className="input symbol-bar-name"  value={meta.name} aria-label="Symbol name" placeholder="Symbol name" onChange={(e) => setSymbolMeta({ name: e.target.value })} />
          <label className="symbol-bar-prefix" title="Reference prefix: R for resistors, U for ICs, Q for transistors…">
            <span>Ref</span>
            <input className="input" value={meta.prefix} aria-label="Reference prefix" onKeyDown={e => { if (e.key === 'Enter' || e.key === 'Escape') e.currentTarget.blur(); }} placeholder="U" maxLength={6} spellCheck={false} onChange={(e) => setSymbolMeta({ prefix: e.target.value.replace(/\s/g, '') })} />
          </label>
        </span>
      </div>
      <span className="divider" />
      <button className={placingPins ? 'secondary-btn sb-pin-btn active' : 'secondary-btn sb-pin-btn'} onClick={togglePins} aria-label="Add pin" aria-pressed={placingPins} title={`Place pins at wire ends${pinKey ? " (" + pinKey + ")" : ""}. Esc to stop.`}>
        <Pin size={14} /> <span className="sb-label">Add pin</span>
        {pinKey && <kbd className="sb-kbd">{pinKey}</kbd>}
      </button>
      <span className={pins.length ? 'symbol-bar-count' : 'symbol-bar-count warn'} title="Pins of the symbol (select one to rename it)">
        {pins.length} pin{pins.length === 1 ? '' : 's'}
      </span>
      <span className="divider" />
      <div className="sb-gen" role="group" aria-label="Generators">
        <button className="secondary-btn" aria-label="Generate symbol" title="Symbol generator: build an IC, amplifier or source outline from pin names" onClick={() => setTools('chip')}>
          <Wand2 size={14} /> <span className="sb-label">Generate</span>
        </button>
        <button className="secondary-btn" aria-label="Import SVG" title="Import an SVG drawing as the symbol" onClick={() => setTools('svg')}>
          <Upload size={14} /> <span className="sb-label">SVG</span>
        </button>
        <button className="secondary-btn" aria-label="Symbol code" title="Symbol code (drawing commands and pin list)" onClick={() => setTools('code')}>
          <Code2 size={14} /> <span className="sb-label">Code</span>
        </button>
      </div>
      <span className="grow" />
      {(error || problem) && <span className="symbol-bar-error">{problem ?? error}</span>}
      {meta.id && !meta.variantOf && (
        <button className="secondary-btn" onClick={() => save(true)} disabled={!!problem || !!draft} title="Save as a new symbol, leaving the original as it was">
          <span className="sb-label">Save as </span>copy
        </button>
      )}
      <button className="primary-btn" onClick={() => save(false)} disabled={!!problem || !!draft} title={`Save the symbol and go back to the circuit${shortcutHint('file.save')}`}>
        <Save size={14} /> <span className="sb-label">{meta.variantOf ? (meta.id ? 'Save this type' : 'Add this type') : meta.id ? 'Save symbol' : 'Add to library'}</span>
        <span className="sb-short">Save</span>
      </button>
      {draft && (
        <div className="symbol-bar-banner">
          <History size={14} />
          <span>Unsaved changes from {new Date(draft.t).toLocaleString([], { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' })} were kept.</span>
          <button className="primary-btn" onClick={restoreSymbolDraft}>
            Restore them
          </button>
          <button className="secondary-btn" onClick={dismissSymbolDraft}>
            Discard
          </button>
        </div>
      )}
    </div>
    {confirm && (
      <div className="se-confirm-backdrop" onPointerDown={(e) => e.target === e.currentTarget && setConfirm(false)}>
        <div className="se-confirm" role="alertdialog" aria-label="Unsaved changes">
          <strong>{draft ? 'Discard the recovered draft and leave?' : 'Save your changes to this symbol?'}</strong>
          <span className="muted small">If you go back without saving, your changes are lost.</span>
          <div className="btn-row">
            <button className="secondary-btn danger" onClick={closeSymbolEditor}>
              {draft ? 'Discard and leave' : 'Don’t save'}
            </button>
            <span className="grow" />
            <button className="secondary-btn" autoFocus onClick={() => setConfirm(false)}>
              Keep editing
            </button>
            {!draft && <button
              className="primary-btn"
              onClick={() => {
                setConfirm(false);
                save(false);
              }}
            >
              Save
            </button>}
          </div>
        </div>
      </div>
    )}
    {tools && <SymbolTools tab={tools} setTab={setTools} />}
    {blank && <QuickStart onDismiss={() => setQuickDismissed(true)} onGenerate={() => setTools('chip')} onSvg={() => setTools('svg')} onBlank={() => {
          setQuickDismissed(true);
          if (Object.keys(S().doc.items).length) replaceSymbolPage([], []);
        }} />}
    </>
  );
}

/** Body + leads + pins of a plain two- or three-pin part, in symbol coordinates. */
function starterPart(kind: 2 | 3): { prims: Prim[]; ports: PortDef[] } {
  if (kind === 2) {
    return {
      prims: [
        { t: 'rect', x: 20, y: 0, w: 60, h: 20, fill: 'bg' },
        { t: 'line', pts: [0, 10, 20, 10] },
        { t: 'line', pts: [80, 10, 100, 10] },
      ],
      ports: [
        { id: '1', name: '1', x: 0, y: 10, side: 'left' },
        { id: '2', name: '2', x: 100, y: 10, side: 'right' },
      ],
    };
  }
  return {
    prims: [
      { t: 'rect', x: 20, y: 0, w: 60, h: 60, rx: 2, fill: 'bg' },
      { t: 'line', pts: [0, 30, 20, 30] },
      { t: 'line', pts: [80, 30, 100, 30] },
      { t: 'line', pts: [50, 60, 50, 80] },
    ],
    ports: [
      { id: '1', name: '1', x: 0, y: 30, side: 'left' },
      { id: '2', name: '2', x: 100, y: 30, side: 'right' },
      { id: '3', name: '3', x: 50, y: 80, side: 'bottom' },
    ],
  };
}

/** Floating start card on a brand-new, empty symbol page. */
function QuickStart({ onGenerate, onSvg, onBlank, onDismiss }: { onDismiss: () => void; onGenerate: () => void; onSvg: () => void; onBlank: () => void }) {
  const starter = (kind: 2 | 3) => {
    const { prims, ports } = starterPart(kind);
    replaceSymbolPage(prims, ports);
  };
  return (
    <div className="se-quickstart" role="group" aria-label="Start a symbol">
      <div className="se-qs-head">
        <strong>Start with a template</strong>
        <button className="link-btn" onClick={onBlank}>
          Start blank
        </button>
      </div>
      <div className="se-qs-grid">
        <button className="se-qs-tile primary" onClick={onGenerate}>
          <Cpu size={18} />
          <span>
            <b>Generate from pins</b>
            <small>Lists, buses or spreadsheet</small>
          </span>
        </button>
        <button className="se-qs-tile" onClick={() => starter(2)}>
          <svg viewBox="0 0 40 16" width="36" height="16" aria-hidden>
            <path d="M1 8h8M31 8h8" />
            <rect x="9" y="3" width="22" height="10" rx="1" />
          </svg>
          <span>
            <b>Two-pin passive</b>
            <small>60 × 20 body, pins 1 · 2</small>
          </span>
        </button>
        <button className="se-qs-tile" onClick={() => starter(3)}>
          <svg viewBox="0 0 40 24" width="36" height="22" aria-hidden>
            <path d="M1 8h9M30 8h9M20 18v5" />
            <rect x="10" y="1" width="20" height="17" rx="1" />
          </svg>
          <span>
            <b>Three-pin device</b>
            <small>60 × 60 body, pins 1 · 2 · 3</small>
          </span>
        </button>
        <button className="se-qs-tile" onClick={onSvg}>
          <Upload size={18} />
          <span>
            <b>Import SVG</b>
            <small>Paste or load a drawing</small>
          </span>
        </button>
      </div>
      <button className="link-btn se-qs-hint" onClick={onDismiss}>Keep the drawing and start editing</button>
    </div>
  );
}

/**
 * A symbol on a schematic grid, the way it lands on a real sheet: its drawing,
 * pins, and ghost reference / value labels above and below.
 */
function SchematicPreview({ def, height = 170, refText, valueText }: { def: SymbolDef; height?: number; refText: string; valueText: string }) {
  const pad = 26;
  const vw = def.w + pad * 2;
  const vh = def.h + pad * 2;
  return (
    <div className="se-schem" style={{ height }}>
      <svg viewBox={`${-pad} ${-pad} ${vw} ${vh}`} preserveAspectRatio="xMidYMid meet" className="se-schem-svg">
        <g className="se-schem-sym">
          <SymbolBody def={def} sw={2} />
          {def.prims.map((p, i) =>
            p.t === 'text' ? (
              <text key={i} x={p.x} y={p.y} fontSize={p.size} textAnchor={p.anchor} fill={p.color ?? 'currentColor'} stroke="none" className="sym-text">
                {p.text}
              </text>
            ) : null,
          )}
        </g>
        {def.ports.map((p) => (
          <rect key={p.id} x={p.x - 2.5} y={p.y - 2.5} width={5} height={5} className="se-schem-pin" />
        ))}
        <text x={0} y={-7} className="se-schem-ghost" fontSize={10}>
          {refText}
        </text>
        <text x={0} y={def.h + 14} className="se-schem-ghost" fontSize={10}>
          {valueText}
        </text>
      </svg>
      <span className="se-schem-badge">
        {def.w} × {def.h} px · {def.ports.length} pin{def.ports.length === 1 ? '' : 's'}
      </span>
    </div>
  );
}

/** Generators that replace the page's drawing: chip builder, SVG import, symbol code. */
function SymbolTools({ tab, setTab: setTool }: { tab: ToolTab; setTab: (t: ToolTab | null) => void }) {
  const [err, setErr] = useState<string | null>(null);
  const [code] = useState(symbolCode);
  const done = () => setTool(null);
  // an error belongs to the tab it came from
  const setTab = (t: ToolTab | null) => {
    setErr(null);
    setTool(t);
  };
  return (
    <Modal title="Create symbol" onClose={done} width={tab === 'chip' ? 960 : 760} className="symbol-editor">
      <div className="tabs inline">
        <button className={tab === 'chip' ? 'active' : ''} onClick={() => setTab('chip')}>
          <Wand2 size={13} /> Generate
        </button>
        <button className={tab === 'svg' ? 'active' : ''} onClick={() => setTab('svg')}>
          <Upload size={13} /> Import SVG
        </button>
        <button className={tab === 'code' ? 'active' : ''} onClick={() => setTab('code')}>
          <Code2 size={13} /> Code
        </button>
      </div>
      {tab !== 'chip' && <p className="muted small">These replace what is on the symbol page (Undo brings it back).</p>}
      <div hidden={tab !== 'chip'}>
        <ChipBuilder
          onBuild={(b, recipe) => {
            replaceSymbolPage(b.prims, b.ports, recipe, b.pinLabels);
            if (!S().symbolSession?.meta.prefix) setSymbolMeta({ prefix: 'U' });
            done();
          }}
        />
      </div>
      <div hidden={tab !== 'svg'}>
        <SvgImport
          onImport={(p) => {
            replaceSymbolPage(p, []);
            done();
            toast('Imported: now add pins where wires should connect');
          }}
        />
      </div>
      <div hidden={tab !== 'code'}>
        <CodePane
          src={code}
          onApply={(draw, portsText) => {
            try {
              replaceSymbolPage(parseDraw(draw), parsePorts(portsText, 1e6, 1e6));
              done();
            } catch (e) {
              setErr((e as Error).message);
            }
          }}
        />
      </div>
      {err && <div className="error-note">{err}</div>}
    </Modal>
  );
}

/** Symbol tab of the right panel: what the symbol is called and how it is placed. */
export function SymbolProps() {
  const session = useStore((s) => s.symbolSession);
  const doc = useStore((s) => s.doc);
  const pins = useMemo(() => pagePins(doc), [doc]);
  const built = useMemo(() => {
    try {
      return pageToSymbol(doc);
    } catch {
      return null;
    }
  }, [doc]);
  const preview = useMemo<SymbolDef | null>(() => {
    if (!session || !built) return null;
    try {
      const src = { ...session.meta, id: 'preview', w: built.w, h: built.h, draw: '', ports: '' };
      const def = compileSource(src);
      return { ...def, prims: built.prims, ports: built.ports };
    } catch {
      return null;
    }
  }, [session, built]);
  const bases = useMemo(() => baseSymbols({ symbols: session?.stash.doc.symbols ?? {} }), [session?.stash.doc]);
  if (!session) return null;
  const { meta, stash } = session;
  const baseId = meta.variantOf || (session.editing && getSymbol(stash.doc, session.editing).variants?.length ? session.editing : '');
  const manageBase = baseId ? getSymbol(stash.doc, baseId) : null;
  const manageTypes = manageBase ? [manageBase, ...variantDefs({ symbols: stash.doc.symbols }, manageBase)] : [];
  return (
    <div className="symbol-props">
      <div className="se-preview">
        {preview ? (
          <SchematicPreview def={preview} height={176} refText={`${meta.prefix || 'U'}1`} valueText={meta.value || 'Value'} />
        ) : (
          <span className="se-preview-empty muted small">Nothing drawn yet</span>
        )}
      </div>
      <Section title="Symbol" defaultOpen id="sym-props">
        <Field label="Name">
          <TextInput value={meta.name} onChange={(name) => setSymbolMeta({ name })} />
        </Field>
        <Field label="Category">
          <select className="input" value={meta.category} onChange={(e) => setSymbolMeta({ category: e.target.value })}>
            {['My symbols', ...CATEGORY_ORDER].map((c) => (
              <option key={c}>{c}</option>
            ))}
          </select>
        </Field>
        <Field label="Ref prefix" hint="R for resistors, U for ICs, Q for transistors…">
          <TextInput value={meta.prefix} onChange={(prefix) => setSymbolMeta({ prefix })} />
        </Field>
        <Field label="Default value">
          <TextInput value={meta.value} onChange={(value) => setSymbolMeta({ value })} placeholder="e.g. 10kΩ" />
        </Field>
        <Field label="Fields" hint="Comma separated, e.g. Package=0805, Voltage=50V">
          <TextInput value={meta.fields} onChange={(fields) => setSymbolMeta({ fields })} placeholder="Package=0805, Tolerance=1%" />
        </Field>
        <Field label="Search words">
          <TextInput value={meta.keywords} onChange={(keywords) => setSymbolMeta({ keywords })} />
        </Field>
      </Section>
      <Section title={`Pins (${pins.length})`} defaultOpen id="sym-pins">
        <PinList pins={pins} box={built ? { x: built.origin.x, y: built.origin.y, w: built.w, h: built.h } : null} />
      </Section>
      <Section title="Types" id="sym-types" summary={meta.variantOf ? 'extra type' : 'standalone'}>
        <Field label="Drawing type" hint="Offer this drawing as an extra “type” of an existing symbol">
          <select
            className="input"
            value={meta.variantOf ?? ''}
            onChange={(e) => setSymbolMeta({ variantOf: e.target.value || undefined, ...(e.target.value ? {} : { variantName: '' }) })}
          >
            <option value="">Standalone symbol</option>
            {bases.filter(b => b.id !== meta.id).map((b) => (
              <option key={b.id} value={b.id}>
                {b.name} · {b.category}
              </option>
            ))}
          </select>
        </Field>
        {meta.variantOf && (
          <Field label="Type name" hint="Shown in the type picker, e.g. “Type B · source arrow”">
            <TextInput value={meta.variantName ?? ''} onChange={(variantName) => setSymbolMeta({ variantName })} placeholder="Type B" />
          </Field>
        )}
        {manageBase && (
          <div className="se-type-list">
            <div className="se-type-head">
              <Layers size={12} /> {manageTypes.length} type{manageTypes.length === 1 ? '' : 's'} of {manageBase.name}
            </div>
            {manageTypes.map((t, i) => (
              <div key={t.id} className={t.id === meta.id ? 'se-type-row active' : 'se-type-row'}>
                <span className="se-type-prev">
                  <SymbolPreview def={t} size={28} />
                </span>
                <span className="se-type-label">{i === 0 ? 'Type A · standard' : t.variantName || t.name}</span>
                <button className="mini-btn" title="Edit this type" onClick={() => openSymbolEditor({ editing: t.id })}>
                  <Pencil size={11} />
                </button>
                {t.id !== manageBase.id && (
                  <button className="mini-btn" title="Delete this type" disabled={t.id === session.editing} onClick={async () => {
                    if (await confirmDelete('Delete this drawing type?', 'Placed parts will use the standard drawing. This library change takes effect immediately, even if you leave without saving.'))
                      removeSymbolType(manageBase.id, t.id);
                  }}>
                    <Trash2 size={11} />
                  </button>
                )}
              </div>
            ))}
          </div>
        )}
      </Section>
      <Section title="Page" id="sym-page" summary={`grid ${doc.settings.grid}`}>
        <Field label="Grid" hint="Pins stay on the 10 px grid wires use; a finer grid helps with small details">
          <select className="input" value={doc.settings.grid} onChange={(e) => mutate((d) => void (d.settings.grid = +e.target.value), undefined, { allPages: true })}>
            {[1, 2, 5, 10, 20].map((g) => (
              <option key={g} value={g}>
                {g} px
              </option>
            ))}
          </select>
        </Field>
      </Section>
      <p className="muted small symbol-props-help">
        Draw with any tool, place parts from the library (they become part of the drawing), and add pins where wires connect. Save turns the page into the symbol.
      </p>
    </div>
  );
}

/** Pins in order: rename, find, delete; and which side of the outline each leaves from. */
function PinList({ pins, box }: { pins: ComponentItem[]; box: { x: number; y: number; w: number; h: number } | null }) {
  const selection = useStore((s) => s.selection);
  const [query, setQuery] = useState('');
  const matching = pins.filter(p => p.ref.toLowerCase().includes(query.trim().toLowerCase()));
  const names = new Map<string, number>();
  for (const p of pins) names.set(pinId(p.ref), (names.get(pinId(p.ref)) ?? 0) + 1);
  return (
    <div className="pin-list">
      {(pins.length > 6 || query) && <input type="search" className="input" placeholder="Find a pin…" aria-label="Find a pin" value={query} onChange={e => setQuery(e.target.value)}
        onKeyDown={e => {
          if (e.key === 'Escape') { setQuery(''); e.currentTarget.blur(); }
          if (e.key === 'Enter' && matching.length) { select([matching[0].id]); A.revealItems([matching[0].id]); }
        }} />}
      {query && !matching.length && <span className="muted small">No matching pins</span>}
      {matching.map((p) => (
        <div key={p.id} className={selection.includes(p.id) ? 'pin-row active' : 'pin-row'} onPointerEnter={() => set({ layerHover: [p.id] })} onPointerLeave={() => set({ layerHover: [] })}>
          <button className="mini-btn" title="Select and reveal this pin" onClick={() => { select([p.id]); A.revealItems([p.id]); }}>
            <Pin size={11} />
          </button>
          <PinName pin={p} dup={(names.get(pinId(p.ref)) ?? 0) > 1} />
          <span className="pin-side muted small">{box ? inferSide(p.x - box.x, p.y - box.y, box.w, box.h) : ''}</span>
          <button className="mini-btn" title="Delete this pin" disabled={p.locked} onClick={() => { select([p.id]); A.deleteSelection(); set({ layerHover: [] }); }}>
            <Trash2 size={11} />
          </button>
        </div>
      ))}
      <PinQuickAdd />
      {!pins.length && <p className="muted small">No pins yet: a symbol without pins can’t be wired.</p>}
    </div>
  );
}

function PinName({ pin, dup, focusKey }: { pin: ComponentItem; dup: boolean; focusKey?: string }) {
  return (
    <span className={dup ? 'pin-name dup' : 'pin-name'} title={dup ? 'Another pin has this name' : undefined}>
      <TextInput value={pin.ref} focusKey={focusKey} onChange={(v) => renamePin(pin.id, v)} />
    </span>
  );
}

const SIDES: { side: Side; key: string; label: string }[] = [
  { side: 'left', key: 'L', label: 'Left' },
  { side: 'right', key: 'R', label: 'Right' },
  { side: 'top', key: 'T', label: 'Top' },
  { side: 'bottom', key: 'B', label: 'Bottom' },
];

/** Name + side + "+": adds a pin on the next grid slot along that edge of the symbol. */
function PinQuickAdd() {
  const pinKey = useStore(() => symbolPinKey());
  const doc = useStore((s) => s.doc);
  const placingPins = useStore((s) => s.placing?.symbol === PIN_SYMBOL);
  const [name, setName] = useState('');
  const [side, setSide] = useState<Side>('left');
  const next = useMemo(() => nextPinName(doc), [doc]);
  const submit = () => {
    if (addSidePin(side, name.trim() || next)) setName('');
  };
  return (
    <div className="pin-quick">
      <div className="pin-quick-row">
        <input
          className="input mono pin-quick-name"
          value={name}
          placeholder={next}
          aria-label="New pin name"
          spellCheck={false}
          onChange={(e) => setName(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Escape') e.currentTarget.blur();
            if (e.key === 'Enter') {
              e.preventDefault();
              submit();
            }
          }}
        />
        <div className="pin-quick-sides" role="radiogroup" aria-label="Side">
          {SIDES.map((s) => (
            <button key={s.side} role="radio" aria-checked={side === s.side} className={side === s.side ? 'active' : ''} title={`${s.label} edge`} onClick={() => setSide(s.side)}>
              {s.key}
            </button>
          ))}
        </div>
        <button className="primary-btn pin-quick-add" title="Add the pin on the next free slot of that edge (Enter)" onClick={submit}>
          <Plus size={14} />
        </button>
      </div>
      <button className={placingPins ? 'secondary-btn pin-quick-place active' : 'secondary-btn pin-quick-place'} onClick={() => (placingPins ? set({ placing: null }) : A.startPlacing(PIN_SYMBOL))}>
        <Pin size={13} /> Place on canvas {pinKey && <kbd>{pinKey}</kbd>}
      </button>
    </div>
  );
}

const g10 = (v: number) => Math.round(v / 10) * 10;

/** The extent of the page's drawing (everything but the pins), or null when nothing is drawn. */
function bodyBox(doc: CircuitDoc): { x: number; y: number; w: number; h: number } | null {
  const items = Object.fromEntries(Object.entries(doc.items).filter(([, it]) => !isPin(it)));
  if (!Object.keys(items).length) return null;
  try {
    const s = pageToSymbol({ ...doc, items });
    return s && { x: s.origin.x, y: s.origin.y, w: s.w, h: s.h };
  } catch {
    return null;
  }
}

/**
 * Adds a pin called `name` on the next 20 px slot along `side` of the symbol.
 * With pins already on that side it lines up with them; otherwise it sits 20 px
 * out from the drawing with a lead back to it (or on the edge when nothing is drawn).
 */
function addSidePin(side: Side, name: string): boolean {
  const doc = S().doc;
  if (pagePins(doc).some((p) => pinId(p.ref) === pinId(name))) {
    toast(`There is already a pin called “${name}”`, 'error');
    return false;
  }
  const body = bodyBox(doc);
  const all = pagePins(doc);
  let outline: { x: number; y: number; w: number; h: number } | null = null;
  try {
    const s = pageToSymbol(doc);
    if (s) outline = { x: s.origin.x, y: s.origin.y, w: s.w, h: s.h };
  } catch {
    outline = body;
  }
  const horiz = side === 'left' || side === 'right';
  const onSide = outline ? all.filter((p) => inferSide(p.x - outline.x, p.y - outline.y, outline.w, outline.h) === side) : [];
  const lead = 20;
  // the coordinate across the edge (x for left/right pins, y for top/bottom)
  let across: number;
  if (onSide.length) {
    const vals = onSide.map((p) => (horiz ? p.x : p.y));
    across = side === 'left' || side === 'top' ? Math.min(...vals) : Math.max(...vals);
  } else if (body) {
    across = side === 'left' ? body.x - lead : side === 'right' ? body.x + body.w + lead : side === 'top' ? body.y - lead : body.y + body.h + lead;
  } else if (outline) {
    across = side === 'left' ? outline.x : side === 'right' ? outline.x + outline.w : side === 'top' ? outline.y : outline.y + outline.h;
  } else across = 0;
  across = g10(across);
  // the coordinate along the edge: one 20 px step past the last pin, or the middle of the drawing
  let along: number;
  if (onSide.length) along = Math.max(...onSide.map((p) => (horiz ? p.y : p.x))) + 20;
  else if (body) along = horiz ? body.y + body.h / 2 : body.x + body.w / 2;
  else if (outline) along = horiz ? outline.y : outline.x + 20;
  else along = 0;
  along = g10(along);
  const at = horiz ? { x: across, y: along } : { x: along, y: across };
  // a lead from the pin back to the drawing, when there is one
  let leadPrim: Prim | null = null;
  if (body) {
    const edge = side === 'left' ? body.x : side === 'right' ? body.x + body.w : side === 'top' ? body.y : body.y + body.h;
    const toward = side === 'left' || side === 'top' ? 1 : -1;
    const end = Math.abs(edge - across) <= 40 && Math.abs(edge - across) > 0 ? edge : across + toward * lead;
    leadPrim = { t: 'line', pts: horiz ? [at.x, at.y, end, at.y] : [at.x, at.y, at.x, end] };
  }
  let id = '';
  mutate((d) => {
    const plain = d as unknown as CircuitDoc;
    if (leadPrim) {
      const z = Math.max(0, ...Object.values(d.items).map((it) => ('z' in it && typeof it.z === 'number' ? it.z : 0))) + 1;
      for (const sh of primsToShapes(plain, [leadPrim])) {
        sh.z = z;
        d.items[sh.id] = sh;
      }
    }
    const pin = makePin(plain, at, name);
    id = pin.id;
    d.items[pin.id] = pin;
  });
  if (id) set({ layerHover: [] });
  return !!id;
}

function renamePin(id: string, name: string) {
  const v = name.trim();
  if (!v) return;
  mutate((d) => {
    const c = d.items[id];
    if (!isPin(c) || c.locked) return;
    const label = c.pinLabelId && d.items[c.pinLabelId];
    if (label && label.type === 'shape' && !label.locked && label.kind === 'text' && label.text && pinId(label.text) === pinId(c.ref)) {
      const width = measureText(v, label.fontSize ?? 9).w;
      label.x += (label.w - width) * (label.align === 'end' ? 1 : label.align === 'middle' ? 0.5 : 0);
      label.w = width;
      label.text = v;
    }
    c.ref = v;
  });
}

/** Right panel for a selected pin. */
export function PinPanel({ c }: { c: ComponentItem }) {
  const doc = useStore((s) => s.doc);
  const pins = useMemo(() => pagePins(doc), [doc]);
  const dup = pins.filter((p) => pinId(p.ref) === pinId(c.ref)).length > 1;
  const built = useMemo(() => {
    try {
      return pageToSymbol(doc);
    } catch {
      return null;
    }
  }, [doc]);
  const side = built ? inferSide(c.x - built.origin.x, c.y - built.origin.y, built.w, built.h) : null;
  return (
    <div className="symbol-props">
      <Section title="Pin" defaultOpen id="sym-pin">
        <Field label="Name" hint="Wires connect to the pin by this name; double-click a pin to come back here">
          <PinName pin={c} dup={dup} focusKey="value" />
        </Field>
        {(['x', 'y'] as const).map(axis => (
          <Field key={axis} label={axis.toUpperCase()}>
            <NumberInput value={c[axis]} step={doc.settings.grid} suffix="px"
              onChange={value => A.updateItems([c.id], item => { if (isPin(item)) item[axis] = value; })} />
          </Field>
        ))}
        {dup && <div className="error-note">Another pin is called “{c.ref}”: each pin needs its own name.</div>}
        <div className="muted small">
          {side && `Wire exit · ${side}`}
        </div>
        <div className="btn-row">
          <button className="secondary-btn" onClick={() => A.startPlacing(PIN_SYMBOL)}>
            <Pin size={13} /> Add more pins
          </button>
        </div>
        <p className="muted small">Drag pins to move them (arrow keys nudge). Pins sit where wires end, on the outline or anywhere on the drawing.</p>
      </Section>
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* Chip builder                                                        */
/* ------------------------------------------------------------------ */

interface GenPreset {
  label: string;
  shape: BodyShape;
  left: string;
  right: string;
  top: string;
  bottom: string;
  title: string;
}

const GEN_PRESETS: GenPreset[] = [
  { label: 'Op-Amp', shape: 'triangle', left: '-\n+', right: 'OUT', top: 'V+', bottom: 'V-', title: '' },
  { label: '8-Pin IC', shape: 'box', left: 'A0\nA1\nA2\nGND', right: 'VCC\nWP\nSCL\nSDA', top: '', bottom: '', title: 'IC' },
  { label: 'Regulator', shape: 'box', left: 'VIN', right: 'VOUT', top: '', bottom: 'GND', title: 'REG' },
  { label: 'Logic Gate', shape: 'box', left: 'A\nB', right: 'Y', top: '', bottom: '', title: '&' },
  { label: '2-Pin', shape: 'circle', left: '', right: '', top: '+', bottom: '-', title: '' },
];

function ChipBuilder({ onBuild }: { onBuild: (b: ReturnType<typeof generateSymbol>, draft: GeneratorDraft) => void }) {
  const prefix = useStore((s) => s.symbolSession?.meta.prefix || 'U');
  const [draft, setDraft] = useState<GeneratorDraft>(() => S().doc.generator ?? {
    shape: 'box', left: 'IN1\nIN2', right: 'OUT1\nOUT2', top: 'VCC', bottom: 'GND',
    title: 'IC', pitch: 20, lead: 20, numbers: true,
  });
  const patch = (change: Partial<GeneratorDraft>) => setDraft(prev => ({ ...prev, ...change }));
  const [table, setTable] = useState<string | null>(null);
  const [previous, setPrevious] = useState<GeneratorDraft | null>(null);
  const { shape, title, pitch, lead, numbers } = draft;
  const result = useMemo(() => {
    try {
      const current = table === null ? draft : { ...draft, ...parsePinTable(table) };
      const pins = parsePinLists(current);
      const built = generateSymbol({ ...current, ...pins });
      if (!built.ports.length) throw new Error('Add at least one pin to generate a symbol.');
      const preview: SymbolDef = { ...built, id: 'preview', name: title, prefix, category: 'My symbols' };
      return { current, built, preview, pins };
    } catch (e) {
      return { error: (e as Error).message };
    }
  }, [draft, table, title, prefix]);
  const shapes: { id: BodyShape; label: string; icon: JSX.Element }[] = [
    { id: 'box', label: 'Block', icon: <Square size={14} /> },
    { id: 'triangle', label: 'Amplifier', icon: <Triangle size={14} style={{ transform: 'rotate(90deg)' }} /> },
    { id: 'circle', label: 'Source', icon: <Circle size={14} /> },
  ];
  const replace = (next: GeneratorDraft) => {
    setPrevious(draft);
    setDraft(next);
    setTable(null);
  };
  return (
    <div className="chip-builder gen-split">
      <div className="gen-controls">
        <div className="gen-block">
          <div className="gen-row">
            <span className="gen-label">Templates</span>
            {previous && <button className="link-btn" onClick={() => replace(previous)}>Restore previous</button>}
          </div>
          <div className="gen-presets">
            {GEN_PRESETS.map(({ label, ...pr }) => (
              <button key={label} disabled={table !== null} className="gen-chip" onClick={() => replace({ ...draft, ...pr })}>{label}</button>
            ))}
          </div>
        </div>
        <div className="gen-seg" role="group" aria-label="Body shape">
          {shapes.map((s) => (
            <button key={s.id} aria-pressed={shape === s.id} className={shape === s.id ? 'active' : ''} onClick={() => patch({ shape: s.id })}>
              {s.icon} {s.label}
            </button>
          ))}
        </div>
        <div className="gen-row">
          <span className="gen-label">{table === null ? 'Pin names' : 'Paste two columns'}</span>
          {table === null ? <button className="link-btn" onClick={() => setTable('')}>Paste pin table</button> :
            <div className="btn-row">
              <button className="link-btn" onClick={() => setTable(null)}>Cancel</button>
              <button className="secondary-btn" disabled={!result.current} onClick={() => result.current && replace(result.current)}>Use rows</button>
            </div>}
        </div>
        {table === null ? <>
          <div className="chip-grid gen-pins">
            {SIDES.map(({ side, label }) => (
              <label className="gen-side" key={side}>
                <span>{label} <small>{result.pins?.[side].length}</small></span>
                <textarea className="input mono" rows={side === 'top' || side === 'bottom' ? 2 : 4} value={draft[side]} aria-label={label + ' pins'}
                  placeholder="No pins" spellCheck={false} onChange={(e) => patch({ [side]: e.target.value })} />
              </label>
            ))}
          </div>
          <p className="muted small gen-help">Separate names with commas or new lines. Expand a bus with <code>D[7:0]</code> or <code>{'Q<0:7>'}</code>.</p>
        </> : <>
          <textarea className="input mono gen-table" rows={9} autoFocus spellCheck={false} aria-label="Pin table" value={table}
            placeholder={'Name,Side\nDATA[7:0],left\nCLK,left\nOUT,right\nVCC,top\nGND,bottom'} onChange={e => setTable(e.target.value)} />
          <p className="muted small gen-help">Paste names and sides separated by tabs or commas. Use left, right, top or bottom. Rows replace all four lists.</p>
        </>}
        <div className="gen-options">
          <label className="gen-opt gen-title">
            <span>Body text</span>
            <input className="input" value={title} placeholder="Optional" onChange={(e) => patch({ title: e.target.value })} />
          </label>
          {(['pitch', 'lead'] as const).map(key => (
            <label key={key} className="gen-opt">
              <span>{key}</span>
              <select className="input" value={key === 'pitch' ? pitch : lead} onChange={(e) => patch({ [key]: +e.target.value })}>
                {(key === 'pitch' ? [20, 30, 40] : [10, 20]).map(v => <option key={v} value={v}>{v} px</option>)}
              </select>
            </label>
          ))}
          <label className="check gen-opt-check" title="Number anticlockwise from the upper left">
            <input type="checkbox" checked={numbers} onChange={(e) => patch({ numbers: e.target.checked })} /> Pin numbers
          </label>
        </div>
      </div>
      <div className="gen-preview">
        {result.preview ? <SchematicPreview def={result.preview} height={390} refText={prefix + '1'} valueText="" /> :
          <div className="se-schem gen-invalid" role="status">{result.error}</div>}
        <button className="primary-btn gen-cta" disabled={!result.built} onClick={() => result.built && onBuild(result.built, result.current)}>
          <Wand2 size={15} /> Generate symbol
        </button>
        <span className="muted small gen-note">Replaces the drawing, including manual edits. Undo restores it.</span>
      </div>
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* SVG import                                                          */
/* ------------------------------------------------------------------ */

export function SvgImport({ onImport }: { onImport: (p: Prim[], w: number, h: number) => void }) {
  const [text, setText] = useState('');
  const [size, setSize] = useState(80);
  const [err, setErr] = useState<string | null>(null);
  const run = () => {
    try {
      const { prims, w, h } = svgToPrims(text, size);
      onImport(prims, w, h);
    } catch (e) {
      setErr((e as Error).message);
    }
  };
  return (
    <div className="svg-import">
      <p className="muted small">Paste SVG markup (or load a file). Shapes are converted to symbol outlines and scaled to fit; then add pins in Draw.</p>
      <textarea className="input mono" rows={12} value={text} onChange={(e) => setText(e.target.value)} placeholder="<svg …>…</svg>" />
      <div className="btn-row">
        <label className="secondary-btn">
          Load .svg file
          <input
            type="file"
            accept=".svg,image/svg+xml"
            hidden
            onChange={async (e) => {
              const f = e.target.files?.[0];
              if (f) setText(await f.text());
            }}
          />
        </label>
        <Field label="Fit to">
          <NumberInput value={size} min={20} max={300} step={20} suffix="px" onChange={setSize} />
        </Field>
        <button className="primary-btn" disabled={!text.trim()} onClick={run}>
          Convert
        </button>
      </div>
      {err && <div className="error-note">{err}</div>}
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* Code pane                                                           */
/* ------------------------------------------------------------------ */

export function CodePane({ src, onApply }: { src: { draw: string; ports: string }; onApply: (draw: string, ports: string) => void }) {
  const [draw, setDraw] = useState(src.draw);
  const [ports, setPorts] = useState(src.ports);
  return (
    <div className="code-pane">
      <div className="code-help muted small">
        <code>L x1 y1 x2 y2…</code> line · <code>G/GF/GB …</code> polygon (outline / filled / opaque) · <code>R x y w h [rx]</code> rect · <code>C cx cy r</code> circle · <code>E cx cy rx ry</code> ellipse ·{' '}
        <code>A cx cy r a1 a2</code> arc · <code>P d</code> SVG path · <code>T x y size s|m|e text</code> · <code>W width</code> · <code>D …</code> dashed line
      </div>
      <Field label="Drawing" wide>
        <textarea className="input mono" rows={14} value={draw} onChange={(e) => setDraw(e.target.value)} spellCheck={false} />
      </Field>
      <Field label="Pins (name:x,y …)" wide>
        <input className="input mono" value={ports} onChange={(e) => setPorts(e.target.value)} spellCheck={false} />
      </Field>
      <button className="primary-btn" onClick={() => onApply(draw, ports)}>
        Apply
      </button>
    </div>
  );
}
