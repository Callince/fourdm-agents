// Automatic data pulls: when they start, when they do not, and that every run is recorded. Scratch DB.
// No account is contacted: the test brand has no ready connection that can answer, so pulls finish at once.
//   PCM_DATA_DIR=<scratch> PCM_LLM=off node --conditions=react-server --import tsx scripts/pull-test.mts
import assert from "node:assert/strict";
import { fixture } from "./_fixture.mts";
import { sys, sysOne } from "@/server/db";
import { dailyPulls, pullHistory, pullIfStale, pullJob, startPull, waitForPull } from "@/server/connect/api";

let n = 0;
const ok = (m: string) => { n++; console.log("  ✓", m); };
const f = await fixture();

// The demo brand is never pulled automatically.
assert.equal(await pullIfStale(f.tenantId, 24, "daily"), null);
ok("demo brand: no automatic pull");

// A real brand with nothing connected: nothing to pull.
const real = (await sysOne<{ id: string }>(`insert into tenants (agency_id, name, slug) values ($1,'Real Brand',$2) returning id`, [f.agencyId, "real-" + Date.now()]))!.id;
assert.equal(await pullIfStale(real, 24, "daily"), null);
ok("brand with no ready account: no automatic pull");

// A ready connection that was never pulled → a full pull starts, is recorded, and is not repeated while fresh.
const conn = async (key: string, lastPullHoursAgo: number | null) => sys(
  `insert into connections (tenant_id, key, route, accounts, status, config) values ($1,$2,'windsor','[{"id":"1","name":"Test account"}]','ready',$3::jsonb)
   on conflict (tenant_id, key) do update set status = 'ready', config = $3::jsonb`,
  [real, key, JSON.stringify(lastPullHoursAgo == null ? {} : { last_pull: { at: new Date(Date.now() - lastPullHoursAgo * 3600e3).toISOString(), ok: true, rows: 10, from: "2026-01-01", to: "2026-01-02", message: "" } })]);
await conn("meta_ads", null);
const j1 = await pullIfStale(real, 24, "builder");
assert.ok(j1 && j1.trigger === "builder" && j1.days == null, "never pulled → full default period");
await waitForPull(real);
assert.notEqual(pullJob(real)!.state, "running");
let h = await pullHistory(real);
assert.equal(h.length, 1);
assert.equal(h[0].trigger, "builder");
ok(`never-pulled account: full pull started by the builder and recorded (${h[0].ok ? "ok" : "finished with gaps — no real key in the test"})`);

// Fresh data (pulled 2 hours ago) → nothing; stale (30 hours) → a 14-day top-up.
await conn("meta_ads", 2);
assert.equal(await pullIfStale(real, 24, "daily"), null);
await conn("meta_ads", 30);
const j2 = await pullIfStale(real, 24, "daily");
assert.ok(j2 && j2.trigger === "daily" && j2.days === 14);
await waitForPull(real);
ok("fresh data is left alone; data over a day old gets a 14-day top-up");

// Connecting an account while a pull runs queues one more pull so the new account is not missed.
await conn("meta_ads", null);
const a = startPull(real, undefined, "manual");
const b = startPull(real, undefined, "connect");
assert.equal(a, b, "one job per brand at a time");
await waitForPull(real);
await new Promise((r) => setTimeout(r, 300));
await waitForPull(real);
h = await pullHistory(real);
assert.deepEqual(h.slice(0, 2).map((x) => x.trigger).sort(), ["connect", "manual"]);
ok("an account connected during a pull triggers a follow-up pull");

// The daily pass covers every real brand and skips the demo.
await conn("meta_ads", 40);
const d = await dailyPulls();
assert.equal(d.started, 1);
assert.equal((await pullHistory(real))[0].trigger, "daily");
assert.equal((await pullHistory(f.tenantId)).length, 0);
ok(`daily pass: ${d.started} brand refreshed of ${d.brands} real brand(s); demo untouched`);

console.log(`\nPULL OK — ${n} checks`);
process.exit(0);
