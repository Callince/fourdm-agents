// Indian English formatting (spec 8.7): lakh and crore, Rs, 2.30 pm, 7 November 2026.
const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const TZ = 'Asia/Kolkata';

function parts(t) {
  const f = new Intl.DateTimeFormat('en-GB', { timeZone: TZ, year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: '2-digit', hour12: false });
  const o = Object.fromEntries(f.formatToParts(new Date(t)).map((p) => [p.type, p.value]));
  return { y: +o.year, m: +o.month - 1, d: +o.day, h: +o.hour % 24, min: o.minute };
}
export function time(t) { const p = parts(t); const h12 = p.h % 12 || 12; return `${h12}.${p.min} ${p.h < 12 ? 'am' : 'pm'}`; }
export function date(t) { const p = parts(t); return `${p.d} ${MONTHS[p.m]} ${p.y}`; }
export function dateTime(t) { return `${date(t)}, ${time(t)}`; }
export function when(t, ref = Date.now()) {
  const p = parts(t), r = parts(ref);
  if (p.y === r.y && p.m === r.m && p.d === r.d) return time(t);
  return `${p.d} ${MONTHS[p.m].slice(0, 3)}, ${time(t)}`;
}
export function indian(n) {
  if (n == null || !Number.isFinite(n)) return '–';
  if (Math.abs(n) >= 1e7) return (n / 1e7).toFixed(n >= 1e8 ? 0 : 1).replace(/\.0$/, '') + ' crore';
  if (Math.abs(n) >= 1e5) return (n / 1e5).toFixed(1).replace(/\.0$/, '') + ' lakh';
  const s = Math.round(n).toString(); if (s.length <= 3) return s;
  return s.slice(0, -3).replace(/\B(?=(\d{2})+(?!\d))/g, ',') + ',' + s.slice(-3);
}
export const pct = (x, d = 0) => (100 * x).toFixed(d) + '%';
