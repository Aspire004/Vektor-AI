"use strict";

// helpers/ai-stream-router.js — Движок стриминга ИИ (stream-start, stream-abort, get-model-capabilities, RouterAI/OpenAI/Gemini/Ollama).
const fs = require("fs");
const path = require("path");
const os = require("os");
const http = require("http");
const { app, ipcMain, nativeImage } = require("electron");

const agentToolsSchema = require(path.join(__dirname, "agent", "tools-schema.js"));
const agentModelAdapter = require(path.join(__dirname, "agent", "model-adapter.js"));
const agentContext = require(path.join(__dirname, "agent", "context.js"));
const agentPrompts = require(path.join(__dirname, "agent", "prompts.js"));
const ttsEngine = require(path.join(__dirname, "tts-engine.js"));
const apiLimits = require(path.join(__dirname, "api-limits.js"));
const { detectInstalledOfficeSuiteSync } = require(path.join(__dirname, "office-export.js"));
const { resolveOllamaNumCtx, optimizeOllamaChatImages } = require(path.join(__dirname, "ollama-manager.js"));
const ruGateways = require(path.join(__dirname, "ru-gateways.js"));

function resizeBase64ForLocalVision(b64, { maxDim = 1024, jpegQuality = 82 } = {}) {
  if (!nativeImage || typeof nativeImage.createFromBuffer !== "function" || !b64) return b64;
  try {
    const buf = Buffer.from(String(b64), "base64");
    if (!buf.length) return b64;
    let img = nativeImage.createFromBuffer(buf);
    if (!img || img.isEmpty()) return b64;
    const { width, height } = img.getSize();
    if (Math.max(width, height) > maxDim) {
      img = img.resize(width >= height ? { width: maxDim } : { height: maxDim });
      const jpegBuf = img.toJPEG(jpegQuality);
      return jpegBuf && jpegBuf.length ? jpegBuf.toString("base64") : b64;
    }
    if (String(b64).length > 480000) {
      const jpegBuf = img.toJPEG(jpegQuality);
      if (jpegBuf && jpegBuf.length > 0 && jpegBuf.length < buf.length) {
        return jpegBuf.toString("base64");
      }
    }
  } catch (_) {}
  return b64;
}

