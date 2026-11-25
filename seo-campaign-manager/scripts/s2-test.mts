// S2 (first-party analysis) end-to-end test: brand → past → objective → sales through the real pipeline (runAgent)
// on a scratch database, with models and providers switched off.
//   SCM_DATA_DIR=$(mktemp -d) SCM_LLM=off SCM_PROVIDERS=off SCM_AUTO_PULL=off SCM_SCHEDULER=off node --conditions=react-server --import tsx scripts/s2-test.mts
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fixture } from "./_fixture.mts";
import { sys, sysOne, tx } from "@/server/db";
import { createTenant } from "@/server/tenants";
import { getCampaign } from "@/server/campaigns";
import { geoOf } from "@/server/geo";
import { runPy } from "@/server/py";
import { exportCsv } from "@/server/agents/data";
import { runAgent } from "@/server/agents/pipeline";
import type { AgentCtx, AgentKey, AgentResult, Prior } from "@/server/agents/types";

if (process.env.SCM_LLM !== "off" || process.env.SCM_PROVIDERS !== "off") throw new Error("Run with SCM_LLM=off SCM_PROVIDERS=off — this test must never make a paid call.");

let failed = 0;
const ok = (cond: unknown, what: string) => {
  if (cond) console.log(`  ok   ${what}`);
  else {
    failed++;
    console.log(`  FAIL ${what}`);
  }
};
const words = (s: string) => s.split(/\s+/).filter((w) => /[\p{L}\p{N}]/u.test(w)).length;
const has = (o: Record<string, unknown>, keys: string[]) => keys.filter((k) => !(k in o));

const REQUIRED: Record<string, string[]> = {
  brand: ["summary", "category", "products", "audiences", "universe", "leaders", "what_works", "headroom", "site", "sources"],
  past: ["has_data", "sources", "window", "totals", "monthly", "yoy", "brand_split", "clusters", "keywords", "pages", "landing", "favourites", "flows", "sessions", "ctr_curve", "anonymised_share", "update_overlay", "final_table", "learnings", "continue", "drop"],
  objective: ["objective", "primary", "kpis", "feasibility", "secondary", "guardrails"],
  sales: ["has_conversions", "value_basis", "table", "quadrants", "assisted", "by_device", "by_location", "limits"],
};
const NESTED: Record<string, Record<string, string[]>> = {
  brand: { category: ["name", "dynamics", "seasonality", "search_behaviour"], universe: ["keywords", "monthly_volume", "available_clicks", "brand_clicks", "brand_share", "leader", "leader_share", "median_share", "basis"], headroom: ["to_median_clicks", "to_leader_clicks"], site: ["pages_crawled", "cms_detected", "method"] },
  past: { sources: ["gsc", "ga4", "paths"], window: ["from", "to"], keywords: ["top", "low_ctr", "striking", "gained", "lost"], pages: ["top", "decayed", "zero_click", "cannibal"], flows: ["source", "useful", "not_useful", "meaning"], sessions: ["by_device", "by_city", "by_hour", "new_vs_returning"], brand_split: ["brand_clicks", "non_brand_clicks"] },
  objective: { primary: ["kpi", "baseline", "target", "unit"], feasibility: ["verdict", "reasons", "would_need"] },
  sales: { quadrants: ["high_traffic_low_cvr", "low_traffic_high_cvr"] },
};
const ACTION_KEYS = ["id", "title", "detail", "how_to", "workstream", "owner", "effort_hours", "impact", "priority", "evidence_ids"];
const WORKSTREAMS = ["technical", "content", "architecture", "authority", "ai", "local", "conversion", "tracking"];
const OWNERS = ["developer", "writer", "seo", "pr", "designer"];

type Run = { status: string; output: Record<string, unknown> | null; markdown: string | null; mode: string | null; error: string | null; log: { msg: string }[] };
const readRun = (tenantId: string, campaignId: string, agent: string) =>
  tx([tenantId], (q) => q.one<Run>(`select status, output, markdown, mode, error, log from agent_runs where campaign_id = $1 and agent = $2`, [campaignId, agent]));

