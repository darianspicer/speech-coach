// Speech Coach v4.0 — Modular Company x Interview-Track Pack Loader & 3-Layer Freshness Engine
// Same-origin JSON packs only. Zero external network calls. Strict validation with fallback to general__product_sense.

export const DEFAULT_PACK_ID = "general__product_sense";
export const SUPPORTED_SCHEMA_MAJOR = 4;
export const DEFAULT_TTL_DAYS = 90;

export const INTERVIEW_TRACKS = [
  { id: "product_sense", display_name: "Product Sense" },
  { id: "analytical_execution", display_name: "Analytical Thinking & Execution" },
  { id: "ai_product_sense", display_name: "AI Product Sense + Live Build (framing)" },
  { id: "leadership_drive", display_name: "Leadership & Drive" },
  { id: "leadership_bar_raiser", display_name: "Leadership Principles & Bar-Raiser" },
  { id: "build_deep_dive", display_name: "\"What have you built?\" deep dive" },
  { id: "written_proposal_defense", display_name: "Written proposal + spoken defense" },
  { id: "platform_scale", display_name: "Platform / cloud scale trade-offs" },
  { id: "pe_saas_value", display_name: "PE-Backed SaaS · Value Creation" }
];

export const COMPANIES = [
  { id: "general", display_name: "General Senior–VP PM", family: "cross_family", defaultPackId: "general__product_sense", defaultTrackId: "product_sense" },
  { id: "meta", display_name: "Meta", family: "big_tech_cloud", defaultPackId: "meta__product_sense", defaultTrackId: "product_sense" },
  { id: "openai", display_name: "OpenAI", family: "frontier_ai_labs", defaultPackId: "openai__ai_product_sense", defaultTrackId: "ai_product_sense" },
  { id: "anthropic", display_name: "Anthropic", family: "frontier_ai_labs", defaultPackId: "anthropic__written_proposal_defense", defaultTrackId: "written_proposal_defense" },
  { id: "google", display_name: "Google", family: "big_tech_cloud", defaultPackId: "google__product_sense", defaultTrackId: "product_sense" },
  { id: "amazon_aws", display_name: "Amazon / AWS", family: "big_tech_cloud", defaultPackId: "amazon_aws__leadership_bar_raiser", defaultTrackId: "leadership_bar_raiser" }
];

