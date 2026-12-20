import "server-only";
import fs from "node:fs";
import path from "node:path";
import { DATA_DIR, sys, sysOne, tx, type Q } from "../db";
import { breathe, mark } from "../lag";
import type { Route } from "./catalog";
import type { Ga4EventRow, Ga4PageRow, Ga4PathRow, Ga4Row, GscPageRow, GscRow } from "./normalize";

/** Database side of the Connect slice: the `connections` rows and the window-replacing writers. */

export type Account = { id: string; name: string; connector?: string };
/** One thing the check established, shown as a line on the card. */
export type Fact = { label: string; value: string; ok: boolean | null; note?: string };
export type CheckResult = {
  at: string; ok: boolean; rows: number; from: string; to: string; message: string;
  /** A few of the brand's own rows / totals, to show what came back. */
  sample?: unknown;
  /** The credentials reached the account (even if it returned no rows). */
  access?: boolean;
  /** What the user should do next when it is not ready. */
  next?: string;
  /** Link to attach the source in Windsor.ai, when that is the fix. */
  connectUrl?: string | null;
  /** Works, but with these restrictions — the card then reads "connected with limits". */
  limits?: string[];
  /** What was verified beyond the login (property match, history, test pull, credit). */
  facts?: Fact[];
  /** Months of history the source holds for this account, when it could be measured. */
  historyMonths?: number | null;
  /** Paid tools: what is left on the key, and in which unit. */
  balance?: number | null;
  unit?: string;
};
export type LastPull = { at: string; ok: boolean; rows: number; from: string; to: string; message: string };
/** A part of a pull that failed and is owed: it is fetched again with every later pull until it succeeds. */
export type Gap = { kind: string; from: string; to: string; why: string; tries: number };
/**
 * `resume`: the parts of an unfinished full-history pull that are already stored (part → rows), so a restart carries
 * on from there instead of starting again. Cleared when the pull ends. `gaps`: see Gap.
 */
export type ConnConfig = { last_pull?: LastPull; resume?: { at: string; days: number; done: Record<string, number> } | null; gaps?: Gap[] | null };
export type Connection = {
  key: string; route: Route; accounts: Account[]; status: "pending" | "checking" | "ready" | "error"; check_result: CheckResult | null; config: ConnConfig; updated_at: string;
};

const COLS = `key, route, accounts, status, check_result, config, to_char(updated_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') updated_at`;

export const listConnections = (tenantId: string) => tx([tenantId], (q) => q.q<Connection>(`select ${COLS} from connections where tenant_id = $1 order by key`, [tenantId]));
export const getConnection = (tenantId: string, key: string) => tx([tenantId], (q) => q.one<Connection>(`select ${COLS} from connections where tenant_id = $1 and key = $2`, [tenantId, key]));

/** Save the brand's selection. Any change of route or accounts resets the check — it must be proven again. */
export async function saveConnection(tenantId: string, key: string, route: Route, accounts: Account[]): Promise<Connection> {
  const clean = [...new Map(accounts.map((a) => [`${a.connector ?? ""}|${a.id}`, { id: String(a.id).trim(), name: String(a.name ?? a.id).trim().slice(0, 200), ...(a.connector ? { connector: a.connector } : {}) }])).values()].filter((a) => a.id);
  const row = await tx([tenantId], (q) =>
    q.one<Connection>(
      `insert into connections (tenant_id, key, route, accounts, status, check_result, updated_at) values ($1,$2,$3,$4,'pending',null,now())
       on conflict (tenant_id, key) do update set route = excluded.route, accounts = excluded.accounts, status = 'pending', check_result = null, updated_at = now()
       returning ${COLS}`,
      [tenantId, key, route, JSON.stringify(clean)],
    ),
  );
  return row!;
}

export async function setStatus(tenantId: string, key: string, status: Connection["status"], check?: CheckResult | null) {
  await tx([tenantId], (q) =>
    check === undefined
      ? q.q(`update connections set status = $3, updated_at = now() where tenant_id = $1 and key = $2`, [tenantId, key, status])
      : q.q(`update connections set status = $3, check_result = $4, updated_at = now() where tenant_id = $1 and key = $2`, [tenantId, key, status, check ? JSON.stringify(check) : null]),
  );
}

