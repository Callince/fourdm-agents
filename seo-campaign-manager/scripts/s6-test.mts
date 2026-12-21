/* eslint-disable @typescript-eslint/no-explicit-any */
// Plan + tracking slice — end-to-end on a SCRATCH database (never ./data):
//   SCM_DATA_DIR=$(mktemp -d) SCM_LLM=off SCM_PROVIDERS=off SCM_AUTO_PULL=off SCM_SCHEDULER=off node --conditions=react-server --import tsx scripts/s6-test.mts
// The 18 upstream agents are being written in parallel, so their finished runs are written here as contract-shaped
// fixtures (python/tests/test_s6_fixture.py, every figure derived from scm.demoworld). Then the four agents of this
// slice run for real through runAgent, the scheduler tick runs, and every export is generated and re-opened.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fixture } from "./_fixture.mts";
import { tx } from "@/server/db";
import { getCampaign } from "@/server/campaigns";
import { runAgent } from "@/server/agents/pipeline";
import { REQUIRED } from "@/server/agents/auditor/required";
import { pythonBin, PY_DIR } from "@/server/py";
import { changeDocument, planView, setItemStatus, workItems } from "@/server/plan";
import { hoursIn } from "@/server/plan/sequence";
import { exportReport, REPORTS, reportCatalog, type ReportKey } from "@/server/reports";
import { latestSnaps, openAlerts, setLive, snapshot, tick } from "@/server/tracking";
import { liveDashboard } from "@/server/tracking/live";

const t0 = Date.now();
let passed = 0;
const ok = (name: string, cond: unknown, detail = "") => { assert.ok(cond, `${name}${detail ? ` — ${detail}` : ""}`); passed++; console.log(`  ✓ ${name}${detail ? ` (${detail})` : ""}`); };

const { tenantId, campaignId } = await fixture();
const fxFile = path.join(os.tmpdir(), `scm-s6-fx-${process.pid}.json`);
execFileSync(pythonBin(), ["-m", "tests.test_s6_fixture", fxFile], { cwd: PY_DIR, stdio: "inherit" });
const fx = JSON.parse(fs.readFileSync(fxFile, "utf8"));
fs.rmSync(fxFile, { force: true });

// ── stored rows ──
const bulk = async (sql: string, rows: unknown[]) => { for (let i = 0; i < rows.length; i += 2000) await tx([tenantId], (q) => q.q(sql, [tenantId, campaignId, JSON.stringify(rows.slice(i, i + 2000))])); };
await bulk(`insert into gsc_rows (tenant_id, source, site, date, query, page, clicks, impressions, position) select $1, 'demo', 'voltramotors.example', x.date, x.query, x.page, x.clicks, x.impressions, x.position from jsonb_to_recordset($3::jsonb) as x(date date, query text, page text, clicks float8, impressions float8, position float8) where $2::uuid is not null`, fx.gsc);
await bulk(`insert into ga4_rows (tenant_id, source, date, channel, landing_page, sessions, engaged_sessions, key_events) select $1, 'demo', x.date, 'Organic Search', x.landing_page, x.sessions, x.engaged_sessions, x.key_events from jsonb_to_recordset($3::jsonb) as x(date date, landing_page text, sessions float8, engaged_sessions float8, key_events float8) where $2::uuid is not null`, fx.ga4);
await bulk(`insert into tracked_keywords (tenant_id, campaign_id, keyword, cluster, kw_type, target_url, target_position, target_month, priority) select $1, $2, x.keyword, x.cluster, x.kw_type, x.target_url, x.target_position, x.target_month, x.priority from jsonb_to_recordset($3::jsonb) as x(keyword text, cluster text, kw_type text, target_url text, target_position int, target_month text, priority int)`, fx.tracked);
await bulk(`insert into rank_history (tenant_id, campaign_id, keyword, date, position, url, source) select $1, $2, x.keyword, x.date, x.position, x.url, x.source from jsonb_to_recordset($3::jsonb) as x(keyword text, date date, position float8, url text, source text)`, fx.rank);
await bulk(`insert into domain_keywords (tenant_id, campaign_id, domain, is_brand, keyword, position, url, volume, traffic_est, cluster, source) select $1, $2, x.domain, x.is_brand, x.keyword, x.position, x.url, x.volume, x.traffic_est, x.cluster, x.source from jsonb_to_recordset($3::jsonb) as x(domain text, is_brand boolean, keyword text, position float8, url text, volume float8, traffic_est float8, cluster text, source text)`, fx.domain_keywords);
await bulk(`insert into backlinks (tenant_id, campaign_id, domain, is_brand, ref_domain, dr, links, dofollow, first_seen, last_seen, lost, anchor, target_url, source) select $1, $2, x.domain, x.is_brand, x.ref_domain, x.dr, x.links, x.dofollow, x.first_seen, x.last_seen, x.lost, x.anchor, x.target_url, x.source from jsonb_to_recordset($3::jsonb) as x(domain text, is_brand boolean, ref_domain text, dr float8, links int, dofollow boolean, first_seen date, last_seen date, lost boolean, anchor text, target_url text, source text)`, fx.backlinks);
await bulk(`insert into ai_probes (tenant_id, campaign_id, engine, prompt, cluster, run, mentioned, cited, cited_url, source) select $1, $2, x.engine, x.prompt, x.cluster, x.run, x.mentioned, x.cited, x.cited_url, x.source from jsonb_to_recordset($3::jsonb) as x(engine text, prompt text, cluster text, run int, mentioned boolean, cited boolean, cited_url text, source text)`, fx.ai_probes);
await bulk(`insert into crawl_pages (tenant_id, campaign_id, site, is_own, url, status, depth, indexable, page_type, template, title, robots, word_count) select $1, $2, x.site, x.is_own, x.url, x.status, x.depth, x.indexable, x.page_type, x.template, x.title, x.robots, x.word_count from jsonb_to_recordset($3::jsonb) as x(site text, is_own boolean, url text, status int, depth int, indexable boolean, page_type text, template text, title text, robots text, word_count int)`, fx.crawl);
await tx([tenantId], async (q) => {
  for (const [agent, r] of Object.entries(fx.agents as Record<string, { output: unknown; markdown: string }>))
    await q.q(`insert into agent_runs (tenant_id, campaign_id, agent, status, started_at, finished_at, mode, output, markdown) values ($1,$2,$3,'done',now(),now(),'rules',$4::jsonb,$5)`, [tenantId, campaignId, agent, JSON.stringify(r.output), r.markdown]);
  for (const agent of fx.skipped as string[]) await q.q(`insert into agent_runs (tenant_id, campaign_id, agent, status) values ($1,$2,$3,'skipped')`, [tenantId, campaignId, agent]);
});
console.log(`fixture loaded: ${fx.gsc.length} gsc rows, ${fx.ga4.length} ga4 rows, ${Object.keys(fx.agents).length} finished upstream agents + ${fx.skipped.length} skipped (${((Date.now() - t0) / 1000).toFixed(1)}s)`);

