import type { Analysis, Narrative, SegRow } from "./types";

/**
 * The analyst narrative. Two writers, one set of facts:
 *   rules — sentences assembled in code from the computed analysis (always available);
 *   llm   — the cheap OpenRouter `firstparty` task, given ONLY the fact sheet below.
 * Every figure the model writes is checked against the fact sheet (groundNarrative): a paragraph that
 * contains a number the sheet does not hold is dropped and the rules sentence stands in. A model never
 * gets to put an unmeasured number in front of the user.
 */

const n = (v: number | null | undefined) => (v == null || !isFinite(v) ? "not available" : new Intl.NumberFormat("en-IN", { maximumFractionDigits: 0 }).format(Math.round(v)));
const p = (v: number | null | undefined, d = 2) => (v == null || !isFinite(v) ? "not available" : `${(v * 100).toFixed(d)}%`);
const sp = (v: number | null | undefined) => (v == null || !isFinite(v) ? "not available" : `${v > 0 ? "+" : ""}${(v * 100).toFixed(1)}%`);

export function factSheet(a: Analysis, ctx: { brand: string; category?: string; geography?: string; objective?: string; period?: string }): string {
  const L: string[] = [];
  L.push(`Brand: ${ctx.brand}. Category: ${ctx.category || "not available"}. Geography: ${ctx.geography || "not available"}. Campaign period: ${ctx.period || "not available"}.`);
  if (ctx.objective) L.push(`Objective: ${ctx.objective.slice(0, 400)}`);
  if (!a.has_data) return L.concat(`No first-party data: ${a.reason ?? "nothing stored"}`).join("\n");
  L.push(`Funnel window: ${a.window?.label} — ${a.window?.from} to ${a.window?.to} (${a.window?.days} days). Data up to ${a.data_to}.`);
  L.push("FUNNEL (stage | value | rate from previous stage)");
  for (const s of a.funnel) L.push(`- ${s.stage} | ${n(s.value)} | ${s.rate == null ? (s.comparable ? "not available" : "not comparable (different source)") : `${p(s.rate)} ${s.rate_label ?? ""}`}`);
  const r = a.rates ?? {};
  L.push(`Lead rate (leads ÷ sessions): ${p(r.lead_rate as number | null)}. Engagement rate: ${p(r.engagement_rate as number | null)}.`);
  if (a.leak) {
    L.push(`BIGGEST LEAK: ${a.leak.text}`);
    for (const w of a.leak.worst_segments ?? []) L.push(`- below average: ${w.dim} "${w.segment}": ${w.arithmetic}`);
  }
  const seg = (title: string, rows: SegRow[]) => {
    if (!rows?.length) return;
    L.push(`${title} (last 30 days: segment | sessions | engagement rate | leads | lead rate | flag)`);
    for (const x of rows.slice(0, 8)) L.push(`- ${x.label} | ${n(x.sessions)} | ${p(x.engagement_rate, 1)} | ${n(x.leads)} | ${p(x.lead_rate)} | ${x.small_sample ? "small sample" : x.significant ? "differs from rest (significant)" : "not significantly different"}`);
  };
  seg("BY CHANNEL", a.breakdowns?.channel ?? []);
  seg("BY DEVICE", a.breakdowns?.device ?? []);
  seg("BY CITY", a.breakdowns?.city ?? []);
  if (a.landing_pages?.laggards?.length) {
    L.push("LANDING PAGES BELOW THE SITE AVERAGE");
    for (const g of a.landing_pages.laggards.slice(0, 4)) L.push(`- ${g.page}: ${g.arithmetic}`);
  }
  if (a.landing_pages?.leaders?.length) L.push(`Best landing pages (volume-weighted): ${a.landing_pages.leaders.slice(0, 3).map((g) => `${g.page} ${p(g.lead_rate)} on ${n(g.sessions)} sessions`).join("; ")}.`);
  if (a.heatmap?.available && a.heatmap.dayparts) {
    L.push("DAYPARTS (share of sessions | lead rate)");
    for (const d of a.heatmap.dayparts) L.push(`- ${d.daypart} | ${p(d.share, 0)} | ${p(d.lead_rate)}${d.small_sample ? " (small sample)" : ""}`);
  } else if (a.heatmap) L.push(`Hour-of-day: not available (${a.heatmap.reason ?? "daily rows only"}).`);
  if (a.search?.available && a.search.current) {
    const c = a.search.current;
    L.push(`SEARCH (last 30 days of Search Console): brand ${n(c.brand.clicks)} clicks on ${n(c.brand.impressions)} impressions (CTR ${p(c.brand.ctr, 1)}); non-brand ${n(c.non_brand.clicks)} clicks on ${n(c.non_brand.impressions)} impressions (CTR ${p(c.non_brand.ctr, 1)}). Brand share of clicks ${p(c.brand_click_share, 0)}.`);
    if (a.search.change) L.push(`Search vs previous 30 days: brand clicks ${sp(a.search.change.brand_clicks)}, non-brand clicks ${sp(a.search.change.non_brand_clicks)}.`);
    for (const q of (a.search.striking_distance ?? []).slice(0, 5)) L.push(`- striking distance: "${q.query}" position ${q.position?.toFixed(1)} on ${n(q.impressions)} impressions`);
  } else L.push(`Search Console: not available (${a.search?.reason ?? "not connected"}).`);
  if (a.trend) {
    L.push(`TREND (last ${a.trend.days} complete days vs the ${a.trend.days} before)`);
    for (const t of [...a.trend.metrics, ...a.trend.rates]) {
      const rateLike = "diff_pp" in t;
      L.push(`- ${t.label}: ${rateLike ? p(t.current) : n(t.current)} vs ${t.previous == null ? "not available" : rateLike ? p(t.previous) : n(t.previous)} (${sp(t.change)}; ${t.small_sample ? "small sample" : t.significant ? "significant" : "not significant"})`);
    }
  }
  for (const d of a.rate_drops?.drops ?? []) L.push(`SHARP DROP: ${d.text}`);
  L.push("AUDIENCE BUCKETS (name | size | unit | basis | stage)");
  for (const b of a.buckets.slice(0, 12)) L.push(`- ${b.name} | ${n(b.size)} | ${b.unit} | ${b.basis} | ${b.stage}`);
  L.push("ACTIVATION PLAN (projections, ordered by expected leads)");
  for (const x of a.activation.slice(0, 7)) L.push(`- ${x.priority}. ${x.bucket} → ${x.platform}: ${x.tactic}. ${x.expected_text}.${x.arithmetic ? ` Arithmetic: ${x.arithmetic}.` : ""}${x.ready === false ? ` Blocked: ${x.ready_note}` : ""}`);
  for (const note of a.notes ?? []) L.push(`NOTE: ${note}`);
  return L.join("\n");
}

