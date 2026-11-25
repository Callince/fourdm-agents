import "server-only";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { tx } from "@/server/db";
import { getCredential } from "@/server/vault";

/**
 * Market-data clients: DataForSEO (keyword volume, rank history) and Ahrefs (organic visibility).
 * Credential lookup: tenant vault → ~/.config/fourdm/connectors.json → environment.
 * 30s timeouts, 6h in-memory cache. Callers treat MarketUnavailable as a caveat, never a failure.
 */

export class MarketUnavailable extends Error {
  constructor(public provider: "dataforseo" | "ahrefs", message: string, public hint: string) {
    super(message);
  }
}

const TIMEOUT = 30_000;
const TTL = 6 * 3600_000;
const g = globalThis as unknown as { __apMarketCache?: Map<string, { at: number; v: unknown }> };
const cache = (g.__apMarketCache ??= new Map());

function shared(): Record<string, string> {
  try {
    return JSON.parse(fs.readFileSync(path.join(os.homedir(), ".config/fourdm/connectors.json"), "utf8"));
  } catch {
    return {};
  }
}

/** A base64 "login:password" blob pasted where the password goes — decode it. */
function decodeBlob(s: string | undefined): { login: string; password: string } | null {
  if (!s || s.length < 8 || !/^[A-Za-z0-9+/=]+$/.test(s.trim())) return null;
  try {
    const dec = Buffer.from(s.trim(), "base64").toString("utf8");
    const i = dec.indexOf(":");
    if (i > 0 && /^[\x20-\x7e]+$/.test(dec) && i < dec.length - 1) return { login: dec.slice(0, i), password: dec.slice(i + 1) };
  } catch {}
  return null;
}

export async function dfsCredentials(tenantId: string): Promise<{ login: string; password: string; from: string } | null> {
  const c = await tx([tenantId], (q) => getCredential(q, tenantId, "dataforseo")).catch(() => null);
  if (c?.secret?.password || c?.secret?.login) {
    const blob = decodeBlob(c.secret.password);
    if (blob) return { ...blob, from: "vault" };
    if (c.secret.login && c.secret.password) return { login: c.secret.login, password: c.secret.password, from: "vault" };
  }
  const s = shared();
  if (s.dfs_login || s.dfs_api_key) {
    const blob = decodeBlob(s.dfs_api_key);
    if (blob) return { ...blob, from: "shared config" };
    if (s.dfs_login && s.dfs_api_key) return { login: s.dfs_login, password: s.dfs_api_key, from: "shared config" };
  }
  const el = process.env.DATAFORSEO_LOGIN, ep = process.env.DATAFORSEO_PASSWORD;
  if (ep) {
    const blob = decodeBlob(ep);
    if (blob) return { ...blob, from: "environment" };
    if (el) return { login: el, password: ep, from: "environment" };
  }
  return null;
}

export async function ahrefsKey(tenantId: string): Promise<string | null> {
  const c = await tx([tenantId], (q) => getCredential(q, tenantId, "ahrefs")).catch(() => null);
  if (c?.secret?.api_key) return c.secret.api_key.trim();
  const s = shared();
  if (s.ahrefs_api_key?.trim()) return s.ahrefs_api_key.trim();
  return process.env.AHREFS_API_KEY?.trim() || null;
}

async function timedFetch(url: string, init: RequestInit) {
  try {
    return await fetch(url, { ...init, signal: AbortSignal.timeout(TIMEOUT) });
  } catch (e) {
    const name = (e as Error).name;
    throw new Error(name === "TimeoutError" || name === "AbortError" ? `${new URL(url).host} timed out after 30s` : `Couldn't reach ${new URL(url).host}`);
  }
}

function cached<T>(key: string): T | undefined {
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < TTL) return hit.v as T;
  return undefined;
}

// ── DataForSEO ─────────────────────────────────────────────
type DfsEnvelope = { status_code?: number; status_message?: string; cost?: number; tasks?: { status_code?: number; status_message?: string; result?: unknown[] | null }[] };

