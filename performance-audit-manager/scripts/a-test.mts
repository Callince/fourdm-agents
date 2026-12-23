// Slice A test: the demo brand's first-party data, the S2 ingest stage and its gates, the lead sheet, the provider
// clients (metering, refusal, parsers — fetch is stubbed, nothing leaves this machine), model routing and the
// paid-media normalisers.
//   PAM_DATA_DIR=$(mktemp -d) PAM_LLM=off PAM_PROVIDERS=off PAM_AUTO_PULL=off PAM_SCHEDULER=off node --conditions=react-server --import tsx scripts/a-test.mts
import fs from "node:fs";
import path from "node:path";
import { fixture } from "./_fixture.mts";
import { sys, tx } from "@/server/db";

let failed = 0, passed = 0;
const ok = (cond: unknown, what: string, extra = "") => {
  if (cond) { passed++; console.log(`  ok   ${what}${extra ? ` — ${extra}` : ""}`); }
  else { failed++; console.log(`  FAIL ${what}${extra ? ` — ${extra}` : ""}`); }
};
const section = (t: string) => console.log(`\n${t}`);
const realFetch = globalThis.fetch;
// Nothing in this test may reach the network: any call that is not stubbed below fails loudly.
globalThis.fetch = (async (url: unknown) => { throw new Error(`unexpected network call in a test: ${String(url).slice(0, 80)}`); }) as typeof fetch;

const { agencyId, tenantId, campaignId } = await fixture();
const { getCampaign } = await import("@/server/campaigns");
const campaign = await getCampaign(tenantId, campaignId);
const one = async <T,>(sql: string, params: unknown[] = []) => (await tx([tenantId], (q) => q.one<T>(sql, params)))!;

// ───────────── 1. the demo seed ─────────────
section("1. Demo first-party data");
const { seedDemo, DEMO_TABLES, csvLine } = await import("@/server/connect/demo");
let t0 = Date.now();
const seed = await seedDemo(tenantId, campaignId);
const secs = (Date.now() - t0) / 1000;
ok(secs < 25, "seedDemo finishes under 25 s", `${secs.toFixed(1)} s, ${Object.values(seed.counts).reduce((a, b) => a + b, 0).toLocaleString("en-IN")} rows`);
ok(seed.window.start === campaign.start_date && seed.window.end === campaign.end_date, "the generated window is the brief's audit window", `${seed.window.start} → ${seed.window.end}, history from ${seed.window.history_start}`);
const MIN: Record<string, number> = { ad_rows: 30000, ad_reach: 500, ad_search_terms: 300, ad_keywords: 100, ad_impression_share: 900, ad_account_totals: 20, ga4_rows: 30000, ga4_pages: 10000, ga4_events: 10000, ga4_paths: 500, gsc_rows: 10000, gsc_page_totals: 1000, social_rows: 900, social_posts: 100, crm_leads: 5000 };
const stored: Record<string, number> = {};
for (const t of DEMO_TABLES) stored[t] = (await one<{ n: number }>(`select count(*)::int n from ${t} where tenant_id = $1`, [tenantId])).n;
ok(DEMO_TABLES.every((t) => stored[t] === seed.counts[t] && stored[t] >= (MIN[t] ?? 1)), "every first-party table holds the rows the generator wrote", DEMO_TABLES.map((t) => `${t} ${stored[t]}`).join(", "));
const camps = await one<{ n: number; meta: number; google: number; months: number }>(`select count(distinct campaign)::int n, (count(distinct campaign) filter (where platform = 'meta'))::int meta, (count(distinct campaign) filter (where platform = 'google_ads'))::int google, count(distinct date_trunc('month', date))::int months from ad_rows where tenant_id = $1`, [tenantId]);
ok(camps.n === 12 && camps.meta === 6 && camps.google === 6 && camps.months === 12, "12 campaigns (6 Meta, 6 Google) over 12 months", JSON.stringify(camps));
const ext = await one<{ n: number }>(`select count(*)::int n from ad_rows where tenant_id = $1 and (currency = '' or campaign_ext_id = '' or adset_ext_id = '' or ad_ext_id = '' or campaign_type = '' or format = '' or landing_url = '' or creative_url = '')`, [tenantId]);
ok(ext.n === 0, "the extended ad columns are filled on every row (currency, ids, type, format, landing and creative URL)");
const rec = await tx([tenantId], (q) => q.q<{ platform: string; month: string; detail: number; total: number }>(
  `select t.platform, to_char(t.month,'YYYY-MM') "month", d.spend::float8 detail, t.spend::float8 total from ad_account_totals t
     join (select platform, account_id, date_trunc('month', date)::date m, sum(spend) spend from ad_rows where tenant_id = $1 group by 1,2,3) d on d.platform = t.platform and d.account_id = t.account_id and d.m = t.month
    where t.tenant_id = $1`, [tenantId]));
