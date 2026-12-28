"use strict";

// helpers/copilot-logger.js — Компактное структурированное логирование «Игрового ИИ-штурмана 2.0»
// 0 внешних npm-зависимостей, авто-редакция секретов и base64, кольцевой буфер <= 20 записей / <= 55 КБ.

const fs = require("fs");
const path = require("path");

const MAX_RING_ENTRIES = 20;
const MAX_RING_BYTES = 55 * 1024;
const MAX_EXPORT_BYTES = 58 * 1024;
const ENTRY_SEP = "=== COPILOT RUN ===";

const FORBIDDEN_KEYS = new Set([
  "imagebase64",
  "audiobase64",
  "fullpngbuffer",
  "pngbuffer",
  "apikey",
  "deepseekapikey",
  "geminiapikey",
  "authorization",
  "token"
]);

function defaultRedactSecrets(text) {
  return String(text || "")
    .replace(/\b(sk-[A-Za-z0-9_-]{8,})\b/g, "sk-***REDACTED***")
    .replace(/\b(AIza[A-Za-z0-9_-]{12,})\b/g, "AIza***REDACTED***")
    .replace(/\b(AQ\.[A-Za-z0-9._-]{12,})\b/g, "AQ.***REDACTED***")
    .replace(/\b(github_pat_[A-Za-z0-9_]{16,})\b/g, "github_pat_***REDACTED***")
    .replace(/\b(ghp_[A-Za-z0-9]{16,})\b/g, "ghp_***REDACTED***")
    .replace(/(Bearer\s+)[A-Za-z0-9._-]{10,}/gi, "$1***REDACTED***");
}

function sanitizeString(val, redactFn, maxLen = 360) {
  let s = String(val === undefined || val === null ? "" : val);
  if (!s) return "";
  // Удаляем любые встроенные data:image / data:audio base64
  s = s.replace(/data:(?:image|audio)\/[a-z0-9.+-]+;base64,[A-Za-z0-9+/=\s]{20,}/gi, "[STRIPPED_MEDIA_BASE64]");
  // Удаляем длинные сплошные base64-последовательности (>= 220 символов без пробелов)
  s = s.replace(/[A-Za-z0-9+/]{220,}={0,2}/g, "[STRIPPED_BASE64]");
  s = defaultRedactSecrets(s);
  if (typeof redactFn === "function") {
    try { s = redactFn(s); } catch (_) {}
  }
  if (s.length > maxLen) s = s.slice(0, maxLen) + "…";
  return s;
}

function sanitizeValue(val, redactFn, depth = 0) {
  if (val === null || val === undefined) return val;
  if (typeof val === "boolean") return val;
  if (typeof val === "number") return Number.isFinite(val) ? Math.round(val * 100000) / 100000 : 0;
  if (typeof val === "string") return sanitizeString(val, redactFn, 360);
  if (Buffer.isBuffer(val)) return "[STRIPPED_BUFFER]";
  if (depth >= 6) return "[MAX_DEPTH]";
  if (Array.isArray(val)) {
    return val.slice(0, 24).map((it) => sanitizeValue(it, redactFn, depth + 1));
  }
  if (typeof val === "object") {
    const out = {};
    for (const [k, v] of Object.entries(val)) {
      if (FORBIDDEN_KEYS.has(String(k).toLowerCase())) continue;
      if (v === undefined) continue;
      out[k] = sanitizeValue(v, redactFn, depth + 1);
    }
    return out;
  }
  return "";
}

function compactBox(b) {
  if (!b || typeof b !== "object") return null;
  const x1 = Number(b.x1);
  const y1 = Number(b.y1);
  const x2 = Number(b.x2);
  const y2 = Number(b.y2);
  if (![x1, y1, x2, y2].every(Number.isFinite)) return null;
  return [Math.round(x1), Math.round(y1), Math.round(x2), Math.round(y2)];
}

function compactRect(r) {
  if (!r || typeof r !== "object") return null;
  const x = Number(r.x);
  const y = Number(r.y);
  const w = Number(r.width);
  const h = Number(r.height);
  if (![x, y, w, h].every(Number.isFinite)) return null;
  return { x: Math.round(x), y: Math.round(y), w: Math.round(w), h: Math.round(h) };
}

