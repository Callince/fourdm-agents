-- Custom reports written to the user's own request (src/server/reports/custom.ts). Idempotent.
create table if not exists custom_reports (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references tenants(id) on delete cascade,
  campaign_id uuid not null,
  request jsonb not null default '{}',             -- {prompt, focus[], audience, length} as the user gave it
  status text not null default 'writing' check (status in ('writing','done','failed')),
  title text not null default '',
  understood_as text not null default '',          -- how the request was read, in plain words
  plan jsonb not null default '{}',                -- {focus[], sources[], sections[], audience}
  markdown text not null default '',
  sources jsonb not null default '[]',             -- [{key, label}] the data the report was written from
  checks jsonb,                                    -- the number trace: {numbers_checked, untraceable[], near[]}
  mode text,                                       -- llm | rules
  model text,
  cost_usd float8,
  error text,
  created_at timestamptz not null default now(),
  finished_at timestamptz
);
create index if not exists custom_reports_campaign on custom_reports (tenant_id, campaign_id, created_at desc);
alter table custom_reports enable row level security; alter table custom_reports force row level security;
drop policy if exists tenant_isolation on custom_reports;
create policy tenant_isolation on custom_reports using (tenant_id = any (app_tenants())) with check (tenant_id = any (app_tenants()));
grant select, insert, update, delete on custom_reports to app_user;
grant usage on all sequences in schema public to app_user;
