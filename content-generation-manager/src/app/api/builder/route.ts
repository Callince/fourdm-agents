import { z } from "zod";
import { body, conflict, query, tenantRoute } from "@/server/http";
import { tx } from "@/server/db";
import { activeCampaign } from "@/server/campaigns";
import { AGENT_META, AGENT_ORDER, inScope, type AgentKey } from "@/server/agents/types";
import { isBuilding, runningAgents, startBuild } from "@/server/agents/pipeline";
import { llmStatus, TASKS } from "@/server/llm";
import { connectionSummary } from "@/server/connect";
import { kindOf } from "@/lib/content";

type Run = { agent: AgentKey; status: string; started_at: string | null; finished_at: string | null; provider: string | null; model: string | null; mode: string | null; tokens_in: number; tokens_out: number; cost_usd: number | null; ms: number | null; error: string | null; log: { at: string; msg: string }[]; has_output: boolean };

export const GET = tenantRoute(async ({ auth, req }) => {
  const c = await activeCampaign(auth.tenantId, query(req).c);
  const [runs, counts, llm, connections, st] = await Promise.all([
    tx([auth.tenantId], (q) => q.q<Run>(
      `select agent, status, started_at, finished_at, provider, model, mode, tokens_in, tokens_out, cost_usd::float8 cost_usd, ms, error, log, (output is not null) has_output from agent_runs where campaign_id = $1`, [c.id])),
    tx([auth.tenantId], (q) => q.one<{ ga4: number; gsc: number; docs: number; keyword_files: number; outputs: number; passed: number }>(
      `select (select count(*)::int from ga4_pages where tenant_id = $1) ga4, (select count(*)::int from gsc_rows where tenant_id = $1) gsc,
              (select count(*)::int from documents where campaign_id = $2 and kind in ('brief','brand')) docs, (select count(*)::int from documents where campaign_id = $2 and kind = 'keywords') keyword_files,
              (select count(*)::int from content_outputs where campaign_id = $2) outputs, (select count(*)::int from content_outputs where campaign_id = $2 and (scores->>'pass')::boolean) passed`, [auth.tenantId, c.id])),
    llmStatus(auth.tenantId),
    connectionSummary(auth.tenantId).catch(() => []),
    tx([auth.tenantId], (q) => q.one<{ run_state: { state?: string; remaining?: string[]; at?: string; reason?: string } | null }>(`select run_state from campaigns where id = $1`, [c.id])),
  ]);
  const by = new Map(runs.map((r) => [r.agent, r]));
  const k = kindOf(c.content_kind);
  return {
    campaign: c, kind: { key: k.key, label: k.label, unit: k.unit, writer: k.writer }, run_state: st?.run_state ?? null, building: isBuilding(c.id), running: runningAgents(c.id), llm, data: counts,
    connections: connections.map((x) => ({ key: x.key, label: x.label, status: x.status, route: x.route })),
    agents: AGENT_ORDER.map((key) => {
      const r = by.get(key);
      return { key, n: AGENT_ORDER.indexOf(key) + 1, in_scope: inScope(key, c), ...AGENT_META[key], house_route: { provider: TASKS[AGENT_META[key].task].provider, model: TASKS[AGENT_META[key].task].model }, status: r?.status ?? "idle", started_at: r?.started_at ?? null, finished_at: r?.finished_at ?? null,
        provider: r?.provider ?? null, model: r?.model ?? null, mode: r?.mode ?? null, tokens_in: r?.tokens_in ?? 0, tokens_out: r?.tokens_out ?? 0, cost_usd: r?.cost_usd ?? null, ms: r?.ms ?? null, error: r?.error ?? null,
        log: (r?.log ?? []).slice(-40), has_output: !!r?.has_output };
    }),
  };
});

/** Start the chain: everything, from one agent onwards, or a single agent. */
export const POST = tenantRoute(async ({ auth, req }) => {
  const input = await body(req, z.object({ campaignId: z.string().uuid(), from: z.enum(AGENT_ORDER as unknown as [AgentKey, ...AgentKey[]]).optional(), only: z.enum(AGENT_ORDER as unknown as [AgentKey, ...AgentKey[]]).optional(), fresh: z.boolean().optional() }));
  const c = await activeCampaign(auth.tenantId, input.campaignId);
  const r = await startBuild(auth.tenantId, c.id, { from: input.from, only: input.only, fresh: input.fresh });
  if (!r.started) throw conflict("The builder is already running for this brief", "Wait for it to finish, or stop it, then run again.");
  return r;
}, { min: "analyst" });
