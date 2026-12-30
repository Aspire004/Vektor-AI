// Умная бюджетная компактизация канонической истории Vektor AI
// - Ориентируется на реальный contextLength текущей модели (~65-70% окна)
// - Всегда сохраняет ПОСЛЕДНИЙ реальный запрос пользователя и последние 6-8 полных шагов
// - Никогда не разрывает неделимые пары assistant(toolCalls) <-> tool(toolCallId)
// - Гарантирует, что первое сообщение после system — ВСЕГДА role: "user" (требование Anthropic / Gemini)

function estimateTextTokens(str) {
  const s = String(str || "");
  if (!s) return 0;
  // Консервативная оценка (~3.4 символа на токен для смеси RU + код + JSON)
  return Math.ceil(s.length / 3.4);
}

function countMsgImages(m) {
  if (!m) return 0;
  let n = 0;
  if (typeof m.imageDataUrl === "string" && m.imageDataUrl.startsWith("data:image/")) n += 1;
  if (Array.isArray(m.images)) {
    for (const im of m.images) {
      if (typeof im === "string" && im.startsWith("data:image/")) n += 1;
    }
  }
  return n;
}

function estimateMsgTokens(m) {
  if (!m) return 0;
  let tok = 8; // role / framing overhead
  if (m.text) tok += estimateTextTokens(m.text);
  if (m.content !== undefined && m.content !== m.text) tok += estimateTextTokens(m.content);
  if (Array.isArray(m.toolCalls)) {
    for (const tc of m.toolCalls) {
      if (!tc) continue;
      tok += 12 + estimateTextTokens(tc.name) + estimateTextTokens(tc.arguments);
    }
  }
  tok += countMsgImages(m) * 1200;
  if (m.inputAudio && typeof m.inputAudio === "object" && m.inputAudio.data) {
    tok += Math.max(120, Math.round((Number(m.inputAudio.durationSec) || 3) * 60));
  }
  return tok;
}

function estimateGroupTokens(g) {
  if (!g || !Array.isArray(g.messages)) return 0;
  let sum = 0;
  for (const m of g.messages) sum += estimateMsgTokens(m);
  return sum;
}

function isRealUserMessage(m) {
  if (!m || m.role !== "user") return false;
  const txt = String(m.text || "").trim();
  if (txt.startsWith("[РЕЗУЛЬТАТ С ПК") || txt.startsWith("[СИСТЕМА:") || txt.startsWith("[ДОСТИГНУТ ЛИМИТ")) {
    return false;
  }
  return true;
}

/**
 * Разбивает каноническую историю на неделимые группы, чтобы никогда не разорвать
 * связку assistant(toolCalls) <-> tool(toolCallId).
 */
function groupAtomicTurns(messages = []) {
  const src = Array.isArray(messages) ? messages.filter(Boolean) : [];
  const groups = [];
  let i = 0;

  while (i < src.length) {
    const m = src[i];
    const role = m.role === "assistant" || m.role === "model" ? "assistant" : (m.role === "tool" ? "tool" : "user");

    if (role === "assistant" && Array.isArray(m.toolCalls) && m.toolCalls.length > 0) {
      const bundle = [{ ...m, role: "assistant" }];
      let j = i + 1;
      while (j < src.length && src[j] && src[j].role === "tool") {
        bundle.push({ ...src[j] });
        j++;
      }
      groups.push({
        kind: "tool_step",
        isRealUser: false,
        messages: bundle
      });
      i = j;
      continue;
    }

    if (role === "tool") {
      // Осиротевший tool-ответ (если оказался без assistant.toolCalls перед ним)
      groups.push({
        kind: "orphan_tool",
        isRealUser: false,
        messages: [{ ...m }]
      });
      i++;
      continue;
    }

    if (role === "user") {
      groups.push({
        kind: isRealUserMessage(m) ? "user_turn" : "system_nudge",
        isRealUser: isRealUserMessage(m),
        messages: [{ ...m, role: "user" }]
      });
      i++;
      continue;
    }

    groups.push({
      kind: "assistant_text",
      isRealUser: false,
      messages: [{ ...m, role: "assistant" }]
    });
    i++;
  }

  return groups;
}

