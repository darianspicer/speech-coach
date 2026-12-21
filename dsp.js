// Speech Coach v1 — Pure Client-Side Web Audio DSP Engine (Zero Dependencies)
// Works identically in browser and Node.js for deterministic 36-case evals.
// Ratified P4/U4: end-of-sentence energy drop compares final 15–20% voiced energy against clause MEDIAN ("vs median").

import { FILLER_PATTERNS, DATED_PHRASE_PATTERNS, countWords } from "./drills.js?v=4.2.2";

export const DSP_VERSION = "4.2.2";
export const TARGET_SR = 16000;

export function resampleTo16k(samples, sampleRate) {
  if (sampleRate === TARGET_SR) {
    return samples instanceof Float32Array ? samples : new Float32Array(samples);
  }
  const ratio = sampleRate / TARGET_SR;
  const outLen = Math.max(1, Math.floor(samples.length / ratio));
  const out = new Float32Array(outLen);
  for (let i = 0; i < outLen; i++) {
    const pos = i * ratio;
    const idx = Math.floor(pos);
    const frac = pos - idx;
    const a = samples[idx] || 0;
    const b = samples[Math.min(idx + 1, samples.length - 1)] || 0;
    out[i] = a + (b - a) * frac;
  }
  return out;
}

// 2nd-order Butterworth high-pass filter at 90 Hz (16 kHz sample rate).
// Strips 30–85 Hz car engine, road, and HVAC rumble while preserving male F0 (95–180 Hz).
export function highPass90Hz(samples, sr = TARGET_SR) {
  const n = samples.length;
  const out = new Float32Array(n);
  if (n === 0) return out;
  const fc = 90;
  const omega = (2 * Math.PI * fc) / sr;
  const cosw = Math.cos(omega);
  const sinw = Math.sin(omega);
  const alpha = sinw / (2 * Math.SQRT1_2); // Q = 0.7071 (Butterworth)
  const a0 = 1 + alpha;
  const b0 = ((1 + cosw) / 2) / a0;
  const b1 = (-(1 + cosw)) / a0;
  const b2 = ((1 + cosw) / 2) / a0;
  const a1 = (-2 * cosw) / a0;
  const a2 = (1 - alpha) / a0;

  let x1 = 0, x2 = 0, y1 = 0, y2 = 0;
  for (let i = 0; i < n; i++) {
    const x0 = samples[i];
    const y0 = b0 * x0 + b1 * x1 + b2 * x2 - a1 * y1 - a2 * y2;
    out[i] = y0;
    x2 = x1; x1 = x0;
    y2 = y1; y1 = y0;
  }
  return out;
}

function percentile(sortedArr, p) {
  if (!sortedArr.length) return -96;
  const idx = Math.min(sortedArr.length - 1, Math.max(0, Math.floor((sortedArr.length - 1) * p)));
  return sortedArr[idx];
}

function median(arr) {
  if (!arr.length) return 0;
  const s = Array.from(arr).sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  return s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2;
}

function goertzelPower(samples, sr, freq) {
  const N = samples.length;
  if (N === 0) return 0;
  const k = Math.round((N * freq) / sr);
  const omega = (2 * Math.PI * k) / N;
  const coeff = 2 * Math.cos(omega);
  let s0 = 0, s1 = 0, s2 = 0;
  for (let i = 0; i < N; i++) {
    s0 = samples[i] + coeff * s1 - s2;
    s2 = s1;
    s1 = s0;
  }
  return (s1 * s1 + s2 * s2 - coeff * s1 * s2) / (N * N);
}

// YIN pitch estimator on a single 40ms frame at 16kHz (70–400 Hz => tau 40..228)
export function yinPitchFrame(frame, sr = TARGET_SR, minFreq = 70, maxFreq = 400, threshold = 0.15) {
  const tauMin = Math.max(2, Math.floor(sr / maxFreq));
  const tauMax = Math.min(Math.floor(frame.length / 2), Math.floor(sr / minFreq));
  if (tauMax <= tauMin) return { f0: 0, aperiodicity: 1 };

  const diff = new Float32Array(tauMax + 1);
  const W = frame.length - tauMax;
  for (let tau = 1; tau <= tauMax; tau++) {
    let sum = 0;
    for (let j = 0; j < W; j++) {
      const d = frame[j] - frame[j + tau];
      sum += d * d;
    }
    diff[tau] = sum;
  }

  const cmnd = new Float32Array(tauMax + 1);
  cmnd[0] = 1;
  let runningSum = 0;
  for (let tau = 1; tau <= tauMax; tau++) {
    runningSum += diff[tau];
    cmnd[tau] = runningSum > 1e-12 ? (diff[tau] * tau) / runningSum : 1;
  }

  let bestTau = -1;
  for (let tau = tauMin; tau <= tauMax; tau++) {
    if (cmnd[tau] < threshold) {
      while (tau + 1 <= tauMax && cmnd[tau + 1] < cmnd[tau]) {
        tau++;
      }
      bestTau = tau;
      break;
    }
  }

  if (bestTau === -1) {
    // Check global minimum if close to threshold for weak harmonics? No — keep strict voicing to reject noise.
    return { f0: 0, aperiodicity: 1 };
  }

  // Parabolic interpolation around bestTau
  let refinedTau = bestTau;
  if (bestTau > tauMin && bestTau < tauMax) {
    const s0 = cmnd[bestTau - 1];
    const s1 = cmnd[bestTau];
    const s2 = cmnd[bestTau + 1];
    const denom = 2 * (2 * s1 - s2 - s0);
    if (Math.abs(denom) > 1e-12) {
      refinedTau = bestTau + (s2 - s0) / denom;
    }
  }

  return { f0: sr / refinedTau, aperiodicity: cmnd[bestTau] };
}

function linearSlope(xs, ys) {
  const n = xs.length;
  if (n < 3) return 0;
  let sx = 0, sy = 0, sxx = 0, sxy = 0;
  for (let i = 0; i < n; i++) {
    sx += xs[i];
    sy += ys[i];
    sxx += xs[i] * xs[i];
    sxy += xs[i] * ys[i];
  }
  const denom = n * sxx - sx * sx;
  return Math.abs(denom) > 1e-9 ? (n * sxy - sx * sy) / denom : 0;
}

