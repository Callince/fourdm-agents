import { publicRoute } from "@/server/http";
import { destroySession, gatewayMode } from "@/server/auth";
export const POST = publicRoute(async () => {
  await destroySession();
  // Behind the Apps Dashboard the sign-in is the dashboard's: the page also posts to the gateway's own sign-out (this
  // app never sees that cookie), then lands on this app's signed-out page, not the dashboard's sign-in.
  if (gatewayMode()) return { ok: true, signout: "/__dashboard/signout", to: "/signed-out" };
  return { ok: true };
});
