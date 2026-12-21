// Whole-app check: the demo brand loaded the way the "Load demo brand" button does it (seed → data refresh → every module's
// demo rows), then every council section's facts, every module's headline summary, and a council read in rules mode.
//   BMM_DATA_DIR=$(mktemp -d) BMM_LLM=off BMM_PROVIDERS=off BMM_AUTO_PULL=off BMM_SCHEDULER=off node --conditions=react-server --import tsx scripts/integration-test.mts
import { fixture } from "./_fixture.mts";
import { tx } from "@/server/db";
import { seedDemo } from "@/server/demo";
import { activeCampaign } from "@/server/campaigns";
import { COUNCIL_SECTIONS, comparePeriod, daysIn, presetPeriod } from "@/lib/measure";
import type { Scope } from "@/server/measure/period";
import { dataVersion } from "@/server/measure/cache";
import { factsFor } from "@/server/measure/registry";
import { runCouncil, latestRun } from "@/server/council";

let failed = 0;
const ok = (cond: unknown, what: string, detail = "") => { if (!cond) failed++; console.log(`${cond ? "  ok  " : " FAIL "} ${what}${detail ? ` — ${detail}` : ""}`); };
const T0 = Date.now();
const { agencyId } = await fixture();
let t0 = Date.now();
const { tenantId, campaignId } = await seedDemo(agencyId);
ok(true, "demo brand loaded end to end", `${((Date.now() - t0) / 1000).toFixed(0)} s`);

const counts = await tx([tenantId], (q) => q.q<{ t: string; n: number }>(
  ["audience_plan", "narrative_map", "site_pages", "ga4_demo", "ad_demo", "seo_keywords", "seo_rank_history", "seo_work_log", "seg_fits", "brand_scores", "dim_entity", "fact_daily"]
    .map((t) => `select '${t}' t, count(*)::int n from ${t} where tenant_id = '${tenantId}'`).join(" union all ")));
for (const c of counts) ok(c.n > 0, `${c.t} has demo rows`, String(c.n));

const campaign = await activeCampaign(tenantId, campaignId);
const period = presetPeriod("brief", campaign)!;
const s: Scope = { tenantId, campaign, campaignId, period, compare: comparePeriod(period, "prev"), compareMode: "prev", days: daysIn(period) };
const v = await dataVersion(tenantId, campaignId);
ok(v !== "0" && v.split("|").length >= 6, "the cache version stamp is computed", v.slice(0, 120));

for (const sec of COUNCIL_SECTIONS) {
  t0 = Date.now();
  const p = await factsFor(s, sec.key);
  const ids = new Set(p.facts.map((f) => f.id));
  ok(p.facts.length >= 20 && ids.size === p.facts.length && p.areas.every((a) => a.ok), `facts for "${sec.label}"`, `${p.facts.length} facts, ${p.rules.findings.length} findings, ${p.gaps.length} gaps · ${p.areas.map((a) => `${a.key} ${a.ok ? a.facts : "FAILED " + a.error}`).join(", ")} · ${((Date.now() - t0) / 1000).toFixed(1)} s`);
  ok(p.rules.findings.every((f) => f.evidence.every((id) => ids.has(id))), `  findings of "${sec.label}" cite only facts in the table`);
}

const summaries: [string, () => Promise<unknown>][] = [
  ["perf", async () => (await import("@/server/measure/perf/summary")).summary(s)],
  ["funnel", async () => (await import("@/server/measure/funnel")).summary(s)],
  ["narratives", async () => (await import("@/server/measure/narratives")).summary(s)],
  ["site", async () => (await import("@/server/measure/site/facts")).summary(s)],
  ["segments", async () => (await import("@/server/measure/segments")).summary(s)],
  ["brand", async () => (await import("@/server/measure/brand")).summary(s)],
  ["seo", async () => (await import("@/server/measure/seo")).summary(s)],
];
for (const [k, f] of summaries) {
  t0 = Date.now();
  try { const r = await f(); ok(r && typeof r === "object", `summary: ${k}`, `${JSON.stringify(r).slice(0, 170)} · ${((Date.now() - t0) / 1000).toFixed(1)} s`); }
  catch (e) { ok(false, `summary: ${k}`, (e as Error).message); }
}

const pack = await factsFor(s, "overview");
const lines: string[] = [];
const run = await runCouncil({ tenantId, campaign, section: "overview", period, facts: pack.facts, rules: pack.rules, allow: pack.allow, log: (l) => lines.push(l) });
ok(run.mode === "rules" && !!run.synthesis?.headline && (run.synthesis?.findings.length ?? 0) >= 4, "council read with no model reachable is the rules read", `${run.synthesis?.findings.length} findings · "${run.synthesis?.headline?.slice(0, 140)}"`);
ok((await latestRun(tenantId, campaignId, "overview", period))?.id === run.id, "the read is stored and found again");
console.log("\n— the rules read —");
for (const f of run.synthesis?.findings ?? []) console.log(`  [${f.kind}] ${f.title}: ${f.body.slice(0, 200)}`);
console.log(failed ? `\n${failed} check(s) FAILED` : `\nAll checks passed in ${((Date.now() - T0) / 1000).toFixed(0)} s`);
process.exit(failed ? 1 : 0);
