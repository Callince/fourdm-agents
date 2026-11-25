import "server-only";

/**
 * The one place Meta's Graph API is called during setup.
 *
 * Rules that don't bend here:
 *  - the token is a query parameter to Meta and nothing else: it is never stored, never logged,
 *    never put in an error message, and only ever leaves this process as a last-4 mask;
 *  - every failure comes back as data (never a thrown string with a URL in it), so the caller can
 *    translate it into a next step instead of leaking Meta's wording straight to the user.
 */

export const GRAPH_VERSION = "v21.0";

export type GraphError = {
  message?: string;
  type?: string;
  code?: number;
  error_subcode?: number;
  error_user_title?: string;
  error_user_msg?: string;
};

export type GraphRes<T> = {
  ok: boolean;
  status: number;
  json: T | null;
  error: GraphError | null;
  /** Set when we never reached Meta at all (DNS, proxy, timeout). */
  transport: string | null;
};

/** Meta's subcodes for "nobody has accepted the Custom Audience terms on this ad account". */
export const TOS_SUBCODES = [1870034, 1870090] as const;

export function isTermsError(e: GraphError | null | undefined): boolean {
  if (!e) return false;
  if (e.error_subcode && (TOS_SUBCODES as readonly number[]).includes(e.error_subcode)) return true;
  const text = `${e.error_user_title ?? ""} ${e.error_user_msg ?? ""} ${e.message ?? ""}`;
  return /custom audience.{0,40}(terms|tos)|terms of service.{0,40}custom audience|accept.{0,30}terms/i.test(text);
}

/** A permission/role problem rather than a broken token. */
export function isPermissionError(e: GraphError | null | undefined): boolean {
  if (!e) return false;
  return e.code === 10 || e.code === 200 || e.code === 272 || e.code === 3;
}

/** The token itself is dead, revoked or not a token at all. */
export function isTokenError(e: GraphError | null | undefined): boolean {
  return e?.code === 190 || e?.code === 102;
}

export const mask = (t: string) => (t && t.length > 4 ? `••••${t.slice(-4)}` : "••••");

/** Strip anything that looks like a Meta token out of text we are about to show someone. */
export const scrubToken = (s: string) => s.replace(/EAA[A-Za-z0-9_-]{10,}/g, "••••");

export async function graph<T>(path: string, token: string, timeoutMs = 20_000): Promise<GraphRes<T>> {
  const url = `https://graph.facebook.com/${GRAPH_VERSION}/${path}${path.includes("?") ? "&" : "?"}access_token=${encodeURIComponent(token)}`;
  try {
    const r = await fetch(url, { signal: AbortSignal.timeout(timeoutMs) });
    const text = await r.text();
    let j: unknown = null;
    try {
      j = JSON.parse(text);
    } catch {
      /* Meta occasionally answers HTML from an edge cache; treated as "no json" below. */
    }
    const error = (j as { error?: GraphError } | null)?.error ?? null;
    return { ok: r.ok && !error, status: r.status, json: (j as T) ?? null, error, transport: null };
  } catch (e) {
    const name = (e as Error).name;
    return {
      ok: false,
      status: 0,
      json: null,
      error: null,
      transport: name === "TimeoutError" || name === "AbortError" ? "Meta didn't answer in time" : scrubToken((e as Error).message || "couldn't reach graph.facebook.com"),
    };
  }
}
