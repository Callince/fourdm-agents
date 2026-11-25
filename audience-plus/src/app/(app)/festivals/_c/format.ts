import type { CalKind, Maturity, PlaybookRow } from "@/server/calendar/types";

/** Calendar dates are plain YYYY-MM-DD strings; format them in UTC so no time zone shifts a day. */
const d = (iso: string) => new Date(`${iso}T00:00:00Z`);
export const dayMonth = (iso: string) => d(iso).toLocaleDateString("en-IN", { day: "numeric", month: "short", timeZone: "UTC" });
export const dayMonthYear = (iso: string) => d(iso).toLocaleDateString("en-IN", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });
export const monthYear = (iso: string) => d(iso).toLocaleDateString("en-IN", { month: "long", year: "numeric", timeZone: "UTC" });
export const weekday = (iso: string) => d(iso).toLocaleDateString("en-IN", { weekday: "short", timeZone: "UTC" });

export function dateRange(start: string, end: string) {
  if (start === end) return dayMonth(start);
  const a = d(start), b = d(end);
  if (a.getUTCMonth() === b.getUTCMonth() && a.getUTCFullYear() === b.getUTCFullYear()) return `${a.getUTCDate()}–${dayMonth(end)}`;
  return `${dayMonth(start)} – ${dayMonth(end)}`;
}

export const todayIso = () => new Date(Date.now() + 5.5 * 3600e3).toISOString().slice(0, 10);
export const daysBetween = (a: string, b: string) => Math.round((d(b).getTime() - d(a).getTime()) / 864e5);

export const KIND_BADGE: Record<CalKind, "default" | "info" | "warning" | "success" | "muted" | "outline"> = {
  festival: "default",
  wedding_season: "info",
  sale: "warning",
  launch: "success",
  subsidy: "outline",
  custom: "muted",
};

export const MATURITY: Record<Maturity | "none", { label: string; variant: "success" | "info" | "warning" | "muted" }> = {
  solid: { label: "Solid", variant: "success" },
  usable: { label: "Usable", variant: "info" },
  thin: { label: "Thin", variant: "warning" },
  insufficient: { label: "Withheld", variant: "muted" },
  none: { label: "No data", variant: "muted" },
};

export const BASIS: Record<PlaybookRow["basis"], { label: string; variant: "success" | "info" | "warning" | "muted" }> = {
  measured: { label: "Measured", variant: "success" },
  measured_other_regions: { label: "Other regions", variant: "info" },
  provisional: { label: "Provisional", variant: "warning" },
  default: { label: "Default", variant: "muted" },
};

export const signed = (n: number | null | undefined, digits = 1) => (n == null || !isFinite(n) ? "—" : `${n > 0 ? "+" : ""}${n.toFixed(digits)}%`);
