-- OAuth sign-in (Google Ads / Meta), agency OAuth apps, Windsor ad-performance pulls.

-- Agency-owned OAuth apps (Google Cloud OAuth client, Meta app). The Google blob may also hold a
-- developer token issued before Google retired them on 9 September 2026; it is optional.
-- Encrypted with the KEK; reached only through system queries (not tenant data).
create table if not exists agency_apps (
  agency_id uuid not null references agencies(id) on delete cascade,
  provider text not null check (provider in ('google','meta')),
  ciphertext text not null,
  updated_at timestamptz not null default now(),
  primary key (agency_id, provider)
);

-- One row per client login that signed in through OAuth. Tokens encrypted under the brand's vault key.
create table if not exists oauth_connections (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references tenants(id) on delete cascade,
  provider text not null check (provider in ('google','meta')),
  subject text not null,
  label text,
  ciphertext text not null,
  key_version int not null,
  scopes text,
  expires_at timestamptz,
  status text not null default 'ok',
  last_error text,
  created_by uuid,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (tenant_id, provider, subject)
);

-- Daily campaign performance pulled from Windsor.ai (or any future source) for the brand's selected accounts.
create table if not exists ad_performance (
  tenant_id uuid not null references tenants(id) on delete cascade,
  platform text not null,
  account_id text not null,
  account_name text,
  campaign text not null,
  date date not null,
  spend double precision not null default 0,
  impressions double precision not null default 0,
  clicks double precision not null default 0,
  conversions double precision not null default 0,
  source text not null default 'windsor',
  pulled_at timestamptz not null default now(),
  primary key (tenant_id, platform, account_id, campaign, date)
);
create index if not exists ad_performance_date on ad_performance (tenant_id, date);

-- Windsor Customer Match fallback bookkeeping: which identities were sent, and pending upload requests.
create table if not exists sync_members (
  tenant_id uuid not null references tenants(id) on delete cascade,
  destination_id uuid not null references sync_destinations(id) on delete cascade,
  identity_id uuid not null,
  sent_at timestamptz not null default now(),
  primary key (destination_id, identity_id)
);
alter table sync_destinations add column if not exists via text;
alter table sync_destinations add column if not exists pending_requests jsonb not null default '[]';
alter table sync_destinations add column if not exists match_rate_range text;

do $$
declare t text;
begin
  foreach t in array array['oauth_connections','ad_performance','sync_members'] loop
    execute format('alter table %I enable row level security', t);
    execute format('alter table %I force row level security', t);
    execute format('drop policy if exists tenant_isolation on %I', t);
    execute format('create policy tenant_isolation on %I using (tenant_id = any (app_tenants())) with check (tenant_id = any (app_tenants()))', t);
    execute format('grant select, insert, update, delete on %I to app_user', t);
  end loop;
end $$;
