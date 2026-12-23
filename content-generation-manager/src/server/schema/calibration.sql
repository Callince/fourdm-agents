-- Live tracking and calibration (phase 5). One row per monthly calibration cycle: projected vs actual for every
-- complete calendar month, the click calibration factor, the retrained win-probability model, the fitted pillar
-- weights and the measured impact of verified changes. A cycle is never edited, except for its sign-off.
create table if not exists calibration_runs (
  id bigserial primary key,
  tenant_id uuid not null references tenants(id) on delete cascade,
  campaign_id uuid not null,
  period text,                                   -- the latest complete month compared ("2027-01"), null = none yet
  status text not null,                          -- complete | no_complete_month | error
  months jsonb not null default '[]'::jsonb,     -- per month: window, projected, actual, error, in_band, keywords
  accuracy jsonb not null default '{}'::jsonb,
  factor jsonb not null default '{}'::jsonb,     -- {status, value, raw, months, modelled_clicks, actual_clicks, applied}
  winprob jsonb not null default '{}'::jsonb,    -- the retraining result (held-out metrics only)
  weights jsonb not null default '{}'::jsonb,    -- the pillar-weight fit for the campaign's category
  impact jsonb not null default '{}'::jsonb,     -- change impact for verified changes
  coverage jsonb not null default '{}'::jsonb,
  actor text not null default 'system',
  signed_off_by text,
  signed_off_at timestamptz,
  signoff_note text,
  created_at timestamptz not null default now()
);
create index if not exists calibration_runs_campaign on calibration_runs (campaign_id, created_at desc);
alter table calibration_runs enable row level security; alter table calibration_runs force row level security;
drop policy if exists tenant_isolation on calibration_runs;
create policy tenant_isolation on calibration_runs using (tenant_id = any (app_tenants())) with check (tenant_id = any (app_tenants()));
grant select, insert, update on calibration_runs to app_user;
grant usage, select on sequence calibration_runs_id_seq to app_user;

-- SHI pillar weights per category, fitted by the calibration cycle (bounded to half–double the starting weights).
-- The score agent uses the newest "ready" row for the campaign's category; each fit adds a row.
create table if not exists shi_weights (
  id bigserial primary key,
  tenant_id uuid not null references tenants(id) on delete cascade,
  category text not null,
  status text not null,                          -- ready | insufficient_data
  weights jsonb not null,
  fit jsonb not null default '{}'::jsonb,
  calibration_id bigint,
  created_at timestamptz not null default now()
);
create index if not exists shi_weights_category on shi_weights (tenant_id, category, created_at desc);
alter table shi_weights enable row level security; alter table shi_weights force row level security;
drop policy if exists tenant_isolation on shi_weights;
create policy tenant_isolation on shi_weights using (tenant_id = any (app_tenants())) with check (tenant_id = any (app_tenants()));
grant select, insert on shi_weights to app_user;
grant usage, select on sequence shi_weights_id_seq to app_user;
