// Slice B1 — performance & explorer: the lens engine, the summary, the campaign detail, the fact pack and the cache,
// against a scratch database holding the demo brand. No model, no provider, no network.
//   BMM_DATA_DIR=$(mktemp -d) BMM_LLM=off BMM_PROVIDERS=off BMM_AUTO_PULL=off BMM_SCHEDULER=off PATH=$HOME/.local/node/bin:$PATH node --conditions=react-server --import tsx scripts/perf-test.mts
import { isDeepStrictEqual } from "node:util";
import { fixture } from "./_fixture.mts";
import { tx } from "@/server/db";
import { isBuilding, startBuild } from "@/server/agents/pipeline";
import { getCampaign } from "@/server/campaigns";
import { comparePeriod, daysIn, delta, ratio, type CompareMode, type LensKey, type Period } from "@/lib/measure";
import type { Scope } from "@/server/measure/period";
import { cached } from "@/server/measure/cache";
import { lensRows, filtersFromQuery, filtersKey } from "@/server/measure/perf/lens";
import { perfSummary, summary } from "@/server/measure/perf/summary";
import { campaignDetail } from "@/server/measure/perf/campaign";
import { perfFacts } from "@/server/measure/perf/facts";
import { lensSignificance, significanceOf } from "@/server/measure/perf/stats";
import { exportLens } from "@/server/measure/perf/export";
import { guardText } from "@/server/qa/guard";
import { fx, fxRate } from "@/server/features/fx";

let failed = 0;
const ok = (cond: unknown, what: string, detail = "") => { if (!cond) failed++; console.log(`${cond ? "  ok  " : " FAIL "} ${what}${detail ? ` — ${detail}` : ""}`); };
const near = (a: number | null | undefined, b: number | null | undefined, tol = 1e-9) => a != null && b != null && Math.abs(a - b) <= tol * Math.max(1, Math.abs(a), Math.abs(b));
const T0 = Date.now();

const { tenantId, campaignId } = await fixture();
const seeded = await tx([tenantId], (q) => q.one<{ n: number }>(`select count(*)::int n from fact_daily where campaign_id = $1`, [campaignId]));
if (!seeded?.n) {
  await (await import("@/server/connect/demo")).seedDemo(tenantId, campaignId);
  const started = await startBuild(tenantId, campaignId);
  ok(started.started, "the three stages start");
  while (isBuilding(campaignId)) await new Promise((r) => setTimeout(r, 500));
}
const campaign = await getCampaign(tenantId, campaignId);
const scope = (period: Period, mode: CompareMode = "prev"): Scope => ({ tenantId, campaign, campaignId, period, compare: comparePeriod(period, mode), compareMode: mode, days: daysIn(period) });
const WINDOW: Period = { from: campaign.start_date!, to: campaign.end_date! };
const S = scope(WINDOW);
ok(WINDOW.from === "2026-06-01" && WINDOW.to === "2026-11-30", "the demo brief window is the last six full months", `${WINDOW.from} → ${WINDOW.to}`);

type Tot = { spend: number; impressions: number; clicks: number; conversions: number };
const direct = (p: Period, extra = "", params: unknown[] = []) => tx([tenantId], (q) => q.q<Tot & { platform: string }>(
  `select platform, sum(spend)::float8 spend, sum(impressions)::float8 impressions, sum(clicks)::float8 clicks, sum(conversions)::float8 conversions
     from fact_daily where campaign_id = $1 and date between $2::date and $3::date ${extra} group by 1`, [campaignId, p.from, p.to, ...params]));
const add = (rows: Tot[]): Tot => rows.reduce((t, r) => ({ spend: t.spend + r.spend, impressions: t.impressions + r.impressions, clicks: t.clicks + r.clicks, conversions: t.conversions + r.conversions }), { spend: 0, impressions: 0, clicks: 0, conversions: 0 });

