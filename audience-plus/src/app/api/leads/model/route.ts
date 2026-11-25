import { tenantRoute } from "@/server/http";
import { tx } from "@/server/db";
import { DEFAULT_WEIGHTS, FEATURE_LABELS, normalizeWeights } from "@/server/leads/model";
import { MIN_OUTCOMES } from "@/server/leads/outcomes";

/** Current scoring model (or defaults), its metrics and version history. */
export const GET = tenantRoute(async ({ auth }) =>
  tx([auth.tenantId], async (q) => {
    const rows = await q.q<{ version: number; weights: unknown; trained_on: number; metrics: Record<string, unknown>; created_at: Date }>(
      `select version, weights, trained_on, metrics, created_at from scoring_models where tenant_id = $1 order by version desc limit 20`, [auth.tenantId]);
    const counts = await q.one<{ outcomes: number; won: number; since: number }>(
      `select count(*)::int outcomes, count(*) filter (where converted)::int won,
              count(*) filter (where recorded_at > coalesce((select max(created_at) from scoring_models where tenant_id = $1), 'epoch'))::int since
         from deal_outcomes where tenant_id = $1`, [auth.tenantId]);
    const cur = rows[0];
    return {
      current: cur ? { version: cur.version, weights: normalizeWeights(cur.weights), trainedOn: cur.trained_on, metrics: cur.metrics, createdAt: cur.created_at } : null,
      defaults: DEFAULT_WEIGHTS,
      labels: FEATURE_LABELS,
      minOutcomes: MIN_OUTCOMES,
      outcomes: counts?.outcomes ?? 0,
      won: counts?.won ?? 0,
      newSinceTraining: counts?.since ?? 0,
      history: rows.map((r) => ({ version: r.version, trainedOn: r.trained_on, auc: (r.metrics?.auc as number) ?? null, baselineAuc: (r.metrics?.baselineAuc as number) ?? null, trigger: r.metrics?.trigger ?? null, createdAt: r.created_at })),
      bands: [{ band: "hot", min: 75 }, { band: "warm", min: 55 }, { band: "cool", min: 35 }, { band: "cold", min: 0 }],
    };
  }),
);
