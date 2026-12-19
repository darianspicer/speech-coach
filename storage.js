// Speech Coach v3 — IndexedDB Local Persistence + 30-Session Audio Ring Buffer
// Stores: takes, sessions, watchlist, meta (passageHistory, benchmarkHistory, dailyProgress). Zero network calls.

const DB_NAME = "speech-coach-db";
const DB_VERSION = 2;
const MAX_WAV_SESSIONS = 10;
const MAX_AUDIO_SESSIONS = 30;
const PREF_KEY = "speech-coach-prefs-v1";
const LAST_SHOWN_KEY = "speech-coach-last-shown-passage";
const PASSAGE_HISTORY_RETENTION_MS = 60 * 24 * 60 * 60 * 1000;

// v4.1 prefs schema: default pacer calibrated from 140 -> 130 WPM (Sage cold-read research); options 130 / 140 / 155.
export const PREFS_VERSION = "4.1";
export const PACER_WPM_OPTIONS = [130, 140, 155];
export const DEFAULT_PACER_WPM = 130;

export const DEFAULT_PREFS = {
  prefsVersion: PREFS_VERSION,
  pacerWpm: DEFAULT_PACER_WPM,
  lastMode: "warmup",
  transcriptOptIn: false,
  autoStop: true,
  cuesOn: true,
  packId: "general__product_sense"
};

/**
 * Normalizes a stored pacer speed to a valid option for the current schema.
 * - Non-finite / non-numeric / unknown values -> 130.
 * - Pre-v4.1 prefs (v3.1/v4.0 default 140, or pre-v3.1 155/170/135) migrate to 130; explicit 155 on v3.1/v4.0 stays 155.
 * - v4.1 prefs: 130 / 140 / 155 kept as chosen.
 */
export function normalizePacerWpm(value, prefsVersion) {
  const n = typeof value === "string" && value.trim() !== "" ? Number(value) : value;
  if (typeof n !== "number" || !Number.isFinite(n)) return DEFAULT_PACER_WPM;
  if (prefsVersion === PREFS_VERSION) {
    return PACER_WPM_OPTIONS.includes(n) ? n : DEFAULT_PACER_WPM;
  }
  if ((prefsVersion === "3.1" || prefsVersion === "4.0") && n === 155) {
    return 155;
  }
  return DEFAULT_PACER_WPM; // migrate old default 140 (or pre-v3.1 155/170/135) -> 130
}

export function loadPrefs() {
  try {
    const raw = localStorage.getItem(PREF_KEY);
    if (!raw) return { ...DEFAULT_PREFS };
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object") return { ...DEFAULT_PREFS };
    const prefs = {
      prefsVersion: PREFS_VERSION,
      pacerWpm: normalizePacerWpm(parsed.pacerWpm, parsed.prefsVersion),
      lastMode: ["warmup", "drill", "scorecard"].includes(parsed.lastMode) ? parsed.lastMode : "warmup",
      transcriptOptIn: Boolean(parsed.transcriptOptIn),
      autoStop: typeof parsed.autoStop === "boolean" ? parsed.autoStop : true,
      cuesOn: typeof parsed.cuesOn === "boolean" ? parsed.cuesOn : true,
      packId: typeof parsed.packId === "string" && parsed.packId.trim() ? parsed.packId.trim() : "general__product_sense"
    };
    if (parsed.prefsVersion !== PREFS_VERSION) {
      // Persist the migration once so the calmer 140 default sticks.
      try { localStorage.setItem(PREF_KEY, JSON.stringify(prefs)); } catch {}
    }
    return prefs;
  } catch {
    return { ...DEFAULT_PREFS };
  }
}

export function savePrefs(partial) {
  const next = { ...loadPrefs(), ...partial, prefsVersion: PREFS_VERSION };
  if (!PACER_WPM_OPTIONS.includes(next.pacerWpm)) next.pacerWpm = DEFAULT_PACER_WPM;
  try {
    localStorage.setItem(PREF_KEY, JSON.stringify(next));
  } catch {
    // Ignore storage-blocked preference writes
  }
  return next;
}

// Last passage SHOWN (not only recorded) so a reload never re-shows the passage just seen.
export function loadLastShownPassage() {
  try {
    return localStorage.getItem(LAST_SHOWN_KEY) || null;
  } catch {
    return null;
  }
}

export function saveLastShownPassage(id) {
  try {
    if (id) localStorage.setItem(LAST_SHOWN_KEY, String(id));
  } catch {}
}

class LocalStore {
  constructor() {
    this.db = null;
    this.memoryOnly = false;
    this.mem = { takes: new Map(), sessions: new Map(), watchlist: new Map(), meta: new Map() };
  }

