// Stored sums must equal the platform's own totals, and no date range may stay unfetched. Pure functions and the
// pull's window logic only — nothing is fetched and no database is touched.
//   bash scripts/fixer-test.sh scripts/reconcile-test.mts
import assert from "node:assert/strict";
import { addSpan, balanceAds, balanceGa4, balanceGsc, leadControlOf, missingSpans, windowsOf, reconText, NOT_BROKEN_DOWN, ANONYMISED } from "../src/server/connect/reconcile";
import { normalizeMetaAds, normalizeGoogleAds, normalizeGa4, normalizeGsc, foldGsc, type AdRow } from "../src/server/connect/normalize";
import { chunks, eachChunk } from "../src/server/connect/pull";
let n = 0;
const ok = (m: string) => { n++; console.log(`  ✓ ${m}`); };
const sum = <T,>(rows: T[], f: (r: T) => number) => rows.reduce((a, r) => a + f(r), 0);
const near = (a: number, b: number, msg: string) => assert.ok(Math.abs(a - b) < 1e-6, `${msg}: ${a} vs ${b}`);

// ── Meta: the placement breakdown loses a fifth of the leads and one whole campaign-day ──
const acc = ["111"];
const detail = [
  { account_id: "111", campaign: "Lead Gen", campaign_objective: "OUTCOME_LEADS", adset_name: "A", ad_name: "ad1", publisher_platform: "instagram", platform_position: "instagram_reels", date: "2026-10-01", spend: 600, impressions: 60000, clicks: 900, link_clicks: 500, actions_lead: 30 },
  { account_id: "111", campaign: "Lead Gen", campaign_objective: "OUTCOME_LEADS", adset_name: "A", ad_name: "ad1", publisher_platform: "facebook", platform_position: "feed", date: "2026-10-01", spend: 400, impressions: 40000, clicks: 500, link_clicks: 300, actions_lead: 10 },
  { account_id: "111", campaign: "Awareness", campaign_objective: "OUTCOME_AWARENESS", adset_name: "B", ad_name: "ad2", publisher_platform: "facebook", platform_position: "feed", date: "2026-10-01", spend: 200, impressions: 90000, clicks: 100, link_clicks: 40, actions_lead: 0 },
];
const control = [
  { account_id: "111", campaign: "Lead Gen", campaign_objective: "OUTCOME_LEADS", date: "2026-10-01", spend: 1000, impressions: 100000, clicks: 1400, link_clicks: 800, actions_lead: 50 },
  { account_id: "111", campaign: "Awareness", campaign_objective: "OUTCOME_AWARENESS", date: "2026-10-01", spend: 200, impressions: 90000, clicks: 100, link_clicks: 40, actions_lead: 0 },
  { account_id: "111", campaign: "Lead Gen", campaign_objective: "OUTCOME_LEADS", date: "2026-10-02", spend: 500, impressions: 50000, clicks: 700, link_clicks: 400, actions_lead: 25 },
];
const d = normalizeMetaAds(detail, acc).rows, c = normalizeMetaAds(control, acc).rows;
let b = balanceAds(d, c, { medium: () => "Meta (placement not reported)" });
for (const m of ["spend", "impressions", "clicks", "clicks_all", "leads"] as const) near(sum(b.rows, (r) => r[m]), sum(c, (r) => r[m]), m);
assert.equal(sum(d, (r) => r.leads), 40);
assert.equal(sum(b.rows, (r) => r.leads), 75);
ok("Meta: detail rows held 40 of the platform's 75 leads; after reconciling, spend, impressions, link clicks, all clicks and leads equal Meta's totals exactly");
const extra = b.rows.filter((r) => r.ad === NOT_BROKEN_DOWN);
assert.equal(extra.length, 2);
assert.ok(extra.every((r) => r.adset === "" && r.medium === "Meta (placement not reported)"));
assert.deepEqual(extra.map((r) => [r.date, r.leads, r.spend]).sort(), [["2026-10-01", 10, 0], ["2026-10-02", 25, 500]]);
ok("the remainder is one labelled row per campaign and day (a missing campaign-day arrives whole); detail rows are untouched and nothing is scaled");
assert.deepEqual(b.rows.slice(0, d.length), d);
assert.equal(b.rows.filter((r) => r.campaign === "Awareness").length, 1);
ok("a campaign whose detail already adds up gets no extra row");
assert.match(reconText(b.recon, { leads: "leads" }), /leads 46\.7%/);
ok("the share that could not be broken down is reported (leads 46.7%)");
assert.equal(sum(d, (r) => r.clicks), 840); assert.equal(sum(d, (r) => r.clicks_all), 1500);
ok("link clicks (840) and Ads Manager's “Clicks (all)” (1,500) are both kept — the two are no longer confused");
// Running it again on already-balanced rows adds nothing (a re-pull cannot double count).
assert.equal(balanceAds(b.rows, c, { medium: () => "x" }).added, 0);
ok("reconciling twice adds nothing");
// Detail above the control (late attribution): nothing is removed, and it is counted as 'over'.
const over = balanceAds(d, [{ ...c[0], leads: 20 } as AdRow], { medium: () => "x" });
assert.equal(sum(over.rows, (r) => r.leads), 40); assert.ok(over.recon.leads.over > 0);
ok("detail above the platform total is left as it is and reported, never cut");

