// Phase 4 end-to-end check: runs the propensity training, scoring and archetype refit against a
// seeded database and prints what each gate decided. Proves the SQL executes and the gates behave;
// it does not assert a model ships, because that depends on the tenant having real conversions.
//   AUDIENCE_DATA_DIR=<copy> AUDIENCE_SCHEDULER=off node --conditions=react-server --import tsx scripts/experience-phase4-check.mts
import { sys } from "../src/server/db";
import { propensityDistribution, propensityStatus, scoreSessions, trainPropensity } from "../src/server/behaviour/propensity";
import { latestArchetypes, refitArchetypes } from "../src/server/behaviour/archetypes";
import { gatherPatterns, summarisePatterns } from "../src/server/behaviour/patterns";
import { attachBehaviourToLead } from "../src/server/behaviour/lead-link";

if (!process.env.AUDIENCE_DATA_DIR) throw new Error("Point AUDIENCE_DATA_DIR at a COPY of a seeded database");

const tenants = await sys<{ id: string; name: string; n: number }>(
  `select t.id, t.name, count(s.session_id)::int n
     from tenants t left join bx_sessions s on s.tenant_id = t.id
    group by 1, 2 having count(s.session_id) > 0 order by 3 desc`,
);
if (!tenants.length) {
  console.log("No brand has behaviour sessions. Seed one first: scripts/experience-seed-check.mts");
  process.exit(0);
}

for (const t of tenants) {
  console.log(`\n=== ${t.name} — ${t.n} sessions ===`);

  console.log("\n-- propensity --");
  const models = await trainPropensity(t.id, { days: 365, includeSynthetic: true });
  for (const m of models) {
    const verdict = m.passed ? "SHIPS" : "held back";
    if (m.k === 10) console.log(`  [${m.kind}]`);
    const metrics = m.auc === null ? "" : ` AUC ${m.auc.toFixed(3)}, Brier ${m.brier?.toFixed(4)} vs base ${m.brierBase?.toFixed(4)},`;
    console.log(`  k=${m.k}: ${verdict} —${metrics} ${m.nTrain} train / ${m.nTest} holdout, ${m.nConversions} conversions`);
    if (m.reason) console.log(`         reason: ${m.reason}`);
    if (m.passed && m.importance.length) console.log(`         top features: ${m.importance.slice(0, 4).map((f) => `${f.feature} ${(f.gain * 100).toFixed(0)}%`).join(", ")}`);
  }
  for (const kind of ["propensity", "propensity_preform"] as const) {
    const scored = await scoreSessions(t.id, { days: 365, includeSynthetic: true, kind });
    console.log(`  ${kind}: scored ${scored.scored}${scored.k ? ` at k=${scored.k}` : " (no model passed its gate)"}`);
    const dist = await propensityDistribution(t.id, 365, kind);
    if (dist) console.log(`    distribution: ${dist.buckets.map((b) => `${b.from.toFixed(1)}: ${b.sessions}`).join("  ")}`);
  }
  const status = await propensityStatus(t.id);
  console.log(`  status reads back ${status.models.length} model row(s)`);

  console.log("\n-- archetypes --");
  const run = await refitArchetypes(t.id, { days: 365, includeSynthetic: true });
  console.log(`  run ${run.runId ?? "(not stored)"}: ${run.nClusters} clusters, ${run.nNoise}/${run.nSessions} noise, eps ${run.eps?.toFixed(3) ?? "—"}`);
  console.log(`  ARI ${run.ari === null ? "— (no previous run)" : run.ari.toFixed(3)}, silhouette ${run.silhouette?.toFixed(3) ?? "—"} → ${run.stable ? "shown" : "HELD BACK"}`);
  if (run.reason) console.log(`  reason: ${run.reason}`);
  for (const c of run.clusters)
    console.log(`    cluster ${c.label}: ${c.nSessions} sessions, CR ${c.convRate === null ? "—" : (c.convRate * 100).toFixed(1) + "%"}, EQI ${c.eqiMedian?.toFixed(0) ?? "—"}`);

  // A second refit exercises the ARI comparison path, which the first run cannot.
  const again = await refitArchetypes(t.id, { days: 365, includeSynthetic: true });
  console.log(`  second refit: ARI ${again.ari === null ? "—" : again.ari.toFixed(3)} → ${again.stable ? "shown" : "held back"}${again.reason ? ` (${again.reason})` : ""}`);
  const latest = await latestArchetypes(t.id);
  console.log(`  latest reads back run ${latest?.runId} with ${latest?.clusters.length ?? 0} cluster(s)`);

  console.log("\n-- patterns --");
  const f = { days: 365, channel: "all" as const, device: "all" as const, includeSynthetic: true };
  const pats = await gatherPatterns(t.id, f);
  console.log(`  ${pats.length} pattern(s) with ${30}+ supporting sessions`);
  for (const p of pats.slice(0, 6)) console.log(`    [${p.kind}] ${p.label} — ${p.sessions} sessions → ${p.link.tab}${p.link.path ? " " + p.link.path : ""}`);
  const sum = await summarisePatterns(t.id, f);
  console.log(`  narrative: ${sum.narrative ? "yes" : "no"}; claims kept ${sum.claims.length}, dropped ${sum.dropped}${sum.model ? `; model ${sum.model}` : ""}`);
  if (sum.note) console.log(`  note: ${sum.note}`);

  console.log("\n-- lead join --");
  const lead = await sys<{ id: string }>(
    `select l.id from leads l join bx_sessions s on s.tenant_id = l.tenant_id and s.lead_id = l.id where l.tenant_id = $1 limit 1`,
    [t.id],
  );
  if (!lead.length) console.log("  no lead is linked to a behaviour session in this seed");
  else {
    const r = await attachBehaviourToLead(t.id, lead[0].id);
    console.log(`  lead ${lead[0].id.slice(0, 8)}: ${r.attached ? `EQI ${r.eqi?.toFixed?.(0) ?? r.eqi}, pre-form propensity ${r.propensity === null ? "none (no model)" : r.propensity?.toFixed(3)} at k=${r.k}` : `not attached — ${r.reason}`}`);
  }
}

console.log("\nDone.");
process.exit(0);
