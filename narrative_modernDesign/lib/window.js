// The time window a story or a tracked narrative covers. Every stage reads it from here:
// retrieval, GDELT, the crawl, every social collector, analytics, the universe model, insights
// and the reports. Dates are whole days in India time (IST, UTC+5:30): the window runs from
// 00:00 IST on the start date to 23:59:59 IST on the end date. A window that ends today is live.
import { now } from './db.js';

export const DAY = 86400e3;
const IST = 5.5 * 3600e3;
const dayStart = (ymd) => Date.parse(ymd + 'T00:00:00Z') - IST;
export const ymd = (t) => new Date(t + IST).toISOString().slice(0, 10);

// From the user's dates ("YYYY-MM-DD"); throws a readable error for anything unusable.
export function parseWindow(from, to, { future = false } = {}) {
  if (!from && !to) return null;
  const re = /^\d{4}-\d{2}-\d{2}$/;
  if ((from && !re.test(from)) || (to && !re.test(to))) throw new Error('Dates must be in YYYY-MM-DD form.');
  const today = ymd(now());
  const end = to || today; const start = from || ymd(dayStart(end) - 6 * DAY);
  if (start > end) throw new Error('The start date is after the end date.');
  if (start > today && !future) throw new Error('The start date is in the future.');
  const f = dayStart(start), t = dayStart(end) + DAY - 1;
  if ((t - f) / DAY > 366) throw new Error('The window can be at most a year.');
  return { from: f, to: t, fromDate: start, toDate: end };
}

// The window a plan covers: the user's dates when given, else the last N days ending now.
export function windowOf(plan = {}) {
  const t0 = now();
  if (plan.from && plan.to) return { from: plan.from, to: plan.to, end: Math.min(plan.to, t0), days: Math.max(1, (plan.to - plan.from + 1) / DAY), live: plan.to >= t0 - 3600e3, fromDate: plan.fromDate || ymd(plan.from), toDate: plan.toDate || ymd(plan.to), set: true };
  const days = plan.windowDays || 7;
  return { from: t0 - days * DAY, to: t0, end: t0, days, live: true, fromDate: ymd(t0 - days * DAY), toDate: ymd(t0), set: false };
}
export const inWindow = (t, w) => t != null && t >= w.from && t <= w.to;
const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
export const fmtDay = (d) => { const [y, m, dd] = d.split('-').map(Number); return `${dd} ${MON[m - 1]} ${y}`; };
export const fmtWindow = (w) => `${fmtDay(w.fromDate)} to ${fmtDay(w.toDate)}`;
