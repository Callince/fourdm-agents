/* eslint-disable @typescript-eslint/no-explicit-any */
// The brand relevance gate, end to end: a coffee brand whose stores hold rankings and keyword-tool rows for unrelated,
// high-volume keywords (what an earlier run with a wrong competitor left behind). Nothing unrelated may reach the
// competitive gaps, the clusters, the portfolio, the tracked list or any document — and the stale rows are deleted.
//   SCM_DATA_DIR=$(mktemp -d) SCM_LLM=off SCM_PROVIDERS=off SCM_AUTO_PULL=off SCM_SCHEDULER=off node --conditions=react-server --import tsx scripts/relevance-test.mts
import assert from "node:assert/strict";
import { fixture } from "./_fixture.mts";
import { sysOne, tx } from "@/server/db";
import { runAgent } from "@/server/agents/pipeline";
import { createTenant } from "@/server/tenants";
import { judgeKeywords, scrubModel } from "@/server/relevance";
import { getCampaign } from "@/server/campaigns";

await fixture();
const agency = (await sysOne<{ id: string }>(`select id from agencies limit 1`))!;
const t = await createTenant(agency.id, { name: "Kaapi House", domain: "kaapi.example", industry: "Coffee" });
const c = (await sysOne<{ id: string }>(
  `insert into campaigns (tenant_id, name, brand, category, brand_url, start_date, end_date, geography, competitors, objective, seed_keywords, brand_terms, scope, status, is_demo)
   values ($1,'Kaapi test','Kaapi House','Coffee','https://kaapi.example', current_date, current_date + 179, 'India — Chennai', $2, 'Grow organic sales', $3, $4, '["onpage","technical"]', 'connected', false) returning id`,
  [t.id, JSON.stringify([{ name: "Rival Roast", url: "https://rival.example" }]), JSON.stringify(["filter coffee powder", "instant coffee", "coffee decoction"]), JSON.stringify(["Kaapi"])]))!;

const JUNK = ["sex", "sex position", "sex positions", "chia seeds", "chia seeds benefits", "keto diet plan", "how to lose weight fast", "pregnancy symptoms", "coffee casino"];
const GOOD = ["filter coffee powder", "instant coffee", "best instant coffee", "coffee decoction", "south indian filter coffee", "chicory coffee blend", "instant coffee price", "how to make filter coffee"];
const dk: Record<string, unknown>[] = [];
JUNK.forEach((k, i) => dk.push({ domain: "rival.example", is_brand: false, keyword: k, position: 1 + (i % 5), url: `https://rival.example/blog/${i}`, volume: 900000 - i * 1000 }));
GOOD.forEach((k, i) => dk.push({ domain: "rival.example", is_brand: false, keyword: k, position: 2 + (i % 4), url: `https://rival.example/coffee/${i}`, volume: 20000 - i * 1000 }));
GOOD.slice(0, 3).forEach((k, i) => dk.push({ domain: "kaapi.example", is_brand: true, keyword: k, position: 9 + i, url: `https://kaapi.example/p/${i}`, volume: 20000 - i * 1000 }));
await tx([t.id], async (q) => {
  await q.q(`insert into domain_keywords (tenant_id, campaign_id, domain, is_brand, keyword, position, url, volume, source)
             select $1, $2, x.domain, x.is_brand, x.keyword, x.position, x.url, x.volume, 'dataforseo' from jsonb_to_recordset($3::jsonb) as x(domain text, is_brand boolean, keyword text, position float8, url text, volume float8)`, [t.id, c.id, JSON.stringify(dk)]);
  await q.q(`insert into kw_metrics (tenant_id, keyword, geo, volume, difficulty, source)
             select $1, x.keyword, 'IN', x.volume, 20, 'dataforseo' from jsonb_to_recordset($2::jsonb) as x(keyword text, volume float8)`, [t.id, JSON.stringify([...JUNK.map((k) => ({ keyword: k, volume: 800000 })), ...GOOD.map((k) => ({ keyword: k, volume: 15000 }))])]);
});

