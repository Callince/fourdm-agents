// Collection from connected accounts (lib/connect.js): the brand's own posts, the comments on them,
// tags and mentions by others, messages where the brand allowed it, and reviews with their stars.
// Everything lands in owned_items; scorecards read it for their window, and a background job keeps
// each account current so platforms that only return recent items (Google Play: the last week) are
// not lost between runs.
//
// People's names are never kept: reviewers, commenters and senders are stored as a one-way hash.
// Messages are private conversations with the brand: they are read only when the brand ticked
// "include messages", never printed in a report's appendix, and their text is shortened.
import { createHash } from 'node:crypto';
import { q, now, tx, getSetting, setSetting } from './db.js';
import { cred } from './llm.js';
import { detectLang, stripTags } from './text.js';
import { charge } from './ledger.js';
import { GRAPH, LI_VERSION, KINDS, accessToken, ascToken, asinOf } from './connect.js';
import { windsorCollect, METRIC_KINDS } from './windsor.js';
import { isLive } from './presence.js';

const anon = (s) => 'user:' + createHash('sha256').update('narrative:' + s).digest('hex').slice(0, 12);
const clip = (t, n = 1200) => stripTags(String(t || '')).replace(/\s+/g, ' ').trim().slice(0, n);
const STARS = { ONE: 1, TWO: 2, THREE: 3, FOUR: 4, FIVE: 5 };
const DAY = 86400e3;
// How often each kind of account is read in the background, in minutes. Paid ones (X reads, Apify) less often.
const EVERY = { youtube: 60, x: 360, play: 180, amazon: 1440, flipkart: 1440, nykaa: 1440, windsor: 60 };

async function get(url, headers = {}) {
  const r = await fetch(url, { headers, signal: AbortSignal.timeout(25000) });
  const text = await r.text(); let j = {}; try { j = JSON.parse(text); } catch {}
  if (!r.ok) { const e = new Error(j.error?.message || j.message || j.detail || j.errors?.[0]?.detail || `HTTP ${r.status}`); e.status = r.status; e.code = j.error?.code; throw e; }
  return j;
}
// Follow a platform's "next" links up to a page limit, stopping once items are older than `since`.
async function pages(first, headers, { max = 5, since = 0, items = (j) => j.data || [], next = (j) => j.paging?.next, time = (x) => Date.parse(x.created_time || x.timestamp) } = {}) {
  const out = []; let url = first;
  for (let i = 0; url && i < max; i++) {
    const j = await get(url, headers); const batch = items(j); out.push(...batch);
    if (!batch.length || (since && batch.every((x) => time(x) < since))) break;
    url = next(j);
  }
  return out;
}

