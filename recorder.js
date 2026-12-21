// Speech Coach v1 — Mic, AudioContext Gesture Unlock, MediaRecorder Codec Probe + WAV Fallback
// Optional webkitSpeechRecognition is OFF by default; graceful fallback to Acoustic-Only Mode.

import { yinPitchFrame, resampleTo16k, TARGET_SR } from "./dsp.js?v=4.2.2";

export const MIME_PROBE_ORDER = [
  "audio/mp4;codecs=mp4a.40.2",
  "audio/mp4",
  "audio/webm;codecs=opus",
  "audio/webm",
  "audio/ogg;codecs=opus"
];

export function probeSupportedMimeType() {
  if (typeof MediaRecorder === "undefined") return "";
  if (typeof MediaRecorder.isTypeSupported !== "function") return "";
  for (const mime of MIME_PROBE_ORDER) {
    try {
      if (MediaRecorder.isTypeSupported(mime)) return mime;
    } catch {
      // continue probe
    }
  }
  return "";
}

/**
 * Playback-only peak normalization + soft-knee limiter.
 * - Never mutates input Float32Array (raw PCM stays bit-for-bit untouched for DSP).
 * - Targets -1.5 dBFS peak with a hard +24 dB max gain cap so near-silent clips do not blast floor noise.
 * - Smooth tanh soft-limiter above 90% of ceiling ensures zero hard-clipping and strict peak <= targetPeakDb.
 */
export function normalizePlaybackPcm(
  float32Samples,
  { targetPeakDb = -1.5, maxGainDb = 24, silenceFloorLinear = 1e-4 } = {}
) {
  const n = float32Samples ? float32Samples.length : 0;
  const out = new Float32Array(n);
  if (n === 0) return out;

  let peak = 0;
  for (let i = 0; i < n; i++) {
    const a = Math.abs(float32Samples[i]);
    if (a > peak) peak = a;
  }

  // Pure digital silence (below -80 dBFS): return untouched silence
  if (peak < silenceFloorLinear) {
    out.set(float32Samples);
    return out;
  }

  const ceiling = Math.pow(10, targetPeakDb / 20); // ~0.8414 for -1.5 dBFS
  const maxGain = Math.pow(10, maxGainDb / 20);    // ~15.8489 for +24 dB
  const gain = Math.min(maxGain, ceiling / peak);
  const knee = ceiling * 0.9;
  const headroom = Math.max(1e-6, ceiling - knee);

  for (let i = 0; i < n; i++) {
    const y = float32Samples[i] * gain;
    const ay = Math.abs(y);
    if (ay <= knee) {
      out[i] = y;
    } else {
      const shaped = knee + headroom * Math.tanh((ay - knee) / headroom);
      out[i] = y < 0 ? -shaped : shaped;
    }
  }
  return out;
}

export function encodeWavBlob(float32Samples, sampleRate = TARGET_SR, { normalize = false } = {}) {
  const src = normalize ? normalizePlaybackPcm(float32Samples) : float32Samples;
  const numSamples = src.length;
  const buffer = new ArrayBuffer(44 + numSamples * 2);
  const view = new DataView(buffer);

  const writeStr = (offset, str) => {
    for (let i = 0; i < str.length; i++) view.setUint8(offset + i, str.charCodeAt(i));
  };

  writeStr(0, "RIFF");
  view.setUint32(4, 36 + numSamples * 2, true);
  writeStr(8, "WAVE");
  writeStr(12, "fmt ");
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true); // PCM
  view.setUint16(22, 1, true); // mono
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  writeStr(36, "data");
  view.setUint32(40, numSamples * 2, true);

  let offset = 44;
  for (let i = 0; i < numSamples; i++) {
    const s = Math.max(-1, Math.min(1, src[i]));
    view.setInt16(offset, s < 0 ? s * 0x8000 : s * 0x7fff, true);
    offset += 2;
  }
  return new Blob([buffer], { type: "audio/wav" });
}

export function isSpeechRecognitionSupported() {
  return typeof window !== "undefined" && Boolean(window.SpeechRecognition || window.webkitSpeechRecognition);
}

