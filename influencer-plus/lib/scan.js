// CONTENT SCAN — a platform-specific analyst reads each shortlisted creator's
// real recent posts (captions, hashtags, tags, numbers) and a sample of real
// audience comments, and writes the synopsis: audience profile, content
// categories, class of page, content quality, sentiment, brands endorsed and
// the fit with this brand and the content proposed.
//
// Code keeps the model honest:
//   • a brand counts as "endorsed" only if its name appears in that creator's
//     own posts (the cited post), else it is dropped;
//   • sentiment is COUNTED from the model's per-comment labels (P/N/U), one
//     label per real comment — not a free-text impression;
//   • sentences quoting numbers the evidence does not contain are removed;
//   • scores are clamped and the correlation score is a stated formula.
const C = require('./connectors');
const models = require('./models');
const llm = require('./llm');
const db = require('../db');

const CLASSES = ['Premium / aspirational', 'Expert / educational', 'Entertainment / humour', 'Lifestyle / everyday', 'Community / local', 'Niche enthusiast', 'Reviews / deals', 'News / commentary', 'Celebrity / public figure', 'Brand / business page'];
const LENS = {
  instagram: 'Instagram: judge visual storytelling from the captions and formats (reels vs carousels vs photos), how much the creator talks WITH the audience, caption depth, aspirational vs relatable positioning, how sponsored posts are integrated (disclosed, native, or a hard sell), and whether reels reach beyond followers (views vs followers).',
  youtube: 'YouTube: judge long-form depth and expertise from titles and descriptions, how integrations are made (dedicated video, mid-roll mention, links in description), whether the audience comes for the creator or the topic, the Shorts vs long-form mix, and whether views are steady across videos (a loyal audience) or carried by a few hits.',
  tiktok: 'TikTok: judge hooks and trend fluency from captions and hashtags, how native and authentic branded content looks, comment culture, whether reach comes from the For You page (views ≫ followers) or from followers, and the creator\'s risk of trend-chasing that dilutes a brand message.',
  facebook: 'Facebook: judge the page as a community — share-driven reach, video vs link posts, the age profile Facebook skews to in the market, local/community relevance, and whether engagement is conversation or passive reactions.'
};

function numbersGuard(text, evidence) {
  const nums = new Set((evidence.match(/\d[\d,.]*/g) || []).map(x => x.replace(/[,.]+$/, '').replace(/,/g, '')));
  return String(text || '').split(/(?<=[.!?])\s+/).filter(s => (s.match(/\d[\d,.]*/g) || []).every(x => { const v = x.replace(/[,.]+$/, '').replace(/,/g, ''); return nums.has(v) || Number(v) <= 12 || /^(19|20)\d\d$/.test(v); })).join(' ');
}
const clamp = (v, lo = 0, hi = 100) => { const x = Number(v); return Number.isFinite(x) ? Math.max(lo, Math.min(hi, Math.round(x))) : null; };

