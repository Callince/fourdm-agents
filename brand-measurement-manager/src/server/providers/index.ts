import "server-only";
import crypto from "node:crypto";
import { sysOne, tx } from "../db";
import { serviceKey } from "../llm";
import { steadyFetch } from "../steady";
import { allowance, estimateDfs, reserve, settle, type BudgetRefusal } from "./budget";
import { dfsLoginOf } from "./keys";

/**
 * Provider clients: DataForSEO and Apify (paid, metered), and the free official APIs — PageSpeed Insights,
 * Instagram Graph (Business Discovery) and YouTube Data v3.
 *
 * Rules every client follows:
 *  - refuses with ProviderUnavailable when BMM_PROVIDERS=off, when the brand is the demo brand, when no key is
 *    saved, and when the provider rejects the key / is out of credit / the plan lacks the endpoint;
 *  - every successful answer is stored in api_cache (brand + provider + sha256(endpoint + request)) and served
 *    from there for `ttlHours` (default 7 days) — the same request is never paid for, or fetched, twice;
 *  - every PAID call is reserved against the run's cost cap before it is sent and settled with what the service
 *    charged afterwards (providers/budget.ts); a call the cap or the line's allowance cannot cover is refused
 *    with reason "budget" and nothing is spent;
 *  - a key never appears in an error, a log line or the cache.
 *
 * NOT exercised against the live providers in this build (no paid or outward call was allowed): request and
 * response shapes follow the providers' published documentation and are unit-tested with a stubbed fetch
 * (scripts/a-test.mts).
 */

export type ProviderName = "dataforseo" | "apify" | "pagespeed" | "instagram" | "youtube";
export type UnavailableReason = "off" | "demo" | "no_key" | "rejected" | "no_credit" | "plan" | "budget" | "error";

const LABEL: Record<ProviderName, string> = { dataforseo: "DataForSEO", apify: "Apify", pagespeed: "PageSpeed Insights", instagram: "Instagram Graph API", youtube: "YouTube Data API" };

export class ProviderUnavailable extends Error {
  constructor(public provider: ProviderName, public reason: UnavailableReason, message: string, public hint: string = "") {
    super(message);
    this.name = "ProviderUnavailable";
  }
}

const DEFAULT_TTL_H = 7 * 24;
const DFS = "https://api.dataforseo.com";
const APIFY = "https://api.apify.com";
const GRAPH = "https://graph.facebook.com/v23.0";
const YT = "https://www.googleapis.com/youtube/v3";

// ───────────── gate + cache ─────────────

async function isDemo(tenantId: string) {
  return !!(await sysOne<{ is_demo: boolean }>(`select is_demo from tenants where id = $1`, [tenantId]))?.is_demo;
}

/** Throws when calls are switched off or the brand is the demo brand. */
async function gate(tenantId: string, provider: ProviderName) {
  if (process.env.BMM_PROVIDERS === "off") throw new ProviderUnavailable(provider, "off", `${LABEL[provider]} calls are switched off (BMM_PROVIDERS=off)`, "Remove BMM_PROVIDERS=off from the environment to allow these calls.");
  if (await isDemo(tenantId)) throw new ProviderUnavailable(provider, "demo", `${LABEL[provider]} is not called for the demo brand`, "The demo brand runs on bundled demo data. Create a brand from a brief to use live sources.");
}

/** Stable JSON: keys sorted, so the same request always hashes the same. */
export function canonical(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(canonical).join(",")}]`;
  if (v && typeof v === "object") return `{${Object.keys(v as object).sort().filter((k) => (v as Record<string, unknown>)[k] !== undefined).map((k) => `${JSON.stringify(k)}:${canonical((v as Record<string, unknown>)[k])}`).join(",")}}`;
  return JSON.stringify(v ?? null);
}
export const cacheHash = (endpoint: string, request: unknown) => crypto.createHash("sha256").update(`${endpoint}\n${canonical(request)}`).digest("hex");

async function cacheGet<T>(tenantId: string, provider: string, endpoint: string, request: unknown, ttlHours: number): Promise<{ response: T; cost_usd: number | null } | null> {
  return tx([tenantId], (q) =>
    q.one<{ response: T; cost_usd: number | null }>(
      `select response, cost_usd::float8 cost_usd from api_cache where tenant_id = $1 and provider = $2 and key_hash = $3 and fetched_at > now() - make_interval(hours => $4::int)`,
      [tenantId, provider, cacheHash(endpoint, request), Math.max(0, Math.round(ttlHours))]));
}
async function cachePut(tenantId: string, provider: string, endpoint: string, request: unknown, response: unknown, costUsd: number | null) {
  await tx([tenantId], (q) =>
    q.q(
      `insert into api_cache (tenant_id, provider, endpoint, key_hash, request, response, cost_usd, fetched_at) values ($1,$2,$3,$4,$5::jsonb,$6::jsonb,$7,now())
       on conflict (tenant_id, provider, key_hash) do update set request = excluded.request, response = excluded.response, cost_usd = excluded.cost_usd, fetched_at = now()`,
      [tenantId, provider, endpoint, cacheHash(endpoint, request), JSON.stringify(request ?? null), JSON.stringify(response ?? null), costUsd])).catch((e) => console.error(`[providers] could not store a ${provider} answer in the cache:`, (e as Error).message));
}

type Http = { ok: boolean; status: number; json: unknown; text: string };
async function http(provider: ProviderName, url: string, init: RequestInit & { timeoutMs?: number }, kind: "paid" | "free" = "paid"): Promise<Http> {
  let r: Response;
  try {
    r = await steadyFetch(LABEL[provider], url, init, kind === "paid" ? { timeoutMs: init.timeoutMs ?? 120_000, kind: "paid" } : { timeoutMs: init.timeoutMs ?? 60_000 });
  } catch (e) {
    const timeout = (e as Error).name === "TimeoutError" || (e as Error).name === "AbortError";
    throw new ProviderUnavailable(provider, "error", timeout ? `${LABEL[provider]} did not answer in time` : `Couldn't reach ${LABEL[provider]}`, "Check the connection and try again.");
  }
  const text = await r.text();
  let json: unknown = null;
  try {
    json = JSON.parse(text);
  } catch {}
  return { ok: r.ok, status: r.status, json, text };
}
const rec = (v: unknown): Record<string, unknown> => (v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {});
const arr = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
const num = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : typeof v === "string" && v.trim() !== "" && Number.isFinite(Number(v)) ? Number(v) : null);
const hide = (text: string, secret: string | null | undefined) => (secret ? text.split(secret).join("•••") : text);

