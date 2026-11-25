import { z } from "zod";
import { tenantRoute, body } from "@/server/http";
import { tx } from "@/server/db";
import { audit } from "@/server/audit";
import { MAX_BATCH, csvRowId, ingestOutcomes } from "@/server/outcomes/match";

/**
 * POST /api/outcomes/import — CSV rows (parsed in the browser, columns already mapped to the webhook
 * field names). { rows: [...≤500], dryRun?: true, filename? } → same { summary, results } as the webhook.
 * dryRun validates and matches without writing (the preview). Rows without external_id get a
 * deterministic one from their content, so re-importing the same file is a no-op.
 */
const Import = z.object({
  rows: z.array(z.record(z.string(), z.unknown())).min(1, "No rows").max(MAX_BATCH, `At most ${MAX_BATCH} rows per request`),
  dryRun: z.boolean().optional(),
  filename: z.string().max(200).optional(),
});

export const POST = tenantRoute(async ({ auth, req }) => {
  const input = await body(req, Import);
  const rows = input.rows.map((r) => ({ ...r, external_id: r.external_id != null && String(r.external_id).trim() ? r.external_id : csvRowId(r) }));
  const out = await ingestOutcomes(auth.tenantId, rows, { source: "csv", actor: `csv:${auth.email}`, dryRun: !!input.dryRun });
  if (!input.dryRun) await tx([auth.tenantId], (q) => audit(q, auth, auth.tenantId, "outcomes.csv_import", input.filename ?? "csv", out.summary));
  return out;
}, { allow: ["dealer_ops", "analyst"] });
