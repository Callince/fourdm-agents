import { tenantRoute } from "@/server/http";
import { destinationRuns } from "@/server/adsync/destinations";

export const GET = tenantRoute<{ id: string }>(async ({ auth, params }) => destinationRuns(auth.tenantId, params.id));
