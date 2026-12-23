// Plan review → rebuild: requirements enforced and verified in code; plan CPL / CPA. Scratch DB, no model.
//   PCM_DATA_DIR=<scratch dir> PCM_LLM=off node --conditions=react-server --import tsx scripts/review-test.mts
import assert from "node:assert/strict";
import { fixture } from "./_fixture.mts";
import { tx } from "@/server/db";
import { reapStaleRuns, runAgent } from "@/server/agents/pipeline";
import * as architect from "@/server/agents/architect";
import { getCampaign } from "@/server/campaigns";
import { planItems } from "@/server/plan";
import { summarise } from "@/server/plan-edit";
import { activeReview, applyShares, clearReviews, createReview, decideReview, extractPatterns, listReviews, matches, tilt, type Verdict } from "@/server/review";
import { seedDemo as seedAds } from "@/server/pastdata/demo";

let n = 0;
const ok = (m: string) => { n++; console.log("  ✓", m); };

// ── pure logic ──
const p = extractPatterns("The CPL is too high — CPL should be under ₹450. We need at least 30% of the budget on Search and not more than 10% on awareness. Remove CTV. Target is 9,000 leads and 450 sales; CPA below Rs 9000. Reduce CPL by 20%.");
const kind = (k: string) => p.filter((r) => r.kind === k);
assert.equal(kind("cpl_max")[0].value, 450);
assert.equal(kind("cpl_max").length, 1, "a percentage is not read as a CPL");
assert.deepEqual([kind("share_min")[0].value, kind("share_min")[0].name], [30, "search"]);
assert.deepEqual([kind("share_max")[0].value, kind("share_max")[0].name], [10, "awareness"]);
assert.equal(kind("exclude")[0].name, "ctv");
assert.equal(kind("leads_min")[0].value, 9000);
assert.equal(kind("sales_min")[0].value, 450);
assert.equal(kind("cpa_max")[0].value, 9000);
assert.equal(extractPatterns("CPL under 5 lakh").find((r) => r.kind === "cpl_max")!.value, 500000);
assert.equal(extractPatterns("CPL under 5 lakh? no: cpl max 1.2k").find((r) => r.kind === "cpl_max")!.value, 1200, "a figure stated again later replaces the earlier one");
assert.equal(extractPatterns("Sharper creative for women riders, please.").length, 0);
ok(`patterns: ${p.length} requirements read from one remark, none invented`);

const L = (platform: string, medium: string, stage: string, rt = false) => ({ platform, medium, campaign_type: medium, campaign_name: `${medium} | ${stage}`, funnel_stage: stage, is_retargeting: rt });
const lines = [L("Meta", "Instagram Reels", "Consideration"), L("Google", "Search", "Conversion"), L("Programmatic", "CTV / OTT", "Awareness"), L("Meta", "Retargeting", "Conversion", true)];
assert.deepEqual(lines.map((l) => matches(l, null, "search")), [false, true, false, false]);
assert.deepEqual(lines.map((l) => matches(l, null, "meta")), [true, false, false, true]);
assert.deepEqual(lines.map((l) => matches(l, null, "awareness")), [false, false, true, false]);
assert.deepEqual(lines.map((l) => matches(l, null, "retargeting")), [false, false, false, true]);
assert.deepEqual(lines.map((l) => matches(l, "platform", "google")), [false, true, false, false]);
const sh = applyShares([1, 1, 1, 1], lines, [{ text: "", kind: "share_min", value: 40, scope: null, name: "search", source: "pattern" }, { text: "", kind: "share_max", value: 10, scope: null, name: "awareness", source: "pattern" }]);
const tot = sh.weights.reduce((s, x) => s + x, 0);
assert.ok(sh.weights[1] / tot >= 0.4 - 1e-6 && sh.weights[2] / tot <= 0.1 + 1e-6, "share rules hold together");
ok("matching and budget-share rules");

const t1 = tilt([1000000, 1000000, 1000000], [null, 500, 250], 7000, new Set());
assert.equal(t1.amounts.reduce((s, x) => s + x, 0), 3000000);
assert.ok(t1.reached && t1.amounts[0] >= 500000 && t1.amounts[2] <= 2000000);
const t2 = tilt([1000000, 1000000, 1000000], [null, 500, 250], 50000, new Set());
assert.ok(!t2.reached && t2.amounts[2] === 2000000 && t2.amounts[0] === 500000 && t2.amounts[1] === 500000, "tilt stops at the funnel limits");
ok("tilt: reaches a reachable target, stops at half/double when it is not");

