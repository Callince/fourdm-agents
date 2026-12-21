// Slice A · extra pulls: ad_demo, ga4_demo, seo_site_daily and exact-period reach, through the real pull flow (pullAll)
// against a scratch database. A local server stands in for Windsor.ai (the Windsor client reads over its own socket,
// not fetch — see windsor-steady-test.mts); fetch itself is stubbed to fail, so nothing leaves this machine.
//   BMM_DATA_DIR=$(mktemp -d) BMM_LLM=off BMM_PROVIDERS=off BMM_AUTO_PULL=off BMM_SCHEDULER=off node --conditions=react-server --import tsx scripts/a2-test.mts
import http from "node:http";

process.env.STEADY_FAST = "1";
let failed = 0, passed = 0;
const ok = (cond: unknown, what: string, extra = "") => {
  if (cond) { passed++; console.log(`  ok   ${what}${extra ? ` — ${extra}` : ""}`); }
  else { failed++; console.log(`  FAIL ${what}${extra ? ` — ${extra}` : ""}`); }
};
const section = (t: string) => console.log(`\n${t}`);

// ───────────── the stand-in for Windsor.ai ─────────────
type Row = Record<string, unknown>;
const flags = { countryDown: true, gscFilter: false, reachFail: false };
const seen = { demo: new Set<string>(), reach: [] as string[], unscoped: 0, calls: 0, gscFilters: [] as string[] };
const days = (from: string, to: string) => { const out: string[] = []; for (let t = Date.parse(`${from}T00:00:00Z`); t <= Date.parse(`${to}T00:00:00Z`); t += 864e5) out.push(new Date(t).toISOString().slice(0, 10)); return out; };
const OTHER = "999"; // an account of another brand on the same Windsor workspace: its rows must never be stored

