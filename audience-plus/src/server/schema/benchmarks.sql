-- Anonymized cross-tenant benchmarks (module: benchmarks). Idempotent.
--
-- PRIVACY MODEL — these tables are deliberately NOT tenant tables:
--  * No tenant_id, no brand name, no dealer/lead ids, no raw rows. A contribution row holds only
--    category, metric, month, a value, the sample size behind it, and two keyed pseudonyms:
--      contributor = HMAC-SHA256(secret, tenant id)   (lets a tenant's own rows be replaced/deleted)
--      cohort      = HMAC-SHA256(secret, agency id)   (lets a viewer's own agency be left out of its peer pool)
--    The secret lives outside the database (AUDIENCE_BENCH_SECRET, or derived from the vault KEK),
--    so a dump of this table cannot be joined back to tenants.
--  * app_user has NO grant on bench_contributions / bench_aggregates, and RLS is forced with no
--    policy (deny-all for any role that does not bypass RLS). Tenants read benchmarks only through
--    bench_peer_stats(), which enforces every publication rule and never returns a single
--    contributor's value, a contributor count per brand, or a pooled sample size.

create table if not exists bench_contributions (
  contributor text not null,                 -- HMAC(tenant id); never the id itself
  cohort text not null,                      -- HMAC(agency id)
  category text not null,                    -- controlled taxonomy key (src/server/benchmarks/catalog.ts)
  metric text not null,
  period date not null,                      -- month start; value covers the trailing 3 months ending that month
  value double precision not null,
  n int not null check (n >= 0),             -- sample size the value rests on
  demo boolean not null default false,       -- from a demo tenant or a synthetic peer: pooled only for demo viewers
  synthetic boolean not null default false,  -- written by seedDemoPeers (no tenant behind it)
  computed_at timestamptz not null default now(),
  primary key (contributor, category, metric, period)
);
create index if not exists bench_contributions_pool on bench_contributions (category, demo, metric, period);
alter table bench_contributions enable row level security;
alter table bench_contributions force row level security;
revoke all on bench_contributions from public;
revoke all on bench_contributions from app_user;

-- Platform-wide snapshot written by recomputeAggregates() (ops view of the network effect:
-- which category pools are unlocked). Global pools, not per-viewer. Not readable by app_user.
create table if not exists bench_aggregates (
  category text not null,
  demo_pool boolean not null,
  metric text not null,
  period date not null,
  contributors int not null,
  eligible int not null,
  pooled_n bigint not null,
  published boolean not null,
  reason text,
  p25 double precision, p50 double precision, p75 double precision,
  computed_at timestamptz not null default now(),
  primary key (category, demo_pool, metric, period)
);
alter table bench_aggregates enable row level security;
alter table bench_aggregates force row level security;
revoke all on bench_aggregates from public;
revoke all on bench_aggregates from app_user;

-- Publication rules. k may be raised (never below 3); max_share is the dominance ceiling.
create table if not exists bench_config (
  id boolean primary key default true check (id),
  k int not null default 5 check (k >= 3),
  max_share double precision not null default 0.5 check (max_share > 0 and max_share <= 0.5),
  updated_at timestamptz not null default now()
);
insert into bench_config (id) values (true) on conflict (id) do nothing;

-- Per-metric rules: a contributor's value is excluded unless it rests on at least min_n
-- observations; published percentiles are rounded to round_to. Mirrors METRICS in catalog.ts
-- (bench-test asserts they agree).
create table if not exists bench_metrics (
  metric text primary key,
  min_n int not null check (min_n >= 1),
  round_to double precision not null check (round_to > 0)
);
insert into bench_metrics (metric, min_n, round_to) values
  ('lead_to_sale_rate', 30, 0.01),
  ('time_to_close_days', 30, 0.5),
  ('first_response_mins', 30, 1),
  ('sla_compliance', 30, 0.01),
  ('outcome_coverage', 30, 0.01),
  ('hot_close_rate', 30, 0.01),
  ('hot_cold_lift', 30, 0.1),
  ('engaged_session_rate', 30, 0.01),
  ('form_completion_rate', 30, 0.01),
  ('marketing_consent_rate', 30, 0.01),
  ('cost_per_sale', 30, 500),
  ('lost_share_price', 30, 0.01),
  ('lost_share_competitor', 30, 0.01),
  ('lost_share_no_response', 30, 0.01),
  ('lost_share_financing', 30, 0.01),
  ('lost_share_timing', 30, 0.01),
  ('lost_share_product', 30, 0.01)
on conflict (metric) do update set min_n = excluded.min_n, round_to = excluded.round_to;

-- Rules are not sensitive; the page shows them.
grant select on bench_config, bench_metrics to app_user;

-- ─── bench_pool: the ONE place the publication rules live ───
-- Pools one category (demo or real rows — never mixed), optionally leaving one agency cohort out.
--   eligible   = contributors whose own value rests on n >= min_n (others are excluded)
--   published  = eligible >= k AND no eligible contributor holds > max_share of the pooled n
--   p25/p50/p75 returned only when published, rounded to the metric's precision. No min/max.
-- Internal: execute is revoked from everyone; app_user reaches it only via bench_peer_stats().
drop function if exists bench_peer_stats(uuid, text);
drop function if exists bench_pool(text, boolean, text, date);
create function bench_pool(p_category text, p_demo boolean, p_exclude_cohort text, p_period date)
returns table (metric text, period date, contributors int, eligible int, pooled_n bigint, published boolean, reason text,
               p25 double precision, p50 double precision, p75 double precision)
language sql stable security definer set search_path = public, pg_temp as $$
  with cfg as (select k, max_share from bench_config where id),
  base as (
    select c.metric, c.period, c.value, c.n, (c.n >= coalesce(m.min_n, 30)) ok, coalesce(m.round_to, 0.01) round_to
      from bench_contributions c left join bench_metrics m on m.metric = c.metric
     where c.category = p_category and c.demo = p_demo
       and (p_exclude_cohort is null or c.cohort <> p_exclude_cohort)
       and (p_period is null or c.period = p_period)
  ),
  agg as (
    select b.metric, b.period,
           count(*)::int contributors,
           count(*) filter (where b.ok)::int eligible,
           coalesce(sum(b.n) filter (where b.ok), 0)::bigint pooled_n,
           coalesce(max(b.n) filter (where b.ok), 0)::bigint max_n,
           percentile_cont(0.25) within group (order by b.value) filter (where b.ok) q1,
           percentile_cont(0.50) within group (order by b.value) filter (where b.ok) q2,
           percentile_cont(0.75) within group (order by b.value) filter (where b.ok) q3,
           max(b.round_to) round_to
      from base b group by b.metric, b.period
  ),
  ruled as (
    select a.*, (a.eligible >= cfg.k and a.max_n <= cfg.max_share * a.pooled_n) pub,
           case when a.eligible < cfg.k then (case when a.contributors >= cfg.k then 'min_n' else 'k' end)
                when a.max_n > cfg.max_share * a.pooled_n then 'dominance' end why
      from agg a, cfg
  )
  select r.metric, r.period, r.contributors, r.eligible, r.pooled_n, r.pub, r.why,
         case when r.pub then (round((r.q1 / r.round_to)::numeric) * r.round_to::numeric)::float8 end,
         case when r.pub then (round((r.q2 / r.round_to)::numeric) * r.round_to::numeric)::float8 end,
         case when r.pub then (round((r.q3 / r.round_to)::numeric) * r.round_to::numeric)::float8 end
    from ruled r
$$;
revoke all on function bench_pool(text, boolean, text, date) from public;

-- ─── bench_peer_stats: the only benchmark read app_user can make ───
-- Checks the tenant is in the request's authorized list, that it has opted in (give-to-get),
-- takes its category and demo flag from the tenants row (a real tenant can never be handed the
-- synthetic demo pool), and leaves the caller's own agency cohort out of the pool. Returns no
-- per-contributor values and no pooled n.
create function bench_peer_stats(p_tenant uuid, p_cohort text)
returns table (metric text, period date, peers int, eligible int, published boolean, reason text,
               p25 double precision, p50 double precision, p75 double precision, demo_pool boolean, category text)
language plpgsql stable security definer set search_path = public, pg_temp as $$
#variable_conflict use_column
declare v_cat text; v_opt boolean; v_demo boolean;
begin
  if p_tenant is null or not (p_tenant = any (app_tenants())) then
    raise exception 'benchmarks: tenant is not in the authorized list' using errcode = '42501';
  end if;
  if p_cohort is null or length(p_cohort) <> 64 then
    raise exception 'benchmarks: cohort pseudonym required' using errcode = '22023';
  end if;
  select t.settings #>> '{benchmarks,category}', coalesce((t.settings #>> '{benchmarks,optIn}')::boolean, false), t.is_demo
    into v_cat, v_opt, v_demo from tenants t where t.id = p_tenant;
  if not coalesce(v_opt, false) or v_cat is null then return; end if;
  return query
    select p.metric, p.period, p.contributors, p.eligible, p.published, p.reason, p.p25, p.p50, p.p75, v_demo, v_cat
      from bench_pool(v_cat, v_demo, p_cohort, null) p;
end $$;
revoke all on function bench_peer_stats(uuid, text) from public;
grant execute on function bench_peer_stats(uuid, text) to app_user;
