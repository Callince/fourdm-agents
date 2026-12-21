-- Indexes for hot queries whose filter skips the leading column of the existing indexes (audit 2026-12-05).
-- ad_keywords / ad_search_terms are filtered by (tenant_id, month) — the daily pull's swap deletes one month, S5 reads a
-- month range — while their only index is (tenant_id, campaign, month). Idempotent; built once at the next start.
create index if not exists ad_keywords_tenant_month on ad_keywords (tenant_id, month);
create index if not exists ad_search_terms_tenant_month on ad_search_terms (tenant_id, month);
