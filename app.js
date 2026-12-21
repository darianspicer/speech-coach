// Speech Coach v3 — 3-Zone 100dvh Teleprompter, Arm's-Length Cues, Executive Verdict, Auto-Stop & 20-Passage Rotation
// 100% browser-local ($0/mo, zero network calls).

import {
  DRILLS,
  WARMUP_PASSAGES,
  WEEKLY_BENCHMARK_PASSAGE,
  RUBRIC_DIMENSIONS,
  selectNextPassage,
  getTodayWeekday,
  countWords,
  buildPassageHtml,
  passagePillLabel,
  COUNTDOWN_BEAT_MS,
  COUNTDOWN_SPEAK_MS,
  segmentPassageToPhrases
} from "./drills.js?v=4.2.2";
import {
  analyzeAudio,
  analyzeTranscriptText,
  computeReadinessScore,
  AutoStopDetector,
  extractNormalizedContour,
  selectPhraseFix
} from "./dsp.js?v=4.2.2";
import { SpeechRecorder, encodeWavBlob, encodePcm16kWav, ClipPlayer, isSpeechRecognitionSupported } from "./recorder.js?v=4.2.2";
import {
  DEFAULT_PACK_ID,
  INTERVIEW_TRACKS,
  COMPANIES,
  FALLBACK_GENERAL_PACK,
  computeFreshness,
  loadManifest,
  loadPackById,
  buildPillLabel
} from "./packs.js?v=4.2.2";
import { store, loadPrefs, savePrefs, loadLastShownPassage, saveLastShownPassage, DEFAULT_PACER_WPM, PACER_WPM_OPTIONS } from "./storage.js?v=4.2.2";
import { FADE_PROMPTS, FADE_MIN_DURATION_SEC, evaluateFadeRound, evaluateFadeSession } from "./prompts-fade.js?v=4.2.2";

const $ = (id) => document.getElementById(id);
const todayKey = () => new Date().toISOString().slice(0, 10);

const state = {
  mode: "warmup",
  weekday: "mon",
  isWeekend: false,
  pacerWpm: 130,
  cuesOn: true,
  autoStop: true,
  transcriptOptIn: false,
  micGranted: false,
  micRationaleShown: false,
  timerOnlyMode: false,

  // Passage rotation & Weekly Benchmark
  passageHistory: [],
  benchmarkHistory: [],
  benchmarkMode: false,
  currentPassage: WARMUP_PASSAGES[0],
  warmupTakesToday: 0,

  // Daily completion checkmarks
  dailyProgress: {
    warmupDone: false,
    warmupScore: null,
    drillDone: false,
    bestDrillScore: null,
    scorecardDone: false
  },

  // Recording / Auto-stop state
  recording: false,
  activeSlot: null, // "warmup" | "take1" | "take2"
  recStartMs: 0,
  timerInterval: null,
  pacerRafId: null,
  activeWordIdx: -1,
  lastScrolledLineY: -1,
  countdownTimer: null,
  pacerIntervalId: null,
  lastShownPassageId: null,
  countdownActive: false,
  autoStopDetector: null,
  autoStopTriggered: false,
  finishingAnnounced: false,

  // v4.2 Warm-Up mode ("fade" default | "echo" | "full"), strictly inside #panel-warmup
  warmupMode: "fade",
  fade: {
    promptIndex: 0,
    round: 1, // 1 = 3-Beat Spine, 2 = 3 Anchors, 3 = Blank Cold Take
    view: "ready", // "ready" | "recording" | "transition" | "unmeasurable" | "complete"
    autoStop: true, // v4.2.2: ON by default (in-memory; 3.5s trailing silence; 1-tap toggle OFF)
    takes: [null, null, null], // [R1, R2, R3] -> { analysis, summary, wavBlob, clipKey }
    playingCold: false
  },
  echo: {
    phrases: [],
    index: 0,
    view: "ready", // "ready" | "recording" | "verdict" | "complete"
    takes: [],
    playingRole: null, // null | "ready-model" | "verdict-model" | "verdict-mine"
    sweepRafId: null,
    sweepStartMs: 0,
    sweepDurMs: 5000,
    speechUtterance: null,
    modelDurations: {},
    modelFailed: {}
  },

  // Verdict view flags (State D)
  warmupInVerdict: false,
  drillInVerdict: false,
  drillView: "ready", // ready | verdict | redo-ready | redo-result | compare

  // v4.0 Modular Company x Track Engine
  manifest: null,
  activePackId: DEFAULT_PACK_ID,
  activePack: FALLBACK_GENERAL_PACK,
  activeFreshness: computeFreshness(FALLBACK_GENERAL_PACK),
  activePromptIdx: 0,
  packFallbackNote: null,
  calibSheetOpen: false,
  calibTab: "track", // track | company
  calibDraftCompany: "general",
  calibDraftTrack: "product_sense",

  // v4.0 Annotated Waveform, 15s Close Redo, and Compact Compare
  selectedPinIdx: 0,
  closeRedoTake: null,
  closeRedoKept: false,
  redoTargetClause: null,
  redoTargetPin: null,
  redoCountdownSec: 15,
  compareMode: "close", // close | full
  compareSelected: "take2", // take1 | take2

  // Current session takes
  sessionId: "sess-" + Date.now(),
  warmupTake: null,
  take1: null,
  take2: null,
  customPrompts: {},

  // Scorecard self-ratings
  selfRatings: { speed: null, crispness: null, energy: null, phrasing: null },
  suggestionDismissed: false,

  // Persisted collections
  watchlist: [],
  sessions: [],
  undoTimer: null,
  objectUrls: [],
  activeAudio: null
};

const recorder = new SpeechRecorder({
  onFrame: handleLiveFrame,
  onInterrupted: handleRecordingInterrupted,
  onLiveDead: handleLiveDead
});

function cssVar(name) {
  return getComputedStyle(document.documentElement).getPropertyValue(name).trim();
}

function announce(msg) {
  const el = $("sr-live");
  if (el) el.textContent = msg;
}

