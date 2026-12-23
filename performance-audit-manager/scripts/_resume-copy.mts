// On a COPY of a live database: repair the run state as a restart would, press Resume, wait, and print every stage.
// Models and paid services must be off.   PAM_DATA_DIR=<copy> PAM_LLM=off PAM_PROVIDERS=off PAM_AUTO_PULL=off PAM_SCHEDULER=off node --conditions=react-server --import tsx scripts/_resume-copy.mts
import { sys } from "@/server/db";
import { controlBuild, isBuilding, reapStaleRuns, startBuild } from "@/server/agents/pipeline";
if (process.env.PAM_LLM !== "off" || process.env.PAM_PROVIDERS !== "off" || !process.env.PAM_DATA_DIR) throw new Error("copy + PAM_LLM=off + PAM_PROVIDERS=off only");
await reapStaleRuns();
const c = (await sys<{ id: string; tenant_id: string; run_state: unknown }>(`select id, tenant_id, run_state from campaigns where not is_demo order by created_at desc limit 1`))[0];
console.log("run_state after repair:", JSON.stringify(c.run_state));
const t0 = Date.now();
const r = process.env.FROM ? await startBuild(c.tenant_id, c.id, { [process.env.ONLY ? "only" : "from"]: process.env.FROM as never }).then((x) => ({ started: x.started, agents: (x as { agents?: string[] }).agents, added: (x as { added?: string[] }).added, redo: (x as { redo?: string[] }).redo })) : await controlBuild(c.tenant_id, c.id, "resume", "test");
console.log("resume:", JSON.stringify(r));
while (isBuilding(c.id)) { await new Promise((res) => setTimeout(res, 2000)); if (Date.now() - t0 > 20 * 60e3) throw new Error("not finished in 20 minutes"); }
console.log(`finished in ${((Date.now() - t0) / 1000).toFixed(0)}s`);
process.exit(0);
