import "server-only";
import { createDb } from "@fourdm/core/db";

/**
 * Database access. The code is shared: it lives in @fourdm/core (../fourdm-core) and is set up here with this app's
 * names. Two entry points, and only two:
 *  - sys()        superuser, bypasses RLS. Auth, tenant creation, schedulers' tenant lists.
 *  - tx(ids, fn)  runs fn as role app_user inside a transaction with app.tenant_ids set,
 *                 so every tenant table is filtered by row-level security at the query layer.
 *
 * Never hold a tx() open across a network call (LLM, ad platform): the embedded store serializes
 * transactions, so a slow call inside one stalls every other request.
 */
export type { Row, Q } from "@fourdm/core/db";

export const { DATA_DIR, driver, sys, sysOne, sysTx, tx, refreshStats } = createDb({ envPrefix: "BMM", globalKey: "__bmmDb" });

/** Tables whose planner statistics are refreshed after a load (see refreshStats in @fourdm/core). */
export const STAT_TABLES = { raw: ["ad_rows", "ga4_rows", "ga4_events", "gsc_rows", "ad_search_terms", "ad_keywords", "ad_impression_share", "ad_reach", "crm_leads", "ad_demo", "ga4_demo", "seo_site_daily"],
  canonical: ["dim_entity", "fact_daily", "fact_ga4_daily"], results: ["index_values", "cells", "agent_runs"] } as const;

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
