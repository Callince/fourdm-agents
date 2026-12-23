import { z } from "zod";
import { body, conflict, notFound, query, tenantRoute } from "@/server/http";
import { activeCampaign } from "@/server/campaigns";
import { listOutputs, saveEdit, textOf } from "@/server/agents/outputs";
import { isBuilding } from "@/server/agents/pipeline";

const wordCount = (s: string) => (s.replace(/[#*_>`|\[\]()-]/g, " ").match(/[\p{L}\p{N}][\p{L}\p{N}'’-]*/gu) ?? []).length;

export const GET = tenantRoute<{ idx: string }>(async ({ auth, req, params }) => {
  const c = await activeCampaign(auth.tenantId, query(req).c);
  const o = (await listOutputs(auth.tenantId, c.id)).find((x) => x.idx === Number(params.idx));
  if (!o) throw notFound("Output");
  return { ...o, text: textOf(o) };
});

/** Save a person's own edit of an output. Its scores are cleared: run the final gate again to re-score. */
export const PATCH = tenantRoute<{ idx: string }>(async ({ auth, req, params }) => {
  const input = await body(req, z.object({ campaignId: z.string().uuid(), title: z.string().trim().min(1).max(300), text: z.string().trim().min(1).max(200_000) }));
  const c = await activeCampaign(auth.tenantId, input.campaignId);
  if (isBuilding(c.id)) throw conflict("The builder is running", "Wait for it to finish before editing an output.");
  const idx = Number(params.idx);
  const o = (await listOutputs(auth.tenantId, c.id)).find((x) => x.idx === idx);
  if (!o) throw notFound("Output");
  await saveEdit(auth.tenantId, c.id, idx, { title: input.title, final_md: input.text, words: wordCount(input.text) });
  return { ok: true, idx, words: wordCount(input.text), rescore: true };
}, { min: "analyst" });
