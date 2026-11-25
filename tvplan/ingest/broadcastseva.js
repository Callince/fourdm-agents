'use strict';
// Broadcast Seva register ingest.
//
// One 312 MB HTML document, no API, no server-side download link. The export
// buttons exist in the DOM with a d-none class, so a headless browser could
// trigger them, but streaming the page is cheaper and has no browser dependency.
//
// Two facts about the page that the parser depends on: stale example rows are
// HTML-commented out inside <tbody>, and the text is double-encoded UTF-8. Both
// are handled in lib/htmltable.js.
//
// A verified correction to carry forward: the satellite table's header comments
// out four columns (address, date of permission, validity, annual fee), and as
// at 30 August 2026 the live rows do NOT carry them either — every row has
// exactly the ten visible columns. Nothing should be built on those four fields
// until MIB confirms whether they are ever populated.

const crypto = require('node:crypto');
const net = require('../lib/net');
const { TableSink } = require('../lib/htmltable');
const { db, nowIso, openSnapshot, closeSnapshot } = require('../db');
const R = require('../domain/resolve');
const L = require('../domain/language');
const T = require('../domain/taxonomy');

const URL_REGISTER = 'https://new.broadcastseva.gov.in/digigov-portal-web-app/webHP?requestType=ApplicationRH&actionVal=userInformationSystemCRS&screenId=2&serviceValue=1&serviceName=fetchTVI';

const TABLES = ['satellite', 'satcancelled', 'msoreg', 'dsng'];

async function fetchRegister(onProgress) {
  const sink = new TableSink(TABLES);
  const hash = crypto.createHash('sha256');
  let bytes = 0;
  let carry = '';   // a multi-byte character can straddle a chunk boundary
  await net.stream(URL_REGISTER, (chunk, total) => {
    hash.update(chunk);
    bytes = total;
    const s = carry + chunk.toString('utf8');
    // Hold back a few bytes in case the last character is incomplete.
    const cut = Math.max(0, s.length - 4);
    sink.write(s.slice(0, cut));
    carry = s.slice(cut);
    if (onProgress && total % (32 * 1024 * 1024) < chunk.length) onProgress(Math.round(total / 1048576) + ' MB');
  }, { timeout: 300000 });
  sink.write(carry);
  return { sink, bytes, sha256: hash.digest('hex') };
}

function ingest(opts = {}) {
  return run(opts);
}

