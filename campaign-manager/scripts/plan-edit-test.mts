// Budget edits on the media plan: every derivative must follow the edited figure. Scratch DB, no model.
//   PCM_DATA_DIR=<scratch dir> PCM_LLM=off node --conditions=react-server --import tsx scripts/plan-edit-test.mts
import assert from "node:assert/strict";
import { fixture } from "./_fixture.mts";
import { tx } from "@/server/db";
import { runAgent } from "@/server/agents/pipeline";
import { getCampaign } from "@/server/campaigns";
import { exportPlan, planItems } from "@/server/plan";
import { moveBudget, planReference, resetBudgets, roundSplit, setLineBudget, summarise } from "@/server/plan-edit";
import { seedDemo as seedAds } from "@/server/pastdata/demo";

let n = 0;
const ok = (m: string) => { n++; console.log("  ✓", m); };
const f = await fixture();
await seedAds(f.tenantId, f.campaignId);
for (const a of ["past", "objective", "budget", "algorithms", "benchmarks", "architect"] as const) await runAgent(f.tenantId, f.campaignId, a);
const c = await getCampaign(f.tenantId, f.campaignId);
const T = c.budget.total;
const sum = (xs: { budget: number }[]) => xs.reduce((s, i) => s + i.budget, 0);
const check = (items: Awaited<ReturnType<typeof planItems>>, label: string) => {
  const total = sum(items);
  for (const i of items) {
    assert.ok(Math.abs(i.share - (total ? i.budget / total : 0)) < 1e-9, `${label}: share of ${i.campaign_name}`);
    assert.equal(i.monthly.reduce((s, m) => s + m.amount, 0), i.budget, `${label}: phasing of ${i.campaign_name} sums to its budget`);
    if (i.cpm) assert.equal(i.est_impressions, Math.round((i.budget / i.cpm) * 1000), `${label}: impressions of ${i.campaign_name}`);
    if (i.cpc) assert.equal(i.est_clicks, Math.round(i.budget / i.cpc), `${label}: clicks of ${i.campaign_name}`);
    if (i.est_leads != null) assert.equal(i.est_leads, Math.round(i.budget / i.cpl!), `${label}: leads of ${i.campaign_name}`);
  }
  assert.ok(Math.abs(items.reduce((s, i) => s + i.share, 0) - 1) < 1e-9, `${label}: shares sum to 1`);
};

const before = await planItems(f.tenantId, f.campaignId);
assert.equal(sum(before), T);
check(before, "architect");
ok(`architect plan: ${before.length} lines totalling ${T}, all derivatives consistent`);
assert.ok(before.some((i) => i.est_leads != null), "the fixture must have lead lines to test");

// 1 — keep the total fixed: one line up, the others rebalance
const a = before.find((i) => i.est_leads != null)!;
const up = Math.round(a.budget * 1.5 / 100) * 100;
await setLineBudget(f.tenantId, c, a.id, up, "keep_total");
let now = await planItems(f.tenantId, f.campaignId);
assert.equal(now.find((i) => i.id === a.id)!.budget, up);
assert.equal(sum(now), T, "total unchanged when the total is fixed");
check(now, "keep_total");
assert.ok(now.filter((i) => i.id !== a.id).every((i) => i.budget <= before.find((b) => b.id === i.id)!.budget), "other lines only went down");
assert.ok(now.every((i) => (i.base_budget != null) === (i.budget !== before.find((b) => b.id === i.id)!.budget)), "every changed line remembers the architect's figure");
assert.equal(now.find((i) => i.id === a.id)!.base_budget, a.budget);
ok(`fixed total: line ${a.budget} → ${up}, others rebalanced, total still ${T}, leads ${a.est_leads} → ${now.find((i) => i.id === a.id)!.est_leads}`);

// the architect's stored output follows
const out = (await tx([f.tenantId], (q) => q.one<{ output: { totals: { budget: number; est_leads: number }; line_items: { campaign_name: string; budget: number }[]; budgets_edited_by_user: boolean } }>(`select output from agent_runs where campaign_id = $1 and agent = 'architect'`, [f.campaignId])))!.output;
const s1 = summarise(now, { value: 6000, name: "leads" }, T);
assert.equal(out.totals.budget, T);
assert.equal(Math.round(out.totals.est_leads), Math.round(s1.totals.est_leads!));
assert.equal(out.line_items.find((l) => l.campaign_name === a.campaign_name)!.budget, up);
assert.equal(out.budgets_edited_by_user, true);
ok("the builder's architect view (stored output) matches the edited plan");

// 2 — free total: only this line moves, the total grows
const b = now.find((i) => i.id !== a.id)!;
await setLineBudget(f.tenantId, c, b.id, b.budget + 250000, "free");
let free = await planItems(f.tenantId, f.campaignId);
assert.equal(sum(free), T + 250000);
assert.ok(free.filter((i) => i.id !== b.id).every((i) => i.budget === now.find((x) => x.id === i.id)!.budget), "no other line moved");
check(free, "free");
const s2 = summarise(free, { value: 6000, name: "leads" }, T);
assert.equal(s2.totals.vs_brief, 250000);
ok(`free total: only one line changed; plan is now ${sum(free)} (${s2.totals.vs_brief} over the brief); shares re-based`);