// ── end to end, rules mode ──
const f = await fixture();
await seedAds(f.tenantId, f.campaignId);
for (const a of ["past", "objective", "budget", "algorithms", "benchmarks", "architect"] as const) await runAgent(f.tenantId, f.campaignId, a);
let c = await getCampaign(f.tenantId, f.campaignId);
const T = c.budget.total;
const before = await planItems(f.tenantId, f.campaignId);
const lead0 = before.reduce((s, i) => s + (i.est_leads ?? 0), 0);
assert.equal(summarise(before, { value: null, name: null }, T, null).totals.plan_cpa, null, "no CPA until the conversion % is entered");
await tx([f.tenantId], (q) => q.q(`update campaigns set sales_conversion_pct = 5 where id = $1`, [c.id]));
c = await getCampaign(f.tenantId, f.campaignId);
const s0 = summarise(before, { value: null, name: null }, T, c.sales_conversion_pct).totals;
assert.ok(Math.abs(s0.plan_cpl! - T / lead0) < 1e-6 && Math.abs(s0.est_sales! - lead0 * 0.05) < 1e-6 && Math.abs(s0.plan_cpa! - T / (lead0 * 0.05)) < 1e-6);
ok(`plan CPL ${s0.plan_cpl!.toFixed(0)} = budget ÷ ${lead0} leads; at 5% conversion ${s0.est_sales!.toFixed(0)} sales, plan CPA ${s0.plan_cpa!.toFixed(0)}`);

const consistent = (items: typeof before, label: string) => {
  assert.equal(items.reduce((s, i) => s + i.budget, 0), T, `${label}: sums to the budget`);
  for (const i of items) {
    assert.equal(i.monthly.reduce((s, m) => s + m.amount, 0), i.budget, `${label}: phasing of ${i.campaign_name}`);
    if (i.est_leads != null) assert.equal(i.est_leads, Math.round(i.budget / i.cpl!), `${label}: leads of ${i.campaign_name}`);
    if (i.cpm) assert.equal(i.est_impressions, Math.round((i.budget / i.cpm) * 1000));
  }
};
const doc = async () => (await tx([f.tenantId], (q) => q.one<{ markdown: string }>(`select markdown from agent_runs where campaign_id = $1 and agent = 'architect'`, [c.id])))!.markdown;
const planNow = async () => (await planItems(f.tenantId, f.campaignId)).map((i) => [i.id, i.campaign_name, i.budget]);
const round = async (text: { remarks?: string; deviations?: string; must_adhere?: string }) => {
  await createReview(f.tenantId, c.id, { remarks: "", deviations: "", must_adhere: "", ...text }, { totals: s0 }, "test");
  const [plan0, doc0] = [await planNow(), await doc()];
  assert.ok(await runAgent(f.tenantId, f.campaignId, "architect"), "architect ran");
  let rows = await listReviews(f.tenantId, c.id);
  assert.equal(rows[rows.length - 1].status, "proposed", "a review rebuild is a proposal first");
  assert.deepEqual(await planNow(), plan0, "the plan is unchanged until the user applies the proposal");
  assert.equal(await doc(), doc0, "the plan document is unchanged until applied");
  assert.ok(await decideReview(f.tenantId, c.id, rows[rows.length - 1].id, true), "applied");
  assert.equal(await decideReview(f.tenantId, c.id, rows[rows.length - 1].id, true), false, "a proposal is applied once");
  rows = await listReviews(f.tenantId, c.id);
  const last = rows[rows.length - 1];
  assert.equal(last.status, "done");
  assert.equal((last.result as { proposal?: unknown }).proposal, undefined, "the stored proposal is dropped once decided");
  return { items: await planItems(f.tenantId, f.campaignId), verdicts: (last.result as { requirements: Verdict[] }).requirements, result: last.result as { note: string; tilted: boolean; after: { plan_cpl: number; plan_cpa: number } } };
};
const v = (list: Verdict[], k: string) => list.find((x) => x.kind === k)!;

