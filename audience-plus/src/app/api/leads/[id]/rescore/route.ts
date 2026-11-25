import { tenantRoute, notFound } from "@/server/http";
import { tx } from "@/server/db";
import { scoreLead } from "@/server/leads/qualify";

type P = { id: string };

/** Re-score with the model (lead_scoring task). Without a key it falls back to rules and says so. */
export const POST = tenantRoute<P>(async ({ auth, params }) => {
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(params.id)) throw notFound("Lead");
  const exists = await tx([auth.tenantId], (q) => q.one(`select 1 from leads where tenant_id = $1 and id = $2`, [auth.tenantId, params.id]));
  if (!exists) throw notFound("Lead");
  const r = await scoreLead(auth.tenantId, params.id, { allowLLM: true });
  return {
    ...r,
    narratedBy: r.scoredBy === "rules" ? "rules" : "model",
    message: r.llmError
      ? `The model call failed: ${r.llmError}. Kept the rule-based score.`
      : r.llmNote
        ? `Rule-based score — ${r.llmNote}`
        : "Re-scored with AI.",
  };
}, { allow: ["dealer_ops", "analyst"] });
