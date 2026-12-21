import { z } from "zod";
import { body, query, tenantRoute, unprocessable } from "@/server/http";
import { activeCampaign } from "@/server/campaigns";
import { AskRejected, deleteRecipe, reviewRecipe } from "@/server/ask";

const Input = z.object({
  action: z.enum(["review", "unreview"]),
  index_def: z.object({ label: z.string().trim().min(2).max(80), unit: z.enum(["", "pct", "currency", "ratio", "count", "index", "days"]), higher_is_better: z.boolean() }).optional(),
});

/** An admin marks a recipe reviewed (with its index definition): it then runs as an index in every later audit of the brand. */
export const PATCH = tenantRoute<{ id: string }>(async ({ auth, req, params }) => {
  const input = await body(req, Input);
  const c = await activeCampaign(auth.tenantId, query(req).c);
  if (input.action === "review" && !input.index_def) throw unprocessable("Give the index a label and a unit", "A reviewed recipe becomes an index, so it needs a name and a unit.");
  try {
    return await reviewRecipe(auth.tenantId, c.id, auth.userId, params.id, input.action === "review" ? { ...input.index_def!, level: "account" } : null);
  } catch (e) {
    if (e instanceof AskRejected) throw unprocessable(e.message);
    throw e;
  }
}, { min: "admin" });

export const DELETE = tenantRoute<{ id: string }>(async ({ auth, params }) => {
  if (!/^[0-9a-f-]{36}$/i.test(params.id)) throw unprocessable("Not a recipe id");
  await deleteRecipe(auth.tenantId, params.id);
  return { ok: true };
}, { min: "analyst" });
