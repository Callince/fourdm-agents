import { notFound, query, tenantRoute } from "@/server/http";
import { tx } from "@/server/db";
import { activeCampaign } from "@/server/campaigns";
import { AGENT_META, AGENT_ORDER, type AgentKey } from "@/server/agents/types";
import { fillCells, getCells } from "@/server/cells";

/** One stage's result. `markdown` arrives with every {{cell_id}} already swapped for its registered display string. */
export const GET = tenantRoute<{ agent: string }>(async ({ auth, req, params }) => {
  if (!AGENT_ORDER.includes(params.agent as AgentKey)) throw notFound("Stage");
  const c = await activeCampaign(auth.tenantId, query(req).c);
  const r = await tx([auth.tenantId], (q) => q.one<{ markdown: string | null } & Record<string, unknown>>(
    `select agent, status, output, markdown, mode, model, provider, finished_at, error, gate from agent_runs where campaign_id = $1 and agent = $2`, [c.id, params.agent]));
  if (!r) return { agent: params.agent, status: "idle", output: null, markdown: null, cells: {} };
  const all = await getCells(auth.tenantId, c.id);
  const map = new Map(all.map((x) => [x.cell_id, x]));
  const filled = r.markdown ? fillCells(r.markdown, map) : { text: null, missing: [] as string[] };
  // The stage's own cells (and any it referenced) for views that print a figure from `output` text.
  const code = AGENT_META[params.agent as AgentKey].code;
  const cells = Object.fromEntries(all.filter((x) => x.stage === code).map((x) => [x.cell_id, { display: x.display, label: x.label, basis: x.basis, low: x.low, high: x.high, source: x.source }]));
  return { ...r, markdown: filled.text, markdown_raw: r.markdown, missing_cells: filled.missing, cells };
});
