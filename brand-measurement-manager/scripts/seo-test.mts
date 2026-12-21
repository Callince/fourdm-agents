// Slice D — SEO achievements: the blocks, the fallback grain, the rank tracking job without a key, keyword and work
// imports, the fact pack — against a scratch database holding the demo brand. No model, no provider, no network.
//   BMM_DATA_DIR=$(mktemp -d) BMM_LLM=off BMM_PROVIDERS=off BMM_AUTO_PULL=off BMM_SCHEDULER=off PATH=$HOME/.local/node/bin:$PATH node --conditions=react-server --import tsx scripts/seo-test.mts
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { fixture } from "./_fixture.mts";
import { tx } from "@/server/db";
import { isBuilding, startBuild } from "@/server/agents/pipeline";
import { getCampaign } from "@/server/campaigns";
import { addDays, comparePeriod, daysIn, type CompareMode, type Period } from "@/lib/measure";
import type { Scope } from "@/server/measure/period";
import { baselineOf, seoAchievements, seoBlock, summary } from "@/server/measure/seo";
import { seedSeoDemo } from "@/server/measure/seo/demo";
import { seoFacts } from "@/server/measure/seo/facts";
import { NO_KEY_GAP, updateRankings } from "@/server/measure/seo/track";
import { addKeywords, importPath, listKeywords, removeKeywords, takeFromGsc } from "@/server/measure/seo/keywords";
import { addWork, listWork, removeWork, updateWork } from "@/server/measure/seo/worklog";
import { writeAchievements } from "@/server/measure/seo/export";
import { brandRank, parseAnswer, parseSummary } from "@/server/measure/seo/dfs";
import { cellMap, guardText } from "@/server/qa/guard";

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
await seedSeoDemo(tenantId, campaignId);
const campaign = await getCampaign(tenantId, campaignId);
const scope = (period: Period, mode: CompareMode = "prev"): Scope => ({ tenantId, campaign, campaignId, period, compare: comparePeriod(period, mode), compareMode: mode, days: daysIn(period) });
const WINDOW: Period = { from: campaign.start_date!, to: campaign.end_date! };
const Q3: Period = { from: "2026-09-01", to: "2026-10-31" };
const S = scope(WINDOW);
const one = <T,>(sql: string, params: unknown[] = []) => tx([tenantId], (q) => q.one<T>(sql, params));

// 1. seed
const n = await one<Record<string, number>>(
  `select (select count(*)::int from seo_keywords where campaign_id = $1) kw, (select count(*)::int from seo_rank_history where campaign_id = $1 and source = 'demo') ranks,
          (select count(*)::int from seo_rank_history where campaign_id = $1 and source = 'gsc') gsc, (select count(*)::int from seo_site_daily where tenant_id = $2) site,
          (select count(*)::int from seo_ai_probes where campaign_id = $1) ai, (select count(*)::int from seo_work_log where campaign_id = $1) work, (select count(*)::int from seo_authority where campaign_id = $1) auth`, [campaignId, tenantId]);
ok(n!.kw >= 100 && n!.ranks > 3000 && n!.site > 900 && n!.ai > 100 && n!.work >= 10 && n!.auth >= 6, "seedSeoDemo fills the SEO tables", JSON.stringify(n));
ok(n!.gsc > 0, "seeding also backfills weekly Search Console positions (source gsc)", `${n!.gsc} readings`);
await seedSeoDemo(tenantId, campaignId);
const n2 = await one<{ kw: number; site: number }>(`select (select count(*)::int from seo_keywords where campaign_id = $1) kw, (select count(*)::int from seo_site_daily where tenant_id = $2) site`, [campaignId, tenantId]);
ok(n2!.kw === n!.kw && n2!.site === n!.site, "seeding twice leaves the same rows");

// 2. site totals — exact
const A = await seoAchievements(S, { fresh: true });
const sd = async (p: Period, seg: string) => (await one<{ c: number; i: number }>(`select coalesce(sum(clicks),0)::float8 c, coalesce(sum(impressions),0)::float8 i from seo_site_daily where tenant_id = $1 and segment = $2 and date between $3::date and $4::date`, [tenantId, seg, p.from, p.to]))!;
const tot = await sd(WINDOW, "total"), totPrev = await sd(S.compare!, "total"), brand = await sd(WINDOW, "brand");
const V = A.visibility;
ok(V.source === "site_totals" && V.totals!.clicks.vs_compare.now === tot.c && V.totals!.impressions.vs_compare.now === tot.i, "site-total clicks and impressions equal a direct sum of seo_site_daily", `${tot.c} clicks, ${tot.i} impressions`);
ok(V.totals!.clicks.vs_compare.before === totPrev.c, "the comparison period is the same direct sum", String(totPrev.c));
ok(V.brand!.clicks.vs_compare.now === brand.c && V.brand!.clicks.vs_compare.now! + V.non_brand!.clicks.vs_compare.now! === tot.c
  && V.brand!.impressions.vs_compare.now! + V.non_brand!.impressions.vs_compare.now! === tot.i, "brand + non-brand = total (clicks and impressions)");
