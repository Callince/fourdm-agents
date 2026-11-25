'use strict';
// The programme chart: a fifteen-day window of every channel's schedule.
//
// Verified 13 September 2026: JioTV's EPG endpoint answers offsets -7 to +7, so
// a channel's schedule is available a full week back and a full week forward.
// The architecture document assumed "1 to 2 days forward" and planned to build a
// week out of seven daily D-1 captures; that is no longer necessary. One capture
// gives a complete week of observed schedule plus a week of announced schedule.
//
// Two kinds of row, never mixed:
//   observed  — the programme has already started. Observed schedule is fact.
//   announced — the programme is in the future. It is the platform's stated plan,
//               and plans change, so announced rows are replaced on every capture
//               and never feed the Fixed Point Chart.
//
// What is kept and what is dropped. Titles, times, genre, category, episode number
// and language are facts. Synopses, episode descriptions, cast lists, directors
// and artwork are original expression; those fields are present in the payload
// and deliberately never read. Descriptors come from separate, citable research.
//
// On legality: undocumented platform endpoints are for prototyping and gap
// analysis. Negotiate direct broadcaster supply before this is on the critical
// path of a shipped product.

const net = require('../lib/net');
const { db, nowIso, openSnapshot, closeSnapshot } = require('../db');
const R = require('../domain/resolve');
const catalogue = require('../programmes/catalogue');

const CHANNELS_URL = 'https://jiotvapi.cdn.jio.com/apis/v3.0/getMobileChannelList/get/?langId=6&os=android&devicetype=phone&usertype=JIO&version=343';
const DICT_URL = 'https://jiotvapi.cdn.jio.com/apis/v1.3/dictionary/dictionary?langCode=en';
const EPG_URL = (ref, offset) => `https://jiotvapi.cdn.jio.com/apis/v1.3/getepg/get?offset=${offset}&channel_id=${ref}`;

// Captured 13 September 2026 from the dictionary endpoint. Used only when the live
// dictionary cannot be fetched, so a dictionary outage does not blank every genre.
const FALLBACK_CATEGORIES = { 5: 'Entertainment', 6: 'Movies', 7: 'Kids', 8: 'Sports', 9: 'Lifestyle', 10: 'Infotainment', 11: 'Religious', 12: 'News', 13: 'Music', 14: 'Regional', 15: 'Devotional', 16: 'Business News', 17: 'Educational', 18: 'Shopping', 19: 'Jio Darshan' };
const FALLBACK_LANGUAGES = { 1: 'Hindi', 2: 'Marathi', 3: 'Punjabi', 4: 'Urdu', 5: 'Bengali', 6: 'English', 7: 'Malayalam', 8: 'Tamil', 9: 'Gujarati', 10: 'Odia', 11: 'Telugu', 12: 'Bhojpuri', 13: 'Kannada', 14: 'Assamese', 15: 'Nepali', 16: 'French' };

const OFFSETS_FULL = [-7, -6, -5, -4, -3, -2, -1, 0, 1, 2, 3, 4, 5, 6, 7];
const IST_MS = 5.5 * 3600 * 1000;

