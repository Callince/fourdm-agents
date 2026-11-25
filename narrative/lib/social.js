// Social listeners (spec 4.3, 6.5–6.6) — official APIs and open protocols only.
// Each adapter has the same shape: available(), collect(plan, target) -> items.
// When a source returns more than its quota, a simple random sample is kept, so the
// universe model can treat every kept post as an equal share of its platform.
import { createHash } from 'node:crypto';
import { q, now, tx, getSetting, setSetting } from './db.js';
import { politeFetch, UA } from './gate.js';
import { cred } from './llm.js';
import { PLATFORMS, REGISTER, sourceForHost } from './sources.js';
import { queryVariants, storyMatcher, deduper, flagAutomated, classifyStory } from './pulse.js';
import { stripTags, sentiment, stanceOf, emotion, detectLang, tokens } from './text.js';
import { resolveFrom, saveGeo } from './geo.js';
import { ytFetch, ytReady, ytReason, ytQuotaOut, ytSearchesLeft, rfc3339 } from './youtube-auth.js';
import { windowOf, inWindow } from './window.js';
import { instagram as apifyInstagram, facebook as apifyFacebook, reddit as apifyReddit, google as apifyGoogle, quora as apifyQuora, lean as apifyLean, googleVideos, collectionMode, apifyReady, apifyConfig, APIFY_PLATFORMS } from './apify.js';
import { costScope } from './ledger.js';
import { isMediaProfile, aboutSearch } from './profile.js';
import { depthOf } from './depth.js';

export const TIERS = [
  { id: 'T1', label: 'Under 10%', weight: 0.08, items: 250, moe: '±6%', gets: 'One social pulse paragraph: scale, mood, top themes' },
  { id: 'T2', label: '10% to 30%', weight: 0.2, items: 1000, moe: '±3%', gets: 'Social section with stance split, top voices, mainstream gap' },
  { id: 'T3', label: '30% to 50%', weight: 0.4, items: 2500, moe: '±2%', gets: 'Sub-narratives by platform, emotion, spread over time' },
  { id: 'T4', label: '50% to 75%', weight: 0.62, items: 6000, moe: '±1.3%', gets: 'Social-led narrative with geography and language split' },
  { id: 'T5', label: '100%', weight: 1, items: 10000, moe: '±1%', gets: 'Pure social narrative, news used only to label claims' },
];
const BASE_ALLOC = { youtube: 0.5, x: 0.2, reddit: 0.1, telegram: 0.12, instagram: 0.14, facebook: 0.1, google: 0.06, quora: 0.06, open: 0.08 };   // open = Bluesky + Mastodon

const anon = (s) => createHash('sha256').update('narrative:' + s).digest('hex').slice(0, 12);
const minimise = (t) => t.replace(/https?:\/\/\S+/g, '').replace(/\s+/g, ' ').trim().slice(0, 500);

function sample(items, target) {
  // Simple random sample: the universe model treats each kept post as representing an equal
  // share of its platform, which holds only if nothing is kept for being loud.
  if (items.length <= target) return items.map((x) => ({ ...x, sample: 'all' }));
  const rest = [...items];
  for (let i = rest.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [rest[i], rest[j]] = [rest[j], rest[i]]; }
  return rest.slice(0, target).map((x) => ({ ...x, sample: 'random' }));
}


