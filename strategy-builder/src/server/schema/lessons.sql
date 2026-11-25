-- What the pipelines have learnt from earlier runs (global, the same for every client). Idempotent.
--   model:<provider>|<model>   {refused_until, max_chars}     a model the account cannot use; the input size it accepts
--   task:<task>                {max_tokens}                   output room a task needed when its reply was cut off
--   job:<apify job>            {fails, skip_until, reason}    a platform crawler that keeps failing
--   host:<domain>              {slow, render, blocked_until}  a site that asked for a slower pace, needs a browser, or refused
create table if not exists lessons (
  key text primary key,
  value jsonb not null default '{}',
  hits int not null default 1,
  note text not null default '',
  updated_at timestamptz not null default now()
);
