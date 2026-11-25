'use strict';
// TRAI tariff-related information ingest.
//
// TRAI's XLSX files are the clean versioned baseline, because they carry genre,
// language, MRP and SD/HD status that Broadcast Seva lacks. Broadcast Seva is
// then the daily delta layer for CIN, directors, satellite and cancellations.
//
// Two quirks of the real files drive the parser:
//   - the broadcaster column is blank on continuation rows, so it carries
//     forward; a positional parser that ignores cell references reads those
//     rows shifted one column left and silently mislabels every channel;
//   - the sheet's own title row states "As on 30.06.2026", which is the real
//     as-on date. The filename date is the PUBLICATION date and is later. The
//     snapshot records the sheet's date, not the file's.

const crypto = require('node:crypto');
const net = require('../lib/net');
const xlsx = require('../lib/xlsx');
const { db, nowIso, openSnapshot, closeSnapshot } = require('../db');
const R = require('../domain/resolve');
const L = require('../domain/language');
const T = require('../domain/taxonomy');
const { upsertBroadcaster, resolveOrCreate, mapColumns } = require('./broadcastseva');

const TARIFF_PAGE = 'https://www.trai.gov.in/consumer-info/broadcasting/tariff-related-info';
const ORIGIN = 'https://www.trai.gov.in';

// --- discovery -------------------------------------------------------------
// Hardcoding a file URL guarantees a stale ingest the next time TRAI publishes,
// so the current files are discovered from the page each run.

function classify(href) {
  // Underscores are word characters, so \bmrp\b does NOT match
  // "MRP_23072026.xlsx". Separators are flattened to spaces before matching.
  const f = decodeURIComponent(href).toLowerCase().replace(/[_\-.]+/g, ' ');
  if (/bouquet/.test(f)) return 'trai_bouquet';
  if (/\bfta\b|free\s*to\s*air/.test(f)) return 'trai_fta';
  if (/\bmrp\b/.test(f)) return 'trai_mrp';
  return null;
}

// Prefer a DDMMYYYY or DD.MM.YYYY stamp in the filename; fall back to the
// /YYYY-MM/ path segment so an undated file still sorts.
function dateKey(href) {
  const f = decodeURIComponent(href);
  let m = /(\d{2})[.\-_]?(\d{2})[.\-_]?(20\d{2})/.exec(f);
  if (m) return `${m[3]}-${m[2]}-${m[1]}`;
  m = /\/(20\d{2})-(\d{2})\//.exec(f);
  if (m) return `${m[1]}-${m[2]}-01`;
  return '0000-00-00';
}

async function discover() {
  const res = await net.get(TARIFF_PAGE, { timeout: 60000 });
  const html = res.body.toString('utf8');
  const seen = new Set();
  const all = [];
  for (const m of html.matchAll(/href="([^"]*\.xlsx)"/gi)) {
    const url = m[1].startsWith('http') ? m[1] : ORIGIN + m[1];
    if (seen.has(url)) continue;
    seen.add(url);
    all.push({ url, filename_kind: classify(url), dateKey: dateKey(url) });
  }
  all.sort((a, b) => b.dateKey.localeCompare(a.dateKey));
  // The newest few files of each filename kind are candidates. Filenames are only
  // a hint: on 2 September 2026 TRAI published the MRP list under the name
  // "Bouquet_02092026.xlsx", so every candidate is classified by its CONTENTS.
  const perKind = {};
  return all.filter((f) => {
    const k = f.filename_kind || 'unknown';
    perKind[k] = (perKind[k] || 0) + 1;
    return perKind[k] <= 3;
  });
}

