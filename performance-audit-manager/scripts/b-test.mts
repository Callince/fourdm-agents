// Slice B test: S4 features → S5 indices → S6 forensics on the demo brand, through runAgent, models off.
// Scratch database only; no outward call (PAM_LLM=off, PAM_PROVIDERS=off).
//   PAM_DATA_DIR=$(mktemp -d) PAM_LLM=off PAM_PROVIDERS=off PAM_AUTO_PULL=off PAM_SCHEDULER=off node --conditions=react-server --import tsx scripts/b-test.mts
import assert from "node:assert/strict";
import fs from "node:fs";
import { fixture } from "./_fixture.mts";
import { sys, tx } from "@/server/db";
import { runAgent } from "@/server/agents/pipeline";
import { getCampaign } from "@/server/campaigns";
import { fillCells, getCells } from "@/server/cells";
import { INDEX_CATALOGUE } from "@/lib/audit";
import { categoryBenchmark, refreshCategoryBenchmarks } from "@/server/benchmarks";
import { auditScore, indexTable } from "@/server/indices";
import { campaignDetail, forensicsFor } from "@/server/forensics";
import { checkWritten } from "@/server/agents/forensics";
import { fragmentUnit, fxRate, periods } from "@/server/features/fx";

let passed = 0;
const ok = (name: string) => { passed++; console.log(`  ✓ ${name}`); };
const DUMP = process.env.B_DUMP;
type Run = { status: string; output: Record<string, any>; markdown: string; mode: string; gate: Record<string, any>; error: string | null; ms: number; log: { msg: string }[] };
const runOf = async (tenantId: string, cid: string, agent: string) => (await tx([tenantId], (q) => q.one<Run>(`select status, output, markdown, mode, gate, error, ms, log from agent_runs where campaign_id = $1 and agent = $2`, [cid, agent])))!;
const has = (o: Record<string, unknown>, keys: string[], what: string) => { for (const k of keys) assert.ok(k in o, `${what} output has "${k}"`); };
const COMMON = ["actions", "evidence", "coverage"];

// ── pure helpers ──
assert.equal(fxRate("INR", "INR"), 1); assert.ok(Math.abs(fxRate("USD", "INR")! - 1 / 0.0119) < 1e-9); assert.equal(fxRate("XYZ", "INR"), null);
assert.equal(fragmentUnit("INR").amount, 100000); assert.ok(fragmentUnit("USD").amount > 500 && fragmentUnit("USD").amount < 3000);
assert.deepEqual(periods({ start_date: "2026-05-01", end_date: "2026-10-31" }), { window: { from: "2026-05-01", to: "2026-10-31", days: 184 }, history: { from: "2025-11-01", to: "2026-04-30", days: 181 } });
{
  const cells = new Map([["S6.cpa.x", { display: "₹852" }]]);
  assert.equal(checkWritten("Cost per result reached {{S6.cpa.x}} because the budget was split across too many ad sets.", cells, []).ok, true);
  assert.equal(checkWritten("Cost per result reached ₹852 because the budget was split across too many ad sets.", cells, []).ok, false);          // a figure written by hand
  assert.equal(checkWritten("Cost per result reached {{S6.cpa.y}} because the budget was split across too many ad sets.", cells, []).ok, false);   // an unknown cell
  assert.equal(checkWritten("VM_S2_30d kept its cost per result at {{S6.cpa.x}} across the whole of the window.", cells, ["VM_S2_30d"]).ok, true);  // digits inside the campaign's own name are not figures
  assert.equal(checkWritten("Too short.", cells, []).ok, false);
  assert.equal(checkWritten("GA4 cannot see its traffic, so cost per result of {{S6.cpa.x}} is unproven.", cells, []).ok, true);
}
ok("currency table, periods and the model-reply check");

const { tenantId, campaignId } = await fixture();
console.log("Seeding the demo brand (slice A's seedDemo)…");
const t0 = Date.now();
await (await import("@/server/connect/demo")).seedDemo(tenantId, campaignId);
const adRows = (await sys<{ n: number }>(`select count(*)::int n from ad_rows where tenant_id = $1`, [tenantId]))[0].n;
console.log(`  seeded in ${((Date.now() - t0) / 1000).toFixed(1)}s — ${adRows} ad rows`);
assert.ok(adRows > 0, "seedDemo filled ad_rows");
const campaign = await getCampaign(tenantId, campaignId);
const win = { from: campaign.start_date!, to: campaign.end_date! };
const stage = async (agent: "features" | "indices" | "forensics", expect: true | "gate" = true) => {
  const r = await runAgent(tenantId, campaignId, agent);
  const run = await runOf(tenantId, campaignId, agent);
  console.log(`\n${agent}: ${run.status} in ${(run.ms / 1000).toFixed(1)}s${run.error ? ` — ${run.error.slice(0, 200)}` : ""}`);
  if (DUMP) fs.writeFileSync(`${DUMP}/${agent}.json`, JSON.stringify(run, null, 1));
  assert.equal(r, expect, `${agent} → ${expect}: ${run.error ?? run.gate?.reason ?? ""}\n${run.log.slice(-6).map((l) => l.msg).join("\n")}`);
  return run;
};
const times: Record<string, number> = {};

