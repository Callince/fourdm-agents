// Automatic Reddit-presence discovery.
//
// The user never has to name subreddits. As soon as a brand, a category or a
// competitor list is entered, this goes and finds where on Reddit the
// conversation actually lives, and the form fills itself:
//
//   • the communities that discuss the brand and the category, with real sizes
//   • whether the brand has a community of its own
//   • the same for every competitor, so the strategy agent can see who already
//     owns which community before it plans anything
//
// This matters more here than the equivalent step in the sibling apps. Every
// later agent is told to name only communities it can verify exist; this is what
// verifies them. A strategy built on invented subreddits is unexecutable, and it
// is the single most likely way a Reddit plan written by a model fails.
//
// Two sources, in order: Reddit's own OAuth API (free, exact), then Apify's
// Reddit actor. With neither configured the panel says so rather than guessing.
const { getSetting } = require('../db');
const reddit = require('./reddit');

const apifyToken = () => getSetting('apify_token') || process.env.APIFY_TOKEN || '';
const hasApify = () => !!apifyToken();

// ---- the Apify fallback ------------------------------------------------------
// Used only when there are no Reddit credentials. Slower and billable, but it
// needs no Reddit app.
async function apifySearch(term, limit = 40) {
  const { apifyRunSync, actorFor } = require('./data');
  const items = await apifyRunSync(actorFor('reddit'), {
    searches: [term], maxItems: limit, sort: 'relevance', time: 'year',
    includeNSFW: false, proxy: { useApifyProxy: true }
  }, 180000);
  return (items || []).filter(i => i && i.communityName).map(i => ({
    subreddit: String(i.communityName).replace(/^\/?r\//i, ''),
    title: String(i.title || '').slice(0, 200),
    ups: Number(i.upVotes) || 0,
    comments: Number(i.numberOfComments) || 0
  }));
}

function tallyPosts(posts) {
  const tally = {};
  for (const p of posts) {
    const t = tally[p.subreddit] || (tally[p.subreddit] = { name: p.subreddit, mentions: 0, upvotes: 0 });
    t.mentions++; t.upvotes += p.ups || 0;
  }
  return Object.values(tally).sort((a, b) => b.mentions - a.mentions || b.upvotes - a.upvotes);
}

// Everything discovered for one entity (the brand, or one competitor).
async function discoverEntity(name, { category = '' } = {}) {
  const out = { subreddits: [], subreddit_detail: [], own: null, discussion: [], _method: 'none' };
  if (!String(name || '').trim()) return out;

  if (reddit.hasOAuth()) {
    out._method = 'reddit-oauth';
    try {
      const [own, talking, byName] = await Promise.all([
        reddit.ownSubreddit(name),
        reddit.communitiesTalkingAbout(name),
        reddit.searchSubreddits(name, 8)
      ]);
      out.own = own ? { name: own.name, members: own.members } : null;
      out.discussion = talking.slice(0, 8).map(t => ({ name: t.name, mentions: t.mentions, upvotes: t.upvotes }));

      // Candidate communities: anything named after the entity, anything the
      // category turns up, and everywhere the entity is actually discussed.
      const cat = category ? await reddit.searchSubreddits(category, 8) : [];
      const seen = new Set();
      const merged = [];
      for (const s of [...byName, ...cat]) {
        const k = s.name.toLowerCase();
        if (seen.has(k)) continue;
        seen.add(k); merged.push(s);
      }
      for (const t of talking) {
        const k = t.name.toLowerCase();
        if (seen.has(k)) continue;
        seen.add(k);
        merged.push({ name: t.name, members: 0, title: `${t.mentions} relevant post(s) in the last year` });
      }
      // Fill in the real size of any community we only learned about from a post.
      const unsized = merged.filter(s => !s.members).slice(0, 6);
      for (const s of unsized) {
        const a = await reddit.aboutSubreddit(s.name);
        if (a) { s.members = a.members; s.title = s.title || a.title; }
      }
      out.subreddit_detail = merged.slice(0, 12);
      out.subreddits = out.subreddit_detail.map(s => s.name);
      return out;
    } catch (e) { out._method = `reddit-oauth failed: ${e.message}`; }
  }

  if (hasApify()) {
    out._method = 'apify';
    try {
      const posts = await apifySearch(`${name}${category ? ` ${category}` : ''}`);
      const talking = tallyPosts(posts);
      out.discussion = talking.slice(0, 8).map(t => ({ name: t.name, mentions: t.mentions, upvotes: t.upvotes }));
      out.subreddit_detail = talking.slice(0, 12)
        .map(t => ({ name: t.name, members: 0, title: `${t.mentions} relevant post(s) in the last year` }));
      out.subreddits = out.subreddit_detail.map(s => s.name);
    } catch (e) { out._method = `apify failed: ${e.message}`; }
  }
  return out;
}

// The brief-level discovery the form calls as the user types.
async function discoverAll({ brand, competitors = [], category = '', geography = '' }, progress = () => {}) {
  const st = reddit.status();
  if (!st.ok && !hasApify()) {
    progress(100, 'Reddit lookup is not configured.');
    return { brand: { subreddits: [], subreddit_detail: [], _method: 'unconfigured' }, competitors: {}, category_subreddits: [], unconfigured: true, message: st.message };
  }

  const comps = competitors.map(c => String(c).trim()).filter(Boolean).slice(0, 8);
  progress(10, `Finding where ${brand} lives on Reddit…`);
  const brandOut = await discoverEntity(brand, { category }).catch(() => ({ subreddits: [], subreddit_detail: [], _method: 'failed' }));

  // Sequential rather than parallel: Reddit rate-limits bursts, and a 429 here
  // would silently produce an empty panel.
  const compOut = {};
  for (let i = 0; i < comps.length; i++) {
    progress(30 + Math.round((i / Math.max(1, comps.length)) * 45), `Checking ${comps[i]} (${i + 1}/${comps.length})…`);
    compOut[comps[i]] = await discoverEntity(comps[i], { category })
      .catch(() => ({ subreddits: [], subreddit_detail: [], _method: 'failed' }));
  }

  // The category's own communities — the ground that belongs to nobody yet, and
  // the first place the strategy agent looks for an opening.
  progress(82, 'Mapping the category communities…');
  let categorySubs = [];
  if (category) {
    try {
      if (reddit.hasOAuth()) {
        const [named, talking] = await Promise.all([
          reddit.searchSubreddits(category, 10),
          reddit.communitiesTalkingAbout(`${category}${geography ? ` ${geography}` : ''}`)
        ]);
        const seen = new Set(named.map(s => s.name.toLowerCase()));
        categorySubs = [...named];
        for (const t of talking) {
          if (seen.has(t.name.toLowerCase())) continue;
          seen.add(t.name.toLowerCase());
          categorySubs.push({ name: t.name, members: 0, title: `${t.mentions} relevant post(s) in the last year` });
        }
        for (const s of categorySubs.filter(x => !x.members).slice(0, 6)) {
          const a = await reddit.aboutSubreddit(s.name);
          if (a) { s.members = a.members; s.title = s.title || a.title; }
        }
      } else if (hasApify()) {
        categorySubs = tallyPosts(await apifySearch(`${category}${geography ? ` ${geography}` : ''}`))
          .map(t => ({ name: t.name, members: 0, title: `${t.mentions} relevant post(s) in the last year` }));
      }
      categorySubs = categorySubs.slice(0, 12);
    } catch { /* leave empty */ }
  }

  progress(95, 'Compiling.');
  return {
    brand: { ...brandOut, category_subreddits: categorySubs },
    competitors: compOut,
    category_subreddits: categorySubs,
    method: brandOut._method
  };
}

module.exports = { discoverAll, discoverEntity, hasApify };