// What a TRAI workbook actually is, read from its first sheet's title and header.
function classifyContent(sheets) {
  const first = (sheets[0] && sheets[0].rows) || [];
  const head = first.slice(0, 4).map((r) => r.join(' ')).join(' ').toLowerCase();
  if (/mrp\s+of\s+pay\s+channels/.test(head)) return 'trai_mrp';
  if (/list\s+of\s+fta|free\s*to\s*air|fta\s+channels/.test(head)) return 'trai_fta';
  const anyBouquetHeader = sheets.some((sh) => sh.rows.slice(0, 6).some((r) => r.some((c) => /bouquet\s*name/i.test(String(c)))));
  if (anyBouquetHeader) return 'trai_bouquet';
  return null;
}

// The sheet's own "As on" line is authoritative over the filename.
function asOnFromSheet(rows) {
  for (const row of rows.slice(0, 4)) {
    for (const cell of row) {
      const m = /as\s*on\s*:?\s*(\d{1,2})[.\-/](\d{1,2})[.\-/](\d{4})/i.exec(String(cell || ''));
      if (m) return `${m[3]}-${String(m[2]).padStart(2, '0')}-${String(m[1]).padStart(2, '0')}`;
    }
  }
  return null;
}

// Find the header row by scoring, not by first match. TRAI's title row also
// contains the word "channel" ("List of FTA Channels, permitted by MIB..."), so
// a first-match rule picks the title, every column index comes back -1, and the
// ingest reports zero rows instead of an error.
const HEADER_WORDS = /(s\.?\s*no|name|channel|genre|lang|mrp|price|retail|category|company|broadcaster|permission|sd|hd|bouquet|carte)/i;

function headerIndex(rows) {
  let best = 0, bestScore = 0;
  for (let i = 0; i < Math.min(rows.length, 10); i++) {
    const cells = rows[i] || [];
    if (cells.length < 3) continue;
    // Header cells are short labels. A 200-character title cell is prose.
    const score = cells.filter((c) => {
      const t = String(c || '').trim();
      return t.length > 0 && t.length < 80 && HEADER_WORDS.test(t);
    }).length;
    if (score > bestScore) { bestScore = score; best = i; }
  }
  return bestScore >= 3 ? best : 0;
}

// --- MRP: 343 pay channels with genre, language, MRP and SD/HD -------------

async function runMrp(url, log, preloaded) {
  const snapId = openSnapshot('trai_mrp', 'pay channel list with genre, language, MRP and SD/HD');
  const today = nowIso().slice(0, 10);
  try {
    const res = preloaded || await net.get(url, { timeout: 120000 });
    const sha = crypto.createHash('sha256').update(res.body).digest('hex');
    const sheets = xlsx.parse(res.body);
    const rows = sheets[0].rows;
    const asOn = asOnFromSheet(rows);
    const hi = headerIndex(rows);
    const idx = mapColumns(rows[hi], {
      broadcaster: /name\s*of\s*the\s*broadcaster/i,
      channel: /name\s*of\s*the\s*channel/i,
      genre: /genre/i,
      language: /lang/i,
      mrp: /maximum\s*retail|mrp/i,
      sdhd: /sd\s*or\s*hd|declared\s*as/i,
    });

    let broadcaster = null, count = 0, unmatchedGenre = 0;
    db.prepare('BEGIN').run();
    try {
      for (const row of rows.slice(hi + 1)) {
        if (row[idx.broadcaster]) broadcaster = row[idx.broadcaster];   // carry forward
        const name = row[idx.channel];
        if (!name) continue;
        const bcId = upsertBroadcaster(broadcaster, null, today, snapId, null);
        const chId = resolveOrCreate({
          name, broadcaster_id: bcId,
          mib_category: null, permission_type: null, satellite: null, satellite_type: null,
          lang_raw: row[idx.language] || null, source_key: 'trai_mrp',
        }, today, snapId, null);
        const g = T.normaliseTrai(row[idx.genre]);
        if (!g.genre && row[idx.genre]) unmatchedGenre++;
        db.prepare(
          `UPDATE channels SET trai_genre=COALESCE(?,trai_genre), pay_fta='pay',
             mrp=COALESCE(?,mrp), sd_hd=COALESCE(?,sd_hd), last_seen=? WHERE id=?`
        ).run(g.genre, toNum(row[idx.mrp]), (row[idx.sdhd] || '').toUpperCase() || null, today, chId);
        db.prepare('INSERT OR IGNORE INTO channel_names (channel_id,source_key,name_raw,snapshot_id) VALUES (?,?,?,?)')
          .run(chId, 'trai_mrp', name, snapId);
        count++;
      }
      db.prepare('COMMIT').run();
    } catch (e) { db.prepare('ROLLBACK').run(); throw e; }

    if (!count) {
      closeSnapshot(snapId, { status: 'failed', sha256: sha, bytes: res.body.length, as_on: asOn, row_count: 0,
        note: 'parsed zero rows — the sheet layout has probably changed', artefact: url });
      throw new Error('TRAI MRP sheet parsed zero rows. Header row detection failed or the layout changed.');
    }
    closeSnapshot(snapId, {
      status: 'ok', sha256: sha, bytes: res.body.length, as_on: asOn, row_count: count,
      note: `${count} pay channels${unmatchedGenre ? `, ${unmatchedGenre} genre strings unmatched` : ''}`,
      artefact: url,
    });
    log && log(`  MRP: ${count} pay channels, as on ${asOn || 'unstated'}`);
    return { source: 'trai_mrp', count, as_on: asOn, unmatched_genre: unmatchedGenre, url };
  } catch (e) {
    closeSnapshot(snapId, { status: 'failed', note: e.message });
    throw e;
  }
}

