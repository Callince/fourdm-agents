// S1 end-to-end: Brand + Competitors agents on the demo fixture, scratch DB, no model, no network.
//   PCM_DATA_DIR=$(mktemp -d) PCM_LLM=off node --conditions=react-server --import tsx scripts/s1-test.mts
import assert from "node:assert/strict";
import { fixture } from "./_fixture.mts";
import { tx } from "@/server/db";
import { runAgent } from "@/server/agents/pipeline";
import { seedDemo } from "@/server/competitors/demo";
import { ownCosts } from "@/server/competitors/store";
import { cash, factSet, isGrounded, mdTable } from "@/server/competitors/shared";

if (process.env.PCM_LLM !== "off") throw new Error("Run with PCM_LLM=off — this test must not call a model.");
const f = await fixture();
let n = 0;
const ok = (cond: unknown, msg: string) => { assert.ok(cond, msg); n++; };
const keys = (o: Record<string, unknown>, ks: string[], where: string) => { for (const k of ks) ok(k in o && o[k] !== undefined, `${where}: missing key "${k}"`); };
const run = async (agent: "brand" | "competitors") => {
  const done = await runAgent(f.tenantId, f.campaignId, agent);
  const r = await tx([f.tenantId], (q) => q.one<{ status: string; error: string | null; output: Record<string, any>; markdown: string; mode: string; log: { msg: string }[] }>(
    `select status, error, output, markdown, mode, log from agent_runs where campaign_id = $1 and agent = $2`, [f.campaignId, agent]));
  ok(done && r?.status === "done", `${agent} agent did not finish: ${r?.error}`);
  return r!;
};
const wc = (s: string) => s.split(/\s+/).filter(Boolean).length;

// ── helpers ──
ok(cash(128039, "INR") === "₹1.28 L" && cash(null) === "—", "cash formatting");
ok(mdTable(["a"], []) === "", "empty table renders nothing");
const fs0 = factSet({ a: 46, b: "share 0.348", c: 128039 });
ok(isGrounded("46 ads, 35% share, ₹1.28 L", fs0) && !isGrounded("spent ₹9,99,999", fs0), "number grounding");

// ── seedDemo ──
await seedDemo(f.tenantId, f.campaignId);
const seeded = await tx([f.tenantId], (q) => q.q<{ n: number; src: string }>(`select count(*)::int n, source src from competitor_ads where campaign_id = $1 group by source`, [f.campaignId]));
ok(seeded.length === 1 && seeded[0].src === "demo" && seeded[0].n >= 100, `seedDemo rows: ${JSON.stringify(seeded)}`);

// ── brand ──
const b = await run("brand");
const bo = b.output;
keys(bo, ["summary", "category", "positioning", "products", "usps", "audiences", "tone", "site", "performance_implications", "gaps", "sources"], "brand");
keys(bo.category, ["name", "dynamics", "seasonality", "purchase_cycle"], "brand.category");
keys(bo.site, ["pages_crawled", "method", "tracking", "conversion_paths", "landing_page"], "brand.site");
keys(bo.site.tracking, ["ga4", "gtm", "meta_pixel", "google_ads", "other"], "brand.site.tracking");
keys(bo.site.landing_page, ["url", "h1", "cta", "form_fields", "issues"], "brand.site.landing_page");
ok(b.mode === "rules", "brand mode is rules with PCM_LLM=off");
ok(bo.site.pages_crawled === 9 && bo.site.method === "fixture", "brand: 9 fixture pages");
ok(bo.site.tracking.ga4 === true && bo.site.tracking.meta_pixel === true && bo.site.tracking.google_ads === true && bo.site.tracking.gtm === true, "brand: tags detected");
ok(bo.site.landing_page.form_fields === 8 && bo.site.landing_page.h1.includes("test ride"), "brand: landing page form + h1");
ok(bo.products.length === 2 && bo.products[0].price === 134999, "brand: products with prices");
ok(bo.usps.length >= 4 && bo.audiences.length >= 3 && bo.audiences.every((a: any) => a.name && Array.isArray(a.signals)), "brand: usps + audiences");
ok(bo.site.conversion_paths.length >= 4 && bo.site.conversion_paths.every((p: unknown) => typeof p === "string"), "brand: conversion paths");
ok(bo.sources.filter((s: any) => s.url.includes("voltramotors.example")).length === 9 && bo.sources[0].url && bo.performance_implications.length >= 5, "brand: sources + implications");
ok(bo.category.peers.length === 4 && bo.category.peers.every((p: any) => p.source === "demo"), "brand: peers flagged demo");
ok(wc(b.markdown) >= 600 && wc(b.markdown) <= 2200 && b.markdown.includes("| Tag | Status |") && b.markdown.includes("Demo brand"), `brand markdown (${wc(b.markdown)} words)`);
ok(b.log.some((l) => /Demo brand: reading the bundled synthetic site/.test(l.msg)), "brand: log says fixture was used");

