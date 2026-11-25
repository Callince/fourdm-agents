-- AIQ: ask anything about the brand being built. A searchable passage index over everything stored,
-- conversation threads, and the cached pattern models.
create table if not exists aiq_threads (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references tenants(id) on delete cascade,
  campaign_id uuid not null references campaigns(id) on delete cascade,
  title text not null default '',
  created_by text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists aiq_threads_campaign on aiq_threads (campaign_id, updated_at desc);

create table if not exists aiq_messages (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references tenants(id) on delete cascade,
  thread_id uuid not null references aiq_threads(id) on delete cascade,
  campaign_id uuid not null references campaigns(id) on delete cascade,
  question text not null,
  status text not null default 'running' check (status in ('running','done','error')),
  steps jsonb not null default '[]',              -- [{at, msg}] — the live work log
  answer text,                                    -- markdown
  detail jsonb,                                   -- {mode, sources[], tools, models[], verification, confidence, …}
  error text,
  cost_usd float8,
  ms int,
  created_at timestamptz not null default now(),
  finished_at timestamptz
);
create index if not exists aiq_messages_thread on aiq_messages (thread_id, created_at);

create table if not exists aiq_chunks (
  id bigserial primary key,
  tenant_id uuid not null references tenants(id) on delete cascade,
  campaign_id uuid not null references campaigns(id) on delete cascade,
  source text not null,                           -- brief | agent:<key> | plan:line | plan:totals | review | document | competitor_ads | past | ga4 | gsc | leads | scrape:<host>
  title text not null,
  body text not null,
  tsv tsvector generated always as (setweight(to_tsvector('english', title), 'A') || setweight(to_tsvector('english', body), 'B')) stored,
  at timestamptz not null default now()
);
create index if not exists aiq_chunks_tsv on aiq_chunks using gin (tsv);
create index if not exists aiq_chunks_campaign on aiq_chunks (campaign_id, source);

create table if not exists aiq_state (
  campaign_id uuid primary key references campaigns(id) on delete cascade,
  tenant_id uuid not null references tenants(id) on delete cascade,
  stamp text,                                     -- fingerprint of everything the index was built from
  built_at timestamptz,
  chunks int not null default 0,
  model jsonb,                                    -- last aiq_model result (held-out metrics, plan predictions)
  model_stamp text,
  model_at timestamptz
);

do $$
declare t text;
begin
  foreach t in array array['aiq_threads','aiq_messages','aiq_chunks','aiq_state'] loop
    execute format('alter table %I enable row level security', t);
    execute format('alter table %I force row level security', t);
    execute format('drop policy if exists tenant_isolation on %I', t);
    execute format('create policy tenant_isolation on %I using (tenant_id = any (app_tenants())) with check (tenant_id = any (app_tenants()))', t);
    execute format('grant select, insert, update, delete on %I to app_user', t);
  end loop;
end $$;
grant usage on all sequences in schema public to app_user;
