"use strict";

// helpers/ollama-manager.js — Живая нагрузка ПК (CPU/RAM/GPU) и менеджер локальных моделей Ollama.
const fs = require("fs");
const path = require("path");
const os = require("os");
const http = require("http");
const { spawn, execFile } = require("child_process");
const _electron = (() => { try { return require("electron"); } catch (_) { return {}; } })();
const { app, ipcMain } = (_electron && typeof _electron === "object") ? _electron : {};

function formatOllamaPullStatus(rawStatus) {
  const s = String(rawStatus || "").trim();
  if (!s) return "Загрузка...";
  if (/[а-яё]/i.test(s)) return s;
  const low = s.toLowerCase();
  if (low === "pulling manifest") return "Получение данных модели...";
  if (/^pulling\s+[0-9a-f]{6,}/i.test(low)) return "Скачивание файла модели";
  if (/^pulling\b/i.test(low)) return "Скачивание модели...";
  if (/verifying\s+sha256/i.test(low)) return "Проверка целостности...";
  if (/writing\s+manifest/i.test(low)) return "Сохранение модели...";
  if (/removing\s+any\s+unused/i.test(low)) return "Очистка временных файлов...";
  if (low === "success") return "Готово!";
  return "Загрузка...";
}

function parseOllamaParamsB(tag, parameterSize = "") {
  const ps = String(parameterSize || "").trim().toLowerCase();
  if (ps) {
    const mB = ps.match(/^(\d+(?:\.\d+)?)\s*b$/);
    if (mB) return parseFloat(mB[1]);
    const mM = ps.match(/^(\d+(?:\.\d+)?)\s*m$/);
    if (mM) return +(parseFloat(mM[1]) / 1000).toFixed(2);
  }
  const s = String(tag || "").toLowerCase();
  const mx = s.match(/(\d+(?:\.\d+)?)x(\d+(?:\.\d+)?)b/);
  if (mx) return parseFloat(mx[1]) * parseFloat(mx[2]);
  const mb = s.match(/[:\-_e](\d+(?:\.\d+)?)b\b/);
  if (mb) return parseFloat(mb[1]);
  const mbAny = s.match(/(\d+(?:\.\d+)?)b\b/);
  if (mbAny) return parseFloat(mbAny[1]);
  const mm = s.match(/[:\-_](\d+(?:\.\d+)?)m\b/);
  if (mm) return +(parseFloat(mm[1]) / 1000).toFixed(2);
  return 0;
}

function inferOllamaCapabilitiesFallback(tag) {
  const s = String(tag || "").toLowerCase();
  const supportsVision = /vl\b|vision|llava|minicpm|pixtral|moondream|gemma3|gemma4|qwen3\.5|qwen3\.6|qwen3\.8|llama3\.2-vision/i.test(s);
  const supportsThinking = /\br1\b|qwen3|qwq|gemma4|gpt-oss|think|reason/i.test(s);
  const supportsToolsNative = /qwen2\.5|qwen3|llama3\.1|llama3\.2|llama3\.3|mistral|gemma4|deepseek-r1|gpt-oss/i.test(s);
  const paramsB = parseOllamaParamsB(s);
  return {
    supportsVision,
    supportsThinking,
    supportsToolsNative,
    paramsB,
    supportsPro: false
  };
}

function estimateOllamaModelSpeed({ sizeGb = 0, paramsB = 7, gpuBw = 0, cpuBw = 32, vramGb = 0, ramGb = 8, isDiscrete = false } = {}) {
  const b = Number(paramsB) > 0 ? Number(paramsB) : 7;
  const resolvedSizeGb = Number(sizeGb) > 0
    ? +Number(sizeGb).toFixed(2)
    : Math.max(0.5, +(b * 0.65 + (b <= 5 ? 0.45 : 0.25)).toFixed(1));
  const vram = Number(vramGb) || 0;
  const ram = Number(ramGb) || 8;
  const gBw = Number(gpuBw) || 0;
  const cBw = Number(cpuBw) || 32;
  const vramAvail = vram >= 6 ? Math.max(0, +(vram - 1.2).toFixed(1)) : vram;
  const needMem = +(resolvedSizeGb + 1.1).toFixed(2); // модель + KV-кэш
  const effReadGb = resolvedSizeGb + 0.65; // веса + чтение KV-кэша/активаций на Windows/llama.cpp

  let estTps = 0;
  let mode = "cpu";
  let status = "hard";
  let note = "";

  if (isDiscrete && gBw > 0 && vramAvail >= needMem) {
    estTps = Math.max(6, Math.round((gBw * 0.54) / effReadGb));
    mode = "gpu";
    status = estTps >= 20 ? "great" : estTps >= 10 ? "ok" : "slow";
    note = "Полностью на видеокарте (GPU)";
  } else if (ram >= needMem + 2) {
    if (isDiscrete && gBw > 0 && vramAvail >= resolvedSizeGb * 0.45) {
      const gpuShare = Math.min(0.8, Math.max(0.15, (vramAvail - 0.6) / resolvedSizeGb));
      const effBw = 1 / ((gpuShare / (gBw * 0.48)) + ((1 - gpuShare) / (cBw * 0.55)));
      estTps = Math.max(3, Math.round(effBw / effReadGb));
      mode = "hybrid";
      status = estTps >= 14 ? "ok" : estTps >= 6 ? "slow" : "hard";
      note = "Частично GPU + ОЗУ (гибрид)";
    } else {
      estTps = Math.max(1, Math.round((cBw * 0.55) / effReadGb));
      mode = "cpu";
      status = estTps >= 12 ? "ok" : estTps >= 5 ? "slow" : "hard";
      note = "Только процессор (CPU + ОЗУ)";
    }
  } else {
    estTps = 0;
    mode = "oom";
    status = "oom";
    note = `Не хватит памяти (нужно ~${Math.ceil(needMem + 2)} ГБ ОЗУ или ${Math.ceil(needMem)} ГБ VRAM)`;
  }

  return { sizeGb: resolvedSizeGb, needMem, estTps, mode, status, note };
}

function getOllamaStorageInfo(customModelsDir) {
  const modelsDir = String(
    customModelsDir
    || process.env.OLLAMA_MODELS
    || path.join(os.homedir(), ".ollama", "models")
  ).trim();
  let probeDir = modelsDir;
  try {
    while (probeDir && !fs.existsSync(probeDir)) {
      const parent = path.dirname(probeDir);
      if (!parent || parent === probeDir) break;
      probeDir = parent;
    }
    if (!probeDir || !fs.existsSync(probeDir)) {
      probeDir = os.homedir();
    }
  } catch (_) {
    probeDir = os.homedir();
  }
  const drive = String((path.parse(probeDir).root || "")).replace(/[\\/]+$/, "");
  try {
    if (typeof fs.statfsSync === "function") {
      const st = fs.statfsSync(probeDir);
      const bsize = Number(st && st.bsize) || 0;
      const bavail = Number(st && st.bavail) || 0;
      const blocks = Number(st && st.blocks) || 0;
      if (bsize > 0) {
        const freeGb = +((bavail * bsize) / (1024 ** 3)).toFixed(1);
        const totalGb = +((blocks * bsize) / (1024 ** 3)).toFixed(1);
        return { ok: true, modelsDir, drive, freeGb, totalGb };
      }
    }
  } catch (_) {}
  return { ok: false, modelsDir, drive, freeGb: 0, totalGb: 0 };
}

function resolveFallbackCloudTagFromHtml(modelBase, tagsHtml) {
  const base = String(modelBase || "").trim();
  const html = String(tagsHtml || "");
  if (!base || !html) return "";
  const escaped = base.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const re = new RegExp(`library/${escaped}:([A-Za-z0-9._-]+)`, "gi");
  const found = [];
  let m;
  while ((m = re.exec(html)) !== null) {
    const t = String(m[1] || "").trim();
    if (t && /cloud/i.test(t) && !found.includes(t)) {
      found.push(t);
    }
  }
  if (!found.length) return "";
  const bare = found.find((t) => /^cloud$/i.test(t));
  if (bare) return `${base}:${bare}`;
  found.sort((a, b) => parseOllamaParamsB(b) - parseOllamaParamsB(a));
  return `${base}:${found[0]}`;
}

function decodeHtmlEntitiesBasic(s) {
  return String(s || "")
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&quot;/g, "\"")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&nbsp;/g, " ");
}