function answer(connector: string, q: URLSearchParams): { status?: number; body: unknown } {
  const fields = (q.get("fields") ?? "").split(",");
  const has = (f: string) => fields.includes(f);
  const from = q.get("date_from") ?? "", to = q.get("date_to") ?? "";
  const data = (rows: Row[]) => ({ body: { data: rows } });
  const err = (error: string, code = "error") => ({ status: 400, body: { error, code } });
  if (!q.get("select_accounts")) seen.unscoped++;

  if (connector === "facebook") {
    const acct = "111";
    if (has("frequency")) {
      // reach and frequency for one period, no date dimension
      seen.reach.push(`${from}|${to}|${has("adset_name") ? "adset" : has("campaign") ? "campaign" : "account"}`);
      if (flags.reachFail) return err("(#100) reach is not available for this period");
      if (has("adset_name")) return data([{ account_id: acct, campaign: "C1", adset_name: "S1", reach: 900, frequency: 2, impressions: 1800, spend: 150 }, { account_id: acct, campaign: "C1", adset_name: "S2", reach: 700, frequency: 2, impressions: 1400, spend: 150 }, { account_id: acct, campaign: "C2", adset_name: "S3", reach: 300, impressions: 400, spend: 50 }, { account_id: OTHER, campaign: "X", adset_name: "X", reach: 1, impressions: 1, spend: 1 }]);
      if (has("campaign")) return data([{ account_id: acct, campaign: "C1", reach: 1400, frequency: 3, impressions: 4200, spend: 300 }, { account_id: acct, campaign: "C2", reach: 300, impressions: 400, spend: 50 }, { account_id: OTHER, campaign: "X", reach: 9999, impressions: 1, spend: 1 }]);
      return data([{ account_id: acct, reach: 1600, frequency: 2, impressions: 3200, spend: 350 }, { account_id: OTHER, reach: 9999, impressions: 1, spend: 1 }]);
    }
    if (has("date") || has("ad_name")) return data([]); // the main ad pull, creative copy, account totals
    seen.demo.add(`facebook|${from}|${to}`);
    const m = { spend: 0, impressions: 0, reach: 0, clicks: 0 };
    if (has("age") && has("gender")) return data([{ account_id: acct, campaign: "C1", age: "25-34", gender: "Female", ...m, spend: 120, impressions: 1100, reach: 900, clicks: 40 }]);
    if (has("age")) return data([
      { account_id: acct, campaign: "C1", age: "18-24", spend: 100, impressions: 1000, reach: 800, clicks: 50, actions_lead: 4, actions_offsite_conversion_fb_pixel_purchase: 1, action_values_purchase: 500 },
      { account_id: acct, campaign: "C1", age: "25-34", spend: 200, impressions: 2000, reach: 1500, clicks: 80, actions_lead: 6 },
      { account_id: acct, campaign: "C2", age: "25-34", spend: 50, impressions: 400, reach: 300, clicks: 10 },
      { account_id: OTHER, campaign: "X", age: "25-34", spend: 7777, impressions: 1, reach: 1, clicks: 1 },
    ]);
    if (has("gender")) return data([
      { account_id: acct, campaign: "C1", gender: "female", spend: 10, impressions: 100, reach: 700, clicks: 5 },
      { account_id: acct, campaign: "C1", gender: "female", spend: 10, impressions: 100, reach: 900, clicks: 5 }, // the source split a value further: reach must not be summed
      { account_id: acct, campaign: "C1", gender: "male", spend: 30, impressions: 300, reach: 200, clicks: 9 },
    ]);
    if (has("region")) return err("(#100) breakdown region is not available for this ad account");
    if (has("country")) return has("campaign") ? err("country cannot be combined with campaign") : data([{ account_id: acct, country: "IN", spend: 345, impressions: 3300, reach: 2400, clicks: 139 }]);
    if (has("impression_device")) return err("Unexpected field(s): {'impression_device'}. Please check the documentation.", "unknown_field");
    if (has("device_platform")) return data([{ account_id: acct, campaign: "C1", device_platform: "MOBILE", ...m, spend: 300, reach: 2000 }, { account_id: acct, campaign: "C1", device_platform: "desktop", ...m, spend: 45, reach: 400 }]);
    if (has("publisher_platform")) return data([{ account_id: acct, campaign: "C1", publisher_platform: "instagram", platform_position: "instagram_reels", ...m, spend: 250, reach: 1900 }, { account_id: acct, campaign: "C1", publisher_platform: "facebook", platform_position: "feed", ...m, spend: 95, reach: 700 }]);
    return data([]);
  }

  if (connector === "google_ads") {
    const acct = "2223334444";
    if (has("date") || has("search_term") || has("keyword_text") || has("ad_group_ad_ad_responsive_search_ad_headlines")) return data([]);
    seen.demo.add(`google_ads|${from}|${to}`);
    const m = { campaign: "G1", spend: 10, impressions: 100, clicks: 5, conversions: 1, conversion_value: 99 };
    if (has("age_range")) return data([{ account_id: acct, age_range: "AGE_RANGE_25_34", ...m }, { account_id: acct, age_range: "AGE_RANGE_65_UP", ...m }, { account_id: acct, age_range: "AGE_RANGE_UNDETERMINED", ...m }]);
    if (has("gender")) return data([{ account_id: acct, gender: "MALE", ...m }, { account_id: acct, gender: "FEMALE", ...m }]);
    if (has("device")) return data([{ account_id: acct, device: "MOBILE", ...m }, { account_id: acct, device: "DESKTOP", ...m }]);
    if (has("geo_target_region")) return err("Unexpected field(s): {'geo_target_region'}. Did you mean: geo_target_region -> region", "unknown_field");
    if (has("region")) return data([{ account_id: acct, region: "Karnataka", ...m }]);
    if (has("user_location_country")) return flags.countryDown ? { status: 502, body: "<html>Bad gateway</html>" } : data([{ account_id: acct, user_location_country: "IN", ...m }]);
    return data([]);
  }

  if (connector === "googleanalytics4") {
    const acct = "4001";
    if (has("date") || has("page_referrer") || has("hostname")) return data([]);
    seen.demo.add(`googleanalytics4|${from}|${to}`);
    const ch = has("session_default_channel_group");
    const m = (s: number) => ({ account_id: acct, sessions: s, engaged_sessions: s * 0.6, totalusers: s * 0.8, newusers: s * 0.4, screen_page_views: s * 3, conversions: s * 0.05, purchase_revenue: 0, user_engagement_duration: s * 40 });
    const vals = (field: string, list: [string, number][]): Row[] =>
      ch ? list.flatMap(([v, s]) => ["Organic Search", "Paid Social"].map((c) => ({ [field]: v, session_default_channel_group: c, ...m(s / 2) }))) : list.map(([v, s]) => ({ [field]: v, ...m(s) }));
    if (has("user_age_bracket")) return err("Unexpected field(s): {'user_age_bracket'}. Please check the documentation.", "unknown_field");
    if (has("useragebracket")) return data([...vals("useragebracket", [["18-24", 100], ["25-34", 200], ["unknown", 50]]), { ...m(5000), account_id: OTHER, useragebracket: "25-34", session_default_channel_group: "Organic Search" }]);
    if (has("user_gender")) return data(vals("user_gender", [["unknown", 350]])); // Google signals off: nothing but "unknown"
    if (has("branding_interest")) return data([]);
    if (has("country")) return data(vals("country", [["India", 300], ["United States", 50]]));
    if (has("region")) return data(vals("region", [["Karnataka", 200], ["Maharashtra", 100]]));
    if (has("city")) return data(vals("city", Array.from({ length: 300 }, (_, i): [string, number] => [`City ${i + 1}`, i + 1])));
    if (has("language")) return data(vals("language", [["en-in", 350]]));
    if (has("new_vs_returning")) return data(vals("new_vs_returning", [["new", 200], ["returning", 150]]));
    if (has("devicecategory")) return data(vals("devicecategory", [["mobile", 250], ["desktop", 90], ["tablet", 10]]));
    if (has("operating_system")) return data(vals("operating_system", [["Android", 200], ["iOS", 150]]));
    if (has("browser")) return data(vals("browser", [["Chrome", 350]]));
    return data([]);
  }

  if (connector === "searchconsole") {
    const site = "voltra.example";
    const ds = from && to ? days(from, to) : [];
    if (has("query")) // query rows of the main pull: 20 clicks a day by name, of the site's 25
      return data(ds.flatMap((date) => [
        { account_id: site, date, query: "voltra scooter", page: "/", clicks: 10, impressions: 100, position: 2 },
        { account_id: site, date, query: "Voltra S2 price", page: "/s2", clicks: 5, impressions: 50, position: 4 },
        { account_id: site, date, query: "electric scooter", page: "/", clicks: 3, impressions: 300, position: 10 },
        { account_id: site, date, query: "ev bike", page: "/", clicks: 2, impressions: 200, position: 20 },
      ]));
    if (has("page")) return data([]);
    const filter = q.get("filter");
    if (filter) seen.gscFilters.push(filter);
    const total = (date: string) => [{ account_id: site, date, clicks: 25, impressions: 800, position: 9.5 }, { account_id: "other-site.example", date, clicks: 4000, impressions: 9000, position: 1 }];
    if (!filter || !flags.gscFilter) return data(ds.flatMap(total)); // a connector that ignores the filter answers with the whole site
    return data(ds.map((date) => (/"contains"/.test(filter) ? { account_id: site, date, clicks: 12, impressions: 120, position: 3 } : { account_id: site, date, clicks: 9, impressions: 600, position: 12 })));
  }
  return data([]);
}

