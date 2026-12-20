import "server-only";
import { campaignMonths } from "@/lib/seo";
import { tx } from "../db";
import type { Campaign } from "../campaigns";
import { asArr, asNum, asStr, obj } from "../agents/shared";
import { GSC_LAG_NOTE, latestSnaps, openAlertCount, openAlerts, SCHEDULE, trackingLog } from "./index";

/**
 * Everything the separate live dashboard shows, assembled from stored readings (tracking_snapshots), the stored rows and
 * the agents' computed outputs. Nothing here calls a paid tool or a model; a panel with no data says what is missing.
 */
const reEsc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const daysIn = (m: string) => new Date(Date.UTC(Number(m.slice(0, 4)), Number(m.slice(5, 7)), 0)).getUTCDate();

// The monthly Search Console / GA4 sums read every row of the campaign's months (seconds on a multi-million-row brand,
// and the embedded database answers nothing else meanwhile). Rows only change when a pull writes them, so the sums are
// kept until that source's last pull time moves. ponytail: per process; a restart reads them again once.
const sums = new Map<string, { stamp: string; rows: unknown }>();
async function keep<T>(key: string, pulled: unknown, read: () => Promise<T>): Promise<T> {
  const stamp = pulled ? JSON.stringify(pulled) : ""; // a Date or a string, either way to the millisecond
  const hit = sums.get(key);
  if (stamp && hit?.stamp === stamp) return hit.rows as T;
  const rows = await read();
  if (stamp) sums.set(key, { stamp, rows });
  return rows;
}
// The newest pull time, from the last week of dates only: every pull rewrites the latest days, and the dates index
// makes that a few thousand rows instead of all of them (4.5 s -> 18 ms on 3.4 M Search Console rows).
const lastPull = (table: "gsc_rows" | "ga4_rows") =>
  `(select max(pulled_at) from ${table} where tenant_id = $1 and date >= (select max(date) from ${table} where tenant_id = $1) - 7)`;

