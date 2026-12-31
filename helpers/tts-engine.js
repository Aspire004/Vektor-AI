/**
 * Vektor AI — Zero-dependency Neural TTS Engine (Edge Neural + RouterAI + Windows fallback)
 * Работает без внешних npm-зависимостей (только встроенные tls, crypto, fetch) —
 * одинаково стабильно в app.asar и в тихих хотфиксах.
 */
"use strict";

const tls = require("tls");
const crypto = require("crypto");

// ==================== КОНСТАНТЫ И КАТАЛОГ ГОЛОСОВ ====================
const EDGE_HOST = "speech.platform.bing.com";
const EDGE_PORT = 443;
const EDGE_TRUSTED_TOKEN = "6A5AA1D4EAFF4E9FB37E23D68491D6F4";
const EDGE_CHROMIUM_FULL_VER = "143.0.3650.75";
const EDGE_CHROMIUM_MAJOR = EDGE_CHROMIUM_FULL_VER.split(".")[0];
const EDGE_SEC_MS_GEC_VERSION = `2-${EDGE_CHROMIUM_FULL_VER}`;
const EDGE_USER_AGENT = `Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${EDGE_CHROMIUM_MAJOR}.0.0.0 Safari/537.36 Edg/${EDGE_CHROMIUM_MAJOR}.0.0.0`;
const EDGE_ORIGIN = "chrome-extension://jdiccldimpdaibmpdkjnbmckianbfold";
const EDGE_OUTPUT_FORMAT = "audio-24khz-48kbitrate-mono-mp3";
const WIN_EPOCH_OFFSET_SEC = 11644473600n;

const LIVE_AUDIO_MODEL = "openai/gpt-audio-mini";
const DEFAULT_LIVE_AUDIO_VOICE = "ash";
const LIVE_AUDIO_VOICES = [
  { id: "ash", label: "Ash (уверенный мужской)", shortLabel: "Ash" },
  { id: "verse", label: "Verse (живой мужской · самый быстрый)", shortLabel: "Verse" },
  { id: "coral", label: "Coral (тёплый женский)", shortLabel: "Coral" },
  { id: "shimmer", label: "Shimmer (лёгкий женский)", shortLabel: "Shimmer" },
  { id: "sage", label: "Sage (спокойный нейтральный)", shortLabel: "Sage" },
  { id: "alloy", label: "Alloy (универсальный)", shortLabel: "Alloy" }
];

const DEFAULT_TTS_ENGINE = "edge";
const DEFAULT_EDGE_VOICE = "ru-RU-DmitryNeural";
const DEFAULT_ROUTER_MODEL = "qwen/qwen-audio-3.1-tts-flash";
const DEFAULT_ROUTER_VOICE = "qwen-audio-3.1-tts-flash-veter_ru";
const DEFAULT_TTS_RATE = 1.05;

const EDGE_VOICES = [
  {
    id: "ru-RU-DmitryNeural",
    label: "Дмитрий (мужской · RU)",
    shortLabel: "Дмитрий",
    lang: "ru-RU",
    gender: "male",
    note: "По умолчанию — чистый естественный мужской голос"
  },
  {
    id: "ru-RU-SvetlanaNeural",
    label: "Светлана (женский · RU)",
    shortLabel: "Светлана",
    lang: "ru-RU",
    gender: "female",
    note: "Мягкий выразительный женский голос"
  },
  {
    id: "en-US-BrianMultilingualNeural",
    label: "Брайан (мультиязычный мужской · RU+EN)",
    shortLabel: "Брайан (RU+EN)",
    lang: "en-US",
    gender: "male",
    note: "Быстрый и стабильный мужской голос для RU и EN ИТ-терминов"
  },
  {
    id: "en-US-EmmaMultilingualNeural",
    label: "Эмма (мультиязычный женский · RU+EN)",
    shortLabel: "Эмма (RU+EN)",
    lang: "en-US",
    gender: "female",
    note: "Быстрый и естественный женский голос для RU и EN"
  },
  {
    id: "en-US-AndrewMultilingualNeural",
    label: "Эндрю (мультиязычный мужской · RU+EN)",
    shortLabel: "Эндрю (RU+EN)",
    lang: "en-US",
    gender: "male",
    note: "Естественно читает русский текст и английские ИТ-термины"
  },
  {
    id: "en-US-AvaMultilingualNeural",
    label: "Ава (мультиязычный женский · RU+EN)",
    shortLabel: "Ава (RU+EN)",
    lang: "en-US",
    gender: "female",
    note: "Мультиязычный женский голос для RU и EN"
  }
];

// Проверенные живым запросом к RouterAI /api/v1/audio/speech модели и рабочие голоса
const ROUTERAI_TTS_PRESETS = [
  {
    id: "qwen/qwen-audio-3.1-tts-flash",
    name: "Qwen Audio 3.1 TTS Flash",
    tier: "budget",
    tierLabel: "Ультра-бюджет",
    priceHint: "~0,02 ₽ / фраза",
    defaultVoice: "qwen-audio-3.1-tts-flash-veter_ru",
    voices: [
      { id: "qwen-audio-3.1-tts-flash-veter_ru", label: "Ветер (RU)" },
      { id: "longanhuan_v3.1", label: "Longanhuan (мультияз.)" },
      { id: "longanlingxin_v3.1", label: "Longanlingxin (мультияз.)" },
      { id: "anmingyuan_v3.1", label: "Anmingyuan (мультияз.)" }
    ],
    supportsSpeed: true
  },
  {
    id: "google/gemini-3.8-flash-lite-tts",
    name: "Gemini 3.8 Flash Lite TTS",
    tier: "budget",
    tierLabel: "Бюджет · Google",
    priceHint: "~0,05 ₽ / фраза",
    defaultVoice: "Puck",
    voices: [
      { id: "Puck", label: "Puck (живой мужской)" },
      { id: "Zephyr", label: "Zephyr (спокойный)" },
      { id: "Kore", label: "Kore (женский)" },
      { id: "Aoede", label: "Aoede (мягкий женский)" },
      { id: "Charon", label: "Charon (глубокий мужской)" },
      { id: "Fenrir", label: "Fenrir (уверенный мужской)" }
    ],
    supportsSpeed: true
  },
  {
    id: "fish-audio/s2.1-pro",
    name: "Fish Audio S2.1 Pro",
    tier: "balanced",
    tierLabel: "Баланс · быстрый",
    priceHint: "~0,15 ₽ / фраза",
    defaultVoice: "",
    voices: [
      { id: "", label: "Авто (базовый мультиязычный)" }
    ],
    supportsSpeed: true
  },
  {
    id: "microsoft/mai-voice-2.1-flash",
    name: "Microsoft MAI-Voice 2.1 Flash",
    tier: "balanced",
    tierLabel: "Баланс · RU",
    priceHint: "~0,15 ₽ / фраза",
    defaultVoice: "ru-RU-Lev:MAI-Voice-2.1-Flash",
    voices: [
      { id: "ru-RU-Lev:MAI-Voice-2.1-Flash", label: "Лев (мужской · RU)" },
      { id: "ru-RU-Masha:MAI-Voice-2.1-Flash", label: "Маша (женский · RU)" },
      { id: "ru-RU-Grant:MAI-Voice-2.1-Flash", label: "Грант (мужской · RU)" },
      { id: "ru-RU-Harper:MAI-Voice-2.1-Flash", label: "Харпер (женский · RU)" }
    ],
    supportsSpeed: true
  },
  {
    id: "elevenlabs/eleven-flash-v2.5",
    name: "ElevenLabs Flash v2.5",
    tier: "premium",
    tierLabel: "Премиум · быстрый",
    priceHint: "~0,40 ₽ / фраза",
    defaultVoice: "george",
    voices: [
      { id: "george", label: "George (мужской, диктор)" },
      { id: "sarah", label: "Sarah (женский, мягкий)" },
      { id: "adam", label: "Adam (мужской, глубокий)" },
      { id: "alice", label: "Alice (женский, чёткий)" },
      { id: "daniel", label: "Daniel (мужской, ведущий)" },
      { id: "bella", label: "Bella (женский, тёплый)" }
    ],
    supportsSpeed: true
  },
  {
    id: "minimax/speech-2.8-turbo",
    name: "MiniMax Speech 2.8 Turbo",
    tier: "premium",
    tierLabel: "Премиум · RU",
    priceHint: "~0,55 ₽ / фраза",
    defaultVoice: "Russian_ReliableMan",
    voices: [
      { id: "Russian_ReliableMan", label: "Надёжный мужской (RU)" },
      { id: "English_expressive_narrator", label: "Expressive Narrator" },
      { id: "English_CalmWoman", label: "Calm Woman" },
      { id: "English_Gentle-voiced_man", label: "Gentle-voiced Man" }
    ],
    supportsSpeed: true
  }
];

