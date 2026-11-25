'use strict';
// D-1 observed schedule capture.
//
// This runs from day one of Stage 1 even though nothing consumes it until
// Stage 2, because it costs almost nothing and every day not collected is a day
// the Fixed Point Chart window is short. Seven days of capture is a complete
// week; thirteen weeks is a quarter, and the FPC then falls out of the same
// pipeline for free with a per-slot stability score.
//
// Two rules are enforced in code rather than left to convention.
//
// TITLES AND TIMES ONLY. Programme titles and broadcast times are bare facts
// with weak copyright protection. Synopses, episode descriptions, cast lists and
// artwork are original expression and are protected, so the fields carrying them
// are dropped at parse time and never written. Descriptors come from
// broadcaster-supplied or licensed metadata on a separate path.
//
// A GAP IS RECORDED, NOT INFERRED. Every day writes a capture_log row per
// platform whether it succeeded or not, so a missing day is visible as a failure
// with a reason rather than as an absence of rows that reads like a quiet night.
//
// On legality: these are undocumented platform application endpoints and the
// architecture's position is explicit — use them for prototyping and gap
// analysis, and negotiate direct broadcaster supply before this is on the
// critical path of a shipped product.

const net = require('../lib/net');
const { db, nowIso, openSnapshot, closeSnapshot } = require('../db');
const R = require('../domain/resolve');

const PLATFORMS = {
  jiotv: {
    channels: 'https://jiotvapi.cdn.jio.com/apis/v3.0/getMobileChannelList/get/?langId=6&os=android&devicetype=phone&usertype=JIO&version=343',
    epg: (id, offset) => `https://jiotvapi.cdn.jio.com/apis/v1.3/getepg/get?offset=${offset}&channel_id=${id}`,
  },
  // Verified 30 August 2026: unreachable from a non-India vantage, exactly as
  // the architecture predicts for Tata Play. Retest from Indian egress.
  airtel: {
    channels: 'https://ottapi.airtel.tv/gauss/epg/v1/channels?lang=eng',
    epg: null,
  },
};

function yesterday(fromIso) {
  const d = fromIso ? new Date(fromIso) : new Date();
  d.setUTCDate(d.getUTCDate() - 1);
  return d.toISOString().slice(0, 10);
}

// Run n tasks with a bounded concurrency. 1,190 sequential requests is an hour;
// the same work pooled is a couple of minutes, and an unbounded fan-out at that
// size is indistinguishable from an attack.
async function pooled(items, limit, fn) {
  const out = new Array(items.length);
  let cursor = 0;
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    for (;;) {
      const i = cursor++;
      if (i >= items.length) return;
      try { out[i] = await fn(items[i], i); } catch (e) { out[i] = { error: e.message }; }
    }
  });
  await Promise.all(workers);
  return out;
}

async function jioChannels() {
  const res = await net.get(PLATFORMS.jiotv.channels, { timeout: 60000 });
  const json = JSON.parse(res.body.toString('utf8'));
  const list = json.result || [];
  return list.map((c) => ({
    ref: String(c.channel_id),
    name: c.channel_name,
    hd: !!c.isHD,
    lcn: c.stbChannelNumber || null,
  }));
}

// The payload carries description, episode_desc, director and starCast. They are
// deliberately not read: see the header note.
function jioAirings(json, airDate) {
  const out = [];
  for (const p of json.epg || []) {
    if (!p.showname) continue;
    const startMs = Number(p.serverEpoch);
    if (!Number.isFinite(startMs)) continue;
    const start = Math.floor(startMs / 1000);
    const dur = Number(p.duration);
    out.push({
      title_raw: String(p.showname).trim(),
      start_ts: start,
      end_ts: Number.isFinite(dur) && dur > 0 ? start + dur * 60 : null,
    });
  }
  return out;
}

