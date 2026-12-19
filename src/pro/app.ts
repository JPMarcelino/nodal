import { normalizeDoc } from '../model/doc';
import { sampleDoc } from '../model/sample';
import type { CircuitDoc } from '../model/types';
import { columns, csv, report, values, type Row } from './report';

const el = (id: string) => document.getElementById(id)!;
const input = (id: string) => el(id) as HTMLInputElement;
const table = el('pins') as HTMLTableElement;
const demo = sampleDoc();
let rows: Row[] = [];
let visible: Row[] = [];
let sequence = 0;

function render() {
  const term = input('search').value.toLowerCase().trim();
  visible = rows.filter((row) =>
    (!input('changed').checked || row.change !== 'Same') &&
    (!term || values(row).some((field) => field.toLowerCase().includes(term))));
  const comparing = !!input('baseline').files?.length;
  const show = (fields: string[]) => comparing ? fields : fields.slice(1, -1);
  const body = document.createElement('tbody');
  const head = document.createElement('thead');
  const header = head.insertRow();
  for (const field of show(columns)) {
    const th = document.createElement('th');
    th.textContent = field;
    header.append(th);
  }
  for (const row of visible) {
    const tr = body.insertRow();
    tr.dataset.change = row.change;
    for (const value of show(values(row))) tr.insertCell().textContent = value;
  }
  table.replaceChildren(head, body);
  table.parentElement!.scrollTop = 0;
  el('empty').hidden = !rows.length || visible.length > 0;
  if (!el('empty').hidden) el('empty').textContent = term ? 'No matching pins. Try a different search.' : 'No pin changes found.';
  el('count').textContent = rows.length ? visible.length + ' of ' + rows.length + ' pins shown' : 'No component pins to display';
  for (const id of ['csv', 'print']) (el(id) as HTMLButtonElement).disabled = !visible.length;
}

async function load(file?: File): Promise<CircuitDoc> {
  if (!file) return demo;
  return normalizeDoc(JSON.parse(await file.text()));
}

async function refresh() {
  const request = ++sequence;
  const file = input('current').files?.[0];
  const base = input('baseline').files?.[0];
  input('baseline').disabled = !file;
  el('clear').hidden = !base;
  el('reset').hidden = !file;
  input('changed').checked = false;
  input('changed').disabled = !base;
  input('search').value = '';
  el('title').textContent = 'Reading circuit…';
  el('detail').textContent = '';
  rows = [];
  render();
  try {
    const [doc, old] = await Promise.all([load(file), base && load(base)]);
    if (request !== sequence) return;
    rows = report(doc, old);
    el('title').textContent = (file ? '' : 'Example · ') + doc.name;
    const label = (name: string, d: CircuitDoc) => name + (d.settings.revision ? ' · Rev ' + d.settings.revision : '');
    el('detail').textContent = (file ? label(file.name, doc) : 'Try searching for 470 to find both pins of the resistor, or open your own .nodal file.') +
      (base && old ? ' compared with ' + label(base.name, old) + (old.id !== doc.id ? ' · Different document IDs. Recreated pins appear as additions and removals.' : '') : '');
    render();
  } catch (error) {
    if (request !== sequence) return;
    rows = [];
    render();
    el('title').textContent = 'Could not read the circuit';
    el('detail').textContent = error instanceof SyntaxError ? 'This file could not be read as JSON. Try a saved .nodal file.' : error instanceof Error ? error.message : 'Choose a saved .nodal file.';
  }
}

input('current').onchange = () => { input('baseline').value = ''; void refresh(); };
input('baseline').onchange = refresh;
el('reset').onclick = () => { input('current').value = input('baseline').value = ''; void refresh(); };
el('clear').onclick = () => { input('baseline').value = ''; void refresh(); };
input('search').oninput = render;
input('changed').onchange = render;
el('print').onclick = () => window.print();
el('csv').onclick = () => {
  const link = document.createElement('a');
  link.href = URL.createObjectURL(new Blob([csv(visible)], { type: 'text/csv;charset=utf-8' }));
  link.download = (input('current').files?.[0]?.name.replace(/\.nodal$/i, '') || 'example') + '-pins.csv';
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 5000);
};
void refresh();
