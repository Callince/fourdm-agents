// The shared resilience layer: lanes, patient fetch, like-for-like model stand-ins. A local server stands in for
// every outside service; nothing leaves this computer.
//   STEADY_FAST=1 bash scripts/fixer-test.sh scripts/steady-test.mts
import assert from "node:assert/strict";
import http from "node:http";
process.env.STEADY_FAST = "1";
const { lane, through, steadyFetch, steadyStatus, neverSent } = await import("../src/server/steady");
const { pickPeers, modelFailed, modelWorked, isResting, withoutResting } = await import("../src/server/llm-peers");
let n = 0;
const ok = (m: string) => console.log(`  ✓ ${m}`, ++n ? "" : "");

// ── lanes ──
{
  const l = lane("t-load", { start: 4, max: 4 });
  let live = 0, peak = 0;
  const job = (ms: number, fail?: "slow") => through(l, async () => { live++; peak = Math.max(peak, live); await new Promise((r) => setTimeout(r, ms)); live--; if (fail) throw Object.assign(new Error("t"), { code: "timeout" }); return 1; }, (r) => (r ? { v: "ok" } : { v: "slow", why: "no answer" }));
  await Promise.all(Array.from({ length: 12 }, () => job(10)));
  assert.equal(peak, 4);
  ok("a lane lets through only as many calls at once as its limit (12 calls, 4 at a time)");
  await job(5, "slow").catch(() => {});
  assert.equal(l.limit, 2);
  await job(5, "slow").catch(() => {});
  assert.equal(l.limit, 1);
  peak = 0;
  await Promise.all(Array.from({ length: 5 }, () => job(5)));
  assert.equal(peak, 1);
  assert.equal(l.limit, 2, "five clean answers raise the limit again");
  ok("a timeout halves the limit (4 → 2 → 1) and a run of clean answers raises it again");
}
{
  let up = false, probes = 0, ran = 0;
  const l = lane("t-down", { start: 3, max: 3, probe: async () => { probes++; if (probes >= 3) up = true; return up; } });
  const call = () => through(l, async () => { ran++; if (!up) throw Object.assign(new Error("ENOTFOUND"), { code: "network" }); return "data"; }, (r) => (r ? { v: "ok" } : { v: "down", why: "ENOTFOUND" }));
  await call().catch(() => {});
  assert.ok(l.holding, "the lane holds after an unreachable answer");
  const before = ran;
  const waiting = [call(), call(), call()];
  await new Promise((r) => setTimeout(r, 5));
  assert.equal(ran, before, "nothing is sent while the service cannot be reached");
  const got = await Promise.all(waiting);
  assert.deepEqual(got, ["data", "data", "data"]);
  assert.ok(probes >= 3);
  ok(`while a service is unreachable its calls wait (${probes} checks) and all succeed once it answers — none failed`);
  assert.ok(steadyStatus().some((s) => s.name === "t-down" && s.down === 1));
}

// ── steadyFetch ──
const hits: Record<string, number> = {};
const server = http.createServer((req, res) => {
  const k = req.url!;
  hits[k] = (hits[k] ?? 0) + 1;
  if (k === "/flaky" && hits[k] < 3) { res.writeHead(503, { "retry-after": "0" }); return res.end("busy"); }
  if (k === "/limit" && hits[k] < 2) { res.writeHead(429); return res.end("slow down"); }
  if (k === "/gw504") { res.writeHead(504); return res.end("gateway timeout"); }
  if (k === "/hang") return; // never answers
  if (k === "/bad") { res.writeHead(400); return res.end("{\"error\":\"no\"}"); }
  res.writeHead(200, { "content-type": "application/json" });
  res.end("{\"ok\":true}");
});
await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
const base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;

let r = await steadyFetch("t-svc", `${base}/flaky`);
assert.equal(r.status, 200); assert.equal(hits["/flaky"], 3);
ok("a busy service (503) is asked again and the third attempt succeeds");
r = await steadyFetch("t-svc", `${base}/limit`, { method: "POST", body: "{}" }, { kind: "paid" });
assert.equal(r.status, 200); assert.equal(hits["/limit"], 2);
ok("a paid call refused with 429 (not processed) is asked again");
r = await steadyFetch("t-svc", `${base}/gw504`, { method: "POST", body: "{}" }, { kind: "paid" });
assert.equal(r.status, 504); assert.equal(hits["/gw504"], 1);
ok("a paid call that may have been processed (504) is NOT sent a second time");
r = await steadyFetch("t-svc", `${base}/bad`);
assert.equal(r.status, 400); assert.equal(hits["/bad"], 1);
ok("an answer that says no (400) is returned as it is, once");
await assert.rejects(() => steadyFetch("t-paid", `${base}/hang`, { method: "POST", body: "{}" }, { kind: "paid", timeoutMs: 120 }), (e: Error) => e.name === "TimeoutError");
assert.equal(hits["/hang"], 1);
ok("a paid call that times out is not repeated (it may still be running there)");
await assert.rejects(() => steadyFetch("t-read", `${base}/hang`, {}, { timeoutMs: 120 }));
assert.equal(hits["/hang"], 3);
ok("a free read that times out is asked once more, then reported");
{
  // Unreachable: the lane holds, then the caller gets the real error once the hold gives way.
  const l = lane("t-gone", { start: 2, max: 2, probe: async () => true, maxHoldMs: 50 });
  const shut = http.createServer();
  await new Promise<void>((r) => shut.listen(0, "127.0.0.1", r));
  const dead = (shut.address() as { port: number }).port;
  await new Promise((r) => shut.close(r));
  const e = await steadyFetch("t-gone", `http://127.0.0.1:${dead}/x`, {}, { tries: 2 }).catch((x) => x);
  assert.ok(neverSent(e), "the error says the request was never sent");
  assert.ok(l.stats.down >= 1);
  ok("an unreachable service holds its lane, and what still fails afterwards carries the real reason");
}
server.close();

