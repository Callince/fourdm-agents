/**
 * Search-to-Sale test. Run on a COPY of the template DB:
 *   cp -R $TEMPLATE $SCRATCH/s2s-db
 *   AUDIENCE_DATA_DIR=$SCRATCH/s2s-db node --conditions=react-server --import tsx scripts/s2s-test.mts
 * All network is mocked: any un-mocked fetch throws, so no paid API can be called.
 */
import assert from "node:assert/strict";

// ── network mock (installed before anything can call out) ──────────────────────────
const calls: { method: string; url: string; body?: unknown }[] = [];
const realFetch = globalThis.fetch;
void realFetch;
const DFS_COST = { trends: 0.009, serp: 0.002 };
const MOCK_STATES = ["Maharashtra", "Karnataka", "Tamil Nadu", "Telangana", "Delhi", "Gujarat", "Madhya Pradesh", "Kerala", "West Bengal", "Uttar Pradesh", "Rajasthan"];
const env = (result: unknown[], cost = 0) => new Response(JSON.stringify({ status_code: 20000, status_message: "Ok.", cost, tasks: [{ status_code: 20000, status_message: "Ok.", result }] }), { status: 200, headers: { "content-type": "application/json" } });
globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
  const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
  const method = init?.method ?? "GET";
  const body = init?.body ? JSON.parse(String(init.body)) : undefined;
  calls.push({ method, url, body });
  if (url.endsWith("/keywords_data/google_trends/explore/live")) {
    const t = body[0] as { keywords: string[]; location_code: number; date_from: string; item_types: string[] };
    const start = new Date(`${t.date_from}T00:00:00Z`);
    start.setUTCDate(start.getUTCDate() - start.getUTCDay()); // Sunday
    const data = Array.from({ length: 53 }, (_, i) => {
      const d = new Date(start.getTime() + i * 7 * 864e5);
      const e = new Date(d.getTime() + 6 * 864e5);
      return { date_from: d.toISOString().slice(0, 10), date_to: e.toISOString().slice(0, 10), timestamp: d.getTime() / 1000, missing_data: i === 52, values: t.keywords.map((_, k) => 30 + ((i * 7 + k * 13 + t.location_code) % 50)) };
    });
    const items: unknown[] = [{ type: "google_trends_graph", keywords: t.keywords, data, averages: t.keywords.map(() => 50) }];
    if (t.item_types.includes("google_trends_map")) items.push({ type: "google_trends_map", keywords: t.keywords, data: MOCK_STATES.map((s, i) => ({ geo_id: `IN-${i}`, geo_name: s, values: t.keywords.map((_, k) => 100 - i * 6 - k), max_value_index: 0 })) });
    return env([{ keywords: t.keywords, type: "web", items_count: items.length, items }], DFS_COST.trends);
  }
  if (url.includes("/keywords_data/google_trends/locations")) {
    return env([{ location_code: 2356, location_name: "India", country_iso_code: "IN", location_type: "Country" }, ...MOCK_STATES.map((s, i) => ({ location_code: 20450 + i, location_name: `${s},India`, location_code_parent: 2356, country_iso_code: "IN", location_type: "Region" }))]);
  }
  if (url.endsWith("/serp/google/organic/live/advanced")) {
    const kw = body[0].keyword as string;
    const rank = (kw.length % 7) + 1;
    const items = Array.from({ length: 10 }, (_, i) => ({ type: "organic", rank_group: i + 1, rank_absolute: i + 2, domain: i + 1 === rank && !kw.includes("near me") ? "www.voltra.in" : `site${i}.com`, url: "https://x" }));
    return env([{ keyword: kw, items }], DFS_COST.serp);
  }
  if (url.startsWith("https://api.ahrefs.com/v3/site-explorer/organic-keywords")) {
    return new Response(JSON.stringify({ keywords: [{ keyword: "voltra range", best_position: 3, volume: 900 }, { keyword: "voltra pricing", best_position: 12, volume: 400 }] }), { status: 200 });
  }
  throw new Error(`UNMOCKED fetch in test: ${method} ${url}`);
}) as typeof fetch;
process.env.DATAFORSEO_LOGIN ||= "test-login";
process.env.DATAFORSEO_PASSWORD ||= "test-password";
process.env.AHREFS_API_KEY ||= "test-ahrefs";

