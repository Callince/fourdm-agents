-- Brand Measurement Manager — measurement layer (lead-owned; loads after audit.sql).
-- Every table: tenant_id + row-level security. Idempotent: runs on every boot.

-- ───────────── Planned audience: what the campaign set out to reach ─────────────
-- One row per planned audience segment of a brief. `available_size` is the total audience that exists in the segment
-- (the platform's estimate, the media plan, or typed by the user) — the denominator of funnel fill.
create table if not exists audience_plan (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references tenants(id) on delete cascade,
  campaign_id uuid not null references campaigns(id) on delete cascade,
  name text not null,
  funnel_stage text not null default 'awareness',   -- awareness | consideration | conversion | retention
  platform text not null default '',                -- '' = across platforms
  available_size float8,                            -- people in the segment; null = not known yet
  size_basis text not null default 'assumed',       -- observed (platform estimate) | estimated (media plan / model) | assumed (typed)
  size_source text not null default '',             -- "Meta reach estimate 2026-12-01", "Media plan v3", "Audience+ segment", …
  planned_reach float8,                             -- the reach the plan promised, if any
  planned_budget float8,
  match jsonb not null default '{}'::jsonb,         -- {platforms[], funnel_stages[], audience_types[], campaign_like[], adset_like[], audience_like[]} — which delivery rows belong to it
  notes text not null default '',
  sort int not null default 0,
  origin text not null default 'manual',            -- manual | suggested | import | demo
  created_at timestamptz not null default now(), updated_at timestamptz not null default now()
);
create index if not exists audience_plan_campaign on audience_plan (campaign_id, sort);

-- ───────────── Demographic breakdowns (never crossed with each other: one dim per row) ─────────────
-- Paid delivery by who saw it. Month grain. `dim` in: age | gender | age_gender | region | country | device | placement.
create table if not exists ad_demo (
  id bigserial primary key,
  tenant_id uuid not null references tenants(id) on delete cascade,
  source text not null, platform text not null, account_id text not null default '',
  campaign text not null default '',                -- '' = account level
  month date not null,
  dim text not null, val text not null,
  spend float8 not null default 0, impressions float8 not null default 0, reach float8, clicks float8 not null default 0,
  conversions float8 not null default 0, leads float8 not null default 0, revenue float8 not null default 0,
  pulled_at timestamptz not null default now()
);
create index if not exists ad_demo_tenant on ad_demo (tenant_id, platform, dim, month);

-- Website visitors by who they are. Month grain. `dim` in: age | gender | interest | country | region | city | language |
-- new_returning | device | os | browser. GA4 withholds rows under its thresholds: totals of a dim can be below site totals.
create table if not exists ga4_demo (
  id bigserial primary key,
  tenant_id uuid not null references tenants(id) on delete cascade,
  source text not null, month date not null,
  dim text not null, val text not null, channel text not null default '',   -- '' = all channels
  sessions float8 not null default 0, users float8 not null default 0, new_users float8 not null default 0,
  engaged_sessions float8 not null default 0, engagement_seconds float8 not null default 0,
  views float8 not null default 0, key_events float8 not null default 0, revenue float8 not null default 0,
  pulled_at timestamptz not null default now()
);
create index if not exists ga4_demo_tenant on ga4_demo (tenant_id, dim, month);

-- What each page of the brand's site is about (crawled with Scrapy / Selenium; used for content affinity and intent).
create table if not exists site_pages (
  id bigserial primary key,
  tenant_id uuid not null references tenants(id) on delete cascade,
  campaign_id uuid not null references campaigns(id) on delete cascade,
  page_path text not null, url text not null default '', status int,
  title text not null default '', h1 text not null default '', word_count int,
  page_type text not null default '',               -- home | category | product | article | pricing | compare | locator | form | support | about | other
  topic text not null default '',                   -- cluster label
  intent text not null default '',                  -- learn | compare | buy | support | brand
  has_form boolean not null default false, has_price boolean not null default false,
  method text not null default '',                  -- scrapy | selenium | path_rules
  read_at timestamptz not null default now(),
  unique (campaign_id, page_path)
);

-- ───────────── Narratives ─────────────
-- One row per distinct creative message of a brief (the ad's copy, or its name when no copy is exposed).
create table if not exists narrative_map (
  id bigserial primary key,
  tenant_id uuid not null references tenants(id) on delete cascade,
  campaign_id uuid not null references campaigns(id) on delete cascade,
  entity_key text not null,                         -- dim_entity.entity_key of the ad (level 'ad'), or of the campaign when ads are not exposed
  platform text not null default '', narrative_text text not null default '',
  theme text not null default '',                   -- NARRATIVE_THEMES key (src/lib/measure.ts)
  sub_theme text not null default '',               -- emergent cluster label inside the theme
  hook text not null default '', offer text not null default '', tone text not null default '', cta text not null default '',
  method text not null default '',                  -- rules | cluster | model
  confidence float8,
  unique (campaign_id, entity_key)
);
create index if not exists narrative_map_campaign on narrative_map (campaign_id, theme);

-- ───────────── SEO measurement ─────────────
create table if not exists seo_keywords (
  id bigserial primary key,
  tenant_id uuid not null references tenants(id) on delete cascade,
  campaign_id uuid not null references campaigns(id) on delete cascade,
  keyword text not null, cluster text not null default '', kw_type text not null default '',   -- brand | non_brand | product | category | local | question
  target_url text not null default '', target_position int, volume float8, cpc float8, difficulty float8,
  origin text not null default 'manual',            -- manual | gsc | import | demo
  created_at timestamptz not null default now(),
  unique (campaign_id, keyword)
);
create table if not exists seo_rank_history (
  id bigserial primary key,
  tenant_id uuid not null references tenants(id) on delete cascade,
  campaign_id uuid not null references campaigns(id) on delete cascade,
  keyword text not null, date date not null,
  position float8,                                  -- null = not in the top 100
  url text not null default '', source text not null,   -- gsc | dataforseo | import | demo
  unique (campaign_id, keyword, date, source)
);
create index if not exists seo_rank_history_campaign on seo_rank_history (campaign_id, date);
-- Site-level Search Console totals per day (the authoritative grain: summing query rows undercounts, Google hides rare queries).
create table if not exists seo_site_daily (
  id bigserial primary key,
  tenant_id uuid not null references tenants(id) on delete cascade,
  source text not null, date date not null,
  segment text not null default 'total',            -- total | brand | non_brand
  clicks float8 not null default 0, impressions float8 not null default 0, position float8,
  pulled_at timestamptz not null default now(),
  unique (tenant_id, source, date, segment)
);
-- Authority over time: one row per snapshot.
create table if not exists seo_authority (
  id bigserial primary key,
  tenant_id uuid not null references tenants(id) on delete cascade,
  campaign_id uuid not null references campaigns(id) on delete cascade,
  domain text not null, is_brand boolean not null default true, date date not null,
  ref_domains float8, backlinks float8, domain_rank float8, new_ref_domains float8, lost_ref_domains float8,
  source text not null,                             -- dataforseo | ahrefs | import | demo
  unique (campaign_id, domain, date, source)
);
-- Presence in AI answers: one row per engine × prompt × run.
create table if not exists seo_ai_probes (
  id bigserial primary key,
  tenant_id uuid not null references tenants(id) on delete cascade,
  campaign_id uuid not null references campaigns(id) on delete cascade,
  engine text not null, prompt text not null, cluster text not null default '',
  mentioned boolean, cited boolean, cited_url text not null default '', sentiment text not null default '',
  competitors jsonb, answer_excerpt text not null default '', source text not null, at timestamptz not null default now()
);
create index if not exists seo_ai_probes_campaign on seo_ai_probes (campaign_id, at);
alter table seo_ai_probes add column if not exists run int not null default 1;              -- the n-th time this question was asked in one pipeline run
alter table seo_ai_probes add column if not exists stage text not null default '';           -- journey stage of the question
alter table seo_ai_probes add column if not exists sources jsonb;                            -- domains the answer cites
alter table seo_ai_probes add column if not exists model text not null default '';
-- One row per run of the AI-answers pipeline: its stages with their status, what it read and what it could not.
create table if not exists seo_ai_runs (
  id bigserial primary key,
  tenant_id uuid not null references tenants(id) on delete cascade,
  campaign_id uuid not null references campaigns(id) on delete cascade,
  trigger text not null default 'manual', status text not null default 'running',            -- running | done | partial | failed
  stages jsonb not null default '[]'::jsonb, prompts jsonb, readiness jsonb, gaps jsonb,
  questions int not null default 0, answers int not null default 0, cost_usd float8 not null default 0,
  started_at timestamptz not null default now(), finished_at timestamptz
);
create index if not exists seo_ai_runs_campaign on seo_ai_runs (campaign_id, started_at desc);
-- SEO work that shipped (imported from the SEO Campaign Manager's plan/execution exports, or logged by hand): the "what we did" side of an achievement.
create table if not exists seo_work_log (
  id bigserial primary key,
  tenant_id uuid not null references tenants(id) on delete cascade,
  campaign_id uuid not null references campaigns(id) on delete cascade,
  done_on date, workstream text not null default '', title text not null, detail text not null default '',
  page text not null default '', keywords jsonb, status text not null default 'done',
  origin text not null default 'manual', created_at timestamptz not null default now()
);

-- ───────────── Computed results ─────────────
-- A computed module result for a brief and a period. `version` changes when the data underneath changes (newest pull).
create table if not exists measure_cache (
  id bigserial primary key,
  tenant_id uuid not null references tenants(id) on delete cascade,
  campaign_id uuid not null references campaigns(id) on delete cascade,
  module text not null, from_date date not null, to_date date not null, variant text not null default '',
  version text not null, result jsonb not null, ms int, computed_at timestamptz not null default now(),
  unique (campaign_id, module, from_date, to_date, variant)
);
-- Longer work (model training, the insight council): started in the background, polled by the page.
create table if not exists measure_jobs (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references tenants(id) on delete cascade,
  campaign_id uuid not null references campaigns(id) on delete cascade,
  kind text not null, key text not null,            -- key = module|from|to|variant
  status text not null default 'running',           -- running | done | failed
  log jsonb not null default '[]'::jsonb, result jsonb, error text,
  started_at timestamptz not null default now(), finished_at timestamptz
);
create index if not exists measure_jobs_key on measure_jobs (campaign_id, kind, key, started_at desc);

-- The brand connect score over time (one row per brief × period end × pillar; pillar '' = the composite).
create table if not exists brand_scores (
  id bigserial primary key,
  tenant_id uuid not null references tenants(id) on delete cascade,
  campaign_id uuid not null references campaigns(id) on delete cascade,
  from_date date not null, to_date date not null, pillar text not null default '',
  score float8, value float8, unit text not null default '', coverage float8, status text not null default '', detail jsonb,
  computed_at timestamptz not null default now(),
  unique (campaign_id, from_date, to_date, pillar)
);

-- ───────────── The insight council (several models read the same fact pack) ─────────────
create table if not exists insight_runs (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references tenants(id) on delete cascade,
  campaign_id uuid not null references campaigns(id) on delete cascade,
  section text not null,                            -- overview | performance | funnel | narratives | website | audience | brand | seo | custom
  from_date date not null, to_date date not null, question text not null default '',
  mode text not null default 'council',             -- council | rules (no model could be reached)
  facts jsonb not null,                             -- the fact pack every analyst read: [{id,label,display,basis,source}]
  panel jsonb not null default '[]'::jsonb,         -- [{seat, provider, model, ok, ms, cost_usd, findings:[…], error}]
  synthesis jsonb,                                  -- {headline, summary_md, findings:[{title, body, evidence[], agree, of, dissent, confidence, action, horizon}], decisions[], watchouts[]}
  verification jsonb,                               -- {checked, rejected:[{finding, reason}], by:{provider,model}}
  cost_usd float8, ms int, created_by uuid, created_at timestamptz not null default now()
);
create index if not exists insight_runs_campaign on insight_runs (campaign_id, section, created_at desc);

do $$
declare t text;
begin
  foreach t in array array['audience_plan','ad_demo','ga4_demo','site_pages','narrative_map','seo_keywords','seo_rank_history','seo_site_daily',
                           'seo_authority','seo_ai_probes','seo_ai_runs','seo_work_log','measure_cache','measure_jobs','brand_scores','insight_runs'] loop
    execute format('alter table %I enable row level security', t);
    execute format('alter table %I force row level security', t);
    execute format('drop policy if exists tenant_isolation on %I', t);
    execute format('create policy tenant_isolation on %I using (tenant_id = any (app_tenants())) with check (tenant_id = any (app_tenants()))', t);
    execute format('grant select, insert, update, delete on %I to app_user', t);
  end loop;
end $$;
grant usage on all sequences in schema public to app_user;
