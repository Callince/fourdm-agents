import "server-only";
import { runLLM, LLMUnavailable } from "@/server/llm";
import type { Deviation } from "./cluster";
import { profileFacts, pctS, type Profile } from "./profile";

/**
 * Naming happens AFTER the statistics: the LLM (task segment_naming, OpenRouter) only sees
 * each cluster's computed profile and deviations, and must quote numbers rather than compute them.
 * No key → deterministic names from the top deviations, marked named_by "rules".
 */

export type Naming = { name: string; description: string; who: string; suggested_actions: string[] };
export type NamingMeta = {
  named_by: "llm" | "rules";
  provider?: string;
  model?: string;
  tokensIn?: number;
  tokensOut?: number;
  costUsd?: number | null;
  ms?: number;
  note?: string;
  error?: string;
};

export type ClusterForNaming = { index: number; profile: Profile; deviations: Deviation[] };

// ───────────── deterministic names ─────────────

const cap = (s: string) => (s ? s[0].toUpperCase() + s.slice(1) : s);
const isProduct = (t: string) => /[A-Z]/.test(t[0] ?? "") || /\s/.test(t);

export function ruleNaming(c: ClusterForNaming, used = new Set<string>()): Naming {
  const p = c.profile;
  const z = (key: string) => c.deviations.find((d) => d.key === key)?.z ?? 0;
  const pos = c.deviations.filter((d) => d.z > 0);

  // 1) intent / lifecycle adjective
  let adj = "";
  if (p.conversionRate >= 0.5) adj = "Converted";
  else if (z("high_intent_actions") >= 0.5 || z("funnel") >= 0.6) adj = "High-intent";
  else if (z("recency_days") >= 0.6) adj = "Lapsed";
  else if (z("engagement_score") >= 0.5 || z("page_views") >= 0.6) adj = "Engaged";
  else if (z("engagement_score") <= -0.5 || z("page_views") <= -0.5) adj = "Light-touch";
  else if (z("sessions") >= 0.5) adj = "Returning";

  // 2) place (a region the cluster is concentrated in)
  let place = "";
  const reg = pos.find((d) => d.group === "region" && d.value >= 0.45);
  if (reg) {
    const region = reg.key.slice("region:".length);
    const city = p.cities[0];
    place = city && city.share >= 0.4 && p.regions[0]?.label === region ? city.label : region;
  }
  let device = "";
  const dev = pos.find((d) => d.group === "device" && d.value >= 0.7 && d.z >= 0.5);
  if (dev && !place) device = dev.key.slice("device:".length);

  // 3) the behaviour that stands out most
  let noun = "";
  for (const d of pos) {
    if (d.key === "comparisons" && d.z >= 0.4) noun = "comparers";
    else if (d.key === "downloads" && d.z >= 0.4) noun = "brochure downloaders";
    else if (d.key === "video_completes" && d.z >= 0.4) noun = "video watchers";
    else if (d.group === "affinity" && d.z >= 0.4) {
      const t = d.key.slice("affinity:".length);
      noun = isProduct(t) ? `${t} shoppers` : `${t.replace(/-/g, " ")} researchers`;
    } else if (d.key === "high_intent_actions" && d.z >= 0.8 && adj !== "High-intent") noun = "dealer seekers";
    if (noun) break;
  }
  if (!noun) {
    // second pass: weaker but still positive signals
    const aff = pos.find((d) => d.group === "affinity" && d.z >= 0.15);
    if (aff) {
      const t = aff.key.slice("affinity:".length);
      noun = isProduct(t) ? `${t} shoppers` : `${t.replace(/-/g, " ")} researchers`;
    } else if (z("avg_scroll") >= 0.4 || z("video_completes") >= 0.3) noun = "deep readers";
  }
  if (!adj) {
    // fall back to the dominant funnel stage (e.g. "Considering"), or "Mid-funnel"
    const stage = [...p.funnel].sort((a, b) => b.share - a.share)[0];
    adj = stage && stage.share >= 0.4 && stage.label !== "aware" ? cap(stage.label) : z("high_intent_actions") <= -0.3 && z("engagement_score") > -0.5 ? "Mid-funnel" : "";
  }
  if (!noun) noun = adj === "Light-touch" ? "browsers" : "visitors";

  let name = [adj, place || (device ? `${device}` : ""), noun].filter(Boolean).join(" ");
  name = cap(name);
  if (used.has(name.toLowerCase())) {
    const extra = p.devices[0]?.label && !name.includes(p.devices[0].label) ? ` on ${p.devices[0].label}` : p.regions[0] && !name.includes(p.regions[0].label) ? ` in ${p.regions[0].label}` : "";
    name = `${name}${extra}`;
    let i = 2;
    const base = name;
    while (used.has(name.toLowerCase())) name = `${base} (${i++})`;
  }
  used.add(name.toLowerCase());

  const topDevs = c.deviations.slice(0, 3).map((d) => d.text);
  const description =
    `${p.size.toLocaleString("en-IN")} visitors (${pctS(p.share)} of the audience). ` +
    (topDevs.length ? `Stands out on: ${topDevs.join("; ")}. ` : "") +
    `Conversion ${pctS(p.conversionRate)} vs ${pctS(p.overallConversionRate)} overall.`;
  const stage = [...p.funnel].sort((a, b) => b.share - a.share)[0];
  const who =
    `Mostly ${stage?.label ?? "—"}-stage visitors` +
    (p.regions[0] ? `, largest region ${p.regions[0].label} (${pctS(p.regions[0].share)})` : "") +
    (p.devices[0] ? `, ${pctS(p.devices[0].share)} on ${p.devices[0].label}` : "") +
    `; avg engagement ${p.avgEngagement} vs ${p.overallEngagement}.`;

  return { name, description, who, suggested_actions: ruleActions(c, place || device) };
}

