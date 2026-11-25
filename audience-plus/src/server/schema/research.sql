-- Deep Research (§6): extra columns on the core research_jobs table. Idempotent.
alter table research_jobs add column if not exists title text;
alter table research_jobs add column if not exists kpis jsonb not null default '[]';
alter table research_jobs add column if not exists caveats jsonb not null default '[]';
alter table research_jobs add column if not exists next_steps jsonb not null default '[]';
alter table research_jobs add column if not exists steps jsonb not null default '[]';
alter table research_jobs add column if not exists parts jsonb not null default '[]';
alter table research_jobs add column if not exists narrated_by text;
alter table research_jobs add column if not exists override jsonb;
alter table research_jobs add column if not exists verification jsonb not null default '{}';
alter table research_jobs add column if not exists updated_at timestamptz not null default now();
create index if not exists research_jobs_tenant_created on research_jobs (tenant_id, created_at desc);
