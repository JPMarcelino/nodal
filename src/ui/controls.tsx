import { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore, type CSSProperties, type ReactNode } from 'react';
import { ChevronRight, MoreHorizontal, Pipette } from 'lucide-react';
import { createPortal } from 'react-dom';
import { keysFor, prettyKey } from '../store/commands';
import { readOnly, useStore } from '../store/store';

/** Pure black is the theme-aware "ink" (black on paper, cream on the dark theme). */
export const INK = '#000000';
const isInk = (c: string) => /^#(000|000000)$/i.test(c);
/** What a swatch paints: ink follows the theme, anything else is literal. */
export const swatchBg = (c: string) => (isInk(c) ? 'var(--ink)' : c);
export const swatchTitle = (c: string) => (isInk(c) ? 'Ink (follows the theme)' : c);

export const SWATCHES = ['#000000', '#3ddc97', '#7aa2f7', '#bb9af7', '#f7768e', '#ff9e64', '#e0af68', '#9ece6a', '#2ac3de', '#c0caf5', '#565f89', '#1f2433', '#ffffff'];

export function Field({ label, children, hint, wide }: { label: string; children: ReactNode; hint?: string; wide?: boolean }) {
  return (
    <label className={wide ? 'field wide' : 'field'} title={hint}>
      <span className="field-label">{label}</span>
      <span className="field-control">{children}</span>
    </label>
  );
}

/** Text input that commits on blur / Enter so typing doesn't flood undo history. */
export function TextInput({
  value,
  onChange,
  placeholder,
  focusKey,
  multiline,
  mono,
  math,
}: {
  value: string;
  onChange: (v: string) => void;
  placeholder?: string;
  focusKey?: string;
  multiline?: boolean;
  mono?: boolean;
  /** Takes equations (Alt+= opens the math zone). */
  math?: boolean;
}) {
  const [v, setV] = useState(value);
  // Esc reverts the draft; the blur it triggers must not commit anything
  const cancelled = useRef(false);
  useEffect(() => setV(value), [value]);
  // reads the field itself, not the render's `v`: a value written right before the blur (the equation zone does) is still current there
  const commit = (raw: string) => raw !== value && onChange(raw);
  const onKeyDown = (e: React.KeyboardEvent<HTMLInputElement | HTMLTextAreaElement>) => {
    const el = e.currentTarget;
    if (e.key === 'Enter' && !(multiline && e.shiftKey)) {
      // Enter finishes (like the canvas editors); Shift+Enter starts a new line. The blur commits, once.
      e.preventDefault();
      el.blur();
    } else if (e.key === 'Escape') {
      cancelled.current = true;
      setV(value);
      el.blur();
    }
  };
  const onBlur = (e: React.FocusEvent<HTMLInputElement | HTMLTextAreaElement>) => {
    if (cancelled.current) {
      cancelled.current = false;
      return;
    }
    commit(e.currentTarget.value);
  };
  if (multiline)
    return (
      <textarea
        className={mono ? 'input mono' : 'input'}
        value={v}
        rows={3}
        placeholder={placeholder}
        data-math={math || undefined}
        onChange={(e) => setV(e.target.value)}
        onFocus={() => (cancelled.current = false)}
        onBlur={onBlur}
        onKeyDown={onKeyDown}
      />
    );
  return (
    <input
      className={mono ? 'input mono' : 'input'}
      value={v}
      placeholder={placeholder}
      data-focus={focusKey}
      data-math={math || undefined}
      onChange={(e) => setV(e.target.value)}
      onFocus={() => (cancelled.current = false)}
      onBlur={onBlur}
      onKeyDown={onKeyDown}
    />
  );
}

