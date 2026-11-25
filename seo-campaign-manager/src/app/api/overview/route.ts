import { authed } from "@/server/http";
import { tx, sysOne } from "@/server/db";
import { listCampaigns } from "@/server/campaigns";
import { isBuilding } from "@/server/agents/pipeline";
import { demoSeedStatus } from "@/server/demo";
import { connectionSummary } from "@/server/connect";
import { llmStatus } from "@/server/llm";
import { AGENT_ORDER } from "@/server/agents/types";

export const GET = authed(async ({ auth }) => {
  // A new workspace has no brand yet: an empty overview that points at the brief, not an error.
  if (!auth.tenantId)
    return { brand: null, llm: { off: process.env.SCM_LLM === "off", openrouter: false, anthropic: false }, demo: demoSeedStatus(auth.agencyId),
      data: { ga4: 0, gsc: 0, crawl: 0, tracked: 0, snap: null, alerts: 0 }, connections: { ready: 0, total: 0, list: [] }, campaigns: [] };
  const t = auth.tenantId;
  const [campaigns, runs, counts, connections, llm, tenant] = await Promise.all([
    listCampaigns(t),
    tx([t], (q) => q.q<{ campaign_id: string; done: number; failed: number; skipped: number; cost: number | null; items: number; items_done: number; tracked: number }>(
      `select c.id campaign_id, count(*) filter (where r.status = 'done')::int done, count(*) filter (where r.status = 'error')::int failed, count(*) filter (where r.status = 'skipped')::int skipped, sum(r.cost_usd)::float cost,
              (select count(*)::int from work_items p where p.campaign_id = c.id and p.fits_capacity) items, (select count(*)::int from work_items p where p.campaign_id = c.id and p.status = 'done') items_done,
              (select count(*)::int from tracked_keywords k where k.campaign_id = c.id) tracked
         from campaigns c left join agent_runs r on r.campaign_id = c.id where c.tenant_id = $1 group by c.id`, [t])),
    tx([t], (q) => q.one<{ ga4: number; gsc: number; crawl: number; tracked: number; snap: string | null; alerts: number }>(
      `select (select count(*)::int from ga4_rows where tenant_id = $1) ga4, (select count(*)::int from gsc_rows where tenant_id = $1) gsc,
              (select count(*)::int from crawl_pages where tenant_id = $1 and is_own) crawl, (select count(*)::int from tracked_keywords where tenant_id = $1) tracked,
              (select max(at) from tracking_snapshots where tenant_id = $1) snap, (select count(*)::int from alerts where tenant_id = $1 and resolved_at is null) alerts`, [t])),
    connectionSummary(t).catch(() => []),
    llmStatus(t),
    sysOne<{ name: string; is_demo: boolean }>(`select name, is_demo from tenants where id = $1`, [t]),
  ]);
  const by = new Map(runs.map((r) => [r.campaign_id, r]));
  return {
    brand: tenant, llm, demo: demoSeedStatus(auth.agencyId), data: counts, agents_total: AGENT_ORDER.length,
    connections: { ready: connections.filter((c) => c.status === "ready").length, total: connections.length, list: connections.map((c) => ({ key: c.key, label: c.label, status: c.status })) },
    campaigns: campaigns.map((c) => ({ id: c.id, name: c.name, status: c.status, start_date: c.start_date, end_date: c.end_date, scope: c.scope.length, competitors: c.competitors.length, objective: c.objective, is_demo: c.is_demo,
      building: isBuilding(c.id), agents_done: by.get(c.id)?.done ?? 0, agents_failed: by.get(c.id)?.failed ?? 0, agents_skipped: by.get(c.id)?.skipped ?? 0, cost_usd: by.get(c.id)?.cost ?? null,
      plan_items: by.get(c.id)?.items ?? 0, plan_done: by.get(c.id)?.items_done ?? 0, tracked: by.get(c.id)?.tracked ?? 0 })),
  };
});
