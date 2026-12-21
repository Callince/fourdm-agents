import "server-only";
import type { Access } from "../creds";
import { ConnectError } from "../google";
import { windsorFail } from "../sources";
import { normAccount, windsorGet, type WOpts } from "../windsor";

/** Shared by the extra pulls of the measurement layer (who saw the ads, who visits the site, site-level search totals, exact-period reach). */

export type Raw = Record<string, unknown>;
export type Win = { from: string; to: string };
export type Log = (line: string) => void;

export const OURS = `('windsor','direct','oauth')`;
export const DAY = 864e5;
export const iso = (t: number) => new Date(t).toISOString().slice(0, 10);
export const ms = (d: string) => new Date(`${d}T00:00:00Z`).getTime();
export const today = () => Date.UTC(new Date().getUTCFullYear(), new Date().getUTCMonth(), new Date().getUTCDate());
export const isDate = (d: unknown): d is string => typeof d === "string" && /^\d{4}-\d{2}-\d{2}$/.test(d) && !Number.isNaN(ms(d));
export const monthStart = (d: string) => `${d.slice(0, 7)}-01`;
export const monthEnd = (d: string) => iso(Date.UTC(Number(d.slice(0, 4)), Number(d.slice(5, 7)), 0));
export const fmt = (n: number) => n.toLocaleString("en-IN");

export const num = (v: unknown) => {
  if (typeof v === "number") return Number.isFinite(v) ? v : 0;
  if (v == null || v === "") return 0;
  const x = Number(String(v).replace(/[,%\s]/g, ""));
  return Number.isFinite(x) ? x : 0;
};
export const nnum = (v: unknown): number | null => {
  if (v == null || v === "") return null;
  const x = typeof v === "number" ? v : Number(String(v).replace(/[,%\s]/g, ""));
  return Number.isFinite(x) ? x : null;
};
export const txt = (v: unknown, max = 300) => (v == null ? "" : String(v).trim().slice(0, max));
export const present = (r: Raw, f: string) => r[f] !== undefined && r[f] !== null && r[f] !== "";

/**
 * The calendar months `span` touches, newest first — each one WHOLE (a month-grain row must never hold only the last
 * days of its month after a top-up), then cut to `bounds` (the measurement brief's dates) and to yesterday.
 */
export function monthParts(span: Win, bounds: Win | null): Win[] {
  const out: Win[] = [];
  const last = iso(today() - DAY);
  for (let m = monthStart(span.from); m <= span.to; m = iso(ms(monthEnd(m)) + DAY)) {
    const from = bounds && bounds.from > m ? bounds.from : m;
    let to = monthEnd(m);
    if (bounds && bounds.to < to) to = bounds.to;
    if (last < to) to = last;
    if (from <= to) out.push({ from, to });
  }
  return out.reverse();
}

/** Keep only rows whose account is one the brand selected. */
export function scoped(rows: Raw[], selected: string[]): Raw[] {
  const want = new Set(selected.map(normAccount));
  return rows.filter((r) => want.has(normAccount(r.account_id)));
}

export const why = (e: unknown) => (e instanceof ConnectError ? e.message : `unexpected error (${(e as Error)?.message?.slice(0, 120)})`);

/** Thrown by an extra pull when the connector answered, but not with what was asked for (a field it does not know). */
export class Refused extends ConnectError {}

/**
 * Is this failure the source REFUSING the request (an unknown field, a breakdown it does not serve, a combination it
 * rejects)? Then asking again cannot help: it becomes a stated gap. Returns the reason, or null when the failure is
 * something else — a credential problem, or a passing one (unreachable, busy, timed out) that the chunk machinery of
 * pull.ts retries and then keeps as owed.
 */
export function refusal(e: unknown): string | null {
  if (e instanceof Refused) return e.message;
  if (!(e instanceof ConnectError)) return null;
  if (/couldn't reach|could not reach|did not answer|did not finish|in time|rejected the|isn't attached|no longer has|has no access|no .* account is selected|No Windsor\.ai API key/i.test(e.message)) return null;
  if (e.status && (e.status === 401 || e.status === 403 || e.status === 429 || e.status >= 500)) return null;
  return e.message;
}

/**
 * One Windsor call for GA4 or Search Console, scoped to the brand's selected accounts (there is no unscoped call).
 * `dropped`: requested fields Windsor did not recognise and left out — the caller decides what that means.
 */
export async function wScoped(access: Access & { route: "windsor" }, connector: string, label: string, fields: string[], accounts: string[], opts: WOpts): Promise<{ rows: Raw[]; dropped: string[]; renamed: Record<string, string> }> {
  if (!accounts.length) throw new ConnectError(`No ${label} account is selected for this brand`);
  const r = await windsorGet(access.key, connector, fields, { ...opts, accounts });
  if (!r.ok) windsorFail(r, connector, label);
  return { rows: scoped(r.rows, accounts), dropped: r.dropped, renamed: r.renamed };
}

/** Run `fn` over `items`, `n` at a time. */
export async function pool<T>(items: T[], n: number, fn: (item: T) => Promise<void>) {
  let next = 0;
  await Promise.all(Array.from({ length: Math.max(1, Math.min(n, items.length)) }, async () => {
    while (next < items.length) await fn(items[next++]);
  }));
}

export const list = (xs: string[]) => (xs.length <= 1 ? xs.join("") : `${xs.slice(0, -1).join(", ")} and ${xs[xs.length - 1]}`);

/** One at a time: `lock(fn)` runs `fn` after every earlier `lock` call has finished, whether it succeeded or not. */
export function mutex() {
  let tail: Promise<void> = Promise.resolve();
  return async <T>(fn: () => Promise<T>): Promise<T> => {
    const prev = tail;
    let release!: () => void;
    tail = new Promise<void>((r) => (release = r));
    await prev;
    try {
      return await fn();
    } finally {
      release();
    }
  };
}
