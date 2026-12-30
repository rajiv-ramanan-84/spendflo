-- A second sheet for a program, and the dates a program runs between. Safe to run more than once.
--
-- The original sheet keeps working exactly as before (it needs no row here). Each extra program can point at its own
-- Google Sheet with the same Master and Contacts layout. Its IDs carry a short code so they never collide with the
-- first sheet: accounts ACC-CPG-001, people CON-CPG-0001. Data quality items are kept per sheet.

create table if not exists program_sources (
  id uuid primary key default gen_random_uuid(),
  program_id uuid not null references programs (id) on delete cascade,
  sheet_id text not null,
  master_tab text not null default 'Master',
  contacts_tab text not null default 'Contacts (Wiza + Evaboot)',
  id_code text not null check (id_code ~ '^[A-Z]{2,6}$' and id_code <> 'ACC' and id_code <> 'CON'),
  enabled boolean not null default true,
  last_synced_at timestamptz,
  last_status text check (last_status in ('ok', 'failed')),
  last_error text,
  created_by uuid references users (id),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create unique index if not exists program_sources_program_unique on program_sources (program_id);
create unique index if not exists program_sources_code_unique on program_sources (id_code);

alter table program_sources enable row level security;
alter table program_sources force row level security;
drop policy if exists program_sources_read on program_sources;
create policy program_sources_read on program_sources for select to authenticated using (app.is_active_user());
revoke all on program_sources from authenticated;
grant select on program_sources to authenticated;

drop trigger if exists program_sources_set_updated_at on program_sources;
create trigger program_sources_set_updated_at before update on program_sources for each row execute function set_updated_at();

-- Data quality: one list per sheet, so a sync of one sheet never closes the other sheet's items.
alter table data_quality_issues add column if not exists source_key text not null default 'primary';
drop index if exists dq_one_open_issue;
create unique index if not exists dq_one_open_issue_by_source on data_quality_issues (source_key, sheet_tab, coalesce(sheet_key, ''), issue_type) where status = 'open';

-- Which program a sync run was for (null: the original sheet).
alter table sync_runs add column if not exists program_id uuid references programs (id);

-- The window a program runs in, so the dashboard can show pace against the targets.
alter table programs add column if not exists starts_on date;
alter table programs add column if not exists ends_on date;

notify pgrst, 'reload schema';
