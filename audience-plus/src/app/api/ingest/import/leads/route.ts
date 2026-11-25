import { z } from "zod";
import { tenantRoute, body } from "@/server/http";
import { tx } from "@/server/db";
import { audit } from "@/server/audit";
import { MAX_ROWS, importLeads, previewLeads } from "@/server/ingest/notag/leads-import";

/**
 * POST /api/ingest/import/leads — leads CSV import.
 *
 * Every row goes through the same intake as a web form, so it is scored, deduped and routed to a
 * dealer identically. Historical rows are backdated and have their SLA clock cleared (see
 * leads-import.ts) but are still assigned — the import UI warns about that before upload.
 */
const Import = z.object({
  rows: z.array(z.record(z.string(), z.unknown())).min(1, "No rows").max(MAX_ROWS, `At most ${MAX_ROWS} rows per import`),
  mapped: z.array(z.string().max(40)).default([]),
  lawfulBasis: z.enum(["consent", "legitimate_use"]),
  consentSource: z.string().min(3, "Say where these people were told what is collected").max(200),
  dryRun: z.boolean().optional(),
  filename: z.string().max(200).optional(),
});

export const POST = tenantRoute(async ({ auth, req }) => {
  const input = await body(req, Import);
  if (input.dryRun) return previewLeads(input.rows);

  const out = await importLeads(auth.tenantId, input.rows, {
    mapped: input.mapped,
    lawfulBasis: input.lawfulBasis,
    consentSource: input.consentSource,
    filename: input.filename,
    actor: `csv:${auth.email}`,
  });
  await tx([auth.tenantId], (q) =>
    audit(q, auth, auth.tenantId, "ingest.leads_import", input.filename ?? "csv", {
      ...out.summary, lawfulBasis: input.lawfulBasis, consentSource: input.consentSource,
    }),
  );
  return out;
}, { allow: ["dealer_ops", "analyst"] });
