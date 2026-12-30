"use strict";

const DAY_MS = 24 * 3600 * 1000;

/**
 * Определяет тип стороннего провайдера, ссылку на кабинет лимитов
 * и гранулярность бакета (общий на ключ или отдельный на модель).
 */
function detectCustomProviderMeta(apiUrl) {
  const url = String(apiUrl || "").trim();
  if (/openrouter\.ai/i.test(url)) {
    return { providerType: "openrouter", portalUrl: "https://openrouter.ai/settings/keys", isKeyLevelBalance: true };
  }
  if (/api\.deepseek\.com/i.test(url)) {
    return { providerType: "deepseek", portalUrl: "https://platform.deepseek.com/usage", isKeyLevelBalance: true };
  }
  if (/api\.groq\.com/i.test(url)) {
    return { providerType: "groq", portalUrl: "https://console.groq.com/dashboard/limits", isKeyLevelBalance: false };
  }
  if (/api\.openai\.com/i.test(url)) {
    return { providerType: "openai", portalUrl: "https://platform.openai.com/settings/organization/limits", isKeyLevelBalance: false };
  }
  if (/api\.cerebras\.ai/i.test(url)) {
    return { providerType: "cerebras", portalUrl: "https://cloud.cerebras.ai/", isKeyLevelBalance: false };
  }
  if (/api\.mistral\.ai/i.test(url)) {
    return { providerType: "mistral", portalUrl: "https://console.mistral.ai/limits/", isKeyLevelBalance: false };
  }
  if (/api\.together\.(xyz|ai)/i.test(url)) {
    return { providerType: "together", portalUrl: "https://api.together.ai/settings/billing", isKeyLevelBalance: false };
  }
  if (/api\.anthropic\.com/i.test(url)) {
    return { providerType: "anthropic", portalUrl: "https://console.anthropic.com/settings/limits", isKeyLevelBalance: false };
  }
  if (/api\.x\.ai/i.test(url)) {
    return { providerType: "xai", portalUrl: "https://console.x.ai/", isKeyLevelBalance: false };
  }
  if (/api\.fireworks\.ai/i.test(url)) {
    return { providerType: "fireworks", portalUrl: "https://fireworks.ai/account/billing", isKeyLevelBalance: false };
  }
  return { providerType: "custom", portalUrl: "", isKeyLevelBalance: false };
}

/**
 * Парсит строковую длительность ("15.068571428s", "2m35.4s", "1h 12m 5s", "450ms", "120") в миллисекунды.
 */
function parseDurationToMs(text) {
  if (text === null || text === undefined) return null;
  const s = String(text).trim();
  if (!s) return null;
  if (/^\d+(?:\.\d+)?$/.test(s)) {
    const sec = Number(s);
    return Number.isFinite(sec) && sec > 0 ? Math.round(sec * 1000) : null;
  }
  let totalMs = 0;
  let matched = false;
  const re = /(\d+(?:\.\d+)?)\s*(ms|d|days?|h|hrs?|hours?|m|mins?|minutes?|s|secs?|seconds?)/gi;
  let m;
  while ((m = re.exec(s)) !== null) {
    const val = Number(m[1]);
    if (!Number.isFinite(val) || val < 0) continue;
    const unit = m[2].toLowerCase();
    matched = true;
    if (unit === "ms") totalMs += val;
    else if (unit.startsWith("d")) totalMs += val * 86400000;
    else if (unit.startsWith("h")) totalMs += val * 3600000;
    else if (unit.startsWith("m")) totalMs += val * 60000;
    else totalMs += val * 1000;
  }
  if (!matched || !Number.isFinite(totalMs) || totalMs <= 0) return null;
  return Math.round(totalMs);
}

function getHeader(headers, name) {
  if (!headers) return null;
  if (typeof headers.get === "function") return headers.get(name);
  const lower = String(name || "").toLowerCase();
  for (const k of Object.keys(headers)) {
    if (k.toLowerCase() === lower) return headers[k];
  }
  return null;
}

function parseRetryAfterHeaderMs(headers, now = Date.now()) {
  const ra = getHeader(headers, "retry-after");
  if (!ra) return null;
  const trimmed = String(ra).trim();
  if (/^\d+(?:\.\d+)?$/.test(trimmed)) {
    const sec = Number(trimmed);
    if (Number.isFinite(sec) && sec > 0) {
      return Math.min(DAY_MS, Math.max(1000, Math.ceil(sec) * 1000));
    }
  }
  const dt = Date.parse(trimmed);
  if (Number.isFinite(dt) && dt > now) {
    return Math.min(DAY_MS, Math.max(1000, dt - now));
  }
  return null;
}

/**
 * Извлекает задержку повтора (в мс) из текста ошибки и/или заголовка retry-after.
 */
