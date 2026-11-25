// Pure time maths for schedules: no I/O, so it is unit-tested on its own.
// All times are LOCAL wall-clock (the Mac's timezone). A band whose end is at or
// before its start crosses midnight and belongs to the day it STARTS on.

const DAY = 86400000;

function hm(s) {
  const m = /^(\d{1,2}):(\d{2})$/.exec(String(s || '').trim());
  if (!m) return null;
  const h = +m[1], mi = +m[2];
  if (h > 24 || mi > 59 || (h === 24 && mi)) return null;
  return h * 60 + mi;
}
const pad = n => String(n).padStart(2, '0');
const fmtHM = mins => `${pad(Math.floor(mins / 60) % 24)}:${pad(mins % 60)}`;

// 'YYYY-MM-DD' -> local midnight (ms)
function dayStart(ymd) {
  const [y, m, d] = String(ymd).split('-').map(Number);
  return new Date(y, m - 1, d).getTime();
}
function ymd(t) {
  const d = new Date(t);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}
// Add whole calendar days at local midnight (DST-safe: rebuild from components)
function addDays(ymdStr, n) {
  const [y, m, d] = ymdStr.split('-').map(Number);
  return ymd(new Date(y, m - 1, d + n).getTime());
}
function daysBetween(a, b) { // inclusive count of calendar days a..b
  let n = 0;
  for (let d = a; d <= b && n < 4000; d = addDays(d, 1)) n++;
  return n;
}

// Band length in minutes (crossing midnight wraps; 00:00-00:00 = all day)
function bandMinutes(b) {
  const s = hm(b.start), e = hm(b.end);
  if (s == null || e == null) return 0;
  return e > s ? e - s : 1440 - s + e;
}

// Validate and normalise user input. Returns { bands, errors, notes }.
// Overlapping bands are merged so one moment never belongs to two bands.
function normaliseBands(input) {
  const errors = [], notes = [];
  const raw = (Array.isArray(input) ? input : []).filter(b => b && (b.start || b.end));
  const spans = [];
  raw.forEach((b, i) => {
    const s = hm(b.start), e = hm(b.end);
    if (s == null || e == null) { errors.push(`Time band ${i + 1}: enter both a start and an end time.`); return; }
    const len = e > s ? e - s : 1440 - s + e; // equal times = a full 24 hours
    spans.push({ s, len });
  });
  if (!raw.length) errors.push('Add at least one time band.');
  // merge on a 2-day line so midnight-crossing bands merge correctly
  spans.sort((a, b) => a.s - b.s);
  const merged = [];
  for (const sp of spans) {
    const last = merged[merged.length - 1];
    if (last && sp.s <= last.s + last.len) {
      const end = Math.max(last.s + last.len, sp.s + sp.len);
      last.len = Math.min(1440, end - last.s);
      notes.push('Overlapping time bands were merged.');
    } else merged.push({ ...sp });
  }
  // a band that wraps past midnight may overlap the first band of the day
  if (merged.length > 1) {
    const last = merged[merged.length - 1], first = merged[0];
    if (last.s + last.len > 1440 + first.s) {
      last.len = Math.min(1440, Math.max(last.s + last.len, 1440 + first.s + first.len) - last.s);
      merged.shift();
      notes.push('Overlapping time bands were merged.');
    }
  }
  const bands = merged.map(m => ({ start: fmtHM(m.s), end: fmtHM((m.s + m.len) % 1440) }));
  return { bands, errors, notes: [...new Set(notes)] };
}

// Concrete [start,end) of band b on calendar day d (local)
function bandSpan(day, b) {
  const s = hm(b.start);
  const base = dayStart(day);
  const startMs = new Date(new Date(base).setHours(0, s, 0, 0)).getTime();
  const len = bandMinutes(b) || 1440;
  const endMs = startMs + len * 60000;
  return { startMs, endMs };
}

// Which window (if any) is active at time t? `lead` ms lets a session start a
// little early so the first grab lands exactly on the band's opening second.
function windowAt(sch, t, lead = 0) {
  const today = ymd(t);
  for (const day of [today, addDays(today, -1), addDays(today, 1)]) {
    if (day < sch.start_date || day > sch.end_date) continue;
    for (let i = 0; i < sch.bands.length; i++) {
      const { startMs, endMs } = bandSpan(day, sch.bands[i]);
      if (t >= startMs - lead && t < endMs) return { day, band: i, startMs, endMs };
    }
  }
  return null;
}

// Next window that starts after t (for countdowns). Scans at most the schedule.
function nextWindow(sch, t) {
  let best = null;
  let day = ymd(t) < sch.start_date ? sch.start_date : addDays(ymd(t), -1);
  for (let n = 0; n < 370 && day <= sch.end_date; n++, day = addDays(day, 1)) {
    for (let i = 0; i < sch.bands.length; i++) {
      const sp = bandSpan(day, sch.bands[i]);
      if (sp.startMs > t && (!best || sp.startMs < best.startMs)) best = { day, band: i, ...sp };
    }
    if (best) return best;
  }
  return best;
}

// Has the schedule's final window closed?
function isFinished(sch, t) {
  return !windowAt(sch, t) && !nextWindow(sch, t);
}

// Every (day, band) cell of the schedule, for the calendar grid.
function cells(sch) {
  const out = [];
  for (let d = sch.start_date, n = 0; d <= sch.end_date && n < 400; d = addDays(d, 1), n++) {
    sch.bands.forEach((b, i) => out.push({ day: d, band: i, ...bandSpan(d, b) }));
  }
  return out;
}

// Grabs a window produces: ticks at start, start+f, ... strictly before end.
function grabsPerBand(b, freqSec) {
  const mins = bandMinutes(b) || 1440;
  return Math.max(1, Math.ceil((mins * 60) / freqSec));
}

function plan(sch) {
  const days = daysBetween(sch.start_date, sch.end_date);
  const minsPerDay = sch.bands.reduce((a, b) => a + (bandMinutes(b) || 1440), 0);
  const perDay = sch.bands.reduce((a, b) => a + grabsPerBand(b, sch.freq_sec), 0);
  return { days, hoursPerDay: +(minsPerDay / 60).toFixed(2), grabsPerDay: perDay, totalGrabs: perDay * days, totalHours: +((minsPerDay * days) / 60).toFixed(1) };
}

// "Aaj Tak" + 2026-10-12 + 2026-10-18 -> AajTak_2026-10-12_2026-10-18
function folderName(channel, start, end) {
  const slug = String(channel || 'channel').normalize('NFKD').replace(/[^\w\s-]/g, '').trim()
    .split(/[\s_-]+/).filter(Boolean).map(w => w[0].toUpperCase() + w.slice(1)).join('') || 'Channel';
  return `${slug.slice(0, 60)}_${start}_${end}`;
}

module.exports = { DAY, hm, fmtHM, ymd, addDays, dayStart, daysBetween, bandMinutes, normaliseBands, bandSpan, windowAt, nextWindow, isFinished, cells, grabsPerBand, plan, folderName };
