'use strict';
// The evidence pack for one programme.
//
// Everything the assessment agent is allowed to know arrives here as a numbered
// item — E1, E2, … — with a source, an as-of date and a licence class. The agent
// must cite item ids for every claim, and every number it writes must already
// exist in this pack. That is how the architecture's governing rule is enforced
// in practice: the model interprets figures, it never produces them.
//
// Percentages and rates are computed HERE, in code, and handed over ready to
// quote, so there is never a reason for the model to do arithmetic.

const crypto = require('node:crypto');
const { db } = require('../db');
const catalogue = require('./catalogue');
const sources = require('../research/sources');
const ratings = require('../ratings/import');
const carriage = require('../domain/carriage');

const WEEKDAY = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

function pct(x) { return x == null ? null : +(x * 100).toFixed(1); }

function scheduleItem(p) {
  return {
    kind: 'schedule',
    source: 'JioTV programme guide, observed and announced airings captured by this platform',
    licence_class: 'platform_terms',
    as_of: p.updated_at ? p.updated_at.slice(0, 10) : null,
    data: {
      title: p.title,
      channel: p.channel_name,
      channel_platform_genre: p.channel_genre,
      channel_language: p.channel_language,
      programme_genres: p.genres,
      category: p.category,
      language: p.language,
      window: `${p.first_air} to ${p.last_air}`,
      days_seen: p.days_seen,
      airings_in_window: p.airings,
      observed_airings: p.observed,
      announced_airings: p.announced,
      airs_on: p.weekdays.map((d) => WEEKDAY[d]).join(', '),
      primary_slot_ist: p.primary_slot,
      most_common_start_times: p.slots,
      median_duration_minutes: p.median_minutes,
      weekly_airtime_minutes: p.weekly_minutes,
      prime_time_share_pct: pct(p.prime_share),
      repeat_share_pct: pct(p.repeat_share),
      fresh_episode_share_pct: pct(p.fresh_share),
      episode_range_in_window: p.episode_min != null ? `${p.episode_min} to ${p.episode_max}` : null,
    },
    note: 'Prime time is 18:00-23:00 IST. A repeat is an airing of an episode number already aired earlier in the window. Fresh episode share is the share of numbered airings carrying one of the newest episodes; the rest are library episodes. The primary slot is where fresh episodes premiere.',
  };
}

function channelItem(p) {
  const ch = p.channel_id ? db.prepare(
    `SELECT c.canonical_name, c.mib_category, c.trai_genre, c.pay_fta, c.mrp, c.sd_hd, c.satellite_type,
            b.legal_name AS broadcaster,
            (SELECT GROUP_CONCAT(name, ', ') FROM channel_languages cl WHERE cl.channel_id=c.id AND cl.is_catchall=0) AS languages,
            (SELECT lcn FROM carriage cr WHERE cr.channel_id=c.id AND cr.platform='freedish' ORDER BY fiscal_year DESC LIMIT 1) AS freedish_lcn,
            (SELECT COUNT(*) FROM bouquet_channels bc JOIN bouquets bq ON bq.id=bc.bouquet_id
              WHERE bc.channel_id=c.id AND bq.as_on=(SELECT MAX(as_on) FROM bouquets)) AS bouquets
       FROM channels c LEFT JOIN broadcasters b ON b.id=c.broadcaster_id WHERE c.id=?`
  ).get(p.channel_id) : null;
  const car = p.channel_id ? carriage.forChannel(p.channel_id) : null;
  return {
    kind: 'channel',
    source: ch ? 'MIB Broadcast Seva register and TRAI tariff filings, via the commons' : 'JioTV channel list only',
    licence_class: 'public',
    as_of: null,
    data: ch ? {
      registered_name: ch.canonical_name,
      broadcaster: ch.broadcaster,
      mib_category: ch.mib_category,
      trai_genre: ch.trai_genre,
      pay_or_free_to_air: ch.pay_fta || 'unclassified',
      mrp_rupees: ch.mrp,
      feed: ch.sd_hd,
      licensed_languages: ch.languages,
      on_dd_free_dish: ch.freedish_lcn != null ? `yes, slot ${ch.freedish_lcn} (lineup dated 2024-10-11, stale)` : 'not in the published lineup',
      bouquet_memberships: ch.bouquets,
      carriage_band: car ? car.band : null,
    } : {
      name: p.channel_name,
      platform_genre: p.channel_genre,
      platform_language: p.channel_language,
      note: 'This JioTV channel could not be matched to a row in the MIB register, so no regulatory or tariff facts are available.',
    },
    note: car ? 'Carriage band is an ordinal proxy, not a household count.' : null,
  };
}

