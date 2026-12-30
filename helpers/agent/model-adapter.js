// Адаптер канонической истории чата Vektor AI под любую целевую модель:
// - OpenAI Chat Completions (RouterAI, OpenRouter, custom OpenAI)
// - OpenAI Responses API (/v1/responses)
// - Google Gemini API (streamGenerateContent)
//
// Гарантии:
// 1. Безопасная смена модели прямо посреди чата (без HTTP 400).
// 2. Никаких висячих tool_call_id — незакрытые вызовы авто-закрываются синтетическим tool-ответом.
// 3. Скриншоты из tool-результатов в OpenAI-формате выносятся отдельным role:"user" сообщением сразу после блока role:"tool"
//    (а в Gemini — inline_data рядом с functionResponse), и безопасно убираются для моделей без vision.
// 4. reasoning_details / thoughtSignature прокидываются ТОЛЬКО при совпадении modelId с текущей моделью.

function normalizeToolArguments(rawArgs) {
  if (rawArgs && typeof rawArgs === "object" && !Array.isArray(rawArgs)) {
    let jsonStr = "{}";
    try { jsonStr = JSON.stringify(rawArgs); } catch (_) {}
    return { obj: rawArgs, jsonStr };
  }
  const s = String(rawArgs || "").trim();
  if (!s) return { obj: {}, jsonStr: "{}" };
  try {
    const parsed = JSON.parse(s);
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      return { obj: parsed, jsonStr: JSON.stringify(parsed) };
    }
  } catch (_) {}
  // Если аргументы были с битым JSON, сохраняем исходную строку (или обёртку), чтобы валидатор мог сообщить об ошибке
  return { obj: { _raw: s }, jsonStr: s };
}

function parseDataUrl(dataUrl) {
  const m = String(dataUrl || "").match(/^data:(image\/[a-zA-Z0-9.+-]+);base64,(.+)$/);
  if (!m) return null;
  return { mimeType: m[1], data: m[2] };
}

function extractMsgAudio(m) {
  if (!m || !m.inputAudio || typeof m.inputAudio !== "object") return null;
  const data = String(m.inputAudio.data || "").trim();
  if (!data || data.length < 64) return null;
  const fmt = String(m.inputAudio.format || "wav").toLowerCase().replace(/^\./, "");
  return {
    data,
    format: ["wav", "mp3", "ogg", "flac", "webm", "m4a"].includes(fmt) ? fmt : "wav",
    durationSec: Number(m.inputAudio.durationSec) || 0
  };
}

function isVoiceChipPlaceholderText(txt) {
  const s = String(txt || "").trim();
  return !s || /^🎙?\s*Голосовая реплика(?:\s*\([^)]*\))?$/i.test(s);
}

function audioFormatToMime(fmt) {
  const f = String(fmt || "wav").toLowerCase();
  if (f === "mp3") return "audio/mpeg";
  if (f === "ogg") return "audio/ogg";
  if (f === "flac") return "audio/flac";
  if (f === "webm") return "audio/webm";
  if (f === "m4a") return "audio/mp4";
  return "audio/wav";
}

function extractMsgImages(m) {
  const out = [];
  if (!m) return out;
  if (typeof m.imageDataUrl === "string" && m.imageDataUrl.startsWith("data:image/")) {
    out.push(m.imageDataUrl);
  }
  if (Array.isArray(m.images)) {
    for (const im of m.images) {
      if (typeof im === "string" && im.startsWith("data:image/") && !out.includes(im)) {
        out.push(im);
      }
    }
  }
  return out;
}

/**
 * Приводит каноническую историю к строго валидной последовательности:
 * - Каждому assistant.toolCalls[i].id соответствует ровно один role:"tool" ответ сразу после этого assistant.
 * - Висячие toolCalls (после Esc / закрытия ask_user_choices / сбоя) автоматически закрываются.
 * - Осиротевшие role:"tool" без предшествующего assistant.toolCalls сворачиваются в user-заметку.
 * - Если supportsTools=false (пользователь переключился на модель без поддержки tools посреди чата),
 *   старые assistant.toolCalls и role:"tool" аккуратно сериализуются в обычный текстовый контекст, чтобы избежать HTTP 400.
 */
