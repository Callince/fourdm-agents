import "server-only";
import type { Q } from "@/server/db";

/**
 * Per-tenant outcome-capture settings, stored at tenants.settings.outcomes. Every field has a
 * default so a brand that never opened the settings still gets coverage + alerts.
 */

export type PriceBand = { label: string; min: number | null; max: number | null };

export type OutcomeSettings = {
  /** a lead older than this many days should have an outcome */
  coverageDays: number;
  /** leads older than this are out of the coverage window (history the team can't fix any more) */
  windowDays: number;
  warnBelow: number;
  criticalBelow: number;
  /** a dealer with at least this many overdue close-outs raises an alert */
  dealerOverdueAlert: number;
  /** default lifetime of a dealer close-out link */
  portalTtlDays: number;
  priceBands: PriceBand[];
  lostReasons: string[];
};

export const DEFAULT_OUTCOME_SETTINGS: OutcomeSettings = {
  coverageDays: 21,
  windowDays: 180,
  warnBelow: 0.6,
  criticalBelow: 0.35,
  dealerOverdueAlert: 10,
  portalTtlDays: 90,
  priceBands: [
    { label: "Under ₹1.0L", min: null, max: 100000 },
    { label: "₹1.0–1.2L", min: 100000, max: 120000 },
    { label: "₹1.2–1.5L", min: 120000, max: 150000 },
    { label: "₹1.5L+", min: 150000, max: null },
  ],
  lostReasons: ["Price too high", "Bought competitor", "Range concerns", "Financing rejected", "No response", "Delayed purchase", "Not a genuine enquiry", "Other"],
};

const num = (v: unknown, d: number, lo: number, hi: number) => (typeof v === "number" && Number.isFinite(v) ? Math.min(hi, Math.max(lo, v)) : d);

export function normalizeSettings(raw: unknown): OutcomeSettings {
  const s = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  const D = DEFAULT_OUTCOME_SETTINGS;
  const bands = Array.isArray(s.priceBands)
    ? (s.priceBands as unknown[])
        .map((b) => b as Record<string, unknown>)
        .filter((b) => typeof b?.label === "string" && (b.label as string).trim())
        .map((b) => ({
          label: String(b.label).trim().slice(0, 40),
          min: typeof b.min === "number" && Number.isFinite(b.min) ? b.min : null,
          max: typeof b.max === "number" && Number.isFinite(b.max) ? b.max : null,
        }))
        .slice(0, 8)
    : [];
  const reasons = Array.isArray(s.lostReasons)
    ? (s.lostReasons as unknown[]).filter((r): r is string => typeof r === "string" && !!r.trim()).map((r) => r.trim().slice(0, 60)).slice(0, 12)
    : [];
  const critical = num(s.criticalBelow, D.criticalBelow, 0, 1);
  return {
    coverageDays: Math.round(num(s.coverageDays, D.coverageDays, 3, 120)),
    windowDays: Math.round(num(s.windowDays, D.windowDays, 30, 730)),
    warnBelow: Math.max(critical, num(s.warnBelow, D.warnBelow, 0, 1)),
    criticalBelow: critical,
    dealerOverdueAlert: Math.round(num(s.dealerOverdueAlert, D.dealerOverdueAlert, 1, 1000)),
    portalTtlDays: Math.round(num(s.portalTtlDays, D.portalTtlDays, 1, 365)),
    priceBands: bands.length ? bands : D.priceBands,
    lostReasons: reasons.length ? reasons : D.lostReasons,
  };
}

export async function getOutcomeSettings(q: Q, tenantId: string): Promise<OutcomeSettings> {
  const r = await q.one<{ s: unknown }>(`select settings->'outcomes' s from tenants where id = $1`, [tenantId]);
  return normalizeSettings(r?.s);
}

export async function saveOutcomeSettings(q: Q, tenantId: string, patch: Partial<OutcomeSettings>): Promise<OutcomeSettings> {
  const cur = await getOutcomeSettings(q, tenantId);
  const next = normalizeSettings({ ...cur, ...patch });
  await q.q(`update tenants set settings = jsonb_set(coalesce(settings, '{}'::jsonb), '{outcomes}', $2::jsonb, true) where id = $1`, [tenantId, JSON.stringify(next)]);
  return next;
}

/** Map a price (₹) onto the tenant's bands. */
export function bandForPrice(price: number, bands: PriceBand[]): string | null {
  if (!Number.isFinite(price) || price <= 0) return null;
  for (const b of bands) if ((b.min == null || price >= b.min) && (b.max == null || price < b.max)) return b.label;
  return null;
}

const squash = (s: string) => s.toLowerCase().replace(/[^a-z0-9₹.]+/g, "");

/** A free-text band/reason from a DMS or CSV snaps onto the configured label when it matches loosely. */
export function canonical(value: string | null | undefined, options: string[]): string | null {
  const v = (value ?? "").trim();
  if (!v) return null;
  const k = squash(v);
  return options.find((o) => squash(o) === k) ?? v;
}
