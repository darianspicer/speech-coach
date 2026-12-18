// Speech Coach v2 — Mon–Fri Executive Drills, Intonation Cues, Prompts & Rubric
// Paragraph strings remain verbatim for exact script WPM & word count.

export const WEEKDAYS = ["mon", "tue", "wed", "thu", "fri"];

export const DRILLS = {
  mon: {
    id: "mon",
    label: "Monday",
    shortLabel: "Mon",
    theme: "Prioritization",
    drillCategory: "Mon · Story",
    paragraph:
      "Product strategy starts with a hard choice. Every team has more ideas than capacity, so prioritization decides what gets built and what waits. Good leaders say no out loud, name the tradeoff, and explain the cost. A roadmap is a set of bets, not a wish list. When the strategy is clear, design, engineering and go-to-market move in the same direction. When it isn't, every team optimizes for its own target. Clarity is the leader's first product.",
    stressWords: ["hard", "choice.", "prioritization", "no", "tradeoff,", "cost.", "bets,", "Clarity"],
    downCloseSentences: [0, 2, 3, 6],
    defaultPrompt: "Tell me about a time you made a hard prioritization call."
  },
  tue: {
    id: "tue",
    label: "Tuesday",
    shortLabel: "Tue",
    theme: "Product sense",
    drillCategory: "Tue · Product sense",
    paragraph:
      "Strong product sense begins with the customer, not the feature. Who has the problem, how often do they hit it, and what do they do today to get around it? Differentiation comes from solving that job better than the alternatives. So talk to users before you sketch a solution, and watch what they do rather than what they say. Then pick one sharp problem and solve it completely. Depth beats breadth when trust is on the line.",
    stressWords: ["customer,", "Differentiation", "better", "watch", "one", "sharp", "completely.", "Depth"],
    downCloseSentences: [0, 2, 4, 5],
    defaultPrompt: "Pick a product you know well. How would you improve it?"
  },
  wed: {
    id: "wed",
    label: "Wednesday",
    shortLabel: "Wed",
    theme: "Execution & metrics",
    drillCategory: "Wed · Execution",
    paragraph:
      "Execution is where strategy meets reality. Set one outcome, pick the metrics that prove it, and review progress every week. Architecture decisions shape speed later, so make them deliberately and write down the reason. When a launch slips, find the cause fast and tell stakeholders early. Surprises cost credibility. A leader who reports bad news plainly, with a recovery plan, earns more trust than one who reports only good news.",
    stressWords: ["reality.", "one", "outcome,", "metrics", "Architecture", "fast", "early.", "Surprises", "trust"],
    downCloseSentences: [0, 2, 4, 5],
    defaultPrompt: "Tell me about a launch that slipped. What did you do?"
  },
  thu: {
    id: "thu",
    label: "Thursday",
    shortLabel: "Thu",
    theme: "AI judgment",
    drillCategory: "Thu · AI judgment",
    paragraph:
      "AI products need a clear quality bar before launch. Build an evaluation set, include messy real-world inputs, and decide what \"good enough\" means. Latency matters too, because a slow answer feels broken to the user. Cost per request shapes the business model. Orchestration of models, data and human review should be designed, not improvised. And keep a person in the loop wherever a mistake would hurt the customer. Ship only what you can measure.",
    stressWords: ["quality", "bar", "evaluation", "Latency", "Cost", "Orchestration", "designed,", "measure."],
    downCloseSentences: [0, 3, 4, 6],
    defaultPrompt: "How do you decide an AI feature is good enough to ship?"
  },
  fri: {
    id: "fri",
    label: "Friday",
    shortLabel: "Fri",
    theme: "Failure & learning",
    drillCategory: "Fri · Failure story",
    paragraph:
      "Every product leader owns a failed bet. The strong ones name it, explain the signal they missed, and show what changed afterward. Accountability builds credibility with boards and teams alike. Sustainability matters here as well: a team that burns out cannot keep shipping, and a product that ignores cost cannot keep growing. So review decisions honestly, keep the pace realistic, and treat every miss as data. Then make the next call with better judgment.",
    stressWords: ["failed", "bet.", "name", "Accountability", "Sustainability", "honestly,", "data.", "judgment."],
    downCloseSentences: [0, 2, 4, 5],
    defaultPrompt: "Tell me about a failed bet and what you learned."
  }
};

export const RUBRIC_DIMENSIONS = [
  {
    key: "speed",
    name: "Pace & Pauses",
    targetNote: "135–155 WPM · clean 1s beats",
    autoSuggest: true
  },
  {
    key: "crispness",
    name: "Crispness",
    targetNote: "Clean word endings (t/d/k/p/s)",
    autoSuggest: false
  },
  {
    key: "energy",
    name: "Vocal Authority",
    targetNote: "Steady close · downward inflection",
    autoSuggest: false
  },
  {
    key: "phrasing",
    name: "Executive Phrasing",
    targetNote: "Direct · answer first · no filler",
    autoSuggest: false
  }
];

export const FILLER_PATTERNS = [
  { label: "um", regex: /\bum\b/gi },
  { label: "uh", regex: /\buh\b/gi },
  { label: "like", regex: /\blike\b/gi },
  { label: "kind of", regex: /\bkind of\b/gi },
  { label: "you know", regex: /\byou know\b/gi }
];

export const DATED_PHRASE_PATTERNS = [
  { label: "at the end of the day", regex: /\bat the end of the day\b/gi },
  { label: "what's important to understand is", regex: /\bwhat(?:'s| is) important to understand is\b/gi },
  { label: "utilize", regex: /\butiliz(?:e|es|ed|ing)\b/gi },
  { label: "synergy", regex: /\bsynerg(?:y|ies|istic)\b/gi },
  { label: "leveraging", regex: /\bleverag(?:e|es|ed|ing)\b/gi }
];

export function getTodayWeekday(date = new Date()) {
  const day = date.getDay();
  if (day === 0 || day === 6) {
    return { weekday: "fri", isWeekend: true };
  }
  const map = { 1: "mon", 2: "tue", 3: "wed", 4: "thu", 5: "fri" };
  return { weekday: map[day] || "mon", isWeekend: false };
}

export function countWords(text) {
  if (!text || typeof text !== "string") return 0;
  const tokens = text.trim().match(/[A-Za-z0-9'’-]+/g);
  return tokens ? tokens.length : 0;
}
