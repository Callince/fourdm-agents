-- Strategy Builder — brief fields, paid-tool cache and the platform-algorithm knowledge base. Idempotent.

-- ───────────── Brief ─────────────
alter table campaigns add column if not exists languages text not null default '';
alter table campaigns add column if not exists depth text not null default 'standard';            -- standard | deep
alter table campaigns add column if not exists is_group boolean not null default false;           -- a group of 2–5 brands under one company
alter table campaigns add column if not exists brands jsonb not null default '[]';                -- [{id, name, url, category, products, socials:{platform: url}, marketplaces:[url], notes}]
alter table campaigns add column if not exists audience text not null default '';
alter table campaigns add column if not exists positioning text not null default '';              -- what the brand believes it stands for today
alter table campaigns add column if not exists challenges text not null default '';
alter table campaigns add column if not exists disciplines jsonb not null default '[]';           -- strategy builders to run — see src/lib/strategy.ts
alter table campaigns add column if not exists find_competitors boolean not null default true;    -- let the competitor agent complete each tier to 4–5 names

alter table documents drop constraint if exists documents_kind_check;
alter table documents add constraint documents_kind_check check (kind in ('brief'));

-- ───────────── Paid-tool cache: a pull is never repeated for the same client + request ─────────────
create table if not exists api_cache (
  id bigserial primary key,
  tenant_id uuid not null references tenants(id) on delete cascade,
  provider text not null,                          -- dataforseo | apify | pagespeed
  endpoint text not null,
  key_hash text not null,                          -- sha256 of endpoint + canonical request
  request jsonb,
  response jsonb,
  cost_usd float8,
  fetched_at timestamptz not null default now(),
  unique (tenant_id, provider, key_hash)
);
alter table api_cache enable row level security; alter table api_cache force row level security;
drop policy if exists tenant_isolation on api_cache;
create policy tenant_isolation on api_cache using (tenant_id = any (app_tenants())) with check (tenant_id = any (app_tenants()));
grant select, insert, update, delete on api_cache to app_user;

-- ───────────── Platform-algorithm knowledge base (global reference data, the same for every client) ─────────────
create table if not exists algo_platforms (
  key text primary key,                            -- instagram | google_search | meta_ads | …
  asset text not null,                             -- website | search | social | content | pr | listings | paid | community | orm
  asset_label text not null default '',
  label text not null,
  surfaces jsonb not null default '[]',
  feeds jsonb not null default '[]',               -- [{url, kind: rss|html, official}]
  sort int not null default 0,
  last_checked timestamptz                         -- when its official feeds were last read
);
create table if not exists algo_pointers (
  id text primary key,                             -- "<platform>-NN" (seed) or "<platform>-u<hash>" (learnt from an update)
  platform text not null references algo_platforms(key) on delete cascade,
  pointer text not null,
  detail text not null default '',
  status text not null default 'inferred',         -- confirmed (stated by the platform) | inferred
  source text not null default '',
  applies_to jsonb not null default '[]',
  origin text not null default 'seed',             -- seed | update
  active boolean not null default true,            -- false = superseded by a later change
  superseded_by text,
  updated_at timestamptz not null default now()
);
create index if not exists algo_pointers_platform on algo_pointers (platform) where active;
create table if not exists algo_updates (
  id bigserial primary key,
  platform text not null,
  date date,
  title text not null,
  url text not null default '',
  kind text not null default '',
  official boolean not null default false,
  summary text,
  digested boolean not null default false,          -- has the change been folded into the pointers
  fetched_at timestamptz not null default now(),
  unique (platform, title, url)
);
grant select on algo_platforms, algo_pointers, algo_updates to app_user;
grant usage on all sequences in schema public to app_user;
