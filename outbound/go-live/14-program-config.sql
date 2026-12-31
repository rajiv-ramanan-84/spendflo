-- Plays, signals and outcome per program. Safe to run more than once.
--
-- A program on its own playbook (programs.playbook_mode = 'own') keeps its plays, signals and outcome as a structured
-- configuration on each playbook version. The approved version is what the gate and Claude read.
-- Coupa accounts keep A1 to A3. Other programs use their own play codes, so the A1 to A3 checks are relaxed to plain text.

alter table program_playbooks add column if not exists config jsonb;

alter table accounts drop constraint if exists accounts_play_check;
alter table accounts drop constraint if exists accounts_play_points_to_check;
alter table campaigns drop constraint if exists campaigns_play_check;
alter table accounts add column if not exists play_label text;
alter table campaigns add column if not exists play_label text;

alter table accounts add constraint accounts_play_check check (play is null or char_length(play) between 1 and 12);
alter table accounts add constraint accounts_play_points_to_check check (play_points_to is null or char_length(play_points_to) between 1 and 12);
alter table campaigns add constraint campaigns_play_check check (play is null or char_length(play) between 1 and 12);

-- So the cost of "Build from my playbook" is counted in the monthly Claude spend.
alter type claude_call_type add value if not exists 'playbook_config';
