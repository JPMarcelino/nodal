import { describe, expect, it } from 'vitest';
import { pageOf, pageToSymbol, symbolDoc } from '../model/symbolPage';
import { generateSymbol, parsePinLists, parsePinTable } from '../model/symbols/generator';

const empty = { left: '', right: '', top: '', bottom: '' };

describe('parsePinLists', () => {
  it('preserves bus direction, delimiters, and zero padding', () => {
    expect(parsePinLists({
      ...empty,
      left: ' EN, A[03:01]\tB<8:10>\n C[0:0], ',
      right: 'D<009:10>',
    })).toEqual({
      left: ['EN', 'A[03]', 'A[02]', 'A[01]', 'B<8>', 'B<9>', 'B<10>', 'C[0]'],
      right: ['D<009>', 'D<010>'],
      top: [],
      bottom: [],
    });
  });

  it('expands indices up to the largest safe integer', () => {
    expect(parsePinLists({ ...empty, left: 'A[9007199254740990:9007199254740991]' }).left)
      .toEqual(['A[9007199254740990]', 'A[9007199254740991]']);
  });

  it.each([
    'D[9007199254740992:9007199254740992]',
    'D[0:9007199254740992]',
    'D[-1:0]',
    'D<0:1.5>',
    'D[0:1e2]',
    'D[0:1>',
    'D<0:1',
    'D[0:]',
  ])('rejects invalid range %s', (left) => {
    expect(() => parsePinLists({ ...empty, left })).toThrow(/range/i);
  });

  it('caps the total expanded pins across sides', () => {
    const input = { ...empty, left: 'A[0:1022]', bottom: 'EN' };
    expect(parsePinLists(input).left).toHaveLength(1023);
    expect(() => parsePinLists({ ...input, top: 'CLK' })).toThrow(/1,024/);
  });

  it.each(['A[0:9007199254740991]', 'A<9007199254740991:0>'])(
    'rejects huge valid-index ranges via the pin cap (%s)', (left) => {
      expect(() => parsePinLists({ ...empty, left })).toThrow(/1,024/);
    },
  );

  it.each([
    ['POWER GOOD', 'POWER_GOOD'],
    ['POWER:GOOD', 'POWER_GOOD'],
    ['A[1:0]', 'A[0]'],
  ])('rejects collisions between %s and %s across sides', (left, right) => {
    expect(() => parsePinLists({ ...empty, left, right })).toThrow(/conflicts.*left/i);
  });
});

describe('parsePinTable', () => {
  it('accepts a header, CRLF, both separators, and case-insensitive side abbreviations', () => {
    const lists = parsePinTable('Pin Name\tSIDE\r\n EN\t L\r\n\r\nD[1:0], LEFT\r\nVCC,t\r\nGND,bottom\r\nOUT,r');
    expect(lists).toEqual({ left: 'EN\nD[1:0]', right: 'OUT', top: 'VCC', bottom: 'GND' });
    expect(parsePinLists(lists).left).toEqual(['EN', 'D[1]', 'D[0]']);
  });

  it.each(['OUT', 'OUT,east', 'OUT,right,extra', ',right'])('reports the malformed row %s', (row) => {
    expect(() => parsePinTable('Pin,Side\nIN,left\n' + row)).toThrow(/Row 3/);
  });

  it.each(['', 'Name,Side'])('rejects a table with no pins (%j)', (table) => {
    expect(() => parsePinTable(table)).toThrow(/pin name and side/);
  });

  it('validates collisions and the expanded pin cap before returning lists', () => {
    expect(() => parsePinTable('EN:OK,left\nEN_OK,right')).toThrow(/conflicts/);
    expect(() => parsePinTable('A[0:1024],left')).toThrow(/1,024/);
  });
});

const options = {
  ...parsePinLists({ left: 'D[1:0]', right: 'Q0,Q1', top: 'VCC,CLK', bottom: 'GND,MODE' }),
  title: 'Logic',
  pitch: 30,
  lead: 10,
  numbers: true,
};

describe('generateSymbol', () => {
  it.each(['box', 'triangle', 'circle'] as const)('places %s ports on the grid in anticlockwise order', (shape) => {
    const { ports, prims } = generateSymbol({ ...options, shape });
    expect(ports.map(({ name, side }) => [name, side])).toEqual([
      ['D[1]', 'left'], ['D[0]', 'left'], ['GND', 'bottom'], ['MODE', 'bottom'],
      ['Q1', 'right'], ['Q0', 'right'], ['CLK', 'top'], ['VCC', 'top'],
    ]);
    const leads = prims.filter(p => p.t === 'line');
    for (const [i, port] of ports.entries()) {
      const [x, y, bodyX, bodyY] = leads[i].pts;
      expect([x, y]).toEqual([port.x, port.y]);
      expect(x % 10).toBe(0);
      expect(y % 10).toBe(0);
      const direction = { left: [1, 0], right: [-1, 0], top: [0, 1], bottom: [0, -1] };
      expect([Math.sign(bodyX - x), Math.sign(bodyY - y)]).toEqual(direction[port.side!]);
    }
    expect(prims.flatMap(p => p.t === 'text' && /^\d+$/.test(p.text) ? [p.text] : []))
      .toEqual(['1', '2', '3', '4', '5', '6', '7', '8']);
  });

  it('assigns unique IDs to colliding names supplied directly and omits disabled numbers', () => {
    const { ports, prims } = generateSymbol({
      ...options, shape: 'box', left: ['A B', 'A:B', 'A_B'], numbers: false,
    });
    expect(ports.slice(0, 3).map(p => [p.name, p.id])).toEqual([
      ['A B', 'A_B'], ['A:B', 'A_B_'], ['A_B', 'A_B__'],
    ]);
    expect(prims.some(p => p.t === 'text' && /^\d+$/.test(p.text))).toBe(false);
  });

  it('round-trips the drawing, ports, and editable generator draft through a saved page', () => {
    const draft = { ...empty, left: 'D[1:0]', right: 'Q', shape: 'box' as const, title: 'Logic', pitch: 30, lead: 10, numbers: true };
    const generated = generateSymbol({ ...draft, ...parsePinLists(draft) });
    const doc = symbolDoc(draft.title, generated.prims, generated.ports);
    doc.generator = draft;
    const before = pageToSymbol(doc)!;
    const reopened = symbolDoc(draft.title, [], [], JSON.parse(JSON.stringify(pageOf(doc))));
    const after = pageToSymbol(reopened)!;
    expect(reopened.generator).toEqual(draft);
    expect(after).toEqual(before);
    expect(after.ports.map(({ id, name, side }) => [id, name, side]))
      .toEqual(generated.ports.map(({ id, name, side }) => [id, name, side]));
    expect(after.prims).toEqual(expect.arrayContaining([
      expect.objectContaining({ t: 'rect' }),
      expect.objectContaining({ t: 'text', text: draft.title }),
    ]));
  });
});

it('opens and saves a 1,024-pin bus with all its markers in order', () => {
  const pins = parsePinLists({ ...empty, left: 'D[1023:0]' });
  const symbol = generateSymbol({ ...options, ...pins, shape: 'box' });
  const doc = symbolDoc('Bus', symbol.prims, symbol.ports);
  const saved = pageToSymbol(doc)!;
  expect(saved.ports.map(p => p.id)).toEqual(pins.left);
  expect(new Set(saved.ports.map(p => p.y)).size).toBe(1024);
});