const BUDGET_HINT = "Nothing more is spent on this in the run. What was already pulled is stored and reused free of charge; a deeper run or a higher cap (never above $2.50) allows more.";
function budgetWhy(label: string, hold: BudgetRefusal, est: number) {
  const usd = (v: number) => `$${v.toFixed(2)}`;
  return hold.agentCap != null && hold.agentSpent + est > hold.agentCap + 1e-9
    ? `${label}: this line of the run's plan has used ${usd(hold.agentSpent)} of its ${usd(hold.agentCap)} allowance`
    : `${label}: the run's cost cap of ${usd(hold.budget)} is reached (${usd(hold.runSpent)} spent)`;
}

// ───────────── DataForSEO ─────────────

const DFS_HINT = {
  no_key: "Add the DataForSEO login and API password on Connect accounts (or in Settings → Keys).",
  rejected: "DataForSEO did not accept the login + password. Copy both again from app.dataforseo.com → API Access. If you pasted the base64 value from their cURL example, paste it alone in the password box.",
  no_credit: "Top up the DataForSEO balance at app.dataforseo.com → Billing, then run again.",
  plan: "This DataForSEO account has no access to that API. Enable it at app.dataforseo.com (some APIs need activating or a minimum commitment).",
};

/** Map a DataForSEO status code (top-level or task-level) to a reason. 2xxxx = fine. */
export function dfsReason(code: number, message: string): UnavailableReason | null {
  if (code >= 20000 && code < 30000) return null;
  if (code === 40100 || /not authorized|authenticat/i.test(message)) return "rejected";
  if (code === 40200 || code === 40210 || /payment required|insufficient funds|balance/i.test(message)) return "no_credit";
  if (code === 40201 || code === 40204 || code === 40104 || /access denied|subscription|not (?:enabled|activated)|verify your account/i.test(message)) return "plan";
  return "error";
}

/**
 * One DataForSEO task. `path` e.g. "/v3/dataforseo_labs/google/ranked_keywords/live"; `payload` is ONE task
 * object. result = tasks[0].result ?? []. costUsd is what DataForSEO charged (null when it reported none).
 */
export async function dfs<T = unknown>(tenantId: string, path: string, payload: Record<string, unknown>, opts: { ttlHours?: number } = {}): Promise<{ result: T[]; cached: boolean; costUsd: number | null }> {
  await gate(tenantId, "dataforseo");
  const hit = await cacheGet<T[]>(tenantId, "dataforseo", path, payload, opts.ttlHours ?? DEFAULT_TTL_H);
  if (hit) return { result: Array.isArray(hit.response) ? hit.response : [], cached: true, costUsd: 0 };
  const token = await serviceKey(tenantId, "dataforseo");
  if (!token) throw new ProviderUnavailable("dataforseo", "no_key", "No DataForSEO login and password are saved", DFS_HINT.no_key);
  // The cost governor: reserve this call's estimated cost against the run's cap before anything is sent.
  const est = estimateDfs(path, payload);
  const hold = reserve(tenantId, est, "dataforseo", "dataforseo");
  if (!("runId" in hold)) throw new ProviderUnavailable("dataforseo", "budget", budgetWhy("DataForSEO", hold, est), BUDGET_HINT);
  let settled = false;
  const done = (actual: number | null, failed = false) => { if (!settled) { settled = true; settle(tenantId, hold, path, actual, failed); } };
  let r: Http;
  try {
    r = await http("dataforseo", `${DFS}${path}`, { method: "POST", headers: { authorization: `Basic ${token}`, "content-type": "application/json" }, body: JSON.stringify([payload]), timeoutMs: 180_000 });
  } catch (e) {
    done(null, true);
    throw e;
  }
  const j = rec(r.json);
  const top = num(j.status_code) ?? (r.ok ? 20000 : r.status === 401 ? 40100 : r.status === 402 ? 40200 : 50000);
  const topMsg = String(j.status_message ?? `HTTP ${r.status}`);
  const fail = (reason: UnavailableReason, msg: string): never => {
    done(num(rec(arr(j.tasks)[0]).cost) ?? num(j.cost) ?? 0);
    throw new ProviderUnavailable("dataforseo", reason, `DataForSEO ${path}: ${msg.slice(0, 240)}`, reason === "error" ? "" : DFS_HINT[reason as keyof typeof DFS_HINT] ?? "");
  };
  const topReason = dfsReason(top, topMsg);
  if (topReason) fail(topReason, topMsg);
  const task = rec(arr(j.tasks)[0]);
  if (!Object.keys(task).length) fail("error", "the answer held no task");
  const tCode = num(task.status_code) ?? 20000;
  const tMsg = String(task.status_message ?? "");
  const tReason = dfsReason(tCode, tMsg);
  if (tReason) fail(tReason, tMsg || `task status ${tCode}`);
  const result = (Array.isArray(task.result) ? task.result : []) as T[];
  const costUsd = num(task.cost) ?? num(j.cost);
  done(costUsd);
  await cachePut(tenantId, "dataforseo", path, payload, result, costUsd);
  return { result, cached: false, costUsd };
}

