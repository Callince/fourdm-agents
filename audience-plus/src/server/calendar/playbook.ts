import "server-only";
import { median } from "@/server/assessments/stats";
import { addDays, dnum } from "./dates";
import { DEFAULT_LEAD_DAYS, KIND_LABEL, defaultLeadDays, familyOf, type Analysis, type CalendarEvent, type EventStudy, type Playbook, type PlaybookRow } from "./types";

/**
 * Regional Festival Playbook — forward-looking. For each enabled event starting (or running) in the
 * next N days × region: recommended campaign start = event start − research lead time, where the
 * lead time is (1) measured for that event family in that region, else (2) the median measured in
 * other regions for the same family, else (3) a category default, labelled as such.
 */

const MAX_ALL_REGIONS = 12;
const MIN_REGION_SESSIONS = 60;

function rampLift(s: EventStudy) {
  const m = s.metrics[s.researchMetric];
  const l = m.status === "ok" ? m.phases.ramp : undefined;
  return l ? { metric: s.researchMetric, point: l.lift, lo: l.lo, hi: l.hi } : null;
}

export function buildPlaybook(analysis: Analysis, events: CalendarEvent[], days = 120): Playbook {
  const asOf = analysis.asOf;
  const today = dnum(asOf);
  const horizon = today + days;
  const dataRegions = analysis.regions.filter((r) => r.sessions >= MIN_REGION_SESSIONS).map((r) => r.region);
  const upcoming = events.filter((e) => e.enabled && dnum(e.end) >= today && dnum(e.start) <= horizon);
  const rows: PlaybookRow[] = [];
  for (const e of upcoming) {
    const fam = familyOf(e.key);
    const regions = e.regions.includes("ALL") ? (dataRegions.length ? dataRegions.slice(0, MAX_ALL_REGIONS) : ["ALL"]) : e.regions;
    const famStudies = analysis.studies.filter((s) => s.family === fam && s.maturity !== "insufficient");
    const measuredElsewhere = famStudies.filter((s) => s.researchLeadDays != null);
    for (const region of regions) {
      const own = famStudies.find((s) => s.region === region) ?? null;
      let basis: PlaybookRow["basis"];
      let leadDays: number;
      let basisNote: string;
      let expectedLift: PlaybookRow["expectedLift"] = null;
      if (own && own.researchLeadDays != null) {
        basis = "measured";
        leadDays = own.researchLeadDays;
        basisNote = `Measured: ${own.summary ?? ""}`.trim();
        expectedLift = rampLift(own);
      } else if (measuredElsewhere.length) {
        basis = "measured_other_regions";
        leadDays = Math.round(median(measuredElsewhere.map((s) => s.researchLeadDays!)));
        const lifts = measuredElsewhere.map(rampLift).filter((x): x is NonNullable<typeof x> => !!x);
        if (lifts.length) expectedLift = { metric: lifts[0].metric, point: Math.round(median(lifts.map((l) => l.point)) * 10) / 10, lo: Math.min(...lifts.map((l) => l.lo)), hi: Math.max(...lifts.map((l) => l.hi)) };
        basisNote = `Median lead time measured for ${e.name} in ${measuredElsewhere.map((s) => s.region).slice(0, 4).join(", ")}${measuredElsewhere.length > 4 ? " …" : ""}; ${region} itself ${own ? "shows no clear pre-event rise yet" : "has too little data"}.`;
      } else if (own && own.provisionalLeadDays != null) {
        basis = "provisional";
        leadDays = own.provisionalLeadDays;
        basisNote = `Provisional: ${own.summary ?? ""} Confirm once a second year of data gives a baseline on both sides.`.trim();
        expectedLift = rampLift(own);
      } else {
        basis = "default";
        leadDays = defaultLeadDays(e.kind, e.purchase);
        basisNote = `Category default for ${e.purchase || e.kind === "wedding_season" ? KIND_LABEL[e.kind].toLowerCase() : "non-purchase festival"}s (${leadDays} days) — ${own ? `this brand's data for ${region} ${own.maturity === "thin" ? "is thin and" : ""} shows no measurable pre-event rise yet` : "not enough first-party history to measure yet"}.`;
        if (own) expectedLift = rampLift(own);
      }
      const recommendedStart = addDays(e.start, -leadDays);
      const status: PlaybookRow["status"] = today >= dnum(e.start) ? "in_progress" : dnum(recommendedStart) <= today ? "start_now" : "planned";
      rows.push({
        eventKey: e.key, family: fam, name: e.name, kind: e.kind, purchase: e.purchase, region,
        eventStart: e.start, eventEnd: e.end, daysUntil: dnum(e.start) - today, recommendedStart, leadDays, basis, basisNote, expectedLift,
        peaks: { researchDaysBefore: own?.researchPeakDaysBefore ?? null, leadK: own?.leadPeakK ?? null, dealK: own?.dealPeakK ?? null },
        maturity: own?.maturity ?? "none", status, verified: e.verified, source: e.source,
        hasData: region === "ALL" ? dataRegions.length > 0 : dataRegions.includes(region) || analysis.regions.some((r) => r.region === region),
      });
    }
  }
  rows.sort((a, z) => a.recommendedStart.localeCompare(z.recommendedStart) || a.eventStart.localeCompare(z.eventStart) || a.region.localeCompare(z.region));
  return {
    asOf, days, rows,
    unverified: new Set(rows.filter((r) => !r.verified).map((r) => r.eventKey)).size,
    defaults: { ...DEFAULT_LEAD_DAYS },
  };
}

