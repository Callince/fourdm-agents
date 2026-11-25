import { z } from "zod";
import { tenantRoute, body, bad, query } from "@/server/http";
import { BY_KEY } from "@/server/assessments/registry";
import { createJob, listJobs } from "@/server/research/jobs";
import { OverrideSchema, ParamsSchema, resolveParams } from "@/server/research/schemas";

const Input = z
  .object({
    assessment: z.string().trim().max(60).optional(),
    question: z.string().trim().min(8, "Ask a fuller question (at least a few words)").max(600).optional(),
    params: ParamsSchema,
    override: OverrideSchema.optional(),
  })
  .refine((x) => x.assessment || x.question, { message: "Pick an assessment or ask a question", path: ["question"] });

export const GET = tenantRoute(async ({ auth, req }) => {
  const limit = Math.min(100, Math.max(1, Number(query(req).limit) || 40));
  return { items: await listJobs(auth.tenantId, limit) };
});

export const POST = tenantRoute(async ({ auth, req }) => {
  const input = await body(req, Input);
  if (input.assessment && !BY_KEY.has(input.assessment)) throw bad(`Unknown assessment "${input.assessment}"`, "Pick one from the catalog.");
  if (input.override?.provider === "anthropic" && !input.override.model.startsWith("claude-")) throw bad(`"${input.override.model}" isn't an Anthropic model id`);
  let params;
  try {
    params = resolveParams(input.params);
  } catch (e) {
    throw bad((e as Error).message);
  }
  const job = await createJob({ tenantId: auth.tenantId, userId: auth.userId, assessment: input.assessment, question: input.question, params, override: input.override });
  return { id: job.id, status: "queued" };
}, { min: "analyst" });