function checkCommon(agent: string, r: Run | null, opts: { minWords?: number } = {}) {
  ok(r?.status === "done", `${agent}: finished (${r?.status}${r?.error ? ` — ${r.error}` : ""})`);
  if (!r || r.status !== "done" || !r.output) {
    if (r?.log) console.log(r.log.slice(-6).map((l) => `       ${l.msg}`).join("\n"));
    return null;
  }
  const o = r.output;
  ok(r.mode === "rules", `${agent}: mode is "rules" with the model switched off`);
  const miss = has(o, [...REQUIRED[agent], "actions", "evidence", "coverage"]);
  ok(!miss.length, `${agent}: required output keys present${miss.length ? ` (missing: ${miss.join(", ")})` : ""}`);
  for (const [k, sub] of Object.entries(NESTED[agent] ?? {})) {
    const m = has((o[k] ?? {}) as Record<string, unknown>, sub);
    ok(!m.length, `${agent}.${k}: nested keys present${m.length ? ` (missing: ${m.join(", ")})` : ""}`);
  }
  const acts = (o.actions ?? []) as Record<string, unknown>[];
  const ids = new Set(acts.map((a) => a.id));
  const evIds = new Set(((o.evidence ?? []) as { id: string }[]).map((e) => e.id));
  const bad = acts.filter((a) => has(a, ACTION_KEYS).length || !WORKSTREAMS.includes(String(a.workstream)) || !OWNERS.includes(String(a.owner)) || ![1, 2, 3, 4].includes(Number(a.priority)) || String(a.how_to ?? "").length < 60
    || !Array.isArray(a.evidence_ids) || (a.evidence_ids as string[]).some((e) => !evIds.has(e))
    || (a.impact != null && !["observed", "estimated", "assumed"].includes(String((a.impact as Record<string, unknown>).basis))));
  ok(Array.isArray(o.actions) && ids.size === acts.length && !bad.length, `${agent}: ${acts.length} actions in the exact Action shape, unique ids, how_to steps, evidence ids resolve${bad.length ? ` (bad: ${bad.map((a) => a.id).join(", ")})` : ""}`);
  const cov = (o.coverage ?? {}) as Record<string, unknown>;
  ok(Array.isArray(cov.sources) && Array.isArray(cov.gaps), `${agent}: coverage {sources, gaps}`);
  const w = words(r.markdown ?? "");
  const min = opts.minWords ?? 600;
  ok(w >= min && w <= 1500, `${agent}: document is ${w} words (${min}–1500)`);
  ok(JSON.stringify(o).length < 200_000, `${agent}: output is ${(JSON.stringify(o).length / 1024).toFixed(0)} KB (< 200 KB)`);
  ok(!/\b(NaN|undefined|Infinity)\b/.test(r.markdown ?? "") && !/\[object Object\]/.test(r.markdown ?? ""), `${agent}: document has no NaN / undefined / [object Object]`);
  return o;
}

async function insert(tenantId: string, table: string, cols: [string, string][], rows: Record<string, unknown>[]) {
  for (let i = 0; i < rows.length; i += 2000)
    await tx([tenantId], (q) => q.q(
      `insert into ${table} (tenant_id, source, ${cols.map(([c]) => c).join(", ")}) select $1::uuid, 'demo', ${cols.map(([c]) => c).join(", ")} from jsonb_to_recordset($2::jsonb) as x(${cols.map(([c, t]) => `${c} ${t}`).join(", ")})`,
      [tenantId, JSON.stringify(rows.slice(i, i + 2000))]));
  await sys(`analyze ${table}`);
}

