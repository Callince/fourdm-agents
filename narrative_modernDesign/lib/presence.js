// The app works only while someone has it open. Every open tab sends a heartbeat (public/app.js); while
// any tab has been heard from recently the app is "live" and its recurring jobs (crawl, connected-account
// sync, desk sweeps, tracked rebuilds, social top-ups, feed refreshes) run on their plan. When the last tab
// closes, nothing new starts and loops stop between items; the server itself only answers requests.
// Opening the app again runs every job that fell due while it was closed, at once.
//
// Health checks (the fourdm watchdog, the dashboard) do not count: only the page's own heartbeat does.
import { now } from './db.js';

// Browsers slow a hidden tab's timers to about once a minute, so a tab counts as open for 150 seconds
// after its last beat; a closing tab says so (sendBeacon) and stops counting at once.
const WINDOW = 150e3;
const tabs = new Map(); // tab id → last heard
const onOpen = new Set();
let openedAt = 0; // when the app last went from closed to open

export const isLive = () => { for (const [id, t] of tabs) { if (now() - t < WINDOW) return true; tabs.delete(id); } return false; };
export function heartbeat(tab, { closing = false } = {}) {
  const id = String(tab || 'tab').slice(0, 40);
  if (closing) { tabs.delete(id); return; }
  const before = isLive(); tabs.set(id, now());
  if (!before) { openedAt = now(); for (const fn of onOpen) setTimeout(fn, 0); }
}
export const whenOpened = (fn) => onOpen.add(fn);

// A recurring job: due every `every` ms, run only while live; checked twice a minute, and at once when the
// app is opened (after `delay` ms) so nothing waits a full interval after a closed stretch.
const jobs = new Map();
// DigiMarks_modernDesign is a copy that shares the original's keys and quotas. Jobs that spend money
// or shared quota are paused here by default (the original app runs them); MODERN_PAUSED overrides.
const PAUSED = new Set((process.env.MODERN_PAUSED ?? 'Narrative desk sweeps,Tracked brands,Social top-up,YouTube feed refresh,Tracked story rebuilds,Connected accounts').split(',').map((x) => x.trim()).filter(Boolean));
export function schedule(name, fn, every, { delay = 0 } = {}) {
  const j = { name, every, last: 0, busy: false, runs: 0, error: null, paused: PAUSED.has(name) };
  jobs.set(name, j);
  if (j.paused) return async () => {};
  const tick = async () => {
    // Staggered after opening, so the jobs that fell due do not all start in the same second.
    if (j.busy || !isLive() || now() - j.last < every || now() - openedAt < delay) return;
    j.busy = true; j.last = now();
    try { await fn(); j.error = null; } catch (e) { j.error = e.message; } finally { j.busy = false; j.runs++; }
  };
  setInterval(tick, Math.min(every, 30e3)).unref();
  whenOpened(() => setTimeout(tick, delay));
  return tick;
}
export function presenceView() {
  return { live: isLive(), tabs: [...tabs.values()].filter((t) => now() - t < WINDOW).length,
    jobs: [...jobs.values()].map((j) => ({ name: j.name, everyMin: Math.round(j.every / 60e3), lastRun: j.last || null, running: j.busy, error: j.error, paused: j.paused, runs: j.runs })) };
}
// For tests: forget every tab.
export const _resetPresence = () => { tabs.clear(); openedAt = 0; };
