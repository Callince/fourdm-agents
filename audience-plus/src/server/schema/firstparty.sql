-- First-party site data pulled through Windsor.ai (GA4, Search Console) — and the insight engine's output.
-- Idempotent: runs on every boot after schema.sql.
--
-- WHY THIS EXISTS
--   Audience+ used to need its own tag on the brand's site before it could say anything about on-site
--   behaviour. Most Indian dealer brands cannot get a tag deployed quickly, but almost all of them
--   already have GA4 and Search Console, and Windsor.ai already brokers both. So the same key that
--   pulls ad spend now pulls the brand's own site and search data, with ZERO code on the client's site.
--
-- THE DIMENSION-KEYED SHAPE
--   GA4 can be sliced a dozen ways. Storing a wide cross-product (date × channel × source × device ×
--   region × page) explodes to millions of rows and is mostly empty. Instead each row carries ONE
--   dimension name and value, so a pull is one Windsor call per dimension and every dimension
--   independently partitions the same session total. Summing any single `dim` gives the period total;
--   mixing two in one SUM would double count, which `siteTotals()` is careful never to do.

-- GA4 daily metrics, one row per (property, date, dimension, value).
create table if not exists site_daily (
  tenant_id uuid not null references tenants(id) on delete cascade,
  account_id text not null,
  account_name text not null default '',
  date date not null,
  dim text not null check (dim in ('channel','source_medium','landing_page','region','device','total')),
  val text not null,
  sessions double precision not null default 0,
  engaged_sessions double precision not null default 0,
  users double precision not null default 0,
  new_users double precision not null default 0,
  views double precision not null default 0,
  conversions double precision not null default 0,
  duration_s double precision not null default 0,
  pulled_at timestamptz not null default now(),
  primary key (tenant_id, account_id, date, dim, val)
);
create index if not exists site_daily_dim on site_daily (tenant_id, dim, date);

-- Search Console daily, one row per (site, date, dimension, value). Query-level lives in search_query
-- because query × date over 90 days is tens of thousands of rows for almost no analytical gain.
create table if not exists search_daily (
  tenant_id uuid not null references tenants(id) on delete cascade,
  site text not null,
  date date not null,
  dim text not null check (dim in ('branded','device','country','total')),
  val text not null,
  clicks double precision not null default 0,
  impressions double precision not null default 0,
  position double precision,
  pulled_at timestamptz not null default now(),
  primary key (tenant_id, site, date, dim, val)
);
create index if not exists search_daily_dim on search_daily (tenant_id, dim, date);

-- Search Console query level, aggregated over the pull window (not per day).
create table if not exists search_query (
  tenant_id uuid not null references tenants(id) on delete cascade,
  site text not null,
  window_from date not null,
  window_to date not null,
  query text not null,
  branded boolean,
  clicks double precision not null default 0,
  impressions double precision not null default 0,
  position double precision,
  pulled_at timestamptz not null default now(),
  primary key (tenant_id, site, window_from, query)
);
create index if not exists search_query_clicks on search_query (tenant_id, site, clicks desc);

-- One row per insight-engine run (the Python worker). Kept for provenance: every number in the app
-- can be traced to the run that produced it.
create table if not exists insight_runs (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references tenants(id) on delete cascade,
  started_at timestamptz not null default now(),
  finished_at timestamptz,
  status text not null default 'running' check (status in ('running','ok','partial','failed')),
  engine text not null default 'python',
  scenarios int not null default 0,
  reportable int not null default 0,
  notes jsonb not null default '{}'
);
create index if not exists insight_runs_tenant on insight_runs (tenant_id, started_at desc);

-- The latest result per scenario. `status` is the gate verdict, and it is the only thing the UI trusts
-- when deciding whether a number may be shown to a client:
--   reportable   — passed its gate; safe to put in front of the brand
--   held         — computed but failed a gate (too few samples, not significant, model below AUC floor)
--   insufficient — the inputs do not exist yet (no leads, no outcomes, no GA4)
--   error        — the scenario raised; `payload.error` says what
create table if not exists insights (
  tenant_id uuid not null references tenants(id) on delete cascade,
  scenario text not null,
  run_id uuid references insight_runs(id) on delete set null,
  computed_at timestamptz not null default now(),
  status text not null check (status in ('reportable','held','insufficient','error')),
  headline text not null default '',
  value double precision,
  unit text,
  ci_low double precision,
  ci_high double precision,
  p_value double precision,
  n_total integer,
  payload jsonb not null default '{}',
  primary key (tenant_id, scenario)
);

do $$
declare t text;
begin
  foreach t in array array['site_daily','search_daily','search_query','insight_runs','insights'] loop
    execute format('alter table %I enable row level security', t);
    execute format('alter table %I force row level security', t);
    execute format('drop policy if exists tenant_isolation on %I', t);
    execute format('create policy tenant_isolation on %I using (tenant_id = any (app_tenants())) with check (tenant_id = any (app_tenants()))', t);
    execute format('grant select, insert, update, delete on %I to app_user', t);
  end loop;
end $$;
grant usage on all sequences in schema public to app_user;
