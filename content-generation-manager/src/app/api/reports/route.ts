import { query, tenantRoute } from "@/server/http";
import { tx } from "@/server/db";
import { activeCampaign } from "@/server/campaigns";
import { reportSections } from "@/server/downloads";
import { listOutputs } from "@/server/agents/outputs";
import { AGENT_META, AGENT_ORDER, inScope, type AgentKey } from "@/server/agents/types";
import { HUMAN_PASS, kindOf, SCORE_PARTS } from "@/lib/content";

/** The report: the brief, every agent's findings, the outputs' scores and what the run cost. */
export const GET = tenantRoute(async ({ auth, req }) => {
  const c = await activeCampaign(auth.tenantId, query(req).c);
  const [sections, outs, runs] = await Promise.all([
    reportSections(auth.tenantId, c),
    listOutputs(auth.tenantId, c.id),
    tx([auth.tenantId], (q) => q.q<{ agent: AgentKey; status: string; mode: string | null; model: string | null; provider: string | null; tokens_in: number; tokens_out: number; cost_usd: number | null; ms: number | null; finished_at: string | null; error: string | null }>(
      `select agent, status, mode, model, provider, tokens_in, tokens_out, cost_usd::float8 cost_usd, ms, finished_at, error from agent_runs where campaign_id = $1`, [c.id])),
  ]);
  const by = new Map(runs.map((r) => [r.agent, r]));
  const k = kindOf(c.content_kind);
  const part = (key: string) => {
    const v = outs.map((o) => (o.scores as { parts?: Record<string, number | null> } | null)?.parts?.[key]).filter((x): x is number => typeof x === "number");
    return v.length ? v.reduce((s, x) => s + x, 0) / v.length : null;
  };
  const done = runs.filter((r) => r.status === "done");
  return {
    campaign: { id: c.id, brand: c.brand, category: c.category, content_kind: c.content_kind, kind_label: k.label, unit: k.unit, outputs_count: c.outputs_count, objective: c.objective, status: c.status, updated_at: c.updated_at },
    sections,
    agents: AGENT_ORDER.map((a) => ({ key: a, label: AGENT_META[a].label, group: AGENT_META[a].group, in_scope: inScope(a, c), status: by.get(a)?.status ?? "idle", mode: by.get(a)?.mode ?? null, model: by.get(a)?.model ?? null, provider: by.get(a)?.provider ?? null,
      tokens_in: by.get(a)?.tokens_in ?? 0, tokens_out: by.get(a)?.tokens_out ?? 0, cost_usd: by.get(a)?.cost_usd ?? null, ms: by.get(a)?.ms ?? null, finished_at: by.get(a)?.finished_at ?? null, error: by.get(a)?.error ?? null })),
    totals: { cost_usd: done.some((r) => r.cost_usd != null) ? done.reduce((s, r) => s + (r.cost_usd ?? 0), 0) : null, tokens_in: done.reduce((s, r) => s + r.tokens_in, 0), tokens_out: done.reduce((s, r) => s + r.tokens_out, 0), ms: done.reduce((s, r) => s + (r.ms ?? 0), 0) },
    scores: { threshold: HUMAN_PASS, parts: SCORE_PARTS.map((p) => ({ key: p.key, label: p.label, weight: p.weight, average: part(p.key) })) },
    outputs: outs.map((o) => { const s = (o.scores ?? {}) as { overall?: number; pass?: boolean; parts?: Record<string, number | null>; fail_reasons?: string[] }; const g = (o.gate ?? {}) as { score?: number; first_score?: number };
      return { idx: o.idx, label: o.label, title: o.title, words: o.words, stage: o.stage, overall: s.overall ?? null, pass: s.pass ?? null, parts: s.parts ?? null, fail_reasons: s.fail_reasons ?? [], human_before: g.first_score ?? null, human_after: g.score ?? null,
        rounds: o.gate_history.length, grammar_fixed: (o.grammar as { fixed?: number } | null)?.fixed ?? null, grammar_left: (o.grammar as { remaining_count?: number } | null)?.remaining_count ?? null, platform: o.meta.platform ?? null, scheduled_date: o.meta.scheduled_date ?? null }; }),
  };
});
