// S1 (Connect + providers) test. Runs against a SCRATCH database and makes NO outward call: global
// fetch is replaced by a stub that throws on any URL a test did not explicitly stub, and Windsor (which
// does not use fetch) is sent to a local stand-in that answers from the same stubs.
//   SCM_DATA_DIR=$(mktemp -d) SCM_LLM=off SCM_PROVIDERS=off SCM_AUTO_PULL=off SCM_SCHEDULER=off node --conditions=react-server --import tsx scripts/s1-test.mts
import assert from "node:assert/strict";
import http from "node:http";
import { fixture } from "./_fixture.mts";
import { sys, tx } from "@/server/db";
import { createTenant } from "@/server/tenants";
import { putCredential } from "@/server/vault";
import { serviceKey } from "@/server/llm";
import { decodeBasic, dfsBasicToken } from "@/server/providers/keys";
import {
  ProviderUnavailable, ahrefs, ahrefsReason, apifyReason, apifyRun, cacheHash, canonical, clearProviderStatusCache, dfs, dfsReason, estimateBuildCost, estimateUnits, pagespeed, parsePagespeed, providerDetail, providerStatus,
} from "@/server/providers";
import { foldGa4, foldGsc, normalizeGa4, normalizeGa4Events, normalizeGa4Pages, normalizeGsc, normalizeGscPages, landingIndex, weekStart } from "@/server/connect/normalize";
import { internalPath, reconstructPaths } from "@/server/connect/paths";
import { bigQueryPaths, parseBigQueryLinks, parseBigQueryRows, pathsSql, toPathRows } from "@/server/connect/bigquery";
import { ga4ReportBody, ga4Rows, gscBody, gscRows } from "@/server/connect/google";
import { GOOGLE_OAUTH_SCOPES, buildAuthUrl, newState, takeState } from "@/server/connect/oauth";
import { historyMonths, hostShare, propertyMatch, runCheck, verifyConnection } from "@/server/connect/verify";
import { aggregateLog, parseLogLine } from "@/server/connect/logs";
import { FULL_DAYS, tiers, windows } from "@/server/connect/pull";
import { anonymisedShare, connectionSummary, pullAll, pullFirstParty } from "@/server/connect";
import { overview } from "@/server/connect";
import { pullHistory, pullIfStale, startPull, waitForPull } from "@/server/connect/api";
import { getConnection, mergeConfig, saveConnection, setStatus, storedCounts } from "@/server/connect/store";
import { CATALOG, REQUIRED_KEYS } from "@/server/connect/catalog";
import { keyStatus, testKey } from "@/server/settings";

let passed = 0;
const ok = (name: string) => { passed++; console.log(`  ✓ ${name}`); };
const section = (s: string) => console.log(`\n${s}`);

// ───────────── fetch stub: nothing leaves this process ─────────────
type Stub = (url: URL, init?: RequestInit) => unknown;
const realFetch = globalThis.fetch;
let stubs: [RegExp, Stub][] = [];
const calls: string[] = [];
globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
  const url = new URL(String(input instanceof Request ? input.url : input));
  const hit = stubs.find(([re]) => re.test(url.origin + url.pathname));
  if (!hit) throw new Error(`UNSTUBBED outward call blocked by the test: ${url.origin}${url.pathname}`);
  calls.push(url.origin + url.pathname);
  const out = await hit[1](url, init);
  if (out instanceof Response) return out;
  return new Response(JSON.stringify(out), { status: 200, headers: { "content-type": "application/json" } });
}) as typeof fetch;
const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
void realFetch;
// windsor.ts opens its own node:https connection (fetch gives up on Windsor's slow answers), so the fetch stub
// never sees it: left alone, the "stubbed" Windsor calls below reach the real API with the test key. This local
// server stands in for connectors.windsor.ai and answers each request from the stub table above.
const windsorStandIn = http.createServer(async (req, res) => {
  try {
    const r = await fetch(`https://connectors.windsor.ai${req.url}`);
    res.writeHead(r.status, { "content-type": "application/json" }).end(await r.text());
  } catch (e) {
    res.writeHead(500, { "content-type": "application/json" }).end(JSON.stringify({ error: `test stub: ${(e as Error).message}` }));
  }
});
await new Promise<void>((r) => windsorStandIn.listen(0, "127.0.0.1", r));
windsorStandIn.unref();
process.env.SCM_WINDSOR_BASE = `http://127.0.0.1:${(windsorStandIn.address() as { port: number }).port}`;

const DAY = 864e5;
const iso = (t: number) => new Date(t).toISOString().slice(0, 10);
const today = Date.UTC(new Date().getUTCFullYear(), new Date().getUTCMonth(), new Date().getUTCDate());

