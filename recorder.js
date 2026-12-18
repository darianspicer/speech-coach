// Speech Coach v1 — Mic, AudioContext Gesture Unlock, MediaRecorder Codec Probe + WAV Fallback
// Optional webkitSpeechRecognition is OFF by default; graceful fallback to Acoustic-Only Mode.

import { yinPitchFrame, TARGET_SR } from "./dsp.js";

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

export function encodeWavBlob(float32Samples, sampleRate = TARGET_SR) {
  const numSamples = float32Samples.length;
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
    const s = Math.max(-1, Math.min(1, float32Samples[i]));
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
  }

  // Synchronous iOS Safari unlock: call directly inside the tap handler BEFORE any await.
  // Creates the AudioContext and kicks off resume() while the user gesture is still active.
  unlockFromGesture() {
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

    await this.ensureAudioContext();

    this.stream = await navigator.mediaDevices.getUserMedia({
      audio: {
        echoCancellation: false,
        noiseSuppression: false,
        autoGainControl: false
      }
    });

    this.chunks = [];
    this.pcmChunks = [];
    this.totalPcmSamples = 0;
    this.interrupted = false;
    this.transcriptParts = [];
    this._startTime = performance.now();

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
      const rms = Math.sqrt(sum / copy.length);
      const db = rms > 1e-5 ? 20 * Math.log10(rms) : -96;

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