export const FALLBACK_GENERAL_PACK = {
  "schema_version": "4.0",
  "pack_id": "general__product_sense",
  "pack_version": "1.0.0",
  "company": {
    "id": "general",
    "display_name": "General Senior–VP PM",
    "family": "cross_family",
    "disclaimer": "Public-Signal Rubric Proxy — independent prep calibrated to publicly discussed interview styles, not affiliated with or endorsed by any company. Not an official score."
  },
  "interview_track": {
    "id": "product_sense",
    "display_name": "Product Sense"
  },
  "status": "verified",
  "last_verified": "2026-12-19",
  "ttl_days": 90,
  "next_review_due": "2027-03-19",
  "verified_by": "Sage",
  "sources": [
    {
      "title": "IGotAnOffer Ex-FAANG PM Product Sense Rubric",
      "url": "https://igotanoffer.com/blogs/product-manager/product-design-interview",
      "published": "2026-10-05",
      "accessed": "2026-12-19"
    },
    {
      "title": "Aced Senior PM Interview Guide",
      "url": "https://www.aced.io/guides/pm",
      "published": "2026-12-16",
      "accessed": "2026-12-19"
    }
  ],
  "criteria": [
    {
      "id": "framing",
      "name": "Problem Framing & Strategic Why",
      "layer": "rubric_self_check",
      "weight": 0.25,
      "strong_signal": "Ties prompt to mission, market shift, and product goal before solutions",
      "ding_signal": "Jumps straight to features",
      "self_check": "Did I state the user goal and strategic why before naming features?",
      "evidence": {
        "status": "Verified",
        "source": "IGotAnOffer Oct 5, 2026; Aced Dec 16, 2026",
        "verified_on": "2026-12-19"
      }
    },
    {
      "id": "segmentation",
      "name": "User Segmentation & Prioritization",
      "layer": "rubric_self_check",
      "weight": 0.25,
      "strong_signal": "Behavioral segments; picks one with clear TAM and pain rationale",
      "ding_signal": "Generic personas with no commitment",
      "self_check": "Did I commit to one behavioral segment with a clear reason?",
      "evidence": {
        "status": "Verified",
        "source": "IGotAnOffer Oct 5, 2026; Aced Dec 16, 2026",
        "verified_on": "2026-12-19"
      }
    },
    {
      "id": "tradeoffs",
      "name": "Pain-to-MVP & Trade-Offs",
      "layer": "rubric_self_check",
      "weight": 0.3,
      "strong_signal": "Non-obvious pains, crisp MVP, named competitors, failure modes",
      "ding_signal": "Feature laundry list without trade-offs",
      "self_check": "Did I name what I would cut and one concrete failure mode?",
      "evidence": {
        "status": "Verified",
        "source": "IGotAnOffer Oct 5, 2026; Aced Dec 16, 2026",
        "verified_on": "2026-12-19"
      }
    },
    {
      "id": "presence",
      "name": "Structured Communication & Executive Presence",
      "layer": "acoustic_on_device",
      "weight": 0.2,
      "strong_signal": "Signposts, downward closes, 135–155 WPM, deliberate pauses",
      "ding_signal": "Uptalk, >170 WPM, trailing off at closes",
      "self_check": "Measured automatically on device (pace, closes, pauses, range).",
      "evidence": {
        "status": "Verified",
        "source": "Speech Coach on-device DSP",
        "verified_on": "2026-12-19"
      }
    }
  ],
  "prompts": [
    {
      "id": "gen-ps-001",
      "title": "Hardest Product Trade-Off",
      "text": "Walk me through the hardest product trade-off you owned and the P&L result.",
      "origin": "synthesized",
      "ip_check": "no scraped text",
      "close_target": "State the trade-off, the metric you protected, and the business outcome in one downward close."
    },
    {
      "id": "gen-ps-002",
      "title": "Pricing & Retention",
      "text": "How do you decide when to raise prices or repackage tiers without spiking churn?",
      "origin": "synthesized",
      "ip_check": "no scraped text",
      "close_target": "Commit to the value metric, the guardrail, and the rollback trigger."
    },
    {
      "id": "gen-ps-003",
      "title": "AI Production Readiness",
      "text": "How do you decide an AI feature is actually ready for enterprise production?",
      "origin": "synthesized",
      "ip_check": "no scraped text",
      "close_target": "Land on the offline eval bar, the failure mode you cap, and the launch gate."
    }
  ]
};

const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

function parseUtcMidnight(isoDateStr) {
  if (typeof isoDateStr !== "string" || !ISO_DATE_RE.test(isoDateStr)) return null;
  const [y, m, d] = isoDateStr.split("-").map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== m - 1 || dt.getUTCDate() !== d) return null;
  return dt.getTime();
}

function localTodayUtcMidnight(nowDate = new Date()) {
  return Date.UTC(nowDate.getFullYear(), nowDate.getMonth(), nowDate.getDate());
}

export function formatShortDate(isoDateStr) {
  const ts = parseUtcMidnight(isoDateStr);
  if (ts === null) return "Unknown";
  const dt = new Date(ts);
  const months = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
  return months[dt.getUTCMonth()] + " " + dt.getUTCDate() + ", " + dt.getUTCFullYear();
}

export function formatMonthDay(isoDateStr) {
  const ts = parseUtcMidnight(isoDateStr);
  if (ts === null) return "Unknown";
  const dt = new Date(ts);
  const months = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
  return months[dt.getUTCMonth()] + " " + dt.getUTCDate();
}

/**
 * Deterministic client-side TTL calculation:
 * age_days = floor((utcMidnight(today) - utcMidnight(last_verified)) / 86400000)
 */
export function computeAgeDays(lastVerified, nowDate = new Date()) {
  const verifiedMs = parseUtcMidnight(lastVerified);
  if (verifiedMs === null) return null;
  const todayMs = localTodayUtcMidnight(nowDate);
  return Math.floor((todayMs - verifiedMs) / 86400000);
}

