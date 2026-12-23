-- Brand relevance gate: the model judge's verdicts on borderline keywords, kept so that every agent of a campaign
-- applies the same decision and no keyword is judged (and paid for) twice. Code verdicts are never stored — they are
-- recomputed from the brief and the site each time. Idempotent.
create table if not exists kw_relevance (
  id bigserial primary key,
  tenant_id uuid not null references tenants(id) on delete cascade,
  campaign_id uuid not null references campaigns(id) on delete cascade,
  keyword text not null,
  verdict text not null,                           -- off | on
  judged_by text not null default 'model',
  profile_hash text not null default '',           -- the brief the verdict was made against; a changed brief voids it
  at timestamptz not null default now(),
  unique (campaign_id, keyword)
);
alter table kw_relevance enable row level security; alter table kw_relevance force row level security;
drop policy if exists tenant_isolation on kw_relevance;
create policy tenant_isolation on kw_relevance using (tenant_id = any (app_tenants())) with check (tenant_id = any (app_tenants()));
grant select, insert, update, delete on kw_relevance to app_user;
grant usage on all sequences in schema public to app_user;
