// Development aid: prints what the demo world leaves in the tables the funnel and narrative modules read.
import { setup } from "./funnel-setup.mts";
import { tx } from "@/server/db";

const { tenantId, campaignId } = await setup();
const show = async (title: string, sql: string, params: unknown[] = [campaignId]) => {
  const rows = await tx([tenantId], (q) => q.q<Record<string, unknown>>(sql, params));
  console.log(`\n== ${title} (${rows.length})`);
  for (const r of rows) console.log(JSON.stringify(r));
};
const sql = process.argv[2];
if (sql) await show("query", sql, sql.includes("$2") ? [campaignId, tenantId] : sql.includes("$1") ? [campaignId] : []);
else {
  await show("brief", `select to_char(start_date,'YYYY-MM-DD') s, to_char(end_date,'YYYY-MM-DD') e from campaigns where id = $1`);
  await show("dim campaign", `select platform, campaign, funnel_stage, audience, audience_type, campaign_type, objective, theme from dim_entity where campaign_id = $1 and level = 'campaign' order by 1,2`);
  await show("dim adset", `select platform, campaign, adset, funnel_stage, audience, audience_type from dim_entity where campaign_id = $1 and level = 'adset' order by 1,2,3 limit 60`);
  await show("dim ad", `select platform, campaign, adset, ad, format, theme, entity_key from dim_entity where campaign_id = $1 and level = 'ad' order by 1,2,3,4 limit 30`);
  await show("dim counts", `select level, count(*)::int n from dim_entity where campaign_id = $1 group by 1`);
  await show("fact range", `select to_char(min(date),'YYYY-MM-DD') a, to_char(max(date),'YYYY-MM-DD') b, sum(spend)::float8 spend, count(*)::int n from fact_daily where campaign_id = $1`);
  await show("reach levels", `select platform, level, (period_end - period_start + 1) days, count(*)::int n, to_char(min(period_start),'YYYY-MM-DD') a, to_char(max(period_end),'YYYY-MM-DD') b from ad_reach where tenant_id = $2 group by 1,2,3 order by 1,2,3`, [campaignId, tenantId]);
  await show("narratives", `select platform, ad, max(narrative) narrative, count(distinct narrative)::int k from ad_rows where tenant_id = $2 group by 1,2 order by 1,2`, [campaignId, tenantId]);
  await show("ga4 fact", `select platform, campaign, match, sum(sessions)::float8 s from fact_ga4_daily where campaign_id = $1 group by 1,2,3 order by 1,2`);
}
process.exit(0);