function compressOldToolContent(contentStr, maxChars = 1500) {
  const s = String(contentStr || "");
  if (s.length <= maxChars) return s;

  // Пробуем аккуратно сжать JSON-ответ, сохраняя ключевые поля (ok, path, summary, error, exit_code)
  if (s.trim().startsWith("{")) {
    try {
      const obj = JSON.parse(s);
      if (obj && typeof obj === "object" && !Array.isArray(obj)) {
        const compact = {};
        for (const k of ["ok", "summary", "path", "command", "shell", "exit_code", "error", "hint", "total_lines", "start_line", "end_line", "count", "edits_applied", "background", "pid", "LOOP_DETECTED", "has_screenshot"]) {
          if (obj[k] !== undefined) compact[k] = obj[k];
        }
        const remainBudget = Math.max(300, maxChars - JSON.stringify(compact).length - 80);
        if (typeof obj.content === "string" && obj.content.length > 0) {
          if (obj.content.length > remainBudget) {
            const headLen = Math.floor(remainBudget * 0.55);
            const tailLen = Math.max(180, Math.floor(remainBudget * 0.35));
            const omitted = Math.max(0, obj.content.length - headLen - tailLen);
            compact.content = `${obj.content.slice(0, headLen)}\n... [сжато ${omitted} симв. из середины (всего ${obj.content.length}); используй read_file с start_line/end_line для середины] ...\n${obj.content.slice(-tailLen)}`;
          } else {
            compact.content = obj.content;
          }
        } else if (typeof obj.stdout === "string" && obj.stdout.length > 0) {
          compact.stdout = obj.stdout.length > remainBudget
            ? obj.stdout.slice(0, Math.floor(remainBudget * 0.45)) + "\n... [сжато] ...\n" + obj.stdout.slice(-Math.floor(remainBudget * 0.45))
            : obj.stdout;
        }
        if (typeof obj.stderr === "string" && obj.stderr.length > 0) {
          compact.stderr = obj.stderr.slice(0, 400);
        }
        if (Array.isArray(obj.files) && obj.files.length > 0) {
          compact.files = obj.files.slice(0, 15);
          if (obj.files.length > 15) compact.files_omitted = obj.files.length - 15;
        }
        if (Array.isArray(obj.matches) && obj.matches.length > 0) {
          compact.matches = obj.matches.slice(0, 12);
          if (obj.matches.length > 12) compact.matches_omitted = obj.matches.length - 12;
        }
        compact._compressed = true;
        return JSON.stringify(compact);
      }
    } catch (_) {}
  }

  const head = Math.floor(maxChars * 0.65);
  const tail = Math.max(150, maxChars - head - 50);
  return `${s.slice(0, head)}\n... [сжато ${s.length - head - tail} симв.] ...\n${s.slice(-tail)}`;
}

function compressOldToolStepGroup(group, maxToolChars = 1500) {
  if (!group || group.kind !== "tool_step") return group;
  const nextMsgs = group.messages.map((m) => {
    if (!m) return m;
    if (m.role === "assistant" && Array.isArray(m.toolCalls)) {
      const nextCalls = m.toolCalls.map((tc) => {
        if (!tc) return tc;
        const argsStr = String(tc.arguments || "");
        // В старых шагах сокращаем гигантские тела write_file/append_file, сохраняя путь
        if ((tc.name === "write_file" || tc.name === "append_file") && argsStr.length > 2400) {
          try {
            const parsed = JSON.parse(argsStr);
            if (parsed && typeof parsed === "object" && typeof parsed.content === "string" && parsed.content.length > 1600) {
              return {
                ...tc,
                arguments: JSON.stringify({
                  path: parsed.path || "",
                  content: `[содержимое файла (${parsed.content.length} симв.) сжато в истории; используй read_file для чтения актуальной версии]`
                })
              };
            }
          } catch (_) {}
        }
        return tc;
      });
      return {
        ...m,
        text: m.text && m.text.length > 1600 ? m.text.slice(0, 1400) + "\n... [сокращено]" : m.text,
        toolCalls: nextCalls
      };
    }
    if (m.role === "tool") {
      return {
        ...m,
        content: compressOldToolContent(m.content !== undefined ? m.content : m.text, maxToolChars)
      };
    }
    return m;
  });
  return { ...group, messages: nextMsgs };
}

