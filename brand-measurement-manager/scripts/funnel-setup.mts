// Shared set-up of the funnel and narrative tests: fixture → seedDemo → the three stages, against the scratch database
// BMM_DATA_DIR points at. With BMM_KEEP_DATA=1 a database that is already built is reused (faster while developing).
import { fixture } from "./_fixture.mts";
import { tx } from "@/server/db";
import { isBuilding, startBuild } from "@/server/agents/pipeline";

export async function setup(): Promise<{ tenantId: string; campaignId: string }> {
  const { tenantId, campaignId } = await fixture();
  const have = await tx([tenantId], (q) => q.one<{ n: number }>(`select count(*)::int n from fact_daily where campaign_id = $1`, [campaignId]));
  if (have && have.n > 0) return { tenantId, campaignId };
  let t0 = Date.now();
  const seed = await (await import("@/server/connect/demo")).seedDemo(tenantId, campaignId);
  console.log(`  set-up: demo seeded ${seed.from} → ${seed.to} in ${((Date.now() - t0) / 1000).toFixed(1)} s`);
  t0 = Date.now();
  const started = await startBuild(tenantId, campaignId);
  if (!started.started) throw new Error(`The pipeline did not start: ${String(started.reason)}`);
  while (isBuilding(campaignId)) {
    if (Date.now() - t0 > 15 * 60_000) throw new Error("The pipeline did not finish within 15 minutes");
    await new Promise((r) => setTimeout(r, 500));
  }
  const n = await tx([tenantId], (q) => q.one<{ n: number }>(`select count(*)::int n from fact_daily where campaign_id = $1`, [campaignId]));
  if (!n?.n) throw new Error("The pipeline left fact_daily empty");
  console.log(`  set-up: three stages ran in ${((Date.now() - t0) / 1000).toFixed(1)} s · fact_daily ${n.n} rows`);
  return { tenantId, campaignId };
}

export function checker() {
  let failed = 0;
  const ok = (cond: unknown, what: string, detail = "") => { if (!cond) failed++; console.log(`${cond ? "  ok  " : " FAIL "} ${what}${detail ? ` — ${detail}` : ""}`); };
  return { ok, failed: () => failed };
}

import { activeCampaign } from "@/server/campaigns";
import { comparePeriod, daysIn, presetPeriod, type CompareMode, type Period } from "@/lib/measure";
import type { Scope } from "@/server/measure/period";

/** The scope a measurement request would get: the brief window by default, against the previous period. */
export async function scopeFor(tenantId: string, campaignId: string, period?: Period, compareMode: CompareMode = "prev"): Promise<Scope> {
  const campaign = await activeCampaign(tenantId, campaignId);
  const p = period ?? presetPeriod("brief", campaign);
  if (!p) throw new Error("The demo brief has no window");
  return { tenantId, campaign, campaignId: campaign.id, period: p, compare: comparePeriod(p, compareMode), compareMode, days: daysIn(p) };
}
