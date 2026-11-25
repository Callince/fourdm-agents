import { tenantRoute, body } from "@/server/http";
import { tx } from "@/server/db";
import { audit } from "@/server/audit";
import { importCsv } from "@/server/calendar/store";
import { importCalendarific } from "@/server/calendar/calendarific";
import { ImportInput } from "@/server/calendar/schemas";

/**
 * { source: "calendarific", year } — needs the vault credential kind "calendarific" { api_key }.
 * { source: "csv", csv } — columns name,start,end,regions,kind,purchase[,key,note,enabled,verified]; upserts by key.
 */
export const POST = tenantRoute(async ({ auth, req }) => {
  const input = await body(req, ImportInput);
  if (input.source === "calendarific") {
    // Network call happens outside any tx (importCalendarific opens its own short ones).
    const r = await importCalendarific(auth.tenantId, input.year);
    await tx([auth.tenantId], (q) => audit(q, auth, auth.tenantId, "calendar.import", "calendarific", { year: input.year, fetched: r.fetched, imported: r.imported, confirmed: r.confirmed, conflicts: r.conflicts?.length ?? 0 }));
    return { source: "calendarific", ...r };
  }
  return tx([auth.tenantId], async (q) => {
    const r = await importCsv(q, auth.tenantId, input.csv);
    await audit(q, auth, auth.tenantId, "calendar.import", "csv", { imported: r.imported, updated: r.updated, errors: r.errors.length });
    return { source: "csv", ...r };
  });
}, { min: "analyst" });
