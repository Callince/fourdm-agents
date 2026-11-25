// S5 demo seeding on a scratch database: seedDemo → synthetic workbook → ingest → train → four scored weekly batches.
//   PCM_DATA_DIR=$(mktemp -d) PCM_LLM=off PCM_LEADS_FAST=1 node --conditions=react-server --import tsx scripts/s5-demo-test.mts
import assert from "node:assert/strict";
import { fixture } from "./_fixture.mts";
import { overview, getModel } from "@/server/leads";
import { seedDemo } from "@/server/leads/demo";

const f = await fixture();
const t0 = Date.now();
await seedDemo(f.tenantId, f.campaignId);
const ov = await overview(f.tenantId);
assert.equal(ov.datasets.length, 1);
assert.ok(ov.datasets[0].synthetic, "demo dataset is flagged synthetic");
assert.equal(ov.models.length, 1);
assert.ok(ov.activeModelId);
assert.equal(ov.batches.length, 4);
const m = await getModel(f.tenantId, ov.activeModelId!);
console.log(`seedDemo: ${ov.datasets[0].rows} rows · model ${m.result!.algo_label} ${m.status} · held-out ${(m.metrics!.accuracy * 100).toFixed(2)}% vs baseline ${(m.metrics!.baseline.accuracy * 100).toFixed(2)}%`);
for (const b of [...ov.batches].reverse()) console.log(`  ${new Date(b.created_at).toISOString().slice(0, 10)}  ${b.name}: ${b.qualified}/${b.rows} qualified`);
await seedDemo(f.tenantId, f.campaignId);
assert.equal((await overview(f.tenantId)).batches.length, 4, "seeding twice does not duplicate");
console.log(`S5 demo OK in ${((Date.now() - t0) / 1000).toFixed(0)}s`);
process.exit(0);
