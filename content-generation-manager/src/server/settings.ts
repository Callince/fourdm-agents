import "server-only";
import Anthropic from "@anthropic-ai/sdk";
import { tx } from "./db";
import { putCredential } from "./vault";
import { ANTHROPIC_MODELS, TASKS, cleanKey, googleApiKey, providerKey, resolveRoute, serviceKey, workspaceCredential, type TaskKey } from "./llm";
import { saveProviderKey } from "./connect/creds";
import { ConnectError } from "./connect/google";
import { testWindsorKey } from "./connect/windsor";
import { clearProviderStatusCache, pagespeedKeyCheck, providerDetail } from "./providers";

/**
 * Keys this app uses. Model keys (OpenRouter, Anthropic) and tool keys (Windsor.ai, DataForSEO,
 * Ahrefs, Apify, PageSpeed Insights). Lookup order for every key: this brand's vault → another brand of the same
 * workspace → the agency's shared store (~/.config/fourdm/connectors.json) → environment.
 * A key is never shown again once saved — not even its last characters.
 */
export const KEY_KINDS = [
  { kind: "openrouter", label: "OpenRouter", group: "models", fields: ["api_key"], used: "The model behind most agents' write-ups (see “Model per task” below).", docs: "https://openrouter.ai/keys", placeholder: "sk-or-v1-…" },
  { kind: "anthropic", label: "Anthropic (Claude)", group: "models", fields: ["api_key"], used: "The agents routed to Claude, and the fallback when an OpenRouter call fails.", docs: "https://console.anthropic.com/settings/keys", placeholder: "sk-ant-…" },
  { kind: "windsor", label: "Windsor.ai", group: "tools", fields: ["api_key"], used: "The primary route for Google Search Console and GA4. Every call is scoped to the brand's selected property.", docs: "https://onboard.windsor.ai/app/api-key", placeholder: "" },
  { kind: "dataforseo", label: "DataForSEO", group: "tools", fields: ["login", "api_key"], used: "Search results, keyword volumes and difficulty, competitor rankings, backlinks, Lighthouse, AI mentions, local listings — third-party estimates, labelled as such.", docs: "https://app.dataforseo.com/api-access", placeholder: "API password" },
  { kind: "ahrefs", label: "Ahrefs", group: "tools", fields: ["api_key"], used: "Backlinks, referring domains, Domain Rating, organic keywords and pages, Brand Radar. Needs a plan with API access.", docs: "https://app.ahrefs.com/account/api-keys", placeholder: "" },
  { kind: "apify", label: "Apify", group: "tools", fields: ["api_token"], used: "Crawlers for competitor sites, search result pages, maps and review listings, and AI answer engines.", docs: "https://console.apify.com/account/integrations", placeholder: "apify_api_…" },
  { kind: "pagespeed", label: "Google PageSpeed Insights", group: "tools", fields: ["api_key"], used: "Core Web Vitals for the technical audit — Lighthouse lab timings and real-user field data (Chrome UX Report). Free; a key gives the app its own daily quota instead of Google's shared one. Create a Google Cloud API key and enable the PageSpeed Insights API on its project.", docs: "https://developers.google.com/speed/docs/insights/v5/get-started#APIKey", placeholder: "AIza…" },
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
  if (kind === "dataforseo" || kind === "ahrefs" || kind === "apify") {
    await saveProviderKey(tenantId, kind, { login, value });
    clearProviderStatusCache();
    return;
  }
  const clean = kind === "pagespeed" ? googleApiKey(value) : cleanKey(kind, value);
  if (!clean) throw new ConnectError("That doesn't contain a key", "Paste the key itself.");
  await tx([tenantId], (q) => putCredential(q, tenantId, kind, { api_key: clean }));
}