// Round 1 — achievable requirements
const target = Math.round((T / lead0) * 0.9);
const r1 = await round({ deviations: `The plan CPL is too high. CPL should be under ₹${target}.`, must_adhere: "At least 30% of the budget on Search. Remove CTV." });
consistent(r1.items, "round 1");
assert.ok(!r1.items.some((i) => /ctv/i.test(i.medium)), "CTV removed");
const searchShare = r1.items.filter((i) => /search/i.test(i.medium)).reduce((s, i) => s + i.budget, 0) / T;
assert.ok(searchShare >= 0.298, `search share ${searchShare}`);
const cpl1 = T / r1.items.reduce((s, i) => s + (i.est_leads ?? 0), 0);
assert.equal(v(r1.verdicts, "cpl_max").status, "met", v(r1.verdicts, "cpl_max").explanation);
assert.ok(cpl1 <= target + 0.5);
assert.equal(v(r1.verdicts, "share_min").status, "met");
assert.equal(v(r1.verdicts, "exclude").status, "met");
assert.ok(r1.result.note.includes("No model was available"));
ok(`round 1: CTV removed, Search at ${(searchShare * 100).toFixed(1)}%, plan CPL ${(T / lead0).toFixed(0)} → ${cpl1.toFixed(0)} (asked ≤ ${target}); budget still ${T}`);

// Round 2 — an impossible target: told plainly, reworked to the nearest; round 1 still in force
const r2 = await round({ must_adhere: "CPL must be below ₹40. CPA under ₹500." });
consistent(r2.items, "round 2");
const cpl2 = T / r2.items.reduce((s, i) => s + (i.est_leads ?? 0), 0);
const x = v(r2.verdicts, "cpl_max");
assert.equal(x.status, "not_achievable");
assert.match(x.explanation, /Not achievable on this budget/);
assert.ok(cpl2 < cpl1, "the rework still moved nearer the target");
assert.equal(v(r2.verdicts, "cpa_max").status, "not_achievable");
assert.ok(!r2.items.some((i) => /ctv/i.test(i.medium)), "round 1's removal still holds");
assert.equal(v(r2.verdicts, "share_min").status, "met", "round 1's share rule still holds");
const minCpl = Math.min(...r2.items.filter((i) => i.cpl).map((i) => i.cpl!));
assert.ok(cpl2 >= minCpl, "never below the cheapest benchmark");
ok(`round 2: ₹40 CPL reported not achievable (floor ${minCpl.toFixed(0)}); nearest plan reaches ${cpl2.toFixed(0)}; earlier requirements kept`);
console.log("     ↳", x.explanation);

// The stored architect output carries the verdicts and CPA
const out = (await tx([f.tenantId], (q) => q.one<{ output: { review: { round: number; requirements: Verdict[] }; totals: { plan_cpa: number; plan_cpl: number } }; markdown: string }>(`select output, markdown from agent_runs where campaign_id = $1 and agent = 'architect'`, [c.id])))!;
assert.equal(out.output.review.round, 2);
assert.ok(Math.abs(out.output.totals.plan_cpa - cpl2 / 0.05) < 0.01);
assert.match(out.markdown, /Client review — round 2/);
ok("architect output and document carry the review verdicts, plan CPL and CPA");
ok("each round: proposal first, plan and document untouched until applied, then applied in full");

// The remarks reach the model whole and first, even when the rest of the context is far too long to send.
const marker = "END-OF-REMARK-WAFERS-ONLY-IN-STOCKED-TOWNS";
await createReview(f.tenantId, c.id, { remarks: "Shift weight to wafers in stocked towns only. ".repeat(60) + marker, deviations: "", must_adhere: "Remove Search." }, { totals: s0, mode: "rules" }, "test");
const priorRows = await tx([f.tenantId], (q) => q.q<{ agent: string; output: Record<string, unknown>; markdown: string; mode: string | null }>(`select agent, output, markdown, mode from agent_runs where campaign_id = $1 and status = 'done'`, [c.id]));
const prompts: string[] = [], logs: string[] = [];
const [plan2, doc2] = [await planNow(), await doc()];
const res = await architect.run({
  tenantId: f.tenantId, campaign: c, prior: Object.fromEntries(priorRows.map((r) => [r.agent, { output: r.output, markdown: r.markdown, mode: r.mode }])),
  documents: Array.from({ length: 30 }, (_, k) => ({ filename: `brief-${k}.pdf`, analysis: { summary: "brief", constraints: Array.from({ length: 30 }, () => "c".repeat(700)) }, excerpt: null })),
  review: await activeReview(f.tenantId, c.id), log: (m) => logs.push(m),
  py: async () => { throw new Error("not used"); },
  llm: async (o) => { prompts.push(o.prompt); return null; },
});
assert.ok(prompts[0].startsWith('{"client_review"'), "the review is the first thing in the prompt");
assert.ok(prompts[0].includes(marker), "the whole remark is sent, not cut at 700 characters");
assert.ok(prompts[0].length <= 90000 + 20 && logs.some((m) => /shortened/.test(m)), "the rest was shortened instead, and the log says so");
assert.equal(res.markdown, doc2, "the pipeline is handed back the current plan document");
assert.equal(res.mode, "rules", "and its build mode");
ok(`long context: review first and whole (prompt ${prompts[0].length} chars), the rest shortened and logged`);

