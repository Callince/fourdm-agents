import "server-only";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { Pool as PoolT, PoolClient } from "pg";
import { CORE_SCHEMA } from "./core-schema";

/**
 * The one Brand Record (schema `core` on the factory's Postgres).
 *
 * Each app copies its own agencies, users and brands in — the app reads its own store, so nothing outside the app
 * opens its data folder. The apps keep their own tables; the *_links tables join them to the one record.
 *
 *   - Agencies merge on their name.            - Users merge on their email.
 *   - Brands merge on their website.           - Demo brands merge on their name.
 *   - Any other two brands in one agency with the same name are listed as a pair for a person to decide.
 */

export type AppSys = <T = Record<string, unknown>>(sql: string, params?: unknown[]) => Promise<T[]>;

/** The factory database's address: DWF_DATABASE_URL, or the line of that name in ~/.config/fourdm/dwf-postgres.env. */
export function coreDatabaseUrl(): string {
  if (process.env.DWF_DATABASE_URL) return process.env.DWF_DATABASE_URL;
  const file = process.env.DWF_ENV_FILE || path.join(os.homedir(), ".config", "fourdm", "dwf-postgres.env");
  if (fs.existsSync(file)) {
    const m = fs.readFileSync(file, "utf8").match(/^DWF_DATABASE_URL=(.+)$/m);
    if (m) return m[1].trim();
  }
  throw new Error("The factory database is not configured: set DWF_DATABASE_URL or create ~/.config/fourdm/dwf-postgres.env");
}

const g = globalThis as unknown as { __dwfCorePool?: { url: string; pool: PoolT } };
export async function corePool(): Promise<PoolT> {
  const url = coreDatabaseUrl();
  if (g.__dwfCorePool?.url !== url) {
    const { Pool } = await import("pg");
    g.__dwfCorePool = { url, pool: new Pool({ connectionString: url, max: 4 }) };
  }
  return g.__dwfCorePool.pool;
}

