-- Search-to-Sale Index (flagship). Market search visibility × first-party behaviour × dealer close-outs.
-- Idempotent: runs on every boot after schema.sql. Config lives in tenants.settings.s2s (no table).

-- Weekly market visibility per keyword × region. region = 'IN' (national) or an Indian state name that matches
-- leads.region / session_rollup.geo_region. week = the Monday that starts the ISO week.
-- Row-level `visibility` is the row's own contribution: rank score (CTR-weighted, 0–100) for SERP/Ahrefs rows,
-- Trends interest (0–100) for Trends rows, the composite for 'demo' rows. The engine composes them per topic.
create table if not exists search_visibility (
  tenant_id uuid not null references tenants(id) on delete cascade,
  source text not null check (source in ('dataforseo_serp','dataforseo_trends','ahrefs','demo')),
  topic text not null,
  keyword text not null,
  region text not null default 'IN',
  week date not null,
  position double precision,
  visibility double precision,
  interest double precision,
  search_volume double precision,
  fetched_at timestamptz not null default now(),
  primary key (tenant_id, source, keyword, region, week)
);
create index if not exists search_visibility_topic on search_visibility (tenant_id, topic, region, week);

-- One row per collection run (market data pulls). cost_usd is what the provider billed (DataForSEO reports it per call).
create table if not exists s2s_runs (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references tenants(id) on delete cascade,
  kind text not null default 'collect',
  started_at timestamptz not null default now(),
  finished_at timestamptz,
  status text not null default 'running' check (status in ('running','ok','partial','failed','skipped')),
  cost_usd double precision not null default 0,
  notes jsonb not null default '{}'
);
create index if not exists s2s_runs_tenant on s2s_runs (tenant_id, started_at desc);

-- Latest computed index (the page loads this instead of recomputing). A short history is kept for the trend.
create table if not exists s2s_results (
  tenant_id uuid not null references tenants(id) on delete cascade,
  computed_at timestamptz not null default now(),
  payload jsonb not null,
  primary key (tenant_id, computed_at)
);

do $$
declare t text;
begin
  foreach t in array array['search_visibility','s2s_runs','s2s_results'] loop
    execute format('alter table %I enable row level security', t);
    execute format('alter table %I force row level security', t);
    execute format('drop policy if exists tenant_isolation on %I', t);
    execute format('create policy tenant_isolation on %I using (tenant_id = any (app_tenants())) with check (tenant_id = any (app_tenants()))', t);
    execute format('grant select, insert, update, delete on %I to app_user', t);
  end loop;
end $$;
grant usage on all sequences in schema public to app_user;