function extractQuantFromTag(tag) {
  const t = String(tag || "").trim();
  if (!t) return "";
  const m = t.match(/(?:^|[-_])(bf16|fp16|f16|fp8|fp4|mxfp4|q8_0|q6_k|q5_k_m|q5_k_s|q5_0|q5_1|q4_k_m|q4_k_s|q4_0|q4_1|q3_k_l|q3_k_m|q3_k_s|q2_k|iq4_xs|iq4_nl|iq3_xxs|iq3_xs|iq2_xxs|iq2_xs|iq1_s|iq1_m|qat)(?=$|[-_])/i);
  return m ? m[1].toUpperCase() : "";
}

function convertSizeUnitToGb(val, unit) {
  const num = Number(val);
  if (!Number.isFinite(num) || num <= 0) return 0;
  const u = String(unit || "").toUpperCase();
  if (u === "TB") return +(num * 1000).toFixed(2);
  if (u === "MB") return Math.max(0.01, +(num / 1024).toFixed(2));
  return Math.max(0.01, +num.toFixed(2));
}

function parseOllamaModelTagsHtml(modelBase, html) {
  const base = String(modelBase || "").trim();
  const rawHtml = String(html || "");
  if (!base || !rawHtml) return { tags: {} };

  const blocks = rawHtml.split(/<div[^>]*class="[^"]*group[^"]*px-4[^"]*py-3[^"]*"[^>]*>/i).slice(1);
  const rows = [];

  for (const block of blocks) {
    const hrefM = block.match(/href="\/library\/([^"]+)"/i);
    if (!hrefM) continue;
    const fullHref = decodeHtmlEntitiesBasic(hrefM[1]).trim();
    const colonIdx = fullHref.indexOf(":");
    if (colonIdx <= 0) continue;
    const hrefBase = fullHref.slice(0, colonIdx).trim();
    if (hrefBase.toLowerCase() !== base.toLowerCase()) continue;
    const tag = fullHref.slice(colonIdx + 1).trim();
    if (!tag) continue;

    const cleanText = decodeHtmlEntitiesBasic(
      block
        .slice(0, 2600)
        .replace(/<script[\s\S]*?<\/script>/gi, "")
        .replace(/<svg[\s\S]*?<\/svg>/gi, "")
        .replace(/<[^>]+>/g, " ")
    )
      .replace(/\s+/g, " ")
      .trim();

    const digestM = cleanText.match(/\b([0-9a-f]{12})\b/i);
    const digest = digestM ? digestM[1].toLowerCase() : "";
    const isCloud = /(^|[-:])cloud$/i.test(tag) || /\b(?:low|medium|high)\s+usage\b/i.test(cleanText);

    let sizeGb = 0;
    let maxSizeGb = 0;
    let sizeText = "";

    if (!isCloud) {
      const rangeM = cleanText.match(/(\d+(?:\.\d+)?)\s*(TB|GB|MB)\s*-\s*(\d+(?:\.\d+)?)\s*(TB|GB|MB)/i);
      if (rangeM) {
        sizeGb = convertSizeUnitToGb(rangeM[1], rangeM[2]);
        maxSizeGb = convertSizeUnitToGb(rangeM[3], rangeM[4]);
        const u1 = rangeM[2].toUpperCase();
        const u2 = rangeM[4].toUpperCase();
        if (u1 === "GB" && u2 === "GB") {
          sizeText = `${rangeM[1]}–${rangeM[3]} ГБ`;
        } else if (u1 === "MB" && u2 === "MB") {
          sizeText = `${rangeM[1]}–${rangeM[3]} МБ`;
        } else {
          sizeText = `${sizeGb}–${maxSizeGb} ГБ`;
        }
      } else {
        const singleM = cleanText.match(/(\d+(?:\.\d+)?)\s*(TB|GB|MB)/i);
        if (singleM) {
          const valNum = Number(singleM[1]);
          const unit = singleM[2].toUpperCase();
          sizeGb = convertSizeUnitToGb(valNum, unit);
          if (unit === "MB" && valNum < 1000) {
            sizeText = `${singleM[1]} МБ`;
          } else {
            sizeText = `${sizeGb} ГБ`;
          }
        }
      }
    }

    const ctxM = cleanText.match(/(\d+(?:\.\d+)?[KM])\s+context\s+window/i);
    const contextWindow = ctxM ? ctxM[1].toUpperCase() : "";
    const quantization = extractQuantFromTag(tag);

    rows.push({
      tag,
      digest,
      sizeGb,
      maxSizeGb,
      sizeText,
      quantization,
      contextWindow,
      isCloud
    });
  }

  const digestToQuant = new Map();
  for (const r of rows) {
    if (!r.digest || !r.quantization) continue;
    const isMlx = /mlx/i.test(r.tag);
    if (!digestToQuant.has(r.digest) || !isMlx) {
      digestToQuant.set(r.digest, r.quantization);
    }
  }

  const tags = {};
  for (const r of rows) {
    const key = r.tag.toLowerCase();
    const resolvedQuant = r.quantization || (r.digest ? (digestToQuant.get(r.digest) || "") : "");
    tags[key] = {
      tag: r.tag,
      sizeGb: r.sizeGb,
      maxSizeGb: r.maxSizeGb,
      sizeText: r.sizeText,
      quantization: resolvedQuant,
      contextWindow: r.contextWindow,
      isCloud: r.isCloud
    };
  }

  return { tags };
}

function parseOllamaPsSnapshot(psJson) {
  const models = psJson && Array.isArray(psJson.models) ? psJson.models : [];
  const out = [];
  for (const m of models) {
    if (!m) continue;
    const name = String(m.name || m.model || "").trim();
    if (!name) continue;
    const size = Math.max(0, Number(m.size) || 0);
    const sizeVram = Math.max(0, Number(m.size_vram) || 0);
    const sizeGb = size > 0 ? +(size / (1024 ** 3)).toFixed(2) : 0;
    const vramGb = sizeVram > 0 ? +(sizeVram / (1024 ** 3)).toFixed(2) : 0;
    const ramGb = size > sizeVram ? +((size - sizeVram) / (1024 ** 3)).toFixed(2) : 0;
    const gpuPct = size > 0 ? Math.max(0, Math.min(100, Math.round((sizeVram / size) * 100))) : 0;
    const contextLength = Math.max(0, Number(m.context_length) || 0);
    out.push({ name, sizeGb, vramGb, ramGb, gpuPct, contextLength });
  }
  return out;
}

function optimizeOllamaChatImages(ollamaMessages, { maxDim = 1024, jpegQuality = 82, resizeBase64Fn = null } = {}) {
  if (!Array.isArray(ollamaMessages) || typeof resizeBase64Fn !== "function") {
    return ollamaMessages;
  }
  let anyChanged = false;
  const next = ollamaMessages.map((m) => {
    if (!m || !Array.isArray(m.images) || !m.images.length) return m;
    let imgChanged = false;
    const nextImages = m.images.map((b64) => {
      if (typeof b64 !== "string" || !b64) return b64;
      try {
        const out = resizeBase64Fn(b64, { maxDim, jpegQuality });
        if (typeof out === "string" && out.length > 0 && out !== b64) {
          imgChanged = true;
          return out;
        }
      } catch (_) {}
      return b64;
    });
    if (!imgChanged) return m;
    anyChanged = true;
    return { ...m, images: nextImages };
  });
  return anyChanged ? next : ollamaMessages;
}

function resolveOllamaNumCtx({ setting = "auto", modelSizeGb = 0, modelContextLength = 32768, vramTotalGb = 0, vramFreeGb = 0 } = {}) {
  const maxModelCtx = Math.max(2048, Number(modelContextLength) || 32768);
  const numSetting = Number(setting);
  if (setting !== "auto" && Number.isFinite(numSetting) && numSetting > 0) {
    return Math.max(2048, Math.min(numSetting, maxModelCtx));
  }
  const effVram = vramFreeGb > 0 ? vramFreeGb : (vramTotalGb > 0 ? Math.max(0, vramTotalGb - 1.3) : 0);
  const sz = Number(modelSizeGb) > 0 ? Number(modelSizeGb) : 4.5;
  const headroom = effVram - sz;
  let chosen = 4096;
  if (effVram > 0 && headroom >= 3.5) chosen = 16384;
  else if (effVram > 0 && headroom >= 2.0) chosen = 12288;
  else if (effVram > 0 && headroom >= 0.7) chosen = 8192;
  return Math.min(chosen, maxModelCtx);
}