// ── S4: the hard gate, and currency alignment, on a deliberately dirty account ──
await tx([tenantId], (q) => q.q(
  `insert into ad_rows (tenant_id, source, platform, account_id, campaign, adset, ad, date, spend, impressions, clicks, link_clicks, leads, currency)
   select $1, 'btest', 'meta', 'act_btest', x.campaign, 'Set 1', 'Ad 1', d::date, x.spend, 50000, 500, 450, 5, x.currency
     from generate_series($2::date, $2::date + 29, interval '1 day') d,
          (values ('Diwali burst 7', 90000::float8, 'INR'), ('VM_BOFU_Leads_Dollar-Test_Broad_BLR', 10::float8, 'USD'), ('VM_BOFU_Leads_Unknown-Money_Broad_BLR', 500::float8, 'XYZ')) as x(campaign, spend, currency)`, [tenantId, win.from]));
{
  const f = await stage("features", "gate");
  assert.equal(f.status, "gate_failed"); assert.equal(f.gate.hard, true); assert.equal(f.gate.passed, false);
  assert.match(f.gate.reason, /Diwali burst 7/); assert.match(f.gate.reason, /90% is needed/);
  assert.ok(f.output.parse.classified_spend_share < 0.9);
  assert.ok(f.output.parse.unsure.some((u: any) => u.campaign === "Diwali burst 7"));
  ok("S4 hard gate stops the run when under 90% of spend has a funnel stage, and names the campaign");
  const usd = f.output.currency.converted.find((c: any) => c.from === "USD");
  assert.ok(usd && Math.abs(usd.rate - 1 / 0.0119) < 1e-6 && /reference rate/.test(usd.basis), "USD converted at the stated reference rate");
  assert.deepEqual(f.output.currency.unconverted.map((c: any) => c.currency), ["XYZ"]);
  assert.ok(f.output.coverage.gaps.some((g: string) => /XYZ/.test(g) && /left out/.test(g)));
  const facts = await tx([tenantId], (q) => q.q<{ campaign: string; spend: number }>(`select campaign, sum(spend)::float8 spend from fact_daily where campaign_id = $1 and campaign like '%-Test_%' or campaign like '%Unknown-Money%' group by 1`, [campaignId]));
  assert.ok(Math.abs(facts.find((x) => /Dollar/.test(x.campaign))!.spend - 30 * 10 / 0.0119) < 1, "USD spend is in fact_daily in INR");
  assert.equal(facts.find((x) => /Unknown/.test(x.campaign)), undefined, "a currency with no rate is never mixed in");
  ok("a second account currency is converted at a stated rate; one with no rate is left out and flagged");
}
await tx([tenantId], (q) => q.q(`delete from ad_rows where tenant_id = $1 and source = 'btest'`, [tenantId]));
await tx([tenantId], (q) => q.q(`insert into recipes (tenant_id, name, sql, status, index_def) values ($1, 'Campaigns in the audit', 'select count(*)::float8 n from dim_entity where campaign_id = :campaign_id and level = ''campaign''', 'reviewed', '{"label":"Campaigns in the audit","unit":"count"}')`, [tenantId]));