export function rulesNarrative(a: Analysis): Narrative {
  if (!a.has_data) return { mode: "rules", headline: "No first-party data yet", paragraphs: [a.reason ?? "No GA4 or Search Console rows are stored for this brand."], actions: ["Connect GA4 and Search Console."] };
  const by = Object.fromEntries(a.funnel.map((s) => [s.key, s]));
  const r = a.rates ?? {};
  const paras: string[] = [];
  const parts: string[] = [];
  if (by.search_impressions) parts.push(`Search Console recorded ${n(by.search_impressions.value)} impressions and ${n(by.search_clicks?.value)} clicks (${p(by.search_clicks?.rate)} click-through)`);
  if (by.sessions) parts.push(`GA4 recorded ${n(by.sessions.value)} sessions, of which ${n(by.engaged_sessions?.value)} were engaged (${p(by.engaged_sessions?.rate, 1)})${by.key_events ? `, ${n(by.key_events.value)} key events` : ""} and ${n(by.leads?.value)} leads — ${p(r.lead_rate as number | null)} of sessions`);
  if (by.purchases) parts.push(`${n(by.purchases.value)} purchases were recorded in GA4`);
  paras.push(`${a.window?.label ?? "Window"} (${a.window?.from} to ${a.window?.to}): ${parts.join(". ")}.${a.window?.includes_partial_day ? " The latest day is still filling." : ""}`);
  const drops = a.rate_drops?.drops ?? [];
  // Slots are positional (funnel, leak, change, search, audiences) — the agent document places them under its headings.
  paras.push(
    (a.leak ? `${a.leak.text}${a.leak.worst_segments?.[0] ? ` The segment furthest below the site average is ${a.leak.worst_segments[0].dim.replace("_", " ")} "${a.leak.worst_segments[0].segment}": ${a.leak.worst_segments[0].arithmetic}.` : ""}` : "No on-site step could be measured in this window.") +
      (drops.length ? ` Sharp drop detected (${a.rate_drops?.basis}): ${drops.slice(0, 2).map((d) => d.text).join(" ")}` : ""));
  const sig = [...(a.trend?.rates ?? []), ...(a.trend?.metrics ?? [])].filter((t) => t.significant && t.change != null);
  if (!a.trend || a.trend.previous_available === false) paras.push("There is not enough stored history for a like-for-like comparison with the previous period yet.");
  else if (sig.length) paras.push(`Against the previous ${a.trend.days} days: ${sig.slice(0, 4).map((t) => `${t.label.toLowerCase()} ${sp(t.change)}`).join(", ")} — statistically clear changes. Everything else moved within normal variation.`);
  else paras.push(`Against the previous ${a.trend.days} days nothing moved by a statistically clear amount.`);
  const s = a.insights.find((i) => i.key === "search");
  paras.push(s ? s.detail : "Search Console is not connected, so brand and non-brand search demand cannot be read.");
  const top = a.activation.filter((x) => x.expected);
  paras.push(a.buckets.length
    ? `${a.buckets.length} audience buckets are sized from the stored rows; the largest is "${a.buckets[0].name}" at ${n(a.buckets[0].size)} ${a.buckets[0].unit}. Buckets overlap, so they do not add up.${top[0] ? ` The strongest route is ${top[0].bucket} on ${top[0].platform}: ${top[0].expected_text}.` : ""}`
    : "No audience buckets can be sized without GA4 rows.");
  const actions = top.slice(0, 4).map((x) => `${x.tactic} — ${x.bucket} on ${x.platform}: ${x.expected_text}.${x.ready === false ? ` Blocked until fixed: ${x.ready_note}` : ""}`);
  const lag = a.landing_pages?.laggards?.[0];
  if (lag?.arithmetic) actions.push(`Fix the landing page ${lag.page}: ${lag.arithmetic}.`);
  const headline = by.sessions
    ? `${n(by.sessions.value)} sessions → ${n(by.leads?.value)} leads (${p(r.lead_rate as number | null)})${a.leak ? `; biggest leak ${a.leak.from.replace("_", " ")} → ${a.leak.to_label.toLowerCase()}` : ""}`
    : `${n(by.search_impressions?.value)} search impressions → ${n(by.search_clicks?.value)} clicks; GA4 not connected`;
  return { mode: "rules", headline, paragraphs: paras, actions };
}