export async function liveDashboard(tenantId: string, c: Campaign) {
  const months = campaignMonths(c);
  const brandRe = c.brand_terms.filter((t) => t.trim()).length ? `\\m(${c.brand_terms.filter((t) => t.trim()).map((t) => reEsc(t.trim())).join("|")})\\M` : "$^";
  const [snaps, alerts, openCount, d] = await Promise.all([
    latestSnaps(tenantId, c.id, 30),
    openAlerts(tenantId, c.id, 80),
    openAlertCount(tenantId, c.id),
    tx([tenantId], async (q) => {
      const fresh = await q.one<Record<string, string | null>>(
        `select (select to_char(max(date),'YYYY-MM-DD') from gsc_rows where tenant_id = $1) gsc_date, ${lastPull("gsc_rows")} gsc_pulled,
                (select to_char(max(date),'YYYY-MM-DD') from ga4_rows where tenant_id = $1) ga4_date, ${lastPull("ga4_rows")} ga4_pulled,
                (select to_char(max(date),'YYYY-MM-DD') from rank_history where campaign_id = $2) rank_date, (select max(fetched_at) from domain_keywords where campaign_id = $2) sov_fetched,
                (select max(fetched_at) from backlinks where campaign_id = $2) links_fetched, (select max(at) from ai_probes where campaign_id = $2) ai_at, (select max(crawled_at) from crawl_pages where campaign_id = $2 and is_own) crawl_at,
                (select max(fetched_at) from algo_updates) algo_at`, [tenantId, c.id]);
      const span = months.length ? [`${months[0]}-01`, `${months[months.length - 1]}-${daysIn(months[months.length - 1])}`] : [];
      return {
      fresh,
      runs: await q.q<{ agent: string; status: string; output: Record<string, unknown> | null; finished_at: string | null }>(
        `select agent, status, output, finished_at from agent_runs where campaign_id = $1 and agent in ('objective','forecast','competitors','ai','local','technical','backlinks','sales','analyser','tracking','architect','auditor','keywords')`, [c.id]),
      gscM: months.length ? await keep(`gsc|${tenantId}|${span}|${brandRe}`, fresh?.gsc_pulled, () => q.q<{ month: string; days: number; clicks: number; impressions: number; non_brand_clicks: number }>(
        `select to_char(date,'YYYY-MM') as month, count(distinct date)::int as days, sum(clicks)::float8 clicks, sum(impressions)::float8 impressions, sum(case when query ~* $4 then 0 else clicks end)::float8 non_brand_clicks
         from gsc_rows where tenant_id = $1 and search_type = 'web' and date between $2::date and $3::date group by 1`, [tenantId, ...span, brandRe])) : [],
      ga4M: months.length ? await keep(`ga4|${tenantId}|${span}`, fresh?.ga4_pulled, () => q.q<{ month: string; days: number; sessions: number; engaged_sessions: number; key_events: number }>(
        `select to_char(date,'YYYY-MM') as month, count(distinct date)::int as days, sum(sessions)::float8 sessions, sum(engaged_sessions)::float8 engaged_sessions, sum(key_events)::float8 key_events
         from ga4_rows where tenant_id = $1 and channel = 'Organic Search' and date between $2::date and $3::date group by 1`, [tenantId, ...span])) : [],
      models: await q.q<{ kind: string; status: string; algo: string | null; metrics: Record<string, unknown> | null; error: string | null; created_at: string }>(
        `select distinct on (kind) kind, status, algo, metrics, error, created_at from ml_models where campaign_id = $1 order by kind, created_at desc`, [c.id]),
      work: await q.q<{ workstream: string; status: string; n: number; hours: number }>(`select workstream, status, count(*)::int n, coalesce(sum(effort_hours),0)::float8 hours from work_items where campaign_id = $1 and fits_capacity and status <> 'dropped' group by 1, 2`, [c.id]),
      doneItems: await q.q<{ id: string; title: string; page: string; workstream: string; done_at: string; agent: string; action_id: string }>(
        `select id, title, page, workstream, done_at, agent, action_id from work_items where campaign_id = $1 and status = 'done' and done_at is not null order by done_at desc limit 12`, [c.id]),
      algo: await q.q<{ engine: string; date: string | null; title: string; url: string; kind: string; official: boolean; summary: string | null; fetched_at: string }>(
        `select engine, to_char(date,'YYYY-MM-DD') date, title, url, kind, official, summary, fetched_at from algo_updates order by coalesce(date, fetched_at::date) desc limit 25`).catch(() => []),
      };
    }),
  ]);
  const out = (a: string) => obj(d.runs.find((r) => r.agent === a && r.status === "done")?.output);
  const has = (a: string) => d.runs.some((r) => r.agent === a && r.status === "done");
  const snap = (k: string) => snaps[k]?.[0] ?? null;
  const fc = out("forecast"), objective = out("objective");

  // ── objective tracker: actual vs forecast band vs target, per KPI and month ──
  const actual = new Map<string, Record<string, number>>();
  for (const r of d.gscM) actual.set(r.month, { ...(actual.get(r.month) ?? {}), clicks: r.clicks, impressions: r.impressions, non_brand_clicks: r.non_brand_clicks, gsc_days: r.days });
  for (const r of d.ga4M) actual.set(r.month, { ...(actual.get(r.month) ?? {}), sessions: r.sessions, engaged_sessions: r.engaged_sessions, key_events: r.key_events, ga4_days: r.days });
  const kpis = asArr(fc.kpis).map(obj).map((k) => {
    const series = asStr(k.series);
    const band = asArr(obj(fc.series)[series]).map(obj);
    const ok = asArr(objective.kpis).map(obj).find((x) => asStr(x.kpi) === asStr(k.kpi));
    const targets = new Map(asArr(ok?.monthly).map(obj).map((m) => [asStr(m.month), asNum(m.target)]));
    const gsc = ["clicks", "impressions", "non_brand_clicks"].includes(series);
    return {
      kpi: asStr(k.kpi), unit: asStr(k.unit) || null, series: series || null, compare: asStr(k.compare) || null, target: asNum(k.target), expected: asNum(k.expected_total), low: asNum(k.low), high: asNum(k.high), baseline: asNum(k.baseline_total),
      gap: asNum(k.gap), verdict: asStr(k.verdict) || null, note: asStr(k.note) || null, source: series ? (gsc ? "gsc" : "ga4") : null,
      months: band.map((b) => {
        const m = asStr(b.month), a = actual.get(m);
        const days = a ? (gsc ? a.gsc_days : a.ga4_days) ?? 0 : 0;
        return { month: m, actual: a && days ? a[series] ?? null : null, actual_days: days, complete: days >= daysIn(m), baseline: asNum(b.baseline), expected: asNum(b.expected), low: asNum(b.low), high: asNum(b.high), target: targets.get(m) ?? null };
      }),
    };
  });

  // ── work plan progress, and what moved after each finished item (what followed — not proof of cause) ──
  const ws = [...new Set(d.work.map((w) => w.workstream))];
  const sum = (f: (w: { status: string }) => boolean, k: "n" | "hours" = "n") => d.work.filter(f).reduce((s, w) => s + w[k], 0);
  const followed = await tx([tenantId], async (q) => {
    const res: { id: string; before_c: number | null; after_c: number | null; days: number }[] = [];
    for (const it of d.doneItems.filter((i) => /^https?:\/\//.test(i.page)).slice(0, 8)) {
      const r = await q.one<{ before_c: number | null; after_c: number | null; days: number }>(
        `select (select sum(clicks)::float8 from gsc_rows where tenant_id = $1 and page = $2 and date < $3::date and date >= $3::date - 14) as before_c,
                (select sum(clicks)::float8 from gsc_rows where tenant_id = $1 and page = $2 and date > $3::date and date <= $3::date + 14) as after_c,
                (select count(distinct date)::int from gsc_rows where tenant_id = $1 and date > $3::date and date <= $3::date + 14) as days`, [tenantId, it.page, it.done_at]);
      if (r) res.push({ id: it.id, ...r });
    }
    return res;
  });

  const fu = obj(snap("funnel")?.data), sb = obj(snap("status_board")?.data), sv = obj(snap("sov")?.data), ai = obj(snap("ai")?.data), te = obj(snap("technical")?.data), bl = obj(snap("backlinks")?.data), rk = obj(snap("ranks")?.data);
  const comp = out("competitors"), loc = out("local"), sales = out("sales"), links = out("backlinks"), aiOut = out("ai"), audit = out("auditor");
  const f = d.fresh ?? {};
  const at = (k: string) => snap(k)?.at ?? null;
  const freshness = [
    { source: "GA4 organic sessions and key events", latest: f.ga4_date, checked_at: f.ga4_pulled, every: "hourly", note: f.ga4_date ? "Newest day in the stored GA4 rows." : "GA4 is not connected or has no organic rows." },
    { source: "Search Console clicks and impressions", latest: f.gsc_date, checked_at: f.gsc_pulled, every: "daily", note: f.gsc_date ? GSC_LAG_NOTE : "Search Console is not connected or has no rows." },
    { source: "Dashboard snapshot (funnel)", latest: at("funnel"), checked_at: at("funnel"), every: "2 hours", note: "When the funnel was last recomputed." },
    { source: "Tracked keyword positions", latest: f.rank_date, checked_at: at("ranks"), every: "daily", note: f.rank_date ? `Positions from: ${asArr(rk.sources).join(", ") || "stored rows"}${c.status === "live" ? "" : " — DataForSEO positions start when the campaign is live"}.` : "No positions stored yet." },
    { source: "Share of voice", latest: f.sov_fetched, checked_at: at("sov"), every: "weekly", note: asStr(sv.source) ? `Reading from: ${asStr(sv.source)}. Third-party estimate; re-pulled when the competitive intelligence agent is re-run.` : "No reading yet." },
    { source: "Backlinks", latest: f.links_fetched, checked_at: at("backlinks"), every: "weekly", note: f.links_fetched ? "Third-party link index — an estimate; re-pulled when the backlinks agent is re-run." : "No backlink rows stored." },
    { source: "AI visibility", latest: f.ai_at, checked_at: at("ai"), every: "weekly", note: f.ai_at ? "Rates over repeated runs; answers vary. New probes run when the AI visibility agent is re-run." : "No AI probes stored." },
    { source: "Technical health crawl", latest: f.crawl_at, checked_at: at("technical"), every: "weekly (critical pages daily)", note: asStr(te.recheck) && te.recheck !== "ok" ? `Critical-page re-check: ${asStr(te.recheck, 200)}.` : "Own-site crawl." },
    { source: "Algorithm change log", latest: f.algo_at, checked_at: f.algo_at, every: "daily", note: f.algo_at ? "Official search-engine sources." : "The change log has not been read yet." },
  ];
  const hist = (kind: string, pick: (x: Record<string, unknown>) => number | null) => (snaps[kind] ?? []).map((s) => ({ at: s.at, value: pick(s.data) })).filter((x) => x.value != null).reverse();

  return {
    campaign: { id: c.id, name: c.name, brand: c.brand, status: c.status, is_demo: c.is_demo, start_date: c.start_date, end_date: c.end_date },
    live: c.status === "live", can_go_live: c.status === "built" || c.status === "live", built: has("architect"), as_of: new Date().toISOString(), gsc_lag_note: GSC_LAG_NOTE, schedule: SCHEDULE,
    objective: { statement: asStr(objective.objective, 600) || c.objective, primary: objective.primary ?? null, feasibility: obj(objective.feasibility).verdict ?? null, kpis, has_forecast: has("forecast"), has_objective: has("objective") },
    funnel: { has_data: fu.has_data === true, stages: asArr(fu.stages), window: fu.window ?? null, prev: fu.prev ?? null, rates: fu.rates ?? null, daily: asArr(fu.daily), note: asStr(fu.note), lag_days: asNum(fu.lag_days), gsc_to: fu.gsc_to ?? null, ga4_to: fu.ga4_to ?? null, as_of: at("funnel") },
    sov: { basis: asStr(sv.basis) || "estimated", source: asStr(sv.source) || null, overall: asArr(sv.overall), by_cluster: asArr(sv.by_cluster), as_of: at("sov"), ownership: asArr(comp.cluster_ownership).slice(0, 40),
      history: hist("sov", (x) => asNum(obj(asArr(x.overall).map(obj).find((r) => r.is_brand === true)).sov)) },
    status_board: { "30": sb["30"] ?? null, "60": sb["60"] ?? null, as_of: at("status_board") },
    ranks: { ...rk, as_of: at("ranks"), history: hist("ranks", (x) => asNum(obj(x.buckets).top3)) },
    ai: { has_data: ai.has_data === true, engines: asArr(ai.engines), note: asStr(ai.note), as_of: at("ai"), referrals: asArr(aiOut.referrals).slice(0, 10) },
    local: { available: has("local"), locations: asArr(loc.locations), scorecard: asArr(loc.scorecard), category_avg: asNum(loc.category_avg) },
    technical: { score: asNum(te.score), score_source: te.score_source ?? null, open_issues: (te.open_issues ?? { critical: 0, high: 0, medium: 0, low: 0, total: 0 }) as { critical: number; high: number; medium: number; low: number; total: number }, top_issues: asArr(te.top_issues), pages: asNum(te.pages), indexable: asNum(te.indexable), errors: asNum(te.errors),
      priority_blocked: asArr(te.priority_blocked), changed: asArr(te.changed), recheck: te.recheck ?? null, as_of: at("technical"), history: hist("technical", (x) => asNum(x.score)) },
    backlinks: { has_data: bl.has_data === true, basis: "estimated", brand: bl.brand ?? null, competitors: asArr(bl.competitors), monthly: asArr(obj(links.brand).new_lost_monthly).slice(-12), velocity: links.velocity ?? null, as_of: at("backlinks"),
      history: hist("backlinks", (x) => asNum(obj(x.brand).ref_domains)) },
    sales: { available: has("sales"), has_conversions: sales.has_conversions ?? null, value_basis: asStr(sales.value_basis) || null, table: asArr(sales.table).slice(0, 60), limits: asArr(sales.limits).slice(0, 8) },
    algorithm: { updates: d.algo, last_checked: f.algo_at ?? null },
    alerts, open_alert_count: openCount ?? { total: 0, critical: 0 },
    work_plan: {
      total: sum(() => true), done: sum((w) => w.status === "done"), doing: sum((w) => w.status === "doing"), todo: sum((w) => w.status === "todo"), hours_total: Math.round(sum(() => true, "hours") * 10) / 10, hours_done: Math.round(sum((w) => w.status === "done", "hours") * 10) / 10,
      by_workstream: ws.map((w) => ({ workstream: w, total: d.work.filter((x) => x.workstream === w).reduce((s, x) => s + x.n, 0), done: d.work.filter((x) => x.workstream === w && x.status === "done").reduce((s, x) => s + x.n, 0), doing: d.work.filter((x) => x.workstream === w && x.status === "doing").reduce((s, x) => s + x.n, 0) })),
      recent_done: d.doneItems.map((i) => {
        const m = followed.find((x) => x.id === i.id);
        return { ...i, clicks_before_14d: m?.before_c ?? null, clicks_after_14d: m && m.days >= 14 ? m.after_c ?? null : null, after_note: !/^https?:\/\//.test(i.page) ? "Site-wide item — no single page to compare." : !m || m.days < 14 ? "Fewer than 14 published Search Console days since it was marked done." : "Clicks on this page, 14 days before and after — what followed, not proof of cause." };
      }),
    },
    ml: {
      models: d.models, win_probability: obj(fc.models).win_probability ?? obj(out("keywords").model) ?? null,
      forecast_vs_actual: (kpis.find((k) => k.series === asStr(fc.primary_series)) ?? { months: asArr(fc.monthly).map(obj).map((b) => { const a = actual.get(asStr(b.month)); return { month: asStr(b.month), actual: a?.clicks ?? null, actual_days: a?.gsc_days ?? 0, complete: (a?.gsc_days ?? 0) >= daysIn(asStr(b.month)), baseline: asNum(b.baseline), expected: asNum(b.expected), low: asNum(b.low), high: asNum(b.high), target: null }; }) }).months,
      primary_series: asStr(fc.primary_series) || null, assumptions: asArr(fc.assumptions).slice(0, 12),
    },
    audit: audit.totals ?? null, freshness, log: trackingLog(tenantId),
  };
}
