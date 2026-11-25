import "server-only";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import Anthropic from "@anthropic-ai/sdk";
import { sys, tx } from "./db";
import { getCredential } from "./vault";
import { modelFailed, modelWorked, peersOf, withoutResting } from "./llm-peers";
import { steadyFetch } from "./steady";

/**
 * LLM orchestration. Every TASK has a house route:
 *   OpenRouter → brief-document reading, medium suggestions, brand, competitors, budget,
 *                platform algorithms, cost benchmarks, first-party funnel narration
 *   Anthropic  → past-campaign analysis, objective assessment, campaign architecture
 * Routes are editable per brand in Settings → Models (tenants.settings.llm.tasks).
 *
 * Cost rule: numbers are computed in Python/pandas first; the model only ever receives
 * the aggregated result, never raw rows. assertNoRawRows() enforces a size ceiling.
 *
 * Fallback rule: if the OpenRouter key is missing but an Anthropic key exists, an OpenRouter
 * task runs on Anthropic instead and the result says so (fallback: true). With no key at all
 * the caller gets LLMUnavailable and must produce its code-computed ("rules") document.
 *
 * Failure rule: one bad reply never fails a step. Every call climbs a ladder — the task's model, the
 * same model again with twice the output room, then a model from the other lab — and a reply is read
 * with readJson(), which recovers JSON wrapped in prose, with raw line breaks, or cut off mid-way.
 */

export type Provider = "openrouter" | "anthropic";
export type Effort = "low" | "medium" | "high" | "xhigh" | "max";
export type TaskKey =
  | "doc_analysis" | "medium_suggest" | "brand" | "past" | "objective" | "competitors"
  | "budget" | "algorithms" | "benchmarks" | "architect" | "firstparty" | "leads_explain"
  | "aiq_plan" | "aiq_answer" | "aiq_verify"
  | "flow_design" | "flow_audit" | "flow_ideas" | "flow_live" | "flow_report";

type TaskDef = { label: string; provider: Provider; model: string; why: string; effort?: Effort; maxTokens: number };

