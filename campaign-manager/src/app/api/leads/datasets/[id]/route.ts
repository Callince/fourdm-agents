import { z } from "zod";
import { tenantRoute, body } from "@/server/http";
import { deleteDataset, getDataset, updateDatasetTarget } from "@/server/leads";

export const GET = tenantRoute<{ id: string }>(async ({ auth, params }) => {
  const { path: _path, ...d } = await getDataset(auth.tenantId, params.id);
  void _path;
  return d;
});

const Patch = z.object({ target: z.string().min(1).max(80).nullable(), roles: z.record(z.string(), z.enum(["positive", "negative", "open"])) });

/** Save which column is the outcome and what each of its values means. */
export const PATCH = tenantRoute<{ id: string }>(async ({ req, auth, params }) => {
  const input = await body(req, Patch);
  await updateDatasetTarget(auth.tenantId, params.id, input.target, input.roles);
  return { ok: true };
}, { min: "analyst" });

export const DELETE = tenantRoute<{ id: string }>(async ({ auth, params }) => {
  await deleteDataset(auth.tenantId, params.id);
  return { ok: true };
}, { min: "analyst" });
