import "server-only";
import type { Q } from "@/server/db";

/**
 * Dealer routing (§8). Match order: same city → same region/state → nearest by pincode prefix.
 * Only active dealers with capacity left (capacity_per_day, in the brand's timezone). Within a
 * tier: hot leads go to the dealer with the best recent SLA record; everything else is
 * load-balanced (lowest utilisation first, SLA record as tie-break).
 * A lead is only routed when it consented to lead follow-up; otherwise it is parked in 'new'.
 *
 * Capacity is always measured against **the day the enquiry happened**, never against "today":
 *  - a lead created today  → dealers' leads assigned today (unchanged live behaviour);
 *  - a backdated lead (CSV back-catalogue) → the dealers' leads *from that same enquiry day*.
 * Measuring a 90-day-old enquiry against today's capacity is what parked whole imports as
 * `no_capacity`; capacity_per_day is a statement about one day's intake, so the enquiry's own
 * day is the only day it can be compared with.
 */

export type RouteOutcome =
  | { routed: true; dealerId: string; dealerName: string; tier: string; reason: string; slaDueAt: string | null; historical: boolean }
  | { routed: false; flag: "no_consent" | "no_dealer" | "no_capacity" | "no_location" | "closed"; reason: string };

type DealerCand = {
  id: string; name: string; city: string; region: string | null; pincode: string | null; capacity_per_day: number; sla_minutes: number;
  today: number; sla_rate: number | null; sla_n: number;
};

export async function tenantTz(q: Q, tenantId: string) {
  const r = await q.one<{ tz: string | null }>(`select settings->>'timezone' tz from tenants where id = $1`, [tenantId]);
  return r?.tz || "Asia/Kolkata";
}

/** Latest lead_followup consent for this lead: the lead's own flag wins, else the visitor's consent record. */
export async function hasFollowupConsent(q: Q, tenantId: string, lead: { followup_consent: boolean | null; anon_id: string | null; identity_id: string | null }) {
  if (lead.followup_consent != null) return lead.followup_consent;
  const r = await q.one<{ ok: boolean }>(
    `select (granted and withdrawn_at is null) ok from consent_records
      where tenant_id = $1 and category = 'lead_followup'
        and anon_id in (select $2::text where $2::text is not null union select anon_id from identity_links where tenant_id = $1 and identity_id = $3::uuid)
      order by granted_at desc limit 1`,
    [tenantId, lead.anon_id, lead.identity_id],
  );
  return r?.ok ?? false;
}

const prefixLen = (a: string | null, b: string | null) => {
  if (!a || !b) return 0;
  let i = 0;
  while (i < Math.min(a.length, b.length, 6) && a[i] === b[i]) i++;
  return i;
};
const norm = (s: string | null | undefined) => (s ?? "").trim().toLowerCase();

export type CapacityBasis = "today" | "day_of_enquiry";

/**
 * Candidate dealers with the load for the relevant day and a 30-day SLA record.
 * `enquiryAt` is the lead's own created_at; omit it (or pass today) for live routing.
 */
export async function dealerCandidates(q: Q, tenantId: string, enquiryAt?: Date | string | null): Promise<DealerCand[]> {
  const tz = await tenantTz(q, tenantId);
  const at = enquiryAt == null ? null : new Date(enquiryAt).toISOString();
  return q.q<DealerCand>(
    // ref.d = the enquiry's day, ref.now_d = today (both naive local days in the brand's tz).
    // Same day → count what each dealer was assigned today. Earlier day → count that day's own
    // enquiry cohort, so a back-catalogue is spread over its real days instead of one afternoon.
    `with ref as (
       select date_trunc('day', coalesce($3::timestamptz, now()) at time zone $2) d,
              date_trunc('day', now() at time zone $2) now_d
     ), today as (
       select l.dealer_id, count(*)::int n from leads l, ref
        where l.tenant_id = $1 and l.dealer_id is not null
          and case when ref.d < ref.now_d
                   then (l.created_at at time zone $2) >= ref.d and (l.created_at at time zone $2) < ref.d + interval '1 day'
                   else l.assigned_at >= (ref.now_d at time zone $2) end
        group by 1
     ), sla as (
       select dealer_id, count(*)::int n,
              avg(case when first_contact_at is not null and first_contact_at <= sla_due_at then 1.0 else 0.0 end)::float rate
         from leads
        where tenant_id = $1 and dealer_id is not null and assigned_at >= now() - interval '30 days' and sla_due_at is not null
          and (first_contact_at is not null or sla_due_at < now())
        group by 1
     )
     select d.id, d.name, d.city, d.region, d.pincode, d.capacity_per_day, d.sla_minutes,
            coalesce(t.n, 0) today, s.rate sla_rate, coalesce(s.n, 0) sla_n
       from dealers d left join today t on t.dealer_id = d.id left join sla s on s.dealer_id = d.id
      where d.tenant_id = $1 and d.active`,
    [tenantId, tz, at],
  );
}

