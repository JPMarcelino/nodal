import {
  AlignCenterHorizontal,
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
  Check,
  ChevronRight,
  Circle,
  ClipboardPaste,
  Command,
  Copy,
  CopyPlus,
  Columns3,
  Crosshair,
  Download,
  Eye,
  File as PageIcon,
  Files as PagesIcon,
  FlipHorizontal2,
  FlipVertical2,
  Focus,
  Grid3x3,
  Group,
  Layers3,
  Lock,
  LogIn,
  Magnet,
  Maximize,
  MousePointerSquareDashed,
  Move3d,
  Pentagon,
  PenTool,
  Plus,
  Redo2,
  RotateCcw,
  RotateCw,
  Route,
  Scan,
  Scissors,
  SendToBack,
  Shapes,
  Spline,
  Square,
  SquarePen,
  Trash2,
  Type,
  Undo2,
  Pencil,
  Ungroup,
  Waypoints,
  Scaling,
  StretchHorizontal,
  StretchVertical,
  MessageSquareText,
  MessageSquarePlus,
  Unlink,
  ListOrdered,
} from 'lucide-react';
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { openExport } from '../io/fileActions';
import * as A from '../store/actions';
import { COMMAND_MAP, keysFor, openGridSizeMenu, prettyKey, setGridSize } from '../store/commands';
import { GRID_SIZES } from '../model/doc';
import { isConnector } from '../model/connectors';
import { S, activePage, readOnly, set, useStore, type ContextMenuState, useViewDoc } from '../store/store';
import { docPages } from '../model/pages';
import { canConvertToPath } from '../model/path';
import { setX } from '../store/explain';
import type { CircuitDoc } from '../model/types';

interface Entry {
  label: string;
  icon?: ReactNode;
  run?: () => void;
  key?: string;
  danger?: boolean;
  /** Ticked (instead of its icon) in menus that choose one of a set. */
  on?: boolean;
  sub?: Row[];
}
type Row = Entry | '-';

const I = 14;

/** A menu row running a command, with its current shortcut. */
function cmd(id: string, label: string, icon?: ReactNode, extra: Partial<Entry> = {}): Entry | null {
  const c = COMMAND_MAP.get(id);
  if (!c || (c.when && !c.when())) return null;
  return { label, icon, run: c.run, key: keysFor(id)[0], ...extra };
}

const rows = (...r: (Row | null | false | '' | undefined)[]): Row[] => {
  const out = r.filter((x): x is Row => !!x);
  // no leading, trailing or doubled separators
  return out.filter((x, i) => x !== '-' || (i > 0 && i < out.length - 1 && out[i - 1] !== '-'));
};

