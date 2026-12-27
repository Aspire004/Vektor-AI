/**
 * Vektor AI — Unified Neural TTS & Live Audio Client Player (ui/tts-player.js)
 * 1) Live Audio PCM16 24kHz Web Audio потоковый плеер (для openai/gpt-audio-mini):
 *    - 1-байтовый leftoverByte для идеального выравнивания 16-битных сэмплов без треска
 *    - Точный планировщик nextPlayTime + мгновенный barge-in stop()
 *    - Возврат в listening строго по onended последнего AudioBufferSourceNode (без эхо-петли)
 * 2) Потоковый TTS-плеер для Edge Neural / RouterAI / Windows fallback:
 *    - MediaSource + SourceBuffer (строго через очередь pendingBuffers + updateend) для audio/mpeg
 *    - Автоматический Blob fallback для audio/wav (Gemini TTS) или при недоступности MediaSource
 *    - Lookahead-префетч следующей фразы + race-proof отмена (playbackGen + ttsCancel)
 */
(() => {
  "use strict";

  const sharedConfig = {
    ttsEngine: "edge",
    ttsVoice: "ru-RU-DmitryNeural",
    ttsRouterModel: "qwen/qwen-audio-3.1-tts-flash",
    ttsRouterVoice: "qwen-audio-3.1-tts-flash-veter_ru",
    ttsRate: 1.05,
    companionVoiceEngine: "live_audio",
    companionAudioVoice: "ash"
  };
  let configSynced = false;
  let streamBusBound = false;
  const streamListeners = new Map(); // requestId -> fn(ev)

  function clampRate(rate) {
    const n = Number(rate);
    if (!isFinite(n)) return 1.05;
    return Math.max(0.8, Math.min(1.4, Math.round(n * 100) / 100));
  }

  function applyConfigPatch(cfg) {
    if (!cfg || typeof cfg !== "object") return;
    if (typeof cfg.ttsEngine === "string" && ["edge", "routerai", "windows"].includes(cfg.ttsEngine)) {
      sharedConfig.ttsEngine = cfg.ttsEngine;
    }
    if (typeof cfg.ttsVoice === "string" && cfg.ttsVoice.trim()) {
      sharedConfig.ttsVoice = cfg.ttsVoice.trim();
    }
    if (typeof cfg.ttsRouterModel === "string" && cfg.ttsRouterModel.trim()) {
      sharedConfig.ttsRouterModel = cfg.ttsRouterModel.trim().replace(/^routerai:/i, "");
    }
    if (typeof cfg.ttsRouterVoice === "string") {
      sharedConfig.ttsRouterVoice = cfg.ttsRouterVoice.trim();
    }
    if (cfg.ttsRate !== undefined && isFinite(Number(cfg.ttsRate))) {
      sharedConfig.ttsRate = clampRate(cfg.ttsRate);
    }
    if (typeof cfg.companionVoiceEngine === "string" && ["live_audio", "chat_model"].includes(cfg.companionVoiceEngine)) {
      sharedConfig.companionVoiceEngine = cfg.companionVoiceEngine;
    }
    if (typeof cfg.companionAudioVoice === "string" && ["ash", "coral", "alloy", "verse", "sage", "shimmer"].includes(cfg.companionAudioVoice)) {
      sharedConfig.companionAudioVoice = cfg.companionAudioVoice;
    }
  }

  function ensureConfigSync() {
    if (!configSynced) {
      configSynced = true;
      try {
        if (window.desktopAI && typeof window.desktopAI.getConfig === "function") {
          window.desktopAI.getConfig().then(applyConfigPatch).catch(() => {});
        }
        if (window.desktopAI && typeof window.desktopAI.onConfigUpdated === "function") {
          window.desktopAI.onConfigUpdated(applyConfigPatch);
        }
      } catch (_) {}
    }
    if (!streamBusBound) {
      try {
        if (window.desktopAI && typeof window.desktopAI.onTtsStreamEvent === "function") {
          streamBusBound = true;
          window.desktopAI.onTtsStreamEvent((ev) => {
            if (!ev || !ev.requestId) return;
            const cb = streamListeners.get(ev.requestId);
            if (cb) {
              try { cb(ev); } catch (_) {}
            }
          });
        }
      } catch (_) {}
    }
  }

  // Прогреваем голоса Windows для мгновенного фоллбэка
  try {
    if (typeof window !== "undefined" && window.speechSynthesis) {
      window.speechSynthesis.getVoices();
      if (typeof window.speechSynthesis.addEventListener === "function") {
        window.speechSynthesis.addEventListener("voiceschanged", () => {
          try { window.speechSynthesis.getVoices(); } catch (_) {}
        });
      }
    }
  } catch (_) {}

  function pickWindowsVoice(isRussian) {
    try {
      const voices = (window.speechSynthesis && window.speechSynthesis.getVoices()) || [];
      if (!voices.length) return null;
      const prefix = isRussian ? "ru" : "en";
      const matching = voices.filter((v) => String(v.lang || "").toLowerCase().startsWith(prefix));
      if (!matching.length) return null;
      return (
        matching.find((v) => /natural|neural|online|svetlana|dmitry|google/i.test(v.name || "")) ||
        matching.find((v) => /irina|pavel|aria|guy|jenny/i.test(v.name || "")) ||
        matching[0]
      );
    } catch (_) {
      return null;
    }
  }

  function base64ToUint8Array(b64) {
    const binStr = atob(String(b64 || ""));
    const len = binStr.length;
    const bytes = new Uint8Array(len);
    for (let i = 0; i < len; i++) bytes[i] = binStr.charCodeAt(i);
    return bytes;
  }

  function base64ToBlobUrl(b64, mime) {
    const bytes = base64ToUint8Array(b64);
    const blob = new Blob([bytes], { type: mime || "audio/mpeg" });
    return URL.createObjectURL(blob);
  }

  /**
   * Декодирует сырой PCM16 LE mono чанк в Float32Array с 1-байтовым переносом leftoverByte
   * (защита от нечётного числа байт в SSE base64-чанке — полностью исключает сдвиг байт и треск!).
   */
  function decodePcm16Chunk(rawBytes, leftoverByte = null) {
    const src = rawBytes instanceof Uint8Array ? rawBytes : new Uint8Array(rawBytes || 0);
    const hasLeft = typeof leftoverByte === "number" && leftoverByte >= 0 && leftoverByte <= 255;
    let combined;
    if (hasLeft) {
      combined = new Uint8Array(src.length + 1);
      combined[0] = leftoverByte & 0xFF;
      combined.set(src, 1);
    } else {
      combined = src;
    }

    let nextLeftover = null;
    let evenLen = combined.length;
    if ((evenLen & 1) === 1) {
      nextLeftover = combined[evenLen - 1];
      evenLen -= 1;
    }

    const sampleCount = evenLen >> 1;
    const samples = new Float32Array(sampleCount);
    for (let i = 0; i < sampleCount; i++) {
      const lo = combined[i * 2];
      const hi = combined[i * 2 + 1];
      let val = lo | (hi << 8);
      if (val >= 0x8000) val -= 0x10000;
      samples[i] = val / 32768.0;
    }
    return { samples, leftoverByte: nextLeftover };
  }

  /**
   * Чистый Web Audio потоковый плеер для PCM16 24kHz mono LE (openai/gpt-audio-mini).
   * - Без треска (leftoverByte alignment)
   * - Без эхо-петли (onAllDone строго по onended последнего AudioBufferSourceNode)
   * - Мгновенный barge-in (stop() обрывает все запланированные узлы за 0 мс)
   */
  function createPcm16StreamPlayer(opts = {}) {
    const defaultSampleRate = Number(opts.sampleRate) || 24000;
    const onFirstAudio = typeof opts.onFirstAudio === "function" ? opts.onFirstAudio : null;
    const onAllDone = typeof opts.onAllDone === "function" ? opts.onAllDone : null;

    let audioCtx = null;
    let playbackGen = 0;
    let nextPlayTime = 0;
    let leftoverByte = null;
    let streamEnded = true;
    let startedNotified = false;
    let hasReceivedAudio = false;
    let doneNotified = false;
    let playing = false;
    const activeSources = new Set();

    function ensureAudioCtx() {
      if (audioCtx && audioCtx.state !== "closed") {
        if (audioCtx.state === "suspended" && typeof audioCtx.resume === "function") {
          audioCtx.resume().catch(() => {});
        }
        return audioCtx;
      }
      const AC = typeof window !== "undefined" ? (window.AudioContext || window.webkitAudioContext) : null;
      if (!AC) return null;
      try {
        audioCtx = new AC({ sampleRate: defaultSampleRate });
      } catch (_) {
        audioCtx = new AC();
      }
      return audioCtx;
    }

    function maybeEmitAllDone(myGen) {
      if (myGen !== playbackGen || doneNotified) return;
      if (streamEnded && activeSources.size === 0) {
        doneNotified = true;
        playing = false;
        if (onAllDone) {
          try { onAllDone({ hadAudio: hasReceivedAudio }); } catch (_) {}
        }
      }
    }

    function stop() {
      playbackGen += 1;
      playing = false;
      streamEnded = true;
      leftoverByte = null;
      nextPlayTime = 0;
      startedNotified = false;
      doneNotified = true;
      for (const src of Array.from(activeSources)) {
        try { src.onended = null; } catch (_) {}
        try { src.stop(0); } catch (_) {}
        try { src.disconnect(); } catch (_) {}
      }
      activeSources.clear();
    }

    function beginStream() {
      stop();
      streamEnded = false;
      doneNotified = false;
      hasReceivedAudio = false;
      startedNotified = false;
      leftoverByte = null;
      nextPlayTime = 0;
      ensureAudioCtx();
      return playbackGen;
    }

    function pushBase64(b64, sampleRate = defaultSampleRate, expectedGen = null) {
      const myGen = expectedGen !== null ? expectedGen : playbackGen;
      if (myGen !== playbackGen || !b64) return false;
      let rawBytes;
      try {
        rawBytes = base64ToUint8Array(b64);
      } catch (_) {
        return false;
      }
      return pushBytes(rawBytes, sampleRate, myGen);
    }

    function pushBytes(rawBytes, sampleRate = defaultSampleRate, expectedGen = null) {
      const myGen = expectedGen !== null ? expectedGen : playbackGen;
      if (myGen !== playbackGen || !rawBytes || !rawBytes.length) return false;
      const decoded = decodePcm16Chunk(rawBytes, leftoverByte);
      leftoverByte = decoded.leftoverByte;
      if (!decoded.samples.length) return true;

      const ctx = ensureAudioCtx();
      if (!ctx) return false;
      const sr = Number(sampleRate) || defaultSampleRate;
      const audioBuf = ctx.createBuffer(1, decoded.samples.length, sr);
      if (typeof audioBuf.copyToChannel === "function") {
        audioBuf.copyToChannel(decoded.samples, 0);
      } else {
        audioBuf.getChannelData(0).set(decoded.samples);
      }

      const src = ctx.createBufferSource();
      src.buffer = audioBuf;
      src.connect(ctx.destination);

      const now = ctx.currentTime;
      const startAt = Math.max(now + 0.02, nextPlayTime);
      nextPlayTime = startAt + audioBuf.duration;

      activeSources.add(src);
      src.onended = () => {
        activeSources.delete(src);
        try { src.disconnect(); } catch (_) {}
        maybeEmitAllDone(myGen);
      };

      hasReceivedAudio = true;
      playing = true;
      if (!startedNotified) {
        startedNotified = true;
        if (onFirstAudio) {
          try { onFirstAudio(); } catch (_) {}
        }
      }
      try {
        src.start(startAt);
      } catch (_) {
        activeSources.delete(src);
        maybeEmitAllDone(myGen);
        return false;
      }
      return true;
    }

    function markStreamEnded(expectedGen = null) {
      const myGen = expectedGen !== null ? expectedGen : playbackGen;
      if (myGen !== playbackGen) return;
      streamEnded = true;
      maybeEmitAllDone(myGen);
    }

    function dispose() {
      stop();
      if (audioCtx && audioCtx.state !== "closed") {
        try { audioCtx.close(); } catch (_) {}
      }
      audioCtx = null;
    }

    return {
      beginStream,
      pushBase64,
      pushBytes,
      markStreamEnded,
      stop,
      dispose,
      isPlaying: () => playing || activeSources.size > 0,
      hasAudio: () => hasReceivedAudio,
      getGen: () => playbackGen
    };
  }

  /**
   * Умная очистка текста (зеркало helpers/tts-engine.js::prepareTextForSpeech)
   */
  function prepareTextForSpeech(rawText) {
    let s = String(rawText || "");
    if (!s.trim()) return "";

    s = s
      .replace(/<(analysis|summary|think|reasoning)>[\s\S]*?<\/\1>/gi, " ")
      .replace(/<(analysis|summary|think|reasoning)>[\s\S]*$/gi, " ")
      .replace(/<[｜|]+DSML[｜|]+[\s\S]*$/gi, " ")
      .replace(/\[(PC_ACTIONS|PC_FILE|AGENT_PLAN|CHOICES)[\s\S]*?\[\/\1\]/gi, " ")
      .replace(/\[(PC_ACTIONS|PC_FILE|AGENT_PLAN|CHOICES)[\s\S]*$/gi, " ");

    s = s.replace(/```[\s\S]*?```/g, " — код в чате. ");
    s = s.replace(/```[\s\S]*$/g, " ");

    s = s.replace(/(?:^|\n)(?:\s*\|[^\n]+\|\s*\n){3,}/g, "\nТаблица в чате.\n");
    s = s.replace(/^\s*\|?\s*[:\-]{2,}(?:\s*\|\s*[:\-]{2,})+\s*\|?\s*$/gm, " ");

    s = s.replace(/!\[([^\]]*)\]\([^)]+\)/g, (_, alt) => (alt ? ` ${alt} ` : " "));
    s = s.replace(/\[([^\]]+)\]\([^)]+\)/g, "$1");

    s = s.replace(/\b(?:https?|ftp|file):\/\/[^\s<>()]+/gi, " ");
    s = s.replace(/\b[A-Za-z]:\\(?:[^\s"'<>|*?]+\\)*[^\s"'<>|*?]+/g, " ");

    s = s.replace(/`([^`\n]+)`/g, (_, inner) => {
      const t = String(inner || "").trim();
      if (!t) return " ";
      if (t.length > 48 || /[{}[\];=<>\\]{3,}/.test(t)) return " ";
      return ` ${t} `;
    });

    s = s
      .replace(/^\s{0,3}#{1,6}\s+/gm, "")
      .replace(/^\s*>\s?/gm, "")
      .replace(/^\s*[-*•●▪▸►✓✔✅❌⚠⚡]+\s+/gm, "")
      .replace(/^\s*\d+[.)]\s+/gm, "")
      .replace(/^\s*[-_=*]{3,}\s*$/gm, " ")
      .replace(/(\*\*|__|~~)(.*?)\1/g, "$2")
      .replace(/[*_`~|>]/g, " ");

    try {
      s = s.replace(/[\p{Extended_Pictographic}\p{Emoji_Presentation}\uFE0E\uFE0F\u200D]/gu, " ");
    } catch (_) {
      s = s.replace(/[\uD800-\uDBFF][\uDC00-\uDFFF]/g, " ");
    }

    s = s
      .replace(/\r\n/g, "\n")
      .replace(/([^\n.!?…,:;—–-])\n+/g, "$1. ")
      .replace(/\n+/g, " ")
      .replace(/\s+([.,!?;:])/g, "$1")
      .replace(/([.!?…])\s*\1+/g, "$1")
      .replace(/\s+/g, " ")
      .trim();

    s = s.replace(/(?:—\s*код в чате\.\s*){2,}/gi, "— код в чате. ").trim();
    return s;
  }

  /**
   * Делит очищенный текст по предложениям на фразы <= maxLen.
   */
  function splitSpeechChunks(cleanText, maxLen = 240) {
    const limit = Math.max(80, Math.min(600, Number(maxLen) || 240));
    const text = String(cleanText || "").replace(/\s+/g, " ").trim();
    if (!text) return [];
    if (text.length <= limit) return [text];

    const rawSentences = text.match(/[^.!?…]+[.!?…]+(?:\s+|$)|[^.!?…]+$/g) || [text];
    const chunks = [];
    let buf = "";

    const pushLong = (str) => {
      let rem = str.trim();
      while (rem.length > limit) {
        const windowStr = rem.slice(0, limit);
        const punctM = windowStr.match(/^([\s\S]{40,}[,;—–:])\s+/);
        let cut = -1;
        if (punctM) {
          cut = punctM[1].length;
        } else {
          const sp = windowStr.lastIndexOf(" ");
          cut = sp >= 40 ? sp : limit;
        }
        const head = rem.slice(0, cut).trim();
        if (head) chunks.push(head);
        rem = rem.slice(cut).trim();
      }
      if (rem) buf = rem;
    };

    for (const rawS of rawSentences) {
      const s = rawS.trim();
      if (!s) continue;
      if (!buf) {
        if (s.length <= limit) buf = s;
        else pushLong(s);
      } else if (buf.length + 1 + s.length <= limit) {
        buf += " " + s;
      } else {
        chunks.push(buf);
        buf = "";
        if (s.length <= limit) buf = s;
        else pushLong(s);
      }
    }
    if (buf.trim()) chunks.push(buf.trim());
    return chunks;
  }

  function supportsMseMp3() {
    try {
      return typeof MediaSource !== "undefined" && typeof MediaSource.isTypeSupported === "function" && MediaSource.isTypeSupported("audio/mpeg");
    } catch (_) {
      return false;
    }
  }

  function createPlayer(opts = {}) {
    ensureConfigSync();
    const sessionId = String(opts.sessionId || `tts_${Math.random().toString(36).slice(2, 8)}`);
    const onStateChange = typeof opts.onStateChange === "function" ? opts.onStateChange : null;
    const onChunkStart = typeof opts.onChunkStart === "function" ? opts.onChunkStart : null;
    const onIdle = typeof opts.onIdle === "function" ? opts.onIdle : null;
    const onError = typeof opts.onError === "function" ? opts.onError : null;
    const getOverrides = typeof opts.getOverrides === "function" ? opts.getOverrides : null;

    let playbackGen = 0;
    let activeLoopGen = 0;
    let queue = [];
    let isSpeaking = false;
    let isLoading = false;
    let streamDone = true;
    let activeAudio = null;
    let activeUrl = "";
    let activeCleanup = null;
    let activeAbortWaiter = null;
    let activeUtter = null;
    let activeUtterTimer = null;
    let lastMeta = { engineUsed: "", voice: "", fallbackVoiceUsed: false };
    const activeReqIds = new Set();

    function emitState(extra = {}) {
      if (!onStateChange) return;
      try {
        onStateChange({
          speaking: isSpeaking,
          loading: isLoading,
          engineUsed: lastMeta.engineUsed,
          voice: lastMeta.voice,
          fallbackVoiceUsed: lastMeta.fallbackVoiceUsed,
          ...extra
        });
      } catch (_) {}
    }

    function clearActiveMedia() {
      const abortWaiter = activeAbortWaiter;
      activeAbortWaiter = null;
      if (activeCleanup) {
        try { activeCleanup(); } catch (_) {}
        activeCleanup = null;
      }
      if (activeAudio) {
        try { activeAudio.onended = null; activeAudio.onerror = null; activeAudio.pause(); activeAudio.src = ""; } catch (_) {}
        activeAudio = null;
      }
      if (activeUrl) {
        try { URL.revokeObjectURL(activeUrl); } catch (_) {}
        activeUrl = "";
      }
      if (activeUtterTimer) {
        clearTimeout(activeUtterTimer);
        activeUtterTimer = null;
      }
      if (activeUtter) {
        try { activeUtter.onend = null; activeUtter.onerror = null; } catch (_) {}
        activeUtter = null;
      }
      if (abortWaiter) {
        try { abortWaiter(); } catch (_) {}
      }
    }

    function resolveParams(itemOverrides) {
      const base = { ...sharedConfig };
      const dyn = getOverrides ? (getOverrides() || {}) : {};
      const ov = itemOverrides && typeof itemOverrides === "object" ? itemOverrides : {};
      return {
        engine: ov.engine || dyn.engine || base.ttsEngine || "edge",
        voice: ov.voice || dyn.voice || base.ttsVoice || "ru-RU-DmitryNeural",
        routerModel: ov.routerModel || dyn.routerModel || base.ttsRouterModel || "qwen/qwen-audio-3.1-tts-flash",
        routerVoice: ov.routerVoice !== undefined
          ? ov.routerVoice
          : (dyn.routerVoice !== undefined ? dyn.routerVoice : base.ttsRouterVoice),
        rate: clampRate(ov.rate !== undefined ? ov.rate : (dyn.rate !== undefined ? dyn.rate : base.ttsRate))
      };
    }

    function canUseStreamingIpc() {
      return Boolean(
        window.desktopAI &&
        typeof window.desktopAI.ttsSynthesizeStream === "function" &&
        typeof window.desktopAI.onTtsStreamEvent === "function"
      );
    }

    function ensurePrefetch(item, myGen) {
      if (!item || item.started) return item;
      item.started = true;
      const params = resolveParams(item.overrides);
      item.params = params;

      if (params.engine === "windows" || !window.desktopAI || (typeof window.desktopAI.ttsSynthesize !== "function" && !canUseStreamingIpc())) {
        item.mode = "batch";
        item.promise = Promise.resolve({ ok: false, aborted: false, fallbackToWindows: true, engineUsed: "windows" });
        return item;
      }

      const requestId = `${sessionId}_${myGen}_${++item._seq}`;
      item.requestId = requestId;

      if (canUseStreamingIpc()) {
        item.mode = "stream";
        item.chunks = [];
        item.mime = "";
        item.ended = false;
        item.endResult = null;
        item.onChunkLive = null;
        item.onEndLive = null;
        activeReqIds.add(requestId);

        streamListeners.set(requestId, (ev) => {
          if (myGen !== playbackGen) return;
          if (ev.type === "chunk" && ev.chunkBase64) {
            if (!item.mime && ev.mime) item.mime = ev.mime;
            let bytes;
            try { bytes = base64ToUint8Array(ev.chunkBase64); } catch (_) { return; }
            item.chunks.push(bytes);
            if (item.onChunkLive) {
              try { item.onChunkLive(bytes, item.mime || ev.mime || "audio/mpeg"); } catch (_) {}
            }
          } else if (ev.type === "end") {
            item.ended = true;
            item.endResult = ev;
            if (!item.mime && ev.mime) item.mime = ev.mime;
            streamListeners.delete(requestId);
            activeReqIds.delete(requestId);
            if (item.onEndLive) {
              try { item.onEndLive(ev); } catch (_) {}
            }
          }
        });

        window.desktopAI.ttsSynthesizeStream({
          text: item.text,
          engine: params.engine,
          voice: params.voice,
          routerModel: params.routerModel,
          routerVoice: params.routerVoice,
          rate: params.rate,
          requestId,
          sessionId
        }).then((res) => {
          // Страховка на случай, если end-событие не пришло
          if (!item.ended && myGen === playbackGen) {
            item.ended = true;
            item.endResult = res || { ok: false, fallbackToWindows: true };
            streamListeners.delete(requestId);
            activeReqIds.delete(requestId);
            if (item.onEndLive) {
              try { item.onEndLive(item.endResult); } catch (_) {}
            }
          }
        }).catch((err) => {
          if (!item.ended && myGen === playbackGen) {
            item.ended = true;
            item.endResult = { ok: false, aborted: false, fallbackToWindows: true, error: (err && err.message) || "IPC stream TTS error" };
            streamListeners.delete(requestId);
            activeReqIds.delete(requestId);
            if (item.onEndLive) {
              try { item.onEndLive(item.endResult); } catch (_) {}
            }
          }
        });
        return item;
      }

      // Legacy batch fallback
      item.mode = "batch";
      item.promise = window.desktopAI.ttsSynthesize({
        text: item.text,
        engine: params.engine,
        voice: params.voice,
        routerModel: params.routerModel,
        routerVoice: params.routerVoice,
        rate: params.rate,
        requestId,
        sessionId
      }).catch((err) => ({
        ok: false,
        aborted: false,
        fallbackToWindows: true,
        error: (err && err.message) || "IPC TTS error"
      }));
      return item;
    }

    function playWindowsFallback(text, rate, myGen) {
      return new Promise((resolve) => {
        if (myGen !== playbackGen || !window.speechSynthesis) return resolve({ ok: false, aborted: myGen !== playbackGen });
        try { window.speechSynthesis.cancel(); } catch (_) {}
        const isRu = /[а-яА-ЯёЁ]/.test(text);
        const u = new SpeechSynthesisUtterance(text);
        u.lang = isRu ? "ru-RU" : "en-US";
        u.rate = clampRate(rate);
        u.pitch = 1.02;
        const v = pickWindowsVoice(isRu);
        if (v) u.voice = v;
        activeUtter = u;

        let settled = false;
        const finish = (aborted = false) => {
          if (settled) return;
          settled = true;
          if (activeAbortWaiter === abortWaiter) activeAbortWaiter = null;
          if (activeUtterTimer) { clearTimeout(activeUtterTimer); activeUtterTimer = null; }
          if (activeUtter === u) activeUtter = null;
          resolve({ ok: !aborted, aborted });
        };
        const abortWaiter = () => finish(true);
        activeAbortWaiter = abortWaiter;

        u.onend = () => finish(false);
        u.onerror = () => finish(false);
        activeUtterTimer = setTimeout(() => finish(false), Math.max(12000, text.length * 140));
        try {
          window.speechSynthesis.speak(u);
        } catch (_) {
          finish(false);
        }
      });
    }

    function playBlobParts(parts, mime, myGen) {
      return new Promise((resolve) => {
        if (myGen !== playbackGen) return resolve({ ok: false, aborted: true });
        let url = "";
        try {
          const blob = new Blob(parts, { type: mime || "audio/mpeg" });
          url = URL.createObjectURL(blob);
        } catch (err) {
          return resolve({ ok: false, error: (err && err.message) || "blob error" });
        }
        if (myGen !== playbackGen) {
          try { URL.revokeObjectURL(url); } catch (_) {}
          return resolve({ ok: false, aborted: true });
        }
        const audio = new Audio(url);
        activeAudio = audio;
        activeUrl = url;

        let settled = false;
        const finish = (ok, errMsg = "", aborted = false) => {
          if (settled) return;
          settled = true;
          if (activeAbortWaiter === abortWaiter) activeAbortWaiter = null;
          if (activeAudio === audio) {
            try { audio.onended = null; audio.onerror = null; audio.pause(); audio.src = ""; } catch (_) {}
            activeAudio = null;
          }
          if (activeUrl === url) activeUrl = "";
          try { URL.revokeObjectURL(url); } catch (_) {}
          resolve({ ok, aborted, error: errMsg });
        };
        const abortWaiter = () => finish(false, "", true);
        activeAbortWaiter = abortWaiter;

        audio.onended = () => finish(true);
        audio.onerror = () => finish(false, "Audio playback error");

        const p = audio.play();
        if (p && typeof p.catch === "function") {
          p.catch((err) => finish(false, (err && err.message) || "Audio play rejected"));
        }
      });
    }

    function playAudioBuffer(audioBase64, mime, myGen) {
      let bytes;
      try { bytes = base64ToUint8Array(audioBase64); } catch (err) {
        return Promise.resolve({ ok: false, error: (err && err.message) || "decode error" });
      }
      return playBlobParts([bytes], mime, myGen);
    }

    /**
     * Потоковое воспроизведение item (MediaSource + SourceBuffer с очередью pendingBuffers
     * для audio/mpeg и автоматическим Blob fallback для audio/wav или уже завершённого буфера).
     */
    function playStreamedItem(item, myGen) {
      return new Promise((resolve) => {
        if (myGen !== playbackGen) return resolve({ ok: false, aborted: true });

        const notifyChunkStarted = (engineUsed, voice, fallbackVoiceUsed) => {
          isLoading = false;
          isSpeaking = true;
          lastMeta = {
            engineUsed: engineUsed || (item.params && item.params.engine) || "edge",
            voice: voice || (item.params && item.params.voice) || "",
            fallbackVoiceUsed: Boolean(fallbackVoiceUsed)
          };
          emitState();
          if (onChunkStart) {
            try {
              onChunkStart({
                text: item.text,
                engineUsed: lastMeta.engineUsed,
                voice: lastMeta.voice,
                fallbackVoiceUsed: lastMeta.fallbackVoiceUsed,
                isFallbackWindows: false
              });
            } catch (_) {}
          }
        };

        // Быстрый путь 1: пока играла предыдущая фраза, поток уже полностью скачался → играем Blob за 0 мс!
        if (item.ended) {
          const er = item.endResult || {};
          if (er.aborted) return resolve({ ok: false, aborted: true });
          if (item.chunks.length > 0 && er.ok !== false) {
            notifyChunkStarted(er.engineUsed, er.voice, er.fallbackVoiceUsed);
            playBlobParts(item.chunks, item.mime || er.mime || "audio/mpeg", myGen).then(resolve);
            return;
          }
          return resolve({ ok: false, fallbackToWindows: Boolean(er.fallbackToWindows), error: er.error || "" });
        }

        // Ждём 1-й чанк (или end), чтобы узнать реальный MIME (audio/mpeg vs audio/wav)
        let startedPlayback = false;
        let mseFailed = false;
        let settled = false;
        let ms = null;
        let sb = null;
        let audio = null;
        let url = "";
        let pendingBuffers = [];
        let streamComplete = false;
        let playTriggered = false;

        const finish = (res) => {
          if (settled) return;
          settled = true;
          if (activeAbortWaiter === abortWaiter) activeAbortWaiter = null;
          item.onChunkLive = null;
          item.onEndLive = null;
          if (activeCleanup) activeCleanup = null;
          if (activeAudio === audio && audio) {
            try { audio.onended = null; audio.onerror = null; audio.pause(); audio.src = ""; } catch (_) {}
            activeAudio = null;
          }
          if (activeUrl === url && url) {
            activeUrl = "";
          }
          if (url) {
            try { URL.revokeObjectURL(url); } catch (_) {}
            url = "";
          }
          resolve(res);
        };
        const abortWaiter = () => finish({ ok: false, aborted: true });
        activeAbortWaiter = abortWaiter;

        const tryEndStream = () => {
          if (!streamComplete || !ms || !sb) return;
          if (pendingBuffers.length > 0 || sb.updating) return;
          if (ms.readyState === "open") {
            try { ms.endOfStream(); } catch (_) {}
          }
        };

        const flushPending = () => {
          if (myGen !== playbackGen || settled || !sb || !ms || ms.readyState !== "open") return;
          if (sb.updating) return;
          if (pendingBuffers.length > 0) {
            const nextBuf = pendingBuffers.shift();
            try {
              sb.appendBuffer(nextBuf);
              if (!playTriggered && audio) {
                playTriggered = true;
                const p = audio.play();
                if (p && typeof p.catch === "function") {
                  p.catch(() => {});
                }
              }
            } catch (_) {
              mseFailed = true;
            }
          } else {
            tryEndStream();
          }
        };

        const startMsePlayback = (initialChunks) => {
          startedPlayback = true;
          try {
            ms = new MediaSource();
            url = URL.createObjectURL(ms);
            audio = new Audio(url);
            activeAudio = audio;
            activeUrl = url;
            pendingBuffers = initialChunks.slice();

            activeCleanup = () => {
              pendingBuffers = [];
              try {
                if (ms && ms.readyState === "open" && sb && !sb.updating) ms.endOfStream();
              } catch (_) {}
            };

            audio.onended = () => finish({ ok: true });
            audio.onerror = () => {
              // Если MediaSource упал, но чанки есть — мягкий откат на Blob (только если не успело проиграть)
              if (!playTriggered && item.chunks.length > 0 && item.ended && myGen === playbackGen) {
                const savedChunks = item.chunks.slice();
                const savedMime = item.mime || "audio/mpeg";
                if (url) { try { URL.revokeObjectURL(url); } catch (_) {} url = ""; activeUrl = ""; }
                activeAudio = null;
                playBlobParts(savedChunks, savedMime, myGen).then(finish);
              } else {
                finish({ ok: false, error: "MSE playback error" });
              }
            };

            ms.addEventListener("sourceopen", () => {
              if (myGen !== playbackGen || settled) return;
              try {
                sb = ms.addSourceBuffer("audio/mpeg");
                sb.addEventListener("updateend", flushPending);
                flushPending();
              } catch (_) {
                mseFailed = true;
                if (item.ended) {
                  playBlobParts(item.chunks, item.mime || "audio/mpeg", myGen).then(finish);
                }
              }
            }, { once: true });

            notifyChunkStarted(
              (item.params && item.params.engine) || "edge",
              (item.params && item.params.voice) || "",
              false
            );
          } catch (_) {
            mseFailed = true;
          }
        };

        const handleFirstChunk = () => {
          if (startedPlayback || myGen !== playbackGen) return;
          const mime = item.mime || "audio/mpeg";
          if (mime === "audio/mpeg" && supportsMseMp3()) {
            startMsePlayback(item.chunks);
          } else {
            // audio/wav (Gemini TTS) или нет MSE → копим до end и проигрываем через Blob
            startedPlayback = true;
          }
        };

        item.onChunkLive = (bytes, mime) => {
          if (myGen !== playbackGen || settled) return;
          if (!startedPlayback) {
            handleFirstChunk();
            return;
          }
          if (ms && !mseFailed) {
            pendingBuffers.push(bytes);
            flushPending();
          }
        };

        item.onEndLive = (ev) => {
          if (myGen !== playbackGen || settled) return;
          const er = ev || {};
          if (er.aborted) return finish({ ok: false, aborted: true });

          // Обновляем точные метаданные (например, если сработал авто-резерв голоса Edge)
          if (er.ok && er.engineUsed) {
            lastMeta = {
              engineUsed: er.engineUsed,
              voice: er.voice || lastMeta.voice,
              fallbackVoiceUsed: Boolean(er.fallbackVoiceUsed)
            };
            emitState();
          }

          if (ms && !mseFailed) {
            streamComplete = true;
            flushPending();
            return;
          }

          // Blob fallback (audio/wav или MSE недоступен/не открылся)
          if (item.chunks.length > 0 && er.ok !== false) {
            notifyChunkStarted(er.engineUsed, er.voice, er.fallbackVoiceUsed);
            playBlobParts(item.chunks, item.mime || er.mime || "audio/mpeg", myGen).then(finish);
          } else {
            finish({ ok: false, fallbackToWindows: Boolean(er.fallbackToWindows), error: er.error || "" });
          }
        };

        // Если к моменту вызова уже успели прилететь чанки (из префетча)
        if (item.chunks.length > 0) {
          handleFirstChunk();
        }
      });
    }

    async function pumpLoop(myGen) {
      if (activeLoopGen === myGen || myGen !== playbackGen) return;
      activeLoopGen = myGen;
      try {
        while (myGen === playbackGen && queue.length > 0) {
          const item = queue.shift();
          if (!item || !item.text) continue;

          isLoading = true;
          if (!isSpeaking) emitState();

          ensurePrefetch(item, myGen);
          // Lookahead: параллельно запускаем синтез следующей фразы, если она уже в очереди
          if (queue.length > 0 && myGen === playbackGen) {
            ensurePrefetch(queue[0], myGen);
          }

          if (item.mode === "stream") {
            const playRes = await playStreamedItem(item, myGen);
            if (myGen !== playbackGen) break;
            if (!playRes.ok && !playRes.aborted) {
              if (playRes.fallbackToWindows) {
                if (playRes.error && onError) {
                  try { onError(playRes.error, true); } catch (_) {}
                }
                isLoading = false;
                isSpeaking = true;
                lastMeta = { engineUsed: "windows", voice: "Windows", fallbackVoiceUsed: false };
                emitState();
                if (onChunkStart) {
                  try {
                    onChunkStart({ text: item.text, engineUsed: "windows", voice: "Windows", fallbackVoiceUsed: false, isFallbackWindows: true });
                  } catch (_) {}
                }
                await playWindowsFallback(item.text, (item.params && item.params.rate) || sharedConfig.ttsRate, myGen);
              } else if (playRes.error && onError) {
                try { onError(playRes.error, false); } catch (_) {}
              }
            }
            continue;
          }

          const res = await item.promise;
          if (myGen !== playbackGen) break;

          isLoading = false;
          if (res && res.aborted) break;

          if (queue.length > 0 && myGen === playbackGen) {
            ensurePrefetch(queue[0], myGen);
          }

          if (res && res.ok && res.audioBase64) {
            isSpeaking = true;
            lastMeta = {
              engineUsed: res.engineUsed || "edge",
              voice: res.voice || "",
              fallbackVoiceUsed: Boolean(res.fallbackVoiceUsed)
            };
            emitState();
            if (onChunkStart) {
              try {
                onChunkStart({
                  text: item.text,
                  engineUsed: lastMeta.engineUsed,
                  voice: lastMeta.voice,
                  fallbackVoiceUsed: lastMeta.fallbackVoiceUsed,
                  isFallbackWindows: false
                });
              } catch (_) {}
            }
            const playRes = await playAudioBuffer(res.audioBase64, res.mime || "audio/mpeg", myGen);
            if (myGen !== playbackGen) break;
            if (!playRes.ok && !playRes.aborted) {
              await playWindowsFallback(item.text, (item.params && item.params.rate) || sharedConfig.ttsRate, myGen);
            }
          } else if (res && res.fallbackToWindows) {
            if (res.error && onError) {
              try { onError(res.error, true); } catch (_) {}
            }
            isSpeaking = true;
            lastMeta = { engineUsed: "windows", voice: "Windows", fallbackVoiceUsed: false };
            emitState();
            if (onChunkStart) {
              try {
                onChunkStart({
                  text: item.text,
                  engineUsed: "windows",
                  voice: "Windows",
                  fallbackVoiceUsed: false,
                  isFallbackWindows: true
                });
              } catch (_) {}
            }
            await playWindowsFallback(item.text, (item.params && item.params.rate) || sharedConfig.ttsRate, myGen);
          } else if (res && !res.ok && !res.aborted && res.error && onError) {
            try { onError(res.error, false); } catch (_) {}
          }
        }
      } finally {
        if (activeLoopGen === myGen) activeLoopGen = 0;
        if (myGen === playbackGen) {
          isLoading = false;
          if (queue.length > 0) {
            pumpLoop(myGen);
          } else if (streamDone) {
            const wasActive = isSpeaking;
            isSpeaking = false;
            emitState({ finished: true });
            if (onIdle && (wasActive || streamDone)) {
              try { onIdle(); } catch (_) {}
            }
          } else {
            emitState();
          }
        }
      }
    }

    let itemSeq = 0;

    function stop(optsStop = {}) {
      const wasActive = isSpeaking || isLoading || queue.length > 0 || activeLoopGen === playbackGen;
      playbackGen += 1;
      activeLoopGen = 0;
      for (const reqId of activeReqIds) streamListeners.delete(reqId);
      activeReqIds.clear();
      queue = [];
      isSpeaking = false;
      isLoading = false;
      streamDone = true;
      clearActiveMedia();
      try { if (window.speechSynthesis) window.speechSynthesis.cancel(); } catch (_) {}
      try {
        if (window.desktopAI && typeof window.desktopAI.ttsCancel === "function") {
          window.desktopAI.ttsCancel({ sessionId }).catch(() => {});
        }
      } catch (_) {}
      if (wasActive || optsStop.forceEmit) {
        emitState({ stopped: true });
      }
    }

    function beginStream() {
      stop({ forceEmit: false });
      streamDone = false;
    }

    function enqueueChunk(text, overrides = null) {
      const clean = String(text || "").replace(/\s+/g, " ").trim();
      if (!clean) return;
      if (queue.length >= 24) return;
      const myGen = playbackGen;
      const item = { text: clean, overrides, started: false, _seq: ++itemSeq };
      queue.push(item);
      if (activeLoopGen === myGen) {
        if (queue.length === 1) ensurePrefetch(item, myGen);
      } else {
        pumpLoop(myGen);
      }
    }

    function markStreamDone() {
      streamDone = true;
      if (activeLoopGen !== playbackGen && queue.length === 0) {
        isSpeaking = false;
        isLoading = false;
        emitState({ finished: true });
        if (onIdle) {
          try { onIdle(); } catch (_) {}
        }
      }
    }

    function speakText(rawText, overrides = null, maxChunkLen = 240) {
      stop({ forceEmit: false });
      const clean = prepareTextForSpeech(rawText);
      const chunks = splitSpeechChunks(clean, maxChunkLen);
      if (!chunks.length) {
        emitState({ finished: true });
        if (onIdle) {
          try { onIdle(); } catch (_) {}
        }
        return false;
      }
      streamDone = true;
      const myGen = playbackGen;
      for (const ch of chunks) {
        queue.push({ text: ch, overrides, started: false, _seq: ++itemSeq });
      }
      isLoading = true;
      emitState();
      pumpLoop(myGen);
      return true;
    }

    return {
      sessionId,
      speakText,
      beginStream,
      enqueueChunk,
      markStreamDone,
      stop,
      isSpeaking: () => isSpeaking || isLoading || activeLoopGen === playbackGen,
      getLastMeta: () => ({ ...lastMeta })
    };
  }

  window.VektorTtsPlayer = {
    create: createPlayer,
    createPcm16StreamPlayer,
    decodePcm16Chunk,
    prepareTextForSpeech,
    splitSpeechChunks,
    clampRate,
    getConfig: () => ({ ...sharedConfig })
  };
})();
