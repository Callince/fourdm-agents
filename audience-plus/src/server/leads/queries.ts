import "server-only";
import type { Q } from "@/server/db";
import { tenantTz } from "./routing";
import { firstResponseMins, firstResponseUsable } from "./response-time";

/** Read models for the Lead Intelligence board, drawer, KPIs and dealer leaderboard. */

export const STATUSES = ["new", "assigned", "contacted", "visit_scheduled", "negotiation", "won", "lost"] as const;
export type LeadStatus = (typeof STATUSES)[number];

export type BoardFilter = { status?: string; band?: string; dealer?: string; q?: string; since?: string; limit?: number };

export async function boardLeads(q: Q, tenantId: string, f: BoardFilter) {
  const where: string[] = ["l.tenant_id = $1"];
  const args: unknown[] = [tenantId];
  const add = (sql: string, v: unknown) => {
    args.push(v);
    where.push(sql.replace("?", `$${args.length}`));
  };
  const statuses = (f.status ?? "").split(",").map((s) => s.trim()).filter((s) => (STATUSES as readonly string[]).includes(s));
  if (statuses.length) add("l.status = any(?::text[])", statuses);
  const bands = (f.band ?? "").split(",").map((s) => s.trim()).filter((s) => ["hot", "warm", "cool", "cold"].includes(s));
  if (bands.length) add("l.score_band = any(?::text[])", bands);
  if (f.dealer === "none") where.push("l.dealer_id is null");
  else if (f.dealer && /^[0-9a-f-]{36}$/i.test(f.dealer)) add("l.dealer_id = ?::uuid", f.dealer);
  if (f.q?.trim()) {
    add(`(l.name ilike ? or l.phone ilike $X or l.email ilike $X or l.city ilike $X or l.product_interest ilike $X or l.message ilike $X)`, `%${f.q.trim().replace(/[%_]/g, "")}%`);
    where[where.length - 1] = where[where.length - 1].replace(/\$X/g, `$${args.length}`);
  }
  if (f.since && !Number.isNaN(Date.parse(f.since))) add("l.created_at >= ?::timestamptz", new Date(f.since).toISOString());
  else where.push(`(l.status not in ('won','lost') or l.updated_at >= now() - interval '30 days')`);
  args.push(Math.min(Math.max(f.limit ?? 800, 1), 2000));
  const items = await q.q(
    `select l.id, l.name, l.product_interest "productInterest", l.city, l.source, l.status,
            l.explicit_score::float explicit, l.implicit_score::float implicit, l.combined_score::float combined, l.score_band band,
            l.dealer_id "dealerId", d.name "dealerName", l.sla_due_at "slaDueAt", l.first_contact_at "firstContactAt", l.assigned_at "assignedAt",
            l.escalation_level "escalationLevel", l.created_at "createdAt", l.updated_at "updatedAt", l.routing_flag "routingFlag",
            l.repeat_count "repeatCount", l.scored_by "scoredBy"
       from leads l left join dealers d on d.id = l.dealer_id
      where ${where.join(" and ")}
      order by case l.score_band when 'hot' then 0 when 'warm' then 1 when 'cool' then 2 else 3 end, l.combined_score desc nulls last, l.created_at desc
      limit $${args.length}`,
    args,
  );
  return items;
}

const maskPhone = (p: string | null) => (p ? p.replace(/^(\+\d{2})\d+(\d{2})$/, (_, a, b) => `${a} ••••• •••${b}`) : null);
const maskEmail = (e: string | null) => (e ? e.replace(/^(.).*(@.*)$/, "$1•••$2") : null);