const worst = Math.max(...rec.map((r) => Math.abs(r.detail - r.total) / r.total));
ok(rec.length === 24 && worst <= 0.01, "account totals reconcile with the detail rows within 1%", `${rec.length} account-months, largest gap ${(worst * 100).toFixed(3)}%`);
const paths = await one<{ src: string; n: number }>(`select max(source) src, count(distinct source)::int n from ga4_paths where tenant_id = $1`, [tenantId]);
ok(paths.src === "reconstructed" && paths.n === 1, "ga4_paths are labelled 'reconstructed'");
const waste = await one<{ share: number }>(`select (sum(spend) filter (where conversions = 0) / nullif(sum(spend), 0))::float8 share from ad_search_terms where tenant_id = $1 and campaign ilike '%NonBrand%' and month between $2 and $3`, [tenantId, campaign.start_date, campaign.end_date]);
ok(waste.share > 0.2 && waste.share < 0.34, "non-brand search: about a quarter of listed spend is on terms with no conversions", `${(waste.share * 100).toFixed(1)}%`);
const lift = await one<{ on_flight: number; off_flight: number }>(
  `with d as (select date, sum(clicks) c from gsc_rows where tenant_id = $1 and query ilike '%voltra%' and date between $2 and $3 group by 1),
        f as (select distinct date from ad_rows where tenant_id = $1 and campaign ilike '%Awareness%')
   select (avg(c) filter (where d.date in (select date from f)))::float8 on_flight, (avg(c) filter (where d.date not in (select date from f)))::float8 off_flight from d`, [tenantId, campaign.start_date, campaign.end_date]);
ok(lift.on_flight > lift.off_flight * 1.1, "brand search clicks are higher on awareness-flight days", `${Math.round(lift.on_flight)} vs ${Math.round(lift.off_flight)} a day`);
const untagged = await one<{ n: number }>(`select count(*)::int n from ga4_rows where tenant_id = $1 and campaign = '(not set)' and source_medium = 'facebook / paid_social'`, [tenantId]);
const mism = await one<{ n: number }>(`select count(*)::int n from ga4_rows where tenant_id = $1 and campaign = 'vm_bofu_leads_exchange_offer_broad_hyd_pun'`, [tenantId]);
ok(untagged.n > 0 && mism.n > 0, "GA4 carries one untagged campaign and one with a mismatched utm_campaign");
t0 = Date.now();
const again = await seedDemo(tenantId, campaignId);
const after = (await one<{ n: number }>(`select count(*)::int n from ad_rows where tenant_id = $1`, [tenantId])).n;
ok(after === seed.counts.ad_rows && JSON.stringify(again.counts) === JSON.stringify(seed.counts), "seeding again replaces the rows (idempotent, deterministic)", `${((Date.now() - t0) / 1000).toFixed(1)} s`);
ok(csvLine('a,"b,""c""",,d').join("|") === 'a|b,"c"||d', "CSV line parser handles quotes and empty fields");

// ───────────── 2. the S2 stage and its gates ─────────────
section("2. Stage S2 — first-party ingest");
const { runAgent } = await import("@/server/agents/pipeline");
type Run = { status: string; mode: string; markdown: string; error: string | null; output: Record<string, unknown>; gate: { passed: boolean; hard: boolean; reason: string; checks: { check: string; passed: boolean }[] } };
const runRow = () => one<Run>(`select status, mode, markdown, error, output, gate from agent_runs where campaign_id = $1 and agent = 'ingest'`, [campaignId]);
t0 = Date.now();
let res = await runAgent(tenantId, campaignId, "ingest");
let run = await runRow();
const out = run.output as Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
ok(res === true && run.status === "done" && run.mode === "rules", "the stage finishes and no model is called", `${((Date.now() - t0) / 1000).toFixed(1)} s`);
const KEYS = ["sources", "window", "history_from", "currency", "reconciliation", "ga4_vs_clicks", "ga4_depth", "crm", "missing_sources", "modelled_needed", "attribution_sources", "actions", "evidence", "coverage"];
ok(KEYS.every((k) => k in out), "output has every key the contract lists", KEYS.filter((k) => !(k in out)).join(", ") || "all present");
ok(run.gate.checks.length === 4 && run.gate.checks[0].passed && run.gate.checks[1].passed && !(run.gate.hard && !run.gate.passed), "both hard gates pass on the demo data", run.gate.checks.map((c) => `${c.passed ? "✓" : "✗"} ${c.check}`).join(" | "));
ok(out.reconciliation.length === 24 && out.reconciliation.every((r: { passed: boolean; diff_pct: number }) => r.passed && r.diff_pct <= 1), "reconciliation lists 24 account-months, all within 1%");
const ratio = Object.fromEntries(out.ga4_vs_clicks.map((r: { platform: string; ratio: number }) => [r.platform, r.ratio]));
ok(ratio.meta > 0.3 && ratio.meta < 1.1 && ratio.google_ads > 0.5 && ratio.google_ads < 1.1, "GA4 paid sessions are set beside clicks for both platforms", JSON.stringify(ratio));
const src = Object.fromEntries(out.sources.map((s: { key: string; status: string }) => [s.key, s.status]));
ok(["meta_ads", "google_ads", "ga4", "gsc", "organic_social", "lead_sheet", "google_ads.search_terms", "google_ads.keywords", "google_ads.impression_share", "meta_ads.reach"].every((k) => src[k] === "ready") && src.bigquery !== "ready", "sources: everything seeded is ready; the BigQuery export is reported as missing", JSON.stringify(src));
ok(out.ga4_depth === "aggregate" && out.crm.rows > 5000 && out.crm.source === "demo" && out.attribution_sources.platform && out.attribution_sources.ga4 && out.attribution_sources.crm, "GA4 depth, the lead sheet and the attribution sources are stated");
ok(out.missing_sources.some((m: { key: string; impact: string }) => m.key === "bigquery" && m.impact.length > 20) && run.gate.reason.includes("missing"), "a missing source is listed with what it costs the audit (soft flag)");
const cells = await tx([tenantId], (q) => q.q<{ cell_id: string; display: string }>(`select cell_id, display from cells where campaign_id = $1 and stage = 'S2'`, [campaignId]));
const cell = Object.fromEntries(cells.map((c) => [c.cell_id, c.display]));
ok(cell["S2.spend.window"]?.startsWith("₹") && cell["S2.spend.meta"] && cell["S2.recon.max_diff"]?.endsWith("%") && cell["S2.ga4_ratio.meta"], "figures are registered in the numbers register", `${cells.length} cells · spend ${cell["S2.spend.window"]} · largest gap ${cell["S2.recon.max_diff"]}`);
const tokens = [...run.markdown.matchAll(/\{\{\s*([^{}]+?)\s*\}\}/g)].map((m) => m[1]);
ok(tokens.length > 5 && tokens.every((t) => t in cell) && run.markdown.length > 1500, "the document uses only registered cells for its figures", `${tokens.length} tokens, ${run.markdown.split(/\s+/).length} words`);