function ruleActions(c: ClusterForNaming, place: string): string[] {
  const p = c.profile;
  const z = (key: string) => c.deviations.find((d) => d.key === key)?.z ?? 0;
  const out: string[] = [];
  const aff = c.deviations.find((d) => d.group === "affinity" && d.z > 0.4);
  if (p.conversionRate >= 0.5) out.push("Exclude from prospecting spend; use as a seed list for lookalike audiences");
  else if (z("high_intent_actions") >= 0.5 || z("funnel") >= 0.6) out.push("Retarget with test-ride and nearest-dealer offers while intent is fresh");
  if (z("recency_days") >= 0.6) out.push("Run a win-back sequence with a new offer or model update");
  if (aff) out.push(`Lead creative with ${aff.key.slice("affinity:".length)} messaging`);
  if (place) out.push(`Geo-target ${place} with local dealer and subsidy messaging`);
  if (z("engagement_score") <= -0.5) out.push("Top-of-funnel video and awareness formats rather than direct-response");
  if (p.size && p.consentRate < 0.5) out.push(`Grow marketing consent before activation — only ${pctS(p.consentRate)} can be synced`);
  if (!out.length) out.push("Monitor; test one tailored message against the default creative");
  return out.slice(0, 3);
}

// ───────────── LLM naming ─────────────

const SYSTEM = `You name and describe audience segments for a brand marketing team (Indian automotive / two-wheeler context).
The segments were found by k-means clustering or by analyst rules; the statistics below were computed in code.
Rules:
- Quote numbers exactly as given; never compute or invent new numbers.
- Names: 2–5 words, specific and memorable, grounded in the distinguishing features (e.g. "High-intent Bengaluru comparers"). No emojis, no quotes.
- description: 1–2 sentences on what defines the segment, citing 2–3 of the given numbers.
- who: one sentence describing the people in plain language.
- suggested_actions: 2–3 concrete marketing actions (channel, message or offer) that follow from the numbers.
- Do not claim causality. Do not mention k-means or z-scores.`;

function factsFor(c: ClusterForNaming) {
  return {
    index: c.index,
    ...profileFacts(c.profile),
    distinguishing_features: c.deviations.map((d) => ({ feature: d.label, detail: d.text, direction: d.z > 0 ? "above average" : "below average" })),
  };
}