export async function leadDetail(q: Q, tenantId: string, id: string, opts: { mask: boolean }) {
  const lead = await q.one<Record<string, unknown> & { anon_id: string | null; identity_id: string | null; phone: string | null; email: string | null; created_at: Date }>(
    `select l.id, l.anon_id, l.identity_id, l.name, l.phone, l.email, l.city, l.region, l.pincode, l.product_interest "productInterest", l.message,
            l.source, l.utm, l.status, l.explicit_score::float explicit, l.implicit_score::float implicit, l.combined_score::float combined,
            l.score_band band, l.explicit_signals "explicitSignals", l.implicit_signals "implicitSignals", l.score_rationale rationale,
            l.scored_by "scoredBy", l.scored_at "scoredAt", l.score_meta "scoreMeta", l.model_version "modelVersion",
            l.dealer_id "dealerId", d.name "dealerName", d.phone "dealerPhone", d.city "dealerCity", d.sla_minutes "dealerSlaMinutes",
            l.assigned_at "assignedAt", l.first_contact_at "firstContactAt", l.sla_due_at "slaDueAt", l.escalation_level "escalationLevel",
            l.routing_flag "routingFlag", l.followup_consent "followupConsent", l.preferred_date::text "preferredDate", l.repeat_count "repeatCount",
            l.last_enquiry_at "lastEnquiryAt", l.bx_session_id "bxSessionId", l.bx_eqi::float "bxEqi",
            l.bx_propensity::float "bxPropensity", l.bx_propensity_k "bxPropensityK", l.bx_attached_at "bxAttachedAt",
            l.created_at, l.updated_at "updatedAt"
       from leads l left join dealers d on d.id = l.dealer_id
      where l.tenant_id = $1 and l.id = $2`,
    [tenantId, id],
  );
  if (!lead) return null;
  const events = await q.q(`select id::text, kind, detail, actor, created_at "at" from lead_events where tenant_id = $1 and lead_id = $2 order by created_at desc, id desc limit 200`, [tenantId, id]);
  const outcome = await q.one(`select converted, price_band "priceBand", time_to_close_days::float "timeToCloseDays", lost_reason "lostReason", recorded_by "recordedBy", recorded_at "recordedAt" from deal_outcomes where tenant_id = $1 and lead_id = $2`, [tenantId, id]);
  const visitor = lead.anon_id
      ? await q.one(
          `select sessions, page_views "pageViews", total_time_s "totalTimeS", video_completes "videoCompletes", downloads, high_intent_actions "highIntentActions",
                  comparisons, engagement_score::float "engagementScore", rfm_segment "rfmSegment", top_affinity "topAffinity", funnel_stage "funnelStage",
                  primary_device "primaryDevice", geo_city "geoCity", first_source "firstSource", first_campaign "firstCampaign", first_seen "firstSeen", last_seen "lastSeen",
                  has_marketing_consent "hasMarketingConsent", has_analytics_consent "hasAnalyticsConsent"
             from visitor_features where tenant_id = $1 and anon_id = $2`,
          [tenantId, lead.anon_id],
        )
      : null;
  const sessions = await q.q<{ startedAt: Date }>(
      `select session_id "sessionId", started_at "startedAt", duration_s "durationS", page_views "pageViews", path, products, topics, search_terms "searchTerms",
              device, geo_city "geoCity", utm_source "utmSource", utm_medium "utmMedium", utm_campaign "utmCampaign", landing_page "landingPage",
              calc_uses "calcUses", dealer_locator "dealerLocator", whatsapp, comparisons, video_completes "videoCompletes", downloads, form_submits "formSubmits", converted
         from session_rollup
        where tenant_id = $1 and anon_id in (select $2::text where $2::text is not null union select anon_id from identity_links where tenant_id = $1 and identity_id = $3::uuid)
        order by started_at desc limit 60`,
      [tenantId, lead.anon_id, lead.identity_id],
    );
  const created = new Date(lead.created_at).getTime();
  const { anon_id, identity_id, created_at, ...rest } = lead;
  return {
    ...rest,
    phone: opts.mask ? maskPhone(lead.phone) : lead.phone,
    email: opts.mask ? maskEmail(lead.email) : lead.email,
    masked: opts.mask,
    createdAt: created_at,
    hasVisitorProfile: !!anon_id,
    linkedIdentity: !!identity_id,
    outcome,
    events,
    engagement: {
      visitor,
      sessions: sessions.map((s) => ({ ...s, beforeEnquiry: new Date(s.startedAt).getTime() <= created + 1000 })),
    },
  };
}