function lineupItem(p) {
  const rows = db.prepare(
    `SELECT title, primary_slot, weekly_minutes, genres FROM programmes
      WHERE platform='jiotv' AND channel_ref=? AND is_filler=0 AND id<>?
      ORDER BY weekly_minutes DESC LIMIT 10`
  ).all(p.channel_ref, p.id);
  if (!rows.length) return null;
  return {
    kind: 'channel_lineup',
    source: 'JioTV programme guide, captured by this platform',
    licence_class: 'platform_terms',
    as_of: p.updated_at ? p.updated_at.slice(0, 10) : null,
    data: rows.map((r) => ({
      title: r.title, primary_slot_ist: r.primary_slot, weekly_airtime_minutes: r.weekly_minutes,
      genres: r.genres ? JSON.parse(r.genres) : [],
    })),
    note: 'The other programmes this channel carries most, for context on who the channel is programmed for.',
  };
}

async function build(programmeId, opts = {}) {
  const p = catalogue.get(programmeId);
  if (!p) throw new Error('No such programme: ' + programmeId);
  const log = opts.log || (() => {});

  const items = [];
  const gaps = [];
  const add = (item) => { if (item) items.push({ id: 'E' + (items.length + 1), ...item }); };

  add(scheduleItem(p));
  add(channelItem(p));
  add(lineupItem(p));

  log('  Wikipedia…');
  try {
    const w = await sources.wikipedia(p);
    if (w.found) {
      add({
        kind: 'reference', source: 'Wikipedia: ' + w.title, url: w.url, licence_class: 'CC BY-SA 4.0',
        as_of: (w.fetched_at || '').slice(0, 10),
        text: w.text,
        note: w.match.mentions_channel ? 'Relevance check passed: title matches and the article names this channel.'
          : 'Title matches, but the article does not name this channel. It may describe a different language version or an earlier run on another channel — treat channel-specific claims with care.',
      });
    } else gaps.push('Wikipedia: ' + w.reason + (w.rejected && w.rejected.length ? ` (rejected: ${w.rejected.map((r) => r.title + ' — ' + r.reason).join('; ')})` : ''));
  } catch (e) { gaps.push('Wikipedia lookup failed: ' + e.message); }

  log('  web search…');
  const web = await sources.webSearch(p);
  if (web.available && web.results.length) {
    add({
      kind: 'web', source: 'Google search results via Apify', licence_class: 'public',
      as_of: (web.fetched_at || '').slice(0, 10), query: web.query,
      data: web.results,
      note: 'Search-result titles and snippets only; the pages themselves were not read.',
    });
  } else gaps.push(web.available ? 'Web search returned no relevant results.' : web.reason);

  log('  YouTube…');
  const yt = await sources.youtube(p);
  if (yt.available && yt.videos_relevant > 0) {
    add({
      kind: 'digital', source: yt.source === 'youtube_api' ? 'YouTube Data API' : 'YouTube via Apify', licence_class: 'platform_terms',
      as_of: (yt.fetched_at || '').slice(0, 10), query: yt.query,
      data: { videos_considered: yt.videos_considered, videos_relevant: yt.videos_relevant, per_owner: yt.owners },
      note: yt.policy + ' Engagement rate is (likes + comments) / views, in percent. Views per day is views divided by days since upload.',
    });
  } else gaps.push(yt.available ? `YouTube: none of the ${yt.videos_considered} videos found passed the relevance check.` : yt.reason);

  const cur = ratings.forProgramme(p);
  if (cur.length) {
    add({
      kind: 'currency', source: 'Tenant-supplied BARC export', licence_class: 'tenant_vault',
      as_of: null, data: cur.slice(0, 40),
      note: 'Direct outputs from the tenant\'s own licensed export. Internal use. Rat% and Cume Reach% may not appear in any external artefact under BARC fair usage.',
    });
  } else {
    gaps.push('TV ratings: no BARC currency for this programme. BARC data is licensed to each subscriber with no API; upload your own YUMI programme export under TV ratings to add it.');
  }

  // The fingerprint ignores fetch timestamps, so re-running on unchanged evidence
  // hits the cache instead of paying for the model again.
  const stable = JSON.stringify(items.map(({ as_of, ...rest }) => rest));
  const hash = crypto.createHash('sha256').update(stable).digest('hex');

  return { programme: p, items, gaps, hash };
}

// Every number that appears anywhere in the pack. The validator accepts a
// number in the model's output only if it is in this set.
function numbersIn(value, out = new Set()) {
  if (value == null) return out;
  if (typeof value === 'number') { out.add(normNum(String(value))); return out; }
  if (typeof value === 'string') {
    for (const m of value.match(/\d[\d,]*(?:\.\d+)?/g) || []) out.add(normNum(m));
    return out;
  }
  if (Array.isArray(value)) { value.forEach((v) => numbersIn(v, out)); return out; }
  if (typeof value === 'object') { Object.values(value).forEach((v) => numbersIn(v, out)); return out; }
  return out;
}

function normNum(s) {
  const n = Number(String(s).replace(/,/g, ''));
  return Number.isFinite(n) ? String(n) : String(s);
}

module.exports = { build, numbersIn, normNum };
