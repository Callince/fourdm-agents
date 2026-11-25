// Pinecone client — zero dependencies, hand-rolled against the REST API.
//
// Three planes are used:
//   • control    https://api.pinecone.io/indexes         create / describe / list
//   • inference  https://api.pinecone.io/embed           hosted embeddings
//   • data       https://{index_host}/…                  upsert / query / delete / stats
//
// The index is created on first use if it does not exist, so the user only has
// to paste an API key. Everything degrades cleanly: with no key configured every
// function here is a no-op and the app behaves exactly as it did before.
//
// A NOTE ON WHAT PINECONE IS FOR. Pinecone is a vector database, not a blob
// store — a single record's metadata is capped at 40 KB, and agent outputs here
// routinely run past 200 KB. So the split is deliberate:
//   • every agent output is CHUNKED by section, embedded, and stored as records
//     — this is what makes semantic recall and cross-brief reuse possible;
//   • one MANIFEST record per run carries the fingerprint and the ordered list of
//     its chunk ids, so a complete output can be reassembled from Pinecone alone
//     if the local SQLite mirror is ever lost;
//   • SQLite stays as the fast local mirror and the authoritative exact-match
//     cache, because an equality check on a hash must never depend on a network
//     round-trip or on approximate-nearest-neighbour scoring.
// Claiming a vector DB can serve byte-exact reuse on its own would be wrong, and
// wrong here means wrong numbers in a board deck.
const https = require('https');
const { getSetting } = require('../db');

const API_VERSION = '2025-10';
const CONTROL_HOST = 'api.pinecone.io';

// ---- configuration ----------------------------------------------------------
const apiKey = () => getSetting('pinecone_key') || process.env.PINECONE_API_KEY || '';
const indexName = () => (getSetting('pinecone_index') || process.env.PINECONE_INDEX || 'strategy-team').trim();
const cloud = () => getSetting('pinecone_cloud') || process.env.PINECONE_CLOUD || 'aws';
const region = () => getSetting('pinecone_region') || process.env.PINECONE_REGION || 'us-east-1';
// llama-text-embed-v2 supports 1024 (default), 2048, 768, 512, 384.
const EMBED_MODEL = () => getSetting('pinecone_embed_model') || 'llama-text-embed-v2';
const DIMENSION = 1024;

const configured = () => !!apiKey();

// Last error, surfaced to the UI so a silent degradation is impossible.
let lastError = null;
const getLastError = () => lastError;

// ---- low-level HTTP ---------------------------------------------------------
function request(host, path, method, body, timeoutMs = 60000) {
  const key = apiKey();
  if (!key) return Promise.resolve(null);
  const payload = body ? JSON.stringify(body) : null;
  const headers = {
    'Api-Key': key,
    'X-Pinecone-Api-Version': API_VERSION,
    Accept: 'application/json',
    ...(payload ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(payload) } : {})
  };
  return new Promise((resolve, reject) => {
    const req = https.request({ hostname: host, path, method, headers, timeout: timeoutMs }, res => {
      let data = '';
      res.setEncoding('utf8');
      res.on('data', d => { data += d; });
      res.on('end', () => {
        let json = null;
        try { json = data ? JSON.parse(data) : null; } catch { /* non-JSON body */ }
        if (res.statusCode >= 400) {
          const msg = (json && (json.message || json.error?.message)) || `HTTP ${res.statusCode}`;
          const err = new Error(`Pinecone: ${msg}`);
          err.status = res.statusCode;
          return reject(err);
        }
        resolve(json);
      });
    });
    req.on('error', e => reject(new Error(`Pinecone network error: ${e.message}`)));
    req.on('timeout', () => { req.destroy(); reject(new Error('Pinecone request timed out')); });
    if (payload) req.write(payload);
    req.end();
  });
}

// ---- index lifecycle --------------------------------------------------------
let hostCache = { name: '', host: '', at: 0 };
const HOST_TTL = 10 * 60 * 1000;

async function describeIndex(name) {
  try { return await request(CONTROL_HOST, `/indexes/${encodeURIComponent(name)}`, 'GET'); }
  catch (e) { if (e.status === 404) return null; throw e; }
}

async function createIndex(name) {
  return request(CONTROL_HOST, '/indexes', 'POST', {
    name,
    vector_type: 'dense',
    dimension: DIMENSION,
    metric: 'cosine',
    spec: { serverless: { cloud: cloud(), region: region() } },
    deletion_protection: 'disabled'
  });
}

// Resolve the index host, creating the index on first use and waiting for it to
// become ready. Memoized — the host is stable for the life of the index.
async function ensureIndex() {
  if (!configured()) return '';
  const name = indexName();
  if (hostCache.name === name && hostCache.host && Date.now() - hostCache.at < HOST_TTL) return hostCache.host;

  let idx = await describeIndex(name);
  if (!idx) {
    await createIndex(name);
    // Serverless indexes are usually ready in seconds; poll rather than assume.
    for (let i = 0; i < 30; i++) {
      await new Promise(r => setTimeout(r, 2000));
      idx = await describeIndex(name);
      if (idx && idx.status && idx.status.ready) break;
    }
  }
  if (!idx || !idx.host) throw new Error(`Pinecone index "${name}" is not ready yet — try again in a moment.`);
  hostCache = { name, host: idx.host, at: Date.now() };
  return idx.host;
}