// --- FTA: channels permitted by MIB that are not reported as pay -----------

async function runFta(url, log, preloaded) {
  const snapId = openSnapshot('trai_fta', 'free-to-air channel list, derived by TRAI from Broadcast Seva');
  const today = nowIso().slice(0, 10);
  try {
    const res = preloaded || await net.get(url, { timeout: 120000 });
    const sha = crypto.createHash('sha256').update(res.body).digest('hex');
    const rows = xlsx.parse(res.body)[0].rows;
    const asOn = asOnFromSheet(rows);
    const hi = headerIndex(rows);
    const idx = mapColumns(rows[hi], {
      company: /company/i, channel: /channel\s*name/i, category: /category/i,
      language: /lang/i, permission: /permission\s*type/i,
    });

    let company = null, count = 0;
    db.prepare('BEGIN').run();
    try {
      for (const row of rows.slice(hi + 1)) {
        if (row[idx.company]) company = row[idx.company];
        const name = row[idx.channel];
        if (!name) continue;
        const bcId = upsertBroadcaster(company, null, today, snapId, null);
        const chId = resolveOrCreate({
          name, broadcaster_id: bcId,
          mib_category: T.normaliseMib(row[idx.category]),
          permission_type: row[idx.permission] || null,
          satellite: null, satellite_type: null,
          lang_raw: row[idx.language] || null, source_key: 'trai_fta',
        }, today, snapId, null);
        // Only claim FTA where the channel is not already reported as pay: the
        // pay list is a positive assertion, this list is a residual.
        db.prepare(`UPDATE channels SET pay_fta=CASE WHEN pay_fta='pay' THEN 'pay' ELSE 'fta' END, last_seen=? WHERE id=?`)
          .run(today, chId);
        db.prepare('INSERT OR IGNORE INTO channel_names (channel_id,source_key,name_raw,snapshot_id) VALUES (?,?,?,?)')
          .run(chId, 'trai_fta', name, snapId);
        count++;
      }
      db.prepare('COMMIT').run();
    } catch (e) { db.prepare('ROLLBACK').run(); throw e; }

    if (!count) {
      closeSnapshot(snapId, { status: 'failed', sha256: sha, bytes: res.body.length, as_on: asOn, row_count: 0,
        note: 'parsed zero rows — the sheet layout has probably changed', artefact: url });
      throw new Error('TRAI FTA sheet parsed zero rows. Header row detection failed or the layout changed.');
    }
    closeSnapshot(snapId, { status: 'ok', sha256: sha, bytes: res.body.length, as_on: asOn, row_count: count, note: `${count} FTA channels`, artefact: url });
    log && log(`  FTA: ${count} channels, as on ${asOn || 'unstated'}`);
    return { source: 'trai_fta', count, as_on: asOn, url };
  } catch (e) {
    closeSnapshot(snapId, { status: 'failed', note: e.message });
    throw e;
  }
}

