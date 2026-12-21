import "server-only";
import { tx } from "@/server/db";
import { scopeFor } from "../segments/fit";
import { brandScore } from "./index";
import { brandHistory } from "./history";

/**
 * Demo set-up for Brand connect: the score needs no table of its own — it is computed for real from the demo brand's
 * first-party rows. This computes and stores it for the brief's window (brand_scores) so the page opens on a result.
 */
export async function seedBrandDemo(tenantId: string, campaignId: string): Promise<void> {
  const c = await tx([tenantId], (q) => q.one<{ is_demo: boolean }>(`select is_demo from campaigns where id = $1`, [campaignId]));
  if (!c?.is_demo) throw new Error("seedBrandDemo only runs for the demo brand");
  const s = await scopeFor(tenantId, campaignId);
  await brandScore(s, { fresh: true });
  await brandHistory(s, "weekly", { fresh: true });
}
