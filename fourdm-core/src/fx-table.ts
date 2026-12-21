/**
 * The one currency table's fixed part (step 0.6): plain data and pure functions, safe to import anywhere.
 * The live part — the daily refresh kept in the factory database — is in ./fx.
 */

export const FX_BASE = "INR";
export const DEFAULT_CURRENCY = "INR";

/** Fixed reference rates: rupees for one unit of the currency. Used when no live rate is held, and to sanity-check live ones. */
export const FX_FALLBACK_INR_PER: Record<string, number> = {
  // set from the live feed on 2026-12-17; refresh these when they drift far from the market
  INR: 1, USD: 92.2, EUR: 98.5, GBP: 117.5, AED: 25.1, SGD: 70.7, AUD: 59, CAD: 63.7, SAR: 24.6, JPY: 0.568, MYR: 22, IDR: 0.00501, THB: 2.71, PHP: 1.44,
  BDT: 0.736, LKR: 0.276, NPR: 0.625, ZAR: 5.2, QAR: 25.3, KWD: 295, OMR: 240, BHD: 245,
};
export const CURRENCY_SYMBOL: Record<string, string> = { INR: "₹", USD: "$", EUR: "€", GBP: "£", AED: "AED ", SGD: "S$", AUD: "A$", CAD: "C$", JPY: "¥", SAR: "SAR " };

export type FxTable = {
  base: "INR";
  /** Rupees for one unit of each currency. */
  inrPer: Record<string, number>;
  /** The day the rates are for (YYYY-MM-DD), or null for the fixed table. */
  asOf: string | null;
  source: "live" | "fixed";
  /** One sentence to print beside any converted figure. */
  basis: string;
};

export const FX_FIXED_BASIS = "fixed reference rate held by the factory (not the day's market rate)";
export const fixedTable = (): FxTable => ({ base: "INR", inrPer: { ...FX_FALLBACK_INR_PER }, asOf: null, source: "fixed", basis: FX_FIXED_BASIS });

const code = (c: string | null | undefined) => (c || DEFAULT_CURRENCY).trim().toUpperCase();
/** Units of `to` for one unit of `from`, or null when either currency is not in the table — never a silent 1. */
export function fxRate(t: FxTable, from: string | null | undefined, to: string | null | undefined): number | null {
  const f = code(from), o = code(to);
  if (f === o) return 1;
  const a = t.inrPer[f], b = t.inrPer[o];
  return a > 0 && b > 0 ? a / b : null;
}
export function convert(t: FxTable, amount: number | null | undefined, from: string, to: string): number | null {
  const r = fxRate(t, from, to);
  return r == null || amount == null || !Number.isFinite(amount) ? null : amount * r;
}
/** The same table as US dollars for one unit of each currency (the shape some analyses were written for). */
export function usdPer(t: FxTable): Record<string, number> {
  const usd = t.inrPer.USD;
  return Object.fromEntries(Object.entries(t.inrPer).map(([c, v]) => [c, c === "USD" ? 1 : v / usd]));
}
