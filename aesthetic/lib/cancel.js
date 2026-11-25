// Cancellation for a running job.
//
// A deep-research run is a long chain — connector gather, Apify crawls, a
// deliberation pass, a 20-minute generation, continuations, an adversarial
// critique — spread across five modules. Threading an abort signal through every
// one of those call signatures would touch a lot of working code for one
// feature, so the signal travels out-of-band in AsyncLocalStorage instead:
// server.js runs the job inside a context, and any module beneath it can ask
// whether the user has pressed Stop without being handed anything.
//
// Cancellation is COOPERATIVE at stage boundaries and IMMEDIATE for network
// calls. Stopping between stages means a half-written deliverable is never
// saved; destroying the in-flight HTTPS request means Stop actually stops the
// spend, rather than politely waiting twenty minutes for the generation the user
// just asked to abandon.
const { AsyncLocalStorage } = require('node:async_hooks');

const als = new AsyncLocalStorage();

class Cancelled extends Error {
  constructor(msg = 'Stopped by the user') { super(msg); this.name = 'Cancelled'; this.cancelled = true; }
}

// Run `fn` with a cancellation context bound to it and everything it awaits.
const runWith = (ctx, fn) => als.run(ctx, fn);

const store    = () => als.getStore() || null;
const signal   = () => (store() || {}).signal || null;
const isCancelled = () => !!(signal() && signal().aborted);

// Call at a stage boundary. Throws so the run unwinds instead of quietly
// producing a partial result that looks like a finished one.
function throwIfCancelled(where = '') {
  if (isCancelled()) throw new Cancelled(where ? `Stopped by the user during ${where}` : 'Stopped by the user');
}

module.exports = { runWith, signal, isCancelled, throwIfCancelled, Cancelled };
