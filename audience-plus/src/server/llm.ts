import "server-only";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import Anthropic from "@anthropic-ai/sdk";
import { tx } from "./db";
import { getCredential } from "./vault";

/**
 * LLM Orchestration (§6). Routes each TASK — not each user — to a model path:
 *   OpenRouter  → cheap, high-volume, low-stakes (naming, narration, clustering description)
 *   Anthropic   → reasoning-critical (lead scoring rationale, brand uplift, deep research)
 * Brand Uplift is pinned to the Anthropic path: cost settings can never silently downgrade it.
 *
 * Non-negotiable prompt rule: callers pass pre-aggregated rollup statistics only — never
 * raw event rows. assertNoRawEvents() enforces it on every call.
 */

export type Provider = "openrouter" | "anthropic";
export type TaskKey = "segment_naming" | "stat_narration" | "search_intent" | "lead_scoring" | "brand_uplift" | "deep_research";

export const TASKS: Record<TaskKey, { label: string; provider: Provider; model: string; why: string; lockedProvider?: Provider; effort?: "low" | "medium" | "high" }> = {
  segment_naming: { label: "Segment naming & description", provider: "openrouter", model: "meta-llama/llama-3.3-70b-instruct", why: "Cheap, high volume, low stakes" },
  stat_narration: { label: "Descriptive stat narration", provider: "openrouter", model: "google/gemini-2.5-flash-lite", why: "Very high call volume" },
  search_intent: { label: "Search-intent clustering interpretation", provider: "openrouter", model: "meta-llama/llama-3.3-70b-instruct", why: "Pattern description, not causal claims" },
  lead_scoring: { label: "Lead seriousness scoring + rationale", provider: "anthropic", model: "claude-opus-5", why: "Feeds a real business decision per lead", effort: "low" },
  brand_uplift: { label: "Brand Uplift study design & interpretation", provider: "anthropic", model: "claude-opus-5", why: "Causal reasoning — highest stakes for wrong confidence", lockedProvider: "anthropic", effort: "high" },
  deep_research: { label: "Deep Research multi-step synthesis", provider: "anthropic", model: "claude-opus-5", why: "Multi-step reasoning across internal + market data", effort: "medium" },
};

export const ANTHROPIC_MODELS = [
  { id: "claude-opus-5", label: "Claude Opus 5", inPerM: 5, outPerM: 25 },
  { id: "claude-sonnet-5", label: "Claude Sonnet 5", inPerM: 2, outPerM: 10 },
  { id: "claude-haiku-4-5", label: "Claude Haiku 4.5", inPerM: 1, outPerM: 5 },
  { id: "claude-fable-5-1", label: "Claude Fable 5.1", inPerM: 10, outPerM: 50 },
];

export class LLMUnavailable extends Error {
  constructor(public provider: Provider, message: string, public hint: string) {
    super(message);
  }
}

export type LLMResult = {
  text: string;
  json?: unknown;
  provider: Provider;
  model: string;
  tokensIn: number;
  tokensOut: number;
  costUsd: number | null;
  ms: number;
};

type Route = { provider: Provider; model: string; effort?: "low" | "medium" | "high" };

/** Resolve the model for a task: per-job override > tenant house default > built-in default. */
export async function resolveRoute(tenantId: string, task: TaskKey, override?: Partial<Route>): Promise<Route> {
  const def = TASKS[task];
  const settings = await tx([tenantId], (q) => q.one<{ settings: { llm?: { tasks?: Record<string, Partial<Route>> } } }>(`select settings from tenants where id = $1`, [tenantId]));
  const house = settings?.settings?.llm?.tasks?.[task] ?? {};
  let provider = override?.provider ?? house.provider ?? def.provider;
  let model = override?.model ?? house.model ?? def.model;
  if (def.lockedProvider && provider !== def.lockedProvider) {
    provider = def.lockedProvider;
    model = house.provider === def.lockedProvider && house.model ? house.model : def.model;
  }
  if (provider === "anthropic" && !model.startsWith("claude")) model = def.provider === "anthropic" ? def.model : "claude-opus-5";
  if (provider === "openrouter" && model.startsWith("claude-")) model = `anthropic/${model}`;
  return { provider, model, effort: def.effort };
}

