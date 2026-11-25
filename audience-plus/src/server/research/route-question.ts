import "server-only";
import { tx } from "@/server/db";
import { runLLM, LLMUnavailable, type LLMResult } from "@/server/llm";
import { ASSESSMENTS, BY_KEY } from "@/server/assessments/registry";

/**
 * Deep Research planning: pick 1–3 assessments for a free-text question.
 * With a model key: a cheap model picks from the registry (validated against it).
 * Without one (or on any error): keyword routing. A place named in the question becomes a focus.
 */

const ALIASES: Record<string, string> = { bangalore: "Bengaluru", bombay: "Mumbai", madras: "Chennai", calcutta: "Kolkata", mysore: "Mysuru", gurgaon: "Gurugram", poona: "Pune" };
const FALLBACK = ["engagement_depth", "funnel_path", "channel_quality"];

export async function extractFocus(tenantId: string, question: string) {
  const places = await tx([tenantId], (q) =>
    q.q<{ city: string | null; region: string | null }>(
      `select distinct geo_city city, geo_region region from session_rollup where tenant_id = $1 and (geo_city is not null or geo_region is not null) limit 2000`,
      [tenantId],
    ),
  );
  const text = question.toLowerCase();
  const has = (name: string) => new RegExp(`\\b${name.toLowerCase().replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\b`).test(text);
  for (const [alias, city] of Object.entries(ALIASES)) if (has(alias) && places.some((p) => p.city === city)) return { city };
  const city = places.map((p) => p.city).find((c) => c && has(c));
  if (city) return { city };
  const region = places.map((p) => p.region).find((r) => r && has(r));
  if (region) return { region };
  return undefined;
}

export function keywordRoute(question: string, focus?: { city?: string; region?: string }) {
  const text = question.toLowerCase();
  const scored = ASSESSMENTS.map((a) => ({ key: a.key, s: a.keywords.reduce((s, k) => s + (text.includes(k) ? (k.includes(" ") ? 2 : 1) : 0), 0) }))
    .filter((x) => x.s > 0 && x.key !== "custom_cohort")
    .sort((a, b) => b.s - a.s);
  const keys = scored.map((x) => x.key);
  if (focus && !keys.includes("geo_quality")) keys.unshift("geo_quality");
  const out = [...new Set(keys)].slice(0, 3);
  return out.length ? out : FALLBACK;
}

export async function routeQuestion(tenantId: string, question: string): Promise<{ keys: string[]; focus?: { city?: string; region?: string }; reason: string; by: "llm" | "keywords"; llm?: LLMResult }> {
  const focus = await extractFocus(tenantId, question);
  const kw = keywordRoute(question, focus);
  try {
    const llm = await runLLM({
      tenantId,
      task: "stat_narration",
      json: true,
      maxTokens: 300,
      system: "You route an analytics question to the most relevant pre-built assessments. Choose 1 to 3 keys from the catalog that together best answer the question. Prefer fewer when one suffices. Never choose brand_uplift unless the question is about a campaign's effect or incrementality. Reply as JSON: {\"keys\": [\"...\"], \"reason\": \"one short sentence\"}.",
      prompt: `QUESTION: ${question}${focus ? `\nPLACE MENTIONED: ${focus.city ?? focus.region}` : ""}\n\nCATALOG (key — name: what it answers):\n${ASSESSMENTS.filter((a) => a.key !== "custom_cohort").map((a) => `${a.key} — ${a.name}: ${a.question}`).join("\n")}`,
    });
    const j = llm.json as { keys?: unknown; reason?: unknown } | undefined;
    const keys = Array.isArray(j?.keys) ? [...new Set(j!.keys.filter((k): k is string => typeof k === "string" && BY_KEY.has(k) && k !== "custom_cohort"))].slice(0, 3) : [];
    if (!keys.length) throw new Error("routing model picked no valid assessment");
    if (focus && !keys.includes("geo_quality") && keys.length < 3) keys.push("geo_quality");
    return { keys, focus, reason: typeof j?.reason === "string" ? j.reason.slice(0, 240) : "Chosen by the routing model.", by: "llm", llm };
  } catch (e) {
    const why = e instanceof LLMUnavailable ? "no model key" : `routing model failed: ${(e as Error).message}`;
    return { keys: kw, focus, reason: `Matched by keywords (${why}).`, by: "keywords" };
  }
}