async function main() {
  // ══════════ 1. keys ══════════
  section("Keys — the DataForSEO base64 trap");
  const plain = dfsBasicToken("user@example.com", "s3cretKey12345");
  assert.equal(Buffer.from(plain!, "base64").toString(), "user@example.com:s3cretKey12345");
  const blob = Buffer.from("user@example.com:s3cretKey12345").toString("base64");
  assert.equal(dfsBasicToken("user@example.com", blob), blob, "an already-encoded key must not be encoded twice (login box also filled)");
  assert.equal(dfsBasicToken("", blob), blob, "an already-encoded key works with an empty login");
  assert.equal(dfsBasicToken("", "Basic " + blob), blob, "a pasted 'Basic …' header is cleaned");
  assert.equal(dfsBasicToken("", "s3cretKey12345"), null, "a plain password without a login is not usable");
  assert.equal(decodeBasic("abcdefgh12345678"), null, "a plain 16-character key that happens to look like base64 is not decoded");
  ok("base64(login:password) is used as it is; a plain password is combined with the login; never double-encoded");

  // ══════════ 2. pure normalisers ══════════
  section("Normalisers");
  const gscRaw = [
    { account_id: "sc-domain:brand.test", date: "2026-11-01", query: "alpha", page: "https://brand.test/a", country: "IND", device: "MOBILE", clicks: 5, impressions: 100, position: 4 },
    { account_id: "sc-domain:brand.test", date: "2026-11-01", query: "alpha", page: "https://brand.test/a", country: "IND", device: "MOBILE", clicks: 5, impressions: 300, position: 8 },
    { account_id: "sc-domain:brand.test", date: "20261102", query: "beta", page: "https://brand.test/b", country: "India", device: "desktop", clicks: 1, impressions: 10, position: 12 },
    { account_id: "sc-domain:someone-else.test", date: "2026-11-01", query: "leak", page: "https://someone-else.test/", clicks: 99, impressions: 999, position: 1 },
  ];
  const g = normalizeGsc(gscRaw, ["sc-domain:brand.test"]);
  assert.equal(g.dropped, 1, "another brand's row is dropped");
  assert.equal(g.rows.length, 2);
  const alpha = g.rows.find((r) => r.query === "alpha")!;
  assert.equal(alpha.clicks, 10);
  assert.equal(alpha.position, 7, "position is impression-weighted: (4×100 + 8×300) / 400");
  assert.equal(alpha.country, "ind");
  assert.equal(alpha.device, "mobile");
  assert.equal(alpha.search_type, "web");
  assert.equal(g.rows.find((r) => r.query === "beta")!.date, "2026-11-02");
  assert.equal(normalizeGsc(gscRaw, ["sc-domain:brand.test"], { searchType: "image" }).rows[0].search_type, "image");
  assert.equal(weekStart("2026-11-17"), "2026-11-16");
  ok("Search Console rows: scoped, summed, impression-weighted position, country / device / search type kept");

  const many = Array.from({ length: 5000 }, (_, i) => ({ site: "s", date: `2026-11-0${(i % 7) + 1}`, query: `q${i % 1700}`, page: `p${i % 900}`, country: i % 2 ? "ind" : "usa", device: i % 3 ? "mobile" : "desktop", search_type: "web", clicks: i % 11, impressions: 10 + (i % 97), position: 1 + (i % 40) }));
  const folded = foldGsc(many, 1200);
  const sum = (rows: { clicks: number; impressions: number }[], f: "clicks" | "impressions") => rows.reduce((t, r) => t + r[f], 0);
  assert.ok(folded.rows.length <= 1200, `folded to ${folded.rows.length}`);
  assert.equal(sum(folded.rows, "clicks"), sum(many, "clicks"), "folding never loses a click");
  assert.equal(sum(folded.rows, "impressions"), sum(many, "impressions"), "folding never loses an impression");
  for (const d of ["2026-11-01", "2026-11-04"]) assert.equal(sum(folded.rows.filter((r) => r.date === d), "clicks"), sum(many.filter((r) => r.date === d), "clicks"), "daily totals are unchanged");
  assert.ok(folded.stages.length >= 1);
  ok(`long tail is simplified in stages (${folded.stages.length}) with daily totals unchanged`);

  const pg = normalizeGscPages([{ account_id: "sc-domain:brand.test", date: "2026-11-01", page: "https://brand.test/a", clicks: 12, impressions: 420, position: 6 }], ["sc-domain:brand.test"]);
  assert.equal(pg.rows[0].clicks, 12);
  const ga = normalizeGa4([
    { account_id: "123", date: "20261101", session_default_channel_group: "Organic Search", session_source_medium: "google / organic", campaign: "(organic)", landing_page: "/a", devicecategory: "Mobile", city: "Pune", sessions: 10, engaged_sessions: 7, totalusers: 9, newusers: 5, screen_page_views: 22, conversions: 2, user_engagement_duration: 640 },
    { account_id: "123", date: "20261101", session_default_channel_group: "Organic Search", session_source_medium: "google / organic", campaign: "(organic)", landing_page: "/a", devicecategory: "Mobile", city: "Pune", sessions: 5, engaged_sessions: 2, totalusers: 5, newusers: 1, screen_page_views: 8, conversions: 0, user_engagement_duration: 60 },
    { account_id: "999", date: "20261101", sessions: 1000 },
  ], ["123"]);
  assert.equal(ga.dropped, 1);
  assert.equal(ga.rows.length, 1);
  assert.deepEqual([ga.rows[0].sessions, ga.rows[0].key_events, ga.rows[0].engagement_seconds, ga.rows[0].device, ga.rows[0].hour], [15, 2, 700, "mobile", null]);
  const pages = normalizeGa4Pages([{ account_id: "123", date: "2026-11-01", session_default_channel_group: "Organic Search", page_path: "/a", screen_page_views: 30, totalusers: 12, sessions: 14, user_engagement_duration: 900, conversions: 1 }], ["123"], landingIndex(ga.rows));
  assert.equal(pages.rows[0].entrances, 15, "entrances = sessions that landed on the page");
  const evs = normalizeGa4Events([
    { account_id: "123", date: "2026-11-01", session_default_channel_group: "Organic Search", event_name: "test_ride_enquiry", page_path: "/s2/test-ride", event_count: 4, conversions: 4 },
    { account_id: "123", date: "2026-11-01", session_default_channel_group: "Organic Search", event_name: "page_view", page_path: "/a", event_count: 30, conversions: 0 },
  ], ["123"]);
  assert.equal(evs.rows.find((e) => e.event_name === "test_ride_enquiry")!.is_key_event, true);
  assert.equal(evs.rows.find((e) => e.event_name === "page_view")!.page_path, "", "automatic events are stored without a page");
  const bigGa = Array.from({ length: 3000 }, (_, i) => ({ ...ga.rows[0], city: `c${i % 200}`, landing_page: `/p${i % 700}`, sessions: 1 + (i % 5) }));
  const fg = foldGa4(bigGa, 800);
  assert.ok(fg.rows.length <= 800 && fg.rows.reduce((t, r) => t + r.sessions, 0) === bigGa.reduce((t, r) => t + r.sessions, 0));
  // A brand whose traffic is spread across many UTM tags / referrers (not city or landing page) must be
  // capped too — this is the hourly-refresh bug: source_medium was the one high-cardinality GA4 dimension
  // the fold never touched, so a busy property's hourly pull went uncapped every single hour.
  const bigSrc = Array.from({ length: 3000 }, (_, i) => ({ ...ga.rows[0], source_medium: `src${i}/medium${i % 9}`, sessions: 1 + (i % 5) }));
  const fs = foldGa4(bigSrc, 800);
  assert.ok(fs.rows.length <= 800 && fs.rows.reduce((t, r) => t + r.sessions, 0) === bigSrc.reduce((t, r) => t + r.sessions, 0), "source_medium is folded like city and landing_page");
  // The real failure: a brand whose rows differ by city AND source AND campaign AND page all at once.
  // Folding each field on its own barely shrinks this (every row stays distinct by at least one other
  // field) — the cap only holds if there is a final guaranteed fold, not just per-field heuristics.
  const bigAll = Array.from({ length: 5000 }, (_, i) => ({ ...ga.rows[0], city: `c${i}`, source_medium: `s${i}`, campaign: `camp${i}`, landing_page: `/p${i}`, sessions: 1 + (i % 5) }));
  const fa = foldGa4(bigAll, 800);
  assert.ok(fa.rows.length <= 800 && fa.rows.reduce((t, r) => t + r.sessions, 0) === bigAll.reduce((t, r) => t + r.sessions, 0), "the cap holds even when every dimension varies at once");
  ok("GA4 rows, pages (entrances), events (key events) and the GA4 fold keep every session");

  // ══════════ 3. verification beyond login ══════════
  section("Verification beyond login (pure checks)");
  assert.deepEqual([propertyMatch("sc-domain:brand.test", "https://www.brand.test/").kind, propertyMatch("sc-domain:brand.test", "https://www.brand.test/").match], ["domain", "full"]);
  assert.equal(propertyMatch("https://www.brand.test/", "brand.test").match, "partial", "a URL-prefix property works but is a stated limit");
  assert.equal(propertyMatch("https://www.brand.test/", "brand.test").kind, "url_prefix");
  assert.equal(propertyMatch("sc-domain:other.test", "https://brand.test").match, "none");
  assert.equal(propertyMatch("sc-domain:shop.brand.test", "https://brand.test").match, "partial");
  const hs = hostShare([{ hostname: "www.brand.test", sessions: 80 }, { hostname: "shop.brand.test", sessions: 10 }, { hostname: "other.test", sessions: 10 }], "https://brand.test");
  assert.equal(hs.share, 0.9);
  assert.equal(hostShare([], "https://brand.test").share, null, "no sessions → the share is absent, not 0");
  const hm = historyMonths([{ date: "2025-08-01", impressions: 5 }, { date: "2026-11-01", impressions: 9 }, { date: "2026-11-02", impressions: 0 }], "impressions");
  assert.ok(hm.months! > 14.9 && hm.months! < 15.2 && hm.first === "2025-08-01");
  assert.equal(historyMonths([], "impressions").months, null);
  ok("property match (domain preferred), GA4 host share, months of history");

  // ══════════ 4. audience flow without BigQuery ══════════
  section("Audience flow reconstruction");
  assert.equal(internalPath("https://www.brand.test/s2?x=1", ["brand.test"]), "/s2");
  assert.equal(internalPath("https://www.google.com/", ["brand.test"]), null);
  const rec = reconstructPaths({
    from: "2026-08-01", to: "2026-10-30",
    landings: [{ page: "/home", sessions: 1000 }, { page: "/guide", sessions: 400 }],
    transitions: [{ from: "/home", to: "/product", views: 300 }, { from: "/home", to: "/price", views: 100 }, { from: "/product", to: "/enquire", views: 90 }, { from: "/guide", to: "/product", views: 20 }],
    keyEvents: { "/enquire": 45 },
  });
  const s1 = rec.filter((r) => r.landing_page === "/home" && r.step === 1);
  assert.equal(Math.round(s1.reduce((t, r) => t + r.sessions, 0)), 1000, "step-1 edges of a landing page add up to the sessions that landed there");
  assert.equal(s1.find((r) => r.to_page === "(exit)")!.sessions, 600);
  const viaProduct = rec.find((r) => r.landing_page === "/home" && r.step === 2 && r.from_page === "/product" && r.to_page === "/enquire")!;
  assert.ok(viaProduct.sessions > 80 && viaProduct.sessions < 90 && viaProduct.conversions > 0 && viaProduct.conversions <= viaProduct.sessions);
  assert.ok(rec.find((r) => r.landing_page === "/guide" && r.step === 1 && r.to_page === "(exit)")!.sessions === 380, "a dead-end page shows as an exit");
  ok(`reconstructed ${rec.length} edges; exits and second steps are consistent`);

  // ══════════ 5. BigQuery — SQL builder + parsers + flow with canned responses ══════════
  section("BigQuery export (canned responses — never run against live Google)");
  const sql = pathsSql({ project: "acme-analytics", dataset: "analytics_123456", from: "2026-08-19", to: "2026-11-16", keyEvents: ["test_ride_enquiry", "bad'name;drop"], organic: "last_click" });
  assert.ok(sql.includes("`acme-analytics.analytics_123456.events_*`"));
  assert.ok(sql.includes("_TABLE_SUFFIX BETWEEN '20260819' AND '20261116'"));
  assert.ok(sql.includes("session_traffic_source_last_click.cross_channel_campaign.default_channel_group = 'Organic Search'"));
  assert.ok(sql.includes("event_name IN ('test_ride_enquiry')") && !sql.includes("drop"), "only well-formed event names reach the SQL");
  assert.ok(/^-- .*\nWITH ev AS/.test(sql) && !/\b(insert|update|delete|merge|create|drop)\b/i.test(sql), "a single read-only SELECT");
  const sql2 = pathsSql({ project: "p1", dataset: "analytics_1", from: "2026-01-01", to: "2026-01-31", keyEvents: [], organic: "collected" });
  assert.ok(sql2.includes("collected_traffic_source.manual_medium") && sql2.includes("LOGICAL_OR(FALSE)"));
  assert.throws(() => pathsSql({ project: "p`; drop", dataset: "analytics_1", from: "2026-01-01", to: "2026-01-31", keyEvents: [], organic: "collected" }));
  assert.throws(() => pathsSql({ project: "p1", dataset: "other_dataset", from: "2026-01-01", to: "2026-01-31", keyEvents: [], organic: "collected" }));
  assert.throws(() => pathsSql({ project: "p1", dataset: "analytics_1", from: "01/01/2026", to: "2026-01-31", keyEvents: [], organic: "collected" }));
  const bqResp = {
    jobComplete: true, jobReference: { projectId: "acme-analytics", jobId: "job_1", location: "asia-south1" }, totalRows: "3",
    schema: { fields: [{ name: "landing_page" }, { name: "step" }, { name: "from_page" }, { name: "to_page" }, { name: "sessions" }, { name: "conversions" }] },
    rows: [{ f: [{ v: "/" }, { v: "1" }, { v: "/" }, { v: "/s2" }, { v: "420" }, { v: "31" }] }, { f: [{ v: "/" }, { v: "1" }, { v: "/" }, { v: "(exit)" }, { v: "610" }, { v: "0" }] }, { f: [{ v: "/" }, { v: "2" }, { v: "/s2" }, { v: null }, { v: "0" }, { v: "0" }] }],
  };
  const parsed = parseBigQueryRows(bqResp);
  assert.deepEqual(parsed[0], { landing_page: "/", step: "1", from_page: "/", to_page: "/s2", sessions: "420", conversions: "31" });
  const pr = toPathRows(parsed, "2026-08-19", "2026-11-16");
  assert.equal(pr.length, 2, "rows with no sessions are dropped");
  assert.deepEqual([pr[0].step, pr[0].sessions, pr[0].conversions, pr[1].to_page], [1, 420, 31, "(exit)"]);
  const links = parseBigQueryLinks({ bigqueryLinks: [{ name: "properties/123456/bigQueryLinks/x", project: "projects/987654321", dailyExportEnabled: true, datasetLocation: "asia-south1" }] }, "123456");
  assert.deepEqual(links[0], { project: "987654321", dataset: "analytics_123456", location: "asia-south1", daily: true, streaming: false });

  const none = await bigQueryPaths({}, "123456", "2026-08-19", "2026-11-16");
  assert.ok(!none.ok && /no Google sign-in or service-account key/.test(none.why), "no Google access → says exactly that");
  const seenSql: string[] = [];
  stubs = [
    [/analyticsadmin\.googleapis\.com\/v1alpha\/properties\/123456\/bigQueryLinks/, () => ({ bigqueryLinks: [{ project: "projects/987654321", dailyExportEnabled: true, datasetLocation: "asia-south1" }] })],
    [/analyticsadmin\.googleapis\.com\/v1beta\/properties\/123456\/keyEvents/, () => ({ keyEvents: [{ eventName: "test_ride_enquiry" }] })],
    [/bigquery\.googleapis\.com\/bigquery\/v2\/projects\/987654321\/queries$/, (_u, init) => {
      const q = JSON.parse(String(init?.body)).query as string;
      seenSql.push(q);
      // First attempt: an older export without the session channel column → BigQuery rejects it; the fallback then succeeds, in two pages.
      if (q.includes("session_traffic_source_last_click")) return json(400, { error: { message: "Unrecognized name: session_traffic_source_last_click at [9:10]", errors: [{ reason: "invalidQuery" }] } });
      return { jobComplete: false, jobReference: { projectId: "987654321", jobId: "job_2", location: "asia-south1" } };
    }],
    [/bigquery\.googleapis\.com\/bigquery\/v2\/projects\/987654321\/queries\/job_2/, (u) => (u.searchParams.get("pageToken") ? { jobComplete: true, schema: bqResp.schema, rows: [bqResp.rows[1]] } : { jobComplete: true, schema: bqResp.schema, rows: [bqResp.rows[0]], pageToken: "p2" })],
  ];
  const got = await bigQueryPaths({ oauth: async () => "fake-token" }, "123456", "2026-08-19", "2026-11-16");
  assert.ok(got.ok, got.ok ? "" : got.why);
  if (got.ok) {
    assert.equal(got.rows.length, 2);
    assert.equal(got.organicBy, "collected");
    assert.equal(got.link.dataset, "analytics_123456");
    assert.ok(got.notes.some((n) => /no session channel column/.test(n)));
    assert.ok(seenSql.length === 2 && seenSql[1].includes("event_name IN ('test_ride_enquiry')"));
  }
  stubs = [[/analyticsadmin\.googleapis\.com\/v1alpha\/properties\/123456\/bigQueryLinks/, () => ({})]];
  const nolink = await bigQueryPaths({ oauth: async () => "fake-token" }, "123456", "2026-08-19", "2026-11-16");
  assert.ok(!nolink.ok && /no BigQuery link/.test(nolink.why));
  stubs = [
    [/bigQueryLinks/, () => ({ bigqueryLinks: [{ project: "projects/1", dailyExportEnabled: true }] })], [/keyEvents/, () => ({ keyEvents: [] })],
    [/bigquery\.googleapis\.com/, () => json(403, { error: { message: "Access Denied: Project 1: User does not have bigquery.jobs.create permission", errors: [{ reason: "accessDenied" }] } })],
  ];
  const denied = await bigQueryPaths({ oauth: async () => "fake-token" }, "123456", "2026-08-19", "2026-11-16");
  assert.ok(!denied.ok && /not allowed to query the export/.test(denied.why) && !!denied.fix, JSON.stringify(denied));
  stubs = [];
  ok("SQL builder validated; link, row and path parsers; column fallback, paging; no access / no link / denied each state the reason");

  // Google request builders and row mappers
  const body = ga4ReportBody({ from: "2026-11-01", to: "2026-11-07", kind: "sessions", city: true });
  assert.ok((body.metrics as { name: string }[]).some((m) => m.name === "userEngagementDuration") && (body.dimensions as { name: string }[]).some((d) => d.name === "city"));
  assert.equal((ga4ReportBody({ from: "a", to: "b", kind: "transitions", organicOnly: true }).dimensionFilter as { filter: { fieldName: string } }).filter.fieldName, "sessionDefaultChannelGroup");
  const gr = ga4Rows({ dimensionHeaders: [{ name: "dateHour" }, { name: "pagePath" }], metricHeaders: [{ name: "keyEvents" }, { name: "userEngagementDuration" }], rows: [{ dimensionValues: [{ value: "2026110114" }, { value: "/a" }], metricValues: [{ value: "3" }, { value: "77.5" }] }] }, "123");
  assert.deepEqual(gr[0], { account_id: "123", date: "20261101", hour: "14", page_path: "/a", conversions: 3, user_engagement_duration: 77.5 });
  assert.deepEqual(gscBody("2026-11-01", "2026-11-07", { dimensions: ["date", "query", "page", "country", "device"], type: "image" }, 25000), { startDate: "2026-11-01", endDate: "2026-11-07", dimensions: ["date", "query", "page", "country", "device"], type: "image", rowLimit: 25000, startRow: 25000, dataState: "all" });
  assert.deepEqual(gscRows({ rows: [{ keys: ["2026-11-01", "/p"], clicks: 2, impressions: 9, position: 3.5 }] }, "sc-domain:x", { dimensions: ["date", "page"], type: "discover" })[0], { account_id: "sc-domain:x", search_type: "discover", clicks: 2, impressions: 9, position: 3.5, date: "2026-11-01", page: "/p" });
  assert.ok(GOOGLE_OAUTH_SCOPES.includes("https://www.googleapis.com/auth/bigquery.readonly"));
  const st = newState({ provider: "google", tenantId: "t", userId: "u", redirect: "http://localhost:5070/api/oauth/google/callback" });
  assert.ok(buildAuthUrl("google", { client_id: "x.apps.googleusercontent.com" }, "http://localhost:5070/api/oauth/google/callback", st).includes("bigquery.readonly"));
  assert.equal(takeState(st, "google", st).tenantId, "t");
  assert.throws(() => takeState(st, "google", st), "a state is single-use");
  ok("GA4 / Search Console request builders and row mappers; OAuth asks for read-only BigQuery; state is single-use");

  // ══════════ 6. access logs ══════════
  section("Server access logs");
  const L1 = '66.249.66.1 - - [14/Nov/2026:10:11:12 +0530] "GET /s2/price?utm=x HTTP/1.1" 200 5123 "-" "Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)"';
  const L2 = '20.15.1.1 - - [14/Nov/2026:10:12:00 +0530] "GET /compare HTTP/1.1" 404 312 "-" "Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko; compatible; GPTBot/1.2; +https://openai.com/gptbot)"';
  const L3 = '103.1.1.1 - - [14/Nov/2026:10:12:01 +0530] "GET /s2 HTTP/1.1" 200 900 "https://www.google.com/" "Mozilla/5.0 (iPhone) Safari/604.1"';
  assert.deepEqual(parseLogLine(L1), { date: "2026-11-14", path: "/s2/price", status: 200, bytes: 5123, bot: "googlebot", kind: "search" });
  assert.equal(parseLogLine(L2)!.bot, "gptbot");
  assert.equal(parseLogLine(L3), null, "a visitor line is not kept");
  const agg = aggregateLog([L1, L1, L2, L3, "garbage"].join("\n"));
  assert.deepEqual([agg.lines, agg.parsed, agg.hits, agg.rows.length], [5, 4, 3, 2]);
  ok("crawler lines are kept and summed; visitor lines and query strings are discarded");

  // ══════════ 7. demo brand ══════════
  section("Demo brand — seedDemo");
  const { agencyId, tenantId, campaignId } = await fixture();
  const t0 = Date.now();
  const seeded = await (await import("@/server/connect/demo")).seedDemo(tenantId, campaignId);
  const secs = (Date.now() - t0) / 1000;
  console.log(`  seeded in ${secs.toFixed(1)}s:`, JSON.stringify(seeded.counts));
  assert.ok(secs < 60, `demo load took ${secs.toFixed(1)}s — must be well under a minute`);
  const one = async <T,>(sqlText: string, p: unknown[] = []) => (await tx([tenantId], (q) => q.one<T>(sqlText, [tenantId, ...p])))!;
  const cnt = await storedCounts(tenantId);
  for (const k of ["gsc", "ga4", "pages", "events", "paths"] as const) assert.ok(cnt[k].rows > 0, `${k} has rows`);
  assert.equal(cnt.gsc.rows, seeded.counts.gsc_rows);
  assert.equal(cnt.ga4.rows, seeded.counts.ga4_rows);
  assert.ok(cnt.gsc.rows > 60_000 && cnt.gsc.rows < 400_000 && cnt.ga4.rows > 40_000 && cnt.ga4.rows < 400_000, "row counts in the expected range");
  // 16 months of coverage
  assert.ok(cnt.gsc.from! <= iso(today - 480 * DAY), `Search Console starts ${cnt.gsc.from}`);
  assert.equal(cnt.gsc.to, iso(today - 2 * DAY), "Search Console ends two days ago (its publishing delay)");
  assert.ok(cnt.ga4.from! <= iso(today - 480 * DAY));
  assert.equal(cnt.ga4.to, iso(today - DAY));
  // every day present, in both tables, over the whole period — and with full detail for the last 120 days
  const days = await one<{ gsc: number; ga4: number; span: number }>(
    `select (select count(distinct date)::int from gsc_rows where tenant_id = $1 and search_type = 'web') gsc, (select count(distinct date)::int from ga4_rows where tenant_id = $1) ga4,
            (select (max(date) - min(date) + 1)::int from gsc_rows where tenant_id = $1) span`);
  assert.equal(days.gsc, days.span, "no missing day in Search Console");
  assert.ok(days.ga4 >= days.span, "no missing day in GA4");
  const recent = await one<{ d: number; dev: number; ctry: number; city: number }>(
    `select (select count(distinct date)::int from gsc_rows where tenant_id = $1 and search_type = 'web' and date >= $2::date and device <> '' and country <> '') d,
            (select count(distinct device)::int from gsc_rows where tenant_id = $1 and date >= $2::date and device <> '') dev,
            (select count(distinct country)::int from gsc_rows where tenant_id = $1 and date >= $2::date and country <> '') ctry,
            (select count(distinct city)::int from ga4_rows where tenant_id = $1 and date >= $2::date and city <> '') city`, [iso(today - 119 * DAY)]);
  assert.equal(recent.d, 118, "the last 120 days (to two days ago) are daily rows with device and country");
  assert.ok(recent.dev === 3 && recent.ctry >= 2 && recent.city >= 5, "three devices, several countries, the five cities");
  for (const c of ["Bengaluru", "Chennai", "Hyderabad", "Pune", "Kochi"]) assert.ok((await one<{ n: number }>(`select count(*)::int n from ga4_rows where tenant_id = $1 and city = $2`, [c])).n > 0, `city ${c}`);
  const types = await tx([tenantId], (q) => q.q<{ search_type: string; n: number }>(`select search_type, count(*)::int n from gsc_rows where tenant_id = $1 group by 1`, [tenantId]));
  for (const s of ["web", "image", "video", "discover"]) assert.ok(types.find((x) => x.search_type === s)?.n, `search type ${s}`);
  const brand = await one<{ brand: number; non: number }>(`select sum(clicks) filter (where query ~* 'voltra')::float8 brand, sum(clicks) filter (where query !~* 'voltra')::float8 non from gsc_rows where tenant_id = $1 and search_type = 'web' and date >= $2::date`, [iso(today - 30 * DAY)]);
  assert.ok(brand.brand > 0 && brand.non > 0, "brand and non-brand clicks");
  const ch = await tx([tenantId], (q) => q.q<{ channel: string }>(`select distinct channel from ga4_rows where tenant_id = $1`, [tenantId]));
  assert.ok(ch.some((c) => c.channel === "Organic Search") && ch.length >= 5, "organic and other channels");
  const aiRef = await one<{ s: number }>(`select coalesce(sum(sessions),0)::float8 s from ga4_rows where tenant_id = $1 and source_medium ~* '(chatgpt\\.com|chat\\.openai\\.com|perplexity\\.ai|claude\\.ai|gemini\\.google\\.com|copilot\\.microsoft\\.com)'`);
  assert.ok(aiRef.s > 0, "AI-engine referrals");
  const hourly = await one<{ d: number; h: number }>(`select count(distinct date)::int d, count(distinct hour)::int h from ga4_rows where tenant_id = $1 and hour is not null`);
  assert.ok(hourly.d === 7 && hourly.h >= 20, "the last 7 days are hourly");
  const mixed = await one<{ n: number }>(`select count(*)::int n from (select date from ga4_rows where tenant_id = $1 group by date having count(*) filter (where hour is null) > 0 and count(*) filter (where hour is not null) > 0) x`);
  assert.equal(mixed.n, 0, "a date has exactly one grain");
  const ke = await one<{ n: number; rows_ke: number; pages_ke: number }>(
    `select (select coalesce(sum(count),0)::float8 from ga4_events where tenant_id = $1 and event_name = 'test_ride_enquiry' and is_key_event) n,
            (select coalesce(sum(key_events),0)::float8 from ga4_rows where tenant_id = $1) rows_ke, (select coalesce(sum(key_events),0)::float8 from ga4_pages where tenant_id = $1) pages_ke`);
  assert.ok(ke.n > 0 && ke.n === ke.rows_ke && ke.n === ke.pages_ke, `the test_ride_enquiry key event reconciles across ga4_rows, ga4_pages and ga4_events (${ke.n})`);
  const org = await one<{ s: number; k: number; secs: number }>(`select sum(sessions)::float8 s, sum(key_events)::float8 k, sum(engagement_seconds)::float8 secs from ga4_rows where tenant_id = $1 and channel = 'Organic Search' and date >= $2::date`, [iso(today - 30 * DAY)]);
  assert.ok(org.k / org.s > 0.002 && org.k / org.s < 0.03, `organic conversion rate is plausible (${(100 * org.k / org.s).toFixed(2)}%)`);
  assert.ok(org.secs / org.s > 20 && org.secs / org.s < 300, "engagement seconds per session is plausible");
  const paths = await tx([tenantId], (q) => q.q<{ source: string; landing_page: string; step: number; from_page: string; to_page: string; sessions: number; conversions: number }>(`select source, landing_page, step, from_page, to_page, sessions::float8, conversions::float8 from ga4_paths where tenant_id = $1`, [tenantId]));
  assert.ok(paths.every((p) => p.source === "bigquery") && paths.some((p) => p.to_page === "(exit)") && paths.some((p) => p.step === 3));
  const exitRate = (page: string) => { const e = paths.filter((p) => p.landing_page === page && p.step === 1); return e.find((p) => p.to_page === "(exit)")!.sessions / e.reduce((t, p) => t + p.sessions, 0); };
  assert.ok(exitRate("/guides/ev-subsidy") > 0.9, "a dead-end flow (the outdated subsidy guide)");
  assert.ok(exitRate("/electric-scooters") < 0.6, "a useful flow (category page → product)");
  assert.ok(paths.some((p) => p.to_page === "/s2/test-ride" && p.conversions > 0), "paths that convert");
  const anon = await anonymisedShare(tenantId);
  assert.ok(anon.share! > 0.05 && anon.share! < 0.2, `anonymised-click share ${anon.share}`);
  // positions agree with demoworld (spot check: a brand term sits at the top)
  const top = await one<{ p: number }>(`select (sum(position * impressions) / sum(impressions))::float8 p from gsc_rows where tenant_id = $1 and query = 'voltra' and search_type = 'web' and date >= $2::date`, [iso(today - 30 * DAY)]);
  assert.ok(top.p >= 1 && top.p < 3, `brand term position ${top.p.toFixed(2)}`);
  ok("16 months, every day present, devices / countries / cities, image + video + Discover, AI referrers, hourly week, key event, useful and dead-end flows");

  section("Demo brand — status, summary, estimate, refusals");
  const summary = await connectionSummary(tenantId);
  assert.ok(Array.isArray(summary) && summary.length >= 2);
  for (const s of summary) assert.deepEqual(Object.keys(s).filter((k) => k !== "limits").sort(), ["accounts", "key", "label", "route", "status"]);
  assert.ok(summary.find((s) => s.key === "gsc")?.status === "ready" && summary.find((s) => s.key === "ga4")?.status === "ready");
  const ps = await providerStatus(tenantId);
  assert.deepEqual(Object.keys(ps).sort(), ["ahrefs", "apify", "dataforseo"]);
  for (const k of ["dataforseo", "ahrefs", "apify"] as const) assert.ok(ps[k].ok === false && ps[k].reason === "off" && typeof ps[k].note === "string", `${k}: refused while SCM_PROVIDERS=off`);
  const est = await estimateBuildCost(tenantId, campaignId);
  assert.ok(est.lines.length >= 8 && est.total_usd > 0 && est.total_usd < 200 && est.monthly_usd > 0 && typeof est.basis === "string" && est.assumptions.length >= 3);
  for (const l of est.lines) assert.ok(["dataforseo", "ahrefs", "apify"].includes(l.provider) && l.what && Number.isFinite(l.units) && Number.isFinite(l.usd) && l.basis === "assumed");
  assert.equal(est.inputs.tracked_keywords, 1000);
  assert.equal(est.inputs.competitors, 4);
  assert.ok(Math.abs(est.total_usd - est.lines.filter((l) => l.when === "build").reduce((t, l) => t + l.usd, 0)) < 0.011);
  const deep = estimateUnits({ depth: "deep", tracked_keywords: 1000, competitors: [{ name: "a" }, { name: "b" }], seed_keywords: ["x"], scope: ["backlinks", "ai", "local", "technical"], geography: "India — Pune, Kochi" });
  const std = estimateUnits({ depth: "standard", tracked_keywords: 1000, competitors: [{ name: "a" }, { name: "b" }], seed_keywords: ["x"], scope: ["backlinks", "ai", "local", "technical"], geography: "India — Pune, Kochi" });
  assert.ok(deep.total_usd > std.total_usd && deep.inputs.locations === 2);
  console.log(`  estimate (demo brief): $${est.total_usd} to build, $${est.monthly_usd}/month live, ${est.ahrefs_units.toLocaleString()} Ahrefs units, ${est.lines.length} lines`);
  await assert.rejects(dfs(tenantId, "/v3/serp/google/organic/live/advanced", { keyword: "x" }), (e: unknown) => e instanceof ProviderUnavailable && e.reason === "off" && e.provider === "dataforseo");
  await assert.rejects(pagespeed(tenantId, "https://example.com"), (e: unknown) => e instanceof ProviderUnavailable && e.reason === "off");
  const pulled = await pullAll(tenantId);
  assert.ok(pulled.ok && pulled.rows.gsc === 0 && /Demo brand/.test(pulled.messages[0]), "a pull is a no-op for the demo brand");
  const ov = await overview(tenantId, "http://localhost:5070");
  assert.ok(ov.demo && ov.items.length === CATALOG.length && ov.readiness.required === REQUIRED_KEYS.length && REQUIRED_KEYS.length === 4);
  assert.ok(!ov.items.find((i) => i.key === "yandex_webmaster")!.applies, "Yandex is not offered for an India brief");
  assert.ok(ov.items.find((i) => i.key === "google_business")!.applies, "Business Profile applies when location SEO is in scope");
  assert.ok(!JSON.stringify(ov).match(/sk-|apify_api_|BEGIN PRIVATE/), "the overview carries no secret");
  const demoCheck = await verifyConnection(tenantId, "gsc");
  assert.equal(demoCheck.status, "error", "a real check is refused on the demo brand");
  await (await import("@/server/connect/demo")).seedDemo(tenantId, campaignId); // idempotent: replaces, never doubles
  assert.equal((await storedCounts(tenantId)).gsc.rows, cnt.gsc.rows);
  ok("connectionSummary / providerStatus / estimateBuildCost shapes; providers refuse when off; demo pull is a no-op; re-seed does not double");

  // ══════════ 8. provider clients — stubbed fetch only ══════════
  section("Provider clients (stubbed fetch — no real call)");
  const real = await createTenant(agencyId, { name: "Stub Brand", domain: "stub-brand.test", industry: "Test" });
  const rid = real.id;
  const demoProviders = process.env.SCM_PROVIDERS;
  delete process.env.SCM_PROVIDERS; // in this process only, and every URL below is stubbed
  try {
    await assert.rejects(dfs(tenantId, "/v3/x", {}), (e: unknown) => e instanceof ProviderUnavailable && e.reason === "demo", "the demo brand is refused even with providers on");
    await tx([rid], (q) => putCredential(q, rid, "dataforseo", { login: "user@example.com", api_key: Buffer.from("user@example.com:pw-12345678").toString("base64") }));
    await tx([rid], (q) => putCredential(q, rid, "ahrefs", { api_key: "ahrefs-test-key-000000" }));
    await tx([rid], (q) => putCredential(q, rid, "apify", { api_token: "apify_api_TESTTESTTESTTESTTESTTESTTESTTESTTEST" }));
    assert.equal(await serviceKey(rid, "dataforseo"), Buffer.from("user@example.com:pw-12345678").toString("base64"), "stored base64 blob is sent as it is");

    let dfsCalls = 0;
    let authSeen = "";
    stubs = [[/api\.dataforseo\.com\/v3\/dataforseo_labs\/google\/ranked_keywords\/live/, (_u, init) => {
      dfsCalls++;
      authSeen = String((init?.headers as Record<string, string>).authorization);
      assert.deepEqual(JSON.parse(String(init?.body)), [{ target: "stub-brand.test", limit: 10 }], "the payload is sent as one task");
      return { status_code: 20000, status_message: "Ok.", cost: 0.0111, tasks: [{ status_code: 20000, status_message: "Ok.", cost: 0.0111, result: [{ target: "stub-brand.test", items: [{ keyword: "a" }] }] }] };
    }]];
    const r1 = await dfs<{ target: string }>(rid, "/v3/dataforseo_labs/google/ranked_keywords/live", { target: "stub-brand.test", limit: 10 });
    assert.deepEqual([r1.cached, r1.costUsd, r1.result[0].target], [false, 0.0111, "stub-brand.test"]);
    assert.equal(authSeen, `Basic ${Buffer.from("user@example.com:pw-12345678").toString("base64")}`);
    const r2 = await dfs(rid, "/v3/dataforseo_labs/google/ranked_keywords/live", { limit: 10, target: "stub-brand.test" });
    assert.deepEqual([r2.cached, dfsCalls, r2.costUsd], [true, 1, 0.0111], "the same request (keys in another order) is served from api_cache");
    assert.equal(cacheHash("/x", { a: 1, b: [2, { d: 4, c: 3 }] }), cacheHash("/x", { b: [2, { c: 3, d: 4 }], a: 1 }));
    assert.equal(canonical({ b: 1, a: undefined }), '{"b":1}');
    const cached = (await sys<{ n: number }>(`select count(*)::int n from api_cache where tenant_id = $1 and provider = 'dataforseo'`, [rid]))[0];
    assert.equal(cached.n, 1);
    stubs = [[/api\.dataforseo\.com/, () => json(401, { status_code: 40100, status_message: "You are not authorized to access this resource." })]];
    await assert.rejects(dfs(rid, "/v3/serp/google/organic/live/advanced", { keyword: "x" }), (e: unknown) => e instanceof ProviderUnavailable && e.reason === "rejected" && !!e.hint);
    stubs = [[/api\.dataforseo\.com/, () => ({ status_code: 20000, tasks: [{ status_code: 40200, status_message: "Payment Required." }] })]];
    await assert.rejects(dfs(rid, "/v3/serp/google/organic/live/advanced", { keyword: "y" }), (e: unknown) => e instanceof ProviderUnavailable && e.reason === "no_credit");
    assert.deepEqual([dfsReason(20000, "Ok."), dfsReason(40100, ""), dfsReason(40200, ""), dfsReason(40204, "Access denied."), dfsReason(50000, "Internal")], [null, "rejected", "no_credit", "plan", "error"]);
    ok("DataForSEO: one task, Basic auth, cost recorded, cached, rejected / no credit mapped");

    stubs = [[/api\.ahrefs\.com\/v3\/site-explorer\/refdomains/, (u, init) => {
      assert.equal((init?.headers as Record<string, string>).authorization, "Bearer ahrefs-test-key-000000");
      assert.equal(u.searchParams.get("target"), "stub-brand.test");
      return { refdomains: [{ domain: "a.test", domain_rating: 51 }] };
    }]];
  process.env.SCM_AHREFS = "on"; // the client is still tested; in the app Ahrefs is switched off unless this is set
    const a1 = await ahrefs<{ refdomains: { domain: string }[] }>(rid, "/v3/site-explorer/refdomains", { target: "stub-brand.test", limit: 5 });
    stubs = [];
    const a2 = await ahrefs(rid, "/v3/site-explorer/refdomains", { limit: 5, target: "stub-brand.test" });
    assert.deepEqual([a1.cached, a1.data.refdomains[0].domain, a2.cached], [false, "a.test", true]);
    stubs = [[/api\.ahrefs\.com/, () => json(403, { error: "Insufficient plan" })]];
    await assert.rejects(ahrefs(rid, "/v3/site-explorer/backlinks-stats", { target: "x" }), (e: unknown) => e instanceof ProviderUnavailable && e.reason === "plan" && /Enterprise|plan/.test(e.hint));
    assert.deepEqual([ahrefsReason(200, ""), ahrefsReason(401, ""), ahrefsReason(403, "Insufficient plan"), ahrefsReason(429, "API units limit reached")], [null, "rejected", "plan", "no_credit"]);
    ok("Ahrefs: Bearer auth, cached, “Insufficient plan” → plan");

    stubs = [[/api\.apify\.com\/v2\/acts\/apify~website-content-crawler\/run-sync-get-dataset-items/, (u, init) => {
      assert.equal(u.searchParams.get("maxItems"), "3");
      assert.deepEqual(JSON.parse(String(init?.body)), { startUrls: [{ url: "https://stub-brand.test" }] });
      return [{ url: "https://stub-brand.test/", text: "hello" }];
    }]];
    const p1 = await apifyRun<{ url: string }>(rid, "apify/website-content-crawler", { startUrls: [{ url: "https://stub-brand.test" }] }, { maxItems: 3 });
    stubs = [];
    const p2 = await apifyRun(rid, "apify/website-content-crawler", { startUrls: [{ url: "https://stub-brand.test" }] }, { maxItems: 3 });
    assert.deepEqual([p1.cached, p1.items[0].url, p2.cached], [false, "https://stub-brand.test/", true]);
    stubs = [[/api\.apify\.com/, () => json(402, { error: { type: "actor-usage-hard-limit-exceeded", message: "Monthly usage hard limit exceeded" } })]];
    await assert.rejects(apifyRun(rid, "apify/google-search-scraper", { queries: "x" }), (e: unknown) => e instanceof ProviderUnavailable && e.reason === "no_credit");
    assert.deepEqual([apifyReason(401, "user-or-token-not-found", ""), apifyReason(403, "actor-is-not-rented", "")], ["rejected", "plan"]);
    ok("Apify: actor path, items, cached, usage limit → no credit");

    const psJson = { lighthouseResult: { categories: { performance: { score: 0.62 } }, audits: { "largest-contentful-paint": { numericValue: 3100.4 }, "cumulative-layout-shift": { numericValue: 0.08 }, "total-blocking-time": { numericValue: 410 }, "server-response-time": { numericValue: 620 } } }, loadingExperience: { metrics: { LARGEST_CONTENTFUL_PAINT_MS: { percentile: 2900 }, INTERACTION_TO_NEXT_PAINT: { percentile: 240 }, CUMULATIVE_LAYOUT_SHIFT_SCORE: { percentile: 9 } } } };
    const pp = parsePagespeed(psJson);
    assert.deepEqual([pp.lab.performance, pp.lab.lcp, pp.lab.fcp, pp.field!.inp, pp.field!.cls], [62, 3100.4, null, 240, 0.09]);
    assert.equal(parsePagespeed({ lighthouseResult: { audits: {} } }).field, null, "no field data → null, not zeros");
    stubs = [[/www\.googleapis\.com\/pagespeedonline\/v5\/runPagespeed/, () => psJson]];
    const s1r = await pagespeed(rid, "https://stub-brand.test/", "mobile");
    stubs = [];
    const s2r = await pagespeed(rid, "https://stub-brand.test/", "mobile");
    assert.deepEqual([s1r.cached, s2r.cached, s2r.lab.lcp], [false, true, 3100.4]);
    ok("PageSpeed: lab + field parsed (missing = null), cached");

    clearProviderStatusCache();
    stubs = [
      [/api\.dataforseo\.com\/v3\/appendix\/user_data/, () => ({ status_code: 20000, tasks: [{ status_code: 20000, result: [{ login: "user@example.com", money: { balance: 3.21 } }] }] })],
      [/api\.ahrefs\.com\/v3\/subscription-info\/limits-and-usage/, () => ({ limits_and_usage: { subscription: "Enterprise", units_limit_workspace: 1000000, units_usage_workspace: 250000 } })],
      [/api\.apify\.com\/v2\/users\/me\/limits/, () => ({ data: { limits: { maxMonthlyUsageUsd: 49 }, current: { monthlyUsageUsd: 12.5 } } })],
      [/api\.apify\.com\/v2\/users\/me$/, () => ({ data: { username: "stub", plan: { id: "STARTER" } } })],
    ];
    const live = await providerStatus(rid);
    assert.deepEqual([live.dataforseo.ok, live.dataforseo.balance, live.ahrefs.ok, live.ahrefs.balance, live.apify.ok, live.apify.balance], [true, 3.21, true, 750000, true, 36.5]);
    assert.ok(/Only \$3\.21/.test(live.dataforseo.note!), "a low balance is a stated limit");
    const detail = await providerDetail(rid, "dataforseo");
    assert.ok(detail.limits.length === 1 && detail.account === "user@example.com");
    // as a connection: connected with limits, and compared with the estimated build
    await tx([rid], (q) => q.q(
      `insert into campaigns (tenant_id, name, brand, category, brand_url, geography, competitors, seed_keywords, scope, depth, status) values ($1,'Stub campaign','Stub Brand','Test','https://www.stub-brand.test','India — Pune',$2,$3,$4,'standard','draft')`,
      [rid, JSON.stringify([{ name: "Rival", url: "https://rival.test" }]), JSON.stringify(["stub keyword"]), JSON.stringify(["onpage", "technical", "backlinks", "ai"])]));
    const dconn = await verifyConnection(rid, "dataforseo");
    assert.equal(dconn.status, "ready");
    assert.ok(dconn.check_result!.limits!.some((l) => /below the estimated/.test(l)), "balance below the estimated build → connected with limits");
    assert.ok(dconn.check_result!.facts!.some((f) => f.label === "Estimated use by a full build"));
    assert.equal(dconn.check_result!.balance, 3.21);
    clearProviderStatusCache();
    stubs = [[/api\.dataforseo\.com\/v3\/appendix\/user_data/, () => json(401, { status_code: 40100, status_message: "You are not authorized to access this resource." })], [/ahrefs|apify/, () => json(401, { error: "invalid key" })]];
    const bad = await verifyConnection(rid, "dataforseo");
    assert.ok(bad.status === "error" && /rejected/.test(bad.check_result!.message) && !!bad.check_result!.next, "failed: reason + fix");
    const tk = await testKey(rid, "ahrefs");
    assert.ok(!tk.ok && /rejected/.test(tk.message));
    const kst = await keyStatus(rid);
    assert.ok(kst.find((k) => k.kind === "dataforseo")!.configured && kst.find((k) => k.kind === "dataforseo")!.source === "brand");
    assert.ok(!JSON.stringify(kst).includes("pw-12345678") && !JSON.stringify(await overview(rid)).includes("ahrefs-test-key"), "no key material in any status payload");
    ok("providerStatus: balances, limits; a key as a connection: ready / with limits / failed with the fix");

    // ══════════ 9. first-party check + pull through a stubbed Windsor ══════════
    section("Search Console + GA4 through Windsor (stubbed) — check, pull, flow");
    await tx([rid], (q) => putCredential(q, rid, "windsor", { api_key: "windsor-test-key-0000000000" }));
    const SITE = "sc-domain:stub-brand.test", PROP = "123456";
    let flaky = 0, videoDown = false;
    const gscFroms: string[] = [];
    const windsorCalls: { connector: string; fields: string[]; accounts: string; filter: string | null }[] = [];
    const eachDay = (u: URL) => { const out: string[] = []; for (let t = Date.parse(u.searchParams.get("date_from")!); t <= Date.parse(u.searchParams.get("date_to")!); t += DAY) out.push(iso(t)); return out; };
    stubs = [
      [/connectors\.windsor\.ai\/searchconsole/, (u) => {
        const fields = u.searchParams.get("fields")!.split(",");
        windsorCalls.push({ connector: "searchconsole", fields, accounts: u.searchParams.get("select_accounts") ?? "", filter: u.searchParams.get("filter") });
        assert.equal(u.searchParams.get("select_accounts"), SITE, "every Windsor call is scoped to the brand's selected property");
        const rows: Record<string, unknown>[] = [];
        const surface = fields.includes("search_type") ? JSON.parse(u.searchParams.get("filter")!)[0][2] : "web";
        gscFroms.push(`${surface}|${fields.includes("query") ? "q" : "p"}|${u.searchParams.get("date_from")}`);
        if (surface === "image" && flaky > 0) { flaky--; return new Response(flaky % 2 ? "<html>Bad Gateway</html>" : JSON.stringify("upstream busy"), { status: 502 }); }
        if (surface === "video" && videoDown) return json(200, { error: "IncompleteRead(4096 bytes read, 20000 more expected)" });
        for (const date of eachDay(u)) {
          if (Date.parse(date) > today - 3 * DAY) continue; // Search Console's delay
          if (!fields.includes("query") && !fields.includes("page")) rows.push({ account_id: "stub-brand.test", date, clicks: 40, impressions: 900 });
          else if (!fields.includes("query")) rows.push({ account_id: "stub-brand.test", date, page: "https://stub-brand.test/a", ...(surface !== "web" ? { search_type: surface } : {}), clicks: 44, impressions: 990, position: 5 });
          else if (surface === "web")
            for (const [q, c, i] of [["alpha", 25, 600], ["beta", 15, 300]] as const)
              for (const dev of fields.includes("device") ? ["mobile", "desktop"] : [""])
                rows.push({ account_id: "stub-brand.test", date, query: q, page: "https://stub-brand.test/a", ...(fields.includes("country") ? { country: "ind", device: dev } : {}), clicks: c / (dev ? 2 : 1), impressions: i / (dev ? 2 : 1), position: 4 });
          else if (surface === "image") rows.push({ account_id: "stub-brand.test", date, search_type: "image", query: "alpha", page: "https://stub-brand.test/a", clicks: 1, impressions: 50, position: 9 });
        }
        rows.push({ account_id: "someone-else.test", date: iso(today - 5 * DAY), query: "leak", page: "https://someone-else.test/", clicks: 999, impressions: 9999, position: 1 });
        return { data: rows };
      }],
      [/connectors\.windsor\.ai\/googleanalytics4/, (u) => {
        const fields = u.searchParams.get("fields")!.split(",");
        windsorCalls.push({ connector: "googleanalytics4", fields, accounts: u.searchParams.get("select_accounts") ?? "", filter: u.searchParams.get("filter") });
        assert.equal(u.searchParams.get("select_accounts"), PROP);
        if (fields.includes("hostname")) return { data: [{ account_id: PROP, hostname: "www.stub-brand.test", sessions: 900 }, { account_id: PROP, hostname: "staging.elsewhere.test", sessions: 100 }] };
        if (fields.includes("page_referrer")) return { data: [{ account_id: PROP, session_default_channel_group: "Organic Search", page_path: "/b", page_referrer: "https://www.stub-brand.test/a", screen_page_views: 120 }, { account_id: PROP, session_default_channel_group: "Organic Search", page_path: "/a", page_referrer: "https://www.google.com/", screen_page_views: 800 }] };
        const rows: Record<string, unknown>[] = [];
        for (const date of eachDay(u)) {
          const d8 = date.replace(/-/g, "");
          if (fields.includes("event_name")) rows.push({ account_id: PROP, date: d8, session_default_channel_group: "Organic Search", event_name: "enquiry", page_path: "/b", event_count: 3, conversions: 3 }, { account_id: PROP, date: d8, session_default_channel_group: "Organic Search", event_name: "page_view", page_path: "/a", event_count: 60, conversions: 0 });
          else if (fields.includes("page_path")) rows.push({ account_id: PROP, date: d8, session_default_channel_group: "Organic Search", page_path: "/a", screen_page_views: 60, totalusers: 28, sessions: 30, user_engagement_duration: 1500, conversions: 0 }, { account_id: PROP, date: d8, session_default_channel_group: "Organic Search", page_path: "/b", screen_page_views: 12, totalusers: 10, sessions: 11, user_engagement_duration: 700, conversions: 3 });
          else if (fields.includes("landing_page"))
            for (const hour of fields.includes("hour") ? ["09", "21"] : [undefined])
              rows.push({ account_id: PROP, date: d8, ...(hour ? { hour } : {}), session_default_channel_group: "Organic Search", session_source_medium: "google / organic", campaign: "(organic)", landing_page: "/a", devicecategory: "mobile", ...(fields.includes("city") ? { city: "Pune" } : {}), sessions: hour ? 15 : 30, engaged_sessions: hour ? 9 : 18, totalusers: hour ? 14 : 28, newusers: 10, screen_page_views: hour ? 36 : 72, conversions: hour ? 1 : 3, ecommerce_purchases: 0, purchase_revenue: 0, user_engagement_duration: hour ? 1100 : 2200 });
          else rows.push({ account_id: PROP, date: d8, sessions: 50, totalusers: 45, conversions: 3 });
        }
        return { data: rows };
      }],
    ];
    await saveConnection(rid, "gsc", "windsor", [{ id: SITE, name: "stub-brand.test (domain)" }]);
    await saveConnection(rid, "ga4", "windsor", [{ id: PROP, name: "Stub Brand GA4" }]);
    const gcheck = await runCheck(rid, (await getConnection(rid, "gsc"))!);
    assert.ok(gcheck.ok && gcheck.rows > 0, gcheck.message);
    assert.ok(gcheck.facts!.find((f) => f.label === "Property matches the brand URL")!.ok === true);
    assert.ok(gcheck.facts!.find((f) => f.label === "History available")!.value.startsWith("16"), "16 months of history measured");
    assert.equal((gcheck.limits ?? []).length, 0, "a domain property with full history has no limits → connected and ready");
    const g4check = await runCheck(rid, (await getConnection(rid, "ga4"))!);
    assert.ok(g4check.ok && /90%/.test(g4check.facts!.find((f) => f.label === "Receives data for the brand's domain")!.value));
    // a URL-prefix property → connected with limits; the wrong property → failed
    const prefix = await runCheck(rid, { key: "gsc", route: "windsor", accounts: [{ id: SITE, name: "x" }] });
    assert.ok(prefix.ok);
    assert.equal(propertyMatch("https://www.stub-brand.test/", "https://www.stub-brand.test").match, "partial");
    await tx([rid], (q) => q.q(`update campaigns set brand_url = 'https://another-site.test' where tenant_id = $1`, [rid]));
    const wrong = await runCheck(rid, (await getConnection(rid, "gsc"))!);
    assert.ok(!wrong.ok && wrong.access === true && /not for this brand's site/.test(wrong.message) && !!wrong.next, "the wrong property fails with the reason and the fix");
    const wrong4 = await runCheck(rid, (await getConnection(rid, "ga4"))!);
    assert.ok(!wrong4.ok && /recorded no sessions on another-site\.test/.test(wrong4.message));
    await tx([rid], (q) => q.q(`update campaigns set brand_url = 'https://www.stub-brand.test' where tenant_id = $1`, [rid]));
    ok("check: property match, GA4 domain share, history, test pull → ready / failed with reason + fix");

    await setStatus(rid, "gsc", "ready", gcheck);
    await setStatus(rid, "ga4", "ready", g4check);
    const log: string[] = [];
    const res = await pullAll(rid, { days: 150, onLog: (l) => log.push(l) });
    assert.ok(res.ok, res.messages.join("\n"));
    console.log("  pull rows:", JSON.stringify(res.rows));
    const sc = await storedCounts(rid);
    assert.ok(sc.gsc.rows === res.rows.gsc && sc.ga4.rows > 0 && sc.pages.rows > 0 && sc.events.rows > 0);
    const leak = (await sys<{ n: number }>(`select count(*)::int n from gsc_rows where tenant_id = $1 and query = 'leak'`, [rid]))[0].n;
    assert.equal(leak, 0, "another brand's rows never reach storage");
    const t = tiers(150, today - DAY);
    assert.ok(t.weekly && t.weekly.to < t.daily.from);
    const detail2 = (await sys<{ old_dev: number; new_dev: number; old_city: number; new_city: number }>(
      `select (select count(*)::int from gsc_rows where tenant_id = $1 and search_type = 'web' and date < $2::date and device <> '') old_dev, (select count(*)::int from gsc_rows where tenant_id = $1 and search_type = 'web' and date >= $2::date and device <> '') new_dev,
              (select count(*)::int from ga4_rows where tenant_id = $1 and date < $2::date and city <> '') old_city, (select count(*)::int from ga4_rows where tenant_id = $1 and date >= $2::date and city <> '') new_city`, [rid, t.daily.from]))[0];
    assert.deepEqual([detail2.old_dev, detail2.old_city, detail2.new_dev > 0, detail2.new_city > 0], [0, 0, true, true], "country / device / city only in the detailed window; older history without them");
    const perDay = (await sys<{ d: string; c: number }>(`select to_char(date,'YYYY-MM-DD') d, sum(clicks)::float8 c from gsc_rows where tenant_id = $1 and search_type = 'web' group by 1`, [rid]));
    assert.ok(perDay.every((x) => x.c === 40), "every stored day carries the day's full clicks in both tiers (25 + 15)");
    assert.equal(perDay.length, 150 - 2, "every day of the period that Search Console has published is stored");
    const img = (await sys<{ n: number }>(`select count(*)::int n from gsc_rows where tenant_id = $1 and search_type = 'image'`, [rid]))[0].n;
    assert.ok(img > 0, "image search rows stored");
    assert.ok(res.messages.some((m) => /Discover is not available through Windsor\.ai/.test(m)), "the Discover gap on the Windsor route is stated");
    const an = await anonymisedShare(rid);
    assert.equal(an.share, Math.round((1 - 40 / 44) * 10000) / 10000, "anonymised share = 1 − query clicks / page clicks");
    const hrs = (await sys<{ d: number }>(`select count(distinct date)::int d from ga4_rows where tenant_id = $1 and hour is not null`, [rid]))[0].d;
    assert.equal(hrs, 7, "the last 7 days (incl. today) are hourly");
    const g4 = (await sys<{ s: number; e: number }>(`select sum(sessions)::float8 s, sum(engagement_seconds)::float8 e from ga4_rows where tenant_id = $1 and date = $2`, [rid, iso(today - 20 * DAY)]))[0];
    assert.deepEqual([g4.s, g4.e], [30, 2200]);
    const ent = (await sys<{ entrances: number; key_events: number }>(`select entrances::float8, key_events::float8 from ga4_pages where tenant_id = $1 and date = $2 and page_path = '/a'`, [rid, iso(today - 20 * DAY)]))[0];
    assert.equal(ent.entrances, 30);
    const evk = (await sys<{ n: number }>(`select count(*)::int n from ga4_events where tenant_id = $1 and event_name = 'enquiry' and is_key_event and page_path = '/b'`, [rid]))[0].n;
    assert.ok(evk > 0);
    const flow = await sys<{ source: string; from_page: string; to_page: string; sessions: number; conversions: number }>(`select source, from_page, to_page, sessions::float8, conversions::float8 from ga4_paths where tenant_id = $1 order by sessions desc`, [rid]);
    assert.ok(flow.length >= 2 && flow.every((f) => f.source === "reconstructed"), "without Google access the flow is reconstructed and labelled");
    assert.ok(flow.some((f) => f.from_page === "/a" && f.to_page === "/b" && f.conversions > 0) && flow.some((f) => f.to_page === "(exit)"));
    const flowMsg = res.messages.find((m) => m.startsWith("Audience flow"))!;
    assert.ok(/RECONSTRUCTED/.test(flowMsg) && /BigQuery was not used: there is no Google sign-in or service-account key/.test(flowMsg), "the message says exactly why BigQuery was not used");
    const bqConn = await getConnection(rid, "bigquery");
    assert.ok(bqConn?.status === "error" && /Not used/.test(bqConn.check_result!.message) && /Nothing is required/.test(bqConn.check_result!.next!));
    assert.ok(windsorCalls.every((c) => c.accounts === SITE || c.accounts === PROP), "no unscoped Windsor call was made");
    assert.equal((await getConnection(rid, "gsc"))!.config.last_pull!.ok, true);
    const hourlyRes = await pullFirstParty(rid);
    assert.ok(hourlyRes.ok && hourlyRes.rows.ga4 > 0 && hourlyRes.rows.paths === 0);
    assert.equal((await sys<{ n: number }>(`select count(*)::int n from gsc_rows where tenant_id = $1 and search_type = 'web'`, [rid]))[0].n, sc.gsc.rows - img, "the hourly refresh replaces its window, it does not append");
    ok("pull: scoped, both tiers, page totals + anonymised share, image search, hourly week, pages, events, reconstructed flow with the stated reason");

    // pull-job machinery
    assert.equal(await pullIfStale(rid, 24, "builder"), null, "fresh data is not pulled again");
    const job = startPull(rid, 5, "manual");
    assert.equal(job.state, "running");
    await waitForPull(rid);
    const hist = await pullHistory(rid);
    assert.ok(hist.length >= 1 && hist[0].ok && hist[0].trigger === "manual" && hist[0].rows.gsc! > 0, "the run is recorded in pull_runs");
    ok("pull jobs: pullIfStale, startPull, waitForPull, pull_runs history");

    // chunk edges are fixed calendar blocks: the same chunk has the same dates whichever day it is pulled
    const wa = windows("2026-01-01", "2026-11-10", 7), wb = windows("2026-01-03", "2026-11-13", 7);
    assert.ok(wa.every((w) => (Date.parse(w.to) - Date.parse(w.from)) / DAY < 7) && wa[0].to === "2026-11-10" && wa.at(-1)!.from === "2026-01-01");
    assert.equal(wa.reduce((n, w) => n + (Date.parse(w.to) - Date.parse(w.from)) / DAY + 1, 0), (Date.parse("2026-11-10") - Date.parse("2026-01-01")) / DAY + 1, "the windows cover every day exactly once");
    const inner = (l: { from: string; to: string }[]) => l.slice(1, -1).map((w) => `${w.from}|${w.to}`);
    assert.ok(inner(wa).filter((k) => inner(wb).includes(k)).length >= inner(wa).length - 1, "three days later, the whole chunks are the same chunks");
    ok("windows: fixed calendar blocks, every day covered once");

    // an unchanged period is not pz_rewritten
    const pz_mark0 = Number((await sys<{ x: string }>(`select txid_current()::text x`))[0].x);
    const pz_same = await pullAll(rid, { days: 40 });
    assert.ok(pz_same.ok);
    const pz_rewritten = (await sys<{ n: number }>(`select count(*)::int n from gsc_rows where tenant_id = $1 and date < $3::date and xmin::text::bigint > $2`, [rid, pz_mark0, iso(today - 8 * DAY)]))[0].n;
    assert.equal(pz_rewritten, 0, "days whose data did not change keep their stored rows");
    assert.equal((await storedCounts(rid)).gsc.rows, sc.gsc.rows, "and nothing was lost or doubled");
    ok("pull: a period whose data is unchanged is left as stored");

    // a passing failure is retried inside the pull
    flaky = 2;
    const pz_log2: string[] = [];
    const pz_r2 = await pullAll(rid, { days: 40, onLog: (l) => pz_log2.push(l) });
    assert.ok(pz_r2.ok && flaky === 0 && pz_log2.some((l) => /image.*trying again/.test(l)) && !pz_log2.some((l) => /FAILED/.test(l)), pz_log2.join("\n"));
    assert.ok(!pz_r2.messages.some((m) => /Image search could not be read/.test(m)), "pz_after the retry nothing is missing");
    ok("pull: a busy or cut-off answer is retried and the part is stored");

    // a part that keeps failing is pz_owed, and is fetched again by the next pull — even a short top-up
    videoDown = true;
    const pz_log3: string[] = [];
    const pz_r3 = await pullAll(rid, { days: 150, onLog: (l) => pz_log3.push(l) });
    assert.ok(pz_r3.ok, "a surface that cannot be read does not fail the pull");
    assert.ok(pz_r3.messages.some((m) => /Video search could not be read .* fetched again with the next pull/.test(m)), pz_r3.messages.join("\n"));
    const pz_owed = (await getConnection(rid, "gsc"))!.config.gaps ?? [];
    assert.ok(pz_owed.length >= 2 && pz_owed.every((g) => g.kind.startsWith("gsc:video:") && /IncompleteRead/.test(g.why)), JSON.stringify(pz_owed));
    videoDown = false;
    gscFroms.length = 0;
    const pz_log4: string[] = [];
    const pz_r4 = await pullAll(rid, { days: 5, onLog: (l) => pz_log4.push(l) });
    assert.ok(pz_r4.ok && pz_log4.some((l) => /failed on an earlier pull are being fetched again/.test(l)), pz_log4.join("\n"));
    assert.ok(pz_owed.every((g) => gscFroms.includes(`video|q|${g.from}`)), "every pz_owed part was requested again");
    assert.deepEqual((await getConnection(rid, "gsc"))!.config.gaps, [], "and once stored it is no longer pz_owed");
    ok("pull: failed parts are kept as owed and fetched again by the next pull");

    // a full-history pull that was cut short carries on: parts already stored are not fetched again
    const pz_tf = tiers(FULL_DAYS, today - DAY);
    const pz_olds = windows(pz_tf.weekly!.from, pz_tf.weekly!.to, 28);
    const pz_kept = [pz_olds[2], pz_olds[5]];
    await mergeConfig(rid, "gsc", { resume: { at: new Date().toISOString(), days: FULL_DAYS, done: Object.fromEntries(pz_kept.map((w) => [`gsc:web:older|${w.from}|${w.to}`, 111])) } });
    gscFroms.length = 0;
    const pz_log5: string[] = [];
    const pz_r5 = await pullAll(rid, { onLog: (l) => pz_log5.push(l) });
    assert.ok(pz_r5.ok, pz_r5.messages.join("\n"));
    assert.ok(pz_log5.some((l) => /carrying on from where the last pull stopped — 2 part/.test(l)) && pz_log5.some((l) => /2 of \d+ part\(s\) were already stored before the restart/.test(l)), pz_log5.filter((l) => /carry|already/.test(l)).join("\n"));
    assert.ok(pz_kept.every((w) => !gscFroms.includes(`web|q|${w.from}`)) && gscFroms.includes(`web|q|${pz_olds[3].from}`), "the stored parts were not requested; the others were");
    const pz_after = (await getConnection(rid, "gsc"))!.config;
    assert.equal(pz_after.resume, null, "a pull that ran to its end leaves nothing to resume");
    // a stale or pz_newest-days record is not trusted
    await mergeConfig(rid, "gsc", { resume: { at: new Date(Date.now() - 80 * 3600e3).toISOString(), days: FULL_DAYS, done: { [`gsc:web:older|${pz_olds[2].from}|${pz_olds[2].to}`]: 1 } } });
    const { openLedger } = await import("@/server/connect/pull");
    assert.equal(openLedger(rid, (await getConnection(rid, "gsc"))!, FULL_DAYS).resumed, 0, "a record older than three days is ignored");
    const pz_newest = windows(pz_tf.daily.from, pz_tf.daily.to, 7)[0];
    await mergeConfig(rid, "gsc", { resume: { at: new Date().toISOString(), days: FULL_DAYS, done: { [`gsc:web:daily|${pz_newest.from}|${pz_newest.to}`]: 1, [`gsc:web:older|${pz_olds[2].from}|${pz_olds[2].to}`]: 1 } } });
    assert.equal(openLedger(rid, (await getConnection(rid, "gsc"))!, FULL_DAYS).resumed, 1, "the pz_newest days are always fetched again");
    assert.equal(openLedger(rid, (await getConnection(rid, "gsc"))!, 14).resumed, 0, "a top-up never resumes");
    await mergeConfig(rid, "gsc", { resume: null });
    ok("pull: a full-history pull cut short by a restart carries on from the parts already stored");
  } finally {
    if (demoProviders !== undefined) process.env.SCM_PROVIDERS = demoProviders;
    stubs = [];
  }

  console.log(`\nS1: ${passed} groups passed · ${calls.length} stubbed calls · 0 real outward calls`);
}

main().then(() => process.exit(0)).catch((e) => {
  console.error("\nS1 TEST FAILED:", e);
  process.exit(1);
});