/** Demo first-party rows: the Connect slice's seeder when it is there, otherwise this slice's own demoworld-derived generator. */
async function seed(tenantId: string, campaignId: string): Promise<string> {
  const count = async () => (await tx([tenantId], (q) => q.one<{ n: number }>(`select count(*)::int n from gsc_rows`)))?.n ?? 0;
  try {
    await (await import("@/server/connect/demo")).seedDemo(tenantId, campaignId);
  } catch (e) {
    console.log(`  (Connect seeder failed: ${(e as Error).message.slice(0, 120)})`);
  }
  if ((await count()) > 0) return "the Connect slice's seedDemo";
  const file = path.join(os.tmpdir(), `s2-rows-${process.pid}.json`);
  execFileSync(path.join(process.cwd(), ".venv/bin/python"), ["-c", "import json,sys\nfrom tests.test_s2_gen import rows\njson.dump(rows(), open(sys.argv[1], 'w'))", file], { cwd: path.join(process.cwd(), "python") });
  const d = JSON.parse(fs.readFileSync(file, "utf8")) as Record<string, Record<string, unknown>[]>;
  fs.unlinkSync(file);
  const M: [string, string][] = ["sessions", "engaged_sessions", "users", "new_users", "views", "key_events", "leads", "purchases", "revenue", "engagement_seconds"].map((c) => [c, "float8"]);
  await insert(tenantId, "gsc_rows", [["site", "text"], ["date", "date"], ["query", "text"], ["page", "text"], ["clicks", "float8"], ["impressions", "float8"], ["position", "float8"], ["country", "text"], ["device", "text"], ["search_type", "text"]], d.gsc_rows);
  await insert(tenantId, "ga4_rows", [["date", "date"], ["hour", "int"], ["channel", "text"], ["source_medium", "text"], ["landing_page", "text"], ["device", "text"], ["city", "text"], ...M], d.ga4_rows);
  await insert(tenantId, "ga4_pages", [["date", "date"], ["channel", "text"], ["page_path", "text"], ["views", "float8"], ["users", "float8"], ["sessions", "float8"], ["entrances", "float8"], ["engagement_seconds", "float8"], ["key_events", "float8"]], d.ga4_pages);
  await insert(tenantId, "ga4_paths", [["from_date", "date"], ["to_date", "date"], ["channel", "text"], ["landing_page", "text"], ["step", "int"], ["from_page", "text"], ["to_page", "text"], ["sessions", "float8"], ["conversions", "float8"]], d.ga4_paths);
  await insert(tenantId, "ga4_events", [["date", "date"], ["channel", "text"], ["event_name", "text"], ["page_path", "text"], ["is_key_event", "boolean"], ["count", "float8"]], d.ga4_events);
  return `this slice's own generator (${d.gsc_rows.length} Search Console rows, ${d.ga4_rows.length} GA4 rows)`;
}

/** A context like the pipeline's, with a scripted model — to prove a badly shaped model reply cannot break an agent. */
async function ctxWith(tenantId: string, campaignId: string, reply: unknown): Promise<AgentCtx> {
  const campaign = await getCampaign(tenantId, campaignId);
  const rows = await tx([tenantId], (q) => q.q<{ agent: AgentKey; output: Record<string, unknown>; markdown: string; mode: string | null }>(`select agent, output, markdown, mode from agent_runs where campaign_id = $1 and status = 'done'`, [campaignId]));
  const prior: Prior = {};
  for (const r of rows) prior[r.agent] = { output: r.output ?? {}, markdown: r.markdown ?? "", mode: r.mode };
  return {
    tenantId, campaign, prior, documents: [], salesSheet: null, geo: geoOf(campaign), log: () => {},
    py: (command, input, timeoutMs) => runPy(command, input, { timeoutMs }),
    csv: (sql, params) => exportCsv(tenantId, sql, params),
    llm: async () => ({ text: JSON.stringify(reply), json: reply, provider: "anthropic", model: "scripted-test-reply", tokensIn: 0, tokensOut: 0, costUsd: null, ms: 0 }) as never,
  };
}

const AGENTS = ["brand", "past", "objective", "sales"] as const;
const only = process.argv.slice(2).filter((a) => (AGENTS as readonly string[]).includes(a)) as (typeof AGENTS)[number][];
const list = only.length ? only : [...AGENTS];

const t0 = Date.now();
const { agencyId, tenantId, campaignId } = await fixture();

