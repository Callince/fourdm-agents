// Benchmarks end-to-end test. Run on a COPY of the template DB:
//   AUDIENCE_DATA_DIR=<copy> node --conditions=react-server --import tsx scripts/bench-test.mts
import assert from "node:assert/strict";
import crypto from "node:crypto";
import { sys, tx } from "@/server/db";
import { METRICS } from "@/server/benchmarks/catalog";
import { recentPeriods } from "@/server/benchmarks/metrics";
import { benchmarkView, setBenchmarkSettings } from "@/server/benchmarks/service";
import { cohortId, contributorId } from "@/server/benchmarks/secret";
import { recomputeAggregates, seedDemoPeers, tick } from "@/server/benchmarks/jobs";

if (!process.env.AUDIENCE_DATA_DIR || process.env.AUDIENCE_DATA_DIR.endsWith("apdata-template")) throw new Error("Point AUDIENCE_DATA_DIR at a copy of the template DB");
const t0 = Date.now();
const lap = (s: string) => console.log(`\n── ${s}  (+${((Date.now() - t0) / 1000).toFixed(1)}s)`);
const actor = { userId: crypto.randomUUID(), email: "admin@test.example" };
const [{ id: DEMO, agency_id: AG }] = await sys<{ id: string; agency_id: string }>(`select id, agency_id from tenants where is_demo order by created_at limit 1`);
const [cur] = recentPeriods(new Date(), 1);
const count = async (sql: string, p: unknown[] = []) => (await sys<{ n: number }>(sql, p))[0].n;

async function newTenant(name: string, agencyId: string, isDemo = false) {
  const id = crypto.randomUUID();
  await sys(
    `insert into tenants (id, agency_id, name, slug, public_key, webhook_secret, settings, is_demo) values ($1,$2,$3,$4,$5,$6,'{"currency":"INR"}',$7)`,
    [id, agencyId, name, `t-${id.slice(0, 8)}`, `pk_${crypto.randomBytes(8).toString("hex")}`, crypto.randomBytes(8).toString("hex"), isDemo],
  );
  return id;
}
async function newAgency(name: string) {
  const [{ id }] = await sys<{ id: string }>(`insert into agencies (name) values ($1) returning id`, [name]);
  return id;
}
/** Insert a synthetic REAL-pool contributor (demo = false) — test-only, to build pools of known shape. */
async function fakePeer(label: string, category: string, metric: string, value: number, n: number, demo = false) {
  await sys(
    `insert into bench_contributions (contributor, cohort, category, metric, period, value, n, demo, synthetic) values ($1,$2,$3,$4,$5,$6,$7,$8,true)
     on conflict (contributor, category, metric, period) do update set value = excluded.value, n = excluded.n`,
    [crypto.createHash("sha256").update(`peer:${label}`).digest("hex"), crypto.createHash("sha256").update(`cohort:${label}`).digest("hex"), category, metric, cur, value, n, demo],
  );
}

/** A real tenant's own row, written exactly as computeContributions would (for tenants with no demo data). */
async function ownRow(tenantId: string, agencyId: string, category: string, value: number, n = 100) {
  await sys(
    `insert into bench_contributions (contributor, cohort, category, metric, period, value, n) values ($1,$2,$3,'lead_to_sale_rate',$4,$5,$6)
     on conflict (contributor, category, metric, period) do update set value = excluded.value, n = excluded.n`,
    [contributorId(tenantId), cohortId(agencyId), category, cur, value, n],
  );
}

lap("0. catalog matches the SQL rules");
const sqlRules = await sys<{ metric: string; min_n: number; round_to: number }>(`select metric, min_n, round_to::float from bench_metrics`);
for (const m of METRICS) {
  const r = sqlRules.find((x) => x.metric === m.key);
  assert.ok(r, `bench_metrics row for ${m.key}`);
  assert.equal(r!.min_n, m.minN, `min_n ${m.key}`);
  assert.equal(r!.round_to, m.roundTo, `round_to ${m.key}`);
}
assert.equal(sqlRules.length, METRICS.length);

lap("1. default OFF: nothing contributed, view is locked 'not_opted_in'");
await tick(DEMO, "nightly");
assert.equal(await count(`select count(*)::int n from bench_contributions`), 0);
let v = (await benchmarkView(DEMO))!;
assert.equal(v.optIn, false);
assert.ok(v.metrics.every((m) => m.status === "locked" && m.lockReason === "not_opted_in"));
console.log("own values (preview):", Object.fromEntries(v.metrics.filter((m) => m.own.value != null).map((m) => [m.key, `${m.own.value} (n=${m.own.n})`])));

