import { CheckCircle2, ChevronDown, Columns3, Crosshair, Grid2x2, Grid3x3, Grip, Hash, Info, Magnet, Plus, Type, XCircle } from 'lucide-react';
import { useEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import type { GridStyle, Tool } from '../model/types';
import { GRID_SIZES, GRID_STYLE_NAMES } from '../model/doc';
import { COMMAND_MAP, keysFor, prettyKey, setGridSize } from '../store/commands';
import { dismissToast, readOnly, useStore, type Toast } from '../store/store';
import { isExplainTool } from '../store/explain';
import { NumberInput } from './controls';

const DRAG = 'Drag to draw · Esc returns to select';
const TOOL_HINT: Record<Tool, string> = {
  select: 'Click a wire, click again on a segment to select it · Del removes the segment · Alt-drag on a wire to branch',
  wire: 'Wire — click or drag from a pin, wire or the grid · click to bend, double-click to finish · Space flips the bend · Tab: 90° / 45° / any angle',
  node: 'Drag a wire bend, shape node or handle · click a shape edge to add a node · double-click a node: corner / smooth · Alt-drag a handle to break it · Del removes a node',
  solder: 'Click a wire crossing or a pin to solder it · click a junction to unsolder',
  rect: DRAG,
  zone: DRAG,
  ellipse: DRAG,
  line: `${DRAG} · Shift 15° steps · drag the + to bow it · Shift-click a point to remove it`,
  arrow: `${DRAG} · Shift 15° steps · drag the + to bow it · Shift-click a point to remove it`,
  frame: 'Drag a presentation frame · its order is the slide order',
  polygon: 'Click the corners · click the first corner again (or double-click / Enter) to close · Shift 45° · Backspace undo corner',
  path: 'Click for a corner, drag for a curve · click the first node to close · double-click / Enter ends an open path · Shift 45° · Backspace removes the last node',
  text: 'Click to place text',
  pan: 'Drag to pan',
  pen: 'Draw freehand · hold still at the end to snap to a clean line, arrow, arc or shape, keep holding to resize it · Shift draws straight lines, pause for a corner',
  highlighter: 'Drag to highlight',
  laser: 'Point with the laser · its trail fades',
  eraser: 'Drag over ink to erase it',
  trace: 'Click a wire, pin or part to light up its nets · click again to clear',
  callout: 'Click to drop a numbered callout',
};
const keyOf = (id: string) => prettyKey(keysFor(id)[0] ?? '');

export function StatusBar() {
  // whole units only, so sub-unit pointer moves don't re-render the status bar
  const cx = useStore((s) => Math.round(s.cursor.x));
  const cy = useStore((s) => Math.round(s.cursor.y));
  const selection = useStore((s) => s.selection.length);
  const tool = useStore((s) => s.tool);
  const placing = useStore((s) => s.placing);
  const zoom = useStore((s) => s.view.zoom);
  const scope = useStore((s) => s.scope);
  const filePath = useStore((s) => s.filePath);
  // the hint line on the canvas says it better; explain tools keep theirs here
  const hintLine = useStore((s) => s.prefs.showHints && !s.viewOnly && !isExplainTool(s.tool));
  const hint = placing ? `Placing — click to drop · ${keyOf('arrange.rotateCw')} rotate · ${keyOf('arrange.flipH')}/${keyOf('arrange.flipV')} flip · Esc cancel` : TOOL_HINT[tool];
  return (
    <footer className="statusbar">
      <span className="status-hint">{hintLine ? null : hint}</span>
      <span className="grow" />
      {filePath && <span className="status-item path" title={filePath}>{filePath.split(/[\\/]/).pop()}</span>}
      {scope && <span className="status-item accent">in group</span>}
      {selection > 0 && <span className="status-item">{selection} selected</span>}
      <SnapToggles />
      <span className="status-item mono status-coords">
        {cx}, {cy}
      </span>
      <span className="status-item mono">{Math.round(zoom * 100)}%</span>
    </footer>
  );
}

const GRID_STYLE_ICONS: Record<GridStyle, ReactNode> = { dots: <Grip size={13} />, lines: <Hash size={13} />, crosses: <Plus size={13} />, major: <Grid2x2 size={13} /> };

const gridText = (g: number) => `${+g.toFixed(4)}`;

/** The grid / snap step: an always-visible chip with the current size and a menu of common steps. */
function GridSizeMenu({ grid, disabled }: { grid: number; disabled: boolean }) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    if (!open) return;
    const close = (e: PointerEvent) => {
      if (ref.current?.contains(e.target as Node)) return;
      // commit a half-typed custom size before the menu (and its input) goes away
      (document.activeElement as HTMLElement | null)?.blur();
      setOpen(false);
    };
    // capture phase: Esc closes only this menu, the canvas never sees it
    const esc = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      e.preventDefault();
      e.stopPropagation();
      setOpen(false);
    };
    window.addEventListener('pointerdown', close, true);
    window.addEventListener('keydown', esc, true);
    return () => {
      window.removeEventListener('pointerdown', close, true);
      window.removeEventListener('keydown', esc, true);
    };
  }, [open]);
  // the View menu, context menu and command palette open it from anywhere
  useEffect(() => {
    const openIt = () => !disabled && setOpen(true);
    window.addEventListener('nodal:grid-size', openIt);
    return () => window.removeEventListener('nodal:grid-size', openIt);
  }, [disabled]);
  const pick = (size: number) => {
    setGridSize(size);
    setOpen(false);
  };
  const isOn = (size: number) => Math.abs(size - grid) < 1e-9;
  return (
    <span className="status-pop" ref={ref}>
      <button
        className={`status-toggle grid-size-btn${open ? ' open' : ''}`}
        onClick={() => setOpen(!open)}
        title={`Grid size: ${gridText(grid)} px — click to change`}
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-label={`Grid size ${gridText(grid)} pixels`}
        disabled={disabled}
      >
        <span className="grid-size-value">{gridText(grid)}</span>
        <span className="grid-size-unit">px</span>
        <ChevronDown size={11} className="grid-size-chev" />
      </button>
      {open && (
        <div className="dropdown grid-size-dropdown" role="dialog" aria-label="Grid size">
          <div className="grid-size-head">
            <span>Grid size</span>
            <span className="muted small">snap step</span>
          </div>
          <div className="grid-size-presets">
            {GRID_SIZES.map((size) => (
              <button key={size} className={`grid-size-preset${isOn(size) ? ' on' : ''}`} onClick={() => pick(size)} aria-pressed={isOn(size)} title={`${size} px grid`}>
                {size}
                <span>px</span>
              </button>
            ))}
          </div>
          <label className="grid-size-custom">
            <span>Custom</span>
            <NumberInput value={grid} min={0.01} max={100} suffix="px" onChange={setGridSize} />
          </label>
          <div className="grid-size-note">Grid lines, snapping and nudges all use this step.</div>
        </div>
      )}
    </span>
  );
}

