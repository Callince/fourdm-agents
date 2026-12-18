// S3 Connect accounts — tests against a scratch database with a MOCKED fetch (no network, no real key).
//   PCM_DATA_DIR=$(mktemp -d) PCM_LLM=off node --conditions=react-server --import tsx scripts/s3-test.mts
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

// The machine's shared key store must never be read by a test: point HOME at an empty scratch dir.
process.env.HOME = fs.mkdtempSync(path.join(os.tmpdir(), "pcm-s3-home-"));
delete process.env.WINDSOR_API_KEY;

import { fixture } from "./_fixture.mts";
import { sys, tx } from "@/server/db";
import { putCredential } from "@/server/vault";
import { createTenant } from "@/server/tenants";
import { CATALOG, REQUIRED_KEYS, catalogItem } from "@/server/connect/catalog";
import { parseCorrections, windsorGet, windsorAccounts, scopeRows, normAccount } from "@/server/connect/windsor";
import {
  describeTargeting, foldGa4, foldGsc, googleMedium, headlineText, metaCustomLeadCampaigns, metaMedium, metaStandardLeads, normalizeGa4, normalizeGoogleAds, normalizeGsc, normalizeMetaAds,
} from "@/server/connect/normalize";
import { buildAssertion, clearGoogleTokenCache, ConnectError, ga4ReportBody, ga4Report, gscQuery, parseServiceAccountKey } from "@/server/connect/google";
import { flattenActions, metaInsights } from "@/server/connect/meta";
import { buildAuthUrl, exchangeCode, finishOAuth, newState, oauthAccessToken, saveOAuthApp, startOAuth, takeState, GOOGLE_OAUTH_SCOPES } from "@/server/connect/oauth";
import { saveGoogleKey, saveMetaToken, saveWindsorKey } from "@/server/connect/creds";
import { getConnection, saveConnection } from "@/server/connect/store";
import { runCheck, verifyConnection, windowOf } from "@/server/connect/verify";
import { chunks } from "@/server/connect/pull";
import { connectionSummary, overview, pullAll, pullFirstParty } from "@/server/connect";

let pass = 0;
let failN = 0;
function ok(cond: unknown, name: string, detail?: unknown) {
  if (cond) pass++;
  else {
    failN++;
    console.log(`  ✗ ${name}${detail !== undefined ? ` — ${JSON.stringify(detail)?.slice(0, 300)}` : ""}`);
  }
}
const eq = (a: unknown, b: unknown, name: string) => ok(JSON.stringify(a) === JSON.stringify(b), name, { got: a, want: b });
const section = (s: string) => console.log(`\n${s}`);

// ───────────── mocked fetch ─────────────
type Call = { url: URL; init?: RequestInit };
const calls: Call[] = [];
type Handler = (url: URL, init?: RequestInit) => Response | undefined | Promise<Response | undefined>;
let handlers: Handler[] = [];
const json = (o: unknown, status = 200) => new Response(JSON.stringify(o), { status, headers: { "content-type": "application/json" } });
globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
  const url = new URL(String(input));
  calls.push({ url, init });
  for (const h of handlers) {
    const r = await h(url, init);
    if (r) return r;
  }
  throw new Error(`unmocked fetch: ${url.host}${url.pathname}`);
}) as typeof fetch;

const FAKE_KEY = "test-windsor-key-0000-1111";
const MINE = { fb: "111222333", ga: "555000111", sc: "sc-domain:voltra.example", gads: "123-456-7890", page: "900100200", ig: "17840000000000001" };
const OTHER = "999999999"; // another client's account living on the same Windsor workspace

/** Dates in [from, to]. */
function days(from: string, to: string) {
  const out: string[] = [];
  for (let t = Date.parse(from); t <= Date.parse(to); t += 864e5) out.push(new Date(t).toISOString().slice(0, 10));
  return out;
}

type WState = { configured: Record<string, { id: string; name: string }[]>; fail?: Record<string, { error: string; code: string; details?: unknown }>; empty?: Set<string>; unknownOnce?: boolean; ignoreScope?: boolean };
const wstate: WState = {
  configured: {
    facebook: [{ id: MINE.fb, name: "Voltra Motors Ads" }, { id: OTHER, name: "Some Other Client" }],
    googleanalytics4: [{ id: MINE.ga, name: "Voltra GA4" }, { id: OTHER, name: "Other GA4" }],
    searchconsole: [{ id: MINE.sc, name: "voltra.example" }, { id: "https://other.example/", name: "other" }],
    google_ads: [{ id: MINE.gads, name: "Voltra Google Ads" }],
    facebook_organic: [{ id: MINE.page, name: "Voltra Page" }],
    instagram: [{ id: MINE.ig, name: "Voltra (voltra_motors)" }],
  },
};

