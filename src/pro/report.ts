import { computeNets, exportRefs } from '../model/netlist';
import { docPages, itemPage } from '../model/pages';
import { instanceSymbol } from '../model/registry';
import type { CircuitDoc } from '../model/types';

export const columns = ['Change', 'Net', 'Page', 'Ref', 'Pin', 'Pin name', 'Part', 'Value', 'Fit', 'Net pins', 'Review', 'Previous'];
export interface Row {
  change: '' | 'Added' | 'Removed' | 'Changed' | 'Same';
  cells: string[];
  previous: string;
}

function pins(doc: CircuitDoc) {
  const refs = exportRefs(doc);
  const pages = new Map(docPages(doc).map((page) => [page.id, page.name]));
  const rows = new Map<string, { cells: string[]; topology: string }>();
  for (const c of Object.values(doc.items)) {
    if (c.type === 'component' && instanceSymbol(doc, c).id === '__missing') {
      throw new Error('Missing symbol for ' + c.ref + '. Embed the symbol in Nodal and save again.');
    }
  }
  for (const net of computeNets(doc)) {
    // Match by saved part ID and port, even when the user has renamed the part.
    const key = (pin: typeof net.pins[number]) => JSON.stringify([pin.comp, pin.port]);
    const topology = JSON.stringify(net.pins.map(key).sort());
    for (const p of net.pins) {
      const c = doc.items[p.comp];
      if (c.type !== 'component') throw new Error('Invalid terminal.');
      const def = instanceSymbol(doc, c);
      const review = [];
      if (net.names.length > 1) review.push('Multiple labels: ' + net.names.join(' / '));
      if (net.pins.length === 1) review.push('Single pin');
      if (!def.ports.some((port) => port.id === p.port)) review.push('Unknown pin');
      if (c.hidden) review.push('Hidden part');
      const cells = [
        net.name, pages.get(itemPage(doc, c))!, refs.get(c.id) || c.ref, p.port,
        p.portName === p.port ? '' : p.portName, def.name, c.value,
        c.props.dnp === '1' ? 'DNP' : 'Fit', String(net.pins.length), review.join(' · '),
      ];
      rows.set(key(p), { cells, topology });
    }
  }
  return rows;
}

export function report(doc: CircuitDoc, baseline?: CircuitDoc): Row[] {
  const before = baseline && pins(baseline);
  const result: Row[] = [];
  for (const [id, pin] of pins(doc)) {
    const old = before?.get(id);
    const reconnected = old && old.topology !== pin.topology;
    const changed = old && (reconnected || old.cells.some((s, i) => s !== pin.cells[i]));
    const diff = changed ? old.cells.flatMap((s, i) => s === pin.cells[i] ? [] : [columns[i + 1] + ': ' + (s || '—')]) : [];
    if (reconnected) diff.push('Net membership changed');
    result.push({
      change: !before ? '' : !old ? 'Added' : changed ? 'Changed' : 'Same',
      cells: pin.cells,
      previous: diff.join(' · '),
    });
    before?.delete(id);
  }
  before?.forEach(({ cells }) => result.push({ change: 'Removed', cells, previous: '' }));
  return result;
}

export const values = (row: Row) => [row.change, ...row.cells, row.previous];

export function csv(rows: Row[]) {
  const escape = (field: string) => {
    // CSV quoting alone does not stop spreadsheets evaluating formula-like labels.
    const plain = /^[\s\u0000-\u001f]*[=+@\-＝＋＠－]/u.test(field) ? "'" + field : field;
    return '"' + plain.replace(/"/g, '""') + '"';
  };
  return '\uFEFF' + [columns, ...rows.map(values)].map((fields) => fields.map(escape).join(',')).join('\r\n') + '\r\n';
}
