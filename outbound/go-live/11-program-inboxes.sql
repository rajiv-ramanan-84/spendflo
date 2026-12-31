-- Which inboxes a program may send from. Safe to run more than once.
--
-- A program with no rows here is unrestricted: every inbox a person can use works, exactly as before.
-- Add rows and the program sends only from those connected mailboxes. allow_own_inbox says whether a person's own
-- Gmail may still be used for that program's accounts (on by default, so adding a pool does not silently stop anyone).

create table if not exists program_mailboxes (
  program_id uuid not null references programs (id) on delete cascade,
  mailbox_id uuid not null references mailboxes (id) on delete cascade,
  added_by uuid references users (id),
  created_at timestamptz not null default now(),
  primary key (program_id, mailbox_id)
);
create index if not exists program_mailboxes_mailbox_idx on program_mailboxes (mailbox_id);

alter table programs add column if not exists allow_own_inbox boolean not null default true;

alter table program_mailboxes enable row level security;
alter table program_mailboxes force row level security;
drop policy if exists program_mailboxes_read on program_mailboxes;
create policy program_mailboxes_read on program_mailboxes for select to authenticated using (app.is_active_user());
revoke all on program_mailboxes from authenticated;
grant select on program_mailboxes to authenticated;
