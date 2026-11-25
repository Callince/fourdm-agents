// Scorecards: a brand, a personality or a problem, scored from every mention we can reach in a date window.
//
// One scorecard is one story build (news, PR, blogs, websites, video, social, comments, Reddit, Quora,
// forums, hashtags; lib/pipeline.js) plus the channels a story does not read:
//   - AI answer engines (ChatGPT, Claude, Gemini, Perplexity, DeepSeek, Meta's Llama, and at deeper
//     levels Grok, Mistral and Qwen), asked the same neutral questions through their APIs
//   - Google's results page: search ads, "People also ask", related searches and the AI overview
//     (the same Google run the story makes, read again from the cache at no cost)
//   - paid media: Meta's Ad Library and Google's Ads Transparency Center (through Apify)
//   - podcasts (Apple's free search API) and attention (Wikipedia page views, free)
//   - the subject's own connected accounts and review listings (lib/owned.js): own posts, comments,
//     tags, messages where allowed, and reviews with their stars
// Every mention lands in one table with its channel, media type (earned, owned, paid, shared, AI),
// audience segment, places, language, tone, stance, emotion and narrative; tools/analyze.py (pandas,
// SciPy) scores it and cuts it every way, again for each set of filters.
//
// What it cannot do, said in the dashboard too: no tool sees every mention (private groups, closed
// apps and most of TikTok are out of reach), API answers can differ from the consumer AI apps, and
// age and gender are not published for public posts, so audience means the kind of speaker.
import { spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { homedir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { q, db, now, tx, getSetting } from './db.js';
import { cred, complete, OPENROUTER_FEE, MODELS } from './llm.js';
import { charge, withCost, storyCost } from './ledger.js';
import { startStory, socialPending } from './pipeline.js';
import { isMediaProfile } from './profile.js';
import { runActor, apifyReady, googleInput, budgetFor, runBudget, holdBudget, APIFY_PLATFORMS, apifyAccount } from './apify.js';
import { depthOf, DEPTHS, estimateDepth, SC_EXTRA } from './depth.js';
import { TIERS, collectSocial, platformStates } from './social.js';
import { harvest as harvestPress, readPress, pressSummary, pressMentions, setNameMatcher } from './press.js';
import { BUDGET as CRAWL } from './allocate.js';
import { windowOf, inWindow, ymd, DAY } from './window.js';
import { politeFetch } from './gate.js';
import { storyMatcher } from './pulse.js';
import { anchorMatcher } from './match.js';
import { sourceForHost, categoryFor } from './sources.js';
import { resolveAbout, chain } from './geo.js';
import { stripTags, detectLang, romanised } from './text.js';
import { startExplain, clearExplain } from './explain.js';
import { connectionsFor, syncForScorecard, ownedMentions, ratingsFor } from './owned.js';
import { firstParty, firstPartySeries, windsorReady } from './windsor.js';
import { saveDropped, accuracyOf, subjectKey, labelCount } from './checkset.js';
import { readinessOf, movementOf } from './decision.js';
import { findDealers, dealerGazetteer, dealerSummary } from './dealers.js';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');

db.exec(`CREATE TABLE IF NOT EXISTS scorecards (id TEXT PRIMARY KEY, entity TEXT, type TEXT, context TEXT, story_id TEXT, status TEXT, depth TEXT, from_date TEXT, to_date TEXT, created INTEGER, updated INTEGER, data TEXT);
CREATE TABLE IF NOT EXISTS score_mentions (scorecard_id TEXT, id TEXT, channel TEXT, media TEXT, platform TEXT, outlet TEXT, url TEXT, posted INTEGER, text TEXT,
  sentiment REAL, stance TEXT, emotion TEXT, narrative TEXT, frame TEXT, geo_from TEXT, geo_about TEXT, city TEXT, lang TEXT, segment TEXT, reach REAL, credibility REAL, tagged INTEGER DEFAULT 0, extra TEXT,
  PRIMARY KEY (scorecard_id, id));
CREATE TABLE IF NOT EXISTS score_ai (scorecard_id TEXT, engine TEXT, model TEXT, prompt_kind TEXT, prompt TEXT, answer TEXT, citations TEXT, cost REAL, at INTEGER, PRIMARY KEY (scorecard_id, engine, prompt_kind));`);

export const TYPES = {
  brand: { name: 'Brand', score: 'Reputation score', context: 'Category or market, for AI discovery (for example: real estate developers in Chennai)' },
  personality: { name: 'Personality', score: 'Reputation score', context: 'Field, for AI discovery (for example: Tamil film actors)' },
  problem: { name: 'Problem', score: 'Severity score', context: 'Place or group affected (optional)' },
};

// ---------- AI answer engines (through OpenRouter: one key, each engine's own model)
export const ENGINES = [
  { id: 'chatgpt', name: 'ChatGPT', model: 'openai/gpt-5-mini', reasoning: { effort: 'low' } },
  { id: 'claude', name: 'Claude', model: 'anthropic/claude-haiku-5.5' },
  { id: 'gemini', name: 'Gemini', model: 'google/gemini-2.5-flash-lite' },
  { id: 'perplexity', name: 'Perplexity', model: 'perplexity/sonar', web: true },
  { id: 'deepseek', name: 'DeepSeek', model: 'deepseek/deepseek-chat' },
  { id: 'meta', name: 'Meta AI (Llama)', model: 'meta-llama/llama-4-maverick' },
  { id: 'grok', name: 'Grok', model: 'x-ai/grok-4.3', deeper: true },
  { id: 'mistral', name: 'Mistral', model: 'mistralai/mistral-medium-3.1', deeper: true },
  { id: 'qwen', name: 'Qwen', model: 'qwen/qwen3-235b-a22b-2507', deeper: true },
];
// The questions: neutral, as a person would ask them. "discovery" names the category, not the subject,
// so it measures whether an engine brings the subject up unprompted, and in what place.
function prompts(type, X, ctx, W) {
  const span = `between ${W.fromDate} and ${W.toDate}`;
  if (type === 'problem') return [
    { kind: 'about', text: `${X}${ctx ? ` (${ctx})` : ''}: how serious is this, and who is affected?` },
    { kind: 'causes', text: `What is causing ${X}${ctx ? ` in ${ctx}` : ''}, and who is responsible for fixing it?` },
    { kind: 'news', text: `What has been reported about ${X}${ctx ? ` in ${ctx}` : ''} ${span}?` },
    { kind: 'solutions', text: `What is being done about ${X}${ctx ? ` in ${ctx}` : ''}, and what would solve it?` },
    { kind: 'affected', text: `Who is worst affected by ${X}${ctx ? ` in ${ctx}` : ''}, and how?` },
    { kind: 'accountability', text: `Which authorities or organisations are being held responsible for ${X}${ctx ? ` in ${ctx}` : ''}, and what have they said?` },
    { kind: 'data', text: `What do the latest figures and studies say about ${X}${ctx ? ` in ${ctx}` : ''}?` },
    { kind: 'outlook', text: `Is ${X}${ctx ? ` in ${ctx}` : ''} getting better or worse, and what is expected next?` },
  ];
  const who = type === 'personality';
  return [
    { kind: 'about', text: who ? `Who is ${X}?` : `What is ${X}? What is it known for?` },
    { kind: 'reputation', text: who ? `What is ${X}'s public reputation? Summarise the praise and the criticism.` : `What do people say about ${X}? Summarise the praise and the complaints.` },
    ...(ctx ? [{ kind: 'discovery', text: who ? `Who are the most notable ${ctx} today? List the top 10, best known first.` : `What are the best ${ctx}? List the top 10, best first.` }] : []),
    // The category goes into the news question: a live web search on a name alone can wander to namesakes.
    { kind: 'news', text: `What has been in the news about ${X}${ctx ? ` (${ctx})` : ''} ${span}?` },
    ...(who ? [
      { kind: 'controversies', text: `Has ${X} been involved in any controversies? Summarise them.` },
      { kind: 'achievements', text: `What are ${X}'s main achievements?` },
      { kind: 'compare', text: `How does ${X} compare with others in the same field${ctx ? ` (${ctx})` : ''}?` },
      { kind: 'influence', text: `How influential is ${X} today, and with which audiences?` },
    ] : [
      { kind: 'compare', text: `How does ${X} compare with its main competitors${ctx ? ` among ${ctx}` : ''}? Name them.` },
      { kind: 'trust', text: `Is ${X} trustworthy? Mention any controversies, complaints or legal issues.` },
      { kind: 'recommend', text: `Would you recommend ${X}? Who is it a good fit for, and who should avoid it?` },
      { kind: 'service', text: `What do customers say about ${X}'s service, delivery and after-sales support?` },
    ]),
  ];
}
// What each depth collects for a scorecard. Every level takes several times the one below it:
//   tier:     the story's crawl and social sample (lib/allocate.js BUDGET pages; lib/social.js TIERS items)
//   engines, prompts, web, repeats: AI engines asked, questions each, Perplexity's live-search questions,
//             and how many times each question is asked again (answers vary run to run; repeats measure how stable they are)
//   meta, google: ads read from each ad library; read: mentions the model reads (the rest by word list)
//   countries: podcast stores searched
export const SC_DEPTH = {
  light: { tier: 'T1', engines: 4, prompts: 2, web: 1, repeats: 1, meta: 0, google: 0, read: 150, countries: ['IN'] },
  standard: { tier: 'T2', engines: 6, prompts: 3, web: 1, repeats: 1, meta: 20, google: 0, read: 300, countries: ['IN'] },
  extended: { tier: 'T3', engines: 8, prompts: 6, web: 3, repeats: 1, meta: 100, google: 50, read: 900, countries: ['IN', 'US', 'GB'] },
  deep: { tier: 'T4', engines: 9, prompts: 9, web: 6, repeats: 2, meta: 300, google: 150, read: 2500, countries: ['IN', 'US', 'GB', 'AU', 'SG', 'AE'] },
  exhaustive: { tier: 'T5', engines: 9, prompts: 9, web: 9, repeats: 3, meta: 500, google: 300, read: 6000, countries: ['IN', 'US', 'GB', 'AU', 'SG', 'AE', 'CA'] },
};
const scDepth = (id) => SC_DEPTH[id] || SC_DEPTH.standard;
const AI_PLAN = SC_DEPTH;

async function askEngine(e, prompt) {
  const key = cred('openrouter_key'); if (!key) throw new Error('OpenRouter key not set');
  const body = { model: e.model, temperature: 0.2, max_tokens: 1500, messages: [{ role: 'user', content: prompt }], usage: { include: true } };
  if (e.reasoning) body.reasoning = e.reasoning;
  const r = await fetch('https://openrouter.ai/api/v1/chat/completions', { method: 'POST', headers: { Authorization: 'Bearer ' + key, 'Content-Type': 'application/json', 'X-Title': 'DigiMarks', 'HTTP-Referer': 'https://fourdm.com' }, body: JSON.stringify(body), signal: AbortSignal.timeout(60000) });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(j.error?.message || 'OpenRouter HTTP ' + r.status);
  const msg = j.choices?.[0]?.message || {};
  // Perplexity's sources: OpenRouter passes them as url_citation annotations (older responses: a citations list).
  const cites = [...new Set([...(j.citations || []), ...(msg.annotations || []).map((a) => a.url_citation?.url).filter(Boolean)])];
  // OpenRouter reports what the call cost, web searches included; the token estimate is the fallback.
  const cost = Number(j.usage?.cost) > 0 ? +j.usage.cost : ((j.usage?.prompt_tokens || 0) * 1e-6 + (j.usage?.completion_tokens || 0) * 2e-6) * (1 + OPENROUTER_FEE) + (e.web ? 0.005 : 0);
  charge('model', `${e.name} (${e.model})`, { units: (j.usage?.prompt_tokens || 0) + (j.usage?.completion_tokens || 0), cost });
  return { text: String(msg.content || '').trim(), citations: cites, cost };
}

async function aiProbe(sc, W, setStage) {
  if (!cred('openrouter_key')) { setStage('ai', { state: 'skipped', note: 'Needs an OpenRouter key (Settings).' }); return; }
  const P = AI_PLAN[sc.depth] || AI_PLAN.standard;
  const engines = ENGINES.slice(0, P.engines); const qs = prompts(sc.type, listName(sc), sc.context, W);
  const pick = qs.filter((p) => p.kind !== 'discovery').slice(0, P.prompts - (qs.some((p) => p.kind === 'discovery') ? 1 : 0)).concat(qs.filter((p) => p.kind === 'discovery'));
  const jobs = [];
  for (const e of engines) {
    // Perplexity answers from a live search: give it the news question first.
    const mine = e.web ? [...qs.filter((p) => p.kind === 'news'), ...pick.filter((p) => p.kind !== 'news')].slice(0, P.web) : pick;
    for (const p of mine) for (let r = 0; r < (P.repeats || 1); r++) jobs.push({ e, p, r });
  }
  setStage('ai', { state: 'running', total: jobs.length, done: 0 });
  let done = 0, failed = 0; const errors = new Set();
  const ins = q('INSERT OR REPLACE INTO score_ai(scorecard_id,engine,model,prompt_kind,prompt,answer,citations,cost,at) VALUES(?,?,?,?,?,?,?,?,?)');
  await pool(jobs, 8, async ({ e, p, r }) => {
    // Inside the run's budget: keep a cent back for the model calls still to come.
    const left = budgetFor(sc.story_id) == null ? Infinity : budgetFor(sc.story_id) - storyCost(sc.story_id).total;
    if (left < (e.web ? 0.02 : 0.01)) { failed++; errors.add('the run budget is used'); return; }
    // A repeat is stored as "kind#2", "kind#3": the same question asked again.
    try { const a = await askEngine(e, p.text); ins.run(sc.id, e.name, e.model, p.kind + (r ? '#' + (r + 1) : ''), p.text, a.text, JSON.stringify(a.citations), a.cost, now()); }
    catch (err) { failed++; errors.add(err.message.slice(0, 120)); }
    setStage('ai', { state: 'running', total: jobs.length, done: ++done });
  });
  setStage('ai', { state: failed === jobs.length ? 'failed' : 'done', total: jobs.length, done: jobs.length - failed, note: errors.size ? [...errors].join('; ') : null });
}

// ---------- Podcasts: Apple's public search API (no key, no cost)
async function podcasts(sc, W, match, setStage) {
  setStage('podcasts', { state: 'running' });
  const out = [];
  for (const country of scDepth(sc.depth).countries) for (const term of coreNames(sc).slice(0, 4)) {
    const u = `https://itunes.apple.com/search?term=${encodeURIComponent(term)}&media=podcast&entity=podcastEpisode&limit=200&country=${country}`;
    const j = await fetch(u, { signal: AbortSignal.timeout(20000) }).then((r) => r.json()).catch(() => null);
    for (const e of j?.results || []) {
      const t = Date.parse(e.releaseDate); const text = stripTags([e.trackName, e.shortDescription || e.description].filter(Boolean).join('. ')).slice(0, 900);
      if (!inWindow(t, W) || !match(text)) continue;
      out.push({ id: 'pod:' + e.trackId, channel: 'podcast', media: 'earned', platform: 'Apple Podcasts', outlet: e.collectionName || '', url: e.trackViewUrl || e.episodeUrl || null, posted: t, text,
        lang: detectLang(text), segment: 'Podcasters', reach: 0, credibility: 0.55, extra: { minutes: e.trackTimeMillis ? Math.round(e.trackTimeMillis / 60000) : null, country } });
    }
  }
  const seen = new Set(); const uniq = out.filter((x) => !seen.has(x.id) && seen.add(x.id));
  setStage('podcasts', { state: 'done', n: uniq.length }); return uniq;
}

// ---------- Attention: Wikipedia page views a day (public API, no key)
async function attention(sc, W, setStage) {
  if (sc.type === 'problem') { setStage('attention', { state: 'skipped', note: 'Page views are read for brands and people.' }); return null; }
  setStage('attention', { state: 'running' });
  const H = { 'User-Agent': 'NarrativeAI/1.0 (https://fourdm.com; research)', 'Api-User-Agent': 'NarrativeAI/1.0 (https://fourdm.com)' };
  const s = await fetch(`https://en.wikipedia.org/w/api.php?action=query&list=search&srsearch=${encodeURIComponent(coreNames(sc)[0] || sc.entity)}&srlimit=3&format=json&origin=*`, { headers: H, signal: AbortSignal.timeout(15000) }).then((r) => r.json()).catch(() => null);
  const first = (coreNames(sc)[0] || sc.entity).toLowerCase().split(/\s+/)[0];
  const hit = (s?.query?.search || []).find((x) => x.title.toLowerCase().includes(first));
  if (!hit) { setStage('attention', { state: 'done', n: 0, note: 'No Wikipedia article found.' }); return null; }
  const d = (t) => ymd(t).replace(/-/g, '');
  const j = await fetch(`https://wikimedia.org/api/rest_v1/metrics/pageviews/per-article/en.wikipedia/all-access/user/${encodeURIComponent(hit.title.replace(/ /g, '_'))}/daily/${d(W.from)}/${d(Math.min(W.to, now()))}`, { headers: H, signal: AbortSignal.timeout(15000) }).then((r) => r.json()).catch(() => null);
  const series = (j?.items || []).map((x) => ({ date: `${x.timestamp.slice(0, 4)}-${x.timestamp.slice(4, 6)}-${x.timestamp.slice(6, 8)}`, views: x.views }));
  setStage('attention', { state: 'done', n: series.length, note: `Wikipedia: ${hit.title}` });
  return { article: hit.title, series };
}

// ---------- Google's results page, from the story's own Google run (a cache hit, so free)
const searchHold = new Map(), appHold = new Map();
// The search page, made robust. Measured failures: the Apify account at its monthly limit (every run refused with a
// 403), the Google collector timing out on five pages, and the run budget used before the page was read. So:
//   1. the account is checked first, and at its limit the page goes straight to the fallback with the reason;
//   2. five pages are asked for; on a time-out, an error or an empty answer, two pages with a longer time limit (a
//      smaller page set finishes where five did not); the budget for it is held from the start of the build;
//   3. if neither returns, the subject's last good search page from the past 14 days is used, marked with its date,
//      so the scorecard always has one; only with no earlier page does the stage fail, naming every attempt.
const SEARCH_TRIES = [{ pages: 5, deadlineMs: 150000 }, { pages: 2, deadlineMs: 240000 }];
const transient = (m) => !/monthly (usage )?limit|run budget|No Apify token|cap of/i.test(m);
async function serp(sc, plan, W, setStage) {
  if (!apifyReady('google')) { setStage('search', { state: 'skipped', note: 'Google (Apify) is off in Settings.' }); return { mentions: [], page: null }; }
  setStage('search', { state: 'running' });
  let items = []; const tried = [];
  const ac = await apifyAccount();
  if (ac.atLimit) { searchHold.get(sc.id)?.(); tried.push(ac.reason); }
  else for (const [k, t] of SEARCH_TRIES.entries()) {
    try {
      items = (await runActor('google', googleInput(plan, t.pages, W.from), { maxItems: t.pages, deadlineMs: t.deadlineMs, held: k === 0 ? searchHold.get(sc.id) : null })).items;
      if (items.some((pg) => (pg.organicResults || []).length)) break;
      tried.push(`${t.pages} pages: no results`); items = [];
    } catch (e) { tried.push(`${t.pages} pages: ${String(e.message).slice(0, 140)}`); if (!transient(e.message)) break; if (k === 0) setStage('search', { state: 'running', note: 'First try did not answer; trying a smaller page set' }); }
  }
  if (!items.length) {
    const old = lastGoodSearch(sc);
    if (old) { setStage('search', { state: 'done', n: old.mentions.length, note: `Using the search page of ${new Date(old.at).toISOString().slice(0, 10)} (${old.page.results} results): this run could not read one (${tried.join('; ')})` }); return { mentions: old.mentions, page: { ...old.page, stale: { from: old.id, at: old.at, why: tried.join('; ') } } }; }
    setStage('search', { state: 'failed', note: tried.join('; ') || 'no results' }); return { mentions: [], page: null };
  }
  const mentions = []; const organic = []; const paa = []; const related = []; let overview = null;
  for (const pg of items) {
    for (const o of pg.organicResults || []) organic.push({ host: hostOf(o.url), url: o.url, title: o.title, position: o.position });
    for (const a of pg.paidResults || []) mentions.push({ id: 'sad:' + h(a.url + a.title), channel: 'paid', media: 'paid', platform: 'Google search ads', outlet: a.displayedUrl || hostOf(a.url), url: a.url, posted: null,
      text: stripTags([a.title, a.description].filter(Boolean).join('. ')), segment: 'Advertisers', reach: 0, credibility: 0.4, extra: { position: a.adPosition } });
    for (const x of pg.peopleAlsoAsk || []) { paa.push(x.question); mentions.push({ id: 'paa:' + h(x.question), channel: 'search', media: 'earned', platform: 'Google: People also ask', outlet: hostOf(x.url) || 'google', url: x.url || null, posted: null,
      text: stripTags([x.question, x.answer].filter(Boolean).join(' — ')).slice(0, 700), segment: 'Searchers', reach: 0, credibility: 0.5 }); }
    for (const r of pg.relatedQueries || []) related.push(r.title);
    if (!overview && (pg.aiOverview?.content || pg.aiOverview?.text)) overview = { text: stripTags(pg.aiOverview.content || pg.aiOverview.text).slice(0, 1500), sources: (pg.aiOverview.sources || []).map((s) => s.url || s.link).filter(Boolean).slice(0, 10) };
  }
  if (overview) mentions.push({ id: 'aio:' + sc.id, channel: 'ai', media: 'ai', platform: 'Google AI Overview', outlet: 'Google', url: null, posted: null, text: overview.text, segment: 'AI engines', reach: 0, credibility: 0.6, extra: { citations: overview.sources.map(hostOf) } });
  const slugs = namesOf(sc).map(slugOf).filter(Boolean); const isOwn = (host) => slugs.some((x) => host.replace(/[^a-z0-9]/g, '').includes(x));
  const page = { organic: organic.slice(0, 30), owned: organic.filter((o) => isOwn(o.host)).length, results: organic.length,
    topOwned: organic.find((o) => isOwn(o.host))?.position || null, paa: [...new Set(paa)].slice(0, 12), related: [...new Set(related)].slice(0, 12), overview: !!overview, ads: mentions.filter((m) => m.channel === 'paid').length };
  setStage('search', { state: 'done', n: mentions.length, note: `${organic.length} results read; ${page.ads} search ads, ${page.paa.length} questions people ask` });
  return { mentions, page };
}

// The subject's latest search page from another scorecard in the past 14 days, with its search ads and questions.
function lastGoodSearch(sc) {
  const k = subjectKey(sc);
  const row = q("SELECT id, data, updated FROM scorecards WHERE id != ? AND status = 'ready' AND updated > ? AND json_extract(data,'$.serp') IS NOT NULL ORDER BY updated DESC").all(sc.id, now() - 14 * 86400e3)
    .find((r) => { try { return subjectKey(load(r.id)) === k && !JSON.parse(r.data).serp?.stale; } catch { return false; } });
  if (!row) return null;
  const page = JSON.parse(row.data).serp;
  const mentions = q("SELECT * FROM score_mentions WHERE scorecard_id=? AND (id LIKE 'sad:%' OR id LIKE 'paa:%' OR id LIKE 'aio:%')").all(row.id).map(rowToMention).map((m) => (String(m.id).startsWith('aio:') ? { ...m, id: 'aio:' + sc.id } : m));
  return { id: row.id, at: row.updated, page, mentions };
}

// ---------- The subject's own app: public Google Play reviews (talk addressed to the subject itself). For news and
// media subjects (most talk near a channel is about the news) and app-led brands. The app is found through Play's
// app pages (robots.txt allows /store/apps/details; its search page is closed, so one Google page finds candidates) and kept only when its title carries the
// subject's name in any of its spellings; its reviews in the window come through Apify (about $0.00013 each).
const APP_LED = /\b(app|apps|platform|fintech|bank|banking|telecom|ott|streaming|delivery|commerce|marketplace|payments?|wallet|edtech|gaming)\b/i;
async function appReviews(sc, plan, W, setStage) {
  const P = plan?.profile;
  if (sc.type !== 'brand' || !(isMediaProfile(P) || APP_LED.test(P?.sector || ''))) { setStage('apps', { state: 'skipped', note: 'Not a media or app-led brand' }); return []; }
  if (!apifyReady('play_reviews')) { setStage('apps', { state: 'skipped', note: 'Google Play reviews are off in Settings.' }); return []; }
  setStage('apps', { state: 'running', note: 'Finding the subject\'s app on Google Play' });
  const match = nameMatcher(sc, plan); const name = coreNames(sc)[0] || sc.entity;
  // Play's robots.txt closes its search page, so the app is found with one Google results page (site:play.google.com).
  let ids = [];
  try { const r = await runActor('google', { ...googleInput(plan, 1, null), queries: `site:play.google.com/store/apps ${[name, ...(P?.native_names || []).map((n) => n.name)].slice(0, 2).map((n) => `"${n}"`).join(' OR ')}` }, { maxItems: 1, held: appHold.get(sc.id) });
    ids = [...new Set(r.items.flatMap((pg) => pg.organicResults || []).map((o) => String(o.url || '').match(/[?&]id=([a-zA-Z0-9._]+)/)?.[1]).filter(Boolean))].slice(0, 4); } catch {}
  let app = null;
  for (const id of ids) {
    const d = await politeFetch(`https://play.google.com/store/apps/details?id=${id}&hl=en&gl=IN`, { timeout: 15000, priority: 'high' }).catch(() => null);
    const title = (String(d?.text || '').match(/<title[^>]*>([^<]+)<\/title>/i)?.[1] || '').replace(/\s*-\s*Apps on Google Play\s*$/i, '').replace(/&amp;/g, '&').trim();
    if (title && match(title)) { app = { id, title }; break; }
  }
  if (!app) { setStage('apps', { state: 'done', n: 0, note: 'No Google Play app carrying the subject\'s name' }); return []; }
  const max = { light: 30, standard: 60 }[sc.depth] || 150; const days = Math.max(1, Math.ceil((now() - W.from) / 86400e3));
  let items = [];
  try { items = (await runActor('play_reviews', { appIdOrUrl: app.id, sortBy: 'newest', maxReviews: max, pagesToScrape: Math.ceil(max / 100) + 1, reviewsPerPage: Math.min(100, Math.max(10, max)), recentDays: days, uniqueOnly: true }, { maxItems: max })).items; }
  catch (e) { setStage('apps', { state: 'failed', note: e.message.slice(0, 160) }); return []; }
  const url = `https://play.google.com/store/apps/details?id=${app.id}`;
  const out = items.map((x) => ({ id: 'app:' + (x.reviewId || h(x.body + x.date)), channel: 'reviews', media: 'earned', platform: 'google play', outlet: app.title, url, posted: when(x.timestamp, x.date), text: String(x.body || '').slice(0, 1500),
    lang: detectLang(String(x.body || '')), segment: 'Customers & users', reach: 1 + num(x.helpfulCounts), credibility: 0.6, tagged: 0, extra: { rating: x.rating ?? null, version: x.appVersion || null, app: app.id } }))
    .filter((m) => m.text.length >= 3 && (!m.posted || inWindow(m.posted, W)));
  setStage('apps', { state: 'done', n: out.length, note: `${out.length} Google Play reviews of ${app.title}` });
  return out;
}

// ---------- Paid media through Apify. Meta at Standard only when the run budget still has room.
async function ads(sc, W, setStage) {
  const d = depthOf({ depth: sc.depth }); const out = []; const notes = [];
  const left = () => (budgetFor(sc.story_id) == null ? Infinity : budgetFor(sc.story_id) - storyCost(sc.story_id).total);
  const L = scDepth(d.id); const n = L.meta, ng = L.google;
  setStage('ads', { state: 'running' });
  const jobs = [];
  if (n && apifyReady('meta_ads') && (d.id !== 'standard' || left() > 0.045)) jobs.push((async () => {
    const input = { searchQueries: coreNames(sc).slice(0, 4), country: 'IN', activeStatus: 'all', mediaType: 'all', searchType: 'keyword_exact_phrase', sortBy: 'impressions', maxAds: n, onlyAdsNewerThan: W.fromDate, includeAdDetails: d.id !== 'standard' && d.id !== 'light' };
    if (W.to < now() - DAY) input.onlyAdsOlderThan = W.toDate;
    const r = await runActor('meta_ads', input, { maxItems: n, deadlineMs: n > 100 ? 240000 : 120000 });
    for (const a of r.items) {
      const text = stripTags([a.adText, a.body, a.snapshot?.body?.text, a.title, a.snapshot?.title, a.linkDescription, a.caption].filter((x) => typeof x === 'string').join('. ')).slice(0, 700);
      const page = a.pageName || a.page_name || a.snapshot?.page_name || a.advertiser || '';
      out.push({ id: 'mad:' + (a.adArchiveId || a.ad_archive_id || a.id || h(page + text)), channel: 'paid', media: 'paid', platform: 'Meta ads', outlet: page, url: a.adLibraryUrl || a.url || null,
        posted: when(a.startDate, a.start_date, a.startDateString), text: text || page, segment: 'Advertisers', reach: num(a.impressions?.lowerBound, a.impressionsLowerBound, a.reach_estimate, 0), credibility: 0.4,
        extra: { platforms: a.publisherPlatforms || a.publisher_platforms || null, active: a.isActive ?? a.is_active ?? null, spend: a.spend || null, demographics: a.demographicDistribution || a.demographic_distribution || null, regions: a.deliveryByRegion || a.delivery_by_region || null } });
    }
    notes.push(`${r.items.length} Meta ads`);
  })().catch((e) => notes.push('Meta ads: ' + e.message)));
  if (ng && apifyReady('google_ads')) jobs.push((async () => {
    const cut = now() - 365 * DAY; const input = { queries: coreNames(sc).slice(0, 4), resultType: 'ads', region: 'IN', maxAdsPerSearch: ng, maxAdvertisersPerQuery: ng > 100 ? 10 : 3, includeAdText: true, includeDetails: false };
    if (W.from > cut) input.startDate = W.fromDate; if (W.to > cut) input.endDate = ymd(Math.min(W.to, now()));
    const r = await runActor('google_ads', input, { maxItems: ng, deadlineMs: 240000 });
    for (const a of r.items) {
      const text = stripTags([a.adText, a.text, a.headline, a.title, a.description].filter((x) => typeof x === 'string').join('. ')).slice(0, 700);
      const adv = a.advertiserName || a.advertiser || '';
      out.push({ id: 'gad:' + (a.creativeId || a.adId || a.id || h(adv + text)), channel: 'paid', media: 'paid', platform: 'Google ads (' + String(a.adFormat || a.format || 'any').toLowerCase() + ')', outlet: adv, url: a.adUrl || a.url || null,
        posted: when(a.lastShown, a.firstShown, a.lastShownDate), text: text || adv, segment: 'Advertisers', reach: 0, credibility: 0.4, extra: { first: a.firstShown || null, last: a.lastShown || null, regions: a.regionStats || null } });
    }
    notes.push(`${r.items.length} Google ads`);
  })().catch((e) => notes.push('Google ads: ' + e.message)));
  await Promise.all(jobs);
  setStage('ads', { state: jobs.length ? 'done' : 'skipped', n: out.length, note: jobs.length ? notes.join('; ') : d.id === 'light' ? 'Ad libraries are read from Standard depth.' : 'Skipped to keep the run within its budget.' });
  return out;
}

// ---------- Assembling the mentions
const CHANNEL_OF_CATEGORY = { major: 'news', tv: 'news', regional: 'news', regional_portal: 'news', smaller: 'news', city: 'news', portal: 'news', digital: 'news', global: 'news', trade: 'news', official: 'official', pr: 'pr' };
const TIER = { major: [0.8, 5e4], tv: [0.65, 5e4], regional: [0.7, 2e4], regional_portal: [0.6, 1e4], smaller: [0.6, 5e3], city: [0.65, 5e3], portal: [0.6, 1e4], digital: [0.65, 1e4], global: [0.8, 3e4], trade: [0.65, 1e4], official: [0.85, 5e3], pr: [0.4, 500], other: [0.45, 1e3] };
const BLOG = /(medium\.com|substack\.com|blogspot\.|wordpress\.|tumblr\.com|ghost\.io|hashnode|blog)/i;
const PRWIRE = /(prnewswire|businesswire|globenewswire|newswire|prlog|einpresswire|pr\.com|press-release|pressrelease|newsvoir|pib\.gov)/i;
const FORUM = /(forum|community|discuss|team-bhp|mouthshut|quora|reddit|tripadvisor|justdial|glassdoor|ambitionbox|trustpilot)/i;
const SEGMENT = { audience: 'Public (people)', public: 'Public figures & creators', creator: 'Public figures & creators', influencer: 'Public figures & creators', broadcaster: 'News & media accounts', 'news account': 'News & media accounts',
  'repeat poster': 'Repeat posters (possible automation)', 'web post': 'Forum & community posters', 'web page': 'Websites' };

const state = (placeId) => { if (!placeId) return null; const c = chain(placeId); const st = c.find((p) => p.level === 'state'); return st ? st.name : (c.find((p) => p.level === 'country')?.name || null); };
const city = (placeId) => { if (!placeId) return null; const c = chain(placeId); return c.find((p) => p.level === 'city')?.name || null; };
const aboutOf = (text) => { const a = resolveAbout(String(text || '').slice(0, 3000))[0]; return a ? { state: state(a.place), city: city(a.place) } : { state: null, city: null }; };

function assemble(sc, plan, W, extra) {
  // The subject's own accounts: its names, and the shows, sub-brands and accounts the subject profile lists (a
  // channel's programme account "@PT Nerpadapesu" is the channel's own voice, not a viewer's).
  const match = matcherFor(sc, plan); const slugs = [...namesOf(sc), ...(plan?.profile?.own_names || [])].map(slugOf).filter(Boolean); const owned = (s) => { const x = String(s || '').toLowerCase().replace(/[^a-z0-9]/g, ''); return slugs.some((y) => x.includes(y)); };
  const out = [];
  // News, PR, blogs, official and other websites: the story's documents that name the subject.
  const docs = q('SELECT d.id, d.url, d.host, d.title, d.summary, substr(d.body,1,6000) body, d.published, d.lang, d.source_id FROM story_documents sd JOIN documents d ON d.id=sd.document_id WHERE sd.story_id=?').all(sc.story_id);
  // A document's narrative: the one most of its claims belong to, among the story's named narratives (claims
  // also carry ids of small clusters that never became a narrative).
  const known = new Set((JSON.parse(q('SELECT data FROM stories WHERE id=?').get(sc.story_id)?.data || '{}').narratives || []).map((n) => n.id));
  const narrByDoc = new Map();
  for (const c of q('SELECT evidence, sub_narrative FROM claims WHERE story_id=? AND sub_narrative IS NOT NULL').all(sc.story_id)) for (const e of JSON.parse(c.evidence || '[]')) { const m = narrByDoc.get(e.doc) || new Map(); m.set(c.sub_narrative, (m.get(c.sub_narrative) || 0) + 1); narrByDoc.set(e.doc, m); }
  for (const d of docs) {
    const full = [d.title, d.summary, d.body].filter(Boolean).join('. ');
    if (!match(full) || (d.published && !inWindow(d.published, W))) continue;
    const cat = categoryFor(d); const src = sourceForHost(d.host);
    let channel = CHANNEL_OF_CATEGORY[cat] || 'websites';
    if (PRWIRE.test(d.host + d.url)) channel = 'pr'; else if (BLOG.test(d.host)) channel = 'blogs'; else if (channel === 'websites' && FORUM.test(d.host)) channel = 'forums';
    const isOwned = owned(d.host);
    const [cred0, reach] = TIER[cat] || TIER.other;
    const ctx = context(full, match);
    const ab = aboutOf(full); const nm = narrByDoc.get(d.id);
    out.push({ id: 'doc:' + d.id, channel: isOwned ? 'owned site' : channel, media: isOwned ? 'owned' : 'earned', platform: channel === 'news' ? 'web news' : channel, outlet: src?.name || d.host.replace(/^www\./, ''), url: d.url, posted: d.published || null,
      text: ctx, lang: d.lang || detectLang(ctx), segment: isOwned ? 'Brand & PR' : { news: 'Journalists & media', official: 'Government & officials', pr: 'Brand & PR', blogs: 'Bloggers & publishers', forums: 'Forum & community posters' }[channel] || 'Websites',
      reach, credibility: cred0, geo_about: ab.state, city: ab.city, geo_from: src?.region && !/national/i.test(src.region) ? src.region.replace(/^.*\(|\)$/g, '') : (src?.country === 'IN' ? 'India (national)' : null),
      narrative: nm ? ([...nm].filter(([k]) => known.has(k)).sort((a, b) => b[1] - a[1])[0]?.[0] ?? null) : null });
  }
  // Social, video, comments, Reddit, Quora and Google's web results: the story's posts.
  const narrs = (JSON.parse(q('SELECT data FROM stories WHERE id=?').get(sc.story_id)?.data || '{}').narratives || []).filter((n) => n.keywords?.length);
  const narrOf = (text) => { const t = String(text || '').toLowerCase(); let best = null, bh = 1; for (const n of narrs) { const hits = n.keywords.filter((k) => t.includes(String(k).toLowerCase())).length; if (hits > bh) { bh = hits; best = n.id; } } return best; };
  const posts = q(`SELECT id, platform, author, text, url, posted, collected, engagement, sentiment, stance, emotion, lang, geo_from, source_type, parent, COALESCE(scored,0) scored FROM social_items WHERE story_id=? AND COALESCE(relevant,1)=1 AND dup_of IS NULL`).all(sc.story_id);
  const titleOf = new Map(posts.filter((p) => !p.parent).map((p) => [p.id, p.text]));
  for (const p of posts) {
    // A Google result without a date of its own is stamped with the time it was collected: treat it as undated.
    if (p.posted && p.collected && Math.abs(p.posted - p.collected) < 15 * 60e3) p.posted = null;
    if (p.posted && !inWindow(p.posted, W)) continue;
    let channel = { youtube: p.id.startsWith('ytv:') ? 'video' : 'comments', reddit: 'reddit', quora: 'quora' }[p.platform] || 'social';
    if (p.parent && ['facebook', 'instagram'].includes(p.platform)) channel = 'comments';
    if (p.platform === 'google') channel = p.source_type === 'web post' ? 'forums' : p.source_type === 'news account' ? 'news' : 'websites';
    const isOwned = owned(p.author) || (p.platform === 'google' && owned(hostOf(p.url)));
    const ab = aboutOf(p.text);
    const stance = p.stance === 'questions' ? 'questioning' : p.sentiment > 0.15 ? 'favourable' : p.sentiment < -0.15 ? 'critical' : 'neutral';
    out.push({ id: 'soc:' + p.id, channel: isOwned && channel !== 'comments' ? (p.platform === 'google' ? 'owned site' : 'owned social') : channel, media: isOwned ? 'owned' : channel === 'social' || channel === 'comments' || channel === 'video' ? 'shared' : 'earned',
      platform: p.platform, outlet: p.author?.startsWith('@') ? p.author : p.platform === 'google' ? hostOf(p.url) : '', url: p.url, posted: p.posted, text: p.text, sentiment: p.sentiment, stance, emotion: p.emotion, lang: p.lang,
      segment: isOwned ? 'Brand & PR' : SEGMENT[p.source_type] || (p.author?.startsWith('@') ? 'Public figures & creators' : 'Public (people)'), reach: p.engagement || 0,
      credibility: p.source_type === 'news account' || p.source_type === 'broadcaster' ? 0.7 : p.author?.startsWith('@') ? 0.55 : p.source_type === 'repeat poster' ? 0.2 : 0.45,
      geo_from: state(p.geo_from), geo_about: ab.state, city: ab.city || city(p.geo_from), narrative: narrOf(p.text),
      // The story judged a comment by its video; a scorecard asks whether it is about the subject itself, so
      // anything that does not name the subject is read again, with the post it sits under.
      tagged: p.scored && match(p.text) ? 1 : 0, under: p.parent ? String(titleOf.get(p.parent) || '').slice(0, 160) : null });
  }
  // AI answers: one mention per answer.
  for (const a of q('SELECT * FROM score_ai WHERE scorecard_id=?').all(sc.id)) {
    out.push({ id: `ai:${a.engine}:${a.prompt_kind}`, channel: 'ai', media: 'ai', platform: a.engine, outlet: a.engine, url: null, posted: null, text: a.answer.slice(0, 1800), lang: 'en', segment: 'AI engines', reach: 0, credibility: 0.6,
      extra: { prompt: a.prompt_kind, citations: JSON.parse(a.citations || '[]').map(hostOf) } });
  }
  for (const m of extra) out.push({ ...m, geo_about: m.geo_about ?? aboutOf(m.text).state, lang: m.lang || detectLang(m.text || '') });
  // An advertiser that is the subject is the subject's own paid media.
  for (const m of out) if (m.channel === 'paid' && owned(m.outlet)) m.segment = 'Brand & PR';
  return out;
}

// The sentences that name the subject, so a long article is read for what it says about it.
function context(text, match) {
  const ss = String(text).replace(/\s+/g, ' ').split(/(?<=[.!?।])\s+/);
  const hit = ss.map((s, i) => (match(s) ? i : -1)).filter((i) => i >= 0);
  if (!hit.length) return ss.slice(0, 3).join(' ').slice(0, 700);
  const keep = new Set(hit.slice(0, 4).flatMap((i) => [i - 1, i, i + 1]).filter((i) => i >= 0 && i < ss.length));
  return [ss[0], ...[...keep].sort((a, b) => a - b).map((i) => ss[i])].filter((v, i, a) => a.indexOf(v) === i).join(' ').slice(0, 900);
}

// ---------- Reading each mention the story did not already score: tone toward the subject, stance, emotion,
// narrative, and how it frames the subject. One cheap model, in batches; then three checks:
//   1. Tone is toward the subject, not the mood of the topic (the instruction says so in plain terms: in a
//      hand check, news of a scandal the subject was exposing was scored as negative about the subject).
//   2. Every negative reading is read again, independently, by a model of another family that must say
//      who the criticism is aimed at; when it is not the subject, the mention is not counted as negative.
//      How often the two readers agree is reported with the scorecard.
//   3. Every mention the model did not read (past its cap, or a batch that failed) still gets a relevance
//      check, so name clashes ("Vijayalakshmi" for Vijay) do not enter the counts through the word list.
const EMO = ['anger', 'fear', 'sadness', 'disgust', 'joy', 'trust', 'surprise', 'anticipation', 'humour', 'neutral'];
const TAG_SCHEMA = { type: 'object', additionalProperties: false, required: ['items'], properties: { items: { type: 'array', items: { type: 'object', additionalProperties: false, required: ['i', 'tone', 'stance', 'emotion', 'narrative', 'frame', 'mentioned'],
  properties: { i: { type: 'integer' }, tone: { type: 'integer', minimum: -2, maximum: 2 }, stance: { type: 'string', enum: ['favourable', 'critical', 'neutral', 'mixed', 'questioning'] }, emotion: { type: 'string', enum: EMO }, narrative: { type: 'string' }, frame: { type: 'string' }, mentioned: { type: 'boolean' } } } } } };
const REREAD_SCHEMA = { type: 'object', additionalProperties: false, required: ['items'], properties: { items: { type: 'array', items: { type: 'object', additionalProperties: false, required: ['i', 'target', 'tone'],
  properties: { i: { type: 'integer' }, target: { type: 'string', enum: ['subject', 'someone else', 'no one'] }, tone: { type: 'integer', minimum: -2, maximum: 2 } } } } } };
const NARR_SCHEMA = { type: 'object', additionalProperties: false, required: ['items'], properties: { items: { type: 'array', items: { type: 'object', additionalProperties: false, required: ['i', 'narrative'], properties: { i: { type: 'integer' }, narrative: { type: 'string' } } } } } };
// Mentions are often in Indian languages, or typed in Latin letters (Hinglish, Tanglish): the readers are told so.
const LANG_BASE = 'Items may be in Hindi, Tamil, Telugu or other Indian languages, or typed in Latin letters (Hinglish such as "bike bahut mast hai", Tanglish such as "romba nalla irukku"); read them in that language.';
const LANG_NAME = { en: 'English', hi: 'Hindi', ta: 'Tamil', te: 'Telugu', kn: 'Kannada', ml: 'Malayalam', mr: 'Marathi', bn: 'Bengali', gu: 'Gujarati', pa: 'Punjabi', ur: 'Urdu', or: 'Odia', as: 'Assamese' };
// The readers are told what the subject profile says about language: which one most items will be in, and the
// subject's name in that script, so a Tamil item is read as Tamil and not as noise.
const profileOfSc = (sc) => { try { return planOfStory(sc.story_id).profile || null; } catch { return null; } };
// A news channel, paper or publisher: its "works" are the stories it reports, and nearly every comment under its
// videos reacts to the story (a minister, a crime, the rain), not to the channel. Measured on a Tamil channel:
// comments praising the Chief Minister were read as praise of the channel and lifted its score.
const MEDIA_RULE = 'This subject is a news or media outlet. An item is about it only when it speaks of the outlet itself: its reporting, accuracy, bias, anchors, coverage choices, or thanks, praise or complaints addressed to it. A reaction to the events, people or parties in a story it reported (praising or attacking a politician, grieving a crime, discussing the weather) is NOT about the outlet: mark it as not about the subject. A report that only cites the outlet as its source is about it, with neutral tone. A review of its app, website or service is about it. The outlet reporting bad news is not bad news about the outlet.';
const isMedia = isMediaProfile;
// A short comment (praise, emoji, "true") under a post about the subject reacts to the subject, except under a news
// outlet's own videos, where it reacts to the story: "Super CM 🎉" under a channel's report is about the minister.
const shortRule = (sc, sentence = false) => {
  const t = isMedia(profileOfSc(sc))
    ? 'a comment with little or no text, such as praise or emoji, under the outlet\'s own news post reacts to the story in it, so it is NOT about the outlet unless it addresses the outlet ("thanks PT", "your anchor")'
    : 'a comment with little or no text, such as praise, emoji or "true", under a post about the subject, is about the subject';
  return sentence ? t[0].toUpperCase() + t.slice(1) + '.' : t;
};
// What the readers are told about the subject beyond its name: the profile's reading notes, the media rule, and
// which language most items will be in. Said once per prompt.
function langNote(sc) {
  const P = profileOfSc(sc);
  const notes = [isMedia(P) && MEDIA_RULE, P?.reading_notes].filter(Boolean).join(' ');
  return [notes, langOnly(P)].filter(Boolean).join(' ');
}
function langOnly(P) {
  if (!P || P.primary_language === 'en') return LANG_BASE;
  const L = LANG_NAME[P.primary_language] || P.primary_language;
  const mix = (P.language_mix || []).filter((m) => m.share >= 0.1).map((m) => `${LANG_NAME[m.lang] || m.lang} about ${Math.round(100 * m.share)}%`).join(', ');
  return `This subject is talked about mostly in ${L}${mix ? ` (expected: ${mix})` : ''}: expect items in ${L} script and in ${L} typed in Latin letters${P.native_names?.length ? `; its name is written ${P.native_names.map((n) => `"${n.name}"`).join(' or ')}` : ''}. ${LANG_BASE}`;
}
const REL_SCHEMA = { type: 'object', additionalProperties: false, required: ['about'], properties: { about: { type: 'array', items: { type: 'integer' } } } };
// Who the subject is, for the readers: its names as the story found them written, and the scorecard's context as
// background only (a context such as "perception as Chief Minister" must not make his films count as off-topic).
function subjectLine(sc) {
  let plan = null; try { plan = planOfStory(sc.story_id); } catch {}
  const aka = [...new Set([...namesOf(sc), ...(plan?.hashtags || [])].map((x) => String(x).trim()))]
    .filter((x) => x.length > 3 && !/^being$/i.test(x) && x.toLowerCase() !== String(sc.entity).toLowerCase()).slice(0, 8);
  const P = plan?.profile; const native = (P?.native_names || []).map((n) => n.name).filter((n) => !aka.includes(n));
  const about = P ? [P.sector && `sector: ${P.sector}`, P.region && `audience in ${P.region}`, P.competitors?.length && `rivals: ${P.competitors.slice(0, 4).join(', ')}`].filter(Boolean).join('; ') : '';
  return `${sc.entity} (${TYPES[sc.type].name.toLowerCase()}${aka.length || native.length ? '; also written as ' + [...aka, ...native].join(', ') : ''}${about ? '; ' + about : ''}${sc.context ? `; background: ${sc.context}, which does not narrow what counts as being about the subject` : ''})`;
}
// What "tone toward the subject" means, given to both readers.
const toneRule = (subj, type) => type === 'problem'
  ? `Tone is about the problem ${subj}: negative when the item describes harm, failure or worry about it; positive when it describes relief, progress or a fix.`
  : `Tone is toward ${subj} itself, not the mood of the topic. A scandal, crime, failure or attack in the item is negative toward ${subj} only when it blames, criticises or harms ${subj}. When ${subj} is the one criticising someone else, exposing a wrong, or acting against it, the tone toward ${subj} is neutral or positive. News that merely names ${subj} beside bad news is neutral. Requests, questions, sale listings and specifications with no opinion are neutral.`;
// reread: every mention is read again with the current rules (previous readings first, so the ones the model
// read before are the ones it reads again); a mention past the depth's limit keeps its earlier reading.
// A scorecard's narratives: the story's (found in the reporting) and those found in the conversation itself
// (owners, customers, fans), which the story's map does not see. Conversation ids start with "c".
export function narrativesFor(sc) {
  const story = (JSON.parse(storyRow(sc.story_id)?.data || '{}').narratives || []).map((n) => ({ id: n.id, label: n.label, thesis: n.thesis, source: 'story' }));
  return [...story, ...(sc.data?.socialNarratives || []).map((n) => ({ ...n, source: 'conversation' }))];
}

export async function tag(sc, mentions, narratives, setStage, { reread = false, rediscover = false, discover = true, consensus = true, stored = false } = {}) {
  if (reread) for (const m of mentions) if (m.extra?.second) { const { second, ...rest } = m.extra; m.extra = rest; }
  // AI answers are always read by the model (they are few, and the AI component rests on them).
  const ai1 = (l) => [...l.filter((m) => m.channel === 'ai'), ...l.filter((m) => m.channel !== 'ai')];
  const todo = ai1(reread ? [...mentions.filter((m) => m.tagged), ...mentions.filter((m) => !m.tagged)] : mentions.filter((m) => !m.tagged));
  const cap = scDepth(sc.depth).read;
  const list = todo.slice(0, cap);
  setStage('tagging', { state: 'running', total: list.length, done: 0 });
  const nlist = narratives.map((n) => `${n.id}: ${n.label}`).join('\n') || '(none)';
  const subj = subjectLine(sc);
  const line = (m, i) => `${i}. [${m.channel}${m.platform ? '/' + m.platform : ''}]${m.under ? ` (a comment under: "${m.under}")` : ''} ${String(m.text || '').slice(0, 520)}`;
  // 20 a batch: GPT-OSS reasons before it answers, and larger batches ran out of tokens. AI answers are long
  // (up to 520 characters each here), so they go four a batch: sixteen together failed every time.
  const isAI = (m) => m.channel === 'ai';
  const batchesOf = (l) => { const out = []; for (const [group, size] of [[l.filter(isAI), 4], [l.filter((m) => !isAI(m)), 20]]) for (let i = 0; i < group.length; i += size) out.push(group.slice(i, i + size)); return out; };
  const shuffled = (l) => { const a = [...l]; for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; } return a; };
  let done = 0; const work = list.length * (consensus ? 2 : 1);
  const sys = `You read mentions of one subject: ${subj}. For each numbered item return: i; tone toward the subject from -2 (very negative) to 2 (very positive); stance toward the subject (favourable, critical, neutral, mixed, questioning); the main emotion (${EMO.join(', ')}); narrative: the id of the narrative below it belongs to, or "none"; frame: how the item portrays the subject, in at most eight words; mentioned: whether the item is actually about this subject (false when it is about something else with a similar name; for a comment, true when it reacts to the subject — its products, works, people, service or the post's take on it — and false when it reacts to something else in the post, such as politics or another person; ${shortRule(sc)}). ${toneRule(subj, sc.type)} Judge only what the item says. ${langNote(sc)} Narratives:\n${nlist}\nReturn JSON only.`;
  // One reading of a batch into `sink` (mention → reading); nothing is written to the mentions here.
  const read = async (b, sink, retry = 2) => {
    try {
      const r = await complete('checker', [{ role: 'system', content: sys }, { role: 'user', content: b.map(line).join('\n') }], { schema: TAG_SCHEMA, maxTokens: 3200 });
      for (const it of r.json.items || []) { const m = b[it.i]; if (!m) continue;
        sink.set(m, { sentiment: Math.max(-1, Math.min(1, (it.tone || 0) / 2)), stance: it.stance, emotion: EMO.includes(it.emotion) ? it.emotion : 'neutral', frame: String(it.frame || '').slice(0, 80), offtopic: it.mentioned === false,
          narrative: it.narrative && it.narrative !== 'none' && narratives.some((n) => n.id === it.narrative) ? it.narrative : null }); }
    } catch {
      // Retried in halves, twice: a failed batch is usually one that ran out of tokens.
      if (retry && b.length > 1) { const h2 = Math.ceil(b.length / 2); await read(b.slice(0, h2), sink, retry - 1); await read(b.slice(h2), sink, retry - 1); }
    }
  };
  const pass = async (l, sink) => pool(batchesOf(l), 4, async (b) => { await read(b, sink); setStage('tagging', { state: 'running', total: work, done: (done += b.length) }); });
  // Consensus reading: the neighbours in a batch sway the reader (two readings in different batches agreed on tone
  // only 82–86% of the time). Every mention is read twice, the second time in a shuffled order so it sits with
  // other neighbours; where the two disagree on tone (negative / neutral / positive) or on relevance, a third
  // reading in yet another order settles it by majority.
  const A = new Map(), B = new Map(), C = new Map();
  await pass(list, A);
  const cons = { n: 0, agreed: 0, settled: 0, split: 0, single: 0 };
  if (consensus) {
    await pass(shuffled(list), B);
    const disputed = list.filter((m) => A.has(m) && B.has(m) && (toneClass(A.get(m).sentiment) !== toneClass(B.get(m).sentiment) || A.get(m).offtopic !== B.get(m).offtopic));
    if (disputed.length) { setStage('tagging', { state: 'running', note: `A third reading settles ${disputed.length} mentions the first two readings disagreed on` }); await pass(shuffled(disputed), C); }
  }
  const majority = (xs) => { const c = new Map(); for (const x of xs) c.set(x, (c.get(x) || 0) + 1); const [v, k] = [...c].sort((a, b) => b[1] - a[1])[0] || []; return k > xs.length / 2 ? v : undefined; };
  for (const m of list) {
    const rs = [A, B, C].map((x) => x.get(m)).filter(Boolean);
    if (!rs.length) continue;
    const ab = A.get(m) && B.get(m) ? toneClass(A.get(m).sentiment) === toneClass(B.get(m).sentiment) && A.get(m).offtopic === B.get(m).offtopic : null;
    if (rs.length === 1) { if (consensus) cons.single++; } else { cons.n++; if (ab) cons.agreed++; }
    const off = majority(rs.map((r) => r.offtopic)) ?? rs[0].offtopic;
    const on = rs.filter((r) => !r.offtopic);
    const cls = on.length ? majority(on.map((r) => toneClass(r.sentiment))) : undefined;
    if (rs.length === 3) { if (cls === undefined && on.length) cons.split++; else cons.settled++; }
    // Three different tones: the mention counts as neutral (no reading is trusted over another).
    const winners = cls === undefined ? (on.length ? [] : rs) : on.filter((r) => toneClass(r.sentiment) === cls);
    const pick = winners[0] || on[0] || rs[0];
    const sent = winners.length ? winners.reduce((t, r) => t + r.sentiment, 0) / winners.length : 0;
    const nar = majority(on.map((r) => r.narrative || 'none'));
    Object.assign(m, { sentiment: sent, stance: winners.length ? pick.stance : 'mixed', emotion: pick.emotion, frame: pick.frame, tagged: 1, offtopic: off });
    if (!m.narrative && nar && nar !== 'none') m.narrative = nar;
    if (rs.length > 1) m.extra = { ...(m.extra || {}), consensus: { reads: rs.length, tones: rs.map((r) => +r.sentiment.toFixed(2)) } };
  }
  // Every negative reading, including ones the story scored earlier, unless it was checked on a previous build.
  const checks = await secondRead(sc, mentions, subj, line, setStage);
  const rel = await relevance(sc, mentions.filter((m) => !m.tagged && !m.offtopic), subj);
  const found = discover ? await discoverConversation(sc, mentions, narratives, subj, { rediscover: rediscover || reread }) : { proposed: 0 };
  // From stored data, the tracked round already tried every mention it held: only newly read ones are tried again.
  const nar = await narrativePass(sc, stored ? list : mentions, narratives, subj, cap);
  const held = verifyConversation(mentions, narratives);
  const notes = [];
  if (cons.n) notes.push(`Each mention was read twice in different batches: the two readings agreed on ${cons.agreed} of ${cons.n} (${Math.round((100 * cons.agreed) / cons.n)}%); a third reading settled ${cons.settled}${cons.split ? `, and ${cons.split} with three different tones count as neutral` : ''}.${cons.single ? ` ${cons.single} were read only once (a batch failed).` : ''}`);
  if (checks.failed) notes.push(`The second reading failed for ${checks.failed} negative mentions (${checks.error}); they keep the first reading.`);
  if (checks.n) notes.push(`A second reader checked ${checks.n} negative reading${checks.n === 1 ? '' : 's'} and agreed with ${checks.agreed} (${Math.round((100 * checks.agreed) / checks.n)}%); ${checks.cleared} were not criticism of the subject and no longer count as negative.`);
  const byWords = todo.slice(cap).filter((m) => !m.tagged).length, kept = todo.length - cap - byWords;
  if (byWords > 0) notes.push(`${byWords} more mentions were read by word list (the model reads up to ${cap} at this depth).`);
  if (reread && kept > 0) notes.push(`${kept} mentions past that limit keep their earlier model reading.`);
  if (rel.checked) notes.push(`${rel.dropped} of ${rel.checked} mentions the model did not read were not about the subject and were left out.`);
  if (found.proposed) notes.push(`${found.proposed} narratives were proposed from the conversation itself; ${held.kept} held (at least ${CONV_MIN} mentions from ${CONV_SOURCES} sources)${held.dropped ? `, ${held.dropped} did not and were removed` : ''}.`);
  if (nar.checked) notes.push(`A second narrative pass placed ${nar.assigned} of ${nar.checked} unassigned mentions in a narrative.`);
  setStage('tagging', { state: 'done', total: list.length, done: list.filter((m) => m.tagged).length, note: notes.join(' ') || null, second: checks, consensus: cons, discovery: discover ? { rounds: found.rounds || 0, proposed: found.proposed, skipped: found.skipped || null } : null });
  return checks;
}
// Check 2: every negative reading is read again by a model of another family, which must name who is criticised.
async function secondRead(sc, list, subj, line, setStage) {
  const neg = list.filter((m) => m.tagged && !m.offtopic && m.sentiment < -0.15 && !m.extra?.second);
  const out = { n: 0, agreed: 0, cleared: 0, failed: 0, error: null };
  if (!neg.length) return out;
  setStage('tagging', { state: 'running', note: `Second reading of ${neg.length} negative mentions` });
  const sys = `You check whether each item is negative about ${subj}. For each numbered item return: i; target: who the criticism or bad news in the item is aimed at ("subject" when it is aimed at ${subj}, "someone else" when it is aimed at another person, party, company or thing, "no one" when there is no criticism); tone toward ${subj} from -2 to 2. ${toneRule(subj, sc.type)} ${langNote(sc)} Return JSON only.`;
  const batches = []; for (let i = 0; i < neg.length; i += 15) batches.push(neg.slice(i, i + 15));
  const one = async (b, retry = 2) => {
    try {
      // DeepSeek: a different model family from the first reader (GPT-OSS), so the two readings are independent.
      const r = await complete('writer', [{ role: 'system', content: sys }, { role: 'user', content: b.map(line).join('\n') }], { schema: REREAD_SCHEMA, maxTokens: 1500 });
      for (const it of r.json.items || []) { const m = b[it.i]; if (!m) continue;
        out.n++;
        const agree = it.target === 'subject' && it.tone < 0;
        m.extra = { ...(m.extra || {}), second: { target: it.target, tone: it.tone, agreed: agree } };
        if (agree) { out.agreed++; continue; }
        // The second reader says the criticism is not aimed at the subject: it does not count as negative about it.
        out.cleared++;
        m.sentiment = Math.max(0, Math.min(1, (it.tone || 0) / 2)); if (m.stance === 'critical') m.stance = it.tone > 0 ? 'favourable' : 'neutral';
      }
    } catch (e) {
      // Retried in halves, twice; a batch that still fails keeps the first reading.
      if (retry && b.length > 1) { const h = Math.ceil(b.length / 2); await one(b.slice(0, h), retry - 1); await one(b.slice(h), retry - 1); return; }
      out.failed += b.length; out.error = e.message.slice(0, 200);
    }
  };
  await pool(batches, 4, (b) => one(b));
  return out;
}
// Check 4: a second narrative pass on what the first reading and the keywords left unassigned (40 a batch,
// highest reach first, up to the depth's reading limit). "none" stays unassigned: a mention is never forced in.
async function narrativePass(sc, list, narratives, subj, cap) {
  const out = { checked: 0, assigned: 0 };
  const todo = narratives.length ? list.filter((m) => !m.offtopic && !m.narrative && m.channel !== 'ai' && String(m.text || '').trim().length >= 12).sort((a, b) => (b.reach || 0) - (a.reach || 0)).slice(0, cap) : [];
  if (!todo.length) return out;
  const ids = new Set(narratives.map((n) => n.id));
  const sys = `Each numbered item is about ${subj}. Narratives:\n${narratives.map((n) => `${n.id}: ${n.label}${n.thesis ? ' — ' + n.thesis : ''}`).join('\n')}\nFor each item return i and the id of the narrative it clearly belongs to, or "none" when it fits none of them. Do not stretch: a passing mention is "none". ${langNote(sc)} JSON only.`;
  const batches = []; for (let i = 0; i < todo.length; i += 40) batches.push(todo.slice(i, i + 40));
  await pool(batches, 4, async (b) => {
    try {
      const r = await complete('checker', [{ role: 'system', content: sys }, { role: 'user', content: b.map((m, i) => `${i}.${m.under ? ` (a comment under: "${String(m.under).slice(0, 100)}")` : ''} ${String(m.text || '').replace(/\s+/g, ' ').slice(0, 260)}`).join('\n') }], { schema: NARR_SCHEMA, maxTokens: 1600 });
      out.checked += b.length;
      for (const it of r.json.items || []) { const m = b[it.i]; if (m && ids.has(it.narrative)) { m.narrative = it.narrative; m.extra = { ...(m.extra || {}), narrativeBy: 'second pass' }; out.assigned++; } }
    } catch { /* unassigned stays unassigned */ }
  });
  return out;
}

// Narratives found in the conversation. The story's narrative map is built from the reporting, so what owners,
// customers and fans keep saying (service waits, the Bobber's looks, resale value) sits unassigned. When at least
// 30% of what others say (and 20 mentions) is unassigned, the model reads up to 150 of those mentions, highest
// reach first, and proposes 3 to 8 recurring narratives, each with at least three example items. A proposal is
// kept only if its examples are real items; after every mention is assigned (narrativePass), one with fewer than
// CONV_MIN mentions or CONV_SOURCES distinct sources is removed and its mentions go back to unassigned.
const CONV_MIN = 4, CONV_SOURCES = 2;
const CONV_SCHEMA = { type: 'object', additionalProperties: false, required: ['narratives'], properties: { narratives: { type: 'array', items: { type: 'object', additionalProperties: false, required: ['label', 'thesis', 'stance', 'examples'],
  properties: { label: { type: 'string' }, thesis: { type: 'string' }, stance: { type: 'string', enum: ['favourable', 'critical', 'mixed'] }, examples: { type: 'array', items: { type: 'integer' } } } } } } };
const voiceOf = (m) => !String(m.id).startsWith('own:') && !/^owned/.test(m.channel || '') && m.channel !== 'ai' && m.channel !== 'paid' && !m.offtopic;
async function discoverConversation(sc, mentions, narratives, subj, { rediscover }) {
  const out = { proposed: 0 };
  const conv = narratives.filter((n) => n.source === 'conversation');
  // Reading again finds them again; a plain refresh keeps the ones found before (stable ids), and adds none.
  if (conv.length && !rediscover) return out;
  if (rediscover) for (const n of conv) { narratives.splice(narratives.indexOf(n), 1); for (const m of mentions) if (m.narrative === n.id) m.narrative = null; }
  // Rounds on what is still unassigned: each round looks only at mentions no narrative holds yet, and is told the
  // narratives already found, until at least 60% of what others say is held or a round finds nothing new (at most
  // three rounds). A Tamil channel's first round held 18% of its talk; the rest was talk no round had looked at.
  const voice = mentions.filter(voiceOf); let k = 0;
  for (let round = 0; round < 3; round++) {
    const open = voice.filter((m) => !m.narrative && String(m.text || '').trim().length >= 20);
    if (open.length < 15 || open.length / Math.max(1, voice.length) < 0.4) { if (!round) out.skipped = open.length < 15 ? `only ${open.length} unassigned mentions with enough text to compare` : 'most of the talk is already in a narrative'; break; }
    const seen = new Set(); const sample = open.sort((a, b) => (b.reach || 0) - (a.reach || 0)).filter((m) => { const key = String(m.text).toLowerCase().slice(0, 80); if (seen.has(key)) return false; seen.add(key); return true; }).slice(0, 150);
    const known = narratives.map((n) => n.label);
    const sys = `Below are numbered things people said about ${subj}. Find the 3 to 8 recurring narratives in them: claims, experiences or complaints that several different people make, such as a recurring service problem, praise for a design, a price comparison, or a rumour. For each return: label (at most eight words, specific to what is said, not a topic word such as "Reviews" or "Discussion"); thesis (one sentence on what these people say); stance toward the subject (favourable, critical or mixed); examples (the numbers of at least three items that clearly make this narrative). Only narratives that at least three items share; do not repeat these narratives already found: ${known.join('; ') || 'none'}. ${langNote(sc)} Return JSON only.`;
    let added = 0;
    try {
      const r = await complete('checker', [{ role: 'system', content: sys }, { role: 'user', content: sample.map((m, i) => `${i}. [${m.channel}]${m.under ? ` (under: "${String(m.under).slice(0, 80)}")` : ''} ${String(m.text).replace(/\s+/g, ' ').slice(0, 220)}`).join('\n') }], { schema: CONV_SCHEMA, maxTokens: 4000 });
      for (const n of r.json.narratives || []) {
        const ex = [...new Set((n.examples || []).filter((i) => Number.isInteger(i) && sample[i]))];
        out.proposed++;
        if (ex.length < 3 || !String(n.label || '').trim() || known.some((l) => l.toLowerCase() === String(n.label).trim().toLowerCase())) continue;
        const id = 'c' + (++k); added++;
        narratives.push({ id, label: String(n.label).trim().slice(0, 80), thesis: String(n.thesis || '').trim().slice(0, 240), stance: n.stance, source: 'conversation' });
        for (const i of ex) if (!sample[i].narrative) { sample[i].narrative = id; sample[i].extra = { ...(sample[i].extra || {}), narrativeBy: 'conversation example' }; }
      }
    } catch { /* none found this round */ }
    out.rounds = round + 1;
    if (!added) break;
  }
  return out;
}
function verifyConversation(mentions, narratives) {
  const out = { kept: 0, dropped: 0 };
  for (const n of narratives.filter((x) => x.source === 'conversation')) {
    const ms = mentions.filter((m) => m.narrative === n.id && !m.offtopic);
    const sources = new Set(ms.map((m) => m.url || m.outlet || m.id));
    if (ms.length >= CONV_MIN && sources.size >= CONV_SOURCES) { out.kept++; continue; }
    out.dropped++; narratives.splice(narratives.indexOf(n), 1); for (const m of ms) m.narrative = null;
  }
  return out;
}

// Run-to-run reliability: the same readers, given the same mentions twice, do not always agree (two re-reads of
// Jawa under the same rules moved its sentiment part by 6–7 points). A sample of the scorecard's mentions is read
// twice from scratch with the current rules (first reader, second check, relevance, narrative pass; no new
// narratives are proposed), and the two readings are compared with each other and with the stored one. Nothing
// about the mentions is stored: only the result, as sc.data.reliability, shown beside measured accuracy.
const toneClass = (x) => (x < -0.15 ? -1 : x > 0.15 ? 1 : 0);
function wilsonR(k, n, z = 1.96) { if (!n) return { value: null, lo: null, hi: null, k, n }; const p = k / n, d = 1 + (z * z) / n, c = p + (z * z) / (2 * n), e = z * Math.sqrt((p * (1 - p)) / n + (z * z) / (4 * n * n)); return { value: p, lo: (c - e) / d, hi: (c + e) / d, k, n }; }
function kappa(a, b) {
  const n = a.length; if (!n) return null; const cls = [-1, 0, 1];
  const po = a.filter((x, i) => x === b[i]).length / n;
  const pe = cls.reduce((t, c) => t + (a.filter((x) => x === c).length / n) * (b.filter((x) => x === c).length / n), 0);
  return pe >= 1 ? 1 : (po - pe) / (1 - pe);
}
const sentPart = (tones) => { const t = tones.filter((x) => x != null); return t.length ? 50 + 50 * (t.filter((x) => x > 0).length - t.filter((x) => x < 0).length) / t.length : null; };
export async function reliabilityCheck(id, { n = 80 } = {}) {
  const sc = load(id); if (!sc) throw new Error('Scorecard not found');
  const rows = q("SELECT * FROM score_mentions WHERE scorecard_id=? AND channel != 'ai' AND length(text) >= 12").all(id);
  if (rows.length < 20) throw new Error('Too few mentions to check (needs 20).');
  for (let i = rows.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [rows[i], rows[j]] = [rows[j], rows[i]]; }
  const sample = rows.slice(0, Math.min(n, 120));
  const narratives = narrativesFor(sc);
  const fresh = () => sample.map((r) => { const x = r.extra ? JSON.parse(r.extra) : {}; return { ...r, under: x.under || null, extra: null, tagged: 0, sentiment: 0, narrative: null, offtopic: false }; });
  const runs = [];
  // Light-depth cost for the check, but every sampled mention is read by the model.
  const scR = { ...sc, depth: sc.depth };
  // The second reading gets the mentions in another order, so each sits in a batch with different neighbours, as
  // happens between builds: read in the same batches, two runs agreed 93–98% while agreeing only 70–80% with the
  // stored reading made in other batches.
  for (let k = 0; k < 2; k++) {
    const ms = fresh(); const order = k ? [...ms].sort(() => Math.random() - 0.5) : ms;
    await withCost({ story: sc.story_id, stage: 'scorecard: reliability check' }, () => tag(scR, order, narratives.map((x) => ({ ...x })), () => {}, { discover: false })); runs.push(ms);
  }
  const [A, B] = runs;
  const both = A.map((m, i) => ({ a: m, b: B[i], s: sample[i] }));
  const rel = both.filter((x) => !x.a.offtopic && !x.b.offtopic);
  const ta = rel.map((x) => toneClass(x.a.sentiment)), tb = rel.map((x) => toneClass(x.b.sentiment)), ts = rel.map((x) => toneClass(x.s.sentiment));
  const out = {
    at: now(), n: sample.length,
    tone: { agree: wilsonR(ta.filter((x, i) => x === tb[i]).length, rel.length), kappa: kappa(ta, tb),
      negative: wilsonR(rel.filter((x, i) => ta[i] === -1 && tb[i] === -1).length, rel.filter((x, i) => ta[i] === -1 || tb[i] === -1).length) },
    relevance: { agree: wilsonR(both.filter((x) => x.a.offtopic === x.b.offtopic).length, both.length) },
    narrative: { agree: wilsonR(rel.filter((x) => (x.a.narrative || 'none') === (x.b.narrative || 'none')).length, rel.length) },
    stored: { tone: wilsonR(ta.filter((x, i) => x === ts[i]).length, rel.length) },
    sentiment_part: { a: sentPart(ta), b: sentPart(tb), stored: sentPart(ts) },
  };
  out.sentiment_part.swing = out.sentiment_part.a != null && out.sentiment_part.b != null ? Math.abs(out.sentiment_part.a - out.sentiment_part.b) : null;
  const pc = (r) => `${Math.round(100 * r.value)}% (95% interval ${Math.round(100 * r.lo)}–${Math.round(100 * r.hi)}%)`;
  out.sentiment_part.stored_swing = out.sentiment_part.stored != null && out.sentiment_part.a != null ? Math.max(Math.abs(out.sentiment_part.stored - out.sentiment_part.a), Math.abs(out.sentiment_part.stored - (out.sentiment_part.b ?? out.sentiment_part.a))) : null;
  out.statement = `Run-to-run reliability, from ${out.n} mentions read twice from scratch in different batches: the two readings agree on tone for ${pc(out.tone.agree)} (kappa ${out.tone.kappa?.toFixed(2)}), on relevance for ${pc(out.relevance.agree)} and on narrative for ${pc(out.narrative.agree)}; a fresh reading agrees with the scorecard's stored tone for ${pc(out.stored.tone)}. On this sample the sentiment part of the score differs by up to ${Math.max(out.sentiment_part.swing ?? 0, out.sentiment_part.stored_swing ?? 0).toFixed(1)} points between readings, so differences smaller than that between runs are not meaningful.`;
  patch(id, { reliability: out }); cache.delete(id);
  return out;
}

// Measured accuracy without waiting for hand labels: an independent auditor (a third model family, see
// MODELS.auditor) reads a stratified sample of the scorecard's mentions on its own, one small batch at a time,
// with the same subject profile, tone rule and narratives, and its readings are compared with the stored ones:
// tone, whether the mention is about the subject (mentions the build dropped as off-topic are in the sample
// too), and narrative. It measures how often the scorecard's readings hold up against a careful second reader;
// it is not ground truth, so hand labels replace it once 100 exist. Runs at the end of every build.
const AUDIT_SCHEMA = { type: 'object', additionalProperties: false, required: ['items'], properties: { items: { type: 'array', items: { type: 'object', additionalProperties: false, required: ['i', 'about', 'tone', 'narrative'],
  properties: { i: { type: 'integer' }, about: { type: 'boolean' }, tone: { type: 'integer' }, narrative: { type: 'string' } } } } } };
export async function auditCheck(id, { n = 80 } = {}) {
  const sc = load(id); if (!sc) throw new Error('Scorecard not found');
  // What others say: the subject's own posts and AI answers are left out, as they are left out of tone.
  const rows = q("SELECT * FROM score_mentions WHERE scorecard_id=? AND channel != 'ai' AND media != 'owned' AND channel NOT LIKE 'owned%' AND id NOT LIKE 'own:%' AND length(text) >= 12").all(id).map((r) => ({ ...r, x: r.extra ? JSON.parse(r.extra) : {} }));
  if (rows.length < 20) throw new Error('Too few mentions by others to audit (needs 20).');
  const shuffle = (a) => { for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; } return a; };
  // Stratified: negatives, positives and neutrals in equal parts where there are enough, then off-topic drops.
  const by = { neg: shuffle(rows.filter((r) => toneClass(r.sentiment) < 0)), pos: shuffle(rows.filter((r) => toneClass(r.sentiment) > 0)), neu: shuffle(rows.filter((r) => toneClass(r.sentiment) === 0)) };
  const dropped = shuffle(q('SELECT id, channel, platform, url, text, under FROM score_dropped WHERE scorecard_id=? AND length(text) >= 12').all(id)).slice(0, Math.round(n * 0.12)).map((r) => ({ ...r, dropped: true, x: {} }));
  const want = n - dropped.length; const sample = [];
  for (let k = 0; sample.length < want && (by.neg.length || by.pos.length || by.neu.length); k++) { const b = [by.neg, by.pos, by.neu][k % 3]; if (b.length) sample.push(b.shift()); }
  sample.push(...dropped); shuffle(sample);
  const narratives = narrativesFor(sc); const subj = subjectLine(sc);
  const nlist = narratives.map((x) => `${x.id}: ${x.label}${x.thesis ? ' — ' + x.thesis : ''}`).join('\n') || '(none)';
  const sys = `You audit readings of mentions of one subject: ${subj}. Read each numbered item carefully on its own and return: i; about: whether the item is actually about this subject (its products, works, people, service, or a reaction to it; false when it is about something else with a similar name or reacts to something else in the post); tone toward the subject from -2 (very negative) to 2 (very positive), 0 when there is no opinion about it; narrative: the id of the narrative below it clearly belongs to, or "none". ${toneRule(subj, sc.type)} ${langNote(sc)} Narratives:\n${nlist}\nReturn JSON only.`;
  const got = new Map();
  await withCost({ story: sc.story_id, stage: 'scorecard: accuracy audit' }, () => pool(Array.from({ length: Math.ceil(sample.length / 10) }, (_, k) => sample.slice(k * 10, k * 10 + 10)), 4, async (batch) => {
    try {
      const r = await complete('auditor', [{ role: 'system', content: sys }, { role: 'user', content: batch.map((m, i) => `${i}. [${m.platform || m.channel}]${(m.under || m.x?.under) ? ` (under: "${String(m.under || m.x.under).slice(0, 100)}")` : ''} ${String(m.text).replace(/\s+/g, ' ').slice(0, 500)}`).join('\n') }], { schema: AUDIT_SCHEMA, maxTokens: 1500 });
      for (const it of r.json.items || []) if (batch[it.i]) got.set(batch[it.i], it);
    } catch { /* a failed batch is left out of the sample */ }
  }));
  const read = sample.filter((m) => got.has(m));
  if (read.length < 20) throw new Error('The auditor could not read enough of the sample.');
  const oursAbout = (m) => !m.dropped && !m.x?.offtopic;
  const both = read.filter((m) => oursAbout(m) && got.get(m).about);
  const toneOk = both.filter((m) => toneClass(m.sentiment) === toneClass((got.get(m).tone || 0) / 2));
  const narrOk = both.filter((m) => (m.narrative || 'none') === (narratives.some((x) => x.id === got.get(m).narrative) ? got.get(m).narrative : 'none'));
  const relOk = read.filter((m) => oursAbout(m) === !!got.get(m).about);
  const negBoth = both.filter((m) => toneClass(m.sentiment) < 0 || toneClass((got.get(m).tone || 0) / 2) < 0);
  const lbl = (t) => (t < 0 ? 'negative' : t > 0 ? 'positive' : 'neutral');
  const disagreements = read.filter((m) => !relOk.includes(m) || (both.includes(m) && !toneOk.includes(m))).slice(0, 15).map((m) => ({ text: String(m.text).slice(0, 300), url: m.url || null, channel: m.channel,
    ours: oursAbout(m) ? lbl(toneClass(m.sentiment)) : 'not about the subject', audit: got.get(m).about ? lbl(toneClass((got.get(m).tone || 0) / 2)) : 'not about the subject' }));
  const out = { at: now(), n: read.length, model: MODELS.auditor.name,
    tone: wilsonR(toneOk.length, both.length), relevance: wilsonR(relOk.length, read.length), narrative: wilsonR(narrOk.length, both.length),
    negative: wilsonR(negBoth.filter((m) => toneClass(m.sentiment) < 0 && toneClass((got.get(m).tone || 0) / 2) < 0).length, negBoth.length), disagreements };
  const pc = (r) => r.value == null ? 'not measured' : `${Math.round(100 * r.value)}% (95% interval ${Math.round(100 * r.lo)}–${Math.round(100 * r.hi)}%)`;
  out.statement = `Measured accuracy (independent audit of ${out.n} mentions, sampled across negative, positive, neutral and dropped readings): the audit agrees on tone for ${pc(out.tone)}, on whether a mention is about the subject for ${pc(out.relevance)}, and on narrative for ${pc(out.narrative)}. The audit is a careful second reader, not ground truth; hand labels replace it once 100 are done.`;
  patch(id, { audit: out }); cache.delete(id);
  return out;
}

