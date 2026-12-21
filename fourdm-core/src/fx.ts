import "server-only";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { coreDatabaseUrl, corePool } from "./brand-record";
import { FX_FALLBACK_INR_PER, fixedTable, type FxTable } from "./fx-table";

export * from "./fx-table";

/**
 * The one currency table (step 0.6). Rupees are the base and the default. The rates are refreshed once a day from a
 * public feed and kept in the factory database (`core.fx_rates`), so every app converts with the same numbers; when
 * the feed or the database cannot be reached the fixed table in ./fx-table is used instead, and the table always
 * says which of the two it is (`source`, `asOf`, `basis`).
 *
 *   DWF_FX_LIVE=off   never call the feed — stored rates if there are any, otherwise the fixed table
 *   DWF_FX_LIVE=fixed always the fixed table: no feed, no database (tests set this so their numbers never move)
 *   DWF_FX_URL        another feed with the same shape ({ rates: { USD: <units per rupee>, … } })
 *   DWF_FX_FILE       where the table is also written as JSON for the Python analyses (default ~/.config/fourdm/fx-rates.json)
 *
 * Only the request for rates leaves the machine: no brand, amount or account is sent.
 */

const FEED = "https://open.er-api.com/v6/latest/INR";
const FEED_NAME = "open.er-api.com";
const DAY = 864e5, MEMORY_MS = 10 * 60e3, RETRY_MS = 60 * 60e3, STALE_DAYS = 7;

export type FxFetcher = () => Promise<{ rates: Record<string, number>; asOf?: string }>;
type State = { table?: FxTable; loadedAt?: number; lastAttempt?: number; ready?: Promise<void>; url?: string };
const g = globalThis as unknown as { __dwfFx?: State };
const state = () => (g.__dwfFx ??= {});

export const fxFile = () => process.env.DWF_FX_FILE || path.join(os.homedir(), ".config", "fourdm", "fx-rates.json");
const mode = () => (process.env.DWF_FX_LIVE ?? "").toLowerCase();
const liveOn = () => mode() !== "off";

const SCHEMA = `
create schema if not exists core;
create table if not exists core.fx_rates (
  currency text primary key,
  inr_per double precision not null check (inr_per > 0),
  as_of date not null,
  source text not null,
  fetched_at timestamptz not null default now()
);`;

async function pool() {
  const p = await corePool(), s = state(), url = coreDatabaseUrl();
  if (!s.ready || s.url !== url) { s.url = url; s.ready = p.query(SCHEMA).then(() => undefined); s.ready.catch(() => { s.ready = undefined; }); }
  await s.ready;
  return p;
}

const feed: FxFetcher = async () => {
  const res = await fetch(process.env.DWF_FX_URL || FEED, { signal: AbortSignal.timeout(6000), headers: { accept: "application/json" } });
  if (!res.ok) throw new Error(`rate feed answered ${res.status}`);
  const j = (await res.json()) as { result?: string; rates?: Record<string, number>; time_last_update_unix?: number };
  if (!j.rates || (j.result && j.result !== "success")) throw new Error("rate feed gave no rates");
  return { rates: j.rates, asOf: j.time_last_update_unix ? new Date(j.time_last_update_unix * 1000).toISOString().slice(0, 10) : undefined };
};

/**
 * Turn the feed's "units per rupee" into "rupees per unit". A live rate for a currency in the fixed table is taken only
 * when it is within half and double the fixed one — a broken feed must not move every budget in the factory.
 */
export function acceptRates(rates: Record<string, number>): { inrPer: Record<string, number>; rejected: string[] } {
  const inrPer: Record<string, number> = { INR: 1 }, rejected: string[] = [];
  for (const [c, perInr] of Object.entries(rates)) {
    const cur = c.toUpperCase();
    if (cur === "INR" || !/^[A-Z]{3}$/.test(cur)) continue;
    const v = typeof perInr === "number" && Number.isFinite(perInr) && perInr > 0 ? 1 / perInr : null;
    const fixed = FX_FALLBACK_INR_PER[cur];
    if (v == null || (fixed && (v < fixed / 2 || v > fixed * 2))) { rejected.push(cur); continue; }
    inrPer[cur] = v;
  }
  for (const [c, v] of Object.entries(FX_FALLBACK_INR_PER)) inrPer[c] ??= v; // a rejected or missing one keeps its fixed rate
  return { inrPer, rejected };
}

const liveBasis = (asOf: string) => `exchange rate of ${asOf} from ${FEED_NAME}, refreshed daily by the factory`;

