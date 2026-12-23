import "server-only";
import crypto from "node:crypto";
import { sysOne, tx } from "../db";
import { serviceKey } from "../llm";
import { dfsLoginOf } from "./keys";

/**
 * Paid-tool clients: DataForSEO, Ahrefs, Apify (+ PageSpeed Insights, which is free).
 *
 * Rules every client follows:
 *  - refuses with ProviderUnavailable when CGM_PROVIDERS=off, when the brand is the demo brand, when no
 *    key is saved, and when the provider rejects the key / is out of credit / the plan lacks the endpoint;
 *  - every successful answer is stored in api_cache (brand + provider + sha256(endpoint + request)) and
 *    served from there for `ttlHours` (default 7 days) — the same request is never paid for twice;
 *  - a key never appears in an error, a log line or the cache.
 *
 * NOT exercised against the live providers in this build (no paid call was allowed): request and
 * response shapes follow the providers' published v3 / v2 documentation and are unit-tested with a
 * stubbed fetch (scripts/s1-test.mts).
 */

export type ProviderName = "dataforseo" | "ahrefs" | "apify" | "pagespeed";
import { estimateDfs, reserve, settle } from "./budget";
import { steadyFetch } from "../steady";
import { ingest } from "../provenance";
export type UnavailableReason = "off" | "demo" | "no_key" | "rejected" | "no_credit" | "plan" | "budget" | "error";

const LABEL: Record<ProviderName, string> = { dataforseo: "DataForSEO", ahrefs: "Ahrefs", apify: "Apify", pagespeed: "PageSpeed Insights" };

export class ProviderUnavailable extends Error {
  constructor(public provider: ProviderName, public reason: UnavailableReason, message: string, public hint: string = "") {
    super(message);
    this.name = "ProviderUnavailable";
  }
}

const DEFAULT_TTL_H = 7 * 24;
const DFS = "https://api.dataforseo.com";
const AHREFS = "https://api.ahrefs.com";
const APIFY = "https://api.apify.com";

// ───────────── gate + cache ─────────────

async function isDemo(tenantId: string) {
  return !!(await sysOne<{ is_demo: boolean }>(`select is_demo from tenants where id = $1`, [tenantId]))?.is_demo;
}

/** Ahrefs is switched off for this workspace (the account's plan cannot serve the API). CGM_AHREFS=on turns it back on. */
export const ahrefsEnabled = () => process.env.CGM_AHREFS === "on";
const AHREFS_OFF = "Ahrefs is switched off in this app — backlinks, authority and keyword figures come from DataForSEO alone.";

/** Throws when calls are switched off or the brand is the demo brand. */
async function gate(tenantId: string, provider: ProviderName) {
  if (provider === "ahrefs" && !ahrefsEnabled()) throw new ProviderUnavailable("ahrefs", "off", AHREFS_OFF, "");
  if (process.env.CGM_PROVIDERS === "off") throw new ProviderUnavailable(provider, "off", `${LABEL[provider]} calls are switched off (CGM_PROVIDERS=off)`, "Remove CGM_PROVIDERS=off from the environment to allow paid-tool calls.");
  if (await isDemo(tenantId)) throw new ProviderUnavailable(provider, "demo", `${LABEL[provider]} is not called for the demo brand`, "The demo brand runs on bundled demo data. Create a brand from a brief to use the paid tools.");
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
      [tenantId, provider, endpoint, cacheHash(endpoint, request), JSON.stringify(request ?? null), JSON.stringify(response ?? null), costUsd]));
}