export function NumberInput({
  value,
  onChange,
  min,
  max,
  step = 1,
  suffix,
}: {
  value: number;
  onChange: (v: number) => void;
  min?: number;
  max?: number;
  step?: number;
  suffix?: string;
}) {
  const fmt = (n: number) => String(+n.toFixed(2));
  const [v, setV] = useState(fmt(value));
  // Esc reverts the draft; the blur it triggers must not commit anything
  const cancelled = useRef(false);
  useEffect(() => setV(fmt(value)), [value]);
  const commit = (raw = v) => {
    // untouched: keep the exact value (the box only shows it to two decimals)
    if (raw === fmt(value)) return;
    let n = parseFloat(raw);
    if (!Number.isFinite(n)) return setV(fmt(value));
    if (min !== undefined) n = Math.max(min, n);
    if (max !== undefined) n = Math.min(max, n);
    if (n !== value) onChange(n);
    else setV(fmt(value));
  };
  return (
    <span className="number-input">
      <input
        className="input"
        value={v}
        inputMode="decimal"
        onChange={(e) => setV(e.target.value)}
        onFocus={() => (cancelled.current = false)}
        onBlur={() => !cancelled.current && commit()}
        onKeyDown={(e) => {
          if (e.key === 'Enter') commit();
          if (e.key === 'Escape') {
            cancelled.current = true;
            setV(fmt(value));
            (e.target as HTMLElement).blur();
          }
          if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
            e.preventDefault();
            const base = parseFloat(v);
            const n = (Number.isFinite(base) ? base : value) + (e.key === 'ArrowUp' ? step : -step) * (e.shiftKey ? 10 : 1);
            setV(fmt(n));
            commit(String(n));
          }
        }}
      />
      {suffix && <span className="suffix">{suffix}</span>}
    </span>
  );
}

export function Slider({ value, onChange, min, max, step = 0.01 }: { value: number; onChange: (v: number) => void; min: number; max: number; step?: number }) {
  const [v, setV] = useState(value);
  useEffect(() => setV(value), [value]);
  // the thumb follows the pointer live; the document is written once, when the drag (or key press) ends
  const commit = (n: number) => (n !== value ? onChange(n) : setV(value));
  return (
    <input
      type="range"
      className="slider"
      min={min}
      max={max}
      step={step}
      value={v}
      onChange={(e) => setV(+e.target.value)}
      onPointerUp={(e) => commit(+e.currentTarget.value)}
      onPointerCancel={() => setV(value)}
      onKeyUp={(e) => commit(+e.currentTarget.value)}
      onBlur={(e) => commit(+e.currentTarget.value)}
    />
  );
}

/** The browser's screen colour picker (Chromium, Edge / WebView2); absent in Firefox, Safari and WebKitGTK. */
interface EyeDropperApi {
  open(opts?: { signal?: AbortSignal }): Promise<{ sRGBHex: string }>;
}
type EyeDropperCtor = new () => EyeDropperApi;

/** Whether this browser can pick a colour from anywhere on the screen. */
export const hasEyeDropper = () => typeof window !== 'undefined' && 'EyeDropper' in window;

/**
 * Picks a colour from the screen. Resolves with a lowercase #rrggbb, or null
 * when the user cancels (Esc) or the picker isn't available.
 */
export async function pickScreenColour(): Promise<string | null> {
  if (!hasEyeDropper()) return null;
  try {
    const Ctor = (window as unknown as { EyeDropper: EyeDropperCtor }).EyeDropper;
    const { sRGBHex } = await new Ctor().open();
    return toHex(sRGBHex);
  } catch {
    // AbortError: the user pressed Esc. Nothing to say.
    return null;
  }
}