// ── like-for-like models ──
const now = Date.parse("2026-11-21");
const yr = (months: number) => Math.round(now / 1000 - months * 30 * 86400);
const M = (id: string, i: number, o: number, ctx = 200_000, months = 3, extra: object = {}) => ({ id, name: id, context: ctx, inPerM: i, outPerM: o, created: yr(months), json: true, text: true, ...extra });
const cat = [
  M("google/alpha-pro", 1.25, 10), M("openai/beta-5", 1.5, 12), M("anthropic/gamma-sonnet", 2, 10), M("deepseek/delta-pro", 1, 8),
  M("google/alpha-flash", 0.1, 0.4), M("openai/beta-mini", 0.15, 0.6), M("qwen/eps-turbo", 0.08, 0.3), M("deepseek/delta-lite", 0.12, 0.45),
  M("anthropic/gamma-opus", 10, 50), M("openai/beta-5:free", 0, 0), M("openai/beta-5-preview", 1.5, 12), M("unknownlab/cheap-clone", 1.25, 10),
  M("x-ai/old-timer", 1.25, 10, 200_000, 30), M("mistralai/tiny-ctx", 1.25, 10, 8_000), M("openai/beta-image", 1.25, 10, 200_000, 3, { text: false }),
  M("qwen/no-json", 1.3, 10, 200_000, 3, { json: false }), M("openai/gone-pro", 1.4, 11, 200_000, 3, { gone: true }),
];
let p = pickPeers("google/alpha-pro", cat, { now });
assert.equal(p.length, 2);
assert.ok(p.every((id) => ["openai/beta-5", "anthropic/gamma-sonnet", "deepseek/delta-pro", "qwen/no-json"].includes(id)), p.join());
assert.ok(new Set(p.map((id) => id.split("/")[0])).size === 2 && !p.some((id) => id.startsWith("google/")));
ok(`a mid-tier model's stand-ins are mid-tier models from two other labs (${p.join(", ")})`);
p = pickPeers("google/alpha-flash", cat, { now });
assert.ok(p.length === 2 && p.every((id) => /mini|turbo|lite/.test(id)), p.join());
ok(`a cheap fast model's stand-ins are cheap fast models (${p.join(", ")}) — never the dear ones`);
p = pickPeers("google/alpha-pro", cat, { now, n: 10 });
for (const bad of ["anthropic/gamma-opus", "openai/beta-5:free", "openai/beta-5-preview", "unknownlab/cheap-clone", "x-ai/old-timer", "mistralai/tiny-ctx", "openai/beta-image", "openai/gone-pro", "google/alpha-flash"]) assert.ok(!p.includes(bad), bad);
ok("a much dearer or much cheaper model, a free tier, a preview, an unknown lab, an old model, a small context, a non-text model and a delisted model are never offered");
assert.ok(!pickPeers("google/alpha-pro", cat, { now, n: 10, json: true }).includes("qwen/no-json"));
ok("a task that needs JSON is only given stand-ins that can return JSON");
assert.deepEqual(pickPeers("nobody/never-heard", cat, { now }), []);
p = pickPeers("openai/gone-pro", cat, { now });
assert.equal(p.length, 2);
ok("a delisted model is still matched by what it used to cost; a model never seen has no stand-in (the fixed ladder takes over)");

// ── resting ──
modelFailed("openrouter", "google/alpha-pro");
assert.ok(!isResting("openrouter", "google/alpha-pro"));
modelFailed("openrouter", "google/alpha-pro");
assert.ok(isResting("openrouter", "google/alpha-pro"));
const steps = [{ route: { provider: "openrouter", model: "google/alpha-pro" } }, { route: { provider: "openrouter", model: "openai/beta-5" } }];
assert.deepEqual(withoutResting(steps).map((s) => s.route.model), ["openai/beta-5"]);
modelFailed("openrouter", "openai/beta-5", true);
assert.equal(withoutResting(steps).length, 2, "never left with nothing to try");
modelWorked("openrouter", "google/alpha-pro");
assert.ok(!isResting("openrouter", "google/alpha-pro"));
ok("a model that fails twice in a row is rested and skipped, a delisted one at once; a good answer ends the rest; the list is never emptied");

console.log(`\nSTEADY OK — ${n} checks`);
process.exit(0);
