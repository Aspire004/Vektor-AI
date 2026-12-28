"use strict";

// helpers/clipboard-store.js — Кодирование, лимиты, автоочистка и уборка «сирот» для Истории буфера обмена (Alt+V)
// 0 внешних зависимостей. Поддерживает любые разрешения скриншотов (1080p / 2K / 4K / мультимонитор)
// без тихого отбрасывания по размеру PNG, автоочистку по сроку (7 дней) и лимиту, и очистку осиротевших файлов.

const fs = require("fs");
const path = require("path");

const CLIPBOARD_MAX_ITEMS = 80;
const CLIPBOARD_MAX_UNPINNED_IMAGES = 20;
const CLIPBOARD_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000; // 7 дней для незакреплённых записей
const CLIPBOARD_PNG_MAX_BYTES = 1800 * 1024; // до 1.8 МБ — без потерь PNG; крупнее — чёткий JPEG
const CLIPBOARD_JPEG_MAX_BYTES = 2800 * 1024; // если даже JPEG 90 > 2.8 МБ (например, 4K/мультимонитор) — мягкий ресайз
const CLIPBOARD_MAX_IMAGES_TOTAL_BYTES = 45 * 1024 * 1024; // общий лимит папки clipboard-images для незакреплённых (45 МБ)
const CLIPBOARD_MIN_RETAINED_UNPINNED_IMAGES = 5; // при лимите байт всегда оставляем минимум 5 свежих скринов
const CLIPBOARD_ORPHAN_GRACE_MS = 15 * 1000; // не трогаем свежие файлы младше 15 сек (возможна запись в процессе)

const PASSWORD_MANAGER_PROCESSES = new Set([
  "keepass",
  "keepassxc",
  "bitwarden",
  "1password",
  "dashlane",
  "lastpass",
  "enpass",
  "nordpass",
  "roboform",
  "protonpass",
  "keypass"
]);

function isPasswordManagerProcess(procName) {
  const norm = String(procName || "").trim().toLowerCase().replace(/\.exe$/i, "");
  if (!norm) return false;
  if (PASSWORD_MANAGER_PROCESSES.has(norm)) return true;
  for (const pm of PASSWORD_MANAGER_PROCESSES) {
    if (norm.startsWith(pm + "-") || norm.startsWith(pm + "_")) return true;
  }
  return false;
}

function detectClipboardSecret(text) {
  const s = String(text || "").trim();
  if (!s || s.length < 16) return { isSecret: false, kind: "" };
  if (/-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----/.test(s)) {
    return { isSecret: true, kind: "private_key" };
  }
  if (/\bsk-(?:proj-|ant-|live-|test-)?[A-Za-z0-9_-]{18,}\b/.test(s) || /\bAIza[0-9A-Za-z_-]{30,}\b/.test(s) || /\bAKIA[0-9A-Z]{16}\b/.test(s)) {
    return { isSecret: true, kind: "api_key" };
  }
  if (/\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{20,}\b/.test(s) || /\bgithub_pat_[A-Za-z0-9_]{20,}\b/.test(s) || /\b\d{8,11}:[A-Za-z0-9_-]{30,}\b/.test(s)) {
    return { isSecret: true, kind: "token" };
  }
  if (/\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/.test(s)) {
    return { isSecret: true, kind: "jwt" };
  }
  return { isSecret: false, kind: "" };
}

function maskClipboardSecret(text) {
  const s = String(text || "").trim();
  if (!s) return "••••••••";
  if (/-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----/.test(s)) {
    return "-----BEGIN PRIVATE KEY----- ••••••••";
  }
  const single = s.replace(/\s+/g, " ");
  if (single.length <= 12) return "••••••••••••";
  return `${single.slice(0, 5)}••••••••${single.slice(-4)}`;
}

