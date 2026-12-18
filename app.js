// Speech Coach v2 — Mobile-First 60fps Teleprompter & Studio Controller
// Zero hardcoded hex colors; zero external dependencies; zero speaker audio during recording.

import { DRILLS, RUBRIC_DIMENSIONS, getTodayWeekday, countWords } from "./drills.js";
import { analyzeAudio, analyzeTranscriptText } from "./dsp.js";
import { SpeechRecorder, encodeWavBlob, isSpeechRecognitionSupported } from "./recorder.js";
import { store, loadPrefs, savePrefs } from "./storage.js";

const FOOTER_LOCAL = "On-device audio. Nothing uploaded.";
const FOOTER_TRANSCRIPT_ON = "Transcript on: browser speech service processes audio.";

const state = {
  mode: "warmup",
  weekday: "mon",
  isWeekend: false,
  pacerWpm: 155,
  cuesOn: true,
  transcriptOptIn: false,
  micExplainerAck: false,
  timerOnlyMode: false,
  recording: false,
  countingDown: false,
  countdownTimer: null,
  micGrantedOnce: false,
  recordingSlot: null, // warmup | take1 | take2
  sessionId: "sess-" + Date.now(),
  customPrompts: {},
  warmupTake: null,
  take1: null,
  take2: null,
  selfRatings: { speed: null, crispness: null, energy: null, phrasing: null },
  suggestionDismissed: false,
  sessions: [],
  watchlist: [],
  objectUrls: [],
  undoTimer: null,
  rafId: null,
  timerInterval: null,
  recStartMs: 0,
  activeWordIdx: -1,
  lastScrolledLineY: -1
};

const $ = (id) => document.getElementById(id);

