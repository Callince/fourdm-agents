/**
 * Research module test. Run against a COPY of the template DB:
 *   cp -R $TEMPLATE $SCRATCH/research-db
 *   AUDIENCE_DATA_DIR=$SCRATCH/research-db node --conditions=react-server --import tsx scripts/research-test.mts [--live]
 * Default: every assessment's compute(), chart/fact validation, rule-based narrative + number verifier,
 * keyword routing and one full job on the rules path (model keys hidden via HOME).
 * --live: also market connectors and real model narration (Brand Uplift on Anthropic + one Deep Research question).
 */
import os from "node:os";
import { sys } from "@/server/db";
import { ASSESSMENTS, computeInternal, enrich } from "@/server/assessments/registry";
import type { AssessmentResult } from "@/server/assessments/types";
import type { ChartSpec } from "@/components/ui/charts";
import { buildPrompt, narrateInsight, rulesNarrative, systemFor } from "@/server/research/narrate";
import { verifyNarrative } from "@/server/research/verify";
import { keywordRoute, extractFocus } from "@/server/research/route-question";
import { createJob, getJob, merge } from "@/server/research/jobs";

const LIVE = process.argv.includes("--live");
if (!LIVE) process.env.HOME = "/nonexistent-home-for-tests"; // hide ~/.config/fourdm/connectors.json → rules path
for (const k of ["OPENROUTER_API_KEY", "ANTHROPIC_API_KEY"]) if (!LIVE) delete process.env[k];

let failures = 0;
const ok = (cond: unknown, msg: string) => {
  if (!cond) { failures++; console.log(`   ✗ ${msg}`); }
};

const TYPES = new Set(["area", "line", "bar", "hbar", "stacked", "donut", "barlist", "funnel", "heatmap", "table"]);
function checkChart(c: ChartSpec, where: string) {
  ok(TYPES.has(c.type), `${where}: chart type ${c.type}`);
  ok(Array.isArray(c.data), `${where}: chart data is an array`);
  ok(c.title, `${where}: chart has a title`);
  if (!c.data.length) return;
  const row = c.data[0];
  if (c.type === "heatmap") {
    ok(c.rows?.length && c.cols?.length, `${where}: heatmap rows/cols`);
    ok((c.x ?? "row") in row && "col" in row && (c.value ?? "value") in row, `${where}: heatmap keys`);
    return;
  }
  if (c.type === "table") { ok(Object.keys(row).length >= 2, `${where}: table has ≥2 columns`); return; }
  const x = c.x ?? "label";
  ok(x in row, `${where}: x key "${x}" present in data (${c.title})`);
  for (const s of c.series?.length ? c.series : [{ key: "value" }]) ok(c.data.some((d) => s.key in d), `${where}: series "${s.key}" present (${c.title})`);
  for (const d of c.data) for (const s of c.series ?? []) if (s.key in d) ok(typeof d[s.key] === "number" && Number.isFinite(d[s.key] as number), `${where}: series "${s.key}" numeric (${c.title})`);
}
function checkResult(r: AssessmentResult, key: string) {
  ok(r.facts.length > 0, `${key}: has facts`);
  r.facts.forEach((f, i) => {
    ok(f.id === `F${i + 1}`, `${key}: fact ids sequential (${f.id})`);
    ok(typeof f.value === "string" || Number.isFinite(f.value), `${key}: ${f.id} value finite`);
    ok(/^(event_rollup:|session_rollup$|visitor_features$|deal_outcomes$|leads$|dataforseo:|ahrefs:)/.test(f.source), `${key}: ${f.id} source ${f.source}`);
  });
  ok(r.charts.length > 0, `${key}: has charts`);
  r.charts.forEach((c) => checkChart(c, key));
  ok(["low", "medium", "high"].includes(r.confidence), `${key}: confidence`);
  const ids = new Set(r.facts.map((f) => f.id));
  for (const h of r.highlights) for (const m of h.matchAll(/\[(F\d+)\]/g)) ok(ids.has(m[1]), `${key}: highlight cites existing ${m[1]}`);
  for (const k of r.kpis) ok(!k.factId || ids.has(k.factId), `${key}: kpi fact ${k.factId}`);
}

const tenantId = (await sys<{ id: string }>("select id from tenants"))[0].id;
const now = Date.now();
const P60 = { from: new Date(now - 60 * 864e5).toISOString(), to: new Date(now + 3600e3).toISOString(), compareFrom: new Date(now - 120 * 864e5).toISOString(), compareTo: new Date(now - 60 * 864e5).toISOString() };
console.log(`tenant ${tenantId} · mode ${LIVE ? "LIVE" : "offline (rules path)"} · home ${os.homedir()}`);

