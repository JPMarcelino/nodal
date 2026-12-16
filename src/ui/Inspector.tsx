import { sheetNumber, viewDoc } from '../model/pages';
import { PinPanel, SymbolProps } from './SymbolEditor';
import { isPin } from '../model/symbolPage';
import { openSymbolEditor } from '../store/symbolSession';
import {
  AlignCenterHorizontal,
  ChevronsDownUp,
  ChevronsUpDown,
  AlignCenterVertical,
  AlignEndHorizontal,
  AlignEndVertical,
  AlignHorizontalDistributeCenter,
  AlignStartHorizontal,
  AlignStartVertical,
  AlignVerticalDistributeCenter,
  ArrowDownToLine,
  ArrowUpToLine,
  BringToFront,
  FlipHorizontal2,
  FlipVertical2,
  Group,
  Lock,
  Pencil,
  RotateCcw,
  RotateCw,
  SendToBack,
  Ungroup,
  ExternalLink,
  Plus,
  X,
  Scaling,
  StretchHorizontal,
  StretchVertical,
} from 'lucide-react';
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties } from 'react';
import { defaultHeadSize, frozenLabelOffsets, labelLook } from '../canvas/Scene';
import { SymbolPreview } from '../canvas/SymbolGraphic';
import { wireStyleFor } from '../model/wires';
import { computeNets, netOfWire } from '../model/netlist';
import { measureTextShape } from '../model/shapeText';
import { DNP, PART_FIELDS, customFieldKeys, hasPartFields, isDnp } from '../model/partFields';
import { getSymbol, stateSymbol } from '../model/registry';
import { gridScale } from '../model/symbols/scale';
import type { CircuitDoc, ConnectorRoute, ComponentItem, JunctionItem, LabelSide, LabelSpotName, LabelStyle, SymbolDef, DocSettings, HeadKind, SheetSettings, SheetSize, ShapeItem, WireItem, WireStyle } from '../model/types';
import { SHEET_SIZES, centredSheet, sheetOf, todayText } from '../model/sheet';
import { GRID_STYLES, GRID_STYLE_NAMES, SHAPE_DEFAULTS, SHAPE_TOOLS, docBounds, selectedGroup, type ShapeTool, type ShapeToolStyle, writePartLabel, labelsShown } from '../model/doc';
import { scaleItems, selectionPivot } from '../model/ops';
import { normDeg, ROT_KINDS, setShapeSize, shapeRot } from '../model/rotation';
import { detachConnector } from '../model/connectors';
import { isPathShape, isSmooth, pathNodes } from '../model/path';
import * as A from '../store/actions';
import { S, goToItems, mutate, readOnly, select, set, setPrefs, toast, useStore } from '../store/store';
import { ColorInput, Field, More, NumberInput, Section, Segmented, Slider, TextInput, Toggle, setFolds, shortcutHint } from './controls';
import { ExplainShapePanel, FramePanel } from './ExplainInspector';
import { DashSelect, Row, StyleSection, TextFormatRows, restyle, type TextFormat } from './StyleSection';
import { TEXT_KEYS, commonLook, mergeLabelStyle } from '../model/style';
import { PanelResizer, usePanelWidth } from './PanelResizer';
import { useSettledDoc } from './useSettledDoc';
import { keysFor, prettyKey } from '../store/commands';

const HEAD_TITLES: Record<HeadKind, string> = {
  none: 'None — plain end',
  open: 'Open — V arrowhead',
  filled: 'Solid — filled triangle',
  circle: 'Dot',
  bar: 'Bar — perpendicular tick',
};

/** Tiny preview of an arrowhead; `flip` points it left (for the start end). */
function HeadIcon({ kind, flip }: { kind: HeadKind; flip?: boolean }) {
  const head =
    kind === 'open' ? <path d="M15 2.5L20 6L15 9.5" fill="none" /> :
    kind === 'filled' ? <path d="M14.5 2.5L20.5 6L14.5 9.5Z" fill="currentColor" /> :
    kind === 'circle' ? <circle cx="18.5" cy="6" r="2.5" fill="currentColor" stroke="none" /> :
    kind === 'bar' ? <path d="M20 2v8" /> :
    null;
  return (
    <svg width={22} height={12} viewBox="0 0 22 12" stroke="currentColor" strokeWidth={1.6} strokeLinecap="round" strokeLinejoin="round" style={{ display: 'block', margin: '0 auto', transform: flip ? 'scaleX(-1)' : undefined }}>
      <path d={`M2 6H${kind === 'filled' ? 16 : kind === 'circle' ? 17 : 20}`} />
      {head}
    </svg>
  );
}

const headOptions = (flip: boolean) =>
  (Object.keys(HEAD_TITLES) as HeadKind[]).map((k) => ({ value: k, label: <HeadIcon kind={k} flip={flip} />, title: HEAD_TITLES[k] }));

function ArrangeBar({ count }: { count: number }) {
  if (readOnly()) return null;
  return (
    <div className="arrange-bar">
      <button title="Rotate counter-clockwise (Alt+R)" onClick={() => A.rotateSelection(-90)}>
        <RotateCcw size={15} />
      </button>
      <button title="Rotate clockwise (R)" onClick={() => A.rotateSelection(90)}>
        <RotateCw size={15} />
      </button>
      <button title="Flip horizontally (X)" onClick={() => A.flipSelection('x')}>
        <FlipHorizontal2 size={15} />
      </button>
      <button title="Flip vertically (Y)" onClick={() => A.flipSelection('y')}>
        <FlipVertical2 size={15} />
      </button>
      <span className="sep" />
      <button title={`Bring to front${shortcutHint('arrange.front')}`} onClick={() => A.reorder('front')}>
        <BringToFront size={15} />
      </button>
      <button title={`Bring forward${shortcutHint('arrange.forward')}`} onClick={() => A.reorder('forward')}>
        <ArrowUpToLine size={15} />
      </button>
      <button title={`Send backward${shortcutHint('arrange.backward')}`} onClick={() => A.reorder('backward')}>
        <ArrowDownToLine size={15} />
      </button>
      <button title={`Send to back${shortcutHint('arrange.back')}`} onClick={() => A.reorder('back')}>
        <SendToBack size={15} />
      </button>
      <span className="sep" />
      <button title={`Group${shortcutHint('arrange.group')}`} disabled={count < 2} onClick={A.groupSelection}>
        <Group size={15} />
      </button>
      <button title={`Ungroup${shortcutHint('arrange.ungroup')}`} onClick={A.ungroupSelection}>
        <Ungroup size={15} />
      </button>
      <button title={`Lock / unlock${shortcutHint('edit.lock')}`} onClick={A.toggleLock}>
        <Lock size={15} />
      </button>
    </div>
  );
}

function AlignBar() {
  if (readOnly()) return null;
  return (
    <div className="arrange-bar">
      <button title="Align left (Alt+←)" onClick={() => A.align('left')}>
        <AlignStartVertical size={15} />
      </button>
      <button title="Align centres horizontally (Alt+H)" onClick={() => A.align('hcenter')}>
        <AlignCenterVertical size={15} />
      </button>
      <button title="Align right (Alt+→)" onClick={() => A.align('right')}>
        <AlignEndVertical size={15} />
      </button>
      <button title="Align top (Alt+↑)" onClick={() => A.align('top')}>
        <AlignStartHorizontal size={15} />
      </button>
      <button title="Align centres vertically (Alt+V)" onClick={() => A.align('vcenter')}>
        <AlignCenterHorizontal size={15} />
      </button>
      <button title="Align bottom (Alt+↓)" onClick={() => A.align('bottom')}>
        <AlignEndHorizontal size={15} />
      </button>
      <span className="sep" />
      <button title="Distribute horizontally (Alt+Shift+H)" onClick={() => A.distribute('x')}>
        <AlignHorizontalDistributeCenter size={15} />
      </button>
      <button title="Distribute vertically (Alt+Shift+V)" onClick={() => A.distribute('y')}>
        <AlignVerticalDistributeCenter size={15} />
      </button>
      <span className="sep" />
      <button title="Make same width as the first selected" onClick={() => A.matchSize('width')}>
        <StretchHorizontal size={15} />
      </button>
      <button title="Make same height as the first selected" onClick={() => A.matchSize('height')}>
        <StretchVertical size={15} />
      </button>
      <button title="Make same size as the first selected" onClick={() => A.matchSize('both')}>
        <Scaling size={15} />
      </button>
    </div>
  );
}

/** `corners`: only the corner settings (colour, width and dash come from the Style section). */
function WireStyleEditor({ style, onChange, corners }: { style: WireStyle; onChange: (p: Partial<WireStyle>) => void; corners?: boolean }) {
  return (
    <>
      {!corners && (
        <>
          <Field label="Line colour">
            <ColorInput value={style.color} onChange={(color) => onChange({ color })} />
          </Field>
          <Field label="Line width">
            <NumberInput value={style.width} min={0.5} max={20} step={0.5} suffix="px" onChange={(width) => onChange({ width })} />
          </Field>
        </>
      )}
      <Field label="Corner radius" hint="0 for sharp corners">
        <NumberInput value={style.radius} min={0} max={60} suffix="px" onChange={(radius) => onChange({ radius })} />
      </Field>
      {!corners && (
        <Field label="Line style">
          <DashSelect value={style.dash} onChange={(dash) => onChange({ dash })} />
        </Field>
      )}
    </>
  );
}

