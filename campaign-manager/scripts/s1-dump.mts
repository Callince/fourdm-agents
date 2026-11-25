// Dev aid: write both S1 agent documents + outputs (demo fixture, no model) to a directory for reading.
//   PCM_DATA_DIR=$(mktemp -d) PCM_LLM=off node --conditions=react-server --import tsx scripts/s1-dump.mts <outDir>
import fs from "node:fs";
import path from "node:path";
import { fixture } from "./_fixture.mts";
import { tx } from "@/server/db";
import { runAgent } from "@/server/agents/pipeline";
const out = process.argv[2];
if (!out) throw new Error("usage: s1-dump.mts <outDir>");
fs.mkdirSync(out, { recursive: true });
const f = await fixture();
await import("@/server/pastdata/demo").then((m) => m.seedDemo(f.tenantId, f.campaignId)).catch((e) => console.log("past demo seed skipped:", (e as Error).message));
for (const a of ["brand", "competitors"] as const) {
  await runAgent(f.tenantId, f.campaignId, a);
  const r = await tx([f.tenantId], (q) => q.one<{ output: unknown; markdown: string; error: string | null }>(`select output, markdown, error from agent_runs where campaign_id = $1 and agent = $2`, [f.campaignId, a]));
  if (r?.error) console.log(a, "ERROR", r.error);
  fs.writeFileSync(path.join(out, `${a}.md`), r?.markdown ?? "");
  fs.writeFileSync(path.join(out, `${a}.json`), JSON.stringify(r?.output ?? {}, null, 1));
}
console.log("written to", out);
process.exit(0);
