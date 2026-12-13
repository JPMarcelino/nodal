import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties } from 'react';
import { NativeColor, SWATCHES, swatchBg, swatchTitle } from './controls';
import { restyle } from './StyleSection';
import { lookKeys, lookOf, strokeNoun } from '../model/style';
import { DASH_OPTIONS, dashArray } from '../model/dash';
import { select, set as setState, useStore } from '../store/store';
import type { Dash, ShapeItem } from '../model/types';

/**
 * The small card that follows a hovered object and offers its most useful
 * style edits: a part's fill and line, a wire's colour, thickness and dashes,
 * a text's size, colour and emphasis, a shape's corners and opacity, plus a
 * shortcut to the full side panel. Keeping the pointer on the card holds it open; leaving both
 * the object and the card closes it.
 */

/** Short names for the card's title. */
const SHAPE_NAMES: Record<ShapeItem['kind'], string> = {
  rect: 'Rectangle',
  zone: 'Zone',
  ellipse: 'Ellipse',
  polygon: 'Polygon',
  line: 'Line',
  arrow: 'Arrow',
  text: 'Text',
  image: 'Image',
  ink: 'Ink',
  callout: 'Note',
  frame: 'Frame',
};

/* ------------------------------------------------------------------ */
/* Controls                                                            */
/* ------------------------------------------------------------------ */

type ColourKind = 'fill' | 'line' | 'text';

/** Closes a popover when the pointer goes down anywhere outside `ref`. */
function useDismiss(open: boolean, close: () => void, ref: React.RefObject<HTMLElement | null>) {
  useEffect(() => {
    if (!open) return;
    const away = (e: PointerEvent) => {
      if (!ref.current?.contains(e.target as Node)) close();
    };
    // Esc closes only the popover: the canvas keeps its selection and tool
    const esc = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      e.preventDefault();
      e.stopPropagation();
      close();
    };
    window.addEventListener('pointerdown', away, true);
    window.addEventListener('keydown', esc, true);
    return () => {
      window.removeEventListener('pointerdown', away, true);
      window.removeEventListener('keydown', esc, true);
    };
  }, [open, close, ref]);
}

/**
 * Keeps a just-opened palette on screen: it flips above its anchor when the
 * bottom would clip, and slides sideways (via --qe-dx) at the left/right edges.
 */
function usePaletteFit(open: boolean) {
  const pal = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const el = pal.current;
    if (!open || !el) return;
    const m = 8;
    el.classList.remove('above');
    el.style.removeProperty('--qe-dx');
    const r = el.getBoundingClientRect();
    const anchor = el.parentElement?.getBoundingClientRect();
    if (anchor && r.bottom > window.innerHeight - m && anchor.top - 7 - r.height >= m) el.classList.add('above');
    const dx = r.left < m ? m - r.left : r.right > window.innerWidth - m ? window.innerWidth - m - r.right : 0;
    if (dx) el.style.setProperty('--qe-dx', `${dx}px`);
  }, [open]);
  return pal;
}

/**
 * A colour dot that opens the palette. The dot itself shows what it paints:
 * a filled chip for a fill, a ring for a line, an "A" for text.
 */
export function QuickColor({
  value,
  fallback,
  onChange,
  title,
  kind = 'line',
}: {
  value: string;
  fallback?: string;
  onChange: (v: string) => void;
  title: string;
  kind?: ColourKind;
}) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLSpanElement>(null);
  const shown = value || fallback || '';
  // close when clicking anywhere outside this control (its palette included)
  useDismiss(open, () => setOpen(false), ref);
  const pal = usePaletteFit(open);
  return (
    <span className="qe-colour" ref={ref}>
      <button
        type="button"
        className={`qe-dot ${kind}${shown ? '' : ' none'}`}
        style={{ ['--dot' as string]: shown ? swatchBg(shown) : undefined } as CSSProperties}
        title={title}
        aria-label={title}
        aria-expanded={open}
        onClick={() => setOpen((o) => !o)}
      >
        {kind === 'text' && <span className="qe-dot-a">A</span>}
      </button>
      {open && (
        <div className="qe-palette" ref={pal} role="listbox" aria-label={`${title} palette`}>
          <button
            type="button"
            className="qe-pal none"
            title="Automatic"
            aria-label="Automatic"
            onClick={() => {
              onChange('');
              setOpen(false);
            }}
          />
          {SWATCHES.map((c) => (
            <button
              key={c}
              type="button"
              className={c.toLowerCase() === value.toLowerCase() ? 'qe-pal picked' : 'qe-pal'}
              style={{ background: swatchBg(c) }}
              title={swatchTitle(c)}
              aria-label={swatchTitle(c)}
              onClick={() => {
                onChange(c);
                setOpen(false);
              }}
            />
          ))}
          <label className="qe-pal custom" title="Any colour">
            +
            {/* stays open while the colour is dragged; one change, written when the picker closes */}
            <NativeColor value={/^#[0-9a-f]{6}$/i.test(shown) ? shown : '#7aa2f7'} onCommit={onChange} />
          </label>
        </div>
      )}
    </span>
  );
}

