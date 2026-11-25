// Apify transport. Distinguishes "the actor failed" from "the actor found
// nothing" — the sibling apps returned [] for both, so a broken scrape read as
// "this competitor runs no ads", which is a confident, wrong finding.
const https = require('https');
const cancel = require('./cancel');
const { cred } = require('./creds');

const token = () => cred('apify_token', 'APIFY_TOKEN');
const configured = () => !!token();

function call(method, path, body, timeoutMs) {
  return new Promise(resolve => {
    const payload = body ? JSON.stringify(body) : null;
    const req = https.request({
      hostname: 'api.apify.com', path, method, timeout: timeoutMs,
      headers: { Accept: 'application/json', ...(payload ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(payload) } : {}) }
    }, res => {
      const chunks = [];
      res.on('data', c => chunks.push(c));
      res.on('end', () => {
        const text = Buffer.concat(chunks).toString('utf8');
        let json = null; try { json = JSON.parse(text); } catch { /* not json */ }
        resolve({ status: res.statusCode, json, text });
      });
    });
    req.on('timeout', () => { req.destroy(); resolve({ status: 0, json: null, error: 'timeout' }); });
    req.on('error', e => resolve({ status: 0, json: null, error: e.message }));
    cancel.track(req);
    if (payload) req.write(payload);
    req.end();
  });
}

// Run an actor synchronously and return its dataset items.
async function runSync(actorId, input, timeoutMs = 240000) {
  if (!configured()) return { ok: false, items: [], error: 'No Apify token configured.' };
  const id = String(actorId).replace('/', '~');
  const r = await call('POST',
    `/v2/acts/${id}/run-sync-get-dataset-items?token=${encodeURIComponent(token())}&timeout=${Math.floor(timeoutMs / 1000)}`,
    input, timeoutMs + 15000);
  if (r.error) return { ok: false, items: [], error: `Apify ${actorId}: ${r.error}` };
  if (Array.isArray(r.json)) return { ok: true, items: r.json };
  const msg = r.json && r.json.error ? (r.json.error.message || r.json.error.type) : `HTTP ${r.status}`;
  return { ok: false, items: [], error: `Apify ${actorId}: ${msg}` };
}

async function test() {
  if (!configured()) return { ok: false, message: 'No Apify token configured.' };
  const r = await call('GET', `/v2/users/me?token=${encodeURIComponent(token())}`, null, 20000);
  const d = r.json && r.json.data;
  if (!d || !d.id) return { ok: false, message: 'Apify rejected the token.' };
  const used = d.plan && d.plan.monthlyUsageCreditsUsd;
  return { ok: true, message: `Connected as ${d.username || d.id}${d.plan && d.plan.id ? ` on the ${d.plan.id} plan` : ''}${used != null ? ` — $${used} of monthly credit used` : ''}.` };
}

module.exports = { configured, runSync, test };