// ---- embeddings -------------------------------------------------------------
// Pinecone caps a single embed call; batch to stay well inside it.
const EMBED_BATCH = 90;

async function embed(texts, inputType = 'passage') {
  if (!configured() || !texts || !texts.length) return [];
  const out = [];
  for (let i = 0; i < texts.length; i += EMBED_BATCH) {
    const batch = texts.slice(i, i + EMBED_BATCH).map(t => ({ text: String(t || '').slice(0, 8000) || ' ' }));
    const res = await request(CONTROL_HOST, '/embed', 'POST', {
      model: EMBED_MODEL(),
      parameters: { input_type: inputType, truncate: 'END' },
      inputs: batch
    }, 90000);
    for (const d of (res && res.data) || []) out.push(d.values);
  }
  return out;
}

const embedOne = async (text, inputType = 'query') => (await embed([text], inputType))[0] || null;

// ---- data plane -------------------------------------------------------------
const UPSERT_BATCH = 90;   // records per upsert call

async function upsert(vectors, namespace) {
  if (!configured() || !vectors || !vectors.length) return 0;
  const host = await ensureIndex();
  let n = 0;
  for (let i = 0; i < vectors.length; i += UPSERT_BATCH) {
    const batch = vectors.slice(i, i + UPSERT_BATCH);
    await request(host, '/vectors/upsert', 'POST', { vectors: batch, namespace }, 90000);
    n += batch.length;
  }
  return n;
}

async function query(vector, { namespace, topK = 8, filter, includeValues = false } = {}) {
  if (!configured() || !vector) return [];
  const host = await ensureIndex();
  const body = { vector, topK, namespace, includeMetadata: true, includeValues };
  if (filter) body.filter = filter;
  const res = await request(host, '/query', 'POST', body, 60000);
  return (res && res.matches) || [];
}

async function deleteByIds(ids, namespace) {
  if (!configured() || !ids || !ids.length) return 0;
  const host = await ensureIndex();
  for (let i = 0; i < ids.length; i += 500) {
    await request(host, '/vectors/delete', 'POST', { ids: ids.slice(i, i + 500), namespace }, 60000);
  }
  return ids.length;
}

async function deleteByFilter(filter, namespace) {
  if (!configured() || !filter) return false;
  const host = await ensureIndex();
  await request(host, '/vectors/delete', 'POST', { filter, namespace }, 60000);
  return true;
}

/* Delete everything in one namespace.

   Needed because a stored run outlives the brief that produced it: recall injects
   this brand's prior work into every future agent, so a namespace filled from a
   superseded brief keeps feeding the old subject into new content long after the
   local runs have been cleared. Deliberate and explicit — nothing calls this
   automatically. */
async function purgeNamespace(namespace) {
  if (!configured() || !namespace) return false;
  const host = await ensureIndex();
  try {
    await request(host, '/vectors/delete', 'POST', { deleteAll: true, namespace }, 60000);
  } catch (e) {
    // Pinecone 404s a namespace that holds nothing. "Already empty" is the
    // outcome this call was asked for, so it is a success, not an error — and
    // reporting it as a failure would make a user run it again looking for the
    // problem. Anything else is a real failure and must surface.
    if (!/namespace not found/i.test(e.message || '')) throw e;
    return true;
  }
  return true;
}

async function stats() {
  if (!configured()) return null;
  const host = await ensureIndex();
  return request(host, '/describe_index_stats', 'POST', {}, 30000);
}

// Fetch records by id (used to reassemble a full output from its chunks).
async function fetchByIds(ids, namespace) {
  if (!configured() || !ids || !ids.length) return {};
  const host = await ensureIndex();
  const out = {};
  for (let i = 0; i < ids.length; i += 100) {
    const qs = ids.slice(i, i + 100).map(id => `ids=${encodeURIComponent(id)}`).join('&');
    const ns = namespace ? `&namespace=${encodeURIComponent(namespace)}` : '';
    const res = await request(host, `/vectors/fetch?${qs}${ns}`, 'GET', null, 60000);
    Object.assign(out, (res && res.vectors) || {});
  }
  return out;
}

// Wrap any call so a vector-layer failure can never take an agent run down with
// it. The knowledge layer is an accelerator; the app must work without it.
async function safe(fn, fallback = null) {
  if (!configured()) return fallback;
  try { const r = await fn(); lastError = null; return r; }
  catch (e) { lastError = e.message; return fallback; }
}

module.exports = {
  configured, ensureIndex, describeIndex, indexName, cloud, region,
  embed, embedOne, upsert, query, deleteByIds, deleteByFilter, purgeNamespace, stats, fetchByIds,
  safe, getLastError, DIMENSION, EMBED_MODEL, API_VERSION
};