export class SpeechRecorder {
  constructor(callbacks = {}) {
    this.callbacks = callbacks;
    this.audioCtx = null;
    this.stream = null;
    this.mediaRecorder = null;
    this.sourceNode = null;
    this.processorNode = null;
    this.silentGain = null;
    this.chunks = [];
    this.pcmChunks = [];
    this.totalPcmSamples = 0;
    this.sampleRate = 48000;
    this.mimeType = "";
    this.isRecording = false;
    this.interrupted = false;
    this.recognition = null;
    this.transcriptParts = [];
    this.transcriptStatus = "off"; // off | active | partial | unavailable
    this._onVisibility = this._handleVisibility.bind(this);
    this._onStateChange = this._handleAudioState.bind(this);
    this._startTime = 0;
    this._watchdogTimer = null;
    this._lastFrameMs = 0;
    this._zeroFrameStreakMs = 0;
    this._liveDeadNotified = false;
    this._resumeAttemptedAt = 0;
  }

  _setAudioSessionRecord() {
    try {
      if (typeof navigator !== "undefined" && navigator.audioSession && "type" in navigator.audioSession) {
        navigator.audioSession.type = "play-and-record";
      }
    } catch {
      // Feature-detected; safe to ignore when unsupported
    }
  }

  _setAudioSessionPlayback() {
    try {
      if (typeof navigator !== "undefined" && navigator.audioSession && "type" in navigator.audioSession) {
        navigator.audioSession.type = "playback";
      }
    } catch {
      // Feature-detected; safe to ignore when unsupported
    }
  }

  // Synchronous iOS Safari unlock: call directly inside the tap handler BEFORE any await.
  // Creates the AudioContext and kicks off resume() while the user gesture is still active.
  unlockFromGesture() {
    this._setAudioSessionRecord();
    try {
      const Ctx = window.AudioContext || window.webkitAudioContext;
      if (!Ctx) return;
      if (!this.audioCtx || this.audioCtx.state === "closed") {
        this.audioCtx = new Ctx();
        this.audioCtx.addEventListener("statechange", this._onStateChange);
      }
      if (this.audioCtx.state !== "running") {
        const p = this.audioCtx.resume();
        if (p && typeof p.catch === "function") p.catch(() => {});
      }
      const buf = this.audioCtx.createBuffer(1, 1, this.audioCtx.sampleRate);
      const src = this.audioCtx.createBufferSource();
      src.buffer = buf;
      src.connect(this.audioCtx.destination);
      src.start(0);
      this.sampleRate = this.audioCtx.sampleRate;
    } catch {
      // ensureAudioContext() will retry
    }
  }

  // Must be called strictly inside a user tap/click handler for iOS Safari unlock
  async ensureAudioContext() {
    const Ctx = window.AudioContext || window.webkitAudioContext;
    if (!Ctx) throw new Error("Web Audio API is not supported in this browser.");
    if (!this.audioCtx || this.audioCtx.state === "closed") {
      this.audioCtx = new Ctx();
      this.audioCtx.addEventListener("statechange", this._onStateChange);
    }
    if (this.audioCtx.state === "suspended" || this.audioCtx.state === "interrupted") {
      await this.audioCtx.resume();
    }
    // 1-sample silent buffer unlock for iOS Safari playback
    try {
      const buf = this.audioCtx.createBuffer(1, 1, this.audioCtx.sampleRate);
      const src = this.audioCtx.createBufferSource();
      src.buffer = buf;
      src.connect(this.audioCtx.destination);
      src.start(0);
    } catch {
      // Safe to ignore if already unlocked
    }
    this.sampleRate = this.audioCtx.sampleRate;
    return this.audioCtx;
  }

