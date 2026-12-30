"use strict";

// helpers/game-copilot.js — Универсальный визуальный мини-агент «ИИ-штурман» (без Alt+Tab)
// Единый визуальный цикл (1–4 шага, параллельные tool_calls) вместо жёсткого ветвления по играм/регуляркам:
//  - Мгновенный 1-шаговый путь для обычных вопросов/советов/объяснений (живой стрим текста + TTS)
//  - 4 универсальных «инструмента-глаза» (0 внешних npm-зависимостей):
//      1) inspect_regions      — lossless PNG приближение 1..4 произвольных областей (+ авто-осветление теней)
//      2) compare_regions      — локальное попиксельное сравнение любых 2 областей (0 ₽, авто-выравнивание + контакт-лист PNG)
//      3) search_screen_text   — мгновенный поиск по WinRT OCR индексу экрана (0 ₽, вкл. фильтр по области)
//      4) inspect_ui_elements  — точные координаты элементов Windows UI Automation (0 ₽)
//  - Единый честный выход respond() с одновременной подсветкой всех запрошенных целей (0..8) или уточняющим вопросом.

const DEFAULT_ROUTER_URL = "https://routerai.ru/api/v1/chat/completions";
const DEFAULT_GAME_COPILOT_MODEL = "google/gemini-3.8-flash";
const FALLBACK_GAME_COPILOT_MODELS = [
  "google/gemini-3-flash-preview",
  "google/gemini-3.1-pro-preview"
];
const FALLBACK_STT_MODEL = "openai/gpt-4o-mini-transcribe";
const STT_TRANSCRIPTION_MODELS = [
  "openai/gpt-4o-mini-transcribe",
  "mistralai/voxtral-mini-transcribe-3-1"
];
const STT_CHAT_FALLBACK_MODEL = "google/gemini-3.1-flash-lite-preview";

const DEFAULT_COPILOT_SNIPER_MODEL = "google/gemini-3.8-flash";
const FALLBACK_COPILOT_SNIPER_MODEL = "google/gemini-3-flash-preview";
const DEFAULT_COPILOT_SNIPER_SETTING = "auto";
const VALID_SNIPER_MODELS = [
  "auto",
  "google/gemini-3.8-flash",
  "google/gemini-3-flash-preview",
  "google/gemini-3.1-pro-preview",
  "qwen/qwen3-vl-235b-a22b-instruct",
  "qwen/qwen3-vl-30b-a3b-instruct"
];

const VALID_OUTPUT_MODES = ["card_and_voice", "voice_only", "card_only"];
const VALID_AUTO_HIDE_SECS = [5, 10, 15];
const DEFAULT_AUTO_HIDE_SEC = 10;
const LEGACY_AUTO_HIDE_MAP = { 8: 5, 14: 10, 25: 15 };
const VALID_POSITIONS = ["top-left", "top-center", "top-right", "bottom-left", "bottom-center", "bottom-right"];
const DEFAULT_POSITION = "bottom-center";
const MIN_FONT_SIZE = 14;
const MAX_FONT_SIZE = 28;
const DEFAULT_FONT_SIZE = 18;
const VALID_VOICES = [
  "default",
  "edge:ru-RU-DmitryNeural",
  "edge:ru-RU-SvetlanaNeural",
  "edge:en-US-BrianMultilingualNeural",
  "edge:en-US-EmmaMultilingualNeural",
  "edge:en-US-AndrewMultilingualNeural",
  "edge:en-US-AvaMultilingualNeural",
  "routerai",
  "windows"
];
const DEFAULT_VOICE = "default";
const VALID_TYPING_SPEEDS = ["normal", "fast"];
const DEFAULT_TYPING_SPEED = "normal";
const VALID_MARKER_COLORS = ["cyan", "violet", "emerald", "amber"];
const DEFAULT_MARKER_COLOR = "cyan";
const MARKER_COLOR_PALETTES = {
  cyan: { from: "#00F0FF", to: "#38BDF8" },
  violet: { from: "#C084FC", to: "#EC4899" },
  emerald: { from: "#34D399", to: "#22D3EE" },
  amber: { from: "#FBBF24", to: "#F97316" }
};
const VALID_INPUT_MODES = ["auto", "voice", "text"];
const DEFAULT_INPUT_MODE = "auto";
const SESSION_MAX_PAIRS = 3;
const SESSION_IDLE_TTL_MS = 15 * 60 * 1000;
const DEFAULT_AGENT_MAX_STEPS = 4;
const DEFAULT_AGENT_TIMEOUT_MS = 36000;
const DEFAULT_AGENT_MAX_COST_RUB = 1.2;

// ==================== НАСТРОЙКИ И НОРМАЛИЗАТОРЫ ====================

function normalizeOutputMode(val) {
  const s = String(val || "").trim().toLowerCase();
  return VALID_OUTPUT_MODES.includes(s) ? s : "card_and_voice";
}

function normalizeAutoHideSec(val) {
  const n = Number(val);
  if (VALID_AUTO_HIDE_SECS.includes(n)) return n;
  if (Object.prototype.hasOwnProperty.call(LEGACY_AUTO_HIDE_MAP, n)) return LEGACY_AUTO_HIDE_MAP[n];
  return DEFAULT_AUTO_HIDE_SEC;
}

function normalizePosition(val) {
  const s = String(val || "").trim().toLowerCase();
  return VALID_POSITIONS.includes(s) ? s : DEFAULT_POSITION;
}

function normalizeFontSize(val) {
  const n = Math.round(Number(val));
  if (!Number.isFinite(n)) return DEFAULT_FONT_SIZE;
  return Math.max(MIN_FONT_SIZE, Math.min(MAX_FONT_SIZE, n));
}

function normalizeVoice(val) {
  const s = String(val || "").trim();
  if (!s || s === "default") return DEFAULT_VOICE;
  if (VALID_VOICES.includes(s)) return s;
  if (/^edge:[A-Za-z0-9_-]{4,64}$/.test(s)) return s;
  return DEFAULT_VOICE;
}

function normalizeTypingSpeed(val) {
  const s = String(val || "").trim().toLowerCase();
  return VALID_TYPING_SPEEDS.includes(s) ? s : DEFAULT_TYPING_SPEED;
}

function normalizeMarkerColor(val) {
  const s = String(val || "").trim().toLowerCase();
  return VALID_MARKER_COLORS.includes(s) ? s : DEFAULT_MARKER_COLOR;
}

function normalizeInputMode(val) {
  const s = String(val || "").trim().toLowerCase();
  return VALID_INPUT_MODES.includes(s) ? s : DEFAULT_INPUT_MODE;
}

function parseCopilotVoiceOverride(val) {
  const norm = normalizeVoice(val);
  if (norm === "default") return null;
  if (norm === "routerai") return { engine: "routerai" };
  if (norm === "windows") return { engine: "windows" };
  if (norm.startsWith("edge:")) return { engine: "edge", voice: norm.slice(5) };
  return null;
}

function computeGameCopilotBounds(displayBounds, position = DEFAULT_POSITION) {
  const pos = normalizePosition(position);
  const area = (displayBounds && typeof displayBounds === "object")
    ? {
        x: Number.isFinite(Number(displayBounds.x)) ? Math.round(Number(displayBounds.x)) : 0,
        y: Number.isFinite(Number(displayBounds.y)) ? Math.round(Number(displayBounds.y)) : 0,
        width: Math.max(320, Math.round(Number(displayBounds.width) || 1920)),
        height: Math.max(240, Math.round(Number(displayBounds.height) || 1080))
      }
    : { x: 0, y: 0, width: 1920, height: 1080 };

  const isCenter = pos.endsWith("-center");
  const isLeft = pos.endsWith("-left");
  const isBottom = pos.startsWith("bottom-");

  const maxW = isCenter ? 620 : 460;
  const width = Math.max(260, Math.min(maxW, area.width - 48));
  const height = Math.max(220, Math.min(340, area.height - 48));

  const marginX = 24;
  const marginTop = 28;
  const marginBottom = 36;

  let x;
  if (isCenter) x = Math.round(area.x + (area.width - width) / 2);
  else if (isLeft) x = Math.round(area.x + marginX);
  else x = Math.round(area.x + area.width - width - marginX);

  const y = isBottom
    ? Math.round(area.y + area.height - height - marginBottom)
    : Math.round(area.y + marginTop);

  return {
    x: Math.max(area.x, Math.min(area.x + area.width - width, x)),
    y: Math.max(area.y, Math.min(area.y + area.height - height, y)),
    width,
    height,
    position: pos
  };
}

function resolveCopilotModel(val) {
  const s = String(val || "").trim().replace(/^routerai:/i, "");
  if (!s || /^google\/gemini-3\.1-flash-lite(?:-preview)?$/i.test(s)) {
    return DEFAULT_GAME_COPILOT_MODEL;
  }
  return s;
}

function normalizeSniperModelSetting(val) {
  const s = String(val || "").trim().replace(/^routerai:/i, "");
  if (!s || s.toLowerCase() === "auto") return DEFAULT_COPILOT_SNIPER_SETTING;
  if (VALID_SNIPER_MODELS.includes(s)) return s;
  return DEFAULT_COPILOT_SNIPER_SETTING;
}

function resolveSniperModel(val) {
  const norm = normalizeSniperModelSetting(val);
  if (norm === "auto" || norm.startsWith("bytedance/ui-tars")) {
    return DEFAULT_COPILOT_SNIPER_MODEL;
  }
  return norm;
}

function normalizeProcessKey(procName) {
  return String(procName || "").trim().toLowerCase().replace(/\.exe$/i, "");
}

function clampCoord1000(val) {
  const n = Number(val);
  if (!Number.isFinite(n)) return null;
  return Math.max(0, Math.min(1000, Math.round(n)));
}

// ==================== НАТИВНЫЙ АДАПТЕР КООРДИНАТ (GEMINI box_2d vs QWEN bbox_2d) ====================

function getGroundingCoordSpec(modelId = "") {
  const id = String(modelId || "").trim().replace(/^routerai:/i, "").toLowerCase();
  if (id.startsWith("google/gemini-")) {
    return {
      family: "gemini",
      field: "box_2d",
      order: "yx",
      yFirst: true,
      promptHint: '"box_2d": [ymin, xmin, ymax, xmax] (4 integers 0..1000, Y FIRST then X)'
    };
  }
  if (id.startsWith("bytedance/ui-tars")) {
    return {
      family: "ui-tars",
      field: "bbox_2d",
      order: "xy",
      yFirst: false,
      promptHint: '"bbox_2d": [xmin, ymin, xmax, ymax] (4 integers 0..1000, X FIRST then Y)'
    };
  }
  return {
    family: "qwen",
    field: "bbox_2d",
    order: "xy",
    yFirst: false,
    promptHint: '"bbox_2d": [xmin, ymin, xmax, ymax] (4 integers 0..1000, X FIRST then Y)'
  };
}

function formatBoxForModel(box1000, modelId = "") {
  if (!box1000 || typeof box1000 !== "object") return null;
  const spec = getGroundingCoordSpec(modelId);
  const x1 = clampCoord1000(box1000.x1);
  const y1 = clampCoord1000(box1000.y1);
  const x2 = clampCoord1000(box1000.x2);
  const y2 = clampCoord1000(box1000.y2);
  if ([x1, y1, x2, y2].some((v) => v === null)) return null;
  return spec.yFirst ? [y1, x1, y2, x2] : [x1, y1, x2, y2];
}

function parseNativeModelBox(rawBox, modelId = "", imgSize = null, { rejectFullScreen = false } = {}) {
  if (!rawBox) return null;
  let effectiveModel = modelId;
  if (typeof rawBox === "object" && !Array.isArray(rawBox)) {
    const spec = getGroundingCoordSpec(modelId);
    if (rawBox.box_2d !== undefined && rawBox.bbox_2d === undefined && !spec.yFirst) {
      effectiveModel = "google/gemini-3-flash-preview";
    } else if (rawBox.bbox_2d !== undefined && rawBox.box_2d === undefined && spec.yFirst) {
      effectiveModel = "qwen/qwen3-vl-235b-a22b-instruct";
    }
    const wrapped = rawBox[spec.field] || rawBox.bbox_2d || rawBox.box_2d || rawBox.box || rawBox.point;
    if (wrapped) rawBox = wrapped;
  }
  const spec = getGroundingCoordSpec(effectiveModel);
  const imgW = imgSize && Number(imgSize.width) > 0 ? Number(imgSize.width) : 0;
  const imgH = imgSize && Number(imgSize.height) > 0 ? Number(imgSize.height) : 0;

  let x1, y1, x2, y2;

  if (Array.isArray(rawBox)) {
    const nums = rawBox.map(Number);
    if (!nums.every(Number.isFinite)) return null;

    if (nums.length === 4) {
      let [a, b, c, d] = nums;
      const maxVal = Math.max(a, b, c, d);
      const minVal = Math.min(a, b, c, d);
      if (minVal >= 0 && maxVal <= 1.0 && maxVal > 0) {
        a *= 1000; b *= 1000; c *= 1000; d *= 1000;
      } else if (maxVal > 1000) {
        if (!imgW || !imgH) return null;
        if (spec.yFirst) {
          a = (a / imgH) * 1000; b = (b / imgW) * 1000;
          c = (c / imgH) * 1000; d = (d / imgW) * 1000;
        } else {
          a = (a / imgW) * 1000; b = (b / imgH) * 1000;
          c = (c / imgW) * 1000; d = (d / imgH) * 1000;
        }
      }
      if (spec.yFirst) {
        y1 = Math.min(a, c); x1 = Math.min(b, d);
        y2 = Math.max(a, c); x2 = Math.max(b, d);
      } else {
        x1 = Math.min(a, c); y1 = Math.min(b, d);
        x2 = Math.max(a, c); y2 = Math.max(b, d);
      }
    } else if (nums.length === 2) {
      let [px, py] = nums;
      if (px >= 0 && py >= 0 && px <= 1.0 && py <= 1.0) {
        px *= 1000; py *= 1000;
      } else if ((px > 1000 || py > 1000 || spec.family === "ui-tars") && imgW > 0 && imgH > 0) {
        if (px <= imgW && py <= imgH) {
          px = (px / imgW) * 1000;
          py = (py / imgH) * 1000;
        }
      }
      x1 = px - 22; y1 = py - 22;
      x2 = px + 22; y2 = py + 22;
    } else {
      return null;
    }
  } else if (typeof rawBox === "object") {
    let rx1 = Number(rawBox.x1);
    let ry1 = Number(rawBox.y1);
    let rx2 = Number(rawBox.x2);
    let ry2 = Number(rawBox.y2);
    if (![rx1, ry1, rx2, ry2].every(Number.isFinite)) return null;
    const maxVal = Math.max(rx1, ry1, rx2, ry2);
    const minVal = Math.min(rx1, ry1, rx2, ry2);
    if (minVal >= 0 && maxVal <= 1.0 && maxVal > 0) {
      rx1 *= 1000; ry1 *= 1000; rx2 *= 1000; ry2 *= 1000;
    } else if (maxVal > 1000) {
      if (!imgW || !imgH) return null;
      rx1 = (rx1 / imgW) * 1000; ry1 = (ry1 / imgH) * 1000;
      rx2 = (rx2 / imgW) * 1000; ry2 = (ry2 / imgH) * 1000;
    }
    x1 = Math.min(rx1, rx2); y1 = Math.min(ry1, ry2);
    x2 = Math.max(rx1, rx2); y2 = Math.max(ry1, ry2);
  } else {
    return null;
  }

  x1 = clampCoord1000(x1);
  y1 = clampCoord1000(y1);
  x2 = clampCoord1000(x2);
  y2 = clampCoord1000(y2);
  if (x1 === null || y1 === null || x2 === null || y2 === null) return null;
  if (x2 <= x1 || y2 <= y1) return null;
  if ((x2 - x1) < 3 && (y2 - y1) < 3) return null;
  if (rejectFullScreen && (x2 - x1) >= 960 && (y2 - y1) >= 960) return null;

  if (x2 - x1 < 6) {
    const cx = Math.round((x1 + x2) / 2);
    x1 = Math.max(0, cx - 3);
    x2 = Math.min(1000, x1 + 6);
  }
  if (y2 - y1 < 6) {
    const cy = Math.round((y1 + y2) / 2);
    y1 = Math.max(0, cy - 3);
    y2 = Math.min(1000, y1 + 6);
  }
  return { x1, y1, x2, y2 };
}

