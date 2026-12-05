import { docBounds, itemBounds } from '../model/doc';
import { runErc, splitIgnored } from '../model/erc';
import { rectsIntersect } from '../model/geometry';
import { computeNets } from '../model/netlist';
import { resolvePage, viewDoc } from '../model/pages';
import { instanceSymbol } from '../model/registry';
import type { CircuitDoc, ComponentItem, JunctionItem, Rect, WireItem } from '../model/types';
import { portPosition, wirePolyline } from '../model/wires';
import { S, sharedDoc } from '../store/store';

const r1 = (v: number) => Math.round(v * 100) / 100;
const esc = (s: string) => s.replace(/[<>&"']/g, (c) => `&#${c.charCodeAt(0)};`);

/** Picks a clean grid/ruler step (20, 50, 100, 200, 500…) that gives ~6–14 ticks along the longer side. */
function niceStep(span: number, baseGrid: number): number {
  const g = Math.max(5, Math.round(baseGrid || 10));
  const candidates = [g * 2, g * 5, g * 10, g * 20, g * 50, g * 100, 50, 100, 200, 500, 1000]
    .filter((v) => v >= g)
    .sort((a, b) => a - b);
  for (const step of candidates) {
    if (span / step <= 14) return step;
  }
  return Math.max(100, Math.ceil(span / 10 / g) * g);
}

/**
 * Generates an optional SVG overlay for `doc.screenshot` so an AI agent can read
 * exact world coordinates (grid + rulers), component refs/ids/pins, and ERC markers
 * directly from the rendered PNG without modifying the document.
 */
export function buildVisionOverlay(
  doc: CircuitDoc,
  box: Rect,
  opts: { grid?: boolean; annotate?: boolean; theme: 'light' | 'dark' },
): string {
  const parts: string[] = [];
  const dark = opts.theme === 'dark';

  if (opts.grid) {
    const gridColor = dark ? 'rgba(255,255,255,0.09)' : 'rgba(15,23,42,0.09)';
    const axisColor = dark ? 'rgba(192,132,252,0.35)' : 'rgba(124,58,237,0.32)';
    const labelBg = dark ? 'rgba(15,14,12,0.82)' : 'rgba(255,255,255,0.86)';
    const labelFg = dark ? '#c4b5fd' : '#6d28d9';
    const step = niceStep(Math.max(box.w, box.h), doc.settings.grid);
    const x0 = Math.ceil(box.x / step) * step;
    const y0 = Math.ceil(box.y / step) * step;
    const lines: string[] = [];
    const labels: string[] = [];

    for (let x = x0; x <= box.x + box.w; x += step) {
      const zero = Math.abs(x) < 1e-6;
      lines.push(
        `<line x1="${x}" y1="${box.y}" x2="${x}" y2="${box.y + box.h}" stroke="${zero ? axisColor : gridColor}" stroke-width="${zero ? 1.2 : 0.75}"${zero ? '' : ' stroke-dasharray="3 3"'}/>`,
      );
      const txt = String(Math.round(x));
      const tw = txt.length * 5.6 + 6;
      labels.push(
        `<rect x="${x - tw / 2}" y="${box.y + 2}" width="${tw}" height="12" rx="3" fill="${labelBg}"/>` +
          `<text x="${x}" y="${box.y + 11}" text-anchor="middle" font-size="8.5" font-family="monospace" font-weight="600" fill="${labelFg}">${txt}</text>`,
      );
    }
    for (let y = y0; y <= box.y + box.h; y += step) {
      const zero = Math.abs(y) < 1e-6;
      lines.push(
        `<line x1="${box.x}" y1="${y}" x2="${box.x + box.w}" y2="${y}" stroke="${zero ? axisColor : gridColor}" stroke-width="${zero ? 1.2 : 0.75}"${zero ? '' : ' stroke-dasharray="3 3"'}/>`,
      );
      const txt = String(Math.round(y));
      const tw = txt.length * 5.6 + 6;
      labels.push(
        `<rect x="${box.x + 2}" y="${y - 6}" width="${tw}" height="12" rx="3" fill="${labelBg}"/>` +
          `<text x="${box.x + 5}" y="${y + 3}" font-size="8.5" font-family="monospace" font-weight="600" fill="${labelFg}">${txt}</text>`,
      );
    }
    parts.push(`<g class="agent-vision-grid">${lines.join('')}${labels.join('')}</g>`);
  }

  if (opts.annotate) {
    const pinFill = dark ? '#38bdf8' : '#0284c7';
    const pinBg = dark ? 'rgba(15,14,12,0.85)' : 'rgba(255,255,255,0.9)';
    const badgeBg = dark ? 'rgba(192,132,252,0.22)' : 'rgba(124,58,237,0.12)';
    const badgeStroke = dark ? '#c084fc' : '#7c3aed';
    const badgeText = dark ? '#f3e8ff' : '#5b21b6';
    const items: string[] = [];

    for (const it of Object.values(doc.items)) {
      if (it.hidden) continue;
      if (it.type === 'component') {
        const def = instanceSymbol(doc, it);
        // Pin dots + pin id/name micro-labels
        for (const p of def.ports) {
          const pos = portPosition(doc, it, p.id);
          if (!pos) continue;
          const label = p.name && p.name !== p.id ? p.name : p.id;
          const ox = pos.dir.x * 9;
          const oy = pos.dir.y * 9;
          const tw = label.length * 4.8 + 4;
          items.push(
            `<circle cx="${r1(pos.pt.x)}" cy="${r1(pos.pt.y)}" r="2.6" fill="${pinFill}" stroke="${pinBg}" stroke-width="1"/>` +
              `<rect x="${r1(pos.pt.x + ox - tw / 2)}" y="${r1(pos.pt.y + oy - 5)}" width="${r1(tw)}" height="10" rx="2" fill="${pinBg}"/>` +
              `<text x="${r1(pos.pt.x + ox)}" y="${r1(pos.pt.y + oy + 2.8)}" text-anchor="middle" font-size="7.5" font-family="monospace" font-weight="700" fill="${pinFill}">${esc(label)}</text>`,
          );
        }
        // Compact ref + (x,y) tag above component bounds
        const b = itemBounds(doc, it);
        if (b) {
          const tag = `${it.ref || it.id} (${Math.round(it.x)},${Math.round(it.y)})`;
          const tw = tag.length * 4.8 + 6;
          items.push(
            `<rect x="${r1(b.x)}" y="${r1(b.y - 13)}" width="${r1(tw)}" height="11" rx="3" fill="${badgeBg}" stroke="${badgeStroke}" stroke-width="0.7"/>` +
              `<text x="${r1(b.x + 3)}" y="${r1(b.y - 4.8)}" font-size="7.5" font-family="monospace" font-weight="600" fill="${badgeText}">${esc(tag)}</text>`,
          );
        }
      }
    }

    // ERC issue markers so the AI sees electrical problems directly in the image
    const { active } = splitIgnored(runErc(doc), doc.settings.ercIgnored);
    for (const iss of active.slice(0, 60)) {
      if (!iss.at) continue;
      const col = iss.severity === 'error' ? '#ef4444' : '#f59e0b';
      items.push(
        `<circle cx="${r1(iss.at.x)}" cy="${r1(iss.at.y)}" r="7" fill="none" stroke="${col}" stroke-width="1.6" stroke-dasharray="3 2"/>` +
          `<circle cx="${r1(iss.at.x)}" cy="${r1(iss.at.y)}" r="2" fill="${col}"/>`,
      );
    }

    parts.push(`<g class="agent-vision-annotate">${items.join('')}</g>`);
  }

  return parts.join('');
}

/**
 * Single-call spatial + electrical inspection for AI agents: combines bounds,
 * user viewport & selection, all parts with pin coordinates + nets, layout
 * quality checks (overlaps, off-grid items, dangling wires), and ERC results.
 */
export function inspectLayout(doc: CircuitDoc, page: string, includeErc = true) {
  const view = viewDoc(doc, page);
  const grid = view.settings.grid || 10;
  const nets = computeNets(doc);
  const items = Object.values(view.items).filter((i) => !i.hidden);
  const comps = items.filter((i): i is ComponentItem => i.type === 'component');
  const wires = items.filter((i): i is WireItem => i.type === 'wire');
  const junctions = items.filter((i): i is JunctionItem => i.type === 'junction');

  // Parts with pin positions and net names
  const partBoxes: { id: string; ref: string; box: Rect }[] = [];
  const parts = comps.map((c) => {
    const def = instanceSymbol(view, c);
    const b = itemBounds(view, c);
    if (b) partBoxes.push({ id: c.id, ref: c.ref, box: b });
    const pins = def.ports.map((p) => {
      const pos = portPosition(view, c, p.id)!;
      const net = nets.find((n) => n.pins.some((q) => q.comp === c.id && q.port === p.id));
      const side = pos.dir.x < 0 ? 'left' : pos.dir.x > 0 ? 'right' : pos.dir.y < 0 ? 'top' : 'bottom';
      return { id: p.id, name: p.name, x: r1(pos.pt.x), y: r1(pos.pt.y), side, net: net?.name ?? null };
    });
    return {
      id: c.id,
      ref: c.ref,
      symbol: c.symbol,
      value: c.value,
      x: r1(c.x),
      y: r1(c.y),
      rot: c.rot,
      ...(c.flipX ? { flipX: true } : {}),
      bounds: b ? { x: r1(b.x), y: r1(b.y), w: r1(b.w), h: r1(b.h) } : null,
      pins,
    };
  });

  // Detect overlapping component bounding boxes (shrunk slightly so touching edges don't false-positive)
  const overlaps: { a: string; b: string }[] = [];
  const shrink = (r: Rect, m: number): Rect => ({ x: r.x + m, y: r.y + m, w: Math.max(0, r.w - 2 * m), h: Math.max(0, r.h - 2 * m) });
  for (let i = 0; i < partBoxes.length; i++) {
    const ai = shrink(partBoxes[i].box, 3);
    if (ai.w <= 0 || ai.h <= 0) continue;
    for (let j = i + 1; j < partBoxes.length; j++) {
      const bj = shrink(partBoxes[j].box, 3);
      if (bj.w > 0 && bj.h > 0 && rectsIntersect(ai, bj)) {
        overlaps.push({ a: partBoxes[i].ref || partBoxes[i].id, b: partBoxes[j].ref || partBoxes[j].id });
      }
    }
  }

  // Detect off-grid components / junctions
  const isOff = (v: number) => Math.abs(v - Math.round(v / grid) * grid) > 0.25;
  const offGrid: { id: string; ref?: string; x: number; y: number }[] = [];
  for (const c of comps) {
    if (isOff(c.x) || isOff(c.y)) offGrid.push({ id: c.id, ref: c.ref, x: r1(c.x), y: r1(c.y) });
  }
  for (const j of junctions) {
    if (isOff(j.x) || isOff(j.y)) offGrid.push({ id: j.id, x: r1(j.x), y: r1(j.y) });
  }

  // Detect dangling free wire ends
  const danglingWires: { id: string; end: 'a' | 'b'; x: number; y: number }[] = [];
  for (const w of wires) {
    const pts = wirePolyline(view, w);
    if (w.a.kind === 'free' && pts[0]) danglingWires.push({ id: w.id, end: 'a', x: r1(pts[0].x), y: r1(pts[0].y) });
    if (w.b.kind === 'free' && pts.length) {
      const last = pts[pts.length - 1];
      danglingWires.push({ id: w.id, end: 'b', x: r1(last.x), y: r1(last.y) });
    }
  }

  // User's live viewport & selection context
  const s = S();
  const userPage = resolvePage(sharedDoc(), s.page);
  const zoom = s.view.zoom || 1;
  const viewport: Rect = {
    x: r1(-s.view.x / zoom),
    y: r1(-s.view.y / zoom),
    w: r1(s.canvasSize.w / zoom),
    h: r1(s.canvasSize.h / zoom),
  };
  const userSelection = s.selection
    .map((id) => doc.items[id])
    .filter(Boolean)
    .map((it) => ({
      id: it.id,
      type: it.type,
      ...(it.type === 'component' ? { ref: it.ref, symbol: it.symbol, value: it.value } : {}),
      ...(it.type === 'wire' && it.label ? { label: it.label } : {}),
      ...(it.type === 'shape' && it.text ? { text: it.text.slice(0, 80) } : {}),
    }));

  const b = docBounds(view);
  const out: Record<string, unknown> = {
    page,
    grid,
    bounds: b ? { x: r1(b.x), y: r1(b.y), w: r1(b.w), h: r1(b.h) } : null,
    counts: { parts: comps.length, wires: wires.length, junctions: junctions.length, shapes: items.filter((i) => i.type === 'shape').length, nets: nets.length },
    userView: { page: userPage, samePage: userPage === page, zoom: r1(zoom), viewport, selection: userSelection },
    parts,
    layoutIssues: { overlaps, offGrid, danglingWires },
  };

  if (includeErc) {
    const { active, ignored } = splitIgnored(runErc(doc), doc.settings.ercIgnored);
    const onPage = active.filter((i) => !i.items.length || i.items.some((id) => view.items[id]));
    out.erc = {
      errors: onPage.filter((i) => i.severity === 'error').length,
      warnings: onPage.filter((i) => i.severity === 'warning').length,
      ignored: ignored.length,
      issues: onPage,
    };
  }

  return out;
}
