// The Brain — Pinecone semantic memory backend.
//
// SQLite stays the system of record: it holds every field, the decay curve, the
// reinforcement counts, the relationships. Pinecone is added alongside it as the
// SEMANTIC layer — the thing local recall never had. Until now recall was lexical
// (keyword overlap), so a memory written as "the client wants India volumes" would
// not surface for "which market do we pull search data for". An embedding index
// closes that gap: meaning, not wording, drives retrieval, and it persists across
// runs so the Brain recalls the right thing even when the question is phrased new.
//
// Integrated inference is used deliberately: Pinecone hosts the embedding model and
// embeds the text server-side, so this needs only an API key over HTTPS — no
// separate embedding provider, no new dependency, consistent with the rest of the
// app. Every call degrades gracefully: if Pinecone is unconfigured or unreachable,
// memory falls back to the local lexical path and nothing breaks.
'use strict';
const https = require('https');
const { getSetting, setSetting } = require('./db');

// The records/search endpoints (integrated inference) are versioned; if Pinecone
// changes the contract this is the one line to bump.
const API_VERSION = '2025-01';
const CONTROL_HOST = 'api.pinecone.io';

const DEFAULTS = {
  index: 'the-brain',
  model: 'llama-text-embed-v2',   // hosted embedding model; text field mapped to "content"
  namespace: 'memory',
  cloud: 'aws',
  region: 'us-east-1'
};

const cfg = k => getSetting(`pinecone_${k}`) || DEFAULTS[k] || '';
const key = () => getSetting('pinecone_key') || process.env.PINECONE_API_KEY || '';
const configured = () => !!key();

// The resolved data-plane host is cached so we do not describe the index on every
// call. It is also persisted, so a fresh process skips the lookup entirely.
let hostCache = null;

/* ---- low-level request --------------------------------------------------- */
// Returns { status, body } where body is parsed JSON when possible, never throws.
function request({ hostname, method = 'POST', path, body = null, ndjson = null, timeout = 20000 }) {
  const payload = ndjson != null ? ndjson : (body != null ? JSON.stringify(body) : '');
  const headers = {
    'Api-Key': key(),
    'X-Pinecone-Api-Version': API_VERSION,
    'Accept': 'application/json'
  };
  if (payload) {
    headers['Content-Type'] = ndjson != null ? 'application/x-ndjson' : 'application/json';
    headers['Content-Length'] = Buffer.byteLength(payload);
  }
  return new Promise(resolve => {
    const req = https.request({ hostname, path, method, headers, timeout }, res => {
      let data = '';
      res.on('data', d => data += d);
      res.on('end', () => {
        let parsed = null;
        try { parsed = data ? JSON.parse(data) : {}; } catch { parsed = { raw: data }; }
        resolve({ status: res.statusCode, body: parsed });
      });
    });
    req.on('error', e => resolve({ status: 0, body: { error: e.message } }));
    req.on('timeout', () => { req.destroy(); resolve({ status: 0, body: { error: 'timeout' } }); });
    if (payload) req.write(payload);
    req.end();
  });
}

const errText = r => (r.body && (r.body.error?.message || r.body.error || r.body.message || r.body.raw)) ||
                     `HTTP ${r.status}`;

/* ---- index lifecycle ----------------------------------------------------- */
// Resolve (and if necessary create) the index, returning its data-plane host.
// Creating it with integrated embedding means Pinecone owns the model and the
// dimension — the caller never has to compute a vector.
async function ensureIndex() {
  if (!configured()) return { ok: false, error: 'Pinecone is not configured.' };

  const stored = getSetting('pinecone_host');
  if (hostCache) return { ok: true, host: hostCache };
  if (stored) { hostCache = stored; return { ok: true, host: stored }; }

  const name = cfg('index');
  let d = await request({ hostname: CONTROL_HOST, method: 'GET', path: `/indexes/${encodeURIComponent(name)}` });

  // Not there yet — create it for the chosen embedding model, then wait for ready.
  if (d.status === 404) {
    const create = await request({
      hostname: CONTROL_HOST, method: 'POST', path: '/indexes/create-for-model',
      body: {
        name, cloud: cfg('cloud'), region: cfg('region'),
        embed: { model: cfg('model'), field_map: { text: 'content' } }
      }
    });
    if (create.status >= 300 && create.status !== 409) {
      return { ok: false, error: `Could not create index: ${errText(create)}` };
    }
    // Poll describe until the host is assigned and the index reports ready.
    for (let i = 0; i < 20; i++) {
      d = await request({ hostname: CONTROL_HOST, method: 'GET', path: `/indexes/${encodeURIComponent(name)}` });
      if (d.status < 300 && d.body?.host && d.body?.status?.ready) break;
      await new Promise(r => setTimeout(r, 3000));
    }
  }

  if (d.status >= 300 || !d.body?.host) return { ok: false, error: `Could not resolve index: ${errText(d)}` };
  hostCache = d.body.host;
  setSetting('pinecone_host', hostCache);
  return { ok: true, host: hostCache, dimension: d.body.dimension, ready: !!d.body?.status?.ready };
}