// 1 ── every assessment
const results: Record<string, AssessmentResult> = {};
for (const a of ASSESSMENTS) {
  const t0 = Date.now();
  const f0 = failures;
  try {
    let r = await computeInternal(tenantId, a.key, { ...P60, ...(a.key === "geo_quality" || a.key === "lead_seriousness" ? { focus: { city: "Chennai" } } : {}) });
    if (a.enrich) r = await enrich(tenantId, a.key, P60, r);
    results[a.key] = r;
    checkResult(r, a.key);
    const narrative = rulesNarrative({ title: a.name, result: r });
    const v = verifyNarrative(narrative, r.facts, [...r.caveats, ...r.next]);
    ok(v.unverified === 0, `${a.key}: rules narrative has ${v.unverified} unverified numbers: ${v.citations.filter((c) => c.type === "unverified").map((c) => (c as { text: string }).text).join(", ")}`);
    ok(v.unknownRefs.length === 0, `${a.key}: rules narrative unknown refs ${v.unknownRefs}`);
    console.log(`${failures === f0 ? "✓" : "✗"} ${a.key.padEnd(18)} ${String(Date.now() - t0).padStart(4)}ms  facts=${r.facts.length} charts=${r.charts.length} kpis=${r.kpis.length} conf=${r.confidence} · verified ${v.checked} numbers`);
  } catch (e) {
    failures++;
    console.log(`✗ ${a.key} threw: ${(e as Error).stack}`);
  }
}

// 2 ── an empty period must not throw
for (const a of ASSESSMENTS) {
  try {
    const r = await computeInternal(tenantId, a.key, { from: "2020-01-01T00:00:00Z", to: "2020-01-08T00:00:00Z" });
    ok(Array.isArray(r.facts) && Array.isArray(r.charts), `${a.key}: empty period returns arrays`);
  } catch (e) {
    failures++;
    console.log(`✗ ${a.key} threw on an empty period: ${(e as Error).message}`);
  }
}
console.log(`✓ empty-period run for all ${ASSESSMENTS.length} assessments`);

// 3 ── custom cohort with explicit rules
const cohort = await computeInternal(tenantId, "custom_cohort", { ...P60, cohort: { rules: { combinator: "and", rules: [{ field: "primary_device", op: "=", value: "desktop" }, { field: "affinity.range", op: ">=", value: 2 }] } } });
checkResult(cohort, "custom_cohort(rules)");
console.log(`✓ custom cohort: ${cohort.facts[0].value} → ${cohort.facts[1].value} visitors`);

// 4 ── verifier catches invented numbers
const fx = results.engagement_depth.facts;
const bad = verifyNarrative(`Sessions reached ${fx[0].value} [F1] and the engaged rate was 91.3% [F3], up 12.4 pts [F99].`, fx);
ok(bad.unverified >= 2, `verifier flags invented numbers (got ${bad.unverified})`);
ok(bad.unknownRefs.includes("F99"), "verifier flags unknown fact ids");
const good = verifyNarrative(`Engaged rate ${fx[2].value}% [F3]; roughly ${Math.round(Number(fx[2].value))}% engaged; 95% CI shown; on 10 Aug.`, fx);
ok(good.unverified === 0, `verifier accepts rounding and ignores CI/date (got ${good.unverified})`);
console.log(`✓ verifier: flagged ${bad.unverified} invented numbers + unknown ref; accepted rounding`);

// 5 ── routing + focus + merge
const q1 = "Why are Chennai leads converting less?";
const focus = await extractFocus(tenantId, q1);
const keys = keywordRoute(q1, focus);
ok(focus?.city === "Chennai", `focus extraction (${JSON.stringify(focus)})`);
ok(keys.includes("geo_quality") && keys.includes("lead_seriousness"), `keyword routing → ${keys}`);
const m = merge(keys.map((k) => ({ key: k, name: k, result: results[k] })));
ok(m.result.facts.every((f, i) => f.id === `F${i + 1}`), "merged facts renumbered");
const mv = verifyNarrative(rulesNarrative({ title: q1, result: m.result, sections: m.sections, question: q1 }), m.result.facts, [...m.result.caveats, ...m.result.next]);
ok(mv.unverified === 0 && mv.unknownRefs.length === 0, `merged rules narrative verifies (${mv.unverified} unverified, refs ${mv.unknownRefs})`);
console.log(`✓ routing "${q1}" → ${keys.join(", ")} · focus ${focus?.city} · merged ${m.result.facts.length} facts`);