function registerAiStreamRouterIpc(ctx) {
  const {
    DEFAULT_DEEPSEEK_KEY,
    DEFAULT_DEEPSEEK_URL,
    DEFAULT_DEEPSEEK_MODEL,
    DEFAULT_GEMINI_KEY,
    DEFAULT_GEMINI_MODEL,
    EXPLAIN_SYSTEM_PROMPT,
    OCR_TRANSLATE_SYSTEM_PROMPT,
    OCR_EXPLAIN_SYSTEM_PROMPT,
    OCR_ASK_SYSTEM_PROMPT,
    OCR_LINK_SYSTEM_PROMPT,
    getAppConfig,
    activeStreams,
    getRouterBalanceCache,
    getRouterModelsCache,
    visionSidecarCache,
    agentProState,
    ollamaApiRef,
    saveConfig,
    addBreadcrumb,
    writeErrorLog,
    friendlyModelName,
    addBalanceHistoryEntry,
    describeDesktopSpend,
    fetchRouterBalance,
    getAgentProConfigNormalized,
    getShortModelDisplayName,
    getModelCapabilities,
    selectAgentProOrchestratorRoute,
    makeVisionSidecarCacheKey,
    describeImagesWithVisionSidecar,
    updateAgentProHud,
    recordApiLimitSuccess,
    recordApiLimit429,
    isLocalOllamaUrl,
    formatGoogleApiError,
    fetchRouterModelsCatalog
  } = ctx;

  // Стриминг ИИ (DeepSeek / RouterAI / Google Gemini API)
  ipcMain.on("stream-abort", (_ev, { streamId }) => {
    const ctrl = activeStreams.get(streamId);
    if (ctrl) ctrl.abort();
  });

  ipcMain.handle("get-model-capabilities", async (_ev, modelId) => {
    const appConfig = getAppConfig();
    const routerModelsCache = getRouterModelsCache();
    const id = String(modelId || appConfig.agentModel || DEFAULT_GEMINI_MODEL).trim();
    if (id.startsWith("routerai:") && (!routerModelsCache.items || routerModelsCache.items.length === 0)) {
      await Promise.race([
        fetchRouterModelsCatalog(false).catch(() => null),
        new Promise((r) => setTimeout(r, 2500))
      ]);
    }
    if (id.startsWith("custom:")) {
      const cid = id.slice("custom:".length);
      const cp = (Array.isArray(appConfig.customProviders) ? appConfig.customProviders : []).find((p) => p && p.id === cid);
      if (cp && isLocalOllamaUrl(cp.apiUrl) && cp.model) {
        await Promise.race([
          ollamaApiRef.inspectOllamaModel(cp.model).catch(() => null),
          new Promise((r) => setTimeout(r, 1500))
        ]);
      }
    }
    return { modelId: id, ...getModelCapabilities(id) };
  });

  ipcMain.on("stream-start", async (ev, payload) => {
    const appConfig = getAppConfig();
    const routerBalanceCache = getRouterBalanceCache();
    const routerModelsCache = getRouterModelsCache();
    const sender = ev.sender;
    const {
      streamId,
      mode,
      messages,
      model: requestedModel,
      pcAgentEnabled,
      agentProEnabled,
      companionVoiceMode,
      liveAudioMode,
      liveAudioVoice,
      workspaceDir
    } = payload || {};
    const controller = new AbortController();
    activeStreams.set(streamId, controller);

    const sendEv = (data) => {
      if (!sender.isDestroyed()) {
        try { sender.send("stream-event", { streamId, ...data }); } catch (_) {}
      }
    };

    const isLiveAudio = Boolean(mode === "agent" && companionVoiceMode && liveAudioMode);
    const validLiveAudioVoice = ["ash", "coral", "alloy", "verse", "sage", "shimmer"].includes(liveAudioVoice)
      ? liveAudioVoice
      : (["ash", "coral", "alloy", "verse", "sage", "shimmer"].includes(appConfig.companionAudioVoice) ? appConfig.companionAudioVoice : ttsEngine.DEFAULT_LIVE_AUDIO_VOICE);
    let effectiveModel = isLiveAudio ? `routerai:${ttsEngine.LIVE_AUDIO_MODEL}` : requestedModel;
    const apCfg = getAgentProConfigNormalized();
    let isLocalOllamaEarly = false;

    try {
      let effectiveMessages = Array.isArray(messages) ? messages : [];

      // Авто-оркестратор по умолчанию ВЫКЛЮЧЕН ("off"): работает строго выбранная пользователем модель (и никогда не подменяет liveAudio)
      if (!isLiveAudio && mode === "agent" && pcAgentEnabled && agentProEnabled && apCfg.orchestratorMode !== "off") {
        const orchRoute = selectAgentProOrchestratorRoute(requestedModel, effectiveMessages, apCfg);
        if (orchRoute && orchRoute.modelId) {
          effectiveModel = orchRoute.modelId;
          sendEv({ type: "route", role: orchRoute.role, model: orchRoute.modelId, modelLabel: orchRoute.modelLabel });
          if (agentProState.escRegistered) {
            updateAgentProHud({ text: `${orchRoute.role} (${orchRoute.modelLabel})` });
          }
        }
      }

      // Убеждаемся, что у нас есть метаданные выбранной RouterAI-модели (supportsTools / supportsVision / supportsTemperature / contextLength)
      if (String(effectiveModel || "").startsWith("routerai:") && (!routerModelsCache.items || routerModelsCache.items.length === 0)) {
        await Promise.race([
          fetchRouterModelsCatalog(false).catch(() => null),
          new Promise((r) => setTimeout(r, 2200))
        ]);
      }

      let ollamaEffectiveNumCtx = 8192;
      isLocalOllamaEarly = (() => {
        const rm = String(effectiveModel || "");
        if (!rm.startsWith("custom:")) return false;
        const cid = rm.slice("custom:".length);
        const cp = (Array.isArray(appConfig.customProviders) ? appConfig.customProviders : []).find((p) => p && p.id === cid);
        return Boolean(cp && /127\.0\.0\.1:11434|localhost:11434/i.test(String(cp.apiUrl || "")));
      })();
      if (isLocalOllamaEarly) {
        const cid = String(effectiveModel || "").slice("custom:".length);
        const cp = (Array.isArray(appConfig.customProviders) ? appConfig.customProviders : []).find((p) => p && p.id === cid);
        if (cp && cp.model) {
          const [olInfo, vramSnap] = await Promise.all([
            ollamaApiRef.inspectOllamaModel(cp.model).catch(() => null),
            ollamaApiRef.getOllamaVramSnapshot().catch(() => ({ vramTotalGb: 0, vramFreeGb: 0 }))
          ]);
          ollamaEffectiveNumCtx = resolveOllamaNumCtx({
            setting: appConfig.ollamaNumCtx || "auto",
            modelSizeGb: olInfo ? olInfo.sizeGb : 0,
            modelContextLength: olInfo ? olInfo.contextLength : 32768,
            vramTotalGb: vramSnap ? vramSnap.vramTotalGb : 0,
            vramFreeGb: vramSnap ? vramSnap.vramFreeGb : 0
          });
          ollamaApiRef.setResolvedOllamaNumCtx(cp.model, ollamaEffectiveNumCtx);
        }
      }

      const modelCaps = getModelCapabilities(effectiveModel);

      const isCustomProvider =
        mode === "agent" &&
        effectiveModel &&
        String(effectiveModel).startsWith("custom:");

      const isDirectGemini =
        mode === "agent" &&
        effectiveModel &&
        !String(effectiveModel).startsWith("routerai:") &&
        !isCustomProvider;

      const nowSysDt = new Date();
      const todaySysStr = `${String(nowSysDt.getDate()).padStart(2, "0")}.${String(nowSysDt.getMonth() + 1).padStart(2, "0")}.${nowSysDt.getFullYear()}`;
      const lastUserMsgForVoice = (() => {
        if (!companionVoiceMode || !Array.isArray(effectiveMessages) || !effectiveMessages.length) return null;
        for (let i = effectiveMessages.length - 1; i >= 0; i--) {
          if (effectiveMessages[i] && effectiveMessages[i].role === "user") return effectiveMessages[i];
        }
        return null;
      })();
      const lastUserTextForVoice = lastUserMsgForVoice ? String(lastUserMsgForVoice.text || "") : "";
      const hasDirectAudioInput = Boolean(lastUserMsgForVoice && lastUserMsgForVoice.inputAudio && lastUserMsgForVoice.inputAudio.data);
      const voiceNeedsPcTools = !companionVoiceMode || !pcAgentEnabled
        ? Boolean(pcAgentEnabled)
        : (isLiveAudio || hasDirectAudioInput
            ? true
            : /открой|закрой|сверни|разверни|окно|экран|запусти|выключи|перезагрузи|удали|создай|сохрани|файл|папк|проводник|браузер|сайт|ютуб|youtube|гугл|яндекс|поиск|найди|скачай|установи|кликни|нажми|введи|напечатай|скопируй|вставь|скрин|громкост|звук|музык|таймер|будильник|код|скрипт|игр|excel|word|docx|xlsx|pptx|блокнот|терминал|powershell|cmd|discord|telegram|chrome|edge|программ|приложен|переключи|покажи на экране|сделай/i.test(lastUserTextForVoice)
              || effectiveMessages.some((m) => m && (m.role === "tool" || (m.role === "user" && /\[РЕЗУЛЬТАТ С ПК/.test(String(m.text || ""))))));

      const useNativeTools = Boolean(mode === "agent" && pcAgentEnabled && voiceNeedsPcTools && modelCaps.supportsTools);
      const effectiveAgentPro = Boolean(agentProEnabled && modelCaps.supportsPro !== false);
      if (mode === "agent" && pcAgentEnabled && !modelCaps.supportsTools) {
        sendEv({ type: "capability_notice", supportsTools: false, model: effectiveModel });
      }

      const validWorkspaceDir = (() => {
        const ws = String(workspaceDir || "").trim();
        if (!ws) return "";
        try {
          if (fs.existsSync(ws) && fs.statSync(ws).isDirectory()) return path.resolve(ws);
        } catch (_) {}
        return "";
      })();
      const promptBaseCtx = {
        todayStr: todaySysStr,
        year: String(nowSysDt.getFullYear()),
        workspaceDir: validWorkspaceDir,
        paths: {
          desktop: app.getPath("desktop"),
          documents: app.getPath("documents"),
          downloads: app.getPath("downloads"),
          appData: process.env.APPDATA || path.join(os.homedir(), "AppData", "Roaming"),
          localAppData: process.env.LOCALAPPDATA || path.join(os.homedir(), "AppData", "Local")
        },
        office: detectInstalledOfficeSuiteSync(),
        permissionMode: appConfig && appConfig.agentPermissionMode === "turbo" ? "turbo" : "standard",
        autoOpenCreatedFiles: Boolean(appConfig && appConfig.autoOpenCreatedFiles),
        userProfile: appConfig && appConfig.userProfile,
        companionVoiceMode: Boolean(companionVoiceMode)
      };
      const chatOnlySysPrompt = agentPrompts.composeAgentSystemPrompt({
        ...promptBaseCtx,
        useTools: false,
        agentProEnabled: false
      });
      const agentSysPrompt = useNativeTools
        ? (isLocalOllamaEarly && !effectiveAgentPro
            ? agentPrompts.composeLocalLiteAgentSystemPrompt(promptBaseCtx)
            : agentPrompts.composeAgentSystemPrompt({
                ...promptBaseCtx,
                useTools: true,
                agentProEnabled: effectiveAgentPro
              }))
        : chatOnlySysPrompt;

      // Умная бюджетная компактизация ПОСЛЕ получения modelCaps.contextLength и agentSysPrompt
      if (mode === "agent") {
        effectiveMessages = agentContext.compactCanonicalContext(effectiveMessages, {
          contextLength: modelCaps.contextLength,
          systemPromptChars: agentSysPrompt.length,
          useTools: useNativeTools,
          toolsOverheadTokens: (isLocalOllamaEarly && useNativeTools && !effectiveAgentPro) ? 1200 : undefined,
          keepRecentSteps: 7
        });
      }

      // Авто-глаза (Vision Sidecar) для текстовых моделей без vision (и для user, и для tool-скриншотов!)
      if (mode === "agent" && apCfg.autoVisionEyes && !modelCaps.supportsVision && effectiveMessages.length > 0) {
        let lastImgIdx = -1;
        let lastImgs = [];
        for (let k = effectiveMessages.length - 1; k >= 0; k--) {
          const imgs = agentModelAdapter.extractMsgImages(effectiveMessages[k]);
          if (imgs.length > 0) {
            lastImgIdx = k;
            lastImgs = imgs;
            break;
          }
        }
        if (lastImgIdx !== -1 && lastImgs.length > 0) {
          const targetM = effectiveMessages[lastImgIdx];
          const visLabel = getShortModelDisplayName(apCfg.visionModel);
          const visIdForCache = String((apCfg && apCfg.visionModel) || "routerai:deepseek/deepseek-v4.1-flash-1214").replace(/^routerai:/i, "");
          const isCachedVis = visionSidecarCache.has(makeVisionSidecarCacheKey(visIdForCache, lastImgs));
          if (!isCachedVis) {
            sendEv({ type: "route", role: "👁 Vision-глаза", model: apCfg.visionModel, modelLabel: visLabel });
            if (agentProState.escRegistered) {
              updateAgentProHud({ text: `👁 Vision-глаза (${visLabel}) осматривают экран` });
            }
          }
          const hintTxt = targetM.role === "tool" ? String(targetM.content || "") : String(targetM.text || "");
          const visDesc = await describeImagesWithVisionSidecar(lastImgs, hintTxt, apCfg, controller.signal);
          if (controller.signal.aborted) {
            sendEv({ type: "aborted", fullText: "" });
            return;
          }
          effectiveMessages = effectiveMessages.map((m, idx) => {
            if (!m) return m;
            const copy = { ...m };
            delete copy.imageDataUrl;
            delete copy.images;
            if (idx === lastImgIdx && visDesc) {
              if (copy.role === "tool") {
                try {
                  const obj = JSON.parse(String(copy.content || "{}"));
                  if (obj && typeof obj === "object" && !Array.isArray(obj)) {
                    obj.vision_analysis = visDesc;
                    copy.content = JSON.stringify(obj);
                  } else {
                    copy.content = `${copy.content || ""}\n\n[👁 ВИЗУАЛЬНЫЙ АНАЛИЗ (${visLabel})]:\n${visDesc}`;
                  }
                } catch (_) {
                  copy.content = `${copy.content || ""}\n\n[👁 ВИЗУАЛЬНЫЙ АНАЛИЗ (${visLabel})]:\n${visDesc}`;
                }
              } else {
                copy.text = `${copy.text || ""}\n\n[👁 ВИЗУАЛЬНЫЙ АНАЛИЗ СКРИНШОТА (${visLabel})]:\n${visDesc}`;
              }
            }
            return copy;
          });
        } else {
          effectiveMessages = effectiveMessages.map((m) => {
            if (!m || (!m.imageDataUrl && !m.images)) return m;
            const copy = { ...m };
            delete copy.imageDataUrl;
            delete copy.images;
            return copy;
          });
        }
      }

      const extractPathHint = (tName, rawArgs) => {
        if (!rawArgs) return "";
        if (tName === "write_file" || tName === "edit_file" || tName === "read_file" || tName === "append_file" || tName === "verify_code") {
          const pm = String(rawArgs).match(/"path"\s*:\s*"([^"]{1,120})/);
          return pm ? pm[1] : "";
        }
        if (tName === "run_command") {
          const cm = String(rawArgs).match(/"command"\s*:\s*"([^"]{1,80})/);
          return cm ? cm[1] : "";
        }
        if (tName === "open_url" || tName === "fetch_url") {
          const um = String(rawArgs).match(/"url"\s*:\s*"([^"]{1,80})/);
          return um ? um[1] : "";
        }
        if (tName === "web_search") {
          const qm = String(rawArgs).match(/"query"\s*:\s*"([^"]{1,80})/);
          return qm ? qm[1] : "";
        }
        return "";
      };

      if (isDirectGemini) {
        const apiKey = (appConfig.geminiApiKey || "").trim() || DEFAULT_GEMINI_KEY;
        const geminiModel = String(effectiveModel).trim().replace(/^models\//i, "");
        const contents = agentModelAdapter.toGeminiContents(effectiveMessages, {
          targetModelId: effectiveModel,
          supportsVision: modelCaps.supportsVision,
          supportsAudioInput: modelCaps.supportsAudioInput,
          supportsTools: useNativeTools
        });

        const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(geminiModel)}:streamGenerateContent?alt=sse`;
        const callGemini = async (withSysInstruction) => {
          const reqBody = {
            contents: withSysInstruction
              ? contents
              : contents.map((c, idx) => idx === 0
                  ? { ...c, parts: [{ text: `${agentSysPrompt}\n\n---\n\n` }, ...c.parts] }
                  : c),
            generationConfig: {
              temperature: useNativeTools ? 0.15 : (companionVoiceMode ? 0.45 : 0.55),
              maxOutputTokens: companionVoiceMode && !useNativeTools ? 420 : 8192
            }
          };
          if (withSysInstruction && agentSysPrompt) {
            reqBody.systemInstruction = { parts: [{ text: agentSysPrompt }] };
          }
          if (useNativeTools) {
            reqBody.tools = agentToolsSchema.getToolsForGemini({ agentProEnabled });
            reqBody.toolConfig = { functionCallingConfig: { mode: "AUTO" } };
          }
          return await fetch(url, {
            method: "POST",
            signal: controller.signal,
            headers: { "Content-Type": "application/json", "X-goog-api-key": apiKey },
            body: JSON.stringify(reqBody)
          });
        };

        let resp = await callGemini(true);
        if (!resp.ok && resp.status === 400) {
          const firstErr = await resp.json().catch(() => null);
          const firstMsg = (firstErr && firstErr.error && firstErr.error.message) || "";
          if (/developer instruction is not enabled|systemInstruction/i.test(firstMsg)) {
            resp = await callGemini(false);
          } else {
            sendEv({ type: "error", error: formatGoogleApiError(firstMsg, geminiModel, 400) });
            return;
          }
        }

        if (!resp.ok) {
          const errJson = await resp.json().catch(() => null);
          const rawMsg = (errJson && errJson.error && errJson.error.message) || `Ошибка Gemini API (${resp.status})`;
          if (resp.status === 429 || apiLimits.isRateLimitErrorText(rawMsg)) {
            recordApiLimit429(requestedModel, rawMsg, resp.headers);
          }
          sendEv({ type: "error", error: formatGoogleApiError(rawMsg, geminiModel, resp.status) });
          return;
        }

        const reader = resp.body.getReader();
        const decoder = new TextDecoder("utf-8");
        const gemStreamStartedAt = Date.now();
        let gemSseChunks = 0;
        let buf = "";
        let fullText = "";
        let geminiTotalTokens = 0;
        let gemReasoningText = "";
        let gemLastThinkEmit = 0;
        let gemFinishReason = "";
        const geminiToolCalls = [];
        let gemCallSeq = 0;

        while (true) {
          const { done, value } = await reader.read();
          if (done || controller.signal.aborted) break;
          buf += decoder.decode(value, { stream: true });
          const lines = buf.split(/\r?\n/);
          buf = lines.pop() || "";
          for (const raw of lines) {
            const l = raw.trim();
            if (!l.startsWith("data:")) continue;
            let j = null;
            try {
              j = JSON.parse(l.slice(5).trim());
            } catch (_) {
              continue;
            }
            if (!j || typeof j !== "object") continue;
            gemSseChunks++;
            if (j.error) {
              const rawGemErr = j.error;
              const gemErrMsg = typeof rawGemErr === "string"
                ? rawGemErr
                : String(rawGemErr.message || rawGemErr.status || JSON.stringify(rawGemErr));
              const sseErr = new Error(formatGoogleApiError(gemErrMsg, geminiModel, Number(rawGemErr.code) || 500));
              sseErr._isSseMidStreamError = true;
              sseErr._sseErrorCode = String(rawGemErr.code || "");
              throw sseErr;
            }
            if (j.usageMetadata && typeof j.usageMetadata.totalTokenCount === "number") {
              geminiTotalTokens = j.usageMetadata.totalTokenCount;
            }
            const cand = j?.candidates?.[0];
            if (cand && cand.finishReason) gemFinishReason = String(cand.finishReason);
            const parts = cand?.content?.parts || [];
            for (const p of parts) {
              if (p && p.thought && p.text) {
                gemReasoningText += String(p.text);
                const now = Date.now();
                if (!fullText && geminiToolCalls.length === 0 && now - gemLastThinkEmit > 250) {
                  gemLastThinkEmit = now;
                  sendEv({ type: "thinking", estTokens: Math.max(1, Math.round(gemReasoningText.length / 3.8)) });
                }
              } else if (p && p.text) {
                fullText += p.text;
                sendEv({ type: "chunk", delta: p.text });
              } else if (p && p.functionCall && p.functionCall.name) {
                const argsStr = JSON.stringify(p.functionCall.args || {});
                const tc = {
                  id: `call_gem_${Date.now()}_${++gemCallSeq}`,
                  name: String(p.functionCall.name),
                  arguments: argsStr,
                  thoughtSignature: p.thoughtSignature || undefined
                };
                geminiToolCalls.push(tc);
                sendEv({
                  type: "tool_call_progress",
                  name: tc.name,
                  bytes: argsStr.length,
                  pathHint: extractPathHint(tc.name, argsStr)
                });
              }
            }
          }
        }

        if (!geminiTotalTokens) {
          geminiTotalTokens = Math.max(10, Math.round((fullText.length + JSON.stringify(contents).length * 0.25) / 4));
        }
        recordApiLimitSuccess(requestedModel, { tokensTotal: geminiTotalTokens, headers: resp.headers });

        const gemFinalText = fullText.trim();
        const gemDurationMs = Date.now() - gemStreamStartedAt;
        const gemReasoningChars = gemReasoningText.length;
        const gemReasoningTokensEst = gemReasoningChars > 0 ? Math.max(1, Math.round(gemReasoningChars / 3.8)) : 0;
        const gemDiag = {
          finishReason: gemFinishReason,
          durationMs: gemDurationMs,
          sseChunks: gemSseChunks,
          reasoningChars: gemReasoningChars,
          reasoningTokensEst: gemReasoningTokensEst,
          usageTokens: geminiTotalTokens,
          autoRetriedReason: ""
        };
        if (!gemFinalText && !geminiToolCalls.length && gemReasoningChars > 0) {
          gemDiag.reasoningTail = gemReasoningText.slice(-260).replace(/\s+/g, " ").trim();
        }

        if (controller.signal.aborted) {
          sendEv({ type: "aborted", fullText: gemFinalText, toolCalls: [], modelId: effectiveModel, ...gemDiag });
        } else {
          if (!gemFinalText && !geminiToolCalls.length) {
            try {
              addBreadcrumb("stream:empty", `${effectiveModel}: dur=${Math.round(gemDurationMs / 1000)}s finish=${gemFinishReason || "-"} rTok=${gemReasoningTokensEst}`);
            } catch (_) {}
            writeErrorLog({
              source: "desktop",
              context: "stream:empty",
              message: `Empty response from ${effectiveModel} (finishReason=${gemFinishReason || "none"}, reasoningTokensEst=${gemReasoningTokensEst})`,
              extra: { model: effectiveModel, mode: mode || "chat", ...gemDiag }
            });
          }
          sendEv({ type: "done", fullText: gemFinalText, toolCalls: geminiToolCalls, modelId: effectiveModel, ...gemDiag });
        }
        sendEv({ type: "cost", cost: 0, provider: "Google API" });
        return;
      }

      // RouterAI / Polza.ai / AITunnel или пользовательский OpenAI-совместимый провайдер (OpenRouter / OpenAI / Groq / Ollama и др.)
      const beforeVal = routerBalanceCache.value;
      const gwCreds = ruGateways.resolveGatewayCredentials(appConfig, DEFAULT_DEEPSEEK_KEY, DEFAULT_DEEPSEEK_URL);
      let apiKey = gwCreds.apiKey;
      let apiUrl = gwCreds.apiUrl;
      let fallbackChatUrl = gwCreds.fallbackApiUrl || "";
      let activeGwMeta = gwCreds.meta;
      let model = ruGateways.normalizeModelIdForGateway((appConfig.deepseekModel || DEFAULT_DEEPSEEK_MODEL).trim(), gwCreds.id);
      let isCustomNow = false;
      let customProviderName = "";

      if (isCustomProvider) {
        const cid = String(effectiveModel).slice("custom:".length);
        const cp = (appConfig.customProviders || []).find((x) => x.id === cid);
        if (!cp || !cp.apiUrl || !cp.model) {
          sendEv({ type: "error", error: "Выбранный пользовательский ИИ-провайдер не найден или удалён. Выберите модель в списке." });
          return;
        }
        isCustomNow = true;
        customProviderName = cp.name || "Свой ИИ";
        apiKey = String(cp.apiKey || "").trim();
        apiUrl = String(cp.apiUrl || "").trim();
        fallbackChatUrl = "";
        model = String(cp.model || "").trim();
      } else if (mode === "agent" && effectiveModel && String(effectiveModel).startsWith("routerai:")) {
        model = ruGateways.normalizeModelIdForGateway(String(effectiveModel).slice("routerai:".length), gwCreds.id);
      }

      if (!isCustomNow && !apiKey) {
        sendEv({
          type: "error",
          errorCode: "ROUTERAI_KEY_MISSING",
          error: `Для работы ИИ-функций нужно привязать API-ключ ${activeGwMeta.name} (раздел «Агрегаторы ИИ», работает в РФ без VPN).`
        });
        return;
      }

      const sysPrompt =
        mode === "ocr_translate"
          ? OCR_TRANSLATE_SYSTEM_PROMPT
          : mode === "ocr_explain"
            ? OCR_EXPLAIN_SYSTEM_PROMPT
            : mode === "ocr_ask"
              ? OCR_ASK_SYSTEM_PROMPT
              : mode === "ocr_link"
              ? OCR_LINK_SYSTEM_PROMPT
              : mode === "agent"
                ? agentSysPrompt
                : EXPLAIN_SYSTEM_PROMPT;

      const openAiMessages = agentModelAdapter.toOpenAIChatMessages(effectiveMessages, {
        systemPrompt: sysPrompt,
        targetModelId: effectiveModel,
        supportsVision: modelCaps.supportsVision,
        supportsAudioInput: isLiveAudio || modelCaps.supportsAudioInput,
        supportsTools: useNativeTools
      });

      const reqHeaders = {
        "Content-Type": "application/json",
        Accept: "text/event-stream"
      };
      if (apiKey) reqHeaders.Authorization = `Bearer ${apiKey}`;

      const isLocalOllamaUrl = isCustomNow && /127\.0\.0\.1:11434|localhost:11434/i.test(String(apiUrl || ""));

      // Для локальной Ollama используем родной /api/chat с увеличенным num_ctx: 8192
      // (чтобы thinking-модели вроде qwen3-vl:8b не упирались в дефолтный лимит 4096 и не обрывались!)
      if (isLocalOllamaUrl) {
        const ollamaChatUrl = String(apiUrl).replace(/\/v1\/chat\/completions\/?$/i, "/api/chat");
        let ollamaMessages = agentModelAdapter.toOllamaChatMessages(effectiveMessages, {
          systemPrompt: sysPrompt,
          supportsVision: modelCaps.supportsVision,
          supportsTools: useNativeTools
        });
        if (modelCaps.supportsVision) {
          ollamaMessages = optimizeOllamaChatImages(ollamaMessages, {
            maxDim: 1024,
            jpegQuality: 82,
            resizeBase64Fn: resizeBase64ForLocalVision
          });
        }

        const effCtx = ollamaEffectiveNumCtx || 8192;
        sendEv({ type: "ollama_ctx", numCtx: effCtx, modelId: effectiveModel });
        const effPredict = Math.min(mode === "agent" ? 4096 : 2048, Math.max(1024, Math.floor(effCtx * 0.45)));
        const ollamaReqBody = {
          model,
          stream: true,
          messages: ollamaMessages,
          options: {
            num_ctx: effCtx,
            num_predict: effPredict,
            temperature: mode === "ocr_translate" || mode === "ocr_link" ? 0.2 : 0.55
          }
        };
        if (useNativeTools) {
          ollamaReqBody.tools = effectiveAgentPro
            ? agentToolsSchema.getToolsForOpenAI({ agentProEnabled: true })
            : agentToolsSchema.getToolsForOllamaLite();
        }
        if (modelCaps.supportsReasoning) {
          ollamaReqBody.think = appConfig.ollamaThinkMode === "on";
        }

        let oResp = await fetch(ollamaChatUrl, {
          method: "POST",
          signal: controller.signal,
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(ollamaReqBody)
        });
        for (let retryIdx = 0; retryIdx < 2 && !oResp.ok && oResp.status === 400; retryIdx++) {
          const errTxtFirst = await oResp.text().catch(() => "");
          if (ollamaReqBody.think !== undefined && /think/i.test(errTxtFirst)) {
            delete ollamaReqBody.think;
          } else if (ollamaReqBody.tools !== undefined && /tool/i.test(errTxtFirst)) {
            delete ollamaReqBody.tools;
            sendEv({ type: "capability_notice", supportsTools: false, model: effectiveModel });
          } else {
            sendEv({ type: "error", error: errTxtFirst || `Ollama ответила HTTP ${oResp.status}` });
            return;
          }
          oResp = await fetch(ollamaChatUrl, {
            method: "POST",
            signal: controller.signal,
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(ollamaReqBody)
          });
        }
        if (!oResp.ok || !oResp.body) {
          const errTxt = await oResp.text().catch(() => "");
          const isCloudTag = /(^|[-:])cloud$/i.test(String(model || ""));
          let friendlyErr = errTxt || `Ollama ответила HTTP ${oResp.status}`;
          if (isCloudTag && (oResp.status === 401 || /unauthorized|sign\s*in/i.test(errTxt))) {
            friendlyErr = "Для работы облачной модели Ollama Cloud нужно войти в аккаунт Ollama (в окне Ollama → Sign in или командой «ollama signin» в терминале), затем повторите запрос.";
          } else if (isCloudTag && (oResp.status === 429 || /limit|quota|upgrade|too many/i.test(errTxt))) {
            friendlyErr = "Достигнут лимит тарифа Ollama Cloud для этой модели. Подождите сброса лимита, выберите локальную модель или RouterAI.";
          }
          sendEv({ type: "error", error: friendlyErr });
          return;
        }
        const reader = oResp.body.getReader();
        const decoder = new TextDecoder("utf-8");
        let buf = "";
        let fullText = "";
        let thinkChars = 0;
        let lastThinkEmit = 0;
        let evalTokens = 0;
        let promptTokens = 0;
        let evalDurationNs = 0;
        const ollamaToolCalls = [];
        let olCallSeq = 0;

        while (true) {
          const { done, value } = await reader.read();
          if (done || controller.signal.aborted) break;
          buf += decoder.decode(value, { stream: true });
          const lines = buf.split(/\r?\n/);
          buf = lines.pop() || "";
          for (const raw of lines) {
            const l = raw.trim();
            if (!l) continue;
            try {
              const parsed = JSON.parse(l);
              if (parsed.error) throw new Error(parsed.error);
              if (parsed.prompt_eval_count) promptTokens = Number(parsed.prompt_eval_count) || 0;
              if (parsed.eval_count) evalTokens = Number(parsed.eval_count) || 0;
              if (parsed.eval_duration) evalDurationNs = Number(parsed.eval_duration) || 0;
              const msg = parsed.message || {};
              if (msg.thinking) {
                thinkChars += String(msg.thinking).length;
                const now = Date.now();
                if (!fullText && ollamaToolCalls.length === 0 && now - lastThinkEmit > 250) {
                  lastThinkEmit = now;
                  sendEv({ type: "thinking", estTokens: Math.max(1, Math.round(thinkChars / 3.6)) });
                }
              }
              if (Array.isArray(msg.tool_calls) && msg.tool_calls.length) {
                for (const tc of msg.tool_calls) {
                  if (!tc) continue;
                  const fn = tc.function || {};
                  const name = String(fn.name || tc.name || "").trim();
                  if (!name) continue;
                  const id = String(tc.id || `call_ol_${Date.now()}_${++olCallSeq}`);
                  const rawArgs = fn.arguments !== undefined ? fn.arguments : tc.arguments;
                  const argsStr = typeof rawArgs === "string" ? rawArgs : JSON.stringify(rawArgs && typeof rawArgs === "object" ? rawArgs : {});
                  ollamaToolCalls.push({ id, name, arguments: argsStr });
                  sendEv({ type: "tool_call_progress", name, id });
                }
              }
              if (msg.content) {
                fullText += msg.content;
                sendEv({ type: "chunk", delta: msg.content });
              }
            } catch (pe) {
              if (pe && pe.message && !/JSON/i.test(pe.message)) throw pe;
            }
          }
        }

        // 1-кратный безопасный автоповтор, если локальная модель вернула пустой ответ без tool_calls
        if (!controller.signal.aborted && !fullText.trim() && ollamaToolCalls.length === 0) {
          try {
            const retryBody = { ...ollamaReqBody, stream: false, think: false, options: { ...(ollamaReqBody.options || {}), temperature: 0.3 } };
            const r2 = await fetch(ollamaChatUrl, {
              method: "POST",
              signal: controller.signal,
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify(retryBody)
            });
            if (r2.ok) {
              const j2 = await r2.json().catch(() => null);
              const m2 = j2 && j2.message;
              if (m2 && Array.isArray(m2.tool_calls) && m2.tool_calls.length) {
                for (const tc of m2.tool_calls) {
                  if (!tc) continue;
                  const fn = tc.function || {};
                  const name = String(fn.name || tc.name || "").trim();
                  if (!name) continue;
                  const id = String(tc.id || `call_ol_${Date.now()}_${++olCallSeq}`);
                  const rawArgs = fn.arguments !== undefined ? fn.arguments : tc.arguments;
                  const argsStr = typeof rawArgs === "string" ? rawArgs : JSON.stringify(rawArgs && typeof rawArgs === "object" ? rawArgs : {});
                  ollamaToolCalls.push({ id, name, arguments: argsStr });
                  sendEv({ type: "tool_call_progress", name, id });
                }
              }
              if (m2 && m2.content) {
                fullText = String(m2.content);
                sendEv({ type: "chunk", delta: fullText });
              }
              if (j2 && j2.prompt_eval_count) promptTokens = Number(j2.prompt_eval_count) || promptTokens;
              if (j2 && j2.eval_count) evalTokens = Number(j2.eval_count) || evalTokens;
              if (j2 && j2.eval_duration) evalDurationNs = Number(j2.eval_duration) || evalDurationNs;
            }
          } catch (_) {}
        }

        const tps = evalTokens > 0 && evalDurationNs > 0 ? +(evalTokens / (evalDurationNs / 1e9)).toFixed(1) : 0;
        if (controller.signal.aborted) {
          sendEv({ type: "aborted", fullText: fullText.trim(), toolCalls: [], modelId: effectiveModel });
        } else {
          sendEv({
            type: "done",
            fullText: fullText.trim(),
            toolCalls: ollamaToolCalls,
            modelId: effectiveModel,
            ollamaStats: {
              promptTokens,
              evalTokens,
              totalTokens: promptTokens + evalTokens,
              tps,
              numCtx: effCtx
            }
          });
        }
        const approxTok = evalTokens || Math.max(10, Math.round(fullText.length / 4));
        recordApiLimitSuccess(requestedModel, { tokensTotal: approxTok, headers: oResp.headers });
        sendEv({ type: "cost", cost: 0, provider: customProviderName || "Ollama (локально)" });
        return;
      }

      const runResponsesApiStream = async (responsesUrl) => {
        const { instructions, input: inputItems } = agentModelAdapter.toOpenAIResponsesInput(effectiveMessages, {
          systemPrompt: sysPrompt,
          supportsVision: modelCaps.supportsVision,
          supportsTools: useNativeTools
        });
        const rBody = {
          model,
          stream: true,
          input: inputItems,
          max_output_tokens: mode === "agent" ? 16384 : 3000
        };
        if (instructions) rBody.instructions = instructions;
        if (useNativeTools) {
          rBody.tools = agentToolsSchema.getToolsForResponsesApi({ agentProEnabled });
          rBody.tool_choice = "auto";
        }

        const rResp = await fetch(responsesUrl, {
          method: "POST",
          signal: controller.signal,
          headers: reqHeaders,
          body: JSON.stringify(rBody)
        });
        if (!rResp.ok) {
          const rErr = await rResp.json().catch(() => null);
          const rMsg = (rErr && rErr.error && (rErr.error.message || rErr.error)) || `Ошибка Responses API (${rResp.status})`;
          const rMsgStr = typeof rMsg === "string" ? rMsg : JSON.stringify(rMsg);
          if (isCustomNow && (rResp.status === 429 || rResp.status === 413 || apiLimits.isRateLimitErrorText(rMsgStr))) recordApiLimit429(requestedModel, rMsgStr, rResp.headers);
          writeErrorLog({ source: "desktop", context: `api-responses-http:${rResp.status}:${mode || "chat"}`, message: rMsgStr, extra: { status: rResp.status, model } });
          sendEv({ type: "error", error: rMsgStr });
          return;
        }
        const rReader = rResp.body.getReader();
        const rDecoder = new TextDecoder("utf-8");
        let rBuf = "";
        let rFull = "";
        let rUsageTokens = 0;
        let rThinkChars = 0;
        let rLastThinkEmit = 0;
        const rCallsById = new Map();
        let rLastProgEmit = 0;
        while (true) {
          const { done, value } = await rReader.read();
          if (done || controller.signal.aborted) break;
          rBuf += rDecoder.decode(value, { stream: true });
          const lines = rBuf.split(/\r?\n/);
          rBuf = lines.pop() || "";
          for (const raw of lines) {
            const l = raw.trim();
            if (!l || !l.startsWith("data:")) continue;
            const d = l.slice(5).trim();
            if (!d || d === "[DONE]") continue;
            try {
              const ev = JSON.parse(d);
              const evType = String((ev && ev.type) || "");
              if (evType === "response.output_text.delta" && typeof ev.delta === "string" && ev.delta) {
                rFull += ev.delta;
                sendEv({ type: "chunk", delta: ev.delta });
              } else if ((evType === "response.reasoning_summary_text.delta" || evType === "response.reasoning.delta") && typeof ev.delta === "string") {
                rThinkChars += ev.delta.length;
                const now = Date.now();
                if (!rFull && now - rLastThinkEmit > 250) {
                  rLastThinkEmit = now;
                  sendEv({ type: "thinking", estTokens: Math.max(1, Math.round(rThinkChars / 3.6)) });
                }
              } else if (evType === "response.output_item.added" && ev.item && ev.item.type === "function_call") {
                const key = String(ev.item.id || ev.item.call_id || `fc_${rCallsById.size}`);
                rCallsById.set(key, {
                  id: String(ev.item.call_id || ev.item.id || `call_resp_${rCallsById.size + 1}`),
                  name: String(ev.item.name || ""),
                  arguments: String(ev.item.arguments || "")
                });
              } else if (evType === "response.function_call_arguments.delta" && typeof ev.delta === "string") {
                const key = String(ev.item_id || "");
                const cur = rCallsById.get(key);
                if (cur) {
                  cur.arguments += ev.delta;
                  const now = Date.now();
                  if (now - rLastProgEmit > 220) {
                    rLastProgEmit = now;
                    sendEv({ type: "tool_call_progress", name: cur.name, bytes: cur.arguments.length, pathHint: extractPathHint(cur.name, cur.arguments) });
                  }
                }
              } else if (evType === "response.output_item.done" && ev.item && ev.item.type === "function_call") {
                const key = String(ev.item.id || ev.item.call_id || `fc_${rCallsById.size}`);
                rCallsById.set(key, {
                  id: String(ev.item.call_id || ev.item.id || `call_resp_${rCallsById.size + 1}`),
                  name: String(ev.item.name || ""),
                  arguments: String(ev.item.arguments || "{}")
                });
              } else if (evType === "response.completed" && ev.response) {
                if (ev.response.usage && typeof ev.response.usage.total_tokens === "number") {
                  rUsageTokens = ev.response.usage.total_tokens;
                }
                if (!rFull && Array.isArray(ev.response.output)) {
                  const fallbackTxt = ev.response.output
                    .flatMap((o) => (Array.isArray(o && o.content) ? o.content : []))
                    .map((c) => (c && typeof c.text === "string" ? c.text : ""))
                    .join("");
                  if (fallbackTxt) {
                    rFull = fallbackTxt;
                    sendEv({ type: "chunk", delta: fallbackTxt });
                  }
                }
              } else if (evType === "response.failed" || evType === "error") {
                const em = (ev.error && (ev.error.message || ev.error)) || (ev.response && ev.response.error && ev.response.error.message) || "Ошибка Responses API";
                throw new Error(typeof em === "string" ? em : JSON.stringify(em));
              }
            } catch (pe) {
              if (pe && pe.message && !/JSON/i.test(pe.message)) throw pe;
            }
          }
        }
        const finalOut = rFull.trim();
        const rToolCalls = Array.from(rCallsById.values()).filter((tc) => tc && tc.name);
        if (controller.signal.aborted) {
          sendEv({ type: "aborted", fullText: finalOut, toolCalls: [], modelId: effectiveModel });
        } else {
          sendEv({ type: "done", fullText: finalOut, toolCalls: rToolCalls, modelId: effectiveModel });
        }
        const approxTok = rUsageTokens || Math.max(10, Math.round(rFull.length / 4));
        recordApiLimitSuccess(requestedModel, { tokensTotal: approxTok, headers: rResp.headers });
        sendEv({ type: "cost", cost: 0, provider: customProviderName || "Свой API (Responses)" });
      };

      if (isCustomNow && /\/responses(?:\?|$)/i.test(apiUrl)) {
        await runResponsesApiStream(apiUrl);
        return;
      }

      const openAiTools = useNativeTools ? agentToolsSchema.getToolsForOpenAI({ agentProEnabled }) : null;
      const fallbackSysPrompt = mode === "agent" ? chatOnlySysPrompt : sysPrompt;
      const isRouterAiUrl = !isCustomNow && ruGateways.isKnownRuGatewayUrl(apiUrl);
      const supportsGwReasoningParam = !isCustomNow && Boolean(activeGwMeta && activeGwMeta.supportsReasoningParam);
      const buildChatReqBody = (withTools, allowReasoningParam = true, opts = {}) => {
        const { forceMinimalReasoning = false, allowStreamOptions = true } = opts || {};
        const body = {
          model,
          stream: true,
          messages: withTools
            ? openAiMessages
            : agentModelAdapter.toOpenAIChatMessages(effectiveMessages, {
                systemPrompt: fallbackSysPrompt,
                targetModelId: effectiveModel,
                supportsVision: modelCaps.supportsVision,
                supportsAudioInput: isLiveAudio || modelCaps.supportsAudioInput,
                supportsTools: false
              }),
          max_tokens: companionVoiceMode ? (voiceNeedsPcTools ? 4096 : 420) : (mode === "agent" ? 16384 : 3000)
        };
        if (allowStreamOptions && isRouterAiUrl) {
          body.stream_options = { include_usage: true };
        }
        if (isLiveAudio) {
          body.modalities = ["text", "audio"];
          body.audio = { voice: validLiveAudioVoice, format: "pcm16" };
        }
        if (modelCaps.supportsTemperature !== false) {
          body.temperature = mode === "ocr_translate" || mode === "ocr_link"
            ? 0.2
            : (withTools ? 0.15 : (companionVoiceMode ? 0.45 : 0.55));
        }
        if (withTools && openAiTools && openAiTools.length) {
          body.tools = openAiTools;
          body.tool_choice = "auto";
        }
        // Отключаем/минимизируем reasoning в живом диалоге или при авто-ретрае после зацикливания (сохраняя tools!)
        const wantMinimalReasoning = Boolean(
          forceMinimalReasoning ||
          (companionVoiceMode && !isLiveAudio && (!voiceNeedsPcTools || hasDirectAudioInput))
        );
        if (allowReasoningParam && supportsGwReasoningParam && wantMinimalReasoning) {
          const rPatch = agentModelAdapter.buildCompanionReasoningParam({
            modelId: model,
            supportsReasoning: Boolean(modelCaps.supportsReasoning || forceMinimalReasoning),
            supportsReasoningParam: Boolean(modelCaps.supportsReasoningParam || forceMinimalReasoning),
            isLiveAudio
          });
          if (rPatch) body.reasoning = rPatch;
        }
        return body;
      };

      const REASONING_EMPTY_CHAR_CAP = agentProEnabled ? 56000 : 36000;
      const REASONING_EMPTY_TIMEOUT_MS = 45000;
      const SSE_IDLE_TIMEOUT_MS = 45000;

      const runOpenAiAttempt = async ({ withTools, forceMinimalReasoning = false }) => {
        const attemptCtrl = new AbortController();
        const onUserAbort = () => {
          try { attemptCtrl.abort(); } catch (_) {}
        };
        if (controller.signal.aborted) {
          onUserAbort();
        } else {
          controller.signal.addEventListener("abort", onUserAbort, { once: true });
        }

        const streamStartedAt = Date.now();
        let sseChunkCount = 0;
        let reasoningText = "";
        let reasoningFirstAt = 0;
        let lastLoopCheckLen = 0;
        let attemptAbortReason = "";
        let idleTimer = null;
        let lastIdleResetAt = 0;
        let curWithTools = Boolean(withTools);
        let curAllowReasoning = true;
        let curAllowStreamOptions = true;

        const clearIdleTimer = () => {
          if (idleTimer) {
            clearTimeout(idleTimer);
            idleTimer = null;
          }
        };
        const resetIdleTimer = (force = false) => {
          const now = Date.now();
          if (!force && idleTimer && now - lastIdleResetAt < 1000) return;
          lastIdleResetAt = now;
          clearIdleTimer();
          idleTimer = setTimeout(() => {
            if (!controller.signal.aborted && !attemptCtrl.signal.aborted) {
              attemptAbortReason = "idle_timeout";
              try { attemptCtrl.abort(); } catch (_) {}
            }
          }, SSE_IDLE_TIMEOUT_MS);
        };

        try {
          resetIdleTimer(true);
          let curReqBody = buildChatReqBody(curWithTools, curAllowReasoning, {
            forceMinimalReasoning,
            allowStreamOptions: curAllowStreamOptions
          });
          let resp;
          try {
            resp = await fetch(apiUrl, {
              method: "POST",
              signal: attemptCtrl.signal,
              headers: reqHeaders,
              body: JSON.stringify(curReqBody)
            });
          } catch (netErr) {
            if (fallbackChatUrl && !attemptCtrl.signal.aborted) {
              apiUrl = fallbackChatUrl;
              resp = await fetch(apiUrl, {
                method: "POST",
                signal: attemptCtrl.signal,
                headers: reqHeaders,
                body: JSON.stringify(curReqBody)
              });
            } else {
              throw netErr;
            }
          }

          if (!resp.ok && resp.status === 400 && curReqBody.stream_options) {
            const probeErrS = await resp.clone().json().catch(() => null);
            const probeMsgS = String((probeErrS && probeErrS.error && (probeErrS.error.message || probeErrS.error)) || "");
            if (/stream_options|include_usage|unknown.*param|unrecognized|extra_forbidden/i.test(probeMsgS)) {
              curAllowStreamOptions = false;
              curReqBody = buildChatReqBody(curWithTools, curAllowReasoning, {
                forceMinimalReasoning,
                allowStreamOptions: false
              });
              resetIdleTimer(true);
              resp = await fetch(apiUrl, {
                method: "POST",
                signal: attemptCtrl.signal,
                headers: reqHeaders,
                body: JSON.stringify(curReqBody)
              });
            }
          }

          if (!resp.ok && resp.status === 400 && curReqBody.reasoning) {
            const probeErrR = await resp.clone().json().catch(() => null);
            const probeMsgR = String((probeErrR && probeErrR.error && (probeErrR.error.message || probeErrR.error)) || "");
            if (/reasoning|unsupported|unknown.*param|unrecognized/i.test(probeMsgR)) {
              curAllowReasoning = false;
              curReqBody = buildChatReqBody(curWithTools, false, {
                forceMinimalReasoning,
                allowStreamOptions: curAllowStreamOptions
              });
              resetIdleTimer(true);
              resp = await fetch(apiUrl, {
                method: "POST",
                signal: attemptCtrl.signal,
                headers: reqHeaders,
                body: JSON.stringify(curReqBody)
              });
            }
          }

          if (!resp.ok && curWithTools && resp.status === 400) {
            const probeErr = await resp.clone().json().catch(() => null);
            const probeMsg = String((probeErr && probeErr.error && (probeErr.error.message || probeErr.error)) || "");
            if (/tool[_\s-]?use|tools?\b.*not\s+support|function\s+call.*not\s+support|unsupported.*tools/i.test(probeMsg)) {
              sendEv({ type: "capability_notice", supportsTools: false, model: effectiveModel });
              curWithTools = false;
              curAllowReasoning = false;
              curReqBody = buildChatReqBody(false, false, {
                forceMinimalReasoning,
                allowStreamOptions: curAllowStreamOptions
              });
              resetIdleTimer(true);
              resp = await fetch(apiUrl, {
                method: "POST",
                signal: attemptCtrl.signal,
                headers: reqHeaders,
                body: JSON.stringify(curReqBody)
              });
            }
          }

          if (!resp.ok) {
            clearIdleTimer();
            const errData = await resp.json().catch(() => null);
            const msg =
              (errData && errData.error && (errData.error.message || errData.error)) ||
              `Ошибка сервера (${resp.status})`;
            const msgStr = typeof msg === "string" ? msg : JSON.stringify(msg);
            // Авто-переключение на OpenAI Responses API (/v1/responses), если провайдер отключил /v1/chat/completions
            if (isCustomNow && /\/v1\/responses|responses\s+api/i.test(msgStr) && /\/chat\/completions(?:\?|$)/i.test(apiUrl)) {
              const autoResponsesUrl = apiUrl.replace(/\/chat\/completions(?=\?|$)/i, "/responses");
              try {
                const cid = String(requestedModel || "").startsWith("custom:") ? String(requestedModel).slice(7) : "";
                const cp = (appConfig.customProviders || []).find((x) => x && x.id === cid);
                if (cp) {
                  cp.apiUrl = autoResponsesUrl;
                  saveConfig();
                }
              } catch (_) {}
              await runResponsesApiStream(autoResponsesUrl);
              return { handledError: true };
            }
            if (isCustomNow && (resp.status === 429 || resp.status === 413 || apiLimits.isRateLimitErrorText(msgStr))) {
              recordApiLimit429(requestedModel, msgStr, resp.headers);
            }
            const isAuthErr = !isCustomNow && (resp.status === 401 || /unauthori[zs]ed|no auth credentials|invalid.*api.?key|authentication/i.test(msgStr));
            const isBalanceErr = !isCustomNow && (resp.status === 402 || /insufficient.*(credits|balance|funds)|not enough credits/i.test(msgStr));
            if (isAuthErr) {
              const authCode = !apiKey ? "ROUTERAI_KEY_MISSING" : "ROUTERAI_KEY_INVALID";
              const authMsg = !apiKey
                ? "Для работы ИИ-функций нужно привязать API-ключ RouterAI (работает в РФ без VPN, в среднем ~0,01–0,03 ₽ за запрос)."
                : "API-ключ RouterAI не подошёл или недействителен (401). Проверьте ключ или создайте новый по инструкции RouterAI.";
              sendEv({ type: "error", errorCode: authCode, error: authMsg });
              return { handledError: true };
            }
            if (isBalanceErr) {
              sendEv({
                type: "error",
                errorCode: "ROUTERAI_LOW_BALANCE",
                error: "На балансе RouterAI закончились средства. Пополните баланс в личном кабинете (от 50 ₽ хватит на тысячи запросов)."
              });
              return { handledError: true };
            }
            writeErrorLog({
              source: "desktop",
              context: `api-http:${resp.status}:${mode || "chat"}`,
              message: msgStr,
              extra: { status: resp.status, model }
            });
            sendEv({ type: "error", error: msgStr });
            return { handledError: true };
          }

          const reader = resp.body.getReader();
          const decoder = new TextDecoder("utf-8");
          let buf = "";
          let fullText = "";
          let lastThinkEmit = 0;
          let lastToolProgEmit = 0;
          let usageTokens = 0;
          let usageCost = 0;
          let oaiFinishReason = "";
          const toolCallsByIndex = new Map();
          const reasoningDetailsMap = new Map();

          try {
            while (true) {
              const { done, value } = await reader.read();
              if (done || controller.signal.aborted || attemptCtrl.signal.aborted) break;
              resetIdleTimer(false);
              buf += decoder.decode(value, { stream: true });
              const lines = buf.split(/\r?\n/);
              buf = lines.pop() || "";
              for (const raw of lines) {
                const l = raw.trim();
                if (!l || !l.startsWith("data:")) continue;
                const d = l.slice(5).trim();
                if (!d || d === "[DONE]") continue;
                let parsed = null;
                try {
                  parsed = JSON.parse(d);
                } catch (_) {
                  continue;
                }
                if (!parsed || typeof parsed !== "object") continue;
                sseChunkCount++;

                // Mid-stream SSE ошибки НЕ внутри try/catch JSON.parse, чтобы гарантированно пробрасываться наверх!
                if (parsed.error) {
                  const rawErr = parsed.error;
                  const errMsg = typeof rawErr === "string"
                    ? rawErr
                    : String(rawErr.message || rawErr.code || JSON.stringify(rawErr));
                  const errCode = (rawErr && typeof rawErr === "object" && rawErr.code) ? String(rawErr.code) : "";
                  const sseErr = new Error(errCode ? `${errMsg} (${errCode})` : errMsg);
                  sseErr._isSseMidStreamError = true;
                  sseErr._sseErrorCode = errCode;
                  sseErr._sseChunks = sseChunkCount;
                  throw sseErr;
                }

                if (parsed.usage && typeof parsed.usage === "object") {
                  if (typeof parsed.usage.total_tokens === "number") {
                    usageTokens = parsed.usage.total_tokens;
                  }
                  if (typeof parsed.usage.cost === "number" && Number.isFinite(parsed.usage.cost) && parsed.usage.cost > 0) {
                    usageCost = parsed.usage.cost;
                  }
                }
                const choice0 = parsed?.choices?.[0];
                if (choice0 && choice0.finish_reason) {
                  oaiFinishReason = String(choice0.finish_reason);
                  if (oaiFinishReason === "error") {
                    const sseErr = new Error("Провайдер прервал генерацию ответа с ошибкой (finish_reason: error).");
                    sseErr._isSseMidStreamError = true;
                    sseErr._sseErrorCode = "finish_reason_error";
                    sseErr._sseChunks = sseChunkCount;
                    throw sseErr;
                  }
                }
                const delta = choice0?.delta;
                if (!delta) continue;

                if (delta.audio && typeof delta.audio === "object") {
                  if (typeof delta.audio.data === "string" && delta.audio.data) {
                    sendEv({ type: "audio_chunk", data: delta.audio.data, format: "pcm16", sampleRate: 24000 });
                  }
                  if (typeof delta.audio.transcript === "string" && delta.audio.transcript) {
                    fullText += delta.audio.transcript;
                    sendEv({ type: "chunk", delta: delta.audio.transcript, isTranscript: true });
                  }
                }
                if (delta.content) {
                  fullText += delta.content;
                  sendEv({ type: "chunk", delta: delta.content });
                }

                // Собираем reasoningText из delta.reasoning/reasoning_content И из текстовых полей delta.reasoning_details (без дублирования в одном чанке)
                const directReasoningChunk = String(delta.reasoning || delta.reasoning_content || "");
                let detailsReasoningChunk = "";
                if (Array.isArray(delta.reasoning_details) && delta.reasoning_details.length) {
                  for (const rd of delta.reasoning_details) {
                    agentModelAdapter.mergeReasoningDetailDelta(reasoningDetailsMap, rd);
                    if (rd && typeof rd === "object") {
                      if (typeof rd.text === "string" && rd.text) detailsReasoningChunk += rd.text;
                      else if (typeof rd.summary === "string" && rd.summary) detailsReasoningChunk += rd.summary;
                    }
                  }
                }
                const reasoningDelta = directReasoningChunk || detailsReasoningChunk;
                if (reasoningDelta) {
                  reasoningText += reasoningDelta;
                  const now = Date.now();
                  if (!fullText && toolCallsByIndex.size === 0) {
                    if (!reasoningFirstAt) reasoningFirstAt = now;
                    if (now - lastThinkEmit > 260) {
                      lastThinkEmit = now;
                      sendEv({ type: "thinking", estTokens: Math.max(1, Math.round(reasoningText.length / 3.8)) });
                    }
                    // Предохранители в реальном времени (строго пока нет ни ответа, ни tool_calls)
                    if (reasoningText.length >= 6000 && (reasoningText.length - lastLoopCheckLen) >= 1500) {
                      lastLoopCheckLen = reasoningText.length;
                      if (agentModelAdapter.detectReasoningLoop(reasoningText)) {
                        attemptAbortReason = "reasoning_loop";
                        try { attemptCtrl.abort(); } catch (_) {}
                        break;
                      }
                    }
                    if (reasoningText.length >= REASONING_EMPTY_CHAR_CAP) {
                      attemptAbortReason = "reasoning_cap";
                      try { attemptCtrl.abort(); } catch (_) {}
                      break;
                    }
                    if (reasoningFirstAt && (now - reasoningFirstAt) > REASONING_EMPTY_TIMEOUT_MS) {
                      attemptAbortReason = "reasoning_timeout";
                      try { attemptCtrl.abort(); } catch (_) {}
                      break;
                    }
                  }
                }

                if (Array.isArray(delta.tool_calls)) {
                  for (const tc of delta.tool_calls) {
                    if (!tc) continue;
                    const idx = typeof tc.index === "number" ? tc.index : 0;
                    let entry = toolCallsByIndex.get(idx);
                    if (!entry) {
                      entry = {
                        id: String(tc.id || `call_${Date.now()}_${idx}`),
                        name: "",
                        arguments: ""
                      };
                      toolCallsByIndex.set(idx, entry);
                    } else if (tc.id) {
                      entry.id = String(tc.id);
                    }
                    if (tc.function) {
                      if (tc.function.name) entry.name += String(tc.function.name);
                      if (typeof tc.function.arguments === "string") entry.arguments += tc.function.arguments;
                    }
                    const now = Date.now();
                    if (entry.name && (now - lastToolProgEmit > 200 || entry.arguments.length < 40)) {
                      lastToolProgEmit = now;
                      sendEv({
                        type: "tool_call_progress",
                        name: entry.name,
                        bytes: entry.arguments.length,
                        pathHint: extractPathHint(entry.name, entry.arguments)
                      });
                    }
                  }
                }
              }
              if (attemptAbortReason || controller.signal.aborted || attemptCtrl.signal.aborted) break;
            }
          } catch (readErr) {
            if (!attemptAbortReason && !controller.signal.aborted) {
              throw readErr;
            }
          } finally {
            if (attemptAbortReason || controller.signal.aborted) {
              try { reader.cancel().catch(() => {}); } catch (_) {}
            }
          }

          const finalOutText = fullText.trim();
          const assembledToolCalls = Array.from(toolCallsByIndex.entries())
            .sort((a, b) => a[0] - b[0])
            .map(([, v]) => v)
            .filter((tc) => tc && tc.name);
          const assembledReasoningDetails = agentModelAdapter.finalizeReasoningDetails(reasoningDetailsMap);

          return {
            handledError: false,
            resp,
            usedWithTools: curWithTools,
            finalOutText,
            assembledToolCalls,
            assembledReasoningDetails,
            reasoningText,
            oaiFinishReason,
            usageTokens,
            usageCost,
            sseChunkCount,
            durationMs: Date.now() - streamStartedAt,
            attemptAbortReason
          };
        } catch (attErr) {
          // Если fetch упал именно из-за нашего idle_timeout (а не ручного abort пользователя)
          if (attemptAbortReason === "idle_timeout" && !controller.signal.aborted) {
            return {
              handledError: false,
              resp: null,
              usedWithTools: curWithTools,
              finalOutText: "",
              assembledToolCalls: [],
              assembledReasoningDetails: undefined,
              reasoningText,
              oaiFinishReason: "",
              usageTokens: 0,
              usageCost: 0,
              sseChunkCount,
              durationMs: Date.now() - streamStartedAt,
              attemptAbortReason: "idle_timeout"
            };
          }
          throw attErr;
        } finally {
          clearIdleTimer();
          controller.signal.removeEventListener("abort", onUserAbort);
        }
      };

      const attempt1 = await runOpenAiAttempt({ withTools: useNativeTools, forceMinimalReasoning: false });
      if (attempt1.handledError) return;

      let finalAtt = attempt1;
      let totalDurationMs = attempt1.durationMs;
      let totalSseChunks = attempt1.sseChunkCount;
      let totalUsageTokens = attempt1.usageTokens;
      let totalUsageCost = attempt1.usageCost;
      let autoRetriedReason = "";

      // Зависшее соединение без данных (45с) без единого символа ответа
      if (!controller.signal.aborted && attempt1.attemptAbortReason === "idle_timeout" && !attempt1.finalOutText && !attempt1.assembledToolCalls.length) {
        try { addBreadcrumb("stream:idle-timeout", `${effectiveModel}: 45s no data (chunks=${attempt1.sseChunkCount})`); } catch (_) {}
        writeErrorLog({
          source: "desktop",
          context: "stream:idle-timeout",
          message: `Соединение с моделью зависло (45 с без данных): ${effectiveModel}`,
          extra: { model: effectiveModel, mode: mode || "chat", sseChunks: attempt1.sseChunkCount, durationMs: attempt1.durationMs }
        });
        sendEv({ type: "error", error: "Соединение с моделью зависло (45 с без данных). Попробуйте отправить запрос ещё раз." });
        return;
      }

      // Безопасный 1-кратный авто-ретрай при зацикливании/перерасходе reasoning или полностью пустом ответе
      const triggeredReasoningGuard = ["reasoning_loop", "reasoning_cap", "reasoning_timeout"].includes(attempt1.attemptAbortReason);
      const emptyAfterReasoningOrLength = !attempt1.finalOutText && !attempt1.assembledToolCalls.length && (
        triggeredReasoningGuard ||
        attempt1.reasoningText.length > 0 ||
        attempt1.oaiFinishReason === "length" ||
        attempt1.attemptAbortReason !== "idle_timeout"
      );

      if (!controller.signal.aborted && !isCustomNow && mode === "agent" && emptyAfterReasoningOrLength) {
        autoRetriedReason = attempt1.attemptAbortReason || (attempt1.oaiFinishReason === "length" ? "length_empty" : (attempt1.reasoningText.length > 0 ? "reasoning_empty" : "empty_response"));
        const estTok = Math.max(1, Math.round(attempt1.reasoningText.length / 3.8));
        try {
          addBreadcrumb("stream:auto-retry", `${effectiveModel}: ${autoRetriedReason} (~${estTok} tok) -> minimal reasoning`);
        } catch (_) {}
        if (estTok > 1) {
          sendEv({
            type: "thinking",
            estTokens: estTok,
            statusText: `⚡ Модель зациклилась в размышлениях (~${estTok} ток.) — перезапрашиваю напрямую…`
          });
        }

        const attempt2 = await runOpenAiAttempt({ withTools: attempt1.usedWithTools, forceMinimalReasoning: true });
        if (attempt2.handledError) return;
        totalDurationMs += attempt2.durationMs;
        totalSseChunks += attempt2.sseChunkCount;
        totalUsageTokens += attempt2.usageTokens;
        totalUsageCost += attempt2.usageCost;
        finalAtt = attempt2;

        if (!controller.signal.aborted && attempt2.attemptAbortReason === "idle_timeout" && !attempt2.finalOutText && !attempt2.assembledToolCalls.length) {
          try { addBreadcrumb("stream:idle-timeout", `${effectiveModel}: retry 45s no data`); } catch (_) {}
          writeErrorLog({
            source: "desktop",
            context: "stream:idle-timeout",
            message: `Соединение с моделью зависло на автоповторе (45 с без данных): ${effectiveModel}`,
            extra: { model: effectiveModel, mode: mode || "chat", autoRetriedReason, durationMs: totalDurationMs }
          });
          sendEv({ type: "error", error: "Соединение с моделью зависло (45 с без данных). Попробуйте отправить запрос ещё раз." });
          return;
        }
      }

      const finalOutText = finalAtt.finalOutText;
      const assembledToolCalls = finalAtt.assembledToolCalls;
      const assembledReasoningDetails = finalAtt.assembledReasoningDetails;
      const diagReasoningText = finalAtt.reasoningText || attempt1.reasoningText || "";
      const reasoningChars = diagReasoningText.length;
      const reasoningTokensEst = reasoningChars > 0 ? Math.max(1, Math.round(reasoningChars / 3.8)) : 0;
      const diagPayload = {
        finishReason: finalAtt.oaiFinishReason || attempt1.oaiFinishReason || "",
        durationMs: totalDurationMs,
        sseChunks: totalSseChunks,
        reasoningChars,
        reasoningTokensEst,
        usageTokens: totalUsageTokens,
        autoRetriedReason
      };
      if (!finalOutText && !assembledToolCalls.length && diagReasoningText) {
        diagPayload.reasoningTail = diagReasoningText.slice(-260).replace(/\s+/g, " ").trim();
      }

      if (controller.signal.aborted) {
        sendEv({ type: "aborted", fullText: finalOutText, toolCalls: [], modelId: effectiveModel, ...diagPayload });
      } else {
        if (!finalOutText && !assembledToolCalls.length) {
          try {
            addBreadcrumb(
              "stream:empty",
              `${effectiveModel}: dur=${Math.round(totalDurationMs / 1000)}s finish=${diagPayload.finishReason || "-"} rTok=${reasoningTokensEst} retry=${autoRetriedReason || "no"}`
            );
          } catch (_) {}
          writeErrorLog({
            source: "desktop",
            context: "stream:empty",
            message: `Empty response from ${effectiveModel} (finishReason=${diagPayload.finishReason || "none"}, reasoningTokensEst=${reasoningTokensEst}, autoRetriedReason=${autoRetriedReason || "none"})`,
            extra: { model: effectiveModel, mode: mode || "chat", ...diagPayload }
          });
        }
        sendEv({
          type: "done",
          fullText: finalOutText,
          toolCalls: assembledToolCalls,
          modelId: effectiveModel,
          reasoningDetails: assembledReasoningDetails,
          ...diagPayload
        });
      }

      if (isCustomNow) {
        const approxTok = totalUsageTokens || Math.max(10, Math.round(finalOutText.length / 4));
        recordApiLimitSuccess(requestedModel, { tokensTotal: approxTok, headers: finalAtt.resp ? finalAtt.resp.headers : undefined });
        sendEv({ type: "cost", cost: 0, provider: customProviderName || "Свой API" });
        return;
      }

      // Точный учёт трат по usage.cost (чтобы параллельные вызовы ИИ-штурмана не приписывались к сообщению чата)
      // с фоллбэком на разницу баланса RouterAI, если usage.cost не пришёл.
      const spendDesc = describeDesktopSpend(mode, messages);
      const modelLabel = friendlyModelName(model);
      if (totalUsageCost > 0) {
        sendEv({ type: "cost", cost: totalUsageCost });
        setTimeout(async () => {
          const r = await fetchRouterBalance(true);
          addBalanceHistoryEntry({
            type: "spend",
            amount: totalUsageCost,
            balanceAfter: r.success ? r.balance : routerBalanceCache.value,
            source: "desktop",
            action: spendDesc.action,
            model: modelLabel,
            detail: spendDesc.detail
          });
        }, 1800);
      } else {
        setTimeout(async () => {
          const r = await fetchRouterBalance(true);
          const spent1 = r.success && typeof beforeVal === "number" ? Math.max(0, beforeVal - r.balance) : 0;
          if (spent1 > 0.00005) {
            sendEv({ type: "cost", cost: spent1, balance: r.balance });
            addBalanceHistoryEntry({
              type: "spend",
              amount: spent1,
              balanceAfter: r.balance,
              source: "desktop",
              action: spendDesc.action,
              model: modelLabel,
              detail: spendDesc.detail
            });
          } else {
            setTimeout(async () => {
              const r2 = await fetchRouterBalance(true);
              const spent2 = r2.success && typeof beforeVal === "number" ? Math.max(0, beforeVal - r2.balance) : 0;
              sendEv({ type: "cost", cost: spent2, balance: r2.balance });
              if (spent2 > 0.00005) {
                addBalanceHistoryEntry({
                  type: "spend",
                  amount: spent2,
                  balanceAfter: r2.balance,
                  source: "desktop",
                  action: spendDesc.action,
                  model: modelLabel,
                  detail: spendDesc.detail
                });
              }
            }, 3000);
          }
        }, 2200);
      }
    } catch (err) {
      if (controller.signal.aborted) {
        sendEv({ type: "aborted", fullText: "", toolCalls: [], modelId: effectiveModel, finishReason: "aborted", durationMs: 0, sseChunks: 0, reasoningChars: 0, reasoningTokensEst: 0, usageTokens: 0, autoRetriedReason: "" });
      } else {
        const errMsgRaw = (err && err.message) ? String(err.message) : "Сетевая ошибка";
        const causeCode = (err && err.cause && err.cause.code) ? String(err.cause.code) : "";
        const isSseErr = Boolean(err && err._isSseMidStreamError);
        const isOllamaConnErr = Boolean(isLocalOllamaEarly) && (
          /fetch failed|ECONNREFUSED|ECONNRESET|ENOTFOUND|network/i.test(errMsgRaw) ||
          /ECONNREFUSED|ECONNRESET|ENOTFOUND/i.test(causeCode)
        );
        try {
          addBreadcrumb("stream:error", `${requestedModel || appConfig.deepseekModel}: ${errMsgRaw}${causeCode ? ` (${causeCode})` : ""}`);
        } catch (_) {}
        writeErrorLog({
          source: "desktop",
          context: isSseErr ? "stream:sse-error" : `stream:${mode || "chat"}`,
          message: `${errMsgRaw}${causeCode ? ` (${causeCode})` : ""}`,
          stack: err && err.stack ? err.stack : "",
          extra: {
            model: requestedModel || appConfig.deepseekModel,
            isLocalOllama: Boolean(isLocalOllamaEarly),
            sseErrorCode: (err && err._sseErrorCode) ? String(err._sseErrorCode) : "",
            sseChunks: (err && typeof err._sseChunks === "number") ? err._sseChunks : undefined
          }
        });
        if (isOllamaConnErr) {
          sendEv({
            type: "error",
            errorCode: "OLLAMA_NOT_RUNNING",
            error: "Ollama сейчас не запущена на компьютере. Нажмите кнопку ниже, чтобы запустить её и сразу повторить запрос."
          });
        } else {
          sendEv({ type: "error", error: errMsgRaw });
        }
      }
    } finally {
      activeStreams.delete(streamId);
    }
  });
}

module.exports = { registerAiStreamRouterIpc };
