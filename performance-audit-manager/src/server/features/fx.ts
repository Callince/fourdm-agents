import fs from "node:fs";

/** Run `fn`, then remove the temp CSVs handed to Python — whether it read them or failed before it could. */
export async function withCleanup<T>(paths: string[], fn: () => Promise<T>): Promise<T> {
  try {
    return await fn();
  } finally {
    await Promise.all(paths.filter(Boolean).map((p) => fs.promises.rm(p, { force: true }).catch(() => {})));
  }
}

/**
 * Reference exchange rates: units of USD per one unit of the currency. A fixed table held in the app — NOT the day's
 * market rate. S4 uses it only when an ad account bills in a currency other than the audit's, and the stage output
 * states the rate and this basis; a currency that is not in the table is never converted (its rows are left out and
 * flagged). The category benchmarks use the same table to hold every brand's medians in INR.
 */
export const USD_PER: Record<string, number> = {
  USD: 1, INR: 0.0119, EUR: 1.08, GBP: 1.27, AED: 0.2723, SGD: 0.745, AUD: 0.655, CAD: 0.725, SAR: 0.2667, JPY: 0.0066, MYR: 0.225, IDR: 0.000063, THB: 0.029, PHP: 0.0175,
  BDT: 0.0084, LKR: 0.0033, NPR: 0.0074, ZAR: 0.055, QAR: 0.2747, KWD: 3.25, OMR: 2.6, BHD: 2.65,
};
export const FX_BASIS = "indicative reference rate held in the app (a fixed table, not the day's market rate)";
/** Units of `to` per one unit of `from`, or null when either currency is not in the table. */
export function fxRate(from: string, to: string): number | null {
  const f = (from || "").toUpperCase(), t = (to || "").toUpperCase();
  if (f === t) return 1;
  return USD_PER[f] && USD_PER[t] ? USD_PER[f] / USD_PER[t] : null;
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

/** The audit window and the six months before it (the brand's own benchmark), as ISO dates. */
export function periods(c: { start_date: string | null; end_date: string | null }) {
  if (!c.start_date || !c.end_date) return null;
  const s = new Date(c.start_date + "T00:00:00Z");
  const iso = (d: Date) => d.toISOString().slice(0, 10);
  const hFrom = new Date(Date.UTC(s.getUTCFullYear(), s.getUTCMonth() - 6, s.getUTCDate()));
  const hTo = new Date(s.getTime() - 864e5);
  const days = (a: string, b: string) => Math.round((+new Date(b + "T00:00:00Z") - +new Date(a + "T00:00:00Z")) / 864e5) + 1;
  return { window: { from: c.start_date, to: c.end_date, days: days(c.start_date, c.end_date) }, history: { from: iso(hFrom), to: iso(hTo), days: days(iso(hFrom), iso(hTo)) } };
}
