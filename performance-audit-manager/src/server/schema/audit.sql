-- Performance Audit Manager — shared audit schema (lead-owned; every slice reads it). Idempotent.
-- A row in `campaigns` is one AUDIT of a brand (the brief + its window). Tenant tables carry tenant_id and RLS.
-- Tables WITHOUT tenant_id (market_*, algo_rules, category_benchmarks, calibration_points) are the shared, public-data or
-- aggregate stores: they are reached with sys() from server code only and never hold a client's raw first-party rows.

-- ───────────── Brief (S0) ─────────────
alter table campaigns add column if not exists languages text not null default '';
alter table campaigns add column if not exists landing_urls jsonb not null default '[]';        -- [url] the pages the ads sent people to (PageSpeed, funnel)
alter table campaigns add column if not exists objective_type text not null default 'leads';    -- leads | sales | awareness | app_installs
alter table campaigns add column if not exists kpis_promised jsonb not null default '[]';       -- [{kpi, target, unit}]
alter table campaigns add column if not exists audit_question text not null default '';
alter table campaigns add column if not exists business_value jsonb not null default '{}';      -- {currency, aov?, lead_value?, lead_to_sale_pct?}
alter table campaigns add column if not exists brand_terms jsonb not null default '[]';         -- [string] brand-name variants (brand search lift)
alter table campaigns add column if not exists platforms jsonb not null default '[]';           -- [platform key] in scope; empty = whatever is connected
alter table campaigns add column if not exists next_campaign jsonb not null default '{}';       -- {start_date?, end_date?, budget?, notes?} what S9 plans for
alter table campaigns add column if not exists naming_hint text not null default '';            -- the account's campaign-naming convention, if the user knows it
alter table campaigns add column if not exists depth text not null default 'standard';          -- lite | standard | deep
alter table campaigns add column if not exists cost_cap_usd float8 not null default 2.5;        -- hard cap for one run (<= 2.5)
alter table campaigns add column if not exists modelled_ok boolean;                             -- may modelled public data stand in for a missing first-party account? null = not asked yet
alter table campaigns alter column depth set default 'standard';
update campaigns set depth = 'standard' where depth not in ('lite','standard','deep');

alter table documents drop constraint if exists documents_kind_check;
alter table documents add constraint documents_kind_check check (kind in ('brief','leads','sales','plan'));

alter table agent_runs add column if not exists gate jsonb;                                      -- {name, passed, hard, reason, checks[{check, passed, value, limit, note}], overridden?, overridden_by?, overridden_at?}
alter table agent_runs drop constraint if exists agent_runs_status_check;
alter table agent_runs add constraint agent_runs_status_check check (status in ('queued','running','done','error','skipped','stopped','gate_failed','blocked'));
alter table campaigns add column if not exists run_state jsonb;                                  -- {state:'stopped'|'gate'|'partial', remaining[], at, reason, gate?}
alter table campaigns add column if not exists last_run jsonb;                                   -- {run_id, depth, cap_usd, spent_usd, partial, started_at, finished_at, dropped[]}

-- ───────────── First-party rows (Connect slice A writes) ─────────────
alter table ga4_rows add column if not exists engagement_seconds float8 not null default 0;
alter table gsc_rows add column if not exists country text not null default '';
alter table gsc_rows add column if not exists device text not null default '';
alter table gsc_rows add column if not exists search_type text not null default 'web';
create index if not exists gsc_rows_tenant_query on gsc_rows (tenant_id, query);

