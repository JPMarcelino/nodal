import { describe, expect, it } from 'vitest';
import { createDoc, makeComponent } from '../model/doc';
import { projectOnSegment, segmentIntersectsRect } from '../model/geometry';
import { routeLeg, routeObstacles } from '../model/route';
import { joinTouches } from '../model/touches';
import type { CircuitDoc, Point, WireItem } from '../model/types';
import { commitWire } from '../model/wireCommit';
import { wirePolyline } from '../model/wires';

function addWire(doc: CircuitDoc, id: string, a: Point, b: Point) {
  const wire: WireItem = { type: 'wire', id, pts: [], a: { kind: 'free', ...a }, b: { kind: 'free', ...b } };
  doc.items[id] = wire;
  return wire;
}

describe('busy schematics', () => {
  it('records every branch in one edit even when taps are ordered from the start of the bus', () => {
    const doc = createDoc();
    addWire(doc, 'bus', { x: 0, y: 0 }, { x: 1000, y: 0 });
    for (let i = 1; i <= 96; i++) addWire(doc, 'tap' + i, { x: i * 10, y: 0 }, { x: i * 10, y: 50 });
    const joined = joinTouches(doc);
    expect(Object.values(joined.items).filter(i => i.type === 'junction')).toHaveLength(96);
    expect(joinTouches(joined)).toBe(joined);
  });

  it('keeps all branches when several loose ends meet at one point', () => {
    const doc = createDoc();
    const centre = { x: 0, y: 0 };
    for (const [i, pt] of [{ x: 60, y: 0 }, { x: -60, y: 0 }, { x: 0, y: 60 }, { x: 0, y: -60 }].entries()) {
      addWire(doc, 'branch' + i, centre, pt);
    }
    const joined = joinTouches(doc);
    const dots = Object.values(joined.items).filter(i => i.type === 'junction');
    expect(dots).toHaveLength(1);
    for (const w of Object.values(joined.items)) if (w.type === 'wire') expect(w.a).toEqual({ kind: 'junction', id: dots[0].id });
  });

  it('returns the surviving wire when extending and bridging loose ends', () => {
    const doc = createDoc();
    const first = addWire(doc, 'first', { x: 0, y: 0 }, { x: 20, y: 0 });
    const last = addWire(doc, 'last', { x: 80, y: 0 }, { x: 100, y: 0 });
    const id = commitWire(doc, { kind: 'wireEnd', wire: first.id, end: 'b', pt: { x: 20, y: 0 } },
      { kind: 'wireEnd', wire: last.id, end: 'a', pt: { x: 80, y: 0 } });
    expect(id).toBeTruthy();
    expect(wirePolyline(doc, doc.items[id!] as WireItem)).toEqual([{ x: 0, y: 0 }, { x: 100, y: 0 }]);
  });

  it('routes across large sheets and around obstacles at fine grid settings', () => {
    for (const grid of [1, 5, 10]) {
      for (const vertical of [false, true]) {
        const doc = createDoc();
        const point = (a: number, b: number) => vertical ? { x: b, y: a } : { x: a, y: b };
        for (let i = -8; i <= 8; i++) {
          const p = point(213 * i, i % 2 ? -10 : 10);
          const c = makeComponent(doc, 'resistor', p.x, p.y, vertical ? 90 : 0);
          doc.items[c.id] = c;
        }
        const obs = routeObstacles(doc);
        obs.nodes.push(point(1900.3, 0));
        const start = point(-2100, 0);
        const end = point(2100, 0);
        const path = routeLeg(obs, start, end, { grid, hFirst: !vertical });
        expect(path).toBeTruthy();
        expect(path![0]).toEqual(start);
        expect(path![path!.length - 1]).toEqual(end);
        for (let i = 1; i < path!.length; i++) {
          const a = path![i - 1], b = path![i];
          expect(a.x === b.x || a.y === b.y).toBe(true);
          expect(obs.rects.some(r => segmentIntersectsRect(a, b, r))).toBe(false);
          expect([...obs.pins, ...obs.nodes].some(p => projectOnSegment(p, a, b).d < 0.5)).toBe(false);
        }
      }
    }
  });
});

it('joins a branch in the middle of a very long diagonal', () => {
  const doc = createDoc();
  const w = addWire(doc, 'diagonal', { x: -100000, y: -100000 }, { x: 100000, y: 100000 });
  w.routing = 'straight';
  addWire(doc, 'tap', { x: 0, y: 0 }, { x: 0, y: 60 });
  const joined = joinTouches(doc);
  expect(joined.items.tap).toMatchObject({ a: { kind: 'junction' } });
  expect(Object.values(joined.items).filter(i => i.type === 'wire')).toHaveLength(3);
});

it('finds a clear path through a 30 by 30 field of components', () => {
  const obs = routeObstacles(createDoc());
  for (let i = 0; i < 30; i++) {
    for (let j = 0; j < 30; j++) {
      const x = 120 * i + 15, y = 100 * j + 10;
      obs.rects.push({ x, y, w: 80, h: 40 });
      obs.pins.push({ x, y: y + 20 }, { x: x + 80, y: y + 20 });
    }
  }
  const start = { x: 0, y: 30 }, end = { x: 3600, y: 2930 };
  const path = routeLeg(obs, start, end, { grid: 10, hFirst: true })!;
  expect(path[0]).toEqual(start);
  expect(path[path.length - 1]).toEqual(end);
  for (let i = 1; i < path.length; i++) {
    expect(obs.rects.some(r => segmentIntersectsRect(path[i - 1], path[i], r))).toBe(false);
  }
});
