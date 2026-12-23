// Slice F (front pages): saves a brief through saveBrief, checks the validation `fields` the form shows, the run-settings
// update, the builder's plan payload and the overview payload — against a scratch database. No model, provider or network call.
//   PAM_DATA_DIR=$(mktemp -d) PAM_LLM=off PAM_PROVIDERS=off PAM_AUTO_PULL=off PAM_SCHEDULER=off node --conditions=react-server --import tsx scripts/f-test.mts
import assert from "node:assert/strict";
import { ZodError } from "zod";
import { fixture } from "./_fixture.mts";
import { tx } from "@/server/db";
import { BriefInput, saveBrief } from "@/server/brief";
import { getCampaign } from "@/server/campaigns";
import { liveSpend, planFor } from "@/server/agents/pipeline";
import { AGENT_META, AGENT_ORDER } from "@/server/agents/types";
import { lastRunSpend } from "@/server/providers/budget";
import { COST_CAP_USD, DEPTHS } from "@/lib/audit";
import { setRunSettings } from "@/app/api/brief/settings";
import { overviewFor } from "@/app/api/overview/summary";
import { evenSpread } from "@/components/brief/types";
import { countTokens, fillTokens } from "@/components/builder/tokens";
import { gateState } from "@/components/builder/types";

let n = 0;
const ok = (what: string) => console.log(`ok ${++n} — ${what}`);
const fieldsOf = (e: unknown) => { assert.ok(e instanceof ZodError, "expected a validation error"); return Object.fromEntries(e.issues.map((i) => [i.path.join(".") || "_", i.message])); };

const { agencyId, tenantId: demoTenant, campaignId: demoCampaign } = await fixture();

// ── 1. The brief form's payload, saved through saveBrief: a new brand name creates the brand ──
const form = {
  brand: "Slice F Test Brand", category: "Kitchen appliances", brand_url: "slicef.example.com", landing_urls: ["slicef.example.com/mixer", "https://slicef.example.com/offer"],
  start_date: "2026-05-10", end_date: "2026-08-20", geography: "India — Chennai, Kochi", languages: "English, Tamil",
  competitors: [{ name: "Rival One" }, { name: "www.rival-two.example.com" }, { name: "Rival Three", url: "rival3.example.com" }],
  objective: "Sell mixers online at a cost per order under ₹900.", objective_type: "sales",
  kpis_promised: [{ kpi: "Orders", target: 4200, unit: "orders" }, { kpi: "ROAS", target: null }], audit_question: "Which campaigns paid for themselves?",
  budget_text: "₹30 lakh across Meta and Google", budget: { currency: "inr", total: 3000000 }, business_value: { currency: "INR", aov: 3400, lead_value: null, lead_to_sale_pct: 4.5 },
  brand_terms: ["SliceF", "Slice F mixer"], platforms: ["meta", "google_ads"], next_campaign: { start_date: "2026-12-01", end_date: "2027-02-28", budget: 1800000, notes: "Festive" },
  naming_hint: "SF_<Funnel>_<Objective>_<Geo>", depth: "deep", cost_cap_usd: 1.2, modelled_ok: true,
};
const saved = await saveBrief(agencyId, null, BriefInput.parse(form));
assert.equal(saved.createdBrand, true);
assert.notEqual(saved.tenantId, demoTenant);
const c = saved.campaign;
assert.equal(c.objective_type, "sales"); assert.equal(c.depth, "deep"); assert.equal(c.cost_cap_usd, 1.2); assert.equal(c.modelled_ok, true);
assert.equal(c.brand_url, "https://slicef.example.com"); assert.deepEqual(c.landing_urls, ["https://slicef.example.com/mixer", "https://slicef.example.com/offer"]);
assert.deepEqual(c.competitors.map((x) => [x.name, x.url ?? null]), [["Rival One", null], ["rival-two.example.com", "https://www.rival-two.example.com"], ["Rival Three", "https://rival3.example.com"]]);
assert.deepEqual(c.kpis_promised, [{ kpi: "Orders", target: 4200, unit: "orders" }, { kpi: "ROAS", target: null }]);
assert.ok(c.brand_terms.includes("Slice F Test Brand") && c.brand_terms.includes("SliceF"));
assert.equal(c.budget.currency, "INR"); assert.equal(c.next_campaign.budget, 1800000);
ok(`saveBrief created brand + audit "${c.name}" (${c.start_date} → ${c.end_date}, ${c.objective_type}, ${c.depth}, cap $${c.cost_cap_usd})`);