// ── S4 on the demo as seeded ──
const f = await stage("features");
times.features = f.ms;
{
  const o = f.output;
  has(o, ["entities", "platforms", "parse", "currency", "timezone", "attribution", "ga4_match", "window", "history", "totals", ...COMMON], "features");
  has(o.parse, ["by_method", "classified_spend_share", "unsure"], "features.parse"); has(o.ga4_match, ["matched_spend_share", "by_match"], "features.ga4_match");
  has(o.totals, ["spend", "impressions", "clicks", "results", "result_name"], "features.totals"); has(o.attribution, ["note", "windows"], "features.attribution");
  assert.equal(f.gate.passed, true); assert.equal(f.gate.hard, false); assert.ok(f.gate.checks.length >= 3);
  assert.equal(o.entities.campaigns, 12); assert.ok(o.entities.adsets > 12 && o.entities.ads > o.entities.adsets);
  assert.equal(o.parse.classified_spend_share, 1); assert.equal(o.parse.unsure.length, 0);
  assert.ok(o.parse.by_method.convention >= 6, "the six-part names are read by the brief's convention");
  assert.equal(o.parse.by_method.convention + o.parse.by_method.rules + o.parse.by_method.settings + o.parse.by_method.model, 12);
  assert.equal(o.currency.audit, "INR"); assert.equal(o.currency.converted.length, 0);
  assert.equal(o.totals.result_name, "leads"); assert.ok(o.totals.spend > 1e6);
  ok("S4 output keys, gate and name parsing (convention → rules → settings)");
  const dim = await tx([tenantId], (q) => q.q<{ campaign: string; funnel_stage: string; audience_type: string; geo: string; parse_method: string; parse_confidence: number }>(
    `select campaign, funnel_stage, audience_type, geo, parse_method, parse_confidence::float8 parse_confidence from dim_entity where campaign_id = $1 and level = 'campaign'`, [campaignId]));
  const by = Object.fromEntries(dim.map((d) => [d.campaign, d]));
  assert.deepEqual([by["VM_BOFU_Leads_TestRide_LAL-1pc_BLR"].funnel_stage, by["VM_BOFU_Leads_TestRide_LAL-1pc_BLR"].audience_type, by["VM_BOFU_Leads_TestRide_LAL-1pc_BLR"].geo, by["VM_BOFU_Leads_TestRide_LAL-1pc_BLR"].parse_method], ["conversion", "lookalike", "BLR", "convention"]);
  assert.equal(by["VM_TOFU_Awareness_S2-Launch-Video_Broad_IN-5Cities"].funnel_stage, "awareness"); assert.equal(by["VM_MOFU_Engagement_Reels_Students_KOC"].funnel_stage, "consideration");
  assert.equal(by["VM_Display_RTG_30d_IN"].funnel_stage, "retargeting"); assert.equal(by["VM_YouTube_Awareness_Instream_IN-5Cities"].funnel_stage, "awareness");
  assert.ok(dim.every((d) => d.parse_method && d.parse_confidence > 0));
  const fd = (await tx([tenantId], (q) => q.q<{ in_window: boolean; n: number; a: string; b: string }>(`select in_window, count(*)::int n, to_char(min(date),'YYYY-MM-DD') a, to_char(max(date),'YYYY-MM-DD') b from fact_daily where campaign_id = $1 group by 1`, [campaignId])));
  const w = fd.find((x) => x.in_window)!, h = fd.find((x) => !x.in_window)!;
  assert.ok(w.n > 0 && h.n > 0); assert.ok(w.a >= win.from && w.b <= win.to); assert.ok(h.b < win.from && h.a >= o.history.from);
  ok("dim_entity and fact_daily are written for the window and the six months before it");
  const g = await tx([tenantId], (q) => q.q<{ match: string; n: number; blank: number }>(`select match, count(*)::int n, count(*) filter (where campaign = '')::int blank from fact_ga4_daily where campaign_id = $1 group by 1`, [campaignId]));
  const m = Object.fromEntries(g.map((x) => [x.match, x]));
  assert.ok(m.exact?.n > 0, "exact GA4 matches"); assert.ok(m.normalised?.n > 0, "the campaign with a mismatched utm is tied by its normalised name");
  assert.ok(m.unmatched?.n > 0 && m.unmatched.blank === m.unmatched.n, "unmatched GA4 traffic is kept under campaign ''");
  assert.ok(o.ga4_match.matched_spend_share > 0.9 && o.ga4_match.matched_spend_share < 1, "one campaign is untagged, so the matched spend share is under 100%");
  ok("GA4 is tied to platform campaigns once (exact, normalised, unmatched) and the matched spend share is reported");
}

// ── S1 (slice D's stage) supplies the machine checks S5 reads; S5 must work with or without it ──
let s1Checks = 0;
try {
  if ((await runAgent(tenantId, campaignId, "algorithms")) === true) s1Checks = ((await runOf(tenantId, campaignId, "algorithms")).output.checks_for_s5 ?? []).length;
} catch (e) { console.log(`  (S1 could not run here: ${(e as Error).message.slice(0, 120)})`); }
console.log(`\nalgorithms (slice D): ${s1Checks} machine check(s) for S5`);