// 1. platform lens = a direct sum of fact_daily
const plat = await lensRows(S, { lens: "platform" });
const dir = await direct(WINDOW);
ok(plat.rows.length === dir.length && plat.rows.length >= 2, "platform lens returns one row per platform", plat.rows.map((r) => `${r.label} ${Math.round(r.spend)}`).join(", "));
for (const d of dir) {
  const r = plat.rows.find((x) => x.key === d.platform);
  ok(r && near(r.spend, d.spend) && r.impressions === d.impressions && r.clicks === d.clicks && r.conversions === d.conversions, `platform ${d.platform} equals the direct SQL sum`, r ? `spend ${r.spend.toFixed(2)} vs ${d.spend.toFixed(2)}` : "missing");
}
const dt = add(dir);
ok(near(plat.total.spend, dt.spend) && plat.total.impressions === dt.impressions && plat.total.conversions === dt.conversions, "the total equals the direct SQL total", `spend ${plat.total.spend.toFixed(2)}`);
ok(near(plat.total.ctr, dt.clicks / dt.impressions) && near(plat.total.cpa, dt.spend / dt.conversions) && near(plat.total.cpm, (dt.spend / dt.impressions) * 1000), "CTR, CPA and CPM of the total are the ratios of the sums");
ok(near(plat.rows.reduce((t, r) => t + (r.spend_share ?? 0), 0), 1), "shares of spend add up to one");
ok(plat.total.sessions != null && plat.total.sessions > 0 && plat.rows.every((r) => r.sessions != null), "GA4 sessions are attached at platform level", String(plat.total.sessions));
ok(plat.total.roas === null && plat.rows.every((r) => r.roas === null), "ROAS is null (not 0) when the platforms record no revenue");
ok(plat.coverage.first === WINDOW.from && plat.coverage.last === WINDOW.to && plat.coverage.days_with_data === 183, "coverage names the first and last day with data", JSON.stringify(plat.coverage));

// 2. rows add up to the total, on every lens
const LENS: LensKey[] = ["platform", "medium", "device", "geo", "campaign", "campaign_type", "objective", "funnel_stage", "adset", "audience", "audience_type", "theme", "sub_theme", "hook", "offer", "format", "ad", "month", "week", "weekday"];
const counts: string[] = [];
for (const lens of LENS) {
  const r = await lensRows(S, { lens, limit: 2000 });
  const sum = add(r.rows);
  const same = near(sum.spend, r.total.spend, 1e-7) && near(sum.impressions, r.total.impressions) && near(sum.clicks, r.total.clicks) && near(sum.conversions, r.total.conversions) && near(r.total.spend, dt.spend, 1e-7);
  if (!same) ok(false, `lens ${lens}: rows add up to the total and the total is the period total`, `rows ${sum.spend.toFixed(2)} total ${r.total.spend.toFixed(2)} period ${dt.spend.toFixed(2)}`);
  counts.push(`${lens} ${r.rows.length}`);
  if (lens === "ad") ok(r.rows.length > 20 && r.total.sessions === null && r.rows.every((x) => x.sessions === null) && r.gaps.some((g) => g.includes("GA4")), "GA4 columns are null (never 0) below campaign level, with the reason");
  if (lens === "weekday") ok(r.rows.map((x) => x.label).join(",") === "Mon,Tue,Wed,Thu,Fri,Sat,Sun", "weekdays run Monday to Sunday", r.rows.map((x) => x.label).join(","));
  if (lens === "week") ok(r.rows.every((x) => /^Week of \d{1,2} [A-Z][a-z]{2}$/.test(x.label)) && r.rows[0].key < r.rows[1].key, "weeks are labelled 'Week of 12 May' in calendar order", r.rows[0].label);
  if (lens === "month") ok(r.rows.map((x) => x.key).join(",") === "2026-06,2026-07,2026-08,2026-09,2026-10,2026-11" && r.rows[0].sessions != null, "months are YYYY-MM with GA4 attached", r.rows.map((x) => x.label).join(", "));
  if (lens === "theme") ok(r.rows.length > 3 && r.gaps.some((g) => g.startsWith("Narratives have not been classified yet")), "theme falls back to the ad's own message and says narratives are not classified", `${r.rows.length} messages`);
  if (lens === "hook") ok(r.rows.length === 1 && r.rows[0].label === "Not classified" && r.gaps.some((g) => g.includes("open Narratives to classify them")), "hook has one 'Not classified' row and the gap line");
  if (lens === "medium") ok(r.source === "ad_rows" && r.rows.some((x) => x.key === "Search") && r.rows.some((x) => x.key === "Instagram Reels") && r.total.sessions === null, "medium reads ad_rows", r.rows.map((x) => x.label).join(", "));
  if (lens === "campaign") ok(r.rows.length === 12 && r.rows.every((x) => x.key.includes("::") && !x.label.includes("::")) && r.rows[0].spend >= r.rows[1].spend, "campaign keys carry the platform, labels do not, largest spend first", `${r.rows[0].label}`);
}
ok(true, "rows add up to the total on all twenty lenses", counts.join(", "));

