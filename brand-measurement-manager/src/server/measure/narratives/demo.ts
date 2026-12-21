import "server-only";
import { sysOne } from "@/server/db";
import { activeCampaign } from "@/server/campaigns";
import { comparePeriod, daysIn, presetPeriod } from "@/lib/measure";
import type { Scope } from "../period";
import { classifyNarratives } from "./classify";

/**
 * The demo brand's narratives: its ad messages classified by the rules ladder (no model, so the result is the same on
 * every run). Only ever written for a demo brief.
 */
export async function seedNarrativeDemo(tenantId: string, campaignId: string): Promise<void> {
  const c = await sysOne<{ is_demo: boolean }>(`select is_demo from campaigns where id = $1 and tenant_id = $2`, [campaignId, tenantId]);
  if (!c?.is_demo) return;
  const campaign = await activeCampaign(tenantId, campaignId);
  const period = presetPeriod("brief", campaign) ?? presetPeriod("28d", campaign);
  if (!period) return;
  const s: Scope = { tenantId, campaign, campaignId, period, compare: comparePeriod(period, "prev"), compareMode: "prev", days: daysIn(period) };
  await classifyNarratives(s, () => {}, { model: false });
}
