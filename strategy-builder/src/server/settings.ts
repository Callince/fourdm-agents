import "server-only";
import Anthropic from "@anthropic-ai/sdk";
import { tx } from "./db";
import { putCredential } from "./vault";
import { ANTHROPIC_MODELS, TASKS, cleanKey, pingModel, providerKey, resolveRoute, serviceKey, usableOpenRouterModel, workspaceCredential, type TaskKey } from "./llm";
import { clearProviderStatusCache, providerDetail } from "./providers";
import { cleanSecret, decodeBasic, dfsBasicToken } from "./providers/keys";
import { testWindsorKey } from "./connect/windsor";

/** A key the user pasted cannot be used — shown to them with what to do. */
export class KeyError extends Error {
  constructor(message: string, public hint = "") {
    super(message);
  }
}

/**
 * Keys this app uses. Model keys (OpenRouter, Anthropic) and tool keys (Windsor.ai, DataForSEO,
 * Ahrefs, Apify). Lookup order for every key: this brand's vault → another brand of the same
 * workspace → the agency's shared store (~/.config/fourdm/connectors.json) → environment.
 * A key is never shown again once saved — not even its last characters.
 */
export const KEY_KINDS = [
  { kind: "anthropic", label: "Anthropic (Claude)", group: "models", fields: ["api_key"], used: "Brand strategy, narrative, creative ideas, brand winners and the overall strategy — and the stand-in when an OpenRouter call fails.", docs: "https://console.anthropic.com/settings/keys", placeholder: "sk-ant-…" },
  { kind: "openrouter", label: "OpenRouter", group: "models", fields: ["api_key"], used: "The models behind the research agents and the analytical strategy builders (see “Model per task” below).", docs: "https://openrouter.ai/keys", placeholder: "sk-or-v1-…" },
  { kind: "apify", label: "Apify", group: "tools", fields: ["api_token"], used: "The platform-specific crawlers: Instagram, Facebook, YouTube, LinkedIn, X, TikTok, ad libraries, marketplaces, reviews. Without it the social audit is empty.", docs: "https://console.apify.com/account/integrations", placeholder: "apify_api_…" },
  { kind: "windsor", label: "Windsor.ai", group: "tools", fields: ["api_key"], used: "The brand's own accounts: GA4, Search Console, ad accounts and social pages are pulled before every build (see First-party data), and the brand's own Instagram, Facebook and YouTube are read from here before the public crawl. This is the main Windsor.ai account — add further Windsor.ai accounts on the First-party data page. Optional.", docs: "https://onboard.windsor.ai", placeholder: "Windsor.ai API key" },
  { kind: "dataforseo", label: "DataForSEO", group: "tools", fields: ["login", "api_key"], used: "Search demand history for the category tracker, keyword and ranking estimates for the SEO strategy — third-party estimates, labelled as such. Optional.", docs: "https://app.dataforseo.com/api-access", placeholder: "API password" },
] as const;
export type KeyKind = (typeof KEY_KINDS)[number]["kind"];

export async function keyStatus(tenantId: string) {
  return Promise.all(KEY_KINDS.map(async (k) => {
    const [effective, ws] = await Promise.all([
      k.kind === "openrouter" || k.kind === "anthropic" ? providerKey(tenantId, k.kind) : serviceKey(tenantId, k.kind),
      workspaceCredential(tenantId, k.kind).catch(() => null),
    ]);
    const source = !effective ? null : ws?.own ? ("brand" as const) : ws ? ("workspace" as const) : ("shared" as const);
    return { kind: k.kind, label: k.label, group: k.group, fields: k.fields as readonly string[], used: k.used, docs: k.docs, placeholder: k.placeholder, configured: !!effective, source, from: ws && !ws.own ? ws.brand : "" };
  }));
}

