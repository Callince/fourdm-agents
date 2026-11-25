import "server-only";
import type { Q } from "@/server/db";
import type { EffectiveConfig } from "./types";

/**
 * Everything the S2S engine needs, read in ONE transaction from the rollup layer (session_rollup,
 * visitor_features, event_rollup), leads + identity_links + deal_outcomes, and search_visibility.
 * All aggregation that can happen in SQL happens here; the engine only sees weekly counts and one
 * compact row per lead.
 */

export const ORGANIC = `(s.utm_medium = 'organic' or (s.utm_source is null and s.referrer ~* '(google|bing|duckduckgo|yahoo)\\.'))`;
export const INTENT = `(s.dealer_locator > 0 or s.calc_uses > 0 or s.form_starts > 0)`;
const HISTORY_WEEKS = 104;

export type WeeklyAgg = { week: string; region: string; topic: string; n: number };
export type VisAgg = { source: string; topic: string; region: string; week: string; vis: number | null; pos: number | null; interest: number | null; rows: number; last: string };
export type Buyer = {
  id: string;
  region: string;
  leadAt: string;
  leadWeek: string;
  converted: boolean | null;
  closedAt: string | null;
  closeWeek: string | null;
  firstOrganicAt: string | null;
  firstSessionAt: string | null;
  firstIntentAt: string | null;
  /** topic → number of pre-lead sessions that touched it (configured topics only). */
  topics: Record<string, number>;
};

export type Inputs = {
  asOf: string;
  currentWeek: string;
  timezone: string;
  topics: Record<string, string[]>;
  regions: string[];
  isDefaultConfig: boolean;
  cadence: EffectiveConfig["cadence"];
  isDemoTenant: boolean;
  visibility: VisAgg[];
  organic: WeeklyAgg[];
  organicTotal: WeeklyAgg[];
  /** Organic sessions that researched ANY tracked topic (distinct sessions). */
  researchTotal: WeeklyAgg[];
  /** Intent sessions (distinct) from visitors who had at least one organic-search research session. */
  intentTotal: WeeklyAgg[];
  intent: WeeklyAgg[];
  buyers: Buyer[];
  firstSessionWeek: string | null;
  counts: { leads: number; outcomes: number; awaitingOutcome: number };
};

const iso = (v: unknown) => (v == null ? null : v instanceof Date ? v.toISOString() : new Date(String(v)).toISOString());

