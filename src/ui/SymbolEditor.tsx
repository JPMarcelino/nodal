import { ArrowLeft, Circle, Code2, Cpu, History, Layers, Pencil, Pin, Plus, Save, Square, Trash2, Triangle, Upload, Wand2 } from 'lucide-react';
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { SymbolBody, SymbolPreview } from '../canvas/SymbolGraphic';
import { compileSource, parseDraw, parsePorts } from '../model/symbols/dsl';
import { baseSymbols, getSymbol, variantDefs } from '../model/registry';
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
} from '../store/symbolSession';
import { svgToPrims } from '../io/svgImport';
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
  const past = useStore((s) => s.past.length);
  const [tools, setTools] = useState<ToolTab | null>(null);
  const [confirm, setConfirm] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [quickDismissed, setQuickDismissed] = useState(false);
  const pins = useMemo(() => pagePins(doc), [doc]);
  // once anything has been drawn the start card stays gone, even when Undo empties the page again
  useEffect(() => {
    if (past > 0) setQuickDismissed(true);
  }, [past]);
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
      setFit(w < 520 ? ' tiny' : w < 860 ? ' compact' : '');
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
  const problem = useMemo(() => {
    try {
      pageToSymbol(doc);
      return null;
    } catch (e) {
      return (e as Error).message;
    }
  }, [doc]);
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
  const blank = !editing && !seedIds && !draft && !quickDismissed && !tools && (Object.keys(doc.items).length === 0 || past === 0);
  return (
    <>
    <div className={`symbol-bar${fit}`} role="toolbar" aria-label="Symbol editor" ref={barRef}>
      <button className="secondary-btn" onClick={cancel} title="Back to the circuit without saving">
        <ArrowLeft size={14} /> <span className="sb-label">Circuit</span>
      </button>
      <div className="symbol-bar-title">
        <span className="symbol-bar-kicker">{title}</span>
        <span className="symbol-bar-ident">
          <input className="input symbol-bar-name" value={meta.name} aria-label="Symbol name" placeholder="Symbol name" onChange={(e) => setSymbolMeta({ name: e.target.value })} />
          <label className="symbol-bar-prefix" title="Reference prefix: R for resistors, U for ICs, Q for transistors…">
            <span>Ref</span>
            <input className="input" value={meta.prefix} aria-label="Reference prefix" placeholder="U" maxLength={6} spellCheck={false} onChange={(e) => setSymbolMeta({ prefix: e.target.value.replace(/\s/g, '') })} />
          </label>
        </span>
      </div>
      <span className="divider" />
      <button className={placingPins ? 'secondary-btn sb-pin-btn active' : 'secondary-btn sb-pin-btn'} onClick={togglePins} title="Add pins: click where wires should connect — near a lead's end it snaps onto it (N; Esc to stop)">
        <Pin size={14} /> <span className="sb-label">Add pin</span>
        <kbd className="sb-kbd">N</kbd>
      </button>
      <span className={pins.length ? 'symbol-bar-count' : 'symbol-bar-count warn'} title="Pins of the symbol (select one to rename it)">
        {pins.length} pin{pins.length === 1 ? '' : 's'}
      </span>
      <span className="divider" />
      <div className="sb-gen" role="group" aria-label="Generators">
        <button className="secondary-btn" title="Symbol generator: build an IC, amplifier or source outline from pin names" onClick={() => setTools('chip')}>
          <Wand2 size={14} /> <span className="sb-label">Generate</span>
        </button>
        <button className="secondary-btn" title="Import an SVG drawing as the symbol" onClick={() => setTools('svg')}>
          <Upload size={14} /> <span className="sb-label">SVG</span>
        </button>
        <button className="secondary-btn" title="Symbol code (drawing commands and pin list)" onClick={() => setTools('code')}>
          <Code2 size={14} /> <span className="sb-label">Code</span>
        </button>
      </div>
      <span className="grow" />
      {(error || problem) && <span className="symbol-bar-error">{problem ?? error}</span>}
      {meta.id && !meta.variantOf && (
        <button className="secondary-btn" onClick={() => save(true)} disabled={!!problem} title="Save as a new symbol, leaving the original as it was">
          <span className="sb-label">Save as </span>copy
        </button>
      )}
      <button className="primary-btn" onClick={() => save(false)} disabled={!!problem} title={`Save the symbol and go back to the circuit${shortcutHint('file.save')}`}>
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
          <strong>Save your changes to this symbol?</strong>
          <span className="muted small">If you go back without saving, your changes are lost.</span>
          <div className="btn-row">
            <button className="secondary-btn danger" onClick={closeSymbolEditor}>
              Don’t save
            </button>
            <span className="grow" />
            <button className="secondary-btn" autoFocus onClick={() => setConfirm(false)}>
              Keep editing
            </button>
            <button
              className="primary-btn"
              onClick={() => {
                setConfirm(false);
                save(false);
              }}
            >
              Save
            </button>
          </div>
        </div>
      </div>
    )}
    {tools && <SymbolTools tab={tools} setTab={setTools} />}
    {blank && <QuickStart onGenerate={() => setTools('chip')} onSvg={() => setTools('svg')} onBlank={() => {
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
function QuickStart({ onGenerate, onSvg, onBlank }: { onGenerate: () => void; onSvg: () => void; onBlank: () => void }) {
  const starter = (kind: 2 | 3) => {
    const { prims, ports } = starterPart(kind);
    replaceSymbolPage(prims, ports);
  };
  return (
    <div className="se-quickstart" role="dialog" aria-label="Start a symbol">
      <div className="se-qs-head">
        <strong>Start your symbol</strong>
        <button className="link-btn" onClick={onBlank}>
          Start blank
        </button>
      </div>
      <div className="se-qs-grid">
        <button className="se-qs-tile primary" onClick={onGenerate}>
          <Cpu size={18} />
          <span>
            <b>Generate IC / Block</b>
            <small>Pins by name, live preview</small>
          </span>
        </button>
        <button className="se-qs-tile" onClick={() => starter(2)}>
          <svg viewBox="0 0 40 16" width="36" height="16" aria-hidden>
            <path d="M1 8h8M31 8h8" />
            <rect x="9" y="3" width="22" height="10" rx="1" />
          </svg>
          <span>
            <b>2-Pin Passive</b>
            <small>60 × 20 body, pins 1 · 2</small>
          </span>
        </button>
        <button className="se-qs-tile" onClick={() => starter(3)}>
          <svg viewBox="0 0 40 24" width="36" height="22" aria-hidden>
            <path d="M1 8h9M30 8h9M20 18v5" />
            <rect x="10" y="1" width="20" height="17" rx="1" />
          </svg>
          <span>
            <b>3-Pin Device</b>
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
      <p className="se-qs-hint">
        Or draw directly on the canvas with the tools on the left · Press <kbd>N</kbd> to place pins
      </p>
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
  const done = () => setTool(null);
  // an error belongs to the tab it came from
  const setTab = (t: ToolTab | null) => {
    setErr(null);
    setTool(t);
  };
  return (
    <Modal title="Symbol generators" onClose={done} width={tab === 'chip' ? 880 : 760} className="symbol-editor">
      <div className="tabs inline">
        <button className={tab === 'chip' ? 'active' : ''} onClick={() => setTab('chip')}>
          <Wand2 size={13} /> Symbol generator
        </button>
        <button className={tab === 'svg' ? 'active' : ''} onClick={() => setTab('svg')}>
          <Upload size={13} /> Import SVG
        </button>
        <button className={tab === 'code' ? 'active' : ''} onClick={() => setTab('code')}>
          <Code2 size={13} /> Code
        </button>
      </div>
      {tab !== 'chip' && <p className="muted small">These replace what is on the symbol page (Undo brings it back).</p>}
      {tab === 'chip' && (
        <ChipBuilder
          onBuild={(b) => {
            replaceSymbolPage(b.prims, b.ports);
            if (!S().symbolSession?.meta.prefix) setSymbolMeta({ prefix: 'U' });
            done();
          }}
        />
      )}
      {tab === 'svg' && (
        <SvgImport
          onImport={(p) => {
            replaceSymbolPage(p, []);
            done();
            toast('Imported: now add pins where wires should connect');
          }}
        />
      )}
      {tab === 'code' && (
        <CodePane
          src={symbolCode()}
          onApply={(draw, portsText) => {
            try {
              replaceSymbolPage(parseDraw(draw), parsePorts(portsText, 1e6, 1e6));
              done();
            } catch (e) {
              setErr((e as Error).message);
            }
          }}
        />
      )}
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
            <option value="">— standalone symbol —</option>
            {bases.map((b) => (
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
                  <button className="mini-btn" title="Delete this type" onClick={() => removeSymbolType(manageBase.id, t.id)}>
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
  const names = new Map<string, number>();
  for (const p of pins) names.set(pinId(p.ref), (names.get(pinId(p.ref)) ?? 0) + 1);
  return (
    <div className="pin-list">
      {pins.map((p) => (
        <div key={p.id} className={selection.includes(p.id) ? 'pin-row active' : 'pin-row'} onPointerEnter={() => set({ layerHover: [p.id] })} onPointerLeave={() => set({ layerHover: [] })}>
          <button className="mini-btn" title="Select this pin" onClick={() => select([p.id])}>
            <Pin size={11} />
          </button>
          <PinName pin={p} dup={(names.get(pinId(p.ref)) ?? 0) > 1} />
          <span className="pin-side muted small">{box ? inferSide(p.x - box.x, p.y - box.y, box.w, box.h) : ''}</span>
          <button className="mini-btn" title="Delete this pin" onClick={() => mutate((d) => void delete d.items[p.id], S().selection.filter((id) => id !== p.id))}>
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
        <Pin size={13} /> Place on canvas <kbd>N</kbd>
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
  if (id) select([id]);
  return true;
}

function renamePin(id: string, name: string) {
  const v = name.trim();
  if (!v) return;
  mutate((d) => {
    const c = d.items[id];
    if (c?.type === 'component') c.ref = v;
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
        {dup && <div className="error-note">Another pin is called “{c.ref}”: each pin needs its own name.</div>}
        <div className="muted small">
          At {Math.round(c.x)}, {Math.round(c.y)}
          {side && ` · wires leave it to the ${side}`}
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

type BodyShape = 'box' | 'triangle' | 'circle';

interface GenOptions {
  shape: BodyShape;
  left: string[];
  right: string[];
  top: string[];
  bottom: string[];
  title: string;
  pitch: number;
  lead: number;
  numbers: boolean;
}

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

const c20 = (v: number) => Math.ceil(v / 20) * 20;
const n10 = (v: number) => Math.round(v / 10) * 10;
/** `n` slots `pitch` apart, centred on `mid` (snapped to the 10 px grid). */
const centred = (n: number, mid: number, pitch: number) => Array.from({ length: n }, (_, i) => n10(mid + (i - (n - 1) / 2) * pitch));

/**
 * Builds a symbol drawing from pin names: a body (box, amplifier triangle or
 * circle), a lead out to each pin, the pin names inside the body and, if asked,
 * pin numbers counted anticlockwise from the top left as on an IC.
 */
export function generateSymbol(o: GenOptions): { w: number; h: number; prims: Prim[]; ports: PortDef[] } {
  const { shape, left: L, right: R, top: T, bottom: B, pitch: p, lead } = o;
  const x0 = L.length ? lead : 0;
  const y0 = T.length ? lead : 0;
  let bodyW: number;
  let bodyH: number;
  if (shape === 'box') {
    const rows = Math.max(L.length, R.length, 1);
    const cols = Math.max(T.length, B.length, 0);
    const maxName = Math.max(0, ...L.map((s) => s.length)) + Math.max(0, ...R.map((s) => s.length));
    bodyW = Math.max(60, c20(maxName * 6.2 + 30), c20((cols + 1) * p));
    bodyH = Math.max(40, c20((rows + 1) * p));
  } else if (shape === 'triangle') {
    bodyH = Math.max(60, c20((Math.max(L.length, R.length, 1) + 1) * p));
    bodyW = Math.max(bodyH, c20((Math.max(T.length, B.length) + 1) * p * 2));
  } else {
    bodyW = bodyH = Math.max(40, c20((Math.max(L.length, R.length, T.length, B.length, 1) + 1) * p));
  }
  const x1 = x0 + bodyW;
  const y1 = y0 + bodyH;
  const w = x1 + (R.length ? lead : 0);
  const h = y1 + (B.length ? lead : 0);
  const xc = (x0 + x1) / 2;
  const yc = (y0 + y1) / 2;
  const r = bodyW / 2;
  const prims: Prim[] = [];
  if (shape === 'box') prims.push({ t: 'rect', x: x0, y: y0, w: bodyW, h: bodyH, rx: 2, fill: 'bg' });
  else if (shape === 'triangle') prims.push({ t: 'poly', pts: [x0, y0, x1, yc, x0, y1], fill: 'bg' });
  else prims.push({ t: 'circle', cx: xc, cy: yc, r, fill: 'bg' });

  // where each pin sits (p*) and where its lead meets the body (b*)
  type Spot = { name: string; side: Side; px: number; py: number; bx: number; by: number };
  const along = (n: number, start: number, mid: number) => (shape === 'box' ? Array.from({ length: n }, (_, i) => start + p * (i + 1)) : centred(n, mid, p));
  const circleEdge = (d: number) => Math.sqrt(Math.max(0, r * r - d * d));
  const spots: Record<Side, Spot[]> = { left: [], right: [], top: [], bottom: [] };
  along(L.length, y0, yc).forEach((y, i) => {
    const bx = shape === 'circle' ? xc - circleEdge(y - yc) : x0;
    spots.left.push({ name: L[i], side: 'left', px: 0, py: y, bx, by: y });
  });
  along(R.length, y0, yc).forEach((y, i) => {
    const bx = shape === 'circle' ? xc + circleEdge(y - yc) : shape === 'triangle' ? x0 + bodyW * (1 - Math.abs(y - yc) / (bodyH / 2)) : x1;
    spots.right.push({ name: R[i], side: 'right', px: w, py: y, bx, by: y });
  });
  along(T.length, x0, xc).forEach((x, i) => {
    const by = shape === 'circle' ? yc - circleEdge(x - xc) : shape === 'triangle' ? y0 + ((bodyH / 2) * (x - x0)) / bodyW : y0;
    spots.top.push({ name: T[i], side: 'top', px: x, py: 0, bx: x, by });
  });
  along(B.length, x0, xc).forEach((x, i) => {
    const by = shape === 'circle' ? yc + circleEdge(x - xc) : shape === 'triangle' ? y1 - ((bodyH / 2) * (x - x0)) / bodyW : y1;
    spots.bottom.push({ name: B[i], side: 'bottom', px: x, py: h, bx: x, by });
  });

  const ports: PortDef[] = [];
  const used = new Set<string>();
  // anticlockwise from the top left: left down, bottom across, right up, top back
  const order = [...spots.left, ...spots.bottom, ...[...spots.right].reverse(), ...[...spots.top].reverse()];
  order.forEach((s, k) => {
    const rb = (v: number) => Math.round(v * 100) / 100;
    prims.push({ t: 'line', pts: [s.px, s.py, rb(s.bx), rb(s.by)] });
    const label = !(shape === 'triangle' && s.side === 'right');
    if (label) {
      if (s.side === 'left') prims.push({ t: 'text', x: rb(s.bx + 4), y: s.by + 3.5, size: 9, anchor: 'start', text: s.name });
      else if (s.side === 'right') prims.push({ t: 'text', x: rb(s.bx - 4), y: s.by + 3.5, size: 9, anchor: 'end', text: s.name });
      else if (s.side === 'top') prims.push({ t: 'text', x: s.bx, y: rb(s.by + 11), size: 8, anchor: 'middle', text: s.name });
      else prims.push({ t: 'text', x: s.bx, y: rb(s.by - 4), size: 8, anchor: 'middle', text: s.name });
    }
    if (o.numbers && lead >= 10) {
      const n = String(k + 1);
      if (s.side === 'left' || s.side === 'right') prims.push({ t: 'text', x: rb((s.px + s.bx) / 2), y: s.py - 3, size: 7, anchor: 'middle', text: n });
      else prims.push({ t: 'text', x: s.px + 3, y: rb((s.py + s.by) / 2 + 2.5), size: 7, anchor: 'start', text: n });
    }
    let id = s.name.replace(/[\s:,]/g, '_');
    while (used.has(id)) id += '_';
    used.add(id);
    ports.push({ id, name: s.name, x: s.px, y: s.py, side: s.side });
  });
  if (o.title) {
    const tx = shape === 'triangle' ? x0 + bodyW * 0.38 : xc;
    prims.push({ t: 'text', x: rb2(tx), y: yc + 4, size: shape === 'circle' ? 10 : 11, anchor: 'middle', text: o.title });
  }
  return { w, h, prims, ports };
}

const rb2 = (v: number) => Math.round(v * 100) / 100;

export function ChipBuilder({ onBuild }: { onBuild: (b: { w: number; h: number; prims: Prim[]; ports: PortDef[] }) => void }) {
  const prefix = useStore((s) => s.symbolSession?.meta.prefix || 'U');
  const [shape, setShape] = useState<BodyShape>('box');
  const [left, setLeft] = useState('VCC\nIN1\nIN2\nGND');
  const [right, setRight] = useState('OUT1\nOUT2');
  const [top, setTop] = useState('');
  const [bottom, setBottom] = useState('');
  const [title, setTitle] = useState('IC');
  const [pitch, setPitch] = useState(20);
  const [lead, setLead] = useState(20);
  const [numbers, setNumbers] = useState(true);
  const lines = (s: string) => s.split(/[\n,]/).map((x) => x.trim()).filter(Boolean);
  const built = useMemo(
    () => generateSymbol({ shape, left: lines(left), right: lines(right), top: lines(top), bottom: lines(bottom), title, pitch, lead, numbers }),
    [shape, left, right, top, bottom, title, pitch, lead, numbers],
  );
  const preview = useMemo<SymbolDef>(() => ({ id: 'gen-preview', name: title || 'Symbol', category: 'My symbols', w: built.w, h: built.h, prims: built.prims, ports: built.ports, prefix }), [built, title, prefix]);
  const dupNames = useMemo(() => {
    const seen = new Set<string>();
    const dups = new Set<string>();
    for (const p of built.ports) {
      const k = pinId(p.name);
      if (seen.has(k)) dups.add(p.name);
      seen.add(k);
    }
    return [...dups];
  }, [built]);
  const applyPreset = (pr: GenPreset) => {
    setShape(pr.shape);
    setLeft(pr.left);
    setRight(pr.right);
    setTop(pr.top);
    setBottom(pr.bottom);
    setTitle(pr.title);
  };
  const shapes: { id: BodyShape; label: string; icon: JSX.Element }[] = [
    { id: 'box', label: 'IC / Box', icon: <Square size={13} /> },
    { id: 'triangle', label: 'Triangle / Amp', icon: <Triangle size={13} style={{ transform: 'rotate(90deg)' }} /> },
    { id: 'circle', label: 'Circle / Source', icon: <Circle size={13} /> },
  ];
  const pinBox = (label: string, value: string, set: (v: string) => void, rows: number) => (
    <Field label={label} wide>
      <textarea className="input mono" rows={rows} value={value} spellCheck={false} onChange={(e) => set(e.target.value)} />
    </Field>
  );
  return (
    <div className="chip-builder gen-split">
      <div className="gen-controls">
        <div className="gen-block">
          <span className="gen-label">Body shape</span>
          <div className="gen-seg" role="radiogroup" aria-label="Body shape">
            {shapes.map((s) => (
              <button key={s.id} role="radio" aria-checked={shape === s.id} className={shape === s.id ? 'active' : ''} onClick={() => setShape(s.id)}>
                {s.icon} {s.label}
              </button>
            ))}
          </div>
        </div>
        <div className="gen-block">
          <span className="gen-label">Quick presets</span>
          <div className="gen-presets">
            {GEN_PRESETS.map((pr) => (
              <button key={pr.label} className="gen-chip" onClick={() => applyPreset(pr)}>
                {pr.label}
              </button>
            ))}
          </div>
        </div>
        <div className="chip-grid gen-pins">
          {pinBox('Left pins', left, setLeft, 5)}
          {pinBox('Right pins', right, setRight, 5)}
          {pinBox('Top pins', top, setTop, 2)}
          {pinBox('Bottom pins', bottom, setBottom, 2)}
        </div>
        <div className="gen-options">
          <label className="gen-opt gen-title">
            <span>Title</span>
            <input className="input" value={title} placeholder="none" onChange={(e) => setTitle(e.target.value)} />
          </label>
          <label className="gen-opt">
            <span>Pitch</span>
            <select className="input" value={pitch} onChange={(e) => setPitch(+e.target.value)}>
              {[20, 30, 40].map((v) => (
                <option key={v} value={v}>
                  {v} px
                </option>
              ))}
            </select>
          </label>
          <label className="gen-opt">
            <span>Lead</span>
            <select className="input" value={lead} onChange={(e) => setLead(+e.target.value)}>
              {[10, 20].map((v) => (
                <option key={v} value={v}>
                  {v} px
                </option>
              ))}
            </select>
          </label>
          <label className="check gen-opt-check">
            <input type="checkbox" checked={numbers} onChange={(e) => setNumbers(e.target.checked)} /> Pin numbers
          </label>
        </div>
        <p className="muted small gen-help">One pin name per line (or comma separated). Tweak the result with the drawing tools afterwards.</p>
      </div>
      <div className="gen-preview">
        <SchematicPreview def={preview} height={340} refText={`${prefix}1`} valueText={title || 'Value'} />
        {dupNames.length > 0 && <div className="error-note">Pin names repeat: {dupNames.join(', ')} — each pin needs its own name.</div>}
        <button className="primary-btn gen-cta" onClick={() => onBuild(built)} disabled={!built.ports.length || dupNames.length > 0}>
          <Wand2 size={14} /> Generate symbol
        </button>
        <span className="muted small gen-note">Replaces what is on the symbol page · Undo brings it back</span>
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
