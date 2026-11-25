import "server-only";
import { getCampaign } from "../campaigns";
import { runPy } from "../py";
import { replaceCompetitorAds, type AdRow } from "./store";

/**
 * Demo brand only: fill competitor_ads from the bundled synthetic fixture
 * (python/pcm/competitors/fixtures/demo_ads.json — every row has source = 'demo').
 * The fixture is re-dated relative to today in Python so it always covers the last six months.
 * Refuses to run for a real campaign: a synthetic row must never sit next to a real brand.
 */
export async function seedDemo(tenantId: string, campaignId: string): Promise<void> {
  const c = await getCampaign(tenantId, campaignId);
  if (!c.is_demo) throw new Error("competitors.seedDemo is only for the demo campaign");
  const scan = await runPy<{ ads: AdRow[] }>("competitor_scan", { demo: true, competitors: c.competitors ?? [], geography: c.geography }, { timeoutMs: 60_000 });
  await replaceCompetitorAds(tenantId, campaignId, (scan.ads ?? []).filter((r) => r.source === "demo"));
}
