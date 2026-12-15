import { Check, ChevronLeft, ChevronRight, List, Plus } from 'lucide-react';
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { docPages, resolvePage } from '../model/pages';
import * as A from '../store/actions';
import { keysFor, prettyKey } from '../store/commands';
import { readOnly, useStore } from '../store/store';

export interface TabScrollState {
  overflows: boolean;
  left: boolean;
  right: boolean;
}

const SCROLL_EPS = 1;
const EMPTY_SCROLL: TabScrollState = { overflows: false, left: false, right: false };

/**
 * Measures whether the page tab strip overflows and can scroll left/right.
 * `navWidth` is the width currently occupied by the nav controls (0 when hidden),
 * giving hysteresis so controls hide as soon as all tabs fit without them and never oscillate.
 */
export function measureTabScroll(
  scrollLeft: number,
  clientWidth: number,
  scrollWidth: number,
  wasOverflowing: boolean,
  navWidth: number,
): TabScrollState {
  const overflows = wasOverflowing ? scrollWidth > clientWidth + navWidth - SCROLL_EPS : scrollWidth > clientWidth + SCROLL_EPS;
  if (!overflows) return EMPTY_SCROLL;
  return {
    overflows: true,
    left: scrollLeft > SCROLL_EPS,
    right: scrollLeft + clientWidth < scrollWidth - SCROLL_EPS,
  };
}

/** Converts vertical mouse-wheel scrolling over the tab strip into horizontal scroll pixels; lets native horizontal scroll handle deltaX. */
export function wheelScrollDelta(deltaX: number, deltaY: number, deltaMode: number, clientWidth: number): number {
  if (Math.abs(deltaX) > Math.abs(deltaY) || deltaY === 0) return 0;
  if (deltaMode === 1) return deltaY * 24;
  if (deltaMode === 2) return deltaY * Math.max(clientWidth, 160);
  return deltaY;
}

/** Distance to scroll the tab strip on a single left/right arrow click. */
export function tabScrollStep(clientWidth: number): number {
  return Math.max(160, Math.round(clientWidth * 0.7));
}