const { sys, tx } = await import("../src/server/db");
const { seedDemoVisibility, DEMO_LAG_WEEKS } = await import("../src/server/s2s/demo");
const { recompute, latest, overview } = await import("../src/server/s2s/run");
const { computeS2S } = await import("../src/server/s2s/engine");
const { loadInputs } = await import("../src/server/s2s/data");
const { effectiveConfig, saveConfig } = await import("../src/server/s2s/config");
const { collect, planCollection } = await import("../src/server/s2s/collect");
const { rankScore } = await import("../src/server/s2s/visibility");
const { fSurvival } = await import("../src/server/s2s/stats");
const { computeInternal } = await import("../src/server/assessments/registry");
const { rulesNarrative } = await import("../src/server/research/narrate");
const { verifyNarrative } = await import("../src/server/research/verify");
const { FactSchema } = await import("../src/server/research/schemas");
const { rng } = await import("../src/server/assessments/stats");

const ok = (m: string) => console.log(`  ✓ ${m}`);
const [{ id: tenantId }] = await sys<{ id: string }>(`select id from tenants where is_demo order by created_at limit 1`);
console.log("tenant", tenantId);

// ── 0. helpers ──
console.log("helpers");
assert.equal(rankScore(1), 100);
assert.ok(rankScore(3) > 35 && rankScore(3) < 45);
assert.equal(rankScore(21), 0);
assert.equal(rankScore(null), 0);
assert.ok(Math.abs(fSurvival(4.0, 1, 30) - 0.0546) < 0.002, `F survival ${fSurvival(4.0, 1, 30)}`);
assert.ok(Math.abs(fSurvival(2.5, 3, 20) - 0.0888) < 0.002, `F survival ${fSurvival(2.5, 3, 20)}`);
ok("rank score curve and F-distribution tail");

// ── 1. no visibility at all → first-party fallback ──
console.log("first-party fallback (no market data)");
await sys(`delete from search_visibility where tenant_id = $1`, [tenantId]);
const fp = await recompute(tenantId);
assert.equal(fp.driver, "first_party");
assert.ok(fp.caveats.some((c) => /Market visibility is missing/.test(c)));
assert.ok(fp.maturity.unlocks.some((u) => /Connect DataForSEO/.test(u)));
assert.ok(fp.headline.yield != null && fp.headline.yield > 0);
ok(`driver=first_party · index=${fp.headline.index} · status=${fp.headline.status} · yield=${fp.headline.yield}/1k · caveat says market visibility is missing`);

