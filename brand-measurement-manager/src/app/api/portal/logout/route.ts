import { publicRoute } from "@/server/http";
import { clearPortalCookie, portalSignOut, portalToken } from "@/server/portal";

export const POST = publicRoute(async () => {
  const t = await portalToken();
  if (t) await portalSignOut(t);
  await clearPortalCookie();
  return { ok: true };
});