const windsor: Handler = (url) => {
  if (url.host !== "connectors.windsor.ai") return;
  const connector = url.pathname.slice(1);
  ok(connector !== "all", "never the /all endpoint");
  if (url.searchParams.get("api_key") !== FAKE_KEY) return json({ error: `Please check the API key used: ${url.searchParams.get("api_key")}`, code: "user_error" }, 400);
  const fields = (url.searchParams.get("fields") ?? "").split(",");
  const sel = (url.searchParams.get("select_accounts") ?? "").split(",").filter(Boolean);
  const conf = wstate.configured[connector];
  const connect_url = `https://onboard.windsor.ai?datasource=${connector}`;
  if (!conf?.length) return json({ error: `No ${connector} accounts are configured for test. Select your accounts at ${connect_url}`, code: "no_accounts_configured", details: { connect_url } }, 400);
  const missing = sel.filter((s) => !conf.some((c) => c.id === s));
  if (missing.length) return json({ error: `Account ${missing[0]} is not available.`, code: "account_not_available", details: { requested: missing, configured: conf, connect_url } }, 400);
  if (wstate.fail?.[connector]) return json(wstate.fail[connector], 400);
  if (fields.includes("totally_unknown") || fields.includes("landingpage"))
    return json({ error: "Unexpected field(s): {'landingpage', 'totally_unknown', 'conversions_generate_lead'}. Did you mean: landingpage -> landing_page; conversions_generate_lead -> conversions_close_convert_lead, conversions_qualify_lead. Please check the supported field list (https://windsor.ai/data-field/x/).", code: "unknown_field" }, 400);
  if (wstate.empty?.has(connector)) return json({ data: [] });
  const from = url.searchParams.get("date_from") ?? windowOf(7).from;
  const to = url.searchParams.get("date_to") ?? windowOf(7).to;
  // Server-side scoping is honoured (as measured) — plus one stray row for another client's account, to prove the
  // second, in-code filter drops it.
  const accounts = [...(wstate.ignoreScope ? conf.map((c) => c.id) : sel.length ? sel : conf.map((c) => c.id)), OTHER];
  const rows: Record<string, unknown>[] = [];
  const pickFields = (r: Record<string, unknown>) => Object.fromEntries(fields.filter((f) => f in r).map((f) => [f, r[f]]));
  const filter = url.searchParams.get("filter");
  const wantEvent = filter ? (JSON.parse(filter)[0]?.[2] as string) : null;
  for (const account_id of accounts) {
    const rowAccount = connector === "searchconsole" ? account_id.replace(/^sc-domain:/, "") : account_id; // measured quirk
    const dated = fields.includes("date") ? days(from, to) : [null];
    for (const date of dated) {
      if (connector === "facebook") {
        const base = { account_id: rowAccount, date, campaign_objective: "OUTCOME_LEADS" };
        const targeting = JSON.stringify({ age_min: 22, age_max: 45, genders: [1], geo_locations: { countries: ["IN"], cities: [{ name: "Pune" }, { name: "Indore" }] }, custom_audiences: [{ id: "1", name: "Test ride LAL 1%" }], targeting_automation: { advantage_audience: 1 } });
        const ads = [
          { campaign: "VM-Leads-Pune", adset_name: "LAL 1% test riders", ad_name: "Range video A", publisher_platform: "instagram", platform_position: "instagram_reels", spend: 1000, impressions: 40000, reach: 30000, clicks: 600, link_clicks: 400, actions_lead: 20, actions_offsite_conversion_fb_pixel_lead: 5, actions_onsite_conversion_lead_grouped: 15, actions_offsite_conversion_fb_pixel_custom: 7, actions_video_view: 9000, title: "150 km on one charge", body: "Book a test ride today.", adset_targeting: targeting },
          { campaign: "VM-Leads-Pune", adset_name: "LAL 1% test riders", ad_name: "Range video A", publisher_platform: "facebook", platform_position: "feed", spend: 500, impressions: 15000, reach: 12000, clicks: 200, link_clicks: null, actions_lead: 6, actions_offsite_conversion_fb_pixel_lead: 6, actions_onsite_conversion_lead_grouped: null, actions_offsite_conversion_fb_pixel_custom: null, actions_video_view: null, title: "150 km on one charge", body: "Book a test ride today.", adset_targeting: targeting },
          { campaign: "VM-Custom-Conv", adset_name: "Broad 25-44", ad_name: "EMI static", publisher_platform: "facebook", platform_position: "facebook_stories", spend: 800, impressions: 20000, reach: 15000, clicks: 300, link_clicks: 250, actions_lead: null, actions_offsite_conversion_fb_pixel_lead: null, actions_onsite_conversion_lead_grouped: null, actions_offsite_conversion_fb_pixel_custom: 12, actions_video_view: null, title: "EMI from ₹1,999", body: "No down payment.", adset_targeting: targeting },
        ];
        for (const a of ads) rows.push(pickFields({ ...base, ...a }));
      } else if (connector === "google_ads") {
        const base = { account_id: rowAccount, date };
        if (fields.includes("ad_group_name")) rows.push(pickFields({ ...base, campaign: "VM-Search-Brand", advertising_channel_type: "SEARCH", ad_group_name: "Brand exact", spend: 300, impressions: 2000, clicks: 180, conversions: 9, conversion_value: 0, video_views: 0, ad_group_ad_ad_responsive_search_ad_headlines: JSON.stringify([{ text: "Voltra Electric Scooters" }, { text: "Book A Test Ride" }, { text: "EMI From ₹1,999" }, { text: "Fourth" }]) }));
        else {
          rows.push(pickFields({ ...base, campaign: "VM-Search-Brand", advertising_channel_type: "SEARCH", spend: 300, impressions: 2000, clicks: 180, conversions: 9, conversion_value: 0, video_views: 0 }));
          rows.push(pickFields({ ...base, campaign: "VM-PMax-Leads", advertising_channel_type: "PERFORMANCE_MAX", spend: 700, impressions: 30000, clicks: 400, conversions: 14, conversion_value: 0, video_views: 1200 }));
        }
      } else if (connector === "googleanalytics4") {
        const base = { account_id: rowAccount, date };
        if (fields.includes("event_name")) {
          const evs = [{ event_name: "generate_lead", event_count: 11, conversions: 11 }, { event_name: "page_view", event_count: 5000, conversions: 0 }, { event_name: "book_test_ride", event_count: 4, conversions: 4 }];
          for (const e of evs) if (!wantEvent || e.event_name === wantEvent) for (const hour of fields.includes("hour") ? ["9", "21"] : [null]) rows.push(pickFields({ ...base, hour, session_default_channel_group: "Paid Social", session_source_medium: "facebook / cpc", campaign: "VM-Leads-Pune", landing_page: "/test-ride", devicecategory: "mobile", ...e }));
        } else
          for (const hour of fields.includes("hour") ? ["9", "21"] : [null])
            for (const [ch, sm, dev, city, sessions] of [["Paid Social", "facebook / cpc", "mobile", "Pune", 300], ["Organic Search", "google / organic", "desktop", "Indore", 120]] as const)
              rows.push(pickFields({ ...base, hour, session_default_channel_group: ch, session_source_medium: sm, campaign: ch === "Paid Social" ? "VM-Leads-Pune" : "", landing_page: "/test-ride", devicecategory: dev, city, device: "Galaxy M16 5G", sessions, engaged_sessions: sessions * 0.6, totalusers: sessions * 0.9, newusers: sessions * 0.7, screen_page_views: sessions * 2, conversions: sessions / 20, ecommerce_purchases: 0, purchase_revenue: 0 }));
      } else if (connector === "searchconsole") {
        for (const [query, page, clicks, impressions, position] of [["voltra scooter", "https://voltra.example/", 40, 400, 1.4], ["electric scooter emi", "https://voltra.example/emi", 6, 900, 8.2]] as const) rows.push(pickFields({ account_id: rowAccount, date, query, page, clicks, impressions, position }));
      } else if (connector === "facebook_organic") rows.push(pickFields({ account_id: rowAccount, account_name: "Voltra Page", date, page_impressions_unique: 3000, page_impressions: 4500, page_post_engagements: 80, page_follows: 25000, page_views_total: 70 }));
      else if (connector === "instagram") rows.push(pickFields({ account_id: rowAccount, account_name: "Voltra", date, reach: 5000, views: 1400, total_interactions: 160, follower_count_1d: 17 }));
    }
  }
  return json({ data: rows });
};
handlers = [windsor];

const count = async (tenantId: string, sql: string, params: unknown[] = []) => Number((await tx([tenantId], (q) => q.one<{ n: number }>(sql, [tenantId, ...params])))?.n ?? 0);

// ═════════════════════════════════════════════════════════════════════════════
const f = await fixture(); // demo brand
const brand = await createTenant(f.agencyId, { name: "S3 Real Brand", domain: "voltra.example", industry: "EV" });
const T = brand.id;
await tx([T], (q) => putCredential(q, T, "windsor", { api_key: FAKE_KEY }));

section("1 · catalog");
eq(REQUIRED_KEYS.sort(), ["ga4", "gsc", "meta_ads", "meta_pages"], "four required connections");
ok(CATALOG.filter((c) => c.group === "required").every((c) => c.routes.join() === "windsor,direct,oauth"), "required: Windsor first, then direct, then OAuth");
ok(CATALOG.every((c) => c.routes.length === 0 || c.routes[0] === "windsor"), "Windsor is the first route wherever a route exists");
ok(CATALOG.filter((c) => c.routes.includes("windsor")).every((c) => c.windsor.length > 0), "every Windsor route names a connector");
ok(catalogItem("whatsapp_business")?.routes.length === 0 && /no WhatsApp connector/i.test(catalogItem("whatsapp_business")!.note!), "WhatsApp listed honestly as unavailable");
ok(new Set(CATALOG.map((c) => c.key)).size === CATALOG.length && CATALOG.length >= 30, `catalog keys unique (${CATALOG.length} sources)`);

section("2 · Windsor client: corrections, retry, account listing");
{
  const a = parseCorrections("Unexpected field(s): {'session_campaign_name'}. Did you mean: session_campaign_name -> campaign. Please check the supported field list (https://windsor.ai/data-field/googleanalytics4/).");
  eq(a.rename, { session_campaign_name: "campaign" }, "single suggestion → rename");
  const b = parseCorrections("Unexpected field(s): {'conversions_form_submit', 'conversions_generate_lead'}. Did you mean: conversions_form_submit -> conversions, user_conversion_rate, conversions_purchase; conversions_generate_lead -> conversions_close_convert_lead, conversions_qualify_lead. Please check the list.");
  eq(b.rename, {}, "several suggestions → no guess");
  eq(b.ambiguous.sort(), ["conversions_form_submit", "conversions_generate_lead"], "several suggestions → ambiguous");
  const c = parseCorrections("unknown field: landingpage -> landing_page, keyevents -> conversions");
  eq(c.rename, { landingpage: "landing_page", keyevents: "conversions" }, "older wording parsed");

  calls.length = 0;
  const r = await windsorGet(FAKE_KEY, "googleanalytics4", ["account_id", "date", "landingpage", "totally_unknown", "conversions_generate_lead", "sessions"], { from: "2026-11-01", to: "2026-11-02", accounts: [MINE.ga] });
  ok(r.ok, "unknown-field answer is retried and succeeds", r.error);
  eq(calls.length, 2, "exactly one retry");
  eq(calls[1].url.searchParams.get("fields"), "account_id,date,landing_page,sessions", "retry sends corrected field list");
  eq(r.renamed, { landingpage: "landing_page" }, "rename reported");
  eq(r.dropped.sort(), ["conversions_generate_lead", "totally_unknown"], "unknown + ambiguous fields dropped and reported");
  ok(r.rows.length > 0 && r.rows.every((x) => x.landingpage === x.landing_page && x.landing_page === "/test-ride"), "corrected field readable under the requested name");
  eq(calls[1].url.searchParams.get("select_accounts"), MINE.ga, "select_accounts sent as bare id");
  ok(calls.every((c) => c.url.pathname === "/googleanalytics4"), "per-connector endpoint");

  const l = await windsorAccounts(FAKE_KEY, "facebook");
  ok(l.connected && l.accounts.length === 2 && l.accounts[0].id === MINE.fb, "picker lists the workspace's accounts (account_not_available → configured)");
  const none = await windsorAccounts(FAKE_KEY, "bing");
  ok(!none.connected && none.code === "no_accounts_configured" && none.connectUrl === "https://onboard.windsor.ai?datasource=bing", "not attached → NOT CONNECTED with Windsor's connect URL");
  const bad = await windsorGet("wrong-key-aaaaaaaaaaaa", "facebook", ["account_id"], { accounts: [MINE.fb] });
  ok(!bad.ok && bad.code === "bad_key" && !String(bad.error).includes("wrong-key-aaaaaaaaaaaa"), "bad key detected; key masked in the message", bad);
  ok(normAccount("sc-domain:Voltra.example") === normAccount("voltra.example") && normAccount("123-456-7890") === "1234567890" && normAccount("act_42") === "42", "account id normalisation");
  eq(scopeRows([{ account_id: "voltra.example" }, { account_id: OTHER }], [MINE.sc]).dropped, 1, "scopeRows drops other accounts");
}