export async function mergeConfig(tenantId: string, key: string, patch: ConnConfig) {
  await tx([tenantId], (q) => q.q(`update connections set config = coalesce(config, '{}'::jsonb) || $3::jsonb where tenant_id = $1 and key = $2`, [tenantId, key, JSON.stringify(patch)]));
}

export const deleteConnection = (tenantId: string, key: string) => tx([tenantId], (q) => q.q(`delete from connections where tenant_id = $1 and key = $2 returning key`, [tenantId, key]));

export async function isDemoTenant(tenantId: string): Promise<boolean> {
  return !!(await sysOne<{ is_demo: boolean }>(`select is_demo from tenants where id = $1`, [tenantId]))?.is_demo;
}

/** Write a connection row that is not picked from an account list (a paid-tool key, the automatic BigQuery lookup). */
export async function upsertSystemConnection(tenantId: string, key: string, route: Route, accounts: Account[], status: Connection["status"], check: CheckResult | null) {
  await tx([tenantId], (q) =>
    q.q(
      `insert into connections (tenant_id, key, route, accounts, status, check_result, updated_at) values ($1,$2,$3,$4,$5,$6,now())
       on conflict (tenant_id, key) do update set route = excluded.route, accounts = excluded.accounts, status = excluded.status, check_result = excluded.check_result, updated_at = now()`,
      [tenantId, key, route, JSON.stringify(accounts), status, check ? JSON.stringify(check) : null]));
}

// ───────────── window-replacing writers ─────────────
// One transaction per window: the old rows of that window go and the new ones arrive together, so a
// reader never sees a half-replaced period. Only rows this slice pulled (source windsor|direct|oauth,
// and bigquery|reconstructed for paths) are replaced — demo rows are never touched.

const OURS = `('windsor','direct','oauth')`;
const CHUNK = 2000;

/**
 * The embedded database runs on the server's own thread, and a run of awaited statements never hands control back to
 * it. So a bulk load must (a) pause between batches, or no page can be answered until it ends, (b) commit in small
 * pieces, because every other request waits for the open transaction, and (c) checkpoint as it goes, or a restart
 * has to replay the whole load before the server can answer again.
 */
async function insertChunks(q: Q, sql: string, head: unknown[], rows: unknown[]) {
  for (let i = 0; i < rows.length; i += CHUNK) {
    mark(`insert ${Math.min(CHUNK, rows.length - i)} rows`);
    await q.q(sql, [...head, JSON.stringify(rows.slice(i, i + CHUNK))]);
    mark("between statements");
    await breathe();
  }
}
let sinceCheckpoint = 0;
async function settle(written: number) {
  sinceCheckpoint += written;
  if (sinceCheckpoint >= 60_000) {
    sinceCheckpoint = 0;
    mark("checkpoint");
    await sys(`checkpoint`).catch(() => {});
    mark("between statements");
  }
  await breathe();
}
const nextDay = (d: string) => new Date(Date.parse(`${d}T00:00:00Z`) + 86400_000).toISOString().slice(0, 10);
/** Cut [from, to] into runs of whole days of about `max` rows each. Every day of the window is in exactly one run. */
export function daySpans<T extends { date: string }>(rows: T[], from: string, to: string, max = 12_000): { from: string; to: string; rows: T[] }[] {
  const by = new Map<string, T[]>();
  for (const r of rows) {
    const d = String(r.date).slice(0, 10);
    if (d < from || d > to) continue;
    const l = by.get(d);
    if (l) l.push(r); else by.set(d, [r]);
  }
  const out: { from: string; to: string; rows: T[] }[] = [];
  let start = from, acc: T[] = [];
  for (const d of [...by.keys()].sort()) {
    const l = by.get(d)!;
    for (let i = 0; i < l.length; i++) acc.push(l[i]);
    if (acc.length >= max && d < to) {
      out.push({ from: start, to: d, rows: acc });
      start = nextDay(d);
      acc = [];
    }
  }
  out.push({ from: start, to, rows: acc });
  return out;
}
/**
 * Rows removed since the table was last cleaned. The embedded database never reclaims them by itself, so the
 * clean-up after a pull is decided from this: a table nothing was removed from is left alone.
 */