function sanitizeCanonicalMessages(rawMessages = [], { supportsTools = true } = {}) {
  const src = Array.isArray(rawMessages) ? rawMessages.filter(Boolean) : [];
  if (!supportsTools) {
    const textOnly = [];
    for (const m of src) {
      const role = m.role === "assistant" || m.role === "model" ? "assistant" : (m.role === "tool" ? "tool" : "user");
      if (role === "assistant") {
        const parts = [];
        if (m.text) parts.push(String(m.text));
        if (Array.isArray(m.toolCalls) && m.toolCalls.length) {
          const summary = m.toolCalls.map((tc) => `${tc.name}(${String(tc.arguments || "").slice(0, 180)})`).join("; ");
          parts.push(`[Ранее вызваны инструменты: ${summary}]`);
        }
        const txt = parts.join("\n").trim();
        if (txt) textOnly.push({ role: "assistant", text: txt });
      } else if (role === "tool") {
        const body = String(m.content || m.text || "").slice(0, 1200);
        const imgs = extractMsgImages(m);
        textOnly.push({
          role: "user",
          text: `[Результат инструмента ${m.name || "tool"}]: ${body}`,
          images: imgs.length ? imgs : undefined
        });
      } else {
        const imgs = extractMsgImages(m);
        const audio = extractMsgAudio(m);
        textOnly.push({
          role: "user",
          text: String(m.text || ""),
          images: imgs.length ? imgs : undefined,
          inputAudio: audio || undefined
        });
      }
    }
    return textOnly;
  }

  const out = [];
  let i = 0;
  let synthSeq = 0;

  while (i < src.length) {
    const m = src[i];
    const role = m.role === "assistant" || m.role === "model" ? "assistant" : (m.role === "tool" ? "tool" : "user");

    if (role === "assistant") {
      const rawCalls = Array.isArray(m.toolCalls) ? m.toolCalls.filter((tc) => tc && tc.name) : [];
      if (rawCalls.length > 0) {
        const normCalls = rawCalls.map((tc) => ({
          id: String(tc.id || `call_auto_${++synthSeq}`),
          name: String(tc.name),
          arguments: typeof tc.arguments === "string"
            ? tc.arguments
            : normalizeToolArguments(tc.arguments).jsonStr,
          thoughtSignature: tc.thoughtSignature || undefined
        }));
        const expectedIds = new Set(normCalls.map((c) => c.id));
        const callById = new Map(normCalls.map((c) => [c.id, c]));

        out.push({
          role: "assistant",
          text: String(m.text || ""),
          toolCalls: normCalls,
          modelId: m.modelId || "",
          reasoningDetails: m.reasoningDetails || undefined
        });

        // Собираем все следующие подряд tool-ответы, относящиеся к этому assistant
        const matchedToolMsgs = new Map();
        const extraNonTool = [];
        let j = i + 1;
        while (j < src.length && src[j] && src[j].role === "tool") {
          const tm = src[j];
          const tid = String(tm.toolCallId || tm.tool_call_id || "");
          if (tid && expectedIds.has(tid) && !matchedToolMsgs.has(tid)) {
            matchedToolMsgs.set(tid, {
              role: "tool",
              toolCallId: tid,
              name: String(tm.name || (callById.get(tid) && callById.get(tid).name) || "tool"),
              content: String(tm.content !== undefined ? tm.content : (tm.text || "")),
              images: extractMsgImages(tm)
            });
          } else {
            // Осиротевший или дублирующийся tool-ответ
            extraNonTool.push(tm);
          }
          j++;
        }

        // Гарантируем порядок и наличие ответа на КАЖДЫЙ toolCallId
        for (const tc of normCalls) {
          if (matchedToolMsgs.has(tc.id)) {
            out.push(matchedToolMsgs.get(tc.id));
          } else {
            out.push({
              role: "tool",
              toolCallId: tc.id,
              name: tc.name,
              content: JSON.stringify({
                ok: false,
                interrupted: true,
                note: "Tool call was interrupted or dismissed before returning a result."
              }),
              images: []
            });
          }
        }

        // Если были лишние осиротевшие tool-сообщения — не теряем их контекст, переводим в user-заметку
        for (const ex of extraNonTool) {
          const txt = String(ex.content || ex.text || "").trim();
          if (txt) {
            out.push({
              role: "user",
              text: `[Дополнительный результат ${ex.name || "tool"}]: ${txt.slice(0, 1500)}`,
              images: extractMsgImages(ex)
            });
          }
        }
        i = j;
        continue;
      }

      out.push({
        role: "assistant",
        text: String(m.text || ""),
        modelId: m.modelId || "",
        reasoningDetails: m.reasoningDetails || undefined
      });
      i++;
      continue;
    }

    if (role === "tool") {
      // Осиротевшее tool-сообщение без assistant.toolCalls перед ним
      const txt = String(m.content !== undefined ? m.content : (m.text || "")).trim();
      const imgs = extractMsgImages(m);
      if (txt || imgs.length) {
        out.push({
          role: "user",
          text: `[Результат инструмента ${m.name || "tool"}]: ${txt.slice(0, 2000)}`,
          images: imgs
        });
      }
      i++;
      continue;
    }

    // role === "user"
    const imgs = extractMsgImages(m);
    const audio = extractMsgAudio(m);
    out.push({
      role: "user",
      text: String(m.text || ""),
      images: imgs,
      inputAudio: audio || undefined
    });
    i++;
  }

  return out;
}