/** #rrggbb from the picker's result (some engines give rgb()/rgba()). */
function toHex(c: string): string | null {
  const v = c.trim().toLowerCase();
  if (/^#[0-9a-f]{6}$/.test(v)) return v;
  const m = v.match(/^rgba?\(\s*(\d+)[\s,]+(\d+)[\s,]+(\d+)/);
  if (!m) return null;
  return `#${[m[1], m[2], m[3]].map((n) => Math.min(255, +n).toString(16).padStart(2, '0')).join('')}`;
}

/** A swatch-sized button that picks a colour from the screen; renders nothing where the browser can't. */
export function EyedropperButton({ onPick, onBefore }: { onPick: (hex: string) => void; onBefore?: () => void }) {
  if (!hasEyeDropper()) return null;
  return (
    <button
      type="button"
      className="swatch eyedropper"
      title="Pick a colour from the screen"
      aria-label="Pick a colour from the screen"
      onClick={async () => {
        onBefore?.();
        const c = await pickScreenColour();
        if (c) onPick(c);
      }}
    >
      <Pipette size={13} />
    </button>
  );
}

/**
 * The OS colour picker. Dragging inside it fires an `input` event per frame; only the
 * final colour (the native `change`, or closing the popover) is written, as one undo step.
 */
export function NativeColor({ value, onCommit }: { value: string; onCommit: (c: string) => void }) {
  const [draft, setDraft] = useState(value);
  const ref = useRef<HTMLInputElement>(null);
  const pending = useRef<string | null>(null);
  const commitRef = useRef(onCommit);
  commitRef.current = onCommit;
  useEffect(() => setDraft(value), [value]);
  useEffect(() => {
    const el = ref.current;
    const flush = () => {
      if (pending.current === null) return;
      const c = pending.current;
      pending.current = null;
      commitRef.current(c);
    };
    el?.addEventListener('change', flush);
    return () => {
      el?.removeEventListener('change', flush);
      flush();
    };
  }, []);
  return (
    <input
      ref={ref}
      type="color"
      value={draft}
      onChange={(e) => {
        pending.current = e.target.value;
        setDraft(e.target.value);
      }}
    />
  );
}

export function ColorInput({
  value,
  onChange,
  allowNone,
  mixed,
  noneTitle = 'Automatic',
}: {
  value: string;
  onChange: (v: string) => void;
  allowNone?: boolean;
  /** The selection has several colours: show none of them. */
  mixed?: boolean;
  /** What "no colour" means here, e.g. "No fill". */
  noneTitle?: string;
}) {
  const [open, setOpen] = useState(false);
  const [rev, setRev] = useState(0);
  const isNone = !mixed && (!value || value === 'none');
  const ref = useRef<HTMLSpanElement>(null);
  const popRef = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState<CSSProperties>({ visibility: 'hidden' });
  // close when clicking anywhere outside the picker (the field or the portalled popover)
  useEffect(() => {
    if (!open) return;
    const away = (e: PointerEvent) => {
      const t = e.target as Node;
      if (!ref.current?.contains(t) && !popRef.current?.contains(t)) setOpen(false);
    };
    // Esc closes only the palette, not whatever the canvas would do with it
    const esc = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      e.preventDefault();
      e.stopPropagation();
      setOpen(false);
    };
    window.addEventListener('pointerdown', away, true);
    window.addEventListener('keydown', esc, true);
    return () => {
      window.removeEventListener('pointerdown', away, true);
      window.removeEventListener('keydown', esc, true);
    };
  }, [open]);
  // the popover is portalled so panels can't clip it; keep it inside the viewport,
  // flipping above the field when there's no room below
  useLayoutEffect(() => {
    if (!open) return;
    const place = () => {
      const a = ref.current?.getBoundingClientRect();
      const p = popRef.current;
      if (!a || !p) return;
      const m = 8;
      const width = Math.min(Math.max(a.width, 212), window.innerWidth - 2 * m);
      p.style.width = `${width}px`;
      const h = p.offsetHeight;
      let top = a.bottom + 6;
      if (top + h > window.innerHeight - m && a.top - 6 - h >= m) top = a.top - 6 - h;
      top = Math.max(m, Math.min(top, window.innerHeight - m - h));
      const left = Math.max(m, Math.min(a.left, window.innerWidth - m - width));
      setPos({ top, left, width });
    };
    place();
    window.addEventListener('resize', place);
    window.addEventListener('scroll', place, true);
    return () => {
      window.removeEventListener('resize', place);
      window.removeEventListener('scroll', place, true);
      setPos({ visibility: 'hidden' });
    };
  }, [open]);
  return (
    <span className="color-input" ref={ref}>
      <button
        type="button"
        className={mixed ? 'swatch mixed' : isNone ? 'swatch none' : 'swatch'}
        style={{ background: isNone || mixed ? undefined : swatchBg(value) }}
        title={mixed ? 'Mixed colours' : isNone ? noneTitle : swatchTitle(value)}
        aria-expanded={open}
        onClick={() => setOpen(!open)}
      />
      <TextInput
        key={`${rev}${mixed ? 'm' : ''}`}
        value={mixed || isNone ? '' : isInk(value) ? 'ink' : value}
        onChange={(raw) => {
          const v = raw.trim();
          if (!v) return onChange(allowNone ? '' : value);
          if (v.toLowerCase() === 'ink') return onChange(INK);
          // a bare hex without '#' is still meant as a colour; anything unreadable keeps the old one
          const c = /^[0-9a-f]{3}([0-9a-f]{3})?$/i.test(v) ? `#${v}` : v;
          if (CSS.supports('color', c)) onChange(c.toLowerCase());
          else setRev((r) => r + 1);
        }}
        placeholder={mixed ? 'mixed' : allowNone ? (noneTitle === 'Automatic' ? 'auto' : noneTitle.toLowerCase()) : ''}
        mono
      />
      {open &&
        createPortal(
          <div className="swatch-pop" ref={popRef} style={pos}>
            {allowNone && (
              <button
                className={isNone ? 'swatch none picked' : 'swatch none'}
                title={noneTitle}
                aria-label={noneTitle}
                onClick={() => {
                  onChange('');
                  setOpen(false);
                }}
              />
            )}
            {SWATCHES.map((c) => (
              <button
                key={c}
                className={!mixed && value.toLowerCase() === c ? 'swatch picked' : 'swatch'}
                style={{ background: swatchBg(c) }}
                title={swatchTitle(c)}
                aria-label={swatchTitle(c)}
                onClick={() => {
                  onChange(c);
                  setOpen(false);
                }}
              />
            ))}
            <label className="swatch custom" title="Custom colour">
              +
              <NativeColor value={/^#[0-9a-f]{6}/i.test(value) ? value.slice(0, 7) : '#7aa2f7'} onCommit={onChange} />
            </label>
            {/* closes first, so the popover isn't in the way of what you pick */}
            <EyedropperButton onBefore={() => setOpen(false)} onPick={onChange} />
          </div>,
          document.body,
        )}
    </span>
  );
}

export function Segmented<T extends string | number>({
  value,
  options,
  onChange,
  className,
}: {
  value: T;
  options: { value: T; label: ReactNode; title?: string }[];
  onChange: (v: T) => void;
  className?: string;
}) {
  return (
    <span className={className ? `segmented ${className}` : 'segmented'}>
      {options.map((o) => (
        <button key={String(o.value)} type="button" title={o.title ?? (typeof o.label === 'string' ? o.label : undefined)} className={o.value === value ? 'active' : ''} onClick={() => onChange(o.value)}>
          {o.label}
        </button>
      ))}
    </span>
  );
}

export function Toggle({ checked, onChange, label, disabled }: { checked: boolean; onChange: (v: boolean) => void; label?: string; disabled?: boolean }) {
  return (
    <button type="button" className={checked ? 'toggle on' : 'toggle'} disabled={disabled} style={disabled ? { opacity: 0.45 } : undefined} onClick={() => onChange(!checked)} aria-pressed={checked}>
      <span className="knob" />
      {label && <span className="toggle-label">{label}</span>}
    </button>
  );
}

export function Kbd({ combo }: { combo: string }) {
  return <kbd>{prettyKey(combo)}</kbd>;
}

export function shortcutHint(id: string) {
  const k = keysFor(id)[0];
  return k ? ` (${prettyKey(k)})` : '';
}

/* Open / closed state of inspector sections and "more options" folds, remembered across sessions. */
const FOLD_KEY = 'nodal.folds';
let folds: Record<string, boolean> = (() => {
  try {
    return JSON.parse(localStorage.getItem(FOLD_KEY) ?? '{}') ?? {};
  } catch {
    return {};
  }
})();
const foldListeners = new Set<() => void>();
export function setFolds(patch: Record<string, boolean>) {
  folds = { ...folds, ...patch };
  try {
    localStorage.setItem(FOLD_KEY, JSON.stringify(folds));
  } catch {
    /* storage full or blocked: keep it for this session */
  }
  foldListeners.forEach((f) => f());
}
/** A fold (open / closed) that is remembered across sessions. */
export function useFold(id: string, defaultOpen: boolean): [boolean, (open: boolean) => void] {
  const open = useSyncExternalStore(
    (f) => (foldListeners.add(f), () => void foldListeners.delete(f)),
    () => folds[id] ?? defaultOpen,
  );
  return [open, (v) => setFolds({ [id]: v })];
}

/** One entry of an overflow (⋯) menu. */
export interface MenuItem {
  label: string;
  onClick: () => void;
  disabled?: boolean;
  hint?: string;
  /** Draws a line above this entry. */
  divider?: boolean;
  /** Still offered while the circuit is read-only (it changes nothing in it). */
  view?: boolean;
}

/**
 * A ⋯ button with a short list of actions: where the less frequent buttons of
 * a section live, so they don't take a full row each.
 */
export function OverflowMenu({ items, title = 'More actions' }: { items: (MenuItem | false | null | undefined)[]; title?: string }) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLSpanElement>(null);
  const popRef = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState<CSSProperties>({ visibility: 'hidden' });
  useEffect(() => {
    if (!open) return;
    const away = (e: PointerEvent) => {
      const t = e.target as Node;
      if (!ref.current?.contains(t) && !popRef.current?.contains(t)) setOpen(false);
    };
    // Esc closes only this menu, not whatever the canvas would do with it (deselect)
    const esc = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      e.preventDefault();
      e.stopPropagation();
      setOpen(false);
    };
    window.addEventListener('pointerdown', away, true);
    window.addEventListener('keydown', esc, true);
    return () => {
      window.removeEventListener('pointerdown', away, true);
      window.removeEventListener('keydown', esc, true);
    };
  }, [open]);
  // portalled to the body (the scrolling inspector would clip it), right-aligned under the button, flipped above when short of room
  useLayoutEffect(() => {
    if (!open) return;
    const place = () => {
      const a = ref.current?.getBoundingClientRect();
      const p = popRef.current;
      if (!a || !p) return;
      const m = 8;
      const w = p.offsetWidth;
      const h = p.offsetHeight;
      let top = a.bottom + 4;
      if (top + h > window.innerHeight - m && a.top - 4 - h >= m) top = a.top - 4 - h;
      top = Math.max(m, Math.min(top, window.innerHeight - m - h));
      const left = Math.max(m, Math.min(a.right - w, window.innerWidth - m - w));
      setPos({ top, left });
    };
    place();
    window.addEventListener('resize', place);
    window.addEventListener('scroll', place, true);
    return () => {
      window.removeEventListener('resize', place);
      window.removeEventListener('scroll', place, true);
      setPos({ visibility: 'hidden' });
    };
  }, [open]);
  const ro = useStore(readOnly);
  const list = (items.filter(Boolean) as MenuItem[]).filter((m) => !ro || m.view);
  if (!list.length) return null;
  return (
    <span className="overflow" ref={ref}>
      <button type="button" className={open ? 'icon-btn overflow-btn open' : 'icon-btn overflow-btn'} title={title} aria-label={title} aria-haspopup="menu" aria-expanded={open} onClick={() => setOpen((o) => !o)}>
        <MoreHorizontal size={14} />
      </button>
      {open &&
        createPortal(
          <div className="overflow-menu" role="menu" ref={popRef} style={pos}>
            {list.map((m) => (
              <button
                key={m.label}
                type="button"
                role="menuitem"
                className={m.divider ? 'overflow-item divided' : 'overflow-item'}
                disabled={m.disabled}
                title={m.hint}
                onClick={() => {
                  setOpen(false);
                  m.onClick();
                }}
              >
                {m.label}
              </button>
            ))}
          </div>,
          document.body,
        )}
    </span>
  );
}

