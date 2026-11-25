import { z } from "zod";
import { tenantRoute, body } from "@/server/http";
import { tx } from "@/server/db";
import { audit } from "@/server/audit";
import { MAX_ROWS, importCustomers, previewCustomers } from "@/server/ingest/notag/customers";

/**
 * POST /api/ingest/import/customers — customer / contact CSV import.
 *
 * Rows arrive parsed and column-mapped by the browser (same shape as the outcome importer), so the
 * server validates field by field rather than guessing at a file. `dryRun` returns the preview
 * counts without writing anything.
 *
 * Two things are refused outright, because getting them wrong is a DPDP problem and not a UX one:
 *  - a mapping with no marketing-consent column (we will not import contacts whose consent we would
 *    then have to guess at), and
 *  - a batch with no declared lawful basis and no statement of where the notice was given.
 */
const Import = z.object({
  rows: z.array(z.record(z.string(), z.unknown())).min(1, "No rows").max(MAX_ROWS, `At most ${MAX_ROWS} rows per import`),
  /** the field names the user actually mapped — used to enforce the consent column */
  mapped: z.array(z.string().max(40)).default([]),
  lawfulBasis: z.enum(["consent", "legitimate_use"]),
  consentSource: z.string().min(3, "Say where these people were told what is collected").max(200),
  noticeVersion: z.number().int().min(0).max(100000).optional(),
  dryRun: z.boolean().optional(),
  filename: z.string().max(200).optional(),
});

export const POST = tenantRoute(async ({ auth, req }) => {
  const input = await body(req, Import);
  if (input.dryRun) return previewCustomers(input.rows);

  const out = await importCustomers(auth.tenantId, input.rows, {
    mapped: input.mapped,
    lawfulBasis: input.lawfulBasis,
    consentSource: input.consentSource,
    noticeVersion: input.noticeVersion,
    filename: input.filename,
    actor: `csv:${auth.email}`,
  });
  await tx([auth.tenantId], (q) =>
    audit(q, auth, auth.tenantId, "ingest.customers_import", input.filename ?? "csv", {
      ...out.summary, lawfulBasis: input.lawfulBasis, consentSource: input.consentSource,
    }),
  );
  return out;
}, { min: "analyst" });