/**
 * Formal 3-Layer Freshness Evaluation:
 * - Layer 1 (Pack date + 90-day TTL): age_days > ttl_days => aging (⚠ Aging (>90d) / Needs refresh); missing/malformed/future => unverified_date (Preview)
 * - Layer 2 (Criterion evidence): any criterion with evidence.status in ["Inferred", "Gap"] => forces preview (never verified)
 * - Layer 3 (Prompt IP check): keeps only origin === "synthesized" && ip_check === "no scraped text"
 */
export function computeFreshness(pack, nowDate = new Date()) {
  const ttlDays = typeof pack.ttl_days === "number" && pack.ttl_days > 0 ? pack.ttl_days : DEFAULT_TTL_DAYS;
  const ageDays = computeAgeDays(pack.last_verified, nowDate);
  const hasUnverifiedCriterion = Array.isArray(pack.criteria)
    ? pack.criteria.some((c) => {
        const st = c && c.evidence && c.evidence.status;
        return st !== "Verified";
      })
    : true;

  const isDateInvalidOrFuture = ageDays === null || ageDays < 0;
  const isAging = !isDateInvalidOrFuture && ageDays > ttlDays;

  let effectiveState = "verified";
  let badgeLabel = "";
  let rowMeta = "Verified · checked " + formatMonthDay(pack.last_verified);
  let verdictProvenance = "Public-Signal Rubric Proxy";

  if (isAging) {
    effectiveState = "aging";
    badgeLabel = "⚠ Aging (>" + ttlDays + "d)";
    rowMeta = "⚠ Aging (>" + ttlDays + "d) — refresh recommended";
    verdictProvenance = "Public-Signal Rubric Proxy · ⚠ Aging";
  } else if (isDateInvalidOrFuture) {
    effectiveState = "unverified_date";
    badgeLabel = "Preview";
    rowMeta = "Preview · Unverified date";
    verdictProvenance = "Public-Signal Rubric Proxy · Preview";
  } else if (pack.status !== "verified" || hasUnverifiedCriterion) {
    effectiveState = "preview";
    badgeLabel = "Preview";
    rowMeta = "Preview · checked " + formatMonthDay(pack.last_verified);
    verdictProvenance = "Public-Signal Rubric Proxy · Preview";
  } else if (pack.company && pack.company.id === "general") {
    rowMeta = "Default · Verified";
  }

  return {
    effectiveState,
    isVerified: effectiveState === "verified",
    isPreview: effectiveState === "preview" || effectiveState === "unverified_date",
    isAging,
    hasUnverifiedCriterion,
    ageDays,
    ttlDays,
    badgeLabel,
    rowMeta,
    verdictProvenance,
    footerLine: isDateInvalidOrFuture
      ? "Last verified unknown · refresh due after " + ttlDays + " days."
      : "Last verified " + formatShortDate(pack.last_verified) + " · refresh due after " + ttlDays + " days."
  };
}

/**
 * Strict runtime pack validator. Returns { ok: true, pack, freshness, droppedPrompts } or { ok: false, errors }.
 */
export function validatePack(raw, { expectedPackId = null, nowDate = new Date() } = {}) {
  const errors = [];
  if (!raw || typeof raw !== "object") {
    return { ok: false, errors: ["Pack payload is not an object"] };
  }
  const sv = String(raw.schema_version || "");
  const major = Number(sv.split(".")[0]);
  if (!Number.isFinite(major) || major !== SUPPORTED_SCHEMA_MAJOR) {
    errors.push("Unsupported schema_version: " + sv);
  }
  if (typeof raw.pack_id !== "string" || !raw.pack_id.trim()) {
    errors.push("Missing pack_id");
  } else if (expectedPackId && raw.pack_id !== expectedPackId) {
    errors.push("pack_id mismatch: expected " + expectedPackId + ", got " + raw.pack_id);
  }
  if (!raw.company || typeof raw.company.id !== "string" || typeof raw.company.display_name !== "string") {
    errors.push("Invalid company metadata");
  }
  if (!raw.interview_track || typeof raw.interview_track.id !== "string" || typeof raw.interview_track.display_name !== "string") {
    errors.push("Invalid interview_track metadata");
  }
  if (raw.status !== "verified" && raw.status !== "preview") {
    errors.push("Invalid status: " + raw.status);
  }
  if (!Array.isArray(raw.criteria) || raw.criteria.length === 0) {
    errors.push("Missing criteria array");
  }
  if (!Array.isArray(raw.prompts) || raw.prompts.length === 0) {
    errors.push("Missing prompts array");
  }

  // Layer 3 IP hygiene filter: keep only synthesized, non-scraped prompts
  const validPrompts = Array.isArray(raw.prompts)
    ? raw.prompts.filter(
        (p) =>
          p &&
          typeof p.id === "string" &&
          typeof p.text === "string" &&
          p.text.trim().length > 0 &&
          p.origin === "synthesized" &&
          p.ip_check === "no scraped text"
      )
    : [];
  const droppedPrompts = Array.isArray(raw.prompts) ? raw.prompts.length - validPrompts.length : 0;
  if (validPrompts.length === 0) {
    errors.push("No valid IP-clean synthesized prompts remain");
  }

  if (errors.length > 0) {
    return { ok: false, errors };
  }

  const normalized = {
    ...raw,
    ttl_days: typeof raw.ttl_days === "number" && raw.ttl_days > 0 ? raw.ttl_days : DEFAULT_TTL_DAYS,
    prompts: validPrompts
  };
  const freshness = computeFreshness(normalized, nowDate);
  // Enforce Layer 2: never expose effective status "verified" if freshness says preview/aging/unverified_date
  normalized.effective_status = freshness.effectiveState;

  return { ok: true, pack: normalized, freshness, droppedPrompts };
}