/** Drawing frame: sheet size, orientation and title block fields. */
function SheetSection() {
  const doc = useStore((s) => s.doc);
  const pageSheet = useStore((s) => sheetNumber(viewDoc(s.doc, s.page)));
  const on = doc.settings.titleBlock;
  const sheet = sheetOf(doc);
  const setSheet = (patch: Partial<SheetSettings>) => mutate((d) => void (d.settings.sheet = { ...sheetOf(d as CircuitDoc), ...patch }));
  const centre = (d: CircuitDoc) => {
    d.settings.sheet = { ...sheetOf(d), ...centredSheet(d.settings, docBounds(d)) };
  };
  return (
    <Section
      title="Drawing frame"
      defaultOpen={false}
      summary={on ? `${sheet.size} · ${sheet.orientation}` : 'off'}
      menu={[
        on && {
          label: 'Centre the sheet on the circuit',
          onClick: () => {
            mutate((d) => centre(d as CircuitDoc));
            setTimeout(() => A.fitView(), 0);
          },
        },
      ]}
    >
      <Field label="Frame & title block" hint="Sheet border with zone markers and a title block, used for printing and export">
        <Toggle
          checked={on}
          onChange={(v) => {
            mutate((d) => {
              d.settings.titleBlock = v;
              // first time on: put the sheet around the circuit
              if (v && !d.settings.sheet) centre(d as CircuitDoc);
            });
            if (v) setTimeout(() => A.fitView(), 0);
          }}
        />
      </Field>
      {on && (
        <>
          <Field label="Size">
            <select className="input" value={sheet.size} onChange={(e) => setSheet({ size: e.target.value as SheetSize })}>
              {Object.entries(SHEET_SIZES).map(([k, v]) => (
                <option key={k} value={k}>
                  {v.label} · {v.w} × {v.h} mm
                </option>
              ))}
            </select>
          </Field>
          <Field label="Orientation">
            <Segmented
              value={sheet.orientation}
              options={[
                { value: 'landscape', label: 'Landscape' },
                { value: 'portrait', label: 'Portrait' },
              ]}
              onChange={(orientation) => setSheet({ orientation })}
            />
          </Field>
          <Field label="Company">
            <TextInput value={sheet.company} placeholder="Company or project" onChange={(company) => setSheet({ company })} />
          </Field>
          <Field label="Description">
            <TextInput value={sheet.description} placeholder="Shown in the title block" onChange={(description) => setSheet({ description })} />
          </Field>
          <Field label="Date">
            <TextInput value={sheet.date} placeholder={`Today (${todayText()})`} onChange={(date) => setSheet({ date })} />
          </Field>
          <Field label="Sheet">
            {/* with several pages, each page is a sheet and numbers itself */}
            {pageSheet ? (
              <span className="section-note">{pageSheet} · from the page</span>
            ) : (
              <TextInput value={sheet.sheetNo} placeholder="1 / 1" onChange={(sheetNo) => setSheet({ sheetNo })} />
            )}
          </Field>
          <Field label="Position">
            <span className="row-gap">
              <NumberInput value={sheet.x} step={10} suffix="x" onChange={(x) => setSheet({ x })} />
              <NumberInput value={sheet.y} step={10} suffix="y" onChange={(y) => setSheet({ y })} />
            </span>
          </Field>
        </>
      )}
    </Section>
  );
}

function DocumentPanel() {
  const settings = useStore((s) => s.doc.settings);
  // counts describe the page on screen, like the canvas
  const items = useStore((s) => viewDoc(s.doc, s.page).items);
  const name = useStore((s) => s.doc.name);
  const upd = (fn: (s: DocSettings) => void) => mutate((d) => fn(d.settings));
  const brush = useStore((s) => s.wireBrush);
  const counts = useMemo(() => {
    const c = { component: 0, wire: 0, shape: 0, junction: 0 };
    for (const i of Object.values(items)) c[i.type]++;
    return c;
  }, [items]);
  return (
    <>
      <Section title="Circuit">
        <Field label="Name">
          <TextInput value={name} onChange={(v) => mutate((d) => void (d.name = v.trim() || 'Untitled circuit'))} />
        </Field>
        <Field label="Author">
          <TextInput value={settings.author} onChange={(v) => upd((s) => (s.author = v))} placeholder="Your name" />
        </Field>
        <Field label="Revision">
          <TextInput value={settings.revision} onChange={(v) => upd((s) => (s.revision = v))} />
        </Field>
        <div className="stats">
          <span>
            <b>{counts.component}</b> parts
          </span>
          <span>
            <b>{counts.wire}</b> wires
          </span>
          <span>
            <b>{counts.junction}</b> junctions
          </span>
          <span>
            <b>{counts.shape}</b> shapes
          </span>
        </div>
      </Section>
      <Section
        title="Default wire style"
        defaultOpen={false}
        menu={[
          {
            label: 'Reset all wires to this style',
            hint: 'Drop the own style of every wire, on every page',
            onClick: () => {
              mutate((d) => Object.values(d.items).forEach((i) => i.type === 'wire' && !i.locked && delete (i as WireItem).style), undefined, { allPages: true });
              toast('Wires now use the default style');
            },
          },
        ]}
        summary={`${settings.wire.width}px · ${settings.hops === 'arc' ? 'hops' : settings.hops === 'gap' ? 'gaps' : 'no crossings'}`}>
        {brush && (
          <div className="btn-row">
            <span className="small">New wires use a picked style</span>
            <button className="secondary-btn" onClick={() => set({ wireBrush: null })}>
              Stop
            </button>
          </div>
        )}
        <WireStyleEditor style={settings.wire} onChange={(p) => upd((s) => Object.assign(s.wire, p))} />
        <Field label="Crossing style">
          <Segmented
            value={settings.hops}
            options={[
              { value: 'arc', label: 'Hop', title: 'Draw a small arc where wires cross' },
              { value: 'gap', label: 'Gap', title: 'Break the wire where it crosses' },
              { value: 'none', label: 'None', title: 'Wires cross with no marking' },
            ]}
            onChange={(hops) => upd((s) => (s.hops = hops))}
          />
        </Field>
        {settings.hops !== 'none' && (
          <Field label="Hop size">
            <NumberInput value={settings.hopSize} min={2} max={20} suffix="px" onChange={(v) => upd((s) => (s.hopSize = v))} />
          </Field>
        )}
        <Field label="Junction dot size">
          <NumberInput value={settings.junctionSize} min={1} max={12} step={0.5} suffix="px" onChange={(v) => upd((s) => (s.junctionSize = v))} />
        </Field>
      </Section>
      <Section
        title="Show"
        defaultOpen={false}
        summary={[!settings.hideRefs && 'names', !settings.hideValues && 'values', !settings.hideWireLabels && 'wire names'].filter(Boolean).join(' · ') || 'labels hidden'}
      >
        <Field label="Part names">
          <Toggle checked={!settings.hideRefs} onChange={(v) => upd((s) => (s.hideRefs = !v))} />
        </Field>
        <Field label="Part values">
          <Toggle checked={!settings.hideValues} onChange={(v) => upd((s) => (s.hideValues = !v))} />
        </Field>
        <Field label="Wire names">
          <Toggle checked={!settings.hideWireLabels} onChange={(v) => upd((s) => (s.hideWireLabels = !v))} />
        </Field>
      </Section>
      <SheetSection />
      <Section title="Grid & canvas" id="canvas" defaultOpen={false} summary={`${+settings.grid.toFixed(4)}px grid${settings.snap ? ' · snap' : ''}`}>
        <Field label="Grid size" hint="Spacing of the grid and of one snap step (0.01–100 px)">
          <NumberInput value={settings.grid} min={0.01} max={100} suffix="px" onChange={(v) => upd((s) => (s.grid = v))} />
        </Field>
        <Field label="Show grid">
          <Toggle checked={settings.showGrid} onChange={(v) => upd((s) => (s.showGrid = v))} />
        </Field>
        <Field label="Grid style">
          <Segmented
            className="even"
            value={settings.gridStyle ?? 'dots'}
            options={GRID_STYLES.map((v) => ({ value: v, label: v === 'major' ? 'Major' : GRID_STYLE_NAMES[v], title: GRID_STYLE_NAMES[v] }))}
            onChange={(v) => upd((s) => (s.gridStyle = v))}
          />
        </Field>
        <Field label="Snap to grid">
          <Toggle checked={settings.snap} onChange={(v) => upd((s) => (s.snap = v))} />
        </Field>
        <More id="canvas-colours" label="Colours">
        <Field label="Symbol colour">
          <ColorInput value={settings.componentColor} allowNone onChange={(v) => upd((s) => (s.componentColor = v))} />
        </Field>
        <Field label="Label colour">
          <ColorInput value={settings.labelColor} allowNone onChange={(v) => upd((s) => (s.labelColor = v))} />
        </Field>
        <Field label="Background">
          <ColorInput value={settings.background} allowNone onChange={(v) => upd((s) => (s.background = v))} />
        </Field>
        </More>
        <div className="section-note">Saved with this drawing.</div>
      </Section>
      <DidYouKnow />
    </>
  );
}

/** Tips for the idle inspector: [text before the key, command id, text after]. A tip whose command has no key is skipped. */
const TIPS: [string, string, string][] = [
  ['Drag from any pin to draw a wire, or press ', 'tool.wire', ' and click to add bends.'],
  ['', 'edit.quickAddRight', ' (or any arrow) adds a wired copy of the selected part — press it again to build a chain.'],
  ['', 'tool.placeLast', ' places the last part you used again.'],
  ['', 'edit.duplicateIncrement', ' duplicates labels with the next number: D0 → D1.'],
  ['Select a wire and press ', 'wire.highlightNet', ' to light up everything on its net.'],
  ['', 'tool.junction', ' puts a no-connect flag on a pin you leave open on purpose.'],
  ['', 'view.check', ' checks for unconnected pins, shorted rails and duplicate names.'],
  ['', 'wire.reroute', ' tidies the route of the selected wires.'],
  ['', 'help.palette', ' runs any command or places any part by name.'],
  ['Hold ', 'Space', ' and drag to pan from any tool.'],
  ['Alt-drag a wire to branch a new wire off it', '', '.'],
  ['Write $…$ in any text, title or value for maths, e.g. $f_c = \\frac{1}{2\\pi RC}$', '', '.'],
  ['Drop a .nodal file onto the canvas to add it to this circuit as a group', '', '.'],
  ['Right-click anything for what you can do with it', '', '.'],
  ['Double-click empty canvas to search for a part and put it right there', '', '.'],
];