async function stored(now: number): Promise<{ table: FxTable; ageMs: number } | null> {
  const p = await pool();
  const rows = (await p.query(`select currency, inr_per, to_char(as_of,'YYYY-MM-DD') as_of, source, fetched_at from core.fx_rates`)).rows as { currency: string; inr_per: number; as_of: string; source: string; fetched_at: Date }[];
  if (!rows.length) return null;
  const newest = rows.reduce((a, r) => (r.fetched_at > a.fetched_at ? r : a));
  const inrPer: Record<string, number> = { ...FX_FALLBACK_INR_PER };
  for (const r of rows) inrPer[r.currency] = Number(r.inr_per);
  inrPer.INR = 1;
  return { table: { base: "INR", inrPer, asOf: newest.as_of, source: "live", basis: liveBasis(newest.as_of) }, ageMs: now - new Date(newest.fetched_at).getTime() };
}

async function refresh(fetcher: FxFetcher, now: number): Promise<FxTable> {
  const got = await fetcher();
  const { inrPer, rejected } = acceptRates(got.rates);
  const live = Object.keys(got.rates).map((c) => c.toUpperCase()).filter((c) => c !== "INR" && inrPer[c] && !rejected.includes(c));
  if (live.length < 3) throw new Error("rate feed gave too few usable rates");
  const asOf = got.asOf ?? new Date(now).toISOString().slice(0, 10);
  const p = await pool(), c = await p.connect();
  try {
    await c.query("begin");
    for (const cur of live) {
      await c.query(
        `insert into core.fx_rates (currency, inr_per, as_of, source, fetched_at) values ($1,$2,$3,$4,to_timestamp($5/1000.0))
         on conflict (currency) do update set inr_per = excluded.inr_per, as_of = excluded.as_of, source = excluded.source, fetched_at = excluded.fetched_at`,
        [cur, inrPer[cur], asOf, FEED_NAME, now]);
    }
    await c.query("commit");
  } catch (e) {
    await c.query("rollback").catch(() => {});
    throw e;
  } finally {
    c.release();
  }
  await p.query(`insert into core.audit_log (app, actor, action, detail) values ('core','system','fx.refresh',$1)`, [JSON.stringify({ as_of: asOf, currencies: live.length, rejected })]).catch(() => {});
  const table: FxTable = (await stored(now))?.table ?? { base: "INR", inrPer, asOf, source: "live", basis: liveBasis(asOf) };
  writeFile(table);
  return table;
}

/** The Python analyses read this file; a failure to write it never stops a conversion. */
function writeFile(t: FxTable) {
  try {
    const file = fxFile(), tmp = `${file}.${process.pid}.tmp`;
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(tmp, JSON.stringify({ base: t.base, as_of: t.asOf, source: t.source, basis: t.basis, inr_per: t.inrPer }));
    fs.renameSync(tmp, file);
  } catch { /* the Python side falls back to its fixed table */ }
}

/**
 * Today's table. Reads the factory database, refreshes from the feed when the stored rates are more than a day old,
 * and falls back — stored rates up to a week old, then the fixed table — rather than fail.
 */
export async function fxTable(opts: { fetcher?: FxFetcher; now?: number; fresh?: boolean } = {}): Promise<FxTable> {
  const s = state(), now = opts.now ?? Date.now();
  if (mode() === "fixed" && !opts.fetcher) return (s.table = fixedTable());
  if (!opts.fresh && s.table && s.loadedAt != null && now - s.loadedAt < MEMORY_MS && now >= s.loadedAt) return s.table;
  let table: FxTable;
  try {
    const have = await stored(now);
    const due = !have || have.ageMs > DAY;
    const mayTry = (liveOn() || !!opts.fetcher) && (opts.fresh || s.lastAttempt == null || now - s.lastAttempt > RETRY_MS || now < s.lastAttempt);
    if (due && mayTry) {
      s.lastAttempt = now;
      try { table = await refresh(opts.fetcher ?? feed, now); }
      catch { table = have && have.ageMs < STALE_DAYS * DAY ? have.table : fixedTable(); }
    } else table = have && have.ageMs < STALE_DAYS * DAY ? have.table : fixedTable();
  } catch {
    table = fixedTable(); // the factory database is not reachable
  }
  s.table = table; s.loadedAt = now;
  return table;
}

/** The table last loaded in this process, or the fixed one — for code that cannot wait. Call fxTable() first where you can. */
export const fxTableNow = (): FxTable => state().table ?? fixedTable();