function canvasMenu(menu: ContextMenuState): { strip: Entry[]; list: Row[] } {
  const grid = S().doc.settings.grid;
  const ro = readOnly();
  return {
    // undo / redo (and the other edit commands) are absent while the circuit is read-only
    strip: [
      !ro && { label: 'Paste here', icon: <ClipboardPaste size={15} />, run: () => void A.paste(menu.world), key: keysFor('edit.paste')[0] },
      cmd('edit.selectAll', 'Select all', <MousePointerSquareDashed size={15} />),
      cmd('edit.undo', 'Undo', <Undo2 size={15} />),
      cmd('edit.redo', 'Redo', <Redo2 size={15} />),
    ].filter(Boolean) as Entry[],
    list: rows(
      !ro && {
        label: 'Add',
        icon: <Plus size={I} />,
        sub: rows(
          cmd('tool.wire', 'Wire', <Spline size={I} />),
          cmd('tool.netLabel', 'Net label', <Type size={I} />),
          '-',
          cmd('tool.rect', 'Rectangle', <Square size={I} />),
          cmd('tool.zone', 'Filled zone', <Square size={I} fill="currentColor" fillOpacity={0.35} />),
          cmd('tool.ellipse', 'Ellipse', <Circle size={I} />),
          cmd('tool.polygon', 'Polygon', <Pentagon size={I} />),
          cmd('tool.text', 'Text', <Type size={I} />),
          '-',
          cmd('symbols.new', 'New symbol…', <Shapes size={I} />),
        ),
      },
      {
        label: 'View',
        icon: <Eye size={I} />,
        sub: rows(
          cmd('view.fit', 'Zoom to fit', <Maximize size={I} />),
          cmd('view.100', 'Zoom to 100%', <Focus size={I} />),
          '-',
          cmd('view.grid', 'Grid', <Grid3x3 size={I} />),
          !readOnly() && {
            label: 'Grid size',
            icon: <Grid3x3 size={I} />,
            sub: rows(
              ...GRID_SIZES.map((size) => ({ label: `${size} px`, on: Math.abs(size - grid) < 1e-9, run: () => setGridSize(size) })),
              '-',
              { label: 'Other…', run: () => openGridSizeMenu() },
            ),
          },
          cmd('view.snap', 'Snap to grid', <Magnet size={I} />),
          cmd('view.alignGuides', 'Alignment guides', <Crosshair size={I} />),
          cmd('view.spacingGuides', 'Spacing guides', <Columns3 size={I} />),
          cmd('view.labelGuides', 'Label guides', <Type size={I} />),
          cmd('view.minimap', 'Minimap', <Scan size={I} />),
        ),
      },
      // the same Export dialog (with its preview) as the top-right button
      { label: 'Export…', icon: <Download size={I} />, run: () => openExport(), key: keysFor('file.export')[0] },
      '-',
      cmd('help.palette', 'Command palette…', <Command size={I} />),
    ),
  };
}

