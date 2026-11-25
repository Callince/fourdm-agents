import { tenantRoute } from "@/server/http";
import { audienceFields } from "@/server/segments/overview";

export const GET = tenantRoute(async ({ auth }) => audienceFields(auth.tenantId));
