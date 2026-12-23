import "server-only";
import { ModelBudgetReached, assertModelBudget, recordModelUsage } from "@fourdm/core/gateway";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import Anthropic from "@anthropic-ai/sdk";
import { sys, tx } from "./db";
import { getCredential } from "./vault";
import { modelFailed, modelWorked, peersOf, withoutResting } from "./llm-peers";
import { steadyFetch } from "./steady";
import { cleanSecret, dfsBasicToken } from "./providers/keys";
import { learn, lesson, num as lnum } from "./lessons";

/**
 * LLM orchestration. Every TASK has a house route chosen for what the step needs and what it costs:
 *   OpenRouter → reading and summarising computed tables (brand understanding, audit, competitors, category,
 *                algorithm changes) and the analytical strategy builders (technical, SEO, social, content, PR, design)
 *   Anthropic  → the steps that need judgement, originality and a human voice: brand strategy, narrative, creative
 *                ideas, brand winners and the overall strategy
 * Routes are editable per client in Settings → Models (tenants.settings.llm.tasks).
 *
 * Cost rules: numbers are computed in Python/pandas first and the model only ever receives the aggregated result
 * (assertNoRawRows() enforces a size ceiling); the research dossier every strategy builder reads is sent as a
 * cacheable prefix, so it is paid for in full once and read from cache by the other builders.
 *
 * Fallback rule: if one lab's key is missing the task runs on the other lab and the result says so (fallback: true).
 * With no key at all the caller gets LLMUnavailable and must produce its code-computed ("rules") document.
 *
 * Failure rule: one bad reply never fails a step. Every call climbs a ladder — the task's model, the same model
 * again with twice the output room, then a model from the other lab — and a reply is read with readJson(), which
 * recovers JSON wrapped in prose, with raw line breaks, or cut off mid-way.
 */

export type Provider = "openrouter" | "anthropic";
export type Effort = "low" | "medium" | "high" | "xhigh" | "max";
export type TaskKey =
  | "doc_analysis" | "lookup" | "classify"
  | "brand" | "algorithms" | "audit" | "competitors" | "category"
  | "s_brand" | "s_technical" | "s_seo" | "s_social" | "s_content" | "s_narrative" | "s_pr" | "s_design" | "s_creative" | "s_winner"
  | "overall" | "report";

type TaskDef = { label: string; provider: Provider; model: string; why: string; effort?: Effort; maxTokens: number };

