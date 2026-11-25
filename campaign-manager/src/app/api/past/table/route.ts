import { tenantRoute, query } from "@/server/http";
import { activeCampaign } from "@/server/campaigns";
import { tx } from "@/server/db";

/**
 * The full "final table" of the past-campaign analysis: platform → medium → campaign → ad set → narrative with
 * spend, cost and outcomes, computed in SQL from the stored rows (zero denominators → null).
 * GET /api/past/table?c=<campaign>           → { rows, total_rows, currency }   (largest 2,000 lines by spend)
 * GET /api/past/table?c=<campaign>&format=csv → the whole table as a CSV download
 */
type Line = { platform: string; medium: string; campaign: string; adset: string; audience: string; narrative: string; spend: number; impressions: number; clicks: number; leads: number; cpm: number | null; cpc: number | null; ctr: number | null; cpl: number | null };

export const GET = tenantRoute(async ({ auth, req }) => {
  const { c, format } = query(req) as { c?: string; format?: string };
  const campaign = await activeCampaign(auth.tenantId, c);
  const csv = format === "csv";
  // Demo rows exist only for the demo brand; a real brand never sees them.
  const filter = campaign.is_demo ? "" : `and source <> 'demo'`;
  const rows = await tx([auth.tenantId], (q) => q.q<Line>(
    `select platform, medium, campaign, adset, max(audience) audience, narrative,
            round(sum(spend)::numeric, 2)::float8 spend, sum(impressions)::float8 impressions, sum(clicks)::float8 clicks, sum(leads)::float8 leads,
            round((sum(spend) * 1000 / nullif(sum(impressions), 0))::numeric, 2)::float8 cpm,
            round((sum(spend) / nullif(sum(clicks), 0))::numeric, 2)::float8 cpc,
            round((sum(clicks) / nullif(sum(impressions), 0))::numeric, 6)::float8 ctr,
            round((sum(spend) / nullif(sum(leads), 0))::numeric, 2)::float8 cpl
     from ad_rows where tenant_id = $1 ${filter} and date >= current_date - interval '24 months'
     group by platform, medium, campaign, adset, narrative order by sum(spend) desc ${csv ? "" : "limit 2000"}`, [auth.tenantId]));
  const currency = campaign.budget?.currency || "INR";
  if (!csv) {
    const total = await tx([auth.tenantId], (q) => q.one<{ n: number }>(
      `select count(*)::int n from (select 1 from ad_rows where tenant_id = $1 ${filter} and date >= current_date - interval '24 months' group by platform, medium, campaign, adset, narrative) t`, [auth.tenantId]));
    return { rows, total_rows: total?.n ?? rows.length, currency };
  }
  const cols: (keyof Line)[] = ["platform", "medium", "campaign", "adset", "audience", "narrative", "spend", "impressions", "clicks", "leads", "cpm", "cpc", "ctr", "cpl"];
  const cell = (v: unknown) => (v == null ? "" : typeof v === "number" ? String(v) : `"${String(v).replace(/"/g, '""')}"`);
  const text = [cols.join(","), ...rows.map((r) => cols.map((k) => cell(r[k])).join(","))].join("\r\n");
  return new Response("﻿" + text, {
    headers: { "content-type": "text/csv; charset=utf-8", "content-disposition": `attachment; filename="past-campaigns-final-table-${campaign.brand.replace(/[^a-z0-9]+/gi, "-").toLowerCase()}.csv"` },
  });
});
