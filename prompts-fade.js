// Speech Coach v4.2 — Fading Scaffold 6-Prompt Executive Library & Stability Delta Evaluator
// 100% browser-local ($0 COGS, zero network calls).

export const FADE_PROMPTS = [
  {
    id: "fade-ai-pricing",
    topic: "Pricing Shift",
    question: "Why are we shifting our AI features from flat seats to usage-based tiers now?",
    spine: [
      { label: "CALL", text: "Flat seats cap upside on heavy compute accounts." },
      { label: "PROOF", text: "Our top 15% of accounts drive 60% of inference cost." },
      { label: "PAYOFF", text: "Base seats stay simple while power users fund margin." }
    ],
    anchors: ["Seats", "Margin", "Upside"]
  },
  {
    id: "fade-kill-flagship",
    topic: "Portfolio Cut",
    question: "Why should we sunset a flagship module that two marquee customers still love?",
    spine: [
      { label: "CALL", text: "Maintaining it drains 25% of core engineering capacity." },
      { label: "PROOF", text: "Adoption fell to 4% while renewal impact stayed flat." },
      { label: "PAYOFF", text: "We migrate both accounts cleanly and ship faster." }
    ],
    anchors: ["Capacity", "Adoption", "Migrate"]
  },
  {
    id: "fade-roadmap-conflict",
    topic: "Exec Alignment",
    question: "Sales wants custom enterprise features, but Engineering says reliability comes first. Your call?",
    spine: [
      { label: "CALL", text: "Reliability wins the next two sprints, no exceptions." },
      { label: "PROOF", text: "Two outages cost more renewals than one custom deal." },
      { label: "PAYOFF", text: "Give Sales a dated Q2 slot backed by clean uptime." }
    ],
    anchors: ["Uptime", "Renewals", "Schedule"]
  },
  {
    id: "fade-nrr-drop",
    topic: "Board NRR",
    question: "Net retention dipped 4 points this quarter. What is the real root cause and fix?",
    spine: [
      { label: "CALL", text: "Mid-market contraction drove 80% of the dip." },
      { label: "PROOF", text: "Teams bought seats without finishing workflow setup." },
      { label: "PAYOFF", text: "We tie onboarding milestones to day-30 active teams." }
    ],
    anchors: ["Contraction", "Setup", "Day-30"]
  },
  {
    id: "fade-build-buy",
    topic: "Build vs. Buy",
    question: "Should we build analytics in-house or acquire a small vendor before Q3?",
    spine: [
      { label: "CALL", text: "Acquire for speed; building takes 14 months we lack." },
      { label: "PROOF", text: "Three finalists fit our stack with clean revenue lift." },
      { label: "PAYOFF", text: "Buy the core now and differentiate on workflow depth." }
    ],
    anchors: ["Speed", "Stack", "Workflow"]
  },
  {
    id: "fade-missed-launch",
    topic: "Missed Target",
    question: "We missed the Q1 launch date by three weeks. Why should the board trust the Q2 plan?",
    spine: [
      { label: "CALL", text: "I own the miss — we underestimated data migration risk." },
      { label: "PROOF", text: "Migration now runs automated checks on real tenant copies." },
      { label: "PAYOFF", text: "Q2 scope is cut 20% with weekly red-flag gates." }
    ],
    anchors: ["Own", "Automated", "Gates"]
  }
];

export const FADE_MIN_DURATION_SEC = 4.0;

/**
 * Summarize a single Fading Scaffold round capture (R1, R2, or R3).
 * Never fabricates numbers for unmeasurable, silent, clipped, or <4s takes.
 */
