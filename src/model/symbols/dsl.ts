import type { SymbolPage } from '../symbolPage';
import type { Fill, FieldDef, PortDef, Prim, PrimStyle, Side, SymbolDef, VariantRef } from '../types';

/**
 * A colour a primitive may carry: hex, a name, or a CSS colour function (rgb(), hsl(), oklch()…).
 * Function arguments are limited to numbers, units and separators, so nothing else (quotes,
 * braces, `;`, url(…)) can ride along into the drawn SVG.
 */
const COLOUR = /^(#[0-9a-f]{3,8}|[a-z]+|(?:rgba?|hsla?|hwb|lab|lch|oklab|oklch|color)\([\d\s.,%a-z/+-]{1,80}\))$/i;

/**
 * Splits DSL text into commands: at newlines and at `;`, except a `;` escaped as `\;` (text
 * commands write a `;` in their text that way, see primsToDsl).
 */
function commands(src: string): string[] {
  const out: string[] = [];
  let cur = '';
  for (let i = 0; i < src.length; i++) {
    const ch = src[i];
    if (ch === '\\' && (src[i + 1] === ';' || src[i + 1] === '\\')) {
      cur += ch + src[++i];
      continue;
    }
    if (ch === '\n' || ch === ';') {
      out.push(cur);
      cur = '';
      continue;
    }
    cur += ch;
  }
  out.push(cur);
  return out;
}

const escapeText = (t: string) => t.replace(/\\/g, '\\\\').replace(/;/g, '\\;').replace(/[\r\n]+/g, ' ');
const unescapeText = (t: string) => t.replace(/\\([\\;])/g, '$1');

/**
 * Symbol DSL — one command per line (or separated by `;`). Coordinates are in
 * symbol-local pixels, origin top-left, y pointing down.
 *
 *   W w                      stroke width for following commands (default 2)
 *   SC colour | -            line colour for following commands (- = theme ink)
 *   FC colour | -            fill colour of following filled shapes (- = line colour)
 *   DA 1 | 0                 dashed outlines for following commands
 *   L x1 y1 x2 y2 …          open polyline
 *   D x1 y1 x2 y2 …          dashed polyline
 *   G x1 y1 x2 y2 …          closed polygon   (GF = filled, GB = background-filled)
 *   R x y w h [rx]           rectangle        (RF, RB)
 *   C cx cy r                circle           (CF, CB)
 *   E cx cy rx ry            ellipse          (EF, EB)
 *   A cx cy r a1 a2          arc, degrees clockwise from +x, drawn a1 → a2
 *   P <svg path data>        raw SVG path     (PF, PB)
 *   T x y size s|m|e text…   text (anchor start / middle / end)
 *   # comment
 *
 * Ports:  "name:x,y name2:x,y" — side is inferred from the closest edge.
 */
export function parseDraw(src: string): Prim[] {
  const out: Prim[] = [];
  let w: number | undefined;
  const style: PrimStyle = {};
  // every primitive takes the style in force where it is drawn
  const prims = { push: (p: Prim) => out.push({ ...p, ...style, ...(p.dash ? { dash: true } : {}) } as Prim) };
  for (const raw of commands(src)) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    const m = /^([A-Z]{1,2})\s*(.*)$/.exec(line);
    if (!m) throw new Error(`Cannot parse "${line}"`);
    const [, cmd, rest] = m;
    if (cmd === 'SC' || cmd === 'FC') {
      const v = rest.trim();
      if (v !== '-' && !COLOUR.test(v)) throw new Error(`Bad colour in "${line}"`);
      const key = cmd === 'SC' ? 'color' : 'fc';
      if (v === '-') delete style[key];
      else style[key] = v;
      continue;
    }
    if (cmd === 'DA') {
      if (rest.trim() === '1') style.dash = true;
      else delete style.dash;
      continue;
    }
    const op = cmd[0];
    const mod = cmd[1];
    const fill: Fill = mod === 'F' ? 'solid' : mod === 'B' ? 'bg' : 'none';
    if (op === 'P') {
      prims.push({ t: 'path', d: rest, fill, w });
      continue;
    }
    if (op === 'T') {
      const tm = /^(-?[\d.]+)\s+(-?[\d.]+)\s+([\d.]+)\s+([sme])\s+(.*)$/.exec(rest);
      if (!tm) throw new Error(`Bad text "${line}"`);
      const anchor = tm[4] === 's' ? 'start' : tm[4] === 'e' ? 'end' : 'middle';
      prims.push({ t: 'text', x: +tm[1], y: +tm[2], size: +tm[3], anchor, text: unescapeText(tm[5]) });
      continue;
    }
    const n = rest.split(/[\s,]+/).filter(Boolean).map(Number);
    if (n.some((v) => Number.isNaN(v))) throw new Error(`Bad number in "${line}"`);
    switch (op) {
      case 'W':
        w = n[0];
        break;
      case 'L':
        need(n, 4, line);
        prims.push({ t: 'line', pts: n, w });
        break;
      case 'D':
        need(n, 4, line);
        prims.push({ t: 'line', pts: n, w, dash: true });
        break;
      case 'G':
        need(n, 6, line);
        prims.push({ t: 'poly', pts: n, fill, w });
        break;
      case 'R':
        need(n, 4, line);
        prims.push({ t: 'rect', x: n[0], y: n[1], w: n[2], h: n[3], rx: n[4], fill, sw: w });
        break;
      case 'C':
        need(n, 3, line);
        prims.push({ t: 'circle', cx: n[0], cy: n[1], r: n[2], fill, w });
        break;
      case 'E':
        need(n, 4, line);
        prims.push({ t: 'ellipse', cx: n[0], cy: n[1], rx: n[2], ry: n[3], fill, w });
        break;
      case 'A':
        need(n, 5, line);
        prims.push({ t: 'arc', cx: n[0], cy: n[1], r: n[2], a1: n[3], a2: n[4], w });
        break;
      default:
        throw new Error(`Unknown command "${cmd}"`);
    }
  }
  return out;
}