function itemMenu(doc: CircuitDoc, target: string, selection: string[]): { strip: Entry[]; list: Row[] } {
  const items = selection.map((id) => doc.items[id]).filter(Boolean);
  const types = new Set(items.map((i) => i.type));
  const multi = selection.length > 1;
  const grouped = items.some((i) => i.group);
  const t = doc.items[target];
  const locked = items.length > 0 && items.every((i) => i.locked);
  const convertible = items.some((i) => i.type === 'shape' && !i.locked && canConvertToPath(i));
  const connectors = items.filter(isConnector);
  const lone = items.length === 1 ? items[0] : undefined;
  const callouts = items.some((i) => i.type === 'shape' && i.kind === 'callout');
  const anchored = items.some((i) => i.type === 'shape' && i.kind === 'callout' && !!i.anchor?.id && !i.locked);
  const inkToSnap = A.rawInk(selection).length > 0;
  const noteable = items.some((i) => i.type === 'component' || i.type === 'wire');
  const ro = readOnly();
  const annotations = !ro && (callouts || inkToSnap || noteable);
  return {
    strip: [
      cmd('edit.cut', 'Cut', <Scissors size={15} />),
      cmd('edit.copy', 'Copy', <Copy size={15} />),
      cmd('edit.duplicate', 'Duplicate', <CopyPlus size={15} />),
      cmd('edit.duplicateIncrement', 'Duplicate and increment', <CopyPlus size={15} />),
      cmd('edit.delete', 'Delete', <Trash2 size={15} />, { danger: true }),
    ].filter(Boolean) as Entry[],
    list: rows(
      !ro && !locked && {
        label: 'Transform',
        icon: <RotateCw size={I} />,
        sub: rows(
          cmd('arrange.rotateCw', 'Rotate 90° clockwise', <RotateCw size={I} />),
          cmd('arrange.rotateCcw', 'Rotate 90° counter-clockwise', <RotateCcw size={I} />),
          '-',
          cmd('arrange.flipH', 'Flip horizontally', <FlipHorizontal2 size={I} />),
          cmd('arrange.flipV', 'Flip vertically', <FlipVertical2 size={I} />),
          convertible && '-',
          convertible && cmd('arrange.toPath', 'Convert to path', <Route size={I} />),
        ),
      },
      !ro && connectors.length > 0 && cmd('connector.curve', connectors.every((c) => c.route === 'curved') ? 'Straighten line' : 'Curve line', <Spline size={I} />),
      !ro && multi && {
        label: 'Align',
        icon: <AlignStartVertical size={I} />,
        sub: rows(
          cmd('arrange.alignLeft', 'Left', <AlignStartVertical size={I} />),
          cmd('arrange.alignHCenter', 'Centre', <AlignCenterVertical size={I} />),
          cmd('arrange.alignRight', 'Right', <AlignEndVertical size={I} />),
          '-',
          cmd('arrange.alignTop', 'Top', <AlignStartHorizontal size={I} />),
          cmd('arrange.alignVCenter', 'Middle', <AlignCenterHorizontal size={I} />),
          cmd('arrange.alignBottom', 'Bottom', <AlignEndHorizontal size={I} />),
          '-',
          cmd('arrange.distH', 'Distribute horizontally', <AlignHorizontalDistributeCenter size={I} />),
          cmd('arrange.distV', 'Distribute vertically', <AlignVerticalDistributeCenter size={I} />),
          '-',
          cmd('arrange.sameWidth', 'Make same width', <StretchHorizontal size={I} />),
          cmd('arrange.sameHeight', 'Make same height', <StretchVertical size={I} />),
          cmd('arrange.sameSize', 'Make same size', <Scaling size={I} />),
        ),
      },
      !ro && {
        label: 'Order',
        icon: <Layers3 size={I} />,
        sub: rows(
          cmd('arrange.front', 'Bring to front', <BringToFront size={I} />),
          cmd('arrange.forward', 'Bring forward', <ArrowUpToLine size={I} />),
          cmd('arrange.backward', 'Send backward', <ArrowDownToLine size={I} />),
          cmd('arrange.back', 'Send to back', <SendToBack size={I} />),
        ),
      },
      (multi || grouped || t?.group) && {
        label: 'Group',
        icon: <Group size={I} />,
        sub: rows(
          !ro && multi && cmd('arrange.group', 'Group', <Group size={I} />),
          !ro && grouped && cmd('arrange.ungroup', 'Ungroup', <Ungroup size={I} />),
          !ro && grouped && cmd('arrange.renameGroup', 'Rename group…', <Pencil size={I} />),
          t?.group && { label: 'Enter group', icon: <LogIn size={I} />, run: () => A.enterGroup(target), key: keysFor('arrange.enterGroup')[0] },
        ),
      },
      annotations && {
        label: 'Annotation',
        icon: <MessageSquareText size={I} />,
        sub: rows(
          noteable && cmd('explain.note', 'Add a note', <MessageSquarePlus size={I} />),
          !ro && lone?.type === 'shape' && lone.kind === 'callout' && !lone.locked && { label: 'Edit note', icon: <Pencil size={I} />, run: () => setX({ editing: lone.id }), key: keysFor('edit.properties')[0] },
          inkToSnap && cmd('explain.snapInk', 'Snap ink to shapes', <Shapes size={I} />),
          !ro && anchored && { label: 'Stop following the part', icon: <Unlink size={I} />, run: () => A.detachCallouts(selection) },
          callouts && cmd('explain.renumber', 'Renumber 1, 2, 3…', <ListOrdered size={I} />),
        ),
      },
      types.has('wire') && {
        label: 'Wire',
        icon: <Route size={I} />,
        sub: rows(
          cmd('wire.highlightNet', 'Highlight net', <Waypoints size={I} />),
          !ro && cmd('wire.reroute', 'Re-route', <Route size={I} />),
          !ro && { label: 'Edit points', icon: <PenTool size={I} />, run: () => A.setTool('node'), key: keysFor('tool.node')[0] },
        ),
      },
      !ro && {
        label: 'Symbol',
        icon: <Shapes size={I} />,
        sub: rows(
          types.has('component') && !multi && cmd('symbols.edit', 'Edit symbol…', <SquarePen size={I} />),
          cmd('symbols.fromSelection', 'Create symbol from selection…', <Shapes size={I} />),
        ),
      },
      !ro && {
        label: 'Move to page',
        icon: <PagesIcon size={I} />,
        sub: rows(
          ...docPages(S().doc)
            .filter((p) => p.id !== activePage())
            .map((p) => ({ label: p.name, icon: <PageIcon size={I} />, run: () => A.moveSelectionToPage(p.id) })),
          '-',
          { label: 'New page', icon: <Plus size={I} />, run: () => A.moveSelectionToPage(null) },
        ),
      },
      '-',
      !ro && cmd('edit.lock', locked ? 'Unlock' : 'Lock', <Lock size={I} />),
      !ro && cmd('edit.hide', 'Hide', <Eye size={I} />),
      { label: 'Zoom to selection', icon: <Move3d size={I} />, run: () => A.glideFit(selection), key: keysFor('view.fitSel')[0] },
      '-',
      { label: multi ? `Export ${selection.length} items…` : 'Export selection…', icon: <Download size={I} />, run: () => openExport({ ids: selection }), key: keysFor('file.exportSelection')[0] },
    ),
  };
}

