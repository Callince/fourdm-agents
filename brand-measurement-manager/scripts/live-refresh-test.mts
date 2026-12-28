// The five-minute refresh (connect/pull pullLive, connect/api liveRefresh): yesterday and today's ad rows and GA4 for a
// brand whose brief runs today, against a local stand-in for Windsor.ai — nothing leaves this machine.
//   BMM_DATA_DIR=$(mktemp -d) BMM_LLM=off BMM_PROVIDERS=off BMM_AUTO_PULL=off BMM_SCHEDULER=off node --conditions=react-server --import tsx scripts/live-refresh-test.mts
import assert from "node:assert/strict";
import http from "node:http";

process.env.STEADY_FAST = "1";
type Row = Record<string, unknown>;
const D = (n: number) => new Date(Date.now() + n * 864e5).toISOString().slice(0, 10);
const TODAY = D(0), YESTERDAY = D(-1);
const flags = { metaTodayEmpty: false, ga4TodayEmpty: false, down: false, metaSpend: 100, metaYesterday: 500 };
const asked: { connector: string; fields: string[]; from: string; to: string }[] = [];

function answer(connector: string, q: URLSearchParams): { status?: number; body: unknown } {
  const fields = (q.get("fields") ?? "").split(",");
  const has = (f: string) => fields.includes(f);
  const from = q.get("date_from") ?? "", to = q.get("date_to") ?? "";
  asked.push({ connector, fields, from, to });
  if (flags.down) return { status: 503, body: "<html>Service unavailable</html>" };
  const data = (rows: Row[]) => ({ body: { data: rows } });
  const days = [from, to].filter((d, i, a) => d && a.indexOf(d) === i);
  if (connector === "facebook" && has("date") && has("ad_name"))
    return data(days.filter((d) => !(flags.metaTodayEmpty && d === TODAY)).map((date) => ({
      account_id: "111", campaign: "C1", campaign_objective: "OUTCOME_TRAFFIC", adset_name: "S1", ad_name: "A1", publisher_platform: "facebook", platform_position: "feed",
      date, spend: date === TODAY ? flags.metaSpend : flags.metaYesterday, impressions: 1000, reach: 800, clicks: 40, link_clicks: 30 })));
  if (connector === "google_ads" && has("date"))
    return data(days.map((date) => ({ account_id: "2223334444", campaign: "G1", advertising_channel_type: "SEARCH", ...(has("ad_group_name") ? { ad_group_name: "AG1" } : {}), date, spend: 70, impressions: 700, clicks: 7, conversions: 1, conversion_value: 0 })));
  if (connector === "googleanalytics4" && has("sessions") && has("date") && has("landing_page"))
    return data(days.filter((d) => !(flags.ga4TodayEmpty && d === TODAY)).map((date) => ({ account_id: "4001", date, ...(has("hour") ? { hour: "10" } : {}), session_default_channel_group: "Paid Social", session_source_medium: "facebook / cpc", campaign: "C1", landing_page: "/", devicecategory: "mobile", city: "Pune", sessions: 12, engaged_sessions: 6, totalusers: 10, newusers: 4, screen_page_views: 30, conversions: 0, ecommerce_purchases: 0, purchase_revenue: 0, user_engagement_duration: 60 })));
  return data([]);
}
const server = http.createServer((req, res) => {
  const u = new URL(req.url!, "http://x");
  const a = answer(decodeURIComponent(u.pathname.slice(1)), u.searchParams);
  res.writeHead(a.status ?? 200, { "content-type": "application/json" });
  res.end(typeof a.body === "string" ? a.body : JSON.stringify(a.body));
});
await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
process.env.BMM_WINDSOR_BASE = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
globalThis.fetch = (async (url: unknown) => { throw new Error(`unexpected network call in a test: ${String(url).slice(0, 80)}`); }) as typeof fetch;

const { fixture } = await import("./_fixture.mts");
const { sys, tx } = await import("@/server/db");
const { createTenant } = await import("@/server/tenants");
const Store = await import("@/server/connect/store");
const { replaceAdRows } = await import("@/server/connect/adstore");
const { putCredential } = await import("@/server/vault");
const { pullLive, pullAll } = await import("@/server/connect/pull");
const { trimToBrief } = await import("@/server/connect/trim");