/** Key lookup order: tenant vault → shared ~/.config/fourdm/connectors.json → environment. */
export async function providerKey(tenantId: string, provider: Provider): Promise<string | null> {
  const cred = await tx([tenantId], (q) => getCredential(q, tenantId, provider)).catch(() => null);
  if (cred?.secret?.api_key) return cred.secret.api_key;
  try {
    const shared = JSON.parse(fs.readFileSync(path.join(os.homedir(), ".config/fourdm/connectors.json"), "utf8"));
    const v = provider === "openrouter" ? shared.openrouter_key : shared.anthropic_key;
    if (typeof v === "string" && v.trim()) return v.trim();
  } catch {}
  const env = provider === "openrouter" ? process.env.OPENROUTER_API_KEY : process.env.ANTHROPIC_API_KEY;
  return env?.trim() || null;
}

export function assertNoRawEvents(payload: string) {
  // Raw event rows carry event_id + session_id pairs; rollups never do.
  if (/"event_id"\s*:/.test(payload) && /"session_id"\s*:/.test(payload)) {
    throw new Error("LLM prompt rejected: contains raw event rows. Pass EventRollup statistics only.");
  }
}

export async function runLLM(opts: {
  tenantId: string;
  task: TaskKey;
  system: string;
  prompt: string;
  json?: boolean;
  override?: Partial<Route>;
  maxTokens?: number;
}): Promise<LLMResult> {
  assertNoRawEvents(opts.prompt);
  const route = await resolveRoute(opts.tenantId, opts.task, opts.override);
  const key = await providerKey(opts.tenantId, route.provider);
  if (!key) {
    throw new LLMUnavailable(
      route.provider,
      `No ${route.provider === "anthropic" ? "Anthropic" : "OpenRouter"} API key configured`,
      `Add it in Settings → Credentials. Until then this task uses rule-based narration from the same rollups.`,
    );
  }
  const t0 = Date.now();
  const system = opts.json ? `${opts.system}\n\nRespond with a single JSON object only — no prose before or after it, no code fences.` : opts.system;
  if (route.provider === "anthropic") return callAnthropic(key, route, system, opts.prompt, opts.maxTokens ?? 8000, !!opts.json, t0);
  return callOpenRouter(key, route, system, opts.prompt, opts.maxTokens ?? 2000, !!opts.json, t0);
}

async function callAnthropic(key: string, route: Route, system: string, prompt: string, maxTokens: number, json: boolean, t0: number): Promise<LLMResult> {
  const client = new Anthropic({ apiKey: key, maxRetries: 2, timeout: 180_000 });
  const withFallback = route.model === "claude-opus-5" || route.model.startsWith("claude-fable");
  let msg: Anthropic.Beta.Messages.BetaMessage;
  try {
    msg = await client.beta.messages.create({
      model: route.model,
      max_tokens: maxTokens,
      system,
      messages: [{ role: "user", content: prompt }],
      ...(route.effort && !route.model.startsWith("claude-haiku") ? { output_config: { effort: route.effort } } : {}),
      ...(withFallback ? { betas: ["server-side-fallback-2026-07-01"], fallbacks: "default" as const } : {}),
    });
  } catch (e) {
    if (e instanceof Anthropic.AuthenticationError) throw new LLMUnavailable("anthropic", "Anthropic rejected the API key", "Re-enter the key in Settings → Credentials and run Test connection.");
    if (e instanceof Anthropic.NotFoundError) throw new Error(`Anthropic model "${route.model}" not found — pick another in Settings → Models.`);
    if (e instanceof Anthropic.RateLimitError) throw new Error("Anthropic rate limit reached — try again in a minute.");
    if (e instanceof Anthropic.APIConnectionError) throw new Error("Couldn't reach api.anthropic.com — check the network.");
    throw e;
  }
  if (msg.stop_reason === "refusal") throw new Error("The model declined this request (safety policy). Rephrase the question or pick another model.");
  const text = msg.content.map((b) => (b.type === "text" ? b.text : "")).join("").trim();
  const price = ANTHROPIC_MODELS.find((m) => m.id === msg.model) ?? ANTHROPIC_MODELS.find((m) => m.id === route.model);
  const tin = msg.usage.input_tokens + (msg.usage.cache_read_input_tokens ?? 0) + (msg.usage.cache_creation_input_tokens ?? 0);
  const tout = msg.usage.output_tokens;
  return {
    text,
    json: json ? parseJson(text) : undefined,
    provider: "anthropic",
    model: msg.model,
    tokensIn: tin,
    tokensOut: tout,
    costUsd: price ? (tin * price.inPerM + tout * price.outPerM) / 1e6 : null,
    ms: Date.now() - t0,
  };
}

