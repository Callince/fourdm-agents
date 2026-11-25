// End-to-end without spend: a two-brand group brief, all 16 agents through the real pipeline (real, polite crawls of
// two public sites; no model, no paid tool), then every export. Reports each agent's status.
//   SB_DATA_DIR=$(mktemp -d) SB_LLM=off SB_PROVIDERS=off SB_SCHEDULER=off node --conditions=react-server --import tsx scripts/full-build-test.mts
import { fixture } from "./_fixture.mts";
import { tx } from "@/server/db";
import { isBuilding, startBuild } from "@/server/agents/pipeline";
import { AGENT_ORDER } from "@/server/agents/types";
import { getCampaign } from "@/server/campaigns";
import { exportReport, REPORTS, type ReportKey } from "@/server/reports";
import { algoState } from "@/server/algo";

const { tenantId, campaignId, campaign } = await fixture({
  is_group: true, group_name: "Test Web Frameworks Group", category: "web frameworks", geography: "India — Chennai, Bengaluru", languages: "English",
  brands: [{ name: "Django", url: "djangoproject.com", category: "Python web framework", products: "framework", socials: { x: "@djangoproject" } }, { name: "Flask", url: "flask.palletsprojects.com" }],
  competitors: [{ name: "Ruby on Rails", url: "rubyonrails.org", tier: "global" }, { name: "fastapi.tiangolo.com", tier: "national", for_brand: "Flask" }],
  objective: "Test run", find_competitors: true,
});
console.log(`brief: ${campaign.brand} · group=${campaign.is_group} · brands=${campaign.brands.map((b) => `${b.name}<${b.url}>`).join(", ")} · competitors=${campaign.competitors.map((c) => `${c.name}[${c.tier}${c.for_brand ? "→" + c.for_brand : ""}]`).join(", ")} · period ${campaign.start_date}..${campaign.end_date} · disciplines=${campaign.disciplines.length}`);
const t1 = Date.now();
console.log(await startBuild(tenantId, campaignId));
while (isBuilding(campaignId)) await new Promise((r) => setTimeout(r, 1000));
const runs = await tx([tenantId], (q) => q.q<{ agent: string; status: string; mode: string | null; ms: number | null; error: string | null; kb: number; words: number; blocks: number; gaps: number }>(
  `select agent, status, mode, ms, error, coalesce(length(output::text),0)/1024 kb, coalesce(array_length(regexp_split_to_array(coalesce(markdown,''), '\\s+'),1),0) words,
          coalesce(jsonb_array_length(case when jsonb_typeof(output->'display') = 'array' then output->'display' else '[]'::jsonb end),0) blocks,
          coalesce(jsonb_array_length(case when jsonb_typeof(output->'coverage'->'gaps') = 'array' then output->'coverage'->'gaps' else '[]'::jsonb end),0) gaps
     from agent_runs where campaign_id = $1`, [campaignId]));
const by = new Map(runs.map((r) => [r.agent, r]));
let bad = 0;
for (const a of AGENT_ORDER) {
  const r = by.get(a);
  if (!r || r.status !== "done") bad++;
  console.log(`${a.padEnd(12)} ${(r?.status ?? "missing").padEnd(8)} ${(r?.mode ?? "").padEnd(6)} ${String(r?.ms ?? "").padStart(7)}ms ${String(r?.kb ?? 0).padStart(4)}KB ${String(r?.words ?? 0).padStart(6)}w ${String(r?.blocks ?? 0).padStart(3)} blocks ${String(r?.gaps ?? 0).padStart(3)} gaps ${r?.error ? "ERROR: " + r.error.slice(0, 300) : ""}`);
}
const c = await getCampaign(tenantId, campaignId);
console.log(`build ${((Date.now() - t1) / 1000).toFixed(1)}s · status=${c.status} · algo`, await algoState());
for (const k of Object.keys(REPORTS) as ReportKey[]) {
  try {
    const f = await exportReport(tenantId, c, k);
    console.log(`export ${k.padEnd(18)} ok ${f.filename} ${Math.round(f.bytes.length / 1024)}KB`);
  } catch (e) {
    const expected = k === "overall.docx" || k === "presentation.pptx"; // no model in this test → no overall strategy text
    console.log(`export ${k.padEnd(18)} ${expected ? "refused as expected" : "FAILED"}: ${(e as Error).message}`);
    if (!expected) bad++;
  }
}
console.log(bad ? `— ${bad} problem(s)` : "— all agents done, exports fine");
process.exit(bad ? 1 : 0);
