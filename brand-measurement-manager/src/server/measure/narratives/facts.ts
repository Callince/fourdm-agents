// What the narratives module hands the insight council: the figures it may cite, and what the numbers alone say.
import "server-only";
import { displayOf } from "@/server/cells";
import { STAGES, type CouncilFinding, type Fact, type FactPack } from "@/lib/measure";
import type { Scope } from "../period";
import { narrativeBoard } from "./index";
import type { Cell, MetricRead } from "./types";

type Finding = Omit<CouncilFinding, "agree" | "of">;
const PLATFORM: Record<string, string> = { meta: "Meta Ads", google_ads: "Google Ads", linkedin: "LinkedIn Ads", bing: "Microsoft Ads", tiktok: "TikTok Ads", snapchat: "Snapchat Ads", pinterest: "Pinterest Ads", x: "X (Twitter) Ads", reddit: "Reddit Ads", dv360: "Display & Video 360", amazon_ads: "Amazon Ads" };
const pl = (p: string) => PLATFORM[p] ?? p;
const stageLabel = (k: string) => STAGES.find((s) => s.key === k)?.label.toLowerCase() ?? "unclassified";

export async function narrativeFacts(s: Scope): Promise<FactPack> {
  const b = await narrativeBoard(s);
  const cur = b.currency;
  const facts: Fact[] = [];
  const count = (v: number) => displayOf({ value: v, unit: "count" }, cur);
  const pct = (v: number) => displayOf({ value: v * 100, unit: "pct" }, cur);
  const money = (v: number) => displayOf({ value: v, unit: "currency" }, cur);
  const add = (id: string, label: string, value: number | null | undefined, fmt: (v: number) => string, group: string, extra: Partial<Fact> = {}): string | null => {
    if (value == null || !isFinite(value)) return null;
    facts.push({ id, label, display: fmt(value), value, group, source: "fact_daily, narrative_map", basis: "observed", ...extra });
    return id;
  };
  const fmtOf = (m: MetricRead) => (m.kind === "cost" ? money : pct);

  const G = "Narratives";
  add("nar.in_play", "Narrative themes in play, this period", b.tiles.in_play.now, count, G);
  add("nar.in_play.before", "Narrative themes in play, comparison period", b.tiles.in_play.before, count, G);
  add("nar.working_share", "Share of spend on narratives judged as working, this period", b.tiles.working_spend_share.now, pct, G);
  add("nar.working_share.before", "Share of spend on narratives judged as working, comparison period", b.tiles.working_spend_share.before, pct, G);
  add("nar.judged_share", "Share of spend with enough data for a verdict", b.tiles.judged_spend_share, pct, G);
  add("nar.spend", "Paid spend across all narratives, this period", b.total_spend, money, G);
  add("nar.ads", "Ads classified", b.classified.total, count, G);
  add("nar.messages", "Distinct ad messages classified", b.classified.distinct, count, G);
  add("nar.low_confidence", "Messages classified with low confidence", b.classified.low_confidence || null, count, G, { basis: "estimated" });

  const cellId = new Map<Cell, string>();
  for (const t of b.themes) {
    const id = `nar.${t.key}`, g = `Narrative: ${t.label}`;
    add(`${id}.spend`, `${t.label}: spend, this period`, t.spend, money, g);
    add(`${id}.share`, `${t.label}: share of spend`, t.spend_share, pct, g);
    add(`${id}.ctr`, `${t.label}: click-through rate, all platforms`, t.ctr, pct, g);
    add(`${id}.cvr`, `${t.label}: conversion rate, all platforms`, t.clicks > 0 && t.conversions > 0 ? t.cvr : null, pct, g);
    add(`${id}.cpa`, `${t.label}: cost per conversion, all platforms`, t.cpa, money, g);
    add(`${id}.ads`, `${t.label}: ads carrying it`, t.ads, count, g);
    if (t.fatigue && t.fatigue.status !== "thin") add(`${id}.ctr_trend`, `${t.label}: fitted change in weekly click-through rate over ${t.fatigue.n} weeks`, t.fatigue.change, pct, g, { basis: "estimated" });
    for (const c of t.platforms) {
      const cid = `${id}.${c.platform}`;
      cellId.set(c, cid);
      add(`${cid}.spend`, `${t.label} on ${pl(c.platform)}: spend`, c.totals.spend, money, g);
      const keep = new Set([...c.primary, "ctr", "cvr"]);
      for (const m of Object.values(c.metrics)) {
        if (m.outcome === "thin" || m.value == null || !keep.has(m.metric)) continue;
        const f = fmtOf(m), what = `${t.label} on ${pl(c.platform)} (${stageLabel(c.stage)})`;
        add(`${cid}.${m.metric}`, `${what}: ${m.label.toLowerCase()} (${m.sample})`, m.value, f, g);
        add(`${cid}.${m.metric}.rest`, `${what}: ${m.label.toLowerCase()} of the platform's other narratives in the same stage`, m.baseline, f, g);
        add(`${cid}.${m.metric}.diff`, `${what}: ${m.label.toLowerCase()} against the other narratives, relative difference`, m.delta, pct, g, { basis: "estimated" });
        add(`${cid}.${m.metric}.diff_low`, `${what}: ${m.label.toLowerCase()} difference, low end of the 95% interval`, m.low, pct, g, { basis: "estimated" });
        add(`${cid}.${m.metric}.diff_high`, `${what}: ${m.label.toLowerCase()} difference, high end of the 95% interval`, m.high, pct, g, { basis: "estimated" });
      }
    }
  }
  for (const [kind, rows] of [["hook", b.hooks], ["tone", b.tones], ["offer", b.offers]] as const)
    for (const r of rows.slice(0, 6)) {
      const id = `nar.${kind}.${r.key.replace(/[^a-z0-9]+/gi, "_").toLowerCase().slice(0, 40)}`;
      add(`${id}.share`, `${kind === "hook" ? "Hook" : kind === "tone" ? "Tone" : "Offer"} “${r.label}”: share of spend`, r.spend_share, pct, `By ${kind}`);
      add(`${id}.ctr`, `${kind === "hook" ? "Hook" : kind === "tone" ? "Tone" : "Offer"} “${r.label}”: click-through rate`, r.ctr, pct, `By ${kind}`);
    }

  // ── what the numbers alone say ──
  const has = new Set(facts.map((x) => x.id));
  const D = (id: string) => facts.find((x) => x.id === id)?.display ?? "";
  const ev = (...ids: string[]) => ids.filter((i) => has.has(i));
  const findings: Finding[] = [];
  /** "conversion rate of A against B for the rest (a difference of C, interval D to E)" */
  const read = (c: Cell, m: MetricRead) => {
    const id = `${cellId.get(c)}.${m.metric}`;
    return { text: `${m.label.toLowerCase()} of ${D(id)} against ${D(`${id}.rest`)} for the platform's other narratives in the same stage${has.has(`${id}.diff_low`) && has.has(`${id}.diff_high`) ? ` (a relative difference of ${D(`${id}.diff`)}, with an interval from ${D(`${id}.diff_low`)} to ${D(`${id}.diff_high`)})` : ""}`,
      ids: ev(id, `${id}.rest`, `${id}.diff`, `${id}.diff_low`, `${id}.diff_high`) };
  };
  const lead = (c: Cell) => [c.lead, ...Object.values(c.metrics)].find((m): m is MetricRead => !!m && m.outcome !== "thin" && has.has(`${cellId.get(c)}.${m.metric}`)) ?? null;

  const split = b.themes.filter((t) => t.works_on.length && t.not_on.length).sort((a, x) => x.spend - a.spend)[0];
  if (split) {
    const w = split.platforms.find((c) => c.verdict === "working")!, n = split.platforms.find((c) => c.verdict === "not_working")!;
    const lw = lead(w), ln = lead(n);
    if (lw && ln) {
      const rw = read(w, lw), rn = read(n, ln);
      findings.push({
        title: `${split.label} works on ${pl(w.platform)} and not on ${pl(n.platform)}`,
        body: `On ${pl(w.platform)} the ${split.label} narrative has a ${rw.text}. On ${pl(n.platform)} it has a ${rn.text}.`,
        evidence: [...rw.ids, ...rn.ids, ...ev(`${cellId.get(w)}.spend`, `${cellId.get(n)}.spend`)], kind: "learning", confidence: "high",
        action: `Keep ${split.label} where it works and test a different lead message for it on ${pl(n.platform)}.`, horizon: "now",
      });
    }
  }
  const cells = b.themes.flatMap((t) => t.platforms.map((c) => ({ t, c })));
  const strength = (c: Cell) => Math.abs(lead(c)?.delta ?? 0);
  for (const { t, c } of cells.filter((x) => x.c.verdict === "working" && x.t !== split).sort((a, x) => strength(x.c) - strength(a.c)).slice(0, 2)) {
    const m = lead(c); if (!m) continue;
    const r = read(c, m);
    findings.push({ title: `${t.label} is working on ${pl(c.platform)}`, body: `${t.label} on ${pl(c.platform)} has a ${r.text}. It takes ${D(`nar.${t.key}.share`)} of spend.`,
      evidence: [...r.ids, ...ev(`nar.${t.key}.share`, `${cellId.get(c)}.spend`)], kind: "win", confidence: "high", action: `Give ${t.label} more of the ${pl(c.platform)} budget in the ${stageLabel(c.stage)} stage and make new variants of it.`, horizon: "now" });
  }
  for (const { t, c } of cells.filter((x) => x.c.verdict === "not_working" && x.t !== split).sort((a, x) => x.c.totals.spend - a.c.totals.spend).slice(0, 2)) {
    const m = lead(c); if (!m) continue;
    const r = read(c, m);
    findings.push({ title: `${t.label} is not working on ${pl(c.platform)}`, body: `${t.label} on ${pl(c.platform)} has a ${r.text}, on ${D(`${cellId.get(c)}.spend`)} of spend.`,
      evidence: [...r.ids, ...ev(`${cellId.get(c)}.spend`)], kind: "risk", confidence: "high", action: `Move ${pl(c.platform)} ${stageLabel(c.stage)} budget from ${t.label} to a narrative that is working there, or rewrite it.`, horizon: "now" });
  }
  if (has.has("nar.working_share")) findings.push({
    title: "How much of the spend sits on narratives that work",
    body: `${D("nar.working_share")} of spend is on narrative and platform pairs judged as working${has.has("nar.judged_share") ? `; ${D("nar.judged_share")} of spend has enough data for any verdict` : ""}.`,
    evidence: ev("nar.working_share", "nar.judged_share", "nar.spend"), kind: (b.tiles.working_spend_share.now ?? 0) < 0.4 ? "opportunity" : "learning", confidence: "medium",
    action: "Shift budget towards the pairs marked as working, one platform and stage at a time.", horizon: "next",
  });
  const tired = b.themes.filter((t) => t.fatigue?.status === "fatiguing").sort((a, x) => (a.fatigue!.change ?? 0) - (x.fatigue!.change ?? 0))[0];
  if (tired && has.has(`nar.${tired.key}.ctr_trend`)) findings.push({
    title: `${tired.label} is wearing out`, body: `The weekly click-through rate of ${tired.label} has a fitted change of ${D(`nar.${tired.key}.ctr_trend`)} over the period, and the whole interval of the slope is below zero.`,
    evidence: ev(`nar.${tired.key}.ctr_trend`, `nar.${tired.key}.ctr`), kind: "risk", confidence: "medium", action: `Refresh the creative that carries ${tired.label}.`, horizon: "next" });
  const top = b.themes[0];
  if (top && has.has(`nar.${top.key}.share`)) findings.push({
    title: `${top.label} carries the most spend`, body: `${top.label} takes ${D(`nar.${top.key}.share`)} of spend (${D(`nar.${top.key}.spend`)}) across ${D(`nar.${top.key}.ads`)} ads.`,
    evidence: ev(`nar.${top.key}.share`, `nar.${top.key}.spend`, `nar.${top.key}.ads`), kind: "learning", confidence: "high",
    action: top.verdict === "working" ? "Keep it as the lead narrative." : "Check that the largest narrative earns its share: its verdict is not a clear win.", horizon: "next" });
  if (b.classified.low_confidence && has.has("nar.low_confidence")) findings.push({
    title: "Some messages were classified with low confidence", body: `${D("nar.low_confidence")} of ${D("nar.messages")} distinct messages sit under the confidence threshold, so their theme may be wrong.`,
    evidence: ev("nar.low_confidence", "nar.messages"), kind: "learning", confidence: "high", action: "Review those messages on the Narratives page and correct the theme where needed.", horizon: "next" });

  const headline = !b.themes.length ? "No ad delivery in this period, so no narrative can be judged."
    : split ? `${split.label} works on ${pl(split.works_on[0])} and not on ${pl(split.not_on[0])}: the same message does not travel across platforms.`
    : cells.some((x) => x.c.verdict === "working") ? "Some narratives clearly beat the rest of their platform and stage." : "No narrative clearly beats the rest of its platform and stage yet.";
  return { facts, rules: { headline, findings: findings.slice(0, 8) }, allow: [], gaps: b.gaps };
}
