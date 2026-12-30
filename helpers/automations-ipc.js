"use strict";

// helpers/automations-ipc.js — Автоматизации, умные дежурные, тосты уведомлений и IPC-обработчики.
const path = require("path");
const {
  app,
  BrowserWindow,
  ipcMain,
  screen,
  dialog
} = require("electron");

const ttsEngine = require(path.join(__dirname, "tts-engine.js"));
const automationsCore = require(path.join(__dirname, "automations.js"));

function createAutomationsRuntime(ctx) {
  const {
    appDir,
    DEFAULT_DEEPSEEK_KEY,
    getAppConfig,
    getRouterBalanceCache,
    getAmbientWin,
    getSettingsWin,
    cardMeta,
    cancelTtsControllers,
    writeErrorLog,
    friendlyModelName,
    addBalanceHistoryEntry,
    fetchRouterBalance,
    broadcastToAllWindows,
    createAmbientEngineWindow,
    bringWindowAboveEverything,
    stripNativeWindowFrame,
    openAgentWindow,
    getForegroundWindowFullInfo,
    resolvePcAgentPath,
    executePcAgentAction
  } = ctx;

// ==================== V5.4 ШАГ 4: АВТОМАТИЗАЦИИ И УМНЫЕ ДЕЖУРНЫЕ ====================
let automationsEngineInstance = null;
let automationToastWin = null;
const automationToastQueue = [];
let automationToastActive = null;

function getAutomationsStoragePath() {
  const localBase = process.env.LOCALAPPDATA || app.getPath("userData");
  return path.join(localBase, "DeepSeekAssistant", "automations.json");
}

async function isFullscreenAppActiveForAutomations() {
  try {
    const fg = await getForegroundWindowFullInfo();
    if (!fg || !fg.rect) return false;
    const proc = String(fg.processName || "").toLowerCase().replace(/\.exe$/i, "");
    if (!proc) return false;
    const ignoredProcs = new Set([
      "electron", "vektor", "vektor-ai", "vektor ai", "deepseek-desktop-assistant",
      "explorer", "progman", "workerw", "shellexperiencehost", "searchhost", "startmenuexperiencehost", "applicationframehost"
    ]);
    if (ignoredProcs.has(proc)) return false;
    const w = Math.max(0, Number(fg.rect.right) - Number(fg.rect.left));
    const h = Math.max(0, Number(fg.rect.bottom) - Number(fg.rect.top));
    if (w < 320 || h < 240) return false;
    const disp = screen.getDisplayMatching({
      x: Math.round(fg.rect.left),
      y: Math.round(fg.rect.top),
      width: Math.round(w),
      height: Math.round(h)
    }) || screen.getPrimaryDisplay();
    if (!disp || !disp.bounds) return false;
    const db = disp.bounds;
    const dispArea = Math.max(1, db.width * db.height);
    const interW = Math.max(0, Math.min(fg.rect.right, db.x + db.width) - Math.max(fg.rect.left, db.x));
    const interH = Math.max(0, Math.min(fg.rect.bottom, db.y + db.height) - Math.max(fg.rect.top, db.y));
    const coverage = (interW * interH) / dispArea;
    return coverage >= 0.98;
  } catch (_) {
    return false;
  }
}

async function speakAutomationTextInAmbient(text) {
  const clean = String(text || "").replace(/\s+/g, " ").trim().slice(0, 1800);
  if (!clean) return;
  try {
    cancelTtsControllers({ sessionId: "ambient-tts" });
    if (!getAmbientWin() || getAmbientWin().isDestroyed()) {
      createAmbientEngineWindow();
      await new Promise((resolve) => {
        if (!getAmbientWin() || getAmbientWin().isDestroyed()) return resolve();
        if (getAmbientWin().webContents.isLoading()) {
          getAmbientWin().webContents.once("did-finish-load", () => setTimeout(resolve, 120));
        } else {
          resolve();
        }
      });
    }
    if (getAmbientWin() && !getAmbientWin().isDestroyed()) {
      getAmbientWin().webContents.send("ambient-command", { type: "tts", text: clean });
    }
  } catch (_) {}
}

function positionAutomationToastWin(win, heightPx = 190) {
  if (!win || win.isDestroyed()) return;
  try {
    const disp = screen.getPrimaryDisplay();
    const wa = disp && disp.workArea ? disp.workArea : { x: 0, y: 0, width: 1920, height: 1040 };
    const w = 360;
    const h = Math.max(120, Math.min(420, Math.round(Number(heightPx) || 190)));
    const x = Math.round(wa.x + wa.width - w - 18);
    const y = Math.round(wa.y + wa.height - h - 18);
    win.setBounds({ x, y, width: w, height: h }, false);
  } catch (_) {}
}

function showNextAutomationToast() {
  if (automationToastActive || !automationToastQueue.length) return;
  const item = automationToastQueue.shift();
  automationToastActive = item;

  const sendPayload = (win) => {
    if (!win || win.isDestroyed()) return;
    positionAutomationToastWin(win, item.kind === "ai_briefing" ? 260 : 185);
    win.webContents.send("automation-toast-show", {
      ...item,
      queueRemaining: automationToastQueue.length,
      theme: getAppConfig().theme || "aurora",
      squareFrames: Boolean(getAppConfig().squareFrames)
    });
    try {
      win.setAlwaysOnTop(true, "screen-saver", 2);
      win.showInactive();
    } catch (_) {}
  };

  if (automationToastWin && !automationToastWin.isDestroyed()) {
    sendPayload(automationToastWin);
    return;
  }

  const disp = screen.getPrimaryDisplay();
  const wa = disp && disp.workArea ? disp.workArea : { x: 0, y: 0, width: 1920, height: 1040 };
  const initH = item.kind === "ai_briefing" ? 260 : 185;
  const win = new BrowserWindow({
    x: Math.round(wa.x + wa.width - 360 - 18),
    y: Math.round(wa.y + wa.height - initH - 18),
    width: 360,
    height: initH,
    frame: false,
    thickFrame: false,
    transparent: true,
    backgroundColor: "#00000000",
    hasShadow: false,
    focusable: false,
    skipTaskbar: true,
    alwaysOnTop: true,
    resizable: false,
    minimizable: false,
    maximizable: false,
    fullscreenable: false,
    show: false,
    webPreferences: {
      preload: path.join(appDir, "preload.js"),
      contextIsolation: true,
      nodeIntegration: false
    }
  });
  automationToastWin = win;
  stripNativeWindowFrame(win);
  win.setAlwaysOnTop(true, "screen-saver", 2);
  win.loadFile(path.join(appDir, "ui", "automation-toast.html"));
  win.webContents.once("did-finish-load", () => {
    setTimeout(() => sendPayload(win), 40);
  });
  win.on("closed", () => {
    if (automationToastWin === win) automationToastWin = null;
    automationToastActive = null;
    if (automationToastQueue.length) {
      setTimeout(() => showNextAutomationToast(), 180);
    }
  });
}

function enqueueAutomationToast(payload) {
  if (!payload) return;
  automationToastQueue.push(payload);
  if (automationToastQueue.length > 15) automationToastQueue.shift();
  if (!automationToastActive) {
    showNextAutomationToast();
  } else if (automationToastWin && !automationToastWin.isDestroyed()) {
    // Обновляем бейдж очереди на текущем тосте, не затирая его
    try {
      automationToastWin.webContents.send("automation-toast-show", {
        ...automationToastActive,
        queueRemaining: automationToastQueue.length,
        updateQueueOnly: true
      });
    } catch (_) {}
  }
}

function openAgentBriefingWindow({ title = "ИИ-сводка", markdown = "" } = {}) {
  const cleanMd = String(markdown || "").trim();
  if (!cleanMd) return { ok: false };
  const cleanTitle = String(title || "ИИ-сводка").trim().slice(0, 80);
  const win = openAgentWindow(false, { keepCurrentTab: true });
  if (!win || win.isDestroyed()) return { ok: false };
  const sendNow = () => {
    if (win && !win.isDestroyed()) {
      try { bringWindowAboveEverything(win, true); } catch (_) {}
      win.webContents.send("agent-open-briefing", { title: cleanTitle, markdown: cleanMd });
    }
  };
  const meta = cardMeta.get(win.id);
  if (meta && meta.loaded) {
    sendNow();
  } else {
    win.webContents.once("did-finish-load", () => {
      setTimeout(sendNow, 90);
    });
  }
  return { ok: true };
}

function getAutomationsEngine() {
  if (automationsEngineInstance) return automationsEngineInstance;
  automationsEngineInstance = automationsCore.createAutomationsEngine({
    storagePath: getAutomationsStoragePath(),
    getConfig: () => getAppConfig(),
    getRouterBalance: () => getRouterBalanceCache().value,
    resolveFolderPath: (p) => resolvePcAgentPath(p || "Downloads"),
    getDefaultPaths: () => ({
      downloads: app.getPath("downloads"),
      desktop: app.getPath("desktop"),
      documents: app.getPath("documents")
    }),
    isFullscreenAppActive: () => isFullscreenAppActiveForAutomations(),
    onDeliverToast: (payload) => enqueueAutomationToast(payload),
    onSpeakOnly: (text) => { speakAutomationTextInAmbient(text).catch(() => {}); },
    onStateChanged: (snap) => { broadcastToAllWindows("automations-updated", snap); },
    onRecordSpend: ({ costRub, ruleName, model }) => {
      if (!(typeof costRub === "number" && costRub > 0)) return;
      addBalanceHistoryEntry({
        type: "spend",
        amount: costRub,
        balanceAfter: getRouterBalanceCache().value,
        source: "desktop",
        action: `Автоматизация: ${ruleName || "ИИ-сводка"}`,
        model: friendlyModelName(model || automationsCore.DEFAULT_BRIEFING_MODEL),
        detail: "Запланированная ИИ-сводка"
      });
      setTimeout(() => { fetchRouterBalance(true).catch(() => {}); }, 1800);
    },
    webSearchFn: async (query) => executePcAgentAction({ type: "web_search", query }),
    logError: (ctx, err) => {
      writeErrorLog({
        source: "desktop",
        context: ctx || "automations",
        message: (err && err.message) || String(err || "Automation error"),
        stack: err && err.stack ? err.stack : ""
      });
    }
  });
  return automationsEngineInstance;
}

async function handleManageAutomationTool(action = {}) {
  const eng = getAutomationsEngine();
  const act = String(action.action || "list").trim();

  if (act === "list") {
    const snap = eng.getSnapshot();
    const rulesBrief = snap.rules.map((r) => ({
      id: r.id,
      kind: r.kind,
      name: r.name,
      enabled: r.enabled,
      trigger: r.trigger,
      nextRunAt: r.nextRunAt,
      config: r.config
    }));
    const recentHistory = snap.history.slice(0, 8).map((h) => ({
      id: h.id,
      ruleName: h.ruleName,
      kind: h.kind,
      at: h.at,
      status: h.status,
      summary: h.summary,
      costRub: h.costRub,
      canRollback: Boolean(h.kind === "folder_sort" && !h.rolledBack && Array.isArray(h.moves) && h.moves.length > 0)
    }));
    return {
      ok: true,
      type: "manage_automation",
      action: "list",
      count: rulesBrief.length,
      rules: rulesBrief,
      recentHistory,
      summaryText: rulesBrief.length
        ? `Найдено правил автоматизации: ${rulesBrief.length}.`
        : "Правил автоматизации пока нет."
    };
  }

  if (act === "create") {
    const res = eng.createRule({
      kind: action.kind,
      name: action.name,
      enabled: action.enabled !== undefined ? action.enabled : true,
      trigger_type: action.trigger_type,
      time: action.time,
      days: action.days,
      delay_minutes: action.delay_minutes,
      run_at_iso: action.run_at_iso,
      interval_minutes: action.interval_minutes,
      message: action.message,
      speak: action.speak,
      folder_path: action.folder_path,
      prompt: action.prompt,
      weather: action.weather,
      city: action.city,
      rates: action.rates,
      news: action.news,
      max_rub_per_run: action.max_rub_per_run
    });
    if (!res.ok) return { ok: false, type: "manage_automation", error: res.error };
    return {
      ok: true,
      type: "manage_automation",
      action: "create",
      rule: res.rule,
      summaryText: `Создано правило «${res.rule.name}» (${res.rule.kind}, ID: ${res.rule.id}${res.rule.nextRunAt ? `, след. запуск: ${new Date(res.rule.nextRunAt).toLocaleString("ru-RU")}` : ""}).`
    };
  }

  if (act === "update") {
    const res = eng.updateRule(String(action.id || "").trim(), action);
    if (!res.ok) return { ok: false, type: "manage_automation", error: res.error };
    return {
      ok: true,
      type: "manage_automation",
      action: "update",
      rule: res.rule,
      summaryText: `Правило «${res.rule.name}» обновлено.`
    };
  }

  if (act === "toggle") {
    const res = eng.toggleRule(String(action.id || "").trim(), typeof action.enabled === "boolean" ? action.enabled : undefined);
    if (!res.ok) return { ok: false, type: "manage_automation", error: res.error };
    return {
      ok: true,
      type: "manage_automation",
      action: "toggle",
      rule: res.rule,
      summaryText: `Правило «${res.rule.name}» ${res.rule.enabled ? "включено" : "выключено"}.`
    };
  }

  if (act === "delete") {
    const res = eng.deleteRule(String(action.id || "").trim());
    if (!res.ok) return { ok: false, type: "manage_automation", error: res.error };
    return {
      ok: true,
      type: "manage_automation",
      action: "delete",
      deletedId: res.deletedId,
      summaryText: `Правило ${res.deletedId} удалено.`
    };
  }

  if (act === "run_now") {
    const res = await eng.executeRuleById(String(action.id || "").trim(), { source: "manual" });
    if (!res.ok) return { ok: false, type: "manage_automation", error: res.error };
    return {
      ok: true,
      type: "manage_automation",
      action: "run_now",
      runId: res.runId,
      costRub: res.costRub || 0,
      summaryText: res.summary || "Правило выполнено."
    };
  }

  if (act === "preview_sort") {
    const res = eng.previewFolderSort(action.folder_path || action.id || "Downloads");
    if (!res.ok) return { ok: false, type: "manage_automation", error: res.error };
    const cats = Object.entries(res.byCategory).map(([k, v]) => `${k}: ${v}`).join(", ");
    return {
      ok: true,
      type: "manage_automation",
      action: "preview_sort",
      folderPath: res.folderPath,
      totalFiles: res.totalFiles,
      skippedCount: res.skippedCount,
      byCategory: res.byCategory,
      sample: (res.plan || []).slice(0, 20).map((p) => `${p.fileName} -> ${p.category}/`),
      summaryText: res.totalFiles > 0
        ? `Предпросмотр ${res.folderPath}: ${res.totalFiles} файл(ов) (${cats}), пропущено: ${res.skippedCount}.`
        : `В папке ${res.folderPath} нет файлов верхнего уровня для сортировки.`
    };
  }

  if (act === "rollback_sort") {
    const res = eng.rollbackSortRun(String(action.id || "").trim());
    if (!res.ok) return { ok: false, type: "manage_automation", error: res.error };
    return {
      ok: true,
      type: "manage_automation",
      action: "rollback_sort",
      restoredCount: res.restoredCount,
      skippedCount: res.skippedCount,
      removedDirs: res.removedDirs,
      summaryText: `Откат выполнен: возвращено файлов ${res.restoredCount}, удалено пустых папок категорий: ${(res.removedDirs || []).length}.`
    };
  }

  return { ok: false, type: "manage_automation", error: `Неизвестное действие автоматизации: ${act}` };
}


  function registerIpc() {
  // ==================== IPC АВТОМАТИЗАЦИЙ И УМНЫХ ДЕЖУРНЫХ ====================
  ipcMain.handle("automations-get-state", () => getAutomationsEngine().getSnapshot());
  ipcMain.handle("automations-create", (_ev, rule = {}) => getAutomationsEngine().createRule(rule));
  ipcMain.handle("automations-update", (_ev, { id, patch } = {}) => getAutomationsEngine().updateRule(id, patch || {}));
  ipcMain.handle("automations-toggle", (_ev, { id, enabled } = {}) => getAutomationsEngine().toggleRule(id, enabled));
  ipcMain.handle("automations-delete", (_ev, { id } = {}) => getAutomationsEngine().deleteRule(id));
  ipcMain.handle("automations-run-now", async (_ev, { id } = {}) => getAutomationsEngine().executeRuleById(id, { source: "manual" }));
  ipcMain.handle("automations-preview-sort", (_ev, { folderPath } = {}) => getAutomationsEngine().previewFolderSort(folderPath || "Downloads"));
  ipcMain.handle("automations-rollback-sort", (_ev, { runId } = {}) => getAutomationsEngine().rollbackSortRun(runId || ""));
  ipcMain.handle("automations-pick-folder", async (ev) => {
    const owner = BrowserWindow.fromWebContents(ev.sender) || getSettingsWin() || undefined;
    const res = await dialog.showOpenDialog(owner, {
      title: "Выберите папку для автоматического разбора",
      defaultPath: app.getPath("downloads"),
      properties: ["openDirectory"]
    });
    if (res.canceled || !res.filePaths || !res.filePaths.length) return { ok: false, canceled: true };
    const picked = res.filePaths[0];
    const check = automationsCore.isProtectedSortFolder(picked);
    if (check.blocked) return { ok: false, error: check.reason };
    return { ok: true, path: check.resolved };
  });
  ipcMain.on("automation-toast-resize", (_ev, { height } = {}) => {
    if (automationToastWin && !automationToastWin.isDestroyed()) {
      positionAutomationToastWin(automationToastWin, height);
    }
  });
  ipcMain.on("automation-toast-action", (_ev, payload = {}) => {
    const act = String(payload.action || "").trim();
    const cur = automationToastActive;
    if (act === "snooze") {
      if (cur) {
        getAutomationsEngine().snoozeToast({
          title: cur.title,
          body: cur.body,
          minutes: Number(payload.minutes) || 10,
          speak: Boolean(cur.speak)
        });
      }
    } else if (act === "open-f8") {
      if (cur && (cur.markdown || cur.body)) {
        openAgentBriefingWindow({ title: cur.title || "ИИ-сводка", markdown: cur.markdown || cur.body });
      }
    } else if (act === "rollback") {
      if (cur && cur.runId) {
        getAutomationsEngine().rollbackSortRun(cur.runId);
      }
    }
    if (act === "dismiss" || act === "snooze" || act === "open-f8" || act === "rollback") {
      automationToastActive = null;
      if (automationToastQueue.length > 0) {
        showNextAutomationToast();
      } else if (automationToastWin && !automationToastWin.isDestroyed()) {
        try { automationToastWin.hide(); } catch (_) {}
      }
    }
  });
  }

  return {
    registerIpc,
    getAutomationsEngine,
    handleManageAutomationTool,
    onPowerPause() {
      if (automationsEngineInstance) {
        try { automationsEngineInstance.pause(); } catch (_) {}
      }
    },
    onPowerResume() {
      if (automationsEngineInstance) {
        try { automationsEngineInstance.resume(); } catch (_) {}
      }
    },
    onBeforeQuit() {
      try { if (automationsEngineInstance) automationsEngineInstance.stop(); } catch (_) {}
    },
    onWillQuit() {
      try { if (automationsEngineInstance) automationsEngineInstance.stop(); } catch (_) {}
      try { if (automationToastWin && !automationToastWin.isDestroyed()) automationToastWin.destroy(); } catch (_) {}
    }
  };
}

module.exports = { createAutomationsRuntime };
