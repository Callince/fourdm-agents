-- SEO Campaign Manager — shared SEO schema (lead-owned; every slice reads it). Idempotent.

-- ───────────── Brief (SEO fields) ─────────────
alter table campaigns add column if not exists site_scope text not null default 'domain';      -- domain | subdomain | folder
alter table campaigns add column if not exists priority_pages jsonb not null default '[]';     -- [url]
alter table campaigns add column if not exists languages text not null default '';
alter table campaigns add column if not exists targets jsonb not null default '{}';            -- {organic_sessions?, non_brand_clicks?, leads?, sales?, revenue?, sov_pct?, named_keywords?:[..]}
alter table campaigns add column if not exists business_value jsonb not null default '{}';     -- {currency, aov?, lead_value?, lead_to_sale_pct?}
alter table campaigns add column if not exists platform jsonb not null default '{}';           -- {cms, who_can_change, content_per_month, dev_hours_per_month}
alter table campaigns add column if not exists seed_keywords jsonb not null default '[]';      -- [string]
alter table campaigns add column if not exists brand_terms jsonb not null default '[]';        -- [string] brand-name variants
alter table campaigns add column if not exists negative_terms jsonb not null default '[]';     -- [string]
alter table campaigns add column if not exists scope jsonb not null default '[]';              -- [scope key] — see src/lib/seo.ts SCOPE_CATALOG
alter table campaigns add column if not exists scope_suggestions jsonb;
alter table campaigns add column if not exists depth text not null default 'standard';         -- standard | deep
alter table campaigns add column if not exists tracked_keywords int not null default 1000;     -- keywords tracked for this brand

alter table documents drop constraint if exists documents_kind_check;
alter table documents add constraint documents_kind_check check (kind in ('brief','sales'));

-- ───────────── First-party rows (Connect slice writes) ─────────────
alter table gsc_rows add column if not exists country text not null default '';
alter table gsc_rows add column if not exists device text not null default '';
alter table gsc_rows add column if not exists search_type text not null default 'web';         -- web | image | video | news | discover
create index if not exists gsc_rows_tenant_query on gsc_rows (tenant_id, query);
-- gsc_rows_tenant_type_date_clicks (covering index for the Connect page's anonymised-share sum, 20 s -> 2.5 s
-- on a 5 M-row brand) is deliberately NOT created here. On this app's embedded database (pglite), building it
-- on an existing multi-million-row gsc_rows table took well over 1.5 hours of 100%-CPU work with no sign of
-- finishing, and — because this file re-runs on every restart — would retry and re-block the app the same way
-- on every future restart, crash or redeploy. Accepted tradeoff: that one query stays slower without it.
alter table ga4_rows add column if not exists engagement_seconds float8 not null default 0;

-- GA4 by page (all channels kept; `channel` lets agents filter to Organic Search / AI referrers).
create table if not exists ga4_pages (
  id bigserial primary key,
  tenant_id uuid not null references tenants(id) on delete cascade,
  source text not null,                            -- windsor | direct | oauth | bigquery | demo
  date date not null,
  channel text not null default '',
  page_path text not null default '',
  views float8 not null default 0,
  users float8 not null default 0,
  sessions float8 not null default 0,
  entrances float8 not null default 0,
  engagement_seconds float8 not null default 0,
  key_events float8 not null default 0,
  pulled_at timestamptz not null default now()
);
create index if not exists ga4_pages_tenant_date on ga4_pages (tenant_id, date);

-- Page-to-page movement of organic sessions. source = 'bigquery' (exact, from the GA4 export) or
-- 'reconstructed' (from landing page + referrer aggregates — an approximation, always labelled).
create table if not exists ga4_paths (
  id bigserial primary key,
  tenant_id uuid not null references tenants(id) on delete cascade,
  source text not null,
  from_date date not null,
  to_date date not null,
  channel text not null default 'Organic Search',
  landing_page text not null default '',
  step int not null default 1,                     -- 1 = landing → second page
  from_page text not null default '',
  to_page text not null default '',                -- '(exit)' when the session ended on from_page
  sessions float8 not null default 0,
  conversions float8 not null default 0,           -- sessions on this edge that later fired a key event
  pulled_at timestamptz not null default now()
);
create index if not exists ga4_paths_tenant on ga4_paths (tenant_id, from_date);

