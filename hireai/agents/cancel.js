// Cooperative cancellation for a running agent.
//
// A deep-research run can take many minutes across several HTTP calls (model,
// crawlers, data sources). When the user presses Stop we need to kill whatever
// is in flight and unwind — without threading a signal parameter through every
// agent module.
//
// AsyncLocalStorage carries the token implicitly for the whole async call tree,
// so the agent modules keep their existing signatures and any HTTP layer can
// simply register its request with `track()`.
const { AsyncLocalStorage } = require('node:async_hooks');

const store = new AsyncLocalStorage();

class CancelToken {
  constructor() {
    this.aborted = false;
    this.reason = '';
    this.requests = new Set();
    // Network status for this run. The token is already ambient for the whole
    // async call tree, so it is the natural place to hang a status the UI needs
    // to see from deep inside an HTTP helper.
    this.network = null;
  }
  setNetwork(state) { this.network = state; }
  // Register an in-flight request so Stop can destroy it immediately.
  track(req) {
    if (!req) return req;
    if (this.aborted) { try { req.destroy(); } catch { /* already gone */ } return req; }
    this.requests.add(req);
    const done = () => this.requests.delete(req);
    req.once('close', done); req.once('error', done);
    return req;
  }
  abort(reason = 'Stopped by user') {
    if (this.aborted) return;
    this.aborted = true;
    this.reason = reason;
    for (const r of this.requests) { try { r.destroy(); } catch { /* already gone */ } }
    this.requests.clear();
  }
}

// Run `fn` with `token` as the ambient cancellation token.
const withCancel = (token, fn) => store.run(token, fn);
// The token for the current async context, if any.
const current = () => store.getStore() || null;
// Register a request with the ambient token (no-op outside a run).
const track = (req) => { const t = current(); return t ? t.track(req) : req; };
// True when the current run has been stopped.
const aborted = () => !!(current() && current().aborted);
// Throw if the run has been stopped — call between steps to unwind promptly.
function throwIfAborted() {
  const t = current();
  if (t && t.aborted) {
    const e = new Error(t.reason || 'Stopped by user');
    e.stopped = true;
    throw e;
  }
}

module.exports = { CancelToken, withCancel, current, track, aborted, throwIfAborted };
