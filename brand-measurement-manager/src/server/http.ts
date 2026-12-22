import "server-only";
import { NextRequest, NextResponse } from "next/server";
import { ZodError, type ZodType } from "zod";
import { getAuth, type Auth } from "./auth";
import { recordError } from "./fixer/store";
import { clientMay, forClient } from "./portal";

/**
 * One request/response contract for every internal API route:
 *   success → 2xx with a JSON body (the resource itself, never wrapped in {data})
 *   failure → 4xx/5xx with { error: { code, message, hint?, fields?, requestId } }
 * Every response carries X-Request-Id; a 5xx never leaks a stack trace to the client.
 */

export class ApiError extends Error {
  constructor(
    public status: number,
    public code: string,
    message: string,
    public hint?: string,
    public fields?: Record<string, string>,
  ) {
    super(message);
  }
}

export const bad = (message: string, hint?: string, fields?: Record<string, string>) =>
  new ApiError(400, "bad_request", message, hint, fields);
export const notFound = (what = "Resource") => new ApiError(404, "not_found", `${what} not found`);
export const forbidden = (message = "You don't have access to this") => new ApiError(403, "forbidden", message);
export const conflict = (message: string, hint?: string) => new ApiError(409, "conflict", message, hint);
export const unprocessable = (message: string, hint?: string) => new ApiError(422, "unprocessable", message, hint);
export const upstream = (message: string, hint?: string) => new ApiError(502, "upstream_failed", message, hint);

export type TenantAuth = Auth & { tenantId: string };

type Ctx<P> = { params: P; rid: string; req: NextRequest };
type AuthedCtx<P> = Ctx<P> & { auth: Auth };
type TenantCtx<P> = Ctx<P> & { auth: TenantAuth };

function rid() {
  return Math.random().toString(36).slice(2, 10) + Date.now().toString(36).slice(-4);
}

export function errorResponse(e: unknown, requestId: string, req?: NextRequest) {
  if (e instanceof ApiError) {
    return NextResponse.json(
      { error: { code: e.code, message: e.message, hint: e.hint, fields: e.fields, requestId } },
      { status: e.status, headers: { "x-request-id": requestId } },
    );
  }
  if (e instanceof ZodError) {
    const fields: Record<string, string> = {};
    for (const i of e.issues) fields[i.path.join(".") || "_"] = i.message;
    const first = e.issues[0];
    return NextResponse.json(
      {
        error: {
          code: "validation_failed",
          message: first ? `${first.path.join(".") || "Input"}: ${first.message}` : "Invalid input",
          fields,
          requestId,
        },
      },
      { status: 422, headers: { "x-request-id": requestId } },
    );
  }
  console.error(`[api ${requestId}]`, e);
  if (!req?.nextUrl.pathname.startsWith("/api/fixer")) recordError({ source: "server", where: req ? `${req.method} ${req.nextUrl.pathname}` : `request ${requestId}`, message: (e as Error)?.message ?? String(e), stack: (e as Error)?.stack ?? null });
  return NextResponse.json(
    {
      error: {
        code: "internal",
        message: "Something went wrong on our side.",
        hint: `Try again. If it keeps happening, quote request id ${requestId}.`,
        requestId,
      },
    },
    { status: 500, headers: { "x-request-id": requestId } },
  );
}

function toResponse(out: unknown, requestId: string, status = 200) {
  if (out instanceof Response) {
    out.headers.set("x-request-id", requestId);
    return out;
  }
  return NextResponse.json(out ?? { ok: true }, { status, headers: { "x-request-id": requestId, "cache-control": "no-store" } });
}

type RouteArgs = { params: Promise<Record<string, string | string[]>> };

/** A client (signed in at /portal) may only read the pages meant for them; see clientMay in ./portal. */
function clientGate(req: NextRequest, auth: Auth) {
  if (auth.role === "client_user" && !clientMay(req.method, req.nextUrl.pathname, req.nextUrl.searchParams))
    throw forbidden("Clients can look but not change anything");
}

/** Public route (no session). */
export function publicRoute<P = Record<string, string>>(fn: (c: Ctx<P>) => Promise<unknown>) {
  return async (req: NextRequest, a: RouteArgs) => {
    const id = rid();
    try {
      return toResponse(await fn({ req, rid: id, params: (await a.params) as P }), id);
    } catch (e) {
      return errorResponse(e, id, req);
    }
  };
}

/** Signed-in route; no tenant required (tenant lists, profile, agency admin). */
export function authed<P = Record<string, string>>(fn: (c: AuthedCtx<P>) => Promise<unknown>) {
  return async (req: NextRequest, a: RouteArgs) => {
    const id = rid();
    try {
      const auth = await getAuth();
      if (!auth) throw new ApiError(401, "unauthenticated", "Your session has expired", "Sign in again.");
      clientGate(req, auth);
      const out = await fn({ req, rid: id, auth, params: (await a.params) as P });
      return toResponse(auth.role === "client_user" ? forClient(out) : out, id);
    } catch (e) {
      return errorResponse(e, id, req);
    }
  };
}

type TenantRole = "admin" | "analyst" | "dealer_ops" | "viewer";
const rank: Record<TenantRole, number> = { viewer: 0, dealer_ops: 1, analyst: 2, admin: 3 };

/**
 * Signed-in route acting on the active tenant. `min` is the least tenant role needed;
 * agency admins hold "admin" on every tenant in their agency.
 */
export function tenantRoute<P = Record<string, string>>(
  fn: (c: TenantCtx<P>) => Promise<unknown>,
  opts: { min?: TenantRole; allow?: TenantRole[] } = {},
) {
  return async (req: NextRequest, a: RouteArgs) => {
    const id = rid();
    try {
      const auth = await getAuth();
      if (!auth) throw new ApiError(401, "unauthenticated", "Your session has expired", "Sign in again.");
      clientGate(req, auth);
      if (!auth.tenantId)
        throw new ApiError(409, "no_tenant", "No brand selected", "Create or pick a brand from the switcher first.");
      const role = auth.tenantRole ?? "viewer";
      if (opts.allow && !opts.allow.includes(role) && role !== "admin") throw forbidden(`This needs one of: ${opts.allow.join(", ")}`);
      if (opts.min && rank[role] < rank[opts.min]) throw forbidden(`This needs the ${opts.min} role on this brand`);
      const out = await fn({ req, rid: id, auth: auth as TenantAuth, params: (await a.params) as P });
      return toResponse(auth.role === "client_user" ? forClient(out) : out, id);
    } catch (e) {
      return errorResponse(e, id, req);
    }
  };
}

/** Parse a JSON body against a schema; a malformed body is a 400, a wrong shape a 422. */
export async function body<T>(req: NextRequest, schema: ZodType<T>): Promise<T> {
  let raw: unknown;
  try {
    const text = await req.text();
    raw = text ? JSON.parse(text) : {};
  } catch {
    throw bad("Request body is not valid JSON");
  }
  return schema.parse(raw);
}

export function query(req: NextRequest) {
  return Object.fromEntries(req.nextUrl.searchParams.entries());
}

export function clientIp(req: NextRequest) {
  return (req.headers.get("x-forwarded-for") || "").split(",")[0].trim() || req.headers.get("x-real-ip") || "127.0.0.1";
}
