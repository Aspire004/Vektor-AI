"use strict";

// helpers/api-limits-tracker.js — Трекер лимитов пользовательских API-ключей (XP-полоска F8).
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");

function createApiLimitsTracker(ctx) {
  const {
    apiLimits,
    DEFAULT_GEMINI_KEY,
    getAppConfig,
    getApiLimitsFilePath,
    broadcastToAllWindows,
    loadSavedAgentChats
  } = ctx;

  let apiLimitsStoreCache = null;

  function loadApiLimitsStore() {
    if (apiLimitsStoreCache) return apiLimitsStoreCache;
    try {
      const file = getApiLimitsFilePath();
      if (fs.existsSync(file)) {
        const parsed = JSON.parse(fs.readFileSync(file, "utf8"));
        if (parsed && typeof parsed === "object" && parsed.buckets && typeof parsed.buckets === "object") {
          apiLimitsStoreCache = parsed;
          return apiLimitsStoreCache;
        }
      }
    } catch (_) {}
    apiLimitsStoreCache = { version: 1, buckets: {} };
    return apiLimitsStoreCache;
  }

  function saveApiLimitsStore() {
    try {
      const store = loadApiLimitsStore();
      const file = getApiLimitsFilePath();
      fs.mkdirSync(path.dirname(file), { recursive: true });
      const data = JSON.stringify(store, null, 2);
      const tmp = file + ".tmp";
      try {
        fs.writeFileSync(tmp, data, "utf8");
        fs.renameSync(tmp, file);
      } catch (_) {
        fs.writeFileSync(file, data, "utf8");
      }
    } catch (_) {}
  }

  function getDayKeyForTz(tz) {
    try {
      const now = new Date();
      if (tz === "America/Los_Angeles") {
        const parts = new Intl.DateTimeFormat("en-CA", {
          timeZone: "America/Los_Angeles",
          year: "numeric",
          month: "2-digit",
          day: "2-digit"
        }).formatToParts(now);
        const y = parts.find((p) => p.type === "year")?.value || "2026";
        const m = parts.find((p) => p.type === "month")?.value || "01";
        const d = parts.find((p) => p.type === "day")?.value || "01";
        return `${y}-${m}-${d}`;
      }
      const y = now.getFullYear();
      const m = String(now.getMonth() + 1).padStart(2, "0");
      const d = String(now.getDate()).padStart(2, "0");
      return `${y}-${m}-${d}`;
    } catch (_) {
      return new Date().toISOString().slice(0, 10);
    }
  }

  function getMsUntilDayReset(tz) {
    try {
      const now = new Date();
      if (tz === "America/Los_Angeles") {
        const parts = new Intl.DateTimeFormat("en-US", {
          timeZone: "America/Los_Angeles",
          hour12: false,
          hour: "2-digit",
          minute: "2-digit",
          second: "2-digit"
        }).formatToParts(now);
        const h = Number(parts.find((p) => p.type === "hour")?.value || 0) % 24;
        const mi = Number(parts.find((p) => p.type === "minute")?.value || 0);
        const s = Number(parts.find((p) => p.type === "second")?.value || 0);
        return Math.max(60000, (24 * 3600 - (h * 3600 + mi * 60 + s)) * 1000);
      }
      const next = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1, 0, 0, 0, 0);
      return Math.max(60000, next.getTime() - now.getTime());
    } catch (_) {
      return 12 * 3600 * 1000;
    }
  }

  function estimateGoogleFreeDefaults(rawModel) {
    const m = String(rawModel || "").toLowerCase();
    if (m.includes("gemma")) return { rpd: 14400, rpm: 30, tpm: 15000 };
    if (m.includes("flash-lite") || m.includes("lite")) return { rpd: 1000, rpm: 15, tpm: 250000 };
    if (m.includes("pro") || m.includes("neon") || m.includes("ultra")) return { rpd: 25, rpm: 2, tpm: 125000 };
    if (m.includes("flash")) return { rpd: 20, rpm: 5, tpm: 250000 };
    return { rpd: 20, rpm: 5, tpm: 250000 };
  }

  function resolveApiLimitTarget(modelId) {
    const mid = String(modelId || "").trim();
    if (!mid || mid.startsWith("routerai:")) return { tracked: false };

    if (mid.startsWith("custom:")) {
      const cid = mid.slice("custom:".length);
      const cp = (getAppConfig().customProviders || []).find((x) => x.id === cid);
      if (!cp) return { tracked: false };
      const apiKey = String(cp.apiKey || "").trim();
      const keyHash = apiKey
        ? crypto.createHash("sha256").update(apiKey).digest("hex").slice(0, 12)
        : `nokey_${cid}`;
      const apiUrl = String(cp.apiUrl || "").trim();
      const rawModel = String(cp.model || "").trim();
      const meta = apiLimits.detectCustomProviderMeta(apiUrl);
      const providerType = meta.providerType;
      const bucketId = meta.isKeyLevelBalance
        ? `custom:${keyHash}`
        : `custom:${keyHash}:${rawModel || "default"}`;
      return {
        tracked: true,
        bucketId,
        keyHash,
        providerKind: "custom",
        providerType,
        providerLabel: cp.name || "Свой API",
        modelId: mid,
        rawModel,
        apiUrl,
        apiKey,
        dayTz: "local",
        portalUrl: meta.portalUrl || "",
        defaults: { rpd: null, rpm: null, tpm: null }
      };
    }

    // Прямой ключ Google AI Studio
    const apiKey = (getAppConfig().geminiApiKey || "").trim() || DEFAULT_GEMINI_KEY;
    if (!apiKey) return { tracked: false };
    const keyHash = crypto.createHash("sha256").update(apiKey).digest("hex").slice(0, 12);
    const rawModel = mid.replace(/^models\//i, "");
    return {
      tracked: true,
      bucketId: `google:${keyHash}:${rawModel}`,
      keyHash,
      providerKind: "google",
      providerType: "google",
      providerLabel: "Google AI Studio",
      modelId: mid,
      rawModel,
      apiUrl: "https://generativelanguage.googleapis.com/v1beta",
      apiKey,
      dayTz: "America/Los_Angeles",
      portalUrl: "https://ai.dev/rate-limit",
      defaults: estimateGoogleFreeDefaults(rawModel)
    };
  }

  function getOrCreateLimitBucket(target) {
    const store = loadApiLimitsStore();
    const curDay = getDayKeyForTz(target.dayTz);
    let b = store.buckets[target.bucketId];
    if (!b || typeof b !== "object") {
      b = {
        bucketId: target.bucketId,
        providerKind: target.providerKind,
        providerType: target.providerType,
        providerLabel: target.providerLabel,
        modelId: target.modelId,
        rawModel: target.rawModel,
        dayKey: curDay,
        dayRequests: 0,
        dayTokens: 0,
        totalRequests: 0,
        totalTokens: 0,
        recentEvents: [],
        calibratedRpdLimit: null,
        calibratedLimits: {},
        lastLimitError: null,
        estimatedRpdLimit: target.defaults.rpd,
        estimatedRpmLimit: target.defaults.rpm,
        estimatedTpmLimit: target.defaults.tpm,
        serverLimits: null,
        supportsServerLimits: target.providerKind === "google" ? false : null,
        cooldownUntil: 0,
        cooldownReason: "",
        lastNote: "",
        updatedAt: Date.now()
      };
      store.buckets[target.bucketId] = b;
    }
    b.providerLabel = target.providerLabel;
    b.providerType = target.providerType;
    b.modelId = target.modelId;
    b.rawModel = target.rawModel;
    b.estimatedRpdLimit = target.defaults.rpd;
    b.estimatedRpmLimit = target.defaults.rpm;
    b.estimatedTpmLimit = target.defaults.tpm;
    if (!b.calibratedLimits || typeof b.calibratedLimits !== "object") b.calibratedLimits = {};
    if (b.dayKey !== curDay) {
      b.dayKey = curDay;
      b.dayRequests = 0;
      b.dayTokens = 0;
      b.peakRpmToday = 0;
      b.peakTpmToday = 0;
      if (b.calibratedLimits.rpd) b.calibratedLimits.rpd.used = 0;
      if (b.calibratedLimits.tpd) b.calibratedLimits.tpd.used = 0;
      if (b.serverLimits && b.serverLimits.kind === "requests") {
        b.serverLimits.rpdUsed = null;
        b.serverLimits.used = null;
        b.serverLimits.tpdUsed = null;
      }
      if (b.cooldownReason === "rpd" || b.cooldownReason === "tpd") {
        b.cooldownUntil = 0;
        b.cooldownReason = "";
      }
    }
    const now = Date.now();
    b.recentEvents = Array.isArray(b.recentEvents) ? b.recentEvents.filter((e) => e && (now - e.t) < 60000) : [];
    if (b.cooldownUntil && now >= b.cooldownUntil) {
      b.cooldownUntil = 0;
      b.cooldownReason = "";
    }
    return b;
  }

  function parseRateLimitHeaders(headers, providerType = "custom") {
    return apiLimits.parseRateLimitHeaders(headers, providerType);
  }

  function parseRetryDelayMs(rawMsg, headers) {
    return apiLimits.parseRetryDelayMs(rawMsg, headers, 60000);
  }

  function buildApiLimitSnapshot(modelId) {
    const target = resolveApiLimitTarget(modelId);
    if (!target.tracked) {
      return {
        tracked: false,
        modelId: String(modelId || ""),
        noticeSeen: Boolean(getAppConfig().apiLimitsNoticeSeen),
        minimized: Boolean(getAppConfig().apiLimitsMinimized)
      };
    }
    const b = getOrCreateLimitBucket(target);
    const now = Date.now();
    const resetInMs = getMsUntilDayReset(target.dayTz);
    const m = apiLimits.computeBucketMetrics(b, now);

    const probeInfo = target.providerKind === "google"
      ? (getAppConfig().googleModelProbes && getAppConfig().googleModelProbes[target.rawModel])
      : null;
    const paidOnlyHint = Boolean(probeInfo && probeInfo.tier === "paid") || b.cooldownReason === "paid";

    return {
      tracked: true,
      bucketId: target.bucketId,
      modelId: target.modelId,
      rawModel: target.rawModel,
      providerKind: target.providerKind,
      providerType: target.providerType,
      providerLabel: target.providerLabel,
      portalUrl: target.portalUrl || "",
      source: m.source,
      supportsServerLimits: b.supportsServerLimits,
      paidOnlyHint,
      unit: m.unit,
      usedVal: m.usedVal,
      limitVal: m.limitVal,
      pct: m.pct,
      dayRequests: b.dayRequests,
      dayTokens: b.dayTokens,
      totalRequests: b.totalRequests,
      totalTokens: b.totalTokens,
      rpmUsed: m.rpmUsed,
      rpmLimit: m.rpmLimit,
      tpmUsed: m.tpmUsed,
      tpmLimit: m.tpmLimit,
      tpmLabel: m.tpmLabel,
      rpdUsed: m.rpdUsed,
      rpdLimit: m.rpdLimit,
      tpdUsed: m.tpdUsed,
      tpdLimit: m.tpdLimit,
      peakRpmToday: Math.max(m.rpmUsed, Number(b.peakRpmToday) || 0),
      peakTpmToday: Math.max(m.tpmUsed, Number(b.peakTpmToday) || 0),
      customRpdLimit: b.customRpdLimit || null,
      customRpmLimit: b.customRpmLimit || null,
      customTpmLimit: b.customTpmLimit || null,
      serverLimits: b.serverLimits || null,
      activeError: m.activeError,
      resetInMs,
      cooldownUntil: b.cooldownUntil || 0,
      cooldownReason: b.cooldownReason || "",
      lastNote: b.lastNote || "",
      noticeSeen: Boolean(getAppConfig().apiLimitsNoticeSeen),
      minimized: Boolean(getAppConfig().apiLimitsMinimized)
    };
  }

  function broadcastApiLimits(modelId) {
    try {
      const snap = buildApiLimitSnapshot(modelId);
      broadcastToAllWindows("api-limits-updated", snap);
    } catch (_) {}
  }

  function recordApiLimitSuccess(modelId, { tokensTotal = 0, headers = null } = {}) {
    const target = resolveApiLimitTarget(modelId);
    if (!target.tracked) return null;
    const b = getOrCreateLimitBucket(target);
    const tok = Math.max(0, Math.round(Number(tokensTotal) || 0));
    b.dayRequests = (Number(b.dayRequests) || 0) + 1;
    b.dayTokens = (Number(b.dayTokens) || 0) + tok;
    b.totalRequests = (Number(b.totalRequests) || 0) + 1;
    b.totalTokens = (Number(b.totalTokens) || 0) + tok;
    b.recentEvents.push({ t: Date.now(), tok });
    if (b.recentEvents.length > 200) b.recentEvents = b.recentEvents.slice(-200);
    const curRpm = b.recentEvents.length;
    const curTpm = b.recentEvents.reduce((acc, e) => acc + (Number(e.tok) || 0), 0);
    b.peakRpmToday = Math.max(Number(b.peakRpmToday) || 0, curRpm);
    b.peakTpmToday = Math.max(Number(b.peakTpmToday) || 0, curTpm);
    b.cooldownUntil = 0;
    b.cooldownReason = "";
    b.lastLimitError = null;
    const hdrLimits = apiLimits.parseRateLimitHeaders(headers, target.providerType);
    if (hdrLimits) {
      b.serverLimits = apiLimits.mergeServerLimits(b.serverLimits, hdrLimits);
      b.supportsServerLimits = true;
      b.lastNote = "";
    } else if (target.providerKind === "custom" && b.supportsServerLimits === null) {
      b.supportsServerLimits = false;
    }
    b.updatedAt = Date.now();
    saveApiLimitsStore();
    broadcastApiLimits(modelId);
    return buildApiLimitSnapshot(modelId);
  }

  function recordApiLimit429(modelId, rawMsg, headers = null) {
    const target = resolveApiLimitTarget(modelId);
    if (!target.tracked) return null;
    const b = getOrCreateLimitBucket(target);
    apiLimits.applyRateLimitErrorToBucket(b, rawMsg, headers, target.providerType);
    saveApiLimitsStore();
    broadcastApiLimits(modelId);
    return buildApiLimitSnapshot(modelId);
  }

  function recalcApiLimitsFromChats(modelId) {
    const target = resolveApiLimitTarget(modelId);
    if (!target.tracked) return { ok: false, message: "Для этой модели локальный трекер лимитов не требуется." };
    const b = getOrCreateLimitBucket(target);
    const saved = loadSavedAgentChats();
    const tabs = Array.isArray(saved.tabs) ? saved.tabs : [];
    const curDay = getDayKeyForTz(target.dayTz);

    const dayOfIso = (iso) => {
      if (!iso) return "";
      const d = new Date(iso);
      if (isNaN(d.getTime())) return "";
      if (target.dayTz === "America/Los_Angeles") {
        try {
          const parts = new Intl.DateTimeFormat("en-CA", {
            timeZone: "America/Los_Angeles",
            year: "numeric", month: "2-digit", day: "2-digit"
          }).formatToParts(d);
          return `${parts.find((p) => p.type === "year")?.value}-${parts.find((p) => p.type === "month")?.value}-${parts.find((p) => p.type === "day")?.value}`;
        } catch (_) {}
      }
      return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
    };

    let exactToday = 0;
    let exactTotal = 0;
    let untaggedToday = 0;
    const wantNorm = target.modelId.toLowerCase();
    const wantRaw = target.rawModel.toLowerCase();

    for (const t of tabs) {
      const items = Array.isArray(t.displayItems) && t.displayItems.length
        ? t.displayItems.filter((x) => x && x.kind === "assistant")
        : (Array.isArray(t.logEntries) ? t.logEntries.filter((x) => x && x.role === "assistant") : []);
      for (const it of items) {
        const m = String(it.modelId || "").toLowerCase();
        const atDay = dayOfIso(it.at || t.updatedAt);
        if (m) {
          if (m === wantNorm || m === wantRaw || m.endsWith("/" + wantRaw)) {
            exactTotal += 1;
            if (atDay === curDay) exactToday += 1;
          }
        } else if (atDay === curDay) {
          untaggedToday += 1;
        }
      }
    }

    if (exactTotal > 0) {
      b.dayRequests = Math.max(b.dayRequests, exactToday);
      b.totalRequests = Math.max(b.totalRequests, exactTotal);
      b.lastNote = `Пересчитано по ${tabs.length} чатам: сегодня ${exactToday}, всего ${exactTotal}`;
    } else {
      b.lastNote = untaggedToday > 0
        ? `В ${tabs.length} чатах старые сообщения без метки модели (сегодня ${untaggedToday} ответов) — новые ответы считаются точно`
        : `В ${tabs.length} сохранённых чатах ответов этой модели за сегодня не найдено`;
    }
    b.updatedAt = Date.now();
    saveApiLimitsStore();
    const snapshot = buildApiLimitSnapshot(modelId);
    broadcastApiLimits(modelId);
    return { ok: true, message: b.lastNote, snapshot };
  }

  async function probeApiLimitsFromProvider(modelId) {
    const target = resolveApiLimitTarget(modelId);
    if (!target.tracked) return { ok: false, message: "Модель не использует отдельный API-ключ." };
    const b = getOrCreateLimitBucket(target);

    // 1. OpenRouter: официальный бесплатный эндпоинт /api/v1/auth/key возвращает точные лимиты и траты!
    if (target.providerType === "openrouter" && target.apiKey) {
      try {
        const r = await fetch("https://openrouter.ai/api/v1/auth/key", {
          headers: { Authorization: `Bearer ${target.apiKey}` },
          signal: AbortSignal.timeout(7000)
        });
        const j = await r.json().catch(() => null);
        const d = j && j.data;
        if (r.ok && d) {
          const limit = typeof d.limit === "number" ? d.limit : null;
          const usage = typeof d.usage === "number" ? d.usage : 0;
          const rem = typeof d.limit_remaining === "number" ? d.limit_remaining : (limit !== null ? Math.max(0, limit - usage) : null);
          b.supportsServerLimits = true;
          b.serverLimits = {
            kind: limit !== null ? "credits" : "balance",
            limit,
            used: usage,
            remaining: rem,
            unit: "$",
            resetText: d.is_free_tier ? "Free tier" : "OpenRouter",
            updatedAt: Date.now()
          };
          b.lastNote = limit !== null
            ? `OpenRouter: потрачено $${usage.toFixed(4)} из $${limit.toFixed(2)}`
            : `OpenRouter: потрачено $${usage.toFixed(4)} (без жёсткого лимита ключа)`;
          b.updatedAt = Date.now();
          saveApiLimitsStore();
          const snapshot = buildApiLimitSnapshot(modelId);
          broadcastApiLimits(modelId);
          return { ok: true, message: b.lastNote, snapshot, portalUrl: target.portalUrl };
        }
      } catch (_) {}
    }

    // 2. DeepSeek Direct: официальный бесплатный эндпоинт /user/balance
    if (target.providerType === "deepseek" && target.apiKey) {
      try {
        const r = await fetch("https://api.deepseek.com/user/balance", {
          headers: { Authorization: `Bearer ${target.apiKey}` },
          signal: AbortSignal.timeout(7000)
        });
        const j = await r.json().catch(() => null);
        const info = j && Array.isArray(j.balance_infos) && j.balance_infos[0];
        if (r.ok && info) {
          const bal = Number(info.total_balance || 0);
          const cur = info.currency || "USD";
          b.supportsServerLimits = true;
          b.serverLimits = {
            kind: "balance",
            limit: null,
            used: null,
            remaining: bal,
            unit: cur,
            resetText: "DeepSeek API",
            updatedAt: Date.now()
          };
          b.lastNote = `DeepSeek API: остаток ${bal.toFixed(2)} ${cur}`;
          b.updatedAt = Date.now();
          saveApiLimitsStore();
          const snapshot = buildApiLimitSnapshot(modelId);
          broadcastApiLimits(modelId);
          return { ok: true, message: b.lastNote, snapshot, portalUrl: target.portalUrl };
        }
      } catch (_) {}
    }

    // 3. Google AI Studio: проверяем доступность ключа и честно уведомляем про отсутствие API-эндпоинта остатка
    if (target.providerKind === "google") {
      try {
        const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(target.rawModel)}`;
        const r = await fetch(url, {
          headers: { "X-goog-api-key": target.apiKey },
          signal: AbortSignal.timeout(6500)
        });
        b.supportsServerLimits = false;
        if (r.ok) {
          b.lastNote = "Ключ активен, но Google API не отдаёт точный остаток по ключу — посмотрите в кабинете Google";
        } else {
          b.lastNote = `Google API ответил HTTP ${r.status} — проверьте ключ или VPN`;
        }
      } catch (_) {
        b.lastNote = "Не удалось связаться с Google API (проверьте VPN)";
      }
      b.updatedAt = Date.now();
      saveApiLimitsStore();
      const snapshot = buildApiLimitSnapshot(modelId);
      broadcastApiLimits(modelId);
      return { ok: false, message: b.lastNote, snapshot, portalUrl: target.portalUrl };
    }

    // 4. Прочие OpenAI-совместимые сервисы: пробуем GET /models (0 ₽) и читаем заголовки x-ratelimit-*
    try {
      const baseModelsUrl = target.apiUrl.replace(/\/chat\/completions\/?$/i, "/models");
      const hdrs = target.apiKey ? { Authorization: `Bearer ${target.apiKey}` } : {};
      const r = await fetch(baseModelsUrl, { headers: hdrs, signal: AbortSignal.timeout(6500) });
      const parsedHdr = apiLimits.parseRateLimitHeaders(r.headers, target.providerType);
      if (parsedHdr) {
        b.supportsServerLimits = true;
        b.serverLimits = apiLimits.mergeServerLimits(b.serverLimits, parsedHdr, { fromModelsEndpoint: true });
        b.lastNote = "Получены точные лимиты из заголовков сервиса";
        b.updatedAt = Date.now();
        saveApiLimitsStore();
        const snapshot = buildApiLimitSnapshot(modelId);
        broadcastApiLimits(modelId);
        return { ok: true, message: b.lastNote, snapshot, portalUrl: target.portalUrl };
      }
      b.supportsServerLimits = false;
      b.lastNote = "Этот сервис не отдаёт остаток лимитов по API-ключу — используется локальный счётчик";
    } catch (_) {
      b.supportsServerLimits = false;
      b.lastNote = "Не удалось запросить лимиты у сервиса — используется локальный счётчик";
    }
    b.updatedAt = Date.now();
    saveApiLimitsStore();
    const snapshot = buildApiLimitSnapshot(modelId);
    broadcastApiLimits(modelId);
    return { ok: false, message: b.lastNote, snapshot, portalUrl: target.portalUrl };
  }

  function resetApiLimitsStoreCache() {
    apiLimitsStoreCache = null;
  }

  return {
    loadApiLimitsStore,
    saveApiLimitsStore,
    resetApiLimitsStoreCache,
    resolveApiLimitTarget,
    getOrCreateLimitBucket,
    buildApiLimitSnapshot,
    broadcastApiLimits,
    recordApiLimitSuccess,
    recordApiLimit429,
    recalcApiLimitsFromChats,
    probeApiLimitsFromProvider
  };
}

module.exports = { createApiLimitsTracker };
