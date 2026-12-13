import { Boxes, ChevronDown, ChevronRight, Eye, EyeOff, Filter, History, Lock, LockOpen, Pencil, Plus, Search, Star, Trash2, X } from 'lucide-react';
import { openSymbolEditor } from '../store/symbolSession';
import { useEffect, useMemo, useRef, useState, type CSSProperties } from 'react';
import { shortcutHint, useFold } from './controls';
import { keysFor, prettyKey } from '../store/commands';
import { drawOrderCached } from '../model/doc';
import { computeNets } from '../model/netlist';
import { viewDoc } from '../model/pages';
import { reorderItem } from '../model/ops';
import { getSymbol, instanceSymbol, librarySymbols, usedSymbols, variantDefs } from '../model/registry';
import { CATEGORY_ORDER } from '../model/symbols';
import type { CircuitDoc, Item, SymbolDef } from '../model/types';
import { SymbolPreview } from '../canvas/SymbolGraphic';
import { PresetShape } from '../canvas/PresetShape';
import { PRESET_CATEGORIES, SHAPE_PRESETS, searchPresets, type ShapePreset } from '../model/shapePresets';
import { isPathShape } from '../model/path';
import * as A from '../store/actions';
import { S, mutate, readOnly, removeSymbolFromLibrary, select, set, toast, toggleFavorite, useStore, useViewDoc } from '../store/store';
import { CheckPanel, useErcIssues } from './CheckPanel';
import { confirmDelete } from './Ask';
import { HistoryPanel } from './HistoryPanel';
import { NetsPanel } from './NetsPanel';
import { SymbolPopup, anchorOf, type SymbolPopupState } from './SymbolHover';
import { PanelResizer, usePanelWidth } from './PanelResizer';
import { useSettledDoc } from './useSettledDoc';
import { libraryDrag } from './dragState';
import { KicadBrowser, KicadResults, useKicadEpoch, useRestoreKicad } from './KicadLibrary';

