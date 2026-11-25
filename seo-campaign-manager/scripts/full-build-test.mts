// End-to-end: seed the demo brand, run all 22 agents through the real pipeline, report each agent's status.
//   SCM_DATA_DIR=$(mktemp -d) SCM_LLM=off SCM_PROVIDERS=off SCM_AUTO_PULL=off SCM_SCHEDULER=off node --conditions=react-server --import tsx scripts/full-build-test.mts
import { fixture } from "./_fixture.mts";
import { tx } from "@/server/db";
import { seedDemo } from "@/server/demo";
import { isBuilding, startBuild } from "@/server/agents/pipeline";
import { AGENT_ORDER } from "@/server/agents/types";

const t0 = Date.now();
const { agencyId, tenantId, campaignId } = await fixture();
await seedDemo(agencyId);
const counts = await tx([tenantId], (q) => q.one<Record<string, number>>(
  `select (select count(*)::int from gsc_rows) gsc, (select count(*)::int from ga4_rows) ga4, (select count(*)::int from ga4_pages) ga4_pages, (select count(*)::int from ga4_paths) ga4_paths,
          (select count(*)::int from kw_metrics) kw_metrics, (select count(*)::int from domain_keywords) domain_keywords, (select count(*)::int from rank_history) rank_history,
          (select count(*)::int from crawl_pages) crawl_pages, (select count(*)::int from backlinks) backlinks, (select count(*)::int from ai_probes) ai_probes, (select count(*)::int from local_rows) local_rows`));
console.log(`seeded in ${((Date.now() - t0) / 1000).toFixed(1)}s`, counts);

const t1 = Date.now();
console.log(await startBuild(tenantId, campaignId));
while (isBuilding(campaignId)) await new Promise((r) => setTimeout(r, 1000));
const runs = await tx([tenantId], (q) => q.q<{ agent: string; status: string; mode: string | null; ms: number | null; error: string | null; kb: number; words: number; actions: number; evidence: number }>(
  `select agent, status, mode, ms, error, coalesce(length(output::text),0)/1024 kb, coalesce(array_length(regexp_split_to_array(coalesce(markdown,''), '\\s+'),1),0) words,
          coalesce(jsonb_array_length(case when jsonb_typeof(output->'actions') = 'array' then output->'actions' else '[]'::jsonb end),0) actions,
          coalesce(jsonb_array_length(case when jsonb_typeof(output->'evidence') = 'array' then output->'evidence' else '[]'::jsonb end),0) evidence
     from agent_runs where campaign_id = $1`, [campaignId]));
const by = new Map(runs.map((r) => [r.agent, r]));
let bad = 0;
for (const a of AGENT_ORDER) {
  const r = by.get(a);
  if (!r || (r.status !== "done" && r.status !== "skipped")) bad++;
  console.log(`${a.padEnd(14)} ${(r?.status ?? "missing").padEnd(8)} ${(r?.mode ?? "").padEnd(6)} ${String(r?.ms ?? "").padStart(7)}ms ${String(r?.kb ?? 0).padStart(4)}KB ${String(r?.words ?? 0).padStart(5)}w ${String(r?.actions ?? 0).padStart(3)} actions ${String(r?.evidence ?? 0).padStart(3)} evidence ${r?.error ? "ERROR: " + r.error.slice(0, 200) : ""}`);
}
const after = await tx([tenantId], (q) => q.one<Record<string, number>>(
  `select (select count(*)::int from tracked_keywords) tracked, (select count(*)::int from work_items) work_items, (select count(*)::int from tracking_snapshots) snapshots, (select count(*)::int from ml_models) models, (select count(*)::int from alerts) alerts`));
console.log(`build ${((Date.now() - t1) / 1000).toFixed(1)}s`, after, bad ? `— ${bad} agent(s) NOT done` : "— all agents done");
process.exit(bad ? 1 : 0);