async function runJio(opts = {}) {
  const log = opts.log || (() => {});
  const airDate = opts.air_date || yesterday();
  const capturedAt = nowIso();
  const snapId = openSnapshot('jiotv', `D-1 schedule capture for ${airDate}`);
  const started = Date.now();

  try {
    log('  fetching the JioTV channel list…');
    const channels = await jioChannels();
    const limit = opts.max_channels || channels.length;
    const subset = channels.slice(0, limit);
    log(`  ${channels.length} channels available, capturing ${subset.length}`);

    const insAiring = db.prepare(
      `INSERT OR IGNORE INTO airings (channel_id,channel_ref,platform,air_date,start_ts,end_ts,title_raw,title_norm,captured_at,snapshot_id)
       VALUES (?,?,?,?,?,?,?,?,?,?)`
    );
    const findChannel = db.prepare(
      "SELECT id FROM channels WHERE norm_name=? AND status='permitted' ORDER BY (broadcaster_id IS NOT NULL) DESC LIMIT 1"
    );

    let airings = 0, ok = 0, failed = 0, resolved = 0;
    const results = await pooled(subset, opts.concurrency || 8, async (ch) => {
      const res = await net.get(PLATFORMS.jiotv.epg(ch.ref, -1), { timeout: 45000, retries: 2 });
      const json = JSON.parse(res.body.toString('utf8'));
      return { ch, rows: jioAirings(json, airDate) };
    });

    db.prepare('BEGIN').run();
    try {
      for (const r of results) {
        if (!r || r.error) { failed++; continue; }
        ok++;
        // Resolve against the commons universe. An unresolved channel still has
        // its airings stored against the platform's own reference, so nothing is
        // lost while entity resolution improves.
        const hit = findChannel.get(R.normName(r.ch.name));
        if (hit) resolved++;
        for (const a of r.rows) {
          // Only rows that actually fall on the D-1 date are kept: the endpoint
          // returns a window that spills into the neighbouring days.
          const d = new Date(a.start_ts * 1000);
          const local = new Date(d.getTime() + 5.5 * 3600 * 1000).toISOString().slice(0, 10);
          if (local !== airDate) continue;
          insAiring.run(hit ? hit.id : null, r.ch.ref, 'jiotv', airDate, a.start_ts, a.end_ts,
            a.title_raw, R.normTitle(a.title_raw), capturedAt, snapId);
          airings++;
        }
      }
      db.prepare('COMMIT').run();
    } catch (e) { db.prepare('ROLLBACK').run(); throw e; }

    const status = failed === 0 ? 'ok' : (ok > 0 ? 'partial' : 'failed');
    logCapture(airDate, 'jiotv', status, ok, airings,
      `${ok} channels read, ${failed} failed, ${resolved} resolved to the commons universe`);
    closeSnapshot(snapId, {
      status: status === 'failed' ? 'failed' : 'ok', as_on: airDate, row_count: airings,
      note: `${airings} airings across ${ok} channels (${failed} failed, ${resolved} resolved)`,
    });
    log(`  JioTV: ${airings} airings for ${airDate} across ${ok} channels (${failed} failed, ${resolved} resolved) in ${((Date.now() - started) / 1000).toFixed(0)}s`);
    return { platform: 'jiotv', air_date: airDate, channels: subset.length, ok, failed, airings, resolved, status };
  } catch (e) {
    logCapture(airDate, 'jiotv', 'failed', 0, 0, e.message);
    closeSnapshot(snapId, { status: 'failed', as_on: airDate, note: e.message });
    throw e;
  }
}

async function runAirtel(opts = {}) {
  const log = opts.log || (() => {});
  const airDate = opts.air_date || yesterday();
  try {
    await net.get(PLATFORMS.airtel.channels, { timeout: 20000, retries: 1 });
    logCapture(airDate, 'airtel', 'skipped', 0, 0, 'reachable, but the programme endpoint is not yet implemented');
    log('  Airtel: channel endpoint reachable; programme capture not yet implemented');
    return { platform: 'airtel', air_date: airDate, status: 'skipped' };
  } catch (e) {
    logCapture(airDate, 'airtel', 'failed', 0, 0, 'unreachable from this vantage: ' + e.message);
    log('  Airtel: unreachable from this vantage — recorded as a gap, retest from Indian egress');
    return { platform: 'airtel', air_date: airDate, status: 'failed', note: e.message };
  }
}

function logCapture(airDate, platform, status, channels, airings, note) {
  db.prepare(
    `INSERT INTO capture_log (air_date,platform,status,channels,airings,note,ran_at) VALUES (?,?,?,?,?,?,?)
     ON CONFLICT(air_date,platform) DO UPDATE SET status=excluded.status, channels=excluded.channels,
       airings=excluded.airings, note=excluded.note, ran_at=excluded.ran_at`
  ).run(airDate, platform, status, channels, airings, note || null, nowIso());
}

// How much of a rolling window has actually been captured. A single weekday
// tells you nothing about Saturday's grid, so seven days is the minimum useful
// unit and this is what the interface reports against.
function coverage(days = 91) {
  const rows = db.prepare(
    `SELECT air_date, SUM(airings) airings, SUM(channels) channels,
            GROUP_CONCAT(platform || ':' || status) statuses
     FROM capture_log GROUP BY air_date ORDER BY air_date DESC LIMIT ?`
  ).all(days);
  const captured = rows.filter((r) => r.airings > 0).length;
  return {
    days_requested: days,
    days_with_data: captured,
    week_complete: captured >= 7,
    quarter_complete: captured >= 91,
    fpc_ready: captured >= 91,       // thirteen weeks, matching BARC's own window
    days: rows,
  };
}

async function run(opts = {}) {
  const log = opts.log || (() => {});
  const airDate = opts.air_date || yesterday();
  log(`Capturing D-1 schedules for ${airDate}…`);
  const out = [];
  try { out.push(await runJio({ ...opts, air_date: airDate })); }
  catch (e) { out.push({ platform: 'jiotv', status: 'failed', note: e.message }); }
  out.push(await runAirtel({ ...opts, air_date: airDate }));
  return { air_date: airDate, platforms: out, coverage: coverage() };
}

module.exports = { run, runJio, runAirtel, coverage, yesterday, pooled, PLATFORMS };
