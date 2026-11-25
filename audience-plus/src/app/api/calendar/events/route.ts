import { z } from "zod";
import { tenantRoute, body, query, conflict } from "@/server/http";
import { tx } from "@/server/db";
import { audit } from "@/server/audit";
import { bulkEnable, calendarMeta, createEvent, listEvents } from "@/server/calendar/store";
import { BulkPatch, EventInput } from "@/server/calendar/schemas";
import { isValidDate } from "@/server/calendar/dates";

const Q = z.object({
  from: z.string().refine(isValidDate, "from: YYYY-MM-DD").optional(),
  to: z.string().refine(isValidDate, "to: YYYY-MM-DD").optional(),
});

/** The brand's calendar (seeded from the reference calendar on first use). */
export const GET = tenantRoute(async ({ auth, req }) => {
  const p = Q.parse(query(req));
  return tx([auth.tenantId], async (q) => {
    const items = await listEvents(q, auth.tenantId, { from: p.from, to: p.to });
    const meta = await calendarMeta(q, auth.tenantId);
    return { items, meta };
  });
});

/** Add a brand event (sale, launch, subsidy change, custom festival). */
export const POST = tenantRoute(async ({ auth, req }) => {
  const input = await body(req, EventInput);
  return tx([auth.tenantId], async (q) => {
    const row = await createEvent(q, auth.tenantId, input, "custom");
    if (!row) throw conflict(`An event with key "${input.key}" already exists`, "Pick another key or edit the existing event.");
    await audit(q, auth, auth.tenantId, "calendar.create", row.key, { name: row.name, start: row.start, end: row.end, regions: row.regions, kind: row.kind });
    return row;
  });
}, { min: "analyst" });

/** Bulk enable / disable: { ids, enabled }. */
export const PATCH = tenantRoute(async ({ auth, req }) => {
  const input = await body(req, BulkPatch);
  return tx([auth.tenantId], async (q) => {
    const updated = await bulkEnable(q, auth.tenantId, input.ids, input.enabled);
    await audit(q, auth, auth.tenantId, input.enabled ? "calendar.enable" : "calendar.disable", `${updated} events`, { ids: input.ids.slice(0, 100) });
    return { updated };
  });
}, { min: "analyst" });