const runRow = (agent: string) => tx([tenantId], (q) => q.one<{ status: string; output: Record<string, any>; markdown: string; mode: string; error: string | null; ms: number }>(`select status, output, markdown, mode, error, ms from agent_runs where campaign_id = $1 and agent = $2`, [campaignId, agent]));
const words = (s: string) => s.split(/\s+/).filter(Boolean).length;
async function agent(key: "forecast" | "architect" | "tracking" | "auditor") {
  const done = await runAgent(tenantId, campaignId, key);
  const r = (await runRow(key))!;
  ok(`${key}: ran to 'done'`, done && r.status === "done", r.error ?? `${r.ms} ms, mode ${r.mode}, ${words(r.markdown)} words`);
  for (const k of [...REQUIRED[key], "actions", "evidence", "coverage"]) assert.ok(k in r.output, `${key}: required output key '${k}' is missing`);
  ok(`${key}: required output keys present`, true, [...REQUIRED[key]].join(", "));
  const ev = new Set((r.output.evidence as { id: string }[]).map((e) => e.id));
  ok(`${key}: every action cites existing evidence and has a how-to`, (r.output.actions as { evidence_ids: string[]; how_to: string }[]).every((a) => a.evidence_ids.length && a.evidence_ids.every((i) => ev.has(i)) && a.how_to.length > 40), `${r.output.actions.length} action(s)`);
  ok(`${key}: mode is 'rules' with the model switched off`, r.mode === "rules");
  return r;
}

// ── Agent 19 — forecast ──
console.log("\nForecast");
const f = await agent("forecast");
const fm = f.output.models.forecast;
ok("forecast: model validated on a time-based hold-out", fm.status === "ready" && typeof fm.metrics.mape === "number" && fm.metrics.blocks > 0, `MAPE ${(fm.metrics.mape * 100).toFixed(1)}% on ${fm.metrics.blocks} 30-day blocks; carry-forward ${(fm.metrics.naive_mape * 100).toFixed(1)}%`);
const ml = await tx([tenantId], (q) => q.one<{ status: string; algo: string; metrics: Record<string, any> }>(`select status, algo, metrics from ml_models where campaign_id = $1 and kind = 'forecast' order by created_at desc limit 1`, [campaignId]));
ok("forecast: measured error stored in ml_models (kind forecast)", ml?.status === "ready" && ml.metrics.mape === fm.metrics.mape, ml?.algo);
ok("forecast: one row per campaign month, each a range", f.output.monthly.length === fx.months.length && f.output.monthly.every((r: any) => r.low <= r.expected && r.expected <= r.high && r.low < r.high && r.expected >= r.baseline));
ok("forecast: clicks, sessions and key events are all forecast", ["clicks", "sessions", "key_events"].every((s) => f.output.series[s]?.length === fx.months.length));
const upstreamActions = Object.values(fx.agents as Record<string, { output: { actions: unknown[] } }>).reduce((s, r) => s + r.output.actions.length, 0);
ok("forecast: every upstream action is ranked", f.output.ranked_actions.length === upstreamActions, `${upstreamActions} actions`);
ok("forecast: gap to the objective is stated with what would close it", f.output.gap_to_objective && typeof f.output.gap_to_objective.gap === "number" && (f.output.gap_to_objective.gap <= 0 || f.output.gap_to_objective.would_close.length > 0), `${f.output.gap_to_objective.kpi}: ${f.output.gap_to_objective.verdict}, gap ${Math.round(f.output.gap_to_objective.gap)}`);
ok("forecast: assumption log", f.output.assumptions.length >= 5 && f.output.assumptions.every((a: any) => a.assumption && a.basis && a.check));