export function Tile({ def }: { def: SymbolDef }) {
  const fav = useStore((s) => s.favorites.includes(def.id));
  const placing = useStore((s) => s.placing?.symbol === def.id);
  const docSymbols = useStore((s) => s.doc.symbols);
  const variants = useMemo(() => variantDefs({ symbols: docSymbols }, def), [def, docSymbols]);
  const [pop, setPop] = useState<SymbolPopupState | null>(null);
  // the hover preview and the click-to-pin each have their own timer: leaving the tile cancels the preview, never a click
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const pinTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const closeTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

  const clearTimer = () => clearTimeout(timer.current);
  const clearPin = () => clearTimeout(pinTimer.current);
  // grace period so the pointer can travel from the tile into the popup
  const clearClose = () => clearTimeout(closeTimer.current);
  const scheduleClose = () => {
    clearClose();
    closeTimer.current = setTimeout(() => setPop((p) => (p && !p.pinned ? null : p)), 180);
  };
  useEffect(() => () => (clearTimer(), clearPin(), clearClose()), []);

  // a pinned picker also closes on Esc
  useEffect(() => {
    if (!pop?.pinned) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      e.preventDefault();
      e.stopPropagation();
      setPop(null);
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [pop?.pinned]);

  const place = (d: SymbolDef) => {
    setPop(null);
    A.startPlacing(d.id);
  };

  return (
    <>
      <div
        className={placing ? 'tile active' : 'tile'}
        draggable
        onDragStart={(e) => {
          setPop(null);
          e.dataTransfer.setData('application/x-nodal-symbol', def.id);
          e.dataTransfer.effectAllowed = 'copy';
          libraryDrag.symbol = def.id;
        }}
        onDragEnd={() => (libraryDrag.symbol = null)}
        onMouseEnter={(e) => {
          clearClose();
          if (pop) return;
          const el = e.currentTarget;
          clearTimer();
          timer.current = setTimeout(() => setPop({ def, variants, anchor: anchorOf(el), pinned: false }), 140);
        }}
        onMouseLeave={() => {
          clearTimer();
          scheduleClose();
        }}
        onClick={(e) => {
          clearTimer();
          clearClose();
          clearPin();
          if (!variants.length) return A.startPlacing(def.id);
          const anchor = anchorOf(e.currentTarget);
          // pinning puts a backdrop over the tile, which would swallow the second click of a
          // double-click (place at centre): wait out the double-click before pinning
          if (e.detail > 1) return;
          pinTimer.current = setTimeout(() => setPop((p) => (p?.pinned ? null : { def, variants, anchor, pinned: true })), 250);
        }}
        onDoubleClick={(e) => {
          e.stopPropagation();
          clearTimer();
          clearPin();
          setPop(null);
          set({ placing: null });
          A.placeAtCenter(def.id);
        }}
        // the hover card says all this; the name stays for screen readers
        aria-label={`${def.name}${def.value ? ` — ${def.value}` : ''}`}
      >
        <SymbolPreview def={def} size={44} />
        <span className="tile-name">{def.name}</span>
        {variants.length > 0 && (
          <span className="tile-types">
            <Boxes size={9} />
            {variants.length + 1}
          </span>
        )}
      <button
        className={fav ? 'tile-fav on' : 'tile-fav'}
        onClick={(e) => {
          e.stopPropagation();
          toggleFavorite(def.id);
        }}
        title={fav ? 'Remove from favourites' : 'Add to favourites'}
      >
        <Star size={11} fill={fav ? 'currentColor' : 'none'} />
      </button>
      {def.custom && (
        <span className="tile-actions">
          <button
            title="Edit symbol"
            onClick={(e) => {
              e.stopPropagation();
              openSymbolEditor({ editing: def.id });
            }}
          >
            <Pencil size={11} />
          </button>
          <button
            title="Delete from my library"
            onClick={async (e) => {
              e.stopPropagation();
              if (!(await confirmDelete(`Delete “${def.name}” from your library?`, 'Circuits that use it keep their own copy.'))) return;
              const { inUse } = removeSymbolFromLibrary(def.id);
              toast(
                inUse
                  ? `Deleted from My symbols. ${inUse} part${inUse > 1 ? 's' : ''} in this circuit still use${inUse > 1 ? '' : 's'} it, so it stays listed here until ${inUse > 1 ? 'they are' : 'it is'} removed.`
                  : `Deleted “${def.name}”`,
                inUse ? 'info' : 'success',
              );
            }}
          >
            <Trash2 size={11} />
          </button>
        </span>
      )}
      </div>
      {pop && <SymbolPopup {...pop} onPick={place} onClose={() => setPop(null)} onEnter={clearClose} />}
    </>
  );
}

/** A library shape: click to arm it for drawing, drag onto the canvas, double-click to drop it in the view centre. */
function ShapeTile({ preset }: { preset: ShapePreset }) {
  const armed = useStore((s) => s.shapePreset === preset.id);
  return (
    <div
      className={armed ? 'tile active' : 'tile'}
      draggable
      onDragStart={(e) => {
        e.dataTransfer.setData('application/x-nodal-shape', preset.id);
        e.dataTransfer.effectAllowed = 'copy';
      }}
      onClick={() => A.armShape(preset.id)}
      onDoubleClick={(e) => {
        e.stopPropagation();
        A.setTool('select');
        const { view, canvasSize } = S();
        A.addPresetShape(preset.id, { x: (canvasSize.w / 2 - view.x) / view.zoom, y: (canvasSize.h / 2 - view.y) / view.zoom });
      }}
      title={`${preset.name}\nClick, then click or drag on the canvas (Shift keeps it square) · drag it over · double-click to drop in view centre`}
    >
      <svg width={44} height={44} viewBox="0 0 44 44" className="shape-glyph">
        <PresetShape preset={preset} x={6} y={preset.square ? 6 : 10} w={32} h={preset.square ? 32 : 24} fill="none" stroke="currentColor" strokeWidth={1.5} strokeLinejoin="round" />
      </svg>
      <span className="tile-name">{preset.name}</span>
    </div>
  );
}

function ShapeCategory({ name, presets, defaultOpen = false }: { name: string; presets: ShapePreset[]; defaultOpen?: boolean }) {
  const [open, setOpen] = useFold(`lib:${name}`, defaultOpen);
  if (!presets.length) return null;
  return (
    <div className="lib-cat">
      <button className="lib-cat-head" onClick={() => setOpen(!open)}>
        {open ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
        <span>{name}</span>
        <span className="count">{presets.length}</span>
      </button>
      {open && (
        <div className="tiles">
          {presets.map((p) => (
            <ShapeTile key={p.id} preset={p} />
          ))}
        </div>
      )}
    </div>
  );
}

function Category({ name, defs, defaultOpen = true }: { name: string; defs: SymbolDef[]; defaultOpen?: boolean }) {
  const [open, setOpen] = useFold(`lib:${name}`, defaultOpen);
  if (!defs.length) return null;
  return (
    <div className="lib-cat">
      <button className="lib-cat-head" onClick={() => setOpen(!open)}>
        {open ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
        <span>{name}</span>
        <span className="count">{defs.length}</span>
      </button>
      {open && (
        <div className="tiles">
          {defs.map((d) => (
            <Tile key={d.id} def={d} />
          ))}
        </div>
      )}
    </div>
  );
}

function score(def: SymbolDef, q: string, extra = '') {
  const name = def.name.toLowerCase();
  if (name === q) return 100;
  if (name.startsWith(q)) return 80;
  if (name.includes(q)) return 60;
  if (def.id.includes(q)) return 50;
  if (def.prefix.toLowerCase() === q) return 45;
  if ((def.keywords ?? '').toLowerCase().includes(q)) return 40;
  if (extra.includes(q)) return 34;
  if (def.category.toLowerCase().includes(q)) return 20;
  return 0;
}

const usedKeyMemo = new WeakMap<object, { symbols: object; key: string }>();
/** The circuit's own symbols that parts use, as a string that only changes when that set does. */
function usedDocSymbolsKey(doc: Pick<CircuitDoc, 'symbols' | 'items'>): string {
  const hit = usedKeyMemo.get(doc.items);
  if (hit && hit.symbols === doc.symbols) return hit.key;
  const used = usedSymbols(doc);
  const key = Object.keys(doc.symbols).filter((id) => used.has(id)).sort().join('|');
  usedKeyMemo.set(doc.items, { symbols: doc.symbols, key });
  return key;
}

function Library() {
  const [q, setQ] = useState('');
  useStore((s) => s.prefs.keymap);
  const searchKey = prettyKey(keysFor('view.search')[0] ?? '');
  const favorites = useStore((s) => s.favorites);
  const recent = useStore((s) => s.recent);
  const docSymbols = useStore((s) => s.doc.symbols);
  const userLibrary = useStore((s) => s.userLibrary);
  // which of the circuit's own symbols are in use, as a key: the items change on every frame of a
  // drag, and re-listing (and re-rendering) the whole library for that made dragging stutter
  const usedKey = useStore((s) => usedDocSymbolsKey(s.doc));
  const all = useMemo(() => librarySymbols({ symbols: docSymbols, items: S().doc.items }), [docSymbols, usedKey, userLibrary]);
  const extras = useMemo(() => {
    const m = new Map<string, string>();
    for (const d of all) {
      m.set(
        d.id,
        variantDefs({ symbols: docSymbols }, d)
          .map((v) => `${v.name} ${v.variantName ?? ''} ${v.keywords ?? ''}`)
          .join(' ')
          .toLowerCase(),
      );
    }
    return m;
  }, [all, docSymbols]);
  const query = q.trim().toLowerCase();
  const results = useMemo(() => {
    if (!query) return [];
    const words = query.split(/\s+/);
    return all
      .map((d) => ({ d, s: words.reduce((acc, w) => (acc < 0 ? acc : score(d, w, extras.get(d.id) ?? '') || -1), 0) }))
      .filter((r) => r.s > 0)
      .sort((a, b) => b.s - a.s)
      .map((r) => r.d);
  }, [all, query, extras]);
  const shapeResults = useMemo(() => searchPresets(query), [query]);
  // KiCad parts kept in favourites and recently used are fetched again after a reload
  useKicadEpoch();
  useRestoreKicad(useMemo(() => [...favorites, ...recent], [favorites, recent]));
  const lookup = (id: string) => getSymbol(S().doc, id);
  const byCat = useMemo(() => {
    const m = new Map<string, SymbolDef[]>();
    for (const d of all) if (d.category !== 'My symbols') m.set(d.category, [...(m.get(d.category) ?? []), d]);
    return m;
  }, [all]);
  const mine = all.filter((d) => d.custom);
  return (
    <div className="library">
      <div className="search">
        <Search size={14} />
        <input
          id="library-search"
          placeholder={`Search ${all.length + SHAPE_PRESETS.length} parts & shapes`}
          value={q}
          onChange={(e) => setQ(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Escape') {
              setQ('');
              (e.target as HTMLElement).blur();
            }
            if (e.key === 'Enter' && (results[0] || shapeResults[0])) {
              if (results[0]) A.startPlacing(results[0].id);
              else A.armShape(shapeResults[0].id);
              (e.target as HTMLElement).blur();
            }
          }}
        />
        {q ? (
          <button className="clear" onClick={() => setQ('')} aria-label="Clear search">
            <X size={13} />
          </button>
        ) : (
          searchKey && <kbd className="search-key">{searchKey}</kbd>
        )}
      </div>
      <div className="lib-scroll">
        {query ? (
          <>
            {results.length || shapeResults.length ? (
              <div className="tiles">
                {results.map((d) => (
                  <Tile key={d.id} def={d} />
                ))}
                {shapeResults.map((p) => (
                  <ShapeTile key={p.id} preset={p} />
                ))}
              </div>
            ) : (
              <div className="empty-note">
                No built-in symbol or shape matches “{q}”.
                <button className="link-btn" onClick={() => openSymbolEditor()}>
                  Create one →
                </button>
              </div>
            )}
            <KicadResults query={query} />
          </>
        ) : (
          <>
            <Category name="Favourites" defs={favorites.map(lookup).filter((d) => d.id !== '__missing')} />
            <Category name="Recently used" defs={recent.map(lookup).filter((d) => d.id !== '__missing')} />
            <div className="lib-cat">
              <div className="lib-cat-head static">
                <span>My symbols</span>
                <span className="count">{mine.length}</span>
                <button className="mini-btn" onClick={() => openSymbolEditor()} title={`Create a new symbol${shortcutHint('symbols.new')}`}>
                  <Plus size={12} /> New
                </button>
              </div>
              {mine.length ? (
                <div className="tiles">
                  {mine.map((d) => (
                    <Tile key={d.id} def={d} />
                  ))}
                </div>
              ) : (
                <div className="empty-note small">Draw your own parts, or duplicate any built-in symbol and tweak it.</div>
              )}
            </div>
            {CATEGORY_ORDER.map((c) => (
              <Category key={c} name={c} defs={byCat.get(c) ?? []} defaultOpen={c === 'Passive' || c === 'Semiconductors' || c === 'Power & Sources'} />
            ))}
            <KicadBrowser />
            {PRESET_CATEGORIES.map((c) => (
              <ShapeCategory key={c.id} name={c.label} presets={SHAPE_PRESETS.filter((p) => p.category === c.id)} />
            ))}
          </>
        )}
      </div>
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* Layers                                                              */
/* ------------------------------------------------------------------ */

function itemLabel(doc: CircuitDoc, it: Item, netName?: string): string {
  switch (it.type) {
    case 'component': {
      const def = instanceSymbol(doc, it);
      return `${def.valueIsLabel ? it.value : it.ref} · ${def.name}`;
    }
    case 'wire':
      return `Wire · ${netName ?? 'net?'}${it.label && it.label !== netName ? ` “${it.label}”` : ''}`;
    case 'junction':
      return 'Junction';
    case 'shape':
      if (it.kind === 'callout') return `Callout ${it.step ?? ''}${it.text ? ` “${it.text.split('\n')[0].slice(0, 24)}”` : ''}`;
      {
        const name = it.kind === 'polygon' && isPathShape(it) ? 'Path' : kindName(it.kind);
        return it.text ? `${name} “${it.text.split('\n')[0].slice(0, 24)}”` : name;
      }
  }
}

const kindName = (k: string) => ({ rect: 'Rectangle', zone: 'Zone', ellipse: 'Ellipse', polygon: 'Polygon', line: 'Line', arrow: 'Arrow', text: 'Text', ink: 'Ink', callout: 'Callout', frame: 'Frame' })[k] ?? k;

type VisFilter = 'any' | 'shown' | 'hidden';
type LockFilter = 'any' | 'locked' | 'unlocked';

function Layers() {
  const doc = useViewDoc();
  const page = useStore((s) => s.page);
  const selection = useStore((s) => s.selection);
  const [filter, setFilter] = useState<'all' | 'component' | 'wire' | 'shape'>('all');
  const [vis, setVis] = useState<VisFilter>('any');
  const [lock, setLock] = useState<LockFilter>('any');
  const [collapsed, setCollapsed] = useState<Set<string>>(new Set());
  // runs of wires on one net are folded into a single row unless opened
  const [openRuns, setOpenRuns] = useState<Set<string>>(new Set());
  const [filterMenu, setFilterMenu] = useState(false);
  const filterRef = useRef<HTMLSpanElement>(null);
  // View mode and view-only sessions: the stacking order, visibility, locks and names stay as they are
  const ro = useStore(readOnly);
  useEffect(() => {
    if (!filterMenu) return;
    const away = (e: PointerEvent) => !filterRef.current?.contains(e.target as Node) && setFilterMenu(false);
    // Esc closes just this menu
    const esc = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      e.preventDefault();
      e.stopPropagation();
      setFilterMenu(false);
    };
    window.addEventListener('pointerdown', away, true);
    window.addEventListener('keydown', esc, true);
    return () => {
      window.removeEventListener('pointerdown', away, true);
      window.removeEventListener('keydown', esc, true);
    };
  }, [filterMenu]);
  // when a reorder drag last ended: the click that follows the release must not reselect
  const draggedAt = useRef(0);
  const cancelRename = useRef(false);
  const [renaming, setRenaming] = useState<string | null>(null);
  // row dragging (pointer based): which row, where it would drop, and whether it actually moved
  const [drag, setDrag] = useState<{ id: string; startY: number; moved: boolean } | null>(null);
  const [drop, setDrop] = useState<{ id: string; place: 'before' | 'after' } | null>(null);
  const sel = new Set(selection);
  // wires are listed by their net's name (automatic netN when unnamed); read the
  // settled document so a drag doesn't recompute the netlist on every pointer move
  const settled = useSettledDoc();
  const netDoc = useMemo(() => viewDoc(settled, page), [settled, page]);
  const netByWire = useMemo(() => {
    const m = new Map<string, string>();
    for (const n of computeNets(netDoc)) for (const w of n.wires) m.set(w, n.name);
    return m;
  }, [netDoc]);
  const order = useMemo(() => drawOrderCached(doc), [doc]);
  const filtering = filter !== 'all' || vis !== 'any' || lock !== 'any';
  // front-most first, like most layer panels
  const items = Object.values(doc.items)
    .filter((i) => i.type !== 'junction' && (filter === 'all' || i.type === filter))
    .filter((i) => vis === 'any' || (vis === 'hidden') === !!i.hidden)
    .filter((i) => lock === 'any' || (lock === 'locked') === !!i.locked)
    .sort((a, b) => order.get(b.id)! - order.get(a.id)!);
  const groups = Object.values(doc.groups);
  const childrenOf = (gid: string | undefined) => ({
    groups: groups.filter((g) => g.group === gid),
    items: items.filter((i) => i.group === gid),
  });
  const groupHasItems = (gid: string): boolean => childrenOf(gid).items.length > 0 || childrenOf(gid).groups.some((g) => groupHasItems(g.id));
  const groupItemIds = (gid: string) => Object.values(doc.items).filter((i) => i.group === gid).map((i) => i.id);

  const hover = (ids: string[]) => set({ layerHover: ids });
  useEffect(() => () => set({ layerHover: [] }), []);

  const endDrag = () => {
    if (drag?.moved) draggedAt.current = performance.now();
    if (drag?.moved && drop && !readOnly()) {
      const { id } = drag;
      mutate((d) => void reorderItem(d as CircuitDoc, id, drop.id, drop.place));
    }
    setDrag(null);
    setDrop(null);
  };

  const row = (it: Item, depth: number) => {
    const dropHere = drag?.moved && drop?.id === it.id ? ` drop-${drop.place}` : '';
    return (
      <div
        key={it.id}
        data-layer-id={it.id}
        className={`layer-row${sel.has(it.id) ? ' selected' : ''}${it.hidden ? ' is-hidden' : ''}${drag?.moved && drag.id === it.id ? ' dragging' : ''}${dropHere}`}
        style={{ paddingLeft: 10 + depth * 14 }}
        onPointerEnter={() => !drag && hover([it.id])}
        onPointerLeave={() => !drag && hover([])}
        onPointerDown={(e) => {
          if (ro || it.locked || e.button !== 0 || (e.target as HTMLElement).closest('button')) return;
          e.currentTarget.setPointerCapture(e.pointerId);
          setDrag({ id: it.id, startY: e.clientY, moved: false });
        }}
        onPointerMove={(e) => {
          if (!drag || drag.id !== it.id) return;
          if (!drag.moved && Math.abs(e.clientY - drag.startY) < 4) return;
          if (!drag.moved) setDrag({ ...drag, moved: true });
          // the row under the pointer (pointer capture keeps events on the dragged row)
          const el = document.elementFromPoint(e.clientX, e.clientY)?.closest('[data-layer-id]') as HTMLElement | null;
          const tid = el?.dataset.layerId;
          const target = tid ? doc.items[tid] : null;
          if (!el || !target || tid === it.id || target.locked || target.group !== it.group) return setDrop(null);
          const r = el.getBoundingClientRect();
          setDrop({ id: tid!, place: e.clientY < r.top + r.height / 2 ? 'before' : 'after' });
        }}
        onPointerUp={() => drag?.id === it.id && endDrag()}
        onPointerCancel={() => {
          setDrag(null);
          setDrop(null);
        }}
        onClick={(e) => {
          if (drag?.moved || performance.now() - draggedAt.current < 300) return;
          if (e.shiftKey || e.ctrlKey || e.metaKey) {
            const s = new Set(S().selection);
            if (s.has(it.id)) s.delete(it.id);
            else s.add(it.id);
            set({ selection: [...s] });
          } else set({ selection: [it.id] });
        }}
        onDoubleClick={() => A.glideFit([it.id])}
      >
        <span className={`layer-icon ${it.type}`} />
        <span className="layer-name">{itemLabel(doc, it, netByWire.get(it.id))}</span>
        {it.type === 'wire' && !!it.hopLayer && (
          <span className="layer-tag" title={`Crossing layer ${it.hopLayer > 0 ? '+' : ''}${it.hopLayer}`}>
            {it.hopLayer > 0 ? 'over' : 'under'}
          </span>
        )}
        <button className={it.hidden ? 'layer-act on' : 'layer-act'} disabled={ro} title={it.hidden ? 'Show' : 'Hide'} onClick={(e) => (e.stopPropagation(), A.toggleHidden([it.id]))}>
          {it.hidden ? <EyeOff size={12} /> : <Eye size={12} />}
        </button>
        <button
          className={it.locked ? 'layer-act locked' : 'layer-act'}
          disabled={ro}
          title={it.locked ? 'Unlock' : 'Lock'}
          onClick={(e) => {
            e.stopPropagation();
            mutate((d) => void (d.items[it.id].locked = !it.locked));
          }}
        >
          {it.locked ? <Lock size={12} /> : <LockOpen size={12} />}
        </button>
      </div>
    );
  };

  /** Three or more wires of one net in a row (in draw order) show as one foldable row. */
  const list = (its: Item[], depth: number) => {
    const out: JSX.Element[] = [];
    for (let i = 0; i < its.length; ) {
      const it = its[i];
      const net = it.type === 'wire' ? netByWire.get(it.id) : undefined;
      let j = i + 1;
      if (net !== undefined) while (j < its.length && its[j].type === 'wire' && netByWire.get(its[j].id) === net) j++;
      if (net === undefined || j - i < 3) {
        out.push(row(it, depth));
        i++;
        continue;
      }
      const run = its.slice(i, j);
      out.push(runNode(`${net}:${run[0].id}`, net, run, depth));
      i = j;
    }
    return out;
  };

  const runNode = (key: string, net: string, run: Item[], depth: number) => {
    const ids = run.map((w) => w.id);
    const someSel = ids.some((id) => sel.has(id));
    const allSel = ids.every((id) => sel.has(id));
    // a wire picked on the canvas opens its run so its row is there to see
    const open = openRuns.has(key) || (someSel && !allSel);
    const allHidden = run.every((w) => w.hidden);
    const allLocked = run.every((w) => w.locked);
    return (
      <div key={key}>
        <div
          className={`layer-row run${allSel ? ' selected' : ''}${allHidden ? ' is-hidden' : ''}`}
          style={{ paddingLeft: 6 + depth * 14 }}
          onPointerEnter={() => !drag && hover(ids)}
          onPointerLeave={() => !drag && hover([])}
          onClick={() => set({ selection: ids })}
          onDoubleClick={() => A.glideFit(ids)}
          title="Wires of one net, next to each other in the drawing order. Open to reorder them one by one"
        >
          <button
            className="layer-caret"
            onClick={(e) => {
              e.stopPropagation();
              const next = new Set(openRuns);
              if (openRuns.has(key)) next.delete(key);
              else next.add(key);
              setOpenRuns(next);
            }}
          >
            {open ? <ChevronDown size={12} /> : <ChevronRight size={12} />}
          </button>
          <span className="layer-icon wire" />
          <span className="layer-name">
            Wires · {net}
            <span className="layer-count">{run.length}</span>
          </span>
          <button className={allHidden ? 'layer-act on' : 'layer-act'} disabled={ro} title={allHidden ? 'Show all' : 'Hide all'} onClick={(e) => (e.stopPropagation(), A.toggleHidden(ids))}>
            {allHidden ? <EyeOff size={12} /> : <Eye size={12} />}
          </button>
          <button
            className={allLocked ? 'layer-act locked' : 'layer-act'}
            disabled={ro}
            title={allLocked ? 'Unlock all' : 'Lock all'}
            onClick={(e) => {
              e.stopPropagation();
              mutate((d) => ids.forEach((id) => void (d.items[id].locked = !allLocked)));
            }}
          >
            {allLocked ? <Lock size={12} /> : <LockOpen size={12} />}
          </button>
        </div>
        {open && run.map((w) => row(w, depth + 1))}
      </div>
    );
  };

  const groupNode = (gid: string, depth: number): JSX.Element | null => {
    const g = doc.groups[gid];
    if (filtering && !groupHasItems(gid)) return null;
    const ch = childrenOf(gid);
    const open = !collapsed.has(gid);
    return (
      <div key={gid}>
        <div
          className="layer-row group"
          style={{ paddingLeft: 6 + depth * 14 }}
          onPointerEnter={() => !drag && hover(groupItemIds(gid))}
          onPointerLeave={() => !drag && hover([])}
          onClick={() => select(groupItemIds(gid))}
        >
          <button
            className="layer-caret"
            onClick={(e) => {
              e.stopPropagation();
              const next = new Set(collapsed);
              if (open) next.add(gid);
              else next.delete(gid);
              setCollapsed(next);
            }}
          >
            {open ? <ChevronDown size={12} /> : <ChevronRight size={12} />}
          </button>
          {renaming === gid ? (
            <input
              className="layer-rename"
              autoFocus
              defaultValue={g.name}
              onClick={(e) => e.stopPropagation()}
              onBlur={(e) => {
                const v = e.target.value.trim();
                setRenaming(null);
                // Esc leaves the name as it was
                if (cancelRename.current) cancelRename.current = false;
                else if (v && v !== g.name) mutate((d) => void (d.groups[gid].name = v));
              }}
              onKeyDown={(e) => {
                if (e.key === 'Enter') (e.target as HTMLInputElement).blur();
                else if (e.key === 'Escape') {
                  e.stopPropagation();
                  cancelRename.current = true;
                  (e.target as HTMLInputElement).blur();
                }
              }}
            />
          ) : (
            <span className="layer-name" onDoubleClick={(e) => (e.stopPropagation(), !ro && setRenaming(gid))} title={ro ? undefined : 'Double-click to rename'}>
              {g.name}
            </span>
          )}
        </div>
        {open && (
          <>
            {ch.groups.map((sg) => groupNode(sg.id, depth + 1))}
            {list(ch.items, depth + 1)}
          </>
        )}
      </div>
    );
  };

  const chip = <T extends string>(cur: T, setCur: (v: T) => void, value: T, icon: JSX.Element, label: string) => (
    <button className={cur === value ? 'active' : ''} title={`Only ${label.toLowerCase()} items (click again for all)`} onClick={() => setCur((cur === value ? 'any' : value) as T)}>
      {icon}
      {label}
    </button>
  );

  const root = childrenOf(undefined);
  return (
    <div className="layers">
      <div className="layer-filter">
        {(['all', 'component', 'wire', 'shape'] as const).map((f) => (
          <button key={f} className={filter === f ? 'active' : ''} onClick={() => setFilter(f)}>
            {f === 'all' ? 'All' : f === 'component' ? 'Parts' : f === 'wire' ? 'Wires' : 'Shapes'}
          </button>
        ))}
        <span className="layer-filter-more" ref={filterRef}>
          <button
            className={vis !== 'any' || lock !== 'any' ? 'filter-btn on' : 'filter-btn'}
            title="Filter by shown, hidden, locked"
            aria-expanded={filterMenu}
            onClick={() => setFilterMenu((o) => !o)}
          >
            <Filter size={12} />
            {(vis !== 'any' || lock !== 'any') && <span className="filter-dot" />}
          </button>
          {filterMenu && (
            <div className="layer-filter-pop">
              <div className="layer-filter secondary">
                {chip(vis, setVis, 'shown', <Eye size={11} />, 'Shown')}
                {chip(vis, setVis, 'hidden', <EyeOff size={11} />, 'Hidden')}
              </div>
              <div className="layer-filter secondary">
                {chip(lock, setLock, 'locked', <Lock size={11} />, 'Locked')}
                {chip(lock, setLock, 'unlocked', <LockOpen size={11} />, 'Unlocked')}
              </div>
            </div>
          )}
        </span>
      </div>
      {(vis !== 'any' || lock !== 'any') && (
        <div className="layer-active-filters small muted">
          Only {[vis !== 'any' && vis, lock !== 'any' && lock].filter(Boolean).join(' and ')} items
          <button className="link-btn" onClick={() => (setVis('any'), setLock('any'))}>
            Clear
          </button>
        </div>
      )}
      <div className="lib-scroll" onPointerLeave={() => !drag && hover([])}>
        {root.groups.map((g) => groupNode(g.id, 0))}
        {list(root.items, 0)}
        {!items.length && <div className="empty-note">{filtering ? 'Nothing matches these filters.' : 'Nothing here yet.'}</div>}
      </div>
      <div className="layer-foot muted small">Top of the list is in front · drag rows to reorder</div>
    </div>
  );
}

/** Count of rule-check findings on the Check tab (red when any are errors). */
function CheckBadge() {
  const issues = useErcIssues();
  if (!issues.length) return null;
  const errors = issues.some((i) => i.severity === 'error');
  return <span className={errors ? 'tab-badge error' : 'tab-badge'}>{issues.length > 99 ? '99+' : issues.length}</span>;
}

export function LeftPanel() {
  const tab = useStore((s) => s.leftTab);
  const width = usePanelWidth('left', useStore((s) => s.prefs.leftWidth));
  return (
    <aside className="panel left-panel" style={{ '--pw': `${width}px` } as CSSProperties}>
      <PanelResizer side="left" />
      <div className="tabs">
        <button className={tab === 'library' ? 'active' : ''} onClick={() => set({ leftTab: 'library' })}>
          Library
        </button>
        <button className={tab === 'layers' ? 'active' : ''} onClick={() => set({ leftTab: 'layers' })}>
          Layers
        </button>
        <button className={tab === 'nets' ? 'active' : ''} onClick={() => set({ leftTab: 'nets' })} title="Nets in this circuit">
          Nets
        </button>
        <button className={tab === 'check' ? 'active' : ''} onClick={() => set({ leftTab: 'check' })} title="Electrical rules check">
          Check <CheckBadge />
        </button>
        <button className={tab === 'history' ? 'active' : ''} onClick={() => set({ leftTab: 'history' })} title="Version history" aria-label="Version history">
          <History size={15} />
        </button>
      </div>
      {tab === 'library' ? <Library /> : tab === 'layers' ? <Layers /> : tab === 'nets' ? <NetsPanel /> : tab === 'check' ? <CheckPanel /> : <HistoryPanel />}
    </aside>
  );
}