section("3 · normalisers");
{
  eq(metaMedium("instagram", "instagram_reels"), "Instagram Reels", "medium: Instagram Reels");
  eq(metaMedium("facebook", "feed"), "Facebook Feed", "medium: Facebook Feed");
  eq(metaMedium("audience_network", "an_classic"), "Audience Network Native, banner & interstitial", "medium: Audience Network");
  eq(metaMedium(undefined, undefined), "Meta", "medium without a placement breakdown");
  eq(googleMedium("PERFORMANCE_MAX"), "Performance Max", "medium: Performance Max");
  eq(headlineText(JSON.stringify([{ text: "A" }, { text: "B" }, { text: "C" }, { text: "D" }])), "A | B | C", "headline assets → text");
  eq(headlineText(null), "", "null headline");
  const t = describeTargeting(JSON.stringify({ age_min: 22, age_max: 45, genders: [2], geo_locations: { countries: ["IN"], cities: [{ name: "Pune" }] }, custom_audiences: [{ name: "Buyers" }], excluded_custom_audiences: [{ id: 1 }] }));
  ok(/Age 22–45/.test(t) && /Women/.test(t) && /Pune/.test(t) && /Custom audiences: Buyers/.test(t) && /Excludes 1/.test(t), "targeting → readable audience", t);
  eq(describeTargeting("not json"), "", "unparseable targeting → empty, not invented");

  // Lead rule (measured: actions_lead already contains pixel + on-Facebook leads)
  eq(metaStandardLeads({ actions_lead: 20, actions_offsite_conversion_fb_pixel_lead: 5, actions_onsite_conversion_lead_grouped: 15 }), 20, "lead total is not double counted");
  eq(metaStandardLeads({ actions_lead: null, actions_offsite_conversion_fb_pixel_lead: 5, actions_onsite_conversion_lead_grouped: 15 }), 20, "parts used when the total is absent");
  const cl = metaCustomLeadCampaigns([
    { account_id: "1", campaign: "A", campaign_objective: "OUTCOME_LEADS", actions_offsite_conversion_fb_pixel_custom: 9 },
    { account_id: "1", campaign: "B", campaign_objective: "OUTCOME_LEADS", actions_lead: 3, actions_offsite_conversion_fb_pixel_custom: 9 },
    { account_id: "1", campaign: "C", campaign_objective: "OUTCOME_TRAFFIC", actions_offsite_conversion_fb_pixel_custom: 9 },
  ]);
  eq([...cl], ["1\u0001A"], "custom conversions are leads only for a leads campaign with no standard lead");

  const g = normalizeGoogleAds(
    [{ account_id: "1", campaign: "S", advertising_channel_type: "SEARCH", ad_group_name: "G1", date: "2026-11-01", spend: 10, clicks: 5, impressions: 100, conversions: 2 }],
    [{ account_id: "1", campaign: "S", advertising_channel_type: "SEARCH", date: "2026-11-01", spend: 10, clicks: 5, impressions: 100, conversions: 2 }, { account_id: "1", campaign: "P", advertising_channel_type: "PERFORMANCE_MAX", date: "2026-11-01", spend: 40, clicks: 9, impressions: 900, conversions: 3 }, { account_id: "2", campaign: "X", date: "2026-11-01", spend: 99 }],
    ["1"],
  );
  eq(g.rows.map((r) => `${r.campaign}|${r.adset}|${r.medium}|${r.spend}`).sort(), ["P||Performance Max|40", "S|G1|Search|10"], "Google: ad-group rows + campaign-only (PMax) rows, no double count");
  eq(g.dropped, 1, "Google: other account dropped");

  const many = Array.from({ length: 500 }, (_, i) => ({ account_id: "p", date: "2026-11-01", session_default_channel_group: "Direct", session_source_medium: "(direct) / (none)", campaign: "", landing_page: `/p${i % 50}`, devicecategory: "mobile", city: `City ${i}`, sessions: 1 + (i % 7), conversions: i % 3 }));
  const n4 = normalizeGa4(many, ["p"]);
  const folded = foldGa4(n4.rows, 100);
  const sum = (rows: { sessions: number }[]) => rows.reduce((t, r) => t + r.sessions, 0);
  ok(folded.rows.length <= 100 && folded.folded.length > 0, `GA4 fold bounds rows (${n4.rows.length} → ${folded.rows.length})`);
  eq(sum(folded.rows), sum(n4.rows), "GA4 fold keeps total sessions exact");
  ok(folded.rows.some((r) => r.city === "(other)"), 'GA4 fold labels the tail "(other)"');

  const manyAll = Array.from({ length: 5000 }, (_, i) => ({ account_id: "p", date: "2026-11-01", session_default_channel_group: "Direct", session_source_medium: `src${i}/medium${i % 9}`, campaign: `camp${i}`, landing_page: `/p${i}`, devicecategory: "mobile", city: `City ${i}`, sessions: 1 + (i % 5), conversions: i % 3 }));
  const n5 = normalizeGa4(manyAll, ["p"]);
  const foldedAll = foldGa4(n5.rows, 800);
  ok(foldedAll.rows.length <= 800, `GA4 fold bounds rows even when every dimension varies at once (${n5.rows.length} → ${foldedAll.rows.length})`);
  eq(sum(foldedAll.rows), sum(n5.rows), "GA4 fold (all-dimensions case) keeps total sessions exact");

  const gs = normalizeGsc(Array.from({ length: 300 }, (_, i) => ({ account_id: "voltra.example", date: `2026-11-0${1 + (i % 3)}`, query: `q${i}`, page: "/", clicks: i % 4, impressions: 10 + i, position: 5 })), [MINE.sc]);
  eq(gs.rows.length, 300, "GSC: domain-property rows match the sc-domain: selection");
  const fg = foldGsc(gs.rows, 50);
  eq(fg.rows.reduce((t, r) => t + r.impressions, 0), gs.rows.reduce((t, r) => t + r.impressions, 0), "GSC fold keeps impressions exact");
  eq(fg.rows.reduce((t, r) => t + r.clicks, 0), gs.rows.reduce((t, r) => t + r.clicks, 0), "GSC fold keeps clicks exact");
  ok(fg.rows.length === 53 && fg.rows.filter((r) => r.query === "(long tail)").length === 3, "GSC fold: one long-tail row per site and day");

  const cs = chunks(20, 7, Date.parse("2026-11-13"));
  eq(cs, [{ from: "2026-11-07", to: "2026-11-13" }, { from: "2026-10-31", to: "2026-11-06" }, { from: "2026-10-25", to: "2026-10-30" }], "chunks: newest first, no overlap, exact coverage");
}