export function analyzeAudio(rawSamples, sampleRate = TARGET_SR, options = {}) {
  const t0 = typeof performance !== "undefined" ? performance.now() : Date.now();
  const raw16k = resampleTo16k(rawSamples, sampleRate);
  const sr = TARGET_SR;
  const durationSec = raw16k.length / sr;

  // Clipping & 50/60 Hz hum check on raw signal before high-pass filtering
  let clippedCount = 0;
  let totalEnergy = 0;
  for (let i = 0; i < raw16k.length; i++) {
    const a = Math.abs(raw16k[i]);
    if (a >= 0.99) clippedCount++;
    totalEnergy += a * a;
  }
  const clipRatio = raw16k.length ? clippedCount / raw16k.length : 0;
  const overallRms = Math.sqrt(totalEnergy / Math.max(1, raw16k.length));
  const overallDb = overallRms > 1e-9 ? 20 * Math.log10(overallRms) : -96;

  // Hum check (50 Hz / 60 Hz dominance over first up to 4s)
  const humSlice = raw16k.subarray(0, Math.min(raw16k.length, sr * 4));
  const hum50 = goertzelPower(humSlice, sr, 50);
  const hum60 = goertzelPower(humSlice, sr, 60);
  const meanSq = totalEnergy / Math.max(1, raw16k.length);
  const humRatio = meanSq > 1e-9 ? (hum50 + hum60) / meanSq : 0;
  const humDominant = humRatio > 0.45 && overallDb > -50;

  // 90 Hz Butterworth high-pass filter strips car engine/road/HVAC rumble while preserving voice F0
  const samples = highPass90Hz(raw16k, sr);

  // 20ms frame (320 samples), 10ms hop (160 samples)
  const frameLen = 320;
  const hopLen = 160;
  const hopSec = hopLen / sr; // 0.01s
  const numFrames = Math.max(0, Math.floor((samples.length - frameLen) / hopLen) + 1);
  const frameDb = new Float32Array(numFrames);

  for (let f = 0; f < numFrames; f++) {
    const start = f * hopLen;
    let sum = 0;
    for (let i = 0; i < frameLen; i++) {
      const v = samples[start + i];
      sum += v * v;
    }
    const rms = Math.sqrt(sum / frameLen);
    frameDb[f] = rms > 1e-5 ? 20 * Math.log10(rms) : -96;
  }

  // Noise floor & baseline dBFS
  const sortedDb = Array.from(frameDb).sort((a, b) => a - b);
  const noiseFloorDb = percentile(sortedDb, 0.1);
  const p90Db = percentile(sortedDb, 0.9);

  // Initial voiced candidates (skip first 300ms if take > 2s)
  const skipFrames = durationSec > 2.0 ? 30 : 0;
  const prelimThresh = Math.max(noiseFloorDb + 6, -55);
  const prelimVoiced = [];
  for (let f = skipFrames; f < numFrames; f++) {
    if (frameDb[f] >= prelimThresh) prelimVoiced.push(frameDb[f]);
  }
  const baselineDb = prelimVoiced.length ? median(prelimVoiced) : p90Db;
  const snrDb = baselineDb - noiseFloorDb;

  // Adaptive speech threshold with 30ms hysteresis (3 frames) + local rolling floor
  // for rising ambient/HVAC noise during deliberate pauses (v4.2 unscripted fix).
  const speechThreshDb = Math.max(noiseFloorDb + 6, baselineDb - 25, -55);
  const releaseThreshDb = speechThreshDb - 2.5;

  // Compute local rolling floor at 10-frame (100ms) granularity over +-4.0s window.
  // Only raises above global noiseFloorDb when local quiet frames are stationary (p20 - p05 <= 5 dB)
  // and safely below speech (capped at baselineDb - 12 dB), so clean/continuous speech is untouched.
  const floorStride = 50; // 0.5s granularity (<2ms for 60s clip)
  const floorRadius = 400; // +-4.0s
  const floorSteps = Math.ceil(numFrames / floorStride);
  const localFloorSteps = new Float32Array(floorSteps);
  const floorCapDb = baselineDb - 12;
  for (let s = 0; s < floorSteps; s++) {
    const center = s * floorStride;
    const lo = Math.max(0, center - floorRadius);
    const hi = Math.min(numFrames - 1, center + floorRadius);
    const win = [];
    for (let k = lo; k <= hi; k += 8) {
      if (frameDb[k] > -90) win.push(frameDb[k]);
    }
    let lf = noiseFloorDb;
    if (win.length >= 16) {
      win.sort((a, b) => a - b);
      const p05 = percentile(win, 0.05);
      const p15 = percentile(win, 0.15);
      const p20 = percentile(win, 0.20);
      // Engage only when ambient noise genuinely rises >= +4 dB above global floor and is stationary
      if (p20 - p05 <= 5.0 && p15 >= noiseFloorDb + 4.0) {
        lf = Math.max(noiseFloorDb, Math.min(p15, floorCapDb));
      }
    }
    localFloorSteps[s] = lf;
  }

  const voiced = new Uint8Array(numFrames);
  let active = false;
  let silentStreak = 0;
  for (let f = 0; f < numFrames; f++) {
    const localFloor = localFloorSteps[Math.min(floorSteps - 1, (f / floorStride) | 0)];
    const frameOnsetDb = Math.max(speechThreshDb, localFloor + 6.0);
    const frameReleaseDb = Math.max(releaseThreshDb, localFloor + 3.0);
    if (!active) {
      if (frameDb[f] >= frameOnsetDb) {
        active = true;
        silentStreak = 0;
        voiced[f] = 1;
      }
    } else {
      if (frameDb[f] >= frameReleaseDb) {
        silentStreak = 0;
        voiced[f] = 1;
      } else {
        silentStreak++;
        if (silentStreak <= 3) {
          voiced[f] = 1;
        } else {
          active = false;
          for (let k = Math.max(0, f - 2); k <= f; k++) voiced[k] = 0;
        }
      }
    }
  }

  // Trim leading and trailing silence
  let firstVoiced = -1;
  let lastVoiced = -1;
  let voicedFramesCount = 0;
  for (let f = 0; f < numFrames; f++) {
    if (voiced[f]) {
      if (firstVoiced === -1) firstVoiced = f;
      lastVoiced = f;
      voicedFramesCount++;
    }
  }
  const voicedSec = voicedFramesCount * hopSec;
  const activeSpanSec = firstVoiced !== -1 ? (lastVoiced - firstVoiced + 1) * hopSec : 0;

  // YIN F0 tracking on 2x-decimated 8 kHz signal (40ms = 320 samples, 20ms stride)
  // 70–400 Hz is well below 4 kHz Nyquist; 8x faster while keeping sub-Hz parabolic precision.
  const sr8k = 8000;
  const len8k = Math.floor(samples.length / 2);
  const samples8k = new Float32Array(len8k);
  for (let i = 0; i < len8k; i++) {
    samples8k[i] = 0.5 * (samples[i * 2] + samples[i * 2 + 1]);
  }
  const f0Len8k = 320;
  const hop8k = 80; // 10ms at 8kHz
  const rawF0 = new Float32Array(numFrames);
  let pitchedFrames = 0;
  let checkedVoiced = 0;
  for (let f = 0; f < numFrames; f += 2) {
    if (!voiced[f]) continue;
    checkedVoiced++;
    const start8k = f * hop8k;
    if (start8k + f0Len8k > len8k) break;
    const res = yinPitchFrame(samples8k.subarray(start8k, start8k + f0Len8k), sr8k, 70, 400, 0.15);
    if (res.f0 > 0) {
      rawF0[f] = res.f0;
      if (f + 1 < numFrames && voiced[f + 1]) rawF0[f + 1] = res.f0;
      pitchedFrames++;
    }
  }
  const pitchVoicingRatio = checkedVoiced > 0 ? pitchedFrames / checkedVoiced : 0;

  // Bad-audio honesty guards
  const qualityFlags = {
    tooShort: durationSec < 1.0,
    noSpeech: voicedSec < 1.0 || pitchedFrames < 10,
    // -52 dBFS keeps genuine arm's-length iPhone speech (~-38..-42 dBFS) reliable;
    // whisper/dead-mic fixtures sit at <= -61 dBFS and still trip this guard.
    tooQuiet: baselineDb < -52,
    clipping: clipRatio >= 0.01,
    humDominant,
    noisy: (snrDb < 6 && noiseFloorDb > -44) || (voicedFramesCount >= 30 && pitchVoicingRatio < 0.18),
    tooNoisy: (snrDb < 6 && noiseFloorDb > -44) || (voicedFramesCount >= 30 && pitchVoicingRatio < 0.18),
    shortAdvisory: durationSec >= 1.0 && durationSec < 10.0
  };

  let guardReason = null;
  if (qualityFlags.tooShort) guardReason = "Too short to score (under 1 second).";
  else if (qualityFlags.humDominant) guardReason = "Background hum detected without clear speech.";
  else if (qualityFlags.tooQuiet) guardReason = "Low mic input — move closer or check your input device.";
  else if (qualityFlags.clipping) guardReason = "Input is distorting (clipping) — lower input gain or move back.";
  else if (qualityFlags.noisy) guardReason = "Too much background noise to score.";
  else if (qualityFlags.noSpeech) guardReason = "No speech detected in this recording.";

  const reliable = !guardReason;
  const noisyWarning = reliable && snrDb >= 6 && snrDb < 12 && noiseFloorDb > -48 && voicedSec >= 1.5 && pitchedFrames >= 10;

  // Pauses (>= 250ms inside [firstVoiced, lastVoiced])
  const pauses = [];
  if (firstVoiced !== -1) {
    let runStart = -1;
    for (let f = firstVoiced; f <= lastVoiced; f++) {
      if (!voiced[f]) {
        if (runStart === -1) runStart = f;
      } else if (runStart !== -1) {
        const durSec = (f - runStart) * hopSec;
        if (durSec >= 0.25) {
          const kind = durSec < 0.8 ? "short" : durSec <= 1.5 ? "intentional" : "long";
          pauses.push({ startSec: runStart * hopSec, endSec: f * hopSec, durationSec: durSec, kind });
        }
        runStart = -1;
      }
    }
  }

  const intentionalPauses = pauses.filter((p) => p.durationSec >= 0.8);
  const beatPauses = pauses.filter((p) => p.durationSec >= 0.8); // intentional or long
  const avgPauseSec = pauses.length
    ? pauses.reduce((acc, p) => acc + p.durationSec, 0) / pauses.length
    : 0;

  // Rushed stretch: >18s of speech without a >=0.8s pause
  let maxStretchSec = 0;
  if (firstVoiced !== -1) {
    let segStart = firstVoiced * hopSec;
    for (const p of beatPauses) {
      maxStretchSec = Math.max(maxStretchSec, p.startSec - segStart);
      segStart = p.endSec;
    }
    maxStretchSec = Math.max(maxStretchSec, (lastVoiced + 1) * hopSec - segStart);
  }
  const rushedStretch = maxStretchSec > 18.0;

  // Syllable-nuclei pace estimate
  const smoothDb = new Float32Array(numFrames);
  for (let f = 0; f < numFrames; f++) {
    const a = frameDb[Math.max(0, f - 1)];
    const b = frameDb[f];
    const c = frameDb[Math.min(numFrames - 1, f + 1)];
    smoothDb[f] = (a + b + c) / 3;
  }
  const peakMinDb = baselineDb - 14;
  const minPeakGapFrames = 10; // 100ms
  let nucleiCount = 0;
  let lastPeakFrame = -100;
  let minSinceLastPeak = 999;

  for (let f = Math.max(1, firstVoiced); f <= Math.min(numFrames - 2, lastVoiced); f++) {
    if (!voiced[f]) {
      minSinceLastPeak = -96;
      continue;
    }
    if (smoothDb[f] < minSinceLastPeak) minSinceLastPeak = smoothDb[f];
    const isLocalMax =
      smoothDb[f] >= smoothDb[f - 1] &&
      smoothDb[f] > smoothDb[f + 1] &&
      smoothDb[f] >= peakMinDb;
    if (isLocalMax && f - lastPeakFrame >= minPeakGapFrames) {
      const dipFromPrev = lastPeakFrame < 0 ? 10 : smoothDb[lastPeakFrame] - minSinceLastPeak;
      const riseFromDip = smoothDb[f] - minSinceLastPeak;
      if (lastPeakFrame < 0 || (dipFromPrev >= 2.0 && riseFromDip >= 2.0)) {
        nucleiCount++;
        lastPeakFrame = f;
        minSinceLastPeak = smoothDb[f];
      }
    }
  }

  const syllablesPerMin = activeSpanSec > 0 ? (nucleiCount / activeSpanSec) * 60 : 0;
  const estimatedWpm = activeSpanSec > 0 ? Math.round(syllablesPerMin / 1.45) : 0;
  // v4.2 unscripted fix: active speaking-time WPM excludes deliberate thinking pauses >= 0.8s
  const sumPausesGe08Sec = intentionalPauses.reduce((acc, p) => acc + p.durationSec, 0);
  const activeSpeakSec = activeSpanSec > 0 ? Math.max(0.5, activeSpanSec - sumPausesGe08Sec) : 0;
  const activeSyllablesPerMin = activeSpeakSec > 0 ? (nucleiCount / activeSpeakSec) * 60 : 0;
  const activeWpm = activeSpeakSec > 0 ? Math.round(activeSyllablesPerMin / 1.45) : 0;

  // Script WPM (if read-aloud completed) & Transcript WPM (if opt-in transcript present)
  const scriptWordCount = options.scriptWordCount || 0;
  const scriptWpm =
    scriptWordCount > 0 && activeSpanSec > 0 ? Math.round((scriptWordCount / activeSpanSec) * 60) : null;
  const transcriptWords = options.transcript ? countWords(options.transcript) : 0;
  const transcriptWpm =
    transcriptWords > 0 && activeSpanSec > 0 ? Math.round((transcriptWords / activeSpanSec) * 60) : null;

  // Primary display WPM + explicit source label
  let displayWpm = estimatedWpm;
  let wpmSource = "≈ WPM · acoustic estimate";
  if (transcriptWpm !== null) {
    displayWpm = transcriptWpm;
    wpmSource = "transcript word count";
  } else if (scriptWpm !== null && options.completedReadAloud) {
    displayWpm = scriptWpm;
    wpmSource = "script word count";
  }

  // Filter F0 octave jumps (>12 st from local 5-frame median)
  const cleanF0 = new Float32Array(numFrames);
  const allPitched = [];
  for (let f = 0; f < numFrames; f++) {
    if (rawF0[f] <= 0) continue;
    const neigh = [];
    for (let k = Math.max(0, f - 4); k <= Math.min(numFrames - 1, f + 4); k++) {
      if (rawF0[k] > 0) neigh.push(rawF0[k]);
    }
    const localMed = neigh.length >= 3 ? median(neigh) : rawF0[f];
    const diffSt = Math.abs(12 * Math.log2(rawF0[f] / localMed));
    if (diffSt <= 12) {
      cleanF0[f] = rawF0[f];
      allPitched.push(rawF0[f]);
    }
  }

  const medianF0 = allPitched.length ? median(allPitched) : 0;
  const semitones = medianF0 > 0 ? allPitched.map((v) => 12 * Math.log2(v / medianF0)).sort((a, b) => a - b) : [];
  const pitchSpreadSt = semitones.length >= 5 ? percentile(semitones, 0.9) - percentile(semitones, 0.1) : 0;
  const monotone = reliable && pitchSpreadSt < 4.0;

  // Clause segmentation (split on pauses >= 500ms, fallback >= 250ms)
  const splitPauses = pauses.filter((p) => p.durationSec >= 0.5);
  const clausePauses = splitPauses.length ? splitPauses : pauses;
  const clauseSplitRule = splitPauses.length
    ? "pause>=500ms"
    : pauses.length
    ? "fallback>=250ms"
    : "single-run";

  const rawClauseBounds = [];
  if (firstVoiced !== -1) {
    let cStart = firstVoiced;
    for (const p of clausePauses) {
      const pStartFrame = Math.round(p.startSec / hopSec);
      const pEndFrame = Math.round(p.endSec / hopSec);
      rawClauseBounds.push([cStart, Math.max(cStart, pStartFrame - 1)]);
      cStart = Math.min(lastVoiced, pEndFrame);
    }
    rawClauseBounds.push([cStart, lastVoiced]);
  }

  let validClauseCount = 0;
  let measuredClauses = 0;
  let measuredGoodCloses = 0;
  let risingEndings = 0;
  let fallingEndings = 0;
  let trailingOffCount = 0;
  const clauseDropsDb = [];
  const clauseEndSlopes = [];
  const clauses = [];
  const pins = [];

  const fmtPinTime = (ms) => {
    const s = Math.max(0, Math.round(ms / 1000));
    const m = Math.floor(s / 60);
    const r = s % 60;
    return m + ":" + String(r).padStart(2, "0");
  };

  for (let idx = 0; idx < rawClauseBounds.length; idx++) {
    const [cStart, cEnd] = rawClauseBounds[idx];
    const startMs = Math.round(cStart * hopSec * 1000);
    const endMs = Math.round((cEnd + 1) * hopSec * 1000);
    const durationMs = Math.max(0, endMs - startMs);

    const vFrames = [];
    for (let f = cStart; f <= cEnd; f++) {
      if (voiced[f]) vFrames.push(f);
    }
    const voicedMs = Math.round(vFrames.length * hopSec * 1000);

    // Peak amplitude inside clause range
    const s0 = Math.max(0, cStart * hopLen);
    const s1 = Math.min(samples.length, (cEnd + 1) * hopLen + frameLen);
    let peakAmp = 0;
    for (let i = s0; i < s1; i++) {
      const a = Math.abs(samples[i]);
      if (a > peakAmp) peakAmp = a;
    }

    const closeWinStartMs = Math.max(startMs, endMs - 15000);
    const closeWin = { startMs: closeWinStartMs, endMs };

    if (vFrames.length < 40) {
      clauses.push({
        id: "c" + (idx + 1),
        index: idx + 1,
        startMs,
        endMs,
        durationMs,
        voicedMs,
        valid: false,
        medianDb: null,
        tailDb: null,
        trailOffDb: null,
        trailOffFlag: false,
        endSlopeSt: null,
        uptalkFlag: false,
        fallingFlag: false,
        slopeMeasured: false,
        peakAmp: Number(peakAmp.toFixed(3)),
        closeWindow: closeWin,
        pins: []
      });
      continue;
    }

    validClauseCount++;

    // End-of-phrase volume drop: final 18% of voiced frames vs clause MEDIAN (ratified P4/U4)
    const vDb = vFrames.map((f) => frameDb[f]);
    const clauseMedDb = median(vDb);
    const tailCount = Math.max(3, Math.round(vFrames.length * 0.18));
    const tailDbArr = vDb.slice(-tailCount);
    const tailMeanDb = tailDbArr.reduce((a, b) => a + b, 0) / tailDbArr.length;
    const dropDb = tailMeanDb - clauseMedDb;
    clauseDropsDb.push(dropDb);
    const isTrailOff = dropDb <= -6.0;
    if (isTrailOff) trailingOffCount++;

    // Final-400ms inflection slope (semitones/sec)
    const endFrame = vFrames[vFrames.length - 1];
    const windowStart = Math.max(cStart, endFrame - 40);
    const xs = [];
    const ys = [];
    if (medianF0 > 0) {
      for (let f = windowStart; f <= endFrame; f++) {
        if (cleanF0[f] > 0) {
          xs.push((f - windowStart) * hopSec);
          ys.push(12 * Math.log2(cleanF0[f] / medianF0));
        }
      }
    }

    let slopeMeasured = false;
    let endSlopeSt = null;
    let isUptalk = false;
    let isFalling = false;

    if (xs.length >= 6) {
      slopeMeasured = true;
      measuredClauses++;
      const slope = linearSlope(xs, ys);
      endSlopeSt = Number(slope.toFixed(2));
      clauseEndSlopes.push(slope);
      if (slope >= 2.0) {
        risingEndings++;
        isUptalk = true;
      } else if (slope <= -2.0) {
        fallingEndings++;
        isFalling = true;
      }
      if (!isUptalk && !isTrailOff) {
        measuredGoodCloses++;
      }
    }

    const clausePins = [];
    if (reliable) {
      const timeStr = fmtPinTime(endMs);
      if (isTrailOff) {
        const p = {
          id: "pin-trail-" + (idx + 1),
          kind: "trail-off",
          glyph: "↘",
          tone: "block",
          clauseId: "c" + (idx + 1),
          atMs: endMs,
          playStartMs: Math.max(0, endMs - 2000),
          playEndMs: Math.min(Math.round(durationSec * 1000), endMs + 400),
          label: "Trailed off (" + dropDb.toFixed(1) + " dB vs median)",
          coaching: "Hold breath through the final noun",
          timeLabel: timeStr
        };
        clausePins.push(p);
        pins.push(p);
      }
      if (isUptalk) {
        const p = {
          id: "pin-uptalk-" + (idx + 1),
          kind: "uptalk",
          glyph: "▲",
          tone: "warn",
          clauseId: "c" + (idx + 1),
          atMs: endMs,
          playStartMs: Math.max(0, endMs - 2000),
          playEndMs: Math.min(Math.round(durationSec * 1000), endMs + 400),
          label: "Pitch rose (+" + Math.abs(endSlopeSt).toFixed(1) + " st/s)",
          coaching: "Land your final word down, like a period",
          timeLabel: timeStr
        };
        clausePins.push(p);
        pins.push(p);
      }
    }

    clauses.push({
      id: "c" + (idx + 1),
      index: idx + 1,
      startMs,
      endMs,
      durationMs,
      voicedMs,
      valid: true,
      medianDb: Number(clauseMedDb.toFixed(1)),
      tailDb: Number(tailMeanDb.toFixed(1)),
      trailOffDb: Number(dropDb.toFixed(2)),
      trailOffFlag: reliable ? isTrailOff : false,
      endSlopeSt: reliable ? endSlopeSt : null,
      uptalkFlag: reliable ? isUptalk : false,
      fallingFlag: reliable ? isFalling : false,
      slopeMeasured: reliable ? slopeMeasured : false,
      peakAmp: Number(peakAmp.toFixed(3)),
      closeWindow: closeWin,
      pins: clausePins
    });
  }

  // Measurable Rush (») & Missing pause (‖) pins — ONLY when cleanly measurable at $0 COGS
  if (reliable && rushedStretch && firstVoiced !== -1) {
    let segStart = firstVoiced * hopSec;
    let longestEnd = (lastVoiced + 1) * hopSec;
    let longestDur = 0;
    for (const p of beatPauses) {
      const d = p.startSec - segStart;
      if (d > longestDur) {
        longestDur = d;
        longestEnd = p.startSec;
      }
      segStart = p.endSec;
    }
    const tailDur = (lastVoiced + 1) * hopSec - segStart;
    if (tailDur > longestDur) {
      longestDur = tailDur;
      longestEnd = (lastVoiced + 1) * hopSec;
    }
    const atMs = Math.round(longestEnd * 1000);
    pins.push({
      id: "pin-rush-1",
      kind: "rush",
      glyph: "»",
      tone: "warn",
      clauseId: clauses.length ? clauses[clauses.length - 1].id : null,
      atMs,
      playStartMs: Math.max(0, atMs - 2000),
      playEndMs: Math.min(Math.round(durationSec * 1000), atMs + 400),
      label: "Ran " + Math.round(longestDur) + "s without a pause",
      coaching: "Drop a clean 0.8s beat before your key point",
      timeLabel: fmtPinTime(atMs)
    });
  } else if (reliable && durationSec >= 10.0 && intentionalPauses.length === 0 && clauses.length > 0) {
    // Missing intentional pause before final close (cleanly measurable: >=10s take with 0 intentional >=0.8s pauses)
    const lastClause = clauses[clauses.length - 1];
    const atMs = lastClause.startMs;
    pins.push({
      id: "pin-pause-1",
      kind: "missing-pause",
      glyph: "‖",
      tone: "warn",
      clauseId: lastClause.id,
      atMs,
      playStartMs: Math.max(0, atMs - 2000),
      playEndMs: Math.min(Math.round(durationSec * 1000), atMs + 400),
      label: "No full beat before final phrase",
      coaching: "Hold a 0.8s pause before landing your close",
      timeLabel: fmtPinTime(atMs)
    });
  }

  // Sort pins chronologically
  pins.sort((a, b) => a.atMs - b.atMs);

  // Primary 15s surgical close window: target the last flagged close clause, else the last valid clause, else final 15s
  const totalMs = Math.round(durationSec * 1000);
  const flaggedClauses = clauses.filter((c) => c.valid && (c.trailOffFlag || c.uptalkFlag));
  const validClauses = clauses.filter((c) => c.valid);
  const targetCloseClause = flaggedClauses.length
    ? flaggedClauses[flaggedClauses.length - 1]
    : validClauses.length
    ? validClauses[validClauses.length - 1]
    : null;
  const closeWindow = targetCloseClause
    ? {
        clauseId: targetCloseClause.id,
        startMs: targetCloseClause.closeWindow.startMs,
        endMs: targetCloseClause.closeWindow.endMs,
        durationMs: Math.max(0, targetCloseClause.closeWindow.endMs - targetCloseClause.closeWindow.startMs)
      }
    : {
        clauseId: null,
        startMs: Math.max(0, totalMs - 15000),
        endMs: totalMs,
        durationMs: Math.min(totalMs, 15000)
      };

  const avgDropDb = clauseDropsDb.length
    ? clauseDropsDb.reduce((a, b) => a + b, 0) / clauseDropsDb.length
    : 0;
  const endEnergyPctVsMedian = Math.max(
    0,
    Math.min(150, Math.round(Math.pow(10, avgDropDb / 20) * 100))
  );
  const trailingOff = reliable && trailingOffCount > 0;
  const uptalkCue = reliable && risingEndings > 0 && risingEndings >= fallingEndings;

  // Pace zone classification (v4.0 calibrated: 125–150 full credit; <120 or >170 blocker)
  let paceZone = "in-range";
  if (!reliable) paceZone = "unreliable";
  else if (displayWpm < 120 || displayWpm > 170) paceZone = "blocker";
  else if (displayWpm < 125 || displayWpm > 150) paceZone = "caution";

  // Suggested Speed & Pacing 1–5 score (only dimension with suggestion per Iris §5)
  let suggestedSpeedScore = null;
  if (reliable) {
    if (displayWpm < 120 || displayWpm > 170 || rushedStretch) suggestedSpeedScore = 2;
    else if (displayWpm >= 125 && displayWpm <= 150 && intentionalPauses.length >= 1) suggestedSpeedScore = 5;
    else if (displayWpm >= 120 && displayWpm <= 160) suggestedSpeedScore = 4;
    else suggestedSpeedScore = 3;
  }

  // Downsampled pitch trace (up to 120 points) for calm visual rendering
  const tracePoints = [];
  const step = Math.max(1, Math.floor(numFrames / 120));
  for (let f = 0; f < numFrames; f += step) {
    tracePoints.push({
      t: Number((f * hopSec).toFixed(2)),
      dbRel: Number((frameDb[f] - baselineDb).toFixed(1)),
      st: cleanF0[f] > 0 && medianF0 > 0 ? Number((12 * Math.log2(cleanF0[f] / medianF0)).toFixed(2)) : null
    });
  }

  // 50ms amplitude envelope for v4 100px Annotated Waveform (800 samples per bin at 16 kHz)
  const binMs = 50;
  const binSamples = Math.round((sr * binMs) / 1000); // 800
  const numBins = Math.max(1, Math.ceil(samples.length / binSamples));
  const peaks = new Array(numBins);
  for (let b = 0; b < numBins; b++) {
    const bStart = b * binSamples;
    const bEnd = Math.min(samples.length, bStart + binSamples);
    let pk = 0;
    for (let i = bStart; i < bEnd; i++) {
      const a = Math.abs(samples[i]);
      if (a > pk) pk = a;
    }
    peaks[b] = Number(pk.toFixed(3));
  }
  const waveformBins = { binMs, durationMs: totalMs, peaks };

  const analysisMs = (typeof performance !== "undefined" ? performance.now() : Date.now()) - t0;

  return {
    dspVersion: DSP_VERSION,
    reliable,
    noisyWarning,
    guardReason,
    qualityFlags,
    durationSec: Number(durationSec.toFixed(2)),
    voicedSec: Number(voicedSec.toFixed(2)),
    activeSpanSec: Number(activeSpanSec.toFixed(2)),
    activeSpeakSec: Number(activeSpeakSec.toFixed(2)),
    baselineDb: Number(baselineDb.toFixed(1)),
    noiseFloorDb: Number(noiseFloorDb.toFixed(1)),
    snrDb: Number(snrDb.toFixed(1)),
    clipRatio: Number(clipRatio.toFixed(4)),
    nucleiCount,
    estimatedWpm,
    activeWpm,
    scriptWpm,
    transcriptWpm,
    displayWpm: reliable ? displayWpm : null,
    wpmSource,
    paceZone,
    suggestedSpeedScore,
    pauses,
    pauseCount: pauses.length,
    intentionalPauseCount: intentionalPauses.length,
    avgPauseSec: Number(avgPauseSec.toFixed(2)),
    maxStretchSec: Number(maxStretchSec.toFixed(2)),
    rushedStretch,
    medianF0Hz: Number(medianF0.toFixed(1)),
    pitchSpreadSt: Number(pitchSpreadSt.toFixed(2)),
    monotone,
    clauseCount: validClauseCount,
    measuredClauses,
    downwardCloses: measuredGoodCloses,
    measuredGoodCloses,
    downwardCloseRatio: reliable && measuredClauses > 0
      ? Number((measuredGoodCloses / measuredClauses).toFixed(2))
      : null,
    risingEndings,
    fallingEndings,
    uptalkCue,
    clauseEndSlopes: clauseEndSlopes.map((v) => Number(v.toFixed(2))),
    avgDropDb: Number(avgDropDb.toFixed(2)),
    endEnergyPctVsMedian,
    endEnergyLabel: "vs median",
    trailingOffCount,
    trailingOff,
    tracePoints,
    clausesVersion: 1,
    clauseSplitRule,
    clauses,
    closeWindow,
    pins,
    waveformBins,
    analysisMs: Number(analysisMs.toFixed(2))
  };
}