async function run(opts = {}) {
  const log = opts.log || (() => {});
  const snapId = openSnapshot('broadcast_seva', 'streaming ingest of the permitted, cancelled, MSO and DSNG registers');
  const today = nowIso().slice(0, 10);

  let fetched;
  try {
    log('Streaming the register (about 312 MB)…');
    fetched = await fetchRegister((mb) => log('  ' + mb + ' read'));
  } catch (e) {
    closeSnapshot(snapId, { status: 'failed', note: 'fetch failed: ' + e.message });
    throw e;
  }

  const { sink, bytes, sha256 } = fetched;
  const got = (id) => sink.results.get(id) || [];
  const counts = { permitted: 0, cancelled: 0, msos: 0, dsng: 0, new_channels: 0, new_broadcasters: 0, aged_out: 0 };

  const satellite = got('satellite');
  const cancelled = got('satcancelled');
  const msoreg = got('msoreg');
  const dsng = got('dsng');

  if (!satellite.length) {
    closeSnapshot(snapId, { status: 'failed', bytes, sha256, note: 'the satellite table was not found in the response' });
    throw new Error('Broadcast Seva returned a page without the satellite register. The page layout may have changed.');
  }

  // --- Permitted channels -------------------------------------------------
  // Columns: S.No | Company | Category | Channel Name | CIN | Director |
  //          Permission Type | SAT | Language | Satellite Type
  const header = satellite[0];
  const idx = mapColumns(header, {
    company: /company/i, category: /category/i, channel: /channel\s*name/i, cin: /^cin$/i,
    director: /director/i, permission: /permission\s*type/i, sat: /^sat$/i,
    language: /language/i, sat_type: /satellite\s*type/i,
  });

  const seenChannelIds = new Set();
  const tx = db.prepare('BEGIN'); tx.run();
  try {
    for (const row of satellite.slice(1)) {
      if (!row[idx.channel]) continue;
      const bcId = upsertBroadcaster(row[idx.company], row[idx.cin], today, snapId, counts);
      const chId = upsertChannel({
        name: row[idx.channel],
        broadcaster_id: bcId,
        mib_category: T.normaliseMib(row[idx.category]),
        permission_type: row[idx.permission] || null,
        satellite: row[idx.sat] || null,
        satellite_type: row[idx.sat_type] || null,
        lang_raw: row[idx.language] || null,
        status: 'permitted', source_key: 'broadcast_seva',
      }, today, snapId, counts);
      seenChannelIds.add(chId);
      counts.permitted++;
    }

    // --- Cancelled channels ----------------------------------------------
    // Without this register you cannot age out dead channels and the universe
    // silently inflates.
    if (cancelled.length > 1) {
      const cIdx = mapColumns(cancelled[0], {
        channel: /channel\s*name/i, company: /company/i, category: /category/i,
        date: /date\s*of\s*cancellation/i, reason: /reason/i,
      });
      const mark = db.prepare(
        `UPDATE channels SET status='cancelled', cancelled_on=?, cancel_reason=?, last_seen=? WHERE id=?`
      );
      for (const row of cancelled.slice(1)) {
        if (!row[cIdx.channel]) continue;
        counts.cancelled++;
        const bcId = findBroadcaster(row[cIdx.company]);
        const ch = findChannel(row[cIdx.channel], bcId);
        if (ch) {
          mark.run(R.parseDate(row[cIdx.date]), row[cIdx.reason] || null, today, ch.id);
          counts.aged_out++;
        } else {
          // A cancelled channel that never appeared in a permitted snapshot is
          // still recorded, so the universe knows it existed.
          const nid = upsertChannel({
            name: row[cIdx.channel],
            broadcaster_id: bcId,
            mib_category: T.normaliseMib(row[cIdx.category]),
            permission_type: null, satellite: null, satellite_type: null, lang_raw: null,
            status: 'cancelled', source_key: 'broadcast_seva',
          }, today, snapId, counts);
          mark.run(R.parseDate(row[cIdx.date]), row[cIdx.reason] || null, today, nid);
        }
      }
    }

    // --- MSOs --------------------------------------------------------------
    if (msoreg.length > 1) {
      const mIdx = mapColumns(msoreg[0], {
        name: /name\s*of\s*mso/i, state: /^state$/i, entity: /type\s*of\s*entity/i,
        reg: /registration\s*no/i, issued: /date\s*of\s*issue/i, valid: /valid\s*upto/i,
      });
      const geo = require('../domain/geography');
      const ins = db.prepare(
        `INSERT INTO msos (name,norm_name,state,state_code,entity_type,registration_no,issued_on,valid_upto,snapshot_id)
         VALUES (?,?,?,?,?,?,?,?,?)
         ON CONFLICT(norm_name,registration_no) DO UPDATE SET state=excluded.state, state_code=excluded.state_code,
           entity_type=excluded.entity_type, valid_upto=excluded.valid_upto, snapshot_id=excluded.snapshot_id`
      );
      for (const row of msoreg.slice(1)) {
        if (!row[mIdx.name]) continue;
        const st = geo.get(row[mIdx.state]);
        ins.run(row[mIdx.name], R.normName(row[mIdx.name]), row[mIdx.state] || null, st ? st.code : null,
          row[mIdx.entity] || null, row[mIdx.reg] || null, R.parseDate(row[mIdx.issued]), R.parseDate(row[mIdx.valid]), snapId);
        counts.msos++;
      }
    }

    counts.dsng = Math.max(0, dsng.length - 1);

    // --- Register churn -------------------------------------------------
    // A channel that was permitted in an earlier snapshot and is absent from
    // this one has either changed owner or lapsed. Found 13 September 2026: the
    // register moved every Times Network channel from Bennett Coleman to Times
    // Horizon Private Limited (new CIN), and the channel key includes the
    // broadcaster, so each one arrived as a new channel while the old row stayed
    // "permitted" — every Times channel was counted twice. Channels are only
    // retired here if the REGISTER named them; Doordarshan services come from
    // Prasar Bharati and are never in it.
    const churn = retireAbsent(today);
    counts.transferred = churn.transferred;
    counts.lapsed = churn.lapsed;

    db.prepare('COMMIT').run();
  } catch (e) {
    db.prepare('ROLLBACK').run();
    closeSnapshot(snapId, { status: 'failed', bytes, sha256, note: 'ingest failed: ' + e.message });
    throw e;
  }

  closeSnapshot(snapId, {
    status: 'ok', bytes, sha256, as_on: today, row_count: counts.permitted,
    note: `${counts.permitted} permitted, ${counts.cancelled} cancelled, ${counts.msos} MSOs, ${counts.dsng} DSNG` +
      (counts.transferred ? `, ${counts.transferred} ownership transfers` : '') + (counts.lapsed ? `, ${counts.lapsed} lapsed` : ''),
  });

  return { snapshot_id: snapId, bytes, sha256, ...counts };
}