/** A small − value + stepper, for a line width or a font size. */
export function QuickNumber({
  value,
  min,
  max,
  step = 1,
  onChange,
  title,
  suffix,
  icon,
}: {
  value: number;
  min: number;
  max: number;
  step?: number;
  onChange: (v: number) => void;
  title: string;
  suffix?: string;
  /** A glyph before the value, for numbers a unit doesn't explain. */
  icon?: string;
}) {
  const set = (v: number) => onChange(Math.min(max, Math.max(min, +v.toFixed(2))));
  const label = `${+value.toFixed(2)}${suffix ?? ''}`;
  return (
    <span className="qe-step" title={title}>
      <button type="button" className="qe-step-btn" aria-label={`Less ${title.toLowerCase()}`} disabled={value <= min} onClick={() => set(value - step)}>
        −
      </button>
      <span className="qe-step-value">
        {icon && <b className="qe-step-icon">{icon}</b>}
        {+value.toFixed(2)}
        {suffix && <i>{suffix}</i>}
      </span>
      <button type="button" className="qe-step-btn" aria-label={`More ${title.toLowerCase()}`} disabled={value >= max} onClick={() => set(value + step)}>
        +
      </button>
      <span className="sr-only">{label}</span>
    </span>
  );
}

/** A tiny drawing of a line style. */
function DashLine({ dash }: { dash: Dash }) {
  return (
    <svg className="qe-dash-line" width="22" height="8" viewBox="0 0 22 8" aria-hidden>
      <line x1="2" y1="4" x2="20" y2="4" strokeDasharray={dashArray(dash, 1.1)} />
    </svg>
  );
}

/** The line style as a picture, opening a short list of the others. */
export function QuickDash({ value, onChange, noun = 'Line' }: { value: Dash; onChange: (d: Dash) => void; noun?: string }) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLSpanElement>(null);
  useDismiss(open, () => setOpen(false), ref);
  const pal = usePaletteFit(open);
  const label = DASH_OPTIONS.find((o) => o.value === value)?.label ?? 'Solid';
  return (
    <span className="qe-colour" ref={ref}>
      <button
        type="button"
        className="qe-btn qe-dash"
        title={`${noun} style: ${label}`}
        aria-label={`${noun} style: ${label}`}
        aria-expanded={open}
        onClick={() => setOpen((o) => !o)}
      >
        <DashLine dash={value} />
      </button>
      {open && (
        <div className="qe-palette qe-dash-menu" ref={pal} role="listbox" aria-label={`${noun} style`}>
          {DASH_OPTIONS.map((o) => (
            <button
              key={o.value}
              type="button"
              role="option"
              aria-selected={o.value === value}
              className={o.value === value ? 'qe-dash-opt picked' : 'qe-dash-opt'}
              title={o.label}
              onClick={() => {
                onChange(o.value);
                setOpen(false);
              }}
            >
              <DashLine dash={o.value} />
              <span>{o.label}</span>
            </button>
          ))}
        </div>
      )}
    </span>
  );
}

