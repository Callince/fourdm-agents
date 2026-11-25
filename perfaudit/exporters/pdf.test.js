// PDF structure check. `node exporters/pdf.test.js`
// ponytail: asserts only. Every PDF this app wrote declared its offsets in UTF-8
// bytes while writing Latin-1, so startxref landed 1,459 bytes past the real xref
// table on a real export and viewers had to repair the file.
const assert = require('assert');
const { exportDocument } = require('./index');

// Text full of the characters that broke it: ₹, →, —, ·, curly quotes.
const blocks = [
  { type: 'heading', text: 'Komaki — Performance Marketing Audit' },
  { type: 'paragraph', text: 'Spend ₹48,98,059.70 · 2026-06-17 → 2026-09-14 · “measured” — not estimated.' },
  { type: 'table', columns: ['Metric', 'Value'], rows: [['Spend', '₹39,96,853.88'], ['Funnel', '4,61,54,842 → 19,24,595 → 23,688']] },
  ...Array.from({ length: 40 }, (_, i) => ({ type: 'paragraph', text: `Row ${i} — ₹${i},000 → next · done` }))
];
const buf = exportDocument('pdf', { blocks, title: 'test' }).buffer;
const bin = buf.toString('latin1');

// 1. startxref points exactly at the xref table.
const declared = Number(bin.match(/startxref\s+(\d+)\s+%%EOF\s*$/)[1]);
assert.strictEqual(bin.slice(declared, declared + 4), 'xref', `startxref ${declared} must point at "xref"`);

// 2. Every object offset in the xref table points at that object.
const table = bin.slice(declared).split('\n');
const count = Number(table[1].split(' ')[1]);
for (let n = 1; n < count; n++) {
  const off = Number(table[2 + n].slice(0, 10));
  assert.ok(bin.startsWith(`${n} 0 obj`, off), `object ${n}: offset ${off} must point at "${n} 0 obj"`);
}

// 3. Every stream is exactly as long as its /Length says.
const re = /<< \/Length (\d+) >>\nstream\n/g;
let m, streams = 0;
while ((m = re.exec(bin))) {
  const start = m.index + m[0].length;
  assert.strictEqual(bin.slice(start + Number(m[1]), start + Number(m[1]) + 10), '\nendstream', `stream at ${start}: /Length ${m[1]} must end at endstream`);
  streams++;
}
assert.ok(streams > 0, 'the check must actually see content streams');

console.log(`pdf structure: all checks passed (${count - 1} objects, ${streams} streams)`);
