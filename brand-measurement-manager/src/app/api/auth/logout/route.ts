import { publicRoute } from "@/server/http";
import { destroySession, gatewayMode } from "@/server/auth";
export const POST = publicRoute(async ({ req }) => {
  await destroySession();
  // Behind the Apps Dashboard, signing out happens there: send the person to it (its host is this one less the app's label).
  const host = req.headers.get("x-forwarded-host");
  if (gatewayMode() && host) return { ok: true, to: `${req.headers.get("x-forwarded-proto") ?? "https"}://${host.split(".").slice(1).join(".")}/` };
  return { ok: true };
});
