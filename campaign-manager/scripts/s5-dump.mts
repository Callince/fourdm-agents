// dev utility: seed the demo on a scratch DB and dump API-shaped JSON for a static UI harness
import fs from "node:fs";
import path from "node:path";
import { fixture } from "./_fixture.mts";
import { overview, getModel, getDataset, getBatch } from "@/server/leads";
import { seedDemo } from "@/server/leads/demo";
const out = process.env.S5_DUMP!;
fs.mkdirSync(out, { recursive: true });
const f = await fixture();
await seedDemo(f.tenantId, f.campaignId);
const ov = await overview(f.tenantId);
const w = (n: string, d: unknown) => fs.writeFileSync(path.join(out, n), JSON.stringify(d));
w("overview.json", ov);
const { path: _p, ...ds } = await getDataset(f.tenantId, ov.datasets[0].id); void _p;
w("dataset.json", ds);
w("model.json", await getModel(f.tenantId, ov.activeModelId!));
w("batch.json", await getBatch(f.tenantId, ov.batches[0].id, { limit: 50 }));
console.log("dumped", out);
process.exit(0);
