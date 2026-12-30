"use strict";

// helpers/price-monitor.js — Мониторинг цен RouterAI и окно статистики цен.
const fs = require("fs");
const path = require("path");
const { app, BrowserWindow, screen } = require("electron");

function createPriceMonitor(ctx) {
  const {
    appDir,
    DEFAULT_DEEPSEEK_MODEL,
    IS_DEV_LOG_RECEIVER,
    getAppConfig,
    getTray,
    getFavoriteModelsList,
    getAssetPath,
    stripNativeWindowFrame,
    bringWindowAboveEverything,
    updateTrayMenu
  } = ctx;

  let priceMonitorWin = null;
  let priceMonitorChecking = false;
  let priceMonitorStateCache = null;

  const DEV_PRICE_TRACKED_MODELS = [
    { id: DEFAULT_DEEPSEEK_MODEL, label: "DeepSeek V4.1 Flash 1017 (по умолчанию)" },
    { id: "deepseek/deepseek-v4.1-flash-1017:tee", label: "DeepSeek V4.1 Flash 1017 (TEE)" },
    { id: "deepseek/deepseek-v4.1-flash", label: "DeepSeek V4.1 Flash (алиас)" },
    { id: "google/gemini-3.1-flash-lite", label: "Голосовой ввод (Gemini 3.1 Flash Lite)" },
    { id: "deepseek/deepseek-v4-flash", label: "Резервная DeepSeek V4 Flash" }
  ];

  function getPrimaryMonitoredModelId() {
    const ag = String((getAppConfig() && getAppConfig().agentModel) || "").trim();
    if (ag.startsWith("routerai:")) {
      const slug = ag.slice("routerai:".length).trim();
      if (slug) return slug;
    }
    const m = String((getAppConfig() && getAppConfig().deepseekModel) || "").trim();
    return m || DEFAULT_DEEPSEEK_MODEL;
  }

  function syncPriceMonitorOnModelChange() {
    try {
      const st = loadDevPriceMonitorState();
      const nextPrimary = getPrimaryMonitoredModelId();
      if (st.primaryModelId !== nextPrimary) {
        st.primaryModelId = nextPrimary;
        // Если новой модели ещё нет в current, но она уже есть в списке альтернатив или всех DeepSeek — сразу подставим цену для мгновенного UI
        if (!st.current) st.current = {};
        if (!st.current[nextPrimary]) {
          const pool = [
            ...(Array.isArray(st.cheaperSmartAlternatives) ? st.cheaperSmartAlternatives : []),
            ...(Array.isArray(st.bestSmartBackup) ? st.bestSmartBackup : []),
            ...(Array.isArray(st.allDeepSeekModels) ? st.allDeepSeekModels : [])
          ];
          const hit = pool.find((x) => x && x.id === nextPrimary);
          if (hit && typeof hit.inRub === "number" && typeof hit.outRub === "number") {
            st.current[nextPrimary] = {
              available: true,
              name: hit.name || nextPrimary,
              inRub: hit.inRub,
              outRub: hit.outRub,
              cacheRub: typeof hit.cacheRub === "number" ? hit.cacheRub : null,
              tags: Array.isArray(hit.tags) ? hit.tags : []
            };
          }
        }
        saveDevPriceMonitorState(st);
        notifyPriceMonitorWindow();
        if (priceMonitorWin && !priceMonitorWin.isDestroyed()) {
          checkRouterAiPrices({ manual: false }).catch(() => {});
        }
      }
    } catch (_) {}
  }

  function getTrackedPriceModels() {
    const primaryId = getPrimaryMonitoredModelId();
    const list = [{ id: primaryId, label: "★ Текущая модель (F2 / F8 / Агент)" }];
    for (const item of DEV_PRICE_TRACKED_MODELS) {
      if (item.id !== primaryId) list.push(item);
    }
    return list;
  }

  function getDevPriceMonitorPath() {
    const base = process.env.LOCALAPPDATA || app.getPath("userData");
    return path.join(base, "DeepSeekAssistant", "dev-price-monitor.json");
  }

  function loadDevPriceMonitorState() {
    if (priceMonitorStateCache) return priceMonitorStateCache;
    const primaryId = getPrimaryMonitoredModelId();
    const fallback = {
      primaryModelId: primaryId,
      alertThresholdPct: 15,
      hasUnreadAlert: false,
      lastCheckedAt: "",
      lastError: "",
      catalogTotal: 0,
      baseline: {},
      current: {},
      knownDeepSeekIds: [],
      newlyDiscovered: [],
      allDeepSeekModels: [],
      history: [],
      events: [],
      lastAlertedPriceKey: ""
    };
    try {
      const p = getDevPriceMonitorPath();
      if (fs.existsSync(p)) {
        const parsed = JSON.parse(fs.readFileSync(p, "utf8"));
        if (parsed && typeof parsed === "object") {
          priceMonitorStateCache = { ...fallback, ...parsed, primaryModelId: primaryId };
          return priceMonitorStateCache;
        }
      }
    } catch (_) {}
    priceMonitorStateCache = fallback;
    return priceMonitorStateCache;
  }

  function saveDevPriceMonitorState(st) {
    try {
      const p = getDevPriceMonitorPath();
      fs.mkdirSync(path.dirname(p), { recursive: true });
      fs.promises.writeFile(p, JSON.stringify(st, null, 2), "utf8").catch(() => {});
    } catch (_) {}
  }

  function pushDevPriceEvent(st, level, text) {
    st.events = Array.isArray(st.events) ? st.events : [];
    st.events.push({ at: new Date().toISOString(), level, text });
    if (st.events.length > 60) st.events = st.events.slice(-60);
  }

  function getDevPricePayload() {
    const st = loadDevPriceMonitorState();
    const primaryId = getPrimaryMonitoredModelId();
    st.primaryModelId = primaryId;
    return {
      ...st,
      primaryModelId: primaryId,
      trackedList: getTrackedPriceModels(),
      favoriteModels: getFavoriteModelsList(),
      isDevReceiver: IS_DEV_LOG_RECEIVER
    };
  }

  function notifyPriceMonitorWindow() {
    if (priceMonitorWin && !priceMonitorWin.isDestroyed()) {
      try { priceMonitorWin.webContents.send("price-monitor-updated", getDevPricePayload()); } catch (_) {}
    }
  }

  function toRubPerMillion(raw) {
    const n = Number(raw);
    return (Number.isFinite(n) && n >= 0) ? Math.round(n * 1_000_000 * 10000) / 10000 : null;
  }

  function extractRouterModelCapabilityTags(m) {
    const tags = [];
    const add = (t) => { if (t && !tags.includes(t)) tags.push(t); };
    const id = String((m && m.id) || "").toLowerCase();
    const name = String((m && m.name) || "").toLowerCase();
    const arch = (m && m.architecture) || {};
    const inMods = Array.isArray(arch.input_modalities) ? arch.input_modalities.map((x) => String(x).toLowerCase()) : [];
    const modStr = String(arch.modality || "").toLowerCase();
    const params = Array.isArray(m && m.supported_parameters) ? m.supported_parameters.map((x) => String(x).toLowerCase()) : [];
    const ctx = Number(m && m.context_length) || 0;

    if (inMods.includes("image") || /\bimage\b|vision|\bvl\b/.test(modStr + " " + id)) add("👁 Зрение");
    if (inMods.includes("audio") || /\baudio\b/.test(modStr)) add("🎙 Аудио");
    if (inMods.includes("video") || /\bvideo\b/.test(modStr)) add("🎬 Видео");
    if (params.includes("tools") || params.includes("tool_choice")) add("🛠 Агент / ПК");
    if (params.includes("reasoning") || params.includes("include_reasoning") || /\br1\b|qwq|o3|o4|reason|think/.test(id + " " + name)) {
      add("🧠 Рассуждения");
    }
    if (/coder|codestral|devstral|deepseek-v[345]|deepseek-chat|qwen-?3|qwen-?2\.5|claude-(sonnet|opus|4|5)|gpt-(4\.1|4o|5)|glm-[45]|kimi-k2/.test(id)) {
      add("💻 Код");
    }
    if (/flash|mini|haiku|fast|lite/.test(id)) add("⚡ Быстрая");
    if (ctx >= 1_000_000) add("📄 1M контекст");
    else if (ctx >= 200_000) add(`📄 ${Math.round(ctx / 1000)}K контекст`);
    else if (ctx >= 120_000) add("📄 128K контекст");

    if (!tags.length) add("💬 Текст и чат");
    return tags.slice(0, 5);
  }

  function findSmartCheaperAlternatives(list, primaryId, primaryPricing) {
    const pIn = primaryPricing && primaryPricing.available && typeof primaryPricing.inRub === "number" ? primaryPricing.inRub : null;
    const pOut = primaryPricing && primaryPricing.available && typeof primaryPricing.outRub === "number" ? primaryPricing.outRub : null;
    const primaryAvg = (pIn != null && pOut != null) ? (pIn * 1500 + pOut * 600) / 1_000_000 : null;

    const scoreSmartModel = (id, ctx) => {
      const s = String(id || "").toLowerCase();
      if (/decisions?\b|embedding|whisper|\btts\b|moderation|transcribe|speechify|-image-|audio|guard|safeguard|rerank|:free\b/i.test(s)) return null;
      if (/(?:^|[-_/])(1b|2b|3b|4b|7b|8b|tiny|nano)(?:[-_/]|$)/i.test(s)) return null;
      if (ctx > 0 && ctx < 32000) return null;

      if (/deepseek\/deepseek-v[45]|deepseek\/deepseek-r1/i.test(s)) return { score: 94, reason: "Топ-уровень DeepSeek" };
      if (/deepseek\/deepseek-v3|deepseek\/deepseek-chat/i.test(s)) return { score: 89, reason: "Проверенный DeepSeek" };
      if (/google\/gemini-([345](\.\d)?|2\.5)-(pro|flash|neon|hydrogen|carbon|argon)(?!.*image)/i.test(s)) return { score: 91, reason: "Быстрый и умный Google" };
      if (/qwen\/qwen-?[345]|qwen\/qwq|qwen\/qwen-?2\.5-(72b|coder-32b)|qwen\/qwen-max|qwen\/qwen-plus/i.test(s)) return { score: 88, reason: "Сильный код и логика (Qwen)" };
      if (/anthropic\/claude-(sonnet|haiku|opus|fable|[456])/i.test(s)) return { score: 92, reason: "Высокий класс Anthropic" };
      if (/openai\/(gpt-[567]|gpt-4\.1|gpt-4o|o3-mini|o4-mini)/i.test(s)) return { score: 90, reason: "Универсальный OpenAI" };
      if (/z-ai\/glm-[456]|moonshotai\/kimi-k2|minimax\/minimax|mistralai\/mistral-(large|medium)|meta-llama\/llama-[45]|x-ai\/grok-[345]/i.test(s)) {
        return { score: 84, reason: "Сильный альтернативный ИИ" };
      }
      return null;
    };

    const candidates = [];
    for (const m of list) {
      if (!m || !m.id || m.id === primaryId) continue;
      const arch = m.architecture || {};
      const outMods = Array.isArray(arch.output_modalities) ? arch.output_modalities.map((x) => String(x).toLowerCase()) : [];
      const modStr = String(arch.modality || "").toLowerCase();
      if (outMods.length > 0 && !outMods.includes("text")) continue;
      if (modStr && modStr.includes("->") && !modStr.split("->")[1].includes("text")) continue;

      const inRub = toRubPerMillion(m.pricing && m.pricing.prompt);
      const outRub = toRubPerMillion(m.pricing && m.pricing.completion);
      if (inRub == null || outRub == null || outRub <= 0) continue;

      const ctx = Number(m.context_length) || 0;
      const quality = scoreSmartModel(m.id, ctx);
      if (!quality) continue;

      const avgRub = (inRub * 1500 + outRub * 600) / 1_000_000;
      const savePct = (primaryAvg && primaryAvg > 0) ? Math.round(((primaryAvg - avgRub) / primaryAvg) * 100) : null;
      candidates.push({
        id: m.id,
        name: String(m.name || m.id).replace(/^[A-Za-z0-9.\s-]+:\s*/, "").trim() || m.id,
        inRub,
        outRub,
        cacheRub: toRubPerMillion(m.pricing && m.pricing.input_cache_read),
        avgRub,
        savePct,
        smartScore: quality.score,
        reason: quality.reason,
        tags: extractRouterModelCapabilityTags(m),
        contextLength: ctx
      });
    }

    candidates.sort((a, b) => a.avgRub - b.avgRub || b.smartScore - a.smartScore);
    const cheaper = (primaryAvg != null)
      ? candidates.filter((c) => c.avgRub < primaryAvg * 0.98).slice(0, 6)
      : candidates.slice(0, 6);
    const backup = candidates.slice(0, 6);
    return { cheaper, backup };
  }

  async function checkRouterAiPrices({ manual = false } = {}) {
    const st = loadDevPriceMonitorState();
    const primaryId = getPrimaryMonitoredModelId();
    const trackedModels = getTrackedPriceModels();
    st.primaryModelId = primaryId;
    if (priceMonitorChecking) return getDevPricePayload();
    priceMonitorChecking = true;
    try {
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), 12000);
      const resp = await fetch("https://routerai.ru/api/v1/models", {
        headers: { "User-Agent": `VektorAI/${app.getVersion()}` },
        signal: ctrl.signal
      });
      clearTimeout(timer);
      if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
      const json = await resp.json();
      const list = Array.isArray(json && json.data) ? json.data : (Array.isArray(json) ? json : []);
      if (!list.length) throw new Error("Пустой ответ каталога");

      const byId = new Map();
      for (const m of list) {
        if (m && m.id) byId.set(String(m.id), m);
      }

      const nowIso = new Date().toISOString();
      st.lastCheckedAt = nowIso;
      st.lastError = "";
      st.catalogTotal = list.length;
      st.catalogChatTotal = list.filter((m) => {
        if (!m || !m.id) return false;
        const id = String(m.id);
        const pr = m.pricing || {};
        const pOut = Number(pr.completion) || 0;
        const arch = m.architecture || {};
        const outMods = Array.isArray(arch.output_modalities) ? arch.output_modalities.map((x) => String(x).toLowerCase()) : [];
        const modStr = String(arch.modality || "").toLowerCase();
        if (outMods.length > 0 && !outMods.includes("text")) return false;
        if (modStr && modStr.includes("->") && !modStr.split("->")[1].includes("text")) return false;
        if (pOut <= 0 && !/:free\b/i.test(id)) return false;
        if (/decisions?\b|embedding|whisper|tts|moderation|transcribe|speechify|-image-/i.test(id)) return false;
        return true;
      }).length;

      const nextCurrent = {};
      for (const item of trackedModels) {
        const m = byId.get(item.id);
        if (!m) {
          nextCurrent[item.id] = { available: false, inRub: null, outRub: null, cacheRub: null };
        } else {
          const pr = m.pricing || {};
          nextCurrent[item.id] = {
            available: true,
            name: m.name || item.id,
            inRub: toRubPerMillion(pr.prompt),
            outRub: toRubPerMillion(pr.completion),
            cacheRub: toRubPerMillion(pr.input_cache_read),
            tags: extractRouterModelCapabilityTags(m)
          };
        }
      }
      st.current = nextCurrent;

      // Если базовой цены ещё нет — фиксируем текущую
      const isFirstBaseline = !st.baseline || !st.baseline[primaryId];
      st.baseline = st.baseline || {};
      for (const item of trackedModels) {
        const c = nextCurrent[item.id];
        if (!st.baseline[item.id] && c && c.available) {
          st.baseline[item.id] = { inRub: c.inRub, outRub: c.outRub, cacheRub: c.cacheRub, setAt: nowIso };
        }
      }
      if (isFirstBaseline && nextCurrent[primaryId] && nextCurrent[primaryId].available) {
        const p0 = nextCurrent[primaryId];
        pushDevPriceEvent(st, "info", `Зафиксирована база: ${primaryId} — ${p0.inRub.toFixed(2)} / ${p0.outRub.toFixed(2)} ₽ за 1M токенов.`);
      }

      // Все DeepSeek V4 / V5 в каталоге RouterAI + поиск новинок
      const allDs = list
        .filter((m) => m && typeof m.id === "string" && /deepseek\/deepseek-v[4-9]/i.test(m.id))
        .map((m) => ({
          id: m.id,
          name: m.name || m.id,
          inRub: toRubPerMillion(m.pricing && m.pricing.prompt),
          outRub: toRubPerMillion(m.pricing && m.pricing.completion)
        }))
        .sort((a, b) => (a.outRub ?? 999999) - (b.outRub ?? 999999));
      st.allDeepSeekModels = allDs;

      const prevKnown = new Set(Array.isArray(st.knownDeepSeekIds) ? st.knownDeepSeekIds : []);
      const newFlash = [];
      if (prevKnown.size > 0) {
        for (const m of allDs) {
          if (!prevKnown.has(m.id)) {
            newFlash.push(m);
          }
        }
      }
      st.knownDeepSeekIds = allDs.map((m) => m.id);
      if (newFlash.length > 0) {
        st.newlyDiscovered = Array.from(new Set([...(st.newlyDiscovered || []), ...newFlash.map((m) => m.id)])).slice(-20);
        const summary = newFlash.map((m) => `${m.id} (${m.inRub != null ? m.inRub.toFixed(2) : "?"}/${m.outRub != null ? m.outRub.toFixed(2) : "?"} ₽)`).join(", ");
        pushDevPriceEvent(st, "info", `В RouterAI появились новые DeepSeek: ${summary}`);
        if (IS_DEV_LOG_RECEIVER) {
          st.hasUnreadAlert = true;
          const tray = getTray(); if (tray && typeof tray.displayBalloon === "function") {
            tray.displayBalloon({
              iconType: "info",
              title: "📊 RouterAI — новая модель DeepSeek",
              content: summary
            });
          }
        }
      }

      // История замеров основной модели (пишем, если прошло >= 25 мин или изменилась цена)
      const prim = nextCurrent[primaryId];
      if (prim && prim.available) {
        st.history = Array.isArray(st.history) ? st.history : [];
        const lastPt = st.history[st.history.length - 1];
        const changed = !lastPt || Math.abs((lastPt.inRub || 0) - prim.inRub) >= 0.01 || Math.abs((lastPt.outRub || 0) - prim.outRub) >= 0.01;
        const oldEnough = !lastPt || (Date.now() - Date.parse(lastPt.at || 0)) >= 25 * 60 * 1000;
        if (changed || oldEnough) {
          st.history.push({ at: nowIso, inRub: prim.inRub, outRub: prim.outRub });
          if (st.history.length > 160) st.history = st.history.slice(-160);
        }
      }

      // Подбор умных дешёвых аналогов на случай подорожания или пропажи основной модели
      const alts = findSmartCheaperAlternatives(list, primaryId, nextCurrent[primaryId]);
      st.cheaperSmartAlternatives = alts.cheaper;
      st.bestSmartBackup = alts.backup;
      const topRec = (alts.cheaper && alts.cheaper[0]) || (alts.backup && alts.backup[0]) || null;
      const recNote = topRec
        ? ` 💡 Аналог: ${topRec.name} (${topRec.inRub.toFixed(2)}/${topRec.outRub.toFixed(2)} ₽${topRec.savePct > 0 ? `, −${topRec.savePct}%` : ""}).`
        : "";

      // Проверка алертов по основной модели
      const basePrim = st.baseline[primaryId];
      const thr = Number(st.alertThresholdPct) || 15;
      if (prim && !prim.available) {
        const alertKey = `missing:${primaryId}`;
        if (st.lastAlertedPriceKey !== alertKey) {
          st.lastAlertedPriceKey = alertKey;
          pushDevPriceEvent(st, "bad", `ВНИМАНИЕ: текущая модель ${primaryId} пропала из каталога RouterAI!${recNote}`);
          if (IS_DEV_LOG_RECEIVER) {
            st.hasUnreadAlert = true;
            const tray = getTray(); if (tray && typeof tray.displayBalloon === "function") {
              tray.displayBalloon({
                iconType: "warning",
                title: "⚠️ Модель пропала из RouterAI!",
                content: `Модель ${primaryId} не найдена в каталоге.${recNote || " Откройте «Цены RouterAI»."}`
              });
            }
          }
        }
      } else if (prim && prim.available && basePrim && basePrim.inRub > 0 && basePrim.outRub > 0) {
        const dIn = ((prim.inRub - basePrim.inRub) / basePrim.inRub) * 100;
        const dOut = ((prim.outRub - basePrim.outRub) / basePrim.outRub) * 100;
        const maxJump = Math.max(dIn, dOut);
        if (maxJump >= thr) {
          const alertKey = `up:${prim.inRub.toFixed(2)}:${prim.outRub.toFixed(2)}`;
          if (st.lastAlertedPriceKey !== alertKey) {
            st.lastAlertedPriceKey = alertKey;
            const msg = `${prim.name || primaryId} подорожала на +${maxJump.toFixed(1)}%! Сейчас: ${prim.inRub.toFixed(2)} / ${prim.outRub.toFixed(2)} ₽ за 1M (база ${basePrim.inRub.toFixed(2)} / ${basePrim.outRub.toFixed(2)} ₽).${recNote}`;
            pushDevPriceEvent(st, "warn", msg);
            if (IS_DEV_LOG_RECEIVER) {
              st.hasUnreadAlert = true;
              const tray = getTray(); if (tray && typeof tray.displayBalloon === "function") {
                tray.displayBalloon({
                  iconType: "warning",
                  title: `📈 Подорожание модели (+${maxJump.toFixed(0)}%)`,
                  content: msg
                });
              }
            }
          }
        } else if (st.lastAlertedPriceKey && st.lastAlertedPriceKey.startsWith("up:") && maxJump < thr * 0.6) {
          st.lastAlertedPriceKey = "";
          pushDevPriceEvent(st, "info", `Цена ${prim.name || primaryId} вернулась к норме: ${prim.inRub.toFixed(2)} / ${prim.outRub.toFixed(2)} ₽.`);
        }
      }

      saveDevPriceMonitorState(st);
      updateTrayMenu();
      notifyPriceMonitorWindow();
      return getDevPricePayload();
    } catch (err) {
      st.lastError = (err && err.message) || "Ошибка сети";
      if (manual) {
        pushDevPriceEvent(st, "warn", `Не удалось обновить каталог RouterAI: ${st.lastError}`);
        saveDevPriceMonitorState(st);
      }
      notifyPriceMonitorWindow();
      return getDevPricePayload();
    } finally {
      priceMonitorChecking = false;
    }
  }

  function openPriceMonitorWindow() {
    const st = loadDevPriceMonitorState();
    if (st.hasUnreadAlert) {
      st.hasUnreadAlert = false;
      saveDevPriceMonitorState(st);
      updateTrayMenu();
    }
    if (priceMonitorWin && !priceMonitorWin.isDestroyed()) {
      bringWindowAboveEverything(priceMonitorWin, true);
      checkRouterAiPrices({ manual: false });
      return priceMonitorWin;
    }
    const cursor = screen.getCursorScreenPoint();
    const wa = screen.getDisplayNearestPoint(cursor).workArea;
    const w = Math.min(880, wa.width - 40);
    const h = Math.min(680, wa.height - 48);
    priceMonitorWin = new BrowserWindow({
      x: Math.round(wa.x + (wa.width - w) / 2),
      y: Math.round(wa.y + (wa.height - h) / 2),
      width: w,
      height: h,
      title: "Vektor AI",
      frame: false,
      thickFrame: false,
      transparent: true,
      backgroundColor: "#00000000",
      resizable: false,
      maximizable: false,
      fullscreenable: false,
      alwaysOnTop: false,
      hasShadow: false,
      show: false,
      icon: getAssetPath("icon.png"),
      webPreferences: {
        preload: path.join(appDir, "preload.js"),
        contextIsolation: true,
        nodeIntegration: false
      }
    });
    stripNativeWindowFrame(priceMonitorWin);
    priceMonitorWin.loadFile(path.join(appDir, "ui", "price-monitor.html"));
    priceMonitorWin.webContents.once("did-finish-load", () => {
      if (priceMonitorWin && !priceMonitorWin.isDestroyed()) {
        priceMonitorWin.webContents.send("init-payload", {
          theme: getAppConfig().theme || "aurora",
          squareFrames: Boolean(getAppConfig().squareFrames),
          appVersion: app.getVersion(),
          isDevReceiver: IS_DEV_LOG_RECEIVER
        });
        bringWindowAboveEverything(priceMonitorWin, false);
        checkRouterAiPrices({ manual: false });
      }
    });
    priceMonitorWin.on("closed", () => {
      priceMonitorWin = null;
    });
    return priceMonitorWin;
  }

  return {
    getPrimaryMonitoredModelId,
    syncPriceMonitorOnModelChange,
    getTrackedPriceModels,
    loadDevPriceMonitorState,
    saveDevPriceMonitorState,
    pushDevPriceEvent,
    getDevPricePayload,
    notifyPriceMonitorWindow,
    checkRouterAiPrices,
    openPriceMonitorWindow
  };
}

module.exports = { createPriceMonitor };