async function callOpenRouter(key: string, route: Route, system: string, prompt: string, maxTokens: number, json: boolean, t0: number): Promise<LLMResult> {
  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), 90_000);
  let res: Response;
  try {
    res = await fetch("https://openrouter.ai/api/v1/chat/completions", {
      method: "POST",
      signal: ac.signal,
      headers: { authorization: `Bearer ${key}`, "content-type": "application/json", "x-title": "Audience+" },
      body: JSON.stringify({
        model: route.model,
        max_tokens: maxTokens,
        messages: [{ role: "system", content: system }, { role: "user", content: prompt }],
        ...(json ? { response_format: { type: "json_object" } } : {}),
        usage: { include: true },
      }),
    });
  } catch (e) {
    throw new Error((e as Error).name === "AbortError" ? "OpenRouter timed out after 90s" : "Couldn't reach openrouter.ai — check the network.");
  } finally {
    clearTimeout(timer);
  }
  const body = (await res.json().catch(() => ({}))) as {
    error?: { message?: string };
    choices?: { message?: { content?: string } }[];
    model?: string;
    usage?: { prompt_tokens?: number; completion_tokens?: number; cost?: number };
  };
  if (res.status === 401) throw new LLMUnavailable("openrouter", "OpenRouter rejected the API key", "Re-enter the key in Settings → Credentials and run Test connection.");
  if (!res.ok || body.error) throw new Error(`OpenRouter ${res.status}: ${body.error?.message ?? "request failed"}${res.status === 404 || res.status === 400 ? ` (model "${route.model}")` : ""}`);
  const text = body.choices?.[0]?.message?.content?.trim() ?? "";
  return {
    text,
    json: json ? parseJson(text) : undefined,
    provider: "openrouter",
    model: body.model ?? route.model,
    tokensIn: body.usage?.prompt_tokens ?? 0,
    tokensOut: body.usage?.completion_tokens ?? 0,
    costUsd: typeof body.usage?.cost === "number" ? body.usage.cost : null,
    ms: Date.now() - t0,
  };
}

export function parseJson(text: string): unknown {
  const t = text.replace(/^```(?:json)?\s*/i, "").replace(/```\s*$/, "").trim();
  try {
    return JSON.parse(t);
  } catch {
    const s = t.indexOf("{");
    const e = t.lastIndexOf("}");
    if (s >= 0 && e > s) {
      try {
        return JSON.parse(t.slice(s, e + 1));
      } catch {}
    }
    throw new Error("The model returned malformed JSON");
  }
}

// ── OpenRouter catalog for the model picker (public endpoint, cached 1h) ──
type ORModel = { id: string; name: string; context_length?: number; pricing?: { prompt?: string; completion?: string } };
let catalog: { at: number; models: ORModel[] } | null = null;
export async function openRouterCatalog(): Promise<{ id: string; name: string; context: number | null; inPerM: number | null; outPerM: number | null }[]> {
  if (!catalog || Date.now() - catalog.at > 3600_000) {
    const res = await fetch("https://openrouter.ai/api/v1/models", { signal: AbortSignal.timeout(15000) });
    if (!res.ok) throw new Error(`OpenRouter catalog ${res.status}`);
    const j = (await res.json()) as { data: ORModel[] };
    catalog = { at: Date.now(), models: j.data };
  }
  return catalog.models
    .map((m) => ({
      id: m.id,
      name: m.name,
      context: m.context_length ?? null,
      inPerM: m.pricing?.prompt ? Number(m.pricing.prompt) * 1e6 : null,
      outPerM: m.pricing?.completion ? Number(m.pricing.completion) * 1e6 : null,
    }))
    .sort((a, b) => a.id.localeCompare(b.id));
}
