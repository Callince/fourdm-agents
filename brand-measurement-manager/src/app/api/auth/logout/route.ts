import { publicRoute } from "@/server/http";
import { destroySession, gatewayMode, getAuth } from "@/server/auth";
import { clearPortalCookie, portalSignOut, portalToken } from "@/server/portal";
export const POST = publicRoute(async () => {
  if ((await getAuth())?.role === "client_user") { // a client: end their portal session, back to the client sign-in
    await portalSignOut((await portalToken()) ?? "");
    await clearPortalCookie();
    return { ok: true, to: "/portal" };
  }
  await destroySession();
  // Behind the Apps Dashboard the sign-in is the dashboard's: the page also posts to the gateway's own sign-out (this
  // app never sees that cookie), then lands on this app's signed-out page, not the dashboard's sign-in.
  if (gatewayMode()) return { ok: true, signout: "/__dashboard/signout", to: "/signed-out" };
  return { ok: true };
});