lap("2. opt-in without category is refused; opt-in computes contributions (pseudonymous only)");
await assert.rejects(setBenchmarkSettings(DEMO, actor, { optIn: true }), /category/);
const r1 = await setBenchmarkSettings(DEMO, actor, { optIn: true, category: "auto_2w_ev" });
assert.equal(r1.action, "benchmarks.opt_in");
const own = await sys<{ contributor: string; cohort: string; demo: boolean; metric: string; period: string }>(`select contributor, cohort, demo, metric, period::text from bench_contributions`);
assert.ok(own.length >= 10, `contributions written (${own.length})`);
assert.ok(own.every((r) => r.contributor === contributorId(DEMO) && r.cohort === cohortId(AG) && r.demo === true));
assert.ok(own.every((r) => !r.contributor.includes(DEMO) && r.contributor !== DEMO && !r.cohort.includes(AG)), "no raw ids stored");
const cols = (await sys<{ c: string }>(`select column_name c from information_schema.columns where table_name = 'bench_contributions'`)).map((r) => r.c).sort();
assert.deepEqual(cols, ["category", "cohort", "computed_at", "contributor", "demo", "metric", "n", "period", "synthetic", "value"]);
console.log(`  ${own.length} rows across ${new Set(own.map((r) => r.period)).size} periods, metrics: ${[...new Set(own.map((r) => r.metric))].join(", ")}`);
const audit = await sys(`select action, detail from audit_log where tenant_id = $1 and action like 'benchmarks.%' order by id`, [DEMO]);
assert.equal(audit.length, 1);

lap("3. idempotent per period: a second nightly tick leaves the same rows");
const before = await count(`select count(*)::int n from bench_contributions`);
await tick(DEMO, "nightly");
await tick(DEMO, "nightly");
assert.equal(await count(`select count(*)::int n from bench_contributions`), before);

lap("4. below k: locked with progress (own row is not its own peer)");
v = (await benchmarkView(DEMO))!;
assert.ok(v.metrics.every((m) => m.status === "locked"));
assert.equal(v.pool.peers, 0, "own contribution is excluded from own peer pool");
assert.ok(v.metrics.every((m) => m.p50 == null && m.p25 == null && m.p75 == null));
console.log(" ", v.metrics[0].comparison);

lap("5. seedDemoPeers → demo brand unlocks against the synthetic pool");
const seeded = await seedDemoPeers("auto_2w_ev");
assert.equal(seeded.peers, 9);
v = (await benchmarkView(DEMO))!;
assert.equal(v.demoPool, true);
assert.equal(v.pool.peers, 9);
const unlocked = v.metrics.filter((m) => m.status === "unlocked");
assert.equal(unlocked.length, METRICS.length, "every metric unlocked with 9 synthetic peers");
for (const m of unlocked) {
  assert.ok(m.p25! <= m.p50! && m.p50! <= m.p75!, `ordered quartiles ${m.key}`);
  const step = METRICS.find((x) => x.key === m.key)!.roundTo;
  for (const q of [m.p25!, m.p50!, m.p75!]) assert.ok(Math.abs(q / step - Math.round(q / step)) < 1e-6, `rounded ${m.key} ${q}`);
  assert.ok(!("min" in m) && !("max" in m) && !("pooledN" in m));
}
console.table(v.metrics.map((m) => ({ metric: m.key, own: m.own.value, n: m.own.n, p25: m.p25, p50: m.p50, p75: m.p75, band: m.band })));
console.log(" ", v.metrics.find((m) => m.key === "lead_to_sale_rate")!.comparison);
assert.ok(v.metrics.some((m) => m.band != null), "own value banded");