console.log("\n(a) Demo brand — Voltra Motors");
console.log(`  seeded by ${await seed(tenantId, campaignId)}`);
const outs: Record<string, Record<string, unknown> | null> = {};
for (const a of list) {
  const t = Date.now();
  await runAgent(tenantId, campaignId, a);
  const r = await readRun(tenantId, campaignId, a);
  console.log(`  — ${a} (${((Date.now() - t) / 1000).toFixed(1)}s)`);
  outs[a] = checkCommon(a, r);
}
const { brand, past, objective, sales } = outs;
if (brand) {
  const u = brand.universe as Record<string, number | string | null>;
  const leaders = brand.leaders as { domain: string; kind: string; share: number }[];
  ok(Number(u.keywords) > 30 && Number(u.monthly_volume) > 0 && Number(u.available_clicks) > 0 && Number(u.available_clicks) < Number(u.monthly_volume), `brand: universe sized in code (${u.keywords} keywords, ${u.monthly_volume} searches/month, ${u.available_clicks} clicks available, basis ${u.basis})`);
  ok(u.basis === "estimated", "brand: universe labelled as an estimate (third-party volumes)");
  ok(leaders.length > 0 && leaders.every((l) => l.kind === "competitor"), `brand: leaders are only the competitors named in the brief (${leaders.slice(0, 4).map((l) => `${l.domain} ${l.kind} ${(l.share * 100).toFixed(1)}%`).join(", ")})`);
  ok(Number(u.leader_share) >= Number(u.median_share) && Number(u.median_share) >= 0, "brand: leader share ≥ median share");
  ok(Number((brand.site as Record<string, unknown>).pages_crawled) > 0, "brand: site crawl read pages");
  ok(((brand.category as Record<string, unknown[]>).seasonality ?? []).length === 12, "brand: 12-month seasonality index");
}
if (past) {
  const t = past.totals as Record<string, number>, monthly = past.monthly as Record<string, number>[], clusters = past.clusters as { cluster: string }[];
  ok(past.has_data === true && (past.sources as Record<string, unknown>).gsc === true && (past.sources as Record<string, unknown>).ga4 === true, "past: has data from Search Console and GA4");
  ok(Math.abs(monthly.reduce((s, m) => s + (m.clicks ?? 0), 0) - t.clicks) < 1, `past: monthly clicks add up to the total (${t.clicks})`);
  ok(Math.abs(monthly.reduce((s, m) => s + (m.sessions ?? 0), 0) - t.sessions) < monthly.length, `past: monthly sessions add up to the total (${t.sessions})`);
  ok(Math.abs(t.ctr - t.clicks / t.impressions) < 1e-3 && Math.abs(t.cvr - t.key_events / t.sessions) < 1e-3, "past: CTR and conversion rate reconcile with their parts");
  ok(["bigquery", "reconstructed"].includes(String((past.sources as Record<string, unknown>).paths)), `past: flow source stated (${(past.sources as Record<string, unknown>).paths})`);
  const demoClusters = ["electric scooter (category)", "price & on-road cost", "range & battery", "charging", "subsidy & policy", "comparisons", "test ride & buying", "ownership & service", "brand", "city pages (programmatic)"];
  const names = clusters.map((x) => x.cluster);
  ok(names.every((n) => demoClusters.includes(n)) && names.length >= 8, `past: clusters line up with the demo world (${names.length} clusters, strays: ${names.filter((n) => !demoClusters.includes(n)).join(", ") || "none"})`);
  const curve = past.ctr_curve as { position: number; ctr: number; ctr_fit: number | null; impressions: number }[];
  ok(curve.length >= 5 && curve.every((x, i) => i === 0 || x.ctr_fit == null || curve[i - 1].ctr_fit == null || x.ctr_fit <= curve[i - 1].ctr_fit! + 1e-9), `past: the brand's own CTR curve (${curve.length} positions, fitted curve never rises with position)`);
  ok((past.final_table as unknown[]).length > 20, `past: final table has ${(past.final_table as unknown[]).length} rows`);
  ok(((past.keywords as Record<string, unknown[]>).striking ?? []).length > 0, "past: striking-distance keywords found");
}
if (objective) {
  const f = objective.feasibility as { verdict: string; reasons: string[]; would_need: string[] };
  const kpis = objective.kpis as { kpi: string; baseline: number | null; target: number | null; monthly: { month: string; target: number }[]; basis: string }[];
  ok(["achievable", "stretching", "not realistic"].includes(f.verdict) && f.reasons.length > 0 && f.would_need.length > 0, `objective: feasibility verdict "${f.verdict}" with ${f.reasons.length} reasons and ${f.would_need.length} conditions`);
  const camp = await getCampaign(tenantId, campaignId);
  const { campaignMonths } = await import("@/lib/seo");
  const months = campaignMonths(camp);
  ok(kpis.length >= 2 && kpis.filter((k) => k.target != null).every((k) => k.monthly.length === months.length && k.monthly.every((m, i) => m.month === months[i])), `objective: ${kpis.length} KPIs with a milestone for each of the ${months.length} campaign months`);
  const p = kpis.find((k) => k.monthly.length && k.baseline != null);
  ok(!p || p.monthly.every((m, i) => i === 0 || m.target >= p.monthly[i - 1].target * 0.7), "objective: milestones ramp (no collapse between months)");
  ok(past ? kpis.some((k) => k.baseline != null) : true, "objective: baselines come from the past assessment");
}
if (sales) {
  const table = sales.table as Record<string, number | string | null>[];
  ok(sales.has_conversions === true && table.length > 5, `sales: ${table.length} rows in the SEO to Conversion table`);
  ok(table.every((r) => r.cvr == null || Math.abs(Number(r.cvr) - Number(r.key_events) / Number(r.sessions)) < 2e-3 + 1 / Number(r.sessions)), "sales: conversion rate reconciles with key events ÷ sessions on every row (to rounding)");
  ok(["observed", "assumed", "none"].includes(String(sales.value_basis)), `sales: value basis stated (${sales.value_basis})`);
  ok((sales.limits as string[]).some((l) => /landing page/i.test(l) && /date|visitor/i.test(l)), "sales: the Search Console ↔ GA4 attribution limit is stated");
  ok(!JSON.stringify(sales).match(/lead[_ ]?(scor|classif)|qualified_leads/i), "sales: no lead classifier or lead scoring anywhere");
}

