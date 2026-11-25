-- Lead classification (S5) — additions to lead_datasets / lead_models / lead_scores. Idempotent.
alter table lead_datasets add column if not exists value_roles jsonb not null default '{}';   -- {outcome value: positive|negative|open}
alter table lead_datasets add column if not exists source jsonb;                               -- what was read from the upload (sheet, header row, warnings)

alter table lead_models add column if not exists config jsonb not null default '{}';          -- target, value roles, force_keep, exclude…
alter table lead_models add column if not exists progress jsonb not null default '{}';        -- {step,total,label,log[]} while training
alter table lead_models add column if not exists result jsonb;                                -- verdict, split, target, learning curve, diagnosis, bands, data
alter table lead_models add column if not exists explanation jsonb;                           -- optional plain-language reading (LLM) {text, model, at}
alter table lead_models add column if not exists finished_at timestamptz;

create table if not exists lead_batches (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references tenants(id) on delete cascade,
  model_id uuid not null references lead_models(id) on delete cascade,
  name text not null,
  source text not null default 'upload',                                                       -- upload | paste | demo
  rows int not null default 0,
  qualified int not null default 0,
  summary jsonb not null default '{}',
  created_at timestamptz not null default now()
);
create index if not exists lead_batches_tenant on lead_batches (tenant_id, created_at desc);

alter table lead_scores add column if not exists batch_id uuid references lead_batches(id) on delete cascade;
alter table lead_scores add column if not exists row_no int not null default 0;
alter table lead_scores add column if not exists band text not null default '';
alter table lead_scores add column if not exists reasons jsonb not null default '[]';
create index if not exists lead_scores_batch on lead_scores (batch_id, probability desc);

alter table lead_batches enable row level security; alter table lead_batches force row level security;
drop policy if exists tenant_isolation on lead_batches;
create policy tenant_isolation on lead_batches using (tenant_id = any (app_tenants())) with check (tenant_id = any (app_tenants()));
grant select, insert, update, delete on lead_batches to app_user;
grant usage on all sequences in schema public to app_user;