create table if not exists ga4_events (
  id bigserial primary key,
  tenant_id uuid not null references tenants(id) on delete cascade,
  source text not null,
  date date not null,
  channel text not null default '',
  event_name text not null default '',
  page_path text not null default '',
  is_key_event boolean not null default false,
  count float8 not null default 0,
  pulled_at timestamptz not null default now()
);
create index if not exists ga4_events_tenant_date on ga4_events (tenant_id, date);

-- ───────────── Paid-tool cache: a pull is never repeated for the same brand + request ─────────────
create table if not exists api_cache (
  id bigserial primary key,
  tenant_id uuid not null references tenants(id) on delete cascade,
  provider text not null,                          -- dataforseo | ahrefs | apify | pagespeed | bing | …
  endpoint text not null,
  key_hash text not null,                          -- sha256 of endpoint + canonical request
  request jsonb,
  response jsonb,
  cost_usd float8,
  fetched_at timestamptz not null default now(),
  unique (tenant_id, provider, key_hash)
);

-- ───────────── Keyword / SERP / ranking stores (Keywords slice writes) ─────────────
create table if not exists kw_metrics (
  id bigserial primary key,
  tenant_id uuid not null references tenants(id) on delete cascade,
  keyword text not null,
  geo text not null default '',                    -- country code or city
  volume float8,
  difficulty float8,
  cpc float8,
  intent text,
  trend jsonb,                                     -- [{month, volume}]
  serp_features jsonb,                             -- [feature]
  ai_overview boolean,
  source text not null,                            -- dataforseo | ahrefs | gsc | demo
  fetched_at timestamptz not null default now(),
  unique (tenant_id, keyword, geo, source)
);

-- What each domain (the brand and every competitor) ranks for.
create table if not exists domain_keywords (
  id bigserial primary key,
  tenant_id uuid not null references tenants(id) on delete cascade,
  campaign_id uuid not null references campaigns(id) on delete cascade,
  domain text not null,
  is_brand boolean not null default false,
  keyword text not null,
  position float8,
  url text not null default '',
  volume float8,
  traffic_est float8,                              -- third-party estimate, never first-party
  cluster text not null default '',
  source text not null,
  fetched_at timestamptz not null default now()
);
create index if not exists domain_keywords_campaign on domain_keywords (campaign_id, domain);

create table if not exists serp_rows (
  id bigserial primary key,
  tenant_id uuid not null references tenants(id) on delete cascade,
  campaign_id uuid not null references campaigns(id) on delete cascade,
  keyword text not null,
  geo text not null default '',
  device text not null default 'mobile',
  kind text not null default 'organic',            -- organic | ai_overview | featured_snippet | people_also_ask | local_pack | video | images | shopping | news | knowledge_panel
  rank int,
  domain text not null default '',
  url text not null default '',
  title text not null default '',
  source text not null,
  fetched_at timestamptz not null default now()
);
create index if not exists serp_rows_campaign on serp_rows (campaign_id, keyword);

-- The 1,000 (campaigns.tracked_keywords) keywords tracked for the brand, and their daily positions.
create table if not exists tracked_keywords (
  id bigserial primary key,
  tenant_id uuid not null references tenants(id) on delete cascade,
  campaign_id uuid not null references campaigns(id) on delete cascade,
  keyword text not null,
  cluster text not null default '',
  kw_type text not null default '',
  target_url text not null default '',
  target_position int,
  target_month text,
  priority int not null default 3,
  unique (campaign_id, keyword)
);
create table if not exists rank_history (
  id bigserial primary key,
  tenant_id uuid not null references tenants(id) on delete cascade,
  campaign_id uuid not null references campaigns(id) on delete cascade,
  keyword text not null,
  date date not null,
  position float8,                                 -- null = not in the top 100
  url text not null default '',
  source text not null,                            -- gsc | dataforseo | ahrefs | demo
  unique (campaign_id, keyword, date, source)
);
create index if not exists rank_history_campaign on rank_history (campaign_id, date);
-- Positions per location named in the brief (paid rank checks, only when live). rank_history stays the all-locations
-- figure. geo = country code ("IN") or city name; query = what was searched there: the keyword itself in a country,
-- "<keyword> in <city>" for a city. Search Console's per-country figures are read straight from gsc_rows.
create table if not exists rank_history_geo (
  id bigserial primary key,
  tenant_id uuid not null references tenants(id) on delete cascade,
  campaign_id uuid not null references campaigns(id) on delete cascade,
  keyword text not null,
  geo text not null,
  geo_kind text not null default 'country',        -- country | city
  query text not null,
  date date not null,
  position float8,                                 -- null = not in the results checked
  url text not null default '',
  source text not null,                            -- dataforseo
  unique (campaign_id, keyword, geo, date, source)
);
create index if not exists rank_history_geo_campaign on rank_history_geo (campaign_id, geo, date);