  async init() {
    if (this.db || this.memoryOnly) return !this.memoryOnly;
    if (typeof indexedDB === "undefined") {
      this.memoryOnly = true;
      return false;
    }
    try {
      this.db = await new Promise((resolve, reject) => {
        const req = indexedDB.open(DB_NAME, DB_VERSION);
        req.onupgradeneeded = (e) => {
          const db = e.target.result;
          if (!db.objectStoreNames.contains("takes")) {
            const s = db.createObjectStore("takes", { keyPath: "id" });
            s.createIndex("sessionId", "sessionId", { unique: false });
          }
          if (!db.objectStoreNames.contains("sessions")) {
            const s = db.createObjectStore("sessions", { keyPath: "id" });
            s.createIndex("date", "date", { unique: false });
          }
          if (!db.objectStoreNames.contains("watchlist")) {
            db.createObjectStore("watchlist", { keyPath: "id" });
          }
          if (!db.objectStoreNames.contains("meta")) {
            db.createObjectStore("meta", { keyPath: "key" });
          }
        };
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => reject(req.error || new Error("IndexedDB open failed"));
      });

      if (navigator.storage && typeof navigator.storage.persist === "function") {
        navigator.storage.persist().catch(() => {});
      }
      return true;
    } catch {
      this.memoryOnly = true;
      return false;
    }
  }

  async _tx(storeName, mode, fn) {
    await this.init();
    if (this.memoryOnly) {
      return fn(null, this.mem[storeName]);
    }
    return new Promise((resolve, reject) => {
      const tx = this.db.transaction(storeName, mode);
      const store = tx.objectStore(storeName);
      let result;
      try {
        result = fn(store, null);
      } catch (err) {
        reject(err);
        return;
      }
      if (result && typeof result.onsuccess !== "undefined") {
        result.onsuccess = () => resolve(result.result);
        result.onerror = () => reject(result.error);
      } else {
        tx.oncomplete = () => resolve(result);
        tx.onerror = () => reject(tx.error);
      }
    });
  }

  async put(storeName, value) {
    try {
      await this._tx(storeName, "readwrite", (store, mem) => {
        if (mem) {
          mem.set(value.id || value.key, value);
          return value;
        }
        return store.put(value);
      });
    } catch (err) {
      if (err && err.name === "QuotaExceededError" && storeName === "takes") {
        await this.enforceAudioRingBuffer(10);
        await this._tx(storeName, "readwrite", (store, mem) => {
          if (mem) {
            mem.set(value.id, value);
            return value;
          }
          return store.put(value);
        });
      } else {
        throw err;
      }
    }
  }

  async get(storeName, key) {
    return this._tx(storeName, "readonly", (store, mem) => {
      if (mem) return mem.get(key) || null;
      return store.get(key);
    });
  }

  async getAll(storeName) {
    return this._tx(storeName, "readonly", (store, mem) => {
      if (mem) return Array.from(mem.values());
      return store.getAll();
    });
  }

  async delete(storeName, key) {
    return this._tx(storeName, "readwrite", (store, mem) => {
      if (mem) {
        mem.delete(key);
        return true;
      }
      return store.delete(key);
    });
  }

  async saveTake(take) {
    await this.put("takes", take);
    await this.enforceAudioRingBuffer(MAX_AUDIO_SESSIONS);
    return take;
  }

  async getTake(id) {
    return this.get("takes", id);
  }

  async deleteTake(id) {
    return this.delete("takes", id);
  }

  async saveSession(session) {
    await this.put("sessions", session);
    await this.enforceAudioRingBuffer(MAX_AUDIO_SESSIONS);
    return session;
  }

  async listSessions() {
    const all = await this.getAll("sessions");
    return all.sort((a, b) => (b.createdAt || "").localeCompare(a.createdAt || ""));
  }

  async deleteSession(id) {
    return this.delete("sessions", id);
  }

  async saveWatchItem(item) {
    await this.put("watchlist", item);
    return item;
  }

  async listWatchItems() {
    const all = await this.getAll("watchlist");
    return all.sort((a, b) => (b.addedAt || "").localeCompare(a.addedAt || ""));
  }

  async deleteWatchItem(id) {
    return this.delete("watchlist", id);
  }

  // Passage rotation history (14-day no-repeat cooldown)
  async getPassageHistory() {
    const rec = await this.get("meta", "passageHistory");
    return rec && Array.isArray(rec.value) ? rec.value : [];
  }

  async recordPassageUse(passageId, usedAtMs = Date.now()) {
    const history = await this.getPassageHistory();
    const cutoff = usedAtMs - PASSAGE_HISTORY_RETENTION_MS;
    const next = history.filter((h) => h && h.usedAtMs >= cutoff);
    next.push({ passageId, usedAtMs });
    await this.put("meta", { key: "passageHistory", value: next });
    return next;
  }

  // Fixed Weekly Benchmark trend history (separate from daily sight-reading)
  async getBenchmarkHistory() {
    const rec = await this.get("meta", "benchmarkHistory");
    const list = rec && Array.isArray(rec.value) ? rec.value : [];
    return list.sort((a, b) => (b.createdAt || "").localeCompare(a.createdAt || ""));
  }