ok(V.series.length === daysIn(WINDOW) && V.series.reduce((t, r) => t + (r.clicks ?? 0), 0) === tot.c, "the daily series adds up to the total");
ok(V.significance.clicks && typeof V.significance.clicks.low === "number" && /bootstrap/.test(V.method), "the change carries an interval and the method names the test");

// 3. the baseline window comes from the brief's start
const b3 = baselineOf(scope(Q3));
ok(b3!.to === addDays(campaign.start_date!, -1) && b3!.from === addDays(campaign.start_date!, -daysIn(Q3)) && daysIn(b3!) === daysIn(Q3), "the baseline is the equal-length window just before the brief's start", `${b3!.from} → ${b3!.to}`);
const A3 = await seoAchievements(scope(Q3), { fresh: true });
const base3 = await sd(b3!, "total"), now3 = await sd(Q3, "total");
ok(A3.baseline!.from === b3!.from && A3.visibility.totals!.clicks.vs_baseline.before === base3.c && A3.visibility.totals!.clicks.vs_baseline.now === now3.c, "figures against the baseline use that window", `${base3.c} → ${now3.c}`);
ok(A3.visibility.totals!.clicks.vs_compare.before !== A3.visibility.totals!.clicks.vs_baseline.before, "comparison period and baseline are separate reads");

// 4. rankings
const R = A.rankings;
const sum = (k: "start" | "end") => R.bands.reduce((t, b) => t + b[k], 0);
ok(R.tracked === n!.kw && sum("start") === R.tracked && sum("end") === R.tracked, "band counts sum to the tracked keywords at both ends", `${R.tracked} = ${sum("start")} = ${sum("end")}`);
ok(R.page_one.now === R.rows.filter((r) => r.after != null && r.after <= 10.5).length && R.page_one.before === R.rows.filter((r) => r.before != null && r.before <= 10.5).length, "page-one counts match the keyword rows");
const movers = Object.values(R.movers).flat();
let bad = 0;
for (const m of movers) {
  for (const [d, p] of [[m.before_date, m.before], [m.after_date, m.after]] as const) {
    if (!d) { if (p != null) bad++; continue; }
    const h = await one<{ position: number | null }>(`select position from seo_rank_history where campaign_id = $1 and keyword = $2 and date = $3::date and source = $4`, [campaignId, m.keyword, d, m.source]);
    if (!h || (h.position == null ? p != null : !near(h.position, p))) bad++;
  }
}
ok(movers.length > 20 && bad === 0, "every mover's before and after are readings in seo_rank_history", `${movers.length} movers checked`);
ok(R.movers.fell.length > 0 && (R.counts.declined ?? 0) > 0, "keywords that fell back are reported, not hidden", `${R.movers.fell.length} listed, ${R.counts.declined} declined`);
ok(R.movers.entered_top10.every((m) => m.after != null && m.after <= 10.5 && (m.before == null || m.before > 10.5)), "“entered page one” holds only keywords that crossed onto it");
ok(R.est_clicks == null || (R.est_clicks.basis === "estimated" && R.est_clicks.low <= R.est_clicks.value && R.est_clicks.value <= R.est_clicks.high), "clicks from ranking gains are an estimate inside its range");

// 5. business outcome and media value
const TV = A.traffic_value, mv = TV.media_value;
const ga = await one<{ s: number; k: number }>(`select sum(sessions)::float8 s, sum(key_events)::float8 k from ga4_rows where tenant_id = $1 and channel = 'Organic Search' and date between $2::date and $3::date`, [tenantId, WINDOW.from, WINDOW.to]);
ok(TV.organic!.sessions.vs_compare.now === ga!.s && TV.organic!.key_events.vs_compare.now === ga!.k, "organic sessions and key events equal a direct sum of ga4_rows", `${ga!.s} sessions, ${ga!.k} key events`);
ok(mv.value != null && mv.basis === "estimated" && mv.low! <= mv.value && mv.value <= mv.high! && mv.low! < mv.high!, "equivalent media value sits inside its range and is marked estimated", `${Math.round(mv.low!)} ≤ ${Math.round(mv.value!)} ≤ ${Math.round(mv.high!)} ${mv.currency}`);
ok(mv.coverage && near(mv.coverage.exact_clicks + mv.coverage.nearest_clicks + mv.coverage.cluster_clicks + mv.coverage.average_clicks + mv.coverage.tool_clicks + mv.coverage.unvalued_clicks, V.non_brand!.clicks.vs_compare.now), "every non-brand click is accounted for in the valuation");

