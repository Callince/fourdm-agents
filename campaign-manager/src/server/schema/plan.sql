-- Media plan: user budget edits. base_budget keeps the architect's figure for a line the user changed
-- (null = untouched), so every edit can be shown against the original and undone.
alter table plan_items add column if not exists base_budget float8;
alter table plan_items add column if not exists edited_at timestamptz;

-- Final sales conversion of leads (%), typed by the user: plan CPA = plan budget ÷ (projected leads × this).
alter table campaigns add column if not exists sales_conversion_pct float8;

-- Review rounds: the user's remarks on the built plan, and what the rebuild did about each requirement.
create table if not exists plan_reviews (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references tenants(id) on delete cascade,
  campaign_id uuid not null references campaigns(id) on delete cascade,
  round int not null,
  remarks text not null default '',
  deviations text not null default '',
  must_adhere text not null default '',
  status text not null default 'running' check (status in ('running','proposed','done','discarded','error')),
  before jsonb,                                   -- the plan's totals (and build mode) when the review was written
  result jsonb,                                   -- {requirements:[verdicts], after:{totals}, mode, model, notes[]}
  created_by text,
  created_at timestamptz not null default now(),
  finished_at timestamptz
);
-- A rebuild is first a proposal ('proposed'); the user applies it ('done') or keeps the plan they had ('discarded').
alter table plan_reviews drop constraint if exists plan_reviews_status_check;
alter table plan_reviews add constraint plan_reviews_status_check check (status in ('running','proposed','done','discarded','error'));
create index if not exists plan_reviews_campaign on plan_reviews (campaign_id, round);
alter table plan_reviews enable row level security;
alter table plan_reviews force row level security;
drop policy if exists tenant_isolation on plan_reviews;
create policy tenant_isolation on plan_reviews using (tenant_id = any (app_tenants())) with check (tenant_id = any (app_tenants()));
grant select, insert, update, delete on plan_reviews to app_user;