/* ---- write --------------------------------------------------------------- */
// Mirror memories into the index. Records carry only what retrieval needs — the
// text (which Pinecone embeds) plus stable metadata for filtering. Strength and
// decay stay in SQLite, applied when the hit is hydrated back into a real row.
async function upsertMemories(records) {
  if (!configured() || !records?.length) return { ok: false, skipped: true };
  const ix = await ensureIndex();
  if (!ix.ok) return ix;

  const ndjson = records.map(r => JSON.stringify({
    _id: `mem-${r.id}`,
    content: String(r.content || '').slice(0, 8000),
    kind: r.kind || 'episodic',
    importance: Number(r.importance) || 0.5,
    origin: r.origin || 'brain'
  })).join('\n');

  return writeRecords(cfg('namespace'), ndjson, records.length);
}

// Generic NDJSON writer — one code path for the memory namespace and the cache
// namespace, so both share ensureIndex, error handling and versioning.
async function writeRecords(namespace, ndjson, count) {
  const ix = await ensureIndex();
  if (!ix.ok) return ix;
  const r = await request({
    hostname: ix.host, method: 'POST',
    path: `/records/namespaces/${encodeURIComponent(namespace)}/upsert-records`,
    ndjson
  });
  if (r.status >= 300) return { ok: false, error: errText(r) };
  return { ok: true, count };
}

// Fire-and-forget single upsert, for the encode() hot path. Never rejects.
function mirror(record) {
  if (!configured()) return;
  upsertMemories([record]).catch(() => {});
}

async function remove(ids, { namespace = null, prefix = 'mem-' } = {}) {
  if (!configured() || !ids?.length) return { ok: false, skipped: true };
  const ix = await ensureIndex();
  if (!ix.ok) return ix;
  const r = await request({
    hostname: ix.host, method: 'POST', path: '/vectors/delete',
    body: { ids: ids.map(id => `${prefix}${id}`), namespace: namespace || cfg('namespace') }
  });
  return { ok: r.status < 300, error: r.status >= 300 ? errText(r) : null };
}

/* ---- read ---------------------------------------------------------------- */
// Semantic search. Returns [{ id, score, kind, fields }] — raw ids the caller then
// hydrates from SQLite so the local strength/recency/importance still govern rank.
// namespace/idPrefix/fields/filter are parameterised so the same search serves the
// memory namespace and the fast-path cache namespace.
async function query(text, { topK = 20, kinds = null, namespace = null,
                             filter = null, idPrefix = 'mem-', fields = ['kind'] } = {}) {
  if (!configured() || !String(text || '').trim()) return [];
  const ix = await ensureIndex();
  if (!ix.ok) return [];

  const q = { inputs: { text: String(text).slice(0, 4000) }, top_k: Math.min(topK, 100) };
  const f = filter || (kinds?.length ? { kind: { '$in': kinds } } : null);

  const r = await request({
    hostname: ix.host, method: 'POST',
    path: `/records/namespaces/${encodeURIComponent(namespace || cfg('namespace'))}/search`,
    body: { query: f ? { ...q, filter: f } : q, fields }
  });
  if (r.status >= 300) return [];

  const rx = new RegExp('^' + idPrefix);
  const hits = r.body?.result?.hits || [];
  return hits.map(h => ({
    id: Number(String(h._id || '').replace(rx, '')),
    score: Number(h._score) || 0,
    kind: h.fields?.kind || null,
    fields: h.fields || {}
  })).filter(h => Number.isFinite(h.id));
}

