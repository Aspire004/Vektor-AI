"use strict";

// helpers/tts-ipc.js — IPC-обработчики нейросетевой озвучки (Edge / RouterAI / Windows) и учёт расходов TTS.
const { ipcMain } = require("electron");
const ruGateways = require("./ru-gateways.js");

function createTtsIpc(ctx) {
  const {
    DEFAULT_DEEPSEEK_KEY,
    ttsEngine,
    getAppConfig,
    getRouterBalanceCache,
    getAmbientWin,
    createAmbientEngineWindow,
    openTtsPillWindow,
    closeTtsPillWindow,
    addBalanceHistoryEntry,
    fetchRouterBalance
  } = ctx;

  const activeTtsControllers = new Map(); // requestId -> { controller, sessionId }
  let ttsRouterSpendTimer = null;
  let ttsRouterSpendPending = null;

  function cancelTtsControllers({ requestId = "", sessionId = "" } = {}) {
    let cancelled = 0;
    const reqFilter = String(requestId || "").trim();
    const sessFilter = String(sessionId || "").trim();
    for (const [id, entry] of Array.from(activeTtsControllers.entries())) {
      const match = reqFilter
        ? id === reqFilter
        : (sessFilter ? entry.sessionId === sessFilter : true);
      if (match) {
        try { entry.controller.abort(); } catch (_) {}
        activeTtsControllers.delete(id);
        cancelled++;
      }
    }
    return cancelled;
  }

  async function flushTtsRouterSpendSync() {
    if (ttsRouterSpendTimer) {
      clearTimeout(ttsRouterSpendTimer);
      ttsRouterSpendTimer = null;
    }
    const pending = ttsRouterSpendPending;
    ttsRouterSpendPending = null;
    if (!pending || pending.phrases <= 0) return;
    try {
      const prevBal = typeof pending.startBalance === "number" ? pending.startBalance : getRouterBalanceCache().value;
      const res = await fetchRouterBalance(true);
      if (res && res.success && typeof res.balance === "number" && typeof prevBal === "number") {
        const diff = prevBal - res.balance;
        if (diff >= 0.0001) {
          addBalanceHistoryEntry({
            type: "spend",
            amount: diff,
            balanceAfter: res.balance,
            source: "desktop",
            action: "Озвучка речи (RouterAI TTS)",
            model: prettyModelName(pending.model),
            detail: `${pending.phrases} фраз (${pending.chars} симв.)`
          });
        }
      }
    } catch (_) {}
  }

  function recordTtsRouterSpendChunk(model, textLen, sessionId) {
    const m = String(model || ttsEngine.DEFAULT_ROUTER_MODEL);
    if (!ttsRouterSpendPending || ttsRouterSpendPending.model !== m) {
      if (ttsRouterSpendPending) flushTtsRouterSpendSync().catch(() => {});
      ttsRouterSpendPending = {
        startBalance: typeof getRouterBalanceCache().value === "number" ? getRouterBalanceCache().value : null,
        model: m,
        phrases: 0,
        chars: 0,
        sessionId: String(sessionId || "")
      };
    }
    ttsRouterSpendPending.phrases += 1;
    ttsRouterSpendPending.chars += Math.max(0, Number(textLen) || 0);
    if (ttsRouterSpendTimer) clearTimeout(ttsRouterSpendTimer);
    ttsRouterSpendTimer = setTimeout(() => {
      flushTtsRouterSpendSync().catch(() => {});
    }, 3500);
  }

  global.__vektorCancelAllTts = () => {
    try { cancelTtsControllers(); } catch (_) {}
    try { ttsEngine.closeWarmEdgeSocket(true); } catch (_) {}
    if (ttsRouterSpendTimer) {
      clearTimeout(ttsRouterSpendTimer);
      ttsRouterSpendTimer = null;
    }
  };

  function registerTtsIpc() {
    ipcMain.handle("tts-synthesize", async (_ev, payload = {}) => {
      const rawText = String((payload && payload.text) || "").trim();
      if (!rawText) {
        return { ok: false, aborted: false, fallbackToWindows: false, error: "Пустой текст" };
      }
      const text = rawText.slice(0, 1200);
      const engine = ["edge", "routerai", "windows", "live_audio"].includes(payload.engine)
        ? payload.engine
        : (["edge", "routerai", "windows"].includes(getAppConfig().ttsEngine) ? getAppConfig().ttsEngine : ttsEngine.DEFAULT_TTS_ENGINE);
      const voice = (typeof payload.voice === "string" && payload.voice.trim())
        ? payload.voice.trim()
        : (engine === "live_audio" ? (getAppConfig().companionAudioVoice || ttsEngine.DEFAULT_LIVE_AUDIO_VOICE) : (getAppConfig().ttsVoice || ttsEngine.DEFAULT_EDGE_VOICE));
      const routerModel = (typeof payload.routerModel === "string" && payload.routerModel.trim())
        ? payload.routerModel.trim().replace(/^routerai:/i, "")
        : (getAppConfig().ttsRouterModel || ttsEngine.DEFAULT_ROUTER_MODEL);
      const rawRouterVoice = (typeof payload.routerVoice === "string")
        ? payload.routerVoice.trim()
        : (typeof getAppConfig().ttsRouterVoice === "string" ? getAppConfig().ttsRouterVoice : "");
      const routerVoice = ttsEngine.resolveRouterVoiceForModel(routerModel, rawRouterVoice);
      const rate = ttsEngine.clampRate(payload.rate !== undefined ? payload.rate : getAppConfig().ttsRate);
      const reqId = String(payload.requestId || `tts_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`);
      const sessionId = String(payload.sessionId || "default");

      if (engine === "windows") {
        return { ok: false, aborted: false, fallbackToWindows: true, engineUsed: "windows", error: "" };
      }

      const controller = new AbortController();
      activeTtsControllers.set(reqId, { controller, sessionId });
      try {
        const gwCreds = ruGateways.resolveGatewayCredentials(getAppConfig(), DEFAULT_DEEPSEEK_KEY);
        const res = await ttsEngine.synthesizeSpeech({
          text,
          engine,
          voice,
          routerModel,
          routerVoice,
          apiKey: gwCreds.apiKey,
          gatewayId: gwCreds.id,
          audioSpeechUrl: gwCreds.meta.audioSpeechUrl,
          rate,
          signal: controller.signal
        });
        if (res && res.ok && Buffer.isBuffer(res.buffer) && res.buffer.length > 0) {
          if (res.engineUsed === "routerai" || res.engineUsed === "live_audio") {
            recordTtsRouterSpendChunk(res.model || (res.engineUsed === "live_audio" ? ttsEngine.LIVE_AUDIO_MODEL : routerModel), text.length, sessionId);
          }
          return {
            ok: true,
            audioBase64: res.buffer.toString("base64"),
            mime: res.mime || "audio/mpeg",
            engineUsed: res.engineUsed || engine,
            voice: res.voice || voice,
            requestedVoice: res.requestedVoice || voice,
            fallbackVoiceUsed: Boolean(res.fallbackVoiceUsed),
            model: res.model || "",
            elapsedMs: res.elapsedMs || 0
          };
        }
        return {
          ok: false,
          aborted: Boolean(res && res.aborted),
          fallbackToWindows: Boolean(res ? res.fallbackToWindows : true) && !(res && res.aborted),
          engineUsed: (res && res.engineUsed) || engine,
          error: (res && res.error) || "Не удалось синтезировать речь"
        };
      } catch (err) {
        const aborted = Boolean(controller.signal.aborted);
        return {
          ok: false,
          aborted,
          fallbackToWindows: !aborted,
          engineUsed: engine,
          error: aborted ? "Отменено" : ((err && err.message) || "Ошибка синтеза речи")
        };
      } finally {
        activeTtsControllers.delete(reqId);
      }
    });

    ipcMain.handle("tts-cancel", (_ev, payload = {}) => {
      const cancelled = cancelTtsControllers({
        requestId: payload && payload.requestId,
        sessionId: payload && payload.sessionId
      });
      return { ok: true, cancelled };
    });

    ipcMain.handle("tts-prewarm", async (_ev, { active = true } = {}) => {
      try {
        if (!active) {
          ttsEngine.closeWarmEdgeSocket(true);
          return { ok: true, warmed: false };
        }
        const eng = ["edge", "routerai", "windows"].includes(getAppConfig().ttsEngine) ? getAppConfig().ttsEngine : ttsEngine.DEFAULT_TTS_ENGINE;
        if (eng !== "edge") return { ok: true, warmed: false };
        const warmed = await ttsEngine.prewarmEdgeSocket(true);
        return { ok: true, warmed: Boolean(warmed) };
      } catch (_) {
        return { ok: false, warmed: false };
      }
    });

    ipcMain.handle("tts-synthesize-stream", async (ev, payload = {}) => {
      const sender = ev.sender;
      const rawText = String((payload && payload.text) || "").trim();
      const reqId = String((payload && payload.requestId) || `ttss_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`);
      const sessionId = String((payload && payload.sessionId) || "default");

      const emitStream = (data) => {
        if (sender && !sender.isDestroyed()) {
          try { sender.send("tts-stream-event", { requestId: reqId, sessionId, ...data }); } catch (_) {}
        }
      };

      if (!rawText) {
        const out = { ok: false, aborted: false, fallbackToWindows: false, error: "Пустой текст" };
        emitStream({ type: "end", ...out });
        return { requestId: reqId, ...out };
      }

      const text = rawText.slice(0, 1200);
      const engine = ["edge", "routerai", "windows", "live_audio"].includes(payload.engine)
        ? payload.engine
        : (["edge", "routerai", "windows"].includes(getAppConfig().ttsEngine) ? getAppConfig().ttsEngine : ttsEngine.DEFAULT_TTS_ENGINE);
      const voice = (typeof payload.voice === "string" && payload.voice.trim())
        ? payload.voice.trim()
        : (engine === "live_audio" ? (getAppConfig().companionAudioVoice || ttsEngine.DEFAULT_LIVE_AUDIO_VOICE) : (getAppConfig().ttsVoice || ttsEngine.DEFAULT_EDGE_VOICE));
      const routerModel = (typeof payload.routerModel === "string" && payload.routerModel.trim())
        ? payload.routerModel.trim().replace(/^routerai:/i, "")
        : (getAppConfig().ttsRouterModel || ttsEngine.DEFAULT_ROUTER_MODEL);
      const rawRouterVoice = (typeof payload.routerVoice === "string")
        ? payload.routerVoice.trim()
        : (typeof getAppConfig().ttsRouterVoice === "string" ? getAppConfig().ttsRouterVoice : "");
      const routerVoice = ttsEngine.resolveRouterVoiceForModel(routerModel, rawRouterVoice);
      const rate = ttsEngine.clampRate(payload.rate !== undefined ? payload.rate : getAppConfig().ttsRate);

      if (engine === "windows") {
        const out = { ok: false, aborted: false, fallbackToWindows: true, engineUsed: "windows", error: "" };
        emitStream({ type: "end", ...out });
        return { requestId: reqId, ...out };
      }

      const controller = new AbortController();
      activeTtsControllers.set(reqId, { controller, sessionId });
      try {
        const gwCreds = ruGateways.resolveGatewayCredentials(getAppConfig(), DEFAULT_DEEPSEEK_KEY);
        const res = await ttsEngine.synthesizeSpeechStream({
          text,
          engine,
          voice,
          routerModel,
          routerVoice,
          apiKey: gwCreds.apiKey,
          gatewayId: gwCreds.id,
          audioSpeechUrl: gwCreds.meta.audioSpeechUrl,
          rate,
          signal: controller.signal,
          onChunk: (buf, meta) => {
            if (controller.signal.aborted) return;
            emitStream({
              type: "chunk",
              chunkBase64: buf.toString("base64"),
              mime: (meta && meta.mime) || "audio/mpeg",
              chunkIndex: (meta && meta.chunkIndex) || 0
            });
          }
        });
        if (res && res.ok) {
          if (res.engineUsed === "routerai" || res.engineUsed === "live_audio") {
            recordTtsRouterSpendChunk(res.model || (res.engineUsed === "live_audio" ? ttsEngine.LIVE_AUDIO_MODEL : routerModel), text.length, sessionId);
          }
          const out = {
            ok: true,
            mime: res.mime || "audio/mpeg",
            engineUsed: res.engineUsed || engine,
            voice: res.voice || voice,
            requestedVoice: res.requestedVoice || voice,
            fallbackVoiceUsed: Boolean(res.fallbackVoiceUsed),
            prewarmed: Boolean(res.prewarmed),
            model: res.model || "",
            elapsedMs: res.elapsedMs || 0
          };
          emitStream({ type: "end", ...out });
          return { requestId: reqId, ...out };
        }
        const errOut = {
          ok: false,
          aborted: Boolean(res && res.aborted),
          fallbackToWindows: Boolean(res ? res.fallbackToWindows : true) && !(res && res.aborted),
          engineUsed: (res && res.engineUsed) || engine,
          error: (res && res.error) || "Не удалось синтезировать речь"
        };
        emitStream({ type: "end", ...errOut });
        return { requestId: reqId, ...errOut };
      } catch (err) {
        const aborted = Boolean(controller.signal.aborted);
        const errOut = {
          ok: false,
          aborted,
          fallbackToWindows: !aborted,
          engineUsed: engine,
          error: aborted ? "Отменено" : ((err && err.message) || "Ошибка потокового синтеза")
        };
        emitStream({ type: "end", ...errOut });
        return { requestId: reqId, ...errOut };
      } finally {
        activeTtsControllers.delete(reqId);
      }
    });

    ipcMain.handle("tts-list-options", async (_ev, { force = false } = {}) => {
      const gwCreds = ruGateways.resolveGatewayCredentials(getAppConfig(), DEFAULT_DEEPSEEK_KEY);
      const apiKey = gwCreds.apiKey;
      const hasRouterKey = Boolean(apiKey);
      let routerModels = [];
      try {
        routerModels = await ttsEngine.fetchRouterTtsCatalog(apiKey, Boolean(force));
      } catch (_) {}
      return {
        ok: true,
        edgeVoices: ttsEngine.EDGE_VOICES,
        routerPresets: ttsEngine.ROUTERAI_TTS_PRESETS,
        routerModels,
        liveAudioModel: ttsEngine.LIVE_AUDIO_MODEL,
        liveAudioVoices: ttsEngine.LIVE_AUDIO_VOICES,
        hasRouterKey,
        config: {
          ttsEngine: ["edge", "routerai", "windows"].includes(getAppConfig().ttsEngine) ? getAppConfig().ttsEngine : ttsEngine.DEFAULT_TTS_ENGINE,
          ttsVoice: getAppConfig().ttsVoice || ttsEngine.DEFAULT_EDGE_VOICE,
          ttsRouterModel: getAppConfig().ttsRouterModel || ttsEngine.DEFAULT_ROUTER_MODEL,
          ttsRouterVoice: typeof getAppConfig().ttsRouterVoice === "string" ? getAppConfig().ttsRouterVoice : ttsEngine.DEFAULT_ROUTER_VOICE,
          ttsRate: ttsEngine.clampRate(getAppConfig().ttsRate),
          companionVoiceEngine: ["live_audio", "chat_model"].includes(getAppConfig().companionVoiceEngine) ? getAppConfig().companionVoiceEngine : "live_audio",
          companionAudioVoice: ["ash", "coral", "alloy", "verse", "sage", "shimmer"].includes(getAppConfig().companionAudioVoice) ? getAppConfig().companionAudioVoice : ttsEngine.DEFAULT_LIVE_AUDIO_VOICE
        }
      };
    });

    // Фоновая озвучка выделенного текста через скрытое окно getAmbientWin() (не обрывается при закрытии тулбара)
    ipcMain.handle("speak-text-tts", async (_ev, { text = "" } = {}) => {
      const clean = String(text || "").replace(/\s+/g, " ").trim().slice(0, 6000);
      if (!clean) return { ok: false };
      try {
        cancelTtsControllers({ sessionId: "ambient-tts" });
        if (!getAmbientWin() || getAmbientWin().isDestroyed()) {
          createAmbientEngineWindow();
          await new Promise((resolve) => {
            if (!getAmbientWin() || getAmbientWin().isDestroyed()) return resolve();
            if (getAmbientWin().webContents.isLoading()) {
              getAmbientWin().webContents.once("did-finish-load", () => setTimeout(resolve, 120));
            } else {
              resolve();
            }
          });
        }
        if (getAmbientWin() && !getAmbientWin().isDestroyed()) {
          getAmbientWin().webContents.send("ambient-command", { type: "tts", text: clean });
          return { ok: true };
        }
      } catch (_) {}
      return { ok: false };
    });

    ipcMain.handle("stop-text-tts", () => {
      cancelTtsControllers({ sessionId: "ambient-tts" });
      closeTtsPillWindow();
      if (getAmbientWin() && !getAmbientWin().isDestroyed()) {
        try { getAmbientWin().webContents.send("ambient-command", { type: "tts-stop" }); } catch (_) {}
      }
      return { ok: true };
    });

    ipcMain.on("tts-state-changed", (_ev, { speaking = false } = {}) => {
      if (speaking) openTtsPillWindow();
      else closeTtsPillWindow();
    });
  }

  return {
    cancelTtsControllers,
    registerTtsIpc
  };
}

module.exports = { createTtsIpc };