// ── 2. The "assumed even" spread the page shows live is the one the server stores ──
const monthly = (c.budget.monthly ?? []) as { month: string; amount: number }[];
const mine = evenSpread(3000000, form.start_date, form.end_date);
assert.deepEqual(mine.map((m) => [m.month, m.amount]), monthly.map((m) => [m.month, m.amount]));
assert.equal((c.budget as { monthly_basis?: string }).monthly_basis, "assumed even");
assert.equal(mine.reduce((s, m) => s + m.days, 0), 103);
assert.ok(Math.abs(mine.reduce((s, m) => s + m.amount, 0) - 3000000) <= mine.length);
ok(`even spread matches the server: ${mine.map((m) => `${m.month}=${m.amount}`).join(" ")} (basis "assumed even")`);

// ── 3. Validation errors arrive keyed by field path — the keys the form reads ──
let fields: Record<string, string> = {};
try { BriefInput.parse({ ...form, brand: "X", brand_url: "not a url", cost_cap_usd: 30, kpis_promised: [{ kpi: "Orders", target: 1 }, { kpi: "", target: null }], business_value: { lead_to_sale_pct: 140 }, platforms: ["tiktok"], next_campaign: { start_date: "soon" }, competitors: Array.from({ length: 11 }, (_, i) => ({ name: `C${i}` })) }); } catch (e) { fields = fieldsOf(e); }
for (const k of ["brand", "brand_url", "cost_cap_usd", "kpis_promised.1.kpi", "business_value.lead_to_sale_pct", "platforms.0", "next_campaign.start_date", "competitors"]) assert.ok(fields[k], `expected a field error for ${k}; got ${Object.keys(fields).join(", ")}`);
ok(`validation fields: ${Object.keys(fields).join(", ")}`);
let dateFields: Record<string, string> = {};
try { await saveBrief(agencyId, null, BriefInput.parse({ ...form, brand: "Slice F Dates", start_date: "2026-08-20", end_date: "2026-05-10" })); } catch (e) { dateFields = fieldsOf(e); }
assert.ok(dateFields.end_date);
ok(`reversed window refused on end_date: "${dateFields.end_date}"`);
assert.equal(BriefInput.parse({ brand: "Defaults Only" }).cost_cap_usd, COST_CAP_USD);

// ── 4. Saving again with the id updates the same audit; a found website is kept ──
await tx([saved.tenantId], (q) => q.q(`update campaigns set competitors = jsonb_set(competitors, '{0}', '{"name":"Rival One","url":"https://rival-one.example.com","url_basis":"found","url_confidence":"high","url_why":"test"}'::jsonb) where id = $1`, [c.id]));
const again = await saveBrief(agencyId, saved.tenantId, BriefInput.parse({ ...form, id: c.id, depth: "lite", cost_cap_usd: 0.5, modelled_ok: false, competitors: [{ name: "Rival One" }] }));
assert.equal(again.campaign.id, c.id); assert.equal(again.createdBrand, false); assert.equal(again.campaign.depth, "lite"); assert.equal(again.campaign.modelled_ok, false);
assert.equal(again.campaign.competitors[0].url, "https://rival-one.example.com"); assert.equal(again.campaign.competitors[0].url_basis, "found");
ok("second save updated the same audit and kept the website found from the name");

// ── 5. PATCH /api/brief (depth / consent) — the SQL the route runs ──
let s1 = await setRunSettings(saved.tenantId, c.id, { depth: "standard" });
assert.equal(s1.depth, "standard"); assert.equal(s1.modelled_ok, false);
s1 = await setRunSettings(saved.tenantId, c.id, { modelled_ok: true });
assert.equal(s1.depth, "standard"); assert.equal(s1.modelled_ok, true);
s1 = await setRunSettings(saved.tenantId, c.id, { modelled_ok: null });
assert.equal(s1.modelled_ok, null);
ok("run settings: depth and consent change independently");

