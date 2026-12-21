// Google Ads campaigns keep their funnel stage when they have no ad-level rows (ad groups without ad names, or campaign-only rows such as Performance Max).
//   BMM_DATA_DIR=$(mktemp -d) BMM_LLM=off BMM_PROVIDERS=off BMM_AUTO_PULL=off BMM_SCHEDULER=off node --conditions=react-server --import tsx scripts/google-stage-test.mts
import { tx } from "@/server/db";
import { checker, scopeFor, setup } from "./funnel-setup.mts";
import { funnelDetail } from "@/server/measure/funnel";
import { suggestPlan } from "@/server/measure/funnel/plan";

const { ok, failed } = checker();
const { tenantId, campaignId } = await setup();
await tx([tenantId], (q) => q.q(`delete from audience_plan where campaign_id = $1`, [campaignId]));
const unknown = async () => {
  const s = await scopeFor(tenantId, campaignId);
  const d = await funnelDetail(s, { fresh: true });
  const rows = d.unplanned.rows.filter((r) => r.platform === "google_ads");
  return { rows: rows.length, noStage: rows.filter((r) => !r.funnel_stage).map((r) => r.campaign) };
};
const before = await unknown();
ok(before.rows > 0 && before.noStage.length === 0, "demo: every Google campaign has a stage", `${before.rows} rows`);

// Shape the Google rows the way a real account arrives: ad groups carry no ad name, and one campaign has no ad groups at all.
const pmax = (await tx([tenantId], (q) => q.one<{ campaign: string }>(`select campaign from dim_entity where campaign_id = $1 and platform = 'google_ads' and level = 'campaign' order by campaign limit 1`, [campaignId])))!.campaign;
await tx([tenantId], async (q) => {
  await q.q(`delete from dim_entity where campaign_id = $1 and platform = 'google_ads' and level = 'ad'`, [campaignId]);
  await q.q(`delete from dim_entity where campaign_id = $1 and platform = 'google_ads' and level = 'adset' and campaign = $2`, [campaignId, pmax]);
  await q.q(`update fact_daily set ad = '' where campaign_id = $1 and platform = 'google_ads'`, [campaignId]);
  await q.q(`update fact_daily set adset = '' where campaign_id = $1 and platform = 'google_ads' and campaign = $2`, [campaignId, pmax]);
});
const after = await unknown();
ok(after.rows > 0 && after.noStage.length === 0, "no ad-level rows: every Google campaign still has its stage", after.noStage.join(", ") || `${after.rows} rows`);
const s = await scopeFor(tenantId, campaignId);
const sug = await suggestPlan(s);
const g = sug.segments.filter((x) => x.platform === "google_ads");
ok(g.length > 0 && g.every((x) => !!x.funnel_stage), "the suggested plan places Google delivery in stages", g.map((x) => x.name).join(" · "));
console.log(failed() ? `\n${failed()} check(s) FAILED` : `\nAll Google stage checks passed`);
process.exit(failed() ? 1 : 0);