// 6. AI answers, authority, attribution, milestones, brand impact
ok(A.ai.engines.length === 5 && A.ai.engines.some((e) => e.engine === "google_ai_overview" && e.label === "Google AI Overviews") && A.ai.engines.every((e) => e.n > 0 && e.mentions <= e.n && near(e.mention_rate, e.mentions / e.n) && e.mention_ci[0] != null) && A.ai.overall!.n === n!.ai, "every AI rate carries its n and an interval", `n = ${A.ai.overall!.n}`);
const au = await one<{ a: number; b: number }>(`select (select ref_domains from seo_authority where campaign_id = $1 and date <= $3::date order by date desc limit 1)::float8 a, (select ref_domains from seo_authority where campaign_id = $1 and date <= $2::date order by date desc limit 1)::float8 b`, [campaignId, WINDOW.from, WINDOW.to]);
ok(A.authority.ref_domains.now === au!.a && A.authority.ref_domains.before === au!.b && A.authority.net === au!.a - au!.b, "referring domains gained = closing snapshot − opening snapshot", `${au!.b} → ${au!.a}`);
const AT = A.attribution;
const unread = AT.items.filter((i) => i.status !== "read");
ok(AT.items.length === n!.work && unread.length > 0 && unread.every((i) => i.prepost == null && !/\d\s?%/.test(i.sentence) && i.sentence.length > 10), "work below the data minimum gets a reason, never a figure", unread.map((i) => i.status).join(", "));
ok(AT.items.some((i) => i.status === "too_recent") && AT.items.some((i) => i.status === "no_page"), "too-recent and site-wide items are told apart");
ok(AT.items.filter((i) => i.status === "read").every((i) => i.clicks?.change != null && i.site != null && /rest of the site/.test(i.sentence)), "a read states the page's change beside the rest of the site");
ok(/28 days/.test(AT.minimum) && /30 clicks/.test(AT.minimum), "the minimum is stated", AT.minimum);
ok(A.milestones.items.length >= 5 && A.milestones.items.every((m) => m.date >= WINDOW.from && m.date <= WINDOW.to && m.title), "milestones are dated inside the period", `${A.milestones.items.length} milestones`);
const BI = A.brand_impact;
ok(BI.branded_demand!.impressions.vs_compare.now === brand.i && BI.share_of_search.available === false && !!BI.share_of_search.needs && BI.assisted.available === false, "brand impact: branded demand is measured; share of search and assisted role say what they need");
ok(BI.halo.shown ? /correlation/i.test(BI.halo.text) && BI.halo.tested.length === 4 : BI.halo.text.length > 0, "the halo read is worded as a correlation with its test");

// 7. summary + export + one block
const sm = await summary(S);
ok(sm.non_brand_clicks.now === V.non_brand!.clicks.vs_compare.now && sm.keywords_on_page_one.now === R.page_one.now && sm.organic_key_events.now === ga!.k && sm.media_value.basis === "estimated" && sm.impressions.now === tot.i, "summary(s) returns the five headline deltas");
const blk = await seoBlock(S, "rankings");
ok(blk.tracked === R.tracked && blk.period.from === WINDOW.from, "?block= returns one block of the same result");
const x = await writeAchievements(S);
ok(fs.statSync(x.path).size > 8000 && x.sheets.includes("Movers") && x.sheets.includes("How this is measured"), "the achievements workbook is written", `${x.sheets.length} sheets`);
fs.rmSync(x.dir, { recursive: true, force: true });