section("4 · verify state machine (Windsor route)");
{
  const saved = await saveConnection(T, "meta_ads", "windsor", [{ id: MINE.fb, name: "Voltra Motors Ads" }]);
  eq([saved.status, saved.check_result], ["pending", null], "saved selection starts pending");
  calls.length = 0;
  const v = await verifyConnection(T, "meta_ads");
  ok(v.status === "ready" && v.check_result?.ok && v.check_result.rows > 0, "scoped pull returned rows → ready", v.check_result);
  ok(!!v.check_result?.from && !!v.check_result?.to && v.check_result.from < v.check_result.to, "check stores the window");
  ok(/Voltra Motors Ads/.test(v.check_result!.message) && /campaign/.test(v.check_result!.message), "check message names the account and what came back", v.check_result!.message);
  ok(calls.every((c) => c.url.searchParams.get("select_accounts") === MINE.fb), "every verify call is scoped to the selected account");
  const sample = v.check_result!.sample as { totals: { spend: number; campaigns: number } };
  eq(sample.totals.spend, 7 * 2300, "check totals are computed from the brand's rows only (other client's row excluded)");
  ok(!JSON.stringify(v.check_result).includes(OTHER), "nothing from the other client's account is stored");

  const re = await saveConnection(T, "meta_ads", "windsor", [{ id: MINE.fb, name: "Voltra Motors Ads" }]);
  eq(re.status, "pending", "changing the selection resets to pending — must be proven again");

  wstate.fail = { facebook: { error: "(#200) User does not have sufficient administrative permission for this action", code: "user_error" } };
  const e1 = await verifyConnection(T, "meta_ads");
  ok(e1.status === "error" && e1.check_result?.ok === false && e1.check_result.access === false && /permission/i.test(e1.check_result.message) && !!e1.check_result.next, "upstream permission error → error with a next step", e1.check_result);
  wstate.fail = undefined;

  wstate.empty = new Set(["facebook"]);
  calls.length = 0;
  const e2 = await verifyConnection(T, "meta_ads");
  ok(e2.status === "error" && e2.check_result?.access === true && e2.check_result.rows === 0 && /no data for the last 90 days/.test(e2.check_result.message), "reachable but empty (even over 90 days) → error, access: true", e2.check_result);
  eq(calls.length, 2, "empty recent window → one wider look-back");
  wstate.empty = undefined;

  await saveConnection(T, "bing", "windsor", [{ id: "B1", name: "Bing acct" }]);
  const e3 = await verifyConnection(T, "bing");
  ok(e3.status === "error" && /isn't attached to Windsor/.test(e3.check_result!.message) && e3.check_result!.connectUrl === "https://onboard.windsor.ai?datasource=bing", "not attached in Windsor → error with Windsor's connect URL", e3.check_result);
  await sys(`delete from connections where tenant_id = $1 and key = 'bing'`, [T]);

  await saveConnection(T, "meta_ads", "windsor", [{ id: "000000", name: "Gone" }]);
  const e4 = await verifyConnection(T, "meta_ads");
  ok(e4.status === "error" && /no longer has the selected/.test(e4.check_result!.message), "account removed from Windsor → clear error", e4.check_result);

  // Back to a good selection + the other required ones
  await saveConnection(T, "meta_ads", "windsor", [{ id: MINE.fb, name: "Voltra Motors Ads" }]);
  await saveConnection(T, "ga4", "windsor", [{ id: MINE.ga, name: "Voltra GA4" }]);
  await saveConnection(T, "gsc", "windsor", [{ id: MINE.sc, name: "voltra.example" }]);
  await saveConnection(T, "meta_pages", "windsor", [{ id: MINE.page, name: "Voltra Page", connector: "facebook_organic" }, { id: MINE.ig, name: "Voltra", connector: "instagram" }]);
  await saveConnection(T, "google_ads", "windsor", [{ id: MINE.gads, name: "Voltra Google Ads" }]);
  const [a, b, c, d, e] = await Promise.all(["meta_ads", "ga4", "gsc", "meta_pages", "google_ads"].map((k) => verifyConnection(T, k)));
  eq([a.status, b.status, c.status, d.status, e.status], ["ready", "ready", "ready", "ready", "ready"], "all five verify ready");
  const ev = (b.check_result!.sample as { events: { name: string; count: number; key_events: number }[] }).events;
  ok(ev.some((x) => x.name === "generate_lead" && x.key_events > 0) && ev[0].name === "page_view", "GA4 check lists the property's events for the lead picker", ev);
  ok(c.check_result!.rows > 0 && c.check_result!.to <= windowOf(1, 3).to, "GSC check looks behind the ~3-day lag");

  // No key at all (brand vault emptied, shared store unreadable by design in this test)
  await sys(`delete from credentials where tenant_id = $1 and kind = 'windsor'`, [T]);
  const nk = await runCheck(T, { key: "ga4", route: "windsor", accounts: [{ id: MINE.ga, name: "x" }] });
  ok(!nk.ok && /No Windsor.ai API key/.test(nk.message), "no key → says so", nk);
  await tx([T], (q) => putCredential(q, T, "windsor", { api_key: FAKE_KEY }));

  const dv = await (async () => { await saveConnection(f.tenantId, "ga4", "windsor", [{ id: MINE.ga, name: "x" }]); return verifyConnection(f.tenantId, "ga4"); })();
  ok(dv.status === "error" && /demo brand/i.test(dv.check_result!.message), "demo brand is never checked against real accounts");
}

section("5 · pullAll → ad_rows / ga4_rows / gsc_rows (scoped, window replaced)");
{
  await tx([T], (q) => q.q(`insert into ad_rows (tenant_id, source, platform, campaign, date, spend) values ($1,'upload','meta','Uploaded history', current_date - 5, 123)`, [T]));
  calls.length = 0;
  const log: string[] = [];
  const r = await pullAll(T, { days: 10, onLog: (l) => log.push(l) });
  ok(r.ok, "pullAll ok", r.messages);
  ok(calls.filter((c) => c.url.host === "connectors.windsor.ai").every((c) => !!c.url.searchParams.get("select_accounts")), "no unscoped Windsor call during a pull");
  ok(log.length > 0 && log.some((l) => /Meta Ad accounts: .* rows/.test(l)), "progress is logged per chunk");

  const metaRows = await count(T, `select count(*)::int n from ad_rows where tenant_id = $1 and platform = 'meta' and source = 'windsor'`);
  eq(metaRows, 10 * 3, "Meta: ad × placement × day rows for the selected account only");
  eq(await count(T, `select count(*)::int n from ad_rows where tenant_id = $1 and account_id = $2`, [OTHER]), 0, "no row for the unselected account in ad_rows");
  eq(r.rows.ads, 10 * 3 + 10 * 2, "result counts ads rows (Meta + Google Ads)");
  const one = await tx([T], (q) => q.one<Record<string, unknown>>(`select medium, campaign_objective, adset, ad, audience, narrative, spend, clicks, leads, conversions, video_views, account_id from ad_rows where tenant_id = $1 and platform='meta' and medium = 'Instagram Reels' limit 1`, [T]));
  eq([one?.medium, one?.campaign_objective, one?.adset, one?.ad, one?.account_id], ["Instagram Reels", "OUTCOME_LEADS", "LAL 1% test riders", "Range video A", MINE.fb], "Meta row: medium, objective, ad set, ad");
  ok(/150 km on one charge — Book a test ride today\./.test(String(one?.narrative)), "Meta row: narrative from creative title + body", one?.narrative);
  ok(/Age 22–45/.test(String(one?.audience)) && /Men/.test(String(one?.audience)) && /Pune, Indore/.test(String(one?.audience)) && /Advantage\+ audience/.test(String(one?.audience)), "Meta row: audience from ad set targeting", one?.audience);
  eq([one?.spend, one?.clicks, one?.leads, one?.video_views], [1000, 400, 20, 9000], "Meta row: link clicks, leads not double counted (20, not 40 or 47)");
  const feed = await tx([T], (q) => q.one<Record<string, unknown>>(`select clicks, leads from ad_rows where tenant_id = $1 and medium = 'Facebook Feed' limit 1`, [T]));
  eq([feed?.clicks, feed?.leads], [0, 6], "null link_clicks → 0 link clicks; pixel-only leads counted once");
  const cust = await tx([T], (q) => q.one<Record<string, unknown>>(`select leads, medium from ad_rows where tenant_id = $1 and campaign = 'VM-Custom-Conv' limit 1`, [T]));
  eq([cust?.leads, cust?.medium], [12, "Facebook Stories"], "leads campaign with no standard lead → custom conversions are its leads");
  ok(r.messages.some((m) => /custom pixel conversions are counted as leads/.test(m)), "that rule is stated in the pull message");

  const ga = await tx([T], (q) => q.q<Record<string, unknown>>(`select platform, medium, adset, narrative, leads, conversions from ad_rows where tenant_id = $1 and platform='google_ads' and date = current_date - 1 order by campaign`, [T]));
  eq(ga.map((x) => `${x.medium}|${x.adset}|${x.leads}`), ["Performance Max||14", "Search|Brand exact|9"], "Google Ads rows (PMax kept, conversions as leads)");
  eq(ga[1].narrative, "Voltra Electric Scooters | Book A Test Ride | EMI From ₹1,999", "Google Ads narrative from RSA headlines");
  ok(r.messages.some((m) => /Google Ads reports conversions, not leads/.test(m)), "Google leads assumption is stated");

  eq(await count(T, `select count(*)::int n from ga4_rows where tenant_id = $1 and hour is null and sessions > 0`), 10 * 2, "GA4: daily rows");
  eq(await count(T, `select count(*)::int n from ga4_rows where tenant_id = $1 and property_id <> $2`, [MINE.ga]), 0, "GA4: only the selected property");
  const g1 = await tx([T], (q) => q.one<Record<string, unknown>>(`select channel, source_medium, campaign, landing_page, device, city, sessions, users, new_users, views, key_events from ga4_rows where tenant_id = $1 and channel = 'Paid Social' and sessions > 0 limit 1`, [T]));
  eq(g1, { channel: "Paid Social", source_medium: "facebook / cpc", campaign: "VM-Leads-Pune", landing_page: "/test-ride", device: "mobile", city: "Pune", sessions: 300, users: 270, new_users: 210, views: 600, key_events: 15 }, "GA4 row normalised (device = category, not handset model)");
  eq(await count(T, `select coalesce(sum(leads),0)::int n from ga4_rows where tenant_id = $1`), 10 * 11, "GA4 leads = generate_lead events only (default)");
  eq(await count(T, `select coalesce(sum(sessions),0)::int n from ga4_rows where tenant_id = $1`), 10 * 420, "GA4 sessions unchanged by lead rows");

  eq(await count(T, `select count(*)::int n from gsc_rows where tenant_id = $1`), 10 * 2, "GSC rows");
  const s1 = await tx([T], (q) => q.one<Record<string, unknown>>(`select site, query, page, clicks, impressions, position from gsc_rows where tenant_id = $1 order by clicks desc limit 1`, [T]));
  eq(s1, { site: "voltra.example", query: "voltra scooter", page: "https://voltra.example/", clicks: 40, impressions: 400, position: 1.4 }, "GSC row normalised");
  eq(r.rows, { ads: 50, ga4: 30, gsc: 20 }, "PullResult.rows");
  eq(await count(T, `select count(*)::int n from social_rows where tenant_id = $1`), 20, "organic rows for the Page and the Instagram profile");
  const ig = await tx([T], (q) => q.one<Record<string, unknown>>(`select reach, followers, new_followers from social_rows where tenant_id = $1 and platform='instagram' limit 1`, [T]));
  eq(ig, { reach: 5000, followers: null, new_followers: 17 }, "a metric the source did not return stays null, not 0");

  // Replace, don't append
  const again = await pullAll(T, { days: 10 });
  eq(again.rows, { ads: 50, ga4: 30, gsc: 20 }, "second pull returns the same counts");
  eq(await count(T, `select count(*)::int n from ad_rows where tenant_id = $1 and source = 'windsor'`), 50, "window replaced, not appended (ad_rows)");
  eq(await count(T, `select count(*)::int n from ga4_rows where tenant_id = $1`), 30, "window replaced (ga4_rows)");
  eq(await count(T, `select count(*)::int n from gsc_rows where tenant_id = $1`), 20, "window replaced (gsc_rows)");
  eq(await count(T, `select count(*)::int n from ad_rows where tenant_id = $1 and source = 'upload'`), 1, "uploaded rows are never touched");

  // A source that fails mid-pull keeps what was stored and reports the failure
  wstate.fail = { searchconsole: { error: "Internal upstream error", code: "error" } };
  const part = await pullAll(T, { days: 10 });
  ok(!part.ok && part.messages.some((m) => /Google Search Console: .*failed/.test(m)), "failed source → ok:false with the reason", part.messages);
  eq(await count(T, `select count(*)::int n from gsc_rows where tenant_id = $1`), 20, "a failed pull does not wipe the stored window");
  wstate.fail = undefined;

  // Even if Windsor ignored select_accounts, nothing foreign is stored
  wstate.ignoreScope = true;
  await pullAll(T, { days: 3 });
  eq(await count(T, `select count(*)::int n from ad_rows where tenant_id = $1 and account_id <> $2 and source = 'windsor' and platform = 'meta'`, [MINE.fb]), 0, "defence in depth: unselected accounts dropped even if the server-side scope failed");
  eq(await count(T, `select count(*)::int n from ga4_rows where tenant_id = $1 and property_id <> $2`, [MINE.ga]), 0, "…also for GA4");
  wstate.ignoreScope = false;

  // Brand-chosen lead events
  await tx([T], (q) => q.q(`update connections set config = config || '{"lead_events":["generate_lead","book_test_ride"]}' where tenant_id = $1 and key = 'ga4'`, [T]));
  await pullAll(T, { days: 10 });
  eq(await count(T, `select coalesce(sum(leads),0)::int n from ga4_rows where tenant_id = $1`), 10 * 15, "GA4 leads follow the brand's chosen lead events");
  const lp = (await getConnection(T, "ga4"))!.config.last_pull!;
  ok(lp.ok && lp.rows === 30 && /Leads = GA4 events named generate_lead, book_test_ride/.test(lp.message), "last pull recorded on the connection", lp);

  // Only READY connections are pulled
  await sys(`update connections set status = 'error' where tenant_id = $1 and key = 'gsc'`, [T]);
  calls.length = 0;
  await pullAll(T, { days: 3 });
  eq(calls.filter((c) => c.url.pathname === "/searchconsole").length, 0, "a connection that is not ready is not pulled");
  await sys(`update connections set status = 'ready' where tenant_id = $1 and key = 'gsc'`, [T]);
}

section("6 · pullFirstParty (hourly GA4 + GSC) and the demo brand");
{
  calls.length = 0;
  const r = await pullFirstParty(T);
  ok(r.ok && r.rows.ads === 0 && r.rows.ga4 > 0 && r.rows.gsc > 0, "pullFirstParty pulls GA4 + GSC only", r);
  eq(calls.filter((c) => c.url.pathname === "/facebook" || c.url.pathname === "/google_ads").length, 0, "no ad platform call in the hourly refresh");
  ok(calls.filter((c) => c.url.pathname === "/googleanalytics4").every((c) => (c.url.searchParams.get("fields") ?? "").includes("hour")), "GA4 requested at hourly grain");
  const hourly = await tx([T], (q) => q.q<{ d: string; hourly: number; daily: number }>(`select to_char(date,'YYYY-MM-DD') d, count(*) filter (where hour is not null)::int hourly, count(*) filter (where hour is null)::int daily from ga4_rows where tenant_id = $1 group by 1 order by 1 desc`, [T]));
  ok(hourly.slice(0, 3).every((x) => x.hourly > 0 && x.daily === 0), "last 3 days (incl. today) hold hourly rows only", hourly.slice(0, 4));
  ok(hourly.slice(3).every((x) => x.hourly === 0 && x.daily > 0), "older days keep daily rows — one grain per date");
  const hrs = await tx([T], (q) => q.q<{ hour: number }>(`select distinct hour from ga4_rows where tenant_id = $1 and hour is not null order by 1`, [T]));
  eq(hrs.map((h) => h.hour), [9, 21], "hour stored as an integer");

  calls.length = 0;
  const d = await pullAll(f.tenantId, { days: 5 });
  ok(d.ok && d.rows.ads === 0 && /demo data/i.test(d.messages.join(" ")) && calls.length === 0, "demo brand: pull is a no-op that says 'demo data' and calls nothing", d);
  const d2 = await pullFirstParty(f.tenantId);
  ok(d2.ok && /demo data/i.test(d2.messages.join(" ")), "demo brand: pullFirstParty no-op");

  const sum = await connectionSummary(T);
  const m = sum.find((s) => s.key === "meta_ads")!;
  eq(Object.keys(m).sort(), ["accounts", "key", "label", "route", "status"], "connectionSummary shape");
  eq([m.label, m.route, m.status, m.accounts], ["Meta Ad accounts", "windsor", "ready", [{ id: MINE.fb, name: "Voltra Motors Ads" }]], "connectionSummary values");
}

section("7 · direct route: Google service account (JWT) + GA4 / Search Console APIs");
let tokenCalls = 0;
let google: Handler = () => undefined;
const { privateKey, publicKey } = crypto.generateKeyPairSync("rsa", { modulusLength: 2048 });
const SA = { type: "service_account", project_id: "pcm-test", private_key_id: "kid123", private_key: privateKey.export({ type: "pkcs8", format: "pem" }).toString(), client_email: "pcm-reader@pcm-test.iam.gserviceaccount.com", token_uri: "https://oauth2.googleapis.com/token" };
{
  let threw = "";
  try { parseServiceAccountKey('{"type":"authorized_user"}'); } catch (e) { threw = (e as Error).message; }
  ok(/not a service account/.test(threw), "user credential rejected with a clear reason");
  try { parseServiceAccountKey("{nope"); } catch (e) { threw = (e as Error).message; }
  ok(/isn't valid JSON/.test(threw), "invalid JSON rejected");
  const key = parseServiceAccountKey(JSON.stringify({ ...SA, private_key: SA.private_key.replace(/\n/g, "\\n") }));
  ok(key.private_key.includes("\n"), "escaped newlines in the pasted key are restored");
  const jwt = buildAssertion(key, undefined, 1_800_000_000);
  const [h, c, s] = jwt.split(".");
  const head = JSON.parse(Buffer.from(h, "base64url").toString());
  const claims = JSON.parse(Buffer.from(c, "base64url").toString());
  eq([head.alg, head.typ, head.kid], ["RS256", "JWT", "kid123"], "JWT header");
  eq([claims.iss, claims.aud, claims.iat, claims.exp], [SA.client_email, "https://oauth2.googleapis.com/token", 1_800_000_000, 1_800_003_600], "JWT claims");
  ok(/analytics\.readonly/.test(claims.scope) && /webmasters\.readonly/.test(claims.scope), "read-only scopes only");
  ok(crypto.createVerify("RSA-SHA256").update(`${h}.${c}`).verify(publicKey, s, "base64url"), "JWT signature verifies against the public key (node:crypto)");

  eq(ga4ReportBody({ from: "2026-11-01", to: "2026-11-02" }).dimensions, ["date", "sessionDefaultChannelGroup", "sessionSourceMedium", "sessionCampaignName", "landingPage", "deviceCategory", "city"].map((name) => ({ name })), "GA4 daily report dimensions");
  const hb = ga4ReportBody({ from: "2026-11-01", to: "2026-11-02", hourly: true, events: ["generate_lead"] }) as { dimensions: { name: string }[]; dimensionFilter: unknown };
  ok(hb.dimensions[0].name === "dateHour" && !hb.dimensions.some((d) => d.name === "city") && JSON.stringify(hb.dimensionFilter).includes("generate_lead"), "GA4 hourly lead-event report body");

  google = async (url, init) => {
    if (url.host === "oauth2.googleapis.com" && url.pathname === "/token") {
      const body = new URLSearchParams(String(init?.body));
      if (body.get("grant_type") === "urn:ietf:params:oauth:grant-type:jwt-bearer") {
        tokenCalls++;
        const [hh, cc, ss] = (body.get("assertion") ?? "").split(".");
        return crypto.createVerify("RSA-SHA256").update(`${hh}.${cc}`).verify(publicKey, ss, "base64url") ? json({ access_token: "ya29.sa-token", expires_in: 3600 }) : json({ error: "invalid_grant", error_description: "bad signature" }, 400);
      }
      return;
    }
    const authz = (init?.headers as Record<string, string> | undefined)?.authorization;
    if (url.host === "analyticsadmin.googleapis.com") return authz === "Bearer ya29.sa-token" ? json({ accountSummaries: [{ displayName: "Voltra", propertySummaries: [{ property: "properties/424242", displayName: "Voltra web" }] }] }) : json({ error: { message: "unauth" } }, 401);
    if (url.host === "analyticsdata.googleapis.com") {
      if (url.pathname.includes("/properties/403403")) return json({ error: { code: 403, message: "User does not have sufficient permissions for this property." } }, 403);
      const b = JSON.parse(String(init?.body));
      const dims = (b.dimensions as { name: string }[]).map((d) => d.name);
      const mets = (b.metrics as { name: string }[]).map((m) => m.name);
      const dv = (date: string) => dims.map((d) => ({ value: d === "date" ? date : d === "dateHour" ? `${date}13` : d === "eventName" ? "generate_lead" : d === "sessionDefaultChannelGroup" ? "Paid Search" : d === "sessionSourceMedium" ? "google / cpc" : d === "deviceCategory" ? "mobile" : d === "city" ? "(not set)" : d === "landingPage" ? "/emi" : "VM-Search-Brand" }));
      const mv = mets.map((m) => ({ value: m === "sessions" ? "50" : m === "eventCount" ? "3" : m === "keyEvents" ? "4" : "7" }));
      const ds = days(b.dateRanges[0].startDate, b.dateRanges[0].endDate).map((d) => d.replace(/-/g, ""));
      return json({ dimensionHeaders: dims.map((name) => ({ name })), metricHeaders: mets.map((name) => ({ name })), rows: ds.map((d) => ({ dimensionValues: dv(d), metricValues: mv })), rowCount: ds.length });
    }
    if (url.host === "www.googleapis.com" && url.pathname === "/webmasters/v3/sites") return json({ siteEntry: [{ siteUrl: "sc-domain:voltra.example", permissionLevel: "siteFullUser" }, { siteUrl: "https://x.example/", permissionLevel: "siteUnverifiedUser" }] });
    if (url.host === "www.googleapis.com" && url.pathname.includes("/searchAnalytics/query")) {
      const b = JSON.parse(String(init?.body));
      ok(decodeURIComponent(url.pathname).includes("sc-domain:voltra.example"), "GSC site id is URL-encoded in the path");
      return json({ rows: days(b.startDate, b.endDate).map((d) => ({ keys: b.dimensions.length === 1 ? [d] : [d, "voltra emi", "https://voltra.example/emi"], clicks: 5, impressions: 90, position: 3.5 })) });
    }
  };
  handlers = [windsor, google];
  clearGoogleTokenCache();

  const res = await saveGoogleKey(T, JSON.stringify(SA));
  ok(res.ok && res.email === SA.client_email && /Viewer/.test(res.message), "service-account key verified with Google, then stored", res);
  const stored = await sys<{ ciphertext: string; hint: string }>(`select ciphertext, hint from credentials where tenant_id = $1 and kind = 'google_sa'`, [T]);
  ok(stored.length === 1 && !stored[0].ciphertext.includes("PRIVATE KEY") && !stored[0].ciphertext.includes(SA.client_email), "key is sealed in the vault, not stored in the clear");

  const rep = await ga4Report("ya29.sa-token", "424242", { from: "2026-11-01", to: "2026-11-02" });
  eq(rep.rows[0], { account_id: "424242", date: "20261101", session_default_channel_group: "Paid Search", session_source_medium: "google / cpc", campaign: "VM-Search-Brand", landing_page: "/emi", devicecategory: "mobile", city: "", sessions: 50, engaged_sessions: 7, totalusers: 7, newusers: 7, screen_page_views: 7, conversions: 4, ecommerce_purchases: 7, purchase_revenue: 7 }, "GA4 API rows come back in the Windsor field names");
  const nr = normalizeGa4(rep.rows, ["424242"]);
  eq([nr.rows[0].date, nr.rows[0].device, nr.rows[0].key_events, nr.rows[0].city], ["2026-11-01", "mobile", 4, ""], "…and normalise like any other route ((not set) → empty)");
  const gq = await gscQuery("ya29.sa-token", "sc-domain:voltra.example", "2026-11-01", "2026-11-03");
  eq(gq.rows[0], { account_id: "sc-domain:voltra.example", date: "2026-11-01", query: "voltra emi", page: "https://voltra.example/emi", clicks: 5, impressions: 90, position: 3.5 }, "Search Console API rows in the Windsor field names");

  // The same state machine on the direct route
  await saveConnection(T, "ga4", "direct", [{ id: "424242", name: "Voltra web" }]);
  const v = await verifyConnection(T, "ga4");
  ok(v.status === "ready" && v.route === "direct" && v.check_result!.rows === 3 && /150 sessions/.test(v.check_result!.message), "direct GA4: 1-metric report proves access → ready", v.check_result);
  await saveConnection(T, "ga4", "direct", [{ id: "403403", name: "No access" }]);
  const v2 = await verifyConnection(T, "ga4");
  ok(v2.status === "error" && /has no access/.test(v2.check_result!.message) && v2.check_result!.next!.includes(SA.client_email), "direct GA4 without access → tells the user which address to add", v2.check_result);
  await saveConnection(T, "gsc", "direct", [{ id: "sc-domain:voltra.example", name: "voltra.example" }]);
  const v3 = await verifyConnection(T, "gsc");
  ok(v3.status === "ready" && v3.check_result!.rows === 7, "direct GSC verify → ready", v3.check_result);
  await saveConnection(T, "ga4", "direct", [{ id: "424242", name: "Voltra web" }]);
  await verifyConnection(T, "ga4");
  const before = tokenCalls;
  const p = await pullAll(T, { days: 4 });
  ok(p.ok && p.rows.ga4 > 0 && p.rows.gsc === 4, "pullAll works over the direct route", p);
  eq(tokenCalls, before, "service-account token is cached, not re-minted per call");
  eq(await count(T, `select count(*)::int n from ga4_rows where tenant_id = $1 and source = 'direct' and property_id = '424242'`), 4, "direct GA4 rows stored (lead events on identical dimensions merge into the traffic row)");
  eq(await count(T, `select coalesce(sum(leads),0)::int n from ga4_rows where tenant_id = $1 and source = 'direct'`), 12, "direct GA4 leads from the lead-event report");
  eq(await count(T, `select count(*)::int n from ga4_rows where tenant_id = $1 and source = 'windsor' and date >= current_date - 4 and date < current_date`), 0, "…replacing the window whatever route wrote it before");
}

section("8 · direct route: Meta token (Graph API)");
{
  eq(flattenActions({ actions: [{ action_type: "lead", value: "7" }, { action_type: "offsite_conversion.fb_pixel_lead", value: "2" }, { action_type: "onsite_conversion.lead_grouped", value: "5" }, { action_type: "video_view", value: "100" }], action_values: [{ action_type: "purchase", value: "999.5" }] }),
    { actions_lead: 7, actions_offsite_conversion_fb_pixel_lead: 2, actions_onsite_conversion_lead_grouped: 5, actions_video_view: 100, action_values_purchase: 999.5 }, "Graph actions flattened to the Windsor column names");
  const TOKEN = "EAAB" + "x".repeat(60);
  let tokenInUrl = false;
  const meta: Handler = (url, init) => {
    if (url.host !== "graph.facebook.com") return;
    if (url.href.includes(TOKEN)) tokenInUrl = true;
    const authz = (init?.headers as Record<string, string> | undefined)?.authorization;
    if (authz !== `Bearer ${TOKEN}`) return json({ error: { message: "Invalid OAuth access token.", code: 190 } }, 400);
    if (url.pathname === "/me") return json({ id: "77", name: "PCM System User" });
    if (url.pathname === "/me/adaccounts") return json({ data: [{ id: "act_4242", account_id: "4242", name: "Voltra Direct", account_status: 1, currency: "INR" }] });
    if (url.pathname === "/act_4242/insights") {
      const tr = JSON.parse(url.searchParams.get("time_range")!);
      const page2 = url.searchParams.get("after") === "p2";
      const ds = days(tr.since, tr.until);
      const half = Math.ceil(ds.length / 2);
      const light = !(url.searchParams.get("fields") ?? "").includes("actions");
      const rows = (page2 ? ds.slice(half) : ds.slice(0, half)).map((d) => ({ campaign_name: "VM-Direct-Leads", objective: "OUTCOME_LEADS", adset_name: "Broad", ad_name: "Carousel", publisher_platform: light ? undefined : "instagram", platform_position: light ? undefined : "feed", date_start: d, date_stop: d, spend: "250.5", impressions: "9000", reach: "7000", clicks: "120", inline_link_clicks: "80", actions: [{ action_type: "lead", value: "4" }, { action_type: "onsite_conversion.lead_grouped", value: "4" }] }));
      const next = new URL(url.href);
      next.searchParams.set("after", "p2");
      return json({ data: rows, paging: page2 || ds.length < 2 ? {} : { next: next.href } });
    }
    if (url.pathname === "/act_4242/ads") return json({ data: [{ name: "Carousel", campaign: { name: "VM-Direct-Leads" }, adset: { name: "Broad", targeting: { age_min: 25, age_max: 44, geo_locations: { countries: ["IN"] } } }, creative: { title: "Ride electric", body: "Zero fuel bills." } }] });
  };
  handlers = [windsor, meta, google];
  let threw = "";
  try { await saveMetaToken(T, "EAAB" + "y".repeat(60)); } catch (e) { threw = (e as ConnectError).message; }
  ok(/invalid or has expired/.test(threw), "a token Meta rejects is not saved");
  const s = await saveMetaToken(T, TOKEN);
  ok(s.ok && /PCM System User/.test(s.message), "Meta token verified with /me, then stored");
  const ins = await metaInsights(TOKEN, "4242", { from: "2026-11-01", to: "2026-11-04", level: "ad", placements: true });
  eq(ins.rows.length, 4, "insights follow paging.next");
  await saveConnection(T, "meta_ads", "direct", [{ id: "4242", name: "Voltra Direct" }]);
  const v = await verifyConnection(T, "meta_ads");
  ok(v.status === "ready" && v.check_result!.rows === 7, "direct Meta verify (insights call) → ready", v.check_result);
  const p = await pullAll(T, { days: 6 });
  ok(p.ok, "pullAll over the direct Meta route", p.messages);
  const row = await tx([T], (q) => q.one<Record<string, unknown>>(`select source, medium, campaign_objective, adset, ad, narrative, audience, spend, clicks, leads, account_id from ad_rows where tenant_id = $1 and source = 'direct' and platform = 'meta' limit 1`, [T]));
  eq(row, { source: "direct", medium: "Instagram Feed", campaign_objective: "OUTCOME_LEADS", adset: "Broad", ad: "Carousel", narrative: "Ride electric — Zero fuel bills.", audience: "Age 25–44 · All genders · IN", spend: 250.5, clicks: 80, leads: 4, account_id: "4242" }, "direct Meta rows normalise identically (leads 4, not 8)");
  ok(!tokenInUrl, "the Meta token travels in a header, never in a URL");
  const ov = JSON.stringify(await overview(T));
  ok(!ov.includes(TOKEN) && !ov.includes(FAKE_KEY) && !ov.includes("PRIVATE KEY") && !ov.includes("ya29"), "the page payload contains no secret");
  ok(ov.includes(SA.client_email), "…but does show the service-account address the user must grant access to");
}

section("9 · OAuth route (last resort): URL, state, token exchange");
{
  const u = new URL(buildAuthUrl("google", { client_id: "abc.apps.googleusercontent.com" }, "http://localhost:5050/api/oauth/google/callback", "STATE1"));
  eq([u.origin + u.pathname, u.searchParams.get("client_id"), u.searchParams.get("redirect_uri"), u.searchParams.get("response_type"), u.searchParams.get("access_type"), u.searchParams.get("state")],
    ["https://accounts.google.com/o/oauth2/v2/auth", "abc.apps.googleusercontent.com", "http://localhost:5050/api/oauth/google/callback", "code", "offline", "STATE1"], "Google consent URL");
  eq(u.searchParams.get("scope"), GOOGLE_OAUTH_SCOPES.join(" "), "Google scopes are read-only analytics + search console");
  ok(!/adwords|analytics\.edit|webmasters(?!\.readonly)/.test(u.searchParams.get("scope")!), "no write scope requested");
  const m = new URL(buildAuthUrl("meta", { client_id: "1234567890" }, "http://localhost:5050/api/oauth/meta/callback", "STATE2"));
  ok(m.host === "www.facebook.com" && m.pathname.endsWith("/dialog/oauth") && m.searchParams.get("scope")!.includes("ads_read") && !m.searchParams.get("scope")!.includes("ads_management") && m.searchParams.get("state") === "STATE2", "Meta consent URL (read scopes only)");

  const base = { provider: "google" as const, tenantId: T, userId: "u1", redirect: "http://localhost:5050/api/oauth/google/callback" };
  const s1 = newState(base);
  ok(s1.length >= 32 && s1 !== newState(base), "state is random");
  eq(takeState(s1, "google", s1).tenantId, T, "valid state + matching cookie accepted");
  const expect = (fn: () => unknown, re: RegExp, name: string) => { let msg = ""; try { fn(); } catch (e) { msg = (e as Error).message; } ok(re.test(msg), name, msg); };
  expect(() => takeState(s1, "google", s1), /expired or was already used/, "state is single-use (replay rejected)");
  const s2 = newState(base);
  expect(() => takeState(s2, "google", "someone-elses-cookie"), /did not start in this browser/, "state without the matching cookie rejected (CSRF)");
  expect(() => takeState(s2, "google", s2), /expired or was already used/, "…and a rejected state is burnt");
  const s3 = newState(base);
  expect(() => takeState(s3, "meta", s3), /expired or was already used/, "state for another provider rejected");
  const s4 = newState(base, Date.now() - 16 * 60_000);
  expect(() => takeState(s4, "google", s4), /expired or was already used/, "state older than 15 minutes rejected");
  expect(() => takeState("never-issued", "google", "never-issued"), /expired or was already used/, "unknown state rejected");

  let threw = "";
  try { await startOAuth(T, "u1", "google", "http://localhost:5050"); } catch (e) { threw = (e as Error).message; }
  ok(/No Google OAuth client is saved/.test(threw), "sign-in cannot start without the agency's OAuth app");
  try { await saveOAuthApp(T, "google", { client_id: "not-a-client-id", client_secret: "x" }); } catch (e) { threw = (e as Error).message; }
  ok(/doesn't look like a Google OAuth client id/.test(threw), "OAuth client id shape checked");
  await saveOAuthApp(T, "google", { client_id: "abc.apps.googleusercontent.com", client_secret: "GOCSPX-secret" });
  await saveOAuthApp(T, "meta", { client_id: "1234567890", client_secret: "meta-secret" });

  const idToken = `x.${Buffer.from(JSON.stringify({ email: "marketer@voltra.example" })).toString("base64url")}.y`;
  let refreshes = 0;
  let mode: "ok" | "norefresh" | "denied" = "ok";
  const oauth: Handler = (url, init) => {
    if (url.host === "oauth2.googleapis.com" && url.pathname === "/token") {
      const b = new URLSearchParams(String(init?.body));
      if (b.get("grant_type") === "authorization_code") {
        if (mode === "denied" || b.get("code") !== "good-code") return json({ error: "invalid_grant", error_description: "Bad Request" }, 400);
        eq([b.get("client_id"), b.get("client_secret"), b.get("redirect_uri")], ["abc.apps.googleusercontent.com", "GOCSPX-secret", "http://localhost:5050/api/oauth/google/callback"], "code exchange sends client id, secret and the same redirect URI");
        return json({ access_token: "ya29.user", ...(mode === "norefresh" ? {} : { refresh_token: "1//refresh-xyz" }), id_token: idToken, scope: GOOGLE_OAUTH_SCOPES.join(" "), expires_in: 3599 });
      }
      if (b.get("grant_type") === "refresh_token") {
        refreshes++;
        return b.get("refresh_token") === "1//refresh-xyz" ? json({ access_token: "ya29.refreshed", expires_in: 3599 }) : json({ error: "invalid_grant" }, 400);
      }
    }
    if (url.host === "graph.facebook.com" && url.pathname === "/oauth/access_token") {
      if (url.searchParams.get("grant_type") === "fb_exchange_token") return url.searchParams.get("fb_exchange_token") === "short-token" ? json({ access_token: "long-lived-token", expires_in: 5184000 }) : json({ error: { message: "bad" } }, 400);
      return url.searchParams.get("code") === "fb-code" && url.searchParams.get("client_secret") === "meta-secret" ? json({ access_token: "short-token" }) : json({ error: { message: "Error validating verification code." } }, 400);
    }
    if (url.host === "graph.facebook.com" && url.pathname === "/me") return json({ id: "1", name: "Asha Marketer" });
    if (url.host === "graph.facebook.com" && url.pathname === "/me/permissions") return json({ data: [{ permission: "ads_read", status: "granted" }, { permission: "pages_show_list", status: "granted" }, { permission: "read_insights", status: "declined" }] });
  };
  handlers = [oauth, windsor];

  const app = { client_id: "abc.apps.googleusercontent.com", client_secret: "GOCSPX-secret" };
  const ex = await exchangeCode("google", app, "good-code", base.redirect);
  eq([ex.token, ex.email], [{ refresh_token: "1//refresh-xyz" }, "marketer@voltra.example"], "Google: refresh token kept, account e-mail read from the id token");
  mode = "norefresh";
  try { await exchangeCode("google", app, "good-code", base.redirect); threw = ""; } catch (e) { threw = (e as Error).message; }
  ok(/didn't return a refresh token/.test(threw), "Google without a refresh token → clear error");
  mode = "ok";
  try { await exchangeCode("google", app, "bad-code", base.redirect); threw = ""; } catch (e) { threw = (e as Error).message; }
  ok(/Google refused the sign-in/.test(threw), "Google refusing the code → clear error");
  const mx = await exchangeCode("meta", { client_id: "1234567890", client_secret: "meta-secret" }, "fb-code", "http://localhost:5050/api/oauth/meta/callback");
  ok(mx.token.access_token === "long-lived-token" && !!mx.token.expires_at && mx.email === "Asha Marketer" && mx.scopes === "ads_read,pages_show_list", "Meta: short token swapped for a long-lived one; granted scopes recorded", mx);

  // Full flow: start → callback → sealed token → usable access token
  const st = await startOAuth(T, "u1", "google", "http://localhost:5050");
  const su = new URL(st.url);
  ok(su.searchParams.get("state") === st.state && su.searchParams.get("redirect_uri") === "http://localhost:5050/api/oauth/google/callback", "start URL carries the state and the localhost:5050 redirect URI");
  try { await finishOAuth("google", st.state, "good-code", "wrong-cookie"); threw = ""; } catch (e) { threw = (e as Error).message; }
  ok(/did not start in this browser/.test(threw), "callback with a mismatched cookie is refused before any token exchange");
  const st2 = await startOAuth(T, "u1", "google", "http://localhost:5050");
  const fin = await finishOAuth("google", st2.state, "good-code", st2.state);
  eq([fin.tenantId, fin.email], [T, "marketer@voltra.example"], "callback binds the token to the brand that started the flow");
  const oc = await sys<{ ciphertext: string; account_email: string; scopes: string }>(`select ciphertext, account_email, scopes from oauth_connections where tenant_id = $1 and provider = 'google'`, [T]);
  ok(oc.length === 1 && !oc[0].ciphertext.includes("refresh-xyz") && oc[0].account_email === "marketer@voltra.example", "token sealed in oauth_connections (ciphertext does not contain it)");
  eq(await oauthAccessToken(T, "google"), "ya29.refreshed", "access token minted from the sealed refresh token");
  ok(refreshes === 1, "one refresh call");
  const ovw = await overview(T, "http://localhost:5050");
  eq(ovw.redirect, { google: "http://localhost:5050/api/oauth/google/callback", meta: "http://localhost:5050/api/oauth/meta/callback" }, "redirect URIs shown for registration");
  ok(ovw.credentials.oauth.google.connected && ovw.credentials.oauth.google.account === "marketer@voltra.example" && !JSON.stringify(ovw).includes("GOCSPX"), "overview shows the signed-in account, never the client secret");
  eq([ovw.readiness.required, ovw.readiness.requiredReady, ovw.readiness.anyReady], [4, 4, true], "readiness: 4 of 4 required ready");
}

section("10 · saving a Windsor key");
{
  handlers = [windsor];
  let threw = "";
  try { await saveWindsorKey(T, "definitely-not-the-key-000"); } catch (e) { threw = (e as Error).message; }
  ok(/rejected this API key/.test(threw), "a key Windsor rejects is not saved");
  const r = await saveWindsorKey(T, FAKE_KEY);
  ok(r.ok, "a working key is verified, then saved");
  const o = await overview(T);
  eq(o.credentials.windsor, { configured: true, source: "brand" }, "overview reports the key as configured (brand vault)");
  const od = await overview(f.tenantId);
  ok(od.demo === true && od.credentials.windsor.configured === false, "demo brand: no key leaks in from the machine's shared store in tests");
}

console.log(`\n${failN ? "FAILED" : "ALL PASSED"} — ${pass} passed, ${failN} failed`);
process.exit(failN ? 1 : 0);
