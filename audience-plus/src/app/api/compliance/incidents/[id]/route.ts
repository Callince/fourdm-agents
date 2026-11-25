import { z } from "zod";
import { tenantRoute, body, notFound } from "@/server/http";
import { tx } from "@/server/db";
import { audit } from "@/server/audit";
import { BREACH_STEPS } from "@/server/compliance";

export const PATCH = tenantRoute<{ id: string }>(async ({ req, auth, params }) => {
  const { step } = await body(req, z.object({ step: z.enum(["close", ...BREACH_STEPS.map((s) => s.key)] as [string, ...string[]]) }));
  return tx([auth.tenantId], async (q) => {
    const inc = await q.one<{ timeline: { step: string }[] }>(`select timeline from incidents where tenant_id = $1 and id::text = $2`, [auth.tenantId, params.id]);
    if (!inc) throw notFound("Incident");
    const entry = { at: new Date().toISOString(), step, by: auth.email };
    await q.q(
      `update incidents set timeline = timeline || $3::jsonb,
         board_notified_at = case when $4 = 'board' then now() else board_notified_at end,
         principals_notified_at = case when $4 = 'principals' then now() else principals_notified_at end,
         status = case when $4 = 'close' then 'closed' else 'open' end,
         closed_at = case when $4 = 'close' then now() else closed_at end
       where tenant_id = $1 and id::text = $2`,
      [auth.tenantId, params.id, JSON.stringify([entry]), step],
    );
    await audit(q, auth, auth.tenantId, "compliance.incident_step", params.id, { step });
    return { ok: true };
  });
}, { min: "admin" });
