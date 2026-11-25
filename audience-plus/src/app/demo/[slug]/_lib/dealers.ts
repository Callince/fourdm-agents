import "server-only";
import { tx } from "@/server/db";
import { tenantBySlug } from "@/server/ingest/tenant";

export type DemoDealer = { id: string; name: string; city: string; region: string | null; pincode: string | null; phone: string | null };

/** The tenant's real dealer network (read under RLS for that tenant). */
export async function dealersFor(slug: string): Promise<DemoDealer[]> {
  const t = await tenantBySlug(slug);
  if (!t) return [];
  return tx([t.id], (q) =>
    q.q<DemoDealer>(`select id, name, city, region, pincode, phone from dealers where tenant_id = $1 and active order by city, name`, [t.id]),
  );
}