const csvCell = (v: unknown) => {
  const s = v == null ? "" : String(v);
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};

export function playbookCsv(p: Playbook) {
  const head = ["event", "event_key", "kind", "purchase_occasion", "region", "event_start", "event_end", "days_until", "recommended_campaign_start", "lead_days", "basis", "expected_lift_metric", "expected_lift_pct", "expected_lift_low_pct", "expected_lift_high_pct", "research_peak_days_before", "lead_peak_day", "deal_peak_day", "data_maturity", "status", "dates_verified", "calendar_source", "note"];
  const lines = [head.join(",")];
  for (const r of p.rows) {
    lines.push([
      r.name, r.eventKey, r.kind, r.purchase ? "yes" : "no", r.region, r.eventStart, r.eventEnd, r.daysUntil, r.recommendedStart, r.leadDays, r.basis,
      r.expectedLift?.metric ?? "", r.expectedLift?.point ?? "", r.expectedLift?.lo ?? "", r.expectedLift?.hi ?? "",
      r.peaks.researchDaysBefore ?? "", r.peaks.leadK ?? "", r.peaks.dealK ?? "", r.maturity, r.status, r.verified ? "yes" : "no — reference date, verify", r.source, r.basisNote,
    ].map(csvCell).join(","));
  }
  return lines.join("\r\n") + "\r\n";
}

/** Tiny payload for an Overview card: the next purchase occasion per top region. */
export function overviewFrom(p: Playbook, analysis: Analysis, max = 5) {
  const top = analysis.regions.filter((r) => r.sessions >= MIN_REGION_SESSIONS).slice(0, max).map((r) => r.region);
  const items = top.map((region) => {
    const r = p.rows.find((x) => x.region === region && x.purchase && x.status !== "in_progress" && x.kind !== "wedding_season")
      ?? p.rows.find((x) => x.region === region && x.purchase && x.status !== "in_progress");
    if (!r) return null;
    return {
      region, event: r.name, eventKey: r.eventKey, eventStart: r.eventStart, recommendedStart: r.recommendedStart,
      daysUntilStart: dnum(r.recommendedStart) - dnum(p.asOf), leadDays: r.leadDays, basis: r.basis, status: r.status, verified: r.verified,
    };
  }).filter((x): x is NonNullable<typeof x> => !!x);
  return { asOf: p.asOf, items, unverified: p.unverified };
}

