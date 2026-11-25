// Seeds a fresh demo brand + synthetic behaviour into $AUDIENCE_DATA_DIR and prints every analysis once.
// Run: AUDIENCE_DATA_DIR=/tmp/somewhere AUDIENCE_SCHEDULER=off node --conditions=react-server --import tsx scripts/experience-seed-check.mts
import { sys } from "../src/server/db";
import { seedDemoTenant } from "../src/server/seed";
import { seedDemoBehaviour } from "../src/server/behaviour/demo";
import { attention, heatmap, journeys, overview, pages, runStudy } from "../src/server/behaviour/science";

const t0 = Date.now();
let [t] = await sys<{ id: string }>(`select id from tenants where is_demo limit 1`);
if (!t) {
  const [a] = await sys<{ id: string }>(`insert into agencies (name) values ('Test') returning id`);
  await seedDemoTenant(a.id);
  [t] = await sys<{ id: string }>(`select id from tenants where is_demo limit 1`);
  console.log("demo seeded", (Date.now() - t0) / 1000, "s");
}
const s = await seedDemoBehaviour(t.id);
console.log("behaviour", s, (Date.now() - t0) / 1000, "s");
const o = await overview(t.id, 90);
console.log("overview", JSON.stringify({ ...o, fixes: o.fixes.slice(0, 3) }, null, 1).slice(0, 2500));
const p = await pages(t.id, { days: 90 });
console.log("pages", p.pages.slice(0, 6));
console.log("attention /emi", (await attention(t.id, "/emi", { days: 90 })));
console.log("attention /emi paid", (await attention(t.id, "/emi", { days: 90, channel: "paid" })).sections);
const h = await heatmap(t.id, "/dealers", "mobile", "click", { days: 90 });
console.log("heat", h.total, h.enough, h.elements.slice(0, 3).map((e) => [e.selector, e.n, e.points.length]));
console.log("scroll", (await heatmap(t.id, "/", "desktop", "scroll", { days: 90 })).scroll.slice(0, 6));
const j = await journeys(t.id, { days: 90 });
console.log("journeys", j.sessions, j.baseConversion, j.pages.slice(0, 5), j.topPaths.slice(0, 3));
const st = await runStudy(t.id, { channels: ["seo", "paid", "direct"], days: 90, device: "all", pages: [], includeSynthetic: true });
console.log("study cohorts", st.cohorts.map((c) => [c.channel, c.sessions, c.cr, c.eqiMedian, c.friction?.F]));
console.log("findings", st.findings.length, st.findings.slice(0, 5));
console.log("notes", st.notes);
console.log("total", (Date.now() - t0) / 1000, "s");
process.exit(0);
