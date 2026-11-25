import { z } from "zod";
import { tenantRoute, body } from "@/server/http";
import { narrateInsight } from "@/server/research/narrate";
import { verifyNarrative } from "@/server/research/verify";
import { FactSchema } from "@/server/research/schemas";
import type { Fact } from "@/server/assessments/types";

/** Short narration of a panel's pre-computed facts (Audience Explorer insight panel). */
export const POST = tenantRoute(async ({ auth, req }) => {
  const input = await body(req, z.object({ title: z.string().trim().min(2).max(140), facts: z.array(FactSchema).min(1).max(40) }));
  const facts = input.facts as Fact[];
  const r = await narrateInsight(auth.tenantId, input.title, facts);
  const v = verifyNarrative(r.text, facts);
  return { ...r, citations: v.citations, verification: { checked: v.checked, unverified: v.unverified } };
});
