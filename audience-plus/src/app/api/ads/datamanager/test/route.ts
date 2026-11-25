import { tenantRoute } from "@/server/http";
import { tx } from "@/server/db";
import { audit } from "@/server/audit";
import { dmStatus, testDataManager } from "@/server/adsync/google-dm";

/**
 * The connection test: a `validateOnly: true` ingest of two synthetic hashed members. Real
 * end-to-end (key → API enabled → account access → audience id → terms), stores nothing,
 * costs nothing, and reports exactly what Google said.
 */
export const POST = tenantRoute(async ({ auth }) => {
  const r = await testDataManager(auth.tenantId);
  await tx([auth.tenantId], (q) => audit(q, auth, auth.tenantId, "ads.google_data_manager.test", "google_data_manager", { ok: r.ok }));
  return { ...r, status: await dmStatus(auth.tenantId) };
}, { min: "admin" });
