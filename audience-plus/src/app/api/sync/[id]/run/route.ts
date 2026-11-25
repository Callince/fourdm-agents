import { tenantRoute, ApiError } from "@/server/http";
import { tx } from "@/server/db";
import { audit } from "@/server/audit";
import { runSync } from "@/server/adsync/run";
import { PlatformError } from "@/server/adsync/http";

/** Run a sync now. Always returns the run outcome (status ok | warning | error | blocked) with its request log. */
export const POST = tenantRoute<{ id: string }>(
  async ({ auth, params }) => {
    try {
      const r = await runSync(auth.tenantId, params.id, { trigger: "manual" });
      await tx([auth.tenantId], (q) => audit(q, auth, auth.tenantId, "sync.run", params.id, { status: r.status, uploaded: r.uploaded, ...r.counts }));
      return r;
    } catch (e) {
      if (e instanceof PlatformError) throw new ApiError(e.status === 404 ? 404 : 409, e.status === 404 ? "not_found" : "sync_busy", e.message, e.hint);
      throw e;
    }
  },
  { min: "analyst" },
);
