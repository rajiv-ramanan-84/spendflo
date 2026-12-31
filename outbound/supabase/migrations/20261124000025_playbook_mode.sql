-- Which playbook a program drafts from. Safe to run more than once.
--
-- 'standard' is the original Coupa playbook: three plays (redlining, renewals, guided buying) and their signal rules.
-- 'own' means the program has its own playbook (see program_playbooks). It drafts only from that playbook, never from
-- the three plays, and cannot draft until a manager has approved one. Every program that exists today stays 'standard'.

alter table programs add column if not exists playbook_mode text not null default 'standard';
alter table programs drop constraint if exists programs_playbook_mode_check;
alter table programs add constraint programs_playbook_mode_check check (playbook_mode in ('standard', 'own'));
