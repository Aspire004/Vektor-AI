"use strict";

// helpers/live-translate-core.js
// Чистое ядро логики «Живого переводчика области экрана»:
// - нормализация провайдеров ("ai" -> "ai_vision") и dedicated ultra-cheap модели
// - проверка поддержки WDA_EXCLUDEFROMCAPTURE (Windows 10 19041+ / Windows 11)
// - fuzzy-сравнение (Levenshtein >= 92%) против дрожания OCR
// - Typewriter Debounce (ожидание конца посимвольной печати в RPG/новеллах)
// - игровой мини-словарь сленга (0 ₽, строго по границам слов) + склейка субтитров
// - кэш строк для ai_text + контекст последних 3 переведённых реплик + точный расчёт ₽

const LIVE_TRANSLATE_TEXT_MODEL = "deepseek/deepseek-v4.1-flash-1214";
const DEFAULT_LIVE_VISION_MODEL = "deepseek/deepseek-v4.1-flash-1214";

const LIVE_TRANSLATE_VISION_MODELS = [
  {
    id: "deepseek/deepseek-v4.1-flash-1214",
    label: "DeepSeek V4.1 Flash (~0,0016 ₽/кадр · лучший баланс)",
    shortLabel: "DeepSeek V4.1 Flash",
    fallbackInRubPerToken: 2.98 / 1e6,
    fallbackOutRubPerToken: 14.91 / 1e6
  },
  {
    id: "google/gemma-4-26b-a4b-it",
    label: "Gemma 4 26B (~0,0027 ₽/кадр · сверхбыстрая ~110 мс)",
    shortLabel: "Gemma 4 26B",
    fallbackInRubPerToken: 4.90 / 1e6,
    fallbackOutRubPerToken: 17.97 / 1e6
  },
  {
    id: "qwen/qwen4-35b-a3b",
    label: "Qwen 4 35B (~0,0017 ₽/кадр · отлично для JA/ZH/KO)",
    shortLabel: "Qwen 4 35B",
    fallbackInRubPerToken: 3.58 / 1e6,
    fallbackOutRubPerToken: 21.47 / 1e6
  }
];

const SUPPORTED_OCR_LANGS = [
  { code: "en", label: "EN (Игры)", short: "EN" },
  { code: "auto", label: "Авто (Windows)", short: "Авто" },
  { code: "ru", label: "RU (Русский)", short: "RU" },
  { code: "ja", label: "JA (Японский)", short: "JA" },
  { code: "zh", label: "ZH (Китайский)", short: "ZH" },
  { code: "ko", label: "KO (Корейский)", short: "KO" },
  { code: "de", label: "DE (Немецкий)", short: "DE" },
  { code: "fr", label: "FR (Французский)", short: "FR" },
  { code: "es", label: "ES (Испанский)", short: "ES" },
  { code: "tr", label: "TR (Турецкий)", short: "TR" },
  { code: "pl", label: "PL (Польский)", short: "PL" }
];

const SUPPORTED_OCR_LANG_SET = new Set(SUPPORTED_OCR_LANGS.map((x) => x.code));
const VALID_BG_MODES = new Set(["auto", "dark", "light", "subs"]);
const VALID_STYLES = new Set(["games", "subs", "docs"]);

function supportsExcludeFromCapture(platform = process.platform, release = "") {
  if (platform !== "win32") return false;
  const rel = String(release || "");
  const parts = rel.split(".").map((n) => parseInt(n, 10));
  if (parts.length < 3 || !Number.isFinite(parts[0]) || !Number.isFinite(parts[2])) return false;
  if (parts[0] > 10) return true;
  if (parts[0] === 10 && parts[2] >= 19041) return true;
  return false;
}

function normalizeLiveProvider(raw) {
  const p = String(raw || "google").trim().toLowerCase();
  if (p === "ai" || p === "ai_vision" || p === "vision") return "ai_vision";
  if (p === "ai_text" || p === "text") return "ai_text";
  if (p === "yandex") return "yandex";
  return "google";
}

function normalizeLiveBgMode(raw) {
  const m = String(raw || "auto").trim().toLowerCase();
  return VALID_BG_MODES.has(m) ? m : "auto";
}

function normalizeLiveStyle(raw) {
  const s = String(raw || "games").trim().toLowerCase();
  return VALID_STYLES.has(s) ? s : "games";
}