const server = http.createServer((req, res) => {
  const u = new URL(req.url!, "http://x");
  seen.calls++;
  const a = answer(decodeURIComponent(u.pathname.slice(1)), u.searchParams);
  res.writeHead(a.status ?? 200, { "content-type": "application/json" });
  res.end(typeof a.body === "string" ? a.body : JSON.stringify(a.body));
});
await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
process.env.BMM_WINDSOR_BASE = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
const realFetch = globalThis.fetch;
globalThis.fetch = (async (url: unknown) => { throw new Error(`unexpected network call in a test: ${String(url).slice(0, 80)}`); }) as typeof fetch;

// ───────────── set-up: imported only now, so the Windsor client sees the local address ─────────────
const { fixture } = await import("./_fixture.mts");
const { sys, tx } = await import("@/server/db");
const { tenantId, campaignId } = await fixture();
const X = await import("@/server/connect/extra");
const { pullAll } = await import("@/server/connect");
const Store = await import("@/server/connect/store");
const { putCredential } = await import("@/server/vault");
const rows = <T,>(sql: string, params: unknown[] = [tenantId]) => tx([tenantId], (q) => q.q<T>(sql, params));
const one = async <T,>(sql: string, params: unknown[] = [tenantId]) => (await rows<T>(sql, params))[0];
const counts = () => one<{ ad_demo: number; ga4_demo: number; seo: number; reach: number }>(
  `select (select count(*)::int from ad_demo where tenant_id = $1) ad_demo, (select count(*)::int from ga4_demo where tenant_id = $1) ga4_demo,
          (select count(*)::int from seo_site_daily where tenant_id = $1) seo, (select count(*)::int from ad_reach where tenant_id = $1) reach`);

section("1. The demo brand, and a brand with nothing connected");
const demo = await X.pullExactReach(tenantId, { from: "2026-10-03", to: "2026-10-20" });
ok(demo.rows === 0 && demo.platforms.length === 0 && demo.messages.length === 1 && demo.messages[0] === "Demo brand: reach comes from the demo world", "pullExactReach on the demo brand returns the demo message and asks nothing", demo.messages[0]);
ok(seen.calls === 0, "no request was sent for the demo brand");

