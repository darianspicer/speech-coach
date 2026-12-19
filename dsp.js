// Speech Coach v1 — Pure Client-Side Web Audio DSP Engine (Zero Dependencies)
// Works identically in browser and Node.js for deterministic 36-case evals.
// Ratified P4/U4: end-of-sentence energy drop compares final 15–20% voiced energy against clause MEDIAN ("vs median").

import { FILLER_PATTERNS, DATED_PHRASE_PATTERNS, countWords } from "./drills.js";

export const DSP_VERSION = "2.0.0";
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

  // Adaptive speech threshold with 30ms hysteresis (3 frames)
  const speechThreshDb = Math.max(noiseFloorDb + 6, baselineDb - 25, -55);
  const releaseThreshDb = speechThreshDb - 2.5;
  const voiced = new Uint8Array(numFrames);
  let active = false;
  let silentStreak = 0;
  for (let f = 0; f < numFrames; f++) {
    if (!active) {
      if (frameDb[f] >= speechThreshDb) {
        active = true;
        silentStreak = 0;
        voiced[f] = 1;
      }
    } else {
      if (frameDb[f] >= releaseThreshDb) {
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

  const intentionalPauses = pauses.filter((p) => p.kind === "intentional");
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
  const clauses = [];
  if (firstVoiced !== -1) {
    let cStart = firstVoiced;
    for (const p of clausePauses) {
      const pStartFrame = Math.round(p.startSec / hopSec);
      const pEndFrame = Math.round(p.endSec / hopSec);
      clauses.push([cStart, Math.max(cStart, pStartFrame - 1)]);
      cStart = Math.min(lastVoiced, pEndFrame);
    }
    clauses.push([cStart, lastVoiced]);
  }

  let validClauseCount = 0;
  let risingEndings = 0;
  let fallingEndings = 0;
  let trailingOffCount = 0;
  const clauseDropsDb = [];
  const clauseEndSlopes = [];

  for (const [cStart, cEnd] of clauses) {
    const vFrames = [];
    for (let f = cStart; f <= cEnd; f++) {
      if (voiced[f]) vFrames.push(f);
    }
    if (vFrames.length < 40) continue; // require >= 400ms voiced
    validClauseCount++;

    // End-of-sentence volume drop: final 15–20% (18%) of voiced frames vs clause MEDIAN (ratified P4/U4)
    const vDb = vFrames.map((f) => frameDb[f]);
    const clauseMedDb = median(vDb);
    const tailCount = Math.max(3, Math.round(vFrames.length * 0.18));
    const tailDb = vDb.slice(-tailCount);
    const tailMeanDb = tailDb.reduce((a, b) => a + b, 0) / tailDb.length;
    const dropDb = tailMeanDb - clauseMedDb;
    clauseDropsDb.push(dropDb);
    if (dropDb <= -6.0) trailingOffCount++;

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
    if (xs.length >= 6) {
      const slope = linearSlope(xs, ys);
      clauseEndSlopes.push(slope);
      if (slope >= 2.0) risingEndings++;
      else if (slope <= -2.0) fallingEndings++;
    }
  }

  const avgDropDb = clauseDropsDb.length
    ? clauseDropsDb.reduce((a, b) => a + b, 0) / clauseDropsDb.length
    : 0;
  const endEnergyPctVsMedian = Math.max(
    0,
    Math.min(150, Math.round(Math.pow(10, avgDropDb / 20) * 100))
  );
  const trailingOff = reliable && trailingOffCount > 0;
  const uptalkCue = reliable && risingEndings > 0 && risingEndings >= fallingEndings;

  // Pace zone classification (PRD: 135–155 target; <120 or >170 blocker)
  let paceZone = "in-range";
  if (!reliable) paceZone = "unreliable";
  else if (displayWpm < 120 || displayWpm > 170) paceZone = "blocker";
  else if (displayWpm < 135 || displayWpm > 155) paceZone = "caution";

  // Suggested Speed & Pacing 1–5 score (only dimension with suggestion per Iris §5)
  let suggestedSpeedScore = null;
  if (reliable) {
    if (displayWpm < 120 || displayWpm > 170 || rushedStretch) suggestedSpeedScore = 2;
    else if (displayWpm >= 135 && displayWpm <= 155 && intentionalPauses.length >= 1) suggestedSpeedScore = 5;
    else if (displayWpm >= 130 && displayWpm <= 160) suggestedSpeedScore = 4;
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
    baselineDb: Number(baselineDb.toFixed(1)),
    noiseFloorDb: Number(noiseFloorDb.toFixed(1)),
    snrDb: Number(snrDb.toFixed(1)),
    clipRatio: Number(clipRatio.toFixed(4)),
    nucleiCount,
    estimatedWpm,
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

  // Component 1: Closes (30%)
  let closesScore = 100;
  if (metrics.uptalkCue && metrics.trailingOff) {
    closesScore = 0;
  } else if (problemCloses === 0) {
    closesScore = 100;
  } else if (problemCloses === 1) {
    closesScore = 50;
  } else {
    closesScore = Math.max(0, 50 - (problemCloses - 1) * 25);
  }

  // Component 2: Pace (25%)
  let paceScore = 0;
  if (wpm >= 135 && wpm <= 155) paceScore = 100;
  else if ((wpm >= 125 && wpm <= 134) || (wpm >= 156 && wpm <= 165)) paceScore = 75;
  else if ((wpm >= 120 && wpm <= 124) || (wpm >= 166 && wpm <= 175)) paceScore = 50;
  else paceScore = 0;

  // Component 3: Pauses (25%)
  let pausesScore = 0;
  if (rushedStretch || pauseCount === 0) pausesScore = 0;
  else if (intentionalPauses >= 2) pausesScore = 100;
  else if (intentionalPauses === 1) pausesScore = 75;
  else pausesScore = 50;

  // Component 4: Pitch Range (20%)
  let rangeScore = 25;
  if (pitchSt >= 5) rangeScore = 100;
  else if (pitchSt >= 4) rangeScore = 75;
  else if (pitchSt >= 3) rangeScore = 50;
  else rangeScore = 25;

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

  // Plain-English tile copy & fix sentences (Iris Spec §5.4)
  let paceCopy = "Commanding pace · " + wpm + " WPM";
  let paceFix = "";
  if (wpm > 165) {
    paceCopy = "Rushed · " + wpm + " WPM — breathe at clauses";
    paceFix = "slow down and breathe at clauses";
  } else if (wpm >= 156) {
    paceCopy = "Slightly quick · " + wpm + " WPM — breathe at periods";
    paceFix = "slow slightly and breathe at periods";
  } else if (wpm >= 120 && wpm <= 134) {
    paceCopy = "Measured · " + wpm + " WPM — lift slightly";
    paceFix = "lift pace slightly toward 145 WPM";
  } else if (wpm < 120) {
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
    minSpeechSec = 1.5,
    minReadFraction = 0.75,
    cancelVoiceSec = 0.12,
    hardCapSec
  } = {}) {
    this.mode = mode;
    this.silenceTriggerSec = silenceTriggerSec ?? (mode === "warmup" ? 1.8 : 2.5);
    this.countdownStartSec = countdownStartSec ?? (mode === "warmup" ? 0.7 : 0.8);
    this.minSpeechSec = minSpeechSec;
    this.minElapsedSec = mode === "warmup" ? Math.max(minSpeechSec, expectedReadSec * minReadFraction) : minSpeechSec;
    this.cancelVoiceSec = cancelVoiceSec;
    this.hardCapSec = hardCapSec ?? (mode === "warmup" ? 120 : 180);

    this.reset();
  }

  reset() {
    this.lastSec = null;
    this.elapsedSec = 0;
    this.speechSec = 0;
    this.silenceSec = 0;
    this.voicedStreakSec = 0;
    this.noiseFloorDb = -58;
    this.floorSamples = [];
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

    // Track adaptive noise floor from lower-energy frames
    if (this.floorSamples.length < 25) {
      this.floorSamples.push(db);
      const sorted = [...this.floorSamples].sort((a, b) => a - b);
      this.noiseFloorDb = sorted[Math.floor(sorted.length * 0.25)];
    } else if (db < this.noiseFloorDb + 4) {
      this.noiseFloorDb = this.noiseFloorDb * 0.94 + db * 0.06;
    }

    const voiceThresholdDb = Math.max(-48, Math.min(-18, this.noiseFloorDb + 6));
    const isVoiced = db > voiceThresholdDb;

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
