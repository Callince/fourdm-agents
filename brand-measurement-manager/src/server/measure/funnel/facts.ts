// What the funnel-fill module hands the insight council: the figures it may cite, and what the numbers alone say.
import "server-only";
import { displayOf } from "@/server/cells";
import type { CouncilFinding, Fact, FactPack, Measured } from "@/lib/measure";
import type { Scope } from "../period";
import { funnelDetail } from "./index";
import type { SegmentDetail } from "./types";

type Finding = Omit<CouncilFinding, "agree" | "of">;
const NEAR_FULL = 0.8, BARELY = 0.15, HIGH_FREQUENCY = 6, UNPLANNED_SHARE = 0.05;

export async function funnelFacts(s: Scope): Promise<FactPack> {
  const f = await funnelDetail(s);
  const cur = f.currency;
  const facts: Fact[] = [];
  const side = "this period";
  const count = (v: number) => displayOf({ value: v, unit: "count" }, cur);
  const pct = (v: number) => displayOf({ value: v * 100, unit: "pct" }, cur);
  const money = (v: number) => displayOf({ value: v, unit: "currency" }, cur);
  const times = (v: number) => displayOf({ value: v, unit: "x" }, cur);
  const add = (id: string, label: string, value: number | null | undefined, fmt: (v: number) => string, group: string, extra: Partial<Fact> = {}): string | null => {
    if (value == null || !isFinite(value)) return null;
    facts.push({ id, label, display: fmt(value), value, group, source: "fact_daily, ad_reach, audience_plan", basis: "observed", ...extra });
    return id;
  };
  /** A reach figure: the value, and its floor-to-ceiling range when it is an estimate. */
  const reach = (id: string, label: string, m: Measured | null | undefined, group: string) => {
    if (!m || m.value == null) return null;
    add(id, m.basis === "estimated" ? `${label} (estimate: at least this many)` : label, m.value, count, group, { basis: m.basis, unit: "people" });
    if (m.basis === "estimated" && m.high != null && m.high > m.value) add(`${id}.high`, `${label}: ceiling of the estimate`, m.high, count, group, { basis: "estimated", unit: "people" });
    return id;
  };

  const h = f.headline, scope = h.scope === "top_of_funnel" ? "Top of the funnel" : "All planned segments";
  const G = "Headline";
  reach("fun.tof.reach", `${scope}: people reached, ${side}`, h.reach, G);
  add("fun.tof.reach.before", `${scope}: people reached, comparison period`, h.reach_delta.before, count, G, { unit: "people" });
  add("fun.tof.reach.change", `${scope}: change in people reached against the comparison period`, h.reach_delta.change, pct, G);
  add("fun.tof.available", `${scope}: audience available in the planned segments`, h.available, count, G, { unit: "people", basis: "estimated" });
  add("fun.tof.fill", `${scope}: fill (reached ÷ available), ${side}`, h.fill.now, pct, G, { basis: h.reach.basis });
  add("fun.tof.fill.before", `${scope}: fill, comparison period`, h.fill.before, pct, G);
  add("fun.tof.frequency", `${scope}: average frequency, ${side}`, h.frequency.now, times, G, { basis: h.reach.basis });
  add("fun.tof.frequency.before", `${scope}: average frequency, comparison period`, h.frequency.before, times, G);
  add("fun.tof.cost_per_1000", `${scope}: cost per 1,000 people reached, ${side}`, h.cost_per_1000_reached.now, money, G, { basis: h.reach.basis });
  add("fun.tof.cost_per_1000.before", `${scope}: cost per 1,000 people reached, comparison period`, h.cost_per_1000_reached.before, money, G);
  if (h.to_date && f.to_date_period && f.to_date_period.from !== f.period.from) {
    reach("fun.tof.reach.to_date", `${scope}: people reached in the flight to date (${f.to_date_period.from} to ${f.to_date_period.to})`, h.to_date.reach, G);
    add("fun.tof.fill.to_date", `${scope}: fill in the flight to date`, h.to_date.fill, pct, G);
  }
  add("fun.spend", `Paid spend, ${side}`, h.spend.now, money, G);
  add("fun.spend.before", "Paid spend, comparison period", h.spend.before, money, G);
  add("fun.spend.change", "Change in paid spend against the comparison period", h.spend.change, pct, G);
  add("fun.spend.planned", `Spend on planned segments, ${side}`, f.has_plan ? f.total.spend : null, money, G);
  add("fun.total.available", "Widest stage of the plan: audience available", f.total.available, count, G, { basis: "estimated", unit: "people" });
  add("fun.unplanned.spend", `Spend on delivery that matches no planned segment, ${side}`, f.unplanned.spend > 0 ? f.unplanned.spend : null, money, "Unplanned delivery");
  add("fun.unplanned.share", `Share of spend that matches no planned segment, ${side}`, f.unplanned.spend > 0 ? f.unplanned.share : null, pct, "Unplanned delivery");
  add("fun.unplanned.entities", "Campaigns and ad sets outside the plan", f.unplanned.entities > 0 ? f.unplanned.entities : null, count, "Unplanned delivery");

  for (const st of f.stages) {
    if (!st.segments) continue;
    const g = `Stage: ${st.label}`, k = st.stage;
    add(`fun.available.${k}`, `${st.label}: audience available`, st.available, count, g, { basis: "estimated", unit: "people" });
    reach(`fun.reach.${k}`, `${st.label}: people reached, ${side}`, st.reached, g);
    add(`fun.fill.${k}`, `${st.label}: fill, ${side}`, st.fill, pct, g, { basis: st.reached.basis });
    add(`fun.engaged.${k}`, `${st.label}: link clicks, ${side}`, st.engaged.value, count, g);
    add(`fun.sessions.${k}`, `${st.label}: site sessions tied to its campaigns, ${side}`, st.sessions, count, g, { basis: st.ga4_basis, source: "fact_ga4_daily" });
    add(`fun.engaged_sessions.${k}`, `${st.label}: engaged site sessions, ${side}`, st.engaged_sessions, count, g, { basis: st.ga4_basis, source: "fact_ga4_daily" });
    add(`fun.converted.${k}`, `${st.label}: conversions, ${side}`, st.converted.value, count, g);
    add(`fun.spend.${k}`, `${st.label}: spend, ${side}`, st.spend, money, g);
    add(`fun.frequency.${k}`, `${st.label}: average frequency, ${side}`, st.frequency, times, g, { basis: st.reached.basis });
  }

  const segId = new Map<string, string>();
  f.segments.forEach((x, i) => {
    const id = `fun.seg.${i + 1}`, g = `Segment: ${x.name}`;
    segId.set(x.id, id);
    add(`${id}.available`, `“${x.name}”: audience available`, x.available.value, count, g, { basis: x.available.basis, unit: "people", source: x.available.note || "audience_plan" });
    reach(`${id}.reach`, `“${x.name}”: people reached, ${side}`, x.reached, g);
    add(`${id}.fill`, `“${x.name}”: fill, ${side}`, x.fill, pct, g, { basis: x.reached.basis });
    add(`${id}.vs_plan`, `“${x.name}”: reached as a share of the planned reach`, x.vs_plan, pct, g, { basis: x.reached.basis });
    add(`${id}.frequency`, `“${x.name}”: average frequency, ${side}`, x.frequency, times, g, { basis: x.reached.basis });
    add(`${id}.cost_per_1000`, `“${x.name}”: cost per 1,000 people reached, ${side}`, x.cost_per_1000_reached, money, g, { basis: x.reached.basis });
    add(`${id}.spend`, `“${x.name}”: spend, ${side}`, x.impressions > 0 ? x.spend : null, money, g);
    if (x.before) add(`${id}.fill.before`, `“${x.name}”: fill, comparison period`, x.before.fill, pct, g);
  });

  // ── what the numbers alone say ──
  const has = new Set(facts.map((x) => x.id));
  const D = (id: string) => facts.find((x) => x.id === id)?.display ?? "";
  const ev = (...ids: string[]) => ids.filter((i) => has.has(i));
  const findings: Finding[] = [];
  const atLeast = (x: { reached: Measured }) => (x.reached.basis === "estimated" ? "at least " : "");
  const withFill = f.segments.filter((x) => x.fill != null && x.impressions > 0);
  const sid = (x: SegmentDetail) => segId.get(x.id)!;

  if (h.fill.now != null && has.has("fun.tof.fill")) {
    const low = h.fill.now < 0.3;
    findings.push({
      title: `${scope}: ${low ? "most of the available audience has not been reached yet" : h.fill.now >= NEAR_FULL ? "the available audience is close to used up" : "a part of the available audience has been reached"}`,
      body: `${scope} reached ${atLeast({ reached: h.reach })}${D("fun.tof.reach")} people of ${D("fun.tof.available")} available, a fill of ${D("fun.tof.fill")}${has.has("fun.tof.frequency") ? ` at an average frequency of ${D("fun.tof.frequency")}` : ""}.${h.reach.basis === "estimated" && has.has("fun.tof.reach.high") ? ` The reach is an estimate: the ceiling is ${D("fun.tof.reach.high")}.` : ""}`,
      evidence: ev("fun.tof.reach", "fun.tof.available", "fun.tof.fill", "fun.tof.frequency", "fun.tof.reach.high"),
      kind: low ? "opportunity" : h.fill.now >= NEAR_FULL ? "risk" : "learning", confidence: h.reach.basis === "observed" ? "high" : "medium",
      action: low ? "Keep the awareness flights running before narrowing: there is room to reach new people." : h.fill.now >= NEAR_FULL ? "Widen the audience or rotate the creative: more spend here mostly raises frequency." : "Hold the current weight and watch frequency as the fill rises.",
      horizon: "next",
    });
  }
  const full = withFill.filter((x) => x.fill! >= NEAR_FULL).sort((a, b) => b.fill! - a.fill!)[0];
  if (full) findings.push({
    title: `“${full.name}” is nearly filled`,
    body: `“${full.name}” reached ${atLeast(full)}${D(`${sid(full)}.reach`)} of ${D(`${sid(full)}.available`)} people available, a fill of ${D(`${sid(full)}.fill`)}${has.has(`${sid(full)}.frequency`) ? `, at a frequency of ${D(`${sid(full)}.frequency`)}` : ""}. Little of this audience is left to reach.`,
    evidence: ev(`${sid(full)}.reach`, `${sid(full)}.available`, `${sid(full)}.fill`, `${sid(full)}.frequency`), kind: "risk", confidence: full.reached.basis === "observed" ? "high" : "medium",
    action: "Refresh the creative or widen the targeting before adding budget to this segment.", horizon: "now",
  });
  const thin = withFill.filter((x) => x.fill! < BARELY).sort((a, b) => a.fill! - b.fill!)[0];
  if (thin) findings.push({
    title: `“${thin.name}” has barely been touched`,
    body: `“${thin.name}” reached ${atLeast(thin)}${D(`${sid(thin)}.reach`)} of ${D(`${sid(thin)}.available`)} people available, a fill of ${D(`${sid(thin)}.fill`)}${has.has(`${sid(thin)}.cost_per_1000`) ? `, at ${D(`${sid(thin)}.cost_per_1000`)} per thousand people reached` : ""}.`,
    evidence: ev(`${sid(thin)}.reach`, `${sid(thin)}.available`, `${sid(thin)}.fill`, `${sid(thin)}.cost_per_1000`), kind: "opportunity", confidence: thin.reached.basis === "observed" ? "high" : "medium",
    action: "Decide whether this segment still matters. If it does, it needs more weight or a longer flight to be reached.", horizon: "next",
  });
  const hot = f.segments.filter((x) => x.frequency != null && x.frequency >= HIGH_FREQUENCY && x.reached.basis === "observed").sort((a, b) => b.frequency! - a.frequency!)[0];
  if (hot && hot !== full) findings.push({
    title: `“${hot.name}” is seeing the same people often`,
    body: `“${hot.name}” ran at an average frequency of ${D(`${sid(hot)}.frequency`)} on ${D(`${sid(hot)}.reach`)} people reached.`,
    evidence: ev(`${sid(hot)}.frequency`, `${sid(hot)}.reach`), kind: "risk", confidence: "high",
    action: "Cap frequency or rotate creative for this segment.", horizon: "now",
  });
  if (f.unplanned.share != null && f.unplanned.share >= UNPLANNED_SHARE && has.has("fun.unplanned.share")) findings.push({
    title: "Part of the spend went to delivery outside the plan",
    body: `${D("fun.unplanned.share")} of spend (${D("fun.unplanned.spend")}) went to campaigns that match no planned segment, so it fills no planned audience.`,
    evidence: ev("fun.unplanned.share", "fun.unplanned.spend", "fun.unplanned.entities"), kind: "risk", confidence: "high",
    action: "Add these campaigns to the plan with their audience size, or question why they ran.", horizon: "now",
  });
  const noSize = f.segments.filter((x) => x.available.value == null);
  if (noSize.length) findings.push({
    title: `${noSize.length === 1 ? "One segment has" : "Some segments have"} no available audience yet`,
    body: `${noSize.slice(0, 3).map((x) => `“${x.name}”`).join(", ")} ${noSize.length === 1 ? "has" : "have"} no available audience size in the plan, so no fill can be computed for ${noSize.length === 1 ? "it" : "them"}.`,
    evidence: ev(...noSize.slice(0, 3).map((x) => `${sid(x)}.reach`)), kind: "learning", confidence: "high",
    action: "Enter the audience size from the platform's own estimate in the plan editor.", horizon: "now",
  });
  const est = f.segments.filter((x) => x.reached.basis === "estimated" && x.reached.value != null);
  if (est.length) {
    const e = est.sort((a, b) => (b.reached.high ?? 0) - (b.reached.value ?? 0) - ((a.reached.high ?? 0) - (a.reached.value ?? 0)))[0];
    findings.push({
      title: "Some reach figures are floors, not exact counts",
      body: `The platforms gave no single de-duplicated reach for every segment. For “${e.name}” the floor is ${D(`${sid(e)}.reach`)} people${has.has(`${sid(e)}.reach.high`) ? ` and the ceiling is ${D(`${sid(e)}.reach.high`)}` : ""}; its true fill lies between the two.`,
      evidence: ev(`${sid(e)}.reach`, `${sid(e)}.reach.high`, `${sid(e)}.fill`), kind: "learning", confidence: "high",
      action: "Pull exact reach for these dates to narrow the range.", horizon: "next",
    });
  }
  const stalled = f.segments.find((x) => x.pace && x.fill != null && x.fill < 0.5 && x.pace.targets[0]?.status === "will_not");
  if (stalled) findings.push({
    title: `“${stalled.name}” will not reach half of its audience at this pace`,
    body: `“${stalled.name}” is at a fill of ${D(`${sid(stalled)}.fill`)}. At the current weekly rate of new reach it does not get to half of the available audience.`,
    evidence: ev(`${sid(stalled)}.fill`, `${sid(stalled)}.reach`, `${sid(stalled)}.available`), kind: "risk", confidence: "medium",
    action: "Add weight, extend the flight, or accept a lower reach goal for this segment.", horizon: "next",
  });

  const headline = !f.has_plan ? "There is no audience plan yet, so funnel fill cannot be measured."
    : !withFill.length ? "The plan has no segment with both a size and delivery in this period."
    : full && thin ? "The funnel is filling unevenly: one segment is close to used up while another has barely been reached."
    : full ? "At least one planned segment is close to used up." : thin ? "Much of the planned audience has not been reached yet." : "The planned segments are filling steadily.";
  const allow = [...new Set([...f.segments.map((x) => x.name), ...f.segments.flatMap((x) => x.matched.map((m) => m.campaign)), ...f.unplanned.rows.map((r) => r.campaign)].filter((n) => /\d/.test(n)))];
  return { facts, rules: { headline, findings: findings.slice(0, 8) }, allow, gaps: f.gaps };
}