// From here the brand is a real one: brief dates in the past, four ready connections on the Windsor route.
const FROM = "2026-09-15", TO = "2026-11-11", NDAYS = days(FROM, TO).length;
await sys(`update tenants set is_demo = false where id = $1`, [tenantId]);
await sys(`update campaigns set start_date = $2, end_date = $3, is_demo = false where id = $1`, [campaignId, FROM, TO]);
await sys(`delete from connections where tenant_id = $1`, [tenantId]);
const none = await X.pullExactReach(tenantId, { from: "2026-10-03", to: "2026-10-20" });
ok(none.rows === 0 && /No ad account that reports reach is connected/.test(none.messages[0] ?? "") && seen.calls === 0, "with no reach-capable account connected it says so instead of throwing", none.messages[0]);
const bad = await X.pullExactReach(tenantId, { from: "2026-10-20", to: "2026-10-03" });
ok(bad.rows === 0 && /start first/.test(bad.messages[0] ?? ""), "a period that ends before it starts is refused with a message");

await tx([tenantId], (q) => putCredential(q, tenantId, "windsor", { api_key: "test-key-for-the-local-stand-in-0001" }));
for (const [key, id, name] of [["meta_ads", "act_111", "Voltra Meta"], ["google_ads", "222-333-4444", "Voltra Google Ads"], ["ga4", "properties/4001", "Voltra GA4"], ["gsc", "sc-domain:voltra.example", "voltra.example"]]) {
  await Store.saveConnection(tenantId, key, "windsor", [{ id, name }]);
  await Store.setStatus(tenantId, key, "ready");
}

// ───────────── 2. the pull ─────────────
section("2. Refresh data (pullAll) brings the extra tables in");
const log: string[] = [];
const t0 = Date.now();
const p1 = await pullAll(tenantId, { onLog: (l) => log.push(l) });
const msg = (re: RegExp, p = p1) => p.messages.find((m) => re.test(m)) ?? "";
ok(p1.ok, "the pull as a whole succeeded although breakdowns were refused and one kept failing", `${((Date.now() - t0) / 1000).toFixed(1)} s, ${seen.calls} requests, ${p1.messages.length} messages`);
ok(seen.unscoped === 0, "every request carried the brand's selected accounts");
const c1 = await counts();
ok((p1.rows.ad_demo ?? 0) > 0 && p1.rows.ad_demo === c1.ad_demo && p1.rows.ga4_demo === c1.ga4_demo && p1.rows.seo_site === c1.seo, "the pull result counts the rows of the three tables", JSON.stringify({ ad_demo: p1.rows.ad_demo, ga4_demo: p1.rows.ga4_demo, seo_site: p1.rows.seo_site }));

// ad_demo
const ad = await rows<{ platform: string; dim: string; n: number; months: number; first: boolean; src: string; accts: string }>(
  `select platform, dim, count(*)::int n, count(distinct month)::int months, bool_and(extract(day from month) = 1) first, string_agg(distinct source, ',') src, string_agg(distinct account_id, ',') accts from ad_demo where tenant_id = $1 group by 1, 2 order by 1, 2`);
const adBy = Object.fromEntries(ad.map((r) => [`${r.platform}.${r.dim}`, r]));
ok(ad.every((r) => r.first && r.months === 3 && r.src === "windsor"), "ad_demo is month grain (first of the month, three months) and labelled with the route", ad.map((r) => `${r.platform}.${r.dim} ${r.n}`).join(", "));
ok(["meta.age", "meta.gender", "meta.age_gender", "meta.country", "meta.device", "meta.placement", "google_ads.age", "google_ads.gender", "google_ads.device", "google_ads.region"].every((k) => adBy[k]) && !adBy["meta.region"] && !adBy["google_ads.country"],
  "one dimension per row: every served dimension has rows; the refused one (Meta region) and the failing one (Google country) have none");
ok(ad.every((r) => !r.accts.split(",").includes(OTHER)), "rows of an account the brand did not select are not stored");
const seenMeta = [...seen.demo].filter((k) => k.startsWith("facebook|")).sort();
ok(seenMeta.join() === ["facebook|2026-09-15|2026-09-30", "facebook|2026-10-01|2026-10-31", "facebook|2026-11-01|2026-11-11"].join(), "each month is asked separately, cut to the brief's dates", seenMeta.map((k) => k.slice(9)).join(", "));
const age = await rows<{ campaign: string; val: string; spend: number; reach: number; leads: number; conversions: number; revenue: number }>(
  `select campaign, val, spend::float8 spend, reach::float8 reach, leads::float8 leads, conversions::float8 conversions, revenue::float8 revenue from ad_demo where tenant_id = $1 and platform = 'meta' and dim = 'age' and month = '2026-10-01' order by campaign, val`);
ok(age.length === 3 && age.reduce((t, r) => t + r.spend, 0) === 350 && age[0].campaign === "C1" && age[0].val === "18-24" && age[0].reach === 800 && age[0].leads === 4 && age[0].conversions === 5 && age[0].revenue === 500,
  "Meta by age, October: 3 campaign rows, spend 350, the 18-24 row carries reach 800, 4 leads, 5 conversions, revenue 500");
