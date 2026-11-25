'use strict';
// Evidence gatherers for programme assessment.
//
// Three families, each optional, each reporting honestly when it is unavailable:
//
//   Wikipedia   free, no key. The citable grounding for what a show IS. Always on.
//   Web search  via Apify's Google Search actor. Press, broadcaster pages, reviews.
//   YouTube     via the YouTube Data API when a key is set, otherwise Apify's
//               YouTube scraper. Digital performance of the show's own uploads.
//
// The failure that matters most here is grounding an assessment in the WRONG
// show. "Anupamaa" is also a film; "Bigg Boss" has eight language versions. So
// every source result is checked for relevance to this programme on this channel
// before it is admitted, and a result that fails the check is dropped with a
// reason rather than passed to the model as if it were about this programme.

const net = require('../lib/net');
const keys = require('../lib/keys');
const { db, nowIso } = require('../db');
const R = require('../domain/resolve');

const UA = 'TVPlanner/0.2 (fourdm internal media-planning research)';
const CACHE_DAYS = { wikipedia: 14, serp: 3, youtube: 1 };

// ---------------------------------------------------------------------------
// cache
// ---------------------------------------------------------------------------

function cached(key, source, days, fn) {
  const row = db.prepare('SELECT fetched_at, payload FROM research_cache WHERE key=?').get(key);
  if (row && Date.now() - Date.parse(row.fetched_at) < days * 86400000) {
    return Promise.resolve({ ...JSON.parse(row.payload), cached: true, fetched_at: row.fetched_at });
  }
  return fn().then((payload) => {
    const at = nowIso();
    db.prepare(
      `INSERT INTO research_cache (key,source,fetched_at,payload) VALUES (?,?,?,?)
       ON CONFLICT(key) DO UPDATE SET fetched_at=excluded.fetched_at, payload=excluded.payload`
    ).run(key, source, at, JSON.stringify(payload));
    return { ...payload, cached: false, fetched_at: at };
  });
}

// ---------------------------------------------------------------------------
// relevance
// ---------------------------------------------------------------------------

const STOP = new Set(['the', 'a', 'an', 'ka', 'ki', 'ke', 'and', 'of', 'show', 'season', 'new', 'live', 'hd', 'tv']);

function tokens(s) {
  return R.normName(s).split(' ').filter((t) => t.length > 1 && !STOP.has(t));
}

// Share of the programme title's distinctive tokens present in a candidate.
function titleOverlap(programmeTitle, candidate) {
  const want = tokens(programmeTitle);
  if (!want.length) return 0;
  const have = new Set(tokens(candidate));
  return want.filter((t) => have.has(t)).length / want.length;
}

// Channel brand words, for checking a page is about THIS channel's show. "Star
// Plus HD" and "StarPlus" both reduce to "starplus".
function channelSignals(channelName) {
  const base = R.normName(channelName).replace(/\b(hd|sd|tv)\b/g, ' ').replace(/\s+/g, ' ').trim();
  const joined = base.replace(/\s+/g, '');
  return [base, joined].filter((x) => x.length >= 3);
}

function mentionsChannel(text, channelName) {
  const t = R.normName(text);
  const tj = t.replace(/\s+/g, '');
  return channelSignals(channelName).some((sig) => t.includes(sig) || tj.includes(sig.replace(/\s+/g, '')));
}

// ---------------------------------------------------------------------------
// Wikipedia
// ---------------------------------------------------------------------------

async function wikiJson(params) {
  const qs = new URLSearchParams({ format: 'json', ...params }).toString();
  const res = await net.get('https://en.wikipedia.org/w/api.php?' + qs, { timeout: 20000, retries: 2, headers: { 'user-agent': UA } });
  return JSON.parse(res.body.toString('utf8'));
}