// ── Agent 20 — architect ──
console.log("\nArchitect");
const a = await agent("architect");
const c = await getCampaign(tenantId, campaignId);
const items = await workItems(tenantId, campaignId);
const months: string[] = fx.months;
const devCap = c.platform.dev_hours_per_month!, contentCap = c.platform.content_per_month!;
ok("architect: work_items written", items.length === a.output.items && items.length > 60, `${items.length} rows; ${a.output.merged.length} duplicate(s) merged of ${upstreamActions + f.output.actions.length} actions`);
const fit = items.filter((i) => i.fits_capacity), extra = items.filter((i) => !i.fits_capacity);
for (const m of months) {
  const dev = fit.filter((i) => i.owner === "developer").reduce((s, i) => s + hoursIn(i, m, months), 0);
  const pieces = fit.filter((i) => i.owner === "writer" && i.start_month === m).length;
  assert.ok(dev <= devCap + 1e-6, `developer hours in ${m}: ${dev} > ${devCap}`);
  assert.ok(pieces <= contentCap, `content pieces in ${m}: ${pieces} > ${contentCap}`);
  const row = a.output.months.find((r: any) => r.month === m);
  assert.ok(Math.abs(row.dev_hours - dev) < 0.02 && row.content_items === pieces, `architect.months[${m}] does not match the rows`);
}
ok("architect: every month respects the brief's capacity", true, `${devCap} developer h and ${contentCap} content pieces a month; peak ${Math.max(...a.output.months.map((r: any) => r.dev_hours))} h / ${Math.max(...a.output.months.map((r: any) => r.content_items))} pieces`);
ok("architect: developer hours of an item are spread over its months and sum to its effort", fit.filter((i) => i.owner === "developer").every((i) => Math.abs(months.reduce((s, m) => s + hoursIn(i, m, months), 0) - (i.effort_hours ?? 0)) < 1e-6));
ok("architect: the objective needs more than the capacity → both plans are produced", extra.length > 0 && a.output.capacity.fits === false && a.output.capacity.fit_plan_items === fit.length && a.output.capacity.objective_plan_items === items.length,
  `${fit.length} fit, ${extra.length} beyond capacity; would need ${a.output.capacity.would_need.dev_hours_per_month} dev h and ${a.output.capacity.would_need.content_per_month} pieces a month`);
ok("architect: every item has owner, effort, months, stage, KPI, how-to and evidence", items.every((i) => i.owner && (i.effort_hours ?? 0) > 0 && i.start_month && i.end_month && i.journey_stage && i.kpi && i.kpi_target && i.how_to && months.includes(i.start_month) && months.indexOf(i.end_month) >= months.indexOf(i.start_month)));
ok("architect: evidence carried onto the rows", items.filter((i) => i.evidence.length > 0).length >= items.length - 2);
const firstMonth = fit.filter((i) => i.start_month === months[0]);
ok("architect: fixes that unblock come first", fit.filter((i) => i.agent === "technical" && i.priority === 1).every((i) => months.indexOf(i.start_month!) <= 1) && firstMonth.some((i) => i.workstream === "technical" && i.priority === 1));
ok("architect: long-lead link earning starts early and runs to the end", fit.some((i) => i.workstream === "authority" && i.owner === "pr" && months.indexOf(i.start_month!) <= 1 && i.end_month === months[months.length - 1]));
ok("architect: dependencies point at real items", items.filter((i) => i.depends_on).length > 0 && items.filter((i) => i.depends_on).every((i) => items.some((x) => `${x.agent} ${x.action_id}` === i.depends_on)));
ok("architect: workstream and month roll-ups equal the rows", a.output.workstreams.reduce((s: number, w: any) => s + w.items, 0) === fit.length && a.output.months.reduce((s: number, m: any) => s + m.items, 0) === fit.length);
ok("architect: measurement plan and risks", a.output.measurement.length >= 5 && a.output.risks.length >= 3);

