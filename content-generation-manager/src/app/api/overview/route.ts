import { authed } from "@/server/http";
import { tx, sysOne } from "@/server/db";
import { listCampaigns } from "@/server/campaigns";
import { isBuilding } from "@/server/agents/pipeline";
import { connectionSummary } from "@/server/connect";
import { llmStatus } from "@/server/llm";
import { AGENT_ORDER, inScope } from "@/server/agents/types";
import { listDocuments } from "@/server/documents";
import { kindOf } from "@/lib/content";

export const GET = authed(async ({ auth }) => {
  // A new workspace has no brand yet: an empty overview that points at the brief, not an error.
  if (!auth.tenantId)
    return { brand: null, llm: { off: process.env.CGM_LLM === "off", openrouter: false, anthropic: false }, data: { ga4: 0, gsc: 0 }, connections: { ready: 0, total: 0, list: [] }, campaigns: [], agents_total: AGENT_ORDER.length };
  const t = auth.tenantId;
  const [campaigns, runs, outs, counts, connections, llm, tenant] = await Promise.all([
    listCampaigns(t),
    tx([t], (q) => q.q<{ campaign_id: string; done: number; failed: number; cost: number | null }>(
      `select campaign_id, count(*) filter (where status = 'done')::int done, count(*) filter (where status = 'error')::int failed, sum(cost_usd)::float8 cost from agent_runs where tenant_id = $1 group by campaign_id`, [t])),
    tx([t], (q) => q.q<{ campaign_id: string; written: number; scored: number; passed: number; avg: number | null; human: number | null; words: number }>(
      `select campaign_id, count(*)::int written, count(*) filter (where scores is not null)::int scored, count(*) filter (where (scores->>'pass')::boolean)::int passed,
              avg((scores->>'overall')::float8)::float8 avg, avg((gate->>'score')::float8)::float8 human, coalesce(sum(words), 0)::int words from content_outputs where tenant_id = $1 group by campaign_id`, [t])),
    tx([t], (q) => q.one<{ ga4: number; gsc: number }>(`select (select count(*)::int from ga4_pages where tenant_id = $1) ga4, (select count(*)::int from gsc_rows where tenant_id = $1) gsc`, [t])),
    connectionSummary(t).catch(() => []),
    llmStatus(t),
    sysOne<{ name: string; is_demo: boolean }>(`select name, is_demo from tenants where id = $1`, [t]),
  ]);
  const byRun = new Map(runs.map((r) => [r.campaign_id, r])), byOut = new Map(outs.map((r) => [r.campaign_id, r]));
  const docs = campaigns[0] ? await listDocuments(t, campaigns[0].id).catch(() => []) : [];
  return {
    brand: tenant, llm, data: counts, agents_total: AGENT_ORDER.length,
    connections: { ready: connections.filter((c) => c.status === "ready").length, total: connections.length, list: connections.map((c) => ({ key: c.key, label: c.label, status: c.status })) },
    documents: docs,
    campaigns: campaigns.map((c) => {
      const k = kindOf(c.content_kind), r = byRun.get(c.id), o = byOut.get(c.id);
      return { ...c, kind_label: k.label, unit: k.unit, building: isBuilding(c.id), agents_in_scope: AGENT_ORDER.filter((a) => inScope(a, c)).length, agents_done: r?.done ?? 0, agents_failed: r?.failed ?? 0, cost_usd: r?.cost ?? null,
        written: o?.written ?? 0, scored: o?.scored ?? 0, passed: o?.passed ?? 0, average_score: o?.avg ?? null, human_score: o?.human ?? null, words: o?.words ?? 0 };
    }),
  };
});
