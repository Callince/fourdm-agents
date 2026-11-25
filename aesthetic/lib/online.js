// Is the network actually there, and if not, wait for it.
//
// A study is a twenty-minute chain of network calls — a browser measuring a
// site, a crawler assembling a corpus, six agents talking to a model provider.
// A dropped Wi-Fi connection in the middle of it used to end an agent, or worse,
// record "this page did not load" as a finding about the CLIENT'S SITE.
//
// Nothing in this application treats a missing network as a failure any more.
// It is a pause: the work waits, says so, and carries on where it left off when
// the connection comes back. Stop is the only thing that ends a wait.
//
// The check is a bare TCP connect rather than an HTTP request, so it costs
// nothing, needs no API key and cannot be confused by a provider being down:
//   • an IP with no DNS (1.1.1.1:443) answers "is there a route out at all"
//   • a hostname (openrouter.ai:443) answers "does DNS work and is the
//     provider reachable"
// A machine behind a captive portal fails both, which is the right answer.
'use strict';
const net = require('net');
const cancel = require('./cancel');

const PROBES = [
  // Two addresses, two ports each: the resolvers answer TCP on 53 as well as
  // 443, so a single busy moment on one port cannot look like a dead internet.
  { host: '1.1.1.1', port: 443, kind: 'route' },
  { host: '1.1.1.1', port: 53, kind: 'route' },
  { host: '8.8.8.8', port: 443, kind: 'route' },
  { host: '8.8.8.8', port: 53, kind: 'route' },
  { host: 'openrouter.ai', port: 443, kind: 'name' },
  { host: 'api.anthropic.com', port: 443, kind: 'name' }
];
const CACHE_MS = 2500;          // a burst of callers shares one answer
const PROBE_TIMEOUT = 7000;     // a loaded machine is not a disconnected one

let last = { at: 0, online: true, detail: 'not checked yet' };
let inflight = null;
const outages = [];             // { from, to, ms, where }
let current = null;             // the outage in progress, if any

function tcp({ host, port }, timeout = PROBE_TIMEOUT) {
  return new Promise(resolve => {
    let done = false;
    const s = new net.Socket();
    const finish = ok => { if (done) return; done = true; try { s.destroy(); } catch { /* closed */ } resolve(ok); };
    s.setTimeout(timeout, () => finish(false));
    s.once('error', () => finish(false));
    s.connect(port, host, () => finish(true));
  });
}

/* True when this machine can reach the internet. Cached briefly. */
/* A deliberate outage, for proving that the chain survives one.
   AP_SIMULATE_OFFLINE=<seconds> makes every connectivity check report offline
   for that long from the first check. Nothing else changes: the waits, the
   resumes and the log lines are the real ones. */
const SIM = Number(process.env.AP_SIMULATE_OFFLINE || 0) * 1000;
let simFrom = 0;
// An absolute end time, so a parent process and every child it spawns agree on
// exactly when the outage is over. probe.js passes it down in the environment.
let simUntil = Number(process.env.AP_SIMULATE_OFFLINE_UNTIL || 0) * 1000;
function simulatedOffline() {
  if (simUntil && Date.now() < simUntil) return true;
  if (!SIM) return false;
  if (!simFrom) simFrom = Date.now();
  return Date.now() - simFrom < SIM;
}
/* Cause an outage on purpose, for proving the chain survives one. Off unless
   AP_ALLOW_SIMULATE=1, because an application that can disconnect itself on
   request is not something to leave switched on. */
function simulate(seconds) {
  if (process.env.AP_ALLOW_SIMULATE !== '1') throw Object.assign(new Error('Outage simulation is off. Start with AP_ALLOW_SIMULATE=1 to enable it.'), { status: 403 });
  const s2 = Math.max(0, Math.min(3600, Number(seconds) || 0));
  simUntil = s2 ? Date.now() + s2 * 1000 : 0;
  last = { at: 0, online: !s2, detail: s2 ? `simulated outage for ${s2}s` : 'simulation cleared' };
  process.env.AP_SIMULATE_OFFLINE_UNTIL = s2 ? String(Math.round(simUntil / 1000)) : '';
  return { simulatedUntil: s2 ? new Date(simUntil).toISOString() : null, seconds: s2 };
}
/* When the simulated outage ends, in either form: an absolute end time shared
   with child processes, or a duration starting at the first question asked.
   It must consider BOTH — reading only the absolute form meant the duration
   form made the check lie without ever breaking a connection. */
