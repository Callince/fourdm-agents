// The whole audit on the demo brand, in a scratch database, with models and paid services off.
//   PAM_DATA_DIR=$(mktemp -d) PAM_LLM=off PAM_PROVIDERS=off PAM_AUTO_PULL=off PAM_SCHEDULER=off node --conditions=react-server --import tsx scripts/full-run-test.mts
import assert from "node:assert/strict";
import { fixture } from "./_fixture.mts";
import { tx } from "@/server/db";
import { seedDemo } from "@/server/demo";
import { AGENT_META, AGENT_ORDER } from "@/server/agents/types";
import { controlBuild, isBuilding, startBuild } from "@/server/agents/pipeline";
import { getCells, fillCells } from "@/server/cells";

const t0 = Date.now();
const { agencyId, tenantId, campaignId } = await fixture();
await seedDemo(agencyId);
console.log(`demo seeded in ${((Date.now() - t0) / 1000).toFixed(1)}s`);
const counts = await tx([tenantId], (q) => q.one<Record<string, number>>(
  `select (select count(*)::int from ad_rows) ad_rows, (select count(*)::int from ga4_rows) ga4_rows, (select count(*)::int from gsc_rows) gsc_rows, (select count(*)::int from crm_leads) crm_leads,
          (select count(*)::int from market_ads) market_ads, (select count(*)::int from algo_rules) algo_rules, (select count(*)::int from category_benchmarks) category_benchmarks`));
console.log("rows:", JSON.stringify(counts));

const t1 = Date.now();
const r = await startBuild(tenantId, campaignId);
assert.ok(r.started, "the run did not start");
console.log(`plan: ${r.plan!.depth} · estimate $${r.plan!.total_usd} of $${r.plan!.cap_usd} cap`);
let overrides = 0;
for (;;) {
  await new Promise((res) => setTimeout(res, 1000));
  if (isBuilding(campaignId)) {
    if (Date.now() - t1 > 15 * 60_000) throw new Error("the run did not finish in 15 minutes");
    continue;
  }
  const st = await tx([tenantId], (q) => q.one<{ run_state: { state?: string; stage?: string; gate?: { reason?: string } } | null }>(`select run_state from campaigns where id = $1`, [campaignId]));
  if (st?.run_state?.state === "gate" && process.env.OVERRIDE_GATES === "1" && overrides < 5) {
    overrides++;
    console.log(`GATE at ${st.run_state.stage}: ${st.run_state.gate?.reason} — overriding to see the rest`);
    await controlBuild(tenantId, campaignId, "override", "test");
    continue;
  }
  break;
}
const secs = (Date.now() - t1) / 1000;
type Row = { agent: string; status: string; mode: string | null; ms: number | null; error: string | null; gate: { passed?: boolean; hard?: boolean; reason?: string; name?: string } | null; md: number; keys: string[] | null };
const runs = await tx([tenantId], (q) => q.q<Row>(
  `select agent, status, mode, ms, error, gate, length(coalesce(markdown,''))::int md, (select array_agg(k) from jsonb_object_keys(coalesce(output,'{}'::jsonb)) k) keys from agent_runs where campaign_id = $1`, [campaignId]));
const by = new Map(runs.map((x) => [x.agent, x]));
let bad = 0;
for (const a of AGENT_ORDER) {
  const x = by.get(a);
  const ok = x?.status === "done";
  if (!ok) bad++;
  const gate = x?.gate ? (x.gate.passed ? "passed" : x.gate.hard ? "FAILED" : "flag") : "—";
  console.log(`${ok ? "✓" : "✗"} ${AGENT_META[a].code.padEnd(3)} ${a.padEnd(12)} ${(x?.status ?? "missing").padEnd(11)} ${String(x?.mode ?? "").padEnd(5)} ${((x?.ms ?? 0) / 1000).toFixed(1).padStart(6)}s  doc ${String(x?.md ?? 0).padStart(5)}  gate ${gate}${x?.gate && !x.gate.passed ? ` (${x.gate.reason})` : ""}${x?.error ? `  ERROR ${x.error}` : ""}${x?.keys?.includes("stub") ? "  [STUB]" : ""}`);
}
const cells = await getCells(tenantId, campaignId);
const map = new Map(cells.map((c) => [c.cell_id, c]));
let missing = 0;
for (const x of await tx([tenantId], (q) => q.q<{ agent: string; markdown: string | null }>(`select agent, markdown from agent_runs where campaign_id = $1`, [campaignId]))) {
  const f = fillCells(x.markdown ?? "", map);
  if (f.missing.length) {
    missing += f.missing.length;
    console.log(`  ${x.agent}: ${f.missing.length} token(s) with no registered cell, e.g. ${f.missing.slice(0, 3).join(", ")}`);
  }
}
const c = await tx([tenantId], (q) => q.one<{ status: string; last_run: Record<string, unknown> }>(`select status, last_run from campaigns where id = $1`, [campaignId]));
console.log(`cells registered: ${cells.length} · unknown tokens: ${missing} · audit status: ${c?.status} · spent $${c?.last_run?.spent_usd} · partial ${c?.last_run?.partial}`);
const exp = await tx([tenantId], (q) => q.q<{ kind: string; filename: string; size: number }>(`select kind, filename, size from exports where campaign_id = $1`, [campaignId]));
console.log("exports:", exp.map((e) => `${e.kind} ${e.filename} ${(e.size / 1024).toFixed(0)}KB`).join(" | ") || "none");
console.log(`run finished in ${secs.toFixed(1)}s — ${bad ? `${bad} stage(s) NOT done` : "all 11 stages done"}`);
process.exit(bad ? 1 : 0);