function boxToScreenPx(box1000, displayBounds) {
  if (!box1000 || !displayBounds) return null;
  const w = Number(displayBounds.width || displayBounds.w || 1920);
  const h = Number(displayBounds.height || displayBounds.h || 1080);
  const ox = Number(displayBounds.x || 0);
  const oy = Number(displayBounds.y || 0);
  const arr = Array.isArray(box1000) ? box1000 : compactBox(box1000);
  if (!arr) return null;
  return [
    Math.round(ox + (arr[0] / 1000) * w),
    Math.round(oy + (arr[1] / 1000) * h),
    Math.round(ox + (arr[2] / 1000) * w),
    Math.round(oy + (arr[3] / 1000) * h)
  ];
}

function sanitizeCopilotLogEntry(raw = {}, redactFn = null) {
  const win = raw.window && typeof raw.window === "object" ? raw.window : {};
  const crop = win.crop && typeof win.crop === "object" ? win.crop : {};
  const br = win.brightness && typeof win.brightness === "object" ? win.brightness : {};
  const stt = raw.stt && typeof raw.stt === "object" ? raw.stt : {};
  const ext = raw.extracted && typeof raw.extracted === "object" ? raw.extracted : null;
  const res = raw.result && typeof raw.result === "object" ? raw.result : {};
  const dispBounds = compactRect(win.displayBounds);

  const stages = Array.isArray(raw.stages)
    ? raw.stages.slice(0, 16).map((st) => {
        const s = st && typeof st === "object" ? st : {};
        const item = {
          stage: sanitizeString(s.stage || "", redactFn, 40),
          model: sanitizeString(s.model || "", redactFn, 64),
          ms: Math.max(0, Math.round(Number(s.ms) || 0)),
          costRub: Math.round((Number(s.costRub) || 0) * 100000) / 100000,
          found: Boolean(s.found)
        };
        if (s.confidence !== undefined && Number.isFinite(Number(s.confidence))) {
          item.confidence = Math.round(Number(s.confidence) * 1000) / 1000;
        }
        if (s.target) item.target = sanitizeString(s.target, redactFn, 48);
        const rb = compactBox(s.rawBox);
        if (rb) item.rawBox = rb;
        const db = compactBox(s.displayBox);
        if (db) item.displayBox = db;
        if (s.rejectReason) item.rejectReason = sanitizeString(s.rejectReason, redactFn, 80);
        if (s.error) item.error = sanitizeString(s.error, redactFn, 140);
        return item;
      })
    : [];

  const markers = Array.isArray(res.markers)
    ? res.markers.slice(0, 8).map((m) => {
        const db = compactBox(m && (m.displayBox || m.box));
        return {
          label: sanitizeString((m && m.label) || "", redactFn, 48),
          displayBox: db,
          screenPx: (m && Array.isArray(m.screenPx)) ? m.screenPx : boxToScreenPx(db, dispBounds)
        };
      })
    : [];

  const entry = {
    ts: sanitizeString(raw.ts || new Date().toISOString(), redactFn, 40),
    ver: sanitizeString(raw.ver || "", redactFn, 24),
    trigger: ["voice", "text", "retry"].includes(raw.trigger) ? raw.trigger : "text",
    inputMode: sanitizeString(raw.inputMode || "", redactFn, 20),
    sniperSetting: sanitizeString(raw.sniperSetting || "auto", redactFn, 64),
    window: {
      process: sanitizeString(win.process || "", redactFn, 64),
      title: sanitizeString(win.title || "", redactFn, 96),
      displayBounds: dispBounds,
      displayPhys: compactRect(win.displayPhys),
      crop: {
        shouldCrop: Boolean(crop.shouldCrop),
        rect: compactRect(crop.rect),
        ratio: Number.isFinite(Number(crop.ratio)) ? Math.round(Number(crop.ratio) * 1000) / 1000 : null,
        reason: sanitizeString(crop.reason || "", redactFn, 48)
      },
      brightness: {
        mean: Number.isFinite(Number(br.mean)) ? Math.round(Number(br.mean) * 10) / 10 : null,
        median: Number.isFinite(Number(br.median)) ? Math.round(Number(br.median)) : null,
        shadowLifted: Boolean(br.shadowLifted)
      }
    },
    stt: {
      used: Boolean(stt.used),
      model: sanitizeString(stt.model || "", redactFn, 64),
      ms: Math.max(0, Math.round(Number(stt.ms) || 0)),
      ok: Boolean(stt.ok),
      transcript: sanitizeString(stt.transcript || "", redactFn, 160),
      error: sanitizeString(stt.error || "", redactFn, 120)
    },
    route: sanitizeString(raw.route || "normal_1hop", redactFn, 32),
    extracted: ext
      ? {
          targets: Array.isArray(ext.targets)
            ? ext.targets.slice(0, 6).map((t) => (typeof t === "string"
                ? sanitizeString(t, redactFn, 48)
                : { name: sanitizeString(t && t.name, redactFn, 48), hint: sanitizeString(t && (t.visual_hint || t.hint), redactFn, 80) }))
            : [],
          hudBoxes: Array.isArray(ext.hudBoxes) ? ext.hudBoxes.slice(0, 12).map(compactBox).filter(Boolean) : []
        }
      : null,
    stages,
    result: {
      ok: Boolean(res.ok),
      foundCount: Number.isFinite(Number(res.foundCount)) ? Number(res.foundCount) : markers.length,
      markers,
      answer: sanitizeString(res.answer || "", redactFn, 260),
      totalMs: Math.max(0, Math.round(Number(res.totalMs) || 0)),
      totalCostRub: Math.round((Number(res.totalCostRub) || 0) * 100000) / 100000,
      error: sanitizeString(res.error || "", redactFn, 180)
    }
  };
  return sanitizeValue(entry, redactFn, 0);
}