/** A free DataForSEO listing (GET), e.g. the models an AI engine endpoint offers. Gated and cached like every call; costs nothing. */
export async function dfsList<T = unknown>(tenantId: string, path: string, opts: { ttlHours?: number } = {}): Promise<T[]> {
  await gate(tenantId, "dataforseo");
  const hit = await cacheGet<T[]>(tenantId, "dataforseo", path, {}, opts.ttlHours ?? 24);
  if (hit) return Array.isArray(hit.response) ? hit.response : [];
  const token = await serviceKey(tenantId, "dataforseo");
  if (!token) throw new ProviderUnavailable("dataforseo", "no_key", "No DataForSEO login and password are saved", DFS_HINT.no_key);
  const r = await http("dataforseo", `${DFS}${path}`, { method: "GET", headers: { authorization: `Basic ${token}` }, timeoutMs: 30_000 });
  const j = rec(r.json);
  const reason = dfsReason(num(j.status_code) ?? (r.ok ? 20000 : 50000), String(j.status_message ?? ""));
  if (reason) throw new ProviderUnavailable("dataforseo", reason, `DataForSEO ${path}: ${String(j.status_message ?? `HTTP ${r.status}`).slice(0, 240)}`, "");
  const result = (Array.isArray(rec(arr(j.tasks)[0]).result) ? rec(arr(j.tasks)[0]).result : []) as T[];
  await cachePut(tenantId, "dataforseo", path, {}, result, 0);
  return result;
}

// ───────────── Apify ─────────────

const APIFY_HINT = {
  no_key: "Add the Apify API token on Connect accounts (or in Settings → Keys).",
  rejected: "Apify did not accept the token. Copy it again from Apify Console → Settings → API & Integrations.",
  no_credit: "The Apify account has reached its monthly usage limit. Raise the limit or wait for the cycle to reset (Apify Console → Billing → Limits).",
  plan: "This Apify account cannot run that actor (a rented actor needs renting first, or the plan does not allow it).",
};

export function apifyReason(status: number, type: string, message: string): UnavailableReason | null {
  if (status >= 200 && status < 300) return null;
  if (status === 401 || /token-not-(?:provided|valid)|user-or-token-not-found/i.test(type)) return "rejected";
  if (status === 402 || /usage-hard-limit|not-enough-usage|insufficient|limit-exceeded/i.test(`${type} ${message}`)) return "no_credit";
  if (status === 403 || /actor-is-not-rented|permission|not-allowed/i.test(`${type} ${message}`)) return "plan";
  return "error";
}

/**
 * What a finished run cost, from the run object Apify returns (pure — exported for the tests):
 *   pay per event  → Σ charged events × that event's price (the developer pays the platform usage);
 *   pay per result → dataset items × the price per item;
 *   otherwise      → the platform usage of the run (`usageTotalUsd`).
 * null when the run reports none of these — the reservation's estimate then stands.
 */
export function apifyCost(run: unknown, items: number): number | null {
  const r = rec(run);
  const pricing = rec(r.pricingInfo);
  const model = String(pricing.pricingModel ?? "");
  if (model === "PAY_PER_EVENT") {
    const prices = rec(rec(pricing.pricingPerEvent).actorChargeEvents);
    const counts = rec(r.chargedEventCounts);
    let total = 0, known = false;
    for (const [ev, n] of Object.entries(counts)) {
      const price = num(rec(prices[ev]).eventPriceUsd);
      if (price != null && num(n) != null) { total += price * num(n)!; known = true; }
    }
    if (known) return Math.round(total * 1e6) / 1e6;
  }
  if (model === "PRICE_PER_DATASET_ITEM") {
    const each = num(pricing.pricePerUnitUsd);
    if (each != null) return Math.round(each * items * 1e6) / 1e6;
  }
  return num(r.usageTotalUsd);
}

const TERMINAL = new Set(["SUCCEEDED", "FAILED", "ABORTED", "TIMED-OUT"]);
/** The lowest memory an actor run is started with. An actor that needs more says so and is started once more at its own default. */
const APIFY_MIN_MEMORY = 256;

/**
 * Run an actor ONCE for a job and return its dataset items, metered against the run's cost cap.
 *   line          the plan line this job belongs to ("apify:meta_ads", "apify:google_ads", …) — its allowance applies
 *   estUsd        an upper bound for the job (items × the listed price per item + the start charge)
 *   memoryMbytes  defaults to the lowest setting
 * The estimate is reserved first (refused → ProviderUnavailable "budget"); Apify is told the same ceiling
 * (`maxTotalChargeUsd`), so a pay-per-event actor stops itself at it; afterwards the reservation is replaced by what
 * the run really cost. All competitors of a job belong in ONE call — the per-run start charge is then paid once.
 */