function resolveRouterVoiceForModel(model, voice) {
  const cleanModel = String(model || DEFAULT_ROUTER_MODEL).replace(/^routerai:/i, "").trim() || DEFAULT_ROUTER_MODEL;
  const cleanVoice = typeof voice === "string" ? voice.trim() : "";
  const preset = ROUTERAI_TTS_PRESETS.find((p) => p && String(p.id).toLowerCase() === cleanModel.toLowerCase());
  const ownVoices = new Set(
    (preset && Array.isArray(preset.voices) ? preset.voices : [])
      .map((v) => String(v && v.id || "").trim())
      .filter(Boolean)
  );
  if (preset && preset.defaultVoice) ownVoices.add(String(preset.defaultVoice).trim());
  const foreignVoices = new Set();
  for (const p of ROUTERAI_TTS_PRESETS) {
    if (!p || p === preset) continue;
    if (p.defaultVoice && !ownVoices.has(String(p.defaultVoice).trim())) {
      foreignVoices.add(String(p.defaultVoice).trim());
    }
    for (const v of (Array.isArray(p.voices) ? p.voices : [])) {
      const vid = String(v && v.id || "").trim();
      if (vid && !ownVoices.has(vid)) foreignVoices.add(vid);
    }
  }
  if (!cleanVoice || foreignVoices.has(cleanVoice)) {
    return preset ? (preset.defaultVoice || "") : "";
  }
  return cleanVoice;
}

let edgeClockSkewSec = 0; // авто-коррекция рассинхрона часов по заголовку Date при 403
const EDGE_DEGRADED_TTL_MS = 30 * 60 * 1000; // 30 мин cooldown, чтобы перегруженный голос не тормозил диалог
const edgeDegradedVoices = new Map(); // voiceId -> degradedUntilMs (защита от #512 burst overload)
let routerTtsCatalogCache = { items: null, fetchedAt: 0 };

// Пул из 1 прогретого TLS+WebSocket соединения для Edge TTS (экономит 300-500 мс на рукопожатие в режиме «Собеседник»)
const WARM_EDGE_TTL_MS = 18000;
let warmEdgeEntry = null; // { socket, rxBuf, createdAt, timer }
let warmEdgeConnecting = null; // Promise | null
let edgeWarmPoolActive = false;

// ==================== ПРЕПРОЦЕССОР И НАРЕЗКА ТЕКСТА ====================

function clampRate(rate) {
  const n = Number(rate);
  if (!isFinite(n)) return DEFAULT_TTS_RATE;
  return Math.max(0.8, Math.min(1.4, Math.round(n * 100) / 100));
}

