// Speech Coach v3 — 20-Passage Non-Repeating Warm-Up Bank + Weekly Benchmark + Weekday Drill Sets
// All passages: 75–90 words, 4–6 declarative sentences, executive CPO/board themes, zero banned terms.

export const COOLDOWN_DAYS = 14;
export const COOLDOWN_MS = COOLDOWN_DAYS * 24 * 60 * 60 * 1000;

export const WARMUP_PASSAGES = [
  {
    id: "wp-01",
    topic: "Portfolio Cut",
    paragraph:
      "We cut three stalled product bets last quarter, and moved twelve senior engineers directly onto core retention workflows. That single decision raised net revenue retention from ninety-six percent to one hundred four percent within six months. Boards do not reward busy roadmaps; they reward clear trade-offs backed by real margin proof. When a product line misses its payback gate twice, we stop funding hope immediately. Focus is not a slogan, it is where engineering headcount sits on Monday morning.",
    stressWords: ["cut", "retention", "margin", "stop", "Focus", "Monday"],
    downCloseSentences: [0, 1, 2, 3, 4]
  },
  {
    id: "wp-02",
    topic: "Pricing Power",
    paragraph:
      "Our enterprise software tier was underpriced by thirty percent for three straight years across North America. Sales teams kept offering heavy discounts because legacy packaging blurred the line between basic workflow tools and strict governance controls. We rebuilt three clean tiers anchored directly on active seat volume and compliance audit trails. Renewal pushback lasted four weeks, then average contract value climbed twenty-two percent. Strong pricing is a product discipline first, and a sales conversation second.",
    stressWords: ["underpriced", "governance", "rebuilt", "twenty-two", "product"],
    downCloseSentences: [0, 1, 2, 3, 4]
  },
  {
    id: "wp-03",
    topic: "Board QBR",
    paragraph:
      "Always start the quarterly board update with the operational miss, not the polished highlight reel. Last quarter, enterprise customer onboarding slipped fourteen full days because legacy data migration required manual engineering scripts. We assigned a dedicated tooling squad, cut customer setup time in half, and recovered four million dollars in delayed bookings. Directors trust executives who name the bottleneck in thirty seconds and show the exact fix. Candor buys room to operate; spin burns credibility fast.",
    stressWords: ["miss,", "fourteen", "half,", "Candor", "credibility"],
    downCloseSentences: [0, 1, 2, 3, 4]
  },
  {
    id: "wp-04",
    topic: "AI Eval Discipline",
    paragraph:
      "Every language model feature looks impressive inside a scripted demo, and breaks quickly under messy customer traffic. Before we shipped our contract summary workflow to paying accounts, we built a hundred-case test set packed with real edge files. Baseline accuracy started at sixty-eight percent, which sat nowhere near enterprise launch quality. Six weeks of prompt pruning and retrieval tuning pushed production reliability to ninety-four percent. Ship the evaluation harness first, then ship the customer interface.",
    stressWords: ["breaks", "messy", "sixty-eight", "ninety-four", "harness"],
    downCloseSentences: [0, 1, 2, 3, 4]
  },
  {
    id: "wp-05",
    topic: "Failed Bet Ownership",
    paragraph:
      "I backed a self-serve freemium tier two years ago, and it missed every single conversion target we set. Free usage looked healthy on paper, yet customer support tickets doubled while paid enterprise upgrades stayed completely flat. Instead of defending the original forecast, I owned the miss in front of the executive team and retired the tier inside sixty days. Strong product leaders never hide behind sunk cost. They read the numbers honestly, call the stop early, and redeploy capital.",
    stressWords: ["missed", "doubled", "owned", "retired", "stop"],
    downCloseSentences: [0, 1, 2, 3, 4]
  },
  {
    id: "wp-06",
    topic: "Gross Margin Guardrail",
    paragraph:
      "Model inference costs crept up twelve percent last quarter because our largest enterprise accounts ran unthrottled batch queries every night. Left unchecked, that usage pattern would have eroded software gross margin by four hundred basis points before year end. We added response caching, routed simple lookups to smaller models, and priced heavy compute as a dedicated add-on pack. Gross margin recovered inside one billing cycle without hurting customer adoption. Unit economics belong in the product spec, not an afterthought.",
    stressWords: ["twelve", "four", "caching,", "recovered", "economics"],
    downCloseSentences: [0, 1, 2, 3, 4]
  },
  {
    id: "wp-07",
    topic: "M&A Integration",
    paragraph:
      "Acquiring a fast-growing point solution is the easy part; merging two separate data models without breaking annual renewals is the real test. On day one, we locked a single identity layer and unified customer billing before touching any cosmetic interface details. Enterprise customers noticed faster cross-product reporting within ninety days, and product attach rates doubled across mid-market accounts. Integration fails when teams chase vanity rebrands early. It succeeds when shared data creates immediate buyer value.",
    stressWords: ["renewals", "identity", "doubled", "vanity", "value."],
    downCloseSentences: [0, 1, 2, 3, 4]
  },
  {
    id: "wp-08",
    topic: "Churn Root Cause",
    paragraph:
      "Customer exit interviews blamed missing reporting features, yet production usage logs told a much sharper story. Seventy percent of churned accounts never completed their first core workflow integration during week two of onboarding. Adding twenty more dashboard buttons would not have saved a single renewing logo. We redesigned onboarding around one verified customer outcome inside forty-eight hours, and ninety-day retention jumped eleven full points. Listen carefully to what customers say, then verify it against what they actually do.",
    stressWords: ["sharper", "Seventy", "single", "forty-eight", "verify"],
    downCloseSentences: [0, 1, 2, 3, 4]
  },
  {
    id: "wp-09",
    topic: "Regulated Compliance",
    paragraph:
      "In regulated enterprise verticals, strict privacy controls are not legal friction; they are the entry ticket to multi-year budgets. When school districts asked how student records stayed isolated, our engineering team published clear retention rules and explicit zero-training guarantees. Enterprise procurement cycles dropped from five months to seven weeks because security reviewers held concrete proof on day one. Institutional trust compounds slowly, and vanishes after one careless release. Build governance directly into the architecture from the first commit.",
    stressWords: ["ticket", "zero-training", "seven", "trust", "governance"],
    downCloseSentences: [0, 1, 2, 3, 4]
  },
  {
    id: "wp-10",
    topic: "Executive Alignment",
    paragraph:
      "Enterprise sales wanted custom reporting features for one large prospect, while engineering warned our core platform was already strained. Instead of letting the debate drag across three executive meetings, I put the revenue math beside the ongoing maintenance cost on one page. The deal demanded nine months of bespoke engineering work with zero reuse across other accounts. Both leaders aligned in twenty minutes to walk away cleanly. Clear financial numbers settle internal arguments faster than loud opinions.",
    stressWords: ["strained.", "one", "zero", "walk", "numbers"],
    downCloseSentences: [0, 1, 2, 3, 4]
  },
  {
    id: "wp-11",
    topic: "Platform Migration",
    paragraph:
      "Rewriting a live enterprise platform from scratch almost always misses its deadline and stalls new expansion revenue. When our legacy reporting engine hit its scaling ceiling, we replaced one backend service per month behind stable customer endpoints. Enterprise clients watched query response speeds drop from nine seconds to under one second with zero planned downtime. Steady operational discipline beats dramatic heroics during major technical transitions. Keep shipping visible customer wins while you rebuild the foundation underneath.",
    stressWords: ["stalls", "one", "zero", "discipline", "foundation"],
    downCloseSentences: [0, 1, 2, 3, 4]
  },
  {
    id: "wp-12",
    topic: "100-Day Plan",
    paragraph:
      "During my first thirty days in a new product leadership seat, I never rewrite the roadmap; I audit ground reality. I sit on fifteen live customer calls, review the top ten churned accounts, and inspect where engineering hours actually go each sprint. By day sixty, the leadership team locks three measurable bets and explicitly names what we are stopping. By day ninety, the first revenue win ships to production. Listening fast earns the right to decide firmly.",
    stressWords: ["reality.", "fifteen", "three", "stopping.", "firmly."],
    downCloseSentences: [0, 1, 2, 3, 4]
  },
  {
    id: "wp-13",
    topic: "Design System ROI",
    paragraph:
      "A mature design system is not an art project; it is a measurable engineering velocity and product quality multiplier. Before we standardized core interface components, four separate product squads rebuilt the exact same table and filter controls with four different bugs. Six months after adopting shared design tokens and automated accessibility checks, front-end rework fell forty percent and customer release defects dropped sharply. Visual consistency lowers cognitive load for buyers and frees engineers to solve harder workflow problems.",
    stressWords: ["velocity", "four", "forty", "consistency", "harder"],
    downCloseSentences: [0, 1, 2, 3]
  },
  {
    id: "wp-14",
    topic: "Build Buy Partner",
    paragraph:
      "Our product team needed real-time tax calculation across forty states before our European enterprise expansion could officially begin. Building that compliance engine in-house would have burned eight senior engineers for a full calendar year on undifferentiated back-office logic. We partnered with a proven API vendor, went live in six weeks, and kept our internal squads focused on core customer workflow differentiation. Own the exact capabilities buyers switch to you for, and rent everything else without ego.",
    stressWords: ["forty", "burned", "six", "Own", "rent"],
    downCloseSentences: [0, 1, 2, 3]
  },
  {
    id: "wp-15",
    topic: "Discovery Cadence",
    paragraph:
      "Quarterly customer research reports arrive far too late to change an active engineering sprint commitment. We shifted every product trio to weekly customer interviews tied directly to our highest enterprise retention risks. Within two months, product teams caught three flawed workflow assumptions before a single line of production code was ever written. Cheap weekly discovery kills expensive engineering rework long before it reaches the backlog. Stay close to verified buyer behavior every single week of the quarter.",
    stressWords: ["late", "weekly", "three", "Cheap", "behavior"],
    downCloseSentences: [0, 1, 2, 3, 4]
  },
  {
    id: "wp-16",
    topic: "Enterprise Expansion",
    paragraph:
      "Landing a small departmental pilot is straightforward; expanding across five global business units requires undeniable executive proof. We built an automated quarterly value brief showing hours saved and error rates cut across every active customer division. Internal champions brought that single sheet directly into annual renewal reviews with their finance directors. Multi-year expansion bookings grew thirty-four percent without adding a single new account manager. Make your customer's internal business case effortless to defend in front of finance.",
    stressWords: ["proof.", "single", "thirty-four", "effortless"],
    downCloseSentences: [0, 1, 2, 3, 4]
  },
  {
    id: "wp-17",
    topic: "Latency as Product",
    paragraph:
      "Busy enterprise users rarely file support tickets complaining about a two-second page delay; they simply stop opening the product. Our usage telemetry showed daily active engagement fell eighteen percent whenever search response times crossed eight hundred milliseconds. We dedicated one focused engineering sprint to database indexing and payload trimming, bringing median load time down to two hundred milliseconds. Weekly account engagement rebounded completely within ten days. Product speed is not visual polish; speed is core user trust.",
    stressWords: ["stop", "eighteen", "two", "speed", "trust."],
    downCloseSentences: [0, 1, 2, 3, 4]
  },
  {
    id: "wp-18",
    topic: "Saying No Cleanly",
    paragraph:
      "Weak product leaders say maybe when they really mean no, leaving internal stakeholders confused and frustrated for months. When our marketing team requested a standalone event microsite inside the core application, I declined in writing using clear quarterly criteria. Our committed goal was cutting enterprise onboarding friction, and the microsite served neither net retention nor gross margin. I offered a clean external landing page instead, and engineering stayed on schedule. Clear boundaries protect both delivery speed and executive relationships.",
    stressWords: ["maybe", "declined", "neither", "Clear", "boundaries"],
    downCloseSentences: [0, 1, 2, 3, 4]
  },
  {
    id: "wp-19",
    topic: "Metrics Tree Rigor",
    paragraph:
      "Surface vanity metrics make product teams feel busy while the underlying software business quietly stalls. Total trial sign-ups grew twenty percent last spring, yet weekly retained accounts barely moved because new teams stalled during initial data import. We replaced raw sign-ups with one strict north-star metric: accounts completing three verified workflows inside fourteen days. Every product squad suddenly knew which onboarding friction mattered most to revenue. Measure verified customer value delivered, not surface product activity.",
    stressWords: ["stalls.", "barely", "three", "value", "activity."],
    downCloseSentences: [0, 1, 2, 3, 4]
  },
  {
    id: "wp-20",
    topic: "Crisis Incident Comms",
    paragraph:
      "When a billing outage disrupted thirty enterprise customer accounts on a Tuesday morning, executive silence was our biggest reputational risk. Within twenty minutes, I sent affected leaders a plain status note stating what broke, who was impacted, and when the next update would arrive. Engineering isolated the faulty release in forty minutes, and we credited every affected invoice automatically. Not a single enterprise customer escalated to churn. Calm facts under operational pressure build lasting executive trust.",
    stressWords: ["silence", "twenty", "forty", "single", "Calm"],
    downCloseSentences: [0, 1, 2, 3, 4]
  }
];

