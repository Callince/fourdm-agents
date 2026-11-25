// Automatic Quora-presence discovery.
//
// The user never has to name a Space or a Topic. As soon as a brand, a category
// or a competitor list is entered, this finds where on Quora the conversation
// actually lives, and the form fills itself:
//
//   • the Topics and Spaces that carry the category's questions, with real
//     follower counts wherever Quora publishes them
//   • whether the brand runs a Space of its own
//   • the same for every competitor, so the strategy agent can see who already
//     owns which ground before it plans anything
//   • the Quora questions that already RANK IN GOOGLE for the category — on
//     Quora this is not a secondary signal, it is where most of the reach is
//
// This matters more here than the equivalent step in the sibling apps. Every
// later agent is told to name only communities it can verify exist; this is what
// verifies them. A strategy built on invented Spaces is unexecutable, and it is
// the single most likely way a Quora plan written by a model fails.
//
// TWO KINDS, NEVER CONFLATED. A Topic is Quora's taxonomy node (quora.com/topic/X)
// — you cannot post to it, you tag into it. A Space is a subdomain community
// (x.quora.com) that a brand can actually own and publish to. They are planned
// against completely differently, so `kind` is carried through to the deliverable
// rather than flattened into one "community" list.
const { getSetting } = require('../db');
const quora = require('./quora');

const apifyToken = () => getSetting('apify_token') || process.env.APIFY_TOKEN || '';
const hasApify = () => !!apifyToken();

// Everything discovered for one entity (the brand, or one competitor).
async function discoverEntity(name, { category = '', geography = '' } = {}) {
  const out = { communities: [], community_detail: [], own_space: null, discussion: [], ranking_questions: [], _method: 'none' };
  if (!String(name || '').trim()) return out;

  if (quora.hasApify()) {
    out._method = 'apify';
    try {
      const [own, talking, byName] = await Promise.all([
        quora.ownSpace(name).catch(() => null),
        quora.topicsTalkingAbout(name).catch(() => []),
        quora.searchCommunities(name, 8).catch(() => [])
      ]);
      out.own_space = own ? { name: own.name, slug: own.slug, url: own.url, followers: own.followers } : null;
      out.discussion = talking.slice(0, 8).map(t => ({ name: t.name, kind: 'topic', mentions: t.mentions, answers: t.answers }));

      // Candidates: anything named after the entity, anything the category turns
      // up, and every Topic the entity is actually discussed in.
      const cat = category ? await quora.searchCommunities(category, 8).catch(() => []) : [];
      const seen = new Set();
      const merged = [];
      for (const c of [...byName, ...cat]) {
        const k = `${c.kind}:${(c.slug || c.name).toLowerCase()}`;
        if (seen.has(k)) continue;
        seen.add(k); merged.push(c);
      }
      for (const t of talking) {
        const k = `topic:${t.name.toLowerCase()}`;
        if (seen.has(k)) continue;
        seen.add(k);
        merged.push({ name: t.name, slug: t.name.replace(/\s+/g, '-'), kind: 'topic', followers: null,
          url: `https://www.quora.com/topic/${encodeURIComponent(t.name.replace(/\s+/g, '-'))}`,
          title: `${t.mentions} question(s) found in this topic` });
      }
      // Fill in the real follower count of anything we only learned from a question.
      for (const c of merged.filter(x => x.followers == null).slice(0, 5)) {
        const a = await quora.aboutCommunity(c.slug || c.name, c.kind).catch(() => null);
        if (a) { c.followers = a.followers; c.title = c.title || a.title; }
      }
      out.community_detail = merged.slice(0, 12);
      out.communities = out.community_detail.map(c => c.name);
    } catch (e) { out._method = `apify failed: ${e.message}`; }
  }

  // The search half — works with DataForSEO alone, no Apify needed. On Quora
  // this is not a nice-to-have: an answer written once ranks for years, and the
  // questions that already rank ARE the targets a strategy aims at.
  try {
    const data = require('./data');
    if (data.hasDFS && data.hasDFS()) {
      const loc = data.locationCode(geography);
      const ranked = await quora.rankingQuestions(`${name}${category ? ` ${category}` : ''}`, loc, 15);
      out.ranking_questions = ranked.slice(0, 10);
      if (out._method === 'none' && ranked.length) out._method = 'dataforseo-serp';
    }
  } catch { /* the SERP half is additive */ }

  return out;
}

// The brief-level discovery the form calls as the user types.
async function discoverAll({ brand, competitors = [], category = '', geography = '' }, progress = () => {}) {
  const st = quora.status();
  const dfs = (() => { try { const d = require('./data'); return d.hasDFS && d.hasDFS(); } catch { return false; } })();

  if (!st.ok && !dfs) {
    progress(100, 'Quora lookup is not configured.');
    return {
      brand: { communities: [], community_detail: [], _method: 'unconfigured' },
      competitors: {}, category_communities: [], unconfigured: true, message: st.message
    };
  }

  const comps = competitors.map(c => String(c).trim()).filter(Boolean).slice(0, 8);
  progress(10, `Finding where ${brand} lives on Quora…`);
  const brandOut = await discoverEntity(brand, { category, geography })
    .catch(() => ({ communities: [], community_detail: [], _method: 'failed' }));

  // Sequential rather than parallel: each competitor is an Apify actor run, and
  // firing eight at once burns credit for results that arrive out of order.
  const compOut = {};
  for (let i = 0; i < comps.length; i++) {
    progress(30 + Math.round((i / Math.max(1, comps.length)) * 45), `Checking ${comps[i]} (${i + 1}/${comps.length})…`);
    compOut[comps[i]] = await discoverEntity(comps[i], { category, geography })
      .catch(() => ({ communities: [], community_detail: [], _method: 'failed' }));
  }

  // The category's own ground — the Topics and Spaces that belong to nobody yet,
  // and the first place the strategy agent looks for an opening.
  progress(82, 'Mapping the category Topics and Spaces…');
  let categoryCommunities = [];
  if (category && quora.hasApify()) {
    try {
      const [named, talking] = await Promise.all([
        quora.searchCommunities(category, 10).catch(() => []),
        quora.topicsTalkingAbout(`${category}${geography ? ` ${geography}` : ''}`).catch(() => [])
      ]);
      const seen = new Set(named.map(c => `${c.kind}:${(c.slug || c.name).toLowerCase()}`));
      categoryCommunities = [...named];
      for (const t of talking) {
        const k = `topic:${t.name.toLowerCase()}`;
        if (seen.has(k)) continue;
        seen.add(k);
        categoryCommunities.push({ name: t.name, slug: t.name.replace(/\s+/g, '-'), kind: 'topic', followers: null,
          url: `https://www.quora.com/topic/${encodeURIComponent(t.name.replace(/\s+/g, '-'))}`,
          title: `${t.mentions} question(s) found in this topic` });
      }
      for (const c of categoryCommunities.filter(x => x.followers == null).slice(0, 5)) {
        const a = await quora.aboutCommunity(c.slug || c.name, c.kind).catch(() => null);
        if (a) { c.followers = a.followers; c.title = c.title || a.title; }
      }
      categoryCommunities = categoryCommunities.slice(0, 12);
    } catch { /* leave empty */ }
  }

  progress(95, 'Compiling.');
  return {
    brand: { ...brandOut, category_communities: categoryCommunities },
    competitors: compOut,
    category_communities: categoryCommunities,
    method: brandOut._method
  };
}

module.exports = { discoverAll, discoverEntity, hasApify };
