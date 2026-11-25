import "server-only";
import { tx } from "../db";
import { brandDomain, competitorDomains, getCampaign, type Campaign } from "../campaigns";
import { ProviderUnavailable } from "../providers";

/** Bulk insert through jsonb_to_recordset, ≤2000 rows a statement, one short transaction per chunk. */
export async function bulkInsert(tenantId: string, sql: (src: string) => string, cols: string, rows: Record<string, unknown>[], chunk = 2000): Promise<number> {
  let n = 0;
  for (let i = 0; i < rows.length; i += chunk) {
    const part = rows.slice(i, i + chunk);
    await tx([tenantId], (q) => q.q(sql(`jsonb_to_recordset($1::jsonb) as x(${cols})`), [JSON.stringify(part)]));
    n += part.length;
  }
  return n;
}

export type MetricRow = { keyword: string; geo: string; volume: number | null; difficulty: number | null; cpc: number | null; intent: string | null; trend: unknown; serp_features: unknown; ai_overview: boolean | null; source: string };
export const upsertKwMetrics = (tenantId: string, rows: MetricRow[]) =>
  bulkInsert(tenantId, (src) => `insert into kw_metrics (tenant_id, keyword, geo, volume, difficulty, cpc, intent, trend, serp_features, ai_overview, source)
      select '${tenantId}'::uuid, lower(x.keyword), coalesce(x.geo,''), x.volume, x.difficulty, x.cpc, x.intent, x.trend, x.serp_features, x.ai_overview, x.source from ${src}
      on conflict (tenant_id, keyword, geo, source) do update set volume = coalesce(excluded.volume, kw_metrics.volume), difficulty = coalesce(excluded.difficulty, kw_metrics.difficulty),
        cpc = coalesce(excluded.cpc, kw_metrics.cpc), intent = coalesce(excluded.intent, kw_metrics.intent), trend = coalesce(excluded.trend, kw_metrics.trend),
        serp_features = coalesce(excluded.serp_features, kw_metrics.serp_features), ai_overview = coalesce(excluded.ai_overview, kw_metrics.ai_overview), fetched_at = now()`,
    "keyword text, geo text, volume float8, difficulty float8, cpc float8, intent text, trend jsonb, serp_features jsonb, ai_overview boolean, source text",
    dedupe(rows, (r) => `${r.keyword.toLowerCase()}|${r.geo}|${r.source}`) as unknown as Record<string, unknown>[]);

export type DomainKwRow = { domain: string; is_brand: boolean; keyword: string; position: number | null; url: string; volume: number | null; traffic_est: number | null; cluster: string; source: string; fetched_at?: string };
/**
 * The ONE place competitor rankings are stored. It accepts rows only for the brand and for the competitors named in
 * the brief: a ranking for any other site is dropped here, so no agent that reads `domain_keywords` can ever meet a
 * site the user did not ask for — whatever a data tool, a demo fixture or an earlier run supplied.
 */
export async function insertDomainKeywords(tenantId: string, campaignId: string, rows: DomainKwRow[]) {
  const c = await getCampaign(tenantId, campaignId);
  const allowed = new Set([brandDomain(c), ...competitorDomains(c).map((x) => x.domain)].filter(Boolean));
  const host = (d: string) => d.toLowerCase().replace(/^www\./, "");
  return insertDomainKeywordsRaw(tenantId, campaignId, rows.filter((r) => allowed.has(host(r.domain))));
}
const insertDomainKeywordsRaw = (tenantId: string, campaignId: string, rows: DomainKwRow[]) =>
  bulkInsert(tenantId, (src) => `insert into domain_keywords (tenant_id, campaign_id, domain, is_brand, keyword, position, url, volume, traffic_est, cluster, source, fetched_at)
      select '${tenantId}'::uuid, '${campaignId}'::uuid, lower(x.domain), x.is_brand, lower(x.keyword), x.position, coalesce(x.url,''), x.volume, x.traffic_est, coalesce(x.cluster,''), x.source, coalesce(x.fetched_at, now()) from ${src}`,
    "domain text, is_brand boolean, keyword text, position float8, url text, volume float8, traffic_est float8, cluster text, source text, fetched_at timestamptz", rows as unknown as Record<string, unknown>[]);

