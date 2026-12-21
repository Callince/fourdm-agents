import { z } from "zod";
import { body, query, tenantRoute } from "@/server/http";
import { activeCampaign } from "@/server/campaigns";
import { llmStatus } from "@/server/llm";
import { ask, ASK_SCHEMA, listRecipes } from "@/server/ask";
import { ROW_CAP } from "@/server/ask/sandbox";

/** The schema the console can read, the saved recipes, and whether a model is available to write the query. */
export const GET = tenantRoute(async ({ auth, req }) => {
  const c = await activeCampaign(auth.tenantId, query(req).c);
  const [llm, recipes] = await Promise.all([llmStatus(auth.tenantId), listRecipes(auth.tenantId)]);
  return { campaign: { id: c.id, name: c.name, brand: c.brand, is_demo: c.is_demo }, model: { available: !llm.off && llm.anthropic, reason: llm.off ? "Model calls are switched off on this server." : llm.anthropic ? "" : "No Anthropic key is configured. First-party questions go to Anthropic only, so write the SQL yourself." },
    schema: ASK_SCHEMA, recipes, row_cap: ROW_CAP, can_review: auth.tenantRole === "admin", scope: "SQL only. The pandas sandbox described in the product document is not part of this build." };
});

const Input = z.object({ question: z.string().max(1000).optional(), sql: z.string().max(8000).optional() }).refine((v) => !!(v.question?.trim() || v.sql?.trim()), { message: "Type a question or a query" });

/** Ask a question (a model writes one read-only query) or run your own SQL. Either way the sandbox runs it as this brand. */
export const POST = tenantRoute(async ({ auth, req }) => {
  const input = await body(req, Input);
  const c = await activeCampaign(auth.tenantId, query(req).c);
  return ask(auth.tenantId, c.id, input);
}, { min: "analyst" });