function ensureScreenshotFlagInToolContent(contentStr, imgCount) {
  if (!imgCount) return String(contentStr || "");
  const s = String(contentStr || "").trim();
  if (!s) return JSON.stringify({ ok: true, has_screenshot: true, screenshot_count: imgCount });
  if (s.startsWith("{")) {
    try {
      const obj = JSON.parse(s);
      if (obj && typeof obj === "object" && !Array.isArray(obj)) {
        if (!obj.has_screenshot) obj.has_screenshot = true;
        if (imgCount > 1) obj.screenshot_count = imgCount;
        return JSON.stringify(obj);
      }
    } catch (_) {}
  }
  return s.includes("has_screenshot") ? s : `${s}\n(has_screenshot: true)`;
}

/**
 * Конвертация канонических сообщений в OpenAI Chat Completions (RouterAI / OpenRouter / custom OpenAI).
 * КРИТИЧНО: картинки из role:"tool" выносятся в отдельное role:"user" сообщение сразу после блока role:"tool",
 * чтобы ни один провайдер не падал с HTTP 400!
 */
function toOpenAIChatMessages(canonicalMessages = [], { systemPrompt = "", targetModelId = "", supportsVision = false, supportsAudioInput = false, supportsTools = true } = {}) {
  const clean = sanitizeCanonicalMessages(canonicalMessages, { supportsTools });
  const out = [];
  if (systemPrompt) {
    out.push({ role: "system", content: systemPrompt });
  }

  let i = 0;
  while (i < clean.length) {
    const m = clean[i];

    if (m.role === "assistant") {
      const sameModel = Boolean(targetModelId && m.modelId && m.modelId === targetModelId);
      const msg = {
        role: "assistant",
        content: m.text || (Array.isArray(m.toolCalls) && m.toolCalls.length ? null : "")
      };
      if (Array.isArray(m.toolCalls) && m.toolCalls.length) {
        msg.tool_calls = m.toolCalls.map((tc) => ({
          id: tc.id,
          type: "function",
          function: {
            name: tc.name,
            arguments: normalizeToolArguments(tc.arguments).jsonStr
          }
        }));
      }
      if (sameModel && m.reasoningDetails) {
        msg.reasoning_details = m.reasoningDetails;
      }
      out.push(msg);
      i++;
      continue;
    }

    if (m.role === "tool") {
      // Собираем подряд идущий блок tool-ответов (на один assistant turn)
      const deferredImages = [];
      while (i < clean.length && clean[i].role === "tool") {
        const tm = clean[i];
        const imgs = extractMsgImages(tm);
        const contentStr = ensureScreenshotFlagInToolContent(tm.content, imgs.length);
        out.push({
          role: "tool",
          tool_call_id: tm.toolCallId,
          content: contentStr
        });
        for (const im of imgs) deferredImages.push(im);
        i++;
      }
      if (deferredImages.length > 0) {
        if (supportsVision) {
          out.push({
            role: "user",
            content: [
              {
                type: "text",
                text: "Screenshot(s) captured by the tool call(s) above. Inspect carefully and continue."
              },
              ...deferredImages.map((url) => ({ type: "image_url", image_url: { url } }))
            ]
          });
        } else {
          out.push({
            role: "user",
            content: "[Screenshot(s) captured by the tool above; omitted because the currently selected model does not support vision input.]"
          });
        }
      }
      continue;
    }

    // role === "user"
    const imgs = extractMsgImages(m);
    const audio = extractMsgAudio(m);
    if ((imgs.length > 0 && supportsVision) || (audio && supportsAudioInput)) {
      const parts = [];
      const userTxt = String(m.text || "").trim();
      if (userTxt && (!audio || !isVoiceChipPlaceholderText(userTxt))) {
        parts.push({ type: "text", text: userTxt });
      } else if (!audio && imgs.length > 0) {
        parts.push({ type: "text", text: "Посмотри на изображение." });
      }
      if (audio && supportsAudioInput) {
        parts.push({ type: "input_audio", input_audio: { data: audio.data, format: audio.format } });
      }
      if (imgs.length > 0 && supportsVision) {
        for (const url of imgs) parts.push({ type: "image_url", image_url: { url } });
      } else if (imgs.length > 0) {
        parts.push({ type: "text", text: "[Изображение скрыто: текущая выбранная модель не поддерживает vision]" });
      }
      out.push({ role: "user", content: parts });
    } else if (audio) {
      // Безопасная деградация: при смене на текстовую модель посреди чата не отправляем input_audio (избегаем HTTP 400)
      const durLabel = audio.durationSec > 0 ? ` (${audio.durationSec.toFixed(1)}с)` : "";
      const fallbackTxt = !isVoiceChipPlaceholderText(m.text)
        ? String(m.text)
        : `[Голосовая реплика пользователя${durLabel} из предыдущего аудио-диалога]`;
      const imgNote = imgs.length > 0 ? "\n[Изображение скрыто: текущая выбранная модель не поддерживает vision]" : "";
      out.push({ role: "user", content: `${fallbackTxt}${imgNote}`.trim() });
    } else if (imgs.length > 0) {
      out.push({
        role: "user",
        content: `${m.text || ""}\n[Изображение скрыто: текущая выбранная модель не поддерживает vision]`.trim()
      });
    } else {
      out.push({
        role: "user",
        content: m.text || ""
      });
    }
    i++;
  }

  return out;
}

