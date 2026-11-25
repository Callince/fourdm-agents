-- Identity & Event layer (ingest module). Idempotent.
-- The live-events feed and the incremental Rollup Engine both read event_raw by (tenant_id, received_at).
create index if not exists event_raw_tenant_received on event_raw (tenant_id, received_at);
-- Webhook identity lookups by hashed identifier (phone/email arrive normalized, then hashed).
create index if not exists identities_phone_sha on identities (tenant_id, phone_sha256) where phone_sha256 is not null;
create index if not exists identity_links_anon on identity_links (tenant_id, anon_id);
