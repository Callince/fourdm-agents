// Brand & strategy: online research when no strategy document is uploaded, the document when one is, and the
// builder's brief check. Scratch DB, no model, no network (the demo brand reads bundled synthetic pages).
//   bash scripts/fixer-test.sh scripts/brand-research-test.mts
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import path from "node:path";
import { fixture } from "./_fixture.mts";
import { tx } from "@/server/db";
import { runAgent } from "@/server/agents/pipeline";
import { briefGaps } from "@/server/brief";
import { getCampaign } from "@/server/campaigns";
import { pythonBin } from "@/server/py";

if (process.env.PCM_LLM !== "off") throw new Error("Run with PCM_LLM=off — this test must not call a model.");
process.env.PCM_RESEARCH = "off"; // a real brand would be researched on the live web — never in a test
let n = 0;
const ok = (cond: unknown, msg: string) => { assert.ok(cond, msg); n++; };

// ── Python: parsers on saved pages, the Scrapy fetcher against a local server, the demo path ──
const py = spawnSync(pythonBin(), ["-m", "unittest", "tests.test_research"], { cwd: path.join(process.cwd(), "python"), encoding: "utf8", timeout: 180_000 });
console.log(py.stderr.trim().split("\n").slice(-3).join("\n"));
ok(py.status === 0, `python tests.test_research failed:\n${py.stderr.slice(-2500)}`);

const f = await fixture();
const brandRun = async (campaignId: string) => {
  const done = await runAgent(f.tenantId, campaignId, "brand");
  const r = await tx([f.tenantId], (q) => q.one<{ status: string; error: string | null; output: Record<string, any>; markdown: string; log: { msg: string }[] }>(
    `select status, error, output, markdown, log from agent_runs where campaign_id = $1 and agent = 'brand'`, [campaignId]));
  ok(done && r?.status === "done", `brand agent did not finish: ${r?.error}`);
  return r!;
};

// ── no strategy document → the brand is researched online (synthetic pages for the demo) ──
const b = await brandRun(f.campaignId);
const bo = b.output;
ok(b.log.some((l) => /No brand & strategy document uploaded/.test(l.msg)), "log says why it researched");
ok(bo.research.ran === true && bo.research.wikipedia?.title === "Voltra Motors" && bo.research.news.length === 3 && bo.research.apps.length === 1, `online research ran (${JSON.stringify(bo.research.gaps)})`);
ok(bo.research.sources.length === 3 && bo.research.sources.every((s: any) => s.method === "fixture" && s.status === "read"), "research sources listed with how they were read");
for (const k of ["based_on", "objective", "situation", "objective_link", "pillars", "differentiation", "priorities", "watch_outs"]) ok(k in bo.strategy, `strategy.${k}`);
ok(/online research/.test(bo.strategy.based_on) && /Wikipedia/.test(bo.strategy.situation) && bo.strategy.pillars.length >= 1 && bo.strategy.priorities.length >= 1, "strategy assembled from the facts without a model");
ok(b.markdown.includes("## Brand & strategy for this campaign") && b.markdown.includes("## What the wider web says") && b.markdown.includes("Demo Auto Daily"), "markdown: strategy + research sections");
ok(bo.site.pages_crawled === 9 && JSON.stringify(bo).length < 150_000, "site crawl unchanged, output under 150 KB");

// ── a real brand with research switched off and no URL: stated, nothing invented ──
const real = await tx([f.tenantId], (q) => q.one<{ id: string }>(
  `insert into campaigns (tenant_id, name, brand, category, brand_url, geography, competitors, budget, objective, mediums, status, is_demo)
   values ($1,'Real','Acme','Widgets','', 'India', '[]'::jsonb, '{"currency":"INR","total":0,"monthly":[]}'::jsonb, 'x', '[]'::jsonb, 'connected', false) returning id`, [f.tenantId]));
const r = await brandRun(real!.id);
ok(r.output.research.ran === false && r.output.gaps.some((g: string) => /switched off/.test(g)) && /not available/.test(r.output.strategy.situation), "research off → stated; strategy situation 'not available'");
ok(r.output.site.pages_crawled === 0 && r.output.products.length === 0, "no URL → nothing invented");

// ── a brand & strategy document is uploaded → it is used and nothing is researched ──
await tx([f.tenantId], (q) => q.q(`insert into documents (tenant_id, campaign_id, kind, filename, size, path, status, analysis) values ($1,$2,'brief','Voltra brand strategy 2026.pdf',1,'/nonexistent','analysed',$3::jsonb)`,
  [f.tenantId, f.campaignId, JSON.stringify({ doc_type: "Brand strategy", summary: "Voltra leads on range and running cost for city commuters." })]));
const b2 = await brandRun(f.campaignId);
ok(b2.output.research.ran === false && /Voltra brand strategy 2026\.pdf/.test(b2.output.research.skipped_because) && /Voltra brand strategy 2026\.pdf/.test(b2.output.strategy.based_on), "strategy document → used, no online research");
ok(/range and running cost/.test(b2.output.strategy.situation) && !b2.markdown.includes("## What the wider web says") && b2.log.some((l) => /Brand & strategy document uploaded/.test(l.msg)), "strategy document → in the strategy, logged");

// ── the builder refuses a brief the Budget and Cost-benchmark agents cannot work with ──
ok(briefGaps({ start_date: null, end_date: null, budget: { currency: "INR", total: 0, monthly: [] } as any, mediums: [] }).length === 3, "briefGaps: dates, budget and mediums missing");
ok(briefGaps({ start_date: "2026-05-01", end_date: "2026-04-01", budget: { currency: "INR", total: 100000, monthly: [] } as any, mediums: [{ platform: "Meta", sub: "Feed" }] })[0] === "an end date after the start date", "briefGaps: end before start");
ok(briefGaps(await getCampaign(f.tenantId, f.campaignId)).length === 0, "briefGaps: the demo brief is complete");

console.log(`\nBrand research OK — ${n} assertions · demo markdown ${b.markdown.split(/\s+/).length} words`);
process.exit(0);