/**
 * Конвертация канонических сообщений в OpenAI Responses API (/v1/responses).
 */
function toOpenAIResponsesInput(canonicalMessages = [], { systemPrompt = "", supportsVision = false, supportsTools = true } = {}) {
  const clean = sanitizeCanonicalMessages(canonicalMessages, { supportsTools });
  const input = [];

  let i = 0;
  while (i < clean.length) {
    const m = clean[i];
    if (m.role === "assistant") {
      if (m.text) {
        input.push({
          role: "assistant",
          content: [{ type: "output_text", text: m.text }]
        });
      }
      if (Array.isArray(m.toolCalls) && m.toolCalls.length) {
        for (const tc of m.toolCalls) {
          input.push({
            type: "function_call",
            call_id: tc.id,
            name: tc.name,
            arguments: normalizeToolArguments(tc.arguments).jsonStr
          });
        }
      }
      i++;
      continue;
    }

    if (m.role === "tool") {
      const deferredImages = [];
      while (i < clean.length && clean[i].role === "tool") {
        const tm = clean[i];
        const imgs = extractMsgImages(tm);
        input.push({
          type: "function_call_output",
          call_id: tm.toolCallId,
          output: ensureScreenshotFlagInToolContent(tm.content, imgs.length)
        });
        for (const im of imgs) deferredImages.push(im);
        i++;
      }
      if (deferredImages.length > 0 && supportsVision) {
        input.push({
          role: "user",
          content: [
            { type: "input_text", text: "Screenshot(s) captured by the tool call(s) above." },
            ...deferredImages.map((url) => ({ type: "input_image", image_url: url }))
          ]
        });
      }
      continue;
    }

    const imgs = extractMsgImages(m);
    const audio = extractMsgAudio(m);
    const parts = [];
    if (m.text && (!audio || !isVoiceChipPlaceholderText(m.text))) {
      parts.push({ type: "input_text", text: m.text });
    } else if (audio) {
      const durLabel = audio.durationSec > 0 ? ` (${audio.durationSec.toFixed(1)}с)` : "";
      parts.push({ type: "input_text", text: `[Голосовая реплика пользователя${durLabel}]` });
    }
    if (imgs.length && supportsVision) {
      for (const url of imgs) parts.push({ type: "input_image", image_url: url });
    } else if (imgs.length && !m.text) {
      parts.push({ type: "input_text", text: "[Изображение скрыто: модель не поддерживает vision]" });
    }
    if (!parts.length) parts.push({ type: "input_text", text: "" });
    input.push({ role: "user", content: parts });
    i++;
  }

  return {
    instructions: systemPrompt || undefined,
    input
  };
}