export const TASKS: Record<TaskKey, TaskDef> = {
  doc_analysis: { label: "Uploaded brief documents", provider: "openrouter", model: "google/gemini-4-hydrogen", why: "Long-context reading of the uploaded brief", maxTokens: 3000 },
  medium_suggest: { label: "Medium & placement suggestions", provider: "openrouter", model: "google/gemini-4-hydrogen", why: "Broad platform knowledge, runs once per brief", maxTokens: 6000 },
  brand: { label: "Brand & category understanding", provider: "openrouter", model: "deepseek/deepseek-v4-pro-0813", why: "Reads crawled site facts; cheap input tokens", maxTokens: 5000 },
  past: { label: "Past campaign analysis", provider: "anthropic", model: "claude-opus-5-5", why: "Judgement over pandas-computed metrics: what to keep, drop and why", effort: "medium", maxTokens: 8000 },
  objective: { label: "Objective assessment", provider: "anthropic", model: "claude-opus-5-5", why: "Sets the brain of the whole plan", effort: "medium", maxTokens: 6000 },
  competitors: { label: "Competitor intelligence", provider: "openrouter", model: "google/gemini-4-hydrogen", why: "Summarises observed ads and estimates", maxTokens: 6000 },
  budget: { label: "Budget analysis", provider: "openrouter", model: "deepseek/deepseek-v4-pro-0813", why: "Explains a code-computed allocation", maxTokens: 5000 },
  algorithms: { label: "Platform algorithm expert", provider: "openrouter", model: "google/gemini-4-carbon", why: "Deep platform mechanics per chosen medium", maxTokens: 8000 },
  benchmarks: { label: "Cost benchmarks & optimisation", provider: "openrouter", model: "qwen/qwen3.8-max-0902", why: "Reconciles own, competitor and seasonal cost signals", maxTokens: 6000 },
  architect: { label: "Campaign architect", provider: "anthropic", model: "claude-opus-5-5", why: "The plan itself — every line item, audience, KPI and narrative", effort: "high", maxTokens: 32000 },
  firstparty: { label: "First-party funnel analyst", provider: "openrouter", model: "openai/gpt-5.6-luna", why: "Runs every hour during the campaign — must be cheap", maxTokens: 2500 },
  aiq_plan: { label: "AIQ · question planner", provider: "openrouter", model: "google/gemini-4-hydrogen", why: "Reads the question and decides what to look up, compute, predict or read live — fast and cheap", maxTokens: 1500 },
  aiq_answer: { label: "AIQ · strategist answer", provider: "anthropic", model: "claude-opus-5-5", why: "The reasoning itself: why, how, what to do — on the retrieved evidence and computed figures", effort: "high", maxTokens: 9000 },
  aiq_verify: { label: "AIQ · independent check", provider: "openrouter", model: "google/gemini-4-carbon", why: "A second model from another lab checks every claim against the evidence before the answer is shown", maxTokens: 3000 },
  flow_design: { label: "Audience flow · journey design", provider: "anthropic", model: "claude-opus-5-5", why: "Designs the on-site journey each audience segment needs — judgement about people, intent and friction", effort: "high", maxTokens: 12000 },
  flow_audit: { label: "Audience flow · page review", provider: "openrouter", model: "google/gemini-4-hydrogen", why: "Long-context reading of every walked page against what each segment needs", maxTokens: 6000 },
  flow_ideas: { label: "Audience flow · quick-build ideas", provider: "openrouter", model: "google/gemini-4-carbon", why: "Generates page-level builds from the measured deviations — breadth before the decision", maxTokens: 5000 },
  flow_live: { label: "Audience flow · live decisions", provider: "anthropic", model: "claude-opus-5-5", why: "Reads the deviations, weighs the candidate builds and decides what to do this week", effort: "medium", maxTokens: 7000 },
  flow_report: { label: "Audience flow · report writing", provider: "anthropic", model: "claude-opus-5-5", why: "Turns the findings into a summary and an ordered action plan a client team can act on — accuracy over speed", effort: "medium", maxTokens: 8000 },
  leads_explain: { label: "Lead model explanation", provider: "openrouter", model: "openai/gpt-5.6-luna", why: "Plain-language reading of model metrics", maxTokens: 1500 },
};

export const ANTHROPIC_MODELS = [
  { id: "claude-opus-5-5", label: "Claude Opus 5.5", inPerM: 4, outPerM: 20 },
  { id: "claude-sonnet-5-5", label: "Claude Sonnet 5.5", inPerM: 2, outPerM: 10 },
  { id: "claude-haiku-5-5", label: "Claude Haiku 5.5", inPerM: 0.1, outPerM: 0.5 },
  { id: "claude-fable-5-2", label: "Claude Fable 5.2", inPerM: 8, outPerM: 40 },
];
/** Model an OpenRouter task borrows when only an Anthropic key is configured. */
const FALLBACK_ANTHROPIC = "claude-opus-5-5";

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
  fallback?: boolean;
  /** How many attempts the call took (1 = first try). */
  attempts?: number;
  /** The reply needed cleaning, or was cut off and closed at its last complete item. */
  repaired?: boolean;
};

type Route = { provider: Provider; model: string; effort?: Effort; maxTokens: number; fallback?: boolean };

