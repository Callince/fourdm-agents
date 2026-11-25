// The Brain — learned router (embedding request→tier classification).
//
// The keyword classifier in pipeline.classify() is a fine cold-start prior, but it
// is brittle: it routes on the presence of words like "strategy" or "compare", not
// on what a request actually resembles. This adds the embedding-similarity router
// the architecture called for — and, because it learns from how past requests were
// actually handled, it is also the reward/learning loop (the router gets smarter
// with use, the way deliberate effort becomes reflex through repetition).
//
// How it decides: embed the request, find the nearest past requests in the router
// namespace, and take a quality-weighted vote of the tiers that handled them. The
// vote only OVERRIDES the keyword prior when it is both close (a genuinely similar
// request exists) and agreed (the neighbours converge on one tier). Otherwise the
// prior stands. With Pinecone off, or before anything has been learned, this is
// exactly the keyword classifier — nothing regresses.
'use strict';
const { db, getSetting } = require('./db');
const pinecone = require('./pinecone');

db.exec(`
  CREATE TABLE IF NOT EXISTS router_examples (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    query      TEXT NOT NULL,
    tier       TEXT NOT NULL,          -- reflex|focused|deliberate|deep|comprehensive
    quality    REAL,                   -- computed confidence of the run that set it
    created_at TEXT DEFAULT (datetime('now'))
  );
`);

const enabled = () => getSetting('router_learned_enabled') !== '0';   // default on
const num = (k, d) => { const raw = getSetting(k); if (raw == null || raw === '') return d;
                        const v = Number(raw); return Number.isFinite(v) ? v : d; };
const MIN_SIM = () => num('router_min_sim', 0.80);      // nearest must be this close to trust the vote
const MIN_AGREE = () => num('router_min_agree', 0.60);  // winning tier's share of the weighted vote
const TIERS = new Set(['reflex', 'focused', 'deliberate', 'deep', 'comprehensive']);

// Decide the tier. `prior` is the keyword classifier's answer, used unless the
// learned vote is confident enough to override it.
async function route(query, prior = 'deliberate') {
  const info = { tier: prior, source: 'heuristic', confidence: 0, neighbours: 0 };
  if (!enabled() || !pinecone.configured() || !String(query || '').trim()) return info;

  let hits = [];
  try { hits = await pinecone.routerSearch(query, { topK: 8 }); } catch { return info; }
  hits = hits.filter(h => h.score >= 0.5 && TIERS.has(h.fields?.tier));
  if (!hits.length) return info;

  info.neighbours = hits.length;
  info.topSim = Number(hits[0].score.toFixed(3));

  // Quality-weighted vote: closer and better-rated neighbours count for more.
  const weight = {};
  let total = 0;
  for (const h of hits) {
    const q = Number(h.fields.quality) || 0.5;
    const w = h.score * (0.5 + q);            // similarity × quality
    weight[h.fields.tier] = (weight[h.fields.tier] || 0) + w;
    total += w;
  }
  const [winner, top] = Object.entries(weight).sort((a, b) => b[1] - a[1])[0];
  const agreement = total ? top / total : 0;

  // Override the prior only when a genuinely similar request exists AND the
  // neighbours converge. Otherwise the keyword prior stands.
  if (hits[0].score >= MIN_SIM() && agreement >= MIN_AGREE() && winner !== prior) {
    info.tier = winner;
    info.source = 'learned';
  } else if (winner === prior && hits[0].score >= MIN_SIM()) {
    info.source = 'confirmed';   // learned evidence agrees with the prior
  }
  info.confidence = Number(agreement.toFixed(2));
  info.vote = winner;
  return info;
}

// Learn from a completed run: remember that this request was handled at this tier,
// weighted by how good the answer was. Failures and hedged answers are not learned
// from — the router should compile down effort that WORKED, not repeat a misroute.
function learn({ query, tier, quality = null, degraded = false }) {
  if (!enabled() || !pinecone.configured()) return;
  if (!query || !TIERS.has(tier)) return;
  if (degraded) return;
  if (quality != null && quality < 0.4) return;
  try {
    const info = db.prepare(
      'INSERT INTO router_examples(query, tier, quality) VALUES(?,?,?)'
    ).run(String(query).slice(0, 2000), tier, quality);
    pinecone.routerUpsert([{ id: Number(info.lastInsertRowid), content: query, tier, quality }])
      .catch(() => {});
  } catch { /* learning is a bonus signal; never let it touch the response */ }
}

function stats() {
  const n = db.prepare('SELECT COUNT(*) n FROM router_examples').get().n;
  const byTier = db.prepare('SELECT tier, COUNT(*) n FROM router_examples GROUP BY tier').all();
  return { examples: n, byTier, enabled: enabled() };
}

module.exports = { route, learn, stats, enabled };
