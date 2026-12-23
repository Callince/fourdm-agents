-- Content Generation Manager: the content brief on the campaign, the outputs the agents write, and the keyword plan.

alter table campaigns add column if not exists content_kind text not null default 'blog';        -- see src/lib/content.ts CONTENT_KINDS
alter table campaigns add column if not exists content_spec jsonb not null default '{}';        -- ContentSpec
alter table campaigns add column if not exists outputs_count int not null default 1;            -- how many outputs the run must deliver
alter table campaigns add column if not exists keyword_seeds jsonb not null default '[]';       -- [{keyword, volume?, type?}] typed into the brief

alter table documents drop constraint if exists documents_kind_check;
alter table documents add constraint documents_kind_check check (kind in ('brief','sales','brand','keywords'));

alter table agent_runs drop constraint if exists agent_runs_status_check;
alter table agent_runs add constraint agent_runs_status_check check (status in ('queued','running','done','error','skipped','stopped'));

create table if not exists content_outputs (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references tenants(id) on delete cascade,
  campaign_id uuid not null references campaigns(id) on delete cascade,
  idx int not null,                               -- 1..outputs_count
  kind text not null,                             -- the campaign's content kind when it was written
  label text not null default '',                 -- "Home page", "Article 3", "Instagram · 14 Jan"
  writer text not null default 'writer',          -- writer | social | copywriter
  blueprint jsonb not null default '{}',          -- the construction plan that makes this output unlike the others
  title text not null default '',
  draft_md text,                                  -- as first written
  human_md text,                                  -- after Human Pro
  final_md text,                                  -- after grammar & spelling
  meta jsonb not null default '{}',               -- {meta_title, meta_description, slug, h1, faqs[], alt_texts[], hashtags[], ...}
  stage text not null default 'planned' check (stage in ('planned','drafted','humanised','checked','scored')),
  gate jsonb,                                     -- the AI check gate result for the latest text
  gate_history jsonb not null default '[]',       -- [{round, score, blocking, hits}]
  grammar jsonb,                                  -- {issues_found, issues_fixed, remaining[], tools[]}
  scores jsonb,                                   -- {overall, pass, parts:{human, seo, keywords, brief, voice, originality, grammar}, detail}
  words int not null default 0,
  model text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (campaign_id, idx)
);
create index if not exists content_outputs_campaign on content_outputs (campaign_id, idx);
alter table content_outputs enable row level security; alter table content_outputs force row level security;
drop policy if exists tenant_isolation on content_outputs;
create policy tenant_isolation on content_outputs using (tenant_id = any (app_tenants())) with check (tenant_id = any (app_tenants()));
grant select, insert, update, delete on content_outputs to app_user;

grant usage on all sequences in schema public to app_user;