// Place for brand mentions: a store's own reviews and posts carry its place, and a mention naming one of the
// brand's dealers or stores is about that dealer's city. Sources: connected business profiles (their names
// usually carry the city, "Komaki Dealership - Pune") and the dealer list given on the scorecard.
export function inferPlaces(sc, mentions) {
  const gaz = [];
  const add = (label, placeText = label) => { const a = aboutOf(placeText); if (!a.state && !a.city) return; const key = String(label).toLowerCase().replace(/[^\p{L}\p{N} ]+/gu, ' ').replace(/\s+/g, ' ').trim(); if (key.length >= 6) gaz.push({ key, ...a }); };
  for (const g of dealerGazetteer(sc)) gaz.push(g);
  for (const d of sc.data?.dealers || []) { const [name, ...rest] = String(d).split(/\s*[,–—|-]\s*/); add(name, rest.length ? rest.join(', ') : d); add(d); }
  for (const m of mentions) if (String(m.id).startsWith('own:')) { const lbl = m.extra?.location || m.extra?.account; if (lbl) add(lbl); }
  let n = 0;
  for (const m of mentions) {
    if (m.geo_about || m.geo_from) continue;
    let hit = null;
    if (String(m.id).startsWith('own:')) { const lbl = m.extra?.location || m.extra?.account; hit = lbl ? aboutOf(lbl) : null; if (m.city && !hit?.state) hit = aboutOf(m.city); }
    if (!hit?.state) { const t = ' ' + String(m.text || '').toLowerCase().replace(/[^\p{L}\p{N} ]+/gu, ' ').replace(/\s+/g, ' ') + ' '; const g = gaz.find((x) => t.includes(' ' + x.key + ' ')); if (g) hit = g; }
    if (hit?.state) { m.geo_about = hit.state; m.city ||= hit.city; m.extra = { ...(m.extra || {}), placeBy: String(m.id).startsWith('own:') ? 'store' : 'dealer' }; n++; }
  }
  return { n, gazetteer: gaz.length };
}