// 3. filters: AND across lenses, OR inside
const fMeta = await lensRows(S, { lens: "campaign", filters: { platform: ["meta"], funnel_stage: ["conversion", "retargeting"] } });
const dMeta = add(await direct(WINDOW, `and platform = 'meta' and campaign in (select campaign from dim_entity where campaign_id = $1 and level = 'campaign' and platform = 'meta' and funnel_stage in ('conversion','retargeting'))`));
ok(fMeta.rows.length > 0 && fMeta.rows.every((r) => r.key.startsWith("meta::")) && near(fMeta.total.spend, dMeta.spend, 1e-7), "filters narrow the rows (platform AND funnel stage)", `${fMeta.rows.length} campaigns, spend ${fMeta.total.spend.toFixed(0)}`);
ok(near(fMeta.rows.reduce((t, r) => t + (r.spend_share ?? 0), 0), dMeta.spend / dt.spend, 1e-7), "share of spend stays a share of the unfiltered period total");
const fq = filtersFromQuery(new URLSearchParams("f.platform=meta|google_ads&f.funnel_stage=&f.nonsense=x&lens=campaign"));
ok(JSON.stringify(fq) === JSON.stringify({ platform: ["meta", "google_ads"], funnel_stage: [""] }) && filtersKey(fq) === "funnel_stage=&platform=google_ads|meta", "f.<lens>=a|b parses to filters; unknown lenses are dropped", JSON.stringify(fq));
let threw = false; try { await lensRows(S, { lens: "x'; drop table fact_daily; --" as LensKey }); } catch { threw = true; }
ok(threw, "an unknown lens is refused, never put into SQL");

// 4. the second lens: cells add up to their row
const m2 = await lensRows(S, { lens: "platform", by2: "funnel_stage" });
let cellsOk = !!m2.by2 && m2.by2.keys.length >= 3;
for (const r of m2.rows) { const c = Object.values(m2.by2?.cells[r.key] ?? {}); const sm = add(c); cellsOk &&= near(sm.spend, r.spend, 1e-7) && near(sm.impressions, r.impressions) && near(sm.conversions, r.conversions); }
ok(cellsOk, "by2 cells add up to the row totals", `${m2.rows.length} × ${m2.by2?.keys.join(", ")}`);
const m3 = await lensRows(S, { lens: "medium", by2: "month", filters: { platform: ["meta"] } });
ok(!!m3.by2 && m3.by2.keys.join(",") === "2026-06,2026-07,2026-08,2026-09,2026-10,2026-11" && m3.rows.every((r) => near(add(Object.values(m3.by2!.cells[r.key])).spend, r.spend, 1e-7)), "medium × month on a filtered platform holds the same identity");