  async start({ enableTranscript = false } = {}) {
    if (!window.isSecureContext || !navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      const err = new Error("Microphone needs a secure (https or localhost) connection.");
      err.code = "INSECURE_CONTEXT";
      throw err;
    }

    this._setAudioSessionRecord();
    await this.ensureAudioContext();

    this.stream = await navigator.mediaDevices.getUserMedia({
      audio: {
        echoCancellation: false,
        noiseSuppression: true,
        autoGainControl: false
      }
    });

    this.chunks = [];
    this.pcmChunks = [];
    this.totalPcmSamples = 0;
    this.interrupted = false;
    this.transcriptParts = [];
    this._startTime = performance.now();
    this._lastFrameMs = this._startTime;
    this._zeroFrameStreakMs = 0;
    this._liveDeadNotified = false;
    this._resumeAttemptedAt = 0;
    if (this._watchdogTimer) {
      clearInterval(this._watchdogTimer);
      this._watchdogTimer = null;
    }

    // iOS Safari can leave (or re-suspend) the context after the permission sheet closes.
    if (this.audioCtx && this.audioCtx.state !== "running") {
      try {
        await this.audioCtx.resume();
      } catch {
        // decode fallback below covers a capture that stays silent
      }
    }

    // Live PCM capture for deterministic DSP + WAV fallback
    this.sourceNode = this.audioCtx.createMediaStreamSource(this.stream);
    const bufferSize = 2048;
    this.processorNode = this.audioCtx.createScriptProcessor(bufferSize, 1, 1);
    this.silentGain = this.audioCtx.createGain();
    this.silentGain.gain.value = 0;

    this.processorNode.onaudioprocess = (ev) => {
      if (!this.isRecording) return;
      const input = ev.inputBuffer.getChannelData(0);
      const copy = new Float32Array(input.length);
      copy.set(input);
      this.pcmChunks.push(copy);
      this.totalPcmSamples += copy.length;

      // Real-time level + coarse pitch sample for calm meter
      let sum = 0;
      for (let i = 0; i < copy.length; i++) sum += copy[i] * copy[i];
      this._lastFrameMs = performance.now();
      const rms = Math.sqrt(sum / copy.length);
      const db = rms > 1e-5 ? 20 * Math.log10(rms) : -96;
      const frameDurMs = (copy.length / Math.max(8000, this.sampleRate)) * 1000;
      if (rms < 1e-6) {
        this._zeroFrameStreakMs += frameDurMs;
        if (this._zeroFrameStreakMs >= 1500 && !this._liveDeadNotified) {
          this._liveDeadNotified = true;
          if (this.callbacks.onLiveDead) this.callbacks.onLiveDead("all-zero");
        }
      } else {
        this._zeroFrameStreakMs = 0;
      }

      let f0 = 0;
      if (db > -48 && copy.length >= 640) {
        // Quick downsample stride to ~16kHz for live meter trace
        const stride = Math.max(1, Math.round(this.sampleRate / TARGET_SR));
        const frame = new Float32Array(640);
        for (let i = 0; i < 640 && i * stride < copy.length; i++) {
          frame[i] = copy[i * stride];
        }
        const pitch = yinPitchFrame(frame, TARGET_SR, 70, 400, 0.18);
        f0 = pitch.f0;
      }

      if (this.callbacks.onFrame) {
        this.callbacks.onFrame({
          db,
          f0,
          elapsedSec: (performance.now() - this._startTime) / 1000
        });
      }
    };

    this.sourceNode.connect(this.processorNode);
    this.processorNode.connect(this.silentGain);
    this.silentGain.connect(this.audioCtx.destination);

    // MediaRecorder with runtime codec probe
    this.mimeType = probeSupportedMimeType();
    this.mediaRecorder = null;
    if (typeof MediaRecorder !== "undefined") {
      try {
        const opts = this.mimeType ? { mimeType: this.mimeType } : undefined;
        this.mediaRecorder = new MediaRecorder(this.stream, opts);
        if (this.mediaRecorder.mimeType) this.mimeType = this.mediaRecorder.mimeType;
        this.mediaRecorder.ondataavailable = (e) => {
          if (e.data && e.data.size > 0) this.chunks.push(e.data);
        };
        this.mediaRecorder.start(1000);
      } catch {
        this.mediaRecorder = null;
        this.mimeType = "audio/wav";
      }
    } else {
      this.mimeType = "audio/wav";
    }

    // Track end / mute & page visibility for iOS Safari interruptions
    for (const track of this.stream.getAudioTracks()) {
      track.onended = () => this._triggerInterruption("track-ended");
      track.onmute = () => this._triggerInterruption("track-muted");
    }
    document.addEventListener("visibilitychange", this._onVisibility);

    // Optional browser SpeechRecognition (OFF by default)
    if (enableTranscript) {
      this._startSpeechRecognition();
    }

    this.isRecording = true;
    // Live-frame watchdog: 700ms stall -> audioCtx.resume(); 1500ms stall -> honest manual-Stop fallback
    this._watchdogTimer = setInterval(() => {
      if (!this.isRecording) return;
      const now = performance.now();
      const gap = now - this._lastFrameMs;
      if (gap >= 700 && now - this._resumeAttemptedAt >= 1200 && this.audioCtx) {
        this._resumeAttemptedAt = now;
        try {
          const p = this.audioCtx.resume();
          if (p && typeof p.catch === "function") p.catch(() => {});
        } catch {}
      }
      if (gap >= 1500 && !this._liveDeadNotified) {
        this._liveDeadNotified = true;
        if (this.callbacks.onLiveDead) this.callbacks.onLiveDead("stalled");
      }
    }, 250);
    return { mimeType: this.mimeType, sampleRate: this.sampleRate, transcriptStatus: this.transcriptStatus };
  }