async function dfsAuth(tenantId: string) {
  const c = await dfsCredentials(tenantId);
  if (!c) throw new MarketUnavailable("dataforseo", "No DataForSEO credentials configured", "Add them in Settings → Credentials → DataForSEO.");
  return "Basic " + Buffer.from(`${c.login}:${c.password}`).toString("base64");
}

export async function dfsPost<T = unknown>(tenantId: string, endpoint: string, payload: unknown[]): Promise<{ result: T[]; cost: number; cached: boolean }> {
  const auth = await dfsAuth(tenantId);
  const key = `dfs:${auth.slice(-12)}:${endpoint}:${JSON.stringify(payload)}`;
  const hit = cached<{ result: T[]; cost: number }>(key);
  if (hit) return { ...hit, cached: true };
  const res = await timedFetch(`https://api.dataforseo.com/v3/${endpoint}`, {
    method: "POST",
    headers: { authorization: auth, "content-type": "application/json" },
    body: JSON.stringify(payload),
  });
  const j = (await res.json().catch(() => ({}))) as DfsEnvelope;
  if (res.status === 401 || /not authori[sz]ed/i.test(j.status_message ?? ""))
    throw new MarketUnavailable("dataforseo", "DataForSEO rejected the credentials", "Check the API login and API key in Settings → Credentials.");
  if (!res.ok || (j.status_code && j.status_code !== 20000)) throw new Error(`DataForSEO ${endpoint}: ${j.status_message ?? res.status}`);
  const task = j.tasks?.[0];
  if (task?.status_code && task.status_code >= 40000) throw new Error(`DataForSEO ${endpoint}: ${task.status_message}`);
  const out = { result: (task?.result ?? []) as T[], cost: j.cost ?? 0 };
  cache.set(key, { at: Date.now(), v: out });
  return { ...out, cached: false };
}

/** Test for Settings: anything other than "not authorized" means auth worked. */
export async function testDataForSEO(tenantId: string): Promise<{ ok: boolean; message: string }> {
  try {
    const auth = await dfsAuth(tenantId);
    const res = await timedFetch("https://api.dataforseo.com/v3/appendix/user_data", { headers: { authorization: auth } });
    const j = (await res.json().catch(() => ({}))) as DfsEnvelope & { tasks?: { result?: { login?: string; money?: { balance?: number } }[] }[] };
    if (res.status === 401 || /not authori[sz]ed/i.test(j.status_message ?? "")) return { ok: false, message: "DataForSEO says not authorized — check the API login and API key (not your account password)." };
    const r = j.tasks?.[0]?.result?.[0];
    const bal = r?.money?.balance;
    return { ok: true, message: `Connected${r?.login ? ` as ${r.login}` : ""}${typeof bal === "number" ? ` · balance $${bal.toFixed(2)}` : ""}` };
  } catch (e) {
    return { ok: false, message: (e as Error).message };
  }
}

export const LOCATION_CODES: Record<string, number> = { IN: 2356, US: 2840, GB: 2826, AE: 2784, SG: 2702, AU: 2036, CA: 2124 };

/** Google Ads monthly search volume for up to 50 terms. */
export async function searchVolume(tenantId: string, keywords: string[], country = "IN") {
  const kws = [...new Set(keywords.map((k) => k.trim().toLowerCase()).filter((k) => k && k.length <= 80 && k.split(/\s+/).length <= 10))].slice(0, 50);
  if (!kws.length) return { items: [], cost: 0, cached: false };
  const r = await dfsPost<{ keyword: string; search_volume: number | null; competition?: string | null; cpc?: number | null }>(
    tenantId,
    "keywords_data/google_ads/search_volume/live",
    [{ keywords: kws, location_code: LOCATION_CODES[country] ?? 2356, language_code: "en" }],
  );
  return { items: r.result.map((x) => ({ keyword: x.keyword, volume: x.search_volume ?? 0, competition: x.competition ?? null, cpc: x.cpc ?? null })), cost: r.cost, cached: r.cached };
}

