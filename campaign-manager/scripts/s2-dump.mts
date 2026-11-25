/** Writes the three agents' outputs and documents for the demo brand to a folder (scratch DB only). Used with s2-views.mts. */
import fs from "node:fs";
import { fixture } from "./_fixture.mts";
import { tx } from "@/server/db";
import { runAgent } from "@/server/agents/pipeline";
import { seedDemo } from "@/server/pastdata/demo";
const out = process.argv[2];
if (!out) throw new Error("usage: s2-dump.mts <output dir>");
const f = await fixture();
await seedDemo(f.tenantId, f.campaignId);
for (const a of ["past", "budget", "benchmarks"] as const) {
  await runAgent(f.tenantId, f.campaignId, a);
  const r = await tx([f.tenantId], (q) => q.one<{ markdown: string; output: unknown }>(`select markdown, output from agent_runs where campaign_id = $1 and agent = $2`, [f.campaignId, a]));
  fs.writeFileSync(`${out}/${a}.md`, r!.markdown);
  fs.writeFileSync(`${out}/${a}.out.json`, JSON.stringify(r!.output));
}
process.exit(0);