// (b) a real brand with nothing connected: must say so and invent nothing
console.log("\n(b) Real brand, nothing connected");
const real = await createTenant(agencyId, { name: "Plainfield Tools", domain: "plainfield-tools.invalid", industry: "Hand tools", isDemo: false });
const demoC = await getCampaign(tenantId, campaignId);
const realC = (await tx([real.id], (q) => q.one<{ id: string }>(
  `insert into campaigns (tenant_id, name, brand, category, brand_url, start_date, end_date, geography, languages, competitors, objective, targets, business_value, platform, seed_keywords, brand_terms, scope, depth, status, is_demo)
   values ($1,'Test','Plainfield Tools','Hand tools','', $2, $3, 'India', 'English', '[]', 'Grow organic leads by 30%', '{"leads": 500}', '{"currency":"INR","lead_value":900}', '{}', '["torque wrench"]', '["Plainfield"]', '["onpage","technical"]', 'standard', 'connected', false) returning id`,
  [real.id, demoC.start_date, demoC.end_date])))!.id;
for (const a of list) {
  await runAgent(real.id, realC, a);
  const r = await readRun(real.id, realC, a);
  ok(r?.status === "done" && r.mode === "rules", `${a}: finishes with no data (${r?.status}${r?.error ? ` — ${r.error}` : ""})`);
  const o = r?.output ?? {};
  const miss = has(o, [...REQUIRED[a], "actions", "evidence", "coverage"]);
  ok(!miss.length, `${a}: required keys still present${miss.length ? ` (missing: ${miss.join(", ")})` : ""}`);
  ok(((o.coverage as { gaps?: string[] })?.gaps ?? []).length > 0, `${a}: says what is missing (${((o.coverage as { gaps?: string[] })?.gaps ?? []).length} gaps)`);
  ok(!/voltra|bikedekho|atherenergy/i.test(JSON.stringify(o) + (r?.markdown ?? "")), `${a}: no demo-world data leaks into a real brand`);
  ok(/not connected|no data|not available|missing|could not|cannot/i.test(r?.markdown ?? ""), `${a}: the document says the data is missing`);
  if (a === "brand") {
    const u = (o.universe ?? {}) as Record<string, unknown>;
    ok(u.monthly_volume == null && u.available_clicks == null && u.brand_share == null && ((o.leaders as unknown[]) ?? []).length === 0, "brand: no universe figure, no leader invented");
  }
  if (a === "past") ok(o.has_data === false && ((o.totals as Record<string, unknown>)?.clicks ?? null) == null, "past: has_data false, no totals");
  if (a === "objective") {
    const k = ((o.kpis as { baseline: unknown }[]) ?? []);
    ok(k.every((x) => x.baseline == null) && (o.feasibility as { tested?: boolean })?.tested === false, "objective: no baseline invented; feasibility marked untested");
  }
  if (a === "sales") ok(o.has_conversions === false && ((o.table as unknown[]) ?? []).length === 0, "sales: empty table, has_conversions false");
}

