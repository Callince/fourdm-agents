// The Brand Record's tables. Kept as text in code so it travels with the bundled app.
export const CORE_SCHEMA = `
-- The one Brand Record. Applied by the shared code each time an app copies its accounts in; every statement is
-- safe to run again. The apps keep their own tables in Phase 0; the *_links tables join them to the one record.
create schema if not exists core;

create table if not exists core.agencies (
  id uuid primary key default gen_random_uuid(),
  name text not null,
  name_key text not null unique,            -- lower-cased, trimmed name: agencies merge on it
  created_at timestamptz not null default now()
);
create table if not exists core.agency_links (
  app text not null, app_agency_id uuid not null,
  agency_id uuid not null references core.agencies(id) on delete cascade,
  primary key (app, app_agency_id)
);

create table if not exists core.users (
  id uuid primary key default gen_random_uuid(),
  agency_id uuid not null references core.agencies(id) on delete cascade,
  email text not null unique,               -- lower-cased: users merge on it
  name text not null,
  role text not null check (role in ('agency_admin','agency_member','client_user')),
  created_at timestamptz not null default now()
);
-- One row per app the person has an account in. The app's own password hash stays beside its link until
-- single sign-on (step 0.5) decides which one becomes the person's password.
create table if not exists core.user_links (
  app text not null, app_user_id uuid not null,
  user_id uuid not null references core.users(id) on delete cascade,
  password_hash text not null,
  app_role text not null,
  last_login_at timestamptz,
  primary key (app, app_user_id)
);

create table if not exists core.brands (
  id uuid primary key default gen_random_uuid(),
  agency_id uuid not null references core.agencies(id) on delete cascade,
  name text not null,
  domain text,                              -- normalised website; brands with the same one merge
  is_demo boolean not null default false,
  created_at timestamptz not null default now()
);
create unique index if not exists brands_agency_domain on core.brands (agency_id, domain) where domain is not null and not is_demo;
create index if not exists brands_agency on core.brands (agency_id);

-- The brand's id in each app.
create table if not exists core.brand_links (
  app text not null, app_tenant_id uuid not null,
  brand_id uuid not null references core.brands(id) on delete cascade,
  app_name text not null, app_slug text not null, app_domain text,
  linked_at timestamptz not null default now(),
  primary key (app, app_tenant_id)
);
create index if not exists brand_links_brand on core.brand_links (brand_id);

create table if not exists core.user_brands (
  user_id uuid not null references core.users(id) on delete cascade,
  brand_id uuid not null references core.brands(id) on delete cascade,
  role text not null default 'analyst',
  primary key (user_id, brand_id)
);

-- Two brands that look like the same client but do not share a website. A person decides: merge or keep apart.
create table if not exists core.brand_pairs (
  brand_a uuid not null references core.brands(id) on delete cascade,
  brand_b uuid not null references core.brands(id) on delete cascade,
  reason text not null,
  decision text check (decision in ('merge','separate')),
  decided_by text, decided_at timestamptz,
  created_at timestamptz not null default now(),
  primary key (brand_a, brand_b),
  check (brand_a < brand_b)
);

create table if not exists core.audit_log (
  id bigint generated always as identity primary key,
  at timestamptz not null default now(),
  app text not null, actor text, action text not null,
  detail jsonb not null default '{}'
);

-- The one vault (step 0.6). A data key per brand, stored only wrapped by DWF_KMS_KEY; every stored key is sealed
-- under its brand's data key. Plain values never reach the database.
create table if not exists core.vault_keys (
  brand_id uuid not null references core.brands(id) on delete cascade,
  version int not null,
  wrapped_dek text not null,
  active boolean not null default true,
  created_at timestamptz not null default now(),
  primary key (brand_id, version)
);
create table if not exists core.credentials (
  brand_id uuid not null references core.brands(id) on delete cascade,
  kind text not null,
  ciphertext text not null,
  key_version int not null,
  meta jsonb not null default '{}',
  hint text,
  source_app text not null,
  source_updated_at timestamptz not null,
  updated_at timestamptz not null default now(),
  primary key (brand_id, kind)
);
-- The one currency table (step 0.6): rupees for one unit of each currency, refreshed daily. See fx.ts.
create table if not exists core.fx_rates (
  currency text primary key,
  inr_per double precision not null check (inr_per > 0),
  as_of date not null,
  source text not null,
  fetched_at timestamptz not null default now()
);
-- The model gateway (step 0.7): every model call from every app, and the one monthly limit. See gateway.ts.
create table if not exists core.model_usage (
  id bigint generated always as identity primary key,
  at timestamptz not null default now(),
  app text not null, app_tenant_id text, brand_id uuid,
  task text not null, provider text not null, model text not null,
  tokens_in bigint not null default 0, tokens_out bigint not null default 0,
  cost_usd double precision, cost_inr double precision not null,
  estimated boolean not null default false, ms integer
);
create index if not exists model_usage_at on core.model_usage (at);
create table if not exists core.model_limit (
  scope text primary key,
  monthly_inr double precision not null check (monthly_inr >= 0),
  updated_by text, updated_at timestamptz not null default now()
);
-- The evidence register (step 0.8): every number an app reports, written once by code. See evidence.ts.
create table if not exists core.evidence (
  id bigint generated always as identity primary key,
  app text not null,
  app_tenant_id text not null,
  brand_id uuid,
  scope text not null,
  key text not null,
  stage text not null default '',
  label text not null default '',
  grp text not null default '',
  value double precision,
  text_value text,
  unit text not null default '',
  currency text,
  display text not null default '',
  basis text not null default 'observed' check (basis in ('observed','estimated','modelled','assumed')),
  low double precision,
  high double precision,
  source text not null default '',
  kind text not null default '',
  ref text not null default '',
  as_of date,
  period_from date,
  period_to date,
  detail jsonb,
  written_at timestamptz not null default now(),
  unique (app, app_tenant_id, scope, key)
);
create index if not exists evidence_brand on core.evidence (brand_id);
create index if not exists evidence_stage on core.evidence (app, app_tenant_id, scope, stage);
`;
