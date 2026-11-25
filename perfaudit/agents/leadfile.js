// Lead-file analysis — quality & quantity from the brand's own lead export (CSV
// or XLSX from the CRM, the Meta lead-form download, a Google Sheet export…).
// Named leadfile.js, not leads.js: agents/leads.js is the Lead Quality AGENT, and
// an earlier build had the two overwrite each other.
//
// PRIVACY BY CONSTRUCTION. A lead file holds names, phone numbers and emails.
// It is stored on this machine only, and NOTHING row-level ever reaches a model:
// this module reduces the file to aggregates (counts, rates, distributions) and
// only those enter an agent's prompt, the dashboard and the exports. That is also
// why the lead file does not go through the context-file path, which injects a
// file's raw text into every prompt.
//
// Everything here is computed in code. Columns are detected by header name, the
// status → bucket mapping is shown to the user, and any status the mapping did
// not recognise is listed rather than silently guessed.
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');

// ---- readers ---------------------------------------------------------------
function parseCSV(text) {
  const rows = []; let row = []; let f = ''; let q = false;
  const s = text.replace(/^﻿/, '');
  const first = s.split('\n').find(l => l.trim()) || '';
  const count = ch => (first.match(new RegExp(ch === '\t' ? '\t' : `\\${ch}`, 'g')) || []).length;
  // Pick the delimiter from the busiest line among the first few, since an
  // export's title row may contain none.
  const probe = s.split('\n').slice(0, 6).join('\n');
  const c = ch => (probe.match(new RegExp(ch === '\t' ? '\t' : `\\${ch}`, 'g')) || []).length;
  const delim = c('\t') > c(',') && c('\t') > c(';') ? '\t' : (c(';') > c(',') ? ';' : ',');
  void count;
  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    if (q) {
      if (ch === '"') { if (s[i + 1] === '"') { f += '"'; i++; } else q = false; }
      else f += ch;
    } else if (ch === '"') q = true;
    else if (ch === delim) { row.push(f); f = ''; }
    else if (ch === '\n') { row.push(f); rows.push(row); row = []; f = ''; }
    else if (ch !== '\r') f += ch;
  }
  if (f.length || row.length) { row.push(f); rows.push(row); }
  return rows.filter(r => r.some(v => String(v).trim() !== ''));
}

function zipEntries(buf) {
  const out = {};
  let eocd = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 65557); i--) if (buf.readUInt32LE(i) === 0x06054b50) { eocd = i; break; }
  if (eocd < 0) return out;
  const n = buf.readUInt16LE(eocd + 10); let p = buf.readUInt32LE(eocd + 16);
  for (let k = 0; k < n; k++) {
    if (buf.readUInt32LE(p) !== 0x02014b50) break;
    const method = buf.readUInt16LE(p + 10), csize = buf.readUInt32LE(p + 20);
    const nlen = buf.readUInt16LE(p + 28), xlen = buf.readUInt16LE(p + 30), clen = buf.readUInt16LE(p + 32);
    const loc = buf.readUInt32LE(p + 42);
    const name = buf.slice(p + 46, p + 46 + nlen).toString('utf8');
    const lnl = buf.readUInt16LE(loc + 26), lxl = buf.readUInt16LE(loc + 28);
    const data = buf.slice(loc + 30 + lnl + lxl, loc + 30 + lnl + lxl + csize);
    try { out[name] = method === 8 ? zlib.inflateRawSync(data) : data; } catch { /* skip */ }
    p += 46 + nlen + xlen + clen;
  }
  return out;
}
const xmlUnescape = s => s.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, '&');
const colIndex = ref => { const m = String(ref).match(/^([A-Z]+)/); let n = 0; for (const ch of (m ? m[1] : 'A')) n = n * 26 + (ch.charCodeAt(0) - 64); return n - 1; };
const excelDate = n => { const d = new Date(Math.round((Number(n) - 25569) * 86400000)); return isNaN(d) ? String(n) : d.toISOString().slice(0, 10); };

