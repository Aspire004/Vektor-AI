"use strict";

// helpers/models-catalog.js — Каталог моделей RouterAI и Google Gemini, классификация цен,
// определение модальностей и проверка доступности моделей.

const { inferOllamaCapabilitiesFallback } = require("./ollama-manager.js");

function createModelsCatalog(ctx) {
  const {
    DEFAULT_DEEPSEEK_KEY,
    DEFAULT_DEEPSEEK_MODEL,
    DEFAULT_GEMINI_MODEL,
    getAppConfig,
    saveConfig,
    broadcastToAllWindows,
    getCachedOllamaModelInfo = () => null,
    getResolvedOllamaNumCtx = () => 8192
  } = ctx;

  function mapCustomProvidersForUi() {
    return (getAppConfig().customProviders || []).map((c) => {
      const isOll = /127\.0\.0\.1:11434|localhost:11434/i.test(String((c && c.apiUrl) || ""));
      if (!isOll) return { id: c.id, name: c.name, model: c.model, apiUrl: c.apiUrl };
      const olInfo = typeof getCachedOllamaModelInfo === "function" ? getCachedOllamaModelInfo(c.model) : null;
      const fb = inferOllamaCapabilitiesFallback(c.model);
      const ctxLen = (typeof getResolvedOllamaNumCtx === "function" ? getResolvedOllamaNumCtx(c.model) : 0) || (olInfo && olInfo.contextLength) || 8192;
      const supportsTools = olInfo ? Boolean(olInfo.supportsToolsNative) : fb.supportsToolsNative;
      const paramsB = (olInfo && olInfo.paramsB) || fb.paramsB || 0;
      const supportsPro = false;
      return {
        id: c.id,
        name: c.name,
        model: c.model,
        apiUrl: c.apiUrl,
        isLocalOllama: true,
        supportsTools,
        supportsPro,
        paramsB,
        supportsVision: olInfo ? Boolean(olInfo.supportsVision) : fb.supportsVision,
        supportsThinking: olInfo ? Boolean(olInfo.supportsThinking) : fb.supportsThinking,
        sizeGb: olInfo && Number(olInfo.sizeGb) > 0 ? Number(olInfo.sizeGb) : 0,
        contextLength: ctxLen
      };
    });
  }

  const routerModelsCache = { items: [], updatedAt: 0 };

  function classifyModelPriceRub(avgRub) {
    if (avgRub <= 0.12) return { tier: "cheap", tierLabel: "Дешёво" };
    if (avgRub <= 0.50) return { tier: "medium", tierLabel: "Средняя цена" };
    if (avgRub <= 1.60) return { tier: "expensive", tierLabel: "Дорого" };
    return { tier: "very_expensive", tierLabel: "Очень дорого" };
  }

  function formatGoogleApiError(rawMsg, modelId = "", status = 0) {
    const s = String(rawMsg || "").trim();
    const m = modelId ? `«${modelId}»` : "выбранная модель";
    if (/location is not supported/i.test(s)) {
      return "🌍 Google API заблокирован для вашего региона — включите VPN и повторите запрос.";
    }
    if (/api key not valid|invalid api key|unauthenticated/i.test(s) || status === 401) {
      return "🔑 Ключ Google API недействителен — проверьте его в «Управление API».";
    }
    if (/free_tier.*limit:\s*0|limit:\s*0.*free_tier|free tier.*limit:\s*0|limit:\s*0.*free tier/i.test(s)) {
      return `💳 Модель ${m} недоступна на бесплатном тарифе Google API (требуется платный биллинг). Откройте «Управление API → 🧪 Проверить модели», чтобы выбрать бесплатные.`;
    }
    if (/quota exceeded|rate limit|resource_exhausted/i.test(s) || status === 429) {
      const retryM = s.match(/retry in\s+([0-9hms.\s]+)/i);
      const waitTxt = retryM ? ` Повторите через ${retryM[1].trim()}.` : "";
      return `⏳ Превышен временный лимит запросов Google API для ${m}.${waitTxt}`;
    }
    if (/billing|payment required/i.test(s)) {
      return `💳 Для модели ${m} требуется подключённый платный биллинг в Google AI Studio.`;
    }
    if (/not found|is not supported for generateContent/i.test(s) || status === 404) {
      return `🚫 Модель ${m} недоступна или снята с поддержки Google API.`;
    }
    return s.length > 260 ? `${s.slice(0, 260)}…` : (s || `Ошибка Google API (${status || "?"})`);
  }

  function inferModelModalities(id, arch = null, description = "") {
    const mods = new Set();
    if (arch && typeof arch === "object") {
      const inp = Array.isArray(arch.input_modalities) ? arch.input_modalities : [];
      const out = Array.isArray(arch.output_modalities) ? arch.output_modalities : [];
      const all = [...inp, ...out].map((x) => String(x || "").toLowerCase());
      if (all.includes("text")) mods.add("text");
      if (all.includes("image")) mods.add("image");
      if (all.includes("audio") || all.includes("speech")) mods.add("audio");
      if (all.includes("video")) mods.add("video");
      const modStr = String(arch.modality || "").toLowerCase();
      if (modStr.includes("text")) mods.add("text");
      if (modStr.includes("image")) mods.add("image");
      if (modStr.includes("audio") || modStr.includes("speech")) mods.add("audio");
      if (modStr.includes("video")) mods.add("video");
    }
    const s = `${String(id || "")} ${String(description || "")}`.toLowerCase();
    const idLow = String(id || "").toLowerCase();
    if (!mods.size) {
      mods.add("text");
      if (/transcribe|audio|speech|whisper/i.test(idLow)) {
        mods.add("audio");
      } else if (/^gemini-(1\.5|2\.|3\.|4\.|5\.|exp|flash|pro)/i.test(idLow)) {
        mods.add("image");
        mods.add("audio");
        mods.add("video");
      } else if (/^gemma-3-(4b|12b|27b)/i.test(idLow) || /vision|\bvl\b|multimodal/i.test(idLow)) {
        mods.add("image");
      }
      if (/\bimage(s)?\b|\bvision\b|\bphoto/i.test(s)) mods.add("image");
      if (/\baudio\b|\bspeech\b|\btranscrib/i.test(s)) mods.add("audio");
      if (/\bvideo(s)?\b/i.test(s)) mods.add("video");
    }
    if (!mods.size) mods.add("text");
    return ["text", "image", "audio", "video"].filter((k) => mods.has(k));
  }

  function getEnabledGoogleModelsForUi() {
    const hasKey = Boolean((getAppConfig().geminiApiKey || "").trim());
    if (!hasKey) return [];
    const avail = Array.isArray(getAppConfig().googleAvailableModels) ? getAppConfig().googleAvailableModels : [];
    if (!avail.length) return [];
    const statuses = (getAppConfig().googleModelStatuses && typeof getAppConfig().googleModelStatuses === "object") ? getAppConfig().googleModelStatuses : {};
    const enabledList = Array.isArray(getAppConfig().googleEnabledModels) ? getAppConfig().googleEnabledModels : [];
    let chosen = avail;
    if (getAppConfig().googleModelsConfigured) {
      const set = new Set(enabledList);
      chosen = avail.filter((m) => set.has(m.id));
    } else if (enabledList.length) {
      const set = new Set(enabledList);
      chosen = avail.filter((m) => set.has(m.id));
    }
    return chosen.map((m) => {
      const st = statuses[m.id] || null;
      const accessStatus = st ? st.status : "unknown";
      const tierLabel = accessStatus === "free"
        ? "🟢 Бесплатно (Google)"
        : accessStatus === "paid"
          ? "💳 Платно (Google)"
          : accessStatus === "unavailable"
            ? "🚫 Недоступна"
            : "Свой ключ Google";
      const modalities = (Array.isArray(m.modalities) && m.modalities.length)
        ? m.modalities
        : inferModelModalities(m.id, null, m.description || "");
      return {
        id: m.id,
        rawId: m.id,
        name: `${m.name || m.id} (Google API)`,
        label: m.name || m.id,
        provider: "google-direct",
        avgRub: 0,
        tier: "google",
        tierLabel,
        accessStatus,
        accessNote: st ? (st.note || "") : "",
        modalities,
        supportsTools: !/gemma/i.test(String(m.id || "")),
        supportsVision: modalities.includes("image"),
        supportsReasoning: /thinking|2\.5|3\.|4\./i.test(String(m.id || "")),
        contextLength: Number(m.contextLength) || 0,
        isDefault: false
      };
    });
  }

  let googleProbeRunning = false;
  async function probeGoogleModelsAccess() {
    const apiKey = (getAppConfig().geminiApiKey || "").trim();
    if (!apiKey) return { ok: false, error: "Сначала добавьте API-ключ Google AI Studio." };
    if (googleProbeRunning) return { ok: false, error: "Проверка моделей уже выполняется..." };

    let avail = Array.isArray(getAppConfig().googleAvailableModels) ? getAppConfig().googleAvailableModels : [];
    if (!avail.length) {
      const fetched = await fetchGoogleAvailableModels(apiKey);
      if (!fetched || !fetched.ok) return fetched;
      avail = fetched.availableModels || [];
    }
    if (!avail.length) return { ok: false, error: "Список моделей Google пуст." };

    googleProbeRunning = true;
    const statuses = { ...((getAppConfig().googleModelStatuses && typeof getAppConfig().googleModelStatuses === "object") ? getAppConfig().googleModelStatuses : {}) };
    let doneCount = 0;
    let abortedError = "";
    const total = avail.length;

    const emitProgress = (currentId) => {
      broadcastToAllWindows("google-models-probe-progress", {
        done: doneCount,
        total,
        currentId,
        statuses
      });
    };

    const probeOne = async (model) => {
      if (abortedError) return;
      const mid = model.id;
      try {
        const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(mid)}:generateContent`;
        const ctrl = new AbortController();
        const timer = setTimeout(() => ctrl.abort(), 9000);
        const resp = await fetch(url, {
          method: "POST",
          signal: ctrl.signal,
          headers: { "Content-Type": "application/json", "X-goog-api-key": apiKey },
          body: JSON.stringify({
            contents: [{ role: "user", parts: [{ text: "." }] }],
            generationConfig: { maxOutputTokens: 1 }
          })
        });
        clearTimeout(timer);

        const nowIso = new Date().toISOString();
        if (resp.ok) {
          statuses[mid] = { status: "free", note: "Работает бесплатно по вашему ключу", checkedAt: nowIso };
        } else {
          const errJson = await resp.json().catch(() => null);
          const msg = (errJson && errJson.error && errJson.error.message) || `HTTP ${resp.status}`;
          if (/location is not supported/i.test(msg)) {
            abortedError = "Google ограничил доступ из вашего региона — включите VPN и повторите проверку.";
            return;
          }
          if (/api key not valid|invalid api key|unauthenticated/i.test(msg) || resp.status === 401) {
            abortedError = "Ключ Google API недействителен — проверьте ключ в Google AI Studio.";
            return;
          }
          if (resp.status === 429) {
            if (/free_tier.*limit:\s*0|limit:\s*0.*free_tier|free tier.*limit:\s*0|limit:\s*0.*free tier/i.test(msg)) {
              statuses[mid] = { status: "paid", note: "Только платный тариф (limit: 0 на Free Tier)", checkedAt: nowIso };
            } else {
              statuses[mid] = { status: "free", note: "Бесплатная (сейчас временный лимит запросов)", checkedAt: nowIso };
            }
          } else if (/billing|paid|payment/i.test(msg)) {
            statuses[mid] = { status: "paid", note: "Требуется платный биллинг Google", checkedAt: nowIso };
          } else {
            statuses[mid] = { status: "unavailable", note: msg.slice(0, 140), checkedAt: nowIso };
          }
        }
      } catch (err) {
        statuses[mid] = {
          status: "unavailable",
          note: (err && err.name === "AbortError") ? "Таймаут ответа" : ((err && err.message) || "Ошибка сети"),
          checkedAt: new Date().toISOString()
        };
      } finally {
        doneCount++;
        emitProgress(mid);
      }
    };

    try {
      const queue = [...avail];
      const workers = Array.from({ length: Math.min(4, queue.length) }, async () => {
        while (queue.length && !abortedError) {
          const next = queue.shift();
          if (next) await probeOne(next);
        }
      });
      await Promise.all(workers);

      if (abortedError) {
        return { ok: false, error: abortedError };
      }

      getAppConfig().googleModelStatuses = statuses;
      // Если пользователь ещё вручную не фиксировал выбор — автоматически оставляем включёнными только бесплатные/рабочие модели!
      if (!getAppConfig().googleModelsConfigured) {
        const freeIds = avail.filter((m) => statuses[m.id] && statuses[m.id].status === "free").map((m) => m.id);
        if (freeIds.length) {
          getAppConfig().googleEnabledModels = freeIds;
        }
      }
      saveConfig();

      const freeCount = avail.filter((m) => statuses[m.id] && statuses[m.id].status === "free").length;
      const paidCount = avail.filter((m) => statuses[m.id] && statuses[m.id].status === "paid").length;
      const unavailCount = avail.filter((m) => statuses[m.id] && statuses[m.id].status === "unavailable").length;
      return { ok: true, total, freeCount, paidCount, unavailCount, statuses };
    } finally {
      googleProbeRunning = false;
    }
  }

  async function fetchGoogleAvailableModels(keyOverride = "") {
    const apiKey = String(keyOverride || getAppConfig().geminiApiKey || "").trim();
    if (!apiKey) {
      return { ok: false, error: "Сначала введите API-ключ Google AI Studio." };
    }
    try {
      const allRaw = [];
      let pageToken = "";
      for (let page = 0; page < 5; page++) {
        const qs = new URLSearchParams({ pageSize: "200" });
        if (pageToken) qs.set("pageToken", pageToken);
        const url = `https://generativelanguage.googleapis.com/v1beta/models?${qs.toString()}`;
        const ctrl = new AbortController();
        const timer = setTimeout(() => ctrl.abort(), 14000);
        const resp = await fetch(url, {
          headers: { "X-goog-api-key": apiKey },
          signal: ctrl.signal
        });
        clearTimeout(timer);
        if (!resp.ok) {
          const errJson = await resp.json().catch(() => null);
          const rawMsg = (errJson && errJson.error && errJson.error.message) || `HTTP ${resp.status}`;
          if (/location is not supported/i.test(rawMsg)) {
            return { ok: false, error: "Google ограничил доступ из вашего региона — включите VPN и нажмите «Обновить модели» ещё раз." };
          }
          if (/api key not valid|invalid api key|unauthenticated|permission/i.test(rawMsg) || resp.status === 401 || resp.status === 403) {
            return { ok: false, error: `Ключ Google API отклонён: ${rawMsg}` };
          }
          return { ok: false, error: rawMsg };
        }
        const json = await resp.json();
        if (Array.isArray(json && json.models)) allRaw.push(...json.models);
        pageToken = (json && json.nextPageToken) || "";
        if (!pageToken) break;
      }

      const parsed = [];
      const seen = new Set();
      for (const m of allRaw) {
        if (!m || !m.name) continue;
        const methods = Array.isArray(m.supportedGenerationMethods) ? m.supportedGenerationMethods : [];
        if (methods.length && !methods.includes("generateContent")) continue;
        const id = String(m.name).replace(/^models\//i, "").trim();
        if (!id || seen.has(id)) continue;
        if (/embedding|aqa|imagen|veo|tts\b|whisper|robotics|bisociat|attribution|learnlm-audio/i.test(id)) continue;
        seen.add(id);
        parsed.push({
          id,
          name: String(m.displayName || id).trim(),
          description: String(m.description || "").trim().slice(0, 180),
          modalities: inferModelModalities(id, null, m.description || ""),
          contextLength: Number(m.inputTokenLimit) || 0,
          outputLimit: Number(m.outputTokenLimit) || 0
        });
      }

      const scoreModel = (id) => {
        const s = id.toLowerCase();
        let sc = 0;
        if (s.startsWith("gemini-")) sc += 1000;
        else if (s.startsWith("gemma-")) sc += 400;
        const vm = s.match(/(\d+)(?:\.(\d+))?/);
        if (vm) sc += Number(vm[1]) * 100 + Number(vm[2] || 0) * 10;
        if (s.includes("flash-lite")) sc += 28;
        else if (s.includes("flash")) sc += 30;
        else if (s.includes("pro")) sc += 25;
        if (s.includes("latest")) sc += 5;
        if (s.includes("exp") || s.includes("preview") || /-\d{3,4}$/.test(s)) sc -= 6;
        return sc;
      };
      parsed.sort((a, b) => scoreModel(b.id) - scoreModel(a.id) || a.id.localeCompare(b.id));

      getAppConfig().googleAvailableModels = parsed;
      getAppConfig().googleModelsUpdatedAt = new Date().toISOString();

      const availSet = new Set(parsed.map((m) => m.id));
      if (getAppConfig().googleModelsConfigured) {
        getAppConfig().googleEnabledModels = (getAppConfig().googleEnabledModels || []).filter((id) => availSet.has(id));
      } else {
        // Первый импорт: автоматически включаем актуальные модели Gemini (до 8 лучших), чтобы сразу работали в каталоге и F8
        const geminiOnly = parsed.filter((m) => /^gemini-/i.test(m.id));
        const initial = (geminiOnly.length ? geminiOnly : parsed).slice(0, 8).map((m) => m.id);
        getAppConfig().googleEnabledModels = initial;
      }
      saveConfig();
      return {
        ok: true,
        count: parsed.length,
        availableModels: parsed,
        enabledModels: getAppConfig().googleEnabledModels,
        updatedAt: getAppConfig().googleModelsUpdatedAt
      };
    } catch (err) {
      const msg = (err && err.name === "AbortError")
        ? "Таймаут подключения к Google API (проверьте интернет или VPN)."
        : ((err && err.message) || "Ошибка подключения к Google API.");
      return { ok: false, error: msg };
    }
  }

  async function fetchRouterModelsCatalog(force = false) {
    const TTL = 10 * 60 * 1000;
    if (!force && routerModelsCache.items.length > 0 && Date.now() - routerModelsCache.updatedAt < TTL) {
      return {
        ok: true,
        items: routerModelsCache.items,
        activeModel: getAppConfig().agentModel || DEFAULT_GEMINI_MODEL,
        hasGoogleKey: Boolean((getAppConfig().geminiApiKey || "").trim()),
        hasRouterKey: Boolean((getAppConfig().deepseekApiKey || "").trim() || DEFAULT_DEEPSEEK_KEY),
        googleModels: getEnabledGoogleModelsForUi(),
        customProviders: mapCustomProvidersForUi()
      };
    }

    try {
      const resp = await fetch("https://routerai.ru/api/v1/models");
      if (resp.ok) {
        const json = await resp.json();
        const raw = Array.isArray(json && json.data) ? json.data : [];
        const parsed = [];
        const activeAgentModel = String(getAppConfig().agentModel || "").trim();
        const favModelSet = new Set(Array.isArray(getAppConfig().favoriteModels) ? getAppConfig().favoriteModels.map((x) => String(x || "").trim()) : []);
        for (const m of raw) {
          if (!m || !m.id) continue;
          const id = String(m.id);
          if (id.startsWith("~")) {
            const fullAliasId = `routerai:${id}`;
            if (fullAliasId !== activeAgentModel && !favModelSet.has(fullAliasId)) continue;
          }
          const pr = m.pricing || {};
          const pIn = Number(pr.prompt) || 0;
          const pOut = Number(pr.completion) || 0;
          // Оставляем ТОЛЬКО реальные текстовые/мультимодальные чат-модели (исключаем decisions, embeddings, TTS, transcribe, image/video-only)
          const arch = m.architecture || {};
          const outMods = Array.isArray(arch.output_modalities) ? arch.output_modalities.map((x) => String(x).toLowerCase()) : [];
          const modStr = String(arch.modality || "").toLowerCase();
          if (outMods.length > 0 && !outMods.includes("text")) continue;
          if (modStr && modStr.includes("->") && !modStr.split("->")[1].includes("text")) continue;
          if (pOut <= 0 && !/:free\b/i.test(id)) continue;
          if (/decisions?\b|embedding|whisper|tts|moderation|transcribe|speechify|-image-/i.test(id)) continue;
          if (/(?:^|[-_/:])(?:hy-mt|translate|guard|safeguard|ocr|rerank|shieldgemma)/i.test(id)) continue;
          const contextLength = Number(m.context_length) || 0;
          if (id !== DEFAULT_DEEPSEEK_MODEL && contextLength > 0 && contextLength <= 8192) continue;
          const cleanName = String(m.name || id).replace(/^[A-Za-z0-9.\s-]+:\s*/, "").trim() || id;
          const provider = id.includes("/") ? id.split("/")[0] : "routerai";
          const modalities = inferModelModalities(id, arch, m.description || "");
          const supportedParams = Array.isArray(m.supported_parameters)
            ? m.supported_parameters.map((x) => String(x).toLowerCase())
            : [];
          const supportsTools = supportedParams.length > 0
            ? (supportedParams.includes("tools") || supportedParams.includes("tool_choice"))
            : !/gemma-2|distill-qwen-1\.5b/i.test(id);
          // Честная средняя стоимость 1 запроса в рублях:
          // - Чат (~1500 вх. + ~600 вых.)
          // - Агент (~5500 вх., включая ~4800 ток. системного промпта/инструментов, + ~600 вых.)
          const chatAvgRub = pIn * 1500 + pOut * 600;
          const agentAvgRub = pIn * 5500 + pOut * 600;
          const avgRub = supportsTools ? agentAvgRub : chatAvgRub;
          const { tier, tierLabel } = classifyModelPriceRub(avgRub);
          const supportsVision = modalities.includes("image");
          const supportsAudioInput = modalities.includes("audio") || (Array.isArray(arch.input_modalities) && arch.input_modalities.includes("audio"));
          const supportsAudioOutput = Array.isArray(arch.output_modalities) && arch.output_modalities.includes("audio");
          const supportsReasoningParam = supportedParams.includes("reasoning") || supportedParams.includes("reasoning_effort");
          const supportsReasoning = supportsReasoningParam
            || supportedParams.includes("include_reasoning")
            || /\br1\b|qwq|o[134](?:\b|-)|reason|think/i.test(id + " " + cleanName);
          const supportsTemperature = supportedParams.length > 0
            ? supportedParams.includes("temperature")
            : !/(?:^|\/)(?:o1|o3|o4)(?:\b|-)/i.test(id);
          parsed.push({
            id: `routerai:${id}`,
            rawId: id,
            name: cleanName,
            provider,
            priceIn: pIn,
            priceOut: pOut,
            avgRub,
            chatAvgRub,
            agentAvgRub,
            tier,
            tierLabel,
            modalities,
            supportsTools,
            supportsVision,
            supportsAudioInput,
            supportsAudioOutput,
            supportsReasoning,
            supportsReasoningParam,
            supportsTemperature,
            contextLength,
            created: Number(m.created) || 0,
            isDefault: id === DEFAULT_DEEPSEEK_MODEL
          });
        }
        // Сначала стандартная DeepSeek V4.1 Flash, затем сортировка по цене (от дешёвых к дорогим)
        parsed.sort((a, b) => Number(b.isDefault) - Number(a.isDefault) || a.avgRub - b.avgRub || a.name.localeCompare(b.name));
        routerModelsCache.items = parsed; routerModelsCache.updatedAt = Date.now();
      }
    } catch (_) {}

    return {
      ok: routerModelsCache.items.length > 0,
      items: routerModelsCache.items,
      activeModel: getAppConfig().agentModel || DEFAULT_GEMINI_MODEL,
      hasGoogleKey: Boolean((getAppConfig().geminiApiKey || "").trim()),
      googleModels: getEnabledGoogleModelsForUi(),
      customProviders: mapCustomProvidersForUi()
    };
  }

  return {
    routerModelsCache,
    classifyModelPriceRub,
    formatGoogleApiError,
    inferModelModalities,
    getEnabledGoogleModelsForUi,
    probeGoogleModelsAccess,
    fetchGoogleAvailableModels,
    fetchRouterModelsCatalog
  };
}

module.exports = { createModelsCatalog };
