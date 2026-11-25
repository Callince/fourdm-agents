// The labelled check set: people at the client (or the analyst) read a sample of a subject's mentions blind —
// without the model's reading — and say what each one is: negative, neutral or positive toward the subject,
// not about the subject at all, and which narrative it belongs to. Labels are kept per subject, by the
// mention's text, so they carry across that subject's scorecards and rebuilds. Every scorecard then reports
// its measured accuracy on the labelled mentions it holds: tone, relevance and narrative, with intervals.
import { createHash } from 'node:crypto';
import { db, q, now } from './db.js';

db.exec(`CREATE TABLE IF NOT EXISTS check_labels (subject TEXT, hash TEXT, text TEXT, channel TEXT, tone INTEGER, relevant INTEGER, narrative TEXT, by TEXT, at INTEGER, PRIMARY KEY (subject, hash));
CREATE TABLE IF NOT EXISTS score_dropped (scorecard_id TEXT, id TEXT, channel TEXT, platform TEXT, url TEXT, text TEXT, under TEXT, PRIMARY KEY (scorecard_id, id));`);

export const TARGET = 200;
const NEG = -0.15, POS = 0.15; // the analysis's tone thresholds (tools/analyze.py)
export const subjectKey = (sc) => `${sc.type}|${String(sc.entity || '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim()}`;
export const textHash = (t) => createHash('sha1').update(String(t || '').toLowerCase().replace(/\s+/g, ' ').trim().slice(0, 600)).digest('hex').slice(0, 20);
const toneOf = (s) => (s < NEG ? -1 : s > POS ? 1 : 0);

// Mentions the readers left out as not about the subject: kept so relevance can be checked in both directions.
export function saveDropped(scId, list) {
  q('DELETE FROM score_dropped WHERE scorecard_id=?').run(scId);
  const ins = q('INSERT OR REPLACE INTO score_dropped(scorecard_id,id,channel,platform,url,text,under) VALUES(?,?,?,?,?,?,?)');
  for (const m of list) ins.run(scId, m.id, m.channel, m.platform || '', m.url || null, String(m.text || '').slice(0, 2000), m.under || m.extra?.under || null);
}

// A seeded shuffle, so the same subject gets the same sample order and labelling can stop and resume.
function shuffle(a, seed) { let s = parseInt(createHash('md5').update(seed).digest('hex').slice(0, 8), 16) || 7; const r = () => ((s = (s * 16807) % 2147483647) / 2147483647); for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(r() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; } return a; }

// The next mentions to label: a random sample of what the scorecard kept, stratified by channel in proportion,
// plus a share of what it dropped (about 15%), so both precision and the rate of wrong drops are measured.
// The model's reading is not sent: labels are given blind.
export function nextToLabel(sc, limit = 20) {
  const subject = subjectKey(sc);
  const done = new Set(q('SELECT hash FROM check_labels WHERE subject=?').all(subject).map((r) => r.hash));
  const kept = q("SELECT id, channel, platform, url, text, extra FROM score_mentions WHERE scorecard_id=? AND channel != 'ai' AND length(text) >= 12").all(sc.id)
    .map((r) => ({ ...r, under: r.extra ? JSON.parse(r.extra).under || null : null, dropped: false }));
  const dropped = q('SELECT id, channel, platform, url, text, under FROM score_dropped WHERE scorecard_id=? AND length(text) >= 12').all(sc.id).map((r) => ({ ...r, dropped: true }));
  const fresh = (l) => l.map((m) => ({ ...m, hash: textHash(m.text) })).filter((m) => !done.has(m.hash));
  const byCh = new Map(); for (const m of shuffle(fresh(kept), subject)) (byCh.get(m.channel) || byCh.set(m.channel, []).get(m.channel)).push(m);
  // Round-robin weighted by each channel's size keeps the sample proportional at every point it is stopped.
  const order = []; const total = kept.length || 1; const quota = new Map([...byCh].map(([c, l]) => [c, l.length / total])); const taken = new Map();
  while (order.length < Math.min(TARGET, kept.length) && [...byCh.values()].some((l) => l.length)) {
    const [c] = [...byCh].filter(([, l]) => l.length).sort((a, b) => (taken.get(a[0]) || 0) / quota.get(a[0]) - (taken.get(b[0]) || 0) / quota.get(b[0]))[0];
    order.push(byCh.get(c).shift()); taken.set(c, (taken.get(c) || 0) + 1);
  }
  const drops = shuffle(fresh(dropped), subject + '|d');
  const mixed = []; let d = 0;
  for (let i = 0; i < order.length; i++) { mixed.push(order[i]); if ((i + 1) % 6 === 0 && d < drops.length) mixed.push(drops[d++]); }
  while (mixed.length < limit && d < drops.length) mixed.push(drops[d++]);
  const labelled = done.size;
  return { subject, labelled, target: TARGET, items: mixed.slice(0, limit).map(({ hash, channel, platform, url, text, under }) => ({ hash, channel, platform, url, text: String(text).slice(0, 1200), under })) };
}

