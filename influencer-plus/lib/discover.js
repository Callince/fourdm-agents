// DISCOVERY — find every creator who plausibly fits, on every platform asked
// for, then measure each one from their own public profile and recent posts.
//
// Sources, all run in parallel (Apify cloud crawlers + our own Scrapy/Selenium):
//   Instagram  hashtag posts (category, market and competitor tags) → owners;
//              account search; profile scraper for followers + 12 latest posts
//   TikTok     video search + hashtag search + account search (author stats come
//              with every video); profile scraper for the latest videos
//   YouTube    Data API search (videos made in the market → their channels),
//              channels, uploads, video stats incl. paid-placement flag — or the
//              Apify YouTube scrapers / DataForSEO when no API key is set
//   Facebook   results pages restricted to facebook.com + pages named in web
//              lists → pages scraper (likes, followers, category) → posts
//   Web lists  "top <category> influencers in <market>" articles, agency
//              rosters and press, mined by our Scrapy crawler for profile links
//   Files      handles named in the uploaded campaign files
// Every candidate keeps WHERE it was found (sources[]) as evidence.
const path = require('path');
const C = require('./connectors');
const G = require('./geo');
const R = require('./regions');
const probe = require('./probe');
const db = require('../db');

const DEPTH = {
  fast: { ig_tags: 6, ig_per_tag: 40, ig_users: 5, ig_user_limit: 25, tt_queries: 5, tt_per: 30, tt_tags: 4, tt_user_q: 4, tt_users: 20, yt_queries: 6, yt_per: 50, fb_queries: 4, web_queries: 4, enrich: { instagram: 150, tiktok: 120, youtube: 90, facebook: 40 } },
  standard: { ig_tags: 10, ig_per_tag: 60, ig_users: 8, ig_user_limit: 30, tt_queries: 8, tt_per: 40, tt_tags: 6, tt_user_q: 6, tt_users: 25, yt_queries: 10, yt_per: 50, fb_queries: 6, web_queries: 6, enrich: { instagram: 260, tiktok: 200, youtube: 150, facebook: 60 } },
  exhaustive: { ig_tags: 18, ig_per_tag: 90, ig_users: 14, ig_user_limit: 40, tt_queries: 14, tt_per: 60, tt_tags: 10, tt_user_q: 10, tt_users: 30, yt_queries: 18, yt_per: 100, fb_queries: 10, web_queries: 10, enrich: { instagram: 500, tiktok: 400, youtube: 300, facebook: 120 } }
};
// Published pay-per-result prices (BRONZE tier, USD per 1,000) for the up-front estimate.
const PRICE = { ig_post: 2.3, ig_profile: 2.3, tt: 3.0, yt: 3.0, yt_channel: 1.0, fb_page: 8.2, fb_post: 4.0, serp_page: 2.5, ig_comment: 2.3, tt_comment: 2.0 };

const SOCIAL = /(^|\.)(instagram|tiktok|youtube|facebook|fb|twitter|x|linkedin|pinterest|threads)\.com$|youtu\.be$/;
const tagify = s => String(s || '').toLowerCase().normalize('NFKD').replace(/[̀-ͯ]/g, '').replace(/[^\p{L}\p{N}]+/gu, '');
const clean = s => String(s || '').trim().replace(/^@/, '').toLowerCase();
// YouTube channel ids (UC + 22) are case-sensitive; every other handle is not.
const hkey = (platform, h) => { const t = String(h || '').trim().replace(/^@/, ''); return platform === 'youtube' && /^uc[\w-]{22}$/i.test(t) ? 'UC' + t.slice(2) : t.toLowerCase(); };
const iso = t => { if (t == null || t === '') return null; const d = typeof t === 'number' ? new Date(t < 1e12 ? t * 1000 : t) : new Date(t); return isNaN(d) ? null : d.toISOString(); };
const n = v => { const x = Number(v); return Number.isFinite(x) && x >= 0 ? x : null; };

