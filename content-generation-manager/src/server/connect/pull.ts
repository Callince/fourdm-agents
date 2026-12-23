import "server-only";
import { brandDomain, latestCampaign } from "../campaigns";
import { tx } from "../db";
import { isOnline, isUnreachable, waitOnline } from "../awake";
import { breathe, mark } from "../lag";
import { bigQueryPaths } from "./bigquery";
import { CATALOG, catalogItem, type CatalogItem } from "./catalog";
import { googleTokens, resolveAccess, type Access } from "./creds";
import { ConnectError } from "./google";
import { foldGa4Paced, landingIndex, normalizeGa4Events, normalizeGa4Pages, type Ga4PathRow } from "./normalize";
import { internalPath, reconstructPaths } from "./paths";
import { ga4ByDay, gscByDay, gscPagesByDay } from "./slices";
import { rawGa4, rawGsc, type GscSurface } from "./sources";
import { decideGa4HostFilter, pullGa4Hosts, pullGscAppearance, pullGscProperty, storedGa4HostFilter, type Ga4HostFilter } from "./property";
import {
  analyzeTables, isDemoTenant, listConnections, mergeConfig, replaceGa4, replaceGa4Events, replaceGa4Pages, replaceGa4Paths, replaceGsc, replaceGscPageTotals, upsertSystemConnection,
  type Connection, type Gap, type LastPull,
} from "./store";
import { normAccount } from "./windsor";

/**
 * The pullers: for each READY first-party connection, fetch the brand's selected accounts over the
 * route it uses, normalise, and replace the pulled window in gsc_rows / gsc_page_totals / ga4_rows /
 * ga4_pages / ga4_events, then rebuild ga4_paths.
 *
 * Rules that hold for every route:
 *  - only ready connections are pulled, only their selected accounts are requested, and rows for any
 *    other account are dropped again before storage;
 *  - a period is fetched in chunks, newest first; each chunk replaces exactly its own date window in
 *    one transaction, and a chunk that fails leaves the rows already stored for it untouched. A chunk
 *    that times out is split in two and tried again;
 *  - nothing is invented: a failed chunk is reported as failed, a simplified long tail is reported as
 *    simplified, an unavailable surface or field is reported as missing;
 *  - a chunk that fails for a passing reason (the source was unreachable, busy, or cut its answer short) is tried
 *    again — twice straight away, once more at the end of its group — and if it still fails it is kept as owed
 *    (`gaps`) and fetched again with every later pull until it succeeds;
 *  - a full-history pull records each chunk as it is stored (`resume`), so a restart carries on where it stopped;
 *  - chunk edges are fixed calendar blocks, not counted back from today, so the same chunk has the same dates on
 *    any day — that is what lets a stored or an owed chunk be recognised later.
 *
 * GRAIN — every row is a DAY, in every table, so monthly, 30-day and 60-day sums are exact.
 *   the last 120 days  → full detail (Search Console web with country and device; GA4 with city)
 *   older than that    → the same days without country / device (Search Console) or city (GA4), and
 *                        with a tighter row cap — enough for trends, seasonality and year-on-year
 * Rows stay once pulled, so history beyond Search Console's 16 months builds up over time.
 *
 * GA4 hours: the last 7 days are stored at HOURLY grain (hour 0–23) — `pullFirstParty` refreshes the
 * newest 3 of them, including today. A date has exactly one grain, so sum() over ga4_rows is right
 * whichever grain a date holds.
 */

export type PullResult = { ok: boolean; rows: { ga4: number; gsc: number; pages: number; paths: number; events: number }; messages: string[] };
export type PullLog = (line: string) => void;
type Win = { from: string; to: string };

const DAY = 864e5;
const iso = (t: number) => new Date(t).toISOString().slice(0, 10);
const ms = (d: string) => new Date(`${d}T00:00:00Z`).getTime();
const today = () => Date.UTC(new Date().getUTCFullYear(), new Date().getUTCMonth(), new Date().getUTCDate());

/** Search Console keeps 16 months; that is also how far back GA4 is read. */
export const FULL_DAYS = 486;
export const DAILY_DAYS = 120;
const HOURLY_DAYS = 7;
const PATH_DAYS = 90;

/**
 * [from, to] windows of at most `size` days covering start..end, newest first. The edges are fixed blocks of `size`
 * days counted from 1970-01-01, cut to start..end — so only the first and last window depend on the day it is run.
 */
export function windows(start: string, end: string, size: number): Win[] {
  const out: Win[] = [];
  const block = size * DAY;
  for (let hi = ms(end); hi >= ms(start); ) {
    const lo = Math.max(ms(start), Math.floor(hi / block) * block);
    out.push({ from: iso(lo), to: iso(hi) });
    hi = lo - DAY;
  }
  return out;
}