// a tampered platform total → the reconciliation gate (hard) fails
await tx([tenantId], (q) => q.q(`update ad_account_totals set spend = spend * 1.04 where tenant_id = $1 and platform = 'meta' and month = date_trunc('month', $2::date)`, [tenantId, campaign.end_date]));
res = await runAgent(tenantId, campaignId, "ingest");
run = await runRow();
ok(res === "gate" && run.status === "gate_failed" && run.gate.hard && !run.gate.passed && /Meta Ads account .* apart/.test(run.gate.reason) && run.gate.reason.includes(campaign.end_date!.slice(0, 7)), "a platform total 4% away stops the run with a named reason", run.gate.reason.slice(0, 150));
await tx([tenantId], (q) => q.q(`update ad_account_totals set spend = spend / 1.04 where tenant_id = $1 and platform = 'meta' and month = date_trunc('month', $2::date)`, [tenantId, campaign.end_date]));

// a window with no spend → the first hard gate fails
await sys(`update campaigns set start_date = '2019-01-01', end_date = '2019-03-31' where id = $1`, [campaignId]);
res = await runAgent(tenantId, campaignId, "ingest");
run = await runRow();
ok(res === "gate" && run.gate.hard && !run.gate.passed && !run.gate.checks[0].passed && /2019-01-01/.test(run.gate.reason), "an audit window with no spend stops the run and says what to do", run.gate.reason.slice(0, 130));
await sys(`update campaigns set start_date = $2, end_date = $3 where id = $1`, [campaignId, campaign.start_date, campaign.end_date]);

// partial data never throws: no GA4, no totals
await sys(`update ad_account_totals set month = month - interval '20 years' where tenant_id = $1`, [tenantId]);
await sys(`update ga4_rows set date = date - interval '20 years' where tenant_id = $1`, [tenantId]);
res = await runAgent(tenantId, campaignId, "ingest");
run = await runRow();
const o2 = run.output as Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
ok(res === true && run.status === "done" && !run.gate.passed && !run.gate.hard && o2.reconciliation.length === 0 && o2.ga4_depth === "none" && o2.ga4_vs_clicks.every((r: { ratio: number | null }) => r.ratio === null) && /could not be reconciled/.test(run.gate.reason), "without GA4 and without platform totals the stage still finishes, with both stated as gaps (ratios absent, never 0)");
await sys(`update ga4_rows set date = date + interval '20 years' where tenant_id = $1`, [tenantId]);
await sys(`update ad_account_totals set month = month + interval '20 years' where tenant_id = $1`, [tenantId]);
res = await runAgent(tenantId, campaignId, "ingest");
ok(res === true && (await runRow()).output.reconciliation !== undefined && ((await runRow()).output as { reconciliation: unknown[] }).reconciliation.length === 24, "restored: the stage passes again");

// ───────────── 3. the lead sheet ─────────────
section("3. Lead sheet");
const { loadLeadSheet } = await import("@/server/connect/leads");
const demoLeads = await loadLeadSheet(tenantId, campaignId);
ok(demoLeads.source === "demo" && demoLeads.rows === seed.counts.crm_leads, "the demo audit reports its generated lead sheet without touching it", `${demoLeads.rows} leads`);
const sheet = path.join(process.env.PAM_DATA_DIR!, "leads-test.csv");
fs.writeFileSync(sheet, [
  "Lead Created Date,Customer Name,Mobile,Campaign Name,Lead Source,City,Lead Status,Deal Value,Remarks",
  '02/06/2026,Asha R,9800000001,VM_BOFU_Leads_TestRide_LAL-1pc_BLR,facebook,Bengaluru,Test ride done,,"called twice, keen"',
  "03/06/2026,Ravi K,9800000002,VM_BOFU_Leads_TestRide_LAL-1pc_BLR,facebook,Bengaluru,Won - Delivered,125000,",
  "15/06/2026,Meena S,9800000003,VM_PMax_Leads_TestRide_IN,google,Chennai,Junk - wrong number,,",
  "2026-07-01,John D,9800000004,VM_PMax_Leads_TestRide_IN,google,Pune,New,,",
  "not a date,Sam P,9800000005,,walk-in,Kochi,Not interested,,",
].join("\n"));
const doc = await one<{ id: string }>(`insert into documents (tenant_id, campaign_id, kind, filename, mime, size, path) values ($1,$2,'leads','leads-test.csv','text/csv',1,$3) returning id`, [tenantId, campaignId, sheet]);
const ll = await loadLeadSheet(tenantId, campaignId);
const up = await tx([tenantId], (q) => q.q<{ lead_date: string | null; utm_campaign: string; platform: string; qualified: boolean | null; won: boolean | null; value: number | null; raw: Record<string, unknown> }>(
  `select to_char(lead_date,'YYYY-MM-DD') lead_date, utm_campaign, platform, qualified, won, value::float8 value, raw from crm_leads where tenant_id = $1 and source = 'upload' order by id`, [tenantId]));
