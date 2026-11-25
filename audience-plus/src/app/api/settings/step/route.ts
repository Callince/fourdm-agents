import { z } from "zod";
import { tenantRoute, body } from "@/server/http";
import { tx } from "@/server/db";

export const POST = tenantRoute(async ({ req, auth }) => {
  const { step, reviewed } = await body(req, z.object({ step: z.number().int().min(1).max(12), reviewed: z.enum(["team_reviewed", "consent_reviewed", "events_reviewed", "install_reviewed"]).optional() }));
  await tx([auth.tenantId], (q) =>
    q.q(`update tenants set setup_step = greatest(setup_step, $2), settings = case when $3::text is null then settings else settings || jsonb_build_object($3::text, true) end where id = $1`, [auth.tenantId, step, reviewed ?? null]),
  );
  return { ok: true };
}, { min: "admin" });