// Check 3: a short relevance read for mentions the model did not tag (40 a batch, first 220 characters).
async function relevance(sc, rest, subj) {
  const out = { checked: 0, dropped: 0 };
  if (!rest.length) return out;
  const sys = `For each numbered item, decide whether it is actually about ${subj}: the subject itself, its products, works or people (not something else with a similar name, and not a reaction to something unrelated). ${shortRule(sc, true)} ${langNote(sc)} Return {"about": [the numbers of the items that are about it]}. JSON only.`;
  const batches = []; for (let i = 0; i < rest.length; i += 40) batches.push(rest.slice(i, i + 40));
  await pool(batches, 4, async (b) => {
    try {
      const r = await complete('checker', [{ role: 'system', content: sys }, { role: 'user', content: b.map((m, i) => `${i}.${m.under ? ` (a comment under: "${String(m.under).slice(0, 100)}")` : ''} ${String(m.text || '').replace(/\s+/g, ' ').slice(0, 220)}`).join('\n') }], { schema: REL_SCHEMA, maxTokens: 1200 });
      const keep = new Set(r.json.about || []); out.checked += b.length;
      b.forEach((m, i) => { if (!keep.has(i)) { m.offtopic = true; out.dropped++; } });
    } catch { /* unchecked: kept, as before */ }
  });
  return out;
}

