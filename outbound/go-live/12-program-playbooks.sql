-- A playbook per program: the brief Claude reads when it writes for that program's accounts. Safe to run more than once.
--
-- Versions move draft -> pending -> approved (or rejected). A manager other than the author approves (an admin may approve
-- their own, and it is logged). Only one version per program is approved at a time; approving a new one retires the old.
-- A program with no approved playbook drafts exactly as before, from the team skill and the three plays.

create table if not exists program_playbooks (
  id uuid primary key default gen_random_uuid(),
  program_id uuid not null references programs (id) on delete cascade,
  version_no integer not null,
  title text not null check (length(btrim(title)) between 1 and 120),
  body text not null check (length(body) between 1 and 20000),
  source text not null default 'written' check (source in ('written', 'uploaded', 'cloned')),
  source_name text,
  cloned_from uuid references program_playbooks (id) on delete set null,
  status text not null default 'draft' check (status in ('draft', 'pending', 'approved', 'rejected', 'retired')),
  created_by uuid references users (id),
  submitted_by uuid references users (id),
  submitted_at timestamptz,
  decided_by uuid references users (id),
  decided_at timestamptz,
  decision_note text,
  self_approved boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (program_id, version_no)
);
create unique index if not exists program_playbooks_one_approved on program_playbooks (program_id) where status = 'approved';
create index if not exists program_playbooks_program_idx on program_playbooks (program_id, version_no desc);

alter table program_playbooks enable row level security;
alter table program_playbooks force row level security;
drop policy if exists program_playbooks_read on program_playbooks;
create policy program_playbooks_read on program_playbooks for select to authenticated using (app.is_active_user());
revoke all on program_playbooks from authenticated;
grant select on program_playbooks to authenticated;