// 5. medium converts currency exactly as the features stage does
const usdPerInr = fxRate("INR", "USD", await fx())!; // whatever the one currency table holds today
const medBase = await lensRows(S, { lens: "medium" });
ok(near(medBase.total.spend, dt.spend, 1e-7), "medium total (ad_rows, converted) equals the fact_daily total", `${medBase.total.spend.toFixed(2)}`);
const an = medBase.rows.find((r) => r.key === "Audience Network")!;
await tx([tenantId], (q) => q.q(`update ad_rows set currency = 'USD', spend = spend * $2::float8 where tenant_id = $1 and medium = 'Audience Network'`, [tenantId, usdPerInr]));
const medUsd = await lensRows(S, { lens: "medium" });
ok(near(medUsd.rows.find((r) => r.key === "Audience Network")?.spend, an.spend, 1e-6) && near(medUsd.total.spend, medBase.total.spend, 1e-6), "rows billed in USD come back in INR at the table's rate", `${an.spend.toFixed(2)}`);
await tx([tenantId], (q) => q.q(`update ad_rows set currency = 'XXX' where tenant_id = $1 and medium = 'Audience Network'`, [tenantId]));
const medX = await lensRows(S, { lens: "medium" });
ok(!medX.rows.some((r) => r.key === "Audience Network") && medX.gaps.some((g) => g.includes("XXX") && g.includes("no reference rate")), "a currency with no rate is left out and named in the gaps", medX.gaps.find((g) => g.includes("XXX")));
await tx([tenantId], (q) => q.q(`update ad_rows set currency = 'INR', spend = spend / $2::float8 where tenant_id = $1 and medium = 'Audience Network'`, [tenantId, usdPerInr]));

// 6. zero denominators give null, never 0
await tx([tenantId], (q) => q.q(`insert into fact_daily (tenant_id, campaign_id, date, platform, campaign, adset, ad, spend, impressions, clicks, conversions) values ($1, $2, '2026-09-15', 'meta', 'ZZ_Zero_Delivery', '', '', 100, 0, 0, 0)`, [tenantId, campaignId]));
const zero = await lensRows(S, { lens: "campaign", filters: { campaign: ["meta::ZZ_Zero_Delivery"] } });
const z = zero.rows[0];
ok(zero.rows.length === 1 && z.spend === 100 && z.impressions === 0 && z.ctr === null && z.cpm === null && z.cpc === null && z.cvr === null && z.cpa === null && z.roas === null && z.engagement_rate === null && z.view_rate === null
  && zero.total.ctr === null && zero.total.cpa === null, "a filter with zero impressions returns null ratios", JSON.stringify({ ctr: z?.ctr, cpm: z?.cpm, cpa: z?.cpa }));
await tx([tenantId], (q) => q.q(`delete from fact_daily where campaign_id = $1 and campaign = 'ZZ_Zero_Delivery'`, [campaignId]));

