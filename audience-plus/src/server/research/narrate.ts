import "server-only";
import { runLLM, LLMUnavailable, type LLMResult, type TaskKey } from "@/server/llm";
import type { AssessmentResult, Confidence, Fact } from "@/server/assessments/types";
import { minConf, showValue } from "@/server/assessments/helpers";

/**
 * Narration. The model receives ONLY the facts table (plus caveats and the code-computed
 * confidence) and is told to interpret, quote and cite — never compute.
 */

const BASE_SYSTEM = `You are a senior audience-research analyst inside Audience+, a first-party analytics platform. You write for marketing and sales leaders who will act on what you say.

You are given a FACTS table that the platform computed in code from aggregated rollups. Your job is to interpret it — you do not have, and must not imagine, any other data.

Hard rules:
1. Every number you write must be copied exactly as it appears in the FACTS table (you may drop trailing zeros or round to fewer decimals). Never add, subtract, divide, average, convert or otherwise compute a new number. If a comparison needs a number that is not in the table, describe it in words ("roughly double", "a few points lower") without a figure.
2. Cite fact ids inline in square brackets immediately after the claim they support, e.g. "sessions converted at 7.6% [F3]". Every sentence that states a number needs at least one citation. Never cite an id that is not in the table.
3. Never invent causes, events, competitors, campaigns or context that are not in the facts. Distinguish association from causation: descriptive differences are "associated with", not "caused by".
4. Be direct and specific. Lead with the answer. No filler, no hedging boilerplate, no apologies.
5. Output GitHub-flavoured markdown only (no HTML, no tables, no code fences), at most ~380 words, structured exactly as:
   - A 2–3 sentence opening paragraph that answers the question.
   - "### What the data shows" — 3–6 bullets, each with citations.
   - "### What it means" — 2–4 bullets of interpretation and recommended actions.
   - "### Confidence" — one line starting "Confidence: low", "Confidence: medium" or "Confidence: high", then why. You may lower the code-computed confidence you are given, never raise it.
   - "### What would strengthen this read" — 2–4 bullets.`;

const UPLIFT_SYSTEM = `${BASE_SYSTEM}

This is a Brand Uplift study: a causal question answered with observational data. It is the output most easily oversold, so these rules override any instinct to sound decisive:
A. Never state or imply that the campaign caused, drove, generated, delivered, boosted or increased anything unless BOTH the geo-holdout DiD 95% CI excludes zero AND the placebo test passed — and even then, write "consistent with an uplift of about X [F#] under the parallel-trends assumption", never a bare causal claim.
B. If the DiD 95% CI includes zero, say plainly that the study cannot distinguish the campaign's effect from zero, whatever the point estimate.
C. Explain what each design can and cannot support: the geo-holdout DiD is quasi-experimental; the before/after read has no control; the exposed-vs-unexposed split is self-selected and must never be presented as the campaign's effect.
D. Add a section "### Threats to validity" (before "### Confidence") listing at least four specific threats that apply here (e.g., non-random region assignment, spillover into holdout regions, region-specific shocks during the window, parallel-trends violations, form submissions not being sales, correlated sessions).
E. In "### What would strengthen this read", help design a better comparison: randomised matched region pairs, a pre-registered window and metric, longer pre-period, sales-level outcomes.
F. Report uncertainty with the CI facts every time you mention an estimate.`;

const DEEP_SYSTEM = `${BASE_SYSTEM}

This is a Deep Research question. The facts come from several assessments (named in their labels' section headers). Synthesize ONE answer to the user's question across them: connect the evidence, say which parts of the question the data answers and which it cannot, and flag where assessments point in different directions. Do not summarise each assessment in turn.`;

export function systemFor(task: TaskKey, deep: boolean) {
  if (task === "brand_uplift") return UPLIFT_SYSTEM;
  return deep ? DEEP_SYSTEM : BASE_SYSTEM;
}

export function factsTable(facts: Fact[]) {
  return facts.map((f) => `${f.id} | ${f.label.replace(/\|/g, "/")} | ${showValue(f.value, f.unit)} | ${f.source}`).join("\n");
}

export function buildPrompt(o: { question: string; title: string; method: string; period: string; confidence: Confidence; facts: Fact[]; caveats: string[] }) {
  return `QUESTION: ${o.question}
ANALYSIS: ${o.title}
METHOD (already applied in code): ${o.method}
PERIOD: ${o.period}
CODE-COMPUTED CONFIDENCE: ${o.confidence} (you may lower it, never raise it)

FACTS (id | label | value | source):
${factsTable(o.facts)}

KNOWN CAVEATS:
${o.caveats.map((c) => `- ${c}`).join("\n") || "- none"}

Write the analysis now. Quote numbers exactly as in FACTS and cite [F#] ids inline.`;
}

