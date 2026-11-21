import type { Codebook } from "../../domain/codebook/types";

export const demoCodebook = {
  id: "remote-work-wellbeing",
  name: "Remote Work Wellbeing",
  question: "What has most affected your wellbeing while working remotely in the past 3 months?",
  language: "en",
  version: 0,
  primaryRule: "Choose the largest stated effect on wellbeing. If equal or unclear, code the first factor mentioned.",
  other: { definition: "No listed factor, off-topic, empty, or too vague to code." },
  codes: [
    {
      id: "WORKLOAD", label: "Workload",
      definition: "The volume, intensity or pace of the work itself affects wellbeing.",
      include: ["Too many tasks or tight deadlines", "Extra hours to finish the work"],
      exclude: [{ text: "The main problem is being expected to stay reachable after hours", seeCode: "BOUNDARIES" }],
      examples: [{ id: "cb-WORKLOAD-1", text: "There are more tickets than we can close, so I spend every week rushing." }],
    },
    {
      id: "BOUNDARIES", label: "Work–home boundaries",
      definition: "Work intrudes on personal time or space and makes it hard to switch off.",
      include: ["After-hours messages", "Difficulty mentally leaving work"],
      exclude: [
        { text: "Hours are long chiefly because of the amount of work", seeCode: "WORKLOAD" },
        { text: "The main benefit is choosing when to work", seeCode: "FLEXIBILITY" },
      ],
      examples: [{ id: "cb-BOUNDARIES-1", text: "I find myself checking work messages during dinner, even on quiet weeks." }],
    },
    {
      id: "ISOLATION", label: "Isolation",
      definition: "Feeling lonely, disconnected or socially unsupported because of remote work.",
      include: ["Missing informal chats", "Lack of companionship"],
      exclude: [{ text: "The main impact comes from unclear information or meeting practices", seeCode: "MEETINGS_COMMS" }],
      examples: [{ id: "cb-ISOLATION-1", text: "Days can go by without a friendly conversation with anyone from the team." }],
    },
    {
      id: "MEETINGS_COMMS", label: "Meetings and communication",
      definition: "Meeting practices or the exchange of work information affect wellbeing.",
      include: ["Back-to-back video calls", "Unclear instructions or missing updates"],
      exclude: [{ text: "The main impact is loneliness or missing personal contact", seeCode: "ISOLATION" }],
      examples: [{ id: "cb-MEETINGS_COMMS-1", text: "Decisions happen in calls I'm missing and I have to chase down what changed." }],
    },
    {
      id: "FLEXIBILITY", label: "Flexibility",
      definition: "Control over when or where to work, or time regained from commuting, affects wellbeing.",
      include: ["Schedule autonomy", "No commute", "Freedom to work in different locations"],
      exclude: [{ text: "The issue is that work spills into time off", seeCode: "BOUNDARIES" }],
      examples: [{ id: "cb-FLEXIBILITY-1", text: "Without the morning commute I can take a walk and start the day calmer." }],
    },
    {
      id: "HOME_SETUP", label: "Home setup",
      definition: "The physical home workspace or equipment affects comfort or concentration.",
      include: ["Poor chair or cramped desk", "Noise, internet connection or equipment"],
      exclude: [{ text: "The main interruption comes from responsibility for another person's care", seeCode: "CAREGIVING" }],
      examples: [{ id: "cb-HOME_SETUP-1", text: "Working off the kitchen stool leaves my back aching by midday." }],
    },
    {
      id: "CAREGIVING", label: "Caregiving",
      definition: "Looking after a child, older relative or other dependent during work hours affects wellbeing.",
      include: ["Juggling childcare with meetings", "Interruptions to provide care"],
      exclude: [
        { text: "The main issue is an always-on work schedule unrelated to care", seeCode: "BOUNDARIES" },
        { text: "The main benefit is control of hours, with care mentioned only in passing", seeCode: "FLEXIBILITY" },
      ],
      examples: [{ id: "cb-CAREGIVING-1", text: "I spend much of my lunch helping my father and struggle to find a break." }],
    },
  ],
} satisfies Omit<Codebook, "hash">;