// ── Google Ads: a campaign with ad groups whose campaign total is higher ──
const ag = [{ account_id: "222", campaign: "Search Brand", advertising_channel_type: "SEARCH", ad_group_name: "exact", date: "2026-10-01", spend: 300, impressions: 3000, clicks: 200, conversions: 12 }];
const cp = [{ account_id: "222", campaign: "Search Brand", advertising_channel_type: "SEARCH", date: "2026-10-01", spend: 380, impressions: 4100, clicks: 260, conversions: 15 },
            { account_id: "222", campaign: "PMax", advertising_channel_type: "PERFORMANCE_MAX", date: "2026-10-01", spend: 900, impressions: 80000, clicks: 700, conversions: 30 }];
const g = normalizeGoogleAds(ag, cp, ["222"]).rows;
assert.equal(sum(g, (r) => r.spend), 1200);
const gb = balanceAds(g, normalizeGoogleAds([], cp, ["222"]).rows, { medium: (x) => x.medium });
near(sum(gb.rows, (r) => r.spend), 1280, "google spend"); near(sum(gb.rows, (r) => r.leads), 45, "google conversions");
assert.equal(gb.rows.find((r) => r.ad === NOT_BROKEN_DOWN)!.medium, "Search");
ok("Google Ads: ad groups summed to 1,200 of the account's 1,280 spend; the campaign-level remainder is kept under its own channel");

// ── GA4: thresholds drop a tenth of sessions and some lead events ──
const ga = normalizeGa4([
  { account_id: "333", date: "20261001", session_default_channel_group: "Paid Social", session_source_medium: "facebook / cpc", campaign: "x", landing_page: "/a", devicecategory: "mobile", city: "Pune", sessions: 700, engaged_sessions: 400, totalusers: 650, screen_page_views: 1500, conversions: 20 },
  { account_id: "333", date: "20261001", session_default_channel_group: "Organic Search", session_source_medium: "google / organic", campaign: "", landing_page: "/", devicecategory: "desktop", city: "Mumbai", sessions: 200, engaged_sessions: 150, totalusers: 190, screen_page_views: 600, conversions: 8 },
], ["333"], { leadRows: [{ account_id: "333", date: "20261001", session_default_channel_group: "Paid Social", session_source_medium: "facebook / cpc", campaign: "x", landing_page: "/a", devicecategory: "mobile", event_name: "generate_lead", event_count: 14 }], leadEvents: ["generate_lead"] }).rows;
const gctl = [{ account_id: "333", date: "20261001", sessions: 1000, engaged_sessions: 600, totalusers: 900, screen_page_views: 2300, conversions: 30 }];
const leads = leadControlOf([{ account_id: "333", date: "20261001", event_name: "generate_lead", event_count: 18 }, { account_id: "333", date: "20261001", event_name: "page_view", event_count: 9999 }], ["generate_lead"]);
const g4 = balanceGa4(ga, gctl, ["333"], leads);
near(sum(g4.rows, (r) => r.sessions), 1000, "sessions"); near(sum(g4.rows, (r) => r.leads), 18, "leads"); near(sum(g4.rows, (r) => r.key_events), 30, "key events");
const g4x = g4.rows.find((r) => r.channel === NOT_BROKEN_DOWN)!;
assert.equal(g4x.sessions, 100); assert.equal(g4x.users, 0);
ok("GA4: sessions (900 → 1,000), key events and lead events (14 → 18) equal the property's daily totals; users are never added up");

