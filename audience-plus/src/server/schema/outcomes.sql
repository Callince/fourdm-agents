-- Outcome capture (DealOutcome feedback loop): dealer close-out links, DMS/CRM webhook + CSV
-- idempotency log, the unmatched-outcome inbox. Idempotent: runs on every boot after schema.sql.

-- Optional delivery date a dealer (or the DMS) reports after a win.
alter table deal_outcomes add column if not exists delivered_on date;
create index if not exists deal_outcomes_tenant_recorded on deal_outcomes (tenant_id, recorded_at desc);
create index if not exists leads_tenant_created on leads (tenant_id, created_at);

-- Per-dealer, revocable, expiring close-out link (/d/<token>). Only the SHA-256 of the token is
-- used for lookup; the token itself is kept sealed under the tenant's vault key so an admin can
-- re-copy / re-share the link without rotating it.
create table if not exists dealer_portal_tokens (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references tenants(id) on delete cascade,
  dealer_id uuid not null references dealers(id) on delete cascade,
  token_hash text not null unique,
  token_sealed text not null,
  key_version int not null,
  created_by text,
  created_at timestamptz not null default now(),
  expires_at timestamptz not null,
  revoked_at timestamptz,
  revoked_by text,
  last_used_at timestamptz,
  use_count int not null default 0,
  update_count int not null default 0
);
create index if not exists dealer_portal_tokens_dealer on dealer_portal_tokens (tenant_id, dealer_id, created_at desc);

-- Idempotency log for every externally-sourced outcome row (webhook + CSV), keyed on external_id.
create table if not exists outcome_ingest (
  tenant_id uuid not null references tenants(id) on delete cascade,
  external_id text not null,
  source text not null,                       -- webhook | csv
  result text not null,                       -- processing | matched | unmatched | error
  lead_id uuid references leads(id) on delete set null,
  matched_by text,                            -- lead_id | phone | email | manual
  detail jsonb not null default '{}',         -- non-PII fields of the row (status, band, reason, dates, dealer_ref)
  error text,
  received_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  primary key (tenant_id, external_id)
);

-- Outcomes that could not be matched to a lead, kept for manual matching. Identifiers are kept
-- only as SHA-256 (for re-matching) and a masked display form.
create table if not exists outcome_inbox (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references tenants(id) on delete cascade,
  external_id text not null,
  source text not null,
  converted boolean not null,
  price_band text,
  lost_reason text,
  closed_at timestamptz,
  delivered_on date,
  dealer_ref text,
  dealer_id uuid references dealers(id) on delete set null,
  lead_ref text,
  phone_sha256 text,
  email_sha256 text,
  phone_masked text,
  email_masked text,
  reason text not null,
  state text not null default 'pending' check (state in ('pending','matched','dismissed')),
  matched_lead_id uuid references leads(id) on delete set null,
  resolved_by text,
  resolved_at timestamptz,
  attempts int not null default 1,
  created_at timestamptz not null default now()
);
create index if not exists outcome_inbox_pending on outcome_inbox (tenant_id, state, created_at desc);
create unique index if not exists outcome_inbox_ext on outcome_inbox (tenant_id, external_id);

do $$
declare t text;
begin
  foreach t in array array['dealer_portal_tokens','outcome_ingest','outcome_inbox'] loop
    execute format('alter table %I enable row level security', t);
    execute format('alter table %I force row level security', t);
    execute format('drop policy if exists tenant_isolation on %I', t);
    execute format('create policy tenant_isolation on %I using (tenant_id = any (app_tenants())) with check (tenant_id = any (app_tenants()))', t);
    execute format('grant select, insert, update, delete on %I to app_user', t);
  end loop;
end $$;
grant usage on all sequences in schema public to app_user;
