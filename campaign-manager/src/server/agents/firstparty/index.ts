import type { AgentCtx, AgentResult } from "../types";
import { tx } from "../../db";
import { analyse } from "../../firstparty";
import { factSheet, groundNarrative, narrativePrompt, rulesNarrative } from "../../firstparty/narrative";
import type { Analysis, Narrative, SegRow } from "../../firstparty/types";

/**
 * First-party audience agent: runs the same pandas analysis the hourly tick runs, once, and writes it up.
 * Every figure in the document comes from `funnel_analyze`; the model (when a key exists) only contributes
 * prose, and each paragraph is checked against the fact sheet before it is kept.
 */

const n = (v: number | null | undefined) => (v == null || !isFinite(v) ? "—" : new Intl.NumberFormat("en-IN", { maximumFractionDigits: 0 }).format(Math.round(v)));
const p = (v: number | null | undefined, d = 2) => (v == null || !isFinite(v) ? "—" : `${(v * 100).toFixed(d)}%`);
const sp = (v: number | null | undefined) => (v == null || !isFinite(v) ? "—" : `${v > 0 ? "+" : ""}${(v * 100).toFixed(1)}%`);
const cell = (s: string) => s.replace(/\|/g, "/").replace(/\n/g, " ");

function segTable(title: string, rows: SegRow[], max = 6) {
  if (!rows.length) return "";
  return [`**${title}**`, "", "| Segment | Sessions | Engaged | Leads | Lead rate | Read |", "|---|---:|---:|---:|---:|---|",
    ...rows.slice(0, max).map((r) => `| ${cell(r.label)} | ${n(r.sessions)} | ${p(r.engagement_rate, 1)} | ${n(r.leads)} | ${p(r.lead_rate)} | ${r.small_sample ? "small sample" : r.significant ? (r.vs_overall != null && r.vs_overall > 0 ? "above the rest" : "below the rest") : "no clear difference"} |`), ""].join("\n");
}

