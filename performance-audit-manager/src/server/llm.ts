import "server-only";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import Anthropic from "@anthropic-ai/sdk";
import { sys, tx } from "./db";
import { getCredential } from "./vault";
import { liveModel, livePrice, modelFailed, modelWorked, peersOf, withoutResting } from "./llm-peers";
import { steadyFetch } from "./steady";
import { cleanSecret, dfsBasicToken } from "./providers/keys";

/**
 * Model routing (document section 8). Every TASK has a house route and a named fallback (TASKS, FALLBACKS).
 * Routes are editable per brand in Settings → Models (tenants.settings.llm.tasks).
 *
 * THE SECURITY RULE — it overrides cost and every setting: a task that may carry a client's first-party data
 * (`firstParty: true`, the default of `anthropicOnly`) runs on Anthropic's own API and nowhere else. It cannot reach
 * OpenRouter by its route, by a saved setting, by an override, by a missing key or by the fallback ladder: the
 * route is forced to Anthropic when it is resolved, the ladder of an Anthropic-only call holds Anthropic steps
 * only, and the one function that talks to OpenRouter refuses a call marked Anthropic-only.
 *
 * OpenRouter carries public scraped data only, and every OpenRouter request asks for zero-data-retention
 * providers that do not collect prompts (`provider: {zdr: true, data_collection: "deny"}`); a model with no such
 * provider is skipped, never used with retention on. The OpenRouter model names in TASKS are resolved against
 * the live catalogue at call time (llm-peers.liveModel) — a renamed or newer model of the same family is used
 * rather than a dead id — and cost is priced from the catalogue's live prices when the reply carries none.
 *
 * Cost rule: numbers are computed in Python/pandas first; the model only ever receives the aggregated result,
 * never raw rows. assertNoRawRows() enforces a size ceiling.
 *
 * Failure rule: one bad reply never fails a step. A reply that is cut off is asked again from the same model with
 * twice the output room; a MALFORMED JSON reply is retried once, on the task's fallback model; a model that
 * cannot be used at all (gone, overloaded) hands over to its stand-ins. Replies are read with readJson(), which
 * recovers JSON wrapped in prose, with raw line breaks, or cut off mid-way. With no usable key the caller gets
 * LLMUnavailable and must produce its code-computed ("rules") document.
 */

export type Provider = "openrouter" | "anthropic";
export type Effort = "low" | "medium" | "high" | "xhigh" | "max";
export type TaskKey =
  | "doc_analysis"
  | "brief" | "algorithms" | "ingest" | "market" | "features" | "indices" | "forensics" | "audience" | "competitors" | "strategy" | "strategy_deep" | "report"
  | "tag_first_party" | "tag_public" | "vision" | "verifier" | "ask_data" | "research" | "alert";

type TaskDef = { label: string; provider: Provider; model: string; why: string; effort?: Effort; maxTokens: number; /** true = the prompt may hold a client's first-party data: Anthropic only, never OpenRouter */ firstParty: boolean };

/**
 * The routing table (document section 8). Each job goes to the cheapest model that does it well enough.
 * One rule overrides cost: a client's first-party data goes only to Anthropic directly. OpenRouter handles public
 * scraped data only. OpenRouter model ids are resolved against the live catalogue at call time (see llm-peers).
 */