lap("6. demo peers are NEVER pooled for a real tenant (same category)");
const AG2 = await newAgency("Other agency");
const REAL = await newTenant("Real brand", AG2);
const rr = await setBenchmarkSettings(REAL, actor, { optIn: true, category: "auto_2w_ev" });
assert.equal(rr.action, "benchmarks.opt_in");
const vr = (await benchmarkView(REAL))!;
assert.equal(vr.demoPool, false);
assert.equal(vr.pool.peers, 0, "no synthetic or demo-tenant rows in a real pool");
assert.ok(vr.metrics.every((m) => m.status === "locked" && m.p50 == null));
// Directly through the SQL function as app_user: the real pool for this category has no demo rows.
const direct = await tx([REAL], (q) => q.q<{ peers: number; demo_pool: boolean }>(`select peers, demo_pool from bench_peer_stats($1, $2)`, [REAL, cohortId(AG2)]));
assert.ok(direct.every((r) => r.peers === 0 && r.demo_pool === false));
// Even with 9 synthetic peers + the demo tenant in the category, the real pool (no cohort excluded) is empty of demo rows.
const realPool = await sys<{ contributors: number }>(`select contributors from bench_pool('auto_2w_ev', false, null, null)`);
assert.ok(realPool.every((r) => r.contributors === 0), "real pool never includes demo rows");
// And the demo brand does not see the real tenant.
assert.equal((await benchmarkView(DEMO))!.pool.peers, 9);

lap("7. k / min-n / dominance rules on a real pool (real_estate, lead_to_sale_rate)");
const RE = await newTenant("Realty brand", AG2);
await setBenchmarkSettings(RE, actor, { optIn: true, category: "real_estate" });
const m = (x: Awaited<ReturnType<typeof benchmarkView>>) => x!.metrics.find((y) => y.key === "lead_to_sale_rate")!;
for (let i = 0; i < 4; i++) await fakePeer(`re${i}`, "real_estate", "lead_to_sale_rate", 0.2 + i * 0.05, 100);
let rv = m(await benchmarkView(RE));
assert.equal(rv.status, "locked");
assert.equal(rv.lockReason, "k");
assert.equal(rv.eligible, 4);
console.log("  4 peers:", rv.comparison);
await fakePeer("re4", "real_estate", "lead_to_sale_rate", 0.4, 100);
rv = m(await benchmarkView(RE));
assert.equal(rv.status, "unlocked", "5 eligible peers publish");
assert.equal(rv.p50, 0.3);
assert.equal(rv.p25, 0.25);
assert.equal(rv.p75, 0.35);
console.log("  5 peers:", rv.comparison);
// Dominance: one peer holds > 50% of pooled n → suppressed.
await fakePeer("re4", "real_estate", "lead_to_sale_rate", 0.4, 500);
rv = m(await benchmarkView(RE));
assert.equal(rv.status, "locked");
assert.equal(rv.lockReason, "dominance");
assert.equal(rv.p50, null);
console.log("  dominance:", rv.comparison);
await fakePeer("re4", "real_estate", "lead_to_sale_rate", 0.4, 100);
assert.equal(m(await benchmarkView(RE)).status, "unlocked");
// Per-contributor min-n: a peer whose value rests on < 30 outcomes is excluded (5 contribute, 4 eligible → locked).
await fakePeer("re0", "real_estate", "lead_to_sale_rate", 0.2, 12);
rv = m(await benchmarkView(RE));
assert.equal(rv.status, "locked");
assert.equal(rv.lockReason, "min_n");
assert.equal(rv.peers, 5);
assert.equal(rv.eligible, 4);
console.log("  min-n:", rv.comparison);
// A 6th eligible peer unlocks again, and the excluded low-n value does not move the quartiles.
await fakePeer("re5", "real_estate", "lead_to_sale_rate", 0.45, 100);
rv = m(await benchmarkView(RE));
assert.equal(rv.status, "unlocked");
assert.equal(rv.p50, 0.35, "median of 0.25,0.30,0.35,0.40,0.45 — the n=12 value is excluded");

lap("8. own agency is left out of the viewer's peer pool");
const RE2 = await newTenant("Realty brand 2 (same agency)", AG2);
await setBenchmarkSettings(RE2, actor, { optIn: true, category: "real_estate" });
const RE3 = await newTenant("Realty brand 3 (another agency)", await newAgency("Third agency"));
await setBenchmarkSettings(RE3, actor, { optIn: true, category: "real_estate" });
const AG3 = (await sys<{ agency_id: string }>(`select agency_id from tenants where id = $1`, [RE3]))[0].agency_id;
await ownRow(RE, AG2, "real_estate", 0.5);
await ownRow(RE2, AG2, "real_estate", 0.55);
await ownRow(RE3, AG3, "real_estate", 0.6);
const peersRE = (await benchmarkView(RE))!.pool.peers;
const peersRE3 = (await benchmarkView(RE3))!.pool.peers;
console.log(`  RE (agency B) sees ${peersRE} peers; RE3 (agency C) sees ${peersRE3}`);
assert.equal(peersRE, 7, "RE sees the 6 fake peers + RE3 — not itself, not its same-agency sibling RE2");
assert.equal(peersRE3, 8, "RE3 (another agency) sees the 6 fake peers + RE + RE2");