/**
 * Конвертация канонических сообщений в Google Gemini API (streamGenerateContent).
 * - assistant.toolCalls -> model parts с functionCall (+ thoughtSignature только для той же модели).
 * - подряд идущие tool -> один user turn с functionResponse parts + inline_data для скриншотов.
 * - Подряд идущие одинаковые роли сливаются, чтобы Gemini никогда не возвращал HTTP 400.
 */
function toGeminiContents(canonicalMessages = [], { targetModelId = "", supportsVision = true, supportsAudioInput = true, supportsTools = true } = {}) {
  const clean = sanitizeCanonicalMessages(canonicalMessages, { supportsTools });
  const rawContents = [];

  let i = 0;
  while (i < clean.length) {
    const m = clean[i];
    if (m.role === "assistant") {
      const sameModel = Boolean(targetModelId && m.modelId && m.modelId === targetModelId);
      const parts = [];
      if (m.text) parts.push({ text: m.text });
      if (Array.isArray(m.toolCalls) && m.toolCalls.length) {
        for (const tc of m.toolCalls) {
          const { obj } = normalizeToolArguments(tc.arguments);
          const fcPart = {
            functionCall: {
              name: tc.name,
              args: obj
            }
          };
          if (sameModel && tc.thoughtSignature) {
            fcPart.thoughtSignature = tc.thoughtSignature;
          }
          parts.push(fcPart);
        }
      }
      if (parts.length) rawContents.push({ role: "model", parts });
      i++;
      continue;
    }

    if (m.role === "tool") {
      const parts = [];
      while (i < clean.length && clean[i].role === "tool") {
        const tm = clean[i];
        const imgs = extractMsgImages(tm);
        let respObj;
        try {
          const parsed = JSON.parse(String(tm.content || ""));
          respObj = (parsed && typeof parsed === "object" && !Array.isArray(parsed))
            ? parsed
            : { result: parsed };
        } catch (_) {
          respObj = { result: String(tm.content || "") };
        }
        if (imgs.length && !respObj.has_screenshot) respObj.has_screenshot = true;
        parts.push({
          functionResponse: {
            name: tm.name || "tool",
            response: respObj
          }
        });
        if (imgs.length && supportsVision) {
          for (const url of imgs) {
            const p = parseDataUrl(url);
            if (p) parts.push({ inline_data: { mime_type: p.mimeType, data: p.data } });
          }
        }
        i++;
      }
      if (parts.length) rawContents.push({ role: "user", parts });
      continue;
    }

    const parts = [];
    const audio = extractMsgAudio(m);
    if (m.text && (!audio || !isVoiceChipPlaceholderText(m.text))) {
      parts.push({ text: m.text });
    }
    if (audio && supportsAudioInput) {
      parts.push({ inline_data: { mime_type: audioFormatToMime(audio.format), data: audio.data } });
    } else if (audio && !parts.length) {
      const durLabel = audio.durationSec > 0 ? ` (${audio.durationSec.toFixed(1)}с)` : "";
      parts.push({ text: `[Голосовая реплика пользователя${durLabel}]` });
    }
    const imgs = extractMsgImages(m);
    if (imgs.length && supportsVision) {
      for (const url of imgs) {
        const p = parseDataUrl(url);
        if (p) parts.push({ inline_data: { mime_type: p.mimeType, data: p.data } });
      }
    } else if (imgs.length && !m.text && !audio) {
      parts.push({ text: "[Изображение скрыто: модель не поддерживает vision]" });
    }
    if (!parts.length) parts.push({ text: " " });
    rawContents.push({ role: "user", parts });
    i++;
  }

  // Сливаем подряд идущие turns с одной и той же ролью (строгое требование Gemini API)
  const merged = [];
  for (const turn of rawContents) {
    if (merged.length > 0 && merged[merged.length - 1].role === turn.role) {
      merged[merged.length - 1].parts.push(...turn.parts);
    } else {
      merged.push({ role: turn.role, parts: [...turn.parts] });
    }
  }
  return merged;
}