// (c) partial upstream + a badly shaped model reply
console.log("\n(c) Partial upstream output, and a model reply in the wrong shape");
const garbage = { summary: 42, learnings: "not a list", continue: [{ x: 1 }, null, "Grow clicks by 987654% using 123456789 sessions."], kpis: "no", reasons: [null], table: { a: 1 }, cluster_notes: [{ cluster: 7 }], reasoning: [{ landing_page: "/s2", note: 5 }], leaders: "x", flow_meaning: 3 };
for (const a of list) {
  try {
    const mod = (await import(`../src/server/agents/${a}/index.ts`)) as { run: (c: AgentCtx) => Promise<AgentResult> };
    const ctx = await ctxWith(tenantId, campaignId, garbage);
    if (a === "objective" || a === "sales") {
      delete ctx.prior.brand;
      if (ctx.prior.past) ctx.prior.past = { ...ctx.prior.past, output: { has_data: true, totals: (ctx.prior.past.output as Record<string, unknown>).totals } };
      delete ctx.prior.objective;
      delete ctx.prior.keywords;
    }
    const r = await mod.run(ctx);
    const miss = has(r.output, [...REQUIRED[a], "actions", "evidence", "coverage"]);
    ok(!miss.length && words(r.markdown) > 150, `${a}: survives partial upstream + a wrong-shaped model reply (mode ${r.mode}, ${words(r.markdown)} words)`);
    ok(!/987654|123456789/.test(r.markdown + JSON.stringify(r.output)), `${a}: an ungrounded model figure is not let through`);
  } catch (e) {
    ok(false, `${a}: threw on partial upstream / wrong-shaped reply — ${(e as Error).message}`);
  }
}
// (c2) a well-shaped model reply is used (mode "llm") and the document stays inside its length
console.log("\n(c2) A well-shaped model reply");
const para = (topic: string, n = 9) => Array.from({ length: n }, (_, i) => `The ${topic} reading holds across the stored window and points the campaign towards the clusters that already convert, part ${["one", "two", "three", "four", "five", "six", "seven", "eight", "nine", "ten"][i]}.`).join(" ");
const pts = (topic: string, n: number) => Array.from({ length: n }, (_, i) => `${topic}: a specific, grounded point for the team to act on, item ${["one", "two", "three", "four", "five", "six", "seven", "eight"][i]}.`);
const goodReply = {
  summary: para("summary"), traffic_reading: para("traffic", 4), learnings: pts("Learning", 6), continue: pts("Continue", 4), drop: pts("Drop", 4), flow_meaning: pts("Flow", 5), cluster_notes: [{ cluster: "charging", note: "Informational demand that needs an onward step." }],
  context: para("objective"), verdict_reading: "The computed verdict reflects how far the target sits from the baseline within the period, and the conditions listed are what would close that distance.", would_need: pts("Condition", 5), risks: pts("Risk", 4), guardrails: pts("Guardrail", 2),
  reasoning: [{ landing_page: "/", note: "Visitors search the brand name, land on the home page and mostly continue to the product page before enquiring." }], sell: pts("Sells", 3), read_only: pts("Reads", 3), recommendations: pts("Improvement", 5),
  brand: { what_it_sells: "Electric scooters for city riders", to_whom: "Urban commuters comparing electric scooters", where: "Five Indian cities", price_position: "Mid to premium", self_description: "A city scooter that never asks for petrol" },
  audiences: pts("Audience", 4), dynamics: pts("Dynamic", 4), what_works: pts("Works", 5), leader_notes: [{ domain: "bikedekho.com", what_works: ["Comparison pages for every model."] }],
};
for (const a of list) {
  try {
    const mod = (await import(`../src/server/agents/${a}/index.ts`)) as { run: (c: AgentCtx) => Promise<AgentResult> };
    const r = await mod.run(await ctxWith(tenantId, campaignId, goodReply));
    const w = words(r.markdown);
    ok(r.mode === "llm" && w >= 600 && w <= 1500, `${a}: mode "${r.mode}" with a well-shaped reply, document ${w} words (600–1500)`);
    ok(!has(r.output, [...REQUIRED[a], "actions", "evidence", "coverage"]).length, `${a}: required keys present in model mode`);
  } catch (e) {
    ok(false, `${a}: threw on a well-shaped model reply — ${(e as Error).message}`);
  }
}

// outputs for the view render test (scripts/s2-views.mts — it must run WITHOUT --conditions=react-server)
{
  const dump: Record<string, { full: unknown; none: unknown }> = {};
  for (const a of list) dump[a] = { full: (await readRun(tenantId, campaignId, a))?.output ?? {}, none: (await readRun(real.id, realC, a))?.output ?? {} };
  fs.writeFileSync(path.join(process.env.SCM_DATA_DIR!, "s2-outputs.json"), JSON.stringify(dump));
}
void sysOne;

console.log(`\n${failed ? `${failed} check(s) FAILED` : "All S2 checks passed"} in ${((Date.now() - t0) / 1000).toFixed(0)}s`);
process.exit(failed ? 1 : 0);
