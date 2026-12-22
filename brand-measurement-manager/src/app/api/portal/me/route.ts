import { publicRoute } from "@/server/http";
import { clearPortalCookie, requireClient } from "@/server/portal";

/** The signed-in client and the brands ticked for them. An ended session's cookie is cleared, so nobody is sent back here for it. */
export const GET = publicRoute(async () => {
  const c = await requireClient().catch(async (e) => { await clearPortalCookie(); throw e; });
  return { client: { name: c.name, email: c.email }, brands: c.brands };
});