export async function leadStats(q: Q, tenantId: string) {
  const tz = await tenantTz(q, tenantId);
  const byStatus = await q.q<{ status: string; n: number }>(`select status, count(*)::int n from leads where tenant_id = $1 group by 1`, [tenantId]);
  const byBand = await q.q<{ band: string; n: number }>(`select coalesce(score_band, 'unscored') band, count(*)::int n from leads where tenant_id = $1 and status not in ('won','lost') group by 1`, [tenantId]);
  const kpi = await q.one<Record<string, number | null>>(
      `with w as (
         select * from leads where tenant_id = $1 and assigned_at >= now() - interval '30 days' and sla_due_at is not null
            and (first_contact_at is not null or sla_due_at < now())
       )
       select
         (select count(*)::int from leads where tenant_id = $1 and created_at >= (date_trunc('day', now() at time zone $2) at time zone $2)) "todayCount",
         (select count(*)::int from leads where tenant_id = $1 and created_at >= (date_trunc('day', now() at time zone $2) at time zone $2) - interval '1 day'
             and created_at < (date_trunc('day', now() at time zone $2) at time zone $2)) "yesterdayCount",
         (select count(*)::int from leads where tenant_id = $1 and score_band = 'hot' and status in ('new','assigned') and first_contact_at is null) "hotWaiting",
         (select count(*)::int from leads where tenant_id = $1 and status = 'assigned' and first_contact_at is null and sla_due_at < now()) "overdueNow",
         (select count(*)::int from leads where tenant_id = $1 and escalation_level >= 2 and status in ('new','assigned') and first_contact_at is null) "escalatedToBrand",
         (select count(*)::int from w) "slaMeasured",
         (select count(*)::int from w where first_contact_at is not null and first_contact_at <= sla_due_at) "slaMet",
         (select percentile_cont(0.5) within group (order by ${firstResponseMins()})::float
            from leads where tenant_id = $1 and created_at >= now() - interval '30 days' and ${firstResponseUsable()}) "medianFirstResponseMins",
         (select count(*)::int from deal_outcomes where tenant_id = $1) "outcomes",
         (select avg(case when converted then 1.0 else 0.0 end)::float from deal_outcomes where tenant_id = $1 and recorded_at >= now() - interval '30 days') "winRate30d"`,
      [tenantId, tz],
    );
  const daily = await q.q<{ day: string; n: number; hot: number }>(
      `select to_char(date_trunc('day', created_at at time zone $2), 'YYYY-MM-DD') "day", count(*)::int n, count(*) filter (where score_band = 'hot')::int hot
         from leads where tenant_id = $1 and created_at >= now() - interval '14 days' group by 1 order by 1`,
      [tenantId, tz],
    );
  const products = (await q.q<{ p: string }>(`select distinct product_interest p from leads where tenant_id = $1 and product_interest is not null order by 1 limit 50`, [tenantId])).map((r) => r.p);
  const parked = await q.q<{ flag: string; n: number }>(`select routing_flag flag, count(*)::int n from leads where tenant_id = $1 and status = 'new' and routing_flag is not null group by 1`, [tenantId]);
  const k = kpi ?? {};
  return {
    byStatus: Object.fromEntries(byStatus.map((r) => [r.status, r.n])),
    byBand: Object.fromEntries(byBand.map((r) => [r.band, r.n])),
    todayCount: k.todayCount ?? 0,
    yesterdayCount: k.yesterdayCount ?? 0,
    hotWaiting: k.hotWaiting ?? 0,
    overdueNow: k.overdueNow ?? 0,
    escalatedToBrand: k.escalatedToBrand ?? 0,
    sla: { measured: k.slaMeasured ?? 0, met: k.slaMet ?? 0, compliance: k.slaMeasured ? (k.slaMet ?? 0) / k.slaMeasured : null },
    medianFirstResponseMins: k.medianFirstResponseMins ?? null,
    outcomes: k.outcomes ?? 0,
    winRate30d: k.winRate30d ?? null,
    daily,
    parked: Object.fromEntries(parked.map((r) => [r.flag, r.n])),
    products,
    timezone: tz,
    serverTime: new Date().toISOString(),
  };
}

