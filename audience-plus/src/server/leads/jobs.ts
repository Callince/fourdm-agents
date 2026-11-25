import "server-only";
import { tx } from "@/server/db";
import { routeLead } from "./routing";
import { rerouteCandidates } from "./reroute";
import { MIN_OUTCOMES, retrainModel } from "./outcomes";
import { scoreLead } from "./qualify";

/**
 * Lead-module scheduler hooks. The lead wires tick(tenantId, "minute") every minute,
 * "hourly" every hour and "nightly" once a night.
 *
 *  minute  SLA sweep: an assigned lead past sla_due_at with no first contact escalates —
 *          level 1 → reassigned to the next-best dealer (warning alert),
 *          level 2 → flagged to the brand admin (critical alert). Parked leads (no capacity)
 *          are retried; SLA alerts for leads since contacted are resolved.
 *  hourly  refresh behaviour-based (implicit) scores of the last 24h's leads as rollups catch up.
 *  nightly retrain the scoring model when enough new outcomes have arrived.
 */

const MAX_PER_TICK = 50;

export async function tick(tenantId: string, kind: "minute" | "hourly" | "nightly") {
  if (kind === "minute") return slaSweep(tenantId);
  if (kind === "hourly") return refreshRecentScores(tenantId);
  return nightly(tenantId);
}