export function document(a: Analysis, nar: Narrative, brand: string): string {
  if (!a.has_data) {
    return [`# First-party audience funnel — ${brand}`, "", "**No first-party data is stored for this brand, so this section is empty.**", "",
      a.reason ?? "", "", "Nothing has been estimated or filled in. To build the funnel:", "",
      "1. Open **Connect** and link the brand's GA4 property and Search Console site.", "2. Pull data (90 days is enough for the first read).",
      "3. Re-run this agent — the funnel, the audience buckets and the activation plan are computed from those rows.", "",
      "Once the campaign is live, the same analysis runs every hour and the dashboard refreshes every two hours."].join("\n");
  }
  const L: string[] = [];
  const w = a.window!;
  // In rules mode the sections below already say everything the rules paragraphs would; model prose is added only when it exists.
  const say = (i: number) => (nar.mode === "llm" && nar.paragraphs[i] ? [nar.paragraphs[i], ""] : []);
  L.push(`# First-party audience funnel — ${brand}`, "");
  L.push(`**${nar.headline}**`, "");
  L.push(`_${w.label}: ${w.from} to ${w.to} (${w.days} days). Sources: ${[a.sources?.ga4 ? `GA4 (${a.sources.hourly ? "hourly + daily rows" : "daily rows"}, to ${a.sources.ga4_latest})` : "GA4 not connected", a.sources?.gsc ? `Search Console (to ${a.sources.gsc_latest})` : "Search Console not connected"].join("; ")}. Analysis: pandas; narrative: ${nar.mode === "llm" ? `model (${nar.model ?? "OpenRouter"}), every figure checked against the computed sheet` : "written from the computed numbers (no model)"}._`, "");

  L.push("## What the funnel shows", "");
  L.push("| Stage | Volume | Rate from the previous stage | Lost at this step |", "|---|---:|---|---:|");
  for (const s of a.funnel) L.push(`| ${s.stage} | ${n(s.value)} | ${s.rate == null ? (s.comparable ? "—" : "not a conversion step (different source)") : `${p(s.rate)} ${s.rate_label ?? ""}`} | ${s.drop == null ? "—" : n(s.drop)} |`);
  L.push("");
  L.push(...say(0));
  const noteStages = a.funnel.filter((s) => s.note).map((s) => `- **${s.stage}:** ${s.note}`);
  if (noteStages.length) L.push(...noteStages, "");

  L.push("## Where it leaks", "");
  if (a.leak) {
    L.push(a.leak.text, "");
    if (a.leak.worst_segments?.length) {
      L.push("Segments furthest below the site average at this step (statistically clear only):", "");
      for (const x of a.leak.worst_segments) L.push(`- **${x.dim.replace("_", " ")} “${x.segment}”** — ${x.arithmetic}.`);
      L.push("");
    }
  } else L.push("No on-site step could be measured (GA4 is not connected or holds no sessions in this window).", "");
  L.push(...say(1));
  const bd = a.breakdowns;
  if (bd) {
    L.push(`_Breakdowns cover the last 30 days (${bd.window.from} to ${bd.window.to}) so each segment has enough volume to read._`, "");
    L.push(segTable("By channel", bd.channel, 7), segTable("By device", bd.device, 3), segTable("By city", bd.city, 5));
  }
  const lp = a.landing_pages;
  if (lp?.laggards?.length || lp?.leaders?.length) {
    L.push("**Landing pages** (ranked on a volume-weighted lead rate)", "", "| Page | Sessions | Lead rate | Leads vs the site average |", "|---|---:|---:|---:|");
    for (const r of [...(lp.leaders ?? []).slice(0, 2), ...(lp.laggards ?? []).slice(0, 3)].filter((r, i, arr) => arr.findIndex((x) => x.page === r.page) === i))
      L.push(`| ${cell(r.page)} | ${n(r.sessions)} | ${p(r.lead_rate)} | ${r.leads_gap_vs_average == null ? "—" : `${r.leads_gap_vs_average > 0 ? "−" : "+"}${n(Math.abs(r.leads_gap_vs_average))}` } |`);
    L.push("", `_Gap = sessions × (site lead rate ${p(lp.site_lead_rate)} − page lead rate)._`, "");
  }
  for (const d of (a.rate_drops?.drops ?? []).slice(0, 2)) L.push(`> **Sharp drop:** ${d.text} _(${a.rate_drops?.basis})_`, "");

  L.push("## What changed", "");
  if (a.trend?.previous_available === false) L.push(a.trend.note ?? "Not enough stored history for a like-for-like comparison.", "");
  else if (a.trend) {
    L.push(`Last ${a.trend.days} complete days against the ${a.trend.days} before (whole weeks, so the weekday mix matches).`, "", "| Metric | Now | Before | Change | Read |", "|---|---:|---:|---:|---|");
    for (const t of [...a.trend.metrics, ...a.trend.rates].filter((t) => ["sessions", "leads", "search_clicks", "engagement_rate", "lead_rate", "ctr"].includes(t.key))) {
      const isRate = "diff_pp" in t && t.diff_pp !== undefined;
      L.push(`| ${t.label} | ${isRate ? p(t.current) : n(t.current)} | ${t.previous == null ? "—" : isRate ? p(t.previous) : n(t.previous)} | ${sp(t.change)} | ${t.small_sample ? "small sample — do not act on it" : t.significant ? "statistically clear" : "within normal variation"} |`);
    }
    L.push("");
  }
  L.push(...say(2));

  L.push("## Search demand: brand vs non-brand", "");
  const s = a.search;
  if (s?.available && s.current) {
    L.push("| Queries | Impressions | Clicks | CTR | Avg position | Clicks vs previous 30 days |", "|---|---:|---:|---:|---:|---:|");
    L.push(`| Brand | ${n(s.current.brand.impressions)} | ${n(s.current.brand.clicks)} | ${p(s.current.brand.ctr, 1)} | ${s.current.brand.position?.toFixed(1) ?? "—"} | ${sp(s.change?.brand_clicks)} |`);
    L.push(`| Non-brand | ${n(s.current.non_brand.impressions)} | ${n(s.current.non_brand.clicks)} | ${p(s.current.non_brand.ctr, 1)} | ${s.current.non_brand.position?.toFixed(1) ?? "—"} | ${sp(s.change?.non_brand_clicks)} |`, "");
    L.push(`_${s.brand_terms_note} ${s.intent_note}_`, "");
    if (s.striking_distance?.length) L.push(`Non-brand queries ranking 4–20 with real volume (paid cover or SEO targets): ${s.striking_distance.slice(0, 5).map((q) => `“${q.query}” (position ${q.position?.toFixed(1)}, ${n(q.impressions)} impressions)`).join("; ")}.`, "");
  } else L.push(`Search Console is not connected or holds no rows — the top of the funnel and the brand / non-brand split are empty. ${s?.reason ?? ""}`, "");
  L.push(...say(3));

  L.push("## Audience buckets and their real size", "");
  if (a.buckets.length) {
    L.push("Sizes are counted from the stored aggregate rows over the stated window. GA4 exports are not user-level, so a size is sessions or events unless it says otherwise, and buckets overlap.", "");
    L.push("| Bucket | Size | Unit | Basis | Stage | Can be targeted on |", "|---|---:|---|---|---|---|");
    for (const b of a.buckets.slice(0, 10)) L.push(`| ${cell(b.name)} | ${n(b.size)} | ${b.unit} | ${b.basis} | ${b.stage} | ${b.platforms.join(", ")} |`);
    L.push("");
    if (a.buckets.length > 10) L.push(`_${a.buckets.length - 10} smaller buckets are on the funnel dashboard._`, "");
  } else L.push("No buckets — they are sized from GA4 sessions, and GA4 holds no rows for this brand.", "");

  L.push("## Activate now", "");
  const acts = a.activation.filter((x) => x.expected).slice(0, 5);
  if (acts.length) {
    L.push("Ordered by expected leads. **Every figure is a projection**: bucket size × an assumed share (stated range) × the brand's own measured rate with its 95% interval.", "");
    L.push("| # | Audience | Platform | Tactic | Expected in 30 days | Ready? |", "|---:|---|---|---|---|---|");
    for (const x of acts) L.push(`| ${x.priority} | ${cell(x.bucket)} | ${x.platform} | ${cell(x.tactic)} | ${x.expected_text.replace(" in 30 days (projection)", "")} | ${x.ready === true ? "yes" : x.ready === false ? "blocked" : "not checked"} |`);
    L.push("", "The arithmetic behind the top three:", "");
    for (const x of acts.slice(0, 3)) L.push(`- **${x.bucket} → ${x.platform}:** ${x.arithmetic}.${x.cost_ref?.cpl != null ? ` _Your blended CPL on ${x.cost_ref.platform}: ${a.currency ?? ""} ${n(x.cost_ref.cpl)} (observed, own history)._` : ""}`);
    L.push("");
    const needs = new Map<string, string>();
    for (const x of acts) if (!needs.has(x.platform)) needs.set(x.platform, `${x.requires}${x.ready === false ? ` **${x.ready_note}**` : ""}`);
    L.push("What each platform needs before the audience can run:", "");
    for (const [k, v] of needs) L.push(`- **${k}:** ${v}`);
    L.push("");
    const np = a.activation.find((x) => !x.expected);
    if (np) L.push(`Also: **${np.tactic}** (${np.bucket}). ${np.expected_text}`, "");
  } else L.push("No activation routes could be projected from the stored data.", "");
  L.push(...say(4));
  if (nar.mode === "llm" && nar.actions.length) {
    L.push("**Next steps**", "");
    nar.actions.forEach((x, i) => L.push(`${i + 1}. ${x}`));
    L.push("");
  }

  if (a.heatmap?.available && a.heatmap.dayparts) {
    L.push("## When they arrive", "", "| Daypart | Share of sessions | Lead rate | Read |", "|---|---:|---:|---|");
    for (const d of a.heatmap.dayparts) L.push(`| ${d.daypart} | ${p(d.share, 0)} | ${p(d.lead_rate)} | ${d.small_sample ? "small sample" : d.significant ? "differs from the rest of the day" : "no clear difference"} |`);
    L.push("", `_Hourly rows ${a.heatmap.from} to ${a.heatmap.to}._`, "");
  }
  if (nar.mode === "llm") for (const extra of nar.paragraphs.slice(5)) L.push(extra, "");

  L.push("## How to read these numbers", "");
  L.push("- **Observed** — summed from stored GA4 / Search Console rows. **Estimated** — derived from aggregates with a stated approximation (for example, engaged sessions minus leads). **Assumed** — a planning range the data cannot supply.");
  const as = a.assumptions ?? {};
  if (as.return_share) L.push(`- Assumed ranges used in the projections: ${Math.round(as.return_share.low * 100)}–${Math.round(as.return_share.high * 100)}% of a remarketing list returns in 30 days; an ad is shown on ${Math.round((as.paid_capture?.low ?? 0) * 100)}–${Math.round((as.paid_capture?.high ?? 0) * 100)}% of unclicked non-brand impressions; ${Math.round((as.geo_uplift?.low ?? 0) * 100)}–${Math.round((as.geo_uplift?.high ?? 0) * 100)}% more sessions can be bought in a city. Change them and the ranges move in proportion.`);
  L.push("- The list a platform actually builds is smaller than a GA4 count (consent, cookie loss, sign-in match) and each platform has a minimum list size.");
  for (const note of a.notes ?? []) L.push(`- ${note}`);
  L.push("", "While the campaign is running this analysis repeats every hour and the dashboard refreshes every two hours.");
  return L.filter((x, i, arr) => !(x === "" && arr[i - 1] === "")).join("\n");
}

