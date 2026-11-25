'use strict';
// DD Free Dish carriage ingest.
//
// Free Dish carriage is the strongest single free-reach signal available for
// Indian television and it costs nothing, so it belongs in the commons. Two
// facts shape the ingest.
//
// First, it must be VERSIONED BY FISCAL YEAR, never stored as a boolean. The
// FY27 cycle alone saw fourteen channels added, twenty-nine removed and seven
// LCN moves effective 1 April 2026, so "is on Free Dish" is meaningless without
// a year attached.
//
// Second, the published lineup is a PDF and it is stale — the current file on
// Prasar Bharati's Free Dish page is dated 11.10.2024. The ingest records that
// age on the snapshot and the interface shows it, rather than presenting a
// two-year-old lineup as current. The auction notices that would refresh it are
// scanned images with no text layer; those are flagged as needing OCR rather
// than silently skipped.
//
// Verified 30 August 2026: ddfreedish.gov.in does not resolve (NXDOMAIN). The
// working path is Prasar Bharati's own Free Dish page.

const crypto = require('node:crypto');
const net = require('../lib/net');
const pdftext = require('../lib/pdftext');
const { db, nowIso, openSnapshot, closeSnapshot } = require('../db');
const R = require('../domain/resolve');
const { fiscalYear } = require('./prasar');

const PAGE = 'https://prasarbharati.gov.in/free-dish/';
const ORIGIN = 'https://prasarbharati.gov.in';

// Channel names that are slot bookkeeping rather than channels.
const NON_CHANNEL = /^(test|vacant|blank|reserved|spare|nil|n\/?a|-+)$/i;

async function discover() {
  const res = await net.get(PAGE, { timeout: 60000 });
  const html = res.body.toString('utf8');
  const out = [];
  for (const m of html.matchAll(/href="([^"]*\.pdf)"/gi)) {
    const url = m[1].startsWith('http') ? m[1] : ORIGIN + m[1];
    const f = decodeURIComponent(url).toLowerCase();
    // Order matters. "Procedure for Allotment / Change of LCN..." contains "LCN"
    // but is a rulebook, not a lineup; classifying it as a lineup makes it sort
    // first on its newer date and the real channel list is never read.
    const isProcess = /procedure|methodology|notice|auction|e-?auction|result|annexure|application/.test(f);
    let kind = null;
    if (!isProcess && /channel.*list|list.*channel|lineup|lcn.*list/.test(f)) kind = 'lineup';
    else if (isProcess) kind = 'auction';
    if (kind) out.push({ kind, url, as_on: dateFrom(f) });
  }
  return out;
}

function dateFrom(s) {
  const m = /(\d{1,2})[.\-_](\d{1,2})[.\-_](20\d{2})/.exec(s);
  if (m) return `${m[3]}-${String(m[2]).padStart(2, '0')}-${String(m[1]).padStart(2, '0')}`;
  const y = /\/(20\d{2})\/(\d{2})\//.exec(s);
  return y ? `${y[1]}-${y[2]}-01` : null;
}

// The lineup PDF lays slots out in columns, so the text extracts as a stream of
// "<slot>. <NAME>" tokens with the columns interleaved. Slot number and name is
// all that is needed, and the interleaving does not matter.
function parseSlots(text) {
  const out = [];
  const re = /(\d{1,3})\.\s+([A-Za-z0-9][^\n]*?)(?=\s+\d{1,3}\.\s+|\s*\n|$)/g;
  let m;
  while ((m = re.exec(text)) !== null) {
    const lcn = Number(m[1]);
    const name = m[2].replace(/\s+/g, ' ').trim();
    if (!name || lcn < 1 || lcn > 999) continue;
    if (NON_CHANNEL.test(name)) { out.push({ lcn, name, vacant: true }); continue; }
    if (name.length > 60) continue;                    // a run of prose, not a name
    out.push({ lcn, name, vacant: false });
  }
  return out;
}