function computeBoxIoU(a, b) {
  if (!a || !b) return 0;
  const ix1 = Math.max(Number(a.x1), Number(b.x1));
  const iy1 = Math.max(Number(a.y1), Number(b.y1));
  const ix2 = Math.min(Number(a.x2), Number(b.x2));
  const iy2 = Math.min(Number(a.y2), Number(b.y2));
  const iw = Math.max(0, ix2 - ix1);
  const ih = Math.max(0, iy2 - iy1);
  const inter = iw * ih;
  if (inter <= 0) return 0;
  const areaA = Math.max(1, (Number(a.x2) - Number(a.x1)) * (Number(a.y2) - Number(a.y1)));
  const areaB = Math.max(1, (Number(b.x2) - Number(b.x1)) * (Number(b.y2) - Number(b.y1)));
  return inter / (areaA + areaB - inter);
}

function isBoxInsideExcluded(candidateDisplayBox, excludedBoxes = []) {
  if (!candidateDisplayBox || !Array.isArray(excludedBoxes) || !excludedBoxes.length) return false;
  const cx = (candidateDisplayBox.x1 + candidateDisplayBox.x2) / 2;
  const cy = (candidateDisplayBox.y1 + candidateDisplayBox.y2) / 2;
  for (const ex of excludedBoxes) {
    if (!ex || typeof ex !== "object") continue;
    if (computeBoxIoU(candidateDisplayBox, ex) >= 0.42) return true;
    if (cx >= ex.x1 && cx <= ex.x2 && cy >= ex.y1 && cy <= ex.y2) return true;
  }
  return false;
}

function isCenterInsideRegion(box, regionBox) {
  if (!regionBox || typeof regionBox !== "object") return true;
  if (!box || typeof box !== "object") return false;
  const cx = (Number(box.x1) + Number(box.x2)) / 2;
  const cy = (Number(box.y1) + Number(box.y2)) / 2;
  return cx >= regionBox.x1 && cx <= regionBox.x2 && cy >= regionBox.y1 && cy <= regionBox.y2;
}

// ==================== WINDOWS UI AUTOMATION (inspect_ui_elements) ====================

function prepareCompactScreenUi(rawElements, displayPhysRect, frameSubRectPhys, imageOps) {
  if (!Array.isArray(rawElements) || !rawElements.length || !displayPhysRect || !imageOps) {
    return { items: [], promptBlock: "", byId: new Map() };
  }
  const fullSub = { x: 0, y: 0, width: displayPhysRect.width, height: displayPhysRect.height };
  const items = [];
  const byId = new Map();

  for (const el of rawElements) {
    if (!el || typeof el !== "object") continue;
    const w = Number(el.w);
    const h = Number(el.h);
    const cx = Number(el.cx);
    const cy = Number(el.cy);
    if (![w, h, cx, cy].every(Number.isFinite) || w < 8 || h < 8 || w > displayPhysRect.width * 0.95) continue;
    const absRect = { x: cx - w / 2, y: cy - h / 2, width: w, height: h };
    const frameBox = imageOps.mapAbsolutePhysRectToFrame1000(absRect, displayPhysRect, frameSubRectPhys);
    const displayBox = imageOps.mapAbsolutePhysRectToFrame1000(absRect, displayPhysRect, fullSub);
    if (!frameBox || !displayBox) continue;

    const id = items.length + 1;
    const type = String(el.type || "Control").replace(/\s+/g, "").slice(0, 24);
    const name = String(el.name || "").replace(/\s+/g, " ").trim().slice(0, 64);
    const item = { id, type, name, frameBox, displayBox };
    items.push(item);
    byId.set(id, item);
    if (items.length >= 120) break;
  }

  if (items.length < 3) {
    return { items: [], promptBlock: "", byId: new Map() };
  }

  const lines = [];
  let chars = 0;
  for (const it of items) {
    const lbl = it.name ? `"${it.name}"` : '""';
    const row = `#${it.id} ${it.type} ${lbl} [${it.frameBox.x1},${it.frameBox.y1},${it.frameBox.x2},${it.frameBox.y2}]`;
    if (chars + row.length + 1 > 4200 && lines.length >= 5) break;
    lines.push(row);
    chars += row.length + 1;
  }

  return {
    items,
    byId,
    promptBlock: `[SCREEN_UI]:\n${lines.join("\n")}`
  };
}

function filterScreenUiElements(uiData, { query = "", regionBox = null, maxItems = 35 } = {}) {
  const src = uiData && Array.isArray(uiData.items) ? uiData.items : [];
  if (!src.length) return [];
  const qNorm = normalizeOcrToken(query);
  const qTokens = qNorm ? qNorm.split(/\s+/).filter(Boolean) : [];
  const scored = [];

  for (const el of src) {
    if (regionBox && !isCenterInsideRegion(el.frameBox, regionBox)) continue;
    if (!qTokens.length) {
      scored.push({ el, score: el.name ? 2 : 1 });
      continue;
    }
    const nameNorm = normalizeOcrToken(el.name);
    const typeNorm = normalizeOcrToken(el.type);
    const combined = `${nameNorm} ${typeNorm}`.trim();
    if (!combined) continue;
    let score = 0;
    if (nameNorm && nameNorm === qNorm) score = 100;
    else if (nameNorm && nameNorm.includes(qNorm)) score = 90;
    else {
      let matched = 0;
      const words = combined.split(/\s+/).filter(Boolean);
      for (const qt of qTokens) {
        if (words.some((cw) => matchOcrTokens(qt, cw).ok)) matched++;
      }
      if (matched > 0) score = Math.round((matched / qTokens.length) * 82);
    }
    if (score > 0) scored.push({ el, score });
  }

  scored.sort((a, b) => b.score - a.score || a.el.id - b.el.id);
  return scored.slice(0, Math.max(1, Math.min(50, Number(maxItems) || 35))).map((s) => s.el);
}

// ==================== WINRT OCR ИНДЕКС (search_screen_text + SNAP) ====================

const OCR_HOMOGLYPH_MAP = {
  a: "а", b: "в", c: "с", e: "е", h: "н", k: "к", m: "м", o: "о", p: "р", t: "т", x: "х", y: "у",
  "0": "о", "3": "з", "6": "б"
};