export async function loadInputs(q: Q, tenantId: string, cfg: EffectiveConfig): Promise<Inputs> {
  const tz = cfg.timezone || "Asia/Kolkata";
  const topicKeys = Object.keys(cfg.topics);
  // Embedded Postgres has no autovacuum/ANALYZE, so every estimate is "1 row" and the planner picks nested
  // loops across thousands of sessions (tens of seconds). Hash joins are right for every query below;
  // SET LOCAL scopes this to the current transaction only.
  await q.q(`set local enable_nestloop = off`);
  const head = (await q.one<{ cur: string; since: string; ms: number }>(
    `select date_trunc('week', now() at time zone $1)::date::text cur,
            (date_trunc('week', now() at time zone $1) - make_interval(weeks => $2))::date::text since,
            (extract(epoch from now()) * 1000)::float8 ms`,
    [tz, HISTORY_WEEKS],
  ))!;
  const since = head.since;
  const wk = (col: string) => `date_trunc('week', ${col} at time zone $2)::date::text`;

  const organic = await q.q<WeeklyAgg>(
    `select ${wk("s.started_at")} week, coalesce(s.geo_region, '') region, u.topic, count(*)::int n
       from session_rollup s, lateral (select distinct x from unnest(s.topics || s.products) x) u(topic)
      where s.tenant_id = $1 and s.started_at >= $3::date and ${ORGANIC} and u.topic = any($4::text[])
      group by 1, 2, 3`,
    [tenantId, tz, since, topicKeys],
  );
  const organicTotal = await q.q<WeeklyAgg>(
    `select ${wk("s.started_at")} week, coalesce(s.geo_region, '') region, '*' topic, count(*)::int n
       from session_rollup s where s.tenant_id = $1 and s.started_at >= $3::date and ${ORGANIC} group by 1, 2`,
    [tenantId, tz, since],
  );
  const researchTotal = await q.q<WeeklyAgg>(
    `select ${wk("s.started_at")} week, coalesce(s.geo_region, '') region, '+' topic, count(*)::int n
       from session_rollup s where s.tenant_id = $1 and s.started_at >= $3::date and ${ORGANIC} and (s.topics || s.products) && $4::text[] group by 1, 2`,
    [tenantId, tz, since, topicKeys],
  );
  // Intent sessions from visitors whose research covers the topic (affinity = topics ∪ products over their sessions).
  const intent = await q.q<WeeklyAgg>(
    `with si as materialized (
        select s.anon_id, ${wk("s.started_at")} week, coalesce(s.geo_region, '') region
          from session_rollup s where s.tenant_id = $1 and s.started_at >= $3::date and ${INTENT}
      ), vk as materialized (
        select vf.anon_id, k from visitor_features vf, jsonb_object_keys(vf.affinity) k
         where vf.tenant_id = $1 and k = any($4::text[]) and vf.anon_id in (select anon_id from si)
      )
      select si.week, si.region, vk.k topic, count(*)::int n from si join vk on vk.anon_id = si.anon_id group by 1, 2, 3`,
    [tenantId, tz, since, topicKeys],
  );
  const intentTotal = await q.q<WeeklyAgg>(
    `with rv as materialized (
        select distinct s.anon_id from session_rollup s
         where s.tenant_id = $1 and s.started_at >= $3::date and ${ORGANIC} and (s.topics || s.products) && $4::text[]
      ), si as materialized (
        select s.anon_id, ${wk("s.started_at")} week, coalesce(s.geo_region, '') region
          from session_rollup s where s.tenant_id = $1 and s.started_at >= $3::date and ${INTENT}
      )
      select si.week, si.region, '+' topic, count(*)::int n from si join rv on rv.anon_id = si.anon_id group by 1, 2`,
    [tenantId, tz, since, topicKeys],
  );
  const firstSession = await q.one<{ w: string | null }>(
    `select ${wk("min(s.started_at)")} w from session_rollup s where s.tenant_id = $1 and s.started_at >= $3::date`,
    [tenantId, tz, since],
  );

  // One row per lead: region, outcome, first organic / any / intent session before the lead, and the
  // configured topics its buyer researched before converting (identity-linked sessions).
  const raw = await q.q<{
    id: string; region: string; created_at: Date; converted: boolean | null; recorded_at: Date | null;
    first_org: Date | null; first_any: Date | null; first_intent: Date | null; topics: Record<string, number>; lead_wk: string; close_wk: string | null;
  }>(
    `with l as materialized (
        select id, anon_id, identity_id, coalesce(region, '') region, created_at from leads where tenant_id = $1 and created_at >= $3::date
      ), la as materialized (
        select l.id lead_id, l.anon_id, l.created_at from l where l.anon_id is not null
        union
        select l.id, il.anon_id, l.created_at from l join identity_links il on il.tenant_id = $1 and il.identity_id = l.identity_id
      ), s0 as materialized (
        select s.anon_id, s.session_id, s.started_at, s.topics || s.products tp, ${ORGANIC} org, ${INTENT} intent
          from session_rollup s
         where s.tenant_id = $1 and s.started_at >= $3::date and s.anon_id in (select anon_id from la)
      ), ss as materialized (
        select la.lead_id, s0.session_id, s0.started_at, s0.tp, s0.org, s0.intent
          from la join s0 on s0.anon_id = la.anon_id
         where s0.started_at <= la.created_at + interval '5 minutes'
      ), agg as (
        select lead_id, min(started_at) filter (where org) first_org, min(started_at) first_any, min(started_at) filter (where intent) first_intent
          from ss group by 1
      ), tp as (
        select lead_id, jsonb_object_agg(topic, n) topics from (
          select lead_id, t topic, count(distinct session_id)::int n from ss, unnest(ss.tp) t where t = any($4::text[]) group by 1, 2
        ) x group by 1
      )
      select l.id, l.region, l.created_at, d.converted, d.recorded_at, a.first_org, a.first_any, a.first_intent,
             coalesce(tp.topics, '{}'::jsonb) topics,
             ${wk("l.created_at")} lead_wk,
             case when d.recorded_at is null then null else ${wk("d.recorded_at")} end close_wk
        from l
        left join deal_outcomes d on d.lead_id = l.id and d.tenant_id = $1
        left join agg a on a.lead_id = l.id
        left join tp on tp.lead_id = l.id`,
    [tenantId, tz, since, topicKeys],
  );
  const buyers: Buyer[] = raw.map((r) => ({
    id: r.id,
    region: r.region,
    leadAt: iso(r.created_at)!,
    leadWeek: r.lead_wk,
    converted: r.converted,
    closedAt: iso(r.recorded_at),
    closeWeek: r.close_wk,
    firstOrganicAt: iso(r.first_org),
    firstSessionAt: iso(r.first_any),
    firstIntentAt: iso(r.first_intent),
    topics: r.topics ?? {},
  }));

  const visibility = (
    await q.q<Omit<VisAgg, "last"> & { last: Date }>(
      `select source, topic, region, week::text week, avg(visibility)::float vis, avg(position)::float pos, avg(interest)::float interest,
              count(*)::int rows, max(fetched_at) last
         from search_visibility where tenant_id = $1 and week >= $2::date and topic = any($3::text[])
        group by 1, 2, 3, 4`,
      [tenantId, since, topicKeys],
    )
  ).map((v) => ({ ...v, last: iso(v.last)! }));

  const counts = (await q.one<{ leads: number; outcomes: number; awaiting: number }>(
    `select count(*)::int leads, count(d.lead_id)::int outcomes,
            count(*) filter (where d.lead_id is null and l.created_at < now() - interval '30 days')::int awaiting
       from leads l left join deal_outcomes d on d.lead_id = l.id where l.tenant_id = $1 and l.created_at >= $2::date`,
    [tenantId, since],
  ))!;

  return {
    asOf: new Date(head.ms).toISOString(),
    currentWeek: head.cur,
    timezone: tz,
    topics: cfg.topics,
    regions: cfg.regions,
    isDefaultConfig: cfg.isDefault,
    cadence: cfg.cadence,
    isDemoTenant: cfg.isDemo,
    visibility,
    organic,
    organicTotal,
    researchTotal,
    intentTotal,
    intent,
    buyers,
    firstSessionWeek: firstSession?.w ?? null,
    counts: { leads: counts.leads, outcomes: counts.outcomes, awaitingOutcome: counts.awaiting },
  };
}
