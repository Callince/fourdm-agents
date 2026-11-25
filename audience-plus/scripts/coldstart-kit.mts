// Harness for the cold-start workflow audit: lets a tsx script call real App Router
// route handlers (including `tenantRoute`, which needs `cookies()`) by entering Next's
// request AsyncLocalStorage manually. Read-only helper — no product code.
import "./coldstart-als.mjs";
import { NextRequest } from "next/server";
import { workAsyncStorage } from "next/dist/server/app-render/work-async-storage.external";
import { workUnitAsyncStorage } from "next/dist/server/app-render/work-unit-async-storage.external";
import { RequestCookies } from "next/dist/server/web/spec-extension/cookies";
import { RequestCookiesAdapter, MutableRequestCookiesAdapter } from "next/dist/server/web/spec-extension/adapters/request-cookies";

export const APP = "http://localhost:4960";

/** Cookie jar shared across calls, so a session cookie set by /api/auth/setup survives. */
export const jar: Record<string, string> = {};

type Handler = (req: NextRequest, ctx: { params: Promise<Record<string, string | string[]>> }) => Promise<Response>;

function cookieHeader() {
  const e = Object.entries(jar);
  return e.length ? e.map(([k, v]) => `${k}=${v}`).join("; ") : undefined;
}

/** Run fn inside a fake Next request context so cookies()/headers() work. */
async function inRequest<T>(req: NextRequest, fn: () => Promise<T>): Promise<T> {
  const requestCookies = new RequestCookies(req.headers);
  const mutable = MutableRequestCookiesAdapter.wrap(requestCookies, (set) => {
    for (const raw of set) {
      const [pair] = raw.split(";");
      const i = pair.indexOf("=");
      if (i > 0) jar[pair.slice(0, i).trim()] = pair.slice(i + 1).trim();
    }
  });
  const store = {
    type: "request" as const,
    phase: "action" as const,
    implicitTags: undefined,
    url: { pathname: req.nextUrl.pathname, search: req.nextUrl.search },
    rootParams: {},
    get headers() { return req.headers; },
    cookies: RequestCookiesAdapter.seal(requestCookies),
    mutableCookies: mutable,
    userspaceMutableCookies: mutable,
    draftMode: undefined,
    renderResumeDataCache: null,
    devFallbackParams: null,
  } as unknown as Parameters<typeof workUnitAsyncStorage.run>[0];
  const work = {
    route: req.nextUrl.pathname,
    page: req.nextUrl.pathname,
    fallbackRouteParams: null,
    forceDynamic: true,
    forceStatic: false,
    dynamicShouldError: false,
    isDraftMode: false,
    isRevalidate: false,
    isBuildTimePrerendering: false,
    pendingRevalidates: undefined,
    pendingRevalidateWrites: undefined,
    incrementalCache: undefined,
    cacheLifeProfiles: undefined,
    afterTaskAsyncStorage: undefined,
    dynamicIOEnabled: false,
    dev: false,
    buildId: "audit",
  } as unknown as Parameters<typeof workAsyncStorage.run>[0];
  return workAsyncStorage.run(work, () => workUnitAsyncStorage.run(store, fn));
}

export type Called = { status: number; body: unknown; headers: Headers };

/** Call a route module's exported handler the way Next would. */
export async function call(
  mod: Record<string, unknown>,
  method: "GET" | "POST" | "PATCH" | "PUT" | "DELETE",
  path: string,
  opts: { body?: unknown; params?: Record<string, string | string[]>; headers?: Record<string, string> } = {},
): Promise<Called> {
  const h: Record<string, string> = { host: "localhost:4960", ...(opts.headers ?? {}) };
  const c = cookieHeader();
  if (c) h.cookie = c;
  if (opts.body !== undefined) h["content-type"] = "application/json";
  const req = new NextRequest(`${APP}${path}`, {
    method,
    headers: h,
    body: opts.body === undefined ? undefined : JSON.stringify(opts.body),
  });
  const fn = mod[method] as Handler | undefined;
  if (typeof fn !== "function") return { status: 0, body: { error: { message: `no ${method} export` } }, headers: new Headers() };
  const res = await inRequest(req, () => fn(req, { params: Promise.resolve(opts.params ?? {}) }));
  const text = await res.text();
  let body: unknown = text;
  try { body = JSON.parse(text); } catch { /* non-JSON (csv, js) */ }
  return { status: res.status, body, headers: res.headers };
}

/** Run an arbitrary server function inside a request context (for cookies()/headers()). */
export function withRequest<T>(path: string, fn: () => Promise<T>): Promise<T> {
  const h: Record<string, string> = { host: "localhost:4960" };
  const c = cookieHeader();
  if (c) h.cookie = c;
  return inRequest(new NextRequest(`${APP}${path}`, { method: "GET", headers: h }), fn);
}

// ── tiny assertion kit ────────────────────────────────────────────────
let pass = 0;
const findings: string[] = [];
export const ok = (cond: unknown, name: string, extra?: unknown) => {
  if (cond) { pass++; console.log(`  ok   ${name}`); }
  else { findings.push(name); console.log(`  BAD  ${name}`, extra === undefined ? "" : JSON.stringify(extra).slice(0, 600)); }
  return !!cond;
};
export const note = (s: string, extra?: unknown) => console.log(`  --   ${s}`, extra === undefined ? "" : JSON.stringify(extra).slice(0, 900));
export const section = (s: string) => console.log(`\n=== ${s}`);
export const summary = () => {
  console.log(`\n${findings.length ? "FINDINGS" : "clean"}: ${pass} ok, ${findings.length} flagged`);
  for (const f of findings) console.log(`  - ${f}`);
};
