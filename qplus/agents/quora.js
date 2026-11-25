// Quora client — the app's direct line to the platform it plans against.
//
// WHY THIS IS SHAPED DIFFERENTLY FROM ITS REDDIT SIBLING.
//
// Reddit has a free, official, authenticated API: R+ AI asks for a Reddit app
// and reads oauth.reddit.com directly. **Quora has no public API at all.** The
// old quora.com/api was withdrawn years ago and was never reopened, and Quora
// serves its public pages behind bot protection that defeats a plain fetch. So
// there is no equivalent "free exact path" here, and pretending otherwise would
// mean an app that reasons about Quora from the model's memory of it — which is
// precisely the failure this application exists to prevent.
//
// Three real sources, tried in order:
//
//   1. Apify's Quora actor (default `fatihtahta/quora-scraper`). The only source
//      that reads Quora ITSELF — questions, answers, Spaces, Topics, profiles,
//      upvotes, view counts and author credentials. Apify is therefore REQUIRED
//      for Q+ AI, not optional as it is in R+ AI. The app says so plainly.
//
//   2. DataForSEO SERP, `site:quora.com <term>`. This is not a fallback so much
//      as a first-class source, because most of Quora's reach is not on Quora:
//      an answer written once ranks in Google for years, and "<category> quora"
//      is a heavily-typed pattern. A Quora strategy that counts only followers
//      is measuring the smaller half of the platform.
//
//   3. Ahrefs, for the search footprint of a Topic or Space (see ahrefs.js).
//
// With none configured every function returns empty and the caller says so.
// Nothing in this module ever invents a Space, a Topic or a number.
const { getSetting } = require('../db');

// Same precedence as every other app: this app's Settings row, then the shared
// store, then the environment.
const SHARED_CRED_PATH = require('path').join(require('os').homedir(), '.config', 'fourdm', 'connectors.json');
let _sc = null, _scAt = 0;
function sharedCred(name) {
  if (_sc === null || (Date.now() - _scAt) > 60000) {
    try { _sc = JSON.parse(require('fs').readFileSync(SHARED_CRED_PATH, 'utf8')); }
    catch { _sc = {}; }
    _scAt = Date.now();
  }
  return (_sc && _sc[name]) || '';
}
const apifyToken = () => getSetting('apify_token') || sharedCred('apify_token') || process.env.APIFY_TOKEN || '';
const hasApify = () => !!apifyToken();

// Quora reads need Apify. Everything else in this module degrades to the SERP.
const hasAccess = () => hasApify();

let lastError = '';

// ---- normalisation -----------------------------------------------------------
// The actor's output schema is not published, and community actors rename fields
// between versions. Rather than bind to one spelling and silently return zeros
// when it changes, every field is read through a tolerant picker and anything
// unrecognised stays null instead of becoming 0 — a real 0 and "not reported"
// must never look the same in a strategy document.
const pick = (o, ...names) => {
  for (const n of names) {
    if (o == null) continue;
    const v = o[n];
    if (v !== undefined && v !== null && v !== '') return v;
  }
  return null;
};
const numOrNull = v => {
  if (v === null || v === undefined || v === '') return null;
  const n = Number(String(v).replace(/[, ]/g, '').replace(/([\d.]+)\s*[kK]$/, (_, d) => String(Number(d) * 1e3)).replace(/([\d.]+)\s*[mM]$/, (_, d) => String(Number(d) * 1e6)));
  return Number.isFinite(n) ? n : null;
};
const clean = (s, n = 240) => String(s == null ? '' : s).replace(/\s+/g, ' ').trim().slice(0, n);