/**
 * Оставляет максимум 1 последний скриншот из tool-результатов и 1 последний пользовательский скриншот,
 * снимая тяжёлые base64 с более старых сообщений.
 */
function pruneOldImages(groups) {
  let lastToolImgLoc = null;
  let lastUserImgLoc = null;
  for (let gi = 0; gi < groups.length; gi++) {
    const msgs = groups[gi].messages;
    for (let mi = 0; mi < msgs.length; mi++) {
      const m = msgs[mi];
      if (!m || countMsgImages(m) === 0) continue;
      if (m.role === "tool" || String(m.text || "").startsWith("[РЕЗУЛЬТАТ С ПК")) {
        lastToolImgLoc = `${gi}:${mi}`;
      } else if (m.role === "user") {
        lastUserImgLoc = `${gi}:${mi}`;
      }
    }
  }
  const keepSet = new Set([lastToolImgLoc, lastUserImgLoc].filter(Boolean));
  return groups.map((g, gi) => ({
    ...g,
    messages: g.messages.map((m, mi) => {
      if (!m || countMsgImages(m) === 0) return m;
      if (keepSet.has(`${gi}:${mi}`)) return m;
      const copy = { ...m };
      delete copy.imageDataUrl;
      delete copy.images;
      return copy;
    })
  }));
}

/**
 * Убеждается, что итоговая последовательность начинается с role: "user"
 * (требование Anthropic Claude / Google Gemini; избегаем HTTP 400 при обрезке начала истории).
 */
function ensureStartsWithUser(groups, anchorUserGroup) {
  const res = groups.slice();
  // Удаляем ведущие осиротевшие tool-группы или старые assistant-фрагменты без user перед ними
  while (res.length > 0 && (!res[0].messages.length || res[0].messages[0].role !== "user")) {
    res.shift();
  }
  if (res.length === 0 && anchorUserGroup) {
    return [anchorUserGroup];
  }
  if (res.length > 0 && res[0].messages[0].role !== "user") {
    res.unshift({
      kind: "user_turn",
      isRealUser: true,
      messages: [{ role: "user", text: "Продолжай выполнение текущей задачи." }]
    });
  }
  return res;
}

/**
 * Оставляет максимум 3 последних голосовых WAV-клипа пользователя в памяти диалога;
 * более старые аудио-вложения сбрасывает в компактный текстовый маркер.
 */
function pruneOldAudio(groups, maxKeep = 3) {
  const audioLocs = [];
  for (let gi = 0; gi < groups.length; gi++) {
    const msgs = groups[gi].messages;
    for (let mi = 0; mi < msgs.length; mi++) {
      const m = msgs[mi];
      if (m && m.role === "user" && m.inputAudio && m.inputAudio.data) {
        audioLocs.push(`${gi}:${mi}`);
      }
    }
  }
  if (audioLocs.length <= maxKeep) return groups;
  const keepSet = new Set(audioLocs.slice(-maxKeep));
  return groups.map((g, gi) => ({
    ...g,
    messages: g.messages.map((m, mi) => {
      if (!m || !m.inputAudio || !m.inputAudio.data) return m;
      if (keepSet.has(`${gi}:${mi}`)) return m;
      const dur = Number(m.inputAudio.durationSec) || 0;
      const copy = { ...m };
      delete copy.inputAudio;
      if (!copy.text || /^🎙?\s*Голосовая реплика/i.test(copy.text)) {
        copy.text = dur > 0 ? `[Голосовая реплика пользователя (${dur.toFixed(1)}с)]` : "[Голосовая реплика пользователя]";
      }
      return copy;
    })
  }));
}