/** An on/off button showing a letter, for bold, italic and underline. */
function QuickToggle({ on, onChange, title, children, className }: { on: boolean; onChange: (v: boolean) => void; title: string; children: React.ReactNode; className?: string }) {
  return (
    <button type="button" className={`qe-btn qe-toggle${on ? ' on' : ''}${className ? ` ${className}` : ''}`} title={title} aria-label={title} aria-pressed={on} onClick={() => onChange(!on)}>
      {children}
    </button>
  );
}

/* ------------------------------------------------------------------ */
/* The card                                                            */
/* ------------------------------------------------------------------ */

export function HoverEdit({
  id,
  x,
  y,
  onEnter,
  onLeave,
}: {
  /** The item under the pointer. */
  id: string;
  /** Screen anchor (inside the canvas wrapper): the middle of the item's top edge. */
  x: number;
  y: number;
  onEnter: () => void;
  onLeave: () => void;
}) {
  const doc = useStore((s) => s.doc);
  const canvas = useStore((s) => s.canvasSize);
  const ref = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState<{ left: number; top: number } | null>(null);
  const it = doc.items[id];

  // measure, then sit above the object (or below when there is no room above)
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const w = el.offsetWidth;
    const h = el.offsetHeight;
    const left = Math.max(8, Math.min(x - w / 2, canvas.w - w - 8));
    let top = y - h - 12;
    if (top < 8) top = y + 26;
    top = Math.max(8, Math.min(top, canvas.h - h - 8));
    setPos((p) => (p && p.left === left && p.top === top ? p : { left, top }));
  }, [x, y, canvas.w, canvas.h, id]);

  // the wheel belongs to the card while the pointer is on it (the canvas zooms otherwise)
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const stop = (e: WheelEvent) => e.stopPropagation();
    el.addEventListener('wheel', stop, { passive: true });
    return () => el.removeEventListener('wheel', stop);
  }, [id]);

  if (!it || it.locked || it.type === 'junction') return null;

  const look = lookOf(doc, it);
  const keys = new Set(lookKeys(it));
  const set = (p: Parameters<typeof restyle>[1]) => restyle([id], p);
  const noun = strokeNoun(it);

  // what this object is, in a word or two
  let name = '';
  let colour: { value: string; title: string; kind: ColourKind; patch: (v: string) => Parameters<typeof restyle>[1] }[] = [];
  let sizes: { value: number; min: number; max: number; step: number; title: string; suffix: string; icon?: string; set: (v: number) => void }[] = [];
  if (it.type === 'component') {
    name = it.ref || it.value || 'Part';
    colour = [
      ...(keys.has('fill') ? [{ value: look.fill ?? '', title: 'Fill colour', kind: 'fill' as const, patch: (fill: string) => ({ fill }) }] : []),
      ...(keys.has('line') ? [{ value: look.line ?? '', title: 'Line colour', kind: 'line' as const, patch: (line: string) => ({ line }) }] : []),
    ];
    if (keys.has('width'))
      sizes = [{ value: look.width ?? 2, min: 0.25, max: 30, step: 0.25, title: 'Line width', suffix: 'px', set: (width) => set({ width }) }];
  } else if (it.type === 'wire') {
    name = it.label ? `Wire · ${it.label}` : 'Wire';
    colour = [{ value: look.line ?? '', title: 'Wire colour', kind: 'line' as const, patch: (line: string) => ({ line }) }];
    sizes = [{ value: look.width ?? 2, min: 0.5, max: 20, step: 0.5, title: 'Wire thickness', suffix: 'px', set: (width) => set({ width }) }];
  } else {
    name = SHAPE_NAMES[it.kind];
    if (it.kind === 'text') {
      colour = [{ value: look.text ?? '', title: 'Text colour', kind: 'text' as const, patch: (text: string) => ({ text }) }];
      sizes = [{ value: look.size ?? 16, min: 4, max: 200, step: 1, title: 'Text size', suffix: 'px', set: (size) => set({ size }) }];
    } else {
      if (keys.has('fill')) colour.push({ value: it.fill === 'none' || it.fillOpacity === 0 ? '' : (look.fill ?? ''), title: 'Fill colour', kind: 'fill' as const, patch: (fill: string) => ({ fill }) });
      if (keys.has('line')) colour.push({ value: look.line ?? '', title: `${noun} colour`, kind: 'line' as const, patch: (line: string) => ({ line }) });
      if (keys.has('width')) sizes.push({ value: look.width ?? 2, min: 0, max: 40, step: 0.5, title: `${noun} width`, suffix: 'px', set: (width) => set({ width }) });
    }
  }

  // line style, wherever there is a line to dash (free text has none)
  const dash = keys.has('dash') && !(it.type === 'shape' && it.kind === 'text') ? (look.dash ?? 'solid') : null;
  // emphasis for free text
  const emphasis =
    it.type === 'shape' && it.kind === 'text'
      ? [
          { key: 'bold' as const, on: !!look.bold, title: 'Bold', glyph: 'B' },
          { key: 'italic' as const, on: !!look.italic, title: 'Italic', glyph: 'I' },
          { key: 'underline' as const, on: !!look.underline, title: 'Underline', glyph: 'U' },
        ]
      : [];
  if (keys.has('radius')) sizes.push({ value: look.radius ?? 0, min: 0, max: 80, step: 2, title: 'Corner radius', suffix: '', icon: '╭', set: (radius) => set({ radius }) });
  if (keys.has('opacity'))
    sizes.push({ value: Math.round((look.opacity ?? 1) * 100), min: 10, max: 100, step: 10, title: 'Opacity', suffix: '%', set: (v) => set({ opacity: v / 100 }) });

  // Leaving the card while a palette is open (into the OS colour picker, say) must not take the card away
  // with it: the leave waits until the palette is closed and the pointer is somewhere else.
  const deferred = useRef(false);
  const leaveRef = useRef(onLeave);
  leaveRef.current = onLeave;
  useEffect(() => {
    const check = (e: PointerEvent) => {
      if (!deferred.current) return;
      const inside = !!ref.current?.contains(e.target as Node);
      if (inside) {
        deferred.current = false;
        return;
      }
      // a click elsewhere ends it at once; a mere move waits for the palette to close
      if (e.type === 'pointermove' && ref.current?.querySelector('.qe-palette')) return;
      deferred.current = false;
      leaveRef.current();
    };
    window.addEventListener('pointermove', check, true);
    window.addEventListener('pointerdown', check, true);
    return () => {
      window.removeEventListener('pointermove', check, true);
      window.removeEventListener('pointerdown', check, true);
    };
  }, []);
  const leave = () => {
    if (ref.current?.querySelector('.qe-palette')) deferred.current = true;
    else onLeave();
  };

  const more = () => {
    select([id]);
    setState({ rightPanel: true });
  };

  return (
    <div
      className="hover-edit"
      ref={ref}
      style={pos ? { left: pos.left, top: pos.top } : { left: -9999, top: -9999 }}
      onPointerDown={(e) => e.stopPropagation()}
      onPointerMove={(e) => e.stopPropagation()}
      onPointerUp={(e) => e.stopPropagation()}
      onPointerEnter={() => {
        deferred.current = false;
        onEnter();
      }}
      onPointerLeave={leave}
      role="toolbar"
      aria-label={`${name} quick style`}
    >
      <span className="he-name">{name}</span>
      <span className="he-divider" />
      {colour.map((c) => (
        <QuickColor key={c.title} value={c.value} title={c.title} kind={c.kind} onChange={(v) => set(c.patch(v))} />
      ))}
      {dash && <QuickDash value={dash} noun={noun} onChange={(d) => set({ dash: d })} />}
      {emphasis.length > 0 && (
        <span className="qe-group">
          {emphasis.map((e) => (
            <QuickToggle key={e.key} on={e.on} title={e.title} className={e.key} onChange={(v) => set({ [e.key]: v })}>
              {e.glyph}
            </QuickToggle>
          ))}
        </span>
      )}
      {sizes.map((s) => (
        <QuickNumber key={s.title} value={s.value} min={s.min} max={s.max} step={s.step} title={s.title} suffix={s.suffix} icon={s.icon} onChange={s.set} />
      ))}
      <span className="he-divider" />
      <button type="button" className="qe-btn qe-more" title="All settings (selects it and opens the side panel)" aria-label="All settings" onClick={more}>
        ⋯
      </button>
    </div>
  );
}
