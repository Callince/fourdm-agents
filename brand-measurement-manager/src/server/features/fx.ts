import fs from "node:fs";
import { fxRate as coreRate, fxTable, fxTableNow, usdPer, type FxTable } from "@fourdm/core/fx";

/** Run `fn`, then remove the temp CSVs handed to Python — whether it read them or failed before it could. */
export async function withCleanup<T>(paths: string[], fn: () => Promise<T>): Promise<T> {
  try {
    return await fn();
  } finally {
    await Promise.all(paths.filter(Boolean).map((p) => fs.promises.rm(p, { force: true }).catch(() => {})));
  }
}

/**
 * Exchange rates come from the factory's one currency table (@fourdm/core/fx): rupees are the base, the rates are
 * refreshed once a day and kept in the factory database, and a fixed table stands in when they cannot be read. S2 uses
 * a rate only when an ad account bills in a currency other than the brief's, and the stage output states the rate and
 * the table's own basis (the day and source, or "fixed"); a currency that is not in the table is never converted (its
 * rows are left out and flagged). The category benchmarks use the same table to hold every brand's medians in INR.
 */
export type { FxTable };
/** Today's table. Await this once at the start of a piece of work, then pass it on — every figure in one run uses one table. */
export const fx = (): Promise<FxTable> => fxTable();
/** The table as US dollars per unit — the shape the Python features stage takes. */
export const usdPerOf = (t: FxTable) => usdPer(t);
/** Units of `to` per one unit of `from`, or null when either currency is not in the table. */
export function fxRate(from: string, to: string, t: FxTable = fxTableNow()): number | null {
  const f = (from || "").toUpperCase(), o = (to || "").toUpperCase();
  if (f === o) return 1;
  return f && o ? coreRate(t, f, o) : null;
}
/** What "about one lakh rupees" is in another currency — the unit the Fragmentation Index counts ad sets against. */
export function fragmentUnit(currency: string): { amount: number; label: string } {
  if (currency === "INR") return { amount: 100000, label: "one lakh rupees" };
  const r = fxRate("INR", currency);
  if (!r) return { amount: 100000, label: `one hundred thousand ${currency}` };
  const raw = 100000 * r, mag = Math.pow(10, Math.floor(Math.log10(raw)));
  const amount = Math.round(raw / mag) * mag;
  return { amount, label: `${new Intl.NumberFormat("en").format(amount)} ${currency} (about one lakh rupees)` };
}

/** GA4 rows that are paid traffic (CONTRACT.md). */
export const GA4_PAID = `(source_medium ~* '(cpc|ppc|paid|paidsocial|paid_social|display|cpm|video)' or channel in ('Paid Search','Paid Social','Display','Paid Video','Cross-network','Paid Shopping'))`;

/** The measurement window and the six months before it (the brand's own benchmark), as ISO dates. */
export function periods(c: { start_date: string | null; end_date: string | null }) {
  if (!c.start_date || !c.end_date) return null;
  const s = new Date(c.start_date + "T00:00:00Z");
  const iso = (d: Date) => d.toISOString().slice(0, 10);
  const hFrom = new Date(Date.UTC(s.getUTCFullYear(), s.getUTCMonth() - 6, s.getUTCDate()));
  const hTo = new Date(s.getTime() - 864e5);
  const days = (a: string, b: string) => Math.round((+new Date(b + "T00:00:00Z") - +new Date(a + "T00:00:00Z")) / 864e5) + 1;
  return { window: { from: c.start_date, to: c.end_date, days: days(c.start_date, c.end_date) }, history: { from: iso(hFrom), to: iso(hTo), days: days(iso(hFrom), iso(hTo)) } };
}