function mergeReasoningDetailDelta(accMap, rd) {
  if (!rd || typeof rd !== "object") return;
  const idx = typeof rd.index === "number" ? rd.index : 0;
  const type = String(rd.type || "reasoning.text");
  const key = `${idx}:${type}`;
  let entry = accMap.get(key);
  if (!entry) {
    entry = { type, index: idx };
    if (rd.id) entry.id = String(rd.id);
    if (rd.format) entry.format = String(rd.format);
    if (typeof rd.text === "string") entry.text = rd.text;
    if (typeof rd.summary === "string") entry.summary = rd.summary;
    if (typeof rd.data === "string") entry.data = rd.data;
    if (typeof rd.signature === "string") entry.signature = rd.signature;
    accMap.set(key, entry);
    return;
  }
  if (rd.id && !entry.id) entry.id = String(rd.id);
  if (rd.format && !entry.format) entry.format = String(rd.format);
  if (typeof rd.text === "string") entry.text = (entry.text || "") + rd.text;
  if (typeof rd.summary === "string") entry.summary = (entry.summary || "") + rd.summary;
  if (typeof rd.data === "string") {
    // Для reasoning.encrypted data обычно приходит целым блоком или чанками
    entry.data = (entry.data || "") + rd.data;
  }
  if (typeof rd.signature === "string" && rd.signature) {
    entry.signature = rd.signature;
  }
}

