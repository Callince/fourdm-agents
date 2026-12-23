-- Paid-tool spend ledger and the per-run budget (lead-owned). Idempotent.
alter table campaigns add column if not exists dfs_budget_usd float8 not null default 3;   -- hard paid-data limit (Apify + DataForSEO) for one builder run

create table if not exists provider_spend (
  id bigserial primary key,
  tenant_id uuid not null references tenants(id) on delete cascade,
  campaign_id uuid,
  run_id text not null,                            -- a builder run id, or 'day:YYYY-MM-DD' for scheduled work outside a run
  agent text not null default '',
  provider text not null,
  endpoint text not null,
  est_usd float8,                                  -- what was reserved before the call
  cost_usd float8,                                 -- what the provider reported charging (null when it reported nothing)
  at timestamptz not null default now()
);
create index if not exists provider_spend_run on provider_spend (tenant_id, run_id);
create index if not exists provider_spend_campaign_at on provider_spend (campaign_id, at desc);   -- budget panel: latest run of a campaign
alter table provider_spend enable row level security; alter table provider_spend force row level security;
drop policy if exists tenant_isolation on provider_spend;
create policy tenant_isolation on provider_spend using (tenant_id = any (app_tenants())) with check (tenant_id = any (app_tenants()));
grant select, insert, update, delete on provider_spend to app_user;
grant usage on all sequences in schema public to app_user;

alter table campaigns alter column dfs_budget_usd set default 3;
