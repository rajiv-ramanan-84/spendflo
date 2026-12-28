-- Send from the app: one-click send, a send queue for the day, and paced bulk send.
-- Safe to run more than once.

-- Settings: a master switch, the most emails one bulk send may hold, and the gap between emails from one inbox.
alter table sending_settings add column if not exists app_send boolean not null default true;
alter table sending_settings add column if not exists bulk_max integer not null default 50 check (bulk_max between 1 and 500);
alter table sending_settings add column if not exists pace_seconds integer not null default 90 check (pace_seconds between 20 and 900);

-- Where a step is in the send queue. Null means it is not queued.
-- queued: waiting for its turn. sending: being sent right now. failed: the last try did not go out (send_error says why).
alter table steps add column if not exists send_state text check (send_state in ('queued', 'sending', 'failed'));
alter table steps add column if not exists send_queued_by uuid references users (id);
alter table steps add column if not exists send_queued_at timestamptz;
alter table steps add column if not exists send_after timestamptz;
alter table steps add column if not exists send_error text;
create index if not exists steps_send_queue_idx on steps (send_after) where send_state = 'queued';

notify pgrst, 'reload schema';

-- Every minute: send the next due email from each inbox in the queue.
do $$
begin
  if exists (select 1 from pg_extension where extname = 'pg_cron') and exists (select 1 from pg_proc where proname = 'app_call') then
    perform cron.schedule('occ-send-queue', '* * * * *', $c$select app_call('/api/cron/send-queue')$c$);
  end if;
end $$;
