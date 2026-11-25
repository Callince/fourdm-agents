// Social pulse: the part of social listening between "posts came back from an
// API" and "here is what the public conversation looks like".
//
//  1. Queries: several per platform (names first, then keywords, then the
//     Indian-language terms), because one four-word query finds little.
//  2. Relevance: a post must match the story's terms (two signals, or a brand
//     term). YouTube comments are judged by the video they sit under.
//  3. De-duplication: identical or near-identical posts (reposts, copy-paste
//     campaigns, news bots) are stored once; the copies count as reposts.
//  4. Automated voices: news accounts and accounts posting four or more times in
//     one story are flagged and kept out of tone and stance.
//  5. Classification: a multilingual model reads each post for tone, stance
//     toward the story, emotion and comment type (the word-list fallback is
//     English only and mostly reads "neutral").
//  6. Analytics: volume and velocity, tone, stance, emotions, comment types,
//     conversation threads, hashtags, voices, sample posts, and what was
//     dropped or merged and why.
import { q, now, tx } from './db.js';
import { complete, hasLLM } from './llm.js';
import { matcher, termsFromPlan, anchorMatcher } from './match.js';
import { keyset, jaccard, tokens, stem } from './text.js';
import { windowOf, inWindow } from './window.js';

// ---------- queries
// Social posts are short and informal, so the plan is cleaned before it is used
// on them: years the question does not mention (a planner guessing "2022" for
// this year's midterms) and words too generic to search on are dropped.
const GENERIC = new Set(['us', 'results', 'result', 'news', 'latest', 'update', 'updates', 'today', 'live', 'breaking', 'report', 'reports', 'india', 'indian', 'new', 'says', 'said', 'impact', 'issue', 'state', 'states', 'united', 'over', 'amid', 'after', 'why', 'how', 'what']);
export function cleanPlan(plan = {}) {
  const qn = String(plan.question || '').toLowerCase();
  const staleYear = (t) => (String(t).match(/(?<!\d)(19|20)\d{2}(?!\d)/g) || []).some((y) => !qn.includes(y));
  const kws = (plan.keywords || []).filter((k) => k && !staleYear(k) && !/^\d+$/.test(k) && (k.length > 2 || /[^\x00-\x7f]/.test(k)) && !GENERIC.has(k.toLowerCase()));
  return { ...plan, keywords: kws.length ? kws : (plan.keywords || []).filter((k) => !staleYear(k)), hashtags: (plan.hashtags || []).filter((h) => !staleYear(h)), entities: (plan.entities || []).filter((e) => !staleYear(e)) };
}
export function queryVariants(plan) {
  plan = cleanPlan(plan);
  const ents = plan.entities || [], kws = plan.keywords || [], indic = plan.indic || [];
  // Each variant remembers the full keyword set, so a generic hashtag (#karnataka) is never treated as a name.
  const base = plan.baseKeywords || plan.keywords || [];
  const out = []; const add = (keywords, hashtags = plan.hashtags || []) => { const seen = new Set(); const k = keywords.filter(Boolean).filter((w) => { const words = w.toLowerCase().split(/\s+/); if (words.every((x) => seen.has(x))) return false; words.forEach((x) => seen.add(x)); return true; }); if (k.length && !out.some((v) => v.keywords.join('|') === k.join('|'))) out.push({ ...plan, keywords: k, hashtags, baseKeywords: base }); };
  add([...ents.slice(0, 2), ...kws].slice(0, 4));
  add(kws.slice(0, 3));
  if (indic.length) add(indic.slice(0, 2), []);
  if (ents.length) add(ents.slice(0, 1));
  // An anchored subject is searched by its name first (the main spelling, then the city or topic words).
  if (plan.anchors?.length) { const a = [...out]; out.length = 0; add([plan.anchors[0], ...kws.filter((k) => !plan.anchors[0].toLowerCase().includes(k.toLowerCase())).slice(0, 2)]); if (plan.anchors[1]) add([plan.anchors[1]]); for (const v of a) if (!out.some((x) => x.keywords.join('|') === v.keywords.join('|'))) out.push(v); }
  return out.length ? out : [plan];
}
// The gate for posts a search returned. Recall first: a name, a hashtag (with or
// without its #), an Indian-language term or two specific keywords is enough,
// because the model then reads every post and removes the ones about something
// else. Two generic words alone never pass.
export function storyMatcher(plan) {
  plan = cleanPlan(plan);
  // A hashtag that is just one of the keywords (#election) is a keyword, not a name.
  const kwset = new Set([...(plan.keywords || []), ...(plan.baseKeywords || [])].flatMap((k) => k.toLowerCase().split(/\s+/)));
  const strong = [...(plan.entities || []), ...(plan.indic || []), ...(plan.hashtags || []).map((h) => String(h).replace(/^#/, '')).filter((h) => !kwset.has(h.toLowerCase()))].filter((t) => t && t.length > 2);
  const res = [...new Set(strong.map((t) => t.toLowerCase()))].map((t) => ({ t, re: /[^\x00-\x7f]/.test(t) ? new RegExp(t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i') : new RegExp(`(?<![\\p{L}\\p{N}])#?${t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/\s+/g, '[\\s_-]*')}(?![\\p{L}\\p{N}])`, 'iu') }));
  const kws = [...new Set((plan.keywords || []).map((k) => stem(k.toLowerCase())))];
  const need = Math.min(2, kws.length);
  // Anchored subjects: a post must name the subject (any spelling) to count.
  const anchorOk = anchorMatcher(plan);
  return (text) => {
    // Anchored subjects: the name (with context when it is ambiguous) is the signal.
    if (anchorOk) return anchorOk(text) ? { matched: ['anchor'] } : null;
    const hits = res.filter((r) => r.re.test(text)).map((r) => r.t);
    const k = keyset(text); const kh = kws.filter((x) => k.has(x));
    if (!hits.length && (!need || kh.length < need)) return null;
    return { matched: [...hits, ...kh] };
  };
}

// ---------- de-duplication
export const normText = (t) => String(t || '').toLowerCase().replace(/https?:\/\/\S+/g, ' ').replace(/[@#][\p{L}\p{N}_]+/gu, ' ').replace(/[^\p{L}\p{N} ]/gu, ' ').replace(/\s+/g, ' ').trim();
const shingles = (t) => { const w = normText(t).split(' '); const s = new Set(); for (let i = 0; i + 4 < w.length; i++) s.add(w.slice(i, i + 5).join(' ')); return s; };
export function deduper(existing = []) {
  const byKey = new Map(), sh = [];
  const remember = (id, text) => { const k = normText(text).slice(0, 140); if (k) byKey.set(k, id); const s = shingles(text); if (s.size >= 3) sh.push({ id, s }); };
  for (const e of existing) remember(e.id, e.text);
  return (id, text) => {
    const k = normText(text).slice(0, 140);
    if (k && byKey.has(k)) return byKey.get(k);
    const s = shingles(text);
    if (s.size >= 3) for (const o of sh.slice(-600)) { let inter = 0; for (const x of s) if (o.s.has(x)) inter++; if (inter / (s.size + o.s.size - inter) >= 0.8) return o.id; }
    remember(id, text); return null;
  };
}

// ---------- automated voices
const NEWSY = /(news|times|today|express|tv\b|live\b|daily|herald|post\b|bulletin|berita|samachar|khabar|update|alerts?|feed|bot\b|media|press)/i;
export function flagAutomated(storyId) {
  // Google results are web pages, one site several times is normal: they are typed at collection.
  q(`UPDATE social_items SET source_type='repeat poster' WHERE story_id=? AND id NOT LIKE 'ytv:%' AND platform<>'google' AND author IN
     (SELECT author FROM social_items WHERE story_id=? AND id NOT LIKE 'ytv:%' AND platform<>'google' GROUP BY author HAVING COUNT(*) >= 4)`).run(storyId, storyId);
  for (const r of q("SELECT DISTINCT author FROM social_items WHERE story_id=? AND author LIKE '@%' AND id NOT LIKE 'ytv:%' AND platform<>'google'").all(storyId))
    if (NEWSY.test(r.author)) q("UPDATE social_items SET source_type='news account' WHERE story_id=? AND author=? AND id NOT LIKE 'ytv:%'").run(storyId, r.author);
}
// Kept out of tone and stance: they are not public reaction (web pages are counted in volume only).
const AUTOMATED = new Set(['news account', 'repeat poster', 'web page']);

// ---------- classification (model)
const TYPES = ['opinion', 'demand', 'blame', 'question', 'support', 'joke or sarcasm', 'misinformation flag', 'personal experience', 'news share', 'off-topic'];
const EMOTIONS = ['anger', 'fear', 'sadness', 'joy', 'hope', 'humour', 'disgust', 'neutral'];
const SCHEMA = { type: 'object', additionalProperties: false, required: ['items'], properties: { items: { type: 'array', items: { type: 'object', additionalProperties: false, required: ['i', 'tone', 'stance', 'emotion', 'type', 'about'],
  properties: { i: { type: 'integer' }, tone: { type: 'integer', minimum: -2, maximum: 2 }, stance: { type: 'string', enum: ['supports', 'opposes', 'questions', 'neutral'] }, emotion: { type: 'string', enum: EMOTIONS }, type: { type: 'string', enum: TYPES }, about: { type: 'string' } } } } } };
export async function classifyStory(storyId, headline, { runId = null, limit = 400 } = {}) {
  if (!hasLLM()) return { scored: 0, reason: 'no model key' };
  const rows = q(`SELECT s.id, s.text, s.platform, s.parent, v.text under FROM social_items s LEFT JOIN social_items v ON v.id = s.parent AND v.story_id = s.story_id
    WHERE s.story_id=? AND s.scored=0 AND COALESCE(s.relevant,1)=1 AND s.dup_of IS NULL AND s.id NOT LIKE 'ytv:%' ORDER BY s.engagement DESC LIMIT ?`).all(storyId, limit);
  const batches = []; for (let i = 0; i < rows.length; i += 20) batches.push(rows.slice(i, i + 20));
  const upd = q("UPDATE social_items SET sentiment=?, stance=?, emotion=?, ctype=?, about=?, scored=1, relevant=? WHERE id=? AND story_id=?");
  const sys = `You read public social media posts about one news story and classify each one. Posts may be in any Indian language or English; read them in their own language.
Story: "${String(headline || '').slice(0, 200)}"
For every post return: i (its index), tone (-2 very negative to 2 very positive, about the subject, not the writing style), stance toward the story's main claim or development (supports, opposes, questions, neutral), emotion (${EMOTIONS.join(', ')}), type (${TYPES.join(', ')}). A comment reacting to the story's people, parties, policy or consequences is about the story, even if it does not repeat the headline; use off-topic only for posts clearly about something else (another event, spam, unrelated chat), about (the person, brand or organisation the post is mainly about, as named in the post, or "" if none).
Some posts are comments under a video; "under" gives that video's title, so read the comment as a reply to it. Short reactions (emoji, "jai BJP", sarcasm) are about the story when the video is.
Return JSON only: {"items":[{"i":0,"tone":0,"stance":"neutral","emotion":"neutral","type":"opinion","about":""}]}`;
  let scored = 0, offTopic = 0, failed = 0, lastError = null;
  const run = async (batch) => {
    try {
      const r = await complete('checker', [{ role: 'system', content: sys }, { role: 'user', content: JSON.stringify({ posts: batch.map((p, i) => ({ i, text: p.text.slice(0, 400), ...(p.under ? { under: p.under.slice(0, 140) } : {}) })) }) }], { schema: SCHEMA, maxTokens: 4000, runId, budget: 0.02 });
      tx(() => { for (const c of r.json.items || []) { const p = batch[c.i]; if (!p) continue;
        const stance = { supports: 'supports', opposes: 'disputes', questions: 'questions', neutral: 'discusses' }[c.stance] || 'discusses';
        // A comment under a relevant video stays; the model's off-topic call removes stray search results only.
        const off = c.type === 'off-topic' && !p.parent; if (off) offTopic++;
        upd.run(Math.max(-1, Math.min(1, (c.tone || 0) / 2)), stance, EMOTIONS.includes(c.emotion) ? c.emotion : 'neutral', TYPES.includes(c.type) ? c.type : 'opinion', String(c.about || '').slice(0, 80), off ? 0 : 1, p.id, storyId); scored++; } });
    } catch (e) { if (batch.length > 5) { const h = Math.ceil(batch.length / 2); await run(batch.slice(0, h)); await run(batch.slice(h)); } else { failed += batch.length; lastError = e.message; } }
  };
  for (let i = 0; i < batches.length; i += 4) await Promise.all(batches.slice(i, i + 4).map(run));
  return { scored, offTopic, failed, lastError };
}

// ---------- analytics
const STOP = new Set('this that they them their there have will with from what when were been just like about people https http www com amp also your into more than then some only very would could should which while after before over because being does doing done here https'.split(' '));
const by = (items, k, n) => { const m = {}; for (const it of items) { const v = it[k] || 'unknown'; m[v] = (m[v] || 0) + 1; } return Object.entries(m).sort((a, b) => b[1] - a[1]).map(([key, c]) => ({ key, n: c, share: n ? c / n : 0 })); };
export function socialAnalytics(storyId) {
  const all = q(`SELECT id, platform, author, text, url, posted, engagement, sentiment, stance, emotion, lang, source_type, COALESCE(relevant,1) relevant, dup_of, COALESCE(reposts,0) reposts, ctype, COALESCE(scored,0) scored, about, geo_from
    FROM social_items WHERE story_id=?`).all(storyId);
  // Only what falls inside the story's window counts (Google results are date-filtered by Google).
  let plan = {}; try { plan = JSON.parse(q('SELECT plan FROM stories WHERE id=?').get(storyId)?.plan || '{}'); } catch {}
  const W = windowOf(plan); const inW = (x) => !W.set || x.platform === 'google' || inWindow(x.posted, W);
  const vids = all.filter((x) => x.id.startsWith('ytv:') && x.relevant);
  const raw = all.filter((x) => !x.id.startsWith('ytv:') && inW(x));
  const items = raw.filter((x) => x.relevant && !x.dup_of);
  const people = items.filter((x) => !AUTOMATED.has(x.source_type));
  const n = items.length, np = people.length;
  const scoredPeople = people.filter((x) => x.scored || (x.lang || 'en') === 'en');
  const mood = scoredPeople.length ? scoredPeople.reduce((s, x) => s + x.sentiment, 0) / scoredPeople.length : 0;
  const pos = scoredPeople.filter((x) => x.sentiment > 0.15).length, neg = scoredPeople.filter((x) => x.sentiment < -0.15).length;
  // "Last 6 hours", "last 24 hours" and the hourly chart run back from the window's end.
  const t = W.end; const win = (a, b) => items.filter((x) => x.posted > t - a && x.posted <= t - b).length;
  // Hourly series, last 48 hours, by platform.
  const plats = [...new Set(items.map((x) => x.platform))];
  const series = []; for (let h = 47; h >= 0; h--) { const end = t - h * 3600e3, start = end - 3600e3; const of = items.filter((x) => x.posted > start && x.posted <= end); series.push({ t: start, n: of.length, by: Object.fromEntries(plats.map((p) => [p, of.filter((x) => x.platform === p).length])) }); }
  const peak = [...series].sort((a, b) => b.n - a.n)[0];
  // Conversation threads: posts grouped by shared vocabulary.
  const threads = [];
  for (const it of [...people].sort((a, b) => b.engagement - a.engagement)) {
    const k = new Set([...keyset(it.text)].filter((w) => w.length > 3 && !STOP.has(w))); if (k.size < 3) continue;
    let best = null, bs = 0; for (const c of threads) { const s = jaccard(k, c.keys); if (s > bs) { bs = s; best = c; } }
    if (best && bs >= 0.18) { best.items.push(it); for (const w of k) best.count.set(w, (best.count.get(w) || 0) + 1); }
    else if (threads.length < 40) threads.push({ keys: k, count: new Map([...k].map((w) => [w, 1])), items: [it] });
  }
  // With model readings, threads are who the posts are about and what kind of comment they are
  // ("BJP · blame"): short comments share too few words for word overlap to group them.
  const readable = people.filter((x) => x.scored && x.ctype && !['off-topic', 'news share'].includes(x.ctype));
  const modelThreads = readable.length >= 20 ? Object.values(readable.reduce((m, x) => { const who = (x.about || '').trim() || 'the story itself'; const k = who.toLowerCase() + '|' + x.ctype; (m[k] ||= { label: `${who} · ${x.ctype}`, items: [] }).items.push(x); return m; }, {}))
    .filter((c) => c.items.length >= 3).sort((a, b) => b.items.length - a.items.length).slice(0, 6).map((c) => { const its = c.items.sort((a, b) => b.engagement - a.engagement);
      return { label: c.label, n: its.length, share: np ? its.length / np : 0, tone: its.reduce((s2, x) => s2 + x.sentiment, 0) / its.length, stance: by(its, 'stance', its.length)[0]?.key || null, sample: its[0].text.slice(0, 180), platform: its[0].platform }; }) : null;
  const topThreads = modelThreads?.length ? modelThreads : threads.filter((c) => c.items.length >= 2).sort((a, b) => b.items.length - a.items.length).slice(0, 5).map((c) => {
    const label = [...c.count].sort((a, b) => b[1] - a[1]).slice(0, 3).map(([w]) => w).join(', ');
    const tone = c.items.reduce((s, x) => s + x.sentiment, 0) / c.items.length;
    return { label, n: c.items.length, share: np ? c.items.length / np : 0, tone, stance: by(c.items, 'stance', c.items.length)[0]?.key || null, sample: c.items[0].text.slice(0, 180), platform: c.items[0].platform };
  });
  const tags = {}; for (const it of items) for (const h of new Set((it.text.match(/#[\p{L}\p{N}_]{3,}/gu) || []).map((x) => x.toLowerCase()))) tags[h] = (tags[h] || 0) + 1;
  const terms = {}; for (const it of people) for (const w of new Set(tokens(it.text).filter((w) => w.length > 3 && !/^\d/.test(w) && !STOP.has(w) && !/^https?/.test(w)))) terms[w] = (terms[w] || 0) + 1;
  const voices = Object.values(people.filter((x) => x.author.startsWith('@')).reduce((m, it) => { const v = m[it.author] || { author: it.author, platform: it.platform, posts: 0, engagement: 0, tone: 0 }; v.posts++; v.engagement += it.engagement; v.tone += it.sentiment; m[it.author] = v; return m; }, {}))
    .map((v) => ({ ...v, tone: v.tone / v.posts })).sort((a, b) => b.engagement - a.engagement).slice(0, 8);
  const pick = (f, k = 2) => people.filter(f).sort((a, b) => b.engagement - a.engagement).slice(0, k).map((x) => ({ text: x.text.slice(0, 200), platform: x.platform, engagement: x.engagement, author: x.author.startsWith('@') ? x.author : null }));
  const about = {}; for (const it of people) if (it.about) { const a = it.about.trim(); if (a.length >= 2) about[a] = about[a] || { name: a, n: 0, tone: 0 }; if (about[a]) { about[a].n++; about[a].tone += it.sentiment; } }
  const channels = { videos: vids.length, views: vids.reduce((s, v) => s + (v.engagement || 0), 0),
    byType: ['broadcaster', 'influencer', 'creator'].map((k) => ({ key: k, videos: vids.filter((v) => v.source_type === k).length, views: vids.filter((v) => v.source_type === k).reduce((s, v) => s + (v.engagement || 0), 0) })),
    top: Object.values(vids.reduce((m, v) => { const c = m[v.author] || { channel: v.author.slice(1), type: v.source_type, videos: 0, views: 0, url: v.url }; c.videos++; c.views += v.engagement || 0; m[v.author] = c; return m; }, {})).sort((a, b) => b.views - a.views).slice(0, 10) };
  // ---- Deeper reads, all computed in code from the posts.
  const toneOf = (x) => (x.sentiment > 0.15 ? 'pos' : x.sentiment < -0.15 ? 'neg' : 'neu');
  // Tone over time: sixteen equal slices of the span the conversation covers (the oldest 5% trimmed).
  const times = scoredPeople.map((x) => x.posted).filter(Boolean).sort((a, b) => a - b);
  const toneSeries = [];
  if (times.length >= 8) {
    const lo = times[Math.floor(times.length * 0.05)], hi = times[times.length - 1], step = Math.max(3600e3, (hi - lo) / 16);
    for (let a = lo; a < hi; a += step) { const of = scoredPeople.filter((x) => x.posted >= a && x.posted < a + step); toneSeries.push({ t: a, step, by: { pos: of.filter((x) => toneOf(x) === 'pos').length, neu: of.filter((x) => toneOf(x) === 'neu').length, neg: of.filter((x) => toneOf(x) === 'neg').length } }); }
  }
  // How opinion moved: the earlier half of the posts against the later half.
  const half = (arr) => { const n2 = arr.length; return n2 ? { n: n2, mood: arr.reduce((a, x) => a + x.sentiment, 0) / n2, negative: arr.filter((x) => toneOf(x) === 'neg').length / n2, supports: arr.filter((x) => x.stance === 'supports').length / n2, disputes: arr.filter((x) => x.stance === 'disputes').length / n2 } : null; };
  const byTime = [...scoredPeople].sort((a, b) => a.posted - b.posted); const mid = Math.floor(byTime.length / 2);
  const shift = byTime.length >= 20 ? { earlier: half(byTime.slice(0, mid)), later: half(byTime.slice(mid)), split: byTime[mid]?.posted || null } : null;
  // Who is talking: news channels, influencers, creators, public figures, people, news accounts, repeat posters.
  const SRC = { 'web page': 'Web pages', 'web post': 'Forum and blog posts', broadcaster: 'News channels', influencer: 'Influencers', creator: 'Creators', public: 'Public figures', audience: 'People', 'news account': 'News and media accounts', 'repeat poster': 'Repeat posters' };
  const sourceMix = by(items, 'source_type', n).map((x) => ({ ...x, label: SRC[x.key] || x.key }));
  // Engagement: where attention concentrates.
  const engTotal = items.reduce((a, x) => a + (x.engagement || 0), 0);
  const engByPlatform = plats.map((p) => { const of = items.filter((x) => x.platform === p); const e = of.reduce((a, x) => a + (x.engagement || 0), 0); return { key: p, posts: of.length, engagement: e, perPost: of.length ? e / of.length : 0 }; }).sort((a, b) => b.engagement - a.engagement);
  const sortedEng = items.map((x) => x.engagement || 0).sort((a, b) => b - a); const topN = Math.max(1, Math.ceil(sortedEng.length * 0.1));
  const concentration = engTotal ? sortedEng.slice(0, topN).reduce((a, x) => a + x, 0) / engTotal : 0;
  // Copy-paste and coordination signals: near-identical posts merged, and accounts posting again and again.
  const groups = {}; for (const x of raw) if (x.relevant && x.dup_of) groups[x.dup_of] = (groups[x.dup_of] || 0) + 1;
  const textOf = new Map(raw.map((x) => [x.id, x]));
  const copies = Object.entries(groups).filter(([, c]) => c >= 2).sort((a, b) => b[1] - a[1]).slice(0, 3).map(([id, c]) => ({ copies: c + 1, text: (textOf.get(id)?.text || '').slice(0, 160), platform: textOf.get(id)?.platform }));
  const relRaw = raw.filter((x) => x.relevant).length;
  const coordination = { copyShare: relRaw ? raw.filter((x) => x.relevant && x.dup_of).length / relRaw : 0, copies, repeatPosters: items.filter((x) => x.source_type === 'repeat poster').length, newsAccounts: items.filter((x) => x.source_type === 'news account').length };
  // What people want and whom they blame (model readings).
  const of = (t) => people.filter((x) => x.ctype === t);
  const blame = Object.values(of('blame').reduce((m, x) => { const a = (x.about || '').trim() || 'unnamed'; (m[a] ||= { name: a, n: 0 }).n++; return m; }, {})).filter((x) => x.name !== 'unnamed').sort((a, b) => b.n - a.n).slice(0, 5);
  const demands = of('demand').sort((a, b) => b.engagement - a.engagement).slice(0, 3).map((x) => ({ text: x.text.slice(0, 200), platform: x.platform }));
  const experiences = of('personal experience').sort((a, b) => b.engagement - a.engagement).slice(0, 3).map((x) => ({ text: x.text.slice(0, 200), platform: x.platform }));
  const misinfo = { n: of('misinformation flag').length, share: np ? of('misinformation flag').length / np : 0, samples: of('misinformation flag').sort((a, b) => b.engagement - a.engagement).slice(0, 2).map((x) => ({ text: x.text.slice(0, 200), platform: x.platform })) };
  // The readout: what the numbers say, in sentences, each carrying its figure.
  const P = (x) => Math.round(100 * x) + '%'; const cap = (k) => k[0].toUpperCase() + k.slice(1);
  const readout = [];
  const platsBy = by(items, 'platform', n);
  if (n) readout.push(`${n} on-topic posts${platsBy.length ? `, ${P(platsBy[0].share)} of them on ${cap(platsBy[0].key)}` : ''}${platsBy.length > 1 ? ` and ${P(platsBy[1].share)} on ${cap(platsBy[1].key)}` : ''}.`);
  if (scoredPeople.length >= 10) readout.push(`Tone among people is ${mood > 0.12 ? 'positive' : mood < -0.12 ? 'negative' : 'mixed'}: ${P(neg / scoredPeople.length)} negative, ${P(pos / scoredPeople.length)} positive.`);
  const emo = by(people, 'emotion', np).filter((x) => x.key !== 'neutral' && x.key !== 'unknown')[0]; if (emo && emo.share >= 0.12) readout.push(`${cap(emo.key)} is the strongest emotion, in ${P(emo.share)} of posts.`);
  if (shift && Math.abs(shift.later.mood - shift.earlier.mood) >= 0.08) readout.push(`Opinion has turned ${shift.later.mood > shift.earlier.mood ? 'warmer' : 'harsher'}: mood moved from ${shift.earlier.mood.toFixed(2)} in the earlier half of the posts to ${shift.later.mood.toFixed(2)} in the later half.`);
  if (blame.length) readout.push(`Blame falls most on ${blame.slice(0, 2).map((b) => `${b.name} (${b.n} posts)`).join(' and ')}.`);
  if (concentration >= 0.6 && items.length >= 20) readout.push(`Attention is concentrated: the top 10% of posts hold ${P(concentration)} of all engagement.`);
  if (coordination.copyShare >= 0.08) readout.push(`${P(coordination.copyShare)} of on-topic posts were near-identical copies: look for coordinated or forwarded messaging.`);
  if (misinfo.n >= 2) readout.push(`${misinfo.n} posts flag the story, or claims in it, as false or misleading.`);
  const vel6 = win(6 * 3600e3, 0), velP = win(12 * 3600e3, 6 * 3600e3); if (vel6 + velP >= 6) readout.push(vel6 > velP * 1.5 ? `The conversation is accelerating: ${vel6} posts in the last 6 hours against ${velP} before.` : vel6 < velP * 0.67 ? `The conversation is cooling: ${vel6} posts in the last 6 hours against ${velP} before.` : `The conversation is steady: ${vel6} posts in the last 6 hours.`);
  return {
    toneSeries, shift, sourceMix, engagement: { total: engTotal, byPlatform: engByPlatform, concentration }, coordination, blame, demands, experiences, misinfo, readout,
    n, people: np, mood, positive: pos, negative: neg, neutral: scoredPeople.length - pos - neg, toneBase: scoredPeople.length,
    platforms: by(items, 'platform', n), stance: by(people, 'stance', np), emotion: by(people, 'emotion', np), types: by(people.filter((x) => x.ctype && x.ctype !== 'off-topic'), 'ctype', people.filter((x) => x.ctype && x.ctype !== 'off-topic').length), languages: by(items, 'lang', n),
    last24: win(86400e3, 0), prev24: win(172800e3, 86400e3), last6: win(6 * 3600e3, 0), prev6: win(12 * 3600e3, 6 * 3600e3), series, peak: peak?.n ? peak : null,
    threads: topThreads, hashtags: Object.entries(tags).sort((a, b) => b[1] - a[1]).slice(0, 10).map(([tag, c]) => ({ tag, n: c })),
    themes: Object.entries(terms).filter(([, c]) => c >= 2).sort((a, b) => b[1] - a[1]).slice(0, 8).map(([term, c]) => ({ term, n: c })),
    voices, about: Object.values(about).filter((a) => a.n >= 2).map((a) => ({ ...a, tone: a.tone / a.n })).sort((a, b) => b.n - a.n).slice(0, 8),
    samples: { positive: pick((x) => x.sentiment > 0.15), negative: pick((x) => x.sentiment < -0.15), questions: pick((x) => x.ctype === 'question' || x.stance === 'questions') },
    quality: { collected: raw.length, offTopic: raw.filter((x) => !x.relevant).length, duplicates: raw.filter((x) => x.dup_of).length, reposts: items.reduce((s, x) => s + x.reposts, 0), automated: items.length - np, scored: items.filter((x) => x.scored).length, model: hasLLM() },
    channels,
  };
}
