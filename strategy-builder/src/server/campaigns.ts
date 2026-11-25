import "server-only";
import { tx, type Q } from "./db";
import { notFound } from "./http";
import type { BrandEntry, DisciplineKey, Tier } from "@/lib/strategy";

export type { BrandEntry };
export type Competitor = {
  name: string; url?: string; tier: Tier;
  /** "listed" = named in the brief; "found" = added by the competitor agent and verified by opening its site */
  basis: "listed" | "found";
  /** For a group brief: the brand this competitor competes with ("" = the whole group). */
  for_brand?: string;
  url_basis?: "found" | "not_found"; url_confidence?: "high" | "medium" | "low" | null; url_why?: string; why?: string;
};
/** One strategy brief. For a group brief `brand` is the group / company name and `brands` holds 2–5 brands. */
export type Campaign = {
  id: string; tenant_id: string; name: string; brand: string; is_group: boolean; brands: BrandEntry[];
  category: string; brand_url: string; geography: string; languages: string; competitors: Competitor[];
  objective: string; audience: string; positioning: string; challenges: string; budget_text: string;
  start_date: string | null; end_date: string | null; disciplines: DisciplineKey[]; find_competitors: boolean;
  depth: "standard" | "deep";
  /** Hard paid-data spend limit for one builder run, USD. */
  dfs_budget_usd: number;
  status: string; is_demo: boolean; created_at: string; updated_at: string;
};

export const CAMPAIGN_COLS = `id, tenant_id, name, brand, is_group, brands, category, brand_url, geography, languages, competitors, objective, audience, positioning, challenges, budget_text,
  to_char(start_date,'YYYY-MM-DD') start_date, to_char(end_date,'YYYY-MM-DD') end_date, disciplines, find_competitors, depth, dfs_budget_usd::float8 dfs_budget_usd, status, is_demo, created_at, updated_at`;
const COLS = CAMPAIGN_COLS;

export async function getCampaign(tenantId: string, id: string): Promise<Campaign> {
  const c = await tx([tenantId], (q) => q.one<Campaign>(`select ${COLS} from campaigns where id = $1`, [id]));
  if (!c) throw notFound("Strategy brief");
  return c;
}
export const listCampaigns = (tenantId: string) => tx([tenantId], (q) => q.q<Campaign>(`select ${COLS} from campaigns where tenant_id = $1 order by created_at desc`, [tenantId]));
export async function latestCampaign(tenantId: string, q?: Q): Promise<Campaign | null> {
  const f = (qq: Q) => qq.one<Campaign>(`select ${COLS} from campaigns where tenant_id = $1 order by created_at desc limit 1`, [tenantId]);
  return q ? f(q) : tx([tenantId], f);
}

/** The brief a request works on: ?c=<id> when given, else the client's newest. 404 when there is none. */
export async function activeCampaign(tenantId: string, id?: string | null): Promise<Campaign> {
  if (id && /^[0-9a-f-]{36}$/i.test(id)) return getCampaign(tenantId, id);
  const c = await latestCampaign(tenantId);
  if (!c) throw notFound("Strategy brief");
  return c;
}

/** Registrable host of a URL, lower-case, no www ("" when it is not a URL). */
export function hostOf(url?: string | null): string {
  if (!url) return "";
  try {
    return new URL(/^https?:\/\//i.test(url) ? url : `https://${url}`).hostname.replace(/^www\./, "").toLowerCase();
  } catch {
    return "";
  }
}
export const brandDomain = (c: Pick<Campaign, "brand_url">) => hostOf(c.brand_url);
/** Competitors of one brand (a competitor with no `for_brand` belongs to every brand of the brief). */
export const competitorsOf = (c: Pick<Campaign, "competitors">, brandName: string) =>
  c.competitors.filter((x) => !x.for_brand || x.for_brand.toLowerCase() === brandName.toLowerCase());