  _startSpeechRecognition() {
    const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
    if (!SR) {
      this.transcriptStatus = "unavailable";
      if (this.callbacks.onTranscriptStatus) this.callbacks.onTranscriptStatus("unavailable");
      return;
    }
    try {
      const rec = new SR();
      rec.continuous = true;
      rec.interimResults = false;
      rec.lang = "en-US";
      rec.onresult = (e) => {
        for (let i = e.resultIndex; i < e.results.length; i++) {
          if (e.results[i].isFinal && e.results[i][0]) {
            this.transcriptParts.push(e.results[i][0].transcript.trim());
          }
        }
      };
      rec.onerror = () => {
        this.transcriptStatus = this.transcriptParts.length ? "partial" : "unavailable";
        if (this.callbacks.onTranscriptStatus) this.callbacks.onTranscriptStatus(this.transcriptStatus);
      };
      rec.onend = () => {
        if (this.isRecording && this.transcriptStatus === "active") {
          this.transcriptStatus = this.transcriptParts.length ? "partial" : "unavailable";
          if (this.callbacks.onTranscriptStatus) this.callbacks.onTranscriptStatus(this.transcriptStatus);
        }
      };
      rec.start();
      this.recognition = rec;
    } catch {
      this.transcriptStatus = "unavailable";
      if (this.callbacks.onTranscriptStatus) this.callbacks.onTranscriptStatus("unavailable");
    }
  }

  _handleVisibility() {
    if (document.visibilityState === "hidden" && this.isRecording) {
      this._triggerInterruption("backgrounded");
    }
  }

  _handleAudioState() {
    if (
      this.isRecording &&
      this.audioCtx &&
      (this.audioCtx.state === "interrupted" || this.audioCtx.state === "suspended")
    ) {
      this._triggerInterruption("audio-interrupted");
    }
  }

  _triggerInterruption(reason) {
    if (!this.isRecording || this.interrupted) return;
    this.interrupted = true;
    if (this.callbacks.onInterrupted) {
      this.callbacks.onInterrupted(reason);
    }
  }