/** One tip, picked afresh each time nothing is selected; keys follow the user's bindings. */
function DidYouKnow() {
  useStore((s) => s.prefs.keymap);
  const tips = TIPS.filter(([, id]) => !id || id === 'Space' || keysFor(id)[0]);
  const [i, setI] = useState(() => Math.floor(Math.random() * tips.length));
  const [before, id, after] = tips[i % tips.length];
  const key = id === 'Space' ? 'Space' : id ? prettyKey(keysFor(id)[0]) : '';
  return (
    <div className="inspector-tip">
      <div className="tip-head">
        <span>Did you know?</span>
        <button className="tip-next" onClick={() => setI((n) => n + 1)} title="Another tip">
          Next tip
        </button>
      </div>
      <div>
        {before}
        {key && <kbd>{key}</kbd>}
        {after}
      </div>
      <div className="tip-foot">
        <kbd>?</kbd> all shortcuts · <kbd>{prettyKey(keysFor('help.palette')[0] ?? 'Mod+K')}</kbd> command palette
      </div>
    </div>
  );
}

/** Footprint, sourcing, DNP and the user's own fields of a part. */
/** "+ Add detail": a short menu of the standard fields not shown yet, and a custom one. */
function AddDetail({ options, onCustom }: { options: { label: string; onClick: () => void }[]; onCustom: () => void }) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    if (!open) return;
    const away = (e: PointerEvent) => !ref.current?.contains(e.target as Node) && setOpen(false);
    window.addEventListener('pointerdown', away, true);
    return () => window.removeEventListener('pointerdown', away, true);
  }, [open]);
  return (
    <span className="add-detail" ref={ref}>
      <button className="link-btn add-field" aria-expanded={open} onClick={() => setOpen((o) => !o)}>
        <Plus size={12} /> Add detail
      </button>
      {open && (
        <span className="add-detail-chips">
          {options.map((o) => (
            <button
              key={o.label}
              type="button"
              className="chip"
              onClick={() => {
                o.onClick();
                setOpen(false);
              }}
            >
              {o.label}
            </button>
          ))}
          <button
            type="button"
            className="chip custom"
            onClick={() => {
              onCustom();
              setOpen(false);
            }}
          >
            Custom…
          </button>
        </span>
      )}
    </span>
  );
}

function PartDetails({ c }: { c: ComponentItem }) {
  const doc = useStore((s) => s.doc);
  const def = getSymbol(doc, c.symbol);
  const upd = (fn: (c: ComponentItem) => void) => A.updateItems([c.id], (it) => fn(it as ComponentItem));
  const [adding, setAdding] = useState(false);
  // standard fields show once they have a value, or once picked from "Add detail" (kept for this part while it stays selected)
  const [picked, setPicked] = useState<string[]>([]);
  useEffect(() => setPicked([]), [c.id]);
  const custom = customFieldKeys(c, def);
  const setProp = (k: string, v: string) =>
    upd((x) => {
      if (v.trim()) x.props[k] = v.trim();
      else delete x.props[k];
    });
  const addField = (name: string) => {
    const k = name.trim();
    setAdding(false);
    if (!k) return;
    if (k in c.props || PART_FIELDS.some((f) => f.label.toLowerCase() === k.toLowerCase())) return toast(`“${k}” is already a field of this part`);
    upd((x) => (x.props[k] = ''));
  };
  const datasheet = c.props.datasheet?.trim();
  const shownStd = PART_FIELDS.filter((f) => c.props[f.key]?.trim() || picked.includes(f.key));
  const missing = PART_FIELDS.filter((f) => !shownStd.includes(f));
  const filled = PART_FIELDS.filter((f) => c.props[f.key]?.trim()).length + custom.filter((k) => c.props[k]?.trim()).length;
  return (
    <Section title="Part details" defaultOpen={false} summary={[filled ? `${filled} filled` : 'empty', isDnp(c) && 'DNP'].filter(Boolean).join(' · ')}>
      {shownStd.map((f) => (
        <Field key={f.key} label={f.label}>
          <TextInput value={c.props[f.key] ?? ''} placeholder={f.placeholder} onChange={(v) => setProp(f.key, v)} />
          {f.key === 'datasheet' && datasheet && /^(https?:\/\/|www\.)/i.test(datasheet) && (
            <a className="icon-btn field-link" href={/^www\./i.test(datasheet) ? `https://${datasheet}` : datasheet} target="_blank" rel="noreferrer" title="Open datasheet">
              <ExternalLink size={14} />
            </a>
          )}
        </Field>
      ))}
      {custom.map((k) => (
        <Field key={k} label={k}>
          <TextInput value={c.props[k] ?? ''} onChange={(v) => upd((x) => (x.props[k] = v))} />
          <button className="icon-btn field-link" title={`Remove the “${k}” field`} onClick={() => upd((x) => delete x.props[k])}>
            <X size={14} />
          </button>
        </Field>
      ))}
      {adding ? (
        <Field label="New field">
          <input
            className="input"
            autoFocus
            placeholder="Name, e.g. Tolerance"
            onBlur={(e) => addField(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') addField((e.target as HTMLInputElement).value);
              if (e.key === 'Escape') setAdding(false);
            }}
          />
        </Field>
      ) : (
        <AddDetail
          options={missing.map((f) => ({ label: f.label, onClick: () => setPicked((p) => [...p, f.key]) }))}
          onCustom={() => setAdding(true)}
        />
      )}
      <Field label="Do not populate" hint="Keep the part in the drawing but leave it off the board and out of the BOM quantities">
        <Toggle checked={isDnp(c)} onChange={(v) => upd((x) => (v ? (x.props[DNP] = '1') : delete x.props[DNP]))} />
      </Field>
    </Section>
  );
}

const SPOTS: { value: LabelSpotName | ''; label: string }[] = [
  { value: '', label: 'Automatic' },
  { value: 'split', label: 'Name above, value below' },
  { value: 'above', label: 'Both above' },
  { value: 'below', label: 'Both below' },
  { value: 'right', label: 'Both right' },
  { value: 'left', label: 'Both left' },
  { value: 'topRight', label: 'Top right corner' },
  { value: 'topLeft', label: 'Top left corner' },
  { value: 'bottomRight', label: 'Bottom right corner' },
  { value: 'bottomLeft', label: 'Bottom left corner' },
];

/** Text formatting from the shared rows as label style changes ('' and false clear a key). */
function labelStylePatch(p: Partial<TextFormat>): Partial<LabelStyle> {
  const out: Partial<LabelStyle> = {};
  if ('font' in p) out.font = p.font || undefined;
  if ('size' in p) out.size = p.size;
  if ('bold' in p) out.bold = p.bold;
  if ('italic' in p) out.italic = p.italic || undefined;
  if ('underline' in p) out.underline = p.underline || undefined;
  if ('allCaps' in p) out.allCaps = p.allCaps || undefined;
  if ('text' in p) out.color = p.text || undefined;
  if ('align' in p) out.align = p.align || undefined;
  return out;
}

const HIDDEN_HINT = 'Hidden for the whole drawing — turn on in View';