export async function apifyRun<T = unknown>(
  tenantId: string, actor: string, input: Record<string, unknown>,
  opts: { ttlHours?: number; maxItems?: number; timeoutSecs?: number; line?: string; estUsd?: number; memoryMbytes?: number } = {},
): Promise<{ items: T[]; cached: boolean; costUsd: number | null }> {
  await gate(tenantId, "apify");
  const request = { input, maxItems: opts.maxItems ?? null };
  const hit = await cacheGet<T[]>(tenantId, "apify", actor, request, opts.ttlHours ?? DEFAULT_TTL_H);
  if (hit) return { items: Array.isArray(hit.response) ? hit.response : [], cached: true, costUsd: 0 };
  const token = await serviceKey(tenantId, "apify");
  if (!token) throw new ProviderUnavailable("apify", "no_key", "No Apify API token is saved", APIFY_HINT.no_key);

  const line = opts.line ?? "apify";
  // Without an estimate from the caller: a cent per requested item, never under five cents.
  const est = Math.max(0.001, opts.estUsd ?? Math.max(0.05, (opts.maxItems ?? 50) * 0.01));
  const hold = reserve(tenantId, est, "apify", line);
  if (!("runId" in hold)) throw new ProviderUnavailable("apify", "budget", budgetWhy("Apify", hold, est), BUDGET_HINT);
  let settled = false;
  const done = (actual: number | null, failed = false) => { if (!settled) { settled = true; settle(tenantId, hold, `apify:${actor}`, actual, failed); } };
  const h = { authorization: `Bearer ${token}`, "content-type": "application/json" };
  const refuse = (r: Http, what: string): never => {
    const err = rec(rec(r.json).error);
    const why = apifyReason(r.status, String(err.type ?? ""), String(err.message ?? "")) ?? "error";
    throw new ProviderUnavailable("apify", why, `Apify ${actor}: ${hide(String(err.message ?? `${what} (HTTP ${r.status})`), token).slice(0, 240)}`, why === "error" ? "" : APIFY_HINT[why as keyof typeof APIFY_HINT] ?? "");
  };
  let runId = "";
  try {
    const timeout = Math.max(30, Math.min(opts.timeoutSecs ?? 300, 1800));
    // What may still be spent on this line right now is the hard ceiling Apify is given for the run.
    const ceiling = Math.max(0.01, Math.min(est * 1.25, est + (allowance(line)?.left ?? est * 0.25)));
    const start = async (memory: number | null) => {
      const qs = new URLSearchParams({ timeout: String(timeout), waitForFinish: "60", maxTotalChargeUsd: ceiling.toFixed(4) });
      if (memory) qs.set("memory", String(memory));
      if (opts.maxItems) qs.set("maxItems", String(opts.maxItems));
      return http("apify", `${APIFY}/v2/acts/${encodeURIComponent(actor.replace("/", "~"))}/runs?${qs}`, { method: "POST", headers: h, body: JSON.stringify(input), timeoutMs: 90_000 });
    };
    let r = await start(opts.memoryMbytes ?? APIFY_MIN_MEMORY);
    // The actor's own minimum is above the lowest setting: start it once at its default instead (still one run for the job).
    if (!r.ok && r.status === 400 && /memory/i.test(String(rec(rec(r.json).error).message ?? ""))) r = await start(null);
    if (!r.ok) refuse(r, "the run could not be started");
    let run = rec(rec(r.json).data);
    runId = String(run.id ?? "");
    if (!runId) throw new ProviderUnavailable("apify", "error", `Apify ${actor}: the answer held no run`);
    const deadline = Date.now() + (timeout + 60) * 1000;
    while (!TERMINAL.has(String(run.status)) && Date.now() < deadline) {
      const p = await http("apify", `${APIFY}/v2/actor-runs/${runId}?waitForFinish=60`, { headers: h, timeoutMs: 90_000 });
      if (!p.ok) refuse(p, "the run could not be followed");
      run = rec(rec(p.json).data);
    }
    const status = String(run.status);
    if (!TERMINAL.has(status)) {
      // Still running past its time: end it so it cannot keep charging.
      await http("apify", `${APIFY}/v2/actor-runs/${runId}/abort`, { method: "POST", headers: h, timeoutMs: 30_000 }).catch(() => null);
      done(apifyCost(run, 0));
      throw new ProviderUnavailable("apify", "error", `Apify ${actor}: the run did not finish within ${timeout}s and was stopped`);
    }
    const ds = String(run.defaultDatasetId ?? "");
    const qs = new URLSearchParams({ format: "json", clean: "true" });
    if (opts.maxItems) qs.set("limit", String(opts.maxItems));
    const d = ds ? await http("apify", `${APIFY}/v2/datasets/${ds}/items?${qs}`, { headers: h, timeoutMs: 180_000 }) : null;
    const items = (d && Array.isArray(d.json) ? d.json : []) as T[];
    const costUsd = apifyCost(run, items.length);
    done(costUsd);
    // A run that stopped early (its charge ceiling, a time-out) still returned what it had: partial items are kept and said to be partial by the caller's own count.
    if (status !== "SUCCEEDED" && !items.length) throw new ProviderUnavailable("apify", "error", `Apify ${actor}: the run ended as ${status.toLowerCase()} with no items${run.statusMessage ? ` — ${hide(String(run.statusMessage), token).slice(0, 160)}` : ""}`);
    await cachePut(tenantId, "apify", actor, request, items, costUsd);
    return { items, cached: false, costUsd: costUsd ?? est };
  } catch (e) {
    // Nothing started → nothing is owed; a run that started keeps its reservation unless a real cost was settled above.
    done(null, !runId);
    throw e;
  }
}

// ───────────── PageSpeed Insights (free; lab = Lighthouse, field = Chrome UX Report) ─────────────

/** Pure parser — exported for the tests. Missing metrics are null, never 0. */
export function parsePagespeed(json: unknown): { lab: Record<string, number | null>; field: Record<string, number | null> | null } {
  const j = rec(json);
  const lh = rec(j.lighthouseResult);
  const briefs = rec(lh.briefs);
  const a = (id: string) => num(rec(briefs[id]).numericValue);
  const score = num(rec(rec(lh.categories).performance).score);
  const lab = {
    performance: score == null ? null : Math.round(score * 100),
    lcp: a("largest-contentful-paint"), cls: a("cumulative-layout-shift"), tbt: a("total-blocking-time"), fcp: a("first-contentful-paint"),
    si: a("speed-index"), ttfb: a("server-response-time"), tti: a("interactive"),
  };
  const le = rec(j.loadingExperience);
  const m = rec(le.metrics);
  const p = (id: string) => num(rec(m[id]).percentile);
  const cls = p("CUMULATIVE_LAYOUT_SHIFT_SCORE");
  const field = Object.keys(m).length
    ? { lcp: p("LARGEST_CONTENTFUL_PAINT_MS"), inp: p("INTERACTION_TO_NEXT_PAINT"), cls: cls == null ? null : cls / 100, fcp: p("FIRST_CONTENTFUL_PAINT_MS"), ttfb: p("EXPERIMENTAL_TIME_TO_FIRST_BYTE") }
    : null;
  return { lab, field };
}

