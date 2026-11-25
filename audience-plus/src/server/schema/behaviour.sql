-- Audience+ v2 — Experience analytics (behaviour layer). Idempotent.
-- Raw behaviour (bx_events, bx_pageviews, bx_sections, bx_move) is written only by the behaviour
-- collector and read only by the science engine (src/server/behaviour/**) and compliance — the same
-- rule event_raw follows. Dashboards read bx_sessions, bx_session_pages and study results.
-- Nothing here holds an IP address, a URL query string, a typed value or free text a visitor entered.

create table if not exists bx_pageviews (
  tenant_id uuid not null references tenants(id) on delete cascade,
  pageview_id text not null,
  session_id text not null,
  anon_id text not null,
  path_t text not null,
  ts_start timestamptz not null,
  dur_ms int not null default 0,
  max_scroll smallint not null default 0,
  doc_h int,
  vw smallint,
  vh smallint,
  bp text not null default 'desktop',
  lcp_ms int,
  inp_ms int,
  cls real,
  synthetic boolean not null default false,
  received_at timestamptz not null default now(),
  primary key (tenant_id, pageview_id)
);
create index if not exists bx_pageviews_session on bx_pageviews (tenant_id, session_id, ts_start);
create index if not exists bx_pageviews_path on bx_pageviews (tenant_id, path_t, ts_start);
create index if not exists bx_pageviews_received on bx_pageviews (tenant_id, received_at);

create table if not exists bx_events (
  tenant_id uuid not null references tenants(id) on delete cascade,
  pageview_id text not null,
  seq int not null,
  session_id text not null,
  anon_id text not null,
  ts timestamptz not null,
  type text not null check (type in ('click','rage','dead','error_click','field')),
  path_t text not null,
  bp text not null default 'desktop',
  selector text,
  ox real,
  oy real,
  label text,
  field text,
  ms int,
  n smallint not null default 1,
  primary key (tenant_id, pageview_id, seq)
);
create index if not exists bx_events_heat on bx_events (tenant_id, path_t, bp, ts);
create index if not exists bx_events_heat_type on bx_events (tenant_id, path_t, bp, type, ts) include (selector, ox, oy, n);
create index if not exists bx_events_session on bx_events (tenant_id, session_id);

create table if not exists bx_sections (
  tenant_id uuid not null references tenants(id) on delete cascade,
  pageview_id text not null,
  section text not null,
  session_id text not null,
  path_t text not null,
  ts timestamptz not null,
  visible_ms int not null default 0,
  words int not null default 0,
  is_key boolean not null default false,
  primary key (tenant_id, pageview_id, section)
);
create index if not exists bx_sections_path on bx_sections (tenant_id, path_t, ts);

-- Pointer movement, aggregated in the browser into a sparse grid per page view (never a raw stream).
create table if not exists bx_move (
  tenant_id uuid not null references tenants(id) on delete cascade,
  pageview_id text not null,
  path_t text not null,
  bp text not null,
  ts timestamptz not null,
  cells jsonb not null default '{}',
  primary key (tenant_id, pageview_id)
);
create index if not exists bx_move_path on bx_move (tenant_id, path_t, bp, ts);

-- One row per session, derived by the science engine from the tables above + session_rollup.
create table if not exists bx_sessions (
  tenant_id uuid not null references tenants(id) on delete cascade,
  session_id text not null,
  anon_id text not null,
  started_at timestamptz not null,
  channel text not null default 'other' check (channel in ('paid','seo','direct','other')),
  source text,
  medium text,
  campaign text,
  landing_t text,
  device text,
  pages int not null default 0,
  dur_s int not null default 0,
  rage int not null default 0,
  dead int not null default 0,
  err int not null default 0,
  uturn int not null default 0,
  form_abandon boolean not null default false,
  key_actions int not null default 0,
  key_reach real,
  read_depth real,
  eqi real not null default 0,
  converted boolean not null default false,
  lead_id uuid,
  qualified boolean not null default false,
  has_replay boolean not null default false,
  synthetic boolean not null default false,
  updated_at timestamptz not null default now(),
  primary key (tenant_id, session_id)
);
create index if not exists bx_sessions_start on bx_sessions (tenant_id, started_at);

-- One row per session × page template, derived by the science engine. Windows, cohorts and devices
-- are aggregated from here on demand (exact for any window; small at pilot scale).
create table if not exists bx_session_pages (
  tenant_id uuid not null references tenants(id) on delete cascade,
  session_id text not null,
  path_t text not null,
  started_at timestamptz not null,
  channel text not null,
  device text not null,
  views int not null default 1,
  is_landing boolean not null default false,
  rage boolean not null default false,
  dead boolean not null default false,
  err boolean not null default false,
  uturn boolean not null default false,
  fab boolean not null default false,
  conv boolean not null default false,
  qualified boolean not null default false,
  eqi real not null default 0,
  synthetic boolean not null default false,
  primary key (tenant_id, session_id, path_t)
);
create index if not exists bx_session_pages_window on bx_session_pages (tenant_id, started_at);
create index if not exists bx_session_pages_path on bx_session_pages (tenant_id, path_t, started_at);

create table if not exists bx_replay_chunks (
  tenant_id uuid not null references tenants(id) on delete cascade,
  session_id text not null,
  seq int not null,
  anon_id text not null,
  pageview_id text,
  path_t text,
  file text not null,
  key_version int not null default 1,
  bytes int not null,
  events int not null default 0,
  created_at timestamptz not null default now(),
  expires_at timestamptz not null,
  primary key (tenant_id, session_id, seq)
);
create index if not exists bx_replay_expiry on bx_replay_chunks (tenant_id, expires_at);

-- Anonymous tier (tenant opt-in, off by default): aggregate counters only — no session, no visitor,
-- no timestamp finer than a day. Nothing in these two tables can be tied back to a person.
create table if not exists bx_heat_anon (
  tenant_id uuid not null references tenants(id) on delete cascade,
  day date not null,
  path_t text not null,
  bp text not null,
  selector text not null,
  kind text not null check (kind in ('click','rage','dead')),
  cx smallint not null,
  cy smallint not null,
  n int not null default 0,
  primary key (tenant_id, day, path_t, bp, selector, kind, cx, cy)
);
create table if not exists bx_scroll_anon (
  tenant_id uuid not null references tenants(id) on delete cascade,
  day date not null,
  path_t text not null,
  bp text not null,
  bucket smallint not null,
  n int not null default 0,
  primary key (tenant_id, day, path_t, bp, bucket)
);

create table if not exists bx_studies (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references tenants(id) on delete cascade,
  name text not null,
  config jsonb not null,
  result jsonb,
  status text not null default 'draft' check (status in ('draft','running','done','failed')),
  error text,
  created_by uuid,
  created_at timestamptz not null default now(),
  run_at timestamptz
);
create index if not exists bx_studies_tenant on bx_studies (tenant_id, created_at desc);

-- Friction weights: expert defaults until 300 conversions, then refit from the tenant's own outcomes.
create table if not exists bx_weights (
  tenant_id uuid primary key references tenants(id) on delete cascade,
  weights jsonb not null,
  method text not null,
  n_sessions int not null default 0,
  n_conversions int not null default 0,
  fitted_at timestamptz not null default now()
);

-- ── phase 4: propensity and archetypes ──
-- A model is stored with the metrics it was judged on and the verdict. `passed` false rows are kept
-- deliberately: a model that failed its gate is evidence, and the UI says why there is no score.
create table if not exists bx_models (
  tenant_id uuid not null references tenants(id) on delete cascade,
  kind text not null check (kind in ('propensity','propensity_preform')),
  k int not null,
  model jsonb not null,
  features jsonb not null,
  auc real,
  brier real,
  brier_base real,
  n_train int not null default 0,
  n_test int not null default 0,
  n_conversions int not null default 0,
  passed boolean not null default false,
  reason text,
  calibration jsonb,
  fitted_at timestamptz not null default now(),
  primary key (tenant_id, kind, k)
);

do $$
begin
  -- 'propensity' is scored from the first k events, whatever they are; 'propensity_preform' is cut
  -- at the visitor's first form-field event, so it must predict from browsing alone.
  alter table bx_models drop constraint if exists bx_models_kind_check;
  alter table bx_models add constraint bx_models_kind_check check (kind in ('propensity','propensity_preform'));
exception when undefined_table then null;
end $$;

create table if not exists bx_propensity (
  tenant_id uuid not null references tenants(id) on delete cascade,
  session_id text not null,
  kind text not null default 'propensity',
  k int not null,
  p real not null,
  scored_at timestamptz not null default now(),
  primary key (tenant_id, session_id, kind, k)
);
alter table bx_propensity add column if not exists kind text not null default 'propensity';
do $$
declare n int;
begin
  -- A database created before the pre-form variant has a 3-column key; widen it once.
  select count(*) into n
    from pg_constraint c
    join unnest(c.conkey) k on true
    join pg_attribute a on a.attrelid = c.conrelid and a.attnum = k
   where c.conrelid = 'bx_propensity'::regclass and c.contype = 'p' and a.attname = 'kind';
  if n = 0 then
    alter table bx_propensity drop constraint bx_propensity_pkey;
    alter table bx_propensity add primary key (tenant_id, session_id, kind, k);
  end if;
exception when undefined_table then null;
end $$;

-- One row per weekly refit. `stable` is the ARI ≥ 0.6 gate against the previous run; an unstable
-- run is stored but never shown, so the instability itself stays visible to us.
create table if not exists bx_archetype_runs (
  tenant_id uuid not null references tenants(id) on delete cascade,
  run_id bigserial,
  run_at timestamptz not null default now(),
  n_sessions int not null default 0,
  n_clusters int not null default 0,
  n_noise int not null default 0,
  eps real,
  min_pts int,
  ari real,
  silhouette real,
  stable boolean not null default false,
  reason text,
  primary key (tenant_id, run_id)
);

-- A cluster gets a name only after a strategist approves the LLM's draft (spec §5).
create table if not exists bx_archetypes (
  tenant_id uuid not null references tenants(id) on delete cascade,
  run_id bigint not null,
  label int not null,
  draft_name text,
  name text,
  approved_by uuid,
  approved_at timestamptz,
  centroid jsonb not null,
  n_sessions int not null default 0,
  conv_rate real,
  qualified_rate real,
  eqi_median real,
  primary key (tenant_id, run_id, label)
);

create table if not exists bx_session_archetype (
  tenant_id uuid not null references tenants(id) on delete cascade,
  session_id text not null,
  run_id bigint not null,
  label int not null,
  primary key (tenant_id, session_id, run_id)
);
create index if not exists bx_session_archetype_run on bx_session_archetype (tenant_id, run_id, label);

-- Cached LLM pattern summaries. Only the claims that survived validation are stored, together with
-- the aggregates they were drawn from, so a summary can always be audited against its evidence.
create table if not exists bx_patterns (
  tenant_id uuid primary key references tenants(id) on delete cascade,
  days int not null,
  payload jsonb not null,
  model text,
  generated_at timestamptz not null default now()
);

do $$
declare t text;
begin
  foreach t in array array[
    'bx_pageviews','bx_events','bx_sections','bx_move','bx_sessions','bx_session_pages',
    'bx_replay_chunks','bx_heat_anon','bx_scroll_anon','bx_studies','bx_weights',
    'bx_models','bx_propensity','bx_archetype_runs','bx_archetypes','bx_session_archetype','bx_patterns'
  ] loop
    execute format('alter table %I enable row level security', t);
    execute format('alter table %I force row level security', t);
    execute format('drop policy if exists tenant_isolation on %I', t);
    execute format('create policy tenant_isolation on %I using (tenant_id = any (app_tenants())) with check (tenant_id = any (app_tenants()))', t);
    execute format('grant select, insert, update, delete on %I to app_user', t);
  end loop;
end $$;
grant usage on all sequences in schema public to app_user;