function simulatedUntil() {
  if (simUntil && Date.now() < simUntil) return simUntil;
  if (SIM) {
    if (!simFrom) simFrom = Date.now();
    const end = simFrom + SIM;
    if (Date.now() < end) return end;
  }
  return 0;
}
/* A simulated outage has to break connections, not just make the check lie —
   otherwise the sockets keep working, nothing ever fails, and the test proves
   only that the app can ask whether it is online. Callers that open a socket
   check this first and reject with the error a real outage produces. */
function simulatedFailure(where = 'request') {
  if (!simulatedUntil()) return null;
  return Object.assign(new Error(`getaddrinfo ENOTFOUND (simulated outage during ${where})`),
    { code: 'ENOTFOUND', simulated: true });
}

async function check({ force = false } = {}) {
  if (simulatedOffline()) {
    last = { at: Date.now(), online: false, detail: `simulated outage (AP_SIMULATE_OFFLINE=${SIM / 1000}s)`, route: false, name: false };
    return false;
  }
  if (!force && Date.now() - last.at < CACHE_MS) return last.online;
  if (inflight) return inflight;
  inflight = (async () => {
    /* One failed round is not an outage. Chrome starting up, a Scrapy burst or
       a test suite running alongside can all make a four-second connect miss,
       and a FALSE outage is the worse failure: the application would sit and
       wait for a network that was there all along. So a failure is confirmed
       by a second round before it is believed — and the moment either round
       succeeds, it is online. */
    const round = async () => {
      const results = await Promise.all(PROBES.map(async p => ({ ...p, ok: await tcp(p) })));
      return {
        route: results.filter(r => r.kind === 'route').some(r => r.ok),
        name: results.filter(r => r.kind === 'name').some(r => r.ok)
      };
    };
    let r = await round();
    if (!(r.route && r.name)) {
      await new Promise(res => setTimeout(res, 700));
      const again = await round();
      r = { route: r.route || again.route, name: r.name || again.name };
    }
    const online = r.route && r.name;
    const detail = online ? 'reachable'
      : !r.route ? 'no route to the internet (confirmed by a second check)'
      : 'a route exists but no host name resolves — DNS, a proxy or a captive portal';
    last = { at: Date.now(), online, detail, route: r.route, name: r.name };
    inflight = null;
    return online;
  })();
  return inflight;
}

const ERR = /ENOTFOUND|EAI_AGAIN|ECONNREFUSED|ENETUNREACH|ENETDOWN|EHOSTUNREACH|ECONNRESET|EPIPE|ETIMEDOUT|ERR_INTERNET_DISCONNECTED|ERR_NAME_NOT_RESOLVED|ERR_NETWORK_CHANGED|ERR_ADDRESS_UNREACHABLE|ERR_CONNECTION_(REFUSED|RESET|CLOSED|TIMED_OUT)|socket hang up|network error|fetch failed|timed out|timeout/i;

/* Could this error be the network rather than the other end?
   Deliberately generous: being wrong costs one connectivity check (a few
   milliseconds), while being wrong the other way costs a twenty-minute run. */
const looksLikeNetwork = err => {
  const m = String((err && err.message) || err || '');
  const code = (err && err.code) || '';
  return ERR.test(m) || ERR.test(code);
};

/* Wait until the network is back.
   Returns the milliseconds waited (0 if it was never away). Throws only when
   the user presses Stop — a wait is never ended by a timer unless the caller
   sets `maxMs`, because "wait until the network resumes" is the instruction. */