/** Placement and per-label text styling of a part's reference and value. */
function LabelSection({ c, def }: { c: ComponentItem; def: SymbolDef }) {
  const [tab, setTab] = useState<'ref' | 'value'>('ref');
  const which = def.valueIsLabel ? 'value' : tab;
  const key = which === 'ref' ? 'refStyle' : 'valueStyle';
  const st: LabelStyle = c[key] ?? {};
  const look = labelLook(c, which, def);
  const upd = (fn: (c: ComponentItem) => void) => A.updateItems([c.id], (it) => fn(it as ComponentItem));
  const docSettings = useStore((s) => s.doc.settings);
  const refOff = !!docSettings.hideRefs;
  const valueOff = !!docSettings.hideValues && !def.valueIsLabel;
  const setStyle = (patch: Partial<LabelStyle>) =>
    upd((x) => {
      const next = mergeLabelStyle(x[key], patch);
      if (next) x[key] = next;
      else delete x[key];
    });
  const moved = c.labelDx != null || c.labelDy != null || c.valueDx != null || c.valueDy != null;
  const off = which === 'ref' ? { x: c.labelDx ?? 0, y: c.labelDy ?? 0 } : { x: c.valueDx ?? c.labelDx ?? 0, y: c.valueDy ?? c.labelDy ?? 0 };
  const setOffset = (axis: 'x' | 'y', v: number) =>
    upd((x) => {
      // pin both labels where they are drawn now, then move just this one
      Object.assign(x, frozenLabelOffsets(x, def));
      if (which === 'ref') x[axis === 'x' ? 'labelDx' : 'labelDy'] = v;
      else x[axis === 'x' ? 'valueDx' : 'valueDy'] = v;
    });
  const rot = st.rotate ?? 0;
  const advanced = [st.opacity, st.rotate, st.backdrop, st.prefix, st.suffix, off.x || undefined, off.y || undefined].filter((v) => v !== undefined).length;
  const spotName = SPOTS.find((o) => o.value === (c.labelSpot ?? ''))!.label;
  const shown = labelsShown(docSettings, c, def);
  const shownNames = def.valueIsLabel ? (shown.value ? 'shown' : 'hidden') : [shown.ref && 'name', shown.value && 'value'].filter(Boolean).join(' + ') || 'hidden';
  return (
    <Section
      title="Labels"
      summary={def.valueIsLabel ? shownNames : `${shownNames} · ${spotName.toLowerCase()}`}
      menu={[
        {
          label: 'Reset both labels',
          hint: 'Put both labels back in their default spots with the default look',
          disabled: !(c.refStyle || c.valueStyle || moved || c.labelSpot),
          onClick: () =>
            upd((x) => {
              for (const k of ['refStyle', 'valueStyle', 'labelSpot', 'labelDx', 'labelDy', 'valueDx', 'valueDy'] as const) delete x[k];
            }),
        },
      ]}
    >
      {def.valueIsLabel ? (
        <Field label="Show name" hint="Hide the name on the canvas; the label still joins the net">
          <Toggle checked={c.showValue} onChange={(v) => upd((x) => (x.showValue = v))} />
        </Field>
      ) : (
        <>
          <Field label="Show" hint={refOff || valueOff ? HIDDEN_HINT : undefined}>
            <span className="row-gap wrap">
              <Toggle checked={shown.ref} disabled={refOff || !!c.autoRef || !c.ref} onChange={(v) => upd((x) => (x.showRef = v))} label="Name" />
              <Toggle checked={shown.value} disabled={valueOff || !c.value} onChange={(v) => upd((x) => (x.showValue = v))} label="Value" />
            </span>
            {(refOff || valueOff) && <span className="muted small">{HIDDEN_HINT}</span>}
          </Field>
          <Field label="Placement" hint="Where the name and value sit around the part; dragging a label fine-tunes it">
            <select
              className="input"
              value={c.labelSpot ?? ''}
              onChange={(e) =>
                upd((x) => {
                  const v = e.target.value as LabelSpotName | '';
                  if (v) x.labelSpot = v;
                  else delete x.labelSpot;
                  delete x.labelDx;
                  delete x.labelDy;
                  delete x.valueDx;
                  delete x.valueDy;
                })
              }
            >
              {SPOTS.map((o) => (
                <option key={o.value} value={o.value}>
                  {o.label}
                </option>
              ))}
            </select>
          </Field>
          <div className="label-tabs" role="tablist" aria-label="Label to style">
            {(['ref', 'value'] as const).map((w) => (
              <button key={w} type="button" role="tab" aria-selected={tab === w} className={tab === w ? 'active' : ''} onClick={() => setTab(w)}>
                <span className="label-tab-name">{w === 'ref' ? 'Name' : 'Value'}</span>
                <span className="label-tab-text">{(w === 'ref' ? (c.autoRef ? '' : c.ref) : c.value) || '—'}</span>
              </button>
            ))}
          </div>
        </>
      )}
      <TextFormatRows
        value={{ font: st.font ?? '', size: look.size, bold: look.weight >= 600, italic: !!st.italic, underline: !!st.underline, allCaps: !!st.allCaps, text: st.color ?? '', align: st.align ?? '' }}
        onChange={(p) => setStyle(labelStylePatch(p))}
      />
      <More id="labels" count={advanced}>
        <Field label="Rotation">
          <span className="stack">
            <Segmented value={rot} options={[0, 90, -90].map((r) => ({ value: r, label: `${r}°` }))} onChange={(r) => setStyle({ rotate: r || undefined })} />
            <NumberInput value={rot} min={-360} max={360} step={15} suffix="°" onChange={(r) => setStyle({ rotate: r || undefined })} />
          </span>
        </Field>
        <Field label="Opacity">
          <span className="row-gap">
            <Slider value={st.opacity ?? 1} min={0.1} max={1} onChange={(v) => setStyle({ opacity: v >= 1 ? undefined : v })} />
            <span className="mono small">{Math.round((st.opacity ?? 1) * 100)}%</span>
          </span>
        </Field>
        <Field label="Backdrop" hint="Paint the canvas colour behind the text so it stays legible over wires">
          <Toggle checked={!!st.backdrop} onChange={(v) => setStyle({ backdrop: v || undefined })} />
        </Field>
        <Field label="Before / after" hint="Extra text drawn around the label only, e.g. “R = ” or “ ±5%”">
          <span className="row-gap">
            <TextInput value={st.prefix ?? ''} placeholder="prefix" onChange={(prefix) => setStyle({ prefix })} />
            <TextInput value={st.suffix ?? ''} placeholder="suffix" onChange={(suffix) => setStyle({ suffix })} />
          </span>
        </Field>
        <Field label="Nudge" hint="Shift of this label from its spot; arrow keys step, Shift steps ×10. Or drag the label on the canvas">
          <span className="row-gap">
            <NumberInput value={off.x} step={1} suffix="x" onChange={(v) => setOffset('x', v)} />
            <NumberInput value={off.y} step={1} suffix="y" onChange={(v) => setOffset('y', v)} />
          </span>
        </Field>
      </More>
      <div className="section-note">Double-click a label on the canvas to edit its text; drag it to move it.</div>
    </Section>
  );
}

function ComponentPanel({ c }: { c: ComponentItem }) {
  const doc = useStore((s) => s.doc);
  const def = getSymbol(doc, c.symbol);
  const upd = (fn: (c: ComponentItem) => void) => A.updateItems([c.id], (it) => fn(it as ComponentItem));
  // net names update once a drag settles, not on every pointer move
  const settled = useSettledDoc();
  const nets = useMemo(() => computeNets(settled), [settled]);
  return (
    <>
      <div className="comp-header">
        <div className="comp-preview">
          <SymbolPreview def={stateSymbol(def, c)} size={64} ports />
        </div>
        <div>
          <div className="comp-title">{def.valueIsLabel ? c.value : c.autoRef ? def.name : c.ref}</div>
          {(!c.autoRef || def.valueIsLabel) && <div className="comp-sub">{def.name}</div>}
          <button className="link-btn" onClick={() => openSymbolEditor({ editing: def.id })}>
            <Pencil size={11} /> {def.custom ? 'Edit symbol' : 'Customise symbol'}
          </button>
        </div>
      </div>
      <ArrangeBar count={1} />
      <Section title="Properties" defaultOpen summary={[!def.valueIsLabel && !c.autoRef && c.ref, c.value].filter(Boolean).join(' · ')}>
        {!def.valueIsLabel && (
          <Field label="Name">
            <TextInput value={c.autoRef ? '' : c.ref} onChange={(v) => upd((x) => writePartLabel(x, 'ref', v))} />
          </Field>
        )}
        <Field label={def.valueIsLabel ? 'Net name' : 'Value'} hint="Supports maths, e.g. $R_{load}$ or $\SI{10}{\kilo\ohm}$">
          <TextInput value={c.value} math focusKey="value" onChange={(v) => upd((x) => writePartLabel(x, 'value', v))} />
        </Field>
        {(def.fields ?? []).map((f) => (
          <Field key={f.key} label={f.label}>
            <TextInput value={c.props[f.key] ?? ''} placeholder={f.default} onChange={(v) => upd((x) => (x.props[f.key] = v))} />
          </Field>
        ))}
        {def.closedPrims && (
          <Field label="Closed" hint="Draw the switch closed instead of open">
            <Toggle checked={!!c.closed} onChange={(v) => upd((x) => (v ? (x.closed = true) : delete x.closed))} />
          </Field>
        )}
      </Section>
      <StyleSection ids={[c.id]} noText />
      <LabelSection c={c} def={def} />
      <Section title="Transform" summary={`${c.rot}°${c.flipX ? ' · flipped' : ''}${c.scale && c.scale !== 1 ? ` · ×${c.scale}` : ''}`}>
        <Field label="Rotation">
          <Segmented
            value={c.rot}
            options={[0, 90, 180, 270].map((r) => ({ value: r as ComponentItem['rot'], label: `${r}°` }))}
            onChange={(rot) => upd((x) => (x.rot = rot))}
          />
        </Field>
        <Field label="Flipped">
          <Toggle checked={!!c.flipX} onChange={(v) => upd((x) => (x.flipX = v))} />
        </Field>
        <SizeField ids={[c.id]} />
        <Field label="Position">
          <span className="row-gap">
            <NumberInput value={c.x} step={doc.settings.grid} suffix="x" onChange={(v) => upd((x) => (x.x = v))} />
            <NumberInput value={c.y} step={doc.settings.grid} suffix="y" onChange={(v) => upd((x) => (x.y = v))} />
          </span>
        </Field>
      </Section>
      {def.ports.length > 0 && (
        <Section
          title={`Pins (${def.ports.length})`}
          defaultOpen={false}
          summary={`${def.ports.filter((p) => nets.some((n) => (n.pins.length > 1 || n.wires.length > 0) && n.pins.some((pin) => pin.comp === c.id && pin.port === p.id))).length} connected`}
        >
          <div className="pin-list">
            {def.ports.map((p) => {
              const net = nets.find((n) => n.pins.some((pin) => pin.comp === c.id && pin.port === p.id));
              const connected = net && (net.pins.length > 1 || net.wires.length > 0);
              return (
                <div key={p.id} className="pin-row">
                  <span className={connected ? 'pin-dot on' : 'pin-dot'} />
                  <span className="pin-name">{p.name}</span>
                  <span className="pin-net">{connected ? net!.name : 'unconnected'}</span>
                </div>
              );
            })}
          </div>
        </Section>
      )}
      {hasPartFields(def) && <PartDetails c={c} />}
    </>
  );
}