const OPUS = "claude-opus-5-5", SONNET = "claude-sonnet-5-5", HAIKU = "claude-haiku-5-5";
const OR_FLASH = "google/gemini-3.7-flash", OR_DEEPSEEK = "deepseek/deepseek-v4.1-flash";
export const TASKS: Record<TaskKey, TaskDef> = {
  doc_analysis: { label: "Uploaded brief documents", provider: "anthropic", model: SONNET, why: "Reads the client's own documents", maxTokens: 3000, firstParty: true },
  brief: { label: "S0 · Brief & brand understanding", provider: "anthropic", model: SONNET, why: "A light brand excavation from the brief and the documents", effort: "low", maxTokens: 3500, firstParty: true },
  algorithms: { label: "S1 · Algorithm intelligence (summary)", provider: "anthropic", model: SONNET, why: "Explains which platform rules matter for this account", effort: "low", maxTokens: 3000, firstParty: true },
  ingest: { label: "S2 · First-party ingest (no model)", provider: "anthropic", model: HAIKU, why: "This stage is code only; the route exists for completeness", maxTokens: 1000, firstParty: true },
  market: { label: "S3 · Market procurement (no model)", provider: "openrouter", model: OR_DEEPSEEK, why: "This stage is code only; the route exists for completeness", maxTokens: 1000, firstParty: false },
  features: { label: "S4 · Campaign-name parsing the rules were unsure about", provider: "anthropic", model: HAIKU, why: "First-party names — about 10% of them reach a model", maxTokens: 4000, firstParty: true },
  indices: { label: "S5 · Measurement indices (no model)", provider: "anthropic", model: HAIKU, why: "Every index is a Python function; no model is called", maxTokens: 1000, firstParty: true },
  forensics: { label: "S6 · Forensics on flagged campaigns", provider: "anthropic", model: SONNET, why: "Judgement over computed decompositions: the why, and what could have been better", effort: "medium", maxTokens: 6000, firstParty: true },
  audience: { label: "S7 · Audience & funnel reading", provider: "anthropic", model: SONNET, why: "What the tier mix and the leaks mean for the next campaign", effort: "low", maxTokens: 3500, firstParty: true },
  competitors: { label: "S8 · Competitor reading", provider: "openrouter", model: OR_DEEPSEEK, why: "Public scraped data only: themes, offers and hooks across competitors", maxTokens: 3500, firstParty: false },
  strategy: { label: "S9 · Next-campaign plan (Lite and Standard)", provider: "anthropic", model: SONNET, why: "The plan from the computed lessons, curves and targets", effort: "medium", maxTokens: 9000, firstParty: true },
  strategy_deep: { label: "S9 · Next-campaign plan (Deep)", provider: "anthropic", model: OPUS, why: "Deep runs buy the strongest judgement for the plan", effort: "high", maxTokens: 12000, firstParty: true },
  report: { label: "S10 · Executive summary", provider: "anthropic", model: SONNET, why: "Client-facing summary; every figure is a registered cell", effort: "medium", maxTokens: 5000, firstParty: true },
  tag_first_party: { label: "First-party tagging the local taggers were unsure about", provider: "anthropic", model: HAIKU, why: "Search-term relevance, name parsing, comment sentiment — cheapest model that does it well", maxTokens: 4000, firstParty: true },
  tag_public: { label: "Competitor tagging the local taggers were unsure about", provider: "openrouter", model: OR_DEEPSEEK, why: "Public ad copy: themes, offers, hooks", maxTokens: 4000, firstParty: false },
  vision: { label: "Creative vision (top creatives only)", provider: "openrouter", model: OR_FLASH, why: "Images, video frames and on-screen text of public ads", maxTokens: 2500, firstParty: false },
  verifier: { label: "Cross-model verifier", provider: "openrouter", model: OR_FLASH, why: "A model from another lab checks the narrative against the numbers register (figures only, no raw rows)", maxTokens: 2500, firstParty: false },
  ask_data: { label: "Ask the data (writes SQL)", provider: "anthropic", model: SONNET, why: "Writes a read-only query against the canonical schema", effort: "low", maxTokens: 2500, firstParty: true },
  research: { label: "Monthly rule-base research", provider: "anthropic", model: SONNET, why: "Reads the platforms' own pages and updates the rule base", effort: "medium", maxTokens: 6000, firstParty: false },
  alert: { label: "Alert reasons", provider: "anthropic", model: HAIKU, why: "Short reason + action for each alert", maxTokens: 1200, firstParty: true },
};

