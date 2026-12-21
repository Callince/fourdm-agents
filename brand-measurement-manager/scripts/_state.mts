// Read-only look at every audit's stage state in the database BMM_DATA_DIR points at (use a COPY, never ./data of a running app).
import { sys } from "@/server/db";
if (!process.env.BMM_DATA_DIR) throw new Error("Set BMM_DATA_DIR to a copy");
for (const c of await sys<Record<string, unknown>>(`select c.id, c.name, c.brand, c.status, c.is_demo, to_char(c.start_date,'YYYY-MM-DD') s, to_char(c.end_date,'YYYY-MM-DD') e, c.objective_type, c.run_state, t.name tenant from campaigns c join tenants t on t.id = c.tenant_id order by c.created_at`)) {
  console.log(`\n== ${c.tenant} · ${c.name} · ${c.s}→${c.e} · ${c.objective_type} · status ${c.status} · demo ${c.is_demo}\n   run_state ${JSON.stringify(c.run_state)?.slice(0, 600)}`);
  for (const r of await sys<Record<string, unknown>>(`select agent, status, mode, ms, error, gate, length(coalesce(markdown,''))::int md, pg_column_size(output)::int out_bytes, to_char(finished_at,'HH24:MI:SS') fin, log from agent_runs where campaign_id = $1 order by started_at`, [c.id])) {
    const g = r.gate as { passed?: boolean; hard?: boolean; reason?: string } | null;
    console.log(` ${String(r.agent).padEnd(12)} ${String(r.status).padEnd(11)} ${String(r.mode ?? "").padEnd(6)} ${String(Math.round(Number(r.ms ?? 0) / 1000)).padStart(4)}s fin ${r.fin} doc ${r.md} out ${r.out_bytes}B gate ${g ? (g.passed ? "passed" : (g.hard ? "FAILED " : "flag ") + String(g.reason).slice(0, 400)) : "—"}${r.error ? "\n     ERROR " + String(r.error).slice(0, 500) : ""}`);
    if (process.env.LOG) for (const l of (r.log as { msg: string }[] ?? []).slice(-Number(process.env.LOG))) console.log("      ·", l.msg.slice(0, 300));
  }
  const n = (await sys<Record<string, number>>(`select (select count(*)::int from fact_daily where campaign_id = $1) fact_daily, (select count(*)::int from dim_entity where campaign_id = $1) dim, (select count(*)::int from index_values where campaign_id = $1) index_values, (select count(*)::int from cells where campaign_id = $1) cells`, [c.id]))[0];
  console.log("   rows:", JSON.stringify(n));
}
process.exit(0);
