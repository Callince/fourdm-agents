import { query, tenantRoute } from "@/server/http";
import { tx } from "@/server/db";
import { activeCampaign } from "@/server/campaigns";
import { listOutputs, textOf } from "@/server/agents/outputs";
import { isBuilding } from "@/server/agents/pipeline";
import { HUMAN_PASS, kindOf, SCORE_PARTS, SIMILARITY_LIMIT } from "@/lib/content";

/** Every output of the brief with its text, gate, grammar and scores, plus the set-level summary. */
export const GET = tenantRoute(async ({ auth, req }) => {
  const c = await activeCampaign(auth.tenantId, query(req).c);
  const [outs, score] = await Promise.all([
    listOutputs(auth.tenantId, c.id),
    tx([auth.tenantId], (q) => q.one<{ output: Record<string, unknown> | null; finished_at: string | null; status: string }>(`select output, finished_at, status from agent_runs where campaign_id = $1 and agent = 'score'`, [c.id])),
  ]);
  const k = kindOf(c.content_kind);
  const scored = outs.filter((o) => o.scores);
  const overall = scored.map((o) => Number((o.scores as { overall?: number }).overall)).filter((x) => isFinite(x));
  const human = outs.map((o) => Number((o.gate as { score?: number } | null)?.score)).filter((x) => isFinite(x));
  const avg = (v: number[]) => (v.length ? v.reduce((s, x) => s + x, 0) / v.length : null);
  return {
    campaign: { id: c.id, brand: c.brand, content_kind: c.content_kind, outputs_count: c.outputs_count, word_count: c.content_spec?.word_count ?? k.defaultWords, status: c.status },
    kind: { key: k.key, label: k.label, unit: k.unit, seo: k.seo }, building: isBuilding(c.id),
    thresholds: { human: HUMAN_PASS, similarity: SIMILARITY_LIMIT }, parts: SCORE_PARTS,
    summary: { expected: c.outputs_count, written: outs.length, scored: scored.length, passed: scored.filter((o) => (o.scores as { pass?: boolean }).pass).length, average: avg(overall), human_average: avg(human), words: outs.reduce((s, o) => s + o.words, 0), scored_at: score?.status === "done" ? score.finished_at : null },
    similarity: (score?.output as { similarity?: unknown } | null)?.similarity ?? null,
    outputs: outs.map((o) => ({ ...o, text: textOf(o), has_draft: !!o.draft_md, has_human: !!o.human_md, has_final: !!o.final_md })),
  };
});