function formatClipboardDateTime(ts, nowMs = Date.now()) {
  const d = new Date(Number(ts) || 0);
  if (Number.isNaN(d.getTime()) || d.getTime() <= 0) return "";
  const now = new Date(nowMs);
  const startToday = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  const startTarget = new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
  const diffDays = Math.round((startToday - startTarget) / 86400000);
  const timeStr = d.toLocaleTimeString("ru-RU", { hour: "2-digit", minute: "2-digit" });
  if (diffDays === 0) return `Сегодня, ${timeStr}`;
  if (diffDays === 1) return `Вчера, ${timeStr}`;
  const months = ["янв", "фев", "мар", "апр", "май", "июн", "июл", "авг", "сен", "окт", "ноя", "дек"];
  const datePart = d.getFullYear() === now.getFullYear()
    ? `${d.getDate()} ${months[d.getMonth()]}`
    : `${d.getDate()} ${months[d.getMonth()]} ${d.getFullYear()}`;
  return `${datePart}, ${timeStr}`;
}

/**
 * Кодирует Electron nativeImage для сохранения на диск:
 * - Небольшие скрины / UI-фрагменты (<= 2560px и PNG <= 1.8 МБ) -> lossless .png
 * - Крупные скриншоты 1080p / 2K / 4K / игр -> чёткий .jpg (q=90; если > 2.8 МБ -> мягкий ресайз до 2560/1920 + q=86)
 * Никогда не отбрасывает нормальные скриншоты из-за лимита размера PNG!
 */
function encodeClipboardImageForDisk(img, {
  pngMaxBytes = CLIPBOARD_PNG_MAX_BYTES,
  jpegMaxBytes = CLIPBOARD_JPEG_MAX_BYTES,
  thumbMaxWidth = 360,
  jpegQuality = 90
} = {}) {
  if (!img || typeof img.getSize !== "function" || (typeof img.isEmpty === "function" && img.isEmpty())) {
    return null;
  }
  const sz = img.getSize();
  const origW = Math.round(Number(sz && sz.width) || 0);
  const origH = Math.round(Number(sz && sz.height) || 0);
  if (origW <= 0 || origH <= 0) return null;

  let dataBuf = null;
  let ext = "png";
  let mime = "image/png";
  let savedW = origW;
  let savedH = origH;

  // 1) Пробуем lossless PNG для обычных/небольших изображений
  if (origW <= 2560 && origH <= 2560 && typeof img.toPNG === "function") {
    try {
      const png = img.toPNG();
      if (png && png.length > 0 && png.length <= pngMaxBytes) {
        dataBuf = png;
        ext = "png";
        mime = "image/png";
      }
    } catch (_) {}
  }

  // 2) Крупный PNG (игры 1080p/2K/4K/мультимонитор) -> качественный JPEG (в 5–10x легче, 0 потерь скриншотов!)
  if (!dataBuf && typeof img.toJPEG === "function") {
    try {
      let workImg = img;
      // Для сверхшироких/4K кадров сразу проверяем JPEG 90, и только при > jpegMaxBytes аккуратно ужимаем стороны
      let jpg = workImg.toJPEG(jpegQuality);
      if (jpg && jpg.length > jpegMaxBytes && typeof workImg.resize === "function") {
        const maxSide = Math.max(origW, origH);
        const capSide = maxSide > 2560 ? 2560 : 1920;
        const scale = capSide / maxSide;
        const rw = Math.max(1, Math.round(origW * scale));
        const rh = Math.max(1, Math.round(origH * scale));
        const resized = workImg.resize({ width: rw, height: rh, quality: "good" });
        if (resized && !(typeof resized.isEmpty === "function" && resized.isEmpty())) {
          workImg = resized;
          const rsz = workImg.getSize();
          savedW = (rsz && rsz.width) || rw;
          savedH = (rsz && rsz.height) || rh;
          jpg = workImg.toJPEG(86);
        }
      }
      if (jpg && jpg.length > 0) {
        dataBuf = jpg;
        ext = "jpg";
        mime = "image/jpeg";
      }
    } catch (_) {}
  }

  // 3) Крайний резерв: если toJPEG недоступен/упал, сохраняем PNG целиком
  if (!dataBuf && typeof img.toPNG === "function") {
    try {
      const pngFallback = img.toPNG();
      if (pngFallback && pngFallback.length > 0) {
        dataBuf = pngFallback;
        ext = "png";
        mime = "image/png";
      }
    } catch (_) {}
  }

  if (!dataBuf || !dataBuf.length) return null;

  let thumbJpg = null;
  try {
    const thumbImg = (origW > thumbMaxWidth && typeof img.resize === "function")
      ? img.resize({ width: thumbMaxWidth, quality: "good" })
      : img;
    if (thumbImg && typeof thumbImg.toJPEG === "function") {
      thumbJpg = thumbImg.toJPEG(72);
    }
  } catch (_) {}

  return {
    dataBuf,
    ext,
    mime,
    width: savedW,
    height: savedH,
    origWidth: origW,
    origHeight: origH,
    bytes: dataBuf.length,
    thumbJpg: (thumbJpg && thumbJpg.length) ? thumbJpg : dataBuf
  };
}