-- ad_rows: one row per platform × account × campaign × ad set × ad × placement × day, in the ACCOUNT's currency.
alter table ad_rows add column if not exists currency text not null default '';
alter table ad_rows add column if not exists campaign_ext_id text not null default '';
alter table ad_rows add column if not exists adset_ext_id text not null default '';
alter table ad_rows add column if not exists ad_ext_id text not null default '';
alter table ad_rows add column if not exists campaign_type text not null default '';           -- search | pmax | display | video | demand_gen | shopping | social | lead_form | …
alter table ad_rows add column if not exists format text not null default '';                  -- image | video | carousel | collection | text | responsive | …
alter table ad_rows add column if not exists placement text not null default '';
alter table ad_rows add column if not exists device text not null default '';
alter table ad_rows add column if not exists landing_url text not null default '';
alter table ad_rows add column if not exists link_clicks float8 not null default 0;            -- outbound/link clicks; = clicks where the platform has one click type
alter table ad_rows add column if not exists engagements float8 not null default 0;
alter table ad_rows add column if not exists thruplays float8 not null default 0;
alter table ad_rows add column if not exists purchases float8 not null default 0;
alter table ad_rows add column if not exists installs float8 not null default 0;
alter table ad_rows add column if not exists creative_url text not null default '';            -- thumbnail / asset URL when exposed
create index if not exists ad_rows_tenant_campaign_date on ad_rows (tenant_id, platform, campaign, date);

-- Reach and frequency are not additive over days: stored per entity and period as the platform reports them.
create table if not exists ad_reach (
  id bigserial primary key,
  tenant_id uuid not null references tenants(id) on delete cascade,
  source text not null, platform text not null, account_id text not null default '',
  level text not null,                             -- account | campaign | adset | ad
  campaign text not null default '', adset text not null default '', ad text not null default '',
  period_start date not null, period_end date not null,   -- one week, or the whole flight
  reach float8, frequency float8, impressions float8, spend float8,
  pulled_at timestamptz not null default now()
);
create index if not exists ad_reach_tenant on ad_reach (tenant_id, platform, level, period_start);

-- Google Ads search terms (month grain).
create table if not exists ad_search_terms (
  id bigserial primary key,
  tenant_id uuid not null references tenants(id) on delete cascade,
  source text not null, platform text not null default 'google_ads', account_id text not null default '',
  campaign text not null default '', adgroup text not null default '', search_term text not null, match_type text not null default '',
  month date not null,
  spend float8 not null default 0, impressions float8 not null default 0, clicks float8 not null default 0, conversions float8 not null default 0, revenue float8 not null default 0,
  pulled_at timestamptz not null default now()
);
create index if not exists ad_search_terms_tenant on ad_search_terms (tenant_id, campaign, month);

-- Google Ads keywords with Quality Score (month grain).
create table if not exists ad_keywords (
  id bigserial primary key,
  tenant_id uuid not null references tenants(id) on delete cascade,
  source text not null, platform text not null default 'google_ads', account_id text not null default '',
  campaign text not null default '', adgroup text not null default '', keyword text not null, match_type text not null default '',
  month date not null,
  quality_score float8, expected_ctr text, ad_relevance text, landing_page_experience text,
  spend float8 not null default 0, impressions float8 not null default 0, clicks float8 not null default 0, conversions float8 not null default 0,
  pulled_at timestamptz not null default now()
);
create index if not exists ad_keywords_tenant on ad_keywords (tenant_id, campaign, month);

-- Search impression share by campaign and day (fractions 0–1; null when the platform reports "<10%").
create table if not exists ad_impression_share (
  id bigserial primary key,
  tenant_id uuid not null references tenants(id) on delete cascade,
  source text not null, platform text not null default 'google_ads', account_id text not null default '',
  campaign text not null default '', date date not null,
  impression_share float8, lost_budget float8, lost_rank float8, top_share float8, abs_top_share float8,
  impressions float8 not null default 0, spend float8 not null default 0,
  pulled_at timestamptz not null default now()
);
create index if not exists ad_is_tenant on ad_impression_share (tenant_id, campaign, date);

