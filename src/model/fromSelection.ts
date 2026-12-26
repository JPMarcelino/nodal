import { parsePathData } from '../io/svgImport';
import { deleteItems } from './ops';
import { docBounds, drawOrder, makeComponent } from './doc';
import { toWorld } from './geometry';
import { instanceSymbol } from './registry';
import type { CircuitDoc, ComponentItem, Point, Prim, ShapeItem, SymbolDef } from './types';
import { wirePolyline, wireStyleFor } from './wires';
import { inkPoints } from './ink';
import { isCurved, mapNodes, pathD, pathNodes } from './path';
import { polyPoints } from './polygon';
import { measureTextShape } from './shapeText';
import { resolveConnector } from './connectors';
import { fromShapeFrame, rotatedCorners, shapeBox, shapeRot } from './rotation';

/*
 * "Create symbol from selection": turns selected parts, wires, junctions and
 * shapes into one symbol drawing, and later swaps the selection for a single
 * instance of the new symbol.
 */

export interface SelectionDrawing {
  prims: Prim[];
  w: number;
  h: number;
  /** World position of the drawing's (0, 0). */
  origin: Point;
}

const r = (v: number) => Math.round(v * 2) / 2;
const floor10 = (v: number) => Math.floor(v / 10) * 10;
const ceil20 = (v: number) => Math.max(20, Math.ceil(v / 20) * 20);

export function selectionToDrawing(doc: CircuitDoc, ids: string[]): SelectionDrawing | null {
  const items = ids.map((id) => doc.items[id]).filter((it) => it && !it.hidden);
  const b = docBounds(doc, items.map((it) => it.id));
  if (!items.length || !b) return null;
  const order = drawOrder(doc);
  items.sort((a, b) => order.get(a.id)! - order.get(b.id)!);
  const origin = { x: floor10(b.x), y: floor10(b.y) };
  const at = (p: Point) => ({ x: r(p.x - origin.x), y: r(p.y - origin.y) });
  const flat = (pts: Point[]) => pts.flatMap((p) => [p.x, p.y]);
  const prims: Prim[] = [];
  for (const it of items) {
    if (it.type === 'component') prims.push(...componentPrims(doc, it, at));
    else if (it.type === 'wire') {
      const style = wireStyleFor(doc.settings, it);
      const pts = wirePolyline(doc, it).map(at);
      if (pts.length > 1) prims.push({ t: 'line', pts: flat(pts), w: style.width, ...(!isInk(style.color) ? { color: style.color } : {}), ...(style.dash !== 'solid' ? { dash: true } : {}) });
    } else if (it.type === 'junction') {
      const c = at(it);
      prims.push({ t: 'circle', cx: c.x, cy: c.y, r: it.size ?? doc.settings.junctionSize, fill: 'solid', ...(!isInk(it.color) ? { color: it.color } : {}) });
    } else prims.push(...shapePrims(it, at, doc));
  }
  return {
    prims,
    origin,
    w: ceil20(b.x + b.w - origin.x),
    h: ceil20(b.y + b.h - origin.y),
  };
}

export function componentPrims(doc: CircuitDoc, c: ComponentItem, at: (p: Point) => Point): Prim[] {
  const def = instanceSymbol(doc, c);
  const T = (x: number, y: number) => at(toWorld(c, def, x, y));
  const mapPts = (pts: number[]) => {
    const out: number[] = [];
    for (let i = 0; i + 1 < pts.length; i += 2) {
      const p = T(pts[i], pts[i + 1]);
      out.push(p.x, p.y);
    }
    return out;
  };
  const vertical = c.rot === 90 || c.rot === 270;
  const out: Prim[] = [];
  for (const p of def.prims) {
    switch (p.t) {
      case 'line':
      case 'poly':
        out.push({ ...p, pts: mapPts(p.pts) });
        break;
      case 'rect': {
        const a = T(p.x, p.y);
        const z = T(p.x + p.w, p.y + p.h);
        out.push({ ...p, x: Math.min(a.x, z.x), y: Math.min(a.y, z.y), w: Math.abs(z.x - a.x), h: Math.abs(z.y - a.y) });
        break;
      }
      case 'circle': {
        const m = T(p.cx, p.cy);
        out.push({ ...p, cx: m.x, cy: m.y });
        break;
      }
      case 'ellipse': {
        const m = T(p.cx, p.cy);
        out.push({ ...p, cx: m.x, cy: m.y, rx: vertical ? p.ry : p.rx, ry: vertical ? p.rx : p.ry });
        break;
      }
      case 'arc': {
        // drawn as a polyline so rotation and mirroring stay exact
        const steps = Math.max(8, Math.ceil(Math.abs(p.a2 - p.a1) / 10));
        const pts: number[] = [];
        for (let i = 0; i <= steps; i++) {
          const a = ((p.a1 + ((p.a2 - p.a1) * i) / steps) * Math.PI) / 180;
          pts.push(p.cx + p.r * Math.cos(a), p.cy + p.r * Math.sin(a));
        }
        out.push({ t: 'line', pts: mapPts(pts), w: p.w });
        break;
      }
      case 'path': {
        const d = mapPath(p.d, T);
        if (d) out.push({ ...p, d });
        break;
      }
      case 'text': {
        const m = T(p.x, p.y);
        out.push({ ...p, x: m.x, y: m.y });
        break;
      }
    }
  }
  return out;
}

