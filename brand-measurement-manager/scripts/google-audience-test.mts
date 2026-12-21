// Google Ads audience targeting and unique reach are normalised into the same shapes Meta uses.
//   node --conditions=react-server --import tsx scripts/google-audience-test.mts
import * as N from "@/server/connect/adnorm";
let failed = 0;
const ok = (c: unknown, what: string, detail = "") => { if (!c) failed++; console.log(`${c ? "  ok  " : " FAIL "} ${what}${detail ? ` — ${detail}` : ""}`); };
const acc = ["132-388-4709"];
const view = [
  { account_id: "132-388-4709", campaign: "BA-Video-KA", ad_group_name: "BF 30 Sec", ad_group_criterion_type: "USER_INTEREST", ad_group_criterion_display_name: "uservertical::90800", impressions: 380348 },
  { account_id: "132-388-4709", campaign: "BA-Video-KA", ad_group_name: "BF 30 Sec", ad_group_criterion_type: "CUSTOM_AUDIENCE", ad_group_criterion_display_name: "Branded Custom Segment", impressions: 403106 },
  { account_id: "132-388-4709", campaign: "BA-Video-KA", ad_group_name: "BF 30 Sec", ad_group_criterion_type: "CUSTOM_INTENT", ad_group_criterion_display_name: "Making Coffee", impressions: 280 },
  { account_id: "132-388-4709", campaign: "RM-Display", ad_group_name: "Visitors", ad_group_criterion_type: "USER_LIST", ad_group_criterion_display_name: "All visitors 30d", impressions: 900 },
  { account_id: "999", campaign: "Other brand", ad_group_name: "X", ad_group_criterion_type: "USER_LIST", ad_group_criterion_display_name: "nope", impressions: 5 },
];
const look = N.googleAudienceLookup(view, acc);
const vals = [...look.values()];
ok(look.size === 2, "one summary per ad group; another brand's account is left out", vals.join(" | "));
ok(vals.some((v) => /^Interest · Branded Custom Segment · Making Coffee$/.test(v)), "interest ad group: type first, named segments after, unresolved ids dropped");
ok(vals.some((v) => /^Remarketing · All visitors 30d$/.test(v)), "a user list reads as remarketing");
const day = { date: "2026-11-03", spend: 10, impressions: 100, clicks: 2, conversions: 0, conversion_value: 0, video_views: 0 };
const g = N.normalizeGoogleAds(
  [{ account_id: "132-388-4709", campaign: "BA-Video-KA", advertising_channel_type: "VIDEO", ad_group_name: "BF 30 Sec", bidding_strategy_type: "TARGET_CPV", ...day },
   { account_id: "132-388-4709", campaign: "WT-Search", advertising_channel_type: "SEARCH", ad_group_name: "Coorg Coffee", bidding_strategy_type: "TARGET_SPEND", ...day }],
  [{ account_id: "132-388-4709", campaign: "Sales-PMAX", advertising_channel_type: "PERFORMANCE_MAX", bidding_strategy_type: "MAXIMIZE_CONVERSIONS", ...day }], acc, new Map(), look);
const by = Object.fromEntries(g.rows.map((r) => [r.campaign, r]));
ok(/^Interest/.test(by["BA-Video-KA"].audience) && by["BA-Video-KA"].campaign_objective === "TARGET_CPV", "video ad group carries its audience and bidding strategy", by["BA-Video-KA"].audience);
ok(by["WT-Search"].audience === "Keyword", "a Search ad group with no audience is keyword-targeted");
ok(/^Automated/.test(by["Sales-PMAX"].audience) && by["Sales-PMAX"].adset === "", "Performance Max is a campaign-level row marked automated");
const rc = N.normalizeReach("google_ads", [
  { account_id: "132-388-4709", campaign: "BA-Video-KA", unique_users: 1366626, average_impression_frequency_per_user: 1.8087, impressions: 2075664, spend: 182147 },
  { account_id: "132-388-4709", campaign: "Paused", unique_users: null, average_impression_frequency_per_user: null, impressions: 0, spend: 0 },
], acc, { from: "2026-11-01", to: "2026-11-30" }, "campaign");
const r0 = rc.rows.find((r) => r.campaign === "BA-Video-KA")!;
ok(r0.reach === 1366626 && Math.abs(r0.frequency! - 1.8087) < 1e-6 && r0.platform === "google_ads", "unique users are stored as reach, with Google's own frequency", `${r0.reach} × ${r0.frequency}`);
ok(rc.rows.find((r) => r.campaign === "Paused")?.reach == null, "no unique users reported → null, never 0");
console.log(failed ? `\n${failed} check(s) FAILED` : "\nAll Google audience checks passed");
process.exit(failed ? 1 : 0);
