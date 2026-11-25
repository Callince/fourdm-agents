// One HTTP helper for the whole app, on Node's built-in fetch.
//
// Every request carries two abort conditions at once: its own timeout, and the
// audit's Stop button (cancel.signal(), carried in AsyncLocalStorage so no call
// site has to thread it through). Stop therefore cuts a link check or a crawl
// mid-request instead of waiting for it.
const cancel = require('./cancel');
const online = require('./online');

const UA = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/152.0.0.0 Safari/537.36 AestheticPlus/1.0';

function signalFor(ms) {
  const parts = [AbortSignal.timeout(ms)];
  const s = cancel.signal();
  if (s) parts.push(s);
  return parts.length > 1 ? AbortSignal.any(parts) : parts[0];
}

// An incomplete certificate chain (the server omits its intermediate) is a
// real defect — curl, bots, payment gateways and older Android fail on it — but
// Chrome repairs it by fetching the intermediate itself, so visitors on Chrome
// see a working site. The crawl must still see the pages, so these specific
// chain errors (not expired, self-signed or wrong-name certificates) are
// retried without verification and flagged on the response as tlsWarning.
const CHAIN = new Set(['UNABLE_TO_VERIFY_LEAF_SIGNATURE', 'UNABLE_TO_GET_ISSUER_CERT_LOCALLY', 'UNABLE_TO_GET_ISSUER_CERT']);
const https = require('https');
const http = require('http');
// Some servers (webflow.com, big CDNs) send response headers larger than the
// 16 KB fetch() accepts; browsers accept far more. Those responses are fetched
// again through node:https with a 256 KB header allowance — certificate
// verification stays ON (only CHAIN errors above relax it).
const OVERSIZE = 'UND_ERR_HEADERS_OVERFLOW';
function lenient(url, { method, headers, body, timeout, redirect, as, maxBytes }, code, hops = 0) {
  return new Promise((resolve, reject) => {
    const u = new URL(url);
    const mod = u.protocol === 'http:' ? http : https;
    const req = mod.request({ hostname: u.hostname, port: u.port || (u.protocol === 'http:' ? 80 : 443), path: u.pathname + u.search, method,
      rejectUnauthorized: !CHAIN.has(code), maxHeaderSize: 262144,
      headers: { 'User-Agent': UA, 'Accept-Language': 'en-US,en;q=0.9', ...headers } }, res => {
      if (redirect === 'follow' && res.statusCode >= 300 && res.statusCode < 400 && res.headers.location && hops < 6) {
        res.resume();
        const next = new URL(res.headers.location, url).toString();
        return guard.assertPublic(next).then(() => (code === OVERSIZE ? lenient(next, { method, headers, body, timeout, redirect, as, maxBytes }, code, hops + 1) : request(next, { method, headers, body, timeout, redirect, as, maxBytes }))).then(resolve, reject);
      }
      const out = { status: res.statusCode, ok: res.statusCode < 400, url, headers: res.headers, redirected: hops > 0, ...(CHAIN.has(code) ? { tlsWarning: code } : { bigHeaders: true }) };
      if (method === 'HEAD' || as === 'none') { res.resume(); return resolve(out); }
      const chunks = []; let size = 0;
      res.on('data', c => { size += c.length; if (size <= maxBytes) chunks.push(c); });
      res.on('end', () => {
        const buf = Buffer.concat(chunks);
        if (as === 'buffer') out.body = buf; else { out.body = buf.toString('utf8'); if (as === 'json') { try { out.json = JSON.parse(out.body); } catch { out.json = null; } } }
        resolve(out);
      });
      res.on('error', reject);
    });
    req.setTimeout(timeout, () => req.destroy(Object.assign(new Error('timeout'), { name: 'TimeoutError' })));
    req.on('error', reject);
    const sig = cancel.signal(); if (sig) sig.addEventListener('abort', () => req.destroy(), { once: true });
    if (body) req.write(typeof body === 'string' ? body : String(body));
    req.end();
  });
}

const guard = require('./guard');

/* Every fetch: the target, and every redirect hop, must be a public address
   (see guard.js). Redirects are therefore followed here, one hop at a time. */
/* Every fetch in the app comes through here, so this is where a dropped
   connection stops being an error and becomes a pause. A response that says
   404, 500 or "certificate expired" is the other end talking and is returned
   untouched; only a failure to reach anything at all waits. */
async function request(url, opts = {}) {
  return online.withNetwork(() => requestOnce(url, opts), {
    where: `fetching ${String(url).slice(0, 90)}`,
    onLog: opts.onLog || (() => {}),
    tries: opts.networkTries || 0,
    maxMs: opts.networkMaxMs || 0
  });
}

async function requestOnce(url, opts = {}) {
  const sim = online.simulatedFailure(`fetching ${String(url).slice(0, 60)}`);
  if (sim) throw sim;
  await guard.assertPublic(url);
  if ((opts.redirect || 'follow') !== 'follow' || guard.allowed()) return fetchOne(url, opts);
  let cur = url, r;
  for (let hop = 0; hop < 10; hop++) {
    r = await fetchOne(cur, { ...opts, redirect: 'manual' });
    const loc = r.headers && (r.headers.location || r.headers.Location);
    if (!(r.status >= 300 && r.status < 400 && loc)) { if (hop) { r.url = cur; r.redirected = true; } return r; }
    const next = new URL(loc, cur).toString();
    await guard.assertPublic(next);
    cur = next;
  }
  return r;
}

async function fetchOne(url, opts = {}) {
  try { return await strict(url, opts); }
  catch (e) {
    const code = e.cause && e.cause.code;
    if (!(CHAIN.has(code) && /^https:/.test(url)) && code !== OVERSIZE) throw e;
    const o = { method: 'GET', headers: {}, timeout: 20000, redirect: 'follow', as: 'text', maxBytes: 6e6, ...opts };
    return lenient(url, o, code);
  }
}

async function strict(url, { method = 'GET', headers = {}, body, timeout = 20000, redirect = 'follow', as = 'text', maxBytes = 6e6 } = {}) {
  const res = await fetch(url, {
    method, body, redirect, signal: signalFor(timeout),
    headers: { 'User-Agent': UA, 'Accept-Language': 'en-US,en;q=0.9', ...headers }
  });
  const out = { status: res.status, ok: res.ok, url: res.url || url, headers: Object.fromEntries(res.headers), redirected: res.redirected };
  if (method === 'HEAD' || as === 'none') { try { await res.body?.cancel(); } catch { /* already closed */ } return out; }
  if (as === 'buffer') {
    const buf = Buffer.from(await res.arrayBuffer());
    out.body = buf.length > maxBytes ? buf.subarray(0, maxBytes) : buf;
    return out;
  }
  // Read text with a size ceiling — a crawler that meets a 200 MB "page" must
  // not try to hold it.
  const reader = res.body?.getReader();
  let size = 0; const chunks = [];
  if (reader) {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.length; chunks.push(value);
      if (size > maxBytes) { try { await reader.cancel(); } catch { /* fine */ } out.truncated = true; break; }
    }
  }
  out.body = Buffer.concat(chunks).toString('utf8');
  if (as === 'json') { try { out.json = JSON.parse(out.body); } catch { out.json = null; } }
  return out;
}

const getJSON = async (url, opts = {}) => (await request(url, { ...opts, as: 'json', headers: { Accept: 'application/json', ...(opts.headers || {}) } }));

module.exports = { request, getJSON, UA };
