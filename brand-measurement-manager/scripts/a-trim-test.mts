// Every source follows the AUDIT BRIEF's dates, and what is stored outside them is removed.
//   BMM_DATA_DIR=$(mktemp -d) BMM_LLM=off BMM_PROVIDERS=off BMM_AUTO_PULL=off BMM_SCHEDULER=off node --conditions=react-server --import tsx scripts/a-trim-test.mts
import assert from "node:assert/strict";
import { fixture } from "./_fixture.mts";
import { sys, tx } from "@/server/db";
import { setAdsScope } from "@/server/connect/ads";
import * as S from "@/server/connect/adstore";
import { tiersIn } from "@/server/connect/pull";
import { trimToBrief } from "@/server/connect/trim";

const { tenantId: id, campaignId } = await fixture();
await sys(`update campaigns set start_date = '2026-09-15', end_date = '2026-11-11' where id = $1`, [campaignId]);
const any = (o: Record<string, unknown>) => o as never;
const dates = async (table: string, col = "date", where = "source = 'windsor'") => (await tx([id], (q) => q.q<{ d: string }>(`select to_char(${col},'YYYY-MM-DD') d from ${table} where tenant_id = $1 and ${where} order by 1`, [id]))).map((r) => r.d);

// A demo brand is never trimmed.
assert.equal((await trimToBrief(id)).span, null, "demo brand left alone");
await sys(`update tenants set is_demo = false where id = $1`, [id]);

const ad = { platform: "google_ads", medium: "Search", account_id: "1", campaign: "C1", campaign_objective: "", adset: "G1", audience: "", ad: "", narrative: "", spend: 100, impressions: 1000, reach: 0, clicks: 50, leads: 2, conversions: 2, revenue: 0, video_views: 0,
  currency: "INR", campaign_ext_id: "1", adset_ext_id: "2", ad_ext_id: "", campaign_type: "search", format: "text", placement: "", device: "mobile", landing_url: "", link_clicks: 50, engagements: 0, thruplays: 0, purchases: 0, installs: 0, creative_url: "" };
const DAYS = ["2026-03-20", "2026-09-14", "2026-09-15", "2026-10-05", "2026-11-11", "2026-11-12", "2026-11-20"];
await S.replaceAdRows(id, "windsor", "google_ads", "2026-01-01", "2026-12-31", DAYS.map((date) => any({ ...ad, date })));
await S.replaceImpressionShare(id, "windsor", "2026-01-01", "2026-12-31", DAYS.map((date) => any({ platform: "google_ads", account_id: "1", campaign: "C1", date, impression_share: 0.4, lost_budget: 0.2, lost_rank: 0.4, top_share: null, abs_top_share: null, impressions: 1000, spend: 100 })));
for (const month of ["2026-08-01", "2026-09-01", "2026-10-01", "2026-11-01", "2026-12-01"]) {
  await S.replaceSearchTerms(id, "windsor", month, [any({ platform: "google_ads", account_id: "1", campaign: "C1", adgroup: "G1", search_term: "ev scooter", match_type: "broad", month, spend: 10, impressions: 100, clicks: 5, conversions: 0, revenue: 0 })]);
  await S.replaceKeywords(id, "windsor", month, [any({ platform: "google_ads", account_id: "1", campaign: "C1", adgroup: "G1", keyword: "ev scooter", match_type: "phrase", month, quality_score: 7, expected_ctr: "ABOVE_AVERAGE", ad_relevance: "AVERAGE", landing_page_experience: "AVERAGE", spend: 10, impressions: 100, clicks: 5, conversions: 0 })]);
}
for (const [a, b] of [["2026-09-08", "2026-09-14"], ["2026-09-14", "2026-09-20"], ["2026-09-15", "2026-09-21"], ["2026-09-15", "2026-11-11"], ["2026-11-09", "2026-11-15"]])
  await S.replaceReach(id, "windsor", "meta", "campaign", a, b, [any({ platform: "meta", account_id: "1", level: "campaign", campaign: "M1", adset: "", ad: "", period_start: a, period_end: b, reach: 900, frequency: 1.4, impressions: 1260, spend: 80 })]);
await S.replaceSocial(id, "windsor", "instagram", "2026-01-01", "2026-12-31", DAYS.map((date) => any({ platform: "instagram", account_id: "9", account_name: "brand", date, reach: 100, impressions: 150, engagements: 12, followers: 1000, new_followers: 3, profile_views: 9, video_views: 40 })));
// GA4 and Search Console rows, and one row that is NOT ours (an upload) outside the dates.
for (const d of DAYS) {
  await sys(`insert into ga4_rows (tenant_id, source, date) values ($1, 'windsor', $2)`, [id, d]);
  await sys(`insert into gsc_rows (tenant_id, source, date) values ($1, 'windsor', $2)`, [id, d]);
}
await sys(`insert into ga4_rows (tenant_id, source, date) values ($1, 'upload', '2026-01-05')`, [id]);

// Brief dates only (the default).
setAdsScope(id, "brief");
const t = await trimToBrief(id);
assert.deepEqual(t.span, { from: "2026-09-15", to: "2026-11-11" });
const IN = ["2026-09-15", "2026-10-05", "2026-11-11"];
for (const table of ["ad_rows", "ad_impression_share", "social_rows", "ga4_rows", "gsc_rows"]) assert.deepEqual(await dates(table), IN, `${table}: only the brief's dates are left`);
assert.deepEqual(await dates("ad_search_terms", "month"), ["2026-09-01", "2026-10-01", "2026-11-01"], "search terms: the months the brief touches");
assert.deepEqual(await dates("ad_keywords", "month"), ["2026-09-01", "2026-10-01", "2026-11-01"], "keywords: the months the brief touches");
assert.deepEqual(await dates("ad_reach", "period_start"), ["2026-09-15", "2026-09-15"], "reach: only periods wholly inside the brief's dates");
assert.deepEqual(await dates("ga4_rows", "date", "source = 'upload'"), ["2026-01-05"], "rows this app did not pull are never removed");
assert.equal((await trimToBrief(id)).total, 0, "a second pass removes nothing");
console.log(t.message);

// GA4 / Search Console windows for a fixed period.
assert.deepEqual(tiersIn({ from: "2026-09-15", to: "2026-11-11" }), { daily: { from: "2026-09-15", to: "2026-11-11" }, weekly: null }, "a short brief is read in full detail");
const long = tiersIn({ from: "2026-01-01", to: "2026-11-11" });
assert.equal(long.daily.to, "2026-11-11"); assert.equal(long.weekly!.from, "2026-01-01"); assert.ok(long.weekly!.to < long.daily.from);

console.log("EVERY SOURCE FOLLOWS THE BRIEF'S DATES; ROWS OUTSIDE THEM ARE REMOVED");
process.exit(0);
