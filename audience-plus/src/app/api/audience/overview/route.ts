import { tenantRoute } from "@/server/http";
import { audienceOverview } from "@/server/segments/overview";

export const GET = tenantRoute(async ({ auth }) => audienceOverview(auth.tenantId));