// ---------- The pandas analysis
let PY = null;
function python() {
  if (PY) return PY;
  const cands = [getSetting('python_path', ''), join(homedir(), 'opt/anaconda3/bin/python3'), '/opt/anaconda3/bin/python3', join(homedir(), 'anaconda3/bin/python3'), '/opt/homebrew/bin/python3', '/usr/local/bin/python3', 'python3'].filter(Boolean);
  for (const c of cands) { const r = spawnSync(c, ['-I', '-c', 'import pandas, scipy, numpy'], { timeout: 20000 }); if (r.status === 0) return (PY = c); }
  throw new Error('No Python with pandas and SciPy was found. Install them (pip install pandas scipy) or set python_path.');
}
export function analyse(input) {
  return new Promise((resolve, reject) => {
    const p = spawn(python(), ['-I', join(ROOT, 'tools/analyze.py')], { stdio: ['pipe', 'pipe', 'pipe'] });
    let out = '', err = ''; const t = setTimeout(() => { p.kill('SIGKILL'); reject(new Error('The analysis took longer than 90 seconds.')); }, 90000);
    p.stdout.on('data', (d) => { out += d; }); p.stderr.on('data', (d) => { err += d; });
    p.on('error', (e) => { clearTimeout(t); reject(e); });
    p.on('close', (code) => { clearTimeout(t); if (code !== 0) { console.error('analyze.py failed:\n' + err.trim().split('\n').filter((l) => !/Warning|warnings.warn/.test(l)).slice(-40).join('\n')); return reject(new Error('Analysis failed: ' + err.trim().split('\n').slice(-2).join(' ').slice(0, 300))); } try { resolve(JSON.parse(out)); } catch (e) { reject(new Error('Analysis returned unreadable output.')); } });
    p.stdin.end(JSON.stringify(input));
  });
}