export const ANTHROPIC_MODELS = [
  { id: "claude-opus-5-5", label: "Claude Opus 5.5", inPerM: 4, outPerM: 20 },
  { id: "claude-sonnet-5-5", label: "Claude Sonnet 5.5", inPerM: 2, outPerM: 10 },
  { id: "claude-haiku-5-5", label: "Claude Haiku 5.5", inPerM: 0.1, outPerM: 0.5 },
  { id: "claude-fable-5-2", label: "Claude Fable 5.2", inPerM: 8, outPerM: 40 },
];
/** The named fallback of each model (document section 8): where a malformed reply is retried, and what stands in when the model cannot be used. */
const FALLBACKS: Record<string, { provider: Provider; model: string }> = {
  [OPUS]: { provider: "anthropic", model: SONNET },
  [SONNET]: { provider: "anthropic", model: OPUS },
  [HAIKU]: { provider: "anthropic", model: SONNET },
  [OR_DEEPSEEK]: { provider: "anthropic", model: HAIKU },
  [OR_FLASH]: { provider: "anthropic", model: SONNET },
};
/** The fallback for a task: its model's named fallback, except the verifier, whose fallback is Haiku (cheap, and still another lab's model). */
export function fallbackOf(task: TaskKey, model = TASKS[task].model): { provider: Provider; model: string } {
  if (task === "verifier") return { provider: "anthropic", model: HAIKU };
  return FALLBACKS[model] ?? FALLBACKS[TASKS[task].model] ?? { provider: "anthropic", model: SONNET };
}
/** May this task's prompt hold first-party data? Then it is Anthropic-only, whatever is saved in settings. */
export const isFirstParty = (task: TaskKey) => TASKS[task].firstParty;

/** provider|model → time until which it is not tried again (the account answered that it cannot use that model). */
const refused = ((globalThis as unknown as { __pamRefused?: Map<string, number> }).__pamRefused ??= new Map<string, number>());

/** Model an OpenRouter task borrows when only an Anthropic key is configured. */
const FALLBACK_ANTHROPIC = "claude-sonnet-5-5";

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

/**
 * The route a task runs on: the override, else the brand's saved choice, else the house route.
 * `anthropicOnly` (default: the task's `firstParty` flag) forces Anthropic's own API — a saved or overriding
 * OpenRouter route is ignored for such a task, and a non-Claude model name is replaced by the task's own.
 */