// 8. facts
const pack = await seoFacts(S);
const ids = pack.facts.map((f) => f.id);
ok(pack.facts.length >= 40 && new Set(ids).size === ids.length && ids.every((i) => i.startsWith("seo.")), "seoFacts gives at least 40 facts with unique seo.* ids", `${pack.facts.length} facts`);
ok(pack.facts.filter((f) => f.group === "Brand impact").length >= 5 && ids.includes("seo.media_value") && ids.includes("seo.ai.mention_rate"), "the pack carries brand-impact facts");
const cells = cellMap(pack.facts);
const g = [pack.rules.headline, ...pack.rules.findings.map((f) => f.body)].map((t) => guardText(t, cells, { allow: pack.allow }));
ok(pack.rules.findings.length >= 6 && g.every((r) => r.ok), "every rule body passes the figure guard", g.flatMap((r) => r.problems).map((p) => p.figure).join(" | ") || `${pack.rules.findings.length} findings`);
ok(pack.rules.findings.every((f) => f.evidence.length > 0 && f.evidence.every((e) => ids.includes(e))), "every finding cites facts that exist");
ok(!/\b(fix|issue|error|audit|health score)\b/i.test(JSON.stringify(pack.rules)), "the rules read holds achievements, no audit wording");

// 9. a period with no data → empty blocks and gaps, no throw
const E = await seoAchievements(scope({ from: "2024-01-01", to: "2024-01-31" }), { fresh: true });
ok(E.visibility.available === false && E.visibility.totals == null && E.rankings.available === false && E.rankings.page_one.now == null && E.traffic_value.media_value.value == null && E.gaps.length >= 2
  && E.gaps.some((x) => /Data is stored from/.test(x)), "a period outside the data gives empty blocks with gaps that name the stored dates", E.gaps.find((x) => /Data is stored from/.test(x)));
const EF = await seoFacts(scope({ from: "2024-01-01", to: "2024-01-31" }));
ok(EF.facts.length === 0 && EF.rules.headline.length > 0, "…and an empty fact pack with a plain headline");

// 10. rank tracking without a provider key
const log: string[] = [];
const tr = await updateRankings(tenantId, campaign, (l) => log.push(l));
const dfsRows = await one<{ n: number }>(`select count(*)::int n from seo_rank_history where campaign_id = $1 and source = 'dataforseo'`, [campaignId]);
ok(tr.gaps.some((x) => x.startsWith(NO_KEY_GAP)) && tr.dataforseo_checked === 0 && dfsRows!.n === 0 && tr.cost_usd === 0, "with providers off the job states the gap and makes no paid call", tr.gaps.find((x) => x.startsWith(NO_KEY_GAP))?.slice(0, 110));
const gscN = await one<{ n: number; k: number }>(`select count(*)::int n, count(distinct keyword)::int k from seo_rank_history where campaign_id = $1 and source = 'gsc'`, [campaignId]);
ok(tr.gsc_backfilled > 0 && gscN!.n === tr.gsc_backfilled && log.some((l) => /Search Console/.test(l)), "…and still backfills weekly Search Console positions", `${gscN!.n} readings for ${gscN!.k} keywords`);
const chk = await one<{ kw: string; d: string; p: number; expect: number }>(
  `select h.keyword kw, to_char(h.date,'YYYY-MM-DD') d, h.position p, (select sum(position * impressions) / sum(impressions) from gsc_rows g where g.tenant_id = $2 and lower(g.query) = h.keyword and g.search_type = 'web' and g.impressions > 0 and date_trunc('week', g.date) = date_trunc('week', h.date))::float8 expect
     from seo_rank_history h where h.campaign_id = $1 and h.source = 'gsc' order by h.date desc, h.keyword limit 1`, [campaignId, tenantId]);
ok(near(chk!.p, chk!.expect, 1e-6), "a backfilled reading is that week's impression-weighted average position", `${chk!.kw} ${chk!.d}: ${chk!.p.toFixed(2)}`);
ok(brandRank([{ type: "paid", rank_group: 1, url: "https://voltramotors.example/x" }, { type: "organic", rank_group: 1, url: "https://other.example/" }, { type: "organic", rank_group: 4, url: "https://www.google.com/url?q=https://shop.voltramotors.example/s2" }], "voltramotors.example").position === 4
  && brandRank([{ type: "organic", rank_group: 1, url: "https://other.example/" }], "voltramotors.example").position === null, "a results page is read for the brand's first organic result (redirects unwrapped)");
ok(parseSummary({ referring_domains: 12, backlinks: 40, rank: 210 }).ref_domains === 12 && parseAnswer([{ items: [{ sections: [{ text: "Voltra is fine", annotations: [{ url: "https://voltramotors.example/" }] }] }] }]).urls.length === 1, "link totals and AI answers are parsed from the provider's shape");

