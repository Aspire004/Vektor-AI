"use strict";

// helpers/automations.js — Ядро системы «Автоматизации и Умные дежурные» Vektor AI
// 0 внешних npm-зависимостей, без прямых зависимостей от DOM.
// Поддерживает 3 типа правил:
//   1) reminder    — напоминания и таймеры (0 ₽, once / daily / weekly / interval)
//   2) folder_sort — умный разбор папки (0 ₽, предпросмотр dryRun, откат moves[], защита системных путей, folder_watch)
//   3) ai_briefing — периодические ИИ-сводки (0 ₽ погода Open-Meteo/wttr + курсы ЦБ + новости -> 1 экономный вызов ИИ с 0 ₽ фоллбэком)

const fs = require("fs");
const path = require("path");
const os = require("os");
const crypto = require("crypto");
const ruGateways = require("./ru-gateways.js");

const MAX_HISTORY_ENTRIES = 50;
const TICK_INTERVAL_MS = 15000;
const WATCH_DEBOUNCE_MS = 10000;
const WATCH_MIN_FILE_AGE_MS = 15000;
const MISSED_ONCE_MAX_AGE_MS = 24 * 60 * 60 * 1000;
const DEFERRED_TOAST_MAX_AGE_MS = 4 * 60 * 60 * 1000;
const SOURCE_TIMEOUT_MS = 6000;
const DEFAULT_BRIEFING_MODEL = "google/gemini-3.1-flash-lite-preview";
const DEFAULT_MAX_RUB_PER_RUN = 0.5;

const DEFAULT_SORT_CATEGORIES = {
  "Изображения": [".jpg", ".jpeg", ".png", ".gif", ".webp", ".bmp", ".svg", ".ico", ".tif", ".tiff", ".heic", ".avif", ".psd", ".raw", ".cr2", ".nef"],
  "Видео": [".mp4", ".mkv", ".avi", ".mov", ".wmv", ".webm", ".flv", ".m4v", ".mpeg", ".mpg", ".3gp"],
  "Музыка": [".mp3", ".wav", ".flac", ".ogg", ".oga", ".opus", ".aac", ".m4a", ".wma", ".mid", ".midi"],
  "Документы": [".pdf", ".doc", ".docx", ".xls", ".xlsx", ".ppt", ".pptx", ".rtf", ".odt", ".ods", ".odp", ".txt", ".md", ".csv", ".epub", ".fb2", ".djvu", ".pages", ".numbers"],
  "Архивы": [".zip", ".rar", ".7z", ".tar", ".gz", ".tgz", ".bz2", ".xz", ".iso", ".cab"],
  "Установщики": [".exe", ".msi", ".msix", ".appx", ".bat", ".cmd", ".apk", ".dmg", ".deb", ".rpm"],
  "Код": [".js", ".ts", ".jsx", ".tsx", ".mjs", ".cjs", ".py", ".html", ".htm", ".css", ".scss", ".less", ".json", ".xml", ".yml", ".yaml", ".sql", ".sh", ".ps1", ".c", ".cpp", ".h", ".hpp", ".cs", ".java", ".go", ".rs", ".php", ".rb", ".kt", ".swift", ".lua", ".ini", ".toml", ".env"]
};

const SKIP_SORT_EXTS = new Set([
  ".crdownload", ".part", ".tmp", ".opdownload", ".download", ".partial", ".!ut", ".bc!", ".aria2"
]);

const SKIP_SORT_NAMES = new Set([
  "desktop.ini", "thumbs.db", ".ds_store"
]);

const WMO_WEATHER_RU = {
  0: "ясно",
  1: "преимущественно ясно",
  2: "переменная облачность",
  3: "пасмурно",
  45: "туман",
  48: "изморозь",
  51: "слабая морось",
  53: "морось",
  55: "сильная морось",
  61: "небольшой дождь",
  63: "дождь",
  65: "сильный дождь",
  66: "ледяной дождь",
  67: "сильный ледяной дождь",
  71: "небольшой снег",
  73: "снег",
  75: "сильный снег",
  77: "снежная крупа",
  80: "кратковременный дождь",
  81: "ливень",
  82: "сильный ливень",
  85: "снегопад",
  86: "сильный снегопад",
  95: "гроза",
  96: "гроза с градом",
  99: "сильная гроза с градом"
};

function pad2(n) {
  return String(Math.max(0, Math.floor(Number(n) || 0))).padStart(2, "0");
}

function makeRunKey(dateObj) {
  const d = dateObj instanceof Date ? dateObj : new Date(dateObj);
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())} ${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
}