// ── S5 ──
const s5 = await stage("indices");
times.indices = s5.ms;
{
  const o = s5.output;
  has(o, ["score", "account", "by_platform", "campaigns", "na", "benchmarks", "recipes", ...COMMON], "indices");
  has(o.score, ["value", "objective_type", "pillars", "cell_id"], "indices.score");
  const acct = Object.fromEntries(o.account.map((r: any) => [r.index_key, r]));
  for (const c of INDEX_CATALOGUE) {
    const r = acct[c.key];
    assert.ok(r, `${c.key} has an account-level row`);
    has(r, ["index_key", "label", "value", "unit", "display", "benchmark_own", "benchmark_category", "score", "status", "ci_low", "ci_high", "significant", "basis", "reason_na", "cell_id", "tells"], `account.${c.key}`);
    assert.ok(r.value != null || r.reason_na || r.display === "not reached", `${c.key} is computed or says why not`);
    if (r.value != null) assert.ok(r.score == null || (r.score >= 0 && r.score <= 100)); else if (r.reason_na) assert.equal(r.status, "na");
  }
  assert.equal(s5.gate.passed, true); assert.equal(s5.gate.hard, false);
  ok(`all ${INDEX_CATALOGUE.length} catalogue indices are computed or carry a reason`);
  assert.ok(o.score.value > 0 && o.score.value <= 100); assert.equal(o.score.objective_type, "leads");
  assert.ok(Math.abs(o.score.pillars.reduce((s: number, p: any) => s + p.weight, 0) - 1) < 1e-9, "pillar weights re-normalise to 1");
  const hand = o.score.pillars.reduce((s: number, p: any) => s + p.score * p.weight, 0);
  assert.ok(Math.abs(hand - o.score.value) < 1e-6, "the headline score is the weighted sum of its pillars");
  for (const k of ["ad_sov", "search_sov", "social_sov"]) if (acct[k].value == null) assert.match(acct[k].reason_na, /market store|competitor|footprint|not connected/);
  if (["ad_sov", "search_sov", "social_sov"].every((k) => acct[k].value == null)) assert.ok(o.score.dropped.includes("competitive"), "a pillar with no data is dropped, and named");
  ok(`Performance Audit Score ${o.score.value.toFixed(1)} from ${o.score.pillars.length} pillars (dropped: ${o.score.dropped.join(", ") || "none"})`);
  for (const k of ["csi", "ids", "learning", "search_waste", "is_loss", "qs_mix", "hhi", "lqi", "fatigue"]) {
    assert.ok(acct[k].value != null, `${k} computed`); assert.ok(acct[k].benchmark_own != null, `${k} has the brand's own six months`); assert.ok(acct[k].benchmark_category != null, `${k} has a category benchmark`);
  }
  assert.ok(acct.csi.ci_low < acct.csi.value && acct.csi.value < acct.csi.ci_high, "CSI carries a bootstrap interval");
  assert.ok(acct.lqi.ci_low != null && acct.cpa_decomp.ci_low != null && acct.cpa_decomp.significant != null, "rates and deltas carry an interval");
  assert.ok(acct.brand_lift.value != null ? acct.brand_lift.ci_low != null : /below minimum data|no awareness/.test(acct.brand_lift.reason_na));
  assert.equal(o.benchmarks.category.is_demo, true); assert.match(o.benchmarks.category.note, /demo/);
  ok("both benchmarks on every first-party index; intervals on rates and deltas");
  const levels = await tx([tenantId], (q) => q.q<{ level: string; n: number }>(`select level, count(*)::int n from index_values where campaign_id = $1 group by 1`, [campaignId]));
  assert.deepEqual(levels.map((l) => l.level).sort(), ["account", "adset", "campaign", "creative", "platform"]);
  const silent = (await tx([tenantId], (q) => q.one<{ n: number }>(`select count(*)::int n from index_values where campaign_id = $1 and value is null and reason_na is null and not coalesce((detail->>'computed')::boolean, false)`, [campaignId])))!.n;
  assert.equal(silent, 0, "no index row is silently empty");
  ok(`index_values at five levels (${levels.map((l) => `${l.level} ${l.n}`).join(", ")}); none silently empty`);
  const camp = (name: string) => o.campaigns.find((c: any) => c.campaign === name);
  const nb = camp("VM_Search_NonBrand_EV-Scooter_IN-5Cities"), reels = camp("VM_MOFU_Engagement_Reels_Students_KOC"), lal = camp("VM_BOFU_Leads_TestRide_LAL-1pc_BLR"), exch = camp("VM_BOFU_Leads_Exchange-Offer_Broad_HYD-PUN"), disp = camp("VM_Display_RTG_30d_IN"), conq = camp("VM_Search_Competitor_Conquest_IN"), brand = camp("VM_Search_Brand_Exact_IN");
  assert.ok(nb.indices.search_waste.value >= 15 && nb.indices.search_waste.status === "poor", `non-brand search waste is high (${nb.indices.search_waste.display})`);
  assert.ok(brand.indices.search_waste.value < 5 && brand.indices.qs_mix.value > 8 && brand.indices.is_loss.value < 20, "brand search: clean terms, high Quality Score, high impression share");
  assert.ok(reels.indices.csi.value < 50 && reels.indices.lqi.value < 20, "students Reels: clicks do not arrive, leads do not qualify");
  assert.ok(lal.indices.lqi.value > reels.indices.lqi.value * 3 && lal.score > reels.score + 20, "lookalike test-ride: high qualified rate, top score");
  assert.ok(exch.indices.learning.value < 30 && exch.indices.fragmentation.status === "poor", "Exchange-Offer: fragmented, most spend never exits learning");
  assert.ok(disp.indices.fatigue.value >= 25, `Display retargeting: creative fatigue (${disp.indices.fatigue.display})`);
  assert.ok(conq.indices.qs_mix.value < 5, "competitor conquest: low Quality Score");
  ok("the demo's designed characters show in the indices");
  const cells = await getCells(tenantId, campaignId, "S5");
  const cm = new Map(cells.map((c) => [c.cell_id, c]));
  assert.ok(cm.get("S5.score.account")?.display && cm.get("S5.mei.account") && cm.get(`S5.search_waste.${nb.entity_key}`)?.display === nb.indices.search_waste.display);
  assert.ok(fillCells(s5.markdown, new Map(cells.map((c) => [c.cell_id, { display: c.display }]))).missing.length === 0, "every token in the S5 document is a registered cell");
  ok(`S5 figures are in the numbers register (${cells.length} cells)`);
  assert.deepEqual(o.recipes.map((r: any) => r.value), [12], "a reviewed recipe runs as an extra index");
  ok("reviewed recipes run as extra indices");
  const demoB = await categoryBenchmark(campaign.category, "IN", "meta", "conversion", "cpa", { demo: true, currency: "INR" });
  assert.ok(demoB && demoB.median > 0 && demoB.brands >= 3);
  assert.equal(await categoryBenchmark(campaign.category, "IN", "meta", "conversion", "cpa"), null, "demo benchmarks are never read for a real brand");
  assert.deepEqual(await refreshCategoryBenchmarks(), { categories: 0, rows: 0 });       // one demo brand → no category of three real brands
  assert.equal((await sys<{ n: number }>(`select count(*)::int n from category_benchmarks where not is_demo`))[0].n, 0);
  ok("category benchmarks: demo rows flagged and demo-only; no real category without three real brands");
  // the stored values against the same figures computed straight from the tables in SQL
  const sql = async (q: string, params: unknown[] = [campaignId]) => (await tx([tenantId], (x) => x.one<{ v: number }>(q, params)))!.v;
  const clk = await sql(`with p as (select platform, sum(link_clicks) lc, sum(clicks) c from fact_daily where campaign_id = $1 and in_window group by 1) select sum(case when lc > 0 then lc else c end)::float8 v from p`);
  const ses = await sql(`select sum(sessions)::float8 v from fact_ga4_daily where campaign_id = $1 and in_window and platform in (select distinct platform from fact_daily where campaign_id = $1)`);
  assert.ok(Math.abs(acct.csi.value - (ses / clk) * 100) < 1e-6, "Click-to-Session Integrity = GA4 paid sessions / platform link clicks");
  const hhi = await sql(`with c as (select sum(spend) s from fact_daily where campaign_id = $1 and in_window group by platform, campaign) select sum((s / (select sum(s) from c)) ^ 2)::float8 v from c`);
  assert.ok(Math.abs(acct.hhi.value - hhi) < 1e-9, "HHI = sum of squared campaign spend shares");
  const lq = await sql(`select (count(*) filter (where qualified))::float8 / count(qualified) * 100 v from crm_leads where tenant_id = $1 and lead_date between $2::date and $3::date`, [tenantId, win.from, win.to]);
  assert.ok(Math.abs(acct.lqi.value - lq) < 1e-6, "Lead Quality Index = qualified / leads with a known outcome");
  const factSpend = await sql(`select sum(spend)::float8 v from fact_daily where campaign_id = $1 and in_window`);
  const rawSpend = await sql(`select sum(spend)::float8 v from ad_rows where tenant_id = $1 and date between $2::date and $3::date`, [tenantId, win.from, win.to]);
  assert.ok(Math.abs(factSpend - rawSpend) < 0.01 && Math.abs(o.totals.spend - rawSpend) < 0.01, "the canonical layer carries every rupee of the window's ad rows, once");
  const pace = acct.pacing.value, plan = campaign.budget.total!;
  assert.ok(Math.abs(pace - (rawSpend / plan) * 100) < 1e-6, "Budget Pacing = actual / planned spend"); assert.equal(acct.pacing.basis, "assumed");   // the brief gives one total, spread evenly
  ok("stored index values match the same figures computed straight from the tables");
  const algo = (await indexTable(tenantId, campaignId, "account")).find((r) => r.index_key === "algo_align")!;
  const rules = (algo.detail!.rules as { rule_key: string; pass_share: number | null; not_evaluated_because: string | null }[]);
  assert.ok(algo.value != null && rules.filter((r) => r.pass_share != null).length >= 3, "several platform rules are evaluated on the account's data");
  assert.ok(rules.every((r) => r.pass_share != null || r.not_evaluated_because), "a rule that cannot be evaluated says why");
  if (s1Checks) { assert.match(String(algo.detail!.rule_source), /S1 rule base/); assert.equal(rules.length, s1Checks); assert.equal(algo.basis, "observed"); }
  else { assert.match(String(algo.detail!.rule_source), /documented defaults/); assert.equal(algo.basis, "assumed"); }
  if (DUMP) fs.writeFileSync(`${DUMP}/algo.json`, JSON.stringify(algo.detail, null, 1));
  ok(`Algorithm Alignment from ${s1Checks ? `the S1 rule base (${rules.filter((r) => r.pass_share != null).length} of ${rules.length} checks evaluated)` : "the documented defaults (S1 gave no checks)"}`);
  const table = await indexTable(tenantId, campaignId, "account");
  assert.ok(table.length >= INDEX_CATALOGUE.length && table.every((r) => r.label));
  const sc = await auditScore(tenantId, campaignId);
  assert.ok(sc && Math.abs(sc.value! - o.score.value) < 1e-9 && sc.pillars.every((p) => p.label));
  ok("indexTable and auditScore");
}

