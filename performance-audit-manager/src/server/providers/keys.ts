/**
 * Pure key helpers for the paid-tool providers (no I/O, no server-only import: llm.ts and the tests use it).
 *
 * The DataForSEO base64 trap: DataForSEO's own cURL examples show the credential already encoded as
 * base64("login:password"), so that blob is what people paste into the API-key box — often with the
 * login box filled in as well. Encoding it a second time makes every call answer "You are not
 * authorized". So: a value that decodes to printable "<login>:<secret>" is used as it is, whatever
 * the login box holds; only a plain password is combined with the login.
 */

const clean = (v: unknown) =>
  String(v ?? "")
    .replace(/[​-‍﻿ ]/g, " ")
    .trim()
    .replace(/^(?:authorization:\s*)?(?:basic|bearer)\s+/i, "")
    .replace(/^["'`]+|["'`,;]+$/g, "")
    .trim();

/** "login:secret" when `v` is base64 of exactly that, else null. */
export function decodeBasic(v: string): string | null {
  const s = clean(v);
  if (s.length < 12 || s.length % 4 !== 0 || !/^[A-Za-z0-9+/]+={0,2}$/.test(s)) return null;
  let d = "";
  try {
    d = Buffer.from(s, "base64").toString("utf8");
  } catch {
    return null;
  }
  // Printable, one colon-separated pair, and it must round-trip (rules out random text that happens to be base64-shaped).
  if (!/^[\x21-\x7E]+:[\x21-\x7E]+$/.test(d)) return null;
  if (Buffer.from(d, "utf8").toString("base64").replace(/=+$/, "") !== s.replace(/=+$/, "")) return null;
  return d;
}

/** The value for `Authorization: Basic …`, or null when the pair is incomplete. Never double-encodes. */
export function dfsBasicToken(login: unknown, apiKey: unknown): string | null {
  const key = clean(apiKey);
  const user = clean(login);
  const pre = decodeBasic(key) ?? decodeBasic(user);
  if (pre) return Buffer.from(pre, "utf8").toString("base64");
  if (!user || !key) return null;
  return Buffer.from(`${user}:${key}`, "utf8").toString("base64");
}

/** The login inside a Basic token — safe to show (it is an e-mail address, not the secret). */
export function dfsLoginOf(token: string | null): string | null {
  if (!token) return null;
  const d = decodeBasic(token);
  return d ? d.slice(0, d.indexOf(":")) : null;
}

export const cleanSecret = clean;
