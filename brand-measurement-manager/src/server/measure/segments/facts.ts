import "server-only";
import type { Fact, FactPack } from "@/lib/measure";
import { fmt, fmtInt, pct } from "@/lib/utils";
import type { Scope } from "../period";
import { runFit } from "./fit";
import { storedFit } from "./index";
import { nurtureFacts } from "./nurture";

const TIER_LABEL: Record<string, string> = { high_intent: "high intent", warming: "warming", cold: "cold", at_risk: "at risk" };
const pts = (v: number | null | undefined) => (v == null ? "—" : `${v > 0 ? "+" : ""}${(v * 100).toFixed(1)} pts`);

/**
 * What the segments and the nurture programme hand the insight council. Ids `seg.*` (segment structure and movement) and
 * `nur.*` (the figures behind each learning). When the period has no stored fit, a fast fit is run first.
 */
export async function segmentFacts(s: Scope): Promise<FactPack> {
  const gaps: string[] = [];
  let st = await storedFit(s);
  if (!st) {
    try { await runFit(s, () => {}, { fast: true }); st = await storedFit(s); }
    catch (e) { gaps.push(`Segments could not be fitted for this period: ${(e instanceof Error ? e.message : String(e)).slice(0, 200)}`); }
  }
  const r = st?.result;
  if (!r?.fitted || !r.overall) return { facts: [], rules: { headline: "", findings: [] }, gaps: [...gaps, ...(r?.gaps ?? ["Segments have not been fitted for this period."])] };
  const unit = r.overall.size_unit, U = unit === "users" ? "Users" : "Sessions";
  const facts: Fact[] = [];
  const add = (id: string, label: string, display: string, value: number | null | undefined, group: string, basis: Fact["basis"] = "observed") => {
    if (value == null || !isFinite(value) || display === "—") return false;
    facts.push({ id, label, display, value, basis, source: "GA4, segment model", group });
    return true;
  };
  const chosen = r.compared?.chosen === "autoencoder" ? r.compared.autoencoder : r.compared?.baseline;
  add("seg.count", "Behavioural segments found, this period", String(r.segments.length), r.segments.length, "Segments");
  add("seg.size", `${U} analysed, this period`, fmtInt(r.overall.size), r.overall.size, "Segments");
  add("seg.key_event_rate", "Key-event rate, all visits, this period", pct(r.overall.key_event_rate, 2), r.overall.key_event_rate, "Segments");
  add("seg.engaged_rate", "Engaged-session rate, all visits, this period", pct(r.overall.engaged_rate), r.overall.engaged_rate, "Segments");
  add("seg.silhouette", "Silhouette of the chosen segmentation", fmt(chosen?.silhouette ?? null, 2), chosen?.silhouette, "Segments");
  add("seg.stability", "Bootstrap stability of the chosen segmentation (Jaccard)", fmt(chosen?.stability ?? null, 2), chosen?.stability, "Segments");
  if (r.compared?.autoencoder) {
    add("seg.stability.baseline", "Bootstrap stability, k-means baseline", fmt(r.compared.baseline.stability, 2), r.compared.baseline.stability, "Segments");
    add("seg.stability.autoencoder", "Bootstrap stability, autoencoder embedding", fmt(r.compared.autoencoder.stability, 2), r.compared.autoencoder.stability, "Segments");
  }
  const pr = r.propensity;
  const aucs = Object.values(pr?.auc ?? {}).filter((v): v is number => v != null);
  if (aucs.length) add("seg.propensity.auc", "Best holdout AUC of the propensity models", fmt(Math.max(...aucs), 2), Math.max(...aucs), "Segments");
  for (const g of r.segments) {
    const k = `seg.s${g.idx + 1}`, G = g.name;
    add(`${k}.share`, `Share of ${unit}, ${G}, this period`, pct(g.share), g.share, G);
    add(`${k}.rate`, `Key-event rate, ${G}, this period`, pct(g.key_event_rate, 2), g.key_event_rate, G);
    if (g.key_event_low != null && g.key_event_high != null) facts.push({ id: `${k}.rate_ci`, label: `Interval of the key-event rate, ${G}`, display: `${pct(g.key_event_low, 2)} to ${pct(g.key_event_high, 2)}`, basis: "observed", source: "GA4, Wilson interval", group: G });
    add(`${k}.engaged`, `Engaged-session rate, ${G}, this period`, pct(g.engaged_rate), g.engaged_rate, G);
    const t = g.trend;
    if (t) {
      add(`${k}.share_before`, `Share of ${unit}, ${G}, comparison period`, pct(t.share_before), t.share_before, G);
      add(`${k}.share_change`, `Change in share of ${unit}, ${G}`, pts(t.share_change_pts), t.share_change_pts, G);
      add(`${k}.rate_before`, `Key-event rate, ${G}, comparison period`, pct(t.rate_before, 2), t.rate_before, G);
    }
  }
  const has = new Set(facts.map((f) => f.id));
  const ev = (...ids: string[]) => ids.filter((i) => has.has(i));
  const findings: FactPack["rules"]["findings"] = [];
  const big = [...r.segments].sort((a, b) => (b.share ?? 0) - (a.share ?? 0))[0];
  const best = [...r.segments].filter((g) => g.key_event_rate != null).sort((a, b) => (b.key_event_rate ?? 0) - (a.key_event_rate ?? 0))[0];
  if (big && best) {
    const bk = `seg.s${best.idx + 1}`, gk = `seg.s${big.idx + 1}`;
    findings.push({
      title: "How the audience splits",
      body: `The audience forms ${r.segments.length} behavioural groups. The largest is ${big.name} at ${pct(big.share)} of ${unit}. The most likely to act is ${best.name}, with a key-event rate of ${pct(best.key_event_rate, 2)}${has.has(`${bk}.rate_ci`) ? ` (interval ${pct(best.key_event_low, 2)} to ${pct(best.key_event_high, 2)})` : ""} against ${pct(r.overall.key_event_rate, 2)} overall.`,
      evidence: ev("seg.count", `${gk}.share`, `${bk}.rate`, `${bk}.rate_ci`, "seg.key_event_rate"), kind: "learning", confidence: best.stability_verdict === "stable" ? "high" : "medium",
      action: `Treat ${best.name} as the conversion audience and build the nurture programme to move the other groups towards it.`, horizon: "now",
    });
  }
  for (const tier of ["high_intent", "cold", "at_risk"] as const) {
    const segs = r.segments.filter((g) => g.tier === tier);
    if (!segs.length) continue;
    const g = segs.sort((a, b) => (b.share ?? 0) - (a.share ?? 0))[0], k = `seg.s${g.idx + 1}`;
    findings.push({
      title: `${g.name} is ${TIER_LABEL[tier]}`,
      body: `${g.name} is ${pct(g.share)} of ${unit}, with a key-event rate of ${pct(g.key_event_rate, 2)} and an engaged-session rate of ${pct(g.engaged_rate)}.`,
      evidence: ev(`${k}.share`, `${k}.rate`, `${k}.engaged`), kind: tier === "high_intent" ? "win" : "risk", confidence: g.stability_verdict === "stable" ? "high" : "medium",
      action: tier === "high_intent" ? "Follow up fast: retarget and message this group within a day of the visit." : tier === "cold" ? "Fix the landing experience for this group before buying more of these visits, and exclude it from retargeting." : "Switch this group to a win-back cadence.",
      horizon: tier === "cold" ? "next" : "now",
    });
  }
  if (pr && !pr.shown && has.has("seg.propensity.auc"))
    findings.push({ title: "No propensity model is shown", body: `The best propensity model reached a holdout AUC of ${fmt(Math.max(...aucs), 2)}, below the level needed to show it. Segment rates are the better guide for now.`,
      evidence: ev("seg.propensity.auc"), kind: "learning", confidence: "high", action: "Pull hour of day and the user-level export to give the model more signal.", horizon: "later" });
  const nur = await nurtureFacts(s);
  const ids = new Set(facts.map((f) => f.id));
  for (const f of nur.facts) if (!ids.has(f.id)) { facts.push(f); ids.add(f.id); }
  return {
    facts,
    rules: { headline: "The audience splits into distinct behavioural groups, and a small part of it produces most of the intent.", findings: [...findings, ...nur.rules.findings].slice(0, 8) },
    allow: [...new Set([...(nur.allow ?? []), ...r.segments.flatMap((g) => [g.name, g.draft_name, ...g.landing_pages.map((p) => p.label), ...g.campaigns.map((c) => c.label)])])].filter(Boolean),
    gaps: [...gaps, ...r.gaps],
  };
}