-- Account-level totals as the platform reports them, pulled separately from the detail rows: the S2 reconciliation gate compares the two.
create table if not exists ad_account_totals (
  id bigserial primary key,
  tenant_id uuid not null references tenants(id) on delete cascade,
  source text not null, platform text not null, account_id text not null default '', currency text not null default '',
  month date not null, spend float8 not null default 0, impressions float8 not null default 0, clicks float8 not null default 0,
  pulled_at timestamptz not null default now()
);
create index if not exists ad_account_totals_tenant on ad_account_totals (tenant_id, platform, month);

-- Brand's own organic social: account-day totals and posts.
create table if not exists social_rows (
  id bigserial primary key,
  tenant_id uuid not null references tenants(id) on delete cascade,
  source text not null, platform text not null,    -- facebook | instagram | youtube | linkedin
  account_id text not null default '', account_name text not null default '', date date not null,
  reach float8, impressions float8, engagements float8, followers float8, new_followers float8, profile_views float8, video_views float8,
  pulled_at timestamptz not null default now()
);
create index if not exists social_rows_tenant_date on social_rows (tenant_id, platform, date);
create table if not exists social_posts (
  id bigserial primary key,
  tenant_id uuid not null references tenants(id) on delete cascade,
  source text not null, platform text not null, account_id text not null default '', post_id text not null default '',
  date date not null, post_type text not null default '', text text not null default '', url text not null default '',
  reach float8, impressions float8, likes float8, comments float8, shares float8, saves float8, video_views float8,
  pulled_at timestamptz not null default now()
);
create index if not exists social_posts_tenant on social_posts (tenant_id, platform, date);

-- GA4 by page, paths and events (as in the sibling apps).
create table if not exists ga4_pages (
  id bigserial primary key,
  tenant_id uuid not null references tenants(id) on delete cascade,
  source text not null, date date not null, channel text not null default '', page_path text not null default '',
  views float8 not null default 0, users float8 not null default 0, sessions float8 not null default 0, entrances float8 not null default 0,
  engagement_seconds float8 not null default 0, key_events float8 not null default 0,
  pulled_at timestamptz not null default now()
);
create index if not exists ga4_pages_tenant_date on ga4_pages (tenant_id, date);
-- source = 'bigquery' (exact, from the GA4 export) or 'reconstructed' (from aggregates — an approximation, always labelled).
create table if not exists ga4_paths (
  id bigserial primary key,
  tenant_id uuid not null references tenants(id) on delete cascade,
  source text not null, from_date date not null, to_date date not null,
  channel text not null default '', campaign text not null default '', landing_page text not null default '',
  step int not null default 1, from_page text not null default '', to_page text not null default '',   -- to_page '(exit)' = session ended
  sessions float8 not null default 0, conversions float8 not null default 0,
  pulled_at timestamptz not null default now()
);
create index if not exists ga4_paths_tenant on ga4_paths (tenant_id, from_date);
alter table ga4_paths add column if not exists campaign text not null default '';
create table if not exists ga4_events (
  id bigserial primary key,
  tenant_id uuid not null references tenants(id) on delete cascade,
  source text not null, date date not null, channel text not null default '', source_medium text not null default '', campaign text not null default '',
  event_name text not null default '', page_path text not null default '', is_key_event boolean not null default false, count float8 not null default 0,
  pulled_at timestamptz not null default now()
);
create index if not exists ga4_events_tenant_date on ga4_events (tenant_id, date);
alter table ga4_events add column if not exists source_medium text not null default '';
alter table ga4_events add column if not exists campaign text not null default '';
-- User-level GA4 (BigQuery export only): one row per pseudonymous user in the window. Never leaves the brand.
create table if not exists ga4_users (
  id bigserial primary key,
  tenant_id uuid not null references tenants(id) on delete cascade,
  source text not null default 'bigquery', user_key text not null,   -- hashed user_pseudo_id
  first_source_medium text not null default '', first_campaign text not null default '', device text not null default '', city text not null default '',
  sessions float8 not null default 0, engaged_sessions float8 not null default 0, engagement_seconds float8 not null default 0, pages float8 not null default 0,
  days_active float8 not null default 0, key_events float8 not null default 0, converted boolean not null default false, value float8 not null default 0,
  touchpoints jsonb,                               -- ordered channel path to conversion or to the end of the window
  pulled_at timestamptz not null default now()
);
create index if not exists ga4_users_tenant on ga4_users (tenant_id, converted);

