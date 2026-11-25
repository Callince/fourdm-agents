import "server-only";
import { tx, type Q } from "@/server/db";
import { routeLead, type CapacityBasis } from "./routing";

/**
 * Bulk re-route of parked leads (§8) — the escape hatch for the one move that used to strand a
 * whole brand: importing a lead back-catalogue before any dealer exists. Every one of those leads
 * is parked `no_dealer` at import time, and nothing in the product could ever hand them to a
 * dealer afterwards.
 *
 * Properties this has to keep:
 *  - **bounded**: the candidate list is taken once, then worked through, so a lead that stays
 *    unroutable cannot make the run loop;
 *  - **idempotent**: only leads still parked and still without a dealer are touched, so running it
 *    twice assigns nothing the second time;
 *  - **one tx per lead**: routeLead takes `for update` on the lead and PGlite serialises
 *    transactions — a 2,000-lead single transaction would block the app;
 *  - **no model work**: routing writes dealer_id/SLA and a lead_event only. It never scores or
 *    retrains, so a bulk run cannot start a retrain storm.
 */

/** Parked reasons a retry can actually fix. `no_consent` / `no_location` need new data, not a retry. */
export const RETRYABLE_FLAGS = ["no_dealer", "no_capacity"] as const;

export const MAX_REROUTE = 2000;
const CHUNK = 25;

export type RerouteSummary = {
  considered: number;
  assigned: number;
  stillParked: number;
  byFlag: Record<string, number>;
  capacityBasis: Record<string, number>;
  truncated: boolean;
  message: string;
};

/**
 * The next leads to retry, oldest *attempt* first (park() bumps updated_at on every failed try),
 * so nothing is picked on the basis of when the enquiry happened.
 */
export function rerouteCandidates(q: Q, tenantId: string, limit: number) {
  return q.q<{ id: string; created_at: Date; routing_flag: string }>(
    `select id, created_at, routing_flag from leads
      where tenant_id = $1 and status = 'new' and dealer_id is null and routing_flag = any($3::text[])
      order by updated_at asc, created_at asc limit $2`,
    [tenantId, Math.max(1, Math.min(limit, MAX_REROUTE)), [...RETRYABLE_FLAGS]],
  );
}

/** How many leads the "Re-route N unassigned leads" action would work on, and why they are parked. */
export async function countReroutable(q: Q, tenantId: string) {
  const rows = await q.q<{ flag: string; n: number; oldest: Date | null }>(
    `select routing_flag flag, count(*)::int n, min(created_at) oldest from leads
      where tenant_id = $1 and status = 'new' and dealer_id is null and routing_flag = any($2::text[]) group by 1 order by 2 desc`,
    [tenantId, [...RETRYABLE_FLAGS]],
  );
  return {
    total: rows.reduce((a, r) => a + r.n, 0),
    byFlag: Object.fromEntries(rows.map((r) => [r.flag, r.n])) as Record<string, number>,
    oldest: rows.reduce<Date | null>((a, r) => (r.oldest && (!a || r.oldest < a) ? r.oldest : a), null),
  };
}

/**
 * Re-route up to `limit` parked leads. Each lead is judged against the capacity of **its own
 * enquiry day** (see routing.ts), which is what the summary's `capacityBasis` reports.
 */
export async function rerouteUnassigned(tenantId: string, opts: { limit?: number; actor?: string } = {}): Promise<RerouteSummary> {
  const limit = Math.max(1, Math.min(Math.round(opts.limit ?? MAX_REROUTE), MAX_REROUTE));
  const actor = opts.actor ?? "reroute";
  const before = await tx([tenantId], (q) => countReroutable(q, tenantId));
  const cands = await tx([tenantId], (q) => rerouteCandidates(q, tenantId, limit));

  let assigned = 0;
  const byFlag: Record<string, number> = {};
  const basis: Record<string, number> = {};
  for (let i = 0; i < cands.length; i += CHUNK) {
    for (const c of cands.slice(i, i + CHUNK)) {
      const out = await tx([tenantId], (q) => routeLead(q, tenantId, c.id, { actor, reason: "Bulk re-route of unassigned leads" }));
      if (out.routed) {
        assigned++;
        const b: CapacityBasis = out.historical ? "day_of_enquiry" : "today";
        basis[b] = (basis[b] ?? 0) + 1;
      } else byFlag[out.flag] = (byFlag[out.flag] ?? 0) + 1;
    }
  }

  const stillParked = cands.length - assigned;
  const truncated = before.total > cands.length;
  const reasons = Object.entries(byFlag).map(([f, n]) => `${n} ${f.replace(/_/g, " ")}`).join(", ");
  const back = basis.day_of_enquiry ?? 0;
  const message = !cands.length
    ? "No unassigned leads to re-route."
    : `${assigned} of ${cands.length} lead${cands.length > 1 ? "s" : ""} assigned to a dealer.${
        stillParked ? ` ${stillParked} still parked (${reasons}) — add a dealer covering those areas, or raise capacity per day, then run this again.` : ""
      }${truncated ? ` ${before.total - cands.length} more are waiting — run it again to continue.` : ""}${
        back ? ` ${back} backdated lead${back > 1 ? "s were" : " was"} judged against the capacity of the day the enquiry came in, not today, and ${back > 1 ? "were" : "was"} given no new SLA countdown.` : ""
      }`;

  return { considered: cands.length, assigned, stillParked, byFlag, capacityBasis: basis, truncated, message };
}
