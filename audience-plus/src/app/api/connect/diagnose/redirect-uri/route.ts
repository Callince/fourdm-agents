import { z } from "zod";
import { body, tenantRoute } from "@/server/http";
import { diffRedirectUri } from "@/server/connect/diagnose";
import { redirectUri } from "@/server/oauth";

/**
 * POST /api/connect/diagnose/redirect-uri — compare what Audience+ sends with what the user
 * registered in the platform console, character by character, and hand back the value to paste.
 * Redirect URIs aren't secrets, but this is admin-only like the rest of the doctor.
 */
const Body = z.object({
  platform: z.enum(["google", "meta"]),
  registered: z.string().max(2000),
});

export const POST = tenantRoute(
  async ({ req }) => {
    const input = await body(req, Body);
    const origin = req.headers.get("origin") || req.nextUrl.origin;
    return diffRedirectUri(input.platform, redirectUri(origin, input.platform), input.registered);
  },
  { min: "admin" },
);