export async function resolveRoute(tenantId: string, task: TaskKey, override?: Partial<Route>): Promise<Route> {
  const def = TASKS[task];
  const settings = await tx([tenantId], (q) => q.one<{ settings: { llm?: { tasks?: Record<string, Partial<Route>> } } }>(`select settings from tenants where id = $1`, [tenantId]));
  const house = settings?.settings?.llm?.tasks?.[task] ?? {};
  const provider = override?.provider ?? house.provider ?? def.provider;
  let model = override?.model ?? house.model ?? (provider === def.provider ? def.model : provider === "anthropic" ? FALLBACK_ANTHROPIC : def.model);
  if (provider === "anthropic" && !model.startsWith("claude")) model = FALLBACK_ANTHROPIC;
  if (provider === "openrouter" && model.startsWith("claude-")) model = `anthropic/${model.replace(/-(\d)-(\d)$/, "-$1.$2")}`;
  return { provider, model, effort: house.effort ?? def.effort ?? "medium", maxTokens: override?.maxTokens ?? def.maxTokens };
}

/**
 * Keys are pasted from emails, dashboards and curl examples, so they arrive with quotes, a trailing
 * " -", "Bearer ", a whole URL, or a line break. Reduce whatever was pasted to the key itself.
 */
export function cleanKey(kind: "openrouter" | "anthropic" | "apify" | "windsor", raw: string | null | undefined): string {
  let v = String(raw ?? "").replace(/[​-‍﻿ ]/g, " ").trim();
  const pattern = kind === "openrouter" ? /sk-or-(?:v\d+-)?[A-Za-z0-9]{20,}/ : kind === "anthropic" ? /sk-ant-[A-Za-z0-9_-]{20,}/ : kind === "apify" ? /apify_(?:api|proxy)_[A-Za-z0-9]{20,}/ : null;
  const m = pattern ? v.match(pattern) : null;
  if (m) return m[0];
  v = v.replace(/^(?:authorization:\s*)?bearer\s+/i, "").replace(/^.*[?&](?:token|api_key|apikey|key)=([^&\s]+).*$/i, "$1");
  v = v.replace(/^["'`]+|["'`,;]+$/g, "").trim();
  return v.split(/\s+/)[0] ?? "";
}

function sharedStore(): Record<string, unknown> {
  try {
    return JSON.parse(fs.readFileSync(path.join(os.homedir(), ".config/fourdm/connectors.json"), "utf8"));
  } catch {
    return {};
  }
}

/**
 * Keys belong to the workspace, not to one brand: a key saved while working on any brand serves every
 * brand of the same agency. The brand's own key wins when it has one; otherwise the most recently saved
 * key of that kind in the workspace is used.
 */
export async function workspaceCredential(tenantId: string, kind: string): Promise<{ secret: Record<string, string>; brand: string; own: boolean } | null> {
  const has = (s: unknown) => !!s && typeof s === "object" && Object.values(s as Record<string, unknown>).some((v) => typeof v === "string" && v.trim());
  const own = await tx([tenantId], (q) => getCredential(q, tenantId, kind)).catch(() => null);
  if (has(own?.secret)) return { secret: own!.secret as Record<string, string>, brand: "", own: true };
  const others = await sys<{ id: string; name: string }>(
    `select t.id, t.name from credentials c join tenants t on t.id = c.tenant_id
      where c.kind = $2 and t.id <> $1 and t.agency_id = (select agency_id from tenants where id = $1) order by c.updated_at desc`, [tenantId, kind]).catch(() => []);
  for (const o of others) {
    const c = await tx([o.id], (q) => getCredential(q, o.id, kind)).catch(() => null);
    if (has(c?.secret)) return { secret: c!.secret as Record<string, string>, brand: o.name, own: false };
  }
  return null;
}

/** Key lookup order: brand vault → another brand of the same workspace → shared ~/.config/fourdm/connectors.json → environment. */
export async function providerKey(tenantId: string, provider: Provider): Promise<string | null> {
  const cred = await workspaceCredential(tenantId, provider);
  if (cred?.secret?.api_key) return cleanKey(provider, cred.secret.api_key) || null;
  const shared = sharedStore();
  const v = provider === "openrouter" ? shared.openrouter_key : shared.anthropic_key;
  if (typeof v === "string" && v.trim()) return cleanKey(provider, v) || null;
  const env = provider === "openrouter" ? process.env.OPENROUTER_API_KEY : process.env.ANTHROPIC_API_KEY;
  return cleanKey(provider, env) || null;
}

/** Other shared keys (apify_token, windsor_api_key…): brand vault kind → shared store → env. */
export async function serviceKey(tenantId: string, kind: "apify" | "windsor"): Promise<string | null> {
  const cred = await workspaceCredential(tenantId, kind);
  const own = cred?.secret?.api_token ?? cred?.secret?.api_key;
  if (own) return cleanKey(kind, own) || null;
  const shared = sharedStore();
  const v = kind === "apify" ? shared.apify_token : shared.windsor_api_key;
  if (typeof v === "string" && v.trim()) return cleanKey(kind, v) || null;
  return cleanKey(kind, kind === "apify" ? process.env.APIFY_TOKEN : process.env.WINDSOR_API_KEY) || null;
}

export async function llmStatus(tenantId: string) {
  const [or, an] = await Promise.all([providerKey(tenantId, "openrouter"), providerKey(tenantId, "anthropic")]);
  return { off: process.env.PCM_LLM === "off", openrouter: !!or, anthropic: !!an };
}

export function assertNoRawRows(payload: string) {
  if (payload.length > 400_000) throw new Error("LLM prompt rejected: over 400k characters. Aggregate in Python first — never send raw rows.");
}

type Raw = Omit<LLMResult, "json"> & { truncated: boolean };
type Step = { route: Route; key: string };
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
/** A failure after which the same model is not worth a second try (timed out, declined, not found, bad request). */
class Skip extends Error {}
/** A second model inside OpenRouter, for workspaces with no Anthropic key. */
const OR_STANDIN = "anthropic/claude-sonnet-5.5";
/** Reasoning models count their thinking against max_tokens; this room keeps the answer from being cut off. */
const OR_REASONING_ROOM = 4000;
const dotted = (m: string) => `anthropic/${m.replace(/-(\d)-(\d)$/, "-$1.$2")}`;
const RETRY_NOTE = "\n\nA previous reply could not be read. Reply with ONE complete, valid JSON object and nothing else: double-quoted keys and strings, quotes inside a string escaped, every string on one line, no trailing commas, no comments. Keep lists short enough to finish the object.";

/**
 * The attempts one model call may take, in order:
 *   1. the task's own model
 *   2. the same model again with twice the output room and a stricter format reminder
 *   3. for an OpenRouter model: the two models closest to it in class in OpenRouter's catalogue (llm-peers.ts)
 *   4. a model from the other lab (or, with one key only, a different model on the same key)
 * A model that is resting after repeated failures is left out, so later calls go straight to its stand-in.
 */
const PEERS_SLOT = "(closest models in the catalogue)";
async function ladder(tenantId: string, route: Route, key: string): Promise<Step[]> {
  const roomy = { ...route, maxTokens: Math.min(route.maxTokens * 2, 64000) };
  const steps: Step[] = [{ route, key }, { route: roomy, key }];
  // A placeholder: the stand-ins are only looked up if the call gets this far, so a call that works first time
  // never waits for the catalogue.
  if (route.provider === "openrouter" && !route.fallback) steps.push({ key, route: { ...roomy, model: PEERS_SLOT, fallback: true } });
  const other: Provider = route.provider === "anthropic" ? "openrouter" : "anthropic";
  const otherKey = route.fallback ? null : await providerKey(tenantId, other);
  if (otherKey) steps.push({ key: otherKey, route: other === "anthropic" ? { ...roomy, provider: "anthropic", model: FALLBACK_ANTHROPIC, effort: "low", fallback: true } : { ...roomy, provider: "openrouter", model: dotted(route.model), fallback: true } });
  else if (route.provider === "openrouter") {
    if (route.model !== OR_STANDIN) steps.push({ key, route: { ...roomy, model: OR_STANDIN, fallback: true } });
  } else steps.push({ key, route: { ...roomy, model: route.model === "claude-sonnet-5-5" ? "claude-opus-5-5" : "claude-sonnet-5-5", fallback: true } });
  return steps;
}

export async function runLLM(opts: {
  tenantId: string;
  campaignId?: string | null;
  task: TaskKey;
  system: string;
  prompt: string;
  json?: boolean;
  override?: Partial<Route>;
}): Promise<LLMResult> {
  assertNoRawRows(opts.prompt);
  if (process.env.PCM_LLM === "off") throw new LLMUnavailable("openrouter", "Model calls are switched off (PCM_LLM=off)", "Unset PCM_LLM to use models.");
  let route = await resolveRoute(opts.tenantId, opts.task, opts.override);
  let key = await providerKey(opts.tenantId, route.provider);
  if (!key && route.provider === "openrouter") {
    const alt = await providerKey(opts.tenantId, "anthropic");
    if (alt) {
      key = alt;
      route = { ...route, provider: "anthropic", model: FALLBACK_ANTHROPIC, effort: "low", fallback: true };
    }
  }
  // The reverse stand-in: an Anthropic task with only an OpenRouter key runs the same Claude model through OpenRouter.
  if (!key && route.provider === "anthropic") {
    const alt = await providerKey(opts.tenantId, "openrouter");
    if (alt) {
      key = alt;
      route = { ...route, provider: "openrouter", model: dotted(route.model), fallback: true };
    }
  }
  if (!key) {
    throw new LLMUnavailable(
      route.provider,
      `No ${route.provider === "anthropic" ? "Anthropic" : "OpenRouter"} API key configured`,
      "Add it in Settings → Keys. Until then this step writes its document from the computed numbers alone.",
    );
  }
  const system = opts.json ? `${opts.system}\n\nRespond with a single JSON object only — no prose before or after it, no code fences.` : opts.system;
  // The same stand-in is never tried twice, and a resting model is skipped while anything else is left to try.
  const steps = withoutResting((await ladder(opts.tenantId, route, key)).filter((x, n, all) => n < 2 || all.findIndex((y) => y.route.provider === x.route.provider && y.route.model === x.route.model) === n));
  const dead = new Set<string>();
  let best: LLMResult | null = null;
  let first: Error | null = null;
  for (let i = 0; i < steps.length; i++) {
    if (steps[i].route.model === PEERS_SLOT) {
      const slot = steps[i];
      const have = new Set(steps.map((x) => `${x.route.provider}|${x.route.model}`));
      const peers = (await peersOf(route.model, { n: 2, json: !!opts.json })).filter((m) => !have.has(`openrouter|${m}`));
      steps.splice(i, 1, ...peers.map((m) => ({ key: slot.key, route: { ...slot.route, model: m } })));
      i--;
      continue;
    }
    const { route: rt, key: k } = steps[i];
    if (dead.has(`key|${rt.provider}`) || dead.has(`${rt.provider}|${rt.model}`)) continue;
    const sysText = i > 0 && opts.json ? system + RETRY_NOTE : system;
    let raw: Raw;
    try {
      raw = rt.provider === "anthropic" ? await callAnthropic(k, rt, sysText, opts.prompt) : await callOpenRouter(k, rt, sysText, opts.prompt, !!opts.json);
    } catch (e) {
      first ??= e as Error;
      console.error(`[llm ${opts.task}] attempt ${i + 1} of ${steps.length} (${rt.model}): ${(e as Error).message}`);
      // The model itself failed (gone, timed out, overloaded) — not the key, the network or this one request: count it.
      if (!(e instanceof LLMUnavailable) && !/couldn't reach|declined this request|rejected the request/i.test((e as Error).message)) modelFailed(rt.provider, rt.model, /not found|\b404\b|no endpoints? found|not a valid model|is banned|does not exist/i.test((e as Error).message));
      if (e instanceof LLMUnavailable) dead.add(`key|${rt.provider}`);
      else if (e instanceof Skip) dead.add(`${rt.provider}|${rt.model}`);
      else if (i < steps.length - 1) await sleep(1200 * (i + 1));
      continue;
    }
    modelWorked(rt.provider, rt.model);
    if (rt.fallback && rt.model !== route.model) console.log(`[llm ${opts.task}] ${route.model} could not be used — answered by ${rt.model}`);
    await tx([opts.tenantId], (q) =>
      q.q(`insert into llm_usage (tenant_id, campaign_id, task, provider, model, tokens_in, tokens_out, cost_usd, ms) values ($1,$2,$3,$4,$5,$6,$7,$8,$9)`, [
        opts.tenantId, opts.campaignId ?? null, opts.task, raw.provider, raw.model, raw.tokensIn, raw.tokensOut, raw.costUsd, raw.ms,
      ]),
    ).catch(() => {});
    const { truncated, ...rest } = raw;
    const res: LLMResult = { ...rest, fallback: rt.fallback, attempts: i + 1 };
    let why: string;
    if (!opts.json) {
      if (raw.text && !truncated) return res;
      if (raw.text) best ??= { ...res, repaired: true };
      why = raw.text ? "The model's reply was cut off" : "The model returned an empty reply";
    } else {
      const j = readJson(raw.text);
      if (j && j.repaired !== "truncated") return { ...res, json: j.value, repaired: j.repaired === "cleaned" };
      if (j) best ??= { ...res, json: j.value, repaired: true };
      why = !raw.text ? "The model returned an empty reply" : truncated || j ? "The model ran out of output room before finishing its JSON" : "The model returned malformed JSON";
    }
    first ??= new Error(why);
    console.error(`[llm ${opts.task}] attempt ${i + 1} of ${steps.length} (${rt.model}): ${why}`);
  }
  // Every attempt fell short: a reply that was cut off but could be closed is still better than nothing.
  if (best) return best;
  throw first ?? new Error("The model call failed");
}

async function callAnthropic(key: string, route: Route, system: string, prompt: string): Promise<Raw> {
  const t0 = Date.now();
  const client = new Anthropic({ apiKey: key, maxRetries: 2 });
  const haiku = route.model.startsWith("claude-haiku");
  let msg: Anthropic.Beta.Messages.BetaMessage;
  try {
    // Streaming: long outputs (the architect's plan) would otherwise hit HTTP timeouts.
    // Thinking is adaptive by default on current models; effort is the only depth control.
    msg = await client.beta.messages
      .stream({
        model: route.model,
        max_tokens: Math.max(route.maxTokens, 4000),
        system,
        messages: [{ role: "user", content: prompt }],
        output_config: { effort: route.effort ?? "medium" },
        // A safety-classifier decline re-runs on a fallback model inside the same call (not offered on Haiku).
        ...(haiku ? {} : { betas: ["server-side-fallback-2026-07-01"], fallbacks: "default" as const }),
      } as Parameters<typeof client.beta.messages.stream>[0])
      .finalMessage();
  } catch (e) {
    if (e instanceof Anthropic.AuthenticationError) throw new LLMUnavailable("anthropic", "Anthropic rejected the API key", "Re-enter the key in Settings → Keys.");
    if (e instanceof Anthropic.NotFoundError) throw new Skip(`Anthropic model "${route.model}" not found — pick another in Settings → Models.`);
    if (e instanceof Anthropic.RateLimitError) throw new Error("Anthropic rate limit reached — try again in a minute.");
    if (e instanceof Anthropic.BadRequestError) throw new Skip(`Anthropic rejected the request: ${e.message}`);
    if (e instanceof Anthropic.APIConnectionError) throw new Error("Couldn't reach api.anthropic.com — check the network.");
    throw e;
  }
  if (msg.stop_reason === "refusal") throw new Skip("The model declined this request (safety policy).");
  const text = msg.content.map((b) => (b.type === "text" ? b.text : "")).join("").trim();
  const price = ANTHROPIC_MODELS.find((m) => m.id === msg.model) ?? ANTHROPIC_MODELS.find((m) => m.id === route.model);
  const tin = msg.usage.input_tokens + (msg.usage.cache_read_input_tokens ?? 0) + (msg.usage.cache_creation_input_tokens ?? 0);
  const tout = msg.usage.output_tokens;
  return {
    text,
    truncated: msg.stop_reason === "max_tokens",
    provider: "anthropic",
    model: msg.model,
    tokensIn: tin,
    tokensOut: tout,
    costUsd: price ? (tin * price.inPerM + tout * price.outPerM) / 1e6 : null,
    ms: Date.now() - t0,
  };
}

async function callOpenRouter(key: string, route: Route, system: string, prompt: string, json: boolean, formatted = json): Promise<Raw> {
  const t0 = Date.now();
  let res: Response;
  try {
    res = await steadyFetch("OpenRouter", "https://openrouter.ai/api/v1/chat/completions", {
      method: "POST",
      signal: AbortSignal.timeout(180_000),
      headers: { authorization: `Bearer ${key}`, "content-type": "application/json", "x-title": "Campaign Manager" },
      body: JSON.stringify({
        model: route.model,
        max_tokens: route.maxTokens + OR_REASONING_ROOM,
        messages: [{ role: "system", content: system }, { role: "user", content: prompt }],
        ...(formatted ? { response_format: { type: "json_object" } } : {}),
        usage: { include: true },
      }),
      // A model call costs money: it is asked again only when the first one certainly was not processed.
    }, { timeoutMs: 180_000, kind: "paid", start: 8, max: 12, slowIsLoad: false });
  } catch (e) {
    if ((e as Error).name === "TimeoutError") throw new Skip("OpenRouter timed out after 180s");
    throw new Error("Couldn't reach openrouter.ai — check the network.");
  }
  type Part = string | { text?: string };
  const body = (await res.json().catch(() => ({}))) as {
    error?: { message?: string };
    choices?: { message?: { content?: string | Part[] | null }; finish_reason?: string; error?: { message?: string } }[];
    model?: string;
    usage?: { prompt_tokens?: number; completion_tokens?: number; cost?: number };
  };
  if (res.status === 401) throw new LLMUnavailable("openrouter", "OpenRouter rejected the API key", "Re-enter the key in Settings → Keys.");
  if (res.status === 402) throw new LLMUnavailable("openrouter", "OpenRouter has no credit left", "Top up the OpenRouter account. Until then the step runs on the stand-in model, or from the computed numbers alone.");
  // Some models reject the JSON response format: ask again without it (the prompt still demands JSON).
  if (res.status === 400 && formatted) return callOpenRouter(key, route, system, prompt, json, false);
  const choice = body.choices?.[0];
  const err = body.error?.message ?? choice?.error?.message;
  if (!res.ok || err) {
    const m = `OpenRouter ${res.status}: ${err ?? "request failed"}${res.status === 404 || res.status === 400 ? ` (model "${route.model}")` : ""}`;
    throw res.status === 400 || res.status === 404 ? new Skip(m) : new Error(m);
  }
  const c = choice?.message?.content;
  const text = (typeof c === "string" ? c : Array.isArray(c) ? c.map((p) => (typeof p === "string" ? p : p?.text ?? "")).join("") : "").trim();
  return {
    text,
    truncated: choice?.finish_reason === "length",
    provider: "openrouter",
    model: body.model ?? route.model,
    tokensIn: body.usage?.prompt_tokens ?? 0,
    tokensOut: body.usage?.completion_tokens ?? 0,
    costUsd: typeof body.usage?.cost === "number" ? body.usage.cost : null,
    ms: Date.now() - t0,
  };
}

// ── Reading a model's JSON: tolerant of everything models actually do ──
const isObj = (v: unknown) => v !== null && typeof v === "object";
function tryParse(s: string): unknown {
  try {
    return JSON.parse(s);
  } catch {
    return undefined;
  }
}

/**
 * Walk one JSON value starting at `start`, aware of strings. Raw line breaks and control characters inside
 * strings are escaped on the way. If the text ends before the value closes, `cuts` holds every point at
 * which it could be closed cleanly (each comma outside a string, with the brackets open at that point).
 */
function scan(text: string, start: number) {
  let out = "";
  const stack: string[] = [];
  const cuts: { len: number; closers: string }[] = [];
  let inStr = false, esc = false;
  for (let i = start; i < text.length; i++) {
    const ch = text[i];
    if (inStr) {
      if (esc) { esc = false; out += ch; }
      else if (ch === "\\") { esc = true; out += ch; }
      else if (ch === '"') { inStr = false; out += ch; }
      else if (ch === "\n") out += "\\n";
      else if (ch === "\t") out += "\\t";
      else if (ch >= " ") out += ch;
      continue;
    }
    if (ch === '"') { inStr = true; out += ch; continue; }
    if (ch === "{" || ch === "[") { stack.push(ch === "{" ? "}" : "]"); out += ch; continue; }
    if (ch === "}" || ch === "]") {
      if (stack[stack.length - 1] !== ch) continue; // a stray closer: ignore it
      stack.pop();
      out += ch;
      if (!stack.length) return { body: out, complete: true, end: i, cuts };
      continue;
    }
    if (ch === ",") cuts.push({ len: out.length, closers: [...stack].reverse().join("") });
    out += ch;
  }
  if (inStr) out = (esc ? out.slice(0, -1) : out) + '"';
  cuts.push({ len: out.length, closers: [...stack].reverse().join("") });
  return { body: out, complete: false, end: text.length, cuts };
}

const tidy = (s: string) => s.replace(/,(\s*[}\]])/g, "$1").replace(/:\s*(NaN|undefined|None)\s*([,}\]])/g, ": null$2").replace(/:\s*True\s*([,}\]])/g, ": true$1").replace(/:\s*False\s*([,}\]])/g, ": false$1");

