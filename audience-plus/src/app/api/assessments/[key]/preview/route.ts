import { z } from "zod";
import { tenantRoute, body, bad, notFound } from "@/server/http";
import { BY_KEY, computeInternal, publicResult } from "@/server/assessments/registry";
import { ParamsSchema, resolveParams } from "@/server/research/schemas";

/** Facts + charts only — no market data, no model. Fast enough to call on every range change. */
export const POST = tenantRoute<{ key: string }>(async ({ req, auth, params }) => {
  if (!BY_KEY.has(params.key)) throw notFound("Assessment");
  const input = await body(req, z.object({ params: ParamsSchema }));
  let p;
  try {
    p = resolveParams(input.params);
  } catch (e) {
    throw bad((e as Error).message);
  }
  const t0 = Date.now();
  const r = await computeInternal(auth.tenantId, params.key, p);
  return { key: params.key, params: p, ...publicResult(r), ms: Date.now() - t0 };
});