/** One-click toggles for the grid (its style and size), snapping, the kinds of guide and part names / values, without going through menus. */
function SnapToggles() {
  const showGrid = useStore((s) => s.doc.settings.showGrid);
  const snapOn = useStore((s) => s.doc.settings.snap);
  const grid = useStore((s) => s.doc.settings.grid);
  const align = useStore((s) => s.prefs.alignGuides);
  const spacing = useStore((s) => s.prefs.spacingGuides);
  const labels = useStore((s) => s.prefs.labelGuides);
  // the document settings can't change in View mode either
  const viewOnly = useStore((s) => readOnly(s));
  const gridStyle = useStore((s) => s.doc.settings.gridStyle ?? 'dots');
  const refs = useStore((s) => !s.doc.settings.hideRefs);
  const values = useStore((s) => !s.doc.settings.hideValues);
  const wireNames = useStore((s) => !s.doc.settings.hideWireLabels);
  const docSetting = (id: string) => ['view.grid', 'view.snap', 'view.gridStyle', 'view.refs', 'view.values', 'view.wireLabels'].includes(id);
  const toggle = (id: string, on: boolean, label: string, icon: ReactNode, text?: string) => (
    <button
      className={`status-toggle${on ? ' on' : ''}`}
      onClick={() => COMMAND_MAP.get(id)!.run()}
      title={`${label}: ${on ? 'on' : 'off'}${keyOf(id) ? ` (${keyOf(id)})` : ''}`}
      aria-pressed={on}
      disabled={viewOnly && docSetting(id)}
    >
      {icon}
      {text && <span>{text}</span>}
    </button>
  );
  return (
    <span className="status-toggles">
      {toggle('view.grid', showGrid, 'Show grid', <Grid3x3 size={13} />)}
      <button
        className="status-toggle"
        onClick={() => COMMAND_MAP.get('view.gridStyle')!.run()}
        title={`Grid style: ${GRID_STYLE_NAMES[gridStyle]} (click for the next)`}
        disabled={viewOnly}
      >
        {GRID_STYLE_ICONS[gridStyle]}
      </button>
      <GridSizeMenu grid={grid} disabled={viewOnly} />
      {toggle('view.snap', snapOn, 'Snap to grid', <Magnet size={13} />)}
      <span className="status-sep" />
      {toggle('view.alignGuides', align, 'Alignment guides', <Crosshair size={13} />)}
      {toggle('view.spacingGuides', spacing, 'Equal-spacing guides', <Columns3 size={13} />)}
      {toggle('view.labelGuides', labels, 'Part names and values follow guides', <Type size={13} />)}
      <span className="status-sep" />
      {toggle('view.refs', refs, 'Show part names', null, 'R1')}
      {toggle('view.values', values, 'Show part values', null, '10k')}
      {toggle('view.wireLabels', wireNames, 'Show wire names', null, 'net')}
    </span>
  );
}