function formatTimeHHMM(dateObj) {
  const d = dateObj instanceof Date ? dateObj : new Date(dateObj);
  return `${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
}

function parseTimeHHMM(raw) {
  const m = String(raw || "").trim().match(/^(\d{1,2}):(\d{2})$/);
  if (!m) return null;
  const h = Number(m[1]);
  const min = Number(m[2]);
  if (!Number.isInteger(h) || !Number.isInteger(min) || h < 0 || h > 23 || min < 0 || min > 59) return null;
  return { hour: h, minute: min, str: `${pad2(h)}:${pad2(min)}` };
}

function normalizeDays(days) {
  if (!Array.isArray(days)) return [1, 2, 3, 4, 5];
  const uniq = new Set();
  for (const d of days) {
    const n = Math.round(Number(d));
    if (n >= 1 && n <= 7) uniq.add(n);
  }
  const arr = Array.from(uniq).sort((a, b) => a - b);
  return arr.length ? arr : [1, 2, 3, 4, 5];
}

function getIsoWeekday(dateObj) {
  const g = dateObj.getDay(); // 0=Sun..6=Sat
  return g === 0 ? 7 : g;     // 1=Mon..7=Sun
}

function generateId(prefix = "auto") {
  const rnd = crypto.randomBytes(4).toString("hex");
  return `${prefix}_${Date.now().toString(36)}_${rnd}`;
}

function normalizeWinPath(p) {
  return path.resolve(String(p || "")).replace(/[\\/]+$/, "").toLowerCase();
}

/**
 * Железная защита системных путей ОС и корня профиля пользователя (%USERPROFILE%).
 * Разрешает конкретные рабочие папки: Downloads, Desktop, Documents и пользовательские подпапки.
 */
function isProtectedSortFolder(targetPath, envOverrides = null) {
  const raw = String(targetPath || "").trim();
  if (!raw) return { blocked: true, reason: "Не указан путь к папке." };
  let resolved;
  try {
    resolved = path.resolve(raw);
  } catch (_) {
    return { blocked: true, reason: "Некорректный путь к папке." };
  }
  const norm = resolved.replace(/[\\/]+$/, "").toLowerCase();
  const rootNorm = path.parse(resolved).root.replace(/[\\/]+$/, "").toLowerCase();

  // Корень диска (C:\, D:\, /)
  if (!norm || norm === rootNorm || /^[a-z]:$/.test(norm)) {
    return { blocked: true, reason: "Запрещено сортировать корневой каталог диска." };
  }

  const env = envOverrides || process.env;
  const sysDrive = String(env.SystemDrive || "C:").replace(/[\\/]+$/, "").toLowerCase();
  const winDir = String(env.SystemRoot || env.WINDIR || `${sysDrive}\\Windows`).replace(/[\\/]+$/, "").toLowerCase();
  const pf = String(env.ProgramFiles || `${sysDrive}\\Program Files`).replace(/[\\/]+$/, "").toLowerCase();
  const pf86 = String(env["ProgramFiles(x86)"] || `${sysDrive}\\Program Files (x86)`).replace(/[\\/]+$/, "").toLowerCase();
  const progData = String(env.ProgramData || `${sysDrive}\\ProgramData`).replace(/[\\/]+$/, "").toLowerCase();
  const userProfile = String(env.USERPROFILE || os.homedir() || "").replace(/[\\/]+$/, "").toLowerCase();
  const appData = String(env.APPDATA || (userProfile ? `${userProfile}\\appdata\\roaming` : "")).replace(/[\\/]+$/, "").toLowerCase();
  const localAppData = String(env.LOCALAPPDATA || (userProfile ? `${userProfile}\\appdata\\local` : "")).replace(/[\\/]+$/, "").toLowerCase();
  const appDataRoot = userProfile ? `${userProfile}\\appdata` : "";
  const tmpDir = String(env.TEMP || env.TMP || os.tmpdir() || "").replace(/[\\/]+$/, "").toLowerCase();

  // Корень системной временной папки (%TEMP%) защищён, но выделенные подпапки внутри пользовательского %TEMP% разрешены (например, для тестов/песочниц)
  if (tmpDir && norm === tmpDir) {
    return { blocked: true, reason: `Системная временная папка защищена от авто-сортировки: ${resolved}` };
  }
  const isUserTempSubdir = Boolean(
    tmpDir &&
    (!winDir || !(tmpDir === winDir || tmpDir.startsWith(winDir + "\\") || tmpDir.startsWith(winDir + "/"))) &&
    (norm.startsWith(tmpDir + path.sep) || norm.startsWith(tmpDir + "/") || norm.startsWith(tmpDir + "\\"))
  );

  // Системные деревья: запрещён сам путь И любые вложенные подпапки
  const blockedSubtrees = [
    winDir,
    pf,
    pf86,
    progData,
    `${sysDrive}\\recovery`,
    `${sysDrive}\\$recycle.bin`,
    `${sysDrive}\\system volume information`,
    `${sysDrive}\\perflogs`,
    `${sysDrive}\\users`,
    appDataRoot,
    appData,
    localAppData
  ].filter(Boolean);

  for (const base of blockedSubtrees) {
    // Специальный случай для C:\Users: запрещён ровно C:\Users (но подпапки внутри конкретного юзера проверяются ниже)
    if (base === `${sysDrive}\\users`) {
      if (norm === base) {
        return { blocked: true, reason: "Запрещено сортировать системную папку пользователей." };
      }
      continue;
    }
    if (isUserTempSubdir && (base === appDataRoot || base === localAppData)) {
      continue;
    }
    if (norm === base || norm.startsWith(base + path.sep) || norm.startsWith(base + "/") || norm.startsWith(base + "\\")) {
      return { blocked: true, reason: `Системная папка защищена от авто-сортировки: ${resolved}` };
    }
  }

  // Корень профиля пользователя (%USERPROFILE%) запрещён, но конкретные подпапки (Downloads, Desktop, Documents и др.) разрешены
  if (userProfile && norm === userProfile) {
    return { blocked: true, reason: "Запрещено сортировать корневую папку профиля пользователя. Укажите конкретную папку (например, Загрузки)." };
  }

  return { blocked: false, resolved };
}

function shouldSkipSortFile(fileName) {
  const name = String(fileName || "").trim();
  if (!name) return true;
  const low = name.toLowerCase();
  if (name.startsWith(".") || name.startsWith("~$")) return true;
  if (SKIP_SORT_NAMES.has(low)) return true;
  const ext = path.extname(low);
  if (SKIP_SORT_EXTS.has(ext)) return true;
  return false;
}

function resolveCategoryForFile(fileName, customCategories = null) {
  const ext = path.extname(String(fileName || "")).toLowerCase();
  const map = (customCategories && typeof customCategories === "object" && Object.keys(customCategories).length)
    ? customCategories
    : DEFAULT_SORT_CATEGORIES;
  for (const [catName, exts] of Object.entries(map)) {
    if (!Array.isArray(exts)) continue;
    for (const e of exts) {
      const ne = String(e || "").toLowerCase();
      if (ne && (ne === ext || `.${ne}` === ext)) return catName;
    }
  }
  return "Прочее";
}

function allocateUniqueDestPath(destDir, fileName, reservedSet = null) {
  const ext = path.extname(fileName);
  const stem = ext ? fileName.slice(0, -ext.length) : fileName;
  let candidate = path.join(destDir, fileName);
  let idx = 2;
  const isTaken = (p) => {
    const key = p.toLowerCase();
    if (reservedSet && reservedSet.has(key)) return true;
    return fs.existsSync(p);
  };
  while (isTaken(candidate) && idx < 10000) {
    candidate = path.join(destDir, `${stem} (${idx})${ext}`);
    idx++;
  }
  if (reservedSet) reservedSet.add(candidate.toLowerCase());
  return candidate;
}

function moveFileWithExdevFallback(fromPath, toPath) {
  try {
    fs.renameSync(fromPath, toPath);
    return;
  } catch (err) {
    if (err && err.code === "EXDEV") {
      fs.copyFileSync(fromPath, toPath);
      fs.unlinkSync(fromPath);
      return;
    }
    throw err;
  }
}

/**
 * Чистая функция сортировки верхнего уровня папки (поддерживает dryRun, minAgeMs, коллизии, защиту путей).
 */
function runFolderSortSync(folderPath, options = {}) {
  const {
    dryRun = false,
    minAgeMs = 0,
    categories = null,
    envOverrides = null,
    nowMs = Date.now()
  } = options || {};

  const check = isProtectedSortFolder(folderPath, envOverrides);
  if (check.blocked) {
    return { ok: false, error: check.reason, dryRun: Boolean(dryRun), moves: [], byCategory: {}, totalFiles: 0, skippedCount: 0 };
  }
  const dir = check.resolved;
  if (!fs.existsSync(dir)) {
    return { ok: false, error: `Папка не найдена: ${dir}`, dryRun: Boolean(dryRun), moves: [], byCategory: {}, totalFiles: 0, skippedCount: 0 };
  }
  let stat;
  try { stat = fs.statSync(dir); } catch (err) {
    return { ok: false, error: err.message || "Нет доступа к папке", dryRun: Boolean(dryRun), moves: [], byCategory: {}, totalFiles: 0, skippedCount: 0 };
  }
  if (!stat.isDirectory()) {
    return { ok: false, error: `Указанный путь не является папкой: ${dir}`, dryRun: Boolean(dryRun), moves: [], byCategory: {}, totalFiles: 0, skippedCount: 0 };
  }

  let entries;
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch (err) {
    return { ok: false, error: err.message || "Не удалось прочитать содержимое папки", dryRun: Boolean(dryRun), moves: [], byCategory: {}, totalFiles: 0, skippedCount: 0 };
  }

  const byCategory = {};
  const plan = [];
  const moves = [];
  const reserved = new Set();
  let skippedCount = 0;

  for (const ent of entries) {
    // Строго только файлы верхнего уровня (подпапки и симлинки не трогаем)
    if (!ent.isFile()) continue;
    const fileName = ent.name;
    if (shouldSkipSortFile(fileName)) {
      skippedCount++;
      continue;
    }
    const fromPath = path.join(dir, fileName);
    if (minAgeMs > 0) {
      try {
        const fStat = fs.statSync(fromPath);
        if ((nowMs - fStat.mtimeMs) < minAgeMs) {
          skippedCount++;
          continue;
        }
      } catch (_) {
        skippedCount++;
        continue;
      }
    }

    const cat = resolveCategoryForFile(fileName, categories);
    const catDir = path.join(dir, cat);
    const toPath = allocateUniqueDestPath(catDir, fileName, reserved);

    if (dryRun) {
      byCategory[cat] = (byCategory[cat] || 0) + 1;
      plan.push({ from: fromPath, to: toPath, category: cat, fileName });
      continue;
    }

    try {
      if (!fs.existsSync(catDir)) {
        fs.mkdirSync(catDir, { recursive: true });
      }
      moveFileWithExdevFallback(fromPath, toPath);
      byCategory[cat] = (byCategory[cat] || 0) + 1;
      moves.push({ from: fromPath, to: toPath, category: cat });
    } catch (err) {
      // Заблокированные файлы (EBUSY / EPERM / EACCES / ENOENT) тихо пропускаем
      if (err && ["EBUSY", "EPERM", "EACCES", "ENOENT"].includes(err.code)) {
        skippedCount++;
        continue;
      }
      skippedCount++;
    }
  }

  const totalFiles = dryRun ? plan.length : moves.length;
  return {
    ok: true,
    dryRun: Boolean(dryRun),
    folderPath: dir,
    totalFiles,
    skippedCount,
    byCategory,
    plan: dryRun ? plan : undefined,
    moves: dryRun ? [] : moves
  };
}

/**
 * Откат ранее выполненных перемещений folder_sort:
 * - Возвращает файлы в обратном порядке, НЕ перезаписывая новые файлы на исходном месте.
 * - Удаляет опустевшие папки категорий.
 */
function rollbackFolderMovesSync(moves = []) {
  if (!Array.isArray(moves) || !moves.length) {
    return { ok: false, error: "Нет перемещений для отката.", restoredCount: 0, skippedCount: 0, removedDirs: [] };
  }
  let restoredCount = 0;
  let skippedCount = 0;
  const touchedDirs = new Set();

  for (let i = moves.length - 1; i >= 0; i--) {
    const m = moves[i];
    if (!m || !m.from || !m.to) continue;
    const fromOrig = String(m.from);
    const curLoc = String(m.to);
    touchedDirs.add(path.dirname(curLoc));
    if (!fs.existsSync(curLoc)) {
      skippedCount++;
      continue;
    }
    if (fs.existsSync(fromOrig)) {
      // Не перезаписываем новый файл, появившийся на исходном месте
      skippedCount++;
      continue;
    }
    try {
      const origDir = path.dirname(fromOrig);
      if (!fs.existsSync(origDir)) fs.mkdirSync(origDir, { recursive: true });
      moveFileWithExdevFallback(curLoc, fromOrig);
      restoredCount++;
    } catch (_) {
      skippedCount++;
    }
  }

  const removedDirs = [];
  for (const d of touchedDirs) {
    try {
      if (fs.existsSync(d)) {
        const left = fs.readdirSync(d);
        if (left.length === 0) {
          fs.rmdirSync(d);
          removedDirs.push(d);
        }
      }
    } catch (_) {}
  }

  return {
    ok: true,
    restoredCount,
    skippedCount,
    removedDirs
  };
}

/**
 * Расчёт следующего времени запуска (timestamp ms или null для завершённых/watch правил).
 */
function computeNextRunAt(rule, nowMs = Date.now()) {
  if (!rule || rule.enabled === false) return null;
  const tr = rule.trigger || {};
  const type = String(tr.type || "once");

  if (type === "folder_watch") return null;

  if (type === "once") {
    if (rule.completed) return null;
    const ts = Date.parse(tr.runAtIso || "");
    if (!Number.isFinite(ts)) return null;
    return ts;
  }

  if (type === "interval") {
    const mins = Math.max(1, Math.min(10080, Math.round(Number(tr.intervalMinutes) || 60)));
    const intervalMs = mins * 60 * 1000;
    const baseTs = Date.parse(rule.lastRunAt || rule.createdAt || "") || nowMs;
    let next = baseTs + intervalMs;
    if (next <= nowMs) {
      const steps = Math.floor((nowMs - baseTs) / intervalMs) + 1;
      next = baseTs + steps * intervalMs;
    }
    return next;
  }

  if (type === "daily" || type === "weekly") {
    const parsed = parseTimeHHMM(tr.time || "09:00");
    if (!parsed) return null;
    const allowedDays = type === "weekly" ? new Set(normalizeDays(tr.days)) : null;
    const nowDate = new Date(nowMs);
    const curKey = makeRunKey(nowDate);

    for (let addDays = 0; addDays <= 8; addDays++) {
      const cand = new Date(
        nowDate.getFullYear(),
        nowDate.getMonth(),
        nowDate.getDate() + addDays,
        parsed.hour,
        parsed.minute,
        0,
        0
      );
      if (allowedDays && !allowedDays.has(getIsoWeekday(cand))) continue;
      const candKey = makeRunKey(cand);
      if (candKey === rule.lastRunKey) continue;
      // Если это текущая минута (и ещё не выполнялось в эту минуту) или будущее время — подходит
      if (cand.getTime() >= nowMs || (candKey === curKey && rule.lastRunKey !== curKey)) {
        return cand.getTime();
      }
    }
    return null;
  }

  return null;
}

/**
 * Проверяет, должно ли правило сработать прямо сейчас (с учётом дедупликации lastRunKey и пропущенных once <= 24ч).
 */
function evaluateRuleDue(rule, nowMs = Date.now()) {
  if (!rule || rule.enabled === false) return { due: false };
  const tr = rule.trigger || {};
  const type = String(tr.type || "once");

  if (type === "folder_watch") return { due: false };

  if (type === "once") {
    if (rule.completed) return { due: false };
    const ts = Date.parse(tr.runAtIso || "");
    if (!Number.isFinite(ts)) return { due: false };
    if (nowMs < ts) return { due: false };
    const lagMs = nowMs - ts;
    if (lagMs > MISSED_ONCE_MAX_AGE_MS) {
      return { due: false, expired: true };
    }
    return {
      due: true,
      runKey: makeRunKey(new Date(ts)),
      missedNote: lagMs > 65000 ? `(пропущено в ${formatTimeHHMM(new Date(ts))})` : ""
    };
  }

  if (type === "interval") {
    const mins = Math.max(1, Math.min(10080, Math.round(Number(tr.intervalMinutes) || 60)));
    const intervalMs = mins * 60 * 1000;
    const baseTs = Date.parse(rule.lastRunAt || rule.createdAt || "") || nowMs;
    if ((nowMs - baseTs) >= intervalMs) {
      return { due: true, runKey: makeRunKey(new Date(nowMs)), missedNote: "" };
    }
    return { due: false };
  }

  if (type === "daily" || type === "weekly") {
    const parsed = parseTimeHHMM(tr.time || "09:00");
    if (!parsed) return { due: false };
    const nowDate = new Date(nowMs);
    if (type === "weekly") {
      const allowed = new Set(normalizeDays(tr.days));
      if (!allowed.has(getIsoWeekday(nowDate))) return { due: false };
    }
    const schedToday = new Date(
      nowDate.getFullYear(),
      nowDate.getMonth(),
      nowDate.getDate(),
      parsed.hour,
      parsed.minute,
      0,
      0
    );
    const schedKey = makeRunKey(schedToday);
    if (rule.lastRunKey === schedKey) return { due: false };
    const diffMs = nowMs - schedToday.getTime();
    // Срабатываем только в пределах 2-минутного окна от назначенной минуты (после долгого сна не сыпем пачкой)
    if (diffMs >= 0 && diffMs <= 120000) {
      return { due: true, runKey: schedKey, missedNote: "" };
    }
    return { due: false };
  }

  return { due: false };
}

function sanitizeRuleInput(raw = {}, existing = null, defaultPaths = {}) {
  const nowIso = new Date().toISOString();
  const kind = ["reminder", "folder_sort", "ai_briefing"].includes(raw.kind)
    ? raw.kind
    : (existing && existing.kind ? existing.kind : "reminder");

  const rawTrigger = (raw.trigger && typeof raw.trigger === "object") ? raw.trigger : {};
  const triggerTypeRaw = raw.triggerType || raw.trigger_type || rawTrigger.type || (existing && existing.trigger && existing.trigger.type) || (kind === "folder_sort" ? "daily" : (kind === "ai_briefing" ? "daily" : "once"));
  const allowedTriggers = kind === "folder_sort"
    ? ["once", "daily", "weekly", "interval", "folder_watch"]
    : (kind === "ai_briefing" ? ["once", "daily", "weekly"] : ["once", "daily", "weekly", "interval"]);
  const triggerType = allowedTriggers.includes(triggerTypeRaw) ? triggerTypeRaw : allowedTriggers[0];

  const trigger = { type: triggerType };
  if (triggerType === "once") {
    let runAtIso = raw.runAtIso || raw.run_at_iso || rawTrigger.runAtIso || (existing && existing.trigger && existing.trigger.runAtIso) || "";
    const delaySec = raw.delaySec !== undefined ? Number(raw.delaySec) : (raw.delay_sec !== undefined ? Number(raw.delay_sec) : NaN);
    const delayMin = raw.delayMinutes !== undefined ? Number(raw.delayMinutes) : (raw.delay_minutes !== undefined ? Number(raw.delay_minutes) : NaN);
    if (Number.isFinite(delaySec) && delaySec > 0) {
      runAtIso = new Date(Date.now() + Math.round(delaySec * 1000)).toISOString();
    } else if (Number.isFinite(delayMin) && delayMin > 0) {
      runAtIso = new Date(Date.now() + Math.round(delayMin * 60000)).toISOString();
    } else if (!runAtIso && (raw.time || rawTrigger.time)) {
      const p = parseTimeHHMM(raw.time || rawTrigger.time);
      if (p) {
        const now = new Date();
        const cand = new Date(now.getFullYear(), now.getMonth(), now.getDate(), p.hour, p.minute, 0, 0);
        if (cand.getTime() <= Date.now()) cand.setDate(cand.getDate() + 1);
        runAtIso = cand.toISOString();
      }
    }
    if (!runAtIso || !Number.isFinite(Date.parse(runAtIso))) {
      runAtIso = new Date(Date.now() + 10 * 60000).toISOString();
    }
    trigger.runAtIso = new Date(Date.parse(runAtIso)).toISOString();
  } else if (triggerType === "daily") {
    const p = parseTimeHHMM(raw.time || rawTrigger.time || (existing && existing.trigger && existing.trigger.time) || (kind === "folder_sort" ? "21:00" : "09:00"));
    trigger.time = p ? p.str : "09:00";
  } else if (triggerType === "weekly") {
    const p = parseTimeHHMM(raw.time || rawTrigger.time || (existing && existing.trigger && existing.trigger.time) || "09:00");
    trigger.time = p ? p.str : "09:00";
    trigger.days = normalizeDays(raw.days || rawTrigger.days || (existing && existing.trigger && existing.trigger.days));
  } else if (triggerType === "interval") {
    const mins = Number(raw.intervalMinutes !== undefined ? raw.intervalMinutes : (raw.interval_minutes !== undefined ? raw.interval_minutes : (rawTrigger.intervalMinutes !== undefined ? rawTrigger.intervalMinutes : (existing && existing.trigger && existing.trigger.intervalMinutes))));
    trigger.intervalMinutes = Number.isFinite(mins) ? Math.max(1, Math.min(10080, Math.round(mins))) : 60;
  }

  const prevCfg = (existing && existing.config && typeof existing.config === "object") ? existing.config : {};
  const rawCfg = (raw.config && typeof raw.config === "object") ? raw.config : {};
  const config = {};

  if (kind === "reminder") {
    config.message = String(raw.message !== undefined ? raw.message : (rawCfg.message !== undefined ? rawCfg.message : (prevCfg.message || ""))).trim().slice(0, 600);
    config.speak = Boolean(raw.speak !== undefined ? raw.speak : (rawCfg.speak !== undefined ? rawCfg.speak : (prevCfg.speak || false)));
  } else if (kind === "folder_sort") {
    const fallbackDl = defaultPaths.downloads || path.join(os.homedir(), "Downloads");
    config.folderPath = String(raw.folderPath || raw.folder_path || rawCfg.folderPath || prevCfg.folderPath || fallbackDl).trim();
    if (rawCfg.categories && typeof rawCfg.categories === "object") {
      config.categories = rawCfg.categories;
    } else if (prevCfg.categories && typeof prevCfg.categories === "object") {
      config.categories = prevCfg.categories;
    }
  } else if (kind === "ai_briefing") {
    config.city = String(raw.city !== undefined ? raw.city : (rawCfg.city !== undefined ? rawCfg.city : (prevCfg.city || ""))).trim().slice(0, 80);
    config.weather = raw.weather !== undefined ? Boolean(raw.weather) : (rawCfg.weather !== undefined ? Boolean(rawCfg.weather) : (prevCfg.weather !== undefined ? Boolean(prevCfg.weather) : true));
    config.rates = raw.rates !== undefined ? Boolean(raw.rates) : (rawCfg.rates !== undefined ? Boolean(rawCfg.rates) : (prevCfg.rates !== undefined ? Boolean(prevCfg.rates) : true));
    config.news = raw.news !== undefined ? Boolean(raw.news) : (rawCfg.news !== undefined ? Boolean(rawCfg.news) : (prevCfg.news !== undefined ? Boolean(prevCfg.news) : false));
    config.prompt = String(raw.prompt !== undefined ? raw.prompt : (rawCfg.prompt !== undefined ? rawCfg.prompt : (prevCfg.prompt || ""))).trim().slice(0, 800);
    config.speak = Boolean(raw.speak !== undefined ? raw.speak : (rawCfg.speak !== undefined ? rawCfg.speak : (prevCfg.speak || false)));
    const rawLim = raw.maxRubPerRun !== undefined ? raw.maxRubPerRun : (raw.max_rub_per_run !== undefined ? raw.max_rub_per_run : (rawCfg.maxRubPerRun !== undefined ? rawCfg.maxRubPerRun : prevCfg.maxRubPerRun));
    const limNum = Number(rawLim);
    config.maxRubPerRun = Number.isFinite(limNum) ? Math.max(0.05, Math.min(10, Math.round(limNum * 100) / 100)) : DEFAULT_MAX_RUB_PER_RUN;
  }

  const defaultName = kind === "reminder"
    ? (config.message ? config.message.slice(0, 48) : "Напоминание")
    : (kind === "folder_sort" ? `Разбор папки ${path.basename(config.folderPath || "Загрузки")}` : "Утренняя ИИ-сводка");

  const name = String(raw.name !== undefined ? raw.name : (existing && existing.name ? existing.name : defaultName)).trim().slice(0, 80) || defaultName;
  const enabled = raw.enabled !== undefined ? Boolean(raw.enabled) : (existing ? Boolean(existing.enabled) : true);
  // Если редактировали время/триггер у завершённого once-правила — сбрасываем completed
  const resetCompleted = triggerType === "once" && existing && existing.trigger && existing.trigger.runAtIso !== trigger.runAtIso;

  return {
    id: (existing && existing.id) || String(raw.id || "").trim() || generateId("auto"),
    kind,
    name,
    enabled,
    trigger,
    config,
    createdAt: (existing && existing.createdAt) || nowIso,
    updatedAt: nowIso,
    lastRunAt: (existing && existing.lastRunAt) || "",
    lastRunKey: (existing && existing.lastRunKey) || "",
    completed: resetCompleted ? false : Boolean(existing && existing.completed)
  };
}

async function fetchJsonWithTimeout(url, fetchFn, timeoutMs = SOURCE_TIMEOUT_MS, init = {}) {
  const ctrl = new AbortController();
  const tm = setTimeout(() => { try { ctrl.abort(); } catch (_) {} }, timeoutMs);
  try {
    const resp = await fetchFn(url, { ...init, signal: ctrl.signal });
    if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
    return await resp.json();
  } finally {
    clearTimeout(tm);
  }
}

async function fetchTextWithTimeout(url, fetchFn, timeoutMs = SOURCE_TIMEOUT_MS, init = {}) {
  const ctrl = new AbortController();
  const tm = setTimeout(() => { try { ctrl.abort(); } catch (_) {} }, timeoutMs);
  try {
    const resp = await fetchFn(url, { ...init, signal: ctrl.signal });
    if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
    return await resp.text();
  } finally {
    clearTimeout(tm);
  }
}

async function fetchBriefingWeather(city, fetchFn) {
  const cleanCity = String(city || "").trim();
  if (!cleanCity) return "";
  // 1) Open-Meteo geocoding + forecast
  try {
    const geo = await fetchJsonWithTimeout(
      `https://geocoding-api.open-meteo.com/v1/search?name=${encodeURIComponent(cleanCity)}&count=1&language=ru&format=json`,
      fetchFn,
      SOURCE_TIMEOUT_MS
    );
    const loc = geo && Array.isArray(geo.results) && geo.results[0];
    if (loc && typeof loc.latitude === "number" && typeof loc.longitude === "number") {
      const fc = await fetchJsonWithTimeout(
        `https://api.open-meteo.com/v1/forecast?latitude=${loc.latitude}&longitude=${loc.longitude}&current=temperature_2m,apparent_temperature,weather_code,wind_speed_10m&daily=temperature_2m_max,temperature_2m_min,precipitation_probability_max&timezone=auto&forecast_days=1`,
        fetchFn,
        SOURCE_TIMEOUT_MS
      );
      const cur = fc && fc.current;
      const daily = fc && fc.daily;
      if (cur && typeof cur.temperature_2m === "number") {
        const desc = WMO_WEATHER_RU[Number(cur.weather_code)] || "облачно";
        const tNow = Math.round(cur.temperature_2m);
        const tFeel = typeof cur.apparent_temperature === "number" ? Math.round(cur.apparent_temperature) : tNow;
        const wind = typeof cur.wind_speed_10m === "number" ? Math.round(cur.wind_speed_10m) : 0;
        const minT = daily && Array.isArray(daily.temperature_2m_min) ? Math.round(daily.temperature_2m_min[0]) : null;
        const maxT = daily && Array.isArray(daily.temperature_2m_max) ? Math.round(daily.temperature_2m_max[0]) : null;
        const rainP = daily && Array.isArray(daily.precipitation_probability_max) ? daily.precipitation_probability_max[0] : null;
        const rangeStr = (minT !== null && maxT !== null) ? `, днём ${minT > 0 ? "+" : ""}${minT}…${maxT > 0 ? "+" : ""}${maxT}°C` : "";
        const rainStr = (typeof rainP === "number" && rainP >= 20) ? `, осадки ${rainP}%` : "";
        return `${loc.name || cleanCity}: ${tNow > 0 ? "+" : ""}${tNow}°C (ощущается ${tFeel > 0 ? "+" : ""}${tFeel}°C), ${desc}, ветер ${wind} км/ч${rangeStr}${rainStr}.`;
      }
    }
  } catch (_) {}

  // 2) Фоллбэк wttr.in
  try {
    const wt = await fetchJsonWithTimeout(
      `https://wttr.in/${encodeURIComponent(cleanCity)}?format=j1&lang=ru`,
      fetchFn,
      SOURCE_TIMEOUT_MS,
      { headers: { "User-Agent": "VektorAI/5.4" } }
    );
    const cc = wt && Array.isArray(wt.current_condition) && wt.current_condition[0];
    if (cc) {
      const desc = (cc.lang_ru && cc.lang_ru[0] && cc.lang_ru[0].value) || (cc.weatherDesc && cc.weatherDesc[0] && cc.weatherDesc[0].value) || "";
      return `${cleanCity}: ${cc.temp_C}°C (ощущается ${cc.FeelsLikeC}°C)${desc ? `, ${desc}` : ""}, ветер ${cc.windspeedKmph || "?"} км/ч.`;
    }
  } catch (_) {}
  return "";
}

