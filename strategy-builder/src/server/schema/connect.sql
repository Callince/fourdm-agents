-- First-party data pull. Idempotent.
-- The last pull of a connection: {at, ok, message, accounts, summary, last_ok_at}. `summary` is what the agents read;
-- a failed pull keeps the previous summary (with its own date) and says why it failed.
alter table connections add column if not exists pull jsonb;
