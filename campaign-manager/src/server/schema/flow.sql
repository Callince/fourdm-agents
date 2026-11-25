-- Audience flow: per campaign, the designed on-site journey per audience segment, the audit of the real
-- site against it, and the live comparison with what GA4 shows. One row per (campaign, kind).
create table if not exists flow_docs (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references tenants(id) on delete cascade,
  campaign_id uuid not null references campaigns(id) on delete cascade,
  kind text not null check (kind in ('design','audit','live')),
  status text not null default 'running' check (status in ('running','done','error')),
  output jsonb,
  markdown text,
  mode text,                                      -- llm | rules
  models jsonb,
  log jsonb not null default '[]',
  error text,
  cost_usd float8,
  ms int,
  started_at timestamptz,
  finished_at timestamptz,
  unique (campaign_id, kind)
);
alter table flow_docs enable row level security; alter table flow_docs force row level security;
drop policy if exists tenant_isolation on flow_docs;
create policy tenant_isolation on flow_docs using (tenant_id = any (app_tenants())) with check (tenant_id = any (app_tenants()));
grant select, insert, update, delete on flow_docs to app_user;

-- The words of the downloadable report (summary, per-segment reading, ordered action plan), cached until
-- the design or the audit changes.
create table if not exists flow_reports (
  campaign_id uuid primary key references campaigns(id) on delete cascade,
  tenant_id uuid not null references tenants(id) on delete cascade,
  stamp text not null,
  narrative jsonb not null,
  updated_at timestamptz not null default now()
);
alter table flow_reports enable row level security; alter table flow_reports force row level security;
drop policy if exists tenant_isolation on flow_reports;
create policy tenant_isolation on flow_reports using (tenant_id = any (app_tenants())) with check (tenant_id = any (app_tenants()));
grant select, insert, update, delete on flow_reports to app_user;