/** Structured output: the contract keys first, then everything the view needs (heavy series trimmed). */
export function toOutput(a: Analysis, nar: Narrative): Record<string, unknown> {
  return {
    has_data: a.has_data, as_of: a.as_of,
    funnel: a.funnel, buckets: a.buckets, activation: a.activation, insights: a.insights,
    reason: a.reason ?? null, window: a.window ?? null, sources: a.sources ?? null, data_to: a.data_to ?? null, rates: a.rates ?? null, leak: a.leak ?? null,
    kpis: a.kpis ?? [], breakdowns: a.breakdowns ?? null, landing_pages: a.landing_pages ?? null, trend: a.trend ?? null,
    heatmap: a.heatmap ? { ...a.heatmap, cells: a.heatmap.cells.map((c) => ({ dow: c.dow, hour: c.hour, sessions: c.sessions, leads: c.leads, avg_sessions: c.avg_sessions, avg_leads: c.avg_leads, lead_rate: c.lead_rate, small_sample: c.small_sample })) } : null,
    search: a.search ? { ...a.search, series: (a.search.series ?? []).slice(-60) } : null,
    fill: a.fill ? { cumulative: a.fill.cumulative.slice(-62), today: a.fill.today, today_date: a.fill.today_date, bucket_trend: [] } : null,
    rate_drops: a.rate_drops ?? null, assumptions: a.assumptions ?? null, bucket_note: a.bucket_note ?? null, notes: a.notes ?? [], narrative: nar, currency: a.currency ?? null,
  };
}