// ---------- Mastodon (open, no key)
async function mastodon(plan, target, since) {
  const out = []; const seen = new Set(); let calls = 0;
  const push = (s) => {
    if (!s || seen.has(s.id)) return; seen.add(s.id);
    const text = stripTags(s.content || ''); const t = Date.parse(s.created_at);
    if (!text || (since && t < since) || (plan.to && t > plan.to)) return;
    const big = (s.account?.followers_count || 0) >= 10000;
    out.push({ platform: 'mastodon', id: 'md:' + s.id, author: big ? '@' + s.account.acct : 'user:' + anon(s.account?.acct || ''), public_figure: big,
      text: minimise(text), url: big ? s.url : null, posted: t, engagement: (s.favourites_count || 0) + 2 * (s.reblogs_count || 0) + (s.replies_count || 0),
      lang: s.language || detectLang(text), profile: stripTags(s.account?.note || '').slice(0, 200) });
  };
  const query = plan.keywords.slice(0, 4).join(' ');
  const r = await politeFetch(`https://mastodon.social/api/v2/search?q=${encodeURIComponent(query)}&type=statuses&limit=40`, { accept: 'application/json', conditional: false }); calls++;
  if (r.ok) { try { for (const s of JSON.parse(r.text).statuses || []) push(s); } catch {} }
  // Hashtag timelines on three large instances; names become hashtags too (#UnitedStates).
  const tags = [...new Set([...(plan.entities || []).map((e) => e.replace(/[^\p{L}\p{N}]+/gu, '')), ...plan.hashtags.map((h) => h.replace(/^#/, ''))].filter((t) => t.length > 3).map((t) => t.toLowerCase()))].slice(0, 4);
  for (const inst of ['mastodon.social', 'mastodon.online', 'mstdn.social']) for (const tag of tags) {
    let max = '';
    for (let page = 0; page < 2 && out.length < target * 3 && calls < 24; page++) {
      const rr = await politeFetch(`https://${inst}/api/v1/timelines/tag/${encodeURIComponent(tag)}?limit=40${max ? '&max_id=' + max : ''}`, { accept: 'application/json', conditional: false }); calls++;
      if (!rr.ok) break; let arr = []; try { arr = JSON.parse(rr.text); } catch {}
      if (!arr.length) break; arr.forEach(push); max = arr[arr.length - 1].id;
      if (since && Date.parse(arr[arr.length - 1].created_at) < since) break;
    }
  }
  return { items: out, calls, meta: { sort: 'latest', requested: target * 3 } };
}

// ---------- Bluesky (AT Protocol, app password)
let bsky = { jwt: null, at: 0 };
async function bluesky(plan, target, since) {
  const handle = cred('bluesky_handle'), pass = cred('bluesky_app_password');
  if (now() - bsky.at > 50 * 60e3) {
    const r = await fetch('https://bsky.social/xrpc/com.atproto.server.createSession', { method: 'POST', headers: { 'Content-Type': 'application/json', 'User-Agent': UA }, body: JSON.stringify({ identifier: handle.replace(/^@/, ''), password: pass }), signal: AbortSignal.timeout(10000) });
    if (!r.ok) throw new Error('Bluesky sign-in failed (' + r.status + ')');
    bsky = { jwt: (await r.json()).accessJwt, at: now() };
  }
  const out = []; let cursor = ''; let calls = 0; let hitsTotal = null;
  for (let i = 0; i < 6 && out.length < target * 2; i++) {
    const u = `https://bsky.social/xrpc/app.bsky.feed.searchPosts?q=${encodeURIComponent(plan.keywords.slice(0, 4).join(' '))}&limit=100${cursor ? '&cursor=' + cursor : ''}${since ? '&since=' + new Date(since).toISOString() : ''}${plan.to && plan.to < now() ? '&until=' + new Date(plan.to).toISOString() : ''}`;
    const r = await fetch(u, { headers: { Authorization: 'Bearer ' + bsky.jwt, 'User-Agent': UA }, signal: AbortSignal.timeout(10000) }); calls++;
    if (!r.ok) break; const j = await r.json(); if (i === 0 && j.hitsTotal != null) hitsTotal = +j.hitsTotal;
    for (const p of j.posts || []) {
      const text = p.record?.text || ''; const big = (p.author?.followersCount || 0) >= 10000;
      out.push({ platform: 'bluesky', id: 'bs:' + p.cid, author: big ? '@' + p.author.handle : 'user:' + anon(p.author?.did || ''), public_figure: big, text: minimise(text), url: null,
        posted: Date.parse(p.record?.createdAt), engagement: (p.likeCount || 0) + 2 * (p.repostCount || 0) + (p.replyCount || 0), lang: (p.record?.langs || [])[0] || detectLang(text), profile: '' });
    }
    cursor = j.cursor; if (!cursor) break;
  }
  // searchPosts sorts newest first by default; a missing cursor means the search was exhausted.
  return { items: out, calls, meta: { sort: 'latest', hitsTotal, exhausted: !cursor, requested: target * 2 } };
}

// ---------- YouTube Data API v3 (100 units per search, 1 per comments page)
// YouTube: the videos themselves (who is covering the story, and how much it is
// watched) and the audience's comments under them. Each video's channel is
// classed as a broadcaster (a registered outlet or a large news channel), an
// influencer (100,000+ subscribers) or a creator. Quota: two searches (200
// units) plus one unit per 50 channels or videos and one per comment page.
const BROADCASTERS = ['ndtv', 'aaj tak', 'aajtak', 'india today', 'republic', 'times now', 'zee news', 'abp news', 'abp', 'news18', 'cnn-news18', 'wion', 'mirror now', 'dd news', 'tv9', 'puthiya thalaimurai', 'thanthi tv', 'polimer', 'sun news', 'news7', 'asianet', 'manorama news', 'mathrubhumi', 'reporter tv', '24 news', 'ntv', 'abn', 'sakshi', 'etv', 'tv5', 'v6 news', 'suvarna', 'public tv', 'zee 24 taas', 'lokmat', 'otv', 'kanak', 'news nation', 'india tv', 'lallantop', 'bbc', 'al jazeera', 'dw', 'cnbc', 'et now', 'moneycontrol', 'the hindu', 'indian express', 'hindustan times', 'mint', 'economic times', 'firstpost', 'the print', 'theprint', 'the quint', 'the wire', 'scroll', 'newslaundry', 'the news minute', 'mojo story', 'sansad tv', 'doordarshan'];
export function channelType(title, subs, registry = REGISTER) {
  const t = ' ' + title.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ') + ' ';
  const names = [...BROADCASTERS, ...registry.map((s) => s.name.toLowerCase())].map((n) => n.replace(/[^\p{L}\p{N}]+/gu, ' ').trim()).filter((n) => n.length >= 3);
  if (names.some((n) => t.includes(' ' + n + ' '))) return 'broadcaster';
  if (/\b(news|tv|live|samachar|khabar|seithigal|vartha|varthalu)\b/i.test(title) && subs >= 500000) return 'broadcaster';
  return subs >= 100000 ? 'influencer' : 'creator';
}

// YouTube discovery has two documented routes. search.list finds videos anywhere
// but is capped at 100 calls a day per project, so each story gets one search.
// The uploads playlist of every known news and large channel (playlistItems.list,
// 1 unit, the route Google recommends for a channel's latest videos) is read in
// the background, and its recent videos are matched to each story, so YouTube
// keeps flowing when the search bucket is spent. Channels come from a list of
// Indian and international news handles (channels.list forHandle, resolved once)
// and from every channel a search turns up; a wrong handle resolves to nothing.
// Regional channels first: a state story is covered in its own language before national English.
const REGIONAL_HANDLES = ['NewsFirstKannada', 'tv5kannada', 'btvnewslive', 'colorskannadanews', 'kannadaprabha', 'PrajaTV', 'dighvijaynews', 'News18Kannada', 'news18tamilnadu', 'kalaignarseithigal', 'sathiyamtv', 'JayaPlusNews', 'NewsTamil24x7', 'tamiljanam', 'news18telugu', '10tvnews', 'tv9telugulive', 'HMTVLive', 'mojotvtelugu', 'asianetnewsml', 'News18Kerala', 'kairalinewsonline', '24NewsLive', 'Reporterlive', 'News18Lokmat', 'saamtvnews', 'tv9marathi', 'abpanandatv', 'news18bangla', 'ZeeOdisha', 'kanaknews', 'News18Rajasthan', 'News18MPCG', 'News18Bihar', 'News18UP', 'tv9gujarati', 'News18Gujarati', 'PTCNews', 'News18Punjab', 'NewsLiveAssam', 'pratidintime'];
const FEED_HANDLES = [...REGIONAL_HANDLES, 'ndtv', 'ndtvindia', 'aajtak', 'IndiaToday', 'RepublicWorld', 'TimesNow', 'ZeeNews', 'abpnewstv', 'CNNNews18', 'news18india', 'WIONews', 'MirrorNow', 'DDNewsofficial', 'IndiaTV', 'tv9bharatvarsh', 'thelallantop', 'TheHinduofficial', 'htvideos', 'IndianExpress', 'ETNow', 'ThePrintIndia', 'TheQuint', 'TheWireNews', 'NewslaundryIndia', 'TheNewsMinute', 'CNBC-TV18', 'BBCNewsHindi', 'bbcnews', 'aljazeeraenglish', 'dwnews',
  'publictvnews', 'tv9kannada', 'suvarnanews', 'AsianetNews', 'manoramanews', 'MathrubhumiNews', 'PuthiyathalaimuraiTV', 'ThanthiTV', 'polimernews', 'sunnews', 'news7tamil', 'ABNTelugu', 'ntvtelugu', 'tv5newsnow', 'SakshiTV', 'V6NewsTelugu', 'tv9telugu', 'lokmat', 'abpmajha', 'zee24taas', 'abpanandatv', 'otvnews', 'news18bangla', 'tv9gujarati', 'zeepunjabhh'];
const feedCache = { items: getSetting('yt_upload_cache', []), at: getSetting('yt_upload_at', 0), running: false };
export function rememberChannels(list) {
  const known = getSetting('yt_channels', {}); let changed = 0;
  for (const c of list) { if (!c?.id) continue; const k = known[c.id]; if (!k || (!k.uploads && c.uploads)) { known[c.id] = { ...(k || {}), title: c.title || k?.title, type: c.type || k?.type || null, uploads: c.uploads || k?.uploads || null }; changed++; } }
  if (changed) setSetting('yt_channels', known);
}
async function resolveChannels() {
  // Handles are resolved once each (1 unit); new ones added to the list are picked up on the next refresh.
  const tried = new Set(getSetting('yt_handles_tried', []));
  const todo = FEED_HANDLES.filter((h) => !tried.has(h));
  if ((todo.length || now() - getSetting('yt_handles_done', 0) > 30 * 86400e3) && !ytQuotaOut()) {
    const found = [];
    for (const h of todo.length ? todo : FEED_HANDLES) {
      tried.add(h);
      const r = await ytFetch(`https://www.googleapis.com/youtube/v3/channels?part=snippet,contentDetails&forHandle=${encodeURIComponent('@' + h)}`).catch(() => null);
      if (!r?.ok) continue; const it = (await r.json()).items?.[0];
      if (it) found.push({ id: it.id, title: it.snippet.title, type: 'broadcaster', uploads: it.contentDetails?.relatedPlaylists?.uploads });
    }
    rememberChannels(found); setSetting('yt_handles_done', now()); setSetting('yt_handles_tried', [...tried]);
  }
  // Channels learned without their uploads playlist: fetch it, 50 channels per call.
  const known = getSetting('yt_channels', {}); const missing = Object.keys(known).filter((id) => !known[id].uploads);
  for (let i = 0; i < missing.length; i += 50) {
    const r = await ytFetch(`https://www.googleapis.com/youtube/v3/channels?part=contentDetails&id=${missing.slice(i, i + 50).join(',')}`).catch(() => null);
    if (r?.ok) rememberChannels(((await r.json()).items || []).map((c) => ({ id: c.id, uploads: c.contentDetails?.relatedPlaylists?.uploads })));
  }
}
// Hourly in the background (server.js): the latest 50 uploads of up to 80 channels, broadcasters first (about 80 units).
export async function refreshYouTubeFeeds() {
  if (feedCache.running || !ytReady() || ytQuotaOut()) return; feedCache.running = true;
  try {
    await resolveChannels().catch(() => {});
    const known = getSetting('yt_channels', {});
    const ids = Object.keys(known).filter((id) => known[id].uploads).sort((a, b) => (known[b].type === 'broadcaster') - (known[a].type === 'broadcaster')).slice(0, 140);
    const items = [];
    for (const id of ids) {
      const r = await ytFetch(`https://www.googleapis.com/youtube/v3/playlistItems?part=snippet&maxResults=50&playlistId=${known[id].uploads}`).catch(() => null);
      if (!r?.ok) continue;
      for (const it of (await r.json()).items || []) {
        const sn = it.snippet; const vid = sn?.resourceId?.videoId; if (!vid || /^(Private|Deleted) video$/.test(sn.title)) continue;
        items.push({ id: vid, title: sn.title, desc: String(sn.description || '').slice(0, 300), channelId: id, channel: known[id].title || sn.channelTitle, published: Date.parse(sn.publishedAt) || now() });
      }
    }
    if (items.length) { feedCache.items = items; feedCache.at = now(); setSetting('yt_upload_cache', items); setSetting('yt_upload_at', feedCache.at); }
  } finally { feedCache.running = false; }
}
export const feedStatus = () => { const k = getSetting('yt_channels', {}); return { channels: Object.keys(k).length, withUploads: Object.values(k).filter((c) => c.uploads).length, videos: feedCache.items.length, at: feedCache.at }; };

const INDIAN_LANGS = new Set(['hi', 'ta', 'te', 'kn', 'ml', 'mr', 'bn', 'gu', 'pa', 'ur', 'or', 'as']);
async function youtube(plan, target, since, { searches = 1, reserve = 20, skip = null, known = [] } = {}) {
  let units = 0; const out = []; const match = storyMatcher(plan);
  const vids = new Map(); let searchErr = null;
  // search.list, as documented: part=snippet, type=video, maxResults up to 50, RFC 3339 publishedAfter,
  // ISO 3166-1 regionCode, ISO 639-1 relevanceLanguage. Skipped when the daily search bucket is low.
  // The profile's primary language first (a Tamil-first subject is searched with relevanceLanguage=ta).
  const lang = [plan.profile?.primary_language, ...(plan.languages || [])].find((l) => INDIAN_LANGS.has(l));
  const native = (plan.profile?.native_names || []).find((n) => n.lang === lang)?.name;
  // The search bucket (100 a day) is spent only by new story builds, once each; top-ups and desk
  // sweeps re-use the build's results (cached 12 hours) and find new videos through the channel
  // uploads and Google instead.
  const p = new URLSearchParams({ part: 'snippet', type: 'video', maxResults: '50', order: 'relevance', regionCode: 'IN', q: plan.keywords.slice(0, 5).join(' ') + (native ? ` | ${native}` : ''), safeSearch: 'none' });
  if (since) p.set('publishedAfter', rfc3339(since)); if (lang) p.set('relevanceLanguage', lang);
  const Wy = windowOf(plan); if (Wy.set && Wy.to < now()) p.set('publishedBefore', rfc3339(Wy.to));
  const ckey = 'yts:' + createHash('sha1').update(p.toString()).digest('hex').slice(0, 20);
  const cached = getSetting(ckey, null);
  const inBuild = String(costScope().stage || '').startsWith('build');
  if (cached && now() - cached.at < 12 * 3600e3) { for (const v of cached.items) if (!vids.has(v.id.videoId)) vids.set(v.id.videoId, { ...v, route: 'search' }); }
  else if (!inBuild) searchErr = null;
  else if (ytSearchesLeft() > reserve) {
    const got = [];
    for (let i = 0; i < searches; i++) {
      const sr = await ytFetch('https://www.googleapis.com/youtube/v3/search?' + p).catch((e) => ({ ok: false, json: async () => ({ error: { message: e.message } }), status: 0 }));
      units++; if (!sr.ok) { searchErr = new Error('YouTube search ' + await ytReason(sr)); break; }
      const j = await sr.json(); for (const v of j.items || []) if (v.id?.videoId && !vids.has(v.id.videoId)) { vids.set(v.id.videoId, { ...v, route: 'search' }); got.push(v); }
      if (!j.nextPageToken) break; p.set('pageToken', j.nextPageToken);
    }
    if (got.length) setSetting(ckey, { at: now(), items: got.map((v) => ({ id: v.id, snippet: v.snippet })) });
  } else searchErr = new Error(`YouTube daily search limit reached (${ytSearchesLeft()} left, kept for new stories)`);
  // Videos Google finds for the subject (site:youtube.com, in the same Google run as the other
  // platforms): no search quota, and only on-story videos; their details and comments cost free units.
  let fromGoogle = 0;
  if (apifyReady('google')) {
    for (const g of await googleVideos(plan, since).catch(() => [])) {
      if (vids.has(g.id)) continue;
      vids.set(g.id, { id: { videoId: g.id }, snippet: { title: g.title, description: g.description, channelId: null, channelTitle: '', publishedAt: new Date(g.date || since || now()).toISOString() }, route: 'google' }); fromGoogle++;
    }
  }
  // Recent uploads of known news and large channels, matched to the story.
  let fromFeeds = 0;
  for (const f of feedCache.items) {
    if ((since && f.published < since) || (plan.to && f.published > plan.to) || !match(f.title + ' ' + f.desc)) continue;
    if (vids.has(f.id)) { vids.get(f.id).route = 'both'; continue; }
    vids.set(f.id, { id: { videoId: f.id }, snippet: { title: f.title, description: f.desc, channelId: f.channelId, channelTitle: f.channel, publishedAt: new Date(f.published).toISOString() }, viaFeed: true, route: 'uploads' }); fromFeeds++;
  }
  // Videos this story already holds (found by earlier runs) can be read again without a search.
  for (const k of known) if (!vids.has(k.id)) vids.set(k.id, { id: { videoId: k.id }, snippet: { title: k.title, description: '', channelId: k.channelId || null, channelTitle: k.channel, publishedAt: new Date(k.posted || now()).toISOString() }, route: k.route || 'search' });
  if (!vids.size) { if (searchErr) throw new Error(searchErr.message + (feedCache.items.length ? `; none of ${feedCache.items.length} recent uploads from ${feedStatus().withUploads} news channels matched` : '; channel uploads have not loaded yet')); return { items: [], calls: units, units }; }
  const ids = [...vids.keys()];
  const stats = new Map(), chans = new Map();
  // part=snippet too (same 1 unit): videos found through Google arrive without their channel or date.
  for (let i = 0; i < ids.length; i += 50) { const r = await ytFetch(`https://www.googleapis.com/youtube/v3/videos?part=snippet,statistics&id=${ids.slice(i, i + 50).join(',')}`); units++;
    if (r.ok) for (const x of (await r.json()).items || []) { stats.set(x.id, x.statistics || {}); const v = vids.get(x.id); if (v && x.snippet && !v.snippet.channelId) v.snippet = { ...v.snippet, title: x.snippet.title, description: x.snippet.description, channelId: x.snippet.channelId, channelTitle: x.snippet.channelTitle, publishedAt: x.snippet.publishedAt }; } }
  // A Google-found video published outside the window is not part of the story.
  for (const [id, v] of vids) if (v.route === 'google' && plan.to && (Date.parse(v.snippet.publishedAt) < (since || 0) || Date.parse(v.snippet.publishedAt) > plan.to)) vids.delete(id);
  const chIds = [...new Set([...vids.values()].map((v) => v.snippet.channelId).filter(Boolean))];
  for (let i = 0; i < chIds.length; i += 50) { const r = await ytFetch(`https://www.googleapis.com/youtube/v3/channels?part=snippet,statistics,contentDetails&id=${chIds.slice(i, i + 50).join(',')}`); units++; if (r.ok) for (const x of (await r.json()).items || []) chans.set(x.id, x); }
  rememberChannels([...chans.values()].map((c) => ({ id: c.id, title: c.snippet?.title, subs: +(c.statistics?.subscriberCount || 0), uploads: c.contentDetails?.relatedPlaylists?.uploads })).filter((c) => c.subs >= 100000 || channelType(c.title || '', c.subs) === 'broadcaster').map((c) => ({ id: c.id, title: c.title, uploads: c.uploads, type: channelType(c.title || '', c.subs) })));
  for (const [id, v] of vids) {
    const ch = chans.get(v.snippet.channelId); const subs = +(ch?.statistics?.subscriberCount || 0); const st = stats.get(id) || {};
    const text = stripTags(v.snippet.title + '. ' + (v.snippet.description || '')).slice(0, 280);
    out.push({ platform: 'youtube', id: 'ytv:' + id, author: '@' + v.snippet.channelTitle, public_figure: true, text, url: 'https://www.youtube.com/watch?v=' + id,
      posted: Date.parse(v.snippet.publishedAt), engagement: +(st.viewCount || 0), lang: detectLang(text), profile: ch?.snippet?.country === 'IN' ? 'India' : '', channel: v.snippet.channelTitle,
      source_type: channelType(v.snippet.channelTitle, subs), subscribers: subs, video: true, total_comments: st.commentCount != null ? +st.commentCount : null, sample: 'video:' + (v.route || 'search') });
  }
  // Audience comments, read across as many on-story videos as possible: one page (up to 100,
  // ordered by relevance) from each video first, then further pages, so the sample is spread
  // the way the universe is and the model's per-video weights stay even.
  const ranked = [...vids.values()].filter((v) => match(v.snippet.title + ' ' + (v.snippet.description || '')))
    .sort((a, b) => +(stats.get(b.id.videoId)?.commentCount || 0) - +(stats.get(a.id.videoId)?.commentCount || 0))
    .filter((v) => +(stats.get(v.id.videoId)?.commentCount ?? 1) > 0 && !skip?.has(v.id.videoId)).slice(0, 60);
  const tokens = new Map(ranked.map((v) => [v.id.videoId, '']));
  for (let page = 0; page < 5 && tokens.size && out.length < target * 1.5; page++) {
    for (const v of ranked) {
      const vid = v.id.videoId; if (!tokens.has(vid) || out.length >= target * 1.5) continue;
      // textFormat=plainText as documented; 403 commentsDisabled and 400 processingFailure are per video, so skip it.
      const tok = tokens.get(vid);
      const cr = await ytFetch(`https://www.googleapis.com/youtube/v3/commentThreads?part=snippet&maxResults=${page ? 100 : 50}&order=relevance&textFormat=plainText&videoId=${vid}${tok ? '&pageToken=' + tok : ''}`);
      units++; if (!cr.ok) { tokens.delete(vid); continue; } const j = await cr.json();
      for (const c of j.items || []) {
        const s = c.snippet.topLevelComment.snippet; const text = String(s.textOriginal || s.textDisplay || '');
        out.push({ platform: 'youtube', id: 'yt:' + c.id, parent: 'ytv:' + vid, author: 'user:' + anon(s.authorChannelId?.value || s.authorDisplayName), public_figure: false, text: minimise(text), url: null,
          posted: Date.parse(s.publishedAt), engagement: (s.likeCount || 0) + (c.snippet.totalReplyCount || 0), lang: detectLang(text), profile: v.snippet.channelTitle, channel: v.snippet.channelTitle, source_type: 'audience' });
      }
      if (j.nextPageToken) tokens.set(vid, j.nextPageToken); else tokens.delete(vid);
    }
  }
  // A news channel's videos draw comments about the news, not the channel. Comments that talk about the channel
  // itself are asked for directly: commentThreads.list searchTerms (documented; 1 unit a call) with the channel's
  // short names (English and native script) and the profile's about-terms ("anchor", "biased", "நெறியாளர்"), on the
  // videos with the most comments. Up to 15 videos, 6 terms and 400 comments.
  const AB = isMediaProfile(plan.profile) ? aboutSearch(plan) : null; let aboutN = 0;
  if (AB) {
    const terms = [...AB.names, ...AB.terms].filter((t) => String(t).trim().length >= 2).slice(0, 6); const have = new Set(out.map((x) => x.id));
    for (const v of ranked.slice(0, 15)) {
      const vid = v.id.videoId;
      for (const t of terms) {
        if (aboutN >= 400) break;
        const cr = await ytFetch(`https://www.googleapis.com/youtube/v3/commentThreads?part=snippet&maxResults=100&order=relevance&textFormat=plainText&videoId=${vid}&searchTerms=${encodeURIComponent(t)}`);
        units++; if (!cr.ok) break; const j = await cr.json();
        for (const c of j.items || []) {
          if (have.has('yt:' + c.id)) continue; have.add('yt:' + c.id);
          const sn = c.snippet.topLevelComment.snippet; const text = String(sn.textOriginal || sn.textDisplay || '');
          out.push({ platform: 'youtube', id: 'yt:' + c.id, parent: 'ytv:' + vid, author: 'user:' + anon(sn.authorChannelId?.value || sn.authorDisplayName), public_figure: false, text: minimise(text), url: null,
            posted: Date.parse(sn.publishedAt), engagement: (sn.likeCount || 0) + (c.snippet.totalReplyCount || 0), lang: detectLang(text), profile: v.snippet.channelTitle, channel: v.snippet.channelTitle, source_type: 'audience', sample: 'about' });
          aboutN++;
        }
      }
    }
  }
  return { items: out, calls: units, units, fromFeeds, aboutN, searchError: searchErr?.message || null, meta: { searched: !searchErr && units > 0, sort: 'per-video' } };
}

// ---------- X API (paid per read, fixed monthly cap)
async function xapi(plan, target, since) {
  const month = new Date().toISOString().slice(0, 7); const cap = getSetting('x_monthly_cap', 100000);
  const used = getSetting('x_reads:' + month, 0); const allowed = Math.max(0, Math.min(target, cap - used));
  if (!allowed) throw new Error('X monthly read cap reached');
  const out = []; let next = ''; let reads = 0;
  const query = encodeURIComponent(plan.keywords.slice(0, 4).join(' ') + ' -is:retweet');
  while (reads < allowed) {
    const n = Math.max(10, Math.min(100, allowed - reads));
    const r = await fetch(`https://api.x.com/2/tweets/search/recent?query=${query}&max_results=${n}&tweet.fields=created_at,public_metrics,lang&expansions=author_id&user.fields=public_metrics,location,username${next ? '&next_token=' + next : ''}`, { headers: { Authorization: 'Bearer ' + cred('x_bearer_token') }, signal: AbortSignal.timeout(12000) });
    if (!r.ok) break; const j = await r.json(); const users = new Map((j.includes?.users || []).map((u) => [u.id, u]));
    for (const t of j.data || []) {
      const u = users.get(t.author_id) || {}; const big = (u.public_metrics?.followers_count || 0) >= 10000; const m = t.public_metrics || {};
      out.push({ platform: 'x', id: 'x:' + t.id, author: big ? '@' + u.username : 'user:' + anon(t.author_id), public_figure: big, text: minimise(t.text), url: null, posted: Date.parse(t.created_at),
        engagement: (m.like_count || 0) + 2 * (m.retweet_count || 0) + (m.reply_count || 0), lang: t.lang, profile: u.location || '' });
    }
    reads += (j.data || []).length; next = j.meta?.next_token; if (!next || !(j.data || []).length) break;
  }
  setSetting('x_reads:' + month, used + reads);
  return { items: out, calls: reads, reads };
}

// ---------- Reddit Data API (OAuth, commercial agreement)
let rtok = { t: null, at: 0 };
async function reddit(plan, target) {
  if (now() - rtok.at > 50 * 60e3) {
    const r = await fetch('https://www.reddit.com/api/v1/access_token', { method: 'POST', headers: { Authorization: 'Basic ' + Buffer.from(cred('reddit_client_id') + ':' + cred('reddit_client_secret')).toString('base64'), 'Content-Type': 'application/x-www-form-urlencoded', 'User-Agent': UA }, body: 'grant_type=client_credentials', signal: AbortSignal.timeout(10000) });
    if (!r.ok) throw new Error('Reddit auth HTTP ' + r.status); rtok = { t: (await r.json()).access_token, at: now() };
  }
  // The about variant (talk about the subject itself): its name with any about-term, Reddit's OR syntax.
  const rq = plan.about ? `(${plan.about.names.map((n) => `"${n}"`).join(' OR ')}) (${plan.about.terms.map((t) => (/\s/.test(t) ? `"${t}"` : t)).join(' OR ')})` : plan.keywords.slice(0, 4).join(' ');
  const r = await fetch(`https://oauth.reddit.com/search?q=${encodeURIComponent(rq)}&sort=relevance&t=${plan.about ? 'year' : 'week'}&limit=100`, { headers: { Authorization: 'Bearer ' + rtok.t, 'User-Agent': UA }, signal: AbortSignal.timeout(10000) });
  if (!r.ok) throw new Error('Reddit search HTTP ' + r.status);
  const out = [];
  for (const c of (await r.json()).data?.children || []) {
    const p = c.data; const text = `${p.title}. ${p.selftext || ''}`;
    out.push({ platform: 'reddit', id: 'rd:' + p.id, author: 'user:' + anon(p.author), public_figure: false, text: minimise(text), url: 'https://www.reddit.com' + p.permalink, posted: p.created_utc * 1000, engagement: (p.score || 0) + (p.num_comments || 0), lang: detectLang(text), profile: 'r/' + p.subreddit });
  }
  return { items: out.slice(0, target * 2), calls: 1 };
}

// Reddit uses its official API when it has keys, else Apify; Instagram and Facebook only through Apify (opt-in).
const officialReddit = () => !!(cred('reddit_client_id') && cred('reddit_client_secret'));
// Facebook, Instagram, Reddit and Quora: lean collection by default (find through Google, then pay
// only for comments under on-topic posts); 'deep' uses each platform's own keyword search.
// The story's depth decides: Light to Extended use lean collection only; Deep and Exhaustive add each
// platform's own keyword search for volume (on top of lean, which keeps the on-topic core).
const viaApify = (pid, deep) => async (plan, t, s, o) => {
  const D = depthOf(plan);
  if (collectionMode() === 'deep' && !plan.depth) return deep(plan, t, s, o);
  const lean = await apifyLean(pid, plan, t, s);
  if (!D.keyword) return lean;
  const more = await deep({ ...plan, depthPerPlatform: D.perPlatform }, Math.max(t, D.perPlatform), s, o).catch(() => ({ items: [], calls: 0 }));
  return { items: [...lean.items, ...more.items], calls: lean.calls + more.calls, meta: lean.meta };
};
export const ADAPTERS = { mastodon, bluesky, youtube, x: xapi, reddit: (plan, t, s, o) => (officialReddit() ? reddit(plan, t) : viaApify('reddit', apifyReddit)(plan, t, s, o)), instagram: viaApify('instagram', apifyInstagram), facebook: viaApify('facebook', apifyFacebook),
  google: (plan, t, s) => apifyGoogle(plan, t, s, { isNews: (h) => !!sourceForHost(h) }), quora: viaApify('quora', apifyQuora) };

export function platformStates({ mode = 'base' } = {}) {
  return PLATFORMS.map((p) => {
    if (p.excluded) return { ...p, state: 'not covered', reason: p.excluded };
    const viaApify = APIFY_PLATFORMS[p.id] && apifyReady(p.id) && !(p.id === 'reddit' && officialReddit());
    if (viaApify) return { ...p, state: 'partial', reason: null, via: 'apify', route: `Apify, ${APIFY_PLATFORMS[p.id].actor} (third-party collection of public posts)`, excludes: APIFY_PLATFORMS[p.id].note };
    const keyed = p.id === 'youtube' ? ytReady() : !p.needs || p.needs.every((k) => cred(k));
    if (p.id === 'x' && mode !== 'base+x') return { ...p, state: keyed ? 'off' : 'not covered', reason: keyed ? 'Paid add-on not selected for this story' : 'No X API access configured' };
    if (!ADAPTERS[p.id]) return { ...p, state: keyed ? 'pending' : p.pendingNote?.startsWith('Pending') ? 'pending' : 'not covered', reason: p.pendingNote || 'No permitted access configured' };
    if (!keyed && APIFY_PLATFORMS[p.id] && apifyConfig().enabled[p.id] && !cred('apify_token')) return { ...p, state: 'not covered', reason: `Apify is switched on for ${APIFY_PLATFORMS[p.id].name}, but no Apify token is saved. Paste it in Settings, under Apify.` };
    if (!keyed) return { ...p, state: 'not covered', reason: APIFY_PLATFORMS[p.id] ? `No access yet: switch ${APIFY_PLATFORMS[p.id].name} on under Apify in Settings and save the Apify token` : 'No API access configured yet (add it in Settings)' };
    return { ...p, state: p.partial ? 'partial' : p.consented ? 'consented' : 'covered', reason: null };
  });
}

// Per-platform targets for a tier: the spec allocation, re-normalised over the
// platforms we can actually reach (in Base mode the X share moves to the rest).
// Balance: 'equal' (default) gives every reachable platform the same share of the tier's sample,
// so Facebook, Instagram, Reddit, Google and Quora are read as deeply as YouTube; 'reach' keeps the
// spec's reach-weighted split (YouTube half). The universe model weights by size either way.
export const socialBalance = () => getSetting('social_balance', 'equal');
export function allocation(tierId, mode = 'base') {
  const tier = TIERS.find((t) => t.id === tierId) || TIERS[1];
  const live = platformStates({ mode }).filter((p) => ['covered', 'partial', 'consented'].includes(p.state) && ADAPTERS[p.id]);
  const share = socialBalance() === 'equal' ? () => 1 : (id) => (id === 'mastodon' || id === 'bluesky' ? BASE_ALLOC.open / 2 : BASE_ALLOC[id] || 0);
  const sum = live.reduce((s, p) => s + share(p.id), 0) || 1;
  return { tier, targets: Object.fromEntries(live.map((p) => [p.id, Math.round((tier.items * share(p.id)) / sum)])), spec: BASE_ALLOC };
}

export async function collectSocial(storyId, plan, { tier = 'T2', mode = 'base', emit = () => {}, only = null, extra = 0 } = {}) {
  const { targets: all } = allocation(tier, mode);
  const sumAll = Object.values(all).reduce((a, b) => a + b, 0) || 1;
  const targets = only ? Object.fromEntries(Object.entries(all).filter(([k]) => only.includes(k))) : all;
  // extra: more posts the universe model needs to reach its accuracy target, spread by allocation.
  const boost = (pid) => (extra ? Math.ceil((extra * (all[pid] || 0)) / sumAll) : 0);
  // Only posts inside the story's window (the user's dates when given).
  const W = windowOf(plan); const since = W.from;
  const match = storyMatcher(plan); const variants = queryVariants(plan);
  const prior = q('SELECT id, text FROM social_items WHERE story_id=? AND dup_of IS NULL').all(storyId);
  const existing = new Set(prior.map((r) => r.id)); const dupOf = deduper(prior);
  const ins = q(`INSERT OR IGNORE INTO social_items(id,story_id,platform,author,text,url,posted,engagement,sentiment,stance,emotion,lang,geo_from,sample,collected,source_type,relevant,dup_of,parent,reposts,total_comments)
    VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,1,?,?,0,?)`);
  // Videos seen again keep their latest comment and view counts (the model's anchor).
  const refreshVideo = q('UPDATE social_items SET total_comments=COALESCE(?, total_comments), engagement=MAX(engagement, ?) WHERE id=? AND story_id=?');
  const bumpRepost = q('UPDATE social_items SET reposts=COALESCE(reposts,0)+1, engagement=engagement+? WHERE id=? AND story_id=?');
  const stat = q(`INSERT INTO story_source_stats(story_id,platform,target,collected,zero_reason,last_collected,geo_share,dropped,dupes) VALUES(?,?,?,?,?,?,?,?,?)
    ON CONFLICT(story_id,platform) DO UPDATE SET target=excluded.target, collected=excluded.collected, zero_reason=excluded.zero_reason, last_collected=excluded.last_collected, geo_share=excluded.geo_share, dropped=excluded.dropped, dupes=excluded.dupes`);
  const results = {};
  const N = (v) => (v === undefined ? null : v);
  await Promise.all(Object.entries(targets).map(async ([pid, target0]) => {
    const held = boost(pid) ? q("SELECT COUNT(*) n FROM social_items WHERE story_id=? AND platform=? AND COALESCE(relevant,1)=1 AND dup_of IS NULL AND id NOT LIKE 'ytv:%'").get(storyId, pid).n : 0;
    const target = Math.max(target0, held) + boost(pid);
    emit({ platform: pid, phase: 'collecting', target });
    try {
      const count = () => q("SELECT COUNT(*) n FROM social_items WHERE story_id=? AND platform=? AND COALESCE(relevant,1)=1 AND dup_of IS NULL AND id NOT LIKE 'ytv:%'").get(storyId, pid).n;
      const have = count(); let raw = [], dropped = 0, dupes = 0; const notes = []; const runMeta = [];
      // YouTube: the universe model needs comments spread across the on-story videos, so it keeps
      // reading videos not yet sampled (about 50 comments each) until most are covered.
      let want = target - have, opts;
      if (pid === 'youtube') {
        const read = new Set(q("SELECT DISTINCT parent p FROM social_items WHERE story_id=? AND platform='youtube' AND parent IS NOT NULL").all(storyId).map((r) => r.p.slice(4)));
        const withC = q("SELECT COUNT(*) n FROM social_items WHERE story_id=? AND id LIKE 'ytv:%' AND COALESCE(relevant,1)=1 AND COALESCE(total_comments,1)>0").get(storyId).n;
        const unread = Math.max(0, withC - read.size);
        if (socialBalance() === 'reach' && withC && read.size < withC * 0.7) want = Math.max(want, Math.min(1500, unread * 50));
        const known = q("SELECT id, text, author, posted, sample FROM social_items WHERE story_id=? AND id LIKE 'ytv:%' AND COALESCE(relevant,1)=1").all(storyId)
          .map((r) => ({ id: r.id.slice(4), title: r.text.split('. ')[0], channel: (r.author || '').replace(/^@/, ''), posted: r.posted, route: String(r.sample || '').replace('video:', '') || 'search' }));
        opts = { skip: read, known };
      }
      if (want > 0) {
        // Several queries: names first, then keywords, then Indian-language terms. Paid and quota-bound platforms run fewer.
        // Free platforms try every query variant until the target is met; YouTube two (search quota); paid platforms one.
        const vs = pid === 'youtube' ? variants.slice(0, 1) : ['instagram', 'facebook', 'reddit', 'x', 'google', 'quora'].includes(pid) ? variants.slice(0, 1) : variants;
        let lastErr = null;
        // Paid platforms never pay twice for the same posts: a top-up asks only for the part of the
        // window not yet collected. A live window takes what is newer than the newest post held;
        // otherwise the next older slice, before the oldest post held.
        let slice = null;
        if (have && ['facebook', 'reddit', 'google'].includes(pid)) {
          const r0 = q("SELECT MIN(posted) lo, MAX(posted) hi FROM social_items WHERE story_id=? AND platform=? AND parent IS NULL").get(storyId, pid);
          if (r0?.hi && W.live && now() - r0.hi > 3 * 3600e3) slice = { sliceAfter: r0.hi - 3600e3 };
          else if (r0?.lo && r0.lo > W.from + 86400e3) slice = { sliceBefore: r0.lo + 3600e3 };
        }
        for (const v0 of vs) {
          const v = slice ? { ...v0, ...slice } : v0;
          try { const r = await ADAPTERS[pid](v, want, since, opts); raw.push(...r.items); runMeta.push({ ...(r.meta || {}), returned: r.items.length }); if (r.searchError) notes.push(r.searchError + (r.fromFeeds ? ` (${r.fromFeeds} videos found through news-channel feeds instead)` : '')); } catch (e) { lastErr = e; }
          if (raw.filter((x) => !x.video && match(x.text)).length >= want) break;
        }
        // Talk about a media subject itself, searched on purpose (its name with about-terms), even when the
        // usual searches met the target: those posts are mostly about the stories it reports.
        const AB = ['google', 'reddit'].includes(pid) && isMediaProfile(plan.profile) ? aboutSearch(plan) : null;
        if (AB?.terms.length && AB.names.length) {
          try { const r = await ADAPTERS[pid]({ ...plan, about: { names: AB.names.slice(0, 3), terms: AB.terms.slice(0, 6) } }, Math.min(want, 30), since, opts); raw.push(...r.items.map((x) => ({ ...x, sample: 'about' }))); runMeta.push({ ...(r.meta || {}), returned: r.items.length }); notes.push(`${r.items.length} posts from a search for talk about the subject itself`); } catch (e) { lastErr = e; }
        }
        if (!raw.length && lastErr) throw lastErr;
      }
      for (const x of raw) if (x.video && existing.has(x.id)) refreshVideo.run(N(x.total_comments), x.engagement || 0, x.id, storyId);
      const seen = new Set(); let outside = 0;
      const paidDuplicates = raw.filter((x) => existing.has(x.id) && !x.reused).length;
      raw = raw.filter((x) => x.id && !seen.has(x.id) && !existing.has(x.id) && seen.add(x.id));
      // Every post is checked against the window by its own date (Google results are date-filtered by Google itself).
      // Videos are kept whatever their date: they are where comments sit, and comments are counted only inside the window.
      raw = raw.filter((x) => { const ok = x.video || x.platform === 'google' || x.viaGoogle || inWindow(x.posted, W); if (!ok) outside++; return ok; });
      if (outside) notes.push(`${outside} posts dated outside the window were left out`);
      // Relevance: posts on their own terms; YouTube comments by the video they sit under.
      // A comment belongs to the story when the video or post it sits under does (this run's or an earlier one's).
      const parentOk = new Set([...raw.filter((x) => !x.parent && match(x.text)).map((x) => x.id), ...existing]);
      const kept = raw.filter((x) => { const ok = x.video ? parentOk.has(x.id) : x.parent ? parentOk.has(x.parent) : !!match(x.text); if (!ok) dropped++; return ok; });
      // Posts that carry comments are kept whole, so every comment keeps its post (the model's anchor).
      const threaded = kept.some((x) => x.parent && !x.parent.startsWith('ytv:'));
      // Posts and comments found on purpose as talk about the subject itself are all kept; the rest is sampled to the target.
      const fresh = threaded ? kept : [...kept.filter((x) => x.video || x.sample === 'about'), ...sample(kept.filter((x) => !x.video && x.sample !== 'about'), Math.max(0, want))];
      let placed = 0;
      tx(() => { for (const it of fresh) {
        const d = it.video ? null : dupOf(it.id, it.text);
        if (d) { dupes++; bumpRepost.run(it.engagement || 0, d, storyId); }
        const from = d ? null : resolveFrom({ profile: it.profile, lang: it.lang, text: it.text });
        ins.run(it.id, storyId, pid, N(it.author) ?? 'user:unknown', it.text, N(it.url), N(it.posted) ?? now(), it.engagement || 0, sentiment(it.text), stanceOf(it.text), emotion(it.text), N(it.lang) ?? 'en', from?.place || null, N(it.sample) ?? (it.video ? 'video' : 'all'), now(), it.source_type || (it.public_figure ? 'public' : 'audience'), d, N(it.parent), N(it.total_comments));
        if (from) { saveGeo('social', it.id, storyId, 'from', [from]); placed++; }
      } });
      const n = count();
      const geo = q("SELECT COUNT(*) n FROM item_geo WHERE story_id=? AND axis='from' AND item_id IN (SELECT id FROM social_items WHERE story_id=? AND platform=?)").get(storyId, storyId, pid).n;
      const why = n ? (notes[0] || null) : raw.length ? `${raw.length} posts found, none about this story${notes[0] ? '; ' + notes[0] : ''}` : notes[0] || 'No conversation found';
      // What the model needs to scale this platform to its universe: how much the searches returned,
      // how much of it was about the story, how results were ordered and whether the search ran out.
      const prev = (() => { try { return JSON.parse(q('SELECT meta FROM story_source_stats WHERE story_id=? AND platform=?').get(storyId, pid)?.meta || '{}'); } catch { return {}; } })();
      const hits = runMeta.map((m) => m.hitsTotal).filter((x) => x != null);
      const meta = { raw: (prev.raw || 0) + raw.length, kept: (prev.kept || 0) + kept.length, sort: runMeta.find((m) => m.sort)?.sort || prev.sort || null,
        hitsTotal: hits.length ? Math.max(...hits) : prev.hitsTotal ?? null, source: runMeta.find((m) => m.source)?.source || prev.source || null, exhausted: runMeta.length ? runMeta.every((m) => m.exhausted ?? (m.returned < (m.requested || Infinity))) : prev.exhausted ?? null,
        searched: runMeta.some((m) => m.searched) || prev.searched || false, since, at: now(), paidDuplicates: (prev.paidDuplicates || 0) + (['facebook', 'instagram', 'reddit', 'google', 'quora'].includes(pid) ? paidDuplicates : 0) };
      stat.run(storyId, pid, target, n, why, now(), n ? geo / n : 0, dropped, dupes);
      q('UPDATE story_source_stats SET meta=? WHERE story_id=? AND platform=?').run(JSON.stringify(meta), storyId, pid);
      results[pid] = { target, collected: n, dropped, dupes }; emit({ platform: pid, phase: 'done', target, collected: n, dropped, dupes });
    } catch (e) {
      stat.run(storyId, pid, target, 0, 'Collection failed: ' + e.message, now(), 0, 0, 0);
      results[pid] = { target, collected: 0, error: e.message }; emit({ platform: pid, phase: 'failed', target, error: e.message });
    }
  }));
  flagAutomated(storyId);
  emit({ platform: 'all', phase: 'reading' });
  results.classified = await classifyStory(storyId, plan.question || (plan.keywords || []).join(' ')).catch((e) => ({ error: e.message }));
  return results;
}

export { socialAnalytics } from './pulse.js';

// Comment and view counts for videos collected before they were recorded:
// videos.list part=statistics, 50 ids a call (1 unit each). The model's YouTube anchor.
const filling = new Set();
export async function fillVideoStats(storyId) {
  if (filling.has(storyId) || !ytReady()) return 0; filling.add(storyId);
  try {
    const ids = q("SELECT id FROM social_items WHERE story_id=? AND id LIKE 'ytv:%' AND total_comments IS NULL").all(storyId).map((r) => r.id.slice(4));
    const upd = q('UPDATE social_items SET total_comments=?, engagement=MAX(engagement, ?) WHERE id=? AND story_id=?'); let n = 0;
    for (let i = 0; i < ids.length; i += 50) {
      const r = await ytFetch(`https://www.googleapis.com/youtube/v3/videos?part=statistics&id=${ids.slice(i, i + 50).join(',')}`); if (!r.ok) break;
      for (const v of (await r.json()).items || []) { upd.run(+(v.statistics?.commentCount || 0), +(v.statistics?.viewCount || 0), 'ytv:' + v.id, storyId); n++; }
    }
    return n;
  } finally { filling.delete(storyId); }
}