function istDate(ms) { return new Date(ms + IST_MS).toISOString().slice(0, 10); }
function todayIst() { return istDate(Date.now()); }
function addDays(iso, n) {
  const d = new Date(iso + 'T00:00:00Z');
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

async function dictionary() {
  try {
    const res = await net.get(DICT_URL, { timeout: 20000, retries: 1 });
    const d = JSON.parse(res.body.toString('utf8'));
    return {
      categories: d.channelCategoryMapping || FALLBACK_CATEGORIES,
      languages: d.languageIdMapping || FALLBACK_LANGUAGES,
    };
  } catch {
    return { categories: FALLBACK_CATEGORIES, languages: FALLBACK_LANGUAGES };
  }
}

async function channelList() {
  const res = await net.get(CHANNELS_URL, { timeout: 60000 });
  const list = JSON.parse(res.body.toString('utf8')).result || [];
  return list.map((c) => ({
    ref: String(c.channel_id),
    name: String(c.channel_name || '').trim(),
    categoryId: c.channelCategoryId,
    languageId: c.channelLanguageId,
    lcn: c.stbChannelNumber || null,
    hd: c.isHD ? 1 : 0,
  })).filter((c) => c.ref && c.name);
}

// Only fact fields are read. description, episode_desc, starCast, director,
// keywords and episodeThumbnail are deliberately absent from this function.
function parseAirings(json, dict) {
  const out = [];
  for (const p of json.epg || []) {
    const title = String(p.showname || '').trim();
    const startMs = Number(p.serverEpoch);
    if (!title || !Number.isFinite(startMs)) continue;
    const dur = Number(p.duration);
    const genres = Array.isArray(p.showGenre) ? p.showGenre.filter(Boolean).map(String) : [];
    out.push({
      title,
      start_ts: Math.floor(startMs / 1000),
      end_ts: Number.isFinite(dur) && dur > 0 ? Math.floor(startMs / 1000) + dur * 60 : null,
      show_id: p.showId ? String(p.showId) : null,
      genres,
      category: p.showCategory ? String(p.showCategory) : null,
      episode_num: Number.isFinite(Number(p.episode_num)) && Number(p.episode_num) > 0 ? Number(p.episode_num) : null,
      language: dict.languages[p.showLanguageId] || null,
    });
  }
  return out;
}

// ---------------------------------------------------------------------------
// Platform channel -> MIB register resolution, in tiers. Each match records the
// method that made it, so a weaker match is visible as one.
//
//   exact     the normalised names are identical
//   feed      the platform lists a LANGUAGE or SD feed of a registered channel:
//             "Cartoon Network Tamil" is Cartoon Network on a Tamil audio track,
//             one permission in the register. The architecture models these as
//             channel_feed rows; the facts that matter here (broadcaster, genre,
//             pay/FTA, carriage) belong to the base channel.
//   unmatched no register row; the channel is kept with platform facts only.
// ---------------------------------------------------------------------------

const FEED_SUFFIX = /\s+(tamil|telugu|kannada|malayalam|bangla|bengali|marathi|gujarati|punjabi|odia|oriya|english|hindi|sd)$/i;
const findPermitted = db.prepare(
  "SELECT id FROM channels WHERE norm_name=? AND status='permitted' ORDER BY (broadcaster_id IS NOT NULL) DESC LIMIT 1"
);

function resolveChannel(name) {
  const exact = findPermitted.get(R.normName(name));
  if (exact) return { id: exact.id, method: 'exact' };
  let base = String(name).trim();
  for (let i = 0; i < 2 && FEED_SUFFIX.test(base); i++) {
    base = base.replace(FEED_SUFFIX, '').trim();
    const hit = findPermitted.get(R.normName(base));
    if (hit) return { id: hit.id, method: 'feed' };
  }
  return null;
}

// Bounded concurrency. 1,190 channels × 15 days is 17,850 requests; unbounded,
// that is indistinguishable from an attack on the endpoint.
async function pooled(items, limit, fn) {
  let cursor = 0;
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    for (;;) {
      const i = cursor++;
      if (i >= items.length) return;
      try { await fn(items[i], i); } catch { /* recorded by the task itself */ }
    }
  });
  await Promise.all(workers);
}

/**
 * Decide which offsets to fetch.
 *   full  — the whole -7..+7 window (first run, or a manual refresh)
 *   daily — yesterday (to finalise it as observed), today and the forward week,
 *           plus any past day inside the window that has no capture yet. Missed
 *           days are backfilled automatically as long as they are within seven
 *           days, which is the most the endpoint serves.
 */
function planOffsets(mode) {
  if (mode === 'full') return OFFSETS_FULL.slice();
  const today = todayIst();
  const have = new Set(db.prepare(
    "SELECT air_date FROM capture_log WHERE platform='jiotv' AND status IN ('ok','partial') AND airings > 0"
  ).all().map((r) => r.air_date));
  const offsets = new Set([-1, 0, 1, 2, 3, 4, 5, 6, 7]);
  for (let o = -7; o <= -2; o++) if (!have.has(addDays(today, o))) offsets.add(o);
  return [...offsets].sort((a, b) => a - b);
}