const churn = new Map<string, number>();
const close = (a: number, b: number) => Math.abs(a - b) <= 1e-7 * Math.max(1, Math.abs(a), Math.abs(b));

/**
 * Replace a date window a few days at a time: each run of days is replaced in its own short transaction.
 * A run whose stored rows already equal the new ones (same row count, same totals, same route) is left as it is —
 * most of a top-up and almost all of an hourly refresh is data that has not changed, and rewriting it would only
 * fill the table with dead rows and hold the thread.
 */
async function replaceDays<T extends { date: string }>(o: {
  tenantId: string; table: string; source: Route; from: string; to: string; rows: T[];
  /** where-clause over $1 tenant, $2 from, $3 to and the `extra` params from $4 */
  cond: string; extra?: unknown[];
  /** [SQL expression, the same value of a new row] — the totals that must match for a run to count as unchanged */
  sums: [string, (r: T) => number][];
  ins: (q: Q, rows: T[]) => Promise<void>;
}) {
  for (const s of daySpans(o.rows, o.from, o.to)) {
    const params = [o.tenantId, s.from, s.to, ...(o.extra ?? [])];
    const want = o.sums.map(([, f]) => {
      let t = 0;
      for (let i = 0; i < s.rows.length; i++) t += f(s.rows[i]) || 0;
      return t;
    });
    const wrote = await tx([o.tenantId], async (q) => {
      mark(`compare ${s.from} → ${s.to}`);
      const cur = await q.one<Record<string, number>>(
        `select count(*)::int n, count(*) filter (where source <> $${params.length + 1})::int o, ${o.sums.map(([e], i) => `coalesce(sum(${e}),0)::float8 s${i}`).join(", ")} from ${o.table} where ${o.cond}`,
        [...params, o.source]);
      const n = Number(cur?.n ?? 0);
      if (cur && n === s.rows.length && !Number(cur.o) && want.every((w, i) => close(w, Number(cur[`s${i}`])))) return false;
      if (n) {
        mark(`delete ${s.from} → ${s.to}`);
        await q.q(`delete from ${o.table} where ${o.cond}`, params);
        churn.set(o.table, (churn.get(o.table) ?? 0) + n);
      }
      mark("between statements");
      await o.ins(q, s.rows);
      mark("commit");
      return true;
    });
    mark("between statements");
    if (wrote) statsChanged(o.tenantId);
    await settle(wrote ? s.rows.length : 0);
  }
}

const DATED = `tenant_id = $1 and source in ${OURS} and date between $2 and $3`;

export async function replaceGa4(tenantId: string, source: Route, from: string, to: string, rows: Ga4Row[]) {
  await replaceDays({
    tenantId, table: "ga4_rows", source, from, to, rows, cond: DATED,
    sums: [["sessions", (r) => r.sessions], ["views", (r) => r.views], ["engagement_seconds", (r) => r.engagement_seconds], ["users", (r) => r.users], ["coalesce(hour, -1)", (r) => r.hour ?? -1]],
    ins: (q, part) => insertChunks(
      q,
      `insert into ga4_rows (tenant_id, source, property_id, date, hour, channel, source_medium, campaign, landing_page, device, city, sessions, engaged_sessions, users, new_users, views, key_events, purchases, revenue, engagement_seconds)
       select $1::uuid, $2, property_id, date, hour, channel, source_medium, campaign, landing_page, device, city, sessions, engaged_sessions, users, new_users, views, key_events, purchases, revenue, engagement_seconds
         from jsonb_to_recordset($3::jsonb) as x(property_id text, date date, hour int, channel text, source_medium text, campaign text, landing_page text, device text, city text,
           sessions float8, engaged_sessions float8, users float8, new_users float8, views float8, key_events float8, purchases float8, revenue float8, engagement_seconds float8)`,
      [tenantId, source], part),
  });
}