/* ---- fast-path cache namespace ------------------------------------------- */
// The System-1 cache lives in its own namespace of the same index. The embedded
// field is the QUESTION (mapped to `content`), so lookups match on question
// similarity; the answer itself is held in SQLite and fetched by id on a hit.
const CACHE_NS = 'cache';

function cacheUpsert(rows) {
  if (!configured() || !rows?.length) return Promise.resolve({ ok: false, skipped: true });
  const ndjson = rows.map(r => JSON.stringify({
    _id: `c-${r.id}`,
    content: String(r.content || '').slice(0, 4000),   // the question — this is what gets embedded
    scope: r.scope || 'general',
    mode: r.mode || ''
  })).join('\n');
  return writeRecords(CACHE_NS, ndjson, rows.length);
}

function cacheSearch(text, { scope = null, topK = 3 } = {}) {
  return query(text, {
    topK, namespace: CACHE_NS, idPrefix: 'c-', fields: ['scope', 'mode'],
    filter: scope ? { scope: { '$eq': scope } } : null
  });
}

function cacheRemove(ids) { return remove(ids, { namespace: CACHE_NS, prefix: 'c-' }); }

/* ---- router namespace (learned request→tier classification) -------------- */
// The router learns which tier of thinking a request needs by remembering how
// past requests were handled. Each example embeds the QUESTION; the tier it was
// answered at (and the quality of that answer) ride along as metadata for a
// nearest-neighbour vote at classify time.
const ROUTER_NS = 'router';

function routerUpsert(rows) {
  if (!configured() || !rows?.length) return Promise.resolve({ ok: false, skipped: true });
  const ndjson = rows.map(r => JSON.stringify({
    _id: `r-${r.id}`,
    content: String(r.content || '').slice(0, 2000),   // the question — embedded
    tier: r.tier || 'deliberate',
    quality: Number(r.quality) || 0.5
  })).join('\n');
  return writeRecords(ROUTER_NS, ndjson, rows.length);
}

function routerSearch(text, { topK = 8 } = {}) {
  return query(text, { topK, namespace: ROUTER_NS, idPrefix: 'r-', fields: ['tier', 'quality'] });
}

function routerRemove(ids) { return remove(ids, { namespace: ROUTER_NS, prefix: 'r-' }); }

/* ---- ops ----------------------------------------------------------------- */
// One-time (or on-demand) backfill of everything already in SQLite. Batched so a
// few thousand memories do not go up as one oversized request.
async function syncAll(rows) {
  if (!configured()) return { ok: false, error: 'Pinecone is not configured.' };
  const ix = await ensureIndex();
  if (!ix.ok) return ix;

  let synced = 0;
  for (let i = 0; i < rows.length; i += 100) {
    const batch = rows.slice(i, i + 100);
    const r = await upsertMemories(batch);
    if (!r.ok) return { ok: false, synced, error: r.error };
    synced += batch.length;
  }
  return { ok: true, synced };
}

async function test() {
  if (!configured()) return { ok: false, error: 'No Pinecone API key set.' };
  const ix = await ensureIndex();
  if (!ix.ok) return ix;
  return { ok: true, host: ix.host, index: cfg('index'), model: cfg('model'),
           namespace: cfg('namespace'), dimension: ix.dimension };
}

// Non-secret view for the UI.
function settings() {
  return {
    configured: configured(),
    index: cfg('index'), model: cfg('model'), namespace: cfg('namespace'),
    cloud: cfg('cloud'), region: cfg('region'),
    host: getSetting('pinecone_host') || null
  };
}

// Save config. A masked key means "leave the stored secret alone". Changing the
// index or region invalidates the cached host.
function save(b = {}) {
  if (b.key !== undefined && b.key !== '••••••' && String(b.key).trim()) {
    setSetting('pinecone_key', String(b.key).trim());
  }
  for (const f of ['index', 'model', 'namespace', 'cloud', 'region']) {
    if (b[f] !== undefined && String(b[f]).trim()) setSetting(`pinecone_${f}`, String(b[f]).trim());
  }
  if (b.index !== undefined || b.region !== undefined || b.cloud !== undefined) {
    setSetting('pinecone_host', '');   // force re-resolve on next call
    hostCache = null;
  }
  return settings();
}

module.exports = {
  configured, settings, save, ensureIndex, test,
  upsertMemories, mirror, remove, query, syncAll, DEFAULTS,
  cacheUpsert, cacheSearch, cacheRemove,
  routerUpsert, routerSearch, routerRemove
};
