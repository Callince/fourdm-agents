// Network resilience.
//
// A deep-research run is a long sequence of HTTP calls. Losing wifi in the
// middle of one used to kill the whole agent and throw away everything it had
// already paid for. That is the wrong response to a laptop that will be back
// online in twenty seconds.
//
// So a network failure is treated as a PAUSE, not an error: the run stops, says
// plainly that there is no network, waits up to three minutes for it to come
// back, and resumes exactly where it was. Only if it is still gone after that
// does the agent fail — and then with a message a person can act on rather than
// a raw errno.
const net = require('node:net');
const dns = require('node:dns').promises;
const cancel = require('./cancel');

// The errors that mean "there is no path to the internet", as distinct from
// "the service said no". A 500 from OpenRouter is not an outage; ENOTFOUND is.
const OFFLINE = /ENOTFOUND|EAI_AGAIN|ECONNREFUSED|ENETUNREACH|EHOSTUNREACH|ENETDOWN|ENOTCONN|EADDRNOTAVAIL|getaddrinfo|dns|network is unreachable|no such host/i;
const isOfflineError = err => {
  const s = typeof err === 'string' ? err : `${err && err.code || ''} ${err && err.message || ''}`;
  return OFFLINE.test(s);
};

const OFFLINE_MESSAGE = 'No Network Found. Connect to Wifi';

// ---- the probe ---------------------------------------------------------------
// Two independent checks, because they fail for different reasons and only one
// of them failing is not an outage:
//   • a raw TCP connect to a well-known resolver IP — no DNS involved, so it
//     answers "is there a route to the internet at all?"
//   • a DNS lookup — answers "can names be resolved?", which is what actually
//     breaks most API calls on a flaky connection.
// Online means either succeeds; a machine that can resolve names is online even
// if outbound 443 to that particular IP is filtered.
function tcpProbe(host, port = 443, timeoutMs = 3500) {
  return new Promise(resolve => {
    const sock = new net.Socket();
    let done = false;
    const finish = ok => { if (done) return; done = true; try { sock.destroy(); } catch { /* already closed */ } resolve(ok); };
    sock.setTimeout(timeoutMs);
    sock.once('connect', () => finish(true));
    sock.once('timeout', () => finish(false));
    sock.once('error', () => finish(false));
    try { sock.connect(port, host); } catch { finish(false); }
  });
}

async function dnsProbe(host = 'openrouter.ai', timeoutMs = 3500) {
  try {
    await Promise.race([
      dns.lookup(host),
      new Promise((_, rej) => setTimeout(() => rej(new Error('timeout')), timeoutMs))
    ]);
    return true;
  } catch { return false; }
}

// Is there a working internet connection right now?
async function online() {
  const [tcp, name] = await Promise.all([
    tcpProbe('1.1.1.1'),      // Cloudflare resolver — no DNS needed to reach it
    dnsProbe()
  ]);
  return tcp || name;
}

// ---- the pause ----------------------------------------------------------------
const WAIT_MS = 180000;     // three minutes, as specified
const POLL_MS = 5000;
const sleep = ms => new Promise(r => setTimeout(r, ms));

// Report the outage to whoever is watching this run, so the UI can say so rather
// than showing a silent stall. The cancel token is already ambient for the whole
// async call tree, so it carries the status too — no plumbing through every
// function signature.
function setState(state) {
  const t = cancel.current();
  if (t && typeof t.setNetwork === 'function') t.setNetwork(state);
}
const getState = () => { const t = cancel.current(); return t ? t.network : null; };

// Wait for the network to come back, up to WAIT_MS. Returns true if it did.
// Stopping the run cancels the wait immediately — a user who presses Stop should
// not have to sit through three minutes of polling.
async function waitForNetwork({ maxMs = WAIT_MS, label = '', onWait = () => {}, probe = online } = {}) {
  const started = Date.now();
  setState({ offline: true, message: OFFLINE_MESSAGE, since: started, waitedMs: 0, maxMs, label });
  onWait(0, maxMs);

  while (Date.now() - started < maxMs) {
    if (cancel.aborted()) { setState(null); return false; }
    await sleep(POLL_MS);
    if (cancel.aborted()) { setState(null); return false; }
    if (await probe()) {
      setState({ offline: false, message: 'Back online — resuming', restoredAfterMs: Date.now() - started });
      // Leave the "restored" state visible briefly so the UI can show recovery,
      // then clear it.
      setTimeout(() => { try { setState(null); } catch { /* run ended */ } }, 2000);
      return true;
    }
    const waited = Date.now() - started;
    setState({ offline: true, message: OFFLINE_MESSAGE, since: started, waitedMs: waited, maxMs, label });
    onWait(waited, maxMs);
  }
  setState({ offline: true, message: OFFLINE_MESSAGE, since: started, waitedMs: maxMs, maxMs, label, gaveUp: true });
  return false;
}

// Wrap any network call so an outage pauses instead of failing.
//
// `fn` must be retryable — it is simply called again once the network returns.
// Every HTTP helper in this app is, because they either resolve with null or
// throw, and none of them commit state before they succeed.
async function withNetworkRetry(fn, { label = '', maxMs = WAIT_MS, attempts = 3, probe = online } = {}) {
  let lastErr = null;
  let tries = 0;
  let outages = 0;
  const MAX_OUTAGES = 3;   // three separate drops on one call is a dead link

  for (;;) {
    if (cancel.aborted()) throw (lastErr || new Error('Stopped by user'));
    try {
      return await fn();
    } catch (err) {
      lastErr = err;
      if (!isOfflineError(err) || cancel.aborted()) throw err;

      // An outage is a pause, not a failed attempt — it must not eat the retry
      // budget, or a call that drops once at the start has nothing left when the
      // connection returns. Only genuine post-recovery failures count.
      const back = await waitForNetwork({ maxMs, label, probe });
      if (!back) {
        const e = new Error(OFFLINE_MESSAGE);
        e.offline = true;
        throw e;
      }
      if (++outages > MAX_OUTAGES) {
        const e = new Error(`${OFFLINE_MESSAGE} — the connection dropped ${outages} times during this step`);
        e.offline = true;
        throw e;
      }
      // Network is back. Give the call a fresh attempt.
      if (++tries >= attempts) {
        // Still failing with a network error after recovering this many times:
        // treat it as a dead link rather than looping forever.
        const e = new Error(OFFLINE_MESSAGE);
        e.offline = true;
        throw e;
      }
    }
  }
}

module.exports = {
  isOfflineError, OFFLINE_MESSAGE, online, tcpProbe, dnsProbe,
  waitForNetwork, withNetworkRetry, setState, getState, WAIT_MS
};