function parseXLSX(buf) {
  const z = zipEntries(buf);
  const shared = [];
  if (z['xl/sharedStrings.xml']) {
    for (const si of z['xl/sharedStrings.xml'].toString('utf8').match(/<si>[\s\S]*?<\/si>/g) || []) {
      shared.push(xmlUnescape((si.match(/<t[^>]*>([\s\S]*?)<\/t>/g) || []).map(t => t.replace(/<[^>]+>/g, '')).join('')));
    }
  }
  // Dates are serial numbers with a date style; find which cell styles are dates.
  const dateStyles = new Set();
  if (z['xl/styles.xml']) {
    const st = z['xl/styles.xml'].toString('utf8');
    const custom = {};
    for (const m of st.matchAll(/<numFmt numFmtId="(\d+)" formatCode="([^"]*)"/g)) custom[m[1]] = m[2];
    const xfs = (st.match(/<cellXfs[^>]*>([\s\S]*?)<\/cellXfs>/) || [, ''])[1].match(/<xf [^>]*>/g) || [];
    xfs.forEach((xf, i) => {
      const id = (xf.match(/numFmtId="(\d+)"/) || [, '0'])[1];
      if ((+id >= 14 && +id <= 22) || /[dmy]{1,4}[^"]*[dmy]/i.test(custom[id] || '')) dateStyles.add(i);
    });
  }
  const sheetName = Object.keys(z).filter(k => /^xl\/worksheets\/sheet\d+\.xml$/.test(k)).sort()[0];
  if (!sheetName) return [];
  const xml = z[sheetName].toString('utf8');
  const rows = [];
  for (const r of xml.match(/<row[^>]*>[\s\S]*?<\/row>/g) || []) {
    const row = [];
    for (const c of r.match(/<c [^>]*?(?:\/>|>[\s\S]*?<\/c>)/g) || []) {
      const ref = (c.match(/ r="([A-Z]+\d+)"/) || [, 'A1'])[1];
      const t = (c.match(/ t="(\w+)"/) || [, ''])[1];
      const sIdx = Number((c.match(/ s="(\d+)"/) || [, '-1'])[1]);
      let v = (c.match(/<v>([\s\S]*?)<\/v>/) || [, ''])[1];
      if (t === 's') v = shared[Number(v)] || '';
      else if (t === 'inlineStr') v = xmlUnescape(((c.match(/<t[^>]*>([\s\S]*?)<\/t>/) || [, ''])[1]));
      else if (v !== '' && dateStyles.has(sIdx)) v = excelDate(v);
      else v = xmlUnescape(v);
      row[colIndex(ref)] = v;
    }
    rows.push(Array.from(row, x => x == null ? '' : String(x)));
  }
  return rows.filter(r => r.some(v => v.trim() !== ''));
}

function readTable(file) {
  const buf = fs.readFileSync(file);
  if (/\.xlsx$/i.test(file)) return parseXLSX(buf);
  return parseCSV(buf.toString('utf8'));
}

// ---- column detection ------------------------------------------------------
const ROLES = {
  date:     /^(date|created|created[ _]?(at|on|date|time)|lead[ _]?date|submitted|submission|timestamp|time)$/i,
  source:   /^(source|lead[ _]?source|utm[ _]?source|channel|platform|origin)$/i,
  medium:   /^(medium|utm[ _]?medium)$/i,
  campaign: /^(campaign|campaign[ _]?name|utm[ _]?campaign|ad[ _]?campaign)$/i,
  adset:    /^(ad[ _]?set|adset|ad[ _]?set[ _]?name|ad[ _]?group)$/i,
  ad:       /^(ad|ad[ _]?name|creative)$/i,
  status:   /^(status|lead[ _]?status|stage|lead[ _]?stage|disposition|outcome|result|pipeline[ _]?stage)$/i,
  city:     /^(city|town|location)$/i,
  state:    /^(state|region|province)$/i,
  pincode:  /^(pin|pincode|pin[ _]?code|zip|zipcode|postal[ _]?code)$/i,
  product:  /^(product|model|interest|interested[ _]?in|service|variant|plan)$/i,
  phone:    /^(phone|mobile|phone[ _]?number|mobile[ _]?number|contact|contact[ _]?number|whatsapp)$/i,
  email:    /^(email|e-?mail|email[ _]?address)$/i,
  name:     /^(name|full[ _]?name|lead[ _]?name|customer[ _]?name|first[ _]?name)$/i,
  score:    /^(score|lead[ _]?score|quality|rating|grade)$/i,
  owner:    /^(owner|assigned[ _]?to|agent|sales[ _]?rep|executive)$/i,
  value:    /^(value|revenue|deal[ _]?value|amount|order[ _]?value)$/i
};
function detectColumns(header) {
  const map = {};
  header.forEach((h, i) => {
    const k = String(h || '').trim();
    for (const [role, re] of Object.entries(ROLES)) if (map[role] == null && re.test(k)) { map[role] = i; break; }
  });
  return map;
}

// ---- status buckets ----------------------------------------------------------
// Order matters: "not interested" must hit junk before "interested" hits qualified.
const BUCKETS = [
  ['converted', /(won|convert|sale\b|sold|booked|booking|purchas|paid|closed[ -]?won|order|delivered|enrolled|admission|onboard)/i],
  ['junk',      /(junk|spam|fake|invalid|wrong|test\b|duplicate|dup\b|dnd|do not|not interested|no interest|irrelevant|unqualified|disqualif|\blost\b|closed[ -]?lost|rejected)/i],
  ['qualified', /(qualif|hot|warm|interested|sql|mql|appointment|visit|test[ -]?ride|demo|meeting|call ?back|follow|negotiat|proposal|quote|prospect|opportunit)/i],
  ['unworked',  /(new|open|pending|not contacted|uncontacted|no answer|not reachable|unreachable|ringing|busy|untouched|fresh|assigned)/i]
];
const bucketOf = s => { const v = String(s || '').trim(); if (!v) return 'no status'; for (const [b, re] of BUCKETS) if (re.test(v)) return b; return 'unmapped'; };

const validPhone = p => { const d = String(p || '').replace(/\D/g, ''); return d.length >= 10 && d.length <= 13 && !/^(\d)\1+$/.test(d.slice(-10)); };
const validEmail = e => /^[^\s@]+@[^\s@]+\.[a-z]{2,}$/i.test(String(e || '').trim());
const normPhone = p => String(p || '').replace(/\D/g, '').slice(-10);
const toISO = v => {
  const s = String(v || '').trim(); if (!s) return null;
  let d;
  if (/^\d{4}-\d{2}-\d{2}/.test(s)) d = new Date(s.slice(0, 10));
  else if (/^\d{1,2}[/-]\d{1,2}[/-]\d{2,4}/.test(s)) {       // dd/mm/yyyy — the Indian default
    const [a, b, c] = s.split(/[/ -]/); const y = c.length === 2 ? `20${c}` : c.slice(0, 4);
    d = new Date(`${y}-${String(b).padStart(2, '0')}-${String(a).padStart(2, '0')}`);
  } else d = new Date(s);
  return isNaN(d) ? null : d.toISOString().slice(0, 10);
};

function dist(rows, idx, top = 15) {
  if (idx == null) return null;
  const o = {};
  for (const r of rows) { const k = String(r[idx] || '').trim() || '(blank)'; o[k] = (o[k] || 0) + 1; }
  return Object.entries(o).sort((a, b) => b[1] - a[1]).slice(0, top).map(([key, count]) => ({ key, count }));
}

// Quality by a dimension, only for groups large enough for a rate to mean anything.
function qualityBy(rows, idx, statusIdx, minN = 5) {
  if (idx == null || statusIdx == null) return null;
  const g = {};
  for (const r of rows) {
    const k = String(r[idx] || '').trim() || '(blank)';
    const e = g[k] || (g[k] = { key: k, leads: 0, qualified: 0, converted: 0, junk: 0, unworked: 0 });
    e.leads++;
    const b = bucketOf(r[statusIdx]);
    if (b === 'qualified') e.qualified++;
    else if (b === 'converted') { e.converted++; e.qualified++; }   // a conversion was qualified first
    else if (b === 'junk') e.junk++;
    else if (b === 'unworked') e.unworked++;
  }
  const pct = (a, b) => b ? Math.round((a / b) * 1000) / 10 : null;
  return Object.values(g).filter(e => e.leads >= minN).sort((a, b) => b.leads - a.leads).slice(0, 20)
    .map(e => ({ ...e, qualified_pct: pct(e.qualified, e.leads), converted_pct: pct(e.converted, e.leads), junk_pct: pct(e.junk, e.leads) }));
}

function analyse(file, { from, to } = {}) {
  const table = readTable(file);
  if (table.length < 2) return { ok: false, error: 'The lead file has no data rows.' };
  // The header is the first row with at least two recognised columns (exports
  // often carry a title row or two above it).
  let hi = -1, cols = {};
  for (let i = 0; i < Math.min(8, table.length); i++) {
    const c = detectColumns(table[i]);
    if (Object.keys(c).length >= 2) { hi = i; cols = c; break; }
  }
  if (hi < 0) return { ok: false, error: 'No recognisable header row — expected columns such as Date, Source, Campaign, Status, Phone, Email, City.' };
  const header = table[hi];
  let rows = table.slice(hi + 1);
  const totalRows = rows.length;

  let dated = null, outside = 0;
  if (cols.date != null) {
    const withDates = rows.map(r => ({ r, d: toISO(r[cols.date]) }));
    dated = withDates.filter(x => x.d).length;
    if (from && to) {
      outside = withDates.filter(x => x.d && (x.d < from || x.d > to)).length;
      rows = withDates.filter(x => !x.d || (x.d >= from && x.d <= to)).map(x => x.r);
    }
  }

  // Duplicates on phone, else email.
  const seen = new Set(); let dups = 0;
  for (const r of rows) {
    const k = cols.phone != null && normPhone(r[cols.phone]).length === 10 ? `p:${normPhone(r[cols.phone])}`
      : (cols.email != null && validEmail(r[cols.email]) ? `e:${String(r[cols.email]).trim().toLowerCase()}` : null);
    if (!k) continue;
    if (seen.has(k)) dups++; else seen.add(k);
  }
  const phoneValid = cols.phone != null ? rows.filter(r => validPhone(r[cols.phone])).length : null;
  const emailValid = cols.email != null ? rows.filter(r => validEmail(r[cols.email])).length : null;
  const noContact = rows.filter(r => !(cols.phone != null && validPhone(r[cols.phone])) && !(cols.email != null && validEmail(r[cols.email]))).length;

  const buckets = {};
  const unmapped = {};
  if (cols.status != null) {
    for (const r of rows) {
      const b = bucketOf(r[cols.status]);
      buckets[b] = (buckets[b] || 0) + 1;
      if (b === 'unmapped') { const s = String(r[cols.status]).trim(); unmapped[s] = (unmapped[s] || 0) + 1; }
    }
  }
  const n = rows.length;
  const pct = x => (x == null || !n) ? null : Math.round((x / n) * 1000) / 10;

  const byDay = {};
  if (cols.date != null) for (const r of rows) { const d = toISO(r[cols.date]); if (d) byDay[d] = (byDay[d] || 0) + 1; }

  return {
    ok: true,
    file: path.basename(file),
    columns: Object.fromEntries(Object.entries(cols).map(([k, i]) => [k, header[i]])),
    unrecognised_columns: header.filter((h, i) => !Object.values(cols).includes(i) && String(h).trim()).slice(0, 20),
    rows_in_file: totalRows, leads_in_window: n, rows_with_dates: dated, rows_outside_window: outside,
    duplicates: dups, duplicate_pct: pct(dups),
    valid_phone: phoneValid, valid_phone_pct: pct(phoneValid),
    valid_email: emailValid, valid_email_pct: pct(emailValid),
    no_valid_contact: noContact, no_valid_contact_pct: pct(noContact),
    buckets, bucket_pct: Object.fromEntries(Object.entries(buckets).map(([k, v]) => [k, pct(v)])),
    unmapped_statuses: Object.entries(unmapped).sort((a, b) => b[1] - a[1]).slice(0, 15).map(([key, count]) => ({ key, count })),
    status_map: BUCKETS.map(([b, re]) => ({ bucket: b, rule: re.source })),
    by_day: Object.entries(byDay).sort().map(([date, leads]) => ({ date, leads })),
    by_source: dist(rows, cols.source), by_campaign: dist(rows, cols.campaign), by_adset: dist(rows, cols.adset),
    by_status: dist(rows, cols.status), by_city: dist(rows, cols.city), by_state: dist(rows, cols.state),
    by_product: dist(rows, cols.product), by_owner: dist(rows, cols.owner),
    quality_by_source: qualityBy(rows, cols.source, cols.status),
    quality_by_campaign: qualityBy(rows, cols.campaign, cols.status),
    quality_by_city: qualityBy(rows, cols.city, cols.status)
  };
}

module.exports = { analyse, parseCSV, parseXLSX, detectColumns, bucketOf };