function escapeHtml(str) {
  return String(str || "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function formatTime(sec) {
  const s = Math.max(0, Math.floor(sec));
  const m = Math.floor(s / 60);
  const r = s % 60;
  return m + ":" + String(r).padStart(2, "0");
}

function trackUrl(blob) {
  if (!blob) return "";
  const url = URL.createObjectURL(blob);
  state.objectUrls.push(url);
  return url;
}

function revokeTrackedUrls() {
  while (state.objectUrls.length) {
    const u = state.objectUrls.pop();
    try { URL.revokeObjectURL(u); } catch {}
  }
}

function stopActiveNativeAudio() {
  if (state.activeAudio) {
    try { state.activeAudio.pause(); } catch {}
    state.activeAudio = null;
  }
  document.querySelectorAll("audio").forEach((el) => {
    try { if (!el.paused) el.pause(); } catch {}
  });
}

const clipPlayer = new ClipPlayer({
  getAudioContext: () => recorder.audioCtx,
  onStopExternal: stopActiveNativeAudio,
  onStateChange: ({ playing, key }) => {
    document.querySelectorAll("[data-play-tag]").forEach((btn) => {
      const tag = btn.getAttribute("data-play-tag");
      const defaultLabel = btn.getAttribute("data-label") || "▶ Play";
      btn.textContent = playing && key === tag ? "■ Stop" : defaultLabel;
    });
  }
});

function stopActiveAudio() {
  stopEchoPlayback();
  if (state.fade && state.fade.playingCold) {
    state.fade.playingCold = false;
    updateFadeColdPlayBtn();
  }
  clipPlayer.stop();
  stopActiveNativeAudio();
}

function prefersReducedMotion() {
  return typeof window !== "undefined" &&
    window.matchMedia &&
    window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}

// ==========================================================================
// Syllable-weighted natural teleprompter pacing
// ==========================================================================
export function estimateSyllables(word) {
  const clean = String(word || "").toLowerCase().replace(/[^a-z]/g, "");
  if (!clean) return 1;
  if (clean.length <= 3) return 1;
  const trimmed = clean.replace(/(?:[^laeiouy]es|ed|[^laeiouy]e)$/, "").replace(/^y/, "");
  const groups = trimmed.match(/[aeiouy]{1,2}/g);
  return Math.max(1, groups ? groups.length : 1);
}

function getPacerTimeline() {
  const passage = state.currentPassage || WARMUP_PASSAGES[0];
  const words = passage.paragraph.split(/\s+/).filter(Boolean);
  const baseMsPerWord = 60000 / state.pacerWpm;

  // v4.0 calibrated pacing: keep inter-beat highlight aligned with selected WPM (no 156 WPM sprint)
  // while reserving balanced breathing time at sentence line-breaks and mid-sentence • • beats.
  const rawWeights = words.map((w) => {
    const syl = estimateSyllables(w);
    let weight = 0.72 + syl * 0.18;
    if (/[.!?]["')\]]?$/.test(w)) weight += 0.55;
    else if (/[;—:]["')\]]?$/.test(w)) weight += 0.22;
    else if (/[,]["')\]]?$/.test(w)) weight += 0.14;
    return weight;
  });

  const avgWeight = rawWeights.reduce((a, b) => a + b, 0) / Math.max(1, rawWeights.length);
  const scale = baseMsPerWord / Math.max(0.5, avgWeight);

  const starts = [];
  let cursor = 0;
  for (let i = 0; i < words.length; i++) {
    starts.push(cursor);
    cursor += rawWeights[i] * scale;
  }
  return { starts, totalMs: cursor, words };
}

// ==========================================================================
// Banners & Undo
// ==========================================================================
function clearBanner() {
  const slot = $("banner-slot");
  if (!slot) return;
  slot.innerHTML = "";
  slot.classList.add("hidden");
}

function showBanner(kind, text, actions = []) {
  const slot = $("banner-slot");
  if (!slot) return;
  slot.classList.remove("hidden");
  slot.innerHTML = "";
  const div = document.createElement("div");
  div.className = "banner banner-" + kind;
  const p = document.createElement("div");
  p.textContent = text;
  div.appendChild(p);
  if (actions.length) {
    const row = document.createElement("div");
    row.className = "action-row";
    for (const a of actions) {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = a.primary ? "btn-primary-sm" : "btn-secondary";
      btn.textContent = a.label;
      btn.addEventListener("click", a.onClick);
      row.appendChild(btn);
    }
    div.appendChild(row);
  }
  slot.appendChild(div);
  announce(text);
}

function showUndo(message, onUndo) {
  const slot = $("undo-slot");
  if (!slot) return;
  if (state.undoTimer) clearTimeout(state.undoTimer);
  slot.classList.remove("hidden");
  slot.innerHTML = "";
  const bar = document.createElement("div");
  bar.className = "undo-bar";
  const span = document.createElement("span");
  span.textContent = message;
  const btn = document.createElement("button");
  btn.type = "button";
  btn.className = "btn-secondary";
  btn.textContent = "Undo";
  btn.addEventListener("click", async () => {
    clearTimeout(state.undoTimer);
    slot.classList.add("hidden");
    slot.innerHTML = "";
    await onUndo();
  });
  bar.appendChild(span);
  bar.appendChild(btn);
  slot.appendChild(bar);
  state.undoTimer = setTimeout(() => {
    slot.classList.add("hidden");
    slot.innerHTML = "";
  }, 5000);
}

function placeStatusSlots() {
  const banner = $("banner-slot");
  const undo = $("undo-slot");
  if (!banner || !undo) return;
  const target =
    state.mode === "warmup"
      ? document.querySelector("#warmup-stage .teleprompter-inner")
      : state.mode === "drill"
        ? document.querySelector("#drill-stage .teleprompter-inner")
        : document.querySelector("#panel-scorecard .scorecard-inner");
  if (target && banner.parentNode !== target) {
    target.appendChild(banner);
    target.appendChild(undo);
  }
}

function updatePrivacyCaption() {
  const chk = $("toggle-transcript");
  const lbl = $("transcript-toggle-label");
  const disclosure = $("transcript-disclosure");
  const footer = $("privacy-footer");
  const supported = isSpeechRecognitionSupported();

  if (!supported && chk) {
    chk.checked = false;
    chk.disabled = true;
    state.transcriptOptIn = false;
    if (lbl) lbl.textContent = "Live transcript isn't available in this browser.";
    if (disclosure) disclosure.classList.add("hidden");
    if (footer) footer.textContent = "On-device audio only. Nothing uploaded.";
    return;
  }

  if (disclosure) disclosure.classList.toggle("hidden", !state.transcriptOptIn);
  if (footer) {
    footer.textContent = state.transcriptOptIn
      ? "Audio stays on device. Browser transcript service active while recording."
      : "On-device audio. Nothing uploaded.";
  }
}

// ==========================================================================
// 3-Tab Mental Model & Completion Checkmarks
// ==========================================================================
function updateStepCheckmarks() {
  const p = state.dailyProgress;
  const map = [
    {
      id: "warmup",
      done: Boolean(p.warmupDone),
      base: "Step 1 of 3, Warm-Up, calibrate pace and landing, 2 minutes"
    },
    {
      id: "drill",
      done: Boolean(p.drillDone),
      base: "Step 2 of 3, Drill, practice Take 1 then Take 2"
    },
    {
      id: "scorecard",
      done: Boolean(p.scorecardDone),
      base: "Step 3 of 3, Scorecard, rate, log Watch List, track trend"
    }
  ];
  for (const item of map) {
    const chk = $("check-" + item.id);
    const tab = $("tab-" + item.id);
    if (chk) chk.classList.toggle("hidden", !item.done);
    if (tab) tab.setAttribute("aria-label", item.done ? item.base + ", done" : item.base);
  }
}

async function persistDailyProgress() {
  updateStepCheckmarks();
  await store.saveDailyProgress(todayKey(), state.dailyProgress).catch(() => {});
}

function setMode(mode) {
  if (state.recording) {
    showBanner("warn", "Stop recording before switching tabs.", [
      { label: "Dismiss", onClick: clearBanner }
    ]);
    return;
  }
  stopActiveAudio();
  state.mode = mode;
  savePrefs({ lastMode: mode });
  for (const m of ["warmup", "drill", "scorecard"]) {
    const tab = $("tab-" + m);
    const panel = $("panel-" + m);
    const active = m === mode;
    tab.setAttribute("aria-selected", active ? "true" : "false");
    panel.classList.toggle("hidden", !active);
  }
  placeStatusSlots();
  if (mode === "drill") renderDrillPromptHeader();
  if (mode === "scorecard") renderScorecard();
}

// ==========================================================================
// Warm-Up Passage & Arm's-Length Cues (Iris Spec #1)
// ==========================================================================
const DROP_ARROW_SVG =
  '<svg viewBox="0 0 18 18" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
  '<line x1="9" y1="3" x2="9" y2="14"></line>' +
  '<polyline points="4 10 9 15 14 10"></polyline>' +
  "</svg>";

function applyCuesClass() {
  const stage = $("warmup-stage");
  const btn = $("btn-cues");
  if (stage) stage.classList.toggle("cues-off", !state.cuesOn);
  if (btn) btn.setAttribute("aria-pressed", state.cuesOn ? "true" : "false");
}

function applyAutoStopButtons() {
  const b1 = $("btn-warmup-autostop");
  const b2 = $("btn-drill-autostop");
  const b3 = $("btn-echo-autostop");
  if (b1) b1.setAttribute("aria-pressed", state.autoStop ? "true" : "false");
  if (b2) b2.setAttribute("aria-pressed", state.autoStop ? "true" : "false");
  if (b3) b3.setAttribute("aria-pressed", state.autoStop ? "true" : "false");
}

function renderWarmupPassage() {
  const passage = state.benchmarkMode ? WEEKLY_BENCHMARK_PASSAGE : state.currentPassage;
  state.currentPassage = passage;

  const benchBtn = $("btn-benchmark-toggle");
  if (benchBtn) {
    benchBtn.setAttribute("aria-pressed", state.benchmarkMode ? "true" : "false");
    benchBtn.textContent = state.benchmarkMode ? "Weekly Benchmark: ON (tap for Random)" : "Weekly Benchmark passage";
  }
  const banner = $("benchmark-banner");
  if (banner) banner.classList.toggle("hidden", !state.benchmarkMode);
  const pill = $("passage-pill");
  if (pill) {
    pill.textContent = passagePillLabel(passage, state.benchmarkMode);
    pill.classList.toggle("is-benchmark", Boolean(state.benchmarkMode));
  }
  if (!state.benchmarkMode && passage && passage.id) {
    state.lastShownPassageId = passage.id;
    saveLastShownPassage(passage.id);
  }

  $("warmup-paragraph").innerHTML = buildPassageHtml(passage);
  $("warmup-paragraph").dataset.passageId = passage.id;
  state.activeWordIdx = -1;
  state.lastScrolledLineY = -1;
  const stage = $("warmup-stage");
  if (stage) stage.scrollTop = 0;
  applyCuesClass();
}

// Fresh randomized passage: 14-day cooldown + never the passage currently/just shown.
function pickFreshPassage(extraExclude = []) {
  const ex = new Set(extraExclude.filter(Boolean));
  if (state.currentPassage && !state.currentPassage.isBenchmark) ex.add(state.currentPassage.id);
  if (state.lastShownPassageId) ex.add(state.lastShownPassageId);
  return selectNextPassage(state.passageHistory, Date.now(), Array.from(ex));
}

function shufflePassage() {
  if (state.recording || state.countdownActive) return;
  stopEchoPlayback();
  state.benchmarkMode = false;
  state.currentPassage = pickFreshPassage();
  renderWarmupPassage();
  initEchoForCurrentPassage();
  if (state.warmupMode === "echo" || state.warmupInVerdict) setWarmupView("ready");
  announce("New random passage: " + passagePillLabel(state.currentPassage, false));
}

function renderCalibrationPill() {
  const pillLabel = $("calib-pill-label");
  const flagEl = $("calib-pill-flag");
  if (!pillLabel || !flagEl || !state.activePack) return;
  const fr = state.activeFreshness || computeFreshness(state.activePack);
  pillLabel.textContent = buildPillLabel(state.activePack, fr);
  flagEl.className = "calib-flag";
  if (fr.isAging) {
    flagEl.textContent = fr.badgeLabel;
    flagEl.classList.add("calib-flag-aging");
  } else if (fr.isPreview) {
    flagEl.textContent = fr.badgeLabel;
    flagEl.classList.add("calib-flag-preview");
  } else if (state.packFallbackNote) {
    flagEl.textContent = "Using General";
    flagEl.classList.add("calib-flag-preview");
  } else {
    flagEl.textContent = "";
    flagEl.classList.add("hidden");
  }
}

function getCurrentPackPrompt() {
  const prompts = (state.activePack && state.activePack.prompts) || [];
  if (!prompts.length) {
    const drill = DRILLS[state.weekday] || DRILLS.mon;
    return { id: "default", title: drill.drillCategory, text: drill.defaultPrompt };
  }
  const idx = state.activePromptIdx % prompts.length;
  return prompts[idx];
}

function renderDrillPromptHeader() {
  $("day-select").value = state.weekday;
  renderCalibrationPill();
  const prompt = getCurrentPackPrompt();
  const baseScore = state.dailyProgress.warmupScore;
  const baselineText = baseScore !== null
    ? "Warm-Up " + baseScore
    : "Warm-Up optional";
  const trackName = (state.activePack && state.activePack.interview_track && state.activePack.interview_track.display_name) || "Product Sense";
  $("drill-category").textContent = trackName + " · " + baselineText;

  const customKey = state.activePackId + ":" + prompt.id;
  const promptText = state.customPrompts[customKey] || prompt.text;
  $("drill-prompt-display").textContent = promptText;
  $("drill-prompt-input").value = promptText;
}

function renderDrillContent() {
  renderWarmupPassage();
  renderDrillPromptHeader();
}

// Strictly 1 active word at a time, driven by requestAnimationFrame (60fps), 0px horizontal reflow.
function setPacerWord(idx) {
  const container = $("warmup-paragraph");
  if (!container) return;
  const spans = container.querySelectorAll(".pacer-word");
  if (idx < 0) {
    spans.forEach((el) => el.classList.remove("is-active", "is-spoken"));
    state.activeWordIdx = -1;
    state.lastScrolledLineY = -1;
    return;
  }

  const clamped = Math.min(idx, spans.length - 1);
  if (clamped === state.activeWordIdx) return;

  for (let i = 0; i < spans.length; i++) {
    const el = spans[i];
    if (i < clamped) {
      el.classList.remove("is-active");
      el.classList.add("is-spoken");
    } else if (i === clamped) {
      el.classList.remove("is-spoken");
      el.classList.add("is-active");
    } else {
      el.classList.remove("is-active", "is-spoken");
    }
  }
  state.activeWordIdx = clamped;

  const stage = $("warmup-stage");
  const activeEl = spans[clamped];
  if (stage && activeEl) {
    // Position of the active word within the scrollable stage content.
    const stageRect = stage.getBoundingClientRect();
    const wordRect = activeEl.getBoundingClientRect();
    const lineTop = wordRect.top - stageRect.top + stage.scrollTop;
    const lineBottom = lineTop + wordRect.height;
    const viewH = stage.clientHeight;
    const gentleLine = stage.scrollTop + viewH * 0.45;
    let targetTop = stage.scrollTop;
    // v3.1 gentle follow: never scroll while the active word sits in the top 45% of the stage
    // (keeps lines 1-3 fully visible); afterwards keep the active word near the 45% line.
    if (lineBottom > gentleLine + 4) {
      targetTop = Math.max(0, lineBottom - viewH * 0.45 - wordRect.height * 0.5);
    }
    // Never let the active word fall below the visible area.
    if (lineBottom - targetTop > viewH - 8) targetTop = lineBottom - viewH + 8;
    targetTop = Math.max(0, Math.round(targetTop));
    if (Math.abs(stage.scrollTop - targetTop) > 6) {
      state.lastScrolledLineY = lineTop;
      stage.scrollTo({ top: targetTop, behavior: prefersReducedMotion() ? "auto" : "smooth" });
    }
  }
}

function stopPacerRaf() {
  if (state.pacerRafId) {
    cancelAnimationFrame(state.pacerRafId);
    state.pacerRafId = null;
  }
  if (state.pacerIntervalId) {
    clearInterval(state.pacerIntervalId);
    state.pacerIntervalId = null;
  }
}

function pacerIndexAt(timeline, elapsedMs) {
  let idx = 0;
  for (let i = 0; i < timeline.starts.length; i++) {
    if (elapsedMs >= timeline.starts[i]) idx = i;
    else break;
  }
  return idx;
}

function startPacerRaf() {
  stopPacerRaf();
  if (!PACER_WPM_OPTIONS.includes(state.pacerWpm)) state.pacerWpm = DEFAULT_PACER_WPM;
  const timeline = getPacerTimeline();
  const stage = $("warmup-stage");
  if (stage) stage.scrollTop = 0;
  setPacerWord(0);

  const step = () => {
    if (!state.recording || state.activeSlot !== "warmup") {
      stopPacerRaf();
      return;
    }
    const elapsedMs = performance.now() - state.recStartMs;
    try {
      setPacerWord(pacerIndexAt(timeline, elapsedMs));
    } catch (err) {
      // Never let a scroll/layout error kill the highlight loop.
    }
    state.pacerRafId = requestAnimationFrame(step);
  };
  state.pacerRafId = requestAnimationFrame(step);
  // Fallback clock: keeps the pacer advancing even if requestAnimationFrame is throttled/suspended.
  state.pacerIntervalId = setInterval(() => {
    if (!state.recording || state.activeSlot !== "warmup") return;
    try {
      setPacerWord(pacerIndexAt(timeline, performance.now() - state.recStartMs));
    } catch {}
  }, 100);
}

// ==========================================================================
// Live Level Meter & Trailing-Silence Auto-Stop
// ==========================================================================
function updateLevelMeter(id, db) {
  const el = $(id);
  if (!el) return;
  el.classList.remove("is-countdown");
  const pct = db <= -65 ? 0 : Math.max(4, Math.min(100, ((db + 60) / 48) * 100));
  el.style.width = pct.toFixed(1) + "%";
}

function updateCountdownTrack(id, progress) {
  const el = $(id);
  if (!el) return;
  el.classList.add("is-countdown");
  el.style.width = Math.max(0, Math.min(100, progress * 100)).toFixed(1) + "%";
}

function handleLiveFrame({ db, elapsedSec }) {
  if (!state.recording) return;
  const isFade = state.activeSlot === "fade";
  const isEcho = state.activeSlot === "echo";
  const isWarmup = state.activeSlot === "warmup" || isEcho || isFade;
  const fillId = isWarmup ? "warmup-level-fill" : "drill-level-fill";
  const statusEl = isFade
    ? $("fade-dock-status")
    : isEcho
      ? $("echo-dock-status")
      : isWarmup
        ? $("warmup-rec-status")
        : $("drill-status");

  if (isFade) {
    updateFadeVoiceDot(db);
  } else if (isEcho) {
    updateEchoVoiceDot(db);
    if (elapsedSec >= 18 && statusEl && !state.finishingAnnounced) {
      statusEl.textContent = "Long take · tap Stop when done";
    }
  }

  const autoStopActive = isFade ? state.fade.autoStop : state.autoStop;
  if (autoStopActive && state.autoStopDetector && !state.autoStopTriggered) {
    const res = state.autoStopDetector.update({ db, nowSec: elapsedSec });
    if (res.state === "stopped") {
      state.autoStopTriggered = true;
      updateCountdownTrack(fillId, 1);
      if (statusEl) {
        statusEl.classList.remove("is-finishing");
        statusEl.textContent = isFade ? "Checking…" : "Grading…";
      }
      finishRecording({ autoStopped: true });
      return;
    }
    if (res.state === "finishing") {
      updateCountdownTrack(fillId, res.progress);
      if (statusEl) {
        if (isFade) {
          statusEl.classList.add("is-finishing");
          statusEl.textContent = "Finishing · keep talking";
        } else {
          statusEl.textContent = "Finishing in " + res.remainingSec.toFixed(1) + "s · keep talking";
        }
      }
      if (!state.finishingAnnounced) {
        state.finishingAnnounced = true;
        announce("Finishing. Keep speaking to continue.");
      }
      return;
    }
    if (res.cancelled) {
      state.finishingAnnounced = false;
      if (statusEl) {
        statusEl.classList.remove("is-finishing");
        statusEl.textContent = isFade
          ? "Tap Done to stop"
          : isEcho
            ? (state.autoStop ? "Auto-stop 1.8s" : "Tap Stop when done")
            : isWarmup
              ? "Recording · auto-stop 1.8s"
              : (state.activeSlot === "take2" ? "Take 2" : "Take 1") + " · auto-stop 2.5s";
      }
    }
  }

  updateLevelMeter(fillId, db);
}

async function handleRecordingInterrupted() {
  if (!state.recording) return;
  await finishRecording({ interruptedNotice: true });
}

function handleLiveDead() {
  if (!state.recording) return;
  const isFade = state.activeSlot === "fade";
  const isEcho = state.activeSlot === "echo";
  const isWarmup = state.activeSlot === "warmup";
  const statusEl = isFade ? $("fade-dock-status") : isEcho ? $("echo-dock-status") : isWarmup ? $("warmup-rec-status") : $("drill-status");
  if (statusEl) {
    statusEl.textContent = "Recording · Tap Stop when done";
  }
  announce("Auto-stop unavailable on this mic stream. Tap Stop when done.");
}

// ==========================================================================
// Dock & Stage State Views (A Ready / B Recording / C Analyzing / D Verdict)
// ==========================================================================
function setWarmupView(view) {
  const panel = $("panel-warmup");
  const stage = $("warmup-stage");
  const isFadeMode = state.warmupMode === "fade";
  const isEchoMode = state.warmupMode === "echo";

  if (panel) {
    panel.classList.toggle("is-fade-mode", isFadeMode);
    panel.classList.toggle("is-echo-mode", isEchoMode);
  }

  if (isFadeMode) {
    state.warmupInVerdict = false;
    $("warmup-chrome").classList.remove("hidden");
    $("cue-key").classList.add("hidden");
    $("passage-bar").classList.add("hidden");
    $("benchmark-banner").classList.add("hidden");
    $("warmup-reading-wrap").classList.add("hidden");
    $("warmup-verdict").classList.add("hidden");
    $("warmup-full-dock").classList.add("hidden");
    $("warmup-echo-wrap").classList.add("hidden");
    $("warmup-echo-dock").classList.add("hidden");
    $("warmup-fade-wrap").classList.remove("hidden");
    $("warmup-fade-dock").classList.remove("hidden");
    const wCuesBtn = $("btn-warmup-cues-help");
    if (wCuesBtn) wCuesBtn.classList.add("hidden");
    renderFadeView();
    return;
  }

  $("warmup-fade-wrap").classList.add("hidden");
  $("warmup-fade-dock").classList.add("hidden");

  if (isEchoMode) {
    state.warmupInVerdict = false;
    $("warmup-chrome").classList.remove("hidden");
    $("cue-key").classList.add("hidden");
    $("passage-bar").classList.add("hidden");
    $("benchmark-banner").classList.add("hidden");
    $("warmup-reading-wrap").classList.add("hidden");
    $("warmup-verdict").classList.add("hidden");
    $("warmup-full-dock").classList.add("hidden");
    $("warmup-echo-wrap").classList.remove("hidden");
    $("warmup-echo-dock").classList.remove("hidden");
    const wCuesBtn = $("btn-warmup-cues-help");
    if (wCuesBtn) wCuesBtn.classList.remove("hidden");
    renderEchoView();
    return;
  }

  // Full Script mode (exact v4.0 Warm-Up)
  $("warmup-echo-wrap").classList.add("hidden");
  $("warmup-echo-dock").classList.add("hidden");
  $("warmup-full-dock").classList.remove("hidden");

  const isVerdict = view === "verdict";
  const isRec = view === "recording" || view === "analyzing";
  const isReady = !isVerdict && !isRec;
  state.warmupInVerdict = isVerdict;

  if (stage) {
    stage.classList.toggle("is-verdict", isVerdict);
    if (isVerdict) stage.scrollTop = 0;
  }

  $("warmup-chrome").classList.toggle("hidden", isVerdict);
  $("cue-key").classList.toggle("hidden", isVerdict);
  $("passage-bar").classList.toggle("hidden", isVerdict);
  $("benchmark-banner").classList.toggle("hidden", isVerdict || !state.benchmarkMode);
  $("warmup-reading-wrap").classList.toggle("hidden", isVerdict);
  $("warmup-verdict").classList.toggle("hidden", !isVerdict);

  const wCuesBtn = $("btn-warmup-cues-help");
  if (wCuesBtn) wCuesBtn.classList.toggle("hidden", !isReady);

  $("warmup-controls-ready").classList.toggle("hidden", isRec || isVerdict);
  $("warmup-controls-rec").classList.toggle("hidden", !isRec);
  $("warmup-controls-verdict").classList.toggle("hidden", !isVerdict);

  $("warmup-cta-single").classList.toggle("hidden", isVerdict);
  $("warmup-cta-pair").classList.toggle("hidden", !isVerdict);
}

function setDrillView(view) {
  stopActiveAudio();
  const stage = $("drill-stage");
  state.drillView = view;
  const isReady = view === "ready";
  const isPromptStage = view === "ready" || view === "recording";
  const isVerdict = view === "verdict";
  const isRedo = view === "redo-ready" || view === "redo-result";
  const isCompare = view === "compare";
  state.drillInVerdict = isVerdict;

  // Calibration bar & prompt stay visible on Ready & Recording ONLY; hidden on Verdict, Redo, Compare
  const calibBar = $("drill-calib-bar");
  if (calibBar) calibBar.classList.toggle("hidden", !isPromptStage);
  const calibPill = $("btn-calib-pill");
  if (calibPill) calibPill.setAttribute("aria-disabled", view === "recording" ? "true" : "false");

  const dCuesBtn = $("btn-drill-cues-help");
  if (dCuesBtn) dCuesBtn.classList.toggle("hidden", !isReady);

  if (stage) {
    stage.classList.toggle("is-verdict", !isPromptStage);
    stage.scrollTop = 0;
  }

  $("drill-prompt-wrap").classList.toggle("hidden", !isPromptStage);
  $("drill-verdict").classList.toggle("hidden", !isVerdict);
  $("drill-redo").classList.toggle("hidden", !isRedo);
  $("drill-compare").classList.toggle("hidden", !isCompare);

  // Default CTA visibility (overridden by verdict/redo/compare renderers as needed)
  $("drill-cta-single").classList.toggle("hidden", !(isPromptStage || view === "redo-ready"));
  $("drill-cta-pair").classList.toggle("hidden", !(view === "redo-result" || isCompare));
  $("drill-cta-trio").classList.add("hidden");
}

function startTimerLoop(slot) {
  if (state.timerInterval) clearInterval(state.timerInterval);
  const maxSec = slot === "fade" ? 60 : slot === "echo" ? 25 : slot === "warmup" ? 120 : slot === "closeRedo" ? 15 : 180;
  state.timerInterval = setInterval(() => {
    const elapsed = (performance.now() - state.recStartMs) / 1000;
    if (slot === "fade") {
      const tStr = formatTime(elapsed);
        if ($("fade-dock-timer")) $("fade-dock-timer").textContent = tStr;
    } else if (slot === "echo") {
      $("echo-dock-timer").textContent = formatTime(elapsed);
      if (elapsed >= 18) {
        $("echo-dock-status").textContent = "Long take · tap Stop when done";
      }
    } else if (slot === "warmup") {
      $("warmup-rec-timer").textContent = formatTime(elapsed);
      $("warmup-timer").textContent = formatTime(Math.max(0, maxSec - elapsed));
    } else if (slot === "closeRedo") {
      const left = Math.max(0, Math.ceil(maxSec - elapsed));
      state.redoCountdownSec = left;
      $("drill-timer").textContent = formatTime(elapsed);
      updateRedoCountdownRing(elapsed, maxSec);
    } else {
      $("drill-timer").textContent = formatTime(elapsed);
    }
    if (elapsed >= maxSec) {
      finishRecording({ autoStopped: true });
    }
  }, 150);
}

function updateCtaButtons() {
  const wBtn = $("btn-warmup-cta");
  const dBtn = $("btn-drill-cta");

  if (state.countdownActive) {
    wBtn.textContent = "Start Now";
    wBtn.classList.remove("is-recording");
    wBtn.disabled = false;
    return;
  }

  if (state.recording) {
    if (state.activeSlot === "warmup") {
      wBtn.textContent = "■ Stop";
      wBtn.classList.add("is-recording");
      wBtn.disabled = false;
      dBtn.disabled = true;
    } else {
      dBtn.textContent = "■ Stop";
      dBtn.classList.add("is-recording");
      dBtn.disabled = false;
      wBtn.disabled = true;
    }
  } else {
    wBtn.disabled = false;
    dBtn.disabled = false;
    wBtn.classList.remove("is-recording");
    dBtn.classList.remove("is-recording");
    wBtn.textContent = state.timerOnlyMode ? "Start (timer)" : "Start Warm-Up";
    if (!state.take1) {
      dBtn.textContent = state.timerOnlyMode ? "Start Take 1 (timer)" : "Record Take 1";
      $("drill-status").textContent = "Take 1 · unscripted rep";
    } else if (!state.take2) {
      dBtn.textContent = state.timerOnlyMode ? "Start Take 2 (timer)" : "Record Take 2";
      $("drill-status").textContent = "Take 2 · apply your fix";
    } else {
      dBtn.textContent = "Record Take 2 Again";
      $("drill-status").textContent = "Take 2 complete";
    }
  }
}

// ==========================================================================
// 3-2-1 Ready Countdown
// ==========================================================================
function hideCountdown() {
  if (state.countdownTimer) {
    clearTimeout(state.countdownTimer);
    state.countdownTimer = null;
  }
  state.countdownActive = false;
  const pill = $("warmup-countdown");
  if (pill) pill.classList.add("hidden");
}

function runReadyCountdown(slot, onDone) {
  hideCountdown();
  state.countdownActive = true;
  const pill = $("warmup-countdown");
  const num = $("warmup-countdown-num");
  const stage = $("warmup-stage");
  if (stage) stage.scrollTop = 0;

  // Unhurried: 3 (900ms) -> 2 (900ms) -> 1 (900ms) -> Speak (500ms) -> recording / word 1.
  const steps = ["3", "2", "1", "Speak"];
  let i = 0;
  const show = () => {
    if (num) {
      num.textContent = steps[i];
      num.classList.toggle("is-speak", steps[i] === "Speak");
    }
  };
  show();
  if (pill) pill.classList.remove("hidden");
  updateCtaButtons();
  announce("Get ready. 3");

  const advance = () => {
    i += 1;
    if (i < steps.length) {
      show();
      announce(steps[i]);
      state.countdownTimer = setTimeout(advance, steps[i] === "Speak" ? COUNTDOWN_SPEAK_MS : COUNTDOWN_BEAT_MS);
    } else {
      hideCountdown();
      onDone();
    }
  };
  state.countdownTimer = setTimeout(advance, COUNTDOWN_BEAT_MS);
}

async function cancelCountdown() {
  hideCountdown();
  if (recorder.isRecording) {
    await recorder.stop().catch(() => {});
  }
  state.recording = false;
  state.activeSlot = null;
  setWarmupView("ready");
  updateCtaButtons();
}

function markRecordingStarted(slot) {
  state.recording = true;
  state.activeSlot = slot;
  state.recStartMs = performance.now();
  state.autoStopTriggered = false;
  state.finishingAnnounced = false;

  if (slot === "fade") {
    state.autoStopDetector = new AutoStopDetector({
      mode: "fade",
      silenceTriggerSec: 3.5,
      countdownStartSec: 2.0,
      hardCapSec: 60
    });
    state.fade.view = "recording";
    setWarmupModeToggleDisabled(true);
    renderFadeView();
    if ($("fade-dock-timer")) $("fade-dock-timer").textContent = "0:00";
    announce("Recording round " + state.fade.round + " of 3");
  } else if (slot === "echo") {
    state.autoStopDetector = new AutoStopDetector({
      mode: "echo",
      expectedReadSec: 4.0,
      silenceTriggerSec: 1.8,
      hardCapSec: 25
    });
    state.echo.view = "recording";
    setWarmupModeToggleDisabled(true);
    renderEchoView();
    $("echo-dock-status").textContent = state.autoStop ? "Auto-stop 1.8s" : "Tap Stop when done";
    $("echo-dock-timer").textContent = "0:00";
    announce("Recording line " + (state.echo.index + 1));
  } else if (slot === "warmup") {
    const timeline = getPacerTimeline();
    const expectedReadSec = timeline.totalMs / 1000;
    state.autoStopDetector = new AutoStopDetector({ mode: "warmup", expectedReadSec });
    setWarmupView("recording");
    $("warmup-rec-status").textContent = state.autoStop
      ? "Recording · auto-stop 1.8s"
      : "Recording · tap Stop when done";
    $("warmup-rec-timer").textContent = "0:00";
    startPacerRaf();
  } else if (slot === "closeRedo") {
    state.autoStopDetector = new AutoStopDetector({ mode: "drill", silenceTriggerSec: 2.2, hardCapSec: 15 });
    state.redoCountdownSec = 15;
    renderRedoRecordingView();
    $("drill-status").textContent = state.autoStop
      ? "Close redo · auto-stop 2.2s"
      : "Close redo · tap Stop when done";
  } else {
    state.autoStopDetector = new AutoStopDetector({ mode: "drill" });
    setDrillView("recording");
    const label = slot === "take2" ? "Take 2" : "Take 1";
    $("drill-status").textContent = state.autoStop
      ? label + " · auto-stop 2.5s"
      : label + " · tap Stop when done";
  }

  startTimerLoop(slot);
  updateCtaButtons();
  announce("Recording started.");
}

async function beginRecording(slot) {
  clearBanner();
  stopActiveAudio();

  if (state.timerOnlyMode) {
    markRecordingStarted(slot);
    return;
  }

  if (!state.micGranted && !state.micRationaleShown) {
    state.micRationaleShown = true;
    showBanner("info", "Microphone stays on your device. Nothing is uploaded.");
  }

  recorder.unlockFromGesture();

  try {
    await recorder.start({ enableTranscript: state.transcriptOptIn });
    state.micGranted = true;
    clearBanner();

    if (slot === "warmup") {
      setWarmupView("ready");
      const stage = $("warmup-stage");
      if (stage) stage.scrollTop = 0;
      runReadyCountdown(slot, () => markRecordingStarted(slot));
    } else {
      markRecordingStarted(slot);
    }
  } catch (err) {
    hideCountdown();
    handleMicError(err);
  }
}

function handleMicError(err) {
  const name = err && err.name ? err.name : "";
  const code = err && err.code ? err.code : "";
  let msg = "Could not start the microphone.";
  if (code === "INSECURE_CONTEXT") {
    msg = "Microphone requires https or localhost.";
  } else if (name === "NotAllowedError" || name === "PermissionDeniedError") {
    msg = "Mic blocked. Allow Microphone in Safari Website Settings (AA icon) or Mac Privacy settings.";
  } else if (name === "NotFoundError" || name === "DevicesNotFoundError") {
    msg = "No microphone found. Check your audio input.";
  }
  showBanner("block", msg, [
    { label: "Try again", primary: true, onClick: () => clearBanner() },
    { label: "Use timer only", onClick: activateTimerOnly }
  ]);
}

function activateTimerOnly() {
  state.timerOnlyMode = true;
  clearBanner();
  showBanner("warn", "Timer-only mode active. Audio scoring is off.", [
    { label: "Retry mic", onClick: () => { state.timerOnlyMode = false; clearBanner(); updateCtaButtons(); } }
  ]);
  updateCtaButtons();
}

async function finishRecording({ interruptedNotice = false, autoStopped = false } = {}) {
  if (!state.recording) return;
  const slot = state.activeSlot;
  state.recording = false;
  state.activeSlot = null;
  state.autoStopDetector = null;
  if (state.timerInterval) clearInterval(state.timerInterval);
  stopPacerRaf();
  setPacerWord(-1);
  updateLevelMeter("warmup-level-fill", -96);
  updateLevelMeter("drill-level-fill", -96);
  updateEchoVoiceDot(-96);
  updateFadeVoiceDot(-96);
  setWarmupModeToggleDisabled(false);

  if (state.timerOnlyMode) {
    const dur = Number(((performance.now() - state.recStartMs) / 1000).toFixed(1));
    updateCtaButtons();
    if (slot === "fade") {
      state.fade.view = "ready";
      renderFadeView();
      showBanner("info", "Timer-only take (" + dur + "s) — no audio to measure.");
    } else if (slot === "echo") {
      state.echo.view = "ready";
      renderEchoView();
      showBanner("info", "Timer-only take (" + dur + "s) — no audio to grade.");
    } else if (slot === "warmup") {
      setWarmupView("ready");
      showBanner("info", "Timer-only take (" + dur + "s) — no audio to grade.", [
        { label: "2 Drill →", primary: true, onClick: () => { clearBanner(); setMode("drill"); } }
      ]);
    } else {
      showBanner("info", "Timer-only take (" + dur + "s) finished.");
    }
    return;
  }

  const raw = await recorder.stop();
  // recorder.stop() returns { pcm, durationMs, transcript }; normalize to the injectPcm shape.
  const capture = {
    ...raw,
    samples: raw.samples || raw.pcm || new Float32Array(0),
    durationSec: raw.durationSec != null ? raw.durationSec : (raw.durationMs || 0) / 1000,
    transcriptText: raw.transcriptText || raw.transcript || ""
  };
  await processCapturedAudio(slot, capture, { interruptedNotice, autoStopped });
  updateCtaButtons();
}

async function processCapturedAudio(slot, capture, { interruptedNotice = false, autoStopped = false } = {}) {
  if (slot === "fade") {
    await processFadeCapture(capture, { interruptedNotice, autoStopped });
    return;
  }
  if (slot === "echo") {
    await processEchoCapture(capture, { interruptedNotice, autoStopped });
    return;
  }
  const passage = state.currentPassage || WARMUP_PASSAGES[0];
  const isWarmup = slot === "warmup";
  const scriptWords = isWarmup ? countWords(passage.paragraph) : null;
  const transcriptText = capture.transcriptText || "";

  const likelyCompleted = isWarmup && capture.durationSec >= 15;
  const metrics = analyzeAudio(capture.samples, capture.sampleRate, {
    scriptWordCount: scriptWords,
    completedReadAloud: likelyCompleted,
    transcriptWordCount: transcriptText ? countWords(transcriptText) : null
  });

  const readiness = computeReadinessScore(metrics, { slot });
  const transcriptAnalysis = transcriptText
    ? analyzeTranscriptText(transcriptText, isWarmup ? passage.paragraph : "")
    : null;

  const wavBlob = encodePcm16kWav(capture.samples, capture.sampleRate) || capture.blob;
  const fr = state.activeFreshness || computeFreshness(state.activePack);
  const packSnapshot = state.activePack
    ? {
        pack_id: state.activePack.pack_id,
        company_name: state.activePack.company.display_name,
        track_name: state.activePack.interview_track.display_name,
        last_verified: state.activePack.last_verified,
        effective_state: fr.effectiveState
      }
    : null;

  const take = {
    id: "take-" + slot + "-" + Date.now(),
    sessionId: state.sessionId,
    slot,
    weekday: state.weekday,
    passageId: isWarmup ? passage.id : null,
    isBenchmark: isWarmup ? Boolean(state.benchmarkMode) : false,
    autoStopped: Boolean(autoStopped),
    createdAt: new Date().toISOString(),
    mimeType: capture.mimeType,
    bytes: capture.blob ? capture.blob.size : 0,
    blob: capture.blob,
    wavBlob,
    packSnapshot,
    clauses: metrics.clauses || [],
    closeRedoOf: slot === "closeRedo" && state.redoTargetClause ? { clauseId: state.redoTargetClause.id } : null,
    completedReadAloud: isWarmup,
    transcriptText,
    transcriptStatus: capture.transcriptStatus,
    transcriptAnalysis,
    metrics,
    readiness
  };
  if (wavBlob) {
    clipPlayer.preload(take.id, wavBlob).catch(() => {});
  }

  try {
    await store.saveTake(take);
  } catch {
    showBanner("warn", "Storage full — take scored in memory. Export JSON in Scorecard to free space.", [
      { label: "Export", primary: true, onClick: triggerExportJson }
    ]);
  }

  if (interruptedNotice) {
    showBanner("warn", "Paused in background. Partial take kept.", [
      { label: "Dismiss", onClick: clearBanner }
    ]);
  }

  updateLevelMeter("warmup-level-fill", -96);
  updateLevelMeter("drill-level-fill", -96);

  if (isWarmup) {
    state.warmupTake = take;
    state.warmupTakesToday += 1;

    if (state.benchmarkMode) {
      if (readiness.score !== null) {
        state.benchmarkHistory = await store.saveBenchmarkTake({
          id: take.id,
          date: todayKey(),
          createdAt: take.createdAt,
          score: readiness.score,
          wpm: metrics.displayWpm,
          verdictLabel: readiness.verdictLabel,
          durationSec: metrics.durationSec
        });
      }
    } else {
      state.passageHistory = await store.recordPassageUse(passage.id, Date.now());
    }

    if (readiness.score !== null) {
      state.dailyProgress.warmupDone = readiness.score >= 70;
      state.dailyProgress.warmupScore = readiness.score;
      await persistDailyProgress();
    }

    state.passageConsumed = true;
    renderWarmupVerdict();
  } else if (slot === "closeRedo") {
    state.closeRedoTake = take;
    renderRedoResultView();
  } else if (slot === "take1") {
    state.take1 = take;
    state.closeRedoTake = null;
    state.closeRedoKept = false;
    state.selectedPinIdx = 0;
    if (readiness.score !== null) {
      const prevBest = state.dailyProgress.bestDrillScore;
      state.dailyProgress.bestDrillScore = prevBest === null ? readiness.score : Math.max(prevBest, readiness.score);
      await persistDailyProgress();
    }
    renderDrillVerdict("take1");
  } else if (slot === "take2") {
    state.take2 = take;
    if (readiness.score !== null) {
      state.dailyProgress.drillDone = true;
      const prevBest = state.dailyProgress.bestDrillScore;
      state.dailyProgress.bestDrillScore = prevBest === null ? readiness.score : Math.max(prevBest, readiness.score);
      await persistDailyProgress();
    }
    renderDrillVerdict("take2");
  }

  if (readiness.score !== null) {
    announce("Score " + readiness.score + " of 100. " + readiness.verdictLabel + ". " + readiness.note);
  } else {
    announce("Unmeasurable. " + readiness.verdictLabel + ". " + readiness.note);
  }
}

// ==========================================================================
// Executive Verdict Card Renderer (Iris Spec #2 & §5)
// ==========================================================================
function badgeIconSvg(tone) {
  if (tone === "ok") {
    return '<svg width="16" height="16" viewBox="0 0 18 18" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="3.5 9.5 7.5 13.5 14.5 5.5"/></svg>';
  }
  if (tone === "warn") {
    return '<svg width="16" height="16" viewBox="0 0 18 18" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M9 3L16 15H2L9 3Z"/><line x1="9" y1="8" x2="9" y2="11"/><circle cx="9" cy="13.2" r="0.6" fill="currentColor"/></svg>';
  }
  return '<svg width="16" height="16" viewBox="0 0 18 18" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 9a5 5 0 1 1 1.5 3.6"/><polyline points="4 13 4 9 8 9"/></svg>';
}

function renderRawMetricsGrid(take) {
  const m = take.metrics;
  if (!m.reliable) {
    return '<p class="caption">' + escapeHtml(m.guardReason || "Not enough speech to measure.") + "</p>";
  }
  const paceVal = m.wpmSource.startsWith("≈") ? "≈ " + m.displayWpm + " WPM" : m.displayWpm + " WPM";
  const pitchLabel = m.monotone ? "Flat (" + m.pitchSpreadSt + " st)" : m.pitchSpreadSt + " st";
  const inflectionText =
    m.clauseCount > 0 ? m.risingEndings + "/" + m.clauseCount + " rose" + (m.uptalkCue ? " · uptalk" : "") : "—";
  const endEnergyText = m.endEnergyPctVsMedian + "% vs median" + (m.trailingOff ? " · trailing" : "");
  const c = take.readiness && take.readiness.components;
  const compLine = c
    ? '<p class="caption mono">Weights: Closes ' + c.closes.score + " (30%) · Pace " + c.pace.score + " (25%) · Pauses " + c.pauses.score + " (25%) · Range " + c.range.score + " (20%)</p>"
    : "";

  return (
    '<div class="metric-grid">' +
      '<div class="metric-box"><span class="metric-label">Pace</span><span class="metric-value">' + escapeHtml(paceVal) + '</span><span class="caption">' + escapeHtml(m.wpmSource) + "</span></div>" +
      '<div class="metric-box"><span class="metric-label">Pauses</span><span class="metric-value">' + m.pauseCount + " (" + m.intentionalPauseCount + ' beats)</span><span class="caption">' + (m.rushedStretch ? "Rushed >18s" : "Avg " + m.avgPauseSec + "s") + "</span></div>" +
      '<div class="metric-box"><span class="metric-label">Pitch</span><span class="metric-value">' + escapeHtml(pitchLabel) + '</span><span class="caption">' + escapeHtml(inflectionText) + "</span></div>" +
      '<div class="metric-box"><span class="metric-label">Close energy</span><span class="metric-value">' + escapeHtml(endEnergyText) + '</span><span class="caption">' + m.avgDropDb + " dB</span></div>" +
    "</div>" +
    compLine
  );
}

function renderVerdictMarkup({ take, kicker, deltaHtml = "", subline = "", extraDetailsHtml = "" }) {
  const r = take.readiness;
  const scoreDisplay = r.score !== null ? String(r.score) : "—";
  const provText = r.noisyWarning ? "Noisy room — approximate" : "Acoustic estimate";
  const provClass = r.noisyWarning ? "pill pill-warn" : "provenance-pill";

  const tileOrder = ["pace", "closes", "pauses", "range"];
  const tileLabel = { pace: "Pace", closes: "Closes", pauses: "Pauses", range: "Clarity" };
  const tilesHtml = tileOrder
    .map((k) => r.tiles.find((t) => t.key === k))
    .filter(Boolean)
    .map(
      (t) =>
        '<div class="verdict-tile verdict-tile-compact">' +
          '<div class="verdict-tile-head">' +
            '<span class="verdict-tile-label">' + escapeHtml(tileLabel[t.key] || t.label) + "</span>" +
            '<span class="tile-status tile-status-' + t.statusTone + '">' + escapeHtml(t.statusText) + "</span>" +
          "</div>" +
          '<span class="verdict-tile-copy">' + escapeHtml(t.copy) + "</span>" +
        "</div>"
    )
    .join("");

  const audioUrl = trackUrl(take.blob);
  const heroLabel = r.score !== null ? r.score + " / 100 · " + r.verdictLabel : "Unscored · " + r.verdictLabel;

  return (
    '<div class="verdict-top-row">' +
      '<span class="verdict-kicker">' + escapeHtml(kicker) + "</span>" +
      '<span class="' + provClass + '">' + escapeHtml(provText) + "</span>" +
    "</div>" +
    '<div class="verdict-hero verdict-hero-centered" role="group" aria-label="Overall Readiness Score: ' + escapeHtml(heroLabel) + '">' +
      '<span class="verdict-hero-caption">Overall Readiness</span>' +
      '<div class="verdict-score-line">' +
        '<span class="verdict-score-num">' + scoreDisplay + "</span>" +
        '<span class="verdict-score-denom">/ 100</span>' +
        '<span class="verdict-score-sep" aria-hidden="true">·</span>' +
        '<span class="verdict-badge verdict-badge-' + r.badgeTone + '">' +
          badgeIconSvg(r.badgeTone) +
          "<span>" + escapeHtml(r.verdictLabel) + "</span>" +
        "</span>" +
        deltaHtml +
      "</div>" +
    "</div>" +
    '<p class="verdict-note">' + escapeHtml(r.note) + "</p>" +
    (subline ? '<p class="verdict-subline">' + escapeHtml(subline) + "</p>" : "") +
    '<div class="verdict-tiles">' + tilesHtml + "</div>" +
    '<div class="verdict-actions">' +
      '<button class="btn-play-verdict" type="button" data-play-url="' + audioUrl + '">▶ Play</button>' +
      '<details class="details-disclosure">' +
        "<summary>Acoustic details</summary>" +
        '<div class="details-body">' +
          renderRawMetricsGrid(take) +
          extraDetailsHtml +
        "</div>" +
      "</details>" +
    "</div>"
  );
}

function bindVerdictPlayback(container) {
  const playBtn = container.querySelector(".btn-play-verdict");
  if (!playBtn) return;
  const url = playBtn.getAttribute("data-play-url");
  if (!url) {
    playBtn.disabled = true;
    return;
  }
  const audio = new Audio(url);
  audio.volume = 1.0;
  audio.playsInline = true;
  audio.setAttribute("playsinline", "");
  playBtn.addEventListener("click", () => {
    if (!audio.paused) {
      audio.pause();
      playBtn.textContent = "▶ Play";
      state.activeAudio = null;
      return;
    }
    stopActiveAudio();
    state.activeAudio = audio;
    audio.currentTime = 0;
    audio.play().catch(() => {});
    playBtn.textContent = "■ Pause";
  });
  audio.addEventListener("ended", () => {
    playBtn.textContent = "▶ Play";
    if (state.activeAudio === audio) state.activeAudio = null;
  });
}

function ensureZeroScrollVerdict(stageEl, verdictEl) {
  if (!stageEl || !verdictEl) return;
  verdictEl.style.gap = "";
  stageEl.style.paddingBottom = "";
  if (stageEl.scrollHeight > stageEl.clientHeight) {
    stageEl.style.paddingBottom = "0px";
    verdictEl.style.gap = "6px";
  }
}

function renderWarmupVerdict() {
  const take = state.warmupTake;
  if (!take) {
    setWarmupView("ready");
    return;
  }
  const r = take.readiness;
  const kicker = take.isBenchmark
    ? "Weekly Benchmark · Longitudinal baseline"
    : "Warm-Up · Calibration — sets your baseline for Drill";
  const subline = r.verdict === "unmeasurable" && r.guardReason ? r.guardReason : "";

  const el = $("warmup-verdict");
  el.innerHTML = renderVerdictMarkup({ take, kicker, subline });
  bindVerdictPlayback(el);

  setWarmupView("verdict");
  $("warmup-verdict-meta").textContent =
    (take.isBenchmark ? "Weekly Benchmark" : "Warm-Up") +
    " · take " + state.warmupTakesToday + " today" +
    (take.autoStopped ? " · auto-stopped" : "");
  $("warmup-verdict-dur").textContent = take.metrics.durationSec + "s";

  // Verdict-driven sticky dock CTAs (Iris §7.3)
  const leftBtn = $("btn-warmup-left");
  const rightBtn = $("btn-warmup-right");
  const isBoardReady = r.verdict === "board-ready";

  leftBtn.className = isBoardReady ? "btn-cta-secondary" : "btn-cta";
  leftBtn.textContent = "Retake (New Passage)";
  rightBtn.className = isBoardReady ? "btn-cta" : "btn-cta-secondary";
  rightBtn.textContent = "Next: 2 Drill";

  ensureZeroScrollVerdict($("warmup-stage"), el);
}

// ==========================================================================
// Speech Coach v4.0 — Annotated Waveform, 15s Close Redo, Compare & Sheet
// ==========================================================================

function formatMsClock(ms) {
  const s = Math.max(0, Math.round((ms || 0) / 1000));
  const m = Math.floor(s / 60);
  const r = s % 60;
  return m + ":" + String(r).padStart(2, "0");
}

function drawWaveformCanvas(canvas, waveformBins, pins = [], selectedPinIdx = 0, unreliable = false) {
  if (!canvas) return;
  const dpr = typeof window !== "undefined" ? Math.min(window.devicePixelRatio || 1, 2) : 1;
  const rect = canvas.getBoundingClientRect();
  const w = Math.max(240, Math.round(rect.width || 340));
  const h = Math.max(32, Math.round(rect.height || 60));
  canvas.width = w * dpr;
  canvas.height = h * dpr;
  const ctx = canvas.getContext("2d");
  if (!ctx) return;
  ctx.scale(dpr, dpr);

  const bgColor = cssVar("--sc-bg-canvas") || "";
  const barColor = cssVar("--sc-meter-trace") || "";
  const baseColor = cssVar("--sc-text-secondary") || "";
  const accentColor = cssVar("--sc-accent") || "";

  ctx.fillStyle = bgColor;
  ctx.fillRect(0, 0, w, h);

  const midY = Math.round(h / 2);
  ctx.strokeStyle = baseColor;
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(0, midY + 0.5);
  ctx.lineTo(w, midY + 0.5);
  ctx.stroke();

  if (unreliable || !waveformBins || !waveformBins.peaks || !waveformBins.peaks.length) {
    return;
  }

  const peaks = waveformBins.peaks;
  const maxPk = Math.max(0.08, ...peaks);
  const barCount = Math.min(90, Math.max(24, Math.floor(w / 4)));
  const step = peaks.length / barCount;
  const barW = Math.max(1.5, (w / barCount) * 0.58);

  ctx.fillStyle = barColor;
  for (let i = 0; i < barCount; i++) {
    const p0 = Math.floor(i * step);
    const p1 = Math.max(p0 + 1, Math.floor((i + 1) * step));
    let pk = 0;
    for (let j = p0; j < p1 && j < peaks.length; j++) {
      if (peaks[j] > pk) pk = peaks[j];
    }
    const norm = Math.min(1, pk / maxPk);
    const barH = Math.max(2, norm * (h - 10));
    const x = (i + 0.5) * (w / barCount) - barW / 2;
    ctx.fillRect(x, midY - barH / 2, barW, barH);
  }

  // Draw vertical pin ticks at exact timestamps
  const durMs = Math.max(1000, waveformBins.durationMs || 1000);
  pins.forEach((pin, idx) => {
    const frac = Math.max(0.02, Math.min(0.98, (pin.atMs || 0) / durMs));
    const x = Math.round(frac * w) + 0.5;
    const isSel = idx === selectedPinIdx;
    ctx.save();
    ctx.strokeStyle = isSel ? accentColor : baseColor;
    ctx.lineWidth = isSel ? 2 : 1.25;
    if (!isSel) ctx.setLineDash([3, 3]);
    ctx.beginPath();
    ctx.moveTo(x, 2);
    ctx.lineTo(x, h - 2);
    ctx.stroke();
    ctx.restore();
  });
}

function drawMiniWaveform(canvas, waveformBins, closeWindow = null, mode = "close") {
  if (!canvas || !waveformBins || !waveformBins.peaks || !waveformBins.peaks.length) return;
  const dpr = typeof window !== "undefined" ? Math.min(window.devicePixelRatio || 1, 2) : 1;
  const rect = canvas.getBoundingClientRect();
  const w = Math.max(100, Math.round(rect.width || 160));
  const h = Math.max(24, Math.round(rect.height || 32));
  canvas.width = w * dpr;
  canvas.height = h * dpr;
  const ctx = canvas.getContext("2d");
  if (!ctx) return;
  ctx.scale(dpr, dpr);

  let peaks = waveformBins.peaks;
  if (mode === "close" && closeWindow && waveformBins.binMs) {
    const i0 = Math.max(0, Math.floor((closeWindow.startMs || 0) / waveformBins.binMs));
    const i1 = Math.min(peaks.length, Math.ceil((closeWindow.endMs || waveformBins.durationMs) / waveformBins.binMs));
    if (i1 > i0 + 2) peaks = peaks.slice(i0, i1);
  }
  const maxPk = Math.max(0.08, ...peaks);
  const barCount = Math.min(48, Math.max(16, Math.floor(w / 3.5)));
  const step = peaks.length / barCount;
  const barW = Math.max(1.5, (w / barCount) * 0.55);
  const midY = h / 2;

  ctx.fillStyle = cssVar("--sc-meter-trace") || "";
  for (let i = 0; i < barCount; i++) {
    const p0 = Math.floor(i * step);
    const p1 = Math.max(p0 + 1, Math.floor((i + 1) * step));
    let pk = 0;
    for (let j = p0; j < p1 && j < peaks.length; j++) {
      if (peaks[j] > pk) pk = peaks[j];
    }
    const barH = Math.max(2, Math.min(1, pk / maxPk) * (h - 6));
    const x = (i + 0.5) * (w / barCount) - barW / 2;
    ctx.fillRect(x, midY - barH / 2, barW, barH);
  }
}

function buildClusteredPins(pins, durMs, cardWidthPx = 340) {
  if (!pins || !pins.length) return [];
  const safeDur = Math.max(1000, durMs || 1000);
  const minEdgePx = 22;
  const maxEdgePx = Math.max(minEdgePx + 10, cardWidthPx - 22);
  const clusters = [];

  for (let i = 0; i < pins.length; i++) {
    const pin = pins[i];
    const rawX = Math.max(minEdgePx, Math.min(maxEdgePx, ((pin.atMs || 0) / safeDur) * cardWidthPx));
    const last = clusters[clusters.length - 1];
    if (last && Math.abs(rawX - last.xPx) < 44) {
      last.indices.push(i);
    } else {
      clusters.push({ xPx: rawX, indices: [i], primaryPin: pin });
    }
  }
  return clusters;
}

function renderRubricSelfCheckHtml() {
  const criteria = (state.activePack && state.activePack.criteria) || [];
  const fr = state.activeFreshness || computeFreshness(state.activePack);
  const checks = criteria.filter((c) => c.layer === "rubric_self_check");
  if (!checks.length) return "";
  const previewNote = fr.isPreview
    ? '<p class="caption"><strong>Rubric in verification</strong> · ' + escapeHtml(state.activePack.company.disclaimer) + "</p>"
    : '<p class="caption">' + escapeHtml(state.activePack.company.disclaimer) + "</p>";
  const items = checks
    .map(
      (c) =>
        '<label class="rubric-selfcheck-item">' +
          '<input type="checkbox" />' +
          '<span><strong>' + escapeHtml(c.name) + ":</strong> " + escapeHtml(c.self_check) + "</span>" +
        "</label>"
    )
    .join("");
  return '<div class="rubric-selfcheck-list">' + previewNote + items + "</div>";
}

function renderDrillVerdict(which) {
  const take = which === "take2" ? state.take2 : state.take1;
  if (!take) {
    setDrillView("ready");
    return;
  }

  revokeTrackedUrls();
  const r = take.readiness;
  const m = take.metrics;
  const pins = m.reliable && Array.isArray(m.pins) ? m.pins : [];
  const fr = state.activeFreshness || computeFreshness(state.activePack);

  if (state.selectedPinIdx >= pins.length) state.selectedPinIdx = 0;

  const kicker = which === "take2"
    ? "Drill · Take 2 — improved rep"
    : "Drill · Take 1 — unscripted baseline";

  let deltaHtml = "";
  if (which === "take2" && state.take1 && state.take1.readiness.score !== null && r.score !== null) {
    const d = r.score - state.take1.readiness.score;
    const sign = d >= 0 ? "+" : "−";
    deltaHtml = '<span class="verdict-delta">vs Take 1 ' + sign + Math.abs(d) + "</span>";
  } else if (state.dailyProgress.warmupScore !== null && r.score !== null) {
    const diff = r.score - state.dailyProgress.warmupScore;
    const sign = diff >= 0 ? "+" : "−";
    deltaHtml = '<span class="verdict-delta">vs Warm-Up ' + sign + Math.abs(diff) + "</span>";
  }

  const scoreDisplay = r.score !== null ? String(r.score) : "—";
  const heroLabel = r.score !== null ? r.score + " / 100 · " + r.verdictLabel : "Unscored · " + r.verdictLabel;

  // Tucked 4 v3.1 metric tiles inside Acoustic details (Iris C1)
  const tilesHtml = r.tiles
    .map(
      (t) =>
        '<div class="verdict-tile">' +
          '<div class="verdict-tile-head">' +
            '<span class="verdict-tile-label">' + escapeHtml(t.label) + "</span>" +
            '<span class="tile-status tile-status-' + t.statusTone + '">' + escapeHtml(t.statusText) + "</span>" +
          "</div>" +
          '<span class="verdict-tile-copy">' + escapeHtml(t.copy) + "</span>" +
        "</div>"
    )
    .join("");

  // Waveform + pin rail
  const durMs = (m.waveformBins && m.waveformBins.durationMs) || Math.round((m.durationSec || 1) * 1000);
  const clusters = buildClusteredPins(pins, durMs, 340);
  const pinRailHtml = clusters
    .map((cl) => {
      const activeInCluster = cl.indices.includes(state.selectedPinIdx);
      const displayIdx = activeInCluster ? state.selectedPinIdx : cl.indices[0];
      const pin = pins[displayIdx];
      const leftPct = Math.max(7, Math.min(93, (cl.xPx / 340) * 100));
      const tagText = cl.indices.length > 1 ? pin.glyph + String(cl.indices.length) : pin.glyph;
      const aria = pin.kind + " at " + pin.timeLabel + ". Play from 2 seconds before";
      return (
        '<button class="waveform-pin-btn" type="button" data-pin-idx="' + displayIdx + '" data-tone="' + pin.tone + '" ' +
          'aria-pressed="' + (activeInCluster ? "true" : "false") + '" aria-label="' + escapeHtml(aria) + '" ' +
          'style="left:' + leftPct.toFixed(1) + '%">' +
          '<span class="waveform-pin-tag">' + escapeHtml(tagText) + "</span>" +
        "</button>"
      );
    })
    .join("");

  // Callout row
  let calloutHtml = "";
  const isRunOn = m.reliable && (m.clauses || []).filter((c) => c.valid).length === 1 && m.durationSec > 15;
  if (!m.reliable) {
    calloutHtml =
      '<div class="waveform-callout-row">' +
        '<div class="waveform-callout" role="status">— No moments flagged — audio could not be measured.</div>' +
      "</div>";
  } else if (pins.length === 0) {
    calloutHtml =
      '<div class="waveform-callout-row">' +
        '<div class="waveform-callout waveform-callout-clean" role="status">✓ Clean delivery — 0 flagged moments</div>' +
      "</div>";
  } else {
    const sel = pins[state.selectedPinIdx] || pins[0];
    const kindLabel =
      sel.kind === "trail-off"
        ? "↘ Trail-off"
        : sel.kind === "uptalk"
        ? "▲ Uptalk"
        : sel.kind === "rush"
        ? "» Rush"
        : "‖ Missing pause";
    const fixedSuffix = state.closeRedoKept && (sel.kind === "trail-off" || sel.kind === "uptalk")
      ? " → ✓ Fixed in redo"
      : "";
    const runOnNote = isRunOn ? " One continuous stretch — showing the final close." : "";
    const showStep = pins.length > 1;
    calloutHtml =
      '<div class="waveform-callout-row">' +
        (showStep ? '<button id="btn-pin-prev" class="pin-stepper-btn" type="button" aria-label="Previous flagged moment">◀</button>' : "") +
        '<div id="waveform-callout-box" class="waveform-callout" role="status">' +
          '<span>' + escapeHtml(kindLabel + " · " + (state.selectedPinIdx + 1) + "/" + pins.length + " · " + sel.timeLabel + fixedSuffix) + "</span>" +
          '<span class="waveform-callout-sub">' + escapeHtml(sel.label + " · " + sel.coaching + runOnNote) + "</span>" +
        "</div>" +
        (showStep ? '<button id="btn-pin-next" class="pin-stepper-btn" type="button" aria-label="Next flagged moment">▶</button>' : "") +
      "</div>";
  }

  const fallbackHtml = state.packFallbackNote
    ? '<p class="verdict-subline">' + escapeHtml(state.packFallbackNote) + "</p>"
    : "";

  const redoKeptHtml = state.closeRedoKept
    ? '<p class="verdict-subline">Close redo kept · tap Compare to replay Take 1 vs Redo.</p>'
    : "";

  const el = $("drill-verdict");
  el.innerHTML =
    '<div class="verdict-top-row">' +
      '<span class="verdict-kicker">' + escapeHtml(kicker) + "</span>" +
      '<span class="provenance-pill">' + escapeHtml(fr.verdictProvenance) + "</span>" +
    "</div>" +
    fallbackHtml +
    '<div class="verdict-hero verdict-hero-centered" role="group" aria-label="Overall Readiness Score: ' + escapeHtml(heroLabel) + '">' +
      '<div class="verdict-score-line">' +
        '<span class="verdict-score-num">' + scoreDisplay + "</span>" +
        '<span class="verdict-score-denom">/ 100</span>' +
        '<span class="verdict-score-sep" aria-hidden="true">·</span>' +
        '<span class="verdict-badge verdict-badge-' + r.badgeTone + '">' +
          badgeIconSvg(r.badgeTone) +
          "<span>" + escapeHtml(r.verdictLabel) + "</span>" +
        "</span>" +
        deltaHtml +
      "</div>" +
    "</div>" +
    '<p class="verdict-note">' + escapeHtml(r.note) + "</p>" +
    redoKeptHtml +
    '<div class="waveform-card" role="group" aria-label="Annotated waveform, ' + pins.length + ' flagged moments">' +
      '<div class="waveform-canvas-wrap"><canvas id="drill-waveform-canvas" class="waveform-canvas"></canvas></div>' +
      '<div class="waveform-pin-rail">' + pinRailHtml + "</div>" +
    "</div>" +
    calloutHtml +
    '<div class="verdict-actions">' +
      '<button id="btn-drill-play-full" class="btn-play-verdict" type="button" data-play-tag="drill-full" data-label="▶ Play">▶ Play</button>' +
      '<details class="details-disclosure">' +
        "<summary>Acoustic details</summary>" +
        '<div class="details-body">' +
          '<div class="verdict-tiles">' + tilesHtml + "</div>" +
          renderRawMetricsGrid(take) +
          renderRubricSelfCheckHtml() +
        "</div>" +
      "</details>" +
    "</div>";

  setDrillView("verdict");
  drawWaveformCanvas($("drill-waveform-canvas"), m.waveformBins, pins, state.selectedPinIdx, !m.reliable);

  // Bind Play button (ClipPlayer PCM WAV, zero object URLs)
  const playFullBtn = $("btn-drill-play-full");
  if (playFullBtn) {
    playFullBtn.addEventListener("click", () => {
      if (clipPlayer.isPlaying("drill-full")) {
        clipPlayer.stop();
      } else {
        clipPlayer.playRange({
          key: take.id,
          wavBlob: take.wavBlob || take.blob,
          startSec: 0,
          endSec: null,
          playTag: "drill-full"
        });
      }
    });
  }

  // Bind pin taps & steppers
  const selectAndPlayPin = (idx) => {
    if (!pins.length) return;
    state.selectedPinIdx = (idx + pins.length) % pins.length;
    const pin = pins[state.selectedPinIdx];
    renderDrillVerdict(which);
    announce(pin.kind + ", " + (state.selectedPinIdx + 1) + " of " + pins.length + ", at " + pin.timeLabel);
    clipPlayer.playRange({
      key: take.id,
      wavBlob: take.wavBlob || take.blob,
      startSec: (pin.playStartMs || 0) / 1000,
      endSec: (pin.playEndMs || durMs) / 1000,
      playTag: "pin-" + state.selectedPinIdx
    });
  };

  el.querySelectorAll(".waveform-pin-btn").forEach((btn) => {
    btn.addEventListener("click", () => {
      const idx = Number(btn.getAttribute("data-pin-idx")) || 0;
      selectAndPlayPin(idx);
    });
  });
  const prevBtn = $("btn-pin-prev");
  const nextBtn = $("btn-pin-next");
  if (prevBtn) prevBtn.addEventListener("click", () => selectAndPlayPin(state.selectedPinIdx - 1));
  if (nextBtn) nextBtn.addEventListener("click", () => selectAndPlayPin(state.selectedPinIdx + 1));

  // Configure Dock: Trio when flagged close exists, Pair otherwise (Iris §5.2)
  const hasFlaggedClose = m.reliable && pins.some((p) => p.kind === "trail-off" || p.kind === "uptalk");
  $("drill-status").textContent = (which === "take2" ? "Take 2" : "Take 1") + (take.autoStopped ? " · auto-stopped" : "");
  $("drill-timer").textContent = take.metrics.durationSec + "s";

  if (hasFlaggedClose) {
    $("drill-cta-single").classList.add("hidden");
    $("drill-cta-pair").classList.add("hidden");
    $("drill-cta-trio").classList.remove("hidden");
    $("btn-drill-trio-a").textContent = "Redo Close (15s)";
    if (which === "take1") {
      $("btn-drill-trio-b").textContent = "Full Retake";
      $("btn-drill-trio-c").textContent = state.closeRedoKept ? "Compare" : "Take 2 →";
    } else {
      $("btn-drill-trio-b").textContent = "Retake Take 2";
      $("btn-drill-trio-c").textContent = "Compare";
    }
  } else {
    $("drill-cta-single").classList.add("hidden");
    $("drill-cta-trio").classList.add("hidden");
    $("drill-cta-pair").classList.remove("hidden");
    const leftBtn = $("btn-drill-left");
    const rightBtn = $("btn-drill-right");
    if (which === "take1") {
      leftBtn.textContent = "Full Retake";
      rightBtn.textContent = state.closeRedoKept ? "Compare" : "Take 2 →";
      leftBtn.className = r.score !== null && r.score >= 85 ? "btn-cta-secondary" : "btn-cta";
      rightBtn.className = r.score !== null && r.score >= 85 ? "btn-cta" : "btn-cta-secondary";
    } else {
      leftBtn.textContent = "Retake Take 2";
      rightBtn.textContent = "Compare";
      leftBtn.className = "btn-cta-secondary";
      rightBtn.className = "btn-cta";
    }
  }
}

function getTargetCloseForRedo() {
  const baseTake = state.take2 || state.take1;
  if (!baseTake || !baseTake.metrics) return { take: null, clause: null, pin: null };
  const pins = baseTake.metrics.pins || [];
  const selPin = pins[state.selectedPinIdx] || pins.find((p) => p.kind === "trail-off" || p.kind === "uptalk") || pins[0] || null;
  const clauses = (baseTake.metrics.clauses || []).filter((c) => c.valid);
  const clause =
    (selPin && clauses.find((c) => c.id === selPin.clauseId)) ||
    clauses.find((c) => c.trailOffFlag || c.uptalkFlag) ||
    clauses[clauses.length - 1] ||
    null;
  return { take: baseTake, clause, pin: selPin };
}

function openCloseRedo() {
  const { take, clause, pin } = getTargetCloseForRedo();
  if (!take) return;
  state.redoTargetClause = clause;
  state.redoTargetPin = pin;
  state.redoCountdownSec = 15;
  renderRedoRecordingView();
}

function updateRedoCountdownRing(elapsedSec, maxSec = 15) {
  const prog = $("redo-ring-progress");
  const num = $("redo-ring-num");
  const left = Math.max(0, Math.ceil(maxSec - elapsedSec));
  if (num) num.textContent = String(left);
  if (prog) {
    const circ = 2 * Math.PI * 30;
    const frac = Math.min(1, Math.max(0, elapsedSec / maxSec));
    prog.setAttribute("stroke-dasharray", circ.toFixed(1));
    prog.setAttribute("stroke-dashoffset", (circ * frac).toFixed(1));
  }
}

function renderRedoRecordingView() {
  const pin = state.redoTargetPin;
  const timeStr = pin ? pin.timeLabel : formatMsClock(state.redoTargetClause ? state.redoTargetClause.endMs : 0);
  const issueVerb = pin && pin.kind === "uptalk" ? "pitched up" : "trailed off";
  const cueText = "Say your last phrase again — the one that " + issueVerb + " at " + timeStr + ". Land it low.";
  const circ = (2 * Math.PI * 30).toFixed(1);
  const isRecRedo = state.recording && state.activeSlot === "closeRedo";
  const metaCopy = isRecRedo
    ? "Recording close · stops after 2.2 s silence or at 15 s."
    : "Ready · stops after 2.2 s silence or at 15 s.";

  $("drill-redo").innerHTML =
    '<span class="redo-kicker">Redo just that close · 15 s max</span>' +
    '<p class="redo-cue">' + escapeHtml(cueText) + ' <span class="redo-drop-cue" aria-hidden="true">↓</span></p>' +
    '<div class="redo-ring-wrap">' +
      '<svg class="redo-ring-svg" viewBox="0 0 72 72" aria-label="15 second close countdown">' +
        '<circle class="redo-ring-track" cx="36" cy="36" r="30"></circle>' +
        '<circle id="redo-ring-progress" class="redo-ring-progress" cx="36" cy="36" r="30" stroke-dasharray="' + circ + '" stroke-dashoffset="0"></circle>' +
        '<text id="redo-ring-num" class="redo-ring-num" x="36" y="36">' + state.redoCountdownSec + "</text>" +
      "</svg>" +
      '<p class="redo-meta">' + metaCopy + "</p>" +
    "</div>";

  setDrillView("redo-ready");
  const dBtn = $("btn-drill-cta");
  if (isRecRedo) {
    dBtn.textContent = "■ Stop";
    dBtn.classList.add("is-recording");
  } else {
    dBtn.textContent = "Record Close (15s)";
    dBtn.classList.remove("is-recording");
    $("drill-timer").textContent = "0:00";
  }
  $("drill-status").textContent = "Close redo · 15s max";
}

function renderRedoResultView() {
  const redo = state.closeRedoTake;
  const baseTake = state.take2 || state.take1;
  if (!redo || !baseTake) {
    setDrillView("verdict");
    return;
  }

  const rm = redo.metrics;
  const baseClause = state.redoTargetClause || ((baseTake.metrics.clauses || []).filter((c) => c.valid).slice(-1)[0]) || null;
  const redoClauses = (rm.clauses || []).filter((c) => c.valid);
  const redoClause = redoClauses.length ? redoClauses[redoClauses.length - 1] : null;

  if (!rm.reliable || !redoClause) {
    $("drill-redo").innerHTML =
      '<span class="redo-kicker">Close redo · unmeasurable</span>' +
      '<div class="redo-delta-card">' +
        '<p class="redo-delta-line">Too short to compare — try that close again.</p>' +
        '<p class="redo-delta-sub">' + escapeHtml(rm.guardReason || "Speak for at least 1 second.") + " Take 1 is untouched.</p>" +
      "</div>";
    setDrillView("redo-result");
    $("btn-drill-left").textContent = "Try Close Again";
    $("btn-drill-left").className = "btn-cta";
    $("btn-drill-right").textContent = "Back to Verdict";
    $("btn-drill-right").className = "btn-cta-secondary";
    return;
  }

  const bDb = baseClause && baseClause.trailOffDb !== null ? baseClause.trailOffDb : (baseTake.metrics.avgDropDb || 0);
  const rDb = redoClause.trailOffDb !== null ? redoClause.trailOffDb : (rm.avgDropDb || 0);
  const bSlope = baseClause && baseClause.endSlopeSt !== null ? baseClause.endSlopeSt : 0;
  const rSlope = redoClause.endSlopeSt !== null ? redoClause.endSlopeSt : 0;

  const improved = (!redoClause.trailOffFlag && !redoClause.uptalkFlag) || rDb > bDb + 1.5 || rSlope < bSlope - 1.5;
  const statusSpan = improved
    ? '<span class="redo-delta-ok">Landed Low ✓</span>'
    : '<span class="redo-delta-warn">Still trailing</span>';

  const fmtSigned = (v) => (v >= 0 ? "+" : "−") + Math.abs(v).toFixed(1);
  const subText =
    "Pitch at close: " + (bSlope >= 2 ? "rose " : "was ") + fmtSigned(bSlope) + " st/s → " +
    (rSlope <= -2 ? "fell " : "now ") + fmtSigned(rSlope) + " st/s. Take 1 score unchanged until you keep it.";

  $("drill-redo").innerHTML =
    '<span class="redo-kicker">Close redo · result</span>' +
    '<div class="redo-delta-card">' +
      '<p class="redo-delta-line">Close: ' + fmtSigned(bDb) + " dB → " + fmtSigned(rDb) + " dB · " + statusSpan + "</p>" +
      '<p class="redo-delta-sub">' + escapeHtml(subText) + "</p>" +
    "</div>" +
    '<div class="redo-replay-row">' +
      '<button id="btn-redo-play-t1" class="btn-play-verdict" type="button" data-play-tag="redo-t1" data-label="▶ Take 1 close">▶ Take 1 close</button>' +
      '<button id="btn-redo-play-r" class="btn-play-verdict" type="button" data-play-tag="redo-new" data-label="▶ Redo close">▶ Redo close</button>' +
    "</div>";

  setDrillView("redo-result");

  const t1Win = (baseClause && baseClause.closeWindow) || baseTake.metrics.closeWindow || { startMs: 0, endMs: (baseTake.metrics.durationSec || 5) * 1000 };
  $("btn-redo-play-t1").addEventListener("click", () => {
    if (clipPlayer.isPlaying("redo-t1")) {
      clipPlayer.stop();
    } else {
      clipPlayer.playRange({
        key: baseTake.id,
        wavBlob: baseTake.wavBlob || baseTake.blob,
        startSec: (t1Win.startMs || 0) / 1000,
        endSec: (t1Win.endMs || 5000) / 1000,
        playTag: "redo-t1"
      });
    }
  });
  $("btn-redo-play-r").addEventListener("click", () => {
    if (clipPlayer.isPlaying("redo-new")) {
      clipPlayer.stop();
    } else {
      clipPlayer.playRange({
        key: redo.id,
        wavBlob: redo.wavBlob || redo.blob,
        startSec: 0,
        endSec: null,
        playTag: "redo-new"
      });
    }
  });

  const leftBtn = $("btn-drill-left");
  const rightBtn = $("btn-drill-right");
  if (improved) {
    leftBtn.textContent = "Keep This Close";
    leftBtn.className = "btn-cta";
    rightBtn.textContent = "Try Close Again";
    rightBtn.className = "btn-cta-secondary";
  } else {
    leftBtn.textContent = "Try Close Again";
    leftBtn.className = "btn-cta";
    rightBtn.textContent = "Keep Take 1 Close";
    rightBtn.className = "btn-cta-secondary";
  }
}

function buildCompareDiffLine(takeA, takeB) {
  if (!takeA || !takeB || !takeA.readiness.components || !takeB.readiness.components) {
    return "Listen back to compare vocal authority.";
  }
  const changes = [];
  const pairs = [
    ["closes", "Closes"],
    ["pace", "Pace"],
    ["pauses", "Pauses"],
    ["range", "Range"]
  ];
  for (const [k, label] of pairs) {
    const a = takeA.readiness.components[k].score;
    const b = takeB.readiness.components[k].score;
    if (b > a) changes.push(label + " improved");
    else if (b < a) changes.push(label + " slipped");
  }
  if (!changes.length) return "No clear change — try the close redo";
  return changes.slice(0, 2).join(" · ");
}

function renderCompareView() {
  const takeA = state.take1;
  const takeB = state.take2 || state.closeRedoTake;
  if (!takeA || !takeB) {
    renderDrillVerdict(state.take2 ? "take2" : "take1");
    return;
  }

  const isRedoPair = !state.take2 && Boolean(state.closeRedoTake);
  const labelA = isRedoPair ? "Take 1 close" : "Take 1";
  const labelB = isRedoPair ? "Redo close" : "Take 2";
  const scoreA = takeA.readiness.score !== null ? takeA.readiness.score : "—";
  const scoreB = takeB.readiness.score !== null ? takeB.readiness.score : "—";
  const deltaStr =
    typeof scoreA === "number" && typeof scoreB === "number"
      ? scoreA + " → " + scoreB + " (" + (scoreB >= scoreA ? "+" : "−") + Math.abs(scoreB - scoreA) + ")"
      : labelA + " vs " + labelB;
  const diffLine = buildCompareDiffLine(takeA, takeB);
  const fr = state.activeFreshness || computeFreshness(state.activePack);

  const playSelectedLabel = state.compareMode === "close" ? "▶ Play close" : "▶ Play full";

  $("drill-compare").innerHTML =
    '<div class="verdict-top-row">' +
      '<span class="verdict-kicker">Take 1 vs Take 2 · Authority replay</span>' +
      '<span class="provenance-pill">' + escapeHtml(fr.verdictProvenance) + "</span>" +
    "</div>" +
    '<div class="compare-seg" role="group" aria-label="Replay range">' +
      '<button id="btn-cmp-close" class="compare-seg-btn" type="button" aria-pressed="' + (state.compareMode === "close" ? "true" : "false") + '">Close only</button>' +
      '<button id="btn-cmp-full" class="compare-seg-btn" type="button" aria-pressed="' + (state.compareMode === "full" ? "true" : "false") + '">Full takes</button>' +
    "</div>" +
    '<button id="btn-cmp-row-a" class="compare-row" type="button" aria-pressed="' + (state.compareSelected === "take1" ? "true" : "false") + '">' +
      '<span class="compare-row-name">' + escapeHtml(labelA) + "</span>" +
      '<canvas id="cmp-canvas-a" class="compare-mini-canvas"></canvas>' +
      '<span class="compare-row-score">' + escapeHtml(String(scoreA)) + "</span>" +
    "</button>" +
    '<button id="btn-cmp-row-b" class="compare-row" type="button" aria-pressed="' + (state.compareSelected === "take2" ? "true" : "false") + '">' +
      '<span class="compare-row-name">' + escapeHtml(labelB) + "</span>" +
      '<canvas id="cmp-canvas-b" class="compare-mini-canvas"></canvas>' +
      '<span class="compare-row-score">' + escapeHtml(String(scoreB)) + "</span>" +
    "</button>" +
    '<div class="compare-play-row">' +
      '<button id="btn-cmp-play-sel" class="btn-play-verdict" type="button" data-play-tag="cmp-sel" data-label="' + playSelectedLabel + '">' + playSelectedLabel + "</button>" +
      '<button id="btn-cmp-play-both" class="btn-play-verdict" type="button" data-play-tag="cmp-both" data-label="▶ Play both in turn">▶ Play both in turn</button>' +
    "</div>" +
    '<div class="compare-summary">' +
      '<span class="compare-delta-text">' + escapeHtml(deltaStr) + "</span>" +
      '<span class="compare-diff-text">' + escapeHtml(diffLine) + "</span>" +
    "</div>" +
    '<details class="details-disclosure">' +
      "<summary>Acoustic details</summary>" +
      '<div class="details-body">' +
        renderRawMetricsGrid(takeB) +
        renderRubricSelfCheckHtml() +
      "</div>" +
    "</details>";

  setDrillView("compare");
  drawMiniWaveform($("cmp-canvas-a"), takeA.metrics.waveformBins, takeA.metrics.closeWindow, state.compareMode);
  drawMiniWaveform($("cmp-canvas-b"), takeB.metrics.waveformBins, takeB.metrics.closeWindow, state.compareMode);

  const getSeg = (tk) => {
    const win = state.compareMode === "close" && tk.metrics.closeWindow ? tk.metrics.closeWindow : null;
    return {
      key: tk.id,
      wavBlob: tk.wavBlob || tk.blob,
      startSec: win ? (win.startMs || 0) / 1000 : 0,
      endSec: win ? (win.endMs || 5000) / 1000 : null
    };
  };

  $("btn-cmp-close").addEventListener("click", () => { state.compareMode = "close"; renderCompareView(); });
  $("btn-cmp-full").addEventListener("click", () => { state.compareMode = "full"; renderCompareView(); });
  $("btn-cmp-row-a").addEventListener("click", () => { state.compareSelected = "take1"; renderCompareView(); });
  $("btn-cmp-row-b").addEventListener("click", () => { state.compareSelected = "take2"; renderCompareView(); });

  $("btn-cmp-play-sel").addEventListener("click", () => {
    if (clipPlayer.isPlaying("cmp-sel")) {
      clipPlayer.stop();
      return;
    }
    const target = state.compareSelected === "take1" ? takeA : takeB;
    clipPlayer.playRange({ ...getSeg(target), playTag: "cmp-sel" });
  });

  $("btn-cmp-play-both").addEventListener("click", () => {
    if (clipPlayer.isPlaying("cmp-both")) {
      clipPlayer.stop();
      return;
    }
    clipPlayer.playSequence([getSeg(takeA), getSeg(takeB)], {
      gapMs: 300,
      playTag: "cmp-both",
      onStep: (idx) => {
        state.compareSelected = idx === 0 ? "take1" : "take2";
        const rA = $("btn-cmp-row-a");
        const rB = $("btn-cmp-row-b");
        if (rA) rA.setAttribute("aria-pressed", idx === 0 ? "true" : "false");
        if (rB) rB.setAttribute("aria-pressed", idx === 1 ? "true" : "false");
      }
    });
  });

  $("btn-drill-left").textContent = state.take2 ? "Retake Take 2" : "Back to Verdict";
  $("btn-drill-left").className = "btn-cta-secondary";
  $("btn-drill-right").textContent = "3 Scorecard →";
  $("btn-drill-right").className = "btn-cta";
  $("drill-status").textContent = "Compare · A → B sequential";
}

// ==========================================================================
// 2-Tab Calibration Sheet
// ==========================================================================
function findPackIdForSelection(companyId, trackId) {
  const list = (state.manifest && state.manifest.packs) || [];
  const exact = list.find((p) => p.company_id === companyId && p.interview_track_id === trackId);
  if (exact) return exact.pack_id;
  const comp = COMPANIES.find((c) => c.id === companyId);
  return comp ? comp.defaultPackId : DEFAULT_PACK_ID;
}

function getAvailableTracksForCompany(companyId) {
  const list = (state.manifest && state.manifest.packs) || [];
  const ids = new Set(list.filter((p) => p.company_id === companyId).map((p) => p.interview_track_id));
  if (ids.size === 0) {
    const comp = COMPANIES.find((c) => c.id === companyId);
    if (comp) ids.add(comp.defaultTrackId);
  }
  return ids;
}

function openCalibSheet() {
  state.calibSheetOpen = true;
  state.calibDraftCompany = (state.activePack && state.activePack.company && state.activePack.company.id) || "general";
  state.calibDraftTrack = (state.activePack && state.activePack.interview_track && state.activePack.interview_track.id) || "product_sense";
  $("calib-scrim").classList.remove("hidden");
  $("calib-sheet").classList.remove("hidden");
  $("btn-calib-pill").setAttribute("aria-expanded", "true");
  renderCalibSheet();
  $("btn-calib-close").focus();
}

function closeCalibSheet() {
  state.calibSheetOpen = false;
  $("calib-scrim").classList.add("hidden");
  $("calib-sheet").classList.add("hidden");
  $("btn-calib-pill").setAttribute("aria-expanded", "false");
  $("btn-calib-pill").focus();
}

function renderCalibSheet() {
  const compObj = COMPANIES.find((c) => c.id === state.calibDraftCompany) || COMPANIES[0];
  const trackObj = INTERVIEW_TRACKS.find((t) => t.id === state.calibDraftTrack) || INTERVIEW_TRACKS[0];
  const shortComp = compObj.display_name === "General Senior–VP PM" ? "General" : compObj.display_name;

  $("calib-tab-track").textContent = "Track · " + trackObj.display_name.slice(0, 18);
  $("calib-tab-company").textContent = "Company · " + shortComp;
  $("calib-tab-track").setAttribute("aria-selected", state.calibTab === "track" ? "true" : "false");
  $("calib-tab-company").setAttribute("aria-selected", state.calibTab === "company" ? "true" : "false");
  $("calib-panel-track").classList.toggle("hidden", state.calibTab !== "track");
  $("calib-panel-company").classList.toggle("hidden", state.calibTab !== "company");

  $("calib-honesty-copy").textContent =
    state.calibTab === "company" && compObj.id !== "general"
      ? "Public-Signal Rubric Proxy — independent prep calibrated to publicly discussed interview styles, not affiliated with or endorsed by " + compObj.display_name + ". Not an official score."
      : "Public-Signal Rubric Proxy — independent prep calibrated to publicly discussed interview styles, not affiliated with or endorsed by any company. Not an official score.";

  const availTracks = getAvailableTracksForCompany(state.calibDraftCompany);
  $("calib-track-list").innerHTML = INTERVIEW_TRACKS.map((tr) => {
    const enabled = availTracks.has(tr.id);
    const checked = tr.id === state.calibDraftTrack;
    const meta = enabled ? (compObj.id === "general" ? "Verified" : "Preview") : "Not available for " + shortComp;
    return (
      '<button class="calib-radio-row" type="button" role="radio" data-track-id="' + tr.id + '" ' +
        'aria-checked="' + (checked ? "true" : "false") + '" ' + (enabled ? "" : "disabled") + ">" +
        '<span class="calib-row-main">' +
          '<span class="calib-row-name">' + escapeHtml(tr.display_name) + "</span>" +
          '<span class="calib-row-meta">' + escapeHtml(meta) + "</span>" +
        "</span>" +
        (checked ? '<span class="calib-row-check" aria-hidden="true">✓</span>' : "") +
      "</button>"
    );
  }).join("");

  $("calib-track-list").querySelectorAll(".calib-radio-row:not([disabled])").forEach((btn) => {
    btn.addEventListener("click", () => {
      state.calibDraftTrack = btn.getAttribute("data-track-id");
      renderCalibSheet();
    });
  });

  const manifestPacks = (state.manifest && state.manifest.packs) || [];
  $("calib-company-list").innerHTML = COMPANIES.map((co) => {
    const checked = co.id === state.calibDraftCompany;
    const mp = manifestPacks.find((p) => p.company_id === co.id);
    const fr = mp
      ? computeFreshness({ status: mp.status, last_verified: mp.last_verified, ttl_days: mp.ttl_days, company: { id: co.id }, criteria: mp.status === "verified" ? [{ evidence: { status: "Verified" } }] : [{ evidence: { status: "Inferred" } }] })
      : { rowMeta: co.id === "general" ? "Default · Verified" : "Preview", isAging: false };
    return (
      '<button class="calib-radio-row" type="button" role="radio" data-company-id="' + co.id + '" ' +
        'aria-checked="' + (checked ? "true" : "false") + '">' +
        '<span class="calib-row-main">' +
          '<span class="calib-row-name">' + escapeHtml(co.display_name) + "</span>" +
          '<span class="calib-row-meta ' + (fr.isAging ? "calib-row-meta-aging" : "") + '">' + escapeHtml(fr.rowMeta) + "</span>" +
        "</span>" +
        (checked ? '<span class="calib-row-check" aria-hidden="true">✓</span>' : "") +
      "</button>"
    );
  }).join("");

  $("calib-company-list").querySelectorAll(".calib-radio-row").forEach((btn) => {
    btn.addEventListener("click", () => {
      state.calibDraftCompany = btn.getAttribute("data-company-id");
      const avail = getAvailableTracksForCompany(state.calibDraftCompany);
      if (!avail.has(state.calibDraftTrack)) {
        const co = COMPANIES.find((c) => c.id === state.calibDraftCompany);
        state.calibDraftTrack = co ? co.defaultTrackId : "product_sense";
      }
      renderCalibSheet();
    });
  });

  const activeFr = state.activeFreshness || computeFreshness(state.activePack);
  $("calib-freshness-footer").textContent = activeFr.footerLine;
}

async function applyPackById(packId, nowDate = new Date()) {
  const res = await loadPackById(packId, { nowDate });
  state.activePackId = res.pack.pack_id;
  state.activePack = res.pack;
  state.activeFreshness = res.freshness;
  state.activePromptIdx = 0;
  state.packFallbackNote = res.fallbackUsed ? "That pack isn't available — using General Senior–VP PM." : null;
  savePrefs({ packId: state.activePackId });
  renderDrillPromptHeader();
  return res;
}

function startFreshWarmupRetake() {
  const prevId = state.warmupTake && state.warmupTake.passageId ? state.warmupTake.passageId : null;
  state.benchmarkMode = false; // retake always returns to fresh randomized sight-reading
  state.currentPassage = pickFreshPassage(prevId ? [prevId] : []);
  state.passageConsumed = false;
  renderWarmupPassage();
  setWarmupView("ready");
  beginRecording("warmup");
}

// ==========================================================================
// Mode 3: Scorecard, Transfer Summary & Separate Weekly Benchmark Trend
// ==========================================================================
function renderTransferAndBenchmark() {
  const transferEl = $("scorecard-transfer-row");
  const benchEl = $("benchmark-trend-wrap");

  const wu = state.dailyProgress.warmupScore;
  const dr = state.dailyProgress.bestDrillScore;
  if (wu !== null && dr !== null) {
    const diff = dr - wu;
    const sign = diff >= 0 ? "+" : "−";
    const pillClass = diff >= 0 ? "pill pill-ok" : "pill pill-warn";
    transferEl.innerHTML =
      '<span>Warm-Up <span class="mono">' + wu + '</span> → Best Drill <span class="mono">' + dr + "</span></span>" +
      '<span class="' + pillClass + '">' + sign + Math.abs(diff) + " transfer</span>";
  } else if (wu !== null) {
    transferEl.innerHTML =
      '<span>Warm-Up <span class="mono">' + wu + "</span> → Drill pending</span>" +
      '<span class="provenance-pill">Calibrated</span>';
  } else {
    transferEl.innerHTML =
      '<span>Warm-Up not calibrated today</span>' +
      '<span class="provenance-pill">Start Step 1</span>';
  }

  // Separate Weekly Benchmark longitudinal trend line
  const list = state.benchmarkHistory || [];
  if (!list.length) {
    benchEl.innerHTML =
      '<div class="benchmark-head"><span>Weekly Benchmark</span><span>0 takes logged</span></div>' +
      '<p class="caption">Fixed weekly passage — separate from daily sight-reading. Use <strong>Weekly Benchmark passage</strong> below once a week.</p>';
    return;
  }

  const latest = list[0];
  const pts = list.slice(0, 12).reverse();
  const w = 680;
  const h = 64;
  const pad = 12;
  const xStep = pts.length > 1 ? (w - pad * 2) / (pts.length - 1) : 0;
  const yFor = (v) => h - pad - (((Math.max(50, Math.min(100, v)) - 50) / 50) * (h - pad * 2));
  const coords = pts.map((b, i) => (pad + i * xStep).toFixed(1) + "," + yFor(b.score).toFixed(1));
  const lineHtml = pts.length === 1
    ? '<circle cx="' + coords[0].split(",")[0] + '" cy="' + coords[0].split(",")[1] + '" r="4.5" fill="' + cssVar("--sc-accent") + '" />'
    : '<polyline fill="none" stroke="' + cssVar("--sc-accent") + '" stroke-width="2.5" points="' + coords.join(" ") + '" />' +
      coords.map((c) => '<circle cx="' + c.split(",")[0] + '" cy="' + c.split(",")[1] + '" r="3.5" fill="' + cssVar("--sc-accent") + '" />').join("");

  benchEl.innerHTML =
    '<div class="benchmark-head">' +
      "<span>Weekly Benchmark (separate trend)</span>" +
      '<span class="mono">Latest: ' + latest.score + "/100 · " + latest.wpm + " WPM</span>" +
    "</div>" +
    '<svg class="trend-svg" viewBox="0 0 ' + w + " " + h + '" role="img" aria-label="Weekly benchmark readiness trend">' +
      '<line x1="' + pad + '" y1="' + yFor(85) + '" x2="' + (w - pad) + '" y2="' + yFor(85) + '" stroke="' + cssVar("--sc-ok") + '" stroke-dasharray="4 4" stroke-opacity="0.5" />' +
      lineHtml +
    "</svg>";
}

async function renderScorecardReadinessHero() {
  const hero = $("scorecard-readiness-hero");
  const when = $("scorecard-readiness-when");
  if (!hero) return;
  let latest = null;
  try {
    const takes = await store.getAll("takes");
    latest = takes
      .filter((t) => t && t.readiness && t.createdAt)
      .sort((a, b) => (b.createdAt || "").localeCompare(a.createdAt || ""))[0] || null;
  } catch {}
  const inSession = [state.warmupTake, state.take1, state.take2].filter(Boolean).sort((a, b) => (b.createdAt || "").localeCompare(a.createdAt || ""))[0];
  if (inSession && (!latest || (inSession.createdAt || "") >= (latest.createdAt || ""))) latest = inSession;
  if (!latest || !latest.readiness) {
    hero.innerHTML = '<p class="caption">No scored take yet. Finish a Warm-Up to see your Overall Readiness Score (0–100).</p>';
    if (when) when.textContent = "";
    return;
  }
  const r = latest.readiness;
  const slotLabel = latest.slot === "warmup" ? (latest.isBenchmark ? "Weekly Benchmark" : "Warm-Up") : latest.slot === "take2" ? "Drill · Take 2" : "Drill · Take 1";
  if (when) when.textContent = slotLabel;
  const num = r.score !== null ? String(r.score) : "—";
  hero.innerHTML =
    '<div class="verdict-score-line">' +
      '<span class="verdict-score-num">' + num + "</span>" +
      '<span class="verdict-score-denom">/ 100</span>' +
      '<span class="verdict-score-sep" aria-hidden="true">·</span>' +
      '<span class="verdict-badge verdict-badge-' + r.badgeTone + '">' + badgeIconSvg(r.badgeTone) + "<span>" + escapeHtml(r.verdictLabel) + "</span></span>" +
    "</div>" +
    '<p class="verdict-note">' + escapeHtml(r.note || "") + "</p>";
}

function renderScorecard() {
  renderScorecardReadinessHero();
  renderTransferAndBenchmark();

  const latest = state.take2 || state.take1 || state.warmupTake;
  const sumEl = $("scorecard-measured-summary");
  if (latest && latest.metrics.reliable) {
    const m = latest.metrics;
    const approx = m.noisyWarning ? ' <span class="pill pill-warn">Noisy room — approximate</span>' : "";
    sumEl.innerHTML =
      escapeHtml(
        "Readiness " + latest.readiness.score + "/100 · " +
        m.displayWpm + " WPM · " + m.pauseCount + (m.pauseCount === 1 ? " pause · " : " pauses · ") + m.pitchSpreadSt + " st"
      ) + approx;
  } else {
    sumEl.textContent = "Record a take to see measured acoustics.";
  }

  const rowsEl = $("rubric-rows");
  rowsEl.innerHTML = "";
  for (const dim of RUBRIC_DIMENSIONS) {
    const row = document.createElement("div");
    row.className = "rubric-row";
    const val = state.selfRatings[dim.key];

    const head = document.createElement("div");
    head.className = "rubric-head";
    const title = document.createElement("span");
    title.className = "rubric-name";
    title.textContent = dim.name;
    head.appendChild(title);

    if (val !== null && val <= 2) {
      const b = document.createElement("span");
      b.className = "pill pill-block";
      b.textContent = "Blocker · " + val;
      head.appendChild(b);
    } else if (val !== null && val >= 4) {
      const b = document.createElement("span");
      b.className = "pill pill-ok";
      b.textContent = "Target · " + val;
      head.appendChild(b);
    }
    row.appendChild(head);

    const note = document.createElement("p");
    note.className = "caption";
    note.textContent = dim.targetNote;
    row.appendChild(note);

    if (dim.autoSuggest && latest && latest.metrics.suggestedSpeedScore && !state.suggestionDismissed) {
      const sugRow = document.createElement("div");
      sugRow.className = "action-row";
      const sp = document.createElement("span");
      sp.className = "caption";
      sp.textContent = "Measured pace suggests " + latest.metrics.suggestedSpeedScore + "/5";
      const dismiss = document.createElement("button");
      dismiss.type = "button";
      dismiss.className = "btn-secondary";
      dismiss.textContent = "Dismiss";
      dismiss.addEventListener("click", () => {
        state.suggestionDismissed = true;
        renderScorecard();
      });
      sugRow.appendChild(sp);
      sugRow.appendChild(dismiss);
      row.appendChild(sugRow);
    }

    const btns = document.createElement("div");
    btns.className = "score-group";
    for (let n = 1; n <= 5; n++) {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "score-btn";
      btn.textContent = String(n);
      btn.setAttribute("aria-label", dim.name + " " + n + " of 5");
      btn.setAttribute("aria-pressed", val === n ? "true" : "false");
      btn.addEventListener("click", () => {
        state.selfRatings[dim.key] = n;
        renderScorecard();
      });
      btns.appendChild(btn);
    }
    row.appendChild(btns);
    rowsEl.appendChild(row);
  }

  renderWatchlist();
  renderHistoryAndTrend();
}

function renderWatchlist() {
  const wrap = $("watchlist-container");
  if (!state.watchlist.length) {
    wrap.innerHTML = '<p class="caption">No watch-list items yet.</p>';
    return;
  }
  const rows = state.watchlist
    .map(
      (item) =>
        "<tr>" +
        "<td><strong>" + escapeHtml(item.word) + "</strong></td>" +
        "<td>" + escapeHtml(item.fix) + "</td>" +
        '<td><button class="btn-secondary btn-del-watch" data-wid="' + escapeHtml(item.id) + '" type="button">Remove</button></td>' +
        "</tr>"
    )
    .join("");
  wrap.innerHTML =
    '<table class="data-table"><thead><tr><th>Word</th><th>Fix</th><th></th></tr></thead><tbody>' +
    rows +
    "</tbody></table>";

  wrap.querySelectorAll(".btn-del-watch").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const id = btn.getAttribute("data-wid");
      const prev = state.watchlist.find((w) => w.id === id);
      await store.deleteWatchItem(id);
      state.watchlist = await store.listWatchItems();
      renderWatchlist();
      showUndo("Item removed.", async () => {
        if (prev) await store.saveWatchItem(prev);
        state.watchlist = await store.listWatchItems();
        renderWatchlist();
      });
    });
  });
}

function renderHistoryAndTrend() {
  const chartWrap = $("trend-chart-wrap");
  const histWrap = $("session-history-wrap");

  if (!state.sessions.length) {
    chartWrap.innerHTML = "";
    histWrap.innerHTML = '<p class="caption">No saved sessions yet.</p>';
    return;
  }

  const recent = state.sessions.slice(0, 14).reverse();
  const w = 680;
  const h = 96;
  const pad = 16;
  const xStep = recent.length > 1 ? (w - pad * 2) / (recent.length - 1) : 0;
  const yFor = (v) => h - pad - ((Math.max(1, Math.min(5, v)) - 1) / 4) * (h - pad * 2);

  const dims = [
    { key: "speed", color: cssVar("--sc-accent") },
    { key: "crispness", color: cssVar("--sc-ok") },
    { key: "energy", color: cssVar("--sc-text-primary") },
    { key: "phrasing", color: cssVar("--sc-warn") }
  ];

  const paths = dims
    .map((d) => {
      const pts = recent
        .map((s, i) => {
          const v = s.selfRatings && s.selfRatings[d.key];
          if (!v) return null;
          return (pad + i * xStep).toFixed(1) + "," + yFor(v).toFixed(1);
        })
        .filter(Boolean);
      if (!pts.length) return "";
      if (pts.length === 1) {
        const [cx, cy] = pts[0].split(",");
        return '<circle cx="' + cx + '" cy="' + cy + '" r="4" fill="' + d.color + '" />';
      }
      return '<polyline fill="none" stroke="' + d.color + '" stroke-width="2" points="' + pts.join(" ") + '" />';
    })
    .join("");

  chartWrap.innerHTML =
    '<svg class="trend-svg" viewBox="0 0 ' + w + " " + h + '" role="img" aria-label="Score trend">' +
      '<line x1="' + pad + '" y1="' + yFor(4) + '" x2="' + (w - pad) + '" y2="' + yFor(4) + '" stroke="' + cssVar("--sc-border-subtle") + '" stroke-dasharray="4 4" />' +
      paths +
    "</svg>";

  const rows = state.sessions
    .map((s) => {
      const r = s.selfRatings || {};
      return (
        "<tr>" +
        '<td class="mono">' + escapeHtml(s.date) + "</td>" +
        "<td>" + escapeHtml(s.drillLabel || s.weekday) + "</td>" +
        '<td class="mono">' + (s.readinessScore != null ? s.readinessScore : (s.wpm ? s.wpm + "w" : "—")) + "</td>" +
        '<td class="mono">' + (r.speed || "—") + "/" + (r.crispness || "—") + "/" + (r.energy || "—") + "/" + (r.phrasing || "—") + "</td>" +
        "</tr>"
      );
    })
    .join("");

  histWrap.innerHTML =
    '<table class="data-table"><thead><tr><th>Date</th><th>Day</th><th>Score</th><th>Rubric</th></tr></thead><tbody>' +
    rows +
    "</tbody></table>";
}

async function saveCurrentSession() {
  const latest = state.take2 || state.take1 || state.warmupTake;
  const drill = DRILLS[state.weekday] || DRILLS.mon;
  const todayStr = todayKey();

  const session = {
    id: state.sessionId,
    date: todayStr,
    createdAt: new Date().toISOString(),
    weekday: state.weekday,
    drillLabel: drill.shortLabel,
    takeIds: [state.warmupTake, state.take1, state.take2].filter(Boolean).map((t) => t.id),
    wpm: latest && latest.metrics.reliable ? latest.metrics.displayWpm : null,
    readinessScore: latest && latest.readiness ? latest.readiness.score : null,
    warmupScore: state.dailyProgress.warmupScore,
    bestDrillScore: state.dailyProgress.bestDrillScore,
    selfRatings: { ...state.selfRatings },
    topFix: $("top-fix-input").value.trim() || (latest && latest.readiness ? latest.readiness.topFix : "")
  };

  await store.saveSession(session);
  state.sessions = await store.listSessions();
  state.dailyProgress.scorecardDone = true;
  await persistDailyProgress();

  state.sessionId = "sess-" + Date.now();
  const note = $("session-saved-note");
  note.textContent = "Saved · " + todayStr;
  note.classList.remove("hidden");
  renderHistoryAndTrend();
  announce("Session saved.");
}

async function triggerExportJson() {
  const json = await store.exportJson();
  const blob = new Blob([json], { type: "application/json" });
  const url = trackUrl(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = "speech-coach-backup-" + todayKey() + ".json";
  document.body.appendChild(a);
  a.click();
  a.remove();
  announce("Export downloaded.");
}

// ==========================================================================
// Event Binding
// ==========================================================================

// ==========================================================================
// Speech Coach v4.1 — Phrase Echo + Lookahead Engine (Scoped to #panel-warmup)
// ==========================================================================
const WARMUP_MODE_KEY = "sc_warmup_mode_v421";

function loadWarmupMode() {
  try {
    const v = localStorage.getItem(WARMUP_MODE_KEY);
    return v === "echo" || v === "full" || v === "fade" ? v : "fade";
  } catch {
    return "fade";
  }
}

function saveWarmupMode(mode) {
  const next = mode === "echo" || mode === "full" ? mode : "fade";
  try {
    localStorage.setItem(WARMUP_MODE_KEY, next);
  } catch {}
}

function syncWarmupModeButtons(mode) {
  const fadeBtn = $("btn-warmup-mode-fade");
  const echoBtn = $("btn-warmup-mode-echo");
  const fullBtn = $("btn-warmup-mode-full");
  if (fadeBtn) fadeBtn.setAttribute("aria-pressed", mode === "fade" ? "true" : "false");
  if (echoBtn) echoBtn.setAttribute("aria-pressed", mode === "echo" ? "true" : "false");
  if (fullBtn) fullBtn.setAttribute("aria-pressed", mode === "full" ? "true" : "false");
}

function setWarmupModeToggleDisabled(disabled) {
  [$("btn-warmup-mode-fade"), $("btn-warmup-mode-echo"), $("btn-warmup-mode-full")].forEach((b) => {
    if (!b) return;
    b.disabled = Boolean(disabled);
    b.setAttribute("aria-disabled", disabled ? "true" : "false");
  });
}

function setWarmupMode(mode) {
  const next = mode === "echo" || mode === "full" ? mode : "fade";
  if (state.recording) return;
  stopActiveAudio();
  clearBanner();
  state.warmupMode = next;
  saveWarmupMode(next);
  syncWarmupModeButtons(next);
  if (next === "fade") {
    setWarmupView("ready");
  } else if (next === "echo") {
    const echoSeen = (() => {
      try { return localStorage.getItem(ECHO_SEEN_KEY) === "1"; } catch { return false; }
    })();
    if (!echoSeen && (!state.currentPassage || state.currentPassage.id !== WARMUP_PASSAGES[0].id)) {
      state.currentPassage = WARMUP_PASSAGES[0];
      renderWarmupPassage();
      initEchoForCurrentPassage();
    } else if (!state.echo.phrases.length) {
      initEchoForCurrentPassage();
    }
    setWarmupView("ready");
  } else {
    renderWarmupPassage();
    setWarmupView("ready");
  }
}

function initEchoForCurrentPassage() {
  const passage = state.currentPassage || WARMUP_PASSAGES[0];
  state.echo.phrases = segmentPassageToPhrases(passage);
  state.echo.index = 0;
  state.echo.view = "ready";
  state.echo.takes = [];
  state.echo.modelFailed = {};
  stopEchoPlayback();
  preloadFlagshipDurations(state.echo.phrases);
}

const ECHO_SEEN_KEY = "sc_echo_seen_v1";
const FLAGSHIP_MODEL_DURATIONS = {
  "./audio/phrases/wp-01-p0.m4a": 7,
  "./audio/phrases/wp-01-p1.m4a": 7,
  "./audio/phrases/wp-01-p2.m4a": 5,
  "./audio/phrases/wp-01-p3.m4a": 5,
  "./audio/phrases/wp-01-p4.m4a": 4
};

function markEchoSeen() {
  try { localStorage.setItem(ECHO_SEEN_KEY, "1"); } catch {}
}

function preloadFlagshipDurations(phrases) {
  for (const ph of phrases) {
    if (!ph.modelAudioUrl) continue;
    const baseAudioUrl = ph.modelAudioUrl.split("?")[0];
    if (!state.echo.modelDurations[ph.modelAudioUrl] && FLAGSHIP_MODEL_DURATIONS[baseAudioUrl]) {
      state.echo.modelDurations[ph.modelAudioUrl] = FLAGSHIP_MODEL_DURATIONS[baseAudioUrl];
    }
    const key = "echo-model-" + (state.currentPassage ? state.currentPassage.id : "wp") + "-" + ph.index;
    // Pure network prefetch: zero AudioContexts created on page load (iOS Safari hardware limit safe)
    clipPlayer.prefetchUrl(key, ph.modelAudioUrl).catch(() => {});
  }
}

function isSpeechSynthAvailable() {
  return Boolean(
    typeof window !== "undefined" &&
    window.speechSynthesis &&
    typeof window.speechSynthesis.speak === "function" &&
    typeof SpeechSynthesisUtterance !== "undefined"
  );
}

function isEchoModelAvailable(phrase) {
  if (!phrase) return false;
  if (phrase.modelAudioUrl && !state.echo.modelFailed[phrase.modelAudioUrl]) return true;
  return isSpeechSynthAvailable();
}

function stopEchoSweep() {
  if (state.echo.sweepRafId) {
    cancelAnimationFrame(state.echo.sweepRafId);
    state.echo.sweepRafId = null;
  }
  const fill = $("echo-sweep-fill");
  if (fill) fill.style.width = "0%";
  const card = $("echo-phrase-card");
  if (card) card.classList.remove("is-playing-reduced");
  document.querySelectorAll("#echo-phrase-lines .echo-word.is-swept").forEach((el) => {
    el.classList.remove("is-swept");
  });
}

function stopEchoPlayback() {
  stopEchoSweep();
  if (state.echo.speechWatchdog) {
    clearTimeout(state.echo.speechWatchdog);
    state.echo.speechWatchdog = null;
  }
  if (state.echo.speechUtterance && isSpeechSynthAvailable()) {
    try { window.speechSynthesis.cancel(); } catch {}
    state.echo.speechUtterance = null;
  }
  if (state.echo.playingRole) {
    state.echo.playingRole = null;
    updateEchoPlaybackButtons();
  }
}

function startEchoSweep(durationMs) {
  stopEchoSweep();
  const card = $("echo-phrase-card");
  if (prefersReducedMotion()) {
    if (card) card.classList.add("is-playing-reduced");
    return;
  }
  const words = Array.from(document.querySelectorAll("#echo-phrase-lines .echo-word"));
  const fill = $("echo-sweep-fill");
  state.echo.sweepStartMs = performance.now();
  state.echo.sweepDurMs = Math.max(800, Number(durationMs) || 4500);

  const tick = () => {
    if (state.echo.playingRole !== "ready-model") return;
    const elapsed = performance.now() - state.echo.sweepStartMs;
    const progress = Math.max(0, Math.min(1, elapsed / state.echo.sweepDurMs));
    if (fill) fill.style.width = (progress * 100).toFixed(1) + "%";
    const activeCount = Math.ceil(progress * words.length);
    for (let i = 0; i < words.length; i++) {
      words[i].classList.toggle("is-swept", i < activeCount);
    }
    if (progress < 1) {
      state.echo.sweepRafId = requestAnimationFrame(tick);
    }
  };
  state.echo.sweepRafId = requestAnimationFrame(tick);
}

function updateEchoVoiceDot(db) {
  const dot = $("echo-voice-dot");
  if (!dot) return;
  if (prefersReducedMotion() || !Number.isFinite(db) || db <= -75) {
    dot.style.transform = "scale(1)";
    return;
  }
  const norm = Math.max(0, Math.min(1, (db + 55) / 35));
  const scale = 1 + norm * 0.35;
  dot.style.transform = "scale(" + scale.toFixed(2) + ")";
}

function updateEchoPlaybackButtons() {
  const phrase = state.echo.phrases[state.echo.index];
  const role = state.echo.playingRole;
  const modelOk = isEchoModelAvailable(phrase);

  // State 1 dock secondary CTA
  const secBtn = $("btn-echo-secondary");
  const pairEl = $("echo-cta-pair");
  if (state.echo.view === "ready" && secBtn && pairEl) {
    if (!modelOk) {
      secBtn.classList.add("hidden");
      pairEl.classList.add("is-single");
    } else {
      secBtn.classList.remove("hidden");
      pairEl.classList.remove("is-single");
      const dur = phrase && phrase.modelAudioUrl ? state.echo.modelDurations[phrase.modelAudioUrl] : null;
      const playing = role === "ready-model";
      secBtn.textContent = playing ? "■ Stop Model" : (dur ? "▶ Hear Line (" + dur + "s)" : "▶ Hear Line");
      secBtn.classList.toggle("is-playing", playing);
    }
  }

  // State 3 sequential playback pair
  const modelBtn = $("btn-echo-hear-model");
  const mineBtn = $("btn-echo-hear-mine");
  const compareRow = $("echo-compare-row");
  if (state.echo.view === "verdict" && modelBtn && mineBtn && compareRow) {
    if (!modelOk) {
      modelBtn.classList.add("hidden");
      compareRow.classList.add("is-single");
    } else {
      modelBtn.classList.remove("hidden");
      compareRow.classList.remove("is-single");
      const playingModel = role === "verdict-model";
      modelBtn.textContent = playingModel ? "■ Stop Model" : "▶ Hear Model";
      modelBtn.classList.toggle("is-playing", playingModel);
    }
    const playingMine = role === "verdict-mine";
    mineBtn.textContent = playingMine ? "■ Stop Mine" : "▶ Hear Mine";
    mineBtn.classList.toggle("is-playing", playingMine);
  }
}

async function playEchoModel(role) {
  const phrase = state.echo.phrases[state.echo.index];
  if (!phrase) return false;
  if (state.echo.playingRole === role) {
    stopActiveAudio();
    return false;
  }
  stopActiveAudio();
  clipPlayer.unlockFromGesture();

  // Prefer bundled offline mono .m4a clip
  if (phrase.modelAudioUrl && !state.echo.modelFailed[phrase.modelAudioUrl]) {
    const key = "echo-model-" + (state.currentPassage ? state.currentPassage.id : "wp") + "-" + phrase.index;
    const estSec = state.echo.modelDurations[phrase.modelAudioUrl] || FLAGSHIP_MODEL_DURATIONS[phrase.modelAudioUrl] || 6;
    state.echo.playingRole = role;
    updateEchoPlaybackButtons();
    if (role === "ready-model") startEchoSweep(estSec * 1000);
    const ok = await clipPlayer.playUrl(key, phrase.modelAudioUrl, {
      playTag: role,
      onEnded: () => {
        if (state.echo.playingRole === role) {
          state.echo.playingRole = null;
          stopEchoSweep();
          updateEchoPlaybackButtons();
        }
      }
    });
    if (ok) {
      const cached = clipPlayer.cueBufferCache.get(key);
      if (cached && Number.isFinite(cached.duration)) {
        state.echo.modelDurations[phrase.modelAudioUrl] = Math.round(cached.duration);
      }
      return true;
    }
    state.echo.playingRole = null;
    stopEchoSweep();
    state.echo.modelFailed[phrase.modelAudioUrl] = true;
  }

  // Graceful fallback to local browser speechSynthesis for non-flagship passages
  if (isSpeechSynthAvailable()) {
    try {
      const needCancel = window.speechSynthesis.speaking || window.speechSynthesis.pending;
      if (needCancel) window.speechSynthesis.cancel();
      const utt = new SpeechSynthesisUtterance(phrase.text);
      utt.lang = "en-US";
      utt.rate = 0.95;
      state.echo.speechUtterance = utt;
      state.echo.playingRole = role;
      updateEchoPlaybackButtons();
      const estMs = Math.max(2000, (countWords(phrase.text) / 135) * 60000);
      if (role === "ready-model") startEchoSweep(estMs);
      const cleanup = (failed = false) => {
        if (state.echo.speechWatchdog) {
          clearTimeout(state.echo.speechWatchdog);
          state.echo.speechWatchdog = null;
        }
        if (state.echo.playingRole === role) {
          state.echo.playingRole = null;
          state.echo.speechUtterance = null;
          stopEchoSweep();
          updateEchoPlaybackButtons();
          if (failed && role === "ready-model") {
            const helper = $("echo-ready-helper");
            if (helper) helper.textContent = "Model audio is bundled on Portfolio Cut — read this line in your own voice.";
          }
        }
      };
      utt.onend = () => cleanup(false);
      utt.onerror = () => cleanup(true);
      state.echo.speechWatchdog = setTimeout(() => cleanup(false), estMs + 3000);
      if (needCancel) {
        setTimeout(() => {
          if (state.echo.speechUtterance === utt) {
            try { window.speechSynthesis.speak(utt); } catch { cleanup(true); }
          }
        }, 60);
      } else {
        window.speechSynthesis.speak(utt);
      }
      return true;
    } catch {
      stopEchoPlayback();
      updateEchoPlaybackButtons();
      return false;
    }
  }

  updateEchoPlaybackButtons();
  return false;
}

async function playEchoMine() {
  const take = state.echo.takes[state.echo.index];
  if (!take || !take.wavBlob) return false;
  if (state.echo.playingRole === "verdict-mine") {
    stopActiveAudio();
    return false;
  }
  stopActiveAudio();
  clipPlayer.unlockFromGesture();
  state.echo.playingRole = "verdict-mine";
  updateEchoPlaybackButtons();
  const ok = await clipPlayer.playRange({
    key: take.clipKey,
    wavBlob: take.wavBlob,
    startSec: 0,
    endSec: null,
    playTag: "verdict-mine",
    onEnded: () => {
      if (state.echo.playingRole === "verdict-mine") {
        state.echo.playingRole = null;
        updateEchoPlaybackButtons();
      }
    }
  });
  if (!ok) {
    state.echo.playingRole = null;
    updateEchoPlaybackButtons();
  }
  return ok;
}

function drawSmoothCurve(ctx, pts, xForIdx, yForSt) {
  let segment = [];
  const flush = () => {
    if (segment.length < 2) {
      segment = [];
      return;
    }
    ctx.beginPath();
    ctx.moveTo(segment[0].x, segment[0].y);
    for (let i = 1; i < segment.length - 1; i++) {
      const xc = (segment[i].x + segment[i + 1].x) / 2;
      const yc = (segment[i].y + segment[i + 1].y) / 2;
      ctx.quadraticCurveTo(segment[i].x, segment[i].y, xc, yc);
    }
    const last = segment[segment.length - 1];
    ctx.lineTo(last.x, last.y);
    ctx.stroke();
    segment = [];
  };

  for (let i = 0; i < pts.length; i++) {
    const v = pts[i];
    if (!Number.isFinite(v)) {
      flush();
    } else {
      segment.push({ x: xForIdx(i), y: yForSt(v) });
    }
  }
  flush();
}

function drawEchoContourCanvas(canvas, targetContour, userContour, fixResult) {
  if (!canvas) return;
  const dpr = Math.min(2, window.devicePixelRatio || 1);
  const w = Math.max(260, Math.floor(canvas.clientWidth || 320));
  const h = 108;
  canvas.width = w * dpr;
  canvas.height = h * dpr;
  const ctx = canvas.getContext("2d");
  if (!ctx) return;
  ctx.scale(dpr, dpr);

  const bgCanvas = cssVar("--sc-bg-canvas");
  const targetColor = cssVar("--sc-meter-target");
  const userColor = cssVar("--sc-accent");
  const borderSubtle = cssVar("--sc-border-subtle");
  const mutedText = cssVar("--sc-text-muted");

  ctx.fillStyle = bgCanvas;
  ctx.fillRect(0, 0, w, h);

  const padL = 12;
  const padR = 14;
  const padT = 14;
  const padB = 22;
  const plotW = w - padL - padR;
  const plotH = h - padT - padB;

  // Shaded final 20% Close window
  const closeX = padL + plotW * 0.80;
  ctx.fillStyle = "rgba(29, 78, 216, 0.06)";
  ctx.fillRect(closeX, padT - 4, plotW * 0.20 + 2, plotH + 6);

  // Midline (0 st reference)
  const midY = padT + plotH / 2;
  ctx.save();
  ctx.strokeStyle = borderSubtle;
  ctx.lineWidth = 1;
  ctx.setLineDash([3, 3]);
  ctx.beginPath();
  ctx.moveTo(padL, midY);
  ctx.lineTo(w - padR, midY);
  ctx.stroke();
  ctx.restore();

  const n = (targetContour && targetContour.length) || 24;
  const xForIdx = (i) => padL + (n > 1 ? (i / (n - 1)) * plotW : 0);
  const yForSt = (st) => {
    const clamped = Math.max(-6, Math.min(6, st));
    return padT + ((6 - clamped) / 12) * plotH;
  };

  // 1. Target contour: dashed 2.5px (--sc-meter-target), hollow circle end marker
  if (Array.isArray(targetContour) && targetContour.length >= 2) {
    ctx.save();
    ctx.strokeStyle = targetColor;
    ctx.lineWidth = 2.5;
    ctx.lineCap = "round";
    ctx.setLineDash([6, 4]);
    drawSmoothCurve(ctx, targetContour, xForIdx, yForSt);
    ctx.setLineDash([]);
    const lastT = targetContour[targetContour.length - 1];
    const tx = xForIdx(targetContour.length - 1);
    const ty = yForSt(lastT);
    ctx.beginPath();
    ctx.arc(tx, ty, 4.5, 0, Math.PI * 2);
    ctx.fillStyle = bgCanvas;
    ctx.fill();
    ctx.lineWidth = 2;
    ctx.strokeStyle = targetColor;
    ctx.stroke();
    ctx.restore();
  }

  // 2. User contour: solid 3px (--sc-accent), filled circle end marker (only if reliable)
  const reliable = Boolean(userContour && userContour.reliable && Array.isArray(userContour.points));
  if (reliable) {
    ctx.save();
    ctx.strokeStyle = userColor;
    ctx.lineWidth = 3;
    ctx.lineCap = "round";
    ctx.setLineDash([]);
    drawSmoothCurve(ctx, userContour.points, xForIdx, yForSt);
    let lastIdx = -1;
    for (let i = userContour.points.length - 1; i >= 0; i--) {
      if (Number.isFinite(userContour.points[i])) { lastIdx = i; break; }
    }
    if (lastIdx >= 0) {
      const ux = xForIdx(lastIdx);
      const uy = yForSt(userContour.points[lastIdx]);
      ctx.beginPath();
      ctx.arc(ux, uy, 4.5, 0, Math.PI * 2);
      ctx.fillStyle = userColor;
      ctx.fill();
    }
    ctx.restore();
  }

  // Axis labels: Start & Close
  ctx.fillStyle = mutedText;
  ctx.font = "600 11px Inter, -apple-system, sans-serif";
  ctx.textBaseline = "bottom";
  ctx.textAlign = "left";
  ctx.fillText("Start", padL, h - 4);
  ctx.textAlign = "right";
  ctx.fillText("Close", w - padR, h - 4);

  const label = !reliable
    ? "Pitch contour comparison: target steps down at the close; your recording could not be measured cleanly."
    : fixResult && fixResult.passed
      ? "Pitch contour comparison: target steps down at the close; your voice matched with a clear downward close."
      : "Pitch contour comparison: target steps down at the close; " + (fixResult ? fixResult.fix : "adjust your close.");
  canvas.setAttribute("aria-label", label);
}

async function processEchoCapture(capture, { interruptedNotice = false, autoStopped = false } = {}) {
  const phrase = state.echo.phrases[state.echo.index];
  const metrics = analyzeAudio(capture.samples, capture.sampleRate, {
    scriptWordCount: phrase ? countWords(phrase.text) : null,
    completedReadAloud: true
  });
  const contour = extractNormalizedContour(metrics, 24);
  const fixResult = selectPhraseFix(metrics, phrase, contour);
  const wavBlob = encodePcm16kWav(capture.samples, capture.sampleRate) || capture.blob;
  const clipKey = "echo-mine-" + (state.currentPassage ? state.currentPassage.id : "wp") + "-" + state.echo.index + "-" + Date.now();

  state.echo.takes[state.echo.index] = {
    phraseIndex: state.echo.index,
    durationSec: Number((capture.durationSec || metrics.durationSec || 0).toFixed(1)),
    metrics,
    contour,
    fixResult,
    wavBlob,
    clipKey,
    autoStopped,
    interruptedNotice
  };

  state.echo.view = "verdict";
  renderEchoView();
  announce("Line " + (state.echo.index + 1) + " verdict: " + fixResult.fix);
}

function renderEchoView() {
  const phrases = state.echo.phrases;
  if (!phrases.length) initEchoForCurrentPassage();
  const total = state.echo.phrases.length;
  const idx = Math.max(0, Math.min(total - 1, state.echo.index));
  state.echo.index = idx;
  const phrase = state.echo.phrases[idx];
  const passage = state.currentPassage || WARMUP_PASSAGES[0];
  const topic = passage.topic || "Warm-Up";
  const view = state.echo.view;

  $("echo-state-ready").classList.toggle("hidden", view !== "ready");
  $("echo-state-recording").classList.toggle("hidden", view !== "recording");
  $("echo-state-verdict").classList.toggle("hidden", view !== "verdict");
  $("echo-state-complete").classList.toggle("hidden", view !== "complete");

  const statusRow = $("echo-dock-status-row");
  const statusEl = $("echo-dock-status");
  const autoStopBtn = $("btn-echo-autostop");
  const timerEl = $("echo-dock-timer");
  const ctaPair = $("echo-cta-pair");
  const ctaStop = $("echo-cta-stop");
  const secBtn = $("btn-echo-secondary");
  const priBtn = $("btn-echo-primary");

  statusRow.classList.toggle("is-recording", view === "recording");
  autoStopBtn.classList.toggle("hidden", view !== "recording");
  ctaPair.classList.toggle("hidden", view === "recording");
  ctaStop.classList.toggle("hidden", view !== "recording");

  const stage = $("warmup-stage");
  if (stage) stage.scrollTop = 0;

  if (view === "ready") {
    $("echo-step-pill").textContent = "Line " + (idx + 1) + " of " + total + " · " + topic;
    const linesEl = $("echo-phrase-lines");
    linesEl.innerHTML = phrase.lines
      .map((line) => {
        const wordsHtml = line
          .split(" ")
          .map((w) => '<span class="echo-word">' + escapeHtml(w) + "</span>")
          .join(" ");
        return '<span class="echo-line">' + wordsHtml + "</span>";
      })
      .join("");
    const helperEl = $("echo-ready-helper");
    if (helperEl) helperEl.textContent = "Listen once, then echo in your own voice.";
    statusEl.textContent = "Line " + (idx + 1) + " of " + total + " · Ready";
    timerEl.textContent = "0:00";
    priBtn.textContent = "Record Line";
    secBtn.classList.remove("hidden");
    ctaPair.classList.remove("is-single");
    updateEchoPlaybackButtons();
    announce("Line " + (idx + 1) + " of " + total + " ready");
  } else if (view === "recording") {
    $("echo-listen-label").textContent = "Listening · Line " + (idx + 1) + " of " + total;
    $("echo-rec-phrase").innerHTML = phrase.lines
      .map((line) => '<span class="echo-line">' + escapeHtml(line) + "</span>")
      .join("");
    const nextPhrase = state.echo.phrases[idx + 1];
    if (nextPhrase) {
      $("echo-lookahead-kicker").textContent = "UP NEXT";
      $("echo-lookahead-text").textContent = nextPhrase.text;
    } else {
      $("echo-lookahead-kicker").textContent = "FINAL LINE";
      $("echo-lookahead-text").textContent = "Land your last two words low and pause.";
    }
    statusEl.textContent = state.autoStop ? "Auto-stop 1.8s" : "Tap Stop when done";
    applyAutoStopButtons();
  } else if (view === "verdict") {
    const take = state.echo.takes[idx];
    const fix = take ? take.fixResult : { tone: "block", badge: "Unmeasurable", fix: "No recording found — retry this line.", passed: false };
    $("echo-verdict-title").textContent = "Line " + (idx + 1) + " of " + total + " · Verdict";
    const badgeEl = $("echo-verdict-badge");
    badgeEl.textContent = fix.badge;
    badgeEl.classList.toggle("is-ok", fix.tone === "ok");
    badgeEl.classList.toggle("is-block", fix.tone === "block");

    const fixBox = $("echo-fix-box");
    fixBox.textContent = fix.fix;
    fixBox.classList.toggle("is-ok", fix.tone === "ok");
    fixBox.classList.toggle("is-block", fix.tone === "block");

    const unmeasEl = $("echo-contour-unmeasurable");
    const isUnmeas = !take || !take.contour || !take.contour.reliable;
    unmeasEl.classList.toggle("hidden", !isUnmeas);

    drawEchoContourCanvas($("echo-contour-canvas"), phrase.targetContour, take ? take.contour : null, fix);

    const durSec = take ? take.durationSec : 0;
    statusEl.textContent = "Line " + (idx + 1) + " of " + total + " · " + durSec.toFixed(1) + "s recorded";
    timerEl.textContent = formatTime(durSec);
    secBtn.classList.remove("hidden");
    secBtn.classList.remove("is-playing");
    ctaPair.classList.remove("is-single");
    secBtn.textContent = "Retry";
    priBtn.textContent = idx + 1 < total ? "Next Line →" : "Finish Set →";
    updateEchoPlaybackButtons();
  } else if (view === "complete") {
    const takes = state.echo.takes.filter(Boolean);
    const landedCount = takes.filter((t) => t.fixResult && t.fixResult.passed).length;
    const avgDur = takes.length
      ? takes.reduce((a, t) => a + (t.durationSec || 0), 0) / takes.length
      : 0;
    markEchoSeen();
    $("echo-complete-title").textContent = "All " + total + " lines echoed";
    $("echo-complete-summary").textContent = landedCount + " of " + total + " landed low · Avg " + avgDur.toFixed(1) + "s per line";

    const rowsEl = $("echo-complete-rows");
    rowsEl.innerHTML = state.echo.phrases
      .map((ph, i) => {
        const t = state.echo.takes[i];
        const passed = t && t.fixResult && t.fixResult.passed;
        const isBlock = t && t.fixResult && t.fixResult.tone === "block";
        const icon = passed ? "✓" : "•";
        const iconCls = passed ? "" : isBlock ? "is-block" : "is-warn";
        const label = passed ? "Landed low" : isBlock ? "Unmeasurable" : "1 tweak";
        const snippet = ph.text.split(" ").slice(0, 4).join(" ");
        return '<li class="echo-complete-row">' +
          '<span class="echo-row-left"><span class="echo-row-icon ' + iconCls + '">' + icon + '</span>' +
          '<span>Line ' + (i + 1) + ' · ' + escapeHtml(snippet) + '</span></span>' +
          '<span class="echo-row-status ' + iconCls + '">' + label + '</span>' +
          '</li>';
      })
      .join("");

    statusEl.textContent = topic + " · " + total + " of " + total + " done";
    timerEl.textContent = "✓";
    secBtn.classList.remove("hidden");
    secBtn.classList.remove("is-playing");
    ctaPair.classList.remove("is-single");
    secBtn.textContent = "Repeat Set";
    priBtn.textContent = "Run Full Script →";
    announce("All " + total + " lines complete");
  }
}


// ==========================================================================
// Speech Coach v4.2 — Fading Scaffold Engine (Scoped strictly to #panel-warmup)
// ==========================================================================
function getCurrentFadePrompt() {
  return FADE_PROMPTS[state.fade.promptIndex % FADE_PROMPTS.length] || FADE_PROMPTS[0];
}

function updateFadeVoiceDot(db) {
  const dot = $("fade-voice-dot");
  if (!dot) return;
  if (prefersReducedMotion()) {
    dot.style.transform = "";
    return;
  }
  const norm = db <= -62 ? 0 : Math.max(0, Math.min(1, (db + 58) / 36));
  const scale = 1 + norm * 0.35;
  dot.style.transform = "scale(" + scale.toFixed(2) + ")";
}

function renderFadeDotsHtml(activeRound, completedCount) {
  let html = "";
  for (let r = 1; r <= 3; r++) {
    if (r <= completedCount && r !== activeRound) {
      html += '<span class="fade-dot is-done">✓</span>';
    } else if (r === activeRound) {
      html += '<span class="fade-dot is-current"></span>';
    } else {
      html += '<span class="fade-dot"></span>';
    }
  }
  return html;
}

function buildFadeScaffoldHtml(prompt, round) {
  if (round === 1) {
    const items = prompt.spine.map((b, i) =>
      '<li class="fade-spine-item">' +
        '<span class="fade-spine-num">' + (i + 1) + '</span>' +
        '<span class="fade-spine-tag">' + escapeHtml(b.label) + '</span>' +
        '<span class="fade-spine-text">' + escapeHtml(b.text) + '</span>' +
      '</li>'
    ).join("");
    return '<ul class="fade-spine-list">' + items + '</ul>';
  }
  if (round === 2) {
    const words = prompt.anchors.map((w, i) =>
      '<span class="fade-anchor-word">' + escapeHtml(w) + '</span>' +
      (i < prompt.anchors.length - 1 ? '<span class="fade-anchor-dot" aria-hidden="true">·</span>' : '')
    ).join("");
    return '<div class="fade-anchors-row">' + words + '</div>';
  }
  return '<div class="fade-blank-surface"><p id="fade-r3-blank-cue" class="fade-blank-cue">No notes. Answer as if the board just asked.</p></div>';
}

function updateFadeColdPlayBtn() {
  const btn = $("btn-fade-hear-cold");
  if (!btn) return;
  const r3Take = state.fade.takes[2];
  const hasAudio = Boolean(r3Take && r3Take.wavBlob);
  btn.disabled = !hasAudio;
  btn.classList.toggle("hidden", !hasAudio);
  if (state.fade.playingCold) {
    btn.textContent = "■ Stop Audio";
    btn.setAttribute("aria-pressed", "true");
  } else {
    btn.textContent = "▶ Hear Cold Take";
    btn.setAttribute("aria-pressed", "false");
  }
}

const FADE_ONBOARD_KEY = "sc_fade_onboard_v422";

function isFadeOnboardExpanded() {
  try {
    return localStorage.getItem(FADE_ONBOARD_KEY) !== "done";
  } catch {
    return true;
  }
}

function setFadeOnboardState(val) {
  try {
    localStorage.setItem(FADE_ONBOARD_KEY, val === "done" ? "done" : "open");
  } catch {}
}

function renderFadeView() {
  const prompt = getCurrentFadePrompt();
  const round = state.fade.round;
  const view = state.fade.view;
  const completedCount = state.fade.takes.filter(Boolean).length;

  const sReady = $("fade-state-ready");
  const sRec = $("fade-state-recording");
  const sTrans = $("fade-state-transition");
  const sUnmeas = $("fade-state-unmeasurable");
  const sComplete = $("fade-state-complete");

  if (sReady) sReady.classList.toggle("hidden", view !== "ready");
  if (sRec) sRec.classList.toggle("hidden", view !== "recording");
  if (sTrans) sTrans.classList.toggle("hidden", view !== "transition");
  if (sUnmeas) sUnmeas.classList.toggle("hidden", view !== "unmeasurable");
  if (sComplete) sComplete.classList.toggle("hidden", view !== "complete");

  const statusRow = $("fade-dock-status-row");
  const dockStatus = $("fade-dock-status");
  const autoStopBtn = $("btn-fade-autostop");
  const dockTimer = $("fade-dock-timer");
  const ctaSingle = $("fade-cta-single");
  const ctaStop = $("fade-cta-stop");
  const ctaTrans = $("fade-cta-trans");
  const ctaComplete = $("fade-cta-complete");

  if (statusRow) statusRow.classList.toggle("is-recording", view === "recording");
  if (dockStatus) dockStatus.classList.remove("is-finishing");
  if (autoStopBtn) {
    autoStopBtn.classList.toggle("hidden", view !== "recording");
    autoStopBtn.setAttribute("aria-pressed", state.fade.autoStop ? "true" : "false");
  }

  if (ctaSingle) ctaSingle.classList.toggle("hidden", !(view === "ready" || view === "unmeasurable"));
  if (ctaStop) ctaStop.classList.toggle("hidden", view !== "recording");
  if (ctaTrans) ctaTrans.classList.toggle("hidden", view !== "transition");
  if (ctaComplete) ctaComplete.classList.toggle("hidden", view !== "complete");

  const kickerDetails = {
    1: "3-Beat Spine",
    2: "3 Anchors",
    3: "Blank Cold Take"
  };
  const helperLabels = {
    1: "Speak in your own words. Pauses up to 3s are fine.",
    2: "Hit the 3 anchors in order. Let the sentences form live.",
    3: "Hold your pace and step down on your final word."
  };
  const primaryLabels = {
    1: "Start Round 1",
    2: "Start Round 2",
    3: "Start Cold Take"
  };

  if (view === "ready") {
    const onboardExpanded = isFadeOnboardExpanded();
    if (sReady) {
      sReady.classList.toggle("is-onboard-open", onboardExpanded);
      sReady.classList.toggle("is-onboard-collapsed", !onboardExpanded);
    }
    const onboardEl = $("fade-onboard");
    const howBtn = $("btn-fade-how");
    if (onboardEl) {
      onboardEl.classList.toggle("hidden", !onboardExpanded);
      onboardEl.setAttribute("aria-expanded", onboardExpanded ? "true" : "false");
      onboardEl.querySelectorAll(".fade-onboard-step").forEach((li) => {
        const stepNum = Number(li.getAttribute("data-step"));
        const isCurrent = stepNum === round;
        const isDone = stepNum < round;
        li.classList.toggle("is-current", isCurrent);
        li.classList.toggle("is-done", isDone);
        if (isCurrent) li.setAttribute("aria-current", "step");
        else li.removeAttribute("aria-current");
        const numEl = li.querySelector(".fade-onboard-num");
        if (numEl) numEl.textContent = isDone ? "\u2713" : String(stepNum);
      });
    }
    if (howBtn) {
      howBtn.classList.toggle("hidden", onboardExpanded);
      howBtn.setAttribute("aria-expanded", onboardExpanded ? "true" : "false");
    }
    if ($("fade-dots-ready")) $("fade-dots-ready").innerHTML = renderFadeDotsHtml(round, round - 1);
    if ($("fade-round-kicker")) {
      $("fade-round-kicker").innerHTML = "Round " + round + ' of 3<span class="kicker-detail"> · ' + kickerDetails[round] + "</span>";
    }
    if ($("btn-fade-new-prompt")) $("btn-fade-new-prompt").classList.toggle("hidden", round !== 1);
    if ($("fade-ready-question")) $("fade-ready-question").textContent = "\u201c" + prompt.question + "\u201d";
    if ($("fade-ready-scaffold")) $("fade-ready-scaffold").innerHTML = buildFadeScaffoldHtml(prompt, round);
    if ($("fade-ready-helper")) $("fade-ready-helper").textContent = helperLabels[round];
    if ($("btn-fade-primary")) $("btn-fade-primary").textContent = primaryLabels[round];
    if (dockStatus) {
      dockStatus.textContent = state.fade.autoStop
        ? "Round " + round + " of 3 · Tap Done or pause 3.5s to finish"
        : "Round " + round + " of 3 · Tap Done when finished";
    }
    if (dockTimer) dockTimer.textContent = "0:00";
  } else if (view === "recording") {
    if ($("fade-listen-label")) $("fade-listen-label").textContent = "Listening · Round " + round + " of 3";
    if ($("fade-rec-question")) $("fade-rec-question").textContent = "\u201c" + prompt.question + "\u201d";
    if ($("fade-rec-scaffold")) $("fade-rec-scaffold").innerHTML = buildFadeScaffoldHtml(prompt, round);
    if (dockStatus) dockStatus.textContent = "Tap Done to stop";
  } else if (view === "transition") {
    const take = state.fade.takes[round - 1];
    const sum = take ? take.summary : null;
    if ($("fade-dots-trans")) $("fade-dots-trans").innerHTML = renderFadeDotsHtml(round + 1, round);
    if ($("fade-trans-kicker")) $("fade-trans-kicker").textContent = "Round " + round + " Captured";

    const badge = $("fade-trans-badge");
    const isSteady = Boolean(sum && sum.steady);
    if (badge) {
      badge.textContent = isSteady ? "✓ Steady closes" : "△ Closes drifted up";
      badge.className = "fade-badge " + (isSteady ? "fade-badge-ok" : "fade-badge-warn");
    }
    if ($("fade-trans-title")) {
      $("fade-trans-title").textContent = isSteady
        ? "Round " + round + " landed cleanly."
        : "Round " + round + " captured.";
    }
    if ($("fade-trans-body") && sum) {
      const pausePart = sum.composedPauses > 0
        ? " · " + sum.composedPauses + " composed " + (sum.composedPauses === 1 ? "pause" : "pauses") + " held."
        : ".";
      if (isSteady) {
        const goodCount = sum.measuredClauses - (sum.risingEndings || 0);
        $("fade-trans-body").textContent =
          goodCount + " of " + sum.measuredClauses + " closes stepped down" + pausePart;
      } else {
        const rCnt = sum.risingEndings || 0;
        $("fade-trans-body").textContent =
          rCnt > 0
            ? rCnt + " " + (rCnt === 1 ? "ending" : "endings") + " rose — drop your last word on the next round" + pausePart
            : "Closes dipped slightly — hold steady through your final word" + pausePart;
      }
    }
    if ($("fade-trans-next")) {
      $("fade-trans-next").textContent = round === 1
        ? "Up next: 3 single-word anchors only."
        : "Up next: blank card — pure cold take.";
    }
    if ($("btn-fade-trans-retry")) $("btn-fade-trans-retry").textContent = "Retry Round " + round;
    if ($("btn-fade-trans-next")) {
      $("btn-fade-trans-next").textContent = round === 1 ? "3 Anchors →" : "Go Cold →";
    }
    const durSec = sum ? sum.durationSec : 0;
    if (dockStatus) dockStatus.textContent = "Round " + round + " of 3 complete";
    if (dockTimer) dockTimer.textContent = formatTime(durSec);
  } else if (view === "unmeasurable") {
    if ($("fade-dots-unmeas")) $("fade-dots-unmeas").innerHTML = renderFadeDotsHtml(round, round - 1);
    if ($("fade-unmeas-kicker")) $("fade-unmeas-kicker").textContent = "Round " + round + " · Retry Needed";
    if ($("btn-fade-primary")) $("btn-fade-primary").textContent = "Retry Round " + round;
    if (dockStatus) dockStatus.textContent = "Round " + round + " of 3 · Unmeasurable";
    if (dockTimer) dockTimer.textContent = "0:00";
  } else if (view === "complete") {
    const r1 = state.fade.takes[0] ? state.fade.takes[0].summary : null;
    const r2 = state.fade.takes[1] ? state.fade.takes[1].summary : null;
    const r3 = state.fade.takes[2] ? state.fade.takes[2].summary : null;
    const verdict = evaluateFadeSession(r1, r2, r3);

    const badge = $("fade-verdict-badge");
    if (badge) {
      badge.textContent = verdict.badgeText;
      badge.className = "fade-badge " + (
        verdict.badgeTone === "ok"
          ? "fade-badge-ok"
          : verdict.badgeTone === "warn"
            ? "fade-badge-warn"
            : "fade-badge-neutral"
      );
    }

    const rowDefs = [
      { label: "1 · Spine", sum: r1, isCold: false },
      { label: "2 · Anchors", sum: r2, isCold: false },
      { label: "3 · Cold", sum: r3, isCold: true }
    ];
    const rowsEl = $("fade-delta-rows");
    if (rowsEl) {
      rowsEl.innerHTML = rowDefs.map(({ label, sum, isCold }) => {
        const downCount = sum && sum.measurable && sum.downwardCloseRatio !== null
          ? (Number.isFinite(sum.downwardCloses) ? sum.downwardCloses : Math.max(0, Math.round(sum.downwardCloseRatio * sum.measuredClauses)))
          : 0;
        const ratioCell = sum && sum.measurable && sum.downwardCloseRatio !== null
          ? sum.downwardCloseRatio.toFixed(2) + '<span class="fade-delta-sub">(' + downCount + '/' + sum.measuredClauses + ')</span>'
          : "—";
        const risingCell = sum && sum.measurable && sum.risingEndings !== null ? String(sum.risingEndings) : "—";
        const wpmCell = sum && sum.measurable && sum.activeWpm ? String(sum.activeWpm) : "—";
        return '<div class="fade-delta-row' + (isCold ? ' is-cold' : '') + '" role="row">' +
          '<span class="fade-delta-round" role="cell">' + label + '</span>' +
          '<span role="cell">' + ratioCell + '</span>' +
          '<span role="cell">' + risingCell + '</span>' +
          '<span role="cell">' + wpmCell + '</span>' +
        '</div>';
      }).join("");
    }

    if ($("fade-takeaway")) $("fade-takeaway").textContent = verdict.takeaway;
    updateFadeColdPlayBtn();

    const pausesR3 = r3 ? (r3.composedPauses || 0) : 0;
    if (dockStatus) {
      dockStatus.textContent = pausesR3 > 0
        ? "Cold take · " + pausesR3 + " composed " + (pausesR3 === 1 ? "pause" : "pauses") + " held (≥0.8s)"
        : "Cold take complete";
    }
    if (dockTimer) dockTimer.textContent = r3 ? formatTime(r3.durationSec || 0) : "0:00";
  }

  const stage = $("warmup-stage");
  if (stage) stage.scrollTop = 0;
}

async function processFadeCapture(capture) {
  const sr = capture.sampleRate || 16000;
  const pcm = capture.samples || new Float32Array(0);
  const durationSec = capture.durationSec != null ? capture.durationSec : pcm.length / sr;
  const analysis = analyzeAudio(pcm, sr);
  const summary = evaluateFadeRound(analysis, durationSec);
  const wavBlob = (pcm.length ? encodePcm16kWav(pcm, sr) : null) || capture.blob;
  const round = state.fade.round;
  const clipKey = "fade-p" + state.fade.promptIndex + "-r" + round + "-" + Date.now();

  if (!summary.measurable) {
    state.fade.takes[round - 1] = null;
    state.fade.view = "unmeasurable";
    renderFadeView();
    announce("Not enough clean voice to measure closes. Try again.");
    return;
  }

  state.fade.takes[round - 1] = { analysis, summary, wavBlob, clipKey };
  // Auto-collapse first-run onboarding strip once Round 1 is captured and measurable
  if (round === 1) {
    setFadeOnboardState("done");
  }
  if (round < 3) {
    state.fade.view = "transition";
    renderFadeView();
    announce("Round " + round + " captured.");
  } else {
    state.fade.view = "complete";
    state.dailyProgress.warmupDone = true;
    await store.saveDailyProgress(todayKey(), state.dailyProgress).catch(() => {});
    updateStepCheckmarks();
    renderFadeView();
    announce("Fade complete. Cold take measured.");
  }
}

async function playFadeColdTake() {
  const r3Take = state.fade.takes[2];
  if (!r3Take || !r3Take.wavBlob) return false;
  if (state.fade.playingCold) {
    stopActiveAudio();
    return false;
  }
  stopActiveAudio();
  clipPlayer.unlockFromGesture();
  state.fade.playingCold = true;
  updateFadeColdPlayBtn();
  const ok = await clipPlayer.playRange({
    key: r3Take.clipKey,
    wavBlob: r3Take.wavBlob,
    startSec: 0,
    endSec: null,
    playTag: "fade-cold",
    onEnded: () => {
      if (state.fade.playingCold) {
        state.fade.playingCold = false;
        updateFadeColdPlayBtn();
      }
    }
  });
  if (!ok) {
    state.fade.playingCold = false;
    updateFadeColdPlayBtn();
  }
  return ok;
}

function advanceFadeRound() {
  stopActiveAudio();
  if (state.fade.round < 3) {
    state.fade.round += 1;
    state.fade.view = "ready";
    renderFadeView();
  }
}

function retryFadeRound(targetRound) {
  stopActiveAudio();
  const r = targetRound || state.fade.round;
  state.fade.round = r;
  state.fade.takes[r - 1] = null;
  state.fade.view = "ready";
  renderFadeView();
}

function loadNextFadePrompt() {
  stopActiveAudio();
  state.fade.promptIndex = (state.fade.promptIndex + 1) % FADE_PROMPTS.length;
  state.fade.round = 1;
  state.fade.takes = [null, null, null];
  state.fade.view = "ready";
  renderFadeView();
}

function bindEvents() {
  document.querySelectorAll(".mode-tab").forEach((tab) => {
    tab.addEventListener("click", () => setMode(tab.getAttribute("data-mode")));
  });

  $("day-select").addEventListener("change", (e) => {
    state.weekday = e.target.value;
    renderDrillPromptHeader();
  });

  document.querySelectorAll(".pace-btn").forEach((btn) => {
    btn.addEventListener("click", () => {
      state.pacerWpm = Number(btn.getAttribute("data-wpm"));
      savePrefs({ pacerWpm: state.pacerWpm });
      document.querySelectorAll(".pace-btn").forEach((b) => {
        b.setAttribute("aria-pressed", Number(b.getAttribute("data-wpm")) === state.pacerWpm ? "true" : "false");
      });
    });
  });


  $("btn-cues").addEventListener("click", () => {
    state.cuesOn = !state.cuesOn;
    savePrefs({ cuesOn: state.cuesOn });
    applyCuesClass();
  });

  // Weekly Benchmark lives in 3 Scorecard (out of accidental tap reach). Session-only; never persisted.
  $("btn-benchmark-toggle").addEventListener("click", () => {
    if (state.recording || state.countdownActive) return;
    state.benchmarkMode = !state.benchmarkMode;
    if (!state.benchmarkMode) {
      state.currentPassage = pickFreshPassage();
    }
    renderWarmupPassage();
    setWarmupView("ready");
    setMode("warmup");
  });

  $("btn-shuffle").addEventListener("click", () => shufflePassage());

  // v4.1 Phrase Echo Mode Toggle & Controls
  $("btn-warmup-mode-fade").addEventListener("click", () => setWarmupMode("fade"));
  if ($("btn-fade-how")) {
    $("btn-fade-how").addEventListener("click", () => {
      setFadeOnboardState("open");
      renderFadeView();
      const goalEl = $("fade-onboard-goal");
      if (goalEl) goalEl.focus();
    });
  }
  if ($("fade-onboard")) {
    const collapseOnboard = () => {
      setFadeOnboardState("done");
      renderFadeView();
      const howBtn = $("btn-fade-how");
      if (howBtn) howBtn.focus();
    };
    $("fade-onboard").addEventListener("click", collapseOnboard);
    $("fade-onboard").addEventListener("keydown", (e) => {
      if (e.key === "Enter" || e.key === " ") {
        e.preventDefault();
        collapseOnboard();
      }
    });
  }
  $("btn-fade-new-prompt").addEventListener("click", () => loadNextFadePrompt());
  $("btn-fade-primary").addEventListener("click", () => {
    if (state.fade.view === "unmeasurable") {
      retryFadeRound(state.fade.round);
      return;
    }
    beginRecording("fade");
  });
  $("btn-fade-stop").addEventListener("click", () => {
    if (state.recording && state.activeSlot === "fade") finishRecording();
  });
  $("btn-fade-autostop").addEventListener("click", () => {
    state.fade.autoStop = !state.fade.autoStop;
    const btn = $("btn-fade-autostop");
    if (btn) btn.setAttribute("aria-pressed", state.fade.autoStop ? "true" : "false");
    if (state.recording && state.activeSlot === "fade" && state.autoStopDetector) {
      state.autoStopDetector.reset();
      state.finishingAnnounced = false;
      const st = $("fade-dock-status");
      if (st) {
        st.classList.remove("is-finishing");
        st.textContent = "Tap Done to stop";
      }
    }
  });
  $("btn-fade-trans-retry").addEventListener("click", () => retryFadeRound(state.fade.round));
  $("btn-fade-trans-next").addEventListener("click", () => advanceFadeRound());
  $("btn-fade-hear-cold").addEventListener("click", () => playFadeColdTake());
  $("btn-fade-retry-cold").addEventListener("click", () => retryFadeRound(3));
  $("btn-fade-new-final").addEventListener("click", () => loadNextFadePrompt());
  $("btn-warmup-mode-echo").addEventListener("click", () => setWarmupMode("echo"));
  $("btn-warmup-mode-full").addEventListener("click", () => setWarmupMode("full"));
  $("btn-echo-new").addEventListener("click", () => { markEchoSeen(); shufflePassage(); });
  $("btn-echo-autostop").addEventListener("click", () => {
    state.autoStop = !state.autoStop;
    savePrefs({ autoStop: state.autoStop });
    applyAutoStopButtons();
    if (state.recording && state.activeSlot === "echo") {
      $("echo-dock-status").textContent = state.autoStop ? "Auto-stop 1.8s" : "Tap Stop when done";
    }
  });
  $("btn-echo-stop").addEventListener("click", () => {
    if (state.recording && state.activeSlot === "echo") finishRecording();
  });
  $("btn-echo-hear-model").addEventListener("click", () => playEchoModel("verdict-model"));
  $("btn-echo-hear-mine").addEventListener("click", () => playEchoMine());
  $("btn-echo-secondary").addEventListener("click", () => {
    if (state.echo.view === "ready") {
      playEchoModel("ready-model");
    } else if (state.echo.view === "verdict") {
      stopActiveAudio();
      state.echo.takes[state.echo.index] = null;
      state.echo.view = "ready";
      renderEchoView();
    } else if (state.echo.view === "complete") {
      stopActiveAudio();
      state.echo.index = 0;
      state.echo.takes = [];
      state.echo.view = "ready";
      renderEchoView();
    }
  });
  $("btn-echo-primary").addEventListener("click", () => {
    if (state.echo.view === "ready") {
      stopActiveAudio();
      beginRecording("echo");
    } else if (state.echo.view === "verdict") {
      stopActiveAudio();
      if (state.echo.index + 1 < state.echo.phrases.length) {
        state.echo.index++;
        state.echo.view = "ready";
        renderEchoView();
      } else {
        state.echo.view = "complete";
        renderEchoView();
      }
    } else if (state.echo.view === "complete") {
      setWarmupMode("full");
    }
  });
  $("btn-exit-benchmark").addEventListener("click", () => shufflePassage());

  const toggleAutoStop = () => {
    state.autoStop = !state.autoStop;
    savePrefs({ autoStop: state.autoStop });
    applyAutoStopButtons();
    if (state.recording) {
      if (state.activeSlot === "warmup") {
        $("warmup-rec-status").textContent = state.autoStop
          ? "Recording · auto-stop 1.8s"
          : "Recording · tap Stop when done";
      } else {
        const lbl = state.activeSlot === "take2" ? "Take 2" : "Take 1";
        $("drill-status").textContent = state.autoStop
          ? lbl + " · auto-stop 2.5s"
          : lbl + " · tap Stop when done";
      }
    }
  };
  $("btn-warmup-autostop").addEventListener("click", toggleAutoStop);
  $("btn-drill-autostop").addEventListener("click", toggleAutoStop);

  $("btn-warmup-cta").addEventListener("click", () => {
    if (state.countdownActive) {
      hideCountdown();
      markRecordingStarted("warmup");
    } else if (state.recording && state.activeSlot === "warmup") {
      finishRecording();
    } else {
      // v3.1: every new take after a finished one gets a fresh random passage.
      if (state.passageConsumed) {
        state.passageConsumed = false;
        if (!state.benchmarkMode) {
          const prevId = state.warmupTake && state.warmupTake.passageId ? state.warmupTake.passageId : null;
          state.currentPassage = pickFreshPassage(prevId ? [prevId] : []);
          renderWarmupPassage();
        }
      }
      if (state.warmupInVerdict) setWarmupView("ready");
      beginRecording("warmup");
    }
  });

  // Warm-Up Verdict side-by-side CTAs
  $("btn-warmup-left").addEventListener("click", () => startFreshWarmupRetake());
  $("btn-warmup-right").addEventListener("click", () => setMode("drill"));

  $("btn-drill-cta").addEventListener("click", () => {
    if (state.recording && (state.activeSlot === "take1" || state.activeSlot === "take2" || state.activeSlot === "closeRedo")) {
      finishRecording();
    } else if (state.drillView === "redo-ready") {
      beginRecording("closeRedo");
    } else {
      beginRecording(!state.take1 ? "take1" : "take2");
    }
  });

  // Drill Verdict / Redo / Compare Pair CTAs
  $("btn-drill-left").addEventListener("click", () => {
    if (state.drillView === "redo-result") {
      const lbl = $("btn-drill-left").textContent;
      if (lbl === "Keep This Close") {
        const prevKept = state.closeRedoKept;
        state.closeRedoKept = true;
        renderDrillVerdict(state.take2 ? "take2" : "take1");
        showUndo("Close redo kept.", () => {
          state.closeRedoKept = prevKept;
          renderDrillVerdict(state.take2 ? "take2" : "take1");
        });
      } else {
        openCloseRedo();
      }
      return;
    }
    if (state.drillView === "compare") {
      if (state.take2) {
        setDrillView("ready");
        beginRecording("take2");
      } else {
        renderDrillVerdict("take1");
      }
      return;
    }
    const slot = state.take2 ? "take2" : "take1";
    setDrillView("ready");
    beginRecording(slot);
  });

  $("btn-drill-right").addEventListener("click", () => {
    if (state.drillView === "redo-result") {
      const lbl = $("btn-drill-right").textContent;
      if (lbl === "Try Close Again") {
        openCloseRedo();
      } else {
        renderDrillVerdict(state.take2 ? "take2" : "take1");
      }
      return;
    }
    if (state.drillView === "compare") {
      setMode("scorecard");
      return;
    }
    if (state.take2 || state.closeRedoKept) {
      renderCompareView();
    } else {
      setDrillView("ready");
      beginRecording("take2");
    }
  });

  // Flagged Verdict Trio CTAs
  $("btn-drill-trio-a").addEventListener("click", () => openCloseRedo());
  $("btn-drill-trio-b").addEventListener("click", () => {
    const slot = state.take2 ? "take2" : "take1";
    setDrillView("ready");
    beginRecording(slot);
  });
  $("btn-drill-trio-c").addEventListener("click", () => {
    if (state.take2 || state.closeRedoKept) {
      renderCompareView();
    } else {
      setDrillView("ready");
      beginRecording("take2");
    }
  });

  // Calibration pill & 2-tab sheet events
  $("btn-calib-pill").addEventListener("click", () => {
    if (state.recording) return;
    openCalibSheet();
  });

  // ? Cues 20s "Hear the Difference" Bottom Sheet
  const CUES_SEEN_KEY = "sc_cues_seen_v4";
  const CUE_CLIPS = ["stress-flat", "stress-hit", "drop-uptalk", "drop-low", "breath-rushed", "breath-paced"];
  let cuesReturnEl = null;

  function updateCuesUnseenDot() {
    let seen = false;
    try { seen = localStorage.getItem(CUES_SEEN_KEY) === "1"; } catch {}
    document.querySelectorAll(".cues-unseen-dot").forEach((dot) => {
      dot.classList.toggle("hidden", seen);
    });
  }

  function openCuesSheet(triggerEl) {
    if (state.recording) return;
    stopActiveAudio();
    cuesReturnEl = triggerEl || null;
    try { localStorage.setItem(CUES_SEEN_KEY, "1"); } catch {}
    updateCuesUnseenDot();
    $("cues-scrim").classList.remove("hidden");
    $("cues-sheet").classList.remove("hidden");
    $("btn-cues-close").focus();
    // Gently preload local AAC clips in background (same-origin, ~68 KB total)
    for (const c of CUE_CLIPS) {
      clipPlayer.preloadUrl("cue:" + c, "./audio/cues/" + c + ".m4a?v=4.2.2").catch(() => {});
    }
  }

  function closeCuesSheet() {
    stopActiveAudio();
    $("cues-scrim").classList.add("hidden");
    $("cues-sheet").classList.add("hidden");
    if (cuesReturnEl && typeof cuesReturnEl.focus === "function") {
      cuesReturnEl.focus();
    }
  }

  updateCuesUnseenDot();
  const wCuesHelp = $("btn-warmup-cues-help");
  if (wCuesHelp) wCuesHelp.addEventListener("click", () => openCuesSheet(wCuesHelp));
  const dCuesHelp = $("btn-drill-cues-help");
  if (dCuesHelp) dCuesHelp.addEventListener("click", () => openCuesSheet(dCuesHelp));
  $("btn-cues-close").addEventListener("click", closeCuesSheet);
  $("cues-scrim").addEventListener("click", closeCuesSheet);
  $("btn-cues-got-it").addEventListener("click", () => {
    try { localStorage.setItem(CUES_SEEN_KEY, "1"); } catch {}
    updateCuesUnseenDot();
    closeCuesSheet();
  });
  document.querySelectorAll(".cues-play-btn").forEach((btn) => {
    btn.addEventListener("click", () => {
      clipPlayer.unlockFromGesture();
      const clip = btn.getAttribute("data-cue-clip");
      const tag = btn.getAttribute("data-play-tag") || ("cue:" + clip);
      clipPlayer.playUrl("cue:" + clip, "./audio/cues/" + clip + ".m4a?v=4.2.2", { playTag: tag });
    });
  });
  document.addEventListener("keydown", (ev) => {
    if (ev.key === "Escape" && !$("cues-sheet").classList.contains("hidden")) {
      closeCuesSheet();
    }
  });
  $("btn-calib-close").addEventListener("click", () => closeCalibSheet());
  $("calib-scrim").addEventListener("click", () => closeCalibSheet());
  $("calib-tab-track").addEventListener("click", () => { state.calibTab = "track"; renderCalibSheet(); });
  $("calib-tab-company").addEventListener("click", () => { state.calibTab = "company"; renderCalibSheet(); });
  $("btn-calib-apply").addEventListener("click", async () => {
    const targetPackId = findPackIdForSelection(state.calibDraftCompany, state.calibDraftTrack);
    await applyPackById(targetPackId);
    closeCalibSheet();
    announce("Calibration set to " + buildPillLabel(state.activePack, state.activeFreshness));
  });

  $("btn-next-prompt").addEventListener("click", () => {
    state.activePromptIdx += 1;
    renderDrillPromptHeader();
  });

  $("btn-edit-prompt").addEventListener("click", () => {
    $("drill-prompt-editor").classList.toggle("hidden");
  });

  $("btn-save-prompt").addEventListener("click", () => {
    const val = $("drill-prompt-input").value.trim();
    if (val) {
      const prompt = getCurrentPackPrompt();
      state.customPrompts[state.activePackId + ":" + prompt.id] = val;
      $("drill-prompt-display").textContent = val;
    }
    $("drill-prompt-editor").classList.add("hidden");
  });

  $("btn-save-session").addEventListener("click", saveCurrentSession);

  $("btn-add-watch").addEventListener("click", async () => {
    const word = $("watch-word").value.trim();
    const fix = $("watch-fix").value.trim();
    if (!word) return;
    await store.saveWatchItem({
      id: "w-" + Date.now(),
      word,
      fix: fix || "Crisp ending",
      addedAt: new Date().toISOString()
    });
    $("watch-word").value = "";
    $("watch-fix").value = "";
    state.watchlist = await store.listWatchItems();
    renderWatchlist();
  });

  $("btn-export-json").addEventListener("click", triggerExportJson);
  $("btn-import-json").addEventListener("click", () => $("import-file-input").click());
  $("import-file-input").addEventListener("change", async (e) => {
    const file = e.target.files && e.target.files[0];
    if (!file) return;
    try {
      const text = await file.text();
      const res = await store.importJson(text);
      state.sessions = await store.listSessions();
      state.watchlist = await store.listWatchItems();
      state.passageHistory = await store.getPassageHistory();
      state.benchmarkHistory = await store.getBenchmarkHistory();
      renderScorecard();
      showBanner("info", "Imported " + res.importedSessions + " sessions and " + res.importedWatch + " watch-list items.", [
        { label: "Dismiss", onClick: clearBanner }
      ]);
    } catch (err) {
      showBanner("block", "Import failed: " + (err && err.message ? err.message : "Invalid file."));
    }
    e.target.value = "";
  });

  $("btn-clear-data").addEventListener("click", async () => {
    const snap = await store.clearAllData();
    state.sessions = [];
    state.watchlist = [];
    state.passageHistory = [];
    state.benchmarkHistory = [];
    clipPlayer.clearCache();
    revokeTrackedUrls();
    state.warmupTake = null;
    state.take1 = null;
    state.take2 = null;
    state.closeRedoTake = null;
    state.closeRedoKept = false;
    state.dailyProgress = { warmupDone: false, warmupScore: null, drillDone: false, bestDrillScore: null, scorecardDone: false };
    updateStepCheckmarks();
    setWarmupView("ready");
    setDrillView("ready");
    renderScorecard();
    showUndo("Local data cleared.", async () => {
      await store.restoreSnapshot(snap);
      state.sessions = await store.listSessions();
      state.watchlist = await store.listWatchItems();
      state.passageHistory = await store.getPassageHistory();
      state.benchmarkHistory = await store.getBenchmarkHistory();
      renderScorecard();
    });
  });

  $("toggle-transcript").addEventListener("change", (e) => {
    state.transcriptOptIn = e.target.checked;
    savePrefs({ transcriptOptIn: state.transcriptOptIn });
    updatePrivacyCaption();
  });

  window.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && state.calibSheetOpen) {
      closeCalibSheet();
      return;
    }
    if (e.key === "Escape" && state.countdownActive) {
      cancelCountdown();
    }
  });
}

// ==========================================================================
// Deterministic Verification Hook (headless Chrome gate checks)
// ==========================================================================
window.__speechCoachTest = {
  async injectPcm(samples, sampleRate = 16000, opts = {}) {
    const slot = opts.slot || "warmup";
    const arr = samples instanceof Float32Array ? samples : new Float32Array(samples);
    const blob = encodeWavBlob(arr, sampleRate);
    await processCapturedAudio(
      slot,
      {
        blob,
        mimeType: "audio/wav",
        samples: arr,
        sampleRate,
        durationSec: arr.length / sampleRate,
        transcriptText: opts.transcriptText || "",
        transcriptStatus: opts.transcriptText ? "active" : "off"
      },
      { interruptedNotice: false, autoStopped: Boolean(opts.autoStopped) }
    );
    updateCtaButtons();
  },
  async seedBenchmarks(entries) {
    for (const e of entries) {
      state.benchmarkHistory = await store.saveBenchmarkTake(e);
    }
    if (state.mode === "scorecard") renderScorecard();
  },
  startMockRecording(slot = "warmup") {
    markRecordingStarted(slot);
    updateLevelMeter(slot === "warmup" ? "warmup-level-fill" : "drill-level-fill", -24);
  },
  stopMockRecording() {
    state.recording = false;
    state.activeSlot = null;
    if (state.timerInterval) clearInterval(state.timerInterval);
    stopPacerRaf();
    setWarmupModeToggleDisabled(false);
    updateCtaButtons();
  },
  triggerFreshRetake() {
    const prevId = state.currentPassage ? state.currentPassage.id : null;
    state.benchmarkMode = false;
    state.currentPassage = pickFreshPassage(prevId ? [prevId] : []);
    renderWarmupPassage();
    setWarmupView("ready");
    return state.currentPassage.id;
  },
  setMode(m) {
    setMode(m);
  },
  setWarmupMode(m) {
    setWarmupMode(m);
  },
  selectPassageById(id) {
    const found = WARMUP_PASSAGES.find((p) => p.id === id);
    if (!found) return false;
    state.benchmarkMode = false;
    state.currentPassage = found;
    renderWarmupPassage();
    initEchoForCurrentPassage();
    setWarmupView("ready");
    return true;
  },
  getFadeState() {
    return {
      warmupMode: state.warmupMode,
      promptId: getCurrentFadePrompt().id,
      promptIndex: state.fade.promptIndex,
      round: state.fade.round,
      view: state.fade.view,
      autoStop: state.fade.autoStop,
      playingCold: state.fade.playingCold,
      takesCompleted: state.fade.takes.filter(Boolean).length,
      summaries: state.fade.takes.map((t) => (t ? t.summary : null))
    };
  },
  getEchoState() {
    return {
      warmupMode: state.warmupMode,
      passageId: state.currentPassage ? state.currentPassage.id : null,
      phraseCount: state.echo.phrases.length,
      index: state.echo.index,
      view: state.echo.view,
      playingRole: state.echo.playingRole,
      takesCompleted: state.echo.takes.filter(Boolean).length,
      currentFix: state.echo.takes[state.echo.index] ? state.echo.takes[state.echo.index].fixResult : null
    };
  },
  echoGoComplete() {
    state.echo.view = "complete";
    renderEchoView();
  },
  getState() {
    return {
      mode: state.mode,
      weekday: state.weekday,
      pacerWpm: state.pacerWpm,
      cuesOn: state.cuesOn,
      autoStop: state.autoStop,
      benchmarkMode: state.benchmarkMode,
      passagePill: ($("passage-pill") || {}).textContent || null,
      countdownActive: state.countdownActive,
      passageId: state.currentPassage ? state.currentPassage.id : null,
      warmupInVerdict: state.warmupInVerdict,
      drillInVerdict: state.drillInVerdict,
      dailyProgress: state.dailyProgress,
      recording: state.recording,
      activeWordIdx: state.activeWordIdx,
      sessionsCount: state.sessions.length,
      watchlistCount: state.watchlist.length,
      benchmarkCount: state.benchmarkHistory.length
    };
  },
  openCalibSheet() { openCalibSheet(); },
  closeCalibSheet() { closeCalibSheet(); },
  async selectPack(packId, nowDateIso = null) {
    const dt = nowDateIso ? new Date(nowDateIso + "T12:00:00") : new Date();
    return applyPackById(packId, dt);
  },
  openCloseRedo() { openCloseRedo(); },
  openCompare() { renderCompareView(); },
  getV4State() {
    const take = state.take2 || state.take1;
    return {
      drillView: state.drillView,
      activePackId: state.activePackId,
      effectiveState: state.activeFreshness ? state.activeFreshness.effectiveState : null,
      calibSheetOpen: state.calibSheetOpen,
      selectedPinIdx: state.selectedPinIdx,
      pinsCount: take && take.metrics && take.metrics.pins ? take.metrics.pins.length : 0,
      closeRedoKept: state.closeRedoKept,
      objectUrlCount: state.objectUrls.length,
      bufferCacheSize: clipPlayer.bufferCache.size,
      clipPlayerActive: clipPlayer.isPlaying()
    };
  },
  getMetrics() {
    return {
      warmup: state.warmupTake ? { metrics: state.warmupTake.metrics, readiness: state.warmupTake.readiness } : null,
      take1: state.take1 ? { metrics: state.take1.metrics, readiness: state.take1.readiness } : null,
      take2: state.take2 ? { metrics: state.take2.metrics, readiness: state.take2.readiness } : null,
      closeRedo: state.closeRedoTake ? { metrics: state.closeRedoTake.metrics, readiness: state.closeRedoTake.readiness } : null
    };
  }
};

// ==========================================================================
// Init
// ==========================================================================
async function init() {
  const prefs = loadPrefs();
  state.pacerWpm = prefs.pacerWpm;
  state.mode = prefs.lastMode;
  state.transcriptOptIn = prefs.transcriptOptIn;
  state.autoStop = prefs.autoStop;
  state.cuesOn = prefs.cuesOn;

  const today = getTodayWeekday();
  state.weekday = today.weekday;
  state.isWeekend = today.isWeekend;

  await store.init();
  state.sessions = await store.listSessions();
  state.watchlist = await store.listWatchItems();
  state.passageHistory = await store.getPassageHistory();
  state.benchmarkHistory = await store.getBenchmarkHistory();
  state.dailyProgress = await store.getDailyProgress(todayKey());

  // v4.2: load persisted Warm-Up mode ("fade" default | "echo" | "full")
  state.warmupMode = loadWarmupMode();
  syncWarmupModeButtons(state.warmupMode);

  // v3.1: every page load = Fresh Randomized Warm-Up (never the passage last shown, 14-day cooldown).
  // First-time Phrase Echo load starts on flagship wp-01 ("Portfolio Cut") with bundled offline .m4a clips.
  state.benchmarkMode = false;
  const lastShown = loadLastShownPassage();
  state.lastShownPassageId = lastShown;
  const echoSeen = (() => {
    try { return localStorage.getItem(ECHO_SEEN_KEY) === "1"; } catch { return false; }
  })();
  if (state.warmupMode === "echo" && (!echoSeen || (!lastShown && state.passageHistory.length === 0))) {
    state.currentPassage = WARMUP_PASSAGES[0];
  } else {
    state.currentPassage = selectNextPassage(state.passageHistory, Date.now(), lastShown ? [lastShown] : []);
  }
  renderWarmupPassage();
  initEchoForCurrentPassage();

  document.querySelectorAll(".pace-btn").forEach((b) => {
    b.setAttribute("aria-pressed", Number(b.getAttribute("data-wpm")) === state.pacerWpm ? "true" : "false");
  });
  $("toggle-transcript").checked = state.transcriptOptIn;
  updatePrivacyCaption();
  applyAutoStopButtons();
  updateStepCheckmarks();

  state.manifest = await loadManifest();
  await applyPackById(prefs.packId || DEFAULT_PACK_ID);
  renderDrillContent();
  setWarmupView("ready");
  setDrillView("ready");
  bindEvents();
  updateCtaButtons();
  setMode(state.mode);
}

init();
