'use strict';
// Tenant TV-currency intake.
//
// BARC has no API and no developer programme, and its licence forbids a third
// party from holding a central corpus or redistributing the data. So TV ratings
// enter this platform one way only: the tenant exports from its own licensed
// YUMI workstation and uploads the file. Those rows are internal-scope by
// construction and are never used to compute anything shared across tenants.
//
// YUMI export layouts vary by report template, so the importer maps columns by
// header text rather than position, and reports exactly which columns it used
// and which it ignored so a planner can see whether the file was read correctly.

const { db, nowIso } = require('../db');
const R = require('../domain/resolve');

// CSV with quoted fields, doubled quotes and embedded newlines. Also accepts
// tab-separated exports, which YUMI can produce.
function parseCsv(text) {
  const src = String(text || '').replace(/^﻿/, '');
  const firstLine = src.split(/\r?\n/, 1)[0] || '';
  const delim = (firstLine.match(/\t/g) || []).length > (firstLine.match(/,/g) || []).length ? '\t' : ',';
  const rows = [];
  let row = [], field = '', q = false;
  for (let i = 0; i < src.length; i++) {
    const ch = src[i];
    if (q) {
      if (ch === '"') { if (src[i + 1] === '"') { field += '"'; i++; } else q = false; }
      else field += ch;
      continue;
    }
    if (ch === '"') q = true;
    else if (ch === delim) { row.push(field); field = ''; }
    else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && src[i + 1] === '\n') i++;
      row.push(field); field = '';
      if (row.some((c) => c.trim() !== '')) rows.push(row.map((c) => c.trim()));
      row = [];
    } else field += ch;
  }
  row.push(field);
  if (row.some((c) => c.trim() !== '')) rows.push(row.map((c) => c.trim()));
  return rows;
}

const DIMENSIONS = {
  channel: /^(channel|channel\s*name|network)$/i,
  programme: /^(programme|program|programme\s*name|program\s*name|show|title|description)$/i,
  period: /^(week|week\s*no|week\s*number|period|date|telecast\s*date|week\s*ending)$/i,
  target_group: /^(tg|target|target\s*group|demographic|audience)$/i,
  market: /^(market|region|geography|state|cluster|centre|center)$/i,
  universe: /^(universe|universe\s*version)$/i,
};