ok(ll.rows === 5 && ll.source === "upload" && ll.columns_mapped.lead_date === "Lead Created Date" && ll.columns_mapped.utm_campaign === "Campaign Name" && ll.columns_mapped.stage === "Lead Status" && ll.columns_mapped.value === "Deal Value", "columns are matched by name", JSON.stringify(ll.columns_mapped));
ok(up[0].lead_date === "2026-06-02" && up[2].lead_date === "2026-06-15" && up[3].lead_date === "2026-07-01" && up[4].lead_date === null, "day-first and ISO dates are read; an unreadable date stays empty");
ok(up[0].qualified === true && up[0].won === false && up[1].won === true && up[1].qualified === true && up[1].value === 125000 && up[2].qualified === false && up[3].qualified === null && up[4].qualified === false, "qualified / won come from the stage; an undecided stage stays unknown, never 'no'");
ok(up[0].platform === "meta" && up[2].platform === "google_ads" && up[4].platform === "", "the ad platform is read from the lead source");
ok(ll.dropped_personal.includes("Customer Name") && ll.dropped_personal.includes("Mobile") && up.every((r) => !JSON.stringify(r.raw).includes("98000")) && "Remarks" in up[0].raw, "personal columns are not stored; other unmatched columns are kept", `dropped: ${ll.dropped_personal.join(", ")}`);
const demoStill = (await one<{ n: number }>(`select count(*)::int n from crm_leads where tenant_id = $1 and source = 'demo'`, [tenantId])).n;
ok(demoStill === seed.counts.crm_leads && (await loadLeadSheet(tenantId, campaignId)).rows === 5 && (await one<{ n: number }>(`select count(*)::int n from crm_leads where tenant_id = $1 and source = 'upload'`, [tenantId])).n === 5, "loading again replaces the uploaded rows only");
await tx([tenantId], async (q) => { await q.q(`delete from documents where id = $1`, [doc.id]); await q.q(`delete from crm_leads where tenant_id = $1 and source = 'upload'`, [tenantId]); await q.q(`delete from connections where tenant_id = $1 and key = 'lead_sheet' and route = 'direct' and accounts::text like '%leads-test%'`, [tenantId]); });
fs.writeFileSync(sheet, "just one column\nnothing");
const bad = await one<{ id: string }>(`insert into documents (tenant_id, campaign_id, kind, filename, mime, size, path) values ($1,$2,'leads','gone.xlsx','x',1,$3) returning id`, [tenantId, campaignId, path.join(process.env.PAM_DATA_DIR!, "gone.xlsx")]);
const miss = await loadLeadSheet(tenantId, campaignId);
ok(miss.rows === 0 && /no longer in storage/.test(miss.notes[0] ?? ""), "a missing file does not throw — it is reported", miss.notes[0]);
await tx([tenantId], (q) => q.q(`delete from documents where id = $1`, [bad.id]));

// ───────────── 4. provider clients ─────────────
section("4. Providers");
const P = await import("@/server/providers");
const refusal = async (fn: () => Promise<unknown>) => { try { await fn(); return null; } catch (e) { return e instanceof P.ProviderUnavailable ? e : null; } };
const offs = await Promise.all([refusal(() => P.dfs(tenantId, "/v3/x", {})), refusal(() => P.apifyRun(tenantId, "a/b", {})), refusal(() => P.pagespeed(tenantId, "https://x.example")), refusal(() => P.igBusinessDiscovery(tenantId, "x")), refusal(() => P.youtubeChannelVideos(tenantId, "@x"))]);
ok(offs.every((e) => e?.reason === "off"), "PAM_PROVIDERS=off: every client refuses with ProviderUnavailable", offs.map((e) => e?.provider).join(", "));
process.env.PAM_PROVIDERS = "on";
const demos = await Promise.all([refusal(() => P.dfs(tenantId, "/v3/x", {})), refusal(() => P.apifyRun(tenantId, "a/b", {})), refusal(() => P.igBusinessDiscovery(tenantId, "x")), refusal(() => P.youtubeChannelVideos(tenantId, "@x"))]);
ok(demos.every((e) => e?.reason === "demo"), "the demo brand: every client refuses with reason 'demo'");
ok(P.apifyCost({ pricingInfo: { pricingModel: "PAY_PER_EVENT", pricingPerEvent: { actorChargeEvents: { ad: { eventPriceUsd: 0.00039 }, "apify-actor-start": { eventPriceUsd: 0.005 } } } }, chargedEventCounts: { ad: 150, "apify-actor-start": 1 }, usageTotalUsd: 0.4 }, 150) === 0.0635
  && P.apifyCost({ pricingInfo: { pricingModel: "PRICE_PER_DATASET_ITEM", pricePerUnitUsd: 0.0013 } }, 60) === 0.078 && P.apifyCost({ usageTotalUsd: 0.021 }, 5) === 0.021 && P.apifyCost({}, 5) === null, "Apify cost: per event, per result, platform usage, or unknown (null)");