// Normalise relative moves, arcs and shorthand before rotating or flipping the coordinate pairs.
function mapPath(d: string, T: (x: number, y: number) => Point): string | null {
  try {
    return parsePathData(d).map(({ c, p }) => {
      const mapped: number[] = [];
      for (let i = 0; i < p.length; i += 2) {
        const q = T(p[i], p[i + 1]);
        mapped.push(q.x, q.y);
      }
      return [c, ...mapped].join(' ');
    }).join(' ');
  } catch {
    return null; // skip malformed paths without losing the rest of the selection
  }
}

/** A shape as symbol primitives, keeping its colours, fill and dashes (black stays theme ink). */
export function shapePrims(s: ShapeItem, at: (p: Point) => Point, doc: CircuitDoc): Prim[] {
  return bareShapePrims(s, at, doc).map((p) => stylePrim(p, s));
}

const isInk = (c?: string) => !c || /^#(000|000000)$/i.test(c);
/** The two canvas colours that mean "the page" (a background-filled interior). */
const isPage = (c?: string) => !!c && /^#(0f0e0c|fffdf9)$/i.test(c);

function stylePrim(p: Prim, s: ShapeItem): Prim {
  if (p.t === 'text') {
    return isInk(s.textColor) ? p : { ...p, color: s.textColor };
  }
  const out: Prim = { ...p };
  // arrowheads are already solid ink of the line's colour
  const stroked = s.stroke && s.stroke !== 'none' && s.strokeWidth > 0;
  if (stroked && !isInk(s.stroke)) out.color = s.stroke;
  if (s.dash && s.dash !== 'solid') out.dash = true;
  if ('fill' in out && out.fill === 'none' && s.fill && s.fill !== 'none' && s.fillOpacity >= 0.5 && s.kind !== 'line' && s.kind !== 'arrow' && s.kind !== 'ink') {
    if (isPage(s.fill)) out.fill = 'bg';
    else {
      out.fill = 'solid';
      if (!isInk(s.fill)) out.fc = s.fill;
      else if (out.color) out.fc = 'currentColor';
    }
  }
  // no outline: drawn without a stroke (a filled poly, an arrowhead, has no width of its own until now)
  if (!stroked) {
    if (out.t === 'rect') out.sw = 0;
    else out.w = 0;
  }
  // the default width follows the part's line width instead of being fixed
  if (out.t === 'rect' ? out.sw === 2 : 'w' in out && out.w === 2) {
    if (out.t === 'rect') delete out.sw;
    else delete (out as { w?: number }).w;
  }
  return out;
}

