-- Site slice (S4): what the fixed crawl_pages columns do not hold, and the site-level files of a crawl.
-- Idempotent. Loaded after seo.sql.

-- Per-page facts found by the parser that have no column of their own: head hygiene (title/description/H1/canonical
-- counts, lang, viewport, Open Graph), scripts, security headers, sitemap membership, orphan flag, broken and
-- redirected outgoing links, redirect chain, FAQ pairs, and — for competitor pages — the keywords the page ranks for.
alter table crawl_pages add column if not exists facts jsonb;

-- One row per crawled site per campaign: robots.txt, sitemaps and the crawl summary (pages, cap, method, gaps).
create table if not exists crawl_sites (
  id bigserial primary key,
  tenant_id uuid not null references tenants(id) on delete cascade,
  campaign_id uuid not null references campaigns(id) on delete cascade,
  site text not null,
  start_url text not null default '',
  robots_status int,
  robots_txt text,
  robots jsonb,                                    -- parsed: {groups, sitemaps, crawl_delay, errors}
  sitemaps jsonb,                                  -- [{url, status, kind, urls, declared_in_robots, error}]
  sitemap_urls jsonb,                              -- in-scope sitemap URLs (capped)
  summary jsonb,                                   -- {pages, html_200, indexable, chains, templates, rendered, capped, method, …}
  gaps jsonb,
  notes jsonb,
  source text not null default 'crawl',            -- crawl | demo
  crawled_at timestamptz not null default now(),
  unique (campaign_id, site)
);
alter table crawl_sites enable row level security; alter table crawl_sites force row level security;
drop policy if exists tenant_isolation on crawl_sites;
create policy tenant_isolation on crawl_sites using (tenant_id = any (app_tenants())) with check (tenant_id = any (app_tenants()));
grant select, insert, update, delete on crawl_sites to app_user;
grant usage on all sequences in schema public to app_user;
