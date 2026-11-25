import "server-only";
import { sys, sysOne, sysTx } from "@/server/db";
import { CATEGORIES, type CategoryKey } from "./catalog";
import { recentPeriods } from "./metrics";
import { cohortId, contributorId } from "./secret";
import { computeContributions } from "./service";
import { seedDemoPeers } from "./demo";

export { seedDemoPeers, clearDemoPeers } from "./demo";
export { computeContributions, deleteContributions } from "./service";

type Kind = "minute" | "hourly" | "nightly";

/**
 * Scheduler hook, per tenant. Nightly: recompute this tenant's contribution rows if it has opted
 * in (idempotent — the last 3 periods are replaced), or make sure it has none if it has not.
 */
export async function tick(tenantId: string, kind: Kind) {
  if (kind !== "nightly") return { skipped: true as const };
  return computeContributions(tenantId);
}

/**
 * System-wide pass, once per nightly run (after every tenant's tick):
 *  1. applies AUDIENCE_BENCH_K (k can be raised, never below 3);
 *  2. integrity sweep — deletes any non-synthetic row whose (pseudonym, category, demo flag) no longer
 *     matches an opted-in tenant (belt and braces behind opt-out, category change, tenant deletion,
 *     key rotation, or a failed delete);
 *  3. retention — drops periods older than 13 months;
 *  4. rewrites the bench_aggregates snapshot (global pools, ops view of which categories are unlocked).
 */
export async function recomputeAggregates(opts: { now?: Date } = {}) {
  const envK = Number(process.env.AUDIENCE_BENCH_K);
  if (Number.isInteger(envK) && envK >= 3) await sys(`update bench_config set k = $1, updated_at = now() where id and k <> $1`, [envK]);

  const tenants = await sys<{ id: string; agency_id: string; is_demo: boolean; category: string | null }>(
    `select id, agency_id, is_demo, settings #>> '{benchmarks,category}' category from tenants
      where coalesce((settings #>> '{benchmarks,optIn}')::boolean, false)`,
  );
  const valid = tenants
    .filter((t) => CATEGORIES.some((c) => c.key === t.category))
    .map((t) => ({ contributor: contributorId(t.id), cohort: cohortId(t.agency_id), category: t.category, demo: t.is_demo }));
  const oldest = recentPeriods(opts.now ?? new Date(), 13).at(-1)!;

  return sysTx(async (q) => {
    const swept = await q.one<{ n: number }>(
      `with v as (select * from jsonb_to_recordset($1::jsonb) as x(contributor text, cohort text, category text, demo boolean)),
       d as (delete from bench_contributions c where not c.synthetic
               and not exists (select 1 from v where v.contributor = c.contributor and v.cohort = c.cohort and v.category = c.category and v.demo = c.demo)
             returning 1)
       select count(*)::int n from d`,
      [JSON.stringify(valid)],
    );
    const expired = await q.one<{ n: number }>(`with d as (delete from bench_contributions where period < $1::date returning 1) select count(*)::int n from d`, [oldest]);
    await q.q(`delete from bench_aggregates`);
    await q.q(
      `insert into bench_aggregates (category, demo_pool, metric, period, contributors, eligible, pooled_n, published, reason, p25, p50, p75)
       select c.category, c.demo, p.metric, p.period, p.contributors, p.eligible, p.pooled_n, p.published, p.reason, p.p25, p.p50, p.p75
         from (select distinct category, demo from bench_contributions) c
         cross join lateral bench_pool(c.category, c.demo, null, null) p`,
    );
    const s = await q.one<{ pools: number; published: number; locked: number }>(
      `select count(distinct (category, demo_pool))::int pools, count(*) filter (where published)::int published, count(*) filter (where not published)::int locked from bench_aggregates`,
    );
    return { optedIn: valid.length, swept: swept?.n ?? 0, expired: expired?.n ?? 0, pools: s?.pools ?? 0, publishedAggregates: s?.published ?? 0, lockedAggregates: s?.locked ?? 0 };
  });
}

/**
 * Convenience for the demo seed: opt a demo tenant in, seed the synthetic peer pool and compute its
 * own contributions. Refuses non-demo tenants. (Equivalent to setting settings.benchmarks yourself,
 * then seedDemoPeers(category) and tick(tenantId, "nightly").)
 */
export async function enableDemoBenchmarks(tenantId: string, category: CategoryKey = "auto_2w_ev") {
  const t = await sysOne<{ is_demo: boolean }>(`select is_demo from tenants where id = $1`, [tenantId]);
  if (!t?.is_demo) throw new Error("enableDemoBenchmarks is only for demo tenants");
  const settings = { optIn: true, category, optedInBy: "demo seed", optedInAt: new Date().toISOString() };
  await sys(`update tenants set settings = jsonb_set(coalesce(settings, '{}'::jsonb), '{benchmarks}', $2::jsonb) where id = $1`, [tenantId, JSON.stringify(settings)]);
  const peers = await seedDemoPeers(category);
  const own = await computeContributions(tenantId);
  return { settings, peers, own };
}