/** Save a key in this client's vault. Returns nothing secret. */
export async function saveKey(tenantId: string, kind: KeyKind, value: string, login?: string) {
  if (kind === "dataforseo") {
    const v = cleanSecret(value);
    if (!v) throw new KeyError("That doesn't contain a key", "Paste the key itself.");
    const pre = decodeBasic(v);
    const user = pre ? pre.slice(0, pre.indexOf(":")) : cleanSecret(login);
    const password = pre ? pre.slice(pre.indexOf(":") + 1) : v;
    if (!user) throw new KeyError("DataForSEO needs the API login as well as the password", "Both are at app.dataforseo.com → API Access. The login is the account e-mail; the password is the API password.");
    if (!dfsBasicToken(user, password)) throw new KeyError("That DataForSEO login and password can't be used", "Copy both again from app.dataforseo.com → API Access.");
    await tx([tenantId], (q) => putCredential(q, tenantId, "dataforseo", { login: user, api_key: password }, { login: user }));
    clearProviderStatusCache();
    return;
  }
  const clean = cleanKey(kind, value);
  if (!clean) throw new KeyError("That doesn't contain a key", "Paste the key itself.");
  await tx([tenantId], (q) => putCredential(q, tenantId, kind, kind === "apify" ? { api_token: clean } : { api_key: clean }));
  if (kind === "apify") clearProviderStatusCache();
}

/** Forget this client's own copy of a key (a workspace or shared key, if any, then takes over). */
export async function forgetKey(tenantId: string, kind: KeyKind) {
  await tx([tenantId], (q) => q.q(`delete from credentials where tenant_id = $1 and kind = $2`, [tenantId, kind]));
  clearProviderStatusCache();
}

const TOOL_LABEL = { dataforseo: "DataForSEO", apify: "Apify" } as const;

/** Free, read-only checks that a key authenticates — and, for the paid tools, what is left on it. */
export async function testKey(tenantId: string, kind: KeyKind): Promise<{ ok: boolean; message: string }> {
  try {
    if (kind === "openrouter") {
      const key = await providerKey(tenantId, "openrouter");
      if (!key) return { ok: false, message: "No OpenRouter key saved." };
      const r = await fetch("https://openrouter.ai/api/v1/key", { headers: { authorization: `Bearer ${key}` }, signal: AbortSignal.timeout(15000) });
      const j = (await r.json().catch(() => ({}))) as { data?: { limit_remaining?: number | null }; error?: { message?: string } };
      return r.ok
        ? { ok: true, message: `Key is valid${j.data?.limit_remaining != null ? ` · $${Number(j.data.limit_remaining).toFixed(2)} credit remaining` : ""}.` }
        : { ok: false, message: `OpenRouter answered HTTP ${r.status}${j.error?.message ? ` — “${j.error.message}”` : ""}. Copy the key again from openrouter.ai/keys.` };
    }
    if (kind === "anthropic") {
      const key = await providerKey(tenantId, "anthropic");
      if (!key) return { ok: false, message: "No Anthropic key saved." };
      const client = new Anthropic({ apiKey: key, maxRetries: 0, timeout: 15000 });
      const m = await client.models.retrieve("claude-opus-5-5");
      return { ok: true, message: `Key is valid · ${m.display_name} is available.` };
    }
    if (kind === "windsor") {
      const key = await serviceKey(tenantId, "windsor");
      if (!key) return { ok: false, message: "No Windsor.ai key saved." };
      if (process.env.SB_PROVIDERS === "off") return { ok: false, message: "Not checked — data-tool calls are switched off on this server (SB_PROVIDERS=off)." };
      return testWindsorKey(key);
    }
    if (kind === "dataforseo" || kind === "apify") {
      const d = await providerDetail(tenantId, kind, true);
      const name = TOOL_LABEL[kind];
      if (d.ok) return { ok: true, message: `${name} accepted the key${d.account ? ` (${d.account})` : ""} · ${[d.note, ...d.limits].filter(Boolean).join(" ")}`.trim() };
      const head =
        d.reason === "off" ? "Not checked — paid-tool calls are switched off on this server (SB_PROVIDERS=off)."
        : d.reason === "demo" ? "Not checked — the demo brand does not call the paid tools."
        : d.reason === "no_key" ? `No ${name} key saved.`
        : d.reason === "rejected" ? `${name} rejected the key.`
        : d.reason === "no_credit" ? `${name} accepted the key, but there is no credit left on it.`
        : d.reason === "plan" ? `${name} accepted the key, but the plan does not include API access.`
        : `The ${name} check could not be completed.`;
      return { ok: false, message: [head, d.reason === "off" || d.reason === "demo" || d.reason === "no_key" ? "" : d.note].filter(Boolean).join(" ") };
    }
    return { ok: false, message: "Unknown key." };
  } catch (e) {
    if (e instanceof Anthropic.AuthenticationError) return { ok: false, message: "Anthropic rejected the key." };
    if (e instanceof Anthropic.NotFoundError) return { ok: true, message: "Key is valid, but claude-opus-5-5 is not available to it — pick another model below." };
    return { ok: false, message: "Couldn't complete the check — the provider could not be reached." };
  }
}

