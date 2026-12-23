import { query, tenantRoute } from "@/server/http";
import { tx } from "@/server/db";
import { activeCampaign, currencyOf } from "@/server/campaigns";
import { getCells } from "@/server/cells";
import { isBuilding } from "@/server/agents/pipeline";

/** The Competitors page: the S8 result (with its registered figures), what S3 procured, and whether modelled figures may be shown. */
export const GET = tenantRoute(async ({ auth, req }) => {
  const c = await activeCampaign(auth.tenantId, query(req).c);
  const runs = await tx([auth.tenantId], (q) => q.q<{ agent: string; status: string; output: Record<string, unknown> | null; mode: string | null; gate: Record<string, unknown> | null; finished_at: string | null; error: string | null }>(
    `select agent, status, output, mode, gate, finished_at, error from agent_runs where campaign_id = $1 and agent in ('market','competitors')`, [c.id]));
  const s8 = runs.find((r) => r.agent === "competitors") ?? null, s3 = runs.find((r) => r.agent === "market") ?? null;
  const cells = Object.fromEntries((await getCells(auth.tenantId, c.id, "S8")).map((x) => [x.cell_id, { display: x.display, basis: x.basis, low: x.low, high: x.high, label: x.label }]));
  return {
    campaign: { id: c.id, name: c.name, brand: c.brand, category: c.category, is_demo: c.is_demo, modelled_ok: c.modelled_ok, depth: c.depth, currency: currencyOf(c), competitors_named: c.competitors.length },
    running: isBuilding(c.id),
    competitors: s8 ? { status: s8.status, mode: s8.mode, finished_at: s8.finished_at, error: s8.error, gate: s8.gate, output: s8.status === "done" || s8.output ? s8.output : null } : null,
    market: s3 ? { status: s3.status, finished_at: s3.finished_at, error: s3.error, gate: s3.gate, output: s3.output } : null,
    cells,
  };
});