/**
 * Чистая функция автоочистки истории буфера:
 * 1) Всегда сохраняет закреплённые (pinned: true) записи.
 * 2) Удаляет незакреплённые записи старше maxAgeMs (по умолчанию 7 дней).
 * 3) Оставляет не более maxUnpinnedImages (по умолчанию 20) самых свежих незакреплённых картинок.
 * 4) Ограничивает общий список maxItems (по умолчанию 80).
 * Возвращает { kept, evicted, changed }.
 */
function pruneClipboardHistoryItems(items, {
  nowMs = Date.now(),
  maxItems = CLIPBOARD_MAX_ITEMS,
  maxUnpinnedImages = CLIPBOARD_MAX_UNPINNED_IMAGES,
  maxAgeMs = CLIPBOARD_MAX_AGE_MS
} = {}) {
  const src = Array.isArray(items) ? items.filter((it) => it && typeof it === "object") : [];
  const sorted = src.slice().sort((a, b) => (Number(b.at) || 0) - (Number(a.at) || 0));

  const pinned = [];
  const keptRegular = [];
  const evicted = [];
  const seenIds = new Set();
  let unpinnedImageCount = 0;

  for (const it of sorted) {
    if (it.id) {
      if (seenIds.has(it.id)) {
        evicted.push(it);
        continue;
      }
      seenIds.add(it.id);
    }
    if (it.pinned) {
      pinned.push(it);
      continue;
    }
    const at = Number(it.at) || 0;
    if (maxAgeMs > 0 && at > 0 && (nowMs - at) > maxAgeMs) {
      evicted.push(it);
      continue;
    }
    if (it.kind === "image") {
      if (unpinnedImageCount >= maxUnpinnedImages) {
        evicted.push(it);
        continue;
      }
      unpinnedImageCount++;
    }
    keptRegular.push(it);
  }

  const regularLimit = Math.max(20, maxItems - pinned.length);
  if (keptRegular.length > regularLimit) {
    const overflow = keptRegular.splice(regularLimit);
    evicted.push(...overflow);
  }

  const kept = [...pinned, ...keptRegular].sort((a, b) => (Number(b.at) || 0) - (Number(a.at) || 0));
  const changed = evicted.length > 0 || kept.length !== src.length;
  return { kept, evicted, changed };
}

/**
 * Асинхронная санитарная уборка папки clipboard-images:
 * 1) Удаляет все «осиротевшие» файлы, на которые больше нет ссылок в activeItems (и старше orphanGraceMs).
 * 2) Если суммарный размер незакреплённых картинок превышает maxImagesTotalBytes (45 МБ),
 *    возвращает evictedIds самых старых незакреплённых картинок (оставляя минимум 5 свежих) и удаляет их файлы.
 */
