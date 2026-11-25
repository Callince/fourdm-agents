import { tenantRoute } from "@/server/http";
import { latestOrCompute } from "@/server/s2s/run";
import { collectionState } from "@/server/s2s/background";

/** GET /api/s2s — the latest Search-to-Sale read (computed on first use, then nightly or on demand). */
export const GET = tenantRoute(async ({ auth }) => {
  const { payload, fresh } = await latestOrCompute(auth.tenantId);
  return { ...payload, fresh, collecting: collectionState(auth.tenantId), role: auth.tenantRole ?? "viewer" };
});