// ---------- Meta: Facebook Pages and Instagram business accounts
async function facebook(c, since) {
  const v = GRAPH(), tk = '&access_token=' + encodeURIComponent(c.token); const base = `https://graph.facebook.com/${v}/${c.account}`;
  const s = Math.floor(since / 1000); const out = [];
  const posts = await pages(`${base}/posts?fields=id,message,created_time,permalink_url,shares,reactions.summary(total_count).limit(0),comments.summary(total_count).filter(stream).limit(50){id,message,created_time,like_count,from}&since=${s}&limit=25${tk}`);
  for (const p of posts) {
    const eng = (p.reactions?.summary?.total_count || 0) + 2 * (p.shares?.count || 0) + (p.comments?.summary?.total_count || 0);
    out.push({ id: 'fb:' + p.id, kind: 'post', platform: 'facebook', author: c.name, text: p.message, url: p.permalink_url, posted: Date.parse(p.created_time), engagement: eng });
    for (const m of p.comments?.data || []) if (m.from?.id !== c.account) out.push({ id: 'fbc:' + m.id, kind: 'comment', platform: 'facebook', parent: 'fb:' + p.id, author: anon(m.from?.id || m.id), text: m.message, url: p.permalink_url, posted: Date.parse(m.created_time), engagement: m.like_count || 0 });
  }
  // Tags and mentions of the Page by others, and Page recommendations (Facebook's reviews).
  const tagged = await pages(`${base}/tagged?fields=id,message,created_time,permalink_url,from&limit=50${tk}`, {}, { max: 3, since }).catch((e) => soft(c, e));
  for (const t of tagged) out.push({ id: 'fbt:' + t.id, kind: 'mention', platform: 'facebook', author: anon(t.from?.id || t.id), text: t.message, url: t.permalink_url, posted: Date.parse(t.created_time), engagement: 0 });
  const ratings = await pages(`${base}/ratings?fields=created_time,recommendation_type,review_text,rating,open_graph_story{id}&limit=50${tk}`, {}, { max: 3, since }).catch((e) => soft(c, e));
  for (const r of ratings) if (r.review_text) out.push({ id: 'fbr:' + (r.open_graph_story?.id || h(r.created_time + r.review_text)), kind: 'review', platform: 'facebook', author: anon(r.created_time + r.review_text.slice(0, 20)), text: r.review_text, posted: Date.parse(r.created_time), rating: r.rating || (r.recommendation_type === 'positive' ? 5 : r.recommendation_type === 'negative' ? 1 : null), engagement: 0 });
  if (c.options.messages) out.push(...(await metaMessages(c, 'messenger', c.account, since).catch((e) => soft(c, e))));
  return out;
}
async function instagram(c, since) {
  const v = GRAPH(), tk = '&access_token=' + encodeURIComponent(c.token); const base = `https://graph.facebook.com/${v}/${c.account}`; const out = [];
  const media = await pages(`${base}/media?fields=id,caption,timestamp,permalink,like_count,comments_count,comments.limit(50){id,text,timestamp,like_count,username}&limit=25${tk}`, {}, { since });
  for (const p of media) {
    const t = Date.parse(p.timestamp); if (t < since) continue;
    out.push({ id: 'ig:' + p.id, kind: 'post', platform: 'instagram', author: c.name, text: p.caption, url: p.permalink, posted: t, engagement: (p.like_count || 0) + (p.comments_count || 0) });
    for (const m of p.comments?.data || []) if ('@' + m.username !== c.name) out.push({ id: 'igc:' + m.id, kind: 'comment', platform: 'instagram', parent: 'ig:' + p.id, author: anon(m.username || m.id), text: m.text, url: p.permalink, posted: Date.parse(m.timestamp), engagement: m.like_count || 0 });
  }
  const tags = await pages(`${base}/tags?fields=id,caption,timestamp,permalink,username,like_count,comments_count&limit=50${tk}`, {}, { max: 3, since }).catch((e) => soft(c, e));
  for (const t of tags) out.push({ id: 'igt:' + t.id, kind: 'mention', platform: 'instagram', author: anon(t.username || t.id), text: t.caption, url: t.permalink, posted: Date.parse(t.timestamp), engagement: (t.like_count || 0) + (t.comments_count || 0) });
  if (c.options.messages && c.options.page) out.push(...(await metaMessages(c, 'instagram', c.account, since).catch((e) => soft(c, e))));
  return out;
}
// Conversations with the brand: only what customers wrote, never the brand's own replies.
async function metaMessages(c, platform, selfId, since) {
  const page = c.options.page || c.account;
  const convs = await pages(`https://graph.facebook.com/${GRAPH()}/${page}/conversations?platform=${platform}&fields=updated_time,messages.limit(25){id,message,created_time,from}&limit=25&access_token=${encodeURIComponent(c.token)}`, {}, { max: 3, since, time: (x) => Date.parse(x.updated_time) });
  const out = [];
  for (const cv of convs) for (const m of cv.messages?.data || []) {
    if (!m.message || m.from?.id === selfId || m.from?.id === page) continue;
    out.push({ id: (platform === 'instagram' ? 'igm:' : 'fbm:') + m.id, kind: 'dm', platform: platform === 'instagram' ? 'instagram' : 'facebook', parent: 'conv:' + cv.id, author: anon(m.from?.id || cv.id), text: clip(m.message, 500), posted: Date.parse(m.created_time), engagement: 0 });
  }
  return out;
}

