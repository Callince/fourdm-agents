import "server-only";
import { sys, tx } from "@/server/db";
import { effectiveConfig } from "./config";
import { collect, collectionDue } from "./collect";
import { recompute } from "./run";

/**
 * Scheduler hooks (the lead wires tick(tenantId, kind) into src/server/scheduler.ts):
 *   minute   nothing
 *   hourly   compute the index once if this brand has never had one (so the page and Overview card load instantly)
 *   nightly  collect market visibility when the cadence says it's due (never automatically for the demo brand,
 *            whose visibility is synthetic), then recompute the index on the day's rollups and outcomes.
 */
export async function tick(tenantId: string, kind: "minute" | "hourly" | "nightly") {
  if (kind === "minute") return;
  if (kind === "hourly") {
    const has = await tx([tenantId], (q) => q.one(`select 1 from s2s_results where tenant_id = $1 limit 1`, [tenantId]));
    if (!has) await recompute(tenantId);
    return;
  }
  const cfg = await tx([tenantId], (q) => effectiveConfig(q, tenantId));
  if (!cfg.isDemo && (await collectionDue(tenantId, cfg.cadence))) {
    try {
      const r = await collect(tenantId, { kind: "scheduled" });
      if (r.status === "skipped" && r.plan.missing.length) {
        await sys(
          `insert into alerts (tenant_id, kind, severity, title, detail, link, dedupe_key) values ($1, 's2s_market', 'info', $2, $3, '/search-to-sale', 's2s:no_market_data')
           on conflict (tenant_id, dedupe_key) where resolved_at is null do nothing`,
          [tenantId, "Search-to-Sale is running on first-party data only", r.plan.missing[0]],
        ).catch(() => {});
      }
    } catch (e) {
      console.error("[s2s] collection failed", tenantId, (e as Error).message);
    }
  }
  await recompute(tenantId);
}