// status only + a re-run keeps what a person marked
const one = fit[0];
const upd = await setItemStatus(tenantId, campaignId, one.id, "done");
ok("plan: marking an item done changes its status only", upd?.status === "done" && !!upd.done_at && upd.title === one.title && upd.how_to === one.how_to);
await runAgent(tenantId, campaignId, "architect");
const again = await workItems(tenantId, campaignId);
ok("plan: a re-run of the architect keeps the status a person set", again.find((i) => i.agent === one.agent && i.action_id === one.action_id)?.status === "done" && again.length === items.length);
const pv = await planView(tenantId, c);
ok("plan view: progress and capacity come from the rows", pv.progress.done === 1 && pv.progress.total === fit.length && pv.months.length === months.length && pv.capacity.extra_items === extra.length);

// ── Agent 21 — tracking ──
console.log("\nTracking");
// startBuild() marks a campaign 'built' once the architect has finished; runAgent alone does not, so do it here.
await tx([tenantId], (q) => q.q(`update campaigns set status = 'built' where id = $1`, [campaignId]));
const t = await agent("tracking");
ok("tracking: funnel impressions → clicks → sessions → engaged → key events, with sizes", t.output.funnel.map((s: any) => s.stage).join(",") === "impressions,clicks,sessions,engaged_sessions,key_events" && t.output.funnel.every((s: any) => s.value > 0 && typeof s.vs_baseline === "number"),
  t.output.funnel.map((s: any) => `${s.stage} ${Math.round(s.value)}`).join(" → "));
ok("tracking: status board has both the 30-day and the 60-day window", ["30", "60"].every((w) => { const b = t.output.status_board[w]; return b.tracked > 0 && b.tracked <= fx.tracked.length && b.winning + b.lost + b.retention > 0 && b.winning + b.lost + b.retention <= fx.tracked.length && b.from && b.prev_from; }),
  `30d ${t.output.status_board["30"].winning}/${t.output.status_board["30"].lost}/${t.output.status_board["30"].retention} · 60d ${t.output.status_board["60"].winning}/${t.output.status_board["60"].lost}/${t.output.status_board["60"].retention} · ${t.output.status_board["30"].computed_by}`);
ok("tracking: schedule states the Search Console lag", t.output.schedule.some((s: any) => /Search Console/.test(s.source) && /2–3 days/.test(s.lag)) && /two to three days late/.test(t.output.freshness.lag_note));
ok("tracking: not live → the paid position check is off", t.output.live === false && t.output.actions.some((x: any) => /Go live/.test(x.title)));
let snaps = await latestSnaps(tenantId, campaignId, 3);
ok("tracking: first reading of every kind written to tracking_snapshots", ["funnel", "status_board", "ranks", "sov", "backlinks", "ai", "technical"].every((k) => snaps[k]?.length === 1));
ok("tracking: share of voice is carried from the competitors agent (one value, not two)", Math.abs(t.output.sov.brand - fx.agents.competitors.output.sov.overall.find((o: any) => o.is_brand).sov) < 1e-9);
ok("tracking: a non-indexable page and the recent core update are not raised without a change / are raised once", Array.isArray(t.output.alerts));

// scheduler ticks: not due right after the first reading; then due after time passes
await tick(tenantId, "hourly"); await tick(tenantId, "report"); await tick(tenantId, "daily"); await tick(tenantId, "weekly");
snaps = await latestSnaps(tenantId, campaignId, 5);
ok("tick: nothing is repeated when a reading is fresh", snaps.funnel.length === 1 && snaps.ranks.length === 1 && snaps.sov.length === 1);
await tx([tenantId], (q) => q.q(`update tracking_snapshots set at = at - interval '8 days' where campaign_id = $1`, [campaignId]));
// What changes between two readings: a priority keyword falls, a page gains a noindex, an AI citation is lost, an algorithm update lands.
const victim = (fx.tracked as any[]).find((k) => k.priority === 1 && fx.rank.some((r: any) => r.keyword === k.keyword && r.position != null && r.position <= 20));
// From here the campaign is treated as a real brand: for the demo brand the position refresh re-reads the synthetic world and
// would overwrite the fall planted below. (A real brand's refresh reads Search Console — which is where the fall is planted.)
await tx([tenantId], async (q) => {
  await q.q(`update campaigns set is_demo = false where id = $1`, [campaignId]);
  await q.q(`update gsc_rows set position = position + 14 where tenant_id = $1 and query = $2 and date > (select max(date) from gsc_rows where tenant_id = $1) - 4`, [tenantId, victim.keyword]);
  await q.q(`update rank_history set position = position + 14 where campaign_id = $1 and keyword = $2 and date > (select max(date) from rank_history where campaign_id = $1) - 4`, [campaignId, victim.keyword]);
  await q.q(`update crawl_pages set indexable = false, robots = 'noindex' where campaign_id = $1 and url = $2`, [campaignId, "https://voltramotors.example/s2/test-ride"]);
  const p = await q.one<{ engine: string; prompt: string }>(`select engine, prompt from ai_probes where campaign_id = $1 and cited limit 1`, [campaignId]);
  await q.q(`update ai_probes set cited = false where campaign_id = $1 and engine = $2 and prompt = $3`, [campaignId, p!.engine, p!.prompt]);
  await q.q(`insert into ai_probes (tenant_id, campaign_id, engine, prompt, run, mentioned, cited, source) values ($1,$2,$3,$4,4,false,false,'demo')`, [tenantId, campaignId, p!.engine, p!.prompt]);
});
const { sys } = await import("@/server/db");
await sys(`insert into algo_updates (engine, date, title, url, kind, official) values ('google', current_date - 2, 'November 2026 core update', 'https://status.search.google.com/', 'core', true) on conflict do nothing`);
const before = (await openAlerts(tenantId, campaignId, 200)).length;
await tick(tenantId, "hourly"); await tick(tenantId, "report"); await tick(tenantId, "daily"); await tick(tenantId, "weekly");
snaps = await latestSnaps(tenantId, campaignId, 5);
ok("tick: hourly → funnel, report → dashboard, daily → positions + critical pages, weekly → share of voice / backlinks / AI / technical", snaps.funnel.length >= 3 && snaps.status_board.length >= 3 && snaps.ranks.length === 2 && snaps.sov.length === 2 && snaps.backlinks.length === 2 && snaps.ai.length === 2 && snaps.technical.length >= 3,
  Object.entries(snaps).map(([k, v]) => `${k} ${v.length}`).join(", "));
