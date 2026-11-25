import { tenantRoute } from "@/server/http";
import { tx } from "@/server/db";
import { runRollup } from "@/server/rollup";
import { schedulerStatus } from "@/server/scheduler";
import { audit } from "@/server/audit";

export const GET = tenantRoute(async ({ auth }) => {
  const d = await tx([auth.tenantId], async (q) => ({
    runs: await q.q(`select id, kind, status, started_at, finished_at, events_processed, duration_ms, error from rollup_runs where tenant_id = $1 order by started_at desc limit 15`, [auth.tenantId]),
    counts: await q.one(`select (select count(*) from session_rollup where tenant_id = $1)::int sessions, (select count(*) from visitor_features where tenant_id = $1)::int visitors,
                               (select count(*) from event_rollup where tenant_id = $1)::int rollup_rows`, [auth.tenantId]),
  }));
  return { ...d, scheduler: schedulerStatus() };
});

export const POST = tenantRoute(async ({ auth }) => {
  const r = await runRollup(auth.tenantId, "manual");
  await tx([auth.tenantId], (q) => audit(q, auth, auth.tenantId, "pipeline.rollup_manual", "rollup", r));
  return r;
}, { min: "analyst" });