function WirePanel({ wires }: { wires: WireItem[] }) {
  const doc = useStore((s) => s.doc);
  const brush = useStore((s) => s.wireBrush);
  const wireLabelsOff = useStore((s) => !!s.doc.settings.hideWireLabels);
  const first = wires[0];
  const style = wireStyleFor(doc.settings, first);
  const ids = wires.map((w) => w.id);
  const upd = (p: Partial<WireStyle>) =>
    A.updateItems(ids, (it) => {
      if (it.type === 'wire') it.style = { ...it.style, ...p };
    });
  const settled = useSettledDoc();
  const net = useMemo(() => netOfWire(computeNets(settled), first.id), [settled, first.id]);
  const updLabel = (fn: (w: WireItem) => void) =>
    A.updateItems([first.id], (it) => {
      if (it.type === 'wire') fn(it);
    });
  return (
    <>
      <div className="panel-title">
        {wires.length > 1 ? `${wires.length} wires` : 'Wire'}
        {net && <span className="net-chip">net {net.name}</span>}
      </div>
      <Section
        title="Style"
        id="Wire style"
        defaultOpen
        summary={`${+style.width.toFixed(2)}px${style.dash !== 'solid' ? ` · ${style.dash}` : ''}${first.style ? ' · own style' : ''}`}
        menu={[
          {
            label: 'Use the default style',
            hint: "Drop this wire's own style and follow the circuit's default",
            disabled: !wires.some((w) => w.style),
            onClick: () =>
              A.updateItems(ids, (it) => {
                if (it.type === 'wire') delete it.style;
              }),
          },
          {
            label: brush ? 'Stop using for new wires' : 'Use for new wires',
            hint: 'New wires will be drawn with this style',
            onClick: () => {
              set({ wireBrush: brush ? null : { ...first.style } });
              toast(brush ? 'New wires use the default style' : 'New wires will use this style');
            },
          },
          {
            label: 'Apply to the whole net',
            divider: true,
            disabled: !net,
            onClick: () => {
              if (!net) return;
              const targets = net.wires.filter((id) => !doc.items[id]?.locked);
              A.updateItems(
                targets,
                (it) => {
                  if (it.type !== 'wire') return;
                  // a net whose first wire follows the default style makes every wire follow it
                  if (first.style && Object.keys(first.style).length) it.style = { ...first.style };
                  else delete it.style;
                },
                { allPages: true },
              );
              toast(`Applied to ${targets.length} of ${net.wires.length} wires of net ${net.name}`);
            },
          },
        ]}
      >
        <WireStyleEditor style={style} onChange={upd} />
        <Field label="At crossings" hint="Which wire hops over at crossings. For a single crossing, rest the pointer on it to choose, or to solder it">
          <Segmented
            value={!first.hopLayer ? 0 : first.hopLayer > 0 ? 1 : -1}
            options={[
              { value: 1, label: 'Over', title: 'Hop over every other wire' },
              { value: 0, label: 'Auto', title: 'Horizontal segments hop over vertical ones' },
              { value: -1, label: 'Under', title: 'Let every other wire hop over' },
            ]}
            onChange={(v) =>
              mutate((d) => {
                const layers = Object.values(d.items).flatMap((it) => (it.type === 'wire' && !ids.includes(it.id) && it.hopLayer ? [it.hopLayer] : []));
                const layer = v > 0 ? Math.max(0, ...layers) + 1 : v < 0 ? Math.min(0, ...layers) - 1 : 0;
                for (const id of ids) {
                  const w = d.items[id] as WireItem | undefined;
                  if (w?.type !== 'wire' || w.locked) continue;
                  if (layer) w.hopLayer = layer;
                  else delete w.hopLayer;
                }
              })
            }
          />
        </Field>
      </Section>
      {wires.length === 1 && (
        <Section title="Label">
          <Field label="Text" hint="Supports maths, e.g. $V_{CC}$">
            <TextInput value={first.label ?? ''} math focusKey="value" placeholder="e.g. SDA, 5V, CLK" onChange={(v) => updLabel((w) => (w.label = v.trim() || undefined))} />
          </Field>
          {first.label && (
            <>
              <Field label="Show on canvas" hint={wireLabelsOff ? HIDDEN_HINT : 'A hidden label still names the net in Find and in the lists'}>
                <Toggle checked={!first.labelHidden} disabled={wireLabelsOff} onChange={(v) => updLabel((x) => (v ? delete x.labelHidden : (x.labelHidden = true)))} />
                {wireLabelsOff && <span className="muted small">{HIDDEN_HINT}</span>}
              </Field>
              {!first.labelHidden && (
                <>
                  <LabelTextRows ids={[first.id]} />
                  <Field label="Side">
                    <Segmented
                      value={first.labelSide ?? 'auto'}
                      options={[
                        { value: 'auto', label: 'Auto', title: 'Above horizontal runs, right of vertical ones' },
                        { value: 'above', label: '↑', title: 'Above' },
                        { value: 'below', label: '↓', title: 'Below' },
                        { value: 'left', label: '←', title: 'Left' },
                        { value: 'right', label: '→', title: 'Right' },
                      ]}
                      onChange={(v) => updLabel((x) => (v === 'auto' ? delete x.labelSide : (x.labelSide = v as LabelSide)))}
                    />
                  </Field>
                  <Field label="Along wire" hint="Or drag the label on the canvas — onto any wire of the net, on either side">
                    <span className="row-gap">
                      <Slider value={first.labelAt ?? 0.5} min={0} max={1} step={0.01} onChange={(v) => updLabel((x) => (x.labelAt = v))} />
                      {first.labelAt !== undefined && (
                        <button className="link-btn" title="Back to the middle of the longest segment" onClick={() => updLabel((x) => delete x.labelAt)}>
                          Reset
                        </button>
                      )}
                    </span>
                  </Field>
                </>
              )}
            </>
          )}
        </Section>
      )}
      {wires.length > 1 && wires.some((w) => w.label) && (
        <Section title="Labels" id="Wire labels">
          <LabelTextRows ids={wires.filter((w) => w.label).map((w) => w.id)} />
        </Section>
      )}
      {net && (
        <Section title="Net">
          <div className="pin-list">
            {net.pins.map((p) => (
              <div key={`${p.comp}:${p.port}`} className="pin-row">
                <span className="pin-dot on" />
                <span className="pin-name">{p.ref}</span>
                <span className="pin-net">pin {p.portName}</span>
              </div>
            ))}
            {!net.pins.length && <div className="empty-note small">No component pins on this net yet.</div>}
          </div>
          <div className="btn-row">
            <button className="secondary-btn" data-ro-ok onClick={() => select(goToItems(net.wires))}>
              Select net
            </button>
            <button className="secondary-btn" data-ro-ok onClick={() => set({ highlight: S().highlight ? null : new Set(net.wires) })}>
              Highlight (N)
            </button>
          </div>
        </Section>
      )}
    </>
  );
}

const SHAPE_NAMES: Record<ShapeItem['kind'], string> = { rect: 'Rectangle', zone: 'Filled zone', ellipse: 'Ellipse', polygon: 'Polygon', line: 'Line', arrow: 'Arrow', text: 'Text', image: 'Image', ink: 'Ink', callout: 'Callout', frame: 'Frame' };

/** Solder dots: the colour and size of the joint at a junction. */
function JunctionPanel({ junctions }: { junctions: JunctionItem[] }) {
  const doc = useStore((s) => s.doc);
  const ids = junctions.map((j) => j.id);
  const first = junctions[0];
  const same = <K extends 'color' | 'size'>(k: K) => junctions.every((j) => j[k] === first[k]);
  const color = same('color') ? (first.color ?? '') : '';
  const size = same('size') ? (first.size ?? doc.settings.junctionSize) : doc.settings.junctionSize;
  const touched = junctions.some((j) => j.color !== undefined || j.size !== undefined);
  const upd = (fn: (j: JunctionItem) => void) =>
    A.updateItems(ids, (it) => {
      if (it.type === 'junction') fn(it);
    });
  return (
    <>
      <div className="panel-title">
        Solder{junctions.length > 1 ? ` · ${junctions.length} joints` : ''}
        <span className="net-chip">{junctions.length > 1 ? 'dots' : 'dot'}</span>
      </div>
      <Section
        title="Dot"
        summary={`${size}px${color ? '' : ' · follows the wires'}`}
        defaultOpen
        menu={[
          {
            label: "Back to the circuit's look",
            disabled: !touched,
            onClick: () =>
              upd((j) => {
                delete j.color;
                delete j.size;
              }),
          },
        ]}
      >
        <Field label="Colour" hint="Unset follows the first wire soldered here, and changes with it">
          <ColorInput
            value={color}
            allowNone
            onChange={(v) =>
              upd((j) => {
                if (v) j.color = v;
                else delete j.color;
              })
            }
          />
        </Field>
        <Field label="Size" hint="The radius of the dot at this joint">
          <NumberInput
            value={size}
            min={1}
            max={40}
            step={0.5}
            suffix="px"
            onChange={(v) =>
              upd((j) => {
                j.size = v;
              })
            }
          />
        </Field>
        <div className="section-note">A solder appears where three or more conductors meet.</div>
      </Section>
    </>
  );
}