const gen = await one<{ spend: number; reach: number; n: number }>(`select spend::float8 spend, reach::float8 reach, (select count(*)::int from ad_demo where tenant_id = $1 and platform = 'meta' and dim = 'gender' and month = '2026-10-01') n from ad_demo where tenant_id = $1 and platform = 'meta' and dim = 'gender' and val = 'female' and month = '2026-10-01'`);
ok(gen.n === 2 && gen.spend === 20 && gen.reach === 900, "a value the source split in two is one row: spend summed (20), reach never summed (900, not 1,600)");
const vals = await rows<{ k: string; v: string; campaigns: string }>(`select platform || '.' || dim k, string_agg(distinct val, ',' order by val) v, string_agg(distinct campaign, ',') campaigns from ad_demo where tenant_id = $1 group by 1`);
const val = Object.fromEntries(vals.map((r) => [r.k, r]));
ok(val["meta.age_gender"].v === "25-34|female" && val["meta.placement"].v === "Facebook Feed,Instagram Reels" && val["meta.device"].v === "desktop,mobile" && val["google_ads.age"].v === "25-34,65+,unknown" && val["google_ads.gender"].v === "female,male" && val["google_ads.region"].v === "Karnataka",
  "values are stored plainly: age × gender as “25-34|female”, placements as in ad_rows, Google's enums as Meta spells them", `${val["meta.placement"].v} · ${val["google_ads.age"].v}`);
ok(val["meta.country"].campaigns === "" && val["meta.age"].campaigns === "C1,C2", "a breakdown refused by campaign is stored for the whole account (campaign '')");
const adMsg = msg(/^Meta Ads — who saw the ads/), gMsg = msg(/^Google Ads — who saw the ads/);
ok(/Meta region breakdown not available from this connector: .*breakdown region is not available/.test(adMsg), "a refused breakdown is a gap line in the pull's messages", adMsg.match(/Meta region[^·]*/)?.[0]);
ok(/Meta country breakdown is stored for the whole account/.test(adMsg) && !/impression device breakdown not available/.test(adMsg), "the account-level fallback is said; a field Windsor does not know is replaced by its alternative without a gap");
ok(/Google Ads country breakdown could not be read for 3 month\(s\).*fetched again with the next pull/.test(gMsg), "a breakdown that kept failing is reported as missing, not zero", gMsg.match(/Google Ads country[^·]*/)?.[0]);
const owed = (await Store.getConnection(tenantId, "google_ads"))?.config?.gaps ?? [];
ok(owed.length === 3 && owed.every((g) => g.kind === "ads:google_ads:demo:country"), "…and its three months are kept as owed on the connection", owed.map((g) => `${g.from}→${g.to}`).join(", "));

// ga4_demo
const ga = await rows<{ dim: string; all_ch: number; by_ch: number; months: number; first: boolean }>(
  `select dim, (count(*) filter (where channel = ''))::int all_ch, (count(*) filter (where channel <> ''))::int by_ch, count(distinct month)::int months, bool_and(extract(day from month) = 1) first from ga4_demo where tenant_id = $1 group by 1`);
const gaBy = Object.fromEntries(ga.map((r) => [r.dim, r]));
const per = (d: string) => `${(gaBy[d]?.all_ch ?? 0) / 3}+${(gaBy[d]?.by_ch ?? 0) / 3}`;
ok(ga.every((r) => r.first && r.months === 3) && c1.ga4_demo === 235 * 3, "ga4_demo is month grain: 235 rows a month for three months", `${c1.ga4_demo} rows`);
ok(per("age") === "3+6" && per("gender") === "1+2" && per("new_returning") === "2+4" && per("device") === "3+6" && per("country") === "2+0" && per("os") === "2+0" && per("browser") === "1+0" && per("language") === "1+0" && !gaBy.interest,
  "one dimension per row; age, gender, new/returning and device also by channel, the others for all channels only", ["age", "gender", "new_returning", "device", "country", "region", "city", "language", "os", "browser"].map((d) => `${d} ${per(d)}`).join(", "));
const city = await one<{ n: number; lo: number; hi: number }>(`select count(*)::int n, min(sessions)::float8 lo, max(sessions)::float8 hi from ga4_demo where tenant_id = $1 and dim = 'city' and month = '2026-10-01'`);
ok(city.n === 200 && city.lo === 101 && city.hi === 300, "city keeps the top 200 by sessions", `${city.n} cities, sessions ${city.lo}–${city.hi}`);
const a25 = await rows<{ channel: string; sessions: number; users: number; new_users: number; views: number; key_events: number; engagement_seconds: number }>(
  `select channel, sessions::float8 sessions, users::float8 users, new_users::float8 new_users, views::float8 views, key_events::float8 key_events, engagement_seconds::float8 engagement_seconds from ga4_demo where tenant_id = $1 and dim = 'age' and val = '25-34' and month = '2026-11-01' order by channel`);