const GEM_H = "google/gemini-4-hydrogen", DSK = "deepseek/deepseek-v4-pro-0813", QWEN = "qwen/qwen3.8-max-0902", LUNA = "openai/gpt-5.6-luna", OPUS = "claude-opus-5-5", SONNET = "claude-sonnet-5-5";
/** OpenRouter models a task moves to, in this order, when its own model cannot be used on this account (banned, removed, no provider). */
export const OR_ALTERNATES = [GEM_H, DSK, QWEN, "anthropic/claude-sonnet-5.5"];
export const TASKS: Record<TaskKey, TaskDef> = {
  doc_analysis: { label: "Uploaded brief documents", provider: "openrouter", model: GEM_H, why: "Long-context reading of the uploaded documents", maxTokens: 3000 },
  lookup: { label: "Website and competitor look-ups", provider: "openrouter", model: GEM_H, why: "Recall of brands, their sites and their category — every suggestion is then opened and checked", maxTokens: 3000 },
  classify: { label: "Post and review classification", provider: "openrouter", model: LUNA, why: "Tags sampled posts and reviews by theme and sentiment — small, frequent, must be cheap", maxTokens: 4000 },
  brand: { label: "1 · Brand understanding", provider: "openrouter", model: GEM_H, why: "Reads crawl facts and social tables; long context at low input cost", maxTokens: 9000 },
  algorithms: { label: "2 · Algorithm intelligence", provider: "openrouter", model: DSK, why: "Turns newly published platform changes into pointers — runs only when something changed", maxTokens: 6000 },
  audit: { label: "3 · Brand audit", provider: "openrouter", model: GEM_H, why: "Explains code-computed scores and audit tables", maxTokens: 9000 },
  competitors: { label: "4 · Competitive track & audit", provider: "openrouter", model: GEM_H, why: "Compares computed benchmark tables across up to 15 brands", maxTokens: 12000 },
  category: { label: "5 · Category tracker", provider: "anthropic", model: SONNET, why: "Category judgement over demand history, news and projections", effort: "medium", maxTokens: 18000 },
  s_brand: { label: "6 · Brand strategy", provider: "anthropic", model: OPUS, why: "Sets the position every other builder executes — originality and judgement matter most here", effort: "high", maxTokens: 40000 },
  s_technical: { label: "7 · Technical strategy", provider: "openrouter", model: DSK, why: "Turns failed checks and benchmarks into an exact technical plan", maxTokens: 16000 },
  s_seo: { label: "8 · SEO strategy", provider: "anthropic", model: SONNET, why: "Search plan over computed demand, crawl and algorithm pointers", effort: "medium", maxTokens: 24000 },
  s_social: { label: "9 · Social media strategy", provider: "anthropic", model: SONNET, why: "Platform-by-platform plan over computed social tables", effort: "medium", maxTokens: 28000 },
  s_content: { label: "10 · Content strategy", provider: "anthropic", model: SONNET, why: "Pillars, formats and cadence per segment", effort: "medium", maxTokens: 24000 },
  s_narrative: { label: "11 · Narrative strategy", provider: "anthropic", model: OPUS, why: "Voice, story and vocabulary — needs a human ear", effort: "medium", maxTokens: 32000 },
  s_pr: { label: "12 · PR strategy", provider: "openrouter", model: QWEN, why: "Earned-media plan over coverage and review tables", maxTokens: 14000 },
  s_design: { label: "13 · Design strategy", provider: "anthropic", model: SONNET, why: "Design direction precise enough to build from", effort: "medium", maxTokens: 22000 },
  s_creative: { label: "14 · Creative ideas", provider: "anthropic", model: OPUS, why: "Original campaign ideas — the most creative step", effort: "medium", maxTokens: 32000 },
  s_winner: { label: "15 · Brand winner strategies", provider: "anthropic", model: OPUS, why: "Chooses the decisive plays across every discipline", effort: "medium", maxTokens: 28000 },
  overall: { label: "16 · Overall strategy", provider: "anthropic", model: OPUS, why: "The consolidated strategy the client reads — accuracy and coherence over speed", effort: "high", maxTokens: 48000 },
  report: { label: "Report summaries", provider: "anthropic", model: SONNET, why: "Short client-facing summaries for the exports", effort: "low", maxTokens: 4000 },
};

export const ANTHROPIC_MODELS = [
  { id: "claude-opus-5-5", label: "Claude Opus 5.5", inPerM: 4, outPerM: 20 },
  { id: "claude-sonnet-5-5", label: "Claude Sonnet 5.5", inPerM: 2, outPerM: 10 },
  { id: "claude-haiku-5-5", label: "Claude Haiku 5.5", inPerM: 0.1, outPerM: 0.5 },
  { id: "claude-fable-5-2", label: "Claude Fable 5.2", inPerM: 8, outPerM: 40 },
];
/** provider|model → time until which it is not tried again (the account answered that it cannot use that model). */
const refused = ((globalThis as unknown as { __sbRefused?: Map<string, number> }).__sbRefused ??= new Map<string, number>());

/** Model an OpenRouter task borrows when only an Anthropic key is configured. */
const FALLBACK_ANTHROPIC = "claude-sonnet-5-5"; // research and analysis steps: capable and a half of the price of the top model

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
  /** Ran on an alternate OpenRouter model because the task's own model cannot be used on this account. */
  swapped?: boolean;
  /** How many attempts the call took (1 = first try). */
  attempts?: number;
  /** The reply needed cleaning, or was cut off and closed at its last complete item. */
  repaired?: boolean;
  /** Input tokens read from the provider's prompt cache (charged at a fraction of the normal price). */
  cachedIn?: number;
  /** The reply stopped at the output limit. */
  truncated?: boolean;
};