// Fixed Weekly Benchmark Passage — NEVER mixed into daily Warm-Up rotation.
// Tracked on its own longitudinal trend line in Scorecard (Sage Research §5).
export const WEEKLY_BENCHMARK_PASSAGE = {
  id: "bench-weekly-01",
  topic: "Weekly Benchmark",
  isBenchmark: true,
  paragraph:
    "Strong executive communication starts with one clear decision in the opening sentence. When leaders bury the verdict under three minutes of background, busy rooms lose the thread before the evidence arrives. State the call first, name the two numbers that prove it, and explain the main risk you are watching. Pause cleanly at every period, hold your voice steady through the final syllable, and let the room absorb the point. Clarity is a leadership discipline practiced out loud.",
  stressWords: ["one", "verdict", "first,", "steady", "Clarity"],
  downCloseSentences: [0, 1, 2, 3, 4]
};

/**
 * Selects a fresh Warm-Up passage from WARMUP_PASSAGES enforcing a 14-day no-repeat cooldown.
 * Always excludes `excludeIds` (e.g., current/previous passage ID) so immediate retakes
 * NEVER repeat the passage just read.
 *
 * @param {Array<{passageId: string, usedAtMs: number}>} history
 * @param {number} [nowMs=Date.now()]
 * @param {string[]|Set<string>} [excludeIds=[]]
 * @param {() => number} [rng=Math.random]
 * @returns {object} passage object from WARMUP_PASSAGES
 */