-- ───────────── Crawl store (Technical slice writes; on-page, architecture, E-E-A-T read) ─────────────
create table if not exists crawl_pages (
  id bigserial primary key,
  tenant_id uuid not null references tenants(id) on delete cascade,
  campaign_id uuid not null references campaigns(id) on delete cascade,
  site text not null,                              -- registrable domain crawled
  is_own boolean not null default true,
  url text not null,
  status int,
  depth int,
  indexable boolean,
  page_type text not null default '',              -- home | category | product | service | article | location | faq | other
  template text not null default '',
  title text not null default '',
  meta_description text not null default '',
  h1 text not null default '',
  headings jsonb,                                  -- [{level, text}]
  word_count int,
  canonical text not null default '',
  robots text not null default '',
  hreflang jsonb,
  schema_types jsonb,                              -- [type]
  schema_raw jsonb,                                -- parsed JSON-LD blocks (trimmed)
  schema_errors jsonb,
  inlinks int,
  outlinks int,
  links jsonb,                                     -- internal links: [{to, anchor}] (capped)
  images int,
  images_missing_alt int,
  image_samples jsonb,                             -- [{src, alt}]
  render_diff jsonb,                               -- {words_raw, words_rendered, links_raw, links_rendered, schema_only_rendered, title_changed}
  load_ms int,
  bytes int,
  text_excerpt text,
  redirect_to text,
  crawled_at timestamptz not null default now(),
  unique (campaign_id, url)
);
create index if not exists crawl_pages_campaign on crawl_pages (campaign_id, site);

-- ───────────── Authority / AI / local stores (Authority slice writes) ─────────────
create table if not exists backlinks (
  id bigserial primary key,
  tenant_id uuid not null references tenants(id) on delete cascade,
  campaign_id uuid not null references campaigns(id) on delete cascade,
  domain text not null,                            -- the linked-to domain (brand or competitor)
  is_brand boolean not null default false,
  ref_domain text not null,
  dr float8,
  links int,
  dofollow boolean,
  first_seen date,
  last_seen date,
  lost boolean not null default false,
  anchor text not null default '',
  target_url text not null default '',
  spam_score float8,
  source text not null,
  fetched_at timestamptz not null default now()
);
create index if not exists backlinks_campaign on backlinks (campaign_id, domain);

create table if not exists ai_probes (
  id bigserial primary key,
  tenant_id uuid not null references tenants(id) on delete cascade,
  campaign_id uuid not null references campaigns(id) on delete cascade,
  engine text not null,                            -- chatgpt | claude | perplexity | gemini | copilot | google_ai_overview | google_ai_mode
  prompt text not null,
  cluster text not null default '',
  run int not null default 1,                      -- answers vary: every prompt is asked more than once
  mentioned boolean,
  cited boolean,
  cited_url text not null default '',
  sentiment text,
  competitors jsonb,                               -- [domain or brand named]
  sources jsonb,                                   -- [domain cited by the engine]
  answer_excerpt text,
  source text not null,                            -- dataforseo | ahrefs | apify | selenium | demo
  at timestamptz not null default now()
);
create index if not exists ai_probes_campaign on ai_probes (campaign_id, engine);

create table if not exists local_rows (
  id bigserial primary key,
  tenant_id uuid not null references tenants(id) on delete cascade,
  campaign_id uuid not null references campaigns(id) on delete cascade,
  location text not null,
  keyword text not null,
  kind text not null default 'pack',               -- pack | maps | organic
  business text not null default '',
  domain text not null default '',
  is_brand boolean not null default false,
  rank int,
  rating float8,
  reviews int,
  source text not null,
  at timestamptz not null default now()
);
create index if not exists local_rows_campaign on local_rows (campaign_id, location);