// ---------- What each depth gets and costs, for the depth slider. Measured rates: an AI answer about
// $0.0009 ($0.006 with Perplexity's live search), reading a mention $0.000024 (245 for $0.0059).
export function scorecardDepths() {
  const hist = {};
  for (const r of q("SELECT depth, story_id FROM scorecards WHERE status='ready'").all()) (hist[r.depth] ||= []).push(storyCost(r.story_id).total);
  return DEPTHS.map((d) => {
    const L = scDepth(d.id); const T = TIERS.find((t) => t.id === L.tier) || {};
    const ai = (L.engines - 1) * L.prompts * L.repeats, web = L.web * L.repeats;
    const parts = { story: estimateDepth(d).expected, ai: ai * 0.0009 + web * 0.006, ads: (L.meta ? 0.005 + L.meta * 0.0005 : 0) + L.google * 0.002, reading: L.read * 0.000024 };
    const total = Object.values(parts).reduce((a, b) => a + b, 0);
    const h = (hist[d.id] || []).sort((a, b) => a - b);
    const budget = (d.id === 'standard' && runBudget() != null ? runBudget() : d.budget) + (SC_EXTRA[d.id] || 0);
    return { id: d.id, name: d.name, budget, estimate: Math.min(total, budget), parts,
      gets: { crawl: CRAWL[L.tier], social: T.items, socialGets: d.gets, aiAnswers: ai + web, engines: L.engines, prompts: L.prompts, repeats: L.repeats, metaAds: L.meta, googleAds: L.google, read: L.read, podcastStores: L.countries.length,
        googlePages: d.sitePages, comments: d.comments, keyword: d.keyword },
      history: h.length ? { runs: h.length, median: h[Math.floor(h.length / 2)] } : null };
  });
}

