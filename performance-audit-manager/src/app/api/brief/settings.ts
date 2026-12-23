import "server-only";
import { tx } from "@/server/db";
import { getCampaign, type Campaign } from "@/server/campaigns";
import type { Depth } from "@/lib/audit";

/**
 * Change one run setting of an existing audit without re-posting the whole brief: the run depth and/or the consent for
 * modelled public data. A key that is absent is left as it is; `modelled_ok: null` clears the decision.
 */
export async function setRunSettings(tenantId: string, campaignId: string, s: { depth?: Depth; modelled_ok?: boolean | null }): Promise<Campaign> {
  await tx([tenantId], (q) => q.q(
    `update campaigns set depth = coalesce($2, depth), modelled_ok = case when $3::boolean then $4::boolean else modelled_ok end, updated_at = now() where id = $1`,
    [campaignId, s.depth ?? null, s.modelled_ok !== undefined, s.modelled_ok ?? null]));
  return getCampaign(tenantId, campaignId);
}
