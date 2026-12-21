-- Stop / resume / cancel of a builder run (lead-owned). Idempotent.
-- {state: 'stopped', remaining: [agent…], at, reason: 'user' | 'restart'} while a run is paused; null otherwise.
alter table campaigns add column if not exists run_state jsonb;
alter table agent_runs drop constraint if exists agent_runs_status_check;
alter table agent_runs add constraint agent_runs_status_check check (status in ('queued','running','done','error','skipped','stopped','gate_failed','blocked'));
