import "server-only";
import Anthropic from "@anthropic-ai/sdk";
import { tx } from "./db";
import { putCredential } from "./vault";
import { ANTHROPIC_MODELS, TASKS, cleanKey, fallbackOf, providerKey, resolveRoute, serviceKey, workspaceCredential, type TaskKey } from "./llm";
import { liveModel } from "./llm-peers";
import { addWindsorKey, saveProviderKey } from "./connect/creds";
import { ConnectError } from "./connect/google";
import { testWindsorKey } from "./connect/windsor";
import { clearProviderStatusCache, providerDetail } from "./providers";

/**
 * Keys this app uses. Model keys (Anthropic, OpenRouter) and tool keys (Windsor.ai, Apify, DataForSEO, Instagram
 * Graph, YouTube Data). Lookup order for every key: this brand's vault → another brand of the same workspace → the
 * agency's shared store (~/.config/fourdm/connectors.json) → environment.
 * A key is never shown again once saved — not even its last characters.
 */
export const KEY_KINDS = [
  { kind: "anthropic", label: "Anthropic (Claude)", group: "models", fields: ["api_key"], used: "Every step that may carry the client's own data — the brief, forensics, the audience reading, the plan and the summary. First-party data is sent to Anthropic only.", docs: "https://console.anthropic.com/settings/keys", placeholder: "sk-ant-…" },
  { kind: "openrouter", label: "OpenRouter", group: "models", fields: ["api_key"], used: "Public scraped data only — competitor ad tagging, creative vision and the cross-model verifier — through providers with zero data retention.", docs: "https://openrouter.ai/keys", placeholder: "sk-or-v1-…" },
  { kind: "windsor", label: "Windsor.ai", group: "tools", fields: ["api_key"], used: "The brand's ad accounts, GA4, Search Console and organic social. Every call is scoped to the brand's selected account.", docs: "https://onboard.windsor.ai/app/api-key", placeholder: "" },
  { kind: "apify", label: "Apify", group: "tools", fields: ["api_token"], used: "Competitor ads from the Meta Ad Library and Google's Ads Transparency Center. Metered against each brief's cost cap.", docs: "https://console.apify.com/account/integrations", placeholder: "apify_api_…" },
  { kind: "dataforseo", label: "DataForSEO", group: "tools", fields: ["login", "api_key"], used: "Search presence of the brand and its competitors — third-party estimates, labelled as such. Metered against each brief's cost cap.", docs: "https://app.dataforseo.com/api-access", placeholder: "API password" },
  { kind: "instagram", label: "Instagram Graph API token", group: "tools", fields: ["api_key"], used: "Competitors' public Instagram posts through Business Discovery, from the agency's own Instagram business account. Free.", docs: "https://developers.facebook.com/docs/instagram-platform/instagram-api-with-facebook-login/business-discovery", placeholder: "EAA…" },
  { kind: "youtube", label: "YouTube Data API key", group: "tools", fields: ["api_key"], used: "Competitors' public YouTube videos with views, likes and comments. Free within the daily quota.", docs: "https://console.cloud.google.com/apis/credentials", placeholder: "AIza…" },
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

/** Save a key in this brand's vault. Returns nothing secret. */
export async function saveKey(tenantId: string, kind: KeyKind, value: string, login?: string) {
  if (kind === "dataforseo" || kind === "apify" || kind === "instagram" || kind === "youtube") {
    await saveProviderKey(tenantId, kind, { login, value });
    clearProviderStatusCache();
    return;
  }
  if (kind === "windsor") return void (await addWindsorKey(tenantId, value));
  const clean = cleanKey(kind, value);
  if (!clean) throw new ConnectError("That doesn't contain a key", "Paste the key itself.");
  await tx([tenantId], (q) => putCredential(q, tenantId, kind, { api_key: clean }));
}

/** Forget this brand's own copy of a key (a workspace or shared key, if any, then takes over). */
export async function forgetKey(tenantId: string, kind: KeyKind) {
  await tx([tenantId], (q) => q.q(`delete from credentials where tenant_id = $1 and kind = $2`, [tenantId, kind]));
  if (kind === "dataforseo" || kind === "apify" || kind === "instagram" || kind === "youtube") {
    await tx([tenantId], (q) => q.q(`delete from connections where tenant_id = $1 and key = $2`, [tenantId, kind])).catch(() => {});
    clearProviderStatusCache();
  }
}

const TOOL_LABEL = { dataforseo: "DataForSEO", apify: "Apify", instagram: "The Instagram Graph API", youtube: "The YouTube Data API" } as const;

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
      const m = await client.models.retrieve("claude-sonnet-5-5");
      return { ok: true, message: `Key is valid · ${m.display_name} is available.` };
    }
    if (kind === "dataforseo" || kind === "apify" || kind === "instagram" || kind === "youtube") {
      const d = await providerDetail(tenantId, kind, true);
      const name = TOOL_LABEL[kind];
      if (d.ok) return { ok: true, message: `${name} accepted the key${d.account ? ` (${d.account})` : ""} · ${[d.note, ...d.limits].filter(Boolean).join(" ")}`.trim() };
      const head =
        d.reason === "off" ? "Not checked — provider calls are switched off on this server (BMM_PROVIDERS=off)."
        : d.reason === "demo" ? "Not checked — the demo brand does not call the paid tools."
        : d.reason === "no_key" ? `No ${name} key saved.`
        : d.reason === "rejected" ? `${name} rejected the key.`
        : d.reason === "no_credit" ? `${name} accepted the key, but there is no credit left on it.`
        : d.reason === "plan" ? `${name} accepted the key, but it lacks the permission or plan this app needs.`
        : `The ${name} check could not be completed.`;
      return { ok: false, message: [head, d.reason === "off" || d.reason === "demo" || d.reason === "no_key" ? "" : d.note].filter(Boolean).join(" ") };
    }
    const key = await serviceKey(tenantId, "windsor");
    if (!key) return { ok: false, message: "No Windsor.ai key saved." };
    const t = await testWindsorKey(key);
    return t.ok ? { ok: true, message: "Key is valid." } : { ok: false, message: `${t.message} Copy it again from onboard.windsor.ai → API key.` };
  } catch (e) {
    if (e instanceof Anthropic.AuthenticationError) return { ok: false, message: "Anthropic rejected the key." };
    if (e instanceof Anthropic.NotFoundError) return { ok: true, message: "Key is valid, but claude-sonnet-5-5 is not available to it — pick another model below." };
    return { ok: false, message: "Couldn't complete the check — the provider could not be reached." };
  }
}

