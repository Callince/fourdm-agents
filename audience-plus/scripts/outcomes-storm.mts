/** Measures how many scoring-model versions one bulk import creates (recordOutcome retrains per row). */
import { sys, tx } from "@/server/db";
import { ingestOutcomes } from "@/server/outcomes/match";
const tid = (await sys<{ id: string }>("select id from tenants"))[0].id;
const d = (await sys<{ id: string }>("select id from dealers where tenant_id = $1 and active limit 1", [tid]))[0].id;
const ids: string[] = [];
for (let i = 0; i < 60; i++) {
  const r = await tx([tid], (q) => q.one<{ id: string }>(`insert into leads (tenant_id, name, city, source, status, dealer_id, created_at) values ($1,'Bulk','Pune','web_form','contacted',$2, now() - interval '25 days') returning id`, [tid, d]));
  ids.push(r!.id);
}
const v0 = (await sys<{ n: number }>("select count(*)::int n from scoring_models where tenant_id = $1", [tid]))[0].n;
const t0 = Date.now();
const r = await ingestOutcomes(tid, ids.map((id, i) => ({ external_id: `bulk-${i}`, lead_id: id, status: i % 2 ? "won" : "lost", price: 125000 })), { source: "csv", actor: "csv:test" });
console.log("summary", r.summary, `${Date.now() - t0}ms`);
await new Promise((res) => setTimeout(res, 15000));
const v1 = await sys<{ version: number; trained_on: number }>("select version, trained_on from scoring_models where tenant_id = $1 order by version", [tid]);
console.log(`model versions before ${v0}, after ${v1.length}:`, v1.map((v) => `v${v.version}/${v.trained_on}`).join(" "));
process.exit(0);
