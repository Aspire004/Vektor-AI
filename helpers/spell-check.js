"use strict";

// helpers/spell-check.js — Бесплатная проверка орфографии и грамматики (0 ₽).
const { net } = require("electron");

// ==================== УМНАЯ БЕСПЛАТНАЯ ПРОВЕРКА ОРФОГРАФИИ И ГРАММАТИКИ (0 ₽) ====================
const LOCAL_TYPO_DICT = {
  "здраствуйте": "здравствуйте", "здраствуй": "здравствуй", "извените": "извините", "извени": "извини",
  "пожалуста": "пожалуйста", "пожалуйсто": "пожалуйста", "пажалуста": "пожалуйста", "пажалуйста": "пожалуйста",
  "пожалуиста": "пожалуйста", "вобще": "вообще", "ваще": "вообще", "вобщем": "в общем",
  "впринципе": "в принципе", "врятли": "вряд ли", "врядли": "вряд ли", "всетаки": "всё-таки",
  "почемуто": "почему-то", "както": "как-то", "чтото": "что-то", "гдето": "где-то", "ктото": "кто-то",
  "кудато": "куда-то", "откудато": "откуда-то", "когдато": "когда-то", "какойто": "какой-то",
  "симпотичный": "симпатичный", "правельно": "правильно", "правельный": "правильный", "сдесь": "здесь",
  "зделать": "сделать", "зделай": "сделай", "зделал": "сделал", "зделаю": "сделаю", "зделаем": "сделаем",
  "што": "что", "штобы": "чтобы", "штоб": "чтоб", "незнаю": "не знаю", "немогу": "не могу",
  "небуду": "не буду", "нехочу": "не хочу", "невидел": "не видел", "непонял": "не понял",
  "привед": "привет", "превет": "привет", "превед": "привет", "преветик": "приветик",
  "дила": "дела", "дилы": "дела", "канешна": "конечно", "канечно": "конечно", "канеш": "конечно",
  "сечас": "сейчас", "счас": "сейчас", "щас": "сейчас", "очеь": "очень", "очьень": "очень",
  "програма": "программа", "програму": "программу", "програмы": "программы",
  "кампьютер": "компьютер", "компютер": "компьютер", "интиресный": "интересный", "интиресно": "интересно",
  "конечноже": "конечно же", "такжеж": "также", "севодня": "сегодня", "завтро": "завтра",
  "коллиество": "количество", "колличество": "количество",
  "ашипка": "ошибка", "ашибка": "ошибка", "ошипка": "ошибка",
  "ашипки": "ошибки", "ашибки": "ошибки", "ошипки": "ошибки",
  "ашипку": "ошибку", "ашибку": "ошибку", "ошипку": "ошибку",
  "ашипок": "ошибок", "ашибок": "ошибок", "пишы": "пиши", "напишы": "напиши",
  "напесать": "написать", "напеши": "напиши", "помош": "помощь", "спасиба": "спасибо", "спасиб": "спасибо",
  "хороше": "хорошо", "харашо": "хорошо", "нормальна": "нормально", "быстра": "быстро", "медлено": "медленно",
  "обязательна": "обязательно", "дакумент": "документ", "докумен": "документ", "дакументы": "документы",
  "приложене": "приложение", "приложние": "приложение", "настроики": "настройки", "параметеры": "параметры",
  "функця": "функция", "сообшение": "сообщение", "ответть": "ответь", "отведь": "ответь", "проверьть": "проверить",
  "маладец": "молодец", "малодец": "молодец", "красавчек": "красавчик", "пака": "пока", "ниче": "ничего"
};

function preserveWordCase(orig, replacement) {
  if (!orig || !replacement) return replacement;
  if (orig === orig.toUpperCase() && orig.length > 1) return replacement.toUpperCase();
  if (orig[0] === orig[0].toUpperCase() && orig[0] !== orig[0].toLowerCase()) {
    return replacement.charAt(0).toUpperCase() + replacement.slice(1);
  }
  return replacement;
}

