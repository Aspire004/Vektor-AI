"use strict";

// helpers/quick-file-index.js — Быстрый локальный индексатор файлов ПК для Ctrl+K (0 внешних зависимостей)
// Индексирует до 3000 файлов (глубина <= 3, бюджет ~1000мс) из Desktop, Documents, Downloads + workspaceDir.
// Кэширует индекс в памяти на 60 секунд с привязкой к нормализованной workspaceDir.

const fs = require("fs");
const path = require("path");
const os = require("os");

const SKIP_DIR_NAMES = new Set([
  "node_modules",
  ".git",
  ".venv",
  "venv",
  "__pycache__",
  "dist",
  "build",
  "target",
  "obj",
  "bin",
  ".cache",
  "appdata",
  "$recycle.bin",
  "system volume information"
]);

const CACHE_TTL_MS = 60 * 1000;
const indexCache = new Map();

function normalizeDirPath(p) {
  const raw = String(p || "").trim();
  if (!raw) return "";
  try {
    return path.resolve(raw).replace(/[\\/]+$/, "");
  } catch (_) {
    return raw.replace(/[\\/]+$/, "");
  }
}

function normalizeWorkspaceKey(workspaceDir, customRoots = null) {
  if (Array.isArray(customRoots) && customRoots.length) {
    return "custom:" + customRoots
      .map((r) => (typeof r === "string" ? normalizeDirPath(r) : normalizeDirPath(r && r.dir)).toLowerCase())
      .filter(Boolean)
      .sort()
      .join("|");
  }
  return "ws:" + normalizeDirPath(workspaceDir).toLowerCase();
}

function formatFileSize(bytes) {
  const b = Math.max(0, Number(bytes) || 0);
  if (b < 1024) return `${b} Б`;
  if (b < 1024 * 1024) return `${(b / 1024).toFixed(b < 10 * 1024 ? 1 : 0)} КБ`;
  if (b < 1024 * 1024 * 1024) return `${(b / (1024 * 1024)).toFixed(1)} МБ`;
  return `${(b / (1024 * 1024 * 1024)).toFixed(2)} ГБ`;
}

function getDefaultRoots(workspaceDir = "") {
  const home = os.homedir();
  const candidates = [];
  const wsNorm = normalizeDirPath(workspaceDir);
  if (wsNorm) {
    const base = path.basename(wsNorm) || "Папка чата";
    candidates.push({ dir: wsNorm, label: base, isWorkspace: true });
  }
  if (home) {
    candidates.push({ dir: normalizeDirPath(path.join(home, "Desktop")), label: "Рабочий стол", isWorkspace: false });
    candidates.push({ dir: normalizeDirPath(path.join(home, "Documents")), label: "Документы", isWorkspace: false });
    candidates.push({ dir: normalizeDirPath(path.join(home, "Downloads")), label: "Загрузки", isWorkspace: false });
  }
  const seen = new Set();
  const unique = [];
  for (const c of candidates) {
    if (!c.dir) continue;
    const key = c.dir.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    unique.push(c);
  }
  return unique;
}

function normalizeCustomRoots(roots, workspaceDir = "") {
  if (!Array.isArray(roots) || !roots.length) return getDefaultRoots(workspaceDir);
  const seen = new Set();
  const out = [];
  for (const r of roots) {
    const dir = normalizeDirPath(typeof r === "string" ? r : (r && r.dir));
    if (!dir) continue;
    const key = dir.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({
      dir,
      label: (typeof r === "object" && r && r.label) ? String(r.label) : (path.basename(dir) || dir),
      isWorkspace: Boolean(typeof r === "object" && r && r.isWorkspace)
    });
  }
  return out;
}

function shouldSkipDirName(name) {
  const n = String(name || "");
  if (!n) return true;
  if (n.startsWith(".")) return true;
  return SKIP_DIR_NAMES.has(n.toLowerCase());
}

async function buildFileIndex({
  workspaceDir = "",
  roots = null,
  maxFiles = 3000,
  maxDepth = 3,
  timeBudgetMs = 1000
} = {}) {
  const startedAt = Date.now();
  const rootSpecs = normalizeCustomRoots(roots, workspaceDir);
  const items = [];
  const seenFiles = new Set();
  const seenDirs = new Set();
  const queue = [];

  for (const r of rootSpecs) {
    try {
      const lst = await fs.promises.lstat(r.dir);
      if (!lst.isDirectory() || lst.isSymbolicLink()) continue;
      const key = r.dir.toLowerCase();
      if (seenDirs.has(key)) continue;
      seenDirs.add(key);
      queue.push({ dir: r.dir, rootDir: r.dir, folderLabel: r.label, isWorkspace: Boolean(r.isWorkspace), depth: 0 });
    } catch (_) {
      // EACCES / EPERM / ENOENT — тихо пропускаем
    }
  }

  let qIdx = 0;
  while (qIdx < queue.length && items.length < maxFiles) {
    if ((Date.now() - startedAt) >= timeBudgetMs) break;
    const cur = queue[qIdx++];
    let entries;
    try {
      entries = await fs.promises.readdir(cur.dir, { withFileTypes: true });
    } catch (_) {
      continue;
    }

    for (let i = 0; i < entries.length; i++) {
      if (items.length >= maxFiles) break;
      if ((i & 31) === 31 && (Date.now() - startedAt) >= timeBudgetMs) break;
      const de = entries[i];
      if (!de || !de.name) continue;
      if (de.isSymbolicLink()) continue;

      const fullPath = path.join(cur.dir, de.name);
      if (de.isDirectory()) {
        if (cur.depth >= maxDepth) continue;
        if (shouldSkipDirName(de.name)) continue;
        const dKey = fullPath.toLowerCase();
        if (seenDirs.has(dKey)) continue;
        seenDirs.add(dKey);
        queue.push({
          dir: fullPath,
          rootDir: cur.rootDir,
          folderLabel: cur.folderLabel,
          isWorkspace: cur.isWorkspace,
          depth: cur.depth + 1
        });
        continue;
      }

      if (!de.isFile()) continue;
      const fKey = fullPath.toLowerCase();
      if (seenFiles.has(fKey)) continue;
      seenFiles.add(fKey);

      let size = 0;
      let mtimeMs = 0;
      try {
        const st = await fs.promises.stat(fullPath);
        if (!st.isFile()) continue;
        size = Number(st.size) || 0;
        mtimeMs = Number(st.mtimeMs) || 0;
      } catch (_) {
        continue;
      }

      const rel = path.relative(cur.rootDir, fullPath).replace(/\\/g, "/");
      const ext = path.extname(de.name).toLowerCase();
      items.push({
        name: de.name,
        path: fullPath,
        rel,
        folderLabel: cur.folderLabel,
        ext,
        size,
        mtimeMs,
        _isWs: cur.isWorkspace,
        _nameLow: de.name.toLowerCase(),
        _stemLow: (ext ? de.name.slice(0, -ext.length) : de.name).toLowerCase(),
        _pathLow: `${cur.folderLabel}/${rel}`.toLowerCase()
      });
    }
  }

  return {
    items,
    builtAt: Date.now(),
    elapsedMs: Date.now() - startedAt
  };
}

