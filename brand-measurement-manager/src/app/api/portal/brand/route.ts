import { publicRoute } from "@/server/http";
import { brandOf, requireClient } from "@/server/portal";
import { latestCampaign } from "@/server/campaigns";
import { listExports } from "@/server/exports";
import { scopeOf, type Scope } from "@/server/measure/period";
import { groups } from "@/app/api/measure/overview/route";

/**
 * One ticked brand for the portal: its newest brief, the overview's headline figures for the brief's period (or
 * ?from&to), and the finished report files. Read-only; the same figures the agency sees on its Overview.
 */
export const GET = publicRoute(async ({ req }) => {
  const brand = brandOf(await requireClient(), req.nextUrl.searchParams.get("id"));
  let s: Scope | null = null;
  try { s = await scopeOf(brand.id, req); } catch { /* no brief yet, or a brief with no dates */ }
  const c = s?.campaign ?? (await latestCampaign(brand.id));
  if (!c) return { brand, brief: null, period: null, compare: null, groups: [], reports: [] };
  const files = await listExports(brand.id, c.id);
  return {
    brand,
    brief: { name: c.name, start_date: c.start_date, end_date: c.end_date, currency: (c as { currency?: string }).currency ?? "INR" },
    period: s?.period ?? null, compare: s?.compare ?? null,
    groups: s ? await groups(s) : [],
    reports: files.filter((f) => (f.qa as { report?: boolean } | null)?.report === true)
      .map((f) => ({ id: f.id, kind: f.kind, filename: f.filename, size: Number(f.size), created_at: f.created_at })),
  };
});
