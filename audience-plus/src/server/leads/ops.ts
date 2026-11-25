import "server-only";
import type { Q } from "@/server/db";
import { assignDealer, routeLead } from "./routing";
import type { LeadStatus } from "./queries";

/**
 * Operator actions on one lead (board drag-drop, "Move to…", drawer). Runs inside the caller's tx.
 * Won/Lost are not accepted here — they go through recordOutcome so the model gets its label.
 */

export class LeadOpError extends Error {
  constructor(message: string, public hint?: string) {
    super(message);
  }
}

const CONTACTED = ["contacted", "visit_scheduled", "negotiation"];

export async function updateLead(
  q: Q,
  tenantId: string,
  leadId: string,
  input: { status?: LeadStatus; dealerId?: string; autoRoute?: boolean; note?: string },
  actor: string,
) {
  if (input.status === "won" || input.status === "lost")
    throw new LeadOpError("Record the outcome to close a lead", "Use “Won” or “Lost” — it asks for the price band or the reason, which trains the scoring model.");
  const lead = await q.one<{ id: string; status: string; dealer_id: string | null; first_contact_at: Date | null }>(
    `select id, status, dealer_id, first_contact_at from leads where tenant_id = $1 and id = $2 for update`, [tenantId, leadId]);
  if (!lead) return null;
  const ev = (kind: string, detail: object) =>
    q.q(`insert into lead_events (tenant_id, lead_id, kind, detail, actor) values ($1,$2,$3,$4,$5)`, [tenantId, lead.id, kind, JSON.stringify(detail), actor]);

  if (input.dealerId) {
    const d = await assignDealer(q, tenantId, lead.id, input.dealerId, actor);
    if (!d) throw new LeadOpError("That dealer doesn't exist for this brand");
    if (!d.active) throw new LeadOpError(`${d.name} is inactive`, "Reactivate the dealer first, or pick another.");
  } else if (input.autoRoute) {
    if (!["new", "assigned"].includes(lead.status)) throw new LeadOpError("Only new or assigned leads can be re-routed");
    const r = await routeLead(q, tenantId, lead.id, { actor, exclude: lead.dealer_id ? [lead.dealer_id] : [], reason: "Re-routed by operator" });
    if (!r.routed) throw new LeadOpError(`Couldn't route: ${r.reason}`, r.flag === "no_consent" ? "The person hasn't agreed to be contacted by a dealer." : "Add or reactivate a dealer for this area, or assign one manually.");
  }

  if (input.status && input.status !== lead.status) {
    const from = lead.status;
    const to = input.status;
    if (from === "won" || from === "lost") {
      // Reopening removes the outcome so the scoring model never trains on a deal that is still live.
      await q.q(`delete from deal_outcomes where tenant_id = $1 and lead_id = $2`, [tenantId, lead.id]);
      await ev("reopened", { from, to });
    }
    if (to === "new") {
      await q.q(`update leads set status = 'new', dealer_id = null, assigned_at = null, sla_due_at = null, routing_flag = 'manual_hold', updated_at = now() where tenant_id = $1 and id = $2`, [tenantId, lead.id]);
    } else if (to === "assigned") {
      const cur = await q.one<{ dealer_id: string | null }>(`select dealer_id from leads where tenant_id = $1 and id = $2`, [tenantId, lead.id]);
      if (!cur?.dealer_id) {
        await q.q(`update leads set status = 'new' where tenant_id = $1 and id = $2`, [tenantId, lead.id]);
        const r = await routeLead(q, tenantId, lead.id, { actor, reason: "Moved to Assigned" });
        if (!r.routed) throw new LeadOpError(`Couldn't assign: ${r.reason}`, "Pick a dealer in the lead drawer instead.");
      } else {
        await q.q(`update leads set status = 'assigned', updated_at = now() where tenant_id = $1 and id = $2`, [tenantId, lead.id]);
      }
    } else {
      await q.q(
        `update leads set status = $3, first_contact_at = coalesce(first_contact_at, case when $4::boolean then now() end), routing_flag = null, updated_at = now()
          where tenant_id = $1 and id = $2`,
        [tenantId, lead.id, to, CONTACTED.includes(to)],
      );
      if (CONTACTED.includes(to) && !lead.first_contact_at) {
        await q.q(`update alerts set resolved_at = now() where tenant_id = $1 and kind = 'sla_breach' and resolved_at is null and dedupe_key like $2`, [tenantId, `sla:${lead.id}:%`]);
      }
    }
    await ev("status", { from, to, firstContact: CONTACTED.includes(to) && !lead.first_contact_at });
  }
  if (input.note) await ev("note", { text: input.note });
  return q.one(
    `select l.id, l.status, l.dealer_id "dealerId", d.name "dealerName", l.first_contact_at "firstContactAt", l.sla_due_at "slaDueAt", l.assigned_at "assignedAt", l.updated_at "updatedAt"
       from leads l left join dealers d on d.id = l.dealer_id where l.tenant_id = $1 and l.id = $2`,
    [tenantId, lead.id],
  );
}