export async function replaceGa4Pages(tenantId: string, source: Route, from: string, to: string, rows: Ga4PageRow[]) {
  await replaceDays({
    tenantId, table: "ga4_pages", source, from, to, rows, cond: DATED,
    sums: [["views", (r) => r.views], ["sessions", (r) => r.sessions], ["users", (r) => r.users], ["entrances", (r) => r.entrances], ["key_events", (r) => r.key_events]],
    ins: (q, part) => insertChunks(
      q,
      `insert into ga4_pages (tenant_id, source, date, channel, page_path, views, users, sessions, entrances, engagement_seconds, key_events)
       select $1::uuid, $2, date, channel, page_path, views, users, sessions, entrances, engagement_seconds, key_events
         from jsonb_to_recordset($3::jsonb) as x(date date, channel text, page_path text, views float8, users float8, sessions float8, entrances float8, engagement_seconds float8, key_events float8)`,
      [tenantId, source], part),
  });
}

export async function replaceGa4Events(tenantId: string, source: Route, from: string, to: string, rows: Ga4EventRow[]) {
  await replaceDays({
    tenantId, table: "ga4_events", source, from, to, rows, cond: DATED,
    sums: [["count", (r) => r.count], ["is_key_event::int", (r) => (r.is_key_event ? 1 : 0)]],
    ins: (q, part) => insertChunks(
      q,
      `insert into ga4_events (tenant_id, source, date, channel, event_name, page_path, is_key_event, count)
       select $1::uuid, $2, date, channel, event_name, page_path, is_key_event, count
         from jsonb_to_recordset($3::jsonb) as x(date date, channel text, event_name text, page_path text, is_key_event boolean, count float8)`,
      [tenantId, source], part),
  });
}

/** Paths describe one period; a new set replaces every earlier pulled set (bigquery or reconstructed), whichever it was. */
export async function replaceGa4Paths(tenantId: string, source: "bigquery" | "reconstructed", rows: Ga4PathRow[]) {
  await tx([tenantId], async (q) => {
    const gone = await q.q(`delete from ga4_paths where tenant_id = $1 and source in ('bigquery','reconstructed') returning 1`, [tenantId]);
    churn.set("ga4_paths", (churn.get("ga4_paths") ?? 0) + gone.length);
    await insertChunks(
      q,
      `insert into ga4_paths (tenant_id, source, from_date, to_date, channel, landing_page, step, from_page, to_page, sessions, conversions)
       select $1::uuid, $2, from_date, to_date, channel, landing_page, step, from_page, to_page, sessions, conversions
         from jsonb_to_recordset($3::jsonb) as x(from_date date, to_date date, channel text, landing_page text, step int, from_page text, to_page text, sessions float8, conversions float8)`,
      [tenantId, source], rows);
  });
  statsChanged(tenantId);
}

const TYPED = `${DATED} and search_type = any($4::text[])`;
const GSC_SUMS: [string, (r: { clicks: number; impressions: number; position: number }) => number][] = [["clicks", (r) => r.clicks], ["impressions", (r) => r.impressions], ["position", (r) => r.position]];

/** `types`: only rows of these search types are replaced, so a web pull never wipes the image / video rows of the same dates. */
export async function replaceGsc(tenantId: string, source: Route, from: string, to: string, types: string[], rows: GscRow[]) {
  await replaceDays({
    tenantId, table: "gsc_rows", source, from, to, rows: rows.filter((r) => types.includes(r.search_type)), cond: TYPED, extra: [types], sums: GSC_SUMS,
    ins: (q, part) => insertChunks(
      q,
      `insert into gsc_rows (tenant_id, source, site, date, query, page, country, device, search_type, clicks, impressions, position)
       select $1::uuid, $2, site, date, query, page, country, device, search_type, clicks, impressions, position
         from jsonb_to_recordset($3::jsonb) as x(site text, date date, query text, page text, country text, device text, search_type text, clicks float8, impressions float8, position float8)`,
      [tenantId, source], part),
  });
}

export async function replaceGscPageTotals(tenantId: string, source: Route, from: string, to: string, types: string[], rows: GscPageRow[]) {
  await replaceDays({
    tenantId, table: "gsc_page_totals", source, from, to, rows: rows.filter((r) => types.includes(r.search_type)), cond: TYPED, extra: [types], sums: GSC_SUMS,
    ins: (q, part) => insertChunks(
      q,
      `insert into gsc_page_totals (tenant_id, source, site, date, page, search_type, clicks, impressions, position)
       select $1::uuid, $2, site, date, page, search_type, clicks, impressions, position
         from jsonb_to_recordset($3::jsonb) as x(site text, date date, page text, search_type text, clicks float8, impressions float8, position float8)`,
      [tenantId, source], part),
  });
}