function formatCopilotLogEntry(sanitizedEntry) {
  const json = JSON.stringify(sanitizedEntry);
  return `${ENTRY_SEP} ${sanitizedEntry.ts || ""} | ${sanitizedEntry.route || "?"} | ${sanitizedEntry.trigger || "?"}\n${json}\n`;
}

function trimRingBufferToLimits(blocks, maxEntries = MAX_RING_ENTRIES, maxBytes = MAX_RING_BYTES) {
  const arr = Array.isArray(blocks) ? blocks.slice(-Math.max(1, maxEntries)) : [];
  let total = arr.reduce((acc, s) => acc + Buffer.byteLength(s, "utf8"), 0);
  while (arr.length > 1 && total > maxBytes) {
    const dropped = arr.shift();
    total -= Buffer.byteLength(dropped, "utf8");
  }
  return arr;
}

function parseRingBlocksFromFileText(content) {
  const s = String(content || "").trim();
  if (!s) return [];
  const parts = s.split(new RegExp(`(?=${ENTRY_SEP})`, "g")).map((p) => p.trim() + "\n").filter((p) => p.startsWith(ENTRY_SEP));
  return parts;
}

function formatDateStamp(d = new Date()) {
  const pad = (n) => String(n).padStart(2, "0");
  return {
    datePart: `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`,
    timePart: `${pad(d.getHours())}-${pad(d.getMinutes())}-${pad(d.getSeconds())}`
  };
}