// ── Search Console: anonymised queries ──
const sc = normalizeGsc([
  { account_id: "sc-domain:brand.in", date: "2026-10-01", query: "brand bike", page: "https://brand.in/", clicks: 500, impressions: 4000, position: 1.5 },
  { account_id: "sc-domain:brand.in", date: "2026-10-01", query: "brand price", page: "https://brand.in/price", clicks: 300, impressions: 6000, position: 4 },
], ["sc-domain:brand.in"]).rows;
const sb = balanceGsc(sc, [{ account_id: "brand.in", date: "2026-10-01", clicks: 1000, impressions: 14000, position: 5 }], ["sc-domain:brand.in"]);
near(sum(sb.rows, (r) => r.clicks), 1000, "gsc clicks"); near(sum(sb.rows, (r) => r.impressions), 14000, "gsc impressions");
const anon = sb.rows.find((r) => r.query === ANONYMISED)!;
assert.equal(anon.clicks, 200); assert.equal(anon.impressions, 4000);
near(sum(sb.rows, (r) => r.position * r.impressions) / 14000, 5, "average position");
ok("Search Console: query rows held 800 of 1,000 clicks; the 200 from anonymised queries are added as one row, and the day's average position still equals Google's (5.0)");
const folded = foldGsc(sb.rows, 1);
near(sum(folded.rows, (r) => r.clicks), 1000, "after fold");
ok("the long-tail fold keeps the reconciled total");

// ── coverage ──
let cov = addSpan([], "2026-10-10", "2026-10-20");
cov = addSpan(cov, "2026-10-21", "2026-10-25"); // adjacent → merged
cov = addSpan(cov, "2026-11-01", "2026-11-05");
assert.deepEqual(cov, [["2026-10-10", "2026-10-25"], ["2026-11-01", "2026-11-05"]]);
assert.deepEqual(missingSpans(cov, "2026-10-01", "2026-11-10"), [["2026-10-01", "2026-10-09"], ["2026-10-26", "2026-10-31"], ["2026-11-06", "2026-11-10"]]);
assert.deepEqual(missingSpans([], "2026-10-01", "2026-10-03"), [["2026-10-01", "2026-10-03"]]);
assert.deepEqual(missingSpans(cov, "2026-10-12", "2026-10-20"), []);
assert.deepEqual(windowsOf([["2026-10-01", "2026-10-09"]], 4), [{ from: "2026-10-06", to: "2026-10-09" }, { from: "2026-10-02", to: "2026-10-05" }, { from: "2026-10-01", to: "2026-10-01" }]);
ok("covered date ranges merge, and the uncovered parts of a horizon are found exactly");

// A 14-day top-up on a brand whose history has holes: the holes are fetched in the same run, once.
{
  const end = Date.parse("2026-11-27");
  const covered = new Map<string, [string, string][]>();
  const led = { gaps: new Map(), covered, save: async () => {} };
  const asked: string[] = [];
  const fn = async (c: { from: string; to: string }) => { asked.push(`${c.from}→${c.to}`); return 1; };
  await eachChunk(chunks(14, 14, end), "Meta", () => {}, fn, 1, led, "ads:meta", { days: 60, size: 14, end });
  assert.deepEqual(covered.get("ads:meta"), [["2026-09-29", "2026-11-27"]]);
  assert.equal(asked.length, 5);
  ok(`a 14-day top-up on an uncovered 60-day horizon fetched all 60 days (${asked.length} windows)`);
  asked.length = 0;
  await eachChunk(chunks(14, 14, end), "Meta", () => {}, fn, 1, led, "ads:meta", { days: 60, size: 14, end });
  assert.equal(asked.length, 1);
  ok("the next top-up fetches only its own 14 days — covered history is not read again");
  // A window that fails is not marked covered, so it is asked for again.
  asked.length = 0;
  covered.clear();
  let fail = true;
  const flaky = async (c: { from: string; to: string }) => { asked.push(c.from); if (fail && c.to < "2026-10-20") throw Object.assign(new Error("slow"), { shorter: false }); return 1; };
  await eachChunk(chunks(14, 14, end), "Meta", () => {}, flaky, 1, led, "ads:meta", { days: 60, size: 14, end });
  assert.ok(missingSpans(covered.get("ads:meta") ?? [], "2026-09-29", "2026-11-27").length > 0);
  fail = false;
  await eachChunk(chunks(14, 14, end), "Meta", () => {}, flaky, 1, led, "ads:meta", { days: 60, size: 14, end });
  assert.deepEqual(missingSpans(covered.get("ads:meta") ?? [], "2026-09-29", "2026-11-27"), []);
  ok("a period that fails stays uncovered and is fetched by the next pull");
}
console.log(`\nRECONCILE OK — ${n} checks`);
process.exit(0);