// ---------- LinkedIn company pages
async function linkedin(c, since) {
  const H = { Authorization: 'Bearer ' + (await accessToken(c.grant_id)), 'LinkedIn-Version': LI_VERSION(), 'X-Restli-Protocol-Version': '2.0.0' };
  const posts = await pages(`https://api.linkedin.com/rest/posts?author=${encodeURIComponent(c.account)}&q=author&count=50&sortBy=LAST_MODIFIED`, H,
    { max: 3, since, items: (j) => j.elements || [], next: (j) => { const n = (j.paging?.links || []).find((l) => l.rel === 'next'); return n ? 'https://api.linkedin.com' + n.href : null; }, time: (x) => x.publishedAt || x.createdAt });
  const out = [];
  for (const p of posts) {
    const t = p.publishedAt || p.createdAt; if (t < since || p.lifecycleState === 'DRAFT') continue;
    const urn = p.id; const url = 'https://www.linkedin.com/feed/update/' + urn;
    const cm = await get(`https://api.linkedin.com/rest/socialActions/${encodeURIComponent(urn)}/comments?count=50`, H).catch(() => ({ elements: [] }));
    out.push({ id: 'li:' + urn, kind: 'post', platform: 'linkedin', author: c.name, text: p.commentary, url, posted: t, engagement: cm.paging?.total ?? (cm.elements || []).length });
    for (const m of cm.elements || []) if (m.actor !== c.account) out.push({ id: 'lic:' + (m.id || m.$URN || h(urn + m.created?.time)), kind: 'comment', platform: 'linkedin', parent: 'li:' + urn, author: anon(m.actor || m.id), text: m.message?.text, url, posted: m.created?.time || t, engagement: m.likesSummary?.totalLikes || 0 });
  }
  return out;
}

// ---------- X: the brand's posts, mentions of it, and (if allowed) direct messages. Reads are capped.
async function xAccount(c, since) {
  const month = new Date().toISOString().slice(0, 7); const cap = getSetting('x_monthly_cap', 100000);
  let used = getSetting('x_reads:' + month, 0);
  if (used >= cap) throw new Error('The X monthly read cap is reached; raise it in Settings to keep reading this account.');
  const H = { Authorization: 'Bearer ' + (await accessToken(c.grant_id)) }; const start = new Date(Math.max(since, now() - 7 * DAY + 60e3)).toISOString();
  const out = []; const B = 'https://api.x.com/2';
  const read = async (path, fn) => {
    let token = '';
    for (let i = 0; i < 3 && used < cap; i++) {
      const j = await get(`${B}${path}${path.includes('?') ? '&' : '?'}max_results=${Math.max(10, Math.min(100, cap - used))}${token ? '&pagination_token=' + token : ''}`, H);
      const n = (j.data || []).length; used += n; fn(j); token = j.meta?.next_token; if (!token || !n) break;
    }
  };
  await read(`/users/${c.account}/tweets?exclude=retweets&start_time=${start}&tweet.fields=created_at,public_metrics,lang`, (j) => {
    for (const t of j.data || []) { const m = t.public_metrics || {}; out.push({ id: 'x:' + t.id, kind: 'post', platform: 'x', author: c.name, text: t.text, url: `https://x.com/${c.options.username}/status/${t.id}`, posted: Date.parse(t.created_at), engagement: (m.like_count || 0) + 2 * (m.retweet_count || 0) + (m.reply_count || 0), lang: t.lang }); }
  });
  await read(`/users/${c.account}/mentions?start_time=${start}&tweet.fields=created_at,public_metrics,lang,author_id&expansions=author_id&user.fields=username,public_metrics`, (j) => {
    const users = new Map((j.includes?.users || []).map((u) => [u.id, u]));
    for (const t of j.data || []) { const u = users.get(t.author_id) || {}; const big = (u.public_metrics?.followers_count || 0) >= 10000; const m = t.public_metrics || {};
      out.push({ id: 'x:' + t.id, kind: 'mention', platform: 'x', author: big ? '@' + u.username : anon(t.author_id), text: t.text, url: big ? `https://x.com/${u.username}/status/${t.id}` : null, posted: Date.parse(t.created_at), engagement: (m.like_count || 0) + 2 * (m.retweet_count || 0) + (m.reply_count || 0), lang: t.lang }); }
  });
  if (c.options.messages) await read('/dm_events?event_types=MessageCreate&dm_event.fields=created_at,sender_id,text,dm_conversation_id', (j) => {
    for (const d of j.data || []) if (d.sender_id !== c.account && Date.parse(d.created_at) >= since) out.push({ id: 'xdm:' + d.id, kind: 'dm', platform: 'x', parent: 'conv:' + d.dm_conversation_id, author: anon(d.sender_id), text: clip(d.text, 500), posted: Date.parse(d.created_at), engagement: 0 });
  }).catch((e) => soft(c, e));
  setSetting('x_reads:' + month, used); charge('x', 'own account', { units: out.length });
  return out;
}