export function saveLabel(sc, { hash, text, channel, tone, relevant, narrative, by = '' }) {
  if (!hash) throw new Error('hash is required');
  const rel = relevant === false || relevant === 0 ? 0 : 1;
  const t = rel ? Math.max(-1, Math.min(1, Math.round(+tone || 0))) : null;
  q('INSERT OR REPLACE INTO check_labels(subject,hash,text,channel,tone,relevant,narrative,by,at) VALUES(?,?,?,?,?,?,?,?,?)')
    .run(subjectKey(sc), hash, String(text || '').slice(0, 1200), channel || '', t, rel, rel ? (narrative || 'none') : null, String(by).slice(0, 80), now());
}
export const removeLabel = (sc, hash) => q('DELETE FROM check_labels WHERE subject=? AND hash=?').run(subjectKey(sc), hash);

function wilson(k, n, z = 1.96) {
  if (!n) return [null, null];
  const p = k / n, d = 1 + (z * z) / n, c = p + (z * z) / (2 * n), e = z * Math.sqrt((p * (1 - p)) / n + (z * z) / (4 * n * n));
  return [(c - e) / d, (c + e) / d];
}
const rate = (k, n) => { const [lo, hi] = wilson(k, n); return { value: n ? k / n : null, lo, hi, k, n }; };

// Measured accuracy on this scorecard: the readings it holds against the labels for the same text.
export function accuracyOf(sc) {
  const labels = new Map(q('SELECT * FROM check_labels WHERE subject=?').all(subjectKey(sc)).map((r) => [r.hash, r]));
  const out = { labelled: labels.size, target: TARGET, tone: null, relevance: null, narrative: null, statement: null };
  if (!labels.size) return out;
  const kept = q("SELECT text, sentiment, narrative FROM score_mentions WHERE scorecard_id=? AND channel != 'ai'").all(sc.id).map((m) => ({ ...m, lab: labels.get(textHash(m.text)) })).filter((m) => m.lab);
  const dropped = q('SELECT text FROM score_dropped WHERE scorecard_id=?').all(sc.id).map((m) => ({ lab: labels.get(textHash(m.text)) })).filter((m) => m.lab);
  const nKeptAll = q("SELECT COUNT(*) n FROM score_mentions WHERE scorecard_id=? AND channel != 'ai'").get(sc.id).n;
  const nDropAll = q('SELECT COUNT(*) n FROM score_dropped WHERE scorecard_id=?').get(sc.id).n;
  // Tone: on kept mentions the labeller says are about the subject.
  const rel = kept.filter((m) => m.lab.relevant);
  if (rel.length) {
    const conf = { '-1': { '-1': 0, 0: 0, 1: 0 }, 0: { '-1': 0, 0: 0, 1: 0 }, 1: { '-1': 0, 0: 0, 1: 0 } }; // label → model
    for (const m of rel) conf[m.lab.tone][toneOf(m.sentiment)]++;
    const right = rel.filter((m) => toneOf(m.sentiment) === m.lab.tone).length;
    const cls = (c) => { const n = Object.values(conf[c]).reduce((a, b) => a + b, 0); const said = [-1, 0, 1].reduce((a, l) => a + conf[l][c], 0); return { recall: rate(conf[c][c], n), precision: rate(conf[c][c], said) }; };
    out.tone = { accuracy: rate(right, rel.length), negative: cls(-1), positive: cls(1), neutral: cls(0), confusion: conf };
  }
  // Relevance: precision on what was kept; the share wrongly dropped on what was dropped; recall from both,
  // scaled to the scorecard's real totals (the sample over-represents dropped mentions).
  if (kept.length || dropped.length) {
    const prec = rate(kept.filter((m) => m.lab.relevant).length, kept.length);
    const wrongDrop = rate(dropped.filter((m) => m.lab.relevant).length, dropped.length);
    const tp = nKeptAll * (prec.value ?? 1), fn = nDropAll * (wrongDrop.value ?? 0);
    out.relevance = { precision: prec, wrongly_dropped: wrongDrop, recall: tp + fn ? tp / (tp + fn) : null };
  }
  const nar = rel.filter((m) => m.lab.narrative);
  if (nar.length) out.narrative = { agreement: rate(nar.filter((m) => (m.narrative || 'none') === m.lab.narrative).length, nar.length), assigned_by_labeller: rate(nar.filter((m) => m.lab.narrative !== 'none').length, nar.length) };
  const pct = (r) => (r?.value == null ? null : `${Math.round(100 * r.value)}% (95% interval ${Math.round(100 * r.lo)}–${Math.round(100 * r.hi)}%, ${r.n} mentions)`);
  const parts = [out.tone && `tone ${pct(out.tone.accuracy)}`, out.relevance?.precision?.n && `relevance ${pct(out.relevance.precision)}`, out.narrative && `narrative ${pct(out.narrative.agreement)}`].filter(Boolean);
  if (parts.length) out.statement = `Measured accuracy against ${labels.size} hand-labelled mentions of this subject${labels.size < TARGET ? ` (of the ${TARGET} the check set aims for)` : ''}: ${parts.join('; ')}.`;
  return out;
}