// ---------- Orchestration
const running = new Map();
export function startScorecard({ entity, type, context = '', window = null, depth = 'standard', connections = null, dealers = [], tracked = null }) {
  const id = 'c' + createHash('sha1').update(entity.toLowerCase() + '|' + type + '|' + Date.now()).digest('hex').slice(0, 10);
  // The story is asked as a person would ask it; a problem statement is its own question.
  const question = type === 'problem' ? entity + (context ? ` in ${context}` : '') : `What is being said about ${entity}${context && type === 'brand' ? ` (${context})` : ''}?`;
  const st = startStory(question, { reuse: false, window, depth, tier: scDepth(depth).tier });
  const W = windowOf(window ? { ...window } : { windowDays: 7 });
  q('INSERT INTO scorecards(id,entity,type,context,story_id,status,depth,from_date,to_date,created,updated,data) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)').run(id, entity, type, context || '', st.id, 'collecting', depth, W.fromDate, W.toDate, now(), now(), JSON.stringify({ stages: {}, window: window || null, ...(Array.isArray(connections) ? { connections } : {}), ...(dealers.length ? { dealers } : {}), ...(tracked ? { trackedId: tracked } : {}) }));
  // The search page is read after the story build; its cost (5 results) is held from the start so the build's
  // social collectors cannot use it up (a Tamil broadcaster's run lost its search page that way).
  searchHold.set(id, holdBudget(st.id, APIFY_PLATFORMS.google.perResult * 5 * 1.15 + 0.002));
  // The app lookup (one Google page) is held the same way.
  appHold.set(id, holdBudget(st.id, APIFY_PLATFORMS.google.perResult * 1.15 + 0.001));
  const p = withCost({ story: st.id, stage: 'scorecard' }, () => run(id)).catch((e) => { patch(id, { status: 'failed', error: e.message }); }).finally(() => { running.delete(id); for (const H of [searchHold, appHold]) { H.get(id)?.(); H.delete(id); } });
  running.set(id, p);
  return { id, story: st.id };
}
export const scorecardRunning = (id) => running.has(id);
export const awaitScorecard = (id) => running.get(id) || Promise.resolve();

// A scorecard from stored data: a tracked brand's latest round already holds the story, posts, readings, AI
// answers, search page and ads, so a scorecard for any dates inside its window is assembled from them in
// seconds, with no new collection. Readings are carried over by mention; only mentions with none are read.
export async function instantScorecard(fromId, { window = null } = {}) {
  const src = load(fromId); if (!src || src.status !== 'ready') throw new Error('The tracked round is not ready.');
  const W0 = windowOf(src.data.window ? { ...src.data.window } : { windowDays: 7 });
  const w = window || src.data.window || null;
  if (w && (w.from < W0.from || w.to > W0.to + 86400e3)) throw new Error(`Those dates are outside the tracked data (${W0.fromDate} to ${W0.toDate}).`);
  const W = windowOf(w ? { ...w } : { ...src.data.window });
  const id = 'c' + createHash('sha1').update(src.entity.toLowerCase() + '|' + src.type + '|instant|' + Date.now()).digest('hex').slice(0, 10);
  const keep = ['connections', 'dealers', 'ownedIds', 'serp', 'attention', 'firstParty', 'socialNarratives'];
  const data = { stages: {}, window: w, instantFrom: fromId, collectedAt: src.updated, ...Object.fromEntries(keep.filter((k) => src.data[k] !== undefined).map((k) => [k, src.data[k]])) };
  q('INSERT INTO scorecards(id,entity,type,context,story_id,status,depth,from_date,to_date,created,updated,data) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)').run(id, src.entity, src.type, src.context, src.story_id, 'analysing', src.depth, W.fromDate, W.toDate, now(), now(), JSON.stringify(data));
  q('INSERT INTO score_ai(scorecard_id,engine,model,prompt_kind,prompt,answer,citations,cost,at) SELECT ?,engine,model,prompt_kind,prompt,answer,citations,0,at FROM score_ai WHERE scorecard_id=?').run(id, fromId);
  const extra = q("SELECT * FROM score_mentions WHERE scorecard_id=? AND (id LIKE 'sad:%' OR id LIKE 'paa:%' OR id LIKE 'aio:%' OR id LIKE 'mad:%' OR id LIKE 'gad:%' OR id LIKE 'pod:%' OR id LIKE 'app:%')").all(fromId).map(rowToMention);
  const p = reassemble(id, { W, extra, prevFrom: fromId }).catch((e) => patch(id, { status: 'failed', error: e.message })).finally(() => running.delete(id));
  running.set(id, p); await p;
  runAudit(id).catch(() => {});
  return { id, instant: true };
}
// Rebuild from scratch: a new build of the same subject, dates, depth, accounts and dealer list, so everything
// added since (category and trade press, conversation narratives, consensus reading) applies from the start.
// The old scorecard stays, marked as replaced; labels carry over, since they belong to the subject.
export function rebuildScorecard(id) {
  const old = load(id); if (!old) throw new Error('Scorecard not found');
  if (running.has(id) || !['ready', 'failed'].includes(old.status)) throw new Error('The scorecard is still being built.');
  const r = startScorecard({ entity: old.entity, type: old.type, context: old.context, window: old.data.window || null, depth: old.depth, connections: old.data.connections ?? null, dealers: old.data.dealers || [] });
  patch(r.id, { rebuiltFrom: id }); patch(id, { supersededBy: r.id });
  return r;
}

function load(id) { const r = q('SELECT * FROM scorecards WHERE id=?').get(id); if (!r) return null; r.data = JSON.parse(r.data || '{}'); return r; }
function patch(id, { status, error, ...data }) {
  const r = load(id); if (!r) return; const d = { ...r.data, ...data }; if (error) d.error = error;
  q('UPDATE scorecards SET status=COALESCE(?,status), updated=?, data=? WHERE id=?').run(status || null, now(), JSON.stringify(d), id);
}
function stageSetter(id) {
  return (k, v) => { const r = load(id); if (!r) return; r.data.stages = { ...(r.data.stages || {}), [k]: { ...(r.data.stages?.[k] || {}), ...v, at: now() } }; q('UPDATE scorecards SET updated=?, data=? WHERE id=?').run(now(), JSON.stringify(r.data), id); };
}
const storyRow = (sid) => q('SELECT status, plan, data FROM stories WHERE id=?').get(sid);
const planOfStory = (sid) => { try { return JSON.parse(storyRow(sid)?.plan || '{}'); } catch { return {}; } };

async function run(id) {
  const sc = load(id); const setStage = stageSetter(id);
  const W = windowOf(sc.data.window ? { ...sc.data.window } : { windowDays: 7 });
  setStage('story', { state: 'running', note: 'News, PR, blogs, websites, video, social, comments, Reddit, Quora' });
  // Channels that need only the subject's name start at once, alongside the story build.
  const NR = nameRe(sc); const nameOnly = (t) => NR.test(t);
  const early = Promise.allSettled([
    withCost({ stage: 'scorecard: AI engines' }, () => aiProbe(sc, W, setStage)),
    withCost({ stage: 'scorecard: podcasts' }, () => podcasts(sc, W, nameOnly, setStage)),
    withCost({ stage: 'scorecard: attention' }, () => attention(sc, W, setStage)),
  ]);
  // Wait for the story (it streams its own progress), then for its slower social collectors to land.
  const t0 = now();
  while (true) {
    const s = storyRow(sc.story_id)?.status;
    if (s === 'ready') break;
    if (s === 'failed' || !s) { setStage('story', { state: 'failed' }); throw new Error('The story build behind this scorecard failed.'); }
    if (now() - t0 > 12 * 60e3) throw new Error('The story build took longer than 12 minutes.');
    await sleep(2500);
  }
  const plan = planOfStory(sc.story_id);
  setStage('story', { state: 'running', note: 'Story ready; waiting for its social collectors and accuracy round to finish' });
  // A brand's dealers, from its websites and business profiles (free; kept 30 days), once the story's search
  // results show the brand's own sites. In the background, so a long dealer locator never holds up the build;
  // mentions are placed with whatever is found by the time they are read, and a refresh places the rest.
  if (sc.type === 'brand') { setStage('dealers', { state: 'running', note: "Reading the brand's dealer and store pages" });
    findDealers(sc, { slugs: namesOf(sc).map(slugOf).filter(Boolean), connections: Array.isArray(sc.data.connections) ? sc.data.connections : null })
      .then((r) => setStage('dealers', { state: 'done', note: r.summary ? `${r.summary.n} dealers and stores in ${r.summary.cities} cities, from ${r.summary.sources.join(', ')}` : 'No dealer or store pages found on the brand\'s sites' }))
      .catch((e) => setStage('dealers', { state: 'failed', note: e.message.slice(0, 160) })); }
  const ownIds = connectionsFor(sc, namesOf(sc)); patch(id, { ownedIds: ownIds });
  // Fast first, then complete. Measured on a Jawa rebuild: the story, search page, ads, AI answers and dealers were
  // in by 33 seconds, but waiting for the paid social collectors and their top-up round took another 3 min 45 s.
  // So the scorecard is assembled, read and analysed as soon as the fast sources are in, marked preliminary,
  // and assembled again when social collection settles; only the new mentions are read the second time.
  const social = settleSocial(sc.story_id, { topups: false });
  // In the order below: own accounts, the search page, ads, own data.
  const [, serpR, adsR, , appR] = await Promise.all([
    withCost({ stage: 'scorecard: own accounts and reviews' }, () => syncForScorecard(ownIds, W, setStage)),
    withCost({ stage: 'scorecard: search page' }, () => serp(sc, plan, W, setStage)),
    withCost({ stage: 'scorecard: ads' }, () => ads(sc, W, setStage)),
    ownData(sc, ownIds, W, setStage).then((fp) => patch(id, { firstParty: fp })),
    withCost({ stage: 'scorecard: app reviews' }, () => appReviews(sc, plan, W, setStage)).catch(() => []),
  ]);
  const [, pods, att] = (await early).map((r) => (r.status === 'fulfilled' ? r.value : null));
  // The press archive: the window's articles from the whole index and this build's discoveries are added to the
  // subject's archive, each new one read once, and the window's articles join as press mentions.
  setStage('press', { state: 'running', note: 'Adding this run\'s articles to the subject\'s press archive' });
  const pk = subjectKey(sc);
  try { const hv = harvestPress(sc, plan, W); await withCost({ story: sc.story_id, stage: 'scorecard: press reading' }, () => readPress(pk, subjectLine(sc), { notes: isMedia(plan.profile) ? MEDIA_RULE : '' }));
    const ps = pressSummary(pk, W); setStage('press', { state: 'done', n: ps.n, note: `${ps.found} articles in the window (${hv.added} new to the archive of ${ps.archive}); ${ps.n} about the subject` }); }
  catch (e) { setStage('press', { state: 'failed', note: e.message.slice(0, 160) }); }
  const extra = [...serpR.mentions, ...adsR, ...(appR || []), ...(pods || [])];
  const socialN = () => q('SELECT COUNT(*) n FROM social_items WHERE story_id=?').get(sc.story_id).n;
  setStage('story', { state: 'running', n: socialN(), note: 'First result ready; social posts and comments are still arriving and will be added' });
  patch(id, { status: 'analysing', serp: serpR.page, attention: att, preliminary: { at: now(), social: socialN() } });
  await reassemble(id, { plan, W, extra, preliminary: true });
  await social;
  setStage('story', { state: 'done', n: socialN(), note: null });
  const topup = socialBusy(sc.story_id);
  await reassemble(id, { plan, W, extra, write: !topup });
  // The top-up round, if one is running: its posts are added without holding up the complete scorecard; the
  // written reading waits for them, so it is written once, from the final numbers.
  if (topup) {
    const before = socialN(); setStage('topup', { state: 'running', note: 'A top-up round of social posts is running; they are added when it ends' });
    await settleSocial(sc.story_id);
    const added = socialN() - before;
    if (added > 0) await reassemble(id, { plan, W, extra }); else writeReading(id);
    setStage('topup', { state: 'done', note: added > 0 ? `${added} more social posts added` : 'No further posts' });
  }
  await sampleRounds(id, plan, W, setStage);
  await runAudit(id, setStage);
}
// Enough mentions by others for the score to mean something (tools/analyze.py sufficiency: +-5 points on the
// sentiment part, a whole-score range no wider than 10, at least 100). While short, more is collected: free
// platforms at every depth (YouTube comment pages, Mastodon, Bluesky), paid ones too at Deep, each round asking
// for the shortfall divided by how many collected posts end up as mentions by others. Rounds: Light none,
// Standard 2, Deep 4; a round that adds nothing ends them. The scorecard says how far it got.
async function sampleRounds(id, plan, W, setStage) {
  const sc0 = load(id); const rounds = { light: 0, standard: 2 }[sc0.depth] ?? 4; if (!rounds) return;
  const paid = ['instagram', 'facebook', 'reddit', 'x', 'google', 'quora'];
  let A = await analysisFor(id, {}, { bare: true }); let S = A.sample; if (!S || S.met) return;
  const start = S.n;
  for (let r = 0; r < rounds && S && !S.met; r++) {
    const items = q('SELECT COUNT(*) n FROM social_items WHERE story_id=? AND COALESCE(relevant,1)=1').get(sc0.story_id).n || 1;
    const keep = Math.min(1, Math.max(0.05, S.n / items));
    const extra = Math.min(900, Math.ceil(S.deficit / keep));
    setStage('sample', { state: 'running', note: `${S.n} mentions by others; about ${S.needed} needed for a +-5 reading. Round ${r + 1}: asking for about ${extra} more posts` });
    const plats = platformStates({ mode: 'base' }).filter((p) => p.state !== 'not covered').map((p) => p.id).filter((p) => sc0.depth === 'deep' || !paid.includes(p));
    const before = items;
    try { await withCost({ story: sc0.story_id, stage: 'scorecard: sample top-up' }, () => collectSocial(sc0.story_id, { ...plan }, { only: plats, extra })); } catch {}
    const after = q('SELECT COUNT(*) n FROM social_items WHERE story_id=? AND COALESCE(relevant,1)=1').get(sc0.story_id).n;
    if (after <= before) break;
    await reassemble(id, { plan, W, write: false });
    A = await analysisFor(id, {}, { bare: true }); S = A.sample;
  }
  const done = S?.met ? `reached ${S.n} mentions by others (${S.needed} needed)` : `${S?.n ?? start} of about ${S?.needed} mentions by others needed; the sources available at this depth hold no more about the subject in this window`;
  setStage('sample', { state: 'done', note: `Started with ${start}; ${done}` });
  if ((S?.n ?? start) > start) {
    const left = budgetFor(sc0.story_id) == null ? Infinity : budgetFor(sc0.story_id) - storyCost(sc0.story_id).total;
    if (left >= 0.012) writeReading(id);
    else setStage('reading', { state: 'done', note: 'Written before the sample rounds; this run\'s budget is used, so write it again from the dashboard to include them.' });
  }
}
// The accuracy audit, on the final readings of every build (about a cent).
const auditing = new Set();
async function runAudit(id, setStage = stageSetter(id)) {
  setStage('audit', { state: 'running', note: 'An independent reader is checking a sample of the readings' });
  const depth = load(id)?.depth; const n = { light: 40, standard: 60 }[depth?.id || depth] || 100;
  try { const a = await auditCheck(id, { n }); setStage('audit', { state: 'done', note: `Tone agrees on ${Math.round(100 * (a.tone.value || 0))}% of ${a.tone.n}, relevance on ${Math.round(100 * (a.relevance.value || 0))}% of ${a.relevance.n}` }); }
  catch (e) { setStage('audit', { state: 'failed', note: e.message.slice(0, 160) }); patch(id, { audit: { at: now(), n: 0, error: e.message.slice(0, 160) } }); cache.delete(id); }
}

