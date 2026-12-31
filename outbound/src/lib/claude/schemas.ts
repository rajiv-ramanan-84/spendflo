import { z } from "zod";

/**
 * Output contracts for the three calls in flo-campaign-engine (the skill file
 * is the source of truth). Optional fields are nullable rather than omitted so
 * the API's structured-output mode can enforce the exact shape; the app then
 * validates the meaning (dates, contacts, caps) in validate.ts.
 */

export const CHANNELS = ["email", "linkedin_connect", "linkedin_message", "linkedin_inmail", "call", "other"] as const;
export const PERSONAS = ["economic_buyer", "procurement_leader", "system_owner", "contract_manager", "legal", "finance_ap", "champion", "other"] as const;
export const CLASSIFICATIONS = ["positive", "neutral", "objection", "not_now", "referral", "wrong_person", "unsubscribe", "auto_reply", "bounce"] as const;

export const StepSchema = z.object({
  date: z.string().nullable().describe("YYYY-MM-DD from valid_working_dates; null on trigger-based tracks"),
  offset_working_days: z.number().int().nullable().describe("Trigger-based tracks only: working days after the trigger fires"),
  channel: z.enum(CHANNELS),
  body: z.string().nullable().describe("Email: 2 to 4 short paragraphs, no greeting, no sign-off, no signature. The app adds them."),
  subject: z.string().nullable().describe("Email only. Write it after the body."),
  call_script: z.string().nullable(),
  keep_from_previous: z.boolean(),
});

export const StartTriggerSchema = z.object({
  type: z.enum(["fixed", "after_reply", "after_step"]),
  date: z.string().nullable(),
  from_contact: z.string().nullable(),
  step_index: z.number().int().nullable(),
  delay_working_days: z.number().int().nullable(),
});

export const TrackSchema = z.object({
  contact_ref: z.string(),
  persona: z.enum(PERSONAS),
  track_goal: z.string(),
  start_trigger: StartTriggerSchema,
  assignee: z.string(),
  rationale: z.string(),
  steps: z.array(StepSchema),
});

export const CampaignSchema = z.object({
  campaign_name: z.string(),
  objective: z.string(),
  job: z.enum(["redlining", "renewals", "guided_buying", "other"]),
  icp_profile: z.enum(["A", "B", "C"]),
  angle: z.string(),
  rationale: z.string(),
  generated_on: z.string(),
  change_summary: z.string().nullable(),
  tracks: z.array(TrackSchema),
  skipped_contacts: z.array(z.object({ contact_ref: z.string(), reason: z.string() })),
  discovery_questions: z.array(z.string()),
  review: z.object({
    likely_reply: z.enum(["high", "medium", "low"]),
    main_weakness: z.string(),
    flags: z.array(z.string()),
  }),
});

export const ClassifySchema = z.object({
  classification: z.enum(CLASSIFICATIONS),
  confidence: z.number(),
  summary: z.string(),
  return_date: z.string().nullable(),
  referred_to: z.string().nullable(),
  suggested_next_step: z.string(),
});

export type CampaignOutput = z.infer<typeof CampaignSchema>;
export type TrackOutput = z.infer<typeof TrackSchema>;
export type StepOutput = z.infer<typeof StepSchema>;
export type ClassifyOutput = z.infer<typeof ClassifySchema>;
export type Channel = (typeof CHANNELS)[number];
export type Classification = (typeof CLASSIFICATIONS)[number];

/** Below this confidence a detected reply shows as Needs review (PRD M10). */
export const CLASSIFY_REVIEW_THRESHOLD = 0.7;

/** One message rewritten on request ("Edit with AI"). */
export const RewriteSchema = z.object({
  body: z.string().describe("The rewritten message. For email: 2 to 4 short paragraphs, no greeting, no sign-off, no signature."),
  subject: z.string().nullable().describe("Email only: one subject, written after the body. Null for LinkedIn."),
  changed: z.string().describe("One plain sentence on what you changed."),
});
export type RewriteOutput = z.infer<typeof RewriteSchema>;

/** A program's plays, signals and outcome, read from its playbook or suggested to fill gaps. Loose on purpose: the app cleans and re-checks it. */
export const ConfigDraftSchema = z.object({
  goal: z.string().describe("What a win looks like for this program, one sentence. Empty if the playbook does not say."),
  win_label: z.string().describe("The dashboard name for the win, 2 to 5 words, for example Discovery meeting booked."),
  audience: z.string().describe("Titles and kinds of company we write to."),
  disqualifiers: z.string().describe("What rules an account out."),
  plays: z.array(z.object({
    code: z.string().describe("P1, P2, P3 in order."),
    name: z.string(), short: z.string().describe("One or two words."),
    pitch: z.string().describe("What we offer on this play, one or two sentences."),
    outcome: z.string().describe("What the buyer gains, plain words."),
    proof: z.array(z.string()).describe("Facts stated in the playbook text only. Never invent."),
    personas: z.array(z.string()), avoid: z.array(z.string()),
    suggested: z.boolean().describe("True when this play is your suggestion, not stated in the playbook."),
  })),
  signals: z.array(z.object({
    id: z.string().describe("The play code, .S and a number, for example P1.S1. A signal that feeds several plays uses the first one's code."),
    name: z.string(), find: z.string().describe("Where a researcher finds it."),
    kind: z.enum(["Direct", "Context"]).describe("Direct: points straight at the need. Context: raises the odds."),
    feeds: z.array(z.string()).describe("Play codes it feeds."),
    fact: z.boolean().describe("True for a slow fact such as company size, which is never a trigger."),
    suggested: z.boolean(),
  })),
  assumptions: z.array(z.string()).describe("Things you filled in that the playbook did not say, one short line each, so the owner can check them."),
  questions: z.array(z.string()).describe("Things only the owner can answer, such as proof points or customer names."),
});
export type ConfigDraft = z.infer<typeof ConfigDraftSchema>;