async function cleanupClipboardImagesDirAsync(dirPath, activeItems, {
  nowMs = Date.now(),
  orphanGraceMs = CLIPBOARD_ORPHAN_GRACE_MS,
  maxImagesTotalBytes = CLIPBOARD_MAX_IMAGES_TOTAL_BYTES,
  minRetainedUnpinnedImages = CLIPBOARD_MIN_RETAINED_UNPINNED_IMAGES
} = {}) {
  const result = { deletedOrphans: [], evictedIds: [], totalBytesAfter: 0 };
  if (!dirPath) return result;

  let names;
  try {
    names = await fs.promises.readdir(dirPath);
  } catch (_) {
    return result;
  }
  if (!Array.isArray(names) || !names.length) return result;

  const list = Array.isArray(activeItems) ? activeItems : [];
  const referenced = new Set();
  for (const it of list) {
    if (!it || it.kind !== "image") continue;
    if (it.imageFile) referenced.add(path.basename(String(it.imageFile)));
    if (it.thumbFile) referenced.add(path.basename(String(it.thumbFile)));
  }

  const fileSizes = new Map();
  for (const name of names) {
    const full = path.join(dirPath, name);
    let st;
    try {
      st = await fs.promises.stat(full);
    } catch (_) {
      continue;
    }
    if (!st.isFile()) continue;
    if (!referenced.has(name)) {
      const ageMs = nowMs - (Number(st.mtimeMs) || 0);
      if (ageMs >= orphanGraceMs) {
        try {
          await fs.promises.unlink(full);
          result.deletedOrphans.push(name);
        } catch (_) {}
      }
    } else {
      fileSizes.set(name, Number(st.size) || 0);
    }
  }

  // Контроль дискового бюджета по незакреплённым картинкам (удаляем от самых старых)
  const unpinnedImgs = list
    .filter((it) => it && it.kind === "image" && !it.pinned && it.imageFile)
    .slice()
    .sort((a, b) => (Number(b.at) || 0) - (Number(a.at) || 0)); // newest first

  const itemBytes = (it) => {
    const f1 = it.imageFile ? (fileSizes.get(path.basename(String(it.imageFile))) || 0) : 0;
    const f2 = it.thumbFile ? (fileSizes.get(path.basename(String(it.thumbFile))) || 0) : 0;
    return f1 + f2;
  };

  let totalUnpinnedBytes = 0;
  for (const it of unpinnedImgs) totalUnpinnedBytes += itemBytes(it);

  if (maxImagesTotalBytes > 0 && totalUnpinnedBytes > maxImagesTotalBytes && unpinnedImgs.length > minRetainedUnpinnedImages) {
    // Удаляем с хвоста (самые старые), пока не войдём в бюджет
    for (let i = unpinnedImgs.length - 1; i >= minRetainedUnpinnedImages && totalUnpinnedBytes > maxImagesTotalBytes; i--) {
      const victim = unpinnedImgs[i];
      totalUnpinnedBytes = Math.max(0, totalUnpinnedBytes - itemBytes(victim));
      if (victim.id) result.evictedIds.push(victim.id);
      for (const f of [victim.imageFile, victim.thumbFile]) {
        if (!f) continue;
        const bn = path.basename(String(f));
        try { await fs.promises.unlink(path.join(dirPath, bn)); } catch (_) {}
      }
    }
  }

  result.totalBytesAfter = totalUnpinnedBytes;
  return result;
}

function getClipboardImageMimeByPath(filePath) {
  return /\.jpe?g$/i.test(String(filePath || "")) ? "image/jpeg" : "image/png";
}

module.exports = {
  CLIPBOARD_MAX_ITEMS,
  CLIPBOARD_MAX_UNPINNED_IMAGES,
  CLIPBOARD_MAX_AGE_MS,
  CLIPBOARD_PNG_MAX_BYTES,
  CLIPBOARD_JPEG_MAX_BYTES,
  CLIPBOARD_MAX_IMAGES_TOTAL_BYTES,
  CLIPBOARD_MIN_RETAINED_UNPINNED_IMAGES,
  CLIPBOARD_ORPHAN_GRACE_MS,
  PASSWORD_MANAGER_PROCESSES,
  isPasswordManagerProcess,
  detectClipboardSecret,
  maskClipboardSecret,
  formatClipboardDateTime,
  encodeClipboardImageForDisk,
  pruneClipboardHistoryItems,
  cleanupClipboardImagesDirAsync,
  getClipboardImageMimeByPath
};