function need(n: number[], count: number, line: string) {
  if (n.length < count) throw new Error(`"${line}" needs at least ${count} numbers`);
}

export function parsePorts(src: string, w: number, h: number): PortDef[] {
  const ports: PortDef[] = [];
  for (const tok of src.trim().split(/\s+/).filter(Boolean)) {
    const m = /^(.+):(-?[\d.]+),(-?[\d.]+)$/.exec(tok);
    if (!m) throw new Error(`Bad port "${tok}" (expected name:x,y)`);
    const x = +m[2];
    const y = +m[3];
    ports.push({ id: m[1], name: m[1].replace(/_/g, ' '), x, y, side: inferSide(x, y, w, h) });
  }
  return ports;
}

export function inferSide(x: number, y: number, w: number, h: number): Side {
  const d: [Side, number][] = [
    ['left', x],
    ['right', w - x],
    ['top', y],
    ['bottom', h - y],
  ];
  d.sort((a, b) => a[1] - b[1]);
  return d[0][0];
}

export interface SymbolSpec {
  w: number;
  h: number;
  draw: string;
  ports: string;
  prefix: string;
  value?: string;
  fields?: FieldDef[] | string;
  keywords?: string;
  hideLabels?: boolean;
  valueIsLabel?: boolean;
  /** This drawing is a "type" of another symbol. */
  variantOf?: string;
  /** Label of this type, e.g. "Type B — source arrow". */
  variantName?: string;
  /** Alternative drawings offered for this symbol. */
  variants?: VariantRef[];
  /** Drawing of the closed state (switches), offered as an open/closed toggle. */
  closed?: string;
}

/** Field shorthand: "Power rating=0.25W, Tolerance=±5%". */
export function parseFields(f: FieldDef[] | string | undefined): FieldDef[] | undefined {
  if (!f) return undefined;
  if (Array.isArray(f)) return f;
  return f
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean)
    .map((s) => {
      const [label, def] = s.split('=').map((p) => p.trim());
      return { key: label.toLowerCase().replace(/[^a-z0-9]+/g, '_'), label, default: def };
    });
}

/**
 * Groups a base symbol with its alternative drawings. Returns them as a flat
 * list (base first) and records the variant refs on the base so the library can
 * offer a type picker. The variant defs carry `variantOf`/`variantName`.
 */
export function types(base: SymbolDef, ...variants: SymbolDef[]): SymbolDef[] {
  if (variants.length) base.variants = variants.map((v) => ({ id: v.id, name: v.variantName ?? v.name }));
  return [base, ...variants];
}

export function sym(id: string, name: string, category: string, s: SymbolSpec): SymbolDef {
  return {
    id,
    name,
    category,
    keywords: s.keywords,
    w: s.w,
    h: s.h,
    prims: parseDraw(s.draw),
    ports: parsePorts(s.ports, s.w, s.h),
    prefix: s.prefix,
    value: s.value,
    fields: parseFields(s.fields),
    hideLabels: s.hideLabels,
    valueIsLabel: s.valueIsLabel,
    variantOf: s.variantOf,
    variantName: s.variantName,
    variants: s.variants,
    closedPrims: s.closed ? parseDraw(s.closed) : undefined,
  };
}

/** Serialisable source for a user symbol (round-trips through the symbol editor). */
export interface SymbolSource {
  id: string;
  name: string;
  category: string;
  w: number;
  h: number;
  draw: string;
  ports: string;
  prefix: string;
  value: string;
  fields: string;
  keywords: string;
  /** Hide the reference/value labels by default (power rails, labels…). */
  hideLabels?: boolean;
  /** Symbol whose value is shown as the main label (net labels, rails). */
  valueIsLabel?: boolean;
  /** Drawing of the closed state (switches), offered as an open/closed toggle. */
  closed?: string;
  /** Id of the symbol this drawing is a "type" of, if any. */
  variantOf?: string;
  /** Label of this type. */
  variantName?: string;
  /** Alternative drawings offered for this symbol. */
  variants?: VariantRef[];
  /** The editor page the symbol was drawn on, so it reopens as it was left (see model/symbolPage). */
  page?: SymbolPage;
}

