import "server-only";
import fs from "node:fs";
import path from "node:path";
import type { Pool as PoolT, PoolClient } from "pg";

/**
 * Database access.
 *
 * Two drivers behind one interface:
 *  - DATABASE_URL set  → a real Postgres (Timescale-capable) through `pg`.
 *  - otherwise         → embedded Postgres 18 (PGlite) persisted under ./data/pg, running on its OWN THREAD
 *                        (workers/db-worker.mjs). A statement is sent to that thread and awaited, so however long
 *                        a query, a vacuum or the replay after a restart takes, this thread keeps answering pages.
 *
 * Two entry points, and only two:
 *  - sys()        superuser, bypasses RLS. Auth, tenant creation, schedulers' tenant lists.
 *  - tx(ids, fn)  runs fn as role app_user inside a transaction with app.tenant_ids set,
 *                 so every tenant table is filtered by row-level security at the query layer.
 *
 * Never hold a tx() open across a network call (LLM, ad platform): PGlite serializes
 * transactions, so a slow call inside one stalls every other request.
 */

export type Row = Record<string, unknown>;
export interface Q {
  q<T = Row>(sql: string, params?: unknown[]): Promise<T[]>;
  one<T = Row>(sql: string, params?: unknown[]): Promise<T | null>;
}

export const DATA_DIR = process.env.PAM_DATA_DIR || path.join(process.cwd(), "data");

type Call = (op: "query" | "exec" | "begin" | "tquery" | "end", payload: Record<string, unknown>) => Promise<Row[]>;
type Driver =
  | { kind: "pglite"; call: Call }
  | { kind: "pg"; pool: PoolT };

/** Start the database thread and wait until the store is open and the schema applied. */
async function startWorker(dir: string, schema: string): Promise<Call> {
  const { Worker } = await import("node:worker_threads");
  const file = path.join(process.cwd(), "workers", "db-worker.mjs");
  const worker = new Worker(file, { workerData: { dir, schema } });
  const waiting = new Map<number, { res: (rows: Row[]) => void; rej: (e: Error) => void }>();
  let seq = 0;
  let dead: Error | null = null;
  const toError = (e: Record<string, string> | undefined) => Object.assign(new Error(e?.message ?? "database error"), e ?? {});
  const fail = (e: Error) => {
    dead = e;
    for (const w of waiting.values()) w.rej(e);
    waiting.clear();
    // The next statement opens a fresh database thread.
    g.__pamDb = undefined;
  };
  await new Promise<void>((res, rej) => {
    worker.once("message", (m: { ready?: boolean; error?: Record<string, string> }) => (m.ready ? res() : rej(toError(m.error))));
    worker.once("error", rej);
    worker.once("exit", (code) => rej(new Error(`the database thread stopped while opening (code ${code})`)));
  });
  worker.on("message", (m: { id: number; ok: boolean; rows?: Row[]; error?: Record<string, string> }) => {
    const w = waiting.get(m.id);
    if (!w) return;
    waiting.delete(m.id);
    if (!waiting.size) worker.unref();
    if (m.ok) w.res(m.rows ?? []);
    else w.rej(toError(m.error));
  });
  worker.on("error", (e) => { console.error("[db] the database thread failed:", e.message); fail(e); });
  worker.on("exit", (code) => { if (!dead) { console.error(`[db] the database thread stopped (code ${code}); it is reopened on the next statement`); fail(new Error("The database thread stopped; try again.")); } });
  worker.unref();
  return (op, payload) =>
    new Promise<Row[]>((res, rej) => {
      if (dead) return rej(dead);
      const id = ++seq;
      // The thread keeps the process alive only while an answer is awaited.
      if (!waiting.size) worker.ref();
      waiting.set(id, { res, rej });
      worker.postMessage({ id, op, ...payload });
    });
}
let txSeq = 0;

const g = globalThis as unknown as { __pamDb?: Promise<Driver> };

async function open(): Promise<Driver> {
  // Core schema first, then each module's own file (src/server/schema/*.sql), alphabetically.
  const dir = path.join(process.cwd(), "src/server/schema");
  const extra = fs.existsSync(dir) ? fs.readdirSync(dir).filter((f) => f.endsWith(".sql")).sort().map((f) => fs.readFileSync(path.join(dir, f), "utf8")) : [];
  const schema = [fs.readFileSync(path.join(process.cwd(), "src/server/schema.sql"), "utf8"), ...extra].join("\n;\n");
  if (process.env.DATABASE_URL) {
    const { Pool } = await import("pg");
    const pool = new Pool({ connectionString: process.env.DATABASE_URL, max: 10 });
    await pool.query(schema);
    return { kind: "pg", pool };
  }
  fs.mkdirSync(DATA_DIR, { recursive: true });
  return { kind: "pglite", call: await startWorker(path.join(DATA_DIR, "pg"), schema) };
}

export function driver(): Promise<Driver> {
  if (!g.__pamDb) {
    g.__pamDb = open().catch((e) => {
      g.__pamDb = undefined;
      throw e;
    });
  }
  return g.__pamDb;
}

function mkQ(run: (sql: string, params?: unknown[]) => Promise<Row[]>): Q {
  return {
    q: async <T = Row>(sql: string, params?: unknown[]) => (await run(sql, params)) as T[],
    one: async <T = Row>(sql: string, params?: unknown[]) => ((await run(sql, params))[0] as T) ?? null,
  };
}