const close = () => set({ contextMenu: null });

/** Keeps a menu panel inside the window: flips a submenu to the left, shifts anything that would run off the bottom. */
function useFit(ref: React.RefObject<HTMLDivElement>, sub: boolean) {
  const [style, setStyle] = useState<React.CSSProperties>({ visibility: 'hidden' });
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    // measured from the anchor and the panel's own size, so the opening animation's transform can't skew it
    const anchor = el.parentElement!.getBoundingClientRect();
    const w = el.offsetWidth;
    const h = el.offsetHeight;
    const left = sub ? anchor.right + 2 : anchor.left;
    const top = sub ? anchor.top - 5 : anchor.top;
    const out: React.CSSProperties = {};
    let dx = 0;
    if (left + w > window.innerWidth - 6) {
      if (sub) {
        out.left = 'auto';
        out.right = 'calc(100% + 2px)';
        // flipped, but not off the window's left edge either (it then overlaps its parent instead)
        const flippedLeft = anchor.left - 2 - w;
        if (flippedLeft < 6) {
          out.right = 'auto';
          out.left = `${6 - anchor.left}px`;
        }
      } else dx = window.innerWidth - 6 - (left + w);
    }
    const over = top + h - (window.innerHeight - 8);
    const dy = over > 0 ? -Math.min(over, Math.max(0, top - 8)) : 0;
    // `translate` (not `transform`) so the opening animation does not fight the offset
    if (dx || dy) out.translate = `${dx}px ${dy}px`;
    setStyle(out);
  }, []);
  return style;
}

function Panel({ list, strip, className, sub = false }: { list: Row[]; strip?: Entry[]; className?: string; sub?: boolean }) {
  const ref = useRef<HTMLDivElement>(null);
  const fit = useFit(ref, sub);
  const [open, setOpen] = useState<number | null>(null);
  const timer = useRef<number>();
  const hover = (i: number | null) => {
    window.clearTimeout(timer.current);
    // a short pause, so cutting across other rows on the way to a submenu does not swap it
    timer.current = window.setTimeout(() => setOpen(i), i === null ? 250 : 90);
  };
  useEffect(() => () => window.clearTimeout(timer.current), []);
  return (
    <div ref={ref} className={`ctx ${className ?? ''}`} style={fit} role="menu" onContextMenu={(e) => e.preventDefault()}>
      {strip && strip.length > 0 && (
        <div className="ctx-strip">
          {strip.map((e) => (
            <button
              key={e.label}
              className={e.danger ? 'danger' : ''}
              title={`${e.label}${e.key ? ` (${prettyKey(e.key)})` : ''}`}
              onClick={() => {
                close();
                e.run?.();
              }}
              onPointerEnter={() => hover(null)}
            >
              {e.icon}
            </button>
          ))}
        </div>
      )}
      {list.map((e, i) => {
        if (e === '-') return <div key={i} className="ctx-sep" />;
        if (e.sub && !e.sub.length) return null;
        const isOpen = open === i && !!e.sub;
        return (
          <div key={i} className="ctx-row-wrap" onPointerEnter={() => hover(e.sub ? i : null)}>
            <button
              className={`ctx-row${isOpen ? ' open' : ''}${e.danger ? ' danger' : ''}`}
              role="menuitem"
              aria-haspopup={e.sub ? 'menu' : undefined}
              onClick={() => {
                if (e.sub) {
                  window.clearTimeout(timer.current);
                  setOpen(i);
                  return;
                }
                close();
                e.run?.();
              }}
            >
              <span className="ctx-icon">{e.on ? <Check size={I} /> : e.icon}</span>
              <span className="ctx-label">{e.label}</span>
              {e.sub ? <ChevronRight size={13} className="ctx-chev" /> : e.key ? <kbd>{prettyKey(e.key)}</kbd> : null}
            </button>
            {isOpen && <Panel list={e.sub!} className="ctx-sub" sub />}
          </div>
        );
      })}
    </div>
  );
}