ok(a25.length === 3 && a25[0].channel === "" && a25[0].sessions === 200 && a25[0].users === 160 && a25[0].new_users === 80 && a25[0].views === 600 && a25[0].key_events === 10 && a25[0].engagement_seconds === 8000 && a25[1].channel === "Organic Search" && a25[1].sessions === 100,
  "age 25-34, November: 200 sessions and 160 users for all channels, 100 sessions in Organic Search — another property's 5,000 sessions are not in it");
const gaMsg = msg(/^Google Analytics 4 — who visits the site/);
ok(/GA4 returned no gender data: Google signals is probably off for this property/.test(gaMsg) && /GA4 returned no interest data: Google signals/.test(gaMsg) && !/no age data/.test(gaMsg), "a demographic dimension that returns nothing (or only “unknown”) is said in the messages", gaMsg.match(/GA4 returned no gender[^·]*/)?.[0]);
ok(/only the 200 values with the most sessions/.test(gaMsg) && !/age not available/.test(gaMsg), "the city cut is said; the second spelling of the age field was used without a gap");

// seo_site_daily
const seo = await rows<{ segment: string; n: number; clicks: number; impressions: number; pos: number; src: string }>(
  `select segment, count(*)::int n, sum(clicks)::float8 clicks, sum(impressions)::float8 impressions, round(avg(position)::numeric, 4)::float8 pos, string_agg(distinct source, ',') src from seo_site_daily where tenant_id = $1 group by 1`);
const seg = Object.fromEntries(seo.map((r) => [r.segment, r]));
ok(seg.total?.n === NDAYS && seg.total.clicks === 25 * NDAYS && seg.total.impressions === 800 * NDAYS && seg.total.pos === 9.5 && seg.total.src === "windsor", "site totals: one row a day with every click (25 a day — query rows only name 20)", `${NDAYS} days, ${seg.total?.clicks} clicks`);
ok(seg.brand?.n === NDAYS && seg.brand.clicks === 15 * NDAYS && seg.brand.impressions === 150 * NDAYS && seg.brand.pos === 2.6667 && seg.non_brand?.n === NDAYS && seg.non_brand.clicks === 5 * NDAYS && seg.non_brand.impressions === 500 * NDAYS && seg.non_brand.pos === 14,
  "brand / non-brand match the hand-computed split of the query rows: 15 and 5 clicks a day, positions 2.6667 and 14", `brand ${seg.brand?.clicks}, non-brand ${seg.non_brand?.clicks}`);
const seoMsg = msg(/^Google Search Console — site totals by day/);
ok(/derived from query rows \(undercounts rare queries\)/.test(seoMsg) && /a query filter is not served by this route/.test(seoMsg) && seen.gscFilters.length > 0, "the split is labelled as derived, because the connector ignored the query filter", seoMsg.slice(seoMsg.indexOf("brand /"), seoMsg.indexOf("brand /") + 150));
ok(seg.brand.clicks + seg.non_brand.clicks < seg.total.clicks, "brand + non-brand stays below the total: the hidden queries are in neither");

// ───────────── 3. again ─────────────
section("3. A second and a third pull");
flags.countryDown = false;
const p2 = await pullAll(tenantId);
const c2 = await counts();
ok(p2.ok && c2.ad_demo === c1.ad_demo + 3 && c2.ga4_demo === c1.ga4_demo && c2.seo === c1.seo, "the second pull duplicates nothing; the owed breakdown arrives (3 rows, one a month)", JSON.stringify(c2));
ok(!/Google Ads country breakdown could not/.test(msg(/^Google Ads — who saw the ads/, p2)) && ((await Store.getConnection(tenantId, "google_ads"))?.config?.gaps ?? []).length === 0, "nothing is owed any more");
const sig = () => rows<{ s: string }>(`select md5(string_agg(platform || dim || val || campaign || month::text || spend::text || coalesce(reach::text, ''), '|' order by platform, dim, val, campaign, month)) s from ad_demo where tenant_id = $1`);
const s2 = (await sig())[0].s;
const p3 = await pullAll(tenantId);
const c3 = await counts();
ok(p3.ok && JSON.stringify(c3) === JSON.stringify(c2) && (await sig())[0].s === s2, "a third pull leaves every table exactly as it was", JSON.stringify(c3));