export type SerpRow = { keyword: string; geo: string; device: string; kind: string; rank: number | null; domain: string; url: string; title: string; source: string };
export const insertSerpRows = (tenantId: string, campaignId: string, rows: SerpRow[]) =>
  bulkInsert(tenantId, (src) => `insert into serp_rows (tenant_id, campaign_id, keyword, geo, device, kind, rank, domain, url, title, source)
      select '${tenantId}'::uuid, '${campaignId}'::uuid, lower(x.keyword), coalesce(x.geo,''), coalesce(x.device,'mobile'), x.kind, x.rank, lower(coalesce(x.domain,'')), coalesce(x.url,''), left(coalesce(x.title,''), 300), x.source from ${src}`,
    "keyword text, geo text, device text, kind text, rank int, domain text, url text, title text, source text", rows as unknown as Record<string, unknown>[]);

export const insertRankHistory = (tenantId: string, campaignId: string, rows: { keyword: string; date: string; position: number | null; url: string; source: string }[]) =>
  bulkInsert(tenantId, (src) => `insert into rank_history (tenant_id, campaign_id, keyword, date, position, url, source)
      select '${tenantId}'::uuid, '${campaignId}'::uuid, lower(x.keyword), x.date, x.position, coalesce(x.url,''), x.source from ${src}
      on conflict (campaign_id, keyword, date, source) do update set position = excluded.position, url = excluded.url`,
    "keyword text, date date, position float8, url text, source text", dedupe(rows, (r) => `${r.keyword.toLowerCase()}|${r.date}|${r.source}`) as unknown as Record<string, unknown>[]);

export function dedupe<T>(rows: T[], key: (r: T) => string): T[] {
  const m = new Map<string, T>();
  for (const r of rows) m.set(key(r), r);
  return [...m.values()];
}

export const hostOf = (u: string): string => {
  try {
    return new URL(/^https?:\/\//i.test(u) ? u : `https://${u}`).hostname.replace(/^www\./, "").toLowerCase();
  } catch {
    return "";
  }
};

/** Run a paid-tool call; ProviderUnavailable becomes a logged gap (once per provider + reason) and `null`. */
export function providerGate(log: (m: string) => void, gaps: string[]) {
  const seen = new Set<string>();
  return async function call<T>(what: string, fn: () => Promise<T>): Promise<T | null> {
    try {
      return await fn();
    } catch (e) {
      if (e instanceof ProviderUnavailable) {
        const key = `${e.provider}:${e.reason}`;
        if (!seen.has(key)) {
          seen.add(key);
          const msg = `${e.provider === "dataforseo" ? "DataForSEO" : e.provider === "ahrefs" ? "Ahrefs" : e.provider} is not available (${e.message}${e.hint ? ` — ${e.hint}` : ""})`;
          log(`${msg} — carrying on without it.`);
          gaps.push(`${msg}: ${what} could not be pulled.`);
        }
        return null;
      }
      const msg = `${what} failed: ${(e as Error).message.slice(0, 200)}`;
      log(msg);
      gaps.push(msg);
      return null;
    }
  };
}

/** Is the brand term inside the keyword (case-insensitive word match)? */
export function isBrandKw(keyword: string, c: Pick<Campaign, "brand_terms">): boolean {
  const k = keyword.toLowerCase();
  return (c.brand_terms ?? []).some((b) => b && new RegExp(`(^|[^a-z0-9])${b.toLowerCase().replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}([^a-z0-9]|$)`).test(k));
}

export const num = (v: unknown): number | null => (typeof v === "number" && isFinite(v) ? v : null);
