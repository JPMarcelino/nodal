import { Graph, layout } from '@dagrejs/dagre';
import { makeShape } from '../model/doc';
import { measureRich } from '../model/richText';
import { measureTextShape } from '../model/shapeText';
import type { Point, ShapeItem } from '../model/types';
import { fail, point, type P, type Tx } from './engine';

/** Layout is a one-time operation. The result uses ordinary editable shapes and glued arrows. */
export function flow(tx: Tx, p: P) {
  const origin = point(p.at ?? [0, 0], 'at');
  const direction = p.direction ?? 'TB';
  if (!['TB', 'LR', 'BT', 'RL'].includes(direction)) fail('bad_params', 'direction must be TB, LR, BT or RL');
  if (!Array.isArray(p.nodes) || !p.nodes.length || p.nodes.length > 250) fail('bad_params', 'flow needs 1–250 nodes');
  if (!Array.isArray(p.edges) || p.edges.length > 500) fail('bad_params', 'flow needs an edges array (max 500)');
  const nodes = new Map<string, ShapeItem>();
  const edges: string[] = [];
  const g = new Graph({ multigraph: true });
  g.setGraph({ rankdir: direction, nodesep: 52, ranksep: 76, edgesep: 36 });
  tx.edit(tx.resolvePage(p.page), (doc) => {
    for (const raw of p.nodes) {
      const n = typeof raw === 'string' ? { id: raw } : raw;
      if (typeof n?.id !== 'string' || !n.id.trim() || nodes.has(n.id)) fail('bad_params', 'each node needs a unique nonempty string id');
      const kind = n.kind ?? 'rect';
      if (!['rect', 'ellipse', 'diamond'].includes(kind)) fail('bad_params', 'node kind must be rect, ellipse or diamond');
      const diamond = kind === 'diamond';
      const text = String(n.text ?? n.id);
      const width = Math.ceil(Math.max(124, Math.min(280, measureRich(text, 15, 600).w + 44)) * (diamond ? 1.65 : kind === 'ellipse' ? 1.3 : 1));
      const s = makeShape(doc, diamond ? 'polygon' : kind, 0, 0, width, 0);
      if (diamond) s.poly = [0.5, 0, 1, 0.5, 0.5, 1, 0, 0.5];
      const accent = diamond ? '#cc8429' : kind === 'ellipse' ? '#199a84' : '#5284c4';
      Object.assign(s, { text, fontSize: 15, align: 'middle', valign: 'middle', stroke: accent,
        textColor: '#000000', fill: n.fill ?? accent, fillOpacity: n.fill ? 1 : 0.13, dash: 'solid', radius: 10 });
      s.h = Math.ceil(Math.max(56, measureTextShape(s).h + 30) * (diamond ? 1.85 : 1));
      nodes.set(n.id, s);
      g.setNode(s.id, { width: s.w, height: s.h });
    }
    const links = p.edges.map((edge: unknown, i: number) => {
      if (!Array.isArray(edge) || edge.length < 2 || edge.length > 3) return fail('bad_params', `edges[${i}] needs [from,to,label?]`);
      const [from, to, label = ''] = edge;
      const a = nodes.get(from), b = nodes.get(to);
      if (!a || !b || typeof label !== 'string') return fail('bad_params', `edges[${i}] needs known node ids and an optional text label`);
      const key = { v: a.id, w: b.id, name: String(i) };
      const size = measureRich(label, 13, 600);
      g.setEdge(key, label ? { width: size.w + 16, height: size.h + 12, labelpos: 'c' } : {});
      return { key, label };
    });
    layout(g);
    const offset = ({ x, y }: Point) => ({ x: origin.x + x, y: origin.y + y });
    for (const s of nodes.values()) {
      const c = offset(g.node(s.id));
      s.x = c.x - s.w / 2;
      s.y = c.y - s.h / 2;
      doc.items[s.id] = s;
    }
    for (const { key, label } of links) {
      const pts: Point[] = g.edge(key).points.map(offset);
      const a = pts[0], b = pts[pts.length - 1];
      const s = makeShape(doc, 'arrow', a.x, a.y, b.x - a.x, b.y - a.y);
      s.from = { id: key.v };
      s.to = { id: key.w };
      s.pts = pts.slice(1, -1);
      s.text = label;
      s.bold = true;
      s.strokeWidth = 1.6;
      doc.items[s.id] = s;
      edges.push(s.id);
    }
  });
  return { nodes: Object.fromEntries([...nodes].map(([key, s]) => [key, s.id])), edges };
}
