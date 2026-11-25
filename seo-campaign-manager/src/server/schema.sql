-- SEO Campaign Manager schema. Idempotent: safe to run on every boot.
-- Same isolation model as Audience+: every tenant (brand) table carries tenant_id and an RLS
-- policy checked against the request's authorized tenant list (app.tenant_ids).

do $$ begin
  if not exists (select 1 from pg_roles where rolname = 'app_user') then
    create role app_user nologin;
  end if;
end $$;

create or replace function app_tenants() returns uuid[] language sql stable as $$
  select coalesce(nullif(current_setting('app.tenant_ids', true), ''), '{}')::uuid[]
$$;

-- ───────────── Accounts (system queries only) ─────────────
create table if not exists agencies (
  id uuid primary key default gen_random_uuid(),
  name text not null,
  created_at timestamptz not null default now()
);

create table if not exists users (
  id uuid primary key default gen_random_uuid(),
  agency_id uuid not null references agencies(id) on delete cascade,
  email text not null unique,
  name text not null,
  password_hash text not null,
  role text not null check (role in ('agency_admin','agency_member','client_user')),
  created_at timestamptz not null default now(),
  last_login_at timestamptz
);

create table if not exists sessions (
  token_hash text primary key,
  user_id uuid not null references users(id) on delete cascade,
  active_tenant_id uuid,
  expires_at timestamptz not null,
  created_at timestamptz not null default now()
);

-- ───────────── Tenants = brands ─────────────
create table if not exists tenants (
  id uuid primary key default gen_random_uuid(),
  agency_id uuid not null references agencies(id) on delete cascade,
  name text not null,
  slug text not null unique,
  domain text,
  settings jsonb not null default '{}',
  setup_step int not null default 1,
  is_demo boolean not null default false,
  created_at timestamptz not null default now()
);

create table if not exists user_tenants (
  user_id uuid not null references users(id) on delete cascade,
  tenant_id uuid not null references tenants(id) on delete cascade,
  role text not null default 'analyst' check (role in ('admin','analyst','dealer_ops','viewer')),
  primary key (user_id, tenant_id)
);