// Keep my original plan: nothing changes and the remarks stop applying.
let rs = await listReviews(f.tenantId, c.id);
assert.equal(rs[rs.length - 1].status, "proposed");
assert.ok(await decideReview(f.tenantId, c.id, rs[rs.length - 1].id, false));
rs = await listReviews(f.tenantId, c.id);
assert.equal(rs[rs.length - 1].status, "discarded");
assert.deepEqual(await planNow(), plan2, "discarding leaves the plan exactly as it was");
const act = (await activeReview(f.tenantId, c.id))!;
assert.ok(!act.pending && !act.text.includes(marker) && act.round === 2, "a discarded round is not in force");
ok("keep original: plan untouched, discarded remarks no longer in force");

// A normal rebuild afterwards writes the plan directly, with the applied rounds still in force.
assert.ok(await runAgent(f.tenantId, f.campaignId, "architect"));
const plan3 = await planItems(f.tenantId, f.campaignId);
consistent(plan3, "rebuild after review");
assert.ok(!plan3.some((i) => /ctv/i.test(i.medium)) && plan3.some((i) => /search/i.test(i.medium)), "round 1 applies; the discarded 'Remove Search' does not");
rs = await listReviews(f.tenantId, c.id);
assert.deepEqual(rs.map((r) => r.status), ["done", "done", "discarded"]);
ok("a normal rebuild is not held as a proposal and keeps the applied rounds");

// A rebuild cut short by a restart is not mistaken for a pending proposal later.
await createReview(f.tenantId, c.id, { remarks: "x", deviations: "", must_adhere: "" }, { totals: s0 }, "test");
await reapStaleRuns();
rs = await listReviews(f.tenantId, c.id);
assert.equal(rs[rs.length - 1].status, "error");
assert.equal((await activeReview(f.tenantId, c.id))!.pending, false);
const checks = await tx([f.tenantId], (q) => q.q<{ conname: string }>(`select conname from pg_constraint where conrelid = 'plan_reviews'::regclass and contype = 'c'`));
assert.deepEqual(checks.map((x) => x.conname), ["plan_reviews_status_check"], "the status check was replaced, not doubled");
ok("restart: an interrupted round is marked unfinished; the status check allows the new states");

// CPA without a conversion % asks for it rather than guessing
await clearReviews(f.tenantId, c.id);
await tx([f.tenantId], (q) => q.q(`update campaigns set sales_conversion_pct = null where id = $1`, [c.id]));
c = await getCampaign(f.tenantId, f.campaignId);
const r3 = await round({ remarks: "CPA should be under ₹8000. Make the creative sharper for first-time buyers." });
assert.equal(v(r3.verdicts, "cpa_max").status, "needs_input");
assert.ok(r3.items.some((i) => /ctv/i.test(i.medium)), "cleared remarks no longer apply");
ok("CPA with no conversion % → asks for it; cleared remarks stop applying");

await clearReviews(f.tenantId, c.id);
assert.equal(await activeReview(f.tenantId, c.id), null);
await runAgent(f.tenantId, f.campaignId, "architect");
const again = await planItems(f.tenantId, f.campaignId);
assert.deepEqual(again.map((i) => [i.campaign_name, i.budget]), before.map((i) => [i.campaign_name, i.budget]));
ok("with no review the architect builds exactly the original plan");

console.log(`\nREVIEW OK — ${n} checks`);
process.exit(0);