const ig = P.parseIgDiscovery({ business_discovery: { followers_count: 120000, media_count: 800, media: { data: [{ id: "1", timestamp: "2026-10-01T10:00:00+0000", media_type: "VIDEO", caption: "hi", like_count: 50, comments_count: 4, permalink: "https://instagram.com/p/x" }, { id: "2", media_type: "IMAGE" }] } } });
ok(ig.profile.followers === 120000 && ig.media.length === 2 && ig.media[1].like_count === null && P.graphReason(400, { code: 190 }) === "rejected" && P.graphReason(400, { code: 4 }) === "no_credit" && P.graphReason(200, undefined) === null, "Instagram Business Discovery: parser keeps hidden counts as null; Graph errors are classified");
const yt = P.parseYtVideos({ items: [{ id: "v1", snippet: { publishedAt: "2026-09-01T00:00:00Z", title: "t" }, statistics: { viewCount: "1200", likeCount: "30" } }] });
ok(yt[0].views === 1200 && yt[0].comments === null && P.googleApiReason(403, { errors: [{ reason: "quotaExceeded" }] }) === "no_credit" && P.googleApiReason(400, { message: "API key not valid" }) === "rejected", "YouTube Data API: parser and error classes");

// A real (non-demo) brand with stubbed HTTP: the Apify run is reserved, capped, settled with the real charge and cached.
const { createTenant } = await import("@/server/tenants");
const { putCredential } = await import("@/server/vault");
const { openRun, runLedger, runScope } = await import("@/server/providers/budget");
const real = await createTenant(agencyId, { name: "Budget Test Brand", domain: "budget-test.example" });
await tx([real.id], (q) => putCredential(q, real.id, "apify", { api_token: "apify_api_TESTTESTTESTTESTTESTTEST1" }));
const calls: string[] = [];
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
globalThis.fetch = (async (u: unknown, init?: RequestInit) => {
  const url = String(u);
  calls.push(`${init?.method ?? "GET"} ${url.replace(/^https:\/\/api\.apify\.com/, "").replace(/\?.*$/, "")}${/[?&]memory=(\d+)/.test(url) ? ` mem=${RegExp.$1}` : ""}${/maxTotalChargeUsd=([\d.]+)/.test(url) ? ` cap=${RegExp.$1}` : ""}`);
  if (/\/v2\/acts\/automation-lab~facebook-ads-library\/runs/.test(url)) return json({ data: { id: "RUN1", status: "RUNNING", defaultDatasetId: "DS1" } }, 201);
  if (/\/v2\/actor-runs\/RUN1/.test(url)) return json({ data: { id: "RUN1", status: "SUCCEEDED", defaultDatasetId: "DS1", usageTotalUsd: 0.3, pricingInfo: { pricingModel: "PAY_PER_EVENT", pricingPerEvent: { actorChargeEvents: { ad: { eventPriceUsd: 0.00039 }, start: { eventPriceUsd: 0.005 } } } }, chargedEventCounts: { ad: 3, start: 1 } } });
  if (/\/v2\/datasets\/DS1\/items/.test(url)) return json([{ ad: 1 }, { ad: 2 }, { ad: 3 }]);
  throw new Error(`unexpected network call in a test: ${url.slice(0, 80)}`);
}) as typeof fetch;
openRun("run-a", 2.5, { "apify:meta_ads": 0.3 });
const scope = { tenantId: real.id, campaignId: null, runId: "run-a", agent: "market" };
const first = await runScope.run(scope, () => P.apifyRun<{ ad: number }>(real.id, "automation-lab/facebook-ads-library", { urls: ["x"] }, { line: "apify:meta_ads", estUsd: 0.06, maxItems: 150 }));
const led = runLedger("run-a")!;
ok(first.items.length === 3 && !first.cached && Math.abs((first.costUsd ?? 0) - 0.00617) < 1e-9 && Math.abs(led.spent - 0.00617) < 1e-9 && led.by_line[0].key === "apify:meta_ads", "apifyRun: one run, settled with what the events cost (not the estimate)", `cost $${first.costUsd} · ledger $${led.spent.toFixed(5)}`);
ok(calls.length === 3 && / mem=256/.test(calls[0]) && / cap=0\.07/.test(calls[0]) && calls.filter((c) => c.startsWith("POST")).length === 1, "apifyRun: lowest memory, a charge ceiling passed to Apify, one start per job", calls.join(" → "));
const second = await runScope.run(scope, () => P.apifyRun(real.id, "automation-lab/facebook-ads-library", { urls: ["x"] }, { line: "apify:meta_ads", estUsd: 0.06, maxItems: 150 }));
ok(second.cached && second.costUsd === 0 && calls.length === 3 && Math.abs(runLedger("run-a")!.spent - 0.00617) < 1e-9, "the same job again is served from the cache: no call, no charge");
const over = await runScope.run(scope, () => refusal(() => P.apifyRun(real.id, "automation-lab/facebook-ads-library", { urls: ["y"] }, { line: "apify:meta_ads", estUsd: 0.5 })));
ok(over?.reason === "budget" && calls.length === 3 && runLedger("run-a")!.refused === 1, "a job above its line's allowance is refused before anything is sent (reason 'budget')", over?.message);
openRun("run-b", 0.25, {});
const cap = await runScope.run({ ...scope, runId: "run-b" }, () => refusal(() => P.apifyRun(real.id, "x/y", {}, { estUsd: 0.3 })));
ok(cap?.reason === "budget" && runLedger("run-b")!.cap_reached, "a job above the run's cost cap is refused and the run is flagged");
const noKey = await refusal(() => P.youtubeChannelVideos(real.id, "@somechannel"));
const sharedYt = !!(await (await import("@/server/llm")).serviceKey(real.id, "youtube"));
ok(sharedYt || noKey?.reason === "no_key", "without a key the YouTube client says 'no_key'", sharedYt ? "skipped: a shared key exists on this machine" : noKey?.hint.slice(0, 60));
process.env.PAM_PROVIDERS = "off";
globalThis.fetch = (async (url: unknown) => { throw new Error(`unexpected network call in a test: ${String(url).slice(0, 80)}`); }) as typeof fetch;

