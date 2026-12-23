import { z } from "zod";
import { body, query, tenantRoute } from "@/server/http";
import { tx } from "@/server/db";
import { activeCampaign } from "@/server/campaigns";

/**
 * "Ask before modelled": records the user's answer on the audit. Modelled competitor figures (spend ranges, traffic
 * ranges, the spend rank) are shown only after a yes; the competitor stage must run again for the answer to take effect.
 */
export const POST = tenantRoute(async ({ auth, req }) => {
  const input = await body(req, z.object({ allow: z.boolean() }));
  const c = await activeCampaign(auth.tenantId, query(req).c);
  await tx([auth.tenantId], (q) => q.q(`update campaigns set modelled_ok = $2, updated_at = now() where id = $1`, [c.id, input.allow]));
  return { modelled_ok: input.allow, rerun: "competitors" };
}, { min: "analyst" });