-- Search-engine algorithm change log — global reference data (no tenant): written with sys(), readable by all.
create table if not exists algo_updates (
  id bigserial primary key,
  engine text not null,                            -- google | bing | yandex | baidu
  date date,
  title text not null,
  url text not null default '',
  kind text not null default '',                   -- core | spam | documentation | feature | other
  official boolean not null default false,
  summary text,
  fetched_at timestamptz not null default now(),
  unique (engine, title, url)
);
grant select on algo_updates to app_user;

-- ───────────── Work plan, tracking, models (Plan slice writes) ─────────────
create table if not exists work_items (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references tenants(id) on delete cascade,
  campaign_id uuid not null references campaigns(id) on delete cascade,
  sort int not null default 0,
  workstream text not null,                        -- technical | content | architecture | authority | ai | local | conversion | tracking
  agent text not null default '',                  -- the agent whose action this is
  action_id text not null default '',
  title text not null,
  detail text not null default '',
  how_to text not null default '',                 -- exact change for the person doing it (recommend-only: the app never changes the site)
  cluster text not null default '',
  keywords jsonb not null default '[]',
  page text not null default '',
  owner text not null default '',                  -- developer | writer | seo | pr | designer
  effort_hours float8,
  impact jsonb,                                    -- {metric, value, low, high, basis}
  priority int not null default 3,                 -- 1 highest
  start_month text,
  end_month text,
  depends_on text not null default '',
  journey_stage text not null default '',          -- awareness | consideration | decision | local action | retention
  kpi text not null default '',
  kpi_target text not null default '',
  fits_capacity boolean not null default true,
  status text not null default 'todo' check (status in ('todo','doing','done','dropped')),
  done_at timestamptz,
  evidence jsonb not null default '[]'
);
create index if not exists work_items_campaign on work_items (campaign_id, sort);

create table if not exists tracking_snapshots (
  id bigserial primary key,
  tenant_id uuid not null references tenants(id) on delete cascade,
  campaign_id uuid not null references campaigns(id) on delete cascade,
  kind text not null,                              -- funnel | ranks | sov | backlinks | ai | technical | status_board
  at timestamptz not null default now(),
  data jsonb not null
);
create index if not exists tracking_snapshots_campaign on tracking_snapshots (campaign_id, kind, at desc);

create table if not exists ml_models (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references tenants(id) on delete cascade,
  campaign_id uuid not null references campaigns(id) on delete cascade,
  kind text not null,                              -- win_probability | forecast
  status text not null default 'training',         -- training | ready | insufficient_data | error
  algo text,
  metrics jsonb,                                   -- held-out only
  features jsonb,
  path text,
  error text,
  created_at timestamptz not null default now()
);

alter table alerts add column if not exists campaign_id uuid;
alter table alerts add column if not exists reason text;
alter table alerts add column if not exists action text;

-- The keyword board as last built (src/server/keywords): on a large brand a build takes 1–3 minutes, so a restart
-- serves this one at once and rebuilds only when `version` (what it was computed from) no longer matches.
create table if not exists keyword_boards (
  campaign_id uuid primary key references campaigns(id) on delete cascade,
  tenant_id uuid not null references tenants(id) on delete cascade,
  version text not null,
  board jsonb not null,
  built_at timestamptz not null default now()
);

do $$
declare t text;
begin
  foreach t in array array[
    'ga4_pages','ga4_paths','ga4_events','api_cache','kw_metrics','domain_keywords','serp_rows','tracked_keywords','rank_history','rank_history_geo',
    'crawl_pages','backlinks','ai_probes','local_rows','work_items','tracking_snapshots','ml_models','keyword_boards'
  ] loop
    execute format('alter table %I enable row level security', t);
    execute format('alter table %I force row level security', t);
    execute format('drop policy if exists tenant_isolation on %I', t);
    execute format('create policy tenant_isolation on %I using (tenant_id = any (app_tenants())) with check (tenant_id = any (app_tenants()))', t);
    execute format('grant select, insert, update, delete on %I to app_user', t);
  end loop;
end $$;
grant usage on all sequences in schema public to app_user;