const recorder = new SpeechRecorder({
  onFrame: handleLiveFrame,
  onInterrupted: handleRecordingInterrupted,
  onTranscriptStatus: (st) => {
    if (st === "unavailable" || st === "partial") {
      showBanner("info", "Acoustic-only mode — live transcript unavailable.", [
        { label: "Dismiss", onClick: clearBanner }
      ]);
    }
  }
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
  const rem = s % 60;
  return m + ":" + String(rem).padStart(2, "0");
}

function trackUrl(blob) {
  if (!blob) return "";
  const u = URL.createObjectURL(blob);
  state.objectUrls.push(u);
  return u;
}

// Estimate spoken syllables per word (vowel-group heuristic, min 1).
export function estimateSyllables(word) {
  const clean = String(word || "")
    .toLowerCase()
    .replace(/[^a-z]/g, "");
  if (!clean) return 1;
  if (clean.length <= 3) return 1;
  let s = clean.replace(/(?:[^laeiouy]es|ed|[^laeiouy]e)$/, "");
  s = s.replace(/^y/, "");
  const groups = s.match(/[aeiouy]{1,2}/g);
  return Math.max(1, groups ? groups.length : 1);
}

// Precomputed syllable-weighted word timeline with natural punctuation breath holds,
// scaled so the full passage matches the selected WPM (140 / 155 / 170).
let timelineCache = { key: "", ends: [], total: 0 };
function getPacerTimeline() {
  const drill = DRILLS[state.weekday] || DRILLS.mon;
  const key = state.weekday + "|" + state.pacerWpm;
  if (timelineCache.key === key) return timelineCache;

  const words = drill.paragraph.split(/\s+/);
  const totalSec = (words.length / state.pacerWpm) * 60;

  // Natural breath holds in seconds
  const holds = words.map((w) => {
    if (/[.!?]["')\]]?$/.test(w)) return 0.28;
    if (/[—;:]["')\]]?$/.test(w)) return 0.18;
    if (/[,]["')\]]?$/.test(w)) return 0.14;
    return 0;
  });
  const totalHoldSec = holds.reduce((a, b) => a + b, 0);
  const speakingBudgetSec = Math.max(totalSec * 0.45, totalSec - totalHoldSec);

  const weights = words.map((w) => 0.45 + 0.55 * estimateSyllables(w));
  const weightSum = weights.reduce((a, b) => a + b, 0) || 1;

  const rawDurs = words.map((_, i) => (weights[i] / weightSum) * speakingBudgetSec + holds[i]);
  const rawSum = rawDurs.reduce((a, b) => a + b, 0) || 1;
  const scale = totalSec / rawSum;

  const ends = [];
  let acc = 0;
  for (let i = 0; i < rawDurs.length; i++) {
    acc += rawDurs[i] * scale;
    ends.push(acc);
  }
  timelineCache = { key, ends, total: totalSec };
  return timelineCache;
}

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
  const cls =
    kind === "block"
      ? "banner banner-block"
      : kind === "warn"
        ? "banner banner-warn"
        : kind === "ok"
          ? "banner banner-ok"
          : "banner banner-info";
  slot.innerHTML = "";
  const wrap = document.createElement("div");
  wrap.className = cls;
  wrap.setAttribute("role", kind === "block" || kind === "warn" ? "alert" : "status");

  const p = document.createElement("div");
  p.textContent = text;
  wrap.appendChild(p);

  if (actions.length) {
    const row = document.createElement("div");
    row.className = "banner-actions";
    for (const act of actions) {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "btn-secondary";
      btn.textContent = act.label;
      btn.addEventListener("click", act.onClick);
      row.appendChild(btn);
    }
    wrap.appendChild(row);
  }
  slot.appendChild(wrap);
  announce(text);
}

function showUndo(message, onUndo) {
  clearTimeout(state.undoTimer);
  const slot = $("undo-slot");
  if (!slot) return;
  slot.classList.remove("hidden");
  slot.innerHTML = "";
  const wrap = document.createElement("div");
  wrap.className = "banner banner-info";
  wrap.setAttribute("role", "status");
  const span = document.createElement("div");
  span.textContent = message;
  const row = document.createElement("div");
  row.className = "banner-actions";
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
  row.appendChild(btn);
  wrap.appendChild(span);
  wrap.appendChild(row);
  slot.appendChild(wrap);
  state.undoTimer = setTimeout(() => {
    slot.classList.add("hidden");
    slot.innerHTML = "";
  }, 5000);
}

function placeStatusSlots() {
  const slot = $("banner-slot");
  const undo = $("undo-slot");
  if (!slot || !undo) return;
  if (state.mode === "warmup") {
    const legend = $("cue-legend");
    if (legend && legend.parentNode) {
      legend.after(slot);
      slot.after(undo);
    }
  } else if (state.mode === "drill") {
    const editor = $("drill-prompt-editor");
    if (editor && editor.parentNode) {
      editor.after(slot);
      slot.after(undo);
    }
  } else {
    const inner = document.querySelector("#panel-scorecard .scorecard-inner");
    if (inner) {
      inner.prepend(undo);
      inner.prepend(slot);
    }
  }
}

function updatePrivacyCaption() {
  const footer = $("privacy-footer");
  const disc = $("transcript-disclosure");
  const toggle = $("toggle-transcript");
  if (toggle) toggle.checked = state.transcriptOptIn;
  if (footer) footer.textContent = state.transcriptOptIn ? FOOTER_TRANSCRIPT_ON : FOOTER_LOCAL;
  if (disc) disc.classList.toggle("hidden", !state.transcriptOptIn);
}

function setMode(mode) {
  if (state.recording) {
    showBanner("warn", "Stop recording before switching tabs.", [
      { label: "Dismiss", onClick: clearBanner }
    ]);
    return;
  }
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
  if (mode === "scorecard") renderScorecard();
}

function applyCuesClass() {
  const stage = $("warmup-stage");
  const btn = $("btn-cues");
  if (stage) stage.classList.toggle("cues-off", !state.cuesOn);
  if (btn) btn.setAttribute("aria-pressed", state.cuesOn ? "true" : "false");
}

function renderDrillContent() {
  const drill = DRILLS[state.weekday] || DRILLS.mon;
  $("day-select").value = state.weekday;

  const words = drill.paragraph.split(/\s+/);
  const stressSet = new Set((drill.stressWords || []).map((s) => s.toLowerCase()));
  const downSentences = new Set(drill.downCloseSentences || []);

  let sentenceIdx = 0;
  const htmlParts = [];
  for (let idx = 0; idx < words.length; idx++) {
    const w = words[idx];
    const isStress = stressSet.has(w.toLowerCase());
    const cls = isStress ? "pacer-word cue-stress" : "pacer-word";
    let tokenHtml = '<span class="' + cls + '" data-widx="' + idx + '">' + escapeHtml(w) + "</span>";

    // Inline vocal intonation & breath cues (hidden cleanly when Cues = off)
    if (/[.!?]["')\]]?$/.test(w)) {
      if (downSentences.has(sentenceIdx) && !w.endsWith("?")) {
        tokenHtml += '<span class="cue-down" aria-hidden="true">↓</span>';
      }
      sentenceIdx++;
    } else if (/[,;:—]["')\]]?$/.test(w)) {
      tokenHtml += '<span class="cue-pause" aria-hidden="true">·</span>';
    }
    htmlParts.push(tokenHtml);
  }

  $("warmup-paragraph").innerHTML = htmlParts.join(" ");
  state.activeWordIdx = -1;
  state.lastScrolledLineY = -1;
  applyCuesClass();

  // Drill prompt
  $("drill-category").textContent = drill.drillCategory;
  const promptText = state.customPrompts[state.weekday] || drill.defaultPrompt;
  $("drill-prompt-display").textContent = promptText;
  $("drill-prompt-input").value = promptText;
}

// Strictly 1 active word at a time, driven by requestAnimationFrame (60fps).
function setPacerWord(idx) {
  const container = $("warmup-paragraph");
  if (!container) return;
  const spans = container.querySelectorAll(".pacer-word");
  if (idx < 0) {
    spans.forEach((el) => {
      el.classList.remove("is-active", "is-spoken");
    });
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

  // Smooth auto-scroll keeping the active line in the upper-middle focal band (~35% from top)
  const stage = $("warmup-stage");
  const activeEl = spans[clamped];
  if (stage && activeEl) {
    const lineY = activeEl.offsetTop;
    if (Math.abs(lineY - state.lastScrolledLineY) > 10) {
      state.lastScrolledLineY = lineY;
      const focalOffset = stage.clientHeight * 0.34;
      const targetTop = Math.max(0, lineY - focalOffset);
      if (Math.abs(stage.scrollTop - targetTop) > 18) {
        stage.scrollTo({ top: targetTop, behavior: "smooth" });
      }
    }
  }
}

function stopPacerRaf() {
  if (state.rafId !== null) {
    cancelAnimationFrame(state.rafId);
    state.rafId = null;
  }
}

function startPacerRaf() {
  stopPacerRaf();
  const { ends } = getPacerTimeline();
  const tick = () => {
    if (!state.recording || state.countingDown || state.recordingSlot !== "warmup") {
      state.rafId = null;
      return;
    }
    const elapsedSec = (performance.now() - state.recStartMs) / 1000;
    let idx = 0;
    while (idx < ends.length - 1 && elapsedSec >= ends[idx]) {
      idx++;
    }
    setPacerWord(idx);
    state.rafId = requestAnimationFrame(tick);
  };
  state.rafId = requestAnimationFrame(tick);
}

// Thin 3px live mic-level bar integrated into the top edge of the bottom dock.
function updateLevelMeter(id, db) {
  const el = $(id);
  if (!el) return;
  const pct = db == null ? 0 : Math.max(0, Math.min(100, ((db + 60) / 55) * 100));
  el.style.width = pct.toFixed(1) + "%";
  el.classList.toggle("level-live", db != null && db > -50);
}

function handleLiveFrame({ db }) {
  const isWarmup = state.recordingSlot === "warmup";
  updateLevelMeter(isWarmup ? "warmup-level-fill" : "drill-level-fill", db);
}

async function handleRecordingInterrupted() {
  if (!state.recording) return;
  if (state.countingDown) {
    await cancelCountdown();
    return;
  }
  await finishRecording({ interruptedNotice: true });
}

function startTimerLoop(slot) {
  clearInterval(state.timerInterval);
  state.recStartMs = performance.now();
  if (slot === "warmup") {
    setPacerWord(0);
    startPacerRaf();
  }
  state.timerInterval = setInterval(() => {
    const elapsedSec = (performance.now() - state.recStartMs) / 1000;
    if (state.countingDown) return;
    if (slot === "warmup") {
      const rem = Math.max(0, 120 - elapsedSec);
      $("warmup-timer").textContent = formatTime(rem);
    } else {
      $("drill-timer").textContent = formatTime(elapsedSec);
    }
  }, 250);
}

function updateCtaButtons() {
  const wBtn = $("btn-warmup-cta");
  const dBtn = $("btn-drill-cta");

  if (state.countingDown && state.recordingSlot === "warmup") {
    wBtn.textContent = "Start now";
    wBtn.classList.remove("is-recording");
  } else if (state.recording && state.recordingSlot === "warmup") {
    wBtn.innerHTML = '<span class="stop-square" aria-hidden="true"></span> Stop';
    wBtn.classList.add("is-recording");
  } else {
    wBtn.textContent = state.timerOnlyMode ? "Start (timer)" : "Start Warm-up";
    wBtn.classList.remove("is-recording");
  }

  if (state.recording && (state.recordingSlot === "take1" || state.recordingSlot === "take2")) {
    dBtn.innerHTML = '<span class="stop-square" aria-hidden="true"></span> Stop';
    dBtn.classList.add("is-recording");
    $("drill-status").textContent = "Recording";
  } else if (!state.take1) {
    dBtn.textContent = state.timerOnlyMode ? "Start Take 1" : "Record Take 1";
    dBtn.classList.remove("is-recording");
    $("drill-status").textContent = "Take 1";
  } else if (!state.take2) {
    dBtn.textContent = state.timerOnlyMode ? "Start Take 2" : "Record Take 2";
    dBtn.classList.remove("is-recording");
    $("drill-status").textContent = "Take 2";
  } else {
    dBtn.textContent = "Re-record Take 2";
    dBtn.classList.remove("is-recording");
    $("drill-status").textContent = "Compare ready";
  }
}

function hideCountdown() {
  clearTimeout(state.countdownTimer);
  state.countdownTimer = null;
  state.countingDown = false;
  const cd = $("warmup-countdown");
  if (cd) cd.classList.add("hidden");
}

function runReadyCountdown(slot, onDone) {
  const cd = $("warmup-countdown");
  const num = $("warmup-countdown-num");
  state.countingDown = true;
  const steps = ["3", "2", "1"];
  const stepMs = state.micGrantedOnce ? 600 : 700;
  let i = 0;
  if (slot === "warmup" && cd) {
    cd.classList.remove("hidden");
    if (num) num.textContent = steps[0];
  }
  updateCtaButtons();
  announce("Ready. Three, two, one.");
  const tick = () => {
    if (!state.countingDown) return;
    i++;
    if (i < steps.length) {
      if (num) num.textContent = steps[i];
      state.countdownTimer = setTimeout(tick, stepMs);
    } else {
      hideCountdown();
      onDone();
    }
  };
  state.countdownTimer = setTimeout(tick, stepMs);
}

async function cancelCountdown() {
  const slot = state.recordingSlot;
  hideCountdown();
  stopPacerRaf();
  clearInterval(state.timerInterval);
  state.recording = false;
  state.recordingSlot = null;
  if (!state.timerOnlyMode) {
    try {
      await recorder.stop();
    } catch {
      // ignore
    }
  }
  updateLevelMeter(slot === "warmup" ? "warmup-level-fill" : "drill-level-fill", null);
  $("warmup-timer").textContent = "2:00";
  setPacerWord(-1);
  updateCtaButtons();
}

function markRecordingStarted(slot) {
  state.recording = true;
  state.recordingSlot = slot;
  updateCtaButtons();
  startTimerLoop(slot);
  announce("Recording");
}

async function beginRecording(slot) {
  clearBanner();
  if (!state.timerOnlyMode) recorder.unlockFromGesture();

  if (slot === "warmup") {
    const stage = $("warmup-stage");
    if (stage) stage.scrollTo({ top: 0, behavior: "auto" });
  }

  if (slot === "take2" && state.take2) {
    const prevTake2 = state.take2;
    state.take2 = null;
    showUndo("Take 2 replaced.", async () => {
      state.take2 = prevTake2;
      renderDrillResults();
      updateCtaButtons();
    });
  }

  if (state.timerOnlyMode) {
    state.recordingSlot = slot;
    if (slot === "warmup") {
      state.recording = true;
      runReadyCountdown(slot, () => markRecordingStarted(slot));
    } else {
      markRecordingStarted(slot);
    }
    return;
  }

  try {
    await recorder.start({ enableTranscript: state.transcriptOptIn });
    state.micGrantedOnce = true;
    state.micExplainerAck = true;
    state.recording = true;
    state.recordingSlot = slot;
    if (slot === "warmup") {
      runReadyCountdown(slot, () => markRecordingStarted(slot));
    } else {
      markRecordingStarted(slot);
    }
  } catch (err) {
    handleMicError(err);
  }
}

function handleMicError(err) {
  const name = (err && (err.code || err.name)) || "";
  if (name === "INSECURE_CONTEXT") {
    showBanner("block", "Mic requires HTTPS or localhost.", [
      { label: "Timer only", onClick: activateTimerOnly }
    ]);
  } else if (name === "NotAllowedError" || name === "PermissionDeniedError") {
    showBanner("block", "Mic blocked. Allow Microphone in Safari Settings, then retry.", [
      { label: "Retry", onClick: () => clearBanner() },
      { label: "Timer only", onClick: activateTimerOnly }
    ]);
  } else if (name === "NotFoundError" || name === "NotReadableError") {
    showBanner("block", "No microphone found.", [
      { label: "Timer only", onClick: activateTimerOnly }
    ]);
  } else {
    showBanner("block", "Mic error: " + (err && err.message ? err.message : "unknown"), [
      { label: "Timer only", onClick: activateTimerOnly }
    ]);
  }
}

function activateTimerOnly() {
  state.timerOnlyMode = true;
  clearBanner();
  updateCtaButtons();
  showBanner("info", "Timer only — no audio scoring.", [
    {
      label: "Use mic",
      onClick: () => {
        state.timerOnlyMode = false;
        clearBanner();
        updateCtaButtons();
      }
    }
  ]);
}

async function finishRecording({ interruptedNotice = false } = {}) {
  if (state.countingDown) {
    const cdSlot = state.recordingSlot;
    hideCountdown();
    markRecordingStarted(cdSlot);
    return;
  }
  const slot = state.recordingSlot;
  stopPacerRaf();
  clearInterval(state.timerInterval);
  state.recording = false;
  state.recordingSlot = null;
  setPacerWord(-1);

  if (state.timerOnlyMode) {
    updateCtaButtons();
    announce("Stopped");
    return;
  }

  const capture = await recorder.stop();
  updateLevelMeter(slot === "warmup" ? "warmup-level-fill" : "drill-level-fill", null);
  updateCtaButtons();
  announce("Stopped");
  if (!capture) return;

  await processCapturedAudio(slot, capture, { interruptedNotice });
}

async function processCapturedAudio(slot, capture, { interruptedNotice = false } = {}) {
  const drill = DRILLS[state.weekday] || DRILLS.mon;
  const scriptWordCount = slot === "warmup" ? countWords(drill.paragraph) : 0;
  const metrics = analyzeAudio(capture.pcm, capture.sampleRate, {
    scriptWordCount,
    completedReadAloud: false,
    transcript: capture.transcript || ""
  });

  const transcriptAnalysis = capture.transcript
    ? analyzeTranscriptText(capture.transcript, slot === "warmup" ? drill.paragraph : "")
    : null;

  const take = {
    id: "take-" + slot + "-" + Date.now(),
    sessionId: state.sessionId,
    slot,
    drillId: state.weekday + "-" + slot,
    createdAt: new Date().toISOString(),
    blob: capture.blob,
    mimeType: capture.mimeType,
    bytes: capture.bytes,
    durationMs: capture.durationMs,
    metrics,
    transcript: capture.transcript || "",
    transcriptStatus: capture.transcriptStatus || (state.transcriptOptIn ? "unavailable" : "off"),
    transcriptAnalysis,
    completedReadAloud: false
  };

  try {
    await store.saveTake(take);
  } catch {
    showBanner("block", "Storage full. Export data and clear space.", [
      { label: "Export", onClick: triggerExportJson }
    ]);
  }

  if (interruptedNotice) {
    showBanner("warn", "Paused in background. Partial take kept.", [
      { label: "Keep", onClick: clearBanner },
      { label: "Retry", onClick: () => { clearBanner(); beginRecording(slot); } }
    ]);
  } else if (metrics.reliable) {
    clearBanner();
  } else {
    showBanner("warn", metrics.guardReason || "Not enough speech to score.", [
      { label: "Retry", onClick: () => { clearBanner(); beginRecording(slot); } }
    ]);
  }

  if (slot === "warmup") {
    state.warmupTake = take;
    renderWarmupResult();
    const res = $("warmup-result");
    if (res) res.scrollIntoView({ block: "nearest", behavior: "smooth" });
  } else if (slot === "take1") {
    state.take1 = take;
    renderDrillResults();
  } else if (slot === "take2") {
    state.take2 = take;
    renderDrillResults();
  }
  updateCtaButtons();
}

function pacePill(metrics) {
  if (!metrics.reliable) return '<span class="pill pill-warn">Low signal</span>';
  if (metrics.paceZone === "in-range") return '<span class="pill pill-ok">On pace</span>';
  if (metrics.paceZone === "caution") return '<span class="pill pill-warn">Near pace</span>';
  return '<span class="pill pill-block">Off pace</span>';
}

function buildTopFix(metrics) {
  if (!metrics.reliable) return metrics.guardReason || "Re-record closer to the mic.";
  if (metrics.rushedStretch) return "Drop a clean 1s pause every 15s.";
  if (metrics.trailingOff) return "Hold volume through the final word.";
  if (metrics.displayWpm > 155) return "Ease back toward 145 WPM; pause at periods.";
  if (metrics.displayWpm < 135) return "Lift pace slightly toward 145 WPM.";
  if (metrics.monotone) return "Punch key verbs with more pitch contrast.";
  if (metrics.uptalkCue) return "Drop pitch at sentence closes.";
  return "Sharp take — lock final consonants on Take 2.";
}

function renderMetricsGrid(take) {
  const m = take.metrics;
  if (!m.reliable) {
    return (
      '<div class="banner banner-warn"><strong>Cannot score.</strong> ' +
      escapeHtml(m.guardReason || "Not enough speech.") +
      "</div>"
    );
  }

  const paceVal = m.wpmSource.startsWith("≈") ? "≈ " + m.displayWpm + " WPM" : m.displayWpm + " WPM";
  const pitchLabel = m.monotone ? "Flat (" + m.pitchSpreadSt + " st)" : m.pitchSpreadSt + " st";
  const inflectionText =
    m.clauseCount > 0
      ? m.risingEndings + "/" + m.clauseCount + " rose" + (m.uptalkCue ? " · uptalk" : "")
      : "—";
  const endEnergyText = m.endEnergyPctVsMedian + "% vs median" + (m.trailingOff ? " · trailing" : "");

  const noisyBadge = m.noisyWarning
    ? '<div class="noisy-note-row"><span class="pill pill-warn">Noisy room — approximate</span></div>'
    : "";

  return (
    noisyBadge +
    '<div class="metric-grid">' +
    '<div class="metric-box">' +
      '<span class="metric-label">Pace ' + pacePill(m) + "</span>" +
      '<span class="metric-value">' + escapeHtml(paceVal) + "</span>" +
      '<span class="caption">' + escapeHtml(m.wpmSource) + "</span>" +
    "</div>" +
    '<div class="metric-box">' +
      '<span class="metric-label">Pauses</span>' +
      '<span class="metric-value">' + m.pauseCount + " (" + m.intentionalPauseCount + " beats)</span>" +
      '<span class="caption">' + (m.rushedStretch ? "Rushed >18s" : "Avg " + m.avgPauseSec + "s") + "</span>" +
    "</div>" +
    '<div class="metric-box">' +
      '<span class="metric-label">Pitch</span>' +
      '<span class="metric-value">' + escapeHtml(pitchLabel) + "</span>" +
      '<span class="caption">' + escapeHtml(inflectionText) + "</span>" +
    "</div>" +
    '<div class="metric-box">' +
      '<span class="metric-label">Close energy</span>' +
      '<span class="metric-value">' + escapeHtml(endEnergyText) + "</span>" +
      '<span class="caption">' + m.avgDropDb + " dB</span>" +
    "</div>" +
    "</div>"
  );
}

function renderWarmupResult() {
  const card = $("warmup-result");
  const take = state.warmupTake;
  if (!take) {
    card.classList.add("hidden");
    return;
  }
  const audioUrl = trackUrl(take.blob);
  const m = take.metrics;

  card.classList.remove("hidden");
  card.innerHTML =
    '<div class="card-header">' +
      '<h2 class="section-heading">Warm-Up Take</h2>' +
      '<span class="caption mono">' + m.durationSec + "s</span>" +
    "</div>" +
    renderMetricsGrid(take) +
    '<p class="caption"><strong>Fix:</strong> ' + escapeHtml(buildTopFix(m)) + "</p>" +
    '<audio controls src="' + audioUrl + '" aria-label="Warm-up playback"></audio>' +
    '<div class="action-row">' +
      '<label class="toggle-label"><input id="chk-finished-warmup" type="checkbox" ' + (take.completedReadAloud ? "checked" : "") + " />" +
      "<span>Finished full passage</span></label>" +
      '<button id="btn-go-drill" class="btn-secondary" type="button">Drill →</button>' +
    "</div>";

  const chk = $("chk-finished-warmup");
  if (chk) {
    chk.addEventListener("change", () => {
      take.completedReadAloud = chk.checked;
      if (chk.checked && take.metrics.scriptWpm) {
        take.metrics.displayWpm = take.metrics.scriptWpm;
        take.metrics.wpmSource = "exact script WPM";
      } else {
        take.metrics.displayWpm = take.metrics.estimatedWpm;
        take.metrics.wpmSource = "≈ WPM · acoustic estimate";
      }
      renderWarmupResult();
    });
  }
  const goBtn = $("btn-go-drill");
  if (goBtn) goBtn.addEventListener("click", () => setMode("drill"));
}

function bindSingleActiveAudio(container) {
  const audios = container.querySelectorAll("audio");
  audios.forEach((a) => {
    a.addEventListener("play", () => {
      audios.forEach((other) => {
        if (other !== a && !other.paused) other.pause();
      });
    });
  });
}

function renderDrillResults() {
  const t1Card = $("drill-take1-card");
  const cmpCard = $("drill-compare-card");

  if (!state.take1) {
    t1Card.classList.add("hidden");
    cmpCard.classList.add("hidden");
    return;
  }

  const t1 = state.take1;
  const t1Url = trackUrl(t1.blob);
  t1Card.classList.remove("hidden");
  t1Card.innerHTML =
    '<div class="card-header">' +
      '<h2 class="section-heading">Take 1</h2>' +
      '<span class="caption mono">' + t1.metrics.durationSec + "s</span>" +
    "</div>" +
    renderMetricsGrid(t1) +
    '<p class="caption"><strong>Fix:</strong> ' + escapeHtml(buildTopFix(t1.metrics)) + "</p>" +
    '<audio controls src="' + t1Url + '" aria-label="Take 1 playback"></audio>' +
    '<div class="action-row">' +
      '<button id="btn-discard-t1" class="btn-secondary" type="button">Discard</button>' +
      '<button id="btn-to-scorecard-1" class="btn-secondary" type="button">Scorecard →</button>' +
    "</div>";

  $("btn-discard-t1").addEventListener("click", () => {
    const prev = state.take1;
    state.take1 = null;
    renderDrillResults();
    updateCtaButtons();
    showUndo("Take 1 deleted.", async () => {
      state.take1 = prev;
      renderDrillResults();
      updateCtaButtons();
    });
  });
  $("btn-to-scorecard-1").addEventListener("click", () => setMode("scorecard"));

  if (!state.take2) {
    cmpCard.classList.add("hidden");
    return;
  }

  const t2 = state.take2;
  const t2Url = trackUrl(t2.blob);
  const m1 = t1.metrics;
  const m2 = t2.metrics;

  const wpmDelta = m1.reliable && m2.reliable ? m2.displayWpm - m1.displayWpm : null;
  const pauseDelta = m2.pauseCount - m1.pauseCount;
  const pitchDelta = Number((m2.pitchSpreadSt - m1.pitchSpreadSt).toFixed(2));
  const energyDelta = m2.endEnergyPctVsMedian - m1.endEnergyPctVsMedian;

  const fmtDelta = (val, unit) => {
    if (val === null || Number.isNaN(val)) return "—";
    return (val > 0 ? "+" : "") + val + " " + unit;
  };

  cmpCard.classList.remove("hidden");
  cmpCard.innerHTML =
    '<div class="card-header">' +
      '<h2 class="section-heading">Take 1 vs Take 2</h2>' +
      (m2.noisyWarning ? '<span class="pill pill-warn">Noisy room — approximate</span>' : "") +
    "</div>" +
    '<div class="ab-grid">' +
      '<div class="audio-box">' +
        '<span class="metric-label">Take 1 (' + m1.durationSec + "s)</span>" +
        '<audio controls src="' + t1Url + '" aria-label="Compare Take 1"></audio>' +
      "</div>" +
      '<div class="audio-box">' +
        '<span class="metric-label">Take 2 (' + m2.durationSec + "s)</span>" +
        '<audio controls src="' + t2Url + '" aria-label="Compare Take 2"></audio>' +
      "</div>" +
    "</div>" +
    '<table class="data-table" aria-label="Take comparison">' +
      "<thead><tr><th>Metric</th><th>T1</th><th>T2</th><th>Delta</th></tr></thead>" +
      "<tbody>" +
        '<tr><td>Pace</td><td class="mono">' + (m1.reliable ? m1.displayWpm : "—") + '</td><td class="mono">' + (m2.reliable ? m2.displayWpm : "—") + '</td><td class="mono">' + fmtDelta(wpmDelta, "WPM") + "</td></tr>" +
        '<tr><td>Pauses</td><td class="mono">' + m1.pauseCount + '</td><td class="mono">' + m2.pauseCount + '</td><td class="mono">' + fmtDelta(pauseDelta, "") + "</td></tr>" +
        '<tr><td>Pitch</td><td class="mono">' + m1.pitchSpreadSt + ' st</td><td class="mono">' + m2.pitchSpreadSt + ' st</td><td class="mono">' + fmtDelta(pitchDelta, "st") + "</td></tr>" +
        '<tr><td>Close</td><td class="mono">' + m1.endEnergyPctVsMedian + '%</td><td class="mono">' + m2.endEnergyPctVsMedian + '%</td><td class="mono">' + fmtDelta(energyDelta, "%") + "</td></tr>" +
      "</tbody>" +
    "</table>" +
    '<div class="action-row">' +
      '<button id="btn-save-and-score" class="btn-primary-sm" type="button">Scorecard →</button>' +
      '<button id="btn-delete-t2" class="btn-secondary" type="button">Delete Take 2</button>' +
    "</div>";

  bindSingleActiveAudio(cmpCard);
  $("btn-save-and-score").addEventListener("click", () => setMode("scorecard"));
  $("btn-delete-t2").addEventListener("click", () => {
    const prev = state.take2;
    state.take2 = null;
    renderDrillResults();
    updateCtaButtons();
    showUndo("Take 2 deleted.", async () => {
      state.take2 = prev;
      renderDrillResults();
      updateCtaButtons();
    });
  });
}

function renderScorecard() {
  const latest = state.take2 || state.take1 || state.warmupTake;
  const sumEl = $("scorecard-measured-summary");
  if (latest && latest.metrics.reliable) {
    const m = latest.metrics;
    const approx = m.noisyWarning ? ' <span class="pill pill-warn">Noisy room — approximate</span>' : "";
    sumEl.innerHTML =
      escapeHtml(m.displayWpm + " WPM · " + m.pauseCount + " pauses · " + m.pitchSpreadSt + " st · " + m.endEnergyPctVsMedian + "% close") +
      approx;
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
  const h = 100;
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
        '<td class="mono">' + (s.wpm ? s.wpm : "—") + "</td>" +
        '<td class="mono">' + (r.speed || "—") + "/" + (r.crispness || "—") + "/" + (r.energy || "—") + "/" + (r.phrasing || "—") + "</td>" +
        "</tr>"
      );
    })
    .join("");

  histWrap.innerHTML =
    '<table class="data-table"><thead><tr><th>Date</th><th>Day</th><th>WPM</th><th>Scores</th></tr></thead><tbody>' +
    rows +
    "</tbody></table>";
}

async function saveCurrentSession() {
  const latest = state.take2 || state.take1 || state.warmupTake;
  const drill = DRILLS[state.weekday] || DRILLS.mon;
  const todayStr = new Date().toISOString().slice(0, 10);

  const session = {
    id: state.sessionId,
    date: todayStr,
    createdAt: new Date().toISOString(),
    weekday: state.weekday,
    drillLabel: drill.shortLabel,
    takeIds: [state.warmupTake, state.take1, state.take2].filter(Boolean).map((t) => t.id),
    wpm: latest && latest.metrics.reliable ? latest.metrics.displayWpm : null,
    selfRatings: { ...state.selfRatings },
    topFix: $("top-fix-input").value.trim() || (latest ? buildTopFix(latest.metrics) : "")
  };

  await store.saveSession(session);
  state.sessions = await store.listSessions();
  state.sessionId = "sess-" + Date.now();
  const note = $("session-saved-note");
  note.textContent = "Saved · " + todayStr;
  note.classList.remove("hidden");
  renderHistoryAndTrend();
}

async function triggerExportJson() {
  const json = await store.exportJson();
  const blob = new Blob([json], { type: "application/json" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = "speech-coach-export-" + new Date().toISOString().slice(0, 10) + ".json";
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
  return json;
}

function bindEvents() {
  for (const m of ["warmup", "drill", "scorecard"]) {
    $("tab-" + m).addEventListener("click", () => setMode(m));
  }

  $("day-select").addEventListener("change", (e) => {
    state.weekday = e.target.value;
    state.isWeekend = false;
    renderDrillContent();
  });

  document.querySelectorAll("[data-wpm]").forEach((btn) => {
    btn.addEventListener("click", () => {
      state.pacerWpm = Number(btn.getAttribute("data-wpm"));
      savePrefs({ pacerWpm: state.pacerWpm });
      document.querySelectorAll("[data-wpm]").forEach((b) => {
        b.setAttribute("aria-pressed", Number(b.getAttribute("data-wpm")) === state.pacerWpm ? "true" : "false");
      });
    });
  });

  $("btn-cues").addEventListener("click", () => {
    state.cuesOn = !state.cuesOn;
    applyCuesClass();
  });

  $("btn-warmup-cta").addEventListener("click", () => {
    if (state.countingDown || state.recording) finishRecording();
    else beginRecording("warmup");
  });

  $("btn-drill-cta").addEventListener("click", () => {
    if (state.recording) finishRecording();
    else beginRecording(state.take1 ? "take2" : "take1");
  });

  $("btn-edit-prompt").addEventListener("click", () => {
    $("drill-prompt-editor").classList.toggle("hidden");
  });
  $("btn-save-prompt").addEventListener("click", () => {
    const val = $("drill-prompt-input").value.trim();
    if (val) {
      state.customPrompts[state.weekday] = val;
      renderDrillContent();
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
      fix: fix || "Clean final consonant",
      addedAt: new Date().toISOString(),
      status: "active"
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
      renderScorecard();
      showBanner("ok", "Imported " + res.importedSessions + " sessions.", [
        { label: "Dismiss", onClick: clearBanner }
      ]);
    } catch (err) {
      showBanner("block", err.message || "Import failed.", [{ label: "Dismiss", onClick: clearBanner }]);
    }
    e.target.value = "";
  });

  $("btn-clear-data").addEventListener("click", async () => {
    const snap = await store.clearAllData();
    state.sessions = [];
    state.watchlist = [];
    state.warmupTake = null;
    state.take1 = null;
    state.take2 = null;
    renderWarmupResult();
    renderDrillResults();
    renderScorecard();
    updateCtaButtons();
    showUndo("Local data cleared.", async () => {
      await store.restoreSnapshot(snap);
      state.sessions = await store.listSessions();
      state.watchlist = await store.listWatchItems();
      renderScorecard();
    });
  });

  $("toggle-transcript").addEventListener("change", (e) => {
    state.transcriptOptIn = Boolean(e.target.checked);
    savePrefs({ transcriptOptIn: state.transcriptOptIn });
    updatePrivacyCaption();
  });
}

// Deterministic Test Hook for Headless Chrome / Playwright verification
window.__speechCoachTestHook = {
  async injectPcm(samples, sampleRate = 16000, opts = {}) {
    const pcm = samples instanceof Float32Array ? samples : new Float32Array(samples);
    const slot = opts.slot || (state.mode === "warmup" ? "warmup" : state.take1 ? "take2" : "take1");
    const blob = encodeWavBlob(pcm, sampleRate);
    const capture = {
      pcm,
      sampleRate,
      blob,
      mimeType: "audio/wav",
      bytes: blob.size,
      durationMs: Math.round((pcm.length / sampleRate) * 1000),
      interrupted: Boolean(opts.interrupted),
      transcript: opts.transcript || "",
      transcriptStatus: opts.transcript ? "active" : state.transcriptOptIn ? "unavailable" : "off"
    };
    state.micExplainerAck = true;
    await processCapturedAudio(slot, capture, { interruptedNotice: Boolean(opts.interrupted) });
    return slot === "warmup" ? state.warmupTake.metrics : slot === "take1" ? state.take1.metrics : state.take2.metrics;
  },
  startMockRecording(slot = "warmup") {
    state.timerOnlyMode = true;
    state.recording = true;
    state.countingDown = false;
    state.recordingSlot = slot;
    updateCtaButtons();
    startTimerLoop(slot);
    updateLevelMeter(slot === "warmup" ? "warmup-level-fill" : "drill-level-fill", -22);
  },
  stopMockRecording() {
    finishRecording();
    state.timerOnlyMode = false;
    updateCtaButtons();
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
      recording: state.recording,
      activeWordIdx: state.activeWordIdx,
      hasWarmup: Boolean(state.warmupTake),
      hasTake1: Boolean(state.take1),
      hasTake2: Boolean(state.take2),
      speechRecognitionSupported: isSpeechRecognitionSupported()
    };
  },
  getMetrics() {
    return {
      warmup: state.warmupTake ? state.warmupTake.metrics : null,
      take1: state.take1 ? state.take1.metrics : null,
      take2: state.take2 ? state.take2.metrics : null
    };
  }
};

async function init() {
  const prefs = loadPrefs();
  state.pacerWpm = prefs.pacerWpm;
  state.transcriptOptIn = false;

  const today = getTodayWeekday();
  state.weekday = today.weekday;
  state.isWeekend = today.isWeekend;

  const idbOk = await store.init();
  if (!idbOk) {
    showBanner("warn", "History disabled in private window.", [
      { label: "Dismiss", onClick: clearBanner }
    ]);
  }

  state.sessions = await store.listSessions();
  state.watchlist = await store.listWatchItems();

  document.querySelectorAll("[data-wpm]").forEach((b) => {
    b.setAttribute("aria-pressed", Number(b.getAttribute("data-wpm")) === state.pacerWpm ? "true" : "false");
  });

  bindEvents();
  renderDrillContent();
  updatePrivacyCaption();
  updateCtaButtons();
  setMode("warmup");
}

init();