// Quora slugs: "https://www.quora.com/topic/Electric-Vehicles" -> "Electric-Vehicles"
const topicSlug = u => {
  const m = String(u || '').match(/quora\.com\/topic\/([^/?#]+)/i);
  return m ? m[1] : '';
};
// Spaces are subdomains: "https://humanity.quora.com/" -> "humanity"
const spaceSlug = u => {
  const m = String(u || '').match(/https?:\/\/([a-z0-9-]+)\.quora\.com/i);
  return m && m[1] !== 'www' ? m[1] : '';
};
const isQuoraUrl = u => /(^|\.)quora\.com/i.test(String(u || ''));

// ---- the Apify path ----------------------------------------------------------
const ACTOR_DEFAULT = 'fatihtahta/quora-scraper';
const actor = () => getSetting('apify_actor_quora') || sharedCred('apify_actor_quora') || process.env.QUORA_ACTOR || ACTOR_DEFAULT;

async function run(input, timeoutMs = 240000) {
  if (!hasApify()) { lastError = 'No Apify token — Quora cannot be read.'; return []; }
  const { apifyRunSync } = require('./data');
  try {
    const items = await apifyRunSync(actor(), input, timeoutMs);
    lastError = '';
    return Array.isArray(items) ? items : [];
  } catch (e) {
    lastError = `Apify Quora actor failed: ${e.message}`;
    return [];
  }
}

// One search against Quora, of one content type.
// searchType is the actor's own enum: Question | Answer | Post | Profile | Space | Topic | All types
async function search(term, { type = 'Question', limit = 30, time = 'All Time' } = {}) {
  if (!String(term || '').trim()) return [];
  return run({
    queries: [String(term).trim()],
    searchType: type,
    timeFilter: time,
    maxItemsPerQuery: limit
  });
}

// ---- the reads the app actually needs ----------------------------------------

// A Quora QUESTION is the unit a strategy targets — answers compete for rank
// inside it, and the question page is what ranks in Google.
function normQuestion(i) {
  const url = pick(i, 'url', 'questionUrl', 'link', 'permalink') || '';
  return {
    title: clean(pick(i, 'title', 'question', 'questionText', 'name'), 250),
    url: isQuoraUrl(url) ? url : '',
    answers: numOrNull(pick(i, 'answerCount', 'numAnswers', 'answers', 'answer_count')),
    followers: numOrNull(pick(i, 'followerCount', 'followers', 'follower_count')),
    views: numOrNull(pick(i, 'viewCount', 'views', 'view_count')),
    upvotes: numOrNull(pick(i, 'upvoteCount', 'upvotes', 'upvote_count', 'numUpvotes')),
    topics: [].concat(pick(i, 'topics', 'topicNames', 'tags') || []).map(t => clean(typeof t === 'string' ? t : (t && (t.name || t.title)), 60)).filter(Boolean).slice(0, 6),
    created: clean(pick(i, 'creationTime', 'createdAt', 'date', 'time'), 30),
    raw_type: 'question'
  };
}

// An ANSWER — the thing the brand actually publishes. Credential is carried
// because on Quora the author's credential line is a ranking and trust signal
// in a way that has no Reddit equivalent.
function normAnswer(i) {
  const url = pick(i, 'url', 'answerUrl', 'link', 'permalink') || '';
  return {
    question: clean(pick(i, 'question', 'questionTitle', 'title'), 250),
    url: isQuoraUrl(url) ? url : '',
    author: clean(pick(i, 'author', 'authorName', 'userName', 'name'), 120),
    credential: clean(pick(i, 'credential', 'authorCredential', 'bio', 'authorBio'), 200),
    upvotes: numOrNull(pick(i, 'upvoteCount', 'upvotes', 'numUpvotes', 'upvote_count')),
    views: numOrNull(pick(i, 'viewCount', 'views', 'view_count')),
    comments: numOrNull(pick(i, 'commentCount', 'comments', 'numComments')),
    shares: numOrNull(pick(i, 'shareCount', 'shares')),
    text: clean(pick(i, 'text', 'answer', 'content', 'body'), 1200),
    created: clean(pick(i, 'creationTime', 'createdAt', 'date', 'time'), 30),
    raw_type: 'answer'
  };
}

// A SPACE (a subdomain community, the closest thing to a subreddit) or a TOPIC
// (Quora's taxonomy node). Both are "communities" for planning purposes, but
// they behave differently and the strategy must not conflate them, so `kind` is
// carried all the way through to the deliverable.
function normCommunity(i, kind) {
  const url = pick(i, 'url', 'link', 'spaceUrl', 'topicUrl') || '';
  const slug = kind === 'space' ? (spaceSlug(url) || clean(pick(i, 'slug', 'name'), 80))
                                : (topicSlug(url) || clean(pick(i, 'slug', 'name'), 80));
  return {
    name: clean(pick(i, 'name', 'title', 'spaceName', 'topicName') || slug, 120),
    slug,
    kind,                                   // 'space' | 'topic'
    url: isQuoraUrl(url) ? url : (slug ? (kind === 'space' ? `https://${slug}.quora.com/` : `https://www.quora.com/topic/${slug}`) : ''),
    followers: numOrNull(pick(i, 'followerCount', 'followers', 'numFollowers', 'follower_count', 'subscriberCount')),
    questions: numOrNull(pick(i, 'questionCount', 'numQuestions', 'questions')),
    title: clean(pick(i, 'description', 'bio', 'about', 'tagline'), 240)
  };
}

// Questions Quora itself surfaces for a term.
async function searchQuestions(term, { limit = 30, time = 'All Time' } = {}) {
  const items = await search(term, { type: 'Question', limit, time });
  return items.map(normQuestion).filter(q => q.title);
}

// Answers matching a term — used to read how the category is actually answered.
async function searchAnswers(term, { limit = 25, time = 'All Time' } = {}) {
  const items = await search(term, { type: 'Answer', limit, time });
  return items.map(normAnswer).filter(a => a.question || a.text);
}

// Spaces and Topics matching a term, with follower counts where Quora shows them.
async function searchCommunities(term, limit = 10) {
  const [spaces, topics] = await Promise.all([
    search(term, { type: 'Space', limit }),
    search(term, { type: 'Topic', limit })
  ]);
  const out = [
    ...spaces.map(i => normCommunity(i, 'space')),
    ...topics.map(i => normCommunity(i, 'topic'))
  ].filter(c => c.name);
  // De-duplicate on kind+slug: a Space and a Topic may share a name and are
  // still two different places to publish.
  const seen = new Set();
  return out.filter(c => {
    const k = `${c.kind}:${(c.slug || c.name).toLowerCase()}`;
    if (seen.has(k)) return false;
    seen.add(k); return true;
  });
}

// One community's own page — read directly, which is the only way to get a
// follower count Quora did not put in the search result.
async function aboutCommunity(nameOrUrl, kind = 'topic') {
  const raw = String(nameOrUrl || '').trim();
  if (!raw) return null;
  const url = isQuoraUrl(raw) ? raw
    : (kind === 'space' ? `https://${raw.replace(/[^a-zA-Z0-9-]/g, '')}.quora.com/`
                        : `https://www.quora.com/topic/${encodeURIComponent(raw.replace(/\s+/g, '-'))}`);
  const items = await run({ startUrls: [url], maxItemsPerQuery: 1 }, 120000);
  if (!items.length) return null;
  return normCommunity(items[0], kind);
}

// The questions inside one Topic or Space — how that community actually behaves,
// and the specific questions a strategy can target.
async function topQuestions(nameOrUrl, { kind = 'topic', limit = 20 } = {}) {
  const raw = String(nameOrUrl || '').trim();
  if (!raw) return [];
  const url = isQuoraUrl(raw) ? raw
    : (kind === 'space' ? `https://${raw.replace(/[^a-zA-Z0-9-]/g, '')}.quora.com/`
                        : `https://www.quora.com/topic/${encodeURIComponent(raw.replace(/\s+/g, '-'))}`);
  const items = await run({ startUrls: [url], maxItemsPerQuery: limit }, 180000);
  return items.map(normQuestion).filter(q => q.title);
}

// Which Topics carry the conversation about a term, ranked by how much of it
// they carry. This is the question the strategy actually needs answered, and it
// is derived from the questions themselves rather than asserted.
async function topicsTalkingAbout(term, limit = 40) {
  const qs = await searchQuestions(term, { limit, time: 'All Time' });
  const tally = {};
  for (const q of qs) {
    for (const t of (q.topics.length ? q.topics : ['(untagged)'])) {
      const e = tally[t] || (tally[t] = { name: t, kind: 'topic', mentions: 0, answers: 0, views: 0, top: '', topAnswers: -1 });
      e.mentions++;
      e.answers += q.answers || 0;
      e.views += q.views || 0;
      if ((q.answers || 0) > e.topAnswers) { e.top = q.title; e.topAnswers = q.answers || 0; }
    }
  }
  return Object.values(tally)
    .filter(t => t.name !== '(untagged)')
    .sort((a, b) => b.mentions - a.mentions || b.answers - a.answers);
}

// Does an entity run a Space of its own? Only an exact slug match counts —
// a near match is somebody else's Space.
async function ownSpace(name) {
  const slug = String(name || '').toLowerCase().replace(/[^a-z0-9]/g, '');
  if (!slug) return null;
  const hits = await searchCommunities(name, 10);
  const norm = s => String(s || '').toLowerCase().replace(/[^a-z0-9]/g, '');
  return hits.find(h => h.kind === 'space' && (norm(h.slug) === slug || norm(h.name) === slug)) || null;
}

// ---- the SERP path -----------------------------------------------------------
// Which Quora questions rank in Google for the category. This is where most of
// Quora's reach comes from, and it works with no Apify token at all.
async function rankingQuestions(term, location = 2840, limit = 20) {
  const data = require('./data');
  if (!data.hasDFS || !data.hasDFS()) return [];
  try {
    const res = await data.dfsPost('/v3/serp/google/organic/live/advanced',
      [{ keyword: `${term} quora`, location_code: location, language_code: 'en', depth: limit }]);
    const items = (res && res[0] && res[0].items) || [];
    return items.filter(i => isQuoraUrl(i.url)).map(i => ({
      title: clean(i.title, 250),
      url: i.url,
      position: i.rank_absolute ?? null,
      snippet: clean(i.description, 300),
      topic: topicSlug(i.url) || '',
      source: 'google'
    }));
  } catch { return []; }
}

// Why a lookup came back empty — shown to the user rather than swallowed.
function status() {
  if (hasApify()) return { ok: true, method: 'apify', message: lastError || '' };
  return {
    ok: false, method: 'none',
    message: 'Quora has no public API, so reading Quora needs an Apify token. Without it the app cannot measure a single Space, Topic or question, and any follower count would be the model\'s recollection rather than a measurement. Add an Apify token in Settings — the Quora actor costs about $1 per 1,000 records.'
  };
}

module.exports = {
  hasApify, hasAccess, status, actor, ACTOR_DEFAULT,
  search, searchQuestions, searchAnswers, searchCommunities,
  aboutCommunity, topQuestions, topicsTalkingAbout, ownSpace, rankingQuestions,
  topicSlug, spaceSlug, isQuoraUrl
};
