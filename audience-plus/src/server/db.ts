import "server-only";
import fs from "node:fs";
import path from "node:path";
import type { PGlite as PGliteT } from "@electric-sql/pglite";
import type { Pool as PoolT, PoolClient } from "pg";

/**
 * Database access.
 *
 * Two drivers behind one interface:
 *  - DATABASE_URL set  → a real Postgres (Timescale-capable) through `pg`.
 *  - otherwise         → embedded Postgres 18 (PGlite) persisted under ./data/pg.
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

export const DATA_DIR = process.env.AUDIENCE_DATA_DIR || path.join(process.cwd(), "data");

type Driver =
  | { kind: "pglite"; db: PGliteT }
  | { kind: "pg"; pool: PoolT };

const g = globalThis as unknown as { __apDb?: Promise<Driver> };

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
  const { PGlite } = await import("@electric-sql/pglite");
  const db = await PGlite.create(path.join(DATA_DIR, "pg"));
  await db.exec(schema);
  return { kind: "pglite", db };
}

export function driver(): Promise<Driver> {
  if (!g.__apDb) {
    g.__apDb = open().catch((e) => {
      g.__apDb = undefined;
      throw e;
    });
  }
  return g.__apDb;
}

function mkQ(run: (sql: string, params?: unknown[]) => Promise<Row[]>): Q {
  return {
    q: async <T = Row>(sql: string, params?: unknown[]) => (await run(sql, params)) as T[],
    one: async <T = Row>(sql: string, params?: unknown[]) => ((await run(sql, params))[0] as T) ?? null,
  };
}

/** Superuser query — bypasses RLS. Keep to auth/bootstrap/system code. */
export async function sys<T = Row>(sql: string, params?: unknown[]): Promise<T[]> {
  const d = await driver();
  if (d.kind === "pg") return (await d.pool.query(sql, params as unknown[])).rows as T[];
  return (await d.db.query(sql, params)).rows as T[];
}
export async function sysOne<T = Row>(sql: string, params?: unknown[]): Promise<T | null> {
  return ((await sys<T>(sql, params))[0] as T) ?? null;
}

/** Superuser transaction (bootstrap, seeding). */
export async function sysTx<T>(fn: (q: Q) => Promise<T>): Promise<T> {
  const d = await driver();
  if (d.kind === "pglite") {
    return d.db.transaction(async (t) => fn(mkQ(async (s, p) => (await t.query(s, p)).rows as Row[])));
  }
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
  if (d.kind === "pglite") {
    return d.db.transaction(async (t) => {
      await t.exec("set local role app_user");
      await t.query("select set_config('app.tenant_ids', $1, true)", [setting]);
      return fn(mkQ(async (s, p) => (await t.query(s, p)).rows as Row[]));
    });
  }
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