async function run(opts = {}) {
  const log = opts.log || (() => {});
  const today = nowIso().slice(0, 10);
  log('Discovering DD Free Dish documents…');

  let docs;
  try {
    docs = await discover();
  } catch (e) {
    const snapId = openSnapshot('freedish', 'discovery');
    closeSnapshot(snapId, { status: 'failed', note: 'Free Dish page unreachable: ' + e.message });
    throw e;
  }

  const lineups = docs.filter((d) => d.kind === 'lineup').sort((a, b) => String(b.as_on).localeCompare(String(a.as_on)));
  const auctions = docs.filter((d) => d.kind === 'auction');
  log(`  found ${lineups.length} lineup document(s) and ${auctions.length} auction document(s)`);

  const result = { lineups: lineups.length, auctions: auctions.length, slots: 0, matched: 0, vacant: 0, needs_ocr: [], as_on: null, stale_days: null };

  if (!lineups.length) {
    const snapId = openSnapshot('freedish', 'lineup');
    closeSnapshot(snapId, { status: 'failed', note: 'no lineup PDF found on the Free Dish page' });
    return result;
  }

  const doc = lineups[0];
  const snapId = openSnapshot('freedish', 'LCN lineup: ' + doc.url.split('/').pop());
  try {
    const res = await net.get(doc.url, { timeout: 180000 });
    const sha = crypto.createHash('sha256').update(res.body).digest('hex');
    const parsed = pdftext.extract(res.body);

    if (parsed.needsOcr) {
      closeSnapshot(snapId, {
        status: 'failed', sha256: sha, bytes: res.body.length, as_on: doc.as_on,
        note: 'the lineup PDF carries no usable text layer and needs OCR', artefact: doc.url,
      });
      result.needs_ocr.push(doc.url);
      log('  lineup PDF has no text layer — flagged for OCR, nothing ingested');
      return result;
    }

    // The document states its own as-on date; prefer it over the filename.
    const stated = /as\s*on\s*(\d{1,2})[.\-/](\d{1,2})[.\-/](20\d{2})/i.exec(parsed.text);
    const asOn = stated ? `${stated[3]}-${String(stated[2]).padStart(2, '0')}-${String(stated[1]).padStart(2, '0')}` : doc.as_on;
    const fy = fiscalYear(asOn || today);

    const slots = parseSlots(parsed.text);
    if (!slots.length) {
      // A readable PDF that yields no slots means the layout changed. Record a
      // failure and keep the previous year's carriage rather than wiping it.
      closeSnapshot(snapId, { status: 'failed', sha256: sha, bytes: res.body.length, as_on: asOn,
        note: 'text layer read but no "<slot>. <channel>" entries found — layout changed', artefact: doc.url });
      log('  lineup parsed zero slots — recorded as failed, existing carriage kept');
      return result;
    }
    const seenLcn = new Set();
    let matched = 0, vacant = 0;

    db.prepare('BEGIN').run();
    try {
      db.prepare('DELETE FROM carriage WHERE platform=? AND fiscal_year=?').run('freedish', fy);
      for (const s of slots) {
        if (seenLcn.has(s.lcn)) continue;      // the PDF repeats slots across tables
        seenLcn.add(s.lcn);
        if (s.vacant) { vacant++; continue; }
        const ch = db.prepare(
          'SELECT id FROM channels WHERE norm_name=? ORDER BY (status=\'permitted\') DESC, (broadcaster_id IS NOT NULL) DESC LIMIT 1'
        ).get(R.normName(s.name));
        if (!ch) continue;                     // an unmatched slot name is not a channel we can assert
        matched++;
        db.prepare(
          `INSERT OR IGNORE INTO carriage (channel_id,platform,lcn,pack,fiscal_year,freedish_bucket,snapshot_id)
           VALUES (?,?,?,?,?,?,?)`
        ).run(ch.id, 'freedish', s.lcn, 'DD Free Dish', fy, null, snapId);   // the lineup does not label MPEG-2 vs MPEG-4; left null rather than guessed
      }
      db.prepare('COMMIT').run();
    } catch (e) { db.prepare('ROLLBACK').run(); throw e; }

    const ageDays = asOn ? Math.round((Date.parse(today) - Date.parse(asOn)) / 86400000) : null;
    closeSnapshot(snapId, {
      status: 'ok', sha256: sha, bytes: res.body.length, as_on: asOn, row_count: matched,
      note: `${seenLcn.size} slots read, ${matched} resolved to a channel, ${vacant} vacant. Lineup is ${ageDays} days old.`,
      artefact: doc.url,
    });

    Object.assign(result, { slots: seenLcn.size, matched, vacant, as_on: asOn, fiscal_year: fy, stale_days: ageDays });
    log(`  Free Dish: ${seenLcn.size} slots, ${matched} resolved, as on ${asOn} (${ageDays} days old)`);
  } catch (e) {
    closeSnapshot(snapId, { status: 'failed', note: e.message });
    throw e;
  }

  // Auction notices are checked for a text layer but not parsed in Stage 1:
  // slot pricing and bucket tiers feed the carriage weighting in Stage 2.
  for (const a of auctions.slice(0, 4)) {
    try {
      const res = await net.get(a.url, { timeout: 120000, retries: 1 });
      const p = pdftext.extract(res.body);
      if (p.needsOcr) result.needs_ocr.push(a.url);
    } catch { /* an auction notice that will not download is not a Stage 1 failure */ }
  }
  if (result.needs_ocr.length) log(`  ${result.needs_ocr.length} auction document(s) have no text layer and need OCR`);

  return result;
}

module.exports = { run, discover, parseSlots, PAGE };
