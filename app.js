// Speech Coach v1 — Application Controller
// Zero hardcoded hex colors; zero external dependencies; zero speaker audio during recording.

import { DRILLS, RUBRIC_DIMENSIONS, getTodayWeekday, countWords } from "./drills.js";
import { analyzeAudio, analyzeTranscriptText } from "./dsp.js";
import { SpeechRecorder, encodeWavBlob, isSpeechRecognitionSupported } from "./recorder.js";
import { store, loadPrefs, savePrefs } from "./storage.js";

const FOOTER_LOCAL =
  "Specified, directed, and evaluated using AI tools. Audio never leaves this device.";
const FOOTER_TRANSCRIPT_ON =
  "Specified, directed, and evaluated using AI tools. Transcript on: your browser's speech service processes this audio.";

const state = {
  mode: "warmup",
  weekday: "mon",
  isWeekend: false,
  pacerWpm: 155,
  visualPacerOn: true,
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
  timerInterval: null,
  recStartMs: 0,
  liveLevels: [],
  livePitches: [],
  livePauseCount: 0,
  liveSilentFrames: 0,
  liveVoicedFrames: 0
};

const $ = (id) => document.getElementById(id);

const recorder = new SpeechRecorder({
  onFrame: handleLiveFrame,
  onInterrupted: handleRecordingInterrupted,
  onTranscriptStatus: (st) => {
    if (st === "unavailable" || st === "partial") {
      showBanner(
        "info",
        "Acoustic-only estimate — browser speech recognition was unavailable or stopped early. Acoustic metrics and playback still work.",
        [{ label: "Dismiss", onClick: clearBanner }]
      );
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

// Banners live BELOW the active passage/prompt so they never push or cover the reading text.
function placeStatusSlots() {
  const slot = $("banner-slot");
  const undo = $("undo-slot");
  if (!slot || !undo) return;
  let anchor = null;
  if (state.mode === "warmup") anchor = $("warmup-paragraph") && $("warmup-paragraph").closest("article");
  else if (state.mode === "drill") anchor = $("drill-prompt-display") && $("drill-prompt-display").closest("article");
  if (anchor && anchor.parentNode) {
    anchor.after(slot);
    slot.after(undo);
  } else {
    const panel = $("panel-scorecard");
    if (panel) {
      panel.prepend(undo);
      panel.prepend(slot);
    }
  }
}

function clearBanner() {
  const slot = $("banner-slot");
  slot.innerHTML = "";
  slot.className = "hidden";
}

function showBanner(kind, text, actions = []) {
  placeStatusSlots();
  const slot = $("banner-slot");
  slot.className = "banner banner-" + kind;
  slot.innerHTML = "";
  const p = document.createElement("div");
  p.textContent = text;
  slot.appendChild(p);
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
    slot.appendChild(row);
  }
}

function showUndo(message, onUndo) {
  clearTimeout(state.undoTimer);
  placeStatusSlots();
  const slot = $("undo-slot");
  slot.className = "undo-toast";
  slot.innerHTML = "";
  const span = document.createElement("span");
  span.textContent = message;
  const btn = document.createElement("button");
  btn.type = "button";
  btn.className = "undo-btn";
  btn.textContent = "Undo";
  btn.addEventListener("click", async () => {
    clearTimeout(state.undoTimer);
    slot.className = "hidden";
    slot.innerHTML = "";
    await onUndo();
  });
  slot.appendChild(span);
  slot.appendChild(btn);
  state.undoTimer = setTimeout(() => {
    slot.className = "hidden";
    slot.innerHTML = "";
  }, 8000);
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
  if (!["warmup", "drill", "scorecard"].includes(mode)) return;
  if (state.recording || state.countingDown) return;
  state.mode = mode;
  savePrefs({ lastMode: mode });

  for (const m of ["warmup", "drill", "scorecard"]) {
    const tab = $("tab-" + m);
    const panel = $("panel-" + m);
    const active = m === mode;
    if (tab) tab.setAttribute("aria-selected", active ? "true" : "false");
    if (panel) panel.classList.toggle("hidden", !active);
  }

  placeStatusSlots();

  if (mode === "scorecard") {
    renderScorecard();
  }
  drawMeter(mode === "drill" ? $("drill-meter") : $("warmup-meter"));
}

function renderDrillContent() {
  const drill = DRILLS[state.weekday] || DRILLS.mon;
  $("day-select").value = state.weekday;
  $("weekend-note").classList.toggle("hidden", !state.isWeekend);

  // Warm-Up paragraph as word spans for visual-only cadence highlight
  $("warmup-theme").textContent = drill.label + " · " + drill.theme;
  const words = drill.paragraph.split(/\s+/);
  $("warmup-word-count").textContent = words.length + " words";
  $("warmup-paragraph").innerHTML = words
    .map((w, idx) => '<span class="reading-word" data-widx="' + idx + '">' + escapeHtml(w) + "</span>")
    .join(" ");

  // Core drill prompt
  $("drill-category").textContent = drill.drillCategory;
  const promptText = state.customPrompts[state.weekday] || drill.defaultPrompt;
  $("drill-prompt-display").textContent = promptText;
  $("drill-prompt-input").value = promptText;
}

// Pacer timeline: base beat per word from WPM, plus crisp punctuation holds
// (comma/semicolon/colon +35% of a beat, sentence end +70%). Total duration is
// normalized so the passage still averages exactly the selected WPM.
let pacerTimelineCache = { key: "", ends: [], total: 0 };
function getPacerTimeline() {
  const drill = DRILLS[state.weekday] || DRILLS.mon;
  const key = state.weekday + "|" + state.pacerWpm;
  if (pacerTimelineCache.key === key) return pacerTimelineCache;
  const words = drill.paragraph.split(/\s+/);
  const weights = words.map((w) => {
    if (/[.!?]["')\]]?$/.test(w)) return 1.7;
    if (/[,;:]["')\]]?$/.test(w)) return 1.35;
    return 1;
  });
  const sum = weights.reduce((a, b) => a + b, 0) || 1;
  const total = (words.length / state.pacerWpm) * 60;
  const ends = [];
  let acc = 0;
  for (const w of weights) {
    acc += (w / sum) * total;
    ends.push(acc);
  }
  pacerTimelineCache = { key, ends, total };
  return pacerTimelineCache;
}

function updateVisualPacer(elapsedSec) {
  const { ends, total } = getPacerTimeline();
  const frac = state.visualPacerOn && total > 0 ? Math.min(1, elapsedSec / total) : 0;
  $("cadence-fill").style.width = (frac * 100).toFixed(1) + "%";

  const spans = $("warmup-paragraph").querySelectorAll(".reading-word");
  if (!state.visualPacerOn || !state.recording || state.countingDown) {
    spans.forEach((el) => el.classList.remove("active-chunk"));
    return;
  }
  let idx = ends.findIndex((t) => elapsedSec < t);
  if (idx === -1) idx = Math.max(0, ends.length - 1);
  const chunkStart = Math.floor(idx / 3) * 3;
  spans.forEach((el, i) => {
    el.classList.toggle("active-chunk", i >= chunkStart && i < chunkStart + 3);
  });
}

function drawMeter(canvas) {
  if (!canvas) return;
  const ctx = canvas.getContext("2d");
  if (!ctx) return;
  const w = canvas.width;
  const h = canvas.height;
  ctx.clearRect(0, 0, w, h);

  const gapColor = cssVar("--sc-meter-gap");
  const targetColor = cssVar("--sc-meter-target");
  const traceColor = cssVar("--sc-meter-trace");

  // Calm center baseline & target band
  ctx.fillStyle = gapColor;
  ctx.fillRect(0, Math.round(h * 0.25), w, Math.round(h * 0.5));
  ctx.fillStyle = targetColor;
  ctx.fillRect(0, Math.round(h * 0.5) - 1, w, 2);

  // Level trace
  if (state.liveLevels.length > 1) {
    ctx.strokeStyle = traceColor;
    ctx.lineWidth = 2;
    ctx.beginPath();
    const pts = state.liveLevels.slice(-100);
    for (let i = 0; i < pts.length; i++) {
      const x = (i / Math.max(1, pts.length - 1)) * w;
      const norm = Math.max(0, Math.min(1, (pts[i] + 60) / 55));
      const y = h - norm * (h - 8) - 4;
      if (i === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    }
    ctx.stroke();
  }
}

// Subtle live mic-level bar: maps -60..-5 dBFS to 0..100% width.
function updateLevelMeter(id, db) {
  const el = $(id);
  if (!el) return;
  const pct = db == null ? 0 : Math.max(0, Math.min(100, ((db + 60) / 55) * 100));
  el.style.width = pct.toFixed(1) + "%";
  el.classList.toggle("level-live", db != null && db > -50);
}

function handleLiveFrame({ db, f0, elapsedSec }) {
  state.liveLevels.push(db);
  if (f0 > 0) state.livePitches.push(f0);

  if (db > -45) {
    state.liveVoicedFrames++;
    if (state.liveSilentFrames >= 6) state.livePauseCount++;
    state.liveSilentFrames = 0;
  } else {
    state.liveSilentFrames++;
  }

  const isWarmup = state.recordingSlot === "warmup";
  drawMeter(isWarmup ? $("warmup-meter") : $("drill-meter"));
  updateLevelMeter(isWarmup ? "warmup-level-fill" : "drill-level-fill", db);

  const pauseEl = isWarmup ? $("warmup-live-pauses") : $("drill-live-pauses");
  if (pauseEl) pauseEl.textContent = "Pauses: " + state.livePauseCount;

  const paceEl = isWarmup ? $("warmup-live-pace") : $("drill-live-pace");
  if (paceEl) {
    if (elapsedSec < 10) {
      paceEl.textContent = "Pace: listening…";
    } else {
      paceEl.textContent = "Pace: live (finalized on Stop)";
    }
  }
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
  state.timerInterval = setInterval(() => {
    const elapsedSec = (performance.now() - state.recStartMs) / 1000;
    if (state.countingDown) return;
    if (slot === "warmup") {
      const rem = Math.max(0, 120 - elapsedSec);
      $("warmup-timer").textContent = formatTime(rem);
      $("warmup-status").textContent = "Recording · " + formatTime(elapsedSec);
      updateVisualPacer(elapsedSec);
    } else {
      $("drill-timer").textContent = formatTime(elapsedSec);
      $("drill-status").textContent = "Recording · " + formatTime(elapsedSec);
    }
  }, 200);
}

function updateCtaButtons() {
  const wBtn = $("btn-warmup-cta");
  const dBtn = $("btn-drill-cta");

  if (state.countingDown && state.recordingSlot === "warmup") {
    wBtn.textContent = "Start now";
  } else if (state.recording && state.recordingSlot === "warmup") {
    wBtn.innerHTML = '<span class="stop-square" aria-hidden="true"></span> Stop';
  } else {
    wBtn.textContent = state.timerOnlyMode ? "Start warm-up (timer only)" : "Start warm-up";
  }

  if (state.recording && (state.recordingSlot === "take1" || state.recordingSlot === "take2")) {
    dBtn.innerHTML = '<span class="stop-square" aria-hidden="true"></span> Stop';
  } else if (!state.take1) {
    dBtn.textContent = state.timerOnlyMode ? "Start Take 1 (timer only)" : "Record Take 1";
  } else if (!state.take2) {
    dBtn.textContent = state.timerOnlyMode ? "Start Take 2 (timer only)" : "Record Take 2";
  } else {
    dBtn.textContent = "Re-record Take 2";
  }
}

// Bring the reading passage fully into view with a comfortable top margin.
function revealPassage(slot) {
  const el =
    slot === "warmup"
      ? $("warmup-paragraph") && $("warmup-paragraph").closest("article")
      : $("drill-prompt-display") && $("drill-prompt-display").closest("article");
  if (!el) return;
  try {
    el.scrollIntoView({ block: "start", behavior: "auto" });
  } catch {
    el.scrollIntoView(true);
  }
}

function hideCountdown() {
  clearTimeout(state.countdownTimer);
  state.countdownTimer = null;
  state.countingDown = false;
  const cd = $("warmup-countdown");
  if (cd) cd.classList.add("hidden");
}

// 3-2-1 Ready beat (~2.1s). Mic is already live; the pacer + timer start only after "1".
function runReadyCountdown(slot, onDone) {
  const cd = $("warmup-countdown");
  const num = $("warmup-countdown-num");
  state.countingDown = true;
  const steps = ["3", "2", "1"];
  const stepMs = state.micGrantedOnce ? 600 : 700; // snappier on later takes
  let i = 0;
  if (slot === "warmup" && cd) {
    cd.classList.remove("hidden");
    if (num) num.textContent = steps[0];
  }
  $("warmup-status").textContent = slot === "warmup" ? "Get ready · 3" : $("warmup-status").textContent;
  if (slot !== "warmup") $("drill-status").textContent = "Get ready · 3";
  updateCtaButtons();
  announce("Get ready. Three, two, one.");
  const tick = () => {
    if (!state.countingDown) return;
    i++;
    if (i < steps.length) {
      if (num) num.textContent = steps[i];
      const st = slot === "warmup" ? $("warmup-status") : $("drill-status");
      if (st) st.textContent = "Get ready · " + steps[i];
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
  const st = slot === "warmup" ? $("warmup-status") : $("drill-status");
  if (st) st.textContent = slot === "warmup" ? "Ready · 2 min read-aloud" : "Ready · Take 1";
  $("warmup-timer").textContent = "2:00";
  updateVisualPacer(0);
  updateCtaButtons();
  announce("Cancelled");
}

function markRecordingStarted(slot) {
  state.recording = true;
  state.recordingSlot = slot;
  updateCtaButtons();
  startTimerLoop(slot);
  if (slot === "warmup") updateVisualPacer(0);
  announce("Recording started");
}

async function beginRecording(slot) {
  clearBanner();
  // iOS Safari: create/resume the AudioContext synchronously inside the tap,
  // before any await (permission prompt) can consume the user gesture.
  if (!state.timerOnlyMode) recorder.unlockFromGesture();

  // First-time pre-permission explainer (Iris §6)
  if (!state.micExplainerAck && !state.timerOnlyMode) {
    showBanner(
      "info",
      "Speech Coach needs your microphone to measure pace, pauses and pitch. Audio stays on this device and is never uploaded.",
      [
        {
          label: "Allow microphone",
          onClick: async () => {
            state.micExplainerAck = true;
            clearBanner();
            await beginRecording(slot);
          }
        },
        {
          label: "Use timer only",
          onClick: () => {
            state.timerOnlyMode = true;
            state.micExplainerAck = true;
            clearBanner();
            updateCtaButtons();
            showBanner(
              "info",
              "Timer only — no audio measurements in this mode. Rate yourself on the scorecard afterward.",
              [
                {
                  label: "Turn on microphone",
                  onClick: () => {
                    state.timerOnlyMode = false;
                    clearBanner();
                    updateCtaButtons();
                  }
                }
              ]
            );
          }
        }
      ]
    );
    return;
  }

  // Confirmation before replacing an existing Take 2
  if (slot === "take2" && state.take2) {
    const prevTake2 = state.take2;
    state.take2 = null;
    showUndo("Take 2 replaced. Undo to restore previous Take 2.", async () => {
      state.take2 = prevTake2;
      renderDrillResults();
      updateCtaButtons();
    });
  }

  state.liveLevels = [];
  state.livePitches = [];
  state.livePauseCount = 0;
  state.liveSilentFrames = 0;
  state.liveVoicedFrames = 0;

  if (state.timerOnlyMode) {
    state.recordingSlot = slot;
    revealPassage(slot);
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
    state.recording = true;
    state.recordingSlot = slot;
    // Mic is granted and live: settle the layout BEFORE the pacer's first beat.
    revealPassage(slot);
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
    showBanner(
      "block",
      "Microphone needs a secure (https or localhost) connection. Open via localhost on Mac or an https URL on iPhone, or continue with timer only.",
      [{ label: "Use timer only", onClick: activateTimerOnly }]
    );
  } else if (name === "NotAllowedError" || name === "PermissionDeniedError") {
    showBanner(
      "block",
      "Microphone is blocked. On Mac: click the icon left of the address bar → Microphone → Allow, then reload. On iPhone: Settings → Safari → Microphone → Allow.",
      [
        { label: "Try again", onClick: () => clearBanner() },
        { label: "Use timer only", onClick: activateTimerOnly }
      ]
    );
  } else if (name === "NotFoundError" || name === "NotReadableError") {
    showBanner(
      "block",
      "No microphone found. Connect or enable an input device, or continue with the timer.",
      [{ label: "Use timer only", onClick: activateTimerOnly }]
    );
  } else {
    showBanner(
      "block",
      "Could not start recording: " + (err && err.message ? err.message : "unknown error"),
      [{ label: "Use timer only", onClick: activateTimerOnly }]
    );
  }
}

function activateTimerOnly() {
  state.timerOnlyMode = true;
  clearBanner();
  updateCtaButtons();
  showBanner(
    "info",
    "Timer only — no audio measurements in this mode. Rate yourself on the scorecard afterward.",
    [
      {
        label: "Turn on microphone",
        onClick: () => {
          state.timerOnlyMode = false;
          clearBanner();
          updateCtaButtons();
        }
      }
    ]
  );
}

async function finishRecording({ interruptedNotice = false } = {}) {
  if (state.countingDown) {
    // Tapping during the 3-2-1 beat skips straight to the start (skippable countdown).
    const cdSlot = state.recordingSlot;
    hideCountdown();
    markRecordingStarted(cdSlot);
    return;
  }
  const slot = state.recordingSlot;
  clearInterval(state.timerInterval);
  state.recording = false;
  state.recordingSlot = null;
  updateVisualPacer(0);

  if (state.timerOnlyMode) {
    updateCtaButtons();
    announce("Timer stopped");
    if (slot === "warmup") {
      $("warmup-status").textContent = "Timer complete";
    } else {
      $("drill-status").textContent = "Timer complete — rate yourself on Scorecard";
    }
    return;
  }

  const statusEl = slot === "warmup" ? $("warmup-status") : $("drill-status");
  if (statusEl) statusEl.textContent = "Measuring your take…";

  const capture = await recorder.stop();
  updateLevelMeter(slot === "warmup" ? "warmup-level-fill" : "drill-level-fill", null);
  updateCtaButtons();
  announce("Recording stopped");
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
    showBanner("block", "Couldn't save on this device. Export your data, then free space.", [
      { label: "Export JSON", onClick: triggerExportJson }
    ]);
  }

  if (interruptedNotice) {
    showBanner("warn", "Recording paused when Safari went to the background. Your partial take is kept.", [
      { label: "Keep partial take", onClick: clearBanner },
      { label: "Re-record", onClick: () => { clearBanner(); beginRecording(slot); } }
    ]);
  } else if (metrics.reliable) {
    clearBanner();
  } else {
    showBanner("warn", metrics.guardReason || "Not enough speech to measure. Record at least 10 seconds of talking.", [
      { label: "Re-record", onClick: () => { clearBanner(); beginRecording(slot); } }
    ]);
  }

  if (slot === "warmup") {
    state.warmupTake = take;
    renderWarmupResult();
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
  if (!metrics.reliable) return '<span class="status-pill pill-warn">Insufficient signal</span>';
  if (metrics.paceZone === "in-range") return '<span class="status-pill pill-ok">In range</span>';
  if (metrics.paceZone === "caution") return '<span class="status-pill pill-warn">Near range</span>';
  return '<span class="status-pill pill-block">Blocker pace</span>';
}

function buildTopFix(metrics) {
  if (!metrics.reliable) return metrics.guardReason || "Re-record in a quieter spot, closer to the mic.";
  if (metrics.rushedStretch) return "Insert an intentional 1-second pause at least every 15 seconds.";
  if (metrics.trailingOff) return "Hold vocal energy steady through the final word of each sentence.";
  if (metrics.displayWpm > 155) return "Slow slightly toward 145 WPM and pause one beat at full stops.";
  if (metrics.displayWpm < 135) return "Pick up momentum slightly toward 140–150 WPM.";
  if (metrics.monotone) return "Add vocal pitch contrast on your key verb and conclusion.";
  if (metrics.uptalkCue) return "Land conclusions with a downward pitch inflection.";
  return "Strong baseline — lock in clean final consonants on Take 2.";
}

function renderMetricsGrid(take) {
  const m = take.metrics;
  if (!m.reliable) {
    return (
      '<div class="banner banner-warn">' +
      "<strong>Insufficient signal for confident scoring.</strong> " +
      escapeHtml(m.guardReason || "Not enough speech to measure.") +
      "</div>"
    );
  }

  const paceVal = m.wpmSource.startsWith("≈") ? "≈ " + m.displayWpm + " WPM" : m.displayWpm + " WPM";
  const pitchLabel = m.monotone ? "Flat (" + m.pitchSpreadSt + " st)" : m.pitchSpreadSt + " st spread";
  const inflectionText =
    m.clauseCount > 0
      ? m.risingEndings + " of " + m.clauseCount + " endings rose" + (m.uptalkCue ? " (uptalk cue)" : "")
      : "—";
  const endEnergyText = m.endEnergyPctVsMedian + "% vs median" + (m.trailingOff ? " · trailing" : "");

  return (
    '<div class="metric-grid">' +
    '<div class="metric-box">' +
      '<span class="metric-label">Pace ' + pacePill(m) + "</span>" +
      '<span class="metric-value">' + escapeHtml(paceVal) + "</span>" +
      '<span class="caption">' + escapeHtml(m.wpmSource) + "</span>" +
    "</div>" +
    '<div class="metric-box">' +
      '<span class="metric-label">Pauses</span>' +
      '<span class="metric-value">' + m.pauseCount + " (" + m.intentionalPauseCount + (m.intentionalPauseCount === 1 ? " beat" : " beats") + ")</span>" +
      '<span class="caption">' + (m.rushedStretch ? "Rushed stretch >18s" : "Avg " + m.avgPauseSec + "s") + "</span>" +
    "</div>" +
    '<div class="metric-box">' +
      '<span class="metric-label">Pitch variety</span>' +
      '<span class="metric-value">' + escapeHtml(pitchLabel) + "</span>" +
      '<span class="caption">' + escapeHtml(inflectionText) + "</span>" +
    "</div>" +
    '<div class="metric-box">' +
      '<span class="metric-label">End-of-sentence energy</span>' +
      '<span class="metric-value">' + escapeHtml(endEnergyText) + "</span>" +
      '<span class="caption">' + m.avgDropDb + " dB vs median</span>" +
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
  const drill = DRILLS[state.weekday] || DRILLS.mon;
  const audioUrl = trackUrl(take.blob);
  const m = take.metrics;

  card.classList.remove("hidden");
  card.innerHTML =
    '<div class="card-header">' +
      '<h2 class="section-heading">Warm-Up Summary</h2>' +
      '<span class="caption mono">' + m.durationSec + "s · " + escapeHtml(take.mimeType) + "</span>" +
    "</div>" +
    renderMetricsGrid(take) +
    '<audio controls src="' + audioUrl + '" aria-label="Warm-up playback"></audio>' +
    '<div class="action-row">' +
      '<label class="toggle-label"><input id="chk-finished-warmup" type="checkbox" ' + (take.completedReadAloud ? "checked" : "") + " />" +
      "<span>I finished the full paragraph (show exact script WPM)</span></label>" +
      '<button id="btn-go-drill" class="btn-secondary" type="button">Go to drill →</button>' +
    "</div>";

  const chk = $("chk-finished-warmup");
  if (chk) {
    chk.addEventListener("change", () => {
      take.completedReadAloud = chk.checked;
      if (chk.checked && take.metrics.scriptWpm) {
        take.metrics.displayWpm = take.metrics.scriptWpm;
        take.metrics.wpmSource = "script word count";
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
    $("drill-status").textContent = "Ready · Take 1";
    return;
  }

  $("drill-status").textContent = state.take2 ? "Take 1 & Take 2 ready to compare" : "Take 1 saved · Ready for Take 2";

  const t1 = state.take1;
  const t1Url = trackUrl(t1.blob);
  t1Card.classList.remove("hidden");
  t1Card.innerHTML =
    '<div class="card-header">' +
      '<h2 class="section-heading">Take 1</h2>' +
      '<span class="caption">Saved on this device. Not added to history until you save the session.</span>' +
    "</div>" +
    renderMetricsGrid(t1) +
    '<p class="caption"><strong>Top fix:</strong> ' + escapeHtml(buildTopFix(t1.metrics)) + "</p>" +
    '<audio controls src="' + t1Url + '" aria-label="Take 1 playback"></audio>' +
    renderTranscriptOrFallback(t1) +
    '<div class="action-row">' +
      '<button id="btn-discard-t1" class="btn-secondary" type="button">Discard Take 1</button>' +
      '<button id="btn-to-scorecard-1" class="btn-secondary" type="button">Go to Scorecard</button>' +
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
  bindPasteTranscript(t1Card, t1);

  if (!state.take2) {
    cmpCard.classList.add("hidden");
    return;
  }

  const t2 = state.take2;
  const t2Url = trackUrl(t2.blob);
  const m1 = t1.metrics;
  const m2 = t2.metrics;

  const wpmDelta =
    m1.reliable && m2.reliable ? m2.displayWpm - m1.displayWpm : null;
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
      '<h2 class="section-heading">Take 1 vs. Take 2 Comparison</h2>' +
      '<span class="caption">A/B playback (single active player)</span>' +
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
    '<table class="data-table" aria-label="Take 1 vs Take 2 deltas">' +
      "<thead><tr><th>Metric</th><th>Take 1</th><th>Take 2</th><th>Delta</th></tr></thead>" +
      "<tbody>" +
        "<tr><td>Pace (" + escapeHtml(m2.wpmSource) + ')</td><td class="mono">' + (m1.reliable ? m1.displayWpm + " WPM" : "—") + '</td><td class="mono">' + (m2.reliable ? m2.displayWpm + " WPM" : "—") + '</td><td class="mono">' + fmtDelta(wpmDelta, "WPM") + "</td></tr>" +
        '<tr><td>Pauses (count · avg)</td><td class="mono">' + m1.pauseCount + " · " + m1.avgPauseSec + 's</td><td class="mono">' + m2.pauseCount + " · " + m2.avgPauseSec + 's</td><td class="mono">' + fmtDelta(pauseDelta, "pauses") + "</td></tr>" +
        '<tr><td>Pitch variety (semitones)</td><td class="mono">' + m1.pitchSpreadSt + ' st</td><td class="mono">' + m2.pitchSpreadSt + ' st</td><td class="mono">' + fmtDelta(pitchDelta, "st") + "</td></tr>" +
        '<tr><td>End-of-sentence energy (vs median)</td><td class="mono">' + m1.endEnergyPctVsMedian + '% vs median</td><td class="mono">' + m2.endEnergyPctVsMedian + '% vs median</td><td class="mono">' + fmtDelta(energyDelta, "%") + "</td></tr>" +
      "</tbody>" +
    "</table>" +
    '<div class="action-row">' +
      '<button id="btn-save-and-score" class="btn-primary" type="button">Continue to Scorecard</button>' +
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

function renderTranscriptOrFallback(take) {
  if (take.transcript && take.transcriptAnalysis) {
    const ta = take.transcriptAnalysis;
    return (
      '<div class="metric-box">' +
        '<span class="metric-label">Approximate transcript check</span>' +
        '<p class="caption">Approximate (browser speech-to-text may auto-correct some dropped word endings).</p>' +
        '<p class="caption mono">Words: ' + ta.wordCount + " · Fillers: " + ta.fillerTotal + " · Dated phrases: " + ta.datedTotal + ' · "We": ' + ta.weCount + ' · "I decided": ' + ta.iDecidedCount + "</p>" +
      "</div>"
    );
  }
  return (
    '<div class="metric-box">' +
      '<span class="metric-label">Acoustic-Only Mode</span>' +
      '<p class="caption">Word and filler check is off or unavailable on this browser. Paste a transcript if you want exact WPM &amp; phrasing counts.</p>' +
      '<textarea class="text-area paste-transcript-input" placeholder="Paste or type what you said for exact WPM and filler check…"></textarea>' +
      '<div class="action-row"><button class="btn-secondary btn-analyze-paste" type="button">Analyze pasted transcript</button></div>' +
      '<div class="paste-result caption"></div>' +
    "</div>"
  );
}

function bindPasteTranscript(container, take) {
  const btn = container.querySelector(".btn-analyze-paste");
  const ta = container.querySelector(".paste-transcript-input");
  const out = container.querySelector(".paste-result");
  if (!btn || !ta || !out) return;
  btn.addEventListener("click", () => {
    const text = ta.value.trim();
    if (!text) return;
    const analysis = analyzeTranscriptText(text);
    const exactWpm =
      take.metrics.activeSpanSec > 0 ? Math.round((analysis.wordCount / take.metrics.activeSpanSec) * 60) : 0;
    out.textContent =
      "Pasted transcript: " +
      exactWpm +
      " WPM (transcript word count) · Fillers: " +
      analysis.fillerTotal +
      " · Dated phrases: " +
      analysis.datedTotal +
      ' · "We": ' +
      analysis.weCount +
      ' · "I decided": ' +
      analysis.iDecidedCount;
  });
}

function renderScorecard() {
  const latest = state.take2 || state.take1 || state.warmupTake;
  const sumEl = $("scorecard-measured-summary");
  if (latest && latest.metrics.reliable) {
    const m = latest.metrics;
    sumEl.textContent =
      "Latest measured: " +
      m.displayWpm +
      " WPM (" +
      m.wpmSource +
      ") · " +
      m.pauseCount +
      " pauses · " +
      m.pitchSpreadSt +
      " st pitch spread · " +
      m.endEnergyPctVsMedian +
      "% end-of-sentence energy vs median.";
  } else {
    sumEl.textContent = "Self-rate all 4 dimensions below. Measured acoustics appear here after you record.";
  }

  const rowsEl = $("rubric-rows");
  rowsEl.innerHTML = "";
  for (const dim of RUBRIC_DIMENSIONS) {
    const row = document.createElement("div");
    row.className = "rating-row";
    const val = state.selfRatings[dim.key];

    const head = document.createElement("div");
    head.className = "rating-head";
    const title = document.createElement("strong");
    title.textContent = dim.name;
    head.appendChild(title);

    if (val !== null && val <= 2) {
      const b = document.createElement("span");
      b.className = "status-pill pill-block";
      b.textContent = "Blocker · " + val;
      head.appendChild(b);
    } else if (val !== null && val >= 4) {
      const b = document.createElement("span");
      b.className = "status-pill pill-ok";
      b.textContent = "Target · " + val;
      head.appendChild(b);
    }
    row.appendChild(head);

    const note = document.createElement("p");
    note.className = "caption";
    note.textContent = dim.targetNote;
    row.appendChild(note);

    // Suggested score ONLY for Speed & Pacing, labeled "you decide"
    if (dim.autoSuggest && latest && latest.metrics.suggestedSpeedScore && !state.suggestionDismissed) {
      const sugRow = document.createElement("div");
      sugRow.className = "action-row";
      const sp = document.createElement("span");
      sp.className = "caption";
      sp.textContent =
        "Suggested from measured pace: " + latest.metrics.suggestedSpeedScore + "/5 — you decide.";
      const dismiss = document.createElement("button");
      dismiss.type = "button";
      dismiss.className = "btn-secondary";
      dismiss.textContent = "Dismiss suggestion";
      dismiss.addEventListener("click", () => {
        state.suggestionDismissed = true;
        renderScorecard();
      });
      sugRow.appendChild(sp);
      sugRow.appendChild(dismiss);
      row.appendChild(sugRow);
    }

    const btns = document.createElement("div");
    btns.className = "rating-buttons";
    for (let n = 1; n <= 5; n++) {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "rate-btn";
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
    wrap.innerHTML = '<p class="caption">No watch-list items yet. Add only what the audio actually shows.</p>';
    return;
  }
  const rows = state.watchlist
    .map(
      (item) =>
        "<tr>" +
        "<td><strong>" + escapeHtml(item.word) + "</strong></td>" +
        "<td>" + escapeHtml(item.fix) + "</td>" +
        '<td class="mono">' + escapeHtml(item.addedAt.slice(0, 10)) + "</td>" +
        '<td><button class="btn-secondary btn-del-watch" data-wid="' + escapeHtml(item.id) + '" type="button">Remove</button></td>' +
        "</tr>"
    )
    .join("");
  wrap.innerHTML =
    '<table class="data-table"><thead><tr><th>Word / Phrase</th><th>Target fix</th><th>Added</th><th></th></tr></thead><tbody>' +
    rows +
    "</tbody></table>";

  wrap.querySelectorAll(".btn-del-watch").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const id = btn.getAttribute("data-wid");
      const prev = state.watchlist.find((w) => w.id === id);
      await store.deleteWatchItem(id);
      state.watchlist = await store.listWatchItems();
      renderWatchlist();
      showUndo("Watch-list item removed.", async () => {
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
    histWrap.innerHTML = '<p class="caption">No saved sessions yet. Complete a drill and tap Save session.</p>';
    return;
  }

  // Last 14 sessions sparkline on 1–5 axis (SVG using CSS tokens)
  const recent = state.sessions.slice(0, 14).reverse();
  const w = 680;
  const h = 110;
  const pad = 16;
  const xStep = recent.length > 1 ? (w - pad * 2) / (recent.length - 1) : 0;
  const yFor = (v) => h - pad - ((Math.max(1, Math.min(5, v)) - 1) / 4) * (h - pad * 2);

  const dims = [
    { key: "speed", color: cssVar("--sc-accent"), label: "Speed" },
    { key: "crispness", color: cssVar("--sc-ok"), label: "Crispness" },
    { key: "energy", color: cssVar("--sc-focus"), label: "Energy" },
    { key: "phrasing", color: cssVar("--sc-warn"), label: "Phrasing" }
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
    '<svg class="trend-svg" viewBox="0 0 ' + w + " " + h + '" role="img" aria-label="4-dimension score trend (1 to 5)">' +
      '<line x1="' + pad + '" y1="' + yFor(4) + '" x2="' + (w - pad) + '" y2="' + yFor(4) + '" stroke="' + cssVar("--sc-border-subtle") + '" stroke-dasharray="4 4" />' +
      paths +
    "</svg>" +
    '<p class="caption">Dashed line = target 4/5 · Last ' + recent.length + " sessions (history stays on this device).</p>";

  const rows = state.sessions
    .map((s) => {
      const r = s.selfRatings || {};
      return (
        "<tr>" +
        '<td class="mono">' + escapeHtml(s.date) + "</td>" +
        "<td>" + escapeHtml(s.drillLabel || s.weekday) + "</td>" +
        '<td class="mono">' + (s.wpm ? s.wpm + " WPM" : "—") + "</td>" +
        '<td class="mono">' + (r.speed || "—") + "/" + (r.crispness || "—") + "/" + (r.energy || "—") + "/" + (r.phrasing || "—") + "</td>" +
        "<td>" + escapeHtml(s.topFix || "—") + "</td>" +
        "</tr>"
      );
    })
    .join("");

  histWrap.innerHTML =
    '<table class="data-table"><thead><tr><th>Date</th><th>Drill</th><th>WPM</th><th>S/C/E/P</th><th>Top fix</th></tr></thead><tbody>' +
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
    drillLabel: drill.label,
    takeIds: [state.warmupTake, state.take1, state.take2].filter(Boolean).map((t) => t.id),
    wpm: latest && latest.metrics.reliable ? latest.metrics.displayWpm : null,
    selfRatings: { ...state.selfRatings },
    topFix: $("top-fix-input").value.trim() || (latest ? buildTopFix(latest.metrics) : "")
  };

  await store.saveSession(session);
  state.sessions = await store.listSessions();
  state.sessionId = "sess-" + Date.now();
  const note = $("session-saved-note");
  note.textContent = "Session saved · " + todayStr;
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
  // Tabs
  for (const m of ["warmup", "drill", "scorecard"]) {
    $("tab-" + m).addEventListener("click", () => setMode(m));
  }

  // Day selector
  $("day-select").addEventListener("change", (e) => {
    state.weekday = e.target.value;
    state.isWeekend = false;
    renderDrillContent();
  });

  // Pacer WPM buttons
  document.querySelectorAll("[data-wpm]").forEach((btn) => {
    btn.addEventListener("click", () => {
      state.pacerWpm = Number(btn.getAttribute("data-wpm"));
      savePrefs({ pacerWpm: state.pacerWpm });
      document.querySelectorAll("[data-wpm]").forEach((b) => {
        b.setAttribute("aria-pressed", Number(b.getAttribute("data-wpm")) === state.pacerWpm ? "true" : "false");
      });
    });
  });

  // Visual-only pacer toggle (zero speaker audio)
  $("btn-visual-pacer").addEventListener("click", () => {
    state.visualPacerOn = !state.visualPacerOn;
    const btn = $("btn-visual-pacer");
    btn.setAttribute("aria-pressed", state.visualPacerOn ? "true" : "false");
    btn.textContent = state.visualPacerOn ? "Pacer: on" : "Pacer: off";
  });

  // Primary CTAs
  $("btn-warmup-cta").addEventListener("click", () => {
    if (state.countingDown || state.recording) finishRecording();
    else beginRecording("warmup");
  });

  $("btn-drill-cta").addEventListener("click", () => {
    if (state.recording) finishRecording();
    else beginRecording(state.take1 ? "take2" : "take1");
  });

  // Prompt edit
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

  // Scorecard save
  $("btn-save-session").addEventListener("click", saveCurrentSession);

  // Watch list add
  $("btn-add-watch").addEventListener("click", async () => {
    const word = $("watch-word").value.trim();
    const fix = $("watch-fix").value.trim();
    if (!word) return;
    await store.saveWatchItem({
      id: "w-" + Date.now(),
      word,
      fix: fix || "Hit final consonant cleanly",
      addedAt: new Date().toISOString(),
      status: "active"
    });
    $("watch-word").value = "";
    $("watch-fix").value = "";
    state.watchlist = await store.listWatchItems();
    renderWatchlist();
  });

  // Export / Import / Clear all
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
      showBanner("ok", "Imported " + res.importedSessions + " sessions and " + res.importedWatch + " watch-list items.", [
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
    showUndo("All local data cleared.", async () => {
      await store.restoreSnapshot(snap);
      state.sessions = await store.listSessions();
      state.watchlist = await store.listWatchItems();
      renderScorecard();
    });
  });

  // Optional live transcript toggle (OFF by default, switches footer privacy caption immediately)
  $("toggle-transcript").addEventListener("change", (e) => {
    state.transcriptOptIn = Boolean(e.target.checked);
    savePrefs({ transcriptOptIn: state.transcriptOptIn });
    updatePrivacyCaption();
  });
}

// Deterministic Test Hook for Headless Chrome / Playwright & Iris Gates 2/3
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
  simulateError(kind) {
    if (kind === "denied") handleMicError({ name: "NotAllowedError" });
    else if (kind === "no-mic") handleMicError({ name: "NotFoundError" });
    else if (kind === "insecure") handleMicError({ code: "INSECURE_CONTEXT" });
    else if (kind === "interrupted") {
      showBanner("warn", "Recording paused when Safari went to the background. Your partial take is kept.", [
        { label: "Keep partial take", onClick: clearBanner }
      ]);
    } else if (kind === "quota") {
      showBanner("block", "Couldn't save on this device. Export your data, then free space.", [
        { label: "Export JSON", onClick: triggerExportJson }
      ]);
    } else if (kind === "sr-unavailable") {
      showBanner("info", "Acoustic-only estimate (iOS Safari — no live transcript).", [
        { label: "Dismiss", onClick: clearBanner }
      ]);
    }
  },
  setMode(m) {
    setMode(m);
  },
  toggleTranscript(on) {
    state.transcriptOptIn = Boolean(on);
    savePrefs({ transcriptOptIn: state.transcriptOptIn });
    updatePrivacyCaption();
  },
  async exportJsonString() {
    return store.exportJson();
  },
  async clearAll() {
    await store.clearAllData();
    state.sessions = [];
    state.watchlist = [];
    state.warmupTake = null;
    state.take1 = null;
    state.take2 = null;
    renderWarmupResult();
    renderDrillResults();
    renderScorecard();
    updateCtaButtons();
  },
  getState() {
    return {
      mode: state.mode,
      weekday: state.weekday,
      pacerWpm: state.pacerWpm,
      transcriptOptIn: state.transcriptOptIn,
      privacyFooter: $("privacy-footer").textContent,
      hasWarmup: Boolean(state.warmupTake),
      hasTake1: Boolean(state.take1),
      hasTake2: Boolean(state.take2),
      sessionCount: state.sessions.length,
      watchlistCount: state.watchlist.length,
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
  placeStatusSlots();
  state.transcriptOptIn = false; // Always start OFF by default unless user toggles

  const today = getTodayWeekday();
  state.weekday = today.weekday;
  state.isWeekend = today.isWeekend;

  const idbOk = await store.init();
  if (!idbOk) {
    showBanner("warn", "History won't be saved in this window (browser storage is blocked).", [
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