// ── S6 ──
const s6 = await stage("forensics");
times.forensics = s6.ms;
{
  const o = s6.output;
  has(o, ["campaigns", "ranked", "strengths", "weaknesses", "anomalies", "side_by_side", ...COMMON], "forensics");
  has(o.side_by_side, ["platform_conversions", "ga4_key_events", "crm_leads", "note"], "forensics.side_by_side");
  assert.equal(o.campaigns.length, 12); assert.deepEqual(o.ranked, o.campaigns.map((k: any) => k.entity_key));
  for (const k of o.campaigns) {
    has(k, ["entity_key", "platform", "campaign", "funnel_stage", "verdict", "confidence", "score", "rank", "spend", "results", "cpa", "cpa_prev", "cpa_change_pct", "decomposition", "drivers", "lever", "could_save", "could_save_cell", "why", "better", "written", "cells"], `forensics.${k.campaign}`);
    assert.ok(["scale", "fix", "stop", "insufficient"].includes(k.verdict)); assert.ok(["high", "medium", "low"].includes(k.confidence)); assert.equal(k.written, false);
    if (k.decomposition) has(k.decomposition, ["cpm_pts", "ctr_pts", "cvr_pts", "total_pct", "ci_low", "ci_high", "significant", "period"], `decomposition.${k.campaign}`);
    assert.ok(k.why.length > 40, "every campaign has a templated finding");
  }
  assert.equal(s6.mode, "rules"); assert.equal(s6.gate.hard, false);
  ok("S6 output keys; a verdict, a confidence label and a templated finding for every campaign");
  const camp = (name: string) => o.campaigns.find((c: any) => c.campaign === name);
  const lal = camp("VM_BOFU_Leads_TestRide_LAL-1pc_BLR"), reels = camp("VM_MOFU_Engagement_Reels_Students_KOC"), nb = camp("VM_Search_NonBrand_EV-Scooter_IN-5Cities"), exch = camp("VM_BOFU_Leads_Exchange-Offer_Broad_HYD-PUN"), disp = camp("VM_Display_RTG_30d_IN"), conq = camp("VM_Search_Competitor_Conquest_IN");
  assert.equal(lal.verdict, "scale"); assert.equal(reels.verdict, "stop"); assert.equal(nb.verdict, "fix"); assert.equal(exch.verdict, "fix"); assert.ok(["fix", "stop"].includes(conq.verdict)); assert.equal(disp.verdict, "fix");
  assert.ok(nb.flags.includes("search_waste") && nb.could_save > 0); assert.ok(reels.flags.includes("traffic_integrity")); assert.ok(disp.flags.includes("fatigue")); assert.ok(exch.flags.includes("fragmentation"));
  const d = exch.decomposition;
  assert.equal(d.significant, true); assert.ok(d.total_pct > 20 && d.ci_low > 0, "Exchange-Offer's cost per result rose, significantly");
  assert.ok(d.cpm_pts / d.total_pct > 0.6, `most of the rise is a CPM effect (${d.cpm_pts.toFixed(1)} of ${d.total_pct.toFixed(1)} points)`);
  assert.ok(Math.abs(d.cpm_pts + d.ctr_pts + d.cvr_pts - d.total_pct) < 1e-6, "the three effects sum to the change");
  assert.equal(exch.lever, "cpm"); assert.ok(exch.could_save > 0 && exch.could_save < exch.spend);
  for (const k of o.campaigns) if (k.decomposition && k.decomposition.significant === false) { assert.ok(k.decomposition.ci_low <= 0 && k.decomposition.ci_high >= 0); assert.match(k.why, /not significant/); if (!k.flags.includes("search_waste")) assert.equal(k.could_save, null, "no saving is claimed from a change that is not significant"); }
  ok(`designed verdicts: lookalike scale, students Reels stop, non-brand search fix (waste), Exchange-Offer fix (CPM ${d.cpm_pts.toFixed(0)} of ${d.total_pct.toFixed(0)} points)`);
  const cells = await getCells(tenantId, campaignId);
  const cm = new Map(cells.map((c) => [c.cell_id, { display: c.display }]));
  assert.ok(cells.find((c) => c.cell_id === exch.could_save_cell && c.stage === "S6" && c.basis === "modelled" && Math.abs(c.value! - exch.could_save) < 1e-6), "the saving is a registered cell");
  for (const k of o.campaigns) for (const text of [k.why, k.better]) {
    assert.deepEqual(fillCells(text, cm).missing, [], `every token in "${k.campaign}" is registered`);
    assert.ok(!/\d/.test(text.replace(/\{\{[^{}]+\}\}/g, "").replace(/\bGA4\b/g, "")), `the templated finding of "${k.campaign}" writes no figure by hand: ${text}`);
  }
  assert.deepEqual(fillCells(s6.markdown, cm).missing, []); assert.deepEqual(fillCells(o.side_by_side.note, cm).missing, []);
  for (const x of [...o.strengths, ...o.weaknesses]) assert.deepEqual(fillCells(x.text, cm).missing, []);
  ok("every figure in the findings is a {{cell}} token of a registered cell; no figure is written by hand");
  assert.ok(o.actions.length >= 4);
  for (const a of o.actions) { has(a, ["id", "title", "detail", "how_to", "kind", "when", "effort", "impact", "priority", "evidence_ids"], `action ${a.id}`); assert.equal(a.when, "now"); assert.deepEqual(fillCells(a.detail, cm).missing, []); }
  assert.ok(o.actions.some((a: any) => a.kind === "search_terms" && a.entity_key === nb.entity_key && a.impact?.cell_id === nb.could_save_cell));
  assert.ok(o.actions.some((a: any) => /^Pause/.test(a.title) && a.entity_key === reels.entity_key && a.priority === 1));
  assert.ok(o.side_by_side.crm_leads.total > 0 && o.side_by_side.ga4_key_events.total > 0 && o.side_by_side.platform_conversions.total > 0);
  assert.ok(Array.isArray(o.anomalies) && o.anomalies.every((a: any) => a.date && a.metric && Math.abs(a.z) >= 4));
  const models = await tx([tenantId], (q) => q.q<{ kind: string; status: string; method: string }>(`select kind, status, method from ml_models where campaign_id = $1`, [campaignId]));
  assert.deepEqual(models.map((m) => m.kind).sort(), ["anomaly", "causal_impact", "fatigue"]); assert.ok(models.every((m) => m.method && ["ready", "below_minimum"].includes(m.status)));
  ok(`course corrections (${o.actions.length}), the three counts side by side, anomalies (${o.anomalies.length}) and the model records`);
}

