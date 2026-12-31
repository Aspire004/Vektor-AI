"use strict";

// helpers/ru-gateways.js — Единый реестр и адаптер российских агрегаторов ИИ (без VPN, оплата в ₽):
// RouterAI (по умолчанию), Polza.ai и AITunnel.

const RU_GATEWAY_IDS = ["routerai", "polza", "aitunnel"];

const RU_GATEWAYS = {
  routerai: {
    id: "routerai",
    name: "RouterAI",
    recommended: true,
    recBadge: "Рекомендуем",
    shortSub: "от 100 ₽ · 650+ моделей",
    chatUrl: "https://routerai.ru/api/v1/chat/completions",
    modelsUrl: "https://routerai.ru/api/v1/models",
    balanceUrl: "https://routerai.ru/api/v1/credits",
    audioSpeechUrl: "https://routerai.ru/api/v1/audio/speech",
    supportsTts: true,
    supportsLiveAudio: true,
    supportsReasoningParam: true,
    siteUrl: "https://routerai.ru",
    keysUrl: "https://routerai.ru/settings/keys",
    billingUrl: "https://routerai.ru/settings/billing",
    minTopUp: "от 100 ₽",
    keyPlaceholder: "sk-...",
    recommendedModel: "deepseek/deepseek-v4.1-flash-1214",
    recommendedModelName: "DeepSeek V4.1 Flash 1214",
    recommendedModelDesc: "Быстрая модель с поддержкой скриншотов и ПК-агента (~0,01–0,02 ₽ за запрос).",
    defaultCopilotModel: "google/gemini-3.8-flash",
    summary: "Основной и самый сбалансированный агрегатор для Vektor AI: минимальные цены (~0,01 ₽ за запрос), 650+ моделей, полная поддержка облачной озвучки (TTS), живого голоса, скриншотов и ИИ-агента.",
    highlights: ["Самые низкие цены", "650+ моделей", "TTS + Живой голос", "Пополнение от 100 ₽"]
  },
  polza: {
    id: "polza",
    name: "Polza.ai",
    recommended: false,
    recBadge: "Выгодно",
    shortSub: "от 100 ₽ · 400+ моделей",
    chatUrl: "https://polza.ai/api/v1/chat/completions",
    modelsUrl: "https://polza.ai/api/v1/models/catalog",
    balanceUrl: "https://polza.ai/api/v2/balance",
    fallbackBalanceUrl: "https://polza.ai/api/v1/balance",
    audioSpeechUrl: "",
    supportsTts: false,
    supportsLiveAudio: false,
    supportsReasoningParam: true,
    siteUrl: "https://polza.ai",
    keysUrl: "https://polza.ai/dashboard/api-keys",
    billingUrl: "https://polza.ai/dashboard/billing",
    minTopUp: "от 100 ₽",
    keyPlaceholder: "sk-...",
    recommendedModel: "deepseek/deepseek-v4.1-flash-1214",
    recommendedModelName: "DeepSeek V4.1 Flash 1214",
    recommendedModelDesc: "Быстрая и недорогая модель с поддержкой агента и кэширования (~0,02 ₽ за запрос).",
    defaultCopilotModel: "google/gemini-3.5-flash",
    summary: "Близкий аналог OpenRouter в РФ: выгодные цены (массовые GPT даже чуть дешевле, топ-модели ~+15%), 400+ моделей с метками ФЗ-152, оплата картами РФ, СБП и для юрлиц. Облачный TTS не поддерживается (доступен бесплатный Edge TTS).",
    highlights: ["Аналог OpenRouter", "400+ моделей", "Метки ФЗ-152", "Пополнение от 100 ₽"]
  },
  aitunnel: {
    id: "aitunnel",
    name: "AITunnel",
    recommended: false,
    recBadge: "РФ-зеркало",
    shortSub: "от 500 ₽ · кэш −95%",
    chatUrl: "https://api.aitunnel.ru/v1/chat/completions",
    fallbackChatUrl: "https://ru-api.aitunnel.ru/v1/chat/completions",
    modelsUrl: "https://api.aitunnel.ru/public/aitunnel/models/chat",
    fallbackModelsUrl: "https://ru-api.aitunnel.ru/public/aitunnel/models/chat",
    balanceUrl: "https://api.aitunnel.ru/v1/aitunnel/balance",
    fallbackBalanceUrl: "https://ru-api.aitunnel.ru/v1/aitunnel/balance",
    audioSpeechUrl: "https://api.aitunnel.ru/v1/audio/speech",
    supportsTts: true,
    supportsLiveAudio: false,
    supportsReasoningParam: false,
    siteUrl: "https://aitunnel.ru",
    keysUrl: "https://aitunnel.ru/panel/keys",
    billingUrl: "https://aitunnel.ru/panel/purchase",
    minTopUp: "от 500 ₽",
    keyPlaceholder: "sk-aitunnel-...",
    recommendedModel: "deepseek-v3.2",
    recommendedModelName: "DeepSeek V3.2",
    recommendedModelDesc: "Мощная модель для кода и ИИ-агента с кэшированием промпта −50%.",
    defaultCopilotModel: "gemini-3.8-flash",
    summary: "Надёжный резервный шлюз с официальным РФ-зеркалом (ru-api), поддержкой облачного TTS (/audio/speech) и сильными скидками на кэш промптов до 90–95%. Тарифы в 1,5–2× выше RouterAI, минимальное пополнение от 500 ₽ (остаток не выводится).",
    highlights: ["РФ-зеркало ru-api", "Кэш промпта до −95%", "Есть TTS (/audio/speech)", "От 500 ₽"]
  }
};

