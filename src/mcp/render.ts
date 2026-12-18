import { buildVisionOverlay } from '../agent/overlay';
import { exportBox, exportSvg, type SvgOptions } from '../io/export';
import { itemBounds } from '../model/doc';
import { unionRects } from '../model/geometry';
import { computeNets } from '../model/netlist';
import { viewDoc } from '../model/pages';
import { instanceSymbol } from '../model/registry';
import type { CircuitDoc, Rect } from '../model/types';
import { portPosition, wirePolyline } from '../model/wires';
import { r1, xy } from './engine';
import type { Annotation } from './human';
import { ercIssues, netIndex, wireNets } from './inspect';

/**
 * Pictures of the circuit without a browser: Nodal's own scene renderer
 * (server-side React into a plain SVG string), plus the human's redlines as
 * an overlay, plus the hover / hit-test data the lightweight viewer needs.
 */

export type Theme = 'light' | 'dark';

const esc = (s: string) => s.replace(/[<>&"']/g, (c) => `&#${c.charCodeAt(0)};`);

/** The page as an SVG string (world coordinates in its viewBox) and the exact world box it shows. */
export function sceneSvg(doc: CircuitDoc, page: string, theme: Theme, extra: Partial<SvgOptions> = {}): { svg: string; box: Rect } {
  const view = viewDoc(doc, page);
  const opts: SvgOptions = { theme, background: true, padding: 40, ...extra };
  const { svg, bounds } = exportSvg(view, opts);
  return { svg, box: bounds };
}

/** Pixels per world unit when a box is rasterized with its longest side at most `max` px (shared by the viewer and circuit_view). */
export const rasterScale = (box: Rect, max: number) => Math.min(4, max / Math.max(box.w, box.h, 1));

function smoothPath(pts: [number, number][]): string {
  if (pts.length < 3) return `M${pts.map((p) => p.join(' ')).join(' L')}`;
  let d = `M${pts[0][0]} ${pts[0][1]}`;
  for (let i = 1; i < pts.length - 1; i++) {
    const mx = (pts[i][0] + pts[i + 1][0]) / 2;
    const my = (pts[i][1] + pts[i + 1][1]) / 2;
    d += ` Q${pts[i][0]} ${pts[i][1]} ${r1(mx)} ${r1(my)}`;
  }
  const last = pts[pts.length - 1];
  return `${d} L${last[0]} ${last[1]}`;
}

/** The human's strokes and notes as SVG markup in world coordinates. */
export function annotationsSvg(list: Annotation[], theme: Theme): string {
  const out: string[] = [];
  const paper = theme === 'dark' ? '#1b1a17' : '#ffffff';
  const ink = theme === 'dark' ? '#f2ede2' : '#1f1c16';
  for (const a of list) {
    if (a.kind === 'stroke') out.push(`<path d="${smoothPath(a.pts)}" fill="none" stroke="${esc(a.color)}" stroke-width="${a.width}" stroke-linecap="round" stroke-linejoin="round" opacity="0.9"/>`);
  }
  for (const a of list) {
    if (a.kind !== 'note') continue;
    const [x, y] = a.at;
    const lines = a.text.split('\n').slice(0, 6).map((l) => (l.length > 48 ? `${l.slice(0, 47)}…` : l));
    const w = Math.max(...lines.map((l) => l.length)) * 6.6 + 16;
    const h = lines.length * 15 + 10;
    out.push(
      `<g><line x1="${x}" y1="${y}" x2="${x + 18}" y2="${y - 18}" stroke="${esc(a.color)}" stroke-width="1.5"/>` +
        `<rect x="${x + 18}" y="${y - 18 - h}" width="${r1(w)}" height="${h}" rx="5" fill="${paper}" stroke="${esc(a.color)}" stroke-width="1.5"/>` +
        lines.map((l, i) => `<text x="${x + 26}" y="${y - 18 - h + 19 + i * 15}" font-size="12" font-family="system-ui, sans-serif" fill="${ink}">${esc(l)}</text>`).join('') +
        `<circle cx="${x}" cy="${y}" r="9" fill="${esc(a.color)}"/><text x="${x}" y="${y + 4}" font-size="11" font-weight="700" text-anchor="middle" font-family="system-ui, sans-serif" fill="#fff">${a.n}</text></g>`,
    );
  }
  return out.length ? `<g class="human-annotations">${out.join('')}</g>` : '';
}

function annotationBounds(list: Annotation[]): Rect | null {
  const rects: Rect[] = list.map((a) => {
    if (a.kind === 'note') return { x: a.at[0] - 12, y: a.at[1] - 120, w: 360, h: 132 };
    const xs = a.pts.map((p) => p[0]);
    const ys = a.pts.map((p) => p[1]);
    return { x: Math.min(...xs) - 6, y: Math.min(...ys) - 6, w: Math.max(...xs) - Math.min(...xs) + 12, h: Math.max(...ys) - Math.min(...ys) + 12 };
  });
  return unionRects(rects);
}

export interface ViewOpts {
  /** Crop to these items. */
  ids?: string[];
  /** World coordinate rulers (agent vision). */
  grid?: boolean;
  /** Part ref + (x,y) tags and pin labels (agent vision). */
  annotate?: boolean;
  /** Also draw ERC markers with annotate (opt-in: a drawing is quiet even when electrically invalid). */
  electrical?: boolean;
}

/** The circuit with the human's markup (and optional agent-vision overlay) drawn on top, framed to show both. */
export function viewSvg(doc: CircuitDoc, page: string, list: Annotation[], theme: Theme, opts: ViewOpts | string[] = {}): { svg: string; box: Rect } {
  const o: ViewOpts = Array.isArray(opts) ? { ids: opts } : opts;
  const ids = o.ids?.length ? o.ids : undefined;
  const view = viewDoc(doc, page);
  const mine = list.filter((a) => a.page === page);
  const marks = annotationsSvg(mine, theme);
  const base: SvgOptions = { theme, background: true, padding: 30, ...(ids ? { ids } : {}) };
  // grow the frame to take in markup drawn outside the circuit (not for a crop: that is about the items)
  const ab = mine.length && !ids ? annotationBounds(mine) : null;
  const guess = ab ? exportBox(view, base) : null;
  if (ab && guess && (ab.x < guess.x || ab.y < guess.y || ab.x + ab.w > guess.x + guess.w || ab.y + ab.h > guess.y + guess.h)) {
    const all = unionRects([guess, ab])!;
    base.padding = 10;
    base.clip = { x: all.x, y: all.y, w: all.w, h: all.h };
  }
  if (!o.grid && !o.annotate) {
    const { svg, bounds } = exportSvg(view, { ...base, overlay: marks });
    return { svg, box: bounds };
  }
  // the vision overlay needs the exact frame first
  const box = exportSvg(view, base).bounds;
  const visionDoc = ids ? { ...view, items: Object.fromEntries(Object.entries(view.items).filter(([id]) => ids.includes(id))) } : view;
  const vision = buildVisionOverlay(visionDoc, box, { grid: o.grid, annotate: o.annotate, theme, ercDoc: doc, includeErc: !!o.electrical && !!o.annotate });
  const { svg, bounds } = exportSvg(view, { ...base, overlay: `${vision}${marks}` });
  return { svg, box: bounds };
}

/** What the viewer needs to hover, select and annotate: part boxes, pins and nets, wires, and (opt-in) ERC markers. */
export function viewerMeta(doc: CircuitDoc, page: string, electrical = false) {
  const view = viewDoc(doc, page);
  const nets = computeNets(doc);
  const pinNet = netIndex(nets);
  const wNet = wireNets(nets);
  const parts = [];
  const wires = [];
  for (const it of Object.values(view.items)) {
    if (it.hidden) continue;
    if (it.type === 'component') {
      const def = instanceSymbol(view, it);
      const b = itemBounds(view, it);
      if (!b) continue;
      parts.push({
        id: it.id,
        ref: it.ref,
        value: it.value,
        symbol: def.name,
        b: [r1(b.x), r1(b.y), r1(b.w), r1(b.h)],
        pins: def.ports.flatMap((p) => {
          const pos = portPosition(view, it, p.id);
          return pos ? [[p.id, p.name, r1(pos.pt.x), r1(pos.pt.y), pinNet.get(`${it.id}:${p.id}`) ?? null]] : [];
        }),
      });
    } else if (it.type === 'wire') {
      wires.push({ id: it.id, net: wNet.get(it.id) ?? null, pts: wirePolyline(view, it).map(xy) });
    }
  }
  const { active } = electrical ? ercIssues(doc, nets) : { active: [] };
  const erc = active.filter((i) => i.at && (!i.items.length || i.items.some((id) => view.items[id]))).map((i) => ({ sev: i.severity, msg: i.message, at: xy(i.at!) }));
  return { parts, wires, erc, ercOn: electrical };
}