export function analyzeTranscriptText(text, referenceScript = "") {
  if (!text || !text.trim()) {
    return { wordCount: 0, fillers: [], fillerTotal: 0, datedPhrases: [], datedTotal: 0, weCount: 0, iDecidedCount: 0, wordDiff: null };
  }
  const fillers = [];
  let fillerTotal = 0;
  for (const p of FILLER_PATTERNS) {
    const m = text.match(p.regex);
    if (m && m.length) {
      fillers.push({ label: p.label, count: m.length });
      fillerTotal += m.length;
    }
  }
  const datedPhrases = [];
  let datedTotal = 0;
  for (const p of DATED_PHRASE_PATTERNS) {
    const m = text.match(p.regex);
    if (m && m.length) {
      datedPhrases.push({ label: p.label, count: m.length });
      datedTotal += m.length;
    }
  }
  const weMatches = text.match(/\bwe\b/gi);
  const iDecidedMatches = text.match(/\bi (?:decided|chose|cut|called|owned|led|shipped|stopped)\b/gi);

  let wordDiff = null;
  if (referenceScript && referenceScript.trim()) {
    const norm = (s) =>
      s
        .toLowerCase()
        .replace(/[^a-z0-9'\s-]/g, " ")
        .split(/\s+/)
        .filter(Boolean);
    const refWords = norm(referenceScript);
    const spokenSet = new Set(norm(text));
    const missed = refWords.filter((w) => !spokenSet.has(w));
    wordDiff = {
      referenceCount: refWords.length,
      missedWords: Array.from(new Set(missed)).slice(0, 12),
      note: "Approximate (browser speech-to-text may auto-correct some dropped word endings)"
    };
  }

  return {
    wordCount: countWords(text),
    fillers,
    fillerTotal,
    datedPhrases,
    datedTotal,
    weCount: weMatches ? weMatches.length : 0,
    iDecidedCount: iDecidedMatches ? iDecidedMatches.length : 0,
    wordDiff
  };
}

// ==========================================================================
// Speech Coach v3 — C-Suite Readiness Score & Live Trailing-Silence Auto-Stop
// ==========================================================================

export function computeReadinessScore(metrics, { slot = "warmup" } = {}) {
  if (!metrics || !metrics.reliable) {
    const reason = (metrics && metrics.guardReason) || "Not enough clear speech to score.";
    const isClipping = /clip|distort/i.test(reason);
    const isShort = /short/i.test(reason);
    const isNoSpeech = /no speech/i.test(reason);
    let note = "Unmeasurable — retake closer to the mic.";
    if (isClipping) note = "Unmeasurable — input is distorting. Move back from the mic.";
    else if (isShort) note = "Unmeasurable — too short to score.";
    else if (isNoSpeech) note = "Unmeasurable — no speech detected.";
    return {
      score: null,
      rawScore: null,
      capped: false,
      capReasons: [],
      verdict: "unmeasurable",
      verdictLabel: "Retake Recommended",
      badgeTone: "block",
      note,
      guardReason: reason,
      noisyWarning: false,
      topFix: reason,
      highestLeverage: null,
      components: null,
      tiles: [
        { key: "pace", label: "Pace", statusText: "Not measured", statusTone: "muted", copy: "Not measured" },
        { key: "closes", label: "Closes", statusText: "Not measured", statusTone: "muted", copy: "Not measured" },
        { key: "range", label: "Range", statusText: "Not measured", statusTone: "muted", copy: "Not measured" },
        { key: "pauses", label: "Pauses", statusText: "Not measured", statusTone: "muted", copy: "Not measured" }
      ]
    };
  }

  const wpm = Number(metrics.displayWpm) || 0;
  const trailingCount = Math.max(metrics.trailingOffCount || 0, metrics.trailingOff ? 1 : 0);
  const risingCount = Math.max(metrics.risingEndings || 0, metrics.uptalkCue ? 1 : 0);
  const problemCloses = trailingCount + risingCount;
  const clauseCount = Math.max(metrics.clauseCount || 0, problemCloses);
  const fallingGood = Math.max(0, clauseCount - problemCloses);
  const intentionalPauses = metrics.intentionalPauseCount || 0;
  const pauseCount = metrics.pauseCount || 0;
  const rushedStretch = Boolean(metrics.rushedStretch);
  const pitchSt = Number(metrics.pitchSpreadSt) || 0;

  // Component 1: Closes (30%) — ratio-based (100 * good / valid) so 1 slip among many clauses is proportional
  let closesScore = 100;
  if (problemCloses === 0) {
    closesScore = 100;
  } else if (metrics.uptalkCue && metrics.trailingOff && fallingGood === 0) {
    closesScore = 0;
  } else {
    closesScore = Math.round((100 * fallingGood) / Math.max(1, clauseCount));
  }

  // Component 2: Pace (25%) — continuous linear ramp with 125–150 WPM full credit (Sage cold-read calibration)
  let paceScore = 0;
  if (wpm >= 125 && wpm <= 150) {
    paceScore = 100;
  } else if (wpm < 125) {
    paceScore = Math.round(Math.max(0, Math.min(100, ((wpm - 105) / 20) * 100)));
  } else {
    paceScore = Math.round(Math.max(0, Math.min(100, ((180 - wpm) / 30) * 100)));
  }

  // Component 3: Pauses (25%) — deliberate pauses >= 0.8s (including >1.5s calm beats); rushedStretch kept separate
  let pausesScore = 0;
  if (rushedStretch || pauseCount === 0) pausesScore = 0;
  else if (intentionalPauses >= 2) pausesScore = 100;
  else if (intentionalPauses === 1) pausesScore = 75;
  else pausesScore = 50;

  // Component 4: Pitch Range (20%) — continuous linear ramp from 1.5 st (25) to 5.0 st (100)
  let rangeScore = 25;
  if (pitchSt >= 5.0) {
    rangeScore = 100;
  } else if (pitchSt <= 1.5) {
    rangeScore = 25;
  } else {
    rangeScore = Math.round(25 + ((pitchSt - 1.5) / 3.5) * 75);
  }

  const rawScore = Math.round(
    0.30 * closesScore +
    0.25 * paceScore +
    0.25 * pausesScore +
    0.20 * rangeScore
  );

  // Strict C-suite hard caps (never award false Board-Ready >= 85)
  const capReasons = [];
  if (trailingCount > 0) capReasons.push("trailing close");
  if (risingCount > 0) capReasons.push("rising close");
  if (rushedStretch) capReasons.push("rushed stretch");
  if (wpm < 120 || wpm > 170) capReasons.push("pace outside 120–170 WPM");

  const capped = capReasons.length > 0 && rawScore > 84;
  const score = capReasons.length > 0 ? Math.min(rawScore, 84) : rawScore;

  // Plain-English tile copy & fix sentences (Sage Calm 120–129 / Steady 130–140 / Brisk 141–155)
  let paceCopy = "Steady pace · " + wpm + " WPM";
  let paceFix = "";
  if (wpm >= 125 && wpm <= 129) {
    paceCopy = "Calm pace · " + wpm + " WPM";
  } else if (wpm >= 130 && wpm <= 140) {
    paceCopy = "Steady pace · " + wpm + " WPM";
  } else if (wpm >= 141 && wpm <= 150) {
    paceCopy = "Brisk pace · " + wpm + " WPM";
  } else if (wpm > 165) {
    paceCopy = "Rushed · " + wpm + " WPM — breathe at clauses";
    paceFix = "slow down and breathe at clauses";
  } else if (wpm > 150) {
    paceCopy = "Slightly quick · " + wpm + " WPM — breathe at periods";
    paceFix = "slow slightly and breathe at periods";
  } else if (wpm >= 120) {
    paceCopy = "Calm · " + wpm + " WPM — lift slightly";
    paceFix = "lift pace slightly toward 130 WPM";
  } else {
    paceCopy = "Slow · " + wpm + " WPM — tighten pauses";
    paceFix = "tighten pauses and lift pace";
  }

  let closesCopy = clauseCount > 0
    ? "Strong downward landing · " + fallingGood + "/" + clauseCount
    : "Strong downward landing";
  let closesFix = "";
  if (trailingCount > 0) {
    closesCopy = "Trailed off on " + trailingCount + " close" + (trailingCount > 1 ? "s" : "") + " — hold last word";
    closesFix = "hold breath through the last word on your closes";
  } else if (risingCount > 0) {
    closesCopy = "Pitch rose on " + risingCount + " close" + (risingCount > 1 ? "s" : "") + " — land low";
    closesFix = "drop pitch on your final word";
  }

  let rangeCopy = "Dynamic vocal range";
  let rangeFix = "";
  if (pitchSt < 4) {
    rangeCopy = "Flat / monotone — punch key nouns";
    rangeFix = "punch key nouns with more pitch contrast";
  } else if (pitchSt < 5) {
    rangeCopy = "Moderate range — punch key nouns";
    rangeFix = "punch key nouns with more pitch contrast";
  }

  let pausesCopy = "Deliberate executive pauses";
  let pausesFix = "";
  if (rushedStretch) {
    const stretch = Math.round(metrics.maxStretchSec || 18);
    pausesCopy = "Ran " + stretch + "s without a pause — break it up";
    pausesFix = "drop a clean 1s pause every 15s";
  } else if (pauseCount === 0) {
    pausesCopy = "Wall of sound — insert 0.5s beats";
    pausesFix = "insert 0.5s beats between ideas";
  } else if (intentionalPauses === 0) {
    pausesCopy = "No full beats — hold 0.8s at periods";
    pausesFix = "add 0.8s beats at periods";
  } else if (intentionalPauses === 1) {
    pausesCopy = "Only 1 beat — add 0.5s pauses at commas";
    pausesFix = "add 0.5s beats at commas";
  }

  // Highest-leverage fix: lowest component score; tie order Closes -> Pauses -> Pace -> Range
  const ranked = [
    { key: "closes", score: closesScore, fix: closesFix, order: 0 },
    { key: "pauses", score: pausesScore, fix: pausesFix, order: 1 },
    { key: "pace", score: paceScore, fix: paceFix, order: 2 },
    { key: "range", score: rangeScore, fix: rangeFix, order: 3 }
  ].sort((a, b) => a.score - b.score || a.order - b.order);

  const weakest = ranked[0];
  const topFix = weakest.fix || "hold steady authority through Take 2";

  // Verdict badges (CPO Ratified: >=85 Board-Ready, 70-84 One Fix Needed, <70 Retake Recommended)
  let verdict = "retake";
  let verdictLabel = "Retake Recommended";
  let badgeTone = "block";
  let note = "Retake: " + topFix + ". Multiple gaps are costing authority.";

  if (score >= 85) {
    verdict = "board-ready";
    verdictLabel = "Board-Ready";
    badgeTone = "ok";
    note = slot === "warmup"
      ? "Clear, grounded authority. Ready for Drill."
      : "Clear, grounded authority. Ready for Scorecard.";
  } else if (score >= 70) {
    verdict = "one-fix";
    verdictLabel = "One Fix Needed";
    badgeTone = "warn";
    note = "One fix: " + topFix + ".";
  }

  const tiles = [
    {
      key: "pace",
      label: "Pace",
      statusText: paceScore === 100 ? "On target" : "Fix",
      statusTone: paceScore === 100 ? "ok" : paceScore >= 75 ? "warn" : "block",
      copy: paceCopy
    },
    {
      key: "closes",
      label: "Closes",
      statusText: closesScore === 100 ? "On target" : "Fix",
      statusTone: closesScore === 100 ? "ok" : closesScore >= 50 ? "warn" : "block",
      copy: closesCopy
    },
    {
      key: "range",
      label: "Range",
      statusText: rangeScore === 100 ? "On target" : "Fix",
      statusTone: rangeScore === 100 ? "ok" : rangeScore >= 75 ? "warn" : "block",
      copy: rangeCopy
    },
    {
      key: "pauses",
      label: "Pauses",
      statusText: pausesScore === 100 ? "On target" : "Fix",
      statusTone: pausesScore === 100 ? "ok" : pausesScore >= 75 ? "warn" : "block",
      copy: pausesCopy
    }
  ];

  return {
    score,
    rawScore,
    capped,
    capReasons,
    verdict,
    verdictLabel,
    badgeTone,
    note,
    guardReason: null,
    noisyWarning: Boolean(metrics.noisyWarning),
    topFix,
    highestLeverage: weakest.key,
    components: {
      closes: { score: closesScore, weight: 0.30 },
      pace: { score: paceScore, weight: 0.25 },
      pauses: { score: pausesScore, weight: 0.25 },
      range: { score: rangeScore, weight: 0.20 }
    },
    tiles
  };
}

/**
 * Live Trailing-Silence Voice-Activity Auto-Stop State Machine.
 * CPO Ratified Defaults:
 * - Warm-Up: 1.8s trailing silence, countdown visible at 0.7s, guard >= 1.5s speech + >= 75% expected read time.
 * - Drill: 2.5s trailing silence, countdown visible at 0.8s, guard >= 1.5s speech.
 * - Instant cancel on >= 120ms voiced speech so natural 0.4–1.0s executive pauses NEVER clip.
 */
export class AutoStopDetector {
  constructor({
    mode = "warmup",
    expectedReadSec = 0,
    silenceTriggerSec,
    countdownStartSec,
    minSpeechSec,
    minReadFraction = 0.75,
    cancelVoiceSec = 0.12,
    hardCapSec,
    floorWindowSec = 3.0,
    maxRiseDbPerSec = 3.0
  } = {}) {
    this.mode = mode;
    const isShortMode = mode === "fade" || mode === "echo" || (mode === "warmup" && expectedReadSec <= 10);
    this.silenceTriggerSec = silenceTriggerSec ?? (mode === "fade" ? 3.5 : (mode === "warmup" || mode === "echo") ? 1.8 : 2.5);
    this.countdownStartSec = countdownStartSec ?? (mode === "fade" ? 2.0 : (mode === "warmup" || mode === "echo") ? 0.7 : 0.8);
    this.minSpeechSec = minSpeechSec ?? (isShortMode ? 0.8 : 1.5);
    // Preserve long Script guardrails (expectedReadSec > 10s); remove rigid 75% lockout on short Fade/Phrase/Warm-Up takes
    this.minElapsedSec = (mode === "warmup" && expectedReadSec > 10)
      ? Math.max(this.minSpeechSec, expectedReadSec * minReadFraction)
      : this.minSpeechSec;
    this.cancelVoiceSec = cancelVoiceSec;
    this.hardCapSec = hardCapSec ?? (mode === "fade" ? 60 : (mode === "warmup" || mode === "echo") ? 120 : 180);
    this.floorWindowSec = floorWindowSec;
    this.maxRiseDbPerSec = maxRiseDbPerSec;

    this.reset();
  }

  reset() {
    this.lastSec = null;
    this.elapsedSec = 0;
    this.speechSec = 0;
    this.silenceSec = 0;
    this.voicedStreakSec = 0;
    this._floorCalibrated = false;
    this.noiseFloorDb = -96; // Calibrated from actual input without a hard -58 dBFS bias
    this.floorSamples = [];
    this.recentFrames = []; // { t, db } rolling 3s window of non-zero frames
    this.inVoice = false;
    this.state = "recording"; // recording | finishing | stopped
    this.stopped = false;
  }

  update({ db, nowSec }) {
    if (this.stopped) {
      return { state: "stopped", armed: true, remainingSec: 0, progress: 1, cancelled: false, reason: "auto-stop" };
    }

    const dt = this.lastSec === null ? 0.043 : Math.max(0, Math.min(0.5, nowSec - this.lastSec));
    this.lastSec = nowSec;
    this.elapsedSec = Math.max(this.elapsedSec + dt, nowSec);

    if (this.elapsedSec >= this.hardCapSec) {
      this.stopped = true;
      this.state = "stopped";
      return { state: "stopped", armed: true, remainingSec: 0, progress: 1, cancelled: false, reason: "hard-cap" };
    }

    // Ignore exact-zero / muted frames (<= -90 dBFS) for noise-floor estimation
    const isValidFrame = Number.isFinite(db) && db > -90;
    if (isValidFrame) {
      this.recentFrames.push({ t: this.elapsedSec, db });
      const cutoff = this.elapsedSec - this.floorWindowSec;
      while (this.recentFrames.length > 1 && this.recentFrames[0].t < cutoff) {
        this.recentFrames.shift();
      }

      if (this.floorSamples.length < 15) {
        this.floorSamples.push(db);
        const sorted = [...this.floorSamples].sort((a, b) => a - b);
        const rawSeed = sorted[Math.floor(sorted.length * 0.15)];
        // Cap initial seed at -42 dBFS so immediate quiet speech (~-32 dBFS, 0.025 linear) never masquerades as room noise
        this.noiseFloorDb = Math.min(rawSeed, -42);
        this._floorCalibrated = true;
      } else {
        const sorted = this.recentFrames.map((x) => x.db).sort((a, b) => a - b);
        const targetFloor = sorted[Math.floor(sorted.length * 0.15)];
        if (!this._floorCalibrated) {
          this.noiseFloorDb = Math.min(targetFloor, -42);
          this._floorCalibrated = true;
        } else if (targetFloor < this.noiseFloorDb) {
          // Fall fast when room quiets down
          this.noiseFloorDb = this.noiseFloorDb * 0.75 + targetFloor * 0.25;
        } else if (targetFloor > this.noiseFloorDb) {
          // Rise slowly (~3 dB/s) so rising HVAC/AGC noise floors never lock out silence detection,
          // but cap rise during active voice at -40 dBFS so continuous quiet speech (-32 dBFS) stays voiced
          const cappedTarget = this.inVoice ? Math.min(targetFloor, -40) : targetFloor;
          if (cappedTarget > this.noiseFloorDb) {
            const maxStep = this.maxRiseDbPerSec * dt;
            this.noiseFloorDb = Math.min(cappedTarget, this.noiseFloorDb + maxStep);
          }
        }
      }
    }

    // Hysteresis thresholds: calibrated for quiet iPhone speech (~-32 dBFS / 0.025 linear)
    const effectiveFloor = !this._floorCalibrated ? -50 : this.noiseFloorDb;
    const voiceOnDb = Math.max(-52, Math.min(-24, effectiveFloor + 6));
    const voiceOffDb = Math.max(-56, Math.min(-28, effectiveFloor + 3));

    if (!isValidFrame) {
      this.inVoice = false;
    } else if (!this.inVoice) {
      if (db > voiceOnDb) this.inVoice = true;
    } else {
      if (db < voiceOffDb) this.inVoice = false;
    }
    const isVoiced = this.inVoice;

    let cancelled = false;
    if (isVoiced) {
      this.speechSec += dt;
      this.voicedStreakSec += dt;
      if (this.voicedStreakSec >= this.cancelVoiceSec) {
        if (this.state === "finishing") cancelled = true;
        this.silenceSec = 0;
        this.state = "recording";
      }
    } else {
      this.voicedStreakSec = 0;
      const armed = this.speechSec >= this.minSpeechSec && this.elapsedSec >= this.minElapsedSec;
      if (armed) {
        this.silenceSec += dt;
      } else {
        this.silenceSec = 0;
      }
    }

    const armed = this.speechSec >= this.minSpeechSec && this.elapsedSec >= this.minElapsedSec;
    if (armed && this.silenceSec >= this.silenceTriggerSec) {
      this.stopped = true;
      this.state = "stopped";
      return { state: "stopped", armed: true, remainingSec: 0, progress: 1, cancelled: false, reason: "auto-stop" };
    }

    if (armed && this.silenceSec >= this.countdownStartSec) {
      this.state = "finishing";
      const remainingSec = Math.max(0, this.silenceTriggerSec - this.silenceSec);
      const span = Math.max(0.1, this.silenceTriggerSec - this.countdownStartSec);
      const progress = Math.min(1, Math.max(0, (this.silenceSec - this.countdownStartSec) / span));
      return { state: "finishing", armed: true, remainingSec, progress, cancelled: false, reason: null };
    }

    return {
      state: "recording",
      armed,
      remainingSec: this.silenceTriggerSec,
      progress: 0,
      cancelled,
      reason: null
    };
  }
}

// ==========================================================================
// Speech Coach v4.1 — Phrase Echo Contour Extraction & 1-Fix Selector
// ==========================================================================

/**
 * Resamples voiced tracePoints from analyzeAudio() onto numPoints (default 24)
 * evenly spaced normalized-time samples in [-6, +6] semitones.
 * Unvoiced gaps > 250ms become null breaks (never jagged drops to zero).
 */
export function extractNormalizedContour(analysis, numPoints = 24) {
  if (!analysis || !analysis.reliable || !Array.isArray(analysis.tracePoints)) {
    return { reliable: false, points: null, closeSlopeSt: null, voicedCount: 0 };
  }
  const voiced = analysis.tracePoints.filter((p) => p && Number.isFinite(p.t) && Number.isFinite(p.st));
  if (voiced.length < 3) {
    return { reliable: false, points: null, closeSlopeSt: null, voicedCount: voiced.length };
  }

  const tStart = voiced[0].t;
  const tEnd = voiced[voiced.length - 1].t;
  const span = Math.max(0.05, tEnd - tStart);
  const points = new Array(numPoints).fill(null);

  let cursor = 0;
  for (let i = 0; i < numPoints; i++) {
    const u = numPoints > 1 ? i / (numPoints - 1) : 0;
    const t = tStart + u * span;
    while (cursor < voiced.length - 1 && voiced[cursor + 1].t < t) {
      cursor++;
    }
    const left = voiced[cursor];
    const right = voiced[Math.min(voiced.length - 1, cursor + 1)];
    if (!left || !right) {
      points[i] = null;
      continue;
    }
    const gap = right.t - left.t;
    if (gap > 0.25 && t > left.t + 0.08 && t < right.t - 0.08) {
      points[i] = null;
      continue;
    }
    let val;
    if (gap < 1e-6) {
      val = left.st;
    } else {
      const alpha = Math.max(0, Math.min(1, (t - left.t) / gap));
      val = left.st + alpha * (right.st - left.st);
    }
    points[i] = Number(Math.max(-6, Math.min(6, val)).toFixed(2));
  }

  // Compute closeSlopeSt from clauseEndSlopes (preferred) or final 20% vs middle body of contour
  let closeSlopeSt = null;
  if (Array.isArray(analysis.clauseEndSlopes) && analysis.clauseEndSlopes.length > 0) {
    const finiteSlopes = analysis.clauseEndSlopes.filter((v) => Number.isFinite(v));
    if (finiteSlopes.length > 0) {
      closeSlopeSt = finiteSlopes[finiteSlopes.length - 1];
    }
  }
  if (!Number.isFinite(closeSlopeSt)) {
    const midStart = Math.floor(numPoints * 0.35);
    const midEnd = Math.floor(numPoints * 0.78);
    const tailStart = Math.floor(numPoints * 0.80);
    const midVals = points.slice(midStart, midEnd).filter((v) => Number.isFinite(v));
    const tailVals = points.slice(tailStart).filter((v) => Number.isFinite(v));
    if (midVals.length > 0 && tailVals.length > 0) {
      const midMean = midVals.reduce((a, b) => a + b, 0) / midVals.length;
      const tailMean = tailVals.reduce((a, b) => a + b, 0) / tailVals.length;
      closeSlopeSt = Number((tailMean - midMean).toFixed(2));
    }
  }

  return {
    reliable: true,
    points,
    closeSlopeSt: Number.isFinite(closeSlopeSt) ? Number(closeSlopeSt.toFixed(2)) : null,
    voicedCount: voiced.length
  };
}

/**
 * Deterministic 1-fix selector per UX spec §4.6 & §8.3:
 * 1. !reliable -> Unmeasurable
 * 2. risingEndings > 0 || closeSlopeSt > -0.6 -> Downward close fix
 * 3. trailingOff === true -> Breath support fix
 * 4. pitchSpreadSt < 2.0 -> Mid-phrase stress lift fix
 * 5. Else -> Clean landing pass
 */
export function selectPhraseFix(analysis, phrase = null, contour = null) {
  const c = contour || extractNormalizedContour(analysis, 24);
  if (!analysis || !analysis.reliable || !c.reliable) {
    const reason = (analysis && analysis.guardReason) || "Couldn't measure pitch cleanly — speak the whole line and retry.";
    return {
      tone: "block",
      badge: "Unmeasurable",
      fix: reason,
      passed: false,
      code: "unmeasurable",
      closeSlopeSt: null
    };
  }

  const lastTwo = (phrase && phrase.lastTwoWords) || "the phrase";
  const closeSlopeSt = c.closeSlopeSt;

  if ((analysis.risingEndings || 0) > 0 || (Number.isFinite(closeSlopeSt) && closeSlopeSt > -0.6)) {
    return {
      tone: "warn",
      badge: "1 tweak",
      fix: `Drop your pitch slightly on the last two words ("${lastTwo}") like a period.`,
      passed: false,
      code: "close_drop",
      closeSlopeSt
    };
  }

  if (analysis.trailingOff === true) {
    return {
      tone: "warn",
      badge: "1 tweak",
      fix: "Keep steady breath support through the final word — your volume faded at the close.",
      passed: false,
      code: "breath_support",
      closeSlopeSt
    };
  }

  if ((Number(analysis.pitchSpreadSt) || 0) < 2.0) {
    return {
      tone: "warn",
      badge: "1 tweak",
      fix: "Lift one key word in the middle of the phrase so the sentence has shape.",
      passed: false,
      code: "mid_stress",
      closeSlopeSt
    };
  }

  return {
    tone: "ok",
    badge: "Landed low ✓",
    fix: "Clean landing — steady energy and a clear downward close. Ready for the next line.",
    passed: true,
    code: "clean",
    closeSlopeSt
  };
}