function finalizeReasoningDetails(accMap) {
  if (!accMap || accMap.size === 0) return undefined;
  const arr = Array.from(accMap.values())
    .sort((a, b) => (a.index || 0) - (b.index || 0))
    .map((item) => {
      const clean = { type: item.type };
      if (item.id) clean.id = item.id;
      if (item.format) clean.format = item.format;
      if (typeof item.text === "string" && item.text) clean.text = item.text;
      if (typeof item.summary === "string" && item.summary) clean.summary = item.summary;
      if (typeof item.data === "string" && item.data) clean.data = item.data;
      if (typeof item.signature === "string" && item.signature) clean.signature = item.signature;
      if (typeof item.index === "number") clean.index = item.index;
      return clean;
    })
    .filter((x) => x.text || x.summary || x.data);
  return arr.length ? arr : undefined;
}

/**
 * Безопасный параметр минимального рассуждения для живого диалога (чтобы thinking-модели не молчали по 3-4 сек).
 * Возвращает объект reasoning или null (для моделей без поддержки этого параметра).
 */
function buildCompanionReasoningParam({ modelId = "", supportsReasoning = false, supportsReasoningParam = false, isLiveAudio = false } = {}) {
  if (isLiveAudio || !supportsReasoning) return null;
  const low = String(modelId || "").toLowerCase();
  if (/gpt-audio|whisper|transcribe/i.test(low)) return null;
  if (/deepseek|qwen|\br1\b|thinking|qwq/i.test(low)) {
    return { enabled: false };
  }
  if (supportsReasoningParam) {
    if (/gemini|claude|openai\/o|openai\/gpt/i.test(low)) {
      return { effort: "low" };
    }
    return { enabled: false };
  }
  return null;
}

/**
 * Детектор зацикливания в потоке мыслей (reasoning) без ложных срабатываний на длинном осмысленном коде/плане.
 * Срабатывает только при длине >= 6000 символов, если:
 *  1) нормализованный по пробелам хвост длиной 60–100 символов повторяется >= 3 раза в последних 4000 символах, ИЛИ
 *  2) доля повторяющихся предложений/строк (длиной >= 25 символов) в последних 4000 символах >= 55% при числе фрагментов >= 8.
 */
function detectReasoningLoop(reasoningText) {
  if (typeof reasoningText !== "string" || reasoningText.length < 6000) return false;
  const tailSlice = reasoningText.slice(-4000);

  // Правило 1: повторяющееся окно хвоста (60–100 символов) >= 3 раза в последних 4000 символах
  const normTail = tailSlice.replace(/\s+/g, " ").trim();
  const countRepeatedWindow = (haystack, needle) => {
    if (!needle || needle.length < 60 || needle.length > 100) return 0;
    // Исключаем пустые/декоративные разделители (=== / --- / пробелы)
    const alnumCount = (needle.match(/[a-zа-яё0-9]/gi) || []).length;
    if (alnumCount < 12) return 0;
    const step = Math.max(30, Math.floor(needle.length * 0.55));
    let count = 0;
    let firstIdx = -1;
    let lastIdx = -1;
    let pos = 0;
    while (pos <= haystack.length - needle.length) {
      const idx = haystack.indexOf(needle, pos);
      if (idx < 0) break;
      if (firstIdx < 0) firstIdx = idx;
      lastIdx = idx;
      count++;
      if (count >= 3 && (lastIdx - firstIdx) >= needle.length) return count;
      pos = idx + step;
    }
    return count >= 3 && (lastIdx - firstIdx) >= needle.length ? count : 0;
  };

  if (normTail.length >= 220) {
    const winSizes = [80, 64];
    for (const wLen of winSizes) {
      const winEnd = normTail.slice(-wLen);
      if (countRepeatedWindow(normTail, winEnd) >= 3) return true;
      if (normTail.length >= wLen + 100) {
        const winPrev = normTail.slice(-(wLen + 60), -60);
        if (countRepeatedWindow(normTail, winPrev) >= 3) return true;
      }
    }
  }

  // Правило 2: доля повторяющихся предложений/строк (длиной >= 25) >= 55% при числе фрагментов >= 8
  // Проверяем и полный 4000-символьный хвост (длинные циклы), и свежий хвост 1600/1000 символов (чтобы ловить цикл сразу после старта)
  const hasHighDuplicateRatio = (slice) => {
    const rawFrags = slice.split(/\r?\n+|(?<=[.!?…])\s+/);
    const frags = [];
    for (const rf of rawFrags) {
      const clean = rf.replace(/\s+/g, " ").trim().toLowerCase();
      if (clean.length < 25) continue;
      if ((clean.match(/[a-zа-яё0-9]/gi) || []).length < 8) continue;
      frags.push(clean);
    }
    if (frags.length < 8) return false;
    const unique = new Set(frags);
    return ((frags.length - unique.size) / frags.length) >= 0.55;
  };
  if (
    hasHighDuplicateRatio(tailSlice) ||
    hasHighDuplicateRatio(tailSlice.slice(-1600)) ||
    hasHighDuplicateRatio(tailSlice.slice(-1000))
  ) {
    return true;
  }

  return false;
}