// 7. summary deltas against independently computed values, for two periods
for (const p of [WINDOW, { from: "2026-09-01", to: "2026-09-30" }] as Period[]) {
  const sc = scope(p), cmp = sc.compare!;
  const sum = await perfSummary(sc);
  const a = add(await direct(p)), b = add(await direct(cmp));
  const k = sum.kpis;
  const want = { spend: delta(a.spend, b.spend), conversions: delta(a.conversions, b.conversions), ctr: delta(ratio(a.clicks, a.impressions), ratio(b.clicks, b.impressions)), cpa: delta(ratio(a.spend, a.conversions), ratio(b.spend, b.conversions)), cpm: delta(ratio(a.spend, a.impressions)! * 1000, ratio(b.spend, b.impressions)! * 1000) };
  const same = (Object.keys(want) as (keyof typeof want)[]).every((m) => near(k[m].now, want[m].now, 1e-7) && near(k[m].before, want[m].before, 1e-7) && near(k[m].change, want[m].change, 1e-7));
  ok(same, `summary ${p.from} → ${p.to}: spend, conversions, CTR, CPA and CPM deltas equal independent SQL (compare ${cmp.from} → ${cmp.to})`, `spend ${k.spend.now?.toFixed(0)} vs ${k.spend.before?.toFixed(0)} (${((k.spend.change ?? 0) * 100).toFixed(1)}%), CPA ${k.cpa.now?.toFixed(1)} vs ${k.cpa.before?.toFixed(1)}`);
  ok(sum.daily.length === daysIn(p) && sum.compare_daily.length === daysIn(p) && near(sum.daily.reduce((t, d) => t + (d.spend ?? 0), 0), a.spend, 1e-7) && near(sum.compare_daily.reduce((t, d) => t + (d.spend ?? 0), 0), b.spend, 1e-7), "daily and comparison series line up day for day and add up to the totals");
  ok(sum.platforms.length === 2 && sum.platforms.every((x) => x.d.spend.now === x.spend) && sum.mediums.length >= 5 && sum.campaigns.length === sum.campaigns_run.count && sum.top_campaigns.length === Math.min(10, sum.campaigns.length), "platforms carry deltas; mediums and every campaign are listed", `${sum.campaigns.length} campaigns, ${sum.campaigns_run.active_now} active, ${sum.campaigns_run.started_in_period} started, ${sum.campaigns_run.ended_in_period} ended`);
  ok(sum.kpis.reach.now != null && (sum.kpis.reach.basis === "observed" || (sum.kpis.reach.basis === "estimated" && sum.kpis.reach.high! >= sum.kpis.reach.low! && !!sum.kpis.reach.note)), "reach carries its basis (a floor with a range when no exact row exists)", `${sum.kpis.reach.basis} ${sum.kpis.reach.now} … ${sum.kpis.reach.high}`);
  ok(sum.trend && sum.trend.metrics.length === 6 && sum.concentration && sum.concentration.effective_n != null && near(sum.concentration.top1_share, sum.campaigns[0].spend / a.spend, 1e-7), "trend (six metrics) and concentration come from Python", `spend ${sum.trend?.metrics[0].direction}, ${sum.trend?.metrics.reduce((t, m) => t + m.anomalies.length, 0)} unusual days, effective n ${sum.concentration?.effective_n?.toFixed(2)}`);
  if (p === WINDOW) {
    const spentW = a.spend;
    ok(sum.pacing.planned === 6000000 && near(sum.pacing.spent, spentW, 1e-7) && near(sum.pacing.pct, spentW / 6000000, 1e-7) && sum.pacing.expected_pct === 1, "pacing: planned budget from the brief, spend in the window, window fully elapsed", `${(sum.pacing.pct! * 100).toFixed(1)}% spent`);
    ok(sum.campaigns.some((c) => c.started) && sum.campaigns.some((c) => c.ended) && sum.movers.spend.length > 0 && sum.stage_split.rows.length === 2, "starts, stops, movers and the stage split are present", `started ${sum.campaigns.filter((c) => c.started).map((c) => c.campaign).join(", ")}; ended ${sum.campaigns.filter((c) => c.ended).map((c) => c.campaign).join(", ")}`);
    ok(sum.gaps.some((g) => g.includes("no revenue")), "the missing revenue is stated as a gap");
  }
}
const heads = await summary(S);
ok(heads.length === 6 && near(heads[0].delta.now, dt.spend, 1e-7) && heads.find((h) => h.key === "cpa")?.good === "down", "summary(s) gives six headline deltas", heads.map((h) => h.key).join(", "));

