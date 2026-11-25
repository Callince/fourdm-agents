import "server-only";
import { runLLM, LLMUnavailable } from "@/server/llm";
import { lexiconScore, scrub } from "./lexicon";
import type { Label } from "./types";

/**
 * Label short public texts positive / neutral / negative.
 * The model returns LABELS ONLY (one per text, in order) — it never counts or computes anything; all
 * aggregation happens in code. No key → deterministic lexicon (English + Hinglish). A malformed or failed
 * batch falls back to the lexicon for that batch and the error is reported, never swallowed.
 */

const SYSTEM = `You label the sentiment of short public texts (news snippets, reviews, social posts) about a vehicle brand in India. Texts may be English, Hindi or Hinglish.
For each numbered text return exactly one label: "positive", "neutral" or "negative" — the text's attitude toward the brand or its products.
Do not count, score, summarise or add numbers. Return {"labels": [...]} with exactly one label per text, in the same order.`;

const BATCH = 40;
const LABELS = new Set(["positive", "neutral", "negative"]);

export type ScoreResult = {
  labels: Label[];
  by: "llm" | "lexicon" | "mixed";
  llm: { provider: string; model: string; costUsd: number; tokensIn: number; tokensOut: number; ms: number; batches: number } | null;
  errors: string[];
  unavailable?: string;
};

export async function scoreTexts(tenantId: string, texts: string[], o: { useLLM?: boolean } = {}): Promise<ScoreResult> {
  const labels: Label[] = new Array(texts.length);
  const errors: string[] = [];
  let llmN = 0, lexN = 0;
  let meta = null as ScoreResult["llm"];
  let unavailable: string | undefined;
  for (let s = 0; s < texts.length; s += BATCH) {
    const chunk = texts.slice(s, s + BATCH);
    let done = false;
    if (o.useLLM !== false && !unavailable) {
      try {
        const prompt = chunk.map((t, i) => `${i + 1}. ${scrub(t, 300).replace(/\n/g, " ")}`).join("\n");
        const r = await runLLM({ tenantId, task: "stat_narration", system: SYSTEM, prompt: `TEXTS:\n${prompt}\n\nReturn {"labels": [${chunk.length} labels]}.`, json: true, maxTokens: 20 + chunk.length * 8 });
        const got = (r.json as { labels?: unknown })?.labels;
        if (!Array.isArray(got) || got.length !== chunk.length || !got.every((l) => LABELS.has(String(l).toLowerCase()))) throw new Error(`The model returned ${Array.isArray(got) ? got.length : "no"} labels for ${chunk.length} texts`);
        got.forEach((l, i) => (labels[s + i] = String(l).toLowerCase() as Label));
        llmN += chunk.length;
        const prev = meta as ScoreResult["llm"];
        meta = { provider: r.provider, model: r.model, costUsd: (prev?.costUsd ?? 0) + (r.costUsd ?? 0), tokensIn: (prev?.tokensIn ?? 0) + r.tokensIn, tokensOut: (prev?.tokensOut ?? 0) + r.tokensOut, ms: (prev?.ms ?? 0) + r.ms, batches: (prev?.batches ?? 0) + 1 };
        done = true;
      } catch (e) {
        if (e instanceof LLMUnavailable) unavailable = `${e.message}. ${e.hint}`;
        else errors.push((e as Error).message);
      }
    }
    if (!done) {
      chunk.forEach((t, i) => (labels[s + i] = lexiconScore(t).label));
      lexN += chunk.length;
    }
  }
  return { labels, by: llmN && lexN ? "mixed" : llmN ? "llm" : "lexicon", llm: meta, errors, ...(unavailable ? { unavailable } : {}) };
}