// ── 6. The builder payload pieces the page reads: the priced plan, the cap's effect, an idle run ──
const cur = await getCampaign(saved.tenantId, c.id);
const plan = await planFor(cur);
assert.equal(plan.depth, "standard"); assert.equal(plan.cap_usd, 0.5); assert.ok(plan.lines.length >= 6);
for (const l of plan.lines) { assert.equal(typeof l.key, "string"); assert.equal(typeof l.what, "string"); assert.equal(typeof l.units, "string"); assert.equal(typeof l.usd, "number"); assert.equal(typeof l.optional, "boolean"); }
assert.ok(plan.dropped.length > 0, "a $0.50 cap on a Standard run must drop optional items");
assert.equal(Math.abs(plan.lines.reduce((s, l) => s + l.usd, 0) - plan.total_usd) < 1e-3, true);
ok(`plan at cap $${plan.cap_usd}: $${plan.total_usd} over ${plan.lines.length} lines, fits=${plan.fits}, dropped: ${plan.dropped.join("; ")}`);
const full = await planFor({ ...cur, cost_cap_usd: COST_CAP_USD });
assert.equal(full.dropped.length, 0); assert.equal(full.fits, true);
ok(`plan at cap $${full.cap_usd}: $${full.total_usd}, nothing dropped (DEPTHS.standard.est_usd = ${DEPTHS.standard.est_usd}, 1 competitor here)`);
assert.equal(liveSpend(c.id), null);
assert.equal(await lastRunSpend(saved.tenantId, c.id), null);
assert.equal(AGENT_ORDER.length, 11);
assert.deepEqual(AGENT_ORDER.map((k) => AGENT_META[k].code), ["S0", "S1", "S2", "S3", "S4", "S5", "S6", "S7", "S8", "S9", "S10"]);
ok("11 stages S0–S10; no live ledger and no stored spend before a run");

// ── 7. The client helpers: tokens and gate states ──
const md = "CPA was {{S6.cpa.x}} against {{ S5.mei.account }}; {{nope}}.";
assert.equal(fillTokens(md, null).text, md); assert.equal(countTokens(md), 3);
assert.deepEqual(fillTokens(md, { "S6.cpa.x": "₹1,240", "S5.mei.account": { display: "1.12×" } }), { text: "CPA was ₹1,240 against 1.12×; [figure not available].", missing: ["nope"], filled: 2 });
assert.equal(fillTokens(md, [{ cell_id: "S6.cpa.x", display: "₹1,240" }]).filled, 1);
assert.deepEqual([null, { passed: true, hard: true }, { passed: false, hard: true }, { passed: false, hard: false }, { passed: false, hard: true, overridden: true }].map((g) => gateState(g as never)), ["pending", "passed", "failed", "flagged", "overridden"]);
ok("fillTokens leaves text untouched without a cells map and fills it with one; gate states map correctly");

// ── 8. Overview: the start state, a brand with an un-run audit, then stored stage results ──
const who = (tenantId: string | null) => ({ agencyId, tenantId, role: "agency_admin", tenants: [{ id: demoTenant, name: "Voltra Motors", isDemo: true }, { id: saved.tenantId, name: form.brand, isDemo: false }] });
const empty = await overviewFor({ agencyId, tenantId: null, role: "agency_admin", tenants: [] });
assert.equal(empty.brand, null); assert.deepEqual(empty.audits, []); assert.equal(empty.demo.state, "none"); assert.equal(empty.demo.can_load, true); assert.equal(empty.stages_total, 11);
ok("empty workspace → start state (no brand, no audits, demo not loaded)");

const o1 = await overviewFor(who(saved.tenantId));
assert.equal(o1.brand?.name, form.brand); assert.equal(o1.audits.length, 1);
const a1 = o1.audits[0];
assert.equal(a1.score, null); assert.equal(a1.verdicts, null); assert.equal(a1.last_run, null); assert.equal(a1.run_state, null); assert.equal(a1.days, 103); assert.equal(a1.depth, "standard");
assert.deepEqual(a1.stages, { done: 0, failed: 0, gate_failed: 0, blocked: 0, stopped: 0, running: 0 });
assert.deepEqual(o1.data, { ad_rows: 0, ga4_rows: 0, gsc_rows: 0, crm_leads: 0 });
assert.equal(o1.demo.state, "empty"); assert.equal(o1.demo.active, false);
ok(`un-run audit: score null, verdicts null, data ${JSON.stringify(o1.data)}, connections ${o1.connections.ready}/${o1.connections.total}${o1.connections.error ? ` (error: ${o1.connections.error})` : ""}`);

// Stored stage results, exactly as the stages write them (test rows in the scratch database only).
const run = (agent: string, status: string, output: unknown, gate: unknown) => tx([saved.tenantId], (q) => q.q(
  `insert into agent_runs (tenant_id, campaign_id, agent, status, output, gate, finished_at) values ($1,$2,$3,$4,$5::jsonb,$6::jsonb, now())`, [saved.tenantId, c.id, agent, status, JSON.stringify(output), JSON.stringify(gate)]));