function normalizeGatewayId(id) {
  const s = String(id || "").trim().toLowerCase();
  if (s === "polza" || s === "polza.ai") return "polza";
  if (s === "aitunnel" || s === "aitunnel.ru") return "aitunnel";
  return "routerai";
}

function getGatewayMeta(id) {
  return RU_GATEWAYS[normalizeGatewayId(id)] || RU_GATEWAYS.routerai;
}

function isKnownRuGatewayUrl(url) {
  const s = String(url || "").toLowerCase();
  return s.includes("routerai.ru") || s.includes("polza.ai") || s.includes("aitunnel.ru");
}

function detectGatewayIdFromUrl(url) {
  const s = String(url || "").toLowerCase();
  if (s.includes("polza.ai")) return "polza";
  if (s.includes("aitunnel.ru")) return "aitunnel";
  if (s.includes("routerai.ru")) return "routerai";
  return "";
}

function ensureRuGatewayConfig(appConfig, defaultRouterUrl = RU_GATEWAYS.routerai.chatUrl) {
  if (!appConfig || typeof appConfig !== "object") return appConfig;
  const activeId = normalizeGatewayId(
    appConfig.activeRuGateway || detectGatewayIdFromUrl(appConfig.deepseekApiUrl) || "routerai"
  );
  appConfig.activeRuGateway = activeId;

  const existingKeys = (appConfig.ruGatewayKeys && typeof appConfig.ruGatewayKeys === "object")
    ? appConfig.ruGatewayKeys
    : {};
  const keys = {
    routerai: String(existingKeys.routerai || "").trim(),
    polza: String(existingKeys.polza || "").trim(),
    aitunnel: String(existingKeys.aitunnel || "").trim()
  };

  // Миграция старого поля deepseekApiKey в ruGatewayKeys[activeId] при первом запуске
  const legacyKey = String(appConfig.deepseekApiKey || "").trim();
  const legacyGw = detectGatewayIdFromUrl(appConfig.deepseekApiUrl) || "routerai";
  if (legacyKey && !keys[legacyGw]) {
    keys[legacyGw] = legacyKey;
  }

  appConfig.ruGatewayKeys = keys;
  const meta = getGatewayMeta(activeId);
  appConfig.deepseekApiKey = keys[activeId] || "";
  appConfig.deepseekApiUrl = activeId === "routerai" ? (defaultRouterUrl || meta.chatUrl) : meta.chatUrl;
  return appConfig;
}

