import { describe, expect, it } from 'vitest';
import { BUILTIN_SYMBOLS } from '../model/symbols';
import { compileSource, parseDraw, parsePorts, primsToDsl, sourceOf, sym, type SymbolSource } from '../model/symbols/dsl';

const spec = { w: 40, h: 20, prefix: 'U', ports: '1:0,10 2:40,10' };

describe('symbol DSL: malformed drawing commands are rejected', () => {
  it.each([
    ['NaN coordinate', 'L 0 NaN 40 10'],
    ['Infinity coordinate', 'L 0 10 Infinity 10'],
    ['overflowing number', 'L 0 10 1e400 10'],
    ['hex literal', 'L 0x10 10 40 10'],
    ['two decimal points', 'L 0 1.2.3 40 10'],
    ['bare sign', 'L - 10 40 10'],
    ['trailing garbage', 'L 0 10 40 10px'],
  ])('rejects %s in a polyline', (_label, line) => {
    expect(() => parseDraw(line)).toThrow();
  });

  it.each([
    ['odd polyline', 'L 0 0 40'],
    ['dashed odd polyline', 'D 0 0 40 10 20'],
    ['polygon with a lone x', 'G 0 0 40 0 40'],
    ['polygon with two points', 'G 0 0 40 0'],
    ['polyline with one point', 'L 5 5'],
  ])('rejects %s', (_label, line) => {
    expect(() => parseDraw(line)).toThrow();
  });

  it.each([
    ['circle with a missing radius', 'C 10 10'],
    ['circle with an extra value', 'C 10 10 5 9'],
    ['ellipse with three values', 'E 10 10 5'],
    ['arc missing an end angle', 'A 10 10 5 0'],
    ['rectangle with six values', 'R 0 0 10 10 2 3'],
    ['rectangle with no size', 'R 0 0'],
    ['width with no value', 'W'],
    ['width with two values', 'W 1 2'],
  ])('rejects %s', (_label, line) => {
    expect(() => parseDraw(line)).toThrow();
  });

  it.each([
    ['negative circle radius', 'C 10 10 -5'],
    ['negative ellipse radius', 'E 10 10 -5 4'],
    ['negative arc radius', 'A 10 10 -5 0 90'],
    ['negative rectangle size', 'R 0 0 -10 10'],
    ['negative corner radius', 'R 0 0 10 10 -2'],
    ['negative stroke width', 'W -1'],
  ])('rejects %s', (_label, line) => {
    expect(() => parseDraw(line)).toThrow(/Negative|positive|non-negative|Negative size/i);
  });

  it('rejects malformed text coordinates and size', () => {
    expect(() => parseDraw('T NaN 5 8 s hi')).toThrow();
    expect(() => parseDraw('T 1 Infinity 8 s hi')).toThrow();
    expect(() => parseDraw('T 1 5 0 s hi')).toThrow(/positive/);
    expect(() => parseDraw('T 1 5 -8 s hi')).toThrow();
  });

  it('rejects an unknown command', () => {
    expect(() => parseDraw('Q 1 2 3')).toThrow(/Unknown command/);
  });

  it('accepts well-formed commands with exact argument counts', () => {
    const prims = parseDraw(['W 1.5', 'L 0 0 10 0 10 10', 'C 5 5 2', 'E 5 5 2 1', 'A 5 5 3 0 90', 'R 0 0 10 10', 'R 0 0 10 10 2', 'T 1 2 8 m a\\;b'].join('\n'));
    expect(prims.map((p) => p.t)).toEqual(['line', 'circle', 'ellipse', 'arc', 'rect', 'rect', 'text']);
    expect(prims[0]).toMatchObject({ t: 'line', pts: [0, 0, 10, 0, 10, 10], w: 1.5 });
  });

  it('accepts zero-size shapes and zero stroke width', () => {
    expect(() => parseDraw('W 0\nC 5 5 0\nR 0 0 0 0\nE 1 1 0 0')).not.toThrow();
  });

  it('accepts plain exponent and signed decimals', () => {
    const [line] = parseDraw('L -0.5 +1e1 2.5e-1 .5');
    expect(line).toMatchObject({ t: 'line', pts: [-0.5, 10, 0.25, 0.5] });
  });
});

describe('symbol DSL: malformed ports are rejected', () => {
  it.each([
    ['NaN coordinate', '1:NaN,10'],
    ['Infinity coordinate', '1:0,Infinity'],
    ['overflowing coordinate', '1:1e400,10'],
    ['two decimal points', '1:0,1.5.5'],
    ['missing y', '1:0'],
    ['missing colon', '10,20'],
    ['extra coordinate', '1:0,10,5'],
  ])('rejects %s', (_label, tok) => {
    expect(() => parsePorts(tok, 40, 20)).toThrow();
  });

  it('rejects duplicate port ids within one symbol', () => {
    expect(() => parsePorts('1:0,10 1:40,10', 40, 20)).toThrow(/Duplicate port id "1"/);
  });

  it('accepts distinct ids and infers sides from the nearest edge', () => {
    const ports = parsePorts('a:0,10 b:40,10 c:20,0', 40, 20);
    expect(ports.map((p) => [p.id, p.side])).toEqual([
      ['a', 'left'],
      ['b', 'right'],
      ['c', 'top'],
    ]);
  });

  it('rejects duplicate ports through compileSource', () => {
    expect(() => compileSource({ ...base(), ports: '1:0,10 1:40,10' })).toThrow(/Duplicate/);
  });
});

describe('symbol DSL: malformed symbol dimensions are rejected', () => {
  it.each([
    ['zero width', { w: 0, h: 20 }],
    ['negative height', { w: 40, h: -20 }],
    ['NaN width', { w: Number.NaN, h: 20 }],
    ['infinite height', { w: 40, h: Number.POSITIVE_INFINITY }],
  ])('rejects %s', (_label, dims) => {
    expect(() => sym('bad', 'Bad', 'Test', { ...spec, ...dims, draw: 'R 0 0 1 1' })).toThrow(/positive finite/);
  });
});

describe('symbol DSL: valid data keeps working', () => {
  it('compiles every built-in symbol with unique port ids', () => {
    expect(BUILTIN_SYMBOLS.length).toBeGreaterThan(0);
    for (const s of BUILTIN_SYMBOLS) {
      const ids = s.ports.map((p) => p.id);
      expect(new Set(ids).size, `${s.id} has duplicate port ids`).toBe(ids.length);
    }
  });

  it('round-trips built-in drawings through DSL text', () => {
    for (const s of BUILTIN_SYMBOLS) {
      const text = primsToDsl(s.prims);
      const again = parseDraw(text);
      expect(primsToDsl(again), s.id).toBe(text);
    }
  });

  it('round-trips a user symbol through sourceOf and compileSource', () => {
    const src: SymbolSource = { ...base(), draw: 'W 1\nL 0 10 10 10 10 0 0 0\nC 20 10 4\nT 20 18 8 m label', closed: 'L 0 0 40 20' };
    const def = compileSource(src);
    const back = sourceOf(def);
    expect(back.draw).toBe(sourceOf(compileSource(back)).draw);
    expect(compileSource(back).prims).toEqual(def.prims);
  });
});

function base(): SymbolSource {
  return {
    id: 'user-check',
    name: 'Check',
    category: 'My symbols',
    w: 40,
    h: 20,
    draw: 'R 0 0 40 20',
    ports: '1:0,10 2:40,10',
    prefix: 'U',
    value: '',
    fields: '',
    keywords: '',
  };
}
