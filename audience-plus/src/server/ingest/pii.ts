import "server-only";

/**
 * Event payloads must never carry personal identifiers. Phone/email reach the server only in the
 * dedicated `lead` / `traits` fields of a form_submit or identify event, go to the identities table,
 * and are stripped here before anything is written to event_raw.
 */

const PII_KEYS = /^(phone|mobile|msisdn|tel|telephone|email|e_mail|mail|name|first_name|last_name|full_name|fullname|address|pincode|zip|postcode|password|otp|aadhaar|pan|dob|fields|traits|lead|values)$/i;
const EMAIL_IN_TEXT = /[^\s@<>"']{1,64}@[^\s@<>"']{1,190}\.[a-z]{2,24}/gi;
const PHONE_IN_TEXT = /(?:\+?\d[\s-]?){9,14}\d/g; // 10–15 digits, spaces/dashes allowed

export function scrubText(s: string, max = 300): string {
  return s.replace(EMAIL_IN_TEXT, "[email]").replace(PHONE_IN_TEXT, "[phone]").slice(0, max);
}

/** Recursively clean a payload: drop PII keys, redact identifiers in strings, bound size and depth. */
export function scrubPayload(input: unknown, depth = 0): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  if (!input || typeof input !== "object" || Array.isArray(input)) return out;
  let n = 0;
  for (const [k, v] of Object.entries(input as Record<string, unknown>)) {
    if (++n > 40) break;
    if (!/^[a-z][a-z0-9_]{0,40}$/i.test(k) || PII_KEYS.test(k)) continue;
    const c = scrubValue(v, depth);
    if (c !== undefined) out[k] = c;
  }
  return out;
}

function scrubValue(v: unknown, depth: number): unknown {
  if (v === null) return null;
  if (typeof v === "string") return scrubText(v);
  if (typeof v === "number") return Number.isFinite(v) ? v : undefined;
  if (typeof v === "boolean") return v;
  if (Array.isArray(v)) return depth >= 2 ? undefined : v.slice(0, 20).map((x) => scrubValue(x, depth + 1)).filter((x) => x !== undefined);
  if (typeof v === "object") return depth >= 2 ? undefined : scrubPayload(v, depth + 1);
  return undefined;
}

/** Keep scheme/host/path and non-identifying query params; drop the fragment and any param that looks like PII. */
export function scrubUrl(raw: unknown): string | null {
  if (typeof raw !== "string" || !raw) return null;
  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    return null;
  }
  if (u.protocol !== "http:" && u.protocol !== "https:") return null;
  u.hash = "";
  u.username = "";
  u.password = "";
  for (const [k, v] of [...u.searchParams.entries()]) {
    if (PII_KEYS.test(k) || /token|secret|auth|session|code/i.test(k) || scrubText(v) !== v.slice(0, 300)) u.searchParams.delete(k);
  }
  return u.toString().slice(0, 2048);
}

export function pathOf(url: string | null): string | null {
  if (!url) return null;
  try {
    return new URL(url).pathname.slice(0, 300) || "/";
  } catch {
    return null;
  }
}