// --- Bouquets: one sheet per broadcaster ------------------------------------

async function runBouquet(url, log, preloaded, sourceAsOn) {
  // Bouquets are versioned by the date the FILE states, not the fetch date.
  // Versioning by fetch date made every re-read of the same file a second copy,
  // and the carriage score then counted each membership twice.
  const snapId = openSnapshot('trai_bouquet', 'bouquet composition and pricing, one sheet per broadcaster');
  const today = nowIso().slice(0, 10);
  try {
    const res = preloaded || await net.get(url, { timeout: 180000 });
    const sha = crypto.createHash('sha256').update(res.body).digest('hex');
    const sheets = xlsx.parse(res.body);
    let bouquets = 0, members = 0, matched = 0;
    const bqAsOn = sourceAsOn || dateKey(url) || today;

    db.prepare('BEGIN').run();
    try {
      for (const sheet of sheets) {
        const rows = sheet.rows;
        if (rows.length < 3) continue;
        const hi = headerIndex(rows);
        const idx = mapColumns(rows[hi], {
          bouquet: /bouquet\s*name/i,
          channel: /channels?\s*in\s*bouquet/i,
          alacarte: /a\s*la\s*carte/i,
          mrp: /mrp\s*of\s*bouquet/i,
        });
        if (idx.bouquet < 0 || idx.channel < 0) continue;
        const broadcaster = String(rows[0][0] || sheet.name).trim();

        let currentId = null;
        for (const row of rows.slice(hi + 1)) {
          const bqName = row[idx.bouquet];
          if (bqName) {
            db.prepare(
              `INSERT INTO bouquets (broadcaster,name,mrp,as_on,snapshot_id) VALUES (?,?,?,?,?)
               ON CONFLICT(broadcaster,name,as_on) DO UPDATE SET mrp=excluded.mrp, snapshot_id=excluded.snapshot_id`
            ).run(broadcaster, bqName, toNum(row[idx.mrp]), bqAsOn, snapId);
            // Always read the id back. On a conflict-update lastInsertRowid is
            // not the updated row's id, and a stale non-zero value points at a
            // bouquet that does not exist, which surfaces as an FK failure on
            // the membership insert several rows later.
            currentId = db.prepare('SELECT id FROM bouquets WHERE broadcaster=? AND name=? AND as_on=?')
              .get(broadcaster, bqName, bqAsOn).id;
            bouquets++;
          }
          const chRaw = row[idx.channel];
          if (!chRaw || !currentId) continue;
          const ch = db.prepare('SELECT id FROM channels WHERE norm_name=? ORDER BY (broadcaster_id IS NOT NULL) DESC LIMIT 1').get(R.normName(chRaw));
          if (ch) matched++;
          // OR IGNORE would freeze a null channel_id forever: a membership
          // written before its channel existed could never resolve, and every
          // carriage figure built on bouquet membership would inherit the loss.
          db.prepare(
            `INSERT INTO bouquet_channels (bouquet_id,channel_id,channel_raw,alacarte_mrp) VALUES (?,?,?,?)
             ON CONFLICT(bouquet_id,channel_raw) DO UPDATE SET
               channel_id=COALESCE(excluded.channel_id, bouquet_channels.channel_id),
               alacarte_mrp=COALESCE(excluded.alacarte_mrp, bouquet_channels.alacarte_mrp)`
          ).run(currentId, ch ? ch.id : null, chRaw, toNum(row[idx.alacarte]));
          members++;
        }
      }
      db.prepare('COMMIT').run();
    } catch (e) { db.prepare('ROLLBACK').run(); throw e; }

    if (!bouquets) {
      closeSnapshot(snapId, { status: 'failed', sha256: sha, bytes: res.body.length, row_count: 0,
        note: 'parsed zero bouquets — no sheet carries a "Bouquet Name" column', artefact: url });
      throw new Error('TRAI bouquet workbook parsed zero bouquets. The file may be mislabelled or the layout changed.');
    }
    closeSnapshot(snapId, {
      status: 'ok', sha256: sha, bytes: res.body.length, as_on: bqAsOn, row_count: bouquets,
      note: `${bouquets} bouquets, ${members} memberships, ${matched} resolved to a channel`, artefact: url,
    });
    log && log(`  Bouquets: ${bouquets} bouquets, ${members} memberships (${matched} resolved)`);
    return { source: 'trai_bouquet', bouquets, members, matched, url };
  } catch (e) {
    closeSnapshot(snapId, { status: 'failed', note: e.message });
    throw e;
  }
}