// ───────────── 5. model routing ─────────────
section("5. Model routing");
const L = await import("@/server/llm");
const { resolveModel } = await import("@/server/llm-peers");
const { setModelRoute, modelRoutes } = await import("@/server/settings");
const firstParty = (Object.keys(L.TASKS) as (keyof typeof L.TASKS)[]).filter((k) => L.TASKS[k].firstParty);
ok(firstParty.length >= 12 && firstParty.every((k) => L.TASKS[k].provider === "anthropic") && !L.TASKS.tag_public.firstParty && !L.TASKS.vision.firstParty && !L.TASKS.verifier.firstParty && !L.TASKS.competitors.firstParty, "every first-party task has an Anthropic house route; only public-data tasks sit on OpenRouter");
await sys(`update tenants set settings = jsonb_set(coalesce(settings,'{}'::jsonb), '{llm}', '{"tasks":{"forensics":{"provider":"openrouter","model":"deepseek/deepseek-v4.1-flash"},"tag_public":{"provider":"openrouter","model":"x/custom"}}}'::jsonb) where id = $1`, [tenantId]);
const r1 = await L.resolveRoute(tenantId, "forensics");
const r2 = await L.resolveRoute(tenantId, "strategy", { provider: "openrouter", model: "google/gemini-3.7-flash" });
const r3 = await L.resolveRoute(tenantId, "tag_public");
const r4 = await L.resolveRoute(tenantId, "tag_public", undefined, true);
ok(r1.provider === "anthropic" && /^claude-/.test(r1.model) && r2.provider === "anthropic" && /^claude-/.test(r2.model), "a first-party task cannot be routed to OpenRouter by a saved setting or an override", `forensics → ${r1.provider}/${r1.model}; strategy → ${r2.provider}/${r2.model}`);
ok(r3.provider === "openrouter" && r3.model === "x/custom" && r4.provider === "anthropic" && /^claude-/.test(r4.model), "a public task keeps its OpenRouter route — unless the caller marks the call Anthropic-only");
let refused = "";
try { await setModelRoute(tenantId, "forensics", { provider: "openrouter", model: "x/y" }); } catch (e) { refused = (e as Error).message; }
ok(/Anthropic only/.test(refused), "Settings refuses to save an OpenRouter route for a first-party task", refused.slice(0, 90));
await setModelRoute(tenantId, "forensics", null);
await setModelRoute(tenantId, "tag_public", null);
const routes = await modelRoutes(tenantId);
ok(routes.length === Object.keys(L.TASKS).length && routes.every((r) => (r.first_party ? r.locked === "anthropic" && r.current.provider === "anthropic" : r.locked === null)) && routes.find((r) => r.task === "strategy_deep")!.current.model === "claude-opus-5-5", "the Models page lists every task with its lock and fallback", `${routes.length} tasks`);
ok(L.fallbackOf("strategy_deep").model === "claude-sonnet-5-5" && L.fallbackOf("forensics").model === "claude-opus-5-5" && L.fallbackOf("tag_first_party").model === "claude-sonnet-5-5" && L.fallbackOf("tag_public").model === "claude-haiku-5-5" && L.fallbackOf("vision").model === "claude-sonnet-5-5" && L.fallbackOf("verifier").model === "claude-haiku-5-5", "fallbacks follow the routing table (Opus↔Sonnet, Haiku→Sonnet, DeepSeek→Haiku, vision→Sonnet, verifier→Haiku)");
const peer = (id: string, o: Partial<{ outPerM: number; created: number; gone: boolean; text: boolean }> = {}) => ({ id, name: id, context: 1e6, inPerM: 0.1, outPerM: o.outPerM ?? 1, created: o.created ?? 1, json: true, text: o.text ?? true, gone: o.gone });
const book = [peer("google/gemini-3.5-flash", { created: 5 }), peer("google/gemini-4-flash", { created: 9 }), peer("google/gemini-4-flash-preview", { created: 10 }), peer("google/gemini-4-pro", { created: 9, outPerM: 9 }), peer("deepseek/deepseek-chat", { outPerM: 0.4 }), peer("deepseek/deepseek-reasoner", { outPerM: 2 }), peer("deepseek/deepseek-v4.1-flash", { gone: true })];
ok(resolveModel("google/gemini-4-flash", book) === "google/gemini-4-flash" && resolveModel("google/gemini-3.7-flash", book) === "google/gemini-3.5-flash" && resolveModel("deepseek/deepseek-v4.1-flash", book) === "deepseek/deepseek-chat" && resolveModel("google/gemini-3.7-flash", []) === "google/gemini-3.7-flash" && resolveModel("nolab/x-1", book) === "nolab/x-1",
  "OpenRouter names are resolved against the catalogue: exact id, else the same family (no previews), else the lab's cheapest; unchanged when unknown");