// ───────────── 4. exact-period reach ─────────────
section("4. Exact-period reach");
const P = { from: "2026-10-03", to: "2026-10-20" };
ok(!(await X.hasExactReach(tenantId, P, "account")), "hasExactReach is false before the period was asked");
seen.reach.length = 0;
const r1 = await X.pullExactReach(tenantId, P);
ok(r1.rows === 6 && r1.platforms.join() === "meta" && r1.messages.length === 1 && /Meta Ads: reach, frequency, impressions and spend for exactly 2026-10-03 → 2026-10-20/.test(r1.messages[0]), "account, campaign and ad-set reach of the period are stored (1 + 2 + 3 rows); Google Ads is not asked", r1.messages[0]);
ok(seen.reach.length === 3 && seen.reach.every((k) => k.startsWith("2026-10-03|2026-10-20|")), "the platform was asked for exactly that period, once per level", seen.reach.join(", "));
const [twiceA, twiceB] = await Promise.all([X.pullExactReach(tenantId, P), X.pullExactReach(tenantId, P)]);
const rr = await rows<{ level: string; campaign: string; adset: string; reach: number; frequency: number; impressions: number; spend: number; src: string }>(
  `select level, campaign, adset, reach::float8 reach, frequency::float8 frequency, impressions::float8 impressions, spend::float8 spend, source src from ad_reach where tenant_id = $1 and period_start = '2026-10-03' and period_end = '2026-10-20' order by level, campaign, adset`);
ok(twiceA.rows === 6 && twiceB.rows === 6 && rr.length === 6, "calling it again (and twice at once) replaces the period's rows: still 6");
const acc = rr.find((r) => r.level === "account")!, cmp = rr.find((r) => r.level === "campaign" && r.campaign === "C2")!;
ok(acc.reach === 1600 && acc.frequency === 2 && acc.impressions === 3200 && acc.spend === 350 && acc.src === "windsor" && cmp.reach === 300 && Math.abs(cmp.frequency - 400 / 300) < 1e-9 && rr.filter((r) => r.level === "adset").length === 3,
  "the account row is the platform's own figure (reach 1,600, frequency 2); another brand's account is not in it");
