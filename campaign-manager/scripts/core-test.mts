// Core pipeline test (objective → algorithms → architect → .xlsx) on a scratch DB, no model:
//   PCM_DATA_DIR=$(mktemp -d) PCM_LLM=off node --conditions=react-server --import tsx scripts/core-test.mts
import assert from "node:assert/strict";
import fs from "node:fs";
import { fixture } from "./_fixture.mts";
import { tx } from "@/server/db";
import { runAgent } from "@/server/agents/pipeline";
import { getCampaign } from "@/server/campaigns";
import { exportPlan, planItems } from "@/server/plan";
import { statedTargets } from "@/server/agents/objective";
import { suggestMediums } from "@/server/brief";

const f = await fixture();
const c = await getCampaign(f.tenantId, f.campaignId);
const st = statedTargets(c.objective);
console.log("stated targets:", JSON.stringify(st));
assert.equal(st.find((t) => t.unit === "count")?.value, 6000);
assert.equal(st.find((t) => /CPL/.test(t.metric))?.value, 750);
assert.ok(st.some((t) => t.unit === "%" && t.value === 25));

const s = await suggestMediums(f.tenantId, f.campaignId);
assert.equal(s.source, "catalogue");
console.log("medium suggestions:", s.source, s.groups.length, "groups —", s.note);

for (const a of ["objective", "algorithms", "architect"] as const) {
  const ok = await runAgent(f.tenantId, f.campaignId, a);
  const r = await tx([f.tenantId], (q) => q.one<{ status: string; mode: string; markdown: string; error: string | null; output: Record<string, unknown> }>(`select status, mode, markdown, error, output from agent_runs where campaign_id = $1 and agent = $2`, [f.campaignId, a]));
  console.log(a, ok, r?.status, r?.mode, r?.markdown.length, "chars", r?.error ?? "");
  assert.equal(r?.status, "done");
}
const items = await planItems(f.tenantId, f.campaignId);
const total = items.reduce((x, i) => x + i.budget, 0);
console.log("plan:", items.length, "lines, total", total, "budget", c.budget.total);
assert.equal(total, c.budget.total, "plan must sum exactly to the budget");
for (const i of items) assert.equal(i.monthly.reduce((x, m) => x + m.amount, 0), i.budget, "monthly phasing must sum to the line budget");
assert.ok(items.some((i) => i.is_retargeting));
const x = await exportPlan(f.tenantId, c);
fs.writeFileSync("/tmp/pcm-core-test.xlsx", x.bytes);
console.log("xlsx:", x.filename, x.bytes.length, "bytes");
assert.ok(x.bytes.length > 5000);
console.log("\nCORE OK");
process.exit(0);