function ShapePanel({ shapes }: { shapes: ShapeItem[] }) {
  const first = shapes[0];
  const ids = shapes.map((s) => s.id);
  const upd = (fn: (s: ShapeItem) => void) =>
    A.updateItems(ids, (it) => {
      if (it.type !== 'shape') return;
      fn(it);
      if (it.kind === 'text') Object.assign(it, measureTextShape(it));
    });
  const isText = first.kind === 'text';
  const isLine = first.kind === 'line' || first.kind === 'arrow';
  // boxy shapes store a free rotation (0–360°, like a part's); point-based ones are turned by rewriting their points
  const turnable = ROT_KINDS.has(first.kind);
  const rot = shapeRot(first);
  const setRot = (v: number) =>
    upd((s) => {
      const r = normDeg(v);
      if (r) s.rot = r;
      else delete s.rot;
    });
  const title = first.kind === 'polygon' && isPathShape(first) ? 'Path' : SHAPE_NAMES[first.kind];
  return (
    <>
      <div className="panel-title">{shapes.length > 1 ? `${shapes.length} shapes` : title}</div>
      <ArrangeBar count={shapes.length} />
      <StyleSection
        ids={ids}
        extras={{
          textTop: shapes.some((s) => (s.text ?? '') !== (first.text ?? '')) ? undefined : (
            <Field label={isText ? 'Content' : 'Title'} wide hint="Supports maths: $…$ inline, $$…$$ display, \$ for a dollar sign">
              <TextInput value={first.text ?? ''} math multiline={isText} focusKey="value" onChange={(v) => upd((s) => (s.text = v))} placeholder={isText ? '' : 'Optional title'} />
            </Field>
          ),
          text:
            !isText && !isLine ? (
              <Field label="Position" hint="Select the shape, then drag its title — inside it or just outside the edge">
                <button
                  className="secondary-btn"
                  disabled={!first.textDx && !first.textDy}
                  onClick={() =>
                    upd((s) => {
                      delete s.textDx;
                      delete s.textDy;
                    })
                  }
                >
                  Reset
                </button>
              </Field>
            ) : undefined,
          line: isLine ? (
            <>
              <Field label="Start">
                <Segmented value={first.headStart ?? 'none'} options={headOptions(true)} onChange={(v) => upd((s) => (s.headStart = v))} />
              </Field>
              <Field label="End">
                <Segmented value={first.headEnd ?? (first.kind === 'arrow' ? 'open' : 'none')} options={headOptions(false)} onChange={(v) => upd((s) => (s.headEnd = v))} />
              </Field>
              <Field label="Head size">
                <NumberInput value={first.headSize ?? defaultHeadSize(first.strokeWidth)} min={2} max={80} suffix="px" onChange={(v) => upd((s) => (s.headSize = v))} />
              </Field>
              <Field label="Route" hint="Elbow: square corners, routed round the ends' sides. Curved: a smooth arch. Drag the + on a plain line to bow it (Alt: sharp corner); Shift-click or double-click a point to remove it">
                <Segmented
                  value={first.route ?? 'straight'}
                  options={ROUTE_OPTIONS}
                  onChange={(v) =>
                    upd((s) => {
                      if (v === 'straight') delete s.route;
                      else s.route = v;
                    })
                  }
                />
              </Field>
            </>
          ) : undefined,
        }}
      />
      {shapes.length === 1 && (!isText || turnable) && (
        <Section title="Geometry">
          {turnable && (
            <Field label="Rotation" hint="Clockwise, about the centre. Drag the round handle above the shape too (Shift snaps to 15°)">
              <span className="stack">
                <Segmented value={rot} options={[0, 90, 180, 270].map((r) => ({ value: r, label: `${r}°` }))} onChange={setRot} />
                <NumberInput value={rot} min={-360} max={360} step={15} suffix="°" onChange={setRot} />
              </span>
            </Field>
          )}
          {isLine && <AttachFields s={first} />}
          {first.kind === 'polygon' && <PathFields s={first} />}
          {(first.kind === 'rect' || first.kind === 'zone') && (
            <>
              <Field label="Container" hint="Moves what's inside with it">
                <Toggle
                  checked={!!first.container}
                  onChange={(v) =>
                    upd((s) => {
                      if (v) s.container = true;
                      else {
                        delete s.container;
                        delete s.header;
                      }
                    })
                  }
                />
              </Field>
              {first.container && (
                <Field label="Header" hint="Shows the title in a band along the top, swimlane style">
                  <Toggle
                    checked={!!first.header}
                    onChange={(v) =>
                      upd((s) => {
                        if (v) s.header = true;
                        else delete s.header;
                      })
                    }
                  />
                </Field>
              )}
            </>
          )}
          {!isText && (
            <>
              <Field label="Position">
                <span className="row-gap">
                  <NumberInput value={first.x} suffix="x" onChange={(v) => upd((s) => (s.x = v))} />
                  <NumberInput value={first.y} suffix="y" onChange={(v) => upd((s) => (s.y = v))} />
                </span>
              </Field>
              <Field label="Size" hint="Drag a handle on the canvas too: Shift keeps the proportions, Ctrl keeps the centre">
                <span className="row-gap">
                  <NumberInput value={first.w} suffix="w" onChange={(v) => upd((s) => setShapeSize(s, { w: v }))} />
                  <NumberInput value={first.h} suffix="h" onChange={(v) => upd((s) => setShapeSize(s, { h: v }))} />
                </span>
              </Field>
            </>
          )}
        </Section>
      )}
    </>
  );
}

const SIZES = [0.5, 0.75, 1, 1.5, 2];

const ROUTE_OPTIONS: { value: ConnectorRoute; label: string }[] = [
  { value: 'straight', label: 'Straight' },
  { value: 'elbow', label: 'Elbow' },
  { value: 'curved', label: 'Curved' },
];

/** What a connector's ends are glued to, each with a button to let go (the end stays where it is). */
/** Polygons and paths: closed or open, and corner / smooth nodes (the picked node in the edit points tool, else all of them). */
function PathFields({ s }: { s: ShapeItem }) {
  const wirePart = useStore((st) => st.wirePart);
  const picked = wirePart?.wire === s.id && wirePart.kind === 'node' ? wirePart.index : null;
  const nodes = pathNodes(s);
  const node = picked !== null ? nodes[picked] : null;
  const kind = node ? (isSmooth(node) ? 'smooth' : !node.in && !node.out ? 'corner' : null) : null;
  return (
    <>
      <Field label="Closed" hint="An open path leaves out the stretch from the last node back to the first">
        <Toggle checked={!s.open} onChange={(v) => A.setPathClosed(v)} />
      </Field>
      <Field label={node ? `Node ${picked! + 1}` : 'All nodes'} hint="Pick a node with the edit points tool (E) to change just that one. Double-click a node to switch it too">
        <span className="row-gap">
          <button className={kind === 'corner' ? 'secondary-btn active' : 'secondary-btn'} onClick={() => A.setPathNodeKind('corner')}>
            Corner
          </button>
          <button className={kind === 'smooth' ? 'secondary-btn active' : 'secondary-btn'} onClick={() => A.setPathNodeKind('smooth')}>
            Smooth
          </button>
        </span>
      </Field>
    </>
  );
}

function AttachFields({ s }: { s: ShapeItem }) {
  const doc = useStore((st) => st.doc);
  const name = (id: string) => {
    const it = doc.items[id];
    if (it?.type === 'component') return it.ref || it.value || 'Part';
    if (it?.type === 'shape') return it.text?.split('\n')[0].trim() || SHAPE_NAMES[it.kind];
    return '';
  };
  const detach = (end: 'from' | 'to') =>
    mutate((d) => {
      const c = d.items[s.id] as ShapeItem | undefined;
      if (c && !c.locked) detachConnector(d as CircuitDoc, c, { [end]: true });
    });
  return (
    <>
      {(['from', 'to'] as const).map((end) => {
        const a = s[end];
        return (
          <Field key={end} label={end === 'from' ? 'Start' : 'End'} hint="Drag an end onto a shape or part to attach it; hold Alt to drop it without attaching">
            {a && doc.items[a.id] ? (
              <span className="row-gap">
                <span className="muted">Attached to {name(a.id)}</span>
                <button className="secondary-btn" onClick={() => detach(end)}>
                  Detach
                </button>
              </span>
            ) : (
              <span className="muted">Not attached</span>
            )}
          </Field>
        );
      })}
    </>
  );
}

/** Size of parts: the drawing, pins and text scale together, line widths don't. */
function SizeField({ ids }: { ids: string[] }) {
  const doc = useStore((s) => s.doc);
  const comps = ids.map((id) => doc.items[id]).filter((i): i is ComponentItem => i?.type === 'component');
  if (!comps.length) return null;
  const k = comps[0].scale ?? 1;
  const same = comps.every((c) => (c.scale ?? 1) === k);
  const setK = (v: number) => {
    const s = Math.min(10, Math.max(0.1, v));
    if (ids.length > 1) {
      // several items (a group): resize them as one, so every part grows alike and the layout spreads with it
      const base = S().doc;
      mutate((d) => void scaleItems(base, d as CircuitDoc, new Set(ids), s / k, selectionPivot(base, ids)));
      return;
    }
    mutate((d) =>
      comps.forEach((c) => {
        if (c.locked) return;
        // a lone part snaps to the nearest size that keeps its pins on the grid
        const k = gridScale(getSymbol(d, c.symbol), s);
        (d.items[c.id] as ComponentItem).scale = k === 1 ? undefined : k;
      }),
    );
  };
  return (
    <Row
      label={same ? 'Size' : 'Size (mixed)'}
      hint={
        ids.length > 1
          ? 'Resizes the selection as one: every part, text and the spacing between them grow alike (relative to the first part’s size); line widths stay the same. Drag a corner of the selection on the canvas too'
          : 'Scales the drawing, its pins and text; line widths stay the same. Snaps to the nearest size that keeps every pin on the grid. Drag a corner handle on the canvas too'
      }
    >
      <span className="row-gap wrap">
        <Segmented value={same && SIZES.includes(k) ? k : -1} options={SIZES.map((v) => ({ value: v, label: `${v * 100}%` }))} onChange={setK} />
        <NumberInput value={Math.round(k * 100)} min={10} max={1000} step={5} suffix="%" onChange={(v) => setK(v / 100)} />
      </span>
    </Row>
  );
}

/** Text formatting of the labels of the given parts and wires, all at once. */
function LabelTextRows({ ids }: { ids: string[] }) {
  const doc = useStore((s) => s.doc);
  const { value, keys, mixed } = commonLook(doc, ids.map((id) => doc.items[id]).filter(Boolean));
  for (const k of [...keys]) if (!TEXT_KEYS.includes(k)) keys.delete(k);
  if (!keys.size) return null;
  return <TextFormatRows value={value} mixed={mixed} keys={keys} onChange={(p) => restyle(ids, p)} />;
}