function resolveGatewayCredentials(appConfig, defaultRouterKey = "", defaultRouterUrl = RU_GATEWAYS.routerai.chatUrl) {
  const cfg = appConfig && typeof appConfig === "object" ? appConfig : {};
  const id = normalizeGatewayId(cfg.activeRuGateway || detectGatewayIdFromUrl(cfg.deepseekApiUrl) || "routerai");
  const meta = getGatewayMeta(id);
  const keys = (cfg.ruGatewayKeys && typeof cfg.ruGatewayKeys === "object") ? cfg.ruGatewayKeys : {};
  const storedKey = String(keys[id] !== undefined ? keys[id] : (id === "routerai" ? (cfg.deepseekApiKey || "") : "")).trim();
  // Встроенный дефолтный ключ (если есть) используется ТОЛЬКО для RouterAI, никогда не отправляется в Polza/AITunnel!
  const apiKey = storedKey || (id === "routerai" ? String(defaultRouterKey || "").trim() : "");
  const apiUrl = id === "routerai"
    ? (String(defaultRouterUrl || "").trim() || meta.chatUrl)
    : meta.chatUrl;
  return {
    id,
    meta,
    apiKey,
    apiUrl,
    fallbackApiUrl: meta.fallbackChatUrl || "",
    isRouterAi: id === "routerai"
  };
}

