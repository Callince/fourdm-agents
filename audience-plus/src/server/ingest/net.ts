import "server-only";
import type { NextRequest } from "next/server";
import type { IngestTenant } from "./tenant";

/**
 * HTTP plumbing for the public collector (/c/**, /s/**, webhooks). These endpoints are hit by
 * browsers on brand websites, so they get hand-written semantics rather than the internal API
 * wrappers: exact CORS, server-set first-party cookies, size limits and rate limits.
 */

export const MAX_BODY = 64 * 1024;
export const COOKIE_ID = "_aud_id";
export const COOKIE_SESSION = "_aud_s";
export const ID_MAX_AGE = 400 * 86400; // Chrome caps cookie lifetime at 400 days
export const SESSION_MAX_AGE = 30 * 60; // rolling 30 minutes

// ───────────── request facts ─────────────

export function requestHost(req: NextRequest): string {
  const h = req.headers.get("x-forwarded-host") || req.headers.get("host") || req.nextUrl.host || "";
  return h.split(",")[0].trim().toLowerCase();
}

export function hostname(host: string) {
  return host.replace(/:\d+$/, "").replace(/^\[|\]$/g, "");
}

export function isHttps(req: NextRequest): boolean {
  const p = (req.headers.get("x-forwarded-proto") || "").split(",")[0].trim().toLowerCase();
  if (p) return p === "https";
  return req.nextUrl.protocol === "https:";
}

/** This app's own origin as seen by the browser (used for the demo site and snippet URLs). */
export function selfOrigin(req: NextRequest): string {
  if (process.env.AUDIENCE_PUBLIC_ORIGIN) return process.env.AUDIENCE_PUBLIC_ORIGIN.replace(/\/$/, "");
  return `${isHttps(req) ? "https" : "http"}://${requestHost(req)}`;
}

export function readCookie(req: NextRequest, name: string): string | null {
  const v = req.cookies.get(name)?.value;
  return v && v.length <= 200 ? v : null;
}

/** Proxies put the client first in x-forwarded-for. Used only as a rate-limit key — never stored. */
export function clientIp(req: NextRequest) {
  return (req.headers.get("x-forwarded-for") || "").split(",")[0].trim() || req.headers.get("x-real-ip") || "local";
}

// ───────────── CORS ─────────────

/**
 * The Origin is reflected only when it is the tenant's domain, a subdomain of it, an origin the
 * tenant listed explicitly (settings.ingest.allowed_origins), or this app itself (demo site).
 * Returns the origin to reflect, null when no Origin header was sent (same-origin navigation,
 * server-to-server), or false when the origin is not allowed.
 */
export function corsDecision(req: NextRequest, tenant: Pick<IngestTenant, "domain" | "allowedOrigins"> | null): string | null | false {
  const origin = req.headers.get("origin");
  if (!origin || origin === "null") return origin === "null" ? false : null;
  return originAllowed(origin, tenant, selfOrigin(req)) ? origin : false;
}

export function originAllowed(origin: string, tenant: Pick<IngestTenant, "domain" | "allowedOrigins"> | null, self: string): boolean {
  let u: URL;
  try {
    u = new URL(origin);
  } catch {
    return false;
  }
  if (u.protocol !== "https:" && u.protocol !== "http:") return false;
  if (u.origin === self) return true;
  if (!tenant) return false;
  if (tenant.allowedOrigins.includes(u.origin)) return true;
  const d = tenant.domain?.toLowerCase();
  if (!d) return false;
  const h = u.hostname.toLowerCase();
  return h === d || h.endsWith(`.${d}`);
}

export function corsHeaders(origin: string | null, methods = "GET, POST, OPTIONS"): Record<string, string> {
  const h: Record<string, string> = { vary: "Origin" };
  if (origin) {
    h["access-control-allow-origin"] = origin;
    h["access-control-allow-credentials"] = "true";
    h["access-control-allow-methods"] = methods;
    h["access-control-allow-headers"] = "content-type";
    h["access-control-expose-headers"] = "retry-after, x-request-id";
  }
  return h;
}

