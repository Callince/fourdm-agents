// Print an agent's stored document from the scratch database of a previous s2-test run:  … scripts/s2-dump.mts <agent>
import { sys } from "@/server/db";
const a = process.argv[2] ?? "past";
const r = await sys<{ markdown: string; brand: string }>(`select r.markdown, c.brand from agent_runs r join campaigns c on c.id = r.campaign_id where r.agent = $1 order by c.is_demo desc`, [a]);
for (const x of r) console.log(`\n═════ ${a} — ${x.brand} ═════\n${x.markdown}`);
process.exit(0);
