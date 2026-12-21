-- Segments & nurture (slice C2). Loads after m_measure.sql. Idempotent.
-- One fitted segmentation per brief × period × comparison. `result` is the whole computed board (profiles, comparison of
-- methods, map, movement, propensity, learnings, nurture programme) exactly as Python returned it.
create table if not exists seg_fits (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references tenants(id) on delete cascade,
  campaign_id uuid not null references campaigns(id) on delete cascade,
  from_date date not null, to_date date not null, compare_mode text not null default 'prev',
  level text not null default 'cell',               -- cell (groups of visits) | user (BigQuery export)
  method text not null default '', chosen text not null default 'baseline', k int,
  result jsonb not null, model_id uuid, ms int, created_at timestamptz not null default now(),
  unique (campaign_id, from_date, to_date, compare_mode)
);
-- The segments of a fit. `name` starts as the rule-written draft and can be edited by an analyst; an edited name is
-- carried to the next fit when a segment with the same key appears again.
create table if not exists seg_segments (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references tenants(id) on delete cascade,
  campaign_id uuid not null references campaigns(id) on delete cascade,
  fit_id uuid not null references seg_fits(id) on delete cascade,
  idx int not null, key text not null, draft_name text not null, name text not null, name_edited boolean not null default false,
  tier text not null default '', size float8, share float8, key_event_rate float8,
  unique (fit_id, idx)
);
create index if not exists seg_segments_campaign on seg_segments (campaign_id, key);

do $$
declare t text;
begin
  foreach t in array array['seg_fits','seg_segments'] loop
    execute format('alter table %I enable row level security', t);
    execute format('alter table %I force row level security', t);
    execute format('drop policy if exists tenant_isolation on %I', t);
    execute format('create policy tenant_isolation on %I using (tenant_id = any (app_tenants())) with check (tenant_id = any (app_tenants()))', t);
    execute format('grant select, insert, update, delete on %I to app_user', t);
  end loop;
end $$;
grant usage on all sequences in schema public to app_user;