/** Split the last `days` days (ending at `end`) into the detailed window and the older history. */
export function tiers(days: number, end: number): { daily: Win; weekly: Win | null } {
  const start = end - (days - 1) * DAY;
  const boundary = end - (DAILY_DAYS - 1) * DAY;
  if (start >= boundary) return { daily: { from: iso(start), to: iso(end) }, weekly: null };
  return { daily: { from: iso(boundary), to: iso(end) }, weekly: { from: iso(start), to: iso(boundary - DAY) } };
}

const CAP = {
  gscDaily: 20_000, // rows per 7-day chunk of web search that keep country + device; every query × page × day beyond it is still kept
  gscWeekly: 60_000, // per 28-day chunk of older history (no country / device)
  gscSurface: 20_000, // per chunk of image / video / news / Discover
  ga4Daily: 15_000, // per 7-day chunk
  ga4Weekly: 10_000, // per 28-day chunk of older history (no city)
  ga4Hourly: 8_000, // per day
  pages: 8_000,
  events: 6_000,
};
const GA4_CITY_LIMIT = 6_000; // rows/day above which `city` is left out of the daily request

type Outcome = { ok: boolean; rows: number; extra?: Partial<PullResult["rows"]>; from: string; to: string; notes: string[]; failures: string[] };
const fmt = (n: number) => n.toLocaleString("en-IN");
const why = (e: unknown) => (e instanceof ConnectError ? e.message : `unexpected error (${(e as Error).message?.slice(0, 120)})`);
const isTimeout = (e: unknown) => e instanceof ConnectError && (e.status === 504 || /did not answer|did not finish|in time/i.test(e.message));
/** A credential or permission failure will not fix itself on the next chunk. */
const isAuth = (e: unknown) => e instanceof ConnectError && (e.status === 401 || e.status === 403 || /rejected|isn't attached|no longer has/i.test(e.message));
/** Worth another try: the source could not be reached, was busy, or cut its answer short. (A timeout is split instead.) */
const isTransient = (e: unknown) =>
  e instanceof ConnectError && !isAuth(e) && !isTimeout(e) && (!e.status || e.status === 429 || e.status >= 500) && !/permission|not recognise|is selected|has no \w+ route|not available through|only available/i.test(e.message);
// Seconds to wait before the 2nd and 3rd attempt, and before the last pass over what still failed. Zero under test.
const QUIET = process.env.CGM_PROVIDERS === "off";
const RETRY_WAITS = QUIET ? [0, 0] : [4, 20];
const LAST_PASS_WAIT = QUIET ? 0 : 30;
const sleep = (s: number) => new Promise<void>((r) => setTimeout(r, s * 1000));

async function withRetry<T>(fn: () => Promise<T>, note: (waitS: number, e: unknown) => void): Promise<T> {
  for (let i = 0; ; i++) {
    try {
      return await fn();
    } catch (e) {
      if (i >= RETRY_WAITS.length || !isTransient(e)) throw e;
      note(RETRY_WAITS[i], e);
      await sleep(RETRY_WAITS[i]);
      // If the failure was the network itself (the computer slept), wait until it is back before the next try.
      if (isUnreachable(e) && !(await isOnline())) await waitOnline();
    }
  }
}

/** Run `fn` on a window; if the source times out, halve the window and try each half. */
async function withSplit(c: Win, fn: (c: Win) => Promise<number>, depth = 0): Promise<number> {
  try {
    return await fn(c);
  } catch (e) {
    if (!isTimeout(e) || c.from === c.to || depth >= 3) throw e;
    const cut = ms(c.from) + Math.floor((ms(c.to) - ms(c.from)) / DAY / 2) * DAY;
    return (await withSplit({ from: iso(cut + DAY), to: c.to }, fn, depth + 1)) + (await withSplit({ from: c.from, to: iso(cut) }, fn, depth + 1));
  }
}

// ───────────── what is already stored, and what is owed ─────────────

const RESUME_HOURS = 72;
/** Per connection: the chunks of this pull already stored (`done`, chunk → rows) and the chunks owed from earlier pulls (`gaps`). */
type Ledger = { done: Map<string, number>; gaps: Map<string, Gap>; resumed: number; owed: number; save: () => Promise<void> };
const keyOf = (kind: string, c: Win) => `${kind}|${c.from}|${c.to}`;

export function openLedger(tenantId: string, conn: Connection, days: number): Ledger {
  const r = conn.config?.resume;
  const full = days >= FULL_DAYS;
  const fresh = !!r && full && r.days === days && Date.now() - +new Date(r.at) < RESUME_HOURS * 3600e3;
  // The newest days change for a few days after they are first published: a chunk that ends inside that stretch is fetched again.
  const settled = fresh ? iso(ms(r!.at.slice(0, 10)) - 4 * DAY) : "";
  const done = new Map<string, number>(fresh ? Object.entries(r!.done ?? {}).filter(([k]) => k.split("|")[2] <= settled) : []);
  const oldest = iso(today() - FULL_DAYS * DAY);
  const gaps = new Map<string, Gap>((conn.config?.gaps ?? []).filter((g) => g && g.to >= oldest).map((g) => [keyOf(g.kind, g), g]));
  const at = fresh ? r!.at : new Date().toISOString();
  const save = () => mergeConfig(tenantId, conn.key, { resume: full ? { at, days, done: Object.fromEntries(done) } : null, gaps: [...gaps.values()].slice(0, 80) }).catch(() => {});
  return { done, gaps, resumed: done.size, owed: gaps.size, save };
}

/**
 * Run `fn` over the windows of one kind of chunk. With a ledger: a chunk already stored by this pull is not fetched
 * again, chunks of this kind owed from earlier pulls are added to the list, and every outcome is written down.
 */
async function eachChunk(kind: string | null, base: Win[], label: string, log: PullLog, fn: (c: Win) => Promise<number>, parallel = 1, led?: Ledger): Promise<{ rows: number; failures: string[] }> {
  let rows = 0, next = 0, done = 0, skipped = 0, stop = false;
  const failures: string[] = [];
  const again: Win[] = [];
  let list = base;
  if (led && kind) {
    const owed = [...led.gaps.values()].filter((g) => g.kind === kind);
    const extra: Win[] = [];
    for (const g of owed) {
      // An owed chunk that lies inside one of today's windows is covered by it.
      if (base.some((b) => b.from <= g.from && b.to >= g.to)) led.gaps.delete(keyOf(kind, g));
      else extra.push({ from: g.from, to: g.to });
    }
    if (extra.length) log(`${label}: ${extra.length} part(s) that failed on an earlier pull are being fetched again`);
    list = [...base, ...extra];
  }
  const one = async (c: Win, last: boolean) => {
    const k = kind ? keyOf(kind, c) : "";
    if (led && kind && led.done.has(k)) {
      rows += led.done.get(k)!;
      skipped++;
      done++;
      return;
    }
    try {
      const n = await withRetry(() => withSplit(c, fn), (wait, e) => log(`${label}: ${c.from} → ${c.to} — ${why(e)}; trying again${wait ? ` in ${wait}s` : ""}`));
      rows += n;
      log(`${label}: ${c.from} → ${c.to} · ${fmt(n)} rows (${++done}/${list.length})`);
      if (led && kind) {
        led.done.set(k, n);
        led.gaps.delete(k);
        await led.save();
      }
    } catch (e) {
      if (isAuth(e)) stop = true;
      if (!last && !stop && isTransient(e)) {
        again.push(c);
        log(`${label}: ${c.from} → ${c.to} — ${why(e)}; it will be tried once more after the other parts`);
        return;
      }
      done++;
      failures.push(`${c.from} → ${c.to}: ${why(e)}`);
      log(`${label}: ${c.from} → ${c.to} FAILED — ${why(e)}${led && kind && !stop ? " (kept as owed: it is fetched again automatically)" : ""}`);
      if (led && kind && !stop) {
        led.gaps.set(k, { kind, from: c.from, to: c.to, why: why(e).slice(0, 200), tries: (led.gaps.get(k)?.tries ?? 0) + 1 });
        await led.save();
      }
    }
  };
  // `parallel` periods are in flight at once; each still replaces only its own date window, in its own transactions.
  const worker = async () => {
    while (!stop && next < list.length) await one(list[next++], false);
  };
  await Promise.all(Array.from({ length: Math.max(1, Math.min(parallel, list.length)) }, worker));
  if (again.length && !stop) {
    await sleep(LAST_PASS_WAIT);
    if (!(await isOnline())) await waitOnline();
    for (const c of again) if (!stop) await one(c, true);
  }
  if (skipped) log(`${label}: ${skipped} of ${list.length} part(s) were already stored before the restart — not fetched again`);
  failures.sort().reverse();
  return { rows, failures };
}

// ───────────── Search Console ─────────────

async function pullGsc(tenantId: string, conn: Connection, item: CatalogItem, access: Access, days: number, surfaces: boolean, log: PullLog, led?: Ledger): Promise<Outcome> {
  const sel = conn.accounts.map((a) => a.id);
  const notes = new Set<string>();
  const end = today() - DAY;
  const t = tiers(days, end);
  const all = { from: t.weekly?.from ?? t.daily.from, to: t.daily.to };
  const failures: string[] = [];
  let rows = 0;
  const simplified = (stages: string[], what: string) => {
    if (stages.length) notes.add(`To keep the table loadable, ${what}: ${stages.join("; then ")}. Daily clicks and impressions are unchanged`);
  };

  // Web search, with the page totals that give the anonymised-click share.
  const web = async (c: Win, weekly: boolean) => {
    const [q, p] = await Promise.all([rawGsc(access, conn.accounts, c.from, c.to, weekly ? "queries" : "full", "web"), rawGsc(access, conn.accounts, c.from, c.to, "pages", "web")]);
    [...q.notes, ...p.notes].forEach((x) => notes.add(x));
    // The last 120 days keep every query and page in full; only country / device are dropped on low-volume rows.
    const f = await gscByDay(q.rows, sel, "web", Math.ceil((weekly ? CAP.gscWeekly : CAP.gscDaily) / (weekly ? 28 : 7)), { keepQueryPage: !weekly });
    if (f.dropped) notes.add("Rows for properties this brand did not select were discarded");
    simplified(f.stages, weekly ? "the older history was simplified" : "country and device were kept for the highest-volume rows only (every query and page is stored in full)");
    await replaceGsc(tenantId, conn.route, c.from, c.to, ["web"], f.rows);
    const pages = await gscPagesByDay(p.rows, sel, "web");
    await replaceGscPageTotals(tenantId, conn.route, c.from, c.to, ["web"], pages);
    // Truth layer: the same window WITHOUT the page dimension — site totals always, query totals for the daily window
    // (what the keyword agents read). It never fails this pull; what it could not read is a note.
    const prop = await pullGscProperty(tenantId, conn.route, access, conn.accounts, c, !weekly);
    prop.notes.forEach((x) => notes.add(x));
    return f.rows.length;
  };
  const d = await eachChunk("gsc:web:daily", windows(t.daily.from, t.daily.to, 7), `${item.label} (daily)`, log, (c) => web(c, false), 2, led);
  rows += d.rows;
  failures.push(...d.failures);
  if (!d.failures.some((f) => /rejected|no access|isn't attached/i.test(f))) {
    const w = await eachChunk("gsc:web:older", t.weekly ? windows(t.weekly.from, t.weekly.to, 28) : [], `${item.label} (older history)`, log, (c) => web(c, true), 3, led);
    rows += w.rows;
    failures.push(...w.failures);
  }

  // Truth layer: how the site appeared over the latest 28 days (web results against product listings).
  if (!failures.length) {
    const ap = await pullGscAppearance(tenantId, conn.route, access, conn.accounts, { from: t.daily.from > iso(end - 27 * DAY) ? t.daily.from : iso(end - 27 * DAY), to: iso(end) });
    ap.notes.forEach((x) => notes.add(x));
  }

  // The other surfaces. A surface that cannot be read is a stated gap, not a failed pull.
  if (!failures.length && surfaces) {
    for (const surface of ["image", "video", "news", "discover"] as GscSurface[]) {
      const lists: [Win[], boolean, number][] = [[windows(t.daily.from, t.daily.to, 60), false, 60], [t.weekly ? windows(t.weekly.from, t.weekly.to, 84) : [], true, 84]];
      let got = 0;
      const gaps: string[] = [];
      for (const [list, weekly, size] of lists) {
        const r = await eachChunk(`gsc:${surface}:${weekly ? "older" : "daily"}`, list, `${item.label} (${surface}${weekly ? ", older history" : ""})`, log, async (c) => {
          const raw = await rawGsc(access, conn.accounts, c.from, c.to, surface === "discover" ? "pages" : "queries", surface);
          raw.notes.forEach((x) => notes.add(x));
          const f = await gscByDay(raw.rows, sel, surface, Math.ceil(CAP.gscSurface / size));
          simplified(f.stages, `${surface} rows were simplified`);
          await replaceGsc(tenantId, conn.route, c.from, c.to, [surface], f.rows);
          return f.rows.length;
        }, 2, led);
        got += r.rows;
        gaps.push(...r.failures);
      }
      rows += got;
      if (gaps.length) notes.add(`${surface === "discover" ? "Discover" : `${surface[0].toUpperCase()}${surface.slice(1)} search`} could not be read for ${gaps.length} part(s) of the period (${gaps[0].split(": ").slice(1).join(": ")}) — it is missing there, not zero, and is fetched again with the next pull`);
    }
  }
  notes.add("Search Console publishes with a delay of 2–3 days, so the newest days are empty");
  return { ok: !failures.length, rows, ...all, notes: [...notes], failures };
}

// ───────────── GA4 ─────────────

async function pullGa4(tenantId: string, conn: Connection, item: CatalogItem, access: Access, days: number, mode: "full" | "hourly", log: PullLog, led?: Ledger): Promise<Outcome> {
  const sel = conn.accounts.map((a) => a.id);
  const notes = new Set<string>();
  const failures: string[] = [];
  const extra = { pages: 0, events: 0 };
  let rows = 0;

  const camp = await latestCampaign(tenantId).catch(() => null);
  const brandHost = camp ? brandDomain(camp) : "", brandExact = !!camp && camp.site_scope !== "domain";
  // hostname filter: decided (and proved) at the start of a full sync; an hourly top-up reuses the stored decision
  let hf: Ga4HostFilter = mode === "full" ? {} : await storedGa4HostFilter(tenantId);

  /** One window of ga4_pages + ga4_events (always daily grain; never hourly). */
  const pagesAndEvents = async (c: Win, landing: Map<string, number>) => {
    try {
      const [p, e] = await withRetry(() => Promise.all([rawGa4(access, conn.accounts, c.from, c.to, "pages", hf), rawGa4(access, conn.accounts, c.from, c.to, "events", hf)]), () => {});
      [...p.notes, ...e.notes].forEach((x) => notes.add(x));
      mark(`normalise ${p.rows.length} GA4 page rows and ${e.rows.length} event rows`);
      const np = normalizeGa4Pages(p.rows, sel, landing, { cap: CAP.pages });
      mark("between statements");
      await breathe();
      mark(`normalise ${e.rows.length} GA4 event rows`);
      const ne = normalizeGa4Events(e.rows, sel, { cap: CAP.events });
      mark("between statements");
      await breathe();
      if (np.folded) notes.add("Pages beyond the most-viewed are grouped as “(other)” in the page table; totals are unchanged");
      if (ne.folded) notes.add("The page of low-count events is grouped as “(other)”; key events keep their page");
      await replaceGa4Pages(tenantId, conn.route, c.from, c.to, np.rows);
      await replaceGa4Events(tenantId, conn.route, c.from, c.to, ne.rows);
      extra.pages += np.rows.length;
      extra.events += ne.rows.length;
    } catch (e) {
      notes.add(`Page and event detail could not be read for ${c.from} → ${c.to} (${why(e)}) — it is missing there, not zero`);
    }
  };

  const hourlyFrom = iso(today() - (HOURLY_DAYS - 1) * DAY);
  if (mode === "full") {
    const end = today() - DAY;
    const t = tiers(days, end);
    // Truth layer: which hostnames this property collects for (latest 28 days), and the hostname filter this sync uses.
    const hostWin = { from: iso(end - 27 * DAY), to: iso(end) };
    const hosts = await pullGa4Hosts(tenantId, conn.route, access, conn.accounts, hostWin);
    hosts.notes.forEach((x) => notes.add(x));
    const hd = await decideGa4HostFilter(tenantId, access, conn.accounts, hostWin, hosts.hosts, brandHost, brandExact);
    hf = hd.filter;
    if (hd.note) notes.add(hd.note);
    // City multiplies the row count several times over. Size one day first and leave it out on a busy property.
    let city = true;
    try {
      const p = await rawGa4(access, conn.accounts, t.daily.to, t.daily.to, "sessions", { city: true, ...hf });
      if (p.rows.length > GA4_CITY_LIMIT) {
        city = false;
        notes.add(`City is left out of the daily rows: with it this property returns ${fmt(p.rows.length)} rows a day`);
      }
    } catch (e) {
      if (!isTimeout(e)) throw e;
      city = false;
      notes.add("City is left out of the daily rows: the property is too large to read with it");
    }
    const sessions = async (c: Win, weekly: boolean) => {
      const raw = await rawGa4(access, conn.accounts, c.from, c.to, "sessions", { city: city && !weekly, ...hf });
      raw.notes.forEach((x) => notes.add(x));
      const n = await ga4ByDay(raw.rows, sel);
      if (n.dropped) notes.add("Rows for properties this brand did not select were discarded");
      mark(`fold ${n.rows.length} GA4 rows`);
      const f = await foldGa4Paced(n.rows, weekly ? CAP.ga4Weekly : CAP.ga4Daily, breathe);
      mark("between statements");
      if (f.folded.length) notes.add(`To keep the table loadable, ${f.folded.join(" and ")} are grouped as “(other)”; totals are unchanged`);
      await replaceGa4(tenantId, conn.route, c.from, c.to, f.rows);
      mark(`index landing pages of ${n.rows.length} GA4 rows`);
      const landing = landingIndex(n.rows);
      mark("between statements");
      await breathe();
      await pagesAndEvents(c, landing);
      return f.rows.length;
    };
    const d = await eachChunk("ga4:daily", windows(t.daily.from, t.daily.to, 7), `${item.label} (daily)`, log, (c) => sessions(c, false), 2, led);
    rows += d.rows;
    failures.push(...d.failures);
    if (!d.failures.some((f) => /rejected|no access|isn't attached/i.test(f))) {
      const w = await eachChunk("ga4:older", t.weekly ? windows(t.weekly.from, t.weekly.to, 28) : [], `${item.label} (older history)`, log, (c) => sessions(c, true), 3, led);
      rows += w.rows;
      failures.push(...w.failures);
    }
  }

  // The newest days at hourly grain, up to and including today (a partial day).
  if (!failures.length) {
    const list = windows(mode === "hourly" ? iso(today() - (days - 1) * DAY) : hourlyFrom, iso(today()), 1);
    const h = await eachChunk(null, list, `${item.label} (hourly)`, log, async (c) => {
      const raw = await rawGa4(access, conn.accounts, c.from, c.to, "sessions", { hourly: true, city: true, ...hf });
      raw.notes.forEach((x) => notes.add(x));
      const n = await ga4ByDay(raw.rows, sel, { hourly: true });
      const f = await foldGa4Paced(n.rows, CAP.ga4Hourly, breathe);
      await replaceGa4(tenantId, conn.route, c.from, c.to, f.rows);
      // Today is not in the daily pull, and the hourly refresh is the only one that runs every hour.
      if (mode === "hourly" || c.to === iso(today())) await pagesAndEvents(c, landingIndex(n.rows));
      return f.rows.length;
    }, 2);
    if (mode === "hourly") rows += h.rows;
    // In a full pull an hourly failure leaves those days at daily grain — complete, just without the hour.
    if (h.failures.length && mode === "hourly") failures.push(...h.failures);
    else if (h.failures.length) notes.add(`Hour-of-day could not be read for ${h.failures.length} of the last ${HOURLY_DAYS} days — those days keep their daily rows`);
  }
  const from = mode === "hourly" ? iso(today() - (days - 1) * DAY) : tiers(days, today() - DAY).weekly?.from ?? tiers(days, today() - DAY).daily.from;
  return { ok: !failures.length, rows, extra, from, to: iso(mode === "hourly" ? today() : today() - DAY), notes: [...notes], failures };
}

// ───────────── audience flow: BigQuery when reachable, otherwise reconstructed ─────────────

/**
 * Rebuild ga4_paths for the last 90 days. BigQuery is tried first with whatever Google access the
 * brand has; when it cannot be used the flow is reconstructed from aggregates and the reason is
 * stated. Returns the rows written and one message. Never throws.
 */
export async function pullPaths(tenantId: string, ga4: Connection, access: Access, log: PullLog): Promise<{ rows: number; source: "bigquery" | "reconstructed" | "none"; message: string }> {
  const to = iso(today() - DAY), from = iso(today() - PATH_DAYS * DAY);
  const property = ga4.accounts[0]?.id ? normAccount(ga4.accounts[0].id) : "";
  const record = (ok: boolean, message: string, next?: string, accounts: { id: string; name: string }[] = [], route: "oauth" | "direct" = "oauth") =>
    upsertSystemConnection(tenantId, "bigquery", route, accounts, ok ? "ready" : "error", { at: new Date().toISOString(), ok, rows: 0, from, to, access: ok, message, next }).catch(() => {});

  log("Audience flow: looking for the GA4 BigQuery export…");
  const bq = await bigQueryPaths(await googleTokens(tenantId).catch(() => ({})), property, from, to, log).catch((e) => ({ ok: false as const, why: why(e) }));
  if (bq.ok) {
    await replaceGa4Paths(tenantId, "bigquery", bq.rows);
    const name = `${bq.link.project}.${bq.link.dataset}`;
    const message = `Audience flow: ${fmt(bq.rows.length)} page-to-page steps of organic sessions read from the GA4 BigQuery export (${name}), ${from} → ${to} — exact session paths${bq.notes.length ? ` · ${bq.notes.join(" · ")}` : ""}`;
    await record(true, `Used on the last pull: ${fmt(bq.rows.length)} path steps read from ${name} for ${from} → ${to}.${bq.notes.length ? ` ${bq.notes.join(". ")}.` : ""}`, undefined, [{ id: name, name }], bq.via);
    log(message);
    return { rows: bq.rows.length, source: "bigquery", message };
  }
  const reason = `BigQuery was not used: ${bq.why}`;
  log(`Audience flow: ${reason}. Reconstructing from GA4 aggregates…`);
  await record(false, `Not used: ${bq.why}. Audience flow is reconstructed from GA4 aggregates and labelled as a reconstruction.`, ("fix" in bq && bq.fix) || "Nothing is required.", [], ("via" in bq && bq.via) || "oauth");

  try {
    const campaign = await latestCampaign(tenantId).catch(() => null);
    const host = campaign ? brandDomain(campaign) : "";
    if (!host) return { rows: 0, source: "none", message: `Audience flow: not built. ${reason}; and the brief has no brand URL, so the site's own pages cannot be told apart from outside referrers` };
    const t = await rawGa4(access, ga4.accounts, from, to, "transitions", { organicOnly: true, ...(await storedGa4HostFilter(tenantId)) });
    const sel = new Set(ga4.accounts.map((a) => normAccount(a.id)));
    const transitions = t.rows
      .filter((r) => sel.has(normAccount(r.account_id)))
      .map((r) => ({ from: internalPath(r.page_referrer, [host]) ?? "", to: String(r.page_path ?? "").trim(), views: Number(r.screen_page_views) || 0 }))
      .filter((x) => x.from && x.to);
    const { landings, keyEvents } = await tx([tenantId], async (q) => ({
      landings: await q.q<{ page: string; sessions: number }>(
        `select landing_page page, sum(sessions)::float8 sessions from ga4_rows where tenant_id = $1 and channel = 'Organic Search' and date between $2 and $3 and landing_page not in ('', '(other)') group by 1 having sum(sessions) > 0`, [tenantId, from, to]),
      keyEvents: await q.q<{ page: string; n: number }>(
        `select page_path page, sum(count)::float8 n from ga4_events where tenant_id = $1 and channel = 'Organic Search' and is_key_event and date between $2 and $3 and page_path not in ('', '(other)') group by 1`, [tenantId, from, to]),
    }));
    if (!landings.length) return { rows: 0, source: "none", message: `Audience flow: not built. ${reason}; and there are no organic sessions stored for ${from} → ${to} to reconstruct it from` };
    const rows: Ga4PathRow[] = reconstructPaths({ from, to, landings, transitions, keyEvents: Object.fromEntries(keyEvents.map((k) => [k.page, k.n])) });
    await replaceGa4Paths(tenantId, "reconstructed", rows);
    const message = `Audience flow: ${fmt(rows.length)} page-to-page steps RECONSTRUCTED from GA4 aggregates (landing pages and page-referrer counts), ${from} → ${to} — an approximation, not session paths. ${reason}${transitions.length ? "" : ". The source returned no internal page-referrer rows, so only landing page → exit could be built"}`;
    log(message);
    return { rows: rows.length, source: "reconstructed", message };
  } catch (e) {
    return { rows: 0, source: "none", message: `Audience flow: not built. ${reason}; and the aggregates for a reconstruction could not be read (${why(e)})` };
  }
}

// ───────────── orchestration ─────────────

type Plan = { ga4: number; gsc: number; mode: "full" | "hourly"; record: boolean };

async function run(tenantId: string, plan: Plan, log: PullLog): Promise<PullResult> {
  const out: PullResult = { ok: true, rows: { ga4: 0, gsc: 0, pages: 0, paths: 0, events: 0 }, messages: [] };
  if (await isDemoTenant(tenantId)) return { ...out, messages: ["Demo brand — it runs on bundled demo data; nothing was pulled from real accounts."] };
  const conns = (await listConnections(tenantId)).filter((c) => c.status === "ready");
  const all = conns.map((c) => ({ conn: c, item: catalogItem(c.key) })).filter((x): x is { conn: Connection; item: CatalogItem } => !!x.item && x.item.feeds !== "none");
  // A source with 0 days in the plan is not due this time (Search Console in most hourly refreshes).
  const work = all.filter((x) => (x.item.feeds === "ga4" ? plan.ga4 : plan.gsc) > 0);
  if (!all.length) return { ...out, messages: ["Neither Search Console nor GA4 is connected and ready — nothing was pulled."] };
  // Before a full-history pull, clear what earlier (and interrupted) pulls left behind, or every delete below crawls through it.
  if (plan.mode === "full" && Math.max(plan.ga4, plan.gsc) >= FULL_DAYS) {
    log("Clearing out rows left by earlier pulls…");
    await analyzeTables(true);
  }

  // The two sources in parallel (the wait is upstream); chunks within one source a few at a time.
  await Promise.all(
    work.map(async ({ conn, item }) => {
      let o: Outcome;
      let access: Access | null = null;
      // Only a recorded pull keeps a ledger; the hourly refresh neither resumes nor owes anything.
      const led = plan.record ? openLedger(tenantId, conn, item.feeds === "ga4" ? plan.ga4 : plan.gsc) : undefined;
      if (led?.resumed) log(`${item.label}: carrying on from where the last pull stopped — ${led.resumed} part(s) are already stored`);
      try {
        access = await resolveAccess(tenantId, item, conn.route);
        o = item.feeds === "ga4" ? await pullGa4(tenantId, conn, item, access, plan.ga4, plan.mode, log, led) : await pullGsc(tenantId, conn, item, access, plan.gsc, plan.mode === "full", log, led);
      } catch (e) {
        o = { ok: false, rows: 0, from: iso(today() - plan.gsc * DAY), to: iso(today() - DAY), notes: [], failures: [why(e)] };
        log(`${item.label}: FAILED — ${why(e)}`);
      }
      if (item.feeds === "ga4") {
        out.rows.ga4 += o.rows;
        out.rows.pages += o.extra?.pages ?? 0;
        out.rows.events += o.extra?.events ?? 0;
      } else out.rows.gsc += o.rows;
      if (!o.ok) out.ok = false;
      const head = o.failures.length
        ? `${item.label}: ${fmt(o.rows)} rows stored, but ${o.failures.length} part(s) of ${o.from} → ${o.to} failed — ${o.failures.slice(0, 2).join("; ")}${o.failures.length > 2 ? "; …" : ""}`
        : `${item.label}: ${fmt(o.rows)} rows for ${o.from} → ${o.to} (${conn.accounts.map((a) => a.name).join(", ")})`;
      const message = [head, ...o.notes].join(" · ");
      out.messages.push(message);
      const last: LastPull = { at: new Date().toISOString(), ok: o.ok, rows: o.rows, from: o.from, to: o.to, message };
      // The pull ran to its end, so there is nothing left to resume; what failed stays owed.
      if (plan.record) await mergeConfig(tenantId, conn.key, { last_pull: last, resume: null, gaps: led ? [...led.gaps.values()].slice(0, 80) : (conn.config?.gaps ?? null) }).catch(() => {});
      // Audience flow needs the session and event rows that were just stored.
      if (item.feeds === "ga4" && plan.mode === "full" && access && o.rows > 0) {
        const p = await pullPaths(tenantId, conn, access, log);
        out.rows.paths += p.rows;
        out.messages.push(p.message);
      }
    }),
  );
  if (!all.some((w) => w.item.feeds === "gsc")) out.messages.push("Search Console is not connected — queries, positions and clicks are empty.");
  if (!all.some((w) => w.item.feeds === "ga4")) out.messages.push("GA4 is not connected — sessions, engagement, conversions and audience flow are empty.");
  const order = [...CATALOG.map((c) => c.label), "Audience flow"];
  const rank = (m: string) => { const i = order.findIndex((l) => m.startsWith(l)); return i < 0 ? 99 : i; };
  out.messages.sort((a, b) => rank(a) - rank(b));
  // Only the tables rows were actually removed from are cleaned; an hourly refresh that changed nothing costs nothing here.
  await analyzeTables(false);
  return out;
}

const g = globalThis as unknown as { __cgmPulls?: Map<string, Promise<PullResult>> };
const inflight = (g.__cgmPulls ??= new Map<string, Promise<PullResult>>());
function once(id: string, fn: () => Promise<PullResult>): Promise<PullResult> {
  const cur = inflight.get(id);
  if (cur) return cur;
  const p = fn().finally(() => inflight.delete(id));
  inflight.set(id, p);
  return p;
}

/**
 * Pull Search Console + GA4 for the brand's ready connections, replacing the pulled window.
 * Default: the full 16 months; `days` pulls only the most recent days (a top-up).
 */
export function pullAll(tenantId: string, opts: { days?: number; onLog?: PullLog } = {}): Promise<PullResult> {
  const d = opts.days && opts.days > 0 ? Math.min(Math.round(opts.days), FULL_DAYS) : FULL_DAYS;
  return once(`all:${tenantId}`, () => run(tenantId, { ga4: d, gsc: d, mode: "full", record: true }, opts.onLog ?? (() => {})));
}

const GSC_EVERY_MS = 6 * 3600e3;
const gh = globalThis as unknown as { __cgmGscHourly?: Map<string, number> };
const gscHourly = (gh.__cgmGscHourly ??= new Map<string, number>());

/**
 * The hourly refresh: GA4 for today and the two days before it at hourly grain (with today's pages and events).
 * Search Console for the last 7 days rides along every sixth hour only — Google publishes it once a day with a
 * 2–3 day delay, and a week of it is a 200 MB download that would otherwise be repeated 24 times a day for nothing.
 */
export function pullFirstParty(tenantId: string, opts: { onLog?: PullLog } = {}): Promise<PullResult> {
  // If a full pull is running it is already rewriting these tables; wait for it instead of racing it.
  const full = inflight.get(`all:${tenantId}`);
  if (full) return full;
  const gscDue = Date.now() - (gscHourly.get(tenantId) ?? 0) >= GSC_EVERY_MS;
  return once(`fp:${tenantId}`, async () => {
    const t0 = Date.now();
    const r = await run(tenantId, { ga4: 3, gsc: gscDue ? 7 : 0, mode: "hourly", record: false }, opts.onLog ?? (() => {}));
    if (gscDue && r.ok) gscHourly.set(tenantId, Date.now());
    if (r.rows.ga4 || r.rows.gsc || !r.ok) console.log(`[refresh hourly · ${tenantId.slice(0, 8)}] ok=${r.ok} GA4 ${r.rows.ga4} rows${gscDue ? `, Search Console ${r.rows.gsc} rows` : ""} in ${Math.round((Date.now() - t0) / 1000)}s`);
    return r;
  });
}
