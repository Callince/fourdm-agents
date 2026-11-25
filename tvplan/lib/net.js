'use strict';
// Network layer. An outage PAUSES and resumes rather than failing the ingest,
// because a half-ingested register is worse than a late one.
const https = require('node:https');
const http = require('node:http');
const net = require('node:net');
const dns = require('node:dns');
const zlib = require('node:zlib');
const fs = require('node:fs');

const OFFLINE = new Set(['ENOTFOUND', 'ECONNREFUSED', 'EAI_AGAIN', 'ENETUNREACH', 'ENETDOWN', 'EHOSTUNREACH']);
const UA = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/125.0 Safari/537.36';

const status = { online: true, message: '' };

function isOffline(e) { return !!e && (OFFLINE.has(e.code) || /getaddrinfo|socket hang up|ECONNRESET/i.test(e.message || '')); }

function probe() {
  return new Promise((res) => {
    let done = false;
    const finish = (ok) => { if (!done) { done = true; res(ok); } };
    const s = net.connect({ host: '1.1.1.1', port: 443, timeout: 4000 });
    s.on('connect', () => { s.destroy(); finish(true); });
    s.on('error', () => { s.destroy(); });
    s.on('timeout', () => { s.destroy(); });
    dns.lookup('www.trai.gov.in', (err) => { if (!err) finish(true); });
    setTimeout(() => finish(false), 4500);
  });
}

// Wait for the connection to come back. Never counts against a retry budget.
async function waitForNetwork(maxMs = 180000, onStatus) {
  const started = Date.now();
  status.online = false;
  status.message = 'No Network Found. Connect to Wifi';
  if (onStatus) onStatus(status.message);
  while (Date.now() - started < maxMs) {
    if (await probe()) { status.online = true; status.message = ''; if (onStatus) onStatus(''); return true; }
    await new Promise((r) => setTimeout(r, 5000));
  }
  return false;
}

function request(url, opts = {}) {
  return new Promise((resolve, reject) => {
    const u = new URL(url);
    const mod = u.protocol === 'https:' ? https : http;
    const req = mod.request(u, {
      method: opts.method || 'GET',
      headers: Object.assign({
        'user-agent': UA,
        'accept': '*/*',
        'accept-encoding': 'gzip, deflate',
        'accept-language': 'en-IN,en;q=0.9',
      }, opts.headers || {}),
      timeout: opts.timeout || 180000,
    }, (res) => {
      if ([301, 302, 303, 307, 308].includes(res.statusCode) && res.headers.location && (opts._hops || 0) < 5) {
        res.resume();
        return resolve(request(new URL(res.headers.location, url).toString(), Object.assign({}, opts, { _hops: (opts._hops || 0) + 1 })));
      }
      const enc = (res.headers['content-encoding'] || '').toLowerCase();
      let stream = res;
      if (enc === 'gzip') stream = res.pipe(zlib.createGunzip());
      else if (enc === 'deflate') stream = res.pipe(zlib.createInflate());
      resolve({ status: res.statusCode, headers: res.headers, stream });
    });
    req.on('timeout', () => req.destroy(new Error('timeout')));
    req.on('error', reject);
    if (opts.body) req.write(opts.body);
    req.end();
  });
}

// Fetch to a buffer, with an offline pause + bounded retry on service errors.
async function get(url, opts = {}) {
  const tries = opts.retries ?? 3;
  for (let attempt = 1; attempt <= tries; attempt++) {
    try {
      const r = await request(url, opts);
      if (r.status >= 500 || r.status === 429) { r.stream.resume(); throw new Error('HTTP ' + r.status); }
      const chunks = [];
      for await (const c of r.stream) chunks.push(c);
      return { status: r.status, headers: r.headers, body: Buffer.concat(chunks) };
    } catch (e) {
      // A DNS failure looks identical whether the machine is offline or the host
      // simply does not exist. Probing separates them, and the distinction
      // matters: treating a permanently dead host (ddfreedish.gov.in is NXDOMAIN,
      // Airtel's endpoint does not resolve from outside India) as an outage means
      // the retry budget is never consumed and the call loops forever.
      if (isOffline(e)) {
        const online = await probe();
        if (!online) {
          const back = await waitForNetwork(180000, opts.onStatus);
          if (!back) throw new Error('No Network Found. Connect to Wifi');
          attempt--;   // a genuine outage must not consume the retry budget
          continue;
        }
        // Online, but this host is unreachable. Fall through to normal retries.
      }
      if (attempt === tries) throw e;
      await new Promise((r) => setTimeout(r, 1500 * attempt));
    }
  }
}

// Stream a response line-agnostically through a chunk handler, never buffering
// the whole body. Required for the 312 MB Broadcast Seva register.
async function stream(url, onChunk, opts = {}) {
  const r = await request(url, opts);
  if (r.status !== 200) { r.stream.resume(); throw new Error('HTTP ' + r.status + ' for ' + url); }
  let bytes = 0;
  for await (const c of r.stream) { bytes += c.length; onChunk(c, bytes); }
  return { status: r.status, headers: r.headers, bytes };
}

async function download(url, dest, opts = {}) {
  const out = fs.createWriteStream(dest);
  let bytes = 0;
  const r = await request(url, opts);
  if (r.status !== 200) { r.stream.resume(); out.close(); throw new Error('HTTP ' + r.status + ' for ' + url); }
  await new Promise((res, rej) => {
    r.stream.on('data', (c) => { bytes += c.length; });
    r.stream.pipe(out);
    out.on('finish', res); out.on('error', rej); r.stream.on('error', rej);
  });
  return { bytes, dest };
}

module.exports = { get, stream, download, request, waitForNetwork, isOffline, status };