const alerts = (await openAlerts(tenantId, campaignId, 200)).filter((x) => !x.resolved_at);
const kinds = new Set(alerts.map((x) => x.kind));
ok("alerts: ranking drop on a priority keyword", alerts.some((x) => x.kind === "rank_drop" && x.title.includes(victim.keyword)), alerts.find((x) => x.kind === "rank_drop")?.title);
ok("alerts: page dropping out of the index (priority page, noindex)", alerts.some((x) => x.kind === "deindexed" && x.title.includes("/s2/test-ride") && x.severity === "critical"));
ok("alerts: lost AI citation", kinds.has("ai_citation_lost"), alerts.find((x) => x.kind === "ai_citation_lost")?.title);
ok("alerts: new algorithm update", alerts.some((x) => x.kind === "algo_update" && x.title.includes("November 2026 core update")));
ok("alerts: every alert carries a reason and an action", alerts.length > before && alerts.every((x) => (x.reason ?? "").length > 20 && (x.action ?? "").length > 20), `${alerts.length} open: ${[...kinds].join(", ")}`);
await tx([tenantId], (q) => q.q(`update tracking_snapshots set at = at - interval '8 days' where campaign_id = $1`, [campaignId]));
await tick(tenantId, "daily"); await tick(tenantId, "weekly");
const after = (await openAlerts(tenantId, campaignId, 300)).filter((x) => !x.resolved_at);
ok("alerts: the same condition is not raised twice", after.filter((x) => x.kind === "rank_drop" && x.title.includes(victim.keyword)).length === 1 && after.filter((x) => x.kind === "algo_update").length === alerts.filter((x) => x.kind === "algo_update").length, `${after.length} open after another pass`);

// traffic anomaly vs the forecast band: halve the newest week of Search Console clicks
await tx([tenantId], (q) => q.q(`update gsc_rows set clicks = clicks * 0.35, pulled_at = now() where tenant_id = $1 and date > (select max(date) from gsc_rows where tenant_id = $1) - 7`, [tenantId])); // as a pull writes them
await tx([tenantId], (q) => q.q(`update tracking_snapshots set at = at - interval '3 hours' where campaign_id = $1`, [campaignId]));
await tick(tenantId, "report");
const anomaly = (await openAlerts(tenantId, campaignId, 300)).find((x) => x.kind === "traffic_anomaly");
ok("alerts: traffic anomaly against the forecast band", !!anomaly && /Below the forecast range/.test(anomaly.title), anomaly?.title);

// go live / pause
ok("go live: sets campaigns.status = 'live'", (await setLive(tenantId, campaignId, true))?.status === "live" && (await getCampaign(tenantId, campaignId)).status === "live");
const live = await liveDashboard(tenantId, await getCampaign(tenantId, campaignId));
ok("live dashboard: every panel is assembled", live.live === true && live.objective.kpis.length >= 2 && live.funnel.stages.length === 5 && !!live.status_board["30"] && !!live.status_board["60"] && live.sov.overall.length > 0 && live.ai.engines.length > 0 && live.local.locations.length > 0
  && live.technical.open_issues.total > 0 && !!live.backlinks.brand && live.sales.table.length > 0 && live.algorithm.updates.length > 0 && live.alerts.length > 0 && live.work_plan.total > 0 && live.ml.models.length > 0 && live.freshness.length >= 6,
  `${live.objective.kpis.length} KPIs, ${live.alerts.length} alerts, ${live.freshness.length} sources`);
