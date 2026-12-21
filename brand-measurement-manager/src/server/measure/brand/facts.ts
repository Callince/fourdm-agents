import "server-only";
import { bandOf, type Fact, type FactPack } from "@/lib/measure";
import { pct } from "@/lib/utils";
import { PILLAR_READ, points, score1 } from "@/components/measure/brand/read";
import type { Scope } from "../period";
import { brandScore } from "./index";

/**
 * What the brand connect score hands the insight council: the composite, its interval, every pillar and every signal for
 * both periods (ids `brand.*`), and what the numbers alone say about how to read it.
 */
export async function brandFacts(s: Scope): Promise<FactPack> {
  const b = await brandScore(s);
  const now = b.period, was = b.compare;
  const facts: Fact[] = [];
  const add = (id: string, label: string, display: string, value: number | null | undefined, group: string, basis: Fact["basis"] = "estimated", source = "Brand connect score") => {
    if (display === "—" || display === "") return;
    facts.push({ id, label, display, value: value ?? null, basis, source, group });
  };
  if (now.score == null) return { facts: [], rules: { headline: "", findings: [] }, gaps: b.gaps };
  const band = bandOf(now.score)!;
  add("brand.score", "Brand connect score, this period", score1(now.score), now.score, "Brand connect");
  if (now.low != null && now.high != null) add("brand.interval", "Interval of the brand connect score, this period", `${score1(now.low)} to ${score1(now.high)}`, null, "Brand connect");
  add("brand.band", "Band of the brand connect score, this period", band.label, null, "Brand connect");
  add("brand.coverage", "Share of the score's weight that could be measured, this period", pct(now.coverage, 0), now.coverage, "Brand connect", "observed");
  if (was?.score != null) {
    add("brand.score.before", "Brand connect score, comparison period", score1(was.score), was.score, "Brand connect");
    if (was.low != null && was.high != null) add("brand.interval.before", "Interval of the brand connect score, comparison period", `${score1(was.low)} to ${score1(was.high)}`, null, "Brand connect");
    add("brand.score.change", "Change in the brand connect score", points(now.score - was.score), now.score - was.score, "Brand connect");
  }
  const wasP = new Map((was?.pillars ?? []).map((p) => [p.key, p]));
  for (const p of now.pillars) {
    if (p.score == null) continue;
    const g = `${p.label} pillar`;
    add(`brand.${p.key}`, `${p.label} pillar score, this period`, score1(p.score), p.score, g);
    const pb = wasP.get(p.key);
    if (pb?.score != null) {
      add(`brand.${p.key}.before`, `${p.label} pillar score, comparison period`, score1(pb.score), pb.score, g);
      add(`brand.${p.key}.change`, `Change in the ${p.label.toLowerCase()} pillar score`, points(p.score - pb.score), p.score - pb.score, g);
    }
    for (const x of p.signals) {
      if (x.value == null) continue;
      add(`brand.${p.key}.${x.key}`, `${x.label}, this period`, x.display, x.value, g, x.basis, "GA4, Search Console, organic social");
      const xb = pb?.signals.find((y) => y.key === x.key);
      if (xb?.value != null) add(`brand.${p.key}.${x.key}.before`, `${x.label}, comparison period`, xb.display, xb.value, g, xb.basis, "GA4, Search Console, organic social");
    }
  }
  for (const f of b.five_points) {
    if (!f.need) continue;
    add(`brand.need.${f.pillar}`, `What a five-point rise of the score needs from ${f.pillar_label.toLowerCase()} alone`, f.need, null, "What a five-point move needs");
    if (f.real) add(`brand.need.${f.pillar}.real`, `The same in real terms, ${f.pillar_label.toLowerCase()}`, f.real.display, f.real.value, "What a five-point move needs");
  }
  const has = new Set(facts.map((f) => f.id));
  const ev = (...ids: string[]) => ids.filter((i) => has.has(i));
  const findings: FactPack["rules"]["findings"] = [];
  findings.push({
    title: `Brand connect is in the ${band.label} band`,
    body: `The brand connect score is ${score1(now.score)}, in the ${band.label} band${has.has("brand.interval") ? ` (interval ${score1(now.low)} to ${score1(now.high)})` : ""}. ${band.read}`,
    evidence: ev("brand.score", "brand.interval", "brand.band"), kind: band.tone === "success" ? "win" : band.tone === "danger" ? "risk" : "learning", confidence: now.coverage >= 0.8 ? "high" : "medium",
    action: band.read, horizon: "now",
  });
  if (b.change && was?.score != null)
    findings.push({
      title: b.change.real ? `The score ${b.change.delta > 0 ? "rose" : "fell"} against the comparison period` : "The score did not move beyond the noise",
      body: `The score went from ${score1(was.score)} to ${score1(now.score)} (${points(b.change.delta)}). ${b.change.note}`,
      evidence: ev("brand.score.before", "brand.score", "brand.score.change", "brand.interval", "brand.interval.before"), kind: b.change.real ? (b.change.delta > 0 ? "win" : "risk") : "learning",
      confidence: b.change.real ? "high" : "medium", action: b.change.real ? "Find the pillar that moved most and act on its signals." : "Do not act on this change alone; watch the weekly trend.", horizon: "next",
    });
  const weak = b.weakest ? now.pillars.find((p) => p.key === b.weakest!.key) : null;
  if (weak) {
    const sig = weak.signals.filter((x) => x.score != null).sort((a, c) => (a.score ?? 0) - (c.score ?? 0))[0];
    findings.push({
      title: `${weak.label} is the weakest pillar`,
      body: `${weak.label} scores ${score1(weak.score)}. ${PILLAR_READ[weak.key]?.weak ?? ""}${sig ? ` Its weakest signal is ${sig.label.toLowerCase()} at ${sig.display}.` : ""}`,
      evidence: ev(`brand.${weak.key}`, sig ? `brand.${weak.key}.${sig.key}` : ""), kind: "risk", confidence: "medium", action: PILLAR_READ[weak.key]?.fix ?? "", horizon: "now",
    });
  }
  const strong = b.strongest && b.strongest.key !== b.weakest?.key ? now.pillars.find((p) => p.key === b.strongest!.key) : null;
  if (strong)
    findings.push({
      title: `${strong.label} is the strongest pillar`, body: `${strong.label} scores ${score1(strong.score)}. ${PILLAR_READ[strong.key]?.strong ?? ""}`,
      evidence: ev(`brand.${strong.key}`), kind: "win", confidence: "medium", action: "Protect it: keep doing what feeds this pillar while the weaker ones are fixed.", horizon: "later",
    });
  const step = b.moved?.steps.length ? [...b.moved.steps].sort((a, c) => Math.abs(c.contribution) - Math.abs(a.contribution))[0] : null;
  if (step && Math.abs(step.contribution) >= 0.5)
    findings.push({
      title: `${step.label} moved the score most`,
      body: `The ${step.label.toLowerCase()} pillar went from ${score1(step.score_before)} to ${score1(step.score_now)} (${points(step.score_now - step.score_before)}), the largest single contribution to the change.`,
      evidence: ev(`brand.${step.pillar}.before`, `brand.${step.pillar}`, `brand.${step.pillar}.change`), kind: step.contribution > 0 ? "win" : "risk", confidence: b.change?.real ? "high" : "medium",
      action: step.contribution > 0 ? "Keep what drove it." : PILLAR_READ[step.pillar]?.fix ?? "", horizon: "next",
    });
  const need = b.five_points.find((f) => f.pillar === (weak?.key ?? "") && f.need) ?? b.five_points.find((f) => f.need);
  if (need?.need)
    findings.push({
      title: "What a five-point rise would take",
      body: `From the ${need.pillar_label.toLowerCase()} pillar alone, a five-point rise of the score needs ${need.need}${need.real ? `: ${need.real.display}` : ""}.`,
      evidence: ev(`brand.need.${need.pillar}`, `brand.need.${need.pillar}.real`), kind: "opportunity", confidence: "medium", action: PILLAR_READ[need.pillar]?.fix ?? "", horizon: "next",
    });
  const missing = now.pillars.filter((p) => p.score == null);
  if (missing.length)
    findings.push({
      title: "Part of the score could not be measured",
      body: `The score covers ${pct(now.coverage, 0)} of its weight. Not available: ${missing.map((p) => p.label.toLowerCase()).join(", ")}. The other pillars are re-weighted; a missing pillar is never scored as zero.`,
      evidence: ev("brand.coverage"), kind: "learning", confidence: "high", action: missing[0].reason ?? "", horizon: "next",
    });
  findings.push({
    title: "What this score is not", body: "The score is built from behaviour: search, site visits, return visits, enquiries and social interaction. It is not a survey-based brand-lift or awareness study, and it cannot be compared with another brand's score.",
    evidence: ev("brand.score"), kind: "learning", confidence: "high", action: "Read it as a trend for this brand; commission a survey when an absolute awareness figure is needed.", horizon: "later",
  });
  return {
    facts,
    rules: { headline: `Brand connect sits in the ${band.label.toLowerCase()} band, with ${(b.weakest?.label ?? "one pillar").toLowerCase()} holding it back.`, findings: findings.slice(0, 8) },
    allow: [], gaps: b.gaps,
  };
}