function bareShapePrims(s: ShapeItem, at: (p: Point) => Point, doc: CircuitDoc): Prim[] {
  if (shapeRot(s) && s.kind !== 'text') {
    // a turned box becomes its turned outline (a title inside it is dropped)
    const b = shapeBox(s);
    const c = { x: b.x + b.w / 2, y: b.y + b.h / 2 };
    const outline =
      s.kind === 'ellipse'
        ? Array.from({ length: 48 }, (_, i) => ({ x: c.x + (b.w / 2) * Math.cos((i / 24) * Math.PI), y: c.y + (b.h / 2) * Math.sin((i / 24) * Math.PI) }))
        : rotatedCorners(b, 0);
    if (s.kind === 'image' && !(s.strokeWidth > 0)) return [];
    return [{ t: 'poly', pts: outline.flatMap((p) => {
      const q = at(fromShapeFrame(s, p));
      return [r(q.x), r(q.y)];
    }), fill: 'none', w: s.strokeWidth }];
  }
  const a = at({ x: s.x, y: s.y });
  const z = at({ x: s.x + s.w, y: s.y + s.h });
  const x = Math.min(a.x, z.x);
  const y = Math.min(a.y, z.y);
  const w = Math.abs(z.x - a.x);
  const h = Math.abs(z.y - a.y);
  const fs = s.fontSize ?? 16;
  const textLines = (tx: number, ty: number, size: number, anchor: 'start' | 'middle' | 'end' = 'start') =>
    (s.text ?? '')
      .split('\n')
      .map((line, i): Prim => ({ t: 'text', x: tx, y: r(ty + size + i * size * 1.3), size, anchor, text: line }))
      .filter((p) => p.t === 'text' && p.text.trim());
  switch (s.kind) {
    case 'rect':
    case 'zone':
      return [{ t: 'rect', x, y, w, h, rx: s.radius || undefined, fill: 'none', sw: s.strokeWidth }, ...textLines(x + 8, y + 2, Math.min(fs, 14))];
    case 'ellipse':
      return [{ t: 'ellipse', cx: r(x + w / 2), cy: r(y + h / 2), rx: r(w / 2), ry: r(h / 2), fill: 'none', w: s.strokeWidth }];
    case 'polygon':
      // curved outlines stay curves (a path primitive); plain corners stay a polygon
      if (isCurved(s) || s.open) return [{ t: 'path', d: pathD(mapNodes(pathNodes(s), at), s.open), fill: 'none', w: s.strokeWidth }];
      return [{ t: 'poly', pts: polyPoints(s).flatMap((p) => {
        const q = at(p);
        return [r(q.x), r(q.y)];
      }), fill: 'none', w: s.strokeWidth }];
    case 'image':
      // symbols are vector-only; keep just the frame if it has one
      return s.strokeWidth > 0 ? [{ t: 'rect', x, y, w, h, fill: 'none', sw: s.strokeWidth }] : [];
    case 'line':
    case 'arrow': {
      // the drawn path (bends, glued ends, curves flattened); heads along its first / last stretch
      const path = resolveConnector(doc, s);
      const flat = path.flat.map(at);
      const out: Prim[] = [{ t: 'line', pts: flat.flatMap((p) => [r(p.x), r(p.y)]), w: s.strokeWidth, ...(s.dash !== 'solid' ? { dash: true } : {}) }];
      const head = (from: Point, to: Point) => {
        const len = Math.hypot(to.x - from.x, to.y - from.y) || 1;
        const ux = (to.x - from.x) / len;
        const uy = (to.y - from.y) / len;
        const size = s.headSize ?? 4 + s.strokeWidth * 3;
        const bx = to.x - ux * size;
        const by = to.y - uy * size;
        out.push({ t: 'poly', pts: [to.x, to.y, r(bx - uy * size * 0.45), r(by + ux * size * 0.45), r(bx + uy * size * 0.45), r(by - ux * size * 0.45)], fill: 'solid' });
      };
      const end = s.headEnd ?? (s.kind === 'arrow' ? 'filled' : 'none');
      const tipA = at(path.start);
      const tipZ = at(path.end);
      if (end !== 'none') head({ x: tipZ.x - path.endDir.x, y: tipZ.y - path.endDir.y }, tipZ);
      if ((s.headStart ?? 'none') !== 'none') head({ x: tipA.x - path.startDir.x, y: tipA.y - path.startDir.y }, tipA);
      return out;
    }
    case 'text': {
      const anchor = s.align ?? 'start';
      const tw = measureTextShape(s).w;
      return textLines(r(a.x + (anchor === 'middle' ? tw / 2 : anchor === 'end' ? tw : 0)), a.y, fs, anchor);
    }
    case 'ink':
      return [{ t: 'line', pts: inkPoints(s).flatMap((p) => {
        const q = at(p);
        return [r(q.x), r(q.y)];
      }), w: s.strokeWidth }];
    case 'callout':
      return textLines(a.x + 30, a.y, s.fontSize ?? 14);
    case 'frame':
      return [];
  }
}

/**
 * Replaces the items with one instance of `def`, placed so the drawing sits
 * exactly where the selection was. Wires from outside that ended on the
 * selection and now end on one of the new pins are connected to it.
 */
export function replaceWithInstance(doc: CircuitDoc, ids: string[], def: SymbolDef, origin: Point): string {
  deleteItems(doc, ids.filter((id) => doc.items[id]));
  doc.symbols[def.id] = def;
  const comp = makeComponent(doc, def.id, origin.x + def.w / 2, origin.y + def.h / 2);
  // Grid alignment can pad one side of the placed drawing. Compensate for
  // that shift so an off-grid lead stays exactly where it was drawn.
  if (def.ports.length) {
    const placed = instanceSymbol(doc, comp);
    const at = toWorld(comp, placed, placed.ports[0].x, placed.ports[0].y);
    comp.x += origin.x + def.ports[0].x - at.x;
    comp.y += origin.y + def.ports[0].y - at.y;
  }
  doc.items[comp.id] = comp;
  const pins = def.ports.map((p) => ({ id: p.id, x: origin.x + p.x, y: origin.y + p.y }));
  for (const it of Object.values(doc.items)) {
    if (it.type !== 'wire') continue;
    for (const end of ['a', 'b'] as const) {
      const ep = it[end];
      if (ep.kind !== 'free') continue;
      const pin = pins.find((p) => Math.abs(p.x - ep.x) < 0.5 && Math.abs(p.y - ep.y) < 0.5);
      if (pin) it[end] = { kind: 'port', comp: comp.id, port: pin.id };
    }
  }
  return comp.id;
}
