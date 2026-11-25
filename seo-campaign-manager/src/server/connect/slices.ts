import "server-only";
import { breathe, mark, pace } from "../lag";
import { foldGsc, isoDate, normalizeGa4, normalizeGsc, normalizeGscPages, type Ga4Row, type GscPageRow, type GscRow } from "./normalize";

/**
 * Normalising and folding a week of Search Console is over a million rows; done in one call it holds the server's
 * only thread for seconds. Every row belongs to exactly one day and rows of different days are never summed
 * together, so the work is done one day at a time with a pause between days. The result of normalising is identical
 * to doing it in one call. Folding is bounded per day (the chunk's row budget shared evenly across its days)
 * instead of per chunk; totals are unchanged either way.
 */
type Raw = Record<string, unknown>;

async function days(raw: Raw[]): Promise<Raw[][]> {
  const by = new Map<string, Raw[]>();
  let since = Date.now();
  for (let i = 0; i < raw.length; i++) {
    const k = isoDate(raw[i].date) ?? "";
    const l = by.get(k);
    if (l) l.push(raw[i]);
    else by.set(k, [raw[i]]);
    if ((i & 8191) === 8191) since = await pace(since);
  }
  return [...by.values()];
}

export async function gscByDay(raw: Raw[], accounts: string[], searchType: string, perDayCap: number, opts: { keepQueryPage?: boolean } = {}): Promise<{ rows: GscRow[]; dropped: number; stages: string[] }> {
  const rows: GscRow[] = [];
  const stages = new Set<string>();
  let dropped = 0;
  for (const part of await days(raw)) {
    mark(`normalise and fold ${part.length} Search Console rows`);
    const n = normalizeGsc(part, accounts, { searchType });
    dropped += n.dropped;
    const f = foldGsc(n.rows, perDayCap, opts);
    f.stages.forEach((s) => stages.add(s));
    for (let i = 0; i < f.rows.length; i++) rows.push(f.rows[i]);
    mark("between statements");
    await breathe();
  }
  return { rows, dropped, stages: [...stages] };
}

export async function gscPagesByDay(raw: Raw[], accounts: string[], searchType: string): Promise<GscPageRow[]> {
  const rows: GscPageRow[] = [];
  for (const part of await days(raw)) {
    mark(`normalise ${part.length} Search Console page rows`);
    const n = normalizeGscPages(part, accounts, { searchType }).rows;
    for (let i = 0; i < n.length; i++) rows.push(n[i]);
    mark("between statements");
    await breathe();
  }
  return rows;
}

export async function ga4ByDay(raw: Raw[], accounts: string[], opts: { hourly?: boolean } = {}): Promise<{ rows: Ga4Row[]; dropped: number }> {
  const rows: Ga4Row[] = [];
  let dropped = 0;
  for (const part of await days(raw)) {
    mark(`normalise ${part.length} GA4 rows`);
    const n = normalizeGa4(part, accounts, opts);
    dropped += n.dropped;
    for (let i = 0; i < n.rows.length; i++) rows.push(n.rows[i]);
    mark("between statements");
    await breathe();
  }
  return { rows, dropped };
}