/** Which day's capacity a lead is judged against — reported in re-route run summaries. */
export async function capacityBasis(q: Q, tenantId: string, enquiryAt: Date | string | null): Promise<CapacityBasis> {
  if (enquiryAt == null) return "today";
  const tz = await tenantTz(q, tenantId);
  const r = await q.one<{ past: boolean }>(
    `select date_trunc('day', $2::timestamptz at time zone $1) < date_trunc('day', now() at time zone $1) past`,
    [tz, new Date(enquiryAt).toISOString()],
  );
  return r?.past ? "day_of_enquiry" : "today";
}

export function pickDealer(
  lead: { city: string | null; region: string | null; pincode: string | null; score_band: string | null },
  cands: DealerCand[],
  exclude: string[] = [],
): { dealer: DealerCand; tier: string; reason: string } | { none: "no_dealer" | "no_capacity" | "no_location" } {
  if (!lead.city && !lead.region && !lead.pincode) return { none: "no_location" };
  const pool = cands.filter((d) => !exclude.includes(d.id));
  const tiers: { tier: string; list: DealerCand[] }[] = [
    { tier: "city", list: pool.filter((d) => lead.city && norm(d.city) === norm(lead.city)) },
    { tier: "region", list: pool.filter((d) => lead.region && d.region && norm(d.region) === norm(lead.region)) },
  ];
  if (lead.pincode) {
    const scored = pool.map((d) => ({ d, p: prefixLen(lead.pincode, d.pincode) })).filter((x) => x.p >= 2);
    const best = Math.max(0, ...scored.map((x) => x.p));
    if (best) tiers.push({ tier: `pincode-${best}`, list: scored.filter((x) => x.p === best).map((x) => x.d) });
  }
  let sawMatch = false;
  for (const t of tiers) {
    if (!t.list.length) continue;
    sawMatch = true;
    const open = t.list.filter((d) => d.today < d.capacity_per_day);
    if (!open.length) continue;
    const slaKey = (d: DealerCand) => (d.sla_n >= 3 && d.sla_rate != null ? d.sla_rate : 0.5);
    const util = (d: DealerCand) => d.today / Math.max(1, d.capacity_per_day);
    const hot = lead.score_band === "hot";
    open.sort((a, b) => (hot ? slaKey(b) - slaKey(a) || util(a) - util(b) : util(a) - util(b) || slaKey(b) - slaKey(a)) || a.sla_minutes - b.sla_minutes);
    const d = open[0];
    const why = hot
      ? `hot lead → best 30-day SLA in ${t.tier} match (${d.sla_n >= 3 && d.sla_rate != null ? `${Math.round(d.sla_rate * 100)}% within SLA` : "no record yet"})`
      : `${t.tier} match, least loaded (${d.today}/${d.capacity_per_day} on the enquiry's day)`;
    return { dealer: d, tier: t.tier, reason: why };
  }
  return { none: sawMatch ? "no_capacity" : "no_dealer" };
}

/**
 * Route (or re-route) one lead inside the caller's tx. Writes dealer_id, assigned_at,
 * sla_due_at, status 'assigned' and an 'assigned' lead_event — or parks it with a flag.
 */
