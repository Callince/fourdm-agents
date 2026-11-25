-- Connect slice (S3). Idempotent.

-- Per-connection settings and the last pull: {lead_events: [..], last_pull: {at, ok, rows, from, to, message}}
alter table connections add column if not exists config jsonb not null default '{}';

-- Daily organic rows for the brand's Facebook Page / Instagram profile (connection `meta_pages`).
-- Metrics are nullable on purpose: a metric the source did not return is unknown, not zero.
create table if not exists social_rows (
  id bigserial primary key,
  tenant_id uuid not null references tenants(id) on delete cascade,
  source text not null,                           -- windsor | direct | oauth
  platform text not null,                         -- facebook | instagram
  account_id text not null default '',
  account_name text not null default '',
  date date not null,
  reach float8,
  impressions float8,
  engagements float8,
  followers float8,                               -- total followers on that day, when exposed
  new_followers float8,
  profile_views float8,
  pulled_at timestamptz not null default now()
);
create index if not exists social_rows_tenant_date on social_rows (tenant_id, platform, date);

alter table social_rows enable row level security; alter table social_rows force row level security;
drop policy if exists tenant_isolation on social_rows;
create policy tenant_isolation on social_rows using (tenant_id = any (app_tenants())) with check (tenant_id = any (app_tenants()));
grant select, insert, update, delete on social_rows to app_user;
grant usage on all sequences in schema public to app_user;

-- Every data pull, however it was started (manual | connect | builder | daily), with what came back.
create table if not exists pull_runs (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references tenants(id) on delete cascade,
  trigger text not null default 'manual',
  days int,
  started_at timestamptz not null default now(),
  finished_at timestamptz,
  ok boolean not null default false,
  rows jsonb not null default '{}',
  messages jsonb not null default '[]',
  error text
);
create index if not exists pull_runs_tenant on pull_runs (tenant_id, started_at desc);
alter table pull_runs enable row level security; alter table pull_runs force row level security;
drop policy if exists tenant_isolation on pull_runs;
create policy tenant_isolation on pull_runs using (tenant_id = any (app_tenants())) with check (tenant_id = any (app_tenants()));
grant select, insert, update, delete on pull_runs to app_user;