  async stop() {
    if (!this.isRecording) return null;
    this.isRecording = false;
    if (this._watchdogTimer) {
      clearInterval(this._watchdogTimer);
      this._watchdogTimer = null;
    }
    document.removeEventListener("visibilitychange", this._onVisibility);

    if (this.recognition) {
      try {
        this.recognition.stop();
      } catch {
        // ignore
      }
      this.recognition = null;
    }

    // Stop MediaRecorder cleanly
    let blob = null;
    let finalMime = this.mimeType || "audio/wav";
    if (this.mediaRecorder && this.mediaRecorder.state !== "inactive") {
      blob = await new Promise((resolve) => {
        const rec = this.mediaRecorder;
        rec.onstop = () => {
          const mime = rec.mimeType || finalMime || "audio/webm";
          const b = this.chunks.length ? new Blob(this.chunks, { type: mime }) : null;
          resolve(b);
        };
        try {
          rec.stop();
        } catch {
          resolve(null);
        }
      });
      if (blob && blob.type) finalMime = blob.type;
    }

    // Disconnect nodes & release mic tracks
    try {
      if (this.processorNode) this.processorNode.disconnect();
      if (this.sourceNode) this.sourceNode.disconnect();
      if (this.silentGain) this.silentGain.disconnect();
    } catch {
      // ignore
    }
    if (this.stream) {
      for (const t of this.stream.getTracks()) t.stop();
      this.stream = null;
    }
    // Switch iOS audio session back to loudspeaker playback immediately after releasing mic tracks
    this._setAudioSessionPlayback();

    // Merge captured PCM chunks
    let pcm = new Float32Array(this.totalPcmSamples);
    let offset = 0;
    for (const c of this.pcmChunks) {
      pcm.set(c, offset);
      offset += c.length;
    }
    let pcmSampleRate = this.sampleRate;

    // iOS Safari fallback: if live ScriptProcessor PCM is missing or (near) all-zero
    // while MediaRecorder produced audio, decode the recorded blob instead.
    let livePeak = 0;
    for (let i = 0; i < pcm.length; i++) {
      const a = Math.abs(pcm[i]);
      if (a > livePeak) livePeak = a;
    }
    this.lastCaptureSource = "live-pcm";
    if ((pcm.length === 0 || livePeak < 1e-4) && blob && blob.size > 0 && this.audioCtx) {
      try {
        const arr = await blob.arrayBuffer();
        const decoded = await new Promise((resolve, reject) => {
          const p = this.audioCtx.decodeAudioData(arr, resolve, reject);
          if (p && typeof p.then === "function") p.then(resolve, reject);
        });
        if (decoded && decoded.length > 0) {
          const nCh = decoded.numberOfChannels;
          const out = new Float32Array(decoded.length);
          for (let c = 0; c < nCh; c++) {
            const ch = decoded.getChannelData(c);
            for (let i = 0; i < out.length; i++) out[i] += ch[i] / nCh;
          }
          let decPeak = 0;
          for (let i = 0; i < out.length; i++) decPeak = Math.max(decPeak, Math.abs(out[i]));
          if (decPeak > livePeak) {
            pcm = out;
            pcmSampleRate = decoded.sampleRate;
            this.lastCaptureSource = "decoded-blob";
          }
        }
      } catch {
        // keep live PCM
      }
    }

    // PCM/WAV fallback if MediaRecorder failed or yielded 0-byte blob
    if (!blob || blob.size === 0) {
      blob = encodeWavBlob(pcm, this.sampleRate);
      finalMime = "audio/wav";
    }

    const transcriptText = this.transcriptParts.join(" ").trim();
    const durationMs = Math.round((pcm.length / pcmSampleRate) * 1000);

    return {
      pcm,
      sampleRate: pcmSampleRate,
      captureSource: this.lastCaptureSource,
      blob,
      mimeType: finalMime,
      bytes: blob.size,
      durationMs,
      interrupted: this.interrupted,
      transcript: this.transcriptStatus === "active" ? transcriptText : "",
      transcriptPartial: this.transcriptStatus === "partial" ? transcriptText : "",
      transcriptStatus: this.transcriptStatus
    };
  }
}

/**
 * Resamples raw Float32 PCM once to 16 kHz mono and encodes as 16-bit PCM WAV.
 * 60s mono 16 kHz 16-bit WAV = ~1.92 MB; 15s = ~480 KB.
 */
export function encodePcm16kWav(samples, sampleRate = TARGET_SR, { normalize = true } = {}) {
  if (!samples || samples.length === 0) return null;
  const pcm16k = resampleTo16k(samples, sampleRate);
  return encodeWavBlob(pcm16k, TARGET_SR, { normalize });
}

/**
 * Sample-accurate Web Audio ClipPlayer for iOS Safari, iOS Chrome (WKWebView) & Desktop.
 * - Uses AudioBufferSourceNode.start(0, offset, duration) to avoid iOS MP4 currentTime seek failures.
 * - LRU cap of 3 decoded AudioBuffers (~12 MB max).
 * - Single-active-player mutex: starting any clip stops any active buffer or native <audio>.
 * - Zero URL.createObjectURL leaks.
 */
