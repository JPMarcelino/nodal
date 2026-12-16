import { createDoc, makeComponent } from '../src/model/doc';
import { layoutIssues } from '../src/mcp/inspect';
import { docPages } from '../src/model/pages';

const doc = createDoc();
const part = makeComponent(doc, 'resistor', 0, 0);
for (let i = 0; i < 1500; i++) {
  const x = (i % 50) * 160, y = Math.floor(i / 50) * 100;
  const id = 'r' + i;
  doc.items[id] = { ...part, id, x, y, ref: 'R' + i };
  const wire = 'w' + i;
  doc.items[wire] = { id: wire, type: 'wire', routing: 'straight', pts: [],
    a: { kind: 'free', x: x + 40, y }, b: { kind: 'free', x: x + 120, y } };
}
const page = docPages(doc)[0].id;
const times = [];
for (let i = 0; i < 9; i++) {
  const start = performance.now();
  const result = layoutIssues(doc, page);
  times.push(performance.now() - start);
  if (!i) console.log(Object.values(result).map(x => x.length));
}
console.log('Median milliseconds', times.sort((a,b) => a-b)[4]);
