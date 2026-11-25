import "server-only";
import { tx, type Q } from "./db";
import { notFound } from "./http";

export type Competitor = { name: string; url?: string };
export type MediumPick = { platform: string; sub: string };
import type { Budget } from "@/lib/budget";
export type { Budget };
export type Campaign = {
  id: string; tenant_id: string; name: string; brand: string; category: string; brand_url: string; landing_url: string | null;
  start_date: string | null; end_date: string | null; geography: string; competitors: Competitor[]; budget_text: string; budget: Budget;
  objective: string; mediums: MediumPick[]; medium_suggestions: unknown; status: string; is_demo: boolean; created_at: string; updated_at: string;
  /** Final sales conversion of leads, in percent (null until the user enters it). */
  sales_conversion_pct: number | null;
};

const COLS = `id, tenant_id, name, brand, category, brand_url, landing_url, to_char(start_date,'YYYY-MM-DD') start_date, to_char(end_date,'YYYY-MM-DD') end_date,
  geography, competitors, budget_text, budget, objective, mediums, medium_suggestions, status, is_demo, created_at, updated_at, sales_conversion_pct`;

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

export { campaignMonths, parseBudget } from "@/lib/budget";
import { campaignMonths, parseBudget } from "@/lib/budget";
void campaignMonths; void parseBudget;

/** The campaign a request works on: ?c=<id> when given, else the brand's newest. 404 when the brand has none. */
export async function activeCampaign(tenantId: string, id?: string | null): Promise<Campaign> {
  if (id && /^[0-9a-f-]{36}$/i.test(id)) return getCampaign(tenantId, id);
  const c = await latestCampaign(tenantId);
  if (!c) throw notFound("Campaign brief");
  return c;
}
