-- Lead intelligence (§8): columns and indexes the lead module needs on top of the core schema.
-- Idempotent: runs on every boot after schema.sql.

alter table leads add column if not exists followup_consent boolean;          -- null = unknown (check consent_records)
alter table leads add column if not exists routing_flag text;                 -- why a lead is parked in 'new': no_consent | no_dealer | no_capacity | no_location
alter table leads add column if not exists preferred_date date;               -- preferred test-ride / visit date the person picked
alter table leads add column if not exists repeat_count int not null default 0;
alter table leads add column if not exists last_enquiry_at timestamptz;
alter table leads add column if not exists scored_at timestamptz;
alter table leads add column if not exists score_meta jsonb not null default '{}'; -- provider, model, tokens, cost, ms of the last model-assisted score
alter table leads add column if not exists model_version int;                 -- scoring_models.version used for the combined score (null = defaults)

create index if not exists leads_tenant_identity on leads (tenant_id, identity_id, created_at desc);
create index if not exists leads_tenant_anon on leads (tenant_id, anon_id);
create index if not exists leads_tenant_dealer on leads (tenant_id, dealer_id, assigned_at desc);
create index if not exists leads_sla_sweep on leads (tenant_id, sla_due_at) where first_contact_at is null and status = 'assigned';
create index if not exists lead_events_lead on lead_events (tenant_id, lead_id, created_at);
-- implicit scoring + the engagement timeline read a visitor's sessions by anon_id
create index if not exists session_rollup_anon on session_rollup (tenant_id, anon_id, started_at);

-- Audience+ v2: the behaviour layer's view of the session that produced this lead (spec: "session
-- propensity and EQI at the moment of form submit join the lead's implicit score"). Stored beside
-- the scores, not inside them: the scoring model's weights were fitted without these inputs, so
-- feeding them into the blend would change what the fitted weights mean. See docs/EXPERIENCE-V2.md.
alter table leads add column if not exists bx_session_id text;
alter table leads add column if not exists bx_eqi real;
alter table leads add column if not exists bx_propensity real;          -- pre-form variant, 0–1
alter table leads add column if not exists bx_propensity_k int;
alter table leads add column if not exists bx_attached_at timestamptz;