export function selectNextPassage(history = [], nowMs = Date.now(), excludeIds = [], rng = Math.random) {
  const excluded = new Set(Array.isArray(excludeIds) ? excludeIds : Array.from(excludeIds || []));
  const cutoff = nowMs - COOLDOWN_MS;

  const lastUsed = new Map();
  for (const entry of history || []) {
    if (!entry || !entry.passageId) continue;
    const ts = Number(entry.usedAtMs) || 0;
    const prev = lastUsed.get(entry.passageId) || 0;
    if (ts > prev) lastUsed.set(entry.passageId, ts);
  }

  const eligible = WARMUP_PASSAGES.filter((p) => {
    if (excluded.has(p.id)) return false;
    const ts = lastUsed.get(p.id);
    return !ts || ts < cutoff;
  });

  if (eligible.length > 0) {
    const idx = Math.floor(rng() * eligible.length);
    return eligible[Math.min(idx, eligible.length - 1)];
  }

  const fallbackPool = WARMUP_PASSAGES.filter((p) => !excluded.has(p.id));
  const pool = fallbackPool.length > 0 ? fallbackPool : WARMUP_PASSAGES;
  const sorted = [...pool].sort((a, b) => (lastUsed.get(a.id) || 0) - (lastUsed.get(b.id) || 0));
  return sorted[0];
}

