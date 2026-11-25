-- Segments & ad sync (module-owned). Core tables live in schema.sql; this adds indexes only.
create index if not exists segment_members_tenant_anon on segment_members (tenant_id, anon_id);
create index if not exists segments_tenant_created on segments (tenant_id, created_at desc);
create index if not exists sync_destinations_segment on sync_destinations (tenant_id, segment_id);
create index if not exists sync_runs_destination on sync_runs (destination_id, started_at desc);
create index if not exists identity_links_anon on identity_links (tenant_id, anon_id);
