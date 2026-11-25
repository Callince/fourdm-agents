import { tenantRoute } from "@/server/http";
import { overview } from "@/server/s2s/run";

/** GET /api/s2s/overview — tiny payload for the Overview hero card. */
export const GET = tenantRoute(async ({ auth }) => overview(auth.tenantId));
