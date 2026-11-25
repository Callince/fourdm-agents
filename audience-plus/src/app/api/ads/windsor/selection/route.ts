import { z } from "zod";
import { tenantRoute, body } from "@/server/http";
import { tx } from "@/server/db";
import { patchAds } from "@/server/ads";
import { audit } from "@/server/audit";

/** Brand scoping: exactly which Windsor accounts belong to this brand. Nothing else is ever pulled. */
export const PUT = tenantRoute(async ({ req, auth }) => {
  const v = await body(req, z.object({ google_ads: z.array(z.string().max(60)).max(50), facebook: z.array(z.string().max(60)).max(50) }));
  await patchAds(auth.tenantId, { windsor: { google_ads: v.google_ads, facebook: v.facebook } });
  await tx([auth.tenantId], (q) => audit(q, auth, auth.tenantId, "ads.windsor.accounts", "windsor", v));
  return { ok: true };
}, { min: "admin" });