function parseRetryDelayMs(rawMsg, headers, fallbackMs = 60000) {
  const s = String(rawMsg || "");
  let bodyMs = null;
  const m = s.match(
    /(?:please\s+)?(?:try\s+again|retry|wait|available|resets?)\s+(?:in|after)\s+((?:\d+(?:\.\d+)?\s*(?:d|days?|h|hrs?|hours?|m|mins?|minutes?|ms|s|secs?|seconds?)\s*)+)/i
  );
  if (m && m[1]) {
    const parsed = parseDurationToMs(m[1]);
    if (parsed && parsed > 0) {
      bodyMs = Math.min(DAY_MS, Math.max(1000, Math.ceil(parsed / 1000) * 1000));
    }
  }

  const hdrMs = parseRetryAfterHeaderMs(headers);
  if (bodyMs !== null && hdrMs !== null) {
    // Если тело даёт точное время (например 15.06s -> 16000ms), не даём грубому заголовку (например 10s) его урезать;
    // а если заголовок чуть больше (в пределах 2x), берём максимум.
    if (hdrMs > bodyMs && hdrMs <= bodyMs * 2) return hdrMs;
    return bodyMs;
  }
  if (bodyMs !== null) return bodyMs;
  if (hdrMs !== null) return hdrMs;
  return fallbackMs;
}

/**
 * Проверяет, описывает ли текст ошибки ограничение частоты / квоты API.
 */
function isRateLimitErrorText(rawMsg) {
  const s = String(rawMsg || "");
  if (!s) return false;
  if (/rate[\s_-]?limit|too many requests|quota[\s_-]?exceeded|resource_exhausted/i.test(s)) return true;
  if (/(?:input\s+|output\s+)?tokens\s+per\s+(?:minute|day|second)|requests\s+per\s+(?:minute|day|second)|\b(?:ITPM|OTPM|TPM|TPD|RPM|RPD)\b/i.test(s)) {
    return true;
  }
  if (/request\s+too\s+large/i.test(s) && /(?:limit|tokens)/i.test(s)) return true;
  return false;
}

function fmtShortNum(n) {
  const v = Number(n);
  if (!Number.isFinite(v)) return "0";
  if (v >= 1000000) return `${(v / 1000000).toFixed(1)}M`;
  if (v >= 1000) return `${(v / 1000).toFixed(1)}k`;
  return String(Math.round(v));
}

function parseIntField(str) {
  if (!str) return null;
  const cleaned = String(str).replace(/,/g, "").trim();
  if (!/^\d+$/.test(cleaned)) return null;
  const n = Number(cleaned);
  return Number.isFinite(n) ? n : null;
}

/**
 * Универсально разбирает сообщение об ошибке лимитов (Groq, OpenAI, Cerebras, Mistral, Google и др.).
 */