function normalizeOcrToken(str) {
  let s = String(str || "")
    .toLowerCase()
    .replace(/ё/g, "е")
    .replace(/^[\s"'`«»„“()\[\]{}<>.,!?;:—–\-•·/\\|]+|[\s"'`«»„“()\[\]{}<>.,!?;:—–\-•·/\\|]+$/g, "")
    .replace(/\s+/g, " ")
    .trim();
  if (!s) return "";
  let out = "";
  for (let i = 0; i < s.length; i++) {
    out += OCR_HOMOGLYPH_MAP[s[i]] || s[i];
  }
  return out;
}

const RU_CASE_ENDINGS = [
  "ыми", "ими", "ого", "его", "ому", "ему", "ами", "ями",
  "ою", "ею", "ую", "юю", "ая", "яя", "ое", "ее", "ой", "ей",
  "ий", "ый", "ие", "ые", "ов", "ев", "ам", "ям", "ах", "ях",
  "ом", "ем", "ию", "ии", "ия", "у", "ю", "а", "я", "ы", "и", "е", "о"
];

function ruStemToken(token) {
  const raw = String(token || "").trim().toLowerCase().replace(/ё/g, "е");
  if (!raw) return "";
  if (/[a-z]/.test(raw) && !/[а-я]/.test(raw)) {
    return raw.replace(/^[\s"'`«»„“()\[\]{}<>.,!?;:—–\-•·/\\|]+|[\s"'`«»„“()\[\]{}<>.,!?;:—–\-•·/\\|]+$/g, "");
  }
  const t = normalizeOcrToken(raw);
  if (!t || t.length < 5 || /[a-z]/.test(t) || !/[а-я]/.test(t)) return t;
  for (const suf of RU_CASE_ENDINGS) {
    if (t.endsWith(suf) && (t.length - suf.length) >= 4) {
      return t.slice(0, t.length - suf.length);
    }
  }
  return t;
}

function editDistanceBounded(a, b, maxDist = 1) {
  if (a === b) return 0;
  const la = a.length;
  const lb = b.length;
  if (Math.abs(la - lb) > maxDist) return maxDist + 1;
  if (maxDist === 1) {
    if (la === lb) {
      let diff = 0;
      for (let i = 0; i < la; i++) {
        if (a[i] !== b[i] && ++diff > 1) return 2;
      }
      return diff;
    }
    const shorter = la < lb ? a : b;
    const longer = la < lb ? b : a;
    let i = 0, j = 0, diff = 0;
    while (i < shorter.length && j < longer.length) {
      if (shorter[i] === longer[j]) { i++; j++; }
      else {
        if (++diff > 1) return 2;
        j++;
      }
    }
    return 1;
  }
  const prev = new Array(lb + 1);
  const curr = new Array(lb + 1);
  for (let j = 0; j <= lb; j++) prev[j] = j;
  for (let i = 1; i <= la; i++) {
    curr[0] = i;
    let rowMin = curr[0];
    for (let j = 1; j <= lb; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      curr[j] = Math.min(prev[j] + 1, curr[j - 1] + 1, prev[j - 1] + cost);
      if (curr[j] < rowMin) rowMin = curr[j];
    }
    if (rowMin > maxDist) return maxDist + 1;
    for (let j = 0; j <= lb; j++) prev[j] = curr[j];
  }
  return prev[lb];
}

function matchOcrTokens(qt, ct) {
  if (!qt || !ct) return { ok: false, penalty: 99 };
  if (ct === qt) return { ok: true, penalty: 0 };
  const qs = ruStemToken(qt);
  const cs = ruStemToken(ct);
  if (qs.length >= 4 && qs === cs) return { ok: true, penalty: 2 };
  if (qt.length >= 4 && ct.includes(qt)) {
    return { ok: true, penalty: 3 + Math.min(8, Math.floor((ct.length - qt.length) / 2)) };
  }
  if (ct.length >= 5 && qt.length >= 6 && qt.includes(ct) && (ct.length / qt.length) >= 0.72) {
    return { ok: true, penalty: 6 };
  }
  if (qs.length >= 4 && cs.length >= 4 && (cs.startsWith(qs) || qs.startsWith(cs))) {
    const ratio = Math.min(qs.length, cs.length) / Math.max(qs.length, cs.length);
    if (ratio >= 0.78) return { ok: true, penalty: 5 };
  }
  if (qt.length >= 5 && ct.length >= 4 && editDistanceBounded(ct, qt, 1) <= 1) {
    return { ok: true, penalty: 7 };
  }
  if (qs.length >= 5 && cs.length >= 4 && editDistanceBounded(cs, qs, 1) <= 1) {
    return { ok: true, penalty: 8 };
  }
  return { ok: false, penalty: 99 };
}

function sanitizeOcrItems(ocrItems) {
  if (!Array.isArray(ocrItems)) return [];
  const out = [];
  for (const it of ocrItems) {
    if (!it || typeof it !== "object") continue;
    const text = String(it.text || "").replace(/\s+/g, " ").trim();
    if (!text) continue;
    const bx = it.box && typeof it.box === "object" ? it.box : it;
    const rx1 = clampCoord1000(bx.x1);
    const ry1 = clampCoord1000(bx.y1);
    const rx2 = clampCoord1000(bx.x2);
    const ry2 = clampCoord1000(bx.y2);
    if (rx1 === null || ry1 === null || rx2 === null || ry2 === null) continue;
    const x1 = Math.min(rx1, rx2);
    const x2 = Math.max(x1 + 2, Math.max(rx1, rx2));
    const y1 = Math.min(ry1, ry2);
    const y2 = Math.max(y1 + 2, Math.max(ry1, ry2));
    const norm = normalizeOcrToken(text);
    if (!norm) continue;
    out.push({ text, norm, x1, y1, x2, y2, cx: (x1 + x2) / 2, cy: (y1 + y2) / 2, h: y2 - y1 });
  }
  return out;
}

function groupOcrVisualLines(items) {
  if (!Array.isArray(items) || !items.length) return [];
  const sorted = items.slice().sort((a, b) => a.cy - b.cy || a.x1 - b.x1);
  const rows = [];
  for (const it of sorted) {
    let placed = false;
    for (let r = rows.length - 1; r >= 0; r--) {
      const row = rows[r];
      const tol = Math.max(7, Math.max(row.avgH, it.h) * 0.68);
      if (Math.abs(it.cy - row.avgCy) <= tol) {
        row.words.push(it);
        const n = row.words.length;
        row.avgCy = ((row.avgCy * (n - 1)) + it.cy) / n;
        row.avgH = ((row.avgH * (n - 1)) + it.h) / n;
        placed = true;
        break;
      }
    }
    if (!placed) rows.push({ avgCy: it.cy, avgH: it.h, words: [it] });
  }
  rows.sort((a, b) => a.avgCy - b.avgCy);

  const segments = [];
  for (const row of rows) {
    row.words.sort((a, b) => a.x1 - b.x1);
    const maxGap = Math.max(58, row.avgH * 4.8);
    let cur = [];
    for (const w of row.words) {
      if (cur.length && (w.x1 - cur[cur.length - 1].x2) > maxGap) {
        segments.push({ words: cur, avgH: row.avgH });
        cur = [w];
      } else {
        cur.push(w);
      }
    }
    if (cur.length) segments.push({ words: cur, avgH: row.avgH });
  }

  return segments.map((seg) => {
    const wds = seg.words;
    let x1 = Infinity, y1 = Infinity, x2 = -Infinity, y2 = -Infinity;
    for (const w of wds) {
      if (w.x1 < x1) x1 = w.x1;
      if (w.y1 < y1) y1 = w.y1;
      if (w.x2 > x2) x2 = w.x2;
      if (w.y2 > y2) y2 = w.y2;
    }
    return {
      words: wds,
      text: wds.map((w) => w.text).join(" "),
      norm: wds.map((w) => w.norm).join(" "),
      x1, y1, x2, y2,
      cx: (x1 + x2) / 2,
      cy: (y1 + y2) / 2,
      avgH: seg.avgH
    };
  });
}

function buildOcrLineSpans(items, maxSpanLen = 12) {
  const lines = groupOcrVisualLines(items);
  const spans = [];
  const capLen = Math.max(2, Math.min(14, Number(maxSpanLen) || 12));
  for (const line of lines) {
    const wds = line.words;
    for (let i = 0; i < wds.length; i++) {
      let txt = wds[i].text;
      let norm = wds[i].norm;
      let x1 = wds[i].x1, y1 = wds[i].y1, x2 = wds[i].x2, y2 = wds[i].y2;
      const tokens = [wds[i]];
      for (let len = 2; len <= capLen && i + len <= wds.length; len++) {
        const next = wds[i + len - 1];
        txt += " " + next.text;
        norm += " " + next.norm;
        if (next.x1 < x1) x1 = next.x1;
        if (next.y1 < y1) y1 = next.y1;
        if (next.x2 > x2) x2 = next.x2;
        if (next.y2 > y2) y2 = next.y2;
        tokens.push(next);
        spans.push({ text: txt, norm, words: tokens.slice(), x1, y1, x2, y2, cx: (x1 + x2) / 2, cy: (y1 + y2) / 2 });
      }
    }
  }
  return spans;
}

function searchOcrIndexRaw(cleanItems, lines, spans, query, maxHits = 6) {
  const qNorm = normalizeOcrToken(query);
  if (!cleanItems.length || !qNorm || qNorm.length < 2) return [];
  const qTokens = qNorm.split(/\s+/).filter(Boolean);
  const isMulti = qTokens.length > 1;
  const qCompact = qNorm.replace(/\s+/g, "");

  const candidates = [];
  const pushCand = (text, box, score) => {
    if (score <= 0) return;
    candidates.push({
      text,
      box: { x1: box.x1, y1: box.y1, x2: box.x2, y2: box.y2 },
      cx: (box.x1 + box.x2) / 2,
      cy: (box.y1 + box.y2) / 2,
      score
    });
  };

  if (!isMulti) {
    const qt = qTokens[0];
    for (const it of cleanItems) {
      const m = matchOcrTokens(qt, it.norm);
      if (m.ok) pushCand(it.text, it, Math.max(70, 100 - m.penalty));
    }
    if (!candidates.length) {
      for (const sp of spans) {
        if (sp.words.length > 2) continue;
        const cComp = sp.norm.replace(/\s+/g, "");
        if (cComp === qCompact || (qCompact.length >= 5 && editDistanceBounded(cComp, qCompact, 1) <= 1)) {
          pushCand(sp.text, sp, 92);
        }
      }
    }
  } else {
    for (const sp of spans) {
      const cTokens = sp.words.map((w) => w.norm);
      if (sp.norm === qNorm) { pushCand(sp.text, sp, 100); continue; }
      if (cTokens.length === qTokens.length) {
        let allOk = true;
        let totalPen = 0;
        for (let k = 0; k < qTokens.length; k++) {
          const m = matchOcrTokens(qTokens[k], cTokens[k]);
          if (!m.ok) { allOk = false; break; }
          totalPen += m.penalty;
        }
        if (allOk) {
          pushCand(sp.text, sp, Math.max(76, 99 - Math.round((totalPen / Math.max(1, qTokens.length)) * 1.4)));
          continue;
        }
      }
      const cCompact = sp.norm.replace(/\s+/g, "");
      if (cCompact === qCompact && qCompact.length >= 6) pushCand(sp.text, sp, 96);
    }

    if (qTokens.length >= 3) {
      const contentQ = qTokens.filter((t) => t.length >= 3);
      if (contentQ.length >= 2) {
        for (const line of lines) {
          const wds = line.words;
          if (wds.length < 2) continue;
          const matchedWords = [];
          let wCursor = 0;
          let penSum = 0;
          for (const qt of contentQ) {
            for (let j = wCursor; j < wds.length; j++) {
              const m = matchOcrTokens(qt, wds[j].norm);
              if (m.ok) {
                matchedWords.push(wds[j]);
                penSum += m.penalty;
                wCursor = j + 1;
                break;
              }
            }
          }
          const coverage = matchedWords.length / contentQ.length;
          if (matchedWords.length >= 2 && coverage >= 0.66) {
            let x1 = Infinity, y1 = Infinity, x2 = -Infinity, y2 = -Infinity;
            for (const mw of matchedWords) {
              if (mw.x1 < x1) x1 = mw.x1;
              if (mw.y1 < y1) y1 = mw.y1;
              if (mw.x2 > x2) x2 = mw.x2;
              if (mw.y2 > y2) y2 = mw.y2;
            }
            const score = Math.round(74 + coverage * 18 - (penSum / matchedWords.length));
            pushCand(matchedWords.map((w) => w.text).join(" "), { x1, y1, x2, y2 }, score);
          }
        }
      }
    }
  }

  if (!candidates.length) return [];

  const hasMainBodyHit = candidates.some((c) => c.box.y1 >= 185);
  const rankScore = (c) => {
    let rs = c.score;
    if (hasMainBodyHit) {
      if (c.box.y1 >= 185) rs += 6;
      else if (/[«»"„“]/.test(c.text)) rs -= 8;
    }
    return rs;
  };

  candidates.sort((a, b) => rankScore(b) - rankScore(a) || b.score - a.score || a.box.y1 - b.box.y1 || a.box.x1 - b.box.x1);

  const deduped = [];
  for (const c of candidates) {
    const dup = deduped.some((ex) => {
      const closeCenter = Math.abs(ex.cx - c.cx) <= 28 && Math.abs(ex.cy - c.cy) <= 20;
      const overlapX = Math.min(ex.box.x2, c.box.x2) - Math.max(ex.box.x1, c.box.x1);
      const overlapY = Math.min(ex.box.y2, c.box.y2) - Math.max(ex.box.y1, c.box.y1);
      return closeCenter || (overlapX > 6 && overlapY > 4);
    });
    if (!dup) {
      deduped.push({ text: c.text, box: c.box, score: c.score, cx: c.cx, cy: c.cy });
      if (deduped.length >= Math.max(1, Number(maxHits) || 6)) break;
    }
  }
  return deduped.map(({ text, box, score }) => ({ text, box, score }));
}

function searchOcrIndex(ocrItems, query, maxHits = 6, { regionBox = null } = {}) {
  let cleanItems = sanitizeOcrItems(ocrItems);
  if (regionBox) {
    cleanItems = cleanItems.filter((it) => isCenterInsideRegion(it, regionBox));
  }
  const qNorm = normalizeOcrToken(query);
  if (!cleanItems.length) return [];
  const lines = groupOcrVisualLines(cleanItems);
  if (!qNorm || qNorm.length < 2) {
    // Без поисковой строки (например, чтение региона): возвращаем визуальные строки внутри области
    return lines.slice(0, Math.max(1, Math.min(20, Number(maxHits) || 12))).map((ln) => ({
      text: ln.text,
      box: { x1: ln.x1, y1: ln.y1, x2: ln.x2, y2: ln.y2 },
      score: 100
    }));
  }
  const spans = buildOcrLineSpans(cleanItems, 12);

  let hits = searchOcrIndexRaw(cleanItems, lines, spans, query, maxHits);
  if (hits.length) return hits;

  const rawWords = String(query || "").trim().split(/\s+/).filter((w) => normalizeOcrToken(w).length >= 3);
  if (rawWords.length >= 3) {
    for (let win = Math.min(3, rawWords.length - 1); win >= 2; win--) {
      for (let i = rawWords.length - win; i >= 0; i--) {
        const sub = rawWords.slice(i, i + win).join(" ");
        hits = searchOcrIndexRaw(cleanItems, lines, spans, sub, maxHits);
        if (hits.length) return hits;
      }
    }
  }
  return [];
}

function snapWordMarkersToOcr(markers, ocrItems) {
  if (!Array.isArray(markers) || !markers.length) return [];
  const cleanOcr = sanitizeOcrItems(ocrItems);
  if (!cleanOcr.length) return markers;
  return markers.map((mk) => {
    if (!mk || mk.kind !== "word" || !mk.label || mk._exactSource) return mk;
    const hits = searchOcrIndex(cleanOcr, mk.label, 6);
    if (!hits.length) return mk;
    let best = hits[0];
    if (mk.box) {
      const mcx = (mk.box.x1 + mk.box.x2) / 2;
      const mcy = (mk.box.y1 + mk.box.y2) / 2;
      let bestDist = Infinity;
      for (const h of hits) {
        const hcx = (h.box.x1 + h.box.x2) / 2;
        const hcy = (h.box.y1 + h.box.y2) / 2;
        const dist = Math.hypot(hcx - mcx, hcy - mcy);
        if (dist < bestDist) { bestDist = dist; best = h; }
      }
      // Снапаем только если совпадение рядом (<= 140 условных единиц), чтобы не перепрыгнуть на другое вхождение
      if (bestDist > 140) return mk;
    }
    return { ...mk, box: { ...best.box } };
  });
}

function describeScreenRegionRu(box) {
  if (!box || typeof box !== "object") return "на экране";
  const cx = (Number(box.x1) + Number(box.x2)) / 2;
  const cy = (Number(box.y1) + Number(box.y2)) / 2;
  const horiz = cx >= 740 ? "справа в колонке" : (cx >= 630 ? "справа" : (cx <= 260 ? "слева" : "по центру"));
  const vert = cy <= 260 ? "вверху" : (cy >= 740 ? "внизу" : "посередине");
  if (horiz === "по центру" && vert === "посередине") return "в центре экрана";
  return `${vert} ${horiz}`;
}

function cleanCopilotResponseText(raw) {
  return String(raw || "")
    .replace(/\[HUD_MARK\s*:[\s\S]*$/gi, "")
    .replace(/```[\s\S]*?```/g, (m) => m.replace(/```[a-z0-9_-]*\n?/gi, "").replace(/```/g, ""))
    .replace(/\*\*([^*]+)\*\*/g, "$1")
    .replace(/__([^_]+)__/g, "$1")
    .replace(/^\s*[-*•]\s+/gm, "")
    .replace(/^\s*#+\s+/gm, "")
    .replace(/\r?\n+/g, " ")
    .replace(/\s{2,}/g, " ")
    .trim();
}

// ==================== ПРОЦЕДУРНЫЕ SVG-ПУТИ «ОТ РУКИ» ДЛЯ AR-МАРКЕРОВ ====================

function buildCatmullRomClosedPath(points, tension = 0.5) {
  if (!Array.isArray(points) || points.length < 3) return "";
  const valid = points.filter((p) => p && Number.isFinite(Number(p.x)) && Number.isFinite(Number(p.y)));
  if (valid.length < 3) return "";
  const n = valid.length;
  const k = (Number.isFinite(Number(tension)) ? Number(tension) : 0.5) / 3;
  const fmt = (v) => Math.round(v * 10) / 10;
  let d = `M ${fmt(Number(valid[0].x))} ${fmt(Number(valid[0].y))}`;
  for (let i = 0; i < n; i++) {
    const p0 = valid[(i - 1 + n) % n];
    const p1 = valid[i];
    const p2 = valid[(i + 1) % n];
    const p3 = valid[(i + 2) % n];
    const cp1x = Number(p1.x) + (Number(p2.x) - Number(p0.x)) * k;
    const cp1y = Number(p1.y) + (Number(p2.y) - Number(p0.y)) * k;
    const cp2x = Number(p2.x) - (Number(p3.x) - Number(p1.x)) * k;
    const cp2y = Number(p2.y) - (Number(p3.y) - Number(p1.y)) * k;
    d += ` C ${fmt(cp1x)} ${fmt(cp1y)}, ${fmt(cp2x)} ${fmt(cp2y)}, ${fmt(Number(p2.x))} ${fmt(Number(p2.y))}`;
  }
  return d + " Z";
}

function mulberry32(seed) {
  let a = (Number(seed) >>> 0) || 1;
  return function () {
    a |= 0;
    a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function generateMarkerSeed(idx = 0) {
  const mixed = (Date.now() ^ Math.floor(Math.random() * 0xFFFFFFFF) ^ Math.imul((Number(idx) | 0) + 1, 2654435761)) >>> 0;
  return mixed || 1;
}

function buildCatmullRomOpenPath(points, tension = 0.5) {
  if (!Array.isArray(points) || points.length < 2) return "";
  const valid = points
    .filter((p) => p && Number.isFinite(Number(p.x)) && Number.isFinite(Number(p.y)))
    .map((p) => ({ x: Number(p.x), y: Number(p.y) }));
  if (valid.length < 2) return "";
  const fmt = (v) => Math.round(v * 10) / 10;
  if (valid.length === 2) return `M ${fmt(valid[0].x)} ${fmt(valid[0].y)} L ${fmt(valid[1].x)} ${fmt(valid[1].y)}`;
  const n = valid.length;
  const k = (Number.isFinite(Number(tension)) ? Number(tension) : 0.5) / 3;
  let d = `M ${fmt(valid[0].x)} ${fmt(valid[0].y)}`;
  for (let i = 0; i < n - 1; i++) {
    const p1 = valid[i];
    const p2 = valid[i + 1];
    const p0 = i > 0 ? valid[i - 1] : { x: p1.x * 2 - p2.x, y: p1.y * 2 - p2.y };
    const p3 = i + 2 < n ? valid[i + 2] : { x: p2.x * 2 - p1.x, y: p2.y * 2 - p1.y };
    const cp1x = p1.x + (p2.x - p0.x) * k;
    const cp1y = p1.y + (p2.y - p0.y) * k;
    const cp2x = p2.x - (p3.x - p1.x) * k;
    const cp2y = p2.y - (p3.y - p1.y) * k;
    d += ` C ${fmt(cp1x)} ${fmt(cp1y)}, ${fmt(cp2x)} ${fmt(cp2y)}, ${fmt(p2.x)} ${fmt(p2.y)}`;
  }
  return d;
}

function clampPtToBounds(pt, boundsPx) {
  if (!boundsPx || typeof boundsPx !== "object") return pt;
  const maxW = Number(boundsPx.width);
  const maxH = Number(boundsPx.height);
  const pad = Number.isFinite(Number(boundsPx.pad)) ? Number(boundsPx.pad) : 6;
  const x = Number.isFinite(maxW) && maxW > pad * 2 ? Math.max(pad, Math.min(maxW - pad, pt.x)) : pt.x;
  const y = Number.isFinite(maxH) && maxH > pad * 2 ? Math.max(pad, Math.min(maxH - pad, pt.y)) : pt.y;
  return { x, y };
}

function buildHandDrawnCirclePath(boxPx, seed, boundsPx = null) {
  if (!boxPx || typeof boxPx !== "object") return "";
  const bx1 = Number(boxPx.x1), by1 = Number(boxPx.y1), bx2 = Number(boxPx.x2), by2 = Number(boxPx.y2);
  if (![bx1, by1, bx2, by2].every(Number.isFinite)) return "";

  const x1 = Math.min(bx1, bx2), x2 = Math.max(bx1, bx2);
  const y1 = Math.min(by1, by2), y2 = Math.max(by1, by2);
  const rng = mulberry32(seed === undefined ? generateMarkerSeed(0) : seed);

  const padX = 14, padY = 10;
  const rx = Math.max(20, (x2 - x1) / 2 + padX);
  const ry = Math.max(15, (y2 - y1) / 2 + padY);
  const cx = (x1 + x2) / 2 + (rng() * 2 - 1) * 3;
  const cy = (y1 + y2) / 2 + (rng() * 2 - 1) * 3;

  const tilt = ((rng() * 2 - 1) * 5) * (Math.PI / 180);
  const cosT = Math.cos(tilt), sinT = Math.sin(tilt);
  const startDeg = rng() < 0.58 ? (200 + rng() * 55) : (285 + rng() * 55);
  const startAngle = startDeg * (Math.PI / 180);
  const dir = rng() < 0.5 ? 1 : -1;
  const turns = 1.06 + rng() * 0.12;
  const sweep = turns * Math.PI * 2;
  const steps = 24 + Math.floor(rng() * 7);

  const a1 = 0.022 + rng() * 0.024, a2 = 0.015 + rng() * 0.022, a3 = 0.008 + rng() * 0.016;
  const p1 = rng() * Math.PI * 2, p2 = rng() * Math.PI * 2, p3 = rng() * Math.PI * 2;
  const tailSign = rng() < 0.5 ? 1 : -1;
  const startTailPx = (5 + rng() * 5) * tailSign;
  const endTailPx = -(5 + rng() * 5) * tailSign;

  const pts = [];
  for (let i = 0; i <= steps; i++) {
    const t = i / steps;
    const ang = startAngle + dir * t * sweep;
    const wobble = 1 + a1 * Math.sin(ang + p1) + a2 * Math.sin(2 * ang + p2) + a3 * Math.sin(3 * ang + p3);
    let tailRadial = 0;
    if (t < 0.18) { const k = 1 - (t / 0.18); tailRadial = startTailPx * k * k; }
    else if (t > 0.82) { const k = (t - 0.82) / 0.18; tailRadial = endTailPx * k * k; }
    const ex = Math.cos(ang) * (rx * wobble + tailRadial);
    const ey = Math.sin(ang) * (ry * wobble + tailRadial);
    pts.push(clampPtToBounds({ x: cx + ex * cosT - ey * sinT, y: cy + ex * sinT + ey * cosT }, boundsPx));
  }
  return buildCatmullRomOpenPath(pts, 0.5);
}

function buildHandDrawnContourPath(pointsPx, seed, boundsPx = null) {
  if (!Array.isArray(pointsPx) || pointsPx.length < 4) return "";
  const base = pointsPx
    .filter((p) => p && Number.isFinite(Number(p.x)) && Number.isFinite(Number(p.y)))
    .map((p) => ({ x: Number(p.x), y: Number(p.y) }));
  if (base.length < 4) return "";

  const rng = mulberry32(seed === undefined ? generateMarkerSeed(1) : seed);
  const n = base.length;
  let cx = 0, cy = 0;
  for (const p of base) { cx += p.x; cy += p.y; }
  cx /= n; cy /= n;

  const startIdx = Math.floor(rng() * n);
  const dir = rng() < 0.5 ? 1 : -1;
  const overlapCount = Math.max(1, Math.min(3, Math.round(n * 0.12)));
  const totalCount = n + overlapCount + 1;
  const ph1 = rng() * Math.PI * 2, ph2 = rng() * Math.PI * 2;
  const wobbleAmp = 2.0 + rng() * 1.5;
  const tailSign = rng() < 0.5 ? 1 : -1;
  const tailSpread = 4.2 + rng() * 3.2;

  const pts = [];
  for (let i = 0; i < totalCount; i++) {
    const idx = ((startIdx + dir * i) % n + n) % n;
    const src = base[idx];
    const t = i / Math.max(1, totalCount - 1);
    const vx = src.x - cx, vy = src.y - cy;
    const vLen = Math.hypot(vx, vy) || 1;
    const nx = vx / vLen, ny = vy / vLen;
    const handWave = wobbleAmp * (0.65 * Math.sin(t * Math.PI * 4 + ph1) + 0.35 * Math.sin(t * Math.PI * 6 + ph2));
    let tailOff = 0;
    if (i === 0) tailOff = tailSpread * tailSign;
    else if (i === totalCount - 1) tailOff = -tailSpread * tailSign;
    else if (i === totalCount - 2) tailOff = -tailSpread * 0.45 * tailSign;
    pts.push(clampPtToBounds({
      x: src.x + nx * (handWave + tailOff) + (rng() * 2 - 1) * 1.1,
      y: src.y + ny * (handWave + tailOff) + (rng() * 2 - 1) * 1.1
    }, boundsPx));
  }
  return buildCatmullRomOpenPath(pts, 0.5);
}

// ==================== ПАМЯТЬ СЕССИИ И ТАРИФИКАЦИЯ ====================

function createSessionStore({ maxPairs = SESSION_MAX_PAIRS, ttlMs = SESSION_IDLE_TTL_MS, nowFn = () => Date.now() } = {}) {
  let activeProcess = "";
  let lastActivityAt = 0;
  let messages = [];

  function checkReset(processName) {
    const procKey = normalizeProcessKey(processName);
    const now = Number(nowFn()) || Date.now();
    const expired = lastActivityAt > 0 && (now - lastActivityAt) > ttlMs;
    const switched = Boolean(activeProcess && procKey && procKey !== activeProcess);
    if (expired || switched) {
      messages = [];
      activeProcess = procKey;
      lastActivityAt = 0;
      return true;
    }
    if (!activeProcess && procKey) activeProcess = procKey;
    return false;
  }

  function getHistory(processName) {
    checkReset(processName);
    return messages.map((m) => ({ role: m.role, text: m.text }));
  }

  function recordTurn(processName, userText, assistantText) {
    const procKey = normalizeProcessKey(processName);
    checkReset(procKey);
    const cleanAns = cleanCopilotResponseText(assistantText);
    if (!cleanAns) return getHistory(procKey);
    const cleanUsr = String(userText || "").replace(/\s+/g, " ").trim().slice(0, 260) || "(вопрос по экрану)";
    if (procKey) activeProcess = procKey;
    lastActivityAt = Number(nowFn()) || Date.now();
    messages.push({ role: "user", text: cleanUsr });
    messages.push({ role: "assistant", text: cleanAns });
    const cap = Math.max(2, Number(maxPairs) * 2);
    if (messages.length > cap) messages = messages.slice(messages.length - cap);
    return getHistory(procKey);
  }

  function clear() {
    activeProcess = "";
    lastActivityAt = 0;
    messages = [];
  }

  function getState() {
    return {
      processName: activeProcess,
      lastActivityAt,
      pairCount: Math.floor(messages.length / 2),
      messages: messages.map((m) => ({ ...m }))
    };
  }

  return { getHistory, recordTurn, clear, getState };
}

function estimateCostRubFromUsage(usage, modelId = "") {
  if (!usage || typeof usage !== "object") return 0;
  if (typeof usage.cost === "number" && Number.isFinite(usage.cost) && usage.cost >= 0) {
    return Math.round(usage.cost * 100000) / 100000;
  }
  const promptTok = Number(usage.prompt_tokens) || 0;
  const compTok = Number(usage.completion_tokens) || 0;
  if (!promptTok && !compTok) return 0;
  const m = String(modelId || "").toLowerCase();
  let inPerM = 27, outPerM = 160;
  if (m.includes("qwen3-vl-235b")) { inPerM = 21.3; outPerM = 93.7; }
  else if (m.includes("qwen3-vl-30b")) { inPerM = 15.97; outPerM = 63.89; }
  else if (m.includes("gemini-3.8-flash")) { inPerM = 95; outPerM = 570; }
  else if (m.includes("gemini-3.1-pro")) { inPerM = 240; outPerM = 1440; }
  else if (m.includes("gemini-3-flash")) { inPerM = 53.24; outPerM = 319.43; }
  else if (m.includes("gpt-4o-mini-transcribe")) { inPerM = 133.1; outPerM = 532.4; }
  else if (m.includes("gemini-3.1-flash-lite")) { inPerM = 22; outPerM = 130; }
  const est = (promptTok * inPerM + compTok * outPerM) / 1e6;
  return Math.round(est * 100000) / 100000;
}

// ==================== БЫСТРЫЙ ГОЛОСОВОЙ STT (/audio/transcriptions + ФОЛЛБЭК) ====================

function resolveTranscriptionsUrl(baseUrl = DEFAULT_ROUTER_URL) {
  const clean = String(baseUrl || DEFAULT_ROUTER_URL).trim();
  if (/\/audio\/transcriptions\/?$/i.test(clean)) return clean;
  if (/\/chat\/completions\/?$/i.test(clean)) {
    return clean.replace(/\/chat\/completions\/?$/i, "/audio/transcriptions");
  }
  return `${clean.replace(/\/+$/, "")}/audio/transcriptions`;
}

function cleanSttTranscriptText(raw) {
  let s = String(raw || "").replace(/\s+/g, " ").trim();
  if (!s) return "";
  s = s.replace(/^["«„“'\s]+|["»“”'\s]+$/g, "").trim();
  if (!s || /^\[?EMPTY\]?$/i.test(s)) return "";
  return s;
}

function estimateSttCostRub(data, sttModel, wavBytesLen) {
  const usage = data && data.usage;
  if (usage && typeof usage.cost === "number" && Number.isFinite(usage.cost) && usage.cost > 0) {
    return Math.round(usage.cost * 100000) / 100000;
  }
  const byTok = estimateCostRubFromUsage(usage, sttModel);
  if (byTok > 0) return byTok;
  const durSec = Math.max(1, (Number(wavBytesLen) || 0) / 32000);
  return Math.round(Math.max(0.005, durSec * 0.005) * 100000) / 100000;
}

async function transcribeAudioFallback({
  apiKey,
  baseUrl = DEFAULT_ROUTER_URL,
  audioBase64,
  audioFormat = "wav",
  signal = null,
  fetchFn = globalThis.fetch
} = {}) {
  const cleanAudio = String(audioBase64 || "").trim();
  if (!cleanAudio) return { ok: false, text: "", costRub: 0, error: "Пустое аудио" };
  const t0 = Date.now();
  let fmt = String(audioFormat || "wav").trim().toLowerCase();
  if (fmt === "oga" || fmt === "opus") fmt = "ogg";
  if (!["wav", "mp3", "ogg", "m4a", "aac", "flac", "webm"].includes(fmt)) fmt = "wav";
  const mimeMap = { wav: "audio/wav", mp3: "audio/mpeg", ogg: "audio/ogg", flac: "audio/flac", webm: "audio/webm", m4a: "audio/mp4", aac: "audio/aac" };
  const sttMime = mimeMap[fmt] || "audio/wav";
  const wavBytes = Buffer.from(cleanAudio, "base64");
  const transcriptionsUrl = resolveTranscriptionsUrl(baseUrl);

  let lastErr = "";
  for (const sttModel of STT_TRANSCRIPTION_MODELS) {
    if (signal && signal.aborted) {
      return { ok: false, text: "", costRub: 0, ms: Date.now() - t0, error: "Отменено" };
    }
    try {
      const form = new FormData();
      form.append("file", new Blob([wavBytes], { type: sttMime }), `speech.${fmt}`);
      form.append("model", sttModel);
      form.append("language", "ru");
      const res = await fetchFn(transcriptionsUrl, {
        method: "POST",
        headers: { Authorization: `Bearer ${apiKey}` },
        body: form,
        signal
      });
      if (res && res.status === 401) {
        return { ok: false, httpStatus: 401, text: "", costRub: 0, ms: Date.now() - t0, error: "STT HTTP 401: Неверный API-ключ" };
      }
      if (res && res.ok) {
        const data = await res.json().catch(() => ({}));
        const rawTxt = (data && typeof data.text === "string" && data.text)
          || (data && data.choices && data.choices[0] && data.choices[0].message && data.choices[0].message.content)
          || "";
        const txt = cleanSttTranscriptText(rawTxt);
        const costRub = estimateSttCostRub(data, sttModel, wavBytes.length);
        if (txt) return { ok: true, text: txt, costRub, ms: Date.now() - t0, modelUsed: sttModel, via: "audio_transcriptions" };
        return { ok: false, empty: true, text: "", costRub, ms: Date.now() - t0, modelUsed: sttModel, error: "Тишина или пустая речь" };
      }
      const eTxt = res ? await res.text().catch(() => "") : "No response";
      lastErr = `STT ${sttModel} HTTP ${res ? res.status : 0}: ${eTxt.slice(0, 140)}`;
    } catch (err) {
      if (signal && signal.aborted) {
        return { ok: false, text: "", costRub: 0, ms: Date.now() - t0, error: "Отменено" };
      }
      lastErr = err && err.message ? err.message : String(err);
    }
  }

  if (signal && signal.aborted) {
    return { ok: false, text: "", costRub: 0, ms: Date.now() - t0, error: "Отменено" };
  }
  try {
    const body = {
      model: STT_CHAT_FALLBACK_MODEL,
      stream: false,
      temperature: 0,
      max_tokens: 120,
      reasoning: { enabled: false },
      messages: [
        {
          role: "user",
          content: [
            { type: "input_audio", input_audio: { data: cleanAudio, format: fmt } },
            { type: "text", text: "Расшифруй речь на русском языке точно, без комментариев и кавычек. Если тишина или шум — выведи строго [EMPTY]." }
          ]
        }
      ]
    };
    const resFb = await fetchFn(baseUrl, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${apiKey}` },
      body: JSON.stringify(body),
      signal
    });
    if (resFb && resFb.ok) {
      const dataFb = await resFb.json().catch(() => ({}));
      const rawFb = dataFb && dataFb.choices && dataFb.choices[0] && dataFb.choices[0].message && dataFb.choices[0].message.content || "";
      const txtFb = cleanSttTranscriptText(rawFb);
      const costFb = estimateSttCostRub(dataFb, STT_CHAT_FALLBACK_MODEL, wavBytes.length);
      return { ok: Boolean(txtFb), text: txtFb, costRub: costFb, ms: Date.now() - t0, modelUsed: STT_CHAT_FALLBACK_MODEL, via: "chat_completions_fallback" };
    }
    const eFb = resFb ? await resFb.text().catch(() => "") : "No response";
    lastErr = `STT fallback HTTP ${resFb ? resFb.status : 0}: ${eFb.slice(0, 140)}`;
  } catch (err) {
    lastErr = err && err.message ? err.message : String(err);
  }
  return { ok: false, text: "", costRub: 0, ms: Date.now() - t0, error: lastErr || "Не удалось распознать речь" };
}

// ==================== УНИВЕРСАЛЬНЫЙ ВИЗУАЛЬНЫЙ МИНИ-АГЕНТ (4 ИНСТРУМЕНТА-ГЛАЗА + RESPOND) ====================

function buildCopilotToolsSchema(modelId = DEFAULT_COPILOT_SNIPER_MODEL, { respondOnly = false } = {}) {
  const spec = getGroundingCoordSpec(modelId);
  const boxField = spec.field;
  const boxDesc = spec.yFirst
    ? "Bounding box [ymin, xmin, ymax, xmax] as 4 integers 0..1000 (Y FIRST, then X)."
    : "Bounding box [xmin, ymin, xmax, ymax] as 4 integers 0..1000 (X FIRST, then Y).";
  const boxSchema = {
    type: "array",
    items: { type: "integer" },
    minItems: 4,
    maxItems: 4,
    description: boxDesc
  };

  const respondTool = {
    type: "function",
    function: {
      name: "respond",
      description: "Finish and deliver the final Russian answer to the user, optionally highlighting ALL requested/relevant locations on screen (0 to 8 markers). Use whenever you want to highlight anything on screen, confirm a visual check, or ask a polite clarifying question.",
      parameters: {
        type: "object",
        properties: {
          answer: {
            type: "string",
            description: "Concise, helpful plain-text answer in Russian (1-3 short sentences, no markdown/asterisks/bullets)."
          },
          markers: {
            type: "array",
            maxItems: 8,
            description: "All target locations to highlight simultaneously on screen. Omit or leave empty if nothing needs highlighting or target is genuinely absent.",
            items: {
              type: "object",
              properties: {
                label: { type: "string", description: "Short Russian label (1-4 words) shown next to the highlight." },
                kind: { type: "string", enum: ["word", "object"], description: "'word' for text/buttons/UI labels, 'object' for physical/visual objects, items, icons, or visual differences." },
                [boxField]: { ...boxSchema, description: `${boxDesc} Interpreted inside crop_id if crop_id is set, otherwise inside the full frame.` },
                crop_id: { type: "string", description: "Optional crop id (e.g. 'region_1') from inspect_regions; when provided, coordinates are 0..1000 inside that zoomed crop for sub-pixel accuracy." },
                diff_id: { type: "integer", description: "Optional candidate number (1..6) from compare_regions for pixel-exact highlight of a verified difference." },
                side: { type: "string", enum: ["a", "b"], description: "Which region side ('b' default, or 'a') to highlight when diff_id is used." },
                ocr_id: { type: "integer", description: "Optional match id from search_screen_text for pixel-exact text highlight." },
                ui_id: { type: "integer", description: "Optional control id from inspect_ui_elements for pixel-exact Windows UI highlight." }
              },
              required: ["label"]
            }
          },
          needs_clarification: {
            type: "boolean",
            description: "Set true ONLY when essential information is genuinely missing from the screen and you are asking the user 1 short clarifying question."
          }
        },
        required: ["answer"]
      }
    }
  };

  if (respondOnly) return [respondTool];

  return [
    {
      type: "function",
      function: {
        name: "inspect_regions",
        description: "Zoom into 1 to 4 arbitrary regions of the screen in lossless PNG detail (auto-brightens dark areas). Use for small/dark/crowded details, tiny text or code, quest/icon panels, or verifying objects before highlighting.",
        parameters: {
          type: "object",
          properties: {
            regions: {
              type: "array",
              minItems: 1,
              maxItems: 4,
              items: {
                type: "object",
                properties: {
                  label: { type: "string", description: "Short description of what you are zooming into." },
                  [boxField]: boxSchema
                },
                required: [boxField]
              }
            }
          },
          required: ["regions"]
        }
      }
    },
    {
      type: "function",
      function: {
        name: "compare_regions",
        description: "Locally compare any two regions of the screen (0 cost, auto-aligns slight pixel shifts) and return top visual difference candidates (#1..#6) plus a zoomed lossless side-by-side contact sheet PNG (A left, B right) so YOU can inspect and reject already-marked circles, borders, or UI artifacts.",
        parameters: {
          type: "object",
          properties: {
            region_a: { ...boxSchema, description: `First region to compare. ${boxDesc}` },
            region_b: { ...boxSchema, description: `Second region to compare. ${boxDesc}` },
            ignore_regions: {
              type: "array",
              maxItems: 16,
              description: "Optional list of boxes (in full frame coords) to mask out before diffing (e.g., already-found circles, counters, UI bars).",
              items: boxSchema
            },
            max_candidates: { type: "integer", minimum: 1, maximum: 6, description: "Max difference candidates to return (default 6)." }
          },
          required: ["region_a", "region_b"]
        }
      }
    },
    {
      type: "function",
      function: {
        name: "search_screen_text",
        description: "Instant 0-cost search in the full-resolution Windows OCR index of the screen (supports Russian stems & English). Omit query and pass region to read lines inside an area. Returns pixel-accurate ocr_id and boxes.",
        parameters: {
          type: "object",
          properties: {
            query: { type: "string", description: "Word, phrase, identifier, or number to locate (optional if region is provided to read text lines)." },
            region: { ...boxSchema, description: `Optional filter area. ${boxDesc}` },
            max_hits: { type: "integer", minimum: 1, maximum: 12, description: "Max hits to return (default 8)." }
          }
        }
      }
    },
    {
      type: "function",
      function: {
        name: "inspect_ui_elements",
        description: "Instant 0-cost lookup of Windows UI Automation controls (buttons, menus, tabs, inputs, checkboxes) in the active desktop app window. Returns pixel-accurate ui_id and boxes.",
        parameters: {
          type: "object",
          properties: {
            query: { type: "string", description: "Optional filter by button/control name or type." },
            region: { ...boxSchema, description: `Optional filter area. ${boxDesc}` }
          }
        }
      }
    },
    respondTool
  ];
}

function buildUniversalCopilotSystemPrompt({
  modelId = DEFAULT_COPILOT_SNIPER_MODEL,
  gameTitle = "",
  processName = "",
  hasExcludedMask = false,
  hasPendingClarification = false,
  retryHint = ""
} = {}) {
  const spec = getGroundingCoordSpec(modelId);
  const cleanTitle = String(gameTitle || "").replace(/\s+/g, " ").trim().slice(0, 120);
  const cleanProc = String(processName || "").replace(/\s+/g, " ").trim().slice(0, 64);
  const ctxLine = cleanTitle && cleanProc
    ? `Active window: "${cleanTitle}" (${cleanProc}).`
    : (cleanTitle ? `Active window: "${cleanTitle}".` : (cleanProc ? `Active process: ${cleanProc}.` : "Active Windows screen."));

  return [
    "<role>",
    "You are Vektor Copilot — a fast, universal visual assistant on Windows that works seamlessly across ANY game, puzzle, browser, IDE, spreadsheet, document, or desktop app without Alt+Tab.",
    ctxLine,
    "</role>",
    "<workflow>",
    "1. Understand the whole scene first: identify what app/game/document is open, its current state and rules, what is already marked/completed vs still remaining, and what the user truly wants.",
    "2. FAST 1-STEP PATH (CRITICAL FOR SPEED): If the user asks a general question, explanation, advice, translation, summary, or 'what is this / how to deal with this', AND the relevant info is already legible on the main screenshot — DO NOT call ANY tool (no inspect_regions, no search_screen_text, no respond). Reply IMMEDIATELY in plain Russian text in 1 step! Only call tools or respond(markers) when the user explicitly wants to locate/find/point/highlight something on screen, compare two areas, or when the text/detail needed to answer is genuinely too tiny or too dark to read.",
    "3. Visual tools (max 4 steps, parallel tool calls encouraged — check the [Local tools] hint in the user message to avoid calling unavailable/empty tools):",
    "   - inspect_regions: zoom into 1..4 small, dark, dense, or uncertain areas in lossless PNG (auto-brightens shadows). Use ONLY when details are genuinely too small/dark to read or to confirm a hidden/small object before highlighting.",
    "   - compare_regions: whenever the user wants differences/changes between two visual areas (two halves, images, versions, columns, before/after), call compare_regions on those two regions and pass ignore_regions for any already-marked circles, counters, or UI. Then visually inspect the attached #1..#6 side-by-side contact sheet PNG and keep ONLY real unfound differences (reject already-marked rings/borders/UI).",
    "   - search_screen_text: use for exact pixel-accurate lookup of words, phrases, code symbols, numbers, buttons, or menu labels (0 cost). Whenever the user asks to find/point to any named text button or label on screen and OCR is available, ALWAYS call search_screen_text before guessing coordinates.",
    "   - inspect_ui_elements: use for exact pixel-accurate lookup of buttons, tabs, menus, or inputs in standard Windows apps (0 cost).",
    "4. Honesty & completeness:",
    "   - Whenever highlighting on screen, finish with respond() including ALL requested/remaining targets simultaneously in markers (never stop at 1 if multiple were requested and found).",
    "   - Prefer exact references in respond().markers: diff_id (from compare_regions), ocr_id (from search_screen_text), ui_id (from inspect_ui_elements), or crop_id + local box (from inspect_regions) for pixel accuracy.",
    "   - Never highlight HUD/inventory/target-list icons, already-marked/found indicators, or counter labels when the user asks to find things inside the main scene.",
    "   - Never guess or fabricate coordinates when you cannot genuinely see a target: inspect closer first, and if still absent, say so honestly with markers: [] (or ask 1 short clarifying question with needs_clarification: true).",
    hasExcludedMask ? "   - CRITICAL: Areas darkened and crossed out with red X marks are strictly excluded — NEVER return markers inside them." : "",
    hasPendingClarification ? "   - Note: The user's message may be a follow-up answer to your previous clarifying question; use recent conversation context." : "",
    retryHint ? `   - RETRY INSTRUCTION: ${retryHint}` : "",
    "</workflow>",
    "<coordinates>",
    `Coordinate format for all box parameters: ${spec.promptHint}.`,
    "</coordinates>",
    "<style>",
    "Always reply to the user in clear, natural Russian. Be direct and concise (1-3 short sentences, no markdown, no asterisks, no bullet formatting, no filler like 'На скриншоте видно').",
    "</style>"
  ].filter(Boolean).join("\n");
}

function mergeReasoningDetailsDelta(accList, deltaItems) {
  if (!Array.isArray(deltaItems)) return;
  for (const rd of deltaItems) {
    if (!rd || typeof rd !== "object") continue;
    const idx = Number.isFinite(Number(rd.index)) ? Number(rd.index) : accList.length;
    const type = String(rd.type || "reasoning.text");
    let slot = accList.find((x) => x._idx === idx && x.type === type);
    if (!slot) {
      slot = { _idx: idx, type };
      accList.push(slot);
    }
    if (typeof rd.text === "string") slot.text = (slot.text || "") + rd.text;
    if (typeof rd.summary === "string") slot.summary = (slot.summary || "") + rd.summary;
    if (typeof rd.signature === "string" && rd.signature) slot.signature = rd.signature;
    if (typeof rd.data === "string" && rd.data) slot.data = (slot.data || "") + rd.data;
    if (typeof rd.id === "string" && rd.id) slot.id = rd.id;
    if (typeof rd.format === "string" && rd.format) slot.format = rd.format;
  }
}

function finalizeReasoningDetails(accList) {
  if (!Array.isArray(accList) || !accList.length) return undefined;
  return accList.map((item) => {
    const clean = { ...item };
    delete clean._idx;
    return clean;
  });
}

function buildOpenAiMessagesForStep(canonicalTurns, { systemPrompt, stepModel }) {
  const out = [];
  if (systemPrompt) out.push({ role: "system", content: systemPrompt });

  // Индекс последнего user-сообщения с картинками инструментов (старые tool-картинки сжимаем в заметку, чтобы не раздувать токены!)
  let lastToolImgTurnIdx = -1;
  for (let i = 0; i < canonicalTurns.length; i++) {
    if (canonicalTurns[i] && canonicalTurns[i].isToolImages) lastToolImgTurnIdx = i;
  }

  for (let i = 0; i < canonicalTurns.length; i++) {
    const t = canonicalTurns[i];
    if (!t) continue;
    if (t.role === "assistant") {
      const sameModel = Boolean(stepModel && t.modelId && t.modelId === stepModel);
      const msg = {
        role: "assistant",
        content: t.text || (Array.isArray(t.toolCalls) && t.toolCalls.length ? null : "")
      };
      if (Array.isArray(t.toolCalls) && t.toolCalls.length) {
        msg.tool_calls = t.toolCalls.map((tc) => {
          const callObj = {
            id: tc.id,
            type: "function",
            function: {
              name: tc.name,
              arguments: typeof tc.arguments === "string" ? tc.arguments : JSON.stringify(tc.arguments || {})
            }
          };
          if (sameModel && tc.extra_content) callObj.extra_content = tc.extra_content;
          if (sameModel && tc.thought_signature) callObj.thought_signature = tc.thought_signature;
          return callObj;
        });
      }
      if (sameModel && t.reasoningDetails && t.reasoningDetails.length) {
        msg.reasoning_details = t.reasoningDetails;
      }
      out.push(msg);
      continue;
    }

    if (t.role === "tool") {
      out.push({
        role: "tool",
        tool_call_id: t.toolCallId,
        content: String(t.content || "{}")
      });
      continue;
    }

    // role === "user"
    if (t.isToolImages && i < lastToolImgTurnIdx) {
      out.push({
        role: "user",
        content: String(t.compactFallbackText || "[Earlier tool crop images omitted to save context.]")
      });
      continue;
    }

    const parts = [];
    if (Array.isArray(t.images)) {
      for (const im of t.images) {
        if (im && im.url) parts.push({ type: "image_url", image_url: { url: im.url } });
      }
    }
    if (t.inputAudio && t.inputAudio.data) {
      parts.push({
        type: "input_audio",
        input_audio: { data: t.inputAudio.data, format: t.inputAudio.format || "wav" }
      });
    }
    if (t.text) parts.push({ type: "text", text: t.text });
    if (parts.length === 1 && parts[0].type === "text") {
      out.push({ role: "user", content: parts[0].text });
    } else if (parts.length > 0) {
      out.push({ role: "user", content: parts });
    }
  }
  return out;
}

async function runAgentStepStream({
  apiKey,
  baseUrl,
  model,
  messages,
  tools,
  maxTokens = 1200,
  useLowReasoning = true,
  allowLiveTextDelta = false,
  onLiveDelta = null,
  signal = null,
  fetchFn = globalThis.fetch,
  t0 = Date.now()
}) {
  const stepT0 = Date.now();
  const isGemini3NonLite = /^google\/gemini-3(?!.*-lite)/i.test(model);
  const isAnyGemini = /^google\/gemini-/i.test(model);

  const body = {
    model,
    stream: true,
    stream_options: { include_usage: true },
    temperature: 0.15,
    max_tokens: maxTokens,
    messages,
    tools,
    tool_choice: "auto"
  };
  if (useLowReasoning && isGemini3NonLite) {
    body.reasoning = { effort: "low" };
  } else if (isAnyGemini) {
    body.reasoning = { enabled: false };
  }

  let res;
  try {
    res = await fetchFn(baseUrl, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${apiKey}` },
      body: JSON.stringify(body),
      signal
    });
  } catch (err) {
    return { ok: false, httpStatus: 0, text: "", toolCalls: [], costRub: 0, ms: Date.now() - stepT0, error: err && err.message ? err.message : String(err) };
  }

  if (!res || !res.ok) {
    const errText = res ? await res.text().catch(() => "") : "No response";
    return { ok: false, httpStatus: res ? res.status : 0, text: "", toolCalls: [], costRub: 0, ms: Date.now() - stepT0, error: errText.slice(0, 260) || `HTTP ${res ? res.status : 0}` };
  }

  // Поддержка как SSE-стрима (боевой RouterAI), так и обычного JSON-ответа (например, провайдер/мок без stream)
  const contentType = res.headers && typeof res.headers.get === "function" ? String(res.headers.get("content-type") || "") : "";
  const hasReader = Boolean(res.body && typeof res.body.getReader === "function") && !/application\/json/i.test(contentType);

  if (!hasReader) {
    const data = await res.json().catch(() => ({}));
    const msg = data && data.choices && data.choices[0] && data.choices[0].message ? data.choices[0].message : {};
    const text = String(msg.content || "");
    const rawTcs = Array.isArray(msg.tool_calls) ? msg.tool_calls : [];
    const toolCalls = rawTcs.map((tc, idx) => ({
      id: String(tc.id || `call_${Date.now()}_${idx}`),
      name: String((tc.function && tc.function.name) || tc.name || ""),
      arguments: typeof (tc.function && tc.function.arguments) === "string"
        ? tc.function.arguments
        : JSON.stringify((tc.function && tc.function.arguments) || {}),
      extra_content: tc.extra_content || undefined,
      thought_signature: tc.thought_signature || undefined
    })).filter((tc) => tc.name);
    const reasoningDetails = Array.isArray(msg.reasoning_details) && msg.reasoning_details.length ? msg.reasoning_details : undefined;
    const costRub = estimateCostRubFromUsage(data && data.usage, model);
    return {
      ok: Boolean(text.trim() || toolCalls.length),
      httpStatus: res.status,
      text,
      toolCalls,
      reasoningDetails,
      streamedLive: false,
      ttftMs: Date.now() - t0,
      usage: data && data.usage,
      costRub,
      ms: Date.now() - stepT0,
      error: (text.trim() || toolCalls.length) ? "" : "Пустой ответ от модели"
    };
  }

  let fullText = "";
  let ttftMs = -1;
  let usage = null;
  const tcMap = new Map();
  const rdAcc = [];
  let sawAnyToolCall = false;
  let streamedLive = false;
  let pendingLiveBuf = "";

  const reader = res.body.getReader();
  const dec = new TextDecoder("utf-8");
  let buf = "";

  while (true) {
    const { value, done } = await reader.read();
    if (done) break;
    buf += dec.decode(value, { stream: true });
    let nl;
    while ((nl = buf.indexOf("\n")) !== -1) {
      const line = buf.slice(0, nl).trim();
      buf = buf.slice(nl + 1);
      if (!line.startsWith("data:")) continue;
      const payload = line.slice(5).trim();
      if (!payload || payload === "[DONE]") continue;
      try {
        const obj = JSON.parse(payload);
        if (obj.usage) usage = obj.usage;
        const delta = obj.choices && obj.choices[0] && obj.choices[0].delta;
        if (!delta) continue;

        if (Array.isArray(delta.reasoning_details) && delta.reasoning_details.length) {
          mergeReasoningDetailsDelta(rdAcc, delta.reasoning_details);
        }

        if (Array.isArray(delta.tool_calls) && delta.tool_calls.length) {
          sawAnyToolCall = true;
          for (const dtc of delta.tool_calls) {
            if (!dtc || typeof dtc !== "object") continue;
            const idx = Number.isFinite(Number(dtc.index)) ? Number(dtc.index) : tcMap.size;
            let slot = tcMap.get(idx);
            if (!slot) {
              slot = { id: "", name: "", arguments: "", extra_content: undefined, thought_signature: undefined };
              tcMap.set(idx, slot);
            }
            if (dtc.id) slot.id = String(dtc.id);
            if (dtc.extra_content) slot.extra_content = dtc.extra_content;
            if (dtc.thought_signature) slot.thought_signature = dtc.thought_signature;
            if (dtc.function && typeof dtc.function === "object") {
              if (dtc.function.name) slot.name += String(dtc.function.name);
              if (typeof dtc.function.arguments === "string") slot.arguments += dtc.function.arguments;
            }
          }
        }

        if (typeof delta.content === "string" && delta.content) {
          fullText += delta.content;
          if (allowLiveTextDelta && !sawAnyToolCall && typeof onLiveDelta === "function") {
            pendingLiveBuf += delta.content;
            // Начинаем живой вывод как только накопили >= 36 символов чистой прозы без tool_calls (отсекает микро-префиксы)
            if (streamedLive || pendingLiveBuf.length >= 36) {
              if (ttftMs < 0) ttftMs = Date.now() - t0;
              streamedLive = true;
              const chunkToEmit = pendingLiveBuf;
              pendingLiveBuf = "";
              try { onLiveDelta(chunkToEmit, fullText); } catch (_) {}
            }
          }
        }
      } catch (_) {}
    }
  }

  const toolCalls = Array.from(tcMap.entries())
    .sort((a, b) => a[0] - b[0])
    .map(([idx, tc]) => ({
      id: tc.id || `call_${Date.now()}_${idx}`,
      name: String(tc.name || "").trim(),
      arguments: tc.arguments || "{}",
      extra_content: tc.extra_content,
      thought_signature: tc.thought_signature
    }))
    .filter((tc) => tc.name);

  if (allowLiveTextDelta && !toolCalls.length && pendingLiveBuf && typeof onLiveDelta === "function") {
    if (ttftMs < 0) ttftMs = Date.now() - t0;
    streamedLive = true;
    try { onLiveDelta(pendingLiveBuf, fullText); } catch (_) {}
    pendingLiveBuf = "";
  }

  const costRub = estimateCostRubFromUsage(usage, model);
  return {
    ok: Boolean(fullText.trim() || toolCalls.length),
    httpStatus: res.status,
    text: fullText,
    toolCalls,
    reasoningDetails: finalizeReasoningDetails(rdAcc),
    streamedLive,
    ttftMs: ttftMs >= 0 ? ttftMs : (Date.now() - t0),
    usage,
    costRub,
    ms: Date.now() - stepT0,
    error: (fullText.trim() || toolCalls.length) ? "" : "Пустой ответ от модели"
  };
}

function safeParseToolArgs(rawArgs) {
  if (rawArgs && typeof rawArgs === "object" && !Array.isArray(rawArgs)) return rawArgs;
  const s = String(rawArgs || "").trim();
  if (!s) return {};
  try {
    const parsed = JSON.parse(s);
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) return parsed;
  } catch (_) {}
  const bIdx = s.indexOf("{");
  if (bIdx >= 0) {
    let depth = 0, inStr = false, esc = false;
    for (let i = bIdx; i < s.length; i++) {
      const ch = s[i];
      if (inStr) {
        if (esc) esc = false;
        else if (ch === "\\") esc = true;
        else if (ch === '"') inStr = false;
        continue;
      }
      if (ch === '"') inStr = true;
      else if (ch === "{") depth++;
      else if (ch === "}" && --depth === 0) {
        try {
          const p = JSON.parse(s.slice(bIdx, i + 1));
          if (p && typeof p === "object") return p;
        } catch (_) {}
        break;
      }
    }
  }
  return {};
}

/**
 * Единый универсальный визуальный мини-агент ИИ-штурмана (1–4 шага, параллельные вызовы инструментов).
 * Работает на любых играх, головоломках, браузерах, IDE, таблицах и десктоп-программах без хардкода жанров.
 */
async function runUniversalCopilotAgent({
  apiKey,
  baseUrl = DEFAULT_ROUTER_URL,
  model = DEFAULT_COPILOT_SNIPER_MODEL,
  sniperModelSetting = DEFAULT_COPILOT_SNIPER_SETTING,
  gameTitle = "",
  processName = "",
  history = [],
  question = "",
  audioBase64 = "",
  audioFormat = "wav",
  imageBase64 = "",
  fullPngBuffer = null,
  workingImage = null,
  displayPhysRect = null,
  workRectPhys = null,
  ocrItems = [],
  ocrPromise = null,
  uiTreeData = null,
  uiTreePromise = null,
  excludedDisplayBoxes = [],
  pendingClarification = null,
  retryHint = "",
  maxSteps = DEFAULT_AGENT_MAX_STEPS,
  timeoutMs = DEFAULT_AGENT_TIMEOUT_MS,
  maxCostRub = DEFAULT_AGENT_MAX_COST_RUB,
  signal = null,
  onDelta = null,
  onStatus = null,
  onTranscript = null,
  onMarkers = null,
  fetchFn = globalThis.fetch,
  imageOps = null,
  nativeImage = null
} = {}) {
  const key = String(apiKey || "").trim();
  if (!key) {
    return { ok: false, found: false, markers: [], error: "Не указан API-ключ RouterAI. Подключите ключ в Настройках.", aborted: false, costRub: 0, stages: [] };
  }
  const imgOps = imageOps || require("./copilot-image.js");
  const t0 = Date.now();
  const hardLimitMs = Math.max(5000, Number(timeoutMs) || DEFAULT_AGENT_TIMEOUT_MS);
  const stepCap = Math.max(1, Math.min(6, Number(maxSteps) || DEFAULT_AGENT_MAX_STEPS));
  const costCap = Math.max(0.2, Number(maxCostRub) || DEFAULT_AGENT_MAX_COST_RUB);

  const localAc = new AbortController();
  let timedOut = false;
  const onExtAbort = () => { try { localAc.abort(); } catch (_) {} };
  if (signal) {
    if (signal.aborted) return { ok: false, found: false, markers: [], aborted: true, error: "Отменено", costRub: 0, stages: [] };
    signal.addEventListener("abort", onExtAbort, { once: true });
  }
  const hardTimer = setTimeout(() => {
    timedOut = true;
    try { localAc.abort(); } catch (_) {}
  }, hardLimitMs);

  const emitStatus = (s) => {
    if (typeof onStatus === "function" && !localAc.signal.aborted) {
      try { onStatus(s); } catch (_) {}
    }
  };

  const primaryModel = sniperModelSetting
    ? resolveSniperModel(sniperModelSetting)
    : resolveCopilotModel(model);
  const fallbackModel = primaryModel !== FALLBACK_COPILOT_SNIPER_MODEL
    ? FALLBACK_COPILOT_SNIPER_MODEL
    : DEFAULT_COPILOT_SNIPER_MODEL;

  const dispSize = (displayPhysRect && displayPhysRect.width > 0 && displayPhysRect.height > 0)
    ? { width: displayPhysRect.width, height: displayPhysRect.height }
    : (workingImage && workingImage.displayPhysSize && workingImage.displayPhysSize.width > 0)
      ? workingImage.displayPhysSize
      : { width: 1920, height: 1080 };
  const activeWorkRect = (workRectPhys && workRectPhys.width > 0 && workRectPhys.height > 0)
    ? workRectPhys
    : (workingImage && workingImage.workRectPhys && workingImage.workRectPhys.width > 0)
      ? workingImage.workRectPhys
      : { x: 0, y: 0, width: dispSize.width, height: dispSize.height };

  const excludedList = Array.isArray(excludedDisplayBoxes)
    ? excludedDisplayBoxes.filter((b) => b && typeof b === "object")
    : [];

  // Если переданы excludedDisplayBoxes (например, при Alt+Shift+R) и есть fullPngBuffer — рисуем красные кресты на рабочем кадре
  let activeImg = workingImage;
  if (excludedList.length > 0 && fullPngBuffer && fullPngBuffer.length && typeof imgOps.prepareCopilotWorkingImage === "function") {
    const masked = imgOps.prepareCopilotWorkingImage({
      fullPngBuffer,
      cropRectPhys: activeWorkRect,
      displayPhysSize: dispSize,
      maxWidth: 1920,
      jpegQuality: 88,
      excludedDisplayBoxes1000: excludedList,
      applyShadowLift: true,
      nativeImage
    });
    if (masked && masked.ok && masked.imageBase64) activeImg = masked;
  }

  const cleanImgB64 = String((activeImg && activeImg.imageBase64) || imageBase64 || "")
    .replace(/^data:image\/[a-z+.-]+;base64,/i, "")
    .trim();
  const activeImgMime = (activeImg && activeImg.mime) || "image/jpeg";
  const activeImgSize = (activeImg && activeImg.imgSize) || null;
  const cleanQ = String(question || "").replace(/\s+/g, " ").trim();
  const cleanAudio = cleanQ ? "" : String(audioBase64 || "").trim();

  if (!cleanImgB64 && !cleanQ && !cleanAudio) {
    clearTimeout(hardTimer);
    if (signal) try { signal.removeEventListener("abort", onExtAbort); } catch (_) {}
    return { ok: false, found: false, markers: [], aborted: false, error: "Нет ни скриншота, ни вопроса для анализа.", costRub: 0, stages: [] };
  }

  // Ленивые загрузчики фонового OCR и UIA (0 мс ожидания если инструмент не нужен!)
  let currentOcr = Array.isArray(ocrItems) ? ocrItems : [];
  const waitOcr = async (ms = 650) => {
    if (currentOcr.length > 0 || !ocrPromise) return currentOcr;
    try {
      const w = await Promise.race([ocrPromise, new Promise((r) => setTimeout(() => r(null), ms))]);
      if (Array.isArray(w) && w.length) currentOcr = w;
      else if (w && Array.isArray(w.items) && w.items.length) currentOcr = w.items;
    } catch (_) {}
    return currentOcr;
  };
  const getOcrInFrame = (items) => {
    if (!Array.isArray(items) || !items.length) return [];
    if (activeWorkRect.x === 0 && activeWorkRect.y === 0 && activeWorkRect.width === dispSize.width && activeWorkRect.height === dispSize.height) {
      return items.map((it) => {
        const b = it && it.box && typeof it.box === "object" ? it.box : it;
        return b ? { text: it.text, x1: b.x1, y1: b.y1, x2: b.x2, y2: b.y2, displayBox: { x1: b.x1, y1: b.y1, x2: b.x2, y2: b.y2 } } : null;
      }).filter(Boolean);
    }
    return items.map((it) => {
      const b = it && it.box && typeof it.box === "object" ? it.box : it;
      const mapped = imgOps.mapDisplayBoxToSubRect1000(b, activeWorkRect, dispSize);
      return mapped ? { text: it.text, ...mapped, displayBox: { x1: b.x1, y1: b.y1, x2: b.x2, y2: b.y2 } } : null;
    }).filter(Boolean);
  };

  let currentUi = uiTreeData || null;
  const waitUi = async (ms = 500) => {
    if (currentUi || !uiTreePromise) return currentUi;
    try {
      const w = await Promise.race([uiTreePromise, new Promise((r) => setTimeout(() => r(null), ms))]);
      if (w && w.byId) currentUi = w;
    } catch (_) {}
    return currentUi;
  };

  // Реестры точных ссылок от инструментов текущего запуска
  const cropRegistry = new Map(); // "region_1" -> { cropRectPhys, imgSize, label }
  let nextCropSeq = 1;
  const diffRegistry = new Map(); // 1 -> { boxA_display1000, boxB_display1000, ... }
  let nextDiffSeq = 1;
  const ocrRegistry = new Map();  // 1 -> { text, displayBox }
  let nextOcrSeq = 1;

  const stages = [];
  let totalCostRub = 0;
  let activeModel = primaryModel;
  let anyLiveStreamed = false;
  let firstTtftMs = -1;
  const addCost = (c) => {
    if (typeof c === "number" && Number.isFinite(c) && c > 0) {
      totalCostRub = Math.round((totalCostRub + c) * 100000) / 100000;
    }
  };

  // Начальная история (только текстовая сессионная память + текущий кадр + запрос)
  const canonicalTurns = [];
  const safeHist = Array.isArray(history) ? history.slice(-SESSION_MAX_PAIRS * 2) : [];
  for (const h of safeHist) {
    if (!h || (h.role !== "user" && h.role !== "assistant")) continue;
    const txt = String(h.text || "").trim();
    if (!txt) continue;
    canonicalTurns.push({ role: h.role, text: txt });
  }

  // Короткая 1-строчная подсказка доступности 0₽-инструментов (мгновенно даёт модели выбрать верный инструмент с 1-го шага!)
  const toolAvailParts = [];
  if (fullPngBuffer && fullPngBuffer.length) toolAvailParts.push("inspect_regions (ready)", "compare_regions (ready)");
  if (currentUi && Array.isArray(currentUi.items) && currentUi.items.length) {
    toolAvailParts.push(`inspect_ui_elements (${currentUi.items.length} Windows controls ready)`);
  } else if (uiTreePromise) {
    toolAvailParts.push("inspect_ui_elements (checking desktop window)");
  }
  if (currentOcr.length > 0) {
    toolAvailParts.push(`search_screen_text (${currentOcr.length} OCR words ready)`);
  } else if (ocrPromise) {
    toolAvailParts.push("search_screen_text (OCR indexing)");
  }
  const availHintLine = toolAvailParts.length ? `[Local tools: ${toolAvailParts.join(", ")}]\n` : "";

  const userPromptText = cleanQ
    ? `${availHintLine}User request: ${cleanQ}`
    : (cleanAudio
        ? `${availHintLine}Answer the user's spoken request about this screen.`
        : `${availHintLine}The user did not ask a specific question. Look at the screen and immediately give the single most useful practical tip for what is happening right now.`);

  canonicalTurns.push({
    role: "user",
    text: userPromptText,
    images: cleanImgB64 ? [{ url: `data:${activeImgMime};base64,${cleanImgB64}` }] : [],
    inputAudio: cleanAudio ? { data: cleanAudio, format: String(audioFormat || "wav").toLowerCase() } : undefined
  });

  // Исполнитель одного вызова инструмента
  const executeToolCall = async (tc, stepModel) => {
    const toolT0 = Date.now();
    const args = safeParseToolArgs(tc.arguments);
    const spec = getGroundingCoordSpec(stepModel);

    if (tc.name === "inspect_regions") {
      emitStatus("Приближаю участки экрана…");
      const rawRegs = Array.isArray(args.regions) ? args.regions.slice(0, 4) : [];
      const parsedRegs = [];
      for (const r of rawRegs) {
        const rawB = (r && (r[spec.field] || r.box_2d || r.bbox_2d || r.box)) || r;
        const box1000 = parseNativeModelBox(rawB, stepModel, activeImgSize, { rejectFullScreen: false });
        if (box1000) {
          parsedRegs.push({ label: String((r && r.label) || "").slice(0, 48), box1000 });
        }
      }
      if (!parsedRegs.length) {
        stages.push({ stage: "tool:inspect_regions", model: stepModel, ms: Date.now() - toolT0, costRub: 0, found: false, error: "empty_regions" });
        return { content: JSON.stringify({ ok: false, error: "No valid regions provided." }), images: [], captions: [] };
      }
      if (!fullPngBuffer || !fullPngBuffer.length || typeof imgOps.inspectRegionsLosslessPngs !== "function") {
        stages.push({ stage: "tool:inspect_regions", model: stepModel, ms: Date.now() - toolT0, costRub: 0, found: false, error: "no_full_png" });
        return { content: JSON.stringify({ ok: false, error: "Lossless source frame unavailable for cropping; rely on the main screenshot." }), images: [], captions: [] };
      }
      const res = imgOps.inspectRegionsLosslessPngs({
        fullPngBuffer,
        regions: parsedRegs,
        frameRectPhys: activeWorkRect,
        displayPhysSize: dispSize,
        excludedDisplayBoxes1000: excludedList,
        maxRegions: 4,
        nativeImage
      });
      if (!res || !res.ok || !res.crops.length) {
        stages.push({ stage: "tool:inspect_regions", model: stepModel, ms: Date.now() - toolT0, costRub: 0, found: false, error: (res && res.error) || "crop_failed" });
        return { content: JSON.stringify({ ok: false, error: (res && res.error) || "Failed to crop regions." }), images: [], captions: [] };
      }
      const metaList = [];
      const imgs = [];
      const captions = [];
      for (const crop of res.crops) {
        const cid = `region_${nextCropSeq++}`;
        cropRegistry.set(cid, crop);
        const fBox = formatBoxForModel(crop.cropBoxInFrame1000, stepModel);
        metaList.push({
          crop_id: cid,
          label: crop.label,
          [spec.field]: fBox,
          shadow_lifted: Boolean(crop.shadowLifted),
          size_px: `${crop.imgSize.width}x${crop.imgSize.height}`
        });
        imgs.push({ url: `data:${crop.mime || "image/png"};base64,${crop.imageBase64}` });
        captions.push(`${cid} ("${crop.label}", frame ${spec.field}=${JSON.stringify(fBox)}${crop.shadowLifted ? ", shadow-lifted" : ""})`);
      }
      stages.push({
        stage: "tool:inspect_regions",
        model: stepModel,
        ms: Date.now() - toolT0,
        costRub: 0,
        found: true,
        target: metaList.map((m) => `${m.crop_id}:${m.label}`).join(", ").slice(0, 48)
      });
      return {
        content: JSON.stringify({
          ok: true,
          has_screenshot: true,
          crops: metaList,
          hint: "Each lossless PNG crop is attached below in order. In respond().markers you can specify crop_id + local coordinates (0..1000 inside that crop) for sub-pixel precision."
        }),
        images: imgs,
        captions
      };
    }

    if (tc.name === "compare_regions") {
      emitStatus("Сравниваю две области…");
      const boxA = parseNativeModelBox(args.region_a, stepModel, activeImgSize, { rejectFullScreen: false });
      const boxB = parseNativeModelBox(args.region_b, stepModel, activeImgSize, { rejectFullScreen: false });
      if (!boxA || !boxB) {
        stages.push({ stage: "tool:compare_regions", model: stepModel, ms: Date.now() - toolT0, costRub: 0, found: false, error: "invalid_regions" });
        return { content: JSON.stringify({ ok: false, error: "Invalid region_a or region_b." }), images: [], captions: [] };
      }
      const ignoreBoxes = [];
      if (Array.isArray(args.ignore_regions)) {
        for (const ir of args.ignore_regions.slice(0, 16)) {
          const parsedIr = parseNativeModelBox(ir, stepModel, activeImgSize, { rejectFullScreen: false });
          if (parsedIr) ignoreBoxes.push(parsedIr);
        }
      }
      if (!fullPngBuffer || !fullPngBuffer.length || typeof imgOps.compareRegionsWithContactSheet !== "function") {
        stages.push({ stage: "tool:compare_regions", model: stepModel, ms: Date.now() - toolT0, costRub: 0, found: false, error: "no_full_png" });
        return { content: JSON.stringify({ ok: false, error: "Lossless source frame unavailable for local pixel comparison." }), images: [], captions: [] };
      }
      const cmp = imgOps.compareRegionsWithContactSheet({
        fullPngBuffer,
        workRectPhys: activeWorkRect,
        displayPhysSize: dispSize,
        regionA1000: boxA,
        regionB1000: boxB,
        ignoreFrameBoxes1000: ignoreBoxes,
        excludedDisplayBoxes1000: excludedList,
        maxCandidates: Math.max(1, Math.min(6, Number(args.max_candidates) || 6)),
        nativeImage
      });
      if (!cmp || !cmp.ok) {
        stages.push({ stage: "tool:compare_regions", model: stepModel, ms: Date.now() - toolT0, costRub: 0, found: false, error: (cmp && cmp.error) || "compare_failed" });
        return { content: JSON.stringify({ ok: false, error: (cmp && cmp.error) || "Comparison failed." }), images: [], captions: [] };
      }
      const candMeta = [];
      for (const c of cmp.candidates) {
        const gid = nextDiffSeq++;
        diffRegistry.set(gid, c);
        candMeta.push({
          diff_id: gid,
          sheet_number: c.diffId,
          box_a: formatBoxForModel(c.boxA_frame1000, stepModel),
          box_b: formatBoxForModel(c.boxB_frame1000, stepModel),
          strength: c.peakDiff
        });
      }
      const hasSheet = Boolean(cmp.contactSheetBase64);
      stages.push({
        stage: "tool:compare_regions",
        model: stepModel,
        ms: Date.now() - toolT0,
        costRub: 0,
        found: candMeta.length > 0,
        target: `diffs=${candMeta.length} dx=${cmp.alignment ? cmp.alignment.dxPx : 0} dy=${cmp.alignment ? cmp.alignment.dyPx : 0}`
      });
      return {
        content: JSON.stringify({
          ok: true,
          has_screenshot: hasSheet,
          alignment: cmp.alignment,
          candidates: candMeta,
          note: hasSheet
            ? "Inspect the attached side-by-side contact sheet (#1..#K, A on left, B on right). Confirm ONLY real unfound differences; REJECT any candidate that shows an already-drawn game circle/marker, border, or UI artifact. In respond().markers, pass diff_id and side ('b' or 'a') for exact alignment."
            : "No strong pixel differences detected between region_a and region_b."
        }),
        images: hasSheet ? [{ url: `data:${cmp.mime || "image/png"};base64,${cmp.contactSheetBase64}` }] : [],
        captions: hasSheet ? [`Side-by-side comparison contact sheet (#1..#${cmp.candidates.length}: A left, B right; sheet_number matches diff_id list above)`] : []
      };
    }

    if (tc.name === "search_screen_text") {
      emitStatus("Ищу текст на экране…");
      const rawOcr = await waitOcr(650);
      const frameOcr = getOcrInFrame(rawOcr);
      const qStr = String(args.query || "").trim();
      const regionBox = args.region ? parseNativeModelBox(args.region, stepModel, activeImgSize, { rejectFullScreen: false }) : null;
      const maxHits = Math.max(1, Math.min(12, Number(args.max_hits) || 8));
      const hits = searchOcrIndex(frameOcr, qStr, maxHits, { regionBox });
      const outMatches = hits.map((h) => {
        const oid = nextOcrSeq++;
        const dispBox = imgOps.mapSubRectBoxToDisplay1000(h.box, activeWorkRect, dispSize);
        ocrRegistry.set(oid, { text: h.text, frameBox: h.box, displayBox: dispBox || h.box });
        return {
          ocr_id: oid,
          text: h.text,
          [spec.field]: formatBoxForModel(h.box, stepModel),
          score: h.score
        };
      });
      stages.push({
        stage: "tool:search_screen_text",
        model: stepModel,
        ms: Date.now() - toolT0,
        costRub: 0,
        found: outMatches.length > 0,
        target: `${qStr || "(region)"} -> ${outMatches.length}`.slice(0, 48)
      });
      return {
        content: JSON.stringify({
          ok: true,
          indexed_words: frameOcr.length,
          matches: outMatches,
          hint: outMatches.length
            ? "In respond().markers you may pass ocr_id for pixel-exact highlight."
            : "No exact OCR text match found; try shorter keywords or inspect_regions if text is stylized/small."
        }),
        images: [],
        captions: []
      };
    }

    if (tc.name === "inspect_ui_elements") {
      emitStatus("Проверяю элементы окна…");
      const uiData = await waitUi(500);
      const qStr = String(args.query || "").trim();
      const regionBox = args.region ? parseNativeModelBox(args.region, stepModel, activeImgSize, { rejectFullScreen: false }) : null;
      const elems = filterScreenUiElements(uiData, { query: qStr, regionBox, maxItems: 35 });
      const outElems = elems.map((el) => ({
        ui_id: el.id,
        type: el.type,
        name: el.name,
        [spec.field]: formatBoxForModel(el.frameBox, stepModel)
      }));
      stages.push({
        stage: "tool:inspect_ui_elements",
        model: stepModel,
        ms: Date.now() - toolT0,
        costRub: 0,
        found: outElems.length > 0,
        target: `${qStr || "all"} -> ${outElems.length}`.slice(0, 48)
      });
      return {
        content: JSON.stringify({
          ok: true,
          available: Boolean(uiData && uiData.items && uiData.items.length > 0),
          elements: outElems,
          note: (uiData && uiData.items && uiData.items.length > 0)
            ? "In respond().markers you may pass ui_id for pixel-exact Windows control highlight."
            : "Active window does not expose standard Windows UIA controls (e.g. fullscreen game); use inspect_regions or search_screen_text instead."
        }),
        images: [],
        captions: []
      };
    }

    stages.push({ stage: `tool:${tc.name}`, model: stepModel, ms: Date.now() - toolT0, costRub: 0, found: false, error: "unknown_tool" });
    return { content: JSON.stringify({ ok: false, error: `Unknown tool: ${tc.name}` }), images: [], captions: [] };
  };

  // Разрешение маркеров из respond() в финальные координаты монитора 0..1000
  const resolveRespondMarkers = async (rawMarkers, stepModel) => {
    if (!Array.isArray(rawMarkers) || !rawMarkers.length) return [];
    const spec = getGroundingCoordSpec(stepModel);
    const uiData = currentUi;
    const resolved = [];

    for (const rm of rawMarkers.slice(0, 8)) {
      if (!rm || typeof rm !== "object") continue;
      const label = String(rm.label || "").replace(/\s+/g, " ").trim().slice(0, 48) || "Цель";
      let kind = String(rm.kind || "").trim().toLowerCase() === "word" ? "word" : "object";
      let dispBox = null;
      let exactSource = false;

      // 1) diff_id от compare_regions
      if (rm.diff_id !== undefined && rm.diff_id !== null && diffRegistry.has(Number(rm.diff_id))) {
        const cand = diffRegistry.get(Number(rm.diff_id));
        const wantA = String(rm.side || "").toLowerCase() === "a";
        const primary = wantA ? cand.boxA_display1000 : cand.boxB_display1000;
        const alt = wantA ? cand.boxB_display1000 : cand.boxA_display1000;
        dispBox = (primary && !isBoxInsideExcluded(primary, excludedList)) ? primary : alt;
        exactSource = true;
      }
      // 2) ui_id от inspect_ui_elements
      if (!dispBox && rm.ui_id !== undefined && rm.ui_id !== null && uiData && uiData.byId && uiData.byId.has(Number(rm.ui_id))) {
        const uiEl = uiData.byId.get(Number(rm.ui_id));
        if (uiEl && uiEl.displayBox) {
          dispBox = { ...uiEl.displayBox };
          kind = "word";
          exactSource = true;
        }
      }
      // 3) ocr_id от search_screen_text
      if (!dispBox && rm.ocr_id !== undefined && rm.ocr_id !== null && ocrRegistry.has(Number(rm.ocr_id))) {
        const oh = ocrRegistry.get(Number(rm.ocr_id));
        if (oh && oh.displayBox) {
          dispBox = { ...oh.displayBox };
          kind = "word";
          exactSource = true;
        }
      }
      // 4) crop_id + локальные координаты внутри lossless кропа inspect_regions
      const rawBox = rm[spec.field] !== undefined ? rm[spec.field] : (rm.box_2d || rm.bbox_2d || rm.box);
      if (!dispBox && rm.crop_id && cropRegistry.has(String(rm.crop_id)) && rawBox) {
        const crop = cropRegistry.get(String(rm.crop_id));
        const localBox = parseNativeModelBox(
          rm.box_2d !== undefined && rm.bbox_2d === undefined ? { box_2d: rm.box_2d } : (rm.bbox_2d !== undefined && rm.box_2d === undefined ? { bbox_2d: rm.bbox_2d } : rawBox),
          stepModel,
          crop.imgSize,
          { rejectFullScreen: false }
        );
        if (localBox) {
          dispBox = imgOps.mapSubRectBoxToDisplay1000(localBox, crop.cropRectPhys, dispSize);
          exactSource = true;
        }
      }
      // 5) Прямые координаты в рабочем кадре
      if (!dispBox && rawBox) {
        const frameBox = parseNativeModelBox(
          rm.box_2d !== undefined && rm.bbox_2d === undefined ? { box_2d: rm.box_2d } : (rm.bbox_2d !== undefined && rm.box_2d === undefined ? { bbox_2d: rm.bbox_2d } : rawBox),
          stepModel,
          activeImgSize,
          { rejectFullScreen: true }
        );
        if (frameBox) {
          dispBox = imgOps.mapSubRectBoxToDisplay1000(frameBox, activeWorkRect, dispSize);
        }
      }

      if (!dispBox) continue;
      if (isBoxInsideExcluded(dispBox, excludedList)) {
        stages.push({ stage: "respond_filter", model: stepModel, ms: 0, costRub: 0, found: false, target: label, displayBox: dispBox, rejectReason: "inside_excluded" });
        continue;
      }
      if (resolved.some((kept) => computeBoxIoU(dispBox, kept.box) >= 0.60)) {
        stages.push({ stage: "respond_filter", model: stepModel, ms: 0, costRub: 0, found: false, target: label, displayBox: dispBox, rejectReason: "duplicate_iou" });
        continue;
      }
      resolved.push({ kind, label, box: dispBox, contour: [], _exactSource: exactSource });
    }

    // Мягкий OCR-снап для текстовых маркеров без exactSource (если OCR уже готов)
    const snapped = (currentOcr.length && resolved.some((m) => m.kind === "word" && !m._exactSource))
      ? snapWordMarkersToOcr(resolved, currentOcr)
      : resolved;

    return snapped.map(({ kind, label, box, contour }) => ({ kind, label, box, contour }));
  };

  try {
    for (let step = 1; step <= stepCap; step++) {
      if (localAc.signal.aborted) {
        return { ok: false, found: false, markers: [], aborted: !timedOut, error: timedOut ? "Таймаут ответа штурмана" : "Отменено", costRub: totalCostRub, totalMs: Date.now() - t0, stages };
      }

      const isFinalStep = step === stepCap || totalCostRub >= costCap;
      if (isFinalStep && step > 1) {
        canonicalTurns.push({
          role: "user",
          text: "Final step reached: call respond() now with your verified answer and any confirmed markers (or honest explanation if not found)."
        });
      }

      const callStepWithModel = async (mId, allowLowReasoning, stepTimeoutMs = 0) => {
        const sysPrompt = buildUniversalCopilotSystemPrompt({
          modelId: mId,
          gameTitle,
          processName,
          hasExcludedMask: excludedList.length > 0,
          hasPendingClarification: Boolean(pendingClarification),
          retryHint
        });
        const msgs = buildOpenAiMessagesForStep(canonicalTurns, { systemPrompt: sysPrompt, stepModel: mId });
        const tools = buildCopilotToolsSchema(mId, { respondOnly: isFinalStep && step > 1 });
        let stepAc = localAc;
        let stepTimedOut = false;
        let stepTimer = null;
        let onParentAbort = null;
        if (stepTimeoutMs > 0) {
          stepAc = new AbortController();
          if (localAc.signal.aborted) stepAc.abort();
          else {
            onParentAbort = () => { try { stepAc.abort(); } catch (_) {} };
            localAc.signal.addEventListener("abort", onParentAbort, { once: true });
          }
          stepTimer = setTimeout(() => {
            stepTimedOut = true;
            try { stepAc.abort(); } catch (_) {}
          }, stepTimeoutMs);
        }
        try {
          const res = await runAgentStepStream({
            apiKey: key,
            baseUrl,
            model: mId,
            messages: msgs,
            tools,
            maxTokens: 1200,
            useLowReasoning: allowLowReasoning,
            allowLiveTextDelta: step === 1 && !anyLiveStreamed,
            onLiveDelta: (chunk, full) => {
              anyLiveStreamed = true;
              if (firstTtftMs < 0) firstTtftMs = Date.now() - t0;
              if (typeof onDelta === "function") {
                try { onDelta(chunk, full); } catch (_) {}
              }
            },
            signal: stepAc.signal,
            fetchFn,
            t0
          });
          if (stepTimedOut && !localAc.signal.aborted) {
            return { ok: false, timedOutStep: true, error: "step_timeout", ms: stepTimeoutMs, costRub: Number(res && res.costRub) || 0 };
          }
          return res;
        } finally {
          if (stepTimer) clearTimeout(stepTimer);
          if (onParentAbort) {
            try { localAc.signal.removeEventListener("abort", onParentAbort); } catch (_) {}
          }
        }
      };

      // На шаге 2+ если последний tool-шаг вернул только текстовые координаты (OCR/UIA без новых картинок), отключаем reasoning для 2x ускорения!
      const lastTurn = canonicalTurns[canonicalTurns.length - 1];
      const stepNeedsReasoning = step === 1 || Boolean(lastTurn && lastTurn.isToolImages);
      const remBudgetMs = Math.max(0, hardLimitMs - (Date.now() - t0));
      const primaryStepCapMs = (fallbackModel && fallbackModel !== activeModel && remBudgetMs > 16000) ? 14000 : 0;
      let stepRes = await callStepWithModel(activeModel, stepNeedsReasoning, primaryStepCapMs);
      addCost(stepRes.costRub);

      // Защита 1: если reasoning:{effort:"low"} вызвал HTTP 400 или пустой ответ на Gemini — 1 быстрый повтор с reasoning:{enabled:false}
      if (!stepRes.ok && !stepRes.timedOutStep && stepNeedsReasoning && /^google\/gemini-3(?!.*-lite)/i.test(activeModel) && (stepRes.httpStatus === 400 || stepRes.httpStatus === 200) && !localAc.signal.aborted) {
        const retryNoReason = await callStepWithModel(activeModel, false, primaryStepCapMs);
        addCost(retryNoReason.costRub);
        stepRes = retryNoReason;
      }

      // Защита 2: фоллбэк на резервную Vision+Tools модель при таймауте шага, ошибке сети/5xx/400/пустом ответе
      if (!stepRes.ok && fallbackModel && fallbackModel !== activeModel && !localAc.signal.aborted) {
        if (stepRes.timedOutStep) {
          emitStatus("Модель отвечает долго — переключаюсь на резервную…");
          stages.push({ stage: `agent_step_${step}_timeout`, model: activeModel, ms: stepRes.ms || 14000, costRub: 0, found: false, error: "step_timeout_fallback" });
        }
        activeModel = fallbackModel;
        const fbRes = await callStepWithModel(activeModel, false, 0);
        addCost(fbRes.costRub);
        stepRes = fbRes;
      }

      if (localAc.signal.aborted) {
        return { ok: false, found: false, markers: [], aborted: !timedOut, error: timedOut ? "Таймаут ответа штурмана" : "Отменено", costRub: totalCostRub, totalMs: Date.now() - t0, stages };
      }
      if (!stepRes.ok) {
        stages.push({ stage: `agent_step_${step}`, model: activeModel, ms: stepRes.ms || 0, costRub: stepRes.costRub || 0, found: false, error: stepRes.error || "step_failed" });
        return { ok: false, found: false, markers: [], aborted: false, error: stepRes.error || "Не удалось получить подсказку", modelUsed: activeModel, costRub: totalCostRub, totalMs: Date.now() - t0, stages };
      }

      const tcs = Array.isArray(stepRes.toolCalls) ? stepRes.toolCalls : [];

      // Сценарий А: Быстрый 1-шаговый текстовый ответ без вызова инструментов!
      if (!tcs.length) {
        const cleanAns = cleanCopilotResponseText(stepRes.text);
        if (cleanAns && !stepRes.streamedLive && typeof onDelta === "function") {
          try { onDelta(cleanAns, cleanAns); } catch (_) {}
        }
        stages.push({ stage: `agent_step_${step}_direct`, model: activeModel, ms: stepRes.ms || 0, costRub: stepRes.costRub || 0, found: false, target: "direct_text" });
        return {
          ok: Boolean(cleanAns),
          found: false,
          isMulti: false,
          stage: step === 1 ? "direct_1step" : "agent_text",
          route: retryHint ? "retry_excluded" : (step === 1 ? "agent_1step" : "agent_tools"),
          text: cleanAns,
          markers: [],
          needsClarification: false,
          ocrRescued: Boolean(anyLiveStreamed && !stepRes.streamedLive),
          modelUsed: activeModel,
          costRub: totalCostRub,
          ttftMs: firstTtftMs >= 0 ? firstTtftMs : stepRes.ttftMs,
          totalMs: Date.now() - t0,
          stages,
          aborted: false,
          error: cleanAns ? "" : "Пустой ответ от модели"
        };
      }

      // Сценарий Б: Модель вызвала respond() (финал с опциональной подсветкой всех целей)
      const respondCall = tcs.find((tc) => tc.name === "respond");
      if (respondCall) {
        const rArgs = safeParseToolArgs(respondCall.arguments);
        const finalMarkers = await resolveRespondMarkers(rArgs.markers, activeModel);
        let finalAnswer = cleanCopilotResponseText(rArgs.answer || stepRes.text || "");
        if (!finalAnswer && finalMarkers.length) {
          finalAnswer = finalMarkers.length === 1
            ? `«${finalMarkers[0].label}» найдено ${describeScreenRegionRu(finalMarkers[0].box)}.`
            : `Нашёл ${finalMarkers.length}: ` + finalMarkers.map((m, idx) => `${idx + 1}) ${m.label}`).join(", ") + ".";
        }
        const needsClarification = Boolean(rArgs.needs_clarification && finalMarkers.length === 0);
        if (finalMarkers.length > 0 && typeof onMarkers === "function") {
          try { onMarkers(finalMarkers); } catch (_) {}
        }
        if (finalAnswer && typeof onDelta === "function") {
          try { onDelta(finalAnswer, finalAnswer); } catch (_) {}
        }
        stages.push({
          stage: `agent_step_${step}_respond`,
          model: activeModel,
          ms: stepRes.ms || 0,
          costRub: stepRes.costRub || 0,
          found: finalMarkers.length > 0,
          target: finalMarkers.map((m) => m.label).join(", ").slice(0, 48),
          displayBox: finalMarkers[0] ? finalMarkers[0].box : null
        });
        return {
          ok: Boolean(finalAnswer || finalMarkers.length),
          found: finalMarkers.length > 0,
          isMulti: finalMarkers.length > 1,
          stage: step === 1 ? "agent_1step_respond" : `agent_${step}steps_respond`,
          route: retryHint ? "retry_excluded" : (needsClarification ? "clarify" : (step === 1 ? "agent_1step" : "agent_tools")),
          text: finalAnswer,
          markers: finalMarkers,
          needsClarification,
          clarifyQuestion: needsClarification ? finalAnswer : "",
          ocrRescued: Boolean(anyLiveStreamed),
          modelUsed: activeModel,
          costRub: totalCostRub,
          ttftMs: firstTtftMs >= 0 ? firstTtftMs : (Date.now() - t0),
          totalMs: Date.now() - t0,
          stages,
          aborted: false
        };
      }

      // Сценарий В: Параллельное выполнение всех визуальных инструментов шага
      stages.push({
        stage: `agent_step_${step}_tools`,
        model: activeModel,
        ms: stepRes.ms || 0,
        costRub: stepRes.costRub || 0,
        found: false,
        target: tcs.map((tc) => tc.name).join("+").slice(0, 48)
      });

      canonicalTurns.push({
        role: "assistant",
        text: stepRes.text || "",
        toolCalls: tcs,
        modelId: activeModel,
        reasoningDetails: stepRes.reasoningDetails
      });

      const execResults = await Promise.all(tcs.map((tc) => executeToolCall(tc, activeModel)));
      const stepImages = [];
      const stepCaptions = [];

      for (let i = 0; i < tcs.length; i++) {
        const tc = tcs[i];
        const er = execResults[i] || { content: JSON.stringify({ ok: false, error: "empty" }), images: [], captions: [] };
        canonicalTurns.push({
          role: "tool",
          toolCallId: tc.id,
          name: tc.name,
          content: er.content
        });
        if (Array.isArray(er.images) && er.images.length) {
          stepImages.push(...er.images);
        }
        if (Array.isArray(er.captions) && er.captions.length) {
          stepCaptions.push(...er.captions);
        }
      }

      if (stepImages.length > 0) {
        canonicalTurns.push({
          role: "user",
          isToolImages: true,
          text: `Attached visual output from tool call(s) above:\n${stepCaptions.map((c, idx) => `${idx + 1}. ${c}`).join("\n")}\nInspect carefully and either call another tool or finish with respond().`,
          compactFallbackText: `[Earlier visual crops (${stepCaptions.join("; ")}) omitted to keep context compact.]`,
          images: stepImages
        });
      }
    }

    // Не должны сюда дойти из-за isFinalStep, но страхуем честным выходом
    const fallbackMsg = "Не удалось уверенно завершить анализ экрана — попробуй уточнить вопрос.";
    return {
      ok: true,
      found: false,
      markers: [],
      stage: "step_limit",
      route: retryHint ? "retry_excluded" : "agent_tools",
      text: fallbackMsg,
      modelUsed: activeModel,
      costRub: totalCostRub,
      ttftMs: Date.now() - t0,
      totalMs: Date.now() - t0,
      stages,
      aborted: false
    };
  } catch (err) {
    if (localAc.signal.aborted) {
      return {
        ok: false,
        found: false,
        markers: [],
        aborted: !timedOut,
        stages,
        totalMs: Date.now() - t0,
        costRub: totalCostRub,
        error: timedOut ? "Таймаут ответа штурмана" : "Отменено"
      };
    }
    return {
      ok: false,
      found: false,
      markers: [],
      aborted: false,
      stages,
      totalMs: Date.now() - t0,
      costRub: totalCostRub,
      error: err && err.message ? err.message : String(err)
    };
  } finally {
    clearTimeout(hardTimer);
    if (signal) {
      try { signal.removeEventListener("abort", onExtAbort); } catch (_) {}
    }
  }
}

/**
 * Главная точка входа ИИ-штурмана:
 * 1) Если передано аудио — быстрый нативный STT (/audio/transcriptions), параллельный фоновым OCR и UIA.
 * 2) Уточнение рабочего кадра (снимает кроп окна, если пользователь спросил про панель задач/рабочий стол).
 * 3) Единый универсальный визуальный мини-агент runUniversalCopilotAgent.
 */
async function streamGameCopilotAnswer({
  apiKey,
  baseUrl = DEFAULT_ROUTER_URL,
  model = DEFAULT_GAME_COPILOT_MODEL,
  sniperModelSetting = DEFAULT_COPILOT_SNIPER_SETTING,
  parallelStt = true,
  gameTitle = "",
  processName = "",
  history = [],
  imageBase64 = "",
  fullPngBuffer = null,
  workingImage = null,
  resolveWorkingImageForQuestion = null,
  displayPhysRect = null,
  workRectPhys = null,
  audioBase64 = "",
  audioFormat = "wav",
  textPrompt = "",
  textQuestion = "",
  ocrItems = [],
  ocrPromise = null,
  uiTreeData = null,
  uiTreePromise = null,
  excludedDisplayBoxes = [],
  pendingClarification = null,
  retryHint = "",
  imageOps = null,
  nativeImage = null,
  signal = null,
  onDelta = null,
  onStatus = null,
  onTranscript = null,
  onMarkers = null,
  fetchFn = globalThis.fetch,
  timeoutMs = DEFAULT_AGENT_TIMEOUT_MS,
  maxSteps = DEFAULT_AGENT_MAX_STEPS
} = {}) {
  const key = String(apiKey || "").trim();
  if (!key) {
    return { ok: false, error: "Не указан API-ключ RouterAI. Подключите ключ в Настройках.", aborted: false };
  }
  const t0 = Date.now();
  let cleanImg = String(imageBase64 || "").trim();
  let activeWorkingImage = workingImage;
  let activeWorkRectPhys = workRectPhys;
  let cleanTextQ = String(textQuestion || textPrompt || "").replace(/\s+/g, " ").trim();
  let cleanAudio = cleanTextQ ? "" : String(audioBase64 || "").trim();
  let sttCostRub = 0;
  let usedStt = false;
  const sttInfo = { used: false, model: "", ms: 0, ok: false, transcript: "", error: "" };

  // 1) Быстрый голосовой STT (пока в фоне уже готовы OCR и UIA)
  if (parallelStt && cleanAudio && !cleanTextQ) {
    sttInfo.used = true;
    try {
      const stt = await transcribeAudioFallback({
        apiKey: key,
        baseUrl,
        audioBase64: cleanAudio,
        audioFormat,
        signal,
        fetchFn
      });
      sttCostRub = Number(stt && stt.costRub) || 0;
      sttInfo.model = (stt && stt.modelUsed) || "";
      sttInfo.ms = (stt && stt.ms) || 0;
      sttInfo.ok = Boolean(stt && stt.ok && stt.text);
      sttInfo.transcript = (stt && stt.text) || "";
      sttInfo.error = (stt && stt.error) || "";
      if (stt && stt.ok && stt.text) {
        cleanTextQ = String(stt.text).replace(/\s+/g, " ").trim();
        cleanAudio = "";
        usedStt = true;
        if (typeof onTranscript === "function") {
          try { onTranscript(cleanTextQ); } catch (_) {}
        }
      }
    } catch (e) {
      sttInfo.error = e && e.message ? e.message : String(e);
    }
    if (signal && signal.aborted) {
      return { ok: false, aborted: true, sttInfo, totalMs: Date.now() - t0, error: "Отменено" };
    }
  }

  // 2) Обновляем рабочий кадр под текст вопроса (например, если спросили про панель задач/рабочий стол)
  if (cleanTextQ && typeof resolveWorkingImageForQuestion === "function") {
    try {
      const resolvedImg = resolveWorkingImageForQuestion(cleanTextQ);
      if (resolvedImg && resolvedImg.imageBase64) {
        activeWorkingImage = resolvedImg;
        cleanImg = String(resolvedImg.imageBase64 || "").trim() || cleanImg;
        if (resolvedImg.workRectPhys) activeWorkRectPhys = resolvedImg.workRectPhys;
      }
    } catch (_) {}
  }

  const remainingMs = Math.max(6000, (Number(timeoutMs) || DEFAULT_AGENT_TIMEOUT_MS) - (Date.now() - t0));
  const agentRes = await runUniversalCopilotAgent({
    apiKey: key,
    baseUrl,
    model,
    sniperModelSetting,
    gameTitle,
    processName,
    history,
    question: cleanTextQ,
    audioBase64: cleanAudio,
    audioFormat,
    imageBase64: cleanImg,
    fullPngBuffer,
    workingImage: activeWorkingImage,
    displayPhysRect,
    workRectPhys: activeWorkRectPhys,
    ocrItems,
    ocrPromise,
    uiTreeData,
    uiTreePromise,
    excludedDisplayBoxes,
    pendingClarification,
    retryHint,
    maxSteps,
    timeoutMs: remainingMs,
    signal,
    onDelta,
    onStatus,
    onMarkers,
    fetchFn,
    imageOps,
    nativeImage
  });

  const mergedCost = Math.round((sttCostRub + (Number(agentRes && agentRes.costRub) || 0)) * 100000) / 100000;
  return {
    ...agentRes,
    transcript: cleanTextQ,
    sttInfo,
    usedFallbackStt: usedStt,
    sniperMode: true,
    costRub: mergedCost,
    totalMs: Date.now() - t0
  };
}

// ==================== ЭКОНОМНЫЙ VISION RE-ACQUIRE (ДЛЯ ТРЕКЕРА КАМЕРЫ) ====================

async function reacquireCopilotObject({
  apiKey,
  baseUrl = DEFAULT_ROUTER_URL,
  model = DEFAULT_COPILOT_SNIPER_MODEL,
  imageBase64 = "",
  imgSize = null,
  label = "",
  prevBox = null,
  signal = null,
  fetchFn = globalThis.fetch,
  timeoutMs = 7500
} = {}) {
  const key = String(apiKey || "").trim();
  const cleanImg = String(imageBase64 || "").replace(/^data:image\/[a-z+.-]+;base64,/i, "").trim();
  const cleanLabel = String(label || "").replace(/\s+/g, " ").trim().slice(0, 64);
  if (!key || !cleanImg || !cleanLabel) {
    return { ok: false, found: false, box: null, contour: [], costRub: 0, ms: 0 };
  }
  const t0 = Date.now();
  const localAc = new AbortController();
  const onExtAbort = () => { try { localAc.abort(); } catch (_) {} };
  if (signal) {
    if (signal.aborted) return { ok: false, found: false, aborted: true, costRub: 0, ms: 0 };
    signal.addEventListener("abort", onExtAbort, { once: true });
  }
  const timer = setTimeout(() => { try { localAc.abort(); } catch (_) {} }, Math.max(2500, Number(timeoutMs) || 7500));
  try {
    const resolvedModel = resolveCopilotModel(model);
    const spec = getGroundingCoordSpec(resolvedModel);
    const hint = prevBox && Number.isFinite(Number(prevBox.x1))
      ? ` Previously near ${spec.field}=${JSON.stringify(formatBoxForModel(prevBox, resolvedModel))}.`
      : "";
    const prompt = `Locate "${cleanLabel}" in this frame.${hint} Reply with strictly one JSON object: {"found":true,"${spec.field}":[0,0,0,0]} or {"found":false}. Format: ${spec.promptHint}`;
    const body = {
      model: resolvedModel,
      stream: false,
      temperature: 0,
      max_tokens: 140,
      messages: [
        {
          role: "user",
          content: [
            { type: "image_url", image_url: { url: `data:image/jpeg;base64,${cleanImg}` } },
            { type: "text", text: prompt }
          ]
        }
      ]
    };
    if (/^google\/gemini-/i.test(resolvedModel)) body.reasoning = { enabled: false };
    const res = await fetchFn(baseUrl, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${apiKey}` },
      body: JSON.stringify(body),
      signal: localAc.signal
    });
    if (!res || !res.ok) {
      return { ok: false, found: false, box: null, contour: [], costRub: 0, ms: Date.now() - t0 };
    }
    const data = await res.json().catch(() => ({}));
    const costRub = estimateCostRubFromUsage(data && data.usage, resolvedModel);
    const raw = String(data && data.choices && data.choices[0] && data.choices[0].message && data.choices[0].message.content || "").trim();
    const parsed = safeParseToolArgs(raw);
    if (!parsed || parsed.found !== true) {
      return { ok: true, found: false, box: null, contour: [], costRub, ms: Date.now() - t0 };
    }
    const rawBox = parsed[spec.field] !== undefined ? parsed[spec.field] : (parsed.box_2d || parsed.bbox_2d || parsed.box);
    const box = parseNativeModelBox(rawBox, resolvedModel, imgSize, { rejectFullScreen: true });
    return { ok: true, found: Boolean(box), box, contour: [], costRub, ms: Date.now() - t0 };
  } catch (_) {
    return { ok: false, found: false, box: null, contour: [], costRub: 0, ms: Date.now() - t0 };
  } finally {
    clearTimeout(timer);
    if (signal) {
      try { signal.removeEventListener("abort", onExtAbort); } catch (_) {}
    }
  }
}

// ==================== ПОТОКОВАЯ НАРЕЗКА ПРЕДЛОЖЕНИЙ ДЛЯ TTS ====================

function extractReadySentences(fullText, alreadyEmittedLen = 0) {
  const clean = String(fullText || "");
  const tail = clean.slice(Math.max(0, alreadyEmittedLen));
  if (!tail) return { sentences: [], nextOffset: alreadyEmittedLen };
  const sentences = [];
  let cursor = 0;
  const re = /[.!?…]+(?=\s+|$)/g;
  let m;
  while ((m = re.exec(tail)) !== null) {
    const endIdx = m.index + m[0].length;
    const candidate = tail.slice(cursor, endIdx).trim();
    if (candidate.length >= 12 || (candidate.length >= 4 && /[!?…]$/.test(candidate))) {
      sentences.push(candidate);
      cursor = endIdx;
    }
  }
  return { sentences, nextOffset: alreadyEmittedLen + cursor };
}

module.exports = {
  DEFAULT_ROUTER_URL,
  DEFAULT_GAME_COPILOT_MODEL,
  FALLBACK_GAME_COPILOT_MODELS,
  FALLBACK_STT_MODEL,
  STT_TRANSCRIPTION_MODELS,
  STT_CHAT_FALLBACK_MODEL,
  DEFAULT_COPILOT_SNIPER_MODEL,
  FALLBACK_COPILOT_SNIPER_MODEL,
  DEFAULT_COPILOT_SNIPER_SETTING,
  VALID_SNIPER_MODELS,
  VALID_OUTPUT_MODES,
  VALID_AUTO_HIDE_SECS,
  VALID_POSITIONS,
  DEFAULT_POSITION,
  MIN_FONT_SIZE,
  MAX_FONT_SIZE,
  DEFAULT_FONT_SIZE,
  VALID_VOICES,
  DEFAULT_VOICE,
  VALID_TYPING_SPEEDS,
  DEFAULT_TYPING_SPEED,
  VALID_MARKER_COLORS,
  DEFAULT_MARKER_COLOR,
  MARKER_COLOR_PALETTES,
  VALID_INPUT_MODES,
  DEFAULT_INPUT_MODE,
  SESSION_MAX_PAIRS,
  SESSION_IDLE_TTL_MS,
  DEFAULT_AGENT_MAX_STEPS,
  DEFAULT_AGENT_TIMEOUT_MS,
  DEFAULT_AGENT_MAX_COST_RUB,
  normalizeOutputMode,
  normalizeAutoHideSec,
  normalizePosition,
  normalizeFontSize,
  normalizeVoice,
  normalizeTypingSpeed,
  normalizeMarkerColor,
  normalizeInputMode,
  parseCopilotVoiceOverride,
  computeGameCopilotBounds,
  resolveCopilotModel,
  normalizeSniperModelSetting,
  resolveSniperModel,
  normalizeProcessKey,
  getGroundingCoordSpec,
  formatBoxForModel,
  parseNativeModelBox,
  computeBoxIoU,
  isBoxInsideExcluded,
  prepareCompactScreenUi,
  filterScreenUiElements,
  normalizeOcrToken,
  ruStemToken,
  editDistanceBounded,
  groupOcrVisualLines,
  searchOcrIndex,
  snapWordMarkersToOcr,
  describeScreenRegionRu,
  cleanCopilotResponseText,
  buildCatmullRomClosedPath,
  mulberry32,
  generateMarkerSeed,
  buildCatmullRomOpenPath,
  buildHandDrawnCirclePath,
  buildHandDrawnContourPath,
  createSessionStore,
  estimateCostRubFromUsage,
  resolveTranscriptionsUrl,
  cleanSttTranscriptText,
  transcribeAudioFallback,
  buildCopilotToolsSchema,
  buildUniversalCopilotSystemPrompt,
  mergeReasoningDetailsDelta,
  buildOpenAiMessagesForStep,
  runUniversalCopilotAgent,
  streamGameCopilotAnswer,
  reacquireCopilotObject,
  extractReadySentences
};