// ---------- YouTube: the channel's recent videos and their comments (public, through the YouTube access set)
async function youtube(c, since) {
  const { ytFetch } = await import('./youtube-auth.js');
  const yj = async (u) => { const r = await ytFetch(u); const j = await r.json().catch(() => ({})); if (!r.ok) throw new Error('YouTube: ' + (j.error?.message || 'HTTP ' + r.status)); return j; };
  const uploads = c.options.uploads || 'UU' + c.account.slice(2);
  const list = (await yj(`https://www.googleapis.com/youtube/v3/playlistItems?part=snippet,contentDetails&maxResults=25&playlistId=${uploads}`)).items || [];
  const vids = list.map((i) => ({ id: i.contentDetails.videoId, title: i.snippet.title, desc: i.snippet.description, at: Date.parse(i.contentDetails.videoPublishedAt || i.snippet.publishedAt) })).filter((v) => v.at >= since - 30 * DAY);
  if (!vids.length) return [];
  const stats = new Map(((await yj(`https://www.googleapis.com/youtube/v3/videos?part=statistics&id=${vids.map((v) => v.id).join(',')}`)).items || []).map((v) => [v.id, v.statistics]));
  const out = [];
  for (const v of vids.slice(0, 12)) {
    const s = stats.get(v.id) || {};
    if (v.at >= since) out.push({ id: 'ytv:' + v.id, kind: 'post', platform: 'youtube', author: c.name, text: [v.title, clip(v.desc, 600)].filter(Boolean).join('. '), url: 'https://www.youtube.com/watch?v=' + v.id, posted: v.at, engagement: +(s.likeCount || 0) + +(s.commentCount || 0), extra: { views: +(s.viewCount || 0) } });
    if (!+(s.commentCount || 0)) continue;
    const cm = await yj(`https://www.googleapis.com/youtube/v3/commentThreads?part=snippet&maxResults=100&order=time&textFormat=plainText&videoId=${v.id}`).catch(() => ({ items: [] }));
    for (const t of cm.items || []) { const x = t.snippet.topLevelComment.snippet; const at = Date.parse(x.publishedAt);
      if (at >= since && x.authorChannelId?.value !== c.account) out.push({ id: 'ytc:' + t.id, kind: 'comment', platform: 'youtube', parent: 'ytv:' + v.id, author: anon(x.authorChannelId?.value || t.id), text: x.textDisplay, url: 'https://www.youtube.com/watch?v=' + v.id, posted: at, engagement: (x.likeCount || 0) + (t.snippet.totalReplyCount || 0) }); }
  }
  return out;
}