export async function run(ctx: AgentCtx): Promise<AgentResult> {
  const c = ctx.campaign;
  if (c.is_demo) {
    const have = await tx([ctx.tenantId], (q) => q.one<{ n: number }>(`select count(*)::int n from ga4_rows where tenant_id = $1 and source = 'demo'`, [ctx.tenantId]));
    if (!have?.n) {
      ctx.log("Demo brand: no synthetic GA4 / Search Console rows yet — generating the bundled demo data set (clearly marked source = demo).");
      const { seedDemoRows } = await import("../../firstparty/demo");
      const r = await seedDemoRows(ctx.tenantId, c.id);
      ctx.log(`Demo data written: ${n(r.ga4)} GA4 rows, ${n(r.gsc)} Search Console rows.`);
    } else ctx.log("Demo brand: analysing the synthetic first-party rows (source = demo). All computation runs for real.");
  }
  ctx.log("Reading stored GA4 and Search Console rows and running the pandas funnel analysis…");
  const a = await analyse(ctx.tenantId, c, ctx.log);
  const rules = rulesNarrative(a);
  if (!a.has_data) {
    ctx.log("No first-party rows stored for this brand — the document says so; nothing is estimated.");
    return { output: toOutput(a, rules), markdown: document(a, rules, c.brand), mode: "rules" };
  }
  ctx.log(`Funnel computed to ${a.data_to}: ${a.funnel.map((s) => `${s.stage} ${n(s.value)}`).join(" → ")}`);
  ctx.log(`${a.buckets.length} audience buckets, ${a.activation.length} activation routes, ${a.insights.length} insights.`);
  const meta = { brand: c.brand, category: c.category, geography: c.geography, objective: c.objective, period: c.start_date && c.end_date ? `${c.start_date} to ${c.end_date}` : undefined };
  const { system, prompt } = narrativePrompt(a, meta, true);
  const r = await ctx.llm({ system, prompt, json: true });
  let nar: Narrative = rules;
  if (r) {
    nar = groundNarrative(r.json, factSheet(a, meta), rules, r.model);
    if (nar.mode === "rules") ctx.log("The model's text cited figures that are not in the computed sheet — discarded; the document is written from the computed numbers.");
    else if (nar.dropped) ctx.log(`${nar.dropped} model paragraph(s) cited a figure not in the computed sheet and were dropped.`);
  }
  nar.at = new Date().toISOString();
  return { output: toOutput(a, nar), markdown: document(a, nar, c.brand), mode: nar.mode };
}