async function run(opts = {}) {
  const log = opts.log || (() => {});
  log('Discovering the current TRAI files…');
  const candidates = await discover();
  if (!candidates.length) throw new Error('No XLSX files found on the TRAI tariff page. The page layout may have changed.');

  // Download and classify every candidate by content. The files are small (30 to
  // 160 KB), so reading a dozen is cheaper than trusting a wrong filename.
  const typed = [];
  const mislabelled = [];
  for (const c of candidates) {
    try {
      const res = await net.get(c.url, { timeout: 120000, retries: 1 });
      const sheets = xlsx.parse(res.body);
      const kind = classifyContent(sheets);
      if (!kind) continue;
      const asOn = asOnFromSheet(sheets[0].rows) || c.dateKey;
      if (c.filename_kind && c.filename_kind !== kind) {
        mislabelled.push({ file: decodeURIComponent(c.url.split('/').pop()), named_as: c.filename_kind, actually: kind, as_on: asOn });
      }
      typed.push({ ...c, kind, as_on: asOn, res });
    } catch (e) {
      log(`  could not read ${c.url.split('/').pop()}: ${e.message}`);
    }
  }
  for (const m of mislabelled) log(`  ! "${m.file}" is named as ${m.named_as} but contains the ${m.actually} list (as on ${m.as_on})`);

  const newest = {};
  for (const t of typed) {
    const key = (t.as_on || '') + ' ' + t.dateKey;
    if (!newest[t.kind] || key > newest[t.kind]._key) newest[t.kind] = { ...t, _key: key };
  }
  for (const k of Object.keys(newest)) log(`  using ${k}: ${decodeURIComponent(newest[k].url.split('/').pop())} (as on ${newest[k].as_on})`);

  const out = { candidates: candidates.length, mislabelled, results: [] };
  // MRP first: it is the positive pay assertion that the FTA residual defers to.
  const step = async (kind, fn) => {
    if (!newest[kind]) return;
    try { out.results.push(await fn(newest[kind].url, log, newest[kind].res, newest[kind].as_on)); }
    catch (e) { out.results.push({ source: kind, error: e.message }); log(`  ! ${kind}: ${e.message}`); }
  };
  await step('trai_mrp', runMrp);
  await step('trai_fta', runFta);
  await step('trai_bouquet', runBouquet);
  return out;
}

function toNum(v) {
  if (v === null || v === undefined || v === '') return null;
  const n = Number(String(v).replace(/[^0-9.\-]/g, ''));
  return Number.isFinite(n) ? n : null;
}

module.exports = { run, discover, classifyContent, runMrp, runFta, runBouquet, TARIFF_PAGE };
