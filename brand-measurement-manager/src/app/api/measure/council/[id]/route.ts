import { notFound, tenantRoute } from "@/server/http";
import { getRun } from "@/server/council";

/** One past council read, in full. */
export const GET = tenantRoute<{ id: string }>(async ({ auth, params }) => {
  const run = await getRun(auth.tenantId, params.id);
  if (!run) throw notFound("Council read");
  return run;
});