async function waitForNetwork({ onLog = () => {}, where = '', signal = null, maxMs = 0 } = {}) {
  if (await check({ force: true })) return 0;
  const from = Date.now();
  if (!current) current = { from, where };
  onLog(`Network unavailable${where ? ` during ${where}` : ''} — ${last.detail}. Waiting for it to come back; nothing is lost, the work resumes where it stopped. (Stop still works.)`, 'warn');
  // Most outages are seconds, not minutes, so poll briskly at first — backing
  // off immediately meant an 8-second drop cost 16 seconds to notice. After a
  // minute of being down it is clearly not brief, and the interval relaxes.
  let announced = 0;
  for (;;) {
    cancel.throwIfCancelled('waiting for the network');
    if (signal && signal.aborted) throw Object.assign(new Error('Stopped by the user'), { cancelled: true });
    if (maxMs && Date.now() - from > maxMs) {
      const ms = Date.now() - from;
      onLog(`Network still unavailable after ${Math.round(ms / 1000)}s — giving up on this step.`, 'error');
      throw Object.assign(new Error(`The network has been unavailable for ${Math.round(ms / 1000)}s`), { offline: true, waitedMs: ms });
    }
    const down = Date.now() - from;
    await sleep(down < 60000 ? 2000 : Math.min(2000 + Math.round((down - 60000) / 10), 30000), signal);
    if (await check({ force: true })) {
      const ms = Date.now() - from;
      outages.push({ from: new Date(from).toISOString(), to: new Date().toISOString(), ms, where });
      if (outages.length > 50) outages.shift();
      current = null;
      onLog(`Network is back after ${fmt(ms)} — carrying on.`, 'phase');
      return ms;
    }
    const waited = Date.now() - from;
    if (waited - announced > 60000) { announced = waited; onLog(`Still waiting for the network (${fmt(waited)}) — ${last.detail}`, 'warn'); }
  }
}

function sleep(ms, signal) {
  return new Promise((resolve, reject) => {
    const t = setTimeout(resolve, ms);
    const sig = signal || cancel.signal();
    if (sig) {
      const onAbort = () => { clearTimeout(t); reject(Object.assign(new Error('Stopped by the user'), { cancelled: true })); };
      if (sig.aborted) return onAbort();
      sig.addEventListener('abort', onAbort, { once: true });
      setTimeout(() => { try { sig.removeEventListener('abort', onAbort); } catch { /* gone */ } }, ms + 50);
    }
  });
}
const fmt = ms => ms < 60000 ? `${Math.round(ms / 1000)}s` : `${Math.floor(ms / 60000)}m ${Math.round((ms % 60000) / 1000)}s`;

/* The shape every caller wants: run `fn`, and if it fails in a way that looks
   like the network, wait for the network and run it again. A failure that is
   NOT the network is re-thrown untouched — a 404 is still a 404. */
async function withNetwork(fn, { onLog = () => {}, where = '', tries = 0, maxMs = 0 } = {}) {
  let attempt = 0;
  for (;;) {
    try { return await fn(attempt); }
    catch (e) {
      if (e && (e.cancelled || e.permanent)) throw e;
      if (!looksLikeNetwork(e)) throw e;
      if (await check({ force: true })) throw e;         // the network is fine; this is the other end
      attempt++;
      if (tries && attempt > tries) throw e;
      await waitForNetwork({ onLog, where: where || 'this step', maxMs });
    }
  }
}

const status = () => ({
  online: last.online, detail: last.detail,
  simulated: !!simulatedUntil(), checkedAt: last.at ? new Date(last.at).toISOString() : null,
  waitingSince: current ? new Date(current.from).toISOString() : null,
  waitingFor: current ? current.where : null,
  outages: outages.slice(-10), outageCount: outages.length,
  offlineMs: outages.reduce((t, o) => t + o.ms, 0)
});

module.exports = { check, waitForNetwork, withNetwork, looksLikeNetwork, status, outages, fmt, simulate, simulatedUntil, simulatedFailure };
