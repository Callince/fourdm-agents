'use strict';
// The programme catalogue: one record per programme per channel, derived
// deterministically from the captured chart.
//
// Every number here is computed by code from observed airings: slots, weekdays,
// run length, prime-time share, repeat share, episode range, weekly minutes. The
// assessment agent reads these numbers; it never produces one. That is the
// architecture's governing rule — models choose, interpret and explain; they
// never compute a number that reaches a client.

const { db, nowIso } = require('../db');

// Slot bookkeeping and non-programme fill. These are excluded from assessment
// because assessing "Teleshopping" as a programme wastes a model call.
const FILLER = /^(tele\s*shopping|infomercial|advertorial|paid\s+program(me)?|shopping|no\s+program(me)?(\s+available)?|program(me)?\s+not\s+available|off\s*air|to\s+be\s+announced|tba|tbd|filler|break|commercial\s+break|test\s+signal|channel\s+promo|promos?|close\s*down|good\s*night)$/i;

const IST_MS = 5.5 * 3600 * 1000;

function istParts(ts) {
  const d = new Date(ts * 1000 + IST_MS);
  return { weekday: d.getUTCDay(), minutes: d.getUTCHours() * 60 + d.getUTCMinutes() };
}

function hhmm(mins) { return String(Math.floor(mins / 60)).padStart(2, '0') + ':' + String(mins % 60).padStart(2, '0'); }

function median(xs) {
  if (!xs.length) return null;
  const s = xs.slice().sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m] : Math.round((s[m - 1] + s[m]) / 2);
}

function mode(xs) {
  const c = new Map();
  for (const x of xs) c.set(x, (c.get(x) || 0) + 1);
  let best = null, n = 0;
  for (const [k, v] of c) if (v > n) { best = k; n = v; }
  return best;
}

// Placeholder titles. JioTV labels many films simply "Movie" and many news hours
// simply "News", so one "programme" on Star Gold is really every film it airs.
// Assessing a placeholder would describe a slot type, not a show, so these are
// flagged and kept out of assessment by default.
const GENERIC = /^(movie|movies|film|films|feature\s+film|hindi\s+movie|english\s+movie|hollywood\s+movie|bollywood\s+movie|regional\s+movie|telugu\s+movie|tamil\s+movie|malayalam\s+movie|kannada\s+movie|bengali\s+movie|marathi\s+movie|blockbuster\s+movie|superhit\s+movie|news|news\s+bulletin|bulletin|headlines|top\s+headlines|news\s+update|news\s+hour|live\s+news|breaking\s+news|music|songs|non\s*stop\s+music|video\s+songs|devotional\s+songs|bhajans?|aarti|cartoon|cartoons|kids\s+show|program(me)?|show|special|live)$/i;

// 0 = a real programme, 1 = filler, 2 = generic placeholder.
function fillerClass(title) {
  const t = String(title || '').trim();
  if (FILLER.test(t)) return 1;
  if (GENERIC.test(t)) return 2;
  return 0;
}

function isFiller(title) { return fillerClass(title) !== 0; }

/**
 * Summarise one programme's airings. Exported so the audit can check the maths
 * without a database.
 */
