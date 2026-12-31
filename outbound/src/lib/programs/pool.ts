/**
 * Which inboxes a program may send from. Pure, so it is tested.
 *
 * No pool set up: nothing changes, every inbox the person can use works.
 * A pool set up: only those connected mailboxes, plus the person's own Gmail unless the program turned that off.
 */

export type PoolRule = { programName: string; mailboxIds: Set<string>; allowOwn: boolean };

type HasInbox = { mailboxId: string | null };

export function allowedInbox(rule: PoolRule | null, i: HasInbox): boolean {
  if (!rule) return true;
  return i.mailboxId ? rule.mailboxIds.has(i.mailboxId) : rule.allowOwn;
}

export function restrictInboxes<T extends HasInbox>(inboxes: T[], rule: PoolRule | null): T[] {
  return rule ? inboxes.filter((i) => allowedInbox(rule, i)) : inboxes;
}

/** A rule only exists when the program actually has a pool. */
export function ruleFrom(p: { name: string; allow_own_inbox?: boolean | null }, mailboxIds: string[]): PoolRule | null {
  return mailboxIds.length ? { programName: p.name, mailboxIds: new Set(mailboxIds), allowOwn: p.allow_own_inbox !== false } : null;
}

export function noInboxMessage(rule: PoolRule): string {
  return rule.allowOwn
    ? `None of the inboxes you can use are in ${rule.programName}'s pool. Ask a manager to add one, or ask for access to a pool inbox.`
    : `${rule.programName} sends only from its own pool of inboxes, and you do not have access to any of them. Ask a manager to give you access to one.`;
}

export function notInPoolMessage(rule: PoolRule): string {
  return `That inbox is not in ${rule.programName}'s pool. Pick one that is.`;
}