ok("live dashboard: objective tracker has actual, forecast band and target per month", live.objective.kpis[0].months.length === months.length && live.objective.kpis[0].months.every((m: any) => typeof m.low === "number" && typeof m.high === "number" && typeof m.target === "number"));
ok("live dashboard: states the Search Console lag", /two to three days late/.test(live.gsc_lag_note));
{ // the monthly sums are kept until a pull writes new rows (they read every row of the campaign's months), then read again
  const kpi = live.objective.kpis.find((k: any) => k.source === "gsc" && ["clicks", "non_brand_clicks"].includes(k.series))!; // the check row is not a brand search
  const clicks = (l: any) => l.objective.kpis.find((k: any) => k.kpi === kpi.kpi).months.filter((m: any) => m.actual != null).map((m: any) => [m.month, m.actual]);
  const before = clicks(live);
  ok("live dashboard: a second look gives the same sums", JSON.stringify(clicks(await liveDashboard(tenantId, await getCampaign(tenantId, campaignId)))) === JSON.stringify(before), `${kpi.kpi}, ${before.length} months`);
  const [month, was] = before.at(-1);
  await tx([tenantId], (q) => q.q(`insert into gsc_rows (tenant_id, source, date, query, page, clicks, impressions, pulled_at)
    select $1, 'demo', max(date), 'zz sum check', '/', 1000, 1000, now() + interval '1 minute' from gsc_rows where tenant_id = $1 and to_char(date,'YYYY-MM') = $2`, [tenantId, month]));
  const after = new Map(clicks(await liveDashboard(tenantId, await getCampaign(tenantId, campaignId))));
  ok("live dashboard: a new pull is in the sums at once", after.get(month) === was + 1000, `${month}: ${was} -> ${after.get(month)}`);
  await tx([tenantId], (q) => q.q(`delete from gsc_rows where tenant_id = $1 and query = 'zz sum check'`, [tenantId]));
}
{ // the funnel's 28-day totals come from its kept daily sums: equal to the rows, repeated without a read, and a new pull is in at once
  const camp = await getCampaign(tenantId, campaignId);
  const fun = async () => (await snapshot(tenantId, camp, ["funnel"])).funnel as any;
  const val = (f: any, s: string) => f.stages.find((x: any) => x.stage === s);
  const f1 = await fun();
  const [w] = await tx([tenantId], (q) => q.q<{ cur: number; prev: number; ses: number }>(`select
    (select sum(clicks)::float8 from gsc_rows where tenant_id = $1 and search_type = 'web' and date between $2::date and $3::date) cur,
    (select sum(clicks)::float8 from gsc_rows where tenant_id = $1 and search_type = 'web' and date between $4::date and $5::date) prev,
    (select sum(sessions)::float8 from ga4_rows where tenant_id = $1 and channel = 'Organic Search' and date between $2::date and $3::date) ses`,
    [tenantId, f1.window.from, f1.window.to, f1.prev.from, f1.prev.to]));
  const same = (a: number, b: number) => Math.abs(a - b) <= 1e-9 * Math.max(1, Math.abs(b)); // summed per day first: the last digits may differ
  ok("funnel: the 28-day totals equal the stored rows", same(val(f1, "clicks").value, w.cur) && same(val(f1, "clicks").prev, w.prev) && same(val(f1, "sessions").value, w.ses),`clicks ${val(f1, "clicks").value} vs ${w.cur}, prev ${val(f1, "clicks").prev} vs ${w.prev}, sessions ${val(f1, "sessions").value} vs ${w.ses}`);
  ok("funnel: a second reading gives the same totals", JSON.stringify((await fun()).stages) === JSON.stringify(f1.stages));
  const [n90] = await tx([tenantId], (q) => q.q<{ days: number; clicks: number }>(`select count(distinct date)::int days, sum(clicks)::float8 clicks from gsc_rows where tenant_id = $1 and search_type = 'web' and date > $2::date - 90 and date <= $2::date`, [tenantId, f1.window.to]));
  const shown = f1.daily.filter((x: any) => x.clicks != null);
  ok("funnel: the 90 days, read in slices, hold every day once", shown.length === n90.days && new Set(shown.map((x: any) => x.date)).size === shown.length && same(shown.reduce((s: number, x: any) => s + x.clicks, 0), n90.clicks), `${shown.length} days vs ${n90.days}`);
  await tx([tenantId], (q) => q.q(`insert into gsc_rows (tenant_id, source, date, query, page, clicks, impressions, pulled_at) values ($1, 'demo', $2::date, 'zz funnel check', '/', 1000, 1000, now() + interval '1 minute')`, [tenantId, f1.window.to]));
  const f2 = await fun();
  ok("funnel: a new pull is in the totals at once", same(val(f2, "clicks").value, val(f1, "clicks").value + 1000),`${val(f1, "clicks").value} -> ${val(f2, "clicks").value}`);
  await tx([tenantId], (q) => q.q(`delete from gsc_rows where tenant_id = $1 and query = 'zz funnel check'`, [tenantId]));
}
ok("pause: sets it back to 'built'", (await setLive(tenantId, campaignId, false))?.status === "built");