export async function slaSweep(tenantId: string) {
  const res = { escalated1: 0, escalated2: 0, rerouted: 0, retried: 0, retryAttempted: 0, resolved: 0 };
  const overdue = await tx([tenantId], (q) =>
    q.q<{ id: string; name: string | null; escalation_level: number; dealer_id: string | null; dealer_name: string | null; sla_due_at: Date; score_band: string | null }>(
      `select l.id, l.name, l.escalation_level, l.dealer_id, d.name dealer_name, l.sla_due_at, l.score_band
         from leads l left join dealers d on d.id = l.dealer_id
        where l.tenant_id = $1 and l.status = 'assigned' and l.first_contact_at is null and l.sla_due_at < now() and l.escalation_level < 2
        order by l.sla_due_at limit $2`,
      [tenantId, MAX_PER_TICK],
    ),
  );
  for (const l of overdue) {
    await tx([tenantId], async (q) => {
      // re-check under lock: a dealer may have just contacted the lead
      const cur = await q.one<{ escalation_level: number; first_contact_at: Date | null; status: string; sla_due_at: Date }>(
        `select escalation_level, first_contact_at, status, sla_due_at from leads where tenant_id = $1 and id = $2 for update`, [tenantId, l.id],
      );
      if (!cur || cur.first_contact_at || cur.status !== "assigned" || new Date(cur.sla_due_at) >= new Date() || cur.escalation_level >= 2) return;
      const who = l.name ?? "A lead";
      const mins = Math.round((Date.now() - new Date(l.sla_due_at).getTime()) / 60000);
      if (cur.escalation_level === 0) {
        const tried = (await q.q<{ d: string }>(`select distinct detail->>'dealerId' d from lead_events where tenant_id = $1 and lead_id = $2 and kind = 'assigned' and detail ? 'dealerId'`, [tenantId, l.id]))
          .map((r) => r.d).filter(Boolean);
        const exclude = [...new Set([...(l.dealer_id ? [l.dealer_id] : []), ...tried])];
        await q.q(`update leads set escalation_level = 1, updated_at = now() where tenant_id = $1 and id = $2`, [tenantId, l.id]);
        const r = await routeLead(q, tenantId, l.id, { exclude, actor: "sla_sweep", reason: `SLA missed by ${l.dealer_name ?? "dealer"} (${mins}m overdue)` });
        await q.q(`insert into lead_events (tenant_id, lead_id, kind, detail, actor) values ($1,$2,'escalated',$3,'sla_sweep')`, [
          tenantId, l.id, JSON.stringify({ level: 1, fromDealerId: l.dealer_id, fromDealer: l.dealer_name, overdueMinutes: mins, rerouted: r.routed, toDealer: r.routed ? r.dealerName : null, flag: r.routed ? null : r.flag }),
        ]);
        if (!r.routed) {
          // Nobody else can take it: keep the current dealer on the hook and let level 2 follow on the next miss.
          await q.q(`update leads set status = 'assigned', dealer_id = $3, sla_due_at = now() + interval '15 minutes', routing_flag = $4 where tenant_id = $1 and id = $2`, [tenantId, l.id, l.dealer_id, r.flag]);
        } else res.rerouted++;
        await q.q(
          `insert into alerts (tenant_id, kind, severity, title, detail, link, dedupe_key) values ($1,'sla_breach','warning',$2,$3,$4,$5)
           on conflict (tenant_id, dedupe_key) where resolved_at is null do nothing`,
          [tenantId, `SLA missed: ${who}${l.score_band === "hot" ? " (hot)" : ""}`,
            `${l.dealer_name ?? "The dealer"} didn't contact within the SLA (${mins}m overdue). ${r.routed ? `Reassigned to ${r.dealerName}.` : "No other dealer available — same dealer, 15 more minutes."}`,
            `/leads?lead=${l.id}`, `sla:${l.id}:1`],
        );
        res.escalated1++;
      } else {
        await q.q(`update leads set escalation_level = 2, updated_at = now() where tenant_id = $1 and id = $2`, [tenantId, l.id]);
        await q.q(`insert into lead_events (tenant_id, lead_id, kind, detail, actor) values ($1,$2,'escalated',$3,'sla_sweep')`, [
          tenantId, l.id, JSON.stringify({ level: 2, dealerId: l.dealer_id, dealer: l.dealer_name, overdueMinutes: mins, flaggedTo: "brand_admin" }),
        ]);
        await q.q(
          `insert into alerts (tenant_id, kind, severity, title, detail, link, dedupe_key) values ($1,'sla_breach','critical',$2,$3,$4,$5)
           on conflict (tenant_id, dedupe_key) where resolved_at is null do nothing`,
          [tenantId, `Escalated to brand: ${who} still not contacted`,
            `Second SLA miss (${l.dealer_name ?? "dealer"}, ${mins}m overdue). Needs a brand admin to step in.`, `/leads?lead=${l.id}`, `sla:${l.id}:2`],
        );
        res.escalated2++;
      }
    });
  }

  // Parked with nobody to take it → try again. Retry eligibility is about when the lead was last
  // *attempted* (updated_at, which park() bumps), never about when the enquiry happened: an
  // imported back-catalogue is backdated, so a created_at window made those leads unreachable
  // forever. Oldest attempt first, so a permanently unroutable lead rotates to the back of the
  // queue after its try instead of starving today's leads.
  const parked = await tx([tenantId], (q) => rerouteCandidates(q, tenantId, MAX_PER_TICK));
  res.retryAttempted = parked.length;
  for (const p of parked) {
    const r = await tx([tenantId], (q) => routeLead(q, tenantId, p.id, { actor: "retry" }));
    if (r.routed) res.retried++;
  }

  res.resolved = (await tx([tenantId], (q) =>
    q.q(
      `update alerts a set resolved_at = now() from leads l
        where a.tenant_id = $1 and a.kind = 'sla_breach' and a.resolved_at is null and l.tenant_id = $1
          and a.dedupe_key like 'sla:' || l.id::text || ':%' and (l.first_contact_at is not null or l.status in ('won','lost'))
        returning a.id`,
      [tenantId],
    ),
  )).length;
  return res;
}

async function refreshRecentScores(tenantId: string) {
  const ids = await tx([tenantId], (q) =>
    q.q<{ id: string }>(`select id from leads where tenant_id = $1 and created_at >= now() - interval '24 hours' and status not in ('won','lost') order by created_at desc limit 200`, [tenantId]),
  );
  for (const r of ids) await scoreLead(tenantId, r.id, { allowLLM: false }); // keeps an earlier model refinement if the text is unchanged
  return { rescored: ids.length };
}

async function nightly(tenantId: string) {
  const c = await tx([tenantId], (q) =>
    q.one<{ n: number; trained: number | null }>(
      `select (select count(*)::int from deal_outcomes where tenant_id = $1) n, (select trained_on from scoring_models where tenant_id = $1 order by version desc limit 1) trained`,
      [tenantId],
    ),
  );
  if (!c || c.n < MIN_OUTCOMES || (c.trained != null && c.n === c.trained)) return { retrained: false, outcomes: c?.n ?? 0 };
  const r = await retrainModel(tenantId, "nightly");
  return { retrained: r.trained, outcomes: r.outcomes, version: r.version, auc: r.metrics?.auc ?? null };
}
