"use strict";

// helpers/game-copilot-runtime.js — Игровой ИИ-штурман (захват, WinRT OCR, AR-маркеры, C#-трекер, текстовый ввод, хоткеи и IPC).
const fs = require("fs");
const path = require("path");
const os = require("os");
const { spawn, execFile } = require("child_process");
const {
  app,
  BrowserWindow,
  globalShortcut,
  ipcMain,
  screen,
  nativeImage
} = require("electron");

const liveTrCore = require(path.join(__dirname, "live-translate-core.js"));
const gameCopilot = require(path.join(__dirname, "game-copilot.js"));
const copilotImage = require(path.join(__dirname, "copilot-image.js"));
const copilotLoggerMod = require(path.join(__dirname, "copilot-logger.js"));
const ruGateways = require(path.join(__dirname, "ru-gateways.js"));

function createGameCopilotRuntime(ctx) {
  const {
    appDir,
    DEFAULT_DEEPSEEK_KEY,
    DEFAULT_DEEPSEEK_URL,
    DEFAULT_ROUTER_URL,
    IS_DEV_LOG_RECEIVER,
    DEFAULT_HOTKEYS,
    getAppConfig,
    getRouterBalanceCache,
    getHotkeysPausedForCapture,
    clipboardLiveRuntime,
    cardMeta,
    runWinGuiAgent,
    getHelperPath,
    getAssetPath,
    getLogsDir,
    redactSecrets,
    collectDiagnosticSnapshot,
    uploadLogFileToGitHub,
    rotateLogsDirAsync,
    friendlyModelName,
    addBalanceHistoryEntry,
    fetchRouterBalance,
    getEffectiveFeatureCaps,
    captureAllDisplaysFastWin32,
    getVirtualDesktopBounds,
    captureAllDisplaysClean,
    bringWindowAboveEverything,
    stripNativeWindowFrame,
    openAgentWindow,
    getForegroundWindowFullInfo,
    getHotkeys
  } = ctx;

// ==================== ИГРОВОЙ ИИ-ШТУРМАН (GAME COPILOT БЕЗ ALT+TAB) ====================
let gameCopilotWin = null;
let gameCopilotLoaded = false;
let gameCopilotPhase = "idle"; // "idle" | "listening" | "busy" | "visible"
let gameCopilotAbortCtrl = null;
let gameCopilotActiveReqId = "";
let gameCopilotIdleDestroyTimer = null;
const gameCopilotCaptures = new Map();
const gameCopilotSession = gameCopilot.createSessionStore();
let gameCopilotUnflushedRub = 0;
let gameCopilotUnflushedCalls = 0;
let gameCopilotUnflushedModel = gameCopilot.DEFAULT_GAME_COPILOT_MODEL;
let gameCopilotFlushTimer = null;
let gameCopilotLastBalanceSyncAt = 0;

function flushGameCopilotBalanceHistory(reason = "сессия") {
  if (gameCopilotUnflushedRub <= 0.00005) {
    gameCopilotUnflushedRub = 0;
    gameCopilotUnflushedCalls = 0;
    return;
  }
  const amount = Math.round(gameCopilotUnflushedRub * 10000) / 10000;
  const calls = Math.max(1, gameCopilotUnflushedCalls);
  const model = gameCopilotUnflushedModel || gameCopilot.DEFAULT_GAME_COPILOT_MODEL;
  gameCopilotUnflushedRub = 0;
  gameCopilotUnflushedCalls = 0;
  try {
    addBalanceHistoryEntry({
      type: "spend",
      amount,
      balanceAfter: getRouterBalanceCache().value,
      source: "desktop",
      action: "Игровой штурман",
      model: friendlyModelName(model),
      detail: `${calls} запрос. (${reason})`
    });
  } catch (_) {}
}

function recordGameCopilotSpend(stepCost, modelId) {
  const cost = Math.max(0, Number(stepCost) || 0);
  if (cost > 0) {
    gameCopilotUnflushedRub += cost;
    gameCopilotUnflushedCalls += 1;
    gameCopilotUnflushedModel = modelId || gameCopilotUnflushedModel;
    if (typeof getRouterBalanceCache().value === "number" && isFinite(getRouterBalanceCache().value)) {
      getRouterBalanceCache().value = Math.max(0, Math.round((getRouterBalanceCache().value - cost) * 10000) / 10000);
    }
  }
  if (!gameCopilotFlushTimer) {
    gameCopilotFlushTimer = setInterval(() => {
      flushGameCopilotBalanceHistory("авто-сводка");
    }, 120000);
  }
  // Асинхронная сверка баланса в фоне не чаще раза в 20 сек — 0 мс блокировки ответа!
  const now = Date.now();
  if (now - gameCopilotLastBalanceSyncAt >= 20000) {
    gameCopilotLastBalanceSyncAt = now;
    fetchRouterBalance(true).catch(() => {});
  }
}

function resolveDisplayForWindowInfo(fg) {
  try {
    if (fg && fg.rect && fg.rect.width > 10 && fg.rect.height > 10) {
      let dipRect = fg.rect;
      if (typeof screen.screenToDipRect === "function") {
        try { dipRect = screen.screenToDipRect(null, fg.rect); } catch (_) {}
      }
      const d = screen.getDisplayMatching(dipRect);
      if (d) return d;
    }
  } catch (_) {}
  try {
    return screen.getDisplayNearestPoint(screen.getCursorScreenPoint());
  } catch (_) {
    return screen.getPrimaryDisplay();
  }
}

async function captureActiveDisplayForCopilot(fg, preFastShot = null) {
  const targetDisplay = resolveDisplayForWindowInfo(fg);
  const allDisplays = screen.getAllDisplays();
  const displays = allDisplays.length ? allDisplays : [targetDisplay];
  const virtualBounds = getVirtualDesktopBounds(displays);

  let fullImg = null;
  try {
    const fast = preFastShot || (await captureAllDisplaysFastWin32());
    if (fast && fast.buffer) {
      const ni = nativeImage.createFromBuffer(fast.buffer);
      if (ni && !ni.isEmpty()) fullImg = ni;
    }
  } catch (_) {}

  let cropped = null;
  let physOriginX = null;
  let physOriginY = null;
  if (fullImg) {
    const sz = fullImg.getSize();
    if (displays.length <= 1) {
      cropped = fullImg;
    } else {
      let cx = 0, cy = 0, cw = sz.width, ch = sz.height;
      let usedPhys = false;
      if (typeof screen.dipToScreenRect === "function") {
        try {
          const physList = displays.map((d) => screen.dipToScreenRect(null, d.bounds));
          const pMinX = Math.min(...physList.map((r) => r.x));
          const pMinY = Math.min(...physList.map((r) => r.y));
          const pMaxX = Math.max(...physList.map((r) => r.x + r.width));
          const pMaxY = Math.max(...physList.map((r) => r.y + r.height));
          const pW = pMaxX - pMinX;
          const pH = pMaxY - pMinY;
          if (Math.abs(pW - sz.width) <= 24 && Math.abs(pH - sz.height) <= 24) {
            const tdP = screen.dipToScreenRect(null, targetDisplay.bounds);
            cx = Math.round(tdP.x - pMinX);
            cy = Math.round(tdP.y - pMinY);
            cw = Math.round(tdP.width);
            ch = Math.round(tdP.height);
            physOriginX = Math.round(tdP.x);
            physOriginY = Math.round(tdP.y);
            usedPhys = true;
          }
        } catch (_) {}
      }
      if (!usedPhys) {
        const sx = sz.width / Math.max(1, virtualBounds.width);
        const sy = sz.height / Math.max(1, virtualBounds.height);
        cx = Math.round((targetDisplay.bounds.x - virtualBounds.x) * sx);
        cy = Math.round((targetDisplay.bounds.y - virtualBounds.y) * sy);
        cw = Math.round(targetDisplay.bounds.width * sx);
        ch = Math.round(targetDisplay.bounds.height * sy);
      }
      cx = Math.max(0, Math.min(sz.width - 1, cx));
      cy = Math.max(0, Math.min(sz.height - 1, cy));
      cw = Math.max(1, Math.min(sz.width - cx, cw));
      ch = Math.max(1, Math.min(sz.height - cy, ch));
      try {
        cropped = fullImg.crop({ x: cx, y: cy, width: cw, height: ch });
      } catch (_) {
        cropped = fullImg;
      }
    }
  } else {
    try {
      const fb = await captureAllDisplaysClean([targetDisplay]);
      if (fb && fb.image && !fb.image.isEmpty()) cropped = fb.image;
    } catch (_) {}
  }

  if (!cropped || cropped.isEmpty()) {
    return {
      display: targetDisplay,
      displayPhysRect: getPhysicalRectForDisplay(targetDisplay, targetDisplay.bounds),
      windowCropInfo: null,
      imageBase64: "",
      bytes: 0,
      pngBuffer: null,
      fullPngBuffer: null,
      imgSize: null
    };
  }

  const cSz = cropped.getSize();
  const basePhys = getPhysicalRectForDisplay(targetDisplay, targetDisplay.bounds);
  const displayPhysRect = {
    x: Number.isFinite(physOriginX) ? physOriginX : basePhys.x,
    y: Number.isFinite(physOriginY) ? physOriginY : basePhys.y,
    width: cSz.width,
    height: cSz.height
  };

  // Сохраняем полноразмерный lossless PNG для мгновенного фонового WinRT OCR и Zoom-In / 2x2 Снайпера
  let pngBuffer = null;
  try {
    const rawPng = cropped.toPNG();
    if (rawPng && rawPng.length) pngBuffer = rawPng;
  } catch (_) {}

  const ownProcs = new Set(["electron", "vektor ai", "vektor-ai", "deepseek desktop assistant"]);
  const isOwnWindow = ownProcs.has(String((fg && fg.processName) || "").toLowerCase());
  const windowCropInfo = copilotImage.computeWindowCropRectPhys({
    clientRectPhys: (fg && (fg.clientRect || fg.rect)) || null,
    displayPhysRect,
    isOwnWindow,
    isVisible: !(fg && fg.visible === false)
  });

  // Базовый Vision-скриншот (до 1920px по ширине, JPEG 86 — используется для обычных вопросов / фоллбэка)
  let visionImg = cropped;
  try {
    if (cSz.width > 1920) {
      visionImg = cropped.resize({ width: 1920, quality: "good" });
    }
  } catch (_) {}

  const jpgBuf = visionImg.toJPEG(86);
  return {
    display: targetDisplay,
    displayPhysRect,
    windowCropInfo,
    imageBase64: jpgBuf && jpgBuf.length ? jpgBuf.toString("base64") : "",
    bytes: jpgBuf ? jpgBuf.length : 0,
    pngBuffer,
    fullPngBuffer: pngBuffer,
    imgSize: visionImg.getSize()
  };
}

// ==================== ТЁПЛЫЙ ФОНОВЫЙ WINRT OCR ВОРКЕР ДЛЯ ИИ-ШТУРМАНА ====================
let copilotOcrProc = null;
let copilotOcrReady = false;
let copilotOcrBuf = "";
let copilotOcrPending = null;
let copilotOcrIdleTimer = null;
let copilotOcrChain = Promise.resolve();
const COPILOT_OCR_IDLE_MS = 5 * 60 * 1000;

function resetCopilotOcrIdleTimer() {
  if (copilotOcrIdleTimer) { clearTimeout(copilotOcrIdleTimer); copilotOcrIdleTimer = null; }
  if (!copilotOcrProc) return;
  copilotOcrIdleTimer = setTimeout(() => {
    copilotOcrIdleTimer = null;
    if (!copilotOcrPending) stopCopilotOcrWorker();
  }, COPILOT_OCR_IDLE_MS);
}

function stopCopilotOcrWorker() {
  if (copilotOcrIdleTimer) { clearTimeout(copilotOcrIdleTimer); copilotOcrIdleTimer = null; }
  if (copilotOcrPending) {
    const p = copilotOcrPending;
    copilotOcrPending = null;
    clearTimeout(p.tm);
    try { p.resolve({ ok: false, items: [] }); } catch (_) {}
  }
  if (copilotOcrProc) {
    try { copilotOcrProc.stdin.write("QUIT\n"); } catch (_) {}
    try { copilotOcrProc.kill(); } catch (_) {}
    copilotOcrProc = null;
  }
  copilotOcrReady = false;
  copilotOcrBuf = "";
}

function ensureCopilotOcrWorker() {
  if (process.platform !== "win32") return Promise.resolve(false);
  if (copilotOcrProc && !copilotOcrProc.killed && copilotOcrReady) {
    resetCopilotOcrIdleTimer();
    return Promise.resolve(true);
  }
  return new Promise((resolve) => {
    stopCopilotOcrWorker();
    const psPath = getHelperPath("copilot-ocr-worker.ps1");
    if (!fs.existsSync(psPath)) return resolve(false);
    try {
      const proc = spawn("powershell.exe", ["-NoProfile", "-ExecutionPolicy", "Bypass", "-File", psPath], {
        windowsHide: true,
        stdio: ["pipe", "pipe", "ignore"]
      });
      copilotOcrProc = proc;
      copilotOcrBuf = "";
      let settled = false;
      const readyTm = setTimeout(() => {
        if (!settled) { settled = true; resolve(false); }
      }, 6500);

      proc.stdout.on("data", (chunk) => {
        copilotOcrBuf += chunk.toString("utf8");
        let idx;
        while ((idx = copilotOcrBuf.indexOf("\n")) >= 0) {
          const line = copilotOcrBuf.slice(0, idx).trim();
          copilotOcrBuf = copilotOcrBuf.slice(idx + 1);
          if (!line) continue;
          let obj = null;
          try { obj = JSON.parse(line); } catch (_) {}
          if (!obj) continue;
          if (obj.ready) {
            copilotOcrReady = true;
            resetCopilotOcrIdleTimer();
            if (!settled) { settled = true; clearTimeout(readyTm); resolve(true); }
            continue;
          }
          if (copilotOcrPending) {
            const p = copilotOcrPending;
            copilotOcrPending = null;
            clearTimeout(p.tm);
            resetCopilotOcrIdleTimer();
            p.resolve(obj);
          }
        }
      });

      proc.on("exit", () => {
        if (copilotOcrProc === proc) {
          copilotOcrProc = null;
          copilotOcrReady = false;
        }
        if (!settled) { settled = true; clearTimeout(readyTm); resolve(false); }
        if (copilotOcrPending) {
          const p = copilotOcrPending;
          copilotOcrPending = null;
          clearTimeout(p.tm);
          p.resolve({ ok: false, items: [] });
        }
      });
    } catch (_) {
      resolve(false);
    }
  });
}

function runCopilotOcrFromPngBuffer(pngBuffer) {
  if (process.platform !== "win32" || !pngBuffer || !pngBuffer.length) {
    return Promise.resolve({ ok: false, items: [] });
  }
  const task = async () => {
    const tmpFile = path.join(os.tmpdir(), `vektor_gc_ocr_${Date.now()}_${Math.random().toString(36).slice(2, 7)}.png`);
    try {
      await fs.promises.writeFile(tmpFile, pngBuffer);
      const ok = await ensureCopilotOcrWorker();
      if (!ok || !copilotOcrProc || copilotOcrProc.killed) {
        return { ok: false, items: [] };
      }
      return await new Promise((resolve) => {
        const tm = setTimeout(() => {
          if (copilotOcrPending) {
            copilotOcrPending = null;
            stopCopilotOcrWorker();
            resolve({ ok: false, items: [] });
          }
        }, 7000);
        copilotOcrPending = { resolve, tm };
        try {
          copilotOcrProc.stdin.write(`SCAN ${tmpFile}\n`);
        } catch (_) {
          clearTimeout(tm);
          copilotOcrPending = null;
          stopCopilotOcrWorker();
          resolve({ ok: false, items: [] });
        }
      });
    } catch (_) {
      return { ok: false, items: [] };
    } finally {
      try { await fs.promises.unlink(tmpFile); } catch (_) {}
    }
  };
  const next = copilotOcrChain.then(task, task);
  copilotOcrChain = next.catch(() => {});
  return next;
}

let gameCopilotLastDisplay = null;

function getGameCopilotBounds(display) {
  const d = display || gameCopilotLastDisplay || screen.getPrimaryDisplay();
  const wa = (d && (d.workArea || d.bounds)) || { x: 0, y: 0, width: 1920, height: 1080 };
  const b = gameCopilot.computeGameCopilotBounds(wa, getAppConfig().gameCopilotPosition);
  return { x: b.x, y: b.y, width: b.width, height: b.height };
}

function repositionGameCopilotWindowIfOpen() {
  if (gameCopilotWin && !gameCopilotWin.isDestroyed()) {
    try {
      gameCopilotWin.setBounds(getGameCopilotBounds(gameCopilotLastDisplay));
    } catch (_) {}
  }
}

function scheduleGameCopilotIdleDestroy() {
  if (gameCopilotIdleDestroyTimer) {
    clearTimeout(gameCopilotIdleDestroyTimer);
    gameCopilotIdleDestroyTimer = null;
  }
  gameCopilotIdleDestroyTimer = setTimeout(() => {
    gameCopilotIdleDestroyTimer = null;
    if (gameCopilotPhase === "idle" && gameCopilotWin && !gameCopilotWin.isDestroyed() && !gameCopilotWin.isVisible()) {
      try { gameCopilotWin.destroy(); } catch (_) {}
      gameCopilotWin = null;
      gameCopilotLoaded = false;
    }
  }, 5 * 60 * 1000);
}

function ensureGameCopilotWindow(display) {
  if (gameCopilotIdleDestroyTimer) {
    clearTimeout(gameCopilotIdleDestroyTimer);
    gameCopilotIdleDestroyTimer = null;
  }
  const b = getGameCopilotBounds(display);
  if (gameCopilotWin && !gameCopilotWin.isDestroyed()) {
    try { gameCopilotWin.setBounds(b); } catch (_) {}
    return gameCopilotWin;
  }
  gameCopilotLoaded = false;
  gameCopilotWin = new BrowserWindow({
    x: b.x,
    y: b.y,
    width: b.width,
    height: b.height,
    title: "Vektor AI — Игровой ИИ-штурман",
    frame: false,
    thickFrame: false,
    transparent: true,
    backgroundColor: "#00000000",
    resizable: false,
    maximizable: false,
    fullscreenable: false,
    skipTaskbar: true,
    alwaysOnTop: true,
    focusable: false,
    hasShadow: false,
    show: false,
    icon: getAssetPath("icon.png"),
    webPreferences: {
      preload: path.join(appDir, "preload.js"),
      contextIsolation: true,
      nodeIntegration: false
    }
  });
  gameCopilotWin.setAlwaysOnTop(true, "screen-saver", 3);
  try { gameCopilotWin.setIgnoreMouseEvents(true, { forward: true }); } catch (_) {}
  if (liveTrCore.supportsExcludeFromCapture(process.platform, os.release())) {
    try { gameCopilotWin.setContentProtection(true); } catch (_) {}
  }
  stripNativeWindowFrame(gameCopilotWin);
  gameCopilotWin.loadFile(path.join(appDir, "ui", "game-copilot-hud.html"));
  gameCopilotWin.webContents.once("did-finish-load", () => {
    gameCopilotLoaded = true;
  });
  gameCopilotWin.on("closed", () => {
    gameCopilotWin = null;
    gameCopilotLoaded = false;
    gameCopilotPhase = "idle";
  });
  return gameCopilotWin;
}

function showAndSendGameCopilotCommand(display, cmdPayload) {
  gameCopilotLastDisplay = display || gameCopilotLastDisplay || screen.getPrimaryDisplay();
  const win = ensureGameCopilotWindow(gameCopilotLastDisplay);
  const dispatch = () => {
    if (!win || win.isDestroyed()) return;
    try { win.setBounds(getGameCopilotBounds(gameCopilotLastDisplay)); } catch (_) {}
    try { win.setIgnoreMouseEvents(true, { forward: true }); } catch (_) {}
    try { win.setAlwaysOnTop(true, "screen-saver", 3); } catch (_) {}
    try { win.showInactive(); } catch (_) {}
    try { win.setAlwaysOnTop(true, "screen-saver", 3); } catch (_) {}
    try { win.webContents.send("game-copilot-command", cmdPayload); } catch (_) {}
  };
  if (gameCopilotLoaded) {
    dispatch();
  } else {
    win.webContents.once("did-finish-load", () => {
      gameCopilotLoaded = true;
      dispatch();
    });
  }
}

function abortActiveGameCopilotRequest(reqId = "") {
  if (reqId && gameCopilotActiveReqId && reqId !== gameCopilotActiveReqId) return;
  if (gameCopilotAbortCtrl) {
    try { gameCopilotAbortCtrl.abort(); } catch (_) {}
    gameCopilotAbortCtrl = null;
  }
  gameCopilotActiveReqId = "";
  try { stopActiveGameCopilotTracking(); } catch (_) {}
}

// ==================== ВОЗВРАТ ФОКУСА В ИГРУ + AR-МАРКЕРЫ + ТРЕКИНГ + ТЕКСТОВЫЙ ВВОД ШТУРМАНА ====================
let gameCopilotMarkerWin = null;
let gameCopilotMarkerLoaded = false;
let gameCopilotMarkerIdleTimer = null;
let gameCopilotMarkerDemoTimer = null;
let gameCopilotMarkerHideDelayTimer = null;
let gameCopilotMarkerCursorTimer = null;
let gameCopilotMarkerActive = false;
let gameCopilotMarkerDisplayBounds = null;
let gameCopilotTrackerCursorHidden = false;

const GAME_COPILOT_MARKER_STATIC_MS = 5520; // 0.52с прорисовка + 5с показ
const GAME_COPILOT_MARKER_MULTI_MS = 11000; // 11с показ при одновременной подсветке нескольких предметов
const GAME_COPILOT_TRACK_POLL_MS = 150;
const GAME_COPILOT_TRACK_MAX_MS = 20000;

// Тёплый переиспользуемый C#-воркер трекинга предметов (0 ₽, авто-стоп 5 мин)
let copilotTrackerProc = null;
let copilotTrackerReady = false;
let copilotTrackerBuf = "";
let copilotTrackerPending = null;
let copilotTrackerIdleTimer = null;
let copilotTrackerChain = Promise.resolve();
const COPILOT_TRACKER_IDLE_MS = 5 * 60 * 1000;

let gameCopilotTrackSessionId = 0;
let gameCopilotTrackTimer = null;
let gameCopilotTrackAbortCtrl = null;
let gameCopilotTrackActive = false;

function resetCopilotTrackerIdleTimer() {
  if (copilotTrackerIdleTimer) { clearTimeout(copilotTrackerIdleTimer); copilotTrackerIdleTimer = null; }
  if (!copilotTrackerProc) return;
  copilotTrackerIdleTimer = setTimeout(() => {
    copilotTrackerIdleTimer = null;
    if (!gameCopilotTrackActive && !copilotTrackerPending) stopCopilotTrackerWorker();
  }, COPILOT_TRACKER_IDLE_MS);
}

function stopCopilotTrackerWorker() {
  if (copilotTrackerIdleTimer) { clearTimeout(copilotTrackerIdleTimer); copilotTrackerIdleTimer = null; }
  if (copilotTrackerPending) {
    const p = copilotTrackerPending;
    copilotTrackerPending = null;
    clearTimeout(p.tm);
    try { p.resolve({ ok: false, error: "stopped" }); } catch (_) {}
  }
  if (copilotTrackerProc) {
    try { copilotTrackerProc.stdin.write("QUIT\n"); } catch (_) {}
    try { copilotTrackerProc.kill(); } catch (_) {}
    copilotTrackerProc = null;
  }
  copilotTrackerReady = false;
  copilotTrackerBuf = "";
}

function ensureCopilotTrackerWorker() {
  if (process.platform !== "win32") return Promise.resolve(false);
  if (copilotTrackerProc && !copilotTrackerProc.killed && copilotTrackerReady) {
    resetCopilotTrackerIdleTimer();
    return Promise.resolve(true);
  }
  return new Promise((resolve) => {
    stopCopilotTrackerWorker();
    const psPath = getHelperPath("copilot-tracker-worker.ps1");
    if (!fs.existsSync(psPath)) return resolve(false);
    try {
      const proc = spawn("powershell.exe", ["-NoProfile", "-ExecutionPolicy", "Bypass", "-File", psPath], {
        windowsHide: true,
        stdio: ["pipe", "pipe", "ignore"]
      });
      copilotTrackerProc = proc;
      copilotTrackerBuf = "";
      let settled = false;
      const readyTm = setTimeout(() => {
        if (!settled) { settled = true; resolve(false); }
      }, 6500);

      proc.stdout.on("data", (chunk) => {
        copilotTrackerBuf += chunk.toString("utf8");
        let idx;
        while ((idx = copilotTrackerBuf.indexOf("\n")) >= 0) {
          const line = copilotTrackerBuf.slice(0, idx).trim();
          copilotTrackerBuf = copilotTrackerBuf.slice(idx + 1);
          if (!line) continue;
          let obj = null;
          try { obj = JSON.parse(line); } catch (_) {}
          if (!obj) continue;
          if (obj.ready) {
            copilotTrackerReady = true;
            resetCopilotTrackerIdleTimer();
            if (!settled) { settled = true; clearTimeout(readyTm); resolve(true); }
            continue;
          }
          if (copilotTrackerPending) {
            const p = copilotTrackerPending;
            copilotTrackerPending = null;
            clearTimeout(p.tm);
            resetCopilotTrackerIdleTimer();
            p.resolve(obj);
          }
        }
      });

      proc.on("exit", () => {
        if (copilotTrackerProc === proc) {
          copilotTrackerProc = null;
          copilotTrackerReady = false;
        }
        if (!settled) { settled = true; clearTimeout(readyTm); resolve(false); }
        if (copilotTrackerPending) {
          const p = copilotTrackerPending;
          copilotTrackerPending = null;
          clearTimeout(p.tm);
          p.resolve({ ok: false, error: "exited" });
        }
      });
    } catch (_) {
      resolve(false);
    }
  });
}

function sendCopilotTrackerCmd(cmdLine, timeoutMs = 1800) {
  const task = async () => {
    const ok = await ensureCopilotTrackerWorker();
    if (!ok || !copilotTrackerProc || copilotTrackerProc.killed) {
      return { ok: false, error: "tracker unavailable" };
    }
    return await new Promise((resolve) => {
      const tm = setTimeout(() => {
        if (copilotTrackerPending) {
          copilotTrackerPending = null;
          stopCopilotTrackerWorker();
          resolve({ ok: false, error: "timeout" });
        }
      }, timeoutMs);
      copilotTrackerPending = { resolve, tm };
      try {
        copilotTrackerProc.stdin.write(cmdLine);
      } catch (_) {
        clearTimeout(tm);
        copilotTrackerPending = null;
        stopCopilotTrackerWorker();
        resolve({ ok: false, error: "write error" });
      }
    });
  };
  const next = copilotTrackerChain.then(task, task);
  copilotTrackerChain = next.catch(() => {});
  return next;
}

function stopMarkerCursorPoll() {
  if (gameCopilotMarkerCursorTimer) {
    clearInterval(gameCopilotMarkerCursorTimer);
    gameCopilotMarkerCursorTimer = null;
  }
  gameCopilotMarkerDisplayBounds = null;
}

function startMarkerCursorPoll(displayBounds) {
  stopMarkerCursorPoll();
  const b = getNormalizedDisplayBounds(displayBounds);
  gameCopilotMarkerDisplayBounds = b;
  gameCopilotMarkerCursorTimer = setInterval(() => {
    if (!gameCopilotMarkerWin || gameCopilotMarkerWin.isDestroyed() || !gameCopilotMarkerWin.isVisible()) {
      stopMarkerCursorPoll();
      return;
    }
    try {
      const pt = screen.getCursorScreenPoint();
      const lx = pt.x - b.x;
      const ly = pt.y - b.y;
      gameCopilotMarkerWin.webContents.send("game-copilot-marker-command", {
        action: "cursor",
        x: lx,
        y: ly,
        cursorHidden: Boolean(gameCopilotTrackerCursorHidden)
      });
    } catch (_) {}
  }, 55);
}

function stopActiveGameCopilotTracking() {
  gameCopilotTrackSessionId += 1;
  gameCopilotTrackActive = false;
  gameCopilotTrackerCursorHidden = false;
  if (gameCopilotTrackTimer) {
    clearTimeout(gameCopilotTrackTimer);
    gameCopilotTrackTimer = null;
  }
  if (gameCopilotTrackAbortCtrl) {
    try { gameCopilotTrackAbortCtrl.abort(); } catch (_) {}
    gameCopilotTrackAbortCtrl = null;
  }
  resetCopilotTrackerIdleTimer();
}

function getPhysicalRectForDisplay(display, dipBounds) {
  const b = getNormalizedDisplayBounds(dipBounds || display);
  if (typeof screen.dipToScreenRect === "function") {
    try {
      const pr = screen.dipToScreenRect(null, b);
      if (pr && pr.width > 100 && pr.height > 100) {
        return {
          x: Math.round(pr.x),
          y: Math.round(pr.y),
          width: Math.round(pr.width),
          height: Math.round(pr.height)
        };
      }
    } catch (_) {}
  }
  const sf = (display && Number(display.scaleFactor)) || 1;
  return {
    x: Math.round(b.x * sf),
    y: Math.round(b.y * sf),
    width: Math.round(b.width * sf),
    height: Math.round(b.height * sf)
  };
}

function transformTrackedItemToBox(baseItem, baseBox, nextBox) {
  const bw0 = Math.max(2, baseBox.x2 - baseBox.x1);
  const bh0 = Math.max(2, baseBox.y2 - baseBox.y1);
  const bw1 = Math.max(2, nextBox.x2 - nextBox.x1);
  const bh1 = Math.max(2, nextBox.y2 - nextBox.y1);
  const sx = bw1 / bw0;
  const sy = bh1 / bh0;
  const baseContour = Array.isArray(baseItem && baseItem.contour) ? baseItem.contour : [];
  const nextContour = baseContour.map((pt) => ({
    x: Math.max(0, Math.min(1000, Math.round(nextBox.x1 + (pt.x - baseBox.x1) * sx))),
    y: Math.max(0, Math.min(1000, Math.round(nextBox.y1 + (pt.y - baseBox.y1) * sy)))
  }));
  return {
    kind: "object",
    label: baseItem.label || "",
    box: { ...nextBox },
    contour: nextContour
  };
}

async function captureCopilotDisplayForReacquire(display) {
  const targetDisplay = display || gameCopilotLastDisplay || screen.getPrimaryDisplay();
  try {
    const cap = await captureActiveDisplayForCopilot({
      rect: targetDisplay.bounds,
      processName: "vektor ai"
    }, null);
    if (!cap) return null;
    if (cap.fullPngBuffer && cap.fullPngBuffer.length) {
      const prep = copilotImage.prepareCopilotWorkingImage({
        fullPngBuffer: cap.fullPngBuffer,
        cropRectPhys: null,
        displayPhysSize: cap.displayPhysRect,
        maxWidth: 960,
        jpegQuality: 80,
        applyShadowLift: true,
        nativeImage
      });
      if (prep && prep.ok && prep.imageBase64) {
        return { imageBase64: prep.imageBase64, imgSize: prep.imgSize };
      }
    }
    if (!cap.imageBase64) return null;
    const ni = nativeImage.createFromBuffer(Buffer.from(cap.imageBase64, "base64"));
    if (!ni || ni.isEmpty()) return { imageBase64: cap.imageBase64, imgSize: cap.imgSize || null };
    const sz = ni.getSize();
    const resized = sz.width > 960 ? ni.resize({ width: 960, quality: "good" }) : ni;
    const jpg = resized.toJPEG(80);
    return {
      imageBase64: jpg && jpg.length ? jpg.toString("base64") : cap.imageBase64,
      imgSize: resized.getSize()
    };
  } catch (_) {
    return null;
  }
}

function sendMarkerCmdSafe(payload) {
  if (!gameCopilotMarkerWin || gameCopilotMarkerWin.isDestroyed()) return;
  try { gameCopilotMarkerWin.webContents.send("game-copilot-marker-command", payload); } catch (_) {}
}

function startGameCopilotObjectTracking({ display, displayBounds, items, sourceHwnd = "" } = {}) {
  stopActiveGameCopilotTracking();
  if (process.platform !== "win32") return false;
  const objItem = Array.isArray(items) ? items.find((it) => it && it.kind === "object" && it.box) : null;
  if (!objItem) return false;

  const sessionId = ++gameCopilotTrackSessionId;
  const ac = new AbortController();
  gameCopilotTrackAbortCtrl = ac;
  gameCopilotTrackActive = true;

  const b = getNormalizedDisplayBounds(displayBounds || display);
  const phys = getPhysicalRectForDisplay(display, b);
  const hwndClean = /^\d+$/.test(String(sourceHwnd || "")) ? String(sourceHwnd) : "0";

  let anchorBaseItem = {
    kind: "object",
    label: objItem.label || "",
    box: { ...objItem.box },
    contour: Array.isArray(objItem.contour) ? objItem.contour.map((p) => ({ ...p })) : []
  };
  let anchorBaseBox = { ...objItem.box };
  let drawnBox = { ...objItem.box };
  let curBox = { ...objItem.box };
  let curItem = anchorBaseItem;

  const startedAt = Date.now();
  let cumCamShiftPx = 0;
  let shiftSinceRedrawPx = 0;
  let lastMoveAt = 0;
  let lostSinceAt = 0;
  let aimHoldStartAt = 0;
  let reacquireCount = 0;
  let reacquiring = false;
  let lastOffscreenDir = "";

  const isAlive = () => sessionId === gameCopilotTrackSessionId && gameCopilotTrackActive && !ac.signal.aborted;

  const scheduleNext = (delayMs) => {
    if (!isAlive()) return;
    gameCopilotTrackTimer = setTimeout(tick, Math.max(25, delayMs));
  };

  const tick = async () => {
    gameCopilotTrackTimer = null;
    if (!isAlive()) return;
    const now0 = Date.now();
    if (now0 - startedAt >= GAME_COPILOT_TRACK_MAX_MS) {
      hideGameCopilotMarkers(false);
      return;
    }

    const t0 = Date.now();
    const res = await sendCopilotTrackerCmd("TRACK\n", 1800);
    if (!isAlive()) return;

    const now = Date.now();
    if (!res || !res.ok) {
      if (now - startedAt >= GAME_COPILOT_MARKER_STATIC_MS) {
        hideGameCopilotMarkers(false);
      } else {
        scheduleNext(GAME_COPILOT_TRACK_POLL_MS);
      }
      return;
    }

    if (res.windowChanged) {
      hideGameCopilotMarkers(true);
      return;
    }

    gameCopilotTrackerCursorHidden = Boolean(res.cursorHidden);

    const camStepPx = Math.hypot(
      ((Number(res.camDx) || 0) / 1000) * b.width,
      ((Number(res.camDy) || 0) / 1000) * b.height
    );
    if (camStepPx >= 4) {
      cumCamShiftPx += camStepPx;
      shiftSinceRedrawPx += camStepPx;
    }
    if (camStepPx >= 8) {
      lastMoveAt = now;
    }

    // Статичная сцена: камера за первые 5с (после 0.52с прорисовки) не двигалась -> спокойно гасим (0 ₽)
    if (now - startedAt >= GAME_COPILOT_MARKER_STATIC_MS && cumCamShiftPx < 22) {
      hideGameCopilotMarkers(false);
      return;
    }

    const score = Number(res.score) || 0;
    const color = gameCopilot.normalizeMarkerColor(getAppConfig().gameCopilotMarkerColor);

    if (res.found && score >= 0.56) {
      lostSinceAt = 0;
      const wasOffscreen = Boolean(lastOffscreenDir);
      lastOffscreenDir = "";

      const nextBox = {
        x1: Math.max(0, Math.min(1000, Math.round(Number(res.x1) || 0))),
        y1: Math.max(0, Math.min(1000, Math.round(Number(res.y1) || 0))),
        x2: Math.max(2, Math.min(1000, Math.round(Number(res.x2) || 0))),
        y2: Math.max(2, Math.min(1000, Math.round(Number(res.y2) || 0)))
      };
      curBox = nextBox;
      curItem = transformTrackedItemToBox(anchorBaseItem, anchorBaseBox, nextBox);

      // Проверка победы: игрок навёл прицел (или курсор после поворота камеры) на предмет >= 350 мс
      const canAimWin = Boolean(res.cursorHidden) || cumCamShiftPx >= 22;
      if (canAimWin) {
        const aimPxX = ((Number(res.aimX) || 500) / 1000) * b.width;
        const aimPxY = ((Number(res.aimY) || 500) / 1000) * b.height;
        const bx1 = (curBox.x1 / 1000) * b.width;
        const by1 = (curBox.y1 / 1000) * b.height;
        const bx2 = (curBox.x2 / 1000) * b.width;
        const by2 = (curBox.y2 / 1000) * b.height;
        const inTarget = aimPxX >= bx1 - 28 && aimPxX <= bx2 + 28 && aimPxY >= by1 - 28 && aimPxY <= by2 + 28;
        if (inTarget) {
          if (!aimHoldStartAt) aimHoldStartAt = now;
          if (now - aimHoldStartAt >= 350) {
            stopActiveGameCopilotTracking();
            sendMarkerCmdSafe({ action: "target-acquired", box: curBox, label: curItem.label });
            if (gameCopilotMarkerDemoTimer) clearTimeout(gameCopilotMarkerDemoTimer);
            gameCopilotMarkerDemoTimer = setTimeout(() => {
              gameCopilotMarkerDemoTimer = null;
              hideGameCopilotMarkers(false);
            }, 460);
            return;
          }
        } else {
          aimHoldStartAt = 0;
        }
      }

      const drawnCx = (drawnBox.x1 + drawnBox.x2) / 2;
      const drawnCy = (drawnBox.y1 + drawnBox.y2) / 2;
      const curCx = (curBox.x1 + curBox.x2) / 2;
      const curCy = (curBox.y1 + curBox.y2) / 2;
      const dxPx = ((curCx - drawnCx) / 1000) * b.width;
      const dyPx = ((curCy - drawnCy) / 1000) * b.height;
      const distFromDrawn = Math.hypot(dxPx, dyPx);
      const scale = Math.max(0.75, Math.min(1.35, (curBox.x2 - curBox.x1) / Math.max(2, drawnBox.x2 - drawnBox.x1)));

      // Если предмет вернулся с края экрана ИЛИ камера повернулась > 28px и притормозила >= 220мс -> свежая перерисовка с искрой!
      const settledAfterPan = Math.max(shiftSinceRedrawPx, distFromDrawn) > 28 && lastMoveAt > 0 && (now - lastMoveAt) >= 220;
      if (wasOffscreen || settledAfterPan) {
        sendMarkerCmdSafe({
          action: "track-redraw",
          items: [curItem],
          color,
          displayBounds: b
        });
        drawnBox = { ...curBox };
        shiftSinceRedrawPx = 0;
      } else if (distFromDrawn >= 2) {
        sendMarkerCmdSafe({
          action: "track-move",
          dxPx,
          dyPx,
          scale,
          box: curBox
        });
      }
    } else if (score < 0.44 || !res.found) {
      aimHoldStartAt = 0;
      if (!lostSinceAt) lostSinceAt = now;
      const offDir = String(res.offscreenDir || "");
      if (offDir && offDir !== lastOffscreenDir) {
        lastOffscreenDir = offDir;
        sendMarkerCmdSafe({
          action: "offscreen",
          dir: offDir,
          label: curItem.label || "Цель",
          color
        });
      }

      // Редкий экономный Vision Re-Acquire (макс 2 раза за сессию, только если камера остановилась >= 450мс)
      const camQuietMs = now - Math.max(startedAt, lastMoveAt);
      if (!reacquiring && reacquireCount < 2 && !offDir && (now - lostSinceAt) >= 900 && camQuietMs >= 450) {
        reacquiring = true;
        reacquireCount += 1;
        (async () => {
          try {
            const shot = await captureCopilotDisplayForReacquire(display);
            if (!isAlive() || !shot || !shot.imageBase64) return;
            const gwCreds = ruGateways.resolveGatewayCredentials(getAppConfig(), DEFAULT_DEEPSEEK_KEY, DEFAULT_ROUTER_URL);
            const apiKey = gwCreds.apiKey;
            const model = ruGateways.resolveCopilotModelForGateway(
              gameCopilot.resolveSniperModel(getAppConfig().gameCopilotSniperModel),
              gwCreds.id
            );
            const ra = await gameCopilot.reacquireCopilotObject({
              apiKey,
              baseUrl: gwCreds.apiUrl,
              model,
              imageBase64: shot.imageBase64,
              imgSize: shot.imgSize || null,
              label: curItem.label || "предмет",
              prevBox: curBox,
              signal: ac.signal
            });
            if (ra && ra.costRub > 0) recordGameCopilotSpend(ra.costRub, model);
            if (!isAlive()) return;
            if (ra && ra.ok && ra.found && ra.box) {
              anchorBaseBox = { ...ra.box };
              anchorBaseItem = {
                kind: "object",
                label: curItem.label || "",
                box: { ...ra.box },
                contour: []
              };
              curBox = { ...ra.box };
              curItem = anchorBaseItem;
              drawnBox = { ...ra.box };
              lostSinceAt = 0;
              shiftSinceRedrawPx = 0;
              lastOffscreenDir = "";
              const reInitCmd = `INIT ${phys.x} ${phys.y} ${phys.width} ${phys.height} ${ra.box.x1} ${ra.box.y1} ${ra.box.x2} ${ra.box.y2} ${hwndClean}\n`;
              await sendCopilotTrackerCmd(reInitCmd, 1800);
              if (!isAlive()) return;
              sendMarkerCmdSafe({
                action: "track-redraw",
                items: [curItem],
                color: gameCopilot.normalizeMarkerColor(getAppConfig().gameCopilotMarkerColor),
                displayBounds: b
              });
            }
          } catch (_) {
          } finally {
            reacquiring = false;
          }
        })();
      }
    }

    const spent = Date.now() - t0;
    scheduleNext(Math.max(30, GAME_COPILOT_TRACK_POLL_MS - spent));
  };

  // Инициализируем локальный шаблон в воркере и запускаем цикл 150 мс
  const initCmd = `INIT ${phys.x} ${phys.y} ${phys.width} ${phys.height} ${anchorBaseBox.x1} ${anchorBaseBox.y1} ${anchorBaseBox.x2} ${anchorBaseBox.y2} ${hwndClean}\n`;
  sendCopilotTrackerCmd(initCmd, 2500).then((initRes) => {
    if (!isAlive()) return;
    if (initRes && initRes.ok) {
      scheduleNext(GAME_COPILOT_TRACK_POLL_MS);
    } else {
      // Фоллбэк: если воркер недоступен — обычный 5с таймер показа
      stopActiveGameCopilotTracking();
      if (gameCopilotMarkerDemoTimer) clearTimeout(gameCopilotMarkerDemoTimer);
      gameCopilotMarkerDemoTimer = setTimeout(() => {
        gameCopilotMarkerDemoTimer = null;
        hideGameCopilotMarkers(false);
      }, GAME_COPILOT_MARKER_STATIC_MS);
    }
  }).catch(() => {
    if (isAlive()) stopActiveGameCopilotTracking();
  });

  return true;
}

let gameCopilotInputWin = null;
let gameCopilotInputLoaded = false;
let gameCopilotInputIdleTimer = null;
let gameCopilotLastSourceHwnd = "";

function restoreGameFocus(hwnd) {
  const h = String(hwnd || "").trim();
  if (!h || !/^\d+$/.test(h) || h === "0") return;
  if (process.platform !== "win32") return;
  const exe = getHelperPath("ForegroundHelper.exe");
  if (!fs.existsSync(exe)) return;
  try {
    execFile(exe, ["--focus", h], { windowsHide: true, timeout: 1000 }, () => {});
  } catch (_) {}
}

function getNormalizedDisplayBounds(displayOrBounds) {
  const src = (displayOrBounds && displayOrBounds.bounds) ? displayOrBounds.bounds : displayOrBounds;
  if (src && typeof src === "object" && Number.isFinite(Number(src.width)) && Number(src.width) > 100) {
    return {
      x: Math.round(Number(src.x) || 0),
      y: Math.round(Number(src.y) || 0),
      width: Math.round(Number(src.width)),
      height: Math.round(Number(src.height) || 1080)
    };
  }
  const p = screen.getPrimaryDisplay();
  return (p && p.bounds) ? { ...p.bounds } : { x: 0, y: 0, width: 1920, height: 1080 };
}

function scheduleGameCopilotMarkerIdleDestroy() {
  if (gameCopilotMarkerIdleTimer) { clearTimeout(gameCopilotMarkerIdleTimer); gameCopilotMarkerIdleTimer = null; }
  gameCopilotMarkerIdleTimer = setTimeout(() => {
    gameCopilotMarkerIdleTimer = null;
    if (gameCopilotMarkerWin && !gameCopilotMarkerWin.isDestroyed() && !gameCopilotMarkerWin.isVisible()) {
      try { gameCopilotMarkerWin.destroy(); } catch (_) {}
      gameCopilotMarkerWin = null;
      gameCopilotMarkerLoaded = false;
    }
  }, 5 * 60 * 1000);
}

function ensureGameCopilotMarkerWindow(displayBounds) {
  if (gameCopilotMarkerIdleTimer) { clearTimeout(gameCopilotMarkerIdleTimer); gameCopilotMarkerIdleTimer = null; }
  const b = getNormalizedDisplayBounds(displayBounds);
  // Минус 1px снизу — защита от Windows DWM-бага чёрного фона на полноэкранных transparent окнах Chromium
  const winBounds = { x: b.x, y: b.y, width: b.width, height: Math.max(200, b.height - 1) };
  if (gameCopilotMarkerWin && !gameCopilotMarkerWin.isDestroyed()) {
    try { gameCopilotMarkerWin.setBounds(winBounds); } catch (_) {}
    return gameCopilotMarkerWin;
  }
  gameCopilotMarkerLoaded = false;
  gameCopilotMarkerWin = new BrowserWindow({
    x: winBounds.x,
    y: winBounds.y,
    width: winBounds.width,
    height: winBounds.height,
    title: "Vektor AI — AR-подсветка Штурмана",
    frame: false,
    thickFrame: false,
    transparent: true,
    backgroundColor: "#00000000",
    resizable: false,
    maximizable: false,
    fullscreenable: false,
    skipTaskbar: true,
    alwaysOnTop: true,
    focusable: false,
    hasShadow: false,
    show: false,
    icon: getAssetPath("icon.png"),
    webPreferences: {
      preload: path.join(appDir, "preload.js"),
      contextIsolation: true,
      nodeIntegration: false
    }
  });
  gameCopilotMarkerWin.setAlwaysOnTop(true, "screen-saver", 4);
  try { gameCopilotMarkerWin.setIgnoreMouseEvents(true); } catch (_) {}
  if (liveTrCore.supportsExcludeFromCapture(process.platform, os.release())) {
    try { gameCopilotMarkerWin.setContentProtection(true); } catch (_) {}
  }
  stripNativeWindowFrame(gameCopilotMarkerWin);
  gameCopilotMarkerWin.loadFile(path.join(appDir, "ui", "game-copilot-marker.html"));
  gameCopilotMarkerWin.webContents.once("did-finish-load", () => {
    gameCopilotMarkerLoaded = true;
  });
  gameCopilotMarkerWin.on("closed", () => {
    stopMarkerCursorPoll();
    stopActiveGameCopilotTracking();
    gameCopilotMarkerActive = false;
    gameCopilotMarkerWin = null;
    gameCopilotMarkerLoaded = false;
  });
  return gameCopilotMarkerWin;
}

function showGameCopilotMarkers(displayBounds, items, opts = {}) {
  if (!Array.isArray(items) || !items.length) return;
  if (gameCopilotMarkerDemoTimer) { clearTimeout(gameCopilotMarkerDemoTimer); gameCopilotMarkerDemoTimer = null; }
  if (gameCopilotMarkerHideDelayTimer) { clearTimeout(gameCopilotMarkerHideDelayTimer); gameCopilotMarkerHideDelayTimer = null; }
  stopActiveGameCopilotTracking();

  const b = getNormalizedDisplayBounds(displayBounds);
  const winBounds = { x: b.x, y: b.y, width: b.width, height: Math.max(200, b.height - 1) };
  const win = ensureGameCopilotMarkerWindow(b);
  const payload = {
    action: "show",
    items,
    color: gameCopilot.normalizeMarkerColor(getAppConfig().gameCopilotMarkerColor),
    displayBounds: b
  };
  gameCopilotMarkerActive = true;

  const dispatch = () => {
    if (!win || win.isDestroyed() || !gameCopilotMarkerActive) return;
    try { win.setBounds(winBounds); } catch (_) {}
    try { win.setIgnoreMouseEvents(true); } catch (_) {}
    try { win.setAlwaysOnTop(true, "screen-saver", 4); } catch (_) {}
    try { win.showInactive(); } catch (_) {}
    try { win.setAlwaysOnTop(true, "screen-saver", 4); } catch (_) {}
    try { win.webContents.send("game-copilot-marker-command", payload); } catch (_) {}
    startMarkerCursorPoll(b);
  };
  if (gameCopilotMarkerLoaded) {
    dispatch();
  } else {
    win.webContents.once("did-finish-load", () => {
      gameCopilotMarkerLoaded = true;
      dispatch();
    });
  }

  const hasObject = items.some((it) => it && it.kind === "object" && it.box);
  const isMultiMarkers = items.length > 1;
  const shouldTrack = !opts.isDemo && !opts.disableTracking && !isMultiMarkers && hasObject && process.platform === "win32";
  if (shouldTrack) {
    startGameCopilotObjectTracking({
      display: opts.display || gameCopilotLastDisplay,
      displayBounds: b,
      items,
      sourceHwnd: opts.sourceHwnd || gameCopilotLastSourceHwnd
    });
  } else {
    const lifetimeMs = opts.autoHideMs > 0
      ? opts.autoHideMs
      : (isMultiMarkers ? GAME_COPILOT_MARKER_MULTI_MS : GAME_COPILOT_MARKER_STATIC_MS);
    gameCopilotMarkerDemoTimer = setTimeout(() => {
      gameCopilotMarkerDemoTimer = null;
      hideGameCopilotMarkers(false);
    }, lifetimeMs);
  }
}

function hideGameCopilotMarkers(immediate = false) {
  if (gameCopilotMarkerDemoTimer) { clearTimeout(gameCopilotMarkerDemoTimer); gameCopilotMarkerDemoTimer = null; }
  if (gameCopilotMarkerHideDelayTimer) { clearTimeout(gameCopilotMarkerHideDelayTimer); gameCopilotMarkerHideDelayTimer = null; }
  stopActiveGameCopilotTracking();
  stopMarkerCursorPoll();
  gameCopilotMarkerActive = false;

  if (!gameCopilotMarkerWin || gameCopilotMarkerWin.isDestroyed()) return;
  const w = gameCopilotMarkerWin;
  try { w.webContents.send("game-copilot-marker-command", { action: "clear", immediate: Boolean(immediate) }); } catch (_) {}
  if (immediate) {
    try { w.hide(); } catch (_) {}
    scheduleGameCopilotMarkerIdleDestroy();
  } else {
    gameCopilotMarkerHideDelayTimer = setTimeout(() => {
      gameCopilotMarkerHideDelayTimer = null;
      if (w && !w.isDestroyed() && !gameCopilotMarkerActive) {
        try { w.hide(); } catch (_) {}
        scheduleGameCopilotMarkerIdleDestroy();
      }
    }, 220);
  }
}

function openGameCopilotTestMarker() {
  let disp = screen.getPrimaryDisplay();
  try { disp = screen.getDisplayNearestPoint(screen.getCursorScreenPoint()); } catch (_) {}
  const demoItems = [
    {
      kind: "word",
      label: "Кнопка PLAY",
      box: { x1: 230, y1: 260, x2: 390, y2: 320 },
      contour: []
    },
    {
      kind: "object",
      label: "Боевой нож",
      box: { x1: 560, y1: 410, x2: 750, y2: 565 },
      contour: []
    }
  ];
  showGameCopilotMarkers(disp.bounds, demoItems, { isDemo: true, autoHideMs: GAME_COPILOT_MARKER_STATIC_MS });
  return { ok: true };
}

function getGameCopilotInputBounds(display) {
  const d = display || gameCopilotLastDisplay || screen.getPrimaryDisplay();
  const wa = (d && (d.workArea || d.bounds)) || { x: 0, y: 0, width: 1920, height: 1080 };
  const w = Math.min(540, Math.max(320, wa.width - 48));
  const h = 76;
  const x = Math.round(wa.x + (wa.width - w) / 2);
  const pos = gameCopilot.normalizePosition(getAppConfig().gameCopilotPosition);
  const y = pos.startsWith("top-")
    ? Math.round(wa.y + 84)
    : Math.round(wa.y + wa.height - h - 96);
  return { x, y, width: w, height: h };
}

function scheduleGameCopilotInputIdleDestroy() {
  if (gameCopilotInputIdleTimer) { clearTimeout(gameCopilotInputIdleTimer); gameCopilotInputIdleTimer = null; }
  gameCopilotInputIdleTimer = setTimeout(() => {
    gameCopilotInputIdleTimer = null;
    if (gameCopilotInputWin && !gameCopilotInputWin.isDestroyed() && !gameCopilotInputWin.isVisible()) {
      try { gameCopilotInputWin.destroy(); } catch (_) {}
      gameCopilotInputWin = null;
      gameCopilotInputLoaded = false;
    }
  }, 5 * 60 * 1000);
}

function ensureGameCopilotInputWindow(display) {
  if (gameCopilotInputIdleTimer) { clearTimeout(gameCopilotInputIdleTimer); gameCopilotInputIdleTimer = null; }
  const b = getGameCopilotInputBounds(display);
  if (gameCopilotInputWin && !gameCopilotInputWin.isDestroyed()) {
    try { gameCopilotInputWin.setBounds(b); } catch (_) {}
    return gameCopilotInputWin;
  }
  gameCopilotInputLoaded = false;
  gameCopilotInputWin = new BrowserWindow({
    x: b.x,
    y: b.y,
    width: b.width,
    height: b.height,
    title: "Vektor AI — Вопрос Штурману",
    frame: false,
    thickFrame: false,
    transparent: true,
    backgroundColor: "#00000000",
    resizable: false,
    maximizable: false,
    fullscreenable: false,
    skipTaskbar: true,
    alwaysOnTop: true,
    focusable: true,
    hasShadow: false,
    show: false,
    icon: getAssetPath("icon.png"),
    webPreferences: {
      preload: path.join(appDir, "preload.js"),
      contextIsolation: true,
      nodeIntegration: false
    }
  });
  gameCopilotInputWin.setAlwaysOnTop(true, "screen-saver", 4);
  if (liveTrCore.supportsExcludeFromCapture(process.platform, os.release())) {
    try { gameCopilotInputWin.setContentProtection(true); } catch (_) {}
  }
  stripNativeWindowFrame(gameCopilotInputWin);
  gameCopilotInputWin.loadFile(path.join(appDir, "ui", "game-copilot-input.html"));
  gameCopilotInputWin.webContents.once("did-finish-load", () => {
    gameCopilotInputLoaded = true;
  });
  gameCopilotInputWin.on("closed", () => {
    gameCopilotInputWin = null;
    gameCopilotInputLoaded = false;
  });
  return gameCopilotInputWin;
}

function openGameCopilotTextInputWindow(captureId) {
  const cap = gameCopilotCaptures.get(String(captureId || "")) || null;
  const disp = (cap && cap.display) || gameCopilotLastDisplay || screen.getPrimaryDisplay();
  gameCopilotLastDisplay = disp;
  if (gameCopilotWin && !gameCopilotWin.isDestroyed() && gameCopilotWin.isVisible()) {
    try { gameCopilotWin.hide(); } catch (_) {}
  }
  gameCopilotPhase = "input";
  const win = ensureGameCopilotInputWindow(disp);
  const payload = {
    action: "open",
    captureId: String(captureId || ""),
    theme: getAppConfig().theme || "aurora",
    squareFrames: Boolean(getAppConfig().squareFrames)
  };
  const dispatch = () => {
    if (!win || win.isDestroyed()) return;
    try { win.setBounds(getGameCopilotInputBounds(disp)); } catch (_) {}
    try { win.setAlwaysOnTop(true, "screen-saver", 4); } catch (_) {}
    try { win.show(); } catch (_) {}
    try { win.focus(); } catch (_) {}
    try { win.webContents.focus(); } catch (_) {}
    try { win.webContents.send("game-copilot-input-command", payload); } catch (_) {}
  };
  if (gameCopilotInputLoaded) {
    dispatch();
  } else {
    win.webContents.once("did-finish-load", () => {
      gameCopilotInputLoaded = true;
      dispatch();
    });
  }
}

function closeGameCopilotTextInputWindow(restoreFocus = true) {
  if (gameCopilotInputWin && !gameCopilotInputWin.isDestroyed()) {
    try { gameCopilotInputWin.webContents.send("game-copilot-input-command", { action: "close" }); } catch (_) {}
    try { gameCopilotInputWin.hide(); } catch (_) {}
    scheduleGameCopilotInputIdleDestroy();
  }
  if (restoreFocus && gameCopilotLastSourceHwnd) {
    restoreGameFocus(gameCopilotLastSourceHwnd);
  }
}

function buildGameCopilotUiPrefs() {
  return {
    outputMode: gameCopilot.normalizeOutputMode(getAppConfig().gameCopilotOutput),
    autoHideSec: gameCopilot.normalizeAutoHideSec(getAppConfig().gameCopilotAutoHideSec),
    position: gameCopilot.normalizePosition(getAppConfig().gameCopilotPosition),
    fontSize: gameCopilot.normalizeFontSize(getAppConfig().gameCopilotFontSize),
    voice: gameCopilot.normalizeVoice(getAppConfig().gameCopilotVoice),
    typingSpeed: gameCopilot.normalizeTypingSpeed(getAppConfig().gameCopilotTypingSpeed),
    inputMode: gameCopilot.normalizeInputMode(getAppConfig().gameCopilotInputMode),
    hotkey: getHotkeys().gameCopilot || DEFAULT_HOTKEYS.gameCopilot,
    theme: getAppConfig().theme || "aurora",
    squareFrames: Boolean(getAppConfig().squareFrames)
  };
}

let copilotLoggerInstance = null;
function getCopilotLogger() {
  if (!copilotLoggerInstance) {
    copilotLoggerInstance = copilotLoggerMod.createCopilotLogger({
      logsDir: getLogsDir(),
      isDev: IS_DEV_LOG_RECEIVER,
      appVersion: app.getVersion(),
      redactFn: redactSecrets,
      onRotateAsync: () => rotateLogsDirAsync(40)
    });
  }
  return copilotLoggerInstance;
}

let pendingCopilotClarification = null; // { createdAt, gameTitle, processName, timer }
const GAME_COPILOT_CLARIFY_TTL_MS = 30000;

function clearPendingCopilotClarification() {
  if (pendingCopilotClarification && pendingCopilotClarification.timer) {
    clearTimeout(pendingCopilotClarification.timer);
  }
  pendingCopilotClarification = null;
}

function setPendingCopilotClarification({ gameTitle = "", processName = "" } = {}) {
  clearPendingCopilotClarification();
  const timer = setTimeout(() => { pendingCopilotClarification = null; }, GAME_COPILOT_CLARIFY_TTL_MS);
  pendingCopilotClarification = { createdAt: Date.now(), gameTitle, processName, timer };
}

function getActivePendingCopilotClarification() {
  if (!pendingCopilotClarification) return null;
  if (Date.now() - pendingCopilotClarification.createdAt > GAME_COPILOT_CLARIFY_TTL_MS) {
    clearPendingCopilotClarification();
    return null;
  }
  return {
    createdAt: pendingCopilotClarification.createdAt,
    gameTitle: pendingCopilotClarification.gameTitle,
    processName: pendingCopilotClarification.processName
  };
}

let lastCopilotLocateState = null;
let gameCopilotRetryShortcutRegistered = false;
let gameCopilotRetryShortcutAccel = "";
let gameCopilotRetryBusy = false;
const GAME_COPILOT_RETRY_TTL_MS = 30000;

function isGameCopilotRetryWindowActive() {
  return Boolean(
    lastCopilotLocateState &&
    lastCopilotLocateState.expiresAt > Date.now() &&
    (Number(lastCopilotLocateState.retryCount) || 0) < 3 &&
    Array.isArray(lastCopilotLocateState.excludedBoxes) &&
    lastCopilotLocateState.excludedBoxes.length > 0
  );
}

function unregisterGameCopilotRetryShortcut() {
  if (!gameCopilotRetryShortcutRegistered && !gameCopilotRetryShortcutAccel) return;
  const acc = gameCopilotRetryShortcutAccel;
  gameCopilotRetryShortcutRegistered = false;
  gameCopilotRetryShortcutAccel = "";
  if (acc) {
    try { globalShortcut.unregister(acc); } catch (_) {}
  }
}

function registerGameCopilotRetryShortcut() {
  unregisterGameCopilotRetryShortcut();
  if (getHotkeysPausedForCapture() || !isGameCopilotRetryWindowActive()) return false;
  let acc = "";
  try {
    const hk = getHotkeys();
    acc = String(hk.gameCopilotRetry || "").trim();
    if (!acc) return false;
    const normAcc = acc.toLowerCase();
    for (const [k, v] of Object.entries(hk || {})) {
      if (k === "gameCopilotRetry") continue;
      if (String(v || "").trim().toLowerCase() === normAcc) return false;
    }
    if (clipboardLiveRuntime.isLiveClickThroughConflict(normAcc)) return false;
  } catch (_) {
    return false;
  }
  try {
    const ok = globalShortcut.register(acc, () => {
      triggerGameCopilotRetry().catch(() => {});
    });
    if (ok) {
      gameCopilotRetryShortcutRegistered = true;
      gameCopilotRetryShortcutAccel = acc;
      return true;
    }
  } catch (_) {}
  return false;
}

function clearGameCopilotLocateState() {
  if (lastCopilotLocateState && lastCopilotLocateState.timer) {
    clearTimeout(lastCopilotLocateState.timer);
  }
  lastCopilotLocateState = null;
  unregisterGameCopilotRetryShortcut();
}

function saveGameCopilotLocateState(nextState) {
  if (lastCopilotLocateState && lastCopilotLocateState.timer) {
    clearTimeout(lastCopilotLocateState.timer);
  }
  const retriesUsed = Number(nextState && nextState.retryCount) || 0;
  const hitLimit = retriesUsed >= 3;
  if (!nextState || !nextState.fullPngBuffer || !Array.isArray(nextState.excludedBoxes) || !nextState.excludedBoxes.length || hitLimit) {
    lastCopilotLocateState = null;
    unregisterGameCopilotRetryShortcut();
    return;
  }
  const expiresAt = Date.now() + GAME_COPILOT_RETRY_TTL_MS;
  const timer = setTimeout(() => {
    clearGameCopilotLocateState();
  }, GAME_COPILOT_RETRY_TTL_MS);
  lastCopilotLocateState = { ...nextState, retryCount: retriesUsed, expiresAt, timer };
  registerGameCopilotRetryShortcut();
}

let lastCopilotChatContext = null;
let gameCopilotToChatShortcutRegistered = false;
let gameCopilotToChatShortcutAccel = "";
const GAME_COPILOT_TO_CHAT_TTL_MS = 60000;

function unregisterGameCopilotToChatShortcut() {
  if (!gameCopilotToChatShortcutRegistered && !gameCopilotToChatShortcutAccel) return;
  const acc = gameCopilotToChatShortcutAccel;
  gameCopilotToChatShortcutRegistered = false;
  gameCopilotToChatShortcutAccel = "";
  if (acc) {
    try { globalShortcut.unregister(acc); } catch (_) {}
  }
}

function registerGameCopilotToChatShortcut() {
  unregisterGameCopilotToChatShortcut();
  if (getHotkeysPausedForCapture() || !lastCopilotChatContext || lastCopilotChatContext.expiresAt <= Date.now()) return false;
  let acc = "";
  try {
    const hk = getHotkeys();
    acc = String(hk.gameCopilotToChat || "").trim();
    if (!acc) return false;
    const normAcc = acc.toLowerCase();
    for (const [k, v] of Object.entries(hk || {})) {
      if (k === "gameCopilotToChat") continue;
      if (String(v || "").trim().toLowerCase() === normAcc) return false;
    }
    if (clipboardLiveRuntime.isLiveClickThroughConflict(normAcc)) return false;
  } catch (_) {
    return false;
  }
  try {
    const ok = globalShortcut.register(acc, () => {
      continueLastCopilotInChat().catch(() => {});
    });
    if (ok) {
      gameCopilotToChatShortcutRegistered = true;
      gameCopilotToChatShortcutAccel = acc;
      return true;
    }
  } catch (_) {}
  return false;
}

function clearGameCopilotChatContext() {
  if (lastCopilotChatContext && lastCopilotChatContext.timer) {
    clearTimeout(lastCopilotChatContext.timer);
  }
  lastCopilotChatContext = null;
  unregisterGameCopilotToChatShortcut();
}

function saveGameCopilotChatContext(ctx) {
  clearGameCopilotChatContext();
  if (!ctx) return;
  const expiresAt = Date.now() + GAME_COPILOT_TO_CHAT_TTL_MS;
  const timer = setTimeout(() => {
    clearGameCopilotChatContext();
  }, GAME_COPILOT_TO_CHAT_TTL_MS);
  lastCopilotChatContext = { ...ctx, expiresAt, timer };
  registerGameCopilotToChatShortcut();
}

async function continueLastCopilotInChat(override = null) {
  const src = override || (lastCopilotChatContext && lastCopilotChatContext.expiresAt > Date.now() ? lastCopilotChatContext : null);
  if (!src) return { ok: false, error: "Нет свежего ответа штурмана для переноса" };

  abortActiveGameCopilotRequest();
  if (gameCopilotWin && !gameCopilotWin.isDestroyed()) {
    try { gameCopilotWin.webContents.send("game-copilot-command", { action: "abort-hide" }); } catch (_) {}
    try { gameCopilotWin.hide(); } catch (_) {}
  }
  gameCopilotPhase = "idle";
  hideGameCopilotMarkers(true);
  if (!override) clearGameCopilotChatContext();

  let imageDataUrl = "";
  if (Array.isArray(src.markers) && src.markers.length && (src.fullPngBuffer || src.imageBase64) && copilotImage && typeof copilotImage.renderAnnotatedCopilotScreenshot === "function") {
    imageDataUrl = copilotImage.renderAnnotatedCopilotScreenshot({
      fullPngBuffer: src.fullPngBuffer || null,
      imageBase64: src.imageBase64 || "",
      markers: src.markers,
      markerColor: getAppConfig().gameCopilotMarkerColor || "cyan",
      nativeImage
    });
  }
  if (!imageDataUrl && src.imageBase64) {
    imageDataUrl = String(src.imageBase64).startsWith("data:")
      ? String(src.imageBase64)
      : `data:image/jpeg;base64,${src.imageBase64}`;
  } else if (!imageDataUrl && src.fullPngBuffer && Buffer.isBuffer(src.fullPngBuffer)) {
    try {
      const ni = nativeImage.createFromBuffer(src.fullPngBuffer);
      const sz = ni && !ni.isEmpty() ? ni.getSize() : null;
      const resized = (sz && sz.width > 1920) ? ni.resize({ width: 1920, quality: "good" }) : ni;
      const jpg = resized && !resized.isEmpty() ? resized.toJPEG(88) : null;
      if (jpg && jpg.length) imageDataUrl = `data:image/jpeg;base64,${jpg.toString("base64")}`;
    } catch (_) {}
  }

  const parts = [];
  if (src.gameTitle || src.processName) {
    parts.push(`[Экран: ${src.gameTitle || src.processName}]`);
  }
  if (src.question) {
    parts.push(`Вопрос: ${src.question}`);
  }
  if (src.answer) {
    parts.push(`Ответ ИИ-штурмана: ${src.answer}`);
  }
  if (!parts.length) {
    parts.push("Разбери этот экран подробнее.");
  } else if (src.answer) {
    parts.push("Продолжи разбор подробнее:");
  }
  const promptText = parts.join("\n\n");

  const win = openAgentWindow(false, { keepCurrentTab: true });
  if (win && !win.isDestroyed()) {
    const payload = src.answer
      ? {
          text: "",
          imageDataUrl,
          imageName: "Экран штурмана",
          autoSend: false,
          copilotTurn: {
            question: src.question || "Подсказка по экрану",
            answer: src.answer,
            gameTitle: src.gameTitle || src.processName || ""
          }
        }
      : {
          text: promptText,
          imageDataUrl,
          imageName: "Экран штурмана",
          autoSend: false
        };
    const sendPayload = () => {
      if (!win || win.isDestroyed()) return;
      bringWindowAboveEverything(win, true);
      win.webContents.send("agent-new-chat-insert", payload);
    };
    const meta = cardMeta.get(win.id);
    if (meta && meta.loaded) sendPayload();
    else win.webContents.once("did-finish-load", () => setTimeout(sendPayload, 120));
  }
  return { ok: true };
}

async function triggerGameCopilotRetry() {
  if (!lastCopilotLocateState || lastCopilotLocateState.expiresAt <= Date.now()) {
    clearGameCopilotLocateState();
    return { ok: false, reason: "expired" };
  }
  if (gameCopilotRetryBusy) return { ok: false, reason: "busy" };
  const st = lastCopilotLocateState;
  const retriesUsed = Number(st.retryCount) || 0;
  if (retriesUsed >= 3 || !Array.isArray(st.excludedBoxes) || !st.excludedBoxes.length) {
    const msg = "Уже проверил 3 раза — попробуй сдвинуть камеру или уточнить запрос.";
    showAndSendGameCopilotCommand(st.display, {
      action: "external-result",
      text: msg,
      isError: false,
      ...buildGameCopilotUiPrefs()
    });
    clearGameCopilotLocateState();
    return { ok: false, reason: "limit" };
  }

  gameCopilotRetryBusy = true;
  abortActiveGameCopilotRequest();
  hideGameCopilotMarkers(true);

  const rid = `gc_retry_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
  const ac = new AbortController();
  gameCopilotAbortCtrl = ac;
  gameCopilotActiveReqId = rid;
  gameCopilotPhase = "busy";

  showAndSendGameCopilotCommand(st.display, {
    action: "external-status",
    reset: true,
    status: "Исключаю прошлую зону и ищу в другом месте…",
    ...buildGameCopilotUiPrefs()
  });

  try {
    const gwCreds = ruGateways.resolveGatewayCredentials(getAppConfig(), DEFAULT_DEEPSEEK_KEY, DEFAULT_ROUTER_URL);
    const apiKey = gwCreds.apiKey;
    const baseUrl = gwCreds.apiUrl;
    const onStatus = (status) => {
      if (gameCopilotActiveReqId !== rid || ac.signal.aborted) return;
      showAndSendGameCopilotCommand(st.display, {
        action: "external-status",
        reset: false,
        status
      });
    };

    const res = await gameCopilot.runUniversalCopilotAgent({
      apiKey,
      baseUrl,
      sniperModelSetting: getAppConfig().gameCopilotSniperModel,
      question: st.question,
      gameTitle: st.gameTitle,
      processName: st.processName,
      fullPngBuffer: st.fullPngBuffer,
      displayPhysRect: st.displayPhysRect,
      workRectPhys: st.workRectPhys,
      ocrItems: Array.isArray(st.ocrItems) ? st.ocrItems : [],
      uiTreeData: st.uiTreeData || null,
      excludedDisplayBoxes: st.excludedBoxes,
      retryHint: "The user pressed Retry ('wrong place — look elsewhere'). All previous highlight areas are darkened and crossed out with red X marks. Re-examine the rest of the screen carefully using inspect_regions, compare_regions, search_screen_text, or inspect_ui_elements and highlight only the genuine target(s), or honestly report if not found.",
      signal: ac.signal,
      imageOps: copilotImage,
      nativeImage,
      timeoutMs: 36000,
      onStatus
    });

    if (gameCopilotActiveReqId !== rid || ac.signal.aborted || res.aborted) {
      return { ok: false, aborted: true };
    }
    if (res.costRub > 0) {
      recordGameCopilotSpend(res.costRub, res.modelUsed || gameCopilot.resolveSniperModel(getAppConfig().gameCopilotSniperModel));
    }

    try {
      getCopilotLogger().recordRun({
        trigger: "retry",
        inputMode: gameCopilot.normalizeInputMode(getAppConfig().gameCopilotInputMode),
        sniperSetting: getAppConfig().gameCopilotSniperModel,
        window: {
          process: st.processName || "",
          title: st.gameTitle || "",
          displayBounds: st.displayBounds,
          displayPhys: st.displayPhysRect,
          crop: st.cropMeta || { shouldCrop: false },
          brightness: st.brightnessMeta || {}
        },
        stt: { used: false, ok: false, transcript: st.question || "" },
        route: "retry_excluded",
        extracted: res.extracted || (st.isMulti ? { targets: st.targets, hudBoxes: st.hudBoxes } : null),
        stages: res.stages || [],
        result: {
          ok: Boolean(res.ok),
          foundCount: Array.isArray(res.markers) ? res.markers.length : 0,
          markers: res.markers || [],
          answer: res.text || "",
          totalMs: res.totalMs || 0,
          totalCostRub: res.costRub || 0,
          error: res.error || ""
        }
      });
    } catch (_) {}

      if (res.ok && res.found && Array.isArray(res.markers) && res.markers.length) {
        const addedBoxes = res.markers.map((m) => m && m.box).filter(Boolean);
        st.excludedBoxes = [...st.excludedBoxes, ...addedBoxes].slice(0, 16);
        st.retryCount = retriesUsed + 1;
        saveGameCopilotLocateState(st);
      showGameCopilotMarkers(st.displayBounds, res.markers, {
        display: st.display,
        sourceHwnd: st.sourceHwnd
      });
      gameCopilotPhase = "visible";
      saveGameCopilotChatContext({
        question: st.question || "",
        answer: res.text || "Нашёл в другом месте — подсветил на экране.",
        gameTitle: st.gameTitle || "",
        processName: st.processName || "",
        imageBase64: "",
        fullPngBuffer: st.fullPngBuffer || null,
        markers: Array.isArray(res.markers) ? res.markers : []
      });
      showAndSendGameCopilotCommand(st.display, {
        action: "external-result",
        text: res.text || "Нашёл в другом месте — подсветил на экране.",
        isError: false,
        ...buildGameCopilotUiPrefs()
      });
      return { ok: true, found: true, markers: res.markers, costRub: res.costRub };
    }

    clearGameCopilotLocateState();
    gameCopilotPhase = "visible";
    showAndSendGameCopilotCommand(st.display, {
      action: "external-result",
      text: res.text || res.error || "В других зонах предмет не найден — попробуй сдвинуть камеру.",
      isError: !res.ok,
      ...buildGameCopilotUiPrefs()
    });
    return { ok: Boolean(res.ok), found: false, costRub: res.costRub };
  } catch (err) {
    if (ac.signal.aborted) return { ok: false, aborted: true };
    clearGameCopilotLocateState();
    gameCopilotPhase = "visible";
    showAndSendGameCopilotCommand(st.display, {
      action: "external-result",
      text: (err && err.message) || "Ошибка повторного поиска",
      isError: true,
      ...buildGameCopilotUiPrefs()
    });
    return { ok: false, error: (err && err.message) || "Ошибка повторного поиска" };
  } finally {
    gameCopilotRetryBusy = false;
    if (gameCopilotActiveReqId === rid) {
      gameCopilotAbortCtrl = null;
      gameCopilotActiveReqId = "";
    }
  }
}

async function triggerGameCopilot() {
  // Повторное нажатие хоткея при открытом окне текстового ввода — мгновенно скрывает и возвращает фокус в игру
  if (gameCopilotInputWin && !gameCopilotInputWin.isDestroyed() && gameCopilotInputWin.isVisible() && gameCopilotPhase === "input") {
    closeGameCopilotTextInputWindow(true);
    gameCopilotPhase = "idle";
    return { ok: true, action: "close-input" };
  }

  // Повторное нажатие во время записи микрофона — мгновенно отправляет вопрос (или анализ экрана)
  if (gameCopilotWin && !gameCopilotWin.isDestroyed() && gameCopilotWin.isVisible() && gameCopilotPhase === "listening") {
    try {
      gameCopilotWin.webContents.send("game-copilot-command", { action: "finish-listen" });
    } catch (_) {}
    return { ok: true, action: "finish-listen" };
  }

  // Повторное нажатие во время стрима/озвучки — мгновенно прерываем старый запрос, убираем AR-маркеры и начинаем новый кадр
  abortActiveGameCopilotRequest();
  clearGameCopilotLocateState();
  hideGameCopilotMarkers(true);

  const [fg, fastShot] = await Promise.all([
    getForegroundWindowFullInfo(),
    captureAllDisplaysFastWin32()
  ]);
  const cap = await captureActiveDisplayForCopilot(fg, fastShot);
  const captureId = `cap_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;

  const ownProcs = new Set(["electron", "vektor ai", "vektor-ai", "deepseek desktop assistant"]);
  const isOwn = ownProcs.has(String(fg.processName || "").toLowerCase());
  const gameTitle = isOwn ? "" : String(fg.title || "").trim().slice(0, 100);
  const processName = isOwn ? "" : String(fg.processName || "").trim().slice(0, 60);
  const sourceHwnd = isOwn ? "" : String(fg.hwnd || "").trim();
  if (sourceHwnd) gameCopilotLastSourceHwnd = sourceHwnd;

  const displayBounds = getNormalizedDisplayBounds(cap.display);
  const ocrWasWarm = Boolean(copilotOcrProc && !copilotOcrProc.killed && copilotOcrReady);
  const capEntry = {
    imageBase64: cap.imageBase64,
    bytes: cap.bytes,
    imgSize: cap.imgSize || null,
    fullPngBuffer: cap.fullPngBuffer || cap.pngBuffer || null,
    displayPhysRect: cap.displayPhysRect || getPhysicalRectForDisplay(cap.display, displayBounds),
    windowCropInfo: cap.windowCropInfo || null,
    gameTitle,
    processName,
    sourceHwnd,
    display: cap.display,
    displayBounds,
    ocrWasWarm,
    ocrItems: null,
    ocrPromise: null,
    uiTreeData: null,
    uiTreePromise: null,
    workingCache: {},
    createdAt: Date.now()
  };

  // Запускаем фоновый полноразмерный WinRT OCR немедленно (0 мс задержки пока пользователь говорит или печатает!)
  if (cap.pngBuffer && cap.pngBuffer.length) {
    capEntry.ocrPromise = runCopilotOcrFromPngBuffer(cap.pngBuffer)
      .then((ocrRes) => {
        const list = (ocrRes && ocrRes.ok && Array.isArray(ocrRes.items)) ? ocrRes.items : [];
        capEntry.ocrItems = list;
        return list;
      })
      .catch(() => {
        capEntry.ocrItems = [];
        return [];
      });
  } else {
    capEntry.ocrItems = [];
    capEntry.ocrPromise = Promise.resolve([]);
  }

  // Параллельный быстрый UIA-скан для обычных/оконных приложений (жёсткий таймаут 450 мс, 0 ₽, пропуск для полноэкранных игр)
  const isFullscreenGame = Boolean(cap.windowCropInfo && cap.windowCropInfo.areaRatio >= 0.985);
  if (!isOwn && sourceHwnd && process.platform === "win32" && !isFullscreenGame) {
    const hwndB64 = Buffer.from(String(sourceHwnd), "utf8").toString("base64");
    const activeCrop = (cap.windowCropInfo && cap.windowCropInfo.shouldCrop) ? cap.windowCropInfo.cropRectPhys : null;
    capEntry.uiTreePromise = runWinGuiAgent(["ui_tree", hwndB64], 450)
      .then((uiRes) => {
        if (!uiRes || !uiRes.ok || !Array.isArray(uiRes.elements)) return null;
        const prepared = gameCopilot.prepareCompactScreenUi(
          uiRes.elements,
          capEntry.displayPhysRect,
          activeCrop,
          copilotImage
        );
        capEntry.uiTreeData = prepared;
        return prepared;
      })
      .catch(() => null);
  } else {
    capEntry.uiTreePromise = Promise.resolve(null);
  }

  gameCopilotCaptures.set(captureId, capEntry);
  while (gameCopilotCaptures.size > 2) {
    const firstKey = gameCopilotCaptures.keys().next().value;
    gameCopilotCaptures.delete(firstKey);
  }

  const inputMode = gameCopilot.normalizeInputMode(getAppConfig().gameCopilotInputMode);
  if (inputMode === "text") {
    openGameCopilotTextInputWindow(captureId);
    return { ok: true, action: "text-input", captureId };
  }

  gameCopilotPhase = "listening";
  showAndSendGameCopilotCommand(cap.display, {
    action: "start",
    captureId,
    gameTitle,
    processName,
    ...buildGameCopilotUiPrefs()
  });
  return { ok: true, action: "start", captureId };
}

function openGameCopilotTestCard() {
  abortActiveGameCopilotRequest();
  let disp = screen.getPrimaryDisplay();
  try { disp = screen.getDisplayNearestPoint(screen.getCursorScreenPoint()); } catch (_) {}
  gameCopilotPhase = "visible";
  showAndSendGameCopilotCommand(disp, {
    action: "test-card",
    ...buildGameCopilotUiPrefs()
  });
  return { ok: true };
}


  function registerIpc() {
  // ==================== ИГРОВОЙ ИИ-ШТУРМАН (GAME COPILOT IPC) ====================
  ipcMain.handle("game-copilot-ask", async (ev, { reqId = "", captureId = "", audioBase64 = "", audioFormat = "wav", hadSpeech = false, textQuestion = "" } = {}) => {
    const rid = String(reqId || `gc_${Date.now()}`);
    abortActiveGameCopilotRequest();
    clearGameCopilotLocateState();
    hideGameCopilotMarkers(true);
    const ac = new AbortController();
    gameCopilotAbortCtrl = ac;
    gameCopilotActiveReqId = rid;
    gameCopilotPhase = "busy";

    const sendEv = (payload) => {
      try {
        if (!ev.sender.isDestroyed()) ev.sender.send("game-copilot-stream-event", { reqId: rid, ...payload });
      } catch (_) {}
    };

    try {
      const cap = gameCopilotCaptures.get(String(captureId || "")) || null;
      const gameTitle = cap ? cap.gameTitle : "";
      const processName = cap ? cap.processName : "";
      const gwCreds = ruGateways.resolveGatewayCredentials(getAppConfig(), DEFAULT_DEEPSEEK_KEY, DEFAULT_DEEPSEEK_URL);
      const apiKey = gwCreds.apiKey;
      const model = ruGateways.resolveCopilotModelForGateway(
        gameCopilot.resolveCopilotModel(getAppConfig().gameCopilotModel),
        gwCreds.id
      );
      const history = gameCopilotSession.getHistory(processName);
      const cleanAudioB64 = String(audioBase64 || "");
      const cleanTextQ = String(textQuestion || "");

      // Построитель рабочего кадра (DPI-кроп активного окна + авто-осветление теней) с кэшированием
      let activeWorkRectUsed = cap && cap.displayPhysRect
        ? { x: 0, y: 0, width: cap.displayPhysRect.width, height: cap.displayPhysRect.height }
        : null;
      const resolveWorkingImageForQuestion = (qText) => {
        if (!cap) return null;
        const wantCrop = Boolean(
          cap.windowCropInfo &&
          cap.windowCropInfo.shouldCrop &&
          !copilotImage.queryMentionsSystemOrDesktop(qText)
        );
        const cacheKey = wantCrop ? "cropped" : "full";
        if (cap.workingCache && cap.workingCache[cacheKey]) {
          activeWorkRectUsed = cap.workingCache[cacheKey].workRectPhys;
          return cap.workingCache[cacheKey];
        }
        if (cap.fullPngBuffer && cap.fullPngBuffer.length) {
          const prep = copilotImage.prepareCopilotWorkingImage({
            fullPngBuffer: cap.fullPngBuffer,
            cropRectPhys: wantCrop ? cap.windowCropInfo.cropRectPhys : null,
            displayPhysSize: cap.displayPhysRect,
            maxWidth: 1920,
            jpegQuality: 88,
            applyShadowLift: true,
            nativeImage
          });
          if (prep && prep.ok && prep.imageBase64) {
            if (cap.workingCache) cap.workingCache[cacheKey] = prep;
            activeWorkRectUsed = prep.workRectPhys;
            return prep;
          }
        }
        const fallbackWork = {
          ok: Boolean(cap.imageBase64),
          imageBase64: cap.imageBase64 || "",
          mime: "image/jpeg",
          imgSize: cap.imgSize || null,
          workRectPhys: activeWorkRectUsed,
          displayPhysSize: cap.displayPhysRect || null
        };
        if (cap.workingCache) cap.workingCache[cacheKey] = fallbackWork;
        return fallbackWork;
      };

      const initialWorkingImg = resolveWorkingImageForQuestion(cleanTextQ);
      const imageBase64 = (initialWorkingImg && initialWorkingImg.imageBase64) || (cap ? cap.imageBase64 : "");

      // В текстовом режиме OCR уже шёл в фоне, забираем сразу; в голосовом не блокируем — параллельный STT идёт одновременно с OCR и UIA!
      let ocrItems = [];
      if (cap) {
        if (Array.isArray(cap.ocrItems)) {
          ocrItems = cap.ocrItems;
        } else if (cap.ocrPromise && !cleanAudioB64) {
          const ocrWaitMs = cap.ocrWasWarm ? 900 : 1600;
          try {
            const raced = await Promise.race([
              cap.ocrPromise,
              new Promise((r) => setTimeout(() => r(null), ocrWaitMs))
            ]);
            if (Array.isArray(raced)) ocrItems = raced;
          } catch (_) {}
        }
      }

      const activeClarify = getActivePendingCopilotClarification();
      if (activeClarify) clearPendingCopilotClarification();
      if (cleanTextQ) sendEv({ type: "transcript", text: cleanTextQ });

      const res = await gameCopilot.streamGameCopilotAnswer({
        apiKey,
        baseUrl: gwCreds.apiUrl,
        model,
        sniperModelSetting: getAppConfig().gameCopilotSniperModel,
        parallelStt: true,
        pendingClarification: activeClarify,
        gameTitle,
        processName,
        history,
        imageBase64,
        fullPngBuffer: cap ? cap.fullPngBuffer : null,
        workingImage: initialWorkingImg,
        resolveWorkingImageForQuestion,
        displayPhysRect: cap ? cap.displayPhysRect : null,
        workRectPhys: initialWorkingImg ? initialWorkingImg.workRectPhys : null,
        audioBase64: cleanAudioB64,
        audioFormat: String(audioFormat || "wav"),
        textQuestion: cleanTextQ,
        ocrItems,
        ocrPromise: cap ? cap.ocrPromise : null,
        uiTreeData: cap ? cap.uiTreeData : null,
        uiTreePromise: cap ? cap.uiTreePromise : null,
        imageOps: copilotImage,
        nativeImage,
        timeoutMs: 36000,
        signal: ac.signal,
        onStatus: (status) => sendEv({ type: "status", status }),
        onTranscript: (text) => sendEv({ type: "transcript", text }),
        onDelta: (chunk, fullText) => sendEv({ type: "delta", chunk, fullText }),
        onMarkers: (items) => {
          if (gameCopilotActiveReqId !== rid || ac.signal.aborted) return;
          if (cap && cap.displayBounds && Array.isArray(items) && items.length) {
            showGameCopilotMarkers(cap.displayBounds, items, {
              display: cap.display,
              sourceHwnd: cap.sourceHwnd
            });
          }
        }
      });

      if (gameCopilotActiveReqId !== rid || ac.signal.aborted || res.aborted) {
        return { ok: false, aborted: true };
      }

      const cropMeta = cap && cap.windowCropInfo
        ? {
            shouldCrop: Boolean(cap.windowCropInfo.shouldCrop),
            rect: cap.windowCropInfo.cropRectPhys || null,
            ratio: cap.windowCropInfo.areaRatio,
            reason: cap.windowCropInfo.reason || ""
          }
        : { shouldCrop: false, rect: null, ratio: null, reason: "" };
      const brightnessMeta = initialWorkingImg && initialWorkingImg.brightness
        ? {
            mean: initialWorkingImg.brightness.mean,
            median: initialWorkingImg.brightness.median,
            shadowLifted: Boolean(initialWorkingImg.shadowLifted)
          }
        : { mean: null, median: null, shadowLifted: false };

      try {
        getCopilotLogger().recordRun({
          trigger: cleanAudioB64 ? "voice" : "text",
          inputMode: gameCopilot.normalizeInputMode(getAppConfig().gameCopilotInputMode),
          sniperSetting: getAppConfig().gameCopilotSniperModel,
          window: {
            process: processName,
            title: gameTitle,
            displayBounds: cap ? cap.displayBounds : null,
            displayPhys: cap ? cap.displayPhysRect : null,
            crop: cropMeta,
            brightness: brightnessMeta
          },
          stt: res.sttInfo || { used: Boolean(cleanAudioB64), ok: Boolean(res.transcript), transcript: res.transcript || cleanTextQ },
          route: res.route || (res.sniperMode ? "sniper_single" : "normal_1hop"),
          extracted: res.extracted || null,
          stages: res.stages || [],
          result: {
            ok: Boolean(res.ok),
            foundCount: Array.isArray(res.markers) ? res.markers.length : 0,
            markers: res.markers || [],
            answer: res.text || "",
            totalMs: res.totalMs || 0,
            totalCostRub: res.costRub || 0,
            error: res.error || ""
          }
        });
      } catch (_) {}

      if (res.ok && (res.text || (res.markers && res.markers.length))) {
        const cleanText = res.text || "";
        const userHistLabel = res.transcript
          ? res.transcript
          : (hadSpeech ? "(голосовой вопрос по экрану)" : "(подсказка по экрану)");
        if (cleanText) gameCopilotSession.recordTurn(processName, userHistLabel, cleanText);
        recordGameCopilotSpend(res.costRub, res.modelUsed || model);

        // Если Этап 0 не увидел список целей — запоминаем ожидание уточняющего ответа на 30 сек (микрофон сам не включаем!)
        if (res.needsClarification) {
          setPendingCopilotClarification({ gameTitle, processName });
        }

        // Сохраняем 30-секундный контекст поиска для повторного «Не туда — ищи ещё» (Alt+Shift+R)
        if (cap && cap.fullPngBuffer && Array.isArray(res.markers) && res.markers.length) {
          const allShownBoxes = res.markers.map((m) => m && m.box ? { ...m.box } : null).filter(Boolean);
          if (allShownBoxes.length) {
            const qFinal = String(res.transcript || cleanTextQ || "").trim();
            const savedOcr = (cap && Array.isArray(cap.ocrItems) && cap.ocrItems.length) ? cap.ocrItems : ocrItems;
            saveGameCopilotLocateState({
              isMulti: Boolean(res.isMulti || res.markers.length > 1),
              retryCount: 0,
              question: qFinal,
              gameTitle,
              processName,
              sourceHwnd: cap.sourceHwnd || "",
              display: cap.display,
              displayBounds: cap.displayBounds,
              displayPhysRect: cap.displayPhysRect,
              fullPngBuffer: cap.fullPngBuffer,
              workRectPhys: activeWorkRectUsed || { x: 0, y: 0, width: cap.displayPhysRect.width, height: cap.displayPhysRect.height },
              ocrItems: Array.isArray(savedOcr) ? savedOcr : [],
              uiTreeData: cap ? cap.uiTreeData : null,
              cropMeta,
              brightnessMeta,
              excludedBoxes: allShownBoxes
            });
          }
        }

        gameCopilotPhase = "visible";
        const hkNow = getHotkeys();
        saveGameCopilotChatContext({
          question: String(res.transcript || cleanTextQ || "").trim(),
          answer: cleanText,
          gameTitle,
          processName,
          imageBase64,
          fullPngBuffer: cap ? cap.fullPngBuffer : null,
          markers: Array.isArray(res.markers) ? res.markers : []
        });
        sendEv({
          type: "done",
          text: cleanText,
          markers: res.markers || [],
          ocrRescued: Boolean(res.ocrRescued),
          sniperMode: Boolean(res.sniperMode),
          needsClarification: Boolean(res.needsClarification),
          stage: res.stage || "",
          modelUsed: res.modelUsed || model,
          modelLabel: friendlyModelName(res.modelUsed || model),
          toChatHotkey: hkNow.gameCopilotToChat || "",
          retryHotkey: hkNow.gameCopilotRetry || "",
          ttftMs: res.ttftMs || 0,
          totalMs: res.totalMs || 0,
          costRub: res.costRub || 0,
          usedFallbackStt: Boolean(res.usedFallbackStt)
        });
        return { ok: true, text: cleanText, markers: res.markers || [], ttftMs: res.ttftMs, totalMs: res.totalMs, costRub: res.costRub };
      }

      gameCopilotPhase = "visible";
      const errMsg = res.error || "Не удалось получить ответ штурмана";
      sendEv({ type: "error", error: errMsg });
      return { ok: false, error: errMsg };
    } catch (err) {
      if (ac.signal.aborted) return { ok: false, aborted: true };
      gameCopilotPhase = "visible";
      const errMsg = (err && err.message) || "Ошибка ИИ-штурмана";
      sendEv({ type: "error", error: errMsg });
      return { ok: false, error: errMsg };
    } finally {
      if (gameCopilotActiveReqId === rid) {
        gameCopilotAbortCtrl = null;
        gameCopilotActiveReqId = "";
      }
    }
  });

  ipcMain.handle("get-copilot-log-status", () => {
    try {
      return { ok: true, ...getCopilotLogger().getStatus() };
    } catch (err) {
      return { ok: false, count: 0, isDev: IS_DEV_LOG_RECEIVER, error: (err && err.message) || "Ошибка" };
    }
  });

  ipcMain.handle("send-copilot-log", async () => {
    try {
      const logger = getCopilotLogger();
      await logger.flush();
      const exp = logger.exportSnapshotFile({
        diagnostics: collectDiagnosticSnapshot(),
        settingsSnapshot: {
          output: gameCopilot.normalizeOutputMode(getAppConfig().gameCopilotOutput),
          inputMode: gameCopilot.normalizeInputMode(getAppConfig().gameCopilotInputMode),
          model: gameCopilot.resolveCopilotModel(getAppConfig().gameCopilotModel),
          sniperModel: gameCopilot.normalizeSniperModelSetting(getAppConfig().gameCopilotSniperModel),
          position: gameCopilot.normalizePosition(getAppConfig().gameCopilotPosition),
          autoHideSec: gameCopilot.normalizeAutoHideSec(getAppConfig().gameCopilotAutoHideSec),
          markerColor: gameCopilot.normalizeMarkerColor(getAppConfig().gameCopilotMarkerColor)
        }
      });
      if (!exp || !exp.ok || !exp.filePath) {
        return { ok: false, error: (exp && exp.error) || "Не удалось сформировать файл лога" };
      }
      rotateLogsDirAsync(40).catch(() => {});
      if (IS_DEV_LOG_RECEIVER) {
        return {
          ok: true,
          mode: "dev",
          filePath: exp.filePath,
          fileName: exp.fileName,
          count: exp.entryCount,
          message: "✓ Сохранено в logs (Dev: постоянное логирование активно)"
        };
      }
      const uploaded = await uploadLogFileToGitHub(exp.filePath, "copilot");
      if (uploaded) {
        return {
          ok: true,
          mode: "uploaded",
          filePath: exp.filePath,
          fileName: exp.fileName,
          count: exp.entryCount,
          message: "✓ Лог отправлен разработчику"
        };
      }
      return {
        ok: false,
        mode: "local_only",
        filePath: exp.filePath,
        fileName: exp.fileName,
        count: exp.entryCount,
        error: "Не удалось отправить по сети — файл сохранён локально в папке логов."
      };
    } catch (err) {
      return { ok: false, error: (err && err.message) || "Не удалось отправить лог штурмана" };
    }
  });

  ipcMain.on("game-copilot-abort", (_ev, { reqId = "" } = {}) => {
    abortActiveGameCopilotRequest(reqId);
    clearPendingCopilotClarification();
    clearGameCopilotLocateState();
    hideGameCopilotMarkers(true);
  });

  ipcMain.on("game-copilot-hide", () => {
    gameCopilotPhase = "idle";
    if (gameCopilotWin && !gameCopilotWin.isDestroyed()) {
      try { gameCopilotWin.hide(); } catch (_) {}
    }
    // AR-маркеры живут независимо (5с таймер слов/статики или трекер объекта до 20с/нацеливания)
    scheduleGameCopilotIdleDestroy();
  });

  ipcMain.on("game-copilot-open-text-input", (_ev, { captureId = "" } = {}) => {
    openGameCopilotTextInputWindow(captureId);
  });

  ipcMain.on("game-copilot-text-submit", (_ev, { captureId = "", text = "" } = {}) => {
    closeGameCopilotTextInputWindow(true);
    const cap = gameCopilotCaptures.get(String(captureId || "")) || null;
    const disp = (cap && cap.display) || gameCopilotLastDisplay || screen.getPrimaryDisplay();
    gameCopilotPhase = "busy";
    showAndSendGameCopilotCommand(disp, {
      action: "ask-text",
      captureId: String(captureId || ""),
      textQuestion: String(text || "").trim(),
      ...buildGameCopilotUiPrefs()
    });
  });

  ipcMain.on("game-copilot-text-cancel", () => {
    closeGameCopilotTextInputWindow(true);
    if (gameCopilotPhase === "input") gameCopilotPhase = "idle";
  });

  ipcMain.on("game-copilot-open-in-chat", (_ev, { captureId = "", text = "" } = {}) => {
    closeGameCopilotTextInputWindow(true);
    if (gameCopilotPhase === "input") gameCopilotPhase = "idle";
    const cap = gameCopilotCaptures.get(String(captureId || "")) || null;
    continueLastCopilotInChat({
      question: String(text || "").trim(),
      answer: "",
      gameTitle: (cap && cap.gameTitle) || "",
      processName: (cap && cap.processName) || "",
      imageBase64: (cap && cap.imageBase64) || "",
      fullPngBuffer: (cap && cap.fullPngBuffer) || null
    }).catch(() => {});
  });

  ipcMain.handle("game-copilot-continue-in-chat", () => continueLastCopilotInChat());

  ipcMain.handle("game-copilot-test-card", () => {
    return openGameCopilotTestCard();
  });

  ipcMain.handle("game-copilot-test-marker", () => {
    return openGameCopilotTestMarker();
  });

  ipcMain.handle("game-copilot-trigger", async () => {
    const caps = getEffectiveFeatureCaps();
    if (!caps.allowF2) {
      return { ok: false, error: "Игровой ИИ-штурман отключён режимом оптимизации." };
    }
    setTimeout(() => { triggerGameCopilot().catch(() => {}); }, 120);
    return { ok: true };
  });

  }

  return {
    registerIpc,
    triggerGameCopilot,
    repositionGameCopilotWindowIfOpen,
    openGameCopilotTestCard,
    openGameCopilotTestMarker,
    isGameCopilotRetryWindowActive,
    hasActiveCopilotChatContext() {
      return Boolean(lastCopilotChatContext && lastCopilotChatContext.expiresAt > Date.now());
    },
    registerGameCopilotRetryShortcut,
    unregisterGameCopilotRetryShortcut,
    registerGameCopilotToChatShortcut,
    unregisterGameCopilotToChatShortcut,
    reregisterShortcutsAfterGlobalReset() {
      if (isGameCopilotRetryWindowActive()) {
        gameCopilotRetryShortcutRegistered = false;
        registerGameCopilotRetryShortcut();
      }
      if (lastCopilotChatContext && lastCopilotChatContext.expiresAt > Date.now()) {
        gameCopilotToChatShortcutRegistered = false;
        registerGameCopilotToChatShortcut();
      }
    },
    onBeforeQuit() {
      try { clearPendingCopilotClarification(); } catch (_) {}
      try { clearGameCopilotLocateState(); } catch (_) {}
      try { stopActiveGameCopilotTracking(); } catch (_) {}
      try { stopMarkerCursorPoll(); } catch (_) {}
      try { stopCopilotOcrWorker(); } catch (_) {}
      try { stopCopilotTrackerWorker(); } catch (_) {}
    },
    onWillQuit() {
      try { flushGameCopilotBalanceHistory("выход"); } catch (_) {}
      try { abortActiveGameCopilotRequest(); } catch (_) {}
      try { clearGameCopilotLocateState(); } catch (_) {}
      try { stopActiveGameCopilotTracking(); } catch (_) {}
      try { stopMarkerCursorPoll(); } catch (_) {}
      try { if (gameCopilotWin && !gameCopilotWin.isDestroyed()) gameCopilotWin.destroy(); } catch (_) {}
      try { if (gameCopilotMarkerWin && !gameCopilotMarkerWin.isDestroyed()) gameCopilotMarkerWin.destroy(); } catch (_) {}
      try { if (gameCopilotInputWin && !gameCopilotInputWin.isDestroyed()) gameCopilotInputWin.destroy(); } catch (_) {}
      try { stopCopilotOcrWorker(); } catch (_) {}
      try { stopCopilotTrackerWorker(); } catch (_) {}
    }
  };
}

module.exports = { createGameCopilotRuntime };