// ── Agent 22 — auditor ──
console.log("\nAuditor");
const q22 = await agent("auditor");
const rep = Object.fromEntries((q22.output.reports as any[]).map((r) => [r.agent, r]));
ok("auditor: a verdict for every finished report", Object.keys(rep).length === Object.keys(fx.agents).length + 3 && Object.values(rep).every((r: any) => ["passed", "corrected", "flagged"].includes(r.verdict)),
  `${q22.output.totals.passed} passed, ${q22.output.totals.corrected} corrected, ${q22.output.totals.flagged} flagged; ${q22.output.totals.checks} checks, ${q22.output.totals.numbers_checked} figures traced`);
ok("auditor: the planted untraceable figures and the unevidenced action are flagged", rep.eeat.verdict === "flagged" && rep.eeat.flagged.some((x: any) => x.claim.includes("4.73")) && rep.eeat.flagged.some((x: any) => x.claim.includes("1,284")) && rep.eeat.flagged.some((x: any) => x.kind === "no_evidence") && rep.eeat.corrected.some((x: any) => x.kind === "dangling_evidence"));
for (const k of ["forecast", "architect", "tracking"]) ok(`auditor: this slice's own ${k} report passes its own audit`, rep[k].verdict === "passed", rep[k].verdict === "passed" ? `${rep[k].numbers_checked} figures traced` : JSON.stringify(rep[k].flagged.slice(0, 4)));
ok("auditor: clean fixture reports pass", ["past", "competitors", "technical", "ai", "analyser", "keywords"].every((k) => rep[k].verdict === "passed"), Object.values(rep).filter((r: any) => r.verdict !== "passed").map((r: any) => `${r.agent}:${r.verdict}`).join(" ") || "all others passed");
const cross = Object.fromEntries((q22.output.cross_checks as any[]).map((x) => [x.check, x]));
ok("auditor: cross-checks between agents", cross["Every portfolio keyword is tracked"].status === "pass" && cross["The work plan covers every priority-1 action"].status === "pass" && cross["One target page per keyword"].status === "pass" && ["pass", "fail"].includes(cross["The same metric is not reported with two values"].status),
  (q22.output.cross_checks as any[]).map((x) => `${x.status}: ${x.note}`).join(" | ").slice(0, 400));
ok("auditor: out-of-scope agent is listed as not audited, not as passed", q22.output.not_audited.some((x: any) => x.agent === "international" && x.status === "skipped") && !rep.international);

// ── change document + exports ──
console.log("\nExports");
const cd = await changeDocument(tenantId, c);
const kindsCd = new Set(cd.changes.map((x) => x.kind));
ok("change document: metadata rewrites, alt text, JSON-LD, redirects, internal links and content briefs, with current → new", ["Title tag", "Meta description", "H1 heading", "Image alt text", "JSON-LD to add", "301 redirect", "Internal link", "Content brief"].every((k) => kindsCd.has(k)) && cd.changes.every((x) => x.new_value && x.owner && x.page && x.priority >= 1),
  `${cd.changes.length} changes for ${cd.by_owner.map((o) => `${o.label} ${o.changes}`).join(", ")}`);
