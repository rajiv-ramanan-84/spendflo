/**
 * The in-app guide: what a new person needs, written once. Pure, so it is tested (links point at real screens,
 * no dashes the team avoids, every role has a first week).
 */

export type GuideRole = "member" | "manager" | "admin";
export const ROLE_LABEL: Record<GuideRole, string> = { member: "Team member", manager: "Manager", admin: "Admin" };
export const ROLE_LINE: Record<GuideRole, string> = {
  member: "You work accounts: review drafts, send, handle replies.",
  manager: "Everything a team member does, plus you run programs: dates, inboxes, playbooks, Slack and approvals.",
  admin: "Everything a manager does, plus the data feed, budgets, integrations and backups.",
};

export type Step = { text: string; href?: string; cta?: string };
export type Section = { id: string; title: string; lead: string; steps?: Step[]; bullets?: string[] };

const ME = "/settings/me";

/** The first week, by role. Each role includes the one before it. */
const MEMBER_WEEK: Step[] = [
  { text: "Sign in with your Spendflo Google account and allow Gmail access when Google asks. That is what lets the app draft and send from your inbox. Check it shows as connected.", href: ME, cta: "My setup" },
  { text: "Add your Slack member ID so the morning plan and reply alerts find you. In Slack: your profile, the three dots, Copy member ID.", href: ME, cta: "My setup" },
  { text: "Check your signature. It is added to every email automatically, so the body never carries one.", href: "/settings/writing/rules", cta: "Writing rules" },
  { text: "Open Tasks and look at what is due. Day one is for learning, not volume: do three steps with someone next to you.", href: "/today", cta: "Tasks" },
  { text: "Send your first email from the app. You have 15 seconds to undo it. Then send a small batch of three from the Send queue.", href: "/send-queue", cta: "Send queue" },
  { text: "Handle your first reply. Open it, confirm how it was sorted, and re-plan that one person if the plan needs to change.", href: "/home", cta: "Home" },
  { text: "Open one of your accounts and read Why this plan. If you cannot explain the plan in a sentence, ask before you send.", href: "/accounts", cta: "Accounts" },
];
const MANAGER_WEEK: Step[] = [
  { text: "Open your program's dashboard. Funnel, pace to target and what is stuck, all in one place.", href: "/programs", cta: "Programs" },
  { text: "Set the program's dates and targets so pace means something.", href: "/settings/programs", cta: "Program settings" },
  { text: "Decide which inboxes the program sends from, so one program never spends another's daily limits.", href: "/settings/programs", cta: "Program settings" },
  { text: "Review and approve any program playbook waiting for you. It cannot be approved by the person who wrote it.", href: "/settings/programs", cta: "Program settings" },
  { text: "Check the Slack setup: channel, morning plan time, and everyone's member ID.", href: "/settings/data/slack", cta: "Slack" },
  { text: "Look at Mailboxes: connected inboxes, daily limits and domain checks.", href: "/settings/team/mailboxes", cta: "Mailboxes" },
];
const ADMIN_WEEK: Step[] = [
  { text: "Confirm the sheet sync is healthy and share any program sheet with the sync account as Editor.", href: "/settings/data/sync", cta: "Sheet sync" },
  { text: "Set the drafting and assistant budgets so spend is never a surprise.", href: "/settings/ai/drafting", cta: "Drafting and models" },
  { text: "Know where the backup is and that it is monthly.", href: "/settings/data/backup", cta: "Backup" },
];
export const FIRST_WEEK: Record<GuideRole, Step[]> = {
  member: MEMBER_WEEK,
  manager: [...MEMBER_WEEK, ...MANAGER_WEEK],
  admin: [...MEMBER_WEEK, ...MANAGER_WEEK, ...ADMIN_WEEK],
};

export const DAY_FLOW: Section = {
  id: "day",
  title: "A normal day",
  lead: "Five places, in this order.",
  steps: [
    { text: "Home shows what needs you: replies waiting, steps due, anything overdue.", href: "/home", cta: "Home" },
    { text: "Tasks is the work. Each step is an email, a LinkedIn touch or a call, already drafted. Read it, fix what you would not say out loud, then send or mark it done.", href: "/today", cta: "Tasks" },
    { text: "Send queue is where emails go out in bulk. Tick the ones you have read, and the app spaces them out inbox by inbox.", href: "/send-queue", cta: "Send queue" },
    { text: "Replies are sorted for you (positive, objection, not now, wrong person and so on). A positive reply still reaches the owner by default, even in a muted program.", href: "/home", cta: "Home" },
    { text: "Accounts holds the full picture per company: why it is in the plan, who to reach, and the dates.", href: "/accounts", cta: "Accounts" },
  ],
};

export const RULES: Section = {
  id: "rules",
  title: "Rules of the road",
  lead: "These protect the domain and the relationship. The app enforces them, so you will see them as warnings or blocks.",
  bullets: [
    "A person sends every email. Drafts are never sent on their own.",
    "Each inbox has a daily limit (30 by default, with a warning at 25). Past the limit the app stops, or an admin or manager lets one through on purpose.",
    "First emails to new people should come from an outreach inbox, not the company domain. Your own Gmail is for people you already talk to.",
    "An inbox that bounces too much is paused automatically and Slack says so. It stays paused until someone cleans the list and resumes it.",
    "A paused program stops all motion. A muted program only goes quiet in Slack. Positive replies still reach the owner either way, unless the program says otherwise.",
    "Moving dates for a person, an account or a whole program always shows a preview first, and can be undone for 24 hours.",
    "Phone numbers and personal emails never go to the assistant or into a prompt. They are removed automatically.",
    "Copy that has an empty placeholder, a missing subject or no working email is held back with the reason shown.",
  ],
};

