import "server-only";
import { displayOf } from "@/server/cells";
import { STAGES, type Basis, type CouncilFinding, type Fact, type FactPack } from "@/lib/measure";
import { dayLabel, platformLabel, type PerfSummary, type Significance } from "@/components/measure/perf/shared";
import type { Scope } from "../period";
import { cached } from "../cache";
import { lensRows } from "./lens";
import { lensSignificance } from "./stats";
import { perfSummary } from "./summary";

/** Conversions a campaign needs before its cost per conversion is ranked against the others. */
export const MIN_CONV_RANK = 30;
type Finding = Omit<CouncilFinding, "agree" | "of">;
type Unit = "currency" | "pct" | "count" | "index" | "x";

/** The facts the insight council may cite about campaigns and spend, and what the numbers alone say. */
export async function perfFacts(s: Scope): Promise<FactPack> {
  const sum: PerfSummary = await cached(s, "perf.summary", s.compareMode, () => perfSummary(s));
  const cur = sum.currency;
  const facts: Fact[] = [];
  const gaps = [...sum.gaps];
  const shown = (v: number, unit: Unit) => displayOf({ value: unit === "pct" ? v * 100 : v, unit }, cur);
  const signed = (v: number) => `${v > 0 ? "+" : ""}${displayOf({ value: v * 100, unit: "pct" }, cur)}`;
  /** Register a fact (only when it was measured) and return its display, or "" when it was not. */
  const F = (id: string, label: string, value: number | null | undefined, unit: Unit | "signed", group: string, extra: Partial<Fact> = {}): string => {
    if (value == null || !isFinite(value)) return "";
    const display = unit === "signed" ? signed(value) : shown(value, unit);
    if (!facts.some((f) => f.id === id)) facts.push({ id, label, display, value, unit: unit === "signed" ? "pct" : unit, basis: "observed", source: "fact_daily", group, ...extra });
    return display;
  };
  const has = sum.coverage.days_with_data > 0;
  if (!has) return { facts: [], rules: { headline: "No paid delivery is stored for this period, so there is nothing to read yet.", findings: [] }, allow: [], gaps };

  // ── totals, the comparison period and the change ──
  const K = sum.kpis;
  const TOT: [keyof typeof K, string, Unit, boolean][] = [
    ["spend", "Spend", "currency", true], ["impressions", "Impressions", "count", true], ["clicks", "Clicks", "count", true], ["ctr", "CTR", "pct", true],
    ["conversions", "Conversions", "count", true], ["cpa", "Cost per conversion", "currency", true], ["sessions", "GA4 sessions from matched campaigns", "count", true],
    ["cpm", "CPM", "currency", false], ["cpc", "CPC", "currency", false], ["engaged_rate", "GA4 engaged-session rate of matched campaigns", "pct", false],
    ["revenue", "Platform-reported revenue", "currency", true], ["roas", "ROAS", "x", true],
  ];
  const T: Record<string, { now: string; prev: string; change: string }> = {};
  for (const [k, label, unit, both] of TOT) {
    const src = k === "sessions" || k === "engaged_rate" ? "fact_ga4_daily" : "fact_daily";
    T[k] = {
      now: F(`perf.${k}`, `${label}, this period`, K[k].now, unit, "Totals", { source: src }),
      prev: both ? F(`perf.${k}.prev`, `${label}, comparison period`, K[k].before, unit, "Totals", { source: src }) : "",
      change: both ? F(`perf.${k}.change`, `${label}, change against the comparison period`, K[k].change, "signed", "Totals", { source: src }) : "",
    };
  }
  const reach = F("perf.reach", K.reach.basis === "estimated" ? "Reach, this period (a floor: the largest single reported period)" : "Reach, this period", K.reach.now, "count", "Totals", { basis: (K.reach.basis ?? "observed") as Basis, source: "ad_reach" });

  // ── platforms ──
  for (const p of sum.platforms) {
    const name = platformLabel(p.key), g = "Platforms";
    F(`perf.spend.${p.key}`, `Spend on ${name}, this period`, p.spend, "currency", g);
    F(`perf.share.${p.key}`, `Share of spend on ${name}`, p.spend_share, "pct", g);
    F(`perf.ctr.${p.key}`, `CTR on ${name}`, p.ctr, "pct", g);
    F(`perf.cpa.${p.key}`, `Cost per conversion on ${name}`, p.cpa, "currency", g);
    F(`perf.conversions.${p.key}`, `Conversions on ${name}`, p.conversions, "count", g);
    F(`perf.roas.${p.key}`, `ROAS on ${name}`, p.roas, "x", g);
    F(`perf.spend.${p.key}.change`, `Spend on ${name}, change against the comparison period`, p.d.spend.change, "signed", g);
    F(`perf.cpa.${p.key}.change`, `Cost per conversion on ${name}, change against the comparison period`, p.d.cpa.change, "signed", g);
  }

  // ── funnel stages ──
  const stage = await lensRows(s, { lens: "funnel_stage" });
  const stageName = (k: string) => STAGES.find((x) => x.key === k)?.label ?? (k || "Not classified");
  for (const r of stage.rows)
    F(`perf.stage_share.${r.key || "none"}`, `Share of spend on ${stageName(r.key).toLowerCase()} campaigns`, r.spend_share, "pct", "Funnel stages");

  // ── campaigns ──
  const C = sum.campaigns_run;
  F("perf.campaigns.count", "Campaigns with delivery in the period", C.count, "count", "Campaigns");
  F("perf.campaigns.started", "Campaigns that started in the period", C.started_in_period, "count", "Campaigns");
  F("perf.campaigns.ended", "Campaigns that ended in the period", C.ended_in_period, "count", "Campaigns");
  sum.campaigns.slice(0, 5).forEach((c, i) => F(`perf.camp.spend.${i + 1}`, `Spend on ${c.campaign} (${platformLabel(c.platform)})`, c.spend, "currency", "Campaigns"));
  const ranked = sum.campaigns.filter((c) => c.cpa != null && c.conversions >= MIN_CONV_RANK).sort((a, b) => a.cpa! - b.cpa!);
  const best = ranked.slice(0, Math.min(3, Math.floor(ranked.length / 2))), worst = ranked.slice(-Math.min(3, Math.floor(ranked.length / 2))).reverse();
  best.forEach((c, i) => F(`perf.camp.cpa.best.${i + 1}`, `Cost per conversion of ${c.campaign} (${platformLabel(c.platform)}) — among the lowest`, c.cpa, "currency", "Campaigns"));
  worst.forEach((c, i) => F(`perf.camp.cpa.worst.${i + 1}`, `Cost per conversion of ${c.campaign} (${platformLabel(c.platform)}) — among the highest`, c.cpa, "currency", "Campaigns"));
  const minConv = F("perf.min_conversions", "Conversions a campaign needs before its cost per conversion is ranked", MIN_CONV_RANK, "count", "Campaigns", { basis: "assumed", source: "method" });

  // ── pacing ──
  const P = sum.pacing;
  const planned = F("perf.budget.planned", "Planned budget for the measurement window", P.planned, "currency", "Budget", { source: "brief" });
  const spentW = planned ? F("perf.budget.spent", "Spend in the measurement window to date", P.spent, "currency", "Budget") : "";
  const paced = planned ? F("perf.budget.pct", "Share of the planned budget spent", P.pct, "pct", "Budget") : "";
  const elapsed = planned ? F("perf.budget.expected_pct", "Share of the measurement window elapsed", P.expected_pct, "pct", "Budget", { source: "brief" }) : "";

  // ── concentration, trend, unusual days ──
  const CN = sum.concentration;
  const top3 = F("perf.conc.top3_share", "Share of spend in the three largest campaigns", CN && CN.n >= 3 ? CN.top3_share : null, "pct", "Concentration");
  F("perf.conc.top1_share", "Share of spend in the largest campaign", CN?.top1_share, "pct", "Concentration");
  const effN = F("perf.conc.effective_n", "Effective number of campaigns (1 ÷ HHI of spend shares)", CN?.effective_n, "index", "Concentration");
  const tr = Object.fromEntries((sum.trend?.metrics ?? []).map((m) => [m.metric, m]));
  for (const m of sum.trend?.metrics ?? [])
    if (m.direction === "up" || m.direction === "down") F(`perf.trend.${m.metric}`, `${m.label}: change across the period along its trend line`, m.change, "signed", "Trend");
  const anomalies = (sum.trend?.metrics ?? []).filter((m) => m.metric === "spend" || m.metric === "conversions").flatMap((m) => m.anomalies.map((a) => ({ ...a, metric: m.metric, label: m.label })))
    .sort((a, b) => Math.abs(b.z) - Math.abs(a.z)).slice(0, 3);
  const anomalyText = anomalies.map((a, i) => {
    const unit: Unit = a.metric === "spend" ? "currency" : "count";
    const v = F(`perf.anomaly.${i + 1}.value`, `${a.label} on ${dayLabel(a.date)}`, a.value, unit, "Unusual days");
    const e = F(`perf.anomaly.${i + 1}.expected`, `${a.label} expected on ${dayLabel(a.date)} from the trend and the weekday pattern`, a.expected, unit, "Unusual days", { basis: "estimated" });
    return { ...a, v, e, ids: [`perf.anomaly.${i + 1}.value`, `perf.anomaly.${i + 1}.expected`] };
  });

  // ── is one platform really dearer? (Python: each platform against the rest, interval over days) ──
  let sig: Significance | null = null;
  if (sum.platforms.length >= 2) {
    try { sig = await lensSignificance(s, { lens: "platform", metric: "cpa" }); }
    catch (e) { gaps.push(`The platform comparison could not be tested (${(e instanceof Error ? e.message : String(e)).slice(0, 140)}).`); }
  }
  for (const r of sig?.rows ?? []) {
    if (r.verdict === "thin") continue;
    F(`perf.sig.cpa.${r.key}`, `Cost per conversion on ${platformLabel(r.key)} against all other platforms (${r.verdict === "same" ? "not significant" : "significant"}, 95% interval over days)`, r.rel_diff, "signed", "Platforms", { basis: "estimated" });
    F(`perf.sig.cpa.${r.key}.rest`, `Cost per conversion on all platforms other than ${platformLabel(r.key)}`, r.rest_value, "currency", "Platforms");
  }

  // ───────────── what the numbers alone say ─────────────
  const findings: Finding[] = [];
  const id = (...ids: string[]) => ids.filter((x) => facts.some((f) => f.id === x));
  const spendCh = K.spend.change, cpaCh = K.cpa.change;
  const dir = (c: number | null, up: string, down: string, flat: string) => (c == null ? flat : c > 0.03 ? up : c < -0.03 ? down : flat);

  if (T.spend.now) {
    const cmp = !!T.spend.prev;
    const title = cmp ? `Spend ${dir(spendCh, "rose", "fell", "held steady")}${T.cpa.prev ? ` and each conversion ${dir(cpaCh, "cost more", "cost less", "cost about the same")}` : ""}` : "What was spent and what it bought";
    const body = [
      cmp ? `Spend was ${T.spend.now} against ${T.spend.prev} in the comparison period${T.spend.change ? ` (${T.spend.change})` : ""}.` : `Spend was ${T.spend.now} in the period.`,
      T.cpa.now && T.cpa.prev ? `Cost per conversion moved from ${T.cpa.prev} to ${T.cpa.now}${T.cpa.change ? ` (${T.cpa.change})` : ""} on ${T.conversions.now} conversions.`
        : T.cpa.now ? `It bought ${T.conversions.now} conversions at ${T.cpa.now} each.` : T.clicks.now ? `It bought ${T.clicks.now} clicks${T.ctr.now ? ` at a CTR of ${T.ctr.now}` : ""}; no conversions were recorded.` : "",
    ].filter(Boolean).join(" ");
    findings.push({
      title, body, evidence: id("perf.spend", "perf.spend.prev", "perf.spend.change", "perf.cpa", "perf.cpa.prev", "perf.cpa.change", "perf.conversions", "perf.clicks", "perf.ctr"),
      kind: cpaCh != null && cpaCh < -0.03 ? "win" : cpaCh != null && cpaCh > 0.1 ? "risk" : "learning", confidence: "high",
      action: cpaCh != null && cpaCh > 0.1 ? "Find which campaigns raised the cost per conversion before adding budget." : cpaCh != null && cpaCh < -0.03 ? "Keep the mix that lowered the cost per conversion and test adding budget to it." : "Hold the current mix and watch the cost per conversion.",
      horizon: cpaCh != null && cpaCh > 0.1 ? "now" : "next",
    });
  }

  const sigWorse = (sig?.rows ?? []).filter((r) => r.verdict === "worse").sort((a, b) => (b.rel_diff ?? 0) - (a.rel_diff ?? 0))[0];
  const sigTested = (sig?.rows ?? []).filter((r) => r.verdict !== "thin");
  if (sigWorse) {
    const n = platformLabel(sigWorse.key), own = facts.find((f) => f.id === `perf.cpa.${sigWorse.key}`)?.display, rest = facts.find((f) => f.id === `perf.sig.cpa.${sigWorse.key}.rest`)?.display, rel = facts.find((f) => f.id === `perf.sig.cpa.${sigWorse.key}`)?.display;
    if (own && rest && rel) findings.push({
      title: `${n} costs significantly more per conversion`, body: `A conversion on ${n} costs ${own} against ${rest} on the other platforms (${rel}). The gap is larger than day-to-day variation explains.`,
      evidence: id(`perf.cpa.${sigWorse.key}`, `perf.sig.cpa.${sigWorse.key}.rest`, `perf.sig.cpa.${sigWorse.key}`, `perf.conversions.${sigWorse.key}`), kind: "risk", confidence: "high",
      action: `Check whether ${n} campaigns do a different job in the funnel before moving budget; if they chase the same conversions, shift budget to the cheaper platform.`, horizon: "now",
    });
  } else if (sigTested.length >= 2) {
    findings.push({
      title: "No real difference in cost per conversion between platforms", body: "The platforms' costs per conversion differ by less than their day-to-day variation, so the gap is not significant.",
      evidence: id(...sigTested.flatMap((r) => [`perf.cpa.${r.key}`, `perf.sig.cpa.${r.key}`])), kind: "learning", confidence: "medium", action: "Do not move budget between platforms on cost per conversion alone.", horizon: "later",
    });
  }

  if (planned && paced && elapsed && P.pct != null && P.expected_pct != null) {
    const gap = P.pct - P.expected_pct;
    findings.push({
      title: gap > 0.1 ? "Spend is ahead of the plan" : gap < -0.1 ? "Spend is behind the plan" : "Spend is on plan",
      body: `${spentW} of the planned ${planned} is spent (${paced}) with ${elapsed} of the measurement window elapsed.`,
      evidence: id("perf.budget.spent", "perf.budget.planned", "perf.budget.pct", "perf.budget.expected_pct"), kind: gap > 0.1 ? "risk" : gap < -0.1 ? "opportunity" : "win", confidence: "high",
      action: gap > 0.1 ? "Agree whether the plan grows or daily budgets come down." : gap < -0.1 ? "Decide where the unspent budget would work hardest, or confirm the saving." : "No change needed on pacing.", horizon: Math.abs(gap) > 0.1 ? "now" : "later",
    });
  }

  if (top3 && effN && CN && CN.n >= 4) {
    findings.push({
      title: CN.level === "concentrated" ? "Spend is concentrated in a few campaigns" : "Spend is spread across campaigns",
      body: `The three largest campaigns take ${top3} of spend. Spend behaves as if it were split evenly across ${effN} campaigns.`,
      evidence: id("perf.conc.top3_share", "perf.conc.effective_n", "perf.campaigns.count"), kind: CN.level === "concentrated" ? "risk" : "learning", confidence: "high",
      action: CN.level === "concentrated" ? "Check the largest campaigns first: a small change there moves the whole account." : "Review whether the smallest campaigns have enough budget to learn.", horizon: "next",
    });
  }

  if (best.length && worst.length && minConv) {
    const b = best[0], w = worst[0];
    findings.push({
      title: "The widest gap in cost per conversion between campaigns",
      body: `${b.campaign} converts at ${shown(b.cpa!, "currency")} each and ${w.campaign} at ${shown(w.cpa!, "currency")}. Both have at least ${minConv} conversions in the period.`,
      evidence: id("perf.camp.cpa.best.1", "perf.camp.cpa.worst.1", "perf.min_conversions"), kind: "opportunity", confidence: "medium",
      action: `Compare the audience and message of ${w.campaign} with ${b.campaign} — if they chase the same people, move budget to the cheaper one.`, horizon: "next",
    });
  }

  const stageTop = [...stage.rows].filter((r) => r.spend_share != null).sort((a, b) => b.spend - a.spend);
  if (stageTop.length >= 2) {
    const [a, b] = stageTop;
    findings.push({
      title: `Most of the money goes to ${stageName(a.key).toLowerCase()} campaigns`,
      body: `${stageName(a.key)} campaigns take ${shown(a.spend_share!, "pct")} of spend and ${stageName(b.key).toLowerCase()} campaigns ${shown(b.spend_share!, "pct")}.`,
      evidence: id(`perf.stage_share.${a.key || "none"}`, `perf.stage_share.${b.key || "none"}`), kind: "learning", confidence: "high",
      action: "Check this split against the job the brief set: a brand that needs new buyers should not starve the top of the funnel.", horizon: "later",
    });
  }

  const started = sum.campaigns.filter((c) => c.started), ended = sum.campaigns.filter((c) => c.ended);
  if (started.length || ended.length) {
    const names = (l: typeof started) => l.slice(0, 3).map((c) => c.campaign).join(", ") + (l.length > 3 ? " and others" : "");
    findings.push({
      title: "Campaigns started or stopped in the period",
      body: [started.length ? `Started: ${names(started)}.` : "", ended.length ? `Stopped before the end of the period: ${names(ended)}.` : ""].filter(Boolean).join(" ") + " Changes against the comparison period partly reflect this.",
      evidence: id("perf.campaigns.started", "perf.campaigns.ended", "perf.campaigns.count"), kind: "learning", confidence: "high", action: "Read the period-on-period changes with these starts and stops in mind.", horizon: "later",
    });
  }

  const moving = ["spend", "cpa"].map((m) => tr[m]).filter((m) => m && (m.direction === "up" || m.direction === "down") && facts.some((f) => f.id === `perf.trend.${m.metric}`));
  if (anomalyText.length || moving.length) {
    const a = anomalyText[0];
    findings.push({
      title: a ? `An unusual day: ${dayLabel(a.date)}` : "A steady drift inside the period",
      body: [
        ...moving.map((m) => `${m.label} drifted ${m.direction} across the period (${facts.find((f) => f.id === `perf.trend.${m.metric}`)!.display} along its trend line).`),
        a ? `${a.label} on ${dayLabel(a.date)} was ${a.v} against an expected ${a.e}.` : "",
      ].filter(Boolean).join(" "),
      evidence: id(...moving.map((m) => `perf.trend.${m.metric}`), ...(a?.ids ?? [])), kind: a ? "learning" : tr.cpa?.direction === "up" ? "risk" : "learning", confidence: "medium",
      action: a ? "Find out what happened that day — a budget change, a tracking break or an outside event — before reading the averages." : "Check whether the drift is planned.", horizon: "next",
    });
  }

  const headline = !T.spend.prev ? "This is what the paid campaigns spent and delivered in the period."
    : `Spend ${dir(spendCh, "rose", "fell", "held steady")} against the comparison period${T.cpa.prev ? ` and each conversion ${dir(cpaCh, "cost more", "cost less", "cost about the same")}` : ""}${sigWorse ? `; ${platformLabel(sigWorse.key)} is the dearer platform` : ""}.`;
  void reach;
  const allow = [...new Set(sum.campaigns.map((c) => c.campaign).filter((n) => /\d/.test(n)))];
  return { facts, rules: { headline, findings: findings.slice(0, 8) }, allow, gaps: [...new Set(gaps)] };
}