/** How long a dismissed toast takes to fade away (matches .toast.leaving). */
const TOAST_OUT_MS = 160;

export function Toasts() {
  const toasts = useStore((s) => s.toasts);
  // toasts that just left the store stay on screen a moment longer, fading out, in their place
  const [leaving, setLeaving] = useState<Toast[]>([]);
  const prev = useRef<Toast[]>(toasts);
  const timers = useRef(new Set<ReturnType<typeof setTimeout>>());
  useEffect(() => {
    const ids = new Set(toasts.map((t) => t.id));
    const texts = new Set(toasts.map((t) => t.text));
    // a message shown again replaces its old toast outright: no fading copy beside the new one
    const gone = prev.current.filter((t) => !ids.has(t.id) && !texts.has(t.text));
    prev.current = toasts;
    if (!gone.length) return;
    setLeaving((l) => [...l.filter((t) => !texts.has(t.text)), ...gone]);
    // not cleared by the next change: each batch finishes its own fade
    timers.current.add(
      setTimeout(() => {
        setLeaving((l) => l.filter((t) => !gone.includes(t)));
      }, TOAST_OUT_MS),
    );
  }, [toasts]);
  useEffect(() => () => timers.current.forEach(clearTimeout), []);
  const shown = [...toasts.map((t) => ({ t, out: false })), ...leaving.filter((t) => !toasts.some((x) => x.text === t.text)).map((t) => ({ t, out: true }))].sort((a, b) => a.t.id - b.t.id);
  return (
    <div className="toasts" role="status" aria-live="polite">
      {shown.map(({ t, out }) => (
        <div key={t.id} className={`toast ${t.kind}${out ? ' leaving' : ''}`} onClick={() => dismissToast(t.id)} style={{ '--toast-ms': `${t.ms ?? 2600}ms` } as CSSProperties} aria-hidden={out || undefined}>
          {t.kind === 'success' ? <CheckCircle2 size={15} /> : t.kind === 'error' ? <XCircle size={15} /> : <Info size={15} />}
          {t.text}
          <span className="toast-timer" />
        </div>
      ))}
    </div>
  );
}