export function getPassageById(id) {
  if (id === WEEKLY_BENCHMARK_PASSAGE.id) return WEEKLY_BENCHMARK_PASSAGE;
  return WARMUP_PASSAGES.find((p) => p.id === id) || WARMUP_PASSAGES[0];
}

// Weekday Drill sets (prompts & labels for Mode 2 Drill and Mode 3 Scorecard)
export const DRILLS = {
  mon: {
    key: "mon",
    label: "Monday — Executive Pause & Pace",
    shortLabel: "Mon",
    drillCategory: "Board & Strategy",
    paragraph: WARMUP_PASSAGES[0].paragraph,
    stressWords: WARMUP_PASSAGES[0].stressWords,
    downCloseSentences: WARMUP_PASSAGES[0].downCloseSentences,
    defaultPrompt: "Walk me through the hardest product trade-off you owned and the P&L result."
  },
  tue: {
    key: "tue",
    label: "Tuesday — Crisp Consonants",
    shortLabel: "Tue",
    drillCategory: "Pricing & Margin",
    paragraph: WARMUP_PASSAGES[1].paragraph,
    stressWords: WARMUP_PASSAGES[1].stressWords,
    downCloseSentences: WARMUP_PASSAGES[1].downCloseSentences,
    defaultPrompt: "How do you decide when to raise prices or repackage tiers without spiking churn?"
  },
  wed: {
    key: "wed",
    label: "Wednesday — Downward Authority",
    shortLabel: "Wed",
    drillCategory: "Executive Presence",
    paragraph: WARMUP_PASSAGES[2].paragraph,
    stressWords: WARMUP_PASSAGES[2].stressWords,
    downCloseSentences: WARMUP_PASSAGES[2].downCloseSentences,
    defaultPrompt: "Tell me about a time you delivered bad news to a board or CEO."
  },
  thu: {
    key: "thu",
    label: "Thursday — AI & Technical Depth",
    shortLabel: "Thu",
    drillCategory: "AI Product Leadership",
    paragraph: WARMUP_PASSAGES[3].paragraph,
    stressWords: WARMUP_PASSAGES[3].stressWords,
    downCloseSentences: WARMUP_PASSAGES[3].downCloseSentences,
    defaultPrompt: "How do you decide an AI feature is actually ready for enterprise production?"
  },
  fri: {
    key: "fri",
    label: "Friday — Ownership Under Pressure",
    shortLabel: "Fri",
    drillCategory: "Failed Bet & Judgment",
    paragraph: WARMUP_PASSAGES[4].paragraph,
    stressWords: WARMUP_PASSAGES[4].stressWords,
    downCloseSentences: WARMUP_PASSAGES[4].downCloseSentences,
    defaultPrompt: "Tell me about a failed bet and what you learned."
  }
};

