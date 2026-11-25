import { tenantRoute, bad, unprocessable } from "@/server/http";
import { startUrl } from "@/server/oauth";

/** Returns the Google/Facebook sign-in URL for this brand (open it, or copy it into a private window). */
export const POST = tenantRoute<{ provider: string }>(async ({ req, auth, params }) => {
  if (params.provider !== "google" && params.provider !== "meta") throw bad("Unknown provider");
  const origin = req.headers.get("origin") || req.nextUrl.origin;
  try {
    return { url: await startUrl(params.provider, auth.tenantId, auth.userId, origin), expiresInMinutes: 15 };
  } catch (e) {
    throw unprocessable((e as Error).message);
  }
}, { min: "admin" });
