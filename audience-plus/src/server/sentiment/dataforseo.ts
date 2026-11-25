import "server-only";
import { tx } from "@/server/db";
import { dfsCredentials, dfsPost, MarketUnavailable } from "@/server/connectors/market";
import { contentHash } from "./lexicon";
import { finishRun, insertSamples, startRun, upsertDaily, type DailyRow, type SampleIn } from "./store";
import type { Label, SentimentConfig } from "./types";

/**
 * DataForSEO Content Analysis:
 *   content_analysis/phrase_trends/live — daily citation counts + connotation split for a brand keyword (date range)
 *   content_analysis/search/live        — recent citations with connotation probabilities, country, url, snippet
 * First run backfills 52 weeks; later runs fetch from the last stored day (−2 days overlap) to yesterday.
 * Several brand terms are fetched separately and combined with the per-day MAX (they overlap heavily, so a sum
 * would double-count the same article).
 */

export const PHRASE_TRENDS = "content_analysis/phrase_trends/live";
export const SEARCH = "content_analysis/search/live";
/** Approximate list prices (USD per task) for the dry-run estimate; the actual billed cost is recorded per run. */
export const EST_COST = { phraseTrends: 0.02, searchBase: 0.02, searchPerItem: 0.0003 };
const SEARCH_LIMIT = 100;
const DAY = 864e5;
const iso = (t: number) => new Date(t).toISOString().slice(0, 10);

type Conn = { positive?: number; negative?: number; neutral?: number };
type TrendItem = { date?: string; total_count?: number; connotation_types?: Conn | null; sentiment_connotations?: Record<string, number> | null; top_domains?: { domain?: string; count?: number }[] | null };

/** Parse phrase_trends results (result[] of dated items, or result[].items[]). */
export function parsePhraseTrends(result: unknown[]): { date: string; total: number; pos: number; neu: number; neg: number; themes: { label: string; count: number }[] }[] {
  const items: TrendItem[] = [];
  for (const r of result ?? []) {
    const o = r as TrendItem & { items?: TrendItem[] | null };
    if (Array.isArray(o?.items)) items.push(...o.items);
    else if (o && typeof o === "object" && "date" in o) items.push(o);
  }
  const out = [];
  for (const it of items) {
    if (!it.date) continue;
    const total = Math.max(0, Math.round(Number(it.total_count) || 0));
    const c = it.connotation_types ?? {};
    let p = Number(c.positive) || 0, n = Number(c.negative) || 0, u = Number(c.neutral) || 0;
    const s = p + n + u;
    // Counts or probabilities — either way rescale so pos + neu + neg = total citations.
    if (s > 0) { p = (p / s) * total; n = (n / s) * total; u = (u / s) * total; } else { u = total; }
    const pos = Math.round(p), neg = Math.round(n);
    const conn = Object.entries(it.sentiment_connotations ?? {}).filter(([, v]) => Number(v) > 0).sort((a, b) => Number(b[1]) - Number(a[1])).slice(0, 3).map(([k, v]) => ({ label: k, count: Math.round(Number(v)) }));
    out.push({ date: it.date.slice(0, 10), total, pos, neg, neu: Math.max(0, total - pos - neg), themes: conn });
  }
  return out;
}

type SearchItem = {
  url?: string; domain?: string; country?: string | null; fetch_time?: string | null;
  content_info?: { title?: string | null; main_title?: string | null; snippet?: string | null; date_published?: string | null; connotation_types?: Conn | null } | null;
};

/** Parse search results (result[0].items[]) into labelled samples. */
export function parseSearch(result: unknown[], excludeTerms: string[] = []): { date: string; text: string; title: string | null; url: string | null; sentiment: Label; country: string | null }[] {
  const items: SearchItem[] = [];
  for (const r of result ?? []) {
    const o = r as { items?: SearchItem[] | null };
    if (Array.isArray(o?.items)) items.push(...o.items);
  }
  const ex = excludeTerms.map((t) => t.toLowerCase());
  const out = [];
  for (const it of items) {
    const ci = it.content_info ?? {};
    const text = (ci.snippet ?? "").trim();
    const title = (ci.title ?? ci.main_title ?? null)?.trim() || null;
    if (!text && !title) continue;
    const hay = `${title ?? ""} ${text}`.toLowerCase();
    if (ex.some((t) => hay.includes(t))) continue;
    const when = (ci.date_published ?? it.fetch_time ?? "").slice(0, 10);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(when)) continue;
    const c = ci.connotation_types ?? {};
    const p = Number(c.positive) || 0, n = Number(c.negative) || 0, u = Number(c.neutral) || 0;
    const sentiment: Label = p > n && p > u ? "positive" : n > p && n > u ? "negative" : "neutral";
    out.push({ date: when, text: text || (title as string), title, url: it.url ?? null, sentiment, country: it.country ?? null });
  }
  return out;
}