// ---------- Reviews: Google Business Profile, Google Play, App Store
async function gbp(c, since) {
  const H = { Authorization: 'Bearer ' + (await accessToken(c.grant_id)) }; const out = [];
  const rs = await pages(`https://mybusiness.googleapis.com/v4/${c.account}/reviews?pageSize=50&orderBy=updateTime%20desc`, H,
    { max: 6, since, items: (j) => j.reviews || [], next: (j) => (j.nextPageToken ? `https://mybusiness.googleapis.com/v4/${c.account}/reviews?pageSize=50&orderBy=updateTime%20desc&pageToken=${j.nextPageToken}` : null), time: (x) => Date.parse(x.updateTime || x.createTime) });
  for (const r of rs) {
    const t = Date.parse(r.createTime); if (t < since) continue;
    out.push({ id: 'gbp:' + r.reviewId, kind: 'review', platform: 'google reviews', author: anon(r.reviewer?.displayName || r.reviewId), text: r.comment || '', posted: t, rating: STARS[r.starRating] || null, place: c.options.place || null, engagement: 0,
      extra: { replied: !!r.reviewReply?.comment, location: c.name } });
  }
  return out;
}
async function play(c, since) {
  const H = { Authorization: 'Bearer ' + (await accessToken(c.grant_id)) }; const out = []; let token = '';
  for (let i = 0; i < 5; i++) {
    const j = await get(`https://androidpublisher.googleapis.com/androidpublisher/v3/applications/${c.account}/reviews?maxResults=100${token ? '&token=' + token : ''}`, H);
    for (const r of j.reviews || []) { const u = r.comments?.find((x) => x.userComment)?.userComment; if (!u) continue; const t = (+u.lastModified?.seconds || 0) * 1000; if (t < since) continue;
      out.push({ id: 'gp:' + r.reviewId, kind: 'review', platform: 'google play', author: anon(r.authorName || r.reviewId), text: u.text, posted: t, rating: u.starRating || null, lang: (u.reviewerLanguage || '').split(/[-_]/)[0] || null, engagement: u.thumbsUpCount || 0,
        extra: { version: u.appVersionName || null, device: u.device || null, replied: !!r.comments?.find((x) => x.developerComment) } }); }
    token = j.tokenPagination?.nextPageToken; if (!token) break;
  }
  return out;
}
async function appstore(c, since) {
  const H = { Authorization: 'Bearer ' + ascToken() }; const out = [];
  let url = `https://api.appstoreconnect.apple.com/v1/apps/${c.account}/customerReviews?sort=-createdDate&limit=200`;
  for (let i = 0; url && i < 5; i++) {
    const j = await get(url, H); let older = false;
    for (const r of j.data || []) { const a = r.attributes || {}; const t = Date.parse(a.createdDate); if (t < since) { older = true; continue; }
      out.push({ id: 'as:' + r.id, kind: 'review', platform: 'app store', author: anon(a.reviewerNickname || r.id), text: [a.title, a.body].filter(Boolean).join('. '), posted: t, rating: a.rating || null, engagement: 0, extra: { territory: a.territory || null } }); }
    url = older ? null : j.links?.next || null;
  }
  return out;
}