function toOllamaChatMessages(canonicalMessages = [], { systemPrompt = "", supportsVision = false, supportsTools = true } = {}) {
  const clean = sanitizeCanonicalMessages(canonicalMessages, { supportsTools });
  const out = [];
  if (systemPrompt) {
    out.push({ role: "system", content: systemPrompt });
  }

  let i = 0;
  while (i < clean.length) {
    const m = clean[i];

    if (m.role === "assistant") {
      const msg = {
        role: "assistant",
        content: m.text || ""
      };
      if (supportsTools && Array.isArray(m.toolCalls) && m.toolCalls.length) {
        msg.tool_calls = m.toolCalls.map((tc) => ({
          function: {
            name: tc.name,
            arguments: normalizeToolArguments(tc.arguments).obj
          }
        }));
      }
      out.push(msg);
      i++;
      continue;
    }

    if (m.role === "tool") {
      const deferredImages = [];
      while (i < clean.length && clean[i].role === "tool") {
        const tm = clean[i];
        const imgs = extractMsgImages(tm);
        const contentStr = ensureScreenshotFlagInToolContent(tm.content, imgs.length);
        const toolMsg = {
          role: "tool",
          content: contentStr
        };
        if (tm.name) toolMsg.tool_name = tm.name;
        out.push(toolMsg);
        for (const im of imgs) {
          const b64 = String(im || "").replace(/^data:[^;]+;base64,/, "");
          if (b64) deferredImages.push(b64);
        }
        i++;
      }
      if (deferredImages.length > 0) {
        if (supportsVision) {
          out.push({
            role: "user",
            content: "Screenshot(s) captured by the tool call(s) above. Inspect carefully and continue.",
            images: deferredImages
          });
        } else {
          out.push({
            role: "user",
            content: "[Screenshot(s) captured by the tool above; omitted because the currently selected model does not support vision input.]"
          });
        }
      }
      continue;
    }

    // role === "user"
    const imgs = extractMsgImages(m);
    const userMsg = {
      role: "user",
      content: m.text || ""
    };
    if (supportsVision && imgs.length > 0) {
      const b64s = imgs.map((u) => String(u || "").replace(/^data:[^;]+;base64,/, "")).filter(Boolean);
      if (b64s.length) userMsg.images = b64s;
    }
    out.push(userMsg);
    i++;
  }

  return out;
}

module.exports = {
  normalizeToolArguments,
  extractMsgImages,
  extractMsgAudio,
  sanitizeCanonicalMessages,
  toOpenAIChatMessages,
  toOllamaChatMessages,
  toOpenAIResponsesInput,
  toGeminiContents,
  buildCompanionReasoningParam,
  mergeReasoningDetailDelta,
  finalizeReasoningDetails,
  detectReasoningLoop
};