export const ASSISTANT: Section = {
  id: "assistant",
  title: "The assistant",
  lead: "The chat button, bottom right. Ask in plain words. Anything that changes data asks you to approve first.",
  bullets: [
    "\"Re-plan Acme, push everything out two weeks\"",
    "\"Re-plan the whole program after January 2\"",
    "\"What is waiting on me today?\"",
    "\"Which inboxes are close to their limit?\"",
    "You can attach a file or paste notes. Personal details are stripped before Claude sees them.",
  ],
};

export type Term = [term: string, meaning: string];
export const GLOSSARY: Term[] = [
  ["Program", "A body of outreach with its own accounts, dates, targets, Slack rules, inboxes and playbook. Coupa signals is the first one."],
  ["Play", "What we are selling into an account: redlining, renewals or guided buying."],
  ["Level", "How strong the case is right now, from super hot to nurture, based on dated signals. Super hot starts today."],
  ["Signal", "A dated fact that makes an account worth contacting. Old or undated signals do not count as current."],
  ["Track", "One person's sequence of touches inside an account's plan."],
  ["Step", "One touch: an email, a LinkedIn connect or message, or a call."],
  ["Re-plan", "Moving or rewriting dates and steps for a person, an account or a program, with a preview and an undo."],
  ["Inbox", "An address mail goes out from: your own Gmail, or a connected shared mailbox."],
  ["Pool", "The inboxes a program is allowed to send from. No pool means no limit."],
  ["Playbook", "The brief Claude reads when it writes. The team has one, each play has one, and a program can add its own once a manager approves it."],
  ["Muted and paused", "Muted keeps Slack quiet. Paused stops the work. Both are per program and can be set for a while."],
];

export const WHO_TO_ASK: Section = {
  id: "ask",
  title: "If something looks wrong",
  lead: "Most things have a reason shown on the screen. Read it first, it usually says what to do.",
  bullets: [
    "A send is blocked: the message names the inbox and why. Pick another inbox from the list or ask a manager.",
    "A draft says something you would not say: edit it, or use Edit with AI and tell it what to change. Do not send it as is.",
    "Gmail says it needs reconnecting: sign in again under My setup.",
    "Anything else: ask your manager. Nobody gets the first week perfect, and that is fine.",
  ],
};

/** What an admin runs to put a new person on the team list. Nobody can sign in until they are on it. */
export const ADD_PERSON_SQL = `insert into users (email, name, role)
values ('first.last@your-company-domain', 'First Last', 'member');  -- role: member, manager or admin`;

/** The routes the guide links to, so a test can prove none of them is dead. */
export function allGuideLinks(): string[] {
  const steps = [...FIRST_WEEK.admin, ...(DAY_FLOW.steps ?? [])];
  return [...new Set(steps.map((s) => s.href).filter((h): h is string => !!h))];
}

/** A message the owner can paste into Slack or email to welcome someone. Plain, warm, specific. */
export function welcomeMessage(i: { name: string; role: GuideRole; appUrl: string; from?: string | null }): string {
  const first = i.name.trim().split(/\s+/)[0] || "there";
  const link = `${i.appUrl.replace(/\/$/, "")}/guide`;
  const lines = [
    `Hi ${first}, welcome to the team.`,
    "",
    `Everything you need is in one place: ${link}`,
    "",
    "Please do these three things first, they take about ten minutes:",
    "1. Sign in with your Spendflo Google account and allow Gmail access when Google asks. You can check it under Settings, My setup.",
    "2. Add your Slack member ID on the same page, so the morning plan and reply alerts find you.",
    "3. Check your signature under Settings, Writing rules.",
    "",
    "Then open Tasks. Your first day is for learning, not volume. Send a few emails with someone next to you and ask about anything that looks odd.",
  ];
  if (i.role !== "member") lines.push("", `As ${i.role === "admin" ? "an admin" : "a manager"} you also run programs. The guide has a short list for that, starting with the program dashboard.`);
  lines.push("", "Nobody gets this right the first time. Ask early, ask often.");
  if (i.from) lines.push("", i.from.trim().split(/\s+/)[0]);
  return lines.join("\n");
}

// ---- Readiness: is this person set up to work? ----

export type PersonFacts = { gmailStatus: string; slackSet: boolean; signatureSet: boolean; accounts: number; loggedIn: boolean; emailsSent: number };
export type Readiness = { items: Array<{ key: string; label: string; ok: boolean; hint: string; href: string | null }>; ready: boolean; done: number };

export function readinessOf(f: PersonFacts): Readiness {
  const items = [
    { key: "login", label: "Has signed in", ok: f.loggedIn, hint: "They have not opened the app yet. Send them the welcome message.", href: null },
    { key: "gmail", label: "Gmail connected", ok: f.gmailStatus === "ok", hint: f.gmailStatus === "expired" ? "Their Google sign-in expired. They reconnect under My setup." : "They sign in again and allow Gmail access (My setup shows the status). It has to be them, it is their inbox.", href: null },
    { key: "slack", label: "Slack member ID", ok: f.slackSet, hint: "Add it under Settings, Slack, or ask them to add it in My setup.", href: "/settings/data/slack" },
    { key: "signature", label: "Signature", ok: f.signatureSet, hint: "They add it under Writing rules. Emails go out without one until they do.", href: null },
    { key: "accounts", label: "Has accounts", ok: f.accounts > 0, hint: "Nothing is assigned to them yet, so Tasks will be empty. Assign owners in the account book.", href: null },
    { key: "sent", label: "Sent a first email", ok: f.emailsSent > 0, hint: "Sit with them for the first one. It is the best way to learn the checks.", href: null },
  ];
  const core = items.slice(0, 4);
  return { items, ready: core.every((i) => i.ok), done: items.filter((i) => i.ok).length };
}