async function fetchBriefingRates(fetchFn) {
  try {
    const data = await fetchJsonWithTimeout("https://www.cbr-xml-daily.ru/daily_json.js", fetchFn, SOURCE_TIMEOUT_MS);
    const v = data && data.Valute;
    if (!v) return "";
    const fmt = (code) => {
      const item = v[code];
      if (!item || typeof item.Value !== "number") return "";
      const val = item.Value / (Number(item.Nominal) || 1);
      const prev = (typeof item.Previous === "number" ? item.Previous : item.Value) / (Number(item.Nominal) || 1);
      const diff = val - prev;
      const sign = diff > 0.005 ? "+" : "";
      return `${code} ${val.toFixed(2)} ₽ (${sign}${diff.toFixed(2)})`;
    };
    const parts = [fmt("USD"), fmt("EUR"), fmt("CNY")].filter(Boolean);
    return parts.length ? `ЦБ РФ: ${parts.join(" · ")}` : "";
  } catch (_) {
    return "";
  }
}

async function fetchBriefingNews(fetchFn, webSearchFn = null) {
  // 1) Сначала пробуем встроенный web_search, если передан
  if (typeof webSearchFn === "function") {
    try {
      const res = await Promise.race([
        webSearchFn("главные новости дня коротко"),
        new Promise((_, rej) => setTimeout(() => rej(new Error("timeout")), SOURCE_TIMEOUT_MS))
      ]);
      if (res && res.ok && Array.isArray(res.results) && res.results.length) {
        return res.results.slice(0, 5).map((r) => String(r.title || "").trim()).filter(Boolean);
      }
    } catch (_) {}
  }
  // 2) Безопасный RSS фоллбэк (6с таймаут)
  for (const rssUrl of ["https://lenta.ru/rss/top7", "https://ria.ru/export/rss2/archive/index.xml"]) {
    try {
      const xml = await fetchTextWithTimeout(rssUrl, fetchFn, SOURCE_TIMEOUT_MS, { headers: { "User-Agent": "VektorAI/5.4" } });
      const titles = [];
      const itemMatches = xml.matchAll(/<item\b[\s\S]*?<title>([\s\S]*?)<\/title>[\s\S]*?<\/item>/gi);
      for (const m of itemMatches) {
        const clean = String(m[1] || "")
          .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1")
          .replace(/<[^>]+>/g, "")
          .replace(/&quot;/g, '"')
          .replace(/&amp;/g, "&")
          .replace(/&lt;/g, "<")
          .replace(/&gt;/g, ">")
          .replace(/\s+/g, " ")
          .trim();
        if (clean && clean.length >= 12) titles.push(clean);
        if (titles.length >= 5) break;
      }
      if (titles.length) return titles;
    } catch (_) {}
  }
  return [];
}

