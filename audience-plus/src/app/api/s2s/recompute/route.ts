import { tenantRoute } from "@/server/http";
import { latest, recompute } from "@/server/s2s/run";

/** POST /api/s2s/recompute — rerun the engine on the current rollups, outcomes and visibility rows. */
export const POST = tenantRoute(async ({ auth }) => {
  const p = await recompute(auth.tenantId);
  const cur = await latest(auth.tenantId);
  return { ok: true, computedAt: p.computedAt, ms: p.timing.ms, index: p.headline.index, payload: cur };
}, { min: "analyst" });