// ── 2. demo visibility → planted lag recovered ──
console.log("demo visibility (planted lag)");
const seeded = await seedDemoVisibility(tenantId);
assert.ok(seeded.rows > 1000);
const t0 = Date.now();
const p = await recompute(tenantId);
console.log(`    recompute ${Date.now() - t0} ms (engine ${p.timing.ms} ms, ${p.timing.permutations} permutations)`);
assert.equal(p.driver, "market");
assert.equal(p.demo, true);
assert.ok(p.sources.some((s) => s.key === "demo" && s.demo && s.active));
assert.equal(p.overall.lag, DEMO_LAG_WEEKS, `expected planted lag ${DEMO_LAG_WEEKS}, got ${p.overall.lag}`);
assert.equal(p.overall.status, "significant");
assert.ok((p.overall.p ?? 1) <= 0.01, `p=${p.overall.p}`);
assert.ok((p.overall.r ?? 0) > (p.overall.threshold ?? 1), "best r beats the permutation threshold");
assert.ok((p.overall.effectLo ?? -1) > 0, "effect CI above zero");
assert.ok(p.overall.index != null && p.overall.index > 0);
assert.ok(p.overall.lags.length === 13 && p.overall.lags.every((l) => l.hi != null));
console.log(`    overall: lag=${p.overall.lag} r=${p.overall.r} p=${p.overall.p} threshold=${p.overall.threshold} granger p=${p.overall.grangerP} effect=${p.overall.effect} [${p.overall.effectLo}, ${p.overall.effectHi}] index=${p.overall.index} (S ${p.overall.components?.strength} × G ${p.overall.components?.significance} × C ${p.overall.components?.coverage}) confidence=${p.overall.confidence}`);
console.log(`    headline: ${p.headline.sentence}`);
console.log(`    regions: ${p.regions.map((r) => `${r.label} ${r.index ?? "—"}${r.lag != null ? `@${r.lag}w` : ""}`).join(" · ")}`);
console.log(`    topics: ${p.topics.map((r) => `${r.label} ${r.index ?? "—"}${r.lag != null ? `@${r.lag}w` : ""}`).join(" · ")}`);
const sigRegionsAtLag = p.regions.filter((r) => r.status === "significant" && r.lag === DEMO_LAG_WEEKS).length;
assert.ok(sigRegionsAtLag >= 1);
const noSignalTopic = p.topics.find((t) => t.label === "Voltra X3");
if (noSignalTopic && noSignalTopic.status !== "insufficient") assert.notEqual(noSignalTopic.status, "significant", "the topic planted with zero signal must not be significant");
console.log(`    maturity: ${p.maturity.level} · ${p.maturity.weeks}/${p.maturity.weeksTarget} weeks · ${p.maturity.deals}/${p.maturity.dealsTarget} deals`);
console.log(`    chain: ${p.chain.steps.map((s) => `${s.label} ${s.value}`).join(" → ")}`);
console.log(`    hops: ${p.chain.hops.map((h) => `${h.from}→${h.to} ${h.medianDays ?? "—"}d${h.seriesLag != null ? ` (series lag ${h.seriesLag}w r=${h.r})` : ""}`).join(" · ")}`);
ok(`planted ${DEMO_LAG_WEEKS}-week lag recovered (r=${p.overall.r}, p=${p.overall.p}, index=${p.overall.index})`);
{
  const lt0 = await latest(tenantId);
  const json = JSON.stringify({ ...lt0, fresh: false, collecting: null, role: "admin" });
  console.log(`    stored payload ${Math.round(json.length / 1024)} KB`);
  // For the UI smoke render (scripts/s2s-render.mts): S2S_PAYLOAD_OUT=/path/file.json
  if (process.env.S2S_PAYLOAD_OUT) (await import("node:fs")).writeFileSync(process.env.S2S_PAYLOAD_OUT, json);
}

// ── 3. false-positive control ──
console.log("false-positive control");
const base = await tx([tenantId], async (q) => loadInputs(q, tenantId, await effectiveConfig(q, tenantId)));
// (a) the demo visibility with its weeks circularly shifted by 26 → the planted alignment is broken
const shiftWeeks = (w: string, n: number) => new Date(new Date(`${w}T00:00:00Z`).getTime() + n * 7 * 864e5).toISOString().slice(0, 10);
const shifted = { ...base, visibility: base.visibility.map((v) => ({ ...v, week: shiftWeeks(v.week, 26) })) };
const rs = computeS2S(shifted, { scopes: "headline" });
console.log(`    shifted: lag=${rs.overall.lag} r=${rs.overall.r} p=${rs.overall.p} status=${rs.overall.status}`);
assert.notEqual(rs.overall.status, "significant", "shifted visibility must not be significant");
// (b) 20 independent random-walk visibility datasets → false-positive rate
let fps = 0;
const R = 20;
for (let k = 0; k < R; k++) {
  const rand = rng(1000 + k);
  const walk = new Map<string, number>();
  const vis = base.visibility
    .slice()
    .sort((a, c) => a.week.localeCompare(c.week))
    .map((v) => {
      const key = `${v.topic}|${v.region}`;
      const nv = Math.max(0, Math.min(100, (walk.get(key) ?? 50) + (rand() - 0.5) * 12));
      walk.set(key, nv);
      return { ...v, vis: nv };
    });
  const r = computeS2S({ ...base, visibility: vis }, { scopes: "headline", seed: 7 + k });
  if (r.overall.status === "significant") fps++;
}
console.log(`    random-walk visibility: ${fps}/${R} significant at p ≤ 0.05`);
assert.ok(fps <= 3, `false-positive rate too high: ${fps}/${R}`);
ok(`no correlation claimed on shifted data; ${fps}/${R} false positives on random walks (nominal 5%)`);