// 8. a period outside what was pulled: empty rows and a gap line, no throw
const OUT = scope({ from: "2024-01-01", to: "2024-01-31" });
const out = await lensRows(OUT, { lens: "campaign" });
ok(out.rows.length === 0 && out.total.spend === 0 && out.total.ctr === null && out.coverage.days_with_data === 0 && out.gaps.some((g) => g.includes("Data is held from 1 Dec 2025 to 30 Nov 2026")), "outside the pulled range: no rows, and the gap names the dates available", out.gaps[0]);
const outSum = await perfSummary(OUT);
ok(outSum.kpis.spend.now === null && outSum.kpis.ctr.now === null && outSum.campaigns.length === 0 && outSum.trend === null && outSum.daily.every((d) => d.spend === null), "the summary of an empty period has null figures, not zeros");
const outHeads = await summary(OUT);
ok(outHeads.every((h) => h.delta.now === null), "summary(s) is null outside the range");
const outFacts = await perfFacts(OUT);
ok(outFacts.facts.length === 0 && outFacts.rules.findings.length === 0 && outFacts.gaps.length > 0, "no facts are offered for a period with no data");

// 9. the fact pack
const pack = await perfFacts(S);
const ids = pack.facts.map((f) => f.id);
ok(pack.facts.length >= 30 && pack.facts.length <= 80 && new Set(ids).size === ids.length && ids.every((i) => i.startsWith("perf.")), "perfFacts returns 30+ facts with unique perf.* ids", `${pack.facts.length} facts in ${new Set(pack.facts.map((f) => f.group)).size} groups`);
ok(pack.facts.every((f) => f.display && f.label && !f.display.includes("—")), "every fact has a label and a printed value");
ok(["perf.spend", "perf.spend.prev", "perf.spend.change", "perf.cpa.meta", "perf.cpa.google_ads", "perf.budget.pct", "perf.conc.top3_share", "perf.stage_share.conversion"].every((i) => ids.includes(i)), "the facts a marketer would cite are present");
ok(pack.facts.find((f) => f.id === "perf.spend")?.display === new Intl.NumberFormat("en-IN", { maximumFractionDigits: 0 }).format(dt.spend).replace(/^/, "₹"), "spend is printed in rupees with Indian grouping", pack.facts.find((f) => f.id === "perf.spend")?.display);
const cells = new Map(pack.facts.map((f) => [f.id, { display: f.display }]));
ok(pack.rules.findings.length >= 4 && pack.rules.findings.length <= 8 && pack.rules.headline.length > 10 && !/\d/.test(pack.rules.headline), "the rules give 4–8 findings and a headline with no figures", pack.rules.headline);
for (const f of pack.rules.findings) {
  const g = guardText(f.body, cells, { allow: pack.allow });
  const ev = f.evidence.length > 0 && f.evidence.every((e) => ids.includes(e));
  const short = f.body.split(/(?<=[.])\s+/).every((sn) => sn.split(/\s+/).length <= 32) && !f.body.includes("!");
  ok(g.ok && ev && short && f.action.length > 5, `finding "${f.title}"`, g.ok ? f.body : `guard: ${g.problems.map((p) => p.figure).join(", ")} | ${f.body}`);
}

// 10. one campaign in depth
const top = (await lensRows(S, { lens: "campaign" })).rows[0];
const [tp, tc] = top.key.split("::");
const det = await campaignDetail(S, tp, tc);
ok(det.found && near(det.total.spend, top.spend) && det.attributes?.funnel_stage && det.daily.length === 183 && near(det.adsets.reduce((t, r) => t + r.spend, 0), top.spend, 1e-7) && near(det.ads.reduce((t, r) => t + r.spend, 0), top.spend, 1e-7), "campaign detail: ad sets and ads add up to the campaign", `${tc}: ${det.adsets.length} ad sets, ${det.ads.length} ads`);
ok(det.ads.every((a) => a.narrative && a.format) && det.audience_line.length > 0 && det.mediums.length > 0 && det.delta.spend.before != null, "creatives carry their copy and format; audience, mediums and the comparison are there", det.ads[0]?.narrative);
ok(det.ga4.matched && det.ga4.sessions! > 0 && det.ga4.landing_pages.length > 0 && det.ga4.engaged_rate! > 0 && det.ga4.engaged_rate! <= 1, "GA4 behaviour is matched through fact_ga4_daily, with landing pages", `${det.ga4.sessions} sessions on ${det.ga4.landing_pages[0]?.landing_page}`);
const metaCamp = (await lensRows(S, { lens: "campaign", filters: { platform: ["meta"] } })).rows[0];
const detMeta = await campaignDetail(S, "meta", metaCamp.key.split("::")[1]);
ok(detMeta.reach.rows.length > 0 && detMeta.reach.measured.now != null, "reach rows of a Meta campaign are listed as reported", `${detMeta.reach.rows.length} rows, ${detMeta.reach.measured.basis} ${detMeta.reach.measured.now}`);
const ghost = await campaignDetail(S, "meta", "No_Such_Campaign");
ok(!ghost.found && ghost.total.spend === 0 && ghost.total.ctr === null && ghost.gaps.length > 0, "an unknown campaign returns an empty detail with gaps, no throw");