let off = "";
try { await L.runLLM({ tenantId, task: "forensics", system: "s", prompt: "p" }); } catch (e) { off = e instanceof L.LLMUnavailable ? "LLMUnavailable" : String(e); }
ok(off === "LLMUnavailable", "PAM_LLM=off: no model call is made");
ok(L.cleanKey("openrouter", '  "Bearer sk-or-v1-abcdefghijklmnopqrstuvwxyz0123" ') === "sk-or-v1-abcdefghijklmnopqrstuvwxyz0123" && (await L.llmStatus(tenantId)).off === true && typeof (await L.serviceKey(tenantId, "instagram")) !== "undefined", "cleanKey, llmStatus and serviceKey('instagram' | 'youtube') still work");
const j = L.readJson('Here you go:\n```json\n{"a": 1, "b": [1,2,],}\n```');
ok(j?.repaired === "cleaned" && (j.value as { a: number }).a === 1 && L.readJson("no json here") === null, "a model's JSON is still read tolerantly");

// ───────────── 6. catalogue, normalisers, dates ─────────────
section("6. Catalogue and normalisers");
const C = await import("@/server/connect/catalog");
const N = await import("@/server/connect/adnorm");
const A = await import("@/server/connect/ads");
const { normAccount } = await import("@/server/connect/windsor");
ok(C.REQUIRED_KEYS.join() === "meta_ads,google_ads,ga4,gsc" && C.PROVIDER_KEYS.join() === "apify,dataforseo,instagram,youtube" && !C.CATALOG.some((c) => /ahrefs/i.test(JSON.stringify(c))) && C.CATALOG.filter((c) => c.feeds === "ads").every((c) => c.routes.join() === "windsor") && C.CATALOG.every((c) => c.impact.length > 20), "the catalogue: four required sources, four keys, no Ahrefs, ad accounts through Windsor only, every source says what its absence costs");
ok(normAccount("act_123456") === "123456" && normAccount("123-456-7890") === "1234567890" && normAccount("sc-domain:Example.com") === "example.com" && normAccount("properties/4001") === "4001", "account ids compare across the forms the sources use");
const meta = N.normalizeMetaAds([
  { account_id: "123", campaign: "C1", campaign_objective: "OUTCOME_LEADS", adset_name: "S1", ad_name: "A1", publisher_platform: "instagram", platform_position: "instagram_reels", date: "2026-10-01", spend: "100.5", impressions: 1000, reach: 800, clicks: 40, link_clicks: 25, actions_lead: 5, actions_offsite_conversion_fb_pixel_lead: 2, actions_onsite_conversion_lead_grouped: 3, account_currency: "inr", campaign_id: "c-1" },
  { account_id: "123", campaign: "C2", campaign_objective: "OUTCOME_LEADS", adset_name: "S1", ad_name: "A1", date: "20261001", spend: 50, impressions: 500, clicks: 10, actions_offsite_conversion_fb_pixel_custom: 7 },
  { account_id: "999", campaign: "other brand", date: "2026-10-01", spend: 1 },
  { account_id: "123", campaign: "C1", date: "", spend: 1 },
], ["act_123"]);
const m1 = meta.rows.find((r) => r.campaign === "C1")!, m2 = meta.rows.find((r) => r.campaign === "C2")!;
ok(meta.rows.length === 2 && meta.dropped === 1 && meta.skipped === 1 && m1.leads === 5 && m1.link_clicks === 25 && m1.clicks === 40 && m1.medium === "Instagram Reels" && m1.placement === "Instagram Reels" && m1.currency === "INR" && m1.campaign_type === "lead_form" && m1.campaign_ext_id === "c-1", "Meta rows: leads are not double-counted, link clicks kept apart from all clicks, another account's rows dropped");
ok(m2.leads === 7 && meta.customLeadCampaigns === 1 && m2.link_clicks === 10 && m2.medium === "Meta", "a leads campaign with only custom conversions counts them as its leads; no link-click field → all clicks stand in");
const goog = N.normalizeGoogleAds(
  [{ account_id: "111-222-3333", campaign: "Search A", advertising_channel_type: "SEARCH", ad_group_name: "G1", date: "2026-10-01", spend: 10, impressions: 100, clicks: 9, conversions: 1, device: "MOBILE" }],
  [{ account_id: "1112223333", campaign: "Search A", advertising_channel_type: "SEARCH", date: "2026-10-01", spend: 10, impressions: 100, clicks: 9 }, { account_id: "1112223333", campaign: "PMax B", advertising_channel_type: "PERFORMANCE_MAX", date: "2026-10-01", spend: 30, impressions: 900, clicks: 12, conversions: 2 }],
  ["111-222-3333"]);