/**
 * The routing table as it stands for this brand: each task's house route, its named fallback, whether it may carry
 * first-party data (then it is Anthropic-only and cannot be moved), and — for an OpenRouter route — the id the house
 * name resolves to in the live catalogue.
 */
export async function modelRoutes(tenantId: string) {
  return Promise.all((Object.keys(TASKS) as TaskKey[]).map(async (k) => {
    const cur = await resolveRoute(tenantId, k);
    const live = cur.provider === "openrouter" && process.env.BMM_LLM !== "off" ? await liveModel(cur.model).catch(() => cur.model) : cur.model;
    return {
      task: k, label: TASKS[k].label, why: TASKS[k].why, first_party: TASKS[k].firstParty, locked: TASKS[k].firstParty ? ("anthropic" as const) : null,
      default: { provider: TASKS[k].provider, model: TASKS[k].model }, fallback: fallbackOf(k),
      current: { provider: cur.provider, model: cur.model, effort: cur.effort, resolved: live },
    };
  }));
}

export async function setModelRoute(tenantId: string, task: TaskKey, route: { provider: "openrouter" | "anthropic"; model: string; effort?: string } | null) {
  // The security rule is enforced where the route is used (llm.ts); refusing it here as well keeps the setting honest.
  if (route && TASKS[task].firstParty && route.provider !== "anthropic")
    throw new ConnectError(`"${TASKS[task].label}" may carry the client's own data, which is sent to Anthropic only`, "Pick a Claude model on Anthropic for this task. OpenRouter is used for public scraped data only.");
  if (route && route.provider === "anthropic" && !/^claude-/.test(route.model)) throw new ConnectError("That is not an Anthropic model", "Pick one of the Claude models listed.");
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
