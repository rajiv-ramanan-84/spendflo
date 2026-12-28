-- Programs: a motion with its own accounts, status and Slack rules. Plus the record that makes a replan undoable.
-- Safe to run more than once.
--
-- Status: active (normal), muted (works, Slack stays quiet), paused (stopped: nothing sends, nothing is due).
-- Every account belongs to one program. Existing accounts land in the default program, so nothing changes until
-- a second program exists.

create table if not exists programs (
  id uuid primary key default gen_random_uuid(),
  name text not null,
  description text,
  status text not null default 'active' check (status in ('active', 'muted', 'paused')),
  muted_until timestamptz,                       -- a muted program wakes up by itself at this time; null means until someone turns it back on
  paused_at timestamptz,
  paused_by uuid references users (id),
  pause_reason text,
  owner_id uuid references users (id),           -- hears about positive replies even when muted
  slack_channel_id text,                         -- null means the team channel
  notify jsonb not null default '{}'::jsonb,     -- per type on/off, e.g. {"reply_alert": false}. A missing key means on.
  always_positive boolean not null default true, -- a positive reply still reaches the owner when the program is muted or paused
  targets jsonb not null default '{}'::jsonb,
  is_default boolean not null default false,
  created_by uuid references users (id),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  deleted_at timestamptz
);
create unique index if not exists programs_name_unique on programs (lower(name)) where deleted_at is null;
create unique index if not exists programs_one_default on programs (is_default) where is_default and deleted_at is null;

alter table programs enable row level security;
alter table programs force row level security;
drop policy if exists programs_read on programs;
create policy programs_read on programs for select to authenticated using (app.is_active_user());
revoke all on programs from authenticated;
grant select on programs to authenticated;

-- The default program. Existing accounts go here.
insert into programs (name, description, is_default)
select 'Coupa signals', 'The original motion: accounts from the signals sheet.', true
where not exists (select 1 from programs where is_default and deleted_at is null);

alter table accounts add column if not exists program_id uuid references programs (id);
create index if not exists accounts_program_idx on accounts (program_id);
update accounts set program_id = (select id from programs where is_default and deleted_at is null) where program_id is null;

-- New accounts (from the sheet sync or anywhere else) join the default program unless they say otherwise.
create or replace function app.accounts_default_program() returns trigger language plpgsql as $$
begin
  if new.program_id is null then
    select id into new.program_id from programs where is_default and deleted_at is null limit 1;
  end if;
  return new;
end $$;
drop trigger if exists accounts_default_program on accounts;
create trigger accounts_default_program before insert on accounts for each row execute function app.accounts_default_program();

grant select (program_id) on accounts to authenticated;

drop trigger if exists programs_set_updated_at on programs;
create trigger programs_set_updated_at before update on programs for each row execute function set_updated_at();

-- A replan, kept so it can be undone for 24 hours. The snapshot holds each step's old dates and the date the replan gave it.
create table if not exists replan_runs (
  id uuid primary key default gen_random_uuid(),
  scope text not null check (scope in ('account', 'person', 'program')),
  scope_id uuid not null,
  program_id uuid references programs (id),
  kind text not null default 'redate' check (kind in ('redate', 'resume')),
  request_text text,                             -- what the person asked, in their own words
  start_date date not null,
  step_count integer not null,
  snapshot jsonb not null,
  created_by uuid references users (id),
  created_at timestamptz not null default now(),
  expires_at timestamptz not null,
  undone_at timestamptz,
  undone_by uuid references users (id)
);
create index if not exists replan_runs_scope_idx on replan_runs (scope, scope_id, created_at desc);
alter table replan_runs enable row level security;
alter table replan_runs force row level security;
drop policy if exists replan_runs_read on replan_runs;
create policy replan_runs_read on replan_runs for select to authenticated using (app.is_active_user());
revoke all on replan_runs from authenticated;
grant select on replan_runs to authenticated;

-- Slack: allow the new message types in the global switches without a code change.
update app_settings
set slack_posts_enabled = jsonb_build_object('account_note', true, 'sending', true) || slack_posts_enabled
where id;

notify pgrst, 'reload schema';
