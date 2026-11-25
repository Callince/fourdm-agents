-- Audience+ schema. Idempotent: safe to run on every boot.
-- Tenant isolation is enforced by row-level security at the query layer:
-- every tenant table carries tenant_id and a policy that checks it against the
-- request's authorized tenant list (app.tenant_ids), set per transaction.


do $$ begin
  if not exists (select 1 from pg_roles where rolname = 'app_user') then
    create role app_user nologin;
  end if;
end $$;

create or replace function app_tenants() returns uuid[] language sql stable as $$
  select coalesce(nullif(current_setting('app.tenant_ids', true), ''), '{}')::uuid[]
$$;

-- ───────────── Accounts (not tenant-scoped; only reached via system queries) ─────────────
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

create table if not exists invites (
  id uuid primary key default gen_random_uuid(),
  agency_id uuid not null references agencies(id) on delete cascade,
  email text not null,
  role text not null,
  tenant_role text not null default 'analyst',
  tenant_ids uuid[] not null default '{}',
  token_hash text not null,
  invited_by uuid,
  created_at timestamptz not null default now(),
  accepted_at timestamptz
);

-- ───────────── Tenants ─────────────
create table if not exists tenants (
  id uuid primary key default gen_random_uuid(),
  agency_id uuid not null references agencies(id) on delete cascade,
  name text not null,
  slug text not null unique,
  domain text,
  cname_host text,
  cname_status text not null default 'pending' check (cname_status in ('pending','verified','failed')),
  cname_checked_at timestamptz,
  cname_detail text,
  public_key text not null unique,
  webhook_secret text not null,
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

create table if not exists tenant_event_config (
  tenant_id uuid primary key references tenants(id) on delete cascade,
  enabled_categories text[] not null default '{}',
  custom_rules jsonb not null default '[]',
  banner jsonb not null default '{}',
  notice_overrides jsonb not null default '{}',
  notice_version int not null default 0,
  notice_hash text,
  updated_at timestamptz not null default now()
);

create table if not exists consent_notices (
  tenant_id uuid not null references tenants(id) on delete cascade,
  version int not null,
  categories text[] not null,
  notice jsonb not null,
  notice_hash text not null,
  created_at timestamptz not null default now(),
  primary key (tenant_id, version)
);

-- ───────────── Identity & consent ─────────────
create table if not exists visitors (
  tenant_id uuid not null references tenants(id) on delete cascade,
  anon_id text not null,
  first_seen timestamptz not null default now(),
  last_seen timestamptz not null default now(),
  consent_id uuid,
  identity_id uuid,
  primary key (tenant_id, anon_id)
);

create table if not exists identities (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references tenants(id) on delete cascade,
  phone text,
  email text,
  phone_sha256 text,
  email_sha256 text,
  created_at timestamptz not null default now()
);
create unique index if not exists identities_phone on identities(tenant_id, phone) where phone is not null;
create unique index if not exists identities_email on identities(tenant_id, email) where email is not null;

create table if not exists identity_links (
  tenant_id uuid not null references tenants(id) on delete cascade,
  identity_id uuid not null references identities(id) on delete cascade,
  anon_id text not null,
  source text not null,
  linked_at timestamptz not null default now(),
  primary key (tenant_id, identity_id, anon_id)
);

create table if not exists consent_records (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references tenants(id) on delete cascade,
  anon_id text not null,
  category text not null,
  granted boolean not null,
  notice_version int not null,
  source text not null default 'banner',
  granted_at timestamptz not null default now(),
  withdrawn_at timestamptz
);
create index if not exists consent_records_lookup on consent_records(tenant_id, anon_id, category, granted_at desc);

-- ───────────── Events (append-only, time-partitioned) ─────────────
create table if not exists event_raw (
  event_id uuid not null,
  tenant_id uuid not null,
  anon_id text not null,
  session_id text not null,
  event_type text not null,
  category text not null,
  url text,
  payload jsonb not null default '{}',
  ts timestamptz not null,
  received_at timestamptz not null default now(),
  primary key (event_id, ts)
) partition by range (ts);
create table if not exists event_raw_default partition of event_raw default;
create index if not exists event_raw_tenant_ts on event_raw (tenant_id, ts);
create index if not exists event_raw_tenant_anon on event_raw (tenant_id, anon_id);

-- ───────────── Rollups (the only thing the LLM and dashboards query) ─────────────
create table if not exists event_rollup (
  tenant_id uuid not null,
  period text not null check (period in ('hour','day')),
  period_start timestamptz not null,
  metric text not null,
  dim_key text not null default '',
  dim_value text not null default '',
  value double precision not null default 0,
  visitors int not null default 0,
  primary key (tenant_id, period, period_start, metric, dim_key, dim_value)
);
create index if not exists event_rollup_metric on event_rollup (tenant_id, metric, period, period_start);

create table if not exists session_rollup (
  tenant_id uuid not null,
  session_id text not null,
  anon_id text not null,
  started_at timestamptz not null,
  ended_at timestamptz not null,
  duration_s int not null default 0,
  page_views int not null default 0,
  events int not null default 0,
  path text[] not null default '{}',
  products text[] not null default '{}',
  topics text[] not null default '{}',
  search_terms text[] not null default '{}',
  device text, browser text, geo_region text, geo_city text,
  utm_source text, utm_medium text, utm_campaign text, referrer text, landing_page text,
  is_new boolean not null default true,
  max_scroll int not null default 0,
  video_completes int not null default 0,
  downloads int not null default 0,
  calc_uses int not null default 0,
  dealer_locator int not null default 0,
  whatsapp int not null default 0,
  comparisons int not null default 0,
  form_starts int not null default 0,
  form_submits int not null default 0,
  converted boolean not null default false,
  exit_page text,
  primary key (tenant_id, session_id)
);
create index if not exists session_rollup_tenant_start on session_rollup (tenant_id, started_at);

create table if not exists visitor_features (
  tenant_id uuid not null,
  anon_id text not null,
  first_seen timestamptz not null,
  last_seen timestamptz not null,
  sessions int not null default 0,
  page_views int not null default 0,
  total_time_s int not null default 0,
  avg_scroll double precision not null default 0,
  video_completes int not null default 0,
  downloads int not null default 0,
  high_intent_actions int not null default 0,
  comparisons int not null default 0,
  recency_days int not null default 0,
  engagement_score double precision not null default 0,
  r_score int not null default 1,
  f_score int not null default 1,
  e_score int not null default 1,
  rfm_segment text,
  top_affinity text,
  affinity jsonb not null default '{}',
  funnel_stage text not null default 'aware',
  primary_device text,
  device_mix jsonb not null default '{}',
  geo_region text,
  geo_city text,
  first_source text,
  first_campaign text,
  lead_id uuid,
  converted boolean not null default false,
  has_marketing_consent boolean not null default false,
  has_analytics_consent boolean not null default false,
  updated_at timestamptz not null default now(),
  primary key (tenant_id, anon_id)
);

create table if not exists rollup_runs (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references tenants(id) on delete cascade,
  kind text not null,
  started_at timestamptz not null default now(),
  finished_at timestamptz,
  status text not null default 'running',
  events_processed int not null default 0,
  duration_ms int,
  error text
);

-- ───────────── Leads, dealers, outcomes ─────────────
create table if not exists dealers (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references tenants(id) on delete cascade,
  name text not null,
  city text not null,
  region text,
  pincode text,
  phone text,
  email text,
  capacity_per_day int not null default 20,
  sla_minutes int not null default 30,
  active boolean not null default true,
  created_at timestamptz not null default now()
);

create table if not exists leads (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references tenants(id) on delete cascade,
  anon_id text,
  identity_id uuid,
  name text,
  phone text,
  email text,
  city text,
  region text,
  pincode text,
  product_interest text,
  message text,
  source text not null default 'web_form',
  utm jsonb not null default '{}',
  status text not null default 'new' check (status in ('new','assigned','contacted','visit_scheduled','negotiation','won','lost')),
  explicit_score double precision,
  implicit_score double precision,
  combined_score double precision,
  score_band text,
  explicit_signals jsonb not null default '{}',
  implicit_signals jsonb not null default '{}',
  score_rationale text,
  scored_by text,
  dealer_id uuid references dealers(id) on delete set null,
  assigned_at timestamptz,
  first_contact_at timestamptz,
  sla_due_at timestamptz,
  escalation_level int not null default 0,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists leads_tenant_status on leads (tenant_id, status, created_at desc);

create table if not exists lead_events (
  id bigserial primary key,
  tenant_id uuid not null references tenants(id) on delete cascade,
  lead_id uuid not null references leads(id) on delete cascade,
  kind text not null,
  detail jsonb not null default '{}',
  actor text,
  created_at timestamptz not null default now()
);

create table if not exists deal_outcomes (
  lead_id uuid primary key references leads(id) on delete cascade,
  tenant_id uuid not null references tenants(id) on delete cascade,
  converted boolean not null,
  price_band text,
  time_to_close_days double precision,
  lost_reason text,
  recorded_by text,
  recorded_at timestamptz not null default now()
);

create table if not exists scoring_models (
  tenant_id uuid not null references tenants(id) on delete cascade,
  version int not null,
  weights jsonb not null,
  trained_on int not null default 0,
  metrics jsonb not null default '{}',
  created_at timestamptz not null default now(),
  primary key (tenant_id, version)
);

-- ───────────── Segments & activation ─────────────
create table if not exists segments (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references tenants(id) on delete cascade,
  name text not null,
  description text,
  kind text not null check (kind in ('rule','cluster')),
  definition jsonb not null default '{}',
  profile jsonb not null default '{}',
  suggested_actions jsonb not null default '[]',
  size int not null default 0,
  consented_size int not null default 0,
  refresh_schedule text not null default 'nightly',
  last_refreshed_at timestamptz,
  status text not null default 'active',
  named_by text,
  created_by uuid,
  created_at timestamptz not null default now()
);

create table if not exists segment_members (
  tenant_id uuid not null,
  segment_id uuid not null references segments(id) on delete cascade,
  anon_id text not null,
  added_at timestamptz not null default now(),
  primary key (segment_id, anon_id)
);

create table if not exists sync_destinations (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references tenants(id) on delete cascade,
  segment_id uuid not null references segments(id) on delete cascade,
  platform text not null check (platform in ('google_ads','meta','linkedin')),
  external_audience_id text,
  status text not null default 'pending',
  schedule text not null default 'nightly',
  last_sync_at timestamptz,
  last_error text,
  match_rate double precision,
  uploaded int not null default 0,
  created_at timestamptz not null default now()
);

create table if not exists sync_runs (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references tenants(id) on delete cascade,
  destination_id uuid not null references sync_destinations(id) on delete cascade,
  started_at timestamptz not null default now(),
  finished_at timestamptz,
  status text not null default 'running',
  eligible int not null default 0,
  excluded_no_consent int not null default 0,
  excluded_no_identifier int not null default 0,
  uploaded int not null default 0,
  received int,
  invalid int,
  match_rate double precision,
  error text,
  log jsonb not null default '[]'
);

-- ───────────── Credentials vault ─────────────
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

-- ───────────── Research, alerts, compliance ─────────────
create table if not exists research_jobs (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references tenants(id) on delete cascade,
  assessment text not null,
  question text,
  params jsonb not null default '{}',
  status text not null default 'queued',
  facts jsonb not null default '{}',
  charts jsonb not null default '[]',
  narrative text,
  citations jsonb not null default '[]',
  confidence text,
  provider text,
  model text,
  tokens_in int,
  tokens_out int,
  cost_usd double precision,
  duration_ms int,
  error text,
  created_by uuid,
  created_at timestamptz not null default now(),
  finished_at timestamptz
);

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

create table if not exists retention_policies (
  tenant_id uuid not null references tenants(id) on delete cascade,
  data_category text not null,
  days int not null,
  last_purged_at timestamptz,
  last_purged_rows int,
  primary key (tenant_id, data_category)
);

create table if not exists erasure_requests (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references tenants(id) on delete cascade,
  subject_type text not null,
  subject_hash text not null,
  status text not null default 'completed',
  counts jsonb not null default '{}',
  requested_by uuid,
  requested_at timestamptz not null default now(),
  completed_at timestamptz
);

create table if not exists incidents (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references tenants(id) on delete cascade,
  title text not null,
  severity text not null default 'high',
  detected_at timestamptz not null default now(),
  affected_estimate int,
  is_drill boolean not null default false,
  status text not null default 'open',
  board_notified_at timestamptz,
  principals_notified_at timestamptz,
  closed_at timestamptz,
  timeline jsonb not null default '[]'
);

-- ───────────── Row-level security ─────────────
do $$
declare t text;
begin
  foreach t in array array[
    'tenant_event_config','consent_notices','visitors','identities','identity_links','consent_records',
    'event_raw','event_rollup','session_rollup','visitor_features','rollup_runs','dealers','leads',
    'lead_events','deal_outcomes','scoring_models','segments','segment_members','sync_destinations',
    'sync_runs','vault_keys','credentials','research_jobs','alerts','retention_policies',
    'erasure_requests','incidents','user_tenants'
  ] loop
    execute format('alter table %I enable row level security', t);
    execute format('alter table %I force row level security', t);
    execute format('drop policy if exists tenant_isolation on %I', t);
    execute format('create policy tenant_isolation on %I using (tenant_id = any (app_tenants())) with check (tenant_id = any (app_tenants()))', t);
    execute format('grant select, insert, update, delete on %I to app_user', t);
  end loop;
end $$;

-- tenants: an app_user may only see tenants in its authorized list
alter table tenants enable row level security;
alter table tenants force row level security;
drop policy if exists tenant_isolation on tenants;
create policy tenant_isolation on tenants using (id = any (app_tenants())) with check (id = any (app_tenants()));
grant select, update on tenants to app_user;

-- audit log: append-only for the app role, and only its own tenants' rows are visible
alter table audit_log enable row level security;
alter table audit_log force row level security;
drop policy if exists tenant_read on audit_log;
drop policy if exists tenant_write on audit_log;
create policy tenant_read on audit_log for select using (tenant_id = any (app_tenants()));
create policy tenant_write on audit_log for insert with check (tenant_id = any (app_tenants()));
grant select, insert on audit_log to app_user;
grant usage on all sequences in schema public to app_user;