// The subject's own Search Console and GA4, through Windsor: searches for its name and traffic, per day.
async function ownData(sc, ids, W, setStage) {
  const rows = ids.length ? q(`SELECT kind, account, options FROM connections WHERE provider='windsor' AND kind IN ('gsc','ga4') AND id IN (${ids.map(() => '?').join(',')})`).all(...ids) : [];
  const pick = (k) => rows.filter((r) => r.kind === k).map((r) => ({ account: r.account, ws: JSON.parse(r.options || '{}').ws }));
  if (!rows.length) { setStage('firstparty', { state: 'skipped', note: windsorReady() ? 'No Search Console site or GA4 property is linked to this subject on the Connections page' : 'Add the Windsor.ai key in Settings to read Search Console and GA4' }); return null; }
  setStage('firstparty', { state: 'running' });
  try {
    const fp = await firstParty({ gsc: pick('gsc'), ga4: pick('ga4') }, W, namesOf(sc));
    setStage('firstparty', { state: fp.search || fp.traffic ? 'done' : 'failed', n: (fp.search?.daily.length || 0) + (fp.traffic?.daily.length || 0), note: fp.notes.join('; ') || null });
    return fp;
  } catch (e) { setStage('firstparty', { state: 'failed', note: e.message }); return null; }
}

// The story's own social collectors can land a minute or two after it is ready, and the server's
// accuracy round starts five seconds after that: wait for both, then until the count is still.
let socialBusy = () => false;
export const setSocialBusy = (fn) => { socialBusy = fn; };
// The story's own social collectors; with topups, also the server's top-up round after the build. A scorecard is
// completed after the collectors and updated again quietly after the top-up, so the top-up never delays it.
async function settleSocial(sid, { topups = true } = {}) {
  const t0 = now();
  await Promise.race([socialPending.get(sid) || Promise.resolve(), sleep(6 * 60e3)]);
  await sleep(3000);
  if (topups) while (socialBusy(sid) && now() - t0 < 9 * 60e3) await sleep(3000);
  let last = -1, still = 0;
  while (now() - t0 < 10 * 60e3) {
    const n = q('SELECT COUNT(*) n FROM social_items WHERE story_id=?').get(sid).n;
    if (n === last) { if (++still >= 2) return; } else { still = 0; last = n; }
    await sleep(4000);
  }
}

// Assemble, read and analyse; also used to refresh a ready scorecard after later collection.
export async function reassemble(id, { plan, W, extra, reread = false, preliminary = false, write = true, prevFrom = null } = {}) {
  const sc = load(id); const setStage = stageSetter(id);
  plan ||= planOfStory(sc.story_id); W ||= windowOf(sc.data.window ? { ...sc.data.window } : { windowDays: 7 });
  // Mentions collected outside the story (search page, ads, podcasts) are kept between refreshes.
  if (!extra) extra = q("SELECT * FROM score_mentions WHERE scorecard_id=? AND (id LIKE 'sad:%' OR id LIKE 'paa:%' OR id LIKE 'aio:%' OR id LIKE 'mad:%' OR id LIKE 'gad:%' OR id LIKE 'pod:%' OR id LIKE 'app:%')").all(id).map(rowToMention);
  // The subject's own accounts and reviews are read again from what was collected, so a refresh picks up new ones.
  extra = [...extra.filter((m) => !String(m.id).startsWith('prs:')), ...ownedMentions(sc.data.ownedIds ?? connectionsFor(sc, namesOf(sc)), W), ...pressMentions(subjectKey(sc), W)];
  // Which reading rules these readings were made under: a fresh build or a full re-read uses the current rules;
  // a refresh keeps its earlier readings, so it keeps their version (scorecards from before versions: none).
  const hadReadings = q('SELECT COUNT(*) n FROM score_mentions WHERE scorecard_id=?').get(id).n > 0;
  const rulesVersion = reread || (!hadReadings && !prevFrom) ? RULES() : prevFrom ? load(prevFrom)?.data?.rulesVersion || null : sc.data.rulesVersion || null;
  const prev = new Map(q('SELECT * FROM score_mentions WHERE scorecard_id=?').all(prevFrom || id).map((r) => [r.id, rowToMention(r)]));
  const knownN = new Set(narrativesFor(sc).map((n) => n.id));
  // From stored data: what the tracked round dropped as not about the subject stays dropped, without a new read.
  const droppedBefore = prevFrom ? new Set(q('SELECT id FROM score_dropped WHERE scorecard_id=?').all(prevFrom).map((r) => r.id)) : null;
  let mentions = mergeOwned(assemble(sc, plan, W, extra)).map((m) => { if (droppedBefore?.has(m.id)) return { ...m, tagged: 1, offtopic: true }; const p = prev.get(m.id); return p?.tagged && p.frame != null ? { ...m, sentiment: p.sentiment, stance: p.stance, emotion: p.emotion, frame: p.frame, narrative: m.narrative || (knownN.has(p.narrative) ? p.narrative : null), tagged: 1, extra: p.extra?.second ? { ...(m.extra || {}), second: p.extra.second } : m.extra } : m; });
  // An archived article the story's crawl also read is counted once, as the story's.
  const docUrls = new Set(mentions.filter((m) => !String(m.id).startsWith('prs:') && m.url).map((m) => m.url));
  mentions = mentions.filter((m) => !String(m.id).startsWith('prs:') || !docUrls.has(m.url));
  patch(id, { rulesVersion });
  // Romanised Indian languages are told apart from English (collectors only see the script).
  for (const m of mentions) if (!m.lang || m.lang === 'en') m.lang = romanised(m.text) || m.lang || 'en';
  const places = inferPlaces(sc, mentions);
  const narratives = narrativesFor(sc);
  await withCost({ story: sc.story_id, stage: 'scorecard: reading mentions' }, () => tag(sc, mentions, narratives, setStage, { reread, stored: !!prevFrom }));
  patch(id, { socialNarratives: narratives.filter((n) => n.source === 'conversation').map(({ source, ...n }) => n) });
  const dropped = mentions.filter((m) => m.offtopic);
  mentions = mentions.filter((m) => !m.offtopic);
  tx(() => {
    saveDropped(id, dropped);
    q('DELETE FROM score_mentions WHERE scorecard_id=?').run(id);
    const ins = q('INSERT OR REPLACE INTO score_mentions(scorecard_id,id,channel,media,platform,outlet,url,posted,text,sentiment,stance,emotion,narrative,frame,geo_from,geo_about,city,lang,segment,reach,credibility,tagged,extra) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)');
    for (const m of mentions) ins.run(id, m.id, m.channel, m.media, m.platform || '', m.outlet || '', m.url || null, m.posted || null, String(m.text || '').slice(0, 2000), m.sentiment ?? 0, m.stance || 'neutral', m.emotion || 'neutral', m.narrative || null, m.frame || null, m.geo_from || null, m.geo_about || null, m.city || null, m.lang || 'en', m.segment || 'Unknown', m.reach || 0, m.credibility ?? 0.5, m.tagged ? 1 : 0, m.extra || m.under ? JSON.stringify({ ...(m.extra || {}), ...(m.under ? { under: m.under } : {}) }) : null);
  });
  setStage('analysis', { state: 'running' });
  cache.delete(id); clearExplain(id);
  const res = await analysisFor(id, {});
  setStage('analysis', { state: 'done' });
  patch(id, { status: 'ready', preliminary: preliminary ? { ...(load(id).data.preliminary || {}), at: now() } : null, mentions: mentions.length, places: { inferred: places.n, from: places.gazetteer }, langs: { romanised: mentions.filter((m) => /-latn$/i.test(m.lang || '')).length } });
  // The written reading of the whole scorecard follows at once, within the run's budget (filtered views on request).
  // The written reading waits for the complete scorecard: one written from a preliminary one would go stale.
  if (preliminary || !write) { setStage('reading', { state: 'waiting', note: 'Written once social collection is complete' }); return res; }
  writeReading(id);
  return res;
}
function writeReading(id) {
  const setStage = stageSetter(id);
  setStage('reading', { state: 'running' });
  startExplain(id, scorecardView(id), (f) => analysisFor(id, f), {}, { respectBudget: true })
    .then((r) => setStage('reading', { state: r.state === 'skipped' ? 'skipped' : 'done', note: r.state === 'skipped' ? 'Above this run\'s budget; write it from the dashboard.' : null }))
    .catch((e) => setStage('reading', { state: 'failed', note: e.message.slice(0, 160) }));
}