function escapeXml(str) {
  return String(str || "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

function rateToEdgePercent(rate) {
  const r = clampRate(rate);
  const pct = Math.round((r - 1) * 100);
  return pct >= 0 ? `+${pct}%` : `${pct}%`;
}

/**
 * Умная очистка текста ответа ИИ / выделенного фрагмента для живого произношения.
 * Вырезает Markdown, блоки кода, таблицы, длинные URL, пути Windows и эмодзи.
 */
function prepareTextForSpeech(rawText) {
  let s = String(rawText || "");
  if (!s.trim()) return "";

  // 1. Внутренние теги рассуждений и легаси-блоки агента
  s = s
    .replace(/<(analysis|summary|think|reasoning)>[\s\S]*?<\/\1>/gi, " ")
    .replace(/<(analysis|summary|think|reasoning)>[\s\S]*$/gi, " ")
    .replace(/<[｜|]+DSML[｜|]+[\s\S]*$/gi, " ")
    .replace(/\[(PC_ACTIONS|PC_FILE|AGENT_PLAN|CHOICES)[\s\S]*?\[\/\1\]/gi, " ")
    .replace(/\[(PC_ACTIONS|PC_FILE|AGENT_PLAN|CHOICES)[\s\S]*$/gi, " ");

  // 2. Блоки кода (```...```) → короткая естественная ремарка
  s = s.replace(/```[\s\S]*?```/g, " — код в чате. ");
  // Незакрытый блок кода во время стрима
  s = s.replace(/```[\s\S]*$/g, " ");

  // 3. Markdown-таблицы (3+ строки с |...|) → короткая ремарка или очистка разделителей
  s = s.replace(/(?:^|\n)(?:\s*\|[^\n]+\|\s*\n){3,}/g, "\nТаблица в чате.\n");
  s = s.replace(/^\s*\|?\s*[:\-]{2,}(?:\s*\|\s*[:\-]{2,})+\s*\|?\s*$/gm, " ");

  // 4. Ссылки [текст](url) → текст, картинки ![alt](url) → alt
  s = s.replace(/!\[([^\]]*)\]\([^)]+\)/g, (_, alt) => (alt ? ` ${alt} ` : " "));
  s = s.replace(/\[([^\]]+)\]\([^)]+\)/g, "$1");

  // 5. Длинные URL и Windows-пути
  s = s.replace(/\b(?:https?|ftp|file):\/\/[^\s<>()]+/gi, " ");
  s = s.replace(/\b[A-Za-z]:\\(?:[^\s"'<>|*?]+\\)*[^\s"'<>|*?]+/g, " ");

  // 6. Инлайн-код `expr` → если короткое слово/команда, оставляем текст; если длинный кусок кода со скобками — убираем шум
  s = s.replace(/`([^`\n]+)`/g, (_, inner) => {
    const t = String(inner || "").trim();
    if (!t) return " ";
    if (t.length > 48 || /[{}[\];=<>\\]{3,}/.test(t)) return " ";
    return ` ${t} `;
  });

  // 7. Markdown-заголовки, цитаты, маркеры списков, форматирование
  s = s
    .replace(/^\s{0,3}#{1,6}\s+/gm, "")
    .replace(/^\s*>\s?/gm, "")
    .replace(/^\s*[-*•●▪▸►✓✔✅❌⚠⚡]+\s+/gm, "")
    .replace(/^\s*\d+[.)]\s+/gm, "")
    .replace(/^\s*[-_=*]{3,}\s*$/gm, " ")
    .replace(/(\*\*|__|~~)(.*?)\1/g, "$2")
    .replace(/[*_`~|>]/g, " ");

  // 8. Эмодзи, пиктограммы и декоративные символы
  try {
    s = s.replace(/[\p{Extended_Pictographic}\p{Emoji_Presentation}\uFE0E\uFE0F\u200D]/gu, " ");
  } catch (_) {
    s = s.replace(/[\uD800-\uDBFF][\uDC00-\uDFFF]/g, " ");
  }

  // 9. Переносы строк → паузы-точки там, где не было знака препинания
  s = s
    .replace(/\r\n/g, "\n")
    .replace(/([^\n.!?…,:;—–-])\n+/g, "$1. ")
    .replace(/\n+/g, " ")
    .replace(/\s+([.,!?;:])/g, "$1")
    .replace(/([.!?…])\s*\1+/g, "$1")
    .replace(/\s+/g, " ")
    .trim();

  // Убираем схлопнутые дубли ремарки «код в чате»
  s = s.replace(/(?:—\s*код в чате\.\s*){2,}/gi, "— код в чате. ").trim();
  return s;
}

/**
 * Делит очищенный текст по границам предложений (.!?…) на естественные фразы <= maxLen.
 */
function splitSpeechChunks(cleanText, maxLen = 240) {
  const limit = Math.max(80, Math.min(600, Number(maxLen) || 240));
  const text = String(cleanText || "").replace(/\s+/g, " ").trim();
  if (!text) return [];
  if (text.length <= limit) return [text];

  // Разбиваем на предложения, сохраняя знаки препинания
  const rawSentences = text.match(/[^.!?…]+[.!?…]+(?:\s+|$)|[^.!?…]+$/g) || [text];
  const chunks = [];
  let buf = "";

  const pushLong = (str) => {
    let rem = str.trim();
    while (rem.length > limit) {
      let cut = -1;
      // Сначала ищем границу по запятой / точке с запятой / тире ближе к концу лимита
      const windowStr = rem.slice(0, limit);
      const punctM = windowStr.match(/^([\s\S]{40,}[,;—–:])\s+/);
      if (punctM) {
        cut = punctM[1].length;
      } else {
        const sp = windowStr.lastIndexOf(" ");
        cut = sp >= 40 ? sp : limit;
      }
      const head = rem.slice(0, cut).trim();
      if (head) chunks.push(head);
      rem = rem.slice(cut).trim();
    }
    if (rem) buf = rem;
  };

  for (const rawS of rawSentences) {
    const s = rawS.trim();
    if (!s) continue;
    if (!buf) {
      if (s.length <= limit) buf = s;
      else pushLong(s);
    } else if (buf.length + 1 + s.length <= limit) {
      buf += " " + s;
    } else {
      chunks.push(buf);
      buf = "";
      if (s.length <= limit) buf = s;
      else pushLong(s);
    }
  }
  if (buf.trim()) chunks.push(buf.trim());
  return chunks;
}

// ==================== EDGE NEURAL TTS (RFC6455 OVER TLS + SEC-MS-GEC v2) ====================

const GEC_SHA256_INIT = [
  0x6A09E667, 0xBB67AE85, 0x3C6EF372, 0xA54FF53A,
  0x510E527F, 0x9B05688C, 0x1F83D9AB, 0x5BE0CD19
];
const GEC_SHA256_STATE = [
  0xFD9FBEA2, 0x91243CE7, 0xBE499094, 0xCD2E1E0A,
  0x6C006F49, 0x04BD35AB, 0xFEB0A7E4, 0x03EFFBD2
];
const GEC_SHA256_SCHED = [
  0xEB24BF9E, 0x1558691F, 0xA0C09EE2, 0x0CFA32BA,
  0xA622EE8C, 0xD1DD9491, 0xC0DD25A0, 0xF9E70AB6,
  0xF0C31573, 0x7058CE4E, 0x7188E606, 0x00E5AB33,
  0xD258B060, 0x72766564
];
const GEC_SHA256_K = [
  0x428A2F98, 0x71374491, 0xB5C0FBCF, 0xE9B5DBA5, 0x3956C25B, 0x59F111F1, 0x923F82A4, 0xAB1C5ED5,
  0xD807AA98, 0x12835B01, 0x243185BE, 0x550C7DC3, 0x72BE5D74, 0x80DEB1FE, 0x9BDC06A7, 0xC19BF174,
  0xE49B69C1, 0xEFBE4786, 0x0FC19DC6, 0x240CA1CC, 0x2DE92C6F, 0x4A7484AA, 0x5CB0A9DC, 0x76F988DA,
  0x983E5152, 0xA831C66D, 0xB00327C8, 0xBF597FC7, 0xC6E00BF3, 0xD5A79147, 0x06CA6351, 0x14292967,
  0x27B70A85, 0x2E1B2138, 0x4D2C6DFC, 0x53380D13, 0x650A7354, 0x766A0ABB, 0x81C2C92E, 0x92722C85,
  0xA2BFE8A1, 0xA81A664B, 0xC24B8B70, 0xC76C51A3, 0xD192E819, 0xD6990624, 0xF40E3585, 0x106AA070,
  0x19A4C116, 0x1E376C08, 0x2748774C, 0x34B0BCB5, 0x391C0CB3, 0x4ED8AA4A, 0x5B9CCA4F, 0x682E6FF3,
  0x748F82EE, 0x78A5636F, 0x84C87814, 0x8CC70208, 0x90BEFFFA, 0xA4506CEB, 0xBEF9A3F7, 0xC67178F2
];
const GEC_SHA256_ADJ = 0xC9DC06A7;
const GEC_SHA256_K_BLK = [...GEC_SHA256_K.slice(0, 14), GEC_SHA256_ADJ, ...GEC_SHA256_K.slice(15)];
const GEC_CS64_COEFF = [
  [0xE82E91B1, 0xB32700D0], [0x44DE24C6, 0x88DFF51D], [0x3BEB65BC, 0x29514038],
  [0xC89C5933, 0xB328CBDF], [0x8D1EC211, 0xD405B4D5], [0x314EF5D5, 0x26E55F3C],
  [0xE92491B1, 0x607801C6], [0xF0A5B9D5, 0x82B2C1FB], [0x06064CF3, 0xFA51A3DA],
  [0xDA79FA60, 0x207CC464], [0xBED20560, 0x3C3C74F3], [0x89F9C9F8, 0xD2D14B61],
  [0x35FA38C6, 0xBB04A2C1], [0xCB49E3C6, 0xC5626167]
];

const rotr32 = (v, n) => (((v >>> n) | (v << (32 - n))) >>> 0);
const rol16 = (v) => (((v << 16) | (v >>> 16)) >>> 0);
const sigma0_32 = (v) => (rotr32(v, 7) ^ rotr32(v, 18) ^ (v >>> 3)) >>> 0;
const sigma1_32 = (v) => (rotr32(v, 17) ^ rotr32(v, 19) ^ (v >>> 10)) >>> 0;

function gecSha256Expand(words, firstWord = 16) {
  for (let i = firstWord; i < 64; i++) {
    const s1 = sigma1_32(words[i - 2]);
    const s0 = sigma0_32(words[i - 15]);
    words[i] = (s1 + words[i - 7] + s0 + words[i - 16]) >>> 0;
  }
}

function gecSha256Rounds(state, words, firstRound = 0) {
  let [a, b, c, d, e, f, g, h] = state;
  const K = firstRound === 14 ? GEC_SHA256_K_BLK : GEC_SHA256_K;
  for (let i = firstRound; i < 64; i++) {
    const S1 = (rotr32(e, 6) ^ rotr32(e, 11) ^ rotr32(e, 25)) >>> 0;
    const ch = (g ^ (e & (f ^ g))) >>> 0;
    const t1 = (h + S1 + ch + K[i] + words[i]) >>> 0;
    const S0 = (rotr32(a, 2) ^ rotr32(a, 13) ^ rotr32(a, 22)) >>> 0;
    const maj = ((a & b) | (c & (a | b))) >>> 0;
    const t2 = (S0 + maj) >>> 0;
    h = g; g = f; f = e;
    e = (d + t1) >>> 0;
    d = c; c = b; b = a;
    a = (t1 + t2) >>> 0;
  }
  return [a, b, c, d, e, f, g, h];
}

function gecSha256Digest(dataBuf) {
  const words0 = new Array(64).fill(0);
  words0[14] = ((dataBuf[0] << 16) | (dataBuf[1] << 8) | dataBuf[2]) >>> 0;
  words0[15] = dataBuf.readUInt32BE(3);
  for (let i = 16; i < 30; i++) {
    let val = GEC_SHA256_SCHED[i - 16];
    if (i - 2 >= 14) {
      const s1 = sigma1_32(words0[i - 2]);
      val = (val + (i === 16 ? ((s1 ^ 0x000B92C0) >>> 0) : s1)) >>> 0;
    }
    if (i - 7 >= 14) val = (val + words0[i - 7]) >>> 0;
    if (i - 15 >= 14) {
      const s0 = sigma0_32(words0[i - 15]);
      val = (val + (i === 29 ? ((s0 ^ 0x059C0B80) >>> 0) : s0)) >>> 0;
    }
    words0[i] = val >>> 0;
  }
  words0[30] = (
    sigma1_32(words0[28]) + words0[23] + sigma0_32(words0[15]) + words0[14] + GEC_SHA256_ADJ - GEC_SHA256_K[14]
  ) >>> 0;
  gecSha256Expand(words0, 31);
  const w0 = gecSha256Rounds(GEC_SHA256_STATE, words0, 14);
  let state = GEC_SHA256_INIT.map((x, idx) => (x + w0[idx]) >>> 0);

  const length = 57 + dataBuf.length;
  const tail = dataBuf.subarray(7);
  const padZeros = (((55 - length) % 64) + 64) % 64;
  const padded = Buffer.alloc(tail.length + 1 + padZeros + 8);
  tail.copy(padded, 0);
  padded[tail.length] = 0x80;
  padded.writeBigUInt64BE(BigInt(length) * 8n, padded.length - 8);

  for (let off = 0; off < padded.length; off += 64) {
    const words = new Array(64);
    for (let j = 0; j < 16; j++) words[j] = padded.readUInt32BE(off + j * 4);
    gecSha256Expand(words, 16);
    const wrk = gecSha256Rounds(state, words, 0);
    state = state.map((x, idx) => (x + wrk[idx]) >>> 0);
  }
  const out = Buffer.allocUnsafe(32);
  for (let i = 0; i < 8; i++) out.writeUInt32BE(state[i], i * 4);
  return out;
}

function gecCs64Digest(dataBuf, digestBuf) {
  const keyA = (digestBuf.readUInt32LE(0) | 1) >>> 0;
  const keyB = (digestBuf.readUInt32LE(4) | 1) >>> 0;
  const fA = Math.imul(keyA, 0x82893933) >>> 0;
  const fB = Math.imul(keyB, 0x82893933) >>> 0;

  const terms = [];
  const offsets = [];
  for (let i = 0; i < GEC_CS64_COEFF.length; i++) {
    terms.push(Math.imul(GEC_CS64_COEFF[i][0], i % 2 === 0 ? fA : fB) >>> 0);
    offsets.push(GEC_CS64_COEFF[i][1] >>> 0);
  }

  const prefixed = Buffer.concat([Buffer.from([0]), dataBuf]);
  const padLen = (4 - (prefixed.length % 4)) % 4;
  const aligned = padLen ? Buffer.concat([prefixed, Buffer.alloc(padLen)]) : prefixed;
  const words = [];
  for (let i = 0; i < aligned.length; i += 4) words.push(aligned.readUInt32LE(i));
  if (words.length % 2 === 1) words.push(0);

  for (let i = 0; i < words.length; i++) {
    let term = Math.imul(words[i], i % 2 === 0 ? keyA : keyB) >>> 0;
    let offset = Math.imul(rol16(words[i]), i % 2 === 0 ? 0xEF0569FB : 0xC31713DB) >>> 0;
    if (i === 0) {
      term = (term + (Math.imul(0xF2F90B1A, fA) >>> 0)) >>> 0;
      offset = (offset + 0x0B1A0000) >>> 0;
    }
    terms.push(term);
    offsets.push(offset);
  }

  let swapAcc = 0, swapLast = 0, st = 0, acc = 0;
  for (let i = 0; i < terms.length; i += 2) {
    const x = terms[i];
    const y = terms[i + 1];
    let t = rol16((offsets[i] + x) >>> 0);
    let q = Math.imul(t, 0x76F50F34) >>> 0;
    swapAcc = (swapAcc + ((Math.imul(rol16(q), 0xC3EFEA97) + q) >>> 0)) >>> 0;
    t = rol16((offsets[i + 1] + y) >>> 0);
    q = Math.imul(t, 0x1881CE3C) >>> 0;
    swapLast = (Math.imul(rol16(q), 0x35BD1EC9) + q) >>> 0;
    swapAcc = (swapAcc + swapLast) >>> 0;

    st = (Math.imul(st, keyA) + x) >>> 0;
    st = Math.imul(rol16(st), 0xCF98B111) >>> 0;
    st = Math.imul(rol16(st), 0x87085B9F) >>> 0;
    st = Math.imul(rol16(st), 0x12CEB96D) >>> 0;
    st = Math.imul(rol16(st), 0x257E1D83) >>> 0;
    acc = (acc + st) >>> 0;

    t = (Math.imul(st, keyB) + y) >>> 0;
    t = Math.imul(rol16(t), 0xA27416F5) >>> 0;
    t = Math.imul(rol16(t), 0xD38396FF) >>> 0;
    st = Math.imul(rol16(Math.imul(rol16(t), 0x7C932B89) >>> 0), 0xBFA49F69) >>> 0;
    acc = (acc + st) >>> 0;
  }

  const out = Buffer.allocUnsafe(8);
  out.writeUInt32LE((swapLast ^ st) >>> 0, 0);
  out.writeUInt32LE((swapAcc ^ acc) >>> 0, 4);
  return out;
}

function generateSecMsGec(skewSec = edgeClockSkewSec) {
  const nowSec = BigInt(Math.floor(Date.now() / 1000) + Math.round(skewSec || 0));
  let ticks = nowSec + WIN_EPOCH_OFFSET_SEC;
  ticks -= ticks % 300n;
  const ticks100ns = ticks * 10000000n;
  const dataBuf = Buffer.from(`${ticks100ns.toString()}${EDGE_TRUSTED_TOKEN}`, "ascii");
  const digest = gecSha256Digest(dataBuf);
  const cs64 = gecCs64Digest(dataBuf, digest);
  return `${cs64.toString("hex").toUpperCase()}-${digest.toString("hex").toUpperCase()}`;
}

function generateMuid() {
  return crypto.randomBytes(16).toString("hex").toUpperCase();
}

function generateReqId() {
  return crypto.randomBytes(16).toString("hex");
}

function formatEdgeTimestamp() {
  // Формат: "Sat Dec 26 2026 12:34:56 GMT+0000 (Coordinated Universal Time)"
  const d = new Date(Date.now() + Math.round((edgeClockSkewSec || 0) * 1000));
  const days = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
  const months = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
  const pad = (n) => String(n).padStart(2, "0");
  return `${days[d.getUTCDay()]} ${months[d.getUTCMonth()]} ${pad(d.getUTCDate())} ${d.getUTCFullYear()} ${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}:${pad(d.getUTCSeconds())} GMT+0000 (Coordinated Universal Time)`;
}

function encodeWsClientFrame(opcode, payloadBuf) {
  const payload = Buffer.isBuffer(payloadBuf) ? payloadBuf : Buffer.from(String(payloadBuf || ""), "utf8");
  const len = payload.length;
  let headerLen = 2;
  if (len >= 126 && len < 65536) headerLen += 2;
  else if (len >= 65536) headerLen += 8;

  const maskKey = crypto.randomBytes(4);
  const frame = Buffer.allocUnsafe(headerLen + 4 + len);
  frame[0] = 0x80 | (opcode & 0x0F); // FIN=1

  let off = 2;
  if (len < 126) {
    frame[1] = 0x80 | len;
  } else if (len < 65536) {
    frame[1] = 0x80 | 126;
    frame.writeUInt16BE(len, 2);
    off = 4;
  } else {
    frame[1] = 0x80 | 127;
    frame.writeBigUInt64BE(BigInt(len), 2);
    off = 10;
  }

  maskKey.copy(frame, off);
  off += 4;
  for (let i = 0; i < len; i++) {
    frame[off + i] = payload[i] ^ maskKey[i & 3];
  }
  return frame;
}

function formatEdgeVoiceName(voice) {
  const v = String(voice || DEFAULT_EDGE_VOICE).trim() || DEFAULT_EDGE_VOICE;
  if (/^Microsoft Server Speech Text to Speech Voice \(.+,.+\)$/.test(v)) return v;
  const m = v.match(/^([a-z]{2,}(?:-[A-Z][a-z]{3})?)-([A-Z]{2,})-(.+Neural)$/);
  if (!m) return `Microsoft Server Speech Text to Speech Voice (ru-RU, DmitryNeural)`;
  let lang = m[1];
  let region = m[2];
  let name = m[3];
  const dashIdx = name.indexOf("-");
  if (dashIdx !== -1) {
    region = `${region}-${name.slice(0, dashIdx)}`;
    name = name.slice(dashIdx + 1);
  }
  return `Microsoft Server Speech Text to Speech Voice (${lang}-${region}, ${name})`;
}

function buildEdgeSsml(text, voice, rate) {
  const fullVoice = formatEdgeVoiceName(voice);
  const rateStr = rateToEdgePercent(rate);
  return (
    `<speak version='1.0' xmlns='http://www.w3.org/2001/10/synthesis' xml:lang='en-US'>` +
    `<voice name='${escapeXml(fullVoice)}'>` +
    `<prosody pitch='+0Hz' rate='${rateStr}' volume='+0%'>${escapeXml(text)}</prosody>` +
    `</voice></speak>`
  );
}

function closeWarmEdgeSocket(disablePool = false) {
  if (disablePool) edgeWarmPoolActive = false;
  if (warmEdgeEntry) {
    try { if (warmEdgeEntry.timer) clearTimeout(warmEdgeEntry.timer); } catch (_) {}
    try {
      if (warmEdgeEntry.socket) {
        warmEdgeEntry.socket.removeAllListeners();
        warmEdgeEntry.socket.destroy();
      }
    } catch (_) {}
    warmEdgeEntry = null;
  }
}

function connectEdgeWs({ timeoutMs = 6000, signal = null } = {}) {
  return new Promise((resolve, reject) => {
    if (signal && signal.aborted) {
      const err = new Error("Aborted");
      err.aborted = true;
      return reject(err);
    }

    const connId = generateReqId();
    const secMsGec = generateSecMsGec(edgeClockSkewSec);
    const wsKey = crypto.randomBytes(16).toString("base64");
    const muid = generateMuid();
    const wsPath = `/consumer/speech/synthesize/readaloud/edge/v1?TrustedClientToken=${EDGE_TRUSTED_TOKEN}&ConnectionId=${connId}&Sec-MS-GEC=${secMsGec}&Sec-MS-GEC-Version=${EDGE_SEC_MS_GEC_VERSION}`;

    let settled = false;
    let rxBuf = Buffer.alloc(0);
    let socket = null;
    let timer = null;

    const cleanupOnFail = () => {
      if (timer) { clearTimeout(timer); timer = null; }
      if (signal && onAbort) {
        try { signal.removeEventListener("abort", onAbort); } catch (_) {}
      }
      if (socket) {
        try { socket.removeAllListeners(); } catch (_) {}
        try { socket.destroy(); } catch (_) {}
        socket = null;
      }
    };

    const fail = (err) => {
      if (settled) return;
      settled = true;
      cleanupOnFail();
      reject(err);
    };

    const onAbort = () => {
      const err = new Error("Aborted");
      err.aborted = true;
      fail(err);
    };
    if (signal) signal.addEventListener("abort", onAbort, { once: true });

    timer = setTimeout(() => {
      const err = new Error(`Edge TTS handshake timeout (${timeoutMs}ms)`);
      err.code = "ETIMEDOUT";
      fail(err);
    }, timeoutMs);

    socket = tls.connect(
      {
        host: EDGE_HOST,
        port: EDGE_PORT,
        servername: EDGE_HOST,
        rejectUnauthorized: true
      },
      () => {
        if (settled) return;
        const reqLines = [
          `GET ${wsPath} HTTP/1.1`,
          `Host: ${EDGE_HOST}`,
          `Upgrade: websocket`,
          `Connection: Upgrade`,
          `Sec-WebSocket-Key: ${wsKey}`,
          `Sec-WebSocket-Version: 13`,
          `Pragma: no-cache`,
          `Cache-Control: no-cache`,
          `Origin: ${EDGE_ORIGIN}`,
          `User-Agent: ${EDGE_USER_AGENT}`,
          `Accept-Encoding: gzip, deflate, br, zstd`,
          `Accept-Language: en-US,en;q=0.9`,
          `Cookie: muid=${muid};`,
          "",
          ""
        ];
        try {
          socket.write(reqLines.join("\r\n"), "ascii");
        } catch (e) {
          fail(e);
        }
      }
    );

    const onData = (chunk) => {
      if (settled) return;
      rxBuf = rxBuf.length ? Buffer.concat([rxBuf, chunk]) : chunk;
      const headerEnd = rxBuf.indexOf("\r\n\r\n");
      if (headerEnd === -1) {
        if (rxBuf.length > 16384) fail(new Error("Edge TTS HTTP header too large"));
        return;
      }
      const headerText = rxBuf.subarray(0, headerEnd).toString("utf8");
      const leftover = Buffer.from(rxBuf.subarray(headerEnd + 4));

      const statusM = headerText.match(/^HTTP\/\d\.\d\s+(\d{3})/i);
      const statusCode = statusM ? Number(statusM[1]) : 0;
      if (statusCode !== 101) {
        const dateM = headerText.match(/^Date:\s*(.+)$/im);
        const err = new Error(`Edge TTS HTTP ${statusCode || "ERR"}`);
        err.statusCode = statusCode;
        err.serverDate = dateM ? dateM[1].trim() : "";
        return fail(err);
      }

      settled = true;
      if (timer) { clearTimeout(timer); timer = null; }
      if (signal) {
        try { signal.removeEventListener("abort", onAbort); } catch (_) {}
      }
      socket.removeListener("data", onData);
      socket.removeListener("error", onErr);
      socket.removeListener("close", onClose);
      resolve({ socket, leftover });
    };

    const onErr = (err) => fail(err);
    const onClose = () => fail(new Error("Edge TTS socket closed during handshake"));
    socket.on("data", onData);
    socket.on("error", onErr);
    socket.on("close", onClose);
  });
}

async function prewarmEdgeSocket(enablePool = true) {
  if (enablePool) edgeWarmPoolActive = true;
  if (warmEdgeEntry && warmEdgeEntry.socket && !warmEdgeEntry.socket.destroyed && warmEdgeEntry.socket.writable && (Date.now() - warmEdgeEntry.createdAt) < WARM_EDGE_TTL_MS - 2000) {
    return true;
  }
  if (warmEdgeConnecting) return warmEdgeConnecting;
  closeWarmEdgeSocket(false);
  warmEdgeConnecting = (async () => {
    try {
      const conn = await connectEdgeWs({ timeoutMs: 5500 });
      if (!edgeWarmPoolActive || !conn.socket || conn.socket.destroyed) {
        try { conn.socket.destroy(); } catch (_) {}
        return false;
      }
      const entry = {
        socket: conn.socket,
        rxBuf: conn.leftover || Buffer.alloc(0),
        createdAt: Date.now(),
        timer: null
      };
      const dropEntry = () => {
        if (warmEdgeEntry === entry) closeWarmEdgeSocket(false);
      };
      entry.socket.on("error", dropEntry);
      entry.socket.on("close", dropEntry);
      entry.socket.on("data", (d) => {
        if (warmEdgeEntry === entry) {
          entry.rxBuf = entry.rxBuf.length ? Buffer.concat([entry.rxBuf, d]) : d;
        }
      });
      entry.timer = setTimeout(dropEntry, WARM_EDGE_TTL_MS);
      warmEdgeEntry = entry;
      return true;
    } catch (err) {
      if (err && err.statusCode === 403 && err.serverDate) {
        const serverMs = Date.parse(err.serverDate);
        if (isFinite(serverMs)) edgeClockSkewSec = Math.round((serverMs - Date.now()) / 1000);
      }
      return false;
    } finally {
      warmEdgeConnecting = null;
    }
  })();
  return warmEdgeConnecting;
}

function takeWarmEdgeSocket() {
  if (!warmEdgeEntry) return null;
  const entry = warmEdgeEntry;
  warmEdgeEntry = null;
  if (entry.timer) { clearTimeout(entry.timer); entry.timer = null; }
  if (!entry.socket || entry.socket.destroyed || !entry.socket.writable || (Date.now() - entry.createdAt) >= WARM_EDGE_TTL_MS) {
    try { if (entry.socket) { entry.socket.removeAllListeners(); entry.socket.destroy(); } } catch (_) {}
    return null;
  }
  entry.socket.removeAllListeners();
  return { socket: entry.socket, leftover: entry.rxBuf || Buffer.alloc(0), prewarmed: true };
}

function synthesizeEdgeAttempt({ text, voice, rate, timeoutMs, signal, onChunk = null }) {
  return new Promise(async (resolve, reject) => {
    if (signal && signal.aborted) {
      const err = new Error("Aborted");
      err.aborted = true;
      return reject(err);
    }

    const reqId = generateReqId();
    const audioChunks = [];
    let totalBytes = 0;
    let chunkIndex = 0;
    let settled = false;
    let rxBuf = Buffer.alloc(0);
    let fragOpcode = 0;
    let fragParts = [];
    let socket = null;
    let timer = null;
    let usedWarm = false;

    const cleanup = () => {
      if (timer) { clearTimeout(timer); timer = null; }
      if (signal && onAbort) {
        try { signal.removeEventListener("abort", onAbort); } catch (_) {}
      }
      if (socket) {
        try { socket.removeAllListeners(); } catch (_) {}
        try { socket.destroy(); } catch (_) {}
        socket = null;
      }
    };

    const fail = (err) => {
      if (settled) return;
      settled = true;
      err.firstChunkSent = Boolean(onChunk) && chunkIndex > 0;
      cleanup();
      reject(err);
    };

    const succeed = () => {
      if (settled) return;
      settled = true;
      try { if (socket && !socket.destroyed) socket.write(encodeWsClientFrame(0x8, Buffer.alloc(0))); } catch (_) {}
      cleanup();
      if (totalBytes === 0) {
        const err = new Error("Edge TTS returned empty audio");
        err.firstChunkSent = false;
        return reject(err);
      }
      resolve({
        buffer: onChunk ? null : Buffer.concat(audioChunks),
        totalBytes,
        chunkCount: chunkIndex,
        prewarmed: usedWarm
      });
    };

    const onAbort = () => {
      const err = new Error("Aborted");
      err.aborted = true;
      fail(err);
    };
    if (signal) signal.addEventListener("abort", onAbort, { once: true });

    timer = setTimeout(() => {
      const err = new Error(`Edge TTS timeout (${timeoutMs}ms)`);
      err.code = "ETIMEDOUT";
      fail(err);
    }, timeoutMs);

    try {
      let conn = takeWarmEdgeSocket();
      if (conn) {
        usedWarm = true;
        // Сразу греем следующий сокет в фоне, если «Собеседник» активен
        if (edgeWarmPoolActive) setTimeout(() => { prewarmEdgeSocket(true).catch(() => {}); }, 25);
      } else {
        conn = await connectEdgeWs({ timeoutMs: Math.min(timeoutMs, 5000), signal });
      }
      if (settled) {
        try { conn.socket.destroy(); } catch (_) {}
        return;
      }
      socket = conn.socket;
      rxBuf = conn.leftover || Buffer.alloc(0);
    } catch (err) {
      return fail(err);
    }

    const handleCompleteMessage = (opcode, payload) => {
      if (opcode === 0x2) {
        // Бинарный кадр Edge TTS: [2 байта headerLen BE][UTF-8 headers][MP3 payload]
        if (payload.length > 2) {
          const hLen = payload.readUInt16BE(0);
          const audioStart = 2 + hLen;
          if (audioStart < payload.length) {
            const headerStr = payload.subarray(2, audioStart).toString("utf8");
            if (headerStr.includes("Path:audio")) {
              const audioSlice = Buffer.from(payload.subarray(audioStart));
              totalBytes += audioSlice.length;
              const idx = chunkIndex++;
              if (onChunk) {
                try { onChunk(audioSlice, { mime: "audio/mpeg", chunkIndex: idx }); } catch (_) {}
              } else {
                audioChunks.push(audioSlice);
              }
            }
          }
        }
      } else if (opcode === 0x1) {
        const txt = payload.toString("utf8");
        if (txt.includes("Path:turn.end")) {
          succeed();
        }
      } else if (opcode === 0x9) {
        // Ping -> Pong
        try { if (socket && !socket.destroyed) socket.write(encodeWsClientFrame(0xA, payload)); } catch (_) {}
      } else if (opcode === 0x8) {
        // Close
        if (totalBytes > 0) succeed();
        else fail(new Error("Edge TTS closed connection without audio"));
      }
    };

    const parseWsFrames = () => {
      while (!settled && rxBuf.length >= 2) {
        const b0 = rxBuf[0];
        const b1 = rxBuf[1];
        const fin = (b0 & 0x80) !== 0;
        const opcode = b0 & 0x0F;
        const masked = (b1 & 0x80) !== 0;
        let payloadLen = b1 & 0x7F;
        let off = 2;

        if (payloadLen === 126) {
          if (rxBuf.length < 4) return;
          payloadLen = rxBuf.readUInt16BE(2);
          off = 4;
        } else if (payloadLen === 127) {
          if (rxBuf.length < 10) return;
          const bigLen = rxBuf.readBigUInt64BE(2);
          if (bigLen > 32n * 1024n * 1024n) {
            return fail(new Error("Edge TTS frame too large"));
          }
          payloadLen = Number(bigLen);
          off = 10;
        }

        const maskSize = masked ? 4 : 0;
        if (rxBuf.length < off + maskSize + payloadLen) return;

        let payload = rxBuf.subarray(off + maskSize, off + maskSize + payloadLen);
        if (masked) {
          const mask = rxBuf.subarray(off, off + 4);
          const unmasked = Buffer.allocUnsafe(payloadLen);
          for (let i = 0; i < payloadLen; i++) unmasked[i] = payload[i] ^ mask[i & 3];
          payload = unmasked;
        } else {
          payload = Buffer.from(payload);
        }
        rxBuf = rxBuf.subarray(off + maskSize + payloadLen);

        // Control frames (ping/pong/close) не могут быть фрагментированы
        if (opcode >= 0x8) {
          handleCompleteMessage(opcode, payload);
          continue;
        }

        if (opcode !== 0x0) {
          if (fin) {
            handleCompleteMessage(opcode, payload);
          } else {
            fragOpcode = opcode;
            fragParts = [payload];
          }
        } else {
          fragParts.push(payload);
          if (fin) {
            const merged = Buffer.concat(fragParts);
            const op = fragOpcode;
            fragOpcode = 0;
            fragParts = [];
            handleCompleteMessage(op, merged);
          }
        }
      }
    };

    const sendEdgeRequests = () => {
      const ts = formatEdgeTimestamp();
      const cfgMsg =
        `X-Timestamp:${ts}\r\n` +
        `Content-Type:application/json; charset=utf-8\r\n` +
        `Path:speech.config\r\n\r\n` +
        `{"context":{"synthesis":{"audio":{"metadataoptions":{"sentenceBoundaryEnabled":"false","wordBoundaryEnabled":"true"},"outputFormat":"${EDGE_OUTPUT_FORMAT}"}}}}\r\n`;

      const ssmlBody = buildEdgeSsml(text, voice, rate);
      const ssmlMsg =
        `X-RequestId:${reqId}\r\n` +
        `Content-Type:application/ssml+xml\r\n` +
        `X-Timestamp:${ts}Z\r\n` +
        `Path:ssml\r\n\r\n` +
        ssmlBody;

      try {
        socket.write(encodeWsClientFrame(0x1, Buffer.from(cfgMsg, "utf8")));
        socket.write(encodeWsClientFrame(0x1, Buffer.from(ssmlMsg, "utf8")));
      } catch (e) {
        fail(e);
      }
    };

    socket.on("data", (chunk) => {
      if (settled) return;
      rxBuf = rxBuf.length ? Buffer.concat([rxBuf, chunk]) : chunk;
      if (rxBuf.length > 0) parseWsFrames();
    });
    socket.on("error", (err) => fail(err));
    socket.on("close", () => {
      if (!settled) {
        if (totalBytes > 0) succeed();
        else fail(new Error("Edge TTS socket closed before turn.end"));
      }
    });
    try { if (typeof socket.resume === "function") socket.resume(); } catch (_) {}

    sendEdgeRequests();
    if (rxBuf.length > 0) parseWsFrames();
  });
}

function getEdgeBackupVoices(primaryVoice) {
  const meta = EDGE_VOICES.find((v) => v.id === primaryVoice);
  const isFemale = meta ? meta.gender === "female" : /Svetlana|Ava|Emma/i.test(String(primaryVoice || ""));
  const pool = isFemale
    ? ["en-US-EmmaMultilingualNeural", "en-US-AvaMultilingualNeural", "en-US-BrianMultilingualNeural"]
    : ["en-US-BrianMultilingualNeural", "en-US-AvaMultilingualNeural", "en-US-EmmaMultilingualNeural"];
  return pool.filter((id) => id !== primaryVoice);
}

function isEdgeVoiceDegraded(voiceId) {
  const until = edgeDegradedVoices.get(voiceId);
  if (!until) return false;
  if (Date.now() >= until) {
    edgeDegradedVoices.delete(voiceId);
    return false;
  }
  return true;
}

async function trySingleEdgeVoice({ text, voice, rate, timeoutMs, signal, onChunk = null }) {
  try {
    const out = await synthesizeEdgeAttempt({ text, voice, rate, timeoutMs, signal, onChunk });
    edgeDegradedVoices.delete(voice);
    return {
      ok: true,
      buffer: out.buffer,
      totalBytes: out.totalBytes,
      chunkCount: out.chunkCount,
      prewarmed: Boolean(out.prewarmed),
      clockSkewCorrected: false
    };
  } catch (err) {
    if (err && err.aborted) {
      return { ok: false, aborted: true, firstChunkSent: Boolean(err.firstChunkSent), error: "Отменено" };
    }
    if (err && err.firstChunkSent) {
      return { ok: false, firstChunkSent: true, error: (err && err.message) || "Поток Edge TTS прерван" };
    }
    // Авто-коррекция clock skew при 403 по заголовку Date + 1 авто-повтор
    if (err && err.statusCode === 403 && err.serverDate) {
      const serverMs = Date.parse(err.serverDate);
      if (isFinite(serverMs)) {
        edgeClockSkewSec = Math.round((serverMs - Date.now()) / 1000);
        try {
          const out2 = await synthesizeEdgeAttempt({ text, voice, rate, timeoutMs, signal, onChunk });
          edgeDegradedVoices.delete(voice);
          return {
            ok: true,
            buffer: out2.buffer,
            totalBytes: out2.totalBytes,
            chunkCount: out2.chunkCount,
            prewarmed: Boolean(out2.prewarmed),
            clockSkewCorrected: true
          };
        } catch (err2) {
          if (err2 && err2.aborted) return { ok: false, aborted: true, firstChunkSent: Boolean(err2.firstChunkSent), error: "Отменено" };
          return { ok: false, statusCode: err2 && err2.statusCode, firstChunkSent: Boolean(err2 && err2.firstChunkSent), error: (err2 && err2.message) || "Ошибка Edge Neural TTS после коррекции часов" };
        }
      }
    }
    return { ok: false, statusCode: err && err.statusCode, firstChunkSent: Boolean(err && err.firstChunkSent), error: (err && err.message) || "Ошибка Edge Neural TTS" };
  }
}

async function synthesizeEdgeNeural({
  text,
  voice = DEFAULT_EDGE_VOICE,
  rate = DEFAULT_TTS_RATE,
  timeoutMs = 7500,
  signal = null,
  allowVoiceFallback = true,
  onChunk = null
} = {}) {
  const clean = String(text || "").trim();
  if (!clean) return { ok: false, fallbackToWindows: true, error: "Пустой текст" };
  const t0 = Date.now();
  const primary = String(voice || DEFAULT_EDGE_VOICE).trim() || DEFAULT_EDGE_VOICE;

  // Формируем порядок кандидатов: если основной голос недавно словил серверный сброс #512,
  // ставим в начало быстрый мультиязычный голос того же пола (0 ₽), чтобы не терять по 3.5с на каждой фразе.
  const backups = allowVoiceFallback ? getEdgeBackupVoices(primary) : [];
  const candidates = (allowVoiceFallback && isEdgeVoiceDegraded(primary) && backups.length)
    ? [...backups, primary]
    : [primary, ...backups];

  let lastErr = "Ошибка Edge Neural TTS";
  const perTryTimeout = candidates.length > 1 ? Math.min(Number(timeoutMs) || 7500, 5200) : (Number(timeoutMs) || 7500);

  for (let i = 0; i < candidates.length; i++) {
    const candidate = candidates[i];
    if (signal && signal.aborted) {
      return { ok: false, aborted: true, fallbackToWindows: false, error: "Отменено" };
    }
    const r = await trySingleEdgeVoice({ text: clean, voice: candidate, rate, timeoutMs: perTryTimeout, signal, onChunk });
    if (r.ok) {
      return {
        ok: true,
        buffer: r.buffer,
        totalBytes: r.totalBytes,
        chunkCount: r.chunkCount,
        prewarmed: Boolean(r.prewarmed),
        mime: "audio/mpeg",
        engineUsed: "edge",
        voice: candidate,
        requestedVoice: primary,
        fallbackVoiceUsed: candidate !== primary,
        clockSkewCorrected: Boolean(r.clockSkewCorrected),
        elapsedMs: Date.now() - t0
      };
    }
    if (r.aborted) {
      return { ok: false, aborted: true, fallbackToWindows: false, error: "Отменено" };
    }
    // Если первые аудио-чанки уже ушли в плеер, не повторяем фразу заново, чтобы не было дубля
    if (r.firstChunkSent) {
      return { ok: false, aborted: false, fallbackToWindows: false, error: r.error || lastErr };
    }
    lastErr = r.error || lastErr;
    // Если голос отвалился без HTTP 403 (перегрузка пула голоса на стороне Microsoft #512), запоминаем cooldown (30 мин)
    if (!r.statusCode || r.statusCode >= 500) {
      edgeDegradedVoices.set(candidate, Date.now() + EDGE_DEGRADED_TTL_MS);
    } else if (r.statusCode === 403) {
      break;
    }
  }

  return {
    ok: false,
    fallbackToWindows: true,
    error: lastErr
  };
}

// ==================== ROUTERAI TTS (/api/v1/audio/speech) ====================

function detectAudioMime(buf, headerContentType = "") {
  if (buf && buf.length >= 4) {
    if (buf[0] === 0x52 && buf[1] === 0x49 && buf[2] === 0x46 && buf[3] === 0x46) return "audio/wav";
    if (buf[0] === 0x4F && buf[1] === 0x67 && buf[2] === 0x67 && buf[3] === 0x53) return "audio/ogg";
    if (buf[0] === 0x66 && buf[1] === 0x4C && buf[2] === 0x61 && buf[3] === 0x43) return "audio/flac";
    if ((buf[0] === 0x49 && buf[1] === 0x44 && buf[2] === 0x33) || (buf[0] === 0xFF && (buf[1] & 0xE0) === 0xE0)) return "audio/mpeg";
  }
  const ct = String(headerContentType || "").split(";")[0].trim().toLowerCase();
  if (ct.startsWith("audio/")) return ct;
  return "audio/mpeg";
}

function isValidAudioBuffer(buf) {
  if (!Buffer.isBuffer(buf) || buf.length < 256) return false;
  // Отсекаем текстовые JSON/HTML ошибки, если сервер вернул 200 с телом ошибки
  const head = buf.subarray(0, 16).toString("utf8").trim();
  if (head.startsWith("{") || head.startsWith("<")) return false;
  return true;
}

async function synthesizeRouterAi({
  text,
  apiKey = "",
  gatewayId = "routerai",
  audioSpeechUrl = "",
  model = DEFAULT_ROUTER_MODEL,
  voice = "",
  rate = DEFAULT_TTS_RATE,
  timeoutMs = 12000,
  signal = null,
  onChunk = null
} = {}) {
  const clean = String(text || "").trim();
  const key = String(apiKey || "").trim();
  if (!clean) return { ok: false, fallbackToWindows: true, error: "Пустой текст" };
  if (gatewayId === "polza") {
    return {
      ok: false,
      fallbackToWindows: true,
      error: "Polza.ai не поддерживает облачный TTS — включите бесплатный Edge TTS или выберите RouterAI / AITunnel."
    };
  }
  if (!key) return { ok: false, fallbackToWindows: true, error: "API-ключ не задан" };

  let cleanModel = String(model || DEFAULT_ROUTER_MODEL).replace(/^routerai:/i, "").trim() || DEFAULT_ROUTER_MODEL;
  if (gatewayId === "aitunnel") {
    cleanModel = cleanModel.replace(/^openai\//i, "");
  }
  const cleanVoice = resolveRouterVoiceForModel(cleanModel, voice);
  const speed = clampRate(rate);
  const t0 = Date.now();
  const targetSpeechUrl = String(audioSpeechUrl || "").trim()
    || (gatewayId === "aitunnel" ? "https://api.aitunnel.ru/v1/audio/speech" : "https://routerai.ru/api/v1/audio/speech");

  const ac = new AbortController();
  const onExtAbort = () => ac.abort();
  if (signal) {
    if (signal.aborted) return { ok: false, aborted: true, fallbackToWindows: false, error: "Отменено" };
    signal.addEventListener("abort", onExtAbort, { once: true });
  }
  const tm = setTimeout(() => ac.abort(), timeoutMs);

  try {
    const body = {
      model: cleanModel,
      input: clean,
      response_format: "mp3",
      speed
    };
    if (cleanVoice) body.voice = cleanVoice;

    const resp = await fetch(targetSpeechUrl, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "Authorization": `Bearer ${key}`,
        "HTTP-Referer": "https://github.com/Aspire004/Vektor-AI",
        "X-Title": "Vektor AI"
      },
      body: JSON.stringify(body),
      signal: ac.signal
    });

    const ct = resp.headers.get("content-type") || "";
    if (!resp.ok) {
      const errTxt = (await resp.text().catch(() => "")).slice(0, 260);
      return {
        ok: false,
        fallbackToWindows: true,
        status: resp.status,
        error: `RouterAI TTS HTTP ${resp.status}: ${errTxt}`
      };
    }

    // Потоковый режим: читаем resp.body.getReader() и отдаём чанки сразу, не дожидаясь arrayBuffer()
    if (onChunk && resp.body && typeof resp.body.getReader === "function") {
      const reader = resp.body.getReader();
      let detectedMime = "";
      let totalBytes = 0;
      let chunkIndex = 0;
      let headBuf = Buffer.alloc(0);

      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        if (ac.signal.aborted) break;
        const part = Buffer.from(value);
        if (!part.length) continue;

        if (!detectedMime) {
          headBuf = headBuf.length ? Buffer.concat([headBuf, part]) : part;
          if (headBuf.length < 16) continue;
          const headStr = headBuf.subarray(0, 16).toString("utf8").trim();
          if (headStr.startsWith("{") || headStr.startsWith("<")) {
            return {
              ok: false,
              fallbackToWindows: true,
              error: "RouterAI TTS вернул некорректный аудио-ответ"
            };
          }
          detectedMime = detectAudioMime(headBuf, ct);
          totalBytes += headBuf.length;
          try { onChunk(headBuf, { mime: detectedMime, chunkIndex: chunkIndex++ }); } catch (_) {}
          headBuf = Buffer.alloc(0);
        } else {
          totalBytes += part.length;
          try { onChunk(part, { mime: detectedMime, chunkIndex: chunkIndex++ }); } catch (_) {}
        }
      }
      if (headBuf.length > 0 && !detectedMime) {
        if (!isValidAudioBuffer(headBuf)) {
          return { ok: false, fallbackToWindows: true, error: "RouterAI TTS вернул слишком короткий ответ" };
        }
        detectedMime = detectAudioMime(headBuf, ct);
        totalBytes += headBuf.length;
        try { onChunk(headBuf, { mime: detectedMime, chunkIndex: chunkIndex++ }); } catch (_) {}
      }
      if (signal && signal.aborted) {
        return { ok: false, aborted: true, fallbackToWindows: false, error: "Отменено" };
      }
      if (totalBytes < 256) {
        return { ok: false, fallbackToWindows: chunkIndex === 0, error: "RouterAI TTS вернул пустой поток" };
      }
      return {
        ok: true,
        buffer: null,
        totalBytes,
        chunkCount: chunkIndex,
        mime: detectedMime || "audio/mpeg",
        engineUsed: "routerai",
        model: cleanModel,
        voice: cleanVoice,
        elapsedMs: Date.now() - t0
      };
    }

    const ab = await resp.arrayBuffer();
    const buf = Buffer.from(ab);

    if (!isValidAudioBuffer(buf)) {
      return {
        ok: false,
        fallbackToWindows: true,
        error: "RouterAI TTS вернул некорректный аудио-ответ"
      };
    }

    return {
      ok: true,
      buffer: buf,
      totalBytes: buf.length,
      mime: detectAudioMime(buf, ct),
      engineUsed: "routerai",
      model: cleanModel,
      voice: cleanVoice,
      elapsedMs: Date.now() - t0
    };
  } catch (err) {
    if (signal && signal.aborted) {
      return { ok: false, aborted: true, fallbackToWindows: false, error: "Отменено" };
    }
    return {
      ok: false,
      fallbackToWindows: true,
      error: (err && err.name === "AbortError")
        ? `RouterAI TTS timeout (${timeoutMs}ms)`
        : ((err && err.message) || "Ошибка сети RouterAI TTS")
    };
  } finally {
    clearTimeout(tm);
    if (signal) {
      try { signal.removeEventListener("abort", onExtAbort); } catch (_) {}
    }
  }
}

async function fetchRouterTtsCatalog(apiKey = "", force = false) {
  const TTL = 15 * 60 * 1000;
  if (!force && routerTtsCatalogCache.items && Date.now() - routerTtsCatalogCache.fetchedAt < TTL) {
    return routerTtsCatalogCache.items;
  }
  try {
    const headers = { "User-Agent": "VektorAI/5.4" };
    if (apiKey) headers.Authorization = `Bearer ${apiKey}`;
    const resp = await fetch("https://routerai.ru/api/v1/models", { headers });
    if (!resp.ok) return routerTtsCatalogCache.items || [];
    const j = await resp.json();
    const raw = Array.isArray(j.data) ? j.data : [];
    const speechModels = raw
      .filter((m) => m && m.id && m.architecture && Array.isArray(m.architecture.output_modalities) && m.architecture.output_modalities.includes("speech"))
      .map((m) => {
        const preset = ROUTERAI_TTS_PRESETS.find((p) => p.id === m.id);
        const voicesRaw = Array.isArray(m.supported_tts_voices) ? m.supported_tts_voices : [];
        const normalizedVoices = preset
          ? preset.voices
          : voicesRaw.slice(0, 30).map((v) => ({ id: String(v), label: String(v) }));
        const promptRub = Number(m.pricing && m.pricing.prompt) || 0;
        const compRub = Number(m.pricing && m.pricing.completion) || 0;
        // Ориентировочная стоимость 1 фразы (~30 входных + ~150 аудио-токенов)
        const estPhraseRub = promptRub * 30 + compRub * 150;
        const priceHint = preset
          ? preset.priceHint
          : (estPhraseRub > 0 ? `~${estPhraseRub < 0.01 ? "<0,01" : estPhraseRub.toFixed(2).replace(".", ",")} ₽ / фраза` : "по тарифу");
        return {
          id: m.id,
          name: (preset && preset.name) || m.name || m.id,
          tier: (preset && preset.tier) || "other",
          tierLabel: (preset && preset.tierLabel) || "RouterAI",
          priceHint,
          defaultVoice: preset ? preset.defaultVoice : (normalizedVoices[0] ? normalizedVoices[0].id : ""),
          voices: normalizedVoices,
          isPreset: Boolean(preset)
        };
      });
    routerTtsCatalogCache = { items: speechModels, fetchedAt: Date.now() };
    return speechModels;
  } catch (_) {
    return routerTtsCatalogCache.items || [];
  }
}

/**
 * Короткий пример голоса для режима «Живой (~1с)» (openai/gpt-audio-mini, stream: false -> MP3).
 */
async function synthesizeLiveAudioPreview({
  text,
  apiKey = "",
  voice = DEFAULT_LIVE_AUDIO_VOICE,
  timeoutMs = 12000,
  signal = null
} = {}) {
  const clean = String(text || "").trim();
  const key = String(apiKey || "").trim();
  if (!clean) return { ok: false, fallbackToWindows: false, engineUsed: "live_audio", error: "Пустой текст" };
  if (!key) {
    return {
      ok: false,
      fallbackToWindows: false,
      engineUsed: "live_audio",
      error: "Для живого голоса нужен API-ключ RouterAI (укажите его в «Модели и ключи»)."
    };
  }
  const validVoice = ["ash", "coral", "alloy", "verse", "sage", "shimmer"].includes(String(voice || "").trim().toLowerCase())
    ? String(voice).trim().toLowerCase()
    : DEFAULT_LIVE_AUDIO_VOICE;
  const t0 = Date.now();
  const ac = new AbortController();
  const onExtAbort = () => ac.abort();
  if (signal) {
    if (signal.aborted) return { ok: false, aborted: true, fallbackToWindows: false, engineUsed: "live_audio", error: "Отменено" };
    signal.addEventListener("abort", onExtAbort, { once: true });
  }
  const tm = setTimeout(() => ac.abort(), timeoutMs);

  try {
    const resp = await fetch("https://routerai.ru/api/v1/chat/completions", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "Authorization": `Bearer ${key}`,
        "HTTP-Referer": "https://github.com/Aspire004/Vektor-AI",
        "X-Title": "Vektor AI"
      },
      body: JSON.stringify({
        model: LIVE_AUDIO_MODEL,
        stream: false,
        modalities: ["text", "audio"],
        audio: { voice: validVoice, format: "mp3" },
        max_tokens: 180,
        messages: [
          {
            role: "system",
            content: "Ты диктор озвучки. Произнеси вслух дословно фразу пользователя на русском языке естественным живым голосом, ничего не добавляя и не отвечая на неё."
          },
          {
            role: "user",
            content: `Произнеси дословно вслух: «${clean}»`
          }
        ]
      }),
      signal: ac.signal
    });

    if (!resp.ok) {
      const errTxt = (await resp.text().catch(() => "")).slice(0, 220);
      return {
        ok: false,
        fallbackToWindows: false,
        status: resp.status,
        engineUsed: "live_audio",
        error: resp.status === 401
          ? "API-ключ RouterAI недействителен (401)."
          : `Live Audio HTTP ${resp.status}: ${errTxt}`
      };
    }

    const json = await resp.json().catch(() => null);
    const b64 = json && json.choices && json.choices[0] && json.choices[0].message && json.choices[0].message.audio && json.choices[0].message.audio.data;
    if (!b64 || typeof b64 !== "string") {
      return { ok: false, fallbackToWindows: false, engineUsed: "live_audio", error: "Модель не вернула аудио-пример." };
    }
    const buf = Buffer.from(b64, "base64");
    if (!isValidAudioBuffer(buf)) {
      return { ok: false, fallbackToWindows: false, engineUsed: "live_audio", error: "Получен некорректный аудио-буфер." };
    }
    return {
      ok: true,
      buffer: buf,
      totalBytes: buf.length,
      mime: detectAudioMime(buf, "audio/mpeg"),
      engineUsed: "live_audio",
      model: LIVE_AUDIO_MODEL,
      voice: validVoice,
      elapsedMs: Date.now() - t0
    };
  } catch (err) {
    if (signal && signal.aborted) {
      return { ok: false, aborted: true, fallbackToWindows: false, engineUsed: "live_audio", error: "Отменено" };
    }
    return {
      ok: false,
      fallbackToWindows: false,
      engineUsed: "live_audio",
      error: (err && err.name === "AbortError")
        ? `Live Audio timeout (${timeoutMs}ms)`
        : ((err && err.message) || "Ошибка сети Live Audio")
    };
  } finally {
    clearTimeout(tm);
    if (signal) {
      try { signal.removeEventListener("abort", onExtAbort); } catch (_) {}
    }
  }
}

// ==================== ЕДИНАЯ ТОЧКА СИНТЕЗА ====================

async function synthesizeSpeech({
  text,
  engine = DEFAULT_TTS_ENGINE,
  voice = DEFAULT_EDGE_VOICE,
  routerModel = DEFAULT_ROUTER_MODEL,
  routerVoice = "",
  apiKey = "",
  gatewayId = "routerai",
  audioSpeechUrl = "",
  rate = DEFAULT_TTS_RATE,
  timeoutMs,
  signal = null
} = {}) {
  const eng = String(engine || DEFAULT_TTS_ENGINE).trim().toLowerCase();
  if (eng === "windows") {
    return { ok: false, fallbackToWindows: true, engineUsed: "windows", error: "" };
  }
  if (eng === "live_audio") {
    return synthesizeLiveAudioPreview({
      text,
      apiKey,
      voice: voice || DEFAULT_LIVE_AUDIO_VOICE,
      timeoutMs: timeoutMs || 12000,
      signal
    });
  }
  if (eng === "routerai") {
    return synthesizeRouterAi({
      text,
      apiKey,
      gatewayId,
      audioSpeechUrl,
      model: routerModel || DEFAULT_ROUTER_MODEL,
      voice: routerVoice,
      rate,
      timeoutMs: timeoutMs || 12000,
      signal
    });
  }
  return synthesizeEdgeNeural({
    text,
    voice: voice || DEFAULT_EDGE_VOICE,
    rate,
    timeoutMs: timeoutMs || 7500,
    signal
  });
}

async function synthesizeSpeechStream({
  text,
  engine = DEFAULT_TTS_ENGINE,
  voice = DEFAULT_EDGE_VOICE,
  routerModel = DEFAULT_ROUTER_MODEL,
  routerVoice = "",
  apiKey = "",
  gatewayId = "routerai",
  audioSpeechUrl = "",
  rate = DEFAULT_TTS_RATE,
  timeoutMs,
  signal = null,
  onChunk = null
} = {}) {
  const eng = String(engine || DEFAULT_TTS_ENGINE).trim().toLowerCase();
  if (eng === "windows") {
    return { ok: false, fallbackToWindows: true, engineUsed: "windows", error: "" };
  }
  if (eng === "live_audio") {
    const res = await synthesizeLiveAudioPreview({
      text,
      apiKey,
      voice: voice || DEFAULT_LIVE_AUDIO_VOICE,
      timeoutMs: timeoutMs || 12000,
      signal
    });
    if (res && res.ok && Buffer.isBuffer(res.buffer) && onChunk) {
      try { onChunk(res.buffer, { mime: res.mime || "audio/mpeg", chunkIndex: 0 }); } catch (_) {}
    }
    return res;
  }
  if (eng === "routerai") {
    return synthesizeRouterAi({
      text,
      apiKey,
      gatewayId,
      audioSpeechUrl,
      model: routerModel || DEFAULT_ROUTER_MODEL,
      voice: routerVoice,
      rate,
      timeoutMs: timeoutMs || 12000,
      signal,
      onChunk
    });
  }
  return synthesizeEdgeNeural({
    text,
    voice: voice || DEFAULT_EDGE_VOICE,
    rate,
    timeoutMs: timeoutMs || 7500,
    signal,
    onChunk
  });
}

module.exports = {
  LIVE_AUDIO_MODEL,
  DEFAULT_LIVE_AUDIO_VOICE,
  LIVE_AUDIO_VOICES,
  DEFAULT_TTS_ENGINE,
  DEFAULT_EDGE_VOICE,
  DEFAULT_ROUTER_MODEL,
  DEFAULT_ROUTER_VOICE,
  DEFAULT_TTS_RATE,
  resolveRouterVoiceForModel,
  EDGE_DEGRADED_TTL_MS,
  EDGE_VOICES,
  ROUTERAI_TTS_PRESETS,
  clampRate,
  escapeXml,
  formatEdgeVoiceName,
  rateToEdgePercent,
  prepareTextForSpeech,
  splitSpeechChunks,
  generateSecMsGec,
  detectAudioMime,
  prewarmEdgeSocket,
  closeWarmEdgeSocket,
  synthesizeEdgeNeural,
  synthesizeRouterAi,
  synthesizeLiveAudioPreview,
  synthesizeSpeech,
  synthesizeSpeechStream,
  fetchRouterTtsCatalog,
  _getEdgeClockSkewSec: () => edgeClockSkewSec,
  _setEdgeClockSkewSec: (v) => { edgeClockSkewSec = Number(v) || 0; },
  _clearEdgeDegradedVoices: () => { edgeDegradedVoices.clear(); },
  _hasWarmEdgeSocket: () => Boolean(warmEdgeEntry && warmEdgeEntry.socket && !warmEdgeEntry.socket.destroyed)
};
