import { tenantRoute } from "@/server/http";
import { getInsights } from "@/server/firstparty/insights";

export const GET = tenantRoute(async ({ auth }) => getInsights(auth.tenantId));