/** Forget this brand's own copy of a key (a workspace or shared key, if any, then takes over). */
export async function forgetKey(tenantId: string, kind: KeyKind) {
  await tx([tenantId], (q) => q.q(`delete from credentials where tenant_id = $1 and kind = $2`, [tenantId, kind]));
  if (kind === "dataforseo" || kind === "ahrefs" || kind === "apify") {
    await tx([tenantId], (q) => q.q(`delete from connections where tenant_id = $1 and key = $2`, [tenantId, kind])).catch(() => {});
    clearProviderStatusCache();
  }
}

const TOOL_LABEL = { dataforseo: "DataForSEO", ahrefs: "Ahrefs", apify: "Apify" } as const;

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
    if (kind === "dataforseo" || kind === "ahrefs" || kind === "apify") {
      const d = await providerDetail(tenantId, kind, true);
      const name = TOOL_LABEL[kind];
      if (d.ok) return { ok: true, message: `${name} accepted the key${d.account ? ` (${d.account})` : ""} · ${[d.note, ...d.limits].filter(Boolean).join(" ")}`.trim() };
      const head =
        d.reason === "off" && kind === "ahrefs" && process.env.CGM_PROVIDERS !== "off" ? "Ahrefs is switched off in this app — nothing calls it, so the key is not checked. DataForSEO is used instead."
        : d.reason === "off" ? "Not checked — paid-tool calls are switched off on this server (CGM_PROVIDERS=off)."
        : d.reason === "demo" ? "Not checked — the demo brand does not call the paid tools."
        : d.reason === "no_key" ? `No ${name} key saved.`
        : d.reason === "rejected" ? `${name} rejected the key.`
        : d.reason === "no_credit" ? `${name} accepted the key, but there is no credit left on it.`
        : d.reason === "plan" ? `${name} accepted the key, but the plan does not include API access.`
        : `The ${name} check could not be completed.`;
      return { ok: false, message: [head, d.reason === "off" || d.reason === "demo" || d.reason === "no_key" ? "" : d.note].filter(Boolean).join(" ") };
    }
    if (kind === "pagespeed") {
      const c = await pagespeedKeyCheck(tenantId);
      if (c.ok) return { ok: true, message: `Google accepted the key · ${c.note}` };
      const head =
        c.reason === "off" ? "Not checked — paid-tool calls are switched off on this server (CGM_PROVIDERS=off)."
        : c.reason === "no_key" ? "No PageSpeed key saved."
        : c.reason === "rejected" ? "Google rejected the key."
        : c.reason === "plan" ? "Google accepted the key, but the PageSpeed Insights API is not enabled for it."
        : c.reason === "no_credit" ? "Google accepted the key, but its PageSpeed quota for today is used up."
        : "The PageSpeed check could not be completed.";
      return { ok: false, message: [head, c.reason === "off" || c.reason === "no_key" ? "" : c.note].filter(Boolean).join(" ") };
    }
    const key = await serviceKey(tenantId, "windsor");
    if (!key) return { ok: false, message: "No Windsor.ai key saved." };
    const t = await testWindsorKey(key);
    return t.ok ? { ok: true, message: "Key is valid." } : { ok: false, message: `${t.message} Copy it again from onboard.windsor.ai → API key.` };
  } catch (e) {
    if (e instanceof Anthropic.AuthenticationError) return { ok: false, message: "Anthropic rejected the key." };
    if (e instanceof Anthropic.NotFoundError) return { ok: true, message: "Key is valid, but claude-opus-5-5 is not available to it — pick another model below." };
    return { ok: false, message: "Couldn't complete the check — the provider could not be reached." };
  }
}

export async function modelRoutes(tenantId: string) {
  return Promise.all((Object.keys(TASKS) as TaskKey[]).map(async (k) => {
    const cur = await resolveRoute(tenantId, k);
    return { task: k, label: TASKS[k].label, why: TASKS[k].why, default: { provider: TASKS[k].provider, model: TASKS[k].model }, current: { provider: cur.provider, model: cur.model, effort: cur.effort } };
  }));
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