function normalizeLiveOcrLang(raw, targetLang = "ru") {
  const c = String(raw || "").trim().toLowerCase();
  if (SUPPORTED_OCR_LANG_SET.has(c)) return c;
  return targetLang === "en" ? "ru" : "en";
}

function resolveLiveVisionModel(configuredModel) {
  const raw = String(configuredModel || "").trim().replace(/^routerai:/i, "");
  const hit = LIVE_TRANSLATE_VISION_MODELS.find((m) => m.id === raw);
  return hit ? hit.id : DEFAULT_LIVE_VISION_MODEL;
}

function normalizeTextForCompare(s) {
  return String(s || "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/\s+/g, " ")
    .trim();
}

function levenshteinDistance(a, b, maxCutoff = Infinity) {
  const s1 = String(a || "");
  const s2 = String(b || "");
  if (s1 === s2) return 0;
  const n = s1.length;
  const m = s2.length;
  if (n === 0) return m;
  if (m === 0) return n;
  if (Math.abs(n - m) > maxCutoff) return Math.abs(n - m);

  let prev = new Int32Array(m + 1);
  let curr = new Int32Array(m + 1);
  for (let j = 0; j <= m; j++) prev[j] = j;

  for (let i = 1; i <= n; i++) {
    curr[0] = i;
    let rowMin = i;
    const c1 = s1.charCodeAt(i - 1);
    for (let j = 1; j <= m; j++) {
      const cost = c1 === s2.charCodeAt(j - 1) ? 0 : 1;
      const val = Math.min(
        prev[j] + 1,
        curr[j - 1] + 1,
        prev[j - 1] + cost
      );
      curr[j] = val;
      if (val < rowMin) rowMin = val;
    }
    if (rowMin > maxCutoff) return rowMin;
    const tmp = prev;
    prev = curr;
    curr = tmp;
  }
  return prev[m];
}

function textSimilarity(a, b) {
  const s1 = normalizeTextForCompare(a);
  const s2 = normalizeTextForCompare(b);
  if (!s1 && !s2) return 1;
  if (!s1 || !s2) return 0;
  if (s1 === s2) return 1;
  const maxLen = Math.max(s1.length, s2.length);
  // Для длинных блоков > 600 симв. ограничиваем окно сравнения, чтобы вычисление всегда занимало < 1мс
  if (maxLen > 600) {
    const t1 = s1.slice(0, 600);
    const t2 = s2.slice(0, 600);
    const d = levenshteinDistance(t1, t2, Math.ceil(600 * 0.25));
    return Math.max(0, 1 - d / Math.max(t1.length, t2.length));
  }
  const cutoff = Math.ceil(maxLen * 0.25) + 2;
  const dist = levenshteinDistance(s1, s2, cutoff);
  return Math.max(0, 1 - dist / maxLen);
}

const OCR_JITTER_CONFUSABLE_RE = /^[il1|!.,;:'"`~_\-\s]$/i;

function isFuzzySameOcrText(prevText, nextText, threshold = 0.92) {
  const s1 = normalizeTextForCompare(prevText);
  const s2 = normalizeTextForCompare(nextText);
  if (!s1 || !s2) return false;
  if (s1 === s2) return true;
  const maxLen = Math.max(s1.length, s2.length);
  if (maxLen < 10) {
    // На очень коротких фразах ("go" vs "no") защищаемся от ложных совпадений:
    // допускаем 1 символ дрожания только если это пунктуация или типичный I/l/1/| артефакт OCR
    if (Math.abs(s1.length - s2.length) > 1) return false;
    const dist = levenshteinDistance(s1, s2, 2);
    if (dist !== 1) return false;
    if (s1.length === s2.length) {
      for (let i = 0; i < s1.length; i++) {
        if (s1[i] !== s2[i]) {
          return OCR_JITTER_CONFUSABLE_RE.test(s1[i]) && OCR_JITTER_CONFUSABLE_RE.test(s2[i]);
        }
      }
    } else {
      const longer = s1.length > s2.length ? s1 : s2;
      const shorter = s1.length > s2.length ? s2 : s1;
      for (let i = 0; i < longer.length; i++) {
        if (i >= shorter.length || longer[i] !== shorter[i]) {
          return OCR_JITTER_CONFUSABLE_RE.test(longer[i]);
        }
      }
    }
    return false;
  }
  return textSimilarity(s1, s2) >= threshold;
}

function isPrefixTypewriterGrowth(prevRaw, nextRaw) {
  const prev = normalizeTextForCompare(prevRaw);
  const next = normalizeTextForCompare(nextRaw);
  if (!prev || !next) return false;
  if (prev.length < 3 || next.length <= prev.length + 1) return false;
  // Ограничиваем дельту роста (если экран целиком сменился на огромный блок — это не печать одной реплики)
  if (next.length - prev.length > 90) return false;

  // Убираем хвостовые пунктуационные символы ("...", ".", ",") с конца prev для мягкой проверки префикса
  const prevStem = prev.replace(/[.,!?;:…'"\-]+$/, "").trim();
  if (prevStem.length < 3) return false;
  if (next.startsWith(prevStem)) return true;

  // Если при печати 1 символ в уже напечатанной части слегка мигнул в OCR (сходство префикса >= 90%)
  const nextHead = next.slice(0, prevStem.length);
  if (prevStem.length >= 8 && textSimilarity(prevStem, nextHead) >= 0.90) {
    return true;
  }
  return false;
}

function createTypewriterTracker({ maxWaitMs = 1150 } = {}) {
  let committedNorm = "";
  let pendingRaw = "";
  let pendingNorm = "";
  let pendingMeta = null;
  let pendingFirstAt = 0;
  let pendingLastAt = 0;

  return {
    reset() {
      committedNorm = "";
      pendingRaw = "";
      pendingNorm = "";
      pendingMeta = null;
      pendingFirstAt = 0;
      pendingLastAt = 0;
    },
    hasPending() {
      return Boolean(pendingNorm);
    },
    getCommittedNorm() {
      return committedNorm;
    },
    commit(rawText) {
      committedNorm = normalizeTextForCompare(rawText);
      pendingRaw = "";
      pendingNorm = "";
      pendingMeta = null;
      pendingFirstAt = 0;
      pendingLastAt = 0;
    },
    /**
     * Вызывается когда кадр экрана НЕ изменился (unchanged), чтобы проверить:
     * если была отложенная растущая реплика — рост остановился, пора перевести её 1 раз!
     */
    flushOnUnchanged() {
      if (!pendingNorm) return null;
      const out = { text: pendingRaw, norm: pendingNorm, meta: pendingMeta };
      committedNorm = pendingNorm;
      pendingRaw = "";
      pendingNorm = "";
      pendingMeta = null;
      pendingFirstAt = 0;
      pendingLastAt = 0;
      return out;
    },
    /**
     * Оценивает новый OCR-кадр.
     * Возвращает:
     * - { action: "stabilizing" } — реплика ещё допечатывается, ждём ~360мс
     * - { action: "unchanged" } — дрожание OCR >= 92% от уже переведённого
     * - { action: "translate", text, norm, meta } — готово к переводу
     */
    observe(rawText, { force = false, now = Date.now(), meta = null } = {}) {
      const clean = String(rawText || "").trim();
      const norm = normalizeTextForCompare(clean);
      if (!norm) {
        return { action: "empty" };
      }
      if (force) {
        this.commit(clean);
        return { action: "translate", text: clean, norm, meta };
      }

      // Если мы уже копим растущую реплику
      if (pendingNorm) {
        // 1) Реплика стабилизировалась (та же или fuzzy >= 92%) -> переводим накопленный финал 1 раз!
        if (isFuzzySameOcrText(pendingNorm, norm, 0.92)) {
          const finalText = clean.length >= pendingRaw.length ? clean : pendingRaw;
          const finalMeta = meta || pendingMeta;
          this.commit(finalText);
          return { action: "translate", text: finalText, norm: normalizeTextForCompare(finalText), meta: finalMeta };
        }
        // 2) Реплика продолжает расти посимвольно
        if (isPrefixTypewriterGrowth(pendingNorm, norm) && (now - pendingFirstAt) < maxWaitMs) {
          pendingRaw = clean;
          pendingNorm = norm;
          pendingMeta = meta;
          pendingLastAt = now;
          return { action: "stabilizing" };
        }
        // 3) Превысили maxWaitMs или текст полностью сменился -> переводим актуальный текст сразу
        this.commit(clean);
        return { action: "translate", text: clean, norm, meta };
      }

      // Нет pending: проверяем fuzzy-совпадение с последним переведённым
      if (committedNorm && isFuzzySameOcrText(committedNorm, norm, 0.92)) {
        return { action: "unchanged" };
      }

      // Проверяем начало посимвольной печати от committedNorm
      if (committedNorm && isPrefixTypewriterGrowth(committedNorm, norm)) {
        pendingRaw = clean;
        pendingNorm = norm;
        pendingMeta = meta;
        pendingFirstAt = now;
        pendingLastAt = now;
        return { action: "stabilizing" };
      }

      this.commit(clean);
      return { action: "translate", text: clean, norm, meta };
    }
  };
}

function splitGameChatPrefix(line) {
  const s = String(line || "").trim();
  if (!s || /^https?:\/\//i.test(s) || /^\*{2,}/.test(s)) return { prefix: "", body: s };
  // Ловим игровые префиксы вида "19: Korhan: текст", "0: . : Korhan: текст", "[All] Player: текст", "[12:34] Nick: текст"
  const m = s.match(/^((?:\[[^\]]{1,18}\]\s*)?(?:\d{1,3}:\s*)?(?:[^:\n]{1,22}:\s+){1,2})(.+)$/);
  if (m && m[1] && m[2] && !/https?:$/i.test(m[1].trim())) {
    return { prefix: m[1], body: m[2].trim() };
  }
  return { prefix: "", body: s };
}

function cleanAndMergeOcrLines(rawText, style = "games") {
  const st = normalizeLiveStyle(style);
  const rawLines = String(rawText || "")
    .split(/\r?\n/)
    .map((l) => l
      .replace(/^\s*[^a-zA-Zа-яА-ЯёЁ0-9\u3040-\u30FF\u4E00-\u9FFF\uAC00-\uD7AF*#\[("'-]\s+/, "")
      .replace(/^\s*[a-zA-Z]\s+(\d{1,3}:\s+)/, "$1")
      // Частый артефакт OCR в игровых командах: "/credits" читается как "[credits"
      .replace(/(["'«])\[([a-zA-Z0-9_-]{2,24})(["'»])/g, "$1/$2$3")
      .trim())
    .filter(Boolean);

  if (rawLines.length <= 1) return rawLines;

  // Пресет «Субтитры»: склеиваем 2–3 перенесённые строки одного предложения в единую фразу
  // (разрываем только явные реплики разных персонажей, начинающиеся с "- " / "— " или "[...")
  if (st === "subs") {
    const out = [];
    for (const ln of rawLines) {
      const prev = out.length ? out[out.length - 1] : "";
      const isNewSpeaker = /^[-—–]\s+/.test(ln) || /^\[[^\]]+\]/.test(ln);
      const isSpeakerLabel = /^[A-Za-zА-Яа-яЁё0-9_ ]{2,18}:\s+/.test(ln);
      if (prev && !isNewSpeaker && !isSpeakerLabel) {
        out[out.length - 1] = `${prev} ${ln}`.replace(/\s+/g, " ").trim();
      } else {
        out.push(ln);
      }
    }
    return out;
  }

  // Пресеты «Игры» и «Текст/Картинки»: склеиваем только очевидные переносы одного предложения
  const merged = [];
  for (const ln of rawLines) {
    const prev = merged.length ? merged[merged.length - 1] : "";
    const isNewChatLine = /^(\d{1,3}:\s|\*{2,}|\[|<|—|- )/.test(ln) || Boolean(splitGameChatPrefix(ln).prefix);
    const prevEndsSentence = /[.!?…:]$/.test(prev);
    const startsContinuation = /^[a-zа-яё,;)]/.test(ln);
    if (prev && !isNewChatLine && !prevEndsSentence && startsContinuation) {
      merged[merged.length - 1] = `${prev} ${ln}`;
    } else {
      merged.push(ln);
    }
  }
  return merged;
}

// Безопасный словарь игрового сленга для бесплатного режима (0 ₽ · Google / Яндекс).
// Использует строгие границы слов (?<![A-Za-z0-9_]) и (?![A-Za-z0-9_]), чтобы НИКОГДА не портить обычные слова
// (например: "egg", "suspicious", "entry", "supply", "ambient").
const GAME_SLANG_RULES = [
  { re: /(?<![A-Za-z0-9_])gl\s*hf(?![A-Za-z0-9_])/gi, rep: "good luck, have fun" },
  { re: /(?<![A-Za-z0-9_])gg\s*wp(?![A-Za-z0-9_])/gi, rep: "good game, well played" },
  { re: /(?<![A-Za-z0-9_])gg\s*ez(?![A-Za-z0-9_])/gi, rep: "good game, easy win" },
  { re: /(?<![A-Za-z0-9_])gg(?![A-Za-z0-9_])/gi, rep: "good game" },
  { re: /(?<![A-Za-z0-9_])wp(?![A-Za-z0-9_])/gi, rep: "well played" },
  { re: /(?<![A-Za-z0-9_])nt(?![A-Za-z0-9_])/gi, rep: "nice try" },
  { re: /(?<![A-Za-z0-9_])gj(?![A-Za-z0-9_])/gi, rep: "good job" },
  { re: /(?<![A-Za-z0-9_])mb(?![A-Za-z0-9_])/gi, rep: "my bad" },
  { re: /(?<![A-Za-z0-9_])afk(?![A-Za-z0-9_])/gi, rep: "away from keyboard" },
  { re: /(?<![A-Za-z0-9_])brb(?![A-Za-z0-9_])/gi, rep: "be right back" },
  { re: /(?<![A-Za-z0-9_])omw(?![A-Za-z0-9_])/gi, rep: "on my way" },
  { re: /(?<![A-Za-z0-9_])tyvm(?![A-Za-z0-9_])/gi, rep: "thank you very much" },
  { re: /(?<![A-Za-z0-9_])tysm(?![A-Za-z0-9_])/gi, rep: "thank you so much" },
  { re: /(?<![A-Za-z0-9_])(?:ty|thx)(?![A-Za-z0-9_])/gi, rep: "thanks" },
  { re: /(?<![A-Za-z0-9_])np(?![A-Za-z0-9_])/gi, rep: "no problem" },
  { re: /(?<![A-Za-z0-9_])ez(?![A-Za-z0-9_])/gi, rep: "easy" },
  { re: /(?<![A-Za-z0-9_])idk(?![A-Za-z0-9_])/gi, rep: "I don't know" },
  { re: /(?<![A-Za-z0-9_])idc(?![A-Za-z0-9_])/gi, rep: "I don't care" },
  { re: /(?<![A-Za-z0-9_])imho(?![A-Za-z0-9_])/gi, rep: "in my honest opinion" },
  { re: /(?<![A-Za-z0-9_])imo(?![A-Za-z0-9_])/gi, rep: "in my opinion" },
  { re: /(?<![A-Za-z0-9_])tbh(?![A-Za-z0-9_])/gi, rep: "to be honest" },
  { re: /(?<![A-Za-z0-9_])sus(?![A-Za-z0-9_])/gi, rep: "suspicious" },
  { re: /(?<![A-Za-z0-9_])lfg(?![A-Za-z0-9_])/gi, rep: "let's go" },
  { re: /(?<![A-Za-z0-9_])gtg(?![A-Za-z0-9_])/gi, rep: "got to go" },
  { re: /(?<![A-Za-z0-9_])nvm(?![A-Za-z0-9_])/gi, rep: "never mind" },
  { re: /(?<![A-Za-z0-9_])jk(?![A-Za-z0-9_])/gi, rep: "just kidding" },
  { re: /(?<![A-Za-z0-9_])rn(?![A-Za-z0-9_])/gi, rep: "right now" },
  { re: /(?<![A-Za-z0-9_])pls(?![A-Za-z0-9_])/gi, rep: "please" },
  { re: /(?<![A-Za-z0-9_])plz(?![A-Za-z0-9_])/gi, rep: "please" },
  { re: /(?<![A-Za-z0-9_])sry(?![A-Za-z0-9_])/gi, rep: "sorry" },
  { re: /(?<![A-Za-z0-9_])w8(?![A-Za-z0-9_])/gi, rep: "wait" },
  { re: /(?<![A-Za-z0-9_])dm(?![A-Za-z0-9_])/gi, rep: "direct message" }
];

function expandGameSlangForFreeTranslate(text, style = "games") {
  const s = String(text || "");
  if (normalizeLiveStyle(style) !== "games" || !s) return s;
  // Не трогаем URL
  if (/^https?:\/\//i.test(s.trim())) return s;
  let out = s;
  for (const rule of GAME_SLANG_RULES) {
    out = out.replace(rule.re, rule.rep);
  }
  return out;
}

/**
 * Компактный кэш переведённых строк (для бесплатного режима и ai_text) с fuzzy-поиском (>= 93%)
 */
function createLiveLineCache(maxEntries = 500) {
  const map = new Map();

  function lookup(namespace, body) {
    const norm = normalizeTextForCompare(body);
    if (!norm) return null;
    const exactKey = `${namespace}|${norm}`;
    if (map.has(exactKey)) {
      const hit = map.get(exactKey);
      // Обновляем LRU-позицию
      map.delete(exactKey);
      map.set(exactKey, hit);
      return hit.translation;
    }
    // Fuzzy-попадание по последним 80 записям того же namespace для строк >= 12 симв.
    if (norm.length >= 12) {
      const prefix = `${namespace}|`;
      const entries = Array.from(map.entries());
      for (let i = entries.length - 1; i >= Math.max(0, entries.length - 80); i--) {
        const [k, v] = entries[i];
        if (!k.startsWith(prefix)) continue;
        if (Math.abs(v.norm.length - norm.length) > Math.ceil(norm.length * 0.1)) continue;
        if (textSimilarity(v.norm, norm) >= 0.93) {
          return v.translation;
        }
      }
    }
    return null;
  }

  function store(namespace, body, translation) {
    const norm = normalizeTextForCompare(body);
    if (!norm || !translation) return;
    const exactKey = `${namespace}|${norm}`;
    map.delete(exactKey);
    map.set(exactKey, { norm, translation: String(translation).trim() });
    while (map.size > maxEntries) {
      const oldest = map.keys().next().value;
      map.delete(oldest);
    }
  }

  function clear() {
    map.clear();
  }

  function size() {
    return map.size;
  }

  return { lookup, store, clear, size };
}

/**
 * Построение короткого системного промпта (~85–95 токенов) для ai_text и ai_vision
 */
function buildLiveAiPrompts({ mode = "ai_text", targetLang = "ru", style = "games", contextHint = "", recentTranslations = [] }) {
  const langNames = { ru: "Russian", en: "English", uk: "Ukrainian", de: "German" };
  const targetName = langNames[targetLang] || "Russian";
  const st = normalizeLiveStyle(style);
  const styleDesc = st === "subs"
    ? "video/movie subtitles (concise, natural spoken phrasing)"
    : st === "docs"
      ? "UI/articles/images (accurate, clean, neutral)"
      : `game chat & RPG dialogue (translate gaming slang like gg/wp/nt/mb/afk/ez naturally into ${targetName}, lively tone)`;
  const cleanHint = String(contextHint || "").replace(/\s+/g, " ").trim().slice(0, 80);
  const hintPart = cleanHint ? ` Domain/game context: "${cleanHint}".` : "";

  const ctxLines = Array.isArray(recentTranslations)
    ? recentTranslations.map((s) => String(s || "").trim()).filter(Boolean).slice(-3)
    : [];
  const ctxBlock = ctxLines.length
    ? `Recent dialogue context (for names/gender/lore consistency, do NOT repeat):\n${ctxLines.map((l) => `- ${l.slice(0, 140)}`).join("\n")}\n\n`
    : "";

  if (mode === "ai_text") {
    const systemPrompt =
      `Translate numbered OCR lines into natural ${targetName}. Style: ${styleDesc}.${hintPart} ` +
      `Fix obvious OCR typos by context. Preserve exact [1], [2]... markers, one line per item. ` +
      `Never leave foreign text untranslated. Output ONLY translated lines, no commentary.`;
    return { systemPrompt, ctxBlock, targetName };
  }

  const systemPrompt =
    `Translate all visible text from the screenshot into natural ${targetName}. Style: ${styleDesc}.${hintPart} ` +
    `Keep player prefixes like "12: Nick:" or "[All] Nick:" as-is, translating only the message after the colon. ` +
    `Never echo untranslated foreign text. Output ONLY translated lines, no commentary. If no readable text, output EMPTY.`;
  return { systemPrompt, ctxBlock, targetName };
}

/**
 * Разбор ответа ai_text с маркерами [1] ... [2] ...
 */
function parseNumberedAiTranslations(rawOutput, expectedCount) {
  const lines = String(rawOutput || "")
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);
  const byIdx = new Map();
  for (const ln of lines) {
    const m = ln.match(/^\[(\d{1,3})\]\s*(.+)$/);
    if (m) {
      const idx = parseInt(m[1], 10) - 1;
      if (idx >= 0 && idx < expectedCount) {
        byIdx.set(idx, m[2].trim());
      }
    }
  }
  const out = new Array(expectedCount).fill("");
  if (byIdx.size > 0) {
    for (let i = 0; i < expectedCount; i++) {
      if (byIdx.has(i)) out[i] = byIdx.get(i);
    }
  }
  // Фоллбэк: если модель пропустила маркеры [1], разбираем построчно
  if (byIdx.size === 0 && lines.length > 0) {
    if (expectedCount === 1) {
      out[0] = lines.join(" ").replace(/^\[\d+\]\s*/, "").trim();
    } else {
      for (let i = 0; i < Math.min(expectedCount, lines.length); i++) {
        out[i] = lines[i].replace(/^\[\d+\]\s*/, "").trim();
      }
    }
  }
  return out;
}

/**
 * Мгновенный расчёт стоимости кадра/реплики в ₽ по каталогу RouterAI (без сетевого fetchRouterBalance!)
 */
function computeLiveAiStepCost(modelId, promptTokens, completionTokens, routerCatalogItems = []) {
  const raw = String(modelId || "").trim().replace(/^routerai:/i, "");
  const pTok = Math.max(0, Number(promptTokens) || 0);
  const cTok = Math.max(0, Number(completionTokens) || 0);

  let rateIn = 0;
  let rateOut = 0;
  if (Array.isArray(routerCatalogItems) && routerCatalogItems.length > 0) {
    const hit = routerCatalogItems.find((x) => x && (x.rawId === raw || x.id === `routerai:${raw}`));
    if (hit && typeof hit.priceIn === "number" && typeof hit.priceOut === "number" && (hit.priceIn > 0 || hit.priceOut > 0)) {
      rateIn = hit.priceIn;
      rateOut = hit.priceOut;
    }
  }
  if (rateIn <= 0 && rateOut <= 0) {
    const preset = LIVE_TRANSLATE_VISION_MODELS.find((m) => m.id === raw);
    if (preset) {
      rateIn = preset.fallbackInRubPerToken;
      rateOut = preset.fallbackOutRubPerToken;
    } else {
      // Безопасный fallback по тарифу DeepSeek V4.1 Flash
      rateIn = 2.98 / 1e6;
      rateOut = 14.91 / 1e6;
    }
  }
  const cost = pTok * rateIn + cTok * rateOut;
  return Math.max(0, Math.round(cost * 1e6) / 1e6);
}

function updateRollingContext(historyArr, newTranslationText, maxItems = 3) {
  const lines = String(newTranslationText || "")
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l.length >= 2);
  const out = Array.isArray(historyArr) ? historyArr.slice(-maxItems) : [];
  for (const ln of lines) {
    const norm = normalizeTextForCompare(ln);
    if (!norm) continue;
    const dup = out.some((prev) => isFuzzySameOcrText(prev, ln, 0.90));
    if (!dup) out.push(ln.slice(0, 140));
  }
  return out.slice(-maxItems);
}

module.exports = {
  LIVE_TRANSLATE_TEXT_MODEL,
  DEFAULT_LIVE_VISION_MODEL,
  LIVE_TRANSLATE_VISION_MODELS,
  SUPPORTED_OCR_LANGS,
  SUPPORTED_OCR_LANG_SET,
  supportsExcludeFromCapture,
  normalizeLiveProvider,
  normalizeLiveBgMode,
  normalizeLiveStyle,
  normalizeLiveOcrLang,
  resolveLiveVisionModel,
  normalizeTextForCompare,
  levenshteinDistance,
  textSimilarity,
  isFuzzySameOcrText,
  isPrefixTypewriterGrowth,
  createTypewriterTracker,
  splitGameChatPrefix,
  cleanAndMergeOcrLines,
  expandGameSlangForFreeTranslate,
  createLiveLineCache,
  buildLiveAiPrompts,
  parseNumberedAiTranslations,
  computeLiveAiStepCost,
  updateRollingContext
};
