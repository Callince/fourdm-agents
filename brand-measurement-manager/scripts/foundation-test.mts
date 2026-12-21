// Foundation smoke test: the demo brand is seeded and the three-stage data pipeline (brief → ingest → features) is run
// through the real entry point (startBuild) against a scratch database. No model, no provider, no network.
//   BMM_DATA_DIR=$(mktemp -d) BMM_LLM=off BMM_PROVIDERS=off BMM_AUTO_PULL=off BMM_SCHEDULER=off node --conditions=react-server --import tsx scripts/foundation-test.mts
import { fixture } from "./_fixture.mts";
import { sys, tx } from "@/server/db";
import { AGENT_META, AGENT_ORDER } from "@/server/agents/types";
import { isBuilding, startBuild } from "@/server/agents/pipeline";

let failed = 0;
const ok = (cond: unknown, what: string, detail = "") => { if (!cond) failed++; console.log(`${cond ? "  ok  " : " FAIL "} ${what}${detail ? ` — ${detail}` : ""}`); };

const { tenantId, campaignId } = await fixture();

// 1. the registry is the three stages, in order, with the codes and dependencies the contract states
ok(AGENT_ORDER.join(",") === "brief,ingest,features", "AGENT_ORDER is brief → ingest → features", AGENT_ORDER.join(" → "));
ok(AGENT_ORDER.map((a) => AGENT_META[a].code).join(",") === "S0,S1,S2" && AGENT_META.brief.deps.length === 0 && AGENT_META.ingest.deps.join() === "brief" && AGENT_META.features.deps.join() === "ingest", "codes S0–S2 and the dependency chain");

// 2. demo seeding fills the first-party tables
let t0 = Date.now();
const seed = await (await import("@/server/connect/demo")).seedDemo(tenantId, campaignId);
ok(seed.counts.ad_rows > 0 && seed.counts.ga4_rows > 0 && seed.counts.gsc_rows > 0, "seedDemo loads the demo brand", `${seed.from} → ${seed.to} · ${Object.entries(seed.counts).map(([k, v]) => `${k} ${v}`).join(", ")} · ${((Date.now() - t0) / 1000).toFixed(1)} s`);

// 3. the pipeline, through its real entry point
t0 = Date.now();
const started = await startBuild(tenantId, campaignId);
ok(started.started && started.agents?.join(",") === "brief,ingest,features", "startBuild queues the three stages", started.started ? `plan $${started.plan?.total_usd} under a $${started.plan?.cap_usd} cap` : String(started.reason));
while (isBuilding(campaignId)) {
  if (Date.now() - t0 > 15 * 60_000) { ok(false, "the run finishes within 15 minutes"); break; }
  await new Promise((r) => setTimeout(r, 500));
}
const runs = await tx([tenantId], (q) => q.q<{ agent: string; status: string; mode: string | null; error: string | null; ms: number | null; gate: { passed: boolean; hard: boolean; reason: string } | null }>(
  `select agent, status, mode, error, ms, gate from agent_runs where campaign_id = $1`, [campaignId]));
for (const a of AGENT_ORDER) {
  const r = runs.find((x) => x.agent === a);
  ok(r?.status === "done" && r.mode === "rules", `${AGENT_META[a].code} ${a} finished without a model`, r ? `${r.status} · ${((r.ms ?? 0) / 1000).toFixed(1)} s · gate ${r.gate?.passed ? "passed" : `${r.gate?.hard ? "FAILED" : "flag"}: ${r.gate?.reason?.slice(0, 160)}`}${r.error ? ` · ${r.error.slice(0, 200)}` : ""}` : "no run row");
}
ok(runs.length === AGENT_ORDER.length, "no other stage ran", runs.map((r) => r.agent).join(", "));
const st = (await sys<{ status: string; run_state: unknown }>(`select status, run_state from campaigns where id = $1`, [campaignId]))[0];
ok(st.status === "built" && st.run_state == null, "the brief is marked built, with nothing left to resume", `status ${st.status}`);

// 4. the tables the measurement modules read
const n = (await tx([tenantId], (q) => q.one<Record<string, number>>(
  `select (select count(*)::int from ad_rows where tenant_id = $1) ad_rows, (select count(*)::int from ga4_rows where tenant_id = $1) ga4_rows, (select count(*)::int from gsc_rows where tenant_id = $1) gsc_rows,
          (select count(*)::int from dim_entity where campaign_id = $2) dim_entity, (select count(*)::int from fact_daily where campaign_id = $2) fact_daily, (select count(*)::int from fact_ga4_daily where campaign_id = $2) fact_ga4_daily,
          (select count(*)::int from cells where campaign_id = $2) cells`, [tenantId, campaignId])))!;
for (const t of ["ad_rows", "ga4_rows", "gsc_rows", "dim_entity", "fact_daily", "fact_ga4_daily"]) ok(n[t] > 0, `${t} has rows for the demo brief`, String(n[t]));
const stages = await tx([tenantId], (q) => q.q<{ stage: string; n: number }>(`select stage, count(*)::int n from cells where campaign_id = $1 group by 1 order by 1`, [campaignId]));
ok(stages.map((s) => s.stage).join(",") === "S0,S1,S2", "the numbers register holds cells of S0, S1 and S2 only", stages.map((s) => `${s.stage} ${s.n}`).join(", "));
const dims = await tx([tenantId], (q) => q.q<{ level: string; n: number; staged: number }>(`select level, count(*)::int n, count(*) filter (where funnel_stage <> '')::int staged from dim_entity where campaign_id = $1 group by 1 order by 1`, [campaignId]));
ok(dims.some((d) => d.level === "campaign" && d.staged > 0), "campaigns carry a funnel stage", dims.map((d) => `${d.level} ${d.n} (${d.staged} with a stage)`).join(", "));

console.log(failed ? `\n${failed} check(s) FAILED` : `\nAll checks passed in ${((Date.now() - t0) / 1000).toFixed(1)} s (pipeline)`);
process.exit(failed ? 1 : 0);
