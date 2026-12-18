import { itemBounds } from '../model/doc';
import { runErc, splitIgnored } from '../model/erc';
import { rectsIntersect } from '../model/geometry';
import { instanceSymbol } from '../model/registry';
import type { CircuitDoc, Rect } from '../model/types';
import { portPosition } from '../model/wires';

/**
 * The "agent vision" overlay drawn on top of a rendered circuit: world
 * coordinate rulers, part ref + (x,y) tags, pin labels and ERC markers. Pure
 * (no app store), so both the live editor's doc.screenshot and the headless
 * MCP server's circuit_view use the very same picture.
 */

const r1 = (v: number) => Math.round(v * 100) / 100;
const esc = (s: string) => s.replace(/[<>&"']/g, (c) => `&#${c.charCodeAt(0)};`);

/** Picks a clean grid/ruler step (20, 50, 100, 200, 500…) that gives ~6–14 ticks along the longer side. */
export function niceStep(span: number, baseGrid: number): number {
  const g = Math.max(5, Math.round(baseGrid || 10));
  const candidates = [g * 2, g * 5, g * 10, g * 20, g * 50, g * 100, 50, 100, 200, 500, 1000].filter((v) => v >= g).sort((a, b) => a - b);
  for (const step of candidates) if (span / step <= 14) return step;
  return Math.max(100, Math.ceil(span / 10 / g) * g);
}

export interface VisionOpts {
  grid?: boolean;
  annotate?: boolean;
  includeErc?: boolean;
  theme: 'light' | 'dark';
  /**
   * The document the rules check runs on. Pass the whole document when `doc`
   * is a crop (a selection or a clipped area): checking a crop alone reports
   * every pin whose wire was cut away as unconnected. Defaults to `doc`.
   */
  ercDoc?: CircuitDoc;
}

/**
 * SVG markup (world coordinates) for an agent to read exact coordinates (grid
 * + rulers), part refs / positions / pins and ERC markers straight from a
 * rendered PNG. Only what falls inside `box` is drawn.
 */
export function buildVisionOverlay(doc: CircuitDoc, box: Rect, opts: VisionOpts): string {
  const parts: string[] = [];
  const dark = opts.theme === 'dark';
  const inBox = (x: number, y: number, m = 0) => x >= box.x - m && x <= box.x + box.w + m && y >= box.y - m && y <= box.y + box.h + m;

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
      lines.push(`<line x1="${x}" y1="${box.y}" x2="${x}" y2="${box.y + box.h}" stroke="${zero ? axisColor : gridColor}" stroke-width="${zero ? 1.2 : 0.75}"${zero ? '' : ' stroke-dasharray="3 3"'}/>`);
      const txt = String(Math.round(x));
      const tw = txt.length * 5.6 + 6;
      labels.push(
        `<rect x="${x - tw / 2}" y="${box.y + 2}" width="${tw}" height="12" rx="3" fill="${labelBg}"/>` +
          `<text x="${x}" y="${box.y + 11}" text-anchor="middle" font-size="8.5" font-family="monospace" font-weight="600" fill="${labelFg}">${txt}</text>`,
      );
    }
    for (let y = y0; y <= box.y + box.h; y += step) {
      const zero = Math.abs(y) < 1e-6;
      lines.push(`<line x1="${box.x}" y1="${y}" x2="${box.x + box.w}" y2="${y}" stroke="${zero ? axisColor : gridColor}" stroke-width="${zero ? 1.2 : 0.75}"${zero ? '' : ' stroke-dasharray="3 3"'}/>`);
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
      if (it.hidden || it.type !== 'component') continue;
      const b = itemBounds(doc, it);
      if (b && !rectsIntersect(b, box)) continue;
      const def = instanceSymbol(doc, it);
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
      if (b) {
        const tag = `${it.ref || it.id} (${Math.round(it.x)},${Math.round(it.y)})`;
        const tw = tag.length * 4.8 + 6;
        items.push(
          `<rect x="${r1(b.x)}" y="${r1(b.y - 13)}" width="${r1(tw)}" height="11" rx="3" fill="${badgeBg}" stroke="${badgeStroke}" stroke-width="0.7"/>` +
            `<text x="${r1(b.x + 3)}" y="${r1(b.y - 4.8)}" font-size="7.5" font-family="monospace" font-weight="600" fill="${badgeText}">${esc(tag)}</text>`,
        );
      }
    }
    parts.push(`<g class="agent-vision-annotate">${items.join('')}</g>`);
  }

  if (opts.includeErc) {
    const items: string[] = [];
    // ERC markers, from the whole document (a crop alone would show false "unconnected" errors)
    const ercDoc = opts.ercDoc ?? doc;
    const { active } = splitIgnored(runErc(ercDoc), ercDoc.settings.ercIgnored);
    let shown = 0;
    for (const iss of active) {
      if (!iss.at || !inBox(iss.at.x, iss.at.y, 4)) continue;
      // an issue of another page can sit at the same coordinates
      if (ercDoc !== doc && iss.items.length && !iss.items.some((id) => doc.items[id])) continue;
      if (++shown > 60) break;
      const col = iss.severity === 'error' ? '#ef4444' : '#f59e0b';
      items.push(
        `<circle cx="${r1(iss.at.x)}" cy="${r1(iss.at.y)}" r="7" fill="none" stroke="${col}" stroke-width="1.6" stroke-dasharray="3 2"/>` +
          `<circle cx="${r1(iss.at.x)}" cy="${r1(iss.at.y)}" r="2" fill="${col}"/>`,
      );
    }
    if (items.length) parts.push(`<g class="agent-vision-erc">${items.join('')}</g>`);
  }

  return parts.join('');
}
