import { tenantRoute, body } from "@/server/http";
import { tx } from "@/server/db";
import { audit } from "@/server/audit";
import { CreateSyncZ } from "@/server/segments/schemas";
import { listDestinations, createDestination, eligibility } from "@/server/adsync/destinations";

export const GET = tenantRoute(async ({ auth }) => listDestinations(auth.tenantId));

/** Connect a segment to a platform. dryRun → just the consent/identifier eligibility counts. */
export const POST = tenantRoute(
  async ({ auth, req }) => {
    const input = await body(req, CreateSyncZ);
    if (input.dryRun) return eligibility(auth.tenantId, input.segmentId, input.platform);
    const r = await createDestination(auth.tenantId, input);
    await tx([auth.tenantId], (q) => audit(q, auth, auth.tenantId, "sync.connect", r.id, { segmentId: input.segmentId, platform: input.platform, schedule: input.schedule }));
    return r;
  },
  { min: "analyst" },
);