// ── the page's read model ──
{
  const page = await forensicsFor(tenantId, campaign);
  assert.equal(page.campaigns.length, 12); assert.equal(page.indices.length, INDEX_CATALOGUE.length); assert.equal(page.counts.scale + page.counts.fix + page.counts.stop + page.counts.insufficient, 12);
  assert.ok(page.score && page.score.pillars.length >= 6 && page.platforms.includes("meta") && page.stages_present.includes("conversion"));
  assert.ok(page.campaigns.every((k) => !k.why.includes("{{") && !k.why.includes("[figure not available]") && k.show.spend.startsWith("₹")));
  assert.ok(page.indices.every((r) => r.own && r.category && r.label)); assert.ok(page.strengths.every((x) => !x.text.includes("{{")));
  const key = page.campaigns.find((k) => /Exchange-Offer/.test(k.campaign))!.entity_key;
  const det = (await campaignDetail(tenantId, campaign, key))!;
  assert.ok(det.waterfall && det.waterfall.steps.length === 3);
  assert.ok(Math.abs(det.waterfall.steps.reduce((s, x) => s + x.delta, 0) - (det.waterfall.now - det.waterfall.prev)) < 1e-6, "the waterfall's three steps sum to the change in cost per result");
  assert.ok(det.indices.length >= 8 && det.adsets.length >= 10 && det.creatives.length >= 1 && !det.why.includes("{{"));
  const disp = (await campaignDetail(tenantId, campaign, page.campaigns.find((k) => /Display_RTG/.test(k.campaign))!.entity_key))!;
  assert.ok(disp.creatives.some((c) => c.curve.length >= 4 && c.fatigued), "the fatigue curve of the worn-out display creative is there to draw");
  assert.equal(await campaignDetail(tenantId, campaign, "meta|no-such-campaign"), null);
  ok("/api/forensics read model: ranked campaigns, index table, the drawer's waterfall and fatigue curve");
}

