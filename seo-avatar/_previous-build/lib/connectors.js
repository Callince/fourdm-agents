// SEO Avatar — external API connectors: DataForSEO, Ahrefs, Anthropic (Claude)
// All connectors are optional. When credentials are missing the orchestrator
// falls back to Demo Mode so the product works end-to-end out of the box.

const { getSettings } = require('./db');

// ---------------- DataForSEO ----------------
const DFS_BASE = 'https://api.dataforseo.com/v3';

function dfsAuthHeader() {
  const s = getSettings();
  if (!s.dataforseo_login || !s.dataforseo_password) return null;
  return 'Basic ' + Buffer.from(`${s.dataforseo_login}:${s.dataforseo_password}`).toString('base64');
}

function hasDataForSeo() { return !!dfsAuthHeader(); }

async function dfsPost(endpoint, payload) {
  const auth = dfsAuthHeader();
  if (!auth) throw new Error('DataForSEO credentials not configured');
  const res = await fetch(`${DFS_BASE}${endpoint}`, {
    method: 'POST',
    headers: { 'Authorization': auth, 'Content-Type': 'application/json' },
    body: JSON.stringify([payload]),
    signal: AbortSignal.timeout(90000)
  });
  if (!res.ok) throw new Error(`DataForSEO ${endpoint} HTTP ${res.status}`);
  const json = await res.json();
  const task = json.tasks && json.tasks[0];
  if (!task || task.status_code >= 40000) {
    throw new Error(`DataForSEO ${endpoint}: ${task ? task.status_message : 'no task returned'}`);
  }
  return task.result || [];
}

const dataforseo = {
  keywordIdeas: (keywords, location_code, language_code, limit = 60) =>
    dfsPost('/dataforseo_labs/google/keyword_ideas/live', { keywords, location_code, language_code, limit, include_serp_info: true, order_by: ['keyword_info.search_volume,desc'] }),
  keywordSuggestions: (keyword, location_code, language_code, limit = 40) =>
    dfsPost('/dataforseo_labs/google/keyword_suggestions/live', { keyword, location_code, language_code, limit, include_serp_info: true, order_by: ['keyword_info.search_volume,desc'] }),
  searchVolume: (keywords, location_code, language_code) =>
    dfsPost('/keywords_data/google_ads/search_volume/live', { keywords, location_code, language_code }),
  domainRankOverview: (target, location_code, language_code) =>
    dfsPost('/dataforseo_labs/google/domain_rank_overview/live', { target, location_code, language_code }),
  rankedKeywords: (target, location_code, language_code, limit = 30) =>
    dfsPost('/dataforseo_labs/google/ranked_keywords/live', { target, location_code, language_code, limit, order_by: ['keyword_data.keyword_info.search_volume,desc'] }),
  competitorsDomain: (target, location_code, language_code, limit = 15) =>
    dfsPost('/dataforseo_labs/google/competitors_domain/live', { target, location_code, language_code, limit }),
  domainIntersection: (target1, target2, location_code, language_code, limit = 25) =>
    dfsPost('/dataforseo_labs/google/domain_intersection/live', { target1, target2, location_code, language_code, limit }),
  backlinksSummary: (target) =>
    dfsPost('/backlinks/summary/live', { target, include_subdomains: true }),
  bulkRanks: (targets) =>
    dfsPost('/backlinks/bulk_ranks/live', { targets }),
  serpOrganic: (keyword, location_code, language_code, depth = 10) =>
    dfsPost('/serp/google/organic/live/advanced', { keyword, location_code, language_code, depth }),
  onPageInstant: (url) =>
    dfsPost('/on_page/instant_pages', { url, enable_javascript: false }),
  searchIntent: (keywords, language_code) =>
    dfsPost('/dataforseo_labs/google/search_intent/live', { keywords, language_code })
};

// ---------------- Ahrefs ----------------
const AHREFS_BASE = 'https://api.ahrefs.com/v3';

function ahrefsToken() {
  const s = getSettings();
  return s.ahrefs_api_key || null;
}
function hasAhrefs() { return !!ahrefsToken(); }

async function ahrefsGet(endpoint, params) {
  const token = ahrefsToken();
  if (!token) throw new Error('Ahrefs API key not configured');
  const qs = new URLSearchParams(params).toString();
  const res = await fetch(`${AHREFS_BASE}${endpoint}?${qs}`, {
    headers: { 'Authorization': `Bearer ${token}`, 'Accept': 'application/json' },
    signal: AbortSignal.timeout(60000)
  });
  if (!res.ok) throw new Error(`Ahrefs ${endpoint} HTTP ${res.status}`);
  return res.json();
}

const ahrefs = {
  domainRating: (target) => ahrefsGet('/site-explorer/domain-rating', { target, date: new Date().toISOString().slice(0, 10) }),
  backlinksStats: (target) => ahrefsGet('/site-explorer/backlinks-stats', { target, date: new Date().toISOString().slice(0, 10) })
};

// ---------------- Anthropic (Claude) ----------------
function anthropicKey() {
  const s = getSettings();
  return s.anthropic_api_key || null;
}
function hasAnthropic() { return !!anthropicKey(); }

async function claude(prompt, { system, maxTokens = 4000 } = {}) {
  const key = anthropicKey();
  if (!key) throw new Error('Anthropic API key not configured');
  const s = getSettings();
  const res = await fetch('https://api.anthropic.com/v1/messages', {
    method: 'POST',
    headers: {
      'x-api-key': key,
      'anthropic-version': '2023-06-01',
      'Content-Type': 'application/json'
    },
    body: JSON.stringify({
      model: s.anthropic_model || 'claude-sonnet-5',
      max_tokens: maxTokens,
      system: system || 'You are a senior SEO strategist at a top digital agency. Be specific, data-driven and actionable. Respond only with what is asked.',
      messages: [{ role: 'user', content: prompt }]
    }),
    signal: AbortSignal.timeout(180000)
  });
  if (!res.ok) {
    const body = await res.text().catch(() => '');
    throw new Error(`Anthropic API HTTP ${res.status}: ${body.slice(0, 200)}`);
  }
  const json = await res.json();
  return (json.content || []).filter(b => b.type === 'text').map(b => b.text).join('\n');
}

/** Ask Claude for JSON; extracts the first JSON object/array in the reply. */
async function claudeJson(prompt, opts = {}) {
  const text = await claude(prompt + '\n\nRespond with valid JSON only — no markdown fences, no commentary.', opts);
  const cleaned = text.replace(/```json|```/g, '').trim();
  const start = Math.min(...['{', '['].map(c => { const i = cleaned.indexOf(c); return i === -1 ? Infinity : i; }));
  if (start === Infinity) throw new Error('No JSON in model response');
  return JSON.parse(cleaned.slice(start));
}

module.exports = { dataforseo, hasDataForSeo, ahrefs, hasAhrefs, claude, claudeJson, hasAnthropic };
