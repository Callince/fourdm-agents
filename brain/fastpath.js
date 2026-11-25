// The Brain — System-1 fast path (semantic cache + escalation signals).
//
// Real cognition does not run full deliberate reasoning on every input. The vast
// majority of thought is fast, cached and automatic (System 1); only a small,
// genuinely novel or high-stakes fraction escalates to slow, effortful reasoning
// (System 2). The Brain's slow path — the region chain, the critique loop, the
// verify — is System 2. This module is System 1: it answers routine, familiar
// requests from a semantic cache without touching the chain at all, and it hands
// the router the signals (novelty, quality) that decide when to escalate.
//
// Two guardrails make this safe in a client-work tool:
//   1. Every cache entry is SCOPED to the recognised brand/entity, so client A's
//      cached answer can never surface for a question about client B.
//   2. Anything that turns on live data (rankings, prices, "latest", reviews) is
//      never served from cache — those must always run fresh.
// A cache miss, or Pinecone being unconfigured, is byte-for-byte the old behaviour.
'use strict';
const { db, getSetting } = require('./db');
const memory = require('./memory');
const pinecone = require('./pinecone');

db.exec(`
  CREATE TABLE IF NOT EXISTS fastcache (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    scope       TEXT NOT NULL,            -- recognised entity, or 'general'
    question    TEXT NOT NULL,
    answer      TEXT NOT NULL,
    mode        TEXT,                     -- the slow-path mode that produced it
    confidence  REAL,                     -- computed confidence at store time
    hits        INTEGER DEFAULT 0,        -- times served from cache
    created_at  TEXT DEFAULT (datetime('now')),
    last_used   TEXT DEFAULT (datetime('now'))
  );
  CREATE INDEX IF NOT EXISTS idx_fastcache_scope ON fastcache(scope);
`);

const enabled = () => getSetting('fastpath_enabled') !== '0';           // default on
// getSetting returns null for an unset key, and Number(null) is 0 (finite), which
// would silently override every default with 0 — so an unset/empty key must fall
// through to the default explicitly.
const num = (k, d) => {
  const raw = getSetting(k);
  if (raw == null || raw === '') return d;
  const v = Number(raw);
  return Number.isFinite(v) ? v : d;
};
const ttlHours = () => num('fastcache_ttl_h', 72);                      // answers go stale
const threshold = () => { const v = num('fastcache_threshold', 0.86); return v > 0 && v <= 1 ? v : 0.86; };
const noveltyEscalate = () => { const v = num('novelty_escalate', 0.72); return v > 0 && v <= 1 ? v : 0.72; };

// Scope a request to the client it is about, so the cache never crosses clients.
function scopeOf(query) {
  const m = memory.recognises(query);
  return m.length ? m[0] : 'general';
}

// A request that turns on the state of the world must always run fresh — serving
// a cached ranking, price or "latest" answer would be worse than slow. Mirrors
// the world-state terms the slow path's needsEvidence gate uses.
const FRESH = /\b(rank|ranking|ranks|traffic|volume|keyword|backlink|competitor|competitors|serp|spend|cpc|cpm|roas|impressions|clicks|conversions|price|pricing|stock|inventory|revenue|sales|current|currently|latest|today|this month|last month|this year|recent|recently|trend|trending|audit|crawl|scrape|news|review|reviews|rating|ratings|live|now|best|top \d|leading|market share|launched|announced)\b/i;
const cacheable = query => enabled() && !FRESH.test(String(query || ''));

const withinTTL = row => {
  const age = (Date.now() - new Date((row.last_used || row.created_at).replace(' ', 'T') + 'Z').getTime()) / 3600000;
  return age <= ttlHours();
};

/* ---- probe: the one System-1 read ---------------------------------------- */
// A single semantic lookup that returns everything the router needs: whether a
// cached answer can be served now, and how NOVEL this request is (1 − nearest
// known similarity). Novelty is the emotion the escalation gate runs on — an
// unfamiliar request raises uncertainty and earns the slow path even if the
// keyword classifier thought it was routine. One Pinecone round trip; instant and
// inert when Pinecone is unconfigured (novelty 0 → nothing escalates spuriously).
async function probe(query) {
  const scope = scopeOf(query);
  const out = { scope, canCache: cacheable(query), cacheHit: null, novelty: 0, similarity: 0 };
  if (!enabled() || !pinecone.configured()) return out;

  let hits = [];
  try { hits = await pinecone.cacheSearch(query, { scope, topK: 3 }); } catch { return out; }
  if (!hits.length) return out;

  out.similarity = hits[0].score;
  out.novelty = Math.max(0, 1 - hits[0].score);

  if (out.canCache && hits[0].score >= threshold()) {
    const row = db.prepare('SELECT * FROM fastcache WHERE id = ?').get(hits[0].id);
    if (row && withinTTL(row)) {
      db.prepare('UPDATE fastcache SET hits = hits + 1, last_used = datetime(\'now\') WHERE id = ?').run(row.id);
      out.cacheHit = row;
    }
  }
  return out;
}

/* ---- store: quality-gated promotion into System 1 ------------------------ */
// Only good, committed, non-degraded answers become cache. This is the quality
// check made load-bearing: a hedged, low-confidence, degraded, or broken-on-
// verify answer is never promoted, because System-1 automaticity should form only
// from System-2 effort that actually succeeded — the way expertise compiles down
// from reasoning that worked, not from every attempt.
function store({ query, answer, scope, mode, confidenceScore = null, degraded = false, verdict = null }) {
  if (!cacheable(query) || !pinecone.configured()) return { stored: false };
  if (!answer || String(answer).trim().length < 40) return { stored: false };
  if (degraded) return { stored: false };
  if (verdict === 'broken') return { stored: false };
  if (confidenceScore != null && confidenceScore < 0.5) return { stored: false };

  const sc = scope || scopeOf(query);
  const info = db.prepare(
    'INSERT INTO fastcache(scope, question, answer, mode, confidence) VALUES(?,?,?,?,?)'
  ).run(sc, String(query).slice(0, 4000), String(answer), mode || null, confidenceScore);
  const id = Number(info.lastInsertRowid);
  pinecone.cacheUpsert([{ id, content: query, scope: sc, mode }]).catch(() => {});
  return { stored: true, id, scope: sc };
}

function forget(id) {
  db.prepare('DELETE FROM fastcache WHERE id = ?').run(id);
  pinecone.cacheRemove([id]).catch(() => {});
}

function stats() {
  const n = db.prepare('SELECT COUNT(*) n FROM fastcache').get().n;
  const served = db.prepare('SELECT COALESCE(SUM(hits),0) s FROM fastcache').get().s;
  return { entries: n, served, enabled: enabled(), threshold: threshold(), ttlHours: ttlHours() };
}

module.exports = { probe, store, forget, scopeOf, cacheable, stats,
                   enabled, threshold, noveltyEscalate };