/** OPTIONS preflight: 204 with the allow-list when the origin passes, 403 without CORS headers otherwise. */
export function preflight(req: NextRequest, tenant: IngestTenant | null, methods: string) {
  const d = corsDecision(req, tenant);
  if (d === false || !tenant) return new Response(null, { status: 403, headers: { vary: "Origin" } });
  const h = corsHeaders(d, methods);
  h["access-control-max-age"] = "600";
  return new Response(null, { status: 204, headers: h });
}

// ───────────── responses ─────────────

export function json(data: unknown, status: number, headers: Record<string, string> = {}, cookies: string[] = []) {
  const h = new Headers({ "content-type": "application/json; charset=utf-8", "cache-control": "no-store", ...headers });
  for (const c of cookies) h.append("set-cookie", c);
  return new Response(JSON.stringify(data), { status, headers: h });
}

export function jsonError(status: number, code: string, message: string, headers: Record<string, string> = {}) {
  return json({ error: { code, message } }, status, headers);
}

// ───────────── cookies ─────────────

export type CookieScope = { domain: string | null; secure: boolean };

/**
 * On the brand's CNAME (id.brand.com) the cookie is scoped to .brand.com so it is first-party
 * for the whole site; anywhere else it is host-only.
 */
export function cookieScope(req: NextRequest, tenant: Pick<IngestTenant, "domain" | "cnameHost">): CookieScope {
  const host = hostname(requestHost(req));
  const onCname = !!tenant.cnameHost && host === tenant.cnameHost.toLowerCase();
  return { domain: onCname && tenant.domain ? `.${tenant.domain}` : null, secure: isHttps(req) };
}

export function serializeCookie(name: string, value: string, maxAge: number, scope: CookieScope, httpOnly = true) {
  const parts = [`${name}=${encodeURIComponent(value)}`, "Path=/", `Max-Age=${Math.max(0, Math.floor(maxAge))}`, "SameSite=Lax"];
  if (maxAge <= 0) parts.push("Expires=Thu, 01 Jan 1970 00:00:00 GMT");
  if (scope.domain) parts.push(`Domain=${scope.domain}`);
  if (httpOnly) parts.push("HttpOnly");
  if (scope.secure) parts.push("Secure");
  return parts.join("; ");
}

// ───────────── body ─────────────

export class BodyTooLarge extends Error {}

/** Read at most `limit` bytes; a declared or actual larger body throws BodyTooLarge (→ 413). */
export async function readBody(req: NextRequest, limit = MAX_BODY): Promise<string> {
  const declared = Number(req.headers.get("content-length") || "0");
  if (declared > limit) throw new BodyTooLarge();
  if (!req.body) return "";
  const reader = req.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > limit) {
      await reader.cancel().catch(() => {});
      throw new BodyTooLarge();
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks.map((c) => Buffer.from(c))).toString("utf8");
}

/** application/json and text/plain (navigator.sendBeacon) are both JSON on the wire. */
export function acceptableContentType(req: NextRequest) {
  const ct = (req.headers.get("content-type") || "").split(";")[0].trim().toLowerCase();
  return ct === "" || ct === "application/json" || ct === "text/plain";
}

// ───────────── rate limit (token bucket per IP + key) ─────────────

type Bucket = { tokens: number; at: number };
const g = globalThis as unknown as { __apIngestBuckets?: Map<string, Bucket> };
const buckets = (g.__apIngestBuckets ??= new Map());

export const RATE = { capacity: 60, perSecond: 2 };

/** Returns 0 when allowed, else the seconds to wait (for Retry-After). */
export function rateLimit(key: string, cost = 1, now = Date.now()): number {
  let b = buckets.get(key);
  if (!b) {
    if (buckets.size > 50_000) {
      for (const [k, v] of buckets) if (now - v.at > 120_000) buckets.delete(k);
    }
    b = { tokens: RATE.capacity, at: now };
    buckets.set(key, b);
  }
  b.tokens = Math.min(RATE.capacity, b.tokens + ((now - b.at) / 1000) * RATE.perSecond);
  b.at = now;
  if (b.tokens >= cost) {
    b.tokens -= cost;
    return 0;
  }
  return Math.max(1, Math.ceil((cost - b.tokens) / RATE.perSecond));
}

export function resetRateLimits() {
  buckets.clear();
}
