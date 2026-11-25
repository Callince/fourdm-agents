// AIQ: knowledge index, retrieval, pandas analysis, pattern models, live reading, end-to-end answer. Scratch DB, no model.
//   PCM_DATA_DIR=<scratch> PCM_LLM=off PCM_ALLOW_LOCAL_SCRAPE=1 PCM_AIQ_MODEL_BUDGET_S=40 node --conditions=react-server --import tsx scripts/aiq-test.mts
import assert from "node:assert/strict";
import http from "node:http";
import { fixture } from "./_fixture.mts";
import { tx } from "@/server/db";
import { runAgent } from "@/server/agents/pipeline";
import { getCampaign } from "@/server/campaigns";
import { planItems } from "@/server/plan";
import { setLineBudget } from "@/server/plan-edit";
import { ensureIndex, queryTerms, search } from "@/server/aiq/index";
import { ask, confidence, ruleIntent, traceNumbers } from "@/server/aiq/ask";
import { seedDemo as seedAds } from "@/server/pastdata/demo";

let n = 0;
const ok = (m: string) => { n++; console.log("  ✓", m); };
const f = await fixture();
await seedAds(f.tenantId, f.campaignId);
for (const a of ["past", "objective", "budget", "algorithms", "benchmarks", "architect"] as const) await runAgent(f.tenantId, f.campaignId, a);
const c = await getCampaign(f.tenantId, f.campaignId);

// ── index ──
const a = await ensureIndex(f.tenantId, c);
assert.ok(a.rebuilt && a.chunks >= 30, `chunks ${a.chunks}`);
const b = await ensureIndex(f.tenantId, c);
assert.ok(!b.rebuilt && b.chunks === a.chunks);
ok(`knowledge base: ${a.chunks} passages built in ${a.ms} ms; unchanged data → no rebuild (${b.ms} ms)`);
const items = await planItems(f.tenantId, f.campaignId);
await setLineBudget(f.tenantId, c, items[0].id, items[0].budget + 100000, "free");
const c2 = await ensureIndex(f.tenantId, c);
assert.ok(c2.rebuilt, "a budget edit refreshes the index");
ok("editing the plan refreshes the knowledge base");

// ── retrieval ──
const t0 = Date.now();
const h1 = await search(f.tenantId, c.id, ["which platform and medium had the cheapest cost per lead in past campaigns"]);
const ms = Date.now() - t0;
assert.ok(h1.some((h) => h.source === "past"), "past data surfaces for a cost question");
const h2 = await search(f.tenantId, c.id, ["retargeting audience and narrative for the conversion line"]);
assert.ok(h2.some((h) => h.source === "plan:line" && /retarget/i.test(h.title + h.body)));
const h3 = await search(f.tenantId, c.id, ["what is the overall plan CPA"], { must: ["plan:totals", "brief"] });
assert.ok(h3.some((h) => h.source === "plan:totals") && h3.some((h) => h.source === "brief"));
assert.ok(new Set(h1.map((h) => h.source.split(":")[0])).size >= 2, "no single source crowds out the rest");
const edited = h3.find((h) => h.source === "plan:totals")!;
assert.match(edited.body.replace(/,/g, ""), new RegExp(String(c.budget.total + 100000)));
assert.deepEqual(queryTerms("What is the CPL of the Search campaign?"), ["cpl", "search", "campaign"]);
ok(`retrieval: past data, plan lines and totals found by wording in ${ms} ms; the edited total is what comes back`);

// ── intent, number tracing, confidence ──
const i1 = ruleIntent("Which campaigns worked best last year and can we hit 9000 leads?", c);
assert.ok(i1.past && i1.predict && !i1.sites.length);
const i2 = ruleIntent("How do I set up the lead form campaign in Ads Manager?", c);
assert.ok(!i2.past && !i2.predict);
assert.equal(ruleIntent("read http://localhost:9/x and http://10.0.0.1/", { ...c } as typeof c).sites.length, process.env.PCM_ALLOW_LOCAL_SCRAPE === "1" ? 2 : 0);
const tr = traceNumbers("CPL was ₹1,234 against 5,678 leads in 2025 [S3], roughly 999.", "cpl 1234.5 leads 5678");
assert.deepEqual([tr.total, tr.traced, tr.untraced], [3, 2, ["999"]]);
const lo = confidence({ hits: [], intent: i2, analysis: null, model: null, verdict: null, numbers: { total: 0, traced: 0 }, self: null, mode: "rules" });
const hi = confidence({ hits: h1, intent: i1, analysis: { has_data: true, rows: 5000 }, model: { reg: { holdout_accuracy: 0.96 }, clf: { holdout_accuracy: 0.97 } }, verdict: "supported", numbers: { total: 10, traced: 10 }, self: "high", mode: "llm" });
assert.equal(lo.level, "Low");
assert.equal(hi.level, "High");
assert.equal(confidence({ hits: h1, intent: i1, analysis: { has_data: true, rows: 5000 }, model: { reg: { holdout_accuracy: 0.96 } }, verdict: "unsupported", numbers: { total: 10, traced: 3 }, self: "high", mode: "llm" }).level === "High", false, "a failed check cannot be High");
ok("intent rules, number tracing and confidence scoring");

