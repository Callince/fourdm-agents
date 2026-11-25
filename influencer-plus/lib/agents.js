// The two up-front agents: the campaign reader (brief + uploaded files → what
// the campaign is, themes, audience, must-avoids, creators already named) and
// the discovery planner (hashtags, searches and account-search terms per
// platform and market, in the languages creators there actually post in).
// Both outputs are validated and capped in code; handles named in files are
// also extracted by regex so nothing depends on the model noticing them.
const llm = require('./llm');
const models = require('./models');
const C = require('./connectors');
const G = require('./geo');
const { handleFromUrl, tagify } = require('./discover');

function handlesIn(text) {
  const out = new Map();
  const t = String(text || '');
  for (const m of t.matchAll(/https?:\/\/(?:www\.|m\.)?(?:instagram|tiktok|youtube|facebook)\.com\/[^\s)"'<>]+/gi)) { const h = handleFromUrl(m[0]); if (h) out.set(`${h[0]}:${h[1].toLowerCase()}`, { platform: h[0], handle: h[1] }); }
  for (const line of t.split(/\n/)) {
    const plat = /instagram|\big\b|insta/i.test(line) ? 'instagram' : /tiktok/i.test(line) ? 'tiktok' : /youtube/i.test(line) ? 'youtube' : null;
    if (!plat) continue;
    for (const m of line.matchAll(/(?<![\w@])@([A-Za-z0-9_.]{2,30})/g)) out.set(`${plat}:${m[1].toLowerCase()}`, { platform: plat, handle: m[1] });
  }
  return [...out.values()];
}

async function readContext(brief, filesText, { runId, say }) {
  const named = handlesIn(`${brief.brief || ''}\n${filesText}`);
  const base = { summary: String(brief.brief || '').slice(0, 1500), themes: [brief.category].filter(Boolean), audience: '', content: '', avoid: [], kpis: [], handles: named, hashtags: [], source: 'brief only' };
  if (!(C.available().openrouter || C.available().anthropic)) return base;
  try {
    const r = await llm.runAgent('context', models.assignment().context,
      'You read an influencer-campaign brief and its attached files and extract the facts a creator-discovery team needs. Only what is written — do not invent. JSON only.',
      `BRAND: ${brief.brand}\nCATEGORY: ${brief.category}\nMARKETS: ${(brief.geos || []).join(', ')}\nOBJECTIVE: ${brief.objective}\nBRIEF TEXT: ${String(brief.brief || '').slice(0, 3000)}\n\nFILES (extracted text):\n${String(filesText || '').slice(0, 60000) || '(none)'}\n\n` +
      'Return {"summary":"what the campaign is, in 3-5 sentences","themes":["5-12 content themes / sub-categories creators would post about (in English)"],"audience":"target audience as written","content":"the content the brand wants creators to make","avoid":["exclusions, competitors to avoid, sensitivities"],"kpis":["…"],"hashtags":["hashtags named in the files, without #"],"mandatories":["…"]}',
      { maxTokens: 2500, effort: 'low', timeoutMs: 120000, temperature: 0 });
    const d = r.data || {};
    const str = a => (Array.isArray(a) ? a : []).map(x => String(x).trim()).filter(Boolean);
    return { summary: String(d.summary || base.summary).slice(0, 2000), themes: [...new Set([brief.category, ...str(d.themes)].filter(Boolean))].slice(0, 12), audience: String(d.audience || ''), content: String(d.content || ''),
      avoid: str(d.avoid).slice(0, 12), kpis: str(d.kpis).slice(0, 10), hashtags: str(d.hashtags).map(tagify).filter(Boolean).slice(0, 20), mandatories: str(d.mandatories).slice(0, 10), handles: named, source: r.model };
  } catch (e) { say(`⚠ Campaign reader: ${e.message.slice(0, 140)} — using the brief as written`); return base; }
}

async function planDiscovery(brief, ctx, { say }) {
  const markets = (brief.geos || []).map(g => G.market(g) || { name: g, langs: ['en'], iso2: '' });
  const placesOf = m => ((brief.regions || {})[m.name] || []).map(x => x.kind === 'city' ? `${x.name} (${x.state})` : x.name);
  const extra = {};
  if (!(C.available().openrouter || C.available().anthropic)) return extra;
  try {
    const r = await llm.runAgent('planner', models.assignment().planner,
      'You plan creator discovery on Instagram, TikTok, YouTube and Facebook. You know which hashtags and search phrases creators in each market really use, including local-language and local-slang tags. Return only tags/phrases that real creators use — no invented brand campaigns. JSON only.',
      `Brand: ${brief.brand}. Category: ${brief.category}. Competitors: ${(brief.competitors || []).map(c => c.name).join(', ') || 'none'}.\nCampaign: ${String(ctx.summary || '').slice(0, 1200)}\nThemes: ${(ctx.themes || []).join(', ')}\nAudience: ${ctx.audience || ''}\nHashtags from files: ${(ctx.hashtags || []).join(', ')}\nMarkets: ${JSON.stringify(markets.map(m => ({ market: m.name, languages: m.langs, focus_states_or_cities: placesOf(m) })))}\nWhen a market lists focus states/cities, most hashtags, searches and account terms must be about THOSE places (state names, their cities, local slang and local-language tags).\n\n` +
      'For each market return {"markets":[{"market":"<as given>","hashtags":["15-25 hashtags without #, mixing English and the local language(s): category, sub-niche, city/country + niche, community tags"],"searches":["10-15 search phrases a viewer would type on TikTok/YouTube, local language included"],"user_terms":["6-10 phrases for account search, e.g. \\"dubai fitness coach\\""],"web":["4-6 web searches that find articles listing creators, e.g. \\"top fitness influencers in dubai 2026\\""],"facebook":["3-5 searches like site:facebook.com fitness coach dubai"]}]}',
      { maxTokens: 4000, effort: 'low', timeoutMs: 150000, temperature: 0 });
    for (const m of (r.data || {}).markets || []) {
      const mk = markets.find(x => x.name.toLowerCase() === String(m.market || '').toLowerCase()) || markets[0];
      if (!mk) continue;
      const s = (a, n) => [...new Set((Array.isArray(a) ? a : []).map(x => String(x).trim()).filter(x => x.length >= 3 && x.length <= 90))].slice(0, n);
      extra[mk.name] = { hashtags: s(m.hashtags, 25).map(tagify).filter(t => t.length >= 3 && t.length <= 40), searches: s(m.searches, 15), user_terms: s(m.user_terms, 10), web: s(m.web, 6), facebook: s(m.facebook, 5).map(q => /site:facebook\.com/i.test(q) ? q : `site:facebook.com ${q}`) };
    }
    say(`Discovery plan by ${r.model}: ${Object.values(extra).reduce((a, x) => a + x.hashtags.length + x.searches.length, 0)} hashtags and searches across ${Object.keys(extra).length} market(s)`);
  } catch (e) { say(`⚠ Discovery planner: ${e.message.slice(0, 140)} — using the built-in plan`); }
  // File hashtags lead every market's list.
  for (const m of markets) { const x = extra[m.name] || (extra[m.name] = {}); x.hashtags = [...new Set([...(ctx.hashtags || []), ...(x.hashtags || [])])]; }
  return extra;
}

module.exports = { readContext, planDiscovery, handlesIn };