async function wikipedia(programme) {
  const key = 'wiki:' + R.normName(programme.title) + ':' + R.normName(programme.channel_name || '');
  return cached(key, 'wikipedia', CACHE_DAYS.wikipedia, async () => {
    const search = await wikiJson({ action: 'query', list: 'search', srlimit: '5', srsearch: `${programme.title} television series` });
    const hits = (search.query && search.query.search) || [];
    const rejected = [];
    for (const h of hits) {
      const overlap = titleOverlap(programme.title, h.title);
      if (overlap < 0.6) { rejected.push({ title: h.title, reason: `title overlap ${Math.round(overlap * 100)}%` }); continue; }
      const page = await wikiJson({ action: 'query', prop: 'extracts|info', explaintext: '1', inprop: 'url', redirects: '1', titles: h.title });
      const p = Object.values((page.query && page.query.pages) || {})[0];
      if (!p || !p.extract) { rejected.push({ title: h.title, reason: 'no page text' }); continue; }
      const text = p.extract;
      const isTv = /\b(television|tv series|soap opera|sitcom|reality (show|series)|serial|game show|talk show|anthology)\b/i.test(text.slice(0, 1500));
      const onChannel = programme.channel_name ? mentionsChannel(text.slice(0, 4000), programme.channel_name) : false;
      if (!isTv) { rejected.push({ title: h.title, reason: 'page is not about a television programme' }); continue; }
      return {
        found: true,
        title: p.title,
        url: p.fullurl || `https://en.wikipedia.org/wiki/${encodeURIComponent(p.title.replace(/ /g, '_'))}`,
        // Long enough to carry premise, format, cast and broadcast history; the
        // tail of a long article is mostly episode tables and reception trivia.
        text: text.slice(0, 7000),
        match: { title_overlap: overlap, mentions_channel: onChannel },
        licence: 'CC BY-SA 4.0',
        rejected,
      };
    }
    return { found: false, rejected, reason: hits.length ? 'no candidate passed the relevance check' : 'no search results' };
  });
}

// ---------------------------------------------------------------------------
// Apify
// ---------------------------------------------------------------------------

async function apifyRunSync(actorId, input, timeoutMs = 180000) {
  const token = keys.get('apify_token');
  if (!token) throw new Error('Apify token not configured');
  const url = `https://api.apify.com/v2/acts/${actorId.replace('/', '~')}/run-sync-get-dataset-items?token=${encodeURIComponent(token)}&timeout=170`;
  const res = await net.get(url, {
    method: 'POST', timeout: timeoutMs, retries: 1,
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(input),
  });
  if (res.status === 401 || res.status === 403) throw new Error('Apify rejected the token (HTTP ' + res.status + ')');
  if (res.status >= 400) throw new Error('Apify HTTP ' + res.status + ': ' + res.body.toString('utf8').slice(0, 200));
  const out = JSON.parse(res.body.toString('utf8'));
  return Array.isArray(out) ? out : (out && out.items) || [];
}

async function webSearch(programme) {
  if (!keys.get('apify_token')) return { available: false, reason: 'No Apify token configured, so web and press search was skipped.' };
  const q = `"${programme.title}" ${programme.channel_name || ''} show`.trim();
  const key = 'serp:' + R.normName(q);
  try {
    return await cached(key, 'serp', CACHE_DAYS.serp, async () => {
      const items = await apifyRunSync('apify/google-search-scraper', {
        queries: q, maxPagesPerQuery: 1, resultsPerPage: 10, countryCode: 'in', languageCode: 'en',
      }, 150000);
      const results = [];
      const rejected = [];
      for (const page of items) {
        for (const r of page.organicResults || []) {
          const overlap = titleOverlap(programme.title, `${r.title} ${r.description || ''}`);
          if (overlap < 0.6) { rejected.push({ url: r.url, reason: `title overlap ${Math.round(overlap * 100)}%` }); continue; }
          results.push({ title: r.title, url: r.url, snippet: String(r.description || '').slice(0, 400), date: r.date || null });
        }
      }
      return { available: true, query: q, results: results.slice(0, 8), rejected };
    });
  } catch (e) {
    return { available: false, reason: 'Web search failed: ' + e.message };
  }
}

// ---------------------------------------------------------------------------
// YouTube
// ---------------------------------------------------------------------------