export const normalizeDomain = (d: string | null | undefined) =>
  (d ?? "").trim().toLowerCase().replace(/^https?:\/\//, "").replace(/\/.*$/, "").replace(/^www\./, "") || null;
const nameKey = (s: string) => s.trim().toLowerCase().replace(/\s+/g, " ");

export async function coreTx<T>(fn: (c: PoolClient) => Promise<T>): Promise<T> {
  const c = await (await corePool()).connect();
  try {
    await c.query("begin");
    // One copy at a time: two apps copying at once could each create the same brand.
    await c.query("select pg_advisory_xact_lock(hashtext('dwf.core.brand_record'))");
    const r = await fn(c);
    await c.query("commit");
    return r;
  } catch (e) {
    await c.query("rollback").catch(() => {});
    throw e;
  } finally {
    c.release();
  }
}

export const schemaSql = () => CORE_SCHEMA;

export type BrandPair = { a: { id: string; name: string; domain: string | null; apps: string[] }; b: { id: string; name: string; domain: string | null; apps: string[] }; reason: string };
export type SyncResult = {
  app: string;
  agencies: number; users: number; brands: number;
  brandsCreated: number; brandsLinkedToExisting: number;
  /** Pairs waiting for a person to decide. */
  pairs: BrandPair[];
};

type AppAgency = { id: string; name: string };
type AppUser = { id: string; agency_id: string; email: string; name: string; password_hash: string; role: string; last_login_at: string | null };
type AppTenant = { id: string; agency_id: string; name: string; slug: string; domain: string | null; is_demo: boolean; workspace: boolean };
type AppUserTenant = { user_id: string; tenant_id: string; role: string };

/** Copy one app's agencies, users and brands into the Brand Record. Safe to run again: it only adds and updates. */
export async function syncToCore(opts: { app: string; sys: AppSys; actor?: string }): Promise<SyncResult> {
  const { app, sys } = opts;
  if (!/^[a-z][a-z0-9-]{1,40}$/.test(app)) throw new Error("app must be a short lower-case name");
  const agencies = await sys<AppAgency>(`select id, name from agencies`);
  const users = await sys<AppUser>(`select id, agency_id, email, name, password_hash, role, last_login_at from users`);
  const tenants = (await sys<AppTenant>(`select id, agency_id, name, slug, domain, is_demo, coalesce(settings->>'workspace', '') = 'true' as workspace from tenants`)).filter((t) => !t.workspace);
  const userTenants = await sys<AppUserTenant>(`select user_id, tenant_id, role from user_tenants`);

  return coreTx(async (c) => {
    await c.query(schemaSql());
    const one = async <T>(sql: string, params: unknown[]) => ((await c.query(sql, params)).rows[0] as T | undefined) ?? null;

    const agencyOf = new Map<string, string>();
    for (const a of agencies) {
      const row = await one<{ id: string }>(
        `insert into core.agencies (name, name_key) values ($1, $2) on conflict (name_key) do update set name_key = excluded.name_key returning id`, [a.name.trim(), nameKey(a.name)]);
      agencyOf.set(a.id, row!.id);
      await c.query(`insert into core.agency_links (app, app_agency_id, agency_id) values ($1,$2,$3) on conflict (app, app_agency_id) do update set agency_id = excluded.agency_id`, [app, a.id, row!.id]);
    }

    const userOf = new Map<string, string>();
    for (const u of users) {
      const agencyId = agencyOf.get(u.agency_id);
      if (!agencyId) continue;
      // A person already in the record keeps their agency and role; a new app only adds its link.
      const row = await one<{ id: string }>(
        `insert into core.users (agency_id, email, name, role) values ($1, $2, $3, $4) on conflict (email) do update set email = excluded.email returning id`,
        [agencyId, u.email.trim().toLowerCase(), u.name, u.role]);
      userOf.set(u.id, row!.id);
      await c.query(
        `insert into core.user_links (app, app_user_id, user_id, password_hash, app_role, last_login_at) values ($1,$2,$3,$4,$5,$6)
         on conflict (app, app_user_id) do update set user_id = excluded.user_id, password_hash = excluded.password_hash, app_role = excluded.app_role, last_login_at = excluded.last_login_at`,
        [app, u.id, row!.id, u.password_hash, u.role, u.last_login_at]);
    }

    const brandOf = new Map<string, string>();
    let created = 0, linked = 0;
    for (const t of tenants) {
      const agencyId = agencyOf.get(t.agency_id);
      if (!agencyId) continue;
      const domain = normalizeDomain(t.domain);
      let brandId = (await one<{ brand_id: string }>(`select brand_id from core.brand_links where app = $1 and app_tenant_id = $2`, [app, t.id]))?.brand_id ?? null;
      if (!brandId) {
        const hit = t.is_demo
          ? await one<{ id: string }>(`select id from core.brands where agency_id = $1 and is_demo and lower(name) = lower($2)`, [agencyId, t.name.trim()])
          : domain
            ? await one<{ id: string }>(`select id from core.brands where agency_id = $1 and not is_demo and domain = $2`, [agencyId, domain])
            : null;
        if (hit) { brandId = hit.id; linked++; }
        else {
          brandId = (await one<{ id: string }>(`insert into core.brands (agency_id, name, domain, is_demo) values ($1,$2,$3,$4) returning id`, [agencyId, t.name.trim(), domain, t.is_demo]))!.id;
          created++;
        }
      }
      brandOf.set(t.id, brandId);
      await c.query(
        `insert into core.brand_links (app, app_tenant_id, brand_id, app_name, app_slug, app_domain) values ($1,$2,$3,$4,$5,$6)
         on conflict (app, app_tenant_id) do update set app_name = excluded.app_name, app_slug = excluded.app_slug, app_domain = excluded.app_domain`,
        [app, t.id, brandId, t.name.trim(), t.slug, domain]);
    }

    for (const ut of userTenants) {
      const userId = userOf.get(ut.user_id), brandId = brandOf.get(ut.tenant_id);
      if (userId && brandId) await c.query(`insert into core.user_brands (user_id, brand_id, role) values ($1,$2,$3) on conflict (user_id, brand_id) do nothing`, [userId, brandId, ut.role]);
    }

    // Same agency, same name, not demo, different record: a person decides.
    await c.query(
      `insert into core.brand_pairs (brand_a, brand_b, reason)
       select least(a.id, b.id), greatest(a.id, b.id), 'same name, no shared website'
         from core.brands a join core.brands b on a.agency_id = b.agency_id and a.id < b.id
          and lower(regexp_replace(trim(a.name), '\\s+', ' ', 'g')) = lower(regexp_replace(trim(b.name), '\\s+', ' ', 'g'))
        where not a.is_demo and not b.is_demo
       on conflict do nothing`);
    await c.query(`insert into core.audit_log (app, actor, action, detail) values ($1,$2,'brand_record.sync',$3)`,
      [app, opts.actor ?? null, JSON.stringify({ agencies: agencies.length, users: users.length, brands: tenants.length, created, linked })]);
    return { app, agencies: agencies.length, users: users.length, brands: tenants.length, brandsCreated: created, brandsLinkedToExisting: linked, pairs: await openPairs(c) };
  });
}

/** Open pairs; with an agency given (the app's own agency id), only that agency's. */
async function openPairs(c: PoolClient, scope?: { app: string; appAgencyId: string }): Promise<BrandPair[]> {
  const side = (x: string) => `jsonb_build_object('id', ${x}.id, 'name', ${x}.name, 'domain', ${x}.domain, 'apps', (select coalesce(jsonb_agg(distinct l.app), '[]'::jsonb) from core.brand_links l where l.brand_id = ${x}.id))`;
  return (await c.query(
    `select ${side("a")} as a, ${side("b")} as b, p.reason from core.brand_pairs p join core.brands a on a.id = p.brand_a join core.brands b on b.id = p.brand_b
      where p.decision is null
        and ($1::text is null or a.agency_id = (select agency_id from core.agency_links where app = $1 and app_agency_id = $2::uuid))
      order by a.name, a.id`, [scope?.app ?? null, scope?.appAgencyId ?? null])).rows as BrandPair[];
}

/** Pairs waiting for a decision. */
export async function listBrandPairs(scope?: { app: string; appAgencyId: string }): Promise<BrandPair[]> {
  return coreTx(async (c) => { await c.query(schemaSql()); return openPairs(c, scope); });
}

/**
 * Record a person's decision on a pair. "merge" keeps the first brand, moves the second one's app links and people
 * to it and removes the second; "separate" keeps both and stops the pair being listed.
 */
export async function decideBrandPair(input: { a: string; b: string; decision: "merge" | "separate"; actor: string; app: string; appAgencyId?: string }) {
  const [lo, hi] = input.a < input.b ? [input.a, input.b] : [input.b, input.a];
  return coreTx(async (c) => {
    const p = (await c.query(`select decision from core.brand_pairs where brand_a = $1 and brand_b = $2 for update`, [lo, hi])).rows[0] as { decision: string | null } | undefined;
    if (!p) throw new Error("That pair is not listed");
    if (input.appAgencyId) {
      const mine = (await c.query(
        `select count(*)::int n from core.brands where id in ($1,$2) and agency_id = (select agency_id from core.agency_links where app = $3 and app_agency_id = $4::uuid)`,
        [lo, hi, input.app, input.appAgencyId])).rows[0] as { n: number };
      if (mine.n !== 2) throw new Error("That pair belongs to another agency");
    }
    if (p.decision) throw new Error(`That pair was already decided: ${p.decision}`);
    if (input.decision === "separate") {
      await c.query(`update core.brand_pairs set decision = 'separate', decided_by = $3, decided_at = now() where brand_a = $1 and brand_b = $2`, [lo, hi, input.actor]);
    } else {
      const keep = input.a, drop = input.b;
      await c.query(`update core.brand_links set brand_id = $1 where brand_id = $2`, [keep, drop]);
      await c.query(`insert into core.user_brands (user_id, brand_id, role) select user_id, $1, role from core.user_brands where brand_id = $2 on conflict do nothing`, [keep, drop]);
      await c.query(`update core.brands k set domain = coalesce(k.domain, d.domain) from core.brands d where k.id = $1 and d.id = $2`, [keep, drop]).catch(() => {});
      await c.query(`delete from core.brands where id = $1`, [drop]); // its pair rows and remaining rows go with it
    }
    await c.query(`insert into core.audit_log (app, actor, action, detail) values ($1,$2,'brand_record.pair',$3)`, [input.app, input.actor, JSON.stringify({ a: input.a, b: input.b, decision: input.decision })]);
    return { ok: true };
  });
}

export type BrandRow = { id: string; name: string; domain: string | null; isDemo: boolean; links: { app: string; name: string }[] };

/** The brands of one agency (named by the app's own agency id), each with its name in every app. */
export async function listBrands(scope: { app: string; appAgencyId: string }): Promise<BrandRow[]> {
  return coreTx(async (c) => {
    await c.query(schemaSql());
    return (await c.query(
      `select b.id, b.name, b.domain, b.is_demo as "isDemo",
              coalesce((select jsonb_agg(jsonb_build_object('app', l.app, 'name', l.app_name) order by l.app, l.app_name) from core.brand_links l where l.brand_id = b.id), '[]'::jsonb) as links
         from core.brands b
        where b.agency_id = (select agency_id from core.agency_links where app = $1 and app_agency_id = $2::uuid)
        order by b.is_demo, lower(b.name)`, [scope.app, scope.appAgencyId])).rows as BrandRow[];
  });
}

/** Rename a brand in the record. The apps keep their own names; a later copy does not change this one back. */
export async function renameBrand(input: { brandId: string; name: string; actor: string; app: string; appAgencyId: string }) {
  const name = input.name.trim().replace(/\s+/g, " ");
  if (name.length < 2 || name.length > 120) throw new Error("A brand name is 2 to 120 characters");
  return coreTx(async (c) => {
    const row = (await c.query(
      `update core.brands b set name = $1 where b.id = $2
          and b.agency_id = (select agency_id from core.agency_links where app = $3 and app_agency_id = $4::uuid)
          and (select name from core.brands where id = $2) is distinct from $1
        returning (select name from core.brands where id = $2) as was`, [name, input.brandId, input.app, input.appAgencyId])).rows[0] as { was: string } | undefined;
    if (!row) {
      const exists = (await c.query(`select name from core.brands b where b.id = $1 and b.agency_id = (select agency_id from core.agency_links where app = $2 and app_agency_id = $3::uuid)`, [input.brandId, input.app, input.appAgencyId])).rows[0] as { name: string } | undefined;
      if (!exists) throw new Error("That brand is not in this agency's record");
      return { ok: true, name: exists.name, changed: false };
    }
    await c.query(`insert into core.audit_log (app, actor, action, detail) values ($1,$2,'brand_record.rename',$3)`, [input.app, input.actor, JSON.stringify({ brand: input.brandId, to: name })]);
    return { ok: true, name, changed: true };
  });
}
