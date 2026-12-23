-- Projections (phase 3): one row per projection run. Phase 5 compares these with what actually happened, so a
-- snapshot is never updated in place — each run adds a row.
create table if not exists projection_snapshots (
  id bigserial primary key,
  tenant_id uuid not null references tenants(id) on delete cascade,
  campaign_id uuid not null,
  run_key text not null,
  months jsonb not null,                         -- ["2027-01", …]
  now_shi int,
  plans jsonb not null,                          -- {fit: {score_curve, traffic, …}, full: {…}}
  keywords jsonb not null default '[]'::jsonb,   -- per-keyword targets and monthly clicks (top 500)
  backtest jsonb,                                -- the 90-day clicks backtest (Gate 3)
  basis jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);
create index if not exists projection_snapshots_campaign on projection_snapshots (campaign_id, created_at desc);
alter table projection_snapshots enable row level security; alter table projection_snapshots force row level security;
drop policy if exists tenant_isolation on projection_snapshots;
create policy tenant_isolation on projection_snapshots using (tenant_id = any (app_tenants())) with check (tenant_id = any (app_tenants()));
grant select, insert, update, delete on projection_snapshots to app_user;
grant usage, select on sequence projection_snapshots_id_seq to app_user;
