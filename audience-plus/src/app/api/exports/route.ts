import { z } from "zod";
import { tenantRoute, body, query } from "@/server/http";
import { createExport, listExports, previewExport } from "@/server/exportaudience/service";
import type { ExportPlatform } from "@/server/exportaudience/format";

const ChoiceZ = z.enum(["google_ads", "meta", "both"]);
const CreateZ = z.object({
  segmentId: z.string().uuid("Pick a segment"),
  platform: ChoiceZ,
  note: z.string().trim().max(500).optional(),
});
const ListZ = z.object({
  segmentId: z.string().uuid().optional(),
  platform: ChoiceZ.optional(),
  limit: z.coerce.number().int().min(1).max(200).default(50),
});

const expand = (c: z.infer<typeof ChoiceZ>): ExportPlatform[] => (c === "both" ? ["google_ads", "meta"] : [c]);

/**
 * Export history (who exported what, when, how many rows, whether it was downloaded) + the saved
 * segments. With ?platform= as well, the eligible/excluded counts for that choice, so the panel can
 * show them BEFORE anything is exported. Readable by every role — counts only, never identifiers.
 */
export const GET = tenantRoute(async ({ auth, req }) => {
  const p = ListZ.parse(query(req));
  const { items, segments } = await listExports(auth.tenantId, p.segmentId, p.limit);
  const eligibility = p.segmentId && p.platform ? await previewExport(auth.tenantId, p.segmentId, expand(p.platform)) : null;
  return { items, segments, eligibility };
});

/** Build the export record(s) and hand back one-time download links valid for 30 minutes. */
export const POST = tenantRoute(
  async ({ auth, req }) => {
    const input = await body(req, CreateZ);
    return createExport(auth.tenantId, { userId: auth.userId, email: auth.email }, input);
  },
  { min: "analyst" },
);