async function getOrBuildIndex(opts = {}) {
  const key = normalizeWorkspaceKey(opts.workspaceDir, opts.roots);
  const now = Date.now();
  const cached = indexCache.get(key);
  if (!opts.forceRefresh && cached && (now - cached.builtAt) < CACHE_TTL_MS) {
    return { ...cached, fromCache: true };
  }
  const built = await buildFileIndex(opts);
  indexCache.set(key, built);
  // Храним не более 6 записей кэша на разные workspaceDir
  if (indexCache.size > 6) {
    const oldestKey = indexCache.keys().next().value;
    indexCache.delete(oldestKey);
  }
  return { ...built, fromCache: false };
}

function scoreFileEntry(entry, fullQueryLow, tokens) {
  const n = entry._nameLow;
  const stem = entry._stemLow;
  const p = entry._pathLow;

  // Все слова запроса должны встречаться хотя бы в имени или пути
  for (let i = 0; i < tokens.length; i++) {
    const tk = tokens[i];
    if (!n.includes(tk) && !p.includes(tk)) return -1;
  }

  let score = 0;
  if (n === fullQueryLow || stem === fullQueryLow) {
    score = 1000;
  } else if (n.startsWith(fullQueryLow)) {
    score = 720;
  } else if (n.includes(fullQueryLow)) {
    score = 520;
  } else if (tokens.every((tk) => n.includes(tk))) {
    score = 420 + (n.startsWith(tokens[0]) ? 80 : 0);
  } else {
    // Совпадение по пути / комбинации папка + имя
    const nameHits = tokens.filter((tk) => n.includes(tk)).length;
    score = 160 + nameHits * 55;
  }

  if (entry._isWs) score += 25;
  // Небольшой бонус за более короткий относительный путь при равном совпадении
  score -= Math.min(30, Math.floor((entry.rel || "").length / 12));
  return score;
}

async function searchLocalFiles(query, {
  workspaceDir = "",
  limit = 12,
  roots = null,
  maxFiles = 3000,
  maxDepth = 3,
  timeBudgetMs = 1000,
  forceRefresh = false
} = {}) {
  const rawQ = String(query || "").trim();
  if (!rawQ) {
    return { ok: true, items: [], indexedCount: 0, elapsedMs: 0, fromCache: true };
  }
  const qLow = rawQ.toLowerCase();
  const tokens = qLow.split(/\s+/).filter(Boolean);
  if (!tokens.length) {
    return { ok: true, items: [], indexedCount: 0, elapsedMs: 0, fromCache: true };
  }

  const maxRes = Math.max(1, Math.min(50, Number(limit) || 12));
  const idx = await getOrBuildIndex({ workspaceDir, roots, maxFiles, maxDepth, timeBudgetMs, forceRefresh });
  const scored = [];
  for (let i = 0; i < idx.items.length; i++) {
    const entry = idx.items[i];
    const sc = scoreFileEntry(entry, qLow, tokens);
    if (sc >= 0) {
      scored.push({ entry, sc });
    }
  }

  scored.sort((a, b) => (b.sc - a.sc) || ((b.entry.mtimeMs || 0) - (a.entry.mtimeMs || 0)) || a.entry.name.localeCompare(b.entry.name, "ru"));

  const out = scored.slice(0, maxRes).map(({ entry }) => ({
    name: entry.name,
    path: entry.path,
    rel: entry.rel,
    folderLabel: entry.folderLabel,
    ext: entry.ext,
    size: entry.size,
    sizeText: formatFileSize(entry.size),
    mtimeMs: entry.mtimeMs
  }));

  return {
    ok: true,
    items: out,
    indexedCount: idx.items.length,
    elapsedMs: idx.elapsedMs,
    fromCache: Boolean(idx.fromCache)
  };
}

function clearFileIndexCache() {
  indexCache.clear();
}

module.exports = {
  SKIP_DIR_NAMES,
  CACHE_TTL_MS,
  normalizeWorkspaceKey,
  formatFileSize,
  getDefaultRoots,
  buildFileIndex,
  searchLocalFiles,
  clearFileIndexCache
};