const rowToMention = (r) => ({ ...r, extra: r.extra ? JSON.parse(r.extra) : null });
// AI answers as the analysis reads them: whether the engine knows and names the subject, where, and how.
function aiRows(sc) {
  const plan = planOfStory(sc.story_id); const match = matcherFor(sc, plan);
  const tags = new Map(q("SELECT id, sentiment, frame FROM score_mentions WHERE scorecard_id=? AND id LIKE 'ai:%'").all(sc.id).map((r) => [r.id, r]));
  // For the news question, an engine that says it cannot see recent events does not know them.
  const noLive = /(can(no|')t browse|cannot browse|(do not|don't) have (access to )?(real-time|live|current)|as of my (last )?(knowledge|training)|my (knowledge|training) (cut-?off|data)|unable to access (the internet|current))/i;
  const unknown = /(i (do not|don't) have (any )?(specific |reliable |current )?information|i('m| am) not (aware|familiar)|couldn'?t find|unable to find|no (specific|reliable|widely available) information|not a widely known)/i;
  return q('SELECT * FROM score_ai WHERE scorecard_id=?').all(sc.id).map((a) => {
    const t = tags.get(`ai:${a.engine}:${a.prompt_kind}`);
    let mentioned, position = null;
    const kind = a.prompt_kind.split('#')[0];
    if (kind === 'discovery') {
      // The rank is the list number on the line that names the subject; named elsewhere (an aside, an
      // honourable mention) counts as named but unranked.
      const ranked = a.answer.split('\n').map((l) => l.match(/^\s*(?:#{1,4}\s*)?(?:\*\*)?(\d{1,2})[.)]\s*(.*)$/)).filter(Boolean).filter((m) => +m[1] <= 20);
      const hit = ranked.find((m) => match(m[2])); mentioned = !!hit || match(a.answer); position = hit ? +hit[1] : null;
    } else if (kind === 'news') mentioned = !unknown.test(a.answer) && !noLive.test(a.answer) && a.answer.length > 40;
    else mentioned = !unknown.test(a.answer) && a.answer.length > 40;
    // Once the answers are read, one the reader judged to be about a namesake does not count.
    if (tags.size && !t) { mentioned = false; position = null; }
    return { engine: a.engine, prompt_kind: a.prompt_kind.split('#')[0], run: +(a.prompt_kind.split('#')[1] || 1), mentioned, position, sentiment: mentioned ? t?.sentiment ?? 0 : null, framing: t?.frame || null, citations: JSON.parse(a.citations || '[]').map(hostOf) };
  });
}

// Public collection is the base; connected accounts (Windsor or a platform's own login) are layered on top.
// When the public scrape and a connected account both hold the same post or comment, the public mention is
// kept (its id, so its reading survives refreshes) and the account's copy enriches it: owned channel for the
// brand's own posts, the higher engagement, the post a comment sits under, and both sources named.
const postKey = (u) => { const s = String(u || '');
  let m = s.match(/instagram\.com\/(?:[\w.]+\/)?(?:p|reel|reels|tv)\/([\w-]+)/i); if (m) return 'ig:' + m[1];
  m = s.match(/(?:youtube\.com\/(?:watch\?v=|shorts\/)|youtu\.be\/)([\w-]{11})/i); if (m) return 'yt:' + m[1];
  m = s.match(/linkedin\.com\/.*?(?:activity[:-])(\d{10,})/i); if (m) return 'li:' + m[1];
  if (/facebook\.com|fb\.com|fb\.watch/i.test(s)) { m = s.match(/(?:story_fbid=|\/posts\/|\/videos\/|\/reel\/|_|fbid=)(\d{8,})/i); if (m) return 'fb:' + m[1]; }
  return null; };
const platKey = (p) => String(p || '').toLowerCase().replace(/\s*\(own account\)|\s+messages$/g, '').split(/\s+/)[0];
const textKey = (m) => { const t = String(m.text || '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim(); return t.length >= 12 ? platKey(m.platform) + '|' + t.slice(0, 80) : null; };
export function mergeOwned(mentions) {
  const pub = mentions.filter((m) => !String(m.id).startsWith('own:'));
  const byPost = new Map(), byText = new Map();
  for (const m of pub) { const k = postKey(m.url); if (k && m.channel !== 'comments' && !byPost.has(k)) byPost.set(k, m); const t = textKey(m); if (t && !byText.has(t)) byText.set(t, m); }
  const out = [...pub];
  for (const o of mentions) {
    if (!String(o.id).startsWith('own:')) continue;
    // Comments share their post's link, so only their text identifies them; posts match by link, then text.
    const hit = (o.kind === 'post' && byPost.get(postKey(o.url))) || ((o.kind === 'post' || o.kind === 'comment' || o.kind === 'mention') && byText.get(textKey(o)));
    if (!hit || hit.merged) { out.push(o); continue; }
    hit.merged = true;
    if (o.kind === 'post') { hit.channel = 'owned social'; hit.media = 'owned'; hit.segment = 'Brand & PR'; }
    hit.reach = Math.max(hit.reach || 0, o.reach || 0);
    hit.under ||= o.under;
    hit.extra = { ...(o.extra || {}), ...(hit.extra || {}), sources: ['public collection', 'connected account'], account: o.extra?.account };
  }
  for (const m of out) { delete m.merged; delete m.kind; delete m.via; }
  return out;
}

// Filtered analysis, cached per filter set.
const cache = new Map();
export async function analysisFor(id, filters = {}, { bare = false } = {}) {
  const key = (bare ? 'bare|' : '') + JSON.stringify(Object.entries(filters).filter(([, v]) => v && v.length).sort());
  const per = cache.get(id) || new Map(); cache.set(id, per);
  if (per.has(key)) return per.get(key);
  const sc = load(id); if (!sc) throw new Error('Scorecard not found');
  const mentions = q('SELECT id, channel, media, platform, outlet, url, posted, text, sentiment, stance, emotion, narrative, geo_from, geo_about, lang, segment, reach, credibility FROM score_mentions WHERE scorecard_id=?').all(id);
  const narratives = narrativesFor(sc);
  // AI answers and the search page have no date of their own; they stay out of the time series.
  const W = windowOf(sc.data.window ? { ...sc.data.window } : { windowDays: 7 });
  // An ad that started before the window is in it (it ran then) but its start date is not a day of the window.
  for (const m of mentions) m.dated = !/^(ai|aio|paa|sad):/.test(m.id) && (!m.posted || inWindow(m.posted, W));
  const res = await analyse({ type: sc.type, entity: sc.entity, mentions, narratives, ai: aiRows(sc), attention: sc.data.attention?.series || null, firstparty: firstPartySeries(sc.data.firstParty), window: { from: W.from, to: W.end ?? W.to }, filters });
  // Measured accuracy against the subject's hand-labelled check set, on every view.
  const acc = accuracyOf(sc); res.accuracy = acc; res.reliability = sc.data.reliability || null;
  if (res.reliability?.statement) res.statements = [...(res.statements || []), res.reliability.statement];
  res.audit = sc.data.audit || null;
  // Scorecards built before the audit existed are audited the first time they are opened.
  if (!res.audit && !bare && sc.status === 'ready' && !running.has(id) && !auditing.has(id)) { auditing.add(id); runAudit(id).finally(() => auditing.delete(id)); }
  if (acc.statement) res.statements = [...(res.statements || []), acc.statement];
  else if (res.audit?.statement) res.statements = [...(res.statements || []), res.audit.statement];
  else res.statements = [...(res.statements || []), 'Accuracy is being audited: an independent reader is checking a sample of these mentions.'];
  if (!bare) {
    // Can a brand decide on it, and has anything really changed since the subject's previous scorecard?
    const unfiltered = key === '[]';
    if (unfiltered) {
      const prevSc = q("SELECT * FROM scorecards WHERE id != ? AND type = ? AND status = 'ready' AND created < ? ORDER BY created DESC").all(id, sc.type, sc.created).find((r) => subjectKey(r) === subjectKey(sc));
      if (prevSc) { try { const pv = JSON.parse(prevSc.data || '{}').rulesVersion || null; res.movement = movementOf(res, await analysisFor(prevSc.id, {}, { bare: true }), prevSc, sc.data.reliability, { now: sc.data.rulesVersion || null, before: pv }); } catch { res.movement = null; } }
      if (res.movement?.statement) res.statements = [res.statements[0], res.movement.statement, ...res.statements.slice(1)];
    }
    res.profile = profileOfSc(sc);
    try { res.press = pressSummary(subjectKey(sc), windowOf(sc.data.window ? { ...sc.data.window } : { windowDays: 7 })); } catch { res.press = null; }
    try { res.pressRoutes = JSON.parse(storyRow(sc.story_id)?.data || '{}').press || null; } catch { res.pressRoutes = null; }
    res.readiness = readinessOf(sc, res);
    res.statements = [res.readiness.statement, ...res.statements];
  }
  if (per.size > 40) per.delete(per.keys().next().value);
  per.set(key, res); return res;
}

export const forgetAnalysis = (id) => cache.delete(id);
// Dealer and store locations ("Classic Legends Indiranagar, Bengaluru"), used on the next refresh or read.
export function setDealers(id, dealers) { if (!load(id)) throw new Error('Scorecard not found'); patch(id, { dealers }); return dealers; }
export function scorecardView(id) {
  const sc = load(id); if (!sc) return null;
  // A scorecard from stored data shares its tracked round's story: the collection cost belongs to that round.
  const cost = sc.data.instantFrom ? { total: 0, rows: [], instant: true } : storyCost(sc.story_id); const d = depthOf({ depth: sc.depth });
  const story = q('SELECT title, status FROM stories WHERE id=?').get(sc.story_id);
  const ai = q('SELECT engine, model, prompt_kind, prompt, answer, citations, cost FROM score_ai WHERE scorecard_id=? ORDER BY engine, prompt_kind').all(id).map((a) => ({ ...a, citations: JSON.parse(a.citations || '[]') }));
  return { id: sc.id, entity: sc.entity, type: sc.type, typeName: TYPES[sc.type]?.name, context: sc.context, story: { id: sc.story_id, ...story }, status: sc.status, running: running.has(id), depth: { id: d.id, name: d.name, budget: budgetFor(sc.story_id) },
    fromDate: sc.from_date, toDate: sc.to_date, created: sc.created, updated: sc.updated, stages: sc.data.stages || {}, error: sc.data.error || null, serp: sc.data.serp || null, attention: sc.data.attention || null,
    mentions: sc.data.mentions || 0, cost, ai, engines: ENGINES.map((e) => ({ name: e.name, model: e.model })),
    ratings: ratingsFor(sc.data.ownedIds || [], { from: Date.parse(sc.from_date + 'T00:00:00+05:30'), to: Date.parse(sc.to_date + 'T23:59:59+05:30') }), owned: (sc.data.ownedIds || []).length,
    firstParty: withCoverage(id, sc.data.firstParty), dealers: sc.data.dealers || [], places: sc.data.places || null, langs: sc.data.langs || null, supersededBy: sc.data.supersededBy || null, rebuiltFrom: sc.data.rebuiltFrom || null, dealerList: dealerSummary(sc), preliminary: sc.data.preliminary || null, instantFrom: sc.data.instantFrom || null, collectedAt: sc.data.collectedAt || null, trackedId: sc.data.trackedId || null };
}
// Mark the referring sites that also wrote about the subject in the window: traffic the coverage itself sent.
function withCoverage(id, fp) {
  if (!fp?.traffic) return fp || null;
  const hosts = new Set(q("SELECT url FROM score_mentions WHERE scorecard_id=? AND url IS NOT NULL AND media='earned'").all(id).map((r) => hostOf(r.url)).filter(Boolean));
  const covered = (s) => [...hosts].some((h) => h === s || h.endsWith('.' + s) || s.endsWith('.' + h));
  const referrals = fp.traffic.referrals.map((r) => ({ ...r, covered: covered(r.source) }));
  return { ...fp, traffic: { ...fp.traffic, referrals, fromCoverage: referrals.filter((r) => r.covered).reduce((a, r) => a + r.sessions, 0) } };
}
export function listScorecards() {
  return q('SELECT id, entity, type, status, depth, from_date, to_date, created, story_id, data FROM scorecards ORDER BY created DESC LIMIT 200').all().map((r) => ({ id: r.id, entity: r.entity, type: r.type, status: r.status, depth: r.depth, fromDate: r.from_date, toDate: r.to_date, created: r.created,
    mentions: JSON.parse(r.data || '{}').mentions || 0, cost: JSON.parse(r.data || '{}').instantFrom ? 0 : storyCost(r.story_id).total, instant: !!JSON.parse(r.data || '{}').instantFrom, trackedId: JSON.parse(r.data || '{}').trackedId || null, running: running.has(r.id), labelled: labelCount(r), supersededBy: JSON.parse(r.data || '{}').supersededBy || null }));
}
export function mentionsOf(id, { channel, segment, geo, lang, media, narrative, tone, platform, limit = 100, offset = 0, sort = 'reach' } = {}) {
  const where = ['scorecard_id=?']; const args = [id];
  if (!channel?.includes('messages')) where.push("channel != 'messages'");
  const inList = (col, v) => { if (!v?.length) return; where.push(`${col} IN (${v.map(() => '?').join(',')})`); args.push(...v); };
  inList('channel', channel); inList('segment', segment); inList('lang', lang); inList('media', media); inList('narrative', narrative); inList('platform', platform);
  if (geo?.length) { where.push(`COALESCE(geo_about, geo_from) IN (${geo.map(() => '?').join(',')})`); args.push(...geo); }
  if (tone?.length) { const t = tone.map((x) => (x === 'negative' ? 'sentiment < -0.15' : x === 'positive' ? 'sentiment > 0.15' : 'sentiment BETWEEN -0.15 AND 0.15')); where.push('(' + t.join(' OR ') + ')'); }
  const order = sort === 'recent' ? 'posted DESC' : sort === 'negative' ? 'sentiment ASC' : sort === 'positive' ? 'sentiment DESC' : 'reach DESC';
  const total = q(`SELECT COUNT(*) n FROM score_mentions WHERE ${where.join(' AND ')}`).get(...args).n;
  const rows = q(`SELECT id, channel, media, platform, outlet, url, posted, text, sentiment, stance, emotion, narrative, frame, geo_from, geo_about, city, lang, segment, reach, tagged FROM score_mentions WHERE ${where.join(' AND ')} ORDER BY ${order} LIMIT ? OFFSET ?`).all(...args, Math.min(500, +limit || 100), +offset || 0);
  return { total, rows };
}
export function deleteScorecard(id, { withStory = true } = {}) {
  const sc = load(id); if (!sc) return null;
  if (running.has(id)) throw new Error('This scorecard is still being built.');
  tx(() => { q('DELETE FROM score_mentions WHERE scorecard_id=?').run(id); q('DELETE FROM score_ai WHERE scorecard_id=?').run(id); q('DELETE FROM scorecards WHERE id=?').run(id); });
  cache.delete(id);
  return { story: withStory && !q('SELECT 1 FROM scorecards WHERE story_id=?').get(sc.story_id) ? sc.story_id : null };
}
export function exportCsv(id) {
  const rows = q('SELECT channel, media, platform, outlet, url, posted, sentiment, stance, emotion, narrative, frame, geo_from, geo_about, city, lang, segment, reach, credibility, text FROM score_mentions WHERE scorecard_id=? ORDER BY posted').all(id);
  const cols = ['channel', 'media', 'platform', 'outlet', 'url', 'posted', 'sentiment', 'stance', 'emotion', 'narrative', 'frame', 'geo_from', 'geo_about', 'city', 'lang', 'segment', 'reach', 'credibility', 'text'];
  // Messages are private conversations: the export keeps the row (tone, date, channel), not the words.
  for (const r of rows) if (r.channel === 'messages') r.text = '';
  const cell = (v) => { const s = v == null ? '' : String(v); return /[",\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s; };
  return [cols.join(','), ...rows.map((r) => cols.map((c) => cell(c === 'posted' && r.posted ? new Date(r.posted).toISOString() : r[c])).join(','))].join('\n');
}

// ---------- helpers
function matcherFor(sc, plan) {
  const base = plan.anchors?.length ? anchorMatcher(plan) : null;
  const name = nameRe(sc, plan);
  if (sc.type === 'problem') { const sm = storyMatcher(plan); return (t) => !!sm(String(t || '')) || name.test(t); }
  return (t) => (base ? base(t) : false) || name.test(String(t || ''));
}
// A scorecard can name several things ("Jawa Bikes, Jawa Bobber 42, Yezdi Bikes"). Each counts on its
// own, and a brand name also counts without a generic suffix ("Jawa Bikes" → "Jawa"), as people write it.
const GENERIC = /\s+(bikes?|motorcycles?|motors?|cars?|group|ltd\.?|limited|pvt\.?|private|india|company|co\.?|developers?|properties|realty|builders|inc\.?|corp\.?|official|news|tv|channel|television|network|media|live)$/i;
export function namesOf(sc) { return nameParts(sc).flatMap((p) => [p.full, ...(p.core ? [p.core] : [])]).filter((x, i, a) => a.indexOf(x) === i); }
function nameParts(sc) {
  return String(sc.entity || '').split(/\s*(?:[,;|/]|\s&\s|\sand\s)\s*/i).map((x) => x.trim()).filter((x) => x.length >= 2).map((full) => {
    let core = full; const dropped = []; while (sc.type !== 'problem' && GENERIC.test(core)) { dropped.push(core.match(GENERIC)[1]); core = core.replace(GENERIC, ''); }
    return { full, core: core !== full && core.length >= 3 ? core : null, dropped };
  });
}
const esc = (x) => x.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const reOf = (list) => (list.length ? new RegExp([...list].sort((a, b) => b.length - a.length).map((n) => `(?<![\\p{L}\\p{N}])${n.split(/\s+/).map(esc).join('[\\s\\-_]*')}(?![\\p{L}])`).join('|'), 'iu') : null);
const coreNames = (sc) => nameParts(sc).map((p) => p.core || p.full).filter((x, i, a) => a.indexOf(x) === i);
// A shortened name ("Jawa") is also a place, a word or another firm: it counts only beside context —
// the dropped word ("bike"), a word of the category, or a model number ("Jawa 42").
export function nameMatcher(sc, plan = {}) {
  // The story planner judges which spellings are distinctive; a short name it lists and does not mark ambiguous stands alone.
  const anchors = new Set((plan.anchors || []).map((a) => a.toLowerCase())); const amb = new Set((plan.anchorAmbiguous || []).map((a) => a.toLowerCase()));
  const P = nameParts(sc); const standalone = P.filter((p) => p.core && anchors.has(p.core.toLowerCase()) && !amb.has(p.core.toLowerCase())).map((p) => p.core);
  // The planner's other distinct spellings ("Jawa 42", "Jawa Bobber42") count as the name; its ambiguous ones need
  // context like a short name. A name with a model number also counts in the other word order ("Jawa 42 Bobber" for
  // "Jawa Bobber 42"), the brand staying first. Measured: reports wrote "Jawa 42 Bobber", the matcher knew only
  // "Jawa Bobber 42", and 10 of 16 news reports and every archived article were lost.
  const latin = (a) => !/[^\x00-\x7f]/.test(a) && a.trim().length >= 3;
  const planDistinct = (plan.anchors || []).filter((a) => latin(a) && !amb.has(a.toLowerCase()));
  const planAmb = (plan.anchors || []).filter((a) => latin(a) && amb.has(a.toLowerCase()));
  const reorder = (n) => { const t = n.split(/\s+/); if (t.length < 3 || t.length > 4 || !t.some((x) => /\d/.test(x))) return []; const [b, ...r] = t; const out = []; const perm = (a, k = 0) => { if (k === a.length) { out.push([b, ...a].join(' ')); return; } for (let i = k; i < a.length; i++) { [a[k], a[i]] = [a[i], a[k]]; perm([...a], k + 1); [a[k], a[i]] = [a[i], a[k]]; } }; perm(r); return out.filter((x) => x !== n); };
  const full = reOf([...new Set([...P.map((p) => p.full), ...standalone, ...planDistinct, ...[...P.map((p) => p.full), ...planDistinct].flatMap(reorder)])]); const cores = [...P.filter((p) => p.core && !standalone.includes(p.core)), ...planAmb.map((a) => ({ core: a, dropped: [] }))]; const extraContext = plan.anchorContext || [];
  const ctxWords = [...new Set([...cores.flatMap((p) => p.dropped.map((d) => d.replace(/s$/i, ''))), ...String(sc.context || '').split(/[^\p{L}\p{N}]+/u).filter((w) => w.length >= 4).map((w) => w.replace(/s$/i, '')), ...extraContext])];
  const ctx = ctxWords.length ? new RegExp(`(?<![\\p{L}])(${ctxWords.map(esc).join('|')})`, 'iu') : null;
  const core = reOf(cores.map((p) => p.core)); const model = cores.length ? new RegExp(`(?<![\\p{L}\\p{N}])(${cores.map((p) => esc(p.core)).join('|')})[\\s\\-_]*\\d`, 'iu') : null;
  // The name in Indian scripts (from the subject profile). No boundary after it: Tamil and other Indian languages
  // add case endings to the name itself (தலைமுறையின், தலைமுறைக்கு). A name that is also an ordinary phrase
  // ("புதிய தலைமுறை" is "new generation") counts only beside a context word in that script.
  const NN = plan.profile?.native_names || [];
  // Only the Dravidian languages attach case endings to the name itself; Hindi, Bengali, Marathi and the rest write
  // them as separate words, so there the name keeps its end boundary ("जावा" must not match "जवानों", soldiers).
  const GLUE = new Set(['ta', 'te', 'kn', 'ml']);
  const natRe = (list, open = true) => (list.length ? new RegExp(`(?<![\\p{L}\\p{M}])(${list.map((n) => n.split(/\s+/).map(esc).join('[\\s\\-_]*')).join('|')})${open ? '' : '(?![\\p{L}\\p{M}])'}`, 'u') : null);
  const byGlue = (xs, g) => xs.filter((n) => GLUE.has(n.lang) === g).map((n) => n.name);
  const either = (a, b) => (a || b ? { test: (t) => !!((a && a.test(t)) || (b && b.test(t))) } : null);
  const natD = either(natRe(byGlue(NN.filter((n) => !n.ambiguous), true)), natRe(byGlue(NN.filter((n) => !n.ambiguous), false), false));
  const natA = either(natRe(byGlue(NN.filter((n) => n.ambiguous), true)), natRe(byGlue(NN.filter((n) => n.ambiguous), false), false));
  const natCtx = natRe([...new Set(NN.flatMap((n) => n.context || []))]);
  const native = (t) => !!((natD && natD.test(t)) || (natA && natA.test(t) && ((natCtx && natCtx.test(t)) || (full && full.test(t)) || (ctx && ctx.test(t)))));
  return (t) => { t = String(t || ''); if (full && full.test(t)) return true; if (native(t)) return true; if (!core || !core.test(t)) return false; return !!((model && model.test(t)) || (ctx && ctx.test(t))); };
}
const nameRe = (sc, plan) => { const m = nameMatcher(sc, plan); return { test: m }; };
const listName = (sc) => { const n = String(sc.entity).split(/\s*[,;|/]\s*/).map((x) => x.trim()).filter(Boolean); return n.length > 1 ? n.slice(0, -1).join(', ') + ' and ' + n[n.length - 1] : n[0] || sc.entity; };
const slugOf = (s) => { const x = String(s || '').toLowerCase().replace(/[^a-z0-9]/g, ''); return x.length >= 4 ? x : null; };
const hostOf = (u) => { try { return new URL(u).hostname.replace(/^www\./, ''); } catch { return ''; } };
const h = (s) => createHash('sha1').update(String(s)).digest('hex').slice(0, 14);
const num = (...v) => { for (const x of v) { const n = Number(x); if (Number.isFinite(n) && n > 0) return n; } return 0; };
const when = (...v) => { for (const x of v) { if (x == null || x === '') continue; const t = typeof x === 'number' ? (x < 1e12 ? x * 1000 : x) : Date.parse(x); if (Number.isFinite(t)) return t; } return null; };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function pool(items, n, fn) { let i = 0; await Promise.all(Array.from({ length: Math.min(n, items.length) }, async () => { while (i < items.length) { const it = items[i++]; await fn(it); } })); }

// The reading rules' fingerprint: the prompts and rules every mention is read with. Two scorecards are compared
// for change only when both were read under the same fingerprint (lib/decision.js movementOf).
let rulesFp = null;
export function RULES() { return (rulesFp ||= createHash('sha1').update([toneRule, shortRule, langOnly, langNote, subjectLine, tag, secondRead, narrativePass, relevance].map(String).join('|') + MEDIA_RULE + LANG_BASE).digest('hex').slice(0, 10)); }
setNameMatcher(nameMatcher);
