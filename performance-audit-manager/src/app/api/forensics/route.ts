import { tenantRoute, query } from "@/server/http";
import { activeCampaign } from "@/server/campaigns";
import { forensicsFor } from "@/server/forensics";

/** GET /api/forensics?c=<audit> — the headline score, the index table and the ranked campaigns with their verdicts. */
export const GET = tenantRoute(async ({ auth, req }) => forensicsFor(auth.tenantId, await activeCampaign(auth.tenantId, query(req).c)));
