// The pipeline stays whole whichever button starts it: a stage never runs on an upstream stage that has not finished,
// stages that read a re-produced stage are written again, and a failed stage leaves a run that Resume can carry on.
//   PAM_DATA_DIR=$(mktemp -d) PAM_LLM=off PAM_PROVIDERS=off PAM_AUTO_PULL=off PAM_SCHEDULER=off node --conditions=react-server --import tsx scripts/pipeline-order-test.mts
import assert from "node:assert/strict";
import { fixture } from "./_fixture.mts";
import { sys } from "@/server/db";
import { seedDemo } from "@/server/demo";
import { controlBuild, isBuilding, reapStaleRuns, startBuild } from "@/server/agents/pipeline";

const { agencyId, tenantId, campaignId } = await fixture();
await seedDemo(agencyId);
let step = 0;
const wait = async () => { const t = Date.now(); while (isBuilding(campaignId)) { await new Promise((r) => setTimeout(r, 500)); if (Date.now() - t > 150_000) { console.log("STUCK at step", step, JSON.stringify(await status()), JSON.stringify(await state())); process.exit(1); } } console.log(`step ${++step} done in ${((Date.now() - t) / 1000).toFixed(0)}s`); };
const status = async () => Object.fromEntries((await sys<{ agent: string; status: string }>(`select agent, status from agent_runs where campaign_id = $1`, [campaignId])).map((r) => [r.agent, r.status]));
const state = async () => (await sys<{ run_state: { state?: string; reason?: string; stage?: string; remaining?: string[] } | null }>(`select run_state from campaigns where id = $1`, [campaignId]))[0].run_state;
await startBuild(tenantId, campaignId); await wait();
assert.ok(Object.values(await status()).every((s) => s === "done"), "first full run");

// The state a real audit was left in: S5 failed, S6 never ran, the plan and report were written anyway.
const broken = () => sys(`update agent_runs set status = case agent when 'indices' then 'error' else 'blocked' end where campaign_id = $1 and agent in ('indices','forensics')`, [campaignId]);
await broken();
let r = await startBuild(tenantId, campaignId, { only: "forensics" });
assert.deepEqual(r.agents, ["indices", "forensics"], "running S6 alone runs the unfinished S5 first");
await wait();
await broken();
r = await startBuild(tenantId, campaignId, { from: "competitors" });
assert.deepEqual(r.agents, ["indices", "forensics", "competitors", "strategy", "report"], "a run that reaches the plan first finishes S5 and S6");
await wait();
assert.ok(Object.values(await status()).every((s) => s === "done"));

// Left broken with no run state (an audit from before failures were resumable): a restart makes it resumable.
await broken();
await sys(`update campaigns set run_state = null where id = $1`, [campaignId]);
await reapStaleRuns();
let st = await state();
assert.equal(st?.state, "stopped"); assert.equal(st?.reason, "error"); assert.equal(st?.stage, "indices");
const res = await controlBuild(tenantId, campaignId, "resume", "test");
assert.ok(res.ok, res.message);
await wait();
const after = await status();
assert.ok(Object.values(after).every((s) => s === "done"), JSON.stringify(after));
const fin = Object.fromEntries((await sys<{ agent: string; t: string }>(`select agent, finished_at::text t from agent_runs where campaign_id = $1`, [campaignId])).map((x) => [x.agent, x.t]));
assert.ok(fin.strategy > fin.forensics && fin.report > fin.strategy, "the plan and the report were written again after S5 and S6");
assert.equal(await state(), null);

// A stage that fails while running: the run stops, resumable, with the stages behind it still owed.
await sys(`alter table index_values rename to index_values_gone`);
await startBuild(tenantId, campaignId, { from: "indices" }); await wait();
st = await state();
const s2 = await status();
assert.equal(s2.indices, "error"); assert.equal(s2.forensics, "blocked"); assert.equal(s2.report, "blocked");
assert.equal(st?.state, "stopped"); assert.equal(st?.reason, "error"); assert.deepEqual(st?.remaining, ["indices", "forensics", "strategy", "report"]);
await sys(`alter table index_values_gone rename to index_values`);
assert.ok((await controlBuild(tenantId, campaignId, "resume", "test")).ok); await wait();
assert.ok(Object.values(await status()).every((s) => s === "done"), "resume after the fix finishes the run");
console.log("PIPELINE ORDER, RE-WRITES AND RESUME-AFTER-FAILURE ALL HOLD");
process.exit(0);
