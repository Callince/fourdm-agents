import { tenantRoute } from "@/server/http";
import { windsorAccounts } from "@/server/windsor";

export const GET = tenantRoute(async ({ auth }) => windsorAccounts(auth.tenantId), { min: "admin" });
