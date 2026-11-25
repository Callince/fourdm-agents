import { tenantRoute, query } from "@/server/http";
import { deleteBatch, getBatch } from "@/server/leads";

/** One scored batch: rows by probability, with ?label= ?band= ?q= filters and paging. Personal fields are masked. */
export const GET = tenantRoute<{ id: string }>(async ({ auth, params, req }) => {
  const q = query(req);
  return getBatch(auth.tenantId, params.id, { label: q.label, band: q.band, q: q.q, limit: q.limit ? Number(q.limit) : undefined, offset: q.offset ? Number(q.offset) : undefined });
});

export const DELETE = tenantRoute<{ id: string }>(async ({ auth, params }) => {
  await deleteBatch(auth.tenantId, params.id);
  return { ok: true };
}, { min: "analyst" });