function createCopilotLogger({
  logsDir = "",
  isDev = false,
  appVersion = "0.0.0",
  redactFn = null,
  onRotateAsync = null,
  maxEntries = MAX_RING_ENTRIES,
  maxBytes = MAX_RING_BYTES
} = {}) {
  const safeVer = String(appVersion || "0.0.0").replace(/[^0-9A-Za-z._-]/g, "");
  let ringBlocks = [];
  let loadedFromDisk = false;
  let lastDevLogPath = "";
  let writeChain = Promise.resolve();

  const getRecentFilePath = () => (logsDir ? path.join(logsDir, "copilot-recent.log") : "");
  const getTodayDevLogPath = (d = new Date()) => {
    if (!logsDir) return "";
    const { datePart } = formatDateStamp(d);
    return path.join(logsDir, `${datePart}_v${safeVer}_copilot.log`);
  };

  const ensureLoadedSync = () => {
    if (loadedFromDisk) return;
    loadedFromDisk = true;
    try {
      const target = isDev ? getTodayDevLogPath() : getRecentFilePath();
      if (target && fs.existsSync(target)) {
        const raw = fs.readFileSync(target, "utf8");
        const parsed = parseRingBlocksFromFileText(raw);
        if (parsed.length) {
          ringBlocks = trimRingBufferToLimits(parsed, maxEntries, maxBytes);
          if (isDev) lastDevLogPath = target;
        }
      }
    } catch (_) {}
  };

  const recordRun = (rawEntry = {}) => {
    ensureLoadedSync();
    const sanitized = sanitizeCopilotLogEntry({ ver: safeVer, ...rawEntry }, redactFn);
    const block = formatCopilotLogEntry(sanitized);
    ringBlocks.push(block);
    ringBlocks = trimRingBufferToLimits(ringBlocks, maxEntries, maxBytes);

    if (logsDir) {
      const snapshotText = ringBlocks.join("\n");
      const todayPath = getTodayDevLogPath();
      const recentPath = getRecentFilePath();
      writeChain = writeChain.then(async () => {
        try {
          await fs.promises.mkdir(logsDir, { recursive: true });
          if (isDev && todayPath) {
            await fs.promises.appendFile(todayPath, block + "\n", "utf8");
            lastDevLogPath = todayPath;
            if (typeof onRotateAsync === "function") {
              try { await onRotateAsync(); } catch (_) {}
            }
          } else if (recentPath) {
            const tmpPath = `${recentPath}.tmp`;
            await fs.promises.writeFile(tmpPath, snapshotText, "utf8");
            try {
              await fs.promises.rename(tmpPath, recentPath);
            } catch (_) {
              await fs.promises.writeFile(recentPath, snapshotText, "utf8");
              try { await fs.promises.unlink(tmpPath); } catch (__) {}
            }
          }
        } catch (_) {}
      }).catch(() => {});
    }
    return { sanitized, block, count: ringBlocks.length };
  };

  const getStatus = () => {
    ensureLoadedSync();
    return {
      count: ringBlocks.length,
      isDev: Boolean(isDev),
      logsDir,
      recentFilePath: isDev ? (lastDevLogPath || getTodayDevLogPath()) : getRecentFilePath()
    };
  };

  const getBlocks = () => {
    ensureLoadedSync();
    return ringBlocks.slice();
  };

  const flush = () => writeChain;

  const exportSnapshotFile = ({ diagnostics = null, settingsSnapshot = null } = {}) => {
    ensureLoadedSync();
    if (!logsDir) return { ok: false, error: "Путь к папке логов не задан" };
    fs.mkdirSync(logsDir, { recursive: true });
    const now = new Date();
    const { datePart, timePart } = formatDateStamp(now);
    const fileName = `${datePart}_${timePart}_v${safeVer}_copilot.log`;
    const filePath = path.join(logsDir, fileName);

    const safeDiag = sanitizeValue(diagnostics, redactFn, 0);
    const safeCfg = sanitizeValue(settingsSnapshot, redactFn, 0);

    const headerLines = [
      `=== Vektor AI Game Copilot Log ===`,
      `Time: ${now.toISOString()}`,
      `AppVersion: v${safeVer} | Mode: ${isDev ? "dev" : "user"} | Entries: ${ringBlocks.length}`,
      safeCfg ? `Settings: ${JSON.stringify(safeCfg)}` : "",
      safeDiag ? `Diagnostics: ${JSON.stringify(safeDiag)}` : "",
      "============================================================",
      ""
    ].filter((l) => l !== null && l !== undefined);

    const headerStr = headerLines.join("\n");
    const headerBytes = Buffer.byteLength(headerStr, "utf8");
    const budget = Math.max(4096, MAX_EXPORT_BYTES - headerBytes);
    const bodyBlocks = trimRingBufferToLimits(ringBlocks, maxEntries, budget);
    const bodyStr = bodyBlocks.length
      ? bodyBlocks.join("\n")
      : "(Запусков ИИ-штурмана пока не записано.)\n";

    let finalText = defaultRedactSecrets(headerStr + bodyStr);
    if (typeof redactFn === "function") {
      try { finalText = redactFn(finalText); } catch (_) {}
    }
    finalText = finalText
      .replace(/data:(?:image|audio)\/[a-z0-9.+-]+;base64,[A-Za-z0-9+/=\s]{20,}/gi, "[STRIPPED_MEDIA_BASE64]")
      .replace(/[A-Za-z0-9+/]{220,}={0,2}/g, "[STRIPPED_BASE64]");
    while (Buffer.byteLength(finalText, "utf8") > MAX_EXPORT_BYTES) {
      finalText = finalText.slice(0, Math.floor(finalText.length * 0.92));
    }
    fs.writeFileSync(filePath, finalText, "utf8");
    return {
      ok: true,
      filePath,
      fileName,
      entryCount: bodyBlocks.length,
      bytes: Buffer.byteLength(finalText, "utf8")
    };
  };

  return {
    recordRun,
    getStatus,
    getBlocks,
    flush,
    exportSnapshotFile
  };
}

module.exports = {
  MAX_RING_ENTRIES,
  MAX_RING_BYTES,
  MAX_EXPORT_BYTES,
  ENTRY_SEP,
  defaultRedactSecrets,
  sanitizeCopilotLogEntry,
  formatCopilotLogEntry,
  trimRingBufferToLimits,
  createCopilotLogger
};