// ── brand & strategy: no strategy document uploaded → the brand is researched online (synthetic pages for the demo) ──
ok(b.log.some((l) => /No brand & strategy document uploaded/.test(l.msg)), "brand: log says why it researched");
ok(bo.research.ran === true && bo.research.wikipedia?.title === "Voltra Motors" && bo.research.news.length === 3 && bo.research.apps.length === 1, `brand: online research ran (${JSON.stringify(bo.research.gaps)})`);
ok(bo.research.sources.length === 3 && bo.research.sources.every((s: any) => s.method === "fixture" && s.status === "read"), "brand: research sources listed with how they were read");
keys(bo.strategy, ["based_on", "objective", "situation", "objective_link", "pillars", "differentiation", "priorities", "watch_outs"], "brand.strategy");
ok(/online research/.test(bo.strategy.based_on) && /Wikipedia/.test(bo.strategy.situation) && bo.strategy.pillars.length >= 1 && bo.strategy.priorities.length >= 1, "brand: strategy assembled from the facts without a model");
ok(b.markdown.includes("## Brand & strategy for this campaign") && b.markdown.includes("## What the wider web says") && b.markdown.includes("Demo Auto Daily"), "brand markdown: strategy + research sections");

// ── competitors, pass 1: no own ad history → costs are category assumptions, labelled as such ──
let c = await run("competitors");
let co = c.output;
ok(co.vs_own.has_own_data === false && co.by_medium.every((m: any) => m.cost_anchor === "assumed" && m.cost_basis === "assumed"), "no own history → every cost row is 'assumed'");
ok(co.competitors.every((r: any) => /category assumptions/.test(r.est_monthly_spend.method)), "no own history → method says category assumptions");
ok(/could not be anchored on your own measured/.test(c.markdown), "document states the missing anchor");

// ── competitors, pass 2: with own measured costs (two known rows) → estimates anchor on them ──
await tx([f.tenantId], (q) => q.q(
  `insert into ad_rows (tenant_id, source, platform, medium, campaign, date, spend, impressions, clicks, leads) values
   ($1,'demo','meta','Instagram Reels','T1', current_date - 30, 200000, 1000000, 16000, 250),
   ($1,'demo','google_ads','Search','T2', current_date - 30, 300000, 250000, 7500, 400)`, [f.tenantId]));