/** Which labels several parts show, and where, set for all of them at once. */
function PartLabelsFields({ comps }: { comps: ComponentItem[] }) {
  const doc = useStore((s) => s.doc);
  const ids = comps.map((c) => c.id);
  const defs = comps.map((c) => getSymbol(doc, c.symbol));
  // net labels show their net name only (their value); other parts a name and a value
  const named = comps.filter((_, i) => !defs[i].valueIsLabel);
  const upd = (fn: (c: ComponentItem) => void) => A.updateItems(ids, (it) => {
    if (it.type === 'component') fn(it);
  });
  const all = (list: ComponentItem[], k: 'showRef' | 'showValue') => list.length > 0 && list.every((c) => c[k]);
  const some = (list: ComponentItem[], k: 'showRef' | 'showValue') => list.some((c) => c[k]) && !all(list, k);
  const spot = comps.every((c) => (c.labelSpot ?? '') === (comps[0].labelSpot ?? '')) ? (comps[0].labelSpot ?? '') : null;
  return (
    <>
      <Field label="Show" hint="Turns the labels of every selected part on or off">
        <span className="row-gap wrap">
          {named.length > 0 && (
            <Toggle checked={all(named, 'showRef')} onChange={(v) => upd((c) => !getSymbol(doc, c.symbol).valueIsLabel && (c.showRef = v))} label={some(named, 'showRef') ? 'Name (mixed)' : 'Name'} />
          )}
          <Toggle
            checked={all(comps, 'showValue')}
            onChange={(v) => upd((c) => (c.showValue = v))}
            label={`${named.length === comps.length ? 'Value' : named.length ? 'Value / net name' : 'Net name'}${some(comps, 'showValue') ? ' (mixed)' : ''}`}
          />
        </span>
      </Field>
      {named.length > 0 && (
        <Field label="Placement" hint="Where the name and value sit around each part">
          <select
            className="input"
            value={spot ?? '*'}
            onChange={(e) =>
              upd((x) => {
                if (getSymbol(doc, x.symbol).valueIsLabel) return;
                const v = e.target.value as LabelSpotName | '';
                if (v) x.labelSpot = v;
                else delete x.labelSpot;
                delete x.labelDx;
                delete x.labelDy;
                delete x.valueDx;
                delete x.valueDy;
              })
            }
          >
            {spot === null && (
              <option value="*" disabled>
                Mixed
              </option>
            )}
            {SPOTS.map((o) => (
              <option key={o.value} value={o.value}>
                {o.label}
              </option>
            ))}
          </select>
        </Field>
      )}
    </>
  );
}

function MultiPanel({ ids }: { ids: string[] }) {
  const doc = useStore((s) => s.doc);
  const scope = useStore((s) => s.scope);
  const group = selectedGroup(doc, ids, scope);
  const items = ids.map((id) => doc.items[id]).filter(Boolean);
  const comps = items.filter((i): i is ComponentItem => i.type === 'component');
  const wires = items.filter((i): i is WireItem => i.type === 'wire');
  const shapes = items.filter((i): i is ShapeItem => i.type === 'shape');
  return (
    <>
      {group ? (
        <div className="panel-title">
          Group <span className="net-chip">{doc.groups[group].name}</span>
        </div>
      ) : (
        <div className="panel-title">{items.length} items selected</div>
      )}
      {group && (
        <Section title="Group" summary={doc.groups[group].name}>
          <Field label="Name" hint="Shown faintly above the group on the canvas; double-click it there to rename too">
            <TextInput value={doc.groups[group].name} focusKey="groupName" placeholder="Group name" onChange={(v) => A.renameGroup(group, v)} />
          </Field>
          <div className="btn-row">
            <button className="secondary-btn" data-ro-ok onClick={() => A.enterGroup(ids[0])}>
              Enter group
            </button>
            <button className="secondary-btn" onClick={() => A.ungroupSelection()}>
              Ungroup
            </button>
          </div>
        </Section>
      )}
      <div className="stats">
        {comps.length > 0 && (
          <span>
            <b>{comps.length}</b> parts
          </span>
        )}
        {wires.length > 0 && (
          <span>
            <b>{wires.length}</b> wires
          </span>
        )}
        {shapes.length > 0 && (
          <span>
            <b>{shapes.length}</b> shapes
          </span>
        )}
      </div>
      <ArrangeBar count={items.length} />
      <Section title="Align & distribute">
        <AlignBar />
      </Section>
      <StyleSection ids={ids} title={`Style · ${items.length} items`} />
      {comps.length > 0 && (
        <Section title="Parts">
          <SizeField ids={ids} />
          <PartLabelsFields comps={comps} />
        </Section>
      )}
      {wires.length > 0 && (
        <Section title="Wire corners">
          <WireStyleEditor
            style={wireStyleFor(doc.settings, wires[0])}
            corners
            onChange={(p) => A.updateItems(wires.map((w) => w.id), (it) => {
              if (it.type === 'wire') it.style = { ...it.style, ...p };
            })}
          />
        </Section>
      )}
    </>
  );
}

interface NavEntry {
  id: string;
  title: string;
  open: boolean;
}

/** Chips that jump to (and unfold) each section of the panel, highlighting the one in view. */
function SectionNav({ scrollRef }: { scrollRef: React.RefObject<HTMLDivElement> }) {
  const [list, setList] = useState<NavEntry[]>([]);
  const [active, setActive] = useState('');
  const chipsRef = useRef<HTMLDivElement>(null);
  // after a jump, keep the chosen chip lit while the smooth scroll settles
  const pinned = useRef(0);
  useLayoutEffect(() => {
    const root = scrollRef.current;
    if (!root) return;
    const sections = () => [...root.querySelectorAll<HTMLElement>('.section[data-section]')];
    const spy = () => {
      if (performance.now() < pinned.current) return;
      const all = sections();
      const atEnd = root.scrollTop + root.clientHeight >= root.scrollHeight - 4;
      const top = root.getBoundingClientRect().top + 12;
      let cur = all[0];
      for (const el of all) if (el.getBoundingClientRect().top <= top) cur = el;
      if (atEnd && root.scrollTop > 0) cur = all[all.length - 1];
      setActive(cur?.dataset.section ?? '');
    };
    const read = () => {
      const next = sections().map((el) => ({ id: el.dataset.section!, title: el.dataset.title!, open: !el.classList.contains('folded') }));
      setList((prev) => (JSON.stringify(prev) === JSON.stringify(next) ? prev : next));
      spy();
    };
    read();
    const mo = new MutationObserver(read);
    mo.observe(root, { childList: true, subtree: true, attributes: true, attributeFilter: ['class', 'data-title'] });
    root.addEventListener('scroll', spy, { passive: true });
    return () => {
      mo.disconnect();
      root.removeEventListener('scroll', spy);
    };
  }, [scrollRef]);
  // the jump bar is one scrolling row: keep the section in view as the inspector scrolls
  useEffect(() => {
    chipsRef.current?.querySelector<HTMLElement>('.section-chip.active')?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }, [active]);
  if (list.length < 3) return null;
  const anyOpen = list.some((e) => e.open);
  const go = (id: string) => {
    setActive(id);
    pinned.current = performance.now() + 800;
    setFolds({ [`s:${id}`]: true });
    requestAnimationFrame(() => {
      const root = scrollRef.current;
      const el = root?.querySelector<HTMLElement>(`.section[data-section="${CSS.escape(id)}"]`);
      if (root && el) root.scrollTo({ top: el.getBoundingClientRect().top - root.getBoundingClientRect().top + root.scrollTop - 2, behavior: 'smooth' });
    });
  };
  return (
    <nav className="section-nav" aria-label="Panel sections">
      <div
        className="section-chips"
        ref={chipsRef}
        // a mouse wheel scrolls the row sideways (it has no scrollbar)
        onWheel={(ev) => {
          const el = ev.currentTarget;
          if (Math.abs(ev.deltaY) > Math.abs(ev.deltaX) && el.scrollWidth > el.clientWidth) el.scrollLeft += ev.deltaY;
        }}
      >
        {list.map((e) => (
          <button key={e.id} type="button" className={`section-chip${e.id === active ? ' active' : ''}${e.open ? '' : ' folded'}`} title={e.open ? `Go to ${e.title}` : `Show ${e.title}`} onClick={() => go(e.id)}>
            {e.title}
          </button>
        ))}
      </div>
      <button
        type="button"
        className="icon-btn"
        title={anyOpen ? 'Fold all sections' : 'Unfold all sections'}
        onClick={() => setFolds(Object.fromEntries(list.map((e) => [`s:${e.id}`, !anyOpen])))}
      >
        {anyOpen ? <ChevronsDownUp size={14} /> : <ChevronsUpDown size={14} />}
      </button>
    </nav>
  );
}

/* ------------------------------------------------------------------ */
/* Tool settings: what the tool in hand adds next                      */
/* ------------------------------------------------------------------ */

const TOOL_NAMES: Record<string, string> = { wire: 'Wire', rect: 'Rectangle', zone: 'Filled zone', ellipse: 'Ellipse', polygon: 'Polygon', path: 'Path', line: 'Line', arrow: 'Arrow', text: 'Text' };
const hasToolPanel = (tool: string) => tool === 'wire' || SHAPE_TOOLS.has(tool);

function WireToolPanel() {
  const settings = useStore((s) => s.doc.settings);
  const brush = useStore((s) => s.wireBrush);
  const match = useStore((s) => !!s.prefs.wireMatchStart);
  const style = wireStyleFor(settings, { style: brush ?? undefined });
  return (
    <>
      <div className="panel-title">Wire tool</div>
      <p className="tool-note">For the next wires you draw.</p>
      <Section
        title="Next wire"
        defaultOpen
        summary={brush ? 'your own style' : 'default style'}
        menu={[
          {
            label: "Use the circuit's default",
            onClick: () => set({ wireBrush: null }),
            disabled: !brush,
          },
        ]}
      >
        <WireStyleEditor style={style} onChange={(p) => set({ wireBrush: { ...brush, ...p } })} />
        <p className="tool-note">{brush ? 'Your own style for the next wires.' : "The circuit's default style."}</p>
      </Section>
      <Section title="Matching" defaultOpen summary={match ? 'on' : 'off'}>
        <Field label="Match the wire I start from" hint="A wire started on another wire, its end or junction, or a pin it is on takes that wire's colour, width, corners and line style">
          <Toggle checked={match} onChange={(wireMatchStart) => setPrefs({ wireMatchStart })} />
        </Field>
        <p className="tool-note">{match ? 'Starting on a wire copies its style; starting anywhere else uses the style above.' : 'Off: new wires always use the style above.'}</p>
      </Section>
    </>
  );
}