ok((await X.hasExactReach(tenantId, P, "account")) && (await X.hasExactReach(tenantId, P, "campaign")) && (await X.hasExactReach(tenantId, P, "adset")) && !(await X.hasExactReach(tenantId, { from: "2026-10-04", to: "2026-10-20" }, "account")), "hasExactReach is true for the three levels of that period only");
const only = await X.pullExactReach(tenantId, { from: "2026-10-05", to: "2026-10-11" }, { levels: ["account"] });
ok(only.rows === 1 && (await X.hasExactReach(tenantId, { from: "2026-10-05", to: "2026-10-11" }, "account")) && !(await X.hasExactReach(tenantId, { from: "2026-10-05", to: "2026-10-11" }, "adset")), "`levels` limits what is asked");
const runs = await one<{ n: number }>(`select count(*)::int n from pull_runs where tenant_id = $1 and trigger = 'reach' and ok and finished_at is not null`);
flags.reachFail = true;
const rf = await X.pullExactReach(tenantId, { from: "2026-10-12", to: "2026-10-18" });
const runsAfter = await one<{ n: number }>(`select count(*)::int n from pull_runs where tenant_id = $1 and trigger = 'reach'`);
ok(rf.rows === 0 && rf.platforms.length === 0 && /Meta Ads: reach for 2026-10-12 → 2026-10-18 could not be read \(.*reach is not available/.test(rf.messages[0] ?? ""), "a platform that refuses returns a clear message, not an exception", rf.messages[0]);
ok(runs.n === 3 && runsAfter.n === 3, "each call that stored rows is written to the pull log (so cached results are recomputed); a call that stored nothing is not");
flags.reachFail = false;

// ───────────── 5. brand / non-brand ─────────────
section("5. Brand and non-brand search");
flags.gscFilter = true;
const p4 = await pullAll(tenantId);
const f = Object.fromEntries((await rows<{ segment: string; n: number; clicks: number; pos: number }>(`select segment, count(*)::int n, sum(clicks)::float8 clicks, round(avg(position)::numeric, 4)::float8 pos from seo_site_daily where tenant_id = $1 group by 1`)).map((r) => [r.segment, r]));
ok(p4.ok && f.brand.n === NDAYS && f.brand.clicks === 12 * NDAYS && f.brand.pos === 3 && f.non_brand.clicks === 9 * NDAYS && f.total.clicks === 25 * NDAYS && /pulled as site totals with a query filter/.test(msg(/^Google Search Console — site totals/, p4)),
  "where the connector serves a query filter the split is pulled at site grain (12 and 9 clicks a day) and said so", `brand ${f.brand.clicks}, non-brand ${f.non_brand.clicks}`);
const lastFilter = JSON.parse(seen.gscFilters[seen.gscFilters.length - 1]) as unknown[];
ok(Array.isArray(lastFilter) && JSON.stringify(lastFilter).includes('"voltra s2"') && lastFilter.includes("and"), "the filter names the brief's brand terms", JSON.stringify(lastFilter).slice(0, 110));
// The brand terms change → the split is rebuilt from the stored query rows, without a pull.
await sys(`update campaigns set brand_terms = $2::jsonb where id = $1`, [campaignId, JSON.stringify(["Scooter", "x"])]);
const before = seen.calls;
const rb = await X.rebuildSeoSegments(tenantId);
const g2 = Object.fromEntries((await rows<{ segment: string; n: number; clicks: number; impressions: number; pos: number }>(`select segment, count(*)::int n, sum(clicks)::float8 clicks, sum(impressions)::float8 impressions, round(avg(position)::numeric, 4)::float8 pos from seo_site_daily where tenant_id = $1 group by 1`)).map((r) => [r.segment, r]));
ok(seen.calls === before && rb.days === NDAYS && rb.rows === 2 * NDAYS && rb.terms.join() === "scooter" && rb.brand_clicks === 13 * NDAYS && rb.non_brand_clicks === 7 * NDAYS && /derived from query rows \(undercounts rare queries\)/.test(rb.message),
  "rebuildSeoSegments re-derives the split with the new terms (13 and 7 clicks a day) and asks nothing", rb.message.slice(0, 150));
ok(g2.brand.clicks === 13 * NDAYS && g2.brand.impressions === 400 * NDAYS && g2.brand.pos === 8 && g2.non_brand.clicks === 7 * NDAYS && g2.non_brand.pos === 16.8 && g2.total.n === NDAYS && g2.total.clicks === 25 * NDAYS, "the stored rows match the hand-computed numbers; the totals are untouched");
const again = await X.rebuildSeoSegments(tenantId, { from: "2026-10-01", to: "2026-10-31" });
ok(again.days === 31 && (await counts()).seo === 3 * NDAYS, "rebuilding again (or for part of the period) duplicates nothing");
await sys(`update campaigns set brand_terms = '[]'::jsonb where id = $1`, [campaignId]);
const noTerms = await X.rebuildSeoSegments(tenantId);
ok(noTerms.days === 0 && /lists no brand terms/.test(noTerms.message) && (await counts()).seo === 3 * NDAYS, "with no brand terms nothing is rebuilt and nothing is removed");

// ───────────── 6. pure parts ─────────────
section("6. Normalisers and month parts");
const C = await import("@/server/connect/extra/common");
const AD = await import("@/server/connect/extra/addemo");
ok(JSON.stringify(C.monthParts({ from: "2026-10-28", to: "2026-11-11" }, { from: FROM, to: TO })) === JSON.stringify([{ from: "2026-11-01", to: "2026-11-11" }, { from: "2026-10-01", to: "2026-10-31" }]), "a top-up re-reads whole months, so a month row never holds only its last days");
ok(JSON.stringify(C.monthParts({ from: "2026-09-20", to: "2026-09-25" }, { from: FROM, to: TO })) === JSON.stringify([{ from: "2026-09-15", to: "2026-09-30" }]), "…and never a day outside the brief's dates");
ok(AD.ageValue("AGE_RANGE_18_24") === "18-24" && AD.ageValue("AGE_RANGE_65_UP") === "65+" && AD.ageValue("AGE_RANGE_UNDETERMINED") === "unknown" && AD.ageValue("35-44") === "35-44" && AD.genderValue("Female") === "female", "age and gender values");
ok(C.refusal(new C.Refused("x")) === "x" && C.refusal(new (await import("@/server/connect/google")).ConnectError("Meta Ads: Windsor.ai answered HTTP 502", undefined, 503)) === null && C.refusal(new (await import("@/server/connect/google")).ConnectError("Couldn't reach Windsor.ai")) === null && C.refusal(new (await import("@/server/connect/google")).ConnectError("Windsor.ai rejected the API key", undefined, 401)) === null,
  "a refusal is told apart from a passing failure and from a credential problem");
const trimmed = await one<{ n: number }>(`select count(*)::int n from ad_demo where tenant_id = $1 and (month < '2026-09-01' or month > '2026-11-11')`);
ok(trimmed.n === 0 && (await one<{ n: number }>(`select count(*)::int n from seo_site_daily where tenant_id = $1 and (date < $2 or date > $3)`, [tenantId, FROM, TO])).n === 0, "nothing is stored outside the brief's dates");

globalThis.fetch = realFetch;
server.close();
console.log(failed ? `\n${failed} FAILED, ${passed} passed` : `\nALL ${passed} CHECKS PASSED`);
process.exit(failed ? 1 : 0);