/**
 * Главная функция бюджетной компактизации канонической истории.
 */
function compactCanonicalContext(rawMessages = [], opts = {}) {
  const {
    contextLength = 128000,
    systemPromptChars = 0,
    useTools = true,
    toolsOverheadTokens = null,
    keepRecentSteps = 7,
    maxRecentToolChars = null
  } = opts || {};

  let groups = pruneOldAudio(pruneOldImages(groupAtomicTurns(rawMessages)), 3);
  if (!groups.length) return [];

  // Вычисляем бюджет на историю сообщений (~68% от contextLength за вычетом системного промпта, схемы tools и резерва на ответ)
  const effectiveCtx = Math.max(2048, Number(contextLength) || 128000);
  const sysOverhead = estimateTextTokens("x".repeat(Math.max(0, Number(systemPromptChars) || 0)));
  const toolsOverhead = useTools
    ? (toolsOverheadTokens !== null && Number.isFinite(Number(toolsOverheadTokens)) && Number(toolsOverheadTokens) >= 0
        ? Number(toolsOverheadTokens)
        : 2800)
    : 0;
  const outputReserve = Math.min(12000, Math.max(768, Math.floor(effectiveCtx * 0.16)));
  const rawBudget = Math.floor(effectiveCtx * 0.68) - sysOverhead - toolsOverhead - outputReserve;
  const minBudget = effectiveCtx <= 4096 ? 1200 : (effectiveCtx <= 8192 ? 2400 : 4000);
  const targetBudget = Math.max(minBudget, Math.min(rawBudget, 180000));

  // Для малых окон (<= 16K, например локальные 4B-8B модели) сразу поджимаем слишком длинные ответы инструментов,
  // чтобы один длинный run_command / read_file не вытеснил системный промпт и задачу пользователя.
  const recentToolLimit = (maxRecentToolChars !== null && Number.isFinite(Number(maxRecentToolChars)) && Number(maxRecentToolChars) >= 0)
    ? Number(maxRecentToolChars)
    : (effectiveCtx <= 4096 ? 2400 : (effectiveCtx <= 8192 ? 4200 : (effectiveCtx <= 16384 ? 7000 : 0)));
  if (recentToolLimit > 0) {
    groups = groups.map((g) => {
      if (!g || (g.kind !== "tool_step" && g.kind !== "orphan_tool")) return g;
      let changed = false;
      const nextMsgs = g.messages.map((m) => {
        if (!m || m.role !== "tool") return m;
        const raw = String(m.content !== undefined ? m.content : (m.text || ""));
        if (raw.length <= recentToolLimit) return m;
        changed = true;
        return { ...m, content: compressOldToolContent(raw, recentToolLimit) };
      });
      return changed ? { ...g, messages: nextMsgs } : g;
    });
  }

  const totalTokens = (arr) => arr.reduce((sum, g) => sum + estimateGroupTokens(g), 0);

  // Находим индекс последнего реального запроса пользователя (якорь текущей задачи)
  let lastRealUserIdx = -1;
  for (let i = groups.length - 1; i >= 0; i--) {
    if (groups[i].isRealUser) {
      lastRealUserIdx = i;
      break;
    }
  }
  const anchorUserGroup = lastRealUserIdx >= 0 ? groups[lastRealUserIdx] : null;

  // Защищаем последние 6-8 полных шагов (для малых окон 4K-8K — до 4 шагов)
  const effectiveKeepRecent = effectiveCtx <= 8192 ? Math.min(keepRecentSteps, 4) : keepRecentSteps;
  const protectedFromIdx = Math.max(0, groups.length - Math.max(3, effectiveKeepRecent));

  // ФАЗА 1: Если превысили бюджет — мягко сжимаем старые tool_step (до ~1500 симв.) и длинные старые ответы ассистента
  if (totalTokens(groups) > targetBudget) {
    for (let i = 0; i < protectedFromIdx; i++) {
      if (i === lastRealUserIdx) continue;
      if (groups[i].kind === "tool_step") {
        groups[i] = compressOldToolStepGroup(groups[i], 1500);
      } else if (groups[i].kind === "assistant_text") {
        const m0 = groups[i].messages[0];
        if (m0 && m0.text && m0.text.length > 2200) {
          groups[i] = {
            ...groups[i],
            messages: [{ ...m0, text: m0.text.slice(0, 1800) + "\n... [ответ сокращён]" }]
          };
        }
      }
      if (totalTokens(groups) <= targetBudget) break;
    }
  }

  // ФАЗА 2A: Если всё ещё выше бюджета — удаляем целые старые группы ДО последнего реального запроса пользователя
  if (totalTokens(groups) > targetBudget && lastRealUserIdx > 0) {
    let dropCount = 0;
    while (dropCount < lastRealUserIdx && totalTokens(groups.slice(dropCount)) > targetBudget) {
      dropCount++;
    }
    if (dropCount > 0) {
      groups = groups.slice(dropCount);
      lastRealUserIdx -= dropCount;
    }
  }

  // ФАЗА 2B: Если даже внутри текущей задачи (после lastRealUserIdx) контекст всё ещё > бюджета:
  // сначала сильнее сжимаем старые шаги после lastRealUserIdx, затем вытесняем самые старые неделимые tool_step между якорем и последними 4 шагами
  if (totalTokens(groups) > targetBudget) {
    const minKeepTail = 4;
    const tailStart = Math.max(lastRealUserIdx + 1, groups.length - minKeepTail);
    for (let i = Math.max(0, lastRealUserIdx + 1); i < tailStart; i++) {
      if (groups[i].kind === "tool_step") {
        groups[i] = compressOldToolStepGroup(groups[i], 700);
      }
      if (totalTokens(groups) <= targetBudget) break;
    }
  }

  if (totalTokens(groups) > targetBudget && lastRealUserIdx >= 0) {
    const keepTail = 4;
    let omittedSteps = 0;
    while (groups.length > lastRealUserIdx + 1 + keepTail && totalTokens(groups) > targetBudget) {
      // Удаляем самый старый шаг СРАЗУ ПОСЛЕ lastRealUserIdx (целой неделимой группой!)
      groups.splice(lastRealUserIdx + 1, 1);
      omittedSteps++;
    }
    if (omittedSteps > 0) {
      // Отмечаем в тексте заметку о сжатых промежуточных шагах, не ломая очередность ролей:
      // добавляем её в конец текста якорного user-сообщения
      const anchorMsg = groups[lastRealUserIdx] && groups[lastRealUserIdx].messages[0];
      if (anchorMsg && anchorMsg.role === "user") {
        groups[lastRealUserIdx] = {
          ...groups[lastRealUserIdx],
          messages: [
            {
              ...anchorMsg,
              text: `${anchorMsg.text || ""}\n\n[Контекст: ${omittedSteps} ранних промежуточных шагов этой задачи сжато для укладки в окно модели; последние шаги сохранены полностью.]`.trim()
            }
          ]
        };
      }
    }
  }

  if (effectiveCtx <= 16384 && totalTokens(groups) > targetBudget) {
    for (let i = 0; i < groups.length - 1; i++) {
      if (groups[i].kind === "tool_step") {
        groups[i] = compressOldToolStepGroup(groups[i], 700);
      }
      if (totalTokens(groups) <= targetBudget) break;
    }
    if (totalTokens(groups) > targetBudget && groups.length > 0 && groups[groups.length - 1].kind === "tool_step") {
      groups[groups.length - 1] = compressOldToolStepGroup(groups[groups.length - 1], Math.max(1000, Math.floor(targetBudget * 1.3)));
    }
  }

  // Гарантия: история всегда начинается с role: "user" (Anthropic / Gemini safe)
  groups = ensureStartsWithUser(groups, anchorUserGroup);

  const flattened = [];
  for (const g of groups) {
    for (const m of g.messages) {
      flattened.push(m);
    }
  }
  return flattened;
}

module.exports = {
  estimateTextTokens,
  estimateMsgTokens,
  groupAtomicTurns,
  compressOldToolContent,
  compactCanonicalContext
};