export class ClipPlayer {
  constructor({ getAudioContext, onStateChange = null, onStopExternal = null } = {}) {
    this.getAudioContext = getAudioContext;
    this.onStateChange = onStateChange;
    this.onStopExternal = onStopExternal;
    this.bufferCache = new Map(); // key -> AudioBuffer (LRU max 3)
    this.cueBufferCache = new Map(); // key -> AudioBuffer for tiny static cue clips
    this.rawUrlCache = new Map(); // key -> ArrayBuffer (prefetched without creating AudioContext)
    this.maxBuffers = 3;
    this._ownCtx = null;
    this._fallbackAudio = null;
    this.activeSource = null;
    this.activeTimers = [];
    this.playingKey = null;
    this._seqId = 0;
  }

  _setAudioSessionPlayback() {
    try {
      if (typeof navigator !== "undefined" && navigator.audioSession && "type" in navigator.audioSession) {
        navigator.audioSession.type = "playback";
      }
    } catch {
      // Feature-detected; safe to ignore when unsupported
    }
  }

  // Synchronous playback-only gesture unlock (sets audioSession.type = "playback", never "play-and-record")
  unlockFromGesture() {
    this._setAudioSessionPlayback();
    this._ensureCtxSync();
  }

  _ensureCtxSync() {
    // Prefer a dedicated playback AudioContext so iOS never stays pinned to the quiet earpiece play-and-record route
    let ctx = this._ownCtx;
    if (!ctx || ctx.state === "closed") {
      const Ctx = typeof window !== "undefined" ? (window.AudioContext || window.webkitAudioContext) : null;
      if (Ctx) {
        this._ownCtx = new Ctx();
        ctx = this._ownCtx;
      } else {
        ctx = this.getAudioContext ? this.getAudioContext() : null;
      }
    }
    if (!ctx || ctx.state === "closed") return null;
    if (ctx.state === "suspended" || ctx.state === "interrupted") {
      try {
        const p = ctx.resume();
        if (p && typeof p.catch === "function") p.catch(() => {});
      } catch {}
      try {
        const b = ctx.createBuffer(1, 1, ctx.sampleRate);
        const s = ctx.createBufferSource();
        s.buffer = b;
        s.connect(ctx.destination);
        s.start(0);
      } catch {}
    }
    return ctx;
  }

  async preload(key, wavBlob) {
    if (!key || !wavBlob) return null;
    if (this.bufferCache.has(key)) {
      // Refresh LRU order
      const buf = this.bufferCache.get(key);
      this.bufferCache.delete(key);
      this.bufferCache.set(key, buf);
      return buf;
    }
    const ctx = this._ensureCtxSync();
    if (!ctx) return null;
    try {
      const arr = await wavBlob.arrayBuffer();
      const decoded = await new Promise((resolve, reject) => {
        const p = ctx.decodeAudioData(arr, resolve, reject);
        if (p && typeof p.then === "function") p.then(resolve, reject);
      });
      if (!decoded) return null;
      this.bufferCache.set(key, decoded);
      while (this.bufferCache.size > this.maxBuffers) {
        const oldestKey = this.bufferCache.keys().next().value;
        this.bufferCache.delete(oldestKey);
      }
      return decoded;
    } catch {
      return null;
    }
  }

  evict(key) {
    if (key) this.bufferCache.delete(key);
  }

  clearCache() {
    this.stop();
    this.bufferCache.clear();
  }

  stop() {
    this._seqId++;
    for (const id of this.activeTimers) clearTimeout(id);
    this.activeTimers = [];
    if (this.activeSource) {
      try {
        this.activeSource.onended = null;
        this.activeSource.stop();
      } catch {}
      try {
        this.activeSource.disconnect();
      } catch {}
      this.activeSource = null;
    }
    if (this._fallbackAudio) {
      try {
        this._fallbackAudio.onended = null;
        this._fallbackAudio.onerror = null;
        this._fallbackAudio.pause();
        this._fallbackAudio.removeAttribute("src");
        this._fallbackAudio.load();
      } catch {}
    }
    const wasPlaying = this.playingKey;
    this.playingKey = null;
    if (wasPlaying && this.onStateChange) {
      this.onStateChange({ playing: false, key: null });
    }
  }

  isPlaying(key = null) {
    return key ? this.playingKey === key : Boolean(this.playingKey);
  }