async function capture(opts = {}) {
  const log = opts.log || (() => {});
  const mode = opts.mode || 'daily';
  const offsets = opts.offsets || planOffsets(mode);
  const concurrency = opts.concurrency || 12;
  const started = Date.now();
  const capturedAt = nowIso();
  const today = todayIst();
  const nowSec = Math.floor(Date.now() / 1000);
  const snapId = openSnapshot('jiotv', `programme chart capture, offsets ${offsets[0]}..${offsets[offsets.length - 1]}`);

  let dict, channels;
  try {
    [dict, channels] = await Promise.all([dictionary(), channelList()]);
  } catch (e) {
    closeSnapshot(snapId, { status: 'failed', note: 'channel list unavailable: ' + e.message });
    throw e;
  }
  if (opts.max_channels) channels = channels.slice(0, opts.max_channels);
  const dates = offsets.map((o) => addDays(today, o));
  log(`Capturing ${channels.length} channels × ${offsets.length} days (${dates[0]} → ${dates[dates.length - 1]})`);

  // Register every platform channel, resolved to the commons where the name matches.
  const upsertPc = db.prepare(
    `INSERT INTO platform_channels (platform,ref,name,genre,language,lcn,hd,channel_id,first_seen,last_seen)
     VALUES ('jiotv',?,?,?,?,?,?,?,?,?)
     ON CONFLICT(platform,ref) DO UPDATE SET name=excluded.name, genre=excluded.genre, language=excluded.language,
       lcn=excluded.lcn, hd=excluded.hd, channel_id=COALESCE(excluded.channel_id, platform_channels.channel_id),
       last_seen=excluded.last_seen`
  );
  const resolved = new Map();
  const methods = {};
  const setMethod = db.prepare("UPDATE platform_channels SET match_method=? WHERE platform='jiotv' AND ref=?");
  db.prepare('BEGIN').run();
  for (const c of channels) {
    const hit = resolveChannel(c.name);
    resolved.set(c.ref, hit ? hit.id : null);
    methods[hit ? hit.method : 'unmatched'] = (methods[hit ? hit.method : 'unmatched'] || 0) + 1;
    upsertPc.run(c.ref, c.name, dict.categories[c.categoryId] || null, dict.languages[c.languageId] || null,
      c.lcn, c.hd, hit ? hit.id : null, capturedAt.slice(0, 10), capturedAt.slice(0, 10));
    setMethod.run(hit ? hit.method : null, c.ref);
  }
  db.prepare('COMMIT').run();
  log('  channel resolution: ' + Object.entries(methods).map(([k, v]) => `${k} ${v}`).join(', '));

  const delDay = db.prepare("DELETE FROM airings WHERE platform='jiotv' AND channel_ref=? AND air_date=?");
  const ins = db.prepare(
    `INSERT OR IGNORE INTO airings (channel_id,channel_ref,platform,air_date,start_ts,end_ts,title_raw,title_norm,
       captured_at,snapshot_id,kind,show_id,genres,category,episode_num,language)
     VALUES (?,?,'jiotv',?,?,?,?,?,?,?,?,?,?,?,?,?)`
  );

  const perDay = new Map(dates.map((d) => [d, { channels: 0, airings: 0, failed: 0 }]));
  let done = 0, failedRequests = 0, totalAirings = 0;

  await pooled(channels, concurrency, async (c) => {
    // Fetch this channel's days, then write them in one transaction so a reader
    // never sees a half-replaced day.
    const days = [];
    for (let i = 0; i < offsets.length; i++) {
      try {
        const res = await net.get(EPG_URL(c.ref, offsets[i]), { timeout: 30000, retries: 2 });
        days.push({ date: dates[i], rows: parseAirings(JSON.parse(res.body.toString('utf8')), dict) });
      } catch {
        failedRequests++;
        perDay.get(dates[i]).failed++;
      }
    }
    db.prepare('BEGIN').run();
    try {
      for (const d of days) {
        // Replace the day wholesale: announced schedules change, and a stale
        // announced row left beside its replacement would double-book the slot.
        delDay.run(c.ref, d.date);
        let n = 0;
        for (const a of d.rows) {
          // The endpoint's day window spills into neighbouring days; keep only
          // rows that start on the requested IST date.
          if (istDate(a.start_ts * 1000) !== d.date) continue;
          ins.run(resolved.get(c.ref), c.ref, d.date, a.start_ts, a.end_ts, a.title, R.normTitle(a.title),
            capturedAt, snapId, a.start_ts <= nowSec ? 'observed' : 'announced',
            a.show_id, a.genres.length ? JSON.stringify(a.genres) : null, a.category, a.episode_num, a.language);
          n++;
        }
        const pd = perDay.get(d.date);
        pd.airings += n;
        if (n) pd.channels++;
        totalAirings += n;
      }
      db.prepare('COMMIT').run();
    } catch (e) { db.prepare('ROLLBACK').run(); throw e; }
    done++;
    if (done % 100 === 0) log(`  ${done}/${channels.length} channels`);
  });

  const logDay = db.prepare(
    `INSERT INTO capture_log (air_date,platform,status,channels,airings,note,ran_at) VALUES (?,?,?,?,?,?,?)
     ON CONFLICT(air_date,platform) DO UPDATE SET status=excluded.status, channels=excluded.channels,
       airings=excluded.airings, note=excluded.note, ran_at=excluded.ran_at`
  );
  for (const [date, pd] of perDay) {
    const status = pd.airings === 0 ? 'failed' : pd.failed ? 'partial' : 'ok';
    const kind = date < today ? 'observed' : date === today ? 'observed and announced' : 'announced';
    logDay.run(date, 'jiotv', status, pd.channels, pd.airings,
      `${kind}; ${pd.channels} channels with airings, ${pd.failed} requests failed`, nowIso());
  }

  const secs = Math.round((Date.now() - started) / 1000);
  closeSnapshot(snapId, {
    status: totalAirings ? 'ok' : 'failed', as_on: today, row_count: totalAirings,
    note: `${totalAirings} airings across ${channels.length} channels and ${dates.length} days, ${failedRequests} failed requests, ${secs}s`,
  });
  log(`  ${totalAirings.toLocaleString('en-IN')} airings in ${secs}s (${failedRequests} failed requests)`);

  log('Rebuilding the programme catalogue…');
  const cat = catalogue.rebuild();
  log(`  ${cat.programmes.toLocaleString('en-IN')} programmes (${cat.filler} filler) across ${cat.channels} channels`);

  return { mode, offsets, dates, channels: channels.length, airings: totalAirings, failed_requests: failedRequests, seconds: secs, catalogue: cat };
}

