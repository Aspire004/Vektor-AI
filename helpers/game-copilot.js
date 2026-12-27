"use strict";

// helpers/game-copilot.js — Бизнес-логика «Игрового ИИ-штурмана» (Game Copilot без Alt+Tab)
// 1-hop Image (JPEG) + Audio (WAV 16kHz) со стримингом + быстрый 2-hop фоллбэк (STT -> Vision),
// сессионная память последних 3 текстовых реплик (БЕЗ старых картинок) с автосбросом при смене процесса или 15 мин простоя.
// 0 внешних npm-зависимостей.

const DEFAULT_ROUTER_URL = "https://routerai.ru/api/v1/chat/completions";
const DEFAULT_GAME_COPILOT_MODEL = "google/gemini-3.1-flash-lite-preview";
const FALLBACK_GAME_COPILOT_MODELS = [
  "google/gemini-3.1-flash-lite",
  "google/gemini-3-flash-preview"
];
const FALLBACK_STT_MODEL = "openai/gpt-4o-mini-transcribe";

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
const HUD_MARK_TAG_PREFIX = "[HUD_MARK:";
const SESSION_MAX_PAIRS = 3;
const SESSION_IDLE_TTL_MS = 15 * 60 * 1000;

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
  if (norm.startsWith("edge:")) {
    return { engine: "edge", voice: norm.slice(5) };
  }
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
  if (isCenter) {
    x = Math.round(area.x + (area.width - width) / 2);
  } else if (isLeft) {
    x = Math.round(area.x + marginX);
  } else {
    x = Math.round(area.x + area.width - width - marginX);
  }

  let y;
  if (isBottom) {
    y = Math.round(area.y + area.height - height - marginBottom);
  } else {
    y = Math.round(area.y + marginTop);
  }

  x = Math.max(area.x, Math.min(area.x + area.width - width, x));
  y = Math.max(area.y, Math.min(area.y + area.height - height, y));

  return { x, y, width, height, position: pos };
}

function resolveCopilotModel(val) {
  const s = String(val || "").trim().replace(/^routerai:/i, "");
  return s || DEFAULT_GAME_COPILOT_MODEL;
}

function normalizeProcessKey(procName) {
  return String(procName || "").trim().toLowerCase().replace(/\.exe$/i, "");
}

