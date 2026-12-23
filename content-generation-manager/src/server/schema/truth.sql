-- ───────────── Truth layer (see python/cgm/truth) ─────────────
-- Search Console at PROPERTY grain. gsc_rows is query × page × country × device: one impression per URL shown, so a
-- query's impressions summed over pages overstate searches and a position averaged over pages is not a rank.
-- These rows are asked for WITHOUT the page dimension, which is how the Search Console interface counts:
--   query = ''   one row per day and search type — the site's totals, every click included (anonymised queries too)
--   query <> ''  one row per day and query — the query's own impressions, clicks and (topmost) position
-- Agents read a keyword's impressions, CTR and position from here; gsc_rows says only which page a query lands on.
create table if not exists gsc_property_totals (
  id bigserial primary key,
  tenant_id uuid not null references tenants(id) on delete cascade,
  source text not null,                            -- windsor | direct | oauth | demo
  site text not null default '',
  date date not null,
  query text not null default '',
  search_type text not null default 'web',
  clicks float8 not null default 0,
  impressions float8 not null default 0,
  position float8 not null default 0,
  pulled_at timestamptz not null default now()
);
create index if not exists gsc_property_totals_tenant_date on gsc_property_totals (tenant_id, date);
create index if not exists gsc_property_totals_tenant_query on gsc_property_totals (tenant_id, query);
alter table gsc_property_totals enable row level security; alter table gsc_property_totals force row level security;
drop policy if exists tenant_isolation on gsc_property_totals;
create policy tenant_isolation on gsc_property_totals using (tenant_id = any (app_tenants())) with check (tenant_id = any (app_tenants()));
grant select, insert, update, delete on gsc_property_totals to app_user;

-- How the site appeared (merchant listings, product snippets, translated results …) over one window. Search Console
-- gives appearance on its own, or as a filter on query rows — never per day with a query — so a row is a window.
--   query = ''   the appearance's totals for the window
--   query <> ''  the query's impressions inside that appearance (pulled for listing-type appearances only)
create table if not exists gsc_appearance (
  id bigserial primary key,
  tenant_id uuid not null references tenants(id) on delete cascade,
  source text not null,
  site text not null default '',
  from_date date not null,
  to_date date not null,
  appearance text not null,
  query text not null default '',
  clicks float8 not null default 0,
  impressions float8 not null default 0,
  position float8 not null default 0,
  pulled_at timestamptz not null default now()
);
create index if not exists gsc_appearance_tenant on gsc_appearance (tenant_id, to_date);
alter table gsc_appearance enable row level security; alter table gsc_appearance force row level security;
drop policy if exists tenant_isolation on gsc_appearance;
create policy tenant_isolation on gsc_appearance using (tenant_id = any (app_tenants())) with check (tenant_id = any (app_tenants()));
grant select, insert, update, delete on gsc_appearance to app_user;

-- Which hostnames a GA4 property collects for, over the latest 28 days. A property shared with another site (a dealer
-- portal, a campaign microsite, a staging host) inflates every GA4 total; agents read the brand's share from here.
create table if not exists ga4_hosts (
  id bigserial primary key,
  tenant_id uuid not null references tenants(id) on delete cascade,
  source text not null,
  from_date date not null,
  to_date date not null,
  hostname text not null default '',
  sessions float8 not null default 0,
  filter_host text not null default '',            -- the hostname filter the GA4 pulls of this sync used ('' = none)
  filter_exact boolean not null default false,     -- true: that host only; false: the host and its subdomains
  pulled_at timestamptz not null default now()
);
alter table ga4_hosts add column if not exists filter_host text not null default '';
alter table ga4_hosts add column if not exists filter_exact boolean not null default false;
create index if not exists ga4_hosts_tenant on ga4_hosts (tenant_id);
alter table ga4_hosts enable row level security; alter table ga4_hosts force row level security;
drop policy if exists tenant_isolation on ga4_hosts;
create policy tenant_isolation on ga4_hosts using (tenant_id = any (app_tenants())) with check (tenant_id = any (app_tenants()));
grant select, insert, update, delete on ga4_hosts to app_user;

-- Pull contracts: what each provider pull returned against what a complete answer looks like (cgm.truth.contracts).
-- A figure that depends on a failed or truncated pull is shown as not measured, and the auditor blocks the release.
create table if not exists pull_contracts (
  id bigserial primary key,
  tenant_id uuid not null references tenants(id) on delete cascade,
  campaign_id uuid,
  pull text not null,                              -- e.g. "backlinks:referring_domains:tvsmotor.com"
  status text not null,                            -- ok | truncated | failed | empty
  n int not null default 0,
  reasons jsonb not null default '[]'::jsonb,
  used_by jsonb not null default '[]'::jsonb,      -- agent keys whose figures rest on this pull
  checked_at timestamptz not null default now()
);
create index if not exists pull_contracts_campaign on pull_contracts (campaign_id, pull);
alter table pull_contracts enable row level security; alter table pull_contracts force row level security;
drop policy if exists tenant_isolation on pull_contracts;
create policy tenant_isolation on pull_contracts using (tenant_id = any (app_tenants())) with check (tenant_id = any (app_tenants()));
grant select, insert, update, delete on pull_contracts to app_user;
grant usage on all sequences in schema public to app_user;

-- ───────────── Two date ranges on a brief ─────────────
-- A brief carries two periods, and they answer different questions:
--   audit range   audit_start .. audit_end   the PAST the brand is audited on (traffic, keywords, pages, losses).
--                                           Empty = everything stored, up to the last day of data.
--   plan range    start_date  .. end_date    the FUTURE the actions, targets and forecast are laid over. It never
--                                           starts before today: a plan start in the past is read as "from today".
alter table campaigns add column if not exists audit_start date;
alter table campaigns add column if not exists audit_end date;
