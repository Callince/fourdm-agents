import type { Assessment, Confidence } from "../types";
import { Builder } from "../helpers";
import { getAnalysisQ, METHOD_CONSTANTS } from "@/server/calendar/engine";
import { buildPlaybook } from "@/server/calendar/playbook";
import { longDate, todayIST } from "@/server/calendar/dates";
import { DEFAULT_LEAD_DAYS, METRIC_META, type EventStudy } from "@/server/calendar/types";

/**
 * Festival Timing — regional festival / wedding-season patterns from the brand's own calendar
 * (Settings → Data inputs → Calendar) and first-party rollups. All numbers come from the calendar
 * engine (src/server/calendar/engine.ts); this file only picks what to report and cites it.
 * The whole available history is used (festivals recur yearly), not only the selected period.
 */

const MAX_UPCOMING_FOCUS = 5;
const MAX_UPCOMING_WIDE = 2;

export const festivalTiming: Assessment = {
  key: "festival_timing",
  name: "Festival & Season Timing",
  question: "When does demand start moving before each festival or wedding season in each region — and when should campaigns start?",
  category: "Seasonality",
  method:
    "Event study per festival × region on daily rollups (sessions, product research, high-intent actions, leads, won deals): window −42…+14 days around the event start vs a weekday-adjusted local baseline (clean days within ±8 weeks, other festivals' zones removed); regional festivals compared with non-celebrating regions (difference-in-differences) with bootstrap 95% CIs; same festival pooled across years; wedding seasons as season vs off-season rate ratios. Campaign start = event start − measured research lead time (category default when data is thin).",
  task: "stat_narration",
  keywords: ["festival", "diwali", "dussehra", "dasara", "onam", "pongal", "ugadi", "navratri", "ganesh", "dhanteras", "wedding", "season", "timing", "when to run", "when should", "calendar", "regional", "seasonal"],
  async compute(q, t, p) {
    const b = new Builder();
    const asOf = todayIST();
    const { analysis, events } = await getAnalysisQ(q, t, asOf);
    const pb = buildPlaybook(analysis, events, 120);
    const src = METRIC_META.research.source;

    let focus = p.focus?.region ?? null;
    if (!focus && p.focus?.city) {
      const r = await q.one<{ region: string }>(
        `select geo_region region from session_rollup where tenant_id = $1 and geo_city = $2 and geo_region is not null group by 1 order by count(*) desc limit 1`,
        [t, p.focus.city],
      );
      focus = r?.region ?? null;
    }
    const topRegions = analysis.regions.filter((r) => r.sessions >= METHOD_CONSTANTS.MIN_REGION_SESSIONS).map((r) => r.region);
    const regions = focus ? [focus] : topRegions.slice(0, 3);

    const fDays = b.f("Days of first-party history analysed", analysis.days, "days", "session_rollup");
    const fMeasured = b.f("Festival × region studies with enough data", analysis.counts.measured, undefined, "session_rollup");
    const fWithheld = b.f("Festival × region studies withheld (below the minimum-data rules)", analysis.counts.withheld, undefined, "session_rollup");
    b.kpi("History analysed", fDays);
    b.kpi("Studies measured", fMeasured);
    b.kpi("Studies withheld", fWithheld);

    if (!analysis.days) {
      b.say(`There is no first-party traffic to measure festival timing yet (${b.c(fDays)} of history).`);
      b.caveats.push("Festival timing needs at least one festival's −42…+14 day window of tracked traffic; recommendations fall back to category defaults until then.");
    } else {
      b.say(`Across ${b.c(fDays)} of history, ${b.c(fMeasured)} festival × region studies had enough data to measure and ${b.c(fWithheld)} were withheld${focus ? `; this read focuses on **${focus}**` : ""}.`);
    }

    // ── Forward-looking: upcoming purchase occasions ─────────────────────
    const tableRows: Record<string, unknown>[] = [];
    let measuredUpcoming = 0;
    for (const region of regions) {
      const rows = pb.rows.filter((r) => r.region === region && (r.purchase || r.kind === "wedding_season") && r.status !== "in_progress").slice(0, focus ? MAX_UPCOMING_FOCUS : MAX_UPCOMING_WIDE);
      for (const r of rows) {
        tableRows.push({ event: r.name, region, event_start: r.eventStart, campaign_start: r.recommendedStart, lead_days: r.leadDays, basis: r.basis === "measured" ? "measured" : r.basis === "measured_other_regions" ? "other regions" : "default", dates: r.verified ? "verified" : "verify" });
        const fEv = b.f(`${r.name} (${region}) — event starts${r.verified ? "" : " (reference date, unverified)"}`, longDate(r.eventStart), undefined, "calendar");
        const fSt = b.f(`${r.name} (${region}) — recommended campaign start`, longDate(r.recommendedStart), undefined, "calendar");
        const verify = r.verified ? "" : " (reference date — verify)";
        if (r.basis === "measured") {
          measuredUpcoming++;
          const fL = b.f(`${r.name} (${region}) — measured research lead time`, r.leadDays, "days", src);
          let lift = "";
          if (r.expectedLift) {
            const fx = b.f(`${r.name} (${region}) — ${METRIC_META[r.expectedLift.metric].short.toLowerCase()} lift in the 21 days before (past years)`, r.expectedLift.point, "%", METRIC_META[r.expectedLift.metric].source);
            const flo = b.f(`${r.name} (${region}) — that lift, 95% CI low`, r.expectedLift.lo, "%", METRIC_META[r.expectedLift.metric].source);
            const fhi = b.f(`${r.name} (${region}) — that lift, 95% CI high`, r.expectedLift.hi, "%", METRIC_META[r.expectedLift.metric].source);
            lift = ` In past years that metric was ${b.c(fx)} vs baseline in the three weeks before (95% CI ${b.c(flo)} to ${b.c(fhi)}).`;
          }
          b.say(`**${r.name} in ${region}** starts ${b.c(fEv)}${verify}; research there starts rising about ${b.c(fL)} before, so start campaigns by ${b.c(fSt)}.${lift}`);
        } else if (r.basis === "provisional") {
          const fL = b.f(`${r.name} (${region}) — provisional research lead time (one-sided baseline)`, r.leadDays, "days", src);
          let lift = "";
          if (r.expectedLift) {
            const fx = b.f(`${r.name} (${region}) — ${METRIC_META[r.expectedLift.metric].short.toLowerCase()} lift in the 21 days before (last year, vs own baseline)`, r.expectedLift.point, "%", METRIC_META[r.expectedLift.metric].source);
            const flo = b.f(`${r.name} (${region}) — that lift, 95% CI low`, r.expectedLift.lo, "%", METRIC_META[r.expectedLift.metric].source);
            const fhi = b.f(`${r.name} (${region}) — that lift, 95% CI high`, r.expectedLift.hi, "%", METRIC_META[r.expectedLift.metric].source);
            lift = ` Last year that metric was ${b.c(fx)} vs baseline in the three weeks before (95% CI ${b.c(flo)} to ${b.c(fhi)}).`;
          }
          b.say(`**${r.name} in ${region}** starts ${b.c(fEv)}${verify}; research there appears to start rising about ${b.c(fL)} before, so start campaigns by ${b.c(fSt)}.${lift} This is provisional: there is no control region to compare against and the clean baseline sits on one side of the window only, so a growth trend can't be ruled out until another year of data.`);
        } else if (r.basis === "measured_other_regions") {
          const fL = b.f(`${r.name} — median research lead time measured in other regions`, r.leadDays, "days", src);
          b.say(`**${r.name} in ${region}** starts ${b.c(fEv)}${verify}. ${region} has no measurable pre-event rise of its own yet, so the median lead time from other regions applies (${b.c(fL)}): start by ${b.c(fSt)}.`);
        } else {
          b.say(`**${r.name} in ${region}** starts ${b.c(fEv)}${verify}. There is not yet enough ${region} data to measure a lead time, so the category default applies: start by ${b.c(fSt)}.`);
        }
      }
    }
    if (tableRows.length) b.chart({ type: "table", title: "Regional festival playbook (next 120 days)", subtitle: "Campaign start = event start − research lead time", data: tableRows.slice(0, 14) });
    else b.caveats.push("No enabled purchase occasions in the next 120 days for these regions — check the calendar in Settings → Data inputs.");

    // ── Evidence from past events in the focus regions ───────────────────
    const evidence = analysis.studies
      .filter((s) => regions.includes(s.region) && s.maturity !== "insufficient" && s.metrics[s.researchMetric].phases.ramp)
      .sort((a, z) => Number(z.trendSafe) - Number(a.trendSafe) || Number(z.metrics[z.researchMetric].phases.ramp!.significant) - Number(a.metrics[a.researchMetric].phases.ramp!.significant) || Math.abs(z.metrics[z.researchMetric].phases.ramp!.lift) - Math.abs(a.metrics[a.researchMetric].phases.ramp!.lift))
      .slice(0, focus ? 3 : 4);
    let best: EventStudy | null = null;
    for (const s of evidence) {
      const m = s.metrics[s.researchMetric];
      const ramp = m.phases.ramp!;
      const short = METRIC_META[s.researchMetric].short.toLowerCase();
      const how = s.method === "did" ? `vs non-celebrating regions (${s.controls.slice(0, 3).join(", ")})` : "vs its own weekday-adjusted baseline";
      const fR = b.f(`${s.name} in ${s.region} — ${short} lift 21–1 days before (${s.method === "did" ? "DiD" : "baseline"})`, ramp.lift, "%", METRIC_META[s.researchMetric].source);
      const fLo = b.f(`${s.name} in ${s.region} — 95% CI low`, ramp.lo, "%", METRIC_META[s.researchMetric].source);
      const fHi = b.f(`${s.name} in ${s.region} — 95% CI high`, ramp.hi, "%", METRIC_META[s.researchMetric].source);
      let extra = "";
      if (s.leadPeakK != null) {
        const k = s.leadPeakK;
        const fp = b.f(`${s.name} in ${s.region} — leads peak (days ${k < 0 ? "before" : "after"} the event start)`, Math.abs(k), "days", "leads");
        extra = k === 0 ? ` Leads peaked on the first day.` : ` Leads peaked ${b.c(fp)} ${k < 0 ? "before" : "after"} the start.`;
      }
      const verdict = !ramp.significant ? "not distinguishable from noise"
        : !s.trendSafe ? "outside the noise band, but with a one-sided baseline and no control region this may be a trend rather than the festival"
        : "distinguishable from noise";
      const mixed = s.overlaps.length ? ` ${s.overlaps.slice(0, 3).join(", ")} also fall${s.overlaps.length === 1 ? "s" : ""} inside this window, so ${s.overlaps.length === 1 ? "its" : "their"} effect is mixed in.` : "";
      b.say(`In the three weeks before ${s.name}, ${s.region} ${short} was ${b.c(fR)} ${how} (95% CI ${b.c(fLo)} to ${b.c(fHi)}) — ${verdict}; data maturity: ${s.maturity}.${extra}${mixed}`);
      if (!best && m.curve.some((c) => c.lift != null)) best = s;
    }
    if (analysis.days && !evidence.length) b.caveats.push(`No past festival in ${regions.join(", ")} has enough clean data yet for an event study; recommendations use category defaults.`);
    if (best) {
      const m = best.metrics[best.researchMetric];
      b.chart({
        type: "line",
        title: `${best.name} — ${METRIC_META[best.researchMetric].short} lift by day (${best.region})`,
        subtitle: best.method === "did" ? `vs ${best.controls.slice(0, 3).join(", ")} · 95% band` : "vs weekday-adjusted baseline · 95% band",
        unit: "%",
        x: "day",
        data: m.curve.filter((c) => c.lift != null).map((c) => ({ day: c.k, lift: c.lift, low: c.lo, high: c.hi })),
        series: [{ key: "lift", label: "Lift %" }, { key: "low", label: "95% low" }, { key: "high", label: "95% high" }],
      });
    }

    // Region × festival heatmap (research lift in the 21 days before).
    const measured = analysis.studies.filter((s) => s.maturity !== "insufficient" && s.metrics[s.researchMetric].phases.ramp);
    if (measured.length) {
      const rows = [...new Set(measured.map((s) => s.region))].slice(0, 10);
      const cols = [...new Set(measured.map((s) => s.name))].slice(0, 8);
      b.chart({
        type: "heatmap", title: "Pre-event lift by region and festival", subtitle: "Research lift % in the 21 days before (measured studies only)", x: "row", value: "value", unit: "%", rows, cols,
        data: measured.filter((s) => rows.includes(s.region) && cols.includes(s.name)).map((s) => ({ row: s.region, col: s.name, value: s.metrics[s.researchMetric].phases.ramp!.lift })),
      });
    }

    // ── Wedding season effect ─────────────────────────────────────────────
    for (const w of analysis.wedding.filter((x) => regions.includes(x.region))) {
      const m = w.metrics.leads?.status === "ok" ? { key: "leads" as const, v: w.metrics.leads } : w.metrics.research?.status === "ok" ? { key: "research" as const, v: w.metrics.research } : null;
      if (!m) {
        b.caveats.push(`Wedding-season effect in ${w.region} withheld: ${w.metrics.leads?.reason ?? w.metrics.research?.reason ?? "not enough season and off-season days"}.`);
        continue;
      }
      const short = METRIC_META[m.key].short.toLowerCase();
      const useDid = m.v.didRatio != null;
      const fW = b.f(`${w.region} — wedding season vs off-season ${short} rate ratio${useDid ? " (relative to regions without a season)" : ""}`, (useDid ? m.v.didRatio : m.v.ratio)!, "x", METRIC_META[m.key].source);
      const fWl = b.f(`${w.region} — wedding ratio 95% CI low`, (useDid ? m.v.didLo : m.v.lo)!, "x", METRIC_META[m.key].source);
      const fWh = b.f(`${w.region} — wedding ratio 95% CI high`, (useDid ? m.v.didHi : m.v.hi)!, "x", METRIC_META[m.key].source);
      b.say(`During wedding seasons, ${w.region} ${short} run at ${b.c(fW)} the off-season rate (95% CI ${b.c(fWl)} to ${b.c(fWh)}), festival windows removed — ${m.v.significant ? "a real seasonal shift" : "not distinguishable from no change"}.`);
    }

    // ── Caveats and next steps ───────────────────────────────────────────
    if (pb.unverified) b.caveats.push(`${pb.unverified} upcoming events still use unverified reference dates — lunar festival dates shift by year, region and almanac; verify them in Settings → Data inputs → Calendar.`);
    b.caveats.push(`Method: window ${METHOD_CONSTANTS.PRE} days before to ${METHOD_CONSTANTS.POST} days after each event start; baseline = clean days within 8 weeks either side (first ${METHOD_CONSTANTS.WARMUP_DAYS} tracking days and other festivals' zones removed), weekday-adjusted; regional festivals compared with non-celebrating regions (difference-in-differences), 95% intervals from ${METHOD_CONSTANTS.BOOT} bootstrap resamples.`);
    b.caveats.push(`Minimum data: a metric is withheld below ${METHOD_CONSTANTS.MIN_WINDOW_COUNT} events in the window, ${METHOD_CONSTANTS.MIN_BASE_COUNT} baseline events, ${METHOD_CONSTANTS.MIN_BASE_DAYS} clean baseline days or half the window observed; a lead time needs a pre-event lift whose interval excludes zero.`);
    b.caveats.push(`Category default lead times when data is thin: purchase festivals ${DEFAULT_LEAD_DAYS.festival} days, sales ${DEFAULT_LEAD_DAYS.sale}, wedding seasons ${DEFAULT_LEAD_DAYS.wedding_season}, launches / subsidy changes / custom events ${DEFAULT_LEAD_DAYS.launch}, non-purchase festivals ${DEFAULT_LEAD_DAYS.non_purchase}.`);
    b.caveats.push("Observational: campaigns, launches or price changes that coincide with a festival are part of its measured lift. National festivals (all regions celebrate) have no natural control.");
    b.caveats.push("This analysis uses all available history, not only the selected period, because festivals recur once a year.");
    b.next.push("Verify this year's dates or import them from Calendarific in Settings → Data inputs → Calendar.");
    b.next.push("Add your own sale, launch and subsidy dates to the calendar so their effect is separated from festival effects.");
    b.next.push("A second year of tracking pools the same festival across years and tightens every interval.");
    b.next.push("Record dealer outcomes promptly — deal peaks need won deals dated by close.");

    const focusStudies = analysis.studies.filter((s) => regions.includes(s.region));
    const conf: Confidence = focusStudies.some((s) => s.maturity === "solid" && s.researchLeadDays != null) ? "high"
      : measuredUpcoming > 0 || focusStudies.some((s) => s.maturity === "usable" || s.maturity === "solid") ? "medium" : "low";
    return b.build(conf);
  },
};
