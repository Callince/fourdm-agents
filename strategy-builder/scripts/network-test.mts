// A network outage is a PAUSE, never an error. The network probe is replaced, so the "outage" is simulated and
// nothing is called or spent (model calls are stubbed).
//   SB_DATA_DIR=<scratch dir> SB_PROVIDERS=off SB_SCHEDULER=off SB_ALLOW_LIVE_MODEL=1 SB_NET_WAIT_SCALE=0.002 node --conditions=react-server --import tsx scripts/network-test.mts
import assert from "node:assert/strict";
import { fixture } from "./_fixture.mts";
import { networkState, setOnlineProbe } from "@/server/awake";
import { runLLM } from "@/server/llm";
import { controlBuild, isBuilding, startBuild } from "@/server/agents/pipeline";
import { putCredential } from "@/server/vault";
import { tx } from "@/server/db";

let n = 0;
const ok = (name: string) => console.log(`ok ${++n} ${name}`);
const { tenantId, campaignId } = await fixture({ brands: [{ name: "Network Test Brand", url: "example.com" }], find_competitors: false });
await tx([tenantId], (q) => putCredential(q, tenantId, "openrouter", { api_key: "sk-or-v1-" + "t".repeat(40) }));

let onlineAt = 0;
const outage = (ms: number) => { onlineAt = Date.now() + ms; };
setOnlineProbe(async () => Date.now() >= onlineAt);
let calls = 0, failFirst = 0;
const real = globalThis.fetch;
globalThis.fetch = (async (_u: unknown, init?: { body?: string }) => {
  calls++;
  if (Date.now() < onlineAt || calls <= failFirst) throw new TypeError("fetch failed");
  const model = JSON.parse(init?.body ?? "{}").model;
  return new Response(JSON.stringify({ choices: [{ message: { content: '{"ok": true}' }, finish_reason: "stop" }], model, usage: { prompt_tokens: 3, completion_tokens: 2 } }), { status: 200 });
}) as typeof fetch;
const run = async (agent: "algorithms") => { await startBuild(tenantId, campaignId, { only: agent }); return async () => { while (isBuilding(campaignId)) await new Promise((r) => setTimeout(r, 300)); return (await tx([tenantId], (q) => q.one<{ status: string; error: string | null; log: { msg: string }[] }>(`select status, error, log from agent_runs where campaign_id = $1 and agent = $2`, [campaignId, agent])))!; }; };

try {
  // 1 · the network is down when a model call is due: the call waits, then answers — first attempt, no error
  outage(7000);
  let t0 = Date.now();
  calls = 0;
  let r = await runLLM({ tenantId, campaignId, task: "lookup", json: true, system: "s", prompt: "p" });
  assert.ok(Date.now() - t0 >= 6500 && r.attempts === 1 && calls === 1, `waited ${Date.now() - t0}ms, ${calls} call(s), attempt ${r.attempts}`);
  assert.ok(!networkState().offline && networkState().pauses >= 1);
  ok("model call waits for the network and answers on its first attempt");

  // 2 · the network drops in the middle of a call (the request fails), stays down, then returns
  calls = 0;
  failFirst = 1;
  onlineAt = 0;
  const p = runLLM({ tenantId, campaignId, task: "lookup", json: true, system: "s", prompt: "p" });
  await new Promise((x) => setTimeout(x, 50));
  outage(6000);
  failFirst = 0;
  t0 = Date.now();
  r = await p;
  assert.ok(r.attempts === 1 && r.provider === "openrouter", "same model, no attempt used up, no move to another lab");
  ok("a call cut off by a drop is paused and repeated on the same model");

  // 3 · an agent running through the real pipeline during an outage: it pauses, says so, resumes and finishes
  outage(8000);
  const done = await (await run("algorithms"))();
  const log = done.log.map((l) => l.msg);
  console.log(`   agent: ${done.status}${done.error ? " · " + done.error : ""}`);
  for (const l of log.filter((m) => /Paused|network is back/.test(m))) console.log("   ·", l);
  assert.equal(done.status, "done");
  assert.ok(log.some((m) => m.startsWith("Paused — the network is not reachable")) && log.some((m) => m.startsWith("The network is back")), "the work log says it paused and resumed");
  assert.ok(!log.some((m) => /^Failed|could not be read \(/.test(m)), "no failure line");
  ok("an agent pauses for the outage and finishes without an error");

  // 4 · while paused, the builder reports it — and Stop still works
  outage(600_000);
  const wait = await run("algorithms");
  await new Promise((x) => setTimeout(x, 4500));
  assert.ok(networkState().offline && networkState().since, "the builder is told the run is paused for the network");
  const st = await controlBuild(tenantId, campaignId, "stop");
  assert.ok(st.ok);
  t0 = Date.now();
  const stopped = await wait();
  assert.ok(Date.now() - t0 < 15_000 && stopped.status === "stopped", `stopped in ${Date.now() - t0}ms as ${stopped.status}`);
  ok("a paused run reports its state and can still be stopped");
  console.log(`— ${n} groups passed`);
  process.exit(0);
} finally {
  globalThis.fetch = real;
  setOnlineProbe(null);
}