/** A transaction on the database thread: opened with its setup statements, committed when fn returns, rolled back when it throws. */
async function workerTx<T>(call: Call, setup: [string, unknown[]?][], fn: (q: Q) => Promise<T>): Promise<T> {
  const tx = ++txSeq;
  await call("begin", { tx, setup });
  let r: T;
  try {
    r = await fn(mkQ((sql, params) => call("tquery", { tx, sql, params })));
  } catch (e) {
    await call("end", { tx, commit: false }).catch(() => {});
    throw e;
  }
  await call("end", { tx, commit: true });
  return r;
}

/** Superuser query — bypasses RLS. Keep to auth/bootstrap/system code. */
export async function sys<T = Row>(sql: string, params?: unknown[]): Promise<T[]> {
  const d = await driver();
  if (d.kind === "pg") return (await d.pool.query(sql, params as unknown[])).rows as T[];
  return (await d.call("query", { sql, params })) as T[];
}
export async function sysOne<T = Row>(sql: string, params?: unknown[]): Promise<T | null> {
  return ((await sys<T>(sql, params))[0] as T) ?? null;
}

/**
 * Refresh the planner's statistics for tables that were just filled. This database has no background worker doing it,
 * so after a large load the planner still believes a table holds a few hundred rows and joins it row by row — a real
 * account's dashboard took 79 seconds for that reason and 0.6 after this. Cheap (well under a second per table).
 */
export const STAT_TABLES = { raw: ["ad_rows", "ga4_rows", "ga4_events", "gsc_rows", "ad_search_terms", "ad_keywords", "ad_impression_share", "ad_reach", "crm_leads"],
  canonical: ["dim_entity", "fact_daily", "fact_ga4_daily"], results: ["index_values", "cells", "agent_runs"] } as const;
export async function refreshStats(tables: readonly string[], onError?: (msg: string) => void) {
  for (const t of tables) {
    if (!/^[a-z_0-9]+$/.test(t)) continue;
    await sys(`analyze ${t}`).catch((e) => onError?.(`Statistics for ${t} could not be refreshed: ${(e as Error).message}`));
  }
}

/** Superuser transaction (bootstrap, seeding). */
export async function sysTx<T>(fn: (q: Q) => Promise<T>): Promise<T> {
  const d = await driver();
  if (d.kind === "pglite") return workerTx(d.call, [], fn);
  const c = await d.pool.connect();
  try {
    await c.query("begin");
    const r = await fn(mkQ(async (s, p) => (await c.query(s, p as unknown[])).rows));
    await c.query("commit");
    return r;
  } catch (e) {
    await c.query("rollback").catch(() => {});
    throw e;
  } finally {
    c.release();
  }
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Tenant-scoped transaction under RLS. tenantIds is the authorized list for this request. */
export async function tx<T>(tenantIds: string[], fn: (q: Q) => Promise<T>): Promise<T> {
  const ids = tenantIds.filter((t) => UUID.test(t));
  const setting = `{${ids.join(",")}}`;
  const d = await driver();
  if (d.kind === "pglite") return workerTx(d.call, [["set local role app_user"], ["select set_config('app.tenant_ids', $1, true)", [setting]]], fn);
  const c: PoolClient = await d.pool.connect();
  try {
    await c.query("begin");
    await c.query("set local role app_user");
    await c.query("select set_config('app.tenant_ids', $1, true)", [setting]);
    const r = await fn(mkQ(async (s, p) => (await c.query(s, p as unknown[])).rows));
    await c.query("commit");
    return r;
  } catch (e) {
    await c.query("rollback").catch(() => {});
    throw e;
  } finally {
    c.release();
  }
}

/** Create monthly partitions of event_raw covering [from, to]. Superuser DDL. */
export async function ensurePartitions(from: Date, to: Date) {
  const start = new Date(Date.UTC(from.getUTCFullYear(), from.getUTCMonth(), 1));
  const end = new Date(Date.UTC(to.getUTCFullYear(), to.getUTCMonth(), 1));
  const existing = new Set(
    (await sys<{ relname: string }>(
      `select c.relname from pg_inherits i join pg_class c on c.oid = i.inhrelid
       join pg_class p on p.oid = i.inhparent where p.relname = 'event_raw'`,
    )).map((r) => r.relname),
  );
  for (let d = start; d <= end; d = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 1))) {
    const name = `event_raw_${d.getUTCFullYear()}_${String(d.getUTCMonth() + 1).padStart(2, "0")}`;
    if (existing.has(name)) continue;
    const next = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 1));
    // Rows already sitting in the default partition for this range must move first.
    await sysTx(async (q) => {
      await q.q(`create temp table _mv on commit drop as select * from event_raw_default where ts >= $1 and ts < $2`, [d.toISOString(), next.toISOString()]);
      await q.q(`delete from event_raw_default where ts >= $1 and ts < $2`, [d.toISOString(), next.toISOString()]);
      await q.q(`create table if not exists ${name} partition of event_raw for values from ('${d.toISOString()}') to ('${next.toISOString()}')`);
      await q.q(`insert into event_raw select * from _mv`);
    });
  }
}