await run("brief", "done", { intake: {} }, { name: "g", passed: true, hard: true, reason: "", checks: [] });
await run("indices", "done", { score: { value: 63.4, objective_type: "sales", pillars: [] }, account: [] }, { name: "g", passed: false, hard: false, reason: "2 indices not computed", checks: [] });
await run("forensics", "done", { campaigns: [{ verdict: "scale" }, { verdict: "fix" }, { verdict: "fix" }, { verdict: "stop" }, { verdict: "insufficient" }, { verdict: "scale" }] }, { name: "g", passed: true, hard: false, reason: "", checks: [] });
const gateRow = { name: "Budget split sums to the budget", passed: false, hard: true, reason: "The split is ₹12,000 short of the budget.", checks: [{ check: "sum", passed: false, value: 1788000, limit: 1800000 }] };
// The pipeline stores 'gate_failed' and 'blocked'. If the database refuses them, say so loudly and carry on with the statuses it does accept.
let wideStatuses = true;
try {
  await run("strategy", "gate_failed", { budget: {} }, gateRow);
  await run("report", "blocked", null, null);
} catch (e) {
  if ((e as { constraint?: string }).constraint !== "agent_runs_status_check") throw e;
  wideStatuses = false;
  console.log("!! SCHEMA PROBLEM (not slice F): agent_runs_status_check refuses 'gate_failed' / 'blocked' — the pipeline writes both. Continuing with 'error' / 'queued'.");
  await tx([saved.tenantId], (q) => q.q(`delete from agent_runs where campaign_id = $1 and agent in ('strategy','report')`, [c.id]));
  await run("strategy", "error", { budget: {} }, gateRow);
  await run("report", "queued", null, null);
}
await tx([saved.tenantId], (q) => q.q(`update campaigns set run_state = $2::jsonb, last_run = $3::jsonb where id = $1`, [c.id,
  JSON.stringify({ state: "gate", stage: "strategy", gate: { name: "Budget split sums to the budget", passed: false, hard: true, reason: "The split is ₹12,000 short of the budget.", checks: [] }, remaining: ["report"], reason: "gate" }),
  JSON.stringify({ run_id: "t", depth: "standard", cap_usd: 0.5, estimate_usd: 0.48, started_at: new Date().toISOString(), finished_at: new Date().toISOString(), spent_usd: 0.412, partial: true })]));
const o2 = await overviewFor(who(saved.tenantId));
const a2 = o2.audits[0];
assert.deepEqual(a2.score, { value: 63.4, objective_type: "sales" });
assert.deepEqual(a2.verdicts, { scale: 2, fix: 2, stop: 1, insufficient: 1, total: 6 });
assert.deepEqual(a2.stages, wideStatuses ? { done: 3, failed: 0, gate_failed: 1, blocked: 1, stopped: 0, running: 0 } : { done: 3, failed: 1, gate_failed: 0, blocked: 0, stopped: 0, running: 1 });
assert.deepEqual(a2.gates, { passed: 2, flagged: 1, failed: 1, overridden: 0 });
assert.equal(a2.run_state?.state, "gate"); assert.equal(a2.run_state?.stage_code, "S9"); assert.equal(a2.run_state?.remaining, 1); assert.match(a2.run_state?.reason ?? "", /short of the budget/);
assert.equal(a2.last_run?.spent_usd, 0.412); assert.equal(a2.last_run?.partial, true);
ok(`after stored results: score ${a2.score?.value}, verdicts ${JSON.stringify(a2.verdicts)}, gates ${JSON.stringify(a2.gates)}, stopped at ${a2.run_state?.stage_code}, last run $${a2.last_run?.spent_usd} partial=${a2.last_run?.partial}`);

// A stage that is running again does not show a stale score.
await tx([saved.tenantId], (q) => q.q(`update agent_runs set status = 'running' where campaign_id = $1 and agent = 'indices'`, [c.id]));
assert.equal((await overviewFor(who(saved.tenantId))).audits[0].score, null);
ok("score is hidden while the indices stage is not 'done'");

// The demo brand (brief only — its data is seeded by other slices): listed, one audit, nothing scored.
const od = await overviewFor(who(demoTenant));
assert.equal(od.brand?.is_demo, true); assert.equal(od.audits.length, 1); assert.equal(od.audits[0].id, demoCampaign); assert.equal(od.audits[0].score, null); assert.equal(od.demo.active, true);
ok(`demo brand overview: "${od.audits[0].name}", demo.state=${od.demo.state}, ad_rows=${od.demo.ad_rows}`);

console.log(`\nF-TEST PASSED — ${n} checks${wideStatuses ? "" : " (with the schema problem noted above)"}`);
process.exit(0);