function stripHudMarkTags(raw) {
  return String(raw || "")
    .replace(/\[HUD_MARK\s*:[\s\S]*$/gi, "")
    .trim();
}

// ==================== ГИБРИДНЫЙ OCR-ПОИСК, SNAP-TO-OCR И АНТИ-ПРОПУСК ====================
const OCR_HOMOGLYPH_MAP = {
  // Латиница -> кириллические визуальные двойники (как в helpers/win-ocr-locate.ps1)
  a: "а", b: "в", c: "с", e: "е", h: "н", k: "к", m: "м", o: "о", p: "р", t: "т", x: "х", y: "у",
  // Частые OCR-путаницы цифр/букв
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
    const ch = s[i];
    out += OCR_HOMOGLYPH_MAP[ch] || ch;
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
  // Чисто латинское/английское слово — не обрезаем русские падежные окончания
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

function editDistanceBounded(a, b, maxDist = 1) {
  if (a === b) return 0;
  const la = a.length;
  const lb = b.length;
  if (Math.abs(la - lb) > maxDist) return maxDist + 1;
  if (maxDist === 1) {
    // Быстрая O(n) проверка на 1 вставку, удаление или замену
    if (la === lb) {
      let diff = 0;
      for (let i = 0; i < la; i++) {
        if (a[i] !== b[i]) {
          diff++;
          if (diff > 1) return 2;
        }
      }
      return diff;
    }
    const shorter = la < lb ? a : b;
    const longer = la < lb ? b : a;
    let i = 0, j = 0, diff = 0;
    while (i < shorter.length && j < longer.length) {
      if (shorter[i] === longer[j]) {
        i++; j++;
      } else {
        diff++;
        if (diff > 1) return 2;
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

const CONVERSATIONAL_LEAD_RE = /^(?:тут|здесь|на\s+экране|на\s+странице|на\s+сайте|в\s+меню|в\s+игре|у\s+меня|вообще|сейчас|говорится\s+(?:про|об|о)|написано\s+(?:про|об|о)|ид[её]т\s+речь\s+(?:про|об|о)|сказано\s+(?:про|об|о)|упоминается(?:\s+про|\s+об|\s+о)?|рассказывается\s+(?:про|об|о)|речь\s+(?:про|об|о)|находится|расположен[аоы]?|лежит|слово|слова|фраза|фразу|надпись|надписи|кнопка|кнопку|текст|пункт|пункте|вкладка|вкладку|раздел|разделе|иконка|иконку|элемент|про|об|о)\s+/i;

function cleanExtractedTarget(raw) {
  let s = String(raw || "")
    .replace(/^[«"'`„“\s]+|[»"'`„“\s?!.,;:]+$/g, "")
    .replace(/\s+(?:на\s+экране|на\s+странице|на\s+сайте|в\s+меню|в\s+игре|в\s+тексте|здесь|тут|вообще|сейчас)$/i, "")
    .replace(/\s+/g, " ")
    .trim();
  for (let i = 0; i < 6; i++) {
    const next = s.replace(CONVERSATIONAL_LEAD_RE, "").replace(/^[«"'`„“\s]+|[»"'`„“\s?!.,;:]+$/g, "").trim();
    if (next === s) break;
    s = next;
  }
  s = s.replace(/\s+(?:на\s+экране|на\s+странице|на\s+сайте|в\s+меню|в\s+игре|в\s+тексте|здесь|тут|вообще|сейчас)$/i, "").trim();
  if (s.length < 2 || s.length > 84) return "";
  if (/^(?:это|он|она|оно|они|я|мы|ты|что|куда|как|почему|зачем|нажать|кликнуть|идти|дальше)$/i.test(s)) return "";
  return s;
}

function extractQuotedPhrases(text) {
  const src = String(text || "");
  if (!src) return [];
  const rawMatches = [];
  const re = /«([^«»\n]{2,90})»|"([^"\n]{2,90})"|„([^„“\n]{2,90})“/g;
  let m;
  while ((m = re.exec(src)) !== null) {
    const val = String(m[1] || m[2] || m[3] || "").replace(/\s+/g, " ").trim();
    const cleaned = val.replace(/^[\s.,!?;:—–\-]+|[\s.,!?;:—–\-]+$/g, "").trim();
    if (cleaned.length >= 2 && cleaned.length <= 84) {
      rawMatches.push(cleaned);
    }
  }
  // Дедупликация по нормализованному виду
  const seen = new Set();
  const uniq = [];
  for (const q of rawMatches) {
    const key = normalizeOcrToken(q);
    if (!key || seen.has(key)) continue;
    seen.add(key);
    const wordCount = key.split(/\s+/).filter(Boolean).length;
    uniq.push({ text: q, key, wordCount });
  }
  // Приоритет: сначала компактные значимые фразы (2..4 слова), затем 1-словные, затем длинные заголовки (5+ слов)
  const bucket = (wc) => (wc >= 2 && wc <= 4 ? 0 : (wc === 1 ? 1 : 2));
  uniq.sort((a, b) => bucket(a.wordCount) - bucket(b.wordCount) || a.wordCount - b.wordCount);
  return uniq.map((x) => x.text);
}

function extractLocateTargetQuery(questionText = "", modelReplyText = "") {
  const q = String(questionText || "").replace(/\s+/g, " ").trim();
  if (q) {
    const hasLocateCue = /(?:где|найди|найти|покажи|обведи|подсвети|есть\s+ли|видишь|ищи|расположен|находится|куда\s+нажать|говорится|написано|упоминается|find|where|locate|highlight|show\s+me)/i.test(q);
    // 1) Явная фраза в кавычках («...», "...", '...')
    const quoted = q.match(/[«"„]([^«"„“”\n]{2,80})[»"“”]|'([^'\n]{2,64})'/);
    if (quoted && (hasLocateCue || q.length <= 90)) {
      const cleaned = cleanExtractedTarget(quoted[1] || quoted[2]);
      if (cleaned) return cleaned;
    }
    // 2) Явный и разговорный русский шаблон «где (тут)? (говорится про | написано о | слово | кнопка)? ...»
    const explicitRe = /(?:где|найди|найти|покажи|обведи|подсвети|есть\s+ли|куда\s+нажать\s+для)\s+([^?!.,;\n]{2,90})/i;
    const m = q.match(explicitRe);
    if (m && m[1]) {
      const cleaned = cleanExtractedTarget(m[1]);
      if (cleaned) return cleaned;
    }
    // 3) Англоязычный шаблон "where is / find ..."
    const enRe = /(?:where\s+is|find|locate|highlight)\s+(?:the\s+)?(?:word|text|button|label|section)?\s*([^?!.,;\n]{2,72})/i;
    const mEn = q.match(enRe);
    if (mEn && mEn[1]) {
      const cleaned = cleanExtractedTarget(mEn[1]);
      if (cleaned) return cleaned;
    }
  }

  // 4) Резерв по ответу модели: берём лучшую цитату в кавычках (приоритет компактных 2..4 слов)
  const reply = String(modelReplyText || "").replace(/\s+/g, " ").trim();
  if (reply && isNegativeLocateReply(reply)) {
    const quotes = extractQuotedPhrases(reply);
    if (quotes.length) {
      const cleaned = cleanExtractedTarget(quotes[0]);
      if (cleaned) return cleaned;
    }
    const rw = reply.match(/(?:слово|слова|надпись|надписи|кнопка|кнопки|фраза|фразы|разделе|пункте|кнопке|вкладке|строке)\s+([А-ЯЁа-яёA-Za-z0-9_-]{3,40})/i);
    if (rw && rw[1]) {
      const cleaned = cleanExtractedTarget(rw[1]);
      if (cleaned) return cleaned;
    }
  }
  return "";
}

function isNegativeLocateReply(replyText) {
  const s = String(replyText || "");
  if (!s) return true;
  return /(?:не\s+(?:найд|наш[её]л|нашла|вижу|видно|обнаруж|удалось\s+найти|содержит|отобража)|отсутству|нет\s+(?:упоминани|слова|такого|этого|надписи|кнопки|фразы)|на\s+(?:экране|скриншоте)\s+нет|не\s+присутству|нечитаем)/i.test(s);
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
    if (!placed) {
      rows.push({ avgCy: it.cy, avgH: it.h, words: [it] });
    }
  }
  rows.sort((a, b) => a.avgCy - b.avgCy);

  // Делим строку на визуальные сегменты при большом горизонтальном разрыве (разные колонки экрана)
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
      x1,
      y1,
      x2,
      y2,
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
        spans.push({
          text: txt,
          norm,
          words: tokens.slice(),
          x1,
          y1,
          x2,
          y2,
          cx: (x1 + x2) / 2,
          cy: (y1 + y2) / 2
        });
      }
    }
  }
  return spans;
}

function isTopHudQuoteHit(hit) {
  if (!hit || !hit.box) return false;
  if (hit.box.y1 >= 185) return false;
  return /[«»"„“]/.test(String(hit.text || "")) || hit.box.y1 < 185;
}

function searchOcrIndexRaw(cleanItems, lines, spans, query, maxHits = 4) {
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
      if (m.ok) {
        pushCand(it.text, it, Math.max(70, 100 - m.penalty));
      }
    }
    // Если одно слово разбилось OCR на 2 токена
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
    // 1) Точные и морфологические (ruStemToken) совпадения по скользящему окну 2..12 слов
    for (const sp of spans) {
      const cTokens = sp.words.map((w) => w.norm);
      if (sp.norm === qNorm) {
        pushCand(sp.text, sp, 100);
        continue;
      }
      if (cTokens.length === qTokens.length) {
        let allOk = true;
        let totalPen = 0;
        for (let k = 0; k < qTokens.length; k++) {
          const m = matchOcrTokens(qTokens[k], cTokens[k]);
          if (!m.ok) { allOk = false; break; }
          totalPen += m.penalty;
        }
        if (allOk) {
          pushCand(sp.text, sp, Math.max(76, 99 - Math.round(totalPen / Math.max(1, qTokens.length) * 1.4)));
          continue;
        }
      }
      const cCompact = sp.norm.replace(/\s+/g, "");
      if (cCompact === qCompact && qCompact.length >= 6) {
        pushCand(sp.text, sp, 96);
      }
    }

    // 2) Устойчивый поиск подпоследовательности внутри визуальной строки (если 1 слово в длинной фразе искажено OCR или пропущен предлог)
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

  // Анти-ловушка верхнего HUD / вкладки браузера: если есть совпадения в основной области экрана (y1 >= 185),
  // они не должны вытесняться цитатами из верхнего оверлея/шапки при близком score!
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
      if (deduped.length >= Math.max(1, Number(maxHits) || 4)) break;
    }
  }
  return deduped.map(({ text, box, score }) => ({ text, box, score }));
}

function searchOcrIndex(ocrItems, query, maxHits = 4) {
  const cleanItems = sanitizeOcrItems(ocrItems);
  const qNorm = normalizeOcrToken(query);
  if (!cleanItems.length || !qNorm || qNorm.length < 2) return [];
  const lines = groupOcrVisualLines(cleanItems);
  const spans = buildOcrLineSpans(cleanItems, 12);

  let hits = searchOcrIndexRaw(cleanItems, lines, spans, query, maxHits);
  if (hits.length) return hits;

  // Если длинная фраза (4+ слов) не совпала целиком — ищем компактную ключевую подфразу (2..3 значимых слова)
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

function formatCompactScreenOcr(ocrItems, maxLines = 160, maxChars = 8000) {
  const clean = sanitizeOcrItems(ocrItems);
  if (!clean.length) return "";
  const lines = groupOcrVisualLines(clean);
  const lineCap = Math.max(20, Math.min(240, Number(maxLines) || 160));
  const charCap = Math.max(1000, Math.min(12000, Number(maxChars) || 8000));
  const out = [];
  const seen = new Set();
  let totalChars = 0;

  for (const ln of lines) {
    if (out.length >= lineCap || totalChars >= charCap) break;
    const txt = String(ln.text || "").replace(/\s+/g, " ").trim();
    if (!txt) continue;
    if (txt.length === 1 && !/[0-9A-Za-zА-ЯЁа-яё]/.test(txt)) continue;
    const key = `${ln.norm}@${Math.round(ln.y1 / 12)},${Math.round(ln.x1 / 40)}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const entry = `${txt}[${ln.x1},${ln.y1},${ln.x2},${ln.y2}]`;
    if (totalChars + entry.length + 1 > charCap && out.length > 0) break;
    out.push(entry);
    totalChars += entry.length + 1;
  }
  if (!out.length) return "";
  return `[SCREEN_OCR (строки экрана, координаты 0..1000 x1,y1,x2,y2)]:\n${out.join("\n")}`;
}

function snapWordMarkersToOcr(markers, ocrItems) {
  if (!Array.isArray(markers) || !markers.length) return [];
  const cleanOcr = sanitizeOcrItems(ocrItems);
  if (!cleanOcr.length) return markers;
  return markers.map((mk) => {
    if (!mk || mk.kind !== "word" || !mk.label) return mk;
    const hits = searchOcrIndex(cleanOcr, mk.label, 6);
    if (!hits.length) return mk;
    let best = hits[0];
    if (mk.box && hits.length > 1) {
      const mcx = (mk.box.x1 + mk.box.x2) / 2;
      const mcy = (mk.box.y1 + mk.box.y2) / 2;
      let bestDist = Infinity;
      for (const h of hits) {
        const hcx = (h.box.x1 + h.box.x2) / 2;
        const hcy = (h.box.y1 + h.box.y2) / 2;
        const dist = Math.hypot(hcx - mcx, hcy - mcy);
        if (dist < bestDist) {
          bestDist = dist;
          best = h;
        }
      }
    }
    return {
      ...mk,
      box: { ...best.box }
    };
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

function applyOcrAntiMissSafeguard({ question = "", text = "", markers = [], ocrItems = [], maxHits = 4 } = {}) {
  const safeMarkers = Array.isArray(markers) ? markers : [];
  const cleanOcr = sanitizeOcrItems(ocrItems);
  if (!cleanOcr.length) {
    return { text, markers: safeMarkers, rescued: false };
  }

  const negReply = isNegativeLocateReply(text);
  const needRescue = safeMarkers.length === 0 || negReply;
  if (!needRescue) {
    return { text, markers: safeMarkers, rescued: false };
  }

  const qTarget = extractLocateTargetQuery(question, "");
  const replyStr = String(text || "").trim();
  const hasLocateContext = Boolean(qTarget)
    || negReply
    || !String(question || "").trim() // 1-hop голосовой режим (транскрипт неизвестен)
    || /(?:раздел|пункт|кнопк|вкладк|строк|экране|скриншот|колонк|слева|справа|вверху|внизу|центре|посередине|упомина|найд|находит|написан|говорит|подсве|обвед)/i.test(replyStr);

  if (!hasLocateContext) {
    return { text, markers: safeMarkers, rescued: false };
  }

  // Приоритет кандидатов: 1) цель из вопроса -> 2) ВСЕ цитаты из ответа (сначала компактные 2..4 слова) -> 3) фоллбэк после «разделе/кнопке/...»
  const candidateTargets = [];
  const seenCand = new Set();
  const addCand = (raw) => {
    const c = cleanExtractedTarget(raw) || String(raw || "").trim();
    const k = normalizeOcrToken(c);
    if (!k || k.length < 2 || seenCand.has(k)) return;
    seenCand.add(k);
    candidateTargets.push(c);
  };

  if (qTarget) addCand(qTarget);
  for (const quote of extractQuotedPhrases(replyStr)) {
    addCand(quote);
  }
  const refRe = /(?:разделе|раздел|пункте|пункт|кнопке|кнопка|вкладке|вкладка|строке|строка|слово|слова|фразу|фраза|надпись|надписи|заголовке|заголовок)\s+([А-ЯЁа-яёA-Za-z0-9_-]{3,40}(?:\s+[А-ЯЁа-яёA-Za-z0-9_-]{2,32})?)/gi;
  let rm;
  while ((rm = refRe.exec(replyStr)) !== null) {
    if (rm[1]) addCand(rm[1]);
  }

  let hits = [];
  for (const cand of candidateTargets) {
    const found = searchOcrIndex(cleanOcr, cand, maxHits);
    if (found.length) {
      hits = found;
      break;
    }
  }
  if (!hits.length) {
    return { text, markers: safeMarkers, rescued: false };
  }

  // Если есть попадание в основную область экрана (y1 >= 185), не засоряем обводку случайными дублями-цитатами из верхнего HUD
  const bodyHits = hits.filter((h) => h.box && h.box.y1 >= 185);
  const finalHits = bodyHits.length ? bodyHits.slice(0, maxHits) : hits.slice(0, maxHits);

  const ocrMarkers = finalHits.map((h) => ({
    kind: "word",
    label: h.text,
    box: { ...h.box },
    contour: []
  }));

  let nextText = replyStr;
  if (!nextText || negReply) {
    const primaryLabel = finalHits[0].text;
    const firstLoc = describeScreenRegionRu(finalHits[0].box);
    if (finalHits.length === 1) {
      nextText = `«${primaryLabel}» найдено ${firstLoc} — подсветил на экране.`;
    } else {
      const extraLocs = finalHits.slice(1).map((h) => describeScreenRegionRu(h.box));
      const uniqExtra = Array.from(new Set(extraLocs)).join(" и ");
      nextText = `«${primaryLabel}» найдено ${firstLoc} (всего ${finalHits.length} совпадения, ещё ${uniqExtra}) — подсветил на экране.`;
    }
  }

  return {
    text: nextText,
    markers: ocrMarkers,
    rescued: true
  };
}

function cleanCopilotResponseText(raw) {
  return stripHudMarkTags(raw)
    .replace(/```[\s\S]*?```/g, (m) => m.replace(/```[a-z0-9_-]*\n?/gi, "").replace(/```/g, ""))
    .replace(/\*\*([^*]+)\*\*/g, "$1")
    .replace(/__([^_]+)__/g, "$1")
    .replace(/^\s*[-*•]\s+/gm, "")
    .replace(/^\s*#+\s+/gm, "")
    .replace(/\r?\n+/g, " ")
    .replace(/\s{2,}/g, " ")
    .trim();
}

function clampCoord1000(val) {
  const n = Number(val);
  if (!Number.isFinite(n)) return null;
  return Math.max(0, Math.min(1000, Math.round(n)));
}

function extractBalancedJsonObject(str, startIdx) {
  const s = String(str || "");
  let depth = 0;
  let inStr = false;
  let esc = false;
  let began = false;
  for (let i = startIdx; i < s.length; i++) {
    const ch = s[i];
    if (inStr) {
      if (esc) { esc = false; continue; }
      if (ch === "\\") { esc = true; continue; }
      if (ch === '"') inStr = false;
      continue;
    }
    if (ch === '"') { inStr = true; continue; }
    if (ch === "{") { depth++; began = true; continue; }
    if (ch === "}") {
      depth--;
      if (began && depth === 0) {
        return s.slice(startIdx, i + 1);
      }
    }
  }
  return "";
}

function parseHudMarkPayload(rawMarkOrText) {
  const src = String(rawMarkOrText || "");
  const tagMatch = src.match(/\[HUD_MARK\s*:/i);
  if (!tagMatch) return { ok: false, items: [] };
  const afterTag = tagMatch.index + tagMatch[0].length;
  const braceIdx = src.indexOf("{", afterTag);
  if (braceIdx < 0) return { ok: false, items: [] };

  const jsonStr = extractBalancedJsonObject(src, braceIdx);
  if (!jsonStr) return { ok: false, items: [] };

  let parsed = null;
  try {
    parsed = JSON.parse(jsonStr);
  } catch (_) {
    return { ok: false, items: [] };
  }

  const rawItems = Array.isArray(parsed && parsed.items) ? parsed.items : [];
  const items = [];
  for (const rawItem of rawItems.slice(0, 8)) {
    if (!rawItem || typeof rawItem !== "object") continue;
    const kind = String(rawItem.kind || "").trim().toLowerCase() === "object" ? "object" : "word";
    const label = String(rawItem.label || "").replace(/\s+/g, " ").trim().slice(0, 48);

    // Парсим и валидируем контур (минимум 4 валидные точки, иначе мягкий fallback на box)
    const rawContour = Array.isArray(rawItem.contour) ? rawItem.contour : [];
    const validPts = [];
    for (const pt of rawContour.slice(0, 32)) {
      if (!pt || typeof pt !== "object") continue;
      const x = clampCoord1000(pt.x);
      const y = clampCoord1000(pt.y);
      if (x !== null && y !== null) validPts.push({ x, y });
    }
    const contour = validPts.length >= 4 ? validPts : [];

    // Парсим и валидируем box (с защитой от инвертированных x1>x2 / y1>y2)
    let box = null;
    if (rawItem.box && typeof rawItem.box === "object") {
      const rx1 = clampCoord1000(rawItem.box.x1);
      const ry1 = clampCoord1000(rawItem.box.y1);
      const rx2 = clampCoord1000(rawItem.box.x2);
      const ry2 = clampCoord1000(rawItem.box.y2);
      if (rx1 !== null && ry1 !== null && rx2 !== null && ry2 !== null) {
        const x1 = Math.min(rx1, rx2);
        const x2 = Math.max(rx1, rx2);
        const y1 = Math.min(ry1, ry2);
        const y2 = Math.max(ry1, ry2);
        if (x2 > x1 || y2 > y1) {
          box = { x1, y1, x2: Math.max(x1 + 2, x2), y2: Math.max(y1 + 2, y2) };
        }
      }
    }
    if (!box && contour.length >= 4) {
      const xs = contour.map((p) => p.x);
      const ys = contour.map((p) => p.y);
      box = {
        x1: Math.min(...xs),
        y1: Math.min(...ys),
        x2: Math.max(...xs),
        y2: Math.max(...ys)
      };
    }
    if (!box) continue;

    items.push({ kind, label, box, contour });
  }

  return { ok: items.length > 0, items };
}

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
  if (valid.length === 2) {
    return `M ${fmt(valid[0].x)} ${fmt(valid[0].y)} L ${fmt(valid[1].x)} ${fmt(valid[1].y)}`;
  }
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
  const bx1 = Number(boxPx.x1);
  const by1 = Number(boxPx.y1);
  const bx2 = Number(boxPx.x2);
  const by2 = Number(boxPx.y2);
  if (![bx1, by1, bx2, by2].every(Number.isFinite)) return "";

  const x1 = Math.min(bx1, bx2);
  const x2 = Math.max(bx1, bx2);
  const y1 = Math.min(by1, by2);
  const y2 = Math.max(by1, by2);
  const rng = mulberry32(seed === undefined ? generateMarkerSeed(0) : seed);

  const padX = 14;
  const padY = 10;
  const rx = Math.max(20, (x2 - x1) / 2 + padX);
  const ry = Math.max(15, (y2 - y1) / 2 + padY);
  const cx = (x1 + x2) / 2 + (rng() * 2 - 1) * 3;
  const cy = (y1 + y2) / 2 + (rng() * 2 - 1) * 3;

  // Естественный наклон эллипса (-5°..+5°) и угол старта (верх-лево 200°..255° или верх-право 285°..340°)
  const tilt = ((rng() * 2 - 1) * 5) * (Math.PI / 180);
  const cosT = Math.cos(tilt);
  const sinT = Math.sin(tilt);
  const startDeg = rng() < 0.58 ? (200 + rng() * 55) : (285 + rng() * 55);
  const startAngle = startDeg * (Math.PI / 180);
  const dir = rng() < 0.5 ? 1 : -1;
  // Открытый штрих длиной 1.06..1.18 оборота (380°..425°) с живым перехлёстом хвостиков
  const turns = 1.06 + rng() * 0.12;
  const sweep = turns * Math.PI * 2;
  const steps = 24 + Math.floor(rng() * 7); // 24..30 точек

  // 3 низкочастотные органичные синусоиды (4%..10% амплитуды, без зубцов)
  const a1 = 0.022 + rng() * 0.024;
  const a2 = 0.015 + rng() * 0.022;
  const a3 = 0.008 + rng() * 0.016;
  const p1 = rng() * Math.PI * 2;
  const p2 = rng() * Math.PI * 2;
  const p3 = rng() * Math.PI * 2;

  const tailSign = rng() < 0.5 ? 1 : -1;
  const startTailPx = (5 + rng() * 5) * tailSign;
  const endTailPx = -(5 + rng() * 5) * tailSign;

  const pts = [];
  for (let i = 0; i <= steps; i++) {
    const t = i / steps;
    const ang = startAngle + dir * t * sweep;
    const wobble = 1
      + a1 * Math.sin(ang + p1)
      + a2 * Math.sin(2 * ang + p2)
      + a3 * Math.sin(3 * ang + p3);

    let tailRadial = 0;
    if (t < 0.18) {
      const k = 1 - (t / 0.18);
      tailRadial = startTailPx * k * k;
    } else if (t > 0.82) {
      const k = (t - 0.82) / 0.18;
      tailRadial = endTailPx * k * k;
    }

    const ux = Math.cos(ang);
    const uy = Math.sin(ang);
    const ex = ux * (rx * wobble + tailRadial);
    const ey = uy * (ry * wobble + tailRadial);
    const px = cx + ex * cosT - ey * sinT;
    const py = cy + ex * sinT + ey * cosT;
    pts.push(clampPtToBounds({ x: px, y: py }, boundsPx));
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
  cx /= n;
  cy /= n;

  const startIdx = Math.floor(rng() * n);
  const dir = rng() < 0.5 ? 1 : -1;
  const overlapCount = Math.max(1, Math.min(3, Math.round(n * 0.12)));
  const totalCount = n + overlapCount + 1;

  const ph1 = rng() * Math.PI * 2;
  const ph2 = rng() * Math.PI * 2;
  const wobbleAmp = 2.0 + rng() * 1.5; // ±2..3.5px мягкое ручное отклонение
  const tailSign = rng() < 0.5 ? 1 : -1;
  const tailSpread = 4.2 + rng() * 3.2;

  const pts = [];
  for (let i = 0; i < totalCount; i++) {
    const idx = ((startIdx + dir * i) % n + n) % n;
    const src = base[idx];
    const t = i / Math.max(1, totalCount - 1);
    const vx = src.x - cx;
    const vy = src.y - cy;
    const vLen = Math.hypot(vx, vy) || 1;
    const nx = vx / vLen;
    const ny = vy / vLen;

    const handWave = wobbleAmp * (0.65 * Math.sin(t * Math.PI * 4 + ph1) + 0.35 * Math.sin(t * Math.PI * 6 + ph2));
    let tailOff = 0;
    if (i === 0) {
      tailOff = tailSpread * tailSign;
    } else if (i === totalCount - 1) {
      tailOff = -tailSpread * tailSign;
    } else if (i === totalCount - 2) {
      tailOff = -tailSpread * 0.45 * tailSign;
    }
    const jitterX = (rng() * 2 - 1) * 1.1;
    const jitterY = (rng() * 2 - 1) * 1.1;
    const px = src.x + nx * (handWave + tailOff) + jitterX;
    const py = src.y + ny * (handWave + tailOff) + jitterY;
    pts.push(clampPtToBounds({ x: px, y: py }, boundsPx));
  }

  return buildCatmullRomOpenPath(pts, 0.5);
}

/**
 * Потоковый фильтр [HUD_MARK:...]: удерживает хвост при появлении '[' и полностью буферизует тег отдельно,
 * гарантируя 0 утечки символов тега в побуквенный вывод, TTS и память сессии.
 */
function createHudMarkStreamFilter() {
  let inMark = false;
  let pending = "";
  let markBuf = "";
  let visibleFull = "";

  function push(chunk) {
    const s = String(chunk || "");
    if (!s) return { visibleDelta: "", visibleFull };
    if (inMark) {
      markBuf += s;
      return { visibleDelta: "", visibleFull };
    }
    pending += s;

    // Проверяем точное появление [HUD_MARK: (регистронезависимо)
    const upper = pending.toUpperCase();
    const hitIdx = upper.indexOf(HUD_MARK_TAG_PREFIX);
    if (hitIdx !== -1) {
      const before = pending.slice(0, hitIdx).replace(/\r?\n+$/, "");
      markBuf = pending.slice(hitIdx);
      pending = "";
      inMark = true;
      if (before) visibleFull += before;
      return { visibleDelta: before, visibleFull };
    }

    // Если хвост после последнего '[' совпадает с префиксом "[HUD_MARK:", удерживаем его до следующего чанка
    const lastBr = pending.lastIndexOf("[");
    if (lastBr !== -1) {
      const tailUpper = upper.slice(lastBr);
      if (tailUpper.length < HUD_MARK_TAG_PREFIX.length && HUD_MARK_TAG_PREFIX.startsWith(tailUpper)) {
        const safePart = pending.slice(0, lastBr);
        pending = pending.slice(lastBr);
        if (safePart) visibleFull += safePart;
        return { visibleDelta: safePart, visibleFull };
      }
    }

    const emit = pending;
    pending = "";
    if (emit) visibleFull += emit;
    return { visibleDelta: emit, visibleFull };
  }

  function flush() {
    let extra = "";
    if (!inMark && pending) {
      extra = pending;
      visibleFull += extra;
      pending = "";
    }
    return {
      visibleDelta: extra,
      visibleFull,
      rawMark: markBuf,
      markers: markBuf ? parseHudMarkPayload(markBuf) : { ok: false, items: [] }
    };
  }

  return { push, flush };
}

function buildSystemPrompt({ gameTitle = "", processName = "" } = {}) {
  const cleanTitle = String(gameTitle || "").replace(/\s+/g, " ").trim().slice(0, 120);
  const cleanProc = String(processName || "").replace(/\s+/g, " ").trim().slice(0, 64);
  const ctxLine = cleanTitle && cleanProc
    ? `Активное окно: «${cleanTitle}» (${cleanProc}).`
    : (cleanTitle ? `Активное окно: «${cleanTitle}».` : (cleanProc ? `Активный процесс: ${cleanProc}.` : "Активное окно на экране игрока."));

  return [
    "Ты — быстрый игровой ИИ-штурман (Game Copilot) для живой помощи во время игры или работы в программе без Alt+Tab.",
    ctxLine,
    "Смотри на скриншот и (если приложено аудио или текст) отвечай на вопрос игрока.",
    "Правила ответа:",
    "1) Отвечай строго на русском языке, максимально конкретно в 1–3 коротких предложения (примерно 25–55 слов).",
    "2) Сразу давай рекомендацию, решение, порядок действий или точное значение эффекта/предмета — без вводных фраз («На скриншоте видно…», «Отличный вопрос!»), без списков и без Markdown-разметки.",
    "3) Если вопрос не задан (только скриншот) — сам выдели самое важное на экране прямо сейчас (выбор предмета/навыка, тактика против врага, что нажать, подсказка по интерфейсу/загадке) и дай краткий практический совет.",
    "4) Опирайся на реальные цифры, названия и элементы со скриншота; если текст мелкий или нечитаем — честно скажи об этом в 1 короткой фразе.",
    "5) AR-ПОДСВЕТКА НА ЭКРАНЕ: Если пользователь просит найти, показать, обвести или спрашивает «где…», «где говорится про…», «где написано о…», «найди…», «покажи…», «куда нажать…» (предмет, элемент интерфейса, враг, иконка, слово или фраза), сначала напиши обычный краткий ответ на русском (1–2 предложения), а в самом конце на отдельной строке ОБЯЗАТЕЛЬНО добавь ровно один тег строго в формате:",
    "[HUD_MARK:{\"items\":[{\"kind\":\"object\"|\"word\",\"label\":\"короткая подпись\",\"box\":{\"x1\":0,\"y1\":0,\"x2\":0,\"y2\":0},\"contour\":[{\"x\":0,\"y\":0}]}]}]",
    "6) НИКОГДА НЕ ПРИДИРАЙСЯ К ПАДЕЖАМ И ОКОНЧАНИЯМ: если спросили «где говорится про быструю навигацию», а на экране написано «…быстрая навигация», НИКОГДА не пиши «на скриншоте нет упоминания» — сразу коротко скажи, в какой части экрана это находится, и ОБЯЗАТЕЛЬНО выведи [HUD_MARK:{\"items\":[{\"kind\":\"word\",\"label\":\"быстрая навигация\",\"box\":{...}}]}]!",
    "Все координаты строго целые числа 0..1000 относительно ПОЛНОГО скриншота: x=0 — левый край, x=1000 — правый край; y=0 — верхний край, y=1000 — нижний край (НЕ путай X и Y!). Для kind=\"word\" (слово, фраза, кнопка, надпись) достаточно точного box. Для kind=\"object\" (предмет, нож, ключ, сундук, враг) обязательно укажи и box, и contour из 8–16 последовательных точек по часовой стрелке вдоль реального силуэта предмета. Если в контексте переданы [SCREEN_OCR] или [OCR_DIRECT_HITS] — обязательно используй эти точные координаты 0..1000 для слов и надписей (включая все найденные вхождения) и НЕ отрицай наличие текста, который есть в [OCR_DIRECT_HITS]/[SCREEN_OCR]. Если вопрос НЕ связан с поиском чего-либо на экране — НИКОГДА не выводи [HUD_MARK]."
  ].join("\n");
}

function createSessionStore({ maxPairs = SESSION_MAX_PAIRS, ttlMs = SESSION_IDLE_TTL_MS, nowFn = () => Date.now() } = {}) {
  let activeProcess = "";
  let lastActivityAt = 0;
  let messages = []; // строго текстовые { role: "user"|"assistant", text: string }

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
    if (messages.length > cap) {
      messages = messages.slice(messages.length - cap);
    }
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

function buildCopilotMessages({
  gameTitle = "",
  processName = "",
  history = [],
  imageBase64 = "",
  audioBase64 = "",
  audioFormat = "wav",
  textPrompt = "",
  ocrItems = [],
  locateQuery = ""
} = {}) {
  const out = [{ role: "system", content: buildSystemPrompt({ gameTitle, processName }) }];

  // Мини-память сессии: строго текст, НИКОГДА не кладём старые картинки/аудио!
  const safeHist = Array.isArray(history) ? history.slice(-SESSION_MAX_PAIRS * 2) : [];
  for (const h of safeHist) {
    if (!h || (h.role !== "user" && h.role !== "assistant")) continue;
    const t = String(h.text || "").trim();
    if (!t) continue;
    out.push({ role: h.role, content: t });
  }

  const userParts = [];
  const cleanImg = String(imageBase64 || "").replace(/^data:image\/[a-z+.-]+;base64,/i, "").trim();
  if (cleanImg) {
    userParts.push({
      type: "image_url",
      image_url: { url: `data:image/jpeg;base64,${cleanImg}` }
    });
  }
  const cleanAudio = String(audioBase64 || "").trim();
  if (cleanAudio) {
    userParts.push({
      type: "input_audio",
      input_audio: { data: cleanAudio, format: String(audioFormat || "wav").toLowerCase() }
    });
  }

  const ocrLines = [];
  const compactOcr = formatCompactScreenOcr(ocrItems, 160, 8000);
  if (compactOcr) ocrLines.push(compactOcr);
  const effectiveLocate = String(locateQuery || "").trim() || extractLocateTargetQuery(textPrompt);
  if (effectiveLocate && Array.isArray(ocrItems) && ocrItems.length) {
    const directHits = searchOcrIndex(ocrItems, effectiveLocate, 4);
    if (directHits.length) {
      const formattedHits = directHits
        .map((h) => `«${h.text}» box(${h.box.x1},${h.box.y1},${h.box.x2},${h.box.y2}) [${describeScreenRegionRu(h.box)}]`)
        .join("; ");
      ocrLines.push(`[OCR_DIRECT_HITS для «${effectiveLocate}»]: ${formattedHits}`);
    }
  }
  const ocrPrefix = ocrLines.length ? `${ocrLines.join("\n")}\n\n` : "";

  const cleanText = String(textPrompt || "").trim();
  if (cleanText) {
    userParts.push({ type: "text", text: `${ocrPrefix}${cleanText}` });
  } else if (cleanAudio) {
    userParts.push({ type: "text", text: `${ocrPrefix}Ответь на голосовой вопрос игрока по этому экрану.` });
  } else {
    userParts.push({ type: "text", text: `${ocrPrefix}Игрок не задал голосовой вопрос. Посмотри на экран и сразу дай главную практическую подсказку по текущей ситуации.` });
  }

  out.push({ role: "user", content: userParts });
  return out;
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
  // Ориентировочные тарифы RouterAI в ₽ / 1M токенов (на случай если провайдер не прислал usage.cost)
  let inPerM = 27;
  let outPerM = 160;
  if (m.includes("gemini-3-flash")) { inPerM = 54; outPerM = 320; }
  else if (m.includes("gpt-4o-mini-transcribe")) { inPerM = 134; outPerM = 533; }
  else if (m.includes("gemini-2.5-flash-lite")) { inPerM = 11; outPerM = 43; }
  const est = (promptTok * inPerM + compTok * outPerM) / 1e6;
  return Math.round(est * 100000) / 100000;
}

function shouldTrySttFallback(httpStatus, errText = "") {
  if (httpStatus === 400 || httpStatus === 422) return true;
  if (/input_audio|audio.*not supported|unsupported.*modalit|invalid.*audio/i.test(String(errText || ""))) return true;
  return false;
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
  const body = {
    model: FALLBACK_STT_MODEL,
    stream: false,
    temperature: 0,
    max_tokens: 120,
    messages: [
      {
        role: "user",
        content: [
          { type: "input_audio", input_audio: { data: cleanAudio, format: String(audioFormat || "wav").toLowerCase() } },
          { type: "text", text: "Транскрибируй точно на русском языке без комментариев." }
        ]
      }
    ]
  };
  const res = await fetchFn(baseUrl, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${apiKey}`
    },
    body: JSON.stringify(body),
    signal
  });
  if (!res.ok) {
    const eTxt = await res.text().catch(() => "");
    return { ok: false, text: "", costRub: 0, ms: Date.now() - t0, error: `STT HTTP ${res.status}: ${eTxt.slice(0, 180)}` };
  }
  const data = await res.json().catch(() => ({}));
  const txt = String(
    data && data.choices && data.choices[0] && data.choices[0].message && data.choices[0].message.content || ""
  ).trim();
  const costRub = estimateCostRubFromUsage(data && data.usage, FALLBACK_STT_MODEL);
  return { ok: Boolean(txt), text: txt, costRub, ms: Date.now() - t0 };
}

async function runSingleStreamRequest({
  apiKey,
  baseUrl,
  model,
  messages,
  signal,
  onDelta,
  onMarkers,
  fetchFn,
  t0
}) {
  const body = {
    model,
    stream: true,
    stream_options: { include_usage: true },
    temperature: 0.3,
    max_tokens: 420,
    messages
  };
  if (/^google\/gemini-/i.test(model)) {
    body.reasoning = { enabled: false };
  }

  const res = await fetchFn(baseUrl, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${apiKey}`
    },
    body: JSON.stringify(body),
    signal
  });

  if (!res.ok) {
    const errText = await res.text().catch(() => "");
    return { ok: false, httpStatus: res.status, error: errText.slice(0, 260) || `HTTP ${res.status}` };
  }

  let rawFullText = "";
  let ttftMs = -1;
  let usage = null;
  const markFilter = createHudMarkStreamFilter();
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
        const piece = delta && typeof delta.content === "string" ? delta.content : "";
        if (piece) {
          rawFullText += piece;
          const filtered = markFilter.push(piece);
          if (filtered.visibleDelta) {
            if (ttftMs < 0) ttftMs = Date.now() - t0;
            if (typeof onDelta === "function") {
              try { onDelta(filtered.visibleDelta, filtered.visibleFull); } catch (_) {}
            }
          }
        }
      } catch (_) {}
    }
  }

  const flushed = markFilter.flush();
  if (flushed.visibleDelta) {
    if (ttftMs < 0) ttftMs = Date.now() - t0;
    if (typeof onDelta === "function") {
      try { onDelta(flushed.visibleDelta, flushed.visibleFull); } catch (_) {}
    }
  }

  const parsedMarkers = flushed.markers && flushed.markers.ok
    ? flushed.markers
    : parseHudMarkPayload(rawFullText);
  const markerItems = parsedMarkers && parsedMarkers.ok ? parsedMarkers.items : [];
  if (markerItems.length && typeof onMarkers === "function") {
    try { onMarkers(markerItems); } catch (_) {}
  }

  const cleaned = cleanCopilotResponseText(flushed.visibleFull || rawFullText);
  return {
    ok: Boolean(cleaned || markerItems.length),
    text: cleaned,
    rawText: rawFullText,
    markers: markerItems,
    ttftMs: ttftMs >= 0 ? ttftMs : (Date.now() - t0),
    usage,
    costRub: estimateCostRubFromUsage(usage, model),
    error: (cleaned || markerItems.length) ? "" : "Пустой ответ от модели"
  };
}

async function streamGameCopilotAnswer({
  apiKey,
  baseUrl = DEFAULT_ROUTER_URL,
  model = DEFAULT_GAME_COPILOT_MODEL,
  gameTitle = "",
  processName = "",
  history = [],
  imageBase64 = "",
  audioBase64 = "",
  audioFormat = "wav",
  textPrompt = "",
  textQuestion = "",
  ocrItems = [],
  ocrPromise = null,
  signal = null,
  onDelta = null,
  onStatus = null,
  onMarkers = null,
  fetchFn = globalThis.fetch,
  timeoutMs = 18000
} = {}) {
  const key = String(apiKey || "").trim();
  if (!key) {
    return { ok: false, error: "Не указан API-ключ RouterAI. Подключите ключ в Настройках.", aborted: false };
  }
  const cleanImg = String(imageBase64 || "").trim();
  const cleanTextQ = String(textQuestion || "").replace(/\s+/g, " ").trim();
  const cleanAudio = cleanTextQ ? "" : String(audioBase64 || "").trim();
  const effectivePrompt = cleanTextQ
    ? `Вопрос игрока: ${cleanTextQ}`
    : String(textPrompt || "").trim();
  if (!cleanImg && !cleanAudio && !effectivePrompt) {
    return { ok: false, error: "Нет ни скриншота, ни вопроса для анализа.", aborted: false };
  }

  let latestOcrItems = Array.isArray(ocrItems) ? ocrItems : [];
  const resolveLatestOcrItems = async (graceMs = 400) => {
    if (latestOcrItems.length > 0 || !ocrPromise) return latestOcrItems;
    try {
      const waited = await Promise.race([
        ocrPromise,
        new Promise((r) => setTimeout(() => r(null), Math.max(10, Number(graceMs) || 400)))
      ]);
      if (Array.isArray(waited) && waited.length) {
        latestOcrItems = waited;
      } else if (waited && Array.isArray(waited.items) && waited.items.length) {
        latestOcrItems = waited.items;
      }
    } catch (_) {}
    return latestOcrItems;
  };

  const finalizeOcrPostProcess = async (rawResult, userQuestionText) => {
    // Даже если на холодном старте OCR не успел до старта LLM, за время ответа модели (~1.5–3с) он уже готов!
    const currentOcr = await resolveLatestOcrItems(400);
    const snapped = snapWordMarkersToOcr(rawResult.markers || [], currentOcr);
    const guarded = applyOcrAntiMissSafeguard({
      question: userQuestionText,
      text: rawResult.text || "",
      markers: snapped,
      ocrItems: currentOcr,
      maxHits: 4
    });
    if (guarded.markers.length && typeof onMarkers === "function") {
      try { onMarkers(guarded.markers); } catch (_) {}
    }
    return {
      text: guarded.text,
      markers: guarded.markers,
      ocrRescued: Boolean(guarded.rescued)
    };
  };

  const primaryModel = resolveCopilotModel(model);
  const t0 = Date.now();
  const localAc = new AbortController();
  let timedOut = false;
  const onExtAbort = () => { try { localAc.abort(); } catch (_) {} };
  if (signal) {
    if (signal.aborted) return { ok: false, aborted: true, error: "Отменено" };
    signal.addEventListener("abort", onExtAbort, { once: true });
  }
  const timer = setTimeout(() => {
    timedOut = true;
    try { localAc.abort(); } catch (_) {}
  }, Math.max(4000, Number(timeoutMs) || 18000));

  try {
    // 1) Главный быстрый 1-hop путь (Image + Audio или Image + Text в одном запросе + гибридный OCR)
    const initialQuestion = cleanTextQ || textPrompt || "";
    const msgs1 = buildCopilotMessages({
      gameTitle,
      processName,
      history,
      imageBase64: cleanImg,
      audioBase64: cleanAudio,
      audioFormat,
      textPrompt: effectivePrompt,
      ocrItems: latestOcrItems,
      locateQuery: extractLocateTargetQuery(initialQuestion)
    });

    let res = await runSingleStreamRequest({
      apiKey: key,
      baseUrl,
      model: primaryModel,
      messages: msgs1,
      signal: localAc.signal,
      onDelta,
      onMarkers: null,
      fetchFn,
      t0
    });

    if (res.ok) {
      const post = await finalizeOcrPostProcess(res, initialQuestion);
      return {
        ok: true,
        text: post.text,
        markers: post.markers,
        ocrRescued: post.ocrRescued,
        modelUsed: primaryModel,
        usedFallbackStt: false,
        transcript: initialQuestion,
        ttftMs: res.ttftMs,
        totalMs: Date.now() - t0,
        costRub: res.costRub,
        usage: res.usage,
        aborted: false
      };
    }

    // 2) Если прикреплено аудио и модель отклонила 1-hop input_audio -> быстрый 2-hop фоллбэк: STT -> Vision + OCR
    if (cleanAudio && shouldTrySttFallback(res.httpStatus, res.error) && !localAc.signal.aborted) {
      if (typeof onStatus === "function") {
        try { onStatus("Распознаю голос…"); } catch (_) {}
      }
      const stt = await transcribeAudioFallback({
        apiKey: key,
        baseUrl,
        audioBase64: cleanAudio,
        audioFormat,
        signal: localAc.signal,
        fetchFn
      });
      if (stt.ok && stt.text && !localAc.signal.aborted) {
        const currentOcr = await resolveLatestOcrItems(120);
        const msgs2 = buildCopilotMessages({
          gameTitle,
          processName,
          history,
          imageBase64: cleanImg,
          audioBase64: "",
          textPrompt: `Вопрос игрока: ${stt.text}`,
          ocrItems: currentOcr,
          locateQuery: extractLocateTargetQuery(stt.text)
        });
        const visRes = await runSingleStreamRequest({
          apiKey: key,
          baseUrl,
          model: primaryModel,
          messages: msgs2,
          signal: localAc.signal,
          onDelta,
          onMarkers: null,
          fetchFn,
          t0
        });
        if (visRes.ok) {
          const post = await finalizeOcrPostProcess(visRes, stt.text);
          return {
            ok: true,
            text: post.text,
            markers: post.markers,
            ocrRescued: post.ocrRescued,
            modelUsed: primaryModel,
            usedFallbackStt: true,
            transcript: stt.text,
            ttftMs: visRes.ttftMs,
            totalMs: Date.now() - t0,
            costRub: Math.round((stt.costRub + visRes.costRub) * 100000) / 100000,
            usage: visRes.usage,
            aborted: false
          };
        }
        res = visRes;
      }
    }

    // 3) Однократный фоллбэк на резервную быструю мультимодальную модель при 5xx / пустом ответе
    const altModel = FALLBACK_GAME_COPILOT_MODELS.find((m) => m !== primaryModel);
    if (altModel && !localAc.signal.aborted) {
      const resAlt = await runSingleStreamRequest({
        apiKey: key,
        baseUrl,
        model: altModel,
        messages: msgs1,
        signal: localAc.signal,
        onDelta,
        onMarkers: null,
        fetchFn,
        t0
      });
      if (resAlt.ok) {
        const post = await finalizeOcrPostProcess(resAlt, initialQuestion);
        return {
          ok: true,
          text: post.text,
          markers: post.markers,
          ocrRescued: post.ocrRescued,
          modelUsed: altModel,
          usedFallbackStt: false,
          transcript: initialQuestion,
          ttftMs: resAlt.ttftMs,
          totalMs: Date.now() - t0,
          costRub: resAlt.costRub,
          usage: resAlt.usage,
          aborted: false
        };
      }
      res = resAlt;
    }

    return {
      ok: false,
      aborted: false,
      totalMs: Date.now() - t0,
      error: res.error || "Не удалось получить подсказку"
    };
  } catch (err) {
    if (localAc.signal.aborted) {
      return {
        ok: false,
        aborted: !timedOut,
        totalMs: Date.now() - t0,
        error: timedOut ? "Таймаут ответа штурмана" : "Отменено"
      };
    }
    return {
      ok: false,
      aborted: false,
      totalMs: Date.now() - t0,
      error: err && err.message ? err.message : String(err)
    };
  } finally {
    clearTimeout(timer);
    if (signal) {
      try { signal.removeEventListener("abort", onExtAbort); } catch (_) {}
    }
  }
}

/**
 * Экономный Vision re-acquire (1 короткий запрос без аудио, ~0.02–0.03 ₽):
 * находит новые координаты 0..1000 предмета после сильного 3D-поворота камеры.
 */
async function reacquireCopilotObject({
  apiKey,
  baseUrl = DEFAULT_ROUTER_URL,
  model = DEFAULT_GAME_COPILOT_MODEL,
  imageBase64 = "",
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
    const hint = prevBox && Number.isFinite(Number(prevBox.x1))
      ? ` Ранее был примерно в (${prevBox.x1},${prevBox.y1},${prevBox.x2},${prevBox.y2}).`
      : "";
    const prompt = `Найди предмет «${cleanLabel}» на текущем кадре.${hint} Верни СТРОГО один JSON без текста: {"found":true,"box":{"x1":0,"y1":0,"x2":0,"y2":0},"contour":[{"x":0,"y":0}]} (координаты целые 0..1000, contour из 8–12 точек по силуэту) или {"found":false} если предмета нет в кадре.`;
    const body = {
      model: resolvedModel,
      stream: false,
      temperature: 0.1,
      max_tokens: 180,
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
    if (/^google\/gemini-/i.test(resolvedModel)) {
      body.reasoning = { enabled: false };
    }
    const res = await fetchFn(baseUrl, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${key}`
      },
      body: JSON.stringify(body),
      signal: localAc.signal
    });
    if (!res.ok) {
      return { ok: false, found: false, box: null, contour: [], costRub: 0, ms: Date.now() - t0 };
    }
    const data = await res.json().catch(() => ({}));
    const costRub = estimateCostRubFromUsage(data && data.usage, resolvedModel);
    const content = String(
      data && data.choices && data.choices[0] && data.choices[0].message && data.choices[0].message.content || ""
    ).trim();
    const bIdx = content.indexOf("{");
    if (bIdx < 0) return { ok: true, found: false, box: null, contour: [], costRub, ms: Date.now() - t0 };
    const jsonStr = extractBalancedJsonObject(content, bIdx);
    if (!jsonStr) return { ok: true, found: false, box: null, contour: [], costRub, ms: Date.now() - t0 };
    const parsed = JSON.parse(jsonStr);
    if (!parsed || parsed.found !== true) {
      return { ok: true, found: false, box: null, contour: [], costRub, ms: Date.now() - t0 };
    }
    const wrapped = parseHudMarkPayload(`[HUD_MARK:${JSON.stringify({ items: [{ kind: "object", label: cleanLabel, box: parsed.box, contour: parsed.contour || [] }] })}]`);
    if (!wrapped.ok || !wrapped.items.length) {
      return { ok: true, found: false, box: null, contour: [], costRub, ms: Date.now() - t0 };
    }
    const item = wrapped.items[0];
    return { ok: true, found: true, box: item.box, contour: item.contour || [], costRub, ms: Date.now() - t0 };
  } catch (_) {
    return { ok: false, found: false, box: null, contour: [], costRub: 0, ms: Date.now() - t0 };
  } finally {
    clearTimeout(timer);
    if (signal) {
      try { signal.removeEventListener("abort", onExtAbort); } catch (_) {}
    }
  }
}

