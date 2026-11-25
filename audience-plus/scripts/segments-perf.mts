import { sys, tx } from "@/server/db";
import { loadRows } from "@/server/segments/service";
import { buildModel, fitClusters, describeClusters, assignToCentroids, rng } from "@/server/segments/cluster";
const t = (await sys<{ id: string }>("select id from tenants"))[0].id;
const base = await tx([t], (q) => loadRows(q, t));
const r = rng(7);
const rows = Array.from({ length: 50_000 }, (_, i) => {
  const b = base[i % base.length];
  return { ...b, anon_id: `${b.anon_id}-${i}`, sessions: Math.max(1, b.sessions + Math.round(r() * 2 - 1)), page_views: Math.max(1, b.page_views + Math.round(r() * 4 - 2)), total_time_s: Math.max(0, b.total_time_s * (0.7 + r() * 0.6)) };
});
let t0 = Date.now();
const m = buildModel(rows);
const fit = fitClusters(m, rows, { seed: 42 });
console.log(`50k auto: k=${fit.k} sil=${fit.silhouette} fit ${fit.ms}ms (build+fit ${Date.now() - t0}ms)`);
t0 = Date.now(); describeClusters(m, rows, fit.labels, fit.k); console.log(`describe ${Date.now() - t0}ms`);
t0 = Date.now(); assignToCentroids(m, fit.centroids, rows); console.log(`assign ${Date.now() - t0}ms`);
t0 = Date.now(); const f6 = fitClusters(m, rows, { seed: 42, k: 6 }); console.log(`50k k=6: ${f6.ms}ms sil=${f6.silhouette}`);
process.exit(0);