const { agencyId } = await fixture();
const t = (await createTenant(agencyId, { name: "Live Brand", domain: "live.example", industry: "Test", isDemo: false })).id;
await sys(`insert into campaigns (tenant_id, name, brand, start_date, end_date) values ($1, 'Live brief', 'Live', $2, $3)`, [t, D(-20), D(10)]);
await tx([t], (q) => putCredential(q, t, "windsor", { api_key: "test-key-for-the-local-stand-in-0001" }));
for (const [key, id, name] of [["meta_ads", "act_111", "Live Meta"], ["google_ads", "222-333-4444", "Live Google Ads"], ["ga4", "properties/4001", "Live GA4"]]) {
  await Store.saveConnection(t, key, "windsor", [{ id, name }]);
  await Store.setStatus(t, key, "ready");
}
const before = await Store.listConnections(t);
// Yesterday as the nightly pull left it: with the ad's copy, which only the slow creative read brings.
await replaceAdRows(t, "windsor", "meta", YESTERDAY, YESTERDAY, [{
  platform: "meta", medium: "Paid Social", account_id: "111", campaign: "C1", campaign_objective: "OUTCOME_TRAFFIC", adset: "S1", audience: "Women 25-34", ad: "A1", narrative: "Stored copy", date: YESTERDAY,
  spend: 480, impressions: 1000, reach: 800, clicks: 40, leads: 0, conversions: 0, revenue: 0, video_views: 0, currency: "INR", campaign_ext_id: "", adset_ext_id: "", ad_ext_id: "", campaign_type: "",
  format: "video", placement: "facebook · feed", device: "", landing_url: "https://live.example/", link_clicks: 30, engagements: 0, thruplays: 0, purchases: 0, installs: 0, creative_url: "https://cdn.example/a1.jpg",
} as never], ["act_111"]);

const rows = (sql: string) => tx([t], (q) => q.q<Row>(sql, [t]));
const ads = (platform: string, date: string) => rows(`select spend::float8 spend, narrative, audience, format, landing_url, creative_url from ad_rows where tenant_id = $1 and source = 'windsor' and platform = '${platform}' and date = '${date}'`);

// 1. The light read.
const r = await pullLive(t, { from: YESTERDAY, to: TODAY });
assert.ok(r, "a refresh runs when no full pull does");
const res = await r!;
assert.ok(res.ok, `the refresh succeeded: ${res.messages.join(" | ")}`);
assert.deepEqual((await ads("meta", TODAY)).map((x) => x.spend), [100], "today's Meta spend is stored");
assert.ok((await ads("google_ads", TODAY)).reduce((s, x) => s + Number(x.spend), 0) > 0, "today's Google Ads spend is stored");
const y = (await ads("meta", YESTERDAY))[0];
assert.equal(y.spend, 500, "yesterday's Meta row is updated from the answer");
assert.deepEqual([y.narrative, y.audience, y.format, y.landing_url, y.creative_url], ["Stored copy", "Women 25-34", "video", "https://live.example/", "https://cdn.example/a1.jpg"], "the ad's copy and detail are kept from the stored row");
assert.equal((await ads("meta", TODAY))[0].narrative, "Stored copy", "today's row of the same ad gets the stored copy too");
const ga4 = await rows(`select count(*)::int n, count(hour)::int hourly from ga4_rows where tenant_id = $1 and date = '${TODAY}'`);
assert.ok(Number(ga4[0].n) > 0, "today's GA4 sessions are stored");
assert.equal(Number(ga4[0].hourly), 0, "at daily grain, as the brief's other days (users are not summed over hours)");
const SLOW = ["frequency", "body", "title", "adset_targeting", "ad_group_ad_ad_responsive_search_ad_headlines", "ad_group_criterion_type", "search_term", "keyword_text", "age", "gender", "country", "region"];
const slow = asked.filter((a) => a.fields.some((f) => SLOW.includes(f)));
assert.equal(slow.length, 0, `no slow read rides along: ${JSON.stringify(slow.map((a) => `${a.connector}:${a.fields.join(",")}`))}`);
assert.ok(asked.every((a) => a.from >= YESTERDAY && a.to <= TODAY), "nothing outside yesterday and today is asked");
const after = await Store.listConnections(t);
assert.deepEqual(after.map((c) => c.config?.last_pull ?? null), before.map((c) => c.config?.last_pull ?? null), "the pull history is not touched");

// 2. Windsor answers today with nothing for the account: the stored rows of today stay.
flags.metaTodayEmpty = true;
const short = await (await pullLive(t, { from: YESTERDAY, to: TODAY }))!;
assert.equal(short.ok, false, "a short answer is a failed refresh");
assert.deepEqual((await ads("meta", TODAY)).map((x) => x.spend), [100], "today's Meta rows are kept");
flags.metaTodayEmpty = false;
const ga4Today = async () => Number((await rows(`select coalesce(sum(sessions),0)::int s from ga4_rows where tenant_id = $1 and date = '${TODAY}'`))[0].s);
const heldSessions = await ga4Today();
flags.ga4TodayEmpty = true;
const shortGa4 = await (await pullLive(t, { from: YESTERDAY, to: TODAY }))!;
assert.equal(shortGa4.ok, false, "GA4 answering today with nothing is a failed refresh");
assert.equal(await ga4Today(), heldSessions, "today's GA4 sessions are kept");
flags.ga4TodayEmpty = false;