-- ───────────── Campaign brief (section 1) ─────────────
create table if not exists campaigns (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references tenants(id) on delete cascade,
  name text not null,
  brand text not null,
  category text not null default '',
  brand_url text not null default '',
  landing_url text,
  start_date date,
  end_date date,
  geography text not null default '',
  competitors jsonb not null default '[]',        -- [{name, url}]
  budget_text text not null default '',           -- exactly what the user typed
  budget jsonb not null default '{}',             -- parsed: {currency, total, monthly:[{month:'2026-12', amount}]}
  objective text not null default '',
  mediums jsonb not null default '[]',            -- selected: [{platform, sub}]
  medium_suggestions jsonb,                       -- LLM output: {groups:[{platform, why, options:[{sub, why, fit, recommended}]}], model, at}
  status text not null default 'draft' check (status in ('draft','connected','building','built','live')),
  is_demo boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists campaigns_tenant on campaigns (tenant_id, created_at desc);

create table if not exists documents (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references tenants(id) on delete cascade,
  campaign_id uuid references campaigns(id) on delete cascade,
  kind text not null check (kind in ('brief','leads')),
  filename text not null,
  mime text,
  size int not null default 0,
  path text not null,                             -- absolute path under data/uploads/<tenant>/
  status text not null default 'uploaded' check (status in ('uploaded','parsing','analysed','error')),
  text_excerpt text,                              -- first ~20k chars of extracted text
  analysis jsonb,                                 -- {summary, key_facts[], objectives[], audiences[], budgets[], constraints[], model}
  error text,
  created_at timestamptz not null default now()
);
create index if not exists documents_campaign on documents (campaign_id, kind);

-- ───────────── Connect accounts (section 2) ─────────────
create table if not exists connections (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references tenants(id) on delete cascade,
  key text not null,                              -- catalog key: meta_ads, meta_pages, google_ads, gsc, ga4, …
  route text not null check (route in ('windsor','direct','oauth')),
  accounts jsonb not null default '[]',           -- [{id, name}]
  status text not null default 'pending' check (status in ('pending','checking','ready','error')),
  check_result jsonb,                             -- {at, ok, rows, from, to, message, sample}
  updated_at timestamptz not null default now(),
  unique (tenant_id, key)
);

-- Normalised paid-media rows: the one table every past-campaign calculation reads.
create table if not exists ad_rows (
  id bigserial primary key,
  tenant_id uuid not null references tenants(id) on delete cascade,
  source text not null,                           -- windsor | direct | oauth | upload | demo
  platform text not null,                         -- meta | google_ads | bing | linkedin | tiktok | dv360 | …
  medium text not null default '',                -- Facebook Feed, Instagram Reels, Search, PMax, YouTube, Display…
  account_id text not null default '',
  campaign text not null default '',
  campaign_objective text not null default '',
  adset text not null default '',
  audience text not null default '',              -- targeting description when the platform exposes it
  ad text not null default '',
  narrative text not null default '',             -- creative headline/body/theme
  date date not null,
  spend float8 not null default 0,
  impressions float8 not null default 0,
  reach float8 not null default 0,
  clicks float8 not null default 0,
  leads float8 not null default 0,
  conversions float8 not null default 0,
  revenue float8 not null default 0,
  video_views float8 not null default 0,
  pulled_at timestamptz not null default now()
);
create index if not exists ad_rows_tenant_date on ad_rows (tenant_id, date);
create index if not exists ad_rows_tenant_platform on ad_rows (tenant_id, platform, campaign);

-- GA4, hourly grain where the route provides it (hour is null for daily rows).
create table if not exists ga4_rows (
  id bigserial primary key,
  tenant_id uuid not null references tenants(id) on delete cascade,
  source text not null,
  property_id text not null default '',
  date date not null,
  hour int,
  channel text not null default '',               -- default channel group
  source_medium text not null default '',
  campaign text not null default '',
  landing_page text not null default '',
  device text not null default '',
  city text not null default '',
  sessions float8 not null default 0,
  engaged_sessions float8 not null default 0,
  users float8 not null default 0,
  new_users float8 not null default 0,
  views float8 not null default 0,
  key_events float8 not null default 0,
  leads float8 not null default 0,                -- generate_lead / form submit
  purchases float8 not null default 0,
  revenue float8 not null default 0,
  pulled_at timestamptz not null default now()
);
create index if not exists ga4_rows_tenant_date on ga4_rows (tenant_id, date, hour);

create table if not exists gsc_rows (
  id bigserial primary key,
  tenant_id uuid not null references tenants(id) on delete cascade,
  source text not null,
  site text not null default '',
  date date not null,
  query text not null default '',
  page text not null default '',
  clicks float8 not null default 0,
  impressions float8 not null default 0,
  position float8 not null default 0,
  pulled_at timestamptz not null default now()
);
create index if not exists gsc_rows_tenant_date on gsc_rows (tenant_id, date);
-- Covering index for the anonymised-share sum (Connect page): 20 s -> 2.5 s on a 5 M-row brand, as an index-only scan.
create index if not exists gsc_rows_tenant_type_date_clicks on gsc_rows (tenant_id, search_type, date) include (clicks);

-- ───────────── Campaign builder (section 3) ─────────────
create table if not exists agent_runs (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references tenants(id) on delete cascade,
  campaign_id uuid not null references campaigns(id) on delete cascade,
  agent text not null,                            -- brand|past|objective|competitors|budget|algorithms|benchmarks|architect|firstparty
  status text not null default 'queued' check (status in ('queued','running','done','error','skipped')),
  started_at timestamptz,
  finished_at timestamptz,
  provider text,
  model text,
  mode text,                                      -- llm | rules (no key / LLM failed → code-computed narrative)
  tokens_in int not null default 0,
  tokens_out int not null default 0,
  cost_usd float8,
  ms int,
  output jsonb,                                   -- the agent's structured result (its own shape)
  markdown text,                                  -- the agent's document
  log jsonb not null default '[]',                -- [{at, msg}]
  error text,
  unique (campaign_id, agent)
);

create table if not exists competitor_ads (
  id bigserial primary key,
  tenant_id uuid not null references tenants(id) on delete cascade,
  campaign_id uuid not null references campaigns(id) on delete cascade,
  competitor text not null,
  platform text not null,
  medium text not null default '',
  ad_id text not null default '',
  first_seen date,
  last_seen date,
  active boolean,
  format text not null default '',
  headline text not null default '',
  body text not null default '',
  cta text not null default '',
  landing_url text not null default '',
  spend_low float8,                               -- only when the source publishes it; otherwise null
  spend_high float8,
  impressions_low float8,
  impressions_high float8,
  basis text not null default 'observed',         -- observed | estimated
  source text not null default '',                -- meta_ad_library | google_ads_transparency | site_crawl | apify:<actor> | demo
  raw jsonb
);
create index if not exists competitor_ads_campaign on competitor_ads (campaign_id, competitor);

create table if not exists plan_items (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references tenants(id) on delete cascade,
  campaign_id uuid not null references campaigns(id) on delete cascade,
  sort int not null default 0,
  platform text not null,
  medium text not null default '',
  campaign_name text not null default '',
  campaign_type text not null default '',         -- Search, PMax, Demand Gen, Lead form, Retargeting, Maps/Local…
  funnel_stage text not null default '',          -- Awareness | Consideration | Conversion | Retention
  funnel_outcome text not null default '',
  audience text not null default '',
  targeting text not null default '',
  geo text not null default '',
  narrative text not null default '',
  formats text not null default '',
  bidding text not null default '',
  budget float8 not null default 0,
  share float8 not null default 0,
  monthly jsonb not null default '[]',            -- [{month, amount}]
  kpi text not null default '',
  kpi_target text not null default '',
  objective text not null default '',
  est_impressions float8,
  est_clicks float8,
  est_leads float8,
  cpm float8,
  cpc float8,
  cpl float8,
  is_retargeting boolean not null default false,
  rationale text not null default ''
);
create index if not exists plan_items_campaign on plan_items (campaign_id, sort);

create table if not exists funnel_snapshots (
  id bigserial primary key,
  tenant_id uuid not null references tenants(id) on delete cascade,
  campaign_id uuid references campaigns(id) on delete cascade,
  at timestamptz not null default now(),
  kind text not null default 'hourly',            -- hourly (analysis) | report (2-hourly dashboard refresh)
  data jsonb not null
);
create index if not exists funnel_snapshots_campaign on funnel_snapshots (tenant_id, campaign_id, at desc);

-- ───────────── Lead classification (separate dashboard) ─────────────
create table if not exists lead_datasets (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references tenants(id) on delete cascade,
  campaign_id uuid references campaigns(id) on delete set null,
  document_id uuid references documents(id) on delete set null,
  name text not null,
  path text not null,                             -- normalised CSV under data/leads/<tenant>/
  rows int not null default 0,
  columns jsonb not null default '[]',
  target_col text,
  positive_values jsonb not null default '[]',
  profile jsonb,
  status text not null default 'profiled',
  created_at timestamptz not null default now()
);

create table if not exists lead_models (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references tenants(id) on delete cascade,
  dataset_id uuid references lead_datasets(id) on delete cascade,
  status text not null default 'training' check (status in ('training','ready','below_target','error')),
  algo text,
  metrics jsonb,                                  -- held-out: accuracy, precision, recall, f1, roc_auc, confusion, cv, baseline…
  features jsonb,                                 -- importance, columns used, leakage columns dropped
  candidates jsonb,                               -- every model tried and its scores
  path text,                                      -- joblib under data/models/<tenant>/
  target_accuracy float8 not null default 0.98,
  active boolean not null default false,
  error text,
  created_at timestamptz not null default now()
);

create table if not exists lead_scores (
  id bigserial primary key,
  tenant_id uuid not null references tenants(id) on delete cascade,
  model_id uuid not null references lead_models(id) on delete cascade,
  batch text not null default '',
  row jsonb not null,
  label text not null,
  probability float8 not null,
  created_at timestamptz not null default now()
);
create index if not exists lead_scores_model on lead_scores (tenant_id, model_id, created_at desc);

-- ───────────── LLM usage ledger, vault, audit, alerts ─────────────
create table if not exists llm_usage (
  id bigserial primary key,
  tenant_id uuid not null references tenants(id) on delete cascade,
  campaign_id uuid,
  task text not null,
  provider text not null,
  model text not null,
  tokens_in int not null default 0,
  tokens_out int not null default 0,
  cost_usd float8,
  ms int,
  at timestamptz not null default now()
);

create table if not exists vault_keys (
  tenant_id uuid not null references tenants(id) on delete cascade,
  version int not null,
  wrapped_dek text not null,
  active boolean not null default true,
  created_at timestamptz not null default now(),
  primary key (tenant_id, version)
);

create table if not exists credentials (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references tenants(id) on delete cascade,
  kind text not null,
  ciphertext text not null,
  key_version int not null,
  meta jsonb not null default '{}',
  hint text,
  status text not null default 'untested',
  last_tested_at timestamptz,
  last_test_message text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (tenant_id, kind)
);

create table if not exists oauth_connections (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references tenants(id) on delete cascade,
  provider text not null,                         -- google | meta
  account_email text,
  ciphertext text not null,
  key_version int not null,
  scopes text not null default '',
  created_at timestamptz not null default now(),
  unique (tenant_id, provider)
);

create table if not exists audit_log (
  id bigserial primary key,
  tenant_id uuid,
  user_id uuid,
  actor text,
  action text not null,
  target text,
  detail jsonb not null default '{}',
  ip text,
  created_at timestamptz not null default now()
);
create index if not exists audit_log_tenant on audit_log (tenant_id, created_at desc);

create table if not exists alerts (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references tenants(id) on delete cascade,
  kind text not null,
  severity text not null default 'info' check (severity in ('info','warning','critical')),
  title text not null,
  detail text,
  link text,
  dedupe_key text,
  created_at timestamptz not null default now(),
  resolved_at timestamptz
);
create unique index if not exists alerts_dedupe on alerts (tenant_id, dedupe_key) where resolved_at is null;

-- ───────────── Row-level security ─────────────
do $$
declare t text;
begin
  foreach t in array array[
    'campaigns','documents','connections','ad_rows','ga4_rows','gsc_rows','agent_runs','competitor_ads',
    'plan_items','funnel_snapshots','lead_datasets','lead_models','lead_scores','llm_usage',
    'vault_keys','credentials','oauth_connections','alerts','user_tenants'
  ] loop
    execute format('alter table %I enable row level security', t);
    execute format('alter table %I force row level security', t);
    execute format('drop policy if exists tenant_isolation on %I', t);
    execute format('create policy tenant_isolation on %I using (tenant_id = any (app_tenants())) with check (tenant_id = any (app_tenants()))', t);
    execute format('grant select, insert, update, delete on %I to app_user', t);
  end loop;
end $$;

alter table tenants enable row level security;
alter table tenants force row level security;
drop policy if exists tenant_isolation on tenants;
create policy tenant_isolation on tenants using (id = any (app_tenants())) with check (id = any (app_tenants()));
grant select, update on tenants to app_user;

alter table audit_log enable row level security;
alter table audit_log force row level security;
drop policy if exists tenant_read on audit_log;
drop policy if exists tenant_write on audit_log;
create policy tenant_read on audit_log for select using (tenant_id = any (app_tenants()));
create policy tenant_write on audit_log for insert with check (tenant_id = any (app_tenants()));
grant select, insert on audit_log to app_user;
grant usage on all sequences in schema public to app_user;
