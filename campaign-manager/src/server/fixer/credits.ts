import "server-only";
import { providerKeys, testWindsor } from "./app";

/**
 * Credits & keys: for every paid service the app calls — is there a key, does the provider accept it,
 * and how much credit is left where the provider says. Read-only: nothing here spends anything.
 * Adding credit is a payment, and payments happen on the provider's own billing page (linked).
 */
export type Credit = {
  id: string; label: string; used: string; billing: string; keys: string;
  key: "missing" | "ok" | "rejected" | "unknown";
  hint: string | null;
  /** What the provider reports, in words. */
  balance: string | null;
  /** low: needs attention · empty: calls are failing for lack of credit. */
  level: "ok" | "low" | "empty" | "unknown";
  note: string | null;
};

async function getJson(url: string, headers: Record<string, string>, init: RequestInit = {}): Promise<{ status: number; body: Record<string, unknown> }> {
  try {
    const r = await fetch(url, { ...init, headers: { ...headers, ...(init.headers as Record<string, string> | undefined) }, signal: AbortSignal.timeout(15000) });
    return { status: r.status, body: ((await r.json().catch(() => ({}))) ?? {}) as Record<string, unknown> };
  } catch {
    return { status: 0, body: {} };
  }
}
const usd = (n: number) => `$${n.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const num = (v: unknown) => (typeof v === "number" && isFinite(v) ? v : null);

async function check(id: string, key: string): Promise<Pick<Credit, "key" | "balance" | "level" | "note">> {
  if (id === "openrouter") {
    const r = await getJson("https://openrouter.ai/api/v1/credits", { authorization: `Bearer ${key}` });
    const d = (r.body.data ?? {}) as Record<string, unknown>;
    const total = num(d.total_credits), spent = num(d.total_usage);
    if (r.status === 200 && total != null && spent != null) {
      const left = total - spent;
      return { key: "ok", balance: `${usd(left)} left of ${usd(total)} bought`, level: left <= 0.05 ? "empty" : left < 5 ? "low" : "ok", note: left <= 0.05 ? "Calls routed to OpenRouter are failing and fall over to the Anthropic key, which costs more for the small tasks." : null };
    }
    const k = await getJson("https://openrouter.ai/api/v1/key", { authorization: `Bearer ${key}` });
    if (k.status === 401 || r.status === 401) return { key: "rejected", balance: null, level: "unknown", note: "OpenRouter does not accept this key." };
    const kd = (k.body.data ?? {}) as Record<string, unknown>;
    const rem = num(kd.limit_remaining);
    if (k.status === 200) return { key: "ok", balance: rem != null ? `${usd(rem)} left on this key's limit` : `${usd(num(kd.usage) ?? 0)} used; the key has no limit of its own`, level: rem != null ? (rem <= 0.05 ? "empty" : rem < 5 ? "low" : "ok") : "unknown", note: rem == null ? "This key cannot read the account balance — check it on OpenRouter." : null };
    return { key: "unknown", balance: null, level: "unknown", note: "OpenRouter could not be reached just now." };
  }
  if (id === "anthropic") {
    // Counting tokens is free and proves the key is accepted. Anthropic has no balance endpoint for ordinary keys.
    const r = await getJson("https://api.anthropic.com/v1/messages/count_tokens", { "x-api-key": key, "anthropic-version": "2023-06-01", "content-type": "application/json" }, { method: "POST", body: JSON.stringify({ model: "claude-haiku-4-5", messages: [{ role: "user", content: "hi" }] }) });
    if (r.status === 200) return { key: "ok", balance: null, level: "unknown", note: "Anthropic does not let an API key read its balance — the amount is on the billing page." };
    if (r.status === 401 || r.status === 403) return { key: "rejected", balance: null, level: "unknown", note: "Anthropic does not accept this key." };
    const msg = String((r.body.error as { message?: string } | undefined)?.message ?? "");
    if (/credit balance|billing/i.test(msg)) return { key: "ok", balance: "No credit left", level: "empty", note: "Model calls on the Anthropic key are failing until credit is added." };
    return { key: "unknown", balance: null, level: "unknown", note: r.status ? `Anthropic answered ${r.status}.` : "Anthropic could not be reached just now." };
  }
  if (id === "apify") {
    const r = await getJson("https://api.apify.com/v2/users/me/limits", { authorization: `Bearer ${key}` });
    if (r.status === 401) return { key: "rejected", balance: null, level: "unknown", note: "Apify does not accept this token." };
    const d = (r.body.data ?? {}) as { limits?: { maxMonthlyUsageUsd?: number }; current?: { monthlyUsageUsd?: number } };
    const max = num(d.limits?.maxMonthlyUsageUsd), used = num(d.current?.monthlyUsageUsd);
    if (r.status === 200 && max != null && used != null) return { key: "ok", balance: `${usd(Math.max(0, max - used))} left this month (${usd(used)} of ${usd(max)} used)`, level: max - used <= 0.5 ? "empty" : max - used < 5 ? "low" : "ok", note: null };
    return { key: r.status === 200 ? "ok" : "unknown", balance: null, level: "unknown", note: r.status === 200 ? null : "Apify could not be reached just now." };
  }
  if (id === "windsor") {
    try {
      if (!testWindsor) return { key: "unknown", balance: null, level: "unknown", note: null };
      const t = await testWindsor(key);
      return { key: t.ok ? "ok" : /rejected/i.test(t.message) ? "rejected" : "unknown", balance: null, level: "unknown", note: t.ok ? "Windsor.ai bills by plan, not by credit — the plan and its limits are on its billing page." : t.message };
    } catch {
      return { key: "unknown", balance: null, level: "unknown", note: null };
    }
  }
  if (id === "dataforseo") {
    const r = await getJson("https://api.dataforseo.com/v3/appendix/user_data", { authorization: `Basic ${key}` });
    const bal = num((((r.body.tasks as { result?: { money?: { balance?: number } }[] }[] | undefined)?.[0]?.result?.[0]?.money) ?? {}).balance);
    if (r.status === 401) return { key: "rejected", balance: null, level: "unknown", note: "DataForSEO does not accept these credentials." };
    if (bal != null) return { key: "ok", balance: `${usd(bal)} left`, level: bal <= 0.1 ? "empty" : bal < 5 ? "low" : "ok", note: null };
    return { key: "unknown", balance: null, level: "unknown", note: "DataForSEO did not report a balance." };
  }
  if (id === "ahrefs") {
    const r = await getJson("https://api.ahrefs.com/v3/subscription-info/limits-and-usage", { authorization: `Bearer ${key}`, accept: "application/json" });
    if (r.status === 401 || r.status === 403) return { key: "rejected", balance: null, level: "unknown", note: String((r.body.error as string | undefined) ?? "Ahrefs does not accept this key or the plan has no API access.").slice(0, 200) };
    const l = (r.body.limits_and_usage ?? {}) as Record<string, unknown>;
    const lim = num(l.units_limit_workspace), use = num(l.units_usage_workspace);
    if (r.status === 200 && lim != null && use != null) return { key: "ok", balance: `${(lim - use).toLocaleString()} API units left this period`, level: lim - use <= 0 ? "empty" : lim - use < lim * 0.1 ? "low" : "ok", note: null };
    return { key: r.status === 200 ? "ok" : "unknown", balance: null, level: "unknown", note: null };
  }
  return { key: "unknown", balance: null, level: "unknown", note: null };
}

export async function credits(tenantId: string | null): Promise<Credit[]> {
  const keys = await providerKeys(tenantId);
  return Promise.all(keys.map(async (k) => {
    const base = { id: k.id, label: k.label, used: k.used, billing: k.billing, keys: k.keys, hint: k.key ? `••••${k.key.slice(-4)}` : null };
    if (!k.key) return { ...base, key: "missing" as const, balance: null, level: "unknown" as const, note: "No key saved. Add it in Settings → Keys." };
    return { ...base, ...(await check(k.id, k.key).catch(() => ({ key: "unknown" as const, balance: null, level: "unknown" as const, note: "The check failed." }))) };
  }));
}