// 5b ── prompt construction (what the model would receive) + insight rules path
{
  const r = results.brand_uplift;
  const prompt = buildPrompt({ question: "Did the campaign work?", title: "Brand Uplift Study", method: "geo DiD", period: "x", confidence: r.confidence, facts: r.facts, caveats: r.caveats });
  const sys = systemFor("brand_uplift", false);
  ok(!/event_id|session_id|anon_id/.test(prompt), "prompt contains no raw identifiers");
  ok(prompt.includes("F19 | DiD estimate") && prompt.includes("CODE-COMPUTED CONFIDENCE: low"), "prompt carries the facts table and code confidence");
  ok(/Threats to validity/.test(sys) && /Never state or imply that the campaign caused/.test(sys), "uplift system prompt forbids causal claims and requires threats");
  console.log(`✓ uplift prompt: ${prompt.length} chars, ${r.facts.length} facts; system prompt ${sys.length} chars`);
  const ins = await narrateInsight(tenantId, "Mobile evening researchers", results.time_device.facts.slice(0, 5));
  const iv = verifyNarrative(ins.text, results.time_device.facts.slice(0, 5));
  ok(ins.narratedBy === (LIVE ? ins.narratedBy : "rules") && iv.unverified === 0, `insight narration (${ins.narratedBy}, ${iv.unverified} unverified)`);
  console.log(`✓ insight (${ins.narratedBy}): ${ins.text.slice(0, 140)}…`);
}

// 6 ── full jobs through the runner
async function waitJob(id: string, maxMs = 300_000) {
  const t0 = Date.now();
  for (;;) {
    const j = (await getJob(tenantId, id)) as Record<string, unknown>;
    if (j.status === "done" || j.status === "failed") return j;
    if (Date.now() - t0 > maxMs) throw new Error(`job ${id} timed out`);
    await new Promise((r) => setTimeout(r, 400));
  }
}
const jobs: [string, Parameters<typeof createJob>[0]][] = [
  ["assessment: form_friction", { tenantId, userId: null, assessment: "form_friction", params: P60 }],
  ["deep research", { tenantId, userId: null, question: q1, params: P60 }],
];
if (LIVE) jobs.push(["assessment: brand_uplift (Anthropic)", { tenantId, userId: null, assessment: "brand_uplift", params: P60 }]);
for (const [label, input] of jobs) {
  const { id } = await createJob(input);
  const j = await waitJob(id);
  const steps = (j.steps as { key: string; status: string; detail?: string }[]).map((s) => `${s.key}:${s.status}`).join(" ");
  const v = j.verification as { checked: number; unverified: number };
  ok(j.status === "done", `${label}: status ${j.status} ${j.error ?? ""}`);
  ok(j.narrative && (j.facts as unknown[]).length, `${label}: narrative + facts stored`);
  if (!LIVE) ok(j.narrated_by === "rules", `${label}: rules path when no key`);
  console.log(`✓ job ${label}: ${j.status} · narrated_by=${j.narrated_by} ${j.provider ? `(${j.provider}/${j.model} $${Number(j.cost_usd ?? 0).toFixed(4)})` : ""} · ${j.duration_ms}ms · ${steps} · verify ${v.checked} checked / ${v.unverified} unverified · conf ${j.confidence}`);
  if (LIVE || label.startsWith("deep")) console.log("\n" + String(j.narrative).split("\n").map((l) => "   | " + l).join("\n") + "\n");
  if (v.unverified) console.log("   unverified:", (j.citations as { type: string; text?: string; snippet?: string }[]).filter((c) => c.type === "unverified").map((c) => `${c.text} … ${c.snippet}`));
  if (j.error) console.log("   error:", j.error);
}

// 7 ── market connectors (live only)
if (LIVE) {
  const { testDataForSEO, testAhrefs } = await import("@/server/connectors/market");
  console.log("DataForSEO test:", await testDataForSEO(tenantId));
  console.log("Ahrefs test:", await testAhrefs(tenantId));
}

// Representative facts for the report
const bu = results.brand_uplift;
console.log("\nBrand uplift key facts:");
for (const f of bu.facts.filter((f) => /DiD|Placebo|Design|Exposed regions|Holdout regions|window|Smallest|excludes/i.test(f.label)).slice(0, 18)) console.log(`   ${f.id} ${f.label}: ${f.value}${f.unit ? " " + f.unit : ""}`);

console.log(failures ? `\n${failures} FAILURE(S)` : "\nALL CHECKS PASSED");
process.exit(failures ? 1 : 0);
