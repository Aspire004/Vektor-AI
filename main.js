const {
  app,
  BrowserWindow,
  Tray,
  Menu,
  globalShortcut,
  ipcMain,
  screen,
  desktopCapturer,
  clipboard,
  shell,
  nativeImage,
  dialog,
  Notification,
  session,
  net,
  powerMonitor
} = require("electron");
const path = require("path");
const fs = require("fs");
const os = require("os");
const http = require("http");
const { pathToFileURL } = require("url");
const crypto = require("crypto");
const zlib = require("zlib");
const { spawn, execFile, execFileSync } = require("child_process");
const agentToolsSchema = require(path.join(__dirname, "helpers", "agent", "tools-schema.js"));
const agentModelAdapter = require(path.join(__dirname, "helpers", "agent", "model-adapter.js"));
const agentContext = require(path.join(__dirname, "helpers", "agent", "context.js"));
const agentPrompts = require(path.join(__dirname, "helpers", "agent", "prompts.js"));
const ttsEngine = require(path.join(__dirname, "helpers", "tts-engine.js"));
const liveTrCore = require(path.join(__dirname, "helpers", "live-translate-core.js"));
const quickFileIndex = require(path.join(__dirname, "helpers", "quick-file-index.js"));
const canvasExport = require(path.join(__dirname, "helpers", "canvas-export.js"));
const gameCopilot = require(path.join(__dirname, "helpers", "game-copilot.js"));
const copilotImage = require(path.join(__dirname, "helpers", "copilot-image.js"));
const copilotLoggerMod = require(path.join(__dirname, "helpers", "copilot-logger.js"));
const automationsCore = require(path.join(__dirname, "helpers", "automations.js"));
const clipboardStore = require(path.join(__dirname, "helpers", "clipboard-store.js"));
const quickPromptsHelper = require(path.join(__dirname, "helpers", "quick-prompts.js"));
const usageAnalytics = require(path.join(__dirname, "helpers", "usage-analytics.js"));
const apiLimits = require(path.join(__dirname, "helpers", "api-limits.js"));
const {
  detectInstalledOfficeSuiteSync,
  probeOfficeAssociationAsync,
  buildMinimalZipBuffer,
  buildDocxBufferFromMarkdown,
  buildRtfBufferFromMarkdown,
  normalizeExcelFormula,
  buildXlsxBufferFromText,
  parsePresentationInput,
  buildPptxBufferFromMarkdown
} = require(path.join(__dirname, "helpers", "office-export.js"));
const { runSpellCheckScript } = require(path.join(__dirname, "helpers", "spell-check.js"));
const { createPriceMonitor } = require(path.join(__dirname, "helpers", "price-monitor.js"));
const { startVisualSearchBridge } = require(path.join(__dirname, "helpers", "visual-search.js"));
const { createApiLimitsTracker } = require(path.join(__dirname, "helpers", "api-limits-tracker.js"));
const { createBrowserExtensionBridge } = require(path.join(__dirname, "helpers", "browser-extension.js"));
const { createTesterManager } = require(path.join(__dirname, "helpers", "tester-manager.js"));
const { createAppUpdater } = require(path.join(__dirname, "helpers", "app-updater.js"));
const { createPcAgent } = require(path.join(__dirname, "helpers", "agent", "pc-agent.js"));
const { registerOllamaIpc, resolveOllamaNumCtx } = require(path.join(__dirname, "helpers", "ollama-manager.js"));
const ollamaApiRef = {
  inspectOllamaModel: async () => ({ supportsVision: false, supportsThinking: false, supportsToolsNative: false, contextLength: 8192, sizeGb: 0 }),
  getCachedOllamaModelInfo: () => null,
  getOllamaVramSnapshot: async () => ({ vramTotalGb: 0, vramFreeGb: 0 }),
  getResolvedOllamaNumCtx: () => 8192,
  setResolvedOllamaNumCtx: () => {}
};
const { createTtsIpc } = require(path.join(__dirname, "helpers", "tts-ipc.js"));
const { createModelsCatalog } = require(path.join(__dirname, "helpers", "models-catalog.js"));
const ruGateways = require(path.join(__dirname, "helpers", "ru-gateways.js"));
const { registerAiStreamRouterIpc } = require(path.join(__dirname, "helpers", "ai-stream-router.js"));
const { createClipboardLiveRuntime } = require(path.join(__dirname, "helpers", "clipboard-live-ipc.js"));
const { createGameCopilotRuntime } = require(path.join(__dirname, "helpers", "game-copilot-runtime.js"));
const { createAutomationsRuntime } = require(path.join(__dirname, "helpers", "automations-ipc.js"));

function detectRunningAsAdmin() {
  if (process.platform !== "win32") return false;
  try {
    execFileSync("net", ["session"], { windowsHide: true, stdio: "ignore", timeout: 1500 });
    return true;
  } catch (_) {
    return false;
  }
}
const isAppRunningAsAdmin = detectRunningAsAdmin();

// Единственный экземпляр приложения (передаём путь запущенного .exe в уже работающую копию)
const gotLock = app.requestSingleInstanceLock({
  portableExe: process.env.PORTABLE_EXECUTABLE_FILE || "",
  execPath: process.execPath,
  version: app.getVersion()
});
if (!gotLock) {
  app.quit();
  process.exit(0);
}

// ==================== КОНФИГУРАЦИЯ И КЛЮЧИ ====================
const DEFAULT_DEEPSEEK_KEY = process.env.VEKTOR_DEEPSEEK_KEY || "";
const DEFAULT_DEEPSEEK_URL = "https://routerai.ru/api/v1/chat/completions";
const DEFAULT_DEEPSEEK_MODEL = "deepseek/deepseek-v4.1-flash-1017";
const DEFAULT_GEMINI_KEY = process.env.VEKTOR_GEMINI_KEY || "";
const DEFAULT_GEMINI_MODEL = "routerai:deepseek/deepseek-v4.1-flash-1017";

// ==================== ОБНОВЛЕНИЯ (GITHUB RELEASES) И АВТО-ДОСТАВКА ЛОГОВ ====================
const GITHUB_RELEASES_REPO = "Aspire004/Vektor-AI";
// Российское зеркало релизов и хотфиксов (Yandex Object Storage — 30-100 МБ/с в РФ без ТСПУ)
const RU_MIRROR_BASE_URL = "https://storage.yandexcloud.net/vektor-ai-releases";
// Защищённый серверный прокси для всех публичных сборок (без GitHub-токена в клиенте!)
// Основной адрес в РФ (например, Yandex Cloud Functions — заполняется после деплоя) + резервный Cloudflare Workers
const RELAY_PRIMARY_RU_URL = "https://functions.yandexcloud.net/d4e8ceh5a5e24j3u2une";
const RELAY_API_URL = "https://vektor-relay.user7mon.workers.dev";
const GITHUB_LOGS_REPO = process.env.VEKTOR_LOGS_REPO || "";
// В рабочей сборке разработчика = true (принимает логи тестера в Desktop\Tester-Logs);
// в чистой сборке для пользователей автоматически переключается на false.
const IS_DEV_LOG_RECEIVER = false;
const LOG_SYNC_TOKEN_PARTS = []; // Токен не хранится в публичных исходниках
let lastWorkingRelayUrl = "";
let lastWorkingRelayAt = 0;

function getRelayApiUrls() {
  const raw = [RELAY_PRIMARY_RU_URL, RELAY_API_URL]
    .map((u) => String(u || "").trim().replace(/\/+$/, ""))
    .filter((u) => /^https?:\/\//i.test(u));
  const unique = Array.from(new Set(raw));
  if (lastWorkingRelayUrl && unique.includes(lastWorkingRelayUrl) && (Date.now() - lastWorkingRelayAt) < 5 * 60 * 1000) {
    return [lastWorkingRelayUrl, ...unique.filter((u) => u !== lastWorkingRelayUrl)];
  }
  return unique;
}
function getRelayApiUrl() {
  return getRelayApiUrls()[0] || "";
}
function getGitHubLogsToken() {
  try {
    return Buffer.from(LOG_SYNC_TOKEN_PARTS.join(""), "base64").toString("utf8").trim();
  } catch (_) {
    return "";
  }
}

const EXPLAIN_SYSTEM_PROMPT =
  "Ты эрудированный, дружелюбный и лаконичный ИИ-помощник. Объясняй на русском языке простыми и понятными словами суть, определение или контекст выделенного фрагмента (слова, фразы, термина, сокращения или концепции), а также чётко и по делу отвечай на уточняющие вопросы пользователя. Не пиши шаблонных приветствий и лишней воды, сразу переходи к сути. Если уместно, приводи краткий пример.";

const OCR_TRANSLATE_SYSTEM_PROMPT =
  "Ты точный OCR-распознаватель текста с изображений и скриншотов (субтитров, заголовков, интерфейсов, надписей). Распознай ВЕСЬ текст с изображения максимально точно, сохраняя структуру строк и оригинальный язык. НЕ переводи текст — перевод выполнится отдельно. На первый запрос с изображением выведи ответ СТРОГО в формате:\n[TEXT]\n<исходный распознанный текст как на картинке>\n[/TEXT]\nЕсли текста на фрагменте нет — напиши просто: Текст на выделенной области не найден. На последующие уточняющие вопросы пользователя отвечай обычным текстом кратко и по делу.";

const OCR_EXPLAIN_SYSTEM_PROMPT =
  "Ты эрудированный, дружелюбный и лаконичный ИИ-помощник. Пользователь выделил фрагмент экрана компьютера (текст, термин, сообщение об ошибке, фрагмент игры или программы, мем, формулу или объект). Понятно и по делу объясни на русском языке суть, значение и контекст того, что изображено на выделенном фрагменте. Не пиши шаблонных вступлений вроде «На изображении показано:», сразу переходи к сути. В самой последней строке ответа добавь короткий поисковый запрос (2–5 слов) для поиска картинок по этому объекту строго в формате: [IMG_QUERY: запрос]";

const OCR_ASK_SYSTEM_PROMPT =
  "Ты внимательный, эрудированный и лаконичный ИИ-помощник. Пользователь выделил фрагмент экрана компьютера (текст, код, ошибку, таблицу, задачу, игру или интерфейс) и задал конкретный вопрос по нему. Внимательно изучи изображение, прочитай вопрос пользователя и дай точный, понятный ответ на русском языке строго по существу, без лишней воды.";

const OCR_LINK_SYSTEM_PROMPT =
  "Ты точный распознаватель ссылок, доменов и QR-кодов на изображениях. Извлеки все URL-ссылки, домены (например example.com/path, t.me/..., youtu.be/...) или текстовое содержимое QR-кода, которые видны на изображении. Выведи каждую найденную ссылку или строку QR-кода на отдельной строке БЕЗ пояснений, кавычек и лишнего текста. Если на фрагменте нет ни ссылки, ни QR-кода, напиши только: Ссылка или QR-код не найдены.";

const AGENT_SYSTEM_PROMPT =
  "You are Vektor AI, a concise, accurate desktop AI assistant for Windows. Always reply to the user in Russian.\nAnalyze attached screenshots or files accurately with actionable steps. Once answered, stop immediately without follow-up filler like 'Что дальше?' or 'Чем ещё помочь?'.";

// ==================== ДЕКОДИРОВАНИЕ И КОДИРОВАНИЕ ТЕКСТОВЫХ ФАЙЛОВ ====================
let _cp1251ReverseMap = null;
function getCp1251ReverseMap() {
  if (_cp1251ReverseMap) return _cp1251ReverseMap;
  const map = new Map();
  const dec = new TextDecoder("windows-1251");
  for (let b = 0x80; b <= 0xFF; b++) {
    const ch = dec.decode(Uint8Array.from([b]));
    if (ch && ch.length === 1 && !map.has(ch)) map.set(ch, b);
  }
  _cp1251ReverseMap = map;
  return map;
}

function decodeTextBuffer(buf, probeLimit = 8192) {
  const b = Buffer.isBuffer(buf) ? buf : Buffer.from(buf || "");
  if (b.length >= 2 && b[0] === 0xFF && b[1] === 0xFE) {
    return { ok: true, text: b.subarray(2).toString("utf16le"), encoding: "utf16le", bom: true };
  }
  if (b.length >= 2 && b[0] === 0xFE && b[1] === 0xFF) {
    const body = Buffer.from(b.subarray(2));
    for (let i = 0; i + 1 < body.length; i += 2) {
      const t = body[i];
      body[i] = body[i + 1];
      body[i + 1] = t;
    }
    return { ok: true, text: body.toString("utf16le"), encoding: "utf16be", bom: true };
  }
  if (b.length >= 3 && b[0] === 0xEF && b[1] === 0xBB && b[2] === 0xBF) {
    return { ok: true, text: b.subarray(3).toString("utf8"), encoding: "utf8", bom: true };
  }
  const probeLen = Math.min(b.length, Math.max(0, Number(probeLimit) || 8192));
  for (let i = 0; i < probeLen; i++) {
    if (b[i] === 0) return { ok: false, binary: true };
  }
  try {
    const text = new TextDecoder("utf-8", { fatal: true }).decode(b);
    return { ok: true, text, encoding: "utf8", bom: false };
  } catch (_) {
    const text = new TextDecoder("windows-1251").decode(b);
    return { ok: true, text, encoding: "windows-1251", bom: false };
  }
}

function encodeUtf16BeBody(text) {
  const le = Buffer.from(String(text || ""), "utf16le");
  for (let i = 0; i + 1 < le.length; i += 2) {
    const t = le[i];
    le[i] = le[i + 1];
    le[i + 1] = t;
  }
  return le;
}

function encodeTextBufferWithMeta(text, encMeta = {}, filePath = "") {
  const str = String(text || "");
  const clean = str.startsWith("\uFEFF") ? str.slice(1) : str;
  const enc = String(encMeta.encoding || "utf8").toLowerCase();
  const isPsScript = /\.(?:ps1|psm1|psd1)$/i.test(String(filePath || ""));
  const hasNonAscii = /[^\x00-\x7F]/.test(clean);

  if (enc === "utf16le") {
    const body = Buffer.from(clean, "utf16le");
    return encMeta.bom !== false ? Buffer.concat([Buffer.from([0xFF, 0xFE]), body]) : body;
  }
  if (enc === "utf16be") {
    const body = encodeUtf16BeBody(clean);
    return encMeta.bom !== false ? Buffer.concat([Buffer.from([0xFE, 0xFF]), body]) : body;
  }
  if (enc === "windows-1251" && !(isPsScript && hasNonAscii)) {
    const rev = getCp1251ReverseMap();
    const out = Buffer.allocUnsafe(clean.length);
    let canEncode = true;
    for (let i = 0; i < clean.length; i++) {
      const code = clean.charCodeAt(i);
      if (code < 0x80) {
        out[i] = code;
      } else {
        const mapped = rev.get(clean[i]);
        if (mapped === undefined) { canEncode = false; break; }
        out[i] = mapped;
      }
    }
    if (canEncode) return out;
  }
  const wantUtf8Bom = Boolean(encMeta.bom) || str.startsWith("\uFEFF") || (isPsScript && hasNonAscii);
  const body = Buffer.from(clean, "utf8");
  return wantUtf8Bom ? Buffer.concat([Buffer.from([0xEF, 0xBB, 0xBF]), body]) : body;
}

const VALID_THEMES = ["aurora", "windows", "emerald", "crimson", "oled", "cyber", "paper", "frosted"];
const DEFAULT_HOTKEYS = {
  capture: "F2",
  agent: "F8",
  textPrimary: "Alt+Q",
  textSecondary: "F4",
  ptt: "F9",
  liveTranslate: "Alt+Shift+T",
  colorPicker: "Alt+Shift+C",
  clipboardHistory: "Alt+V",
  fixLayout: "Alt+Shift+L",
  fullScreenshot: "CommandOrControl+PrintScreen",
  gameCopilot: "Alt+Shift+X",
  gameCopilotRetry: "Alt+Shift+R",
  gameCopilotToChat: "Alt+Shift+F"
};

let configPath = "";
let appConfig = {
  activeRuGateway: "routerai",
  ruGatewayKeys: { routerai: "", polza: "", aitunnel: "" },
  deepseekApiKey: DEFAULT_DEEPSEEK_KEY,
  deepseekApiUrl: DEFAULT_DEEPSEEK_URL,
  deepseekModel: DEFAULT_DEEPSEEK_MODEL,
  geminiApiKey: DEFAULT_GEMINI_KEY,
  agentModel: DEFAULT_GEMINI_MODEL,
  previousAgentModel: "",
  hotkeys: { ...DEFAULT_HOTKEYS },
  ambient: {
    enabled: true,
    preset: "space",
    volume: 0.22,
    autoDuck: true,
    showWidget: true
  },
  customBrowsers: [],
  customProviders: [],
  savedKeyBackups: [],
  googleAvailableModels: [],
  googleEnabledModels: [],
  googleModelStatuses: {},
  googleModelsConfigured: false,
  googleModelsUpdatedAt: "",
  onboardingSeen: false,
  showOnboardingOnStart: false,
  autostartEnabled: null,
  pcAgentEnabled: true,
  agentPermissionMode: "standard",
  userProfile: {
    enabled: true,
    name: "",
    city: "",
    role: "",
    style: "",
    notes: ""
  },
  agentProEnabled: false,
  agentProDisclaimerAccepted: false,
  agentProConfig: {
    smoothMouse: true,
    mouseSpeed: "medium",
    showKeyOverlay: true,
    showFloatingHud: true,
    hudPosition: "br",
    hudOpacity: 92,
    maxSteps: 0,
    focusChatOnDone: false,
    orchestratorMode: "off",
    autoVisionEyes: true,
    proModel: "routerai:openai/gpt-6.1-terra",
    visionModel: "routerai:deepseek/deepseek-v4.1-flash-1214"
  },
  agentProStats: {
    runs: 0,
    totalRub: 0,
    lastCosts: []
  },
  localScriptsEnabled: true,
  autoOpenCreatedFiles: false,
  ollamaThinkMode: "off",
  ollamaNumCtx: "auto",
  f8StartFullscreen: false,
  showPomodoroNotes: true,
  dockOpacity: 0.64,
  quickNotes: "",
  pttTarget: "paste",
  pttInputMethod: "paste",
  savingsStats: {
    scriptsTotal: 0,
    spellTotal: 0,
    monthKey: "",
    scriptsMonth: 0,
    spellMonth: 0
  },
  spellCheckEnabled: false,
  spellCheckAuto: false,
  autoSendErrorLogs: true,
  f2ColorRulerEnabled: true,
  pinnedShotBorder: false,
  fullScreenshotToastEnabled: true,
  screenshotSaveDir: "",
  liveTranslateAiLimitRub: 5,
  liveTranslateVisionModel: liveTrCore.DEFAULT_LIVE_VISION_MODEL,
  gameCopilotOutput: "card_and_voice",
  gameCopilotAutoHideSec: 10,
  gameCopilotModel: gameCopilot.DEFAULT_GAME_COPILOT_MODEL,
  gameCopilotSniperModel: gameCopilot.DEFAULT_COPILOT_SNIPER_SETTING,
  gameCopilotPosition: gameCopilot.DEFAULT_POSITION,
  gameCopilotFontSize: gameCopilot.DEFAULT_FONT_SIZE,
  gameCopilotVoice: gameCopilot.DEFAULT_VOICE,
  gameCopilotTypingSpeed: gameCopilot.DEFAULT_TYPING_SPEED,
  gameCopilotMarkerColor: gameCopilot.DEFAULT_MARKER_COLOR,
  gameCopilotInputMode: gameCopilot.DEFAULT_INPUT_MODE,
  automationsRespectFullscreen: true,
  f2Config: {
    showAnnotBar: true,
    showActionMenu: true,
    showBalance: true,
    buttons: {
      explain: true,
      ask: true,
      translate: true,
      liveTranslate: true,
      toExcel: true,
      copy: true,
      save: true,
      pin: true,
      link: true
    },
    tools: {
      blur: true,
      arrow: true,
      rect: true,
      marker: true,
      pen: true,
      saveTool: true,
      pinTool: true
    },
    colors: ["#FF1E27", "#FFE600", "#00E65B", "#00B8FF"],
    strokeWidth: 3.5,
    markerOpacity: 48,
    selectionColor: "#00B8FF",
    veilOpacity: 46
  },
  voiceInputMode: "routerai",
  voiceIntroSeen: false,
  ttsEngine: ttsEngine.DEFAULT_TTS_ENGINE,
  ttsVoice: ttsEngine.DEFAULT_EDGE_VOICE,
  ttsRouterModel: ttsEngine.DEFAULT_ROUTER_MODEL,
  ttsRouterVoice: ttsEngine.DEFAULT_ROUTER_VOICE,
  ttsRate: ttsEngine.DEFAULT_TTS_RATE,
  companionVoiceEngine: "live_audio",
  companionAudioVoice: ttsEngine.DEFAULT_LIVE_AUDIO_VOICE,
  theme: "aurora",
  googleKeyDeclined: false,
  browserAutoSelectMenu: true,
  toolbarStyle: "list",
  toolbarFadeEnabled: true,
  toolbarAutoCloseFar: true,
  toolbarCloseDistance: 260,
  toolbarShowSmartHints: true,
  toolbarShowBalance: true,
  toolbarButtons: {
    explain: true,
    translate: true,
    spell: true,
    rewrite: true,
    tts: true,
    images: true,
    copy: true,
    yandex: true
  },
  favoriteModels: [`routerai:${DEFAULT_DEEPSEEK_MODEL}`]
};

const DEFAULT_TOOLBAR_BUTTONS = {
  explain: true,
  translate: true,
  spell: true,
  rewrite: true,
  tts: true,
  images: true,
  copy: true,
  yandex: true
};

function getToolbarButtonsConfig() {
  const raw = (appConfig && appConfig.toolbarButtons && typeof appConfig.toolbarButtons === "object")
    ? appConfig.toolbarButtons
    : {};
  const out = {};
  for (const k of Object.keys(DEFAULT_TOOLBAR_BUTTONS)) {
    out[k] = raw[k] !== false;
  }
  return out;
}

const MAX_FAVORITE_MODELS = 5;

function normalizeFavoriteModelId(raw) {
  const s = String(raw || "").trim();
  if (!s) return "";
  if (s.startsWith("routerai:") || s.startsWith("custom:") || s.startsWith("gemini-") || s.startsWith("models/")) {
    return s;
  }
  if (s.includes("/")) return `routerai:${s}`;
  return s;
}

function sanitizeFavoriteModels(list) {
  const seen = new Set();
  const out = [];
  for (const raw of (Array.isArray(list) ? list : [])) {
    const norm = normalizeFavoriteModelId(raw);
    if (!norm || seen.has(norm)) continue;
    seen.add(norm);
    out.push(norm);
    if (out.length >= MAX_FAVORITE_MODELS) break;
  }
  return out;
}

function getFavoriteModelsList() {
  if (!Array.isArray(appConfig.favoriteModels)) {
    appConfig.favoriteModels = [`routerai:${DEFAULT_DEEPSEEK_MODEL}`];
  }
  return sanitizeFavoriteModels(appConfig.favoriteModels);
}

function loadConfig() {
  configPath = path.join(app.getPath("userData"), "config.json");
  try {
    if (fs.existsSync(configPath)) {
      const parsed = JSON.parse(fs.readFileSync(configPath, "utf8"));
      appConfig = {
        ...appConfig,
        ...parsed,
        ambient: { ...appConfig.ambient, ...(parsed.ambient || {}) },
        hotkeys: { ...DEFAULT_HOTKEYS, ...((parsed.hotkeys && typeof parsed.hotkeys === "object") ? parsed.hotkeys : {}) },
        customBrowsers: Array.isArray(parsed.customBrowsers) ? parsed.customBrowsers : [],
        customProviders: Array.isArray(parsed.customProviders) ? parsed.customProviders : [],
        savedKeyBackups: Array.isArray(parsed.savedKeyBackups) ? parsed.savedKeyBackups : [],
        browserAutoSelectMenu: parsed.browserAutoSelectMenu !== false,
        toolbarStyle: ["list", "radial", "compact"].includes(parsed.toolbarStyle) ? parsed.toolbarStyle : "list",
        toolbarFadeEnabled: parsed.toolbarFadeEnabled !== false,
        toolbarAutoCloseFar: parsed.toolbarAutoCloseFar !== false,
        toolbarCloseDistance: (typeof parsed.toolbarCloseDistance === "number" && isFinite(parsed.toolbarCloseDistance))
          ? Math.max(140, Math.min(480, Math.round(parsed.toolbarCloseDistance)))
          : 260,
        toolbarShowSmartHints: parsed.toolbarShowSmartHints !== false,
        toolbarShowBalance: parsed.toolbarShowBalance !== false,
        toolbarButtons: {
          ...DEFAULT_TOOLBAR_BUTTONS,
          ...((parsed.toolbarButtons && typeof parsed.toolbarButtons === "object") ? parsed.toolbarButtons : {})
        },
        favoriteModels: Array.isArray(parsed.favoriteModels)
          ? sanitizeFavoriteModels(parsed.favoriteModels)
          : [`routerai:${DEFAULT_DEEPSEEK_MODEL}`],
        ultraChatOnlyMode: Boolean(parsed.ultraChatOnlyMode),
        deleteChatNoConfirm: Boolean(parsed.deleteChatNoConfirm),
        remoteOptProfile: (parsed.remoteOptProfile && typeof parsed.remoteOptProfile === "object") ? parsed.remoteOptProfile : null,
        remoteOptApplied: Boolean(parsed.remoteOptApplied),
        squareFrames: Boolean(parsed.squareFrames || parsed.theme === "sharp"),
        theme: parsed.theme === "sharp" ? "aurora" : (VALID_THEMES.includes(parsed.theme) ? parsed.theme : "aurora"),
        ttsEngine: ["edge", "routerai", "windows"].includes(parsed.ttsEngine) ? parsed.ttsEngine : ttsEngine.DEFAULT_TTS_ENGINE,
        ttsVoice: (typeof parsed.ttsVoice === "string" && parsed.ttsVoice.trim()) ? parsed.ttsVoice.trim().slice(0, 80) : ttsEngine.DEFAULT_EDGE_VOICE,
        ttsRouterModel: (typeof parsed.ttsRouterModel === "string" && parsed.ttsRouterModel.trim())
          ? parsed.ttsRouterModel.trim().replace(/^routerai:/i, "").slice(0, 120)
          : ttsEngine.DEFAULT_ROUTER_MODEL,
        ttsRouterVoice: (typeof parsed.ttsRouterVoice === "string")
          ? parsed.ttsRouterVoice.trim().slice(0, 120)
          : ttsEngine.DEFAULT_ROUTER_VOICE,
        ttsRate: ttsEngine.clampRate(parsed.ttsRate !== undefined ? parsed.ttsRate : ttsEngine.DEFAULT_TTS_RATE),
        companionVoiceEngine: ["live_audio", "chat_model"].includes(parsed.companionVoiceEngine)
          ? parsed.companionVoiceEngine
          : "live_audio",
        companionAudioVoice: ["ash", "coral", "alloy", "verse", "sage", "shimmer"].includes(parsed.companionAudioVoice)
          ? parsed.companionAudioVoice
          : ttsEngine.DEFAULT_LIVE_AUDIO_VOICE,
        gameCopilotOutput: gameCopilot.normalizeOutputMode(parsed.gameCopilotOutput),
        gameCopilotAutoHideSec: gameCopilot.normalizeAutoHideSec(parsed.gameCopilotAutoHideSec),
        gameCopilotModel: gameCopilot.resolveCopilotModel(parsed.gameCopilotModel),
        gameCopilotSniperModel: gameCopilot.normalizeSniperModelSetting(parsed.gameCopilotSniperModel),
        gameCopilotPosition: gameCopilot.normalizePosition(parsed.gameCopilotPosition),
        gameCopilotFontSize: gameCopilot.normalizeFontSize(parsed.gameCopilotFontSize),
        gameCopilotVoice: gameCopilot.normalizeVoice(parsed.gameCopilotVoice),
        gameCopilotTypingSpeed: gameCopilot.normalizeTypingSpeed(parsed.gameCopilotTypingSpeed),
        gameCopilotMarkerColor: gameCopilot.normalizeMarkerColor(parsed.gameCopilotMarkerColor),
        gameCopilotInputMode: gameCopilot.normalizeInputMode(parsed.gameCopilotInputMode),
        automationsRespectFullscreen: parsed.automationsRespectFullscreen !== false
      };
      // Автосброс не-чат моделей (decisions/tts/transcribe/embeddings), если пользователь случайно выбрал их ранее
      if (typeof appConfig.agentModel === "string" && /decisions?\b|embedding|whisper|transcribe|\btts\b|speechify/i.test(appConfig.agentModel)) {
        appConfig.agentModel = DEFAULT_GEMINI_MODEL;
      }
      // Разовая миграция v5.2: отключаем скрытую подмену модели авто-оркестратором по умолчанию
      if (!appConfig.migratedOrchestratorOffV52) {
        if (!appConfig.agentProConfig || typeof appConfig.agentProConfig !== "object") {
          appConfig.agentProConfig = {};
        }
        appConfig.agentProConfig.orchestratorMode = "off";
        appConfig.migratedOrchestratorOffV52 = true;
        try { saveConfigSync(); } catch (_) {}
      }
      ruGateways.ensureRuGatewayConfig(appConfig, DEFAULT_DEEPSEEK_URL);
    }
  } catch (_) {}
}

let configWriteInFlight = false;
let configWriteQueued = false;
let pendingConfigJson = "";

function saveConfigSync() {
  if (!configPath) return;
  try {
    configWriteQueued = false;
    const data = pendingConfigJson || JSON.stringify(appConfig, null, 2);
    pendingConfigJson = "";
    fs.mkdirSync(path.dirname(configPath), { recursive: true });
    const tmp = configPath + ".tmp";
    try {
      fs.writeFileSync(tmp, data, "utf8");
      fs.renameSync(tmp, configPath);
    } catch (_) {
      fs.writeFileSync(configPath, data, "utf8");
    }
  } catch (_) {}
}

function saveConfig() {
  if (!configPath) return;
  try {
    pendingConfigJson = JSON.stringify(appConfig, null, 2);
  } catch (_) {
    return;
  }
  if (configWriteInFlight) {
    configWriteQueued = true;
    return;
  }
  configWriteInFlight = true;
  const runWrite = async () => {
    while (pendingConfigJson) {
      const data = pendingConfigJson;
      pendingConfigJson = "";
      configWriteQueued = false;
      try {
        await fs.promises.mkdir(path.dirname(configPath), { recursive: true });
        const tmp = configPath + ".tmp";
        try {
          await fs.promises.writeFile(tmp, data, "utf8");
          await fs.promises.rename(tmp, configPath);
        } catch (_) {
          await fs.promises.writeFile(configPath, data, "utf8");
        }
      } catch (_) {}
      if (!configWriteQueued && !pendingConfigJson) break;
    }
    configWriteInFlight = false;
  };
  runWrite();
}

function getHelperPath(fileName) {
  if (global.__VEKTOR_HOTFIX_DIR) {
    const hfPath = path.join(global.__VEKTOR_HOTFIX_DIR, "helpers", fileName);
    if (fs.existsSync(hfPath)) return hfPath;
  }
  if (app.isPackaged) {
    return path.join(process.resourcesPath, "helpers", fileName);
  }
  return path.join(__dirname, "helpers", fileName);
}

function getAssetPath(fileName) {
  if (global.__VEKTOR_HOTFIX_DIR) {
    const hfPath = path.join(global.__VEKTOR_HOTFIX_DIR, "assets", fileName);
    if (fs.existsSync(hfPath)) return hfPath;
  }
  if (app.isPackaged) {
    const extPath = path.join(process.resourcesPath, "assets", fileName);
    if (fs.existsSync(extPath)) return extPath;
  }
  return path.join(__dirname, "assets", fileName);
}

// ==================== ЕДИНОЕ ЛОГГИРОВАНИЕ ОШИБОК (DESKTOP + BROWSER) ====================
function getLogsDir() {
  const base = process.env.LOCALAPPDATA || app.getPath("userData");
  return path.join(base, "DeepSeekAssistant", "logs");
}

function getAgentChatsFilePath() {
  const base = process.env.LOCALAPPDATA || app.getPath("userData");
  return path.join(base, "DeepSeekAssistant", "agent-chats.json");
}

function getApiLimitsFilePath() {
  const base = process.env.LOCALAPPDATA || app.getPath("userData");
  return path.join(base, "DeepSeekAssistant", "api-limits.json");
}

function getSavedChatsExportDir() {
  try {
    const docs = app.getPath("documents");
    if (docs && fs.existsSync(docs)) {
      return path.join(docs, "DeepSeek-Chats");
    }
  } catch (_) {}
  const base = process.env.LOCALAPPDATA || app.getPath("userData");
  return path.join(base, "DeepSeekAssistant", "saved-chats");
}

function loadSavedAgentChats() {
  try {
    const file = getAgentChatsFilePath();
    if (!fs.existsSync(file)) return { activeTabId: null, tabs: [] };
    const parsed = JSON.parse(fs.readFileSync(file, "utf8"));
    if (!parsed || !Array.isArray(parsed.tabs)) return { activeTabId: null, tabs: [] };
    return {
      activeTabId: parsed.activeTabId || null,
      tabs: parsed.tabs.slice(0, 30)
    };
  } catch (_) {
    return { activeTabId: null, tabs: [] };
  }
}

let chatsWriteInFlight = false;
let chatsWriteQueued = false;
let pendingChatsJson = "";
let pendingChatsPath = "";

function flushPendingDiskWritesSync() {
  if (pendingConfigJson || configWriteQueued) {
    saveConfigSync();
  }
  if (pendingChatsJson && pendingChatsPath) {
    try {
      const data = pendingChatsJson;
      const file = pendingChatsPath;
      pendingChatsJson = "";
      chatsWriteQueued = false;
      fs.mkdirSync(path.dirname(file), { recursive: true });
      const tmp = file + ".tmp";
      try {
        fs.writeFileSync(tmp, data, "utf8");
        fs.renameSync(tmp, file);
      } catch (_) {
        fs.writeFileSync(file, data, "utf8");
      }
    } catch (_) {}
  }
  try { flushBalanceHistorySync(); } catch (_) {}
  try { clipboardLiveRuntime.flushClipboardHistorySync(); } catch (_) {}
}

function selectTabsForPersistence(rawTabs, maxTabs = 30) {
  const list = Array.isArray(rawTabs) ? rawTabs.filter((t) => t && typeof t === "object") : [];
  const lim = Math.max(1, Number(maxTabs) || 30);
  const tsOf = (v) => {
    const n = Date.parse(v || "");
    return Number.isFinite(n) ? n : 0;
  };
  const pinned = list
    .filter((t) => Boolean(t.pinned))
    .sort((a, b) => (tsOf(b.pinnedAt || b.updatedAt) - tsOf(a.pinnedAt || a.updatedAt)) || (tsOf(b.updatedAt) - tsOf(a.updatedAt)));
  const regular = list
    .filter((t) => !t.pinned)
    .sort((a, b) => (tsOf(b.updatedAt || b.createdAt) - tsOf(a.updatedAt || a.createdAt)));
  const keptPinned = pinned.slice(0, lim);
  const slotsLeft = Math.max(0, lim - keptPinned.length);
  return keptPinned.concat(regular.slice(0, slotsLeft));
}

function saveAgentChatsToDisk(payload = {}) {
  try {
    const file = getAgentChatsFilePath();
    const rawTabs = selectTabsForPersistence(payload.tabs, 30);
    const cleanTabs = rawTabs.map((t) => {
      const isPinned = Boolean(t.pinned);
      const updatedIso = t.updatedAt || new Date().toISOString();
      return {
      id: Number(t.id) || 1,
      num: Number(t.num) || 1,
      title: String(t.title || "Чат").slice(0, 80),
      custom: Boolean(t.custom),
      pinned: isPinned,
      pinnedAt: isPinned ? (t.pinnedAt || updatedIso) : null,
      createdAt: t.createdAt || updatedIso,
      updatedAt: updatedIso,
      workspaceDir: String(t.workspaceDir || "").slice(0, 400),
      messages: Array.isArray(t.messages)
        ? t.messages.slice(-120).map((m) => {
            if (!m) return null;
            if (m.role === "tool") {
              return {
                role: "tool",
                toolCallId: String(m.toolCallId || m.tool_call_id || "").slice(0, 120),
                name: String(m.name || "tool").slice(0, 80),
                content: String(m.content !== undefined ? m.content : (m.text || "")).slice(0, 60000),
                hadScreen: Boolean(m.hadScreen)
              };
            }
            const cleanM = {
              role: m.role === "assistant" ? "assistant" : "user",
              text: String(m.text || "").slice(0, 100000),
              hadScreen: Boolean(m.hadScreen)
            };
            if (m.modelId) cleanM.modelId = String(m.modelId).slice(0, 160);
            if (cleanM.role === "assistant" && Array.isArray(m.toolCalls) && m.toolCalls.length) {
              cleanM.toolCalls = m.toolCalls.slice(0, 25).map((tc) => ({
                id: String((tc && tc.id) || "").slice(0, 120),
                name: String((tc && tc.name) || "").slice(0, 80),
                arguments: String((tc && tc.arguments) || "{}").slice(0, 80000)
              }));
            }
            return cleanM;
          }).filter(Boolean)
        : [],
      displayItems: Array.isArray(t.displayItems)
        ? t.displayItems.slice(-80).map((d) => ({
            kind: d.kind === "assistant" ? "assistant" : "user",
            text: String(d.text || "").slice(0, 100000),
            hadScreen: Boolean(d.hadScreen),
            at: d.at ? String(d.at).slice(0, 40) : undefined,
            modelId: d.modelId ? String(d.modelId).slice(0, 160) : undefined,
            modelLabel: d.modelLabel ? String(d.modelLabel).slice(0, 80) : undefined,
            costRub: (typeof d.costRub === "number" && isFinite(d.costRub)) ? Math.max(0, d.costRub) : undefined,
            stepsCount: (typeof d.stepsCount === "number" && isFinite(d.stepsCount)) ? Math.max(0, Math.round(d.stepsCount)) : undefined,
            filesModified: (typeof d.filesModified === "number" && isFinite(d.filesModified)) ? Math.max(0, Math.round(d.filesModified)) : undefined,
            durationSec: (typeof d.durationSec === "number" && isFinite(d.durationSec)) ? Math.max(0, Math.round(d.durationSec)) : undefined,
            attachments: Array.isArray(d.attachments)
              ? d.attachments.slice(0, 12).map((at) => ({
                  kind: String(at.kind || "file").slice(0, 16),
                  name: String(at.name || "файл").slice(0, 160),
                  sizeText: String(at.sizeText || "").slice(0, 32)
                }))
              : [],
            actions: Array.isArray(d.actions)
              ? d.actions.slice(0, 40).map((a) => ({
                  type: String(a.type || "").slice(0, 40),
                  icon: a.icon ? String(a.icon).slice(0, 32) : undefined,
                  ico: String(a.ico || "⚙️").slice(0, 8),
                  lbl: String(a.lbl || "").slice(0, 260),
                  status: String(a.status || "").slice(0, 120),
                  state: String(a.state || "ok").slice(0, 16),
                  path: String(a.path || "").slice(0, 400),
                  out: String(a.out || "").slice(0, 4000),
                  code: String(a.code || "").slice(0, 65536),
                  lang: String(a.lang || "").slice(0, 24),
                  undoId: a.undoId ? String(a.undoId).slice(0, 64) : undefined,
                  diffStats: (a.diffStats && typeof a.diffStats === "object")
                    ? { added: Number(a.diffStats.added) || 0, removed: Number(a.diffStats.removed) || 0 }
                    : undefined,
                  diffLines: Array.isArray(a.diffLines)
                    ? a.diffLines.slice(0, 34).map((dl) => ({
                        t: String((dl && dl.t) || " ").slice(0, 2),
                        s: String((dl && dl.s) || "").slice(0, 200)
                      }))
                    : undefined
                }))
              : []
          }))
        : [],
      logEntries: Array.isArray(t.logEntries) ? t.logEntries.slice(-120) : [],
      spendHistory: Array.isArray(t.spendHistory)
        ? t.spendHistory.slice(-80).map((e) => ({
            streamId: String((e && e.streamId) || "").slice(0, 80),
            label: String((e && e.label) || "").slice(0, 60),
            cost: (e && typeof e.cost === "number" && isFinite(e.cost)) ? Math.max(0, e.cost) : 0,
            note: String((e && e.note) || "").slice(0, 40)
          }))
        : []
      };
    });

    const out = JSON.stringify({
      version: 1,
      savedAt: new Date().toISOString(),
      activeTabId: payload.activeTabId || null,
      tabs: cleanTabs
    });

    pendingChatsPath = file;
    pendingChatsJson = out;
    if (chatsWriteInFlight) {
      chatsWriteQueued = true;
    } else {
      chatsWriteInFlight = true;
      (async () => {
        while (pendingChatsJson && pendingChatsPath) {
          const data = pendingChatsJson;
          const dest = pendingChatsPath;
          pendingChatsJson = "";
          chatsWriteQueued = false;
          try {
            await fs.promises.mkdir(path.dirname(dest), { recursive: true });
            const tmp = dest + ".tmp";
            try {
              await fs.promises.writeFile(tmp, data, "utf8");
              await fs.promises.rename(tmp, dest);
            } catch (_) {
              await fs.promises.writeFile(dest, data, "utf8");
            }
          } catch (_) {}
          if (!chatsWriteQueued && !pendingChatsJson) break;
        }
        chatsWriteInFlight = false;
      })();
    }
    return { ok: true, count: cleanTabs.length, filePath: file };
  } catch (err) {
    return { ok: false, error: (err && err.message) || "Не удалось сохранить чаты" };
  }
}

function redactSecrets(text) {
  return String(text || "")
    .replace(/\b(sk-[A-Za-z0-9_-]{8,})\b/g, "sk-***REDACTED***")
    .replace(/\b(AIza[A-Za-z0-9_-]{12,})\b/g, "AIza***REDACTED***")
    .replace(/\b(AQ\.[A-Za-z0-9._-]{12,})\b/g, "AQ.***REDACTED***")
    .replace(/\b(github_pat_[A-Za-z0-9_]{16,})\b/g, "github_pat_***REDACTED***")
    .replace(/\b(ghp_[A-Za-z0-9]{16,})\b/g, "ghp_***REDACTED***")
    .replace(/(Bearer\s+)[A-Za-z0-9._-]{10,}/gi, "$1***REDACTED***");
}

function formatLogTimestamp(d = new Date()) {
  const pad = (n) => String(n).padStart(2, "0");
  const datePart = `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  const timePart = `${pad(d.getHours())}-${pad(d.getMinutes())}-${pad(d.getSeconds())}`;
  return { datePart, timePart, iso: d.toISOString() };
}

const recentLogFiles = new Map(); // key ("desktop"|"browser") -> { filePath, at }
const diagnosticBreadcrumbs = []; // кольцевой буфер последних 20 событий (только в памяти, пишется в лог при ошибке)

function addBreadcrumb(event, detail = "") {
  try {
    const d = new Date();
    const pad = (n) => String(n).padStart(2, "0");
    const t = `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
    diagnosticBreadcrumbs.push(`[${t}] ${event}${detail ? `: ${redactSecrets(String(detail)).slice(0, 120)}` : ""}`);
    while (diagnosticBreadcrumbs.length > 20) diagnosticBreadcrumbs.shift();
  } catch (_) {}
}

function collectDiagnosticSnapshot() {
  try {
    const memMb = Math.round((process.memoryUsage().rss || 0) / (1024 * 1024));
    const now = Date.now();
    const connectedBrowsers = [];
    for (const [bid, p] of extPingsByBrowser.entries()) {
      if (p && now - p.at < 30000) {
        connectedBrowsers.push(`${bid}@v${p.version || "?"}`);
      }
    }
    return {
      os: `${os.platform()} ${os.release()} (${os.arch()})`,
      electron: process.versions.electron || "",
      node: process.versions.node || "",
      appVersion: app.getVersion(),
      packaged: app.isPackaged,
      uptimeSec: Math.round(process.uptime()),
      ramMb: memMb,
      openWindows: BrowserWindow.getAllWindows().length,
      activeStreams: activeStreams.size,
      bridgeAlive: Boolean(extBridgeServer),
      connectedBrowsers,
      audioMonitorAlive: Boolean(audioMonitorProc && !audioMonitorProc.killed),
      ambient: { enabled: appConfig.ambient.enabled, preset: appConfig.ambient.preset, ducked: ambientDucked },
      balanceRub: routerBalanceCache.value,
      recentEvents: diagnosticBreadcrumbs.slice(-15)
    };
  } catch (_) {
    return null;
  }
}

function writeErrorLog({ source = "desktop", version = "", context = "", message = "", stack = "", extra = null, timestamp = null } = {}) {
  try {
    const dir = getLogsDir();
    fs.mkdirSync(dir, { recursive: true });

    const normSource = source === "browser" ? "browser" : "desktop";
    const safeVer = String(version || (normSource === "desktop" ? app.getVersion() : "unknown"))
      .replace(/^v/i, "")
      .replace(/[^0-9A-Za-z._-]/g, "");
    const d = timestamp ? new Date(timestamp) : new Date();
    const validDate = isNaN(d.getTime()) ? new Date() : d;
    const ts = formatLogTimestamp(validDate);

    // Если за последние 8 секунд уже создали лог этого источника — дописываем в него, чтобы не плодить десятки файлов за секунду
    const prev = recentLogFiles.get(normSource);
    let filePath = "";
    let isNewFile = false;
    if (prev && Date.now() - prev.at < 8000 && fs.existsSync(prev.filePath)) {
      filePath = prev.filePath;
    } else {
      const baseName = `${ts.datePart}_${ts.timePart}_v${safeVer || "0"}_${normSource}`;
      filePath = path.join(dir, `${baseName}.log`);
      let suffix = 2;
      while (fs.existsSync(filePath) && suffix < 50) {
        filePath = path.join(dir, `${baseName}_${suffix}.log`);
        suffix += 1;
      }
      recentLogFiles.set(normSource, { filePath, at: Date.now() });
      isNewFile = true;
    }

    const lines = [
      `[${ts.iso}] [${normSource.toUpperCase()} v${safeVer || "?"}]${context ? ` [${context}]` : ""}`,
      `Message: ${redactSecrets(message || "Unknown error")}`
    ];
    if (stack) lines.push(`Stack:\n${redactSecrets(stack)}`);
    if (extra && typeof extra === "object") {
      try {
        lines.push(`Extra: ${redactSecrets(JSON.stringify(extra, null, 2))}`);
      } catch (_) {}
    }
    if (isNewFile) {
      const snap = collectDiagnosticSnapshot();
      if (snap) {
        lines.push(`Diagnostics: ${redactSecrets(JSON.stringify(snap, null, 2))}`);
      }
    }
    lines.push("------------------------------------------------------------\n");

    fs.appendFileSync(filePath, lines.join("\n"), "utf8");

    // Мягкая асинхронная очистка старых логов, если накопилось больше 120 файлов
    if (!appendAppLog._pruneInFlight) {
      appendAppLog._pruneInFlight = true;
      const logPruneInFlight = true;
      void logPruneInFlight;
      fs.promises.readdir(dir)
        .then(async (entries) => {
          const all = entries.filter((f) => f.endsWith(".log")).sort();
          if (all.length > 120) {
            for (const old of all.slice(0, all.length - 120)) {
              await fs.promises.unlink(path.join(dir, old)).catch(() => {});
            }
          }
        })
        .catch(() => {})
        .finally(() => { appendAppLog._pruneInFlight = false; });
    }

    // Авто-отправка технического лога ошибки разработчику (только в сборке тестера)
    if (!IS_DEV_LOG_RECEIVER && appConfig.autoSendErrorLogs !== false) {
      scheduleRemoteLogUpload(filePath);
    }

    return filePath;
  } catch (_) {
    return "";
  }
}

// ==================== ТЕЛЕМЕТРИЯ ЛОГОВ (ТЕСТЕР -> GITHUB -> РАБОЧИЙ СТОЛ РАЗРАБОТЧИКА) ====================
const pendingUploadTimers = new Map();
let flushingRemoteLogs = false;
let pullingTesterLogs = false;

function getTesterMachineTag() {
  // Анонимный случайный идентификатор установки (НЕ содержит имя пользователя Windows или имя ПК)
  try {
    return `user_${crypto.randomBytes(5).toString("hex")}`;
  } catch (_) {
    return `user_${Math.random().toString(16).slice(2, 12)}`;
  }
}

function getPendingLogsQueuePath() {
  const base = process.env.LOCALAPPDATA || app.getPath("userData");
  return path.join(base, "DeepSeekAssistant", "pending-remote-logs.json");
}

function getSyncedTesterLogsPath() {
  const base = process.env.LOCALAPPDATA || app.getPath("userData");
  return path.join(base, "DeepSeekAssistant", "synced-tester-logs.json");
}

function getDeveloperTesterLogsDir() {
  return path.join(app.getPath("desktop"), "Tester-Logs");
}

function readPendingLogsQueue() {
  try {
    const p = getPendingLogsQueuePath();
    if (!fs.existsSync(p)) return [];
    const arr = JSON.parse(fs.readFileSync(p, "utf8"));
    return Array.isArray(arr) ? arr.filter((x) => typeof x === "string") : [];
  } catch (_) {
    return [];
  }
}

function writePendingLogsQueue(arr) {
  try {
    const p = getPendingLogsQueuePath();
    const payload = JSON.stringify([...new Set(arr)].slice(-40), null, 2);
    fs.promises.mkdir(path.dirname(p), { recursive: true })
      .then(() => fs.promises.writeFile(p, payload, "utf8"))
      .catch(() => {});
  } catch (_) {}
}

async function uploadLogFileToGitHub(filePath, kind = "error") {
  try {
    if (!filePath || !fs.existsSync(filePath)) return false;

    let raw = fs.readFileSync(filePath, "utf8");
    if (!raw || !raw.trim()) return false;
    raw = redactSecrets(raw);

    const baseName = path.basename(filePath).replace(/[^a-zA-Z0-9._-]/g, "_");
    const machineTag = getStableTesterId();

    const relayUrl = !IS_DEV_LOG_RECEIVER ? getRelayApiUrl() : "";
    if (relayUrl) {
      let relayContent = raw;
      if (relayContent.length > 62 * 1024) {
        relayContent = relayContent.slice(0, 12 * 1024) + "\n\n... [середина лога сокращена для быстрой отправки] ...\n\n" + relayContent.slice(-48 * 1024);
      }
      const res = await relayFetchJson("/v1/logs", {
        method: "POST",
        body: { testerId: machineTag, fileName: baseName, content: relayContent },
        timeoutMs: 20000
      });
      return Boolean(res && res.ok);
    }

    const token = getGitHubLogsToken();
    if (!token || !GITHUB_LOGS_REPO) return false;
    if (raw.length > 420 * 1024) {
      raw = raw.slice(0, 80 * 1024) + "\n\n... [обрезано для передачи] ...\n\n" + raw.slice(-320 * 1024);
    }

    const remotePath = `logs/${machineTag}/${baseName}`;
    const apiUrl = `https://api.github.com/repos/${GITHUB_LOGS_REPO}/contents/${remotePath.split("/").map(encodeURIComponent).join("/")}`;
    const headers = {
      "User-Agent": `VektorAI/${app.getVersion()}`,
      "Accept": "application/vnd.github+json",
      "Authorization": `Bearer ${token}`,
      "Content-Type": "application/json"
    };

    // Проверяем, есть ли уже такой файл (чтобы обновить дописанный лог по sha)
    let existingSha = "";
    try {
      const ctrl1 = new AbortController();
      const t1 = setTimeout(() => ctrl1.abort(), 5000);
      const rGet = await fetch(apiUrl, { headers, signal: ctrl1.signal });
      clearTimeout(t1);
      if (rGet.ok) {
        const jGet = await rGet.json().catch(() => null);
        if (jGet && jGet.sha) existingSha = jGet.sha;
      }
    } catch (_) {}

    const body = {
      message: `${kind === "chat" ? "chat" : (kind === "copilot" ? "copilot" : "error")} log: ${machineTag}/${baseName} (v${app.getVersion()})`,
      content: Buffer.from(raw, "utf8").toString("base64")
    };
    if (existingSha) body.sha = existingSha;

    const ctrl2 = new AbortController();
    const t2 = setTimeout(() => ctrl2.abort(), 12000);
    const rPut = await fetch(apiUrl, {
      method: "PUT",
      headers,
      body: JSON.stringify(body),
      signal: ctrl2.signal
    });
    clearTimeout(t2);
    return rPut.ok;
  } catch (_) {
    return false;
  }
}

function scheduleRemoteLogUpload(filePath) {
  if (!filePath || IS_DEV_LOG_RECEIVER || appConfig.autoSendErrorLogs === false) return;
  try {
    const q = readPendingLogsQueue();
    if (!q.includes(filePath)) {
      q.push(filePath);
      writePendingLogsQueue(q);
    }
    const prevT = pendingUploadTimers.get(filePath);
    if (prevT) clearTimeout(prevT);
    const timer = setTimeout(async () => {
      pendingUploadTimers.delete(filePath);
      const ok = await uploadLogFileToGitHub(filePath, "error");
      if (ok) {
        writePendingLogsQueue(readPendingLogsQueue().filter((x) => x !== filePath));
      }
    }, 4500);
    pendingUploadTimers.set(filePath, timer);
  } catch (_) {}
}

async function rotateLogsDirAsync(keepCount = 40) {
  try {
    const dir = getLogsDir();
    let entries;
    try {
      entries = await fs.promises.readdir(dir, { withFileTypes: true });
    } catch (_) {
      return { ok: false, removed: 0 };
    }
    const pendingSet = new Set(
      readPendingLogsQueue().map((fp) => path.resolve(String(fp)).toLowerCase())
    );
    const files = [];
    for (const ent of entries) {
      if (!ent || !ent.isFile()) continue;
      const fullPath = path.join(dir, ent.name);
      try {
        const st = await fs.promises.stat(fullPath);
        files.push({ fullPath, mtimeMs: st.mtimeMs || 0 });
      } catch (_) {}
    }
    if (files.length <= keepCount) return { ok: true, total: files.length, removed: 0 };
    files.sort((a, b) => b.mtimeMs - a.mtimeMs);
    let removed = 0;
    for (const f of files.slice(keepCount)) {
      if (pendingSet.has(path.resolve(f.fullPath).toLowerCase())) continue;
      try {
        await fs.promises.unlink(f.fullPath);
        removed += 1;
      } catch (_) {}
    }
    return { ok: true, total: files.length, removed };
  } catch (_) {
    return { ok: false, removed: 0 };
  }
}

async function flushPendingRemoteLogs() {
  if (flushingRemoteLogs || IS_DEV_LOG_RECEIVER || appConfig.autoSendErrorLogs === false) return;
  const queue = readPendingLogsQueue();
  if (!queue.length) return;
  flushingRemoteLogs = true;
  try {
    const remaining = [];
    for (const fp of queue) {
      if (!fs.existsSync(fp)) continue;
      const ok = await uploadLogFileToGitHub(fp, "error");
      if (!ok) remaining.push(fp);
    }
    writePendingLogsQueue(remaining);
  } finally {
    flushingRemoteLogs = false;
  }
}

async function pullTesterLogsToDesktop(manual = false) {
  if (!IS_DEV_LOG_RECEIVER || pullingTesterLogs) return { ok: false, count: 0 };
  const token = getGitHubLogsToken();
  if (!token || !GITHUB_LOGS_REPO) return { ok: false, count: 0 };
  pullingTesterLogs = true;
  try {
    const headers = {
      "User-Agent": `VektorAI/${app.getVersion()}`,
      "Accept": "application/vnd.github+json",
      "Authorization": `Bearer ${token}`
    };
    const ctrl = new AbortController();
    const tm = setTimeout(() => ctrl.abort(), 9000);
    const rTree = await fetch(`https://api.github.com/repos/${GITHUB_LOGS_REPO}/git/trees/main?recursive=1&t=${Date.now()}`, {
      headers,
      signal: ctrl.signal
    });
    clearTimeout(tm);
    if (!rTree.ok) return { ok: false, count: 0 };
    const treeData = await rTree.json().catch(() => null);
    const blobs = (treeData && Array.isArray(treeData.tree) ? treeData.tree : [])
      .filter((it) => it && it.type === "blob" && String(it.path || "").startsWith("logs/") && String(it.path || "").endsWith(".log"));

    const statePath = getSyncedTesterLogsPath();
    let synced = {};
    try {
      if (fs.existsSync(statePath)) synced = JSON.parse(fs.readFileSync(statePath, "utf8")) || {};
    } catch (_) { synced = {}; }

    const toFetch = blobs.filter((b) => synced[b.path] !== b.sha);
    if (!toFetch.length) {
      if (manual && tray && typeof tray.displayBalloon === "function") {
        tray.displayBalloon({
          iconType: "info",
          title: "Логи тестера",
          content: "Новых логов от тестера пока нет."
        });
      }
      return { ok: true, count: 0 };
    }

    const destDir = getDeveloperTesterLogsDir();
    fs.mkdirSync(destDir, { recursive: true });
    let downloaded = 0;
    let lastFileName = "";

    for (const item of toFetch) {
      try {
        const c2 = new AbortController();
        const t2 = setTimeout(() => c2.abort(), 12000);
        const rBlob = await fetch(`https://api.github.com/repos/${GITHUB_LOGS_REPO}/git/blobs/${item.sha}`, {
          headers,
          signal: c2.signal
        });
        clearTimeout(t2);
        if (!rBlob.ok) continue;
        const blobJson = await rBlob.json().catch(() => null);
        if (!blobJson || !blobJson.content) continue;
        const decoded = Buffer.from(String(blobJson.content).replace(/\s+/g, ""), "base64").toString("utf8");

        const parts = item.path.split("/");
        const machine = parts.length >= 3 ? parts[1].replace(/[^a-zA-Z0-9_-]/g, "_") : "";
        const origName = parts[parts.length - 1].replace(/[^a-zA-Z0-9._-]/g, "_");
        const localName = machine ? `${machine}__${origName}` : origName;
        fs.writeFileSync(path.join(destDir, localName), decoded, "utf8");
        synced[item.path] = item.sha;
        downloaded += 1;
        lastFileName = localName;
      } catch (_) {}
    }

    if (downloaded > 0) {
      try {
        fs.mkdirSync(path.dirname(statePath), { recursive: true });
        fs.writeFileSync(statePath, JSON.stringify(synced, null, 2), "utf8");
      } catch (_) {}
  if (tray && typeof tray.displayBalloon === "function") {
        tray.displayBalloon({
          iconType: "warning",
          title: `📥 Прилетел лог от тестера (${downloaded})`,
          content: `Сохранено на Рабочий стол → Tester-Logs\\${lastFileName}`
        });
      }
    }
    return { ok: true, count: downloaded, dir: destDir };
  } catch (_) {
    return { ok: false, count: 0 };
  } finally {
    pullingTesterLogs = false;
  }
}

// ==================== МЕНЕДЖЕР ВЕРСИЙ ТЕСТЕРОВ И ПРЯМОЙ ЧАТ (helpers/tester-manager.js) ====================
const {
  getStableTesterId,
  relayFetchJson,
  ghReadJsonFile,
  ghWriteJsonFile,
  ghReadBinaryFile,
  deleteTesterFromRemote,
  pushTesterHeartbeat,
  setTesterChatStatus,
  appendChatMessage,
  fetchAllTestersOverview,
  loadTesterChatState,
  pollDevChatForTester,
  openTesterManagerWindow,
  openDevChatWindow,
  getTesterManagerWin,
  getDevUnreadCountTotal,
  getTesterUnreadCount,
  clearTesterUnreadCount
} = createTesterManager({
  appDir: __dirname,
  GITHUB_LOGS_REPO,
  GITHUB_RELEASES_REPO,
  IS_DEV_LOG_RECEIVER,
  getAppConfig: () => appConfig,
  getTray: () => tray,
  getExtPingsByBrowser: () => extPingsByBrowser,
  setLastWorkingRelay: (u, at) => { lastWorkingRelayUrl = u; lastWorkingRelayAt = at; },
  compareSemver: (a, b) => compareSemver(a, b),
  getAssetPath,
  getGitHubLogsToken,
  getRelayApiUrl,
  getRelayApiUrls,
  getTesterMachineTag,
  redactSecrets,
  saveConfig,
  stripNativeWindowFrame,
  bringWindowAboveEverything,
  updateTrayMenu
});

// ==================== МОНИТОРИНГ ЦЕН ROUTERAI (helpers/price-monitor.js) ====================
const {
  getPrimaryMonitoredModelId,
  syncPriceMonitorOnModelChange,
  getTrackedPriceModels,
  loadDevPriceMonitorState,
  saveDevPriceMonitorState,
  pushDevPriceEvent,
  getDevPricePayload,
  notifyPriceMonitorWindow,
  checkRouterAiPrices,
  openPriceMonitorWindow
} = createPriceMonitor({
  appDir: __dirname,
  DEFAULT_DEEPSEEK_MODEL,
  IS_DEV_LOG_RECEIVER,
  getAppConfig: () => appConfig,
  getTray: () => tray,
  getFavoriteModelsList,
  getAssetPath,
  stripNativeWindowFrame,
  bringWindowAboveEverything,
  updateTrayMenu
});

// ==================== АВТО-ОБНОВЛЕНИЕ ИЗ GITHUB RELEASES (helpers/app-updater.js) ====================
const {
  compareSemver,
  openUpdateWindow,
  sameMajorMinor,
  checkForAppUpdates,
  downloadAndInstallAppUpdate,
  openLogsFolder,
  getLatestAvailableUpdate,
  getLastDownloadedUpdatePath
} = createAppUpdater({
  appDir: __dirname,
  GITHUB_RELEASES_REPO,
  IS_DEV_LOG_RECEIVER,
  RU_MIRROR_BASE_URL,
  getAppConfig: () => appConfig,
  getTray: () => tray,
  bumpExtReloadNonce: () => ++extReloadNonce,
  dispatchBridgeCommand: (...a) => dispatchBridgeCommand(...a),
  getInstalledExtensionDir: () => getInstalledExtensionDir(),
  readExtMeta: (d) => readExtMeta(d),
  addBreadcrumb,
  flushPendingDiskWritesSync,
  getAssetPath,
  getLogsDir,
  getRealExePath,
  saveConfigSync,
  stripNativeWindowFrame,
  bringWindowAboveEverything,
  updateTrayMenu,
  writeErrorLog
});

process.on("uncaughtException", (err) => {
  writeErrorLog({
    source: "desktop",
    context: "uncaughtException",
    message: err && err.message ? err.message : String(err),
    stack: err && err.stack ? err.stack : ""
  });
});

process.on("unhandledRejection", (reason) => {
  const err = reason instanceof Error ? reason : null;
  writeErrorLog({
    source: "desktop",
    context: "unhandledRejection",
    message: err ? err.message : String(reason),
    stack: err && err.stack ? err.stack : ""
  });
});

// ==================== СОСТОЯНИЕ ОКОН И ТРЕЯ ====================
let tray = null;
let trayMenuWin = null;
let trayMenuShownAt = 0;
let ambientWin = null;
let ambientReady = false;
let dockWin = null;
let captureWin = null;
let toolbarWin = null;
let undoWin = null;
let agentWin = null;
let f8ChooserWin = null;
let f8TargetBrowserHwnd = "";
let f8TargetBrowserProcess = "";
let captureTargetBrowserId = "";
let captureDisplayScale = 1;
let extInstallerWin = null;
let balanceHistoryWin = null;
let onboardingWin = null;
let modelsCatalogWin = null;
let ollamaLibraryWin = null;
let settingsWin = null;
let alreadyRunningWin = null;
let pendingRestartExe = "";
let extBridgeServer = null;
let extReloadNonce = 0;
let lastExtPing = { version: "", buildId: "", browserId: "", extId: "", at: 0 };
const extPingsByBrowser = new Map(); // browserId -> { version, buildId, extId, at }
const pendingUninstalls = new Map(); // browserId -> { extId, expiresAt }
let isQuitting = false;

// Карты открытых и скрытых (для «Вернуть») окон-карточек
const cardMeta = new Map(); // winId -> { win, type, query, linkedGalleryId, linkedExplainId, stashed, destroyed, undoTimer }
const activeStreams = new Map(); // streamId -> AbortController

// Системный аудио-монитор Windows (WASAPI)
let audioMonitorProc = null;
let systemAudioPlaying = false;
let ambientResumeTimer = null;
let ambientDucked = false;

// Баланс RouterAI и постоянная история трат и пополнений
let routerBalanceCache = { value: null, updatedAt: 0 };
let balanceHistoryData = { lastKnownBalance: null, entries: [] };
let balanceHistoryLoaded = false;
let balanceSaveTimer = null;
let balanceWriteInFlight = false;
let balanceWriteQueued = false;
let balanceDirty = false;

function getBalanceHistoryPath() {
  const base = process.env.LOCALAPPDATA || app.getPath("userData");
  return path.join(base, "DeepSeekAssistant", "balance-history.json");
}

function loadBalanceHistory() {
  if (balanceHistoryLoaded) return balanceHistoryData;
  balanceHistoryLoaded = true;
  try {
    const fp = getBalanceHistoryPath();
    if (fs.existsSync(fp)) {
      const parsed = JSON.parse(fs.readFileSync(fp, "utf8"));
      if (parsed && typeof parsed === "object") {
        balanceHistoryData = {
          lastKnownBalance: typeof parsed.lastKnownBalance === "number" ? parsed.lastKnownBalance : null,
          entries: Array.isArray(parsed.entries) ? parsed.entries : []
        };
      }
    }
  } catch (_) {}
  return balanceHistoryData;
}

function serializeBalanceHistoryCompact() {
  if (balanceHistoryData.entries.length > 5000) {
    balanceHistoryData.entries = balanceHistoryData.entries.slice(-5000);
  }
  return JSON.stringify(balanceHistoryData);
}

function flushBalanceHistoryAsync() {
  if (balanceWriteInFlight) {
    balanceWriteQueued = true;
    return;
  }
  if (!balanceDirty && !balanceWriteQueued) return;
  balanceWriteInFlight = true;
  (async () => {
    while (balanceDirty || balanceWriteQueued) {
      balanceDirty = false;
      balanceWriteQueued = false;
      try {
        const fp = getBalanceHistoryPath();
        const data = serializeBalanceHistoryCompact();
        await fs.promises.mkdir(path.dirname(fp), { recursive: true });
        const tmp = fp + ".tmp";
        try {
          await fs.promises.writeFile(tmp, data, "utf8");
          await fs.promises.rename(tmp, fp);
        } catch (_) {
          await fs.promises.writeFile(fp, data, "utf8");
        }
      } catch (_) {}
    }
    balanceWriteInFlight = false;
  })();
}

function flushBalanceHistorySync() {
  if (balanceSaveTimer) {
    clearTimeout(balanceSaveTimer);
    balanceSaveTimer = null;
  }
  if (!balanceDirty && !balanceWriteQueued) return;
  balanceDirty = false;
  balanceWriteQueued = false;
  try {
    const fp = getBalanceHistoryPath();
    const data = serializeBalanceHistoryCompact();
    fs.mkdirSync(path.dirname(fp), { recursive: true });
    const tmp = fp + ".tmp";
    try {
      fs.writeFileSync(tmp, data, "utf8");
      fs.renameSync(tmp, fp);
    } catch (_) {
      fs.writeFileSync(fp, data, "utf8");
    }
  } catch (_) {}
}

function saveBalanceHistory() {
  if (balanceHistoryData.entries.length > 5000) {
    balanceHistoryData.entries = balanceHistoryData.entries.slice(-5000);
  }
  balanceDirty = true;
  if (balanceSaveTimer) clearTimeout(balanceSaveTimer);
  balanceSaveTimer = setTimeout(() => {
    balanceSaveTimer = null;
    flushBalanceHistoryAsync();
  }, 800);
}

function friendlyModelName(rawModel) {
  const m = String(rawModel || "").toLowerCase();
  if (m.includes("deepseek-v4.1") || m.includes("deepseek")) return "DeepSeek V4.1";
  if (m.includes("gemini-4-neon")) return "Gemini 4 Neon";
  if (m.includes("gemini-3.8-flash")) return "Gemini 3.8 Flash";
  if (m.includes("gemini-flash")) return "Gemini Flash";
  return String(rawModel || "RouterAI").replace(/^routerai:/i, "");
}

function addBalanceHistoryEntry(entry) {
  loadBalanceHistory();
  const amt = Number(entry && entry.amount);
  if (!isFinite(amt) || amt <= 0.00005) return null;

  const rec = {
    id: `tx_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
    timestamp: entry.timestamp || new Date().toISOString(),
    type: entry.type === "topup" ? "topup" : "spend",
    amount: Math.round(amt * 10000) / 10000,
    balanceAfter: typeof entry.balanceAfter === "number" && isFinite(entry.balanceAfter)
      ? Math.round(entry.balanceAfter * 10000) / 10000
      : routerBalanceCache.value,
    source: entry.source === "browser" ? "browser" : "desktop",
    feature: entry.type === "topup" ? "topup" : usageAnalytics.classifyUsageFeature(entry),
    action: String(entry.action || (entry.type === "topup" ? "Пополнение баланса" : "Запрос к ИИ")).slice(0, 90),
    model: String(entry.model || "").slice(0, 50),
    detail: String(entry.detail || "").replace(/\s+/g, " ").trim().slice(0, 140)
  };

  balanceHistoryData.entries.push(rec);
  if (typeof rec.balanceAfter === "number") {
    balanceHistoryData.lastKnownBalance = rec.balanceAfter;
  }
  saveBalanceHistory();

  if (balanceHistoryWin && !balanceHistoryWin.isDestroyed()) {
    try {
      balanceHistoryWin.webContents.send("balance-history-updated", {
        balance: routerBalanceCache.value,
        entries: balanceHistoryData.entries
      });
    } catch (_) {}
  }
  return rec;
}

function describeDesktopSpend(mode, messages) {
  const userMsgs = Array.isArray(messages) ? messages.filter((m) => m && m.role === "user") : [];
  const lastUser = userMsgs.length ? userMsgs[userMsgs.length - 1] : null;
  const rawDetail = lastUser ? String(lastUser.text || lastUser.content || "") : "";
  const isFollowUp = userMsgs.length > 1;
  const cleanDetail = rawDetail
    .replace(/^Объясни простыми словами, что показано или написано на этом фрагменте экрана\.?/i, "")
    .replace(/^Распознай и переведи весь текст с этого изображения\.?/i, "")
    .replace(/^Извлеки все URL-ссылки, домены или содержимое QR-кода с этого изображения\.?/i, "")
    .replace(/\s+/g, " ")
    .trim();

  if (mode === "ocr_explain") {
    return { action: isFollowUp ? "Уточнение (F2 экран)" : "Объяснение с экрана (F2)", detail: cleanDetail || "Фрагмент экрана" };
  }
  if (mode === "ocr_ask") {
    return { action: isFollowUp ? "Уточнение по области (F2)" : "Вопрос по области (F2)", detail: cleanDetail || "Вопрос по скриншоту" };
  }
  if (mode === "ocr_translate") {
    return { action: isFollowUp ? "Уточнение перевода (F2)" : "Перевод с экрана (F2)", detail: cleanDetail || "Скриншот области" };
  }
  if (mode === "ocr_link") {
    return { action: "Поиск ссылки / QR (F2)", detail: cleanDetail || "Скриншот ссылки / QR" };
  }
  if (mode === "agent") {
    return { action: "Чат-агент (F8)", detail: cleanDetail || "Скриншот экрана" };
  }
  return { action: isFollowUp ? "Уточнение по тексту" : "Объяснение текста", detail: cleanDetail || "Выделенный фрагмент" };
}

let lastBalanceGatewayId = "routerai";

function getActiveRuGatewayCreds() {
  return ruGateways.resolveGatewayCredentials(appConfig, DEFAULT_DEEPSEEK_KEY, DEFAULT_DEEPSEEK_URL);
}

async function fetchRouterBalance(force = false) {
  loadBalanceHistory();
  const creds = getActiveRuGatewayCreds();
  if (lastBalanceGatewayId !== creds.id) {
    routerBalanceCache = { value: null, updatedAt: 0 };
    lastBalanceGatewayId = creds.id;
  }
  const TTL = 60 * 1000;
  if (!force && routerBalanceCache.value !== null && Date.now() - routerBalanceCache.updatedAt < TTL) {
    return { success: true, balance: routerBalanceCache.value, gatewayId: creds.id, gatewayName: creds.meta.name };
  }
  if (!creds.apiKey) return { success: false, gatewayId: creds.id, gatewayName: creds.meta.name };

  try {
    const res = await ruGateways.fetchGatewayBalance(creds.id, creds.apiKey, 8000);
    if (res && res.ok && typeof res.balance === "number" && Number.isFinite(res.balance)) {
      const credits = res.balance;
      const prev = routerBalanceCache.value;
      const prevPersisted = balanceHistoryData.lastKnownBalance;
      const prevPersistedGw = balanceHistoryData.lastBalanceGatewayId || "routerai";
      routerBalanceCache = { value: credits, updatedAt: Date.now() };

      // Автоматически фиксируем пополнение, только если шлюз не менялся!
      if (prevPersistedGw === creds.id && typeof prevPersisted === "number" && credits - prevPersisted >= 0.005) {
        addBalanceHistoryEntry({
          type: "topup",
          amount: credits - prevPersisted,
          balanceAfter: credits,
          source: "desktop",
          action: `Пополнение баланса ${creds.meta.name}`,
          model: creds.meta.name,
          detail: `Было ${prevPersisted.toFixed(2)} ₽ → стало ${credits.toFixed(2)} ₽`
        });
      } else if (balanceHistoryData.lastKnownBalance !== credits || balanceHistoryData.lastBalanceGatewayId !== creds.id) {
        balanceHistoryData.lastKnownBalance = credits;
        balanceHistoryData.lastBalanceGatewayId = creds.id;
        saveBalanceHistory();
      }

      broadcastToAllWindows("balance-updated", { balance: credits, prev, gatewayId: creds.id, gatewayName: creds.meta.name });
      return { success: true, balance: credits, gatewayId: creds.id, gatewayName: creds.meta.name };
    }
  } catch (_) {}

  return routerBalanceCache.value !== null
    ? { success: true, balance: routerBalanceCache.value, gatewayId: creds.id, gatewayName: creds.meta.name }
    : { success: false, gatewayId: creds.id, gatewayName: creds.meta.name };
}

function broadcastToAllWindows(channel, data) {
  BrowserWindow.getAllWindows().forEach((w) => {
    if (w && !w.isDestroyed()) {
      try { w.webContents.send(channel, data); } catch (_) {}
    }
  });
}

// ==================== ФОНОВАЯ МУЗЫКА И СИСТЕМНАЯ ТИШИНА WINDOWS ====================
function getPublicAmbientState() {
  return {
    ...appConfig.ambient,
    ducked: ambientDucked
  };
}

function createAmbientEngineWindow() {
  if (ambientWin && !ambientWin.isDestroyed()) return;
  ambientWin = new BrowserWindow({
    width: 10,
    height: 10,
    show: false,
    skipTaskbar: true,
    webPreferences: {
      preload: path.join(__dirname, "preload.js"),
      contextIsolation: true,
      nodeIntegration: false,
      backgroundThrottling: false
    }
  });
  ambientWin.loadFile(path.join(__dirname, "ui", "ambient.html"));
  ambientWin.on("closed", () => {
    ambientWin = null;
    ambientReady = false;
  });
}

function sendAmbientCommand(opts = false) {
  if (!ambientWin || ambientWin.isDestroyed() || !ambientReady) return;
  const o = typeof opts === "object" && opts !== null ? opts : { fastFade: Boolean(opts) };
  try {
    ambientWin.webContents.send("ambient-command", {
      playing: appConfig.ambient.enabled,
      ducked: appConfig.ambient.autoDuck ? ambientDucked : false,
      volume: appConfig.ambient.volume,
      preset: appConfig.ambient.preset,
      fastFade: Boolean(o.fastFade),
      fadeSec: typeof o.fadeSec === "number" ? o.fadeSec : undefined
    });
  } catch (_) {}
}

function broadcastAmbientState() {
  const st = getPublicAmbientState();
  broadcastToAllWindows("ambient-state", st);
  updateTrayMenu();
}

let audioMonitorStopping = false;
let audioMonitorRestartTimer = null;

function startSystemAudioMonitor() {
  stopSystemAudioMonitor();
  const exe = getHelperPath("AudioMonitor.exe");
  if (!fs.existsSync(exe)) return;

  // Игнорируем все PID нашего Electron-приложения (main + renderers + audio utility),
  // чтобы собственная фоновая музыка не заглушала саму себя!
  const ownPids = new Set([process.pid]);
  try {
    app.getAppMetrics().forEach((m) => {
      if (m && m.pid) ownPids.add(m.pid);
    });
  } catch (_) {}

  const pidArg = Array.from(ownPids).join(",");
  audioMonitorStopping = false;
  try {
    const proc = spawn(exe, [pidArg], {
      windowsHide: true,
      stdio: ["ignore", "pipe", "ignore"]
    });
    audioMonitorProc = proc;
    let buf = "";
    proc.stdout.on("data", (chunk) => {
      buf += chunk.toString("utf8");
      const lines = buf.split(/\r?\n/);
      buf = lines.pop() || "";
      for (const line of lines) {
        const val = line.trim();
        if (val === "1" || val === "0") {
          handleSystemAudioChange(val === "1");
        }
      }
    });
    proc.on("exit", () => {
      if (audioMonitorProc === proc) audioMonitorProc = null;
      // Если AudioMonitor завершился неожиданно (сбой аудиослужбы Windows, смена наушников и т.п.) — самовосстанавливаемся через 1.5с
      if (!audioMonitorStopping && !isQuitting && appConfig.ambient && appConfig.ambient.enabled && appConfig.ambient.autoDuck) {
        if (audioMonitorRestartTimer) clearTimeout(audioMonitorRestartTimer);
        audioMonitorRestartTimer = setTimeout(() => {
          audioMonitorRestartTimer = null;
          if (!isQuitting && !audioMonitorProc && appConfig.ambient && appConfig.ambient.enabled && appConfig.ambient.autoDuck) {
            startSystemAudioMonitor();
          }
        }, 1500);
      }
    });
  } catch (_) {}
}

function stopSystemAudioMonitor() {
  audioMonitorStopping = true;
  if (audioMonitorRestartTimer) {
    clearTimeout(audioMonitorRestartTimer);
    audioMonitorRestartTimer = null;
  }
  if (audioMonitorProc) {
    try { audioMonitorProc.kill(); } catch (_) {}
    audioMonitorProc = null;
  }
}

// ==================== НАТИВНЫЙ НАБЛЮДАТЕЛЬ ВЫДЕЛЕНИЯ ТЕКСТА В БРАУЗЕРАХ (БЕЗ РАСШИРЕНИЯ) ====================
let browserSelectWatcherProc = null;
let browserSelectWatcherStopping = false;
let browserSelectRestartTimer = null;
let browserSelectBusy = false;
let lastBrowserSelectAt = 0;

function snapshotClipboardSafe() {
  try {
    const formats = clipboard.availableFormats() || [];
    const hasImg = formats.some((f) => /^image\//i.test(f));
    const snap = {
      formats,
      text: clipboard.readText() || "",
      html: formats.includes("text/html") ? (clipboard.readHTML() || "") : "",
      rtf: formats.includes("text/rtf") ? (clipboard.readRTF() || "") : "",
      image: hasImg ? clipboard.readImage() : null
    };
    return snap;
  } catch (_) {
    return null;
  }
}

function restoreClipboardSafe(snap) {
  if (!snap) return;
  try {
    if (snap.image && typeof snap.image.isEmpty === "function" && !snap.image.isEmpty()) {
      clipboard.writeImage(snap.image);
      return;
    }
    const payload = {};
    if (snap.text) payload.text = snap.text;
    if (snap.html) payload.html = snap.html;
    if (snap.rtf) payload.rtf = snap.rtf;
    if (Object.keys(payload).length > 0) {
      clipboard.write(payload);
    } else {
      clipboard.clear();
    }
  } catch (_) {}
}

async function handleBrowserAutoSelect(ev) {
  if (appConfig.browserAutoSelectMenu === false) return;
  if (browserSelectBusy || isQuitting) return;
  if (captureWin && !captureWin.isDestroyed()) return;
  if (toolbarWin && !toolbarWin.isDestroyed()) return;
  const now = Date.now();
  if (now - lastBrowserSelectAt < 280) return;

  browserSelectBusy = true;
  lastBrowserSelectAt = now;
  try {
    await new Promise((r) => setTimeout(r, ev && ev.isDbl ? 60 : 40));
    if (captureWin && !captureWin.isDestroyed()) return;

    const copyExe = getHelperPath("CopyTrigger.exe");
    if (!fs.existsSync(copyExe)) return;

    const prevSnap = snapshotClipboardSafe();
    const copyResult = await new Promise((resolve) => {
      execFile(copyExe, ["--check"], { windowsHide: true, timeout: 600 }, (err, stdout) => {
        if (err) return resolve("UNCHANGED");
        resolve(String(stdout || "").trim().toUpperCase());
      });
    });

    if (!copyResult.includes("CHANGED")) return;

    const selectedText = (clipboard.readText() || "").trim();
    restoreClipboardSafe(prevSnap);

    if (!selectedText || selectedText.length > 25000) return;
    // Если случайно скопировался URL без пробелов > 300 символов (например, data-ссылка), не мешаем
    if (selectedText.startsWith("data:image/")) return;

    const cursor = screen.getCursorScreenPoint();
    openFloatingToolbar({
      mode: "text",
      text: selectedText,
      cursor,
      sourceHwnd: String((ev && ev.hwnd) || "")
    });
  } catch (_) {
  } finally {
    browserSelectBusy = false;
  }
}

function startBrowserSelectWatcher() {
  stopBrowserSelectWatcher();
  if (appConfig.browserAutoSelectMenu === false || isQuitting) return;
  const exe = getHelperPath("BrowserSelectWatcher.exe");
  if (!fs.existsSync(exe)) return;
  browserSelectWatcherStopping = false;
  try {
    const proc = spawn(exe, ["--parent-pid", String(process.pid)], {
      windowsHide: true,
      stdio: ["ignore", "pipe", "ignore"]
    });
    browserSelectWatcherProc = proc;
    let buf = "";
    proc.stdout.on("data", (chunk) => {
      buf += chunk.toString("utf8");
      const lines = buf.split(/\r?\n/);
      buf = lines.pop() || "";
      for (const line of lines) {
        const clean = line.trim();
        if (!clean || !clean.startsWith("{")) continue;
        try {
          const ev = JSON.parse(clean);
          if (ev && ev.type === "dismiss") {
            if (toolbarWin && !toolbarWin.isDestroyed()) {
              closeToolbarWindow();
            }
          } else if (ev && ev.type === "select") {
            handleBrowserAutoSelect(ev);
          }
        } catch (_) {}
      }
    });
    proc.on("exit", () => {
      if (browserSelectWatcherProc === proc) browserSelectWatcherProc = null;
      if (!browserSelectWatcherStopping && !isQuitting && appConfig.browserAutoSelectMenu !== false) {
        if (browserSelectRestartTimer) clearTimeout(browserSelectRestartTimer);
        browserSelectRestartTimer = setTimeout(() => {
          browserSelectRestartTimer = null;
          if (!isQuitting && !browserSelectWatcherProc && appConfig.browserAutoSelectMenu !== false) {
            startBrowserSelectWatcher();
          }
        }, 2000);
      }
    });
    proc.on("error", () => {
      if (browserSelectWatcherProc === proc) browserSelectWatcherProc = null;
    });
  } catch (_) {}
}

function stopBrowserSelectWatcher() {
  browserSelectWatcherStopping = true;
  if (browserSelectRestartTimer) {
    clearTimeout(browserSelectRestartTimer);
    browserSelectRestartTimer = null;
  }
  if (browserSelectWatcherProc) {
    try { browserSelectWatcherProc.kill(); } catch (_) {}
    browserSelectWatcherProc = null;
  }
}

function handleSystemAudioChange(otherPlaying) {
  systemAudioPlaying = otherPlaying;
  if (!appConfig.ambient.autoDuck) return;

  if (otherPlaying) {
    if (ambientResumeTimer) {
      clearTimeout(ambientResumeTimer);
      ambientResumeTimer = null;
    }
    if (!ambientDucked) {
      ambientDucked = true;
      // Быстро, но мягко уступаем звук видео/игре
      sendAmbientCommand({ fadeSec: 0.38 });
      broadcastAmbientState();
    }
  } else {
    if (ambientDucked && !ambientResumeTimer) {
      // Короткая пауза 650мс, чтобы не дёргаться между словами, затем плавное возвращение громкости (2.4с)
      ambientResumeTimer = setTimeout(() => {
        ambientResumeTimer = null;
        if (!systemAudioPlaying) {
          ambientDucked = false;
          sendAmbientCommand({ fadeSec: 2.4 });
          broadcastAmbientState();
        }
      }, 650);
    }
  }
}

// ==================== НЕНАВЯЗЧИВЫЙ МИНИ-ДОК В УГЛУ ЭКРАНА ====================
function createDockWindow() {
  if (dockWin && !dockWin.isDestroyed()) {
    if (appConfig.ambient.showWidget) dockWin.showInactive();
    else dockWin.hide();
    return;
  }

  const display = screen.getPrimaryDisplay();
  const wa = display.workArea;
  const savedDock = (appConfig.dockPosition && typeof appConfig.dockPosition === "object") ? appConfig.dockPosition : null;
  const isRight = Boolean(savedDock && savedDock.dockedRight);
  const w = isRight ? 44 : (appConfig.showPomodoroNotes !== false ? 152 : 84);
  const h = isRight ? (appConfig.showPomodoroNotes !== false ? 150 : 84) : 40;
  let startX = wa.x + 10;
  let startY = wa.y + wa.height - h - 8;
  if (savedDock && typeof savedDock.x === "number" && typeof savedDock.y === "number") {
    const dMatch = screen.getDisplayNearestPoint({ x: Math.round(savedDock.x), y: Math.round(savedDock.y) }).workArea;
    startX = isRight
      ? (dMatch.x + dMatch.width - w - 6)
      : Math.max(dMatch.x + 6, Math.min(Math.round(savedDock.x), dMatch.x + dMatch.width - w - 6));
    startY = Math.max(dMatch.y + 6, Math.min(Math.round(savedDock.y), dMatch.y + dMatch.height - h - 6));
  }

  dockWin = new BrowserWindow({
    width: w,
    height: h,
    minWidth: 24,
    minHeight: 24,
    x: startX,
    y: startY,
    title: "Vektor AI",
    frame: false,
    thickFrame: false,
    transparent: true,
    backgroundColor: "#00000000",
    resizable: true,
    minimizable: false,
    maximizable: false,
    fullscreenable: false,
    movable: false,
    roundedCorners: false,
    autoHideMenuBar: true,
    skipTaskbar: true,
    alwaysOnTop: true,
    focusable: true,
    hasShadow: false,
    show: false,
    webPreferences: {
      preload: path.join(__dirname, "preload.js"),
      contextIsolation: true,
      nodeIntegration: false
    }
  });
  dockWin.setMenu(null);
  dockWin.setAlwaysOnTop(true, "screen-saver", 2);
  stripNativeWindowFrame(dockWin);
  dockWin.loadFile(path.join(__dirname, "ui", "dock.html"));
  dockWin.once("ready-to-show", () => {
    stripNativeWindowFrame(dockWin);
    if (appConfig.ambient.showWidget !== false) {
      setTimeout(() => {
        if (dockWin && !dockWin.isDestroyed()) {
          dockWin.setAlwaysOnTop(true, "screen-saver", 2);
          dockWin.showInactive();
        }
      }, 60);
    }
  });
  dockWin.on("blur", () => {
    if (dockWin && !dockWin.isDestroyed() && dockWin.isVisible()) {
      try { dockWin.setAlwaysOnTop(true, "screen-saver", 2); } catch (_) {}
    }
  });
  dockWin.on("closed", () => { dockWin = null; });
}

// ==================== БЕЗОПАСНЫЙ ИИ-АГЕНТ ДЛЯ ФАЙЛОВ ПК (helpers/agent/pc-agent.js) ====================
const {
  pcAgentUndoMap,
  visionSidecarCache,
  agentProState,
  resolvePcAgentPath,
  isProtectedSystemPath,
  isProtectedUserRootPath,
  formatBytesHuman,
  getAgentProConfigNormalized,
  getShortModelDisplayName,
  getModelCapabilities,
  selectAgentProOrchestratorRoute,
  makeVisionSidecarCacheKey,
  describeImagesWithVisionSidecar,
  isAgentChatCoveredOrHidden,
  positionAgentProHudWindow,
  setAgentProHudInteractive,
  updateAgentProHud,
  hideAgentProHudNow,
  setAgentProGlobalEsc,
  runWinGuiAgent,
  executePcAgentAction
} = createPcAgent({
  appDir: __dirname,
  DEFAULT_DEEPSEEK_KEY,
  DEFAULT_DEEPSEEK_URL,
  activeStreams,
  agentToolsSchema,
  getAppConfig: () => appConfig,
  getAgentWin: () => agentWin,
  getRouterModelsCache: () => routerModelsCache,
  addBreadcrumb,
  bringWindowAboveEverything,
  buildDocxBufferFromMarkdown,
  buildPptxBufferFromMarkdown,
  buildRtfBufferFromMarkdown,
  buildXlsxBufferFromText,
  decodeTextBuffer,
  encodeTextBufferWithMeta,
  encodeUtf16BeBody,
  getHelperPath,
  getV42Tools,
  handleManageAutomationTool: (...args) => automationsRuntime.handleManageAutomationTool(...args),
  getCachedOllamaModelInfo: (tag) => ollamaApiRef.getCachedOllamaModelInfo(tag),
  getResolvedOllamaNumCtx: (tag) => ollamaApiRef.getResolvedOllamaNumCtx(tag)
});

// ==================== ЛОКАЛЬНЫЕ БЫСТРЫЕ СКРИПТЫ (0 ₽ БЕЗ ИИ) И ЭКОНОМИЯ ТОКЕНОВ ====================
let v42ToolsInstance = null;
function getV42Tools() {
  if (!v42ToolsInstance) {
    v42ToolsInstance = require(path.join(__dirname, "helpers", "v42-tools.js"));
  }
  return v42ToolsInstance;
}
let localScriptsEngine = null;
function getLocalScriptsEngine() {
  if (localScriptsEngine) return localScriptsEngine;
  const { createLocalScriptsEngine } = require(path.join(__dirname, "helpers", "local-scripts.js"));
  localScriptsEngine = createLocalScriptsEngine({
    app,
    clipboard,
    shell,
    Notification,
    execFile,
    spawn,
    crypto,
    fs,
    path,
    os,
    executePcAgentAction,
    getConfig: () => appConfig,
    getAutomations: () => automationsRuntime.getAutomationsEngine()
  });
  return localScriptsEngine;
}

const { cancelTtsControllers, registerTtsIpc } = createTtsIpc({
  DEFAULT_DEEPSEEK_KEY,
  ttsEngine,
  getAppConfig: () => appConfig,
  getRouterBalanceCache: () => routerBalanceCache,
  getAmbientWin: () => ambientWin,
  createAmbientEngineWindow: (...a) => createAmbientEngineWindow(...a),
  openTtsPillWindow: (...a) => openTtsPillWindow(...a),
  closeTtsPillWindow: (...a) => closeTtsPillWindow(...a),
  addBalanceHistoryEntry: (...a) => addBalanceHistoryEntry(...a),
  fetchRouterBalance: (...a) => fetchRouterBalance(...a)
});

// ==================== АВТОМАТИЗАЦИИ И ТОСТЫ (helpers/automations-ipc.js) ====================
const automationsRuntime = createAutomationsRuntime({
  appDir: __dirname,
  DEFAULT_DEEPSEEK_KEY,
  getAppConfig: () => appConfig,
  getRouterBalanceCache: () => routerBalanceCache,
  getAmbientWin: () => ambientWin,
  getSettingsWin: () => settingsWin,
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
});
async function tryLocalFastScript(payload = {}) {
  try {
    return await getLocalScriptsEngine().tryLocalFastScript(payload);
  } catch (_) {
    return { handled: false };
  }
}

function compactMessagesForLlm(messages = [], opts = {}) {
  return agentContext.compactCanonicalContext(messages, opts);
}

async function undoPcAgentAction(undoId) {
  const rec = pcAgentUndoMap.get(undoId);
  if (!rec) return { ok: false, error: "Нет данных для отката." };
  pcAgentUndoMap.delete(undoId);
  try {
    if (rec.kind === "write") {
      if (rec.existed && rec.prevBuf !== null) {
        fs.writeFileSync(rec.path, rec.prevBuf);
        return { ok: true, message: `Восстановлен исходный файл: ${path.basename(rec.path)}` };
      }
      if (fs.existsSync(rec.path)) {
        await shell.trashItem(rec.path);
      }
      return { ok: true, message: `Созданный файл отправлен в Корзину: ${path.basename(rec.path)}` };
    }
    if (rec.kind === "mkdir") {
      if (fs.existsSync(rec.path)) {
        await shell.trashItem(rec.path);
      }
      return { ok: true, message: `Созданная папка отправлена в Корзину: ${path.basename(rec.path)}` };
    }
    if (rec.kind === "move") {
      if (fs.existsSync(rec.to)) {
        fs.renameSync(rec.to, rec.from);
        return { ok: true, message: `Возвращено обратно: ${path.basename(rec.from)}` };
      }
    }
    return { ok: false, error: "Не удалось откатить изменение." };
  } catch (err) {
    return { ok: false, error: (err && err.message) || "Ошибка отката" };
  }
}

async function undoPcAgentBatch(undoIds) {
  const list = Array.isArray(undoIds) ? undoIds.filter(Boolean) : [];
  if (!list.length) return { ok: true, undoneCount: 0, failedCount: 0, details: [] };
  let undoneCount = 0;
  let failedCount = 0;
  const details = [];
  // Откатываем в обратном порядке (последние правки -> создание файла -> создание папки)
  for (let i = list.length - 1; i >= 0; i--) {
    const r = await undoPcAgentAction(list[i]);
    if (r && r.ok) {
      undoneCount++;
      if (r.message) details.push(r.message);
    } else {
      failedCount++;
      if (r && r.error) details.push(r.error);
    }
  }
  return { ok: undoneCount > 0 || failedCount === 0, undoneCount, failedCount, details };
}

// ==================== СИСТЕМНЫЙ ТРЕЙ ====================
function loadTrayIcon() {
  const icoPath = getAssetPath("icon.ico");
  const pngPath = getAssetPath("tray.png");
  try {
    if (fs.existsSync(icoPath)) {
      const ico = nativeImage.createFromPath(icoPath);
      if (ico && !ico.isEmpty()) return ico;
    }
  } catch (_) {}
  try {
    if (fs.existsSync(pngPath)) {
      const buf = fs.readFileSync(pngPath);
      const img = nativeImage.createFromBuffer(buf);
      if (img && !img.isEmpty()) return img.resize({ width: 16, height: 16 });
    }
  } catch (_) {}
  return nativeImage.createFromPath(pngPath);
}

function buildTray() {
  try {
    if (tray && !tray.isDestroyed()) {
      updateTrayMenu();
      return;
    }
    const icon = loadTrayIcon();
    tray = new Tray(icon);
    const hk = getHotkeys();
    tray.setToolTip(`Vektor AI v${app.getVersion()} · ${hk.capture || "F2"} экран · ${hk.textPrimary || hk.textSecondary || "Alt+Q"} текст · ${hk.agent || "F8"} чат`);
    tray.on("click", () => {
      hideCustomTrayMenu();
      openAgentWindow();
    });
    tray.on("double-click", () => {
      hideCustomTrayMenu();
      openAgentWindow();
    });
    tray.on("right-click", (_ev, bounds) => {
      toggleCustomTrayMenu(bounds);
    });
    ensureTrayMenuWindow();
    updateTrayMenu();
  } catch (_) {}
}

function ensureTray() {
  if (!tray || tray.isDestroyed()) {
    buildTray();
  }
}

function getRealExePath() {
  return (process.env.PORTABLE_EXECUTABLE_FILE && fs.existsSync(process.env.PORTABLE_EXECUTABLE_FILE))
    ? process.env.PORTABLE_EXECUTABLE_FILE
    : process.execPath;
}

function getAutoStartEnabled() {
  try {
    const p = getRealExePath();
    const st = app.getLoginItemSettings({ path: p });
    return Boolean(st && st.openAtLogin);
  } catch (_) {
    return Boolean(appConfig.autostartEnabled);
  }
}

function setAutoStartEnabled(enabled) {
  const flag = Boolean(enabled);
  appConfig.autostartEnabled = flag;
  saveConfig();
  try {
    const p = getRealExePath();
    app.setLoginItemSettings({ openAtLogin: flag, path: p });
    // Если пользователь включает автозапуск — снимаем возможную блокировку в Диспетчере задач Windows (StartupApproved\Run)
    if (flag && process.platform === "win32") {
      execFile(
        "powershell.exe",
        [
          "-NoProfile", "-ExecutionPolicy", "Bypass", "-WindowStyle", "Hidden", "-Command",
          "Remove-ItemProperty -Path 'HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Explorer\\StartupApproved\\Run' -Name 'electron.app.DeepSeek Assistant' -ErrorAction SilentlyContinue"
        ],
        { windowsHide: true, timeout: 6000 },
        () => {}
      );
    }
  } catch (_) {}
  updateTrayMenu();
  return flag;
}

// Удаляем старые/дублирующие записи автозапуска (например, от прошлой portable-версии DeepSeek-Assistant.exe)
function cleanupLegacyAutostartEntries(currentExe) {
  if (process.platform !== "win32" || !app.isPackaged) return;
  try {
    const normCurrent = path.resolve(String(currentExe || "")).toLowerCase();
    // 1. Зачистка устаревших ярлыков в папке «Автозагрузка» (Startup)
    try {
      const startupDir = path.join(process.env.APPDATA || "", "Microsoft", "Windows", "Start Menu", "Programs", "Startup");
      if (startupDir && fs.existsSync(startupDir)) {
        for (const f of fs.readdirSync(startupDir)) {
          if (/deepseek[\s_-]?assistant/i.test(f) && /\.(lnk|url|bat|cmd)$/i.test(f)) {
            try { fs.unlinkSync(path.join(startupDir, f)); } catch (_) {}
          }
        }
      }
    } catch (_) {}

    // 2. Зачистка устаревших записей в HKCU\...\Run (корректно парсим пути с пробелами в кавычках!)
    const escPs = (s) => String(s || "").replace(/'/g, "''");
    const psCmd = [
      `$cur = '${escPs(normCurrent)}'`,
      `$runKey = 'HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Run'`,
      `$props = Get-ItemProperty -Path $runKey -ErrorAction SilentlyContinue`,
      `if ($props) {`,
      `  foreach ($p in $props.PSObject.Properties) {`,
      `    if ($p.Name -like 'PS*') { continue }`,
      `    $n = [string]$p.Name; $v = [string]$p.Value`,
      `    if (($n -match 'DeepSeek[\\s_-]?Assistant|deepseek-desktop-assistant') -or ($v -match 'DeepSeek[\\s_-]?Assistant|deepseek-desktop-assistant')) {`,
      `      if ($v -match '^\\s*"([^"]+)"') { $clean = $Matches[1].Trim().ToLower() } else { $clean = ($v -replace '^\\s*(\\S+).*$', '$1').Trim().ToLower() }`,
      `      if ($clean -ne $cur) { Remove-ItemProperty -Path $runKey -Name $n -ErrorAction SilentlyContinue }`,
      `    }`,
      `  }`,
      `}`
    ].join("; ");
    execFile(
      "powershell.exe",
      ["-NoProfile", "-ExecutionPolicy", "Bypass", "-WindowStyle", "Hidden", "-Command", psCmd],
      { windowsHide: true, timeout: 10000 },
      () => {}
    );
  } catch (_) {}
}

// Если пользователь обновился со старой portable-версии (v2.5.x) через автообновление
// (или запустил установщик с рабочего стола) — аккуратно прячем установщик в папку «Загрузки»
function handlePostInstallSetupMove() {
  if (process.platform !== "win32" || !app.isPackaged) return;
  try {
    const localBase = process.env.LOCALAPPDATA || app.getPath("userData");
    const markerPath = path.join(localBase, "DeepSeekAssistant", ".installer-source.txt");
    if (!fs.existsSync(markerPath)) return;
    const rawBuf = fs.readFileSync(markerPath);
    try { fs.unlinkSync(markerPath); } catch (_) {}
    const hasNulls = rawBuf.includes(0x00);
    const isUtf16LeBom = rawBuf.length >= 2 && rawBuf[0] === 0xFF && rawBuf[1] === 0xFE;
    const raw = (isUtf16LeBom ? rawBuf.slice(2).toString("utf16le") : hasNulls ? rawBuf.toString("utf16le") : rawBuf.toString("utf8"))
      .replace(/^\uFEFF/, "")
      .replace(/\0/g, "")
      .trim();
    if (!raw || !fs.existsSync(raw)) return;

    const srcPath = path.resolve(raw);
    const baseName = path.basename(srcPath);
    const lowerSrc = srcPath.toLowerCase();

    // Никогда не трогаем файлы разработки (dist/scratch) и не трогаем, если уже в «Загрузках»
    let downloadsDir = "";
    try { downloadsDir = app.getPath("downloads"); } catch (_) {}
    if (!downloadsDir) downloadsDir = path.join(os.homedir(), "Downloads");
    const normDownloads = path.resolve(downloadsDir).toLowerCase();
    if (lowerSrc.startsWith(normDownloads + "\\") || lowerSrc.includes("\\dist\\") || lowerSrc.includes("\\scratch\\")) {
      return;
    }

    // Остаток обновления со старой portable-версии (DeepSeek-Assistant.exe / *.new.exe) — переносим всегда.
    // Для тестеров также переносим Vektor-AI-Setup*.exe / DeepSeek-Assistant-Setup*.exe (например, если запускали с рабочего стола).
    const isLegacyPortableUpgrade = /^deepseek-assistant(\.exe|-v[\d.]+\.new\.exe)$/i.test(baseName);
    const isTesterSetupOnDesktop = !IS_DEV_LOG_RECEIVER && /^(?:vektor-ai|deepseek-assistant)-setup.*\.exe$/i.test(baseName);
    if (!isLegacyPortableUpgrade && !isTesterSetupOnDesktop) {
      return;
    }

    fs.mkdirSync(downloadsDir, { recursive: true });
    const destPath = path.join(downloadsDir, `Vektor-AI-Setup-v${app.getVersion()}.exe`);

    let attempts = 0;
    const tryMove = () => {
      attempts++;
      try {
        if (!fs.existsSync(srcPath)) return;
        try {
          if (fs.existsSync(destPath)) fs.unlinkSync(destPath);
        } catch (_) {}
        try {
          fs.renameSync(srcPath, destPath);
        } catch (_) {
          fs.copyFileSync(srcPath, destPath);
          fs.unlinkSync(srcPath);
        }
        // Удаляем более старые установщики Vektor-AI-Setup*.exe / DeepSeek-Assistant-Setup*.exe в «Загрузках»
        try {
          for (const f of fs.readdirSync(downloadsDir)) {
            const full = path.join(downloadsDir, f);
            if (/^(?:Vektor-AI|DeepSeek-Assistant)-Setup.*\.exe$/i.test(f) && path.resolve(full).toLowerCase() !== path.resolve(destPath).toLowerCase()) {
              try { fs.unlinkSync(full); } catch (_) {}
            }
          }
        } catch (_) {}
      } catch (_) {
        if (attempts < 20) setTimeout(tryMove, 500);
      }
    };
    setTimeout(tryMove, 600);
  } catch (_) {}
}

function getEffectiveFeatureCaps() {
  const ultra = Boolean(appConfig.ultraChatOnlyMode);
  const remoteActive = Boolean(appConfig.remoteOptApplied && appConfig.remoteOptProfile && typeof appConfig.remoteOptProfile === "object");
  const rp = remoteActive ? appConfig.remoteOptProfile : null;
  if (ultra) {
    return {
      ultra: true,
      remoteApplied: false,
      allowModelSelect: rp ? rp.allowModelSelect !== false : true,
      allowF2: false,
      allowAltQ: false,
      allowPtt: false,
      allowAmbient: false,
      allowDock: false,
      allowBrowserAutoSelect: false,
      allowPcAgent: true,
      allowLocalScripts: false,
      disableAnimations: true
    };
  }
  if (rp) {
    return {
      ultra: false,
      remoteApplied: true,
      allowModelSelect: rp.allowModelSelect !== false,
      allowF2: rp.allowF2 !== false,
      allowAltQ: rp.allowAltQ !== false,
      allowPtt: rp.allowPtt !== false,
      allowAmbient: rp.allowAmbient !== false,
      allowDock: rp.allowAmbient !== false,
      allowBrowserAutoSelect: rp.allowAltQ !== false,
      allowPcAgent: rp.allowPcAgent !== false,
      allowLocalScripts: rp.allowLocalScripts !== false,
      disableAnimations: Boolean(rp.disableAnimations)
    };
  }
  return {
    ultra: false,
    remoteApplied: false,
    allowModelSelect: true,
    allowF2: true,
    allowAltQ: true,
    allowPtt: true,
    allowAmbient: true,
    allowDock: true,
    allowBrowserAutoSelect: true,
    allowPcAgent: true,
    allowLocalScripts: true,
    disableAnimations: false
  };
}

function applyOptimizationCapsRuntime() {
  const caps = getEffectiveFeatureCaps();
  if (!caps.allowBrowserAutoSelect) {
    try { stopBrowserSelectWatcher(); } catch (_) {}
  } else if (appConfig.browserAutoSelectMenu) {
    try { startBrowserSelectWatcher(); } catch (_) {}
  }
  if (!caps.allowAmbient) {
    try { stopSystemAudioMonitor(); } catch (_) {}
    try {
      if (ambientWin && !ambientWin.isDestroyed()) ambientWin.close();
    } catch (_) {}
    try {
      if (dockWin && !dockWin.isDestroyed()) dockWin.close();
    } catch (_) {}
  }
  if (!caps.allowModelSelect) {
    appConfig.agentModel = DEFAULT_GEMINI_MODEL;
    appConfig.previousAgentModel = "";
  }
  if (caps.ultra) {
    try { clipboardLiveRuntime.stopClipboardHistoryWatcher(); } catch (_) {}
  } else {
    try { clipboardLiveRuntime.startClipboardHistoryWatcher(); } catch (_) {}
  }
  try { registerAllGlobalShortcuts(); } catch (_) {}
  try { updateTrayMenu(); } catch (_) {}
  return caps;
}

function buildTrayMenuState() {
  const caps = getEffectiveFeatureCaps();
  const amb = appConfig.ambient || {};
  const ambientStatus = !amb.enabled
    ? "Пауза"
    : (ambientDucked && amb.autoDuck ? "Тише" : "Играет");
  let priceSuffix = "";
  let priceAlert = false;
  if (IS_DEV_LOG_RECEIVER) {
    try {
      const pSt = loadDevPriceMonitorState();
      const primP = pSt.current && pSt.current[DEFAULT_DEEPSEEK_MODEL];
      priceSuffix = (primP && primP.available && typeof primP.inRub === "number" && typeof primP.outRub === "number")
        ? `: ${primP.inRub.toFixed(2)}/${primP.outRub.toFixed(2)}₽`
        : (primP && !primP.available ? ": ⚠" : "");
      priceAlert = Boolean(pSt.hasUnreadAlert);
    } catch (_) {}
  }
  return {
    theme: appConfig.theme || "aurora",
    squareFrames: Boolean(appConfig.squareFrames),
    version: app.getVersion(),
    balance: typeof routerBalanceCache.value === "number" ? routerBalanceCache.value : null,
    hotkeys: getHotkeys(),
    updateVersion: (getLatestAvailableUpdate() && getLatestAvailableUpdate().version) ? getLatestAvailableUpdate().version : "",
    ambientEnabled: Boolean(amb.enabled),
    ambientStatus,
    isDev: Boolean(IS_DEV_LOG_RECEIVER),
    devUnread: Number(getDevUnreadCountTotal()) || 0,
    testerUnread: Number(getTesterUnreadCount()) || 0,
    autoSendErrorLogs: appConfig.autoSendErrorLogs !== false,
    priceSuffix,
    priceAlert,
    liveTranslateLocked: clipboardLiveRuntime.isLiveTranslateLocked(),
    caps
  };
}

function estimateTrayMenuHeight(st) {
  let rows = 12; // Открыть чат, экран, текст, модели, подключение ключей, баланс, музыка, настройки, обновления, перезапустить, выход
  let seps = 4;
  if (st.liveTranslateLocked) rows += 1;
  if (st.isDev) { rows += 4; seps += 1; }
  else { rows += 1; seps += 1; }
  return Math.min(720, 78 + rows * 35 + seps * 8);
}

function getNativeHwndString(win) {
  try {
    if (!win || win.isDestroyed()) return "0";
    const buf = win.getNativeWindowHandle();
    if (!buf || buf.length < 4) return "0";
    if (buf.length >= 8) return buf.readBigInt64LE(0).toString();
    return String(buf.readInt32LE(0));
  } catch (_) {
    return "0";
  }
}

function dismissExplorerTaskbarMenu(targetWin) {
  if (process.platform !== "win32") return;
  const exe = getHelperPath("ForegroundHelper.exe");
  if (!fs.existsSync(exe)) return;
  const hwndStr = getNativeHwndString(targetWin);
  try {
    execFile(exe, ["--dismiss-taskbar-menu", hwndStr], { windowsHide: true, timeout: 1500 }, () => {});
  } catch (_) {}
}

let trayMenuShowTimer = null;
let trayMenuLastAnchor = null;
let trayMenuSeq = 0;
let trayMenuExactHeight = 0;
let trayMenuPendingReveal = null;
let trayMenuReady = false;

function ensureTrayMenuWindow() {
  if (trayMenuWin && !trayMenuWin.isDestroyed()) {
    const wc = trayMenuWin.webContents;
    if (!wc || wc.isDestroyed() || wc.isCrashed()) {
      try { trayMenuWin.destroy(); } catch (_) {}
      trayMenuWin = null;
      trayMenuReady = false;
      trayMenuPendingReveal = null;
    } else {
      return trayMenuWin;
    }
  }
  trayMenuReady = false;
  const win = new BrowserWindow({
    width: 306,
    height: 540,
    title: "Vektor AI",
    frame: false,
    thickFrame: false,
    transparent: true,
    backgroundColor: "#00000000",
    resizable: false,
    maximizable: false,
    minimizable: false,
    movable: false,
    fullscreenable: false,
    skipTaskbar: true,
    alwaysOnTop: true,
    hasShadow: false,
    show: false,
    webPreferences: {
      preload: path.join(__dirname, "preload.js"),
      contextIsolation: true,
      nodeIntegration: false
    }
  });
  trayMenuWin = win;
  win.setAlwaysOnTop(true, "screen-saver", 3);
  stripNativeWindowFrame(win);
  win.webContents.on("did-finish-load", () => {
    if (trayMenuWin !== win || win.isDestroyed()) return;
    trayMenuReady = true;
    if (trayMenuPendingReveal && !trayMenuPendingReveal.done && trayMenuPendingReveal.pendingState) {
      try {
        win.webContents.send("tray-menu-state", trayMenuPendingReveal.pendingState);
      } catch (_) {}
    }
  });
  win.webContents.on("did-fail-load", () => {
    if (trayMenuWin === win) trayMenuReady = false;
  });
  win.webContents.on("render-process-gone", () => {
    if (trayMenuWin === win) {
      trayMenuWin = null;
      trayMenuReady = false;
      trayMenuPendingReveal = null;
    }
    try { if (!win.isDestroyed()) win.destroy(); } catch (_) {}
  });
  win.loadFile(path.join(__dirname, "ui", "tray-menu.html"));
  win.on("blur", () => {
    if (Date.now() - trayMenuShownAt < 320) return;
    hideCustomTrayMenu();
  });
  win.on("closed", () => {
    if (trayMenuWin === win) {
      trayMenuWin = null;
      trayMenuReady = false;
      trayMenuPendingReveal = null;
    }
  });
  return win;
}

function hideCustomTrayMenu() {
  trayMenuPendingReveal = null;
  if (trayMenuShowTimer) {
    clearTimeout(trayMenuShowTimer);
    trayMenuShowTimer = null;
  }
  if (trayMenuWin && !trayMenuWin.isDestroyed() && trayMenuWin.isVisible()) {
    try {
      trayMenuWin.hide();
    } catch (_) {}
  }
}

function positionTrayMenuBounds(win, anchorPt, w, h) {
  const pt = anchorPt || screen.getCursorScreenPoint();
  const disp = screen.getDisplayNearestPoint(pt);
  const wa = disp.workArea;
  const clampedH = Math.min(Math.max(180, Math.round(h)), wa.height - 16);
  let x = Math.round(pt.x - w + 18);
  let y = Math.round(pt.y - clampedH - 8);
  if (x < wa.x + 6) x = Math.min(wa.x + wa.width - w - 6, Math.max(wa.x + 6, pt.x - 18));
  if (x + w > wa.x + wa.width - 6) x = wa.x + wa.width - w - 6;
  if (y < wa.y + 6) y = Math.min(wa.y + wa.height - clampedH - 6, pt.y + 8);
  if (y + clampedH > wa.y + wa.height - 6) y = wa.y + wa.height - clampedH - 6;
  try {
    const cur = win.getBounds();
    if (cur.x !== x || cur.y !== y || cur.width !== w || cur.height !== clampedH) {
      win.setBounds({ x, y, width: w, height: clampedH });
    }
  } catch (_) {}
}

function revealCustomTrayMenuNow(win, anchorPt, finalH) {
  if (!win || win.isDestroyed() || !win.webContents || win.webContents.isDestroyed() || win.webContents.isCrashed()) return;
  try {
    positionTrayMenuBounds(win, anchorPt, 306, finalH);
    trayMenuShownAt = Date.now();
    win.setAlwaysOnTop(true, "screen-saver", 3);
    win.show();
    win.moveTop();
    win.focus();
  } catch (_) {}
}

function toggleCustomTrayMenu(trayBounds = null) {
  const win = ensureTrayMenuWindow();
  if (!win || win.isDestroyed()) return;
  if (win.isVisible() && Date.now() - trayMenuShownAt > 240) {
    hideCustomTrayMenu();
    return;
  }
  if (trayMenuShowTimer) {
    clearTimeout(trayMenuShowTimer);
    trayMenuShowTimer = null;
  }

  const cursor = screen.getCursorScreenPoint();
  const anchorPt = (trayBounds && typeof trayBounds.x === "number" && trayBounds.width > 0)
    ? { x: Math.round(trayBounds.x + trayBounds.width / 2), y: Math.round(trayBounds.y) }
    : cursor;
  trayMenuLastAnchor = anchorPt;

  const seq = ++trayMenuSeq;
  const st = { ...buildTrayMenuState(), seq };
  const fallbackH = trayMenuExactHeight > 120 ? trayMenuExactHeight : estimateTrayMenuHeight(st);
  const startedAt = Date.now();

  trayMenuPendingReveal = { seq, anchorPt, startedAt, done: false, pendingState: st };

  // Сначала даём Explorer завершить WM_RBUTTONUP и гасим нативное меню панели задач (#32768), пока наше окно ещё скрыто
  dismissExplorerTaskbarMenu(win);
  if (trayMenuReady) {
    try {
      win.webContents.send("tray-menu-state", st);
    } catch (_) {}
  }

  // Запасной показ, если рендерер ещё грузится при самом первом открытии или после пересоздания
  const fallbackDelay = trayMenuReady ? 90 : 450;
  trayMenuShowTimer = setTimeout(() => {
    trayMenuShowTimer = null;
    if (!trayMenuPendingReveal || trayMenuPendingReveal.seq !== seq || trayMenuPendingReveal.done) return;
    trayMenuPendingReveal.done = true;
    trayMenuPendingReveal = null;
    revealCustomTrayMenuNow(win, anchorPt, fallbackH);
  }, fallbackDelay);
}

function executeTrayMenuAction(action) {
  hideCustomTrayMenu();
  switch (String(action || "")) {
    case "open-update":
      const upd = getLatestAvailableUpdate(); if (upd) openUpdateWindow(upd);
      break;
    case "open-agent":
      openAgentWindow();
      break;
    case "capture-screen":
      startScreenCapture();
      break;
    case "live-translate":
      startScreenCapture({ captureMode: "live-translate" });
      break;
    case "game-copilot":
      setTimeout(() => { gameCopilotRuntime.triggerGameCopilot().catch(() => {}); }, 130);
      break;
    case "unlock-live-translate":
      clipboardLiveRuntime.setLiveClickThrough(false);
      break;
    case "clipboard-history":
      clipboardLiveRuntime.openClipboardHistoryWindow();
      break;
    case "text-menu":
      triggerTextSelectionMenu();
      break;
    case "models":
      openModelsCatalogWindow();
      break;
    case "connect-keys":
      openOnboardingWindow("router");
      break;
    case "balance":
      openBalanceHistoryWindow();
      break;
    case "toggle-ambient":
      updateAmbientConfig({ enabled: !(appConfig.ambient && appConfig.ambient.enabled) });
      break;
    case "settings":
      openSettingsWindow("general");
      break;
    case "extension":
      openExtensionInstallerWindow();
      break;
    case "check-updates":
      checkForAppUpdates({ manual: true });
      break;
    case "tester-manager":
      if (IS_DEV_LOG_RECEIVER) openTesterManagerWindow();
      break;
    case "price-monitor":
      if (IS_DEV_LOG_RECEIVER) openPriceMonitorWindow();
      break;
    case "pull-logs":
      if (IS_DEV_LOG_RECEIVER) pullTesterLogsToDesktop(true);
      break;
    case "open-tester-logs":
      if (IS_DEV_LOG_RECEIVER) {
        try {
          const d = getDeveloperTesterLogsDir();
          fs.mkdirSync(d, { recursive: true });
          shell.openPath(d);
        } catch (_) {}
      }
      break;
    case "dev-chat":
      if (!IS_DEV_LOG_RECEIVER) openDevChatWindow();
      break;
    case "restart":
      restartApplication();
      break;
    case "quit":
      isQuitting = true;
      app.quit();
      break;
    default:
      break;
  }
}

function updateTrayMenu() {
  if (!tray || tray.isDestroyed()) return;
  try {
    const hk = getHotkeys();
    tray.setToolTip(`Vektor AI v${app.getVersion()} · ${hk.capture || "—"} экран · ${hk.textPrimary || hk.textSecondary || "—"} текст · ${hk.agent || "—"} чат`);
  } catch (_) {}
  if (trayMenuWin && !trayMenuWin.isDestroyed()) {
    try {
      trayMenuWin.webContents.send("tray-menu-state", buildTrayMenuState());
    } catch (_) {}
  }
}

function updateAmbientConfig(patch) {
  if (typeof patch.enabled === "boolean") appConfig.ambient.enabled = patch.enabled;
  if (typeof patch.preset === "string" && ["space", "lofi", "zen", "rain", "fire", "ocean", "forest", "cafe", "train", "brown", "synthwave", "thunder"].includes(patch.preset)) {
    appConfig.ambient.preset = patch.preset;
  }
  if (typeof patch.volume === "number" && isFinite(patch.volume)) {
    appConfig.ambient.volume = Math.max(0.02, Math.min(1, patch.volume));
  }
  if (typeof patch.autoDuck === "boolean") {
    appConfig.ambient.autoDuck = patch.autoDuck;
    if (!patch.autoDuck) ambientDucked = false;
    else ambientDucked = systemAudioPlaying;
  }
  if (typeof patch.showWidget === "boolean") {
    appConfig.ambient.showWidget = patch.showWidget;
  }
  saveConfig();
  // Показываем мини-кнопку музыки всегда, пока пользователь сам не скрыл её (при паузе не прячется!)
  const shouldShowDock = Boolean(appConfig.ambient.showWidget !== false);
  if (shouldShowDock) {
    if (!dockWin || dockWin.isDestroyed()) {
      createDockWindow();
    } else {
      dockWin.setAlwaysOnTop(true, "screen-saver", 2);
      dockWin.showInactive();
      try { dockWin.moveTop(); } catch (_) {}
    }
  } else if (dockWin && !dockWin.isDestroyed()) {
    try { dockWin.destroy(); } catch (_) {}
    dockWin = null;
  }
  if (appConfig.ambient.enabled) {
    if (!ambientWin || ambientWin.isDestroyed()) {
      createAmbientEngineWindow();
    } else {
      sendAmbientCommand(true);
      if (appConfig.ambient.autoDuck && (!audioMonitorProc || audioMonitorProc.killed)) {
        startSystemAudioMonitor();
      }
    }
  } else {
    sendAmbientCommand(true);
    stopSystemAudioMonitor();
  }
  broadcastAmbientState();
}

// ==================== УМНОЕ ПОЗИЦИОНИРОВАНИЕ ОКОН ====================
function clampBoundsToDisplay(x, y, w, h, cursorPoint) {
  const disp = screen.getDisplayNearestPoint(cursorPoint || screen.getCursorScreenPoint());
  const wa = disp.workArea;
  const pad = 10;
  let rx = Math.max(wa.x + pad, Math.min(x, wa.x + wa.width - w - pad));
  let ry = y;
  if (ry + h > wa.y + wa.height - pad) {
    // Пробуем открыть выше курсора
    const aboveY = (cursorPoint ? cursorPoint.y : y) - h - 12;
    ry = aboveY >= wa.y + pad ? aboveY : Math.max(wa.y + pad, wa.y + wa.height - h - pad);
  }
  ry = Math.max(wa.y + pad, ry);
  return { x: Math.round(rx), y: Math.round(ry), width: Math.round(w), height: Math.round(h) };
}

const DEFAULT_F2_CONFIG = {
  showAnnotBar: true,
  showActionMenu: true,
  showBalance: true,
  buttons: {
    explain: true,
    ask: true,
    visualSearch: true,
    translate: true,
    liveTranslate: true,
    toExcel: true,
    copy: true,
    save: true,
    pin: true,
    recordRegion: true,
    link: true,
    makeQr: true
  },
  tools: {
    blur: true,
    arrow: true,
    rect: true,
    marker: true,
    pen: true,
    saveTool: true,
    pinTool: true
  },
  colors: ["#FF1E27", "#FFE600", "#00E65B", "#00B8FF"],
  strokeWidth: 3.5,
  markerOpacity: 48,
  selectionColor: "#00B8FF",
  veilOpacity: 46,
  multiPassMax: 2
};

function getScreenshotSaveDir() {
  const custom = String((appConfig && appConfig.screenshotSaveDir) || "").trim();
  if (custom) return custom;
  try {
    return path.join(app.getPath("pictures"), "Vektor AI");
  } catch (_) {
    return path.join(os.homedir(), "Pictures", "Vektor AI");
  }
}

function getF2ConfigNormalized() {
  const def = DEFAULT_F2_CONFIG;
  const raw = (appConfig && appConfig.f2Config && typeof appConfig.f2Config === "object") ? appConfig.f2Config : {};
  const rawBtns = (raw.buttons && typeof raw.buttons === "object") ? raw.buttons : {};
  const rawTools = (raw.tools && typeof raw.tools === "object") ? raw.tools : {};
  const hexOk = (c) => typeof c === "string" && /^#[0-9a-fA-F]{6}$/.test(c.trim());
  const rawCols = Array.isArray(raw.colors) ? raw.colors : [];
  const colors = def.colors.map((dCol, idx) => (hexOk(rawCols[idx]) ? rawCols[idx].trim().toUpperCase() : dCol));
  return {
    showAnnotBar: raw.showAnnotBar !== false,
    showActionMenu: raw.showActionMenu !== false,
    showBalance: raw.showBalance !== false,
    buttons: {
      explain: rawBtns.explain !== false,
      ask: rawBtns.ask !== false,
      visualSearch: rawBtns.visualSearch !== false,
      translate: rawBtns.translate !== false,
      liveTranslate: rawBtns.liveTranslate !== false,
      toExcel: rawBtns.toExcel !== false,
      copy: rawBtns.copy !== false,
      save: rawBtns.save !== false,
      pin: rawBtns.pin !== false,
      recordRegion: rawBtns.recordRegion !== false,
      link: rawBtns.link !== false,
      makeQr: rawBtns.makeQr !== false
    },
    tools: {
      blur: rawTools.blur !== false,
      arrow: rawTools.arrow !== false,
      rect: rawTools.rect !== false,
      marker: rawTools.marker !== false,
      pen: rawTools.pen !== false,
      saveTool: rawTools.saveTool !== false,
      pinTool: rawTools.pinTool !== false
    },
    colors,
    strokeWidth: (typeof raw.strokeWidth === "number" && isFinite(raw.strokeWidth))
      ? Math.max(2, Math.min(8, Math.round(raw.strokeWidth * 2) / 2))
      : def.strokeWidth,
    markerOpacity: (typeof raw.markerOpacity === "number" && isFinite(raw.markerOpacity))
      ? Math.max(20, Math.min(80, Math.round(raw.markerOpacity)))
      : def.markerOpacity,
    selectionColor: hexOk(raw.selectionColor) ? raw.selectionColor.trim().toUpperCase() : def.selectionColor,
    veilOpacity: (typeof raw.veilOpacity === "number" && isFinite(raw.veilOpacity))
      ? Math.max(0, Math.min(75, Math.round(raw.veilOpacity)))
      : def.veilOpacity,
    multiPassMax: [0, 2, 3, 4, 5].includes(Number(raw.multiPassMax)) ? Number(raw.multiPassMax) : def.multiPassMax
  };
}

let warmCaptureWin = null;
let warmCaptureLoaded = false;
let warmCaptureTimer = null;
let warmCaptureIdleTimer = null;
const WARM_CAPTURE_IDLE_MS = 3 * 60 * 1000;
let isSystemSuspendedOrLocked = false;

function destroyWarmCaptureWindow() {
  if (warmCaptureTimer) {
    clearTimeout(warmCaptureTimer);
    warmCaptureTimer = null;
  }
  if (warmCaptureIdleTimer) {
    clearTimeout(warmCaptureIdleTimer);
    warmCaptureIdleTimer = null;
  }
  if (warmCaptureWin && !warmCaptureWin.isDestroyed()) {
    try { warmCaptureWin.destroy(); } catch (_) {}
  }
  warmCaptureWin = null;
  warmCaptureLoaded = false;
}

function createCaptureBrowserWindow(bounds) {
  const { x, y, width, height } = bounds;
  const win = new BrowserWindow({
    x,
    y,
    width,
    height,
    title: "Vektor AI",
    frame: false,
    thickFrame: false,
    transparent: false,
    backgroundColor: "#0b0d14",
    resizable: false,
    maximizable: false,
    movable: false,
    fullscreenable: false,
    skipTaskbar: true,
    alwaysOnTop: true,
    hasShadow: false,
    show: false,
    enableLargerThanScreen: true,
    webPreferences: {
      preload: path.join(__dirname, "preload.js"),
      contextIsolation: true,
      nodeIntegration: false
    }
  });
  win.setAlwaysOnTop(true, "screen-saver", 1);
  stripNativeWindowFrame(win);
  win.setBounds({ x, y, width, height });
  win.webContents.on("before-input-event", (_e, input) => {
    if (input && input.type === "keyDown" && input.key === "Escape") {
      if (!win.isDestroyed()) win.close();
    }
  });
  return win;
}

function scheduleWarmCaptureWindow(delayMs = 700) {
  if (warmCaptureTimer) clearTimeout(warmCaptureTimer);
  if (appConfig.ultraChatOnlyMode || isSystemSuspendedOrLocked) return;
  warmCaptureTimer = setTimeout(() => {
    warmCaptureTimer = null;
    if (appConfig.ultraChatOnlyMode || isSystemSuspendedOrLocked) return;
    if (warmCaptureWin && !warmCaptureWin.isDestroyed()) return;
    try {
      const allDisplays = screen.getAllDisplays();
      const vb = getVirtualDesktopBounds(allDisplays);
      const w = createCaptureBrowserWindow(vb);
      warmCaptureWin = w;
      warmCaptureLoaded = false;
      if (warmCaptureIdleTimer) clearTimeout(warmCaptureIdleTimer);
      warmCaptureIdleTimer = setTimeout(() => {
        warmCaptureIdleTimer = null;
        if (warmCaptureWin === w) destroyWarmCaptureWindow();
      }, WARM_CAPTURE_IDLE_MS);
      w.webContents.once("did-finish-load", () => {
        if (warmCaptureWin === w) warmCaptureLoaded = true;
      });
      w.on("closed", () => {
        if (warmCaptureWin === w) {
          if (warmCaptureIdleTimer) {
            clearTimeout(warmCaptureIdleTimer);
            warmCaptureIdleTimer = null;
          }
          warmCaptureWin = null;
          warmCaptureLoaded = false;
        }
      });
      w.loadFile(path.join(__dirname, "ui", "capture.html"));
    } catch (_) {}
  }, delayMs);
}

function captureAllDisplaysFastWin32() {
  return new Promise((resolve) => {
    const exePath = getHelperPath("FastScreenCap.exe");
    if (!fs.existsSync(exePath)) return resolve(null);
    // 100% оригинальное качество без потерь (lossless PNG)
    const tmpPath = path.join(os.tmpdir(), `vektor_f2_${process.pid}_${Date.now()}.png`);
    execFile(exePath, [tmpPath], { windowsHide: true, timeout: 2200 }, (err) => {
      if (err || !fs.existsSync(tmpPath)) {
        try { if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath); } catch (_) {}
        return resolve(null);
      }
      try {
        const buf = fs.readFileSync(tmpPath);
        try { fs.unlinkSync(tmpPath); } catch (_) {}
        if (!buf || buf.length < 64) return resolve(null);
        resolve({
          dataUrl: `data:image/png;base64,${buf.toString("base64")}`,
          buffer: buf
        });
      } catch (_) {
        try { if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath); } catch (_) {}
        resolve(null);
      }
    });
  });
}

// ==================== ГЛОБАЛЬНЫЙ F2: ВЫДЕЛЕНИЕ ОБЛАСТИ ЭКРАНА (БЕЗ ДВОЙНОГО ПУСКА) ====================
async function startScreenCapture(opts = {}) {
  const captureMode = String((opts && opts.captureMode) || "");
  if (captureWin && !captureWin.isDestroyed()) {
    if (!captureMode) {
      try {
        captureWin.webContents.send("capture-hotkey-pressed");
        return;
      } catch (_) {}
    }
    captureWin.close();
    captureWin = null;
    if (!captureMode) return;
  }
  closeToolbarWindow();

  const cursor = screen.getCursorScreenPoint();
  const activeDisplay = screen.getDisplayNearestPoint(cursor);
  const allDisplays = screen.getAllDisplays();
  const virtualBounds = getVirtualDesktopBounds(allDisplays.length ? allDisplays : [activeDisplay]);
  captureDisplayScale = activeDisplay.scaleFactor || 1;
  const { x, y, width, height } = virtualBounds;

  // Определение активного окна запускаем в фоне — НЕ тормозим появление рамки F2!
  captureTargetBrowserId = "";
  captureSourceHwnd = 0;
  getForegroundWindowInfo()
    .then((fg) => {
      if (fg && fg.processName && BROWSER_PROCESS_NAMES.has(fg.processName)) {
        captureTargetBrowserId = processNameToBrowserId(fg.processName);
      }
      if (fg && fg.hwnd && fg.processName && !["electron", "vektor ai", "vektor-ai", "deepseek desktop assistant"].includes(fg.processName)) {
        const hNum = Number(fg.hwnd);
        if (isFinite(hNum) && hNum > 0) captureSourceHwnd = hNum;
      }
    })
    .catch(() => {});

  // Сверхбыстрый Win32 BitBlt как в Lightshot (~80 мс на все 3 монитора сразу!), с фоллбэком на desktopCapturer
  const shotPromise = (async () => {
    const fast = await captureAllDisplaysFastWin32();
    if (fast && fast.dataUrl) return fast.dataUrl;
    const res = await captureAllDisplaysClean(allDisplays.length ? allDisplays : [activeDisplay]);
    if (!res || !res.image || res.image.isEmpty()) return "";
    const jpg = res.image.toJPEG(86);
    if (jpg && jpg.length) return `data:image/jpeg;base64,${jpg.toString("base64")}`;
    return res.image.toDataURL();
  })().catch(() => "");

  // Берём заранее прогретое скрытое окно (0 мс на создание и загрузку HTML!) или создаём новое
  let winLoadedPromise = Promise.resolve();
  if (warmCaptureTimer) {
    clearTimeout(warmCaptureTimer);
    warmCaptureTimer = null;
  }
  if (warmCaptureIdleTimer) {
    clearTimeout(warmCaptureIdleTimer);
    warmCaptureIdleTimer = null;
  }
  if (warmCaptureWin && !warmCaptureWin.isDestroyed()) {
    captureWin = warmCaptureWin;
    const alreadyLoaded = warmCaptureLoaded;
    warmCaptureWin = null;
    warmCaptureLoaded = false;
    if (!alreadyLoaded) {
      winLoadedPromise = new Promise((resolve) => captureWin.webContents.once("did-finish-load", resolve));
    }
    try { captureWin.setBounds({ x, y, width, height }); } catch (_) {}
  } else {
    captureWin = createCaptureBrowserWindow(virtualBounds);
    winLoadedPromise = new Promise((resolve) => captureWin.webContents.once("did-finish-load", resolve));
    captureWin.loadFile(path.join(__dirname, "ui", "capture.html"));
  }
  captureWin._display = activeDisplay;
  captureWin._virtualBounds = virtualBounds;
  captureWin._preShotDataUrl = "";
  captureWin.on("closed", () => {
    captureWin = null;
    scheduleWarmCaptureWindow(650);
  });

  const [preShot] = await Promise.all([shotPromise, winLoadedPromise]);
  if (!captureWin || captureWin.isDestroyed()) return;
  captureWin._preShotDataUrl = preShot || "";
  try { captureWin.setBounds({ x, y, width, height }); } catch (_) {}
  captureWin.webContents.send("init-payload", {
    displayBounds: virtualBounds,
    activeDisplayBounds: activeDisplay.bounds,
    displaysBounds: (allDisplays.length ? allDisplays : [activeDisplay]).map((d) => d.bounds),
    winBounds: captureWin.getBounds(),
    balance: routerBalanceCache.value,
    colorRulerEnabled: appConfig.f2ColorRulerEnabled !== false,
    f2Config: getF2ConfigNormalized(),
    captureMode,
    preShotDataUrl: preShot || ""
  });
  setTimeout(() => {
    if (captureWin && !captureWin.isDestroyed()) {
      bringWindowAboveEverything(captureWin, true);
      try { captureWin.setBounds({ x, y, width, height }); } catch (_) {}
    }
  }, preShot ? 12 : 0);
  fetchRouterBalance(false);
}

function getVirtualDesktopBounds(displays) {
  const list = Array.isArray(displays) && displays.length ? displays : [screen.getPrimaryDisplay()];
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const d of list) {
    if (!d || !d.bounds) continue;
    minX = Math.min(minX, d.bounds.x);
    minY = Math.min(minY, d.bounds.y);
    maxX = Math.max(maxX, d.bounds.x + d.bounds.width);
    maxY = Math.max(maxY, d.bounds.y + d.bounds.height);
  }
  if (!isFinite(minX)) return { x: 0, y: 0, width: 1920, height: 1080 };
  return { x: minX, y: minY, width: Math.max(1, maxX - minX), height: Math.max(1, maxY - minY) };
}

async function captureAllDisplaysClean(displays) {
  const list = Array.isArray(displays) && displays.length ? displays : screen.getAllDisplays();
  const virtualBounds = getVirtualDesktopBounds(list);

  const capWasVisible = captureWin && !captureWin.isDestroyed() && captureWin.isVisible();
  const dockWasVisible = dockWin && !dockWin.isDestroyed() && dockWin.isVisible();
  if (capWasVisible) try { captureWin.hide(); } catch (_) {}
  if (dockWasVisible) try { dockWin.hide(); } catch (_) {}
  if (capWasVisible || dockWasVisible) {
    await new Promise((r) => setTimeout(r, 45));
  }

  let resultImage = null;
  try {
    if (list.length === 1) {
      const d = list[0];
      const scale = d.scaleFactor || 1;
      const sources = await desktopCapturer.getSources({
        types: ["screen"],
        thumbnailSize: { width: Math.round(d.bounds.width * scale), height: Math.round(d.bounds.height * scale) }
      });
      const matched = sources.find((s) => String(s.display_id) === String(d.id)) || sources[0];
      if (matched && matched.thumbnail && !matched.thumbnail.isEmpty()) {
        resultImage = matched.thumbnail;
      }
    } else {
      // Несколько мониторов (2, 3+): снимаем все экраны за один вызов и сшиваем их в один BGRA-буфер (~10 мс)
      const maxScale = Math.max(...list.map((d) => d.scaleFactor || 1));
      const targetScale = (virtualBounds.width * maxScale > 6400) ? 1 : maxScale;
      const maxW = Math.max(...list.map((d) => Math.round(d.bounds.width * targetScale)));
      const maxH = Math.max(...list.map((d) => Math.round(d.bounds.height * targetScale)));
      const sources = await desktopCapturer.getSources({
        types: ["screen"],
        thumbnailSize: { width: maxW, height: maxH }
      });

      const totalW = Math.max(1, Math.round(virtualBounds.width * targetScale));
      const totalH = Math.max(1, Math.round(virtualBounds.height * targetScale));
      const outBuf = Buffer.allocUnsafe(totalW * totalH * 4);
      // C++ быстрое заполнение чёрным с alpha=255 (~1.5 мс вместо 6 млн JS-итераций!)
      outBuf.fill(Buffer.from([0, 0, 0, 255]));

      const usedSrcIdx = new Set();
      for (let di = 0; di < list.length; di++) {
        const d = list[di];
        let sIdx = sources.findIndex((s, i) => !usedSrcIdx.has(i) && String(s.display_id) === String(d.id));
        if (sIdx < 0) sIdx = sources.findIndex((_s, i) => !usedSrcIdx.has(i));
        if (sIdx < 0) continue;
        usedSrcIdx.add(sIdx);
        const src = sources[sIdx];
        if (!src || !src.thumbnail || src.thumbnail.isEmpty()) continue;

        const dw = Math.max(1, Math.round(d.bounds.width * targetScale));
        const dh = Math.max(1, Math.round(d.bounds.height * targetScale));
        const tSz = src.thumbnail.getSize();
        const img = (tSz.width === dw && tSz.height === dh)
          ? src.thumbnail
          : src.thumbnail.resize({ width: dw, height: dh, quality: "good" });
        const bmp = img.toBitmap();
        if (!bmp || bmp.length < dw * dh * 4) continue;

        const dstX = Math.max(0, Math.round((d.bounds.x - virtualBounds.x) * targetScale));
        const dstY = Math.max(0, Math.round((d.bounds.y - virtualBounds.y) * targetScale));
        const copyW = Math.min(dw, totalW - dstX);
        const copyH = Math.min(dh, totalH - dstY);
        const rowBytes = copyW * 4;
        for (let row = 0; row < copyH; row++) {
          const srcOff = row * dw * 4;
          const dstOff = ((dstY + row) * totalW + dstX) * 4;
          bmp.copy(outBuf, dstOff, srcOff, srcOff + rowBytes);
        }
      }
      resultImage = nativeImage.createFromBitmap(outBuf, { width: totalW, height: totalH });
    }
  } catch (_) {}

  if (capWasVisible && captureWin && !captureWin.isDestroyed()) try { captureWin.showInactive(); } catch (_) {}
  if (dockWasVisible && dockWin && !dockWin.isDestroyed()) try { dockWin.showInactive(); } catch (_) {}
  return { image: resultImage, virtualBounds };
}

let shotToastWin = null;
let shotToastTm = null;

function showSilentScreenshotToast(display, label = "Скриншот сделан") {
  if (appConfig.fullScreenshotToastEnabled === false) return;
  try {
    if (shotToastTm) { clearTimeout(shotToastTm); shotToastTm = null; }
    if (shotToastWin && !shotToastWin.isDestroyed()) {
      try { shotToastWin.close(); } catch (_) {}
    }
    const d = display || screen.getPrimaryDisplay();
    const wa = d.workArea || d.bounds;
    const tw = Math.max(196, Math.min(260, label.length * 9 + 46));
    const th = 38;
    const tx = Math.round(wa.x + wa.width - tw - 16);
    const ty = Math.round(wa.y + wa.height - th - 16);
    shotToastWin = new BrowserWindow({
      x: tx, y: ty, width: tw, height: th,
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
    shotToastWin.setAlwaysOnTop(true, "screen-saver", 2);
    shotToastWin.setIgnoreMouseEvents(true);
    stripNativeWindowFrame(shotToastWin);
    const safeLbl = String(label || "Скриншот сделан").replace(/[<>&"]/g, "");
    const html = `<!DOCTYPE html><html><head><meta charset="UTF-8"><style>*{margin:0;padding:0;box-sizing:border-box;}html,body{width:100%;height:100%;background:transparent;overflow:hidden;font-family:"Segoe UI",system-ui,sans-serif;}@keyframes toastLife{0%{opacity:0;transform:translateY(6px)}14%{opacity:1;transform:translateY(0)}82%{opacity:1;transform:translateY(0)}100%{opacity:0;transform:translateY(4px)}}.pill{width:100%;height:100%;display:flex;align-items:center;justify-content:center;gap:7px;border-radius:10px;background:rgba(13,17,28,0.92);border:1px solid rgba(56,189,248,0.45);color:#f1f5f9;font-size:12.5px;font-weight:600;animation:toastLife 1.15s ease forwards;}.dot{width:7px;height:7px;border-radius:50%;background:#34d399;}</style></head><body><div class="pill"><span class="dot"></span><span>${safeLbl}</span></div></body></html>`;
    shotToastWin.loadURL("data:text/html;charset=utf-8," + encodeURIComponent(html));
    shotToastWin.webContents.once("did-finish-load", () => {
      if (shotToastWin && !shotToastWin.isDestroyed()) {
        try { shotToastWin.showInactive(); } catch (_) {}
      }
    });
    const curToast = shotToastWin;
    shotToastTm = setTimeout(() => {
      shotToastTm = null;
      if (curToast && !curToast.isDestroyed()) {
        try { curToast.close(); } catch (_) {}
      }
      if (shotToastWin === curToast) shotToastWin = null;
    }, 1220);
  } catch (_) {}
}

let fullShotBusy = false;
async function triggerFullVirtualScreenshot() {
  if (fullShotBusy) return;
  fullShotBusy = true;
  try {
    const cursor = screen.getCursorScreenPoint();
    const activeDisp = screen.getDisplayNearestPoint(cursor);
    const fast = await captureAllDisplaysFastWin32();
    if (fast && fast.buffer) {
      const img = nativeImage.createFromBuffer(fast.buffer);
      if (img && !img.isEmpty()) {
        clipboard.writeImage(img);
        setImmediate(() => { clipboardLiveRuntime.triggerClipboardPollNow(); });
        showSilentScreenshotToast(activeDisp);
        return;
      }
    }
    const allDisplays = screen.getAllDisplays();
    const res = await captureAllDisplaysClean(allDisplays.length ? allDisplays : [activeDisp]);
    if (res && res.image && !res.image.isEmpty()) {
      clipboard.writeImage(res.image);
      setImmediate(() => { clipboardLiveRuntime.triggerClipboardPollNow(); });
      showSilentScreenshotToast(activeDisp);
    }
  } catch (_) {}
  finally {
    fullShotBusy = false;
  }
}

async function captureDisplayClean(display) {
  const res = await captureAllDisplaysClean(display ? [display] : screen.getAllDisplays());
  if (!res || !res.image || res.image.isEmpty()) return "";
  const jpg = res.image.toJPEG(95);
  if (jpg && jpg.length) return `data:image/jpeg;base64,${jpg.toString("base64")}`;
  return res.image.toDataURL();
}

// ==================== ГЛОБАЛЬНЫЙ ALT+Q / F4: ВЫДЕЛЕННЫЙ ТЕКСТ В ЛЮБОЙ ПРОГРАММЕ ====================
async function triggerTextSelectionMenu() {
  const cursor = screen.getCursorScreenPoint();
  const fg = await getForegroundWindowInfo();
  const prevClip = clipboard.readText();

  // Вызываем 4КБ нативный CopyTrigger.exe (чистый Ctrl+C в активное окно)
  const copyExe = getHelperPath("CopyTrigger.exe");
  if (fs.existsSync(copyExe)) {
    await new Promise((resolve) => {
      execFile(copyExe, { windowsHide: true }, () => setTimeout(resolve, 115));
    });
  }

  let text = (clipboard.readText() || "").trim();
  if (!text) text = (prevClip || "").trim();
  if (!text) return;

  openFloatingToolbar({ mode: "text", text, cursor, sourceHwnd: fg.hwnd || "" });
}

let toolbarProximityTimer = null;
let toolbarOpenedAt = 0;
let toolbarCurrentStyle = "list";

function stopToolbarProximityTracker() {
  if (toolbarProximityTimer) {
    clearInterval(toolbarProximityTimer);
    toolbarProximityTimer = null;
  }
}

function startToolbarProximityTracker() {
  stopToolbarProximityTracker();
  const fadeEnabled = appConfig.toolbarFadeEnabled !== false;
  const autoCloseFar = appConfig.toolbarAutoCloseFar !== false;
  if (!fadeEnabled && !autoCloseFar) return;

  const closeDist = Math.max(140, Math.min(480, Number(appConfig.toolbarCloseDistance) || 260));
  const startFadeDist = 30;
  let lastOp = 1;
  let prevDist = 0;
  let farSince = 0;

  const sendOp = (val) => {
    if (!toolbarWin || toolbarWin.isDestroyed()) return;
    const rounded = Math.round(val * 100) / 100;
    if (Math.abs(rounded - lastOp) < 0.02) return;
    lastOp = rounded;
    try {
      toolbarWin.webContents.send("toolbar-opacity", rounded);
    } catch (_) {}
  };

  toolbarProximityTimer = setInterval(() => {
    if (!toolbarWin || toolbarWin.isDestroyed()) {
      stopToolbarProximityTracker();
      return;
    }
    try {
      const pt = screen.getCursorScreenPoint();
      const b = toolbarWin.getBounds();
      let dist = 0;

      if (toolbarCurrentStyle === "radial") {
        const cx = b.x + b.width / 2;
        const cy = b.y + b.height - 156;
        const r = 148;
        const radialDist = Math.max(0, Math.hypot(pt.x - cx, pt.y - cy) - r);
        const inHintZone = pt.x >= b.x + 12 && pt.x <= b.x + b.width - 12 && pt.y >= b.y && pt.y <= b.y + 68;
        dist = inHintZone ? 0 : radialDist;
      } else {
        const dx = Math.max(b.x - pt.x, 0, pt.x - (b.x + b.width));
        const dy = Math.max(b.y - pt.y, 0, pt.y - (b.y + b.height));
        dist = Math.hypot(dx, dy);
      }

      const elapsed = Date.now() - toolbarOpenedAt;
      const movingToward = prevDist - dist > 4;
      prevDist = dist;

      // Первую секунду (900 мс) не закрываем и держим чётко видимым (если юзер резко дёрнул рукой после выделения)
      if (elapsed < 900) {
        farSince = 0;
        sendOp(dist <= startFadeDist || movingToward ? 1 : 0.9);
        return;
      }

      // Если курсор внутри или приближается к меню — мгновенно возвращаем 100% яркость
      if (dist <= startFadeDist || movingToward) {
        farSince = 0;
        sendOp(1);
        return;
      }

      // Если курсор ушёл за дистанцию автозакрытия и держится там >= 180 мс — закрываем
      if (autoCloseFar && dist >= closeDist) {
        if (!farSince) farSince = Date.now();
        if (Date.now() - farSince >= 180) {
          closeToolbarWindow();
          return;
        }
      } else {
        farSince = 0;
      }

      if (fadeEnabled) {
        const t = Math.min(1, (dist - startFadeDist) / Math.max(80, closeDist - startFadeDist));
        const nextOp = Math.max(0.24, 1 - t * 0.76);
        sendOp(nextOp);
      } else {
        sendOp(1);
      }
    } catch (_) {}
  }, 35);
}

function closeToolbarWindow() {
  stopToolbarProximityTracker();
  if (toolbarWin && !toolbarWin.isDestroyed()) {
    toolbarWin.close();
  }
  toolbarWin = null;
}

function openFloatingToolbar({ mode, text, cursor, sourceHwnd = "" }) {
  closeToolbarWindow();
  const btns = getToolbarButtonsConfig();
  const visibleCount = Object.values(btns).filter(Boolean).length || 1;
  const style = ["list", "radial", "compact"].includes(appConfig.toolbarStyle) ? appConfig.toolbarStyle : "list";
  toolbarCurrentStyle = style;
  toolbarOpenedAt = Date.now();

  let w = 276;
  let h = Math.min(480, Math.max(100, 48 + visibleCount * 35));
  let targetX = cursor.x + 8;
  let targetY = cursor.y + 10;

  if (style === "radial") {
    w = 324;
    h = 376;
    // Центрируем колесо GTA V прямо под курсором мыши для мгновенного свайпа к любому сектору
    targetX = Math.round(cursor.x - w / 2);
    targetY = Math.round(cursor.y - (h - 156));
  } else if (style === "compact") {
    w = Math.max(240, Math.min(420, visibleCount * 40 + 28));
    h = 128;
    targetX = Math.round(cursor.x - w / 2);
    targetY = Math.round(cursor.y + 14);
  }

  const bounds = clampBoundsToDisplay(targetX, targetY, w, h, cursor);

  toolbarWin = new BrowserWindow({
    ...bounds,
    title: "Vektor AI",
    frame: false,
    thickFrame: false,
    transparent: true,
    backgroundColor: "#00000000",
    resizable: false,
    maximizable: false,
    fullscreenable: false,
    skipTaskbar: true,
    alwaysOnTop: true,
    hasShadow: false,
    show: false,
    webPreferences: {
      preload: path.join(__dirname, "preload.js"),
      contextIsolation: true,
      nodeIntegration: false
    }
  });
  toolbarWin.setAlwaysOnTop(true, "screen-saver");
  stripNativeWindowFrame(toolbarWin);
  toolbarWin.loadFile(path.join(__dirname, "ui", "toolbar.html"));

  toolbarWin.webContents.once("did-finish-load", () => {
    if (toolbarWin && !toolbarWin.isDestroyed()) {
      toolbarWin.webContents.send("init-payload", {
        mode,
        text,
        sourceHwnd,
        balance: routerBalanceCache.value,
        toolbarStyle: style,
        toolbarShowSmartHints: appConfig.toolbarShowSmartHints !== false,
        toolbarShowBalance: appConfig.toolbarShowBalance !== false,
        toolbarButtons: btns,
        originCursor: cursor
      });
      toolbarWin.show();
      try { toolbarWin.focus(); } catch (_) {}
      startToolbarProximityTracker();
      fetchRouterBalance(false);
    }
  });

  toolbarWin.on("blur", () => {
    if (Date.now() - toolbarOpenedAt > 200) {
      closeToolbarWindow();
    }
  });
  toolbarWin.on("closed", () => {
    stopToolbarProximityTracker();
    toolbarWin = null;
  });
}

let textRewriteWin = null;
function openTextRewriteWindow({ text = "", mode = "spell", sourceHwnd = "", cursor = null } = {}) {
  if (textRewriteWin && !textRewriteWin.isDestroyed()) {
    try { textRewriteWin.close(); } catch (_) {}
    textRewriteWin = null;
  }
  const pt = cursor || screen.getCursorScreenPoint();
  const w = 516;
  const h = 456;
  const bounds = clampBoundsToDisplay(pt.x - Math.round(w / 2), pt.y - 40, w, h, pt);
  textRewriteWin = new BrowserWindow({
    ...bounds,
    title: "Vektor AI — Редактор текста",
    frame: false,
    thickFrame: false,
    transparent: true,
    backgroundColor: "#00000000",
    resizable: false,
    maximizable: false,
    fullscreenable: false,
    alwaysOnTop: true,
    hasShadow: false,
    show: false,
    icon: getAssetPath("icon.png"),
    webPreferences: {
      preload: path.join(__dirname, "preload.js"),
      contextIsolation: true,
      nodeIntegration: false
    }
  });
  textRewriteWin.setAlwaysOnTop(true, "screen-saver", 2);
  stripNativeWindowFrame(textRewriteWin);
  textRewriteWin.loadFile(path.join(__dirname, "ui", "text-rewrite.html"));
  textRewriteWin.webContents.once("did-finish-load", () => {
    if (textRewriteWin && !textRewriteWin.isDestroyed()) {
      textRewriteWin.webContents.send("init-payload", {
        text,
        initialMode: mode,
        sourceHwnd,
        theme: appConfig.theme || "aurora"
      });
      bringWindowAboveEverything(textRewriteWin, true);
    }
  });
  textRewriteWin.on("closed", () => { textRewriteWin = null; });
}

let pttWin = null;
let pttEscWatchProc = null;
let pttSendWatchProc = null;

function stopPttEscWatcher() {
  if (pttEscWatchProc) {
    try { pttEscWatchProc.kill(); } catch (_) {}
    pttEscWatchProc = null;
  }
}

function stopPttSendWatcher() {
  if (pttSendWatchProc) {
    try { pttSendWatchProc.kill(); } catch (_) {}
    pttSendWatchProc = null;
  }
}

function startPttEscWatcher() {
  stopPttEscWatcher();
  const exe = getHelperPath("ForegroundHelper.exe");
  if (!fs.existsSync(exe)) return;
  try {
    const child = spawn(exe, ["--watch-esc"], { windowsHide: true });
    pttEscWatchProc = child;
    let out = "";
    child.stdout.on("data", (buf) => {
      out += buf.toString("utf8");
      if (out.includes("ESC")) {
        if (pttEscWatchProc === child) pttEscWatchProc = null;
        if (pttWin && !pttWin.isDestroyed()) {
          try { pttWin.webContents.send("ptt-esc-cancel"); } catch (_) {}
        }
      }
    });
    child.on("close", () => {
      if (pttEscWatchProc === child) pttEscWatchProc = null;
    });
    child.on("error", () => {
      if (pttEscWatchProc === child) pttEscWatchProc = null;
    });
  } catch (_) {}
}

async function triggerPushToTalk() {
  if (pttWin && !pttWin.isDestroyed() && pttWin.isVisible()) {
    try { pttWin.webContents.send("ptt-toggle-stop"); } catch (_) {}
    return;
  }
  stopPttEscWatcher();
  stopPttSendWatcher();
  const fg = await getForegroundWindowInfo();
  const cursor = screen.getCursorScreenPoint();
  const wa = screen.getDisplayNearestPoint(cursor).workArea;
  const w = 520;
  const h = 114;
  const x = Math.round(wa.x + (wa.width - w) / 2);
  const y = Math.round(wa.y + wa.height - h - 22);
  pttWin = new BrowserWindow({
    x, y, width: w, height: h,
    title: "Vektor AI — Голосовая диктовка",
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
      preload: path.join(__dirname, "preload.js"),
      contextIsolation: true,
      nodeIntegration: false
    }
  });
  pttWin.setAlwaysOnTop(true, "screen-saver", 3);
  stripNativeWindowFrame(pttWin);
  pttWin.loadFile(path.join(__dirname, "ui", "ptt-overlay.html"));
  pttWin.webContents.once("did-finish-load", () => {
    if (pttWin && !pttWin.isDestroyed()) {
      pttWin.webContents.send("init-payload", {
        sourceHwnd: fg.hwnd || "",
        sourceProc: fg.processName || "",
        pttTarget: appConfig.pttTarget || "paste",
        pttInputMethod: appConfig.pttInputMethod || "paste",
        hotkey: getHotkeys().ptt || "F9",
        theme: appConfig.theme || "aurora"
      });
      // Показываем БЕЗ перехвата фокуса (showInactive + focusable:false) — чтобы в играх не закрывался открытый чат!
      try { pttWin.showInactive(); } catch (_) { pttWin.show(); }
      try { pttWin.setAlwaysOnTop(true, "screen-saver", 3); } catch (_) {}
      startPttEscWatcher();
    }
  });
  pttWin.on("closed", () => {
    stopPttEscWatcher();
    stopPttSendWatcher();
    pttWin = null;
  });
}

// ==================== ИГРОВОЙ ИИ-ШТУРМАН (helpers/game-copilot-runtime.js) ====================
const gameCopilotRuntime = createGameCopilotRuntime({
  appDir: __dirname,
  DEFAULT_DEEPSEEK_KEY,
  DEFAULT_DEEPSEEK_URL,
  DEFAULT_ROUTER_URL: DEFAULT_DEEPSEEK_URL,
  IS_DEV_LOG_RECEIVER,
  DEFAULT_HOTKEYS,
  getAppConfig: () => appConfig,
  getRouterBalanceCache: () => routerBalanceCache,
  getHotkeysPausedForCapture: () => hotkeysPausedForCapture,
  clipboardLiveRuntime: {
    isLiveClickThroughConflict: (normAcc) => clipboardLiveRuntime.isLiveClickThroughConflict(normAcc)
  },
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
});
// ==================== КАРТОЧКИ (ОБЪЯСНИТЬ / ПЕРЕВЕСТИ / КАРТИНКИ / F2 / F8) ====================
function dismissUndoWindow(destroyStashed = true) {
  if (!undoWin) return;
  const prevTargetId = undoWin._targetWinId;
  if (undoWin._timer) {
    clearTimeout(undoWin._timer);
    undoWin._timer = null;
  }
  if (!undoWin.isDestroyed()) undoWin.close();
  undoWin = null;

  if (destroyStashed && prevTargetId) {
    const meta = cardMeta.get(prevTargetId);
    if (meta && meta.stashed && !isHeldByLinkedOpenCard(meta)) {
      destroyCardPermanently(prevTargetId);
    }
  }
}

function isHeldByLinkedOpenCard(meta) {
  if (!meta) return false;
  if (meta.linkedGalleryId) {
    const g = cardMeta.get(meta.linkedGalleryId);
    if (g && !g.stashed && !g.destroyed && g.win && !g.win.isDestroyed()) return true;
  }
  if (meta.linkedExplainId) {
    const e = cardMeta.get(meta.linkedExplainId);
    if (e && !e.stashed && !e.destroyed && e.win && !e.win.isDestroyed()) return true;
  }
  return false;
}

function syncLinkedPairState(meta) {
  if (!meta) return;
  if (meta.linkedGalleryId) {
    const g = cardMeta.get(meta.linkedGalleryId);
    if (g && g.win && !g.win.isDestroyed()) {
      g.win.webContents.send("card-link-event", {
        kind: "explain-state",
        open: !meta.stashed && !meta.destroyed,
        canRestore: meta.stashed && !meta.destroyed
      });
    }
  }
  if (meta.linkedExplainId) {
    const e = cardMeta.get(meta.linkedExplainId);
    if (e && e.win && !e.win.isDestroyed()) {
      e.win.webContents.send("card-link-event", {
        kind: "gallery-state",
        open: !meta.stashed && !meta.destroyed,
        canRestore: meta.stashed && !meta.destroyed
      });
    }
  }
}

function destroyCardPermanently(winId) {
  const meta = cardMeta.get(winId);
  if (!meta || meta.destroyed) return;
  meta.destroyed = true;
  meta.stashed = false;
  cardMeta.delete(winId);

  if (meta.linkedExplainId) {
    const e = cardMeta.get(meta.linkedExplainId);
    if (e) {
      e.linkedGalleryId = null;
      syncLinkedPairState(e);
      if (e.stashed && !isHeldByLinkedOpenCard(e) && (!undoWin || undoWin._targetWinId !== e.winId)) {
        destroyCardPermanently(e.winId);
      }
    }
  }
  if (meta.linkedGalleryId) {
    const g = cardMeta.get(meta.linkedGalleryId);
    if (g) {
      g.linkedExplainId = null;
      syncLinkedPairState(g);
      if (g.stashed && !isHeldByLinkedOpenCard(g) && (!undoWin || undoWin._targetWinId !== g.winId)) {
        destroyCardPermanently(g.winId);
      }
    }
  }

  if (meta.win && !meta.win.isDestroyed()) {
    meta.win.destroy();
  }
}

function showUndoOrbForWindow(meta, bounds) {
  dismissUndoWindow(true);
  const orbSize = 96;
  const disp = screen.getDisplayNearestPoint({ x: bounds.x + bounds.width, y: bounds.y });
  const wa = disp.workArea;
  const x = Math.max(wa.x + 12, Math.min(bounds.x + bounds.width - orbSize + 4, wa.x + wa.width - orbSize - 12));
  const y = Math.max(wa.y + 12, Math.min(bounds.y + 4, wa.y + wa.height - orbSize - 12));

  undoWin = new BrowserWindow({
    x: Math.round(x),
    y: Math.round(y),
    width: orbSize,
    height: orbSize,
    title: "Vektor AI",
    frame: false,
    thickFrame: false,
    transparent: true,
    backgroundColor: "#00000000",
    resizable: false,
    maximizable: false,
    fullscreenable: false,
    movable: true,
    skipTaskbar: true,
    alwaysOnTop: true,
    hasShadow: false,
    webPreferences: {
      preload: path.join(__dirname, "preload.js"),
      contextIsolation: true,
      nodeIntegration: false
    }
  });
  undoWin._targetWinId = meta.winId;
  undoWin.setAlwaysOnTop(true, "screen-saver");
  stripNativeWindowFrame(undoWin);
  undoWin.loadFile(path.join(__dirname, "ui", "undo.html"));
  undoWin.webContents.once("did-finish-load", () => {
    if (undoWin && !undoWin.isDestroyed()) {
      undoWin.webContents.send("init-payload", { targetWinId: meta.winId, durationMs: 2800 });
    }
  });
}

function bringWindowAboveEverything(win, keepPinned = true) {
  if (!win || win.isDestroyed()) return;
  if (win.isMinimized()) win.restore();
  stripNativeWindowFrame(win);
  if (keepPinned) {
    win.setAlwaysOnTop(true, "screen-saver", 1);
  }
  win.show();
  win.moveTop();
  win.focus();
}

function stripNativeWindowFrame(_win) {
  // Исправлено нативно в Electron 39+ (PR #47386) через frame:false + thickFrame:false + transparent:true
}

function restoreStashedWindow(winId) {
  const meta = cardMeta.get(winId);
  if (!meta || meta.destroyed || !meta.win || meta.win.isDestroyed()) return;
  if (undoWin && undoWin._targetWinId === winId) {
    dismissUndoWindow(false);
  }
  meta.stashed = false;
  bringWindowAboveEverything(meta.win, meta.win.isAlwaysOnTop());
  syncLinkedPairState(meta);
}

function softCloseCardWindow(win) {
  if (!win || win.isDestroyed()) return;
  const meta = cardMeta.get(win.id);
  if (!meta) {
    win.close();
    return;
  }

  const bounds = win.getBounds();
  meta.stashed = true;
  win.hide();
  syncLinkedPairState(meta);

  if (!isHeldByLinkedOpenCard(meta)) {
    showUndoOrbForWindow(meta, bounds);
  }
}

function openCardWindow(payload, sourceWin = null) {
  const cursor = payload.cursor || screen.getCursorScreenPoint();
  const type = payload.type || "explain";

  // F8 окно — единственное со вкладками
  if (type === "agent") {
    return openAgentWindow();
  }

  // Если открываем галерею картинок из «Объяснить» и она уже существует — восстанавливаем/показываем её!
  if (type === "images" && sourceWin && !sourceWin.isDestroyed()) {
    const srcMeta = cardMeta.get(sourceWin.id);
    if (srcMeta && srcMeta.linkedGalleryId) {
      const existingG = cardMeta.get(srcMeta.linkedGalleryId);
      if (existingG && !existingG.destroyed && existingG.win && !existingG.win.isDestroyed()) {
        restoreStashedWindow(existingG.winId);
        return existingG.win;
      }
    }
  }

  const srcTextLen = String((payload && payload.text) || "").trim().length;
  const translateSz = srcTextLen > 600
    ? { w: 530, h: 480 }
    : (srcTextLen > 220
        ? { w: 495, h: 380 }
        : (srcTextLen > 60 ? { w: 455, h: 290 } : { w: 415, h: 225 }));
  const sizeMap = {
    translate: translateSz,
    explain: { w: 445, h: 470 },
    images: { w: 440, h: 460 },
    ocr_explain: { w: 445, h: 470 },
    ocr_ask: { w: 455, h: 485 },
    ocr_translate: { w: 445, h: 455 },
    ocr_excel: { w: 560, h: 495 },
    ocr_link: { w: 455, h: 400 },
    ocr_make_qr: { w: 430, h: 535 },
    ocr_elements: { w: 465, h: 440 }
  };
  const sz = sizeMap[type] || { w: 440, h: 450 };

  let startX = cursor.x + 8;
  let startY = cursor.y + 10;

  // Галерею картинок ставим аккуратно рядом с окном «Объяснить»
  if (type === "images" && sourceWin && !sourceWin.isDestroyed()) {
    const sb = sourceWin.getBounds();
    const disp = screen.getDisplayNearestPoint({ x: sb.x, y: sb.y });
    const wa = disp.workArea;
    if (sb.x + sb.width + 12 + sz.w <= wa.x + wa.width - 10) {
      startX = sb.x + sb.width + 12;
      startY = sb.y;
    } else if (sb.x - 12 - sz.w >= wa.x + 10) {
      startX = sb.x - sz.w - 12;
      startY = sb.y;
    } else {
      startX = sb.x + 28;
      startY = sb.y + 28;
    }
  }

  const bounds = clampBoundsToDisplay(startX, startY, sz.w, sz.h, cursor);
  const win = new BrowserWindow({
    ...bounds,
    minWidth: 296,
    minHeight: 146,
    title: "Vektor AI",
    frame: false,
    thickFrame: false,
    transparent: true,
    backgroundColor: "#00000000",
    resizable: false,
    maximizable: false,
    fullscreenable: false,
    skipTaskbar: false,
    alwaysOnTop: true,
    hasShadow: false,
    show: false,
    icon: getAssetPath("icon.png"),
    webPreferences: {
      preload: path.join(__dirname, "preload.js"),
      contextIsolation: true,
      nodeIntegration: false
    }
  });
  win.setAlwaysOnTop(true, "screen-saver", 1);
  stripNativeWindowFrame(win);
  win.loadFile(path.join(__dirname, "ui", "card.html"));

  const meta = {
    winId: win.id,
    win,
    type,
    query: payload.text || "",
    linkedGalleryId: null,
    linkedExplainId: null,
    stashed: false,
    destroyed: false
  };
  cardMeta.set(win.id, meta);

  // Связываем «Объяснить» <-> «Картинки» в обе стороны
  if (type === "images" && sourceWin && !sourceWin.isDestroyed()) {
    const srcMeta = cardMeta.get(sourceWin.id);
    if (srcMeta) {
      srcMeta.linkedGalleryId = win.id;
      meta.linkedExplainId = srcMeta.winId;
    }
  }

  win.webContents.once("did-finish-load", () => {
    if (!win.isDestroyed()) {
      win.webContents.send("init-payload", {
        ...payload,
        winId: win.id,
        balance: routerBalanceCache.value,
        config: {
          agentModel: appConfig.agentModel,
          geminiApiKey: appConfig.geminiApiKey
        }
      });
      bringWindowAboveEverything(win, true);
      syncLinkedPairState(meta);
      fetchRouterBalance(false);
    }
  });

  win.on("close", (ev) => {
    if (!isQuitting && !meta.destroyed && !meta.stashed) {
      ev.preventDefault();
      softCloseCardWindow(win);
    }
  });

  win.on("closed", () => {
    cardMeta.delete(meta.winId);
  });

  return win;
}

function applyAgentFullscreenIfConfigured(win, meta, waOverride = null) {
  if (!win || win.isDestroyed() || !meta) return false;
  if (!appConfig.f8StartFullscreen) return Boolean(meta.isFullscreen);
  if (meta.isFullscreen) return true;
  try {
    const curBounds = win.getBounds();
    const wa = waOverride || screen.getDisplayNearestPoint({
      x: Math.round(curBounds.x + curBounds.width / 2),
      y: Math.round(curBounds.y + curBounds.height / 2)
    }).workArea;
    if (!meta.normalBounds) {
      const nw = curBounds.width >= 356 ? curBounds.width : 460;
      const nh = curBounds.height >= 376 ? curBounds.height : Math.min(560, wa.height - 40);
      meta.normalBounds = {
        x: Math.round(wa.x + wa.width - nw - 22),
        y: Math.round(wa.y + wa.height - nh - 22),
        width: nw,
        height: nh
      };
    }
    meta.normalAlwaysOnTop = win.isAlwaysOnTop();
    meta.isFullscreen = true;
    win.setAlwaysOnTop(false, "normal", 0);
    win.setBounds({ x: wa.x, y: wa.y, width: wa.width, height: wa.height });
    stripNativeWindowFrame(win);
    return true;
  } catch (_) {
    return Boolean(meta.isFullscreen);
  }
}

function openAgentWindow(prewarmOnly = false, opts = {}) {
  const keepCurrentTab = Boolean(opts && opts.keepCurrentTab);
  if (agentWin && !agentWin.isDestroyed()) {
    if (prewarmOnly) return agentWin;
    const meta = cardMeta.get(agentWin.id);
    if (meta && meta.prewarmed) {
      meta.prewarmed = false;
      const cursor = screen.getCursorScreenPoint();
      const wa = screen.getDisplayNearestPoint(cursor).workArea;
      try {
        const b = agentWin.getBounds();
        const w = b.width || Math.min(560, wa.width - 32);
        const h = b.height || Math.min(600, wa.height - 40);
        agentWin.setBounds({
          x: Math.round(wa.x + wa.width - w - 22),
          y: Math.round(wa.y + wa.height - h - 22),
          width: w,
          height: h
        });
      } catch (_) {}
      const isFs = applyAgentFullscreenIfConfigured(agentWin, meta, wa);
      if (meta.loaded) {
        bringWindowAboveEverything(agentWin, !isFs);
        try {
          agentWin.webContents.send("agent-opened", { freshChat: !keepCurrentTab, isFullscreen: isFs, pinned: agentWin.isAlwaysOnTop() });
        } catch (_) {}
        fetchRouterBalance(false);
      }
      return agentWin;
    }
    if (meta && meta.stashed) {
      restoreStashedWindow(agentWin.id);
    } else {
      if (agentWin.isMinimized()) agentWin.restore();
      bringWindowAboveEverything(agentWin, agentWin.isAlwaysOnTop());
    }
    const isFs = applyAgentFullscreenIfConfigured(agentWin, meta);
    if (meta && meta.loaded) {
      try {
        agentWin.webContents.send("agent-opened", { freshChat: !keepCurrentTab, isFullscreen: isFs, pinned: agentWin.isAlwaysOnTop() });
      } catch (_) {}
    }
    return agentWin;
  }

  const cursor = screen.getCursorScreenPoint();
  const disp = screen.getDisplayNearestPoint(cursor);
  const wa = disp.workArea;
  const w = Math.min(560, wa.width - 32);
  const h = Math.min(600, wa.height - 40);

  agentWin = new BrowserWindow({
    x: wa.x + wa.width - w - 22,
    y: wa.y + wa.height - h - 22,
    width: w,
    height: h,
    minWidth: 480,
    minHeight: 376,
    title: "Vektor AI",
    frame: false,
    thickFrame: false,
    transparent: true,
    backgroundColor: "#00000000",
    resizable: false,
    maximizable: false,
    fullscreenable: false,
    alwaysOnTop: true,
    hasShadow: false,
    show: false,
    icon: getAssetPath("icon.png"),
    webPreferences: {
      preload: path.join(__dirname, "preload.js"),
      contextIsolation: true,
      nodeIntegration: false
    }
  });
  agentWin.setAlwaysOnTop(true, "screen-saver", 1);
  stripNativeWindowFrame(agentWin);
  agentWin.loadFile(path.join(__dirname, "ui", "card.html"));

  const meta = {
    winId: agentWin.id,
    win: agentWin,
    type: "agent",
    linkedGalleryId: null,
    linkedExplainId: null,
    stashed: false,
    destroyed: false,
    prewarmed: Boolean(prewarmOnly),
    loaded: false,
    isFullscreen: false,
    normalBounds: null,
    normalAlwaysOnTop: true
  };
  cardMeta.set(agentWin.id, meta);

  agentWin.webContents.once("did-finish-load", () => {
    meta.loaded = true;
    if (agentWin && !agentWin.isDestroyed()) {
      const startFs = !meta.prewarmed && Boolean(appConfig.f8StartFullscreen);
      if (startFs) {
        applyAgentFullscreenIfConfigured(agentWin, meta, wa);
      }
      agentWin.webContents.send("init-payload", {
        type: "agent",
        winId: agentWin.id,
        balance: routerBalanceCache.value,
        isFullscreen: Boolean(meta.isFullscreen),
        config: {
          agentModel: appConfig.agentModel || DEFAULT_GEMINI_MODEL,
          previousAgentModel: appConfig.previousAgentModel || "",
          geminiApiKey: appConfig.geminiApiKey || "",
          hasGoogleKey: Boolean((appConfig.geminiApiKey || "").trim()),
          hasRouterKey: Boolean((appConfig.deepseekApiKey || "").trim() || DEFAULT_DEEPSEEK_KEY),
          googleModels: getEnabledGoogleModelsForUi(),
          pcAgentEnabled: appConfig.pcAgentEnabled !== false,
          agentPermissionMode: appConfig.agentPermissionMode === "turbo" ? "turbo" : "standard",
          isAdmin: isAppRunningAsAdmin,
          agentProEnabled: Boolean(appConfig.agentProEnabled),
          agentProDisclaimerAccepted: Boolean(appConfig.agentProDisclaimerAccepted),
          agentProConfig: getAgentProConfigNormalized(),
          agentProStats: appConfig.agentProStats || { runs: 0, totalRub: 0, lastCosts: [] },
          localScriptsEnabled: appConfig.localScriptsEnabled !== false,
          spellCheckEnabled: Boolean(appConfig.spellCheckEnabled),
          spellCheckAuto: Boolean(appConfig.spellCheckAuto),
          autoOpenCreatedFiles: Boolean(appConfig.autoOpenCreatedFiles),
          ollamaThinkMode: appConfig.ollamaThinkMode === "on" ? "on" : "off",
          ollamaNumCtx: appConfig.ollamaNumCtx === "auto" || [4096, 8192, 12288, 16384, 32768].includes(Number(appConfig.ollamaNumCtx)) ? appConfig.ollamaNumCtx : "auto",
          f8StartFullscreen: Boolean(appConfig.f8StartFullscreen),
          voiceInputMode: appConfig.voiceInputMode || "routerai",
          voiceIntroSeen: Boolean(appConfig.voiceIntroSeen),
          theme: appConfig.theme || "aurora",
        squareFrames: Boolean(appConfig.squareFrames),
          gameCopilotOutput: gameCopilot.normalizeOutputMode(appConfig.gameCopilotOutput),
          gameCopilotAutoHideSec: gameCopilot.normalizeAutoHideSec(appConfig.gameCopilotAutoHideSec),
          gameCopilotModel: gameCopilot.resolveCopilotModel(appConfig.gameCopilotModel),
          gameCopilotSniperModel: gameCopilot.normalizeSniperModelSetting(appConfig.gameCopilotSniperModel),
          gameCopilotPosition: gameCopilot.normalizePosition(appConfig.gameCopilotPosition),
          gameCopilotFontSize: gameCopilot.normalizeFontSize(appConfig.gameCopilotFontSize),
          gameCopilotVoice: gameCopilot.normalizeVoice(appConfig.gameCopilotVoice),
          gameCopilotTypingSpeed: gameCopilot.normalizeTypingSpeed(appConfig.gameCopilotTypingSpeed),
          gameCopilotMarkerColor: gameCopilot.normalizeMarkerColor(appConfig.gameCopilotMarkerColor),
          gameCopilotInputMode: gameCopilot.normalizeInputMode(appConfig.gameCopilotInputMode),
          automationsRespectFullscreen: appConfig.automationsRespectFullscreen !== false,
          favoriteModels: getFavoriteModelsList(),
          customProviders: (appConfig.customProviders || []).map((c) => ({ id: c.id, name: c.name, model: c.model, apiUrl: c.apiUrl }))
        }
      });
      if (!meta.prewarmed) {
        bringWindowAboveEverything(agentWin, !meta.isFullscreen);
        fetchRouterBalance(true);
      }
    }
  });

  agentWin.on("close", (ev) => {
    if (!isQuitting && !meta.destroyed && !meta.stashed) {
      ev.preventDefault();
      softCloseCardWindow(agentWin);
    }
  });

  agentWin.on("closed", () => {
    setAgentProGlobalEsc(false);
    hideAgentProHudNow();
    cardMeta.delete(meta.winId);
    agentWin = null;
  });
  agentWin.on("blur", () => {
    if (agentProState.escRegistered) {
      updateAgentProHud({ text: "Работаю в фоне", forceShow: true });
    }
  });
  agentWin.on("minimize", () => {
    if (agentProState.escRegistered) {
      updateAgentProHud({ text: "Работаю в фоне", forceShow: true });
    }
  });
  agentWin.on("focus", () => {
    if (agentProState.escRegistered || agentProState.hudInteractive) {
      hideAgentProHudNow();
    }
  });

  return agentWin;
}

// Орфография и грамматика (0 ₽) вынесены в helpers/spell-check.js

// ==================== СТАТИСТИКА ЭКОНОМИИ (0 ₽ СКРИПТЫ И ОРФОГРАФИЯ) ====================
function getCurrentMonthKey() {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`;
}

function getSavingsSnapshot() {
  const mk = getCurrentMonthKey();
  const st = (appConfig.savingsStats && typeof appConfig.savingsStats === "object")
    ? { ...appConfig.savingsStats }
    : { scriptsTotal: 0, spellTotal: 0, monthKey: mk, scriptsMonth: 0, spellMonth: 0 };
  if (st.monthKey !== mk) {
    st.monthKey = mk;
    st.scriptsMonth = 0;
    st.spellMonth = 0;
  }
  const monthTotal = (Number(st.scriptsMonth) || 0) + (Number(st.spellMonth) || 0);
  const allTotal = (Number(st.scriptsTotal) || 0) + (Number(st.spellTotal) || 0);
  // Средняя экономия ~0,025 ₽ за каждый запрос, выполненный бесплатно без вызова платной ИИ-модели
  return {
    monthKey: mk,
    scriptsMonth: Number(st.scriptsMonth) || 0,
    spellMonth: Number(st.spellMonth) || 0,
    scriptsTotal: Number(st.scriptsTotal) || 0,
    spellTotal: Number(st.spellTotal) || 0,
    monthTotal,
    allTotal,
    monthSavedRub: Number((monthTotal * 0.025).toFixed(2)),
    allSavedRub: Number((allTotal * 0.025).toFixed(2))
  };
}

function recordZeroRubSaving(kind) {
  const mk = getCurrentMonthKey();
  const st = (appConfig.savingsStats && typeof appConfig.savingsStats === "object")
    ? appConfig.savingsStats
    : { scriptsTotal: 0, spellTotal: 0, monthKey: mk, scriptsMonth: 0, spellMonth: 0 };
  if (st.monthKey !== mk) {
    st.monthKey = mk;
    st.scriptsMonth = 0;
    st.spellMonth = 0;
  }
  if (kind === "script") {
    st.scriptsTotal = (Number(st.scriptsTotal) || 0) + 1;
    st.scriptsMonth = (Number(st.scriptsMonth) || 0) + 1;
  } else if (kind === "spell") {
    st.spellTotal = (Number(st.spellTotal) || 0) + 1;
    st.spellMonth = (Number(st.spellMonth) || 0) + 1;
  }
  appConfig.savingsStats = st;
  saveConfig();
  broadcastToAllWindows("savings-updated", getSavingsSnapshot());
}

// Переписывание текста через быструю ИИ-модель в стиле: polite / shorter / formal / clear
async function rewriteTextWithAi(inputText, style = "polite") {
  const before = String(inputText || "").trim();
  if (!before) return { ok: false, error: "Пустой текст" };
  const creds = getActiveRuGatewayCreds();
  const apiKey = creds.apiKey;
  const apiUrl = creds.apiUrl;
  if (!apiKey) {
    return {
      ok: false,
      errorCode: "ROUTERAI_KEY_MISSING",
      error: `Для переписывания через ИИ нужно привязать API-ключ ${creds.meta.name} (вкладка «Агрегаторы ИИ»).`
    };
  }
  const reqModel = ruGateways.normalizeModelIdForGateway(DEFAULT_DEEPSEEK_MODEL, creds.id);
  const prompts = {
    polite: "Перепиши этот текст вежливее, дружелюбнее и тактичнее, сохранив точный смысл и язык оригинала. Верни ТОЛЬКО готовый текст без кавычек и комментариев.",
    shorter: "Сократи этот текст, сделав его максимально лаконичным и ясным, без потери главного смысла и на языке оригинала. Верни ТОЛЬКО готовый текст без кавычек и комментариев.",
    formal: "Перепиши этот текст в грамотном деловом / официальном стиле на языке оригинала. Верни ТОЛЬКО готовый текст без кавычек и комментариев.",
    clear: "Исправь ошибки и улучши формулировку этого текста, сделав его живым, понятным и естественным на языке оригинала. Верни ТОЛЬКО готовый текст без кавычек и комментариев."
  };
  const sys = prompts[style] || prompts.clear;
  try {
    const r = await fetch(apiUrl, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${apiKey}` },
      body: JSON.stringify({
        model: reqModel,
        stream: false,
        temperature: 0.35,
        max_tokens: 1800,
        messages: [
          { role: "system", content: sys },
          { role: "user", content: before }
        ],
        ...(creds.meta.supportsReasoningParam ? { reasoning: { enabled: false } } : {})
      }),
      signal: AbortSignal.timeout(14000)
    });
    const j = await r.json().catch(() => null);
    const out = String(j?.choices?.[0]?.message?.content || "").trim();
    if (r.status === 401) {
      return {
        ok: false,
        errorCode: "ROUTERAI_KEY_INVALID",
        error: `API-ключ ${creds.meta.name} недействителен (401). Проверьте ключ в разделе «Агрегаторы ИИ».`
      };
    }
    if (!r.ok || !out) return { ok: false, error: "Не удалось переписать текст через ИИ" };
    return { ok: true, before, after: out };
  } catch (e) {
    return { ok: false, error: (e && e.message) || "Ошибка сети" };
  }
}

// Опциональное улучшение формулировки через быструю ИИ-модель (по кнопке в окне «До / После»)
async function polishTextWithAi(inputText) {
  const before = String(inputText || "").trim();
  if (!before) return { ok: false, error: "Пустой текст" };
  const creds = getActiveRuGatewayCreds();
  const apiKey = creds.apiKey;
  const apiUrl = creds.apiUrl;
  if (!apiKey) {
    return {
      ok: false,
      errorCode: "ROUTERAI_KEY_MISSING",
      error: `Для переписывания через ИИ нужно привязать API-ключ ${creds.meta.name} (вкладка «Агрегаторы ИИ»).`
    };
  }
  const reqModel = ruGateways.normalizeModelIdForGateway(DEFAULT_DEEPSEEK_MODEL, creds.id);
  const sys = "Ты корректор русского и английского языка. Исправь все орфографические, грамматические, пунктуационные ошибки, опечатки и раскладку клавиатуры. Сохрани смысл и стиль, не добавляй ничего от себя. Верни ТОЛЬКО исправленный текст без кавычек и пояснений.";
  try {
    const r = await fetch(apiUrl, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${apiKey}` },
      body: JSON.stringify({
        model: reqModel,
        stream: false,
        temperature: 0.1,
        max_tokens: 1500,
        messages: [
          { role: "system", content: sys },
          { role: "user", content: before }
        ],
        ...(creds.meta.supportsReasoningParam ? { reasoning: { enabled: false } } : {})
      }),
      signal: AbortSignal.timeout(12000)
    });
    const j = await r.json().catch(() => null);
    const out = String(j?.choices?.[0]?.message?.content || "").trim();
    if (r.status === 401) {
      return {
        ok: false,
        errorCode: "ROUTERAI_KEY_INVALID",
        error: `API-ключ ${creds.meta.name} недействителен (401). Проверьте ключ в разделе «Агрегаторы ИИ».`
      };
    }
    if (!r.ok || !out) return { ok: false, error: "Не удалось улучшить текст через ИИ" };
    return { ok: true, before, after: out };
  } catch (e) {
    return { ok: false, error: (e && e.message) || "Ошибка сети" };
  }
}

// ==================== ТРЕКЕР ЛИМИТОВ API-КЛЮЧЕЙ (helpers/api-limits-tracker.js) ====================
const {
  saveApiLimitsStore,
  resetApiLimitsStoreCache,
  resolveApiLimitTarget,
  getOrCreateLimitBucket,
  buildApiLimitSnapshot,
  broadcastApiLimits,
  recordApiLimitSuccess,
  recordApiLimit429,
  recalcApiLimitsFromChats,
  probeApiLimitsFromProvider
} = createApiLimitsTracker({
  apiLimits,
  DEFAULT_GEMINI_KEY,
  getAppConfig: () => appConfig,
  getApiLimitsFilePath,
  broadcastToAllWindows,
  loadSavedAgentChats
});

// ==================== IPC: ПЕРЕВОД, КАРТИНКИ, СТРИМИНГ ИИ ====================
const clipboardLiveRuntime = createClipboardLiveRuntime({
  appDir: __dirname,
  DEFAULT_DEEPSEEK_KEY,
  DEFAULT_DEEPSEEK_URL,
  DEFAULT_ROUTER_URL: DEFAULT_DEEPSEEK_URL,
  getAppConfig: () => appConfig,
  getRouterBalanceCache: () => routerBalanceCache,
  getRouterModelsCache: () => routerModelsCache,
  getIsSystemSuspendedOrLocked: () => isSystemSuspendedOrLocked,
  cardMeta,
  getHelperPath,
  getAssetPath,
  friendlyModelName,
  addBalanceHistoryEntry,
  fetchRouterBalance,
  fetchRouterModelsCatalog: (...args) => fetchRouterModelsCatalog(...args),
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
});

function setupIpc() {
  ipcMain.handle("tray-menu-get-state", () => buildTrayMenuState());
  ipcMain.on("tray-menu-close", () => hideCustomTrayMenu());
  ipcMain.on("tray-menu-action", (_ev, { action } = {}) => executeTrayMenuAction(action));
  ipcMain.on("tray-menu-resize", (_ev, { height, seq } = {}) => {
    if (!trayMenuWin || trayMenuWin.isDestroyed()) return;
    const h = Math.round(Number(height) || 0);
    if (!isFinite(h) || h < 120 || h > 1200) return;
    trayMenuExactHeight = h;

    if (trayMenuPendingReveal && (!seq || trayMenuPendingReveal.seq === seq) && !trayMenuPendingReveal.done) {
      const pending = trayMenuPendingReveal;
      pending.done = true;
      trayMenuPendingReveal = null;
      if (trayMenuShowTimer) {
        clearTimeout(trayMenuShowTimer);
        trayMenuShowTimer = null;
      }
      const waitMore = Math.max(0, 36 - (Date.now() - pending.startedAt));
      if (waitMore > 0) {
        trayMenuShowTimer = setTimeout(() => {
          trayMenuShowTimer = null;
          revealCustomTrayMenuNow(trayMenuWin, pending.anchorPt, h);
        }, waitMore);
      } else {
        revealCustomTrayMenuNow(trayMenuWin, pending.anchorPt, h);
      }
      return;
    }

    if (trayMenuWin.isVisible()) {
      positionTrayMenuBounds(trayMenuWin, trayMenuLastAnchor, 306, h);
    }
  });

  // Плавающий мини-док: позиция, перетаскивание, вертикальный прилипающий режим у правого края
  let dockAnchorRect = null; // { x, y, w, h, dockedRight }

  function getDockAnchorState() {
    const disp = (dockWin && !dockWin.isDestroyed())
      ? screen.getDisplayMatching(dockWin.getBounds())
      : screen.getPrimaryDisplay();
    const wa = disp.workArea;
    const b = (dockWin && !dockWin.isDestroyed()) ? dockWin.getBounds() : { x: wa.x + 10, y: wa.y + wa.height - 48, width: 148, height: 40 };
    const saved = (appConfig.dockPosition && typeof appConfig.dockPosition === "object") ? appConfig.dockPosition : null;
    const dockedRight = Boolean(dockAnchorRect ? dockAnchorRect.dockedRight : (saved && saved.dockedRight));
    const ref = dockAnchorRect || { x: b.x, y: b.y, w: b.width, h: b.height, dockedRight };
    const centerX = ref.x + ref.w / 2;
    const centerY = ref.y + ref.h / 2;
    return {
      x: ref.x,
      y: ref.y,
      dockedRight,
      nearTop: centerY < wa.y + wa.height * 0.48,
      nearRight: dockedRight || centerX > wa.x + wa.width * 0.56,
      workArea: wa
    };
  }

  ipcMain.handle("dock-get-layout", () => getDockAnchorState());

  ipcMain.handle("dock-drag-move", (_ev, { offsetX, offsetY, pillW, pillH, verticalW, verticalH, wasDockedRight } = {}) => {
    if (!dockWin || dockWin.isDestroyed()) return null;
    // Берём реальные системные координаты курсора (устойчиво при любом DPI и при смене размера окна)
    const pt = screen.getCursorScreenPoint();
    const wa = screen.getDisplayNearestPoint(pt).workArea;
    const pw = Math.max(40, Math.round(Number(pillW) || 152));
    const ph = Math.max(36, Math.round(Number(pillH) || 40));
    const vw = Math.max(38, Math.round(Number(verticalW) || 44));
    const vh = Math.max(80, Math.round(Number(verticalH) || 150));

    // Единая метрика расстояния курсора от правого края с широким гистерезисом (42px вход / 115px выход) — полностью исключает дёрганье!
    const distFromRight = (wa.x + wa.width) - pt.x;
    let dockedRight = Boolean(wasDockedRight);
    if (!dockedRight && distFromRight <= 42) {
      dockedRight = true;
    } else if (dockedRight && distFromRight >= 115) {
      dockedRight = false;
    }

    const targetW = dockedRight ? vw : pw;
    const targetH = dockedRight ? vh : ph;
    const clampedX = dockedRight
      ? (wa.x + wa.width - targetW - 6)
      : Math.max(wa.x + 6, Math.min(Math.round(pt.x - Math.min(pw - 12, Math.max(8, Number(offsetX) || pw / 2))), wa.x + wa.width - targetW - 6));
    const clampedY = dockedRight
      ? Math.max(wa.y + 6, Math.min(Math.round(pt.y - targetH / 2), wa.y + wa.height - targetH - 6))
      : Math.max(wa.y + 6, Math.min(Math.round(pt.y - Math.min(ph - 8, Math.max(6, Number(offsetY) || ph / 2))), wa.y + wa.height - targetH - 6));

    dockAnchorRect = { x: clampedX, y: clampedY, w: targetW, h: targetH, dockedRight };
    try {
      const cur = dockWin.getBounds();
      if (cur.x !== clampedX || cur.y !== clampedY || cur.width !== targetW || cur.height !== targetH) {
        dockWin.setBounds({ x: clampedX, y: clampedY, width: targetW, height: targetH });
      }
    } catch (_) {}

    return {
      x: clampedX,
      y: clampedY,
      dockedRight,
      nearTop: (clampedY + targetH / 2) < wa.y + wa.height * 0.48,
      nearRight: dockedRight || (clampedX + targetW / 2) > wa.x + wa.width * 0.56
    };
  });

  ipcMain.handle("dock-drag-end", (_ev, pos = {}) => {
    if (!dockWin || dockWin.isDestroyed()) return { ok: false };
    const b = dockWin.getBounds();
    const dockedRight = Boolean(pos.dockedRight);
    dockAnchorRect = { x: b.x, y: b.y, w: b.width, h: b.height, dockedRight };
    appConfig.dockPosition = { x: b.x, y: b.y, dockedRight };
    saveConfig();
    return { ok: true, position: appConfig.dockPosition };
  });

  ipcMain.handle("dock-set-layout", (_ev, { expanded, width, height, pillW, pillH } = {}) => {
    if (!dockWin || dockWin.isDestroyed()) return null;
    const cur = dockWin.getBounds();
    const wa = screen.getDisplayMatching(cur).workArea;
    const saved = (appConfig.dockPosition && typeof appConfig.dockPosition === "object") ? appConfig.dockPosition : null;
    const dockedRight = Boolean(dockAnchorRect ? dockAnchorRect.dockedRight : (saved && saved.dockedRight));

    if (!dockAnchorRect) {
      dockAnchorRect = {
        x: saved && typeof saved.x === "number" ? saved.x : cur.x,
        y: saved && typeof saved.y === "number" ? saved.y : cur.y,
        w: Math.max(40, Math.round(Number(pillW) || cur.width)),
        h: Math.max(36, Math.round(Number(pillH) || cur.height)),
        dockedRight
      };
    }

    const w = Math.min(wa.width - 16, Math.max(40, Math.round(Number(width) || 148)));
    const h = Math.min(wa.height - 16, Math.max(36, Math.round(Number(height) || 40)));

    const nearTop = (dockAnchorRect.y + dockAnchorRect.h / 2) < wa.y + wa.height * 0.48;
    const nearRight = dockedRight || (dockAnchorRect.x + dockAnchorRect.w / 2) > wa.x + wa.width * 0.56;

    let nx;
    let ny;
    if (!expanded) {
      dockAnchorRect.w = w;
      dockAnchorRect.h = h;
      nx = dockedRight
        ? (wa.x + wa.width - w - 6)
        : Math.max(wa.x + 6, Math.min(dockAnchorRect.x, wa.x + wa.width - w - 6));
      ny = Math.max(wa.y + 6, Math.min(dockAnchorRect.y, wa.y + wa.height - h - 6));
      dockAnchorRect.x = nx;
      dockAnchorRect.y = ny;
    } else if (dockedRight) {
      nx = wa.x + wa.width - w - 6;
      const desiredY = nearTop
        ? dockAnchorRect.y
        : (dockAnchorRect.y + dockAnchorRect.h - h);
      ny = Math.max(wa.y + 6, Math.min(desiredY, wa.y + wa.height - h - 6));
    } else {
      const desiredX = nearRight
        ? (dockAnchorRect.x + dockAnchorRect.w - w)
        : dockAnchorRect.x;
      const desiredY = nearTop
        ? dockAnchorRect.y
        : (dockAnchorRect.y + dockAnchorRect.h - h);
      nx = Math.max(wa.x + 6, Math.min(desiredX, wa.x + wa.width - w - 6));
      ny = Math.max(wa.y + 6, Math.min(desiredY, wa.y + wa.height - h - 6));
    }

    try {
      if (cur.x !== nx || cur.y !== ny || cur.width !== w || cur.height !== h) {
        dockWin.setBounds({ x: Math.round(nx), y: Math.round(ny), width: w, height: h });
      }
    } catch (_) {}

    return { x: Math.round(nx), y: Math.round(ny), dockedRight, nearTop, nearRight };
  });
  ipcMain.handle("get-router-balance", async (_ev, { force }) => fetchRouterBalance(Boolean(force)));
  ipcMain.handle("spellcheck-text", async (_ev, { text } = {}) => {
    const res = await runSpellCheckScript(text);
    if (res && res.ok && String(text || "").trim()) recordZeroRubSaving("spell");
    return res;
  });
  ipcMain.handle("spellcheck-polish-ai", async (_ev, { text } = {}) => polishTextWithAi(text));
  ipcMain.on("open-text-rewrite", (_ev, payload = {}) => openTextRewriteWindow(payload));
  ipcMain.handle("rewrite-text-ai", async (_ev, { text, style } = {}) => rewriteTextWithAi(text, style));
  ipcMain.handle("paste-text-to-window", async (_ev, { text, hwnd, method, keepVisible } = {}) => {
    const clean = String(text || "");
    if (!clean) return { ok: false };
    clipboard.writeText(clean);
    // Сначала прячем окно F9 (если не запрошен предпросмотр с авто-Enter в игре)
    if (!keepVisible && pttWin && !pttWin.isDestroyed() && pttWin.isVisible()) {
      try { pttWin.hide(); } catch (_) {}
      await new Promise((r) => setTimeout(r, 45));
    }
    const exe = getHelperPath("ForegroundHelper.exe");
    const targetH = String(hwnd || "0");
    if (fs.existsSync(exe)) {
      const useType = method === "type";
      const helperArgs = useType
        ? ["--type", targetH, Buffer.from(clean, "utf8").toString("base64")]
        : ["--paste", targetH];
      const timeoutMs = useType ? Math.max(4000, Math.min(25000, clean.length * 25 + 2000)) : 2500;
      await new Promise((resolve) => {
        execFile(exe, helperArgs, { windowsHide: true, timeout: timeoutMs }, () => resolve());
      });
      return { ok: true, pasted: true, method: useType ? "type" : "paste" };
    }
    return { ok: true, pasted: false };
  });
  ipcMain.handle("ptt-game-autosend-wait", async (_ev, { hwnd, delayMs = 3000 } = {}) => {
    stopPttEscWatcher();
    stopPttSendWatcher();
    const exe = getHelperPath("ForegroundHelper.exe");
    if (!fs.existsSync(exe)) return { ok: false, result: "NO_HELPER" };
    const targetH = String(hwnd || "0");
    const safeDelay = Math.max(500, Math.min(15000, Number(delayMs) || 3000));
    return await new Promise((resolve) => {
      let settled = false;
      const done = (result) => {
        if (settled) return;
        settled = true;
        resolve({ ok: true, result });
      };
      try {
        const child = spawn(exe, ["--watch-send", targetH, String(safeDelay)], { windowsHide: true });
        pttSendWatchProc = child;
        let out = "";
        child.stdout.on("data", (buf) => { out += buf.toString("utf8"); });
        child.on("close", () => {
          if (pttSendWatchProc === child) pttSendWatchProc = null;
          const t = out.trim();
          if (t.includes("ESC")) return done("ESC");
          if (t.includes("ENTER")) return done("ENTER");
          if (t.includes("BLUR")) return done("BLUR");
          if (t.includes("SENT")) return done("SENT");
          done("CANCELLED");
        });
        child.on("error", () => {
          if (pttSendWatchProc === child) pttSendWatchProc = null;
          done("CANCELLED");
        });
      } catch (_) {
        done("CANCELLED");
      }
    });
  });
  ipcMain.handle("ptt-game-autosend-cancel", async () => {
    stopPttSendWatcher();
    return { ok: true };
  });
  ipcMain.handle("ptt-game-autosend-now", async (_ev, { hwnd } = {}) => {
    stopPttEscWatcher();
    stopPttSendWatcher();
    const exe = getHelperPath("ForegroundHelper.exe");
    if (!fs.existsSync(exe)) return { ok: false };
    const targetH = String(hwnd || "0");
    await new Promise((resolve) => {
      execFile(exe, ["--enter", targetH], { windowsHide: true, timeout: 2500 }, () => resolve());
    });
    return { ok: true, result: "SENT" };
  });
  ipcMain.handle("ptt-send-to-agent", async (_ev, { text } = {}) => {
    const clean = String(text || "").trim();
    if (!clean) return { ok: false };
    const win = openAgentWindow(false, { keepCurrentTab: true });
    if (!win || win.isDestroyed()) return { ok: false };
    const sendNow = () => {
      if (win && !win.isDestroyed()) {
        try { bringWindowAboveEverything(win, !cardMeta.get(win.id)?.isFullscreen); } catch (_) {}
        win.webContents.send("agent-new-chat-insert", { text: clean, autoSend: true });
      }
    };
    const meta = cardMeta.get(win.id);
    if (meta && meta.loaded) sendNow();
    else win.webContents.once("did-finish-load", () => setTimeout(sendNow, 100));
    return { ok: true };
  });
  ipcMain.handle("savings-stats-get", () => getSavingsSnapshot());
  ipcMain.on("pomodoro-notify", (_ev, { title, body } = {}) => {
    try {
      if (Notification.isSupported()) {
        new Notification({
          title: String(title || "⏱ Vektor AI — Помодоро"),
          body: String(body || "Сессия завершена!"),
          icon: getAssetPath("icon.png")
        }).show();
      }
    } catch (_) {}
  });
  ipcMain.handle("backup-export-zip", async (ev, { includeKeys = false } = {}) => {
    try {
      const parentWin = BrowserWindow.fromWebContents(ev.sender) || undefined;
      const d = new Date();
      const stamp = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
      const res = await dialog.showSaveDialog(parentWin, {
        title: "Экспорт резервной копии Vektor AI (ZIP)",
        defaultPath: path.join(app.getPath("desktop"), `VektorAI-Backup-${stamp}.zip`),
        filters: [{ name: "ZIP-архив (*.zip)", extensions: ["zip"] }]
      });
      if (res.canceled || !res.filePath) return { ok: false, canceled: true };

      const userDir = app.getPath("userData");
      const cfgCopy = JSON.parse(JSON.stringify(appConfig));
      if (!includeKeys) {
        cfgCopy.deepseekApiKey = "";
        cfgCopy.geminiApiKey = "";
        cfgCopy.ruGatewayKeys = { routerai: "", polza: "", aitunnel: "" };
        cfgCopy.savedKeyBackups = [];
        if (Array.isArray(cfgCopy.customProviders)) {
          cfgCopy.customProviders = cfgCopy.customProviders.map((cp) => ({ ...cp, apiKey: "" }));
        }
      }
      const files = [
        { name: "meta.json", data: JSON.stringify({ app: "Vektor AI", version: app.getVersion(), exportedAt: new Date().toISOString(), includesKeys: Boolean(includeKeys) }, null, 2) },
        { name: "config.json", data: JSON.stringify(cfgCopy, null, 2) }
      ];
      for (const fname of ["agent-chats.json", "balance-history.json", "api-limits.json"]) {
        const fp = path.join(userDir, fname);
        if (fs.existsSync(fp)) {
          files.push({ name: fname, data: fs.readFileSync(fp) });
        }
      }
      const zipBuf = buildMinimalZipBuffer(files);
      fs.writeFileSync(res.filePath, zipBuf);
      return { ok: true, filePath: res.filePath, filesCount: files.length, includesKeys: Boolean(includeKeys) };
    } catch (e) {
      return { ok: false, error: (e && e.message) || "Ошибка экспорта ZIP" };
    }
  });
  ipcMain.handle("backup-import-zip", async (ev) => {
    try {
      const parentWin = BrowserWindow.fromWebContents(ev.sender) || undefined;
      const res = await dialog.showOpenDialog(parentWin, {
        title: "Восстановление резервной копии Vektor AI (ZIP)",
        filters: [{ name: "ZIP-архив (*.zip)", extensions: ["zip"] }],
        properties: ["openFile"]
      });
      if (res.canceled || !res.filePaths || !res.filePaths[0]) return { ok: false, canceled: true };
      const zipPath = res.filePaths[0];
      const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "vektor-restore-"));
      try {
        const escPs = (s) => String(s || "").replace(/'/g, "''");
        await new Promise((resolve, reject) => {
          execFile(
            "powershell.exe",
            ["-NoProfile", "-ExecutionPolicy", "Bypass", "-Command", `Add-Type -AssemblyName System.IO.Compression.FileSystem; [System.IO.Compression.ZipFile]::ExtractToDirectory('${escPs(zipPath)}', '${escPs(tmpDir)}')`],
            { windowsHide: true, timeout: 15000 },
            (err) => err ? reject(err) : resolve()
          );
        });
        const cfgFile = path.join(tmpDir, "config.json");
        if (!fs.existsSync(cfgFile)) {
          return { ok: false, error: "В архиве не найден config.json — это не резервная копия Vektor AI" };
        }
        const importedCfg = JSON.parse(fs.readFileSync(cfgFile, "utf8"));
        const restoredItems = [];
        if (importedCfg && typeof importedCfg === "object") {
          const keepDeepseek = appConfig.deepseekApiKey;
          const keepGemini = appConfig.geminiApiKey;
          const keepRuKeys = appConfig.ruGatewayKeys ? { ...appConfig.ruGatewayKeys } : { routerai: "", polza: "", aitunnel: "" };
          const keepBackups = appConfig.savedKeyBackups;
          const nextCfg = {
            ...appConfig,
            ...importedCfg,
            ambient: { ...appConfig.ambient, ...(importedCfg.ambient || {}) },
            hotkeys: { ...DEFAULT_HOTKEYS, ...(importedCfg.hotkeys || {}) },
            gameCopilotOutput: gameCopilot.normalizeOutputMode(importedCfg.gameCopilotOutput !== undefined ? importedCfg.gameCopilotOutput : appConfig.gameCopilotOutput),
            gameCopilotAutoHideSec: gameCopilot.normalizeAutoHideSec(importedCfg.gameCopilotAutoHideSec !== undefined ? importedCfg.gameCopilotAutoHideSec : appConfig.gameCopilotAutoHideSec),
            gameCopilotModel: gameCopilot.resolveCopilotModel(importedCfg.gameCopilotModel !== undefined ? importedCfg.gameCopilotModel : appConfig.gameCopilotModel),
            gameCopilotSniperModel: gameCopilot.normalizeSniperModelSetting(importedCfg.gameCopilotSniperModel !== undefined ? importedCfg.gameCopilotSniperModel : appConfig.gameCopilotSniperModel),
            gameCopilotPosition: gameCopilot.normalizePosition(importedCfg.gameCopilotPosition !== undefined ? importedCfg.gameCopilotPosition : appConfig.gameCopilotPosition),
            gameCopilotFontSize: gameCopilot.normalizeFontSize(importedCfg.gameCopilotFontSize !== undefined ? importedCfg.gameCopilotFontSize : appConfig.gameCopilotFontSize),
            gameCopilotVoice: gameCopilot.normalizeVoice(importedCfg.gameCopilotVoice !== undefined ? importedCfg.gameCopilotVoice : appConfig.gameCopilotVoice),
            gameCopilotTypingSpeed: gameCopilot.normalizeTypingSpeed(importedCfg.gameCopilotTypingSpeed !== undefined ? importedCfg.gameCopilotTypingSpeed : appConfig.gameCopilotTypingSpeed),
            gameCopilotMarkerColor: gameCopilot.normalizeMarkerColor(importedCfg.gameCopilotMarkerColor !== undefined ? importedCfg.gameCopilotMarkerColor : appConfig.gameCopilotMarkerColor),
            gameCopilotInputMode: gameCopilot.normalizeInputMode(importedCfg.gameCopilotInputMode !== undefined ? importedCfg.gameCopilotInputMode : appConfig.gameCopilotInputMode),
            automationsRespectFullscreen: importedCfg.automationsRespectFullscreen !== undefined ? Boolean(importedCfg.automationsRespectFullscreen) : (appConfig.automationsRespectFullscreen !== false)
          };
          if (!String(importedCfg.deepseekApiKey || "").trim()) nextCfg.deepseekApiKey = keepDeepseek;
          if (!String(importedCfg.geminiApiKey || "").trim()) nextCfg.geminiApiKey = keepGemini;
          if (!importedCfg.ruGatewayKeys || !Object.values(importedCfg.ruGatewayKeys).some((v) => String(v || "").trim())) {
            nextCfg.ruGatewayKeys = keepRuKeys;
          }
          if (!Array.isArray(importedCfg.savedKeyBackups) || !importedCfg.savedKeyBackups.length) nextCfg.savedKeyBackups = keepBackups;
          ruGateways.ensureRuGatewayConfig(nextCfg, DEFAULT_DEEPSEEK_URL);
          appConfig = nextCfg;
          saveConfigSync();
          restoredItems.push("настройки");
        }
        const userDir = app.getPath("userData");
        for (const [fname, label] of [["agent-chats.json", "чаты"], ["balance-history.json", "история баланса"], ["api-limits.json", "лимиты API"]]) {
          const srcF = path.join(tmpDir, fname);
          if (fs.existsSync(srcF)) {
            JSON.parse(fs.readFileSync(srcF, "utf8"));
            fs.copyFileSync(srcF, path.join(userDir, fname));
            restoredItems.push(label);
          }
        }
        resetApiLimitsStoreCache();
        registerAllGlobalShortcuts();
        broadcastToAllWindows("config-updated", {
          agentModel: appConfig.agentModel || DEFAULT_GEMINI_MODEL,
          previousAgentModel: appConfig.previousAgentModel || "",
          hasGoogleKey: Boolean((appConfig.geminiApiKey || "").trim()),
          hasRouterKey: Boolean((appConfig.deepseekApiKey || "").trim() || DEFAULT_DEEPSEEK_KEY),
          googleModels: getEnabledGoogleModelsForUi(),
          pcAgentEnabled: appConfig.pcAgentEnabled !== false,
          agentPermissionMode: appConfig.agentPermissionMode === "turbo" ? "turbo" : "standard",
          isAdmin: isAppRunningAsAdmin,
          agentProEnabled: Boolean(appConfig.agentProEnabled),
          agentProDisclaimerAccepted: Boolean(appConfig.agentProDisclaimerAccepted),
          agentProConfig: getAgentProConfigNormalized(),
          agentProStats: appConfig.agentProStats || { runs: 0, totalRub: 0, lastCosts: [] },
          localScriptsEnabled: appConfig.localScriptsEnabled !== false,
          autoOpenCreatedFiles: Boolean(appConfig.autoOpenCreatedFiles),
          ollamaThinkMode: appConfig.ollamaThinkMode === "on" ? "on" : "off",
          ollamaNumCtx: appConfig.ollamaNumCtx === "auto" || [4096, 8192, 12288, 16384, 32768].includes(Number(appConfig.ollamaNumCtx)) ? appConfig.ollamaNumCtx : "auto",
          f8StartFullscreen: Boolean(appConfig.f8StartFullscreen),
          showPomodoroNotes: appConfig.showPomodoroNotes !== false,
      dockOpacity: typeof appConfig.dockOpacity === "number" ? appConfig.dockOpacity : 0.64,
          quickNotes: appConfig.quickNotes || "",
          spellCheckEnabled: Boolean(appConfig.spellCheckEnabled),
          spellCheckAuto: Boolean(appConfig.spellCheckAuto),
          theme: appConfig.theme || "aurora",
        squareFrames: Boolean(appConfig.squareFrames),
          gameCopilotOutput: gameCopilot.normalizeOutputMode(appConfig.gameCopilotOutput),
          gameCopilotAutoHideSec: gameCopilot.normalizeAutoHideSec(appConfig.gameCopilotAutoHideSec),
          gameCopilotModel: gameCopilot.resolveCopilotModel(appConfig.gameCopilotModel),
          gameCopilotSniperModel: gameCopilot.normalizeSniperModelSetting(appConfig.gameCopilotSniperModel),
          gameCopilotPosition: gameCopilot.normalizePosition(appConfig.gameCopilotPosition),
          gameCopilotFontSize: gameCopilot.normalizeFontSize(appConfig.gameCopilotFontSize),
          gameCopilotVoice: gameCopilot.normalizeVoice(appConfig.gameCopilotVoice),
          gameCopilotTypingSpeed: gameCopilot.normalizeTypingSpeed(appConfig.gameCopilotTypingSpeed),
          gameCopilotMarkerColor: gameCopilot.normalizeMarkerColor(appConfig.gameCopilotMarkerColor),
          gameCopilotInputMode: gameCopilot.normalizeInputMode(appConfig.gameCopilotInputMode),
          automationsRespectFullscreen: appConfig.automationsRespectFullscreen !== false,
          favoriteModels: getFavoriteModelsList(),
          customProviders: (appConfig.customProviders || []).map((c) => ({ id: c.id, name: c.name, model: c.model, apiUrl: c.apiUrl }))
        });
        broadcastToAllWindows("savings-updated", getSavingsSnapshot());
        updateTrayMenu();
        return { ok: true, restored: restoredItems };
      } finally {
        try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch (_) {}
      }
    } catch (e) {
      return { ok: false, error: (e && e.message) || "Не удалось восстановить архив" };
    }
  });
  ipcMain.handle("api-limits-get", (_ev, { modelId } = {}) => buildApiLimitSnapshot(modelId));
  ipcMain.handle("api-limits-recalc", (_ev, { modelId } = {}) => recalcApiLimitsFromChats(modelId));
  ipcMain.handle("api-limits-probe-provider", async (_ev, { modelId } = {}) => probeApiLimitsFromProvider(modelId));
  ipcMain.handle("api-limits-set-ui", (_ev, patch = {}) => {
    if (typeof patch.noticeSeen === "boolean") appConfig.apiLimitsNoticeSeen = patch.noticeSeen;
    if (typeof patch.minimized === "boolean") appConfig.apiLimitsMinimized = patch.minimized;
    saveConfig();
    if (patch.modelId) {
      const snap = buildApiLimitSnapshot(patch.modelId);
      broadcastApiLimits(patch.modelId);
      return snap;
    }
    return { ok: true, noticeSeen: Boolean(appConfig.apiLimitsNoticeSeen), minimized: Boolean(appConfig.apiLimitsMinimized) };
  });
  ipcMain.handle("api-limits-set-custom", (_ev, { modelId, rpd, rpm, tpm } = {}) => {
    const target = resolveApiLimitTarget(modelId);
    if (!target.tracked) return { ok: false };
    const b = getOrCreateLimitBucket(target);
    const parsePos = (v) => {
      if (v === null || v === undefined || String(v).trim() === "") return null;
      const s = String(v).trim().toLowerCase().replace(/\s+/g, "").replace(",", ".");
      const m = s.match(/^(\d+(?:\.\d+)?)([km])?$/);
      if (!m) return null;
      let n = Number(m[1]);
      if (m[2] === "k") n *= 1000;
      else if (m[2] === "m") n *= 1000000;
      return Number.isFinite(n) && n > 0 ? Math.round(n) : null;
    };
    b.customRpdLimit = parsePos(rpd);
    b.customRpmLimit = parsePos(rpm);
    b.customTpmLimit = parsePos(tpm);
    if (!b.customRpdLimit && !b.customRpmLimit && !b.customTpmLimit) {
      b.calibratedLimits = {};
      b.calibratedRpdLimit = null;
      b.lastLimitError = null;
      b.cooldownUntil = 0;
      b.cooldownReason = "";
      b.lastNote = "";
    } else {
      b.lastNote = "Лимиты заданы вручную (можно сбросить, очистив поля).";
    }
    b.updatedAt = Date.now();
    saveApiLimitsStore();
    const snapshot = buildApiLimitSnapshot(modelId);
    broadcastApiLimits(modelId);
    return { ok: true, snapshot };
  });
  ipcMain.handle("get-config", () => {
    try { pruneLocalOllamaProviders([], { ollamaRunning: false }); } catch (_) {}
    syncInstalledOllamaCustomProviders(false).catch(() => {});
    return {
      ...appConfig,
      liveTranslateVisionModel: liveTrCore.resolveLiveVisionModel(appConfig.liveTranslateVisionModel),
      gameCopilotOutput: gameCopilot.normalizeOutputMode(appConfig.gameCopilotOutput),
      gameCopilotAutoHideSec: gameCopilot.normalizeAutoHideSec(appConfig.gameCopilotAutoHideSec),
      gameCopilotModel: gameCopilot.resolveCopilotModel(appConfig.gameCopilotModel),
      gameCopilotSniperModel: gameCopilot.normalizeSniperModelSetting(appConfig.gameCopilotSniperModel),
      gameCopilotPosition: gameCopilot.normalizePosition(appConfig.gameCopilotPosition),
      gameCopilotFontSize: gameCopilot.normalizeFontSize(appConfig.gameCopilotFontSize),
      gameCopilotVoice: gameCopilot.normalizeVoice(appConfig.gameCopilotVoice),
      gameCopilotTypingSpeed: gameCopilot.normalizeTypingSpeed(appConfig.gameCopilotTypingSpeed),
      gameCopilotMarkerColor: gameCopilot.normalizeMarkerColor(appConfig.gameCopilotMarkerColor),
      gameCopilotInputMode: gameCopilot.normalizeInputMode(appConfig.gameCopilotInputMode),
      automationsRespectFullscreen: appConfig.automationsRespectFullscreen !== false,
      screenshotSaveDir: getScreenshotSaveDir(),
      f2Config: getF2ConfigNormalized(),
      agentProConfig: getAgentProConfigNormalized(),
      effectiveCaps: getEffectiveFeatureCaps()
    };
  });
  ipcMain.handle("save-config", (_ev, patch) => {
    if (patch && typeof patch === "object") {
      if (typeof patch.agentModel === "string") {
        const nextM = patch.agentModel.trim();
        if (nextM && appConfig.agentModel && appConfig.agentModel !== nextM) {
          appConfig.previousAgentModel = appConfig.agentModel;
        }
        appConfig.agentModel = nextM || DEFAULT_GEMINI_MODEL;
      }
      if (typeof patch.previousAgentModel === "string") appConfig.previousAgentModel = patch.previousAgentModel.trim();
      if (typeof patch.geminiApiKey === "string") appConfig.geminiApiKey = patch.geminiApiKey.trim();
      if (typeof patch.deepseekApiKey === "string") {
        const cleanK = patch.deepseekApiKey.trim();
        appConfig.deepseekApiKey = cleanK;
        const activeGw = ruGateways.normalizeGatewayId(appConfig.activeRuGateway);
        if (!appConfig.ruGatewayKeys || typeof appConfig.ruGatewayKeys !== "object") {
          appConfig.ruGatewayKeys = { routerai: "", polza: "", aitunnel: "" };
        }
        appConfig.ruGatewayKeys[activeGw] = cleanK;
        routerBalanceCache = { value: null, updatedAt: 0 };
      }
      if (typeof patch.onboardingSeen === "boolean") appConfig.onboardingSeen = patch.onboardingSeen;
      if (typeof patch.showOnboardingOnStart === "boolean") appConfig.showOnboardingOnStart = patch.showOnboardingOnStart;
      if (typeof patch.pcAgentEnabled === "boolean") appConfig.pcAgentEnabled = patch.pcAgentEnabled;
      if (typeof patch.agentProEnabled === "boolean") appConfig.agentProEnabled = patch.agentProEnabled;
      if (typeof patch.agentPermissionMode === "string" && ["standard", "turbo"].includes(patch.agentPermissionMode)) {
        appConfig.agentPermissionMode = patch.agentPermissionMode;
      }
      if (patch.userProfile && typeof patch.userProfile === "object") {
        const curP = (appConfig.userProfile && typeof appConfig.userProfile === "object") ? appConfig.userProfile : {};
        const p = patch.userProfile;
        appConfig.userProfile = {
          enabled: typeof p.enabled === "boolean" ? p.enabled : (curP.enabled !== false),
          name: typeof p.name === "string" ? p.name.trim().slice(0, 80) : (curP.name || ""),
          city: typeof p.city === "string" ? p.city.trim().slice(0, 100) : (curP.city || ""),
          role: typeof p.role === "string" ? p.role.trim().slice(0, 180) : (curP.role || ""),
          style: typeof p.style === "string" ? p.style.trim().slice(0, 180) : (curP.style || ""),
          notes: typeof p.notes === "string" ? p.notes.trim().slice(0, 1200) : (curP.notes || "")
        };
      }
      if (typeof patch.agentProDisclaimerAccepted === "boolean") appConfig.agentProDisclaimerAccepted = patch.agentProDisclaimerAccepted;
      if (patch.agentProConfig && typeof patch.agentProConfig === "object") {
        const curAp = getAgentProConfigNormalized();
        const pAp = patch.agentProConfig;
        appConfig.agentProConfig = {
          ...curAp,
          ...(typeof pAp.smoothMouse === "boolean" ? { smoothMouse: pAp.smoothMouse } : {}),
          ...(typeof pAp.mouseSpeed === "string" ? { mouseSpeed: pAp.mouseSpeed } : {}),
          ...(typeof pAp.showKeyOverlay === "boolean" ? { showKeyOverlay: pAp.showKeyOverlay } : {}),
          ...(typeof pAp.showFloatingHud === "boolean" ? { showFloatingHud: pAp.showFloatingHud } : {}),
          ...(typeof pAp.hudPosition === "string" ? { hudPosition: pAp.hudPosition } : {}),
          ...(typeof pAp.hudOpacity === "number" ? { hudOpacity: pAp.hudOpacity } : {}),
          ...(pAp.maxSteps !== undefined ? { maxSteps: Number(pAp.maxSteps) } : {}),
          ...(typeof pAp.focusChatOnDone === "boolean" ? { focusChatOnDone: pAp.focusChatOnDone } : {}),
          ...(typeof pAp.orchestratorMode === "string" ? { orchestratorMode: pAp.orchestratorMode } : {}),
          ...(typeof pAp.autoVisionEyes === "boolean" ? { autoVisionEyes: pAp.autoVisionEyes } : {}),
          ...(typeof pAp.proModel === "string" ? { proModel: pAp.proModel } : {}),
          ...(typeof pAp.visionModel === "string" ? { visionModel: pAp.visionModel } : {})
        };
        appConfig.agentProConfig = getAgentProConfigNormalized();
        positionAgentProHudWindow();
      }
      if (typeof patch.localScriptsEnabled === "boolean") appConfig.localScriptsEnabled = patch.localScriptsEnabled;
      if (typeof patch.autoOpenCreatedFiles === "boolean") appConfig.autoOpenCreatedFiles = patch.autoOpenCreatedFiles;
      if (typeof patch.ollamaThinkMode === "string" && ["off", "on"].includes(patch.ollamaThinkMode)) {
        appConfig.ollamaThinkMode = patch.ollamaThinkMode;
      }
      if (patch.ollamaNumCtx === "auto" || [4096, 8192, 12288, 16384, 32768].includes(Number(patch.ollamaNumCtx))) {
        appConfig.ollamaNumCtx = patch.ollamaNumCtx === "auto" ? "auto" : Number(patch.ollamaNumCtx);
      }
      if (typeof patch.f8StartFullscreen === "boolean") appConfig.f8StartFullscreen = patch.f8StartFullscreen;
      if (typeof patch.showPomodoroNotes === "boolean") appConfig.showPomodoroNotes = patch.showPomodoroNotes;
    if (typeof patch.dockOpacity === "number" && isFinite(patch.dockOpacity)) {
      appConfig.dockOpacity = Math.max(0.15, Math.min(1, Math.round(patch.dockOpacity * 100) / 100));
    }
      if (typeof patch.quickNotes === "string") appConfig.quickNotes = patch.quickNotes.slice(0, 12000);
      if (typeof patch.pttTarget === "string" && ["paste", "agent"].includes(patch.pttTarget)) appConfig.pttTarget = patch.pttTarget;
      if (typeof patch.pttInputMethod === "string" && ["paste", "type"].includes(patch.pttInputMethod)) appConfig.pttInputMethod = patch.pttInputMethod;
      if (typeof patch.spellCheckEnabled === "boolean") appConfig.spellCheckEnabled = patch.spellCheckEnabled;
      if (typeof patch.spellCheckAuto === "boolean") appConfig.spellCheckAuto = patch.spellCheckAuto;
      if (typeof patch.autoSendErrorLogs === "boolean") {
        const wasOff = appConfig.autoSendErrorLogs === false;
        appConfig.autoSendErrorLogs = patch.autoSendErrorLogs;
        updateTrayMenu();
        if (wasOff && patch.autoSendErrorLogs && !IS_DEV_LOG_RECEIVER) {
          setTimeout(() => { try { pushTesterHeartbeat(true, { resetRetry: true }); } catch (_) {} }, 500);
        }
      }
      if (typeof patch.f2ColorRulerEnabled === "boolean") appConfig.f2ColorRulerEnabled = patch.f2ColorRulerEnabled;
      if (typeof patch.pinnedShotBorder === "boolean") appConfig.pinnedShotBorder = patch.pinnedShotBorder;
      if (typeof patch.fullScreenshotToastEnabled === "boolean") appConfig.fullScreenshotToastEnabled = patch.fullScreenshotToastEnabled;
      if (typeof patch.screenshotSaveDir === "string") appConfig.screenshotSaveDir = patch.screenshotSaveDir.trim();
      if (typeof patch.liveTranslateAiLimitRub === "number" && isFinite(patch.liveTranslateAiLimitRub)) {
        appConfig.liveTranslateAiLimitRub = Math.max(0, Math.min(500, Math.round(patch.liveTranslateAiLimitRub * 100) / 100));
        liveSessionLimitRub = appConfig.liveTranslateAiLimitRub;
      }
      if (typeof patch.liveTranslateVisionModel === "string") {
        appConfig.liveTranslateVisionModel = liveTrCore.resolveLiveVisionModel(patch.liveTranslateVisionModel);
      }
      if (typeof patch.gameCopilotOutput === "string") {
        appConfig.gameCopilotOutput = gameCopilot.normalizeOutputMode(patch.gameCopilotOutput);
      }
      if (patch.gameCopilotAutoHideSec !== undefined) {
        appConfig.gameCopilotAutoHideSec = gameCopilot.normalizeAutoHideSec(patch.gameCopilotAutoHideSec);
      }
      if (typeof patch.gameCopilotModel === "string") {
        appConfig.gameCopilotModel = gameCopilot.resolveCopilotModel(patch.gameCopilotModel);
      }
      if (typeof patch.gameCopilotSniperModel === "string") {
        appConfig.gameCopilotSniperModel = gameCopilot.normalizeSniperModelSetting(patch.gameCopilotSniperModel);
      }
      if (typeof patch.gameCopilotPosition === "string") {
        appConfig.gameCopilotPosition = gameCopilot.normalizePosition(patch.gameCopilotPosition);
        gameCopilotRuntime.repositionGameCopilotWindowIfOpen();
      }
      if (patch.gameCopilotFontSize !== undefined) {
        appConfig.gameCopilotFontSize = gameCopilot.normalizeFontSize(patch.gameCopilotFontSize);
      }
      if (typeof patch.gameCopilotVoice === "string") {
        appConfig.gameCopilotVoice = gameCopilot.normalizeVoice(patch.gameCopilotVoice);
      }
      if (typeof patch.gameCopilotTypingSpeed === "string") {
        appConfig.gameCopilotTypingSpeed = gameCopilot.normalizeTypingSpeed(patch.gameCopilotTypingSpeed);
      }
      if (typeof patch.gameCopilotMarkerColor === "string") {
        appConfig.gameCopilotMarkerColor = gameCopilot.normalizeMarkerColor(patch.gameCopilotMarkerColor);
      }
      if (typeof patch.gameCopilotInputMode === "string") {
        appConfig.gameCopilotInputMode = gameCopilot.normalizeInputMode(patch.gameCopilotInputMode);
      }
      if (typeof patch.automationsRespectFullscreen === "boolean") {
        appConfig.automationsRespectFullscreen = patch.automationsRespectFullscreen;
      }
      if (patch.f2Config && typeof patch.f2Config === "object") {
        const curF2 = getF2ConfigNormalized();
        const pF2 = patch.f2Config;
        appConfig.f2Config = {
          ...curF2,
          ...(typeof pF2.showAnnotBar === "boolean" ? { showAnnotBar: pF2.showAnnotBar } : {}),
          ...(typeof pF2.showActionMenu === "boolean" ? { showActionMenu: pF2.showActionMenu } : {}),
          ...(typeof pF2.showBalance === "boolean" ? { showBalance: pF2.showBalance } : {}),
          ...(pF2.buttons && typeof pF2.buttons === "object" ? { buttons: { ...curF2.buttons, ...pF2.buttons } } : {}),
          ...(pF2.tools && typeof pF2.tools === "object" ? { tools: { ...curF2.tools, ...pF2.tools } } : {}),
          ...(Array.isArray(pF2.colors) ? { colors: pF2.colors } : {}),
          ...(typeof pF2.strokeWidth === "number" ? { strokeWidth: pF2.strokeWidth } : {}),
          ...(typeof pF2.markerOpacity === "number" ? { markerOpacity: pF2.markerOpacity } : {}),
          ...(typeof pF2.selectionColor === "string" ? { selectionColor: pF2.selectionColor } : {}),
          ...(typeof pF2.veilOpacity === "number" ? { veilOpacity: pF2.veilOpacity } : {}),
          ...([0, 2, 3, 4, 5].includes(Number(pF2.multiPassMax)) ? { multiPassMax: Number(pF2.multiPassMax) } : {})
        };
        appConfig.f2Config = getF2ConfigNormalized();
      }
      if (typeof patch.voiceInputMode === "string" && ["routerai", "windows"].includes(patch.voiceInputMode)) {
        appConfig.voiceInputMode = patch.voiceInputMode;
      }
      if (typeof patch.voiceIntroSeen === "boolean") appConfig.voiceIntroSeen = patch.voiceIntroSeen;
      if (typeof patch.ttsEngine === "string" && ["edge", "routerai", "windows"].includes(patch.ttsEngine)) {
        appConfig.ttsEngine = patch.ttsEngine;
      }
      if (typeof patch.ttsVoice === "string" && patch.ttsVoice.trim()) {
        appConfig.ttsVoice = patch.ttsVoice.trim().slice(0, 80);
      }
      if (typeof patch.ttsRouterModel === "string" && patch.ttsRouterModel.trim()) {
        appConfig.ttsRouterModel = patch.ttsRouterModel.trim().replace(/^routerai:/i, "").slice(0, 120);
      }
      if (typeof patch.ttsRouterVoice === "string") {
        appConfig.ttsRouterVoice = patch.ttsRouterVoice.trim().slice(0, 120);
      }
      if (patch.ttsRate !== undefined && isFinite(Number(patch.ttsRate))) {
        appConfig.ttsRate = ttsEngine.clampRate(patch.ttsRate);
      }
      if (typeof patch.companionVoiceEngine === "string" && ["live_audio", "chat_model"].includes(patch.companionVoiceEngine)) {
        appConfig.companionVoiceEngine = patch.companionVoiceEngine;
      }
      if (typeof patch.companionAudioVoice === "string" && ["ash", "coral", "alloy", "verse", "sage", "shimmer"].includes(patch.companionAudioVoice)) {
        appConfig.companionAudioVoice = patch.companionAudioVoice;
      }
      if (typeof patch.theme === "string") {
        if (patch.theme === "sharp") {
          appConfig.theme = "aurora";
          appConfig.squareFrames = true;
        } else if (VALID_THEMES.includes(patch.theme)) {
          appConfig.theme = patch.theme;
        }
      }
      if (typeof patch.squareFrames === "boolean") {
        appConfig.squareFrames = patch.squareFrames;
      }
      if (typeof patch.disableHardwareAcceleration === "boolean") {
        appConfig.disableHardwareAcceleration = patch.disableHardwareAcceleration;
      }
      if (typeof patch.googleKeyDeclined === "boolean") appConfig.googleKeyDeclined = patch.googleKeyDeclined;
      if (typeof patch.apiLimitsNoticeSeen === "boolean") appConfig.apiLimitsNoticeSeen = patch.apiLimitsNoticeSeen;
      if (typeof patch.apiLimitsMinimized === "boolean") appConfig.apiLimitsMinimized = patch.apiLimitsMinimized;
      if (typeof patch.browserAutoSelectMenu === "boolean") {
        appConfig.browserAutoSelectMenu = patch.browserAutoSelectMenu;
        if (appConfig.browserAutoSelectMenu) startBrowserSelectWatcher();
        else stopBrowserSelectWatcher();
      }
      if (typeof patch.toolbarStyle === "string" && ["list", "radial", "compact"].includes(patch.toolbarStyle)) {
        appConfig.toolbarStyle = patch.toolbarStyle;
      }
      if (typeof patch.toolbarFadeEnabled === "boolean") appConfig.toolbarFadeEnabled = patch.toolbarFadeEnabled;
      if (typeof patch.toolbarAutoCloseFar === "boolean") appConfig.toolbarAutoCloseFar = patch.toolbarAutoCloseFar;
      if (typeof patch.toolbarCloseDistance === "number" && isFinite(patch.toolbarCloseDistance)) {
        appConfig.toolbarCloseDistance = Math.max(140, Math.min(480, Math.round(patch.toolbarCloseDistance)));
      }
      if (typeof patch.toolbarShowSmartHints === "boolean") appConfig.toolbarShowSmartHints = patch.toolbarShowSmartHints;
      if (typeof patch.toolbarShowBalance === "boolean") appConfig.toolbarShowBalance = patch.toolbarShowBalance;
      if (patch.toolbarButtons && typeof patch.toolbarButtons === "object") {
        appConfig.toolbarButtons = { ...getToolbarButtonsConfig(), ...patch.toolbarButtons };
      }
      if (Array.isArray(patch.favoriteModels)) appConfig.favoriteModels = sanitizeFavoriteModels(patch.favoriteModels);
      let optChanged = false;
      if (typeof patch.ultraChatOnlyMode === "boolean") {
        appConfig.ultraChatOnlyMode = patch.ultraChatOnlyMode;
        // Объединяем безопасный графический режим с оптимизацией
        appConfig.disableHardwareAcceleration = patch.ultraChatOnlyMode;
        optChanged = true;
      }
      if (typeof patch.deleteChatNoConfirm === "boolean") {
        appConfig.deleteChatNoConfirm = patch.deleteChatNoConfirm;
      }
      if (typeof patch.remoteOptApplied === "boolean") {
        appConfig.remoteOptApplied = patch.remoteOptApplied && Boolean(appConfig.remoteOptProfile);
        if (appConfig.remoteOptApplied && appConfig.remoteOptProfile && appConfig.remoteOptProfile.disableHardwareAcceleration) {
          appConfig.disableHardwareAcceleration = true;
        }
        optChanged = true;
      }
      if (optChanged) {
        applyOptimizationCapsRuntime();
      }
      saveConfig();
      if (typeof patch.agentModel === "string") syncPriceMonitorOnModelChange();
      const effCaps = getEffectiveFeatureCaps();
      broadcastToAllWindows("config-updated", {
        agentModel: appConfig.agentModel || DEFAULT_GEMINI_MODEL,
        previousAgentModel: appConfig.previousAgentModel || "",
        hasGoogleKey: Boolean((appConfig.geminiApiKey || "").trim()),
        hasRouterKey: Boolean((appConfig.deepseekApiKey || "").trim() || DEFAULT_DEEPSEEK_KEY),
        googleModels: getEnabledGoogleModelsForUi(),
        pcAgentEnabled: effCaps.allowPcAgent && appConfig.pcAgentEnabled !== false,
        agentProEnabled: effCaps.allowPcAgent && Boolean(appConfig.agentProEnabled),
        agentPermissionMode: appConfig.agentPermissionMode === "turbo" ? "turbo" : "standard",
        isAdmin: isAppRunningAsAdmin,
        userProfile: (appConfig.userProfile && typeof appConfig.userProfile === "object")
          ? { enabled: appConfig.userProfile.enabled !== false, name: appConfig.userProfile.name || "", city: appConfig.userProfile.city || "", role: appConfig.userProfile.role || "", style: appConfig.userProfile.style || "", notes: appConfig.userProfile.notes || "" }
          : { enabled: true, name: "", city: "", role: "", style: "", notes: "" },
        agentProDisclaimerAccepted: Boolean(appConfig.agentProDisclaimerAccepted),
        agentProConfig: getAgentProConfigNormalized(),
        agentProStats: appConfig.agentProStats || { runs: 0, totalRub: 0, lastCosts: [] },
        localScriptsEnabled: effCaps.allowLocalScripts && appConfig.localScriptsEnabled !== false,
        autoOpenCreatedFiles: Boolean(appConfig.autoOpenCreatedFiles),
        ollamaThinkMode: appConfig.ollamaThinkMode === "on" ? "on" : "off",
        ollamaNumCtx: appConfig.ollamaNumCtx === "auto" || [4096, 8192, 12288, 16384, 32768].includes(Number(appConfig.ollamaNumCtx)) ? appConfig.ollamaNumCtx : "auto",
        f8StartFullscreen: Boolean(appConfig.f8StartFullscreen),
        showPomodoroNotes: effCaps.allowDock && appConfig.showPomodoroNotes !== false,
      dockOpacity: typeof appConfig.dockOpacity === "number" ? appConfig.dockOpacity : 0.64,
        quickNotes: appConfig.quickNotes || "",
        pttTarget: appConfig.pttTarget || "paste",
        pttInputMethod: appConfig.pttInputMethod || "paste",
        spellCheckEnabled: Boolean(appConfig.spellCheckEnabled),
        spellCheckAuto: Boolean(appConfig.spellCheckAuto),
        f2ColorRulerEnabled: appConfig.f2ColorRulerEnabled !== false,
        pinnedShotBorder: Boolean(appConfig.pinnedShotBorder),
        fullScreenshotToastEnabled: appConfig.fullScreenshotToastEnabled !== false,
        screenshotSaveDir: getScreenshotSaveDir(),
        liveTranslateAiLimitRub: typeof appConfig.liveTranslateAiLimitRub === "number" ? appConfig.liveTranslateAiLimitRub : 5,
        liveTranslateVisionModel: liveTrCore.resolveLiveVisionModel(appConfig.liveTranslateVisionModel),
        gameCopilotOutput: gameCopilot.normalizeOutputMode(appConfig.gameCopilotOutput),
        gameCopilotAutoHideSec: gameCopilot.normalizeAutoHideSec(appConfig.gameCopilotAutoHideSec),
        gameCopilotModel: gameCopilot.resolveCopilotModel(appConfig.gameCopilotModel),
        gameCopilotSniperModel: gameCopilot.normalizeSniperModelSetting(appConfig.gameCopilotSniperModel),
        gameCopilotPosition: gameCopilot.normalizePosition(appConfig.gameCopilotPosition),
        gameCopilotFontSize: gameCopilot.normalizeFontSize(appConfig.gameCopilotFontSize),
        gameCopilotVoice: gameCopilot.normalizeVoice(appConfig.gameCopilotVoice),
        gameCopilotTypingSpeed: gameCopilot.normalizeTypingSpeed(appConfig.gameCopilotTypingSpeed),
        gameCopilotMarkerColor: gameCopilot.normalizeMarkerColor(appConfig.gameCopilotMarkerColor),
        gameCopilotInputMode: gameCopilot.normalizeInputMode(appConfig.gameCopilotInputMode),
        automationsRespectFullscreen: appConfig.automationsRespectFullscreen !== false,
        f2Config: getF2ConfigNormalized(),
        voiceInputMode: appConfig.voiceInputMode || "routerai",
        voiceIntroSeen: Boolean(appConfig.voiceIntroSeen),
        ttsEngine: ["edge", "routerai", "windows"].includes(appConfig.ttsEngine) ? appConfig.ttsEngine : ttsEngine.DEFAULT_TTS_ENGINE,
        ttsVoice: appConfig.ttsVoice || ttsEngine.DEFAULT_EDGE_VOICE,
        ttsRouterModel: appConfig.ttsRouterModel || ttsEngine.DEFAULT_ROUTER_MODEL,
        ttsRouterVoice: typeof appConfig.ttsRouterVoice === "string" ? appConfig.ttsRouterVoice : ttsEngine.DEFAULT_ROUTER_VOICE,
        ttsRate: ttsEngine.clampRate(appConfig.ttsRate),
        companionVoiceEngine: ["live_audio", "chat_model"].includes(appConfig.companionVoiceEngine) ? appConfig.companionVoiceEngine : "live_audio",
        companionAudioVoice: ["ash", "coral", "alloy", "verse", "sage", "shimmer"].includes(appConfig.companionAudioVoice) ? appConfig.companionAudioVoice : ttsEngine.DEFAULT_LIVE_AUDIO_VOICE,
        theme: appConfig.theme || "aurora",
        squareFrames: Boolean(appConfig.squareFrames),
        browserAutoSelectMenu: effCaps.allowBrowserAutoSelect && appConfig.browserAutoSelectMenu !== false,
        toolbarStyle: appConfig.toolbarStyle || "list",
        toolbarFadeEnabled: appConfig.toolbarFadeEnabled !== false,
        toolbarAutoCloseFar: appConfig.toolbarAutoCloseFar !== false,
        toolbarCloseDistance: appConfig.toolbarCloseDistance || 260,
        toolbarShowSmartHints: appConfig.toolbarShowSmartHints !== false,
        toolbarShowBalance: appConfig.toolbarShowBalance !== false,
        toolbarButtons: getToolbarButtonsConfig(),
        favoriteModels: getFavoriteModelsList(),
        ultraChatOnlyMode: Boolean(appConfig.ultraChatOnlyMode),
        deleteChatNoConfirm: Boolean(appConfig.deleteChatNoConfirm),
        remoteOptProfile: appConfig.remoteOptProfile || null,
        remoteOptApplied: Boolean(appConfig.remoteOptApplied),
        effectiveCaps: effCaps,
        customProviders: (appConfig.customProviders || []).map((c) => ({ id: c.id, name: c.name, model: c.model, apiUrl: c.apiUrl }))
      });
      updateTrayMenu();
    }
    return { success: true };
  });

  // Менеджер API-ключей (встроенные + любые OpenAI-совместимые провайдеры + резервные копии с восстановлением)
  function broadcastConfigSnap() {
    broadcastToAllWindows("config-updated", {
      agentModel: appConfig.agentModel || DEFAULT_GEMINI_MODEL,
      hasGoogleKey: Boolean((appConfig.geminiApiKey || "").trim()),
      hasRouterKey: Boolean((appConfig.deepseekApiKey || "").trim() || DEFAULT_DEEPSEEK_KEY),
      googleModels: getEnabledGoogleModelsForUi(),
      pcAgentEnabled: appConfig.pcAgentEnabled !== false,
      theme: appConfig.theme || "aurora",
      squareFrames: Boolean(appConfig.squareFrames),
      customProviders: (appConfig.customProviders || []).map((c) => ({ id: c.id, name: c.name, model: c.model, apiUrl: c.apiUrl }))
    });
  }

  function pushKeyBackup(entry) {
    if (!entry || !entry.apiKey) return null;
    const rec = {
      backupId: `kb_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
      savedAt: new Date().toISOString(),
      kind: entry.kind, // "routerai" | "google" | "custom"
      name: entry.name || entry.kind,
      apiUrl: entry.apiUrl || "",
      model: entry.model || "",
      apiKey: String(entry.apiKey || ""),
      reason: entry.reason || "delete"
    };
    appConfig.savedKeyBackups = [rec, ...(appConfig.savedKeyBackups || [])].slice(0, 40);
    return rec;
  }

  function dedupeCustomProvidersList(rawList) {
    const src = Array.isArray(rawList) ? rawList : [];
    const seen = new Map();
    for (const item of src) {
      if (!item || !item.apiUrl || !item.model) continue;
      const key = `${String(item.apiUrl).trim().replace(/\/+$/, "").toLowerCase()}|${String(item.model).trim().toLowerCase()}`;
      const prev = seen.get(key);
      // Если один из дублей сейчас выбран активной моделью — сохраняем именно его ID
      if (!prev || `custom:${item.id}` === appConfig.agentModel) {
        seen.set(key, item);
      } else if (`custom:${prev.id}` !== appConfig.agentModel) {
        seen.set(key, { ...prev, ...item, id: prev.id });
      }
    }
    return Array.from(seen.values());
  }

  function buildApiKeysState() {
    const rawCustoms = Array.isArray(appConfig.customProviders) ? appConfig.customProviders : [];
    const cleanCustoms = dedupeCustomProvidersList(rawCustoms);
    if (cleanCustoms.length !== rawCustoms.length) {
      appConfig.customProviders = cleanCustoms;
      saveConfig();
    }
    ruGateways.ensureRuGatewayConfig(appConfig, DEFAULT_DEEPSEEK_URL);
    const activeGwId = ruGateways.normalizeGatewayId(appConfig.activeRuGateway);
    const keysMap = appConfig.ruGatewayKeys || {};
    const gwObj = {};
    for (const gid of ruGateways.RU_GATEWAY_IDS) {
      const m = ruGateways.getGatewayMeta(gid);
      gwObj[gid] = {
        id: gid,
        name: m.name,
        apiKey: String(keysMap[gid] || "").trim(),
        apiUrl: m.chatUrl,
        recommended: Boolean(m.recommended)
      };
    }
    return {
      ok: true,
      activeRuGateway: activeGwId,
      ruGateways: gwObj,
      routerai: {
        apiKey: String(keysMap.routerai || "").trim(),
        apiUrl: DEFAULT_DEEPSEEK_URL
      },
      google: {
        apiKey: (appConfig.geminiApiKey || "").trim(),
        availableModels: (Array.isArray(appConfig.googleAvailableModels) ? appConfig.googleAvailableModels : []).map((m) => ({
          ...m,
          modalities: (Array.isArray(m.modalities) && m.modalities.length) ? m.modalities : inferModelModalities(m.id, null, m.description || "")
        })),
        enabledModels: Array.isArray(appConfig.googleEnabledModels) ? appConfig.googleEnabledModels : [],
        statuses: (appConfig.googleModelStatuses && typeof appConfig.googleModelStatuses === "object") ? appConfig.googleModelStatuses : {},
        configured: Boolean(appConfig.googleModelsConfigured),
        updatedAt: String(appConfig.googleModelsUpdatedAt || "")
      },
      customProviders: (appConfig.customProviders || []).map((p) => ({ ...p })),
      savedKeyBackups: (appConfig.savedKeyBackups || []).map((b) => ({ ...b }))
    };
  }

  ipcMain.handle("api-keys-get", async () => {
    await syncInstalledOllamaCustomProviders(false);
    return buildApiKeysState();
  });

  ipcMain.handle("google-models-refresh", async () => {
    const res = await fetchGoogleAvailableModels();
    if (res && res.ok) {
      broadcastConfigSnap();
    }
    return { ...res, keysState: buildApiKeysState(), googleModels: getEnabledGoogleModelsForUi() };
  });

  ipcMain.handle("google-models-probe", async () => {
    const res = await probeGoogleModelsAccess();
    if (res && res.ok) {
      broadcastConfigSnap();
    }
    return { ...res, keysState: buildApiKeysState(), googleModels: getEnabledGoogleModelsForUi() };
  });

  ipcMain.handle("google-models-set-enabled", (_ev, { enabledIds } = {}) => {
    const avail = Array.isArray(appConfig.googleAvailableModels) ? appConfig.googleAvailableModels : [];
    const availSet = new Set(avail.map((m) => m.id));
    const clean = Array.isArray(enabledIds)
      ? Array.from(new Set(enabledIds.map((x) => String(x || "").trim()).filter((id) => id && (!availSet.size || availSet.has(id)))))
      : [];
    appConfig.googleEnabledModels = clean;
    appConfig.googleModelsConfigured = true;
    saveConfig();
    broadcastConfigSnap();
    return { ok: true, keysState: buildApiKeysState(), googleModels: getEnabledGoogleModelsForUi() };
  });

  ipcMain.handle("api-keys-save-builtin", (_ev, { provider, apiKey, backupOld, setActive } = {}) => {
    const cleanKey = String(apiKey || "").trim();
    if (ruGateways.RU_GATEWAY_IDS.includes(provider)) {
      ruGateways.ensureRuGatewayConfig(appConfig, DEFAULT_DEEPSEEK_URL);
      const gwMeta = ruGateways.getGatewayMeta(provider);
      const prev = String((appConfig.ruGatewayKeys && appConfig.ruGatewayKeys[provider]) || "").trim();
      if (backupOld && prev && prev !== cleanKey) {
        pushKeyBackup({ kind: provider, name: gwMeta.name, apiUrl: gwMeta.chatUrl, apiKey: prev, reason: "edit" });
      }
      appConfig.ruGatewayKeys[provider] = cleanKey;
      const shouldActivate = setActive === undefined ? true : Boolean(setActive);
      const prevActive = appConfig.activeRuGateway;
      if (shouldActivate) {
        appConfig.activeRuGateway = provider;
      }
      ruGateways.ensureRuGatewayConfig(appConfig, DEFAULT_DEEPSEEK_URL);
      if (prevActive !== appConfig.activeRuGateway) {
        routerModelsCache.gwId = "";
        routerModelsCache.items = [];
        routerModelsCache.updatedAt = 0;
      }
      if (appConfig.activeRuGateway === provider) {
        routerBalanceCache = { value: null, updatedAt: 0 };
        fetchRouterBalance(true);
      }
      saveConfig();
      broadcastConfigSnap();
      return buildApiKeysState();
    }
    if (provider === "google") {
      const prev = (appConfig.geminiApiKey || "").trim();
      if (backupOld && prev && prev !== cleanKey) {
        pushKeyBackup({ kind: "google", name: "Google AI Studio", apiKey: prev, reason: "edit" });
      }
      appConfig.geminiApiKey = cleanKey;
      if (prev !== cleanKey) {
        appConfig.googleAvailableModels = [];
        appConfig.googleEnabledModels = [];
        appConfig.googleModelStatuses = {};
        appConfig.googleModelsConfigured = false;
        appConfig.googleModelsUpdatedAt = "";
      }
      if (cleanKey) appConfig.googleKeyDeclined = false;
      saveConfig();
      broadcastConfigSnap();
      return buildApiKeysState();
    }
    return { ok: false, error: "Неизвестный провайдер" };
  });

  ipcMain.handle("api-keys-delete-builtin", (_ev, { provider, saveBackup } = {}) => {
    if (ruGateways.RU_GATEWAY_IDS.includes(provider)) {
      ruGateways.ensureRuGatewayConfig(appConfig, DEFAULT_DEEPSEEK_URL);
      const gwMeta = ruGateways.getGatewayMeta(provider);
      const prev = String((appConfig.ruGatewayKeys && appConfig.ruGatewayKeys[provider]) || "").trim();
      if (saveBackup && prev) {
        pushKeyBackup({ kind: provider, name: gwMeta.name, apiUrl: gwMeta.chatUrl, apiKey: prev, reason: "delete" });
      }
      appConfig.ruGatewayKeys[provider] = "";
      ruGateways.ensureRuGatewayConfig(appConfig, DEFAULT_DEEPSEEK_URL);
      if (appConfig.activeRuGateway === provider) {
        routerBalanceCache = { value: null, updatedAt: 0 };
      }
      saveConfig();
      broadcastConfigSnap();
      return buildApiKeysState();
    }
    if (provider === "google") {
      const prev = (appConfig.geminiApiKey || "").trim();
      if (saveBackup && prev) {
        pushKeyBackup({ kind: "google", name: "Google AI Studio", apiKey: prev, reason: "delete" });
      }
      appConfig.geminiApiKey = "";
      if (appConfig.agentModel && !String(appConfig.agentModel).startsWith("routerai:") && !String(appConfig.agentModel).startsWith("custom:")) {
        appConfig.agentModel = DEFAULT_GEMINI_MODEL;
      }
      saveConfig();
      broadcastConfigSnap();
      return buildApiKeysState();
    }
    return { ok: false, error: "Неизвестный провайдер" };
  });


  ipcMain.handle("collect-full-sysinfo", async () => {
    const cpus = os.cpus() || [];
    const cpuModel = (cpus[0] && cpus[0].model ? String(cpus[0].model).replace(/\s+/g, " ").trim() : "Неизвестно");
    const cpuSpeedMhz = cpus[0] && cpus[0].speed ? Number(cpus[0].speed) : 0;
    const cpuCores = cpus.length || 0;
    const ramTotalGb = +(os.totalmem() / (1024 ** 3)).toFixed(1);
    const ramFreeGb = +(os.freemem() / (1024 ** 3)).toFixed(1);
    let dispTxt = "—";
    try {
      const pd = screen.getPrimaryDisplay();
      if (pd && pd.size) dispTxt = `${pd.size.width}x${pd.size.height} (${Math.round((pd.scaleFactor || 1) * 100)}% DPI)`;
    } catch (_) {}

    const runPs = (cmd, ms = 3500) => new Promise((resolve) => {
      try {
        const wrapped = `[Console]::OutputEncoding=[System.Text.Encoding]::UTF8; ${cmd}`;
        execFile("powershell.exe", ["-NoProfile", "-ExecutionPolicy", "Bypass", "-Command", wrapped], { windowsHide: true, timeout: ms, maxBuffer: 256 * 1024 }, (err, out) => {
          resolve(err ? "" : String(out || "").trim());
        });
      } catch (_) { resolve(""); }
    });

    const gpuCmd = [
      "$out=@()",
      "$reg=Get-ItemProperty 'HKLM:\\SYSTEM\\ControlSet001\\Control\\Class\\{4d36e968-e325-11ce-bfc1-08002be10318}\\0*' -ErrorAction SilentlyContinue",
      "foreach($r in $reg){$n=$r.'HardwareInformation.AdapterString';if(-not $n){$n=$r.DriverDesc};$m=$r.'HardwareInformation.qwMemorySize';if($n -and $m -and [double]$m -gt 0){$out+=\"$n ($([math]::Round([double]$m/1GB,1)) GB)\"}}",
      "if($out.Count -eq 0){Get-CimInstance Win32_VideoController -ErrorAction SilentlyContinue | ForEach-Object {$out+=\"$($_.Name) ($([math]::Round([double]$_.AdapterRAM/1GB,1)) GB)\"}}",
      "$out -join '; '"
    ].join("; ");
    const diskCmd = [
      "$d=Get-PhysicalDisk -ErrorAction SilentlyContinue | Select-Object -First 2 | ForEach-Object {\"$($_.MediaType) $([math]::Round($_.Size/1GB)) GB\"};",
      "$c=Get-PSDrive C -ErrorAction SilentlyContinue;",
      "$cf=if($c){[math]::Round($c.Free/1GB,1)}else{0};",
      "\"$($d -join ', ') | FREE_C:$cf GB\""
    ].join(" ");
    const [gpuRaw, diskRaw] = await Promise.all([runPs(gpuCmd, 3500), runPs(diskCmd, 3000)]);
    const gpuStr = gpuRaw.replace(/\bGB\b/g, "ГБ");
    const diskStr = diskRaw.replace("FREE_C:", "Свободно на C: ").replace(/\bGB\b/g, "ГБ");

    return {
      ok: true,
      reportText: [
        `CPU: ${cpuModel} (${cpuCores} пот., ${cpuSpeedMhz} МГц)`,
        `ОЗУ: ${ramTotalGb} ГБ (свободно ${ramFreeGb} ГБ)`,
        `GPU: ${gpuStr || "Не определена"}`,
        `Диск: ${diskStr || "Не определён"}`,
        `ОС: Windows ${os.release()} (${process.arch})`,
        `Экран: ${dispTxt}`,
        `Vektor AI: v${app.getVersion()} · GPU-режим: ${appConfig.disableHardwareAcceleration ? "Безопасный (без GPU)" : "Обычный"}`
      ].join("\n")
    };
  });

  ipcMain.handle("save-remote-opt-profile", (_ev, profile) => {
    if (!profile || typeof profile !== "object") return { ok: false };
    appConfig.remoteOptProfile = {
      allowModelSelect: profile.allowModelSelect !== false,
      allowF2: profile.allowF2 !== false,
      allowAltQ: profile.allowAltQ !== false,
      allowPtt: profile.allowPtt !== false,
      allowAmbient: profile.allowAmbient !== false,
      allowPcAgent: profile.allowPcAgent !== false,
      allowLocalScripts: profile.allowLocalScripts !== false,
      disableAnimations: Boolean(profile.disableAnimations),
      disableHardwareAcceleration: Boolean(profile.disableHardwareAcceleration),
      note: String(profile.note || "").slice(0, 180),
      receivedAt: new Date().toISOString()
    };
    saveConfig();
    broadcastToAllWindows("config-updated", {
      remoteOptProfile: appConfig.remoteOptProfile,
      remoteOptApplied: Boolean(appConfig.remoteOptApplied),
      effectiveCaps: getEffectiveFeatureCaps()
    });
    return { ok: true, profile: appConfig.remoteOptProfile };
  });

  async function runWindowsOcrOnDataUrl(dataUrl) {
    const raw = String(dataUrl || "");
    const m = raw.match(/^data:image\/([a-zA-Z0-9+.-]+);base64,(.+)$/);
    if (!m) return { ok: false, error: "Некорректное изображение" };
    const ext = m[1].toLowerCase().includes("png") ? "png" : "jpg";
    const tmpImg = path.join(os.tmpdir(), `vektor_ocr_${Date.now()}_${Math.random().toString(36).slice(2, 6)}.${ext}`);
    try {
      fs.writeFileSync(tmpImg, Buffer.from(m[2], "base64"));
      const psScript = getHelperPath("win-ocr.ps1");
      if (!fs.existsSync(psScript)) return { ok: false, error: "Модуль Windows OCR не найден" };
      const text = await new Promise((resolve, reject) => {
        execFile(
          "powershell.exe",
          ["-NoProfile", "-ExecutionPolicy", "Bypass", "-File", psScript, "-ImagePath", tmpImg],
          { windowsHide: true, timeout: 12000, maxBuffer: 1024 * 1024 },
          (err, stdout, stderr) => {
            if (err) reject(new Error(String(stderr || err.message || "Windows OCR error")));
            else resolve(String(stdout || "").trim());
          }
        );
      });
      return { ok: true, text };
    } catch (e) {
      return { ok: false, error: (e && e.message) || "Не удалось распознать через Windows OCR" };
    } finally {
      try { if (fs.existsSync(tmpImg)) fs.unlinkSync(tmpImg); } catch (_) {}
    }
  }

  ipcMain.handle("windows-ocr-image", async (_ev, { dataUrl } = {}) => runWindowsOcrOnDataUrl(dataUrl));

  // ==================== БУФЕР ОБМЕНА, ЖИВОЙ ПЕРЕВОД И РАСКЛАДКА IPC (helpers/clipboard-live-ipc.js) ====================
  clipboardLiveRuntime.registerIpc({ runWindowsOcrOnDataUrl });
  ipcMain.handle("youtube-fetch-transcript", async (_ev, { url } = {}) => {
    return await getV42Tools().fetchYoutubeTranscript(url || "");
  });

  ipcMain.handle("save-table-xlsx", async (_ev, { tsvText, suggestedName } = {}) => {
    try {
      const clean = String(tsvText || "").trim();
      if (!clean) return { ok: false, error: "Таблица пуста" };
      const buf = buildXlsxBufferFromText(clean);
      const dt = new Date();
      const stamp = `${dt.getFullYear()}-${String(dt.getMonth() + 1).padStart(2, "0")}-${String(dt.getDate()).padStart(2, "0")}_${String(dt.getHours()).padStart(2, "0")}-${String(dt.getMinutes()).padStart(2, "0")}`;
      const defName = String(suggestedName || `Vektor_Table_${stamp}.xlsx`).replace(/[<>:"/\\|?*]/g, "_");
      const res = await dialog.showSaveDialog({
        title: "Сохранить таблицу в Excel (.xlsx)",
        defaultPath: path.join(app.getPath("desktop"), defName.endsWith(".xlsx") ? defName : `${defName}.xlsx`),
        filters: [{ name: "Таблица Excel (*.xlsx)", extensions: ["xlsx"] }]
      });
      if (res.canceled || !res.filePath) return { ok: false, canceled: true };
      fs.writeFileSync(res.filePath, buf);
      try { shell.showItemInFolder(res.filePath); } catch (_) {}
      return { ok: true, filePath: res.filePath };
    } catch (e) {
      return { ok: false, error: (e && e.message) || "Ошибка сохранения .xlsx" };
    }
  });

  ipcMain.handle("rag-pick-sources", async (_ev, { mode = "folder", sessionId = "" } = {}) => {
    const props = mode === "folder" ? ["openDirectory"] : ["openFile", "multiSelections"];
    const res = await dialog.showOpenDialog({
      title: mode === "folder" ? "Выберите папку с документами / кодом для чата" : "Выберите документы (PDF, DOCX, XLSX, TXT, код)",
      properties: props,
      filters: mode === "folder" ? undefined : [
        { name: "Документы и код", extensions: ["pdf", "docx", "xlsx", "txt", "md", "csv", "json", "js", "ts", "py", "html", "css", "sql", "xml", "log", "cs", "cpp", "java", "go"] },
        { name: "Все файлы", extensions: ["*"] }
      ]
    });
    if (res.canceled || !res.filePaths || !res.filePaths.length) return { ok: false, canceled: true };
    return getV42Tools().indexRagPaths(res.filePaths, sessionId);
  });

  ipcMain.handle("rag-index-paths", (_ev, { paths = [], sessionId = "" } = {}) => {
    return getV42Tools().indexRagPaths(paths, sessionId);
  });

  ipcMain.handle("rag-search", (_ev, { sessionId = "", query = "", topK = 6 } = {}) => {
    return getV42Tools().searchRagSession(sessionId, query, topK);
  });

  ipcMain.handle("rag-clear", (_ev, { sessionId = "" } = {}) => {
    return getV42Tools().clearRagSession(sessionId);
  });

  // ==================== OLLAMA + ЖИВАЯ НАГРУЗКА ПК (helpers/ollama-manager.js) ====================
  const {
    isLocalOllamaUrl,
    isValidOllamaModelTag,
    ollamaTagMatches,
    pruneLocalOllamaProviders,
    syncInstalledOllamaCustomProviders,
    fetchLocalOllamaTags,
    setOllamaSyncCache,
    inspectOllamaModel,
    getCachedOllamaModelInfo,
    getOllamaVramSnapshot,
    getResolvedOllamaNumCtx,
    setResolvedOllamaNumCtx
  } = registerOllamaIpc({
    DEFAULT_GEMINI_MODEL,
    getAppConfig: () => appConfig,
    getOllamaLibraryWin: () => ollamaLibraryWin,
    openOllamaLibraryWindow,
    broadcastConfigSnap,
    saveConfig
  });
  ollamaApiRef.inspectOllamaModel = inspectOllamaModel;
  ollamaApiRef.getCachedOllamaModelInfo = getCachedOllamaModelInfo;
  ollamaApiRef.getOllamaVramSnapshot = getOllamaVramSnapshot;
  ollamaApiRef.getResolvedOllamaNumCtx = getResolvedOllamaNumCtx;
  ollamaApiRef.setResolvedOllamaNumCtx = setResolvedOllamaNumCtx;

  ipcMain.handle("api-keys-fetch-custom-models", async (_ev, { apiUrl = "", apiKey = "" } = {}) => {
    let rawUrl = String(apiUrl || "").trim();
    const key = String(apiKey || "").trim();
    if (!rawUrl) return { ok: false, error: "Сначала укажите URL API (например https://api.xingchiapi.com)." };
    if (!/^https?:\/\//i.test(rawUrl)) rawUrl = "https://" + rawUrl;
    let parsed;
    try { parsed = new URL(rawUrl); } catch (_) {
      return { ok: false, error: "Некорректный URL." };
    }
    const cleanPath = parsed.pathname.replace(/\/+$/, "");
    let modelsUrl = "";
    let chatUrl = "";
    if (/\/v1\/chat\/completions$/i.test(cleanPath)) {
      modelsUrl = `${parsed.origin}${cleanPath.replace(/\/chat\/completions$/i, "/models")}`;
      chatUrl = `${parsed.origin}${cleanPath}`;
    } else if (/\/chat\/completions$/i.test(cleanPath)) {
      modelsUrl = `${parsed.origin}${cleanPath.replace(/\/chat\/completions$/i, "/models")}`;
      chatUrl = `${parsed.origin}${cleanPath}`;
    } else if (/\/v1$/i.test(cleanPath)) {
      modelsUrl = `${parsed.origin}${cleanPath}/models`;
      chatUrl = `${parsed.origin}${cleanPath}/chat/completions`;
    } else if (/\/v1\/models$/i.test(cleanPath)) {
      modelsUrl = `${parsed.origin}${cleanPath}`;
      chatUrl = `${parsed.origin}${cleanPath.replace(/\/models$/i, "/chat/completions")}`;
    } else {
      modelsUrl = `${parsed.origin}${cleanPath}/v1/models`;
      chatUrl = `${parsed.origin}${cleanPath}/v1/chat/completions`;
    }
    try {
      const headers = { Accept: "application/json" };
      if (key) headers.Authorization = `Bearer ${key}`;
      const resp = await fetch(modelsUrl, { headers, signal: AbortSignal.timeout(12000) });
      const txt = await resp.text();
      if (!resp.ok) {
        return { ok: false, error: `HTTP ${resp.status}: ${txt.slice(0, 180)}`, modelsUrl, chatUrl };
      }
      let json = null;
      try { json = JSON.parse(txt); } catch (_) {}
      const list = Array.isArray(json && json.data)
        ? json.data
        : (Array.isArray(json && json.models) ? json.models : (Array.isArray(json) ? json : []));
      const ids = [...new Set(
        list.map((m) => (typeof m === "string" ? m : String((m && (m.id || m.name)) || ""))).filter(Boolean)
      )].sort((a, b) => a.localeCompare(b));
      if (!ids.length) {
        return { ok: false, error: "Сервер ответил OK, но список моделей пуст.", modelsUrl, chatUrl };
      }
      return { ok: true, models: ids, modelsUrl, chatUrl };
    } catch (err) {
      return { ok: false, error: (err && err.message) || "Не удалось подключиться к /v1/models", modelsUrl, chatUrl };
    }
  });

  ipcMain.handle("api-keys-upsert-custom", async (_ev, payload = {}) => {
    const name = String(payload.name || "").trim();
    const apiUrl = String(payload.apiUrl || "").trim();
    let model = String(payload.model || "").trim();
    const apiKey = String(payload.apiKey || "").trim();
    if (!name || !apiUrl || !model) {
      return { ok: false, error: "Заполните название, URL API и ID модели." };
    }
    if (isLocalOllamaUrl(apiUrl)) {
      if (!isValidOllamaModelTag(model)) {
        return {
          ok: false,
          error: "Некорректное имя модели Ollama. Выберите реально скачанную модель из списка (без «ollama run» и кириллицы)."
        };
      }
      const local = await fetchLocalOllamaTags();
      setOllamaSyncCache({ at: Date.now(), running: local.running, installed: local.installed });
      pruneLocalOllamaProviders(local.installed, { ollamaRunning: local.running });
      if (!local.running) {
        return {
          ok: false,
          error: "Ollama не запущена. Запустите Ollama и сначала скачайте модель через «📚 Посмотреть модели»."
        };
      }
      const matched = (local.installed || []).find((m) => ollamaTagMatches(m.name, model));
      if (!matched) {
        return {
          ok: false,
          error: `Модель «${model}» не скачана в Ollama. Выберите установленную модель или скачайте её в «📚 Посмотреть модели».`
        };
      }
      model = matched.name;
    }
    const list = dedupeCustomProvidersList(appConfig.customProviders);
    const normUrl = apiUrl.replace(/\/+$/, "").toLowerCase();
    const normModel = model.toLowerCase();
    let existingIdx = payload.id ? list.findIndex((p) => p.id === payload.id) : -1;
    if (existingIdx < 0) {
      existingIdx = list.findIndex(
        (p) => String(p.apiUrl || "").trim().replace(/\/+$/, "").toLowerCase() === normUrl &&
               String(p.model || "").trim().toLowerCase() === normModel
      );
    }
    if (existingIdx >= 0) {
      const prev = list[existingIdx];
      if (payload.backupOld && prev.apiKey && prev.apiKey !== apiKey) {
        pushKeyBackup({ kind: "custom", name: prev.name, apiUrl: prev.apiUrl, model: prev.model, apiKey: prev.apiKey, reason: "edit" });
      }
      list[existingIdx] = { ...prev, name, apiUrl, model, apiKey };
    } else {
      const id = `cp_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
      list.push({ id, name, apiUrl, model, apiKey });
    }
    appConfig.customProviders = dedupeCustomProvidersList(list);
    saveConfig();
    broadcastConfigSnap();
    return buildApiKeysState();
  });

  ipcMain.handle("api-keys-delete-custom", (_ev, { id, saveBackup } = {}) => {
    const list = Array.isArray(appConfig.customProviders) ? [...appConfig.customProviders] : [];
    const idx = list.findIndex((p) => p.id === id);
    if (idx >= 0) {
      const prev = list[idx];
      if (saveBackup) {
        pushKeyBackup({ kind: "custom", name: prev.name, apiUrl: prev.apiUrl, model: prev.model, apiKey: prev.apiKey || "(без ключа)", reason: "delete" });
      }
      list.splice(idx, 1);
      appConfig.customProviders = list;
      const deadId = `custom:${id}`;
      if (Array.isArray(appConfig.favoriteModels)) {
        appConfig.favoriteModels = appConfig.favoriteModels.filter((fid) => String(fid || "") !== deadId);
      }
      if (appConfig.agentModel === deadId) {
        appConfig.agentModel = DEFAULT_GEMINI_MODEL;
      }
      if (appConfig.previousAgentModel === deadId) {
        appConfig.previousAgentModel = "";
      }
      saveConfig();
      broadcastConfigSnap();
    }
    return buildApiKeysState();
  });

  ipcMain.handle("set-active-ru-gateway", async (_ev, { gatewayId } = {}) => {
    const nextGwId = ruGateways.normalizeGatewayId(gatewayId);
    const prevGwId = ruGateways.normalizeGatewayId(appConfig.activeRuGateway);
    const meta = ruGateways.getGatewayMeta(nextGwId);
    appConfig.activeRuGateway = nextGwId;
    ruGateways.ensureRuGatewayConfig(appConfig, DEFAULT_DEEPSEEK_URL);
    if (prevGwId !== nextGwId) {
      routerBalanceCache = { value: null, updatedAt: 0 };
      routerModelsCache.gwId = "";
      routerModelsCache.items = [];
      routerModelsCache.updatedAt = 0;
      const curAgent = String(appConfig.agentModel || "").trim();
      if (!curAgent || curAgent.startsWith("routerai:")) {
        appConfig.agentModel = `routerai:${meta.recommendedModel}`;
      }
      appConfig.deepseekModel = meta.recommendedModel;
    }
    saveConfig();
    broadcastConfigSnap();
    const bal = await fetchRouterBalance(true).catch(() => ({ success: false }));
    return {
      ok: true,
      activeRuGateway: nextGwId,
      keysState: buildApiKeysState(),
      balance: bal && bal.success ? bal.balance : null
    };
  });

  ipcMain.handle("get-ru-gateway-balance", async (_ev, { gatewayId, force = false } = {}) => {
    const gwId = ruGateways.normalizeGatewayId(gatewayId || appConfig.activeRuGateway);
    ruGateways.ensureRuGatewayConfig(appConfig, DEFAULT_DEEPSEEK_URL);
    if (gwId === appConfig.activeRuGateway) {
      const res = await fetchRouterBalance(Boolean(force));
      return {
        ok: Boolean(res && res.success),
        balance: res && res.success ? res.balance : null,
        gatewayId: gwId
      };
    }
    const key = String((appConfig.ruGatewayKeys && appConfig.ruGatewayKeys[gwId]) || "").trim()
      || (gwId === "routerai" ? DEFAULT_DEEPSEEK_KEY : "");
    return await ruGateways.fetchGatewayBalance(gwId, key, 8000);
  });

  ipcMain.handle("api-keys-restore-backup", (_ev, { backupId } = {}) => {
    const backups = Array.isArray(appConfig.savedKeyBackups) ? [...appConfig.savedKeyBackups] : [];
    const idx = backups.findIndex((b) => b.backupId === backupId);
    if (idx < 0) return { ok: false, error: "Резервная копия не найдена." };
    const b = backups[idx];
    if (ruGateways.RU_GATEWAY_IDS.includes(b.kind)) {
      ruGateways.ensureRuGatewayConfig(appConfig, DEFAULT_DEEPSEEK_URL);
      appConfig.ruGatewayKeys[b.kind] = b.apiKey;
      appConfig.activeRuGateway = b.kind;
      ruGateways.ensureRuGatewayConfig(appConfig, DEFAULT_DEEPSEEK_URL);
      routerBalanceCache = { value: null, updatedAt: 0 };
      fetchRouterBalance(true);
    } else if (b.kind === "google") {
      appConfig.geminiApiKey = b.apiKey;
      appConfig.googleKeyDeclined = false;
    } else if (b.kind === "custom") {
      const id = `cp_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
      appConfig.customProviders = [
        ...(appConfig.customProviders || []),
        { id, name: b.name || "Свой провайдер", apiUrl: b.apiUrl || "", model: b.model || "", apiKey: b.apiKey === "(без ключа)" ? "" : b.apiKey }
      ];
    }
    backups.splice(idx, 1);
    appConfig.savedKeyBackups = backups;
    saveConfig();
    broadcastConfigSnap();
    return buildApiKeysState();
  });

  ipcMain.handle("api-keys-remove-backup", (_ev, { backupId } = {}) => {
    appConfig.savedKeyBackups = (appConfig.savedKeyBackups || []).filter((b) => b.backupId !== backupId);
    saveConfig();
    return buildApiKeysState();
  });

  ipcMain.handle("api-keys-export-file", async (_ev, { fileName, content } = {}) => {
    const parentWin = modelsCatalogWin && !modelsCatalogWin.isDestroyed() ? modelsCatalogWin : undefined;
    const res = await dialog.showSaveDialog(parentWin, {
      title: "Сохранить резервную копию API-ключа",
      defaultPath: path.join(app.getPath("desktop"), fileName || "api-key-backup.txt"),
      filters: [{ name: "Текстовый файл (*.txt)", extensions: ["txt"] }]
    });
    if (res.canceled || !res.filePath) return { ok: false, canceled: true };
    try {
      fs.writeFileSync(res.filePath, String(content || ""), "utf8");
      return { ok: true, filePath: res.filePath };
    } catch (err) {
      return { ok: false, error: (err && err.message) || "Ошибка сохранения файла" };
    }
  });

  ipcMain.on("open-models-catalog", (_ev, payload) => {
    openModelsCatalogWindow((payload && payload.gatewayId) || "");
  });

  ipcMain.on("open-settings", (_ev, tab = "general") => {
    openSettingsWindow(tab || "general");
  });

  ipcMain.on("open-balance-history", () => {
    openBalanceHistoryWindow();
  });

  ipcMain.on("open-logs-folder", () => {
    openLogsFolder();
  });

  ipcMain.on("restart-app", () => {
    restartApplication();
  });

  ipcMain.handle("get-user-data-overview", () => getUserDataOverview());

  ipcMain.handle("open-data-path", (_ev, { targetPath } = {}) => {
    if (!targetPath || !fs.existsSync(targetPath)) return { ok: false, error: "Путь ещё не создан" };
    try {
      const st = fs.statSync(targetPath);
      if (st.isDirectory()) shell.openPath(targetPath);
      else shell.showItemInFolder(targetPath);
      return { ok: true };
    } catch (e) {
      return { ok: false, error: e.message };
    }
  });

  ipcMain.handle("uninstall-app", async (_ev, { mode = "wipe" } = {}) => uninstallApplication(mode));

  ipcMain.handle("get-models-catalog", async (_ev, { force, gatewayId } = {}) => {
    const [, catalog] = await Promise.all([
      syncInstalledOllamaCustomProviders(Boolean(force)),
      fetchRouterModelsCatalog(Boolean(force), String(gatewayId || ""))
    ]);
    const localOllamas = (appConfig.customProviders || []).filter((c) => c && isLocalOllamaUrl(c.apiUrl) && c.model);
    if (localOllamas.length) {
      await Promise.all([
        ...localOllamas.map((c) => inspectOllamaModel(c.model).catch(() => null)),
        getOllamaVramSnapshot().catch(() => ({ vramTotalGb: 0, vramFreeGb: 0 }))
      ]).then((results) => {
        const vramSnap = results[results.length - 1] || { vramTotalGb: 0, vramFreeGb: 0 };
        for (let i = 0; i < localOllamas.length; i++) {
          const info = results[i];
          if (info) {
            const resolved = resolveOllamaNumCtx({
              setting: appConfig.ollamaNumCtx || "auto",
              modelSizeGb: info.sizeGb,
              modelContextLength: info.contextLength,
              vramTotalGb: vramSnap.vramTotalGb,
              vramFreeGb: vramSnap.vramFreeGb
            });
            setResolvedOllamaNumCtx(localOllamas[i].model, resolved);
          }
        }
        if (catalog && Array.isArray(catalog.customProviders)) {
          catalog.customProviders = catalog.customProviders.map((cp) => {
            if (!isLocalOllamaUrl(cp.apiUrl)) return cp;
            const info = getCachedOllamaModelInfo(cp.model);
            return {
              ...cp,
              isLocalOllama: true,
              supportsTools: info ? Boolean(info.supportsToolsNative) : Boolean(cp.supportsTools),
              supportsPro: info ? Boolean(info.supportsPro) : Boolean(cp.supportsPro),
              paramsB: info && info.paramsB > 0 ? info.paramsB : (cp.paramsB || 0),
              supportsVision: info ? Boolean(info.supportsVision) : Boolean(cp.supportsVision),
              supportsThinking: info ? Boolean(info.supportsThinking) : Boolean(cp.supportsThinking),
              sizeGb: info && info.sizeGb > 0 ? info.sizeGb : (cp.sizeGb || 0),
              contextLength: getResolvedOllamaNumCtx(cp.model) || cp.contextLength || 8192
            };
          });
        }
      }).catch(() => {});
    }
    return catalog;
  });

  ipcMain.handle("select-agent-model", (_ev, { modelId } = {}) => {
    if (!modelId || typeof modelId !== "string") return { ok: false };
    const nextM = modelId.trim();
    if (nextM && appConfig.agentModel && appConfig.agentModel !== nextM) {
      appConfig.previousAgentModel = appConfig.agentModel;
    }
    appConfig.agentModel = nextM;
    saveConfig();
    syncPriceMonitorOnModelChange();
    broadcastToAllWindows("config-updated", {
      agentModel: appConfig.agentModel,
      previousAgentModel: appConfig.previousAgentModel || "",
      hasGoogleKey: Boolean((appConfig.geminiApiKey || "").trim()),
      hasRouterKey: Boolean((appConfig.deepseekApiKey || "").trim() || DEFAULT_DEEPSEEK_KEY),
      googleModels: getEnabledGoogleModelsForUi(),
      pcAgentEnabled: appConfig.pcAgentEnabled !== false,
      favoriteModels: getFavoriteModelsList()
    });
    return { ok: true, agentModel: appConfig.agentModel, previousAgentModel: appConfig.previousAgentModel || "" };
  });

  ipcMain.handle("toggle-favorite-model", (_ev, { modelId } = {}) => {
    const norm = normalizeFavoriteModelId(modelId);
    if (!norm) return { ok: false, favoriteModels: getFavoriteModelsList() };
    const cur = getFavoriteModelsList();
    const idx = cur.indexOf(norm);
    let action = "";
    if (idx >= 0) {
      cur.splice(idx, 1);
      action = "removed";
    } else {
      if (cur.length >= MAX_FAVORITE_MODELS) {
        return { ok: false, limitReached: true, max: MAX_FAVORITE_MODELS, favoriteModels: cur };
      }
      cur.push(norm);
      action = "added";
    }
    appConfig.favoriteModels = cur;
    saveConfig();
    broadcastToAllWindows("config-updated", {
      favoriteModels: cur
    });
    notifyPriceMonitorWindow();
    return { ok: true, action, max: MAX_FAVORITE_MODELS, favoriteModels: cur };
  });

  ipcMain.on("open-external", (_ev, { url }) => {
    if (url && (/^https?:\/\//i.test(url) || /^ms-settings:[a-z0-9_-]+$/i.test(url))) {
      shell.openExternal(url);
    }
  });

  ipcMain.on("copy-text", (_ev, { text }) => {
    if (typeof text === "string") clipboard.writeText(text);
  });

  ipcMain.handle("copy-image-data-url", (_ev, { dataUrl } = {}) => {
    try {
      const img = nativeImage.createFromDataURL(String(dataUrl || ""));
      if (!img || img.isEmpty()) return { ok: false, error: "Пустое изображение" };
      clipboard.writeImage(img);
      setImmediate(() => { clipboardLiveRuntime.triggerClipboardPollNow(); });
      return { ok: true };
    } catch (e) {
      return { ok: false, error: (e && e.message) || "Ошибка копирования" };
    }
  });

  ipcMain.handle("save-screenshot-file", (_ev, { dataUrl } = {}) => {
    try {
      if (!dataUrl || typeof dataUrl !== "string") return { ok: false, error: "Пустое изображение" };
      const dir = getScreenshotSaveDir();
      fs.mkdirSync(dir, { recursive: true });
      const now = new Date();
      const pad2 = (n) => String(n).padStart(2, "0");
      const name = `Vektor_${now.getFullYear()}-${pad2(now.getMonth() + 1)}-${pad2(now.getDate())}_${pad2(now.getHours())}-${pad2(now.getMinutes())}-${pad2(now.getSeconds())}.png`;
      const filePath = path.join(dir, name);
      const m = dataUrl.match(/^data:image\/[^;]+;base64,(.+)$/);
      const buf = m ? Buffer.from(m[1], "base64") : nativeImage.createFromDataURL(dataUrl).toPNG();
      if (!buf || !buf.length) return { ok: false, error: "Не удалось закодировать PNG" };
      fs.writeFileSync(filePath, buf);
      const cursor = screen.getCursorScreenPoint();
      const activeDisp = screen.getDisplayNearestPoint(cursor);
      showSilentScreenshotToast(activeDisp, "Скриншот сохранён");
      return { ok: true, filePath, fileName: name };
    } catch (err) {
      return { ok: false, error: (err && err.message) || "Ошибка сохранения" };
    }
  });

  ipcMain.handle("pick-screenshot-dir", async (ev) => {
    try {
      const parentWin = BrowserWindow.fromWebContents(ev.sender);
      const res = await dialog.showOpenDialog(parentWin || undefined, {
        title: "Выберите папку для сохранения скриншотов",
        defaultPath: getScreenshotSaveDir(),
        properties: ["openDirectory", "createDirectory"]
      });
      if (res.canceled || !res.filePaths || !res.filePaths[0]) return { ok: false, canceled: true };
      appConfig.screenshotSaveDir = res.filePaths[0];
      saveConfig();
      return { ok: true, dir: appConfig.screenshotSaveDir };
    } catch (err) {
      return { ok: false, error: (err && err.message) || "Ошибка выбора папки" };
    }
  });

  ipcMain.handle("open-screenshot-dir", async () => {
    try {
      const dir = getScreenshotSaveDir();
      fs.mkdirSync(dir, { recursive: true });
      await shell.openPath(dir);
      return { ok: true, dir };
    } catch (_) {
      return { ok: false };
    }
  });

  ipcMain.handle("pick-workspace-dir", async (ev) => {
    try {
      const parentWin = BrowserWindow.fromWebContents(ev.sender);
      const res = await dialog.showOpenDialog(parentWin || undefined, {
        title: "Выберите рабочую папку для этого чата",
        defaultPath: app.getPath("desktop"),
        properties: ["openDirectory", "createDirectory"]
      });
      if (res.canceled || !res.filePaths || !res.filePaths[0]) return { ok: false, canceled: true };
      const dir = path.resolve(res.filePaths[0]);
      return { ok: true, path: dir, name: path.basename(dir) || dir };
    } catch (err) {
      return { ok: false, error: (err && err.message) || "Ошибка выбора папки" };
    }
  });

  ipcMain.handle("validate-workspace-dir", async (_ev, { dirPath } = {}) => {
    try {
      let raw = String(dirPath || "").trim().replace(/^["']|["']$/g, "");
      if (/^file:\/\//i.test(raw)) {
        try {
          raw = decodeURIComponent(raw.replace(/^file:\/+/i, "")).replace(/\//g, "\\");
          if (/^\\[a-zA-Z]:\\/.test(raw)) raw = raw.slice(1);
        } catch (_) {}
      }
      if (!raw || !fs.existsSync(raw)) return { ok: false, error: "Папка не найдена" };
      const st = fs.statSync(raw);
      const dir = st.isDirectory() ? path.resolve(raw) : path.dirname(path.resolve(raw));
      return { ok: true, path: dir, name: path.basename(dir) || dir, fromFile: !st.isDirectory() };
    } catch (err) {
      return { ok: false, error: (err && err.message) || "Не удалось открыть папку" };
    }
  });

  ipcMain.handle("save-code-snippet", async (ev, { code, lang, suggestedName } = {}) => {
    try {
      const extMap = {
        python: "py", py: "py", javascript: "js", js: "js", typescript: "ts", ts: "ts",
        html: "html", css: "css", json: "json", yaml: "yaml", yml: "yaml",
        cpp: "cpp", "c++": "cpp", c: "c", ino: "ino", arduino: "ino",
        csharp: "cs", cs: "cs", java: "java", go: "go", rust: "rs", rs: "rs",
        php: "php", ruby: "rb", sql: "sql", bash: "sh", sh: "sh",
        powershell: "ps1", ps1: "ps1", bat: "bat", cmd: "cmd", xml: "xml",
        markdown: "md", md: "md", lua: "lua", txt: "txt"
      };
      const ext = extMap[String(lang || "").toLowerCase().trim()] || "txt";
      const baseName = String(suggestedName || `snippet.${ext}`).replace(/[<>:"/\\|?*]+/g, "_");
      const defaultPath = path.join(app.getPath("downloads"), baseName);
      const win = BrowserWindow.fromWebContents(ev.sender);
      const res = await dialog.showSaveDialog(win || undefined, {
        title: "Сохранить код",
        defaultPath,
        filters: [
          { name: `Файл кода (*.${ext})`, extensions: [ext] },
          { name: "Все файлы (*.*)", extensions: ["*"] }
        ]
      });
      if (res.canceled || !res.filePath) return { ok: false, canceled: true };
      fs.writeFileSync(res.filePath, String(code || ""), "utf8");
      return { ok: true, path: res.filePath };
    } catch (e) {
      return { ok: false, error: (e && e.message) || "Ошибка сохранения" };
    }
  });

  ipcMain.handle("read-clipboard-text", () => {
    try {
      return clipboard.readText() || "";
    } catch (_) {
      return "";
    }
  });

  ipcMain.on("open-card", (ev, payload) => {
    const srcWin = BrowserWindow.fromWebContents(ev.sender);
    if (srcWin === toolbarWin) closeToolbarWindow();
    openCardWindow(payload, srcWin !== toolbarWin ? srcWin : null);
  });

  ipcMain.handle("quick-prompts-get", () => ({
    ok: true,
    items: quickPromptsHelper.normalizeQuickPrompts(appConfig.quickPrompts)
  }));
  ipcMain.handle("quick-prompts-save", (_ev, { items } = {}) => {
    const normalized = quickPromptsHelper.normalizeQuickPrompts(Array.isArray(items) ? items : []);
    appConfig.quickPrompts = normalized;
    saveConfig();
    broadcastToAllWindows("quick-prompts-updated", normalized);
    return { ok: true, items: normalized };
  });
  ipcMain.handle("quick-prompts-reset", () => {
    const def = quickPromptsHelper.cloneDefaultQuickPrompts();
    appConfig.quickPrompts = def;
    saveConfig();
    broadcastToAllWindows("quick-prompts-updated", def);
    return { ok: true, items: def };
  });
  ipcMain.on("open-agent-with-prompt", (ev, { text = "", imageDataUrl = "", autoSend = false } = {}) => {
    const srcWin = BrowserWindow.fromWebContents(ev.sender);
    if (srcWin === toolbarWin) closeToolbarWindow();
    const win = openAgentWindow(false, { keepCurrentTab: true });
    if (win && !win.isDestroyed()) {
      const sendPayload = () => {
        if (!win || win.isDestroyed()) return;
        bringWindowAboveEverything(win, true);
        win.webContents.send("agent-new-chat-insert", {
          text: String(text || ""),
          imageDataUrl: String(imageDataUrl || ""),
          autoSend: Boolean(autoSend)
        });
      };
      const meta = cardMeta.get(win.id);
      if (meta && meta.loaded) sendPayload();
      else win.webContents.once("did-finish-load", () => setTimeout(sendPayload, 120));
    }
  });

  ipcMain.on("window-minimize-self", (ev) => {
    const win = BrowserWindow.fromWebContents(ev.sender);
    if (!win || win.isDestroyed()) return;
    try { win.minimize(); } catch (_) {}
  });

  ipcMain.handle("app-check-updates", async (_ev, { manual = true } = {}) => checkForAppUpdates({ manual: Boolean(manual) }));
  ipcMain.handle("app-download-install-update", async () => downloadAndInstallAppUpdate());
  ipcMain.handle("app-launch-downloaded-update", async () => {
    if (!getLastDownloadedUpdatePath() || !fs.existsSync(getLastDownloadedUpdatePath())) {
      return { ok: false, error: "Файл установщика не найден. Нажмите «Скачать обновление» ещё раз." };
    }
    try {
      const err = await shell.openPath(getLastDownloadedUpdatePath());
      if (err) return { ok: false, error: err };
      return { ok: true };
    } catch (e) {
      return { ok: false, error: (e && e.message) || "Не удалось запустить установщик" };
    }
  });
  ipcMain.handle("app-show-downloaded-update", () => {
    if (!getLastDownloadedUpdatePath() || !fs.existsSync(getLastDownloadedUpdatePath())) return { ok: false };
    try { shell.showItemInFolder(getLastDownloadedUpdatePath()); return { ok: true }; } catch (_) { return { ok: false }; }
  });
  ipcMain.handle("telemetry-get-meta", () => ({
    isDevReceiver: IS_DEV_LOG_RECEIVER,
    appVersion: app.getVersion(),
    releasesRepo: GITHUB_RELEASES_REPO,
    autoSendErrorLogs: appConfig.autoSendErrorLogs !== false,
    latestUpdate: getLatestAvailableUpdate(),
$1testerUnreadCount: getTesterUnreadCount(),
$1devUnreadCountTotal: getDevUnreadCountTotal()
  }));

  ipcMain.on("open-tester-manager", () => openTesterManagerWindow());
  ipcMain.on("open-dev-chat", () => {
    if (!IS_DEV_LOG_RECEIVER && appConfig.autoSendErrorLogs === false) return;
    openDevChatWindow();
  });
  ipcMain.on("open-price-monitor", () => openPriceMonitorWindow());
  ipcMain.handle("price-monitor-get", async () => {
    const st = loadDevPriceMonitorState();
    if (!st.lastCheckedAt) return await checkRouterAiPrices({ manual: false });
    return getDevPricePayload();
  });
  ipcMain.handle("price-monitor-refresh", async () => {
    return await checkRouterAiPrices({ manual: true });
  });
  ipcMain.handle("price-monitor-reset-baseline", async () => {
    const st = loadDevPriceMonitorState();
    const primaryId = getPrimaryMonitoredModelId();
    const trackedModels = getTrackedPriceModels();
    const nowIso = new Date().toISOString();
    st.baseline = {};
    for (const item of trackedModels) {
      const c = st.current && st.current[item.id];
      if (c && c.available) {
        st.baseline[item.id] = { inRub: c.inRub, outRub: c.outRub, cacheRub: c.cacheRub, setAt: nowIso };
      }
    }
    st.lastAlertedPriceKey = "";
    st.hasUnreadAlert = false;
    const prim = st.current && st.current[primaryId];
    pushDevPriceEvent(
      st,
      "info",
      prim && prim.available
        ? `Новая базовая цена зафиксирована вручную: ${prim.inRub.toFixed(2)} / ${prim.outRub.toFixed(2)} ₽ за 1M.`
        : "Базовая цена сброшена."
    );
    saveDevPriceMonitorState(st);
    updateTrayMenu();
    notifyPriceMonitorWindow();
    return getDevPricePayload();
  });
  ipcMain.handle("price-monitor-set-threshold", async (_ev, { pct = 15 } = {}) => {
    const st = loadDevPriceMonitorState();
    const val = Math.max(5, Math.min(200, Math.round(Number(pct) || 15)));
    st.alertThresholdPct = val;
    st.lastAlertedPriceKey = "";
    saveDevPriceMonitorState(st);
    notifyPriceMonitorWindow();
    return getDevPricePayload();
  });
  ipcMain.handle("price-monitor-clear-alert", async () => {
    const st = loadDevPriceMonitorState();
    if (st.hasUnreadAlert) {
      st.hasUnreadAlert = false;
      saveDevPriceMonitorState(st);
      updateTrayMenu();
    }
    return { ok: true };
  });
  ipcMain.handle("testers-get-overview", async (_ev, { forceRelease = false } = {}) => fetchAllTestersOverview(Boolean(forceRelease)));
  ipcMain.handle("testers-rename", async (_ev, { testerId = "", customName = "" } = {}) => {
    const tid = String(testerId || "").trim();
    if (!tid) return { ok: false, error: "Не указан тестер" };
    const clean = String(customName || "").trim().slice(0, 48);
    const cur = await ghReadJsonFile("testers/_nicknames.json");
    const map = (cur.exists && cur.data && typeof cur.data === "object") ? { ...cur.data } : { ...(appConfig.testerNicknames || {}) };
    if (clean) map[tid] = clean;
    else delete map[tid];
    appConfig.testerNicknames = map;
    saveConfig();
    const wr = await ghWriteJsonFile("testers/_nicknames.json", map, `rename tester ${tid}`, cur.sha || "");
    return { ok: true, savedRemote: Boolean(wr && wr.ok), customName: clean };
  });
  ipcMain.handle("testers-delete", async (_ev, { testerId = "" } = {}) => {
    return await deleteTesterFromRemote(testerId);
  });
  ipcMain.handle("testers-set-chat-status", async (_ev, { testerId = "", status = "pending" } = {}) => {
    return await setTesterChatStatus(testerId, status);
  });
  ipcMain.handle("testers-get-attachment", async (_ev, { remotePath = "", mime = "application/octet-stream", name = "file", saveToDisk = false } = {}) => {
    if (!IS_DEV_LOG_RECEIVER) return { ok: false, error: "Доступно только разработчику" };
    const r = await ghReadBinaryFile(remotePath);
    if (!r.ok) return r;
    if (saveToDisk) {
      try {
        const safeName = path.basename(String(name || "attachment")).replace(/[^a-zA-Z0-9._-]/g, "_") || "attachment";
        const picked = await dialog.showSaveDialog(getTesterManagerWin() || null, {
          title: "Сохранить вложение из чата",
          defaultPath: path.join(app.getPath("downloads"), safeName)
        });
        if (picked.canceled || !picked.filePath) return { ok: false, canceled: true };
        fs.writeFileSync(picked.filePath, Buffer.from(r.base64, "base64"));
        return { ok: true, savedPath: picked.filePath };
      } catch (e) {
        return { ok: false, error: (e && e.message) || "Не удалось сохранить файл" };
      }
    }
    return { ok: true, dataUrl: `data:${mime};base64,${r.base64}` };
  });
  ipcMain.handle("testers-send-dev-msg", async (_ev, { testerId = "", text = "" } = {}) => {
    return await appendChatMessage(String(testerId || "").trim(), "dev", text);
  });
  ipcMain.handle("testers-mark-read", (_ev, { testerId = "", lastMsgId = "" } = {}) => {
    if (testerId && lastMsgId) {
      appConfig.devChatReadIds = appConfig.devChatReadIds || {};
      appConfig.devChatReadIds[testerId] = lastMsgId;
      saveConfig();
    }
    return { ok: true };
  });
  ipcMain.handle("dev-chat-load", async () => {
    const loaded = await loadTesterChatState();
    const { testerId, messages, chatStatus } = loaded;
    if (messages.length) {
      appConfig.testerChatReadId = messages[messages.length - 1].id;
      saveConfig();
      if (getTesterUnreadCount() > 0) {
        clearTesterUnreadCount();
        updateTrayMenu();
      }
    }
    return { ok: Boolean(loaded.ok), testerId, chatStatus, messages, error: loaded.error };
  });
  ipcMain.handle("dev-chat-send", async (_ev, { text = "", attachment = null } = {}) => {
    if (!IS_DEV_LOG_RECEIVER && appConfig.autoSendErrorLogs === false) {
      return { ok: false, error: "Включите функцию «Отправлять обезличенную диагностику и логи ошибок разработчику» в Настройках → Основные, чтобы писать разработчику." };
    }
    const testerId = getStableTesterId();
    const res = await appendChatMessage(testerId, "tester", text, attachment);
    // Не создаём одновременную гонку POST-запросов на релей во время отправки вложения — обновляем статус после
    setTimeout(() => { try { pushTesterHeartbeat(true); } catch (_) {} }, 1200);
    return res;
  });
  ipcMain.handle("dev-chat-mark-read", (_ev, { lastMsgId = "" } = {}) => {
    if (lastMsgId) {
      appConfig.testerChatReadId = lastMsgId;
      saveConfig();
    }
    if (getTesterUnreadCount() > 0) {
      clearTesterUnreadCount();
      updateTrayMenu();
    }
    return { ok: true };
  });

  // Голосовой ввод F8: распознавание через RouterAI (google/gemini-3.1-flash-lite, ~0.015–0.02 ₽ за 10с)
  ipcMain.handle("voice-transcribe-audio", async (_ev, { audioBase64 = "", durationSec = 0, filePath = "", format = "", fileName = "", fastDialogue = false } = {}) => {
    let b64 = String(audioBase64 || "").trim();
    let audioFmt = String(format || "").toLowerCase().replace(/^\./, "");
    const isFileMode = Boolean(filePath || fileName);
    if (!b64 && filePath) {
      try {
        const fp = String(filePath).trim();
        if (!fs.existsSync(fp)) return { ok: false, error: `Аудио-файл не найден: ${fp}` };
        const st = fs.statSync(fp);
        if (st.size > 25 * 1024 * 1024) {
          return { ok: false, error: "Аудио-файл больше 25 МБ — попробуйте обрезать или сжать его." };
        }
        b64 = fs.readFileSync(fp).toString("base64");
        if (!audioFmt) audioFmt = path.extname(fp).toLowerCase().replace(/^\./, "");
      } catch (e) {
        return { ok: false, error: `Не удалось прочитать аудио-файл: ${(e && e.message) || ""}` };
      }
    }
    if (!b64 || b64.length < 100) {
      return { ok: false, error: "Запись слишком короткая — удерживайте или говорите чуть дольше." };
    }
    if (audioFmt === "oga" || audioFmt === "opus") audioFmt = "ogg";
    if (!["wav", "mp3", "ogg", "m4a", "aac", "flac", "webm"].includes(audioFmt)) audioFmt = "wav";

    const creds = getActiveRuGatewayCreds();
    const apiKey = creds.apiKey;
    const apiUrl = creds.apiUrl;
    if (!apiKey) {
      return {
        ok: false,
        errorCode: "ROUTERAI_KEY_MISSING",
        error: `Для ИИ-распознавания голоса и аудио нужен API-ключ ${creds.meta.name} (вкладка «Агрегаторы ИИ»).`
      };
    }

    const beforeBal = routerBalanceCache.value;
    // Для живого диалога (fastDialogue) на RouterAI используем сверхбыстрый /api/v1/audio/transcriptions
    // (openai/gpt-4o-mini-transcribe ~650мс, резерв mistralai/voxtral-mini-transcribe-3-1 ~635мс — в 2.5× быстрее Gemini Flash Lite!)
    if (fastDialogue && !isFileMode && apiUrl.includes("routerai.ru")) {
      const fastSttModels = ["openai/gpt-4o-mini-transcribe", "mistralai/voxtral-mini-transcribe-3-1"];
      const wavBytes = Buffer.from(b64, "base64");
      const mimeMap = { wav: "audio/wav", mp3: "audio/mpeg", ogg: "audio/ogg", flac: "audio/flac", webm: "audio/webm", m4a: "audio/mp4" };
      const sttMime = mimeMap[audioFmt] || "audio/wav";
      for (const sttModel of fastSttModels) {
        const tStt0 = Date.now();
        try {
          const ctrlFast = new AbortController();
          const tmFast = setTimeout(() => ctrlFast.abort(), 9000);
          const form = new FormData();
          form.append("file", new Blob([wavBytes], { type: sttMime }), `speech.${audioFmt}`);
          form.append("model", sttModel);
          form.append("language", "ru");
          const respFast = await fetch("https://routerai.ru/api/v1/audio/transcriptions", {
            method: "POST",
            signal: ctrlFast.signal,
            headers: { Authorization: `Bearer ${apiKey}` },
            body: form
          });
          clearTimeout(tmFast);
          if (respFast.status === 401) {
            return {
              ok: false,
              errorCode: "ROUTERAI_KEY_INVALID",
              error: "API-ключ RouterAI недействителен (401). Проверьте ключ по инструкции RouterAI."
            };
          }
          if (respFast.ok) {
            const jFast = await respFast.json().catch(() => null);
            const rawTxt = String((jFast && jFast.text) || "").replace(/^["«]|["»]$/g, "").trim();
            if (!rawTxt) {
              return { ok: false, empty: true, sttModel, elapsedMs: Date.now() - tStt0, error: "Речь не распознана — тишина или шум." };
            }
            const dur = Math.max(1, Math.round(durationSec || 0));
            setTimeout(async () => {
              try {
                const fresh = await fetchRouterBalance(true);
                if (fresh && fresh.success && typeof beforeBal === "number" && typeof fresh.balance === "number") {
                  const spent = Math.max(0, beforeBal - fresh.balance);
                  if (spent > 0.00005) {
                    addBalanceHistoryEntry({
                      type: "spend",
                      amount: spent,
                      balanceAfter: fresh.balance,
                      action: "🎙 Быстрый голосовой диалог (STT)",
                      model: sttModel,
                      detail: `${dur}с: ${rawTxt.slice(0, 60)}`
                    });
                  }
                }
              } catch (_) {}
            }, 2500);
            return { ok: true, text: rawTxt, isSong: false, songGuess: "", sttModel, elapsedMs: Date.now() - tStt0 };
          }
        } catch (_) {}
      }
    }

    const transcribePrompt = isFileMode
      ? "Ты точный расшифровщик аудио, голосовых сообщений и песен. Если на записи МУЗЫКАЛЬНАЯ ПЕСНЯ (музыка + вокал), на самой первой строке напиши строго: [SONG: Исполнитель — Название] (если узнал песню) или [SONG: UNKNOWN] (если не уверен), а со следующей строки максимально точно расшифруй ВСЕ услышанные слова песни (куплеты, припевы, на языке оригинала). Если это ОБЫЧНАЯ РЕЧЬ / голосовое сообщение (не песня) — НЕ пиши [SONG], просто выведи чистый текст речи с правильной пунктуацией и абзацами (если несколько говорящих — отделяй реплики), без вводных слов. Если на записи тишина или только шум без слов, ответь строго: [EMPTY]"
      : (fastDialogue
        ? "Расшифруй речь (обычно русский, возможны ИТ-термины). Выведи ТОЛЬКО текст без комментариев и кавычек. Если тишина/шум — строго [EMPTY]."
        : "Ты точный диктовщик. Расшифруй речь пользователя на том языке, на котором он говорит (обычно русский, возможны английские ИТ-термины и названия программ). Выведи ТОЛЬКО чистый распознанный текст с правильной пунктуацией, без комментариев, без кавычек и без меток времени. Если на записи тишина или неразборчивый шум, ответь строго: [EMPTY]");
    try {
      const ctrl = new AbortController();
      const tm = setTimeout(() => ctrl.abort(), isFileMode ? 75000 : (fastDialogue ? 12000 : 22000));
      const resp = await fetch(apiUrl, {
        method: "POST",
        signal: ctrl.signal,
        headers: {
          "Content-Type": "application/json",
          "Authorization": `Bearer ${apiKey}`
        },
        body: JSON.stringify({
          model: "google/gemini-3.1-flash-lite",
          messages: [
            {
              role: "user",
              content: [
                { type: "text", text: transcribePrompt },
                { type: "input_audio", input_audio: { data: b64, format: audioFmt } }
              ]
            }
          ],
          temperature: 0,
          max_tokens: isFileMode ? 4096 : (fastDialogue ? 220 : 1200)
        })
      });
      clearTimeout(tm);

      if (!resp.ok) {
        if (resp.status === 401) {
          return {
            ok: false,
            errorCode: "ROUTERAI_KEY_INVALID",
            error: "API-ключ RouterAI недействителен (401). Проверьте ключ по инструкции RouterAI."
          };
        }
        const errJ = await resp.json().catch(() => null);
        const msg = (errJ && errJ.error && (errJ.error.message || errJ.error)) || `Ошибка API (${resp.status})`;
        return { ok: false, error: typeof msg === "string" ? msg : JSON.stringify(msg) };
      }

      const data = await resp.json().catch(() => null);
      let text = String(data && data.choices && data.choices[0] && data.choices[0].message && data.choices[0].message.content || "").trim();
      if (!text || /^\[EMPTY\]/i.test(text)) {
        return { ok: false, empty: true, error: isFileMode ? "В аудиозаписи не удалось распознать речь (тишина или сильный шум)." : "Речь не распознана — говорите чуть громче или проверьте выбранный микрофон Windows." };
      }
      let isSong = false;
      let songGuess = "";
      const songM = text.match(/^\[SONG:\s*([^\]]*)\]\s*(?:\r?\n|$)/i);
      if (songM) {
        isSong = true;
        const g = String(songM[1] || "").trim();
        if (g && !/^unknown$/i.test(g)) songGuess = g;
        text = text.slice(songM[0].length).trim();
      }
      text = text.replace(/^["«]|["»]$/g, "").trim();

      if (apiUrl.includes("routerai.ru")) {
        const dur = Math.max(1, Math.round(durationSec || 0));
        const lblName = fileName || (filePath ? path.basename(filePath) : "");
        setTimeout(async () => {
          try {
            const fresh = await fetchRouterBalance(true);
            if (fresh && fresh.success && typeof beforeBal === "number" && typeof fresh.balance === "number") {
              const spent = Math.max(0, beforeBal - fresh.balance);
              if (spent > 0.00005) {
                addBalanceHistoryEntry({
                  type: "spend",
                  amount: spent,
                  balanceAfter: fresh.balance,
                  action: isSong ? "🎵 Распознавание песни" : (isFileMode ? "🎙 Расшифровка аудио" : "🎙 Голосовой ввод"),
                  model: "google/gemini-3.1-flash-lite",
                  detail: isFileMode ? `${lblName}: ${text.slice(0, 60)}` : `${dur}с: ${text.slice(0, 60)}`
                });
              }
            }
          } catch (_) {}
        }, 2200);
      }
      return { ok: true, text, isSong, songGuess };
    } catch (err) {
      return { ok: false, error: (err && err.name === "AbortError") ? "Превышено время ожидания распознавания." : ((err && err.message) || "Ошибка соединения") };
    }
  });

  // Голосовой ввод F8: запуск встроенной бесплатной диктовки Windows (Win+H)
  ipcMain.handle("voice-trigger-win-dictation", async () => {
    try {
      const ps = `
Add-Type -TypeDefinition @"
using System;
using System.Runtime.InteropServices;
public class WinHDict {
  [DllImport("user32.dll")] public static extern void keybd_event(byte bVk, byte bScan, uint dwFlags, UIntPtr dwExtraInfo);
  public static void Trigger() {
    keybd_event(0x5B, 0, 0, UIntPtr.Zero);
    keybd_event(0x48, 0, 0, UIntPtr.Zero);
    System.Threading.Thread.Sleep(45);
    keybd_event(0x48, 0, 2, UIntPtr.Zero);
    keybd_event(0x5B, 0, 2, UIntPtr.Zero);
  }
}
"@
[WinHDict]::Trigger()
`;
      await new Promise((resolve) => {
        execFile("powershell.exe", ["-NoProfile", "-WindowStyle", "Hidden", "-Command", ps], { windowsHide: true, timeout: 4500 }, () => resolve());
      });
      return { ok: true };
    } catch (err) {
      return { ok: false, error: (err && err.message) || "Не удалось вызвать Win+H" };
    }
  });

  ipcMain.handle("save-chat-log", async (_ev, payload = {}) => {
    try {
      const dir = getLogsDir();
      fs.mkdirSync(dir, { recursive: true });
      const ts = formatLogTimestamp(new Date());
      const safeVer = String(app.getVersion() || "0").replace(/[^0-9A-Za-z._-]/g, "");
      const fileName = `${ts.datePart}_${ts.timePart}_v${safeVer}_chat.log`;
      const filePath = path.join(dir, fileName);

      const rawModelId = String(payload.model || "?");
      let modelDesc = rawModelId;
      let activeCustomInfo = null;
      if (rawModelId.startsWith("custom:")) {
        const cid = rawModelId.slice(7);
        const cp = (Array.isArray(appConfig.customProviders) ? appConfig.customProviders : []).find((p) => p && p.id === cid);
        if (cp) {
          modelDesc = `${rawModelId} (${cp.name || "Свой API"} · ${cp.model || "?"} @ ${cp.apiUrl || "?"})`;
          activeCustomInfo = {
            name: cp.name || "",
            model: cp.model || "",
            apiUrl: cp.apiUrl || "",
            isLocalOllama: isLocalOllamaUrl(cp.apiUrl)
          };
        }
      }

      const header = [
        `=== Vektor AI Chat Log ===`,
        `Time: ${ts.iso}`,
        `AppVersion: v${app.getVersion()} | OS: ${os.platform()} ${os.release()} (${os.arch()}) | Electron: ${process.versions.electron}`,
        `Tab: ${payload.tabTitle || "Чат"} | Model: ${modelDesc} | PcAgent: ${Boolean(payload.pcAgentEnabled)} | AgentPro: ${Boolean(payload.agentProEnabled)}`,
        `============================================================`,
        ""
      ];

      const entries = Array.isArray(payload.entries) ? payload.entries : [];
      const body = entries.map((e, idx) => {
        const lines = [`--- #${idx + 1} [${e.role || "?"}] ${e.at || ""} ---`];
        if (e.text) lines.push(redactSecrets(String(e.text)));
        if (e.raw && e.raw !== e.text) {
          lines.push(`[RAW AI OUTPUT]:\n${redactSecrets(String(e.raw))}`);
        }
        if (Array.isArray(e.actions) && e.actions.length) {
          lines.push(`[ACTIONS]:\n${redactSecrets(JSON.stringify(e.actions, null, 2))}`);
        }
        return lines.join("\n");
      });

      const snap = collectDiagnosticSnapshot();
      snap.activeModel = activeCustomInfo || { id: rawModelId, isLocalOllama: false };
      snap.ultraChatOnlyMode = Boolean(appConfig.ultraChatOnlyMode);
      snap.disableHardwareAcceleration = Boolean(appConfig.disableHardwareAcceleration);
      if (activeCustomInfo && activeCustomInfo.isLocalOllama) {
        try {
          const ol = await fetchLocalOllamaTags();
          snap.ollama = { running: ol.running, installedCount: ol.installed.length, installed: ol.installed.map((m) => m.name) };
        } catch (_) {
          snap.ollama = { running: false, installedCount: 0, installed: [] };
        }
      }
      const fullText = [
        ...header,
        ...body,
        "",
        "=== DIAGNOSTICS ===",
        redactSecrets(JSON.stringify(snap, null, 2))
      ].join("\n\n");

      fs.writeFileSync(filePath, fullText, "utf8");
      clipboard.writeText(fullText);
      let uploadedToDev = false;
      const diagDisabled = appConfig.autoSendErrorLogs === false;
      if (!IS_DEV_LOG_RECEIVER && !diagDisabled) {
        uploadedToDev = await uploadLogFileToGitHub(filePath, "chat");
      }
      return { ok: true, filePath, fileName, uploadedToDev, diagDisabled };
    } catch (err) {
      return { ok: false, error: (err && err.message) || "Не удалось сохранить лог чата" };
    }
  });

  ipcMain.handle("agent-chats-load", () => loadSavedAgentChats());

  // ==================== IPC АВТОМАТИЗАЦИЙ И УМНЫХ ДЕЖУРНЫХ (helpers/automations-ipc.js) ====================
  automationsRuntime.registerIpc();
  ipcMain.handle("agent-new-chat-insert", async (_ev, payload = {}) => {
    const clean = String((payload && payload.text) || "").trim();
    const imgUrl = String((payload && payload.imageDataUrl) || "").trim();
    const autoSend = Boolean(payload && payload.autoSend);
    if (!clean && !imgUrl) return { success: false };
    const win = openAgentWindow(false, { keepCurrentTab: true });
    if (!win || win.isDestroyed()) return { success: false };
    const sendNow = () => {
      if (win && !win.isDestroyed()) {
        try { bringWindowAboveEverything(win, true); } catch (_) {}
        win.webContents.send("agent-new-chat-insert", { text: clean, autoSend, imageDataUrl: imgUrl });
      }
    };
    const meta = cardMeta.get(win.id);
    if (meta && meta.loaded) {
      sendNow();
    } else {
      win.webContents.once("did-finish-load", () => {
        setTimeout(sendNow, 80);
      });
    }
    return { success: true };
  });
  ipcMain.handle("agent-chats-save", (_ev, payload) => saveAgentChatsToDisk(payload));

  ipcMain.handle("export-chat-notepad", (_ev, payload = {}) => {
    try {
      const items = Array.isArray(payload.displayItems) ? payload.displayItems : [];
      if (!items.length) {
        return { ok: false, error: "Чат пока пустой — напишите хотя бы одно сообщение" };
      }

      const dir = getSavedChatsExportDir();
      fs.mkdirSync(dir, { recursive: true });
      const now = new Date();
      const ts = formatLogTimestamp(now);
      const rawTitle = String(payload.tabTitle || "Чат").trim();
      const safeTitle = rawTitle
        .replace(/[<>:"/\\|?*\x00-\x1F]/g, " ")
        .replace(/\s+/g, "_")
        .replace(/^_+|_+$/g, "")
        .slice(0, 42) || "chat";
      const fileName = `${ts.datePart}_${ts.timePart}_${safeTitle}.txt`;
      const filePath = path.join(dir, fileName);

      const dateHuman = now.toLocaleString("ru-RU");
      const lines = [
        "================================================================================",
        "КОНТЕКСТ ДЛЯ ИИ (СОХРАНЁННАЯ / ПЕРЕНЕСЁННАЯ ПЕРЕПИСКА)",
        "================================================================================",
        "Ниже приведена переписка пользователя с ИИ-ассистентом.",
        "Пожалуйста, внимательно прочитай всю историю диалога, контекст, выполненные",
        "действия и полученные результаты.",
        "",
        "У пользователя будет вопрос по этой переписке: возможно, здесь осталась",
        "какая-то нерешённая задача, ошибка, которую нужно доработать, просьба",
        "продолжить работу с того места, на котором остановились, либо общий вопрос",
        "по содержанию этого диалога.",
        "Используй текст ниже как полный контекст переписки.",
        "",
        `Название чата: ${rawTitle}`,
        `Модель: ${payload.model || "DeepSeek"}`,
        `Дата сохранения: ${dateHuman}`,
        `Сохранено на ПК: ${filePath}`,
        "================================================================================",
        "",
        "--- НАЧАЛО ПЕРЕПИСКИ ---",
        ""
      ];

      items.forEach((item, idx) => {
        if (item.kind === "user") {
          const prefix = item.hadScreen ? "[Скриншот экрана] " : "";
          const attNames = Array.isArray(item.attachments) && item.attachments.length
            ? `[Вложения: ${item.attachments.map((a) => a.name).join(", ")}]\r\n`
            : "";
          lines.push(`[Пользователь #${idx + 1}]:`);
          lines.push(attNames + prefix + String(item.text || "").trim());
          lines.push("");
        } else {
          lines.push(`[ИИ-ассистент #${idx + 1}]:`);
          const txt = String(item.text || "").trim();
          if (txt) lines.push(txt);
          if (Array.isArray(item.actions) && item.actions.length) {
            lines.push("");
            lines.push("Выполненные действия на ПК:");
            item.actions.forEach((a) => {
              const pStr = a.path ? ` (${a.path})` : "";
              const stStr = a.status ? ` — ${a.status}` : "";
              lines.push(`  • ${a.lbl || "Действие"}${pStr}${stStr}`);
              if (a.out) {
                lines.push(`    Вывод: ${String(a.out).slice(0, 600).replace(/\r?\n/g, " | ")}`);
              }
            });
          }
          lines.push("");
        }
      });

      lines.push("--- КОНЕЦ ПЕРЕПИСКИ ---");
      lines.push("");
      lines.push("[МОЙ ВОПРОС / ЗАДАЧА ПО ЭТОЙ ПЕРЕПИСКЕ]:");
      lines.push("(Допишите ваш вопрос здесь или скопируйте весь текст выше и отправьте в другой ИИ)");
      lines.push("");

      const content = "\uFEFF" + lines.join("\r\n");
      fs.writeFileSync(filePath, content, "utf8");

      try {
        const child = spawn("notepad.exe", [filePath], { detached: true, stdio: "ignore" });
        child.unref();
      } catch (_) {
        shell.openPath(filePath);
      }

      return { ok: true, filePath, fileName, dir };
    } catch (err) {
      return { ok: false, error: (err && err.message) || "Не удалось сохранить чат в Блокнот" };
    }
  });

  ipcMain.on("window-close-self", (ev) => {
    const win = BrowserWindow.fromWebContents(ev.sender);
    if (!win || win.isDestroyed()) return;
    if (win === toolbarWin) {
      closeToolbarWindow();
    } else if (win === captureWin || win === extInstallerWin || win === alreadyRunningWin || win === balanceHistoryWin || win === onboardingWin || win === modelsCatalogWin || win === settingsWin) {
      win.close();
    } else if (win === undoWin) {
      dismissUndoWindow(true);
    } else {
      softCloseCardWindow(win);
    }
  });

  ipcMain.on("already-running-action", (_ev, { action } = {}) => {
    const targetExe = pendingRestartExe;
    pendingRestartExe = "";
    closeAlreadyRunningPrompt();
    if (action === "restart") {
      restartApplication(targetExe);
    } else if (action === "open-chat") {
      openAgentWindow();
    }
  });

  // Инструкция при первом запуске
  ipcMain.handle("get-autostart", () => ({ enabled: getAutoStartEnabled() }));
  ipcMain.handle("set-autostart", (_ev, { enabled } = {}) => ({ enabled: setAutoStartEnabled(Boolean(enabled)) }));

  ipcMain.handle("hotkeys-pause", (_ev, { paused } = {}) => {
    hotkeysPausedForCapture = Boolean(paused);
    if (hotkeysPausedForCapture) {
      try { globalShortcut.unregisterAll(); } catch (_) {}
    } else {
      registerAllGlobalShortcuts();
    }
    return { ok: true, paused: hotkeysPausedForCapture };
  });

  ipcMain.handle("hotkeys-save", (_ev, { hotkeys } = {}) => {
    const prev = getHotkeys();
    const keysList = ["capture", "agent", "textPrimary", "textSecondary", "ptt", "liveTranslate", "colorPicker", "clipboardHistory", "fixLayout", "fullScreenshot", "gameCopilot", "gameCopilotRetry", "gameCopilotToChat"];
    const next = {};
    for (const k of keysList) {
      next[k] = typeof (hotkeys && hotkeys[k]) === "string" ? hotkeys[k].trim() : prev[k];
    }
    // Проверяем дубликаты (без учёта регистра)
    const used = new Map();
    for (const [k, v] of Object.entries(next)) {
      if (!v) continue;
      const norm = v.toLowerCase();
      if (used.has(norm)) {
        hotkeysPausedForCapture = false;
        registerAllGlobalShortcuts(prev);
        return { ok: false, error: `Комбинация «${v}» уже назначена на другое действие.`, hotkeys: prev };
      }
      used.set(norm, k);
    }
    hotkeysPausedForCapture = false;
    const reg = registerAllGlobalShortcuts(next);
    // Проверяем динамическую клавишу gameCopilotRetry пробной регистрацией (не держим её занятой постоянно!)
    if (reg.ok && next.gameCopilotRetry && !gameCopilotRuntime.isGameCopilotRetryWindowActive()) {
      let probeOk = false;
      try {
        probeOk = Boolean(globalShortcut.register(next.gameCopilotRetry, () => {}));
        if (probeOk) globalShortcut.unregister(next.gameCopilotRetry);
      } catch (_) { probeOk = false; }
      if (!probeOk) {
        reg.ok = false;
        reg.failed.push({ key: "gameCopilotRetry", accelerator: next.gameCopilotRetry });
      }
    }
    if (reg.ok && next.gameCopilotToChat && !gameCopilotRuntime.hasActiveCopilotChatContext()) {
      let probeChatOk = false;
      try {
        probeChatOk = Boolean(globalShortcut.register(next.gameCopilotToChat, () => {}));
        if (probeChatOk) globalShortcut.unregister(next.gameCopilotToChat);
      } catch (_) { probeChatOk = false; }
      if (!probeChatOk) {
        reg.ok = false;
        reg.failed.push({ key: "gameCopilotToChat", accelerator: next.gameCopilotToChat });
      }
    }
    if (!reg.ok) {
      // Откатываем на предыдущие рабочие комбинации
      registerAllGlobalShortcuts(prev);
      const bad = reg.failed.map((f) => f.accelerator).join(", ");
      return { ok: false, error: `Комбинация «${bad}» занята Windows/другой программой или не поддерживается.`, hotkeys: prev };
    }
    appConfig.hotkeys = next;
    saveConfig();
    if (gameCopilotRuntime.isGameCopilotRetryWindowActive()) gameCopilotRuntime.registerGameCopilotRetryShortcut();
    if (gameCopilotRuntime.hasActiveCopilotChatContext()) gameCopilotRuntime.registerGameCopilotToChatShortcut();
    updateTrayMenu();
    return { ok: true, hotkeys: next };
  });

  ipcMain.handle("hotkeys-reset", () => {
    hotkeysPausedForCapture = false;
    appConfig.hotkeys = { ...DEFAULT_HOTKEYS };
    registerAllGlobalShortcuts(appConfig.hotkeys);
    saveConfig();
    updateTrayMenu();
    return { ok: true, hotkeys: getHotkeys() };
  });

  ipcMain.on("open-onboarding", (_ev, tab) => {
    openOnboardingWindow(typeof tab === "string" ? tab : "router");
  });

  // История трат и пополнений баланса
  ipcMain.handle("balance-history-get", async () => {
    loadBalanceHistory();
    await fetchRouterBalance(false);
    return {
      ok: true,
      balance: routerBalanceCache.value,
      entries: balanceHistoryData.entries
    };
  });

  ipcMain.handle("balance-history-clear", () => {
    loadBalanceHistory();
    balanceHistoryData.entries = [];
    saveBalanceHistory();
    return { ok: true, balance: routerBalanceCache.value, entries: [] };
  });

  // Отправка ошибок рендерера в единую папку логов
  ipcMain.on("report-renderer-error", (_ev, payload = {}) => {
    writeErrorLog({
      source: "desktop",
      context: payload.context || "renderer",
      message: payload.message || "Renderer error",
      stack: payload.stack || "",
      extra: payload.extra || null
    });
  });

  // Встроенный установщик и автообновление расширения для браузера
  ipcMain.on("open-extension-installer", () => {
    closeF8Chooser();
    openExtensionInstallerWindow();
  });

  ipcMain.handle("ext-get-info", async () => {
    const synced = syncBundledExtensionToLocal(false);
    const browsers = await detectInstalledBrowsersFull();
    const anyConnected = browsers.some((b) => b.connected) || (Date.now() - lastExtPing.at < 25000);
    return {
      ok: synced.ok,
      version: synced.version,
      buildId: synced.buildId,
      extDir: synced.extDir,
      browsers,
      connected: anyConnected,
      connectedVersion: lastExtPing.version || "",
      connectedBuildId: lastExtPing.buildId || "",
      lastPingAt: lastExtPing.at
    };
  });

  ipcMain.handle("ext-launch-install", async (_ev, { browserId } = {}) => {
    const synced = syncBundledExtensionToLocal(true);
    if (!synced.ok) return { ok: false, error: "Не удалось распаковать файлы расширения" };

    const browsers = await detectInstalledBrowsersFull();
    const chosen = browsers.find((b) => b.id === browserId) || browsers[0] || null;
    const isUpdateMode = Boolean(chosen && chosen.installed && (chosen.isOutdated || chosen.disabled));
    const extUrl = chosen ? chosen.extUrl : "chrome://extensions";
    const bName = chosen ? chosen.name : "браузер";
    const pingKey = chosen ? (chosen.pingKey || chosen.id) : "chromium";

    // Копируем адрес страницы расширений (chrome://extensions), чтобы пользователь просто нажал Ctrl+V -> Enter
    clipboard.writeText(extUrl);

    // Открываем понятную визуальную страницу-инструкцию прямо внутри выбранного браузера
    // (браузеры блокируют прямой запуск chrome:// из командной строки, а http://127.0.0.1 открывается всегда!)
    const guideUrl =
      `http://127.0.0.1:38472/install?browser=${encodeURIComponent(bName)}` +
      `&extUrl=${encodeURIComponent(extUrl)}` +
      `&browserId=${encodeURIComponent(pingKey)}` +
      `&mode=${isUpdateMode ? "update" : "install"}` +
      `&ver=${encodeURIComponent(synced.version || "2.33")}`;

    if (extInstallerWin && !extInstallerWin.isDestroyed()) {
      extInstallerWin.setAlwaysOnTop(false);
    }

    if (chosen && chosen.exe) {
      try {
        const child = spawn(chosen.exe, [guideUrl], {
          detached: true,
          stdio: "ignore",
          windowsHide: false
        });
        child.unref();
      } catch (_) {}
    }

    // НЕ открываем Проводник поверх всего экрана — пользователь спокойно видит понятную
    // пошаговую инструкцию в браузере (с кнопкой копирования пути или открытия папки по желанию)
    return {
      ok: true,
      mode: isUpdateMode ? "update" : "install",
      extDir: synced.extDir,
      browserId: chosen ? chosen.id : "",
      browserName: bName,
      extUrl
    };
  });

  ipcMain.handle("ext-uninstall-browser", async (_ev, { browserId } = {}) => {
    const browsers = await detectInstalledBrowsersFull();
    const chosen = browsers.find((b) => b.id === browserId);
    if (!chosen) return { ok: false, error: "Браузер не найден" };

    const pingKey = chosen.pingKey || chosen.id;
    const ping = extPingsByBrowser.get(pingKey);
    const isLive = Boolean(ping && Date.now() - ping.at < 25000);

    // Ставим команду самоудаления в очередь для моста (TTL 60с — успеет и после холодного старта + автообновления)
    pendingUninstalls.set(pingKey, {
      extId: chosen.extId || (ping && ping.extId) || "",
      expiresAt: Date.now() + 60000
    });
    const pushedNow = dispatchBridgeCommand(pingKey, "uninstall", { extId: chosen.extId || "", skipQueue: true });

    if (isLive || pushedNow) {
      setTimeout(() => {
        if (extInstallerWin && !extInstallerWin.isDestroyed()) {
          try { extInstallerWin.webContents.send("extension-ping-updated", { forceRefresh: true }); } catch (_) {}
        }
      }, 1800);
      return {
        ok: true,
        mode: "auto",
        browserName: chosen.name,
        message: `Удаляю расширение из ${chosen.name}...`
      };
    }

    // Если браузер закрыт или стоит старая версия (<2.28) — открываем понятную страницу-подсказку удаления прямо в браузере
    const extUrl = chosen.extUrl || "chrome://extensions";
    clipboard.writeText(extUrl);
    const uninstallGuideUrl =
      `http://127.0.0.1:38472/install?browser=${encodeURIComponent(chosen.name)}` +
      `&extUrl=${encodeURIComponent(extUrl)}` +
      `&browserId=${encodeURIComponent(pingKey)}` +
      `&mode=uninstall` +
      `&ver=${encodeURIComponent(chosen.installedVersion || "1.x")}`;

    if (extInstallerWin && !extInstallerWin.isDestroyed()) {
      extInstallerWin.setAlwaysOnTop(false);
    }

    if (chosen.exe && fs.existsSync(chosen.exe)) {
      try {
        const child = spawn(chosen.exe, [uninstallGuideUrl], {
          detached: true,
          stdio: "ignore",
          windowsHide: false
        });
        child.unref();
      } catch (_) {}
    }
    return {
      ok: true,
      mode: chosen.isOutdated ? "manual_old" : "browser",
      browserName: chosen.name,
      message: chosen.isOutdated
        ? `Открыта подсказка в ${chosen.name} (${extUrl} скопирован) — старую v${chosen.installedVersion} нужно удалить вручную`
        : `Открыл ${chosen.name} — автоудаление сработает само или удалите через ${extUrl}`
    };
  });

  ipcMain.handle("ext-pick-custom-browser", async () => {
    const res = await dialog.showOpenDialog(extInstallerWin && !extInstallerWin.isDestroyed() ? extInstallerWin : undefined, {
      title: "Выберите .exe файл браузера на движке Chromium",
      filters: [{ name: "Программы (*.exe)", extensions: ["exe"] }],
      properties: ["openFile"]
    });
    if (res.canceled || !res.filePaths || !res.filePaths[0]) {
      return { ok: false, canceled: true };
    }
    const exePath = res.filePaths[0];
    const check = checkChromiumEngine(exePath);
    if (!check.ok) {
      return { ok: false, error: check.reason || "Движок Chromium не обнаружен", engine: check.engine };
    }

    const baseName = path.basename(exePath, path.extname(exePath));
    const parentName = path.basename(path.dirname(exePath));
    const niceName = /^chrome|browser|application|bin$/i.test(baseName)
      ? (parentName && !/^application|program files/i.test(parentName) ? parentName : baseName)
      : baseName.charAt(0).toUpperCase() + baseName.slice(1);

    const customId = "custom_" + Buffer.from(exePath.toLowerCase()).toString("hex").slice(0, 12);
    const existing = (appConfig.customBrowsers || []).find((b) => String(b.exe || "").toLowerCase() === exePath.toLowerCase());
    if (!existing) {
      appConfig.customBrowsers = [
        ...(appConfig.customBrowsers || []),
        {
          id: customId,
          name: niceName,
          exe: exePath,
          extUrl: "chrome://extensions",
          userDataDir: guessUserDataDirForExe(exePath)
        }
      ];
      saveConfig();
    }

    const browsers = await detectInstalledBrowsersFull();
    return {
      ok: true,
      engine: check.engine,
      name: existing ? existing.name : niceName,
      browsers
    };
  });

  ipcMain.handle("ext-remove-custom-browser", async (_ev, { browserId } = {}) => {
    appConfig.customBrowsers = (appConfig.customBrowsers || []).filter((b) => b.id !== browserId);
    saveConfig();
    const browsers = await detectInstalledBrowsersFull();
    return { ok: true, browsers };
  });

  ipcMain.handle("ext-open-folder", () => {
    const synced = syncBundledExtensionToLocal(false);
    if (synced.extDir && fs.existsSync(synced.extDir)) {
      try {
        const exp = spawn("explorer.exe", [`/select,${synced.extDir}`], {
          detached: true,
          stdio: "ignore"
        });
        exp.unref();
      } catch (_) {
        shell.openPath(synced.extDir);
      }
      return { ok: true, extDir: synced.extDir };
    }
    return { ok: false };
  });

  ipcMain.handle("ext-force-reload", () => {
    syncBundledExtensionToLocal(true);
    extReloadNonce += 1;
    dispatchBridgeCommand("*", "reload", { nonce: extReloadNonce });
    return { ok: true, reloadNonce: extReloadNonce };
  });

  ipcMain.handle("window-get-pin", (ev) => {
    const win = BrowserWindow.fromWebContents(ev.sender);
    return Boolean(win && !win.isDestroyed() && win.isAlwaysOnTop());
  });

  ipcMain.handle("window-toggle-pin", (ev) => {
    const win = BrowserWindow.fromWebContents(ev.sender);
    if (!win || win.isDestroyed()) return false;
    const next = !win.isAlwaysOnTop();
    if (next) {
      win.setAlwaysOnTop(true, "screen-saver", 1);
    } else {
      win.setAlwaysOnTop(false);
    }
    return win.isAlwaysOnTop();
  });

  ipcMain.handle("window-toggle-fullscreen", (ev, payload = {}) => {
    const win = BrowserWindow.fromWebContents(ev.sender);
    if (!win || win.isDestroyed()) return { isFullscreen: false, pinned: false };
    const meta = cardMeta.get(win.id) || {};
    const current = Boolean(meta.isFullscreen);
    const target = typeof payload.force === "boolean" ? payload.force : !current;
    if (target === current) {
      return { isFullscreen: current, pinned: win.isAlwaysOnTop() };
    }

    const curBounds = win.getBounds();
    const disp = screen.getDisplayNearestPoint({
      x: Math.round(curBounds.x + curBounds.width / 2),
      y: Math.round(curBounds.y + curBounds.height / 2)
    });
    const wa = disp.workArea;

    if (target) {
      meta.normalBounds = { ...curBounds };
      meta.normalAlwaysOnTop = win.isAlwaysOnTop();
      meta.isFullscreen = true;
      win.setAlwaysOnTop(false);
      win.setBounds({ x: wa.x, y: wa.y, width: wa.width, height: wa.height });
      stripNativeWindowFrame(win);
      win.focus();
      return { isFullscreen: true, pinned: false };
    } else {
      meta.isFullscreen = false;
      const nb = meta.normalBounds;
      const rw = nb ? Math.max(360, Math.min(nb.width, wa.width - 24)) : 460;
      const rh = nb ? Math.max(380, Math.min(nb.height, wa.height - 24)) : Math.min(560, wa.height - 40);
      const rx = nb
        ? Math.max(wa.x + 8, Math.min(nb.x, wa.x + wa.width - rw - 8))
        : (wa.x + wa.width - rw - 22);
      const ry = nb
        ? Math.max(wa.y + 8, Math.min(nb.y, wa.y + wa.height - rh - 8))
        : (wa.y + wa.height - rh - 22);
      const pin = meta.normalAlwaysOnTop !== false;
      win.setBounds({ x: Math.round(rx), y: Math.round(ry), width: Math.round(rw), height: Math.round(rh) });
      if (pin) win.setAlwaysOnTop(true, "screen-saver", 1);
      else win.setAlwaysOnTop(false);
      stripNativeWindowFrame(win);
      win.focus();
      return { isFullscreen: false, pinned: pin };
    }
  });

  ipcMain.on("window-move-self", (ev, { x, y }) => {
    const win = BrowserWindow.fromWebContents(ev.sender);
    if (!win || win.isDestroyed()) return;
    const b = win.getBounds();
    const nx = Math.round(x);
    const ny = Math.round(y);
    win.setBounds({ x: nx, y: ny, width: b.width, height: b.height });
    // Если окно «Живого переводчика» было в режиме «Поверх» и пользователь утащил его в сторону — возвращаем пунктирную рамку!
    clipboardLiveRuntime.handleLiveTranslatorMoved(win, nx, ny);
  });

  ipcMain.on("window-resize-self", (ev, { width, height, anchorBottom }) => {
    const win = BrowserWindow.fromWebContents(ev.sender);
    if (!win || win.isDestroyed()) return;
    const meta = cardMeta.get(win.id);
    if (meta && meta.isFullscreen) return;
    const b = win.getBounds();
    const nw = Math.max(40, Math.round(width));
    const nh = Math.max(36, Math.round(height));
    const ny = anchorBottom ? b.y + (b.height - nh) : b.y;
    const isToolbar = Boolean(toolbarWin && !toolbarWin.isDestroyed() && win.id === toolbarWin.id);
    const isLiveTr = clipboardLiveRuntime.isLiveTranslatorWindow(win);
    if (isToolbar || isLiveTr) {
      const clamped = clampBoundsToDisplay(b.x, ny, nw, nh, { x: b.x + Math.round(nw / 2), y: ny + Math.round(nh / 2) });
      win.setBounds(clamped);
    } else {
      win.setBounds({ x: b.x, y: ny, width: nw, height: nh });
    }
    stripNativeWindowFrame(win);
  });

  // События от окна захвата F2
  ipcMain.handle("capture-region-shot", async () => {
    if (captureWin && !captureWin.isDestroyed() && captureWin._preShotDataUrl) {
      return { success: true, dataUrl: captureWin._preShotDataUrl };
    }
    const disp = (captureWin && captureWin._display) || screen.getDisplayNearestPoint(screen.getCursorScreenPoint());
    const dataUrl = await captureDisplayClean(disp);
    if (captureWin && !captureWin.isDestroyed()) {
      bringWindowAboveEverything(captureWin, true);
    }
    return { success: Boolean(dataUrl), dataUrl };
  });

  let pendingAgentRegionResolve = null;

  ipcMain.handle("capture-region-for-agent", async () => {
    if (pendingAgentRegionResolve) {
      try { pendingAgentRegionResolve({ success: false, dataUrl: "" }); } catch (_) {}
      pendingAgentRegionResolve = null;
    }
    if (captureWin && !captureWin.isDestroyed()) {
      try { captureWin.close(); } catch (_) {}
      captureWin = null;
    }
    const wasVisible = agentWin && !agentWin.isDestroyed() && agentWin.isVisible();
    const wasPinned = agentWin && !agentWin.isDestroyed() && agentWin.isAlwaysOnTop();
    if (wasVisible) agentWin.hide();
    await new Promise((r) => setTimeout(r, 110));

    const cursor = screen.getCursorScreenPoint();
    const display = screen.getDisplayNearestPoint(cursor);
    const { x, y, width, height } = display.bounds;
    const preShot = await captureDisplayClean(display);

    return await new Promise((resolve) => {
      const done = (result) => {
        if (!pendingAgentRegionResolve) return;
        pendingAgentRegionResolve = null;
        if (wasVisible && agentWin && !agentWin.isDestroyed()) {
          bringWindowAboveEverything(agentWin, wasPinned);
        }
        resolve(result);
      };
      pendingAgentRegionResolve = done;

      const hasFrozen = Boolean(preShot);
      captureWin = new BrowserWindow({
        x, y, width, height,
        title: "Vektor AI",
        frame: false,
        thickFrame: false,
        transparent: !hasFrozen,
        backgroundColor: hasFrozen ? "#0b0d14" : "#00000000",
        resizable: false,
        maximizable: false,
        movable: false,
        fullscreenable: false,
        skipTaskbar: true,
        alwaysOnTop: true,
        hasShadow: false,
        show: false,
        enableLargerThanScreen: true,
        webPreferences: {
          preload: path.join(__dirname, "preload.js"),
          contextIsolation: true,
          nodeIntegration: false
        }
      });
      captureWin.setAlwaysOnTop(true, "screen-saver", 1);
      stripNativeWindowFrame(captureWin);
      captureWin.setBounds({ x, y, width, height });
      captureWin._display = display;
      captureWin._preShotDataUrl = preShot || "";
      captureWin.loadFile(path.join(__dirname, "ui", "capture.html"));
      captureWin.webContents.on("before-input-event", (_e, input) => {
        if (input && input.type === "keyDown" && input.key === "Escape") {
          if (captureWin && !captureWin.isDestroyed()) captureWin.close();
        }
      });

      captureWin.webContents.once("did-finish-load", () => {
        if (captureWin && !captureWin.isDestroyed()) {
          captureWin.webContents.send("init-payload", {
            agentRegionMode: true,
            displayBounds: display.bounds,
            winBounds: captureWin.getBounds(),
            preShotDataUrl: preShot || ""
          });
          setTimeout(() => {
            if (captureWin && !captureWin.isDestroyed()) {
              bringWindowAboveEverything(captureWin, true);
            }
          }, hasFrozen ? 28 : 0);
        }
      });

      captureWin.on("closed", () => {
        captureWin = null;
        done({ success: false, dataUrl: "" });
      });
    });
  });

  ipcMain.on("capture-cancel", () => {
    if (captureWin && !captureWin.isDestroyed()) captureWin.close();
  });

  // Выбор режима F8, когда пользователь нажал F8 внутри браузера
  ipcMain.on("f8-chooser-result", (_ev, { choice }) => {
    const hwnd = f8TargetBrowserHwnd;
    const procName = f8TargetBrowserProcess;
    addBreadcrumb("f8:choice", `${choice} (${procName || "unknown"})`);
    f8TargetBrowserHwnd = "";
    f8TargetBrowserProcess = "";
    closeF8Chooser();

    if (choice === "desktop") {
      openAgentWindow();
      return;
    }

    const exe = getHelperPath("ForegroundHelper.exe");
    if (choice === "browser") {
      const targetBrowserId = processNameToBrowserId(procName);
      // 1. Возвращаем фокус в окно браузера мягко (без ShowWindow / keybd_event)
      if (fs.existsSync(exe) && hwnd) {
        execFile(exe, ["--focus", hwnd], { windowsHide: true }, () => {});
      }

      // 2. Если расширение на связи через локальный мост — открываем F8 напрямую (мгновенно и без имитации клавиш!)
      const delivered = dispatchBridgeCommand(targetBrowserId, "open-f8", { nonce: Date.now() });
      const recentPing = extPingsByBrowser.get(targetBrowserId);
      const hasLiveBridge = delivered || Boolean(recentPing && Date.now() - recentPing.at < 25000);
      if (hasLiveBridge) {
        return;
      }

      // 3. Резервный путь (только если в браузере старая версия расширения без моста): безопасный SendInput
      const agentAcc = getHotkeys().agent;
      if (agentAcc) { try { globalShortcut.unregister(agentAcc); } catch (_) {} }
      if (fs.existsSync(exe) && hwnd) {
        execFile(exe, ["--send-f8", hwnd], { windowsHide: true }, () => {
          setTimeout(() => registerF8Shortcut(), 260);
        });
      } else {
        setTimeout(() => registerF8Shortcut(), 260);
      }
      return;
    }

    // Отмена — просто возвращаем фокус в окно браузера
    if (fs.existsSync(exe) && hwnd) {
      execFile(exe, ["--focus", hwnd], { windowsHide: true }, () => {});
    }
  });

  ipcMain.on("capture-result", async (_ev, payload) => {
    const prevCapture = captureWin;
    const fgBrowserId = captureTargetBrowserId;
    const osScale = captureDisplayScale || 1;
    captureWin = null;
    if (payload && payload.actionMode === "agent_region") {
      const fn = pendingAgentRegionResolve;
      // ВАЖНО: сначала резолвим промис с вырезанным скриншотом, и ТОЛЬКО ПОТОМ закрываем captureWin,
      // иначе обработчик captureWin.on("closed") успевал перехватить и вернуть { success: false }!
      if (fn) fn({ success: Boolean(payload.croppedDataUrl), dataUrl: payload.croppedDataUrl || "" });
      if (prevCapture && !prevCapture.isDestroyed()) prevCapture.close();
      return;
    }
    if (payload && payload.actionMode === "eyedropper_picked") {
      const hex = Array.isArray(payload.preDecodedLinks) && payload.preDecodedLinks[0] ? String(payload.preDecodedLinks[0]) : "";
      if (prevCapture && !prevCapture.isDestroyed()) prevCapture.close();
      if (hex) {
        try {
          if (Notification.isSupported()) {
            new Notification({ title: "🎨 Цвет скопирован", body: `${hex} — в буфере обмена`, icon: getAssetPath("icon.png") }).show();
          }
        } catch (_) {}
      }
      return;
    }
    if (payload && payload.actionMode === "live_translate") {
      if (prevCapture && !prevCapture.isDestroyed()) prevCapture.close();
      if (payload.screenRect) clipboardLiveRuntime.openLiveTranslatorWindow(payload.screenRect);
      return;
    }
    if (payload && payload.actionMode === "visual_search") {
      if (prevCapture && !prevCapture.isDestroyed()) prevCapture.close();
      if (!payload.croppedDataUrl) return;
      const activeDisp = screen.getDisplayNearestPoint(payload.cursor || screen.getCursorScreenPoint());
      showSilentScreenshotToast(activeDisp, "Ищу по области…");
      try {
        const bridge = await startVisualSearchBridge(payload.croppedDataUrl, { nativeImage });
        if (bridge && bridge.ok && bridge.url) {
          shell.openExternal(bridge.url);
          return;
        }
      } catch (_) {}
      try {
        const fallbackImg = nativeImage.createFromDataURL(payload.croppedDataUrl);
        if (fallbackImg && !fallbackImg.isEmpty()) {
          clipboard.writeImage(fallbackImg);
          setImmediate(() => { clipboardLiveRuntime.triggerClipboardPollNow(); });
        }
      } catch (_) {}
      shell.openExternal("https://yandex.ru/images/");
      showSilentScreenshotToast(activeDisp, "Скрин в буфере — нажмите Ctrl+V");
      return;
    }
    if (payload && payload.actionMode === "record_region") {
      if (prevCapture && !prevCapture.isDestroyed()) prevCapture.close();
      if (payload.screenRect) openRegionRecordWindow(payload.screenRect);
      return;
    }
    if (payload && payload.actionMode === "pin_region") {
      if (payload.croppedDataUrl) {
        const sr = payload.screenRect || {};
        const pad = 20;
        const w = Math.max(90, Math.min(1200, Math.round(sr.width || 320)));
        const h = Math.max(70, Math.min(900, Math.round(sr.height || 220)));
        const x = Math.round((sr.left ?? 120) - 10);
        const y = Math.round((sr.top ?? 120) - 10);
        const pinWin = new BrowserWindow({
          x, y,
          width: w + pad,
          height: h + pad,
          title: "Vektor AI — Закреплённый скриншот",
          frame: false,
          thickFrame: false,
          transparent: true,
          backgroundColor: "#00000000",
          resizable: false,
          maximizable: false,
          fullscreenable: false,
          skipTaskbar: true,
          alwaysOnTop: true,
          hasShadow: false,
          show: false,
          icon: getAssetPath("icon.png"),
          webPreferences: {
            preload: path.join(__dirname, "preload.js"),
            contextIsolation: true,
            nodeIntegration: false
          }
        });
        pinWin.setAlwaysOnTop(true, "screen-saver", 2);
        stripNativeWindowFrame(pinWin);
        pinWin.loadFile(path.join(__dirname, "ui", "pinned-shot.html"));
        pinWin.webContents.once("did-finish-load", () => {
          if (!pinWin.isDestroyed()) {
            pinWin.webContents.send("init-payload", {
              dataUrl: payload.croppedDataUrl,
              width: w,
              height: h,
              showBorder: Boolean(appConfig.pinnedShotBorder)
            });
            bringWindowAboveEverything(pinWin, true);
          }
        });
      }
      if (prevCapture && !prevCapture.isDestroyed()) prevCapture.close();
      return;
    }
    if (!payload || !payload.actionMode) {
      if (prevCapture && !prevCapture.isDestroyed()) prevCapture.close();
      return;
    }

    // Если нажали «Перейти (ссылка / QR-код)» или «Детали кнопки» и нет локального QR —
    // запрашиваем код всех элементов (DOM) под рамкой выделения у нашего расширения за ~20мс!
    let preFoundButton = null;
    if (
      (payload.actionMode === "ocr_link" || payload.actionMode === "ocr_make_qr" || payload.actionMode === "ocr_elements") &&
      !(Array.isArray(payload.preDecodedLinks) && payload.preDecodedLinks.length) &&
      payload.screenRect
    ) {
      // Скрываем оверлей F2, чтобы браузер и его координаты оставались чистыми
      if (prevCapture && !prevCapture.isDestroyed()) {
        prevCapture.hide();
      }
      const targetId = fgBrowserId || findAnyConnectedBrowserId();
      if (targetId) {
        try {
          const domRes = await requestBrowserBridgeRpc(
            targetId,
            "inspect-screen-rect",
            { rect: payload.screenRect, osScale },
            750
          );
          if (domRes && domRes.found) {
            preFoundButton = { ...domRes, browserId: targetId };
          }
        } catch (_) {}
      }
    }

    // Сначала открываем карточку поверх всех окон, и только потом закрываем оверлей,
    // чтобы Windows не успела вернуть фокус игре/другому окну и спрятать карточку под него!
    const cardWin = openCardWindow({
      type: payload.actionMode,
      croppedDataUrl: payload.croppedDataUrl,
      question: payload.question || "",
      preDecodedLinks: payload.preDecodedLinks || null,
      preFoundButton,
      cursor: payload.cursor
    });
    if (prevCapture && !prevCapture.isDestroyed()) {
      prevCapture.hide();
      prevCapture.close();
    }
    bringWindowAboveEverything(cardWin, true);
    setTimeout(() => bringWindowAboveEverything(cardWin, true), 120);
  });

  let regionRecWin = null;
  let regionRecBorderWin = null;
  let regionRecEscReg = false;

  function setRegionRecordGlobalEsc(on) {
    if (on && !regionRecEscReg) {
      try {
        if (!globalShortcut.isRegistered("Escape")) {
          regionRecEscReg = globalShortcut.register("Escape", () => {
            closeRegionRecordWindows();
          });
        }
      } catch (_) {}
    } else if (!on && regionRecEscReg) {
      try { globalShortcut.unregister("Escape"); } catch (_) {}
      regionRecEscReg = false;
    }
  }

  function closeRegionRecordWindows() {
    setRegionRecordGlobalEsc(false);
    if (regionRecBorderWin && !regionRecBorderWin.isDestroyed()) {
      try { regionRecBorderWin.close(); } catch (_) {}
    }
    regionRecBorderWin = null;
    if (regionRecWin && !regionRecWin.isDestroyed()) {
      try { regionRecWin.close(); } catch (_) {}
    }
    regionRecWin = null;
  }

  function openRegionRecordWindow(sr) {
    closeRegionRecordWindows();
    const srX = Math.round(typeof sr.x === "number" ? sr.x : (sr.left || 0));
    const srY = Math.round(typeof sr.y === "number" ? sr.y : (sr.top || 0));
    const rectW = Math.max(40, Math.round(sr.width || 320));
    const rectH = Math.max(40, Math.round(sr.height || 220));
    const cx = Math.round(srX + rectW / 2);
    const cy = Math.round(srY + rectH / 2);
    const disp = screen.getDisplayNearestPoint({ x: cx, y: cy }) || screen.getPrimaryDisplay();
    const db = disp.bounds;
    const scale = disp.scaleFactor || 1;
    const relX = Math.max(0, Math.min(db.width - rectW, srX - db.x));
    const relY = Math.max(0, Math.min(db.height - rectH, srY - db.y));

    // Окно 1: только рамка строго СНАРУЖИ выделенной области (pad=6 при border=3 -> воздушный зазор 3px, рамка НИКОГДА не попадает в запись!)
    const pad = 6;
    const borderWin = new BrowserWindow({
      x: srX - pad,
      y: srY - pad,
      width: rectW + pad * 2,
      height: rectH + pad * 2,
      title: "Vektor AI — Контур записи",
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
      webPreferences: {
        preload: path.join(__dirname, "preload.js"),
        contextIsolation: true,
        nodeIntegration: false
      }
    });
    regionRecBorderWin = borderWin;
    borderWin.setAlwaysOnTop(true, "screen-saver", 3);
    stripNativeWindowFrame(borderWin);
    borderWin.setIgnoreMouseEvents(true);
    borderWin.loadFile(path.join(__dirname, "ui", "region-record-border.html"));
    borderWin.webContents.once("did-finish-load", () => {
      if (!borderWin.isDestroyed()) {
        try { borderWin.showInactive(); } catch (_) { borderWin.show(); }
        try { borderWin.setAlwaysOnTop(true, "screen-saver", 3); } catch (_) {}
      }
    });

    // Окно 2: компактная ВСЕГДА кликабельная панель управления (над или под выделенной областью)
    const barW = 280;
    const barH = 52;
    let barX = Math.round(srX + (rectW - barW) / 2);
    let barY = srY - barH - 10;
    if (barY < db.y + 6) barY = srY + rectH + 10;
    if (barY + barH > db.y + db.height - 6) barY = db.y + 12;
    barX = Math.max(db.x + 6, Math.min(db.x + db.width - barW - 6, barX));

    const barWin = new BrowserWindow({
      x: barX,
      y: barY,
      width: barW,
      height: barH,
      title: "Vektor AI — Запись области экрана",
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
        preload: path.join(__dirname, "preload.js"),
        contextIsolation: true,
        nodeIntegration: false
      }
    });
    regionRecWin = barWin;
    barWin.setAlwaysOnTop(true, "screen-saver", 4);
    stripNativeWindowFrame(barWin);
    barWin.loadFile(path.join(__dirname, "ui", "region-record.html"));
    barWin.webContents.once("did-finish-load", () => {
      if (!barWin.isDestroyed()) {
        barWin.webContents.send("init-payload", {
          displayId: String(disp.id),
          dispW: db.width,
          dispH: db.height,
          scale,
          relX,
          relY,
          rectW,
          rectH
        });
        try { barWin.showInactive(); } catch (_) { barWin.show(); }
        try { barWin.setAlwaysOnTop(true, "screen-saver", 4); } catch (_) {}
        setRegionRecordGlobalEsc(true);
      }
    });
    barWin.on("closed", () => {
      setRegionRecordGlobalEsc(false);
      if (regionRecBorderWin && !regionRecBorderWin.isDestroyed()) {
        try { regionRecBorderWin.close(); } catch (_) {}
      }
      regionRecBorderWin = null;
      if (regionRecWin === barWin) regionRecWin = null;
    });
  }
  global.__vektorStopRegionRecordIfActive = () => {
    if (regionRecWin && !regionRecWin.isDestroyed() && regionRecWin.isVisible()) {
      try { regionRecWin.webContents.send("region-record-stop"); } catch (_) {}
      return true;
    }
    return false;
  };

  ipcMain.on("region-record-phase", (_ev, { phase } = {}) => {
    if (regionRecBorderWin && !regionRecBorderWin.isDestroyed()) {
      try { regionRecBorderWin.webContents.send("region-record-phase", String(phase || "")); } catch (_) {}
    }
    if (phase === "done") {
      setRegionRecordGlobalEsc(false);
    }
  });

  ipcMain.on("region-record-resize", (_ev, { width, height } = {}) => {
    if (!regionRecWin || regionRecWin.isDestroyed()) return;
    try {
      const b = regionRecWin.getBounds();
      const disp = screen.getDisplayNearestPoint({ x: Math.round(b.x + b.width / 2), y: Math.round(b.y + b.height / 2) }) || screen.getPrimaryDisplay();
      const db = disp.bounds;
      const nw = Math.max(220, Math.min(db.width - 16, Math.round(Number(width) || b.width)));
      const nh = Math.max(46, Math.min(90, Math.round(Number(height) || b.height)));
      const centerX = b.x + b.width / 2;
      const nx = Math.max(db.x + 6, Math.min(db.x + db.width - nw - 6, Math.round(centerX - nw / 2)));
      regionRecWin.setBounds({ x: nx, y: b.y, width: nw, height: nh });
    } catch (_) {}
  });

  ipcMain.handle("region-record-preview", async (_ev, { base64, width = 560, height = 380 } = {}) => {
    try {
      const buf = Buffer.from(String(base64 || ""), "base64");
      if (!buf.length) return { ok: false };
      const tmpPath = path.join(os.tmpdir(), `vektor_preview_${Date.now()}.webm`);
      fs.writeFileSync(tmpPath, buf);
      const disp = screen.getDisplayNearestPoint(screen.getCursorScreenPoint()) || screen.getPrimaryDisplay();
      const wa = disp.workArea;
      const w = Math.max(420, Math.min(wa.width - 80, Math.round(width) + 40));
      const h = Math.max(300, Math.min(wa.height - 80, Math.round(height) + 90));
      const x = Math.round(wa.x + (wa.width - w) / 2);
      const y = Math.round(wa.y + (wa.height - h) / 2);
      const pvWin = new BrowserWindow({
        x, y, width: w, height: h,
        title: "Предпросмотр записи — Vektor AI",
        frame: false,
        transparent: false,
        backgroundColor: "#0f131f",
        resizable: true,
        alwaysOnTop: true,
        show: false,
        icon: getAssetPath("icon.png"),
        webPreferences: {
          preload: path.join(__dirname, "preload.js"),
          contextIsolation: true,
          nodeIntegration: false
        }
      });
      pvWin.loadFile(path.join(__dirname, "ui", "region-preview.html"));
      pvWin.webContents.once("did-finish-load", () => {
        if (!pvWin.isDestroyed()) {
          const fileUrl = "file:///" + tmpPath.replace(/\\/g, "/");
          pvWin.webContents.send("init-payload", { videoUrl: fileUrl });
          pvWin.show();
          pvWin.focus();
        }
      });
      pvWin.on("closed", () => {
        try { if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath); } catch (_) {}
      });
      return { ok: true };
    } catch (e) {
      return { ok: false, error: (e && e.message) || "Ошибка предпросмотра" };
    }
  });

  ipcMain.handle("region-record-get-source", async (_ev, { displayId } = {}) => {
    try {
      const sources = await desktopCapturer.getSources({
        types: ["screen"],
        thumbnailSize: { width: 1, height: 1 }
      });
      const hit = sources.find((s) => String(s.display_id || "") === String(displayId || "")) || sources[0];
      if (!hit) return { ok: false, error: "Экран не найден" };
      return { ok: true, sourceId: hit.id };
    } catch (e) {
      return { ok: false, error: (e && e.message) || "Ошибка захвата экрана" };
    }
  });

  ipcMain.handle("region-record-save", async (_ev, { base64, ext = "webm", copyToClipboard = false } = {}) => {
    try {
      const safeExt = ext === "gif" ? "gif" : "webm";
      const dir = getScreenshotSaveDir();
      fs.mkdirSync(dir, { recursive: true });
      const d = new Date();
      const pad2 = (n) => String(n).padStart(2, "0");
      const stamp = `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}_${pad2(d.getHours())}-${pad2(d.getMinutes())}-${pad2(d.getSeconds())}`;
      const filePath = path.join(dir, `VektorAI_rec_${stamp}.${safeExt}`);
      const buf = Buffer.from(String(base64 || ""), "base64");
      if (!buf.length) return { ok: false, error: "Пустая запись" };
      fs.writeFileSync(filePath, buf);
      if (copyToClipboard && process.platform === "win32") {
        const psEsc = filePath.replace(/'/g, "''");
        await new Promise((resolve) => {
          execFile("powershell.exe", ["-NoProfile", "-WindowStyle", "Hidden", "-Command", `Set-Clipboard -Path '${psEsc}'`], { windowsHide: true, timeout: 6000 }, () => resolve());
        });
      }
      return { ok: true, path: filePath, bytes: buf.length };
    } catch (e) {
      return { ok: false, error: (e && e.message) || "Не удалось сохранить запись" };
    }
  });

  ipcMain.on("click-browser-element", (_ev, { browserId, clickId } = {}) => {
    if (!clickId) return;
    const targetId = browserId || findAnyConnectedBrowserId();
    if (targetId) {
      dispatchBridgeCommand(targetId, "click-inspected-element", { clickId });
    }
  });

  ipcMain.handle("edit-browser-element", async (_ev, payload = {}) => {
    const { browserId, clickId, mode, text, linkVal, html } = payload || {};
    if (!clickId) return { ok: false, error: "Элемент не найден" };
    const targetId = browserId || findAnyConnectedBrowserId();
    if (!targetId) return { ok: false, error: "Браузерное расширение не подключено" };
    const res = await requestBrowserBridgeRpc(
      targetId,
      "edit-inspected-element",
      { clickId, mode: mode || "fields", text, linkVal, html },
      1400
    );
    return (res && typeof res === "object") ? res : { ok: false, error: "Нет ответа от страницы браузера" };
  });

  // Связь «Объяснить» <-> «Картинки» и Undo Orb
  ipcMain.on("card-link-action", (ev, payload) => {
    if (!payload) return;
    if (payload.action === "restore-undo" && payload.targetWinId) {
      restoreStashedWindow(payload.targetWinId);
      return;
    }
    if (payload.action === "expire-undo") {
      dismissUndoWindow(true);
      return;
    }

    const srcWin = BrowserWindow.fromWebContents(ev.sender);
    if (!srcWin) return;
    const meta = cardMeta.get(srcWin.id);
    if (!meta) return;

    if (payload.action === "restore-explain" && meta.linkedExplainId) {
      restoreStashedWindow(meta.linkedExplainId);
    } else if (payload.action === "restore-gallery" && meta.linkedGalleryId) {
      restoreStashedWindow(meta.linkedGalleryId);
    }
  });

  // Фоновая музыка
  ipcMain.handle("ambient-get-state", () => getPublicAmbientState());
  ipcMain.handle("ambient-set-state", (_ev, patch) => {
    updateAmbientConfig(patch || {});
    return getPublicAmbientState();
  });
  ipcMain.on("ambient-engine-ready", () => {
    ambientReady = true;
    sendAmbientCommand(false);
    // Запускаем AudioMonitor только если фоновая музыка реально включена (экономит CPU/RAM на слабых ПК)
    if (appConfig.ambient.enabled && appConfig.ambient.autoDuck) {
      setTimeout(() => startSystemAudioMonitor(), 800);
    }
  });

  // Скриншот экрана для F8 агента
  ipcMain.handle("capture-screen-for-agent", async () => {
    const wasVisible = agentWin && !agentWin.isDestroyed() && agentWin.isVisible();
    if (wasVisible) try { agentWin.hide(); } catch (_) {}
    await new Promise((r) => setTimeout(r, 90));

    let dataUrl = null;
    try {
      const disp = screen.getDisplayNearestPoint(screen.getCursorScreenPoint());
      const sources = await desktopCapturer.getSources({
        types: ["screen"],
        thumbnailSize: { width: Math.min(1600, disp.bounds.width), height: Math.min(1000, disp.bounds.height) }
      });
      const matched = sources.find((s) => String(s.display_id) === String(disp.id)) || sources[0];
      if (matched) dataUrl = matched.thumbnail.toDataURL();
    } catch (_) {}

    if (wasVisible && agentWin && !agentWin.isDestroyed()) try { agentWin.show(); } catch (_) {}
    return { success: Boolean(dataUrl), dataUrl };
  });

  function formatAttachSize(bytes) {
    const n = Number(bytes) || 0;
    if (n < 1024) return `${n} Б`;
    if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} КБ`;
    return `${(n / (1024 * 1024)).toFixed(1)} МБ`;
  }

  function nativeImgToDataUrl(img) {
    if (!img || img.isEmpty()) return "";
    let target = img;
    const sz = img.getSize();
    if (sz.width > 1600 || sz.height > 1600) {
      target = sz.width >= sz.height ? img.resize({ width: 1600 }) : img.resize({ height: 1600 });
    }
    try {
      const jpg = target.toJPEG(86);
      if (jpg && jpg.length > 0) return `data:image/jpeg;base64,${jpg.toString("base64")}`;
    } catch (_) {}
    return target.toDataURL();
  }

  function readFilePathAsAttachment(rawPath) {
    const filePath = String(rawPath || "").trim().replace(/^"|"$/g, "");
    if (!filePath || !fs.existsSync(filePath)) return null;
    const st = fs.statSync(filePath);
    const name = path.basename(filePath) || filePath;
    if (st.isDirectory()) {
      return {
        kind: "file",
        name,
        path: filePath,
        sizeText: "папка",
        isDir: true
      };
    }
    const ext = path.extname(name).toLowerCase();
    const sizeText = formatAttachSize(st.size);
    const imageExts = new Set([".png", ".jpg", ".jpeg", ".webp", ".gif", ".bmp", ".ico"]);
    const audioExts = new Set([".ogg", ".oga", ".opus", ".mp3", ".wav", ".m4a", ".webm", ".aac", ".flac"]);
    if (audioExts.has(ext) && st.size <= 25 * 1024 * 1024) {
      return { kind: "audio", name, path: filePath, sizeText, ext: ext.replace(/^\./, "") };
    }
    if (imageExts.has(ext)) {
      let dataUrl = "";
      try {
        const img = nativeImage.createFromPath(filePath);
        if (img && !img.isEmpty()) dataUrl = nativeImgToDataUrl(img);
      } catch (_) {}
      if (!dataUrl && st.size <= 5 * 1024 * 1024) {
        const mime = ext === ".png" ? "image/png" : (ext === ".webp" ? "image/webp" : (ext === ".gif" ? "image/gif" : "image/jpeg"));
        dataUrl = `data:${mime};base64,${fs.readFileSync(filePath).toString("base64")}`;
      }
      if (dataUrl) {
        return { kind: "image", name, path: filePath, sizeText, dataUrl };
      }
    }

    // Пробуем прочитать как текстовый/кодовый файл
    const MAX_READ = 96 * 1024;
    let buf;
    try {
      const fd = fs.openSync(filePath, "r");
      const toRead = Math.min(st.size, MAX_READ);
      buf = Buffer.alloc(toRead);
      fs.readSync(fd, buf, 0, toRead, 0);
      fs.closeSync(fd);
    } catch (_) {
      return { kind: "file", name, path: filePath, sizeText, isBinary: true };
    }

    const probeLen = Math.min(buf.length, 4096);
    let hasNull = false;
    for (let i = 0; i < probeLen; i++) {
      if (buf[i] === 0) { hasNull = true; break; }
    }
    if (hasNull) {
      return { kind: "file", name, path: filePath, sizeText, isBinary: true };
    }

    const content = buf.toString("utf8");
    return {
      kind: "text",
      name,
      path: filePath,
      sizeText,
      content: content.slice(0, 80000),
      truncated: st.size > MAX_READ || content.length > 80000
    };
  }

  ipcMain.handle("pick-agent-files", async (ev) => {
    try {
      const win = BrowserWindow.fromWebContents(ev.sender);
      const wasTop = win && !win.isDestroyed() && win.isAlwaysOnTop();
      if (wasTop) win.setAlwaysOnTop(false, "normal", 0);
      const res = await dialog.showOpenDialog(win || undefined, {
        title: "Прикрепить файлы в чат",
        properties: ["openFile", "multiSelections"],
        filters: [
          { name: "Все файлы", extensions: ["*"] },
          { name: "Голосовые и аудио (.ogg, .mp3, .wav)", extensions: ["ogg", "oga", "opus", "mp3", "wav", "m4a", "webm", "aac", "flac"] },
          { name: "Изображения", extensions: ["png", "jpg", "jpeg", "webp", "gif", "bmp"] },
          { name: "Текст и код", extensions: ["txt", "md", "js", "ts", "py", "html", "css", "json", "xml", "csv", "log", "bat", "ps1", "cs", "cpp", "java", "sql", "yml", "yaml"] }
        ]
      });
      if (wasTop && win && !win.isDestroyed()) win.setAlwaysOnTop(true, "screen-saver", 1);
      if (res.canceled || !res.filePaths || !res.filePaths.length) return { ok: true, items: [] };
      const items = res.filePaths.map(readFilePathAsAttachment).filter(Boolean);
      return { ok: true, items };
    } catch (err) {
      return { ok: false, error: (err && err.message) || "Не удалось выбрать файл", items: [] };
    }
  });

  ipcMain.handle("read-agent-file-paths", (_ev, { paths } = {}) => {
    try {
      const arr = Array.isArray(paths) ? paths.slice(0, 12) : [];
      const items = arr.map(readFilePathAsAttachment).filter(Boolean);
      return { ok: true, items };
    } catch (err) {
      return { ok: false, error: (err && err.message) || "Не удалось прочитать файлы", items: [] };
    }
  });

  ipcMain.handle("quick-search-files", async (_ev, { query = "", workspaceDir = "", limit = 12 } = {}) => {
    try {
      return await quickFileIndex.searchLocalFiles(query, { workspaceDir, limit });
    } catch (err) {
      return { ok: false, items: [], error: (err && err.message) || "Не удалось выполнить поиск файлов" };
    }
  });

  // ==================== LIVE CANVAS / ARTIFACTS IPC ====================
  const CANVAS_SAFE_READ_EXTS = new Set([".html", ".htm", ".svg", ".md", ".markdown", ".mmd", ".txt"]);
  const CANVAS_MAX_FILE_BYTES = 2 * 1024 * 1024;

  function sanitizeCanvasFileName(rawName, fallbackExt = "html") {
    const cleanExt = String(fallbackExt || "html").toLowerCase().replace(/[^a-z0-9]/g, "") || "html";
    let base = String(rawName || "artifact")
      .replace(/[<>:"/\\|?*\x00-\x1F]/g, "_")
      .replace(/\s+/g, "_")
      .replace(/^_+|_+$/g, "")
      .slice(0, 80);
    if (!base) base = "artifact";
    if (!base.toLowerCase().endsWith("." + cleanExt)) {
      base = base.replace(/\.[^.]{1,10}$/, "") + "." + cleanExt;
    }
    return base;
  }

  ipcMain.handle("canvas-read-file", async (_ev, { filePath = "", workspaceDir = "" } = {}) => {
    try {
      const resolved = resolvePcAgentPath(filePath, workspaceDir);
      if (!resolved || !fs.existsSync(resolved)) {
        return { ok: false, error: "Файл не найден" };
      }
      const st = fs.statSync(resolved);
      if (!st.isFile()) {
        return { ok: false, error: "Указанный путь не является файлом" };
      }
      const ext = path.extname(resolved).toLowerCase();
      if (!CANVAS_SAFE_READ_EXTS.has(ext)) {
        return { ok: false, error: `Формат ${ext || "(без расширения)"} не поддерживается в Live Canvas` };
      }
      if (st.size > CANVAS_MAX_FILE_BYTES) {
        return { ok: false, error: `Файл слишком большой для Live Canvas (${Math.round(st.size / 1024)} КБ > 2 МБ)` };
      }
      const rawBuf = await fs.promises.readFile(resolved);
      const dec = decodeTextBuffer(rawBuf);
      if (!dec || !dec.ok) {
        return { ok: false, error: "Файл бинарный и не может быть открыт в Live Canvas" };
      }
      return {
        ok: true,
        content: dec.text,
        filePath: resolved,
        name: path.basename(resolved),
        ext: ext.replace(/^\./, "")
      };
    } catch (err) {
      return { ok: false, error: (err && err.message) || "Не удалось прочитать файл для Live Canvas" };
    }
  });

  ipcMain.handle("canvas-open-temp", async (_ev, { content = "", ext = "html", title = "preview" } = {}) => {
    try {
      const safeExt = String(ext || "html").toLowerCase() === "svg" ? "svg" : "html";
      const dir = path.join(os.tmpdir(), "vektor-canvas-preview");
      await fs.promises.mkdir(dir, { recursive: true });
      const base = sanitizeCanvasFileName(title, safeExt).replace(/\.[^.]+$/, "");
      const filePath = path.join(dir, `${base}_${Date.now()}.${safeExt}`);
      await fs.promises.writeFile(filePath, String(content || ""), "utf8");
      const errMsg = await shell.openPath(filePath);
      if (errMsg) return { ok: false, error: errMsg };
      return { ok: true, filePath };
    } catch (err) {
      return { ok: false, error: (err && err.message) || "Не удалось открыть предпросмотр в браузере" };
    }
  });

  ipcMain.handle("canvas-save-file", async (ev, { content = "", suggestedName = "artifact.html", ext = "html" } = {}) => {
    const win = BrowserWindow.fromWebContents(ev.sender);
    const wasTop = win && !win.isDestroyed() && win.isAlwaysOnTop();
    try {
      const safeExt = ["html", "htm", "svg", "md", "mmd", "txt"].includes(String(ext || "").toLowerCase())
        ? String(ext).toLowerCase()
        : "html";
      const fileName = sanitizeCanvasFileName(suggestedName, safeExt);
      const defaultPath = path.join(app.getPath("desktop"), fileName);
      if (wasTop) win.setAlwaysOnTop(false, "normal", 0);
      const res = await dialog.showSaveDialog(win || undefined, {
        title: "Сохранить артефакт Live Canvas",
        defaultPath,
        filters: [
          { name: `${safeExt.toUpperCase()} файл`, extensions: [safeExt] },
          { name: "Все файлы", extensions: ["*"] }
        ]
      });
      if (res.canceled || !res.filePath) return { ok: false, canceled: true };
      await fs.promises.writeFile(res.filePath, String(content || ""), "utf8");
      return { ok: true, filePath: res.filePath };
    } catch (err) {
      return { ok: false, error: (err && err.message) || "Не удалось сохранить файл" };
    } finally {
      if (wasTop && win && !win.isDestroyed()) win.setAlwaysOnTop(true, "screen-saver", 1);
    }
  });

  ipcMain.handle("canvas-export-pdf", async (ev, { html = "", suggestedName = "artifact.pdf" } = {}) => {
    const win = BrowserWindow.fromWebContents(ev.sender);
    const wasTop = win && !win.isDestroyed() && win.isAlwaysOnTop();
    try {
      const pdfBuf = await canvasExport.renderCanvasPdfBuffer(BrowserWindow, html);
      const fileName = sanitizeCanvasFileName(suggestedName, "pdf");
      const defaultPath = path.join(app.getPath("desktop"), fileName);
      if (wasTop) win.setAlwaysOnTop(false, "normal", 0);
      const res = await dialog.showSaveDialog(win || undefined, {
        title: "Экспорт артефакта в PDF",
        defaultPath,
        filters: [{ name: "PDF документ", extensions: ["pdf"] }]
      });
      if (res.canceled || !res.filePath) return { ok: false, canceled: true };
      await fs.promises.writeFile(res.filePath, pdfBuf);
      return { ok: true, filePath: res.filePath, bytes: pdfBuf.length };
    } catch (err) {
      return { ok: false, error: (err && err.message) || "Не удалось экспортировать PDF" };
    } finally {
      if (wasTop && win && !win.isDestroyed()) win.setAlwaysOnTop(true, "screen-saver", 1);
    }
  });

  ipcMain.handle("canvas-export-png", async (ev, { html = "", width = 960, height = 700, suggestedName = "artifact.png" } = {}) => {
    const win = BrowserWindow.fromWebContents(ev.sender);
    const wasTop = win && !win.isDestroyed() && win.isAlwaysOnTop();
    try {
      const pngBuf = await canvasExport.renderCanvasPngBuffer(BrowserWindow, html, { width, height });
      const fileName = sanitizeCanvasFileName(suggestedName, "png");
      const defaultPath = path.join(app.getPath("desktop"), fileName);
      if (wasTop) win.setAlwaysOnTop(false, "normal", 0);
      const res = await dialog.showSaveDialog(win || undefined, {
        title: "Сохранить скриншот артефакта (PNG)",
        defaultPath,
        filters: [{ name: "Изображение PNG", extensions: ["png"] }]
      });
      if (res.canceled || !res.filePath) return { ok: false, canceled: true };
      await fs.promises.writeFile(res.filePath, pngBuf);
      return { ok: true, filePath: res.filePath, bytes: pngBuf.length };
    } catch (err) {
      return { ok: false, error: (err && err.message) || "Не удалось сохранить скриншот PNG" };
    } finally {
      if (wasTop && win && !win.isDestroyed()) win.setAlwaysOnTop(true, "screen-saver", 1);
    }
  });

  // ==================== ИГРОВОЙ ИИ-ШТУРМАН IPC (helpers/game-copilot-runtime.js) ====================
  gameCopilotRuntime.registerIpc();
  ipcMain.handle("read-clipboard-attachments", () => {
    try {
      const items = [];
      const img = clipboard.readImage();
      if (img && !img.isEmpty()) {
        const dataUrl = nativeImgToDataUrl(img);
        if (dataUrl) {
          const sz = img.getSize();
          items.push({
            kind: "image",
            name: `Буфер ${sz.width}×${sz.height}.png`,
            sizeText: formatAttachSize(Math.round(dataUrl.length * 0.75)),
            dataUrl
          });
        }
      }
      if (!items.length) {
        try {
          const rawBuf = clipboard.readBuffer("FileNameW");
          if (rawBuf && rawBuf.length >= 4) {
            const decoded = rawBuf.toString("utf16le").split("\0")[0].trim();
            if (decoded && fs.existsSync(decoded)) {
              const att = readFilePathAsAttachment(decoded);
              if (att) items.push(att);
            }
          }
        } catch (_) {}
      }
      return { ok: true, items };
    } catch (err) {
      return { ok: false, items: [], error: (err && err.message) || "Ошибка буфера" };
    }
  });

  // Живые курсы валют (ЦБ РФ / open.er-api, кэш 30 мин, 0 ₽) — для умных подсказок в меню выделения текста
  let exchangeRatesCache = { rates: null, updatedAt: 0 };
  ipcMain.handle("get-exchange-rates", async () => {
    const TTL = 30 * 60 * 1000;
    if (exchangeRatesCache.rates && Date.now() - exchangeRatesCache.updatedAt < TTL) {
      return { ok: true, rates: exchangeRatesCache.rates };
    }
    try {
      const ctrl = new AbortController();
      const tm = setTimeout(() => ctrl.abort(), 5000);
      const r = await fetch("https://www.cbr-xml-daily.ru/daily_json.js", { signal: ctrl.signal });
      clearTimeout(tm);
      if (r.ok) {
        const j = await r.json();
        const val = j && j.Valute;
        if (val && typeof val === "object") {
          const rates = {};
          for (const code of Object.keys(val)) {
            const item = val[code];
            if (item && Number(item.Value) > 0 && Number(item.Nominal) > 0) {
              rates[code.toUpperCase()] = Number(item.Value) / Number(item.Nominal);
            }
          }
          if (rates.USD) {
            exchangeRatesCache = { rates, updatedAt: Date.now() };
            return { ok: true, rates };
          }
        }
      }
    } catch (_) {}
    try {
      const ctrl = new AbortController();
      const tm = setTimeout(() => ctrl.abort(), 5000);
      const r = await fetch("https://open.er-api.com/v6/latest/RUB", { signal: ctrl.signal });
      clearTimeout(tm);
      if (r.ok) {
        const j = await r.json();
        if (j && j.rates && typeof j.rates === "object") {
          const rates = {};
          for (const [k, v] of Object.entries(j.rates)) {
            if (Number(v) > 0) rates[k.toUpperCase()] = 1 / Number(v);
          }
          if (rates.USD) {
            exchangeRatesCache = { rates, updatedAt: Date.now() };
            return { ok: true, rates };
          }
        }
      }
    } catch (_) {}
    return { ok: false, rates: exchangeRatesCache.rates || null };
  });

  // Плавающая мини-пилюля «Озвучка… [⏹ Стоп]» поверх всех окон во время TTS
  let ttsPillWin = null;
  function closeTtsPillWindow() {
    if (ttsPillWin && !ttsPillWin.isDestroyed()) {
      try { ttsPillWin.close(); } catch (_) {}
    }
    ttsPillWin = null;
  }
  function openTtsPillWindow() {
    if (ttsPillWin && !ttsPillWin.isDestroyed()) {
      try { ttsPillWin.showInactive(); } catch (_) {}
      return;
    }
    try {
      const disp = screen.getPrimaryDisplay();
      const wa = disp.workArea;
      const w = 196;
      const h = 42;
      ttsPillWin = new BrowserWindow({
        x: Math.round(wa.x + wa.width - w - 18),
        y: Math.round(wa.y + wa.height - h - 18),
        width: w,
        height: h,
        title: "Vektor AI",
        frame: false,
        thickFrame: false,
        transparent: true,
        backgroundColor: "#00000000",
        resizable: false,
        maximizable: false,
        fullscreenable: false,
        skipTaskbar: true,
        focusable: false,
        alwaysOnTop: true,
        hasShadow: false,
        show: false,
        webPreferences: {
          preload: path.join(__dirname, "preload.js"),
          contextIsolation: true,
          nodeIntegration: false
        }
      });
      ttsPillWin.setAlwaysOnTop(true, "screen-saver");
      stripNativeWindowFrame(ttsPillWin);
      ttsPillWin.loadFile(path.join(__dirname, "ui", "tts-pill.html"));
      ttsPillWin.once("ready-to-show", () => {
        if (ttsPillWin && !ttsPillWin.isDestroyed()) {
          ttsPillWin.showInactive();
        }
      });
      ttsPillWin.on("closed", () => { ttsPillWin = null; });
    } catch (_) {}
  }

  registerTtsIpc();

  ipcMain.on("preview-toolbar", (_ev, { text = "$49" } = {}) => {
    const cursor = screen.getCursorScreenPoint();
    openFloatingToolbar({ mode: "text", text: String(text || "$49"), cursor, sourceHwnd: "" });
  });

  // Скриптованный перевод текста с выбором движка: google (0 ₽ по умолчанию) | yandex (0 ₽) | ai (ИИ-перевод)
  ipcMain.handle("translate", async (_ev, { text, provider = "google" } = {}) => {
    const raw = String(text || "").trim();
    if (!raw) return { error: "Пустой текст" };
    const mode = ["google", "yandex", "ai"].includes(String(provider || "").toLowerCase())
      ? String(provider).toLowerCase()
      : "google";

    const safeJson = (txt) => {
      const s = String(txt || "").trim();
      if (!s || s.startsWith("<")) return null;
      try { return JSON.parse(s); } catch (_) { return null; }
    };
    const fetchWithTimeout = async (url, opts = {}, ms = 7500) => {
      const ctrl = new AbortController();
      const t = setTimeout(() => ctrl.abort(), ms);
      try {
        return await fetch(url, { ...opts, signal: ctrl.signal });
      } finally {
        clearTimeout(t);
      }
    };
    const uaHeaders = {
      "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
      "Accept": "application/json, text/plain, */*"
    };

    if (mode === "google") {
      // 1. Google Translate GTX (POST — 0 ₽, без лимита длины URL)
      try {
        const res = await fetchWithTimeout(
          "https://translate.googleapis.com/translate_a/single?client=gtx&sl=auto&tl=ru&dt=t",
          {
            method: "POST",
            headers: { ...uaHeaders, "Content-Type": "application/x-www-form-urlencoded;charset=UTF-8" },
            body: "q=" + encodeURIComponent(raw)
          }
        );
        if (res.ok) {
          const data = safeJson(await res.text());
          if (Array.isArray(data) && Array.isArray(data[0])) {
            const translation = data[0].map((s) => (Array.isArray(s) ? s[0] : "")).join("").trim();
            const detectedLang = (typeof data[2] === "string" && data[2]) || "auto";
            if (translation) return { success: true, translation, detectedLang, provider: "google" };
          }
        }
      } catch (_) {}

      // 2. Резерв Google clients5 (0 ₽)
      try {
        const res = await fetchWithTimeout(
          "https://clients5.google.com/translate_a/t?client=dict-chrome-ex&sl=auto&tl=ru",
          {
            method: "POST",
            headers: { ...uaHeaders, "Content-Type": "application/x-www-form-urlencoded;charset=UTF-8" },
            body: "q=" + encodeURIComponent(raw)
          }
        );
        if (res.ok) {
          const data = safeJson(await res.text());
          if (Array.isArray(data) && data.length) {
            let translation = "";
            let detectedLang = "auto";
            if (Array.isArray(data[0])) {
              translation = data.map((row) => (Array.isArray(row) ? row[0] : String(row || ""))).join("").trim();
              if (typeof data[0][1] === "string") detectedLang = data[0][1];
            } else if (typeof data[0] === "string") {
              translation = data.join("").trim();
            }
            if (translation) return { success: true, translation, detectedLang, provider: "google" };
          }
        }
      } catch (_) {}

      return { error: "Google Переводчик временно недоступен. Попробуйте Яндекс или ИИ-перевод." };
    }

    if (mode === "yandex") {
      try {
        const res = await fetchWithTimeout(
          "https://translate.yandex.net/api/v1/tr.json/translate?srv=browser_video_translation&lang=ru",
          {
            method: "POST",
            headers: { ...uaHeaders, "Content-Type": "application/x-www-form-urlencoded;charset=UTF-8" },
            body: "text=" + encodeURIComponent(raw.slice(0, 8000))
          },
          8000
        );
        if (res.ok) {
          const data = safeJson(await res.text());
          if (data && Array.isArray(data.text) && data.text.length) {
            const translation = data.text.join("\n").trim();
            const langPair = String(data.lang || "");
            const detectedLang = langPair.includes("-") ? langPair.split("-")[0] : "auto";
            if (translation) return { success: true, translation, detectedLang, provider: "yandex" };
          }
        }
      } catch (_) {}
      return { error: "Яндекс Переводчик временно недоступен. Попробуйте Google или ИИ-перевод." };
    }

    // mode === "ai" (ИИ-перевод через RouterAI)
    try {
      const apiKey = (appConfig.deepseekApiKey && appConfig.deepseekApiKey.trim()) || DEFAULT_DEEPSEEK_KEY;
      const apiUrl = (appConfig.deepseekApiUrl && appConfig.deepseekApiUrl.trim()) || DEFAULT_DEEPSEEK_URL;
      const modelId = (appConfig.deepseekModel && appConfig.deepseekModel.trim()) || DEFAULT_DEEPSEEK_MODEL;
      if (!apiKey) {
        return {
          errorCode: "ROUTERAI_KEY_MISSING",
          error: "Для ИИ-перевода нужен API-ключ RouterAI (работает без VPN, ~0,01–0,03 ₽ за запрос). Бесплатно за 0 ₽ доступны Google и Яндекс."
        };
      }
      const res = await fetchWithTimeout(apiUrl, {
        method: "POST",
        headers: { "Content-Type": "application/json", "Authorization": `Bearer ${apiKey}` },
        body: JSON.stringify({
          model: modelId,
          messages: [
            { role: "system", content: "Переведи текст пользователя на естественный, грамотный русский язык, сохраняя смысл, стиль и переносы строк. Выведи ТОЛЬКО перевод, без пояснений и кавычек." },
            { role: "user", content: raw.slice(0, 4500) }
          ],
          temperature: 0.25,
          max_tokens: 1800,
          reasoning: { enabled: false }
        })
      }, 15000);
      if (res.ok) {
        const data = safeJson(await res.text());
        const content = data && data.choices && data.choices[0] && data.choices[0].message && String(data.choices[0].message.content || "").trim();
        if (content) {
          return { success: true, translation: content, detectedLang: "ai", provider: "ai" };
        }
      }
      if (res.status === 401) {
        return {
          errorCode: "ROUTERAI_KEY_INVALID",
          error: "API-ключ RouterAI не подошёл или недействителен (401). Проверьте ключ по кнопке «RouterAI»."
        };
      }
      if (res.status === 402) {
        return {
          errorCode: "ROUTERAI_LOW_BALANCE",
          error: "На балансе RouterAI недостаточно средств для ИИ-перевода. Пополните счёт или выберите бесплатный перевод Google / Яндекс (0 ₽)."
        };
      }
      return { error: `ИИ-перевод вернул ошибку (HTTP ${res.status}).` };
    } catch (_) {
      return { error: "Не удалось выполнить ИИ-перевод. Проверьте соединение или ключ." };
    }
  });

  // Поиск картинок Bing + Wikimedia Commons
  ipcMain.handle("search-images", async (_ev, { query, first = 1, count = 24 }) => {
    const cleanQuery = String(query || "").replace(/\s+/g, " ").trim().slice(0, 90);
    if (!cleanQuery) return { success: false, error: "Пустой запрос" };

    const decodeHtml = (s) =>
      String(s || "")
        .replace(/&quot;/g, '"')
        .replace(/&amp;/g, "&")
        .replace(/&#39;/g, "'")
        .replace(/&lt;/g, "<")
        .replace(/&gt;/g, ">");

    const images = [];
    const seen = new Set();

    try {
      const bingUrl = `https://www.bing.com/images/async?q=${encodeURIComponent(cleanQuery)}&first=${first}&count=${count}&adlt=moderate`;
      const resp = await fetch(bingUrl, {
        headers: {
          "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
          "Accept-Language": "ru-RU,ru;q=0.9,en;q=0.8"
        }
      });
      if (resp.ok) {
        const html = await resp.text();
        const re = /m="([^"]+)"/g;
        let m;
        while ((m = re.exec(html)) !== null) {
          try {
            const obj = JSON.parse(decodeHtml(m[1]));
            const thumb = obj && (obj.turl || obj.murl);
            const full = obj && (obj.murl || obj.turl);
            if (!thumb || !/^https?:\/\//i.test(thumb)) continue;
            const key = full || thumb;
            if (seen.has(key)) continue;
            seen.add(key);
            images.push({ thumb, full, title: (obj && obj.t) || cleanQuery });
            if (images.length >= count) break;
          } catch (_) {}
        }
      }
    } catch (_) {}

    if (images.length === 0 && first === 1) {
      try {
        const wikiUrl =
          `https://commons.wikimedia.org/w/api.php?action=query&generator=search` +
          `&gsrsearch=${encodeURIComponent(cleanQuery)}&gsrnamespace=6&gsrlimit=18` +
          `&prop=imageinfo&iiprop=url&iiurlwidth=480&format=json`;
        const r = await fetch(wikiUrl);
        if (r.ok) {
          const j = await r.json();
          const pages = j && j.query && j.query.pages ? Object.values(j.query.pages) : [];
          for (const p of pages) {
            const info = p && p.imageinfo && p.imageinfo[0];
            if (!info) continue;
            const thumb = info.thumburl || info.url;
            const full = info.url || info.thumburl;
            if (!thumb || /\.(svg|pdf|ogg|webm|tif)$/i.test(full || "")) continue;
            if (seen.has(full)) continue;
            seen.add(full);
            images.push({ thumb, full, title: (p.title || "").replace(/^File:/i, "") });
          }
        }
      } catch (_) {}
    }

    return { success: true, images, hasMore: images.length >= 10 };
  });

  ipcMain.handle("pc-agent-exec", async (_ev, action) => executePcAgentAction(action));
  ipcMain.handle("pc-agent-local-fast", async (_ev, payload) => {
    const res = await tryLocalFastScript(payload);
    if (res && res.handled) recordZeroRubSaving("script");
    return res;
  });
  ipcMain.handle("pc-agent-undo", async (_ev, { undoId } = {}) => undoPcAgentAction(undoId));
  ipcMain.handle("pc-agent-undo-batch", async (_ev, { undoIds } = {}) => undoPcAgentBatch(undoIds));
  ipcMain.handle("agent-set-permission-mode", async (_ev, { mode, relaunchStandard } = {}) => {
    const target = mode === "turbo" ? "turbo" : "standard";
    const psEsc = (s) => String(s || "").replace(/'/g, "''");

    if (target === "turbo") {
      if (isAppRunningAsAdmin) {
        appConfig.agentPermissionMode = "turbo";
        saveConfig();
        return { ok: true, mode: "turbo", isAdmin: true, relaunched: false };
      }
      // Запрашиваем права администратора через стандартный Windows UAC (RunAs)
      const prevMode = appConfig.agentPermissionMode || "standard";
      appConfig.agentPermissionMode = "turbo";
      saveConfig();
      const exePath = process.execPath;
      const launchArgs = app.isPackaged ? ["--open-f8"] : [app.getAppPath(), "--open-f8"];
      const argListPs = launchArgs.map((a) => `'${psEsc(a)}'`).join(",");
      const psCmd = `Start-Process -FilePath '${psEsc(exePath)}' -ArgumentList @(${argListPs}) -Verb RunAs`;
      const okUac = await new Promise((resolve) => {
        execFile("powershell.exe", ["-NoProfile", "-WindowStyle", "Hidden", "-Command", psCmd], { windowsHide: true, timeout: 60000 }, (err) => {
          resolve(!err);
        });
      });
      if (!okUac) {
        appConfig.agentPermissionMode = prevMode === "turbo" ? "standard" : prevMode;
        saveConfig();
        return { ok: false, cancelled: true, mode: appConfig.agentPermissionMode, isAdmin: false };
      }
      // Пользователь подтвердил UAC — освобождаем single-instance lock и тихо выходим, чтобы поднятый процесс сразу открыл F8
      setTimeout(() => {
        try { app.releaseSingleInstanceLock(); } catch (_) {}
        try { app.isQuitting = true; } catch (_) {}
        app.exit(0);
      }, 120);
      return { ok: true, mode: "turbo", isAdmin: true, relaunched: true };
    }

    // Переключение на стандартный режим (без прав администратора)
    appConfig.agentPermissionMode = "standard";
    saveConfig();
    if (relaunchStandard && isAppRunningAsAdmin && app.isPackaged) {
      // explorer.exe всегда работает на обычном (non-elevated) уровне — запуск через него снимает права админа!
      try {
        spawn("explorer.exe", [process.execPath], { detached: true, stdio: "ignore" }).unref();
        setTimeout(() => {
          try { app.releaseSingleInstanceLock(); } catch (_) {}
          try { app.isQuitting = true; } catch (_) {}
          app.exit(0);
        }, 200);
        return { ok: true, mode: "standard", isAdmin: false, relaunched: true };
      } catch (_) {}
    }
    return { ok: true, mode: "standard", isAdmin: isAppRunningAsAdmin, relaunched: false };
  });
  ipcMain.on("pc-agent-open-path", (_ev, { filePath, showInFolder, openMode } = {}) => {
    if (!filePath) return;
    try {
      const full = resolvePcAgentPath(filePath);
      if (openMode === "notepad" || showInFolder === "notepad") {
        spawn("notepad.exe", [full], { detached: true, stdio: "ignore" }).unref();
      } else if (showInFolder) {
        shell.showItemInFolder(full);
      } else {
        shell.openPath(full);
      }
    } catch (_) {}
  });


  ipcMain.on("agent-pro-hud-status", (_ev, payload = {}) => {
    if (typeof payload.step === "number") agentProState.currentStep = payload.step;
    if (agentProState.escRegistered || payload.state === "done" || payload.state === "aborted" || payload.state === "question") {
      updateAgentProHud(payload);
    }
  });

  ipcMain.on("agent-pro-hud-resize", (_ev, { height } = {}) => {
    if (!agentProState.hudInteractive || !agentProState.hudWin || agentProState.hudWin.isDestroyed()) return;
    const h = Math.round(Number(height));
    if (isFinite(h) && h >= 150 && h <= 460) {
      positionAgentProHudWindow(392, h);
    }
  });

  ipcMain.on("agent-pro-hud-reply", async (_ev, payload = {}) => {
    const act = String(payload.action || "reply");
    if (act === "dismiss") {
      hideAgentProHudNow();
      return;
    }
    if (act === "open_chat") {
      hideAgentProHudNow();
      if (agentWin && !agentWin.isDestroyed()) {
        try { bringWindowAboveEverything(agentWin, agentWin.isAlwaysOnTop()); } catch (_) {}
      }
      return;
    }
    const text = String(payload.text || "").trim();
    if (!text) return;
    setAgentProHudInteractive(false);
    // Возвращаем фокус в окно браузера/приложения, с которым работал агент, чтобы click_text/screen_observe не сбились!
    if (agentProState.lastAppHwnd > 0) {
      try {
        await runWinGuiAgent(["focus_window", Buffer.from(String(agentProState.lastAppHwnd), "utf8").toString("base64")], 2500);
      } catch (_) {}
    }
    updateAgentProHud({
      state: "running",
      step: 1,
      text: `💬 Ответ принят: «${text.slice(0, 30)}${text.length > 30 ? "…" : ""}»`,
      forceShow: true
    });
    if (agentWin && !agentWin.isDestroyed()) {
      try {
        agentWin.webContents.send("agent-pro-hud-reply", {
          text,
          tabId: payload.tabId || "",
          choiceIndex: typeof payload.choiceIndex === "number" ? payload.choiceIndex : -1
        });
      } catch (_) {}
    }
  });

  ipcMain.handle("set-agent-pro-running", async (_ev, { running, recordCost, aborted, question, quietFinish } = {}) => {
    const apCfg = getAgentProConfigNormalized();
    if (running) {
      agentProState.currentStep = 1;
      agentProState.quietFinish = false;
      setAgentProGlobalEsc(true);
      if (agentProState.runStartBal === null && typeof routerBalanceCache.value === "number" && isFinite(routerBalanceCache.value)) {
        agentProState.runStartBal = routerBalanceCache.value;
      }
      updateAgentProHud({ state: "running", step: 1, text: "Думаю и планирую", hideIfHidden: true });
      return { ok: true, running: true };
    }
    setAgentProGlobalEsc(false);
    const isQuiet = Boolean(quietFinish || agentProState.quietFinish);
    agentProState.quietFinish = false;
    const qMode = question && question.mode ? String(question.mode) : "";
    const isErrMode = qMode === "error";
    const isIncMode = qMode === "incomplete";
    const hasQ = Boolean(question && (isErrMode || isIncMode || (!aborted && (question.summary || (Array.isArray(question.choices) && question.choices.length)))));
    if (isQuiet && !aborted && !isErrMode && !isIncMode && !(hasQ && qMode === "question")) {
      // Задание выполнено — тихо сворачиваем окно чата (если открыто), коротко показываем «✅ Готово» в HUD и плавно скрываем, НЕ забирая фокус!
      if (agentWin && !agentWin.isDestroyed() && agentWin.isVisible() && !agentWin.isMinimized()) {
        try { agentWin.minimize(); } catch (_) {}
      }
      if (apCfg.showFloatingHud) {
        updateAgentProHud({
          state: "done",
          text: "Готово!",
          clearKeys: true,
          autoHideMs: 2000,
          forceShow: true
        });
      } else {
        hideAgentProHudNow();
      }
    } else if (hasQ && apCfg.showFloatingHud && isAgentChatCoveredOrHidden()) {
      updateAgentProHud({
        state: isErrMode ? "error" : (isIncMode ? "incomplete" : "question"),
        questionMode: qMode || "question",
        text: question.title || "",
        questionText: question.summary || "",
        choices: Array.isArray(question.choices) ? question.choices : [],
        tabId: question.tabId || "",
        clearKeys: true,
        forceShow: true
      });
    } else if (apCfg.showFloatingHud && (isAgentChatCoveredOrHidden() || (agentProState.hudWin && !agentProState.hudWin.isDestroyed() && agentProState.hudWin.isVisible()))) {
      updateAgentProHud({
        state: aborted ? "aborted" : "done",
        text: aborted ? "Остановлено пользователем (Esc)" : "Готово!",
        clearKeys: true,
        autoHideMs: 2600,
        forceShow: true
      });
      if (!aborted && apCfg.focusChatOnDone && agentWin && !agentWin.isDestroyed()) {
        try { bringWindowAboveEverything(agentWin, agentWin.isAlwaysOnTop()); } catch (_) {}
      }
    } else {
      hideAgentProHudNow();
    }
    let recordedRub = null;
    if (recordCost && typeof agentProState.runStartBal === "number" && isFinite(agentProState.runStartBal)) {
      const startB = agentProState.runStartBal;
      agentProState.runStartBal = null;
      try {
        await fetchRouterBalance(true);
        const endB = routerBalanceCache.value;
        if (typeof endB === "number" && isFinite(endB)) {
          const delta = Math.round(Math.max(0, startB - endB) * 10000) / 10000;
          if (delta > 0.001 && delta < 500) {
            if (!appConfig.agentProStats || typeof appConfig.agentProStats !== "object") {
              appConfig.agentProStats = { runs: 0, totalRub: 0, lastCosts: [] };
            }
            const st = appConfig.agentProStats;
            if (!Array.isArray(st.lastCosts)) st.lastCosts = [];
            st.runs = (Number(st.runs) || 0) + 1;
            st.totalRub = Math.round(((Number(st.totalRub) || 0) + delta) * 10000) / 10000;
            st.lastCosts.push(delta);
            if (st.lastCosts.length > 20) st.lastCosts = st.lastCosts.slice(-20);
            saveConfig();
            recordedRub = delta;
          }
        }
      } catch (_) {}
    } else {
      agentProState.runStartBal = null;
    }
    return { ok: true, running: false, recordedRub, stats: appConfig.agentProStats };
  });

  ipcMain.handle("record-agent-pro-cost", (_ev, { costRub } = {}) => {
    const val = Number(costRub);
    if (!appConfig.agentProStats || typeof appConfig.agentProStats !== "object") {
      appConfig.agentProStats = { runs: 0, totalRub: 0, lastCosts: [] };
    }
    const st = appConfig.agentProStats;
    if (!Array.isArray(st.lastCosts)) st.lastCosts = [];
    if (isFinite(val) && val >= 0) {
      st.runs = (Number(st.runs) || 0) + 1;
      st.totalRub = Math.round(((Number(st.totalRub) || 0) + val) * 10000) / 10000;
      st.lastCosts.push(Math.round(val * 10000) / 10000);
      if (st.lastCosts.length > 20) st.lastCosts = st.lastCosts.slice(-20);
      saveConfig();
    }
    return { ok: true, stats: st };
  });

  // ==================== ДВИЖОК СТРИМИНГА ИИ (helpers/ai-stream-router.js) ====================
  registerAiStreamRouterIpc({
    DEFAULT_DEEPSEEK_KEY,
    DEFAULT_DEEPSEEK_URL,
    DEFAULT_DEEPSEEK_MODEL,
    DEFAULT_GEMINI_KEY,
    DEFAULT_GEMINI_MODEL,
    EXPLAIN_SYSTEM_PROMPT,
    OCR_TRANSLATE_SYSTEM_PROMPT,
    OCR_EXPLAIN_SYSTEM_PROMPT,
    OCR_ASK_SYSTEM_PROMPT,
    OCR_LINK_SYSTEM_PROMPT,
    getAppConfig: () => appConfig,
    activeStreams,
    getRouterBalanceCache: () => routerBalanceCache,
    getRouterModelsCache: () => routerModelsCache,
    visionSidecarCache,
    agentProState,
    ollamaApiRef,
    saveConfig,
    addBreadcrumb,
    writeErrorLog,
    friendlyModelName,
    addBalanceHistoryEntry,
    describeDesktopSpend,
    fetchRouterBalance,
    getAgentProConfigNormalized,
    getShortModelDisplayName,
    getModelCapabilities,
    selectAgentProOrchestratorRoute,
    makeVisionSidecarCacheKey,
    describeImagesWithVisionSidecar,
    updateAgentProHud,
    recordApiLimitSuccess,
    recordApiLimit429,
    isLocalOllamaUrl,
    formatGoogleApiError,
    fetchRouterModelsCatalog
  });
}

const BROWSER_PROCESS_NAMES = new Set([
  "msedge",
  "chrome",
  "opera",
  "opera_gx",
  "brave",
  "vivaldi",
  "yandex",
  "browser",
  "firefox",
  "arc",
  "chromium",
  "waterfox",
  "floorp"
]);

function getForegroundWindowInfo() {
  return new Promise((resolve) => {
    const exe = getHelperPath("ForegroundHelper.exe");
    if (!fs.existsSync(exe)) {
      resolve({ hwnd: "", processName: "" });
      return;
    }
    execFile(exe, ["--get"], { windowsHide: true, timeout: 1200 }, (err, stdout) => {
      if (err || !stdout) {
        resolve({ hwnd: "", processName: "" });
        return;
      }
      const parts = String(stdout).trim().split("|");
      resolve({
        hwnd: (parts[0] || "").trim(),
        processName: (parts[1] || "").trim().toLowerCase()
      });
    });
  });
}

function getForegroundWindowFullInfo() {
  return new Promise((resolve) => {
    const exe = getHelperPath("ForegroundHelper.exe");
    if (!fs.existsSync(exe)) {
      resolve({ hwnd: "", processName: "", title: "", rect: null, clientRect: null, visible: true });
      return;
    }
    execFile(exe, ["--get-full"], { windowsHide: true, timeout: 1200, encoding: "utf8" }, async (err, stdout) => {
      const raw = String(stdout || "").trim();
      const parts = raw.split("|");
      const parseRect = (str) => {
        const rcParts = String(str || "").split(",").map((n) => parseInt(n, 10));
        if (rcParts.length === 4 && rcParts.every((n) => Number.isFinite(n))) {
          const [l, t, r, b] = rcParts;
          if (r > l && b > t) return { x: l, y: t, width: r - l, height: b - t };
        }
        return null;
      };
      if (!err && parts.length >= 3) {
        const rect = parseRect(parts[3]);
        const clientRect = parts.length >= 5 ? parseRect(parts[4]) : null;
        const visible = parts.length >= 6 ? (String(parts[5]).trim() !== "0") : true;
        resolve({
          hwnd: (parts[0] || "").trim(),
          processName: (parts[1] || "").trim().toLowerCase(),
          title: (parts[2] || "").trim(),
          rect,
          clientRect: clientRect || rect,
          visible
        });
        return;
      }
      // Безопасный fallback на старый --get
      const fb = await getForegroundWindowInfo();
      resolve({ hwnd: fb.hwnd || "", processName: fb.processName || "", title: "", rect: null, clientRect: null, visible: true });
    });
  });
}

function closeF8Chooser() {
  if (f8ChooserWin && !f8ChooserWin.isDestroyed()) {
    f8ChooserWin.close();
  }
  f8ChooserWin = null;
}

async function handleGlobalF8() {
  openAgentWindow();
}

let hotkeysPausedForCapture = false;

function getHotkeys() {
  const raw = (appConfig && appConfig.hotkeys && typeof appConfig.hotkeys === "object") ? appConfig.hotkeys : {};
  return {
    capture: typeof raw.capture === "string" ? raw.capture.trim() : DEFAULT_HOTKEYS.capture,
    agent: typeof raw.agent === "string" ? raw.agent.trim() : DEFAULT_HOTKEYS.agent,
    textPrimary: typeof raw.textPrimary === "string" ? raw.textPrimary.trim() : DEFAULT_HOTKEYS.textPrimary,
    textSecondary: typeof raw.textSecondary === "string" ? raw.textSecondary.trim() : DEFAULT_HOTKEYS.textSecondary,
    ptt: typeof raw.ptt === "string" ? raw.ptt.trim() : DEFAULT_HOTKEYS.ptt,
    liveTranslate: typeof raw.liveTranslate === "string" ? raw.liveTranslate.trim() : DEFAULT_HOTKEYS.liveTranslate,
    colorPicker: typeof raw.colorPicker === "string" ? raw.colorPicker.trim() : DEFAULT_HOTKEYS.colorPicker,
    clipboardHistory: typeof raw.clipboardHistory === "string" ? raw.clipboardHistory.trim() : DEFAULT_HOTKEYS.clipboardHistory,
    fixLayout: typeof raw.fixLayout === "string" ? raw.fixLayout.trim() : DEFAULT_HOTKEYS.fixLayout,
    fullScreenshot: typeof raw.fullScreenshot === "string" ? raw.fullScreenshot.trim() : DEFAULT_HOTKEYS.fullScreenshot,
    gameCopilot: typeof raw.gameCopilot === "string" ? raw.gameCopilot.trim() : DEFAULT_HOTKEYS.gameCopilot,
    gameCopilotRetry: typeof raw.gameCopilotRetry === "string" ? raw.gameCopilotRetry.trim() : DEFAULT_HOTKEYS.gameCopilotRetry,
    gameCopilotToChat: typeof raw.gameCopilotToChat === "string" ? raw.gameCopilotToChat.trim() : DEFAULT_HOTKEYS.gameCopilotToChat
  };
}

function registerF8Shortcut() {
  if (hotkeysPausedForCapture) return;
  const acc = getHotkeys().agent;
  if (!acc) return;
  try {
    globalShortcut.register(acc, () => handleGlobalF8());
  } catch (_) {}
}

function registerAllGlobalShortcuts(overrideMap = null) {
  const hk = overrideMap || getHotkeys();
  try { globalShortcut.unregisterAll(); } catch (_) {}
  if (hotkeysPausedForCapture) return { ok: true, failed: [] };

  const failed = [];
  const tryReg = (keyName, acc, fn) => {
    const clean = String(acc || "").trim();
    if (!clean) return;
    let ok = false;
    try { ok = Boolean(globalShortcut.register(clean, fn)); } catch (_) { ok = false; }
    if (!ok) failed.push({ key: keyName, accelerator: clean });
  };

  const notifyOptBlocked = (label) => {
    try {
      if (Notification.isSupported()) {
        const n = new Notification({
          title: `⚡ ${label} отключено режимом оптимизации`,
          body: "Отключите оптимизацию в Настройках → Основные, чтобы снова использовать эту функцию.",
          icon: getAssetPath("icon.png")
        });
        n.on("click", () => openSettingsWindow("general"));
        n.show();
      } else if (tray && typeof tray.displayBalloon === "function") {
        tray.displayBalloon({
          iconType: "info",
          title: `⚡ ${label} отключено`,
          content: "Отключите оптимизацию в Настройках → Основные."
        });
      }
    } catch (_) {}
  };

  const caps = getEffectiveFeatureCaps();
  tryReg("capture", hk.capture, () => {
    if (!caps.allowF2) { notifyOptBlocked("Захват экрана (F2)"); return; }
    if (typeof global.__vektorStopRegionRecordIfActive === "function" && global.__vektorStopRegionRecordIfActive()) {
      return;
    }
    addBreadcrumb(`hotkey:${hk.capture}`);
    startScreenCapture();
  });
  tryReg("agent", hk.agent, () => handleGlobalF8());
  tryReg("textPrimary", hk.textPrimary, () => {
    if (!caps.allowAltQ) { notifyOptBlocked("Меню для текста (Alt+Q)"); return; }
    addBreadcrumb(`hotkey:${hk.textPrimary}`);
    triggerTextSelectionMenu();
  });
  tryReg("textSecondary", hk.textSecondary, () => {
    if (!caps.allowAltQ) { notifyOptBlocked("Меню для текста"); return; }
    addBreadcrumb(`hotkey:${hk.textSecondary}`);
    triggerTextSelectionMenu();
  });
  if (caps.allowPtt) tryReg("ptt", hk.ptt, () => { addBreadcrumb(`hotkey:${hk.ptt}`); triggerPushToTalk(); });
  tryReg("liveTranslate", hk.liveTranslate, () => {
    if (!caps.allowF2) { notifyOptBlocked("Живой перевод экрана"); return; }
    addBreadcrumb(`hotkey:${hk.liveTranslate}`);
    startScreenCapture({ captureMode: "live-translate" });
  });
  tryReg("colorPicker", hk.colorPicker, () => {
    if (!caps.allowF2) { notifyOptBlocked("Пипетка цвета"); return; }
    addBreadcrumb(`hotkey:${hk.colorPicker}`);
    startScreenCapture({ captureMode: "eyedropper" });
  });
  tryReg("clipboardHistory", hk.clipboardHistory, () => {
    if (caps.ultra) { notifyOptBlocked("История буфера обмена"); return; }
    addBreadcrumb(`hotkey:${hk.clipboardHistory}`);
    clipboardLiveRuntime.openClipboardHistoryWindow();
  });
  tryReg("fixLayout", hk.fixLayout, () => {
    if (!caps.allowAltQ) { notifyOptBlocked("Исправление раскладки"); return; }
    addBreadcrumb(`hotkey:${hk.fixLayout}`);
    clipboardLiveRuntime.triggerFixKeyboardLayout();
  });
  tryReg("fullScreenshot", hk.fullScreenshot, () => {
    if (!caps.allowF2) { notifyOptBlocked("Скриншот всех экранов"); return; }
    addBreadcrumb(`hotkey:${hk.fullScreenshot}`);
    triggerFullVirtualScreenshot();
  });
  tryReg("gameCopilot", hk.gameCopilot, () => {
    if (!caps.allowF2) { notifyOptBlocked("Игровой ИИ-штурман"); return; }
    addBreadcrumb(`hotkey:${hk.gameCopilot}`);
    gameCopilotRuntime.triggerGameCopilot().catch(() => {});
  });

  clipboardLiveRuntime.reregisterLiveClickThroughIfOpen();
  gameCopilotRuntime.reregisterShortcutsAfterGlobalReset();

  if (tray && !tray.isDestroyed()) {
    try {
      tray.setToolTip(`Vektor AI v${app.getVersion()} · ${hk.capture || "—"} экран · ${hk.textPrimary || hk.textSecondary || "—"} текст · ${hk.agent || "—"} чат`);
    } catch (_) {}
  }
  return { ok: failed.length === 0, failed };
}

// ==================== ВСТРОЕННОЕ РАСШИРЕНИЕ И АВТО-ОБНОВЛЕНИЕ В БРАУЗЕРЕ (helpers/browser-extension.js) ====================
const {
  getInstalledExtensionDir,
  readExtMeta,
  syncBundledExtensionToLocal,
  checkChromiumEngine,
  guessUserDataDirForExe,
  detectInstalledBrowsersFull,
  processNameToBrowserId,
  dispatchBridgeCommand,
  findAnyConnectedBrowserId,
  requestBrowserBridgeRpc,
  startExtensionBridgeServer
} = createBrowserExtensionBridge({
  appDir: __dirname,
  DEFAULT_DEEPSEEK_URL,
  extPingsByBrowser,
  pendingUninstalls,
  getAppConfig: () => appConfig,
  getRouterBalanceCache: () => routerBalanceCache,
  getExtBridgeServer: () => extBridgeServer,
  setExtBridgeServer: (v) => { extBridgeServer = v; },
  setLastExtPing: (v) => { lastExtPing = v; },
  getExtReloadNonce: () => extReloadNonce,
  getExtInstallerWin: () => extInstallerWin,
  addBalanceHistoryEntry,
  friendlyModelName,
  writeErrorLog
});

// ==================== КАТАЛОГ ВСЕХ ДОСТУПНЫХ МОДЕЛЕЙ (helpers/models-catalog.js) ====================
const {
  routerModelsCache,
  formatGoogleApiError,
  inferModelModalities,
  getEnabledGoogleModelsForUi,
  probeGoogleModelsAccess,
  fetchGoogleAvailableModels,
  fetchRouterModelsCatalog
} = createModelsCatalog({
  DEFAULT_DEEPSEEK_KEY,
  DEFAULT_DEEPSEEK_MODEL,
  DEFAULT_GEMINI_MODEL,
  getAppConfig: () => appConfig,
  saveConfig,
  broadcastToAllWindows,
  getCachedOllamaModelInfo: (tag) => ollamaApiRef.getCachedOllamaModelInfo(tag),
  getResolvedOllamaNumCtx: (tag) => ollamaApiRef.getResolvedOllamaNumCtx(tag)
});

function openModelsCatalogWindow(gatewayId = "") {
  const cleanGw = gatewayId ? ruGateways.normalizeGatewayId(gatewayId) : "";
  if (modelsCatalogWin && !modelsCatalogWin.isDestroyed()) {
    bringWindowAboveEverything(modelsCatalogWin, true);
    if (cleanGw) try { modelsCatalogWin.webContents.send("models-catalog-gateway", { gatewayId: cleanGw }); } catch (_) {}
    return modelsCatalogWin;
  }
  const wa = screen.getDisplayNearestPoint(screen.getCursorScreenPoint()).workArea;
  const w = Math.min(920, wa.width - 48), h = Math.min(720, wa.height - 44);
  modelsCatalogWin = new BrowserWindow({
    x: Math.round(wa.x + (wa.width - w) / 2), y: Math.round(wa.y + (wa.height - h) / 2),
    width: w, height: h, minWidth: 600, minHeight: 460,
    title: "Vektor AI", frame: false, thickFrame: false, transparent: true, backgroundColor: "#00000000",
    resizable: true, minimizable: true, maximizable: true, fullscreenable: true,
    skipTaskbar: false,
    alwaysOnTop: true,
    hasShadow: false,
    show: false,
    icon: getAssetPath("icon.png"),
    webPreferences: {
      preload: path.join(__dirname, "preload.js"),
      contextIsolation: true,
      nodeIntegration: false
    }
  });
  modelsCatalogWin.setAlwaysOnTop(true, "screen-saver", 1);
  stripNativeWindowFrame(modelsCatalogWin);
  modelsCatalogWin.loadFile(
    path.join(__dirname, "ui", "models-catalog.html"),
    cleanGw ? { query: { gw: cleanGw } } : undefined
  );
  modelsCatalogWin.once("ready-to-show", () => {
    stripNativeWindowFrame(modelsCatalogWin);
    bringWindowAboveEverything(modelsCatalogWin, true);
  });
  modelsCatalogWin.on("closed", () => {
    modelsCatalogWin = null;
  });
  return modelsCatalogWin;
}

function openOllamaLibraryWindow() {
  if (ollamaLibraryWin && !ollamaLibraryWin.isDestroyed()) {
    bringWindowAboveEverything(ollamaLibraryWin, true);
    return ollamaLibraryWin;
  }

  const cursor = screen.getCursorScreenPoint();
  const disp = screen.getDisplayNearestPoint(cursor);
  const wa = disp.workArea;
  const w = Math.min(920, wa.width - 48);
  const h = Math.min(720, wa.height - 44);

  ollamaLibraryWin = new BrowserWindow({
    x: Math.round(wa.x + (wa.width - w) / 2),
    y: Math.round(wa.y + (wa.height - h) / 2),
    width: w,
    height: h,
    minWidth: 600,
    minHeight: 460,
    title: "Каталог моделей Ollama — Vektor AI",
    frame: false,
    thickFrame: false,
    transparent: true,
    backgroundColor: "#00000000",
    resizable: true,
    minimizable: true,
    maximizable: true,
    fullscreenable: true,
    skipTaskbar: false,
    alwaysOnTop: true,
    hasShadow: false,
    show: false,
    icon: getAssetPath("icon.png"),
    webPreferences: {
      preload: path.join(__dirname, "preload.js"),
      contextIsolation: true,
      nodeIntegration: false
    }
  });
  ollamaLibraryWin.setAlwaysOnTop(true, "screen-saver", 1);
  stripNativeWindowFrame(ollamaLibraryWin);
  ollamaLibraryWin.loadFile(path.join(__dirname, "ui", "ollama-library.html"));
  ollamaLibraryWin.once("ready-to-show", () => {
    stripNativeWindowFrame(ollamaLibraryWin);
    bringWindowAboveEverything(ollamaLibraryWin, true);
  });
  ollamaLibraryWin.on("closed", () => {
    ollamaLibraryWin = null;
  });
  return ollamaLibraryWin;
}

function getDirStatsSafe(dirPath) {
  let bytes = 0;
  let files = 0;
  const exists = Boolean(dirPath && fs.existsSync(dirPath));
  if (!exists) return { exists: false, bytes: 0, files: 0, sizeText: "не создана" };
  const walk = (d, depth) => {
    if (depth > 5) return;
    let ents;
    try { ents = fs.readdirSync(d, { withFileTypes: true }); } catch (_) { return; }
    for (const e of ents) {
      const full = path.join(d, e.name);
      if (e.isDirectory()) walk(full, depth + 1);
      else {
        files += 1;
        try { bytes += fs.statSync(full).size; } catch (_) {}
      }
    }
  };
  try {
    const st = fs.statSync(dirPath);
    if (st.isDirectory()) walk(dirPath, 0);
    else { files = 1; bytes = st.size; }
  } catch (_) {}
  return { exists: true, bytes, files, sizeText: formatBytesHuman(bytes) };
}

function getUserDataOverview() {
  const userDataDir = app.getPath("userData");
  const localBase = path.join(process.env.LOCALAPPDATA || userDataDir, "DeepSeekAssistant");
  const logsDir = getLogsDir();
  const extDir = path.join(localBase, "browser-extension");
  const chatsExportDir = getSavedChatsExportDir();
  const chatsFile = getAgentChatsFilePath();
  const balFile = path.join(localBase, "balance-history.json");

  const realExe = getRealExePath();
  const appInstallDir = app.isPackaged ? path.dirname(realExe) : app.getAppPath();
  const appDirStats = getDirStatsSafe(appInstallDir);

  const folderEntries = [
    { key: "config", label: "Настройки и API-ключи (config.json)", path: userDataDir, ...getDirStatsSafe(userDataDir) },
    { key: "local", label: "Чаты, история баланса и служебные данные", path: localBase, ...getDirStatsSafe(localBase) },
    { key: "logs", label: "Логи ошибок и лог чатов", path: logsDir, ...getDirStatsSafe(logsDir) },
    { key: "exports", label: "Сохранённые переписки для Блокнота", path: chatsExportDir, ...getDirStatsSafe(chatsExportDir) }
  ];

  // Считаем суммарный вес без двойного учёта вложенных папок (например, logs и browser-extension лежат внутри localBase)
  const sumUniqueRoots = (entries) => {
    const existing = entries
      .filter((e) => e && e.exists && e.path)
      .map((e) => ({ norm: path.resolve(e.path).toLowerCase().replace(/[\\/]+$/, ""), bytes: Number(e.bytes) || 0, files: Number(e.files) || 0 }));
    let bytes = 0;
    let files = 0;
    for (let i = 0; i < existing.length; i++) {
      const cur = existing[i];
      const isDuplicateOrNested = existing.some((other, j) => {
        if (i === j) return false;
        if (cur.norm === other.norm) return j < i;
        return cur.norm.startsWith(other.norm + path.sep);
      });
      if (!isDuplicateOrNested) {
        bytes += cur.bytes;
        files += cur.files;
      }
    }
    return { bytes, files };
  };
  const dataTotals = sumUniqueRoots(folderEntries);
  const allTotals = sumUniqueRoots([{ path: appInstallDir, ...appDirStats }, ...folderEntries]);
  const diskUsage = {
    appDir: appInstallDir,
    appBytes: appDirStats.bytes || 0,
    appText: formatBytesHuman(appDirStats.bytes || 0),
    dataBytes: dataTotals.bytes,
    dataText: formatBytesHuman(dataTotals.bytes),
    totalBytes: allTotals.bytes,
    totalFiles: allTotals.files,
    totalText: formatBytesHuman(allTotals.bytes)
  };

  const savedChats = loadSavedAgentChats();
  const chatSummaries = (savedChats.tabs || []).map((t) => ({
    title: t.title || "Чат",
    messagesCount: Array.isArray(t.displayItems) ? t.displayItems.length : (Array.isArray(t.messages) ? t.messages.length : 0),
    updatedAt: t.updatedAt || ""
  }));

  let balanceEventsCount = 0;
  try {
    if (fs.existsSync(balFile)) {
      const bj = JSON.parse(fs.readFileSync(balFile, "utf8"));
      if (bj && Array.isArray(bj.events)) balanceEventsCount = bj.events.length;
    }
  } catch (_) {}

  let exportedFiles = [];
  try {
    if (fs.existsSync(chatsExportDir)) {
      exportedFiles = fs.readdirSync(chatsExportDir).filter((f) => f.endsWith(".txt")).slice(0, 30);
    }
  } catch (_) {}

  const maskK = (k) => {
    const s = String(k || "").trim();
    if (!s) return "не задан";
    return s.length > 10 ? `${s.slice(0, 6)}••••${s.slice(-4)}` : "••••";
  };

  return {
    appVersion: app.getVersion(),
    exePath: process.env.PORTABLE_EXECUTABLE_FILE || process.execPath,
    autostartEnabled: getAutoStartEnabled(),
    diskUsage,
    folders: folderEntries,
    userData: {
      theme: appConfig.theme || "aurora",
      agentModel: appConfig.agentModel || DEFAULT_GEMINI_MODEL,
      pcAgentEnabled: appConfig.pcAgentEnabled !== false,
      localScriptsEnabled: appConfig.localScriptsEnabled !== false,
      routerKeyMasked: maskK(appConfig.deepseekApiKey),
      googleKeyMasked: maskK(appConfig.geminiApiKey),
      customProviders: (appConfig.customProviders || []).map((c) => ({ name: c.name, model: c.model, apiUrl: c.apiUrl })),
      savedKeyBackupsCount: (appConfig.savedKeyBackups || []).length,
      savedChatsCount: chatSummaries.length,
      savedChats: chatSummaries,
      balanceEventsCount,
      lastBalance: routerBalanceCache.value,
      exportedFilesCount: exportedFiles.length,
      exportedFiles
    }
  };
}

async function uninstallApplication(mode = "wipe") {
  try {
    const userDataDir = app.getPath("userData");
    const localBase = path.join(process.env.LOCALAPPDATA || userDataDir, "DeepSeekAssistant");
    const chatsExportDir = getSavedChatsExportDir();
    let archivePath = "";

    // 1. Если выбран режим «Сохранить данные в архив на Рабочем столе и удалить»
    if (mode === "archive") {
      const desktopDir = app.getPath("desktop");
      const ts = formatLogTimestamp(new Date());
      const tmpStage = path.join(os.tmpdir(), `deepseek-backup-${Date.now()}`);
      fs.mkdirSync(tmpStage, { recursive: true });
      const copyIfExists = (src, dstName) => {
        if (!src || !fs.existsSync(src)) return;
        const dst = path.join(tmpStage, dstName);
        const st = fs.statSync(src);
        if (st.isDirectory()) fs.cpSync(src, dst, { recursive: true });
        else fs.copyFileSync(src, dst);
      };
      copyIfExists(path.join(userDataDir, "config.json"), "config.json");
      copyIfExists(path.join(localBase, "agent-chats.json"), "agent-chats.json");
      copyIfExists(path.join(localBase, "balance-history.json"), "balance-history.json");
      copyIfExists(chatsExportDir, "DeepSeek-Chats");
      fs.writeFileSync(
        path.join(tmpStage, "README-backup.txt"),
        `\uFEFFРезервная копия данных Vektor AI (${new Date().toLocaleString("ru-RU")})\r\n\r\nСодержимое:\r\n- agent-chats.json — сохранённые чаты F8\r\n- DeepSeek-Chats/ — переписки, сохранённые для Блокнота\r\n- balance-history.json — история трат и пополнений\r\n- config.json — настройки и API-ключи\r\n`,
        "utf8"
      );
      archivePath = path.join(desktopDir, `Vektor-AI-Backup-${ts.datePart}_${ts.timePart}.zip`);
      await new Promise((resolve, reject) => {
        execFile(
          "powershell.exe",
          ["-NoProfile", "-Command", `Compress-Archive -Path '${tmpStage.replace(/'/g, "''")}\\*' -DestinationPath '${archivePath.replace(/'/g, "''")}' -Force`],
          { windowsHide: true, timeout: 45000 },
          (err) => (err ? reject(err) : resolve())
        );
      });
      try { fs.rmSync(tmpStage, { recursive: true, force: true }); } catch (_) {}
    }

    // 2. Убираем автозапуск из реестра Windows
    try { setAutoStartEnabled(false); } catch (_) {}

    // 3. Останавливаем вспомогательные процессы
    try { if (audioMonitorProc) audioMonitorProc.kill(); } catch (_) {}

    // 4. Планируем чистое удаление (для установленной NSIS-версии запускаем штатный деинсталлятор /S, затем чистим данные)
    const exeToRemove = process.env.PORTABLE_EXECUTABLE_FILE || (app.isPackaged ? process.execPath : "");
    const appDirPath = app.isPackaged ? path.dirname(process.execPath) : "";
    const nsisUninstaller = appDirPath
      ? (fs.existsSync(path.join(appDirPath, "Uninstall Vektor AI.exe"))
          ? path.join(appDirPath, "Uninstall Vektor AI.exe")
          : path.join(appDirPath, "Uninstall DeepSeek Assistant.exe"))
      : "";
    const hasNsisUninstaller = Boolean(nsisUninstaller && fs.existsSync(nsisUninstaller));
    const targets = [userDataDir, localBase];
    if (mode === "wipe") targets.push(chatsExportDir);
    if (!hasNsisUninstaller && exeToRemove && !/electron\.exe$/i.test(exeToRemove)) targets.push(exeToRemove);

    const psLines = ["Start-Sleep -Milliseconds 1400"];
    if (hasNsisUninstaller) {
      psLines.push(`Start-Process -FilePath '${nsisUninstaller.replace(/'/g, "''")}' -ArgumentList '/S' -Wait`);
    }
    for (const p of targets) {
      psLines.push(`Remove-Item -LiteralPath '${String(p).replace(/'/g, "''")}' -Recurse -Force -ErrorAction SilentlyContinue`);
    }
    const child = spawn(
      "powershell.exe",
      ["-NoProfile", "-WindowStyle", "Hidden", "-Command", psLines.join("; ")],
      { detached: true, stdio: "ignore", windowsHide: true }
    );
    child.unref();

    setTimeout(() => {
      isQuitting = true;
      app.quit();
    }, 350);

    return { ok: true, archivePath };
  } catch (err) {
    return { ok: false, error: (err && err.message) || "Не удалось удалить программу" };
  }
}

function openSettingsWindow(initialTab = "general") {
  if (settingsWin && !settingsWin.isDestroyed()) {
    bringWindowAboveEverything(settingsWin, true);
    try { settingsWin.webContents.send("settings-switch-tab", initialTab); } catch (_) {}
    return settingsWin;
  }

  const cursor = screen.getCursorScreenPoint();
  const disp = screen.getDisplayNearestPoint(cursor);
  const wa = disp.workArea;
  const w = Math.min(820, wa.width - 40);
  const h = Math.min(680, wa.height - 36);

  settingsWin = new BrowserWindow({
    x: Math.round(wa.x + (wa.width - w) / 2),
    y: Math.round(wa.y + (wa.height - h) / 2),
    width: w,
    height: h,
    minWidth: 660,
    minHeight: 480,
    title: "Vektor AI",
    frame: false,
    thickFrame: false,
    transparent: true,
    backgroundColor: "#00000000",
    resizable: false,
    maximizable: false,
    fullscreenable: false,
    alwaysOnTop: true,
    hasShadow: false,
    show: false,
    icon: getAssetPath("icon.png"),
    webPreferences: {
      preload: path.join(__dirname, "preload.js"),
      contextIsolation: true,
      nodeIntegration: false
    }
  });
  settingsWin.setAlwaysOnTop(true, "screen-saver", 1);
  stripNativeWindowFrame(settingsWin);
  settingsWin.loadFile(path.join(__dirname, "ui", "settings.html"));
  settingsWin.webContents.once("did-finish-load", () => {
    if (settingsWin && !settingsWin.isDestroyed()) {
      settingsWin.webContents.send("settings-switch-tab", initialTab);
    }
  });
  settingsWin.once("ready-to-show", () => {
    stripNativeWindowFrame(settingsWin);
    bringWindowAboveEverything(settingsWin, true);
  });
  settingsWin.on("closed", () => {
    settingsWin = null;
    if (hotkeysPausedForCapture) {
      hotkeysPausedForCapture = false;
      registerAllGlobalShortcuts();
    }
  });
  return settingsWin;
}

function openOnboardingWindow(initialTab = "router") {
  if (onboardingWin && !onboardingWin.isDestroyed()) {
    bringWindowAboveEverything(onboardingWin, true);
    try { onboardingWin.webContents.send("onboarding-switch-tab", initialTab); } catch (_) {}
    return onboardingWin;
  }

  const cursor = screen.getCursorScreenPoint();
  const disp = screen.getDisplayNearestPoint(cursor);
  const wa = disp.workArea;
  const w = Math.min(620, wa.width - 40);
  const h = Math.min(640, wa.height - 36);

  onboardingWin = new BrowserWindow({
    x: Math.round(wa.x + (wa.width - w) / 2),
    y: Math.round(wa.y + (wa.height - h) / 2),
    width: w,
    height: h,
    minWidth: 460,
    minHeight: 420,
    title: "Vektor AI",
    frame: false,
    thickFrame: false,
    transparent: true,
    backgroundColor: "#00000000",
    resizable: false,
    minimizable: true,
    maximizable: false,
    fullscreenable: false,
    skipTaskbar: false,
    alwaysOnTop: true,
    hasShadow: false,
    show: false,
    icon: getAssetPath("icon.png"),
    webPreferences: {
      preload: path.join(__dirname, "preload.js"),
      contextIsolation: true,
      nodeIntegration: false
    }
  });
  onboardingWin.setAlwaysOnTop(true, "screen-saver", 1);
  stripNativeWindowFrame(onboardingWin);
  onboardingWin.loadFile(path.join(__dirname, "ui", "onboarding.html"));
  onboardingWin.webContents.once("did-finish-load", () => {
    if (onboardingWin && !onboardingWin.isDestroyed() && initialTab) {
      try { onboardingWin.webContents.send("onboarding-switch-tab", initialTab); } catch (_) {}
    }
  });
  onboardingWin.once("ready-to-show", () => {
    stripNativeWindowFrame(onboardingWin);
    bringWindowAboveEverything(onboardingWin, true);
  });
  onboardingWin.on("closed", () => {
    onboardingWin = null;
  });
  return onboardingWin;
}

function openBalanceHistoryWindow() {
  loadBalanceHistory();
  fetchRouterBalance(true);
  if (balanceHistoryWin && !balanceHistoryWin.isDestroyed()) {
    bringWindowAboveEverything(balanceHistoryWin, true);
    return balanceHistoryWin;
  }

  const cursor = screen.getCursorScreenPoint();
  const disp = screen.getDisplayNearestPoint(cursor);
  const wa = disp.workArea;
  const w = 500;
  const h = Math.min(560, wa.height - 40);

  balanceHistoryWin = new BrowserWindow({
    x: Math.round(wa.x + (wa.width - w) / 2),
    y: Math.round(wa.y + (wa.height - h) / 2),
    width: w,
    height: h,
    minWidth: 420,
    minHeight: 400,
    title: "Vektor AI",
    frame: false,
    thickFrame: false,
    transparent: true,
    backgroundColor: "#00000000",
    resizable: false,
    maximizable: false,
    fullscreenable: false,
    skipTaskbar: false,
    alwaysOnTop: true,
    hasShadow: false,
    show: false,
    icon: getAssetPath("icon.png"),
    webPreferences: {
      preload: path.join(__dirname, "preload.js"),
      contextIsolation: true,
      nodeIntegration: false
    }
  });
  balanceHistoryWin.setAlwaysOnTop(true, "screen-saver", 1);
  stripNativeWindowFrame(balanceHistoryWin);
  balanceHistoryWin.loadFile(path.join(__dirname, "ui", "balance-history.html"));
  balanceHistoryWin.once("ready-to-show", () => {
    stripNativeWindowFrame(balanceHistoryWin);
    bringWindowAboveEverything(balanceHistoryWin, true);
  });
  balanceHistoryWin.on("closed", () => {
    balanceHistoryWin = null;
  });
  return balanceHistoryWin;
}

function openExtensionInstallerWindow() {
  syncBundledExtensionToLocal(false);
  if (extInstallerWin && !extInstallerWin.isDestroyed()) {
    bringWindowAboveEverything(extInstallerWin, true);
    return extInstallerWin;
  }

  const cursor = screen.getCursorScreenPoint();
  const disp = screen.getDisplayNearestPoint(cursor);
  const wa = disp.workArea;
  const w = 580;
  const h = Math.min(580, wa.height - 40);

  extInstallerWin = new BrowserWindow({
    x: Math.round(wa.x + (wa.width - w) / 2),
    y: Math.round(wa.y + (wa.height - h) / 2),
    width: w,
    height: h,
    minWidth: 460,
    minHeight: 380,
    title: "Vektor AI",
    frame: false,
    thickFrame: false,
    transparent: true,
    backgroundColor: "#00000000",
    resizable: false,
    maximizable: false,
    fullscreenable: false,
    skipTaskbar: false,
    alwaysOnTop: true,
    hasShadow: false,
    show: false,
    icon: getAssetPath("icon.png"),
    webPreferences: {
      preload: path.join(__dirname, "preload.js"),
      contextIsolation: true,
      nodeIntegration: false
    }
  });
  extInstallerWin.setAlwaysOnTop(true, "screen-saver", 1);
  stripNativeWindowFrame(extInstallerWin);
  extInstallerWin.loadFile(path.join(__dirname, "ui", "extension-installer.html"));
  extInstallerWin.once("ready-to-show", () => {
    stripNativeWindowFrame(extInstallerWin);
    bringWindowAboveEverything(extInstallerWin, true);
  });
  extInstallerWin.on("closed", () => {
    extInstallerWin = null;
  });
  return extInstallerWin;
}

// ==================== ПОВТОРНЫЙ ЗАПУСК И ЧИСТЫЙ ПЕРЕЗАПУСК ====================
function closeAlreadyRunningPrompt() {
  if (alreadyRunningWin && !alreadyRunningWin.isDestroyed()) {
    alreadyRunningWin.close();
  }
  alreadyRunningWin = null;
}

function openAlreadyRunningPrompt(additionalData) {
  ensureTray();
  const candExe =
    (additionalData && additionalData.portableExe && fs.existsSync(additionalData.portableExe)
      ? additionalData.portableExe
      : "") ||
    (process.env.PORTABLE_EXECUTABLE_FILE && fs.existsSync(process.env.PORTABLE_EXECUTABLE_FILE)
      ? process.env.PORTABLE_EXECUTABLE_FILE
      : "") ||
    process.execPath;
  pendingRestartExe = candExe;

  if (alreadyRunningWin && !alreadyRunningWin.isDestroyed()) {
    bringWindowAboveEverything(alreadyRunningWin, true);
    return alreadyRunningWin;
  }

  const cursor = screen.getCursorScreenPoint();
  const disp = screen.getDisplayNearestPoint(cursor);
  const wa = disp.workArea;
  const w = 474;
  const h = 216;

  alreadyRunningWin = new BrowserWindow({
    x: Math.round(wa.x + (wa.width - w) / 2),
    y: Math.round(wa.y + (wa.height - h) / 2),
    width: w,
    height: h,
    title: "Vektor AI",
    frame: false,
    thickFrame: false,
    transparent: true,
    backgroundColor: "#00000000",
    resizable: false,
    maximizable: false,
    fullscreenable: false,
    skipTaskbar: false,
    alwaysOnTop: true,
    hasShadow: false,
    show: false,
    icon: getAssetPath("icon.png"),
    webPreferences: {
      preload: path.join(__dirname, "preload.js"),
      contextIsolation: true,
      nodeIntegration: false
    }
  });
  alreadyRunningWin.setAlwaysOnTop(true, "screen-saver", 1);
  stripNativeWindowFrame(alreadyRunningWin);
  alreadyRunningWin.loadFile(path.join(__dirname, "ui", "already-running.html"));
  alreadyRunningWin.webContents.once("did-finish-load", () => {
    if (alreadyRunningWin && !alreadyRunningWin.isDestroyed()) {
      alreadyRunningWin.webContents.send("init-payload", { version: app.getVersion() });
      bringWindowAboveEverything(alreadyRunningWin, true);
    }
  });
  alreadyRunningWin.on("closed", () => {
    alreadyRunningWin = null;
  });
  return alreadyRunningWin;
}

function restartApplication(targetExeOverride = "") {
  const targetExe =
    (targetExeOverride && fs.existsSync(targetExeOverride) ? targetExeOverride : "") ||
    (process.env.PORTABLE_EXECUTABLE_FILE && fs.existsSync(process.env.PORTABLE_EXECUTABLE_FILE)
      ? process.env.PORTABLE_EXECUTABLE_FILE
      : "") ||
    process.execPath;

  isQuitting = true;
  try { flushPendingDiskWritesSync(); } catch (_) {}
  try { globalShortcut.unregisterAll(); } catch (_) {}
  try { stopSystemAudioMonitor(); } catch (_) {}
  if (extBridgeServer) {
    try { extBridgeServer.close(); } catch (_) {}
    extBridgeServer = null;
  }
  if (tray && !tray.isDestroyed()) {
    try { tray.destroy(); } catch (_) {}
    tray = null;
  }
  try { app.releaseSingleInstanceLock(); } catch (_) {}

  try {
    if (app.isPackaged && targetExe && isAppRunningAsAdmin && appConfig.agentPermissionMode !== "turbo") {
      // В режиме «Спрашивать» перезапускаем через explorer.exe, чтобы сбросить права Администратора
      // (иначе Windows UIPI продолжает блокировать Drag-and-Drop из Проводника в окно Vektor AI)
      spawn("explorer.exe", [targetExe], { detached: true, stdio: "ignore" }).unref();
    } else if (app.isPackaged && targetExe) {
      app.relaunch({ execPath: targetExe, args: [] });
    } else {
      app.relaunch();
    }
  } catch (_) {
    try { app.relaunch(); } catch (__) {}
  }

  setTimeout(() => {
    app.exit(0);
  }, 80);
}

// ==================== ЗАПУСК ПРИЛОЖЕНИЯ ====================
// Оптимизация для слабых ПК: не замедляем предзагруженные/свёрнутые окна Chromium
app.commandLine.appendSwitch("disable-renderer-backgrounding");

// Если ранее был включён безопасный графический режим (или был сбой GPU-драйвера Intel HD) — отключаем аппаратное ускорение ДО app.whenReady()
let gpuSafeModeBootActive = false;
try {
  const earlyCfgPath = path.join(app.getPath("userData"), "config.json");
  if (fs.existsSync(earlyCfgPath)) {
    const earlyCfg = JSON.parse(fs.readFileSync(earlyCfgPath, "utf8"));
    if (earlyCfg && earlyCfg.disableHardwareAcceleration === true) {
      app.disableHardwareAcceleration();
      gpuSafeModeBootActive = true;
    }
  }
} catch (_) {}

// Единое русское контекстное меню (ПКМ -> Вставить / Копировать / Вырезать) для всех полей ввода и выделенного текста
app.on("web-contents-created", (_ev, wc) => {
  wc.on("context-menu", (_e, params) => {
    try {
      const items = [];
      if (params.isEditable) {
        items.push({ label: "📋 Вставить", role: "paste", enabled: Boolean(params.editFlags && params.editFlags.canPaste) });
        items.push({ type: "separator" });
        items.push({ label: "✂ Вырезать", role: "cut", enabled: Boolean(params.editFlags && params.editFlags.canCut) });
        items.push({ label: "📄 Копировать", role: "copy", enabled: Boolean(params.editFlags && params.editFlags.canCopy) });
        items.push({ label: "☑ Выделить всё", role: "selectAll", enabled: Boolean(params.editFlags && params.editFlags.canSelectAll) });
      } else if (params.selectionText && params.selectionText.trim()) {
        items.push({ label: "📄 Копировать", role: "copy" });
      }
      if (!items.length) return;
      const win = BrowserWindow.fromWebContents(wc);
      const menu = Menu.buildFromTemplate(items);
      menu.popup({ window: win || undefined });
    } catch (_) {}
  });
});

let autoSafeModeNotified = false;
let rendererCrashCount = 0;

function enableGpuSafeModeAndNotify(reasonText) {
  try {
    if (!appConfig.disableHardwareAcceleration) {
      appConfig.disableHardwareAcceleration = true;
      saveConfig();
    }
    if (!autoSafeModeNotified && tray && typeof tray.displayBalloon === "function") {
      autoSafeModeNotified = true;
      tray.displayBalloon({
        iconType: "warning",
        title: "Vektor AI — защита от вылетов GPU",
        content: `${reasonText}. Включён безопасный графический режим — перезапустите программу (ПКМ по трею → Перезапустить).`
      });
    }
  } catch (_) {}
}

function isExternalProcessTermination(details) {
  if (!details) return false;
  const reason = String(details.reason || "");
  if (reason === "clean-exit" || reason === "killed") return true;
  const code = Number(details.exitCode);
  // -1 (taskkill /F при обновлении установщиком), 0x40010004 (завершение при выключении Windows), 0xC000013A
  return code === -1 || code === 1073807364 || code === -1073741510;
}

app.on("render-process-gone", (_ev, wc, details) => {
  if (!isQuitting && details && details.reason && !isExternalProcessTermination(details)) {
    rendererCrashCount += 1;
    writeErrorLog({
      source: "desktop",
      context: "render-process-gone",
      message: `Renderer crashed: ${details.reason} (exitCode=${details.exitCode})`,
      extra: { ...details, gpuSafeModeBootActive }
    });
    // exitCode -2147483645 (0x80000003) — классический сбой GPU/VRAM на старых встроенных видеокартах Intel HD
    if (!gpuSafeModeBootActive && (details.exitCode === -2147483645 || rendererCrashCount >= 2)) {
      enableGpuSafeModeAndNotify("Сбой графического рендера");
    }
  }
  // Аккуратно уничтожаем окно с упавшим/убитым рендерером (включая trayMenuWin), чтобы оно не оставалось невидимым зомби
  if (!isQuitting && details && details.reason && details.reason !== "clean-exit") {
    try {
      const deadWin = wc ? BrowserWindow.fromWebContents(wc) : null;
      if (deadWin && !deadWin.isDestroyed()) {
        const meta = cardMeta.get(deadWin.id);
        if (meta) meta.destroyed = true;
        if (deadWin === trayMenuWin) {
          trayMenuWin = null;
          trayMenuReady = false;
          trayMenuPendingReveal = null;
        }
        deadWin.destroy();
      }
    } catch (_) {}
  }
});

let gpuCrashTimestamps = [];
app.on("child-process-gone", (_ev, details) => {
  if (!isQuitting && details && details.reason && !isExternalProcessTermination(details)) {
    writeErrorLog({
      source: "desktop",
      context: "child-process-gone",
      message: `Child process gone: ${details.type || "?"} (${details.reason})`,
      extra: { ...details, gpuSafeModeBootActive }
    });
    // Авто-включение безопасного графического режима ТОЛЬКО при повторяющихся реальных крашах GPU
    // (на слабых ПК >= 2 раза за 5 мин, на остальных >= 3 раза за 2 мин — никогда от 1 случайного сбоя драйвера/VRAM!)
    if (!gpuSafeModeBootActive && String(details.type || "").toUpperCase() === "GPU" && String(details.reason || "").toLowerCase() === "crashed") {
      const now = Date.now();
      const totalRamGb = os.totalmem() / (1024 ** 3);
      const isWeakSys = totalRamGb <= 8.5 || (os.cpus() || []).length < 8;
      const winMs = isWeakSys ? 5 * 60 * 1000 : 2 * 60 * 1000;
      const threshold = isWeakSys ? 2 : 3;
      gpuCrashTimestamps = gpuCrashTimestamps.filter((t) => now - t < winMs);
      gpuCrashTimestamps.push(now);
      if (gpuCrashTimestamps.length >= threshold) {
        enableGpuSafeModeAndNotify("Повторяющийся сбой GPU-процесса видеодрайвера");
      }
    }
  }
});

app.on("second-instance", (_ev, _argv, _cwd, additionalData) => {
  openAlreadyRunningPrompt(additionalData);
});

app.whenReady().then(() => {
  if (process.platform === "win32") {
    try { app.setAppUserModelId("Vektor AI"); } catch (_) {}
  }
  loadConfig();
  setTimeout(() => { try { probeOfficeAssociationAsync(); } catch (_) {} }, 1800);
  // Разрешаем доступ к микрофону для локальных окон приложения (голосовой ввод в F8)
  try {
    session.defaultSession.setPermissionRequestHandler((_wc, permission, callback) => {
      if (permission === "media" || permission === "microphone") return callback(true);
      callback(false);
    });
  } catch (_) {}
  if (app.isPackaged) {
    // Зачищаем старые/дублирующие записи автозапуска (например, от прошлой portable-версии)
    cleanupLegacyAutostartEntries(getRealExePath());
    // По умолчанию включаем автозапуск с Windows (если пользователь сам его явно не отключил в настройках)
    if (appConfig.autostartEnabled !== false) {
      setAutoStartEnabled(true);
    }
    // Если установщик остался на рабочем столе после перехода с portable v2.5.x — прячем его в «Загрузки»
    handlePostInstallSetupMove();
  } else if (appConfig.autostartEnabled === true) {
    setAutoStartEnabled(true);
  }
  setupIpc();
  buildTray();
  if (appConfig.ambient && appConfig.ambient.enabled) {
    createAmbientEngineWindow();
    if (appConfig.ambient.showWidget !== false) {
      createDockWindow();
    }
  }
  fetchRouterBalance(true);

  // Тихая очистка устаревшей папки browser-extension от прошлых версий v3.x (чтобы не дублировались меню)
  try {
    const legacyExtDir = path.join(process.env.LOCALAPPDATA || app.getPath("userData"), "DeepSeekAssistant", "browser-extension");
    if (fs.existsSync(legacyExtDir)) {
      fs.rmSync(legacyExtDir, { recursive: true, force: true });
    }
  } catch (_) {}

  // Регистрируем глобальные горячие клавиши на всю систему Windows
  addBreadcrumb("app:ready", `v${app.getVersion()}`);
  registerAllGlobalShortcuts();
  if (!process.argv.includes("--smoke-test") && appConfig.browserAutoSelectMenu !== false && getEffectiveFeatureCaps().allowBrowserAutoSelect) {
    setTimeout(() => startBrowserSelectWatcher(), 1200);
  }
  if (!process.argv.includes("--smoke-test") && !getEffectiveFeatureCaps().ultra) {
    setTimeout(() => clipboardLiveRuntime.startClipboardHistoryWatcher(), 1800);
  }
  if (!process.argv.includes("--smoke-test")) {
    setTimeout(() => {
      try { automationsRuntime.getAutomationsEngine().start(); } catch (_) {}
    }, 2400);
  }

  // Пауза фоновой активности и освобождение warmCaptureWin при сне / блокировке экрана Windows
  if (!process.argv.includes("--smoke-test") && powerMonitor) {
    const onPowerPause = () => {
      isSystemSuspendedOrLocked = true;
      clipboardLiveRuntime.onPowerPause();
      automationsRuntime.onPowerPause();
      destroyWarmCaptureWindow();
    };
    const onPowerResume = () => {
      isSystemSuspendedOrLocked = false;
      clipboardLiveRuntime.onPowerResume();
      automationsRuntime.onPowerResume();
    };
    try {
      powerMonitor.on("suspend", onPowerPause);
      powerMonitor.on("lock-screen", onPowerPause);
      powerMonitor.on("resume", onPowerResume);
      powerMonitor.on("unlock-screen", onPowerResume);
    } catch (_) {}
  }

  // Тихий прогрев окна F8 в фоне через 2.2с после старта (или сразу открываем F8 после UAC-перезапуска в Турбо)
  if (!process.argv.includes("--smoke-test")) {
    setTimeout(() => { rotateLogsDirAsync(40).catch(() => {}); }, 9000);

    if (process.argv.includes("--open-f8")) {
      setTimeout(() => {
        try { openAgentWindow(false); } catch (_) {}
      }, 650);
    } else {
      setTimeout(() => {
        try {
          if (!agentWin || agentWin.isDestroyed()) openAgentWindow(true);
        } catch (_) {}
      }, 2200);
    }

    // Авто-проверка обновлений из GitHub Releases (12с после старта + каждые 15 минут)
    setTimeout(() => { if (!isSystemSuspendedOrLocked) checkForAppUpdates({ manual: false }); }, 12000);
    setInterval(() => { if (!isSystemSuspendedOrLocked) checkForAppUpdates({ manual: false }); }, 15 * 60 * 1000);

    if (IS_DEV_LOG_RECEIVER) {
      // В сборке разработчика: авто-приём новых логов от тестера + мониторинг версий, сообщений и цен RouterAI
      setTimeout(() => { if (!isSystemSuspendedOrLocked) pullTesterLogsToDesktop(false); }, 5000);
      setInterval(() => { if (!isSystemSuspendedOrLocked) pullTesterLogsToDesktop(false); }, 90 * 1000);
      setTimeout(() => { if (!isSystemSuspendedOrLocked) checkRouterAiPrices({ manual: false }); }, 7000);
      setInterval(() => { if (!isSystemSuspendedOrLocked) checkRouterAiPrices({ manual: false }); }, 30 * 60 * 1000);
      setTimeout(() => { if (!isSystemSuspendedOrLocked) fetchAllTestersOverview(false); }, 9000);
      setInterval(() => { if (!isSystemSuspendedOrLocked) fetchAllTestersOverview(false); }, 45 * 1000);
    } else {
      // В сборке тестера: догружаем неотправленные оффлайн-логи, отправляем статус версии и проверяем ответы разработчика
      setTimeout(() => { if (!isSystemSuspendedOrLocked) flushPendingRemoteLogs(); }, 6000);
      setInterval(() => { if (!isSystemSuspendedOrLocked) flushPendingRemoteLogs(); }, 3 * 60 * 1000);
      setTimeout(() => { if (!isSystemSuspendedOrLocked) pushTesterHeartbeat(false, { resetRetry: true }); }, 8000);
      setInterval(() => { if (!isSystemSuspendedOrLocked) pushTesterHeartbeat(false, { resetRetry: true }); }, 10 * 60 * 1000);
      setTimeout(() => { if (!isSystemSuspendedOrLocked) pollDevChatForTester(); }, 15000);
      setInterval(() => { if (!isSystemSuspendedOrLocked) pollDevChatForTester(); }, 45 * 1000);
    }
  }

  // Если запущены из тихого хотфикса — через 10с стабильной работы снимаем маркер booting.json (подтверждаем успешный старт)
  if (global.__VEKTOR_HOTFIX_BOOT_GUARD) {
    setTimeout(() => {
      try {
        if (fs.existsSync(global.__VEKTOR_HOTFIX_BOOT_GUARD)) {
          fs.unlinkSync(global.__VEKTOR_HOTFIX_BOOT_GUARD);
        }
      } catch (_) {}
    }, 10000);
  }

  const curAppVer = app.getVersion();
  const prevSeenVer = appConfig.justUpdatedFrom || appConfig.lastSeenVersion || "";
  const isSilentHotfixTransition = Boolean(
    global.__VEKTOR_HOTFIX_VERSION &&
    global.__VEKTOR_HOTFIX_VERSION === curAppVer &&
    prevSeenVer &&
    prevSeenVer !== curAppVer &&
    sameMajorMinor(prevSeenVer, curAppVer) &&
    !appConfig.justUpdatedFrom
  );
  const wasUpdated = Boolean(
    !isSilentHotfixTransition &&
    appConfig.onboardingSeen &&
    (appConfig.justUpdatedFrom || (appConfig.lastSeenVersion && appConfig.lastSeenVersion !== curAppVer) || !appConfig.lastSeenVersion)
  );
  if (!process.argv.includes("--smoke-test")) {
    if (wasUpdated || !appConfig.versionUpdatedAt) {
      appConfig.versionUpdatedAt = new Date().toISOString();
      if (prevSeenVer && prevSeenVer !== curAppVer) appConfig.versionUpdatedFrom = prevSeenVer;
    }
    if (appConfig.lastSeenVersion !== curAppVer || appConfig.justUpdatedFrom) {
      appConfig.lastSeenVersion = curAppVer;
      appConfig.justUpdatedFrom = "";
      saveConfig();
    }
  }

  if (!process.argv.includes("--smoke-test") && tray && typeof tray.displayBalloon === "function") {
    try {
      tray.displayBalloon({
        iconType: "info",
        title: wasUpdated ? `✨ Обновлено до v${curAppVer}` : `Vektor AI v${curAppVer}`,
        content: wasUpdated
          ? "Новая версия запущена! Посмотрите, что нового — все ключи и чаты сохранены."
          : "Запущен в трее (проверьте значок ^) · F2 экран · F8 чат · Alt+Q текст"
      });
    } catch (_) {}
  }

  if (!process.argv.includes("--smoke-test")) {
    if (!appConfig.onboardingSeen) {
      setTimeout(() => openOnboardingWindow("tour"), 450);
    } else if (wasUpdated) {
      setTimeout(() => openOnboardingWindow("changelog"), 500);
    } else if (appConfig.showOnboardingOnStart) {
      setTimeout(() => openOnboardingWindow("tour"), 450);
    }
  }

  if (process.argv.includes("--smoke-test")) {
    console.log("SMOKE_TEST_OK");
    setTimeout(() => {
      isQuitting = true;
      app.quit();
    }, 1200);
  }
});

app.on("window-all-closed", (ev) => {
  if (!isQuitting) ev.preventDefault();
});

app.on("before-quit", () => {
  automationsRuntime.onBeforeQuit();
  gameCopilotRuntime.onBeforeQuit();
});

app.on("will-quit", () => {
  automationsRuntime.onWillQuit();
  try { setAgentProGlobalEsc(false); } catch (_) {}
  try { clipboardLiveRuntime.flushLiveAiBalanceHistory("выход"); } catch (_) {}
  gameCopilotRuntime.onWillQuit();
  try { clipboardLiveRuntime.unregisterLiveClickThroughShortcut(); } catch (_) {}
  try { clipboardLiveRuntime.stopLiveOcrWorker(); } catch (_) {}

  try { clipboardLiveRuntime.stopClipboardHistoryWatcher(); } catch (_) {}
  try { destroyWarmCaptureWindow(); } catch (_) {}
  try { if (typeof global.__vektorCancelAllTts === "function") global.__vektorCancelAllTts(); } catch (_) {}
  flushPendingDiskWritesSync();
  globalShortcut.unregisterAll();
  stopSystemAudioMonitor();
  stopBrowserSelectWatcher();
  if (extBridgeServer) {
    try { extBridgeServer.close(); } catch (_) {}
    extBridgeServer = null;
  }
});