export async function resolveRoute(tenantId: string, task: TaskKey, override?: Partial<Route>, anthropicOnly: boolean = TASKS[task].firstParty): Promise<Route> {
  const def = TASKS[task];
  const settings = await tx([tenantId], (q) => q.one<{ settings: { llm?: { tasks?: Record<string, Partial<Route>> } } }>(`select settings from tenants where id = $1`, [tenantId])).catch(() => null);
  const house = settings?.settings?.llm?.tasks?.[task] ?? {};
  const wanted = override?.provider ?? house.provider ?? def.provider;
  const provider: Provider = anthropicOnly ? "anthropic" : wanted === "openrouter" ? "openrouter" : "anthropic";
  let model = override?.model ?? house.model ?? (provider === def.provider ? def.model : provider === "anthropic" ? FALLBACK_ANTHROPIC : def.model);
  if (provider === "anthropic" && !/^claude-/.test(model)) model = def.provider === "anthropic" ? def.model : fallbackOf(task).model;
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
 *   instagram  → an Instagram Graph API token       (vault {access_token}; shared instagram_graph_token; INSTAGRAM_GRAPH_TOKEN)
 *   youtube    → a YouTube Data API v3 key          (vault {api_key};   shared youtube_api_key; YOUTUBE_API_KEY)
 *   dataforseo → the ready `Authorization: Basic` value, base64(login:password). A stored value that is
 *                already that base64 blob is used as it is — never encoded twice (vault {login, api_key};
 *                shared dfs_login + dfs_api_key; DATAFORSEO_LOGIN + DATAFORSEO_PASSWORD).
 */
export type ServiceKind = "apify" | "windsor" | "dataforseo" | "instagram" | "youtube";
export async function serviceKey(tenantId: string, kind: ServiceKind): Promise<string | null> {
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
  if (kind === "instagram") return cleanSecret(cred?.secret?.access_token ?? cred?.secret?.api_key) || cleanSecret(str(shared.instagram_graph_token)) || cleanSecret(process.env.INSTAGRAM_GRAPH_TOKEN) || null;
  if (kind === "youtube") return cleanSecret(cred?.secret?.api_key) || cleanSecret(str(shared.youtube_api_key)) || cleanSecret(process.env.YOUTUBE_API_KEY) || null;
  const own = cred?.secret?.api_token ?? cred?.secret?.api_key;
  if (own) return cleanKey(kind, own) || null;
  const v = kind === "apify" ? shared.apify_token : shared.windsor_api_key;
  if (typeof v === "string" && v.trim()) return cleanKey(kind, v) || null;
  return cleanKey(kind, kind === "apify" ? process.env.APIFY_TOKEN : process.env.WINDSOR_API_KEY) || null;
}

export async function llmStatus(tenantId: string) {
  const [or, an] = await Promise.all([providerKey(tenantId, "openrouter"), providerKey(tenantId, "anthropic")]);
  return { off: process.env.PAM_LLM === "off", openrouter: !!or, anthropic: !!an };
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
 *   2. the same model again with twice the output room and a stricter format reminder (for a reply that was cut off)
 *   3. for an OpenRouter model: the two models closest to it in class in OpenRouter's catalogue (llm-peers.ts)
 *   4. the task's named FALLBACK model (marked `named`) — also where a malformed JSON reply is retried, once
 *   5. with one key only: a different model on the same key
 * An Anthropic-only call (first-party data) gets Anthropic steps and nothing else.
 * A model that is resting after repeated failures is left out, so later calls go straight to its stand-in.
 */
const PEERS_SLOT = "(closest models in the catalogue)";
type LadderStep = Step & { named?: boolean };
async function ladder(tenantId: string, task: TaskKey, route: Route, key: string, anthropicOnly: boolean): Promise<LadderStep[]> {
  const roomy = { ...route, maxTokens: Math.min(route.maxTokens * 2, 64000) };
  const steps: LadderStep[] = [{ route, key }, { route: roomy, key }];
  const fb = fallbackOf(task, route.model);
  if (route.provider === "anthropic") {
    // The named fallback is another Claude model on the same key (Opus ↔ Sonnet, Haiku → Sonnet).
    const alt = fb.provider === "anthropic" && fb.model !== route.model ? fb.model : route.model === SONNET ? OPUS : SONNET;
    steps.push({ key, named: true, route: { ...roomy, model: alt, fallback: true } });
    // Public-data tasks may also cross to the other lab; first-party tasks never do.
    if (!anthropicOnly && !route.fallback) {
      const orKey = await providerKey(tenantId, "openrouter");
      if (orKey) steps.push({ key: orKey, route: { ...roomy, provider: "openrouter", model: dotted(route.model), fallback: true } });
    }
    return steps;
  }
  if (anthropicOnly) return []; // unreachable by construction (the route was forced to Anthropic); kept so a mistake cannot leak
  // A placeholder: the stand-ins are only looked up if the call gets this far, so a call that works first time never waits for the catalogue.
  if (!route.fallback) steps.push({ key, route: { ...roomy, model: PEERS_SLOT, fallback: true } });
  const anKey = route.fallback ? null : await providerKey(tenantId, "anthropic");
  if (anKey) steps.push({ key: anKey, named: true, route: { ...roomy, provider: "anthropic", model: fb.model, effort: "low", fallback: true } });
  // A workspace with no Anthropic key: OpenRouter's own Claude stand-in is the fallback.
  else if (!route.fallback && route.model !== OR_STANDIN) steps.push({ key, named: true, route: { ...roomy, model: OR_STANDIN, fallback: true } });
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
  /** Keep this call on Anthropic's own API whatever the route or the fallback ladder says (first-party data). Defaults to the task's `firstParty`. */
  anthropicOnly?: boolean;
}): Promise<LLMResult> {
  assertNoRawRows(opts.prompt);
  if (process.env.PAM_LLM === "off") throw new LLMUnavailable("openrouter", "Model calls are switched off (PAM_LLM=off)", "Unset PAM_LLM to use models.");
  // First-party data never leaves Anthropic's own API: the default is the task's flag, and a caller can only tighten it for a public task.
  const anthropicOnly = TASKS[opts.task].firstParty || opts.anthropicOnly === true;
  let route = await resolveRoute(opts.tenantId, opts.task, opts.override, anthropicOnly);
  let key = await providerKey(opts.tenantId, route.provider);
  if (!key && route.provider === "openrouter") {
    const alt = await providerKey(opts.tenantId, "anthropic");
    if (alt) {
      key = alt;
      route = { ...route, provider: "anthropic", model: fallbackOf(opts.task, route.model).model, effort: "low", fallback: true };
    }
  }
  // The reverse stand-in — a PUBLIC-data Anthropic task with only an OpenRouter key runs the same Claude model through
  // OpenRouter. Never for an Anthropic-only call: without an Anthropic key such a step is written from the numbers.
  if (!key && route.provider === "anthropic" && !anthropicOnly) {
    const alt = await providerKey(opts.tenantId, "openrouter");
    if (alt) {
      key = alt;
      route = { ...route, provider: "openrouter", model: dotted(route.model), fallback: true };
    }
  }
  if (!key) {
    throw new LLMUnavailable(
      route.provider,
      anthropicOnly ? "No Anthropic API key is configured, and this step may carry the client's own data, which is sent to Anthropic only" : `No ${route.provider === "anthropic" ? "Anthropic" : "OpenRouter"} API key configured`,
      "Add it in Settings → Keys. Until then this step writes its document from the computed numbers alone.",
    );
  }
  // The house OpenRouter names are checked against the live catalogue: a renamed or superseded model is replaced by the current one of its family.
  if (route.provider === "openrouter") route = { ...route, model: await liveModel(route.model).catch(() => route.model) };
  const system = opts.json ? `${opts.system}\n\nRespond with a single JSON object only — no prose before or after it, no code fences.` : opts.system;
  // The same stand-in is never tried twice, and a resting model is skipped while anything else is left to try.
  const steps = withoutResting((await ladder(opts.tenantId, opts.task, route, key, anthropicOnly)).filter((x, n, all) => n < 2 || all.findIndex((y) => y.route.provider === x.route.provider && y.route.model === x.route.model) === n))
    .filter((x) => !anthropicOnly || x.route.provider === "anthropic");
  if (!steps.length) throw new LLMUnavailable("anthropic", "This step may carry the client's own data and no Anthropic route is available for it", "Add an Anthropic key in Settings → Keys.");
  let malformedRetried = false;
  const dead = new Set<string>();
  let best: LLMResult | null = null;
  let first: Error | null = null;
  let offlineWaits = 0;
  for (let i = 0; i < steps.length; i++) {
    if (steps[i].route.model === PEERS_SLOT) {
      const slot = steps[i];
      const have = new Set(steps.map((x) => `${x.route.provider}|${x.route.model}`));
      const peers = anthropicOnly ? [] : (await peersOf(route.model, { n: 2, json: !!opts.json })).filter((m) => !have.has(`openrouter|${m}`));
      steps.splice(i, 1, ...peers.map((m) => ({ key: slot.key, route: { ...slot.route, model: m } })));
      i--;
      continue;
    }
    const { route: rt, key: k } = steps[i];
    if (anthropicOnly && rt.provider !== "anthropic") continue; // belt and braces: nothing first-party is ever sent elsewhere
    if (dead.has(`key|${rt.provider}`) || dead.has(`${rt.provider}|${rt.model}`)) continue;
    // A model this account cannot use (banned, removed, no endpoint) is not tried again for six hours — by any agent.
    if ((refused.get(`${rt.provider}|${rt.model}`) ?? 0) > Date.now()) { dead.add(`${rt.provider}|${rt.model}`); continue; }
    const sysText = i > 0 && opts.json ? system + RETRY_NOTE : system;
    let raw: Raw;
    try {
      raw = rt.provider === "anthropic" ? await callAnthropic(k, rt, sysText, opts.prompt) : await callOpenRouter(k, rt, sysText, opts.prompt, !!opts.json, !!opts.json, anthropicOnly);
    } catch (e) {
      first ??= e as Error;
      console.error(`[llm ${opts.task}] attempt ${i + 1} of ${steps.length} (${rt.model}): ${(e as Error).message}`);
      // Nothing could be reached (the computer slept, the network dropped): wait for it and ask the same model again,
      // without spending an attempt. At most three such waits per call.
      const { isUnreachable, isOnline, waitOnline } = await import("./awake");
      if (isUnreachable(e) && offlineWaits < 3 && !(await isOnline())) {
        offlineWaits++;
        if (await waitOnline()) { i--; continue; }
      }
      // The model itself failed (gone, timed out, overloaded) — not the key, the network or this one request: count it.
      if (!(e instanceof LLMUnavailable) && !/couldn't reach|declined this request|rejected the request/i.test((e as Error).message)) modelFailed(rt.provider, rt.model, /not found|\b404\b|no endpoints? found|not a valid model|is banned|does not exist/i.test((e as Error).message));
      if (e instanceof LLMUnavailable) dead.add(`key|${rt.provider}`);
      else if (e instanceof Skip) dead.add(`${rt.provider}|${rt.model}`);
      else if (/\b(403|404)\b|is banned|not a valid model|no endpoints? found|model.{0,20}not (found|available)|does not exist/i.test((e as Error).message)) {
        // Asking the same model again cannot help, and waiting only costs time: go straight to the next model.
        dead.add(`${rt.provider}|${rt.model}`);
        refused.set(`${rt.provider}|${rt.model}`, Date.now() + 6 * 3600_000);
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
    // A malformed JSON reply is retried ONCE, on the task's fallback model — asking the same model again rarely helps.
    if (opts.json && why === "The model returned malformed JSON") {
      if (malformedRetried) break;
      malformedRetried = true;
      const next = steps.findIndex((x, n) => n > i && (x as LadderStep).named && x.route.model !== rt.model);
      if (next < 0) break;
      i = next - 1;
    }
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
  const tin = msg.usage.input_tokens + (msg.usage.cache_read_input_tokens ?? 0) + (msg.usage.cache_creation_input_tokens ?? 0);
  const tout = msg.usage.output_tokens;
  return {
    text,
    truncated: msg.stop_reason === "max_tokens",
    provider: "anthropic",
    model: msg.model,
    tokensIn: tin,
    tokensOut: tout,
    costUsd: await priced("anthropic", msg.model || route.model, tin, tout),
    ms: Date.now() - t0,
  };
}

async function callOpenRouter(key: string, route: Route, system: string, prompt: string, json: boolean, formatted = json, anthropicOnly = false): Promise<Raw> {
  // The last line of defence of the first-party rule: this function is the only place a prompt can leave for OpenRouter.
  if (anthropicOnly) throw new LLMUnavailable("anthropic", "This step may carry the client's own data and is sent to Anthropic only", "Add an Anthropic key in Settings → Keys.");
  const t0 = Date.now();
  let res: Response;
  try {
    res = await steadyFetch("OpenRouter", "https://openrouter.ai/api/v1/chat/completions", {
      method: "POST",
      signal: AbortSignal.timeout(180_000),
      headers: { authorization: `Bearer ${key}`, "content-type": "application/json", "x-title": "Performance Audit Manager" },
      body: JSON.stringify({
        model: route.model,
        max_tokens: route.maxTokens + OR_REASONING_ROOM,
        messages: [{ role: "system", content: system }, { role: "user", content: prompt }],
        ...(formatted ? { response_format: { type: "json_object" } } : {}),
        // Only providers that keep nothing: zero data retention and no collection of prompts. A model without such a
        // provider answers 404 ("no endpoints found") and the call moves to the next model — the policy is never relaxed.
        provider: { zdr: true, data_collection: "deny" },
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
  if (res.status === 400 && formatted && !/data policy|zdr|data_collection|no endpoints/i.test(body.error?.message ?? "")) return callOpenRouter(key, route, system, prompt, json, false);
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
    // What OpenRouter says it charged; otherwise the catalogue's live price for the model that answered.
    costUsd: typeof body.usage?.cost === "number" ? body.usage.cost : await priced("openrouter", body.model ?? route.model, body.usage?.prompt_tokens ?? 0, body.usage?.completion_tokens ?? 0),
    ms: Date.now() - t0,
  };
}

/**
 * Cost of a call from live prices: the catalogue's current price for the model (for a Claude model, OpenRouter lists
 * Anthropic's own list price), else the table above. null when the model is in neither.
 */
async function priced(provider: Provider, model: string, tokensIn: number, tokensOut: number): Promise<number | null> {
  const live = await livePrice(provider === "anthropic" ? dotted(model) : model).catch(() => null);
  const table = ANTHROPIC_MODELS.find((m) => m.id === model) ?? ANTHROPIC_MODELS.find((m) => dotted(m.id) === model);
  const p = live ?? (table ? { inPerM: table.inPerM, outPerM: table.outPerM } : null);
  return p ? (tokensIn * p.inPerM + tokensOut * p.outPerM) / 1e6 : null;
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