function buildZeroRubBriefingFallback({ ruleName, weather, rates, news, customPrompt }) {
  const lines = [`### ${ruleName || "Сводка дня"}`];
  if (weather) lines.push(`**Погода:** ${weather}`);
  if (rates) lines.push(`**Курсы валют:** ${rates}`);
  if (Array.isArray(news) && news.length) {
    lines.push("**Главные новости:**\n" + news.map((t) => `- ${t}`).join("\n"));
  }
  if (!weather && !rates && (!news || !news.length)) {
    lines.push(customPrompt ? `Запланированная задача: ${customPrompt}\n_(Не удалось обратиться к ИИ — откройте в F8 для запуска.)_` : "Данные источников временно недоступны.");
  }
  return lines.join("\n\n");
}

function createAutomationsEngine(deps = {}) {
  const fetchFn = deps.fetchFn || global.fetch;
  const getConfig = typeof deps.getConfig === "function" ? deps.getConfig : () => ({});
  const getRouterBalance = typeof deps.getRouterBalance === "function" ? deps.getRouterBalance : () => null;
  const resolveFolderPath = typeof deps.resolveFolderPath === "function"
    ? deps.resolveFolderPath
    : (p) => String(p || "").trim();
  const getDefaultPaths = typeof deps.getDefaultPaths === "function"
    ? deps.getDefaultPaths
    : () => ({
        downloads: path.join(os.homedir(), "Downloads"),
        desktop: path.join(os.homedir(), "Desktop"),
        documents: path.join(os.homedir(), "Documents")
      });
  const isFullscreenAppActive = typeof deps.isFullscreenAppActive === "function" ? deps.isFullscreenAppActive : async () => false;
  const onDeliverToast = typeof deps.onDeliverToast === "function" ? deps.onDeliverToast : () => {};
  const onSpeakOnly = typeof deps.onSpeakOnly === "function" ? deps.onSpeakOnly : () => {};
  const onStateChanged = typeof deps.onStateChanged === "function" ? deps.onStateChanged : () => {};
  const onRecordSpend = typeof deps.onRecordSpend === "function" ? deps.onRecordSpend : () => {};
  const webSearchFn = typeof deps.webSearchFn === "function" ? deps.webSearchFn : null;
  const logError = typeof deps.logError === "function" ? deps.logError : () => {};
  const nowFn = typeof deps.nowFn === "function" ? deps.nowFn : () => Date.now();

  const storagePath = deps.storagePath || (() => {
    const base = process.env.LOCALAPPDATA || os.tmpdir();
    return path.join(base, "DeepSeekAssistant", "automations.json");
  })();

  let state = { version: 1, rules: [], history: [] };
  let loadedFromDisk = false;
  let tickTimer = null;
  let preciseOnceTimer = null;
  let isPaused = false;
  let started = false;
  let runningRuleIds = new Set();
  const watchers = new Map(); // ruleId -> { watcher, timer, folderPath }
  const deferredToasts = [];  // { payload, enqueuedAt }

  let writeChain = Promise.resolve();
  let dirtyPending = false;

  function loadFromDisk() {
    loadedFromDisk = true;
    try {
      if (!fs.existsSync(storagePath)) {
        state = { version: 1, rules: [], history: [] };
        return state;
      }
      const raw = fs.readFileSync(storagePath, "utf8");
      const parsed = JSON.parse(raw);
      const rules = Array.isArray(parsed && parsed.rules)
        ? parsed.rules.filter(Boolean).map((r) => sanitizeRuleInput(r, r, getDefaultPaths()))
        : [];
      const history = Array.isArray(parsed && parsed.history)
        ? parsed.history.filter(Boolean).slice(0, MAX_HISTORY_ENTRIES)
        : [];
      state = { version: 1, rules, history };
    } catch (err) {
      logError("automations:load", err);
      state = { version: 1, rules: [], history: [] };
    }
    return state;
  }

  function schedulePersist() {
    dirtyPending = true;
    const snapshot = JSON.stringify(state, null, 2);
    writeChain = writeChain.then(async () => {
      try {
        const dir = path.dirname(storagePath);
        await fs.promises.mkdir(dir, { recursive: true });
        const tmpPath = `${storagePath}.${process.pid}.${Date.now()}.tmp`;
        await fs.promises.writeFile(tmpPath, snapshot, "utf8");
        try {
          await fs.promises.rename(tmpPath, storagePath);
        } catch (_) {
          // Фоллбэк на Windows при редком EPERM/EEXIST
          await fs.promises.copyFile(tmpPath, storagePath);
          await fs.promises.unlink(tmpPath).catch(() => {});
        }
        dirtyPending = false;
      } catch (err) {
        logError("automations:save", err);
      }
    });
    return writeChain;
  }

  function flushSync() {
    if (!dirtyPending) return;
    try {
      const dir = path.dirname(storagePath);
      fs.mkdirSync(dir, { recursive: true });
      const tmpPath = `${storagePath}.sync.tmp`;
      fs.writeFileSync(tmpPath, JSON.stringify(state, null, 2), "utf8");
      try {
        fs.renameSync(tmpPath, storagePath);
      } catch (_) {
        fs.copyFileSync(tmpPath, storagePath);
        try { fs.unlinkSync(tmpPath); } catch (__) {}
      }
      dirtyPending = false;
    } catch (err) {
      logError("automations:flushSync", err);
    }
  }

  function pushHistory(rec) {
    state.history.unshift(rec);
    if (state.history.length > MAX_HISTORY_ENTRIES) {
      state.history.length = MAX_HISTORY_ENTRIES;
    }
  }

  function decorateRule(r) {
    const nextMs = computeNextRunAt(r, nowFn());
    return {
      ...r,
      nextRunAt: nextMs ? new Date(nextMs).toISOString() : ""
    };
  }

  function getSnapshot() {
    return {
      rules: state.rules.map(decorateRule),
      history: state.history.slice(0, MAX_HISTORY_ENTRIES),
      respectFullscreen: getConfig().automationsRespectFullscreen !== false
    };
  }

  function emitChanged() {
    schedulePersist();
    try { onStateChanged(getSnapshot()); } catch (_) {}
  }

  function closeAllWatchers() {
    for (const [, entry] of watchers.entries()) {
      if (entry.timer) clearTimeout(entry.timer);
      try { entry.watcher.close(); } catch (_) {}
    }
    watchers.clear();
  }

  function syncFolderWatchers() {
    if (!started || isPaused) {
      closeAllWatchers();
      return;
    }
    const desired = new Map();
    for (const r of state.rules) {
      if (r.enabled && r.kind === "folder_sort" && r.trigger && r.trigger.type === "folder_watch") {
        const resolved = resolveFolderPath(r.config && r.config.folderPath);
        const guard = isProtectedSortFolder(resolved);
        if (!guard.blocked && fs.existsSync(guard.resolved)) {
          desired.set(r.id, guard.resolved);
        }
      }
    }
    // Закрываем устаревшие или изменённые вотчеры
    for (const [id, entry] of watchers.entries()) {
      if (!desired.has(id) || desired.get(id) !== entry.folderPath) {
        if (entry.timer) clearTimeout(entry.timer);
        try { entry.watcher.close(); } catch (_) {}
        watchers.delete(id);
      }
    }
    // Создаём недостающие вотчеры
    for (const [id, folderPath] of desired.entries()) {
      if (watchers.has(id)) continue;
      try {
        const entry = { watcher: null, timer: null, folderPath };
        const w = fs.watch(folderPath, { persistent: false }, (_evType, fileName) => {
          if (isPaused) return;
          if (fileName && shouldSkipSortFile(String(fileName))) return;
          if (entry.timer) clearTimeout(entry.timer);
          entry.timer = setTimeout(() => {
            entry.timer = null;
            if (!isPaused) {
              executeRuleById(id, { source: "folder_watch", minAgeMs: WATCH_MIN_FILE_AGE_MS }).catch(() => {});
            }
          }, WATCH_DEBOUNCE_MS);
        });
        w.on("error", (err) => {
          logError("automations:watch", err);
          if (entry.timer) clearTimeout(entry.timer);
          try { w.close(); } catch (_) {}
          watchers.delete(id);
        });
        entry.watcher = w;
        watchers.set(id, entry);
      } catch (err) {
        logError("automations:watch:init", err);
      }
    }
  }

  function schedulePreciseOnceTimer() {
    if (preciseOnceTimer) {
      clearTimeout(preciseOnceTimer);
      preciseOnceTimer = null;
    }
    if (!started || isPaused) return;
    const now = nowFn();
    let soonestDelay = Infinity;
    for (const r of state.rules) {
      if (!r.enabled || r.completed || !r.trigger || r.trigger.type !== "once") continue;
      const ts = Date.parse(r.trigger.runAtIso || "");
      if (!Number.isFinite(ts)) continue;
      const delay = ts - now;
      if (delay > 0 && delay < 60000 && delay < soonestDelay) {
        soonestDelay = delay;
      }
    }
    if (Number.isFinite(soonestDelay) && soonestDelay < 60000) {
      preciseOnceTimer = setTimeout(() => {
        preciseOnceTimer = null;
        tick().catch(() => {});
      }, Math.max(50, soonestDelay + 40));
    }
  }

  async function deliverNotification(payload, { speak = false } = {}) {
    const respectFs = getConfig().automationsRespectFullscreen !== false;
    let fsActive = false;
    if (respectFs) {
      try { fsActive = Boolean(await isFullscreenAppActive()); } catch (_) { fsActive = false; }
    }
    if (fsActive) {
      // Не перекрываем полноэкранную игру: озвучиваем в наушники (если включено) и откладываем визуальный тост (макс 4 ч)
      if (speak && payload.speakText) {
        try { onSpeakOnly(payload.speakText); } catch (_) {}
      }
      deferredToasts.push({
        payload: { ...payload, speak: false },
        enqueuedAt: nowFn()
      });
      if (deferredToasts.length > 20) deferredToasts.shift();
      return { delivered: "deferred_fullscreen" };
    }
    try { onDeliverToast({ ...payload, speak: Boolean(speak) }); } catch (_) {}
    return { delivered: "toast" };
  }

  async function flushDeferredToastsIfReady() {
    if (!deferredToasts.length) return;
    const now = nowFn();
    // Чистим протухшие (> 4 ч)
    for (let i = deferredToasts.length - 1; i >= 0; i--) {
      if ((now - deferredToasts[i].enqueuedAt) > DEFERRED_TOAST_MAX_AGE_MS) {
        deferredToasts.splice(i, 1);
      }
    }
    if (!deferredToasts.length) return;
    const respectFs = getConfig().automationsRespectFullscreen !== false;
    if (respectFs) {
      let fsActive = false;
      try { fsActive = Boolean(await isFullscreenAppActive()); } catch (_) {}
      if (fsActive) return;
    }
    while (deferredToasts.length) {
      const item = deferredToasts.shift();
      try { onDeliverToast(item.payload); } catch (_) {}
    }
  }

  async function runAiBriefingRule(rule) {
    const cfg = getConfig();
    const rc = rule.config || {};
    const profileCity = cfg.userProfile && cfg.userProfile.city ? String(cfg.userProfile.city).trim() : "";
    const city = rc.city || profileCity || "Москва";

    const [weather, rates, news] = await Promise.all([
      rc.weather ? fetchBriefingWeather(city, fetchFn) : Promise.resolve(""),
      rc.rates ? fetchBriefingRates(fetchFn) : Promise.resolve(""),
      rc.news ? fetchBriefingNews(fetchFn, webSearchFn) : Promise.resolve([])
    ]);

    const fallbackMd = buildZeroRubBriefingFallback({
      ruleName: rule.name,
      weather,
      rates,
      news,
      customPrompt: rc.prompt
    });

    const apiKey = String(cfg.deepseekApiKey || "").trim();
    const apiUrl = String(cfg.deepseekApiUrl || "https://routerai.ru/api/v1/chat/completions").trim();
    const maxRub = Number(rc.maxRubPerRun) || DEFAULT_MAX_RUB_PER_RUN;
    const curBal = getRouterBalance();

    if (!apiKey || !ruGateways.isKnownRuGatewayUrl(apiUrl) || (typeof curBal === "number" && curBal < 0.05)) {
      return { ok: true, markdown: fallbackMd, costRub: 0, usedAi: false, modelUsed: "0 ₽" };
    }

    const facts = [];
    if (weather) facts.push(`Погода: ${weather}`);
    if (rates) facts.push(`Курсы: ${rates}`);
    if (Array.isArray(news) && news.length) facts.push(`Заголовки новостей:\n- ${news.join("\n- ")}`);
    const userLines = [
      `Составь краткую, живую и полезную утреннюю/периодическую сводку на русском языке (формат Markdown, до 180 слов, без воды).`,
      facts.length ? `Свежие данные на сегодня (${new Date().toLocaleDateString("ru-RU")}):\n${facts.join("\n")}` : "",
      rc.prompt ? `Дополнительное пожелание пользователя: ${rc.prompt}` : ""
    ].filter(Boolean).join("\n\n");

    let model = DEFAULT_BRIEFING_MODEL;
    if (typeof cfg.agentModel === "string" && cfg.agentModel.startsWith("routerai:")) {
      // Экономим бюджет: используем быструю флэш-модель по умолчанию, если пользователь не задал кастомную
      model = DEFAULT_BRIEFING_MODEL;
    }

    const reqBody = {
      model,
      stream: false,
      max_tokens: 900,
      temperature: 0.35,
      reasoning: { enabled: false },
      messages: [
        { role: "system", content: "Ты — Vektor AI. Делаешь компактные, точные и приятные сводки на русском языке по предоставленным данным. Не выдумывай факты и цифры, которых нет в данных." },
        { role: "user", content: userLines }
      ]
    };

    try {
      const ctrl = new AbortController();
      const tm = setTimeout(() => { try { ctrl.abort(); } catch (_) {} }, 22000);
      let resp;
      try {
        resp = await fetchFn(apiUrl, {
          method: "POST",
          signal: ctrl.signal,
          headers: { "Content-Type": "application/json", Authorization: `Bearer ${apiKey}` },
          body: JSON.stringify(reqBody)
        });
        if (!resp.ok && resp.status === 400) {
          delete reqBody.reasoning;
          resp = await fetchFn(apiUrl, {
            method: "POST",
            signal: ctrl.signal,
            headers: { "Content-Type": "application/json", Authorization: `Bearer ${apiKey}` },
            body: JSON.stringify(reqBody)
          });
        }
      } finally {
        clearTimeout(tm);
      }

      if (!resp || !resp.ok) {
        return { ok: true, markdown: fallbackMd, costRub: 0, usedAi: false, modelUsed: "0 ₽" };
      }
      const data = await resp.json();
      const content = String(data?.choices?.[0]?.message?.content || "").trim();
      const rawCost = Number(data?.usage?.cost || 0);
      const costRub = (Number.isFinite(rawCost) && rawCost > 0) ? Math.min(rawCost, maxRub * 4) : 0;
      if (costRub > 0) {
        try { onRecordSpend({ costRub, ruleName: rule.name, model }); } catch (_) {}
      }
      if (!content) {
        return { ok: true, markdown: fallbackMd, costRub, usedAi: false, modelUsed: model };
      }
      return { ok: true, markdown: content, costRub, usedAi: true, modelUsed: model };
    } catch (err) {
      logError("automations:ai_briefing", err);
      return { ok: true, markdown: fallbackMd, costRub: 0, usedAi: false, modelUsed: "0 ₽" };
    }
  }

  async function executeRuleById(ruleId, opts = {}) {
    const rule = state.rules.find((r) => r.id === ruleId);
    if (!rule) return { ok: false, error: "Правило автоматизации не найдено." };
    if (runningRuleIds.has(rule.id)) return { ok: false, error: "Правило уже выполняется." };

    runningRuleIds.add(rule.id);
    const runAtIso = new Date(nowFn()).toISOString();
    const runId = generateId("run");
    const missedNote = String(opts.missedNote || "").trim();
    const source = String(opts.source || "manual");

    try {
      if (rule.kind === "reminder") {
        const bodyText = (rule.config && rule.config.message) || rule.name || "Напоминание";
        const title = missedNote ? `${rule.name} ${missedNote}` : rule.name;
        const delivery = await deliverNotification(
          {
            toastId: runId,
            ruleId: rule.id,
            kind: "reminder",
            title,
            body: bodyText,
            speakText: bodyText,
            costRub: 0,
            createdAt: runAtIso
          },
          { speak: Boolean(rule.config && rule.config.speak) }
        );
        rule.lastRunAt = runAtIso;
        if (opts.runKey) rule.lastRunKey = opts.runKey;
        if (rule.trigger && rule.trigger.type === "once" && source !== "manual_keep") {
          rule.completed = true;
          rule.enabled = false;
        }
        pushHistory({
          id: runId,
          ruleId: rule.id,
          ruleName: rule.name,
          kind: "reminder",
          at: runAtIso,
          status: "ok",
          summary: `${bodyText.slice(0, 120)}${missedNote ? ` ${missedNote}` : ""}`,
          costRub: 0,
          delivery: delivery.delivered
        });
        emitChanged();
        schedulePreciseOnceTimer();
        return { ok: true, runId, kind: "reminder", summary: bodyText, costRub: 0 };
      }

      if (rule.kind === "folder_sort") {
        const folderPath = resolveFolderPath((rule.config && rule.config.folderPath) || getDefaultPaths().downloads);
        const minAgeMs = source === "folder_watch" ? (Number(opts.minAgeMs) || WATCH_MIN_FILE_AGE_MS) : 0;
        const sortRes = runFolderSortSync(folderPath, {
          dryRun: false,
          minAgeMs,
          categories: rule.config && rule.config.categories,
          nowMs: nowFn()
        });
        rule.lastRunAt = runAtIso;
        if (opts.runKey) rule.lastRunKey = opts.runKey;
        if (rule.trigger && rule.trigger.type === "once" && source !== "manual_keep") {
          rule.completed = true;
          rule.enabled = false;
        }
        if (!sortRes.ok) {
          pushHistory({
            id: runId,
            ruleId: rule.id,
            ruleName: rule.name,
            kind: "folder_sort",
            at: runAtIso,
            status: "error",
            summary: sortRes.error || "Ошибка разбора папки",
            costRub: 0
          });
          emitChanged();
          return { ok: false, error: sortRes.error };
        }
        // В режиме folder_watch не спамим историей/тостами если не нашлось подходящих файлов
        if (source === "folder_watch" && sortRes.totalFiles === 0) {
          return { ok: true, runId, kind: "folder_sort", totalFiles: 0, moves: [], costRub: 0 };
        }
        const catBreakdown = Object.entries(sortRes.byCategory).map(([k, v]) => `${k}: ${v}`).join(", ");
        const summary = sortRes.totalFiles > 0
          ? `Разобрано файлов: ${sortRes.totalFiles} (${catBreakdown})`
          : "Папка уже в порядке — новых файлов для переноса нет.";
        pushHistory({
          id: runId,
          ruleId: rule.id,
          ruleName: rule.name,
          kind: "folder_sort",
          at: runAtIso,
          status: "ok",
          summary,
          costRub: 0,
          folderPath: sortRes.folderPath,
          moves: sortRes.moves,
          rolledBack: false
        });
        if (sortRes.totalFiles > 0 || source === "manual") {
          await deliverNotification({
            toastId: runId,
            ruleId: rule.id,
            runId,
            kind: "folder_sort",
            title: rule.name,
            body: summary,
            canRollback: sortRes.moves.length > 0,
            costRub: 0,
            createdAt: runAtIso
          });
        }
        emitChanged();
        return { ok: true, runId, kind: "folder_sort", summary, totalFiles: sortRes.totalFiles, byCategory: sortRes.byCategory, moves: sortRes.moves, costRub: 0 };
      }

      if (rule.kind === "ai_briefing") {
        const br = await runAiBriefingRule(rule);
        rule.lastRunAt = runAtIso;
        if (opts.runKey) rule.lastRunKey = opts.runKey;
        if (rule.trigger && rule.trigger.type === "once" && source !== "manual_keep") {
          rule.completed = true;
          rule.enabled = false;
        }
        const plainPreview = br.markdown
          .replace(/^#+\s*/gm, "")
          .replace(/\*\*/g, "")
          .replace(/\n{2,}/g, "\n")
          .trim();
        const summary = plainPreview.slice(0, 140) + (plainPreview.length > 140 ? "…" : "");
        pushHistory({
          id: runId,
          ruleId: rule.id,
          ruleName: rule.name,
          kind: "ai_briefing",
          at: runAtIso,
          status: "ok",
          summary,
          markdown: br.markdown,
          costRub: br.costRub || 0,
          usedAi: Boolean(br.usedAi)
        });
        await deliverNotification(
          {
            toastId: runId,
            ruleId: rule.id,
            runId,
            kind: "ai_briefing",
            title: rule.name,
            body: plainPreview.slice(0, 320),
            markdown: br.markdown,
            speakText: plainPreview.slice(0, 700),
            costRub: br.costRub || 0,
            createdAt: runAtIso
          },
          { speak: Boolean(rule.config && rule.config.speak) }
        );
        emitChanged();
        schedulePreciseOnceTimer();
        return { ok: true, runId, kind: "ai_briefing", summary, markdown: br.markdown, costRub: br.costRub || 0 };
      }

      return { ok: false, error: `Неизвестный тип правила: ${rule.kind}` };
    } finally {
      runningRuleIds.delete(rule.id);
    }
  }

  async function tick() {
    if (!started || isPaused) return;
    await flushDeferredToastsIfReady();
    const now = nowFn();
    let expiredChanged = false;
    const dueList = [];

    for (const r of state.rules) {
      const ev = evaluateRuleDue(r, now);
      if (ev.expired) {
        r.completed = true;
        r.enabled = false;
        expiredChanged = true;
      } else if (ev.due) {
        dueList.push({ ruleId: r.id, runKey: ev.runKey, missedNote: ev.missedNote });
      }
    }
    if (expiredChanged) emitChanged();

    for (const item of dueList) {
      await executeRuleById(item.ruleId, {
        source: "schedule",
        runKey: item.runKey,
        missedNote: item.missedNote
      });
    }
    schedulePreciseOnceTimer();
  }

  function start() {
    if (!loadedFromDisk) loadFromDisk();
    started = true;
    isPaused = false;
    if (tickTimer) clearInterval(tickTimer);
    tickTimer = setInterval(() => { tick().catch(() => {}); }, TICK_INTERVAL_MS);
    syncFolderWatchers();
    schedulePreciseOnceTimer();
    // Мягкий стартовый прогон через 2.5с (для пропущенных once-напоминаний <= 24ч)
    setTimeout(() => { if (started && !isPaused) tick().catch(() => {}); }, 2500);
  }

  function pause() {
    isPaused = true;
    if (preciseOnceTimer) { clearTimeout(preciseOnceTimer); preciseOnceTimer = null; }
    closeAllWatchers();
  }

  function resume() {
    if (!started) return;
    isPaused = false;
    syncFolderWatchers();
    schedulePreciseOnceTimer();
    setTimeout(() => { if (started && !isPaused) tick().catch(() => {}); }, 1200);
  }

  function stop() {
    started = false;
    isPaused = true;
    if (tickTimer) { clearInterval(tickTimer); tickTimer = null; }
    if (preciseOnceTimer) { clearTimeout(preciseOnceTimer); preciseOnceTimer = null; }
    closeAllWatchers();
    flushSync();
  }

  function listRules() {
    return state.rules.map(decorateRule);
  }

  function createRule(raw) {
    const rule = sanitizeRuleInput(raw, null, getDefaultPaths());
    if (rule.kind === "folder_sort") {
      const resolved = resolveFolderPath(rule.config.folderPath);
      const guard = isProtectedSortFolder(resolved);
      if (guard.blocked) return { ok: false, error: guard.reason };
      rule.config.folderPath = guard.resolved;
    }
    state.rules.unshift(rule);
    emitChanged();
    syncFolderWatchers();
    schedulePreciseOnceTimer();
    return { ok: true, rule: decorateRule(rule) };
  }

  function updateRule(id, patch = {}) {
    const idx = state.rules.findIndex((r) => r.id === id);
    if (idx < 0) return { ok: false, error: "Правило не найдено." };
    const updated = sanitizeRuleInput({ ...patch, id }, state.rules[idx], getDefaultPaths());
    if (updated.kind === "folder_sort") {
      const resolved = resolveFolderPath(updated.config.folderPath);
      const guard = isProtectedSortFolder(resolved);
      if (guard.blocked) return { ok: false, error: guard.reason };
      updated.config.folderPath = guard.resolved;
    }
    state.rules[idx] = updated;
    emitChanged();
    syncFolderWatchers();
    schedulePreciseOnceTimer();
    return { ok: true, rule: decorateRule(updated) };
  }

  function toggleRule(id, forceEnabled) {
    const r = state.rules.find((x) => x.id === id);
    if (!r) return { ok: false, error: "Правило не найдено." };
    const nextEn = typeof forceEnabled === "boolean" ? forceEnabled : !r.enabled;
    r.enabled = nextEn;
    if (nextEn && r.trigger && r.trigger.type === "once" && r.completed) {
      // Если пользователь повторно включает завершённое разовое правило, ставим через 10 мин от сейчас
      const ts = Date.parse(r.trigger.runAtIso || "");
      if (!Number.isFinite(ts) || ts <= nowFn()) {
        r.trigger.runAtIso = new Date(nowFn() + 10 * 60000).toISOString();
      }
      r.completed = false;
    }
    r.updatedAt = new Date(nowFn()).toISOString();
    emitChanged();
    syncFolderWatchers();
    schedulePreciseOnceTimer();
    return { ok: true, rule: decorateRule(r) };
  }

  function deleteRule(id) {
    const idx = state.rules.findIndex((x) => x.id === id);
    if (idx < 0) return { ok: false, error: "Правило не найдено." };
    const [removed] = state.rules.splice(idx, 1);
    emitChanged();
    syncFolderWatchers();
    schedulePreciseOnceTimer();
    return { ok: true, deletedId: removed.id };
  }

  function previewFolderSort(folderPathOrRuleId) {
    let targetPath = String(folderPathOrRuleId || "").trim();
    let cats = null;
    const byId = state.rules.find((r) => r.id === targetPath && r.kind === "folder_sort");
    if (byId) {
      targetPath = byId.config.folderPath;
      cats = byId.config.categories || null;
    }
    const resolved = resolveFolderPath(targetPath || getDefaultPaths().downloads);
    return runFolderSortSync(resolved, { dryRun: true, categories: cats, nowMs: nowFn() });
  }

  function rollbackSortRun(runId) {
    let rec = null;
    if (runId) {
      rec = state.history.find((h) => h.id === runId && h.kind === "folder_sort");
    } else {
      rec = state.history.find((h) => h.kind === "folder_sort" && !h.rolledBack && Array.isArray(h.moves) && h.moves.length > 0);
    }
    if (!rec) return { ok: false, error: "Запись сортировки для отката не найдена." };
    if (rec.rolledBack) return { ok: false, error: "Эта сортировка уже была отменена." };
    const res = rollbackFolderMovesSync(rec.moves || []);
    if (!res.ok) return res;
    rec.rolledBack = true;
    rec.rolledBackAt = new Date(nowFn()).toISOString();
    emitChanged();
    return { ok: true, runId: rec.id, ...res };
  }

  function snoozeToast({ title = "Напоминание", body = "", minutes = 10, speak = false } = {}) {
    const mins = Math.max(1, Math.min(1440, Math.round(Number(minutes) || 10)));
    const cleanBody = String(body || title || "Напоминание").trim();
    const cleanTitle = String(title || cleanBody).replace(/\s*\(пропущено в \d{2}:\d{2}\)\s*$/i, "").trim().slice(0, 64) || "Напоминание";
    return createRule({
      kind: "reminder",
      name: `${cleanTitle} (+${mins} мин)`,
      enabled: true,
      triggerType: "once",
      delayMinutes: mins,
      message: cleanBody,
      speak: Boolean(speak)
    });
  }

  // Адаптер для 0 ₽ скриптов (local-scripts.js): быстрые таймеры и напоминания без потери при рестарте
  function listActiveReminders() {
    const now = nowFn();
    return state.rules
      .filter((r) => r.kind === "reminder" && r.enabled && !r.completed)
      .map((r) => {
        const nextMs = computeNextRunAt(r, now);
        return {
          id: r.id,
          name: r.name,
          message: (r.config && r.config.message) || r.name,
          triggerType: r.trigger && r.trigger.type,
          nextRunMs: nextMs,
          nextRunAt: nextMs ? new Date(nextMs).toISOString() : ""
        };
      })
      .sort((a, b) => (a.nextRunMs || Infinity) - (b.nextRunMs || Infinity));
  }

  function cancelAllActiveReminders() {
    let count = 0;
    for (let i = state.rules.length - 1; i >= 0; i--) {
      const r = state.rules[i];
      if (r.kind === "reminder" && r.enabled && !r.completed && r.trigger && r.trigger.type === "once") {
        state.rules.splice(i, 1);
        count++;
      }
    }
    if (count > 0) {
      emitChanged();
      schedulePreciseOnceTimer();
    }
    return count;
  }

  // Загружаем сохранённые правила сразу при создании экземпляра, чтобы ни один вызов до start() не увидел пустой стейт
  loadFromDisk();

  return {
    storagePath,
    loadFromDisk,
    start,
    pause,
    resume,
    stop,
    tick,
    flushSync,
    getSnapshot,
    listRules,
    createRule,
    updateRule,
    toggleRule,
    deleteRule,
    executeRuleById,
    previewFolderSort,
    rollbackSortRun,
    snoozeToast,
    listActiveReminders,
    cancelAllActiveReminders
  };
}

module.exports = {
  DEFAULT_SORT_CATEGORIES,
  DEFAULT_BRIEFING_MODEL,
  DEFAULT_MAX_RUB_PER_RUN,
  MAX_HISTORY_ENTRIES,
  makeRunKey,
  parseTimeHHMM,
  normalizeDays,
  isProtectedSortFolder,
  shouldSkipSortFile,
  resolveCategoryForFile,
  runFolderSortSync,
  rollbackFolderMovesSync,
  computeNextRunAt,
  evaluateRuleDue,
  sanitizeRuleInput,
  createAutomationsEngine
};
