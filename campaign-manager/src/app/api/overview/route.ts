import { authed } from "@/server/http";
import { tx, sysOne } from "@/server/db";
import { listCampaigns } from "@/server/campaigns";
import { isBuilding } from "@/server/agents/pipeline";
import { demoSeedStatus } from "@/server/demo";
import { connectionSummary } from "@/server/connect";
import { llmStatus } from "@/server/llm";

export const GET = authed(async ({ auth }) => {
  // A new workspace has no brand yet: an empty overview that points at the brief, not an error.
  if (!auth.tenantId)
    return { brand: null, llm: { off: process.env.PCM_LLM === "off", openrouter: false, anthropic: false }, demo: demoSeedStatus(auth.agencyId),
      data: { ads: 0, spend: null, ga4: 0, gsc: 0, model_status: null, model_acc: null, scored: 0, snap: null }, connections: { ready: 0, total: 0, list: [] }, campaigns: [] };
  const t = auth.tenantId;
  const [campaigns, runs, counts, connections, llm, tenant] = await Promise.all([
    listCampaigns(t),
    tx([t], (q) => q.q<{ campaign_id: string; done: number; failed: number; cost: number | null; items: number; total: number | null; leads: number | null }>(
      `select c.id campaign_id, count(*) filter (where r.status = 'done')::int done, count(*) filter (where r.status = 'error')::int failed, sum(r.cost_usd)::float cost,
              (select count(*)::int from plan_items p where p.campaign_id = c.id) items, (select sum(budget)::float from plan_items p where p.campaign_id = c.id) total,
              (select sum(est_leads)::float from plan_items p where p.campaign_id = c.id) leads
         from campaigns c left join agent_runs r on r.campaign_id = c.id where c.tenant_id = $1 group by c.id`, [t])),
    tx([t], (q) => q.one<{ ads: number; spend: number | null; ga4: number; gsc: number; model_status: string | null; model_acc: number | null; scored: number; snap: string | null }>(
      `select (select count(*)::int from ad_rows where tenant_id = $1) ads, (select sum(spend)::float from ad_rows where tenant_id = $1) spend,
              (select count(*)::int from ga4_rows where tenant_id = $1) ga4, (select count(*)::int from gsc_rows where tenant_id = $1) gsc,
              (select status from lead_models where tenant_id = $1 order by created_at desc limit 1) model_status,
              (select (metrics->>'accuracy')::float from lead_models where tenant_id = $1 and metrics is not null order by created_at desc limit 1) model_acc,
              (select count(*)::int from lead_scores where tenant_id = $1) scored,
              (select max(at) from funnel_snapshots where tenant_id = $1) snap`, [t])),
    connectionSummary(t).catch(() => []),
    llmStatus(t),
    sysOne<{ id: string; name: string; is_demo: boolean }>(`select id, name, is_demo from tenants where id = $1`, [t]),
  ]);
  const by = new Map(runs.map((r) => [r.campaign_id, r]));
  return {
    brand: tenant, llm, demo: demoSeedStatus(auth.agencyId), data: counts,
    connections: { ready: connections.filter((c) => c.status === "ready").length, total: connections.length, list: connections.map((c) => ({ key: c.key, label: c.label, status: c.status })) },
    campaigns: campaigns.map((c) => ({ id: c.id, name: c.name, status: c.status, start_date: c.start_date, end_date: c.end_date, budget: c.budget, mediums: c.mediums.length, objective: c.objective, is_demo: c.is_demo,
      building: isBuilding(c.id), agents_done: by.get(c.id)?.done ?? 0, agents_failed: by.get(c.id)?.failed ?? 0, cost_usd: by.get(c.id)?.cost ?? null, plan_items: by.get(c.id)?.items ?? 0, plan_total: by.get(c.id)?.total ?? null,
      ...(() => {
        // Overall plan CPL = whole plan budget ÷ projected leads; CPA divides by the leads that finally convert.
        const r = by.get(c.id), leads = r?.leads || null, total = r?.total || null, conv = c.sales_conversion_pct && c.sales_conversion_pct > 0 ? c.sales_conversion_pct : null;
        const sales = leads && conv ? (leads * conv) / 100 : null;
        return { plan_leads: leads, plan_cpl: leads && total ? total / leads : null, sales_conversion_pct: conv, plan_sales: sales, plan_cpa: sales && total ? total / sales : null };
      })() })),
  };
});
