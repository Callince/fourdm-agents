-- Google Data Manager API route for Customer Match (service account, no developer token).
--
-- The service-account JSON key itself lives in the vault as credential kind 'google_data_manager'.
-- Everything here is non-secret setup the marketer types in: which Google Ads account the
-- audience belongs to, the Customer Match audience id, and the Customer Match terms
-- acknowledgement (who ticked it and when) — which must survive re-pasting the key.

create table if not exists datamanager_config (
  tenant_id uuid not null primary key references tenants(id) on delete cascade,
  active boolean not null default false,          -- this brand's Google Customer Match route is Data Manager
  operating_account_id text,                      -- Google Ads customer id, digits only
  login_account_id text,                          -- manager (MCC) id, digits only; optional
  audience_id text,                               -- productDestinationId: the Customer list's audience id
  terms_ack_by text,
  terms_ack_at timestamptz,
  last_test_at timestamptz,
  last_test_ok boolean,
  last_test_message text,
  last_request_id text,                           -- Google's requestId from the most recent ingest
  updated_at timestamptz not null default now()
);

alter table datamanager_config enable row level security;
alter table datamanager_config force row level security;
drop policy if exists tenant_isolation on datamanager_config;
create policy tenant_isolation on datamanager_config using (tenant_id = any (app_tenants())) with check (tenant_id = any (app_tenants()));
grant select, insert, update, delete on datamanager_config to app_user;
grant usage on all sequences in schema public to app_user;

-- Which route produced each run. sync_destinations.via already carries the LATEST route
-- ('windsor' | 'google_data_manager' | null for the legacy Ads-API paths); this makes it
-- per-run, so "has the legacy Ads-API Customer Match route ever worked here?" stays answerable
-- after a Data Manager sync succeeds. Written by run.ts for every source.
alter table sync_runs add column if not exists via text;
create index if not exists sync_runs_via on sync_runs (tenant_id, via, status);