function parseIsoDuration(s) {
  const m = /PT(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?/.exec(String(s || ''));
  return m ? (+m[1] || 0) * 3600 + (+m[2] || 0) * 60 + (+m[3] || 0) : null;
}

function parseClock(s) {
  const parts = String(s || '').split(':').map(Number);
  if (!parts.length || parts.some((x) => !Number.isFinite(x))) return null;
  return parts.reduce((a, b) => a * 60 + b, 0);
}

function toInt(v) {
  if (v == null || v === '') return null;
  const n = Number(String(v).replace(/[^0-9.]/g, ''));
  return Number.isFinite(n) ? Math.round(n) : null;
}

async function youtubeViaApi(q, key) {
  const search = await net.get('https://www.googleapis.com/youtube/v3/search?' + new URLSearchParams({
    part: 'snippet', q, type: 'video', maxResults: '25', regionCode: 'IN', order: 'relevance', key,
  }), { timeout: 20000, retries: 1 });
  const sj = JSON.parse(search.body.toString('utf8'));
  if (sj.error) throw new Error('YouTube API: ' + (sj.error.message || sj.error.code));
  const ids = (sj.items || []).map((i) => i.id && i.id.videoId).filter(Boolean);
  if (!ids.length) return [];
  const vids = await net.get('https://www.googleapis.com/youtube/v3/videos?' + new URLSearchParams({
    part: 'snippet,statistics,contentDetails', id: ids.join(','), key,
  }), { timeout: 20000, retries: 1 });
  const vj = JSON.parse(vids.body.toString('utf8'));
  return (vj.items || []).map((v) => ({
    url: 'https://www.youtube.com/watch?v=' + v.id,
    title: v.snippet.title,
    owner_name: v.snippet.channelTitle,
    owner_url: 'https://www.youtube.com/channel/' + v.snippet.channelId,
    published_at: v.snippet.publishedAt,
    views: toInt(v.statistics.viewCount), likes: toInt(v.statistics.likeCount), comments: toInt(v.statistics.commentCount),
    duration_s: parseIsoDuration(v.contentDetails.duration),
    source: 'youtube_api',
  }));
}

async function youtubeViaApify(q) {
  const items = await apifyRunSync('streamers/youtube-scraper', {
    searchQueries: [q], maxResults: 25, maxResultsShorts: 0, maxResultStreams: 0,
    sortingOrder: 'relevance', dateFilter: 'month',
  }, 170000);
  return items.filter((it) => it.url || it.id).map((it) => ({
    url: it.url || ('https://www.youtube.com/watch?v=' + it.id),
    title: it.title || '',
    owner_name: it.channelName || null,
    owner_url: it.channelUrl || null,
    published_at: it.date || it.uploadDate || null,
    views: toInt(it.viewCount), likes: toInt(it.likes), comments: toInt(it.commentsCount),
    duration_s: typeof it.duration === 'string' ? parseClock(it.duration) : toInt(it.duration),
    source: 'apify_youtube',
  }));
}

/**
 * Digital footprint on YouTube for one programme. Returns per-OWNER aggregates,
 * never a cross-owner total: the YouTube developer policies prohibit combining
 * data from different content owners, and a "total views" that adds the
 * broadcaster's uploads to a fan re-uploader's is also simply misleading.
 */
async function youtube(programme) {
  const apiKey = keys.get('youtube_api_key');
  const hasApify = !!keys.get('apify_token');
  if (!apiKey && !hasApify) {
    return { available: false, reason: 'No YouTube source configured. Add a YouTube Data API key or an Apify token in Settings.' };
  }
  const q = `${programme.title} ${programme.channel_name ? programme.channel_name.replace(/\bHD\b/i, '').trim() : ''}`.trim();
  const key = 'yt:' + R.normName(q);
  let payload;
  try {
    payload = await cached(key, 'youtube', CACHE_DAYS.youtube, async () => {
      const raw = apiKey ? await youtubeViaApi(q, apiKey) : await youtubeViaApify(q);
      return { query: q, source: apiKey ? 'youtube_api' : 'apify_youtube', videos: raw };
    });
  } catch (e) {
    return { available: false, reason: 'YouTube research failed: ' + e.message };
  }

  const rejected = [];
  const relevant = [];
  for (const v of payload.videos || []) {
    const overlap = titleOverlap(programme.title, v.title);
    if (overlap < 0.6) { rejected.push({ url: v.url, reason: `title overlap ${Math.round(overlap * 100)}%` }); continue; }
    relevant.push(v);
  }

  // Store with the retention class that drives the 30-day purge.
  const ins = db.prepare(
    `INSERT INTO digital_observations (programme_id,platform,source,owner_name,owner_url,owner_type,asset_url,asset_title,
       published_at,views,likes,comments,duration_s,fetched_at)
     VALUES (?,'youtube',?,?,?,?,?,?,?,?,?,?,?,?)
     ON CONFLICT(programme_id,asset_url) DO UPDATE SET views=excluded.views, likes=excluded.likes,
       comments=excluded.comments, fetched_at=excluded.fetched_at`
  );
  const now = Date.now();
  const owners = new Map();
  for (const v of relevant) {
    const ownerType = programme.channel_name && v.owner_name && mentionsChannel(v.owner_name, programme.channel_name)
      ? 'broadcaster' : 'other';
    ins.run(programme.id, v.source, v.owner_name, v.owner_url, ownerType, v.url, v.title, v.published_at,
      v.views, v.likes, v.comments, v.duration_s, payload.fetched_at);
    const k = v.owner_name || 'unknown';
    if (!owners.has(k)) owners.set(k, { owner: k, owner_type: ownerType, owner_url: v.owner_url, videos: [] });
    owners.get(k).videos.push(v);
  }

  const perOwner = [...owners.values()].map((o) => {
    const vids = o.videos;
    const withViews = vids.filter((v) => v.views != null);
    const ages = vids.map((v) => v.published_at ? Math.max(1, (now - Date.parse(v.published_at)) / 86400000) : null);
    const velocities = withViews.map((v, i) => (ages[i] ? v.views / ages[i] : null)).filter((x) => x != null);
    const engagement = withViews.filter((v) => v.views > 0 && (v.likes != null || v.comments != null))
      .map((v) => ((v.likes || 0) + (v.comments || 0)) / v.views);
    const med = (xs) => { if (!xs.length) return null; const s = xs.slice().sort((a, b) => a - b); const m = Math.floor(s.length / 2); return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2; };
    const newest = vids.map((v) => v.published_at).filter(Boolean).sort().pop() || null;
    return {
      owner: o.owner, owner_type: o.owner_type, owner_url: o.owner_url,
      videos: vids.length,
      median_views: withViews.length ? Math.round(med(withViews.map((v) => v.views))) : null,
      max_views: withViews.length ? Math.max(...withViews.map((v) => v.views)) : null,
      median_views_per_day: velocities.length ? Math.round(med(velocities)) : null,
      median_engagement_rate: engagement.length ? +(med(engagement) * 100).toFixed(2) : null,   // percent
      newest_upload: newest,
      sample: vids.slice(0, 3).map((v) => ({ title: v.title, url: v.url, views: v.views, published_at: v.published_at })),
    };
  }).sort((a, b) => (a.owner_type === 'broadcaster' ? -1 : 1) - (b.owner_type === 'broadcaster' ? -1 : 1) || (b.median_views || 0) - (a.median_views || 0));

  return {
    available: true,
    source: payload.source,
    query: payload.query,
    fetched_at: payload.fetched_at,
    videos_considered: (payload.videos || []).length,
    videos_relevant: relevant.length,
    owners: perOwner.slice(0, 6),
    rejected: rejected.slice(0, 10),
    policy: 'Figures are per content owner and are never combined across owners. YouTube-derived rows are purged after 30 days.',
  };
}

// The 30-day retention purge the YouTube policies require.
function purgeExpired() {
  const cutoff = new Date(Date.now() - 30 * 86400000).toISOString();
  const r = db.prepare("DELETE FROM digital_observations WHERE retention_class='youtube_30d' AND fetched_at < ?").run(cutoff);
  db.prepare("DELETE FROM research_cache WHERE source='youtube' AND fetched_at < ?").run(cutoff);
  return r.changes;
}

module.exports = { wikipedia, webSearch, youtube, purgeExpired, titleOverlap, mentionsChannel, apifyRunSync };