ok(goog.rows.length === 2 && goog.rows.reduce((t, r) => t + r.spend, 0) === 40 && goog.rows.find((r) => r.campaign === "PMax B")!.campaign_type === "pmax" && goog.rows.find((r) => r.campaign === "Search A")!.device === "mobile" && goog.rows.find((r) => r.campaign === "Search A")!.format === "text", "Google rows: ad-group rows, plus campaign-level rows only for campaigns without ad groups (Performance Max) — nothing counted twice");
ok(N.shareOf("< 10%") === null && N.shareOf("45.2%") === 0.452 && N.shareOf(0.31) === 0.31 && N.shareOf(62) === 0.62 && N.shareOf("--") === null && N.shareOf("") === null, "impression share: '< 10%' is unknown, percents and fractions agree");
const is = N.normalizeImpressionShare([{ account_id: "1", campaign: "S", date: "2026-10-01", search_impression_share: "41%", search_budget_lost_impression_share: 0.21, search_rank_lost_impression_share: "38", impressions: 10 }, { account_id: "1", campaign: "PMax", date: "2026-10-01", impressions: 5 }], ["1"]);
ok(is.rows.length === 1 && is.rows[0].impression_share === 0.41 && is.rows[0].lost_rank === 0.38, "a campaign with no search impression share gets no row (rather than a row of nulls)");
const tot = N.normalizeAccountTotals("meta", [{ account_id: "act_5", date: "2026-09-30", spend: 10, impressions: 1, clicks: 1 }, { account_id: "5", date: "2026-10-01", spend: 20 }, { account_id: "5", date: "2026-10-31", spend: 5, account_currency: "INR" }], ["5"]);
ok(tot.rows.length === 2 && tot.rows.find((r) => r.month === "2026-10-01")!.spend === 25 && tot.rows.find((r) => r.month === "2026-10-01")!.currency === "INR", "account totals are summed by month");
const kw = N.normalizeKeywords([{ account_id: "1", campaign: "S", ad_group_name: "G", keyword_text: "ev scooter", keyword_match_type: "phrase", quality_score: "7", search_predicted_ctr: "Above average", creative_quality_score: "BELOW_AVERAGE", spend: 5 }, { account_id: "1", campaign: "S", ad_group_name: "G", keyword_text: "rare", quality_score: "--" }], ["1"], "2026-10-01");
ok(kw.rows[0].quality_score === 7 && kw.rows[0].expected_ctr === "ABOVE_AVERAGE" && kw.rows[0].ad_relevance === "BELOW_AVERAGE" && kw.rows[0].landing_page_experience === null && kw.rows[1].quality_score === null && kw.rows[0].match_type === "PHRASE", "keywords: Quality Score parts are read; an unrated keyword is null, never 0");
const st = N.normalizeSearchTerms([{ account_id: "1", campaign: "S", ad_group_name: "G", search_term: "ev scooter", spend: 4, clicks: 2 }, { account_id: "1", campaign: "S", ad_group_name: "G", search_term: "ev scooter", spend: 6, clicks: 3, conversions: 1 }, { account_id: "1", campaign: "S", search_term: "" }], ["1"], "2026-10-01");
ok(st.rows.length === 1 && st.rows[0].spend === 10 && st.rows[0].clicks === 5 && st.rows[0].conversions === 1 && st.skipped === 1, "search terms are summed per term and month");
const rc = N.normalizeReach("meta", [{ account_id: "1", campaign: "C", reach: 1000, impressions: 3200, spend: 50 }, { account_id: "1", campaign: "C", reach: 400, impressions: 500 }], ["1"], { from: "2026-10-05", to: "2026-10-11" }, "campaign");
ok(rc.rows.length === 1 && rc.rows[0].reach === 1000 && rc.rows[0].frequency === 3.2 && rc.rows[0].period_end === "2026-10-11", "reach: one row per entity and period, frequency derived when the source sends none, never summed");
const so = N.normalizeSocial("youtube", [{ account_id: "UC1", account_name: "Ch", date: "2026-10-01", views: 500, likes: 10, comments: 2 }], ["UC1"]);
ok(so.rows[0].video_views === 500 && so.rows[0].engagements === 12 && so.rows[0].reach === null && so.rows[0].followers === null, "organic social: a metric the source did not send stays null");
const mw = A.monthWindows("2026-08-15", "2026-10-10");
ok(mw.length === 3 && mw[0].from === "2026-10-01" && mw[0].to === "2026-10-10" && mw[2].from === "2026-08-01" && mw[2].to === "2026-08-31" && A.monthEnd("2028-02-10") === "2028-02-29", "month windows are whole months (the last cut at the end), so month-grain detail is never left partial");
const span = await A.adsSpan(tenantId);
ok(span.start <= seed.window.history_start && span.start.endsWith("-01") && span.window?.from === campaign.start_date && span.full, "a full ads pull reaches back to six months before the audit window, from the first of a month", `${span.start} → ${span.end}`);
let unscoped = "";
try { await A.wAds({ route: "windsor", key: "k" }, C.catalogItem("meta_ads")!, "facebook", ["account_id"], [], { from: "2026-10-01", to: "2026-10-02" }); } catch (e) { unscoped = (e as Error).message; }
ok(/No Meta Ads account is selected/.test(unscoped), "a Windsor call with no selected account is refused before it is sent", unscoped);
const { pullAll, connectionSummary } = await import("@/server/connect");
const pa = await pullAll(tenantId);
const summary = await connectionSummary(tenantId);
ok(pa.ok && pa.rows.ads === 0 && /Demo brand/.test(pa.messages[0]) && summary.some((s) => s.key === "meta_ads" && s.status === "ready") && summary.some((s) => s.key === "google_ads"), "pullAll is a no-op for the demo brand; connectionSummary lists the demo connections", summary.map((s) => s.key).join(", "));

globalThis.fetch = realFetch;
console.log(failed ? `\n${failed} FAILED, ${passed} passed` : `\nALL ${passed} CHECKS PASSED`);
process.exit(failed ? 1 : 0);
