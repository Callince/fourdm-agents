-- Audience file exports (the "no developer console" activation route): a ready-to-upload
-- hashed audience file the marketer drags into Google Ads Audience manager or Meta Ads Manager.
-- Idempotent: runs on every boot after schema.sql.
--
-- The file itself is NEVER stored: only its fingerprint (sha256), its counts and a hashed
-- one-time download token live here. Downloading regenerates the bytes from the segment.
create table if not exists audience_exports (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references tenants(id) on delete cascade,
  batch_id uuid not null,                                  -- one POST /api/exports → one batch (both platforms, all parts)
  segment_id uuid not null references segments(id) on delete cascade,
  platform text not null check (platform in ('google_ads','meta')),
  part_no int not null default 1,
  part_count int not null default 1,
  "rows" int not null default 0,                           -- data rows in THIS part (header excluded)
  members int not null default 0,                          -- segment members considered
  eligible int not null default 0,
  excluded_no_consent int not null default 0,
  excluded_no_identifier int not null default 0,
  filename text not null,
  sha256 text not null,                                    -- sha256 of the exact bytes generated at create time
  token_hash text,                                         -- sha256 of the download token; null once revoked
  created_by uuid,
  created_by_email text,
  created_at timestamptz not null default now(),
  expires_at timestamptz not null,                         -- download link validity (30 minutes)
  downloaded_at timestamptz,                               -- first successful download
  download_count int not null default 0,
  revoked_at timestamptz,
  note text
);
create index if not exists audience_exports_tenant on audience_exports (tenant_id, created_at desc);
create index if not exists audience_exports_segment on audience_exports (tenant_id, segment_id, created_at desc);
create index if not exists audience_exports_batch on audience_exports (tenant_id, batch_id);

do $$
declare t text;
begin
  foreach t in array array['audience_exports'] loop
    execute format('alter table %I enable row level security', t);
    execute format('alter table %I force row level security', t);
    execute format('drop policy if exists tenant_isolation on %I', t);
    execute format('create policy tenant_isolation on %I using (tenant_id = any (app_tenants())) with check (tenant_id = any (app_tenants()))', t);
    execute format('grant select, insert, update, delete on %I to app_user', t);
  end loop;
end $$;
grant usage on all sequences in schema public to app_user;
