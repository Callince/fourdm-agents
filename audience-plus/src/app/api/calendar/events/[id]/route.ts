import { tenantRoute, body, bad, notFound } from "@/server/http";
import { tx } from "@/server/db";
import { audit } from "@/server/audit";
import { deleteEvent, getEvent, updateEvent } from "@/server/calendar/store";
import { EventPatch } from "@/server/calendar/schemas";

type P = { id: string };
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export const GET = tenantRoute<P>(async ({ auth, params }) => {
  if (!UUID.test(params.id)) throw notFound("Calendar event");
  const row = await tx([auth.tenantId], (q) => getEvent(q, auth.tenantId, params.id));
  if (!row) throw notFound("Calendar event");
  return row;
});

/** Edit dates/regions/kind, verify, enable/disable. Changing a reference event's dates marks it verified. */
export const PATCH = tenantRoute<P>(async ({ auth, req, params }) => {
  if (!UUID.test(params.id)) throw notFound("Calendar event");
  const patch = await body(req, EventPatch);
  return tx([auth.tenantId], async (q) => {
    let row;
    try {
      row = await updateEvent(q, auth.tenantId, params.id, patch);
    } catch (e) {
      if (e instanceof RangeError) throw bad(e.message, undefined, { end: e.message });
      throw e;
    }
    if (!row) throw notFound("Calendar event");
    await audit(q, auth, auth.tenantId, "calendar.update", row.key, patch as Record<string, unknown>);
    return row;
  });
}, { min: "analyst" });

export const DELETE = tenantRoute<P>(async ({ auth, params }) => {
  if (!UUID.test(params.id)) throw notFound("Calendar event");
  return tx([auth.tenantId], async (q) => {
    const r = await deleteEvent(q, auth.tenantId, params.id);
    if (!r) throw notFound("Calendar event");
    await audit(q, auth, auth.tenantId, "calendar.delete", r.key, { name: r.name });
    return { ok: true, key: r.key };
  });
}, { min: "analyst" });
