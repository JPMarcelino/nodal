import { expect, it } from 'vitest';
import { createDoc, makeComponent } from '../model/doc';
import { addPage } from '../model/pages';
import { sampleDoc } from '../model/sample';
import { csv, report } from '../pro/report';

it('includes every physical pin once and does not change the circuit', () => {
  const doc = sampleDoc();
  const saved = structuredClone(doc);
  const rows = report(doc);
  expect(rows).toHaveLength(20);
  expect(rows.every((r) => !r.cells[2].startsWith('#'))).toBe(true);
  expect(doc).toEqual(saved);
  expect(report(doc, saved).every((r) => r.change === 'Same')).toBe(true);
});

it('keeps pages, duplicate part references, population and review notes distinct', () => {
  const d = createDoc();
  const r = makeComponent(d, 'resistor', 0, 0);
  d.items[r.id] = r;
  const r2 = makeComponent(d, 'resistor', 0, 0);
  r2.page = addPage(d, 'Second');
  r2.ref = r.ref;
  r2.props.dnp = '1';
  d.items[r2.id] = r2;
  const rows = report(d);
  expect(rows.filter((r) => r.cells.includes('R1-2'))).toHaveLength(2);
  expect(rows.find((r) => r.cells[1] === 'Second')?.cells).toEqual(expect.arrayContaining(['DNP', 'Single pin']));
});

it('detects changed values, removals and additions by saved part ID', () => {
  const d = createDoc();
  const r = makeComponent(d, 'resistor', 0, 0);
  d.items[r.id] = r;
  const old = structuredClone(d);
  r.value = '4k7';
  expect(report(d, old).map((r) => r.change)).toEqual(['Changed', 'Changed']);
  expect(report(d, createDoc()).map((r) => r.change)).toEqual(['Added', 'Added']);
  expect(report(createDoc(), d).map((r) => r.change)).toEqual(['Removed', 'Removed']);
});

it('quotes commas, quotes and newlines and defuses spreadsheet formulas', () => {
  const text = csv([{ change: '', cells: [' =1+1', '@name', 'a,"b"\nc'], previous: '' }]);
  expect(text).toContain('"\' =1+1","\'@name","a,""b""\nc"');
});
