import "server-only";

/**
 * Logged fetch for ad-platform calls. Every request lands in the sync run's request log as
 * { method, url (secrets stripped), status, ms, error snippet } — never headers, never bodies,
 * never tokens.
 */

export type LogEntry = { at: string; method: string; url: string; status: number | null; ms: number; error?: string; note?: string };

export class RequestLog {
  entries: LogEntry[] = [];
  note(note: string) {
    this.entries.push({ at: new Date().toISOString(), method: "—", url: "", status: null, ms: 0, note });
  }
}

const SECRET_PARAMS = /^(access_token|token|key|api_key|client_secret|refresh_token|appsecret_proof|code)$/i;

export function redactUrl(u: string): string {
  try {
    const url = new URL(u);
    for (const k of [...url.searchParams.keys()]) if (SECRET_PARAMS.test(k)) url.searchParams.set(k, "•••");
    return url.toString();
  } catch {
    return u.replace(/(access_token|token|key)=[^&]+/gi, "$1=•••");
  }
}

export class PlatformError extends Error {
  constructor(message: string, public status: number | null, public hint?: string, public body?: unknown) {
    super(message);
  }
}

export type Res<T = unknown> = { status: number; ok: boolean; json: T; text: string; headers: Headers };

export async function call<T = unknown>(
  log: RequestLog,
  method: string,
  url: string,
  init: { headers?: Record<string, string>; json?: unknown; form?: Record<string, string>; timeoutMs?: number } = {},
): Promise<Res<T>> {
  const t0 = Date.now();
  const headers: Record<string, string> = { accept: "application/json", ...(init.headers ?? {}) };
  let body: string | undefined;
  if (init.json !== undefined) {
    headers["content-type"] = "application/json";
    body = JSON.stringify(init.json);
  } else if (init.form) {
    headers["content-type"] = "application/x-www-form-urlencoded";
    body = new URLSearchParams(init.form).toString();
  }
  let res: Response;
  try {
    res = await fetch(url, { method, headers, body, signal: AbortSignal.timeout(init.timeoutMs ?? 60_000) });
  } catch (e) {
    const msg = (e as Error).name === "TimeoutError" ? `timed out after ${Math.round((init.timeoutMs ?? 60_000) / 1000)}s` : `network error: ${(e as Error).message}`;
    log.entries.push({ at: new Date(t0).toISOString(), method, url: redactUrl(url), status: null, ms: Date.now() - t0, error: msg });
    throw new PlatformError(`Couldn't reach ${new URL(url).host} (${msg})`, null, "Check the server's network connection and try again.");
  }
  const text = await res.text();
  let json: unknown = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    json = null;
  }
  log.entries.push({
    at: new Date(t0).toISOString(),
    method,
    url: redactUrl(url),
    status: res.status,
    ms: Date.now() - t0,
    ...(res.ok ? {} : { error: snippet(json, text) }),
  });
  return { status: res.status, ok: res.ok, json: json as T, text, headers: res.headers };
}

/** Short, token-free error snippet for the request log. */
export function snippet(json: unknown, text: string): string {
  const j = json as { error?: unknown; message?: unknown; error_description?: unknown } | null;
  let s = "";
  if (j && typeof j === "object") {
    const e = j.error as { message?: string; status?: string } | string | undefined;
    if (typeof e === "string") s = `${e}${typeof j.error_description === "string" ? `: ${j.error_description}` : ""}`;
    else if (e && typeof e === "object") s = [e.status, e.message].filter(Boolean).join(": ");
    else if (typeof j.message === "string") s = j.message;
  }
  if (!s) s = text.replace(/\s+/g, " ");
  return s.replace(/(EAA[A-Za-z0-9]{10,}|ya29\.[\w-]+|1\/\/[\w-]+)/g, "•••").slice(0, 300);
}