// 3. The trim after a recorded pull keeps today (it lies inside the brief).
await trimToBrief(t);
assert.equal((await ads("meta", TODAY)).length, 1, "the trim to the brief keeps today's rows");

// 4. No refresh beside a full pull; a full pull asked for during a refresh waits for it.
const full = pullAll(t);
assert.equal(pullLive(t, { from: YESTERDAY, to: TODAY }), null, "no refresh while a full pull runs");
await full;
const live = pullLive(t, { from: YESTERDAY, to: TODAY })!;
let liveDone = false;
void live.then(() => (liveDone = true));
await pullAll(t);
assert.ok(liveDone, "a full pull started during a refresh ran after it");

// 5. The five-minute pass: brands whose brief runs today, backing off after a failure.
const { liveRefresh, freshAt, runsToday } = await import("@/server/connect/api");
const liveCampaign = String((await rows(`select id from campaigns where tenant_id = $1`))[0].id);
// The full pulls above read up to yesterday with the platforms' own totals (S1 checks the rows against them): from
// then on the refresh leaves yesterday alone and reads today only.
assert.deepEqual(await runsToday(t), { from: TODAY, to: TODAY, campaignId: liveCampaign }, "after the nightly pull, today only");
const meta = (await Store.listConnections(t)).find((c) => c.key === "meta_ads")!;
await Store.mergeConfig(t, "meta_ads", { last_pull: { ...meta.config!.last_pull!, to: D(-2) } });
assert.deepEqual(await runsToday(t), { from: YESTERDAY, to: TODAY, campaignId: liveCampaign }, "before it, yesterday too");
await Store.mergeConfig(t, "meta_ads", { last_pull: meta.config!.last_pull! });
const rebuilt: string[] = [];
const rebuild = async (_t: string, c: string) => { rebuilt.push(c); return true; };
flags.metaYesterday = 777;
const ended = (await createTenant(agencyId, { name: "Ended Brand", domain: "ended.example", industry: "Test", isDemo: false })).id;
await sys(`insert into campaigns (tenant_id, name, brand, start_date, end_date) values ($1, 'Ended brief', 'Ended', $2, $3)`, [ended, D(-30), D(-1)]);
await tx([ended], (q) => putCredential(q, ended, "windsor", { api_key: "test-key-for-the-local-stand-in-0002" }));
await Store.saveConnection(ended, "meta_ads", "windsor", [{ id: "act_111", name: "Ended Meta" }]);
await Store.setStatus(ended, "meta_ads", "ready");
flags.metaSpend = 150;
const now = Date.now();
assert.deepEqual(await liveRefresh(now, rebuild), { brands: 1, refreshed: 1, changed: 1, failed: 0, rebuilt: 1 }, "the live brand is refreshed and its new spend noticed; the ended brief is left alone");
assert.deepEqual((await ads("meta", TODAY)).map((x) => x.spend), [150], "today's new spend is stored");
assert.deepEqual((await ads("meta", YESTERDAY)).map((x) => x.spend), [500], "yesterday stays as the nightly pull read it");
assert.deepEqual(rebuilt, [liveCampaign], "only the brief that runs today has its totals written again");
assert.deepEqual(await liveRefresh(now, rebuild), { brands: 1, refreshed: 1, changed: 0, failed: 0, rebuilt: 0 }, "nothing new: no totals rebuild");
flags.metaSpend = 160;
assert.deepEqual(await liveRefresh(now + 60e3, rebuild), { brands: 1, refreshed: 1, changed: 1, failed: 0, rebuilt: 0 }, "a change within 15 minutes of the last rebuild waits");
assert.deepEqual(await liveRefresh(now + 16 * 60e3, rebuild), { brands: 1, refreshed: 1, changed: 0, failed: 0, rebuilt: 1 }, "and is written at the first pass after them");
const fresh = await freshAt(t);
assert.ok(fresh && Date.now() - Date.parse(fresh) < 120e3, `the brand shows when it was last updated (${fresh})`);
flags.down = true;
const later = now + 20 * 60e3;
assert.deepEqual(await liveRefresh(later, rebuild), { brands: 1, refreshed: 1, changed: 0, failed: 1, rebuilt: 0 }, "Windsor failing is a failed refresh");
assert.deepEqual(await liveRefresh(later + 4 * 60e3, rebuild), { brands: 1, refreshed: 0, changed: 0, failed: 0, rebuilt: 0 }, "four minutes after a failure the brand waits");
flags.down = false;
assert.deepEqual(await liveRefresh(later + 6 * 60e3, rebuild), { brands: 1, refreshed: 1, changed: 0, failed: 0, rebuilt: 0 }, "after five minutes it is tried again");
assert.equal(await freshAt(ended), (await Store.listConnections(ended))[0].config?.last_pull?.at ?? null, "a brand that was never refreshed shows its last pull");

console.log("THE FIVE-MINUTE REFRESH READS TODAY WITHOUT WIPING ANYTHING");
server.close();
process.exit(0);