/* ---------------------------------------------------------------- plan */
// Deterministic queries the plan always contains, whatever the planner adds.
function basePlan(brief, ctx, extra = {}) {
  const cat = brief.category || '';
  const words = [...new Set([cat, ...(ctx.themes || [])].filter(Boolean))];
  const comps = (brief.competitors || []).map(c => c.name).filter(Boolean);
  const markets = (brief.geos || []).map(g => G.market(g) || { name: g, iso2: '', langs: ['en'], alias: [] });
  return markets.map(m => {
    const city = (m.alias || []).find(a => /\s|^[a-z]{4,}$/.test(a) && a !== m.iso2) || '';
    const place = m.name;
    const P = extra[m.name] || {};
    // States / cities chosen inside this country: their own queries come first.
    const sp = R.searchPlaces(m.name, (brief.regions || {})[m.name] || []);
    const places = [...new Set(sp.flatMap(x => x.places))].slice(0, 16);
    // Round-robin across the chosen states/cities so each one is searched within the caps.
    const rr = fn => { const per = sp.map(x => x.places.flatMap(fn)); const out = []; for (let i = 0; per.some(l => i < l.length); i++) for (const l of per) if (i < l.length) out.push(l[i]); return out; };
    const local = {
      hashtags: rr(pl => [tagify(words[0] + pl), tagify(pl + words[0]), ...words.slice(1, 3).map(w => tagify(w + pl))]),
      searches: rr(pl => words.slice(0, 3).map(w => `${w} ${pl}`)),
      user_terms: rr(pl => words.slice(0, 2).map(w => `${w} ${pl}`)),
      web: sp.flatMap(x => words.slice(0, 2).map(w => `top ${w} influencers in ${x.label}`)),
      facebook: places.slice(0, 6).map(pl => `site:facebook.com ${words[0]} ${pl}`)
    };
    return {
      places: sp,
      market: m.name, iso2: m.iso2, langs: m.langs,
      hashtags: [...new Set([...local.hashtags, ...(P.hashtags || []), ...words.map(tagify), ...words.map(w => tagify(w + place)), ...words.map(w => tagify(w + (city || ''))), tagify(m.name.split(' ')[0] + words[0]), ...comps.map(tagify), tagify(brief.brand)].filter(t => t.length >= 3))],
      searches: [...new Set([...local.searches, ...(P.searches || []), ...words.map(w => `${w} ${place}`), ...words.map(w => `${w} ${city}`.trim()), ...comps.map(c => `${c} review`), ...comps.map(c => `${c} ${place}`)].map(s => s.trim()).filter(s => s.length >= 3))],
      user_terms: [...new Set([...local.user_terms, ...(P.user_terms || []), ...words.map(w => `${w} ${place}`), ...words.map(w => `${w} influencer ${city || place}`), ...words.map(w => `${w} blogger`)])],
      web: [...new Set([...local.web, ...(P.web || []), ...words.map(w => `top ${w} influencers in ${place}`), ...words.map(w => `best ${w} instagram influencers ${place}`), ...words.map(w => `${w} tiktok creators ${place}`), ...words.map(w => `${w} youtubers ${place}`), ...words.map(w => `${w} content creators ${place} list`)])],
      facebook: [...new Set([...local.facebook, ...(P.facebook || []), ...words.map(w => `site:facebook.com ${w} ${place} creator`), ...words.map(w => `site:facebook.com ${w} blogger ${place}`), ...words.map(w => `site:facebook.com ${w} ${place} "digital creator"`)])],
      competitors: comps
    };
  });
}

function estimateCost(brief, depthKey) {
  const D = DEPTH[depthKey] || DEPTH.standard, M = Math.max(1, (brief.geos || []).length), P = new Set(brief.platforms || []);
  const parts = {
    instagram: P.has('instagram') ? (M * D.ig_tags * D.ig_per_tag * PRICE.ig_post + M * D.ig_users * D.ig_user_limit * PRICE.ig_profile + D.enrich.instagram * PRICE.ig_profile) / 1000 : 0,
    tiktok: P.has('tiktok') ? (M * (D.tt_queries + D.tt_tags) * D.tt_per * PRICE.tt + M * D.tt_user_q * D.tt_users * PRICE.tt + D.enrich.tiktok * 12 * PRICE.tt) / 1000 : 0,
    youtube: P.has('youtube') ? (C.available().youtube ? 0 : (M * D.yt_queries * 30 * PRICE.yt + D.enrich.youtube * 12 * PRICE.yt_channel) / 1000) : 0,
    facebook: P.has('facebook') ? (M * D.fb_queries * PRICE.serp_page + D.enrich.facebook * (PRICE.fb_page + 8 * PRICE.fb_post)) / 1000 : 0,
    web: (M * D.web_queries * PRICE.serp_page) / 1000
  };
  const total = Object.values(parts).reduce((a, b) => a + b, 0);
  return { usd: Math.round(total * 100) / 100, parts: Object.fromEntries(Object.entries(parts).map(([k, v]) => [k, Math.round(v * 100) / 100])), basis: 'Apify published pay-per-result prices × the depth caps (upper bound; cached results cost nothing)' };
}

/* ---------------------------------------------------------------- candidates */
function Pool() {
  const map = new Map();
  return {
    map,
    add(platform, handle, src, seed = {}) {
      const h = hkey(platform, handle);
      if (!h || h.length < 2) return null;
      const id = `${platform}:${h}`;
      const c = map.get(id) || map.set(id, { id, platform, handle: h, sources: [], seed: {}, seedPosts: [] }).get(id);
      if (src && !c.sources.some(s => s.kind === src.kind && s.q === src.q)) c.sources.push(src);
      for (const [k, v] of Object.entries(seed)) if (v != null && c.seed[k] == null) c.seed[k] = v;
      return c;
    }
  };
}
// How strongly discovery points at a candidate — decides who is enriched first.
// Topic words of the brief, set once per run, so a web list only counts when it is ABOUT the category.
let TOPIC = [];
const setTopic = (brief, ctx) => { TOPIC = [brief.category, ...((ctx || {}).themes || [])].filter(Boolean).flatMap(t => String(t).toLowerCase().split(/[^\p{L}\p{N}]+/u)).filter(w => w.length >= 4).map(w => w.replace(/(ing|ers|er|es|s)$/, '')); };
const onTopic = s => !TOPIC.length || TOPIC.some(w => `${s.q || ''} ${s.context || ''}`.toLowerCase().includes(w));
function discoveryScore(c) {
  // Generic "top influencers in <country>" lists name celebrities from every niche:
  // only lists about this category count as strong evidence.
  const srcs = c.sources.filter(s => s.kind !== 'web-list' || onTopic(s));
  const kinds = new Set(srcs.map(s => s.kind));
  if (!srcs.length) return 1 + Math.log10(1 + (c.seed.followers || 0)) * 0.3;
  const eng = Math.max(0, ...c.seedPosts.map(p => (p.likes || 0) + 3 * (p.comments || 0) + 0.05 * (p.views || 0)));
  return srcs.length * 2 + kinds.size * 3 + (kinds.has('file') ? 50 : 0) + (kinds.has('web-list') ? 4 : 0) + (kinds.has('base') ? 4 : 0) + (kinds.has('competitor') ? 3 : 0) + Math.log10(1 + eng) * 2 + Math.log10(1 + (c.seed.followers || 0));
}