// ── share of voice from the shared market stores (synthetic demo rows), and no CRM → "data needed", never zero ──
await tx([tenantId], (q) => q.q(`delete from crm_leads where tenant_id = $1`, [tenantId]));
const hadMarket = (await sys<{ n: number }>(`select count(*)::int n from market_ads where is_demo`))[0].n > 0;
if (!hadMarket) {
  await sys(
    `insert into market_ads (competitor_key, competitor, platform, ad_id, first_seen, last_seen, active, is_demo)
     select x.k, x.k, 'meta', x.k || '-' || g, $1::date, $1::date + (x.days - 1), true, true from (values ('voltramotors.example', 10, 30), ('atherenergy.com', 30, 30), ('olaelectric.com', 20, 15)) as x(k, n, days), generate_series(1, x.n) g`, [win.from]);
  await sys(`insert into market_posts (competitor_key, platform, post_id, date, likes, comments, shares, is_demo) values ('atherenergy.com', 'instagram', 'p1', $1::date + 5, 5000, 300, 200, true), ('olaelectric.com', 'instagram', 'p2', $1::date + 9, 2500, 200, 100, true)`, [win.from]);
  await sys(`insert into market_serp (keyword, geo, date, domain, position, volume, is_demo) values ('electric scooter', 'IN', $1::date, 'voltramotors.example', 3, 1000, true), ('electric scooter', 'IN', $1::date, 'atherenergy.com', 1, 1000, true), ('electric scooter', 'IN', $1::date, 'bikedekho.com', 2, 1000, true)`, [win.to]);
}
{
  const again = await stage("indices");
  if (!hadMarket) {
    const a = Object.fromEntries(again.output.account.map((r: any) => [r.index_key, r]));
    assert.ok(Math.abs(a.ad_sov.value - 20) < 1e-6, `Ad Share of Voice: 300 of 1,500 run-days (${a.ad_sov.display})`);
    assert.ok(Math.abs(a.search_sov.value - (0.11 / (0.11 + 0.285)) * 100) < 1e-6, "Search Share of Voice counts the brand and the named competitors only, weighted by an assumed click share by rank"); assert.equal(a.search_sov.basis, "modelled");
    assert.ok(a.social_sov.value > 0 && a.social_sov.value < 100); assert.ok(again.output.score.pillars.some((p: any) => p.pillar === "competitive"));
    await sys(`delete from market_ads where is_demo`); await sys(`delete from market_posts where is_demo`); await sys(`delete from market_serp where is_demo`);
    ok("the three share-of-voice indices are computed from the market stores when they hold data");
  }
  const lqi = again.output.account.find((r: any) => r.index_key === "lqi");
  assert.equal(lqi.value, null); assert.match(lqi.reason_na, /data needed/); assert.equal(lqi.status, "na"); assert.equal(lqi.score, null);
  assert.ok(again.output.score.dropped.includes("lead_quality") && !again.output.score.pillars.some((p: any) => p.pillar === "lead_quality"));
  assert.ok(Math.abs(again.output.score.pillars.reduce((s: number, p: any) => s + p.weight, 0) - 1) < 1e-9);
  assert.ok(again.output.na.some((x: any) => x.index_key === "lqi"));
  ok("with no CRM the Lead Quality Index is \"data needed\" and its pillar is dropped and the rest re-weighted");
}

const total = times.features + times.indices + times.forensics;
console.log(`\nStage times on the demo brand: features ${(times.features / 1000).toFixed(1)}s, indices ${(times.indices / 1000).toFixed(1)}s, forensics ${(times.forensics / 1000).toFixed(1)}s (total ${(total / 1000).toFixed(1)}s)`);
assert.ok(total < 90_000, "the three stages finish well inside the demo-run budget");
console.log(`\n${passed} checks passed`);
process.exit(0);