// ---------- Marketplaces through Apify. Field names differ by collector, so each review is read by any of them.
const pick = (o, ...ks) => { for (const k of ks) { const v = k.split('.').reduce((x, p) => (x == null ? x : x[p]), o); if (v != null && v !== '') return v; } return null; };
export function parseWhen(v) {
  if (v == null || v === '') return null;
  if (typeof v === 'number') return v < 1e12 ? v * 1000 : v;
  const s = String(v).replace(/^.*?\bon\s+(?=\d{1,2}\s+\w+\s+\d{4})/i, '').replace(/^Reviewed in [^,]+?(?: on)?\s+/i, '').trim();
  // A date with no time ("1 November 2026") is read at noon in India, so it stays on its own day in any time zone.
  const dayOnly = /^\d{1,2}\s+[A-Za-z]+,?\s+\d{4}$|^[A-Za-z]+\s+\d{1,2},?\s+\d{4}$|^\d{4}-\d{2}-\d{2}$/.test(s);
  const t = Date.parse(dayOnly ? (/^\d{4}-/.test(s) ? s + 'T12:00:00+05:30' : s + ' 12:00 GMT+0530') : s); if (Number.isFinite(t)) return t;
  const m = s.match(/(\d+)\s+(day|week|month|year)s?\s+ago/i);
  if (m) return now() - +m[1] * { day: 1, week: 7, month: 30, year: 365 }[m[2].toLowerCase()] * DAY;
  return null;
}
export function reviewFromItem(kind, x) {
  const body = pick(x, 'text', 'reviewText', 'review', 'reviewDescription', 'body', 'content', 'description', 'comment', 'reviewBody', 'review_text');
  const title = pick(x, 'title', 'reviewTitle', 'review_title', 'heading');
  // Nykaa's collector mixes product rows with review rows; a review has stars and words of its own.
  const ratingRaw = pick(x, 'rating', 'stars', 'reviewRating', 'ratingScore', 'starRating', 'star_rating', 'rating_value', 'reviewStars');
  const rating = ratingRaw == null ? null : Number(String(ratingRaw).match(/[\d.]+/)?.[0]);
  if (!body && !title) return null;
  if (kind === 'nykaa' && (x.mrp != null || x.price != null) && !pick(x, 'reviewId', 'review_id', 'reviewText')) return null;
  const text = [title, body].filter(Boolean).map(String).filter((s, i, a) => a.indexOf(s) === i).join('. ');
  const posted = parseWhen(pick(x, 'date', 'reviewDate', 'reviewedAt', 'createdAt', 'created_at', 'date_created', 'publishedAt', 'reviewedIn', 'time'));
  const who = pick(x, 'userName', 'author', 'reviewer', 'reviewerName', 'name', 'user', 'customerName', 'profileName');
  const rid = pick(x, 'reviewId', 'review_id', 'id', 'reviewID');
  const product = pick(x, 'productTitle', 'productName', 'product.name', 'product_name', 'asin', 'productId', 'productUrl', 'url');
  return { id: kind.slice(0, 2) + ':' + (rid || h(text + posted)), kind: 'review', platform: kind, author: anon((typeof who === 'object' ? JSON.stringify(who) : who) || text.slice(0, 40)), text: clip(text, 1500), url: pick(x, 'reviewUrl', 'url', 'productUrl'),
    posted, rating: Number.isFinite(rating) && rating > 0 && rating <= 5 ? rating : null, engagement: Number(pick(x, 'numberOfHelpful', 'helpfulVotes', 'helpful', 'likes', 'helpfulCount', 'upvotes') || 0) || 0,
    extra: { product: product ? String(product).slice(0, 120) : null, verified: !!pick(x, 'verified', 'isVerified', 'verifiedPurchase', 'certifiedBuyer', 'certified_buyer') } };
}
async function marketplace(c) {
  const { runActor } = await import('./apify.js');
  const P = c.options.products || []; const max = c.options.max || 100;
  const input = c.kind === 'amazon'
    ? { input: P.map(asinOf).filter(Boolean).map((asin) => ({ asin, domainCode: 'in', sortBy: 'recent', maxPages: Math.max(1, Math.ceil(max / P.length / 10)), reviewerType: 'all_reviews', formatType: 'current_format', mediaType: 'all_contents' })) }
    : c.kind === 'flipkart' ? { startUrls: P, results_wanted: max, max_pages: Math.max(1, Math.ceil(max / 30) + 1) }
    : { productIds: P.filter((p) => /^\d+$/.test(p)), startUrls: P.filter((p) => !/^\d+$/.test(p)), includeReviews: true, maxReviewsPerProduct: Math.max(1, Math.ceil(max / P.length)), reviewsSort: 'newest', maxItemsPerSearch: P.length, maxItems: P.length };
  const { items } = await runActor(KINDS[c.kind].actor, input, { maxItems: max + (c.kind === 'nykaa' ? P.length : 0) });
  return items.map((x) => reviewFromItem(c.kind, x)).filter(Boolean);
}

const COLLECT = { facebook, instagram, linkedin, x: xAccount, youtube, gbp, play, appstore, amazon: marketplace, flipkart: marketplace, nykaa: marketplace };
// A sub-read that fails (a permission not granted) is noted, not fatal: the rest of the account still lands.
function soft(c, e) { (c.soft ||= []).push(e.message); return []; }
const h = (s) => createHash('sha1').update(String(s)).digest('hex').slice(0, 14);

