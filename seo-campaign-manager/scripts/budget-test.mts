// The DataForSEO spend limit: with fetch stubbed (no real call is ever made), prove that a run cannot pass its
// budget, that each agent is held to its share, that cached answers are free, and that a failed call is released.
//   SCM_DATA_DIR=$(mktemp -d) SCM_LLM=off SCM_AUTO_PULL=off SCM_SCHEDULER=off node --conditions=react-server --import tsx scripts/budget-test.mts
import assert from "node:assert/strict";
import { fixture } from "./_fixture.mts";
import { sys, tx } from "@/server/db";
import { putCredential } from "@/server/vault";
import { dfs, ProviderUnavailable } from "@/server/providers";
import { AGENT_SHARE, allowance, estimateDfs, lastRunSpend, openRun, runLedger, runScope } from "@/server/providers/budget";

delete process.env.SCM_PROVIDERS;
const { agencyId } = await fixture();
// A real (non-demo) brand, because the demo brand never calls the paid tools.
const t = (await sys<{ id: string }>(`insert into tenants (agency_id, name, slug, domain) values ($1,'Budget Test','budget-test','example.org') returning id`, [agencyId]))[0].id;
const c = (await tx([t], (q) => q.one<{ id: string }>(`insert into campaigns (tenant_id, name, brand) values ($1,'Budget test','Budget Test') returning id`, [t])))!.id;
await tx([t], (q) => putCredential(q, t, "dataforseo", { login: "tester@example.org", api_key: "not-a-real-key" }));

let sent = 0, charged = 0, failNext = false;
const realFetch = globalThis.fetch;
globalThis.fetch = (async (url: string | URL, init?: RequestInit) => {
  const u = String(url);
  if (!u.includes("dataforseo.com")) throw new Error(`unexpected outward call: ${u}`);
  sent++;
  if (failNext) { failNext = false; throw new Error("network down"); }
  const payload = JSON.parse(String(init?.body ?? "[{}]"))[0];
  const cost = Math.round(estimateDfs(new URL(u).pathname, payload) * 0.8 * 1e5) / 1e5; // the real charge is a little under the estimate
  charged += cost;
  return new Response(JSON.stringify({ status_code: 20000, cost, tasks: [{ status_code: 20000, cost, result: [{ items: [] }] }] }), { status: 200, headers: { "content-type": "application/json" } });
}) as typeof fetch;

const SERP = "/v3/serp/google/organic/live/advanced", RANKED = "/v3/dataforseo_labs/google/ranked_keywords/live";
const within = <T,>(runId: string, agent: string, fn: () => Promise<T>) => runScope.run({ tenantId: t, campaignId: c, runId, agent }, fn);
const ALL = ["brand", "past", "objective", "competitors", "algorithms", "keywords", "analyser", "backlinks", "ai", "local", "sales", "onpage", "technical", "architecture", "serp", "eeat", "media", "international", "forecast", "architect", "tracking", "auditor"];

// 1 — one agent hammering the API is stopped at its share, and the run never passes $2.
openRun("run-1", 2, ALL);
let ok = 0, refused = 0;
await within("run-1", "serp", async () => {
  for (let i = 0; i < 400; i++) {
    try { await dfs(t, SERP, { keyword: `keyword ${i}`, depth: 20 }); ok++; }
    catch (e) { assert.ok(e instanceof ProviderUnavailable && e.reason === "budget", String(e)); refused++; }
  }
});
const serpCap = AGENT_SHARE.serp * 2;
let l = runLedger("run-1")!;
assert.ok(ok > 0 && refused > 0, "some calls go through, the rest are refused");
assert.ok(l.spent <= serpCap + 1e-6, `serp spent ${l.spent} of its ${serpCap} share`);
assert.equal(sent, ok, "a refused call is never sent");
console.log(`  ✓ one agent: ${ok} calls sent, ${refused} refused, $${l.spent.toFixed(3)} of its $${serpCap.toFixed(2)} share`);

// 2 — every agent hammering at once: total stays at or under the budget.
await Promise.all(Object.keys(AGENT_SHARE).map((a) => within("run-1", a, async () => {
  for (let i = 0; i < 120; i++) {
    try { await dfs(t, a === "competitors" ? RANKED : SERP, a === "competitors" ? { target: `d${i}.com`, limit: 300 } : { keyword: `${a} ${i}`, depth: 20 }); } catch (e) { assert.ok(e instanceof ProviderUnavailable && e.reason === "budget"); }
  }
})));
l = runLedger("run-1")!;
assert.ok(l.spent <= 2 + 1e-6, `run spent ${l.spent}`);
assert.ok(charged <= 2 + 1e-6, `provider charged ${charged}`);
for (const a of l.by_agent) assert.ok(a.cap == null || a.usd <= a.cap + 1e-6, `${a.agent} ${a.usd} > ${a.cap}`);
console.log(`  ✓ all agents at once: $${l.spent.toFixed(3)} counted, $${charged.toFixed(3)} charged by the (stubbed) provider, limit $2.00`);

// 3 — a cached answer costs nothing and is not counted.
openRun("run-2", 2, ALL);
const before = sent;
await within("run-2", "serp", () => dfs(t, SERP, { keyword: "keyword 0", depth: 20 }));
assert.equal(sent, before, "served from the cache");
assert.equal(runLedger("run-2")!.spent, 0);
console.log("  ✓ a stored answer is reused without spending");

// 4 — a call that fails before an answer releases its reservation.
failNext = true;
await within("run-2", "serp", async () => { await assert.rejects(dfs(t, SERP, { keyword: "never answered", depth: 20 })); });
assert.equal(runLedger("run-2")!.spent, 0, "reservation released");
console.log("  ✓ a failed call releases what it reserved");

// 5 — a lower budget lowers every share; the allowance helper agrees.
openRun("run-3", 1.5, ALL);
await within("run-3", "competitors", async () => { assert.ok(Math.abs(allowance()!.cap - 0.45) < 1e-9); });
console.log("  ✓ a $1.50 limit gives the competitors agent $0.45");

// 6 — an agent with no share (it should not be calling DataForSEO) gets almost nothing.
await within("run-3", "past", async () => {
  let n = 0;
  for (let i = 0; i < 50; i++) try { await dfs(t, SERP, { keyword: `stray ${i}`, depth: 20 }); n++; } catch {}
  assert.ok(n * 0.0032 <= 0.03 + 1e-6, `stray agent sent ${n}`);
});
console.log("  ✓ an agent without a share is held to 2% of the limit");

// 7 — outside a run (scheduled work) there is a separate daily allowance of the same size.
const s0 = sent;
for (let i = 0; i < 1500; i++) try { await dfs(t, "/v3/serp/google/organic/live/regular", { keyword: `tracked ${i}`, depth: 20 }); } catch (e) { assert.ok(e instanceof ProviderUnavailable && e.reason === "budget"); }
assert.ok((sent - s0) * 0.0032 <= 2 + 1e-6, `scheduled work sent ${sent - s0} calls`);
console.log(`  ✓ scheduled work outside a run: ${sent - s0} of 1,500 position checks sent, then stopped`);

await new Promise((r) => setTimeout(r, 400));
const stored = await lastRunSpend(t, c);
assert.ok(stored && stored.total_usd > 0 && stored.total_usd <= 2 + 1e-6);
console.log(`  ✓ ledger stored: last run $${stored!.total_usd.toFixed(3)} across ${stored!.by_agent.length} agent(s)`);

globalThis.fetch = realFetch;
console.log(`budget: all checks passed · ${sent} stubbed calls · 0 real outward calls`);
process.exit(0);