// The check set as a spreadsheet, for a client team to label in Excel or Google Sheets: the next mentions to
// label (blind, as on screen), then the filled sheet read back. Rows are matched by their key (the text hash);
// a row without a label is skipped, so a half-labelled sheet can be uploaded and finished later.
const TONES = { negative: -1, neutral: 0, positive: 1 };
const csvCell = (v) => { const t = String(v ?? ''); return /[",\n\r]/.test(t) ? '"' + t.replace(/"/g, '""') + '"' : t; };
export function checksetCsv(sc, narratives, n = TARGET) {
  const s = nextToLabel(sc, n);
  const names = narratives.map((x) => x.label);
  const head = ['key', 'channel', 'comment under', 'text', 'label (negative, neutral, positive, or not about it)', `narrative (one of: ${names.join(' | ') || 'none listed'} | none)`, 'labelled by'];
  const rows = s.items.map((m) => [m.hash, m.channel, m.under || '', String(m.text).replace(/\s+/g, ' '), '', '', '']);
  return '\ufeff' + [head, ...rows].map((r) => r.map(csvCell).join(',')).join('\r\n') + '\r\n';
}
export function parseCsv(text) {
  const rows = []; let row = [], cell = '', q = false; const t = String(text || '').replace(/^\ufeff/, '');
  for (let i = 0; i < t.length; i++) { const c = t[i];
    if (q) { if (c === '"') { if (t[i + 1] === '"') { cell += '"'; i++; } else q = false; } else cell += c; }
    else if (c === '"') q = true; else if (c === ',') { row.push(cell); cell = ''; } else if (c === '\n' || c === '\r') { if (c === '\r' && t[i + 1] === '\n') i++; row.push(cell); rows.push(row); row = []; cell = ''; } else cell += c; }
  if (cell || row.length) { row.push(cell); rows.push(row); }
  return rows.filter((r) => r.some((x) => String(x).trim()));
}
export function importChecksetCsv(sc, text, narratives) {
  const rows = parseCsv(text); if (!rows.length) throw new Error('The file is empty.');
  const h = rows[0].map((x) => String(x).toLowerCase());
  const col = (re) => h.findIndex((x) => re.test(x));
  const K = col(/^key/), L = col(/^label/), N = col(/^narrative/), T = col(/^text/), C = col(/^channel/), B = col(/labelled by/);
  if (K < 0 || L < 0) throw new Error('The sheet needs the "key" and "label" columns from the downloaded file.');
  const byLabel = new Map(narratives.flatMap((x) => [[x.label.toLowerCase(), x.id], [String(x.id).toLowerCase(), x.id]]));
  const out = { saved: 0, skipped: 0, problems: [] };
  for (const [i, r] of rows.slice(1).entries()) {
    const key = String(r[K] || '').trim(); const lab = String(r[L] || '').trim().toLowerCase();
    if (!key || !lab) { out.skipped++; continue; }
    const notAbout = /^not/.test(lab); const tone = TONES[lab];
    if (!notAbout && tone === undefined) { out.problems.push(`Row ${i + 2}: label "${r[L]}" is not negative, neutral, positive or not about it.`); continue; }
    const nr = N >= 0 ? String(r[N] || '').trim().toLowerCase() : '';
    const narrative = !nr || nr === 'none' ? 'none' : byLabel.get(nr);
    if (narrative === undefined) { out.problems.push(`Row ${i + 2}: narrative "${r[N]}" is not one of the listed ones; saved as none.`); }
    saveLabel(sc, { hash: key, text: T >= 0 ? r[T] : '', channel: C >= 0 ? r[C] : '', relevant: !notAbout, tone, narrative: narrative ?? 'none', by: B >= 0 ? r[B] || 'spreadsheet' : 'spreadsheet' });
    out.saved++;
  }
  return out;
}

export const labelCount = (sc) => q('SELECT COUNT(*) n FROM check_labels WHERE subject=?').get(subjectKey(sc)).n;