/** Lab timings are milliseconds (cls is unitless); field values are the 75th percentile of real Chrome users, or null when Google has too little data for the URL. */
export async function pagespeed(tenantId: string, url: string, strategy: "mobile" | "desktop" = "mobile"): Promise<{ lab: Record<string, number | null>; field: Record<string, number | null> | null; cached: boolean }> {
  await gate(tenantId, "pagespeed");
  const request = { url, strategy };
  const hit = await cacheGet<{ lab: Record<string, number | null>; field: Record<string, number | null> | null }>(tenantId, "pagespeed", "runPagespeed", request, DEFAULT_TTL_H);
  if (hit?.response?.lab) return { ...hit.response, cached: true };
  const qs = new URLSearchParams({ url, strategy, category: "performance" });
  const key = process.env.PAGESPEED_API_KEY?.trim();
  if (key) qs.set("key", key);
  const r = await http("pagespeed", `https://www.googleapis.com/pagespeedonline/v5/runPagespeed?${qs}`, { timeoutMs: 120_000 }, "free");
  if (!r.ok) {
    const msg = String(rec(rec(r.json).error).message ?? `HTTP ${r.status}`);
    throw new ProviderUnavailable("pagespeed", r.status === 429 ? "no_credit" : "error", `PageSpeed Insights: ${hide(msg, key).slice(0, 200)}`, r.status === 429 ? "Google's free quota for PageSpeed was reached — it resets daily; set PAGESPEED_API_KEY for a higher quota." : "");
  }
  const out = parsePagespeed(r.json);
  await cachePut(tenantId, "pagespeed", "runPagespeed", request, out, 0);
  return { ...out, cached: false };
}

// ───────────── Instagram Graph API — Business Discovery (free, official) ─────────────
// Another professional account's public profile and media, read from the agency's OWN Instagram business account.
// Meta's documentation: IG User → business_discovery. Likes, comment counts and (for video) view counts are
// returned; saves and shares are not available for other accounts.

const IG_HINT = {
  no_key: "Add an Instagram Graph API token in Settings → Keys: a long-lived token of a Facebook user who manages an Instagram business account, with instagram_basic and pages_show_list.",
  rejected: "Meta did not accept the Instagram token (expired or revoked). Create a new long-lived token and save it in Settings → Keys.",
  no_credit: "Meta's rate limit for this token was reached. It resets within the hour.",
  plan: "The token lacks permission for Business Discovery (needs instagram_basic and a linked Instagram business account).",
};

export type IgMedia = { id: string; timestamp: string | null; media_type: string; caption: string; like_count: number | null; comments_count: number | null; permalink: string };
export type IgDiscovery = { profile: { followers: number | null; media_count: number | null }; media: IgMedia[] };

/** Meta Graph error → reason. Pure; exported for the tests. */
export function graphReason(status: number, error: unknown): UnavailableReason | null {
  const e = rec(error);
  if (status >= 200 && status < 300 && !Object.keys(e).length) return null;
  const code = num(e.code), type = String(e.type ?? "");
  if (code === 190 || type === "OAuthException" && /expired|invalid|session/i.test(String(e.message ?? ""))) return "rejected";
  if (code === 4 || code === 17 || code === 32 || code === 613 || status === 429) return "no_credit";
  if (code === 10 || code === 200 || code === 803 || status === 403) return "plan";
  return "error";
}

/** Pure parser of the business_discovery answer — exported for the tests. */
export function parseIgDiscovery(json: unknown): IgDiscovery {
  const b = rec(rec(json).business_discovery);
  const media = arr(rec(b.media).data).map((x) => {
    const m = rec(x);
    return { id: String(m.id ?? ""), timestamp: typeof m.timestamp === "string" ? m.timestamp : null, media_type: String(m.media_type ?? ""), caption: String(m.caption ?? "").slice(0, 2200),
      like_count: num(m.like_count), comments_count: num(m.comments_count), permalink: String(m.permalink ?? "") };
  }).filter((m) => m.id);
  return { profile: { followers: num(b.followers_count), media_count: num(b.media_count) }, media };
}

const gi = globalThis as unknown as { __bmmIgUser?: Map<string, string> };
const igUsers = (gi.__bmmIgUser ??= new Map<string, string>());
/** The Instagram business account the token reads from: the first one linked to a Page the token's user manages. */
async function igUserId(token: string): Promise<string> {
  const k = crypto.createHash("sha256").update(token).digest("hex").slice(0, 16);
  const have = igUsers.get(k);
  if (have) return have;
  const r = await http("instagram", `${GRAPH}/me/accounts?fields=instagram_business_account&limit=50&access_token=${encodeURIComponent(token)}`, { timeoutMs: 30_000 }, "free");
  const reason = graphReason(r.status, rec(r.json).error);
  if (reason) throw new ProviderUnavailable("instagram", reason, `Instagram Graph API: ${hide(String(rec(rec(r.json).error).message ?? `HTTP ${r.status}`), token).slice(0, 200)}`, reason === "error" ? "" : IG_HINT[reason as keyof typeof IG_HINT] ?? "");
  const id = arr(rec(r.json).data).map((p) => String(rec(rec(p).instagram_business_account).id ?? "")).find(Boolean);
  if (!id) throw new ProviderUnavailable("instagram", "plan", "Instagram Graph API: the token's user manages no Page with a linked Instagram business account", IG_HINT.plan);
  igUsers.set(k, id);
  return id;
}

