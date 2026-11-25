import "server-only";
import { sys, sysOne } from "../db";
import { runPy } from "../py";

export type AlgoItem = { engine: string; date: string | null; title: string; url: string; kind: string; official: boolean; summary: string };
export type AlgoSource = { source: string; engine: string; url: string; official: boolean; ok: boolean; items: number; error: string | null };

const g = globalThis as unknown as { __scmAlgo?: { at: number; sources: AlgoSource[] } };

/**
 * Read the official engine sources (Google Search Status Dashboard, Search Central blog and documentation
 * updates, Bing Webmaster blog, Yandex Webmaster blog, Baidu Search Resource Platform), then the industry
 * tracker (official = false), and store each new dated item in the global `algo_updates` table.
 * Safe to call daily: an item already stored (same engine + title + url) is left alone.
 * Public pages only — no key, no paid call. A source that cannot be read is reported, never guessed.
 */
export async function refreshAlgoUpdates(opts: { onLog?: (l: string) => void; timeoutMs?: number } = {}): Promise<{ added: number; sources: AlgoSource[]; checked_at: string }> {
  const r = await runPy<{ items: AlgoItem[]; sources: AlgoSource[] }>("algo_fetch", { timeout: 20 }, { timeoutMs: opts.timeoutMs ?? 180_000, onLog: opts.onLog });
  let added = 0;
  for (let i = 0; i < r.items.length; i += 500) {
    const rows = await sys<{ id: number }>(
      `insert into algo_updates (engine, date, title, url, kind, official, summary)
       select x.engine, x.date, x.title, coalesce(x.url, ''), coalesce(x.kind, ''), coalesce(x.official, false), x.summary
       from jsonb_to_recordset($1::jsonb) as x(engine text, date date, title text, url text, kind text, official boolean, summary text)
       on conflict (engine, title, url) do nothing returning id`,
      [JSON.stringify(r.items.slice(i, i + 500))]);
    added += rows.length;
  }
  g.__scmAlgo = { at: Date.now(), sources: r.sources };
  return { added, sources: r.sources, checked_at: new Date().toISOString() };
}

/** When the sources were last read successfully into the table (max fetched_at), and how many items are stored. */
export async function algoState(): Promise<{ last_fetched: string | null; items: number; official: number; sources: AlgoSource[] | null }> {
  const r = await sysOne<{ last: string | null; n: number; o: number }>(`select to_char(max(fetched_at) at time zone 'utc', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') "last", count(*)::int n, count(*) filter (where official)::int o from algo_updates`);
  return { last_fetched: r?.last ?? null, items: r?.n ?? 0, official: r?.o ?? 0, sources: g.__scmAlgo?.sources ?? null };
}

/** The stored change log, newest first (global reference data — the same for every brand). */
export const algoChangelog = (limit = 400) =>
  sys<{ engine: string; date: string | null; title: string; url: string; kind: string; official: boolean; summary: string | null }>(
    `select engine, to_char(date, 'YYYY-MM-DD') date, title, url, kind, official, summary from algo_updates order by date desc nulls last, id desc limit $1`, [limit]);
