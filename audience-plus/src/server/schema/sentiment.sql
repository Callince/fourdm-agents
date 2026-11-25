-- Brand sentiment / mentions → dealer-locator demand (module: sentiment). Idempotent.
-- Config lives in tenants.settings.sentiment (brandTerms, competitorTerms, excludeTerms, sources).

-- Daily mention counts per source × region. region = an Indian state name matching session_rollup.geo_region,
-- or 'IN' for national / unlocated mentions. Counts are aggregated in code — never by a model.
create table if not exists brand_mentions_daily (
  tenant_id uuid not null references tenants(id) on delete cascade,
  date date not null,
  source text not null check (source in ('dataforseo_content','apify_news','apify_reviews','csv','manual','demo')),
  region text not null default 'IN',
  mentions int not null default 0 check (mentions >= 0),
  positive int not null default 0 check (positive >= 0),
  neutral int not null default 0 check (neutral >= 0),
  negative int not null default 0 check (negative >= 0),
  net_sentiment double precision not null default 0 check (net_sentiment between -100 and 100),
  reach double precision,
  top_themes jsonb not null default '[]',
  fetched_at timestamptz not null default now(),
  primary key (tenant_id, source, region, date)
);
create index if not exists brand_mentions_daily_date on brand_mentions_daily (tenant_id, date);

-- A few public example snippets per day for context. Text is truncated (≤280 chars) and scrubbed of
-- e-mail addresses / phone numbers; no author names or handles are stored. Purged by retention.
create table if not exists brand_mention_samples (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references tenants(id) on delete cascade,
  date date not null,
  source text not null,
  region text not null default 'IN',
  sentiment text not null check (sentiment in ('positive','neutral','negative')),
  text text not null,
  title text,
  url text,
  domain text,
  content_hash text not null,
  fetched_at timestamptz not null default now(),
  unique (tenant_id, source, content_hash)
);
create index if not exists brand_mention_samples_date on brand_mention_samples (tenant_id, date);

-- One row per fetch / import / demo seed. cost_usd is what the provider billed (DataForSEO reports it per call).
create table if not exists sentiment_runs (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references tenants(id) on delete cascade,
  kind text not null check (kind in ('fetch','import','demo','recompute')),
  source text not null,
  started_at timestamptz not null default now(),
  finished_at timestamptz,
  status text not null default 'running' check (status in ('running','ok','partial','failed','skipped')),
  cost_usd double precision not null default 0,
  rows int not null default 0,
  notes jsonb not null default '{}',
  error text
);
create index if not exists sentiment_runs_tenant on sentiment_runs (tenant_id, started_at desc);

-- Latest computed report (the page loads this instead of recomputing on every view).
create table if not exists sentiment_results (
  tenant_id uuid not null references tenants(id) on delete cascade,
  computed_at timestamptz not null default now(),
  payload jsonb not null,
  primary key (tenant_id, computed_at)
);

do $$
declare t text;
begin
  foreach t in array array['brand_mentions_daily','brand_mention_samples','sentiment_runs','sentiment_results'] loop
    execute format('alter table %I enable row level security', t);
    execute format('alter table %I force row level security', t);
    execute format('drop policy if exists tenant_isolation on %I', t);
    execute format('create policy tenant_isolation on %I using (tenant_id = any (app_tenants())) with check (tenant_id = any (app_tenants()))', t);
    execute format('grant select, insert, update, delete on %I to app_user', t);
  end loop;
end $$;
grant usage on all sequences in schema public to app_user;
