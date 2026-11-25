import { tenantRoute, body } from "@/server/http";
import { tx } from "@/server/db";
import { audit } from "@/server/audit";
import { runStudy } from "@/server/behaviour/science";
import { StudyInput, toStudyConfig } from "@/server/behaviour/service";

/** GET /api/experience/studies — saved studies (newest first). */
export const GET = tenantRoute(async ({ auth }) => ({
  studies: await tx([auth.tenantId], (q) =>
    q.q(`select id, name, config, status, error, created_at "createdAt", run_at "runAt",
                (result->'findings') findings, jsonb_array_length(coalesce(result->'findings','[]'::jsonb)) "findingCount"
           from bx_studies where tenant_id = $1 order by created_at desc limit 100`, [auth.tenantId]),
  ),
}));

/** POST /api/experience/studies — create and run a study at once. */
export const POST = tenantRoute(async ({ auth, req }) => {
  const input = await body(req, StudyInput);
  const row = await tx([auth.tenantId], async (q) => {
    const r = await q.one<{ id: string }>(
      `insert into bx_studies (tenant_id, name, config, status, created_by) values ($1,$2,$3,'running',$4) returning id`,
      [auth.tenantId, input.name, JSON.stringify(toStudyConfig(input)), auth.userId],
    );
    await audit(q, auth, auth.tenantId, "experience.study_create", r!.id, { name: input.name, channels: input.channels, days: input.days });
    return r!;
  });
  try {
    const result = await runStudy(auth.tenantId, toStudyConfig(input));
    await tx([auth.tenantId], (q) => q.q(`update bx_studies set result = $2, status = 'done', error = null, run_at = now() where id = $1`, [row.id, JSON.stringify(result)]));
    return { id: row.id, name: input.name, status: "done", result };
  } catch (e) {
    await tx([auth.tenantId], (q) => q.q(`update bx_studies set status = 'failed', error = $2, run_at = now() where id = $1`, [row.id, (e as Error).message.slice(0, 500)]));
    throw e;
  }
}, { min: "analyst" });