// ---------- Sync
const busy = new Map();
export function syncConnection(id, { since = null } = {}) {
  if (busy.has(id)) return busy.get(id);
  const p = (async () => {
    const c = q('SELECT * FROM connections WHERE id=?').get(id); if (!c) throw new Error('No such connection');
    c.options = JSON.parse(c.options || '{}');
    if (c.status === 'disconnected') throw new Error('This account was disconnected. Sign in again.');
    const from = since ?? (c.last_sync ? c.last_sync - 2 * 3600e3 : now() - 30 * DAY);
    try {
      const items = (await (c.provider === 'windsor' ? windsorCollect : COLLECT[c.kind])(c, from)).filter((x) => x.id && (x.text || x.rating));
      const ins = q(`INSERT INTO owned_items(id,connection_id,kind,platform,parent,author,text,url,posted,rating,engagement,lang,place,extra,collected) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
        ON CONFLICT(id) DO UPDATE SET text=excluded.text, engagement=MAX(owned_items.engagement, excluded.engagement), rating=COALESCE(excluded.rating, owned_items.rating), extra=excluded.extra`);
      let added = 0; const had = new Set(q('SELECT id FROM owned_items WHERE connection_id=?').all(id).map((r) => r.id));
      tx(() => { for (const x of items) { const text = clip(x.text, x.kind === 'dm' ? 500 : 1500); if (!had.has(x.id)) added++;
        ins.run(x.id, id, x.kind, x.platform, x.parent || null, x.author || null, text, x.url || null, Number.isFinite(x.posted) ? x.posted : null, x.rating ?? null, x.engagement || 0, x.lang || detectLang(text), x.place || null, x.extra ? JSON.stringify(x.extra) : null, now()); } });
      const note = c.soft?.length ? 'Some parts were not readable: ' + [...new Set(c.soft)].slice(0, 2).join('; ') : null;
      q("UPDATE connections SET last_sync=?, last_error=?, status='active' WHERE id=?").run(now(), note, id);
      return { added, read: items.length, note };
    } catch (e) {
      // Meta 190, HTTP 401: the sign-in is no longer valid.
      // A Windsor 401 is the workspace key, not this account's sign-in: it is fixed once, in Settings.
      const expired = c.provider !== 'windsor' && (e.code === 190 || e.status === 401);
      q('UPDATE connections SET last_error=?, status=? WHERE id=?').run((expired ? 'Sign-in no longer valid: ' : '') + e.message.slice(0, 300), expired ? 'expired' : c.status, id);
      throw e;
    }
  })().finally(() => busy.delete(id));
  busy.set(id, p); return p;
}
const paid = (c) => ['amazon', 'flipkart', 'nykaa'].includes(c.kind);
export async function syncDue() {
  for (const c of q("SELECT * FROM connections WHERE status='active'").all()) {
    if (!isLive()) return; // the app was closed: the rest wait until it is opened again
    const o = JSON.parse(c.options || '{}'); if (o.paused || (paid(c) && !o.auto) || METRIC_KINDS.includes(c.kind)) continue;
    if (c.last_sync && now() - c.last_sync < (EVERY[c.provider === 'windsor' ? 'windsor' : c.kind] || 30) * 60e3) continue;
    await syncConnection(c.id).catch(() => {});
  }
}
// Run every 10 minutes by server.js through lib/presence.js: only while the app is open.
export const SYNC_EVERY = 10 * 60e3;