-- CRM / lead sheet rows (uploaded or pulled). The source of truth for lead quality where it exists.
create table if not exists crm_leads (
  id bigserial primary key,
  tenant_id uuid not null references tenants(id) on delete cascade,
  campaign_id uuid, source text not null default 'upload',
  lead_date date, platform text not null default '', utm_source text not null default '', utm_medium text not null default '', utm_campaign text not null default '',
  city text not null default '', stage text not null default '', qualified boolean, won boolean, value float8,
  raw jsonb, loaded_at timestamptz not null default now()
);
create index if not exists crm_leads_tenant on crm_leads (tenant_id, lead_date);

-- Paid-tool cache: a pull is never repeated for the same brand + request.
create table if not exists api_cache (
  id bigserial primary key,
  tenant_id uuid not null references tenants(id) on delete cascade,
  provider text not null, endpoint text not null, key_hash text not null, request jsonb, response jsonb, cost_usd float8,
  fetched_at timestamptz not null default now(),
  unique (tenant_id, provider, key_hash)
);

-- ───────────── S4 canonical layer (slice B writes; everyone reads) ─────────────
-- One row per audit × platform × campaign × ad set × ad: what the names and settings say.
create table if not exists dim_entity (
  id bigserial primary key,
  tenant_id uuid not null references tenants(id) on delete cascade,
  campaign_id uuid not null references campaigns(id) on delete cascade,     -- the audit
  platform text not null, account_id text not null default '',
  campaign text not null, adset text not null default '', ad text not null default '',
  level text not null,                             -- campaign | adset | ad
  entity_key text not null,                        -- stable: platform|campaign|adset|ad (lower-case)
  campaign_type text not null default '', objective text not null default '',
  funnel_stage text not null default '',           -- awareness | consideration | conversion | retargeting | '' (unknown)
  audience text not null default '', audience_type text not null default '',  -- broad | interest | lookalike | retargeting | custom | keyword | …
  geo text not null default '', format text not null default '', creative_id text not null default '', theme text not null default '',
  parse_method text not null default '',           -- convention | rules | model | settings
  parse_confidence float8,
  first_date date, last_date date,
  unique (campaign_id, entity_key)
);
create index if not exists dim_entity_campaign on dim_entity (campaign_id, level);
-- Every page and stage joins the daily facts to their campaign (and the plan to their ad) by name. Without this index a
-- real account (700 campaigns × 65,000 daily rows) compared each fact row with every campaign: 27 s per query.
create index if not exists dim_entity_names on dim_entity (campaign_id, level, platform, campaign);
-- Daily facts in the AUDIT's currency and time zone, ad level (adset/ad '' where the platform has none), inside the audit window plus the 6 months before it.
create table if not exists fact_daily (
  id bigserial primary key,
  tenant_id uuid not null references tenants(id) on delete cascade,
  campaign_id uuid not null references campaigns(id) on delete cascade,
  date date not null, platform text not null, campaign text not null, adset text not null default '', ad text not null default '',
  in_window boolean not null default true,         -- false = the comparison history before the audit window
  spend float8 not null default 0, impressions float8 not null default 0, clicks float8 not null default 0, link_clicks float8 not null default 0,
  conversions float8 not null default 0, leads float8 not null default 0, purchases float8 not null default 0, installs float8 not null default 0, revenue float8 not null default 0,
  video_views float8 not null default 0, thruplays float8 not null default 0, engagements float8 not null default 0
);
create index if not exists fact_daily_campaign on fact_daily (campaign_id, platform, campaign, date);
-- GA4 behaviour matched to a platform campaign and day (campaign level). `match` says how the GA4 campaign string was tied to the platform campaign.
create table if not exists fact_ga4_daily (
  id bigserial primary key,
  tenant_id uuid not null references tenants(id) on delete cascade,
  campaign_id uuid not null references campaigns(id) on delete cascade,
  date date not null, platform text not null, campaign text not null,               -- '' campaign = paid traffic of that platform not tied to a campaign
  ga4_campaign text not null default '', match text not null default '',            -- exact | normalised | id | fuzzy | unmatched
  in_window boolean not null default true,
  sessions float8 not null default 0, engaged_sessions float8 not null default 0, users float8 not null default 0, new_users float8 not null default 0,
  views float8 not null default 0, engagement_seconds float8 not null default 0, key_events float8 not null default 0, leads float8 not null default 0,
  purchases float8 not null default 0, revenue float8 not null default 0
);
create index if not exists fact_ga4_daily_campaign on fact_ga4_daily (campaign_id, platform, campaign, date);