export async function igBusinessDiscovery(tenantId: string, username: string, opts: { limit?: number } = {}): Promise<IgDiscovery & { cached: boolean }> {
  await gate(tenantId, "instagram");
  const user = String(username ?? "").trim().replace(/^@/, "").replace(/^https?:\/\/(www\.)?instagram\.com\//i, "").replace(/[/?#].*$/, "").toLowerCase();
  if (!/^[a-z0-9._]{1,30}$/.test(user)) throw new ProviderUnavailable("instagram", "error", `Instagram: "${String(username).slice(0, 60)}" is not an Instagram username`);
  const limit = Math.max(1, Math.min(Math.round(opts.limit ?? 30), 100));
  const request = { username: user, limit };
  const hit = await cacheGet<IgDiscovery>(tenantId, "instagram", "business_discovery", request, DEFAULT_TTL_H);
  if (hit?.response?.profile) return { ...hit.response, cached: true };
  const token = await serviceKey(tenantId, "instagram");
  if (!token) throw new ProviderUnavailable("instagram", "no_key", "No Instagram Graph API token is saved", IG_HINT.no_key);
  const me = await igUserId(token);
  const fields = `business_discovery.username(${user}){followers_count,media_count,media.limit(${limit}){id,timestamp,media_type,caption,like_count,comments_count,permalink}}`;
  const r = await http("instagram", `${GRAPH}/${me}?fields=${encodeURIComponent(fields)}&access_token=${encodeURIComponent(token)}`, { timeoutMs: 60_000 }, "free");
  const err = rec(rec(r.json).error);
  const reason = graphReason(r.status, err);
  if (reason) {
    // Subcode 2207013: no such professional account (private, personal, or misspelt) — a fact about the handle, not about the key.
    const missing = num(err.error_subcode) === 2207013 || /cannot be found|does not exist|not.*business/i.test(String(err.error_user_msg ?? err.message ?? ""));
    throw new ProviderUnavailable("instagram", missing ? "error" : reason, missing ? `Instagram: @${user} is not a public professional account (or the handle is wrong), so Business Discovery cannot read it` : `Instagram Graph API: ${hide(String(err.message ?? `HTTP ${r.status}`), token).slice(0, 200)}`, missing || reason === "error" ? "" : IG_HINT[reason as keyof typeof IG_HINT] ?? "");
  }
  const out = parseIgDiscovery(r.json);
  await cachePut(tenantId, "instagram", "business_discovery", request, out, 0);
  return { ...out, cached: false };
}

// ───────────── YouTube Data API v3 (free within the daily quota, official) ─────────────
// channels.list (statistics + the uploads playlist) → playlistItems.list → videos.list. One quota unit per call.

const YT_HINT = {
  no_key: "Add a YouTube Data API key in Settings → Keys (Google Cloud Console → APIs & Services → Credentials, with YouTube Data API v3 enabled).",
  rejected: "Google did not accept the YouTube Data API key. Check that the key exists and that YouTube Data API v3 is enabled for its project.",
  no_credit: "The YouTube Data API quota for today is used up. It resets at midnight Pacific time.",
  plan: "The key is restricted and may not call YouTube Data API v3 from this server (check its API and IP restrictions).",
};

export type YtVideo = { id: string; published_at: string | null; title: string; views: number | null; likes: number | null; comments: number | null };
export type YtChannel = { channel: { subscribers: number | null }; videos: YtVideo[] };

/** Google API error → reason. Pure; exported for the tests. */
export function googleApiReason(status: number, error: unknown): UnavailableReason | null {
  if (status >= 200 && status < 300) return null;
  const e = rec(error);
  const reasons = arr(e.errors).map((x) => String(rec(x).reason ?? "")).join(" ") + ` ${String(e.status ?? "")} ${String(e.message ?? "")}`;
  if (/quotaExceeded|dailyLimitExceeded|rateLimitExceeded|RESOURCE_EXHAUSTED/i.test(reasons) || status === 429) return "no_credit";
  if (/keyInvalid|API key not valid|API_KEY_INVALID|badRequest.*key/i.test(reasons) || status === 401) return "rejected";
  if (/accessNotConfigured|forbidden|ipRefererBlocked|API_KEY_SERVICE_BLOCKED|PERMISSION_DENIED|has not been used|is disabled/i.test(reasons) || status === 403) return "plan";
  return "error";
}

/** Pure parser of videos.list — exported for the tests. A hidden count is null, never 0. */
export function parseYtVideos(json: unknown): YtVideo[] {
  return arr(rec(json).items).map((x) => {
    const v = rec(x), sn = rec(v.snippet), st = rec(v.statistics);
    return { id: String(v.id ?? ""), published_at: typeof sn.publishedAt === "string" ? sn.publishedAt : null, title: String(sn.title ?? "").slice(0, 300), views: num(st.viewCount), likes: num(st.likeCount), comments: num(st.commentCount) };
  }).filter((v) => v.id);
}

export async function youtubeChannelVideos(tenantId: string, channelIdOrHandle: string, opts: { limit?: number } = {}): Promise<YtChannel & { cached: boolean }> {
  await gate(tenantId, "youtube");
  const raw = String(channelIdOrHandle ?? "").trim().replace(/^https?:\/\/(www\.)?youtube\.com\//i, "").replace(/^channel\//i, "").replace(/[/?#].*$/, "");
  const isId = /^UC[\w-]{20,24}$/.test(raw);
  const handle = isId ? "" : `@${raw.replace(/^@/, "")}`;
  if (!isId && !/^@[\w.-]{2,60}$/.test(handle)) throw new ProviderUnavailable("youtube", "error", `YouTube: "${String(channelIdOrHandle).slice(0, 60)}" is neither a channel id nor a handle`);
  const limit = Math.max(1, Math.min(Math.round(opts.limit ?? 30), 200));
  const request = { channel: isId ? raw : handle.toLowerCase(), limit };
  const hit = await cacheGet<YtChannel>(tenantId, "youtube", "channel_videos", request, DEFAULT_TTL_H);
  if (hit?.response?.channel) return { ...hit.response, cached: true };
  const key = await serviceKey(tenantId, "youtube");
  if (!key) throw new ProviderUnavailable("youtube", "no_key", "No YouTube Data API key is saved", YT_HINT.no_key);
  const call = async (path: string, params: Record<string, string>) => {
    const r = await http("youtube", `${YT}/${path}?${new URLSearchParams({ ...params, key })}`, { timeoutMs: 45_000 }, "free");
    const err = rec(rec(r.json).error);
    const reason = googleApiReason(r.status, err);
    if (reason) throw new ProviderUnavailable("youtube", reason, `YouTube Data API ${path}: ${hide(String(err.message ?? `HTTP ${r.status}`), key).slice(0, 200)}`, reason === "error" ? "" : YT_HINT[reason as keyof typeof YT_HINT] ?? "");
    return rec(r.json);
  };
  const ch = rec(arr((await call("channels", { part: "statistics,contentDetails", ...(isId ? { id: raw } : { forHandle: handle }) })).items)[0]);
  if (!Object.keys(ch).length) throw new ProviderUnavailable("youtube", "error", `YouTube: no channel was found for ${isId ? raw : handle}`);
  const stats = rec(ch.statistics);
  const subscribers = stats.hiddenSubscriberCount === true ? null : num(stats.subscriberCount);
  const uploads = String(rec(rec(ch.contentDetails).relatedPlaylists).uploads ?? "");
  const ids: string[] = [];
  let page = "";
  while (uploads && ids.length < limit) {
    const pl = await call("playlistItems", { part: "contentDetails", playlistId: uploads, maxResults: String(Math.min(50, limit - ids.length)), ...(page ? { pageToken: page } : {}) });
    for (const it of arr(pl.items)) {
      const id = String(rec(rec(it).contentDetails).videoId ?? "");
      if (id) ids.push(id);
    }
    page = String(pl.nextPageToken ?? "");
    if (!page) break;
  }
  const videos: YtVideo[] = [];
  for (let i = 0; i < ids.length; i += 50) videos.push(...parseYtVideos(await call("videos", { part: "snippet,statistics", id: ids.slice(i, i + 50).join(","), maxResults: "50" })));
  const out: YtChannel = { channel: { subscribers }, videos };
  await cachePut(tenantId, "youtube", "channel_videos", request, out, 0);
  return { ...out, cached: false };
}

// ───────────── status: is the key accepted, and what is left on it ─────────────

export type StatusProvider = "dataforseo" | "apify" | "instagram" | "youtube";
export const STATUS_PROVIDERS: StatusProvider[] = ["dataforseo", "apify", "instagram", "youtube"];
export type ProviderState = { ok: boolean; reason?: string; note?: string; balance?: number | null };
export type ProviderDetail = ProviderState & {
  provider: StatusProvider;
  /** What `balance` counts. */
  unit: "USD" | "USD of monthly usage" | "free";
  account?: string | null;
  /** Things that work but are restricted — shown as "connected with limits". */
  limits: string[];
  checkedAt: string;
};
const UNIT: Record<StatusProvider, ProviderDetail["unit"]> = { dataforseo: "USD", apify: "USD of monthly usage", instagram: "free", youtube: "free" };

const gs = globalThis as unknown as { __bmmProviderStatus?: Map<string, { at: number; v: ProviderDetail }> };
const statusCache = (gs.__bmmProviderStatus ??= new Map());
const STATUS_TTL_MS = 10 * 60_000;

async function dfsStatus(tenantId: string): Promise<ProviderDetail> {
  const base = { provider: "dataforseo" as const, unit: UNIT.dataforseo, limits: [] as string[], checkedAt: new Date().toISOString() };
  const token = await serviceKey(tenantId, "dataforseo");
  if (!token) return { ...base, ok: false, reason: "no_key", note: DFS_HINT.no_key };
  // user_data is a free GET. Anything other than "not authorized" means the credential authenticated.
  const r = await http("dataforseo", `${DFS}/v3/appendix/user_data`, { headers: { authorization: `Basic ${token}` }, timeoutMs: 30_000 }, "free");
  const j = rec(r.json);
  const code = num(j.status_code) ?? (r.status === 401 ? 40100 : r.ok ? 20000 : 50000);
  const reason = dfsReason(code, String(j.status_message ?? ""));
  if (reason === "rejected") return { ...base, ok: false, reason, note: DFS_HINT.rejected, account: dfsLoginOf(token) };
  const res = rec(arr(rec(arr(j.tasks)[0]).result)[0]);
  const balance = num(rec(res.money).balance);
  const account = String(res.login ?? dfsLoginOf(token) ?? "") || null;
  if (reason && balance == null) return { ...base, ok: false, reason, note: `DataForSEO answered: ${String(j.status_message ?? `HTTP ${r.status}`).slice(0, 160)}`, account };
  if (balance != null && balance <= 0) return { ...base, ok: false, reason: "no_credit", note: `The DataForSEO balance is $${balance.toFixed(2)}. ${DFS_HINT.no_credit}`, balance, account };
  const limits: string[] = [];
  if (balance != null && balance < 1) limits.push(`Only $${balance.toFixed(2)} of DataForSEO credit is left — a run may stop using it part-way.`);
  if (balance == null) limits.push("DataForSEO accepted the credentials but did not report a balance.");
  return { ...base, ok: true, balance, account, limits, note: balance != null ? `$${balance.toFixed(2)} credit remaining` : "Credentials accepted" };
}

async function apifyStatus(tenantId: string): Promise<ProviderDetail> {
  const base = { provider: "apify" as const, unit: UNIT.apify, limits: [] as string[], checkedAt: new Date().toISOString() };
  const token = await serviceKey(tenantId, "apify");
  if (!token) return { ...base, ok: false, reason: "no_key", note: APIFY_HINT.no_key };
  const h = { authorization: `Bearer ${token}` };
  const me = await http("apify", `${APIFY}/v2/users/me`, { headers: h, timeoutMs: 30_000 }, "free");
  const err = rec(rec(me.json).error);
  const reason = apifyReason(me.status, String(err.type ?? ""), String(err.message ?? ""));
  if (reason) return { ...base, ok: false, reason, note: reason === "error" ? `Apify answered HTTP ${me.status}` : APIFY_HINT[reason as keyof typeof APIFY_HINT] };
  const d = rec(rec(me.json).data);
  const account = String(d.username ?? "") || null;
  const plan = String(rec(d.plan).id ?? "") || null;
  let balance: number | null = null;
  const limits: string[] = [];
  const lim = await http("apify", `${APIFY}/v2/users/me/limits`, { headers: h, timeoutMs: 30_000 }, "free").catch(() => null);
  if (lim?.ok) {
    const L = rec(rec(lim.json).data);
    const max = num(rec(L.limits).maxMonthlyUsageUsd);
    const used = num(rec(L.current).monthlyUsageUsd);
    if (max != null && used != null) balance = Math.max(0, Math.round((max - used) * 100) / 100);
  }
  if (balance === 0) return { ...base, ok: false, reason: "no_credit", note: APIFY_HINT.no_credit, balance, account };
  if (balance == null) limits.push("Apify accepted the token but did not report the remaining monthly usage.");
  else if (balance < 2) limits.push(`Only $${balance.toFixed(2)} of this month's Apify usage limit is left.`);
  return { ...base, ok: true, balance, account, limits, note: `${balance != null ? `$${balance.toFixed(2)} of this month's usage limit remaining` : "Token accepted"}${plan ? ` · ${plan} plan` : ""}` };
}

async function igStatus(tenantId: string): Promise<ProviderDetail> {
  const base = { provider: "instagram" as const, unit: UNIT.instagram, limits: [] as string[], checkedAt: new Date().toISOString() };
  const token = await serviceKey(tenantId, "instagram");
  if (!token) return { ...base, ok: false, reason: "no_key", note: IG_HINT.no_key };
  try {
    const { igAccount, chosenAccount } = await import("../connect/instagram");
    const a = await igAccount(token, await chosenAccount(tenantId));
    const fb = a.login === "facebook";
    return { ...base, ok: true, balance: null, account: `@${a.username || a.id}${a.followers != null ? ` · ${Math.round(a.followers).toLocaleString("en-IN")} followers` : ""}`,
      limits: [...(fb ? [] : ["This is an Instagram Login token: it reads the brand's own account. Competitors' public posts (Business Discovery) need a Facebook Login token instead."]), ...(a.others.length ? [`The token also manages ${a.others.slice(0, 5).map((u) => `@${u}`).join(", ")}; @${a.username || a.id} is the one read. Choose another below.`] : [])],
      note: `Token accepted — the account's daily reach, views and interactions and every post's insights are read from Meta on each data pull${fb ? "; competitor posts are read through Business Discovery" : ""}, at no cost` };
  } catch (e) {
    const { IgError } = await import("../connect/instagram");
    if (e instanceof IgError) return { ...base, ok: false, reason: e.reason === "rejected" ? "rejected" : e.reason === "rate" ? "no_credit" : e.reason === "error" ? "error" : "plan", note: `${e.message}${e.hint ? ` ${e.hint}` : ""}` };
    const u = e instanceof ProviderUnavailable ? e : null;
    return { ...base, ok: false, reason: u?.reason ?? "error", note: u ? `${u.message}${u.hint ? ` ${u.hint}` : ""}` : "The check failed unexpectedly." };
  }
}

async function ytStatus(tenantId: string): Promise<ProviderDetail> {
  const base = { provider: "youtube" as const, unit: UNIT.youtube, limits: [] as string[], checkedAt: new Date().toISOString() };
  const key = await serviceKey(tenantId, "youtube");
  if (!key) return { ...base, ok: false, reason: "no_key", note: YT_HINT.no_key };
  // One quota unit: the list of content regions.
  const r = await http("youtube", `${YT}/i18nRegions?${new URLSearchParams({ part: "id", key })}`, { timeoutMs: 30_000 }, "free");
  const reason = googleApiReason(r.status, rec(r.json).error);
  if (reason) return { ...base, ok: false, reason, note: reason === "error" ? `YouTube Data API answered HTTP ${r.status}` : YT_HINT[reason as keyof typeof YT_HINT] };
  return { ...base, ok: true, balance: null, note: "Key accepted — competitor YouTube videos are read at no cost within the daily quota" };
}

/** The full check for one provider (key accepted? how much is left? what is restricted?). Cached for 10 minutes unless `fresh`. */
export async function providerDetail(tenantId: string, provider: StatusProvider, fresh = false): Promise<ProviderDetail> {
  const base = { provider, unit: UNIT[provider], limits: [] as string[], checkedAt: new Date().toISOString() };
  if (process.env.BMM_PROVIDERS === "off") return { ...base, ok: false, reason: "off", note: "Provider calls are switched off (BMM_PROVIDERS=off)." };
  // The key check itself is free and runs for the demo brand too, so a key can be added and tested from anywhere.
  // Data calls (dfs / apifyRun / igBusinessDiscovery / youtubeChannelVideos) still refuse the demo brand.
  const k = `${tenantId}:${provider}`;
  const hit = statusCache.get(k);
  if (!fresh && hit && Date.now() - hit.at < STATUS_TTL_MS) return hit.v;
  let v: ProviderDetail;
  try {
    v = provider === "dataforseo" ? await dfsStatus(tenantId) : provider === "apify" ? await apifyStatus(tenantId) : provider === "instagram" ? await igStatus(tenantId) : await ytStatus(tenantId);
  } catch (e) {
    v = { ...base, ok: false, reason: e instanceof ProviderUnavailable ? e.reason : "error", note: e instanceof ProviderUnavailable ? e.message : "The check failed unexpectedly." };
  }
  if (v.reason !== "error") statusCache.set(k, { at: Date.now(), v });
  return v;
}
export const clearProviderStatusCache = () => statusCache.clear();

/** Is each tool usable for this brand right now, and what is left on it. Never throws. */
export async function providerStatus(tenantId: string): Promise<Record<StatusProvider, ProviderState>> {
  const all = await Promise.all(STATUS_PROVIDERS.map((x) => providerDetail(tenantId, x)));
  const slim = (v: ProviderDetail): ProviderState => ({ ok: v.ok, ...(v.reason ? { reason: v.reason } : {}), ...(v.note ? { note: [v.note, ...v.limits].join(" ") } : {}), ...(v.balance !== undefined ? { balance: v.balance } : {}) });
  return Object.fromEntries(STATUS_PROVIDERS.map((p, i) => [p, slim(all[i])])) as Record<StatusProvider, ProviderState>;
}

export { estimateBuildCost, type BuildEstimate, type EstimateLine } from "./estimate";
