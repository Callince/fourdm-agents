import { z } from "zod";
import { tenantRoute, body, query, bad, notFound } from "@/server/http";
import { tx } from "@/server/db";
import { audit } from "@/server/audit";
import { dealerList } from "@/server/leads/queries";
import { countReroutable } from "@/server/leads/reroute";

/** Dealers: list for everyone; create / edit / delete (= deactivate when it has leads) for admins. */
export const GET = tenantRoute(async ({ auth }) => ({ items: await tx([auth.tenantId], (q) => dealerList(q, auth.tenantId)) }));

/**
 * capacityPerDay / slaMinutes are optional: omitting them used to produce
 * "expected number, received NaN" (z.coerce.number() coercing undefined), which no human saw
 * because the dialog pre-fills them, but every scripted integration did. The fallbacks are the
 * column defaults in schema.sql, so an omitted field behaves exactly as the database would.
 * `.optional()` short-circuits before coercion, and `Fields.partial()` (used by PATCH) is unaffected.
 */
const DEFAULT_CAPACITY_PER_DAY = 20;
const DEFAULT_SLA_MINUTES = 30;

const Fields = z.object({
  name: z.string().trim().min(2, "Name is too short").max(120),
  city: z.string().trim().min(2, "City is required").max(80),
  region: z.string().trim().max(80).nullish(),
  pincode: z.string().trim().regex(/^\d{6}$/, "6-digit pincode").or(z.literal("")).nullish(),
  phone: z.string().trim().max(40).nullish(),
  email: z.string().trim().email("Not a valid email").or(z.literal("")).nullish(),
  capacityPerDay: z.coerce.number().int().min(1, "At least 1").max(1000).optional(),
  slaMinutes: z.coerce.number().int().min(5, "At least 5 minutes").max(1440).optional(),
  active: z.boolean().optional(),
});
const e = (v: string | null | undefined) => (v == null || v === "" ? null : v);

export const POST = tenantRoute(async ({ auth, req }) => {
  const d = await body(req, Fields);
  return tx([auth.tenantId], async (q) => {
    const row = await q.one<{ id: string }>(
      `insert into dealers (tenant_id, name, city, region, pincode, phone, email, capacity_per_day, sla_minutes, active)
       values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) returning id`,
      [auth.tenantId, d.name, d.city, e(d.region), e(d.pincode), e(d.phone), e(d.email), d.capacityPerDay ?? DEFAULT_CAPACITY_PER_DAY, d.slaMinutes ?? DEFAULT_SLA_MINUTES, d.active ?? true],
    );
    await audit(q, auth, auth.tenantId, "dealers.create", row!.id, { name: d.name, city: d.city });
    // A brand that imported its lead history before adding dealers has everything parked; tell the
    // caller how many leads the new dealer makes routable so the Leads board can offer the
    // re-route (the minute sweep also picks them up on its own from now on).
    const parked = await countReroutable(q, auth.tenantId);
    return { id: row!.id, unassignedLeads: parked.total };
  });
}, { min: "admin" });

const Patch = Fields.partial().extend({ id: z.string().uuid() });

export const PATCH = tenantRoute(async ({ auth, req }) => {
  const d = await body(req, Patch);
  const map: [keyof typeof d, string][] = [["name", "name"], ["city", "city"], ["region", "region"], ["pincode", "pincode"], ["phone", "phone"], ["email", "email"], ["capacityPerDay", "capacity_per_day"], ["slaMinutes", "sla_minutes"], ["active", "active"]];
  const sets: string[] = [];
  const args: unknown[] = [auth.tenantId, d.id];
  for (const [k, col] of map) {
    if (d[k] === undefined) continue;
    args.push(typeof d[k] === "string" ? e(d[k] as string) : d[k]);
    sets.push(`${col} = $${args.length}`);
  }
  if (!sets.length) throw bad("Nothing to change");
  return tx([auth.tenantId], async (q) => {
    const row = await q.one<{ id: string }>(`update dealers set ${sets.join(", ")} where tenant_id = $1 and id = $2 returning id`, args);
    if (!row) throw notFound("Dealer");
    const { id, ...changes } = d;
    await audit(q, auth, auth.tenantId, "dealers.update", id, changes);
    return { id };
  });
}, { min: "admin" });

export const DELETE = tenantRoute(async ({ auth, req }) => {
  const id = query(req).id;
  if (!id || !/^[0-9a-f-]{36}$/i.test(id)) throw bad("Pass ?id=<dealer id>");
  return tx([auth.tenantId], async (q) => {
    const d = await q.one<{ name: string; n: number }>(`select name, (select count(*)::int from leads where tenant_id = $1 and dealer_id = $2) n from dealers where tenant_id = $1 and id = $2`, [auth.tenantId, id]);
    if (!d) throw notFound("Dealer");
    if (d.n > 0) {
      await q.q(`update dealers set active = false where tenant_id = $1 and id = $2`, [auth.tenantId, id]);
      await audit(q, auth, auth.tenantId, "dealers.deactivate", id, { name: d.name, leads: d.n });
      return { id, deleted: false, deactivated: true, message: `${d.name} has ${d.n} leads, so it was deactivated instead of deleted.` };
    }
    await q.q(`delete from dealers where tenant_id = $1 and id = $2`, [auth.tenantId, id]);
    await audit(q, auth, auth.tenantId, "dealers.delete", id, { name: d.name });
    return { id, deleted: true, deactivated: false, message: `${d.name} deleted.` };
  });
}, { min: "admin" });
