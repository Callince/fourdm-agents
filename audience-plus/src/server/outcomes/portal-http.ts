import "server-only";
import type { NextRequest } from "next/server";
import { ApiError } from "@/server/http";
import { clientIp, jsonError, rateLimit, selfOrigin } from "@/server/ingest/net";
import { PortalError, resolvePortal, tokenHash, type PortalCtx } from "./portal";

/** Shared guard for the public dealer-portal API: rate limits, token resolution, CSRF checks. */

export function portalErr(e: unknown): never {
  if (e instanceof PortalError) throw new ApiError(e.status, e.code, e.message, e.brand ? `Ask ${e.brand} for a new close-out link.` : undefined);
  throw e;
}

/** null when allowed; otherwise a 429 Response. Bad-token attempts cost more per IP (link guessing). */
export function portalRate(req: NextRequest, token: string, cost = 1): Response | null {
  const ip = clientIp(req);
  const w = rateLimit(`dp|${ip}`, cost) || rateLimit(`dpt|${tokenHash(token).slice(0, 16)}`, cost);
  return w ? jsonError(429, "rate_limited", "Too many requests — wait a moment and try again", { "retry-after": String(w) }) : null;
}

export async function portalCtx(req: NextRequest, token: string): Promise<PortalCtx> {
  try {
    return await resolvePortal(token);
  } catch (e) {
    if (e instanceof PortalError && e.code === "invalid") rateLimit(`dp|${clientIp(req)}`, 10);
    portalErr(e);
  }
}

/** A write must come from our own page: same-origin fetch (custom header forces CORS preflight, never answered). */
export function assertSameOrigin(req: NextRequest) {
  const site = req.headers.get("sec-fetch-site");
  if (site && site !== "same-origin" && site !== "none") throw new ApiError(403, "cross_site", "Updates must come from the close-out page itself");
  const origin = req.headers.get("origin");
  if (origin && origin !== selfOrigin(req)) throw new ApiError(403, "cross_site", "Updates must come from the close-out page itself");
}
