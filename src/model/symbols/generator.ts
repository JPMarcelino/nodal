import type { PortDef, Prim, Side } from '../types';
import { measureText } from '../geometry';

export type BodyShape = 'box' | 'triangle' | 'circle';

export interface GenOptions {
  shape: BodyShape;
  left: string[];
  right: string[];
  top: string[];
  bottom: string[];
  title: string;
  pitch: number;
  lead: number;
  numbers: boolean;
}

const c20 = (v: number) => Math.ceil(v / 20) * 20;
const n10 = (v: number) => Math.round(v / 10) * 10;
/** `n` slots `pitch` apart, centred on `mid` (snapped to the 10 px grid). */
const centred = (n: number, mid: number, pitch: number) => Array.from({ length: n }, (_, i) => n10(mid + (i - (n - 1) / 2) * pitch));

/**
 * Builds a symbol drawing from pin names: a body (box, amplifier triangle or
 * circle), a lead out to each pin, the pin names inside the body and, if asked,
 * pin numbers counted anticlockwise from the top left as on an IC.
 */
export function generateSymbol(o: GenOptions) {
  const { shape, left: L, right: R, top: T, bottom: B, pitch: p, lead } = o;
  const x0 = L.length ? lead : 0;
  const y0 = T.length ? lead : 0;
  const widest = (names: string[], size: number) => Math.max(0, ...names.map(name => measureText(name, size).w));
  const verticalPitch = Math.max(p, Math.ceil((widest([...T, ...B], 8) + 10) / 10) * 10);
  const titleWidth = o.title ? measureText(o.title, 11).w : 0;
  // Leave room on either side of a centred title, even on an asymmetric part.
  const labelWidth = Math.max(widest(L, 9), widest(R, 9)) * 2 + titleWidth + 26;
  const columnWidth = (Math.max(T.length, B.length) + 1) * verticalPitch;
  let bodyW: number;
  let bodyH: number;
  if (shape === 'box') {
    const rows = Math.max(L.length, R.length, 1);
    bodyW = Math.max(60, c20(labelWidth), c20(columnWidth));
    bodyH = Math.max(T.length || B.length ? 60 : 40, c20((rows + 1) * p));
  } else if (shape === 'triangle') {
    bodyH = Math.max(60, c20((Math.max(L.length, R.length, 1) + 1) * p));
    bodyW = Math.max(bodyH, c20(columnWidth * 2), c20(labelWidth));
  } else {
    bodyW = bodyH = Math.max(40, c20(labelWidth), c20(columnWidth), c20((Math.max(L.length, R.length, 1) + 1) * p));
  }
  const x1 = x0 + bodyW;
  const y1 = y0 + bodyH;
  const w = x1 + (R.length ? lead : 0);
  const h = y1 + (B.length ? lead : 0);
  const xc = (x0 + x1) / 2;
  const yc = (y0 + y1) / 2;
  const r = bodyW / 2;
  const prims: Prim[] = [];
  if (shape === 'box') prims.push({ t: 'rect', x: x0, y: y0, w: bodyW, h: bodyH, rx: 2, fill: 'bg' });
  else if (shape === 'triangle') prims.push({ t: 'poly', pts: [x0, y0, x1, yc, x0, y1], fill: 'bg' });
  else prims.push({ t: 'circle', cx: xc, cy: yc, r, fill: 'bg' });

  // where each pin sits (p*) and where its lead meets the body (b*)
  type Spot = { name: string; side: Side; px: number; py: number; bx: number; by: number };
  const along = (n: number) => centred(n, yc, p);
  const circleEdge = (d: number) => Math.sqrt(Math.max(0, r * r - d * d));
  const spots: Record<Side, Spot[]> = { left: [], right: [], top: [], bottom: [] };
  along(L.length).forEach((y, i) => {
    const bx = shape === 'circle' ? xc - circleEdge(y - yc) : x0;
    spots.left.push({ name: L[i], side: 'left', px: 0, py: y, bx, by: y });
  });
  along(R.length).forEach((y, i) => {
    const bx = shape === 'circle' ? xc + circleEdge(y - yc) : shape === 'triangle' ? x0 + bodyW * (1 - Math.abs(y - yc) / (bodyH / 2)) : x1;
    spots.right.push({ name: R[i], side: 'right', px: w, py: y, bx, by: y });
  });
  centred(T.length, xc, verticalPitch).forEach((x, i) => {
    const by = shape === 'circle' ? yc - circleEdge(x - xc) : shape === 'triangle' ? y0 + ((bodyH / 2) * (x - x0)) / bodyW : y0;
    spots.top.push({ name: T[i], side: 'top', px: x, py: 0, bx: x, by });
  });
  centred(B.length, xc, verticalPitch).forEach((x, i) => {
    const by = shape === 'circle' ? yc + circleEdge(x - xc) : shape === 'triangle' ? y1 - ((bodyH / 2) * (x - x0)) / bodyW : y1;
    spots.bottom.push({ name: B[i], side: 'bottom', px: x, py: h, bx: x, by });
  });

  const ports: PortDef[] = [];
  const used = new Set<string>();
  const pinLabels: number[] = [];
  // anticlockwise from the top left: left down, bottom across, right up, top back
  const order = [...spots.left, ...spots.bottom, ...[...spots.right].reverse(), ...[...spots.top].reverse()];
  order.forEach((s, k) => {
    const rb = (v: number) => Math.round(v * 100) / 100;
    prims.push({ t: 'line', pts: [s.px, s.py, rb(s.bx), rb(s.by)] });
    const label = !(shape === 'triangle' && s.side === 'right');
    pinLabels.push(label ? prims.length : -1);
    if (label) {
      if (s.side === 'left') prims.push({ t: 'text', x: rb(s.bx + 4), y: s.by + 3.5, size: 9, anchor: 'start', text: s.name });
      else if (s.side === 'right') prims.push({ t: 'text', x: rb(s.bx - 4), y: s.by + 3.5, size: 9, anchor: 'end', text: s.name });
      else if (s.side === 'top') prims.push({ t: 'text', x: s.bx, y: rb(s.by + 11), size: 8, anchor: 'middle', text: s.name });
      else prims.push({ t: 'text', x: s.bx, y: rb(s.by - 4), size: 8, anchor: 'middle', text: s.name });
    }
    if (o.numbers && lead >= 10) {
      const n = String(k + 1);
      if (s.side === 'left' || s.side === 'right') prims.push({ t: 'text', x: rb((s.px + s.bx) / 2), y: s.py - 3, size: 7, anchor: 'middle', text: n });
      else prims.push({ t: 'text', x: s.px + 3, y: rb((s.py + s.by) / 2 + 2.5), size: 7, anchor: 'start', text: n });
    }
    let id = s.name.replace(/[\s:,]/g, '_');
    while (used.has(id)) id += '_';
    used.add(id);
    ports.push({ id, name: s.name, x: s.px, y: s.py, side: s.side });
  });
  if (o.title) {
    const tx = shape === 'triangle' ? x0 + bodyW * 0.38 : xc;
    prims.push({ t: 'text', x: rb2(tx), y: yc + 4, size: shape === 'circle' ? 10 : 11, anchor: 'middle', text: o.title });
  }
  return { w, h, prims, ports, pinLabels };
}

