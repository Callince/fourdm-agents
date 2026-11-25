import { tx } from "../../db";
import { evaluateAlerts, GSC_LAG_NOTE, openAlerts, SCHEDULE, snapshot } from "../../tracking";
import { asArr, asNum, asStr, briefBlock, bullets, clip, idGen, mdTable, obj, STYLE, strList } from "../shared";
import type { Action, AgentCtx, AgentResult, Evidence } from "../types";

/**
 * Agent 21 — Live tracking and alerts. When the builder runs it takes the FIRST reading of every tracked source from the
 * rows already stored (nothing paid is called here), raises the first alerts and sets out the refresh schedule. From then
 * on src/server/tracking `tick` repeats the readings on schedule; paid refreshes start only when the user presses Go live.
 */
const n0 = (v: number | null | undefined) => (v == null || !isFinite(v) ? "—" : Math.round(v).toLocaleString("en-IN"));
const p1 = (v: number | null | undefined) => (v == null || !isFinite(v) ? "—" : `${(v * 100).toFixed(1)}%`);
const sp = (v: number | null | undefined) => (v == null || !isFinite(v) ? "—" : `${v >= 0 ? "+" : ""}${(v * 100).toFixed(1)}%`);

export async function run(ctx: AgentCtx): Promise<AgentResult> {
  const c = ctx.campaign;
  const live = c.status === "live";
  ctx.log("Taking the first reading of every tracked source from the stored rows (no paid call is made here)");
  const snaps = await snapshot(ctx.tenantId, c, ["funnel", "status_board", "ranks", "sov", "backlinks", "ai", "technical"]);
  ctx.log(`Readings written: ${Object.keys(snaps).join(", ") || "none"}`);
  const raised = await evaluateAlerts(ctx.tenantId, c);
  const alerts = (await openAlerts(ctx.tenantId, c.id, 40)).filter((a) => !a.resolved_at);
  ctx.log(`${raised} new alert(s); ${alerts.length} open in all`);
  const work = await tx([ctx.tenantId], (q) => q.one<{ total: number; done: number; doing: number }>(
    `select count(*)::int total, count(*) filter (where status = 'done')::int done, count(*) filter (where status = 'doing')::int doing from work_items where campaign_id = $1 and fits_capacity and status <> 'dropped'`, [c.id]));

  const fu = obj(snaps.funnel), sb = obj(snaps.status_board), rk = obj(snaps.ranks), sov = obj(snaps.sov), bl = obj(snaps.backlinks), ai = obj(snaps.ai), te = obj(snaps.technical);
  const funnel = asArr(fu.stages).map(obj).map((s) => ({ stage: asStr(s.stage), label: asStr(s.label), value: asNum(s.value), prev: asNum(s.prev), vs_baseline: asNum(s.vs_baseline), source: asStr(s.source), basis: "observed" }));
  const board = (w: "30" | "60") => { const b = obj(sb[w]); return { ...obj(b.counts), tracked: asNum(b.tracked) ?? 0, from: asStr(b.from) || null, to: asStr(b.to) || null, prev_from: asStr(b.prev_from) || null, prev_to: asStr(b.prev_to) || null, computed_by: asStr(b.computed_by) }; };
  const status_board = { "30": board("30"), "60": board("60") };
  const brandSov = asArr(sov.overall).map(obj).find((r) => r.is_brand === true);
  const engines = asArr(ai.engines).map(obj);

  const ev = idGen("TE"), ac = idGen("TR");
  const evidence: Evidence[] = [];
  const eF = ev(), eB = ev(), eS = ev();
  evidence.push({ id: eF, kind: "computed", ref: "tracking_snapshots: kind = funnel (latest)", note: `Window ${asStr(obj(fu.window).from) || "—"} → ${asStr(obj(fu.window).to) || "—"}; Search Console through ${asStr(fu.gsc_to) || "—"}, GA4 through ${asStr(fu.ga4_to) || "—"}` });
  evidence.push({ id: eB, kind: "keyword", ref: "tracking_snapshots: kind = status_board (latest), from rank_history + gsc_rows", note: `${status_board["30"].tracked} tracked keyword(s); 30-day and 60-day windows` });
  evidence.push({ id: eS, kind: "computed", ref: "tracking_snapshots: kinds sov, backlinks, ai, technical (latest)", note: "First weekly readings, from stored rows" });

  const actions: Action[] = [];
  if (!fu.has_data || !asStr(fu.gsc_to))
    actions.push({ id: ac(), title: "Connect Search Console so clicks, impressions and positions can be tracked", detail: "No Search Console rows are stored for this brand — the top of the funnel and the keyword status board are empty.", how_to: "Open Connect accounts → Google Search Console → connect the verified property for this site. The first pull reads up to 16 months; after that it refreshes daily.", workstream: "tracking", owner: "seo", effort_hours: 0.5, impact: null, priority: 1, journey_stage: "retention", evidence_ids: [eF] });
  const ke = funnel.find((s) => s.stage === "key_events");
  if (asStr(fu.ga4_to) && !(ke?.value ?? 0))
    actions.push({ id: ac(), title: "Mark the enquiry / purchase event as a key event in GA4", detail: "GA4 organic sessions are stored but no key event was recorded in the last 28 days — the bottom of the funnel cannot be measured.", how_to: "In GA4 → Admin → Events, find the event fired on the enquiry / lead form submit (or purchase) and switch on “Mark as key event”. If no such event exists, ask the developer to fire `generate_lead` on a successful form submit. Key events appear from the next day.", workstream: "tracking", owner: "developer", effort_hours: 2, impact: null, priority: 1, journey_stage: "decision", evidence_ids: [eF] });
  if (!live)
    actions.push({ id: ac(), title: "Press Go live when the campaign starts, to switch on the scheduled paid position checks", detail: "The campaign is built but not live. Search Console, GA4 and own-site checks refresh free of charge; the daily DataForSEO position check for the tracked keywords stays off until Go live. Share of voice, backlink and AI readings are recomputed weekly from stored rows and re-pulled when their agents are re-run.", how_to: "Open Live dashboard → Go live. Pause it there at any time; pausing stops the paid position checks and keeps every reading already stored.", workstream: "tracking", owner: "seo", effort_hours: 0.1, impact: null, priority: 2, journey_stage: "retention", evidence_ids: [eS] });
  actions.push({ id: ac(), title: "Review the alert feed weekly and record what was done", detail: `${alerts.length} alert(s) are open now. Each carries the likely reason and the recommended action.`, how_to: "Every Monday open Live dashboard → Alerts. For each open alert carry out the action (or decide it is not needed), then mark it resolved. Mark finished work-plan items done on Work plan & reports so the dashboard can show progress beside the movement that followed.", workstream: "tracking", owner: "seo", effort_hours: 1, impact: null, priority: 3, journey_stage: "retention", evidence_ids: [eF, eB] });

  const gaps = [
    !fu.has_data ? "No Search Console or GA4 organic rows are stored — the funnel is empty." : "", !asStr(rk.date) ? "No positions are stored for the tracked keywords — the status board is empty." : "",
    !asArr(sov.overall).length ? "Share of voice has no reading (no competitor ranking rows)." : "", !bl.has_data ? "No backlink rows are stored." : "", !ai.has_data ? "No AI probe rows are stored." : "",
    te.recheck && te.recheck !== "ok" ? `Critical-page re-check not run: ${asStr(te.recheck, 300)}.` : "", !live ? "The paid daily position check is off until the campaign is put live." : "",
  ].filter(Boolean);

  const output = {
    as_of: new Date().toISOString(), live, schedule: SCHEDULE, funnel, funnel_window: fu.window ?? null, funnel_rates: fu.rates ?? null, status_board,
    alerts: alerts.map((a) => ({ id: a.id, kind: a.kind, severity: a.severity, title: a.title, detail: a.detail, reason: a.reason, action: a.action, created_at: a.created_at })), alerts_open: alerts.length, alerts_raised: raised,
    ranks: { date: rk.date ?? null, tracked: asNum(rk.tracked) ?? 0, ranking: asNum(rk.ranking), buckets: rk.buckets ?? null, avg_position: asNum(rk.avg_position) },
    sov: { brand: asNum(obj(brandSov).sov), basis: asStr(sov.basis) || "estimated", source: asStr(sov.source), domains: asArr(sov.overall).length },
    backlinks: bl.brand ?? null, ai: engines.map((e) => ({ engine: asStr(e.engine), runs: asNum(e.runs), mention_rate: asNum(e.mention_rate), citation_rate: asNum(e.citation_rate) })),
    technical: { score: asNum(te.score), score_source: te.score_source ?? null, open_issues: te.open_issues ?? null, pages: asNum(te.pages), indexable: asNum(te.indexable), recheck: te.recheck ?? null },
    work_plan: work ?? { total: 0, done: 0, doing: 0 }, freshness: { gsc_to: fu.gsc_to ?? null, ga4_to: fu.ga4_to ?? null, gsc_lag_days: asNum(fu.lag_days), lag_note: GSC_LAG_NOTE },
    actions, evidence, coverage: { sources: ["gsc_rows", "ga4_rows", "rank_history + tracked_keywords", "domain_keywords", "backlinks", "ai_probes", "crawl_pages", "algo_updates", "work_items"], gaps },
  };

  const llm = funnel.length ? await ctx.llm({
    system: `${STYLE}\nYou are writing the opening note of a live tracking report. Reply with JSON: {"reading": string[] (2-4 short paragraphs on where the campaign stands at this first reading), "watch": string[] (3-5 specific things to watch in the first month)}. Quote only figures present in the input.`,
    prompt: `Brief:\n${clip(briefBlock(c), 2500)}\n\nFirst reading (computed):\n${clip({ funnel, status_board, ranks: output.ranks, sov: output.sov, ai: output.ai, technical: output.technical, alerts: output.alerts.slice(0, 12).map((a) => ({ kind: a.kind, title: a.title })) }, 10000, 30)}`, json: true,
  }) : null;
  let reading: string[] = [], watch: string[] = [];
  if (llm) {
    try {
      const j = obj(JSON.parse(llm.text.replace(/^```(?:json)?|```$/g, "").trim()));
      reading = strList(j.reading, 5, 1200);
      watch = strList(j.watch, 6, 400);
    } catch {
      ctx.log("The model's reply was not usable JSON — the note is written from the computed readings.");
    }
  }
  const mode: "llm" | "rules" = llm && reading.length ? "llm" : "rules";
  const b30 = status_board["30"] as Record<string, unknown>, b60 = status_board["60"] as Record<string, unknown>;
  if (!reading.length)
    reading = [
      fu.has_data ? `This is the first reading. The funnel covers ${asStr(obj(fu.window).from)} to ${asStr(obj(fu.window).to)} — the 28 days ending on the newest day Search Console has published — and is compared with the 28 days before.` : "This is the first reading, and there is no stored Search Console or GA4 organic data to read yet.",
      asNum(b30.tracked) ? `${n0(asNum(b30.tracked))} keyword(s) are tracked. Over 30 days ${n0(asNum(b30.winning))} are winning, ${n0(asNum(b30.lost))} lost and ${n0(asNum(b30.retention))} holding; over 60 days ${n0(asNum(b60.winning))} winning, ${n0(asNum(b60.lost))} lost and ${n0(asNum(b60.retention))} holding.` : "No keyword positions are stored yet, so the status board is empty.",
      live ? "The campaign is live: the paid daily position check runs on the schedule below." : "The campaign is not live yet. Free sources refresh on schedule; the paid daily position check (DataForSEO) starts when Go live is pressed on the live dashboard.",
    ];
  if (!watch.length) watch = [GSC_LAG_NOTE, "Priority keywords that fall three or more positions week on week raise an alert with the likely reason.", "Clicks and sessions are checked against the forecast range every two hours once a forecast exists.", "robots.txt, noindex and the priority pages are re-checked daily; AI citations, share of voice and backlinks weekly."];

  const md = [
    `# Live tracking — first reading for ${c.brand}`,
    reading.join("\n\n"),
    `## Organic funnel`,
    mdTable(["Stage", "Last 28 days", "Previous 28 days", "Change", "Source"], funnel.map((s) => [s.label, n0(s.value), n0(s.prev), sp(s.vs_baseline), s.source === "gsc" ? "Search Console" : "GA4"])) || "_No funnel data is stored._",
    `> ${GSC_LAG_NOTE}${asNum(fu.lag_days) != null ? ` The newest Search Console day on record is ${asStr(fu.gsc_to)}, ${asNum(fu.lag_days)} day(s) ago.` : ""}`,
    `## Keyword status board`,
    mdTable(["Window", "Tracked", "Winning", "Lost", "Retention", "AI", "Compared"], (["30", "60"] as const).map((w) => { const b = status_board[w] as Record<string, unknown>; return [`${w} days`, n0(asNum(b.tracked)), n0(asNum(b.winning)), n0(asNum(b.lost)), n0(asNum(b.retention)), n0(asNum(b.ai)), b.from ? `${b.from} → ${b.to} vs ${b.prev_from} → ${b.prev_to}` : "—"]; })),
    asStr(b30.computed_by) ? `_Computed by: ${asStr(b30.computed_by)}._` : "",
    `## Other readings`,
    mdTable(["Reading", "Value", "Basis"], [
      ["Tracked keywords in the top 3", n0(asNum(obj(rk.buckets).top3)), "observed / tracked positions"], ["Tracked keywords in positions 4–10", n0(asNum(obj(rk.buckets).top10)), "observed / tracked positions"],
      ["Brand share of voice", p1(output.sov.brand), `${output.sov.basis} — ${output.sov.source || "no reading"}`], ["Referring domains (brand)", n0(asNum(obj(bl.brand).ref_domains)), "estimated — third-party link index"],
      ["Technical health score", asNum(te.score) == null ? "—" : String(asNum(te.score)), asStr(te.score_source) || "no reading"], ["Open critical / high technical issues", `${n0(asNum(obj(te.open_issues).critical))} / ${n0(asNum(obj(te.open_issues).high))}`, "technical agent"],
    ]),
    engines.length ? `### AI visibility by engine\n${mdTable(["Engine", "Runs", "Mention rate", "Citation rate"], engines.map((e) => [asStr(e.engine), n0(asNum(e.runs)), p1(asNum(e.mention_rate)), p1(asNum(e.citation_rate))]))}` : "",
    `## Alerts (${alerts.length} open)`,
    alerts.length ? mdTable(["Severity", "Alert", "Likely reason", "Recommended action"], alerts.slice(0, 15).map((a) => [a.severity, a.title, (a.reason ?? "").slice(0, 220), (a.action ?? "").slice(0, 260)])) : "_No alert is open at this first reading._",
    `## Refresh schedule`,
    mdTable(["Source", "Refreshed", "Delay", "Runs when"], SCHEDULE.map((s) => [s.source, s.every, s.lag, s.paid ? "paid part only when live" : "always (no paid call)"])),
    `## What to watch\n${bullets(watch)}`,
    gaps.length ? `## Not readable at this reading\n${bullets(gaps)}` : "",
  ].filter(Boolean).join("\n\n");

  return { output, markdown: md, mode };
}
