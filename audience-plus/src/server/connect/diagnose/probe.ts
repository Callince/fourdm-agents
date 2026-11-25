import "server-only";

/**
 * Network for the doctor: a fetch that never throws and never logs, plus the scrubber every
 * string passes through before it leaves the server. Diagnostics run on someone's half-built
 * setup, so an unreachable host or a garbage body is a normal outcome, not an exception.
 */

export type ProbeResult<T = Record<string, unknown>> = {
  ok: boolean;
  /** 0 when the request never reached the platform. */
  status: number;
  json: T | null;
  text: string;
  /** "timeout" / short transport message when status is 0. */
  failure: string | null;
};

export async function probe<T = Record<string, unknown>>(url: string, init: RequestInit = {}, timeoutMs = 15_000): Promise<ProbeResult<T>> {
  try {
    const r = await fetch(url, { ...init, signal: AbortSignal.timeout(timeoutMs), cache: "no-store" });
    const text = await r.text();
    let json: T | null = null;
    try {
      json = JSON.parse(text) as T;
    } catch {
      json = null;
    }
    return { ok: r.ok, status: r.status, json, text, failure: null };
  } catch (e) {
    const name = (e as Error).name;
    return {
      ok: false,
      status: 0,
      json: null,
      text: "",
      failure: name === "TimeoutError" || name === "AbortError" ? "timeout" : (e as Error).message.slice(0, 120),
    };
  }
}

const TOKEN_SHAPES: RegExp[] = [
  /ya29\.[\w.\-]+/g, // Google access tokens
  /1\/\/[\w\-]+/g, // Google refresh tokens
  /GOCSPX-[\w\-]+/g, // Google client secrets
  /EAA[A-Za-z0-9]{12,}/g, // Meta tokens
  /\b[A-Za-z0-9_\-]{40,}\b/g, // anything else long enough to be a credential
];

/**
 * Remove credentials from any string that might reach a response, a log or the UI.
 * `secrets` are the values we are holding in memory right now (exact matches go first).
 */
export function scrub(text: string, secrets: (string | undefined | null)[] = []): string {
  let s = text ?? "";
  for (const v of secrets) {
    if (v && v.length >= 6) s = s.split(v).join("•••");
  }
  for (const re of TOKEN_SHAPES) s = s.replace(re, "•••");
  return s;
}

/** One short, safe sentence describing a failed response — status and platform code only. */
export function evidenceOf(r: ProbeResult<unknown>, code?: string | number | null): string {
  const bits: string[] = [];
  if (r.status) bits.push(`HTTP ${r.status}`);
  else if (r.failure) bits.push(r.failure === "timeout" ? "no response (timed out)" : "could not reach the platform");
  if (code !== undefined && code !== null && code !== "") bits.push(String(code));
  return bits.join(" · ");
}