function levenshteinDist(a, b) {
  const s = String(a || "").toLowerCase();
  const t = String(b || "").toLowerCase();
  if (s === t) return 0;
  if (!s.length) return t.length;
  if (!t.length) return s.length;
  const dp = Array.from({ length: t.length + 1 }, (_, i) => i);
  for (let i = 1; i <= s.length; i++) {
    let prev = i - 1;
    dp[0] = i;
    for (let j = 1; j <= t.length; j++) {
      const tmp = dp[j];
      dp[j] = Math.min(dp[j] + 1, dp[j - 1] + 1, prev + (s[i - 1] === t[j - 1] ? 0 : 1));
      prev = tmp;
    }
  }
  return dp[t.length];
}

async function runSpellCheckScript(inputText) {
  const before = String(inputText || "");
  if (!before.trim()) {
    return { ok: true, before, after: before, changes: [], source: "local" };
  }

  // Защищаем блоки кода, инлайн-код и URL-ссылки, чтобы проверка орфографии их не ломала
  const kept = [];
  const maskToken = (m) => {
    const idx = kept.length;
    kept.push(m);
    return `ZZKEEP${idx}ZZ`;
  };
  let work = before
    .replace(/```[\s\S]*?```/g, maskToken)
    .replace(/`[^`\r\n]+`/g, maskToken)
    .replace(/https?:\/\/[^\s<>()]+/gi, maskToken);

  const changes = [];
  const pushChange = (from, to) => {
    if (!from || !to || from === to) return;
    if (!changes.some((c) => c.from === from && c.to === to)) {
      changes.push({ from, to });
    }
  };
  let usedYandex = false;
  let usedLanguageTool = false;

  // 1. Локальный словарь частых опечаток/сленга (мгновенно и работает даже офлайн)
  work = work.replace(/[а-яёА-ЯЁ]+/g, (word) => {
    const lo = word.toLowerCase();
    const rep = LOCAL_TYPO_DICT[lo];
    if (!rep || rep === lo) return word;
    const cased = preserveWordCase(word, rep);
    pushChange(word, cased);
    return cased;
  });

  // 2. Yandex.Speller (0 ₽, options=2: контекстная орфография, разделение слитных слов и неверная раскладка ghbdtn -> привет!)
  if (work.length <= 8000) {
    try {
      const form = new URLSearchParams();
      form.set("text", work);
      form.set("lang", "ru,en");
      form.set("options", "2");
      const r = await fetch("https://speller.yandex.net/services/spellservice.json/checkText", {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded; charset=UTF-8" },
        body: form.toString(),
        signal: AbortSignal.timeout(2600)
      });
      if (r.ok) {
        const list = await r.json().catch(() => null);
        if (Array.isArray(list)) {
          usedYandex = true;
          const sorted = list
            .filter((it) => it && typeof it.pos === "number" && typeof it.len === "number" && Array.isArray(it.s) && it.s.length > 0)
            .sort((a, b) => b.pos - a.pos);
          for (const it of sorted) {
            const orig = work.slice(it.pos, it.pos + it.len);
            if (!orig || /ZZKEEP\d+ZZ/i.test(orig)) continue;
            const sugg = preserveWordCase(orig, String(it.s[0]));
            if (sugg && sugg !== orig) {
              work = work.slice(0, it.pos) + sugg + work.slice(it.pos + it.len);
              pushChange(orig, sugg);
            }
          }
        }
      }
    } catch (_) {}
  }

  // 3. LanguageTool (0 ₽: грамматика, запятые, согласование, заглавные буквы и пропущенные опечатки)
  if (work.length <= 4000) {
    try {
      const hasCyr = /[а-яё]/i.test(work);
      const form = new URLSearchParams();
      form.set("text", work);
      form.set("language", hasCyr ? "ru-RU" : "en-US");
      const r = await fetch("https://api.languagetool.org/v2/check", {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded; charset=UTF-8" },
        body: form.toString(),
        signal: AbortSignal.timeout(3000)
      });
      if (r.ok) {
        const j = await r.json().catch(() => null);
        const matches = j && Array.isArray(j.matches) ? j.matches : null;
        if (matches) {
          usedLanguageTool = true;
          const sorted = matches
            .filter((m) => m && typeof m.offset === "number" && typeof m.length === "number" && Array.isArray(m.replacements) && m.replacements[0])
            .sort((a, b) => b.offset - a.offset);
          let lastAppliedOffset = Infinity;
          for (const m of sorted) {
            if (m.offset + m.length > lastAppliedOffset) continue; // избегаем наложения правок
            const orig = work.slice(m.offset, m.offset + m.length);
            if (!orig || /ZZKEEP\d+ZZ/i.test(orig)) continue;
            const ruleId = String((m.rule && m.rule.id) || "");
            let repl = String(m.replacements[0].value || "");
            if (!repl || repl === orig) continue;

            // Для чисто орфографического правила LT берём замену только если слова реально похожи (не портим термины!)
            if (ruleId === "MORFOLOGIK_RULE_RU_RU" || ruleId === "MORFOLOGIK_RULE_EN_US") {
              const dist = levenshteinDist(orig, repl);
              const maxAllowed = orig.length <= 3 ? 1 : 2;
              if (dist > maxAllowed) continue;
              repl = preserveWordCase(orig, repl);
            }
            // Пропускаем правило заглавной буквы, если весь ввод — одно короткое слово (или команда/имя файла)
            if (ruleId === "UPPERCASE_SENTENCE_START" && work.trim().split(/\s+/).length === 1 && !/[.!?]$/.test(work.trim())) {
              continue;
            }

            work = work.slice(0, m.offset) + repl + work.slice(m.offset + m.length);
            lastAppliedOffset = m.offset;
            pushChange(orig, repl);
          }
        }
      }
    } catch (_) {}
  }

  // 4. Повтор одинаковых слов подряд ("привет привет" -> "привет", с поддержкой кириллицы)
  work = work.replace(/(^|[\s,.;:!?])([а-яёa-z]{2,})\s+\2(?=$|[\s,.;:!?])/gi, (full, lead, w1) => {
    pushChange(`${w1} ${w1}`, w1);
    return `${lead}${w1}`;
  });

  // 5. Умная базовая пунктуация (запятые перед союзами «потому что», «чтобы», «так как», «однако», «но», «который/ая/ое/ые» + приветствия)
  const beforePunct = work;
  work = work
    .replace(/([а-яёa-z0-9])\s+(потому что|так как|чтобы|однако|который|которая|которое|которые)(?=$|[\s,.;:!?])/gi, "$1, $2")
    .replace(/([а-яёa-z0-9])\s+(но)\s+([а-яёa-z])/gi, "$1, $2 $3")
    .replace(/^(привет|здравствуй|здравствуйте)\s+(?!(?:и|или|,|\.|\!|\?))([а-яёa-z])/i, "$1, $2");
  if (work !== beforePunct) {
    pushChange("пунктуация", "запятые расставлены");
  }

  // 6. Аккуратная типографика и пробелы (не трогая переводы строк и числа/время)
  const beforeTypo = work;
  work = work
    .split("\n")
    .map((line) => line
      .replace(/[ \t]{2,}/g, " ")
      .replace(/[ \t]+([,.;:!?])/g, "$1")
      .replace(/([,;:])([а-яёА-ЯЁa-zA-Z])/g, "$1 $2")
      .replace(/([!?])([а-яёА-ЯЁa-zA-Z])/g, "$1 $2")
    )
    .join("\n")
    .trim();
  if (work !== beforeTypo && changes.length === 0) {
    pushChange("пробелы/знаки", "исправлено");
  }

  // Восстанавливаем защищённый код и ссылки
  const after = work.replace(/ZZKEEP(\d+)ZZ/g, (_m, idx) => kept[Number(idx)] ?? "");

  const source = (usedYandex && usedLanguageTool)
    ? "smart"
    : (usedYandex ? "speller" : (usedLanguageTool ? "languagetool" : "local"));

  return {
    ok: true,
    before,
    after,
    changes: changes.slice(0, 25),
    source
  };
}

module.exports = {
  LOCAL_TYPO_DICT,
  preserveWordCase,
  levenshteinDist,
  runSpellCheckScript
};
