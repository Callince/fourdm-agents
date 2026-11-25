-- Festival / wedding-season calendar (data input for Festival Timing).
-- Idempotent: runs on every boot after schema.sql.
-- Each brand gets its OWN copy of the reference calendar (seeded on first use), so a brand can
-- edit, verify or disable events without affecting any other brand.
-- regions: Indian state names exactly as in leads.region / session_rollup.geo_region; 'ALL' = national.
-- start_date / end_date are inclusive calendar dates (IST). The API exposes them as start / end.

create table if not exists calendar_events (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references tenants(id) on delete cascade,
  key text not null,
  name text not null,
  start_date date not null,
  end_date date not null,
  regions text[] not null default '{ALL}',
  kind text not null check (kind in ('festival','wedding_season','sale','custom','launch','subsidy')),
  purchase boolean not null default false,
  source text not null default 'custom' check (source in ('reference','custom','calendarific','csv')),
  verified boolean not null default false,
  enabled boolean not null default true,
  note text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (tenant_id, key),
  check (end_date >= start_date)
);
create index if not exists calendar_events_dates on calendar_events (tenant_id, start_date);

-- One row per brand once the reference calendar has been copied in (so deleting every event
-- never silently re-seeds), plus the last import summary for the Settings panel.
create table if not exists calendar_state (
  tenant_id uuid primary key references tenants(id) on delete cascade,
  seeded_at timestamptz not null default now(),
  reference_count int not null default 0,
  last_import jsonb not null default '{}'
);

do $$
declare t text;
begin
  foreach t in array array['calendar_events','calendar_state'] loop
    execute format('alter table %I enable row level security', t);
    execute format('alter table %I force row level security', t);
    execute format('drop policy if exists tenant_isolation on %I', t);
    execute format('create policy tenant_isolation on %I using (tenant_id = any (app_tenants())) with check (tenant_id = any (app_tenants()))', t);
    execute format('grant select, insert, update, delete on %I to app_user', t);
  end loop;
end $$;
grant usage on all sequences in schema public to app_user;
