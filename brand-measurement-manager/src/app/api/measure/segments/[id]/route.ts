import { z } from "zod";
import { body, notFound, tenantRoute } from "@/server/http";
import { renameSegment } from "@/server/measure/segments";

const Rename = z.object({ name: z.string().max(80) });

/** Rename a segment. An empty name restores the rule-written draft. */
export const PUT = tenantRoute<{ id: string }>(async ({ auth, req, params }) => {
  const input = await body(req, Rename);
  if (!/^[0-9a-f-]{36}$/i.test(params.id)) throw notFound("Segment");
  const row = await renameSegment(auth.tenantId, params.id, input.name);
  if (!row) throw notFound("Segment");
  return row;
}, { min: "analyst" });