export function narrativePrompt(a: Analysis, ctx: Parameters<typeof factSheet>[1], long = false) {
  const system = [
    "You are a first-party data analyst for a performance-marketing team. You are given a fact sheet computed in code from GA4 and Search Console rows.",
    "Rules: use ONLY figures that appear in the fact sheet and copy them exactly as written (same digits, same decimals) — never round, combine or derive new numbers.",
    "If something is not in the sheet, write 'not available'. Projections are projections: say so. Flag small samples and non-significant differences as such.",
    "British/Indian English, plain sentences, no filler, no headings, no markdown tables. Each paragraph under 70 words.",
    `Return JSON: {"headline": string (max 18 words), "paragraphs": string[] (${long ? "5 to 7" : "3 to 4"} paragraphs: what the funnel shows; where it leaks and for whom; what changed; search demand; which audiences to activate now and what to expect), "actions": string[] (3 to 5 specific next steps, each naming the audience, the platform and the expected result from the sheet)}.`,
  ].join("\n");
  return { system, prompt: `FACT SHEET\n${factSheet(a, ctx)}` };
}

const SAFE = new Set(["1", "2", "3", "4", "5", "6", "7", "10", "14", "24", "28", "30", "60", "90", "95", "100"]);
const norm = (s: string) => {
  let t = s.replace(/,/g, "").replace(/%$/, "");
  if (t.includes(".")) t = t.replace(/0+$/, "").replace(/\.$/, "");
  return t;
};
const numbers = (s: string) => (s.match(/\d[\d,]*(?:\.\d+)?%?/g) ?? []).map(norm);

/** True when every number in `text` appears in the fact sheet (or is a harmless small constant like "30 days"). */
export function grounded(text: string, sheet: Set<string>) {
  return numbers(text).every((x) => SAFE.has(x) || sheet.has(x));
}

/** Validate the model's JSON field by field; ungrounded paragraphs/actions fall back to the rules text. */
export function groundNarrative(json: unknown, sheetText: string, fallback: Narrative, model?: string | null): Narrative {
  const j = (json && typeof json === "object" ? json : {}) as Record<string, unknown>;
  const sheet = new Set(numbers(sheetText));
  const strs = (v: unknown, max: number) => (Array.isArray(v) ? v.filter((x): x is string => typeof x === "string" && x.trim().length > 20).map((x) => x.trim().slice(0, 1200)).slice(0, max) : []);
  const paras = strs(j.paragraphs, 8);
  const acts = strs(j.actions, 6);
  const okP = paras.filter((x) => grounded(x, sheet));
  const okA = acts.filter((x) => grounded(x, sheet));
  const head = typeof j.headline === "string" && j.headline.trim().length > 8 && grounded(j.headline, sheet) ? j.headline.trim().slice(0, 220) : fallback.headline;
  const dropped = paras.length - okP.length + (acts.length - okA.length);
  if (okP.length < 2) return { ...fallback, dropped: dropped || undefined };
  return { mode: "llm", headline: head, paragraphs: okP, actions: okA.length >= 2 ? okA : fallback.actions, model: model ?? null, dropped };
}