export async function modelRoutes(tenantId: string) {
  return Promise.all((Object.keys(TASKS) as TaskKey[]).map(async (k) => {
    const cur = await resolveRoute(tenantId, k);
    // what the task really runs on: an OpenRouter model this account cannot use is replaced by the next one that works
    const using = cur.provider === "openrouter" ? await usableOpenRouterModel(cur.model) : cur.model;
    return { task: k, label: TASKS[k].label, why: TASKS[k].why, default: { provider: TASKS[k].provider, model: TASKS[k].model }, current: { provider: cur.provider, model: cur.model, effort: cur.effort }, using, swapped: using !== cur.model };
  }));
}

/**
 * Ping every distinct model the tasks are routed to (one tiny real call each, a few cents in all) and say, per
 * task, whether its model answers — and which model the task will run on if it does not.
 */
export async function checkModels(tenantId: string) {
  const routes = await modelRoutes(tenantId);
  const distinct = [...new Map(routes.map((r) => [`${r.current.provider}|${r.current.model}`, r.current])).values()];
  const results = new Map<string, Awaited<ReturnType<typeof pingModel>>>();
  let next = 0;
  await Promise.all(Array.from({ length: 4 }, async () => {
    for (;;) {
      const r = distinct[next++];
      if (!r) return;
      results.set(`${r.provider}|${r.model}`, await pingModel(tenantId, r.provider, r.model));
    }
  }));
  // an alternate a task would fall to must itself be proven
  const after = await modelRoutes(tenantId);
  for (const r of after) if (r.swapped && !results.has(`openrouter|${r.using}`)) results.set(`openrouter|${r.using}`, await pingModel(tenantId, "openrouter", r.using));
  const final = await modelRoutes(tenantId);
  return final.map((r) => {
    const own = results.get(`${r.current.provider}|${r.current.model}`);
    const alt = r.swapped ? results.get(`openrouter|${r.using}`) : undefined;
    return { task: r.task, label: r.label, provider: r.current.provider, model: r.current.model, ok: !!own?.ok, ms: own?.ms ?? 0, error: own?.error ?? null, using: r.using, swapped: r.swapped, using_ok: r.swapped ? !!alt?.ok : !!own?.ok };
  });
}

export async function setModelRoute(tenantId: string, task: TaskKey, route: { provider: "openrouter" | "anthropic"; model: string; effort?: string } | null) {
  await tx([tenantId], async (q) => {
    const row = await q.one<{ settings: { llm?: { tasks?: Record<string, unknown> } } }>(`select settings from tenants where id = $1`, [tenantId]);
    const s = row?.settings ?? {};
    const tasks = { ...(s.llm?.tasks ?? {}) };
    if (route) tasks[task] = route;
    else delete tasks[task];
    await q.q(`update tenants set settings = $2 where id = $1`, [tenantId, JSON.stringify({ ...s, llm: { ...(s.llm ?? {}), tasks } })]);
  });
}
export { ANTHROPIC_MODELS };