// 10b. the AI-answers pipeline, keyword status, narratives and scores
{
  const { runAiPipeline, aiRuns } = await import("@/server/measure/seo/aipipe");
  const { pickModel, parseAiOverview } = await import("@/server/measure/seo/dfs");
  const { runPy } = await import("@/server/py");
  const A2 = await seoAchievements(S, { fresh: true });
  const AI = A2.ai, K = A2.keyword_status, N = A2.narratives, SC = A2.scores;
  ok(AI.available && AI.questions.length > 0 && AI.by_stage.length > 0 && AI.sov != null && AI.sov.brand_sov != null && AI.sov.brand_sov > 0 && AI.sov.brand_sov < 1, "AI answers carry per-question rows, journey stages and a share of voice", `sov ${AI.sov?.brand_sov?.toFixed(3)}, leader ${AI.sov?.leader}`);
  const qn = AI.questions.reduce((t, q) => t + q.n, 0), qm = AI.questions.reduce((t, q) => t + q.mentions, 0);
  ok(qn === AI.overall!.n && qm === AI.overall!.mentions && AI.by_stage.reduce((t, x) => t + x.n, 0) === AI.overall!.n, "per-question and per-stage counts add up to the overall count", `${qm}/${qn}`);
  ok(AI.sources.length > 0 && AI.sources.every((x) => !/voltramotors/.test(x.domain)) && AI.sources.some((x) => x.kind === "competitor"), "cited sources leave out the brand's own site and mark competitors", AI.sources.slice(0, 3).map((x) => x.domain).join(", "));
  ok(AI.lost_questions.every((g) => (g.mention_rate ?? 0) < 0.2 && (g.named_instead[0]?.rate ?? 0) >= 0.5), "a lost question meets the stated rule (brand under 20%, a competitor at 50% or more)", `${AI.lost_questions.length} lost`);
  ok(K.available && K.counts.won + K.counts.retained + K.counts.lost === K.total && K.total + K.counts.not_ranking === A2.rankings.rows.length && K.counts.won > 0, "every keyword with a reading is won, retained or lost — once", JSON.stringify(K.counts));
  const bad = K.rows.filter((r) => (r.status === "won" && r.after == null) || (r.after == null && r.status !== "lost") || (r.after != null && r.after < 3.5 && r.status !== "won") || (r.status === "retained" && r.before != null && r.after != null && r.before <= 10.5 && r.after > 10.5));
  ok(bad.length === 0 && K.rows.every((r) => r.reason.length > 10), "placements follow the rules (top 3 is won, gone is lost, falling off page one is lost) and each carries a reason", bad[0]?.keyword);
  ok(N.available && N.items.length >= 3 && N.items.every((n) => n.won + n.retained + n.lost === n.keywords) && N.items.reduce((t, n) => t + n.keywords, 0) <= K.total, "narratives group the placed keywords into themes with a verdict", N.items.slice(0, 4).map((n) => `${n.theme}: ${n.verdict}`).join("; "));
  const meas = SC.pillars.filter((p) => p.score != null);
  const wm = meas.reduce((t, p) => t + p.score! * p.weight, 0) / meas.reduce((t, p) => t + p.weight, 0);
  ok(SC.available && near(SC.index!, Math.round(wm * 10) / 10, 0.051) && meas.every((p) => p.score! >= 0 && p.score! <= 100) && SC.measured === meas.length, "the index is the weighted mean of the measured aspects only", `${SC.index} over ${SC.measured}/${SC.total}: ${meas.map((p) => `${p.key} ${p.score}`).join(", ")}`);
  ok(near(SC.pillars.find((p) => p.key === "ai")!.score!, AI.overall!.mention_rate! * 100, 0.06), "the AI score is the mention rate × 100");
  const run = await runAiPipeline(tenantId, campaign, () => {});
  const st = Object.fromEntries(run.stages.map((x) => [x.key, x.status]));
  const kept = await one<{ n: number }>(`select count(*)::int n from seo_ai_probes where campaign_id = $1`, [campaignId]);
  ok(st.questions === "done" && st.models === "skipped" && st.ask === "skipped" && run.answers === 0 && run.cost_usd === 0 && kept!.n > 100 && run.questions > 0, "the pipeline builds the questions, then states why it asks no engine for the demo brand — no paid call, stored answers untouched", JSON.stringify(st));
  const stored = await aiRuns(tenantId, campaignId);
  ok(stored.length === 1 && stored[0].stages.length === 6 && stored[0].finished_at != null && stored[0].prompts.length > 0, "the run is stored with its six stages");
  // A run is stamped with the day it ran, and every date preset ends yesterday at the latest: answers read just after a period must still show.
  const first = (await one<{ d: string }>(`select to_char(min((at at time zone 'UTC')::date),'YYYY-MM-DD') d from seo_ai_probes where campaign_id = $1`, [campaignId]))!.d;
  const before = (await seoAchievements(scope({ from: addDays(first, -30), to: addDays(first, -1) }), { fresh: true })).ai;
  ok(before.available && before.late === true && before.runs.every((r) => r >= first && r <= addDays(first, 27)) && before.gaps.some((g) => /read after it/.test(g)) && AI.late === false,
    "answers read in the 28 days after a period stand in for it, labelled; a period with its own answers keeps them", `${before.runs.length} run day(s) from ${before.runs[0]}`);
  const far = (await seoAchievements(scope({ from: addDays(first, -90), to: addDays(first, -60) }), { fresh: true })).ai;
  ok(!far.available && /last AI-answers run .* stored no answers\. Check each engine's model — skipped: This is the demo brand/.test(far.gaps[0] ?? "") && !/DataForSEO key/.test(far.gaps[0] ?? ""),
    "with no answers near the period, the message gives the last run's real reason, not a guess about the key", far.gaps[0]);
  const rb = await runPy<{ bots: { bot: string; allowed: boolean }[] }>("seowins_ai_robots", { text: "User-agent: *\nDisallow: /admin\n\nUser-agent: GPTBot\nDisallow: /\n\nUser-agent: ClaudeBot\nUser-agent: PerplexityBot\nDisallow: /\nAllow: /\n" });
  const al = Object.fromEntries(rb.bots.map((b) => [b.bot, b.allowed]));
  ok(al.GPTBot === false && al.ClaudeBot === true && al.PerplexityBot === true && al.Bingbot === true && rb.bots.length === 7, "robots.txt is read per AI crawler (own group, shared group, the * group)");
  const aioPage = [{ items: [{ type: "organic", title: "Other site" }, { type: "ai_overview", items: [{ type: "ai_overview_element", title: "Best scooters", text: "Voltra S2 and Ather 450X lead on range.", links: [{ url: "https://voltramotors.example/s2" }] }], references: [{ url: "https://reddit.com/r/ev" }, { url: "https://voltramotors.example/s2" }] }] }];
  const aio = parseAiOverview(aioPage), noAio = parseAiOverview([{ items: [{ type: "organic", title: "Other site" }] }]);
  ok(aio.shown && /Voltra S2/.test(aio.answer) && aio.urls.length === 2 && !noAio.shown && noAio.answer === "", "Google's AI Overview is read from the results page (text and cited links); a page without one says so", JSON.stringify(aio.urls));
  const aioScored = (await runPy<{ rows: { engine: string; mentioned: boolean; cited: boolean; sources: string[] }[] }>("seowins_ai_score", { answers: [{ engine: "google_ai_overview", prompt: "best scooter", answer: aio.answer, urls: aio.urls }], brand_terms: ["Voltra"], brand_domain: "voltramotors.example", competitors: [] })).rows[0];
  ok(aioScored.engine === "google_ai_overview" && aioScored.mentioned && aioScored.cited && aioScored.sources.includes("reddit.com"), "an AI Overview is scored like any engine's answer (named, linked, sources)");
  ok(pickModel("gemini-2.0-flash", [{ model_name: "gemini-3-flash-preview" }, { model_name: "gemini-2.5-flash-lite" }, { model_name: "gemini-2.5-flash" }, { model_name: "gemini-2.5-pro" }]).model === "gemini-2.5-flash"
    && pickModel("sonar", [{ model_name: "sonar" }]).swapped === false, "a retired model name is replaced by the nearest listed one");
}

