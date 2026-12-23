-- Slice D (S1 rule base, S3 market stores, S8 competitor model). Idempotent. These are SHARED stores (no tenant column):
-- public data and anonymous aggregates, written only by sys(), like the tables they extend in audit.sql.

-- S1: what the monthly refresh saw when it re-read a rule's source page.
alter table algo_rules add column if not exists confirm jsonb;                 -- phrases the source page must still contain
alter table algo_rules add column if not exists last_checked timestamptz;
alter table algo_rules add column if not exists last_status text;              -- confirmed | changed | missing | unreachable
alter table algo_rules add column if not exists check_note text not null default '';

-- S8: every calibration of the competitor spend model, so drift between calibrations can be measured (a metric that
-- drifts more than 10 points is paused). Demo calibrations and real ones never mix.
create table if not exists market_models (
  id bigserial primary key,
  kind text not null default 'spend_model',
  is_demo boolean not null default false,
  truth_unit text not null default 'INR',
  status text not null,                            -- ready | not_calibrated | paused
  n_brands int not null default 0, n_points int not null default 0,
  pairwise_accuracy float8, band_coverage float8, mape float8,
  paused jsonb not null default '[]', metrics jsonb,
  fitted_at timestamptz not null default now()
);
create index if not exists market_models_kind on market_models (kind, is_demo, fitted_at desc);

create index if not exists market_posts_key on market_posts (competitor_key, platform, date);
create index if not exists market_seo_key on market_seo (competitor_key, month);
create index if not exists market_comments_key on market_comments (competitor_key, platform);
create index if not exists calibration_points_demo on calibration_points (is_demo, platform);

grant select on market_models to app_user;
