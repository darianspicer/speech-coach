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
  COUNTDOWN_SPEAK_MS
} from "./drills.js";
import { analyzeAudio, analyzeTranscriptText, computeReadinessScore, AutoStopDetector } from "./dsp.js";
import { SpeechRecorder, encodeWavBlob, isSpeechRecognitionSupported } from "./recorder.js";
import { store, loadPrefs, savePrefs, loadLastShownPassage, saveLastShownPassage, DEFAULT_PACER_WPM, PACER_WPM_OPTIONS } from "./storage.js";

const $ = (id) => document.getElementById(id);
const todayKey = () => new Date().toISOString().slice(0, 10);

const state = {
  mode: "warmup",
  weekday: "mon",
  isWeekend: false,
  pacerWpm: 140,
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

  // Verdict view flags (State D)
  warmupInVerdict: false,
  drillInVerdict: false,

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
  onInterrupted: handleRecordingInterrupted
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

function stopActiveAudio() {
  if (state.activeAudio) {
    try { state.activeAudio.pause(); } catch {}
    state.activeAudio = null;
  }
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
  const words = passage.paragraph.split(/\s+/);
  const baseMsPerWord = 60000 / state.pacerWpm;

  const rawWeights = words.map((w) => {
    const syl = estimateSyllables(w);
    let weight = 0.62 + syl * 0.25;
    // v3.1: longer breathing beat at sentence closes so the pacer doesn't rush into the next sentence
    if (/[.!?]["')\]]?$/.test(w)) weight += 1.6;
    else if (/[;—:]["')\]]?$/.test(w)) weight += 0.56;
    else if (/[,]["')\]]?$/.test(w)) weight += 0.36;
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
  if (b1) b1.setAttribute("aria-pressed", state.autoStop ? "true" : "false");
  if (b2) b2.setAttribute("aria-pressed", state.autoStop ? "true" : "false");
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
  state.benchmarkMode = false;
  state.currentPassage = pickFreshPassage();
  renderWarmupPassage();
  if (state.warmupInVerdict) setWarmupView("ready");
  announce("New random passage: " + passagePillLabel(state.currentPassage, false));
}

function renderDrillPromptHeader() {
  const drill = DRILLS[state.weekday] || DRILLS.mon;
  $("day-select").value = state.weekday;
  const baseScore = state.dailyProgress.warmupScore;
  const baselineText = baseScore !== null
    ? "Baseline: Warm-Up " + baseScore
    : "Baseline: not calibrated — Warm-Up first";
  $("drill-category").textContent = "Drill · " + drill.drillCategory + " · " + baselineText;

  const promptText = state.customPrompts[state.weekday] || drill.defaultPrompt;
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
  const isWarmup = state.activeSlot === "warmup";
  const fillId = isWarmup ? "warmup-level-fill" : "drill-level-fill";
  const statusEl = isWarmup ? $("warmup-rec-status") : $("drill-status");

  if (state.autoStop && state.autoStopDetector && !state.autoStopTriggered) {
    const res = state.autoStopDetector.update({ db, nowSec: elapsedSec });
    if (res.state === "stopped") {
      state.autoStopTriggered = true;
      updateCountdownTrack(fillId, 1);
      if (statusEl) statusEl.textContent = "Grading…";
      finishRecording({ autoStopped: true });
      return;
    }
    if (res.state === "finishing") {
      updateCountdownTrack(fillId, res.progress);
      if (statusEl) {
        statusEl.textContent = "Finishing in " + res.remainingSec.toFixed(1) + "s · keep talking";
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
        statusEl.textContent = isWarmup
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

// ==========================================================================
// Dock & Stage State Views (A Ready / B Recording / C Analyzing / D Verdict)
// ==========================================================================
function setWarmupView(view) {
  const stage = $("warmup-stage");
  const isVerdict = view === "verdict";
  const isRec = view === "recording" || view === "analyzing";
  state.warmupInVerdict = isVerdict;

  if (stage) {
    stage.classList.toggle("is-verdict", isVerdict);
    if (isVerdict) stage.scrollTop = 0;
  }

  $("warmup-chrome").classList.toggle("hidden", isVerdict);
  $("warmup-reading-wrap").classList.toggle("hidden", isVerdict);
  $("warmup-verdict").classList.toggle("hidden", !isVerdict);

  $("warmup-controls-ready").classList.toggle("hidden", isRec || isVerdict);
  $("warmup-controls-rec").classList.toggle("hidden", !isRec);
  $("warmup-controls-verdict").classList.toggle("hidden", !isVerdict);

  $("warmup-cta-single").classList.toggle("hidden", isVerdict);
  $("warmup-cta-pair").classList.toggle("hidden", !isVerdict);
}

function setDrillView(view) {
  const stage = $("drill-stage");
  const isVerdict = view === "verdict";
  state.drillInVerdict = isVerdict;

  if (stage) {
    stage.classList.toggle("is-verdict", isVerdict);
    if (isVerdict) stage.scrollTop = 0;
  }

  $("drill-prompt-wrap").classList.toggle("hidden", isVerdict);
  $("drill-verdict").classList.toggle("hidden", !isVerdict);
  $("drill-cta-single").classList.toggle("hidden", isVerdict);
  $("drill-cta-pair").classList.toggle("hidden", !isVerdict);
}

function startTimerLoop(slot) {
  if (state.timerInterval) clearInterval(state.timerInterval);
  const maxSec = slot === "warmup" ? 120 : 180;
  state.timerInterval = setInterval(() => {
    const elapsed = (performance.now() - state.recStartMs) / 1000;
    if (slot === "warmup") {
      $("warmup-rec-timer").textContent = formatTime(elapsed);
      $("warmup-timer").textContent = formatTime(Math.max(0, maxSec - elapsed));
    } else {
      $("drill-timer").textContent = formatTime(elapsed);
    }
    if (elapsed >= maxSec) {
      finishRecording({ autoStopped: true });
    }
  }, 200);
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
      wBtn.textContent = "Stop";
      wBtn.classList.add("is-recording");
      wBtn.disabled = false;
      dBtn.disabled = true;
    } else {
      dBtn.textContent = "Stop";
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

  if (slot === "warmup") {
    const timeline = getPacerTimeline();
    const expectedReadSec = timeline.totalMs / 1000;
    state.autoStopDetector = new AutoStopDetector({ mode: "warmup", expectedReadSec });
    setWarmupView("recording");
    $("warmup-rec-status").textContent = state.autoStop
      ? "Recording · auto-stop 1.8s"
      : "Recording · tap Stop when done";
    $("warmup-rec-timer").textContent = "0:00";
    startPacerRaf();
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

  if (state.timerOnlyMode) {
    const dur = Number(((performance.now() - state.recStartMs) / 1000).toFixed(1));
    updateCtaButtons();
    if (slot === "warmup") {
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
    completedReadAloud: isWarmup,
    transcriptText,
    transcriptStatus: capture.transcriptStatus,
    transcriptAnalysis,
    metrics,
    readiness
  };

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
  } else if (slot === "take1") {
    state.take1 = take;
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

function renderDrillVerdict(which) {
  const take = which === "take2" ? state.take2 : state.take1;
  if (!take) {
    setDrillView("ready");
    return;
  }
  const r = take.readiness;
  const kicker = which === "take2"
    ? "Drill · Take 2 — improved rep"
    : "Drill · Take 1 — unscripted baseline";

  let deltaHtml = "";
  const wuScore = state.dailyProgress.warmupScore;
  if (r.score !== null && wuScore !== null) {
    const diff = r.score - wuScore;
    const sign = diff >= 0 ? "+" : "−";
    deltaHtml = '<span class="verdict-delta">vs Warm-Up ' + sign + Math.abs(diff) + "</span>";
  }

  let subline = "";
  let extraDetailsHtml = "";
  if (which === "take2" && state.take1 && state.take1.readiness && state.take1.readiness.score !== null && r.score !== null) {
    const d = r.score - state.take1.readiness.score;
    const sign = d >= 0 ? "+" : "−";
    subline = "Take 1 " + state.take1.readiness.score + " → Take 2 " + r.score + " (" + sign + Math.abs(d) + ")";
    extraDetailsHtml =
      '<p class="caption"><strong>Take 1 playback</strong></p>' +
      '<audio controls src="' + trackUrl(state.take1.blob) + '" aria-label="Take 1 playback"></audio>';
  }

  const el = $("drill-verdict");
  el.innerHTML = renderVerdictMarkup({ take, kicker, deltaHtml, subline, extraDetailsHtml });
  bindVerdictPlayback(el);

  setDrillView("verdict");
  $("drill-status").textContent = (which === "take2" ? "Take 2" : "Take 1") + (take.autoStopped ? " · auto-stopped" : "");
  $("drill-timer").textContent = take.metrics.durationSec + "s";

  const leftBtn = $("btn-drill-left");
  const rightBtn = $("btn-drill-right");
  const isBoardReady = r.verdict === "board-ready";

  if (which === "take1") {
    if (isBoardReady) {
      leftBtn.className = "btn-cta-secondary";
      leftBtn.textContent = "Retake Take 1";
      rightBtn.className = "btn-cta";
      rightBtn.textContent = "Record Take 2 →";
    } else {
      leftBtn.className = "btn-cta";
      leftBtn.textContent = "Retake Take 1";
      rightBtn.className = "btn-cta-secondary";
      rightBtn.textContent = "Record Take 2 →";
    }
  } else {
    if (isBoardReady) {
      leftBtn.className = "btn-cta-secondary";
      leftBtn.textContent = "Retake Take 2";
      rightBtn.className = "btn-cta";
      rightBtn.textContent = "3 Scorecard →";
    } else {
      leftBtn.className = "btn-cta";
      leftBtn.textContent = "Retake Take 2";
      rightBtn.className = "btn-cta-secondary";
      rightBtn.textContent = "3 Scorecard →";
    }
  }

  ensureZeroScrollVerdict($("drill-stage"), el);
}

// Retake Warm-Up: ALWAYS serve a fresh passage from the 20-passage 14-day pool (Sage Research)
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
    if (state.recording && (state.activeSlot === "take1" || state.activeSlot === "take2")) {
      finishRecording();
    } else {
      beginRecording(!state.take1 ? "take1" : "take2");
    }
  });

  // Drill Verdict side-by-side CTAs
  $("btn-drill-left").addEventListener("click", () => {
    const slot = state.take2 ? "take2" : "take1";
    setDrillView("ready");
    beginRecording(slot);
  });
  $("btn-drill-right").addEventListener("click", () => {
    if (!state.take2) {
      setDrillView("ready");
      beginRecording("take2");
    } else {
      setMode("scorecard");
    }
  });

  $("btn-edit-prompt").addEventListener("click", () => {
    $("drill-prompt-editor").classList.toggle("hidden");
  });

  $("btn-save-prompt").addEventListener("click", () => {
    const val = $("drill-prompt-input").value.trim();
    if (val) {
      state.customPrompts[state.weekday] = val;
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
    state.warmupTake = null;
    state.take1 = null;
    state.take2 = null;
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
  getMetrics() {
    return {
      warmup: state.warmupTake ? { metrics: state.warmupTake.metrics, readiness: state.warmupTake.readiness } : null,
      take1: state.take1 ? { metrics: state.take1.metrics, readiness: state.take1.readiness } : null,
      take2: state.take2 ? { metrics: state.take2.metrics, readiness: state.take2.readiness } : null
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

  // v3.1: every page load = Fresh Randomized Warm-Up (never the passage last shown, 14-day cooldown).
  state.benchmarkMode = false;
  const lastShown = loadLastShownPassage();
  state.lastShownPassageId = lastShown;
  state.currentPassage = selectNextPassage(state.passageHistory, Date.now(), lastShown ? [lastShown] : []);

  document.querySelectorAll(".pace-btn").forEach((b) => {
    b.setAttribute("aria-pressed", Number(b.getAttribute("data-wpm")) === state.pacerWpm ? "true" : "false");
  });
  $("toggle-transcript").checked = state.transcriptOptIn;
  updatePrivacyCaption();
  applyAutoStopButtons();
  updateStepCheckmarks();

  renderDrillContent();
  setWarmupView("ready");
  setDrillView("ready");
  bindEvents();
  updateCtaButtons();
  setMode(state.mode);
}

init();
