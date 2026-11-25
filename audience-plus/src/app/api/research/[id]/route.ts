import { tenantRoute, notFound } from "@/server/http";
import { deleteJob, getJob } from "@/server/research/jobs";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export const GET = tenantRoute<{ id: string }>(async ({ auth, params }) => {
  if (!UUID.test(params.id)) throw notFound("Research job");
  const job = await getJob(auth.tenantId, params.id);
  if (!job) throw notFound("Research job");
  return job;
});

export const DELETE = tenantRoute<{ id: string }>(async ({ auth, params }) => {
  if (!UUID.test(params.id) || !(await deleteJob(auth.tenantId, params.id))) throw notFound("Research job");
  return { ok: true };
}, { min: "analyst" });
