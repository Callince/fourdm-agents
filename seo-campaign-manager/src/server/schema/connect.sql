-- Connect slice (S1). Idempotent.

-- Per-connection settings and the last pull: {last_pull: {at, ok, rows, from, to, message}}
alter table connections add column if not exists config jsonb not null default '{}';

-- Search Console totals by page and day WITHOUT the query dimension. Google hides rare queries for
-- privacy, so query-level clicks add up to less than these; the difference is the anonymised share.
-- Written with every gsc_rows pull; never used as a substitute for query rows.
create table if not exists gsc_page_totals (
  id bigserial primary key,
  tenant_id uuid not null references tenants(id) on delete cascade,
  source text not null,                            -- windsor | direct | oauth | demo
  site text not null default '',
  date date not null,
  page text not null default '',
  search_type text not null default 'web',
  clicks float8 not null default 0,
  impressions float8 not null default 0,
  position float8 not null default 0,
  pulled_at timestamptz not null default now()
);
create index if not exists gsc_page_totals_tenant_date on gsc_page_totals (tenant_id, date);
alter table gsc_page_totals enable row level security; alter table gsc_page_totals force row level security;
drop policy if exists tenant_isolation on gsc_page_totals;
create policy tenant_isolation on gsc_page_totals using (tenant_id = any (app_tenants())) with check (tenant_id = any (app_tenants()));
grant select, insert, update, delete on gsc_page_totals to app_user;

-- Uploaded server access logs, reduced to crawler hits: how search and AI crawlers actually crawl the site.
create table if not exists crawler_hits (
  id bigserial primary key,
  tenant_id uuid not null references tenants(id) on delete cascade,
  upload_id uuid not null,
  filename text not null default '',
  date date not null,
  bot text not null,                               -- googlebot | bingbot | gptbot | claudebot | perplexitybot | …
  bot_kind text not null default 'search',         -- search | ai | other
  verified boolean not null default false,         -- user-agent only; reverse-DNS verification is not done
  path text not null default '',
  status int not null default 0,
  hits float8 not null default 0,
  bytes float8 not null default 0,
  uploaded_at timestamptz not null default now()
);
create index if not exists crawler_hits_tenant_date on crawler_hits (tenant_id, date);
alter table crawler_hits enable row level security; alter table crawler_hits force row level security;
drop policy if exists tenant_isolation on crawler_hits;
create policy tenant_isolation on crawler_hits using (tenant_id = any (app_tenants())) with check (tenant_id = any (app_tenants()));
grant select, insert, update, delete on crawler_hits to app_user;

-- Every data pull, however it was started (manual | connect | builder | daily), with what came back.
create table if not exists pull_runs (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references tenants(id) on delete cascade,
  trigger text not null default 'manual',
  days int,
  started_at timestamptz not null default now(),
  finished_at timestamptz,
  ok boolean not null default false,
  rows jsonb not null default '{}',
  messages jsonb not null default '[]',
  error text
);
create index if not exists pull_runs_tenant on pull_runs (tenant_id, started_at desc);
alter table pull_runs enable row level security; alter table pull_runs force row level security;
drop policy if exists tenant_isolation on pull_runs;
create policy tenant_isolation on pull_runs using (tenant_id = any (app_tenants())) with check (tenant_id = any (app_tenants()));
grant select, insert, update, delete on pull_runs to app_user;
grant usage on all sequences in schema public to app_user;
