// Every paid-media / social write function, with one real row each, against a scratch database.
// (The first live Google Ads pull failed on a SQL error the stubbed tests never reached.)
//   PAM_DATA_DIR=$(mktemp -d) PAM_LLM=off PAM_PROVIDERS=off PAM_AUTO_PULL=off PAM_SCHEDULER=off node --conditions=react-server --import tsx scripts/a-store-test.mts
import assert from "node:assert/strict";
import { fixture } from "./_fixture.mts";
import { sys, tx } from "@/server/db";
import { createTenant } from "@/server/tenants";
import * as S from "@/server/connect/adstore";

const { agencyId } = await fixture();
const t = await createTenant(agencyId, { name: "Store Test Brand", domain: "store-test.example", industry: "Test", isDemo: false });
const id = t.id;
const any = (o: Record<string, unknown>) => o as never;
const count = async (table: string) => (await tx([id], (q) => q.one<{ n: number }>(`select count(*)::int n from ${table} where tenant_id = $1`, [id])))!.n;
const ad = { platform: "google_ads", medium: "Search", account_id: "1", campaign: "C1", campaign_objective: "", adset: "G1", audience: "", ad: "", narrative: "", date: "2026-10-05", spend: 100, impressions: 1000, reach: 0, clicks: 50, leads: 2, conversions: 2, revenue: 0, video_views: 0,
  currency: "INR", campaign_ext_id: "1", adset_ext_id: "2", ad_ext_id: "", campaign_type: "search", format: "text", placement: "", device: "mobile", landing_url: "", link_clicks: 50, engagements: 0, thruplays: 0, purchases: 0, installs: 0, creative_url: "" };

await S.replaceAdRows(id, "windsor", "google_ads", "2026-10-01", "2026-10-31", [any(ad), any({ ...ad, date: "2026-10-06" })]);
assert.equal(await count("ad_rows"), 2, "ad_rows");
await S.replaceAdRows(id, "windsor", "google_ads", "2026-10-01", "2026-10-31", [any(ad)]);
assert.equal(await count("ad_rows"), 1, "ad_rows replaced, not appended");
await S.replaceImpressionShare(id, "windsor", "2026-10-01", "2026-10-31", [any({ platform: "google_ads", account_id: "1", campaign: "C1", date: "2026-10-05", impression_share: 0.4, lost_budget: 0.2, lost_rank: 0.4, top_share: null, abs_top_share: null, impressions: 1000, spend: 100 })]);
assert.equal(await count("ad_impression_share"), 1, "ad_impression_share");
await S.replaceSearchTerms(id, "windsor", "2026-10-01", [any({ platform: "google_ads", account_id: "1", campaign: "C1", adgroup: "G1", search_term: "ev scooter", match_type: "broad", month: "2026-10-01", spend: 10, impressions: 100, clicks: 5, conversions: 0, revenue: 0 })]);
assert.equal(await count("ad_search_terms"), 1, "ad_search_terms");
await S.replaceKeywords(id, "windsor", "2026-10-01", [any({ platform: "google_ads", account_id: "1", campaign: "C1", adgroup: "G1", keyword: "ev scooter", match_type: "phrase", month: "2026-10-01", quality_score: 7, expected_ctr: "ABOVE_AVERAGE", ad_relevance: "AVERAGE", landing_page_experience: "AVERAGE", spend: 10, impressions: 100, clicks: 5, conversions: 0 })]);
assert.equal(await count("ad_keywords"), 1, "ad_keywords");
await S.replaceAccountTotals(id, "windsor", "google_ads", "2026-10-01", "2026-10-01", [any({ platform: "google_ads", account_id: "1", currency: "INR", month: "2026-10-01", spend: 100, impressions: 1000, clicks: 50 })]);
assert.equal(await count("ad_account_totals"), 1, "ad_account_totals");
await S.replaceReach(id, "windsor", "meta", "campaign", "2026-10-01", "2026-10-07", [any({ platform: "meta", account_id: "1", level: "campaign", campaign: "M1", adset: "", ad: "", period_start: "2026-10-01", period_end: "2026-10-07", reach: 900, frequency: 1.4, impressions: 1260, spend: 80 })]);
assert.equal(await count("ad_reach"), 1, "ad_reach");
await S.replaceSocial(id, "windsor", "instagram", "2026-10-01", "2026-10-31", [any({ platform: "instagram", account_id: "9", account_name: "brand", date: "2026-10-05", reach: 100, impressions: 150, engagements: 12, followers: 1000, new_followers: 3, profile_views: 9, video_views: 40 })]);
assert.equal(await count("social_rows"), 1, "social_rows");
await S.replaceSocialPosts(id, "windsor", "instagram", "2026-10-01", "2026-10-31", [any({ platform: "instagram", account_id: "9", post_id: "p1", date: "2026-10-05", post_type: "reel", text: "hello", url: "", reach: 100, impressions: 150, likes: 10, comments: 1, shares: 1, saves: 0, video_views: 40 })]);
assert.equal(await count("social_posts"), 1, "social_posts");
await sys(`delete from tenants where id = $1`, [id]);
console.log("ALL 8 WRITE FUNCTIONS STORE AND REPLACE ROWS");
process.exit(0);
