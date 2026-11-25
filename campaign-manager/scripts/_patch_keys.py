"""One-off patch: tolerate stray pasted characters in keys; make key-check messages state the real reason."""
import io

def edit(path, pairs):
    s = io.open(path, encoding="utf-8").read()
    for a, b in pairs:
        assert a in s, "anchor not found in %s: %s" % (path, a[:60])
        s = s.replace(a, b, 1)
    io.open(path, "w", encoding="utf-8").write(s)

CLEAN = r'''/**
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

function sharedStore(): Record<string, unknown> {'''

edit("src/server/llm.ts", [
    ("function sharedStore(): Record<string, unknown> {", CLEAN),
    ('''  if (cred?.secret?.api_key) return cred.secret.api_key;
  const shared = sharedStore();
  const v = provider === "openrouter" ? shared.openrouter_key : shared.anthropic_key;
  if (typeof v === "string" && v.trim()) return v.trim();
  const env = provider === "openrouter" ? process.env.OPENROUTER_API_KEY : process.env.ANTHROPIC_API_KEY;
  return env?.trim() || null;''',
     '''  if (cred?.secret?.api_key) return cleanKey(provider, cred.secret.api_key) || null;
  const shared = sharedStore();
  const v = provider === "openrouter" ? shared.openrouter_key : shared.anthropic_key;
  if (typeof v === "string" && v.trim()) return cleanKey(provider, v) || null;
  const env = provider === "openrouter" ? process.env.OPENROUTER_API_KEY : process.env.ANTHROPIC_API_KEY;
  return cleanKey(provider, env) || null;'''),
    ('''  if (own) return own.trim();
  const shared = sharedStore();
  const v = kind === "apify" ? shared.apify_token : shared.windsor_api_key;
  if (typeof v === "string" && v.trim()) return v.trim();
  return (kind === "apify" ? process.env.APIFY_TOKEN : process.env.WINDSOR_API_KEY)?.trim() || null;''',
     '''  if (own) return cleanKey(kind, own) || null;
  const shared = sharedStore();
  const v = kind === "apify" ? shared.apify_token : shared.windsor_api_key;
  if (typeof v === "string" && v.trim()) return cleanKey(kind, v) || null;
  return cleanKey(kind, kind === "apify" ? process.env.APIFY_TOKEN : process.env.WINDSOR_API_KEY) || null;'''),
])

edit("src/server/settings.ts", [
    ('import { ANTHROPIC_MODELS, TASKS, providerKey, resolveRoute, serviceKey, type TaskKey } from "./llm";',
     'import { ANTHROPIC_MODELS, TASKS, cleanKey, providerKey, resolveRoute, serviceKey, type TaskKey } from "./llm";'),
    ('''    const v = own?.secret?.[k.field];
    const sh = typeof shared[k.shared] === "string" && (shared[k.shared] as string).trim();''',
     '''    const v = cleanKey(k.kind, own?.secret?.[k.field]);
    const sh = typeof shared[k.shared] === "string" && cleanKey(k.kind, shared[k.shared] as string);'''),
    (''' : { ok: false, message: `OpenRouter rejected the key (HTTP ${r.status}).` };''',
     ''' : { ok: false, message: `OpenRouter answered HTTP ${r.status}${(j as { error?: { message?: string } }).error?.message ? ` — “${(j as { error?: { message?: string } }).error!.message}”` : ""}. The key that was sent is ${key.length} characters, ending ${key.slice(-4)}.` };'''),
    ('''      const j = (await r.json().catch(() => ({}))) as { data?: { username?: string; plan?: { id?: string } } };
      return r.ok ? { ok: true, message: `Token is valid · account ${j.data?.username ?? "?"}${j.data?.plan?.id ? ` (${j.data.plan.id} plan)` : ""}.` } : { ok: false, message: `Apify rejected the token (HTTP ${r.status}).` };''',
     '''      const j = (await r.json().catch(() => ({}))) as { data?: { username?: string; plan?: { id?: string } }; error?: { type?: string; message?: string } };
      if (r.ok) return { ok: true, message: `Token is valid · account ${j.data?.username ?? "?"}${j.data?.plan?.id ? ` (${j.data.plan.id} plan)` : ""}.` };
      const shape = /^apify_api_[A-Za-z0-9]{36}$/.test(key) ? "It has the right shape for an Apify API token" : "It does not look like an Apify API token (expected apify_api_ followed by 36 letters and digits)";
      return { ok: false, message: `Apify answered HTTP ${r.status}${j.error?.message ? ` — “${j.error.message}”` : ""}. The token that was sent is ${key.length} characters, ending ${key.slice(-4)}. ${shape}${r.status === 401 ? ", so Apify does not recognise this exact token: it was regenerated or deleted in Apify, belongs to another Apify account, or one character differs from the working copy. Copy it again from Apify Console → Settings → API & Integrations." : "."}` };'''),
    ('''    if (/invalid.*api.?key|unauthori[sz]ed|forbidden/i.test(t) || r.status === 401 || r.status === 403) return { ok: false, message: "Windsor.ai rejected the key." };''',
     '''    // Measured: Windsor answers a wrong key with HTTP 400, code "user_error", "Please check the API key used".
    if (/check the api key|invalid.*api.?key|unauthori[sz]ed|forbidden/i.test(t) || r.status === 401 || r.status === 403)
      return { ok: false, message: `Windsor.ai does not recognise this key (HTTP ${r.status}). The key that was sent is ${key.length} characters, ending ${key.slice(-4)}. Copy it again from onboard.windsor.ai → API key.` };
    if (!r.ok && !/no_accounts_configured/.test(t)) return { ok: false, message: `Windsor.ai answered HTTP ${r.status}: ${t.replace(/\\s+/g, " ").slice(0, 160)}` };'''),
])

edit("src/app/api/settings/keys/route.ts", [
    ('import { body, tenantRoute } from "@/server/http";', 'import { bad, body, tenantRoute } from "@/server/http";'),
    ('import { KEY_KINDS, testKey } from "@/server/settings";', 'import { KEY_KINDS, testKey } from "@/server/settings";\nimport { cleanKey } from "@/server/llm";'),
    ('''    const def = KEY_KINDS.find((k) => k.kind === kind)!;''',
     '''    const def = KEY_KINDS.find((k) => k.kind === kind)!;
    const clean = cleanKey(kind, value);
    if (!clean) throw bad("That doesn't contain a key", "Paste the key itself.");'''),
    ("await putCredential(q, auth.tenantId, kind, { [def.field]: value });", "await putCredential(q, auth.tenantId, kind, { [def.field]: clean });"),
])
print("patched")
