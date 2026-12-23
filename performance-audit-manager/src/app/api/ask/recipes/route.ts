import { z } from "zod";
import { body, tenantRoute, unprocessable } from "@/server/http";
import { AskRejected, listRecipes, saveRecipe } from "@/server/ask";

export const GET = tenantRoute(async ({ auth }) => ({ recipes: await listRecipes(auth.tenantId) }));

const Input = z.object({ name: z.string().trim().min(2).max(120), question: z.string().max(1000).optional(), sql: z.string().min(6).max(8000) });

/** Save a query as a recipe. The same checks as running it apply: only a read-only query can be saved. */
export const POST = tenantRoute(async ({ auth, req }) => {
  const input = await body(req, Input);
  try {
    return await saveRecipe(auth.tenantId, auth.userId, input);
  } catch (e) {
    if (e instanceof AskRejected) throw unprocessable(e.message);
    throw e;
  }
}, { min: "analyst" });