// 11. no tracked keywords → the top queries stand in, and it is said
const dfsHost = (campaign as unknown as { is_demo: boolean }).is_demo;
ok(dfsHost, "the test brand is the demo brand");

// 12. fallback grain: without site totals the query rows are summed and labelled
await tx([tenantId], (q) => q.q(`delete from seo_site_daily where tenant_id = $1`, [tenantId]));
const F = await seoAchievements(S, { fresh: true });
const qr = await one<{ c: number }>(`select sum(clicks)::float8 c from gsc_rows where tenant_id = $1 and search_type = 'web' and query <> '' and date between $2::date and $3::date`, [tenantId, WINDOW.from, WINDOW.to]);
ok(F.visibility.source === "query_rows" && F.visibility.totals!.clicks.vs_compare.now === qr!.c && /undercount/.test(F.visibility.source_label) && qr!.c < tot.c, "with seo_site_daily empty the total is the gsc_rows sum, labelled as an undercount", `${qr!.c} < ${tot.c}: “${F.visibility.source_label}”`);
ok(F.visibility.brand!.clicks.vs_compare.now! + F.visibility.non_brand!.clicks.vs_compare.now! === qr!.c, "…and brand + non-brand still equals the total");

// 13. keywords: add, take from Search Console, remove
await removeKeywords(tenantId, campaignId, { all: true });
ok((await listKeywords(tenantId, campaignId)).length === 0 && (await one<{ n: number }>(`select count(*)::int n from seo_rank_history where campaign_id = $1`, [campaignId]))!.n === 0, "removing every keyword removes their readings");
const I = await seoAchievements(S, { fresh: true });
ok(I.rankings.implicit === true && I.rankings.tracked > 0 && Object.keys(I.rankings.sources).join() === "gsc" && I.rankings.gaps.some((x) => /track/i.test(x)), "with nothing tracked the top Search Console queries stand in, and the block says so", `${I.rankings.tracked} queries`);
const add = await addKeywords(tenantId, campaign, [{ keyword: "  Electric   Scooter " }, { keyword: "electric scooter" }, { keyword: "voltra s2 price", cluster: "Brand" }]);
const kws = await listKeywords(tenantId, campaignId);
ok(add.added === 2 && kws.find((k) => k.keyword === "electric scooter")?.kw_type === "non_brand" && kws.find((k) => k.keyword === "voltra s2 price")?.kw_type === "brand", "keywords are normalised, de-duplicated and typed brand / non-brand");
ok(kws.find((k) => k.keyword === "electric scooter")?.position_source === "gsc", "a new keyword gets its Search Console positions at once");
const tg = await takeFromGsc(tenantId, campaign, { limit: 15, brandLimit: 5 });
ok(tg.non_brand === 15 && tg.brand === 5 && tg.total >= 20 && (await one<{ n: number }>(`select count(*)::int n from seo_keywords where campaign_id = $1 and origin = 'gsc'`, [campaignId]))!.n >= 18, "Take from Search Console tracks the top queries (origin gsc)", `${tg.total} tracked`);

