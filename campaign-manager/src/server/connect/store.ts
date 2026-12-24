import "server-only";
import { sys, sysOne, tx, type Q } from "../db";
import type { Route } from "./catalog";
import type { AdRow, Ga4Row, GscRow, SocialRow } from "./normalize";

/** Database side of the Connect slice: the `connections` rows and the window-replacing writers. */

/** `windsor`: which Windsor.ai account (creds.ts → windsorKeys) the account is read through; absent = the main key. */
export type Account = { id: string; name: string; connector?: string; windsor?: string };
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
};
export type LastPull = { at: string; ok: boolean; rows: number; from: string; to: string; message: string };
/** A part of a pull that failed for a passing reason and is owed: it is fetched again, by itself, until it succeeds. */
export type Gap = { kind: string; from: string; to: string; why: string; tries: number };
/**
 * `covered`: per kind of data, the date ranges that have been fetched AND reconciled against the platform's totals
 * at data version `v`. Anything inside the pull's horizon that is not covered is fetched by the next pull of any
 * size, so a hole can never stay. Raising DATA_VERSION (pull.ts) makes every brand's history be read again once.
 */
export type Covered = { v: number; kinds: Record<string, [string, string][]> };
export type ConnConfig = { lead_events?: string[]; last_pull?: LastPull; gaps?: Gap[] | null; covered?: Covered | null; recon?: { at: string; from: string; to: string; lines: Record<string, { platform: number; detail: number; added: number; over: number }> } | null };
export type Connection = {
  key: string; route: Route; accounts: Account[]; status: "pending" | "checking" | "ready" | "error"; check_result: CheckResult | null; config: ConnConfig; updated_at: string;
};

const COLS = `key, route, accounts, status, check_result, config, to_char(updated_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') updated_at`;

export const listConnections = (tenantId: string) => tx([tenantId], (q) => q.q<Connection>(`select ${COLS} from connections where tenant_id = $1 order by key`, [tenantId]));
export const getConnection = (tenantId: string, key: string) => tx([tenantId], (q) => q.one<Connection>(`select ${COLS} from connections where tenant_id = $1 and key = $2`, [tenantId, key]));

