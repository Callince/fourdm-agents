import { z } from "zod";
import { body, conflict, query, tenantRoute } from "@/server/http";
import { tx } from "@/server/db";
import { activeCampaign } from "@/server/campaigns";
import { AGENT_META, AGENT_ORDER, inScope, type AgentKey } from "@/server/agents/types";
import { isBuilding, runningAgents, startBuild } from "@/server/agents/pipeline";
import { llmStatus, TASKS } from "@/server/llm";
import { connectionSummary } from "@/server/connect";
import { AGENT_SHARE, MAX_BUDGET, MIN_BUDGET, lastRunSpend } from "@/server/providers/budget";

type Run = { agent: AgentKey; status: string; started_at: string | null; finished_at: string | null; provider: string | null; model: string | null; mode: string | null; tokens_in: number; tokens_out: number; cost_usd: number | null; ms: number | null; error: string | null; log: { at: string; msg: string }[]; has_output: boolean };

export const GET = tenantRoute(async ({ auth, req }) => {
  const c = await activeCampaign(auth.tenantId, query(req).c);
  const [runs, counts, llm, connections] = await Promise.all([
    tx([auth.tenantId], (q) => q.q<Run>(
      `select agent, status, started_at, finished_at, provider, model, mode, tokens_in, tokens_out, cost_usd, ms, error, log, (output is not null) has_output from agent_runs where campaign_id = $1`, [c.id])),
    tx([auth.tenantId], (q) => q.one<{ ga4: number; gsc: number; docs: number; items: number; crawl: number; tracked: number }>(
      `select (select count(*)::int from ga4_rows where tenant_id = $1) ga4, (select count(*)::int from gsc_rows where tenant_id = $1) gsc,
              (select count(*)::int from documents where campaign_id = $2 and kind = 'brief') docs, (select count(*)::int from work_items where campaign_id = $2) items,
              (select count(*)::int from crawl_pages where campaign_id = $2 and is_own) crawl, (select count(*)::int from tracked_keywords where campaign_id = $2) tracked`, [auth.tenantId, c.id])),
    llmStatus(auth.tenantId),
    connectionSummary(auth.tenantId).catch(() => []),
  ]);
  const spend = await lastRunSpend(auth.tenantId, c.id).catch(() => null);
  const runState = (await tx([auth.tenantId], (q) => q.one<{ run_state: { state?: string; remaining?: string[]; at?: string; reason?: string } | null }>(`select run_state from campaigns where id = $1`, [c.id])))?.run_state ?? null;
  const by = new Map(runs.map((r) => [r.agent, r]));
  return {
    campaign: c, budget: { usd: c.dfs_budget_usd, min: MIN_BUDGET, max: MAX_BUDGET, shares: AGENT_SHARE }, spend, run_state: runState, building: isBuilding(c.id), running: runningAgents(c.id), llm, data: counts,
    connections: connections.map((x) => ({ key: x.key, label: x.label, status: x.status, route: x.route })),
    agents: AGENT_ORDER.map((k) => {
      const r = by.get(k);
      return { key: k, n: AGENT_ORDER.indexOf(k) + 1, in_scope: inScope(k, c), ...AGENT_META[k], house_route: { provider: TASKS[AGENT_META[k].task].provider, model: TASKS[AGENT_META[k].task].model }, status: r?.status ?? "idle", started_at: r?.started_at ?? null, finished_at: r?.finished_at ?? null,
        provider: r?.provider ?? null, model: r?.model ?? null, mode: r?.mode ?? null, tokens_in: r?.tokens_in ?? 0, tokens_out: r?.tokens_out ?? 0, cost_usd: r?.cost_usd ?? null, ms: r?.ms ?? null, error: r?.error ?? null,
        log: (r?.log ?? []).slice(-40), has_output: !!r?.has_output };
    }),
  };
});

/** Start the chain: everything, from one agent onwards, or a single agent. */
export const POST = tenantRoute(async ({ auth, req }) => {
  const input = await body(req, z.object({ campaignId: z.string().uuid(), from: z.enum(AGENT_ORDER as unknown as [AgentKey, ...AgentKey[]]).optional(), only: z.enum(AGENT_ORDER as unknown as [AgentKey, ...AgentKey[]]).optional() }));
  const c = await activeCampaign(auth.tenantId, input.campaignId);
  const r = await startBuild(auth.tenantId, c.id, { from: input.from, only: input.only });
  if (!r.started) throw conflict("The builder is already running for this campaign", "Wait for it to finish, then run again.");
  return r;
}, { min: "analyst" });
