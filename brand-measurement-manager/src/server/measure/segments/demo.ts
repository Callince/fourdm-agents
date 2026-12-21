import "server-only";
import { tx } from "@/server/db";
import { runFit, scopeFor } from "./fit";

/**
 * Demo set-up for Segments & nurture: there is no synthetic segment table to fill — the segments of the demo brand are
 * fitted for real, in fast mode, on the demo GA4 rows for the brief's window (so the page opens on a result).
 * Refuses a brand that is not the demo brand. Safe to call again: it replaces the stored fit.
 */
export async function seedSegmentsDemo(tenantId: string, campaignId: string): Promise<void> {
  const c = await tx([tenantId], (q) => q.one<{ is_demo: boolean }>(`select is_demo from campaigns where id = $1`, [campaignId]));
  if (!c?.is_demo) throw new Error("seedSegmentsDemo only runs for the demo brand");
  await runFit(await scopeFor(tenantId, campaignId), () => {}, { fast: true });
}