type Route = { provider: Provider; model: string; effort?: Effort; maxTokens: number; fallback?: boolean; /** runs on an alternate because its own model cannot be used on this account */ swapped?: boolean };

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

/**
 * Other shared keys: brand vault kind → another brand of the workspace → shared store → env.
 *   apify      → the API token                      (vault {api_token}; shared apify_token; APIFY_TOKEN)
 *   windsor    → the API key                        (vault {api_key};   shared windsor_api_key; WINDSOR_API_KEY)
 *   ahrefs     → the API key                        (vault {api_key};   shared ahrefs_api_key; AHREFS_API_KEY)
 *   dataforseo → the ready `Authorization: Basic` value, base64(login:password). A stored value that is
 *                already that base64 blob is used as it is — never encoded twice (vault {login, api_key};
 *                shared dfs_login + dfs_api_key; DATAFORSEO_LOGIN + DATAFORSEO_PASSWORD).
 */
export async function serviceKey(tenantId: string, kind: "apify" | "windsor" | "dataforseo" | "ahrefs"): Promise<string | null> {
  const cred = await workspaceCredential(tenantId, kind);
  const shared = sharedStore();
  const str = (v: unknown) => (typeof v === "string" ? v : "");
  if (kind === "dataforseo") {
    return (
      dfsBasicToken(cred?.secret?.login, cred?.secret?.api_key ?? cred?.secret?.password) ??
      dfsBasicToken(str(shared.dfs_login), str(shared.dfs_api_key) || str(shared.dfs_password)) ??
      dfsBasicToken(process.env.DATAFORSEO_LOGIN, process.env.DATAFORSEO_PASSWORD)
    );
  }
  if (kind === "ahrefs") return cleanSecret(cred?.secret?.api_key) || cleanSecret(str(shared.ahrefs_api_key)) || cleanSecret(process.env.AHREFS_API_KEY) || null;
  const own = cred?.secret?.api_token ?? cred?.secret?.api_key;
  if (own) return cleanKey(kind, own) || null;
  const v = kind === "apify" ? shared.apify_token : shared.windsor_api_key;
  if (typeof v === "string" && v.trim()) return cleanKey(kind, v) || null;
  return cleanKey(kind, kind === "apify" ? process.env.APIFY_TOKEN : process.env.WINDSOR_API_KEY) || null;
}

export async function llmStatus(tenantId: string) {
  const [or, an] = await Promise.all([providerKey(tenantId, "openrouter"), providerKey(tenantId, "anthropic")]);
  return { off: process.env.SB_LLM === "off", openrouter: !!or, anthropic: !!an };
}

/** Keep the start and the end of an over-long input and say plainly that the middle was left out. An emergency fit only. */
export function squeeze(text: string, max: number): string {
  if (text.length <= max) return text;
  const head = Math.floor(max * 0.75), tail = Math.floor(max * 0.2);
  const h = text.lastIndexOf("\n", head), t = text.indexOf("\n", text.length - tail);
  return `${text.slice(0, h > head * 0.8 ? h : head)}\n…[part of this input was left out so that it fits the model — work only from what is shown]…\n${text.slice(t > 0 ? t : text.length - tail)}`;
}
const TOO_LONG = /context (length|window)|too long|too many tokens|maximum context|max(imum)? (input )?tokens|prompt is too long|exceeds? .{0,30}(limit|context|tokens)|request too large|413/i;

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
const OR_REASONING_ROOM = 8000; // measured on the first real run: 4,000 was not enough for Gemini 4 hydrogen on the audit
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
  // An OpenRouter task that cannot use its own model moves to the next OpenRouter models in turn — the key is the
  // same and they cost about the same — and only then to the other lab.
  if (route.provider === "openrouter" && !route.fallback) for (const m of OR_ALTERNATES) if (m !== route.model) steps.push({ key, route: { ...roomy, model: m, fallback: true } });
  if (otherKey) steps.push({ key: otherKey, route: other === "anthropic" ? { ...roomy, provider: "anthropic", model: FALLBACK_ANTHROPIC, effort: "low", fallback: true } : { ...roomy, provider: "openrouter", model: dotted(route.model), fallback: true } });
  else if (route.provider === "anthropic") steps.push({ key, route: { ...roomy, model: route.model === "claude-sonnet-5-5" ? "claude-opus-5-5" : "claude-sonnet-5-5", fallback: true } });
  return steps;
}