// ── 4. assessment + rules narrative + verifier ──
console.log("assessment (Deep Research)");
const now = new Date();
const params = { from: new Date(now.getTime() - 90 * 864e5).toISOString(), to: now.toISOString() };
const res = await computeInternal(tenantId, "search_to_sale", params);
for (const f of res.facts) FactSchema.parse(f);
const text = rulesNarrative({ title: "Search-to-Sale Index", result: res });
const period = "last 90 days";
const v = verifyNarrative(text, res.facts, [period, ...res.caveats, ...res.next]);
console.log(`    ${res.facts.length} facts · ${res.charts.length} charts · confidence ${res.confidence} · ${v.checked} numbers checked · ${v.unverified} unverified · ${v.unknownRefs.length} unknown refs`);
if (v.unverified) console.log(v.citations.filter((c) => c.type === "unverified"));
assert.equal(v.unverified, 0);
assert.equal(v.unknownRefs.length, 0);
assert.ok(v.cited >= 5);
console.log("----- rules narrative -----\n" + text.split("\n").slice(0, 14).join("\n") + "\n---------------------------");
ok("rules narrative verifies with 0 unverified numbers; every fact passes the research FactSchema");

// ── 5. collector ──
console.log("collector (mocked network)");
calls.length = 0;
const noKeys = await collect(tenantId, { deps: { credentials: async () => ({ dfs: false, ahrefs: false }) } });
assert.equal(noKeys.status, "skipped");
assert.ok(noKeys.plan.missing.some((m) => /DataForSEO/.test(m)));
assert.equal(calls.length, 0, "no network without keys");
ok(`no keys → skipped, 0 calls, says: "${noKeys.plan.missing[0].slice(0, 70)}…"`);