const own = await ownCosts(f.tenantId, "INR", true);
ok(own && own.by_platform.find((p) => p.platform === "meta")!.cpm === 200 && own.by_medium.find((p) => p.medium === "Search")!.cpc === 40, "ownCosts computes CPM / CPC from stored rows");
ok((await ownCosts(f.tenantId, "INR", false)) === null, "demo ad rows are invisible to a non-demo read");
c = await run("competitors");
co = c.output;
keys(co, ["competitors", "by_medium", "final_table", "learnings", "coverage"], "competitors");
keys(co.coverage, ["sources", "gaps"], "competitors.coverage");
ok(c.mode === "rules", "competitors mode is rules with PCM_LLM=off");
ok(co.competitors.length === 4, "4 competitors");
const ig = co.by_medium.find((m: any) => m.platform === "Meta" && m.medium === "Instagram");
ok(ig.cost_anchor === "own" && ig.own_cpm === 200 && ig.cpm_low === 140 && ig.cpm_high === 280, "Meta CPM range = own 200 × 0.7–1.4");
const se = co.by_medium.find((m: any) => m.medium === "Search");
ok(se.own_cpc === 40 && se.cpc_low === 28 && se.cpc_high === 56, "Search CPC range = own 40 × 0.7–1.4");
for (const r of co.competitors) {
  keys(r, ["name", "url", "mediums", "ads_observed", "active_ads", "formats", "narratives", "est_monthly_spend", "landing_pages", "takeaways"], `competitor ${r.name}`);
  keys(r.est_monthly_spend, ["low", "high", "basis", "method"], `competitor ${r.name}.est_monthly_spend`);
  ok(r.est_monthly_spend.basis === "estimated" && r.est_monthly_spend.low > 0 && r.est_monthly_spend.high > r.est_monthly_spend.low * 3, `${r.name}: spend is an estimated range, not a point`);
  ok(/anchored on your own measured cost/.test(r.est_monthly_spend.method), `${r.name}: method names the own-cost anchor`);
  ok(r.ads_observed > 0 && r.takeaways.length >= 3 && r.mediums.length >= 2, `${r.name}: ads, takeaways, mediums`);
}
ok(co.competitors.reduce((s: number, r: any) => s + r.ads_observed, 0) === seeded[0].n, "analysis counts equal stored rows");
for (const r of co.final_table) {
  keys(r, ["competitor", "platform", "medium", "campaign", "adset", "narrative", "spend_low", "spend_high", "cost_note", "outcome_note", "basis"], "final_table row");
  ok(r.basis === "estimated" && r.spend_high >= r.spend_low && /not public/i.test(r.cost_note) && /not public/i.test(r.outcome_note), "final_table row is an honest estimate");
}
ok(co.final_table.length >= 20 && co.by_medium.length >= 5 && co.learnings.length >= 5 && co.timeline.length >= 6 && co.themes.length >= 6, "tables populated");
ok(co.by_medium.every((m: any) => (m.cost_anchor === "own" && m.cost_basis === "estimated") || m.cost_basis === "assumed"), "every cost row carries its anchor");
ok(co.is_demo_data === true && co.coverage.gaps.some((g: string) => /synthetic/i.test(g)), "demo data is declared");
ok(JSON.stringify(co).length < 150_000 && JSON.stringify(bo).length < 150_000, `output sizes: brand ${JSON.stringify(bo).length}, competitors ${JSON.stringify(co).length}`);
ok(wc(c.markdown) >= 600 && c.markdown.includes("estimated") && c.markdown.includes("not public") && c.markdown.includes("Demo brand"), `competitors markdown (${wc(c.markdown)} words)`);
ok(!/\bCPL (of|was|is) ₹/i.test(c.markdown), "no competitor CPL is stated");

// ── honesty: a non-demo campaign never receives demo rows, and says what is missing ──
const real = await tx([f.tenantId], (q) => q.one<{ id: string }>(
  `insert into campaigns (tenant_id, name, brand, category, brand_url, geography, competitors, budget, objective, mediums, status, is_demo)
   values ($1,'Real','Acme','Widgets','', 'India', '[]'::jsonb, '{"currency":"INR","total":0,"monthly":[]}'::jsonb, 'x', '[]'::jsonb, 'connected', false) returning id`, [f.tenantId]));
await assert.rejects(() => seedDemo(f.tenantId, real!.id), /only for the demo campaign/);
n++;
ok(await runAgent(f.tenantId, real!.id, "competitors"), "competitors agent survives a brief with no competitors");
const r2 = await tx([f.tenantId], (q) => q.one<{ output: Record<string, any>; markdown: string }>(`select output, markdown from agent_runs where campaign_id = $1 and agent = 'competitors'`, [real!.id]));
ok(r2!.output.competitors.length === 0 && r2!.output.final_table.length === 0 && r2!.output.coverage.gaps.length >= 1 && /No competitor ads were observed/.test(r2!.markdown), "empty brief → empty, stated, nothing filled");
const leak = await tx([f.tenantId], (q) => q.one<{ n: number }>(`select count(*)::int n from competitor_ads where campaign_id = $1`, [real!.id]));
ok(leak!.n === 0, "no demo row leaked into the real campaign");
process.env.PCM_RESEARCH = "off"; // a real brand would be researched on the live web — not in a test
ok(await runAgent(f.tenantId, real!.id, "brand"), "brand agent survives a brief with no URL");
const r3 = await tx([f.tenantId], (q) => q.one<{ output: Record<string, any> }>(`select output from agent_runs where campaign_id = $1 and agent = 'brand'`, [real!.id]));
ok(r3!.output.site.pages_crawled === 0 && r3!.output.products.length === 0 && r3!.output.gaps.some((g: string) => /could not be read|no brand URL/i.test(g)), "no URL → nothing invented");

console.log(`\nS1 OK — ${n} assertions`);
console.log(`brand: mode=${b.mode}, ${wc(b.markdown)} words, ${JSON.stringify(bo).length} bytes · competitors: mode=${c.mode}, ${wc(c.markdown)} words, ${JSON.stringify(co).length} bytes, ${co.final_table_total} inferred groups`);
process.exit(0);