export function evaluateFadeRound(analysis, durationSec = null) {
  const dur = Number.isFinite(durationSec) ? durationSec : Number(analysis?.durationSec || 0);
  const measuredClauses = Number(analysis?.measuredClauses || 0);
  const rawDownward = analysis?.downwardCloses;
  const clauseCount = Number(analysis?.clauseCount || 0);
  const reliable = Boolean(analysis?.reliable) && dur >= FADE_MIN_DURATION_SEC && measuredClauses > 0;

  if (!reliable) {
    return {
      measurable: false,
      durationSec: Number(dur.toFixed(1)),
      downwardCloseRatio: null,
      measuredClauses,
      downwardCloses: 0,
      clauseCount,
      risingEndings: null,
      activeWpm: null,
      composedPauses: Number(analysis?.intentionalPauseCount || 0),
      steady: false,
      reason: dur < FADE_MIN_DURATION_SEC
        ? "short"
        : !analysis?.reliable
          ? (analysis?.guardReason || "unreliable")
          : "no-measured-clauses"
    };
  }

  const ratio = analysis.downwardCloseRatio;
  const risingEndings = Number(analysis.risingEndings || 0);
  const activeWpm = Number(analysis.activeWpm || 0);
  const composedPauses = Number(analysis.intentionalPauseCount || 0);
  const steady = ratio >= 0.8 && risingEndings === 0;

  return {
    measurable: true,
    durationSec: Number(dur.toFixed(1)),
    downwardCloseRatio: ratio,
    measuredClauses,
    downwardCloses: Number.isFinite(rawDownward) ? Number(rawDownward) : Math.max(0, Math.round(ratio * measuredClauses)),
    clauseCount,
    risingEndings,
    activeWpm,
    composedPauses,
    steady,
    reason: null
  };
}

/**
 * Compute State 4 (Fade Complete) R1 -> R2 -> R3 stability verdict & 1 actionable takeaway.
 * Exact thresholds from speech-coach-v42-ux-spec.md & speech-coach-v42-brief.md:
 *   - Held Steady:    R3 ratio >= 0.80 && R3 risingEndings === 0
 *   - Wobbled Cold:   R3 risingEndings >= 2 || (r1.ratio - r3.ratio >= 0.30)
 *   - Mixed Transfer: all other valid R3 results
 *   - Unmeasurable:   !r3.measurable
 */
export function evaluateFadeSession(r1, r2, r3) {
  if (!r3 || !r3.measurable || r3.downwardCloseRatio === null) {
    return {
      status: "unmeasurable",
      badgeText: "— Unmeasurable",
      badgeTone: "neutral",
      ratioDelta: null,
      takeaway: "Cold take was too quiet or short to measure — hold phone at arm's length and retry."
    };
  }

  const ratioDelta =
    r1 && r1.measurable && r1.downwardCloseRatio !== null
      ? Number((r3.downwardCloseRatio - r1.downwardCloseRatio).toFixed(2))
      : null;

  const r1Drop =
    r1 && r1.measurable && r1.downwardCloseRatio !== null
      ? r1.downwardCloseRatio - r3.downwardCloseRatio
      : 0;

  if (r3.downwardCloseRatio >= 0.8 && r3.risingEndings === 0) {
    return {
      status: "held",
      badgeText: "✓ Held Steady",
      badgeTone: "ok",
      ratioDelta,
      takeaway: "Your closes held steady with zero notes — ready for live Q&A."
    };
  }

  if (r3.risingEndings >= 2 || r1Drop >= 0.3) {
    const riseText =
      r3.risingEndings >= 2
        ? `Your last ${r3.risingEndings} endings rose when notes disappeared — pause a beat and drop your final word.`
        : "Your close control slipped when notes disappeared — pause a beat and drop your final word.";
    return {
      status: "wobbled",
      badgeText: "△ Wobbled Cold",
      badgeTone: "warn",
      ratioDelta,
      takeaway: riseText
    };
  }

  return {
    status: "mixed",
    badgeText: "· Mixed Transfer",
    badgeTone: "neutral",
    ratioDelta,
    takeaway: "Close control held mostly firm cold — pause half a beat before your closing line to lock it down."
  };
}