const packCache = new Map();

export function clearPackCache() {
  packCache.clear();
}

export async function loadManifest({ baseUrl = "./packs", fetchImpl = typeof fetch !== "undefined" ? fetch : null } = {}) {
  if (!fetchImpl) return null;
  try {
    const res = await fetchImpl(baseUrl + "/manifest.json", { cache: "no-cache" });
    if (!res.ok) return null;
    const data = await res.json();
    if (!data || !Array.isArray(data.packs)) return null;
    return data;
  } catch {
    return null;
  }
}

export async function loadPackById(
  packId = DEFAULT_PACK_ID,
  { baseUrl = "./packs", nowDate = new Date(), fetchImpl = typeof fetch !== "undefined" ? fetch : null, bypassCache = false } = {}
) {
  const id = typeof packId === "string" && packId.trim() ? packId.trim() : DEFAULT_PACK_ID;
  const cacheKey = id + "@" + localTodayUtcMidnight(nowDate);
  if (!bypassCache && packCache.has(cacheKey)) {
    return packCache.get(cacheKey);
  }

  let loaded = null;
  let errorReason = null;

  if (fetchImpl) {
    try {
      const res = await fetchImpl(baseUrl + "/" + encodeURIComponent(id) + ".json", { cache: "no-cache" });
      if (!res.ok) {
        errorReason = "HTTP " + res.status;
      } else {
        const json = await res.json();
        const check = validatePack(json, { expectedPackId: id, nowDate });
        if (check.ok) {
          loaded = { ...check, fallbackUsed: false, fallbackReason: null };
        } else {
          errorReason = check.errors.join("; ");
        }
      }
    } catch (err) {
      errorReason = err && err.message ? err.message : "Fetch failed";
    }
  } else {
    errorReason = "Fetch unavailable";
  }

  if (loaded) {
    packCache.set(cacheKey, loaded);
    return loaded;
  }

  // Clean fallback to bundled general__product_sense (never crashes)
  const fb = validatePack(FALLBACK_GENERAL_PACK, { expectedPackId: DEFAULT_PACK_ID, nowDate });
  const result = {
    ...fb,
    fallbackUsed: id !== DEFAULT_PACK_ID,
    fallbackReason: errorReason,
    requestedPackId: id
  };
  return result;
}

export function buildPillLabel(pack, freshness) {
  const track = pack.interview_track ? pack.interview_track.display_name : "Product Sense";
  const comp = pack.company ? pack.company.display_name : "General Senior–VP PM";
  const shortComp = comp === "General Senior–VP PM" ? "General" : comp;
  const shortTrack =
    track === "AI Product Sense + Live Build (framing)"
      ? "AI Product Sense"
      : track === "Leadership Principles & Bar-Raiser"
      ? "LP & Bar-Raiser"
      : track === "Written proposal + spoken defense"
      ? "Proposal Defense"
      : track;
  return shortTrack + " · " + shortComp + " (Proxy)";
}