// ---------------------------------------------------------------------------
// Read side: the chart for one channel.
// ---------------------------------------------------------------------------

function chartFor(ref, from, to) {
  const today = todayIst();
  const start = from || addDays(today, -7);
  const end = to || addDays(today, 7);
  const rows = db.prepare(
    `SELECT a.air_date, a.start_ts, a.end_ts, a.title_raw, a.title_norm, a.kind, a.genres, a.category, a.episode_num,
            p.id AS programme_id, p.is_filler
       FROM airings a
       LEFT JOIN programmes p ON p.platform=a.platform AND p.channel_ref=a.channel_ref AND p.title_norm=a.title_norm
      WHERE a.platform='jiotv' AND a.channel_ref=? AND a.air_date BETWEEN ? AND ?
      ORDER BY a.start_ts`
  ).all(ref, start, end);
  const days = new Map();
  for (let d = start; d <= end; d = addDays(d, 1)) days.set(d, []);
  for (const r of rows) {
    if (!days.has(r.air_date)) days.set(r.air_date, []);
    days.get(r.air_date).push({
      start_ts: r.start_ts, end_ts: r.end_ts, title: r.title_raw, kind: r.kind,
      genres: r.genres ? JSON.parse(r.genres) : [], category: r.category, episode: r.episode_num,
      programme_id: r.programme_id, filler: !!r.is_filler,
    });
  }
  return { ref, from: start, to: end, today, days: [...days.entries()].map(([date, items]) => ({ date, items })) };
}

function channelIndex(q, limit = 60) {
  const like = '%' + (q || '') + '%';
  return db.prepare(
    `SELECT pc.ref, pc.name, pc.genre, pc.language, pc.lcn, pc.hd, pc.channel_id,
            (SELECT COUNT(*) FROM programmes p WHERE p.platform='jiotv' AND p.channel_ref=pc.ref AND p.is_filler=0) AS programmes,
            (SELECT COUNT(*) FROM airings a WHERE a.platform='jiotv' AND a.channel_ref=pc.ref) AS airings
       FROM platform_channels pc
      WHERE pc.platform='jiotv' AND pc.name LIKE ?
      ORDER BY (pc.channel_id IS NULL), pc.name LIMIT ?`
  ).all(like, limit);
}

module.exports = { capture, resolveChannel, planOffsets, chartFor, channelIndex, parseAirings, todayIst, addDays, istDate, OFFSETS_FULL };
