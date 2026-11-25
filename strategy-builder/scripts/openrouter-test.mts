// The OpenRouter path under every failure seen in the field — with fetch stubbed, so nothing is called or spent:
// a model the account is banned from, a network that drops, a busy provider, an empty reply, and then every
// pipeline task that is routed to OpenRouter by default.
//   SB_DATA_DIR=<scratch dir> SB_PROVIDERS=off SB_SCHEDULER=off SB_ALLOW_LIVE_MODEL=1 SB_NET_WAIT_SCALE=0.002 node --conditions=react-server --import tsx scripts/openrouter-test.mts
import assert from "node:assert/strict";
import { fixture } from "./_fixture.mts";
import { OR_ALTERNATES, TASKS, runLLM, type TaskKey } from "@/server/llm";
import { checkModels, modelRoutes } from "@/server/settings";
import { lesson } from "@/server/lessons";
import { putCredential } from "@/server/vault";
import { tx } from "@/server/db";

let n = 0;
const ok = (name: string) => console.log(`ok ${++n} ${name}`);
const { tenantId, campaignId } = await fixture({ brands: [{ name: "OpenRouter Test Brand" }] });
await tx([tenantId], (q) => putCredential(q, tenantId, "openrouter", { api_key: "sk-or-v1-" + "t".repeat(40) }));

type Plan = (model: string, call: number) => Response | Error;
const asked: string[] = [];
let plan: Plan = () => good("x");
const good = (model: string, content = '{"ok": true}') => new Response(JSON.stringify({ choices: [{ message: { content }, finish_reason: "stop" }], model, usage: { prompt_tokens: 5, completion_tokens: 3, cost: 0.0001 } }), { status: 200 });
const real = globalThis.fetch;
globalThis.fetch = (async (url: unknown, init?: { body?: string }) => {
  if (!String(url).includes("openrouter.ai")) throw new TypeError("fetch failed"); // nothing else may be reached in this test
  const model = JSON.parse(init?.body ?? "{}").model as string;
  asked.push(model);
  const r = plan(model, asked.length);
  if (r instanceof Error) throw r;
  return r;
}) as typeof fetch;
const call = (task: TaskKey) => runLLM({ tenantId, campaignId, task, json: true, system: "s", prompt: "p" });

try {
  // 1 · a model the account is banned from: the next OpenRouter model answers, and the ban is remembered
  const BANNED = TASKS.brand.model;
  plan = (m) => (m === BANNED ? new Response(JSON.stringify({ error: { message: `Model ${m}-20261110 is banned` } }), { status: 403 }) : good(m));
  let r = await call("brand");
  assert.equal(r.provider, "openrouter");
  assert.equal(r.model, OR_ALTERNATES.find((m) => m !== BANNED));
  await new Promise((x) => setTimeout(x, 200));
  assert.ok(Number((await lesson(`model:openrouter|${BANNED}`)).refused_until) > Date.now() + 6 * 86400_000, "ban remembered for a week");
  asked.length = 0;
  r = await call("brand");
  assert.deepEqual(asked, [OR_ALTERNATES.find((m) => m !== BANNED)], "the banned model is not asked again");
  assert.ok(r.swapped, "the result says it ran on an alternate");
  const routes = await modelRoutes(tenantId);
  assert.ok(routes.filter((x) => x.current.model === BANNED).every((x) => x.swapped && x.using !== BANNED), "Settings shows what the task really runs on");
  ok("banned model → next OpenRouter model, remembered, shown in Settings");

  // 2 · the network drops three times, then answers: same model, no attempt used up, no move to another lab
  asked.length = 0;
  plan = (m, k) => (k <= 3 ? new TypeError("fetch failed") : good(m));
  r = await call("lookup");
  assert.equal(asked.length, 4);
  assert.ok(new Set(asked).size === 1 && r.attempts === 1 && r.provider === "openrouter", `stayed on one model: ${asked.join(",")}`);
  ok("network drop → waits and asks the same model again");

  // 3 · the provider is busy (429 / 503), then answers
  asked.length = 0;
  plan = (m, k) => (k === 1 ? new Response(JSON.stringify({ error: { message: "Rate limit exceeded" } }), { status: 429 }) : k === 2 ? new Response("{}", { status: 503 }) : good(m));
  r = await call("classify");
  assert.ok(asked.length === 3 && new Set(asked).size === 1 && r.attempts === 1, "busy answers are waited out");
  ok("busy provider → waited out on the same model");

  // 4 · an empty reply, then a model with no provider under the account's data policy
  asked.length = 0;
  plan = (m, k) => (k === 1 ? good(m, "") : good(m));
  r = await call("lookup");
  assert.ok(r.json && asked.length === 2, "empty reply is asked again");
  asked.length = 0;
  const NOEND = TASKS.s_pr.model;
  plan = (m) => (m === NOEND ? new Response(JSON.stringify({ error: { message: "No endpoints found matching your data policy" } }), { status: 404 }) : good(m));
  r = await call("s_pr");
  assert.ok(r.model !== NOEND && r.provider === "openrouter", "no-endpoint model is replaced inside OpenRouter");
  ok("empty reply and no-endpoint model handled");

  // 5 · every task routed to OpenRouter by default returns a result while one model stays banned
  plan = (m) => (m === BANNED ? new Response(JSON.stringify({ error: { message: "is banned" } }), { status: 403 }) : good(m));
  const orTasks = (Object.keys(TASKS) as TaskKey[]).filter((t) => TASKS[t].provider === "openrouter");
  for (const t of orTasks) {
    const x = await call(t);
    assert.ok(x.json && x.provider === "openrouter", `${t} answered on OpenRouter`);
  }
  ok(`all ${orTasks.length} OpenRouter tasks answer: ${orTasks.join(", ")}`);

  // 6 · the Settings check reports each task and the alternate it uses
  const checks = await checkModels(tenantId);
  const orChecks = checks.filter((c) => c.provider === "openrouter");
  assert.ok(orChecks.length === orTasks.length && orChecks.every((c) => c.using_ok), "every OpenRouter task ends on a working model");
  assert.ok(orChecks.filter((c) => c.model === BANNED).every((c) => !c.ok && c.swapped), "the banned model is reported as such");
  ok("Settings model check");
  console.log(`— ${n} groups passed`);
  process.exit(0);
} finally {
  globalThis.fetch = real;
}
