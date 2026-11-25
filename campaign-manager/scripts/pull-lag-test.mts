// Does the app stay responsive while a large pull is being stored? Scratch DB, synthetic rows, no network.
//   PCM_DATA_DIR=<scratch> PCM_LLM=off PCM_SCHEDULER=off node --conditions=react-server --import tsx scripts/pull-lag-test.mts [rows] [maxLagMs]
import assert from "node:assert/strict";
import { fixture } from "./_fixture.mts";
import { replaceAds } from "@/server/connect/store";
import { sysOne } from "@/server/db";
import type { AdRow } from "@/server/connect/normalize";

const N = Number(process.argv[2] ?? 130_000), LIMIT = Number(process.argv[3] ?? 2500);
const f = await fixture();
const rows = Array.from({ length: N }, (_, i) => ({
  platform: "meta", medium: "Meta Ads", account_id: "act_1", campaign: `Campaign ${i % 40}`, campaign_objective: "OUTCOME_LEADS", adset: `Ad set ${i % 300}`, audience: "Men 25-44, Chennai, interests: coffee",
  ad: `Ad ${i % 2000}`, narrative: "A headline and a body line of ordinary length for an ad", date: `2026-11-${String(6 + (i % 14)).padStart(2, "0")}`,
  spend: 12.5, impressions: 900, reach: 700, clicks: 14, leads: 1, conversions: 1, revenue: 0, video_views: 20,
})) as unknown as AdRow[];

// What a health check sees: how long the event loop goes without a turn, and how long a small query waits.
let maxLag = 0, last = Date.now();
const beat = setInterval(() => { const now = Date.now(); maxLag = Math.max(maxLag, now - last - 50); last = now; }, 50);
let maxQuery = 0, probing = true;
const probe = (async () => {
  while (probing) {
    const t = Date.now();
    await sysOne(`select 1 as ok`);
    maxQuery = Math.max(maxQuery, Date.now() - t);
    await new Promise((r) => setTimeout(r, 100));
  }
})();

const t0 = Date.now();
await Promise.all([0, 1, 2].map((k) => replaceAds(f.tenantId, "windsor", `meta${k}`, "2026-11-06", "2026-11-19", rows.map((r) => ({ ...r, platform: `meta${k}` })) as AdRow[])));
const took = Date.now() - t0;
probing = false; await probe; clearInterval(beat);
const stored = await sysOne<{ n: number }>(`select count(*)::int n from ad_rows where tenant_id = $1 and platform like 'meta_'`, [f.tenantId]);
console.log(`stored ${stored!.n.toLocaleString()} rows (3 periods of ${N.toLocaleString()} at once) in ${(took / 1000).toFixed(1)}s`);
console.log(`longest stall of the app: ${maxLag} ms · longest wait of a small query: ${maxQuery} ms`);
assert.equal(stored!.n, N * 3);
assert.ok(maxLag < LIMIT, `the app stalled for ${maxLag} ms (limit ${LIMIT})`);
assert.ok(maxQuery < LIMIT * 2, `a small query waited ${maxQuery} ms`);
console.log("PULL LAG OK");
process.exit(0);
