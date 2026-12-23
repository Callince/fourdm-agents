import { z } from "zod";
import { body, conflict, query, tenantRoute, unprocessable } from "@/server/http";
import { activeCampaign } from "@/server/campaigns";
import { isBuilding } from "@/server/agents/pipeline";
import { buildExports, KINDS, listExports, loadPrior } from "@/server/report";

export const GET = tenantRoute(async ({ auth, req }) => {
  const c = await activeCampaign(auth.tenantId, query(req).c);
  return { files: await listExports(auth.tenantId, c.id) };
});

const Input = z.object({ kinds: z.array(z.enum(["docx", "pptx", "xlsx"])).min(1).max(3).optional() });
const g = globalThis as unknown as { __pamExporting?: Set<string> };
const busy = (g.__pamExporting ??= new Set());

/** Rebuild the chosen files from the stored results. The QA gate runs again; a number mismatch blocks the export. */
export const POST = tenantRoute(async ({ auth, req }) => {
  const input = await body(req, Input);
  const c = await activeCampaign(auth.tenantId, query(req).c);
  if (isBuilding(c.id)) throw conflict("The audit is running", "Wait for the run to finish; the report stage builds the files at the end.");
  if (busy.has(c.id)) throw conflict("An export is already being built for this audit", "It takes under a minute. Try again shortly.");
  const { prior } = await loadPrior(auth.tenantId, c.id);
  if (!prior.features && !prior.indices && !prior.forensics) throw unprocessable("There is nothing to export yet", "Run the audit first: the files are built from its stored results.");
  busy.add(c.id);
  try {
    const out = await buildExports(auth.tenantId, c.id, input.kinds ?? KINDS, { createdBy: auth.userId });
    return { files: await listExports(auth.tenantId, c.id), built: out.files.map((f) => f.kind), blocked: out.blocked, qa: out.qa };
  } finally {
    busy.delete(c.id);
  }
}, { min: "analyst" });