export async function planDataForSEO(tenantId: string, cfg: SentimentConfig) {
  const creds = await dfsCredentials(tenantId);
  const last = await tx([tenantId], (q) => q.one<{ d: string | null }>(`select to_char(max(date), 'YYYY-MM-DD') d from brand_mentions_daily where tenant_id = $1 and source = 'dataforseo_content'`, [tenantId]));
  const end = Math.floor(Date.now() / DAY) - 1;
  const from = last?.d ? Math.max(Date.parse(last.d) / DAY - 2, end - 364) : end - 363;
  const terms = cfg.brandTerms.slice(0, 3);
  const calls = terms.length * 2;
  const est = terms.length * (EST_COST.phraseTrends + EST_COST.searchBase + EST_COST.searchPerItem * SEARCH_LIMIT);
  return { configured: !!creds, credentialFrom: creds?.from ?? null, backfill: !last?.d, from: iso(from * DAY), to: iso(end * DAY), terms, calls, estimatedCostUsd: Math.round(est * 1000) / 1000 };
}

/** Fetch + store. Network calls happen outside any tx; writes happen in one short tx at the end. */
export async function fetchDataForSEO(tenantId: string, cfg: SentimentConfig) {
  const plan = await planDataForSEO(tenantId, cfg);
  const runId = await tx([tenantId], (q) => startRun(q, tenantId, "fetch", "dataforseo_content", { plan }));
  if (!plan.configured) {
    const err = "No DataForSEO credentials configured";
    await tx([tenantId], (q) => finishRun(q, runId, { status: "failed", error: `${err} — add them in Settings → Credentials → DataForSEO.` }));
    throw new MarketUnavailable("dataforseo", err, "Add them in Settings → Credentials → DataForSEO.");
  }
  let cost = 0;
  const errors: string[] = [];
  const byDate = new Map<string, { total: number; pos: number; neu: number; neg: number; themes: Map<string, number> }>();
  const samples: SampleIn[] = [];
  const filters = [["country", "=", cfg.country || "IN"]];
  for (const term of plan.terms) {
    try {
      const r = await dfsPost(tenantId, PHRASE_TRENDS, [{ keyword: `"${term}"`, date_from: plan.from, date_to: plan.to, date_group: "day", initial_dataset_filters: filters, internal_list_limit: 5 }]);
      cost += r.cached ? 0 : r.cost;
      for (const d of parsePhraseTrends(r.result)) {
        const cur = byDate.get(d.date);
        if (!cur || d.total > cur.total) byDate.set(d.date, { total: d.total, pos: d.pos, neu: d.neu, neg: d.neg, themes: new Map(d.themes.map((t) => [t.label, t.count])) });
      }
    } catch (e) {
      if (e instanceof MarketUnavailable) throw e;
      errors.push(`phrase_trends "${term}": ${(e as Error).message}`);
    }
    try {
      const r = await dfsPost(tenantId, SEARCH, [{ keyword: `"${term}"`, search_mode: "as_is", filters, order_by: ["fetch_time,desc"], limit: SEARCH_LIMIT }]);
      cost += r.cached ? 0 : r.cost;
      for (const s of parseSearch(r.result, cfg.excludeTerms)) samples.push({ date: s.date, source: "dataforseo_content", sentiment: s.sentiment, text: s.text, title: s.title, url: s.url });
    } catch (e) {
      if (e instanceof MarketUnavailable) throw e;
      errors.push(`search "${term}": ${(e as Error).message}`);
    }
  }
  const rows: DailyRow[] = [...byDate.entries()].map(([date, v]) => ({ date, source: "dataforseo_content", region: "IN", positive: v.pos, neutral: v.neu, negative: v.neg, themes: [...v.themes.entries()].map(([label, count]) => ({ label, count })) }));
  const status = errors.length ? (rows.length || samples.length ? "partial" : "failed") : "ok";
  const res = await tx([tenantId], async (q) => {
    const n = await upsertDaily(q, tenantId, rows);
    const s = await insertSamples(q, tenantId, dedupe(samples), 3);
    await finishRun(q, runId, { status, costUsd: cost, rows: n, notes: { samples: s, days: rows.length }, error: errors.join(" · ") || null });
    return { rows: n, samples: s };
  });
  return { ...res, costUsd: cost, status, errors, from: plan.from, to: plan.to, backfill: plan.backfill };
}

function dedupe(s: SampleIn[]) {
  const seen = new Set<string>();
  return s.filter((x) => { const h = contentHash(`${x.url ?? ""}|${x.text}`); if (seen.has(h)) return false; seen.add(h); return true; });
}
