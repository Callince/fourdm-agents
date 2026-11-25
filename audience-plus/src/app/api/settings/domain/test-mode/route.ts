import { invalidateIngestCache } from "@/server/ingest/tenant";
import { tenantRoute } from "@/server/http";
import { tx } from "@/server/db";
import { audit } from "@/server/audit";

/** Explicit, visible opt-in to continue setup before DNS is verified (tracking works only on this app's demo site). */
export const POST = tenantRoute(async ({ auth }) => {
  await tx([auth.tenantId], async (q) => {
    await q.q(`update tenants set settings = settings || '{"test_mode": true}'::jsonb where id = $1`, [auth.tenantId]);
    await audit(q, auth, auth.tenantId, "settings.test_mode_on", "domain");
  });
  invalidateIngestCache(auth.tenantId);
  return { ok: true };
}, { min: "admin" });