const cfg0 = await tx([tenantId], (q) => effectiveConfig(q, tenantId));
await tx([tenantId], (q) => saveConfig(q, tenantId, { topics: cfg0.topics, regions: cfg0.regions, domain: "voltra.in", cadence: "weekly", maxSerpKeywords: 6, regionalTrends: true, maxTrendsCalls: 10, positionSource: "auto" }));
const keys = { credentials: async () => ({ dfs: true, ahrefs: false }) };
const plan = await planCollection(tenantId, keys);
console.log(`    plan: ${plan.calls.map((c) => `${c.count}× ${c.endpoint}`).join(" + ")} → est $${plan.estCostUsd} (backfill ${plan.backfillWeeks} weeks)`);
assert.ok(plan.estCostUsd > 0);
assert.equal(plan.backfillWeeks, 52);
const dry = await collect(tenantId, { dryRun: true, deps: keys });
assert.equal(calls.length, 0, "dry run makes no calls");
assert.equal(dry.plan.estCostUsd, plan.estCostUsd);
const run = await collect(tenantId, { deps: keys });
console.log(`    run: status=${run.status} rows=${run.rows} cost=$${run.costUsd} calls=${calls.length} errors=${run.errors.length}`);
if (run.errors.length) console.log(run.errors);
assert.equal(run.status, "ok");
const trendsCalls = calls.filter((c) => c.url.includes("google_trends/explore")).length;
const serpCalls = calls.filter((c) => c.url.includes("serp/google")).length;
assert.equal(serpCalls, 6, "SERP capped at maxSerpKeywords");
assert.ok(trendsCalls <= 10, "Trends capped at maxTrendsCalls");
assert.ok(Math.abs(run.costUsd - (trendsCalls * DFS_COST.trends + serpCalls * DFS_COST.serp)) < 1e-6, "billed cost recorded");
const stored = await tx([tenantId], (q) => q.q<{ source: string; n: number; regions: number; weeks: number }>(`select source, count(*)::int n, count(distinct region)::int regions, count(distinct week)::int weeks from search_visibility where tenant_id = $1 group by 1 order by 1`, [tenantId]));
console.log(`    stored: ${stored.map((s) => `${s.source} ${s.n} rows/${s.regions} regions/${s.weeks} weeks`).join(" · ")}`);
const runRow = await tx([tenantId], (q) => q.one<{ status: string; cost_usd: number }>(`select status, cost_usd::float cost_usd from s2s_runs where id = $1`, [run.runId]));
assert.equal(runRow?.status, "ok");
assert.ok(Math.abs((runRow?.cost_usd ?? 0) - run.costUsd) < 1e-9);
const codes = await tx([tenantId], (q) => q.one<{ c: Record<string, number> }>(`select settings->'s2s'->'locationCodes' c from tenants where id = $1`, [tenantId]));
assert.ok(codes?.c && Object.keys(codes.c).length >= 5, "state location codes cached");
const p2 = await recompute(tenantId);
assert.equal(p2.demo, false, "real market rows supersede demo rows");
assert.equal(p2.driver, "market");
assert.ok(p2.sources.some((s) => s.key === "dataforseo_trends" && s.active) && p2.sources.some((s) => s.key === "demo" && !s.active));
assert.ok(p2.lastCollection?.status === "ok");
ok(`collector: ${trendsCalls} Trends + ${serpCalls} SERP calls, $${run.costUsd} recorded, state codes cached; recompute uses DataForSEO rows (demo ignored)`);

// Ahrefs as the rank source
calls.length = 0;
await tx([tenantId], (q) => saveConfig(q, tenantId, { topics: cfg0.topics, regions: cfg0.regions, domain: "voltra.in", cadence: "weekly", maxSerpKeywords: 6, regionalTrends: false, maxTrendsCalls: 10, positionSource: "ahrefs" }));
const ah = await collect(tenantId, { deps: { credentials: async () => ({ dfs: false, ahrefs: true }) } });
assert.equal(ah.status, "ok");
assert.ok(calls.some((c) => c.url.includes("api.ahrefs.com")));
const ahRows = await tx([tenantId], (q) => q.one<{ n: number; pos: number | null }>(`select count(*)::int n, min(position)::float pos from search_visibility where tenant_id = $1 and source = 'ahrefs'`, [tenantId]));
assert.ok((ahRows?.n ?? 0) > 0 && ahRows?.pos === 3);
ok(`Ahrefs rank source: ${ahRows?.n} rows, best position ${ahRows?.pos}`);

// Overview card
const ov = await overview(tenantId);
assert.ok("index" in ov && ov.href === "/search-to-sale");
const lt = await latest(tenantId);
assert.ok(lt && lt.history.length >= 2);
ok(`overview: index=${ov.index} maturity=${ov.maturity.level} · "${ov.insight.slice(0, 90)}…"`);

// Restore the demo state for anyone reusing this copy.
await sys(`delete from search_visibility where tenant_id = $1 and source <> 'demo'`, [tenantId]);
await sys(`update tenants set settings = settings - 's2s' where id = $1`, [tenantId]);
console.log("\nALL S2S TESTS PASSED");
process.exit(0);