const rb2 = (v: number) => Math.round(v * 100) / 100;

export type PinLists = Record<Side, string>;
export type GeneratorDraft = Omit<GenOptions, Side> & PinLists;
const sides: Side[] = ['left', 'right', 'top', 'bottom'];

export function validDraft(o?: GeneratorDraft): o is GeneratorDraft {
  return !!o && ['box', 'triangle', 'circle'].includes(o.shape) && typeof o.title === 'string'
    && typeof o.numbers === 'boolean' && [10, 20].includes(o.lead) && [20, 30, 40].includes(o.pitch)
    && sides.every(side => typeof o[side] === 'string');
}

/** Preserve index direction and notation, including padded indices such as A[03:00]. */
export function parsePinLists(input: PinLists) {
  const pins: Record<Side, string[]> = { left: [], right: [], top: [], bottom: [] };
  const names = new Map<string, Side>();
  const add = (side: Side, name: string) => {
    const key = name.replace(/[\s:,]/g, '_');
    if (names.has(key)) throw new Error(`“${name}” conflicts with a pin on the ${names.get(key)}. Give each pin a unique name.`);
    if (names.size >= 1024) throw new Error('Use up to 1,024 pins in one symbol.');
    names.set(key, side);
    pins[side].push(name);
  };
  for (const side of sides) {
    for (const raw of input[side].split(/[,\n\t]/)) {
      const name = raw.trim();
      if (!name) continue;
      const range = /^(.+?)(\[|<)(\d+):(\d+)(\]|>)$/.exec(name);
      if (!range) {
        if (/[\[<][^\]>]*:/.test(name)) throw new Error(`Check the range “${name}”. Try D[7:0] or D<0:7>.`);
        add(side, name);
        continue;
      }
      const [, base, open, first, last, close] = range;
      const a = Number(first), b = Number(last);
      if ((open === '[') !== (close === ']') || !Number.isSafeInteger(a) || !Number.isSafeInteger(b))
        throw new Error(`Invalid bus range “${name}”.`);
      const padding = /^0\d/.test(first) || /^0\d/.test(last) ? Math.max(first.length, last.length) : 0;
      for (let i = a; ; i += a < b ? 1 : -1) {
        add(side, base + open + String(i).padStart(padding, '0') + close);
        if (i === b) break;
      }
    }
  }
  return pins;
}

/** Two spreadsheet columns, pin name then side. Validate all rows before replacing the lists. */
export function parsePinTable(text: string): PinLists {
  const lists: PinLists = { left: '', right: '', top: '', bottom: '' };
  const rows = text.trim().split(/\r?\n/);
  rows.forEach((row, i) => {
    if (!row.trim()) return;
    const [name, edge, ...rest] = row.split(/[\t,]/).map(s => s.trim());
    if (!i && /^(pin|name|pin name)$/i.test(name) && /^side$/i.test(edge)) return;
    const side = sides.find(s => s === edge?.toLowerCase() || s[0] === edge?.toLowerCase());
    if (!side || !name || rest.length) throw new Error(`Row ${i + 1} needs a name and a side (left, right, top or bottom).`);
    lists[side] += (lists[side] ? '\n' : '') + name;
  });
  if (!Object.values(lists).some(Boolean)) throw new Error('Paste a pin name and side on each row.');
  parsePinLists(lists);
  return lists;
}