/** A model this account was told it cannot use (remembered across restarts)? */
export async function isRefused(provider: Provider, model: string): Promise<boolean> {
  if ((refused.get(`${provider}|${model}`) ?? 0) > Date.now()) return true;
  const until = lnum((await lesson(`model:${provider}|${model}`)).refused_until);
  if (until > Date.now()) { refused.set(`${provider}|${model}`, until); return true; }
  return false;
}
/** The OpenRouter model a task really runs on: its own, or the first alternate when its own cannot be used on this account. */
export async function usableOpenRouterModel(model: string): Promise<string> {
  if (!(await isRefused("openrouter", model))) return model;
  for (const m of OR_ALTERNATES) if (m !== model && !(await isRefused("openrouter", m))) return m;
  return model;
}
const BUSY = /rate limit|overloaded|is busy|temporarily|\b(429|502|503|504|529)\b/i;
const NET_WAITS = [5, 15, 30, 60, 90, 120];

export async function runLLM(opts: {
  tenantId: string;
  campaignId?: string | null;
  task: TaskKey;
  system: string;
  prompt: string;
  json?: boolean;
  override?: Partial<Route>;
  /** A long block shared by several calls (the research dossier). Sent first and marked cacheable. */
  cache?: string;
}): Promise<LLMResult> {
  assertNoRawRows(opts.prompt + (opts.cache ?? ""));
  if (process.env.SB_LLM === "off") throw new LLMUnavailable("openrouter", "Model calls are switched off (SB_LLM=off)", "Unset SB_LLM to use models.");
  // The factory's one spending limit (DigitalWorkFactory step 0.7): refused here once this month's limit is reached.
  await assertModelBudget("strategy").catch((e) => {
    if (e instanceof ModelBudgetReached) throw new LLMUnavailable("openrouter", e.message, "An agency admin can raise the limit on the Brand Record page.");
    throw e;
  });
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
  // A model this account cannot use is not asked at all: the task runs on the next OpenRouter model, at no wasted call.
  if (key && route.provider === "openrouter") {
    const m = await usableOpenRouterModel(route.model);
    if (m !== route.model) route = { ...route, model: m, swapped: true };
  }
  if (!key) {
    throw new LLMUnavailable(
      route.provider,
      `No ${route.provider === "anthropic" ? "Anthropic" : "OpenRouter"} API key configured`,
      "Add it in Settings → Keys. Until then this step writes its document from the computed numbers alone.",
    );
  }
  const system = opts.json ? `${opts.system}\n\nRespond with a single JSON object only — no prose before or after it, no code fences.` : opts.system;
  // What earlier runs learnt: a task whose reply was cut off gets the room it needed straight away.
  const taskLesson = await lesson(`task:${opts.task}`);
  if (lnum(taskLesson.max_tokens) > route.maxTokens) route = { ...route, maxTokens: Math.min(64000, lnum(taskLesson.max_tokens)) };
  // The same stand-in is never tried twice, and a resting model is skipped while anything else is left to try.
  const steps = withoutResting((await ladder(opts.tenantId, route, key)).filter((x, n, all) => n < 2 || all.findIndex((y) => y.route.provider === x.route.provider && y.route.model === x.route.model) === n));
  await (await import("./awake")).waitOnline(); // a call is not even started while the network is down
  let tooLongRetries = 0;
  let spent = 0;
  const dead = new Set<string>();
  let best: LLMResult | null = null;
  let first: Error | null = null;
  let netWaits = 0;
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
    // A model this account cannot use (banned, removed, no endpoint) is not tried again for six hours — by any agent.
    if ((refused.get(`${rt.provider}|${rt.model}`) ?? 0) > Date.now()) { dead.add(`${rt.provider}|${rt.model}`); continue; }
    const modelLesson = await lesson(`model:${rt.provider}|${rt.model}`);
    if (lnum(modelLesson.refused_until) > Date.now()) { refused.set(`${rt.provider}|${rt.model}`, lnum(modelLesson.refused_until)); dead.add(`${rt.provider}|${rt.model}`); continue; }
    // Fit the input to what this model is known to accept (learnt the first time it said "too long").
    const room = lnum(modelLesson.max_chars);
    let cacheText = opts.cache, promptText = opts.prompt;
    if (room && (cacheText?.length ?? 0) + promptText.length > room) {
      const forPrompt = Math.min(promptText.length, Math.floor(room * 0.45));
      promptText = squeeze(promptText, forPrompt);
      if (cacheText) cacheText = squeeze(cacheText, Math.max(4000, room - promptText.length));
    }
    const sysText = i > 0 && opts.json ? system + RETRY_NOTE : system;
    let raw: Raw;
    try {
      raw = rt.provider === "anthropic" ? await callAnthropic(k, rt, sysText, promptText, cacheText) : await callOpenRouter(k, rt, sysText, cacheText ? `${cacheText}\n\n${promptText}` : promptText, !!opts.json);
    } catch (e) {
      first ??= e as Error;
      console.error(`[llm ${opts.task}] attempt ${i + 1} of ${steps.length} (${rt.model}): ${(e as Error).message}`);
      // Nothing could be reached (the computer slept, the network dropped or flapped), or the provider is busy: this is
      // not the model's fault, so no attempt is used up. Wait — for the network if it is down, otherwise a growing pause —
      // and ask the same model again. Up to six such waits per call.
      const { isUnreachable, isOnline, waitOnline } = await import("./awake");
      if ((isUnreachable(e) || BUSY.test((e as Error).message)) && (netWaits < NET_WAITS.length || !(await isOnline()))) {
        // Offline: pause until the network returns, however long that takes — this does not count as a wait.
        if (!(await isOnline())) await waitOnline();
        else await sleep(NET_WAITS[netWaits++] * 1000 * (Number(process.env.SB_NET_WAIT_SCALE) || 1));
        i--;
        continue;
      }
      // The model said the input is too long: remember how much it takes, send it less, and ask the same model again.
      if (TOO_LONG.test((e as Error).message) && tooLongRetries < 4) {
        tooLongRetries++;
        const sent = (cacheText?.length ?? 0) + promptText.length;
        await learn(`model:${rt.provider}|${rt.model}`, { max_chars: Math.max(12000, Math.floor(sent * 0.5)) }, `input of ${sent} characters was refused as too long`);
        i--;
        continue;
      }
      // The model itself failed (gone, timed out, overloaded) — not the key, the network or this one request: count it.
      if (!(e instanceof LLMUnavailable) && !/couldn't reach|declined this request|rejected the request/i.test((e as Error).message)) modelFailed(rt.provider, rt.model, /not found|\b404\b|no endpoints? found|not a valid model|is banned|does not exist/i.test((e as Error).message));
      if (e instanceof LLMUnavailable) dead.add(`key|${rt.provider}`);
      else if (e instanceof Skip) dead.add(`${rt.provider}|${rt.model}`);
      else if (/\b(403|404)\b|is banned|not a valid model|no endpoints? found|model.{0,20}not (found|available)|does not exist/i.test((e as Error).message)) {
        // Asking the same model again cannot help, and waiting only costs time: go straight to the next model.
        dead.add(`${rt.provider}|${rt.model}`);
        // "banned" is the account's standing, not a passing fault: seven days. Anything else: six hours.
        const hold = /banned|not a valid model|does not exist/i.test((e as Error).message) ? 7 * 86400_000 : 6 * 3600_000;
        refused.set(`${rt.provider}|${rt.model}`, Date.now() + hold);
        void learn(`model:${rt.provider}|${rt.model}`, { refused_until: Date.now() + hold }, (e as Error).message);
      }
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
    await recordModelUsage({ app: "strategy", appTenantId: opts.tenantId, task: opts.task, provider: raw.provider, model: raw.model, tokensIn: raw.tokensIn, tokensOut: raw.tokensOut, costUsd: raw.costUsd, ms: raw.ms });
    const { truncated, ...rest } = raw;
    // The cost reported for a call is what every attempt cost together — a reply that was cut off was still paid for.
    spent += raw.costUsd ?? 0;
    const res: LLMResult = { ...rest, costUsd: raw.costUsd == null && !spent ? null : spent, fallback: rt.fallback, swapped: rt.swapped, attempts: i + 1 };
    let why: string;
    if (!opts.json) {
      if (raw.text && !truncated) return res;
      if (raw.text && (!best || raw.text.length > best.text.length)) best = { ...res, repaired: true, truncated: true };
      why = raw.text ? "The model's reply was cut off" : "The model returned an empty reply";
    } else {
      const j = readJson(raw.text);
      if (j && j.repaired !== "truncated") return { ...res, json: j.value, repaired: j.repaired === "cleaned" };
      if (j) best ??= { ...res, json: j.value, repaired: true };
      why = !raw.text ? "The model returned an empty reply" : truncated || j ? "The model ran out of output room before finishing its JSON" : "The model returned malformed JSON";
    }
    // A reply that ran out of room: the task is given more room from now on (this call's next attempt already has it).
    if (truncated || /ran out of output room|cut off/.test(why)) void learn(`task:${opts.task}`, { max_tokens: Math.min(64000, Math.max(rt.maxTokens * 2, 8000)) }, why);
    first ??= new Error(why);
    console.error(`[llm ${opts.task}] attempt ${i + 1} of ${steps.length} (${rt.model}): ${why}`);
  }
  // Every attempt fell short: a reply that was cut off but could be closed is still better than nothing.
  if (best) return best;
  throw first ?? new Error("The model call failed");
}

/** Cache-read price as a share of the input price (Opus 5.5 / Sonnet 5.5: 0.05, Fable 5.2: 0.025, others 0.1). */
const cacheReadShare = (m: string) => (/^claude-(opus|sonnet)-5-5/.test(m) ? 0.05 : /^claude-fable-5-2/.test(m) ? 0.025 : 0.1);
/**
 * How long the shared dossier is kept in the cache. The Opus steps run one after another with long generations in
 * between (brand strategy → narrative → creative → winners → overall), so they start more than five minutes apart and
 * a five-minute entry would be written again by every one of them; an hour-long entry is written once (at 2× instead
 * of 1.25×) and read by the rest. The other models' calls on the dossier start within minutes of each other.
 */
const cacheTtl = (m: string): "1h" | "5m" => (m.startsWith("claude-opus") ? "1h" : "5m");
/**
 * Calls that share a cacheable block and start together (the strategy builders that run side by side) would each pay
 * to write the same cache entry: an entry can be read only once the first response has begun. The first such call
 * goes ahead; the others wait until its reply starts (a few seconds), then read the block from the cache.
 */
const primers = ((globalThis as unknown as { __sbPrimers?: Map<string, Promise<void>> }).__sbPrimers ??= new Map<string, Promise<void>>());

async function callAnthropic(key: string, route: Route, system: string, prompt: string, cache?: string): Promise<Raw> {
  const ttl = cacheTtl(route.model);
  let primed = () => {};
  if (cache) {
    const pkey = `${route.model}|${route.effort ?? "medium"}|${crypto.createHash("sha1").update(cache).digest("hex")}`;
    const ahead = primers.get(pkey);
    if (ahead) {
      let timer: NodeJS.Timeout | undefined;
      await Promise.race([ahead, new Promise<void>((r) => { timer = setTimeout(r, 90_000); })]);
      clearTimeout(timer);
    } else {
      let done = false;
      primers.set(pkey, new Promise<void>((r) => {
        primed = () => {
          if (done) return;
          done = true;
          r();
          // Once the entry has (or has not) been written there is nothing to wait for; forget it well before it expires.
          setTimeout(() => primers.delete(pkey), 4 * 60_000).unref();
        };
      }));
    }
  }
  try {
    return await callAnthropicOnce(key, route, system, prompt, cache, ttl, () => primed());
  } finally {
    primed();
  }
}

async function callAnthropicOnce(key: string, route: Route, system: string, prompt: string, cache: string | undefined, ttl: "1h" | "5m", onStart: () => void): Promise<Raw> {
  const t0 = Date.now();
  // A call may run long (a full strategy document), but it must never hang: the whole call is capped, and a stream
  // that goes silent — no thinking, no text — for three minutes is ended so the next attempt can start.
  const client = new Anthropic({ apiKey: key, maxRetries: 1, timeout: 15 * 60_000 });
  const haiku = route.model.startsWith("claude-haiku");
  let msg: Anthropic.Beta.Messages.BetaMessage;
  try {
    // Streaming: long outputs (the architect's plan) would otherwise hit HTTP timeouts.
    // Thinking is adaptive by default on current models; effort is the only depth control.
    const stream = client.beta.messages
      .stream({
        model: route.model,
        max_tokens: Math.max(route.maxTokens, 4000),
        // The shared block goes first and is marked cacheable: later calls with the same block read it at a tenth of the price.
        system: cache ? [{ type: "text", text: cache, cache_control: { type: "ephemeral", ttl } }, { type: "text", text: system }] : system,
        messages: [{ role: "user", content: prompt }],
        output_config: { effort: route.effort ?? "medium" },
        // A safety-classifier decline re-runs on a fallback model inside the same call (not offered on Haiku).
        ...(haiku ? {} : { betas: ["server-side-fallback-2026-07-01"], fallbacks: "default" as const }),
      } as Parameters<typeof client.beta.messages.stream>[0])
;
    let lastEvent = Date.now();
    stream.on("streamEvent", () => { lastEvent = Date.now(); onStart(); });
    const watch = setInterval(() => { if (Date.now() - lastEvent > 180_000) stream.abort(); }, 10_000);
    try {
      msg = await stream.finalMessage();
    } finally {
      clearInterval(watch);
    }
  } catch (e) {
    if (e instanceof Anthropic.AuthenticationError) throw new LLMUnavailable("anthropic", "Anthropic rejected the API key", "Re-enter the key in Settings → Keys.");
    if (e instanceof Anthropic.NotFoundError) throw new Skip(`Anthropic model "${route.model}" not found — pick another in Settings → Models.`);
    if (e instanceof Anthropic.RateLimitError) throw new Error("Anthropic rate limit reached — try again in a minute.");
    if (e instanceof Anthropic.BadRequestError) throw new Skip(`Anthropic rejected the request: ${e.message}`);
    if (e instanceof Anthropic.APIUserAbortError) throw new Error("The model stopped sending for three minutes — the call was ended and is tried again.");
    if (e instanceof Anthropic.APIConnectionError) throw new Error("Couldn't reach api.anthropic.com — check the network.");
    throw e;
  }
  if (msg.stop_reason === "refusal") throw new Skip("The model declined this request (safety policy).");
  const text = msg.content.map((b) => (b.type === "text" ? b.text : "")).join("").trim();
  const price = ANTHROPIC_MODELS.find((m) => m.id === msg.model) ?? ANTHROPIC_MODELS.find((m) => m.id === route.model);
  const read = msg.usage.cache_read_input_tokens ?? 0, wrote = msg.usage.cache_creation_input_tokens ?? 0;
  const tin = msg.usage.input_tokens + read + wrote;
  const tout = msg.usage.output_tokens;
  return {
    text,
    truncated: msg.stop_reason === "max_tokens",
    provider: "anthropic",
    model: msg.model,
    tokensIn: tin,
    tokensOut: tout,
    costUsd: price ? ((msg.usage.input_tokens + read * cacheReadShare(price.id) + wrote * (ttl === "1h" ? 2 : 1.25)) * price.inPerM + tout * price.outPerM) / 1e6 : null,
    cachedIn: read,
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
      headers: { authorization: `Bearer ${key}`, "content-type": "application/json", "x-title": "Strategy Builder" },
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
  if (res.status === 429 || res.status === 502 || res.status === 503 || res.status === 504 || res.status === 529) throw new Error(`OpenRouter is busy (HTTP ${res.status}${body.error?.message ? `: ${String(body.error.message).slice(0, 120)}` : ""})`);
  if (res.status === 402) throw new LLMUnavailable("openrouter", "OpenRouter has no credit left", "Top up the OpenRouter account. Until then the step runs on the stand-in model, or from the computed numbers alone.");
  // Some models reject the JSON response format: ask again without it (the prompt still demands JSON).
  if (res.status === 400 && formatted) return callOpenRouter(key, route, system, prompt, json, false);
  const choice = body.choices?.[0];
  const err = body.error?.message ?? choice?.error?.message;
  if (!res.ok || err) {
    const m = `OpenRouter ${res.status}: ${err ?? "request failed"}${res.status === 404 || res.status === 400 ? ` (model "${route.model}")` : ""}`;
    // 403/404 are about this model on this account (banned, removed, no provider under the data policy) — the caller moves on to the next model.
    throw res.status === 400 ? new Skip(m) : new Error(m);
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

/** One tiny real call to a model — proves the key, the model id and the account's access to it. A few tokens. */
export async function pingModel(tenantId: string, provider: Provider, model: string): Promise<{ ok: boolean; ms: number; error?: string; refused?: boolean }> {
  const key = await providerKey(tenantId, provider);
  if (!key) return { ok: false, ms: 0, error: `No ${provider === "anthropic" ? "Anthropic" : "OpenRouter"} key saved` };
  const t0 = Date.now();
  try {
    const route: Route = { provider, model, effort: "low", maxTokens: 300 };
    const r = provider === "anthropic" ? await callAnthropic(key, route, "Reply with the single word OK.", "Say OK.") : await callOpenRouter(key, route, "Reply with the single word OK.", "Say OK.", false);
    if (!r.text && !r.truncated) return { ok: false, ms: Date.now() - t0, error: "The model answered with nothing" };
    if (await isRefused(provider, model)) await learn(`model:${provider}|${model}`, { refused_until: 0 }, "works again");
    refused.delete(`${provider}|${model}`);
    return { ok: true, ms: Date.now() - t0 };
  } catch (e) {
    const msg = (e as Error).message;
    const isRef = /\b(403|404)\b|is banned|not a valid model|no endpoints? found|model.{0,20}not (found|available)|does not exist/i.test(msg);
    if (isRef) {
      const hold = /banned|not a valid model|does not exist/i.test(msg) ? 7 * 86400_000 : 6 * 3600_000;
      refused.set(`${provider}|${model}`, Date.now() + hold);
      await learn(`model:${provider}|${model}`, { refused_until: Date.now() + hold }, msg);
    }
    return { ok: false, ms: Date.now() - t0, error: msg.slice(0, 240), refused: isRef };
  }
}
