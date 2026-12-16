import { makeComponent, makeShape, uid } from './doc';
import { instanceSymbol } from './registry';
import { measureTextShape } from './shapeText';
import type { CircuitDoc, Endpoint, Point } from './types';
import { portPosition } from './wires';

const symbols = new Map(Object.entries({ R: 'resistor', C: 'capacitor', L: 'inductor', D: 'diode', V: 'dc-source', LED: 'led' }));

function pair(v: unknown, key: string): Point {
  if (!Array.isArray(v) || v.length !== 2 || !v.every(Number.isFinite)) throw Error(`${key} needs [x,y]`);
  return { x: v[0], y: v[1] };
}

/** Named positions are drawing coordinates, independent of electrical net names.
 * Build the entire sketch before settling so intermediate elbows don't disappear. */
export function drawSchematic(doc: CircuitDoc, p: Record<string, unknown>) {
  const origin = pair(p.at ?? [0, 0], 'at');
  const step = p.step ?? 160;
  if (typeof step !== 'number' || !Number.isFinite(step) || step <= 0) throw Error('step must be positive');
  if (!p.nodes || typeof p.nodes !== 'object' || Array.isArray(p.nodes)) throw Error('nodes needs a map of names to [column,row]');
  if (!Array.isArray(p.branches) || !p.branches.length) throw Error('branches needs a list of [from,to,ref?,value?,symbol?]');
  const nodes = new Map<string, Point>();
  for (const [name, raw] of Object.entries(p.nodes)) {
    const q = pair(raw, name);
    nodes.set(name, { x: origin.x + q.x * step, y: origin.y + q.y * step });
  }
  const get = (name: string) => {
    const pt = nodes.get(name);
    if (!pt) throw Error(`Unknown node "${name}"`);
    return pt;
  };
  const parts = new Map<string, string>();
  const taken = new Set(Object.values(doc.items).flatMap(it => it.type === 'component' ? [it.ref] : []));
  const free = (pt: Point): Endpoint => ({ kind: 'free', ...pt });
  const wire = (a: Endpoint, b: Endpoint) => {
    const id = uid('w');
    doc.items[id] = { type: 'wire', id, a, b, pts: [] };
  };
  for (const [i, branch] of p.branches.entries()) {
    if (!Array.isArray(branch) || branch.length < 2 || branch.length > 5) throw Error(`branches[${i}] needs [from,to,ref?,value?,symbol?]`);
    const [from, to, ref, value, symbol] = branch;
    const a = get(from), b = get(to);
    const dx = b.x - a.x, dy = b.y - a.y;
    if (!!dx === !!dy) throw Error(`branches[${i}] needs distinct aligned nodes. Add a corner node for a bend.`);
    if (branch.length === 2) {
      wire(free(a), free(b));
      continue;
    }
    if (typeof ref !== 'string' || !ref.trim() || taken.has(ref)) throw Error(`branches[${i}] needs a unique part ref`);
    taken.add(ref);
    const key = symbol ?? symbols.get(ref.replace(/\d+$/, '').toUpperCase());
    if (typeof key !== 'string') throw Error(`${ref}: give the symbol id as the fifth field`);
    const c = makeComponent(doc, key, 0, 0);
    const def = instanceSymbol(doc, c);
    if (def.id !== key || def.ports.length !== 2) throw Error(`${ref}: use a two-pin symbol, or place + connect for "${key}"`);
    const [first, last] = def.ports;
    const pos = (id: string) => portPosition(doc, c, id)!.pt;
    for (const rot of [0, 90, 180, 270] as const) {
      c.rot = rot;
      const u = pos(first.id), v = pos(last.id);
      if ((v.x - u.x) * dy === (v.y - u.y) * dx && (v.x - u.x) * dx + (v.y - u.y) * dy > 0) break;
      if (rot === 270) throw Error(`${ref}: pins must share an axis`);
    }
    const u = pos(first.id), v = pos(last.id);
    if (Math.hypot(dx, dy) <= Math.hypot(v.x - u.x, v.y - u.y)) throw Error(`${ref}: increase step or space nodes farther apart`);
    c.x = (a.x + b.x - u.x - v.x) / 2;
    c.y = (a.y + b.y - u.y - v.y) / 2;
    c.ref = ref;
    c.showRef = p.showRefs !== false;
    if (value != null) { c.value = String(value); c.showValue = !!c.value; }
    doc.items[c.id] = c;
    parts.set(ref, c.id);
    wire(free(a), { kind: 'port', comp: c.id, port: first.id });
    wire({ kind: 'port', comp: c.id, port: last.id }, free(b));
  }
  if (p.grounds !== undefined && !Array.isArray(p.grounds)) throw Error('grounds needs node names');
  for (const name of p.grounds ?? []) {
    const a = get(name);
    const c = makeComponent(doc, 'gnd', 0, 0);
    const pin = instanceSymbol(doc, c).ports[0].id;
    const offset = portPosition(doc, c, pin)!.pt;
    c.x = a.x - offset.x;
    c.y = a.y + 20 - offset.y;
    doc.items[c.id] = c;
    wire(free(a), { kind: 'port', comp: c.id, port: pin });
  }
  for (const [name, text] of Object.entries(p.labels ?? {})) {
    const a = get(name);
    const s = makeShape(doc, 'text', a.x + 8, a.y, 0, 0);
    s.text = String(text);
    s.fontSize = 14;
    s.bold = true;
    const m = measureTextShape(s);
    s.w = m.w;
    s.h = m.h;
    s.y -= s.h + 6;
    doc.items[s.id] = s;
  }
  return { parts: Object.fromEntries(parts), nodes: Object.fromEntries([...nodes].map(([name, v]) => [name, [v.x, v.y]])) };
}