// 11. significance and export
const sigCtr = await lensSignificance(S, { lens: "campaign", metric: "ctr" });
ok(sigCtr.rows.length === 12 && sigCtr.rows.every((r) => ["better", "worse", "same", "thin"].includes(r.verdict)) && sigCtr.rows.some((r) => r.verdict === "better") && sigCtr.method.includes("Wilson") && sigCtr.minimums.impressions === 1000, "CTR significance per campaign against the rest", sigCtr.rows.map((r) => r.verdict[0]).join(""));
const sigCpa = await lensSignificance(S, { lens: "platform", metric: "cpa" });
ok(sigCpa.rows.length === 2 && sigCpa.method.includes("bootstrap over days") && sigCpa.rows.every((r) => r.sample_ok && r.low != null), "CPA significance per platform uses a bootstrap over days", sigCpa.rows.map((r) => `${r.key} ${r.verdict} ${(r.rel_diff! * 100).toFixed(1)}% [${(r.low! * 100).toFixed(1)}, ${(r.high! * 100).toFixed(1)}]`).join("; "));
const sigThin = await significanceOf([{ key: "a", label: "A", impressions: 200, clicks: 3, conversions: 0, spend: 10 }, { key: "b", label: "B", impressions: 300, clicks: 2, conversions: 0, spend: 10 }], "ctr");
ok(sigThin.rows.every((r) => r.verdict === "thin" && !r.sample_ok), "below the minimum sample the verdict is 'too little data'");
const xl = await exportLens(S, { lens: "campaign", filters: { platform: ["meta"] } });
const buf = Buffer.from(await xl.arrayBuffer());
ok(xl.headers.get("content-type")?.includes("spreadsheetml") && buf.subarray(0, 2).toString() === "PK" && buf.length > 3000 && /filename="Voltra-Motors-by-campaign-2026-06-01-to-2026-11-30\.xlsx"/.test(xl.headers.get("content-disposition") ?? ""), "the lens table exports as .xlsx", `${buf.length} bytes`);
const csv = await (await exportLens(S, { lens: "platform" }, "csv")).text();
ok(csv.split("\r\n").length === 5 && csv.includes("Meta Ads") && csv.includes("Total"), "and as .csv", csv.split("\r\n")[0].slice(0, 80));

// 12. the cache
let calls = 0;
const compute = async () => { calls++; return perfSummary(S); };
const c1 = await cached(S, "perf.summary", "test", compute);
const c2 = await cached(S, "perf.summary", "test", compute);
ok(calls === 1 && isDeepStrictEqual(JSON.parse(JSON.stringify(c1)), c2), "a second call is served from the cache with the same result");
await cached(S, "perf.summary", "test", compute, { fresh: true });
ok(calls === 2, "fresh: true recomputes");

console.log(failed ? `\n${failed} check(s) FAILED` : `\nAll checks passed in ${((Date.now() - T0) / 1000).toFixed(1)} s`);
process.exit(failed ? 1 : 0);