export function ContextMenu() {
  const menu = useStore((s) => s.contextMenu);
  const doc = useViewDoc();
  const selection = useStore((s) => s.selection);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!menu) return;
    const closeIt = (e: PointerEvent) => !ref.current?.contains(e.target as Node) && close();
    // rows of the panel that has focus (a submenu once you are in one), else the top-level one
    const rows = () => {
      const panel = (document.activeElement as HTMLElement | null)?.closest('.ctx') ?? ref.current?.querySelector('.ctx');
      return [...(panel?.querySelectorAll<HTMLButtonElement>(':scope > .ctx-row-wrap > .ctx-row:not(:disabled)') ?? [])];
    };
    // keys reach the menu before the app's shortcuts, like the menu bar
    const onKey = (e: KeyboardEvent) => {
      const stop = () => (e.preventDefault(), e.stopPropagation());
      if (e.key === 'Escape') {
        stop();
        close();
      } else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        stop();
        const items = rows();
        const at = items.indexOf(document.activeElement as HTMLButtonElement);
        const d = e.key === 'ArrowDown' ? 1 : -1;
        items[at < 0 ? (d > 0 ? 0 : items.length - 1) : (at + d + items.length) % items.length]?.focus();
      } else if (e.key === 'Home' || e.key === 'End') {
        stop();
        const items = rows();
        items[e.key === 'Home' ? 0 : items.length - 1]?.focus();
      } else if (e.key === 'ArrowRight' || (e.key === 'Enter' && (document.activeElement as HTMLElement | null)?.getAttribute('aria-haspopup'))) {
        // into the submenu of the focused row
        const row = document.activeElement as HTMLElement | null;
        stop();
        if (!row?.classList.contains('ctx-row') || !row.getAttribute('aria-haspopup')) return;
        if (!row.classList.contains('open')) row.click();
        setTimeout(() => row.parentElement?.querySelector<HTMLElement>(':scope > .ctx > .ctx-row-wrap > .ctx-row:not(:disabled)')?.focus());
      } else if (e.key === 'ArrowLeft') {
        // back out of a submenu to the row that opened it
        stop();
        const panel = (document.activeElement as HTMLElement | null)?.closest('.ctx-sub');
        panel?.parentElement?.querySelector<HTMLElement>(':scope > .ctx-row')?.focus();
      } else if (e.key !== 'Enter' && e.key !== ' ' && e.key !== 'Tab' && !['Shift', 'Control', 'Alt', 'Meta'].includes(e.key)) {
        // any other shortcut acts as usual, and the menu gets out of its way
        close();
      }
    };
    rows()[0]?.focus();
    window.addEventListener('pointerdown', closeIt, true);
    window.addEventListener('keydown', onKey, true);
    window.addEventListener('blur', close);
    return () => {
      window.removeEventListener('pointerdown', closeIt, true);
      window.removeEventListener('keydown', onKey, true);
      window.removeEventListener('blur', close);
    };
  }, [menu]);
  if (!menu) return null;
  const target = menu.target && doc.items[menu.target] ? menu.target : null;
  const { strip, list } = target ? itemMenu(doc, target, S().selection.length ? selection : [target]) : canvasMenu(menu);
  return (
    <div ref={ref} className="ctx-root" style={{ left: menu.x, top: menu.y }} key={`${menu.x},${menu.y}`}>
      <Panel list={list} strip={strip} />
    </div>
  );
}