function parseRateLimitErrorMessage(rawMsg, headers = null) {
  const s = String(rawMsg || "");

  let metric = "unknown";
  let metricBucket = "unknown";
  let metricLabel = "API";
  let metricTitleRu = "Лимит API";

  if (/input\s+tokens\s+per\s+minute|\bITPM\b|InputTokensPerModelPerMinute/i.test(s)) {
    metric = "itpm";
    metricBucket = "tpm";
    metricLabel = "ITPM";
    metricTitleRu = "Входные токены/мин";
  } else if (/output\s+tokens\s+per\s+minute|\bOTPM\b/i.test(s)) {
    metric = "otpm";
    metricBucket = "tpm";
    metricLabel = "OTPM";
    metricTitleRu = "Выходные токены/мин";
  } else if (/tokens\s+per\s+day|\bTPD\b|tokens_per_day|TokensPerModelPerDay/i.test(s)) {
    metric = "tpd";
    metricBucket = "tpd";
    metricLabel = "TPD";
    metricTitleRu = "Токены/день";
  } else if (/tokens\s+per\s+minute|\bTPM\b|tokens_per_minute/i.test(s)) {
    metric = "tpm";
    metricBucket = "tpm";
    metricLabel = "TPM";
    metricTitleRu = "Токены/мин";
  } else if (/tokens\s+per\s+second|\bTPS\b/i.test(s)) {
    metric = "tps";
    metricBucket = "tpm";
    metricLabel = "TPS";
    metricTitleRu = "Токены/сек";
  } else if (/requests\s+per\s+day|\bRPD\b|requests_per_day|RequestsPerDay|per_day|per\s+day/i.test(s)) {
    metric = "rpd";
    metricBucket = "rpd";
    metricLabel = "RPD";
    metricTitleRu = "Запросы/день";
  } else if (/requests\s+per\s+minute|\bRPM\b|requests_per_minute|RequestsPerMinute/i.test(s)) {
    metric = "rpm";
    metricBucket = "rpm";
    metricLabel = "RPM";
    metricTitleRu = "Запросы/мин";
  } else if (/requests\s+per\s+second|\bRPS\b/i.test(s)) {
    metric = "rps";
    metricBucket = "rpm";
    metricLabel = "RPS";
    metricTitleRu = "Запросы/сек";
  } else if (/token/i.test(s)) {
    metric = "tpm";
    metricBucket = "tpm";
    metricLabel = "TPM";
    metricTitleRu = "Токены/мин";
  } else if (/request/i.test(s)) {
    metric = "rpm";
    metricBucket = "rpm";
    metricLabel = "RPM";
    metricTitleRu = "Запросы/мин";
  }

  const limitMatch = s.match(/(?:^|[\s,(;:])limit\s*[:=]?\s*(\d[\d,]*)/i) || s.match(/quota(?:_value|_limit)?\s*[:=]?\s*(\d[\d,]*)/i);
  const usedMatch = s.match(/(?:^|[\s,(;:])used\s*[:=]?\s*(\d[\d,]*)/i) || s.match(/current\s+usage\s*[:=]?\s*(\d[\d,]*)/i);
  const reqMatch = s.match(/(?:^|[\s,(;:])requested\s*[:=]?\s*(\d[\d,]*)/i);
  const remMatch = s.match(/(?:^|[\s,(;:])remaining\s*[:=]?\s*(\d[\d,]*)/i);

  const limit = limitMatch ? parseIntField(limitMatch[1]) : null;
  const used = usedMatch ? parseIntField(usedMatch[1]) : null;
  const requested = reqMatch ? parseIntField(reqMatch[1]) : null;
  let remaining = remMatch ? parseIntField(remMatch[1]) : null;
  if (remaining === null && limit !== null && used !== null) {
    remaining = Math.max(0, limit - used);
  }

  const modelMatch = s.match(/for\s+model\s+[`'"]?([a-z0-9._:/-]+)[`'"]?/i);
  const tierMatch = s.match(/service\s+tier\s+[`'"]?([a-z0-9._-]+)[`'"]?/i);

  const isPaidOnly = limit === 0 || /limit:\s*0\b/i.test(s);
  const isRequestTooLarge = (limit !== null && limit > 0 && requested !== null && requested > limit) || /request\s+too\s+large/i.test(s);
  const retryAfterMs = isPaidOnly ? 0 : parseRetryDelayMs(s, headers, null);

  let summaryRu = "";
  if (isPaidOnly) {
    summaryRu = "Бесплатный лимит = 0 (модель доступна только на платном тарифе)";
  } else if (isRequestTooLarge && limit !== null && requested !== null) {
    summaryRu = `Запрос (${fmtShortNum(requested)}) превышает лимит ${metricLabel} (${fmtShortNum(limit)}) — сократите текст или начните новый чат`;
  } else if (limit !== null && used !== null) {
    summaryRu = requested !== null
      ? `${metricLabel}: занято ${fmtShortNum(used)} из ${fmtShortNum(limit)}, запрос ${fmtShortNum(requested)}`
      : `${metricLabel}: занято ${fmtShortNum(used)} из ${fmtShortNum(limit)}`;
  } else if (limit !== null) {
    summaryRu = requested !== null
      ? `${metricLabel}: лимит ${fmtShortNum(limit)}, запрос ${fmtShortNum(requested)}`
      : `${metricLabel}: достигнут лимит ${fmtShortNum(limit)}`;
  } else if (metricBucket === "rpd") {
    summaryRu = "Дневной лимит запросов исчерпан";
  } else if (metricBucket === "tpd") {
    summaryRu = "Дневной лимит токенов исчерпан";
  } else if (metricBucket === "tpm") {
    summaryRu = `Достигнут лимит ${metricLabel} (токенов в минуту)`;
  } else if (metricBucket === "rpm") {
    summaryRu = `Достигнут лимит ${metricLabel} (запросов в минуту)`;
  } else {
    summaryRu = "Достигнут лимит запросов к API";
  }

  return {
    metric,
    metricBucket,
    metricLabel,
    metricTitleRu,
    limit,
    used,
    requested,
    remaining,
    modelInError: modelMatch ? modelMatch[1] : "",
    serviceTier: tierMatch ? tierMatch[1] : "",
    retryAfterMs,
    isPaidOnly,
    isRequestTooLarge,
    summaryRu
  };
}

/**
 * Разбирает rate-limit заголовки ответа, точно разделяя RPD/RPM и TPD/TPM.
 */
function parseRateLimitHeaders(headers, providerType = "custom", now = Date.now()) {
  if (!headers) return null;
  const num = (v) => {
    if (v === null || v === undefined || v === "") return null;
    const n = Number(v);
    return Number.isFinite(n) ? n : null;
  };
  const g = (name) => getHeader(headers, name);

  // Явные заголовки с периодом (-day / -minute)
  const rpmLimitExp = num(g("x-ratelimit-limit-requests-minute") ?? g("x-ratelimit-limit-rpm"));
  const rpmRemExp = num(g("x-ratelimit-remaining-requests-minute") ?? g("x-ratelimit-remaining-rpm"));
  const rpmResetExp = g("x-ratelimit-reset-requests-minute") || g("x-ratelimit-reset-rpm") || "";

  const rpdLimitExp = num(g("x-ratelimit-limit-requests-day") ?? g("x-ratelimit-limit-rpd"));
  const rpdRemExp = num(g("x-ratelimit-remaining-requests-day") ?? g("x-ratelimit-remaining-rpd"));
  const rpdResetExp = g("x-ratelimit-reset-requests-day") || g("x-ratelimit-reset-rpd") || "";

  const tpmLimitExp = num(g("x-ratelimit-limit-tokens-minute") ?? g("x-ratelimit-limit-tpm"));
  const tpmRemExp = num(g("x-ratelimit-remaining-tokens-minute") ?? g("x-ratelimit-remaining-tpm"));
  const tpmResetExp = g("x-ratelimit-reset-tokens-minute") || g("x-ratelimit-reset-tpm") || "";

  const tpdLimitExp = num(g("x-ratelimit-limit-tokens-day") ?? g("x-ratelimit-limit-tpd"));
  const tpdRemExp = num(g("x-ratelimit-remaining-tokens-day") ?? g("x-ratelimit-remaining-tpd"));
  const tpdResetExp = g("x-ratelimit-reset-tokens-day") || g("x-ratelimit-reset-tpd") || "";

  // Общие OpenAI/Groq заголовки
  const limitReq = num(g("x-ratelimit-limit-requests") ?? g("ratelimit-limit") ?? g("x-ratelimit-limit"));
  const remReq = num(g("x-ratelimit-remaining-requests") ?? g("ratelimit-remaining") ?? g("x-ratelimit-remaining"));
  const resetReq = g("x-ratelimit-reset-requests") || g("ratelimit-reset") || g("x-ratelimit-reset") || "";

  const limitTok = num(g("x-ratelimit-limit-tokens"));
  const remTok = num(g("x-ratelimit-remaining-tokens"));
  const resetTok = g("x-ratelimit-reset-tokens") || "";

  const hasAny =
    rpmLimitExp !== null || rpmRemExp !== null ||
    rpdLimitExp !== null || rpdRemExp !== null ||
    tpmLimitExp !== null || tpmRemExp !== null ||
    tpdLimitExp !== null || tpdRemExp !== null ||
    limitReq !== null || remReq !== null ||
    limitTok !== null || remTok !== null;

  if (!hasAny) return null;

  let rpmLimit = rpmLimitExp;
  let rpmRemaining = rpmRemExp;
  let rpmResetAt = rpmResetExp ? now + (parseDurationToMs(rpmResetExp) || 60000) : null;

  let rpdLimit = rpdLimitExp;
  let rpdRemaining = rpdRemExp;
  let rpdResetAt = rpdResetExp ? now + (parseDurationToMs(rpdResetExp) || DAY_MS) : null;

  if (limitReq !== null || remReq !== null) {
    const resetReqMs = parseDurationToMs(resetReq);
    let isDailyReq = false;
    if (providerType === "groq") {
      // Groq в x-ratelimit-limit-requests / remaining-requests отдаёт RPD (суточный лимит запросов)
      isDailyReq = true;
    } else if (resetReqMs !== null) {
      isDailyReq = resetReqMs > 120000;
    } else if (providerType === "openai") {
      isDailyReq = false;
    } else if (limitReq !== null && limitReq >= 500) {
      isDailyReq = true;
    }

    if (isDailyReq) {
      if (rpdLimit === null) rpdLimit = limitReq;
      if (rpdRemaining === null) rpdRemaining = remReq;
      if (rpdResetAt === null) rpdResetAt = now + (resetReqMs || DAY_MS);
    } else {
      if (rpmLimit === null) rpmLimit = limitReq;
      if (rpmRemaining === null) rpmRemaining = remReq;
      if (rpmResetAt === null) rpmResetAt = now + (resetReqMs || 60000);
    }
  }

  let tpmLimit = tpmLimitExp;
  let tpmRemaining = tpmRemExp;
  let tpmResetAt = tpmResetExp ? now + (parseDurationToMs(tpmResetExp) || 60000) : null;

  let tpdLimit = tpdLimitExp;
  let tpdRemaining = tpdRemExp;
  let tpdResetAt = tpdResetExp ? now + (parseDurationToMs(tpdResetExp) || DAY_MS) : null;

  if (limitTok !== null || remTok !== null) {
    const resetTokMs = parseDurationToMs(resetTok);
    const isDailyTok = resetTokMs !== null && resetTokMs > 120000;
    if (isDailyTok) {
      if (tpdLimit === null) tpdLimit = limitTok;
      if (tpdRemaining === null) tpdRemaining = remTok;
      if (tpdResetAt === null) tpdResetAt = now + resetTokMs;
    } else {
      if (tpmLimit === null) tpmLimit = limitTok;
      if (tpmRemaining === null) tpmRemaining = remTok;
      if (tpmResetAt === null) tpmResetAt = now + (resetTokMs || 60000);
    }
  }

  const calcUsed = (lim, rem) => (lim !== null && rem !== null ? Math.max(0, lim - rem) : null);

  const rpmUsed = calcUsed(rpmLimit, rpmRemaining);
  const rpdUsed = calcUsed(rpdLimit, rpdRemaining);
  const tpmUsed = calcUsed(tpmLimit, tpmRemaining);
  const tpdUsed = calcUsed(tpdLimit, tpdRemaining);

  return {
    kind: "requests",
    rpmLimit,
    rpmRemaining,
    rpmUsed,
    rpmResetAt,
    tpmLimit,
    tpmRemaining,
    tpmUsed,
    tpmResetAt,
    rpdLimit,
    rpdRemaining,
    rpdUsed,
    rpdResetAt,
    tpdLimit,
    tpdRemaining,
    tpdUsed,
    tpdResetAt,
    // Обратная совместимость для суточной шкалы
    limit: rpdLimit,
    remaining: rpdRemaining,
    used: rpdUsed,
    resetText: String(resetReq || resetTok || rpdResetExp || tpmResetExp || "").slice(0, 40),
    updatedAt: now
  };
}

/**
 * Аккуратно сливает свежие заголовки лимитов с уже известными данными бакета.
 */
function mergeServerLimits(existing, incoming, { fromModelsEndpoint = false } = {}) {
  if (!incoming) return existing || null;
  if (existing && (existing.kind === "credits" || existing.kind === "balance")) {
    return existing;
  }
  if (!existing || existing.kind !== "requests") return incoming;

  const pick = (incVal, oldVal, preferOldIfPresent = false) => {
    if (preferOldIfPresent && oldVal !== null && oldVal !== undefined) return oldVal;
    return (incVal !== null && incVal !== undefined) ? incVal : (oldVal !== undefined ? oldVal : null);
  };

  const merged = {
    kind: "requests",
    rpmLimit: pick(incoming.rpmLimit, existing.rpmLimit, fromModelsEndpoint),
    rpmRemaining: pick(incoming.rpmRemaining, existing.rpmRemaining, fromModelsEndpoint),
    rpmUsed: pick(incoming.rpmUsed, existing.rpmUsed, fromModelsEndpoint),
    rpmResetAt: pick(incoming.rpmResetAt, existing.rpmResetAt, fromModelsEndpoint),

    tpmLimit: pick(incoming.tpmLimit, existing.tpmLimit, fromModelsEndpoint),
    tpmRemaining: pick(incoming.tpmRemaining, existing.tpmRemaining, fromModelsEndpoint),
    tpmUsed: pick(incoming.tpmUsed, existing.tpmUsed, fromModelsEndpoint),
    tpmResetAt: pick(incoming.tpmResetAt, existing.tpmResetAt, fromModelsEndpoint),

    rpdLimit: pick(incoming.rpdLimit, existing.rpdLimit, fromModelsEndpoint),
    rpdRemaining: pick(incoming.rpdRemaining, existing.rpdRemaining, fromModelsEndpoint),
    rpdUsed: pick(incoming.rpdUsed, existing.rpdUsed, fromModelsEndpoint),
    rpdResetAt: pick(incoming.rpdResetAt, existing.rpdResetAt, fromModelsEndpoint),

    tpdLimit: pick(incoming.tpdLimit, existing.tpdLimit, fromModelsEndpoint),
    tpdRemaining: pick(incoming.tpdRemaining, existing.tpdRemaining, fromModelsEndpoint),
    tpdUsed: pick(incoming.tpdUsed, existing.tpdUsed, fromModelsEndpoint),
    tpdResetAt: pick(incoming.tpdResetAt, existing.tpdResetAt, fromModelsEndpoint),

    resetText: incoming.resetText || existing.resetText || "",
    updatedAt: incoming.updatedAt || Date.now()
  };

  merged.limit = merged.rpdLimit;
  merged.remaining = merged.rpdRemaining;
  merged.used = merged.rpdUsed;
  return merged;
}

/**
 * Применяет информацию из ошибки лимитов (429/413/rate-limit) к бакету:
 * обновляет serverLimits, calibratedLimits, счётчики, cooldown и заметку.
 */
function applyRateLimitErrorToBucket(bucket, rawMsg, headers = null, providerType = "custom", now = Date.now()) {
  const hdrLimits = parseRateLimitHeaders(headers, providerType, now);
  if (hdrLimits) {
    bucket.serverLimits = mergeServerLimits(bucket.serverLimits, hdrLimits);
    bucket.supportsServerLimits = true;
  }

  const errInfo = parseRateLimitErrorMessage(rawMsg, headers);
  bucket.lastLimitError = { ...errInfo, at: now };

  if (!bucket.calibratedLimits || typeof bucket.calibratedLimits !== "object") {
    bucket.calibratedLimits = {};
  }

  if (errInfo.limit !== null && errInfo.limit > 0) {
    bucket.supportsServerLimits = true;
  }

  const windowFallbackMs = (errInfo.metricBucket === "rpd" || errInfo.metricBucket === "tpd") ? DAY_MS : 60000;
  const resetAt = now + (errInfo.retryAfterMs || windowFallbackMs);

  if (errInfo.metricBucket === "tpm") {
    const prev = bucket.calibratedLimits.tpm || {};
    bucket.calibratedLimits.tpm = {
      limit: (errInfo.limit !== null && errInfo.limit > 0) ? errInfo.limit : (prev.limit || null),
      label: errInfo.metricLabel || prev.label || "TPM",
      used: errInfo.used !== null ? errInfo.used : (prev.used !== undefined ? prev.used : null),
      usedAt: errInfo.used !== null ? now : (prev.usedAt || now),
      resetAt,
      requested: errInfo.requested,
      updatedAt: now
    };
  } else if (errInfo.metricBucket === "rpm") {
    const prev = bucket.calibratedLimits.rpm || {};
    bucket.calibratedLimits.rpm = {
      limit: (errInfo.limit !== null && errInfo.limit > 0) ? errInfo.limit : (prev.limit || null),
      label: errInfo.metricLabel || prev.label || "RPM",
      used: errInfo.used !== null ? errInfo.used : (prev.used !== undefined ? prev.used : null),
      usedAt: errInfo.used !== null ? now : (prev.usedAt || now),
      resetAt,
      requested: errInfo.requested,
      updatedAt: now
    };
  } else if (errInfo.metricBucket === "rpd") {
    const prev = bucket.calibratedLimits.rpd || {};
    const calRpd = (errInfo.limit !== null && errInfo.limit > 0)
      ? errInfo.limit
      : (bucket.dayRequests > 0 ? bucket.dayRequests : (prev.limit || null));
    if (calRpd) bucket.calibratedRpdLimit = calRpd;
    if (errInfo.used !== null && errInfo.used > (Number(bucket.dayRequests) || 0)) {
      bucket.dayRequests = errInfo.used;
    }
    bucket.calibratedLimits.rpd = {
      limit: calRpd,
      label: "RPD",
      used: errInfo.used !== null ? errInfo.used : bucket.dayRequests,
      usedAt: now,
      resetAt,
      requested: errInfo.requested,
      updatedAt: now
    };
  } else if (errInfo.metricBucket === "tpd") {
    const prev = bucket.calibratedLimits.tpd || {};
    const calTpd = (errInfo.limit !== null && errInfo.limit > 0) ? errInfo.limit : (prev.limit || null);
    if (errInfo.used !== null && errInfo.used > (Number(bucket.dayTokens) || 0)) {
      bucket.dayTokens = errInfo.used;
    }
    bucket.calibratedLimits.tpd = {
      limit: calTpd,
      label: "TPD",
      used: errInfo.used !== null ? errInfo.used : bucket.dayTokens,
      usedAt: now,
      resetAt,
      requested: errInfo.requested,
      updatedAt: now
    };
  }

  if (errInfo.isPaidOnly) {
    bucket.cooldownUntil = 0;
    bucket.cooldownReason = "paid";
  } else if (errInfo.isRequestTooLarge) {
    bucket.cooldownUntil = 0;
    bucket.cooldownReason = "too_large";
  } else {
    const delayMs = errInfo.retryAfterMs !== null ? errInfo.retryAfterMs : 60000;
    bucket.cooldownUntil = now + delayMs;
    bucket.cooldownReason = errInfo.metricBucket !== "unknown" ? errInfo.metricBucket : "rpm";
  }

  bucket.lastNote = errInfo.summaryRu;
  bucket.updatedAt = now;
  return errInfo;
}

/**
 * Вычисляет эффективные метрики бакета для UI-сводки.
 */
function computeBucketMetrics(bucket, now = Date.now()) {
  const recent = Array.isArray(bucket.recentEvents)
    ? bucket.recentEvents.filter((e) => e && (now - e.t) < 60000)
    : [];
  const localRpmUsed = recent.length;
  const localTpmUsed = recent.reduce((acc, e) => acc + (Number(e.tok) || 0), 0);

  const cal = (bucket.calibratedLimits && typeof bucket.calibratedLimits === "object")
    ? bucket.calibratedLimits
    : {};
  const sl = bucket.serverLimits || null;

  // Миграция/поддержка legacy serverLimits (до появления раздельных rpdLimit / rpmLimit)
  let slRpmLimit = null;
  let slRpmUsed = null;
  let slRpmResetAt = null;
  let slTpmLimit = null;
  let slTpmUsed = null;
  let slTpmResetAt = null;
  let slRpdLimit = null;
  let slRpdUsed = null;
  let slTpdLimit = null;
  let slTpdUsed = null;

  if (sl && sl.kind === "requests") {
    const isModern = ("rpdLimit" in sl) || ("rpmLimit" in sl);
    if (isModern) {
      slRpmLimit = sl.rpmLimit ?? null;
      slRpmUsed = sl.rpmUsed ?? null;
      slRpmResetAt = sl.rpmResetAt ?? null;
      slTpmLimit = sl.tpmLimit ?? null;
      slTpmUsed = sl.tpmUsed ?? null;
      slTpmResetAt = sl.tpmResetAt ?? null;
      slRpdLimit = sl.rpdLimit ?? null;
      slRpdUsed = sl.rpdUsed ?? null;
      slTpdLimit = sl.tpdLimit ?? null;
      slTpdUsed = sl.tpdUsed ?? null;
    } else {
      if (bucket.providerType === "groq") {
        slRpdLimit = sl.limit ?? null;
        slRpdUsed = sl.used ?? null;
      } else {
        slRpmLimit = sl.limit ?? null;
        slRpmUsed = sl.used ?? null;
      }
      slTpmLimit = sl.tpmLimit ?? null;
      slTpmUsed = (sl.tpmLimit !== null && sl.tpmLimit !== undefined && sl.tpmRemaining !== null && sl.tpmRemaining !== undefined)
        ? Math.max(0, sl.tpmLimit - sl.tpmRemaining)
        : null;
    }
  }

  // Эффективный TPM limit + label
  const calTpm = cal.tpm || null;
  const calTpmFresh = Boolean(calTpm && calTpm.limit > 0 && (now - (calTpm.updatedAt || 0)) < DAY_MS);
  const tpmLabel = (calTpmFresh && calTpm.label) ? calTpm.label : "TPM";
  let tpmLimit = null;
  if (bucket.customTpmLimit && bucket.customTpmLimit > 0) {
    tpmLimit = bucket.customTpmLimit;
  } else if (calTpmFresh && slTpmLimit && slTpmLimit > 0) {
    // Например, Groq в заголовках шлёт общий лимит 8000, а в ошибке уточняет ITPM 7000
    tpmLimit = Math.min(calTpm.limit, slTpmLimit);
  } else if (calTpmFresh) {
    tpmLimit = calTpm.limit;
  } else if (slTpmLimit && slTpmLimit > 0) {
    tpmLimit = slTpmLimit;
  } else if (bucket.estimatedTpmLimit && bucket.estimatedTpmLimit > 0) {
    tpmLimit = bucket.estimatedTpmLimit;
  }

  // Честный текущий TPM used (серверная калибровка за активную минуту + локальные события после неё)
  let tpmUsed = localTpmUsed;
  const calTpmUsedFresh = calTpm && typeof calTpm.used === "number" && (now - (calTpm.usedAt || 0)) < 65000 && (!calTpm.resetAt || now < calTpm.resetAt);
  const slTpmUsedFresh = typeof slTpmUsed === "number" && sl && (now - (sl.updatedAt || 0)) < 65000 && (!slTpmResetAt || now < slTpmResetAt);
  if (calTpmUsedFresh && (!slTpmUsedFresh || (calTpm.usedAt || 0) >= (sl.updatedAt || 0))) {
    const afterTok = recent.filter((e) => e.t > (calTpm.usedAt || 0)).reduce((a, e) => a + (Number(e.tok) || 0), 0);
    tpmUsed = Math.max(localTpmUsed, calTpm.used + afterTok);
  } else if (slTpmUsedFresh) {
    const afterTok = recent.filter((e) => e.t > (sl.updatedAt || 0)).reduce((a, e) => a + (Number(e.tok) || 0), 0);
    tpmUsed = Math.max(localTpmUsed, slTpmUsed + afterTok);
  }

  // Эффективный RPM limit и used
  const calRpm = cal.rpm || null;
  const calRpmFresh = Boolean(calRpm && calRpm.limit > 0 && (now - (calRpm.updatedAt || 0)) < DAY_MS);
  let rpmLimit = null;
  if (bucket.customRpmLimit && bucket.customRpmLimit > 0) {
    rpmLimit = bucket.customRpmLimit;
  } else if (calRpmFresh && slRpmLimit && slRpmLimit > 0) {
    rpmLimit = Math.min(calRpm.limit, slRpmLimit);
  } else if (calRpmFresh) {
    rpmLimit = calRpm.limit;
  } else if (slRpmLimit && slRpmLimit > 0) {
    rpmLimit = slRpmLimit;
  } else if (bucket.estimatedRpmLimit && bucket.estimatedRpmLimit > 0) {
    rpmLimit = bucket.estimatedRpmLimit;
  }

  let rpmUsed = localRpmUsed;
  const calRpmUsedFresh = calRpm && typeof calRpm.used === "number" && (now - (calRpm.usedAt || 0)) < 65000 && (!calRpm.resetAt || now < calRpm.resetAt);
  const slRpmUsedFresh = typeof slRpmUsed === "number" && sl && (now - (sl.updatedAt || 0)) < 65000 && (!slRpmResetAt || now < slRpmResetAt);
  if (calRpmUsedFresh) {
    const afterReq = recent.filter((e) => e.t > (calRpm.usedAt || 0)).length;
    rpmUsed = Math.max(localRpmUsed, calRpm.used + afterReq);
  } else if (slRpmUsedFresh) {
    const afterReq = recent.filter((e) => e.t > (sl.updatedAt || 0)).length;
    rpmUsed = Math.max(localRpmUsed, slRpmUsed + afterReq);
  }

  // Эффективный RPD limit и used
  const calRpd = cal.rpd || null;
  const rpdUsedLocal = Number(bucket.dayRequests) || 0;
  const slRpdUsedFresh = (typeof slRpdUsed === "number" && sl && (now - (sl.updatedAt || 0)) < DAY_MS) ? slRpdUsed : null;
  const rpdUsed = slRpdUsedFresh !== null ? Math.max(rpdUsedLocal, slRpdUsedFresh) : rpdUsedLocal;
  let rpdLimit = null;
  if (bucket.customRpdLimit && bucket.customRpdLimit > 0) {
    rpdLimit = bucket.customRpdLimit;
  } else if (slRpdLimit && slRpdLimit > 0) {
    rpdLimit = slRpdLimit;
  } else if (calRpd && calRpd.limit > 0) {
    rpdLimit = calRpd.limit;
  } else if (bucket.calibratedRpdLimit && bucket.calibratedRpdLimit > 0) {
    rpdLimit = bucket.calibratedRpdLimit;
  } else if (bucket.estimatedRpdLimit && bucket.estimatedRpdLimit > 0) {
    rpdLimit = bucket.estimatedRpdLimit;
  }

  // Эффективный TPD
  const calTpd = cal.tpd || null;
  const tpdLimit = (calTpd && calTpd.limit > 0) ? calTpd.limit : ((slTpdLimit && slTpdLimit > 0) ? slTpdLimit : null);
  const tpdUsedLocal = Number(bucket.dayTokens) || 0;
  const slTpdUsedFresh = (typeof slTpdUsed === "number" && sl && (now - (sl.updatedAt || 0)) < DAY_MS) ? slTpdUsed : null;
  const tpdUsed = slTpdUsedFresh !== null ? Math.max(tpdUsedLocal, slTpdUsedFresh) : tpdUsedLocal;

  // Основная сводная шкала (credits / balance / RPD / локальный счётчик)
  let source = "estimated";
  let usedVal = rpdUsed;
  let limitVal = rpdLimit;
  let unit = "req";
  let pct = 0;

  if (bucket.customRpdLimit && bucket.customRpdLimit > 0) {
    source = "custom";
    usedVal = rpdUsed;
    limitVal = bucket.customRpdLimit;
    pct = Math.min(100, Math.max(0, (usedVal / limitVal) * 100));
  } else if (sl && sl.kind === "credits" && typeof sl.limit === "number" && sl.limit > 0) {
    source = "server";
    usedVal = typeof sl.used === "number" ? sl.used : 0;
    limitVal = sl.limit;
    unit = sl.unit || "USD";
    pct = Math.min(100, Math.max(0, (usedVal / limitVal) * 100));
  } else if (sl && sl.kind === "balance" && typeof sl.remaining === "number") {
    source = "server";
    usedVal = rpdUsed;
    limitVal = null;
    unit = sl.unit || "USD";
    pct = 0;
  } else if (slRpdLimit && slRpdLimit > 0) {
    source = "server";
    usedVal = rpdUsed;
    limitVal = slRpdLimit;
    pct = Math.min(100, Math.max(0, (usedVal / limitVal) * 100));
  } else if ((calRpd && calRpd.limit > 0) || (bucket.calibratedRpdLimit && bucket.calibratedRpdLimit > 0)) {
    source = "calibrated";
    limitVal = (calRpd && calRpd.limit) || bucket.calibratedRpdLimit;
    usedVal = rpdUsed;
    pct = Math.min(100, Math.max(0, (usedVal / limitVal) * 100));
  } else if (calTpmFresh || calRpmFresh || (slTpmLimit && slTpmLimit > 0) || (slRpmLimit && slRpmLimit > 0)) {
    // Провайдер прислал только TPM/RPM (без RPD), но данные реальные от сервиса
    source = (slTpmLimit || slRpmLimit) ? "server" : "calibrated";
    limitVal = null;
    usedVal = rpdUsed;
    pct = rpdUsed > 0 ? Math.min(100, Math.max(4, rpdUsed)) : 0;
  } else if (limitVal && limitVal > 0) {
    source = "estimated";
    pct = Math.min(100, Math.max(0, (usedVal / limitVal) * 100));
  } else {
    source = "local_unknown";
    pct = rpdUsed > 0 ? Math.min(100, Math.max(4, rpdUsed)) : 0;
  }

  if (bucket.cooldownUntil && now < bucket.cooldownUntil && bucket.cooldownReason === "rpd") {
    pct = 100;
  }

  const le = bucket.lastLimitError;
  const hasActiveCooldown = Boolean(bucket.cooldownUntil && now < bucket.cooldownUntil);
  const activeError = (le && (hasActiveCooldown || (now - (le.at || 0)) < 120000))
    ? {
        metric: le.metric,
        metricBucket: le.metricBucket,
        metricLabel: le.metricLabel,
        limit: le.limit,
        used: le.used,
        requested: le.requested,
        isRequestTooLarge: Boolean(le.isRequestTooLarge),
        summaryRu: le.summaryRu || "",
        at: le.at || now
      }
    : null;

  return {
    source,
    unit,
    usedVal,
    limitVal,
    pct: Number(pct.toFixed(1)),
    rpmUsed,
    rpmLimit: rpmLimit || null,
    tpmUsed,
    tpmLimit: tpmLimit || null,
    tpmLabel,
    rpdUsed,
    rpdLimit: rpdLimit || null,
    tpdUsed,
    tpdLimit: tpdLimit || null,
    activeError
  };
}

module.exports = {
  detectCustomProviderMeta,
  parseDurationToMs,
  parseRetryDelayMs,
  isRateLimitErrorText,
  parseRateLimitErrorMessage,
  parseRateLimitHeaders,
  mergeServerLimits,
  applyRateLimitErrorToBucket,
  computeBucketMetrics
};