type Http = { ok: boolean; status: number; json: unknown; text: string };
async function http(provider: ProviderName, url: string, init: RequestInit & { timeoutMs?: number }): Promise<Http> {
  let r: Response;
  try {
    r = await steadyFetch(LABEL[provider], url, init, { timeoutMs: init.timeoutMs ?? 120_000, kind: "paid" });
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
const num = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : typeof v === "string" && v.trim() !== "" && Number.isFinite(Number(v)) ? Number(v) : null);

// ───────────── DataForSEO ─────────────

const DFS_HINT = {
  no_key: "Add the DataForSEO login and API password on Connect accounts (or in Settings → Keys).",
  rejected: "DataForSEO did not accept the login + password. Copy both again from app.dataforseo.com → API Access. If you pasted the base64 value from their cURL example, paste it alone in the password box.",
  no_credit: "Top up the DataForSEO balance at app.dataforseo.com → Billing, then run again.",
  plan: "This DataForSEO account has no access to that API. Enable it at app.dataforseo.com (some APIs, e.g. Backlinks and AI Optimization, need activating or a minimum commitment).",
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
 * One DataForSEO task. `path` e.g. "/v3/dataforseo_labs/google/ranked_keywords/live"; `payload` is ONE
 * task object. result = tasks[0].result ?? []. costUsd is what DataForSEO charged (null when cached
 * rows carried none).
 */
export async function dfs<T = unknown>(tenantId: string, path: string, payload: Record<string, unknown>, opts: { ttlHours?: number } = {}): Promise<{ result: T[]; cached: boolean; costUsd: number | null }> {
  await gate(tenantId, "dataforseo");
  const hit = await cacheGet<T[]>(tenantId, "dataforseo", path, payload, opts.ttlHours ?? DEFAULT_TTL_H);
  if (hit) return { result: Array.isArray(hit.response) ? hit.response : [], cached: true, costUsd: hit.cost_usd };
  const token = await serviceKey(tenantId, "dataforseo");
  if (!token) throw new ProviderUnavailable("dataforseo", "no_key", "No DataForSEO login and password are saved", DFS_HINT.no_key);
  // The spend limit: reserve this call's estimated cost against the run's budget before anything is sent.
  const est = estimateDfs(path, payload);
  const hold = reserve(tenantId, est);
  if (!("runId" in hold)) {
    const usd = (v: number) => `$${v.toFixed(2)}`;
    throw new ProviderUnavailable("dataforseo", "budget",
      hold.agentCap != null && hold.agentSpent + est > hold.agentCap
        ? `this agent has used ${usd(hold.agentSpent)} of its ${usd(hold.agentCap)} share of the ${usd(hold.budget)} DataForSEO limit for one run`
        : `the DataForSEO limit of ${usd(hold.budget)} for one run is reached (${usd(hold.runSpent)} spent)`,
      "Nothing more is spent in this run. Results already pulled are stored and reused free of charge; raise the limit on the builder page if this run needs more.");
  }
  let settled = false;
  const done = (actual: number | null, failed = false) => { if (!settled) { settled = true; settle(tenantId, hold, path, actual, failed); } };
  let r: Http;
  const t0 = Date.now();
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
    const spent = num(rec((Array.isArray(j.tasks) ? j.tasks : [])[0]).cost) ?? num(j.cost) ?? 0;
    done(spent);
    void ingest(tenantId, { source: "dataforseo", endpoint: path, params: payload, payload: r.json ?? r.text, costUsd: spent, ms: Date.now() - t0, failed: `${reason}: ${msg}` });
    throw new ProviderUnavailable("dataforseo", reason, `DataForSEO ${path}: ${msg.slice(0, 240)}`, reason === "error" ? "" : DFS_HINT[reason as keyof typeof DFS_HINT] ?? "");
  };
  const topReason = dfsReason(top, topMsg);
  if (topReason) fail(topReason, topMsg);
  const task = rec((Array.isArray(j.tasks) ? j.tasks : [])[0]);
  if (!Object.keys(task).length) fail("error", "the answer held no task");
  const tCode = num(task.status_code) ?? 20000;
  const tMsg = String(task.status_message ?? "");
  const tReason = dfsReason(tCode, tMsg);
  if (tReason) fail(tReason, tMsg || `task status ${tCode}`);
  const result = (Array.isArray(task.result) ? task.result : []) as T[];
  const costUsd = num(task.cost) ?? num(j.cost);
  done(costUsd);
  await ingest(tenantId, { source: "dataforseo", endpoint: path, params: payload, payload: r.json, costUsd, ms: Date.now() - t0 });
  await cachePut(tenantId, "dataforseo", path, payload, result, costUsd);
  return { result, cached: false, costUsd };
}

/**
 * A free DataForSEO listing (GET, no task, no charge), e.g. "/v3/ai_optimization/gemini/llm_responses/models".
 * Cached like any provider answer; never reserves budget. result = tasks[0].result ?? [].
 */
export async function dfsList<T = unknown>(tenantId: string, path: string, opts: { ttlHours?: number } = {}): Promise<T[]> {
  await gate(tenantId, "dataforseo");
  const hit = await cacheGet<T[]>(tenantId, "dataforseo", path, {}, opts.ttlHours ?? 24);
  if (hit) return Array.isArray(hit.response) ? hit.response : [];
  const token = await serviceKey(tenantId, "dataforseo");
  if (!token) throw new ProviderUnavailable("dataforseo", "no_key", "No DataForSEO login and password are saved", DFS_HINT.no_key);
  const r = await http("dataforseo", `${DFS}${path}`, { method: "GET", headers: { authorization: `Basic ${token}` }, timeoutMs: 30_000 });
  const j = rec(r.json);
  const top = num(j.status_code) ?? (r.ok ? 20000 : 50000);
  const reason = dfsReason(top, String(j.status_message ?? ""));
  if (reason) throw new ProviderUnavailable("dataforseo", reason, `DataForSEO ${path}: ${String(j.status_message ?? `HTTP ${r.status}`).slice(0, 240)}`, "");
  const task = rec((Array.isArray(j.tasks) ? j.tasks : [])[0]);
  const result = (Array.isArray(task.result) ? task.result : []) as T[];
  await cachePut(tenantId, "dataforseo", path, {}, result, 0);
  return result;
}

// ───────────── Ahrefs ─────────────

const AHREFS_HINT = {
  no_key: "Add the Ahrefs API key on Connect accounts (or in Settings → Keys).",
  rejected: "Ahrefs did not accept the key. Create a new one at app.ahrefs.com → Account settings → API keys.",
  no_credit: "The Ahrefs workspace has used its API units for this period. They reset with the billing cycle, or buy more at app.ahrefs.com → Account settings → Limits and usage.",
  plan: "The Ahrefs plan on this key does not include that API endpoint (Ahrefs answers “Insufficient plan”). API v3 needs an Enterprise plan for most endpoints; without it the backlink sections run on DataForSEO alone.",
};

export function ahrefsReason(status: number, message: string): UnavailableReason | null {
  if (status >= 200 && status < 300) return null;
  if (/insufficient plan|plan does not|not available (?:on|for) your (?:plan|subscription)/i.test(message)) return "plan";
  if (status === 401 || /invalid (?:api )?(?:key|token)|unauthori[sz]ed/i.test(message)) return "rejected";
  if (status === 402 || status === 429 || /units|limit (?:reached|exceeded)|quota/i.test(message)) return "no_credit";
  if (status === 403) return "plan";
  return "error";
}

/** One Ahrefs API v3 GET. `path` e.g. "/v3/site-explorer/refdomains". data = the JSON body. */
export async function ahrefs<T = unknown>(tenantId: string, path: string, params: Record<string, string | number | boolean>, opts: { ttlHours?: number } = {}): Promise<{ data: T; cached: boolean }> {
  await gate(tenantId, "ahrefs");
  const hit = await cacheGet<T>(tenantId, "ahrefs", path, params, opts.ttlHours ?? DEFAULT_TTL_H);
  if (hit) return { data: hit.response, cached: true };
  const key = await serviceKey(tenantId, "ahrefs");
  if (!key) throw new ProviderUnavailable("ahrefs", "no_key", "No Ahrefs API key is saved", AHREFS_HINT.no_key);
  const qs = new URLSearchParams(Object.entries(params).filter(([, v]) => v !== undefined && v !== null).map(([k, v]) => [k, String(v)]));
  const t0 = Date.now();
  const r = await http("ahrefs", `${AHREFS}${path}${qs.size ? `?${qs}` : ""}`, { headers: { authorization: `Bearer ${key}`, accept: "application/json" } });
  const msg = String(rec(r.json).error ?? rec(rec(r.json).error).message ?? (r.ok ? "" : r.text.slice(0, 200) || `HTTP ${r.status}`));
  const reason = ahrefsReason(r.status, msg);
  if (reason) void ingest(tenantId, { source: "ahrefs", endpoint: path, params, payload: r.json ?? null, ms: Date.now() - t0, failed: `${reason}: HTTP ${r.status}` });
  if (reason) throw new ProviderUnavailable("ahrefs", reason, `Ahrefs ${path}: ${msg.split(key).join("•••").slice(0, 240)}`, reason === "error" ? "" : AHREFS_HINT[reason as keyof typeof AHREFS_HINT] ?? "");
  if (r.json == null) throw new ProviderUnavailable("ahrefs", "error", `Ahrefs ${path}: the answer was not JSON`);
  await ingest(tenantId, { source: "ahrefs", endpoint: path, params, payload: r.json, ms: Date.now() - t0 });
  await cachePut(tenantId, "ahrefs", path, params, r.json, null);
  return { data: r.json as T, cached: false };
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

/** Run an actor synchronously and return its dataset items. `actor` = "username/actor-name" or an actor id. */
export async function apifyRun<T = unknown>(tenantId: string, actor: string, input: Record<string, unknown>, opts: { ttlHours?: number; maxItems?: number; timeoutSecs?: number } = {}): Promise<{ items: T[]; cached: boolean }> {
  await gate(tenantId, "apify");
  const request = { input, maxItems: opts.maxItems ?? null };
  const hit = await cacheGet<T[]>(tenantId, "apify", actor, request, opts.ttlHours ?? DEFAULT_TTL_H);
  if (hit) return { items: Array.isArray(hit.response) ? hit.response : [], cached: true };
  const token = await serviceKey(tenantId, "apify");
  if (!token) throw new ProviderUnavailable("apify", "no_key", "No Apify API token is saved", APIFY_HINT.no_key);
  const timeout = Math.max(30, Math.min(opts.timeoutSecs ?? 240, 300)); // run-sync is capped at 300 s by Apify
  const qs = new URLSearchParams({ format: "json", clean: "true", timeout: String(timeout) });
  if (opts.maxItems) {
    qs.set("maxItems", String(opts.maxItems));
    qs.set("limit", String(opts.maxItems));
  }
  const t0 = Date.now();
  const r = await http("apify", `${APIFY}/v2/acts/${encodeURIComponent(actor.replace("/", "~"))}/run-sync-get-dataset-items?${qs}`, {
    method: "POST", headers: { authorization: `Bearer ${token}`, "content-type": "application/json" }, body: JSON.stringify(input), timeoutMs: (timeout + 30) * 1000,
  });
  const err = rec(rec(r.json).error);
  const reason = apifyReason(r.status, String(err.type ?? ""), String(err.message ?? ""));
  if (reason || !Array.isArray(r.json)) {
    const why = reason ?? "error";
    void ingest(tenantId, { source: "apify", endpoint: actor, params: request, payload: r.json ?? null, ms: Date.now() - t0, failed: `${why}: HTTP ${r.status}` });
    const msg = r.status === 408 ? `the actor did not finish within ${timeout}s` : String(err.message ?? (Array.isArray(r.json) ? "" : `HTTP ${r.status}`));
    throw new ProviderUnavailable("apify", why, `Apify ${actor}: ${msg.split(token).join("•••").slice(0, 240)}`, why === "error" ? "" : APIFY_HINT[why as keyof typeof APIFY_HINT] ?? "");
  }
  const items = r.json as T[];
  await ingest(tenantId, { source: "apify", endpoint: actor, params: request, payload: items, ms: Date.now() - t0 });
  await cachePut(tenantId, "apify", actor, request, items, null);
  return { items, cached: false };
}

// ───────────── PageSpeed Insights (free; lab = Lighthouse, field = Chrome UX Report) ─────────────

/** Pure parser — exported for the tests. Missing metrics are null, never 0. */
export function parsePagespeed(json: unknown): { lab: Record<string, number | null>; field: Record<string, number | null> | null } {
  const j = rec(json);
  const lh = rec(j.lighthouseResult);
  const audits = rec(lh.audits);
  const a = (id: string) => num(rec(audits[id]).numericValue);
  const score = num(rec(rec(lh.categories).performance).score);
  const lab = {
    performance: score == null ? null : Math.round(score * 100),
    lcp: a("largest-contentful-paint"), cls: a("cumulative-layout-shift"), tbt: a("total-blocking-time"), fcp: a("first-contentful-paint"),
    si: a("speed-index"), ttfb: a("server-response-time"), tti: a("interactive"),
  };
  // Field data (Chrome UX Report): for this URL when Google has enough real visits to it, otherwise for the whole
  // origin — which is what Search Console's Core Web Vitals report falls back to as well. `scope` says which.
  const urlLe = rec(j.loadingExperience), originLe = rec(j.originLoadingExperience);
  const urlOwn = Object.keys(rec(urlLe.metrics)).length > 0 && urlLe.origin_fallback !== true;
  const le = urlOwn ? urlLe : Object.keys(rec(originLe.metrics)).length ? originLe : urlLe;
  const scope = urlOwn ? "url" : "origin";
  const m = rec(le.metrics);
  const p = (id: string) => num(rec(m[id]).percentile);
  const cls = p("CUMULATIVE_LAYOUT_SHIFT_SCORE");
  const field = Object.keys(m).length
    ? { lcp: p("LARGEST_CONTENTFUL_PAINT_MS"), inp: p("INTERACTION_TO_NEXT_PAINT"), cls: cls == null ? null : cls / 100, fcp: p("FIRST_CONTENTFUL_PAINT_MS"), ttfb: p("EXPERIMENTAL_TIME_TO_FIRST_BYTE"), scope: scope as unknown as number }
    : null;
  return { lab, field };
}

const PSI = "https://www.googleapis.com/pagespeedonline/v5/runPagespeed";
const PSI_HINT = {
  no_key: "Optional: add a free Google API key in Settings → Data tools → PageSpeed Insights. Without one the app shares Google's public quota, which is often used up for the day.",
  shared_quota: "Google's shared public PageSpeed quota is used up for today. Add a free Google API key in Settings → Data tools → PageSpeed Insights so the app has its own quota.",
  rejected: "Google did not accept the key. Copy it again from console.cloud.google.com → APIs & Services → Credentials. If the key has restrictions, allow the PageSpeed Insights API and do not limit it to websites (HTTP referrers) — the app calls from the server, not a browser.",
  no_credit: "This key's daily PageSpeed quota is used up. It resets at midnight Pacific time; the quota can be raised in console.cloud.google.com → APIs & Services → PageSpeed Insights API → Quotas.",
  plan: "The PageSpeed Insights API is not switched on for the Google Cloud project this key belongs to. Enable it at console.cloud.google.com/apis/library/pagespeedonline.googleapis.com, wait a few minutes, then test again.",
};

/** Google's error text plus its machine reasons (API_KEY_INVALID, SERVICE_DISABLED, …) in one string. */
const psiError = (r: Http) => {
  const e = rec(rec(r.json).error);
  const reasons = [...(Array.isArray(e.details) ? e.details : []), ...(Array.isArray(e.errors) ? e.errors : [])].map((d) => String(rec(d).reason ?? "")).filter(Boolean);
  return [String(e.message ?? (r.ok ? "" : `HTTP ${r.status}`)), String(e.status ?? ""), ...reasons].filter(Boolean).join(" · ");
};

/** Map a Google API answer to a reason. 2xx = fine; a Lighthouse failure on the page itself is "error", not the key's fault. */
export function pagespeedReason(status: number, message: string): UnavailableReason | null {
  if (status >= 200 && status < 300) return null;
  if (/API_KEY_INVALID|API key not valid|API key expired/i.test(message)) return "rejected";
  if (/SERVICE_DISABLED|accessNotConfigured|has not been used in project|is disabled/i.test(message)) return "plan";
  if (/API_KEY_\w*BLOCKED|referer|referrer|IP address restriction|are blocked/i.test(message)) return "rejected";
  if (status === 429 || /RESOURCE_EXHAUSTED|rateLimitExceeded|quota/i.test(message)) return "no_credit";
  if (status === 401 || status === 403) return "rejected";
  return "error";
}

/** Lab timings are milliseconds (cls is unitless); field values are the 75th percentile of real Chrome users, or null when Google has too little data for the URL. */
export async function pagespeed(tenantId: string, url: string, strategy: "mobile" | "desktop" = "mobile"): Promise<{ lab: Record<string, number | null>; field: Record<string, number | null> | null; cached: boolean }> {
  await gate(tenantId, "pagespeed");
  const request = { url, strategy };
  const hit = await cacheGet<{ lab: Record<string, number | null>; field: Record<string, number | null> | null }>(tenantId, "pagespeed", "runPagespeed", request, DEFAULT_TTL_H);
  if (hit?.response?.lab) return { ...hit.response, cached: true };
  const qs = new URLSearchParams({ url, strategy, category: "performance" });
  const key = await serviceKey(tenantId, "pagespeed");
  if (key) qs.set("key", key);
  const t0 = Date.now();
  const r = await http("pagespeed", `${PSI}?${qs}`, { timeoutMs: 120_000 });
  if (!r.ok) {
    const msg = psiError(r);
    const reason = pagespeedReason(r.status, msg) ?? "error";
    void ingest(tenantId, { source: "pagespeed", endpoint: "runPagespeed", params: request, payload: r.json ?? null, ms: Date.now() - t0, failed: `${reason}: HTTP ${r.status}` });
    const hint = reason === "no_credit" && !key ? PSI_HINT.shared_quota : reason === "error" ? "" : PSI_HINT[reason as keyof typeof PSI_HINT] ?? "";
    throw new ProviderUnavailable("pagespeed", reason, `PageSpeed Insights: ${msg.split(key ?? "\u0000").join("•••").slice(0, 200)}`, hint);
  }
  const out = parsePagespeed(r.json);
  await ingest(tenantId, { source: "pagespeed", endpoint: "runPagespeed", params: request, payload: r.json, costUsd: 0, ms: Date.now() - t0 });
  await cachePut(tenantId, "pagespeed", "runPagespeed", request, out, 0);
  return { ...out, cached: false };
}

/**
 * Settings → Test for the PageSpeed key: one free measurement of https://example.com/ with the saved key, so
 * Google proves it accepts the key and that the PageSpeed Insights API is switched on for its project. Not cached.
 */
export async function pagespeedKeyCheck(tenantId: string): Promise<{ ok: boolean; reason?: UnavailableReason; note: string }> {
  if (process.env.CGM_PROVIDERS === "off") return { ok: false, reason: "off", note: "Paid-tool calls are switched off (CGM_PROVIDERS=off)." };
  const key = await serviceKey(tenantId, "pagespeed");
  if (!key) return { ok: false, reason: "no_key", note: PSI_HINT.no_key };
  const qs = new URLSearchParams({ url: "https://example.com/", strategy: "mobile", category: "performance", key });
  const r = await http("pagespeed", `${PSI}?${qs}`, { timeoutMs: 90_000 });
  const msg = psiError(r).split(key).join("•••");
  const reason = pagespeedReason(r.status, msg);
  if (!reason) return { ok: true, note: "Google ran a test measurement with it — speed checks now use this key's own quota (25,000 a day by default)." };
  // Lighthouse could not measure the test page, but Google only gets that far once the key is accepted.
  if (reason === "error" && /lighthouse/i.test(msg)) return { ok: true, note: "Google accepted the key (the test page itself could not be measured just now)." };
  return { ok: false, reason, note: reason === "error" ? `Google answered: ${msg.slice(0, 160)}` : PSI_HINT[reason as keyof typeof PSI_HINT] ?? "" };
}

// ───────────── status: is the key accepted, and what is left on it ─────────────

export type ProviderState = { ok: boolean; reason?: string; note?: string; balance?: number | null };
export type ProviderDetail = ProviderState & {
  provider: "dataforseo" | "ahrefs" | "apify";
  /** What `balance` counts. */
  unit: "USD" | "API units" | "USD of monthly usage";
  account?: string | null;
  /** Things that work but are restricted — shown as "connected with limits". */
  limits: string[];
  checkedAt: string;
};

const gs = globalThis as unknown as { __cgmProviderStatus?: Map<string, { at: number; v: ProviderDetail }> };
const statusCache = (gs.__cgmProviderStatus ??= new Map());
const STATUS_TTL_MS = 10 * 60_000;

async function dfsStatus(tenantId: string): Promise<ProviderDetail> {
  const base = { provider: "dataforseo" as const, unit: "USD" as const, limits: [] as string[], checkedAt: new Date().toISOString() };
  const token = await serviceKey(tenantId, "dataforseo");
  if (!token) return { ...base, ok: false, reason: "no_key", note: DFS_HINT.no_key };
  // user_data is a free GET. Anything other than "not authorized" means the credential authenticated.
  const r = await http("dataforseo", `${DFS}/v3/appendix/user_data`, { headers: { authorization: `Basic ${token}` }, timeoutMs: 30_000 });
  const j = rec(r.json);
  const code = num(j.status_code) ?? (r.status === 401 ? 40100 : r.ok ? 20000 : 50000);
  const reason = dfsReason(code, String(j.status_message ?? ""));
  if (reason === "rejected") return { ...base, ok: false, reason, note: DFS_HINT.rejected, account: dfsLoginOf(token) };
  const res = rec((Array.isArray(rec((Array.isArray(j.tasks) ? j.tasks : [])[0]).result) ? (rec((j.tasks as unknown[])[0]).result as unknown[]) : [])[0]);
  const balance = num(rec(res.money).balance);
  const account = String(res.login ?? dfsLoginOf(token) ?? "") || null;
  if (reason && balance == null) return { ...base, ok: false, reason, note: `DataForSEO answered: ${String(j.status_message ?? `HTTP ${r.status}`).slice(0, 160)}`, account };
  if (balance != null && balance <= 0) return { ...base, ok: false, reason: "no_credit", note: `The DataForSEO balance is $${balance.toFixed(2)}. ${DFS_HINT.no_credit}`, balance, account };
  const limits: string[] = [];
  if (balance != null && balance < 5) limits.push(`Only $${balance.toFixed(2)} of DataForSEO credit is left — a build may stop part-way.`);
  if (balance == null) limits.push("DataForSEO accepted the credentials but did not report a balance.");
  return { ...base, ok: true, balance, account, limits, note: balance != null ? `$${balance.toFixed(2)} credit remaining` : "Credentials accepted" };
}

async function ahrefsStatus(tenantId: string): Promise<ProviderDetail> {
  const base = { provider: "ahrefs" as const, unit: "API units" as const, limits: [] as string[], checkedAt: new Date().toISOString() };
  const key = await serviceKey(tenantId, "ahrefs");
  if (!key) return { ...base, ok: false, reason: "no_key", note: AHREFS_HINT.no_key };
  // Free endpoint: costs no units.
  const r = await http("ahrefs", `${AHREFS}/v3/subscription-info/limits-and-usage`, { headers: { authorization: `Bearer ${key}`, accept: "application/json" }, timeoutMs: 30_000 });
  const msg = String(rec(r.json).error ?? (r.ok ? "" : `HTTP ${r.status}`));
  const reason = ahrefsReason(r.status, msg);
  if (reason) return { ...base, ok: false, reason, note: reason === "error" ? `Ahrefs answered: ${msg.slice(0, 160)}` : AHREFS_HINT[reason as keyof typeof AHREFS_HINT] };
  const lu = rec(rec(r.json).limits_and_usage ?? r.json);
  const limit = num(lu.units_limit_workspace) ?? num(lu.units_limit_api_key);
  const used = num(lu.units_usage_workspace) ?? num(lu.units_usage_api_key);
  const balance = limit != null && used != null ? Math.max(0, limit - used) : null;
  const plan = String(lu.subscription ?? "") || null;
  const limits: string[] = [];
  if (balance === 0) return { ...base, ok: false, reason: "no_credit", note: AHREFS_HINT.no_credit, balance, account: plan };
  if (balance == null) limits.push("Ahrefs accepted the key but did not report remaining API units. An endpoint the plan lacks will be reported when the build reaches it.");
  else if (limit && balance / limit < 0.1) limits.push(`Under 10% of this period's Ahrefs API units are left (${balance.toLocaleString("en-IN")} of ${limit.toLocaleString("en-IN")}).`);
  return { ...base, ok: true, balance, account: plan, limits, note: balance != null ? `${balance.toLocaleString("en-IN")} API units remaining${plan ? ` · ${plan} plan` : ""}` : "Key accepted" };
}

async function apifyStatus(tenantId: string): Promise<ProviderDetail> {
  const base = { provider: "apify" as const, unit: "USD of monthly usage" as const, limits: [] as string[], checkedAt: new Date().toISOString() };
  const token = await serviceKey(tenantId, "apify");
  if (!token) return { ...base, ok: false, reason: "no_key", note: APIFY_HINT.no_key };
  const h = { authorization: `Bearer ${token}` };
  const me = await http("apify", `${APIFY}/v2/users/me`, { headers: h, timeoutMs: 30_000 });
  const err = rec(rec(me.json).error);
  const reason = apifyReason(me.status, String(err.type ?? ""), String(err.message ?? ""));
  if (reason) return { ...base, ok: false, reason, note: reason === "error" ? `Apify answered HTTP ${me.status}` : APIFY_HINT[reason as keyof typeof APIFY_HINT] };
  const d = rec(rec(me.json).data);
  const account = String(d.username ?? "") || null;
  const plan = String(rec(d.plan).id ?? "") || null;
  let balance: number | null = null;
  const limits: string[] = [];
  const lim = await http("apify", `${APIFY}/v2/users/me/limits`, { headers: h, timeoutMs: 30_000 }).catch(() => null);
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

/** The full check for one provider (key accepted? how much is left? what is restricted?). Cached for 10 minutes unless `fresh`. */
export async function providerDetail(tenantId: string, provider: "dataforseo" | "ahrefs" | "apify", fresh = false): Promise<ProviderDetail> {
  const base = { provider, unit: (provider === "dataforseo" ? "USD" : provider === "ahrefs" ? "API units" : "USD of monthly usage") as ProviderDetail["unit"], limits: [] as string[], checkedAt: new Date().toISOString() };
  if (process.env.CGM_PROVIDERS === "off") return { ...base, ok: false, reason: "off", note: "Paid-tool calls are switched off (CGM_PROVIDERS=off)." };
  if (provider === "ahrefs" && !ahrefsEnabled()) return { ...base, ok: false, reason: "off", note: AHREFS_OFF };
  // The key check itself (account + what is left) is free and runs for the demo brand too, so a key can be added and
  // tested from anywhere. Data calls (dfs / ahrefs / apifyRun) still refuse the demo brand: it runs on bundled demo data.
  const k = `${tenantId}:${provider}`;
  const hit = statusCache.get(k);
  if (!fresh && hit && Date.now() - hit.at < STATUS_TTL_MS) return hit.v;
  let v: ProviderDetail;
  try {
    v = provider === "dataforseo" ? await dfsStatus(tenantId) : provider === "ahrefs" ? await ahrefsStatus(tenantId) : await apifyStatus(tenantId);
  } catch (e) {
    v = { ...base, ok: false, reason: e instanceof ProviderUnavailable ? e.reason : "error", note: e instanceof ProviderUnavailable ? e.message : "The check failed unexpectedly." };
  }
  if (v.reason !== "error") statusCache.set(k, { at: Date.now(), v });
  return v;
}
export const clearProviderStatusCache = () => statusCache.clear();

/** Is each paid tool usable for this brand right now, and what is left on it. Never throws. */
export async function providerStatus(tenantId: string): Promise<Record<"dataforseo" | "ahrefs" | "apify", ProviderState>> {
  const [d, a, p] = await Promise.all((["dataforseo", "ahrefs", "apify"] as const).map((x) => providerDetail(tenantId, x)));
  const slim = (v: ProviderDetail): ProviderState => ({ ok: v.ok, ...(v.reason ? { reason: v.reason } : {}), ...(v.note ? { note: [v.note, ...v.limits].join(" ") } : {}), ...(v.balance !== undefined ? { balance: v.balance } : {}) });
  return { dataforseo: slim(d), ahrefs: slim(a), apify: slim(p) };
}

export { estimateBuildCost, estimateUnits, UNIT_PRICES, type BuildEstimate, type EstimateLine } from "./estimate";
