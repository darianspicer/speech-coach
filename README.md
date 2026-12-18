# Speech Coach

A $0/mo, mic-enabled executive speech-practice web app for Mac (Chrome/Safari) and iPhone Safari.

**Intended live URL (once GitHub Pages is enabled):** https://darianspicer.github.io/speech-coach/

## What it does
- **2-minute warm-up** with preloaded Monday–Friday executive paragraphs and a visual-only 135 / 145 / 155 WPM pacer.
- **Core drill with Take 1 vs. Take 2 compare:** records from the mic (`MediaRecorder`), runs client-side Web Audio analysis (estimated WPM, pause detection, pitch spread and final-clause inflection, end-of-sentence energy drop vs. clause median), and plays both takes back side by side.
- **Scorecard, watch list, and trend:** four self-rated dimensions, a personal watch list, session history with a trend sparkline, JSON export/import, and one-tap "Clear all local data".

## Privacy
All recordings and scores are stored locally in the browser (IndexedDB). Browser speech-to-text is **off by default**, so audio stays on this device; turning it on updates the privacy note in the footer. On iPhone Safari, where browser speech-to-text is unreliable, the app runs in Acoustic-Only Mode with manual paste.

## Run locally
Serve the folder over HTTP (ES modules do not load from `file://`):

```
python3 -m http.server 8000
```

Then open http://localhost:8000. Microphone access on iPhone requires HTTPS.

## Quality checks (Dec 18, 2026)
- Audio-analysis eval: 36/36 synthetic WAV fixtures passed (14 messy/adversarial), 9/9 bad-audio honesty guards.
- 60 s analysis latency: p50 88 ms, p95 94 ms.
- Simulated usability check (pre-test simulation, not live users): 89.5/100.

## Attribution
Specified, directed, and evaluated using AI tools.
