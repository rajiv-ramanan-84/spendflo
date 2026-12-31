import type { ProgramConfig } from "@/lib/playbook/config-model";

/** A complete configuration for a made-up contract manager program. */
export const GOOD: ProgramConfig = {
  goal: "A discovery meeting with a contract manager",
  winLabel: "Discovery meeting booked",
  audience: { who: "Contract managers and legal ops leads at manufacturers", disqualifiers: "Under 100 employees, no in-house legal team" },
  freshDays: 60, agingDays: 120,
  plays: [
    { code: "P1", name: "Contract intake", short: "Intake", pitch: "One place where every contract request lands and is tracked.", outcome: "Fewer lost requests", proof: ["Cut intake time in half at a pilot customer"], personas: ["Contract Manager"], avoid: ["guaranteed savings"] },
    { code: "P2", name: "Renewal tracking", short: "Renewals", pitch: "Never miss a notice window on an auto-renewing contract.", outcome: "No surprise renewals", proof: [], personas: ["Legal Ops"], avoid: [] },
  ],
  signals: [
    { id: "P1.S1", name: "Hiring a contract manager", find: "Job boards", kind: "Direct", feeds: ["P1"], fact: false },
    { id: "P1.S2", name: "New general counsel", find: "LinkedIn", kind: "Context", feeds: ["P1", "P2"], fact: false },
    { id: "P1.S10", name: "Legal team reorg", find: "News", kind: "Context", feeds: ["P1"], fact: false },
    { id: "P2.S1", name: "Renewal dispute in the news", find: "News", kind: "Direct", feeds: ["P2"], fact: false },
    { id: "P2.S2", name: "Employee count", find: "LinkedIn", kind: "Context", feeds: ["P2"], fact: true },
  ],
};