  /**
   * Plays an exact time range [startSec, endSec] from a cached or decoded WAV blob.
   */
  async playRange({ key, wavBlob, startSec = 0, endSec = null, playTag = null, onEnded = null }) {
    const tag = playTag || key;
    if (this.onStopExternal) this.onStopExternal();
    this.stop();
    const mySeq = this._seqId;

    this._setAudioSessionPlayback();
    const ctx = this._ensureCtxSync();
    if (!ctx) return false;

    const buf = this.bufferCache.has(key) ? this.bufferCache.get(key) : await this.preload(key, wavBlob);
    if (!buf || mySeq !== this._seqId) return false;

    if (ctx.state === "suspended" || ctx.state === "interrupted") {
      try { await ctx.resume(); } catch {}
    }
    if (mySeq !== this._seqId) return false;

    const dur = buf.duration;
    const offset = Math.max(0, Math.min(dur - 0.05, Number(startSec) || 0));
    const clampedEnd = endSec !== null && Number.isFinite(endSec) ? Math.max(offset + 0.05, Math.min(dur, endSec)) : dur;
    const playDur = Math.max(0.05, clampedEnd - offset);

    try {
      const src = ctx.createBufferSource();
      src.buffer = buf;
      src.connect(ctx.destination);
      this.activeSource = src;
      this.playingKey = tag;
      if (this.onStateChange) this.onStateChange({ playing: true, key: tag });

      src.onended = () => {
        if (mySeq !== this._seqId) return;
        this.activeSource = null;
        this.playingKey = null;
        if (this.onStateChange) this.onStateChange({ playing: false, key: null });
        if (onEnded) onEnded();
      };
      src.start(0, offset, playDur);
      return true;
    } catch {
      this.stop();
      return false;
    }
  }

  /**
   * Sequential A -> B playback with a clean gap (default 300ms) and single-player mutex.
   */
  async playSequence(segments = [], { gapMs = 300, playTag = "sequence", onStep = null, onEnded = null } = {}) {
    if (!segments.length) return false;
    if (this.onStopExternal) this.onStopExternal();
    this.stop();
    const mySeq = this._seqId;

    this._setAudioSessionPlayback();
    const ctx = this._ensureCtxSync();
    if (!ctx) return false;

    // Preload all buffers before playing so transition is crisp
    const buffers = [];
    for (const seg of segments) {
      const buf = this.bufferCache.has(seg.key)
        ? this.bufferCache.get(seg.key)
        : await this.preload(seg.key, seg.wavBlob);
      if (mySeq !== this._seqId) return false;
      if (buf) buffers.push({ ...seg, buf });
    }
    if (!buffers.length) return false;

    if (ctx.state === "suspended" || ctx.state === "interrupted") {
      try { await ctx.resume(); } catch {}
    }
    if (mySeq !== this._seqId) return false;

    this.playingKey = playTag;
    if (this.onStateChange) this.onStateChange({ playing: true, key: playTag });

    const runStep = (idx) => {
      if (mySeq !== this._seqId) return;
      if (idx >= buffers.length) {
        this.activeSource = null;
        this.playingKey = null;
        if (this.onStateChange) this.onStateChange({ playing: false, key: null });
        if (onEnded) onEnded();
        return;
      }
      const item = buffers[idx];
      if (onStep) onStep(idx, item);
      const dur = item.buf.duration;
      const offset = Math.max(0, Math.min(dur - 0.05, Number(item.startSec) || 0));
      const end = item.endSec !== null && Number.isFinite(item.endSec) ? Math.max(offset + 0.05, Math.min(dur, item.endSec)) : dur;
      const playDur = Math.max(0.05, end - offset);
      try {
        const src = ctx.createBufferSource();
        src.buffer = item.buf;
        src.connect(ctx.destination);
        this.activeSource = src;
        src.onended = () => {
          if (mySeq !== this._seqId) return;
          this.activeSource = null;
          if (idx + 1 < buffers.length) {
            const t = setTimeout(() => runStep(idx + 1), gapMs);
            this.activeTimers.push(t);
          } else {
            runStep(idx + 1);
          }
        };
        src.start(0, offset, playDur);
      } catch {
        this.stop();
      }
    };

    runStep(0);
    return true;
  }