function clean(x: unknown, fallback: Naming): Naming {
  const o = (x ?? {}) as Record<string, unknown>;
  const s = (v: unknown, max: number) => (typeof v === "string" && v.trim() ? v.trim().replace(/^["']|["']$/g, "").slice(0, max) : "");
  const actions = Array.isArray(o.suggested_actions) ? o.suggested_actions.map((a) => s(a, 200)).filter(Boolean).slice(0, 4) : [];
  return {
    name: s(o.name, 60) || fallback.name,
    description: s(o.description, 500) || fallback.description,
    who: s(o.who, 300) || fallback.who,
    suggested_actions: actions.length ? actions : fallback.suggested_actions,
  };
}

/** Name a set of clusters (or one rule segment). Always returns a naming for every input. */
export async function nameSegments(tenantId: string, items: ClusterForNaming[], context: { kind: "cluster" | "rule"; ruleText?: string }): Promise<{ names: Map<number, Naming>; meta: NamingMeta }> {
  const used = new Set<string>();
  const rules = new Map(items.map((c) => [c.index, ruleNaming(c, used)]));
  if (!items.length) return { names: rules, meta: { named_by: "rules" } };
  const prompt =
    (context.kind === "cluster"
      ? `Name each of these ${items.length} audience clusters. Names must be distinct from each other.\n`
      : `Describe this analyst-defined segment. Its rule: ${context.ruleText ?? "(n/a)"}\n`) +
    `Statistics (JSON):\n${JSON.stringify({ segments: items.map(factsFor) }, null, 1)}\n\n` +
    `Return JSON: {"segments":[{"index":<number>,"name":"…","description":"…","who":"…","suggested_actions":["…","…"]}]}`;
  try {
    const r = await runLLM({ tenantId, task: "segment_naming", system: SYSTEM, prompt, json: true, maxTokens: 2500 });
    const arr = ((r.json as { segments?: unknown[] })?.segments ?? []) as Record<string, unknown>[];
    const names = new Map<number, Naming>();
    const seen = new Set<string>();
    for (const c of items) {
      const hit = arr.find((a) => Number(a.index) === c.index);
      const n = clean(hit, rules.get(c.index)!);
      let name = n.name;
      let i = 2;
      while (seen.has(name.toLowerCase())) name = `${n.name} (${i++})`;
      seen.add(name.toLowerCase());
      names.set(c.index, { ...n, name });
    }
    const missing = items.filter((c) => !arr.some((a) => Number(a.index) === c.index)).length;
    return {
      names,
      meta: {
        named_by: "llm",
        provider: r.provider,
        model: r.model,
        tokensIn: r.tokensIn,
        tokensOut: r.tokensOut,
        costUsd: r.costUsd,
        ms: r.ms,
        note: missing ? `${missing} segment(s) missing from the model's answer used rule-based names` : undefined,
      },
    };
  } catch (e) {
    if (e instanceof LLMUnavailable) return { names: rules, meta: { named_by: "rules", note: `${e.message}. ${e.hint}` } };
    // Real failure: still usable (rule names), but surfaced, not swallowed.
    return { names: rules, meta: { named_by: "rules", error: `AI naming failed: ${(e as Error).message}` } };
  }
}

/** Rule-based narrative for the insight panel when /api/insight is unavailable (server copy). */
export function ruleSummary(p: Profile): string {
  const lines = [
    `${p.size.toLocaleString("en-IN")} visitors match (${pctS(p.share)} of ${p.total.toLocaleString("en-IN")}).`,
    `${p.consented.toLocaleString("en-IN")} have marketing consent; ${p.excludedNoConsent.toLocaleString("en-IN")} would be excluded from ad sync.`,
    `Conversion ${pctS(p.conversionRate)} vs ${pctS(p.overallConversionRate)} overall; engagement ${p.avgEngagement} vs ${p.overallEngagement}.`,
  ];
  const lift = [...p.regions, ...p.affinities].filter((d) => d.lift && d.lift >= 1.3 && d.share >= 0.1).sort((a, b) => (b.lift ?? 0) - (a.lift ?? 0))[0];
  if (lift) lines.push(`Over-indexes on ${lift.label}: ${pctS(lift.share)} vs ${pctS(lift.overallShare)} overall (${lift.lift}×).`);
  return lines.join(" ");
}
