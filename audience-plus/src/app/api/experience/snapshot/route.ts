import { tenantRoute, query, bad, clientIp } from "@/server/http";
import { tx } from "@/server/db";
import { audit } from "@/server/audit";
import { latestSnapshot } from "@/server/behaviour/replay";

/** GET /api/experience/snapshot?path&bp — page structure from the latest recording, for the heatmap backdrop. */
export const GET = tenantRoute(async ({ auth, req }) => {
  const qs = query(req);
  if (!qs.path || qs.path.length > 200) throw bad("Pick a page");
  const bp = ["mobile", "tablet", "desktop"].includes(qs.bp) ? qs.bp : "desktop";
  return tx([auth.tenantId], async (q) => {
    const s = await latestSnapshot(q, auth.tenantId, qs.path, bp);
    if (s) await audit(q, auth, auth.tenantId, "experience.snapshot_view", s.sessionId, { path: qs.path, bp }, clientIp(req));
    return { snapshot: s ? { events: s.events } : null };
  });
}, { min: "analyst" });