/**
 * Разбивает накапливаемый потоковый текст на завершённые предложения для мгновенной озвучки с 1-й фразы.
 */
function extractReadySentences(fullText, alreadyEmittedLen = 0) {
  const clean = String(fullText || "");
  const tail = clean.slice(Math.max(0, alreadyEmittedLen));
  if (!tail) return { sentences: [], nextOffset: alreadyEmittedLen };
  const sentences = [];
  let cursor = 0;
  // Завершение предложения: . ! ? … перед пробелом/переносом (не дробим числа вида 1.5 или т.д.)
  const re = /[.!?…]+(?=\s+|$)/g;
  let m;
  while ((m = re.exec(tail)) !== null) {
    const endIdx = m.index + m[0].length;
    const candidate = tail.slice(cursor, endIdx).trim();
    // Пропускаем слишком короткие обрывки вроде "т." или "1."
    if (candidate.length >= 12 || (candidate.length >= 4 && /[!?…]$/.test(candidate))) {
      sentences.push(candidate);
      cursor = endIdx;
    }
  }
  return {
    sentences,
    nextOffset: alreadyEmittedLen + cursor
  };
}

module.exports = {
  DEFAULT_ROUTER_URL,
  DEFAULT_GAME_COPILOT_MODEL,
  FALLBACK_GAME_COPILOT_MODELS,
  FALLBACK_STT_MODEL,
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
  normalizeProcessKey,
  stripHudMarkTags,
  normalizeOcrToken,
  ruStemToken,
  editDistanceBounded,
  extractQuotedPhrases,
  extractLocateTargetQuery,
  isNegativeLocateReply,
  groupOcrVisualLines,
  searchOcrIndex,
  formatCompactScreenOcr,
  snapWordMarkersToOcr,
  describeScreenRegionRu,
  applyOcrAntiMissSafeguard,
  cleanCopilotResponseText,
  parseHudMarkPayload,
  buildCatmullRomClosedPath,
  mulberry32,
  generateMarkerSeed,
  buildCatmullRomOpenPath,
  buildHandDrawnCirclePath,
  buildHandDrawnContourPath,
  createHudMarkStreamFilter,
  buildSystemPrompt,
  createSessionStore,
  buildCopilotMessages,
  estimateCostRubFromUsage,
  transcribeAudioFallback,
  streamGameCopilotAnswer,
  reacquireCopilotObject,
  extractReadySentences
};
