import "server-only";
import type { FactPack, Fact } from "@/lib/measure";
import type { Learning, Nurture } from "@/components/measure/segments/types";
import type { Scope } from "../period";
import { storedFit } from "./index";

/** The learnings that passed their gates, for the stored fit of this period (null when nothing is fitted). */
export async function learningsOf(s: Scope): Promise<{ fitted: boolean; learnings: Learning[]; gates: string; skipped: string[]; gaps: string[] }> {
  const st = await storedFit(s);
  const l = st?.result.learnings;
  return { fitted: !!st?.result.fitted, learnings: l?.learnings ?? [], gates: l?.gates.rule ?? "", skipped: l?.skipped ?? [], gaps: st ? st.result.gaps : ["Segments have not been fitted for this period yet."] };
}

/** The continuous nurture programme for the stored fit of this period. */
export async function nurtureProgramme(s: Scope): Promise<{ fitted: boolean; nurture: Nurture | null; gaps: string[] }> {
  const st = await storedFit(s);
  return { fitted: !!st?.result.fitted, nurture: st?.result.nurture ?? null, gaps: st ? st.result.gaps : ["Segments have not been fitted for this period yet."] };
}

const HORIZON: Record<string, "now" | "next" | "later"> = { risk: "now", opportunity: "next", win: "next", learning: "later" };

/**
 * The nurture facts the insight council reads: every figure behind a learning is a fact (`nur.*`), every learning is a
 * rule finding. Deterministic and rule-built — no model writes any of it.
 */
export async function nurtureFacts(s: Scope): Promise<FactPack> {
  const st = await storedFit(s);
  const l = st?.result.learnings?.learnings ?? [];
  const facts: Fact[] = [];
  const seen = new Set<string>();
  for (const x of l) for (const e of x.evidence) {
    if (seen.has(e.id) || !e.display || e.display === "—") continue;
    seen.add(e.id);
    facts.push({ id: e.id, label: e.label, display: e.display, value: e.value ?? null, basis: "observed", source: "GA4, segment model", group: "Audience learnings" });
  }
  const nur = st?.result.nurture;
  return {
    facts,
    rules: {
      headline: l.length ? "The audience splits into groups that behave differently enough to be nurtured differently." : "",
      findings: l.slice(0, 8).map((x) => ({ title: x.title, body: x.body, evidence: x.evidence.filter((e) => seen.has(e.id)).map((e) => e.id), kind: x.kind, confidence: x.confidence, action: x.action, horizon: HORIZON[x.kind] ?? "next" })),
    },
    allow: [...(st?.result.segments ?? []).flatMap((g) => [g.name, g.draft_name]), ...(nur?.cards ?? []).flatMap((c) => c.content.pages)],
    gaps: st ? [] : ["Segments have not been fitted for this period, so there are no audience learnings yet."],
  };
}