const bad = /\b(sex|chia|keto|pregnancy|casino|lose weight)\b/i;
const run = async (agent: "competitors" | "keywords") => {
  const ok = await runAgent(t.id, c.id, agent);
  const row = await tx([t.id], (q) => q.one<{ status: string; error: string | null; output: Record<string, any>; markdown: string; log: { msg: string }[] }>(`select status, error, output, markdown, log from agent_runs where campaign_id = $1 and agent = $2`, [c.id, agent]));
  if (!ok || row?.status !== "done") { console.log((row?.log ?? []).map((l) => "   " + l.msg).join("\n")); throw new Error(`${agent} failed: ${row?.error}`); }
  return row!;
};

// 1 — the code verdicts
const camp = await getCampaign(t.id, c.id);
const j = await judgeKeywords(t.id, camp, [...JUNK, ...GOOD]);
for (const k of JUNK) assert.equal(j.verdicts.get(k)?.verdict, "off", `"${k}" must be off`);
for (const k of GOOD) assert.ok(["core", "adjacent"].includes(j.verdicts.get(k)!.verdict), `"${k}" must be kept (${j.verdicts.get(k)?.verdict})`);
assert.deepEqual(j.anchors, ["coffee"]);
console.log("  ✓ code gate: every unrelated keyword is off, every coffee keyword is kept, whatever the volume");

// 2 — competitive intelligence: gaps, clusters and share of voice
const comp = await run("competitors");
assert.ok(comp.output.has_data, "the on-topic rankings still give a share of voice");
assert.ok(!bad.test(JSON.stringify(comp.output)), "an unrelated keyword reached the competitive-intelligence output");
assert.ok(!bad.test(comp.markdown), "an unrelated keyword reached the competitive-intelligence document");
assert.ok(comp.output.keyword_gap.missing.length >= 3 && comp.output.keyword_gap.missing.every((m: any) => /coffee/.test(m.keyword)), "the gaps are the coffee keywords");
const left = await tx([t.id], (q) => q.q<{ keyword: string }>(`select distinct keyword from domain_keywords where campaign_id = $1`, [c.id]));
assert.ok(left.length === GOOD.length && left.every((r) => !bad.test(r.keyword)), "the stale unrelated rankings are deleted");
console.log(`  ✓ competitors: ${comp.output.keyword_gap.missing.length} gaps, all on-topic; ${JUNK.length} stale unrelated rankings deleted`);

// 3 — keyword selection: portfolio, clusters, tracked list
const kw = await run("keywords");
assert.ok(kw.output.portfolio.length >= 5, `a portfolio is still built (${kw.output.portfolio.length})`);
assert.ok(!bad.test(JSON.stringify({ p: kw.output.portfolio, c: kw.output.clusters, e: kw.output.excluded, a: kw.output.actions })), "an unrelated keyword reached the keyword-selection output");
assert.ok(!bad.test(kw.markdown), "an unrelated keyword reached the keyword-selection document");
const tracked = await tx([t.id], (q) => q.q<{ keyword: string }>(`select keyword from tracked_keywords where campaign_id = $1`, [c.id]));
assert.ok(tracked.length > 0 && tracked.every((r) => !bad.test(r.keyword)), "the tracked list is on-topic");
const metrics = await tx([t.id], (q) => q.q<{ keyword: string }>(`select distinct keyword from kw_metrics where tenant_id = $1`, [t.id]));
assert.ok(metrics.every((r) => !bad.test(r.keyword)), "the stale unrelated keyword-tool rows are deleted");
console.log(`  ✓ keywords: ${kw.output.portfolio.length} portfolio keywords in ${kw.output.clusters.length} clusters, ${tracked.length} tracked — all on-topic; stale keyword-tool rows deleted`);

// 4 — a model reply that names an inappropriate term loses that sentence
const r = scrubModel({ text: "", json: { summary: "Coffee decoction leads the plan. Also write about sex positions for traffic. Instant coffee follows.", ideas: ["filter coffee guide", "casino night coffee"] } } as any, camp);
assert.equal((r.json as any).summary, "Coffee decoction leads the plan. Instant coffee follows.");
assert.deepEqual((r.json as any).ideas, ["filter coffee guide"]);
console.log("  ✓ model wording: a sentence or list item naming an inappropriate term is removed");
console.log("relevance: all checks passed");
process.exit(0);
