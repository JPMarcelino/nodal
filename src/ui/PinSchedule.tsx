import { useMemo, useRef, useState } from 'react';
import { normalizeDoc } from '../model/doc';
import type { CircuitDoc } from '../model/types';
import { columns, csv, report, values } from '../io/pins';
import { openTextFile, sanitizeName, saveFile } from '../io/files';
import { NODAL_FILTER } from '../io/fileActions';

const PAGE = 100;
export function PinSchedule({ doc, onBack }: { doc: CircuitDoc; onBack: () => void }) {
  const [base, setBase] = useState<{ doc: CircuitDoc; name: string }>();
  const [query, setQuery] = useState('');
  const [changes, setChanges] = useState(false);
  const [error, setError] = useState('');
  const [page, setPage] = useState(0);
  const scroller = useRef<HTMLDivElement>(null);
  const result = useMemo(() => {
    try { return { rows: report(doc, base?.doc), problem: '' }; }
    catch (e) { return { rows: [], problem: e instanceof Error ? e.message : 'Please check the circuit.' }; }
  }, [doc, base]);
  const filtered = useMemo(() => {
    const term = query.trim().toLowerCase();
    return result.rows.filter(row => (!changes || row.change !== 'Same') &&
      (!term || values(row).some(cell => cell.toLowerCase().includes(term))));
  }, [result, query, changes]);
  const start = Math.min(page, Math.max(0, Math.ceil(filtered.length / PAGE) - 1)) * PAGE;
  const move = (n = 0) => { setPage(n); if (scroller.current) scroller.current.scrollTop = 0; };
  const show = (fields: string[]) => base ? fields : fields.slice(1, -1);
  const heading = doc.name + (base ? ' compared with ' + base.name : '');
  async function compare() {
    try {
      const file = await openTextFile(NODAL_FILTER);
      if (!file) return;
      setBase({ doc: normalizeDoc(JSON.parse(file.text)), name: file.name });
      setError(''); setChanges(false); move();
    } catch {
      setBase(undefined); setChanges(false); move();
      setError('Couldn’t open that file. Showing the current drawing only.');
    }
  }
  async function save() {
    setError('');
    try { await saveFile(csv(filtered), sanitizeName(doc.name) + '-pins.csv', [{ name: 'CSV', extensions: ['csv'] }]); }
    catch { setError('Couldn’t save the pin list. Please check the destination.'); }
  }
  function print() {
    const host = document.createElement('div');
    host.id = 'print-host';
    host.className = 'pin-print';
    host.appendChild(document.createElement('h2')).textContent = heading;
    const table = host.appendChild(document.createElement('table'));
    const head = table.createTHead().insertRow();
    for (const field of show(columns)) head.appendChild(document.createElement('th')).textContent = field;
    const body = table.createTBody();
    for (const row of filtered) {
      const tr = body.insertRow();
      for (const value of show(values(row))) tr.insertCell().textContent = value;
    }
    document.body.append(host);
    document.body.classList.add('printing');
    const end = () => { document.body.classList.remove('printing'); host.remove(); };
    window.addEventListener('afterprint', end, { once: true });
    try { window.print(); } catch { end(); setError('Printing is unavailable. Try saving a CSV instead.'); }
  }
  return <section className="pin-sheet">
    <strong>{heading}</strong>
    <div className="pin-tools">
      <button className="secondary-btn" onClick={onBack}>Back to export</button>
      <button className="secondary-btn" onClick={compare}>Compare with a file</button>
      {base && <button className="secondary-btn" onClick={() => { setBase(undefined); setChanges(false); setError(''); move(); }}>Clear comparison</button>}
      <button className="secondary-btn" disabled={!filtered.length} onClick={print}>Print / PDF</button>
      <button className="primary-btn" disabled={!filtered.length} onClick={save}>Export CSV</button>
    </div>
    {base && base.doc.id !== doc.id && <p>These drawings have different IDs. Redrawn parts appear as removals and additions.</p>}
    {(error || result.problem) && <p role="alert">{error || result.problem}</p>}
    <div className="pin-tools">
      <input className="input" type="search" aria-label="Filter pins" placeholder="Find a net, pin or part…" value={query} onChange={e => { setQuery(e.target.value); move(); }} />
      {base && <label><input type="checkbox" checked={changes} onChange={e => { setChanges(e.target.checked); move(); }} /> Changes only</label>}
      <span role="status">{filtered.length} of {result.rows.length} pins</span>
      {filtered.length > PAGE && <>
        <button className="secondary-btn" disabled={!start} onClick={() => move(start / PAGE - 1)}>Previous</button>
        {start / PAGE + 1} / {Math.ceil(filtered.length / PAGE)}
        <button className="secondary-btn" disabled={start + PAGE >= filtered.length} onClick={() => move(start / PAGE + 1)}>Next</button>
      </>}
    </div>
    {filtered.length ? <div ref={scroller} className="pin-scroll" tabIndex={0}><table aria-label="Pin schedule">
      <thead><tr>{show(columns).map(c => <th key={c}>{c}</th>)}</tr></thead>
      <tbody>{filtered.slice(start, start + PAGE).map((row, i) => <tr key={i}>{show(values(row)).map((v,j) => <td key={j}>{v}</td>)}</tr>)}</tbody>
    </table></div> : !result.problem && <p>{changes && !query ? 'No pin changes found.' : 'No matching pins.'}</p>}
    <span className="muted small">Print and CSV include all matching pins. Single pins may be intentional. DNP means do not populate.</span>
  </section>;
}