// 14. import: the SEO Campaign Manager's keyword board (CSV, its headers) and its work plan (xlsx, its headers)
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "bmm-seo-test-"));
const BOARD = ["Keyword", "Status", "AI citation", "AI source", "Cluster", "Type", "Sub-tags", "Position before", "Position now", "Places gained (+) / lost (-)", "Ranking URL", "Clicks before", "Clicks now", "Impressions before", "Impressions now", "Reason", "Reason basis", "Evidence", "Action", "Strategy", "Priority", "Reason worded by"];
const board = path.join(tmp, "voltra-motors-keyword-board-30-days-2026-11-30.csv");
const brow = (kw: string, cl: string, b: number | "", a: number | "") => [kw, "winning", "", "", cl, "Non-brand", "", b, a, b && a ? b - a : "", "https://voltramotors.example/s2", 10, 20, 100, 200, "moved up", "search_console", "", "", "", "P2", "rules"];
fs.writeFileSync(board, "﻿" + [BOARD, brow("Imported Scooter Keyword", "imported", 14, 6), brow("second imported keyword", "imported", "", 9), brow("electric scooter", "generic", 5, 3)].map((r) => r.map((c) => `"${String(c).replace(/"/g, '""')}"`).join(",")).join("\r\n") + "\r\n");
const im = await importPath(tenantId, campaign, board, path.basename(board));
const hist = await tx([tenantId], (q) => q.q<{ keyword: string; d: string; position: number }>(`select keyword, to_char(date,'YYYY-MM-DD') d, position from seo_rank_history where campaign_id = $1 and source = 'import' order by keyword, date`, [campaignId]));
ok(im.kind === "keywords" && im.keywords_added === 2 && im.keywords_updated === 1 && im.readings === 5, "the keyword board import adds keywords and dated readings", JSON.stringify({ added: im.keywords_added, updated: im.keywords_updated, readings: im.readings }));
ok(hist.some((h) => h.keyword === "imported scooter keyword" && h.d === "2026-11-30" && h.position === 6) && hist.some((h) => h.keyword === "imported scooter keyword" && h.d === "2026-10-31" && h.position === 14), "“Position now” is read on the board's date and “Position before” 30 days earlier");
const back = (await listKeywords(tenantId, campaignId)).find((k) => k.keyword === "imported scooter keyword");
ok(back?.cluster === "imported" && back.origin === "import" && back.position === 6 && back.position_source === "import", "the imported keyword round-trips with its cluster and latest position");
const ITEM = ["#", "Workstream", "Task", "Page / template", "Cluster", "Keywords", "Owner", "Effort (h)", "Priority", "Start month", "End month", "Depends on", "Journey stage", "KPI", "KPI target", "Impact metric", "Impact (expected)", "Impact low", "Impact high", "Impact basis", "Status", "Why (finding)", "How to do it", "Source action", "Evidence"];
const plan = path.join(tmp, "voltra-motors-plan.xlsx");
const prow = (i: number, task: string, page: string, status: string, end: string) => [i, "Content", task, page, "price", "electric scooter price, ev scooter cost", "SEO", 6, "P1", "2026-08", end, "", "consideration", "clicks", "", "clicks", 100, 60, 140, "estimated", status, "Thin page", "Rewrite", "", ""];
execFileSync(path.join(process.cwd(), ".venv/bin/python"), ["-c", `
import json, sys, xlsxwriter
wb = xlsxwriter.Workbook(sys.argv[1]); ws = wb.add_worksheet("Work plan")
for i, r in enumerate(json.loads(sys.argv[2])):
    for j, v in enumerate(r): ws.write(i, j, v)
wb.add_worksheet("Beyond capacity"); wb.close()`, plan, JSON.stringify([ITEM, prow(1, "Rewrote the price page", "https://voltramotors.example/price", "done", "2026-09"), prow(2, "Planned comparison hub", "site-wide / template", "planned", "2026-12"), prow(3, "Shipped the template speed work", "site-wide / template", "done", "2026-10")])]);
const before = (await listWork(tenantId, campaignId)).length;
const iw = await importPath(tenantId, campaign, plan, path.basename(plan));
const wl = await listWork(tenantId, campaignId);
const w1 = wl.find((w) => w.title === "Rewrote the price page"), w3 = wl.find((w) => w.title === "Shipped the template speed work");
ok(iw.kind === "work" && iw.work_added === 2 && wl.length === before + 2 && iw.notes.some((x) => /not marked done/.test(x)), "the work plan import stores shipped items only", iw.notes[0]);
ok(w1?.done_on === "2026-09-30" && w1.page.endsWith("/price") && w1.keywords.length === 2 && w1.origin === "import" && /end month/i.test(w1.detail) && w3?.page === "", "an item takes its date from the plan's end month (said in its detail); a site-wide item has no page");
ok((await importPath(tenantId, campaign, plan, path.basename(plan))).work_added === 0, "importing the same plan again adds nothing");
fs.rmSync(tmp, { recursive: true, force: true });
const up = await updateWork(tenantId, campaignId, w3!.id, { page: "/s2", done_on: "2026-10-12" });
ok(up.page === "/s2" && up.done_on === "2026-10-12" && up.title === w3!.title, "a work item can be edited");
const ad = await addWork(tenantId, campaignId, [{ title: "Hand-logged item", done_on: "2026-11-02", workstream: "Links" }]);
const rm = await removeWork(tenantId, campaignId, (await listWork(tenantId, campaignId)).find((w) => w.title === "Hand-logged item")!.id);
ok(ad.added === 1 && rm.removed === 1, "a work item can be logged and removed");

// 15. no CPC source → no media value, and the block says why
await tx([tenantId], async (q) => {
  await q.q(`delete from ad_search_terms where tenant_id = $1`, [tenantId]);
  await q.q(`delete from ad_keywords where tenant_id = $1`, [tenantId]);
  await q.q(`update seo_keywords set cpc = null where campaign_id = $1`, [campaignId]);
});
const N = await seoAchievements(S, { fresh: true });
const nmv = N.traffic_value.media_value;
ok(nmv.value === null && nmv.low === null && nmv.high === null && !!nmv.gap && N.traffic_value.gaps.includes(nmv.gap) && N.brand_impact.media_value.value === null, "with no CPC source the media value is null with a gap, not zero", nmv.gap ?? "");
const NF = await seoFacts(S);
ok(!NF.facts.some((f) => f.id.startsWith("seo.media_value")) && NF.rules.findings.every((f) => guardText(f.body, cellMap(NF.facts)).ok), "…and the fact pack leaves it out");

console.log(`\n${failed ? `${failed} FAILED` : "all passed"} in ${((Date.now() - T0) / 1000).toFixed(1)} s`);
process.exit(failed ? 1 : 0);
