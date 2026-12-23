-- SEO Health Index slice: check findings, score snapshots, and the provenance ledger for every paid/vendor call. Idempotent.

-- One row per check finding of a score run (codes T, M, B, S, O, L, C, G, P — python/cgm/checks).
create table if not exists findings (
  id bigserial primary key,
  tenant_id uuid not null references tenants(id) on delete cascade,
  campaign_id uuid not null,
  run_key text not null,                           -- the score run that produced it
  audit text not null,                             -- technical | meta | backend | schema | onpage | backlinks | code | local | merchant
  code text not null,                              -- e.g. T01
  pillar text,                                     -- the SEO Health Index pillar it feeds (null = informational)
  severity text not null check (severity in ('critical','high','medium','low','info')),
  title text not null default '',
  affected int,
  total int,                                       -- denominator; null = not known (scored as half the site)
  penalty float8,                                  -- w_sev × (0.35 + 0.65 × affected/total)
  urls jsonb not null default '[]',
  evidence jsonb not null default '{}',
  fix text not null default '',
  effort_h float8,
  impact_class text,
  owner text,
  created_at timestamptz not null default now()
);
create index if not exists findings_run on findings (tenant_id, campaign_id, run_key);
alter table findings enable row level security; alter table findings force row level security;
drop policy if exists tenant_isolation on findings;
create policy tenant_isolation on findings using (tenant_id = any (app_tenants())) with check (tenant_id = any (app_tenants()));
grant select, insert, update, delete on findings to app_user;

-- One row per score run: the index, its pillars and the cross-checks shown beside it.
create table if not exists score_snapshots (
  id bigserial primary key,
  tenant_id uuid not null references tenants(id) on delete cascade,
  campaign_id uuid not null,
  run_key text not null,
  shi float8,                                      -- null = not measured
  pillars jsonb not null default '[]',
  areas jsonb not null default '{}',               -- SEO++-compatible per-audit scores
  seoplus_health float8,                           -- SEO++'s own health formula on the same findings (parity number)
  technical_pass_share float8,                     -- SCM's technical pass-share score, shown beside, never averaged
  coverage jsonb not null default '{}',
  created_at timestamptz not null default now()
);
create index if not exists score_snapshots_campaign on score_snapshots (tenant_id, campaign_id, created_at desc);
alter table score_snapshots enable row level security; alter table score_snapshots force row level security;
drop policy if exists tenant_isolation on score_snapshots;
create policy tenant_isolation on score_snapshots using (tenant_id = any (app_tenants())) with check (tenant_id = any (app_tenants()));
grant select, insert, update, delete on score_snapshots to app_user;

-- Provenance: every fresh vendor answer (or failure), its cleaned request, quality checks and the raw payload (gzip).
create table if not exists ingestion_runs (
  id bigserial primary key,
  tenant_id uuid not null references tenants(id) on delete cascade,
  source text not null,                            -- dataforseo | ahrefs | apify | pagespeed
  endpoint text not null,
  params_hash text not null,                       -- sha1 of the cleaned request
  params jsonb not null default '{}',              -- the request with anything credential-like redacted
  status text not null check (status in ('ok','quarantined')),
  quality jsonb not null default '[]',             -- [{check, detail}] issues found in the answer
  cost_usd float8,
  raw_gz bytea,                                    -- gzip of the raw answer as received
  bytes int,
  ms int,
  cached boolean not null default false,
  at timestamptz not null default now()
);
create index if not exists ingestion_runs_source on ingestion_runs (tenant_id, source, at desc);
alter table ingestion_runs enable row level security; alter table ingestion_runs force row level security;
drop policy if exists tenant_isolation on ingestion_runs;
create policy tenant_isolation on ingestion_runs using (tenant_id = any (app_tenants())) with check (tenant_id = any (app_tenants()));
grant select, insert, update, delete on ingestion_runs to app_user;

-- Per-tenant usage: one row per fresh vendor call (units = rows / items returned).
create table if not exists usage_ledger (
  id bigserial primary key,
  tenant_id uuid not null references tenants(id) on delete cascade,
  source text not null,
  kind text not null,                              -- the endpoint / actor
  units float8,
  cost_usd float8,
  ref bigint,                                      -- ingestion_runs.id
  at timestamptz not null default now()
);
create index if not exists usage_ledger_tenant on usage_ledger (tenant_id, at desc);
alter table usage_ledger enable row level security; alter table usage_ledger force row level security;
drop policy if exists tenant_isolation on usage_ledger;
create policy tenant_isolation on usage_ledger using (tenant_id = any (app_tenants())) with check (tenant_id = any (app_tenants()));
grant select, insert, update, delete on usage_ledger to app_user;
grant usage on all sequences in schema public to app_user;

-- AI visibility per engine per measurement (phase 2): kept across builds so a change can be tested for significance.
create table if not exists ai_vis_history (
  id bigserial primary key,
  tenant_id uuid not null references tenants(id) on delete cascade,
  campaign_id uuid not null references campaigns(id) on delete cascade,
  engine text not null,
  runs int not null,
  mentions int not null,
  cited int not null,
  source text not null default '',
  at timestamptz not null default now()
);
create index if not exists ai_vis_history_campaign on ai_vis_history (campaign_id, at desc);
alter table ai_vis_history enable row level security; alter table ai_vis_history force row level security;
drop policy if exists tenant_isolation on ai_vis_history;
create policy tenant_isolation on ai_vis_history using (tenant_id = any (app_tenants())) with check (tenant_id = any (app_tenants()));
grant select, insert, update, delete on ai_vis_history to app_user;
grant usage, select on sequence ai_vis_history_id_seq to app_user;

-- Brand knowledge graph (phase 2): one per brand, merged from every campaign's agent outputs.
create table if not exists brand_graphs (
  tenant_id uuid primary key references tenants(id) on delete cascade,
  graph jsonb not null,
  source_at timestamptz,                         -- newest agent run the graph was built from
  built_at timestamptz not null default now()
);
alter table brand_graphs enable row level security; alter table brand_graphs force row level security;
drop policy if exists tenant_isolation on brand_graphs;
create policy tenant_isolation on brand_graphs using (tenant_id = any (app_tenants())) with check (tenant_id = any (app_tenants()));
grant select, insert, update, delete on brand_graphs to app_user;

-- The brand's own social accounts by day, read through Windsor.ai (phase 2). A metric a platform does not report is null, never 0.
create table if not exists social_daily (
  id bigserial primary key,
  tenant_id uuid not null references tenants(id) on delete cascade,
  platform text not null,                      -- facebook_organic | instagram | youtube | linkedin_organic | tiktok_organic
  account_id text not null,
  account_name text not null default '',
  date date not null,
  followers float8, impressions float8, reach float8, engagements float8, video_views float8, profile_views float8, watch_minutes float8,
  source text not null default 'windsor',
  pulled_at timestamptz not null default now(),
  unique (tenant_id, platform, account_id, date)
);
-- Paid vs organic split (Facebook reports it for impressions; the unique-reach split is often null — then not measured).
alter table social_daily add column if not exists impressions_organic float8, add column if not exists impressions_paid float8,
  add column if not exists reach_organic float8, add column if not exists reach_paid float8;
create index if not exists social_daily_tenant on social_daily (tenant_id, platform, date desc);
alter table social_daily enable row level security; alter table social_daily force row level security;
drop policy if exists tenant_isolation on social_daily;
create policy tenant_isolation on social_daily using (tenant_id = any (app_tenants())) with check (tenant_id = any (app_tenants()));
grant select, insert, update, delete on social_daily to app_user;
grant usage, select on sequence social_daily_id_seq to app_user;
