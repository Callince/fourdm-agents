/** Calendar-date arithmetic on YYYY-MM-DD strings (UTC day numbers, no time zones involved). */

export const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;

export const dnum = (iso: string) => Math.round(Date.parse(`${iso.slice(0, 10)}T00:00:00Z`) / 864e5);
export const diso = (n: number) => new Date(n * 864e5).toISOString().slice(0, 10);
/** 0 = Sunday … 6 = Saturday (1970-01-01 was a Thursday). */
export const dow = (n: number) => (((n + 4) % 7) + 7) % 7;
export const addDays = (iso: string, d: number) => diso(dnum(iso) + d);

/** Today's date in India (the calendar and every day bucket are IST dates). */
export function todayIST(now = Date.now()) {
  return diso(Math.floor((now + 5.5 * 3600e3) / 864e5));
}

export function isValidDate(iso: string) {
  if (!ISO_DATE.test(iso)) return false;
  const n = dnum(iso);
  return Number.isFinite(n) && diso(n) === iso;
}

/** "17 Oct 2026" — the form narratives quote (the number verifier treats "17 Oct" as a date). */
export function longDate(iso: string) {
  const d = new Date(`${iso}T00:00:00Z`);
  return d.toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });
}

/** Monday that starts the ISO week containing the date. */
export function weekStart(iso: string) {
  const n = dnum(iso);
  const d = dow(n);
  return diso(n - ((d + 6) % 7));
}