export const FIRST_PARTY_TABLES = ["gsc_rows", "gsc_page_totals", "ga4_rows", "ga4_pages", "ga4_events", "ga4_paths"] as const;

/**
 * The embedded database has no background clean-up. Every replaced day leaves its old rows behind as dead rows, and
 * an interrupted pull leaves all of its rows; left alone, each later delete has to wade through them (16 s a day was
 * measured). So the first-party tables are vacuumed and their statistics refreshed before and after a bulk load.
 */
/**
 * `force` (before a full-history pull, after seeding, and every night at 01:05 UTC): every table is vacuumed, whatever
 * is known about it — an interrupted pull or a restart leaves rows this process never counted, and pages nothing
 * changed on are skipped, so a quiet table costs little. Otherwise (after a pull) a table's statistics are refreshed if
 * anything was removed from it, and it is vacuumed only past SAFETY: a vacuum reads the whole table, every brand's
 * rows, and answers nothing else meanwhile — after an hourly refresh it once held every page for over three minutes.
 */
const SAFETY = 2_000_000; // ponytail: dead rows a day's pulls may leave before a daytime vacuum is worth its stall
export async function analyzeTables(force = true) {
  let did = false;
  for (const t of FIRST_PARTY_TABLES) {
    const gone = churn.get(t) ?? 0;
    if (!force && !gone) continue;
    did = true;
    if (force || gone >= SAFETY) {
      mark(`clean up ${t}`);
      await sys(`vacuum (analyze) ${t}`).catch(() => sys(`analyze ${t}`).catch(() => {}));
      churn.set(t, 0);
    } else {
      mark(`refresh statistics of ${t}`);
      await sys(`analyze ${t}`).catch(() => {});
    }
    mark("between statements");
    await breathe();
  }
  if (did) await sys(`checkpoint`).catch(() => {});
}

/*
 * The Connect page's "data on hand" numbers (rows stored per table, the share of clicks Google anonymises) count and
 * sum every first-party row of the brand — 23 s per visit for a brand with 5 M Search Console rows on the server's
 * embedded database, 20 s of it the anonymised-share sum — yet they only change when this module writes those rows.
 * So the last result is kept per brand (also on disk, so a restart or deploy does not make the next visitor wait),
 * every write here marks it stale, and a stale result is shown at once while a fresh one is computed in the
 * background. Only a brand's very first visit computes inline.
 */
