/**
 * Visibility scoring and week arithmetic. Pure functions.
 *
 * Rank score: an organic-CTR curve (share of clicks by Google position, blended desktop/mobile industry curves)
 * normalised so position 1 = 100. Position 3 ≈ 40, position 10 ≈ 9, positions 11–20 fade from ~4 to ~1.5,
 * beyond 20 (or not ranking) → 0.
 *
 * Topic visibility for a region and week = Trends interest (regional demand, 0–100) × rank score / 100 —
 * i.e. how much of the region's search demand the brand's ranking can capture. When only one half is
 * known the other is dropped (interest alone = market demand; rank alone = national capture).
 */

const CTR = [27.6, 15.8, 11.0, 8.4, 6.3, 4.9, 3.9, 3.3, 2.7, 2.4];

export function rankScore(position: number | null | undefined): number {
  if (position == null || !isFinite(position) || position < 1) return 0;
  const p = Math.round(position);
  let ctr: number;
  if (p <= 10) ctr = CTR[p - 1];
  else if (p <= 20) ctr = 1.0 - ((p - 11) * 0.6) / 9; // 1.0 → 0.4
  else return 0;
  return Math.round((1000 * ctr) / CTR[0]) / 10;
}

export function composeVisibility(interest: number | null | undefined, rank: number | null | undefined): number | null {
  const i = interest != null && isFinite(interest) ? interest : null;
  const r = rank != null && isFinite(rank) ? rank : null;
  if (i != null && r != null) return (i * r) / 100;
  return i ?? r;
}

const DAY = 864e5;

/** Monday (YYYY-MM-DD) of the week containing a YYYY-MM-DD date (calendar date, no timezone shifts). */
export function mondayOf(date: string): string {
  const d = new Date(`${date.slice(0, 10)}T00:00:00Z`);
  const dow = (d.getUTCDay() + 6) % 7; // 0 = Monday
  return new Date(d.getTime() - dow * DAY).toISOString().slice(0, 10);
}

export function addWeeks(week: string, n: number): string {
  return new Date(new Date(`${week}T00:00:00Z`).getTime() + n * 7 * DAY).toISOString().slice(0, 10);
}

export function weeksBetween(a: string, b: string): number {
  return Math.round((new Date(`${b}T00:00:00Z`).getTime() - new Date(`${a}T00:00:00Z`).getTime()) / (7 * DAY));
}

/** Today's calendar date in a timezone (default IST). */
export function todayIn(tz = "Asia/Kolkata", now = new Date()): string {
  try {
    return new Intl.DateTimeFormat("en-CA", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit" }).format(now);
  } catch {
    return now.toISOString().slice(0, 10);
  }
}

export function weekAxis(from: string, to: string): string[] {
  const out: string[] = [];
  for (let w = from; w <= to; w = addWeeks(w, 1)) out.push(w);
  return out;
}