export async function dealerLeaderboard(q: Q, tenantId: string, days = 30) {
  const tz = await tenantTz(q, tenantId);
  return q.q(
    `with win as (select now() - make_interval(days => $2) since),
     a as (
       select l.dealer_id, count(*)::int assigned,
              count(*) filter (where l.first_contact_at is not null or l.sla_due_at < now())::int measured,
              count(*) filter (where l.first_contact_at is not null and l.first_contact_at <= l.sla_due_at)::int within_sla,
              percentile_cont(0.5) within group (order by extract(epoch from l.first_contact_at - l.assigned_at) / 60) filter (where l.first_contact_at is not null)::float median_mins,
              count(*) filter (where l.status not in ('won','lost'))::int open
         from leads l, win where l.tenant_id = $1 and l.dealer_id is not null and l.assigned_at >= win.since group by 1
     ), o as (
       select l.dealer_id, count(*)::int outcomes, count(*) filter (where o.converted)::int won
         from deal_outcomes o join leads l on l.id = o.lead_id, win
        where o.tenant_id = $1 and o.recorded_at >= win.since and l.dealer_id is not null group by 1
     ), e as (
       select (coalesce(detail->>'fromDealerId', detail->>'dealerId'))::uuid dealer_id, count(*)::int escalations
         from lead_events, win where tenant_id = $1 and kind = 'escalated' and created_at >= win.since
          and coalesce(detail->>'fromDealerId', detail->>'dealerId') ~ '^[0-9a-f-]{36}$' group by 1
     ), t as (
       select dealer_id, count(*)::int today from leads
        where tenant_id = $1 and dealer_id is not null and assigned_at >= (date_trunc('day', now() at time zone $3) at time zone $3) group by 1
     )
     select d.id, d.name, d.city, d.region, d.active, d.sla_minutes "slaMinutes", d.capacity_per_day "capacityPerDay",
            coalesce(a.assigned, 0) assigned, coalesce(a.open, 0) open, coalesce(a.measured, 0) measured, coalesce(a.within_sla, 0) "withinSla",
            case when coalesce(a.measured, 0) > 0 then a.within_sla::float / a.measured end "slaRate",
            a.median_mins "medianResponseMins", coalesce(o.outcomes, 0) outcomes, coalesce(o.won, 0) won,
            case when coalesce(o.outcomes, 0) > 0 then o.won::float / o.outcomes end "conversionRate",
            coalesce(e.escalations, 0) escalations, coalesce(t.today, 0) today
       from dealers d left join a on a.dealer_id = d.id left join o on o.dealer_id = d.id left join e on e.dealer_id = d.id left join t on t.dealer_id = d.id
      where d.tenant_id = $1
      order by d.active desc, (case when coalesce(a.measured, 0) > 0 then a.within_sla::float / a.measured end) desc nulls last, coalesce(a.assigned, 0) desc`,
    [tenantId, days, tz],
  );
}

export async function dealerList(q: Q, tenantId: string) {
  const tz = await tenantTz(q, tenantId);
  return q.q(
    `select d.id, d.name, d.city, d.region, d.pincode, d.phone, d.email, d.capacity_per_day "capacityPerDay", d.sla_minutes "slaMinutes", d.active, d.created_at "createdAt",
            (select count(*)::int from leads l where l.tenant_id = d.tenant_id and l.dealer_id = d.id) "totalLeads",
            (select count(*)::int from leads l where l.tenant_id = d.tenant_id and l.dealer_id = d.id and l.status not in ('won','lost')) "openLeads",
            (select count(*)::int from leads l where l.tenant_id = d.tenant_id and l.dealer_id = d.id and l.assigned_at >= (date_trunc('day', now() at time zone $2) at time zone $2)) "today"
       from dealers d where d.tenant_id = $1 order by d.active desc, d.city, d.name`,
    [tenantId, tz],
  );
}
