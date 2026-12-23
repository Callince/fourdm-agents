-- Execution and near-live implementation (phase 4).
-- One execution queue: every proposed change to a site — content, metadata, schema, alt text, internal links, a
-- redirect or a code patch — is a row here. A change moves draft → staged → approved → released → verified, and can
-- be rejected, fail or be rolled back. Nothing reaches a live site without: staging (the current values read back as
-- the rollback copy), every release gate passing (or a recorded override), a named approver, and the brand's write
-- access switched on. Every step is written to change_events, which is append-only.
create table if not exists changes (
  id bigserial primary key,
  tenant_id uuid not null references tenants(id) on delete cascade,
  campaign_id uuid not null,
  work_item_id uuid,
  source_agent text not null,                    -- content | patches | manual
  source_action text not null default '',
  dedupe_key text not null,                      -- one row per proposed change: re-running an agent updates its draft
  kind text not null,                            -- meta | content_update | content_new | schema | alt_text | internal_links | redirect | code_patch
  platform text not null,                        -- wordpress | shopify | patch_file
  target_url text not null default '',
  target_ref jsonb not null default '{}'::jsonb, -- {type: post|page|product|article|redirect|file, id, …}
  title text not null,
  rationale text not null default '',
  payload jsonb not null,                        -- the proposed values (field → new value) or the patch
  before jsonb,                                  -- the live values read at staging — the rollback copy
  evidence jsonb not null default '[]'::jsonb,
  verified_evidence boolean not null default false,
  gates jsonb,                                   -- [{key, name, status: pass|fail|not_measured, failures[], detail}]
  gates_at timestamptz,
  status text not null default 'draft',          -- draft | staged | approved | released | verified | rejected | failed | rolled_back
  approver text,
  approved_at timestamptz,
  approval_note text,
  gate_overrides jsonb not null default '[]'::jsonb,
  released_at timestamptz,
  release_result jsonb,
  verify jsonb,
  verified_at timestamptz,
  rolled_back_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists changes_campaign on changes (campaign_id, status, created_at desc);
create unique index if not exists changes_dedupe on changes (campaign_id, dedupe_key);
alter table changes enable row level security; alter table changes force row level security;
drop policy if exists tenant_isolation on changes;
create policy tenant_isolation on changes using (tenant_id = any (app_tenants())) with check (tenant_id = any (app_tenants()));
grant select, insert, update, delete on changes to app_user;
grant usage, select on sequence changes_id_seq to app_user;

create table if not exists change_events (
  id bigserial primary key,
  tenant_id uuid not null references tenants(id) on delete cascade,
  change_id bigint not null,
  at timestamptz not null default now(),
  actor text not null,                           -- the signed-in user's email, or "system"
  event text not null,                           -- created | staged | gated | approved | rejected | released | verified | failed | rolled_back | override
  detail jsonb not null default '{}'::jsonb
);
create index if not exists change_events_change on change_events (change_id, at);
alter table change_events enable row level security; alter table change_events force row level security;
drop policy if exists tenant_isolation on change_events;
create policy tenant_isolation on change_events using (tenant_id = any (app_tenants())) with check (tenant_id = any (app_tenants()));
-- append-only: the app role may read and add, never change or remove
grant select, insert on change_events to app_user;
grant usage, select on sequence change_events_id_seq to app_user;

-- Per-brand write switch. Off by default: no change is written to a live site while it is off.
create table if not exists write_access (
  tenant_id uuid primary key references tenants(id) on delete cascade,
  wordpress boolean not null default false,
  shopify boolean not null default false,
  changed_by text,
  changed_at timestamptz not null default now()
);
alter table write_access enable row level security; alter table write_access force row level security;
drop policy if exists tenant_isolation on write_access;
create policy tenant_isolation on write_access using (tenant_id = any (app_tenants())) with check (tenant_id = any (app_tenants()));
grant select, insert, update on write_access to app_user;