  // Pure network prefetch: downloads raw bytes without creating an AudioContext (0 contexts on page load).
  async prefetchUrl(key, url) {
    if (!key || !url) return null;
    if (this.rawUrlCache.has(key)) return this.rawUrlCache.get(key);
    try {
      const resp = await fetch(url);
      if (!resp.ok) return null;
      const arr = await resp.arrayBuffer();
      this.rawUrlCache.set(key, arr);
      return arr;
    } catch {
      return null;
    }
  }

  async preloadUrl(key, url) {
    if (!key || !url) return null;
    if (this.cueBufferCache.has(key)) return this.cueBufferCache.get(key);
    const ctx = this._ensureCtxSync();
    if (!ctx) return null;
    try {
      const raw = this.rawUrlCache.has(key)
        ? this.rawUrlCache.get(key)
        : await this.prefetchUrl(key, url);
      if (!raw) return null;
      const copy = raw.slice(0);
      const decoded = await new Promise((resolve, reject) => {
        const p = ctx.decodeAudioData(copy, resolve, reject);
        if (p && typeof p.then === "function") p.then(resolve, reject);
      });
      if (!decoded) return null;
      this.cueBufferCache.set(key, decoded);
      return decoded;
    } catch {
      return null;
    }
  }

  async _playWithHtmlAudio(url, playTag, mySeq, onEnded) {
    if (typeof Audio === "undefined") return false;
    try {
      if (!this._fallbackAudio) {
        this._fallbackAudio = new Audio();
        this._fallbackAudio.setAttribute("playsinline", "");
        this._fallbackAudio.playsInline = true;
      }
      const el = this._fallbackAudio;
      el.pause();
      el.removeAttribute("src");
      el.load();
      el.volume = 1.0;
      el.muted = false;
      el.playsInline = true;
      el.setAttribute("playsinline", "");
      el.src = url;
      el.currentTime = 0;
      this.playingKey = playTag;
      if (this.onStateChange) this.onStateChange({ playing: true, key: playTag });
      el.onended = () => {
        if (mySeq !== this._seqId) return;
        this.playingKey = null;
        if (this.onStateChange) this.onStateChange({ playing: false, key: null });
        if (onEnded) onEnded();
      };
      el.onerror = () => {
        if (mySeq !== this._seqId) return;
        this.playingKey = null;
        if (this.onStateChange) this.onStateChange({ playing: false, key: null });
        if (onEnded) onEnded();
      };
      await el.play();
      if (mySeq !== this._seqId) {
        try { el.pause(); } catch {}
        return false;
      }
      return true;
    } catch {
      if (mySeq === this._seqId) this.stop();
      return false;
    }
  }

  async playUrl(key, url, { playTag = key, onEnded = null } = {}) {
    if (this.playingKey === playTag && (this.activeSource || (this._fallbackAudio && !this._fallbackAudio.paused))) {
      this.stop();
      return false;
    }
    this.stop();
    if (this.onStopExternal) this.onStopExternal();
    this._setAudioSessionPlayback();
    const mySeq = this._seqId;
    const ctx = this._ensureCtxSync();

    if (ctx) {
      const buf = this.cueBufferCache.has(key)
        ? this.cueBufferCache.get(key)
        : await this.preloadUrl(key, url);
      if (mySeq !== this._seqId) return false;

      if (buf) {
        if (ctx.state === "suspended" || ctx.state === "interrupted") {
          try { await ctx.resume(); } catch {}
        }
        if (mySeq !== this._seqId) return false;

        if (ctx.state === "running") {
          try {
            const src = ctx.createBufferSource();
            src.buffer = buf;
            src.connect(ctx.destination);
            this.activeSource = src;
            this.playingKey = playTag;
            if (this.onStateChange) this.onStateChange({ playing: true, key: playTag });
            src.onended = () => {
              if (mySeq !== this._seqId) return;
              this.activeSource = null;
              this.playingKey = null;
              if (this.onStateChange) this.onStateChange({ playing: false, key: null });
              if (onEnded) onEnded();
            };
            src.start(0);
            return true;
          } catch {
            // fall through to HTMLAudio fallback below
          }
        }
      }
    }

    if (mySeq !== this._seqId) return false;
    return this._playWithHtmlAudio(url, playTag, mySeq, onEnded);
  }
}