// ── end to end, no model ──
const wait = async (id: string, limit = 400) => {
  for (let k = 0; k < limit; k++) {
    const m = await tx([f.tenantId], (q) => q.one<{ status: string; answer: string | null; detail: any; steps: { msg: string }[]; error: string | null; ms: number }>(`select status, answer, detail, steps, error, ms from aiq_messages where id = $1`, [id]));
    if (m && m.status !== "running") return m;
    await new Promise((r) => setTimeout(r, 1000));
  }
  throw new Error("timed out");
};
const q1 = await ask(f.tenantId, c, null, "Which past campaigns gave the cheapest leads, and is the lead target in the plan realistic — what do the models predict?", "test");
const m1 = await wait(q1.messageId);
assert.equal(m1.status, "done", m1.error ?? "");
assert.equal(m1.detail.mode, "rules");
assert.ok(m1.detail.tools.analysis.rows > 1000);
assert.match(m1.answer!, /Measured history/);
assert.match(m1.answer!, /No model key is available/);
const mod = m1.detail.tools.model;
assert.ok(mod.reg && mod.clf, JSON.stringify(mod).slice(0, 300));
for (const k of ["reg", "clf"]) {
  assert.ok(mod[k].holdout_accuracy > 0.5 && mod[k].holdout_accuracy <= 1);
  assert.equal(mod[k].status, mod[k].holdout_accuracy >= 0.95 ? "ready" : "below_target", "status is exactly what the held-out weeks say");
  assert.ok(mod[k].holdout_accuracy >= mod[k].baseline_accuracy - 0.02, `${k} is not worse than its baseline`);
}
assert.ok(m1.detail.sources.length >= 4 && m1.detail.confidence.reasons.length >= 2);
ok(`answered with no model in ${(m1.ms / 1000).toFixed(0)}s: ${m1.detail.sources.length} sources, ${m1.detail.tools.analysis.rows} rows analysed; models on unseen weeks — leads ${(mod.reg.holdout_accuracy * 100).toFixed(1)}% (${mod.reg.status}), efficiency ${(mod.clf.holdout_accuracy * 100).toFixed(1)}% (${mod.clf.status}); confidence ${m1.detail.confidence.level}`);

const q2 = await ask(f.tenantId, c, q1.threadId, "And what is the forecast for the Search line?", "test");
const m2 = await wait(q2.messageId);
assert.equal(m2.status, "done");
assert.ok(m2.steps.some((s) => /already trained/.test(s.msg)) && m2.steps.some((s) => /already computed/.test(s.msg)), "the second question reuses the models and the analysis");
assert.ok(m2.ms < m1.ms / 2);
ok(`follow-up in the same conversation reuses the trained models and analysis (${(m2.ms / 1000).toFixed(1)}s)`);

// ── live reading: Scrapy against a local page ──
const srv = http.createServer((req, res) => {
  if (req.url === "/robots.txt") { res.writeHead(404); return res.end(); }
  res.writeHead(200, { "content-type": "text/html" });
  res.end(`<html><head><title>Zentro Motors — Festive Offer</title><meta name="description" content="Zentro S9 electric scooter: festive exchange bonus"></head><body><h1>Zentro S9 at ₹89,999</h1><h2>Exchange bonus of ₹7,500 till Diwali</h2><p>${"Book a test ride today and get a free helmet. ".repeat(30)}</p><a href="/book">Book a test ride</a><form><input name="phone"></form></body></html>`);
});
await new Promise<void>((r) => srv.listen(0, "127.0.0.1", r));
const port = (srv.address() as { port: number }).port;
const q3 = await ask(f.tenantId, c, null, `What is this competitor offering on its site right now? http://127.0.0.1:${port}/`, "test");
const m3 = await wait(q3.messageId);
srv.close();
assert.equal(m3.status, "done", m3.error ?? "");
const live = await tx([f.tenantId], (q) => q.q<{ title: string; body: string }>(`select title, body from aiq_chunks where campaign_id = $1 and source like 'scrape:%'`, [c.id]));
assert.ok(live.length >= 1 && /Exchange bonus/.test(live[0].body), m3.steps.map((s) => s.msg).join(" | "));
assert.ok(m3.detail.sources.some((s: { source: string }) => s.source.startsWith("scrape:")));
await ensureIndex(f.tenantId, c);
assert.ok((await tx([f.tenantId], (q) => q.one<{ n: number }>(`select count(*)::int n from aiq_chunks where campaign_id = $1 and source like 'scrape:%'`, [c.id])))!.n >= 1, "live readings survive an index refresh");
ok(`live reading: the page was read (${Object.values(m3.detail.tools.scrape as Record<string, { method: string }>)[0].method}), stored as a passage and cited`);

console.log(`\nAIQ OK — ${n} checks`);
process.exit(0);