// --- helpers ---------------------------------------------------------------

// Retire permitted channels the register no longer lists. Returns counts.
function retireAbsent(today) {
  const stale = db.prepare(
    `SELECT c.id, c.norm_name, c.broadcaster_id FROM channels c
      WHERE c.status='permitted' AND c.last_seen < ?
        AND EXISTS (SELECT 1 FROM channel_names n WHERE n.channel_id=c.id AND n.source_key='broadcast_seva')
        AND NOT EXISTS (SELECT 1 FROM channel_names n WHERE n.channel_id=c.id AND n.source_key='prasar_dd')`
  ).all(today);
  const successor = db.prepare(
    `SELECT id FROM channels WHERE norm_name=? AND status='permitted' AND last_seen=? AND id<>? AND broadcaster_id IS NOT ?
      ORDER BY id DESC LIMIT 1`
  );
  const mark = db.prepare('UPDATE channels SET status=?, transferred_to=?, status_note=? WHERE id=?');
  // Carriage and bouquet membership describe the channel, not its owner, so
  // they follow it to the new row rather than staying with the old owner.
  const moveCarriage = db.prepare('UPDATE OR IGNORE carriage SET channel_id=? WHERE channel_id=?');
  const moveBouquet = db.prepare('UPDATE OR IGNORE bouquet_channels SET channel_id=? WHERE channel_id=?');
  const movePc = db.prepare('UPDATE platform_channels SET channel_id=? WHERE channel_id=?');
  const moveAir = db.prepare('UPDATE airings SET channel_id=? WHERE channel_id=?');
  const moveProg = db.prepare('UPDATE programmes SET channel_id=? WHERE channel_id=?');
  let transferred = 0, lapsed = 0;
  for (const c of stale) {
    const next = successor.get(c.norm_name, today, c.id, c.broadcaster_id);
    if (next) {
      const owner = (id) => (db.prepare('SELECT b.legal_name FROM channels c JOIN broadcasters b ON b.id=c.broadcaster_id WHERE c.id=?').get(id) || {}).legal_name;
      mark.run('transferred', next.id, `permission moved from ${owner(c.id) || 'unknown'} to ${owner(next.id) || 'unknown'}, seen ${today}`, c.id);
      moveCarriage.run(next.id, c.id); moveBouquet.run(next.id, c.id);
      movePc.run(next.id, c.id); moveAir.run(next.id, c.id); moveProg.run(next.id, c.id);
      transferred++;
    } else {
      mark.run('lapsed', null, `absent from the permitted register on ${today} with no cancellation record`, c.id);
      lapsed++;
    }
  }
  return { transferred, lapsed };
}


// Match columns by header text rather than position, so a column inserted
// upstream shifts nothing.
function mapColumns(header, spec) {
  const out = {};
  for (const [key, re] of Object.entries(spec)) {
    out[key] = header.findIndex((h) => re.test(String(h || '')));
  }
  return out;
}

const selBroadcasterCin = db.prepare('SELECT id FROM broadcasters WHERE cin=?');
const selBroadcasterName = db.prepare('SELECT id FROM broadcasters WHERE norm_name=?');
const insBroadcaster = db.prepare(
  'INSERT INTO broadcasters (cin,legal_name,norm_name,first_seen,last_seen,snapshot_id) VALUES (?,?,?,?,?,?)'
);
const touchBroadcaster = db.prepare('UPDATE broadcasters SET last_seen=?, legal_name=? WHERE id=?');

function upsertBroadcaster(name, cin, today, snapId, counts) {
  if (!name) return null;
  const norm = R.normCompany(name);
  const cleanCin = R.validCin(cin) ? String(cin).trim().toUpperCase() : null;
  let row = cleanCin ? selBroadcasterCin.get(cleanCin) : null;
  if (!row) row = selBroadcasterName.get(norm);
  if (row) { touchBroadcaster.run(today, name, row.id); return row.id; }
  const r = insBroadcaster.run(cleanCin, name, norm, today, today, snapId);
  if (counts) counts.new_broadcasters++;
  return Number(r.lastInsertRowid);
}

function findBroadcaster(name) {
  if (!name) return null;
  const r = selBroadcasterName.get(R.normCompany(name));
  return r ? r.id : null;
}

