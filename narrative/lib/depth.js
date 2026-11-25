// Social depth: how far a run goes into social media, chosen per story with a slider. Each level
// sets the run's budget (Apify and models, build and every top-up) and how collection spends it.
// Standard is the default and keeps a run at 10 cents or less.
//   sitePages:   Google result pages per platform in the shared site search (10 results a page)
//   comments:    comments to buy per platform under on-topic posts and threads
//   keyword:     also run each platform's own keyword search (volume; most results are off-topic)
//   perPlatform: results per platform per keyword-search run
//   rounds:      paid accuracy rounds a day while the social model is under 90%
import { q } from './db.js';

export const DEPTHS = [
  { id: 'light', name: 'Light', budget: 0.05, sitePages: 1, comments: 0, keyword: false, perPlatform: 0, rounds: 0,
    gets: 'Posts Google finds on Facebook, Instagram, Reddit, Quora and YouTube, plus the free sources (YouTube comments, Bluesky, Mastodon). No paid comments.' },
  { id: 'standard', name: 'Standard', budget: 0.10, sitePages: 2, comments: 30, keyword: false, perPlatform: 0, rounds: 1,
    gets: 'Light, plus the comments under on-topic Facebook and Instagram posts and Reddit threads. The default: 10 cents or less a run.' },
  { id: 'extended', name: 'Extended', budget: 0.30, sitePages: 5, comments: 120, keyword: false, perPlatform: 0, rounds: 2,
    gets: 'Two and a half times the Google results per platform and four times the comments, from more threads.' },
  { id: 'deep', name: 'Deep', budget: 1.00, sitePages: 5, comments: 250, keyword: true, perPlatform: 150, rounds: 3,
    gets: 'Extended, plus each platform\'s own keyword search on Facebook, Instagram, Reddit and Quora for volume (about 95% of those results are off-topic and are filtered out).' },
  { id: 'exhaustive', name: 'Exhaustive', budget: 3.00, sitePages: 10, comments: 600, keyword: true, perPlatform: 500, rounds: 6,
    gets: 'Everything at maximum: the largest searches, the deepest comment threads, and accuracy rounds until the social model reaches 90%.' },
];
// Scorecards add AI engines, ad libraries and model reading on top of the social collection. From
// Extended up they get this much more budget, so those channels do not starve the social scrape;
// Light and Standard share the one budget (Standard stays at 10 cents a run in all).
export const SC_EXTRA = { light: 0, standard: 0, extended: 0.25, deep: 0.75, exhaustive: 1.40 };
export const depthOf = (plan = {}) => DEPTHS.find((d) => d.id === plan.depth) || DEPTHS[1];

// Published per-result prices (Apify Store, BRONZE tier) and measured model cost per build.
const PRICE = { googlePage: 0.0025, fbPost: 0.004, fbComment: 0.002, igPost: 0.0023, igComment: 0.0023, reddit: 0.0018, redditStart: 0.02, quora: 0.00099 };
const MODELS = 0.012;
const FILL = 0.2;   // plan, relevance, narratives, top line (measured 0.010–0.014)

// What a run at this level is expected to cost, capped by its budget.
export function estimateDepth(d) {
  const google = 5 * d.sitePages * PRICE.googlePage + 4 * PRICE.googlePage;           // five platforms, plus web, news and trade-press discovery
  // On-topic threads usually run out before the comment allowance: in measured Standard runs about
  // 20% of it was bought (FILL), so the estimate uses that rate rather than the full allowance.
  const comments = d.comments ? FILL * (d.comments * (PRICE.fbComment + PRICE.igComment) + Math.min(d.comments, 60) * PRICE.reddit) + PRICE.redditStart * 0.5 : 0;
  const keyword = d.keyword ? d.perPlatform * (0.4 * PRICE.fbPost + 0.4 * PRICE.igPost + PRICE.reddit + PRICE.quora) + PRICE.redditStart : 0;
  const expected = google + comments + keyword + MODELS;
  return { expected: Math.min(d.budget, expected), budget: d.budget, parts: { google, comments, keyword, models: MODELS } };
}

// Typical cost of past runs at each level, from the cost ledger.
export function depthHistory() {
  const rows = q("SELECT s.plan, SUM(l.cost) cost FROM cost_ledger l JOIN stories s ON s.id=l.story_id WHERE s.status='ready' GROUP BY l.story_id").all();
  const by = {};
  // Only stories built with a chosen level (older builds ran a different, costlier collection).
  for (const r of rows) { let p = {}; try { p = JSON.parse(r.plan || '{}'); } catch {} if (!p.depth) continue; (by[p.depth] ||= []).push(r.cost); }
  return Object.fromEntries(Object.entries(by).map(([k, v]) => { const s = [...v].sort((a, b) => a - b); return [k, { runs: v.length, median: s[Math.floor(s.length / 2)], max: s[s.length - 1] }]; }));
}
export function depthCatalogue() {
  const h = depthHistory();
  return DEPTHS.map((d) => ({ ...d, estimate: estimateDepth(d), history: h[d.id] || null }));
}