/* ---------------------------------------------------------------- normalisers */
const IG_RESERVED = new Set(['p', 'reel', 'reels', 'explore', 'stories', 'accounts', 'tv', 'direct']);
function igPost(p) {
  const likes = n(p.likesCount), views = n(p.videoPlayCount) ?? n(p.videoViewCount);
  return { id: p.shortCode || p.id, url: p.url, caption: String(p.caption || '').slice(0, 1500), hashtags: (p.hashtags || []).map(h => String(h).toLowerCase()), mentions: (p.mentions || []).map(clean),
    tagged: (p.taggedUsers || []).map(t => clean(t.username || t)), likes, comments: n(p.commentsCount), views, timestamp: iso(p.timestamp), type: p.productType === 'clips' ? 'reel' : String(p.type || '').toLowerCase(),
    location: p.locationName || null, sponsored: p.isSponsored === true || p.paidPartnership === true ? true : null, pinned: !!p.isPinned };
}
function igProfile(x, src) {
  return { id: `instagram:${clean(x.username)}`, platform: 'instagram', handle: clean(x.username), name: x.fullName || '', url: `https://www.instagram.com/${clean(x.username)}/`, bio: x.biography || '',
    followers: n(x.followersCount), following: n(x.followsCount), posts_count: n(x.postsCount), verified: !!x.verified, private: !!x.private, business: !!x.isBusinessAccount,
    category: x.businessCategoryName || null, external_url: x.externalUrl || null, links: (x.externalUrls || []).map(u => u.url || u).filter(Boolean), country: (x.about && x.about.country) || null,
    related: (x.relatedProfiles || []).map(r => clean(r.username || r)).filter(Boolean).slice(0, 20),
    email: x.businessEmail || x.publicEmail || x.public_email || x.contactEmail || null, phone: x.businessPhoneNumber || x.publicPhoneNumber || x.public_phone_number || x.contactPhoneNumber || null,
    posts: (x.latestPosts || []).map(igPost).filter(p => !p.pinned || true), data_source: src, measured_at: new Date().toISOString() };
}
function ttPost(v) {
  return { id: v.id, url: v.webVideoUrl, caption: String(v.text || '').slice(0, 1500), hashtags: (v.hashtags || []).map(h => String(h.name || h).toLowerCase()).filter(Boolean), mentions: (v.mentions || []).map(clean),
    likes: n(v.diggCount), comments: n(v.commentCount), views: n(v.playCount), shares: n(v.shareCount), saves: n(v.collectCount), timestamp: iso(v.createTimeISO || v.createTime), type: 'video',
    language: v.textLanguage || null, location: v.locationCreated || null, sponsored: v.isAd === true || v.isSponsored === true ? true : (v.isAd === false && v.isSponsored === false ? false : null), shop: !!v.hasTikTokShopProduct, pinned: !!v.isPinned };
}
function ttAuthor(a) {
  return { platform: 'tiktok', handle: clean(a.name), name: a.nickName || '', url: `https://www.tiktok.com/@${clean(a.name)}`, bio: a.signature || '', followers: n(a.fans), following: n(a.following),
    likes_total: n(a.heart), posts_count: n(a.video), verified: !!a.verified, private: !!a.privateAccount, links: [a.bioLink].filter(Boolean).map(l => typeof l === 'string' ? l : l.link).filter(Boolean),
    business: !!(a.commerceUserInfo && a.commerceUserInfo.commerceUser), seller: !!a.ttSeller };
}
function ytVideoApi(v) {
  const s = v.statistics || {}, sn = v.snippet || {};
  return { id: v.id, url: `https://www.youtube.com/watch?v=${v.id}`, caption: `${sn.title || ''}\n${String(sn.description || '').slice(0, 1200)}`, title: sn.title || '', hashtags: (String(sn.description || '').match(/#[\p{L}\p{N}_]+/gu) || []).map(h => h.slice(1).toLowerCase()),
    mentions: [], tags: (sn.tags || []).slice(0, 20), likes: n(s.likeCount), comments: n(s.commentCount), views: n(s.viewCount), timestamp: iso(sn.publishedAt), type: /PT(\d+S|[0-5]?\dS|1M)$/.test((v.contentDetails || {}).duration || '') ? 'short' : 'video',
    duration: (v.contentDetails || {}).duration || null, language: sn.defaultAudioLanguage || sn.defaultLanguage || null,
    sponsored: v.paidProductPlacementDetails ? !!v.paidProductPlacementDetails.hasPaidProductPlacement : null };
}
function fbPost(p) {
  return { id: p.postId, url: p.url, caption: String(p.text || '').slice(0, 1500), hashtags: (String(p.text || '').match(/#[\p{L}\p{N}_]+/gu) || []).map(h => h.slice(1).toLowerCase()), mentions: [],
    likes: n(p.likes ?? p.topReactionsCount), comments: n(p.comments), shares: n(p.shares), views: n(p.viewsCount), timestamp: iso(p.time || p.timestamp), type: (p.media || []).some(m => /video/i.test(m.__typename || m.type || '')) ? 'video' : 'post', sponsored: null };
}
function fbHandle(u) {
  try { const x = new URL(/^https?:/.test(u) ? u : `https://${u}`); if (!/facebook\.com$/.test(x.hostname.replace(/^(www|m|web)\./, ''))) return null;
    const seg = x.pathname.split('/').filter(Boolean); if (!seg.length) return null;
    if (seg[0] === 'people' && seg[2]) return seg[2];
    if (/^(sharer|share|dialog|groups|events|watch|login|pages|help|policies|privacy|plugins|tr|photo|story|permalink|profile|marketplace|gaming|business|ads|hashtag|l)(\.php)?$/.test(seg[0])) return seg[0] === 'profile.php' && x.searchParams.get('id') ? `id${x.searchParams.get('id')}` : null;
    return seg[0];
  } catch { return null; }
}
const handleFromUrl = u => {
  const s = String(u || '');
  let m = s.match(/instagram\.com\/([A-Za-z0-9_.]{2,30})\/?(?:[?#]|$)/i); if (m && !IG_RESERVED.has(m[1].toLowerCase())) return ['instagram', m[1]];
  m = s.match(/tiktok\.com\/@([A-Za-z0-9_.]{2,24})/i); if (m) return ['tiktok', m[1]];
  m = s.match(/youtube\.com\/(@[A-Za-z0-9_.-]{3,30})/i); if (m) return ['youtube', m[1].slice(1)];
  m = s.match(/youtube\.com\/channel\/(UC[\w-]{22})/i); if (m) return ['youtube', m[1]];
  const fb = fbHandle(s); if (fb) return ['facebook', fb];
  return null;
};

/* ---------------------------------------------------------------- run */
async function discover({ brief, ctx, plan, depthKey = 'standard', runId, dir, cancel, say, known = [] }) {
  const D = DEPTH[depthKey] || DEPTH.standard;
  const P = new Set(brief.platforms || ['instagram', 'youtube', 'tiktok', 'facebook']);
  const pool = Pool();
  const stats = { queries: {}, blocked: [], errors: [] };
  const av = C.available();
  const note = (k, v) => { stats.queries[k] = (stats.queries[k] || 0) + v; };
  const fail = (what, e) => { stats.errors.push(`${what}: ${e.message}`.slice(0, 240)); say(`⚠ ${what}: ${e.message.slice(0, 160)}`); };
  const comps = new Set((brief.competitors || []).flatMap(c => [tagify(c.name), clean(c.handle)]).filter(Boolean));
  const kindOf = q => comps.has(tagify(q)) || [...comps].some(c => c && tagify(q).includes(c)) ? 'competitor' : tagify(q) === tagify(brief.brand) ? 'brand' : 'hashtag';
  const jobs = [];

  // Creators already in the influencer base that fit this brief.
  for (const k of known) if (P.has(k.platform)) pool.add(k.platform, k.handle, { kind: 'base', q: 'already in your influencer base', market: (k.markets || [])[0] }, { name: k.name });
  if (known.length) note('from your influencer base', known.length);
  // Handles named in the uploaded files / brief.
  for (const h of ctx.handles || []) { const [pl, hd] = String(h.platform ? `${h.platform}:${h.handle}` : h).split(':'); if (hd && P.has(pl)) pool.add(pl, hd, { kind: 'file', q: 'named in your campaign files' }); }

  for (const m of plan) {
    const cc = (m.iso2 || 'us').toLowerCase(), lang = (m.langs || ['en'])[0];
    if (P.has('instagram') && av.apify) {
      const tags = m.hashtags.slice(0, D.ig_tags);
      jobs.push(C.apifyRun('apify/instagram-hashtag-scraper', { hashtags: tags, resultsType: 'posts', resultsLimit: D.ig_per_tag }, { runId, what: `Instagram hashtags · ${m.market}`, limit: tags.length * D.ig_per_tag + 50, cancel, capMs: 360000 })
        .then(rows => { note('instagram hashtag posts', (rows || []).length);
          for (const p of rows || []) { if (!p.ownerUsername) continue; const tag = (p.inputUrl || p.hashtag || '').split('/').filter(Boolean).pop() || (p.hashtags || [])[0] || '';
            const c = pool.add('instagram', p.ownerUsername, { kind: kindOf(tag), q: `#${tag}`, market: m.market }, { name: p.ownerFullName }); if (c && c.seedPosts.length < 6) c.seedPosts.push(igPost(p)); } })
        .catch(e => fail('Instagram hashtags', e)));
      const terms = m.user_terms.slice(0, D.ig_users);
      jobs.push(C.apifyRun('apify/instagram-scraper', { search: terms.join(', '), searchType: 'user', searchLimit: D.ig_user_limit, resultsType: 'details', resultsLimit: 12 }, { runId, what: `Instagram account search · ${m.market}`, limit: terms.length * D.ig_user_limit + 20, cancel, capMs: 360000 })
        .then(rows => { note('instagram account search', (rows || []).length);
          for (const x of rows || []) { if (!x.username) continue; const c = pool.add('instagram', x.username, { kind: 'search', q: x.searchTerm || x.query || terms.join(' / '), market: m.market }); if (c && x.followersCount != null) c.profile = igProfile(x, 'apify:instagram-scraper (account search)'); } })
        .catch(e => fail('Instagram account search', e)));
    }
    if (P.has('tiktok') && av.apify) {
      const tt = (input, what, kind) => C.apifyRun('clockworks/tiktok-scraper', { ...input, proxyCountryCode: cc.toUpperCase(), shouldDownloadVideos: false, shouldDownloadCovers: false }, { runId, what: `${what} · ${m.market}`, limit: 2500, cancel, capMs: 420000 })
        .then(rows => { note(what, (rows || []).length);
          for (const v of rows || []) { const a = v.authorMeta || {}; if (!a.name) continue; const q = v.searchQuery || (v.hashtags && input.hashtags ? input.hashtags.find(h => (v.hashtags || []).some(x => (x.name || '') === h)) : '') || '';
            const c = pool.add('tiktok', a.name, { kind: kind === 'hashtag' ? kindOf(q) : kind === 'user' ? 'search' : (comps.has(tagify(q)) ? 'competitor' : 'search'), q: q || what, market: m.market }, ttAuthor(a));
            if (c && c.seedPosts.length < 6 && v.id) c.seedPosts.push(ttPost(v)); } })
        .catch(e => fail(what, e));
      jobs.push(tt({ searchQueries: m.searches.slice(0, D.tt_queries), searchSection: '/video', resultsPerPage: D.tt_per }, 'TikTok video search', 'search'));
      jobs.push(tt({ hashtags: m.hashtags.slice(0, D.tt_tags), resultsPerPage: D.tt_per }, 'TikTok hashtags', 'hashtag'));
      jobs.push(tt({ searchQueries: m.user_terms.slice(0, D.tt_user_q), searchSection: '/user', maxProfilesPerQuery: D.tt_users, resultsPerPage: 1 }, 'TikTok account search', 'user'));
    }
    if (P.has('youtube')) {
      const qs = m.searches.slice(0, D.yt_queries);
      if (av.youtube) {
        const after = new Date(Date.now() - 365 * 864e5).toISOString();
        for (const q of qs) jobs.push(C.youtube.searchVideos(q, { regionCode: cc, lang, max: D.yt_per, after })
          .then(rows => { note('youtube video search (API)', (rows || []).length); for (const v of rows || []) pool.add('youtube', v.channelId, { kind: comps.has(tagify(q.replace(/ review$/, ''))) ? 'competitor' : 'search', q, market: m.market }, { name: v.channel }); })
          .catch(e => fail('YouTube search', e)));
        for (const q of m.user_terms.slice(0, 3)) jobs.push(C.youtube.searchChannels(q, { regionCode: cc, lang }).then(rows => { note('youtube channel search (API)', (rows || []).length); for (const v of rows || []) pool.add('youtube', v.channelId, { kind: 'search', q, market: m.market }, { name: v.channel }); }).catch(e => fail('YouTube channel search', e)));
      } else if (av.apify) {
        jobs.push(C.apifyRun('streamers/youtube-scraper', { searchQueries: qs, maxResults: 30, maxResultsShorts: 10, maxResultStreams: 0, dateFilter: 'year' }, { runId, what: `YouTube search · ${m.market}`, limit: qs.length * 40 + 20, cancel, capMs: 420000 })
          .then(rows => { note('youtube search (Apify)', (rows || []).length);
            for (const v of rows || []) { const h = handleFromUrl(v.channelUrl); const handle = h && h[0] === 'youtube' ? h[1] : (v.channelId || ''); if (!handle) continue;
              const c = pool.add('youtube', handle, { kind: 'search', q: v.input || v.searchQuery || 'youtube search', market: m.market }, { name: v.channelName, followers: n(v.numberOfSubscribers), channel_url: v.channelUrl });
              if (c && c.seedPosts.length < 4) c.seedPosts.push({ id: v.id, url: v.url, caption: `${v.title || ''}\n${String(v.text || '').slice(0, 800)}`, views: n(v.viewCount), likes: n(v.likes), comments: n(v.commentsCount), timestamp: iso(v.date), type: 'video' }); } })
          .catch(e => fail('YouTube search (Apify)', e)));
      } else if (av.dfs) {
        for (const q of qs) jobs.push(C.dfsYoutube(q, (G.market(m.market) || {}).dfs || 2840, lang).then(rows => { for (const v of rows || []) if (v.channelId) pool.add('youtube', v.channelId, { kind: 'search', q, market: m.market }, { name: v.channel }); }).catch(e => fail('YouTube results (DataForSEO)', e)));
      }
    }
    // Web lists + facebook.com results pages, through one Google results run per market.
    if (av.apify) {
      const webQ = m.web.slice(0, D.web_queries), fbQ = P.has('facebook') ? m.facebook.slice(0, D.fb_queries) : [];
      jobs.push(C.googleSerp([...webQ, ...fbQ], { country: cc, lang, pages: 1, runId, what: `Google results (lists + Facebook) · ${m.market}` }).then(async serps => {
        note('google results pages', serps.length);
        const articles = new Set();
        for (const s of serps) for (const r of s.results) {
          let host = ''; try { host = new URL(r.url).hostname.replace(/^www\./, ''); } catch { continue; }
          const h = handleFromUrl(r.url);
          if (h && P.has(h[0])) pool.add(h[0], h[1], { kind: h[0] === 'facebook' ? 'search' : 'web-list', q: s.query, market: m.market }, { name: String(r.title || '').split(/[|•(@-]/)[0].trim() });
          else if (!SOCIAL.test(host) && webQ.includes(s.query)) articles.add(r.url);
        }
        if (articles.size) {
          const L = await probe.lists([...articles].slice(0, 40), path.join(dir, `lists-${cc}`), { cancel, timeoutS: 150 });
          stats.blocked.push(...(L.blocked || []));
          let k = 0;
          for (const pg of L.pages || []) for (const f of pg.found || []) if (P.has(f.platform)) { pool.add(f.platform, f.handle, { kind: 'web-list', q: pg.title || pg.url, url: pg.url, context: f.context, market: m.market }); k++; }
          note('creators named in web lists', k);
          say(`Web lists: ${(L.pages || []).length} pages read, ${k} profile mentions${(L.blocked || []).length ? `, ${L.blocked.length} pages refused (skipped)` : ''}`);
        }
      }).catch(e => fail('Google results', e)));
    }
  }
  say(`Discovery: ${jobs.length} crawler jobs running in parallel across ${plan.length} market(s)…`);
  const tick = setInterval(() => say(`Discovery in progress — ${pool.map.size} candidate creators so far`), 20000);
  await Promise.all(jobs);
  clearInterval(tick);
  // Instagram "related profiles" of strong candidates widen the net (one hop).
  return { pool, stats };
}

/* ---------------------------------------------------------------- enrich */
async function enrich({ pool, brief, depthKey = 'standard', runId, dir, cancel, say }) {
  const D = DEPTH[depthKey] || DEPTH.standard;
  const av = C.available();
  const FRESH = Number(db.getSetting('creator_ttl_days') || 3) * 864e5;
  setTopic(brief, brief.ctx);
  // Order by discovery strength; creators known ONLY from off-topic web lists get at most a quarter of the slots.
  const by = p => {
    const all = [...pool.map.values()].filter(c => c.platform === p).sort((a, b) => discoveryScore(b) - discoveryScore(a));
    const generic = c => c.sources.every(s => s.kind === 'web-list' && !onTopic(s));
    const cap = Math.ceil((D.enrich[p] || 100) * 0.25);
    const out = [], later = [];
    let g = 0;
    for (const c of all) { if (generic(c)) { if (g < cap) { out.push(c); g++; } else later.push(c); } else out.push(c); }
    return [...out, ...later];
  };
  const out = new Map();
  const reused = { instagram: 0, tiktok: 0, youtube: 0, facebook: 0 };
  const put = (c, prof) => { if (!prof) return; const id = `${c.platform}:${c.handle}`; out.set(id, { ...prof, id, handle: c.handle, sources: c.sources, seedPosts: c.seedPosts }); };
  const fresh = c => { const m = db.getCreator(`${c.platform}:${c.handle}`, FRESH); if (m && (m.posts || []).length) { reused[c.platform]++; put(c, m); return true; } return false; };
  const jobs = [];
  const P = new Set(brief.platforms || []);

  if (P.has('instagram') && av.apify) {
    const list = by('instagram').slice(0, D.enrich.instagram);
    const todo = list.filter(c => !fresh(c) && !(c.profile && c.profile.posts.length && (put(c, c.profile), true)));
    for (let i = 0; i < todo.length; i += 100) {
      const chunk = todo.slice(i, i + 100);
      jobs.push(C.apifyRun('apify/instagram-profile-scraper', { usernames: chunk.map(c => c.handle) }, { runId, what: 'Instagram profiles', limit: chunk.length + 5, cancel, capMs: 480000 })
        .then(rows => { for (const x of rows || []) { const c = pool.map.get(`instagram:${clean(x.username)}`); if (c && x.followersCount != null) put(c, igProfile(x, 'apify:instagram-profile-scraper')); } })
        .catch(e => say(`⚠ Instagram profiles: ${e.message.slice(0, 160)}`)));
    }
  }
  if (P.has('tiktok') && av.apify) {
    const list = by('tiktok').slice(0, D.enrich.tiktok);
    const todo = list.filter(c => !fresh(c));
    for (let i = 0; i < todo.length; i += 40) {
      const chunk = todo.slice(i, i + 40);
      jobs.push(C.apifyRun('clockworks/tiktok-scraper', { profiles: chunk.map(c => c.handle), resultsPerPage: 12, profileSorting: 'latest', shouldDownloadVideos: false, shouldDownloadCovers: false }, { runId, what: 'TikTok profiles', limit: chunk.length * 12 + 20, cancel, capMs: 480000 })
        .then(rows => {
          const g = new Map();
          for (const v of rows || []) { const a = v.authorMeta || {}; const h = clean(a.name || v.input || ''); if (!h) continue; const e = g.get(h) || g.set(h, { a, posts: [] }).get(h); if (v.id) e.posts.push(ttPost(v)); }
          for (const [h, e] of g) { const c = pool.map.get(`tiktok:${h}`); if (!c) continue; put(c, { ...ttAuthor(e.a), id: `tiktok:${h}`, posts: e.posts, data_source: 'apify:clockworks/tiktok-scraper', measured_at: new Date().toISOString() }); }
        }).catch(e => say(`⚠ TikTok profiles: ${e.message.slice(0, 160)}`)));
    }
  }
  if (P.has('youtube')) {
    const list = by('youtube').slice(0, D.enrich.youtube);
    const todo = list.filter(c => !fresh(c));
    const apiIds = todo.filter(c => /^UC[\w-]{22}$/.test(c.handle));
    if (av.youtube && apiIds.length) {
      jobs.push((async () => {
        const chans = await C.youtube.channels(apiIds.map(c => c.handle));
        const vidIds = new Map();
        await Promise.all((chans || []).map(async ch => {
          const up = ch.contentDetails && ch.contentDetails.relatedPlaylists && ch.contentDetails.relatedPlaylists.uploads;
          if (up) vidIds.set(ch.id, await C.youtube.uploads(up, 15).catch(() => []));
        }));
        const allV = await C.youtube.videos([...vidIds.values()].flat()).catch(() => []);
        const vmap = new Map((allV || []).map(v => [v.id, v]));
        for (const ch of chans || []) {
          const c = pool.map.get(`youtube:${ch.id}`); if (!c) continue;
          const sn = ch.snippet || {}, st = ch.statistics || {};
          put(c, { platform: 'youtube', name: sn.title, url: sn.customUrl ? `https://www.youtube.com/${sn.customUrl}` : `https://www.youtube.com/channel/${ch.id}`, channel_id: ch.id, custom_url: sn.customUrl || null,
            bio: String(sn.description || '').slice(0, 2000), followers: st.hiddenSubscriberCount ? null : n(st.subscriberCount), views_total: n(st.viewCount), posts_count: n(st.videoCount),
            country: sn.country || null, language: sn.defaultLanguage || null, topics: ((ch.topicDetails || {}).topicCategories || []).map(t => decodeURIComponent(t.split('/').pop()).replace(/_/g, ' ')),
            keywords: ((ch.brandingSettings || {}).channel || {}).keywords || '', created: sn.publishedAt, verified: null,
            posts: (vidIds.get(ch.id) || []).map(id => vmap.get(id)).filter(Boolean).map(ytVideoApi), data_source: 'YouTube Data API v3', measured_at: new Date().toISOString() });
        }
      })().catch(e => say(`⚠ YouTube API enrichment: ${e.message.slice(0, 160)}`)));
    }
    const viaApify = todo.filter(c => !apiIds.includes(c) || !av.youtube);
    if (viaApify.length && av.apify) {
      for (let i = 0; i < viaApify.length; i += 30) {
        const chunk = viaApify.slice(i, i + 30);
        const url = c => c.seed.channel_url || (/^UC[\w-]{22}$/.test(c.handle) ? `https://www.youtube.com/channel/${c.handle}` : `https://www.youtube.com/@${c.handle}`);
        jobs.push(C.apifyRun('streamers/youtube-channel-scraper', { startUrls: chunk.map(c => ({ url: url(c) + '/videos' })), maxResults: 12, maxResultsShorts: 4, maxResultStreams: 0, sortVideosBy: 'NEWEST' }, { runId, what: 'YouTube channels (Apify)', limit: chunk.length * 16 + 10, cancel, capMs: 480000 })
          .then(rows => {
            const g = new Map();
            for (const v of rows || []) { const h0 = handleFromUrl(v.channelUrl || v.inputChannelUrl || ''); const key = h0 ? hkey('youtube', h0[1]) : ''; const c = pool.map.get(`youtube:${key}`) || chunk.find(cc => (v.inputChannelUrl || '').toLowerCase().includes(cc.handle)); if (!c) continue;
              const e = g.get(c.id) || g.set(c.id, { c, v, posts: [] }).get(c.id); e.posts.push({ id: v.id, url: v.url, caption: `${v.title || ''}\n${String(v.text || '').slice(0, 1000)}`, title: v.title, views: n(v.viewCount), likes: n(v.likes), comments: n(v.commentsCount), timestamp: iso(v.date), type: /shorts/.test(v.url || '') ? 'short' : 'video', sponsored: null, hashtags: (String(v.text || '').match(/#[\p{L}\p{N}_]+/gu) || []).map(h => h.slice(1).toLowerCase()), mentions: [] }); }
            for (const { c, v, posts } of g.values()) put(c, { platform: 'youtube', name: v.channelName, url: v.channelUrl, bio: String(v.channelDescription || '').slice(0, 2000), followers: n(v.numberOfSubscribers), posts_count: n(v.channelTotalVideos), views_total: n(v.channelTotalViews), country: v.channelLocation || null, posts, data_source: 'apify:streamers/youtube-channel-scraper', measured_at: new Date().toISOString() });
          }).catch(e => say(`⚠ YouTube channels (Apify): ${e.message.slice(0, 160)}`)));
      }
    }
  }
  if (P.has('facebook') && av.apify) {
    const list = by('facebook').slice(0, D.enrich.facebook);
    const todo = list.filter(c => !fresh(c));
    if (todo.length) jobs.push((async () => {
      const pages = await C.apifyRun('apify/facebook-pages-scraper', { startUrls: todo.map(c => ({ url: `https://www.facebook.com/${c.handle}` })) }, { runId, what: 'Facebook pages', limit: todo.length + 5, cancel, capMs: 480000 });
      const keep = [];
      for (const p of pages || []) {
        const h = clean(fbHandle(p.facebookUrl || p.pageUrl || '') || p.pageName || ''); const c = pool.map.get(`facebook:${h}`) || todo.find(t => t.handle === clean(p.pageName)); if (!c) continue;
        keep.push({ c, p });
      }
      const posts = keep.length ? await C.apifyRun('apify/facebook-posts-scraper', { startUrls: keep.map(k => ({ url: k.p.facebookUrl || k.p.pageUrl || `https://www.facebook.com/${k.c.handle}` })), resultsLimit: 10 }, { runId, what: 'Facebook posts', limit: keep.length * 10 + 10, cancel, capMs: 480000 }) : [];
      const pm = new Map();
      for (const x of posts || []) { const h = clean(x.pageName || fbHandle(x.facebookUrl || x.url || '') || ''); (pm.get(h) || pm.set(h, []).get(h)).push(fbPost(x)); }
      for (const { c, p } of keep) put(c, { platform: 'facebook', name: p.title || p.pageName, url: p.facebookUrl || p.pageUrl, bio: [p.intro, (p.about_me || {}).text].filter(Boolean).join(' · ').slice(0, 1500), followers: n(p.followers) ?? n(p.likes), likes_page: n(p.likes),
        category: (p.categories || []).join(', '), links: [p.website, ...(p.websites || [])].filter(Boolean), country: null, address: p.address || null, email: p.email || null, phone: p.phone || null, posts: pm.get(c.handle) || pm.get(clean(p.pageName)) || [], data_source: 'apify:facebook-pages-scraper + facebook-posts-scraper', measured_at: new Date().toISOString() });
    })().catch(e => say(`⚠ Facebook: ${e.message.slice(0, 160)}`)));
  }
  const tick = setInterval(() => say(`Measuring profiles — ${out.size} measured so far`), 20000);
  await Promise.all(jobs);
  clearInterval(tick);
  const measured = [...out.values()].filter(x => x.followers != null);
  db.saveCreators(measured.filter(x => !x._at));
  return { profiles: measured, reused, attempted: Object.fromEntries(['instagram', 'tiktok', 'youtube', 'facebook'].map(p => [p, Math.min(by(p).length, D.enrich[p])])) };
}

// Cross-check: our own crawler re-reads a sample of public pages and compares
// follower counts with what the Apify/API route measured.
async function crossCheck(profiles, dir, cancel) {
  const sample = [];
  for (const p of ['youtube', 'instagram', 'tiktok']) sample.push(...profiles.filter(x => x.platform === p).sort((a, b) => (b.followers || 0) - (a.followers || 0)).slice(0, p === 'youtube' ? 8 : 4).map(x => ({ platform: p, handle: x.platform === 'youtube' ? (x.channel_id || x.handle) : x.handle, id: x.id, followers: x.followers })));
  if (!sample.length) return { checked: 0, rows: [], stopped: {} };
  const r = await probe.profiles(sample.map(s => ({ platform: s.platform, handle: s.handle })), path.join(dir, 'crosscheck'), { cancel, selenium: true });
  const rows = [];
  for (const s of sample) {
    const got = (r.profiles || []).find(x => x.platform === s.platform && (x.handle === String(s.handle).toLowerCase() || x.channel_id === s.handle));
    if (!got || got.followers == null) continue;
    const diff = s.followers ? Math.abs(got.followers - s.followers) / s.followers : null;
    rows.push({ id: s.id, measured: s.followers, public_page: got.followers, diff_pct: diff == null ? null : Math.round(diff * 1000) / 10, agree: diff != null && diff <= 0.05 });
  }
  return { checked: rows.length, agree: rows.filter(x => x.agree).length, rows, stopped: r.stopped || {} };
}

module.exports = { setTopic, DEPTH, PRICE, basePlan, estimateCost, discover, enrich, crossCheck, handleFromUrl, tagify, discoveryScore, igProfile, ttPost, ttAuthor, fbHandle };
