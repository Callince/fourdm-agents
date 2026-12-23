import { z } from "zod";
import { body, conflict, query, tenantRoute } from "@/server/http";
import { tx } from "@/server/db";
import { activeCampaign } from "@/server/campaigns";
import { AGENT_META, AGENT_ORDER, inScope, type AgentKey } from "@/server/agents/types";
import { isBuilding, runningAgents, startBuild } from "@/server/agents/pipeline";
import { llmStatus, serviceKey, TASKS } from "@/server/llm";
import { AGENT_SHARE, MAX_BUDGET, MIN_BUDGET, lastRunSpend } from "@/server/providers/budget";
import { algoState } from "@/server/algo";
import { networkState } from "@/server/awake";
import { firstPartyData, pullState, PULL_FRESH_MS } from "@/server/connect";

type Run = { agent: AgentKey; status: string; started_at: string | null; finished_at: string | null; provider: string | null; model: string | null; mode: string | null; tokens_in: number; tokens_out: number; cost_usd: number | null; ms: number | null; error: string | null; log: { at: string; msg: string }[]; has_output: boolean };

export const GET = tenantRoute(async ({ auth, req }) => {
  const c = await activeCampaign(auth.tenantId, query(req).c);
  const [runs, docs, llm, apify, dfs, spend, rs, algo, fp] = await Promise.all([
    tx([auth.tenantId], (q) => q.q<Run>(`select agent, status, started_at, finished_at, provider, model, mode, tokens_in, tokens_out, cost_usd, ms, error, log, (output is not null) has_output from agent_runs where campaign_id = $1`, [c.id])),
    tx([auth.tenantId], (q) => q.one<{ n: number }>(`select count(*)::int n from documents where campaign_id = $1 and kind = 'brief'`, [c.id])),
    llmStatus(auth.tenantId), serviceKey(auth.tenantId, "apify").catch(() => null), serviceKey(auth.tenantId, "dataforseo").catch(() => null),
    lastRunSpend(auth.tenantId, c.id).catch(() => null),
    tx([auth.tenantId], (q) => q.one<{ run_state: { state?: string; remaining?: string[]; at?: string; reason?: string } | null }>(`select run_state from campaigns where id = $1`, [c.id])),
    algoState().catch(() => null),
    firstPartyData(auth.tenantId),
  ]);
  const by = new Map(runs.map((r) => [r.agent, r]));
  return {
    campaign: c, budget: { usd: c.dfs_budget_usd, min: MIN_BUDGET, max: MAX_BUDGET, shares: AGENT_SHARE }, spend, run_state: rs?.run_state ?? null, building: isBuilding(c.id), running: runningAgents(c.id), llm,
    tools: { apify: !!apify, dataforseo: !!dfs, off: process.env.SB_PROVIDERS === "off" }, docs: docs?.n ?? 0, algo, network: networkState(),
    first_party: { sources: fp.summaries.map((s) => ({ label: s.label, pulled_at: s.pulled_at })), gaps: fp.gaps, pulling: pullState(auth.tenantId).running, fresh_hours: PULL_FRESH_MS / 3600e3 },
    agents: AGENT_ORDER.map((k) => {
      const r = by.get(k);
      return { key: k, n: AGENT_ORDER.indexOf(k) + 1, in_scope: inScope(k, c), ...AGENT_META[k], house_route: { provider: TASKS[AGENT_META[k].task].provider, model: TASKS[AGENT_META[k].task].model }, status: r?.status ?? "idle", started_at: r?.started_at ?? null, finished_at: r?.finished_at ?? null,
        provider: r?.provider ?? null, model: r?.model ?? null, mode: r?.mode ?? null, tokens_in: r?.tokens_in ?? 0, tokens_out: r?.tokens_out ?? 0, cost_usd: r?.cost_usd ?? null, ms: r?.ms ?? null, error: r?.error ?? null,
        log: (r?.log ?? []).slice(-60), has_output: !!r?.has_output };
    }),
  };
});

/** Start the network: everything, from one agent onwards, or a single agent. */
export const POST = tenantRoute(async ({ auth, req }) => {
  const input = await body(req, z.object({ campaignId: z.string().uuid(), from: z.enum(AGENT_ORDER as unknown as [AgentKey, ...AgentKey[]]).optional(), only: z.enum(AGENT_ORDER as unknown as [AgentKey, ...AgentKey[]]).optional() }));
  const c = await activeCampaign(auth.tenantId, input.campaignId);
  const r = await startBuild(auth.tenantId, c.id, { from: input.from, only: input.only });
  if (!r.started) throw conflict("The builder is already running for this brief", "Wait for it to finish, then run again.");
  return r;
}, { min: "analyst" });
