import "server-only";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import Anthropic from "@anthropic-ai/sdk";
import { tx } from "./db";
import { getCredential } from "./vault";
import { ANTHROPIC_MODELS, TASKS, cleanKey, providerKey, resolveRoute, serviceKey, workspaceCredential, type TaskKey } from "./llm";

export const KEY_KINDS = [
  { kind: "openrouter", label: "OpenRouter", field: "api_key", shared: "openrouter_key", used: "Brief documents, medium suggestions, brand, competitors, budget, platform algorithms, cost benchmarks, live funnel", docs: "https://openrouter.ai/keys", placeholder: "sk-or-v1-…" },
  { kind: "anthropic", label: "Anthropic (Claude)", field: "api_key", shared: "anthropic_key", used: "Past campaign analysis, objective assessment, the campaign architect", docs: "https://console.anthropic.com/settings/keys", placeholder: "sk-ant-…" },
  { kind: "windsor", label: "Windsor.ai", field: "api_key", shared: "windsor_api_key", used: "The primary route for connecting Meta, Google Ads, GA4 and Search Console", docs: "https://onboard.windsor.ai/app/api-key", placeholder: "" },
  { kind: "apify", label: "Apify", field: "api_token", shared: "apify_token", used: "Competitor ad libraries (Meta Ad Library, Google Ads Transparency) and hard-to-crawl sites", docs: "https://console.apify.com/account/integrations", placeholder: "apify_api_…" },
] as const;
export type KeyKind = (typeof KEY_KINDS)[number]["kind"];

export async function keyStatus(tenantId: string) {
  let shared: Record<string, unknown> = {};
  try {
    shared = JSON.parse(fs.readFileSync(path.join(os.homedir(), ".config/fourdm/connectors.json"), "utf8"));
  } catch {}
  return Promise.all(KEY_KINDS.map(async (k) => {
    const cred = await workspaceCredential(tenantId, k.kind);
    const own = cred?.own ? cred : null;
    const v = cleanKey(k.kind, own?.secret?.[k.field]);
    const ws = !own && cred ? cleanKey(k.kind, cred.secret[k.field] ?? cred.secret.api_key ?? cred.secret.api_token) : "";
    if (ws) return { kind: k.kind, label: k.label, used: k.used, docs: k.docs, placeholder: k.placeholder, configured: true, source: "workspace" as const, from: cred!.brand, hint: `••••${ws.slice(-4)}` };
    const sh = typeof shared[k.shared] === "string" && cleanKey(k.kind, shared[k.shared] as string);
    return { kind: k.kind, label: k.label, used: k.used, docs: k.docs, placeholder: k.placeholder, configured: !!(v || sh), from: "", source: v ? ("brand" as const) : sh ? ("shared" as const) : null, hint: v ? `••••${v.slice(-4)}` : sh ? `••••${(sh as string).slice(-4)}` : null };
  }));
}

/** Free, read-only checks that a key authenticates. */
export async function testKey(tenantId: string, kind: KeyKind): Promise<{ ok: boolean; message: string }> {
  try {
    if (kind === "openrouter") {
      const key = await providerKey(tenantId, "openrouter");
      if (!key) return { ok: false, message: "No OpenRouter key saved." };
      const r = await fetch("https://openrouter.ai/api/v1/key", { headers: { authorization: `Bearer ${key}` }, signal: AbortSignal.timeout(15000) });
      const j = (await r.json().catch(() => ({}))) as { data?: { label?: string; limit_remaining?: number | null; usage?: number } };
      return r.ok ? { ok: true, message: `Key is valid${j.data?.limit_remaining != null ? ` · $${Number(j.data.limit_remaining).toFixed(2)} credit remaining` : ""}.` } : { ok: false, message: `OpenRouter answered HTTP ${r.status}${(j as { error?: { message?: string } }).error?.message ? ` — “${(j as { error?: { message?: string } }).error!.message}”` : ""}. The key that was sent is ${key.length} characters, ending ${key.slice(-4)}.` };
    }
    if (kind === "anthropic") {
      const key = await providerKey(tenantId, "anthropic");
      if (!key) return { ok: false, message: "No Anthropic key saved." };
      const client = new Anthropic({ apiKey: key, maxRetries: 0, timeout: 15000 });
      const m = await client.models.retrieve("claude-opus-5-5");
      return { ok: true, message: `Key is valid · ${m.display_name} is available.` };
    }
    if (kind === "apify") {
      const key = await serviceKey(tenantId, "apify");
      if (!key) return { ok: false, message: "No Apify token saved." };
      const r = await fetch("https://api.apify.com/v2/users/me", { headers: { authorization: `Bearer ${key}` }, signal: AbortSignal.timeout(15000) });
      const j = (await r.json().catch(() => ({}))) as { data?: { username?: string; plan?: { id?: string } }; error?: { type?: string; message?: string } };
      if (r.ok) return { ok: true, message: `Token is valid · account ${j.data?.username ?? "?"}${j.data?.plan?.id ? ` (${j.data.plan.id} plan)` : ""}.` };
      const shape = /^apify_api_[A-Za-z0-9]{36}$/.test(key) ? "It has the right shape for an Apify API token" : "It does not look like an Apify API token (expected apify_api_ followed by 36 letters and digits)";
      return { ok: false, message: `Apify answered HTTP ${r.status}${j.error?.message ? ` — “${j.error.message}”` : ""}. The token that was sent is ${key.length} characters, ending ${key.slice(-4)}. ${shape}${r.status === 401 ? ", so Apify does not recognise this exact token: it was regenerated or deleted in Apify, belongs to another Apify account, or one character differs from the working copy. Copy it again from Apify Console → Settings → API & Integrations." : "."}` };
    }
    const key = await serviceKey(tenantId, "windsor");
    if (!key) return { ok: false, message: "No Windsor.ai key saved." };
    const r = await fetch(`https://connectors.windsor.ai/facebook?api_key=${encodeURIComponent(key)}&fields=account_id&date_preset=last_3d`, { signal: AbortSignal.timeout(60000) });
    const t = await r.text();
    // Measured: Windsor answers a wrong key with HTTP 400, code "user_error", "Please check the API key used".
    if (/check the api key|invalid.*api.?key|unauthori[sz]ed|forbidden/i.test(t) || r.status === 401 || r.status === 403)
      return { ok: false, message: `Windsor.ai does not recognise this key (HTTP ${r.status}). The key that was sent is ${key.length} characters, ending ${key.slice(-4)}. Copy it again from onboard.windsor.ai → API key.` };
    if (!r.ok && !/no_accounts_configured/.test(t)) return { ok: false, message: `Windsor.ai answered HTTP ${r.status}: ${t.replace(/\s+/g, " ").slice(0, 160)}` };
    return { ok: true, message: /no_accounts_configured/.test(t) ? "Key is valid · no Meta account is connected in Windsor yet." : "Key is valid." };
  } catch (e) {
    if (e instanceof Anthropic.AuthenticationError) return { ok: false, message: "Anthropic rejected the key." };
    if (e instanceof Anthropic.NotFoundError) return { ok: true, message: "Key is valid, but claude-opus-5-5 is not available to it — pick another model below." };
    return { ok: false, message: `Couldn't complete the check: ${(e as Error).message}` };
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