/* ---------------- comment samples (real audience voice) ---------------- */
async function comments(list, { runId, cancel, say, perPost = 12, posts = 2 }) {
  const out = new Map();
  const av = C.available();
  const pick = c => (c.posts || []).filter(p => p.url && (p.comments || 0) > 0).sort((a, b) => (b.comments || 0) - (a.comments || 0)).slice(0, posts);
  const jobs = [];
  const yt = list.filter(c => c.platform === 'youtube');
  if (yt.length && av.youtube) jobs.push(Promise.all(yt.map(async c => { const vids = pick(c); const cs = []; for (const v of vids) cs.push(...(await C.youtube.comments(v.id, perPost)).slice(0, perPost)); if (cs.length) out.set(c.id, cs); })).catch(e => say(`⚠ YouTube comments: ${e.message}`)));
  const ig = list.filter(c => c.platform === 'instagram');
  if (ig.length && av.apify) {
    const urls = ig.flatMap(c => pick(c).map(p => ({ c, url: p.url.replace(/\/reel\//, '/p/') })));
    if (urls.length) jobs.push(C.apifyRun('apify/instagram-scraper', { directUrls: urls.map(u => u.url), resultsType: 'comments', resultsLimit: perPost }, { runId, what: 'Instagram comments (sample)', limit: urls.length * perPost + 20, cancel, capMs: 420000 })
      .then(rows => { for (const r of rows || []) { const post = String(r.postUrl || r.inputUrl || '').replace(/\/reel\//, '/p/'); const u = urls.find(x => post && (post.includes(x.url.split('/p/')[1] || '@@') || x.url === post)); if (!u || !r.text) continue; (out.get(u.c.id) || out.set(u.c.id, []).get(u.c.id)).push(String(r.text).slice(0, 300)); } })
      .catch(e => say(`⚠ Instagram comments: ${e.message.slice(0, 140)}`)));
  }
  const tt = list.filter(c => c.platform === 'tiktok');
  if (tt.length && av.apify) {
    const urls = tt.flatMap(c => pick(c).map(p => ({ c, url: p.url })));
    if (urls.length) jobs.push(C.apifyRun('clockworks/tiktok-comments-scraper', { postURLs: urls.map(u => u.url), commentsPerPost: perPost, maxRepliesPerComment: 0 }, { runId, what: 'TikTok comments (sample)', limit: urls.length * perPost + 20, cancel, capMs: 420000 })
      .then(rows => { for (const r of rows || []) { const u = urls.find(x => (r.videoWebUrl || r.submittedVideoUrl || '').includes(x.url.split('/video/')[1] || '@@')); if (!u || !r.text) continue; (out.get(u.c.id) || out.set(u.c.id, []).get(u.c.id)).push(String(r.text).slice(0, 300)); } })
      .catch(e => say(`⚠ TikTok comments: ${e.message.slice(0, 140)}`)));
  }
  await Promise.all(jobs);
  return out;
}

/* ---------------- evidence pack per creator ---------------- */
function evidence(c, cmts) {
  const m = c.metrics || {};
  return {
    id: c.id, platform: c.platform, handle: c.handle, name: c.name, followers: c.followers, verified: c.verified || false, bio: String(c.bio || '').slice(0, 600), category: c.category || null, country_on_profile: c.country || null,
    tier: c.tier, engagement_rate_pct: m.er != null ? Math.round(m.er * 10000) / 100 : null, median_views: m.median_views, posts_per_30_days: m.posts_30d, sponsored_posts_of_recent: `${m.sponsored_posts}/${m.posts_used}`,
    accounts_tagged_in_sponsored_posts: (m.brands_tagged || []).map(b => b.name), competitor_mentions: m.competitor_mentions.map(x => `${x.competitor}: ${x.posts} post(s)${x.sponsored ? `, ${x.sponsored} sponsored` : ''}`), geo_evidence: c.geo.evidence, state: c.geo.state || null, city: c.geo.city || null,
    posts: (c.posts || []).slice(0, 10).map((p, i) => ({ i, type: p.type, date: (p.timestamp || '').slice(0, 10), caption: String(p.caption || '').slice(0, 320), hashtags: (p.hashtags || []).slice(0, 10), tagged: [...new Set([...(p.mentions || []), ...(p.tagged || [])])].slice(0, 8), likes: p.likes, comments: p.comments, views: p.views, sponsored: p.sponsored === true || undefined, location: p.location || undefined })),
    audience_comments: (cmts || []).slice(0, 24).map((t, i) => `${i}: ${t.replace(/\s+/g, ' ').slice(0, 200)}`)
  };
}

async function scanBatch(platform, batch, brief, ctx, cmtMap, runId) {
  const assign = models.assignment()[`scan_${platform}`];
  const packs = batch.map(c => evidence(c, cmtMap.get(c.id)));
  const evText = JSON.stringify(packs);
  const sys = `You are a senior influencer-marketing analyst for ${platform}. ${LENS[platform]} You read ONLY the evidence given — real recent posts, real numbers and real audience comments — and you never invent facts, numbers or brand deals. If evidence is thin, say so and score conservatively. JSON only.`;
  const user = `BRAND: ${brief.brand} · CATEGORY: ${brief.category} · MARKETS: ${(brief.geos || []).join(', ')} · OBJECTIVE: ${brief.objective}
COMPETITORS: ${(brief.competitors || []).map(c => c.name).join(', ') || 'none given'}
CAMPAIGN CONTEXT: ${String(ctx.summary || brief.brief || '').slice(0, 1200)}
PROPOSED CONTENT / THEMES: ${(ctx.themes || []).join(', ')}${ctx.content ? ' · ' + String(ctx.content).slice(0, 400) : ''}
MUST AVOID: ${(ctx.avoid || []).join(', ') || 'nothing stated'}

CREATORS (evidence): ${evText}

For EVERY creator return one object, in this exact JSON shape:
{"creators":[{"id":"<id as given>",
 "synopsis":"2-3 sentences a brand manager can read in 10 seconds: who they are, what they post, who watches",
 "audience":{"profile":"who the audience is","age_band":"e.g. 18-24 / 25-34 / mixed / unclear","gender_skew":"female / male / balanced / unclear","geography":"where the audience appears to be, from the evidence","interests":["…"],"evidence":["short quotes or facts from the posts/comments that support this"]},
 "content_categories":["2-4 categories"],
 "page_class":"one of: ${CLASSES.join(' | ')}",
 "content_quality":{"score":0-100,"production":0-100,"storytelling":0-100,"consistency":0-100,"originality":0-100,"note":"one line"},
 "tone":"one line",
 "comment_labels":"one character per audience comment in order: P positive, N negative, U neutral/irrelevant (empty string if no comments)",
 "sentiment_note":"what the comments show (or 'no comments sampled')",
 "brands_endorsed":[{"brand":"brand name exactly as written in the post","post":<post index i>,"type":"paid|gifted|affiliate|organic mention"}],
 "brand_fit":{"score":0-100,"why":"why this creator does / does not suit ${brief.brand} and this campaign","risks":["…"],"content_ideas":["2-3 concrete content ideas for ${brief.brand} in this creator's own style"]},
 "safety_flags":["controversy, adult, political, competitor-exclusive, fake-engagement signs… or empty"],
 "primary_language":"…"}]}`;
  const r = await llm.runAgent(`scan_${platform}`, assign, sys, user, { maxTokens: 1700 * batch.length + 800, effort: 'low', timeoutMs: 240000, temperature: 0 });
  // Match answers to creators by id, then by handle, then by position — models
  // sometimes echo "@handle" or drop the platform prefix, which silently lost creators.
  const list = (r.data || {}).creators || [];
  const got = new Map();
  const norm = v => String(v || '').toLowerCase().replace(/^(instagram|youtube|tiktok|facebook):/, '').replace(/^@/, '').trim();
  for (const x of list) {
    const c = batch.find(b => b.id === x.id) || batch.find(b => norm(b.id) === norm(x.id) || b.handle.toLowerCase() === norm(x.id) || b.handle.toLowerCase() === norm(x.handle));
    if (c && !got.has(c.id)) got.set(c.id, x);
  }
  if (got.size < batch.length && list.length === batch.length) batch.forEach((b, i) => { if (!got.has(b.id) && ![...got.values()].includes(list[i])) got.set(b.id, list[i]); });
  db.saveAgent(runId, { agent: `scan_${platform}_${batch[0].handle}`.slice(0, 80), provider: r.provider, model: r.model, status: 'done', ms: r.ms || 0, cost_usd: r.cost || 0, output: { ids: batch.map(b => b.id) } });
  return { got, evText, meta: { model: r.model, provider: r.provider, cost: r.cost || 0, cached: !!r.cached, failover: r.failover || null } };
}

function verify(c, x, evText, cmts) {
  if (!x) return null;
  const allText = (c.posts || []).map(p => `${p.caption || ''} ${(p.mentions || []).join(' ')} ${(p.tagged || []).join(' ')} ${(p.hashtags || []).join(' ')}`).join(' \n ').toLowerCase();
  const norm = s => String(s || '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');
  const brands = (x.brands_endorsed || []).filter(b => b && b.brand && norm(b.brand).length >= 2 && norm(allText).includes(norm(b.brand)))
    .map(b => ({ brand: String(b.brand).slice(0, 60), type: ['paid', 'gifted', 'affiliate', 'organic mention'].includes(b.type) ? b.type : 'organic mention', post: Number.isInteger(b.post) && c.posts[b.post] ? c.posts[b.post].url : null }));
  const dropped = (x.brands_endorsed || []).length - brands.length;
  const labels = String(x.comment_labels || '').toUpperCase().replace(/[^PNU]/g, '').slice(0, (cmts || []).length);
  const cnt = k => labels.split('').filter(l => l === k).length;
  const sentiment = labels.length >= 5 ? { positive: Math.round(100 * cnt('P') / labels.length), negative: Math.round(100 * cnt('N') / labels.length), neutral: Math.round(100 * cnt('U') / labels.length), comments: labels.length,
    score: Math.round(50 + 50 * (cnt('P') - cnt('N')) / labels.length), note: numbersGuard(x.sentiment_note, evText) } : { comments: labels.length, score: null, note: (cmts || []).length ? 'too few comments labelled to measure' : 'no comments sampled' };
  const q = x.content_quality || {};
  return {
    synopsis: numbersGuard(x.synopsis, evText), audience: { ...(x.audience || {}), interests: ((x.audience || {}).interests || []).slice(0, 8), evidence: ((x.audience || {}).evidence || []).slice(0, 5) },
    categories: (x.content_categories || []).slice(0, 5), page_class: CLASSES.includes(x.page_class) ? x.page_class : (CLASSES.find(k => k.split(' ')[0] === String(x.page_class || '').split(' ')[0]) || 'Lifestyle / everyday'),
    quality: clamp(q.score), quality_parts: { production: clamp(q.production), storytelling: clamp(q.storytelling), consistency: clamp(q.consistency), originality: clamp(q.originality) }, quality_note: q.note || '',
    tone: x.tone || '', sentiment, brands, brands_dropped: dropped, brand_fit: clamp((x.brand_fit || {}).score), fit_why: numbersGuard((x.brand_fit || {}).why, evText), risks: ((x.brand_fit || {}).risks || []).slice(0, 5),
    ideas: ((x.brand_fit || {}).content_ideas || []).slice(0, 4), safety: (x.safety_flags || []).filter(Boolean).slice(0, 5), language: x.primary_language || null
  };
}

/* Correlation score with the brand (0–100), a stated formula:
   45% analyst brand fit · 20% category relevance of the posts (code) ·
   10% geography evidence · 10% content quality · 10% audience sentiment ·
   5% authenticity — minus 15 per safety flag, minus 20 if the creator posted
   SPONSORED content for a competitor in the window. */
function correlation(c) {
  const s = c.scan || {};
  let geo = { confirmed: 100, likely: 70, unverified: 40, outside: 0 }[c.geo.match] ?? 40;
  // When states/cities were asked for: in them keeps full marks, elsewhere in the country loses some.
  if (c.geo.region_match) geo = Math.round(geo * ({ 'in city': 1, 'in state': 1, unknown: 0.8, elsewhere: 0.5 }[c.geo.region_match] ?? 1));
  const sent = s.sentiment && s.sentiment.score != null ? s.sentiment.score : 60;
  const compPaid = (c.metrics.competitor_mentions || []).some(x => x.sponsored > 0);
  const v = 0.45 * (s.brand_fit ?? 50) + 0.2 * (c.relevance || 0) * 100 + 0.1 * geo + 0.1 * (s.quality ?? 50) + 0.1 * sent + 0.05 * (c.authenticity ?? 60) - 15 * (s.safety || []).length - (compPaid ? 20 : 0);
  return Math.max(0, Math.min(100, Math.round(v)));
}

/* Shortlist in code: who is worth an analyst's read. */
function shortlist(rows, brief) {
  const req = brief.tiers || {};
  const strict = db.getSetting('geo_strict') !== 'off';
  const ok = c => c.tier !== 'below' && !c.private && (c.metrics.last_post_days == null || c.metrics.last_post_days <= 120) && c.authenticity >= 30;
  const GG = require('./geogate');
  const okRegion = c => GG.check(c, brief).ok;
  const pre = c => (c.relevance || 0) * 45 + c.popularity * 0.25 + c.authenticity * 0.15 + ({ confirmed: 15, likely: 9, unverified: 3, outside: -20 }[c.geo.match] || 0) + ({ 'in city': 14, 'in state': 12, elsewhere: -8, unknown: 0 }[c.geo.region_match] || 0) + (c.sources || []).some(s => s.kind === 'file') * 40 + (c.sources || []).some(s => s.kind === 'web-list') * 5;
  const cap = Number(db.getSetting('scan_cap') || 220);
  const tiers = ['celebrity', 'macro', 'micro', 'nano', 'emerging'];
  const want = Object.fromEntries(tiers.map(t => [t, Math.max(req[t] ? Math.max(10, req[t] * 5) : 6, 6)]));
  const tot = Object.values(want).reduce((a, b) => a + b, 0);
  const scale = tot > cap ? cap / tot : 1;
  const out = [];
  for (const t of tiers) {
    const pool = rows.filter(c => c.tier === t && ok(c) && okRegion(c)).sort((a, b) => pre(b) - pre(a));
    const k = Math.ceil(want[t] * scale);
    // spread across platforms: round-robin by platform so one platform cannot crowd out the rest
    const byP = {}; for (const c of pool) (byP[c.platform] = byP[c.platform] || []).push(c);
    const ps = Object.keys(byP); let i = 0;
    while (out.filter(x => x.tier === t).length < k && ps.some(p => byP[p].length)) { const p = ps[i++ % ps.length]; if (byP[p].length) out.push(byP[p].shift()); }
  }
  out.shortfall = tiers.map(t => ({ tier: t, wanted: req[t] || 0, eligible: rows.filter(c => c.tier === t && ok(c) && okRegion(c)).length, measured: rows.filter(c => c.tier === t).length })).filter(x => x.wanted && x.eligible < x.wanted);
  return out;
}

async function run(rows, brief, ctx, { runId, cancel, say }) {
  const list = shortlist(rows, brief);
  const gate = require('./geogate').summary(rows.filter(c => c.tier !== 'below'), brief);
  say(`Geography gate: ${gate.passed} creators match your geography · excluded: ${Object.entries(gate.excluded).map(([k, v]) => `${v} ${k}`).join(', ') || 'none'}`);
  for (const sf of list.shortfall) say(`⚠ ${sf.tier}: ${sf.wanted} asked, only ${sf.eligible} creators in your geography qualified (of ${sf.measured} measured) — not padded with creators from elsewhere`);
  say(`Shortlist for content scanning: ${list.length} creators (${['celebrity', 'macro', 'micro', 'nano', 'emerging'].map(t => `${list.filter(c => c.tier === t).length} ${t}`).join(' · ')})`);
  const cm = db.getSetting('comment_sample') === 'off' ? new Map() : await comments(list, { runId, cancel, say });
  say(`Audience comments sampled for ${cm.size} creators`);
  const batches = [];
  for (const p of ['instagram', 'youtube', 'tiktok', 'facebook']) { const L = list.filter(c => c.platform === p); for (let i = 0; i < L.length; i += 4) batches.push([p, L.slice(i, i + 4)]); }
  const conc = Number(db.getSetting('scan_parallel') || 10);
  const metaAll = [];
  let next = 0, done = 0;
  const worker = async () => {
    while (next < batches.length && !(cancel && cancel.cancelled)) {
      const [p, b] = batches[next++];
      try {
        const { got, evText, meta } = await scanBatch(p, b, brief, ctx, cm, runId);
        metaAll.push(meta);
        for (const c of b) { const v = verify(c, got.get(c.id), evText, cm.get(c.id)); if (v) { c.scan = v; c.scan.model = meta.model; c.correlation = correlation(c); } }
      } catch (e) { say(`⚠ ${p} analyst batch failed: ${e.message.slice(0, 160)}`); }
      done++; if (done % 5 === 0 || done === batches.length) say(`Content scanned: ${done}/${batches.length} analyst batches`);
    }
  };
  await Promise.all(Array.from({ length: Math.min(conc, batches.length) }, worker));
  // Second pass: anyone the analysts did not return is read again in pairs.
  const missing = list.filter(c => !c.scan);
  if (missing.length && !(cancel && cancel.cancelled)) {
    say(`Re-reading ${missing.length} creator(s) the first pass did not return`);
    batches.length = 0; next = 0; done = 0;
    for (const p of ['instagram', 'youtube', 'tiktok', 'facebook']) { const L = missing.filter(c => c.platform === p); for (let i = 0; i < L.length; i += 2) batches.push([p, L.slice(i, i + 2)]); }
    await Promise.all(Array.from({ length: Math.min(conc, batches.length) }, worker));
  }
  const cost = metaAll.reduce((s, m) => s + (m.cost || 0), 0);
  return { geo_gate: gate, shortfall: list.shortfall, scanned: list.filter(c => c.scan).length, shortlisted: list.length, ids: list.map(c => c.id), models: [...new Set(metaAll.map(m => m.model))], cost_usd: Math.round(cost * 10000) / 10000, comments: cm.size, failovers: metaAll.filter(m => m.failover).map(m => m.failover) };
}

module.exports = { run, shortlist, correlation, verify, numbersGuard, CLASSES };
