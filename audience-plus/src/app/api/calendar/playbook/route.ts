import { z } from "zod";
import { tenantRoute, query } from "@/server/http";
import { getAnalysis } from "@/server/calendar/engine";
import { buildPlaybook, playbookCsv } from "@/server/calendar/playbook";

const Q = z.object({ days: z.coerce.number().int().min(7).max(400).default(120), format: z.enum(["json", "csv"]).default("json"), region: z.string().trim().max(80).optional() });

/** Regional Festival Playbook for upcoming enabled events. ?format=csv downloads it. */
export const GET = tenantRoute(async ({ auth, req }) => {
  const p = Q.parse(query(req));
  const { analysis, events } = await getAnalysis(auth.tenantId);
  const pb = buildPlaybook(analysis, events, p.days);
  if (p.region) pb.rows = pb.rows.filter((r) => r.region === p.region || r.region === "ALL");
  if (p.format === "csv") {
    return new Response(playbookCsv(pb), {
      headers: { "content-type": "text/csv; charset=utf-8", "content-disposition": `attachment; filename="festival-playbook-${pb.asOf}.csv"`, "cache-control": "no-store" },
    });
  }
  return pb;
});
