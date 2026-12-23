import "server-only";
import { tx, type Q } from "./db";
import { notFound } from "./http";
import type { ScopeKey } from "@/lib/seo";
import type { ContentKind, ContentSpec, KeywordSeed } from "@/lib/content";

export type Competitor = { name: string; url?: string; /** "found" = looked up and verified from the name; "not_found" = no site could be verified */ url_basis?: "found" | "not_found"; url_confidence?: "high" | "medium" | "low" | null; url_why?: string };
export type Targets = { organic_sessions?: number | null; non_brand_clicks?: number | null; leads?: number | null; sales?: number | null; revenue?: number | null; sov_pct?: number | null; named_keywords?: string[] };
export type BusinessValue = { currency?: string; aov?: number | null; lead_value?: number | null; lead_to_sale_pct?: number | null };
export type Platform = { cms?: string; who_can_change?: string; content_per_month?: number | null; dev_hours_per_month?: number | null };
export type Campaign = {
  id: string; tenant_id: string; name: string; brand: string; category: string; brand_url: string;
  site_scope: "domain" | "subdomain" | "folder"; priority_pages: string[];
  start_date: string | null; end_date: string | null;
  /** The look-back period the audit reads (null = everything stored). The plan period is start_date..end_date. */
  audit_start?: string | null; audit_end?: string | null;
  geography: string; languages: string; competitors: Competitor[];
  objective: string; targets: Targets; business_value: BusinessValue; platform: Platform;
  seed_keywords: string[]; brand_terms: string[]; negative_terms: string[];
  scope: ScopeKey[]; scope_suggestions: unknown; depth: "standard" | "deep"; tracked_keywords: number;
  /** Hard DataForSEO spend limit for one builder run, USD. */
  dfs_budget_usd: number;
  /** The content brief. */
  content_kind: ContentKind; content_spec: ContentSpec; outputs_count: number; keyword_seeds: KeywordSeed[];
  status: string; is_demo: boolean; created_at: string; updated_at: string;
};

export const CAMPAIGN_COLS = `id, tenant_id, name, brand, category, brand_url, site_scope, priority_pages, to_char(start_date,'YYYY-MM-DD') start_date, to_char(end_date,'YYYY-MM-DD') end_date, to_char(audit_start,'YYYY-MM-DD') audit_start, to_char(audit_end,'YYYY-MM-DD') audit_end,
  geography, languages, competitors, objective, targets, business_value, platform, seed_keywords, brand_terms, negative_terms, scope, scope_suggestions, depth, tracked_keywords, dfs_budget_usd::float8 dfs_budget_usd,
  content_kind, content_spec, outputs_count, keyword_seeds,
  status, is_demo, created_at, updated_at`;
const COLS = CAMPAIGN_COLS;

export async function getCampaign(tenantId: string, id: string): Promise<Campaign> {
  const c = await tx([tenantId], (q) => q.one<Campaign>(`select ${COLS} from campaigns where id = $1`, [id]));
  if (!c) throw notFound("Campaign");
  return c;
}
export const listCampaigns = (tenantId: string) => tx([tenantId], (q) => q.q<Campaign>(`select ${COLS} from campaigns where tenant_id = $1 order by created_at desc`, [tenantId]));
export async function latestCampaign(tenantId: string, q?: Q): Promise<Campaign | null> {
  const f = (qq: Q) => qq.one<Campaign>(`select ${COLS} from campaigns where tenant_id = $1 order by created_at desc limit 1`, [tenantId]);
  return q ? f(q) : tx([tenantId], f);
}

/** The campaign a request works on: ?c=<id> when given, else the brand's newest. 404 when the brand has none. */
export async function activeCampaign(tenantId: string, id?: string | null): Promise<Campaign> {
  if (id && /^[0-9a-f-]{36}$/i.test(id)) return getCampaign(tenantId, id);
  const c = await latestCampaign(tenantId);
  if (!c) throw notFound("Campaign brief");
  return c;
}

/** Registrable host of the brand site, lower-case, no www. */
export function brandDomain(c: Pick<Campaign, "brand_url">): string {
  try {
    return new URL(/^https?:\/\//i.test(c.brand_url) ? c.brand_url : `https://${c.brand_url}`).hostname.replace(/^www\./, "").toLowerCase();
  } catch {
    return "";
  }
}
export function competitorDomains(c: Pick<Campaign, "competitors">): { name: string; domain: string }[] {
  return c.competitors.map((x) => {
    let domain = "";
    try {
      if (x.url) domain = new URL(/^https?:\/\//i.test(x.url) ? x.url : `https://${x.url}`).hostname.replace(/^www\./, "").toLowerCase();
    } catch {}
    return { name: x.name, domain };
  });
}