// Currency metrics a YUMI export may carry. Rat% and Cume Reach% are recognised
// but flagged: fair usage prohibits them in external use, so they may inform
// internal planning only.
const METRICS = [
  [/^ama\s*('?000|\(000\)|in\s*000|thousands?)?$/i, 'AMA (000)'],
  [/^(rat\s*%?|rating\s*%?|tvr|trp)$/i, 'Rat%'],
  [/^share\s*%?$/i, 'Share%'],
  [/^cume\s*reach\s*('?000|\(000\))$/i, 'Cume Reach (000)'],
  [/^cume\s*reach\s*%$/i, 'Cume Reach%'],
  [/^(viewing\s*minutes|vm|viewership\s*minutes|minutes\s*viewed)(\s*\(.*\))?$/i, 'Viewing minutes'],
  [/^(impressions?|imp\s*\(000\))$/i, 'Impressions (000)'],
  [/^(grp|grps)$/i, 'GRP'],
  [/^(ats|average\s*time\s*spent)$/i, 'ATS'],
];
const EXTERNAL_PROHIBITED = new Set(['Rat%', 'Cume Reach%']);

function mapHeader(header) {
  const map = { dims: {}, metrics: [], ignored: [] };
  header.forEach((h, i) => {
    const t = h.replace(/\s+/g, ' ').trim();
    for (const [k, re] of Object.entries(DIMENSIONS)) {
      if (re.test(t) && map.dims[k] == null) { map.dims[k] = i; return; }
    }
    for (const [re, name] of METRICS) {
      if (re.test(t)) { map.metrics.push({ index: i, name, header: h }); return; }
    }
    map.ignored.push(h);
  });
  return map;
}

function toNum(v) {
  if (v == null || v === '') return null;
  const n = Number(String(v).replace(/,/g, '').replace(/%$/, ''));
  return Number.isFinite(n) ? n : null;
}

function importCsv(text, filename) {
  const rows = parseCsv(text);
  if (rows.length < 2) throw new Error('The file has no data rows.');
  // Exports often carry a title block above the table; take the first row that
  // names both a channel and at least one metric as the header.
  let hi = rows.findIndex((r) => {
    const m = mapHeader(r);
    return m.dims.channel != null && m.metrics.length > 0;
  });
  if (hi < 0) throw new Error('No header row names both a channel column and a currency metric (AMA, Rat%, Share%, Cume Reach, viewing minutes, GRP). Check the export template.');
  const map = mapHeader(rows[hi]);
  if (map.dims.programme == null) throw new Error('The header has no programme column, so rows cannot be matched to programmes.');

  const findChannel = db.prepare("SELECT id FROM channels WHERE norm_name=? ORDER BY (status='permitted') DESC LIMIT 1");
  const at = nowIso();
  const up = db.prepare('INSERT INTO currency_uploads (filename,uploaded_at,rows,metrics,columns_json,note) VALUES (?,?,?,?,?,?)')
    .run(filename || 'upload.csv', at, 0, map.metrics.map((m) => m.name).join(', '), JSON.stringify({ dims: map.dims, metrics: map.metrics, ignored: map.ignored }), null);
  const uploadId = Number(up.lastInsertRowid);
  const ins = db.prepare(
    `INSERT INTO currency_observations (upload_id,channel_raw,channel_id,programme_raw,programme_norm,period,target_group,market,metric,value,universe_version)
     VALUES (?,?,?,?,?,?,?,?,?,?,?)`
  );

  let n = 0, resolvedChannels = 0;
  const cell = (r, k) => (map.dims[k] != null ? r[map.dims[k]] || null : null);
  db.prepare('BEGIN').run();
  try {
    for (const r of rows.slice(hi + 1)) {
      const ch = cell(r, 'channel');
      const prog = cell(r, 'programme');
      if (!ch || !prog) continue;
      const hit = findChannel.get(R.normName(ch));
      if (hit) resolvedChannels++;
      for (const m of map.metrics) {
        const v = toNum(r[m.index]);
        if (v == null) continue;
        ins.run(uploadId, ch, hit ? hit.id : null, prog, R.normTitle(prog), cell(r, 'period'), cell(r, 'target_group'),
          cell(r, 'market'), m.name, v, cell(r, 'universe'));
        n++;
      }
    }
    db.prepare('UPDATE currency_uploads SET rows=?, note=? WHERE id=?').run(n,
      `${n} observations; ${map.ignored.length} columns ignored`, uploadId);
    db.prepare('COMMIT').run();
  } catch (e) { db.prepare('ROLLBACK').run(); throw e; }

  return {
    upload_id: uploadId, observations: n,
    metrics: map.metrics.map((m) => ({ name: m.name, header: m.header, external_use: EXTERNAL_PROHIBITED.has(m.name) ? 'prohibited by fair usage' : 'permitted' })),
    dimensions: Object.fromEntries(Object.entries(map.dims).map(([k, i]) => [k, rows[hi][i]])),
    ignored_columns: map.ignored,
  };
}

// Currency for one programme on one channel. A programme title is matched on the
// normalised title AND the channel, because the same title airs on sister
// channels as a distinct entity with its own currency.
function forProgramme(programme) {
  const rows = db.prepare(
    `SELECT co.*, cu.filename, cu.uploaded_at FROM currency_observations co JOIN currency_uploads cu ON cu.id=co.upload_id
      WHERE co.programme_norm=? ORDER BY co.period DESC`
  ).all(programme.title_norm);
  const R2 = require('../domain/resolve');
  const chNorm = R2.normName(programme.channel_name || '').replace(/\b(hd|sd)\b/g, '').replace(/\s+/g, ' ').trim();
  const onChannel = rows.filter((r) => {
    if (programme.channel_id && r.channel_id) return r.channel_id === programme.channel_id;
    const rn = R2.normName(r.channel_raw).replace(/\b(hd|sd)\b/g, '').replace(/\s+/g, ' ').trim();
    return rn && chNorm && (rn === chNorm || rn.includes(chNorm) || chNorm.includes(rn));
  });
  return onChannel.map((r) => ({
    metric: r.metric, value: r.value, period: r.period, target_group: r.target_group, market: r.market,
    universe: r.universe_version, channel: r.channel_raw, programme: r.programme_raw,
    source: `Tenant BARC export "${r.filename}", uploaded ${String(r.uploaded_at).slice(0, 10)}`,
    external_use: EXTERNAL_PROHIBITED.has(r.metric) ? 'prohibited' : 'direct output only',
  }));
}

function uploads() {
  return db.prepare('SELECT * FROM currency_uploads ORDER BY uploaded_at DESC').all();
}

module.exports = { importCsv, parseCsv, mapHeader, forProgramme, uploads, EXTERNAL_PROHIBITED };
