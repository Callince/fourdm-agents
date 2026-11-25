import { z } from "zod";
import { tenantRoute, body } from "@/server/http";
import { tx } from "@/server/db";
import { patchAds } from "@/server/ads";
import { audit } from "@/server/audit";

/**
 * One save for every Windsor connector this brand uses — ad accounts AND website properties.
 *
 * The two older endpoints (/api/ads/windsor/selection, /api/firstparty/selection) still exist and
 * still work; this one exists so the Connections page can offer a single "Save" instead of making
 * someone save ads and website data separately and wonder which half took.
 *
 * Brand scoping is the whole point: Windsor returns every client in the workspace, and the pulls
 * read only what is listed here (and re-check per row on the way in).
 */
const Ids = z.array(z.string().max(300)).max(60);

export const PUT = tenantRoute(async ({ req, auth }) => {
  const v = await body(req, z.object({
    google_ads: Ids.optional(),
    facebook: Ids.optional(),
    googleanalytics4: Ids.optional(),
    searchconsole: Ids.optional(),
  }));
  await patchAds(auth.tenantId, { windsor: v });
  await tx([auth.tenantId], (q) => audit(q, auth, auth.tenantId, "windsor.selection", "windsor", v));
  return { ok: true, counts: Object.fromEntries(Object.entries(v).map(([k, a]) => [k, a?.length ?? 0])) };
}, { min: "admin" });