function summarise(rows) {
  const starts = rows.map((r) => istParts(r.start_ts));
  const durations = rows.filter((r) => r.end_ts).map((r) => Math.round((r.end_ts - r.start_ts) / 60));
  const days = new Set(rows.map((r) => r.air_date));
  const weekdays = [...new Set(starts.map((s) => s.weekday))].sort();
  // Round starts to the nearest five minutes so a 20:00 and a 20:02 start count
  // as the same slot.
  const slotOf = (s) => Math.round(s.minutes / 5) * 5 % 1440;
  const slot = mode(starts.map(slotOf));

  // The PRIMARY slot is where new episodes air, not where the most airings sit.
  // A daily soap re-run three times overnight has more 00:00 airings than 20:30
  // ones, and a modal start would call the show a midnight programme. Fresh
  // airings are those carrying the newest episode numbers in the window.
  const withEpRows = rows.map((r, i) => ({ r, s: starts[i] })).filter((x) => x.r.episode_num != null);
  let primary = slot;
  if (withEpRows.length) {
    const maxEp = Math.max(...withEpRows.map((x) => x.r.episode_num));
    const fresh = withEpRows.filter((x) => x.r.episode_num >= maxEp - Math.max(1, days.size));
    // The first airing of each fresh episode is its premiere.
    const firstOf = new Map();
    for (const x of fresh.sort((a, b) => a.r.start_ts - b.r.start_ts)) if (!firstOf.has(x.r.episode_num)) firstOf.set(x.r.episode_num, x.s);
    if (firstOf.size) primary = mode([...firstOf.values()].map(slotOf));
  }
  const slotCounts = new Map();
  for (const s of starts) slotCounts.set(slotOf(s), (slotCounts.get(slotOf(s)) || 0) + 1);
  const topSlots = [...slotCounts.entries()].sort((a, b) => b[1] - a[1]).slice(0, 3)
    .map(([m, n]) => ({ start: hhmm(m), airings: n }));
  const prime = starts.filter((s) => s.minutes >= 18 * 60 && s.minutes < 23 * 60).length;

  // A repeat is an airing of an episode number already seen earlier in the window.
  const seen = new Set();
  let repeats = 0, withEp = 0;
  for (const r of rows.slice().sort((a, b) => a.start_ts - b.start_ts)) {
    if (r.episode_num == null) continue;
    withEp++;
    if (seen.has(r.episode_num)) repeats++;
    seen.add(r.episode_num);
  }
  const eps = rows.map((r) => r.episode_num).filter((x) => x != null);

  // Fresh versus library. Sony SAB airs Taarak Mehta in 40 of 47 daily slots, but
  // almost all of those are library episodes; only the newest episode is fresh.
  // Repeat share (re-airings within the window) cannot see that, so the split is
  // made on episode number: an airing is fresh if its episode is among the newest
  // the window could plausibly have produced.
  let freshShare = null;
  if (eps.length) {
    const maxEp = Math.max(...eps);
    const threshold = maxEp - Math.max(1, days.size);
    freshShare = +(rows.filter((r) => r.episode_num != null && r.episode_num >= threshold).length / eps.length).toFixed(3);
  }

  const observed = rows.filter((r) => r.kind === 'observed').length;
  const totalMinutes = durations.reduce((a, b) => a + b, 0);
  const spanDays = Math.max(1, days.size);

  return {
    airings: rows.length,
    observed,
    announced: rows.length - observed,
    days_seen: days.size,
    weekdays,
    modal_start: slot == null ? null : hhmm(slot % 1440),
    primary_slot: primary == null ? null : hhmm(primary % 1440),
    slots: topSlots,
    median_minutes: median(durations),
    prime_share: rows.length ? +(prime / rows.length).toFixed(3) : null,
    repeat_share: withEp ? +(repeats / withEp).toFixed(3) : null,
    fresh_share: freshShare,
    episode_min: eps.length ? Math.min(...eps) : null,
    episode_max: eps.length ? Math.max(...eps) : null,
    first_air: [...days].sort()[0] || null,
    last_air: [...days].sort().pop() || null,
    // Minutes per seven days of window, so a fifteen-day window and a seven-day
    // window give comparable figures.
    weekly_minutes: Math.round((totalMinutes / spanDays) * 7),
  };
}

