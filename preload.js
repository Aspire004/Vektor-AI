const { contextBridge, ipcRenderer, webUtils } = require("electron");

contextBridge.exposeInMainWorld("desktopAI", {
  // Настройки, модели и баланс
  getRouterBalance: (force = false) => ipcRenderer.invoke("get-router-balance", { force }),
  setActiveRuGateway: (gatewayId) => ipcRenderer.invoke("set-active-ru-gateway", { gatewayId }),
  getRuGatewayBalance: (gatewayId, force = false) => ipcRenderer.invoke("get-ru-gateway-balance", { gatewayId, force }),
  getConfig: () => ipcRenderer.invoke("get-config"),
  saveConfig: (patch) => ipcRenderer.invoke("save-config", patch),
  onConfigUpdated: (cb) => {
    const handler = (_ev, data) => cb(data);
    ipcRenderer.on("config-updated", handler);
    return () => ipcRenderer.removeListener("config-updated", handler);
  },
  openModelsCatalog: (opts) => ipcRenderer.send("open-models-catalog", opts || {}),
  onModelsCatalogGateway: (cb) => {
    const handler = (_ev, data) => cb(data);
    ipcRenderer.on("models-catalog-gateway", handler);
    return () => ipcRenderer.removeListener("models-catalog-gateway", handler);
  },
  openSettings: (tab = "general") => ipcRenderer.send("open-settings", tab),
  onSettingsTab: (cb) => {
    const handler = (_ev, tab) => cb(tab);
    ipcRenderer.on("settings-switch-tab", handler);
    return () => ipcRenderer.removeListener("settings-switch-tab", handler);
  },
  openBalanceHistory: () => ipcRenderer.send("open-balance-history"),
  openLogsFolder: () => ipcRenderer.send("open-logs-folder"),
  restartApp: () => ipcRenderer.send("restart-app"),
  getUserDataOverview: () => ipcRenderer.invoke("get-user-data-overview"),
  openDataPath: (targetPath) => ipcRenderer.invoke("open-data-path", { targetPath }),
  uninstallApp: (mode) => ipcRenderer.invoke("uninstall-app", { mode }),
  getModelsCatalog: (force = false, gatewayId = "") => ipcRenderer.invoke("get-models-catalog", { force: Boolean(force), gatewayId: String(gatewayId || "") }),
  getModelCapabilities: (modelId) => ipcRenderer.invoke("get-model-capabilities", modelId),
  selectAgentModel: (modelId) => ipcRenderer.invoke("select-agent-model", { modelId }),
  toggleFavoriteModel: (modelId) => ipcRenderer.invoke("toggle-favorite-model", { modelId }),
  getApiKeysState: () => ipcRenderer.invoke("api-keys-get"),
  saveBuiltinApiKey: (payload) => ipcRenderer.invoke("api-keys-save-builtin", payload),
  deleteBuiltinApiKey: (payload) => ipcRenderer.invoke("api-keys-delete-builtin", payload),
  refreshGoogleModels: () => ipcRenderer.invoke("google-models-refresh"),
  probeGoogleModels: () => ipcRenderer.invoke("google-models-probe"),
  onGoogleModelsProbeProgress: (cb) => {
    const handler = (_ev, data) => cb(data);
    ipcRenderer.on("google-models-probe-progress", handler);
    return () => ipcRenderer.removeListener("google-models-probe-progress", handler);
  },
  setGoogleEnabledModels: (enabledIds) => ipcRenderer.invoke("google-models-set-enabled", { enabledIds }),
  fetchCustomProviderModels: (payload) => ipcRenderer.invoke("api-keys-fetch-custom-models", payload),
  upsertCustomProvider: (payload) => ipcRenderer.invoke("api-keys-upsert-custom", payload),
  deleteCustomProvider: (payload) => ipcRenderer.invoke("api-keys-delete-custom", payload),
  restoreApiKeyBackup: (backupId) => ipcRenderer.invoke("api-keys-restore-backup", { backupId }),
  removeApiKeyBackup: (backupId) => ipcRenderer.invoke("api-keys-remove-backup", { backupId }),
  exportApiKeyBackupFile: (payload) => ipcRenderer.invoke("api-keys-export-file", payload),
  checkPcForOllama: () => ipcRenderer.invoke("ollama-check-pc"),
  getPcLiveLoad: () => ipcRenderer.invoke("pc-live-load"),
  collectFullSysinfo: () => ipcRenderer.invoke("collect-full-sysinfo"),
  saveRemoteOptProfile: (profile) => ipcRenderer.invoke("save-remote-opt-profile", profile),
  openOllamaLibrary: () => ipcRenderer.send("open-ollama-library"),
  getInstalledOllamaModels: (force = false) => ipcRenderer.invoke("ollama-get-installed", { force }),
  startOllama: () => ipcRenderer.invoke("ollama-start-service"),
  getOllamaLibrary: (force = false) => ipcRenderer.invoke("ollama-library-fetch", { force }),
  fetchOllamaModelTags: (model, force = false) => ipcRenderer.invoke("ollama-fetch-model-tags", { model, force: Boolean(force) }),
  pullOllamaModel: (model) => ipcRenderer.invoke("ollama-pull-model", { model }),
  abortOllamaPull: (model) => ipcRenderer.send("ollama-pull-abort", { model }),
  deleteOllamaModel: (model) => ipcRenderer.invoke("ollama-delete-model", { model }),
  unloadOllamaModel: (model) => ipcRenderer.invoke("ollama-unload-model", { model }),
  benchmarkOllamaModel: (model) => ipcRenderer.invoke("ollama-benchmark-model", { model }),
  onOllamaPullProgress: (cb) => {
    const handler = (_ev, data) => cb(data);
    ipcRenderer.on("ollama-pull-progress", handler);
    return () => ipcRenderer.removeListener("ollama-pull-progress", handler);
  },

  // Перевод, курсы валют (0 ₽), TTS (0 ₽) и поиск картинок
  translate: (text, provider = "google") => ipcRenderer.invoke("translate", { text, provider }),
  runWindowsOcr: (dataUrl) => ipcRenderer.invoke("windows-ocr-image", { dataUrl }),
  getExchangeRates: () => ipcRenderer.invoke("get-exchange-rates"),
  speakTextTts: (text) => ipcRenderer.invoke("speak-text-tts", { text }),
  stopTextTts: () => ipcRenderer.invoke("stop-text-tts"),
  notifyTtsState: (speaking) => ipcRenderer.send("tts-state-changed", { speaking: Boolean(speaking) }),
  ttsSynthesize: (payload) => ipcRenderer.invoke("tts-synthesize", payload || {}),
  ttsSynthesizeStream: (payload) => ipcRenderer.invoke("tts-synthesize-stream", payload || {}),
  ttsPrewarm: (active = true) => ipcRenderer.invoke("tts-prewarm", { active: Boolean(active) }),
  ttsCancel: (payload) => ipcRenderer.invoke("tts-cancel", payload || {}),
  ttsListOptions: (force = false) => ipcRenderer.invoke("tts-list-options", { force: Boolean(force) }),
  onTtsStreamEvent: (cb) => {
    const handler = (_ev, data) => cb(data);
    ipcRenderer.on("tts-stream-event", handler);
    return () => ipcRenderer.removeListener("tts-stream-event", handler);
  },
  previewToolbar: (text = "$49") => ipcRenderer.send("preview-toolbar", { text }),
  onToolbarOpacity: (cb) => {
    const handler = (_ev, val) => cb(val);
    ipcRenderer.on("toolbar-opacity", handler);
    return () => ipcRenderer.removeListener("toolbar-opacity", handler);
  },
  searchImages: (query, first = 1, count = 24) => ipcRenderer.invoke("search-images", { query, first, count }),

  // Стриминг DeepSeek (Объяснить / F2) и F8 Агент ПК
  startStream: (payload) => ipcRenderer.send("stream-start", payload),
  abortStream: (streamId) => ipcRenderer.send("stream-abort", { streamId }),
  pcAgentExec: (action) => ipcRenderer.invoke("pc-agent-exec", action),
  recordAgentProCost: (costRub) => ipcRenderer.invoke("record-agent-pro-cost", { costRub }),
  setAgentProRunning: (running, recordCost = false, aborted = false, question = null, quietFinish = false) =>
    ipcRenderer.invoke("set-agent-pro-running", { running, recordCost, aborted, question, quietFinish }),
  updateAgentProHud: (payload) => ipcRenderer.send("agent-pro-hud-status", payload),
  sendAgentProHudReply: (payload) => ipcRenderer.send("agent-pro-hud-reply", payload),
  resizeAgentProHud: (height) => ipcRenderer.send("agent-pro-hud-resize", { height }),
  onAgentProHudUpdate: (cb) => {
    const handler = (_ev, data) => cb(data);
    ipcRenderer.on("agent-pro-hud-update", handler);
    return () => ipcRenderer.removeListener("agent-pro-hud-update", handler);
  },
  onAgentProHudReply: (cb) => {
    const handler = (_ev, data) => cb(data);
    ipcRenderer.on("agent-pro-hud-reply", handler);
    return () => ipcRenderer.removeListener("agent-pro-hud-reply", handler);
  },
  onAgentProEmergencyStop: (cb) => {
    const handler = () => cb();
    ipcRenderer.on("agent-pro-emergency-stop", handler);
    return () => ipcRenderer.removeListener("agent-pro-emergency-stop", handler);
  },
  tryLocalFastScript: (payload) => ipcRenderer.invoke("pc-agent-local-fast", payload),
  pcAgentUndo: (undoId) => ipcRenderer.invoke("pc-agent-undo", { undoId }),
  pcAgentUndoBatch: (undoIds) => ipcRenderer.invoke("pc-agent-undo-batch", { undoIds }),
  setAgentPermissionMode: (mode, relaunchStandard = false) =>
    ipcRenderer.invoke("agent-set-permission-mode", { mode, relaunchStandard: Boolean(relaunchStandard) }),
  pcAgentOpenPath: (filePath, showInFolder = false) =>
    ipcRenderer.send("pc-agent-open-path", {
      filePath,
      showInFolder: showInFolder === true,
      openMode: showInFolder === "notepad" ? "notepad" : ""
    }),
  saveCodeSnippet: (payload) => ipcRenderer.invoke("save-code-snippet", payload),
  onStreamEvent: (cb) => {
    const handler = (_ev, data) => cb(data);
    ipcRenderer.on("stream-event", handler);
    return () => ipcRenderer.removeListener("stream-event", handler);
  },

  // Снимок экрана и вложения (для F8: скриншот, область, файлы, буфер обмена)
  captureScreenForAgent: () => ipcRenderer.invoke("capture-screen-for-agent"),
  captureRegionForAgent: () => ipcRenderer.invoke("capture-region-for-agent"),
  pickAgentFiles: () => ipcRenderer.invoke("pick-agent-files"),
  readAgentFilePaths: (paths) => ipcRenderer.invoke("read-agent-file-paths", { paths }),
  quickSearchFiles: (query, workspaceDir = "") => ipcRenderer.invoke("quick-search-files", { query, workspaceDir }),
  canvasReadFile: (filePath, workspaceDir = "") => ipcRenderer.invoke("canvas-read-file", { filePath, workspaceDir }),
  canvasOpenTemp: (payload) => ipcRenderer.invoke("canvas-open-temp", payload),
  canvasSaveFile: (payload) => ipcRenderer.invoke("canvas-save-file", payload),
  canvasExportPdf: (payload) => ipcRenderer.invoke("canvas-export-pdf", payload),
  canvasExportPng: (payload) => ipcRenderer.invoke("canvas-export-png", payload),
  readClipboardAttachments: () => ipcRenderer.invoke("read-clipboard-attachments"),
  readClipboardText: () => ipcRenderer.invoke("read-clipboard-text"),
  getPathForFile: (file) => {
    try {
      return (webUtils && typeof webUtils.getPathForFile === "function") ? (webUtils.getPathForFile(file) || "") : "";
    } catch (_) {
      return "";
    }
  },

  // Управление окнами и действиями
  openExternal: (url) => ipcRenderer.send("open-external", { url }),
  copyText: (text) => ipcRenderer.send("copy-text", { text }),
  copyImageDataUrl: (dataUrl) => ipcRenderer.invoke("copy-image-data-url", { dataUrl }),
  saveScreenshotFile: (dataUrl) => ipcRenderer.invoke("save-screenshot-file", { dataUrl }),
  getRegionRecordSource: (displayId) => ipcRenderer.invoke("region-record-get-source", { displayId }),
  saveRegionRecording: (payload) => ipcRenderer.invoke("region-record-save", payload),
  setRegionRecordPhase: (phase) => ipcRenderer.send("region-record-phase", { phase }),
  resizeRegionRecordBar: (payload) => ipcRenderer.send("region-record-resize", payload),
  openRegionRecordPreview: (payload) => ipcRenderer.invoke("region-record-preview", payload),
  onRegionRecordPhase: (cb) => {
    const handler = (_ev, phase) => cb(phase);
    ipcRenderer.on("region-record-phase", handler);
    return () => ipcRenderer.removeListener("region-record-phase", handler);
  },
  onRegionRecordStop: (cb) => {
    const handler = () => cb();
    ipcRenderer.on("region-record-stop", handler);
    return () => ipcRenderer.removeListener("region-record-stop", handler);
  },
  pickScreenshotDir: () => ipcRenderer.invoke("pick-screenshot-dir"),
  openScreenshotDir: () => ipcRenderer.invoke("open-screenshot-dir"),
  pickWorkspaceDir: () => ipcRenderer.invoke("pick-workspace-dir"),
  validateWorkspaceDir: (dirPath) => ipcRenderer.invoke("validate-workspace-dir", { dirPath }),
  openCard: (payload) => ipcRenderer.send("open-card", payload),
  minimizeCurrentWindow: () => ipcRenderer.send("window-minimize-self"),
  closeCurrentWindow: () => ipcRenderer.send("window-close-self"),
  saveChatLog: (payload) => ipcRenderer.invoke("save-chat-log", payload),
  loadAgentChats: () => ipcRenderer.invoke("agent-chats-load"),
  saveAgentChats: (payload) => ipcRenderer.invoke("agent-chats-save", payload),
  insertScriptToNewChat: (text) => ipcRenderer.invoke("agent-new-chat-insert", { text }),
  insertIntoAgentChat: (text, autoSend = false) => ipcRenderer.invoke("agent-new-chat-insert", { text, autoSend: Boolean(autoSend) }),
  onAgentNewChatInsert: (cb) => {
    const handler = (_ev, data) => cb(data);
    ipcRenderer.on("agent-new-chat-insert", handler);
    return () => ipcRenderer.removeListener("agent-new-chat-insert", handler);
  },
  onAgentOpened: (cb) => {
    const handler = (_ev, data) => cb(data);
    ipcRenderer.on("agent-opened", handler);
    return () => ipcRenderer.removeListener("agent-opened", handler);
  },
  exportChatToNotepad: (payload) => ipcRenderer.invoke("export-chat-notepad", payload),
  getPinCurrentWindow: () => ipcRenderer.invoke("window-get-pin"),
  togglePinCurrentWindow: () => ipcRenderer.invoke("window-toggle-pin"),
  toggleFullscreenCurrentWindow: (force) => ipcRenderer.invoke("window-toggle-fullscreen", typeof force === "boolean" ? { force } : {}),
  moveCurrentWindow: (x, y) => ipcRenderer.send("window-move-self", { x, y }),
  resizeCurrentWindow: (width, height, anchorBottom = false) =>
    ipcRenderer.send("window-resize-self", { width, height, anchorBottom }),
  getDockLayout: () => ipcRenderer.invoke("dock-get-layout"),
  dragMoveDock: (payload) => ipcRenderer.invoke("dock-drag-move", payload),
  dragEndDock: (payload) => ipcRenderer.invoke("dock-drag-end", payload),
  setDockLayout: (payload) => ipcRenderer.invoke("dock-set-layout", payload),

  // Передача данных в окно при открытии
  onInitPayload: (cb) => {
    const handler = (_ev, payload) => cb(payload);
    ipcRenderer.on("init-payload", handler);
    return () => ipcRenderer.removeListener("init-payload", handler);
  },

  // Захват области F2
  captureRegionShot: () => ipcRenderer.invoke("capture-region-shot"),
  sendCaptureResult: (payload) => ipcRenderer.send("capture-result", payload),
  cancelCapture: () => ipcRenderer.send("capture-cancel"),
  onCaptureHotkeyPressed: (cb) => {
    const handler = () => cb();
    ipcRenderer.on("capture-hotkey-pressed", handler);
    return () => ipcRenderer.removeListener("capture-hotkey-pressed", handler);
  },
  clickBrowserElement: (payload) => ipcRenderer.send("click-browser-element", payload),
  editBrowserElement: (payload) => ipcRenderer.invoke("edit-browser-element", payload),

  // Связь «Объяснить» <-> «Картинки»
  linkNotify: (payload) => ipcRenderer.send("card-link-action", payload),
  onLinkEvent: (cb) => {
    const handler = (_ev, data) => cb(data);
    ipcRenderer.on("card-link-event", handler);
    return () => ipcRenderer.removeListener("card-link-event", handler);
  },

  // Фоновая музыка и системная тишина
  getAmbientState: () => ipcRenderer.invoke("ambient-get-state"),
  setAmbientState: (patch) => ipcRenderer.invoke("ambient-set-state", patch),
  onAmbientState: (cb) => {
    const handler = (_ev, state) => cb(state);
    ipcRenderer.on("ambient-state", handler);
    return () => ipcRenderer.removeListener("ambient-state", handler);
  },
  onAmbientCommand: (cb) => {
    const handler = (_ev, cmd) => cb(cmd);
    ipcRenderer.on("ambient-command", handler);
    return () => ipcRenderer.removeListener("ambient-command", handler);
  },
  notifyAmbientReady: () => ipcRenderer.send("ambient-engine-ready"),

  // Живой баланс для всех открытых окон
  onBalanceUpdated: (cb) => {
    const handler = (_ev, data) => cb(data);
    ipcRenderer.on("balance-updated", handler);
    return () => ipcRenderer.removeListener("balance-updated", handler);
  },

  // Выбор режима F8 (Браузер / Отмена / Desktop)
  chooseF8Mode: (choice) => ipcRenderer.send("f8-chooser-result", { choice }),

  // Диалог «Приложение уже запущено» (Перезапустить / Открыть чат / Отмена)
  alreadyRunningAction: (action) => ipcRenderer.send("already-running-action", { action }),

  // Инструкция при первом запуске и настройка RouterAI
  openOnboarding: (tab = "router") => ipcRenderer.send("open-onboarding", tab),
  onOnboardingTab: (cb) => {
    const handler = (_ev, tab) => cb(tab);
    ipcRenderer.on("onboarding-switch-tab", handler);
    return () => ipcRenderer.removeListener("onboarding-switch-tab", handler);
  },
  getAutoStart: () => ipcRenderer.invoke("get-autostart"),
  setAutoStart: (enabled) => ipcRenderer.invoke("set-autostart", { enabled: Boolean(enabled) }),
  pauseHotkeys: (paused) => ipcRenderer.invoke("hotkeys-pause", { paused: Boolean(paused) }),
  saveHotkeys: (hotkeys) => ipcRenderer.invoke("hotkeys-save", { hotkeys }),
  resetHotkeys: () => ipcRenderer.invoke("hotkeys-reset"),

  // История трат и пополнений баланса
  getBalanceHistory: () => ipcRenderer.invoke("balance-history-get"),
  clearBalanceHistory: () => ipcRenderer.invoke("balance-history-clear"),
  onBalanceHistoryUpdated: (cb) => {
    const handler = (_ev, data) => cb(data);
    ipcRenderer.on("balance-history-updated", handler);
    return () => ipcRenderer.removeListener("balance-history-updated", handler);
  },

  // Отправка ошибок рендерера в единую папку логов
  reportError: (payload) => ipcRenderer.send("report-renderer-error", payload),

  // Встроенный установщик и автообновление расширения для браузера
  openExtensionInstaller: () => ipcRenderer.send("open-extension-installer"),
  getExtensionInfo: () => ipcRenderer.invoke("ext-get-info"),
  launchExtensionInstall: (browserId) => ipcRenderer.invoke("ext-launch-install", { browserId }),
  uninstallExtensionFromBrowser: (browserId) => ipcRenderer.invoke("ext-uninstall-browser", { browserId }),
  pickCustomBrowser: () => ipcRenderer.invoke("ext-pick-custom-browser"),
  removeCustomBrowser: (browserId) => ipcRenderer.invoke("ext-remove-custom-browser", { browserId }),
  openExtensionFolder: () => ipcRenderer.invoke("ext-open-folder"),
  forceReloadExtension: () => ipcRenderer.invoke("ext-force-reload"),
  onExtensionPingUpdated: (cb) => {
    const handler = (_ev, data) => cb(data);
    ipcRenderer.on("extension-ping-updated", handler);
    return () => ipcRenderer.removeListener("extension-ping-updated", handler);
  },

  // Автообновления GitHub Releases и синхронизация логов
  checkForUpdates: (manual = true) => ipcRenderer.invoke("app-check-updates", { manual: Boolean(manual) }),
  downloadAndInstallUpdate: () => ipcRenderer.invoke("app-download-install-update"),
  launchDownloadedUpdate: () => ipcRenderer.invoke("app-launch-downloaded-update"),
  showDownloadedUpdate: () => ipcRenderer.invoke("app-show-downloaded-update"),
  onUpdateProgress: (cb) => {
    const handler = (_ev, data) => cb(data);
    ipcRenderer.on("update-progress", handler);
    return () => ipcRenderer.removeListener("update-progress", handler);
  },
  getTelemetryMeta: () => ipcRenderer.invoke("telemetry-get-meta"),

  // Голосовой ввод в F8 (RouterAI Gemini 3.1 Flash Lite или встроенная диктовка Windows Win+H)
  transcribeVoiceAudio: (payload) => ipcRenderer.invoke("voice-transcribe-audio", payload),
  triggerWindowsDictation: () => ipcRenderer.invoke("voice-trigger-win-dictation"),
  onPcCmdLive: (cb) => {
    const handler = (_ev, data) => cb(data);
    ipcRenderer.on("pc-cmd-live", handler);
    return () => ipcRenderer.removeListener("pc-cmd-live", handler);
  },

  // Менеджер тестеров (разработчик) и прямой чат с разработчиком (тестер)
  openTesterManager: () => ipcRenderer.send("open-tester-manager"),
  openDevChat: () => ipcRenderer.send("open-dev-chat"),
  getTestersOverview: (forceRelease = false) => ipcRenderer.invoke("testers-get-overview", { forceRelease: Boolean(forceRelease) }),
  renameTester: (testerId, customName) => ipcRenderer.invoke("testers-rename", { testerId, customName }),
  deleteTester: (testerId) => ipcRenderer.invoke("testers-delete", { testerId }),
  setTesterChatStatus: (testerId, status) => ipcRenderer.invoke("testers-set-chat-status", { testerId, status }),
  getTesterAttachment: (payload) => ipcRenderer.invoke("testers-get-attachment", payload),
  sendDevToTesterMessage: (testerId, text) => ipcRenderer.invoke("testers-send-dev-msg", { testerId, text }),
  markTesterChatRead: (testerId, lastMsgId) => ipcRenderer.invoke("testers-mark-read", { testerId, lastMsgId }),
  getTesterDevChat: () => ipcRenderer.invoke("dev-chat-load"),
  sendTesterToDevMessage: (text, attachment = null) => ipcRenderer.invoke("dev-chat-send", { text, attachment }),
  markDevChatRead: (lastMsgId) => ipcRenderer.invoke("dev-chat-mark-read", { lastMsgId }),
  onDevChatUpdated: (cb) => {
    const handler = (_ev, data) => cb(data);
    ipcRenderer.on("dev-chat-updated", handler);
    return () => ipcRenderer.removeListener("dev-chat-updated", handler);
  },

  // Мониторинг цен моделей RouterAI
  openPriceMonitor: () => ipcRenderer.send("open-price-monitor"),
  getPriceMonitorState: () => ipcRenderer.invoke("price-monitor-get"),
  refreshPriceMonitor: () => ipcRenderer.invoke("price-monitor-refresh"),
  resetPriceBaseline: () => ipcRenderer.invoke("price-monitor-reset-baseline"),
  setPriceThreshold: (pct) => ipcRenderer.invoke("price-monitor-set-threshold", { pct }),
  clearPriceAlert: () => ipcRenderer.invoke("price-monitor-clear-alert"),
  onPriceMonitorUpdated: (cb) => {
    const handler = (_ev, data) => cb(data);
    ipcRenderer.on("price-monitor-updated", handler);
    return () => ipcRenderer.removeListener("price-monitor-updated", handler);
  },

  // Проверка орфографии (бесплатно, 0 ₽ — локальный скрипт + Yandex.Speller + LanguageTool, плюс опциональный ИИ)
  spellCheckText: (text) => ipcRenderer.invoke("spellcheck-text", { text }),
  spellPolishWithAi: (text) => ipcRenderer.invoke("spellcheck-polish-ai", { text }),
  openTextRewrite: (payload) => ipcRenderer.send("open-text-rewrite", payload),
  rewriteTextAi: (payload) => ipcRenderer.invoke("rewrite-text-ai", payload),
  pasteTextToWindow: (payload) => ipcRenderer.invoke("paste-text-to-window", payload),
  pttGameAutoSendWait: (payload) => ipcRenderer.invoke("ptt-game-autosend-wait", payload),
  pttGameAutoSendCancel: () => ipcRenderer.invoke("ptt-game-autosend-cancel"),
  pttGameAutoSendNow: (payload) => ipcRenderer.invoke("ptt-game-autosend-now", payload),
  pttSendToAgent: (text) => ipcRenderer.invoke("ptt-send-to-agent", { text }),
  onPttToggleStop: (cb) => {
    const handler = () => cb();
    ipcRenderer.on("ptt-toggle-stop", handler);
    return () => ipcRenderer.removeListener("ptt-toggle-stop", handler);
  },
  onPttEscCancel: (cb) => {
    const handler = () => cb();
    ipcRenderer.on("ptt-esc-cancel", handler);
    return () => ipcRenderer.removeListener("ptt-esc-cancel", handler);
  },
  getSavingsStats: () => ipcRenderer.invoke("savings-stats-get"),
  onSavingsUpdated: (cb) => {
    const handler = (_ev, data) => cb(data);
    ipcRenderer.on("savings-updated", handler);
    return () => ipcRenderer.removeListener("savings-updated", handler);
  },
  exportBackupZip: (includeKeys = false) => ipcRenderer.invoke("backup-export-zip", { includeKeys: Boolean(includeKeys) }),
  importBackupZip: () => ipcRenderer.invoke("backup-import-zip"),
  notifyPomodoroDone: (payload) => ipcRenderer.send("pomodoro-notify", payload),

  // Трекер лимитов пользовательских API-ключей (Google AI Studio и любые свои провайдеры)
  getApiLimits: (modelId) => ipcRenderer.invoke("api-limits-get", { modelId }),
  recalcApiLimitsFromChats: (modelId) => ipcRenderer.invoke("api-limits-recalc", { modelId }),
  probeApiLimitsProvider: (modelId) => ipcRenderer.invoke("api-limits-probe-provider", { modelId }),
  setApiLimitsUi: (patch) => ipcRenderer.invoke("api-limits-set-ui", patch),
  setApiLimitsCustom: (payload) => ipcRenderer.invoke("api-limits-set-custom", payload),
  onApiLimitsUpdated: (cb) => {
    const handler = (_ev, data) => cb(data);
    ipcRenderer.on("api-limits-updated", handler);
    return () => ipcRenderer.removeListener("api-limits-updated", handler);
  },

  // Кастомное тематическое меню трея (ПКМ по иконке в трее)
  getTrayMenuState: () => ipcRenderer.invoke("tray-menu-get-state"),
  execTrayMenuAction: (action) => ipcRenderer.send("tray-menu-action", { action }),
  closeTrayMenu: () => ipcRenderer.send("tray-menu-close"),
  resizeTrayMenu: (height, seq = 0) => ipcRenderer.send("tray-menu-resize", { height, seq }),
  onTrayMenuState: (cb) => {
    const handler = (_ev, data) => cb(data);
    ipcRenderer.on("tray-menu-state", handler);
    return () => ipcRenderer.removeListener("tray-menu-state", handler);
  },

  // V4.2: История буфера обмена, живой перевод экрана, раскладка, YouTube, Excel, RAG
  getClipboardHistory: () => ipcRenderer.invoke("clipboard-history-get"),
  copyClipboardItem: (id) => ipcRenderer.invoke("clipboard-history-copy", { id }),
  copyTextToClipboardHistory: (text) => ipcRenderer.invoke("clipboard-history-copy-text", { text }),
  toggleClipboardPause: () => ipcRenderer.invoke("clipboard-history-toggle-pause"),
  getClipboardImageFull: (id) => ipcRenderer.invoke("clipboard-history-get-full-image", { id }),
  openClipboardImagePreview: (id) => ipcRenderer.invoke("clipboard-history-open-preview", { id }),
  triggerClipboardPreviewOcr: (id) => ipcRenderer.send("clipboard-preview-trigger-ocr", { id }),
  ocrClipboardImage: (id) => ipcRenderer.invoke("clipboard-history-ocr", { id }),
  ocrClipboardImageAi: (id, draftText = "") => ipcRenderer.invoke("clipboard-history-ocr-ai", { id, draftText }),
  saveClipboardImage: (id) => ipcRenderer.invoke("clipboard-history-save-image", { id }),
  pinClipboardItem: (id) => ipcRenderer.invoke("clipboard-history-pin", { id }),
  deleteClipboardItem: (id) => ipcRenderer.invoke("clipboard-history-delete", { id }),
  clearClipboardHistory: () => ipcRenderer.invoke("clipboard-history-clear"),
  pasteClipboardItem: (id) => ipcRenderer.send("clipboard-history-paste", { id }),
  runClipboardItemAction: (id, action) => ipcRenderer.send("clipboard-history-action", { id, action }),
  onClipboardHistoryUpdated: (cb) => {
    const handler = (_ev, data) => cb(data);
    ipcRenderer.on("clipboard-history-updated", handler);
    return () => ipcRenderer.removeListener("clipboard-history-updated", handler);
  },
  onClipboardHistoryState: (cb) => {
    const handler = (_ev, data) => cb(data);
    ipcRenderer.on("clipboard-history-state", handler);
    return () => ipcRenderer.removeListener("clipboard-history-state", handler);
  },
  onClipboardTriggerOcr: (cb) => {
    const handler = (_ev, data) => cb(data);
    ipcRenderer.on("clipboard-history-trigger-ocr", handler);
    return () => ipcRenderer.removeListener("clipboard-history-trigger-ocr", handler);
  },
  getQuickPrompts: () => ipcRenderer.invoke("quick-prompts-get"),
  saveQuickPrompts: (items) => ipcRenderer.invoke("quick-prompts-save", { items }),
  resetQuickPrompts: () => ipcRenderer.invoke("quick-prompts-reset"),
  onQuickPromptsUpdated: (cb) => {
    const handler = (_ev, data) => cb(data);
    ipcRenderer.on("quick-prompts-updated", handler);
    return () => ipcRenderer.removeListener("quick-prompts-updated", handler);
  },
  openAgentWithPrompt: (payload) => ipcRenderer.send("open-agent-with-prompt", payload),
  liveTranslateTick: (payload) => ipcRenderer.invoke("live-translate-tick", payload),
  liveTranslateGetOcrLangs: () => ipcRenderer.invoke("live-translate-get-ocr-langs"),
  liveTranslateExtendLimit: (addRub = 5) => ipcRenderer.invoke("live-translate-extend-limit", { addRub }),
  liveTranslateSetOverlay: (enabled) => ipcRenderer.invoke("live-translate-set-overlay", { enabled: Boolean(enabled) }),
  liveTranslateSetLock: (locked) => ipcRenderer.invoke("live-translate-set-lock", { locked: Boolean(locked) }),
  liveTranslateFlushSpend: (reason = "пауза") => ipcRenderer.send("live-translate-flush-spend", { reason }),
  onLiveTranslateState: (cb) => {
    const handler = (_ev, data) => cb(data);
    ipcRenderer.on("live-translate-state", handler);
    return () => ipcRenderer.removeListener("live-translate-state", handler);
  },
  startLiveTranslateRepick: () => ipcRenderer.send("live-translate-repick"),
  fixLayoutText: (payload) => ipcRenderer.invoke("fix-layout-text", payload),
  fetchYoutubeTranscript: (url) => ipcRenderer.invoke("youtube-fetch-transcript", { url }),
  saveTableXlsx: (payload) => ipcRenderer.invoke("save-table-xlsx", payload),
  ragPickSources: (mode = "folder", sessionId = "") => ipcRenderer.invoke("rag-pick-sources", { mode, sessionId }),
  ragIndexPaths: (paths = [], sessionId = "") => ipcRenderer.invoke("rag-index-paths", { paths, sessionId }),
  ragSearch: (sessionId, query, topK = 6) => ipcRenderer.invoke("rag-search", { sessionId, query, topK }),
  ragClear: (sessionId) => ipcRenderer.invoke("rag-clear", { sessionId }),

  // V5.4 Шаг 3: Игровой ИИ-штурман (Game Copilot без Alt+Tab)
  gameCopilotAsk: (payload) => ipcRenderer.invoke("game-copilot-ask", payload || {}),
  gameCopilotAbort: (reqId = "") => ipcRenderer.send("game-copilot-abort", { reqId }),
  gameCopilotHide: () => ipcRenderer.send("game-copilot-hide"),
  gameCopilotOpenTextInput: (payload) => ipcRenderer.send("game-copilot-open-text-input", payload || {}),
  gameCopilotTextSubmit: (payload) => ipcRenderer.send("game-copilot-text-submit", payload || {}),
  gameCopilotTextCancel: (payload) => ipcRenderer.send("game-copilot-text-cancel", payload || {}),
  gameCopilotOpenInChat: (payload) => ipcRenderer.send("game-copilot-open-in-chat", payload || {}),
  gameCopilotContinueInChat: () => ipcRenderer.invoke("game-copilot-continue-in-chat"),
  gameCopilotTestCard: () => ipcRenderer.invoke("game-copilot-test-card"),
  gameCopilotTestMarker: () => ipcRenderer.invoke("game-copilot-test-marker"),
  gameCopilotTrigger: () => ipcRenderer.invoke("game-copilot-trigger"),
  sendCopilotLog: () => ipcRenderer.invoke("send-copilot-log"),
  getCopilotLogStatus: () => ipcRenderer.invoke("get-copilot-log-status"),
  onGameCopilotStreamEvent: (cb) => {
    const handler = (_ev, data) => cb(data);
    ipcRenderer.on("game-copilot-stream-event", handler);
    return () => ipcRenderer.removeListener("game-copilot-stream-event", handler);
  },
  onGameCopilotCommand: (cb) => {
    const handler = (_ev, data) => cb(data);
    ipcRenderer.on("game-copilot-command", handler);
    return () => ipcRenderer.removeListener("game-copilot-command", handler);
  },
  onGameCopilotMarkerCommand: (cb) => {
    const handler = (_ev, data) => cb(data);
    ipcRenderer.on("game-copilot-marker-command", handler);
    return () => ipcRenderer.removeListener("game-copilot-marker-command", handler);
  },
  onGameCopilotInputCommand: (cb) => {
    const handler = (_ev, data) => cb(data);
    ipcRenderer.on("game-copilot-input-command", handler);
    return () => ipcRenderer.removeListener("game-copilot-input-command", handler);
  },

  // V5.4 Шаг 4: Автоматизации и Умные дежурные (напоминания 0 ₽, разбор папок 0 ₽, ИИ-сводки)
  automationsGetState: () => ipcRenderer.invoke("automations-get-state"),
  automationsCreate: (rule) => ipcRenderer.invoke("automations-create", rule || {}),
  automationsUpdate: (id, patch) => ipcRenderer.invoke("automations-update", { id, patch }),
  automationsToggle: (id, enabled) => ipcRenderer.invoke("automations-toggle", { id, enabled }),
  automationsDelete: (id) => ipcRenderer.invoke("automations-delete", { id }),
  automationsRunNow: (id) => ipcRenderer.invoke("automations-run-now", { id }),
  automationsPreviewSort: (folderPath = "") => ipcRenderer.invoke("automations-preview-sort", { folderPath }),
  automationsRollbackSort: (runId = "") => ipcRenderer.invoke("automations-rollback-sort", { runId }),
  automationsPickFolder: () => ipcRenderer.invoke("automations-pick-folder"),
  onAutomationsUpdated: (cb) => {
    const handler = (_ev, data) => cb(data);
    ipcRenderer.on("automations-updated", handler);
    return () => ipcRenderer.removeListener("automations-updated", handler);
  },
  automationToastAction: (payload) => ipcRenderer.send("automation-toast-action", payload || {}),
  automationToastResize: (height) => ipcRenderer.send("automation-toast-resize", { height }),
  onAutomationToastShow: (cb) => {
    const handler = (_ev, data) => cb(data);
    ipcRenderer.on("automation-toast-show", handler);
    return () => ipcRenderer.removeListener("automation-toast-show", handler);
  },
  onAgentOpenBriefing: (cb) => {
    const handler = (_ev, data) => cb(data);
    ipcRenderer.on("agent-open-briefing", handler);
    return () => ipcRenderer.removeListener("agent-open-briefing", handler);
  }
});