// 3 — the .xlsx carries the edited figures
const x = await exportPlan(f.tenantId, c);
assert.ok(x.bytes.length > 5000);
ok(`.xlsx exports after edits (${x.bytes.length} bytes)`);

// 4 — guards
await assert.rejects(() => setLineBudget(f.tenantId, c, a.id, T * 3, "keep_total"), /more than the whole plan/);
await assert.rejects(() => setLineBudget(f.tenantId, c, a.id, -5, "free"), /zero or more/);
await assert.rejects(() => setLineBudget(f.tenantId, c, "00000000-0000-0000-0000-000000000000", 100, "free"), /not found/);
ok("guards: over the plan total, negative, unknown line");

// 5 — a line can go to zero and come back
await setLineBudget(f.tenantId, c, b.id, 0, "free");
let z = await planItems(f.tenantId, f.campaignId);
assert.equal(z.find((i) => i.id === b.id)!.budget, 0);
assert.equal(z.find((i) => i.id === b.id)!.est_clicks ?? 0, 0);
check(z, "zero");
ok("a line set to zero: its projections are zero, the rest hold");

// 6 — undo one line, then everything
await resetBudgets(f.tenantId, c, b.id);
z = await planItems(f.tenantId, f.campaignId);
assert.equal(z.find((i) => i.id === b.id)!.budget, before.find((i) => i.id === b.id)!.budget);
assert.equal(z.find((i) => i.id === b.id)!.base_budget, null);
ok("undo on one line restores the architect's figure");
const r = await resetBudgets(f.tenantId, c);
const back = await planItems(f.tenantId, f.campaignId);
for (const i of back) assert.equal(i.budget, before.find((x) => x.id === i.id)!.budget, `reset ${i.campaign_name}`);
assert.ok(back.every((i) => i.base_budget == null));
assert.equal(sum(back), T);
check(back, "reset");
for (const i of back) assert.equal(i.est_leads, before.find((x) => x.id === i.id)!.est_leads);
ok(`undo all (${r.reset} lines): identical to the architect's plan again`);

// 7 — move money where the user says: line → line, line → holder, holder → line
{
  const [x, y, w] = back;
  const held = (items: typeof back) => planReference(items, T) - sum(items);
  await moveBudget(f.tenantId, c, x.id, y.id, 500000 > x.budget ? Math.floor(x.budget / 2) : 500000);
  const amt = 500000 > x.budget ? Math.floor(x.budget / 2) : 500000;
  let m = await planItems(f.tenantId, f.campaignId);
  assert.equal(m.find((i) => i.id === x.id)!.budget, x.budget - amt);
  assert.equal(m.find((i) => i.id === y.id)!.budget, y.budget + amt);
  assert.ok(m.filter((i) => i.id !== x.id && i.id !== y.id).every((i) => i.budget === back.find((b) => b.id === i.id)!.budget && i.base_budget == null), "no third line moved");
  assert.equal(sum(m), T);
  assert.equal(held(m), 0);
  check(m, "move");
  ok(`move ${amt} line → line: only those two lines changed, total still ${T}`);

  await moveBudget(f.tenantId, c, w.id, null, 100000 > w.budget ? w.budget : 100000);
  const h = 100000 > w.budget ? w.budget : 100000;
  m = await planItems(f.tenantId, f.campaignId);
  assert.equal(held(m), h, "money taken off a line is held, not spread");
  assert.equal(sum(m), T - h);
  check(m, "hold");
  await assert.rejects(() => moveBudget(f.tenantId, c, null, y.id, h + 1), /not that much unallocated/);
  await moveBudget(f.tenantId, c, null, y.id, h);
  m = await planItems(f.tenantId, f.campaignId);
  assert.equal(held(m), 0);
  assert.equal(m.find((i) => i.id === y.id)!.budget, y.budget + amt + h);
  assert.equal(sum(m), T);
  check(m, "place");
  ok(`holder: ${h} taken off a line is held, then placed on the line the user chose; total back to ${T}`);

  await assert.rejects(() => moveBudget(f.tenantId, c, x.id, y.id, T * 5), /does not have that much/);
  await assert.rejects(() => moveBudget(f.tenantId, c, x.id, x.id, 10), /two different/);
  await assert.rejects(() => moveBudget(f.tenantId, c, x.id, y.id, 0), /above zero/);
  ok("move guards: more than the line holds, same line, zero");
  await resetBudgets(f.tenantId, c);
  const again = await planItems(f.tenantId, f.campaignId);
  for (const i of again) assert.equal(i.budget, before.find((b) => b.id === i.id)!.budget);
}

// 8 — rounding helper
assert.deepEqual(roundSplit(1000, [1, 1, 1]).reduce((s, v) => s + v, 0), 1000);
assert.deepEqual(roundSplit(0, [1, 2]), [0, 0]);
assert.equal(roundSplit(999, [3, 1], 1).reduce((s, v) => s + v, 0), 999);
ok("roundSplit always sums exactly");

console.log(`\nPLAN EDIT OK — ${n} checks`);
process.exit(0);
