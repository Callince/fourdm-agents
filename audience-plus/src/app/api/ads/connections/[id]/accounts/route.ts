import { tenantRoute, upstream } from "@/server/http";
import { discoverAccounts } from "@/server/oauth";

export const GET = tenantRoute<{ id: string }>(async ({ auth, params }) => {
  try {
    return { accounts: await discoverAccounts(auth.tenantId, params.id) };
  } catch (e) {
    throw upstream((e as Error).message);
  }
}, { min: "admin" });
