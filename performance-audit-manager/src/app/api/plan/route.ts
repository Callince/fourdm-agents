import { query, tenantRoute } from "@/server/http";
import { tx } from "@/server/db";
import { activeCampaign, currencyOf } from "@/server/campaigns";
import { fillCells, getCells } from "@/server/cells";
import { isBuilding } from "@/server/agents/pipeline";
import { AGENT_META, type Gate } from "@/server/agents/types";
import { listExports } from "@/server/report";

type Row = { agent: "strategy" | "report" | "forensics"; status: string; output: Record<string, unknown> | null; mode: string | null; gate: Gate | null; error: string | null; finished_at: string | null; model: string | null };

/** Fill {{cell}} tokens in every string of a stage output, so the page prints registered figures only. */
function fillDeep<T>(v: T, map: Map<string, { display: string }>): T {
  if (typeof v === "string") return (v.includes("{{") ? fillCells(v, map).text : v) as T;
  if (Array.isArray(v)) return v.map((x) => fillDeep(x, map)) as T;
  if (v && typeof v === "object") return Object.fromEntries(Object.entries(v as Record<string, unknown>).map(([k, x]) => [k, k === "cells" || k === "cell" || k === "cell_id" || k === "evidence_cells" ? x : fillDeep(x, map)])) as T;
  return v;
}

/** The next-campaign plan (S9), the report's QA result (S10) and the files. Reads stored results only. */
export const GET = tenantRoute(async ({ auth, req }) => {
  const c = await activeCampaign(auth.tenantId, query(req).c);
  const [rows, cells, files] = await Promise.all([
    tx([auth.tenantId], (q) => q.q<Row>(`select agent, status, output, mode, gate, error, finished_at, model from agent_runs where campaign_id = $1 and agent in ('strategy','report','forensics')`, [c.id])),
    getCells(auth.tenantId, c.id),
    listExports(auth.tenantId, c.id),
  ]);
  const map = new Map(cells.map((k) => [k.cell_id, { display: k.display }]));
  const s9 = rows.find((r) => r.agent === "strategy"), s10 = rows.find((r) => r.agent === "report");
  const out9 = s9?.status === "done" && s9.output && !s9.output.stub ? s9.output : null;
  const out10 = s10?.output && !s10.output.stub ? s10.output : null;
  const stage = (r: Row | undefined, key: "strategy" | "report") => ({ key, code: AGENT_META[key].code, label: AGENT_META[key].label, status: r?.status ?? "not_run", mode: r?.mode ?? null, model: r?.model ?? null, gate: r?.gate ?? null, error: r?.error ?? null, finished_at: r?.finished_at ?? null });
  return {
    campaign: { id: c.id, name: c.name, brand: c.brand, currency: currencyOf(c), is_demo: c.is_demo, objective_type: c.objective_type, start_date: c.start_date, end_date: c.end_date, next_campaign: c.next_campaign },
    building: isBuilding(c.id), stages: { strategy: stage(s9, "strategy"), report: stage(s10, "report") },
    plan: out9 ? fillDeep(out9, map) : null,
    displays: Object.fromEntries(cells.filter((k) => k.stage === "S9" || k.stage === "S10").map((k) => [k.cell_id, { display: k.display, basis: k.basis, low: k.low, high: k.high, value: k.value, label: k.label }])),
    report: out10 ? { qa: out10.qa ?? null, summary: out10.summary_parts ?? null, sections: (Array.isArray(out10.sections) ? out10.sections : []).map((s) => ({ id: (s as { id: string }).id, title: (s as { title: string }).title })), overridden_gates: out10.overridden_gates ?? [], stale_rules: out10.stale_rules ?? [], sources: out10.sources ?? [], glance: out10.glance ?? [] } : null,
    files,
  };
});