export const RUBRIC_DIMENSIONS = [
  {
    key: "speed",
    name: "Pace & Pauses",
    targetNote: "125–150 WPM · clean beats",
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

// ==========================================================================
// v3.1 — Pure helpers (unit-testable in node)
// ==========================================================================

// Unhurried Auto-Start countdown: 3 (900ms) -> 2 (900ms) -> 1 (900ms) -> Speak (500ms settle) -> word 1.
export const COUNTDOWN_BEAT_MS = 900;
export const COUNTDOWN_SPEAK_MS = 500;
export const COUNTDOWN_STEPS = ["3", "2", "1", "Speak"];

function escapeHtmlLocal(str) {
  return String(str || "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

export const DROP_CUE_HTML =
  '<span class="cue-drop" role="img" aria-label="drop pitch and land low">↓</span>';

/**
 * Builds the teleprompter HTML for a passage.
 * Downward-close sentence endings: the final word AND its ↓ cue are wrapped together in
 * <span class="word-drop-group"> (white-space: nowrap) so the ↓ can never orphan-wrap
 * onto the start of the next line.
 */
export function buildPassageHtml(passage) {
  const words = String(passage.paragraph || "").split(/\s+/).filter(Boolean);
  const stressSet = new Set((passage.stressWords || []).map((s) => s.toLowerCase()));
  const downSentences = new Set(passage.downCloseSentences || []);
  let sentenceIdx = 0;
  const sentences = [];
  let cur = [];
  for (let idx = 0; idx < words.length; idx++) {
    const w = words[idx];
    const isStress = stressSet.has(w.toLowerCase());
    const cls = isStress ? "pacer-word cue-stress" : "pacer-word";
    const srSuffix = isStress ? '<span class="sr-only"> (stress)</span>' : "";
    const wordHtml = '<span class="' + cls + '" data-widx="' + idx + '">' + escapeHtmlLocal(w) + srSuffix + "</span>";
    if (/[.!?]["')\]]?$/.test(w)) {
      if (downSentences.has(sentenceIdx) && !w.endsWith("?")) {
        cur.push('<span class="word-drop-group">' + wordHtml + DROP_CUE_HTML + "</span>");
      } else {
        cur.push(wordHtml);
      }
      sentences.push('<span class="passage-sentence">' + cur.join(" ") + "</span>");
      cur = [];
      sentenceIdx++;
    } else if (/[,;:—]["')\]]?$/.test(w)) {
      cur.push(wordHtml + '<span class="cue-breath" aria-hidden="true">• •</span>');
    } else {
      cur.push(wordHtml);
    }
  }
  if (cur.length) {
    sentences.push('<span class="passage-sentence">' + cur.join(" ") + "</span>");
  }
  return sentences.join("");
}

/** Passage pill label, e.g. "Random · #7/20 · Strategy". */
export function passagePillLabel(passage, benchmarkMode) {
  if (benchmarkMode || (passage && passage.isBenchmark)) return "Weekly · Fixed Benchmark";
  const i = WARMUP_PASSAGES.findIndex((p) => passage && p.id === passage.id);
  const n = i >= 0 ? i + 1 : 1;
  const topic = passage && passage.topic ? " · " + passage.topic : "";
  return "Random · #" + n + "/" + WARMUP_PASSAGES.length + topic;
}

// ==========================================================================
// Speech Coach v4.1 — Phrase Echo + Lookahead Segmentation
// ==========================================================================

export const FLAGSHIP_PHRASE_CLIPS = {
  "wp-01": 5
};

/**
 * Natural 24-point declarative executive target contour in [-4, +4] semitones:
 * gentle rise on mid-phrase stress -> steady carry -> -2.5st downward close on final 20%.
 */
export function buildTargetContour(numPoints = 24) {
  const out = [];
  for (let i = 0; i < numPoints; i++) {
    const u = numPoints > 1 ? i / (numPoints - 1) : 0;
    let st;
    if (u < 0.22) {
      // Opening carry rising slightly toward stress
      st = 0.2 + (u / 0.22) * 0.9;
    } else if (u < 0.44) {
      // Gentle mid-phrase stress peak (~+1.6st)
      const p = (u - 0.22) / 0.22;
      st = 1.1 + Math.sin(p * Math.PI) * 0.65;
    } else if (u < 0.78) {
      // Steady executive carry gently tapering
      const p = (u - 0.44) / 0.34;
      st = 1.0 - p * 1.1;
    } else {
      // Clear downward close over final ~22% down to -2.5st
      const p = (u - 0.78) / 0.22;
      st = -0.1 - p * 2.4;
    }
    out.push(Number(Math.max(-4, Math.min(4, st)).toFixed(2)));
  }
  return out;
}

/**
 * Extracts the final two words of a phrase without trailing punctuation.
 */
export function extractLastTwoWords(sentence) {
  const clean = String(sentence || "")
    .replace(/[|┃↓•]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  if (!clean) return "";
  const words = clean
    .split(" ")
    .map((w) => w.replace(/^[^A-Za-z0-9'-]+|[^A-Za-z0-9'-]+$/g, ""))
    .filter(Boolean);
  if (words.length <= 2) return words.join(" ");
  return words.slice(-2).join(" ");
}

const CLAUSE_JOINERS = new Set([
  "and", "or", "but", "yet", "so", "because", "before", "while",
  "then", "that", "which", "when", "without", "directly", "within", "across"
]);

/**
 * Breaks a single plain-text sentence into 2-4 natural breath lines
 * at commas, semicolons, or clause joins, targeting <= 34 chars/line.
 */
export function breakPhraseIntoLines(sentence, maxChars = 34) {
  const clean = String(sentence || "")
    .replace(/[|┃↓•]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  if (!clean) return [];
  if (clean.length <= maxChars) return [clean];

  // First split at strong punctuation (commas, semicolons, em-dashes) keeping punctuation attached
  const rawClauses = clean.split(/(?<=[,;—])\s+/).filter(Boolean);
  const lines = [];

  for (const clause of rawClauses) {
    if (clause.length <= maxChars) {
      lines.push(clause);
      continue;
    }
    const words = clause.split(" ");
    let cur = "";
    for (let i = 0; i < words.length; i++) {
      const w = words[i];
      const candidate = cur ? cur + " " + w : w;
      const isJoiner = cur.length >= 16 && CLAUSE_JOINERS.has(w.toLowerCase()) && (words.length - i) >= 2;
      if (cur && (candidate.length > maxChars || isJoiner)) {
        lines.push(cur);
        cur = w;
      } else {
        cur = candidate;
      }
    }
    if (cur) lines.push(cur);
  }

  // Merge tiny trailing 1-word orphan if merged line stays <= maxChars + 6
  if (lines.length >= 2) {
    const last = lines[lines.length - 1];
    const prev = lines[lines.length - 2];
    if (last.split(" ").length === 1 && (prev.length + 1 + last.length) <= maxChars + 6) {
      lines[lines.length - 2] = prev + " " + last;
      lines.pop();
    }
  }

  // Cap to at most 4 lines so 23px card always fits 390x600+34px with spare buffer
  while (lines.length > 4) {
    let bestIdx = 0;
    let bestLen = Infinity;
    for (let i = 0; i < lines.length - 1; i++) {
      const combined = lines[i].length + 1 + lines[i + 1].length;
      if (combined < bestLen) {
        bestLen = combined;
        bestIdx = i;
      }
    }
    lines.splice(bestIdx, 2, lines[bestIdx] + " " + lines[bestIdx + 1]);
  }

  return lines;
}

/**
 * Segments any WARMUP_PASSAGES entry into plain-text Phrase Echo cards (4-5 per passage).
 * Zero inline | / ↓ / • • symbols. Attaches pre-rendered .m4a URL for flagship passages.
 */
export function segmentPassageToPhrases(passage) {
  if (!passage || !passage.paragraph) return [];
  const raw = String(passage.paragraph)
    .replace(/[|┃↓•]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  const sentences = raw.match(/[^.!?]+[.!?]+(?:["')\]]+)?|[^.!?]+$/g) || [raw];
  const flagshipCount = FLAGSHIP_PHRASE_CLIPS[passage.id] || 0;
  const targetContour = buildTargetContour(24);

  return sentences
    .map((s) => s.trim())
    .filter(Boolean)
    .map((text, index) => ({
      index,
      text,
      lines: breakPhraseIntoLines(text, 34),
      lastTwoWords: extractLastTwoWords(text),
      modelAudioUrl: index < flagshipCount ? `./audio/phrases/${passage.id}-p${index}.m4a?v=4.2.2` : null,
      targetContour: [...targetContour]
    }));
}