export function parseConfidence(text: string): Confidence | null {
  const m = /confidence:\s*\**\s*(low|medium|high)/i.exec(text);
  return m ? (m[1].toLowerCase() as Confidence) : null;
}

export type Narration = {
  narrative: string;
  narratedBy: "llm" | "rules";
  confidence: Confidence;
  llm?: LLMResult;
  llmError?: string;
  unavailable?: { message: string; hint: string };
};

export async function narrate(o: {
  tenantId: string;
  task: TaskKey;
  deep: boolean;
  question: string;
  title: string;
  method: string;
  period: string;
  result: AssessmentResult;
  rules: () => string;
  override?: { provider: "openrouter" | "anthropic"; model: string };
}): Promise<Narration> {
  const prompt = buildPrompt({ question: o.question, title: o.title, method: o.method, period: o.period, confidence: o.result.confidence, facts: o.result.facts, caveats: o.result.caveats });
  try {
    const llm = await runLLM({ tenantId: o.tenantId, task: o.task, system: systemFor(o.task, o.deep), prompt, override: o.override, maxTokens: o.task === "brand_uplift" || o.deep ? 6000 : 1800 });
    const text = llm.text.replace(/^```(?:markdown|md)?\s*/i, "").replace(/```\s*$/, "").trim();
    if (!text) throw new Error("The model returned an empty answer");
    const stated = parseConfidence(text);
    return { narrative: text, narratedBy: "llm", confidence: stated ? minConf(stated, o.result.confidence) : o.result.confidence, llm };
  } catch (e) {
    if (e instanceof LLMUnavailable) return { narrative: o.rules(), narratedBy: "rules", confidence: o.result.confidence, unavailable: { message: e.message, hint: e.hint } };
    // A real failure: keep the job useful with the rule-based read, but surface the error.
    return { narrative: o.rules(), narratedBy: "rules", confidence: o.result.confidence, llmError: (e as Error).message };
  }
}

const CONF_WHY: Record<Confidence, string> = {
  high: "large samples and consistent signals; the estimates are stable to a point or two.",
  medium: "enough data for the direction of the findings, but individual rates could move by several points.",
  low: "small samples or wide intervals — treat the findings as hypotheses to test, not conclusions.",
};

/** Deterministic narrative from code-written highlights (same [F#] citations). */
export function rulesNarrative(o: { title: string; result: AssessmentResult; sections?: { name: string; highlights: string[] }[]; question?: string }) {
  const r = o.result;
  const out: string[] = [];
  if (o.sections?.length) {
    out.push(o.question ? `This read combines ${o.sections.length} assessments to answer: *${o.question}*` : `Summary across ${o.sections.length} assessments.`);
    for (const s of o.sections) {
      out.push(`### ${s.name}`);
      out.push(...s.highlights.map((h) => `- ${h}`));
    }
  } else {
    const [lead, ...rest] = r.highlights;
    out.push(lead ?? `No findings could be computed for ${o.title} in this period.`);
    if (rest.length) {
      out.push("### What the data shows");
      out.push(...rest.map((h) => `- ${h}`));
    }
  }
  if (r.caveats.length) {
    out.push("### Caveats");
    out.push(...r.caveats.slice(0, 5).map((c) => `- ${c}`));
  }
  out.push("### Confidence");
  out.push(`Confidence: ${r.confidence} — ${CONF_WHY[r.confidence]}`);
  if (r.next.length) {
    out.push("### What would strengthen this read");
    out.push(...[...new Set(r.next)].slice(0, 4).map((n) => `- ${n}`));
  }
  return out.join("\n\n");
}

/** Short narration for the Audience Explorer insight panel. */
export async function narrateInsight(tenantId: string, title: string, facts: Fact[]) {
  const rules = () => {
    const lines = facts.slice(0, 6).map((f) => `${f.label}: ${showValue(f.value, f.unit)} [${f.id}]`);
    return `**${title}.** ${lines.join(" · ")}.`;
  };
  try {
    const llm = await runLLM({
      tenantId,
      task: "stat_narration",
      system: `${BASE_SYSTEM.split("Hard rules:")[0]}Hard rules: quote numbers exactly as in FACTS, never compute new ones, cite [F#] inline after each number, no causal claims. Output 2–3 plain sentences of markdown (max 80 words), no headings, no lists.`,
      prompt: `PANEL: ${title}\n\nFACTS (id | label | value | source):\n${factsTable(facts)}\n\nWrite the insight.`,
      maxTokens: 400,
    });
    return { text: llm.text.trim(), narratedBy: "llm" as const, provider: llm.provider, model: llm.model, costUsd: llm.costUsd, ms: llm.ms };
  } catch (e) {
    if (e instanceof LLMUnavailable) return { text: rules(), narratedBy: "rules" as const, hint: e.hint };
    return { text: rules(), narratedBy: "rules" as const, error: (e as Error).message };
  }
}