type ConnectStats = { stored: Awaited<ReturnType<typeof storedCounts>>; anonymised: Awaited<ReturnType<typeof anonymisedShare>> | null; at: number; stale: boolean };
const STATS_FILE = path.join(DATA_DIR, "connect-stats.json");
const STATS_MAX_AGE = 6 * 3600_000; // safety net: recompute at least this often, even if some write path was missed
const gs = globalThis as unknown as { __scmStats?: Map<string, ConnectStats>; __scmStatsRun?: Map<string, Promise<ConnectStats>>; __scmStatsGen?: Map<string, number> };
function statsMap() {
  if (!gs.__scmStats) {
    let saved: Record<string, ConnectStats> = {};
    try { saved = JSON.parse(fs.readFileSync(STATS_FILE, "utf8")); } catch { /* none yet */ }
    gs.__scmStats = new Map(Object.entries(saved));
  }
  return gs.__scmStats;
}
const writes = () => (gs.__scmStatsGen ??= new Map<string, number>());
function saveStats() {
  try { fs.writeFileSync(STATS_FILE, JSON.stringify(Object.fromEntries(statsMap()))); } catch (e) { console.error("[connect] stats save:", (e as Error).message); }
}
/** A write changed this brand's first-party rows: its Connect numbers are out of date. */
export function statsChanged(tenantId: string) {
  writes().set(tenantId, (writes().get(tenantId) ?? 0) + 1);
  const e = statsMap().get(tenantId);
  if (e && !e.stale) { e.stale = true; saveStats(); }
}
function refreshStats(tenantId: string): Promise<ConnectStats> {
  const runs = (gs.__scmStatsRun ??= new Map<string, Promise<ConnectStats>>());
  const running = runs.get(tenantId);
  if (running) return running;
  const job = (async () => {
    const gen = writes().get(tenantId) ?? 0;
    const stored = await storedCounts(tenantId);
    const anonymised = await anonymisedShare(tenantId).catch(() => null);
    // Rows written while we counted make this result stale already; the next visit refreshes it again.
    const e: ConnectStats = { stored, anonymised, at: Date.now(), stale: (writes().get(tenantId) ?? 0) !== gen };
    statsMap().set(tenantId, e);
    saveStats();
    return e;
  })().finally(() => runs.delete(tenantId));
  runs.set(tenantId, job);
  return job;
}
/** The Connect page's numbers: the last result at once; a stale or old one is recomputed in the background. */
export async function connectStats(tenantId: string): Promise<ConnectStats> {
  const e = statsMap().get(tenantId);
  if (e && !e.stale && Date.now() - e.at < STATS_MAX_AGE) return e;
  const job = refreshStats(tenantId);
  if (!e) return job; // the brand's first visit ever: nothing to show yet
  job.catch((err) => console.error("[connect] stats refresh:", (err as Error).message));
  return e;
}

export type Stored = { rows: number; from: string | null; to: string | null };
/** What is stored for the brand right now, per table — for the page's "data on hand" strip. */
export async function storedCounts(tenantId: string) {
  return tx([tenantId], async (q) => {
    const one = async (table: string, col = "date", colTo = col) =>
      (await q.one<Stored>(`select count(*)::int rows, to_char(min(${col}),'YYYY-MM-DD') "from", to_char(max(${colTo}),'YYYY-MM-DD') "to" from ${table} where tenant_id = $1`, [tenantId])) ?? { rows: 0, from: null, to: null };
    const paths = await q.one<{ source: string | null }>(`select max(source) source from ga4_paths where tenant_id = $1`, [tenantId]);
    return { gsc: await one("gsc_rows"), ga4: await one("ga4_rows"), pages: await one("ga4_pages"), events: await one("ga4_events"), paths: { ...(await one("ga4_paths", "from_date", "to_date")), source: paths?.source ?? null } };
  });
}

/**
 * Share of Search Console clicks whose query Google withholds for privacy:
 * 1 − (clicks on query rows ÷ clicks on page totals), web search, over the dates both tables cover.
 * null when either side is missing or page-level clicks are 0 — never a guessed 0.
 */
export async function anonymisedShare(tenantId: string, from?: string | null, to?: string | null): Promise<{ share: number | null; query_clicks: number; page_clicks: number; from: string | null; to: string | null }> {
  return tx([tenantId], async (q) => {
    const span = await q.one<{ f: string | null; t: string | null }>(
      `select to_char(greatest(min(date), $2::date),'YYYY-MM-DD') f, to_char(least(max(date), $3::date),'YYYY-MM-DD') t from gsc_page_totals where tenant_id = $1 and search_type = 'web'`,
      [tenantId, from ?? "1900-01-01", to ?? "2999-12-31"]);
    if (!span?.f || !span.t) return { share: null, query_clicks: 0, page_clicks: 0, from: null, to: null };
    const a = await q.one<{ c: number }>(`select coalesce(sum(clicks),0)::float8 c from gsc_rows where tenant_id = $1 and search_type = 'web' and date between $2 and $3`, [tenantId, span.f, span.t]);
    const b = await q.one<{ c: number }>(`select coalesce(sum(clicks),0)::float8 c from gsc_page_totals where tenant_id = $1 and search_type = 'web' and date between $2 and $3`, [tenantId, span.f, span.t]);
    const qc = a?.c ?? 0, pc = b?.c ?? 0;
    return { share: pc > 0 && qc > 0 ? Math.max(0, Math.round((1 - qc / pc) * 10000) / 10000) : null, query_clicks: qc, page_clicks: pc, from: span.f, to: span.t };
  });
}