const selChannel = db.prepare('SELECT id, status FROM channels WHERE norm_name=? AND broadcaster_id IS ?');
// Permission status is an assertion about a channel's licence and only the MIB
// register (and Prasar Bharati, for its own services) can make it. A channel
// that appears in a TRAI list but cannot be matched to a register row is
// recorded as 'unverified', not quietly promoted to 'permitted' — otherwise a
// name-matching failure inflates the permitted universe, which is the single
// number this whole stage exists to get right.
const insChannel = db.prepare(
  `INSERT INTO channels (canonical_name,norm_name,broadcaster_id,mib_category,permission_type,satellite,satellite_type,lang_raw,status,first_seen,last_seen)
   VALUES (?,?,?,?,?,?,?,?,?,?,?)`
);
const updChannel = db.prepare(
  `UPDATE channels SET mib_category=COALESCE(?,mib_category), permission_type=COALESCE(?,permission_type),
     satellite=COALESCE(?,satellite), satellite_type=COALESCE(?,satellite_type), lang_raw=COALESCE(?,lang_raw),
     last_seen=? WHERE id=?`
);
const promoteChannel = db.prepare(
  `UPDATE channels SET status='permitted', cancelled_on=NULL, cancel_reason=NULL WHERE id=?`
);
const insName = db.prepare(
  'INSERT OR IGNORE INTO channel_names (channel_id,source_key,name_raw,snapshot_id) VALUES (?,?,?,?)'
);
const delLangs = db.prepare('DELETE FROM channel_languages WHERE channel_id=?');
const insLang = db.prepare(
  'INSERT OR REPLACE INTO channel_languages (channel_id,iso639_3,iso639_1,name,is_catchall,catchall_kind,raw) VALUES (?,?,?,?,?,?,?)'
);

const selChannelAnyBroadcaster = db.prepare(
  `SELECT id, status FROM channels WHERE norm_name=?
    ORDER BY (status='permitted') DESC, (broadcaster_id IS NOT NULL) DESC, id ASC LIMIT 1`
);

function findChannel(name, bcId) {
  return selChannel.get(R.normName(name), bcId ?? null) || null;
}

// TRAI writes "AETN 18 Media Pvt Limited" where the register writes
// "M/s AETN 18 Media Private Limited", so the broadcaster keys differ and a
// strict (name, broadcaster) match invents a duplicate channel for a channel the
// register already permits. Falling back to a name-only match against an already
// permitted channel folds those together; only a genuinely unknown name creates
// a new, explicitly unverified row.
function resolveOrCreate(c, today, snapId, counts) {
  const strict = selChannel.get(R.normName(c.name), c.broadcaster_id ?? null);
  if (strict) return upsertChannel(c, today, snapId, counts);
  const loose = selChannelAnyBroadcaster.get(R.normName(c.name));
  if (loose && loose.status === 'permitted') {
    return upsertChannel({ ...c, broadcaster_id: null, _forceId: loose.id }, today, snapId, counts);
  }
  return upsertChannel(c, today, snapId, counts);
}

function upsertChannel(c, today, snapId, counts) {
  // Validate BEFORE touching the database: an unattributed name used to fail as
  // an opaque SQLite bind error several statements later.
  if (!c.source_key) throw new Error('upsertChannel requires a source_key: an unattributed name has no provenance');
  const norm = R.normName(c.name);
  const existing = c._forceId ? { id: c._forceId } : selChannel.get(norm, c.broadcaster_id ?? null);
  let id;
  if (existing) {
    updChannel.run(c.mib_category, c.permission_type, c.satellite, c.satellite_type, c.lang_raw, today, existing.id);
    if (c.status === 'permitted') promoteChannel.run(existing.id);
    id = existing.id;
  } else {
    const r = insChannel.run(c.name, norm, c.broadcaster_id ?? null, c.mib_category, c.permission_type,
      c.satellite, c.satellite_type, c.lang_raw, c.status || 'unverified', today, today);
    id = Number(r.lastInsertRowid);
    if (counts) counts.new_channels++;
  }
  // The source key comes from the CALLER. Hardcoding it here stamped every TRAI
  // and Doordarshan channel name as having come from the Broadcast Seva
  // register, which is a provenance lie and made "channels the register names"
  // uncountable.
  insName.run(id, c.source_key, c.name, snapId);
  if (c.lang_raw) {
    const parsed = L.parse(c.lang_raw);
    delLangs.run(id);
    for (const l of parsed.langs) insLang.run(id, l.iso639_3, l.iso639_1, l.name, 0, '', c.lang_raw);
    for (const ca of parsed.catchalls) insLang.run(id, '', null, ca.text, 1, ca.kind, c.lang_raw);
  }
  return id;
}

module.exports = { retireAbsent, run, ingest, URL_REGISTER, TABLES, upsertBroadcaster, upsertChannel, resolveOrCreate, findChannel, mapColumns };
