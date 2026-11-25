import { tenantRoute } from "@/server/http";
import { firstPartyStatus } from "@/server/firstparty/queries";

export const GET = tenantRoute(async ({ auth }) => firstPartyStatus(auth.tenantId));