lap("9. app_user cannot read the contribution table or call the pool directly");
await assert.rejects(tx([DEMO], (q) => q.q(`select * from bench_contributions limit 1`)), /permission denied/);
await assert.rejects(tx([DEMO], (q) => q.q(`select count(*) from bench_contributions`)), /permission denied/);
await assert.rejects(tx([DEMO], (q) => q.q(`select * from bench_aggregates limit 1`)), /permission denied/);
await assert.rejects(tx([DEMO], (q) => q.q(`select * from bench_pool('auto_2w_ev', true, null, null)`)), /permission denied/);
await assert.rejects(tx([DEMO], (q) => q.q(`delete from bench_contributions`)), /permission denied/);
// Peer stats only for tenants in the authorized list.
await assert.rejects(tx([DEMO], (q) => q.q(`select * from bench_peer_stats($1, $2)`, [REAL, cohortId(AG2)])), /authorized list/);
await assert.rejects(tx([DEMO], (q) => q.q(`select * from bench_peer_stats($1, null)`, [DEMO])), /cohort/);
// The rules tables are readable (they are shown on the page) but not writable.
await tx([DEMO], (q) => q.q(`select k from bench_config`));
await assert.rejects(tx([DEMO], (q) => q.q(`update bench_config set k = 1`)), /permission denied/);

lap("10. opt-out deletes every past contribution and locks the view");
await ownRow(REAL, AG2, "auto_2w_ev", 0.3);
const realRows = await count(`select count(*)::int n from bench_contributions where contributor = $1`, [contributorId(REAL)]);
assert.ok(realRows > 0);
const out = await setBenchmarkSettings(REAL, actor, { optIn: false });
assert.equal(out.action, "benchmarks.opt_out");
assert.equal(out.deleted, realRows);
assert.equal(await count(`select count(*)::int n from bench_contributions where contributor = $1`, [contributorId(REAL)]), 0);
assert.ok((await benchmarkView(REAL))!.metrics.every((x) => x.lockReason === "not_opted_in"));
await tick(REAL, "nightly");
assert.equal(await count(`select count(*)::int n from bench_contributions where contributor = $1`, [contributorId(REAL)]), 0, "nightly does not re-add");
const acts = (await sys<{ action: string }>(`select action from audit_log where tenant_id = $1 and action like 'benchmarks.%' order by id`, [REAL])).map((x) => x.action);
assert.deepEqual(acts, ["benchmarks.opt_in", "benchmarks.opt_out"]);
// Category change removes rows from the old category.
await setBenchmarkSettings(RE2, actor, { optIn: true, category: "education" });
assert.equal(await count(`select count(*)::int n from bench_contributions where contributor = $1 and category <> 'education'`, [contributorId(RE2)]), 0);

lap("11. recomputeAggregates: sweeps orphans, writes the snapshot");
await sys(`insert into bench_contributions (contributor, cohort, category, metric, period, value, n) values ($1, $1, 'auto_4w', 'lead_to_sale_rate', $2, 0.3, 100)`, [crypto.randomBytes(32).toString("hex"), cur]);
await sys(`update tenants set settings = jsonb_set(settings, '{benchmarks,optIn}', 'false') where id = $1`, [RE3]); // opted out without the delete running
const agg = await recomputeAggregates();
console.log(" ", agg);
assert.ok(agg.swept >= 2, "orphan row + RE3's rows swept");
assert.equal(await count(`select count(*)::int n from bench_contributions where contributor = $1`, [contributorId(RE3)]), 0);
assert.ok(agg.publishedAggregates > 0);
const snap = await sys<{ category: string; demo_pool: boolean; published: boolean }>(`select category, demo_pool, published from bench_aggregates where metric = 'lead_to_sale_rate' and period = $1`, [cur]);
assert.ok(snap.find((s) => s.category === "auto_2w_ev" && s.demo_pool && s.published));
assert.ok(!snap.find((s) => s.category === "auto_2w_ev" && !s.demo_pool && s.published));
assert.equal((await benchmarkView(DEMO))!.pool.peers, 9, "demo view intact after sweep");

console.log(`\nALL BENCHMARK TESTS PASSED in ${((Date.now() - t0) / 1000).toFixed(1)}s`);
process.exit(0);