function rebuild() {
  const rows = db.prepare(
    `SELECT platform, channel_ref, channel_id, air_date, start_ts, end_ts, title_raw, title_norm, kind,
            show_id, genres, category, episode_num, language
       FROM airings WHERE platform='jiotv' AND title_norm <> '' ORDER BY channel_ref, title_norm, start_ts`
  ).all();

  const groups = new Map();
  for (const r of rows) {
    const k = r.channel_ref + '|' + r.title_norm;
    if (!groups.has(k)) groups.set(k, []);
    groups.get(k).push(r);
  }

  const upsert = db.prepare(
    `INSERT INTO programmes (platform,channel_ref,channel_id,title,title_norm,show_id,genres,category,language,
       airings,observed,announced,days_seen,weekdays,modal_start,median_minutes,prime_share,repeat_share,
       episode_min,episode_max,first_air,last_air,weekly_minutes,is_filler,updated_at,primary_slot,slots,fresh_share)
     VALUES ('jiotv',?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
     ON CONFLICT(platform,channel_ref,title_norm) DO UPDATE SET channel_id=excluded.channel_id, title=excluded.title,
       show_id=excluded.show_id, genres=excluded.genres, category=excluded.category, language=excluded.language,
       airings=excluded.airings, observed=excluded.observed, announced=excluded.announced, days_seen=excluded.days_seen,
       weekdays=excluded.weekdays, modal_start=excluded.modal_start, median_minutes=excluded.median_minutes,
       prime_share=excluded.prime_share, repeat_share=excluded.repeat_share, episode_min=excluded.episode_min,
       episode_max=excluded.episode_max, first_air=excluded.first_air, last_air=excluded.last_air,
       weekly_minutes=excluded.weekly_minutes, is_filler=excluded.is_filler, updated_at=excluded.updated_at,
       primary_slot=excluded.primary_slot, slots=excluded.slots, fresh_share=excluded.fresh_share`
  );

  const now = nowIso();
  let filler = 0;
  const channels = new Set();
  db.prepare('BEGIN').run();
  try {
    for (const g of groups.values()) {
      const first = g[0];
      const s = summarise(g);
      const title = mode(g.map((r) => r.title_raw));
      const genres = mode(g.map((r) => r.genres).filter(Boolean));
      const fill = fillerClass(title);
      if (fill) filler++;
      channels.add(first.channel_ref);
      upsert.run(first.channel_ref, first.channel_id, title, first.title_norm,
        mode(g.map((r) => r.show_id).filter(Boolean)), genres || null,
        mode(g.map((r) => r.category).filter(Boolean)), mode(g.map((r) => r.language).filter(Boolean)),
        s.airings, s.observed, s.announced, s.days_seen, JSON.stringify(s.weekdays), s.modal_start,
        s.median_minutes, s.prime_share, s.repeat_share, s.episode_min, s.episode_max,
        s.first_air, s.last_air, s.weekly_minutes, fill, now, s.primary_slot, JSON.stringify(s.slots), s.fresh_share);
    }
    // Programmes that drop out of the window keep their row, and any paid-for
    // assessment, rather than being deleted.
    db.prepare('COMMIT').run();
  } catch (e) { db.prepare('ROLLBACK').run(); throw e; }

  return { programmes: groups.size, filler, channels: channels.size };
}

function get(id) {
  const p = db.prepare(
    `SELECT p.*, pc.name AS channel_name, pc.genre AS channel_genre, pc.language AS channel_language, pc.lcn, pc.hd
       FROM programmes p LEFT JOIN platform_channels pc ON pc.platform=p.platform AND pc.ref=p.channel_ref
      WHERE p.id=?`
  ).get(id);
  if (!p) return null;
  return { ...p, weekdays: p.weekdays ? JSON.parse(p.weekdays) : [], genres: p.genres ? JSON.parse(p.genres) : [], slots: p.slots ? JSON.parse(p.slots) : [] };
}

function forChannel(ref, includeFiller) {
  return db.prepare(
    `SELECT p.*, (SELECT status FROM assessments a WHERE a.programme_id=p.id ORDER BY created_at DESC LIMIT 1) AS assessment_status
       FROM programmes p WHERE p.platform='jiotv' AND p.channel_ref=? ${includeFiller ? '' : 'AND p.is_filler=0'}
      ORDER BY p.weekly_minutes DESC`
  ).all(ref).map((p) => ({ ...p, weekdays: p.weekdays ? JSON.parse(p.weekdays) : [], genres: p.genres ? JSON.parse(p.genres) : [], slots: p.slots ? JSON.parse(p.slots) : [] }));
}

function search(q, limit = 50) {
  return db.prepare(
    `SELECT p.id, p.title, p.channel_ref, pc.name AS channel_name, p.genres, p.modal_start, p.primary_slot, p.weekly_minutes, p.days_seen,
            (SELECT status FROM assessments a WHERE a.programme_id=p.id ORDER BY created_at DESC LIMIT 1) AS assessment_status
       FROM programmes p LEFT JOIN platform_channels pc ON pc.platform=p.platform AND pc.ref=p.channel_ref
      WHERE p.is_filler=0 AND (p.title LIKE ? OR pc.name LIKE ?)
      ORDER BY p.weekly_minutes DESC LIMIT ?`
  ).all('%' + q + '%', '%' + q + '%', limit);
}

module.exports = { rebuild, summarise, get, forChannel, search, isFiller, fillerClass, FILLER, GENERIC };
