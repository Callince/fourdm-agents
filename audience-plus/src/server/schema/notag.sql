-- ───────────── No-tag ingestion (GTM / imports / server-to-server) ─────────────
-- Nothing here holds personal data: batch counts and *hashed* idempotency keys only.
-- Every imported person lives in the ordinary tables (visitors, identities, identity_links,
-- consent_records, leads, visitor_features), so erasure and retention already cover them.

create table if not exists import_batches (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references tenants(id) on delete cascade,
  -- 'customers' | 'leads' | 'events'
  kind text not null,
  -- 'csv' | 's2s'
  source text not null default 'csv',
  filename text,
  actor text,
  -- lawful basis declared for this batch (DPDP §4): 'consent' | 'legitimate_use'
  lawful_basis text not null default 'consent',
  -- free text: where the contact was told what is collected ("dealership enquiry form, Mar 2025")
  consent_source text,
  notice_version int not null default 0,
  counts jsonb not null default '{}',
  created_at timestamptz not null default now()
);
create index if not exists import_batches_tenant on import_batches (tenant_id, created_at desc);

alter table import_batches enable row level security;
alter table import_batches force row level security;
drop policy if exists tenant_isolation on import_batches;
create policy tenant_isolation on import_batches using (tenant_id = any (app_tenants())) with check (tenant_id = any (app_tenants()));
grant select, insert, update, delete on import_batches to app_user;

-- Idempotency receipts. `idem_sha256` is sha256(caller's key) — never the key itself, so a caller
-- that (wrongly) uses a phone number as its key does not turn this table into a PII store.
create table if not exists import_receipts (
  tenant_id uuid not null references tenants(id) on delete cascade,
  kind text not null,
  idem_sha256 text not null,
  result text not null,
  ref text,
  created_at timestamptz not null default now(),
  primary key (tenant_id, kind, idem_sha256)
);
create index if not exists import_receipts_age on import_receipts (tenant_id, created_at);

alter table import_receipts enable row level security;
alter table import_receipts force row level security;
drop policy if exists tenant_isolation on import_receipts;
create policy tenant_isolation on import_receipts using (tenant_id = any (app_tenants())) with check (tenant_id = any (app_tenants()));
grant select, insert, update, delete on import_receipts to app_user;

grant usage on all sequences in schema public to app_user;
