import "server-only";
import type { NextRequest } from "next/server";
import { bad } from "@/server/http";
import { activeCampaign, type Campaign } from "@/server/campaigns";
import { comparePeriod, daysIn, isIsoDate, presetPeriod, type CompareMode, type Period } from "@/lib/measure";

export type Scope = {
  tenantId: string; campaign: Campaign; campaignId: string;
  period: Period; compare: Period | null; compareMode: CompareMode; days: number;
};

/**
 * What a measurement request works on: the brief (?c=) and the period (?from=&to=, both inclusive ISO dates).
 * No dates → the brief's window (cut at today while the campaign runs: the five-minute refresh keeps today coming in). ?cmp=prev|yoy|none picks the comparison (default prev).
 */
export async function scopeOf(tenantId: string, req: NextRequest): Promise<Scope> {
  const sp = req.nextUrl.searchParams;
  const campaign = await activeCampaign(tenantId, sp.get("c"));
  const from = sp.get("from"), to = sp.get("to");
  let period: Period | null = null;
  if (from || to) {
    if (!isIsoDate(from) || !isIsoDate(to)) throw bad("Give both dates as YYYY-MM-DD", "Example: ?from=2026-10-01&to=2026-10-31");
    if (from > to) throw bad("The period ends before it starts");
    if (daysIn({ from, to }) > 800) throw bad("A period can be at most 800 days");
    period = { from, to };
  } else period = presetPeriod("brief", campaign) ?? presetPeriod("28d", campaign);
  if (!period) throw bad("This brief has no dates yet", "Set the measurement window in the brief, or pick dates.");
  const m = sp.get("cmp");
  const compareMode: CompareMode = m === "yoy" || m === "none" ? m : "prev";
  return { tenantId, campaign, campaignId: campaign.id, period, compare: comparePeriod(period, compareMode), compareMode, days: daysIn(period) };
}

/** The same scope for a different period (used when a module needs the comparison side). */
export const withPeriod = (s: Scope, period: Period): Scope => ({ ...s, period, compare: null, compareMode: "none", days: daysIn(period) });
