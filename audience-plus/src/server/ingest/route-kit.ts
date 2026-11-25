import "server-only";
import type { NextRequest } from "next/server";
import { resolveTenant, type IngestTenant } from "./tenant";
import {
  COOKIE_ID, COOKIE_SESSION, ID_MAX_AGE, SESSION_MAX_AGE, corsDecision, corsHeaders, cookieScope, hostname, jsonError, readCookie,
  preflight, requestHost, serializeCookie,
} from "./net";

/** Shared first steps of every public collector route: tenant, then origin. */
export async function collectorPrelude(req: NextRequest, key: string | undefined): Promise<
  { ok: true; tenant: IngestTenant; origin: string | null; cors: Record<string, string> } | { ok: false; res: Response }
> {
  const r = await resolveTenant(key, hostname(requestHost(req)));
  if ("error" in r) {
    return {
      ok: false,
      res: r.error === "host_mismatch"
        ? jsonError(403, "host_mismatch", "This key does not belong to the domain it was called on", { vary: "Origin" })
        : jsonError(404, "unknown_key", "Unknown site key", { vary: "Origin" }),
    };
  }
  const d = corsDecision(req, r.tenant);
  if (d === false) return { ok: false, res: jsonError(403, "origin_not_allowed", "This site is not allowed to send events for this key", { vary: "Origin" }) };
  return { ok: true, tenant: r.tenant, origin: d, cors: corsHeaders(d) };
}

const SID = /^(s_[0-9a-f]{16})\.([01])$/;
const AID = /^a_[0-9a-f]{20}$/;

export function sessionFromCookie(req: NextRequest): { id: string; started: boolean } | null {
  const m = SID.exec(readCookie(req, COOKIE_SESSION) ?? "");
  return m ? { id: m[1], started: m[2] === "1" } : null;
}

export function anonFromCookie(req: NextRequest): string | null {
  const v = readCookie(req, COOKIE_ID);
  return v && AID.test(v) ? v : null;
}

export function sessionCookie(req: NextRequest, tenant: IngestTenant, s: { id: string; started: boolean }) {
  return serializeCookie(COOKIE_SESSION, `${s.id}.${s.started ? 1 : 0}`, SESSION_MAX_AGE, cookieScope(req, tenant));
}

export function idCookie(req: NextRequest, tenant: IngestTenant, anonId: string | null) {
  return anonId ? serializeCookie(COOKIE_ID, anonId, ID_MAX_AGE, cookieScope(req, tenant)) : serializeCookie(COOKIE_ID, "", 0, cookieScope(req, tenant));
}

/** OPTIONS handler body shared by the collector routes. */
export async function collectorOptions(req: NextRequest, key: string | undefined, methods: string) {
  const r = await resolveTenant(key, hostname(requestHost(req)));
  return preflight(req, "tenant" in r ? r.tenant : null, methods);
}
