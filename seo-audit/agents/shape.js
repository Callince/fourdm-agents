// One normaliser for agent output shape.
//
// Every agent is asked for the same JSON shape, and mostly returns it. But a
// model under pressure improvises: asked for a table it sometimes emits
// `rows: ["a sentence", "another sentence"]` instead of `rows: [["a","b"]]`, or
// puts an object in a row, or a number in a cell. That is not an error worth
// failing a run over — the content is fine, only the container is wrong.
//
// It WAS failing runs, in a way that was hard to trace back to its cause. A
// single malformed table in one stored run (a technical audit, 2026-08-18) threw
// `(row || []).join is not a function` inside renderPrior — and because
// priorRunsFor hands every completed agent's output to every subsequent agent,
// that one bad table broke agents that had nothing to do with it. The visible
// symptom was `Prerequisite "Brand Understanding" failed`, on an agent that has
// no prerequisites and reads no tables of its own.
//
// Six places consumed that shape and every one assumed rows were arrays: the
// prior-output block, the deliberation flattener, the vector-store serialiser,
// the report builder, the XLSX exporter and the PDF exporter. Rather than make
// six defensive copies, output is normalised ONCE on the way in, so everything
// downstream can rely on the shape it was promised.
'use strict';

const cell = v => {
  if (v === null || v === undefined) return '';
  if (typeof v === 'string') return v;
  if (typeof v === 'number' || typeof v === 'boolean') return String(v);
  // An object in a cell: keep its values rather than printing "[object Object]".
  if (typeof v === 'object') {
    const vals = Object.values(v).filter(x => x !== null && x !== undefined);
    return vals.length ? vals.map(cell).join(' — ') : '';
  }
  return String(v);
};

// A row must end up an array of strings, whatever arrived.
function row(r) {
  if (Array.isArray(r)) return r.map(cell);
  if (r && typeof r === 'object') return Object.values(r).map(cell);
  // A bare string or number is a single-cell row — the model wrote a list where
  // a table was asked for, and the text itself is still worth keeping.
  return [cell(r)];
}

function table(t) {
  if (!t || typeof t !== 'object') return null;
  const columns = Array.isArray(t.columns) ? t.columns.map(cell) : [];
  const rows = (Array.isArray(t.rows) ? t.rows : []).map(row);
  if (!rows.length && !columns.length) return null;
  // Pad every row to the widest, so consumers can index columns safely.
  const width = Math.max(columns.length, ...rows.map(r => r.length), 0);
  return {
    columns: columns.length ? columns : Array.from({ length: width }, (_, i) => `Column ${i + 1}`),
    rows: rows.map(r => (r.length < width ? [...r, ...Array(width - r.length).fill('')] : r))
  };
}

function section(s) {
  if (!s || typeof s !== 'object') return null;
  const out = { heading: cell(s.heading) };
  if (s.table) {
    const t = table(s.table);
    if (t) { out.table = t; return out; }
    // A table that normalised to nothing must not leave an empty shell behind.
  }
  if (Array.isArray(s.bullets)) { out.bullets = s.bullets.map(cell).filter(Boolean); if (out.bullets.length) return out; }
  if (s.text !== undefined && s.text !== null) { out.text = cell(s.text); return out; }
  out.text = '';
  return out;
}

// Normalise a whole agent result. Returns the same object shape the app expects,
// with every table guaranteed to be { columns: string[], rows: string[][] }.
function normalise(data) {
  if (!data || typeof data !== 'object') return data;
  const sections = (Array.isArray(data.sections) ? data.sections : [])
    .map(section)
    .filter(s => s && (s.heading || s.text || s.bullets || s.table));
  return { ...data, summary: cell(data.summary), sections };
}

module.exports = { normalise, section, table, row, cell };
