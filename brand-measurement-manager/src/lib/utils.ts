import { clsx, type ClassValue } from "clsx";
import { twMerge } from "tailwind-merge";
import type { CSSProperties } from "react";

/** The style that feeds an accent to the `ink` / `ink-bg` classes in globals.css. */
export const ink = (c: string | undefined, rest: CSSProperties = {}): CSSProperties => ({ ...rest, ...(c ? { "--ink": c } : {}) } as CSSProperties);

export function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs));
}

const nf = new Intl.NumberFormat("en-IN");
export const fmt = (n: number | null | undefined, digits = 0) =>
  n == null || Number.isNaN(n) ? "—" : new Intl.NumberFormat("en-IN", { maximumFractionDigits: digits, minimumFractionDigits: 0 }).format(n);
export const fmtInt = (n: number | null | undefined) => (n == null ? "—" : nf.format(Math.round(n)));
export const compact = (n: number | null | undefined) =>
  n == null ? "—" : new Intl.NumberFormat("en", { notation: "compact", maximumFractionDigits: 1 }).format(n);
export const pct = (n: number | null | undefined, digits = 1) => (n == null || !isFinite(n) ? "—" : `${(n * 100).toFixed(digits)}%`);
export const signedPct = (n: number | null | undefined, digits = 1) =>
  n == null || !isFinite(n) ? "—" : `${n > 0 ? "+" : ""}${(n * 100).toFixed(digits)}%`;

export function ago(iso: string | Date | null | undefined) {
  if (!iso) return "never";
  const d = typeof iso === "string" ? new Date(iso) : iso;
  const s = Math.round((Date.now() - d.getTime()) / 1000);
  if (s < 0) return until(d.toISOString());
  if (s < 45) return "just now";
  if (s < 3600) return `${Math.round(s / 60)}m ago`;
  if (s < 86400) return `${Math.round(s / 3600)}h ago`;
  if (s < 86400 * 30) return `${Math.round(s / 86400)}d ago`;
  return d.toLocaleDateString("en-IN", { day: "numeric", month: "short", year: "numeric" });
}

export function until(iso: string | null | undefined) {
  if (!iso) return "—";
  const s = Math.round((new Date(iso).getTime() - Date.now()) / 1000);
  const a = Math.abs(s);
  const txt = a < 3600 ? `${Math.round(a / 60)}m` : a < 86400 ? `${Math.round(a / 3600)}h` : `${Math.round(a / 86400)}d`;
  return s >= 0 ? `in ${txt}` : `${txt} overdue`;
}

export const dateShort = (iso: string) => new Date(iso).toLocaleDateString("en-IN", { day: "numeric", month: "short" });
export const dateTime = (iso: string) =>
  new Date(iso).toLocaleString("en-IN", { day: "numeric", month: "short", hour: "numeric", minute: "2-digit" });

const SYM: Record<string, string> = { INR: "₹", USD: "$", EUR: "€", GBP: "£", AED: "AED " };
/** Currency with Indian grouping for INR (₹12,40,000) and compact form above 1 crore / 10M when `short`. */
export function money(n: number | null | undefined, currency = "INR", short = false) {
  if (n == null || !isFinite(n)) return "—";
  const s = SYM[currency] ?? `${currency} `;
  if (short && currency === "INR") {
    const a = Math.abs(n);
    if (a >= 1e7) return `${s}${(n / 1e7).toFixed(a >= 1e8 ? 1 : 2)}\u00a0Cr`; // non-breaking: "₹1.25 Cr" never wraps
    if (a >= 1e5) return `${s}${(n / 1e5).toFixed(a >= 1e6 ? 1 : 2)}\u00a0L`;
    if (a >= 1e3) return `${s}${(n / 1e3).toFixed(1)}K`;
  }
  if (short) return `${s}${new Intl.NumberFormat("en", { notation: "compact", maximumFractionDigits: 1 }).format(n)}`;
  return `${s}${new Intl.NumberFormat(currency === "INR" ? "en-IN" : "en", { maximumFractionDigits: Math.abs(n) < 100 ? 2 : 0 }).format(n)}`;
}

export type NumUnit = "money" | "int" | "pct" | "score" | "num" | "x";
/**
 * The one number style every page uses: money in ₹ with L/Cr when short, counts in K/M from 1 lakh up, and the
 * sign before the currency. `bound` marks an estimate's floor ("≥ 2.2M") or ceiling ("up to 720.7K").
 */
export function num(v: number | null | undefined, unit: NumUnit, o: { currency?: string; short?: boolean; bound?: "floor" | "ceiling" } = {}): string {
  if (v == null || !isFinite(v)) return "—";
  const { currency = "INR", short = false } = o;
  const s = unit === "money" ? `${v < 0 ? "-" : ""}${money(Math.abs(v), currency, short)}`
    : unit === "pct" ? `${(v * 100).toFixed(Math.abs(v) < 0.1 ? 2 : 1)}%`
    : unit === "x" ? `${fmt(v, 2)}x`
    : unit === "score" ? fmt(v, 1)
    : unit === "num" ? fmt(v, 2)
    : short && Math.abs(v) >= 100000 ? compact(v) : fmtInt(v);
  return o.bound === "floor" ? `≥\u00a0${s}` : o.bound === "ceiling" ? `up to ${s}` : s;
}

/** Rows whose measure is 0 or missing, set apart from the rest (order kept) so a list can fold them away. */
export function foldZero<T>(rows: T[], measure: (r: T) => number | null | undefined): { shown: T[]; folded: T[] } {
  const shown: T[] = [], folded: T[] = [];
  for (const r of rows) (measure(r) ? shown : folded).push(r);
  return { shown, folded };
}

/** A headline card: a figure shows (0 included); a missing one is hidden from clients and marked waiting for staff. */
export const cardMode = (value: number | null | undefined, isClient: boolean): "value" | "hidden" | "waiting" =>
  value != null && isFinite(value) ? "value" : isClient ? "hidden" : "waiting";