/** Page tabs along the bottom of the canvas (like a spreadsheet's sheets): click to show, double-click to rename, right-click for more, drag to reorder. */
export function PageBar() {
  const pages = useStore((s) => docPages(s.doc));
  const active = useStore((s) => resolvePage(s.doc, s.page));
  // View mode or a view-only session: pages can be shown, not changed
  const viewOnly = useStore(readOnly);
  const [renaming, setRenamingState] = useState<string | null>(null);
  // Esc leaves the rename field without the blur handler committing what was typed
  const cancelled = useRef(false);
  const setRenaming = (id: string | null) => {
    if (id) cancelled.current = false;
    setRenamingState(id);
  };
  const [menu, setMenu] = useState<{ id: string; x: number; y: number } | null>(null);
  const [picker, setPicker] = useState<{ right: number; bottom: number } | null>(null);
  const [drag, setDrag] = useState<{ id: string; over: number } | null>(null);
  const [scroll, setScroll] = useState<TabScrollState>(EMPTY_SCROLL);
  const barRef = useRef<HTMLDivElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const navRef = useRef<HTMLDivElement>(null);
  const pickerBtnRef = useRef<HTMLButtonElement>(null);
  const pickerRef = useRef<HTMLDivElement>(null);
  const holdRef = useRef<{ delay?: ReturnType<typeof setTimeout>; repeat?: ReturnType<typeof setInterval>; held: boolean }>({ held: false });

  const stopHold = useCallback(() => {
    if (holdRef.current.delay) clearTimeout(holdRef.current.delay);
    if (holdRef.current.repeat) clearInterval(holdRef.current.repeat);
    holdRef.current.delay = undefined;
    holdRef.current.repeat = undefined;
  }, []);

  useEffect(() => stopHold, [stopHold]);

  const syncScroll = useCallback(() => {
    const el = listRef.current;
    if (!el) return;
    const navW = navRef.current?.offsetWidth ?? 0;
    setScroll((prev) => {
      const next = measureTabScroll(el.scrollLeft, el.clientWidth, el.scrollWidth, prev.overflows, navW);
      return prev.overflows === next.overflows && prev.left === next.left && prev.right === next.right ? prev : next;
    });
  }, []);

  useEffect(() => {
    A.pageBar.rename = (id) => !viewOnly && setRenaming(id);
    return () => {
      A.pageBar.rename = null;
    };
  }, [viewOnly]);

  // keep the active (or currently renamed) tab in view and refresh overflow affordances
  useLayoutEffect(() => {
    const el = listRef.current;
    const target = el?.querySelector(renaming ? '.page-rename' : '.page-tab.active');
    target?.scrollIntoView?.({ block: 'nearest', inline: 'nearest' });
    syncScroll();
  }, [active, pages, renaming, scroll.overflows, syncScroll]);

  // watch bar and tab-strip resizing (window resize, side panels opening/closing, UI scale)
  useEffect(() => {
    const bar = barRef.current;
    const list = listRef.current;
    if (!bar || !list) return;
    if (typeof ResizeObserver !== 'undefined') {
      const ro = new ResizeObserver(syncScroll);
      ro.observe(bar);
      ro.observe(list);
      return () => ro.disconnect();
    }
    window.addEventListener('resize', syncScroll);
    return () => window.removeEventListener('resize', syncScroll);
  }, [syncScroll]);

  // stop hold-scrolling once the strip hits the end or no longer overflows
  useEffect(() => {
    if (!scroll.overflows) {
      stopHold();
      setPicker(null);
    }
  }, [scroll.overflows, stopHold]);

  useEffect(() => {
    if (!menu) return;
    const close = (e: PointerEvent) => !(e.target as Element).closest?.('.page-menu') && setMenu(null);
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      e.preventDefault();
      e.stopPropagation();
      setMenu(null);
    };
    window.addEventListener('pointerdown', close, true);
    window.addEventListener('keydown', onKey, true);
    return () => {
      window.removeEventListener('pointerdown', close, true);
      window.removeEventListener('keydown', onKey, true);
    };
  }, [menu]);

  useEffect(() => {
    if (!picker) return;
    pickerRef.current?.querySelector('.page-picker-item.active')?.scrollIntoView({ block: 'nearest' });
    const close = (e: PointerEvent) => {
      const t = e.target as Element | null;
      if (t?.closest?.('.page-picker') || pickerBtnRef.current?.contains(t)) return;
      setPicker(null);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      e.preventDefault();
      e.stopPropagation();
      setPicker(null);
    };
    const onResize = () => setPicker(null);
    window.addEventListener('pointerdown', close, true);
    window.addEventListener('keydown', onKey, true);
    window.addEventListener('resize', onResize);
    return () => {
      window.removeEventListener('pointerdown', close, true);
      window.removeEventListener('keydown', onKey, true);
      window.removeEventListener('resize', onResize);
    };
  }, [picker]);

  const scrollTabs = (dir: -1 | 1, edge = false) => {
    const el = listRef.current;
    if (!el) return;
    const reduced = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
    const behavior: ScrollBehavior = reduced ? 'auto' : 'smooth';
    if (edge) el.scrollTo({ left: dir < 0 ? 0 : el.scrollWidth, behavior });
    else el.scrollBy({ left: dir * tabScrollStep(el.clientWidth), behavior });
  };

  const startHold = (e: React.PointerEvent<HTMLButtonElement>, dir: -1 | 1) => {
    if (e.button !== 0) return;
    stopHold();
    holdRef.current.held = false;
    const tick = () => {
      const el = listRef.current;
      if (!el) return stopHold();
      const atEdge = dir < 0 ? el.scrollLeft <= SCROLL_EPS : el.scrollLeft + el.clientWidth >= el.scrollWidth - SCROLL_EPS;
      if (atEdge) return stopHold();
      el.scrollBy({ left: dir * 140, behavior: 'smooth' });
    };
    holdRef.current.delay = setTimeout(() => {
      holdRef.current.held = true;
      tick();
      holdRef.current.repeat = setInterval(tick, 130);
    }, 300);
  };

  const onArrowClick = (dir: -1 | 1, e: React.MouseEvent<HTMLButtonElement>) => {
    if (e.detail !== 0 && holdRef.current.held) {
      holdRef.current.held = false;
      return;
    }
    holdRef.current.held = false;
    scrollTabs(dir, e.shiftKey);
  };

  const togglePicker = () => {
    setMenu(null);
    if (picker) {
      setPicker(null);
      return;
    }
    const rect = pickerBtnRef.current?.getBoundingClientRect();
    if (!rect) return;
    setPicker({ right: Math.max(8, window.innerWidth - rect.right), bottom: window.innerHeight - rect.top + 4 });
  };

  const index = (id: string) => pages.findIndex((p) => p.id === id);
  const run = (fn: () => void) => () => {
    setMenu(null);
    fn();
  };

  return (
    <div className="page-bar" ref={barRef} onContextMenu={(e) => e.preventDefault()}>
      <div
        className={`page-tabs${scroll.left ? ' fade-left' : ''}${scroll.right ? ' fade-right' : ''}`}
        ref={listRef}
        onScroll={syncScroll}
        onWheel={(e) => {
          const el = listRef.current;
          if (!el) return;
          const dx = wheelScrollDelta(e.deltaX, e.deltaY, e.deltaMode, el.clientWidth);
          if (dx) el.scrollLeft += dx;
        }}
        onDragOver={(e) => {
          if (!drag || !listRef.current) return;
          const el = listRef.current;
          const rect = el.getBoundingClientRect();
          if (e.clientX < rect.left + 36) el.scrollLeft -= 16;
          else if (e.clientX > rect.right - 36) el.scrollLeft += 16;
        }}
      >
        {pages.map((p, i) =>
          renaming === p.id ? (
            <input
              key={p.id}
              className="page-tab page-rename"
              autoFocus
              defaultValue={p.name}
              onFocus={(e) => e.target.select()}
              onBlur={(e) => {
                if (!cancelled.current) A.renamePageTo(p.id, e.target.value);
                setRenaming(null);
              }}
              onKeyDown={(e) => {
                e.stopPropagation();
                if (e.key === 'Enter') (e.target as HTMLInputElement).blur();
                else if (e.key === 'Escape') (cancelled.current = true, setRenaming(null));
              }}
            />
          ) : (
            <button
              key={p.id}
              type="button"
              className={`page-tab${p.id === active ? ' active' : ''}${drag && drag.id !== p.id && drag.over === i ? (index(drag.id) < i ? ' drop-after' : ' drop-before') : ''}`}
              title={p.name}
              draggable={!viewOnly && pages.length > 1}
              onClick={() => A.showPage(p.id)}
              onDoubleClick={() => !viewOnly && setRenaming(p.id)}
              onContextMenu={(e) => {
                e.preventDefault();
                setPicker(null);
                A.showPage(p.id);
                if (!viewOnly) setMenu({ id: p.id, x: e.clientX, y: e.clientY });
              }}
              onDragStart={(e) => {
                e.dataTransfer.effectAllowed = 'move';
                e.dataTransfer.setData('application/x-nodal-page', p.id);
                setDrag({ id: p.id, over: i });
              }}
              onDragOver={(e) => {
                if (!drag) return;
                e.preventDefault();
                if (drag.over !== i) setDrag({ ...drag, over: i });
              }}
              onDrop={(e) => {
                e.preventDefault();
                if (drag && drag.id !== p.id) A.movePageTo(drag.id, i);
                setDrag(null);
              }}
              onDragEnd={() => setDrag(null)}
            >
              {p.name}
            </button>
          ),
        )}
      </div>
      {scroll.overflows && (
        <div className="page-nav" ref={navRef} role="group" aria-label="Page navigation">
          <button
            type="button"
            className="page-bar-btn"
            disabled={!scroll.left}
            onPointerDown={(e) => startHold(e, -1)}
            onPointerUp={stopHold}
            onPointerCancel={stopHold}
            onPointerLeave={stopHold}
            onClick={(e) => onArrowClick(-1, e)}
            title="Scroll pages left"
            data-tip-desc="Hold to keep scrolling · Shift+click for first"
            aria-label="Scroll pages left"
          >
            <ChevronLeft size={14} />
          </button>
          <button
            type="button"
            className="page-bar-btn"
            disabled={!scroll.right}
            onPointerDown={(e) => startHold(e, 1)}
            onPointerUp={stopHold}
            onPointerCancel={stopHold}
            onPointerLeave={stopHold}
            onClick={(e) => onArrowClick(1, e)}
            title="Scroll pages right"
            data-tip-desc="Hold to keep scrolling · Shift+click for last"
            aria-label="Scroll pages right"
          >
            <ChevronRight size={14} />
          </button>
          <button
            ref={pickerBtnRef}
            type="button"
            className={`page-bar-btn${picker ? ' open' : ''}`}
            onClick={togglePicker}
            title={`All pages (${pages.length})`}
            aria-label={`All pages (${pages.length})`}
            aria-haspopup="menu"
            aria-expanded={!!picker}
          >
            <List size={13} />
          </button>
        </div>
      )}
      {!viewOnly && (
        <button
          type="button"
          className="page-bar-btn page-add"
          onClick={A.newPage}
          title={`New page${keysFor('page.new')[0] ? ` (${prettyKey(keysFor('page.new')[0])})` : ''}`}
        >
          <Plus size={14} />
        </button>
      )}
      {picker &&
        // portalled to <body>: .stage is a size container (contain: layout), which would otherwise
        // make it the containing block for this fixed menu and offset its viewport coordinates
        createPortal(
          <div className="page-picker dropdown" ref={pickerRef} style={{ right: picker.right, bottom: picker.bottom }} role="menu" aria-label="All pages">
            {pages.map((p, i) => (
              <button
                key={p.id}
                type="button"
                className={`dropdown-item page-picker-item${p.id === active ? ' active' : ''}`}
                role="menuitemradio"
                aria-checked={p.id === active}
                onClick={() => {
                  A.showPage(p.id);
                  setPicker(null);
                }}
                onContextMenu={(e) => {
                  e.preventDefault();
                  A.showPage(p.id);
                  setPicker(null);
                  if (!viewOnly) setMenu({ id: p.id, x: e.clientX, y: e.clientY });
                }}
              >
                <span className="dropdown-label page-picker-label">
                  <span className="dropdown-check">{p.id === active ? <Check size={13} /> : null}</span>
                  <span className="page-picker-name">{p.name}</span>
                </span>
                <span className="page-picker-num">{i + 1}</span>
              </button>
            ))}
          </div>,
          document.body,
        )}
      {menu &&
        createPortal(
          <div className="page-menu dropdown" style={{ left: Math.max(8, Math.min(menu.x, window.innerWidth - 268)), bottom: window.innerHeight - menu.y + 4 }} role="menu">
            <button type="button" className="dropdown-item" onClick={run(() => setRenaming(menu.id))}>
              Rename
            </button>
            <button type="button" className="dropdown-item" onClick={run(() => A.duplicatePageCmd(menu.id))}>
              Duplicate
            </button>
            <button type="button" className="dropdown-item" disabled={pages.length < 2} onClick={run(() => void A.deletePageCmd(menu.id))}>
              Delete
            </button>
            <div className="dropdown-sep" />
            <button type="button" className="dropdown-item" disabled={index(menu.id) === 0} onClick={run(() => A.movePageBy(menu.id, -1))}>
              Move left
            </button>
            <button type="button" className="dropdown-item" disabled={index(menu.id) === pages.length - 1} onClick={run(() => A.movePageBy(menu.id, 1))}>
              Move right
            </button>
            <div className="dropdown-sep" />
            <button type="button" className="dropdown-item" onClick={run(A.newPage)}>
              New page
            </button>
          </div>,
          document.body,
        )}
    </div>
  );
}