/** Monthly organic visibility history (DataForSEO Labs). */
export async function dfsRankHistory(tenantId: string, domain: string, country = "IN") {
  const r = await dfsPost<{ items?: { year: number; month: number; metrics?: { organic?: { etv?: number; count?: number; pos_1?: number; pos_2_3?: number; pos_4_10?: number } } }[] }>(
    tenantId,
    "dataforseo_labs/google/historical_rank_overview/live",
    [{ target: domain, location_code: LOCATION_CODES[country] ?? 2356, language_code: "en" }],
  );
  const items = r.result[0]?.items ?? [];
  return items
    .map((i) => ({ date: `${i.year}-${String(i.month).padStart(2, "0")}-01`, traffic: i.metrics?.organic?.etv ?? 0, keywords: i.metrics?.organic?.count ?? 0, top10: (i.metrics?.organic?.pos_1 ?? 0) + (i.metrics?.organic?.pos_2_3 ?? 0) + (i.metrics?.organic?.pos_4_10 ?? 0) }))
    .sort((a, b) => a.date.localeCompare(b.date));
}

// ── Ahrefs ─────────────────────────────────────────────
export async function ahrefsGet<T = unknown>(tenantId: string, pathname: string, params: Record<string, string>): Promise<{ data: T; cached: boolean }> {
  const key = await ahrefsKey(tenantId);
  if (!key) throw new MarketUnavailable("ahrefs", "No Ahrefs API key configured", "Add it in Settings → Credentials → Ahrefs.");
  const url = `https://api.ahrefs.com/v3/${pathname}?${new URLSearchParams(params)}`;
  const ck = `ahrefs:${key.slice(-6)}:${url}`;
  const hit = cached<T>(ck);
  if (hit) return { data: hit, cached: true };
  const res = await timedFetch(url, { headers: { authorization: `Bearer ${key}`, accept: "application/json" } });
  const j = (await res.json().catch(() => ({}))) as T & { error?: string };
  if (res.status === 401 || res.status === 403) throw new MarketUnavailable("ahrefs", "Ahrefs rejected the API key", "Re-enter the key in Settings → Credentials → Ahrefs.");
  if (!res.ok) throw new Error(`Ahrefs ${pathname}: ${(j as { error?: string }).error ?? res.status}`);
  cache.set(ck, { at: Date.now(), v: j });
  return { data: j, cached: false };
}

export async function testAhrefs(tenantId: string): Promise<{ ok: boolean; message: string }> {
  try {
    const { data } = await ahrefsGet<{ limits_and_usage?: { units_limit_workspace?: number; units_usage_workspace?: number; subscription?: string } }>(tenantId, "subscription-info/limits-and-usage", {});
    const l = data.limits_and_usage;
    return { ok: true, message: `Connected${l?.subscription ? ` · ${l.subscription}` : ""}${l?.units_limit_workspace ? ` · ${l.units_usage_workspace ?? 0}/${l.units_limit_workspace} units used` : ""}` };
  } catch (e) {
    return { ok: false, message: (e as Error).message };
  }
}

/** Weekly organic traffic estimate for a domain over [from, to]. */
export async function ahrefsOrganicHistory(tenantId: string, domain: string, from: string, to: string, country = "IN") {
  const { data } = await ahrefsGet<{ metrics?: { date: string; org_traffic?: number }[] }>(tenantId, "site-explorer/metrics-history", {
    target: domain,
    date_from: from.slice(0, 10),
    date_to: to.slice(0, 10),
    history_grouping: "weekly",
    select: "date,org_traffic",
    country: country.toLowerCase(),
  });
  return (data.metrics ?? []).map((m) => ({ date: m.date, traffic: m.org_traffic ?? 0 }));
}

/** A domain we must not spend API units on (demo / reserved TLDs, localhost). */
export function isPlaceholderDomain(d: string | null | undefined) {
  return !d || /(^|\.)(example|test|invalid|localhost|local)$/i.test(d.trim()) || !d.includes(".");
}
