import { z } from "zod";
import { tenantRoute, body } from "@/server/http";
import { tx } from "@/server/db";
import { patchAds } from "@/server/ads";
import { audit } from "@/server/audit";

/**
 * Which GA4 and Search Console properties belong to THIS brand.
 * Windsor returns every client's properties, so an unscoped pull would mix brands — the pull refuses
 * to fetch anything that is not listed here, and checks again per row on the way in.
 */
export const PUT = tenantRoute(async ({ req, auth }) => {
  const v = await body(req, z.object({
    googleanalytics4: z.array(z.string().max(200)).max(50),
    searchconsole: z.array(z.string().max(300)).max(50),
  }));
  await patchAds(auth.tenantId, { windsor: v });
  await tx([auth.tenantId], (q) => audit(q, auth, auth.tenantId, "firstparty.selection", "windsor", v));
  return { ok: true };
}, { min: "admin" });
