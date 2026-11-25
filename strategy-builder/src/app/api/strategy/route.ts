import { query, tenantRoute } from "@/server/http";
import { activeCampaign } from "@/server/campaigns";
import { AGENT_META, AGENT_ORDER, inScope } from "@/server/agents/types";
import { agentDocs, allActions, REPORTS } from "@/server/reports";

/** The finished strategy: every document, the combined action plan and what can be downloaded. */
export const GET = tenantRoute(async ({ auth, req }) => {
  const c = await activeCampaign(auth.tenantId, query(req).c);
  const rows = await agentDocs(auth.tenantId, c.id);
  const by = new Map(rows.map((r) => [r.agent, r]));
  const done = rows.filter((r) => r.status === "done");
  return {
    campaign: c,
    docs: AGENT_ORDER.map((k) => { const r = by.get(k); return { key: k, label: AGENT_META[k].label, group: AGENT_META[k].group, in_scope: inScope(k, c), status: r?.status ?? "idle", mode: r?.mode ?? null, model: r?.model ?? null, finished_at: r?.finished_at ?? null,
      words: r?.markdown ? (r.markdown.match(/\S+/g) ?? []).length : 0, markdown: r?.status === "done" ? r.markdown : null, display: r?.status === "done" ? r.output?.display ?? null : null, missing: r?.output?.missing ?? [] }; }),
    actions: allActions(done),
    totals: { cost_usd: rows.reduce((s, r) => s + (r.cost_usd ?? 0), 0), ms: rows.reduce((s, r) => s + (r.ms ?? 0), 0), done: done.length },
    reports: Object.entries(REPORTS).map(([key, d]) => ({ key, label: d.label, what: d.what, ready: d.scope === "overall" ? done.some((r) => r.agent === "overall" && r.mode === "llm") : done.length > 0 })),
  };
});