function normalizeModelIdForGateway(rawModelId, gatewayId) {
  const id = String(rawModelId || "").trim();
  if (!id) return "";
  const gw = normalizeGatewayId(gatewayId);
  if (gw === "aitunnel") {
    // В публичном каталоге AITunnel (и нативный формат) модели без vendor-префикса (gemini-3.8-flash, deepseek-v3.2, gpt-4o-mini)
    return id.replace(/^(?:openai|anthropic|google|deepseek|qwen|x-ai|xai|meta-llama|mistralai)\//i, "");
  }
  return id;
}

function resolveCopilotModelForGateway(rawModelId, gatewayId) {
  const gw = normalizeGatewayId(gatewayId);
  const clean = String(rawModelId || "").trim().replace(/^routerai:/i, "");
  if (gw === "aitunnel") {
    return normalizeModelIdForGateway(clean || RU_GATEWAYS.aitunnel.defaultCopilotModel, "aitunnel");
  }
  if (gw === "polza") {
    if (!clean || clean === "google/gemini-3.8-flash") {
      return RU_GATEWAYS.polza.defaultCopilotModel;
    }
    return clean;
  }
  return clean || RU_GATEWAYS.routerai.defaultCopilotModel;
}

function parseGatewayBalanceResponse(gatewayId, json) {
  if (!json || typeof json !== "object") return null;
  const gw = normalizeGatewayId(gatewayId);
  if (gw === "routerai") {
    const val = json.data && json.data.credits;
    return typeof val === "number" && Number.isFinite(val) ? val : null;
  }
  if (gw === "polza") {
    const raw = json.amount !== undefined ? json.amount : (json.balance !== undefined ? json.balance : (json.data && json.data.balance));
    const num = Number(raw);
    return raw !== null && raw !== undefined && raw !== "" && Number.isFinite(num) ? num : null;
  }
  if (gw === "aitunnel") {
    const raw = json.balance !== undefined ? json.balance : (json.data && json.data.balance);
    const num = Number(raw);
    return raw !== null && raw !== undefined && raw !== "" && Number.isFinite(num) ? num : null;
  }
  return null;
}

async function fetchGatewayBalance(gatewayId, apiKey, timeoutMs = 8000) {
  const gw = normalizeGatewayId(gatewayId);
  const meta = getGatewayMeta(gw);
  const key = String(apiKey || "").trim();
  if (!key) {
    return { ok: false, balance: null, gatewayId: gw, gatewayName: meta.name, error: "Ключ не указан" };
  }
  const urls = [meta.balanceUrl];
  if (meta.fallbackBalanceUrl) urls.push(meta.fallbackBalanceUrl);

  for (const url of urls) {
    const ctrl = new AbortController();
    const tm = setTimeout(() => ctrl.abort(), timeoutMs);
    try {
      const resp = await fetch(url, {
        headers: {
          Authorization: `Bearer ${key}`,
          Accept: "application/json",
          "User-Agent": "VektorAI/5.6"
        },
        signal: ctrl.signal
      });
      if (!resp.ok) continue;
      const json = await resp.json().catch(() => null);
      const balance = parseGatewayBalanceResponse(gw, json);
      if (balance !== null) {
        return { ok: true, balance, gatewayId: gw, gatewayName: meta.name };
      }
    } catch (_) {
      // пробуем fallbackBalanceUrl при наличии
    } finally {
      clearTimeout(tm);
    }
  }
  return { ok: false, balance: null, gatewayId: gw, gatewayName: meta.name };
}

function parsePolzaCatalogItems(rawItems) {
  const arr = Array.isArray(rawItems) ? rawItems : [];
  const out = [];
  for (const m of arr) {
    if (!m || !m.id) continue;
    const pr = (m.top_provider && m.top_provider.pricing) || m.pricing || {};
    const pInPerM = Number(pr.prompt_per_million !== undefined ? pr.prompt_per_million : (Number(pr.prompt) * 1e6)) || 0;
    const pOutPerM = Number(pr.completion_per_million !== undefined ? pr.completion_per_million : (Number(pr.completion) * 1e6)) || 0;
    out.push({
      id: String(m.id),
      name: String(m.name || m.id),
      description: String(m.short_description || m.description || ""),
      context_length: Number(m.context_length) || 0,
      architecture: m.architecture || {},
      pricing: {
        prompt: pInPerM / 1e6,
        completion: pOutPerM / 1e6
      },
      supported_parameters: Array.isArray(m.supported_parameters) ? m.supported_parameters : [],
      created: Number(m.created) || 0
    });
  }
  return out;
}

function parseAitunnelCatalogMap(rawMap) {
  if (!rawMap || typeof rawMap !== "object" || Array.isArray(rawMap)) return [];
  const out = [];
  for (const [id, m] of Object.entries(rawMap)) {
    if (!id || !m || typeof m !== "object") continue;
    const inMods = (m.modalities && Array.isArray(m.modalities.input)) ? m.modalities.input : ["text"];
    const outMods = (m.modalities && Array.isArray(m.modalities.output)) ? m.modalities.output : ["text"];
    const provPrefix = m.provider ? `${String(m.provider).replace(/^\w/, (c) => c.toUpperCase())}: ` : "";
    const pInPerM = Number(m.prompt_cost) || 0;
    const pOutPerM = Number(m.completion_cost) || 0;
    const lowId = id.toLowerCase();
    // В публичном каталоге AITunnel нет флага tools/reasoning — определяем аккуратно по семейству чат-модели
    const likelyTools = !/gemma-2|distill-qwen-1\.5b|codex-mini|sonar/i.test(lowId);
    const likelyReasoning = /\br1\b|qwq|\bo[134](?:\b|-)|reason|think|gemini-2\.5|gemini-3|claude-(?:sonnet|opus)-4|claude-(?:sonnet|opus)-5|deepseek-v3\.2|deepseek-v4/i.test(lowId);
    const supportedParams = ["temperature"];
    if (likelyTools) supportedParams.push("tools", "tool_choice");
    if (likelyReasoning) supportedParams.push("reasoning");

    out.push({
      id: String(id),
      name: `${provPrefix}${String(id)}`,
      description: String(m.short_description || m.description || ""),
      context_length: Number(m.context_size) || 0,
      architecture: {
        input_modalities: inMods,
        output_modalities: outMods,
        modality: `${inMods.join("+")}->${outMods.join("+")}`
      },
      pricing: {
        prompt: pInPerM / 1e6,
        completion: pOutPerM / 1e6
      },
      supported_parameters: supportedParams,
      created: Number(m.created) || 0
    });
  }
  return out;
}

module.exports = {
  RU_GATEWAY_IDS,
  RU_GATEWAYS,
  normalizeGatewayId,
  getGatewayMeta,
  isKnownRuGatewayUrl,
  detectGatewayIdFromUrl,
  ensureRuGatewayConfig,
  resolveGatewayCredentials,
  normalizeModelIdForGateway,
  resolveCopilotModelForGateway,
  parseGatewayBalanceResponse,
  fetchGatewayBalance,
  parsePolzaCatalogItems,
  parseAitunnelCatalogMap
};
