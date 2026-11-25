import "server-only";
import { runRollup } from "@/server/rollup";

/**
 * In-process counters for the Settings "live events" panel (drop reasons are not persisted —
 * a dropped event, by definition, leaves no row), plus the debounced post-ingest rollup trigger.
 */

export type DropReason =
  | "no_consent" | "cookie_blocked" | "category_disabled" | "invalid" | "reserved" | "bot" | "too_large" | "duplicate_in_batch";

type Stats = { accepted: number; dropped: Record<string, number>; since: number; lastAcceptedAt: number | null; lastDropAt: number | null };

const g = globalThis as unknown as {
  __apIngestStats?: Map<string, Stats>;
  __apIngestRollup?: { last: Map<string, number>; timers: Map<string, ReturnType<typeof setTimeout>> };
};
const stats = (g.__apIngestStats ??= new Map());
const roll = (g.__apIngestRollup ??= { last: new Map(), timers: new Map() });

function s(tenantId: string): Stats {
  let x = stats.get(tenantId);
  if (!x) stats.set(tenantId, (x = { accepted: 0, dropped: {}, since: Date.now(), lastAcceptedAt: null, lastDropAt: null }));
  return x;
}

export function recordOutcome(tenantId: string, accepted: number, reasons: Record<string, number>) {
  const x = s(tenantId);
  if (accepted) {
    x.accepted += accepted;
    x.lastAcceptedAt = Date.now();
  }
  for (const [k, n] of Object.entries(reasons)) {
    if (!n) continue;
    x.dropped[k] = (x.dropped[k] ?? 0) + n;
    x.lastDropAt = Date.now();
  }
}

export function liveStats(tenantId: string) {
  const x = s(tenantId);
  return { acceptedSinceBoot: x.accepted, dropped: { ...x.dropped }, since: new Date(x.since).toISOString(),
    lastAcceptedAt: x.lastAcceptedAt ? new Date(x.lastAcceptedAt).toISOString() : null,
    lastDropAt: x.lastDropAt ? new Date(x.lastDropAt).toISOString() : null };
}

export const ROLLUP_MIN_INTERVAL_MS = 60_000;

/**
 * Fire-and-forget rollup after ingest, at most once per minute per tenant. The first batch after a
 * quiet minute is rolled up ~2s later (so a burst lands in one run); later batches coalesce into a
 * single timer at the end of the window. Errors are logged, never thrown into the request.
 */
export function scheduleRollup(tenantId: string) {
  if (process.env.AUDIENCE_INGEST_ROLLUP === "off") return;
  if (roll.timers.has(tenantId)) return;
  const since = Date.now() - (roll.last.get(tenantId) ?? 0);
  const wait = Math.max(2_000, ROLLUP_MIN_INTERVAL_MS - since);
  const t = setTimeout(() => {
    roll.timers.delete(tenantId);
    roll.last.set(tenantId, Date.now());
    runRollup(tenantId, "ingest").catch((e) => console.error(`[ingest] rollup for ${tenantId} failed:`, (e as Error).message));
  }, wait);
  (t as { unref?: () => void }).unref?.();
  roll.timers.set(tenantId, t);
}

export function pendingRollup(tenantId: string) {
  return roll.timers.has(tenantId);
}