  async saveBenchmarkTake(entry) {
    const list = await this.getBenchmarkHistory();
    const next = [entry, ...list.filter((b) => b.id !== entry.id)].slice(0, 52);
    await this.put("meta", { key: "benchmarkHistory", value: next });
    return next;
  }

  // Daily step completion checkmarks (resets each calendar day)
  async getDailyProgress(dateStr) {
    const rec = await this.get("meta", "dailyProgress:" + dateStr);
    return rec && rec.value
      ? rec.value
      : { warmupDone: false, warmupScore: null, drillDone: false, bestDrillScore: null, scorecardDone: false };
  }

  async saveDailyProgress(dateStr, progress) {
    await this.put("meta", { key: "dailyProgress:" + dateStr, value: progress });
    return progress;
  }

  async enforceAudioRingBuffer(maxSessions = MAX_AUDIO_SESSIONS, maxWavSessions = MAX_WAV_SESSIONS) {
    const sessions = await this.listSessions();
    if (sessions.length <= maxWavSessions) return 0;
    const oldWavIds = new Set(sessions.slice(maxWavSessions).map((s) => s.id));
    const oldSessionIds = new Set(sessions.slice(maxSessions).map((s) => s.id));
    const takes = await this.getAll("takes");
    let cleared = 0;
    for (const t of takes) {
      if (oldSessionIds.has(t.sessionId) && (t.blob || t.wavBlob)) {
        await this.put("takes", { ...t, blob: null, wavBlob: null, bytes: 0, audioCleared: true });
        cleared++;
      } else if (oldWavIds.has(t.sessionId) && t.wavBlob) {
        await this.put("takes", { ...t, wavBlob: null });
        cleared++;
      }
    }
    return cleared;
  }

  async exportJson() {
    const [sessions, watchlist, takes, passageHistory, benchmarkHistory] = await Promise.all([
      this.listSessions(),
      this.listWatchItems(),
      this.getAll("takes"),
      this.getPassageHistory(),
      this.getBenchmarkHistory()
    ]);
    const takeMeta = takes.map(({ blob, wavBlob, ...rest }) => ({
      ...rest,
      hasAudioBlob: Boolean(blob),
      hasWavBlob: Boolean(wavBlob)
    }));
    const payload = {
      app: "speech-coach",
      schemaVersion: 1,
      exportedAt: new Date().toISOString(),
      sessions,
      watchlist,
      takes: takeMeta,
      passageHistory,
      benchmarkHistory
    };
    await this.put("meta", { key: "lastExportAt", value: payload.exportedAt }).catch(() => {});
    return JSON.stringify(payload, null, 2);
  }

  async importJson(rawText) {
    let parsed;
    try {
      parsed = JSON.parse(rawText);
    } catch {
      throw new Error("Invalid JSON file.");
    }
    if (!parsed || parsed.app !== "speech-coach" || parsed.schemaVersion !== 1) {
      throw new Error("Unsupported Speech Coach export format or schema version.");
    }
    if (!Array.isArray(parsed.sessions) || !Array.isArray(parsed.watchlist)) {
      throw new Error("Export file is missing sessions or watch list arrays.");
    }
    let importedSessions = 0;
    let importedWatch = 0;
    for (const s of parsed.sessions) {
      if (s && typeof s.id === "string") {
        await this.put("sessions", s);
        importedSessions++;
      }
    }
    for (const w of parsed.watchlist) {
      if (w && typeof w.id === "string") {
        await this.put("watchlist", w);
        importedWatch++;
      }
    }
    if (Array.isArray(parsed.passageHistory)) {
      await this.put("meta", { key: "passageHistory", value: parsed.passageHistory });
    }
    if (Array.isArray(parsed.benchmarkHistory)) {
      await this.put("meta", { key: "benchmarkHistory", value: parsed.benchmarkHistory });
    }
    return { importedSessions, importedWatch };
  }

  async clearAllData() {
    const snapshot = {
      takes: await this.getAll("takes"),
      sessions: await this.getAll("sessions"),
      watchlist: await this.getAll("watchlist"),
      meta: await this.getAll("meta")
    };
    for (const name of ["takes", "sessions", "watchlist", "meta"]) {
      await this._tx(name, "readwrite", (store, mem) => {
        if (mem) {
          mem.clear();
          return true;
        }
        return store.clear();
      });
    }
    return snapshot;
  }

  async restoreSnapshot(snapshot) {
    if (!snapshot) return;
    for (const name of ["takes", "sessions", "watchlist", "meta"]) {
      for (const item of snapshot[name] || []) {
        await this.put(name, item);
      }
    }
  }

  async estimateStorage() {
    if (navigator.storage && typeof navigator.storage.estimate === "function") {
      try {
        return await navigator.storage.estimate();
      } catch {
        return null;
      }
    }
    return null;
  }
}

export const store = new LocalStore();
