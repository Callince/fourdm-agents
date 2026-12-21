-- Brand Measurement Manager — slice A · extra pulls (loads after m_measure.sql). Idempotent: runs on every boot.
-- The tables themselves (ad_demo, ga4_demo, seo_site_daily) and their row-level security are in m_measure.sql; ad_reach is
-- in audit.sql. This file only adds the indexes the extra pulls and their readers use.

-- "Is the platform's own reach for exactly this period stored?" (hasExactReach) and the replace of one period.
create index if not exists ad_reach_period on ad_reach (tenant_id, period_start, period_end, level, platform);
-- One platform × dimension × month is replaced at a time.
create index if not exists ad_demo_month on ad_demo (tenant_id, platform, month, dim);
-- One dimension × month is replaced at a time; readers filter by channel ('' = all channels).
create index if not exists ga4_demo_month on ga4_demo (tenant_id, month, dim, channel);
-- Readers take one segment over a date range.
create index if not exists seo_site_daily_segment on seo_site_daily (tenant_id, segment, date);
