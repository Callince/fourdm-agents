/**
 * S2 integration test: seeds the demo ad history into a SCRATCH database and runs the past, budget and
 * benchmarks agents through the real pipeline with no model (PCM_LLM=off).
 *   PCM_DATA_DIR=$(mktemp -d) PCM_LLM=off node --conditions=react-server --import tsx scripts/s2-test.mts
 */
import assert from "node:assert/strict";
import { fixture } from "./_fixture.mts";
import { tx } from "@/server/db";
import { getCampaign } from "@/server/campaigns";
import { runAgent } from "@/server/agents/pipeline";
import { seedDemo } from "@/server/pastdata/demo";
import { grounded, factsOf, readAdRows } from "@/server/pastdata/shared";
import { runPy } from "@/server/py";
import type { AgentCtx, AgentKey, Prior } from "@/server/agents/types";
import type { LLMResult } from "@/server/llm";

if (process.env.PCM_LLM !== "off") throw new Error("Run with PCM_LLM=off — this test must never call a model.");
// eslint-disable-next-line @typescript-eslint/no-explicit-any -- agent outputs are free-form JSON under test
type R = Record<string, any>;
const f = await fixture();
const c = await getCampaign(f.tenantId, f.campaignId);
const words = (s: string) => s.replace(/[|#*_`-]/g, " ").split(/\s+/).filter(Boolean).length;
let checks = 0;
const ok = (cond: unknown, msg: string) => { assert.ok(cond, msg); checks++; };

async function run(agent: "past" | "budget" | "benchmarks") {
  const t0 = Date.now();
  const done = await runAgent(f.tenantId, f.campaignId, agent);
  const row = await tx([f.tenantId], (q) => q.one<{ status: string; error: string | null; output: R; markdown: string; mode: string; log: { msg: string }[] }>(
    `select status, error, output, markdown, mode, log from agent_runs where campaign_id = $1 and agent = $2`, [f.campaignId, agent]));
  ok(done && row?.status === "done", `${agent} failed: ${row?.error}\n${row?.log?.map((l) => l.msg).join("\n")}`);
  const kb = Math.round(JSON.stringify(row!.output).length / 1024);
  console.log(`${agent}: done in ${((Date.now() - t0) / 1000).toFixed(1)}s · mode ${row!.mode} · output ${kb} KB · document ${words(row!.markdown)} words`);
  ok(row!.mode === "rules", `${agent} must be in rules mode with PCM_LLM=off`);
  ok(kb <= 150, `${agent} output is ${kb} KB (limit 150)`);
  ok(words(row!.markdown) >= 600, `${agent} document is too short (${words(row!.markdown)} words)`);
  return row!;
}
const has = (o: R, keys: string[], who: string) => { for (const k of keys) ok(k in o && o[k] !== undefined, `${who}: missing required key "${k}"`); };

// ── 1. empty state: no rows → has_data false, said plainly ──
const empty = await run0();
async function run0() {
  await runAgent(f.tenantId, f.campaignId, "past");
  return (await tx([f.tenantId], (q) => q.one<{ output: R; markdown: string; mode: string }>(`select output, markdown, mode from agent_runs where campaign_id = $1 and agent = 'past'`, [f.campaignId])))!;
}
ok(empty.output.has_data === false && /No past campaign data/.test(empty.markdown), "empty account must report has_data:false and say so");
ok(empty.output.campaigns.length === 0 && empty.output.totals.cpl === null, "empty account must not carry numbers");
console.log("past (no rows): has_data=false, document says no data is available");

// ── 2. seed demo history ──
await seedDemo(f.tenantId, f.campaignId);
const seeded = await tx([f.tenantId], (q) => q.one<R>(
  `select count(*)::int n, count(distinct platform)::int platforms, count(distinct platform || '|' || campaign)::int campaigns, count(distinct adset)::int adsets, count(distinct narrative)::int narratives,
          (max(date) - min(date))::int + 1 days, count(*) filter (where source <> 'demo')::int not_demo from ad_rows where tenant_id = $1`, [f.tenantId]));
console.log(`seeded ad_rows: ${seeded!.n} rows · ${seeded!.platforms} platforms · ${seeded!.campaigns} campaigns · ${seeded!.adsets} ad sets · ${seeded!.narratives} narratives · ${seeded!.days} days`);
ok(seeded!.n > 5000 && seeded!.platforms >= 3 && seeded!.campaigns >= 12 && seeded!.days >= 270 && seeded!.not_demo === 0, "demo seed does not meet the contract (≥9 months, 2-3 platforms, 12+ campaigns)");
await seedDemo(f.tenantId, f.campaignId);
const again = await tx([f.tenantId], (q) => q.one<R>(`select count(*)::int n from ad_rows where tenant_id = $1`, [f.tenantId]));
ok(again!.n === seeded!.n, "seedDemo must be idempotent");

// ── 3. past ──
const past = await run("past");
const p = past.output;
has(p, ["has_data", "window", "currency", "totals", "by_platform", "by_medium", "campaigns", "adsets", "narratives", "final_table", "monthly", "learnings", "optimisations", "continue", "drop", "audiences_saved"], "past");
has(p.totals, ["spend", "impressions", "clicks", "leads", "conversions", "cpm", "cpc", "ctr", "cvr", "cpl"], "past.totals");
ok(p.has_data === true && p.currency === "INR", "past.has_data / currency");
const db = await tx([f.tenantId], (q) => q.one<R>(`select sum(spend)::float8 spend, sum(leads)::float8 leads, sum(clicks)::float8 clicks, sum(impressions)::float8 impressions from ad_rows where tenant_id = $1`, [f.tenantId]));
ok(Math.abs(p.totals.spend - db!.spend) < 1 && p.totals.leads === db!.leads, "past totals must equal the SQL totals of the stored rows");
ok(Math.abs(p.totals.cpl - db!.spend / db!.leads) < 0.01 && Math.abs(p.totals.ctr - db!.clicks / db!.impressions) < 1e-9, "past CPL / CTR must equal spend/leads and clicks/impressions");
ok(Math.abs(p.by_platform.reduce((s: number, r: R) => s + r.spend, 0) - db!.spend) < 1, "platform spends must add up to the total");
const verdicts = new Set(p.campaigns.map((r: R) => r.verdict));
ok(["continue", "fix", "drop", "insufficient"].every((v) => verdicts.has(v)), `demo should show every verdict, got ${[...verdicts]}`);
ok(p.campaigns.every((r: R) => typeof r.reason === "string" && r.reason.length > 20), "every campaign verdict needs a reason");
ok(p.campaigns.find((r: R) => r.campaign === "LAL 5% Expansion Test")?.verdict === "insufficient", "thin campaign must be 'insufficient', not a verdict");
ok(p.campaigns.find((r: R) => r.campaign === "CTV — Festive Launch")?.cpl === null, "zero-lead campaign must have cpl null, not 0");
ok(p.campaigns.find((r: R) => r.campaign === "PMax — Test Ride Leads")?.fatigue === true, "the fatiguing campaign must be flagged");
ok(p.final_table.length > 20 && ["platform", "medium", "campaign", "adset", "narrative", "spend", "cpm", "cpc", "cpl", "leads"].every((k) => k in p.final_table[0]), "final table shape");
ok(p.learnings.length >= 4 && p.optimisations.length >= 4 && p.continue.length && p.drop.length && p.audiences_saved.length, "learnings / optimisations / continue / drop / audiences_saved must be filled");
console.log(`  totals: spend ${Math.round(p.totals.spend)} · leads ${p.totals.leads} · CPL ${p.totals.cpl.toFixed(2)} · verdicts ${JSON.stringify(p.counts)}`);

// ── 4. budget ──
const budget = await run("budget");
const b = budget.output;
has(b, ["currency", "total", "by_platform", "by_month", "by_platform_month", "seasonality", "assumptions", "risks"], "budget");
const sum = (a: R[], k = "amount") => a.reduce((s, r) => s + r[k], 0);
ok(b.total === c.budget.total, `budget.total ${b.total} must equal the brief total ${c.budget.total}`);
ok(sum(b.by_platform) === b.total, `platform amounts sum to ${sum(b.by_platform)}, not ${b.total}`);
ok(sum(b.by_medium) === b.total && sum(b.by_month) === b.total && sum(b.by_platform_month) === b.total, "medium / month / platform×month amounts must each sum exactly to the total");
for (const m of b.by_month) ok(sum(b.by_platform_month.filter((x: R) => x.month === m.month)) === m.amount, `platform×month column ${m.month} must sum to the month amount`);
for (const pl of b.by_platform) ok(sum(b.by_platform_month.filter((x: R) => x.platform === pl.platform)) === pl.amount, `platform×month row ${pl.platform} must sum to the platform amount`);
for (const m of c.budget.monthly) ok(b.by_month.find((x: R) => x.month === m.month)?.amount === m.amount, `the month split typed in the brief must be kept (${m.month})`);
ok(b.by_platform.every((x: R) => x.why && x.share > 0) && Math.abs(sum(b.by_platform, "share") - 1) < 1e-9, "platform shares and reasons");
ok(b.seasonality.every((s: R) => s.name && s.effect && s.basis === "assumed" && (s.confidence === "to_confirm" || s.confidence === "season" ? s.date === null : !!s.date)), "seasonality entries: uncertain dates must not carry a date");
console.log(`  platforms: ${b.by_platform.map((x: R) => `${x.platform} ${x.amount}`).join(" · ")} = ${sum(b.by_platform)} (total ${b.total}) · ${b.seasonality.length} events · ${b.warnings.length} warnings`);

// ── 5. benchmarks ──
const bench = await run("benchmarks");
const k = bench.output;
has(k, ["currency", "benchmarks", "least_cost_path", "optimisations", "forecast"], "benchmarks");
has(k.forecast, ["spend", "leads", "cpl", "low", "high"], "benchmarks.forecast");
ok(k.benchmarks.length === c.mediums.length, "one benchmark per selected medium");
for (const r of k.benchmarks) {
  has(r, ["platform", "medium", "cpm", "cpc", "ctr", "cvr", "cpl", "range", "confidence", "basis"], `benchmark ${r.medium}`);
  has(r.basis, ["own", "competitor", "seasonal_adj", "market"], `benchmark ${r.medium}.basis`);
  ok(r.basis.market === "assumed" && /house planning assumption/.test(r.basis.market_note), "market prior must be labelled assumed");
  ok(r.cpl === null || (r.range.low < r.cpl && r.cpl < r.range.high), `range must bracket the CPL for ${r.medium}`);
  if (r.cpc !== null) ok(Math.abs(r.cpc - r.cpm / (1000 * r.ctr)) < 1e-6 * r.cpc, `CPC must equal CPM/(1000×CTR) for ${r.medium}`);
}
ok(k.benchmarks.find((r: R) => /CTV/.test(r.medium))?.cpl === null, "CTV has no click path: CPL must be null, never 0");
ok(k.forecast.spend === b.total && k.forecast.low < k.forecast.leads && k.forecast.leads < k.forecast.high, "forecast range must bracket the central forecast");
ok(Math.abs(k.forecast.cpl - k.forecast.spend / k.forecast.leads) < 1e-6, "forecast CPL = spend / leads");
ok(k.feasibility.target_leads === 6000 && k.feasibility.target_cpl === 750 && typeof k.feasibility.statement === "string", "target '6,000 leads at CPL under ₹750' must be parsed in code");
ok(Math.abs(sum(k.least_cost_path, "least_cost_amount") - b.total) <= k.least_cost_path.length, "least-cost path must re-spend the same budget");
ok(k.optimisations.length >= 3, "optimisations must be listed");
console.log(`  forecast: ${Math.round(k.forecast.leads)} leads (range ${Math.round(k.forecast.low)}–${Math.round(k.forecast.high)}) at CPL ${k.forecast.cpl.toFixed(0)} · target check: ${k.feasibility.status} · basis ${JSON.stringify(k.coverage)}`);

// ── 6. a real brand never reads demo rows ──
ok((await readAdRows(f.tenantId, false)).data.length === 0 && (await readAdRows(f.tenantId, true)).data.length > 5000, "demo rows must be invisible unless the campaign is a demo");

// ── 7. model path with a CANNED reply (no network): valid prose is used, invented figures are dropped ──
const prior: Prior = { past: { output: p, markdown: "", mode: "rules" }, budget: { output: b, markdown: "", mode: "rules" } };
const canned: Record<string, R> = {
  past: { executive_summary: `The account spent well. Blended CPL was ₹${Math.round(p.totals.cpl)}. A made-up CPL of ₹123,456 should never survive.`, what_worked: ["Search — Brand is the cheapest source of leads.", "An invented campaign delivered leads at ₹98,765."],
    what_did_not: ["Search — Competitor Conquest sits past the drop line."], learnings: ["Lead forms beat website leads.", "Retargeting is cheap.", "Brand search is cheapest.", "Fabricated: CTR was 87.65%."], optimisations: 7, next_campaign: "not a list",
    campaign_notes: [{ campaign: "Search — Brand", note: "Protect impression share on brand terms." }, { campaign: "Nope", note: "x" }] },
  budget: { summary: "The split follows measured efficiency.", platform_notes: [{ platform: "google", note: "Search carries the lower funnel." }, { platform: "Unknown", note: "ignored" }], phasing: "Hold December for the year-end push. Spend ₹99,99,999 in week one.", watchouts: ["Watch Reels."] },
  benchmarks: { summary: "Costs are led by own history.", least_cost: 42, medium_notes: [{ medium: "Search", note: "Query quality is the lever." }], optimisations: ["Tighten match types on Search.", "Expect a CPL of ₹1,23,456 on Search."], target: null },
};
const logs: string[] = [];
const mk = (agent: AgentKey, pr: Prior, reply: R | null): AgentCtx => ({
  tenantId: f.tenantId, campaign: c, prior: pr, documents: [], log: (m) => logs.push(m), py: (cmd, input, t) => runPy(cmd, input, { timeoutMs: t }),
  llm: async () => (reply ? ({ text: JSON.stringify(reply), json: reply, provider: "anthropic", model: "canned-test-reply", tokensIn: 0, tokensOut: 0, costUsd: null, ms: 0 } as LLMResult) : null),
});
for (const agent of ["past", "budget", "benchmarks"] as const) {
  const mod = await import(`@/server/agents/${agent}/index.ts`);
  const r = await mod.run(mk(agent, prior, canned[agent]));
  ok(r.mode === "llm", `${agent}: a valid canned reply must give mode "llm"`);
  ok(!/123,456|1,23,456|98,765|87\.65|99,99,999/.test(r.markdown + JSON.stringify(r.output)), `${agent}: an invented figure from the model reached the document or output`);
  if (agent === "past") {
    ok(r.markdown.includes("The account spent well.") && r.markdown.includes(`Blended CPL was ₹${Math.round(p.totals.cpl)}.`), "past: grounded model sentences must be kept");
    ok(r.output.learnings.length === 3 && r.output.optimisations.length >= 4, "past: model learnings used once filtered; wrong-shaped optimisations fall back to the computed ones");
    ok(r.output.campaigns.find((x: R) => x.campaign === "Search — Brand").strategist_note && r.output.campaigns.every((x: R) => x.verdict === p.campaigns.find((y: R) => y.campaign === x.campaign).verdict), "past: notes attach by exact name; verdicts never change");
  }
  if (agent === "budget") ok(r.output.by_platform.find((x: R) => x.platform === "Google").strategist_note && r.output.by_platform.reduce((s2: number, x: R) => s2 + x.amount, 0) === b.total && r.output.phasing.startsWith("Hold December"), "budget: notes attach, amounts untouched, invented sentence dropped");
  if (agent === "benchmarks") ok(r.output.optimisations.includes("Tighten match types on Search.") && r.output.forecast.leads === k.forecast.leads, "benchmarks: grounded model optimisation appended; forecast untouched");
}
ok(logs.some((l) => /Dropped \d+ model/.test(l)), "dropped model sentences must be reported in the work log");
console.log(`  canned-model path: mode llm on all three, invented figures dropped (${logs.filter((l) => /Dropped/.test(l)).length} log lines say so)`);

// ── 8. upstream agents missing: budget and benchmarks still run and say what is missing ──
for (const agent of ["budget", "benchmarks"] as const) {
  const mod = await import(`@/server/agents/${agent}/index.ts`);
  const r = await mod.run(mk(agent, {}, null));
  ok(r.mode === "rules" && r.markdown.length > 1500, `${agent} must still produce a document with no upstream agents`);
  if (agent === "budget") ok(r.output.reserve.share === 0.15 && r.output.by_platform.every((x: R) => x.basis === "assumed") && r.output.by_platform.reduce((s2: number, x: R) => s2 + x.amount, 0) === b.total, "budget without history: all assumed, larger reserve, still sums");
  if (agent === "benchmarks") ok(r.output.benchmarks.every((x: R) => x.basis_label === "assumed" && x.basis.own === "none") && r.output.notes.length >= 3, "benchmarks without upstream: all assumed and the gaps are stated");
}
console.log("  no-upstream path: budget and benchmarks run on the brief alone, every figure labelled assumed");

// ── 9. grounding guard (pure) ──
const facts = factsOf("CPL ₹431 · spend ₹12.40 lakh · CTR 1.23% · 15,951 leads");
ok(grounded("CPL was ₹431 on ₹12.4 lakh with a CTR of 1.2% across 3 campaigns in 2026.", facts), "grounded sentence wrongly rejected");
ok(!grounded("CPL was ₹395 after optimisation.", facts) && !grounded("CTR rose to 2.9%.", facts), "ungrounded figure wrongly accepted");

console.log(`\nS2 OK — ${checks} checks passed`);
process.exit(0);