export function compileSource(src: SymbolSource): SymbolDef {
  const def = sym(src.id, src.name || 'Untitled', src.category || 'My symbols', {
    w: src.w,
    h: src.h,
    draw: src.draw,
    ports: src.ports,
    prefix: src.prefix || 'U',
    value: src.value,
    fields: src.fields,
    keywords: src.keywords,
    hideLabels: src.hideLabels,
    valueIsLabel: src.valueIsLabel,
    closed: src.closed,
    variantOf: src.variantOf || undefined,
    variantName: src.variantName || undefined,
    variants: src.variants,
  });
  def.custom = true;
  def.source = JSON.stringify(src);
  return def;
}

export function sourceOf(def: SymbolDef): SymbolSource {
  if (def.source) {
    try {
      const parsed = JSON.parse(def.source) as SymbolSource;
      // older sources may pre-date the variant fields
      if (def.variantOf && parsed.variantOf === undefined) parsed.variantOf = def.variantOf;
      if (def.variantName && parsed.variantName === undefined) parsed.variantName = def.variantName;
      // the symbol itself is authoritative: these may have changed since the source was written
      parsed.hideLabels = def.hideLabels;
      parsed.valueIsLabel = def.valueIsLabel;
      parsed.closed = def.closedPrims ? primsToDsl(def.closedPrims) : undefined;
      parsed.variants = def.variants;
      return parsed;
    } catch {
      /* fall through */
    }
  }
  return {
    id: def.id,
    name: def.name,
    category: def.category,
    w: def.w,
    h: def.h,
    draw: primsToDsl(def.prims),
    ports: def.ports.map((p) => `${p.id}:${p.x},${p.y}`).join(' '),
    prefix: def.prefix,
    value: def.value ?? '',
    fields: (def.fields ?? []).map((f) => (f.default ? `${f.label}=${f.default}` : f.label)).join(', '),
    keywords: def.keywords ?? '',
    hideLabels: def.hideLabels,
    valueIsLabel: def.valueIsLabel,
    closed: def.closedPrims ? primsToDsl(def.closedPrims) : undefined,
    variantOf: def.variantOf,
    variantName: def.variantName,
    variants: def.variants,
  };
}

const r = (v: number) => +v.toFixed(2);
const mod = (f: Fill) => (f === 'solid' ? 'F' : f === 'bg' ? 'B' : '');

/** Converts primitives back into DSL text (used to edit built-in symbols). */
export function primsToDsl(prims: Prim[]): string {
  const out: string[] = [];
  let w: number | undefined;
  const width = (pw: number | undefined) => {
    if (pw !== w) {
      out.push(`W ${pw ?? 2}`);
      w = pw;
    }
  };
  let color: string | undefined;
  let fc: string | undefined;
  let dash = false;
  const styled = (p: Prim) => {
    if (p.color !== color) out.push(`SC ${(color = p.color) ?? '-'}`);
    if (p.fc !== fc) out.push(`FC ${(fc = p.fc) ?? '-'}`);
    // a dashed line has its own command; anything else follows DA
    const want = p.t === 'line' ? dash && !!p.dash : !!p.dash;
    if (want !== dash) out.push(`DA ${(dash = want) ? 1 : 0}`);
  };
  for (const p of prims) {
    styled(p);
    switch (p.t) {
      case 'line':
        width(p.w);
        out.push(`${p.dash && !dash ? 'D' : 'L'} ${p.pts.map(r).join(' ')}`);
        break;
      case 'poly':
        width(p.w);
        out.push(`G${mod(p.fill)} ${p.pts.map(r).join(' ')}`);
        break;
      case 'rect':
        width(p.sw);
        out.push(`R${mod(p.fill)} ${[p.x, p.y, p.w, p.h].map(r).join(' ')}${p.rx ? ` ${p.rx}` : ''}`);
        break;
      case 'circle':
        width(p.w);
        out.push(`C${mod(p.fill)} ${r(p.cx)} ${r(p.cy)} ${r(p.r)}`);
        break;
      case 'ellipse':
        width(p.w);
        out.push(`E${mod(p.fill)} ${r(p.cx)} ${r(p.cy)} ${r(p.rx)} ${r(p.ry)}`);
        break;
      case 'arc':
        width(p.w);
        out.push(`A ${r(p.cx)} ${r(p.cy)} ${r(p.r)} ${r(p.a1)} ${r(p.a2)}`);
        break;
      case 'path':
        width(p.w);
        out.push(`P${mod(p.fill)} ${p.d}`);
        break;
      case 'text':
        out.push(`T ${r(p.x)} ${r(p.y)} ${p.size} ${p.anchor[0]} ${escapeText(p.text)}`);
        break;
    }
  }
  return out.join('\n');
}