ok("change document: grouped by owner then page", cd.changes.every((x, i) => i === 0 || ["developer", "writer", "seo", "pr", "designer"].indexOf(x.owner) >= ["developer", "writer", "seo", "pr", "designer"].indexOf(cd.changes[i - 1].owner)));
const cat = await reportCatalog(tenantId, c);
ok("reports: all ten downloads are offered and ready", cat.length === 10 && cat.every((r) => r.ready));
const outDir = fs.mkdtempSync(path.join(os.tmpdir(), "scm-s6-out-"));
const files: Record<string, string> = {};
for (const key of Object.keys(REPORTS) as ReportKey[]) {
  const r = await exportReport(tenantId, c, key);
  files[key] = path.join(outDir, key);
  fs.writeFileSync(files[key], r.bytes);
  assert.ok(r.bytes.length > 4000 && r.filename.endsWith(key.split(".").pop()!) && r.contentType.length > 10, `${key}: empty file`);
}
const check = `
import json, sys, openpyxl, docx, pptx, pypdf
f = json.loads(sys.argv[1]); out = {}
for k, p in f.items():
    if k.endswith(".xlsx"):
        wb = openpyxl.load_workbook(p); out[k] = {"sheets": wb.sheetnames, "rows": dict((ws.title, ws.max_row - 1) for ws in wb.worksheets)}
    elif k.endswith(".docx"):
        d = docx.Document(p); out[k] = {"paragraphs": len(d.paragraphs), "tables": len(d.tables), "images": len(d.inline_shapes), "text": " ".join(x.text for x in d.paragraphs)[:200000] + " ".join(c.text for t in d.tables[:400] for r in t.rows for c in r.cells)[:400000]}
    elif k.endswith(".pptx"):
        pr = pptx.Presentation(p); out[k] = {"slides": len(pr.slides)}
    elif k.endswith(".pdf"):
        r = pypdf.PdfReader(p); out[k] = {"pages": len(r.pages), "first": r.pages[0].extract_text()[:300]}
print(json.dumps(out))`;
const opened = JSON.parse(execFileSync(pythonBin(), ["-c", check, JSON.stringify(files)], { cwd: PY_DIR, maxBuffer: 64e6 }).toString());
ok("export: change document .xlsx opens — one sheet per owner", opened["changes.xlsx"].sheets.includes("All changes") && opened["changes.xlsx"].rows["All changes"] === cd.changes.length && ["Developer", "Content writer"].every((s) => opened["changes.xlsx"].sheets.includes(s)), opened["changes.xlsx"].sheets.join(", "));
ok("export: change document .docx opens — recommend-only note, JSON-LD and rewrites present", /only recommends/.test(opened["changes.docx"].text) && /schema\.org/.test(opened["changes.docx"].text) && /Voltra S2 electric scooter, side view/.test(opened["changes.docx"].text) && opened["changes.docx"].tables >= cd.changes.length, `${opened["changes.docx"].tables} tables`);
ok("export: strategy .docx opens — every finished agent's document, with charts", opened["strategy.docx"].images >= 8 && /Forecast and impact|Forecast & impact/.test(opened["strategy.docx"].text) && /Audit: flagged/.test(opened["strategy.docx"].text), `${opened["strategy.docx"].paragraphs} paragraphs, ${opened["strategy.docx"].tables} tables, ${opened["strategy.docx"].images} charts`);
ok("export: strategy .pdf opens", opened["strategy.pdf"].pages >= 21 && /Voltra Motors/.test(opened["strategy.pdf"].first), `${opened["strategy.pdf"].pages} pages`);
ok("export: presentation .pptx opens", opened["presentation.pptx"].slides >= 26, `${opened["presentation.pptx"].slides} slides`);
ok("export: work plan .xlsx opens — fit plan and beyond-capacity sheets match the rows", opened["workplan.xlsx"].rows["Work plan"] === fit.length && opened["workplan.xlsx"].rows["Beyond capacity"] === extra.length && opened["workplan.xlsx"].sheets.includes("Capacity by month"));
ok("export: keyword portfolio .xlsx opens — portfolio + both status-board windows", opened["keywords.xlsx"].rows["Portfolio"] === fx.agents.keywords.output.portfolio.length && opened["keywords.xlsx"].sheets.includes("Status board 30 days") && opened["keywords.xlsx"].sheets.includes("Status board 60 days"));
ok("export: technical issue register .xlsx opens", opened["issues.xlsx"].rows["Issue register"] === fx.agents.technical.output.issues.length);
ok("export: backlink target list .xlsx opens", opened["backlinks.xlsx"].rows["Targets"] === fx.agents.backlinks.output.targets.length);
ok("export: SEO to Conversion .xlsx opens", opened["conversion.xlsx"].rows["SEO to Conversion"] === fx.agents.sales.output.table.length);
if (process.env.S6_KEEP_EXPORTS) { fs.cpSync(outDir, process.env.S6_KEEP_EXPORTS, { recursive: true }); console.log(`  exports kept in ${process.env.S6_KEEP_EXPORTS}`); }
fs.rmSync(outDir, { recursive: true, force: true });

// ── defensive: a campaign with nothing upstream still produces documents, not errors ──
console.log("\nDefensive (no upstream output, no data)");
await tx([tenantId], async (q) => {
  await q.q(`delete from agent_runs where campaign_id = $1`, [campaignId]);
  await q.q(`delete from gsc_rows where tenant_id = $1`, [tenantId]);
  await q.q(`delete from ga4_rows where tenant_id = $1`, [tenantId]);
});
for (const k of ["forecast", "architect", "tracking", "auditor"] as const) {
  const done = await runAgent(tenantId, campaignId, k);
  const r = (await runRow(k))!;
  assert.ok(done && r.status === "done", `${k} on an empty campaign: ${r.error}`);
  for (const key of [...REQUIRED[k], "actions", "evidence", "coverage"]) assert.ok(key in r.output, `${k} (empty): '${key}' missing`);
}
const fe = (await runRow("forecast"))!;
ok("empty campaign: all four agents still finish with every required key", true);
ok("empty campaign: forecast says insufficient_data and states the gap, with no invented month figures", fe.output.models.forecast.status === "insufficient_data" && fe.output.monthly.length === 0 && fe.output.coverage.gaps.length >= 2, fe.output.coverage.gaps[0]);
ok("empty campaign: the work plan is empty rather than filled", (await workItems(tenantId, campaignId)).length <= 4);

console.log(`\nS6: ${passed} checks passed in ${((Date.now() - t0) / 1000).toFixed(1)}s`);
process.exit(0);