-- ───────────── S5 indices (slice B writes) ─────────────
create table if not exists index_values (
  id bigserial primary key,
  tenant_id uuid not null references tenants(id) on delete cascade,
  campaign_id uuid not null references campaigns(id) on delete cascade,
  index_key text not null,                         -- INDEX_CATALOGUE key, or a reviewed recipe's key ('recipe:<id>')
  level text not null,                             -- account | platform | campaign | adset | creative
  entity_key text not null default '',             -- '' at account level; platform key; dim_entity.entity_key
  platform text not null default '',
  value float8, unit text not null default '',     -- ratio | pct | index | currency | days | count | score
  benchmark_own float8, benchmark_category float8, benchmark_note text not null default '',
  score float8,                                    -- 0–100, higher is better; null when it cannot be scored
  status text not null default 'na',               -- good | watch | poor | na
  ci_low float8, ci_high float8, significant boolean,
  basis text not null default 'observed',          -- observed | modelled | assumed
  reason_na text,                                  -- why it could not be computed (missing source, below minimum data)
  detail jsonb,                                    -- the index's own breakdown
  cell_id text,
  unique (campaign_id, index_key, level, entity_key)
);
create index if not exists index_values_campaign on index_values (campaign_id, level);

-- ───────────── The numbers register (every stage writes; S10's QA gate reads) ─────────────
-- Every figure that may appear in a narrative, the deck, the report or the dashboard is registered here first.
create table if not exists cells (
  id bigserial primary key,
  tenant_id uuid not null references tenants(id) on delete cascade,
  campaign_id uuid not null references campaigns(id) on delete cascade,
  cell_id text not null,                           -- e.g. S5.mei.account, S6.cpa.meta|vm_bofu…, S8.spend.ather.low
  stage text not null, label text not null default '',
  value float8, text_value text, unit text not null default '', display text not null default '',   -- display = exactly how it is printed ("₹1,240", "32%")
  basis text not null default 'observed', low float8, high float8,
  source text not null default '', as_of date,
  unique (campaign_id, cell_id)
);
create index if not exists cells_campaign on cells (campaign_id, stage);

-- ───────────── S7 audience (slice C writes) ─────────────
create table if not exists segments (
  id bigserial primary key,
  tenant_id uuid not null references tenants(id) on delete cascade,
  campaign_id uuid not null references campaigns(id) on delete cascade,
  key text not null, name text not null, definition text not null default '', ga4_definition jsonb,
  size float8, size_basis text not null default 'observed', recency_days int, destination text not null default '', use_next text not null default '',
  overlap jsonb,                                   -- [{with, pct, rule}]
  unique (campaign_id, key)
);

-- ───────────── S1 algorithm rule base (global; slice D writes) ─────────────
create table if not exists algo_rules (
  id bigserial primary key,
  rule_key text not null unique,                   -- e.g. meta.learning.50_conversions
  platform text not null,                          -- meta | google_ads | youtube | linkedin | instagram_organic | facebook_organic | google_search
  area text not null default '', title text not null, statement text not null,
  check_def jsonb,                                 -- machine check, or null for guidance only: {metric, level, op, threshold, window_days, unit}
  source_title text not null default '', source_url text not null default '',
  as_of date not null,                             -- the date the source was last read and the rule confirmed
  version int not null default 1, status text not null default 'active',     -- active | retired
  basis text not null default 'documented',        -- documented (the platform's own page) | observed (practice, not stated by the platform)
  updated_at timestamptz not null default now()
);

-- ───────────── S3 market stores: public data, shared across brands, 7-day freshness (slice D writes) ─────────────
create table if not exists market_pulls (
  id bigserial primary key,
  competitor_key text not null,                    -- normalised domain, else normalised name
  kind text not null,                              -- meta_ads | google_ads | fb_posts | fb_comments | ig_posts | youtube | seo | serp
  geo text not null default '', pulled_at timestamptz not null default now(), items int not null default 0, cost_usd float8,
  source text not null default '', ok boolean not null default true, note text not null default '', by_tenant uuid
);
create index if not exists market_pulls_key on market_pulls (competitor_key, kind, pulled_at desc);
create table if not exists market_ads (
  id bigserial primary key,
  competitor_key text not null, competitor text not null default '', platform text not null,     -- meta | google
  ad_id text not null, first_seen date, last_seen date, active boolean,
  format text not null default '', placements jsonb, headline text not null default '', body text not null default '', cta text not null default '',
  landing_url text not null default '', media_urls jsonb, regions jsonb,
  theme text, offer text, hook text, tone text, tag_method text, tag_confidence float8,          -- filled by the tagging ladder
  source text not null default '', is_demo boolean not null default false, raw jsonb, pulled_at timestamptz not null default now(),
  unique (competitor_key, platform, ad_id)
);
create index if not exists market_ads_key on market_ads (competitor_key, platform, active);
create table if not exists market_posts (
  id bigserial primary key,
  competitor_key text not null, competitor text not null default '', platform text not null,     -- instagram | facebook | youtube
  post_id text not null, date date, post_type text not null default '', text text not null default '', url text not null default '',
  likes float8, comments float8, shares float8, views float8, followers float8,
  theme text, sentiment float8, source text not null default '', is_demo boolean not null default false, raw jsonb, pulled_at timestamptz not null default now(),
  unique (competitor_key, platform, post_id)
);
create table if not exists market_comments (
  id bigserial primary key,
  competitor_key text not null, platform text not null, post_id text not null, comment_id text not null, date date, text text not null default '',
  sentiment float8, sentiment_method text, is_demo boolean not null default false, pulled_at timestamptz not null default now(),
  unique (competitor_key, platform, comment_id)
);
create table if not exists market_seo (
  id bigserial primary key,
  competitor_key text not null, domain text not null, geo text not null default '', month date not null,
  source text not null,                            -- dataforseo | ahrefs | semrush
  est_traffic float8, keywords float8, top3 float8, top10 float8, is_demo boolean not null default false, pulled_at timestamptz not null default now(),
  unique (competitor_key, geo, month, source)
);
create table if not exists market_serp (
  id bigserial primary key,
  keyword text not null, geo text not null default '', date date not null, domain text not null, position int not null, url text not null default '',
  volume float8, is_demo boolean not null default false, pulled_at timestamptz not null default now()
);
create index if not exists market_serp_kw on market_serp (keyword, geo, date);

-- Calibration of the competitor models: a client brand's PUBLIC footprint beside its TRUE monthly figure. Aggregates only — no raw rows.
create table if not exists calibration_points (
  id bigserial primary key,
  brand_key text not null,                         -- sha256(tenant id) — the brand is not named here
  category_key text not null default '', geo text not null default '', platform text not null,   -- meta | google | search
  month date not null,
  footprint jsonb not null,                        -- {active_ads, run_days, new_creatives_per_week, format_mix{}, placements, …} or {est_traffic by source}
  truth float8 not null,                           -- true spend (audit currency converted to INR) or true organic clicks
  truth_unit text not null default 'INR', is_demo boolean not null default false, updated_at timestamptz not null default now(),
  unique (brand_key, platform, month)
);
-- Category medians across the client base (aggregates of >= 3 brands only).
create table if not exists category_benchmarks (
  id bigserial primary key,
  category_key text not null, geo text not null default '', platform text not null, funnel_stage text not null default '', metric text not null,   -- cpm | cpc | ctr | cvr | cpl | cpa | …
  period text not null,                            -- 'trailing_6m' or 'YYYY-MM'
  median float8, p25 float8, p75 float8, brands int not null default 0, currency text not null default 'INR', is_demo boolean not null default false,
  updated_at timestamptz not null default now(),
  unique (category_key, geo, platform, funnel_stage, metric, period, is_demo)
);

-- ───────────── Models, history, exports, recipes ─────────────
create table if not exists ml_models (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references tenants(id) on delete cascade,
  campaign_id uuid,
  kind text not null,                              -- response_curves | mmm | causal_impact | lookalike | attribution | spend_model | fatigue | …
  status text not null default 'ready',            -- ready | below_minimum | failed
  method text not null default '', minimum_rule text not null default '', fallback text,          -- the simpler method used when below the minimum, said in the report
  metrics jsonb, features jsonb, path text, error text, created_at timestamptz not null default now()
);
create table if not exists audit_history (
  id bigserial primary key,
  tenant_id uuid not null references tenants(id) on delete cascade,
  campaign_id uuid not null, finished_at timestamptz not null default now(),
  window_start date, window_end date, score float8, pillars jsonb, lessons jsonb, corrections jsonb, kpis jsonb
);
create table if not exists exports (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references tenants(id) on delete cascade,
  campaign_id uuid not null references campaigns(id) on delete cascade,
  kind text not null,                              -- docx | pptx | xlsx
  filename text not null, path text not null, size int not null default 0,
  qa jsonb,                                        -- the QA gate's result for this file
  created_by uuid, created_at timestamptz not null default now()
);
create table if not exists recipes (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references tenants(id) on delete cascade,
  name text not null, question text not null default '', sql text not null,
  status text not null default 'saved',            -- saved | reviewed (runs as an index in every later audit of this brand)
  index_def jsonb,                                 -- when reviewed: {label, unit, higher_is_better, level}
  created_by uuid, reviewed_by uuid, last_run jsonb, created_at timestamptz not null default now(), updated_at timestamptz not null default now()
);

alter table alerts add column if not exists campaign_id uuid;
alter table alerts add column if not exists reason text;
alter table alerts add column if not exists action text;

do $$
declare t text;
begin
  foreach t in array array[
    'ad_reach','ad_search_terms','ad_keywords','ad_impression_share','ad_account_totals','social_rows','social_posts','ga4_pages','ga4_paths','ga4_events','ga4_users','crm_leads','api_cache',
    'dim_entity','fact_daily','fact_ga4_daily','index_values','cells','segments','ml_models','audit_history','exports','recipes'
  ] loop
    execute format('alter table %I enable row level security', t);
    execute format('alter table %I force row level security', t);
    execute format('drop policy if exists tenant_isolation on %I', t);
    execute format('create policy tenant_isolation on %I using (tenant_id = any (app_tenants())) with check (tenant_id = any (app_tenants()))', t);
    execute format('grant select, insert, update, delete on %I to app_user', t);
  end loop;
end $$;
-- The shared stores are readable by app_user (public data and aggregates); only sys() writes them.
grant select on algo_rules, market_pulls, market_ads, market_posts, market_comments, market_seo, market_serp, category_benchmarks to app_user;
grant usage on all sequences in schema public to app_user;
