import "server-only";
import { sys, sysOne } from "@/server/db";
import { CATEGORIES, METRICS, type CategoryKey } from "./catalog";
import { recentPeriods } from "./metrics";
import { syntheticId } from "./secret";

/**
 * Synthetic peer pool for the demo brand. Writes 9 contributors flagged demo = true, synthetic = true.
 * bench_pool() pools demo rows only for viewers whose tenants.is_demo = true, so these never reach
 * a real tenant's benchmarks (scripts/bench-test.mts checks that). The UI badges the view
 * "Demo peer pool (synthetic)".
 */

const PEERS = 9;
// Plausible centres / spreads for Indian dealer-network brands (illustrative, not market data).
const SHAPE: Record<string, [number, number]> = {
  lead_to_sale_rate: [0.31, 0.07],
  time_to_close_days: [13, 3.5],
  first_response_mins: [38, 14],
  sla_compliance: [0.68, 0.1],
  outcome_coverage: [0.55, 0.16],
  hot_close_rate: [0.5, 0.1],
  hot_cold_lift: [2.3, 0.6],
  engaged_session_rate: [0.64, 0.09],
  form_completion_rate: [0.6, 0.1],
  marketing_consent_rate: [0.56, 0.1],
  cost_per_sale: [14500, 4200],
  lost_share_price: [0.27, 0.06],
  lost_share_competitor: [0.21, 0.05],
  lost_share_no_response: [0.19, 0.06],
  lost_share_financing: [0.09, 0.03],
  lost_share_timing: [0.11, 0.04],
  lost_share_product: [0.1, 0.04],
};
// Fixed spread of standard scores; each metric uses its own rotation so peers differ per metric.
const Z = [-1.45, -0.95, -0.55, -0.22, 0, 0.28, 0.6, 0.98, 1.5];

export async function seedDemoPeers(category: CategoryKey = "auto_2w_ev", opts: { now?: Date } = {}) {
  if (!CATEGORIES.some((c) => c.key === category)) throw new Error(`Unknown benchmark category: ${category}`);
  const periods = recentPeriods(opts.now ?? new Date(), 3);
  const rows: { contributor: string; cohort: string; metric: string; period: string; value: number; n: number }[] = [];
  METRICS.forEach((m, mi) => {
    const [mu, sd] = SHAPE[m.key] ?? [1, 0.1];
    for (let i = 0; i < PEERS; i++) {
      periods.forEach((period, pi) => {
        const z = Z[(i * 4 + mi * 3 + pi) % PEERS];
        let v = mu + z * sd * (1 - pi * 0.05);
        if (m.unit === "ratio") v = Math.min(0.98, Math.max(0.01, v));
        else v = Math.max(m.unit === "multiple" ? 0.8 : 0.5, v);
        // Sample sizes vary by peer but no single peer dominates the pool.
        const n = Math.round((80 + ((i * 37 + mi * 11) % 9) * 35) * (m.key.startsWith("engaged") || m.key.startsWith("marketing") ? 25 : 1));
        rows.push({ contributor: syntheticId(`${category}:${i}`), cohort: syntheticId(`${category}:cohort:${i}`), metric: m.key, period, value: v, n });
      });
    }
  });
  await sys(
    `insert into bench_contributions (contributor, cohort, category, metric, period, value, n, demo, synthetic)
     select x.contributor, x.cohort, $1, x.metric, x.period::date, x.value, x.n, true, true
       from jsonb_to_recordset($2::jsonb) as x(contributor text, cohort text, metric text, period text, value float8, n int)
     on conflict (contributor, category, metric, period) do update set value = excluded.value, n = excluded.n, cohort = excluded.cohort,
       demo = true, synthetic = true, computed_at = now()`,
    [category, JSON.stringify(rows)],
  );
  const c = await sysOne<{ n: number }>(`select count(distinct contributor)::int n from bench_contributions where category = $1 and synthetic`, [category]);
  return { category, peers: c?.n ?? 0, rows: rows.length, periods };
}

/** Remove the synthetic peers (e.g. when resetting a demo). */
export async function clearDemoPeers(category?: CategoryKey) {
  const r = await sys<{ n: number }>(
    `with d as (delete from bench_contributions where synthetic and ($1::text is null or category = $1) returning 1) select count(*)::int n from d`,
    [category ?? null],
  );
  return r[0]?.n ?? 0;
}