function registerOllamaIpc(ctx) {
  const {
    DEFAULT_GEMINI_MODEL,
    getAppConfig,
    getOllamaLibraryWin,
    openOllamaLibraryWindow,
    broadcastConfigSnap,
    saveConfig
  } = ctx;

  // ==================== ЖИВАЯ НАГРУЗКА ПК ДЛЯ ЛОКАЛЬНЫХ ИИ ====================
  let prevCpuTotals = null;
  let nvidiaSmiAvailable = null;
  let lastVramSnap = { at: 0, vramTotalGb: 0, vramFreeGb: 0 };

  async function getOllamaVramSnapshot(force = false) {
    const now = Date.now();
    if (!force && lastVramSnap.at > 0 && (now - lastVramSnap.at < 15000)) {
      return { vramTotalGb: lastVramSnap.vramTotalGb, vramFreeGb: lastVramSnap.vramFreeGb };
    }
    if (nvidiaSmiAvailable === false) {
      return { vramTotalGb: 0, vramFreeGb: 0 };
    }
    const out = await new Promise((resolve) => {
      try {
        execFile(
          "nvidia-smi",
          ["--query-gpu=memory.free,memory.total", "--format=csv,noheader,nounits"],
          { windowsHide: true, timeout: 1400, maxBuffer: 64 * 1024 },
          (err, stdout) => resolve(err ? "" : String(stdout || "").trim())
        );
      } catch (_) {
        resolve("");
      }
    });
    if (out) {
      nvidiaSmiAvailable = true;
      const firstLine = out.split(/\r?\n/)[0] || "";
      const parts = firstLine.split(",").map((s) => parseFloat(s.trim()));
      if (parts.length >= 2 && Number.isFinite(parts[0]) && Number.isFinite(parts[1]) && parts[1] > 0) {
        const vramFreeGb = +(parts[0] / 1024).toFixed(2);
        const vramTotalGb = +(parts[1] / 1024).toFixed(2);
        lastVramSnap = { at: Date.now(), vramTotalGb, vramFreeGb };
        return { vramTotalGb, vramFreeGb };
      }
    } else if (nvidiaSmiAvailable === null) {
      nvidiaSmiAvailable = false;
    }
    return { vramTotalGb: lastVramSnap.vramTotalGb, vramFreeGb: lastVramSnap.vramFreeGb };
  }

  function sampleCpuPercent() {
    const cpus = os.cpus() || [];
    let idle = 0;
    let total = 0;
    for (const c of cpus) {
      const t = c.times || {};
      idle += Number(t.idle || 0);
      total += Number(t.user || 0) + Number(t.nice || 0) + Number(t.sys || 0) + Number(t.idle || 0) + Number(t.irq || 0);
    }
    let pct = 0;
    if (prevCpuTotals && total > prevCpuTotals.total) {
      const dIdle = idle - prevCpuTotals.idle;
      const dTot = total - prevCpuTotals.total;
      pct = Math.max(0, Math.min(100, Math.round((1 - dIdle / dTot) * 100)));
    }
    prevCpuTotals = { idle, total };
    return pct;
  }

  let lastPsSnap = { at: 0, models: [] };

  async function fetchOllamaPsCached() {
    const now = Date.now();
    if (lastPsSnap.at > 0 && (now - lastPsSnap.at < 2500)) {
      return lastPsSnap.models;
    }
    try {
      const ctrl = new AbortController();
      const tm = setTimeout(() => ctrl.abort(), 650);
      const resp = await fetch("http://127.0.0.1:11434/api/ps", { signal: ctrl.signal });
      clearTimeout(tm);
      if (resp.ok) {
        const j = await resp.json().catch(() => null);
        const models = parseOllamaPsSnapshot(j);
        lastPsSnap = { at: Date.now(), models };
        return models;
      }
    } catch (_) {}
    lastPsSnap = { at: Date.now(), models: [] };
    return [];
  }

  ipcMain.handle("pc-live-load", async () => {
    const ollamaPsPromise = fetchOllamaPsCached();
    const cpuPct = sampleCpuPercent();
    const totalMem = os.totalmem() || 1;
    const freeMem = os.freemem() || 0;
    const usedMem = Math.max(0, totalMem - freeMem);
    const ramTotalGb = +(totalMem / (1024 ** 3)).toFixed(1);
    const ramUsedGb = +(usedMem / (1024 ** 3)).toFixed(1);
    const ramPct = Math.max(0, Math.min(100, Math.round((usedMem / totalMem) * 100)));

    let hasGpuLoad = false;
    let gpuPct = 0;
    let vramUsedGb = 0;
    let vramTotalGb = 0;

    if (nvidiaSmiAvailable !== false) {
      const out = await new Promise((resolve) => {
        try {
          execFile(
            "nvidia-smi",
            ["--query-gpu=utilization.gpu,memory.used,memory.total", "--format=csv,noheader,nounits"],
            { windowsHide: true, timeout: 1400, maxBuffer: 64 * 1024 },
            (err, stdout) => resolve(err ? "" : String(stdout || "").trim())
          );
        } catch (_) {
          resolve("");
        }
      });
      if (out) {
        nvidiaSmiAvailable = true;
        const firstLine = out.split(/\r?\n/)[0] || "";
        const parts = firstLine.split(",").map((s) => parseFloat(s.trim()));
        if (parts.length >= 3 && Number.isFinite(parts[0]) && Number.isFinite(parts[2]) && parts[2] > 0) {
          hasGpuLoad = true;
          gpuPct = Math.max(0, Math.min(100, Math.round(parts[0])));
          vramUsedGb = +(parts[1] / 1024).toFixed(1);
          vramTotalGb = +(parts[2] / 1024).toFixed(1);
          lastVramSnap = {
            at: Date.now(),
            vramTotalGb: +(parts[2] / 1024).toFixed(2),
            vramFreeGb: +(Math.max(0, parts[2] - parts[1]) / 1024).toFixed(2)
          };
        }
      } else if (nvidiaSmiAvailable === null) {
        nvidiaSmiAvailable = false;
      }
    }

    const ollamaPs = await ollamaPsPromise;
    return {
      ok: true,
      cpuPct,
      ramPct,
      ramUsedGb,
      ramTotalGb,
      hasGpuLoad,
      gpuPct,
      vramUsedGb,
      vramTotalGb,
      ollamaPs
    };
  });

  // ==================== КАТАЛОГ И МЕНЕДЖЕР МОДЕЛЕЙ OLLAMA ====================
  let ollamaLibraryCache = { items: [], fetchedAt: 0 };
  const ollamaActivePulls = new Map();
  const OLLAMA_TAGS_TTL_MS = 6 * 60 * 60 * 1000;
  const OLLAMA_TAGS_DISK_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;
  const OLLAMA_TAGS_DISK_MAX_MODELS = 250;
  const ollamaModelTagsCache = new Map(); // modelBaseLower -> { fetchedAt, tags }
  const ollamaTagsInFlight = new Map(); // modelBaseLower -> Promise
  let ollamaTagsDiskLoaded = false;
  let ollamaTagsSaveTimer = null;

  function getOllamaTagsCachePath() {
    try {
      if (app && typeof app.getPath === "function") {
        return path.join(app.getPath("userData"), "ollama-tags-cache.json");
      }
    } catch (_) {}
    return "";
  }

  function loadOllamaTagsDiskCacheOnce() {
    if (ollamaTagsDiskLoaded) return;
    ollamaTagsDiskLoaded = true;
    const cachePath = getOllamaTagsCachePath();
    if (!cachePath) return;
    try {
      if (!fs.existsSync(cachePath)) return;
      const raw = fs.readFileSync(cachePath, "utf8");
      const parsed = JSON.parse(raw);
      if (!parsed || typeof parsed !== "object") return;
      const now = Date.now();
      for (const [k, v] of Object.entries(parsed)) {
        if (!v || typeof v !== "object" || !v.tags || typeof v.tags !== "object") continue;
        const fetchedAt = Number(v.fetchedAt) || 0;
        if (!fetchedAt || (now - fetchedAt > OLLAMA_TAGS_DISK_MAX_AGE_MS)) continue;
        ollamaModelTagsCache.set(String(k).toLowerCase(), { fetchedAt, tags: v.tags });
      }
    } catch (_) {}
  }

  function scheduleSaveOllamaTagsDiskCache() {
    const cachePath = getOllamaTagsCachePath();
    if (!cachePath) return;
    if (ollamaTagsSaveTimer) clearTimeout(ollamaTagsSaveTimer);
    ollamaTagsSaveTimer = setTimeout(() => {
      ollamaTagsSaveTimer = null;
      try {
        const now = Date.now();
        const entries = Array.from(ollamaModelTagsCache.entries())
          .filter(([, v]) => v && v.fetchedAt && (now - v.fetchedAt <= OLLAMA_TAGS_DISK_MAX_AGE_MS))
          .sort((a, b) => (b[1].fetchedAt || 0) - (a[1].fetchedAt || 0))
          .slice(0, OLLAMA_TAGS_DISK_MAX_MODELS);
        const obj = {};
        for (const [k, v] of entries) obj[k] = v;
        fs.writeFileSync(cachePath, JSON.stringify(obj), "utf8");
      } catch (_) {}
    }, 1500);
  }

  function getFreshCachedTagMetaObject() {
    loadOllamaTagsDiskCacheOnce();
    const now = Date.now();
    const out = {};
    for (const [k, v] of ollamaModelTagsCache.entries()) {
      if (v && v.tags && (now - (Number(v.fetchedAt) || 0) < OLLAMA_TAGS_TTL_MS)) {
        out[k] = v.tags;
      }
    }
    return out;
  }

  async function fetchOllamaModelTags(modelBase, { force = false } = {}) {
    loadOllamaTagsDiskCacheOnce();
    const base = String(modelBase || "").trim().split(":")[0].trim();
    if (!base || base.includes("/") || base.includes("..") || !isValidOllamaModelTag(base)) {
      return { ok: false, model: base, tags: {}, error: "Некорректное имя модели" };
    }
    const key = base.toLowerCase();
    const cached = ollamaModelTagsCache.get(key);
    if (!force && cached && (Date.now() - cached.fetchedAt < OLLAMA_TAGS_TTL_MS)) {
      return { ok: true, model: base, tags: cached.tags, cached: true, fetchedAt: cached.fetchedAt };
    }
    if (ollamaTagsInFlight.has(key)) {
      return ollamaTagsInFlight.get(key);
    }

    const p = (async () => {
      try {
        const ctrl = new AbortController();
        const tm = setTimeout(() => ctrl.abort(), 10000);
        const ver = (app && typeof app.getVersion === "function") ? app.getVersion() : "1.0.0";
        const resp = await fetch(`https://ollama.com/library/${encodeURIComponent(base)}/tags`, {
          headers: { "User-Agent": `VektorAI/${ver}` },
          signal: ctrl.signal
        });
        clearTimeout(tm);
        if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
        const html = await resp.text();
        const parsed = parseOllamaModelTagsHtml(base, html);
        const tagCount = parsed && parsed.tags ? Object.keys(parsed.tags).length : 0;
        if (tagCount > 0) {
          const entry = { fetchedAt: Date.now(), tags: parsed.tags };
          ollamaModelTagsCache.set(key, entry);
          scheduleSaveOllamaTagsDiskCache();
          return { ok: true, model: base, tags: entry.tags, cached: false, fetchedAt: entry.fetchedAt };
        }
        return { ok: false, model: base, tags: (cached && cached.tags) || {}, error: "Теги на странице не найдены" };
      } catch (e) {
        return {
          ok: false,
          model: base,
          tags: (cached && cached.tags) || {},
          error: (e && e.message) || "Не удалось загрузить теги модели"
        };
      } finally {
        ollamaTagsInFlight.delete(key);
      }
    })();

    ollamaTagsInFlight.set(key, p);
    return p;
  }

  function decodeHtmlEntitiesSimple(s) {
    return String(s || "")
      .replace(/&#39;|&apos;/g, "'")
      .replace(/&quot;/g, "\"")
      .replace(/&amp;/g, "&")
      .replace(/&lt;/g, "<")
      .replace(/&gt;/g, ">")
      .replace(/&nbsp;/g, " ");
  }

  function isLocalOllamaUrl(url) {
    return /127\.0\.0\.1:11434|localhost:11434/i.test(String(url || ""));
  }

  function isValidOllamaModelTag(tag) {
    const s = String(tag || "").trim();
    if (!s || s.length > 120) return false;
    return /^[a-z0-9][a-z0-9._:/-]*$/i.test(s);
  }

  function ollamaTagMatches(a, b) {
    const x = String(a || "").trim().toLowerCase();
    const y = String(b || "").trim().toLowerCase();
    if (!x || !y) return false;
    return x === y || `${x}:latest` === y || x === `${y}:latest`;
  }

  function pruneLocalOllamaProviders(installedList = [], { ollamaRunning = false } = {}) {
    const before = Array.isArray(getAppConfig().customProviders) ? getAppConfig().customProviders : [];
    if (!before.length) return false;
    const installedNames = Array.isArray(installedList)
      ? installedList.map((m) => (typeof m === "string" ? m : String((m && m.name) || ""))).filter(Boolean)
      : [];
    const removedIds = new Set();
    const after = before.filter((p) => {
      if (!p || !isLocalOllamaUrl(p.apiUrl)) return true;
      const m = String(p.model || "").trim();
      // Явно невалидные строки (пробелы, кириллица, "ollama run ...") удаляем всегда
      if (!isValidOllamaModelTag(m)) {
        removedIds.add(`custom:${p.id}`);
        return false;
      }
      // Если Ollama запущена — оставляем только реально скачанные модели
      if (ollamaRunning) {
        const exists = installedNames.some((inst) => ollamaTagMatches(inst, m));
        if (!exists) {
          removedIds.add(`custom:${p.id}`);
          return false;
        }
      }
      return true;
    });
    if (removedIds.size === 0) return false;
    getAppConfig().customProviders = after;
    if (Array.isArray(getAppConfig().favoriteModels)) {
      getAppConfig().favoriteModels = getAppConfig().favoriteModels.filter((fid) => !removedIds.has(String(fid || "")));
    }
    if (removedIds.has(String(getAppConfig().agentModel || ""))) {
      getAppConfig().agentModel = DEFAULT_GEMINI_MODEL;
    }
    if (removedIds.has(String(getAppConfig().previousAgentModel || ""))) {
      getAppConfig().previousAgentModel = "";
    }
    saveConfig();
    broadcastConfigSnap();
    return true;
  }

  let _ollamaSyncCache = { at: 0, running: false, installed: [] };
  const ollamaModelInfoCache = new Map(); // lowercase tag -> { at, capabilities, supportsVision, supportsThinking, supportsToolsNative, contextLength, parameterSize, quantization, sizeGb }
  const lastResolvedOllamaCtx = new Map(); // lowercase tag -> number

  function getCachedOllamaModelInfo(tag) {
    const key = String(tag || "").trim().toLowerCase();
    if (!key) return null;
    return ollamaModelInfoCache.get(key) || ollamaModelInfoCache.get(`${key}:latest`) || null;
  }

  function getResolvedOllamaNumCtx(tag) {
    const key = String(tag || "").trim().toLowerCase();
    if (!key) return 8192;
    return lastResolvedOllamaCtx.get(key) || lastResolvedOllamaCtx.get(`${key}:latest`) || 8192;
  }

  function setResolvedOllamaNumCtx(tag, numCtx) {
    const key = String(tag || "").trim().toLowerCase();
    const val = Number(numCtx);
    if (key && Number.isFinite(val) && val > 0) {
      lastResolvedOllamaCtx.set(key, val);
    }
  }

  async function inspectOllamaModel(tag, { force = false } = {}) {
    const cleanTag = String(tag || "").trim();
    const key = cleanTag.toLowerCase();
    const fb = inferOllamaCapabilitiesFallback(cleanTag);
    const instItem = (_ollamaSyncCache.installed || []).find((m) => m && ollamaTagMatches(m.name, cleanTag));
    const instSizeGb = instItem && Number(instItem.sizeGb) > 0 ? Number(instItem.sizeGb) : 0;

    if (!key) {
      return { ...fb, capabilities: [], contextLength: 32768, parameterSize: "", quantization: "", sizeGb: 0 };
    }
    const cached = ollamaModelInfoCache.get(key);
    if (!force && cached && (Date.now() - cached.at < 5 * 60 * 1000)) {
      if (instSizeGb > 0 && !cached.sizeGb) cached.sizeGb = instSizeGb;
      return cached;
    }

    try {
      const ctrl = new AbortController();
      const tm = setTimeout(() => ctrl.abort(), 1800);
      const resp = await fetch("http://127.0.0.1:11434/api/show", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name: cleanTag }),
        signal: ctrl.signal
      });
      clearTimeout(tm);
      if (resp.ok) {
        const j = await resp.json().catch(() => null);
        if (j && typeof j === "object") {
          const caps = Array.isArray(j.capabilities)
            ? j.capabilities.map((c) => String(c || "").trim().toLowerCase()).filter(Boolean)
            : [];
          const hasCaps = caps.length > 0;
          const mInfo = (j.model_info && typeof j.model_info === "object") ? j.model_info : {};
          const ctxKey = Object.keys(mInfo).find((k) => k.endsWith(".context_length"));
          const rawCtx = ctxKey ? Number(mInfo[ctxKey]) : 0;
          const contextLength = rawCtx > 0 ? rawCtx : 32768;
          const details = (j.details && typeof j.details === "object") ? j.details : {};
          const parameterSize = String(details.parameter_size || "").trim();
          const supportsToolsNative = hasCaps ? caps.includes("tools") : fb.supportsToolsNative;
          const paramsB = parseOllamaParamsB(cleanTag, parameterSize);
          const info = {
            at: Date.now(),
            capabilities: caps,
            supportsVision: hasCaps ? caps.includes("vision") : fb.supportsVision,
            supportsThinking: hasCaps ? caps.includes("thinking") : fb.supportsThinking,
            supportsToolsNative,
            paramsB,
            supportsPro: false,
            contextLength,
            parameterSize,
            quantization: String(details.quantization_level || "").trim(),
            sizeGb: instSizeGb
          };
          ollamaModelInfoCache.set(key, info);
          return info;
        }
      }
    } catch (_) {}

    const fallbackInfo = {
      at: Date.now(),
      capabilities: [],
      ...fb,
      contextLength: 32768,
      parameterSize: "",
      quantization: "",
      sizeGb: instSizeGb
    };
    return fallbackInfo;
  }
  function syncAddLocalOllamaProviders(installedList = [], { ollamaRunning = false } = {}) {
    if (!ollamaRunning || !Array.isArray(installedList) || !installedList.length) return false;
    const cur = Array.isArray(getAppConfig().customProviders) ? getAppConfig().customProviders : [];
    const existingLocalModels = cur
      .filter((p) => p && isLocalOllamaUrl(p.apiUrl) && p.model)
      .map((p) => String(p.model).trim());
    const next = [...cur];
    let added = false;
    for (const item of installedList) {
      const name = typeof item === "string" ? item.trim() : String((item && item.name) || "").trim();
      if (!name || !isValidOllamaModelTag(name)) continue;
      if (/embed|bge-|mxbai|all-minilm|rerank/i.test(name)) continue;
      if (existingLocalModels.some((m) => ollamaTagMatches(m, name))) continue;
      next.push({
        id: `cp_ollama_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`,
        name: "Ollama (локально)",
        apiUrl: "http://127.0.0.1:11434/v1/chat/completions",
        model: name,
        apiKey: ""
      });
      existingLocalModels.push(name);
      added = true;
    }
    if (!added) return false;
    getAppConfig().customProviders = next;
    saveConfig();
    broadcastConfigSnap();
    return true;
  }

  async function syncInstalledOllamaCustomProviders(force = false) {
    const now = Date.now();
    let local = _ollamaSyncCache;
    if (force || (now - _ollamaSyncCache.at > 4000)) {
      const fresh = await fetchLocalOllamaTags();
      _ollamaSyncCache = { at: Date.now(), running: fresh.running, installed: fresh.installed };
      local = _ollamaSyncCache;
    }
    pruneLocalOllamaProviders(local.installed, { ollamaRunning: local.running });
    syncAddLocalOllamaProviders(local.installed, { ollamaRunning: local.running });
    return { running: local.running, installed: local.installed };
  }

  async function fetchLocalOllamaTags() {
    let running = false;
    const installed = [];
    try {
      const ctrl = new AbortController();
      const tm = setTimeout(() => ctrl.abort(), 1400);
      const resp = await fetch("http://127.0.0.1:11434/api/tags", { signal: ctrl.signal });
      clearTimeout(tm);
      if (resp.ok) {
        running = true;
        const j = await resp.json().catch(() => null);
        if (j && Array.isArray(j.models)) {
          for (const m of j.models) {
            const name = String(m.name || "").trim();
            if (!name) continue;
            const sizeBytes = Number(m.size || 0);
            installed.push({
              name,
              sizeGb: sizeBytes > 0 ? +(sizeBytes / (1024 ** 3)).toFixed(2) : 0,
              modifiedAt: m.modified_at || ""
            });
          }
        }
      }
    } catch (_) {}
    return { running, installed };
  }

  ipcMain.handle("ollama-get-installed", async (_ev, { force } = {}) => {
    const local = await syncInstalledOllamaCustomProviders(Boolean(force));
    return { ok: true, running: local.running, installed: local.installed };
  });

  async function findOllamaExecutable() {
    const localApp = process.env.LOCALAPPDATA || path.join(os.homedir(), "AppData", "Local");
    const progFiles = process.env.ProgramFiles || "C:\\Program Files";
    const guiCandidates = [
      path.join(localApp, "Programs", "Ollama", "ollama app.exe"),
      path.join(progFiles, "Ollama", "ollama app.exe")
    ];
    for (const p of guiCandidates) {
      try { if (fs.existsSync(p)) return { exe: p, args: [], isGui: true }; } catch (_) {}
    }
    const cliCandidates = [
      path.join(localApp, "Programs", "Ollama", "ollama.exe"),
      path.join(progFiles, "Ollama", "ollama.exe")
    ];
    for (const p of cliCandidates) {
      try { if (fs.existsSync(p)) return { exe: p, args: ["serve"], isGui: false }; } catch (_) {}
    }
    // Попробуем найти через where ollama (если установлена в нестандартную папку и прописана в PATH)
    try {
      const found = await new Promise((resolve) => {
        execFile("where.exe", ["ollama"], { windowsHide: true, timeout: 3000 }, (err, stdout) => {
          if (err || !stdout) return resolve("");
          const first = String(stdout).split(/\r?\n/).map((s) => s.trim()).find((s) => s && fs.existsSync(s));
          resolve(first || "");
        });
      });
      if (found) {
        const guiSibling = path.join(path.dirname(found), "ollama app.exe");
        if (fs.existsSync(guiSibling)) return { exe: guiSibling, args: [], isGui: true };
        return { exe: found, args: ["serve"], isGui: false };
      }
    } catch (_) {}
    return null;
  }

  ipcMain.handle("ollama-start-service", async () => {
    const pre = await fetchLocalOllamaTags();
    if (pre.running) {
      _ollamaSyncCache = { at: Date.now(), running: true, installed: pre.installed };
      pruneLocalOllamaProviders(pre.installed, { ollamaRunning: true });
      syncAddLocalOllamaProviders(pre.installed, { ollamaRunning: true });
      return { ok: true, alreadyRunning: true, running: true, installed: pre.installed };
    }
    const bin = await findOllamaExecutable();
    if (!bin) {
      return {
        ok: false,
        notInstalled: true,
        error: "Ollama не найдена на компьютере. Скачайте и установите её с ollama.com/download"
      };
    }
    try {
      const child = spawn(bin.exe, bin.args, {
        detached: true,
        stdio: "ignore",
        windowsHide: !bin.isGui
      });
      child.unref();
    } catch (e) {
      return { ok: false, error: `Не удалось запустить Ollama: ${(e && e.message) || e}` };
    }
    // Ждём до 10 секунд, пока локальный сервер 127.0.0.1:11434 поднимется
    for (let i = 0; i < 20; i++) {
      await new Promise((r) => setTimeout(r, 500));
      const cur = await fetchLocalOllamaTags();
      if (cur.running) {
        _ollamaSyncCache = { at: Date.now(), running: true, installed: cur.installed };
        pruneLocalOllamaProviders(cur.installed, { ollamaRunning: true });
        syncAddLocalOllamaProviders(cur.installed, { ollamaRunning: true });
        return { ok: true, running: true, installed: cur.installed };
      }
    }
    return {
      ok: false,
      error: "Ollama запускается слишком долго. Проверьте иконку 🦙 в трее и нажмите «Обновить» через пару секунд."
    };
  });

  ipcMain.on("open-ollama-library", () => {
    openOllamaLibraryWindow();
  });

  ipcMain.handle("ollama-fetch-model-tags", async (_ev, { model, force } = {}) => {
    return fetchOllamaModelTags(model, { force: Boolean(force) });
  });

  ipcMain.handle("ollama-library-fetch", async (_ev, { force } = {}) => {
    const localPromise = fetchLocalOllamaTags();
    let items = ollamaLibraryCache.items;
    let fetchError = "";

    if (force || !items.length || (Date.now() - ollamaLibraryCache.fetchedAt > 10 * 60 * 1000)) {
      try {
        const ctrl = new AbortController();
        const tm = setTimeout(() => ctrl.abort(), 15000);
        const r = await fetch("https://ollama.com/library", {
          headers: { "User-Agent": `VektorAI/${app.getVersion()}` },
          signal: ctrl.signal
        });
        clearTimeout(tm);
        if (!r.ok) throw new Error(`HTTP ${r.status}`);
        const html = await r.text();
        const blocks = html.split(/<li\s+class="flex items-baseline border-b/i).slice(1);
        const parsed = [];
        for (const raw of blocks) {
          const li = raw.split("</li>")[0] || "";
          const nameM = li.match(/href="\/library\/([^"]+)"/);
          if (!nameM) continue;
          const name = decodeHtmlEntitiesSimple(nameM[1]).trim();
          const descM = li.match(/<p[^>]*class="[^"]*max-w-lg[^"]*"[^>]*>([\s\S]*?)<\/p>/i);
          const desc = descM ? decodeHtmlEntitiesSimple(descM[1].replace(/<[^>]+>/g, "")).replace(/\s+/g, " ").trim() : "";
          const caps = [...li.matchAll(/bg-indigo-50[^>]*>([^<]+)</gi)].map((m) => decodeHtmlEntitiesSimple(m[1]).trim().toLowerCase()).filter(Boolean);
          const sizes = [...li.matchAll(/bg-\[#ddf4ff\][^>]*>([^<]+)</gi)].map((m) => decodeHtmlEntitiesSimple(m[1]).trim()).filter(Boolean);
          const hasCloud = /bg-cyan-50[^>]*>\s*cloud\s*</i.test(li);
          const cloudOnly = hasCloud && sizes.length === 0;
          parsed.push({
            name,
            desc,
            caps: Array.from(new Set(caps)),
            sizes: Array.from(new Set(sizes)),
            hasCloud,
            cloudOnly,
            url: `https://ollama.com/library/${encodeURIComponent(name)}`
          });
        }
        if (parsed.length) {
          items = parsed;
          ollamaLibraryCache = { items: parsed, fetchedAt: Date.now() };
        }
      } catch (e) {
        fetchError = (e && e.message) || "Не удалось загрузить ollama.com/library";
      }
    }

    const local = await localPromise;
    _ollamaSyncCache = { at: Date.now(), running: local.running, installed: local.installed };
    pruneLocalOllamaProviders(local.installed, { ollamaRunning: local.running });
    return {
      ok: true,
      items,
      fetchError,
      ollamaRunning: local.running,
      installed: local.installed,
      activePulls: Array.from(ollamaActivePulls.keys()),
      cachedTagMeta: getFreshCachedTagMetaObject()
    };
  });

  ipcMain.handle("ollama-pull-model", async (ev, { model } = {}) => {
    const tag = String(model || "").trim();
    if (!tag) return { ok: false, error: "Не указана модель" };
    if (ollamaActivePulls.has(tag)) return { ok: false, error: "Модель уже скачивается..." };

    const sendProg = (payload) => {
      const msg = { model: tag, ...payload };
      try { if (ev.sender && !ev.sender.isDestroyed()) ev.sender.send("ollama-pull-progress", msg); } catch (_) {}
      try {
        if (getOllamaLibraryWin() && !getOllamaLibraryWin().isDestroyed() && getOllamaLibraryWin().webContents !== ev.sender) {
          getOllamaLibraryWin().webContents.send("ollama-pull-progress", msg);
        }
      } catch (_) {}
    };

    const ctrl = new AbortController();
    ollamaActivePulls.set(tag, ctrl);
    sendProg({ phase: "starting", status: "Подключение к Ollama...", percent: 0 });

    async function pullTagOnce(targetTag) {
      const resp = await fetch("http://127.0.0.1:11434/api/pull", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name: targetTag, stream: true }),
        signal: ctrl.signal
      });
      if (!resp.ok || !resp.body) {
        const errTxt = await resp.text().catch(() => "");
        throw new Error(errTxt || `Ollama ответила HTTP ${resp.status}`);
      }
      const reader = resp.body.getReader();
      const dec = new TextDecoder("utf-8");
      let buf = "";
      let lastEmit = 0;

      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        buf += dec.decode(value, { stream: true });
        const lines = buf.split("\n");
        buf = lines.pop() || "";
        for (const rawLine of lines) {
          const line = rawLine.trim();
          if (!line) continue;
          let obj = null;
          try { obj = JSON.parse(line); } catch (_) {}
          if (!obj) continue;
          if (obj.error) throw new Error(obj.error);
          const total = Number(obj.total || 0);
          const completed = Number(obj.completed || 0);
          const now = Date.now();
          if (now - lastEmit > 140 || obj.status === "success" || (total > 0 && completed >= total)) {
            lastEmit = now;
            sendProg({
              phase: obj.status === "success" ? "done" : "downloading",
              status: formatOllamaPullStatus(obj.status),
              percent: total > 0 ? Math.min(100, Math.round((completed / total) * 100)) : 0,
              completedMb: completed > 0 ? +(completed / (1024 * 1024)).toFixed(1) : 0,
              totalMb: total > 0 ? +(total / (1024 * 1024)).toFixed(1) : 0
            });
          }
        }
      }
    }

    try {
      let finalTag = tag;
      try {
        await pullTagOnce(tag);
      } catch (firstErr) {
        const firstMsg = String((firstErr && firstErr.message) || "");
        if (!ctrl.signal.aborted && /:cloud$/i.test(tag) && /manifest.*does not exist|file does not exist|not found/i.test(firstMsg)) {
          const base = tag.replace(/:cloud$/i, "");
          sendProg({ phase: "starting", status: "Поиск облачного тега на ollama.com...", percent: 0 });
          let altTag = "";
          try {
            const tr = await fetch(`https://ollama.com/library/${encodeURIComponent(base)}/tags`, {
              headers: { "User-Agent": `VektorAI/${app.getVersion()}` },
              signal: ctrl.signal
            });
            if (tr.ok) {
              const tagsHtml = await tr.text();
              altTag = resolveFallbackCloudTagFromHtml(base, tagsHtml);
            }
          } catch (_) {}
          if (altTag && altTag.toLowerCase() !== tag.toLowerCase()) {
            finalTag = altTag;
            await pullTagOnce(altTag);
          } else {
            throw firstErr;
          }
        } else {
          throw firstErr;
        }
      }
      sendProg({ phase: "done", status: "Готово!", percent: 100 });
      const local = await syncInstalledOllamaCustomProviders(true);
      return { ok: true, model: finalTag, installed: local.installed };
    } catch (e) {
      const aborted = ctrl.signal.aborted;
      const rawMsg = (e && e.message) ? String(e.message) : "";
      const friendlyErr = /unauthorized|sign\s*in|401|authentication/i.test(rawMsg)
        ? "Для подключения Ollama Cloud нужно один раз войти в аккаунт Ollama: откройте приложение Ollama → Sign in или выполните в терминале «ollama signin»."
        : (/manifest.*file does not exist|file does not exist/i.test(rawMsg)
            ? "Эта модель не имеет локальных файлов для скачивания (доступна только в облаке Ollama Cloud или требуется другой тег размера)."
            : (rawMsg || "Не удалось скачать модель (проверьте, запущена ли Ollama)"));
      const msg = aborted ? "Скачивание отменено" : friendlyErr;
      sendProg({ phase: aborted ? "aborted" : "error", status: msg, error: msg });
      return { ok: false, aborted, error: msg };
    } finally {
      ollamaActivePulls.delete(tag);
    }
  });

  ipcMain.on("ollama-pull-abort", (_ev, { model } = {}) => {
    const tag = String(model || "").trim();
    const ctrl = ollamaActivePulls.get(tag);
    if (ctrl) {
      try { ctrl.abort(); } catch (_) {}
      ollamaActivePulls.delete(tag);
    }
  });

  ipcMain.handle("ollama-delete-model", async (_ev, { model } = {}) => {
    const tag = String(model || "").trim();
    if (!tag) return { ok: false, error: "Не указана модель" };
    try {
      const resp = await fetch("http://127.0.0.1:11434/api/delete", {
        method: "DELETE",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name: tag })
      });
      if (!resp.ok) {
        const t = await resp.text().catch(() => "");
        throw new Error(t || `HTTP ${resp.status}`);
      }
      // Убираем удалённую модель из привязанных customProviders, звёздочек (favoriteModels) и активного выбора
      const before = Array.isArray(getAppConfig().customProviders) ? getAppConfig().customProviders : [];
      const removedIds = new Set();
      const after = before.filter((p) => {
        const isLocal = /127\.0\.0\.1:11434|localhost:11434/i.test(String(p.apiUrl || ""));
        const mLow = String(p.model || "").trim().toLowerCase();
        const tagLow = tag.toLowerCase();
        const same = mLow === tagLow || `${mLow}:latest` === tagLow || mLow === `${tagLow}:latest`;
        if (isLocal && same) {
          removedIds.add(`custom:${p.id}`);
          return false;
        }
        return true;
      });
      if (removedIds.size > 0) {
        getAppConfig().customProviders = after;
        if (Array.isArray(getAppConfig().favoriteModels)) {
          getAppConfig().favoriteModels = getAppConfig().favoriteModels.filter((fid) => !removedIds.has(String(fid || "")));
        }
        if (removedIds.has(String(getAppConfig().agentModel || ""))) {
          getAppConfig().agentModel = DEFAULT_GEMINI_MODEL;
        }
        if (removedIds.has(String(getAppConfig().previousAgentModel || ""))) {
          getAppConfig().previousAgentModel = "";
        }
        saveConfig();
        broadcastConfigSnap();
      }
      const local = await fetchLocalOllamaTags();
      _ollamaSyncCache = { at: Date.now(), running: local.running, installed: local.installed };
      return { ok: true, model: tag, installed: local.installed };
    } catch (e) {
      return { ok: false, error: (e && e.message) || "Не удалось удалить модель" };
    }
  });

  ipcMain.handle("ollama-unload-model", async (_ev, { model } = {}) => {
    const tag = String(model || "").trim();
    if (!tag) return { ok: false, error: "Не указана модель" };
    try {
      const ctrl = new AbortController();
      const tm = setTimeout(() => ctrl.abort(), 5000);
      const resp = await fetch("http://127.0.0.1:11434/api/generate", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ model: tag, keep_alive: 0 }),
        signal: ctrl.signal
      });
      clearTimeout(tm);
      if (!resp.ok) {
        const t = await resp.text().catch(() => "");
        throw new Error(t || `HTTP ${resp.status}`);
      }
      return { ok: true, model: tag };
    } catch (e) {
      return { ok: false, error: (e && e.message) || "Не удалось выгрузить модель" };
    }
  });

  ipcMain.handle("ollama-benchmark-model", async (_ev, { model } = {}) => {
    const tag = String(model || "").trim();
    if (!tag) return { ok: false, error: "Не указана модель" };
    try {
      const ctrl = new AbortController();
      const tm = setTimeout(() => ctrl.abort(), 50000);
      const t0 = Date.now();
      const resolvedCtx = getResolvedOllamaNumCtx(tag) || 4096;
      const bodyObj = {
        model: tag,
        prompt: "Count from 1 to 25 separated by commas.",
        stream: false,
        think: false,
        options: {
          num_predict: 48,
          num_ctx: Math.min(8192, Math.max(2048, resolvedCtx)),
          temperature: 0
        }
      };
      let resp = await fetch("http://127.0.0.1:11434/api/generate", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(bodyObj),
        signal: ctrl.signal
      });
      if (resp.status === 400) {
        const errFirst = await resp.text().catch(() => "");
        if (/think/i.test(errFirst)) {
          delete bodyObj.think;
          resp = await fetch("http://127.0.0.1:11434/api/generate", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(bodyObj),
            signal: ctrl.signal
          });
        } else {
          clearTimeout(tm);
          throw new Error(errFirst || `HTTP ${resp.status}`);
        }
      }
      clearTimeout(tm);
      if (!resp.ok) {
        const t = await resp.text().catch(() => "");
        throw new Error(t || `HTTP ${resp.status}`);
      }
      const j = await resp.json();
      const evalCount = Number(j.eval_count || 0);
      const evalNs = Number(j.eval_duration || 0);
      const loadNs = Number(j.load_duration || 0);
      const tps = evalCount > 0 && evalNs > 0 ? +(evalCount / (evalNs / 1e9)).toFixed(1) : 0;
      const loadSec = loadNs > 0 ? +(loadNs / 1e9).toFixed(2) : +((Date.now() - t0) / 1000).toFixed(2);
      return { ok: true, model: tag, tps, evalCount, loadSec };
    } catch (e) {
      return { ok: false, error: (e && e.message) || "Не удалось выполнить замер (проверьте, запущена ли Ollama)" };
    }
  });

  ipcMain.handle("ollama-check-pc", async () => {
    const cpus = os.cpus() || [];
    const cpuModel = (cpus[0] && cpus[0].model ? String(cpus[0].model).replace(/\s+/g, " ").trim() : "Неизвестный CPU");
    const cpuCores = cpus.length || 4;
    const ramGb = Math.max(1, Math.round(os.totalmem() / (1024 ** 3)));

    const runCmdText = (exe, args, timeoutMs = 2800) => new Promise((resolve) => {
      try {
        execFile(exe, args, { windowsHide: true, timeout: timeoutMs, maxBuffer: 512 * 1024 }, (err, stdout) => {
          resolve(err ? "" : String(stdout || "").trim());
        });
      } catch (_) {
        resolve("");
      }
    });

    // 1. Точное определение GPU и VRAM (сначала nvidia-smi, затем реестр Windows 64-bit qwMemorySize)
    let gpus = [];
    const nvOut = await runCmdText("nvidia-smi", ["--query-gpu=name,memory.total", "--format=csv,noheader,nounits"], 2400);
    if (nvOut) {
      for (const line of nvOut.split(/\r?\n/)) {
        const parts = line.split(",");
        if (parts.length >= 2) {
          const name = parts[0].trim();
          const mb = parseFloat(parts[1].trim()) || 0;
          if (name && mb > 256) gpus.push({ name, vramGb: +(mb / 1024).toFixed(1), vendor: "nvidia" });
        }
      }
    }
    if (!gpus.length) {
      const psScript = [
        "$out = @()",
        "$reg = Get-ItemProperty 'HKLM:\\SYSTEM\\ControlSet001\\Control\\Class\\{4d36e968-e325-11ce-bfc1-08002be10318}\\0*' -ErrorAction SilentlyContinue",
        "foreach ($r in $reg) {",
        "  $n = $r.'HardwareInformation.AdapterString'; if (-not $n) { $n = $r.DriverDesc }",
        "  $m = $r.'HardwareInformation.qwMemorySize'",
        "  if ($n -and $m -and [double]$m -gt 0) { $out += \"$n|$([math]::Round([double]$m / 1GB, 1))\" }",
        "}",
        "if ($out.Count -eq 0) {",
        "  Get-CimInstance Win32_VideoController -ErrorAction SilentlyContinue | ForEach-Object { $out += \"$($_.Name)|$([math]::Round([double]$_.AdapterRAM / 1GB, 1))\" }",
        "}",
        "$out -join \"`n\""
      ].join("; ");
      const psOut = await runCmdText("powershell.exe", ["-NoProfile", "-ExecutionPolicy", "Bypass", "-Command", psScript], 3500);
      if (psOut) {
        for (const line of psOut.split(/\r?\n/)) {
          const [rawName, rawGb] = line.split("|");
          const name = String(rawName || "").trim();
          const gb = parseFloat(String(rawGb || "0").replace(",", ".")) || 0;
          if (!name || /microsoft basic|parsec|spacedesk|virtual/i.test(name)) continue;
          const vendor = /nvidia|geforce|rtx|gtx|quadro/i.test(name) ? "nvidia" : /amd|radeon/i.test(name) ? "amd" : "intel";
          gpus.push({ name, vramGb: gb, vendor });
        }
      }
    }

    // Выбираем лучшую видеокарту (приоритет: дискретная с наибольшей VRAM)
    const isDiscreteGpu = (g) => {
      if (!g || !g.name) return false;
      if (/nvidia|geforce|rtx|gtx|quadro|arc\s+a\d|arc\s+b\d/i.test(g.name)) return true;
      if (/radeon\s+rx|radeon\s+pro|radeon\s+vii/i.test(g.name)) return true;
      return g.vramGb >= 4 && !/intel.*(uhd|hd|iris)|radeon\(tm\)\s+graphics|vega\s+\d/i.test(g.name);
    };
    gpus.sort((a, b) => (Number(isDiscreteGpu(b)) - Number(isDiscreteGpu(a))) || (b.vramGb - a.vramGb));
    const bestGpu = gpus[0] || { name: "Встроенная графика / не определена", vramGb: 0, vendor: "unknown" };
    const discrete = isDiscreteGpu(bestGpu);

    // Оценка пропускной способности памяти GPU (GB/s) для реалистичного расчёта ток/сек (Q4_K_M)
    const estimateGpuBw = (name, vram) => {
      const s = String(name || "").toLowerCase();
      let bw = 0;
      if (/5090/.test(s)) bw = 1650;
      else if (/4090|5080/.test(s)) bw = 960;
      else if (/3090|4080|7900\s*xtx/.test(s)) bw = 820;
      else if (/3080|4070\s*ti|5070|7900\s*xt|6900|6950/.test(s)) bw = 620;
      else if (/4070|3070|6800|7800|7700|2080/.test(s)) bw = 460;
      else if (/4060\s*ti|3060\s*ti|2070|6700|6750|7600/.test(s)) bw = 350;
      else if (/4060|3060|2060|6600|6650|arc\s+[ab]/.test(s)) bw = 290;
      else if (/3050|1660|1070|1080|5700|5600/.test(s)) bw = 230;
      else if (/1650|1060|1050|rx\s*5[789]0|rx\s*6500/.test(s)) bw = 160;
      else if (discrete && vram >= 12) bw = 450;
      else if (discrete && vram >= 8) bw = 300;
      else if (discrete && vram >= 4) bw = 190;
      if (bw > 0 && /laptop|mobile|max-q/i.test(s)) {
        bw = Math.round(bw * 0.8);
      }
      return bw;
    };
    const gpuBw = discrete ? estimateGpuBw(bestGpu.name, bestGpu.vramGb) : 0;
    // Пропускная способность ОЗУ (CPU-инференс): ~28-45 GB/s в зависимости от числа потоков
    const cpuBw = Math.min(52, 22 + Math.min(16, cpuCores) * 1.6);

    const catalog = [
      { id: "qwen3.5:4b", label: "Qwen 3.5 4B (быстрая + Vision)", sizeGb: 3.3 },
      { id: "qwen3:8b", label: "Qwen 3 8B (умная для RU)", sizeGb: 5.2 },
      { id: "qwen2.5:14b", label: "Qwen 2.5 14B (мощная)", sizeGb: 9.0 },
      { id: "qwen2.5:32b", label: "Qwen 2.5 32B (флагман)", sizeGb: 19.8 }
    ];

    const models = catalog.map((m) => {
      const est = estimateOllamaModelSpeed({
        sizeGb: m.sizeGb,
        gpuBw,
        cpuBw,
        vramGb: bestGpu.vramGb,
        ramGb,
        isDiscrete: discrete
      });
      return { ...m, estTps: est.estTps, mode: est.mode, status: est.status, note: est.note };
    });

    // Подбираем лучшую комфортную модель
    let recommendedModel = "qwen3.5:4b";
    let verdict = "";
    let tier = "mid";
    const m32 = models.find((x) => x.id === "qwen2.5:32b");
    const m14 = models.find((x) => x.id === "qwen2.5:14b");
    const m8 = models.find((x) => x.id === "qwen3:8b");
    const m4 = models.find((x) => x.id === "qwen3.5:4b");

    if (m32 && m32.mode === "gpu" && m32.estTps >= 15) {
      recommendedModel = "qwen2.5:32b";
      tier = "great";
      verdict = `🔥 Мощный ПК! Потянет даже флагманскую qwen2.5:32b на видеокарте (~${m32.estTps} ток/с) и мгновенную qwen2.5:14b (~${m14.estTps} ток/с).`;
    } else if (m14 && m14.mode === "gpu" && m14.estTps >= 16) {
      recommendedModel = "qwen2.5:14b";
      tier = "great";
      verdict = `✅ Отличный ПК для Ollama! Комфортно пойдёт qwen2.5:14b (~${m14.estTps} ток/с) и очень быстрая qwen3:8b (~${m8.estTps} ток/с).`;
    } else if (m8 && m8.mode === "gpu" && m8.estTps >= 15) {
      recommendedModel = "qwen3:8b";
      tier = "great";
      verdict = `✅ Хорошо потянет qwen3:8b (~${m8.estTps} ток/с) и лёгкую qwen3.5:4b (~${m4.estTps} ток/с, с Vision).`;
    } else if (m4 && m4.estTps >= 12) {
      recommendedModel = "qwen3.5:4b";
      tier = m4.mode === "gpu" ? "great" : "mid";
      verdict = m4.mode === "gpu"
        ? `✅ Отлично подойдёт qwen3.5:4b (~${m4.estTps} ток/с) — помещается в VRAM с запасом под контекст и понимает скриншоты.`
        : `🟡 Подойдут лёгкие модели вроде qwen3.5:4b (~${m4.estTps} ток/с). Тяжёлые 8B+ будут уходить в ОЗУ — для сложных задач быстрее RouterAI.`;
    } else {
      recommendedModel = "qwen3.5:4b";
      tier = "low";
      verdict = `🔴 Недостаточно видеопамяти / ОЗУ для комфортной локальной нейросети (ответы будут очень медленными). Рекомендуем использовать 🇷🇺 RouterAI (~0,01 ₽/запрос, нагрузка на ПК 0%).`;
    }

    // 2. Проверяем, запущена ли локальная Ollama прямо сейчас
    let ollamaRunning = false;
    let installedModels = [];
    const installedModelSizes = {};
    try {
      const ctrl = new AbortController();
      const tm = setTimeout(() => ctrl.abort(), 1300);
      const resp = await fetch("http://127.0.0.1:11434/api/tags", { signal: ctrl.signal });
      clearTimeout(tm);
      if (resp.ok) {
        ollamaRunning = true;
        const j = await resp.json().catch(() => null);
        if (j && Array.isArray(j.models)) {
          for (const x of j.models) {
            const name = String(x && x.name || "").trim();
            if (!name) continue;
            installedModels.push(name);
            const sz = Number(x && x.size || 0);
            if (sz > 0) {
              installedModelSizes[name.toLowerCase()] = +(sz / (1024 ** 3)).toFixed(2);
            }
          }
        }
      }
    } catch (_) {}

    const installedTotalGb = +Object.values(installedModelSizes)
      .reduce((acc, v) => acc + (Number(v) || 0), 0)
      .toFixed(1);
    const storage = getOllamaStorageInfo();

    return {
      ok: true,
      cpuModel,
      cpuCores,
      ramGb,
      gpuName: bestGpu.name,
      vramGb: bestGpu.vramGb,
      isDiscrete: discrete,
      gpuBw,
      cpuBw,
      ollamaRunning,
      installedModels,
      installedModelSizes,
      installedTotalGb,
      diskFreeGb: storage.freeGb,
      diskTotalGb: storage.totalGb,
      diskDrive: storage.drive,
      modelsDir: storage.modelsDir,
      recommendedModel,
      verdict,
      tier,
      models
    };
  });

  function setOllamaSyncCache(val) {
    _ollamaSyncCache = val;
  }

  return {
    isLocalOllamaUrl,
    isValidOllamaModelTag,
    ollamaTagMatches,
    pruneLocalOllamaProviders,
    syncInstalledOllamaCustomProviders,
    fetchLocalOllamaTags,
    setOllamaSyncCache,
    inspectOllamaModel,
    getCachedOllamaModelInfo,
    getOllamaVramSnapshot,
    getResolvedOllamaNumCtx,
    setResolvedOllamaNumCtx
  };
}

module.exports = {
  registerOllamaIpc,
  formatOllamaPullStatus,
  resolveOllamaNumCtx,
  inferOllamaCapabilitiesFallback,
  parseOllamaParamsB,
  estimateOllamaModelSpeed,
  parseOllamaPsSnapshot,
  optimizeOllamaChatImages,
  resolveFallbackCloudTagFromHtml,
  parseOllamaModelTagsHtml,
  getOllamaStorageInfo
};
