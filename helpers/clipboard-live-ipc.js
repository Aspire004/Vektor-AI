"use strict";

// helpers/clipboard-live-ipc.js — История буфера обмена (Alt+V), живой перевод экрана (Alt+Shift+T) и исправление раскладки (Alt+Shift+L).
const fs = require("fs");
const path = require("path");
const os = require("os");
const http = require("http");
const { pathToFileURL } = require("url");
const { spawn, execFile } = require("child_process");
const {
  app,
  BrowserWindow,
  globalShortcut,
  ipcMain,
  screen,
  clipboard,
  nativeImage,
  dialog,
  Notification,
  net
} = require("electron");

const liveTrCore = require(path.join(__dirname, "live-translate-core.js"));
const clipboardStore = require(path.join(__dirname, "clipboard-store.js"));
const ruGateways = require(path.join(__dirname, "ru-gateways.js"));

function createClipboardLiveRuntime(ctx) {
  const {
    appDir,
    DEFAULT_DEEPSEEK_KEY,
    DEFAULT_DEEPSEEK_URL,
    DEFAULT_ROUTER_URL,
    getAppConfig,
    getRouterBalanceCache,
    getRouterModelsCache,
    getIsSystemSuspendedOrLocked,
    cardMeta,
    getHelperPath,
    getAssetPath,
    friendlyModelName,
    addBalanceHistoryEntry,
    fetchRouterBalance,
    fetchRouterModelsCatalog,
    getV42Tools,
    updateTrayMenu,
    clampBoundsToDisplay,
    startScreenCapture,
    bringWindowAboveEverything,
    stripNativeWindowFrame,
    openCardWindow,
    openAgentWindow,
    getForegroundWindowInfo,
    getHotkeys
  } = ctx;

// ==================== V4.2: БУФЕР ОБМЕНА, ЖИВОЙ ПЕРЕВОД ЭКРАНА И РАСКЛАДКА ====================
let clipboardHistoryWin = null;
let clipboardPreviewWin = null;
let clipboardHistoryPaused = false;
let clipboardWatcherTimer = null;
let clipboardWatcherActive = false;
let clipboardHistoryItems = [];
let clipboardHistoryLoaded = false;
let clipboardLastTextSig = "";
let clipboardLastImgSig = "";
const clipboardSavingSigs = new Set();
let clipboardLastCleanupAt = 0;
let clipboardCleanupInFlight = false;
let clipboardSaveTimer = null;
let clipboardWriteInFlight = false;
let clipboardWriteQueued = false;
let clipboardDirty = false;
let clipboardSourceHwnd = "";
let clipboardLastActivityAt = Date.now();
const CLIPBOARD_POLL_ACTIVE_MS = 1400;
const CLIPBOARD_POLL_IDLE_MS = 4500;
const CLIPBOARD_IDLE_AFTER_MS = 60 * 1000;
let liveTranslatorWin = null;

function getClipboardHistoryPath() {
  const base = process.env.LOCALAPPDATA || app.getPath("userData");
  return path.join(base, "DeepSeekAssistant", "clipboard-history.json");
}

function getClipboardImagesDir() {
  const base = process.env.LOCALAPPDATA || app.getPath("userData");
  return path.join(base, "DeepSeekAssistant", "clipboard-images");
}

function getClipboardImageFullPath(fileName) {
  const clean = path.basename(String(fileName || "").trim());
  if (!clean || clean === "." || clean === "..") return "";
  return path.join(getClipboardImagesDir(), clean);
}

function deleteClipboardImageFilesAsync(entries) {
  const list = Array.isArray(entries) ? entries : [entries];
  for (const it of list) {
    if (!it || it.kind !== "image") continue;
    for (const f of [it.imageFile, it.thumbFile]) {
      const fp = getClipboardImageFullPath(f);
      if (fp) fs.promises.unlink(fp).catch(() => {});
    }
  }
}

function serializeClipboardItemsForDisk(list = clipboardHistoryItems) {
  return (Array.isArray(list) ? list : []).slice(0, 80).map((it) => {
    if (!it || it.kind !== "image") return it;
    if (it.imageFile) {
      return {
        id: it.id,
        kind: "image",
        sig: it.sig || "",
        imageFile: it.imageFile,
        thumbFile: it.thumbFile || "",
        width: it.width || 0,
        height: it.height || 0,
        pinned: Boolean(it.pinned),
        at: it.at || 0
      };
    }
    return it;
  });
}

function syncCurrentClipboardSigs() {
  try {
    const fmts = clipboard.availableFormats();
    const hasText = Array.isArray(fmts) && fmts.some((f) => /text\/plain/i.test(f));
    const hasImg = Array.isArray(fmts) && fmts.some((f) => /^image\//i.test(f));
    if (hasText) {
      clipboardLastTextSig = clipboard.readText() || "";
    } else {
      clipboardLastTextSig = "";
    }
    if (hasImg) {
      const img = clipboard.readImage();
      clipboardLastImgSig = (img && !img.isEmpty()) ? computeFastImageSig(img) : "";
    } else {
      clipboardLastImgSig = "";
    }
  } catch (_) {}
}

function serializeClipboardItemsForUi(list = clipboardHistoryItems) {
  let matchedCurrent = false;
  return (Array.isArray(list) ? list : []).map((it) => {
    if (!it) return it;
    if (it.kind === "text") {
      const isSens = Boolean(it.sensitive);
      const isCurrent = !matchedCurrent && Boolean(clipboardLastTextSig) && it.text === clipboardLastTextSig;
      if (isCurrent) matchedCurrent = true;
      return {
        ...it,
        sensitive: isSens,
        secretKind: it.secretKind || "",
        maskedText: isSens ? clipboardStore.maskClipboardSecret(it.text) : "",
        isCurrent
      };
    }
    if (it.kind !== "image") return it;
    const isCurrent = !matchedCurrent && Boolean(clipboardLastImgSig) && Boolean(it.sig) && it.sig === clipboardLastImgSig;
    if (isCurrent) matchedCurrent = true;
    const thumbPath = getClipboardImageFullPath(it.thumbFile || it.imageFile);
    let thumbUrl = "";
    if (thumbPath) {
      try { thumbUrl = pathToFileURL(thumbPath).href; } catch (_) {}
    }
    return {
      id: it.id,
      kind: "image",
      sig: it.sig || "",
      width: it.width || 0,
      height: it.height || 0,
      pinned: Boolean(it.pinned),
      at: it.at || 0,
      imageFile: it.imageFile || "",
      thumbFile: it.thumbFile || "",
      thumbUrl: thumbUrl || it.thumb || it.dataUrl || "",
      isCurrent
    };
  });
}

async function migrateLegacyClipboardImagesAsync() {
  const legacyItems = clipboardHistoryItems.filter((it) => it && it.kind === "image" && !it.imageFile && (it.dataUrl || it.thumb));
  if (!legacyItems.length) return;
  const dir = getClipboardImagesDir();
  try {
    await fs.promises.mkdir(dir, { recursive: true });
  } catch (_) {
    return;
  }
  let migrated = 0;
  for (const it of legacyItems) {
    if (!clipboardHistoryItems.includes(it)) continue;
    try {
      const safeId = String(it.id || `cb_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`).replace(/[^a-zA-Z0-9_-]/g, "_");
      const srcUrl = it.dataUrl || it.thumb || "";
      let pngBuf = null;
      let thumbBuf = null;
      const ni = nativeImage.createFromDataURL(srcUrl);
      if (ni && !ni.isEmpty()) {
        pngBuf = ni.toPNG();
        const sz = ni.getSize();
        if (!it.width && sz && sz.width) it.width = sz.width;
        if (!it.height && sz && sz.height) it.height = sz.height;
        const thumbImg = sz && sz.width > 360 ? ni.resize({ width: 360, quality: "good" }) : ni;
        thumbBuf = thumbImg.toJPEG(70);
      } else {
        const m = String(srcUrl).match(/^data:image\/[^;]+;base64,(.+)$/i);
        if (m && m[1]) {
          pngBuf = Buffer.from(m[1], "base64");
          thumbBuf = pngBuf;
        }
      }
      if (!pngBuf || !pngBuf.length) continue;
      const imageFile = `${safeId}.png`;
      const thumbFile = `${safeId}_thumb.jpg`;
      const imgFull = path.join(dir, imageFile);
      const thumbFull = path.join(dir, thumbFile);
      await Promise.all([
        fs.promises.writeFile(imgFull, pngBuf),
        fs.promises.writeFile(thumbFull, thumbBuf && thumbBuf.length ? thumbBuf : pngBuf)
      ]);
      if (!clipboardHistoryItems.includes(it)) {
        fs.promises.unlink(imgFull).catch(() => {});
        fs.promises.unlink(thumbFull).catch(() => {});
        continue;
      }
      it.imageFile = imageFile;
      it.thumbFile = thumbFile;
      delete it.dataUrl;
      delete it.thumb;
      migrated += 1;
    } catch (_) {}
  }
  if (migrated > 0) {
    scheduleSaveClipboardHistory();
    broadcastClipboardHistory();
  }
}

function runClipboardImagesDirCleanupAsync() {
  if (clipboardCleanupInFlight) return Promise.resolve(null);
  clipboardCleanupInFlight = true;
  clipboardLastCleanupAt = Date.now();
  return clipboardStore.cleanupClipboardImagesDirAsync(getClipboardImagesDir(), clipboardHistoryItems, {
    nowMs: Date.now()
  }).then((res) => {
    if (res && Array.isArray(res.evictedIds) && res.evictedIds.length) {
      const evSet = new Set(res.evictedIds);
      const beforeLen = clipboardHistoryItems.length;
      clipboardHistoryItems = clipboardHistoryItems.filter((it) => !it || !evSet.has(it.id));
      if (clipboardHistoryItems.length !== beforeLen) {
        scheduleSaveClipboardHistory();
        broadcastClipboardHistory();
      }
    }
    return res;
  }).catch(() => null).finally(() => {
    clipboardCleanupInFlight = false;
  });
}

function applyClipboardHistoryPruning({ broadcast = false } = {}) {
  const pruned = clipboardStore.pruneClipboardHistoryItems(clipboardHistoryItems, { nowMs: Date.now() });
  if (!pruned.changed) return false;
  clipboardHistoryItems = pruned.kept;
  if (pruned.evicted.length) deleteClipboardImageFilesAsync(pruned.evicted);
  scheduleSaveClipboardHistory();
  if (broadcast) broadcastClipboardHistory();
  return true;
}

function loadClipboardHistory() {
  if (clipboardHistoryLoaded) return clipboardHistoryItems;
  clipboardHistoryLoaded = true;
  try {
    const p = getClipboardHistoryPath();
    if (fs.existsSync(p)) {
      const arr = JSON.parse(fs.readFileSync(p, "utf8"));
      if (Array.isArray(arr)) clipboardHistoryItems = arr;
    }
  } catch (_) {}
  applyClipboardHistoryPruning({ broadcast: false });
  if (clipboardHistoryItems.some((it) => it && it.kind === "image" && !it.imageFile && (it.dataUrl || it.thumb))) {
    setImmediate(() => { migrateLegacyClipboardImagesAsync().catch(() => {}); });
  }
  setTimeout(() => { runClipboardImagesDirCleanupAsync().catch(() => {}); }, 8000);
  return clipboardHistoryItems;
}

function flushClipboardHistoryAsync() {
  if (clipboardWriteInFlight) {
    clipboardWriteQueued = true;
    return;
  }
  if (!clipboardDirty && !clipboardWriteQueued) return;
  clipboardWriteInFlight = true;
  (async () => {
    while (clipboardDirty || clipboardWriteQueued) {
      clipboardDirty = false;
      clipboardWriteQueued = false;
      try {
        const p = getClipboardHistoryPath();
        const data = JSON.stringify(serializeClipboardItemsForDisk(clipboardHistoryItems));
        await fs.promises.mkdir(path.dirname(p), { recursive: true });
        const tmp = p + ".tmp";
        try {
          await fs.promises.writeFile(tmp, data, "utf8");
          await fs.promises.rename(tmp, p);
        } catch (_) {
          await fs.promises.writeFile(p, data, "utf8");
        }
      } catch (_) {}
    }
    clipboardWriteInFlight = false;
  })();
}

function flushClipboardHistorySync() {
  if (clipboardSaveTimer) {
    clearTimeout(clipboardSaveTimer);
    clipboardSaveTimer = null;
  }
  if (!clipboardDirty && !clipboardWriteQueued) return;
  clipboardDirty = false;
  clipboardWriteQueued = false;
  try {
    const p = getClipboardHistoryPath();
    const data = JSON.stringify(serializeClipboardItemsForDisk(clipboardHistoryItems));
    fs.mkdirSync(path.dirname(p), { recursive: true });
    const tmp = p + ".tmp";
    try {
      fs.writeFileSync(tmp, data, "utf8");
      fs.renameSync(tmp, p);
    } catch (_) {
      fs.writeFileSync(p, data, "utf8");
    }
  } catch (_) {}
}

function scheduleSaveClipboardHistory() {
  clipboardDirty = true;
  if (clipboardSaveTimer) clearTimeout(clipboardSaveTimer);
  clipboardSaveTimer = setTimeout(() => {
    clipboardSaveTimer = null;
    flushClipboardHistoryAsync();
  }, 1500);
}

function broadcastClipboardHistory() {
  if (clipboardHistoryWin && !clipboardHistoryWin.isDestroyed()) {
    try { clipboardHistoryWin.webContents.send("clipboard-history-updated", serializeClipboardItemsForUi()); } catch (_) {}
  }
}

function pushClipboardEntry(entry) {
  loadClipboardHistory();
  if (!entry) return;
  const beforeItems = clipboardHistoryItems.slice();
  if (entry.kind === "text") {
    const txt = String(entry.text || "");
    if (!txt.trim()) return;
    const idx = clipboardHistoryItems.findIndex((it) => it.kind === "text" && it.text === txt);
    if (idx >= 0) {
      const existing = clipboardHistoryItems.splice(idx, 1)[0];
      existing.at = Date.now();
      if (typeof entry.sensitive === "boolean") {
        existing.sensitive = entry.sensitive;
        existing.secretKind = entry.secretKind || "";
      }
      clipboardHistoryItems.unshift(existing);
    } else {
      const sec = typeof entry.sensitive === "boolean"
        ? { isSecret: entry.sensitive, kind: entry.secretKind || "" }
        : clipboardStore.detectClipboardSecret(txt);
      clipboardHistoryItems.unshift({
        id: `cb_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
        kind: "text",
        text: txt.slice(0, 12000),
        sensitive: Boolean(sec.isSecret),
        secretKind: sec.kind || "",
        pinned: false,
        at: Date.now()
      });
    }
  } else if (entry.kind === "image" && (entry.imageFile || entry.dataUrl)) {
    const idx = clipboardHistoryItems.findIndex((it) => it.kind === "image" && it.sig === entry.sig);
    if (idx >= 0) {
      const existing = clipboardHistoryItems.splice(idx, 1)[0];
      existing.at = Date.now();
      clipboardHistoryItems.unshift(existing);
      if (entry.imageFile && entry.imageFile !== existing.imageFile) {
        deleteClipboardImageFilesAsync(entry);
      }
    } else {
      const item = {
        id: entry.id || `cb_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
        kind: "image",
        sig: entry.sig,
        width: entry.width || 0,
        height: entry.height || 0,
        pinned: false,
        at: Date.now()
      };
      if (entry.imageFile) {
        item.imageFile = entry.imageFile;
        item.thumbFile = entry.thumbFile || "";
      } else if (entry.dataUrl) {
        item.dataUrl = entry.dataUrl;
        item.thumb = entry.thumb || entry.dataUrl;
      }
      clipboardHistoryItems.unshift(item);
    }
  }
  // Автоочистка по сроку (7 дней для незакреплённых), лимиту картинок (20) и общему лимиту (80)
  const pruned = clipboardStore.pruneClipboardHistoryItems(clipboardHistoryItems, { nowMs: Date.now() });
  clipboardHistoryItems = pruned.kept;

  const keptIds = new Set(clipboardHistoryItems.map((x) => x.id));
  const evicted = beforeItems.filter((x) => x && x.kind === "image" && !keptIds.has(x.id));
  const allEvicted = [...evicted, ...pruned.evicted.filter((x) => x && x.kind === "image" && !keptIds.has(x.id))];
  if (allEvicted.length) deleteClipboardImageFilesAsync(allEvicted);

  scheduleSaveClipboardHistory();
  broadcastClipboardHistory();
  if (allEvicted.length || (Date.now() - clipboardLastCleanupAt) > 60 * 60 * 1000) {
    setImmediate(() => { runClipboardImagesDirCleanupAsync().catch(() => {}); });
  }
}

async function saveAndPushClipboardImageAsync({ sig, dataBuf, png, ext = "png", thumbJpg, width, height }) {
  const buf = dataBuf || png;
  if (!buf || !buf.length) return;
  if (sig && clipboardSavingSigs.has(sig)) return;
  if (sig) clipboardSavingSigs.add(sig);
  try {
    loadClipboardHistory();
    const existingIdx = clipboardHistoryItems.findIndex((it) => it && it.kind === "image" && it.sig === sig);
    if (existingIdx >= 0) {
      const existing = clipboardHistoryItems.splice(existingIdx, 1)[0];
      existing.at = Date.now();
      clipboardHistoryItems.unshift(existing);
      applyClipboardHistoryPruning({ broadcast: false });
      scheduleSaveClipboardHistory();
      broadcastClipboardHistory();
      return;
    }
    const safeExt = ext === "jpg" ? "jpg" : "png";
    const id = `cb_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
    const imageFile = `${id}.${safeExt}`;
    const thumbFile = `${id}_thumb.jpg`;
    const dir = getClipboardImagesDir();
    await fs.promises.mkdir(dir, { recursive: true });
    await Promise.all([
      fs.promises.writeFile(path.join(dir, imageFile), buf),
      fs.promises.writeFile(path.join(dir, thumbFile), thumbJpg && thumbJpg.length ? thumbJpg : buf)
    ]);
    pushClipboardEntry({ kind: "image", id, sig, imageFile, thumbFile, width, height });
  } catch (_) {}
  finally {
    if (sig) clipboardSavingSigs.delete(sig);
  }
}

function computeFastImageSig(img) {
  try {
    const sz = img.getSize();
    if (!sz || !sz.width || !sz.height) return "";
    // Миниатюра 16x16 (~1 КБ, <1 мс) вместо тяжёлого img.toPNG() каждую секунду!
    const tiny = img.resize({ width: 16, height: 16, quality: "good" });
    const bmp = tiny.toBitmap();
    if (!bmp || !bmp.length) return `${sz.width}x${sz.height}`;
    let h1 = 2166136261 >>> 0;
    for (let i = 0; i < bmp.length; i += 4) {
      h1 ^= bmp[i];
      h1 = Math.imul(h1, 16777619) >>> 0;
      h1 ^= bmp[i + 1];
      h1 = Math.imul(h1, 16777619) >>> 0;
      h1 ^= bmp[i + 2];
      h1 = Math.imul(h1, 16777619) >>> 0;
    }
    return `${sz.width}x${sz.height}_${h1.toString(16)}`;
  } catch (_) {
    return "";
  }
}

function pollClipboardOnce() {
  let changed = false;
  try {
    if (clipboardHistoryLoaded && (Date.now() - clipboardLastCleanupAt) > 60 * 60 * 1000) {
      applyClipboardHistoryPruning({ broadcast: true });
      runClipboardImagesDirCleanupAsync().catch(() => {});
    }
    const fmts = clipboard.availableFormats();
    if (!Array.isArray(fmts) || !fmts.length) return false;
    const hasText = fmts.some((f) => /text\/plain/i.test(f));
    const hasImg = fmts.some((f) => /^image\//i.test(f));
    if (clipboardHistoryPaused) {
      if (hasText) {
        const txt = clipboard.readText() || "";
        if (txt.trim() && txt !== clipboardLastTextSig) {
          clipboardLastTextSig = txt;
          if (!hasImg) clipboardLastImgSig = "";
        }
      }
      if (hasImg) {
        const img = clipboard.readImage();
        if (img && !img.isEmpty()) {
          const sig = computeFastImageSig(img);
          if (sig && sig !== clipboardLastImgSig) {
            clipboardLastImgSig = sig;
            if (!hasText) clipboardLastTextSig = "";
          }
        }
      }
      return false;
    }
    if (hasText) {
      const txt = clipboard.readText() || "";
      if (txt.trim() && txt !== clipboardLastTextSig) {
        clipboardLastTextSig = txt;
        if (!hasImg) clipboardLastImgSig = "";
        clipboardLastActivityAt = Date.now();
        const saveTextEntry = (t) => {
          const sec = clipboardStore.detectClipboardSecret(t);
          pushClipboardEntry({ kind: "text", text: t, sensitive: sec.isSecret, secretKind: sec.kind });
        };
        if (getAppConfig().clipboardPrivacyGuard !== false) {
          Promise.race([
            getForegroundWindowInfo().catch(() => null),
            new Promise((r) => setTimeout(() => r(null), 400))
          ]).then((fg) => {
            if (fg && clipboardStore.isPasswordManagerProcess(fg.processName || fg.process)) return;
            saveTextEntry(txt);
          }).catch(() => saveTextEntry(txt));
        } else {
          saveTextEntry(txt);
        }
        changed = true;
      }
    }
    if (hasImg) {
      const img = clipboard.readImage();
      if (img && !img.isEmpty()) {
        const sig = computeFastImageSig(img);
        if (sig && sig !== clipboardLastImgSig && !clipboardSavingSigs.has(sig)) {
          clipboardLastImgSig = sig;
          if (!hasText) clipboardLastTextSig = "";
          clipboardLastActivityAt = Date.now();
          const encoded = clipboardStore.encodeClipboardImageForDisk(img);
          if (encoded && encoded.dataBuf && encoded.dataBuf.length) {
            saveAndPushClipboardImageAsync({
              sig,
              dataBuf: encoded.dataBuf,
              ext: encoded.ext,
              thumbJpg: encoded.thumbJpg,
              width: encoded.width,
              height: encoded.height
            }).catch(() => {});
            changed = true;
          }
        }
      }
    }
  } catch (_) {}
  return changed;
}

function scheduleNextClipboardPoll(resetActive = false) {
  if (clipboardWatcherTimer) {
    clearTimeout(clipboardWatcherTimer);
    clipboardWatcherTimer = null;
  }
  if (!clipboardWatcherActive || getIsSystemSuspendedOrLocked()) return;
  if (resetActive) clipboardLastActivityAt = Date.now();
  const idleFor = Date.now() - clipboardLastActivityAt;
  const delay = idleFor > CLIPBOARD_IDLE_AFTER_MS ? CLIPBOARD_POLL_IDLE_MS : CLIPBOARD_POLL_ACTIVE_MS;
  clipboardWatcherTimer = setTimeout(() => {
    clipboardWatcherTimer = null;
    if (!clipboardWatcherActive || getIsSystemSuspendedOrLocked()) return;
    const changed = pollClipboardOnce();
    if (changed) clipboardLastActivityAt = Date.now();
    scheduleNextClipboardPoll(false);
  }, delay);
}

function startClipboardHistoryWatcher() {
  if (clipboardWatcherActive) return;
  clipboardWatcherActive = true;
  clipboardLastActivityAt = Date.now();
  loadClipboardHistory();
  try {
    clipboardLastTextSig = clipboard.readText() || "";
    const fmts = clipboard.availableFormats();
    if (Array.isArray(fmts) && fmts.some((f) => /^image\//i.test(f))) {
      const img = clipboard.readImage();
      if (img && !img.isEmpty()) clipboardLastImgSig = computeFastImageSig(img);
    }
  } catch (_) {}
  scheduleNextClipboardPoll(true);
}

function stopClipboardHistoryWatcher() {
  clipboardWatcherActive = false;
  if (clipboardWatcherTimer) {
    clearTimeout(clipboardWatcherTimer);
    clipboardWatcherTimer = null;
  }
}

function sendCtrlVToHwnd(targetHwnd = "") {
  return new Promise((resolve) => {
    const hwndNum = parseInt(String(targetHwnd || "").trim(), 10) || 0;
    const ps = `
Add-Type -TypeDefinition @"
using System;
using System.Runtime.InteropServices;
public class VektorPaste {
  [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr hWnd);
  [DllImport("user32.dll")] public static extern void keybd_event(byte bVk, byte bScan, uint dwFlags, UIntPtr dwExtraInfo);
  public static void DoPaste(long hwnd) {
    if (hwnd > 0) { SetForegroundWindow(new IntPtr(hwnd)); System.Threading.Thread.Sleep(55); }
    keybd_event(0x11, 0, 0, UIntPtr.Zero);
    keybd_event(0x56, 0, 0, UIntPtr.Zero);
    System.Threading.Thread.Sleep(25);
    keybd_event(0x56, 0, 2, UIntPtr.Zero);
    keybd_event(0x11, 0, 2, UIntPtr.Zero);
  }
}
"@
[VektorPaste]::DoPaste(${hwndNum})
`;
    execFile("powershell.exe", ["-NoProfile", "-WindowStyle", "Hidden", "-Command", ps], { windowsHide: true, timeout: 5000 }, () => resolve());
  });
}

async function triggerFixKeyboardLayout() {
  const fg = await getForegroundWindowInfo();
  const prevClip = clipboard.readText() || "";
  const copyExe = getHelperPath("CopyTrigger.exe");
  if (fs.existsSync(copyExe)) {
    await new Promise((resolve) => {
      execFile(copyExe, { windowsHide: true }, () => setTimeout(resolve, 120));
    });
  }
  const copied = (clipboard.readText() || "").trim();
  const target = copied || prevClip.trim();
  if (!target) return;
  const converted = getV42Tools().convertKeyboardLayout(target);
  if (!converted || converted === target) return;
  clipboardLastTextSig = converted;
  clipboard.writeText(converted);
  await sendCtrlVToHwnd(fg && fg.hwnd ? fg.hwnd : "");
  try {
    if (Notification.isSupported()) {
      new Notification({
        title: "⌨️ Раскладка исправлена (0 ₽)",
        body: converted.slice(0, 100),
        icon: getAssetPath("icon.png"),
        silent: true
      }).show();
    }
  } catch (_) {}
}

async function openClipboardHistoryWindow() {
  loadClipboardHistory();
  pollClipboardOnce();
  if (clipboardWatcherActive) scheduleNextClipboardPoll(true);
  try {
    const fg = await getForegroundWindowInfo();
    clipboardSourceHwnd = (fg && fg.hwnd) || "";
  } catch (_) {
    clipboardSourceHwnd = "";
  }
  if (clipboardHistoryWin && !clipboardHistoryWin.isDestroyed()) {
    broadcastClipboardHistory();
    bringWindowAboveEverything(clipboardHistoryWin, true);
    return;
  }
  const cursor = screen.getCursorScreenPoint();
  const wa = screen.getDisplayNearestPoint(cursor).workArea;
  const w = 470, h = 580;
  const x = Math.max(wa.x + 12, Math.min(cursor.x - Math.round(w / 2), wa.x + wa.width - w - 12));
  const y = Math.max(wa.y + 12, Math.min(cursor.y - 80, wa.y + wa.height - h - 12));

  clipboardHistoryWin = new BrowserWindow({
    x, y, width: w, height: h,
    minWidth: 380, minHeight: 400,
    title: "История буфера обмена — Vektor AI",
    frame: false,
    thickFrame: false,
    transparent: true,
    backgroundColor: "#00000000",
    resizable: true,
    maximizable: false,
    fullscreenable: false,
    skipTaskbar: false,
    alwaysOnTop: true,
    hasShadow: false,
    show: false,
    icon: getAssetPath("icon.png"),
    webPreferences: {
      preload: path.join(appDir, "preload.js"),
      contextIsolation: true,
      nodeIntegration: false
    }
  });
  clipboardHistoryWin.setAlwaysOnTop(true, "screen-saver", 2);
  stripNativeWindowFrame(clipboardHistoryWin);
  clipboardHistoryWin.loadFile(path.join(appDir, "ui", "clipboard-history.html"));
  clipboardHistoryWin.webContents.once("did-finish-load", () => {
    if (clipboardHistoryWin && !clipboardHistoryWin.isDestroyed()) {
      bringWindowAboveEverything(clipboardHistoryWin, true);
    }
  });
  clipboardHistoryWin.on("closed", () => { clipboardHistoryWin = null; });
}

let liveRegionWin = null;
let captureSourceHwnd = 0;
let liveTargetHwnd = 0;
let liveVisTimer = null;
let liveHiddenByAppSwitch = false;
let liveAiSessionSpentRub = 0;
let liveSessionLimitRub = 5;
let liveCurrentRegion = null;
let liveOverlayMode = false;
let liveClickThroughLocked = false;
let liveClickThroughShortcutRegistered = false;
let liveTranslatorExcludeCapture = false;
let liveAiUnflushedRub = 0;
let liveAiUnflushedCalls = 0;
let liveAiUnflushedModel = "";
let liveAiFlushTimer = null;
let liveLastBalanceSyncAt = 0;
let liveSessionContextLines = [];
let liveOcrLangsCache = null;
const LIVE_CLICKTHROUGH_ACCEL = "Alt+Shift+K";
const liveTypewriterTracker = liveTrCore.createTypewriterTracker({ maxWaitMs: 1150 });
const liveVisionTypewriterTracker = liveTrCore.createTypewriterTracker({ maxWaitMs: 1150 });

function pushLiveTranslateState() {
  if (!liveTranslatorWin || liveTranslatorWin.isDestroyed()) return;
  try {
    liveTranslatorWin.webContents.send("live-translate-state", {
      locked: Boolean(liveClickThroughLocked),
      overlayMode: Boolean(liveOverlayMode),
      excludeCapture: Boolean(liveTranslatorExcludeCapture),
      limitRub: liveSessionLimitRub,
      spentRub: liveAiSessionSpentRub
    });
  } catch (_) {}
}

function registerLiveClickThroughShortcut() {
  if (liveClickThroughShortcutRegistered) return true;
  if (!liveTranslatorWin || liveTranslatorWin.isDestroyed()) return false;
  // Защита от конфликта: если пользователь сам переназначил Alt+Shift+K на другой хоткей — не перетираем его
  try {
    const hk = getHotkeys();
    const conflict = Object.values(hk || {}).some((v) => String(v || "").trim().toLowerCase() === LIVE_CLICKTHROUGH_ACCEL.toLowerCase());
    if (conflict) return false;
  } catch (_) {}
  try {
    const ok = globalShortcut.register(LIVE_CLICKTHROUGH_ACCEL, () => {
      if (!liveTranslatorWin || liveTranslatorWin.isDestroyed()) {
        unregisterLiveClickThroughShortcut();
        return;
      }
      setLiveClickThrough(!liveClickThroughLocked);
    });
    liveClickThroughShortcutRegistered = Boolean(ok);
    return liveClickThroughShortcutRegistered;
  } catch (_) {
    liveClickThroughShortcutRegistered = false;
    return false;
  }
}

function unregisterLiveClickThroughShortcut() {
  if (!liveClickThroughShortcutRegistered) return;
  liveClickThroughShortcutRegistered = false;
  try { globalShortcut.unregister(LIVE_CLICKTHROUGH_ACCEL); } catch (_) {}
}

function setLiveClickThrough(locked) {
  const next = Boolean(locked) && Boolean(liveTranslatorWin && !liveTranslatorWin.isDestroyed());
  liveClickThroughLocked = next;
  if (liveTranslatorWin && !liveTranslatorWin.isDestroyed()) {
    try {
      if (next) {
        liveTranslatorWin.setIgnoreMouseEvents(true, { forward: true });
      } else {
        liveTranslatorWin.setIgnoreMouseEvents(false);
      }
    } catch (_) {}
    pushLiveTranslateState();
  }
  try { updateTrayMenu(); } catch (_) {}
  return { ok: true, locked: liveClickThroughLocked };
}

function setLiveOverlayMode(enabled, { reposition = true } = {}) {
  const next = Boolean(enabled) && Boolean(liveCurrentRegion);
  liveOverlayMode = next;
  if (next && liveCurrentRegion && liveTranslatorWin && !liveTranslatorWin.isDestroyed()) {
    try {
      const targetW = Math.max(260, Math.round(liveCurrentRegion.width));
      const targetH = Math.max(72, Math.round(liveCurrentRegion.height));
      const clamped = clampBoundsToDisplay(
        Math.round(liveCurrentRegion.x),
        Math.round(liveCurrentRegion.y),
        targetW,
        targetH,
        { x: Math.round(liveCurrentRegion.x + targetW / 2), y: Math.round(liveCurrentRegion.y + targetH / 2) }
      );
      liveTranslatorWin.setBounds(clamped);
      stripNativeWindowFrame(liveTranslatorWin);
    } catch (_) {}
    try { if (liveRegionWin && !liveRegionWin.isDestroyed()) liveRegionWin.hide(); } catch (_) {}
  } else if (!next) {
    if (liveCurrentRegion && !liveHiddenByAppSwitch) {
      showLiveRegionOutline(liveCurrentRegion);
    }
    if (reposition && liveCurrentRegion && liveTranslatorWin && !liveTranslatorWin.isDestroyed()) {
      try {
        const b = liveTranslatorWin.getBounds();
        const disp = screen.getDisplayNearestPoint({
          x: Math.round(liveCurrentRegion.x + liveCurrentRegion.width / 2),
          y: Math.round(liveCurrentRegion.y + liveCurrentRegion.height / 2)
        });
        const wa = disp.workArea;
        const w = Math.max(260, b.width);
        const h = Math.max(76, Math.min(220, b.height));
        const x = Math.max(wa.x + 8, Math.min(Math.round(liveCurrentRegion.x), wa.x + wa.width - w - 8));
        let y = Math.round(liveCurrentRegion.y - h - 14);
        if (y < wa.y + 8) {
          y = Math.min(wa.y + wa.height - h - 8, Math.round(liveCurrentRegion.y + liveCurrentRegion.height + 14));
        }
        liveTranslatorWin.setBounds({ x, y, width: w, height: h });
        stripNativeWindowFrame(liveTranslatorWin);
      } catch (_) {}
    }
  }
  pushLiveTranslateState();
  return { ok: true, overlayMode: liveOverlayMode };
}

function flushLiveAiBalanceHistory(reason = "сессия") {
  if (liveAiUnflushedRub <= 0.00005) {
    liveAiUnflushedRub = 0;
    liveAiUnflushedCalls = 0;
    return;
  }
  const amount = Math.round(liveAiUnflushedRub * 10000) / 10000;
  const calls = Math.max(1, liveAiUnflushedCalls);
  const model = liveAiUnflushedModel || liveTrCore.LIVE_TRANSLATE_TEXT_MODEL;
  liveAiUnflushedRub = 0;
  liveAiUnflushedCalls = 0;
  try {
    addBalanceHistoryEntry({
      type: "spend",
      amount,
      balanceAfter: getRouterBalanceCache().value,
      source: "desktop",
      action: "Живой перевод экрана (ИИ)",
      model: friendlyModelName(model),
      detail: `${calls} обновл. (${reason})`
    });
  } catch (_) {}
}

function recordLiveAiSpend(stepCost, modelId) {
  const cost = Math.max(0, Number(stepCost) || 0);
  if (cost > 0) {
    liveAiSessionSpentRub = Math.round((liveAiSessionSpentRub + cost) * 100000) / 100000;
    liveAiUnflushedRub += cost;
    liveAiUnflushedCalls += 1;
    liveAiUnflushedModel = modelId || liveAiUnflushedModel;
    if (typeof getRouterBalanceCache().value === "number" && isFinite(getRouterBalanceCache().value)) {
      getRouterBalanceCache().value = Math.max(0, Math.round((getRouterBalanceCache().value - cost) * 10000) / 10000);
    }
  }
  if (!liveAiFlushTimer) {
    liveAiFlushTimer = setInterval(() => {
      flushLiveAiBalanceHistory("авто-сводка");
    }, 120000);
  }
  // Синхронизируем реальный баланс в фоне не чаще раза в 20 сек — 0 мс блокировки кадра!
  const now = Date.now();
  if (now - liveLastBalanceSyncAt >= 20000) {
    liveLastBalanceSyncAt = now;
    fetchRouterBalance(true).catch(() => {});
  }
}

function getNativeHwndInt(win) {
  try {
    if (!win || win.isDestroyed()) return 0;
    const buf = win.getNativeWindowHandle();
    if (!buf || buf.length < 4) return 0;
    return buf.length >= 8 ? Number(buf.readBigInt64LE(0)) : buf.readInt32LE(0);
  } catch (_) {
    return 0;
  }
}

function stopLiveVisWatcher() {
  if (liveVisTimer) {
    clearInterval(liveVisTimer);
    liveVisTimer = null;
  }
  liveHiddenByAppSwitch = false;
  liveTargetHwnd = 0;
}

let liveVisInFlight = false;

function startLiveVisWatcher() {
  if (liveVisTimer) clearInterval(liveVisTimer);
  liveHiddenByAppSwitch = false;
  liveVisInFlight = false;
  if (!liveTargetHwnd) return;
  liveVisTimer = setInterval(async () => {
    if (!liveTranslatorWin || liveTranslatorWin.isDestroyed() || !liveTargetHwnd) {
      stopLiveVisWatcher();
      return;
    }
    if (liveVisInFlight || !liveOcrReady) return;
    liveVisInFlight = true;
    try {
      const ownHwnd = getNativeHwndInt(liveTranslatorWin);
      const res = await sendLiveWorkerCmd(`VIS ${liveTargetHwnd} ${ownHwnd}\n`, 1200, false);
      if (!res || typeof res.vis !== "boolean") return;
      if (!res.vis && !liveHiddenByAppSwitch) {
        liveHiddenByAppSwitch = true;
        try { if (liveTranslatorWin && !liveTranslatorWin.isDestroyed()) liveTranslatorWin.hide(); } catch (_) {}
        try { if (liveRegionWin && !liveRegionWin.isDestroyed()) liveRegionWin.hide(); } catch (_) {}
      } else if (res.vis && liveHiddenByAppSwitch) {
        liveHiddenByAppSwitch = false;
        try { if (!liveOverlayMode && liveRegionWin && !liveRegionWin.isDestroyed()) liveRegionWin.showInactive(); } catch (_) {}
        try { if (liveTranslatorWin && !liveTranslatorWin.isDestroyed()) liveTranslatorWin.showInactive(); } catch (_) {}
      }
    } finally {
      liveVisInFlight = false;
    }
  }, 480);
}

function closeLiveRegionOutline() {
  if (liveRegionWin && !liveRegionWin.isDestroyed()) {
    try { liveRegionWin.close(); } catch (_) {}
  }
  liveRegionWin = null;
}

function showLiveRegionOutline(region) {
  if (!region || !region.width || !region.height) return;
  const pad = 3;
  const bx = Math.round(region.x) - pad;
  const by = Math.round(region.y) - pad;
  const bw = Math.max(16, Math.round(region.width) + pad * 2);
  const bh = Math.max(16, Math.round(region.height) + pad * 2);

  if (liveRegionWin && !liveRegionWin.isDestroyed()) {
    try {
      liveRegionWin.setBounds({ x: bx, y: by, width: bw, height: bh });
      liveRegionWin.showInactive();
    } catch (_) {}
    return;
  }

  liveRegionWin = new BrowserWindow({
    x: bx, y: by, width: bw, height: bh,
    frame: false,
    thickFrame: false,
    transparent: true,
    backgroundColor: "#00000000",
    resizable: false,
    movable: false,
    minimizable: false,
    maximizable: false,
    fullscreenable: false,
    focusable: false,
    skipTaskbar: true,
    alwaysOnTop: true,
    hasShadow: false,
    show: false
  });
  liveRegionWin.setAlwaysOnTop(true, "screen-saver", 1);
  liveRegionWin.setIgnoreMouseEvents(true, { forward: true });
  if (liveTrCore.supportsExcludeFromCapture(process.platform, os.release())) {
    try { liveRegionWin.setContentProtection(true); } catch (_) {}
  }
  stripNativeWindowFrame(liveRegionWin);
  const svgHtml = `<!DOCTYPE html><html><head><meta charset="UTF-8"><style>*{margin:0;padding:0;box-sizing:border-box;}html,body{width:100%;height:100%;background:transparent;overflow:hidden;}svg{display:block;width:100%;height:100%;}</style></head><body><svg xmlns="http://www.w3.org/2000/svg"><rect x="1" y="1" width="calc(100% - 2px)" height="calc(100% - 2px)" rx="4" ry="4" fill="none" stroke="rgba(125,211,252,0.24)" stroke-width="1.2" stroke-dasharray="4 18"/></svg></body></html>`;
  liveRegionWin.loadURL("data:text/html;charset=utf-8," + encodeURIComponent(svgHtml));
  liveRegionWin.webContents.once("did-finish-load", () => {
    if (liveRegionWin && !liveRegionWin.isDestroyed()) {
      try { liveRegionWin.showInactive(); } catch (_) {}
    }
  });
  liveRegionWin.on("closed", () => { liveRegionWin = null; });
}

function openLiveTranslatorWindow(region) {
  if (!region || !region.width || !region.height) return;
  if (captureSourceHwnd > 0) liveTargetHwnd = captureSourceHwnd;
  liveCurrentRegion = {
    x: Math.round(region.x),
    y: Math.round(region.y),
    width: Math.max(8, Math.round(region.width)),
    height: Math.max(8, Math.round(region.height))
  };
  liveOverlayMode = false;
  liveTypewriterTracker.reset();
  liveVisionTypewriterTracker.reset();
  liveSessionContextLines = [];
  showLiveRegionOutline(liveCurrentRegion);
  const initLimit = (typeof getAppConfig().liveTranslateAiLimitRub === "number" && isFinite(getAppConfig().liveTranslateAiLimitRub))
    ? Math.max(0, getAppConfig().liveTranslateAiLimitRub)
    : 5;
  liveSessionLimitRub = initLimit;
  fetchRouterBalance(false).catch(() => {});
  if (!getRouterModelsCache().items || getRouterModelsCache().items.length === 0) {
    fetchRouterModelsCatalog(false).catch(() => {});
  }
  if (liveTranslatorWin && !liveTranslatorWin.isDestroyed()) {
    if (liveClickThroughLocked) setLiveClickThrough(false);
    liveTranslatorWin.webContents.send("init-payload", {
      region: liveCurrentRegion,
      balance: getRouterBalanceCache().value,
      aiLimitRub: liveSessionLimitRub,
      aiSpentRub: liveAiSessionSpentRub,
      excludeCapture: liveTranslatorExcludeCapture,
      visionModel: liveTrCore.resolveLiveVisionModel(getAppConfig().liveTranslateVisionModel)
    });
    bringWindowAboveEverything(liveTranslatorWin, true);
    registerLiveClickThroughShortcut();
    startLiveVisWatcher();
    return;
  }
  liveAiSessionSpentRub = 0;
  liveAiUnflushedRub = 0;
  liveAiUnflushedCalls = 0;
  const disp = screen.getDisplayNearestPoint({ x: Math.round(region.x + region.width / 2), y: Math.round(region.y + region.height / 2) });
  const wa = disp.workArea;
  const w = Math.max(310, Math.min(480, Math.round(region.width + 24)));
  const h = 136;
  let x = Math.max(wa.x + 8, Math.min(Math.round(region.x), wa.x + wa.width - w - 8));
  // Ставим окно ВЫШЕ выделенной области (с запасом 16px), чтобы оно не наезжало на чат; вниз — только если сверху совсем нет места
  let y = Math.round(region.y - h - 16);
  if (y < wa.y + 8) {
    y = Math.min(wa.y + wa.height - h - 8, Math.round(region.y + region.height + 14));
  }

  liveTranslatorWin = new BrowserWindow({
    x, y, width: w, height: h,
    minWidth: 260, minHeight: 72,
    title: "Живой перевод экрана — Vektor AI",
    frame: false,
    thickFrame: false,
    transparent: true,
    backgroundColor: "#00000000",
    resizable: true,
    maximizable: false,
    fullscreenable: false,
    skipTaskbar: false,
    alwaysOnTop: true,
    hasShadow: false,
    show: false,
    icon: getAssetPath("icon.png"),
    webPreferences: {
      preload: path.join(appDir, "preload.js"),
      contextIsolation: true,
      nodeIntegration: false
    }
  });
  liveTranslatorWin.setAlwaysOnTop(true, "screen-saver", 2);
  // Windows 10 19041+ / Windows 11: WDA_EXCLUDEFROMCAPTURE — BitBlt видит оригинал сквозь окно без моргания setOpacity(0)!
  liveTranslatorExcludeCapture = false;
  if (liveTrCore.supportsExcludeFromCapture(process.platform, os.release())) {
    try {
      liveTranslatorWin.setContentProtection(true);
      liveTranslatorExcludeCapture = true;
    } catch (_) {
      liveTranslatorExcludeCapture = false;
    }
  }
  stripNativeWindowFrame(liveTranslatorWin);
  liveTranslatorWin.loadFile(path.join(appDir, "ui", "live-translator.html"));
  liveTranslatorWin.webContents.once("did-finish-load", () => {
    if (liveTranslatorWin && !liveTranslatorWin.isDestroyed()) {
      liveTranslatorWin.webContents.send("init-payload", {
        region: liveCurrentRegion,
        balance: getRouterBalanceCache().value,
        aiLimitRub: liveSessionLimitRub,
        aiSpentRub: liveAiSessionSpentRub,
        excludeCapture: liveTranslatorExcludeCapture,
        visionModel: liveTrCore.resolveLiveVisionModel(getAppConfig().liveTranslateVisionModel)
      });
      bringWindowAboveEverything(liveTranslatorWin, true);
      registerLiveClickThroughShortcut();
      startLiveVisWatcher();
    }
  });
  liveTranslatorWin.on("closed", () => {
    liveTranslatorWin = null;
    if (liveAiFlushTimer) {
      clearInterval(liveAiFlushTimer);
      liveAiFlushTimer = null;
    }
    flushLiveAiBalanceHistory("закрытие окна");
    unregisterLiveClickThroughShortcut();
    liveClickThroughLocked = false;
    liveOverlayMode = false;
    liveCurrentRegion = null;
    liveTranslatorExcludeCapture = false;
    liveTypewriterTracker.reset();
    liveVisionTypewriterTracker.reset();
    liveSessionContextLines = [];
    stopLiveVisWatcher();
    closeLiveRegionOutline();
    stopLiveOcrWorker();
    try { updateTrayMenu(); } catch (_) {}
  });
}

let liveOcrProc = null;
let liveOcrReady = false;
let liveOcrBuf = "";
let liveOcrPending = null;

function stopLiveOcrWorker() {
  if (liveOcrPending) {
    try { liveOcrPending.resolve({ error: "Окно закрыто" }); } catch (_) {}
    liveOcrPending = null;
  }
  if (liveOcrProc) {
    try { liveOcrProc.stdin.write("QUIT\n"); } catch (_) {}
    try { liveOcrProc.kill(); } catch (_) {}
    liveOcrProc = null;
  }
  liveOcrReady = false;
  liveOcrBuf = "";
}

function ensureLiveOcrWorker() {
  if (liveOcrProc && !liveOcrProc.killed && liveOcrReady) {
    return Promise.resolve(true);
  }
  return new Promise((resolve) => {
    stopLiveOcrWorker();
    const psPath = getHelperPath("live-ocr-worker.ps1");
    if (!fs.existsSync(psPath)) return resolve(false);
    try {
      const proc = spawn("powershell.exe", ["-NoProfile", "-ExecutionPolicy", "Bypass", "-File", psPath], {
        windowsHide: true,
        stdio: ["pipe", "pipe", "ignore"]
      });
      liveOcrProc = proc;
      liveOcrBuf = "";
      let settled = false;
      const readyTm = setTimeout(() => {
        if (!settled) { settled = true; resolve(false); }
      }, 6000);

      proc.stdout.on("data", (chunk) => {
        liveOcrBuf += chunk.toString("utf8");
        let idx;
        while ((idx = liveOcrBuf.indexOf("\n")) >= 0) {
          const line = liveOcrBuf.slice(0, idx).trim();
          liveOcrBuf = liveOcrBuf.slice(idx + 1);
          if (!line) continue;
          let obj = null;
          try { obj = JSON.parse(line); } catch (_) {}
          if (!obj) continue;
          if (obj.ready) {
            liveOcrReady = true;
            if (!settled) { settled = true; clearTimeout(readyTm); resolve(true); }
            continue;
          }
          if (liveOcrPending) {
            const p = liveOcrPending;
            liveOcrPending = null;
            clearTimeout(p.tm);
            p.resolve(obj);
          }
        }
      });
      proc.on("exit", () => {
        if (liveOcrProc === proc) {
          liveOcrProc = null;
          liveOcrReady = false;
        }
        if (!settled) { settled = true; clearTimeout(readyTm); resolve(false); }
        if (liveOcrPending) {
          const p = liveOcrPending;
          liveOcrPending = null;
          clearTimeout(p.tm);
          p.resolve({ error: "Воркер OCR перезапускается..." });
        }
      });
    } catch (_) {
      resolve(false);
    }
  });
}

let liveWorkerChain = Promise.resolve();

function sendLiveWorkerCmd(cmdLine, timeoutMs = 5000, restartOnTimeout = false) {
  const run = async () => {
    const ok = await ensureLiveOcrWorker();
    if (!ok || !liveOcrProc || liveOcrProc.killed) {
      return { error: "Не удалось запустить модуль OCR" };
    }
    return await new Promise((resolve) => {
      const tm = setTimeout(() => {
        if (liveOcrPending) {
          liveOcrPending = null;
          if (restartOnTimeout) stopLiveOcrWorker();
          resolve({ error: "Таймаут распознавания области" });
        }
      }, timeoutMs);
      liveOcrPending = { resolve, tm };
      try {
        liveOcrProc.stdin.write(cmdLine);
      } catch (_) {
        clearTimeout(tm);
        liveOcrPending = null;
        if (restartOnTimeout) stopLiveOcrWorker();
        resolve({ error: "Сбой канала OCR" });
      }
    });
  };
  const next = liveWorkerChain.then(run, run);
  liveWorkerChain = next.catch(() => {});
  return next;
}

function queryLiveOcrWorker(physRect, force = false, ocrLang = "en", bgMode = "auto") {
  const safeLang = liveTrCore.normalizeLiveOcrLang(ocrLang, "ru");
  const safeBg = liveTrCore.normalizeLiveBgMode(bgMode);
  const cmd = `${Math.round(physRect.x)} ${Math.round(physRect.y)} ${Math.max(8, Math.round(physRect.width))} ${Math.max(8, Math.round(physRect.height))} ${force ? 1 : 0} ${safeLang} ${safeBg}\n`;
  return sendLiveWorkerCmd(cmd, 6500, true);
}

async function queryLiveOcrInstalledLangs(force = false) {
  if (!force && liveOcrLangsCache && Array.isArray(liveOcrLangsCache.installedCodes)) {
    return liveOcrLangsCache;
  }
  const res = await sendLiveWorkerCmd("LANGS\n", 5000, false);
  if (res && res.ok) {
    liveOcrLangsCache = {
      ok: true,
      installedCodes: Array.isArray(res.installedCodes) ? res.installedCodes : [],
      langs: Array.isArray(res.langs) ? res.langs : [],
      supported: liveTrCore.SUPPORTED_OCR_LANGS
    };
    return liveOcrLangsCache;
  }
  return {
    ok: false,
    installedCodes: ["en", "ru"],
    langs: [],
    supported: liveTrCore.SUPPORTED_OCR_LANGS
  };
}

async function translateTextFreeSimple(rawText, provider = "google", targetLang = "ru") {
  const raw = String(rawText || "").trim();
  if (!raw) return { ok: false, error: "Пустой текст" };
  const tl = ["ru", "en", "uk", "de"].includes(targetLang) ? targetLang : "ru";
  const uaHeaders = {
    "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
    "Accept": "application/json, text/plain, */*",
    "Content-Type": "application/x-www-form-urlencoded;charset=UTF-8"
  };

  const doPost = async (url, body) => {
    const fetchFn = (typeof net !== "undefined" && net && typeof net.fetch === "function") ? net.fetch.bind(net) : fetch;
    const ctrl = new AbortController();
    const tm = setTimeout(() => ctrl.abort(), 4500);
    try {
      const r = await fetchFn(url, { method: "POST", headers: uaHeaders, body, signal: ctrl.signal });
      clearTimeout(tm);
      if (!r.ok) return null;
      return await r.text();
    } catch (_) {
      clearTimeout(tm);
      // Повтор через встроенный Node fetch если net.fetch не сработал
      if (fetchFn !== fetch) {
        try {
          const ctrl2 = new AbortController();
          const tm2 = setTimeout(() => ctrl2.abort(), 4500);
          const r2 = await fetch(url, { method: "POST", headers: uaHeaders, body, signal: ctrl2.signal });
          clearTimeout(tm2);
          if (r2.ok) return await r2.text();
        } catch (_2) {}
      }
      return null;
    }
  };

  const tryGoogleGtx = async () => {
    const txt = await doPost(
      `https://translate.googleapis.com/translate_a/single?client=gtx&sl=auto&tl=${tl}&dt=t`,
      "q=" + encodeURIComponent(raw.slice(0, 4000))
    );
    if (!txt) return null;
    try {
      const j = JSON.parse(txt);
      if (Array.isArray(j) && Array.isArray(j[0])) {
        const tr = j[0].map((s) => (Array.isArray(s) ? s[0] : "")).join("").trim();
        if (tr) return { ok: true, translation: tr, provider: "google" };
      }
    } catch (_) {}
    return null;
  };

  const tryGoogleC5 = async () => {
    const txt = await doPost(
      `https://clients5.google.com/translate_a/t?client=dict-chrome-ex&sl=auto&tl=${tl}`,
      "q=" + encodeURIComponent(raw.slice(0, 4000))
    );
    if (!txt) return null;
    try {
      const j = JSON.parse(txt);
      if (Array.isArray(j) && j.length) {
        const tr = Array.isArray(j[0])
          ? j.map((row) => (Array.isArray(row) ? row[0] : String(row || ""))).join("").trim()
          : j.join("").trim();
        if (tr) return { ok: true, translation: tr, provider: "google" };
      }
    } catch (_) {}
    return null;
  };

  const tryYandex = async () => {
    const txt = await doPost(
      `https://translate.yandex.net/api/v1/tr.json/translate?srv=browser_video_translation&lang=${tl}`,
      "text=" + encodeURIComponent(raw.slice(0, 4000))
    );
    if (!txt) return null;
    try {
      const j = JSON.parse(txt);
      if (j && Array.isArray(j.text) && j.text.length) {
        const tr = j.text.join("\n").trim();
        if (tr) return { ok: true, translation: tr, provider: "yandex" };
      }
    } catch (_) {}
    return null;
  };

  const order = provider === "yandex"
    ? [tryYandex, tryGoogleGtx, tryGoogleC5]
    : [tryGoogleGtx, tryGoogleC5, tryYandex];

  for (const fn of order) {
    const res = await fn();
    if (res && res.ok) return res;
  }
  return { ok: false, error: "Переводчик временно недоступен (проверьте интернет)" };
}


  function registerIpc({ runWindowsOcrOnDataUrl } = {}) {
  // ==================== V4.2 IPC: БУФЕР, ЖИВОЙ ПЕРЕВОД, РАСКЛАДКА, YOUTUBE, EXCEL, RAG ====================
  ipcMain.handle("clipboard-history-get", () => {
    loadClipboardHistory();
    pollClipboardOnce();
    syncCurrentClipboardSigs();
    if (clipboardWatcherActive) scheduleNextClipboardPoll(true);
    return {
      ok: true,
      items: serializeClipboardItemsForUi(),
      paused: Boolean(clipboardHistoryPaused),
      hotkey: String((getHotkeys && getHotkeys().clipboardHistory) || "Alt+V")
    };
  });
  ipcMain.handle("clipboard-history-copy", (_ev, { id } = {}) => {
    const it = clipboardHistoryItems.find((x) => x.id === id);
    if (!it) return { ok: false, error: "Запись не найдена" };
    if (it.kind === "text") {
      clipboardLastTextSig = it.text;
      clipboardLastImgSig = "";
      clipboard.writeText(it.text);
    } else if (it.kind === "image") {
      try {
        const imgPath = getClipboardImageFullPath(it.imageFile);
        let ni = null;
        if (imgPath && fs.existsSync(imgPath)) {
          ni = nativeImage.createFromPath(imgPath);
        } else if (it.dataUrl) {
          ni = nativeImage.createFromDataURL(it.dataUrl);
        }
        if (ni && !ni.isEmpty()) {
          clipboardLastImgSig = computeFastImageSig(ni) || it.sig || "";
          clipboardLastTextSig = "";
          clipboard.writeImage(ni);
        }
      } catch (_) {}
    }
    broadcastClipboardHistory();
    return { ok: true, items: serializeClipboardItemsForUi() };
  });
  ipcMain.handle("clipboard-history-copy-text", (_ev, { text = "" } = {}) => {
    const clean = String(text || "").trim();
    if (!clean) return { ok: false, error: "Пустой текст" };
    clipboardLastTextSig = clean;
    clipboardLastImgSig = "";
    clipboard.writeText(clean);
    pushClipboardEntry({ kind: "text", text: clean });
    return { ok: true, items: serializeClipboardItemsForUi() };
  });
  ipcMain.handle("clipboard-history-toggle-pause", () => {
    clipboardHistoryPaused = !clipboardHistoryPaused;
    if (!clipboardHistoryPaused) {
      try {
        clipboardLastTextSig = clipboard.readText() || "";
        const fmts = clipboard.availableFormats();
        if (Array.isArray(fmts) && fmts.some((f) => /^image\//i.test(f))) {
          const img = clipboard.readImage();
          if (img && !img.isEmpty()) clipboardLastImgSig = computeFastImageSig(img);
        }
      } catch (_) {}
    }
    if (clipboardHistoryWin && !clipboardHistoryWin.isDestroyed()) {
      try { clipboardHistoryWin.webContents.send("clipboard-history-state", { paused: clipboardHistoryPaused }); } catch (_) {}
    }
    return { ok: true, paused: Boolean(clipboardHistoryPaused) };
  });
  async function readClipboardItemImageDataUrl(it) {
    if (!it || it.kind !== "image") return null;
    if (it.imageFile) {
      const imgPath = getClipboardImageFullPath(it.imageFile);
      if (imgPath && fs.existsSync(imgPath)) {
        const buf = await fs.promises.readFile(imgPath);
        const mime = clipboardStore.getClipboardImageMimeByPath(imgPath);
        if (buf && buf.length) {
          return { dataUrl: `data:${mime};base64,${buf.toString("base64")}`, buf, ext: mime === "image/jpeg" ? "jpg" : "png", width: it.width || 0, height: it.height || 0 };
        }
      }
    }
    if (it.dataUrl) {
      return { dataUrl: it.dataUrl, buf: null, ext: "png", width: it.width || 0, height: it.height || 0 };
    }
    return null;
  }
  ipcMain.handle("clipboard-history-get-full-image", async (_ev, { id } = {}) => {
    const it = clipboardHistoryItems.find((x) => x.id === id);
    const imgObj = await readClipboardItemImageDataUrl(it);
    if (!imgObj) return { ok: false, error: "Изображение не найдено" };
    return { ok: true, dataUrl: imgObj.dataUrl, width: imgObj.width, height: imgObj.height };
  });
  ipcMain.handle("clipboard-history-ocr", async (_ev, { id } = {}) => {
    const it = clipboardHistoryItems.find((x) => x.id === id);
    const imgObj = await readClipboardItemImageDataUrl(it);
    if (!imgObj || !imgObj.dataUrl) return { ok: false, error: "Изображение не найдено" };
    const ocrRes = await runWindowsOcrOnDataUrl(imgObj.dataUrl);
    if (!ocrRes || !ocrRes.ok) return { ok: false, error: (ocrRes && ocrRes.error) || "Ошибка распознавания" };
    const text = String(ocrRes.text || "").trim();
    if (text) {
      clipboardLastTextSig = text;
      clipboardLastImgSig = "";
      clipboard.writeText(text);
      pushClipboardEntry({ kind: "text", text });
    }
    return { ok: true, text, empty: !text, items: serializeClipboardItemsForUi() };
  });
  ipcMain.handle("clipboard-history-ocr-ai", async (_ev, { id, draftText = "" } = {}) => {
    const it = clipboardHistoryItems.find((x) => x.id === id);
    const imgObj = await readClipboardItemImageDataUrl(it);
    if (!imgObj || !imgObj.dataUrl) return { ok: false, error: "Изображение не найдено" };
    const gwCreds = ruGateways.resolveGatewayCredentials(getAppConfig(), DEFAULT_DEEPSEEK_KEY, DEFAULT_ROUTER_URL);
    const apiKey = gwCreds.apiKey;
    const apiUrl = gwCreds.apiUrl;
    if (!apiKey) return { ok: false, error: `Укажите API-ключ ${gwCreds.meta.name} в настройках для улучшения через ИИ` };
    const cfgModel = String(getAppConfig().deepseekModel || "").trim().replace(/^routerai:/i, "");
    const rawUsedModel = /gemini|gpt-4o|gpt-4\.1|gpt-5|claude|qwen.*vl|vision|pixtral/i.test(cfgModel)
      ? cfgModel
      : "google/gemini-3-flash-preview";
    const usedModel = ruGateways.normalizeModelIdForGateway(rawUsedModel, gwCreds.id);
    const draft = String(draftText || "").trim();
    const prompt = draft
      ? `Распознай ВЕСЬ текст с этого изображения максимально точно, исправив любые ошибки OCR, сохраняя абзацы, списки и структуру. Выведи ТОЛЬКО чистый распознанный текст без комментариев и заголовков.\n\nЧерновик быстрого OCR (только для справки, доверяй изображению):\n${draft.slice(0, 3000)}`
      : "Распознай ВЕСЬ текст с этого изображения максимально точно, сохраняя абзацы, списки и структуру. Выведи ТОЛЬКО чистый распознанный текст без комментариев и заголовков.";
    try {
      const ctrl = new AbortController();
      const tm = setTimeout(() => ctrl.abort(), 30000);
      const resp = await fetch(apiUrl, {
        method: "POST",
        signal: ctrl.signal,
        headers: {
          "Content-Type": "application/json",
          "Authorization": `Bearer ${apiKey}`
        },
        body: JSON.stringify({
          model: usedModel,
          temperature: 0,
          max_tokens: 4096,
          messages: [
            {
              role: "user",
              content: [
                { type: "text", text: prompt },
                { type: "image_url", image_url: { url: imgObj.dataUrl } }
              ]
            }
          ]
        })
      });
      clearTimeout(tm);
      if (!resp.ok) {
        const errTxt = await resp.text().catch(() => "");
        return { ok: false, error: `Ошибка ИИ (${resp.status}): ${errTxt.slice(0, 120) || "попробуйте ещё раз"}` };
      }
      const data = await resp.json().catch(() => null);
      const cleanText = String(data && data.choices && data.choices[0] && data.choices[0].message && data.choices[0].message.content || "").trim();
      if (!cleanText) return { ok: false, error: "ИИ не нашёл текст на изображении" };
      const cost = Number(data && data.usage && data.usage.cost);
      if (isFinite(cost) && cost > 0.00005) {
        addBalanceHistoryEntry({
          type: "spend",
          feature: "tools",
          amount: cost,
          action: "Текст со скриншота (ИИ)",
          model: friendlyModelName(usedModel),
          detail: cleanText.slice(0, 90)
        });
      }
      clipboardLastTextSig = cleanText;
      clipboardLastImgSig = "";
      clipboard.writeText(cleanText);
      pushClipboardEntry({ kind: "text", text: cleanText });
      return { ok: true, text: cleanText, model: friendlyModelName(usedModel), items: serializeClipboardItemsForUi() };
    } catch (e) {
      return { ok: false, error: (e && e.name === "AbortError") ? "Превышено время ожидания ИИ" : ((e && e.message) || "Ошибка соединения") };
    }
  });
  ipcMain.handle("clipboard-history-open-preview", async (_ev, { id } = {}) => {
    const it = clipboardHistoryItems.find((x) => x.id === id);
    const imgObj = await readClipboardItemImageDataUrl(it);
    if (!imgObj || !imgObj.dataUrl) return { ok: false, error: "Изображение не найдено" };
    if (clipboardPreviewWin && !clipboardPreviewWin.isDestroyed()) {
      try { clipboardPreviewWin.close(); } catch (_) {}
      clipboardPreviewWin = null;
    }
    const disp = screen.getDisplayNearestPoint(screen.getCursorScreenPoint());
    const b = disp.bounds;
    const isCurrent = Boolean(clipboardLastImgSig && it.sig && it.sig === clipboardLastImgSig);
    clipboardPreviewWin = new BrowserWindow({
      x: b.x,
      y: b.y,
      width: b.width,
      height: b.height,
      title: "Просмотр изображения — Vektor AI",
      frame: false,
      thickFrame: false,
      transparent: true,
      backgroundColor: "#00000000",
      resizable: false,
      movable: false,
      minimizable: false,
      maximizable: false,
      fullscreenable: false,
      skipTaskbar: true,
      alwaysOnTop: true,
      hasShadow: false,
      show: false,
      webPreferences: {
        preload: path.join(appDir, "preload.js"),
        contextIsolation: true,
        nodeIntegration: false
      }
    });
    clipboardPreviewWin.setAlwaysOnTop(true, "screen-saver", 3);
    stripNativeWindowFrame(clipboardPreviewWin);
    clipboardPreviewWin.loadFile(path.join(appDir, "ui", "clipboard-preview.html"));
    clipboardPreviewWin.webContents.once("did-finish-load", () => {
      if (clipboardPreviewWin && !clipboardPreviewWin.isDestroyed()) {
        clipboardPreviewWin.webContents.send("init-payload", {
          id: it.id,
          dataUrl: imgObj.dataUrl,
          width: imgObj.width,
          height: imgObj.height,
          isCurrent
        });
        clipboardPreviewWin.show();
        clipboardPreviewWin.focus();
      }
    });
    clipboardPreviewWin.on("closed", () => { clipboardPreviewWin = null; });
    return { ok: true };
  });
  ipcMain.on("clipboard-preview-trigger-ocr", (_ev, { id } = {}) => {
    if (clipboardPreviewWin && !clipboardPreviewWin.isDestroyed()) {
      try { clipboardPreviewWin.close(); } catch (_) {}
      clipboardPreviewWin = null;
    }
    if (clipboardHistoryWin && !clipboardHistoryWin.isDestroyed()) {
      bringWindowAboveEverything(clipboardHistoryWin, true);
      try { clipboardHistoryWin.webContents.send("clipboard-history-trigger-ocr", { id }); } catch (_) {}
    }
  });
  ipcMain.handle("clipboard-history-save-image", async (_ev, { id } = {}) => {
    const it = clipboardHistoryItems.find((x) => x.id === id);
    const imgObj = await readClipboardItemImageDataUrl(it);
    if (!imgObj || !imgObj.dataUrl) return { ok: false, error: "Изображение не найдено" };
    const ext = imgObj.ext === "jpg" ? "jpg" : "png";
    const defaultName = `vektor-clip-${new Date().toISOString().slice(0, 19).replace(/[:T]/g, "-")}.${ext}`;
    const parentWin = (clipboardHistoryWin && !clipboardHistoryWin.isDestroyed()) ? clipboardHistoryWin : undefined;
    const dlg = await dialog.showSaveDialog(parentWin, {
      title: "Сохранить изображение из буфера",
      defaultPath: path.join(app.getPath("pictures") || app.getPath("desktop"), defaultName),
      filters: [
        { name: ext === "jpg" ? "JPEG изображение" : "PNG изображение", extensions: [ext] },
        { name: "Все файлы", extensions: ["*"] }
      ]
    });
    if (!dlg || dlg.canceled || !dlg.filePath) return { ok: false, canceled: true };
    let outBuf = imgObj.buf;
    if (!outBuf) {
      const m = String(imgObj.dataUrl).match(/^data:image\/[^;]+;base64,(.+)$/i);
      outBuf = m ? Buffer.from(m[1], "base64") : null;
    }
    if (!outBuf || !outBuf.length) return { ok: false, error: "Не удалось прочитать данные изображения" };
    await fs.promises.writeFile(dlg.filePath, outBuf);
    return { ok: true, filePath: dlg.filePath };
  });
  ipcMain.handle("clipboard-history-pin", (_ev, { id } = {}) => {
    const it = clipboardHistoryItems.find((x) => x.id === id);
    if (it) {
      it.pinned = !it.pinned;
      scheduleSaveClipboardHistory();
      broadcastClipboardHistory();
    }
    return { ok: true, items: serializeClipboardItemsForUi() };
  });
  ipcMain.handle("clipboard-history-delete", (_ev, { id } = {}) => {
    const removed = clipboardHistoryItems.filter((x) => x.id === id);
    clipboardHistoryItems = clipboardHistoryItems.filter((x) => x.id !== id);
    if (removed.length) deleteClipboardImageFilesAsync(removed);
    scheduleSaveClipboardHistory();
    broadcastClipboardHistory();
    return { ok: true, items: serializeClipboardItemsForUi() };
  });
  ipcMain.handle("clipboard-history-clear", () => {
    const removed = clipboardHistoryItems.filter((x) => !x.pinned);
    clipboardHistoryItems = clipboardHistoryItems.filter((x) => x.pinned);
    if (removed.length) deleteClipboardImageFilesAsync(removed);
    scheduleSaveClipboardHistory();
    broadcastClipboardHistory();
    setImmediate(() => { runClipboardImagesDirCleanupAsync().catch(() => {}); });
    return { ok: true, items: serializeClipboardItemsForUi() };
  });
  ipcMain.on("clipboard-history-paste", async (_ev, { id } = {}) => {
    const it = clipboardHistoryItems.find((x) => x.id === id);
    if (!it) return;
    if (it.kind === "text") {
      clipboardLastTextSig = it.text;
      clipboard.writeText(it.text);
    } else if (it.kind === "image") {
      try {
        const imgPath = getClipboardImageFullPath(it.imageFile);
        let ni = null;
        if (imgPath && fs.existsSync(imgPath)) {
          ni = nativeImage.createFromPath(imgPath);
        } else if (it.dataUrl) {
          ni = nativeImage.createFromDataURL(it.dataUrl);
        }
        if (ni && !ni.isEmpty()) {
          clipboardLastImgSig = computeFastImageSig(ni) || it.sig || "";
          clipboard.writeImage(ni);
        } else {
          clipboardLastImgSig = it.sig || "";
        }
      } catch (_) {}
    }
    await sendCtrlVToHwnd(clipboardSourceHwnd);
  });
  ipcMain.on("clipboard-history-action", (_ev, { id, action } = {}) => {
    const it = clipboardHistoryItems.find((x) => x.id === id);
    if (!it) return;
    const cursor = screen.getCursorScreenPoint();
    if (action === "f8") {
      const win = openAgentWindow(false, { keepCurrentTab: true });
      if (win && !win.isDestroyed()) {
        const sendPayload = async () => {
          if (!win || win.isDestroyed()) return;
          bringWindowAboveEverything(win, true);
          if (it.kind === "text") {
            win.webContents.send("agent-new-chat-insert", { text: it.text });
          } else if (it.kind === "image") {
            let imgDataUrl = it.dataUrl || "";
            if (!imgDataUrl && it.imageFile) {
              try {
                const imgPath = getClipboardImageFullPath(it.imageFile);
                if (imgPath && fs.existsSync(imgPath)) {
                  const buf = await fs.promises.readFile(imgPath);
                  const mime = clipboardStore.getClipboardImageMimeByPath(imgPath);
                  if (buf && buf.length) imgDataUrl = `data:${mime};base64,${buf.toString("base64")}`;
                }
              } catch (_) {}
            }
            if (imgDataUrl && win && !win.isDestroyed()) {
              win.webContents.send("agent-new-chat-insert", { text: "", imageDataUrl: imgDataUrl });
            }
          }
        };
        const meta = cardMeta.get(win.id);
        if (meta && meta.loaded) sendPayload();
        else win.webContents.once("did-finish-load", () => setTimeout(() => { sendPayload(); }, 120));
      }
      return;
    }
    if (it.kind === "text" && (action === "translate" || action === "explain")) {
      openCardWindow({ type: action, text: it.text, cursor });
    }
  });

const liveFreeLineCache = liveTrCore.createLiveLineCache(500);
const liveAiTextLineCache = liveTrCore.createLiveLineCache(600);

function splitGameChatPrefix(line) {
  return liveTrCore.splitGameChatPrefix(line);
}

async function translateLinesMultilingual(lines, provider = "google", targetLang = "ru", style = "games") {
  const results = new Array(lines.length);
  const toFetch = [];
  let usedProvider = provider;
  let fallbackUsed = false;
  const effStyle = liveTrCore.normalizeLiveStyle(style);
  const ns = `${provider}|${targetLang}|${effStyle}`;

  for (let i = 0; i < lines.length; i++) {
    const { prefix, body } = splitGameChatPrefix(lines[i]);
    if (!body || !/[a-zA-Zа-яА-ЯёЁ\u00C0-\u024F\u0400-\u04FF\u0100-\u017F\u3040-\u30FF\u4E00-\u9FFF\uAC00-\uD7AF]/.test(body)) {
      results[i] = prefix + body;
      continue;
    }
    const cached = liveFreeLineCache.lookup(ns, body);
    if (cached !== null) {
      results[i] = prefix + cached;
      continue;
    }
    const preppedBody = liveTrCore.expandGameSlangForFreeTranslate(body, effStyle);
    toFetch.push({ i, prefix, rawBody: body, preppedBody });
  }

  let anyOk = results.some((r) => typeof r === "string");
  let lastErr = "";

  // Переводим новые строки параллельно (по 4 за раз), авто-фоллбэк Google <-> Яндекс внутри translateTextFreeSimple
  for (let k = 0; k < toFetch.length; k += 4) {
    const chunk = toFetch.slice(k, k + 4);
    await Promise.all(chunk.map(async (item) => {
      const tr = await translateTextFreeSimple(item.preppedBody, provider, targetLang);
      if (tr && tr.ok && tr.translation) {
        anyOk = true;
        if (tr.provider) {
          if (tr.provider !== provider) fallbackUsed = true;
          usedProvider = tr.provider;
        }
        const cleanTr = String(tr.translation).replace(/\r?\n+/g, " ").trim();
        liveFreeLineCache.store(ns, item.rawBody, cleanTr);
        results[item.i] = item.prefix + cleanTr;
      } else {
        lastErr = (tr && tr.error) || lastErr;
        results[item.i] = item.prefix + item.rawBody;
      }
    }));
  }

  if (!anyOk && toFetch.length > 0) {
    return { ok: false, error: lastErr || "Ошибка перевода" };
  }
  return { ok: true, translation: results.join("\n"), provider: usedProvider, fallbackUsed };
}

async function withLiveSelfHidden(dipRect, fn) {
  // На Windows 10 19041+ / Windows 11 включён setContentProtection(true) (WDA_EXCLUDEFROMCAPTURE):
  // BitBlt видит оригинал прямо сквозь окно без setOpacity(0) и без моргания!
  if (liveTranslatorExcludeCapture) {
    return await fn();
  }
  let hidSelf = false;
  try {
    if (liveTranslatorWin && !liveTranslatorWin.isDestroyed()) {
      const wb = liveTranslatorWin.getBounds();
      const overlaps = !(wb.x + wb.width < dipRect.x || wb.x > dipRect.x + dipRect.width || wb.y + wb.height < dipRect.y || wb.y > dipRect.y + dipRect.height);
      if (overlaps) {
        liveTranslatorWin.setOpacity(0);
        hidSelf = true;
        await new Promise((r) => setTimeout(r, 20));
      }
    }
  } catch (_) {}
  try {
    return await fn();
  } finally {
    if (hidSelf && liveTranslatorWin && !liveTranslatorWin.isDestroyed()) {
      try { liveTranslatorWin.setOpacity(1); } catch (_) {}
    }
  }
}

  ipcMain.handle("live-translate-get-ocr-langs", async () => {
    return await queryLiveOcrInstalledLangs(false);
  });

  ipcMain.handle("live-translate-extend-limit", (_ev, { addRub = 5 } = {}) => {
    const inc = Math.max(1, Math.min(200, Number(addRub) || 5));
    const base = Math.max(liveSessionLimitRub > 0 ? liveSessionLimitRub : 0, liveAiSessionSpentRub);
    liveSessionLimitRub = Math.round((base + inc) * 100) / 100;
    pushLiveTranslateState();
    return { ok: true, limitRub: liveSessionLimitRub, spentRub: liveAiSessionSpentRub, balance: getRouterBalanceCache().value };
  });

  ipcMain.handle("live-translate-set-overlay", (_ev, { enabled } = {}) => {
    return setLiveOverlayMode(Boolean(enabled), { reposition: true });
  });

  ipcMain.handle("live-translate-set-lock", (_ev, { locked } = {}) => {
    return setLiveClickThrough(Boolean(locked));
  });

  ipcMain.on("live-translate-flush-spend", (_ev, { reason } = {}) => {
    flushLiveAiBalanceHistory(String(reason || "пауза").slice(0, 40));
  });

  ipcMain.handle("live-translate-tick", async (_ev, {
    region,
    provider = "google",
    targetLang = "ru",
    ocrLang = "",
    bgMode = "auto",
    style = "games",
    contextHint = "",
    prevOrigNorm = "",
    force = false
  } = {}) => {
    if (!region || !region.width || !region.height) return { error: "Не задана область" };
    if (liveHiddenByAppSwitch) return { unchanged: true };

    const effProvider = liveTrCore.normalizeLiveProvider(provider);
    const effBgMode = liveTrCore.normalizeLiveBgMode(bgMode);
    const effStyle = liveTrCore.normalizeLiveStyle(style);
    const effOcrLang = liveTrCore.normalizeLiveOcrLang(ocrLang, targetLang);
    const cleanHint = String(contextHint || "").replace(/\s+/g, " ").trim().slice(0, 80);

    const dipRect = {
      x: Math.round(region.x),
      y: Math.round(region.y),
      width: Math.max(8, Math.round(region.width)),
      height: Math.max(8, Math.round(region.height))
    };
    let physRect = dipRect;
    try {
      if (typeof screen.dipToScreenRect === "function") {
        physRect = screen.dipToScreenRect(null, dipRect);
      }
    } catch (_) {}

    const limitRub = (typeof liveSessionLimitRub === "number" && isFinite(liveSessionLimitRub))
      ? Math.max(0, liveSessionLimitRub)
      : 5;

    // ==================== 1) РЕЖИМ «ИИ-Зрение» (ai_vision) ====================
    // Выделенная дешёвая Vision-модель (НИКОГДА не getAppConfig().deepseekModel / getAppConfig().agentModel!),
    // JPEG maxWidth=640 q=74, двойная защита: EdgeHash + OCR-precheck (>= 92%) + Typewriter Debounce!
    if (effProvider === "ai_vision") {
      const gwCreds = ruGateways.resolveGatewayCredentials(getAppConfig(), DEFAULT_DEEPSEEK_KEY, DEFAULT_DEEPSEEK_URL);
      const apiKey = gwCreds.apiKey;
      const apiUrl = gwCreds.apiUrl;
      const visionModel = ruGateways.normalizeModelIdForGateway(
        liveTrCore.resolveLiveVisionModel(getAppConfig().liveTranslateVisionModel),
        gwCreds.id
      );

      if (!apiKey) {
        return { error: `Для ИИ-режима подключите API-ключ ${gwCreds.meta.name} в Настройках`, balance: getRouterBalanceCache().value, spentRub: liveAiSessionSpentRub, limitRub };
      }
      if (limitRub > 0 && liveAiSessionSpentRub >= limitRub) {
        flushLiveAiBalanceHistory("достигнут лимит");
        return { limitReached: true, spentRub: liveAiSessionSpentRub, limitRub, balance: getRouterBalanceCache().value };
      }

      const capCmd = `CAPTURE ${Math.round(physRect.x)} ${Math.round(physRect.y)} ${Math.max(8, Math.round(physRect.width))} ${Math.max(8, Math.round(physRect.height))} ${force ? 1 : 0} 640 74 ${effOcrLang} ${effBgMode}\n`;
      const capRes = await withLiveSelfHidden(dipRect, () => sendLiveWorkerCmd(capCmd, 6000, true));

      if (!capRes) return { error: "Нет кадра от захвата" };
      let jpegToSend = capRes.jpegBase64 || "";
      let preOcrText = String(capRes.ocrText || "").trim();

      if (capRes.unchanged) {
        const flushed = liveVisionTypewriterTracker.flushOnUnchanged();
        if (flushed && flushed.meta && flushed.meta.jpegBase64) {
          jpegToSend = flushed.meta.jpegBase64;
          preOcrText = flushed.text;
        } else {
          return { unchanged: true, spentRub: liveAiSessionSpentRub, limitRub, balance: getRouterBalanceCache().value };
        }
      } else {
        if (capRes.error || !jpegToSend) return { error: capRes.error || "Не удалось снять кадр" };
        // Быстрый OCR-precheck: если Windows OCR стабильно прочитал >= 12 симв., защищаем от шевеления 3D-фона и посимвольной печати!
        if (!force && preOcrText.length >= 12) {
          const obs = liveVisionTypewriterTracker.observe(preOcrText, { force: false, meta: { jpegBase64: jpegToSend } });
          if (obs.action === "stabilizing") {
            return { stabilizing: true, spentRub: liveAiSessionSpentRub, limitRub, balance: getRouterBalanceCache().value };
          }
          if (obs.action === "unchanged") {
            return { unchanged: true, spentRub: liveAiSessionSpentRub, limitRub, balance: getRouterBalanceCache().value };
          }
          if (obs.meta && obs.meta.jpegBase64) {
            jpegToSend = obs.meta.jpegBase64;
            preOcrText = obs.text || preOcrText;
          }
        } else if (force) {
          if (preOcrText.length >= 12) liveVisionTypewriterTracker.commit(preOcrText);
          else liveVisionTypewriterTracker.reset();
        }
      }

      const { systemPrompt, ctxBlock, targetName } = liveTrCore.buildLiveAiPrompts({
        mode: "ai_vision",
        targetLang,
        style: effStyle,
        contextHint: cleanHint,
        recentTranslations: liveSessionContextLines
      });

      try {
        const reqBody = {
          model: visionModel,
          stream: false,
          temperature: 0.15,
          max_tokens: 340,
          messages: [
            { role: "system", content: systemPrompt },
            {
              role: "user",
              content: [
                { type: "text", text: `${ctxBlock}Translate all text on the screenshot to ${targetName}:` },
                { type: "image_url", image_url: { url: `data:image/jpeg;base64,${jpegToSend}` } }
              ]
            }
          ]
        };
        if (ruGateways.getGatewayMeta(ruGateways.detectGatewayIdFromUrl(apiUrl) || "routerai").supportsReasoningParam && /deepseek|qwen4|qwen3|gemma-4/i.test(visionModel)) {
          reqBody.reasoning = { enabled: false };
        }
        const resp = await fetch(apiUrl, {
          method: "POST",
          headers: { "Content-Type": "application/json", Authorization: `Bearer ${apiKey}` },
          body: JSON.stringify(reqBody)
        });
        if (!resp.ok) {
          const errTxt = await resp.text().catch(() => "");
          return { error: `ИИ-Зрение: HTTP ${resp.status}${errTxt ? " · " + errTxt.slice(0, 80) : ""}`, spentRub: liveAiSessionSpentRub, limitRub, balance: getRouterBalanceCache().value };
        }
        const data = await resp.json().catch(() => null);
        const content = String((data && data.choices && data.choices[0] && data.choices[0].message && data.choices[0].message.content) || "").trim();
        const usage = (data && data.usage) || {};
        const pTok = Number(usage.prompt_tokens) || 320;
        const cTok = Number(usage.completion_tokens) || Math.max(16, Math.round(content.length / 3));

        const stepCost = liveTrCore.computeLiveAiStepCost(visionModel, pTok, cTok, getRouterModelsCache().items);
        recordLiveAiSpend(stepCost, visionModel);

        if (!content || /^EMPTY$/i.test(content)) {
          return { empty: true, spentRub: liveAiSessionSpentRub, limitRub, balance: getRouterBalanceCache().value };
        }
        let finalTr = content;
        if (targetLang === "ru" || targetLang === "uk") {
          const cyrCount = (content.match(/[а-яА-ЯёЁіїєґІЇЄҐ]/g) || []).length;
          const latCount = (content.match(/[a-zA-Z]/g) || []).length;
          if (latCount >= 12 && cyrCount < Math.max(4, latCount * 0.14)) {
            const linesFallback = content.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
            const trFb = await translateLinesMultilingual(linesFallback, "google", targetLang, effStyle).catch(() => null);
            if (trFb && trFb.ok && trFb.translation) finalTr = trFb.translation;
          }
        }
        liveSessionContextLines = liveTrCore.updateRollingContext(liveSessionContextLines, finalTr, 3);
        const hitLimit = limitRub > 0 && liveAiSessionSpentRub >= limitRub;
        if (hitLimit) flushLiveAiBalanceHistory("достигнут лимит");
        return {
          ok: true,
          original: preOcrText,
          translation: finalTr,
          provider: "ai_vision",
          modelUsed: visionModel,
          stepCostRub: stepCost,
          spentRub: liveAiSessionSpentRub,
          limitRub,
          balance: getRouterBalanceCache().value,
          limitReached: hitLimit
        };
      } catch (e) {
        return { error: `ИИ-Зрение: ${(e && e.message) || "ошибка сети"}`, spentRub: liveAiSessionSpentRub, limitRub, balance: getRouterBalanceCache().value };
      }
    }

    // ==================== 2) OCR-ВЕТКА (Google 0 ₽ | Яндекс 0 ₽ | ИИ-Текст) ====================
    if (effProvider === "ai_text") {
      const gwCredsTxt = ruGateways.resolveGatewayCredentials(getAppConfig(), DEFAULT_DEEPSEEK_KEY, DEFAULT_DEEPSEEK_URL);
      if (!gwCredsTxt.apiKey) {
        return { error: `Для ИИ-Текста подключите API-ключ ${gwCredsTxt.meta.name} в Настройках`, balance: getRouterBalanceCache().value, spentRub: liveAiSessionSpentRub, limitRub };
      }
      if (limitRub > 0 && liveAiSessionSpentRub >= limitRub) {
        flushLiveAiBalanceHistory("достигнут лимит");
        return { limitReached: true, spentRub: liveAiSessionSpentRub, limitRub, balance: getRouterBalanceCache().value };
      }
    }

    const ocrRes = await withLiveSelfHidden(dipRect, () =>
      queryLiveOcrWorker(physRect, Boolean(force || !prevOrigNorm), effOcrLang, effBgMode)
    );
    if (!ocrRes) return { error: "Нет ответа от OCR" };
    if (ocrRes.error) return { error: ocrRes.error };

    let text = "";
    let mergedLines = [];
    const langMissing = Boolean(ocrRes.langMissing);

    if (ocrRes.unchanged) {
      const flushed = liveTypewriterTracker.flushOnUnchanged();
      if (!flushed || !flushed.text) {
        return { unchanged: true, spentRub: liveAiSessionSpentRub, limitRub, balance: getRouterBalanceCache().value };
      }
      text = flushed.text;
      mergedLines = text.split(/\r?\n/).filter(Boolean);
    } else {
      mergedLines = liveTrCore.cleanAndMergeOcrLines(ocrRes.text || "", effStyle);
      text = mergedLines.join("\n").trim();
      if (!text) return { empty: true, langMissing, spentRub: liveAiSessionSpentRub, limitRub, balance: getRouterBalanceCache().value };

      // Fuzzy-защита (>= 92%) + Typewriter Debounce (ожидание конца посимвольной печати в RPG/новелле)
      const obs = liveTypewriterTracker.observe(text, { force: Boolean(force) });
      if (obs.action === "stabilizing") {
        return { stabilizing: true, langMissing, spentRub: liveAiSessionSpentRub, limitRub, balance: getRouterBalanceCache().value };
      }
      if (obs.action === "unchanged") {
        return { unchanged: true, langMissing, spentRub: liveAiSessionSpentRub, limitRub, balance: getRouterBalanceCache().value };
      }
      if (obs.text && obs.text !== text) {
        text = obs.text;
        mergedLines = text.split(/\r?\n/).filter(Boolean);
      }
      if (!force && prevOrigNorm && liveTrCore.isFuzzySameOcrText(prevOrigNorm, text, 0.92)) {
        return { unchanged: true, langMissing, spentRub: liveAiSessionSpentRub, limitRub, balance: getRouterBalanceCache().value };
      }
    }

    // ==================== 2A) ИИ-Текст (копейки, ~0.001 ₽/реплика) ====================
    if (effProvider === "ai_text") {
      const gwCredsTxt2 = ruGateways.resolveGatewayCredentials(getAppConfig(), DEFAULT_DEEPSEEK_KEY, DEFAULT_DEEPSEEK_URL);
      const apiKey = gwCredsTxt2.apiKey;
      const apiUrl = gwCredsTxt2.apiUrl;
      const textModel = ruGateways.normalizeModelIdForGateway(liveTrCore.LIVE_TRANSLATE_TEXT_MODEL, gwCredsTxt2.id);
      const cacheNs = `${targetLang}|${effStyle}|${cleanHint.toLowerCase()}`;

      const results = new Array(mergedLines.length);
      const toTranslate = [];
      let cachedLines = 0;

      for (let i = 0; i < mergedLines.length; i++) {
        const { prefix, body } = splitGameChatPrefix(mergedLines[i]);
        if (!body || !/[a-zA-Zа-яА-ЯёЁ\u00C0-\u024F\u0400-\u04FF\u0100-\u017F\u3040-\u30FF\u4E00-\u9FFF\uAC00-\uD7AF]/.test(body)) {
          results[i] = prefix + body;
          continue;
        }
        const hit = liveAiTextLineCache.lookup(cacheNs, body);
        if (hit !== null) {
          results[i] = prefix + hit;
          cachedLines++;
          continue;
        }
        toTranslate.push({ i, prefix, body });
      }

      // Все строки уже в кэше -> 0 ₽, 0 запросов к LLM!
      if (toTranslate.length === 0) {
        const finalTr = results.join("\n").trim();
        return {
          ok: true,
          original: text,
          translation: finalTr,
          provider: "ai_text",
          modelUsed: textModel,
          stepCostRub: 0,
          cachedLines,
          newLines: 0,
          langMissing,
          spentRub: liveAiSessionSpentRub,
          limitRub,
          balance: getRouterBalanceCache().value,
          limitReached: false
        };
      }

      const { systemPrompt, ctxBlock, targetName } = liveTrCore.buildLiveAiPrompts({
        mode: "ai_text",
        targetLang,
        style: effStyle,
        contextHint: cleanHint,
        recentTranslations: liveSessionContextLines
      });
      const numberedPayload = toTranslate.map((item, idx) => `[${idx + 1}] ${item.body}`).join("\n");

      try {
        const reqBody = {
          model: textModel,
          stream: false,
          temperature: 0.15,
          max_tokens: 280,
          ...(gwCredsTxt2.meta.supportsReasoningParam ? { reasoning: { enabled: false } } : {}),
          messages: [
            { role: "system", content: systemPrompt },
            { role: "user", content: `${ctxBlock}Translate to ${targetName}:\n${numberedPayload}` }
          ]
        };
        const resp = await fetch(apiUrl, {
          method: "POST",
          headers: { "Content-Type": "application/json", Authorization: `Bearer ${apiKey}` },
          body: JSON.stringify(reqBody)
        });
        if (!resp.ok) {
          const errTxt = await resp.text().catch(() => "");
          return { error: `ИИ-Текст: HTTP ${resp.status}${errTxt ? " · " + errTxt.slice(0, 80) : ""}`, spentRub: liveAiSessionSpentRub, limitRub, balance: getRouterBalanceCache().value };
        }
        const data = await resp.json().catch(() => null);
        const rawOut = String((data && data.choices && data.choices[0] && data.choices[0].message && data.choices[0].message.content) || "").trim();
        const usage = (data && data.usage) || {};
        const pTok = Number(usage.prompt_tokens) || 120;
        const cTok = Number(usage.completion_tokens) || Math.max(12, Math.round(rawOut.length / 3));

        const stepCost = liveTrCore.computeLiveAiStepCost(textModel, pTok, cTok, getRouterModelsCache().items);
        recordLiveAiSpend(stepCost, textModel);

        const parsed = liveTrCore.parseNumberedAiTranslations(rawOut, toTranslate.length);
        for (let j = 0; j < toTranslate.length; j++) {
          const item = toTranslate[j];
          const trLine = (parsed[j] || item.body).replace(/\r?\n+/g, " ").trim();
          if (parsed[j]) liveAiTextLineCache.store(cacheNs, item.body, trLine);
          results[item.i] = item.prefix + trLine;
        }
        const finalTr = results.join("\n").trim();
        liveSessionContextLines = liveTrCore.updateRollingContext(liveSessionContextLines, finalTr, 3);
        const hitLimit = limitRub > 0 && liveAiSessionSpentRub >= limitRub;
        if (hitLimit) flushLiveAiBalanceHistory("достигнут лимит");

        return {
          ok: true,
          original: text,
          translation: finalTr,
          provider: "ai_text",
          modelUsed: textModel,
          stepCostRub: stepCost,
          cachedLines,
          newLines: toTranslate.length,
          langMissing,
          spentRub: liveAiSessionSpentRub,
          limitRub,
          balance: getRouterBalanceCache().value,
          limitReached: hitLimit
        };
      } catch (e) {
        return { error: `ИИ-Текст: ${(e && e.message) || "ошибка сети"}`, spentRub: liveAiSessionSpentRub, limitRub, balance: getRouterBalanceCache().value };
      }
    }

    // ==================== 2B) Бесплатный режим (0 ₽ · Google / Яндекс + авто-фоллбэк) ====================
    const tr = await translateLinesMultilingual(mergedLines, effProvider, targetLang, effStyle);
    if (!tr || !tr.ok) return { error: (tr && tr.error) || "Ошибка перевода", langMissing };
    return {
      ok: true,
      original: text,
      translation: tr.translation,
      provider: tr.provider,
      fallbackUsed: Boolean(tr.fallbackUsed),
      langMissing
    };
  });

  ipcMain.on("live-translate-repick", () => {
    if (liveTranslatorWin && !liveTranslatorWin.isDestroyed()) liveTranslatorWin.close();
    startScreenCapture({ captureMode: "live-translate" });
  });

  ipcMain.handle("fix-layout-text", async (_ev, { text, replaceInWindow = false, sourceHwnd = "" } = {}) => {
    const converted = getV42Tools().convertKeyboardLayout(text || "");
    if (!converted) return { ok: false };
    clipboardLastTextSig = converted;
    clipboard.writeText(converted);
    if (replaceInWindow) {
      await sendCtrlVToHwnd(sourceHwnd || "");
    }
    return { ok: true, text: converted };
  });

  }

  return {
    registerIpc,
    flushClipboardHistorySync,
    pollClipboardOnce,
    triggerClipboardPollNow() {
      pollClipboardOnce();
      if (clipboardWatcherActive) scheduleNextClipboardPoll(true);
    },
    startClipboardHistoryWatcher,
    stopClipboardHistoryWatcher,
    onPowerPause() {
      if (clipboardWatcherTimer) {
        clearTimeout(clipboardWatcherTimer);
        clipboardWatcherTimer = null;
      }
    },
    onPowerResume() {
      if (clipboardWatcherActive) {
        scheduleNextClipboardPoll(true);
      }
    },
    triggerFixKeyboardLayout,
    openClipboardHistoryWindow,
    setLiveClickThrough,
    openLiveTranslatorWindow,
    isLiveTranslateLocked() {
      return Boolean(liveClickThroughLocked && liveTranslatorWin && !liveTranslatorWin.isDestroyed());
    },
    isLiveClickThroughConflict(normAcc) {
      return Boolean(liveClickThroughShortcutRegistered && LIVE_CLICKTHROUGH_ACCEL.toLowerCase() === normAcc);
    },
    reregisterLiveClickThroughIfOpen() {
      if (liveTranslatorWin && !liveTranslatorWin.isDestroyed()) {
        liveClickThroughShortcutRegistered = false;
        registerLiveClickThroughShortcut();
      }
    },
    handleLiveTranslatorMoved(win, nx, ny) {
      if (liveTranslatorWin && !liveTranslatorWin.isDestroyed() && win.id === liveTranslatorWin.id && liveOverlayMode && liveCurrentRegion) {
        const dx = Math.abs(nx - Math.round(liveCurrentRegion.x));
        const dy = Math.abs(ny - Math.round(liveCurrentRegion.y));
        if (dx > 36 || dy > 36) {
          setLiveOverlayMode(false, { reposition: false });
        }
      }
    },
    isLiveTranslatorWindow(win) {
      return Boolean(liveTranslatorWin && !liveTranslatorWin.isDestroyed() && win.id === liveTranslatorWin.id);
    },
    flushLiveAiBalanceHistory,
    unregisterLiveClickThroughShortcut,
    stopLiveOcrWorker
  };
}

module.exports = { createClipboardLiveRuntime };
