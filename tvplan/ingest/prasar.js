'use strict';
// Doordarshan ingest.
//
// Doordarshan is structurally absent from the private satellite register, so it
// needs its own path. Prasar Bharati publishes the list as HTML only, and not as
// a real table: the "table" is four prose cells, one per group, each holding a
// run of channel names separated by nothing but whitespace. So the parser works
// off the "DD <Name>" token pattern and the group heading above each cell,
// rather than off columns that do not exist.
//
// The page states its own "Updated On" date, which at 30 August 2026 reads
// 22-05-2026. That is recorded as the snapshot's as-on date so every DD figure
// downstream carries its real age.

const crypto = require('node:crypto');
const net = require('../lib/net');
const { rowsFrom, cellText } = require('../lib/htmltable');
const { db, nowIso, openSnapshot, closeSnapshot } = require('../db');
const { upsertBroadcaster, upsertChannel } = require('./broadcastseva');

const PAGE = 'https://prasarbharati.gov.in/dd-channels/';

const GROUPS = [
  [/all\s*india\s*channels/i, 'All India'],
  [/regional\s*channels#/i, 'Regional (non 24x7)'],
  [/regional\s*channels/i, 'Regional (24x7)'],
  [/international\s*channel/i, 'International'],
];

// "DD National* DD News* DD Sports*" -> ['DD National','DD News','DD Sports'].
// The asterisk marks an HD feed, which is carried as a variant rather than
// dropped, because SD and HD are separate feeds for carriage purposes.
function splitDdNames(text) {
  const out = [];
  // The negative lookahead is load-bearing: without it "DD Malayalam DD Tamil"
  // greedily reads as one three-word channel name and the run collapses from
  // 35 channels to 25.
  const re = /DD\s+([A-Z][A-Za-z&.]*(?:\s+(?!DD\b)[A-Z][A-Za-z&.]*){0,2})(\*?)/g;
  let m;
  while ((m = re.exec(text)) !== null) {
    const name = ('DD ' + m[1]).replace(/\s+/g, ' ').trim();
    out.push({ name, hd: m[2] === '*' });
  }
  return out;
}

// Footnote lines, and the aliases they contain.
const FOOTNOTE = /also\s+available\s+in\s+HD|has\s+been\s+changed\s+to|Up-?linking\s+of\s+these/i;

const ALIASES = new Map([
  ['dd odiya', 'DD Oriya'],       // spelling variant used only in the footnote
  ['dd podhigai', 'DD Tamil'],    // renamed w.e.f. 19.01.2024
]);

function resolveAlias(name) {
  return ALIASES.get(name.toLowerCase()) || name;
}

function asOnFrom(text) {
  const m = /updated\s*on\s*:?\s*(\d{1,2})[-./](\d{1,2})[-./](\d{4})/i.exec(text);
  return m ? `${m[3]}-${String(m[2]).padStart(2, '0')}-${String(m[1]).padStart(2, '0')}` : null;
}

async function run(opts = {}) {
  const log = opts.log || (() => {});
  const snapId = openSnapshot('prasar_dd', 'Doordarshan satellite channel list');
  const today = nowIso().slice(0, 10);
  try {
    log('Fetching the Doordarshan channel list…');
    const res = await net.get(PAGE, { timeout: 60000 });
    const html = res.body.toString('utf8');
    const sha = crypto.createHash('sha256').update(res.body).digest('hex');

    // The first table on the page is the satellite channel listing.
    const tables = html.match(/<table[\s\S]*?<\/table>/gi) || [];
    let rows = [];
    for (const t of tables) {
      const r = rowsFrom(t);
      if (r.some((row) => row.some((c) => /satellite\s*channels/i.test(c)))) { rows = r; break; }
    }
    if (!rows.length) throw new Error('Doordarshan channel table not found. The page layout may have changed.');

    const flat = rows.map((r) => r.join(' ')).join('\n');
    const asOn = asOnFrom(flat) || asOnFrom(cellText(html));
    const stated = /satellite\s*channels\s*:?\s*(\d+)/i.exec(flat);
    const statedCount = stated ? Number(stated[1]) : null;

    const bcId = upsertBroadcaster('Prasar Bharati (Doordarshan)', null, today, snapId, null);
    const seen = new Set();
    const footnotes = [];
    const hdListed = new Set();
    let group = null, count = 0, hd = 0, aliases = 0;

    db.prepare('BEGIN').run();
    try {
      for (const row of rows) {
        const joined = row.join(' ');
        const g = GROUPS.find(([re]) => re.test(joined));
        if (g) group = g[1];

        // The page's footnote names channels too — an HD availability list, a
        // spelling variant ("DD Odiya" for DD Oriya) and a former name
        // ("DD Podhigai" renamed to DD Tamil w.e.f. 19.01.2024). Reading it as
        // a channel list inflates the universe from 35 to 37. Those names are
        // aliases, so they are registered as alternative names against the
        // channel they refer to and never create a channel of their own.
        if (FOOTNOTE.test(joined)) { footnotes.push(joined); continue; }

        for (const ch of splitDdNames(joined)) {
          if (seen.has(ch.name.toLowerCase())) continue;
          seen.add(ch.name.toLowerCase());
          const id = upsertChannel({
            name: ch.name, broadcaster_id: bcId,
            mib_category: /news/i.test(ch.name) ? 'News and Current Affairs' : 'Non-News',
            permission_type: 'Public service broadcaster',
            satellite: null, satellite_type: 'Indian', lang_raw: null,
            status: 'permitted', source_key: 'prasar_dd',
          }, today, snapId, null);
          db.prepare(`UPDATE channels SET pay_fta='fta', last_seen=? WHERE id=?`).run(today, id);
          db.prepare('INSERT OR IGNORE INTO channel_names (channel_id,source_key,name_raw,snapshot_id) VALUES (?,?,?,?)')
            .run(id, 'prasar_dd', ch.name + (ch.hd ? ' (also in HD)' : ''), snapId);
          count++;
          if (ch.hd) hd++;
          if (group) db.prepare(
            `INSERT OR IGNORE INTO carriage (channel_id,platform,lcn,pack,fiscal_year,freedish_bucket,snapshot_id)
             VALUES (?,?,?,?,?,?,?)`
          ).run(id, 'doordarshan', null, group, fiscalYear(today), null, snapId);
        }
      }

      // Second pass over the footnotes, now that every real channel exists.
      for (const note of footnotes) {
        for (const ch of splitDdNames(note)) {
          const target = resolveAlias(ch.name);
          const row = db.prepare('SELECT id FROM channels WHERE norm_name=? AND broadcaster_id=?')
            .get(require('../domain/resolve').normName(target), bcId);
          if (!row) continue;
          if (target.toLowerCase() !== ch.name.toLowerCase()) {
            db.prepare('INSERT OR IGNORE INTO channel_names (channel_id,source_key,name_raw,snapshot_id) VALUES (?,?,?,?)')
              .run(row.id, 'prasar_dd', ch.name, snapId);
            aliases++;
          }
          if (/also\s+available\s+in\s+HD/i.test(note)) hdListed.add(target);
        }
      }
      db.prepare('COMMIT').run();
    } catch (e) { db.prepare('ROLLBACK').run(); throw e; }

    const note = statedCount && statedCount !== count
      ? `${count} parsed against ${statedCount} stated on the page — recorded for reconciliation, not smoothed`
      : `${count} Doordarshan channels, ${hdListed.size || hd} also available in HD, ${aliases} alternative names`;

    if (statedCount != null) {
      db.prepare("INSERT INTO settings (key,value) VALUES ('prasar_dd_stated_count',?) ON CONFLICT(key) DO UPDATE SET value=excluded.value")
        .run(String(statedCount));
    }
    closeSnapshot(snapId, { status: 'ok', sha256: sha, bytes: res.body.length, as_on: asOn, row_count: count, note });
    log(`  Doordarshan: ${count} channels (page states ${statedCount ?? 'no count'}), ${aliases} aliases, as on ${asOn || 'unstated'}`);
    return { source: 'prasar_dd', count, stated: statedCount, hd: hdListed.size || hd, aliases, as_on: asOn };
  } catch (e) {
    closeSnapshot(snapId, { status: 'failed', note: e.message });
    throw e;
  }
}

function fiscalYear(iso) {
  const d = new Date(iso);
  const y = d.getUTCMonth() >= 3 ? d.getUTCFullYear() + 1 : d.getUTCFullYear();
  return 'FY' + String(y).slice(2);
}

module.exports = { run, PAGE, splitDdNames, fiscalYear, resolveAlias, FOOTNOTE };