function ShapeToolPanel({ tool }: { tool: ShapeTool }) {
  const preset = useStore((s) => s.prefs.toolStyles?.[tool]);
  const kind = tool === 'path' ? 'polygon' : tool;
  const v: ShapeToolStyle = { ...SHAPE_DEFAULTS[kind], ...preset };
  const upd = (p: ShapeToolStyle) => {
    const all = S().prefs.toolStyles ?? {};
    setPrefs({ toolStyles: { ...all, [tool]: { ...all[tool], ...p } } });
  };
  const reset = () => {
    const { [tool]: _gone, ...rest } = S().prefs.toolStyles ?? {};
    setPrefs({ toolStyles: rest });
  };
  const isText = tool === 'text';
  const isLine = tool === 'line' || tool === 'arrow';
  const isZone = tool === 'zone';
  // lines and paths are the stroke itself; rectangles, ellipses and polygons get an outline
  const stroke = isLine || tool === 'path' ? 'Line' : 'Outline';
  const fmt: Partial<TextFormat> = {
    font: v.font ?? '',
    size: v.fontSize ?? (isText ? 16 : 13),
    bold: v.bold,
    italic: v.italic,
    underline: v.underline,
    allCaps: v.allCaps,
    text: v.textColor ?? '',
    align: v.align ?? '',
  };
  const setFmt = (p: Partial<TextFormat>) => {
    const o: ShapeToolStyle = {};
    if ('font' in p) o.font = p.font || undefined;
    if ('size' in p) o.fontSize = p.size;
    if ('text' in p) o.textColor = p.text || undefined;
    if ('align' in p) o.align = p.align || undefined;
    for (const k of ['bold', 'italic', 'underline', 'allCaps'] as const) if (k in p) o[k] = p[k];
    upd(o);
  };
  return (
    <>
      <div className="panel-title">{TOOL_NAMES[tool]} tool</div>
      <p className="tool-note">For the next {isText ? 'texts' : 'shapes'} you draw with it.</p>
      {!isText && (
        <Section
          title={isZone ? 'Colour' : stroke}
          id={isZone ? 'tool:Colour' : 'tool:Line'}
          defaultOpen
          menu={[{ label: 'Reset to defaults', onClick: reset, disabled: !preset }]}
        >
          <Row label="Colour">
            <ColorInput
              value={isZone ? (preset?.fill ?? '') : v.stroke === 'none' ? '' : (v.stroke ?? '')}
              allowNone
              onChange={(c) => (isZone ? upd(c ? { fill: c, stroke: c } : { fill: undefined, stroke: undefined }) : upd({ stroke: c || 'none' }))}
              noneTitle={isZone ? 'New colour each' : `No ${stroke.toLowerCase()}`}
            />
          </Row>
          <Field label="Width">
            <NumberInput value={v.strokeWidth ?? 2} min={0} max={40} step={0.5} suffix="px" onChange={(strokeWidth) => upd({ strokeWidth })} />
          </Field>
          <Field label={`${stroke} style`}>
            <DashSelect value={v.dash ?? 'solid'} onChange={(dash) => upd({ dash })} />
          </Field>
          {(tool === 'rect' || isZone) && (
            <Field label="Corner radius">
              <NumberInput value={v.radius ?? 0} min={0} max={200} suffix="px" onChange={(radius) => upd({ radius })} />
            </Field>
          )}
          {isLine && (
            <>
              <Field label="Start">
                <Segmented value={v.headStart ?? 'none'} options={headOptions(true)} onChange={(headStart) => upd({ headStart })} />
              </Field>
              <Field label="End">
                <Segmented value={v.headEnd ?? 'none'} options={headOptions(false)} onChange={(headEnd) => upd({ headEnd })} />
              </Field>
            </>
          )}
        </Section>
      )}
      {!isText && !isLine && (
        <Section title="Fill" id="tool:Fill" defaultOpen>
          {!isZone && (
            <Row label="Colour">
              <ColorInput
                allowNone
                value={(v.fillOpacity ?? 0) > 0 && v.fill !== 'none' ? (v.fill ?? '') : ''}
                // a colour picked while the fill is see-through makes it solid
                onChange={(c) => upd(c ? { fill: c, fillOpacity: (v.fillOpacity ?? 0) > 0 ? v.fillOpacity : 1 } : { fillOpacity: 0 })}
                noneTitle="No fill"
              />
            </Row>
          )}
          <Field label="Opacity">
            <span className="row-gap">
              <Slider value={v.fillOpacity ?? 0} min={0} max={1} onChange={(fillOpacity) => upd({ fillOpacity })} />
              <span className="mono small">{Math.round((v.fillOpacity ?? 0) * 100)}%</span>
            </span>
          </Field>
        </Section>
      )}
      <Section
        title={isText ? 'Text' : 'Title text'}
        id="tool:Text"
        defaultOpen={isText}
        menu={isText ? [{ label: 'Reset to defaults', onClick: reset, disabled: !preset }] : undefined}
      >
        <TextFormatRows value={fmt} onChange={setFmt} />
      </Section>
    </>
  );
}

/**
 * In View mode / a view-only session nothing in the properties can be edited: every field and button is
 * disabled (so neither clicks nor Tab reach it) except the folds and the buttons that only navigate
 * (`data-ro-ok`: select / highlight the net, enter a group, present…). Done on the DOM so every panel
 * is covered, including the ones added later.
 */
function useLockedControls(ref: React.RefObject<HTMLElement>, locked: boolean) {
  useEffect(() => {
    const root = ref.current;
    if (!root) return;
    const KEEP = '[data-ro-ok], .section-toggle, .more-toggle, .overflow-btn';
    const apply = () => {
      root.querySelectorAll<HTMLInputElement | HTMLButtonElement | HTMLSelectElement | HTMLTextAreaElement>('input, textarea, select, button').forEach((el) => {
        if (locked) {
          if (el.matches(KEEP) || el.disabled) return;
          el.disabled = true;
          el.dataset.roLocked = '1';
        } else if (el.dataset.roLocked) {
          el.disabled = false;
          delete el.dataset.roLocked;
        }
      });
    };
    apply();
    if (!locked) return;
    const mo = new MutationObserver(apply);
    mo.observe(root, { childList: true, subtree: true });
    return () => {
      mo.disconnect();
      // back to editable
      root.querySelectorAll<HTMLElement & { disabled: boolean }>('[data-ro-locked]').forEach((el) => {
        el.disabled = false;
        delete el.dataset.roLocked;
      });
    };
  }, [ref, locked]);
}

export function Inspector() {
  const selection = useStore((s) => s.selection);
  const doc = useStore((s) => s.doc);
  const items = selection.map((id) => doc.items[id]).filter(Boolean);
  const width = usePanelWidth('right', useStore((s) => s.prefs.rightWidth));
  const scrollRef = useRef<HTMLDivElement>(null);
  const locked = useStore(readOnly);
  useLockedControls(scrollRef, locked);
  const symbolMode = useStore((st) => !!st.symbolSession);
  // with nothing selected, a drawing tool shows its settings for the next thing it adds
  const tool = useStore((s) => s.tool);
  const toolPanel = !items.length && hasToolPanel(tool);
  // the Document tab can be peeked at over a tool or a selection; a new tool or selection comes back to its own tab
  const [docTab, setDocTab] = useState(false);
  useEffect(() => setDocTab(false), [tool, selection]);
  const ownTab = toolPanel ? `${TOOL_NAMES[tool]} tool` : items.length ? 'Properties' : null;
  let body: JSX.Element;
  if (docTab || !ownTab) body = symbolMode ? <SymbolProps /> : <DocumentPanel />;
  else if (items.length === 1 && isPin(items[0])) body = <PinPanel key={items[0].id} c={items[0]} />;
  else if (toolPanel) body = tool === 'wire' ? <WireToolPanel /> : <ShapeToolPanel tool={tool as ShapeTool} />;
  else if (items.length === 1 && items[0].type === 'component') body = <ComponentPanel key={items[0].id} c={items[0]} />;
  else if (items.every((i) => i.type === 'wire' || i.type === 'junction') && items.some((i) => i.type === 'wire'))
    body = <WirePanel key={items.length === 1 ? items[0].id : undefined} wires={items.filter((i): i is WireItem => i.type === 'wire')} />;
  else if (items.every((i) => i.type === 'shape' && i.kind === 'frame')) body = <FramePanel key={items.length === 1 ? items[0].id : undefined} shapes={items as ShapeItem[]} />;
  else if (items.every((i) => i.type === 'shape' && (i.kind === 'ink' || i.kind === 'callout'))) body = <ExplainShapePanel key={items.length === 1 ? items[0].id : undefined} shapes={items as ShapeItem[]} />;
  else if (items.every((i) => i.type === 'shape')) body = <ShapePanel key={items.length === 1 ? items[0].id : undefined} shapes={items as ShapeItem[]} />;
  else if (items.every((i) => i.type === 'junction')) body = <JunctionPanel key={items.length === 1 ? items[0].id : undefined} junctions={items as JunctionItem[]} />;
  else body = <MultiPanel ids={selection} />;
  return (
    <aside className={locked ? 'panel right-panel read-only' : 'panel right-panel'} style={{ '--pw': `${width}px` } as CSSProperties}>
      <PanelResizer side="right" />
      <div className="tabs">
        {ownTab && (
          <button className={docTab ? '' : 'active'} onClick={() => setDocTab(false)}>
            {ownTab}
          </button>
        )}
        <button className={docTab || !ownTab ? 'active' : ''} onClick={() => setDocTab(true)}>
          {symbolMode ? 'Symbol' : 'Document'}
        </button>
      </div>
      <SectionNav scrollRef={scrollRef} />
      <div className="inspector-scroll" ref={scrollRef}>
        {body}
      </div>
    </aside>
  );
}
