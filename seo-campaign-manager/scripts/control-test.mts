// Stop / Resume / Cancel of a builder run.
//   SCM_DATA_DIR=$(mktemp -d) SCM_LLM=off SCM_PROVIDERS=off SCM_AUTO_PULL=off SCM_SCHEDULER=off node --conditions=react-server --import tsx scripts/control-test.mts
import assert from "node:assert/strict";
import { fixture } from "./_fixture.mts";
import { tx } from "@/server/db";
import { seedDemo } from "@/server/demo";
import { controlBuild, isBuilding, startBuild } from "@/server/agents/pipeline";

const { agencyId, tenantId, campaignId } = await fixture();
await seedDemo(agencyId);
const wait = async () => { while (isBuilding(campaignId)) await new Promise((r) => setTimeout(r, 300)); };
const statuses = async () => Object.fromEntries((await tx([tenantId], (q) => q.q<{ status: string; n: number }>(`select status, count(*)::int n from agent_runs where campaign_id = $1 group by 1`, [campaignId]))).map((r) => [r.status, r.n]));
const runState = async () => (await tx([tenantId], (q) => q.one<{ run_state: { state?: string; remaining?: string[] } | null }>(`select run_state from campaigns where id = $1`, [campaignId])))?.run_state ?? null;

// 1 — stop a run in flight: it ends promptly, finished agents are kept, the rest wait for Resume.
await startBuild(tenantId, campaignId);
await new Promise((r) => setTimeout(r, 6000));
const t0 = Date.now();
const s = await controlBuild(tenantId, campaignId, "stop");
assert.ok(s.ok, s.message);
await wait();
const afterStop = await statuses(), rs = await runState();
console.log(`  stopped in ${((Date.now() - t0) / 1000).toFixed(1)}s →`, afterStop, "| remaining:", rs?.remaining?.length);
assert.equal(rs?.state, "stopped");
assert.ok((rs?.remaining?.length ?? 0) > 0 && !afterStop.running && !afterStop.queued, "nothing is left running or queued");
assert.ok((afterStop.done ?? 0) > 0, "agents that had finished are kept");
assert.equal(afterStop.stopped, rs!.remaining!.length);
console.log("  ✓ Stop: ends the agents in flight, keeps what finished, remembers what is left");

// 2 — resume: only what was left runs, and the run completes.
const r = await controlBuild(tenantId, campaignId, "resume");
assert.ok(r.ok, r.message);
await wait();
const afterResume = await statuses();
console.log("  after resume →", afterResume);
assert.ok(!afterResume.stopped && !afterResume.error && (afterResume.done ?? 0) >= 21 && (await runState()) === null);
console.log("  ✓ Resume: carries on from where it stopped and finishes");

// 3 — cancel a run in flight: unfinished agents go back to their earlier result; nothing is left to resume.
await startBuild(tenantId, campaignId);
await new Promise((r2) => setTimeout(r2, 4000));
assert.ok((await controlBuild(tenantId, campaignId, "cancel")).ok);
await wait();
const afterCancel = await statuses();
console.log("  after cancel →", afterCancel);
assert.ok(!afterCancel.stopped && !afterCancel.running && !afterCancel.queued && (await runState()) === null);
assert.equal((await controlBuild(tenantId, campaignId, "resume")).ok, false, "a cancelled run cannot be resumed");
console.log("  ✓ Cancel: ends the run completely; earlier results stand; nothing to resume");
console.log("control: all checks passed");
process.exit(0);