export async function routeLead(q: Q, tenantId: string, leadId: string, opts: { exclude?: string[]; actor?: string; reason?: string } = {}): Promise<RouteOutcome> {
  const lead = await q.one<{ id: string; status: string; city: string | null; region: string | null; pincode: string | null; score_band: string | null; followup_consent: boolean | null; anon_id: string | null; identity_id: string | null; dealer_id: string | null; created_at: Date }>(
    `select id, status, city, region, pincode, score_band, followup_consent, anon_id, identity_id, dealer_id, created_at from leads where tenant_id = $1 and id = $2 for update`,
    [tenantId, leadId],
  );
  if (!lead) throw new Error("Lead not found");
  if (!["new", "assigned"].includes(lead.status)) return { routed: false, flag: "closed", reason: `Lead is already ${lead.status}` };
  const park = async (flag: "no_consent" | "no_dealer" | "no_capacity" | "no_location", reason: string) => {
    await q.q(`update leads set routing_flag = $3, updated_at = now() where tenant_id = $1 and id = $2`, [tenantId, leadId, flag]);
    await q.q(`insert into lead_events (tenant_id, lead_id, kind, detail, actor) values ($1,$2,'routing_parked',$3,$4)`, [tenantId, leadId, JSON.stringify({ flag, reason }), opts.actor ?? "system"]);
    return { routed: false as const, flag, reason };
  };
  if (!(await hasFollowupConsent(q, tenantId, lead))) return park("no_consent", "No consent for lead follow-up — not shared with a dealer");
  // A backdated enquiry is judged against its own day for capacity, and gets NO SLA clock: there is
  // no honest "respond within 30 minutes" for something that came in three months ago, and arming
  // one would have the sweep escalate a whole imported back-catalogue half an hour later. The
  // dealer's job on these is to record the outcome. (The CSV importer already clears the clock the
  // same way; a re-route must not put it back.)
  const historical = (await capacityBasis(q, tenantId, lead.created_at)) === "day_of_enquiry";
  const cands = await dealerCandidates(q, tenantId, lead.created_at);
  const pick = pickDealer(lead, cands, opts.exclude ?? []);
  if ("none" in pick) {
    const reason = pick.none === "no_location" ? "No city, state or pincode to match a dealer" : pick.none === "no_capacity" ? "Matching dealers are at capacity for the day this enquiry came in" : "No active dealer covers this location";
    return park(pick.none, reason);
  }
  const d = pick.dealer;
  const row = await q.one<{ sla_due_at: Date | null }>(
    `update leads set dealer_id = $3, assigned_at = now(),
            sla_due_at = case when $5 then null else now() + make_interval(mins => $4) end,
            status = 'assigned', routing_flag = null, updated_at = now()
      where tenant_id = $1 and id = $2 returning sla_due_at`,
    [tenantId, leadId, d.id, d.sla_minutes, historical],
  );
  await q.q(`insert into lead_events (tenant_id, lead_id, kind, detail, actor) values ($1,$2,'assigned',$3,$4)`, [
    tenantId, leadId,
    JSON.stringify({
      dealerId: d.id, dealerName: d.name, tier: pick.tier, reason: opts.reason ? `${opts.reason}; ${pick.reason}` : pick.reason,
      slaMinutes: historical ? null : d.sla_minutes, historical, previousDealerId: lead.dealer_id,
    }),
    opts.actor ?? "system",
  ]);
  return {
    routed: true, dealerId: d.id, dealerName: d.name, tier: pick.tier, reason: pick.reason, historical,
    slaDueAt: row!.sla_due_at ? new Date(row!.sla_due_at).toISOString() : null,
  };
}

/** Manual (re)assignment to a named dealer by an operator. */
export async function assignDealer(q: Q, tenantId: string, leadId: string, dealerId: string, actor: string) {
  const d = await q.one<{ id: string; name: string; sla_minutes: number; active: boolean }>(`select id, name, sla_minutes, active from dealers where tenant_id = $1 and id = $2`, [tenantId, dealerId]);
  if (!d) return null;
  const lead = await q.one<{ status: string; dealer_id: string | null }>(`select status, dealer_id from leads where tenant_id = $1 and id = $2 for update`, [tenantId, leadId]);
  if (!lead) return null;
  await q.q(
    `update leads set dealer_id = $3, assigned_at = now(), sla_due_at = case when first_contact_at is null then now() + make_interval(mins => $4) else sla_due_at end,
            status = case when status = 'new' then 'assigned' else status end, routing_flag = null, updated_at = now()
      where tenant_id = $1 and id = $2`,
    [tenantId, leadId, d.id, d.sla_minutes],
  );
  await q.q(`insert into lead_events (tenant_id, lead_id, kind, detail, actor) values ($1,$2,'assigned',$3,$4)`, [
    tenantId, leadId, JSON.stringify({ dealerId: d.id, dealerName: d.name, tier: "manual", reason: "Reassigned by operator", previousDealerId: lead.dealer_id, slaMinutes: d.sla_minutes }), actor,
  ]);
  return d;
}