/**
 * Find the JSON object in a model's reply. `repaired` says how much help it needed:
 *   none      — parsed as written
 *   cleaned   — had prose or code fences around it, raw line breaks in strings, trailing commas or Python literals
 *   truncated — the reply stopped mid-way; it was closed at the last complete item
 * Returns null when there is no object to recover.
 */
export function readJson(raw: string): { value: unknown; repaired: "none" | "cleaned" | "truncated" } | null {
  const text = (raw ?? "").replace(/^﻿/, "").trim();
  if (!text) return null;
  const direct = tryParse(text);
  if (isObj(direct)) return { value: direct, repaired: "none" };
  for (const open of ["{", "["]) {
    let from = 0;
    for (let n = 0; n < 8; n++) {
      const s = text.indexOf(open, from);
      if (s < 0) break;
      const sc = scan(text, s);
      if (sc.complete) {
        for (const cand of [sc.body, tidy(sc.body)]) {
          const v = tryParse(cand);
          if (isObj(v)) return { value: v, repaired: "cleaned" };
        }
        from = sc.end + 1;
        continue;
      }
      // Cut off: close it at the latest point that parses.
      for (let k = sc.cuts.length - 1, tries = 0; k >= 0 && tries < 60; k--, tries++) {
        const cut = sc.cuts[k];
        const head = sc.body.slice(0, cut.len).replace(/[\s,]+$/, "");
        for (const cand of [head + cut.closers, tidy(head + cut.closers)]) {
          const v = tryParse(cand);
          if (isObj(v) && Object.keys(v as object).length) return { value: v, repaired: "truncated" };
        }
      }
      break;
    }
  }
  return null;
}

export function parseJson(text: string): unknown {
  const r = readJson(text);
  if (!r) throw new Error("The model returned malformed JSON");
  return r.value;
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