export function Section({
  title,
  children,
  actions,
  menu,
  id = title.replace(/\s*\(.*\)$/, ''),
  defaultOpen = false,
  summary,
}: {
  title: string;
  children: ReactNode;
  actions?: ReactNode;
  /** Key the open state is remembered under (default: the title without a "(count)"). */
  id?: string;
  defaultOpen?: boolean;
  /** Short state shown in the header while folded, e.g. "A4 · landscape". */
  summary?: ReactNode;
  /** Less frequent actions, behind a ⋯ button that stays in the header even while folded. */
  menu?: (MenuItem | false | null | undefined)[];
}) {
  const [open, setOpen] = useFold(`s:${id}`, defaultOpen);
  return (
    <section className={open ? 'section' : 'section folded'} data-section={id} data-title={title}>
      <header className="section-head">
        <button type="button" className="section-toggle" aria-expanded={open} onClick={() => setOpen(!open)} title={open ? 'Fold this section' : 'Show this section'}>
          <ChevronRight size={13} className="section-chevron" />
          <span className="section-title">{title}</span>
          {!open && summary && <span className="section-summary">{summary}</span>}
        </button>
        {open && actions}
        {menu && <OverflowMenu items={menu} title={`${title} actions`} />}
      </header>
      {open && <div className="section-body">{children}</div>}
    </section>
  );
}

/** Less-used options of a section, folded away behind a "More options" row. */
export function More({ id, children, label = 'More options', count }: { id: string; children: ReactNode; label?: string; count?: number }) {
  const [open, setOpen] = useFold(`m:${id}`, false);
  return (
    <>
      <button type="button" className={open ? 'more-toggle open' : 'more-toggle'} aria-expanded={open} onClick={() => setOpen(!open)}>
        <ChevronRight size={12} className="section-chevron" />
        {open ? 'Fewer options' : label}
        {!open && !!count && <span className="more-count" title={`${count} changed from the default`}>{count}</span>}
      </button>
      {open && <div className="more-body">{children}</div>}
    </>
  );
}