// ---------- Scorecards
// The accounts a scorecard reads: the ones picked for it, else every account whose brand label (or name)
// is the subject's name or contains it as whole words: "Komaki" picks "Komaki Dealership", not "Komakix".
const words = (s) => ' ' + String(s || '').toLowerCase().replace(/^@/, '').replace(/[^a-z0-9]+/g, ' ').trim() + ' ';
export function labelMatches(label, names) {
  const L = words(label); if (L.trim().length < 2) return false;
  return names.some((n) => { const N = words(n).trim(); return N.length >= 3 && L.includes(' ' + N + ' '); });
}
export function connectionsFor(sc, names) {
  if (Array.isArray(sc.data?.connections)) return sc.data.connections;
  return q("SELECT id, brand, name FROM connections WHERE status!='disconnected'").all().filter((c) => labelMatches(c.brand, names) || labelMatches(c.name, names)).map((c) => c.id);
}
// Bring each account up to the scorecard's window before it is read (paid listings only when linked).
// Search Console and GA4 are numbers read for the window (firstParty in lib/windsor.js), not items to collect.
export async function syncForScorecard(all, W, setStage) {
  const ids = all.filter((id) => !METRIC_KINDS.includes(q('SELECT kind FROM connections WHERE id=?').get(id)?.kind));
  if (!ids.length) return setStage('owned', { state: 'skipped', note: 'No connected accounts or review listings for this subject' });
  setStage('owned', { state: 'running', total: ids.length, done: 0 });
  let done = 0; const errs = [];
  await Promise.all(ids.map((id) => Promise.race([syncConnection(id, { since: W.from }), new Promise((_, no) => setTimeout(() => no(new Error('took longer than 4 minutes')), 4 * 60e3))])
    .catch((e) => { const c = q('SELECT name FROM connections WHERE id=?').get(id); errs.push(`${c?.name || id}: ${e.message}`); })
    .finally(() => setStage('owned', { state: 'running', total: ids.length, done: ++done }))));
  setStage('owned', { state: errs.length === ids.length ? 'failed' : 'done', total: ids.length, done: ids.length - errs.length, note: errs.length ? errs.slice(0, 3).join('; ') : null });
}
const PLATFORM_NAME = { facebook: 'Facebook', instagram: 'Instagram', linkedin: 'LinkedIn', x: 'X', youtube: 'YouTube', 'google reviews': 'Google reviews', 'google play': 'Google Play', 'app store': 'App Store', amazon: 'Amazon', flipkart: 'Flipkart', nykaa: 'Nykaa' };
// Each item as a scorecard mention: own posts are owned media; comments, tags, messages and reviews are what people said.
export function ownedMentions(ids, W) {
  if (!ids.length) return [];
  const conns = new Map(q(`SELECT id, kind, name, provider FROM connections WHERE id IN (${ids.map(() => '?').join(',')})`).all(...ids).map((c) => [c.id, c]));
  const rows = q(`SELECT * FROM owned_items WHERE connection_id IN (${ids.map(() => '?').join(',')}) AND posted BETWEEN ? AND ?`).all(...ids, W.from, W.to ?? now());
  const title = new Map(rows.filter((r) => r.kind === 'post').map((r) => [r.id, r.text]));
  return rows.map((r) => {
    const c = conns.get(r.connection_id) || {}; const extra = JSON.parse(r.extra || '{}');
    const P = PLATFORM_NAME[r.platform] || r.platform;
    const base = { id: 'own:' + r.id, url: r.url, posted: r.posted, text: r.text, lang: r.lang, reach: r.engagement || 0, city: r.place || null, tagged: 0, kind: r.kind, via: c.provider };
    if (r.kind === 'post') return { ...base, channel: 'owned social', media: 'owned', platform: P + ' (own account)', outlet: c.name, segment: 'Brand & PR', credibility: 0.6, extra: { ...extra, account: c.name } };
    if (r.kind === 'review') {
      const s = r.rating ? (r.rating - 3) / 2 : null;
      return { ...base, channel: 'reviews', media: 'shared', platform: P, outlet: extra.location || extra.product || c.name, segment: 'Customers', credibility: extra.verified ? 0.6 : 0.5,
        sentiment: s ?? undefined, stance: s == null ? undefined : s > 0.2 ? 'favourable' : s < -0.2 ? 'critical' : 'neutral', extra: { ...extra, rating: r.rating, account: c.name } };
    }
    if (r.kind === 'dm') return { ...base, channel: 'messages', media: 'shared', platform: P + ' messages', outlet: c.name, segment: 'Customers', reach: 0, credibility: 0.5, extra: { private: true, account: c.name } };
    return { ...base, channel: r.kind === 'comment' ? 'comments' : 'social', media: 'shared', platform: P, outlet: r.kind === 'mention' && r.author?.startsWith('@') ? r.author : '', segment: 'Public (people)', credibility: 0.45,
      under: r.parent ? String(title.get(r.parent) || '').slice(0, 160) : null, extra: { ...extra, account: c.name, kind: r.kind } };
  });
}
// Star ratings per platform for a scorecard's accounts, for the dashboard.
export function ratingsFor(ids, W) {
  if (!ids.length) return [];
  return q(`SELECT platform, COUNT(*) n, AVG(rating) avg, SUM(rating<=2) low, SUM(rating>=4) high FROM owned_items WHERE kind='review' AND rating IS NOT NULL AND connection_id IN (${ids.map(() => '?').join(',')}) AND posted BETWEEN ? AND ? GROUP BY platform ORDER BY n DESC`)
    .all(...ids, W.from, W.to ?? now()).map((r) => ({ platform: PLATFORM_NAME[r.platform] || r.platform, n: r.n, avg: +r.avg.toFixed(2), low: r.low / r.n, high: r.high / r.n }));
}