/** Save the brand's selection. Any change of route or accounts resets the check — it must be proven again. */
export async function saveConnection(tenantId: string, key: string, route: Route, accounts: Account[]): Promise<Connection> {
  const clean = [...new Map(accounts.map((a) => [`${a.connector ?? ""}|${a.id}`, { id: String(a.id).trim(), name: String(a.name ?? a.id).trim().slice(0, 200), ...(a.connector ? { connector: a.connector } : {}), ...(a.windsor ? { windsor: String(a.windsor).slice(0, 40) } : {}) }])).values()].filter((a) => a.id);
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

// ───────────── window-replacing writers ─────────────
// One transaction per window: the old rows of that window go and the new ones arrive together, so a
// reader never sees a half-replaced period. Only rows this slice wrote (source windsor|direct|oauth)
// are replaced — uploaded and demo rows are never touched.

const OURS = `('windsor','direct','oauth')`;
const CHUNK = 1000;
/** Let the server answer other requests: one full turn of the event loop. */
export const breathe = () => new Promise<void>((r) => setImmediate(r));

// The embedded database runs inside this process, and its promises resolve without ever handing the
// event loop back — measured 2026-11-21: storing three 130,000-row periods held the whole app for 11.5 s,
// long enough for the health watchdog to call it hung and restart it mid-pull. So: small batches, and a
// real pause between them.
async function insertChunks(q: Q, sql: string, head: unknown[], rows: unknown[]) {
  for (let i = 0; i < rows.length; i += CHUNK) {
    await q.q(sql, [...head, JSON.stringify(rows.slice(i, i + CHUNK))]);
    await breathe();
  }
}

const DAY_MS = 864e5;
const SLICE_ROWS = 12_000;
/**
 * [from, to] cut into runs of whole days holding about SLICE_ROWS rows each (always at least one day, and
 * every day of the window is in exactly one run, including days with no rows — their old rows must still go).
 * Each run is replaced in its own short transaction, so a page that needs the database waits for one run,
 * not for the whole period. A reader may see new days next to old days for a moment, never a half-written day.
 */
export function daySlices<T extends { date: string }>(rows: T[], from: string, to: string, max = SLICE_ROWS): { from: string; to: string; rows: T[] }[] {
  const by = new Map<string, T[]>();
  for (const r of rows) if (r.date >= from && r.date <= to) (by.get(r.date) ?? by.set(r.date, []).get(r.date)!).push(r);
  const out: { from: string; to: string; rows: T[] }[] = [];
  let start = from, cur: T[] = [];
  for (let t = Date.parse(from); t <= Date.parse(to); t += DAY_MS) {
    const d = new Date(t).toISOString().slice(0, 10);
    const day = by.get(d) ?? [];
    if (cur.length && cur.length + day.length > max) {
      out.push({ from: start, to: new Date(t - DAY_MS).toISOString().slice(0, 10), rows: cur });
      start = d;
      cur = [];
    }
    cur = cur.length ? cur.concat(day) : day;
  }
  out.push({ from: start, to, rows: cur });
  return out;
}

export async function replaceAds(tenantId: string, source: Route, platform: string, from: string, to: string, rows: AdRow[]) {
  for (const part of daySlices(rows, from, to)) {
  await tx([tenantId], async (q) => {
    await q.q(`delete from ad_rows where tenant_id = $1 and platform = $2 and source in ${OURS} and date between $3 and $4`, [tenantId, platform, part.from, part.to]);
    await insertChunks(
      q,
      `insert into ad_rows (tenant_id, source, platform, medium, account_id, campaign, campaign_objective, adset, audience, ad, narrative, date, spend, impressions, reach, clicks, clicks_all, leads, conversions, revenue, video_views)
       select $1::uuid, $2, platform, medium, account_id, campaign, campaign_objective, adset, audience, ad, narrative, date, spend, impressions, reach, clicks, coalesce(clicks_all, clicks), leads, conversions, revenue, video_views
         from jsonb_to_recordset($3::jsonb) as x(platform text, medium text, account_id text, campaign text, campaign_objective text, adset text, audience text, ad text, narrative text, date date,
           spend float8, impressions float8, reach float8, clicks float8, clicks_all float8, leads float8, conversions float8, revenue float8, video_views float8)`,
      [tenantId, source],
      part.rows,
    );
  });
  await breathe();
  }
}

export async function replaceGa4(tenantId: string, source: Route, from: string, to: string, rows: Ga4Row[]) {
  for (const part of daySlices(rows, from, to)) {
  await tx([tenantId], async (q) => {
    await q.q(`delete from ga4_rows where tenant_id = $1 and source in ${OURS} and date between $2 and $3`, [tenantId, part.from, part.to]);
    await insertChunks(
      q,
      `insert into ga4_rows (tenant_id, source, property_id, date, hour, channel, source_medium, campaign, landing_page, device, city, sessions, engaged_sessions, users, new_users, views, key_events, leads, purchases, revenue)
       select $1::uuid, $2, property_id, date, hour, channel, source_medium, campaign, landing_page, device, city, sessions, engaged_sessions, users, new_users, views, key_events, leads, purchases, revenue
         from jsonb_to_recordset($3::jsonb) as x(property_id text, date date, hour int, channel text, source_medium text, campaign text, landing_page text, device text, city text,
           sessions float8, engaged_sessions float8, users float8, new_users float8, views float8, key_events float8, leads float8, purchases float8, revenue float8)`,
      [tenantId, source],
      part.rows,
    );
  });
  await breathe();
  }
}

export async function replaceGsc(tenantId: string, source: Route, from: string, to: string, rows: GscRow[]) {
  for (const part of daySlices(rows, from, to)) {
  await tx([tenantId], async (q) => {
    await q.q(`delete from gsc_rows where tenant_id = $1 and source in ${OURS} and date between $2 and $3`, [tenantId, part.from, part.to]);
    await insertChunks(
      q,
      `insert into gsc_rows (tenant_id, source, site, date, query, page, clicks, impressions, position)
       select $1::uuid, $2, site, date, query, page, clicks, impressions, position
         from jsonb_to_recordset($3::jsonb) as x(site text, date date, query text, page text, clicks float8, impressions float8, position float8)`,
      [tenantId, source],
      part.rows,
    );
  });
  await breathe();
  }
}

export async function replaceSocial(tenantId: string, source: Route, platform: string, from: string, to: string, rows: SocialRow[]) {
  await tx([tenantId], async (q) => {
    await q.q(`delete from social_rows where tenant_id = $1 and platform = $2 and source in ${OURS} and date between $3 and $4`, [tenantId, platform, from, to]);
    await insertChunks(
      q,
      `insert into social_rows (tenant_id, source, platform, account_id, account_name, date, reach, impressions, engagements, followers, new_followers, profile_views)
       select $1::uuid, $2, platform, account_id, account_name, date, reach, impressions, engagements, followers, new_followers, profile_views
         from jsonb_to_recordset($3::jsonb) as x(platform text, account_id text, account_name text, date date, reach float8, impressions float8, engagements float8, followers float8, new_followers float8, profile_views float8)`,
      [tenantId, source],
      rows.filter((r) => r.date >= from && r.date <= to),
    );
  });
}

/** PGlite runs no autovacuum and no checkpointer, and every pull deletes and re-inserts whole date windows: without
 *  this the dead rows and the WAL are never reclaimed and ./data/pg grows by a full copy of the data each pull.
 *  Plain vacuum makes the space reusable (it never shrinks the files; that takes a one-off `vacuum full`). */
export async function vacuumTables(tables: ("ad_rows" | "ga4_rows" | "gsc_rows" | "social_rows")[]) {
  for (const t of new Set(tables)) await sys(`vacuum (analyze) ${t}`).catch((e) => console.error(`[vacuum ${t}]`, (e as Error).message));
  await sys(`checkpoint`).catch(() => {}); // ponytail: only matters on PGlite; a non-superuser DATABASE_URL just skips it
}

/** What is stored for the brand right now, per table — for the page's "data on hand" strip. */
export async function storedCounts(tenantId: string) {
  return tx([tenantId], async (q) => {
    const one = async (table: string) =>
      q.one<{ rows: number; from: string | null; to: string | null }>(
        `select count(*)::int rows, to_char(min(date),'YYYY-MM-DD') "from", to_char(max(date),'YYYY-MM-DD') "to" from ${table} where tenant_id = $1`, [tenantId]);
    return { ads: await one("ad_rows"), ga4: await one("ga4_rows"), gsc: await one("gsc_rows"), social: await one("social_rows") };
  });
}
