"use strict";

// helpers/agent/pc-agent.js — Исполнитель инструментов ПК-агента F8, песочница проверки HTML,
// оркестратор/Vision-сайдкар, плавающий HUD Agent Pro и обёртки WinGuiAgent/OCR.
const fs = require("fs");
const path = require("path");
const os = require("os");
const http = require("http");
const crypto = require("crypto");
const { spawn, execFile } = require("child_process");
const { app, BrowserWindow, Menu, clipboard, globalShortcut, screen, session, shell } = require("electron");
const { inferOllamaCapabilitiesFallback, parseOllamaParamsB } = require("../ollama-manager.js");

function createPcAgent(ctx) {
  const {
    appDir,
    DEFAULT_DEEPSEEK_KEY,
    DEFAULT_DEEPSEEK_URL,
    activeStreams,
    agentToolsSchema,
    getAppConfig,
    getAgentWin,
    getRouterModelsCache,
    addBreadcrumb,
    bringWindowAboveEverything,
    buildDocxBufferFromMarkdown,
    buildPptxBufferFromMarkdown,
    buildRtfBufferFromMarkdown,
    buildXlsxBufferFromText,
    decodeTextBuffer,
    encodeTextBufferWithMeta,
    encodeUtf16BeBody,
    getHelperPath,
    getV42Tools,
    handleManageAutomationTool,
    getCachedOllamaModelInfo = () => null,
    getResolvedOllamaNumCtx = () => 8192
  } = ctx;

  const pcAgentUndoMap = new Map(); // undoId -> { kind, path, prevContent, existed, from, to }
  let pcUndoSeq = 0;

  function resolvePcAgentPath(rawPath, workspaceDir = "") {
    const desktop = app.getPath("desktop");
    const wsClean = String(workspaceDir || "").trim();
    const baseDir = (wsClean && fs.existsSync(wsClean)) ? path.resolve(wsClean) : desktop;

    let s = String(rawPath || "").trim().replace(/^["']+|["']+$/g, "");
    if (!s || s === "." || s === "./" || s === ".\\") return baseDir;

    // Поддержка переменных окружения Windows: %APPDATA%, %LOCALAPPDATA%, %USERPROFILE%, %TEMP% и т.д.
    s = s.replace(/%([A-Za-z0-9_()]+)%/g, (full, varName) => {
      const target = String(varName || "").toLowerCase();
      for (const [k, v] of Object.entries(process.env)) {
        if (k.toLowerCase() === target && v) return v;
      }
      return full;
    });
    // Также поддерживаем PowerShell-переменные $env:APPDATA / $env:LOCALAPPDATA
    s = s.replace(/\$env:([A-Za-z0-9_]+)/gi, (full, varName) => {
      const target = String(varName || "").toLowerCase();
      for (const [k, v] of Object.entries(process.env)) {
        if (k.toLowerCase() === target && v) return v;
      }
      return full;
    });

    s = s.replace(/\//g, "\\");

    const safeAppPath = (name, fallback) => {
      try { return app.getPath(name); } catch (_) { return fallback; }
    };
    const docs = safeAppPath("documents", path.join(os.homedir(), "Documents"));
    const downloads = safeAppPath("downloads", path.join(os.homedir(), "Downloads"));
    const home = os.homedir();
    const pictures = safeAppPath("pictures", path.join(home, "Pictures"));
    const music = safeAppPath("music", path.join(home, "Music"));
    const videos = safeAppPath("videos", path.join(home, "Videos"));
    const tmpDir = os.tmpdir();
    const appData = process.env.APPDATA || path.join(home, "AppData", "Roaming");
    const localAppData = process.env.LOCALAPPDATA || path.join(home, "AppData", "Local");

    if (/^(?:~\\)?(?:desktop|рабочий\s*стол)(?:\\|$)/i.test(s)) {
      const rest = s.replace(/^(?:~\\)?(?:desktop|рабочий\s*стол)\\?/i, "");
      return rest ? path.join(desktop, rest) : desktop;
    }
    if (/^(?:~\\)?(?:documents|документы)(?:\\|$)/i.test(s)) {
      const rest = s.replace(/^(?:~\\)?(?:documents|документы)\\?/i, "");
      return rest ? path.join(docs, rest) : docs;
    }
    if (/^(?:~\\)?(?:downloads|загрузки)(?:\\|$)/i.test(s)) {
      const rest = s.replace(/^(?:~\\)?(?:downloads|загрузки)\\?/i, "");
      return rest ? path.join(downloads, rest) : downloads;
    }
    if (/^(?:~\\)?(?:pictures|изображения|картинки)(?:\\|$)/i.test(s)) {
      const rest = s.replace(/^(?:~\\)?(?:pictures|изображения|картинки)\\?/i, "");
      return rest ? path.join(pictures, rest) : pictures;
    }
    if (/^(?:~\\)?(?:music|музыка)(?:\\|$)/i.test(s)) {
      const rest = s.replace(/^(?:~\\)?(?:music|музыка)\\?/i, "");
      return rest ? path.join(music, rest) : music;
    }
    if (/^(?:~\\)?(?:videos|видео)(?:\\|$)/i.test(s)) {
      const rest = s.replace(/^(?:~\\)?(?:videos|видео)\\?/i, "");
      return rest ? path.join(videos, rest) : videos;
    }
    if (/^(?:~\\)?(?:temp|tmp)(?:\\|$)/i.test(s)) {
      const rest = s.replace(/^(?:~\\)?(?:temp|tmp)\\?/i, "");
      return rest ? path.join(tmpDir, rest) : tmpDir;
    }
    if (/^(?:~\\)?(?:userprofile|home|профиль)(?:\\|$)/i.test(s)) {
      const rest = s.replace(/^(?:~\\)?(?:userprofile|home|профиль)\\?/i, "");
      return rest ? path.join(home, rest) : home;
    }
    if (/^(?:~\\)?(?:localappdata|appdata\\local)(?:\\|$)/i.test(s)) {
      const rest = s.replace(/^(?:~\\)?(?:localappdata|appdata\\local)\\?/i, "");
      return rest ? path.join(localAppData, rest) : localAppData;
    }
    if (/^(?:~\\)?(?:appdata(?:\\roaming)?|roaming)(?:\\|$)/i.test(s)) {
      const rest = s.replace(/^(?:~\\)?(?:appdata(?:\\roaming)?|roaming)\\?/i, "");
      return rest ? path.join(appData, rest) : appData;
    }
    if (/^~(?:\\|$)/.test(s)) {
      const rest = s.replace(/^~\\?/, "");
      return rest ? path.join(home, rest) : home;
    }
    if (/^[a-zA-Z]:\\/.test(s) || /^\\\\/.test(s)) {
      return path.resolve(s);
    }
    // Относительный путь без явной системной папки — резолвим от активной рабочей папки чата (по умолчанию Desktop)
    return path.resolve(baseDir, s);
  }

  function buildCompactEditDiff(locatedEdits, normPrev) {
    const diffLines = [];
    let totalAdded = 0;
    let totalRemoved = 0;
    const MAX_LINES = 28;
    let overflowCount = 0;

    const pushLine = (t, s) => {
      if (diffLines.length >= MAX_LINES) {
        overflowCount += 1;
        return;
      }
      diffLines.push({ t, s: String(s || "").slice(0, 180) });
    };

    for (const seg of locatedEdits) {
      const startLine = normPrev.slice(0, seg.start).split("\n").length;
      const oldLines = normPrev.slice(seg.start, seg.end).split("\n");
      const newLines = String(seg.replacement ?? "").split("\n");

      let pre = 0;
      while (pre < oldLines.length && pre < newLines.length && oldLines[pre] === newLines[pre]) pre++;
      let suf = 0;
      while (
        suf < (oldLines.length - pre)
        && suf < (newLines.length - pre)
        && oldLines[oldLines.length - 1 - suf] === newLines[newLines.length - 1 - suf]
      ) {
        suf++;
      }

      const delLines = oldLines.slice(pre, oldLines.length - suf);
      const addLines = newLines.slice(pre, newLines.length - suf);
      totalRemoved += delLines.length;
      totalAdded += addLines.length;

      const hunkLine = startLine + pre;
      if (locatedEdits.length > 1 || hunkLine > 1) {
        pushLine("h", `@@ стр. ${hunkLine} @@`);
      }
      if (pre > 0) pushLine(" ", oldLines[pre - 1]);
      for (const l of delLines) pushLine("-", l);
      for (const l of addLines) pushLine("+", l);
      if (suf > 0) pushLine(" ", oldLines[oldLines.length - suf]);
    }
    if (overflowCount > 0) {
      diffLines.push({ t: "m", s: `… ещё ${overflowCount} строк` });
    }
    return { diffLines, diffStats: { added: totalAdded, removed: totalRemoved } };
  }

  const IGNORED_SEARCH_DIRS = new Set([
    "node_modules", ".git", "dist", "build", "__pycache__", ".venv", "venv",
    ".next", ".nuxt", ".cache", "target", "obj", "bin", ".idea", ".vscode", "$recycle.bin"
  ]);

  function wildcardToRegex(pattern) {
    const raw = String(pattern || "*").trim() || "*";
    const hasWildcard = /[*?]/.test(raw);
    const esc = raw.replace(/[.+^${}()|[\]\\]/g, "\\$&").replace(/\*/g, ".*").replace(/\?/g, ".");
    return new RegExp(hasWildcard ? `^${esc}$` : esc, "i");
  }

  const utf8FatalConsoleDec = new TextDecoder("utf-8", { fatal: true });
  let cp866ConsoleDec = null;
  let win1251ConsoleDec = null;
  try { cp866ConsoleDec = new TextDecoder("ibm866"); } catch (_) {}
  try { win1251ConsoleDec = new TextDecoder("windows-1251"); } catch (_) {}

  function decodeWinConsoleLineBytes(buf) {
    if (!buf || !buf.length) return "";
    let hasHigh = false;
    for (let i = 0; i < buf.length; i++) {
      if (buf[i] >= 0x80) { hasHigh = true; break; }
    }
    if (!hasHigh) return buf.toString("ascii");
    try {
      return utf8FatalConsoleDec.decode(buf);
    } catch (_) {}
    // Автоопределение CP866 (OEM консоль Windows: cmd.exe/dir/ping) vs Windows-1251
    let cp866Hits = 0;
    let win1251Hits = 0;
    for (let i = 0; i < buf.length; i++) {
      const b = buf[i];
      if (b < 0x80) continue;
      if (b >= 0x80 && b <= 0xAF) cp866Hits += 2;
      else if ((b >= 0xC0 && b <= 0xDF) || (b >= 0xF2 && b <= 0xFF)) win1251Hits += 2;
      else if (b === 0xF0 || b === 0xF1) win1251Hits += 1;
    }
    if (win1251Hits > cp866Hits && win1251ConsoleDec) {
      return win1251ConsoleDec.decode(buf);
    }
    if (cp866ConsoleDec) return cp866ConsoleDec.decode(buf);
    let out = "";
    for (let i = 0; i < buf.length; i++) {
      const b = buf[i];
      if (b < 0x80) out += String.fromCharCode(b);
      else if (b >= 0x80 && b <= 0x9F) out += String.fromCharCode(0x0410 + (b - 0x80));
      else if (b >= 0xA0 && b <= 0xAF) out += String.fromCharCode(0x0430 + (b - 0xA0));
      else if (b >= 0xE0 && b <= 0xEF) out += String.fromCharCode(0x0440 + (b - 0xE0));
      else if (b === 0xF0) out += "Ё";
      else if (b === 0xF1) out += "ё";
      else if (b === 0xFC) out += "№";
      else out += " ";
    }
    return out;
  }

  function createWinConsoleDecoder() {
    let pending = Buffer.alloc(0);
    return {
      write(chunk) {
        if (!chunk || !chunk.length) return "";
        const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
        const combined = pending.length ? Buffer.concat([pending, buf]) : buf;
        const lastNl = combined.lastIndexOf(0x0A);
        if (lastNl === -1) {
          if (combined.length > 4096) {
            pending = Buffer.alloc(0);
            return decodeWinConsoleLineBytes(combined);
          }
          pending = combined;
          return "";
        }
        const complete = combined.subarray(0, lastNl + 1);
        pending = combined.subarray(lastNl + 1);
        let res = "";
        let start = 0;
        for (let i = 0; i < complete.length; i++) {
          if (complete[i] === 0x0A) {
            res += decodeWinConsoleLineBytes(complete.subarray(start, i + 1));
            start = i + 1;
          }
        }
        return res;
      },
      end() {
        if (!pending.length) return "";
        const rest = pending;
        pending = Buffer.alloc(0);
        return decodeWinConsoleLineBytes(rest);
      }
    };
  }

  function createHeadTailBuffer(headLimit = 4096, tailLimit = 16384) {
    let raw = "";
    let head = "";
    let tail = "";
    let overflowed = false;
    let totalChars = 0;
    return {
      append(chunk) {
        const s = String(chunk || "");
        if (!s) return;
        totalChars += s.length;
        if (!overflowed) {
          raw += s;
          if (raw.length > headLimit + tailLimit) {
            overflowed = true;
            head = raw.slice(0, headLimit);
            tail = raw.slice(-tailLimit);
            raw = "";
          }
        } else {
          tail += s;
          if (tail.length > tailLimit * 2) {
            tail = tail.slice(-tailLimit);
          }
        }
      },
      toString(maxChars = 6000) {
        if (!overflowed) {
          return truncateHeadTail(raw.trim(), maxChars);
        }
        const cleanTail = tail.slice(-tailLimit);
        const omitted = Math.max(0, totalChars - head.length - cleanTail.length);
        const combined = `${head}\n... [пропущено ${omitted} символов в середине вывода] ...\n${cleanTail}`.trim();
        return truncateHeadTail(combined, maxChars);
      }
    };
  }

  function truncateHeadTail(text, maxChars = 6000) {
    const s = String(text || "");
    if (s.length <= maxChars) return s;
    const headLen = Math.floor(maxChars * 0.45);
    const tailLen = Math.max(200, maxChars - headLen - 64);
    const omitted = s.length - headLen - tailLen;
    return `${s.slice(0, headLen)}\n... [обрезано ${omitted} символов] ...\n${s.slice(-tailLen)}`;
  }

  function isCriticalOsPath(fullPath) {
    const norm = path.resolve(String(fullPath || "")).toLowerCase();
    const sysRoot = (process.env.SystemRoot || "C:\\Windows").toLowerCase();
    if (/^[a-z]:\\?$/i.test(norm)) return true;
    const critical = [sysRoot, "c:\\recovery", "c:\\$recycle.bin", "c:\\system volume information"];
    return critical.some((b) => norm === b || norm.startsWith(b + "\\"));
  }

  function isProtectedUserRootPath(fullPath) {
    const norm = path.resolve(String(fullPath || "")).replace(/[\\/]+$/, "").toLowerCase();
    const home = os.homedir();
    const safeGet = (name, fb) => {
      try { return app.getPath(name); } catch (_) { return fb; }
    };
    const roots = [
      home,
      safeGet("desktop", path.join(home, "Desktop")),
      safeGet("documents", path.join(home, "Documents")),
      safeGet("downloads", path.join(home, "Downloads")),
      safeGet("pictures", path.join(home, "Pictures")),
      safeGet("music", path.join(home, "Music")),
      safeGet("videos", path.join(home, "Videos")),
      path.join(home, "AppData"),
      process.env.APPDATA || path.join(home, "AppData", "Roaming"),
      process.env.LOCALAPPDATA || path.join(home, "AppData", "Local")
    ].filter(Boolean).map((p) => path.resolve(String(p)).replace(/[\\/]+$/, "").toLowerCase());
    return roots.includes(norm);
  }

  function isProtectedSystemPath(fullPath) {
    // Критические системные каталоги ОС (C:\Windows, C:\Recovery, корень диска) защищены ВСЕГДА, даже в Turbo!
    if (isCriticalOsPath(fullPath)) return true;
    if (getAppConfig() && getAppConfig().agentPermissionMode === "turbo") return false;
    const norm = path.resolve(String(fullPath || "")).toLowerCase();
    const pf = (process.env.ProgramFiles || "C:\\Program Files").toLowerCase();
    const pf86 = (process.env["ProgramFiles(x86)"] || "C:\\Program Files (x86)").toLowerCase();
    const pd = (process.env.ProgramData || "C:\\ProgramData").toLowerCase();
    const standardBlocked = [pf, pf86, pd];
    return standardBlocked.some((b) => norm === b || norm.startsWith(b + "\\"));
  }

  function formatBytesHuman(n) {
    const b = Number(n) || 0;
    if (b < 1024) return `${b} Б`;
    if (b < 1024 * 1024) return `${(b / 1024).toFixed(1)} КБ`;
    return `${(b / (1024 * 1024)).toFixed(2)} МБ`;
  }

  // Песочница автопроверки HTML/JS-кода и игр для «Агент Pro»:
  // запускает скрытый изолированный Chromium (без nodeIntegration и без выхода в сеть),
  // собирает все console.error / runtime-исключения, проверяет рендер DOM/canvas и реакцию на клавиши.
  async function verifyHtmlFileInSandbox(fullPath) {
    const name = path.basename(fullPath);
    const errors = [];
    const warnings = [];
    let win = null;
    let previewDataUrl = "";
    let canvasChangedPct = null;
    try {
      win = new BrowserWindow({
        width: 820,
        height: 540,
        show: false,
        paintWhenInitiallyHidden: true,
        skipTaskbar: true,
        backgroundColor: "#000000",
        webPreferences: {
          nodeIntegration: false,
          contextIsolation: true,
          sandbox: true,
          webSecurity: true,
          backgroundThrottling: false,
          partition: "vektor-code-verify-sandbox"
        }
      });
      // Блокируем любые внешние сетевые запросы из проверяемого HTML, чтобы песочница была 100% безопасной и быстрой
      try {
        const ses = win.webContents.session;
        ses.webRequest.onBeforeRequest((details, callback) => {
          const u = String(details.url || "");
          if (u.startsWith("file://") || u.startsWith("data:") || u.startsWith("blob:")) {
            callback({ cancel: false });
          } else {
            callback({ cancel: true });
          }
        });
      } catch (_) {}

      win.webContents.on("console-message", (_ev, level, message, line) => {
        const msg = String(message || "").trim();
        if (!msg) return;
        const loc = line ? ` (строка ${line})` : "";
        if (level >= 3) {
          if (errors.length < 15) errors.push(`${msg}${loc}`);
        } else if (level === 2) {
          if (warnings.length < 10) warnings.push(`${msg}${loc}`);
        }
      });
      win.webContents.on("render-process-gone", (_ev, details) => {
        errors.push(`Процесс рендера упал: ${(details && details.reason) || "crash"}`);
      });

      await new Promise((resolve) => {
        const timer = setTimeout(resolve, 6000);
        win.webContents.once("did-finish-load", () => { clearTimeout(timer); resolve(); });
        win.webContents.once("did-fail-load", (_e, code, desc) => {
          errors.push(`Ошибка загрузки HTML (${code}): ${desc}`);
          clearTimeout(timer);
          resolve();
        });
        win.loadFile(fullPath).catch((e) => {
          errors.push(`Не удалось открыть файл: ${e && e.message}`);
          clearTimeout(timer);
          resolve();
        });
      });

      // Даём игре/скрипту 850 мс на первый рендер и requestAnimationFrame
      await new Promise((r) => setTimeout(r, 850));

      // Замеряем состояние ДО управления, затем имитируем реальное управление (WASD + стрелки + Space) и замеряем ПОСЛЕ
      let domCheck = null;
      if (!win.isDestroyed()) {
        try {
          domCheck = await win.webContents.executeJavaScript(`(() => {
            const out = { title: document.title || "", textLen: (document.body && document.body.innerText ? document.body.innerText.trim().length : 0), canvases: [], jsErrors: [], changedPct: null };
            window.addEventListener("error", (ev) => { out.jsErrors.push(String(ev.message || "error") + (ev.lineno ? " (строка " + ev.lineno + ")" : "")); });
            window.addEventListener("unhandledrejection", (ev) => { out.jsErrors.push("UnhandledPromise: " + String(ev.reason || "")); });
            try {
              const startBtn = Array.from(document.querySelectorAll("button")).find((b) => /старт|играть|start|play|начать/i.test(b.textContent || ""));
              if (startBtn) startBtn.click();
            } catch (_) {}

            const sampleCanvas = (c) => {
              try {
                const ctx = c.getContext("2d");
                if (!ctx || c.width <= 0 || c.height <= 0) return null;
                const data = ctx.getImageData(0, 0, c.width, c.height).data;
                const step = Math.max(4, Math.floor((c.width * c.height) / 1400)) * 4;
                const samples = [];
                const cols = new Set();
                for (let i = 0; i < data.length; i += step) {
                  const r = data[i], g = data[i + 1], b = data[i + 2], a = data[i + 3];
                  samples.push(r, g, b);
                  if (a >= 8) cols.add(((r >> 4) << 8) | ((g >> 4) << 4) | (b >> 4));
                }
                return { samples, uniqueColors: cols.size };
              } catch (_) { return null; }
            };

            const firstCvs = document.querySelector("canvas");
            const before = firstCvs ? sampleCanvas(firstCvs) : null;

            // Зажимаем клавиши движения и действия на 380 мс, как реальный игрок
            const testKeys = [
              { key: "w", code: "KeyW" },
              { key: "ArrowUp", code: "ArrowUp" },
              { key: "ArrowRight", code: "ArrowRight" },
              { key: " ", code: "Space" }
            ];
            try {
              testKeys.forEach((tk) => window.dispatchEvent(new KeyboardEvent("keydown", { key: tk.key, code: tk.code, bubbles: true })));
            } catch (_) {}

            return new Promise((res) => {
              setTimeout(() => {
                try {
                  testKeys.forEach((tk) => window.dispatchEvent(new KeyboardEvent("keyup", { key: tk.key, code: tk.code, bubbles: true })));
                } catch (_) {}
                const cvs = Array.from(document.querySelectorAll("canvas"));
                for (let idx = 0; idx < Math.min(cvs.length, 4); idx++) {
                  const c = cvs[idx];
                  const after = sampleCanvas(c);
                  const info = {
                    w: c.width,
                    h: c.height,
                    uniqueColors: after ? after.uniqueColors : 0,
                    nonEmpty: Boolean(after && after.uniqueColors >= 2)
                  };
                  if (idx === 0 && before && after && before.samples.length === after.samples.length && before.samples.length > 0) {
                    let diffPx = 0;
                    const totalPx = before.samples.length / 3;
                    for (let j = 0; j < before.samples.length; j += 3) {
                      const d = Math.abs(before.samples[j] - after.samples[j]) + Math.abs(before.samples[j + 1] - after.samples[j + 1]) + Math.abs(before.samples[j + 2] - after.samples[j + 2]);
                      if (d > 18) diffPx++;
                    }
                    out.changedPct = Math.round((diffPx / totalPx) * 100);
                  }
                  out.canvases.push(info);
                }
                res(out);
              }, 420);
            });
          })()`, true);
        } catch (e) {
          errors.push(`Ошибка выполнения диагностики: ${(e && e.message) || e}`);
        }
      }

      // Делаем реальный скриншот запущенной игры/страницы прямо из скрытой песочницы!
      if (!win.isDestroyed()) {
        try {
          const capImg = await win.webContents.capturePage();
          if (capImg && !capImg.isEmpty()) {
            const sz = capImg.getSize();
            const resized = sz.width > 640 ? capImg.resize({ width: 640 }) : capImg;
            const jpg = resized.toJPEG(78);
            if (jpg && jpg.length > 200) {
              previewDataUrl = `data:image/jpeg;base64,${jpg.toString("base64")}`;
            }
          }
        } catch (_) {}
      }

      if (domCheck && Array.isArray(domCheck.jsErrors)) {
        for (const je of domCheck.jsErrors) {
          if (je && !errors.includes(je)) errors.push(je);
        }
      }
      if (domCheck && typeof domCheck.changedPct === "number") {
        canvasChangedPct = domCheck.changedPct;
      }

      const canvasInfo = (domCheck && Array.isArray(domCheck.canvases)) ? domCheck.canvases : [];
      const hasBlankCanvas = canvasInfo.length > 0 && canvasInfo.every((c) => !c.nonEmpty);
      if (hasBlankCanvas) {
        errors.push(`Canvas (${canvasInfo[0].w}×${canvasInfo[0].h}) пустой или однотонный — графика не отрисовалась на старте.`);
      }
      if (domCheck && domCheck.textLen === 0 && canvasInfo.length === 0) {
        errors.push("Страница отрендерилась полностью пустой (нет ни текста, ни canvas).");
      }

      const ok = errors.length === 0;
      const canvasDesc = canvasInfo.length
        ? canvasInfo.map((c) => `${c.w}×${c.h} (${c.nonEmpty ? `отрисован, ~${c.uniqueColors} цветов` : "ПУСТОЙ!"})`).join(", ")
        : "без canvas";
      const reactNote = typeof canvasChangedPct === "number"
        ? ` · реакция кадра на клавиши (W/стрелки/Space): ${canvasChangedPct}%${canvasChangedPct === 0 ? " ⚠️ ВНИМАНИЕ: кадр НЕ изменился при нажатии клавиш — возможно, игрок застрял в стене или управление не работает!" : ""}`
        : "";
      const visualNote = previewDataUrl
        ? "\nК этому сообщению прикреплён РЕАЛЬНЫЙ СКРИНШОТ из песочницы — внимательно осмотри его глазами! Если картинка сломана, игрок в стене или выглядит бедно — исправь код через edit_file и проверь снова."
        : "";
      const summaryText = ok
        ? `✅ Автопроверка HTML/JS (${name}): 0 ошибок в консоли, canvas: ${canvasDesc}${reactNote}.${visualNote}`
        : `❌ Автопроверка HTML/JS (${name}) нашла проблемы (${errors.length}):\n- ${errors.join("\n- ")}\nИсправь эти ошибки через edit_file (или [PC_FILE]) и снова вызови verify_code!${visualNote}`;
      return { ok, errors, warnings, canvasInfo, canvasChangedPct, previewDataUrl, summaryText };
    } catch (e) {
      return {
        ok: false,
        errors: [String((e && e.message) || e)],
        warnings,
        canvasInfo: [],
        canvasChangedPct: null,
        previewDataUrl: "",
        summaryText: `❌ Ошибка песочницы verify_code: ${(e && e.message) || e}`
      };
    } finally {
      if (win && !win.isDestroyed()) {
        try { win.destroy(); } catch (_) {}
      }
    }
  }

  let agentProGlobalAbort = false;
  let agentProEscRegistered = false;
  let agentProRunStartBal = null;
  let agentProHudWin = null;
  let agentProHudHideTimer = null;
  let agentProCurrentStep = 1;

  const DEFAULT_AGENT_PRO_CONFIG = {
    smoothMouse: true,
    mouseSpeed: "medium",
    showKeyOverlay: true,
    showFloatingHud: true,
    hudPosition: "br",
    hudOpacity: 92,
    maxSteps: 0,
    focusChatOnDone: false,
    orchestratorMode: "off",
    autoVisionEyes: true,
    proModel: "routerai:openai/gpt-6.1-terra",
    visionModel: "routerai:deepseek/deepseek-v4.1-flash-1214"
  };

  const VALID_ORCH_PRO_MODELS = [
    "routerai:openai/gpt-6.1-terra",
    "routerai:google/gemini-3.8-flash",
    "routerai:anthropic/claude-sonnet-5.5",
    "routerai:qwen/qwen4-35b-a3b"
  ];
  const VALID_ORCH_VISION_MODELS = [
    "routerai:deepseek/deepseek-v4.1-flash-1214",
    "routerai:deepseek/deepseek-v4.1-flash-1017",
    "routerai:qwen/qwen4-35b-a3b",
    "routerai:google/gemini-3.8-flash"
  ];

  function getAgentProConfigNormalized() {
    const raw = (getAppConfig() && getAppConfig().agentProConfig && typeof getAppConfig().agentProConfig === "object") ? getAppConfig().agentProConfig : {};
    const d = DEFAULT_AGENT_PRO_CONFIG;
    return {
      smoothMouse: raw.smoothMouse !== false,
      mouseSpeed: ["slow", "medium", "fast"].includes(raw.mouseSpeed) ? raw.mouseSpeed : d.mouseSpeed,
      showKeyOverlay: raw.showKeyOverlay !== false,
      showFloatingHud: raw.showFloatingHud !== false,
      hudPosition: ["br", "bl", "tr", "tl"].includes(raw.hudPosition) ? raw.hudPosition : d.hudPosition,
      hudOpacity: (typeof raw.hudOpacity === "number" && isFinite(raw.hudOpacity)) ? Math.max(60, Math.min(100, Math.round(raw.hudOpacity))) : d.hudOpacity,
      maxSteps: [0, 10, 16, 25, 50].includes(Number(raw.maxSteps)) ? Number(raw.maxSteps) : d.maxSteps,
      focusChatOnDone: Boolean(raw.focusChatOnDone),
      orchestratorMode: ["off", "economy", "smart"].includes(raw.orchestratorMode) ? raw.orchestratorMode : d.orchestratorMode,
      autoVisionEyes: raw.autoVisionEyes !== false,
      proModel: VALID_ORCH_PRO_MODELS.includes(raw.proModel) ? raw.proModel : d.proModel,
      visionModel: VALID_ORCH_VISION_MODELS.includes(raw.visionModel) ? raw.visionModel : d.visionModel
    };
  }

  function getShortModelDisplayName(modelId) {
    const s = String(modelId || "");
    if (s.includes("deepseek-v4.1-flash")) return "DeepSeek V4.1 Flash";
    if (s.includes("qwen4-35b")) return "Qwen4 35B A3B";
    if (s.includes("gemini-3.8-flash")) return "Gemini 3.8 Flash";
    if (s.includes("gpt-6.1-terra")) return "GPT-6.1 Terra";
    if (s.includes("claude-sonnet-5.5")) return "Claude Sonnet 5.5";
    if (s.includes("gemini-4-neon")) return "Gemini 4 Neon";
    return s.replace(/^routerai:|^custom:/i, "").split("/").pop() || s;
  }

  function getModelCapabilities(modelId) {
    const raw = String(modelId || "").trim();
    const low = raw.toLowerCase();
    if (!low) {
      return {
        supportsTools: true,
        supportsPro: true,
        isLocalOllama: false,
        supportsVision: true,
        supportsAudioInput: false,
        supportsAudioOutput: false,
        supportsReasoning: false,
        supportsReasoningParam: false,
        supportsTemperature: true,
        contextLength: 128000
      };
    }
    if (low.startsWith("routerai:")) {
      const hit = Array.isArray(getRouterModelsCache().items)
        ? getRouterModelsCache().items.find((x) => x && x.id === raw)
        : null;
      if (hit) {
        const sTools = hit.supportsTools !== false;
        return {
          supportsTools: sTools,
          supportsPro: sTools,
          isLocalOllama: false,
          supportsVision: Boolean(hit.supportsVision),
          supportsAudioInput: Boolean(hit.supportsAudioInput || (Array.isArray(hit.modalities) && hit.modalities.includes("audio")) || /gpt-audio|gpt-4o-audio|qwen.*omni|gemini-(?:2\.5|3|4)/i.test(low)),
          supportsAudioOutput: Boolean(hit.supportsAudioOutput || /gpt-audio|gpt-4o-audio/i.test(low)),
          supportsReasoning: Boolean(hit.supportsReasoning),
          supportsReasoningParam: Boolean(hit.supportsReasoningParam),
          supportsTemperature: hit.supportsTemperature !== false,
          contextLength: Number(hit.contextLength) || 128000
        };
      }
      const noTemp = /(?:^|\/)(?:o1|o3|o4)(?:\b|-)|openai\/o[134]/i.test(low);
      const noTools = /deepseek-r1-distill-qwen-1\.5b|gemma-2|mistral-7b-instruct:free/i.test(low);
      return {
        supportsTools: !noTools,
        supportsPro: !noTools,
        isLocalOllama: false,
        supportsVision: modelSupportsVisionById(raw),
        supportsAudioInput: /gpt-audio|gpt-4o-audio|qwen.*omni|gemini-(?:2\.5|3|4)|voxtral-small|mimo-v2\.6|gpt-6\.3-astra/i.test(low),
        supportsAudioOutput: /gpt-audio|gpt-4o-audio/i.test(low),
        supportsReasoning: /\br1\b|reason|think|qwq|o[134](?:\b|-)/i.test(low),
        supportsReasoningParam: /deepseek|qwen|\br1\b|think|gemini-(?:2\.5|3|4)/i.test(low),
        supportsTemperature: !noTemp,
        contextLength: 128000
      };
    }
    if (low.startsWith("custom:")) {
      const cid = raw.slice("custom:".length);
      const cp = (Array.isArray(getAppConfig().customProviders) ? getAppConfig().customProviders : []).find((p) => p && p.id === cid);
      const mName = String((cp && cp.model) || "").toLowerCase();
      const isOllama = Boolean(cp && /127\.0\.0\.1:11434|localhost:11434/i.test(String(cp.apiUrl || "")));
      if (isOllama) {
        const olInfo = typeof getCachedOllamaModelInfo === "function" ? getCachedOllamaModelInfo(cp.model) : null;
        const olCtx = typeof getResolvedOllamaNumCtx === "function" ? (getResolvedOllamaNumCtx(cp.model) || 8192) : 8192;
        const fb = inferOllamaCapabilitiesFallback(cp.model);
        const supportsTools = olInfo ? Boolean(olInfo.supportsToolsNative) : fb.supportsToolsNative;
        const paramsB = (olInfo && olInfo.paramsB) || parseOllamaParamsB(cp.model, olInfo && olInfo.parameterSize);
        const supportsPro = false;
        return {
          supportsTools,
          supportsPro,
          isLocalOllama: true,
          localLiteTools: supportsTools,
          paramsB,
          supportsVision: olInfo ? Boolean(olInfo.supportsVision) : modelSupportsVisionById(raw),
          supportsAudioInput: false,
          supportsAudioOutput: false,
          supportsReasoning: olInfo ? Boolean(olInfo.supportsThinking) : fb.supportsThinking,
          supportsReasoningParam: false,
          supportsTemperature: true,
          contextLength: olCtx
        };
      }
      return {
        supportsTools: true,
        supportsPro: true,
        isLocalOllama: false,
        supportsVision: modelSupportsVisionById(raw),
        supportsAudioInput: /gpt-audio|gpt-4o-audio|qwen.*omni|gemini/i.test(mName),
        supportsAudioOutput: /gpt-audio|gpt-4o-audio/i.test(mName),
        supportsReasoning: /\br1\b|reason|think|qwq|o[134](?:\b|-)/i.test(mName),
        supportsReasoningParam: false,
        supportsTemperature: !/(?:^|\/)(?:o1|o3|o4)(?:\b|-)/i.test(mName),
        contextLength: 128000
      };
    }
    // Прямой Google Gemini API
    const isGemma = /gemma/i.test(low);
    return {
      supportsTools: !isGemma,
      supportsPro: !isGemma,
      isLocalOllama: false,
      supportsVision: !/gemma-2/i.test(low),
      supportsAudioInput: !isGemma,
      supportsAudioOutput: false,
      supportsReasoning: /2\.5|3\.|4\.|thinking/i.test(low),
      supportsReasoningParam: false,
      supportsTemperature: true,
      contextLength: 1000000
    };
  }

  function modelSupportsVisionById(modelId) {
    const raw = String(modelId || "").trim();
    const low = raw.toLowerCase();
    if (!low) return true;
    if (low.startsWith("routerai:") && Array.isArray(getRouterModelsCache().items)) {
      const hit = getRouterModelsCache().items.find((x) => x && x.id === raw);
      if (hit && typeof hit.supportsVision === "boolean") return hit.supportsVision;
    }
    if (low.startsWith("custom:")) {
      const cid = raw.slice("custom:".length);
      const cp = (Array.isArray(getAppConfig().customProviders) ? getAppConfig().customProviders : []).find((p) => p && p.id === cid);
      const mName = String((cp && cp.model) || "").toLowerCase();
      const isOllama = Boolean(cp && /127\.0\.0\.1:11434|localhost:11434/i.test(String(cp.apiUrl || "")));
      if (isOllama && typeof getCachedOllamaModelInfo === "function") {
        const olInfo = getCachedOllamaModelInfo(cp.model);
        if (olInfo && typeof olInfo.supportsVision === "boolean") return olInfo.supportsVision;
      }
      return /vl\b|vision|llava|minicpm|pixtral|moondream|gemma3|gemma4|qwen3\.5|qwen3\.6|qwen3\.8|llama3\.2-vision|qwen.*vl|gpt-4o|gpt-5|gpt-6|claude-3|claude-4|claude-5|gemini/i.test(mName);
    }
    if (!low.startsWith("routerai:")) {
      // Прямые модели Google AI Studio (Gemini / Gemma 3) — Gemini с Vision, текстовые старые Gemma 2 без
      return !/gemma-2/i.test(low);
    }
    // RouterAI: известные текстовые модели без Vision
    if (/deepseek-r1|deepseek-chat|deepseek-reasoner|deepseek-v3(?!\.2-vl)|qwen3-coder|codestral|mistral-small-24b/i.test(low)) {
      return false;
    }
    return true;
  }

  function isExpensiveModelId(modelId) {
    const low = String(modelId || "").toLowerCase();
    return /claude-sonnet|claude-opus|gpt-6|gpt-5|gpt-4\.5|gemini-4|gemini-3\.8|o3-|o1-/i.test(low);
  }

  function selectAgentProOrchestratorRoute(requestedModel, effectiveMessages, apCfg) {
    const mode = apCfg && apCfg.orchestratorMode ? apCfg.orchestratorMode : "off";
    if (mode === "off") return null;
    const routerKey = (getAppConfig().deepseekApiKey || "").trim() || DEFAULT_DEEPSEEK_KEY;
    if (!routerKey) return null;

    const list = Array.isArray(effectiveMessages) ? effectiveMessages : [];
    const lastMsg = list[list.length - 1] || {};
    const firstMsg = list[0] || {};
    const lastText = String(lastMsg.text || "");
    const firstText = String(firstMsg.text || "");
    const isObs = lastText.startsWith("[РЕЗУЛЬТАТ С ПК") || lastText.startsWith("[РЕЗУЛЬТАТ ВЫПОЛНЕНИЯ");
    const isWrapUp = lastText.startsWith("[ДОСТИГНУТ ЛИМИТ ШАГОВ");
    const isExpPrimary = isExpensiveModelId(requestedModel);
    const isLocalCustom = String(requestedModel || "").startsWith("custom:");
    const fastModelId = "routerai:deepseek/deepseek-v4.1-flash-1214";

    const hasErrorsOrStuck = /АНТИ-ЗАЦИКЛИВАНИЕ|КЛИК ЗАБЛОКИРОВАН|ОШИБКА|Command failed|HTTP 40[0-9]|HTTP 50[0-9]|console\.error|Uncaught|TypeError|SyntaxError|ReferenceError|клавиши:\s*0%|чёрн|пустой экран|не найден на экране|видео YouTube уже просмотрено/i.test(lastText);
    // Детект скрытого зацикливания: если 2 последних ответа ассистента содержат одинаковый вызов (например повторный fetch_url или mouse_click в ту же точку)
    let hasRepeatedAction = false;
    if (isObs && list.length >= 4) {
      const prevAsst = list.filter((m) => m && m.role === "assistant").slice(-2);
      if (prevAsst.length === 2) {
        const normAct = (t) => {
          const m = String(t || "").match(/\[PC_ACTIONS\]([\s\S]*?)\[\/PC_ACTIONS\]/i);
          return m ? m[1].replace(/\s+/g, "").slice(0, 220) : "";
        };
        const a1 = normAct(prevAsst[0].text);
        const a2 = normAct(prevAsst[1].text);
        if (a1 && a1 === a2) hasRepeatedAction = true;
      }
    }
    const isHeavyCodingTask = /(?:напиши|сделай|создай)\s+(?:мне\s+)?(?:игр|код|приложен|программ|скрипт|сайт|калькулятор|пакман|дум|doom|quake|змейк|тетрис|шахмат|арканоид|карт|бот|сервер)|исправь\s+баг|отлад/i.test(firstText);
    const isNuancedSelectTask = /не\s+смотрел|непросмотрен|ещё\s+не\s+видел|выбери\s+(лучш|сам|нов|подходящ)|сравни\s+|отфильтр|самый\s+(дешёв|выгодн|высок|свеж|нов)/i.test(firstText);
    const isScreenSelectionObs = isObs && lastText.includes("📸 Снимок экрана") && !/Во весь экран \(f\)|Выход из полноэкранного режима/i.test(lastText);

    // Режим ЭКОНОМИЯ (или УМНЫЙ на дорогой основной модели):
    // Рутинные промежуточные шаги (чтение выдачи поиска, клики, навигация без ошибок) отдаём быстрой дешёвой Flash-модели (~0,02 ₽),
    // а дорогая модель пользователя решает старт, сложные ошибки и финальный ответ!
    if (isExpPrimary && isObs && !isWrapUp && !hasErrorsOrStuck && !hasRepeatedAction && requestedModel !== fastModelId) {
      return {
        modelId: fastModelId,
        role: mode === "economy" ? "💰 Экономный шаг" : "⚡ Быстрый шаг",
        modelLabel: getShortModelDisplayName(fastModelId)
      };
    }

    // Режим УМНЫЙ на дешёвой/локальной модели:
    // Усиливаем модель на сложных инженерных шагах (написание сложного кода/задачи на 1-м шаге, 1-я ошибка/зацикливание, сложный визуальный выбор).
    if (mode === "smart" && !isExpPrimary && !isWrapUp) {
      const proId = apCfg.proModel || "routerai:openai/gpt-6.1-terra";
      if (proId && proId !== requestedModel) {
        const needVisualChoice = isNuancedSelectTask && isScreenSelectionObs && !isLocalCustom && modelSupportsVisionById(proId);
        const needProNow = hasErrorsOrStuck || hasRepeatedAction || needVisualChoice || (!isObs && list.length <= 2 && isHeavyCodingTask && !isLocalCustom);
        if (needProNow) {
          return {
            modelId: proId,
            role: (hasErrorsOrStuck || hasRepeatedAction) ? "🧠 Усиленная отладка" : (needVisualChoice ? "🧠 Умный визуальный выбор" : "🧠 Усиленная генерация"),
            modelLabel: getShortModelDisplayName(proId)
          };
        }
      }
    }

    return null;
  }

  const visionSidecarCache = new Map();
  function makeVisionSidecarCacheKey(visId, images) {
    const h = crypto.createHash("sha1");
    h.update(String(visId || ""));
    for (const img of (images || []).slice(0, 2)) {
      h.update("|");
      h.update(String(img || ""));
    }
    return h.digest("hex");
  }

  async function describeImagesWithVisionSidecar(images, contextHint, apCfg, signal) {
    const apiKey = (getAppConfig().deepseekApiKey || "").trim() || DEFAULT_DEEPSEEK_KEY;
    const apiUrl = (getAppConfig().deepseekApiUrl || "").trim() || DEFAULT_DEEPSEEK_URL;
    if (!apiKey || !Array.isArray(images) || !images.length) return "";
    const visId = String((apCfg && apCfg.visionModel) || "routerai:deepseek/deepseek-v4.1-flash-1214").replace(/^routerai:/i, "");
    const cacheKey = makeVisionSidecarCacheKey(visId, images);
    if (visionSidecarCache.has(cacheKey)) {
      const cached = visionSidecarCache.get(cacheKey);
      visionSidecarCache.delete(cacheKey);
      visionSidecarCache.set(cacheKey, cached);
      return cached;
    }
    const content = [
      {
        type: "text",
        text: `You are precise Vision-eyes for a text AI agent. Describe the screenshot concisely in Russian (max 12 lines):\n1) Active app/site/game and key visible data (numbers, headings, tables).\n2) For sandbox game/page: check for blank/black screen, stuck player, broken layout.\n3) If blue coordinate grid & red crosshair ⊕ are visible: state crosshair position and key visible buttons/tabs.\nStep context: ${String(contextHint || "").slice(0, 260)}`
      }
    ];
    for (const imgUrl of images.slice(0, 2)) {
      if (imgUrl) content.push({ type: "image_url", image_url: { url: imgUrl } });
    }
    try {
      const resp = await fetch(apiUrl, {
        method: "POST",
        signal,
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${apiKey}`
        },
        body: JSON.stringify({
          model: visId,
          messages: [{ role: "user", content }],
          temperature: 0.15,
          max_tokens: 550,
          reasoning: { enabled: false }
        })
      });
      if (!resp.ok) return "";
      const data = await resp.json().catch(() => null);
      const txt = String(data && data.choices && data.choices[0] && data.choices[0].message && data.choices[0].message.content || "").trim();
      if (txt) {
        visionSidecarCache.set(cacheKey, txt);
        if (visionSidecarCache.size > 16) {
          const oldestKey = visionSidecarCache.keys().next().value;
          visionSidecarCache.delete(oldestKey);
        }
      }
      return txt;
    } catch (_) {
      return "";
    }
  }

  function getAgentProMouseMoveMs() {
    const cfg = getAgentProConfigNormalized();
    if (!cfg.smoothMouse) return 0;
    if (cfg.mouseSpeed === "slow") return 420;
    if (cfg.mouseSpeed === "fast") return 90;
    return 200;
  }

  function isAgentChatCoveredOrHidden() {
    if (!getAgentWin() || getAgentWin().isDestroyed()) return true;
    try {
      if (!getAgentWin().isVisible() || getAgentWin().isMinimized()) return true;
      return !getAgentWin().isFocused();
    } catch (_) {
      return true;
    }
  }

  function ensureAgentProHudWindow() {
    if (agentProHudWin && !agentProHudWin.isDestroyed()) return agentProHudWin;
    const wa = screen.getPrimaryDisplay().workArea;
    const cfg = getAgentProConfigNormalized();
    const w = 360, h = 152;
    const pad = 12;
    const x = (cfg.hudPosition === "bl" || cfg.hudPosition === "tl") ? (wa.x + pad) : (wa.x + wa.width - w - pad);
    const y = (cfg.hudPosition === "tr" || cfg.hudPosition === "tl") ? (wa.y + pad) : (wa.y + wa.height - h - pad);
    agentProHudWin = new BrowserWindow({
      x,
      y,
      width: w,
      height: h,
      frame: false,
      transparent: true,
      resizable: false,
      movable: false,
      focusable: false,
      skipTaskbar: true,
      alwaysOnTop: true,
      show: false,
      hasShadow: false,
      webPreferences: {
        preload: path.join(appDir, "preload.js"),
        contextIsolation: true,
        nodeIntegration: false
      }
    });
    agentProHudWin.setAlwaysOnTop(true, "screen-saver");
    agentProHudWin.setIgnoreMouseEvents(true, { forward: true });
    agentProHudWin.webContents.on("before-input-event", (_e, input) => {
      if (input && input.type === "keyDown" && input.key === "Escape") {
        if (agentProEscRegistered) {
          triggerAgentProEmergencyStop();
        } else if (agentProHudInteractive) {
          hideAgentProHudNow();
        }
      }
    });
    agentProHudWin.loadFile(path.join(appDir, "ui", "agent-pro-hud.html"));
    agentProHudWin.on("closed", () => { agentProHudWin = null; });
    return agentProHudWin;
  }

  let agentProHudInteractive = false;
  let agentProHudSize = { w: 360, h: 152 };
  let agentProLastAppHwnd = 0;
  let agentProLastActionType = "";
  let agentProLastAppTitle = "";
  let agentProQuietFinish = false;

  function isIgnoredOverlayWindow(w) {
    if (!w) return true;
    if (w.overlay === true) return true;
    const t = String(w.title || "");
    const p = String(w.process || "");
    if (/deepseek assistant|vektor|touchmonitor|textinputhost/i.test(p)) return true;
    if (/^program manager$|^deskdisplayhost$|агент pro hud|klip overlay|^vektor ai/i.test(t.trim())) return true;
    return false;
  }

  function pickBestAppWindow(wins, targetQuery = "") {
    const list = Array.isArray(wins) ? wins : [];
    const q = String(targetQuery || "").trim();
    if (q && q !== "active" && q !== "primary") {
      const ql = q.toLowerCase().replace(/[\u200B-\u200D\uFEFF]/g, "");
      const byNum = /^\d+$/.test(q) ? Number(q) : 0;
      const hit = list.find((w) =>
        (byNum && Number(w.hwnd) === byNum)
        || String(w.title || "").toLowerCase().replace(/[\u200B-\u200D\uFEFF]/g, "").includes(ql)
        || String(w.process || "").toLowerCase().includes(ql)
      );
      if (hit) return hit;
    }
    const realWins = list.filter((w) => !isIgnoredOverlayWindow(w));
    const activeReal = realWins.find((w) => w.active && !w.minimized);
    if (activeReal) return activeReal;
    if (agentProLastAppHwnd) {
      const lastWin = realWins.find((w) => Number(w.hwnd) === Number(agentProLastAppHwnd) && !w.minimized);
      if (lastWin) return lastWin;
    }
    const firstVisibleReal = realWins.find((w) => !w.minimized);
    if (firstVisibleReal) return firstVisibleReal;
    return realWins[0] || null;
  }

  function positionAgentProHudWindow(wOverride, hOverride) {
    if (!agentProHudWin || agentProHudWin.isDestroyed()) return;
    const wa = screen.getPrimaryDisplay().workArea;
    const cfg = getAgentProConfigNormalized();
    const w = Math.max(320, Math.min(440, Math.round(Number(wOverride || agentProHudSize.w || 360))));
    const h = Math.max(140, Math.min(Math.min(460, wa.height - 40), Math.round(Number(hOverride || agentProHudSize.h || 152))));
    agentProHudSize = { w, h };
    const pad = 12;
    const x = (cfg.hudPosition === "bl" || cfg.hudPosition === "tl") ? (wa.x + pad) : (wa.x + wa.width - w - pad);
    const y = (cfg.hudPosition === "tr" || cfg.hudPosition === "tl") ? (wa.y + pad) : (wa.y + wa.height - h - pad);
    try { agentProHudWin.setBounds({ x, y, width: w, height: h }); } catch (_) {}
  }

  function setAgentProHudInteractive(on, estHeight = 290) {
    agentProHudInteractive = Boolean(on);
    if (!agentProHudWin || agentProHudWin.isDestroyed()) return;
    try {
      if (agentProHudInteractive) {
        agentProHudWin.setIgnoreMouseEvents(false);
        agentProHudWin.setFocusable(true);
        positionAgentProHudWindow(392, estHeight);
      } else {
        agentProHudWin.setIgnoreMouseEvents(true, { forward: true });
        agentProHudWin.setFocusable(false);
        positionAgentProHudWindow(360, 152);
      }
    } catch (_) {}
  }

  function updateAgentProHud(payload = {}) {
    const cfg = getAgentProConfigNormalized();
    const st = payload.state || "running";
    if (agentProQuietFinish && st === "running") return;
    const isInteractiveState = st === "question" || st === "incomplete" || st === "error";
    const hasKeys = !isInteractiveState && cfg.showKeyOverlay && Array.isArray(payload.keys) && payload.keys.length > 0;
    const showCard = cfg.showFloatingHud && (isAgentChatCoveredOrHidden() || payload.forceShow === true);
    if (!showCard && !hasKeys) {
      if (payload.hideIfHidden && agentProHudWin && !agentProHudWin.isDestroyed() && agentProHudWin.isVisible()) {
        try { agentProHudWin.hide(); } catch (_) {}
      }
      return;
    }
    if (agentProHudHideTimer) {
      clearTimeout(agentProHudHideTimer);
      agentProHudHideTimer = null;
    }
    const win = ensureAgentProHudWindow();
    if (isInteractiveState) {
      const chCount = Array.isArray(payload.choices) ? payload.choices.length : 0;
      const qt = String(payload.questionText || payload.text || "");
      const estH = Math.min(430, Math.max(200, 158 + chCount * 46 + (qt.length > 120 ? 44 : 0)));
      setAgentProHudInteractive(true, estH);
    } else {
      setAgentProHudInteractive(false);
    }
    const msg = {
      position: cfg.hudPosition,
      opacity: cfg.hudOpacity,
      showHudCard: showCard,
      maxSteps: cfg.maxSteps,
      step: typeof payload.step === "number" ? payload.step : agentProCurrentStep,
      state: st,
      questionMode: isInteractiveState ? (payload.questionMode || st) : "",
      text: payload.text,
      questionText: isInteractiveState ? String(payload.questionText || payload.text || "") : "",
      choices: isInteractiveState && Array.isArray(payload.choices) ? payload.choices.slice(0, 5) : [],
      tabId: isInteractiveState ? (payload.tabId || "") : "",
      keys: hasKeys ? payload.keys : undefined,
      keyKind: payload.keyKind || "combo",
      clearKeys: isInteractiveState ? true : payload.clearKeys
    };
    const deliver = () => {
      if (!win || win.isDestroyed()) return;
      try { win.webContents.send("agent-pro-hud-update", msg); } catch (_) {}
      try {
        if (!win.isVisible()) win.showInactive();
        win.setAlwaysOnTop(true, "screen-saver");
      } catch (_) {}
    };
    if (win.webContents.isLoading()) {
      win.webContents.once("did-finish-load", deliver);
    } else {
      deliver();
    }
    if (!isInteractiveState && payload.autoHideMs > 0) {
      agentProHudHideTimer = setTimeout(() => {
        if (agentProHudWin && !agentProHudWin.isDestroyed() && !agentProHudInteractive) {
          try { agentProHudWin.hide(); } catch (_) {}
        }
      }, payload.autoHideMs);
    }
  }

  function hideAgentProHudNow() {
    if (agentProHudHideTimer) {
      clearTimeout(agentProHudHideTimer);
      agentProHudHideTimer = null;
    }
    setAgentProHudInteractive(false);
    if (agentProHudWin && !agentProHudWin.isDestroyed()) {
      try { agentProHudWin.hide(); } catch (_) {}
    }
  }

  let agentProEscWatcherProc = null;

  function stopAgentProEscWatcher() {
    if (agentProEscWatcherProc) {
      const proc = agentProEscWatcherProc;
      agentProEscWatcherProc = null;
      try { proc.kill(); } catch (_) {}
    }
  }

  function startAgentProEscWatcher() {
    stopAgentProEscWatcher();
    const exePath = getHelperPath("WinGuiAgent.exe");
    if (!exePath || !fs.existsSync(exePath)) return;
    try {
      const proc = spawn(exePath, ["watch_esc"], { windowsHide: true, stdio: ["ignore", "pipe", "ignore"] });
      agentProEscWatcherProc = proc;
      let buf = "";
      proc.stdout.on("data", (chunk) => {
        buf += String(chunk || "");
        if (buf.includes("\"esc\":true") && agentProEscRegistered && !agentProGlobalAbort) {
          triggerAgentProEmergencyStop();
        }
      });
      proc.on("error", () => {
        if (agentProEscWatcherProc === proc) agentProEscWatcherProc = null;
      });
      proc.on("exit", () => {
        if (agentProEscWatcherProc === proc) agentProEscWatcherProc = null;
      });
    } catch (_) {}
  }

  function triggerAgentProEmergencyStop() {
    if (agentProGlobalAbort) return;
    agentProGlobalAbort = true;
    stopAgentProEscWatcher();
    try { globalShortcut.unregister("Escape"); } catch (_) {}
    agentProEscRegistered = false;
    // Обрываем все активные стримы и уведомляем окно F8
    for (const [, ctrl] of activeStreams.entries()) {
      try { ctrl.abort(); } catch (_) {}
    }
    updateAgentProHud({ state: "aborted", text: "Аварийная остановка (Esc)", clearKeys: true, autoHideMs: 2200, forceShow: true });
    if (getAgentWin() && !getAgentWin().isDestroyed()) {
      try { getAgentWin().webContents.send("agent-pro-emergency-stop"); } catch (_) {}
      try { bringWindowAboveEverything(getAgentWin(), getAgentWin().isAlwaysOnTop()); } catch (_) {}
    }
  }

  function setAgentProGlobalEsc(active) {
    if (active) {
      agentProGlobalAbort = false;
      if (!agentProEscRegistered) {
        let gsOk = false;
        try {
          gsOk = Boolean(globalShortcut.register("Escape", () => {
            triggerAgentProEmergencyStop();
          }));
        } catch (_) {}
        // Дублируем через GetAsyncKeyState(VK_ESCAPE) в WinGuiAgent.exe watch_esc —
        // срабатывает мгновенно из ЛЮБОГО окна Windows (даже прав администратора, игр и когда RegisterHotKey занят)!
        agentProEscRegistered = true;
        startAgentProEscWatcher();
        if (!gsOk) {
          addBreadcrumb("agent-pro", "globalShortcut Escape busy; using Win32 GetAsyncKeyState watcher");
        }
      }
    } else {
      stopAgentProEscWatcher();
      if (agentProEscRegistered) {
        try { globalShortcut.unregister("Escape"); } catch (_) {}
        agentProEscRegistered = false;
      }
    }
  }

  function runWinGuiAgent(args = [], timeoutMs = 8000) {
    return new Promise((resolve) => {
      const exePath = getHelperPath("WinGuiAgent.exe");
      if (!exePath || !fs.existsSync(exePath)) {
        return resolve({ ok: false, error: "Хелпер WinGuiAgent.exe не найден." });
      }
      execFile(exePath, args, { windowsHide: true, timeout: timeoutMs, maxBuffer: 2 * 1024 * 1024 }, (err, stdout, stderr) => {
        const raw = String(stdout || "").trim();
        if (raw) {
          try {
            return resolve(JSON.parse(raw));
          } catch (_) {}
        }
        resolve({ ok: false, error: String(stderr || (err && err.message) || "Ошибка WinGuiAgent").trim() });
      });
    });
  }

  function runWinOcrLocate(imagePath, query, offsetX = 0, offsetY = 0, timeoutMs = 6000) {
    return new Promise((resolve) => {
      const psPath = getHelperPath("win-ocr-locate.ps1");
      if (!psPath || !fs.existsSync(psPath)) {
        return resolve({ ok: false, error: "Хелпер win-ocr-locate.ps1 не найден.", matches: [] });
      }
      const qB64 = Buffer.from(String(query || ""), "utf8").toString("base64");
      execFile(
        "powershell.exe",
        ["-NoProfile", "-ExecutionPolicy", "Bypass", "-WindowStyle", "Hidden", "-File", psPath, "-ImagePath", imagePath, "-QueryB64", qB64, "-OffsetX", String(offsetX), "-OffsetY", String(offsetY)],
        { windowsHide: true, timeout: timeoutMs, maxBuffer: 2 * 1024 * 1024 },
        (err, stdout, stderr) => {
          const raw = String(stdout || "").trim();
          if (raw) {
            const lines = raw.split(/\r?\n/).filter((l) => l.trim().startsWith("{"));
            const lastJson = lines[lines.length - 1] || raw;
            try {
              return resolve(JSON.parse(lastJson));
            } catch (_) {}
          }
          resolve({ ok: false, error: String(stderr || (err && err.message) || "Ошибка OCR-поиска").trim(), matches: [] });
        }
      );
    });
  }

  function getActiveMonitorPhysBounds(focusWin) {
    let capX = 0, capY = 0, capW = 1920, capH = 1080;
    try {
      const allD = screen.getAllDisplays();
      let chosen = screen.getPrimaryDisplay();
      if (focusWin && typeof focusWin.x === "number") {
        const cx = Math.round(focusWin.x + (focusWin.width || 200) / 2);
        const cy = Math.round(focusWin.y + (focusWin.height || 200) / 2);
        const matchD = allD.find((d) => {
          const sf = d.scaleFactor || 1;
          const px = Math.round(d.bounds.x * sf), py = Math.round(d.bounds.y * sf);
          const pw = Math.round(d.bounds.width * sf), ph = Math.round(d.bounds.height * sf);
          return cx >= px && cx < px + pw && cy >= py && cy < py + ph;
        });
        if (matchD) chosen = matchD;
      }
      const sf = chosen.scaleFactor || 1;
      capX = Math.round(chosen.bounds.x * sf);
      capY = Math.round(chosen.bounds.y * sf);
      capW = Math.round(chosen.bounds.width * sf);
      capH = Math.round(chosen.bounds.height * sf);
    } catch (_) {}
    return { capX, capY, capW, capH };
  }

  async function executePcAgentAction(action = {}) {
    const type = String(action.type || "").trim().toLowerCase();
    const wsDir = typeof action._workspaceDir === "string" ? action._workspaceDir.trim() : "";
    const resolvePath = (raw) => resolvePcAgentPath(raw, wsDir);
    addBreadcrumb("pc-agent", `${type} ${String(action.path || action.from || action.command || action.url || action.query || action.text || action.combo || "").slice(0, 60)}`);

    // Единая строгая валидация имени и обязательных полей инструмента (кроме легаси-алиасов hide_self)
    if (type !== "dismiss_self" && type !== "close_self") {
      const val = agentToolsSchema.validateToolCallArgs(type, action);
      if (!val.ok) {
        return {
          ok: false,
          validationError: true,
          type,
          error: val.error,
          hint: val.hint || ""
        };
      }
    }

    if (agentProGlobalAbort && ["mouse_click", "mouse_move", "mouse_scroll", "type_text", "hotkey", "wait", "window_focus", "open_app", "open_url", "screen_observe", "ui_tree", "click_text", "find_text"].includes(type)) {
      return { ok: false, aborted: true, type, error: "Остановлено пользователем (Esc)." };
    }

    // Когда Агент Pro управляет браузером/экраном, сворачиваем окно чата F8 (если оно раскрыто/закреплено поверх всех),
    // чтобы оно не перекрывало браузер и не попадало на скриншоты — управление берёт на себя компактный HUD в углу!
    if (
      agentProEscRegistered
      && ["open_url", "open_app", "window_focus", "screen_observe", "click_text", "find_text", "mouse_click", "mouse_move", "mouse_scroll"].includes(type)
      && getAgentWin() && !getAgentWin().isDestroyed() && getAgentWin().isVisible() && !getAgentWin().isMinimized()
    ) {
      try {
        getAgentWin().minimize();
        await new Promise((r) => setTimeout(r, 90));
      } catch (_) {}
    }

    try {
      if (type === "write_file" || type === "append_file") {
        const fullPath = resolvePath(action.path);
        if (isProtectedSystemPath(fullPath)) {
          return { ok: false, error: `Запрещено изменять системную папку: ${fullPath}` };
        }
        const content = String(action.content !== undefined ? action.content : "");
        if (Buffer.byteLength(content, "utf8") > 4 * 1024 * 1024) {
          return { ok: false, error: "Файл слишком большой (лимит 4 МБ)." };
        }
        // Защита от галлюцинаций-заглушек: не позволяем модели перезаписать файл строкой «/* код записан */» или пустышкой
        const trimmedC = content.trim();
        const looksLikeStub =
          /^\s*(?:\/\*[\s\S]*?(?:код записан|остальной код|без изменений|содержимое файла)[\s\S]*?\*\/|\/\/.*(?:код записан|остальной код|без изменений).*|#\s*(?:код записан|остальной код|без изменений).*|\.\.\.|\[код.*?\])\s*$/i.test(trimmedC) ||
          (trimmedC.length < 90 && /\/\*\s*код записан\b/i.test(trimmedC));
        if (type === "write_file" && looksLikeStub) {
          return {
            ok: false,
            stubRejected: true,
            error: "ИИ вывел заглушку вместо полного кода файла — перезапись отменена, исходный файл сохранён."
          };
        }
        const existed = fs.existsSync(fullPath);
        let prevBuf = null;
        if (existed) {
          try {
            const st = fs.statSync(fullPath);
            if (st.isDirectory()) return { ok: false, error: "Указанный путь является папкой, а не файлом." };
            if (st.size <= 4 * 1024 * 1024) prevBuf = fs.readFileSync(fullPath);
          } catch (_) {}
        }
        fs.mkdirSync(path.dirname(fullPath), { recursive: true });
        const isDocxTarget = /\.docx$/i.test(fullPath);
        const isRtfTarget = /\.rtf$/i.test(fullPath);
        const isXlsxTarget = /\.xlsx$/i.test(fullPath);
        const isPptxTarget = /\.pptx$/i.test(fullPath);
        let officeSummary = "";
        if (type === "write_file" && isDocxTarget && !content.startsWith("PK")) {
          const docxBuf = buildDocxBufferFromMarkdown(content);
          fs.writeFileSync(fullPath, docxBuf);
          const isGost = /\[(right|center|justify|sign)\]/i.test(content);
          officeSummary = isGost
            ? "Скомпилирован валидный OOXML .docx (ГОСТ: Times New Roman 14pt, A4, поля 30/15/20/20 мм, теги выравнивания и подписи применены)."
            : "Скомпилирован валидный OOXML .docx (Calibri 11pt, A4).";
        } else if (type === "write_file" && isXlsxTarget && !content.startsWith("PK")) {
          const xlsxBuf = buildXlsxBufferFromText(content);
          fs.writeFileSync(fullPath, xlsxBuf);
          officeSummary = "Скомпилирован валидный OOXML .xlsx (формулы записаны в <f>, числа и % в числовом формате Excel; проверить содержимое можно через read_file).";
        } else if (type === "write_file" && isPptxTarget && !content.startsWith("PK")) {
          const pptxBuf = buildPptxBufferFromMarkdown(content);
          fs.writeFileSync(fullPath, pptxBuf);
          officeSummary = "Скомпилирован валидный OOXML .pptx (слайды, списки и таблицы).";
        } else if (type === "write_file" && isRtfTarget && !/^\s*\{\\rtf/i.test(content)) {
          const rtfBuf = buildRtfBufferFromMarkdown(content);
          fs.writeFileSync(fullPath, rtfBuf);
          officeSummary = "Скомпилирован валидный .rtf (Times New Roman 14pt, кириллица).";
        } else if (type === "append_file" && existed) {
          let bomHead = prevBuf ? prevBuf.subarray(0, 3) : null;
          if (!bomHead) {
            try {
              const fd = fs.openSync(fullPath, "r");
              const tmp = Buffer.alloc(3);
              const n = fs.readSync(fd, tmp, 0, 3, 0);
              fs.closeSync(fd);
              bomHead = tmp.subarray(0, n);
            } catch (_) {}
          }
          if (bomHead && bomHead.length >= 2 && bomHead[0] === 0xFF && bomHead[1] === 0xFE) {
            fs.appendFileSync(fullPath, Buffer.from(content, "utf16le"));
          } else if (bomHead && bomHead.length >= 2 && bomHead[0] === 0xFE && bomHead[1] === 0xFF) {
            fs.appendFileSync(fullPath, encodeUtf16BeBody(content));
          } else {
            fs.appendFileSync(fullPath, content, "utf8");
          }
        } else {
          const needsPsBom = /\.(?:ps1|psm1|psd1)$/i.test(fullPath) && /[^\x00-\x7F]/.test(content) && !content.startsWith("\uFEFF");
          fs.writeFileSync(fullPath, needsPsBom ? ("\uFEFF" + content) : content, "utf8");
        }
        const undoId = `pcu_${++pcUndoSeq}_${Date.now()}`;
        pcAgentUndoMap.set(undoId, { kind: "write", path: fullPath, existed, prevBuf });
        if (pcAgentUndoMap.size > 200) {
          const oldest = pcAgentUndoMap.keys().next().value;
          pcAgentUndoMap.delete(oldest);
        }
        const bytes = fs.statSync(fullPath).size;
        let opened = false;
        let openSkippedReason = "";
        const wantOpen = action.open === true || action.open === "true";
        // По умолчанию созданные файлы/документы НЕ открываются автоматически — только если пользователь включил «Открывать файл при создании»
        const autoOpenAllowed = /\.(html?|svg|pdf|png|jpe?g|webp|gif|docx?|xlsx?|pptx?|rtf|odt)$/i.test(fullPath);
        if (wantOpen && Boolean(getAppConfig().autoOpenCreatedFiles) && autoOpenAllowed) {
          try {
            const errMsg = await shell.openPath(fullPath);
            opened = !errMsg;
          } catch (_) {}
        } else if (wantOpen && !getAppConfig().autoOpenCreatedFiles) {
          openSkippedReason = "autoOpenCreatedFiles выключено в настройках пользователя; вызови open_file явно, если нужно открыть файл.";
        }
        return {
          ok: true,
          type,
          path: fullPath,
          name: path.basename(fullPath),
          bytes,
          sizeText: formatBytesHuman(bytes),
          created: !existed,
          opened,
          ...(officeSummary ? { summaryText: officeSummary } : {}),
          ...(openSkippedReason ? { openSkippedReason } : {}),
          undoId
        };
      }

      if (type === "read_file") {
        const fullPath = resolvePath(action.path);
        if (!fs.existsSync(fullPath)) {
          return { ok: false, type, path: fullPath, error: `Файл не найден: ${fullPath}`, hint: "Проверь путь через list_dir или find_files." };
        }
        const st = fs.statSync(fullPath);
        if (st.isDirectory()) {
          return { ok: false, type, path: fullPath, error: "Это папка, используй list_dir или find_files." };
        }
        if (st.size > 12 * 1024 * 1024) {
          return { ok: false, type, path: fullPath, error: `Файл слишком большой для read_file (${formatBytesHuman(st.size)}).`, hint: "Используй grep_search или run_command для выборки из файлов >12 МБ." };
        }
        const buf = fs.readFileSync(fullPath);
        const ext = path.extname(fullPath).toLowerCase();
        let rawText = "";
        let extractedFormat = "";
        let detectedEncoding = "";
        let extraHint = "";

        if ([".docx", ".xlsx", ".pptx", ".rtf", ".pdf"].includes(ext)) {
          const v42 = getV42Tools();
          const isZipMagic = buf.length >= 2 && buf[0] === 0x50 && buf[1] === 0x4B;
          if (ext === ".docx" || ext === ".xlsx" || ext === ".pptx") {
            let extracted = "";
            if (isZipMagic) {
              try {
                if (ext === ".docx") extracted = v42.extractTextFromDocx(buf);
                else if (ext === ".xlsx") extracted = v42.extractTextFromXlsx(buf);
                else if (ext === ".pptx") extracted = v42.extractTextFromPptx(buf);
              } catch (_) {
                extracted = "";
              }
            }
            if (extracted && extracted.trim()) {
              rawText = extracted;
              extractedFormat = ext.slice(1);
            } else {
              const dec = !isZipMagic ? decodeTextBuffer(buf, 8192) : { ok: false, binary: true };
              if (dec.ok && dec.text.trim()) {
                rawText = dec.text;
                extractedFormat = "text-fallback";
                detectedEncoding = dec.encoding;
                extraHint = `Внимание: файл ${path.basename(fullPath)} не является валидным OOXML/ZIP-архивом, но содержит текст — прочитан как обычный текст (${dec.encoding}).`;
              } else {
                return {
                  ok: false,
                  type,
                  path: fullPath,
                  error: `Файл ${ext} повреждён или пуст (не является валидным OOXML/ZIP-архивом): ${path.basename(fullPath)} (${formatBytesHuman(buf.length)}).`,
                  hint: `Пересоздай документ через write_file (встроенный компилятор сам соберёт валидный ${ext}).`
                };
              }
            }
          } else if (ext === ".rtf") {
            const headStr = buf.subarray(0, 64).toString("latin1");
            let extracted = "";
            if (/^\s*\{\\rtf/i.test(headStr)) {
              try { extracted = v42.extractTextFromRtf(buf); } catch (_) { extracted = ""; }
            }
            if (extracted && extracted.trim()) {
              rawText = extracted;
              extractedFormat = "rtf";
            } else {
              const dec = decodeTextBuffer(buf, 8192);
              if (dec.ok && dec.text.trim()) {
                rawText = dec.text;
                extractedFormat = "text-fallback";
                detectedEncoding = dec.encoding;
              } else {
                return {
                  ok: false,
                  type,
                  path: fullPath,
                  error: `Файл .rtf повреждён или пуст: ${path.basename(fullPath)} (${formatBytesHuman(buf.length)}).`
                };
              }
            }
          } else if (ext === ".pdf") {
            let extracted = "";
            try { extracted = v42.extractTextFromPdf(buf); } catch (_) { extracted = ""; }
            if (extracted && extracted.trim()) {
              rawText = extracted;
              extractedFormat = "pdf";
            } else {
              return {
                ok: false,
                type,
                path: fullPath,
                error: `Не удалось извлечь текст из PDF ${path.basename(fullPath)} (возможно, файл содержит только сканы/изображения или повреждён).`
              };
            }
          }
        } else {
          const dec = decodeTextBuffer(buf, 8192);
          if (!dec.ok) {
            return { ok: false, type, path: fullPath, error: `Файл ${path.basename(fullPath)} является бинарным (${formatBytesHuman(buf.length)}), а не текстовым.` };
          }
          rawText = dec.text;
          detectedEncoding = dec.encoding;
        }

        const allLines = rawText.split(/\r?\n/);
        const totalLines = allLines.length;
        const reqStart = Number.isInteger(Number(action.start_line)) && Number(action.start_line) > 0
          ? Math.min(totalLines, Number(action.start_line))
          : 1;
        const defaultMaxLines = 400;
        const reqEnd = Number.isInteger(Number(action.end_line)) && Number(action.end_line) >= reqStart
          ? Math.min(totalLines, Number(action.end_line))
          : Math.min(totalLines, reqStart + defaultMaxLines - 1);

        const maxChars = 44000;
        const numbered = [];
        let charsUsed = 0;
        let actualEnd = reqStart - 1;
        let hitCharLimit = false;
        for (let ln = reqStart; ln <= reqEnd; ln++) {
          const lineStr = `${ln}: ${allLines[ln - 1]}`;
          if (charsUsed + lineStr.length + 1 > maxChars && numbered.length > 0) {
            hitCharLimit = true;
            break;
          }
          numbered.push(lineStr);
          charsUsed += lineStr.length + 1;
          actualEnd = ln;
        }
        const truncated = actualEnd < totalLines || reqStart > 1 || hitCharLimit;
        const pageHint = actualEnd < totalLines
          ? `Показаны строки ${reqStart}–${actualEnd} из ${totalLines}. Чтобы дочитать дальше, вызови read_file с start_line=${actualEnd + 1}.`
          : "";
        const hint = [extraHint, pageHint].filter(Boolean).join(" ");
        return {
          ok: true,
          type,
          path: fullPath,
          name: path.basename(fullPath),
          bytes: buf.length,
          sizeText: formatBytesHuman(buf.length),
          ...(extractedFormat ? { extractedFormat } : {}),
          ...(detectedEncoding ? { encoding: detectedEncoding } : {}),
          totalLines,
          startLine: reqStart,
          endLine: Math.max(reqStart, actualEnd),
          truncated,
          ...(hint ? { hint } : {}),
          content: numbered.join("\n")
        };
      }

      if (type === "find_files") {
        const rootPath = resolvePath(action.path || ".");
        if (!fs.existsSync(rootPath)) {
          return { ok: false, type, path: rootPath, error: `Папка не найдена: ${rootPath}` };
        }
        const stRoot = fs.statSync(rootPath);
        if (!stRoot.isDirectory()) {
          return { ok: false, type, path: rootPath, error: "Указанный путь — файл, а не папка." };
        }
        const patternStr = String(action.pattern || "*").trim() || "*";
        const rx = wildcardToRegex(patternStr);
        const maxDepth = Math.max(1, Math.min(8, parseInt(action.max_depth, 10) || 4));
        const maxResults = 100;
        const results = [];
        let truncated = false;
        let scannedDirs = 0;

        const walk = (dir, depth) => {
          if (truncated || scannedDirs > 1500) { truncated = true; return; }
          scannedDirs += 1;
          let entries;
          try {
            entries = fs.readdirSync(dir, { withFileTypes: true });
          } catch (_) {
            return;
          }
          for (const ent of entries) {
            if (results.length >= maxResults) { truncated = true; return; }
            const nameLow = ent.name.toLowerCase();
            if (ent.isDirectory() && IGNORED_SEARCH_DIRS.has(nameLow)) continue;
            const full = path.join(dir, ent.name);
            const rel = path.relative(rootPath, full).replace(/\\/g, "/");
            if (rx.test(ent.name) || rx.test(rel)) {
              let sizeText = "";
              if (!ent.isDirectory()) {
                try { sizeText = formatBytesHuman(fs.statSync(full).size); } catch (_) {}
              }
              results.push({
                path: full,
                relPath: rel,
                isDir: ent.isDirectory(),
                sizeText
              });
            }
            if (ent.isDirectory() && depth < maxDepth) {
              walk(full, depth + 1);
            }
          }
        };
        walk(rootPath, 1);

        const summaryLines = results.slice(0, 40).map((r) => `${r.isDir ? "[Папка]" : "[Файл]"} ${r.relPath}${r.sizeText ? ` (${r.sizeText})` : ""}`);
        return {
          ok: true,
          type,
          path: rootPath,
          pattern: patternStr,
          count: results.length,
          truncated,
          files: results,
          summaryText: `find_files "${patternStr}" в ${rootPath}: найдено ${results.length}${truncated ? " (показаны первые 100)" : ""}\n${summaryLines.join("\n") || "(ничего не найдено)"}`
        };
      }

      if (type === "grep_search") {
        const rootPath = resolvePath(action.path || ".");
        const query = String(action.query || "");
        if (!query) return { ok: false, type, path: rootPath, error: "Пустой поисковый запрос query." };
        if (!fs.existsSync(rootPath)) {
          return { ok: false, type, path: rootPath, error: `Путь не найден: ${rootPath}` };
        }
        let matchRe;
        try {
          if (action.is_regex) {
            matchRe = new RegExp(query, "i");
          } else {
            matchRe = new RegExp(query.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "i");
          }
        } catch (reErr) {
          return { ok: false, type, path: rootPath, error: `Некорректное регулярное выражение: ${reErr.message}` };
        }
        const globRe = action.glob ? wildcardToRegex(action.glob) : null;
        const maxMatches = 100;
        const maxFileSize = 2 * 1024 * 1024;
        const matches = [];
        let truncated = false;
        let filesSearched = 0;

        const searchOneFile = (fullFile, baseRoot) => {
          if (truncated || filesSearched > 2000) { truncated = true; return; }
          let st;
          try { st = fs.statSync(fullFile); } catch (_) { return; }
          if (!st.isFile() || st.size > maxFileSize) return;
          const baseName = path.basename(fullFile);
          if (globRe && !globRe.test(baseName)) return;
          let buf;
          try { buf = fs.readFileSync(fullFile); } catch (_) { return; }
          const dec = decodeTextBuffer(buf, 4096);
          if (!dec.ok) return; // пропускаем бинарные файлы
          filesSearched += 1;
          const lines = dec.text.split(/\r?\n/);
          const rel = baseRoot === fullFile ? baseName : path.relative(baseRoot, fullFile).replace(/\\/g, "/");
          for (let i = 0; i < lines.length; i++) {
            if (matchRe.test(lines[i])) {
              matches.push({
                file: fullFile,
                relPath: rel,
                line: i + 1,
                text: lines[i].trim().slice(0, 220)
              });
              if (matches.length >= maxMatches) {
                truncated = true;
                return;
              }
            }
          }
        };

        const stRoot = fs.statSync(rootPath);
        if (stRoot.isFile()) {
          searchOneFile(rootPath, rootPath);
        } else {
          const walkGrep = (dir, depth) => {
            if (truncated || depth > 7) return;
            let entries;
            try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch (_) { return; }
            for (const ent of entries) {
              if (truncated) return;
              if (ent.isDirectory()) {
                if (IGNORED_SEARCH_DIRS.has(ent.name.toLowerCase())) continue;
                walkGrep(path.join(dir, ent.name), depth + 1);
              } else if (ent.isFile()) {
                searchOneFile(path.join(dir, ent.name), rootPath);
              }
            }
          };
          walkGrep(rootPath, 1);
        }

        const previewLines = matches.slice(0, 40).map((m) => `${m.relPath}:${m.line}: ${m.text}`);
        return {
          ok: true,
          type,
          path: rootPath,
          query,
          count: matches.length,
          filesSearched,
          truncated,
          matches,
          summaryText: `grep_search "${query}" в ${rootPath}: ${matches.length} совпадений (${filesSearched} файл.)${truncated ? " [лимит 100]" : ""}\n${previewLines.join("\n") || "(совпадений не найдено)"}`
        };
      }

      if (type === "list_dir") {
        const fullPath = resolvePath(action.path || ".");
        if (!fs.existsSync(fullPath)) {
          return { ok: false, type, path: fullPath, error: `Папка не найдена: ${fullPath}` };
        }
        const stRoot = fs.statSync(fullPath);
        if (!stRoot.isDirectory()) {
          return { ok: false, type, path: fullPath, error: `Это файл, а не папка (${path.basename(fullPath)}) — используй read_file.` };
        }
        const ents = fs.readdirSync(fullPath, { withFileTypes: true });
        ents.sort((a, b) => Number(b.isDirectory()) - Number(a.isDirectory()) || a.name.localeCompare(b.name, "ru"));
        const MAX_LIST = 80;
        const sliced = ents.slice(0, MAX_LIST);
        const items = [];
        for (const e of sliced) {
          let size = 0;
          try {
            if (!e.isDirectory()) size = fs.statSync(path.join(fullPath, e.name)).size;
          } catch (_) {}
          items.push({
            name: e.name,
            isDir: e.isDirectory(),
            size,
            sizeText: e.isDirectory() ? "папка" : formatBytesHuman(size)
          });
        }
        const truncated = ents.length > MAX_LIST;
        const summaryLines = items.map((it) => `${it.isDir ? "[Папка]" : "[Файл]"} ${it.name}${it.isDir ? "" : ` (${it.sizeText})`}`);
        const headerSuffix = truncated
          ? ` (показаны первые ${MAX_LIST} из ${ents.length} — используй find_files для поиска остальных)`
          : ` (всего ${ents.length})`;
        return {
          ok: true,
          type,
          path: fullPath,
          count: ents.length,
          truncated,
          items,
          summaryText: `Содержимое ${fullPath}${headerSuffix}:\n${summaryLines.join("\n")}`
        };
      }

      if (type === "mkdir") {
        const fullPath = resolvePath(action.path);
        if (isProtectedSystemPath(fullPath)) {
          return { ok: false, error: `Запрещено создавать в системной папке: ${fullPath}` };
        }
        const existed = fs.existsSync(fullPath);
        fs.mkdirSync(fullPath, { recursive: true });
        const undoId = !existed ? `pcu_${++pcUndoSeq}_${Date.now()}` : "";
        if (undoId) pcAgentUndoMap.set(undoId, { kind: "mkdir", path: fullPath });
        return { ok: true, type, path: fullPath, name: path.basename(fullPath), created: !existed, undoId };
      }

      if (type === "rename_move") {
        let fromPath = resolvePath(action.from || action.path);
        let toPath = resolvePath(action.to);
        if (isProtectedSystemPath(fromPath) || isProtectedSystemPath(toPath)) {
          return { ok: false, type, error: "Запрещено перемещать системные файлы." };
        }
        if (isProtectedUserRootPath(fromPath)) {
          return { ok: false, type, path: fromPath, error: `Запрещено перемещать или переименовывать корневую папку пользователя целиком: ${fromPath}` };
        }
        if (!fs.existsSync(fromPath)) {
          // Проверяем также Общий рабочий стол (C:\Users\Public\Desktop), где Windows хранит ярлыки многих программ
          const pubDesktop = path.join(process.env.PUBLIC || "C:\\Users\\Public", "Desktop");
          const pubCand = path.join(pubDesktop, path.basename(fromPath));
          if (fs.existsSync(pubCand)) {
            fromPath = pubCand;
          } else {
            return { ok: false, type, error: `Исходный файл не найден: ${fromPath}` };
          }
        }
        // Если цель — уже существующая папка, автоматически кладём объект внутрь неё
        if (fs.existsSync(toPath)) {
          try {
            if (fs.statSync(toPath).isDirectory()) {
              const normFromLow = path.resolve(fromPath).toLowerCase();
              const normToLow = path.resolve(toPath).toLowerCase();
              if (normFromLow !== normToLow) {
                toPath = path.join(toPath, path.basename(fromPath));
              }
            }
          } catch (_) {}
        }
        const samePathCi = path.resolve(fromPath).toLowerCase() === path.resolve(toPath).toLowerCase();
        if (samePathCi && path.resolve(fromPath) === path.resolve(toPath)) {
          return {
            ok: true,
            type,
            from: fromPath,
            to: toPath,
            path: toPath,
            name: path.basename(toPath),
            unchanged: true,
            summaryText: `Источник и цель совпадают (${toPath}) — файл оставлен без изменений.`
          };
        }
        fs.mkdirSync(path.dirname(toPath), { recursive: true });
        try {
          fs.renameSync(fromPath, toPath);
        } catch (mvErr) {
          // Если перенос с другого диска или из Public Desktop — копируем (поддерживая и папки!) и убираем исходник в Корзину
          if (!samePathCi && mvErr && (mvErr.code === "EXDEV" || mvErr.code === "EPERM" || mvErr.code === "EACCES")) {
            const isSrcDir = fs.statSync(fromPath).isDirectory();
            if (isSrcDir) {
              fs.cpSync(fromPath, toPath, { recursive: true });
            } else {
              fs.copyFileSync(fromPath, toPath);
            }
            try { await shell.trashItem(fromPath); } catch (_) {}
          } else {
            throw mvErr;
          }
        }
        const undoId = `pcu_${++pcUndoSeq}_${Date.now()}`;
        pcAgentUndoMap.set(undoId, { kind: "move", from: fromPath, to: toPath });
        return { ok: true, type, from: fromPath, to: toPath, path: toPath, name: path.basename(toPath), undoId };
      }

      if (type && type !== "wait") agentProLastActionType = type;

      if (agentProEscRegistered && type && type !== "wait" && type !== "hide_self" && type !== "dismiss_self" && type !== "close_self") {
        const hudStatusMap = {
          web_search: `🔍 Ищу в интернете: ${String(action.query || "").slice(0, 38)}`,
          fetch_url: `📄 Читаю сайт: ${String(action.url || "").replace(/^https?:\/\//i, "").slice(0, 38)}`,
          write_file: `📝 Пишу файл: ${path.basename(String(action.path || "файл")).slice(0, 34)}`,
          edit_file: `✏️ Правлю файл: ${path.basename(String(action.path || "файл")).slice(0, 34)}`,
          verify_code: `🧪 Проверяю в песочнице: ${path.basename(String(action.path || "")).slice(0, 30)}`,
          list_dir: `📂 Смотрю папку: ${String(action.path || "").slice(0, 36)}`,
          read_file: `📖 Читаю файл: ${path.basename(String(action.path || "")).slice(0, 34)}`,
          run_command: `⚙️ Выполняю команду: ${String(action.command || "").slice(0, 34)}`,
          open_app: `🚀 Запускаю: ${String(action.app || "").slice(0, 34)}`,
          window_focus: `📌 Переключаюсь на окно: ${String(action.query || action.title || "").slice(0, 30)}`,
          click_text: `🎯 Нажимаю «${String(action.text || "").slice(0, 32)}»`,
          type_text: `⌨️ Ввожу текст: «${String(action.text || "").slice(0, 28)}»`,
          hotkey: `⌨️ Нажимаю ${String(action.combo || "")}`,
          search_program: `🔎 Ищу программу: ${String(action.query || "").slice(0, 32)}`,
          install_program: `📦 Устанавливаю: ${String(action.name || action.wingetId || "").slice(0, 32)}`,
          download_file: `⬇️ Скачиваю: ${String(action.filename || action.url || "").slice(0, 32)}`
        };
        if (hudStatusMap[type]) {
          updateAgentProHud({ state: "running", text: hudStatusMap[type] });
        }
      }

      if (type === "open_file") {
        const fullPath = resolvePath(action.path);
        if (!fs.existsSync(fullPath)) {
          return { ok: false, path: fullPath, error: `Файл не найден: ${fullPath}` };
        }
        const errMsg = await shell.openPath(fullPath);
        return errMsg
          ? { ok: false, path: fullPath, error: errMsg }
          : { ok: true, type, path: fullPath, name: path.basename(fullPath) };
      }

      if (type === "open_url") {
        const rawUrl = String(action.url || "").trim();
        if (!/^https?:\/\//i.test(rawUrl)) {
          return { ok: false, type, error: "URL должен начинаться с http:// или https://" };
        }
        if (agentProEscRegistered) updateAgentProHud({ text: `🌐 Открываю ${rawUrl.replace(/^https?:\/\//i, "").slice(0, 38)}` });
        await shell.openExternal(rawUrl);
        return { ok: true, type, url: rawUrl, summaryText: `Открыт адрес в браузере: ${rawUrl}` };
      }

      if (type === "open_app") {
        const rawApp = String(action.app || action.name || action.path || "").trim();
        if (!rawApp) return { ok: false, type, error: "Не указано название программы." };
        if (agentProEscRegistered) updateAgentProHud({ text: `🚀 Запускаю ${rawApp}` });
        const low = rawApp.toLowerCase();
        const home = os.homedir();
        const appData = process.env.APPDATA || path.join(home, "AppData", "Roaming");
        const localAppData = process.env.LOCALAPPDATA || path.join(home, "AppData", "Local");
        const progFiles = process.env.ProgramFiles || "C:\\Program Files";
        const progFiles86 = process.env["ProgramFiles(x86)"] || "C:\\Program Files (x86)";
        const progData = process.env.ProgramData || "C:\\ProgramData";
        const pubDesktop = path.join(process.env.PUBLIC || "C:\\Users\\Public", "Desktop");
        let userDesktop = path.join(home, "Desktop");
        try { userDesktop = app.getPath("desktop"); } catch (_) {}

        const quickMap = {
          notepad: { exe: "notepad.exe", proc: "notepad", titleHint: "блокнот", system: true },
          блокнот: { exe: "notepad.exe", proc: "notepad", titleHint: "блокнот", system: true },
          calc: { exe: "calc.exe", proc: "calculator", titleHint: "калькулятор", system: true },
          калькулятор: { exe: "calc.exe", proc: "calculator", titleHint: "калькулятор", system: true },
          paint: { exe: "mspaint.exe", proc: "mspaint", titleHint: "paint", system: true },
          mspaint: { exe: "mspaint.exe", proc: "mspaint", titleHint: "paint", system: true },
          explorer: { exe: "explorer.exe", proc: "explorer", titleHint: "", system: true },
          проводник: { exe: "explorer.exe", proc: "explorer", titleHint: "", system: true },
          cmd: { exe: "cmd.exe", proc: "cmd", titleHint: "cmd", system: true },
          "командная строка": { exe: "cmd.exe", proc: "cmd", titleHint: "cmd", system: true },
          powershell: { exe: "powershell.exe", proc: "powershell", titleHint: "powershell", system: true },
          "настройки": { uri: "ms-settings:", proc: "systemsettings", titleHint: "параметры" },
          "параметры": { uri: "ms-settings:", proc: "systemsettings", titleHint: "параметры" },
          settings: { uri: "ms-settings:", proc: "systemsettings", titleHint: "параметры" },
          "диспетчер задач": { exe: "taskmgr.exe", proc: "taskmgr", titleHint: "диспетчер задач", system: true },
          taskmgr: { exe: "taskmgr.exe", proc: "taskmgr", titleHint: "диспетчер задач", system: true },
          "task manager": { exe: "taskmgr.exe", proc: "taskmgr", titleHint: "task manager", system: true },
          browser: { uri: "https://ya.ru", proc: "", titleHint: "" },
          браузер: { uri: "https://ya.ru", proc: "", titleHint: "" },
          chrome: { exe: "chrome.exe", proc: "chrome", titleHint: "chrome", keywords: ["google chrome", "chrome"], paths: [path.join(progFiles, "Google", "Chrome", "Application", "chrome.exe"), path.join(progFiles86, "Google", "Chrome", "Application", "chrome.exe"), path.join(localAppData, "Google", "Chrome", "Application", "chrome.exe")] },
          "google chrome": { exe: "chrome.exe", proc: "chrome", titleHint: "chrome", keywords: ["google chrome", "chrome"], paths: [path.join(progFiles, "Google", "Chrome", "Application", "chrome.exe"), path.join(progFiles86, "Google", "Chrome", "Application", "chrome.exe")] },
          msedge: { exe: "msedge.exe", proc: "msedge", titleHint: "edge", keywords: ["microsoft edge", "edge"], paths: [path.join(progFiles86, "Microsoft", "Edge", "Application", "msedge.exe"), path.join(progFiles, "Microsoft", "Edge", "Application", "msedge.exe")] },
          edge: { exe: "msedge.exe", proc: "msedge", titleHint: "edge", keywords: ["microsoft edge", "edge"], paths: [path.join(progFiles86, "Microsoft", "Edge", "Application", "msedge.exe"), path.join(progFiles, "Microsoft", "Edge", "Application", "msedge.exe")] },
          firefox: { exe: "firefox.exe", proc: "firefox", titleHint: "firefox", keywords: ["firefox"], paths: [path.join(progFiles, "Mozilla Firefox", "firefox.exe"), path.join(progFiles86, "Mozilla Firefox", "firefox.exe")] },
          word: { exe: "winword.exe", proc: "winword", titleHint: "word", keywords: ["word", "winword", "wps writer"] },
          winword: { exe: "winword.exe", proc: "winword", titleHint: "word", keywords: ["word", "winword"] },
          excel: { exe: "excel.exe", proc: "excel", titleHint: "excel", keywords: ["excel", "wps spreadsheets"] },
          powerpoint: { exe: "powerpnt.exe", proc: "powerpnt", titleHint: "powerpoint", keywords: ["powerpoint", "powerpnt", "wps presentation"] },
          powerpnt: { exe: "powerpnt.exe", proc: "powerpnt", titleHint: "powerpoint", keywords: ["powerpoint", "powerpnt"] },
          telegram: { exe: "Telegram.exe", proc: "telegram", titleHint: "telegram", keywords: ["telegram"], paths: [path.join(appData, "Telegram Desktop", "Telegram.exe"), path.join(localAppData, "Telegram Desktop", "Telegram.exe")] },
          телеграм: { exe: "Telegram.exe", proc: "telegram", titleHint: "telegram", keywords: ["telegram"], paths: [path.join(appData, "Telegram Desktop", "Telegram.exe"), path.join(localAppData, "Telegram Desktop", "Telegram.exe")] },
          "яндекс браузер": { exe: "browser.exe", proc: "browser", titleHint: "яндекс", keywords: ["яндекс", "yandex"], paths: [path.join(localAppData, "Yandex", "YandexBrowser", "Application", "browser.exe")] },
          "yandex browser": { exe: "browser.exe", proc: "browser", titleHint: "yandex", keywords: ["yandex", "яндекс"], paths: [path.join(localAppData, "Yandex", "YandexBrowser", "Application", "browser.exe")] },
          vscode: { exe: "Code.exe", proc: "code", titleHint: "visual studio code", keywords: ["visual studio code", "vscode"], paths: [path.join(localAppData, "Programs", "Microsoft VS Code", "Code.exe"), path.join(progFiles, "Microsoft VS Code", "Code.exe")] },
          code: { exe: "Code.exe", proc: "code", titleHint: "visual studio code", keywords: ["visual studio code", "vscode"], paths: [path.join(localAppData, "Programs", "Microsoft VS Code", "Code.exe"), path.join(progFiles, "Microsoft VS Code", "Code.exe")] },
          steam: { exe: "steam.exe", proc: "steam", titleHint: "steam", keywords: ["steam"], paths: [path.join(progFiles86, "Steam", "steam.exe"), path.join(progFiles, "Steam", "steam.exe")] },
          discord: { exe: "Discord.exe", proc: "discord", titleHint: "discord", keywords: ["discord"], paths: [path.join(localAppData, "Discord", "Update.exe")] }
        };

        const findInPathEnv = (exeName) => {
          if (!exeName) return "";
          const candidates = /\.(?:exe|cmd|bat|com)$/i.test(exeName) ? [exeName] : [`${exeName}.exe`, `${exeName}.cmd`, `${exeName}.bat`];
          const sysRoot = process.env.SystemRoot || "C:\\Windows";
          const searchDirs = [
            path.join(sysRoot, "System32"),
            sysRoot,
            ...String(process.env.PATH || "").split(";").map((d) => d.trim()).filter(Boolean)
          ];
          for (const dir of searchDirs) {
            for (const c of candidates) {
              const full = path.join(dir, c);
              try {
                if (fs.existsSync(full) && fs.statSync(full).isFile()) return full;
              } catch (_) {}
            }
          }
          return "";
        };

        const findShortcutMatch = (keywords) => {
          const kwList = (Array.isArray(keywords) ? keywords : [keywords])
            .map((k) => String(k || "").trim().toLowerCase().replace(/\.exe$/i, ""))
            .filter((k) => k.length >= 2);
          if (!kwList.length) return "";
          const roots = [
            path.join(appData, "Microsoft", "Windows", "Start Menu", "Programs"),
            path.join(progData, "Microsoft", "Windows", "Start Menu", "Programs"),
            userDesktop,
            pubDesktop
          ];
          let partialMatch = "";
          const scan = (dir, depth) => {
            if (depth > 3) return "";
            let ents;
            try { ents = fs.readdirSync(dir, { withFileTypes: true }); } catch (_) { return ""; }
            for (const ent of ents) {
              const full = path.join(dir, ent.name);
              if (ent.isDirectory()) {
                const found = scan(full, depth + 1);
                if (found) return found;
              } else if (/\.(?:lnk|exe|url|appref-ms)$/i.test(ent.name)) {
                const baseLow = path.basename(ent.name, path.extname(ent.name)).toLowerCase();
                if (/uninstall|удалить|удаление|readme|help|справка/i.test(baseLow)) continue;
                for (const kw of kwList) {
                  if (baseLow === kw) return full;
                  if (!partialMatch && baseLow.includes(kw)) partialMatch = full;
                }
              }
            }
            return "";
          };
          for (const r of roots) {
            if (!r || !fs.existsSync(r)) continue;
            const exact = scan(r, 1);
            if (exact) return exact;
          }
          return partialMatch;
        };

        const prevListRes = await runWinGuiAgent(["list_windows"]);
        const prevHwnds = new Set(((prevListRes && prevListRes.ok && Array.isArray(prevListRes.windows)) ? prevListRes.windows : []).map((w) => Number(w.hwnd)));

        let procHint = "";
        let titleHint = "";
        let launched = false;
        let launchedTarget = "";

        const entry = quickMap[low];
        if (entry) {
          procHint = entry.proc || "";
          titleHint = entry.titleHint || "";
          if (entry.uri) {
            await shell.openExternal(entry.uri);
            launched = true;
            launchedTarget = entry.uri;
          } else {
            let targetPath = "";
            if (Array.isArray(entry.paths)) {
              targetPath = entry.paths.find((p) => { try { return fs.existsSync(p); } catch (_) { return false; } }) || "";
            }
            if (!targetPath && entry.exe) targetPath = findInPathEnv(entry.exe);
            if (!targetPath && entry.keywords) targetPath = findShortcutMatch(entry.keywords);
            if (targetPath) {
              if (/\.exe$/i.test(targetPath) && !/Update\.exe$/i.test(targetPath)) {
                const ch = spawn(targetPath, [], { detached: true, windowsHide: false, stdio: "ignore" });
                ch.on("error", () => {});
                ch.unref();
                launched = true;
                launchedTarget = targetPath;
              } else {
                const errMsg = await shell.openPath(targetPath);
                if (!errMsg) { launched = true; launchedTarget = targetPath; }
              }
            }
          }
        } else if (/^(?:ms-settings:|ms-windows-store:|mailto:|https?:\/\/)/i.test(rawApp)) {
          await shell.openExternal(rawApp);
          launched = true;
          launchedTarget = rawApp;
        } else {
          const resolved = resolvePath(rawApp);
          if (fs.existsSync(resolved)) {
            const errMsg = await shell.openPath(resolved);
            if (!errMsg) {
              launched = true;
              launchedTarget = resolved;
              procHint = path.basename(resolved, path.extname(resolved)).toLowerCase();
            }
          } else {
            const fromPath = findInPathEnv(rawApp);
            const fromShortcut = fromPath ? "" : findShortcutMatch([low]);
            const foundTarget = fromPath || fromShortcut;
            if (foundTarget) {
              procHint = path.basename(foundTarget, path.extname(foundTarget)).toLowerCase();
              if (/\.exe$/i.test(foundTarget)) {
                const ch = spawn(foundTarget, [], { detached: true, windowsHide: false, stdio: "ignore" });
                ch.on("error", () => {});
                ch.unref();
                launched = true;
                launchedTarget = foundTarget;
              } else {
                const errMsg = await shell.openPath(foundTarget);
                if (!errMsg) { launched = true; launchedTarget = foundTarget; }
              }
            }
          }
        }

        if (!launched) {
          return {
            ok: false,
            type,
            app: rawApp,
            error: `Программа «${rawApp}» не найдена на ПК.`,
            hint: "Проверь установленные программы через find_files или предложи установить через search_program."
          };
        }

        // Ждём до 2.0с появления нового окна запущенного приложения и СРАЗУ надёжно выводим его в фокус!
        let openedWin = null;
        for (let attempt = 0; attempt < 8; attempt++) {
          await new Promise((r) => setTimeout(r, 250));
          const curRes = await runWinGuiAgent(["list_windows"]);
          const curWins = (curRes && curRes.ok && Array.isArray(curRes.windows)) ? curRes.windows : [];
          openedWin = curWins.find((w) => !isIgnoredOverlayWindow(w) && !prevHwnds.has(Number(w.hwnd)) && (
            !procHint
            || String(w.process || "").toLowerCase().includes(procHint)
            || (titleHint && String(w.title || "").toLowerCase().includes(titleHint))
          )) || curWins.find((w) => !isIgnoredOverlayWindow(w) && !prevHwnds.has(Number(w.hwnd)));
          if (openedWin) break;
        }
        if (!openedWin && (procHint || titleHint)) {
          const curRes = await runWinGuiAgent(["list_windows"]);
          const curWins = (curRes && curRes.ok && Array.isArray(curRes.windows)) ? curRes.windows : [];
          openedWin = curWins.find((w) => !isIgnoredOverlayWindow(w) && !w.minimized && (
            (procHint && String(w.process || "").toLowerCase().includes(procHint))
            || (titleHint && String(w.title || "").toLowerCase().includes(titleHint))
          )) || curWins.find((w) => !isIgnoredOverlayWindow(w) && (
            (procHint && String(w.process || "").toLowerCase().includes(procHint))
            || (titleHint && String(w.title || "").toLowerCase().includes(titleHint))
          ));
        }
        if (openedWin && openedWin.hwnd) {
          let fr = null;
          // Если запущенное окно УЖЕ видимо, не свёрнуто и само в фокусе — НЕ трогаем его через ForceFocus!
          if (!openedWin.active || openedWin.minimized) {
            const hwndB64 = Buffer.from(String(openedWin.hwnd), "utf8").toString("base64");
            const isTextEditor = /notepad|wordpad|winword|code|sublime/i.test(String(openedWin.process || procHint || ""));
            fr = await runWinGuiAgent([isTextEditor ? "focus_edit" : "focus_window", hwndB64], 3000);
            if (!fr || !fr.focused) {
              await new Promise((r) => setTimeout(r, 120));
              fr = await runWinGuiAgent([isTextEditor ? "focus_edit" : "focus_window", hwndB64], 3000);
            }
          }
          agentProLastAppHwnd = Number(openedWin.hwnd);
          agentProLastAppTitle = String((fr && fr.title) || openedWin.title || rawApp);
          const fx = (fr && typeof fr.x === "number") ? fr.x : openedWin.x;
          const fy = (fr && typeof fr.y === "number") ? fr.y : openedWin.y;
          const fw = (fr && typeof fr.width === "number") ? fr.width : openedWin.width;
          const fh = (fr && typeof fr.height === "number") ? fr.height : openedWin.height;
          const isAct = Boolean(openedWin.active || (fr && fr.focused));
          return {
            ok: true,
            type,
            app: rawApp,
            path: launchedTarget,
            hwnd: openedWin.hwnd,
            title: agentProLastAppTitle,
            focused: isAct,
            summaryText: `Запущена и выведена в фокус программа: «${agentProLastAppTitle}» [${openedWin.process}] (pos=${fx},${fy} ${fw}x${fh}${isAct ? ", активна" : ""}). Можно сразу вводить текст через type_text.`
          };
        }
        return { ok: true, type, app: rawApp, path: launchedTarget, summaryText: `Запущена программа: ${rawApp} (${launchedTarget}).` };
      }

      if (type === "wait") {
        const prevWasFastGui = agentProLastActionType === "mouse_scroll" || agentProLastActionType === "hotkey" || agentProLastActionType === "mouse_move";
        const capMs = prevWasFastGui ? 450 : 2200;
        const ms = Math.max(50, Math.min(capMs, Number(action.ms) || 600));
        const endAt = Date.now() + ms;
        while (Date.now() < endAt) {
          if (agentProGlobalAbort) return { ok: false, aborted: true, type, error: "Остановлено пользователем (Esc)." };
          await new Promise((r) => setTimeout(r, Math.min(60, Math.max(10, endAt - Date.now()))));
        }
        return { ok: true, type, ms, summaryText: `Пауза ${ms} мс завершена.` };
      }

      if (type === "hide_self" || type === "dismiss_self" || type === "close_self") {
        agentProQuietFinish = true;
        hideAgentProHudNow();
        if (getAgentWin() && !getAgentWin().isDestroyed() && getAgentWin().isVisible() && !getAgentWin().isMinimized()) {
          try { getAgentWin().minimize(); } catch (_) {}
        }
        return {
          ok: true,
          type: "hide_self",
          quietFinish: true,
          summaryText: "Окно чата и плавающая панель Vektor AI тихо скрыты — фокус оставлен на окне пользователя."
        };
      }

      if (type === "window_list") {
        const r = await runWinGuiAgent(["list_windows"]);
        if (!r || !r.ok) return { ok: false, type, error: (r && r.error) || "Не удалось получить список окон." };
        const wins = Array.isArray(r.windows) ? r.windows.slice(0, 28) : [];
        const lines = wins.map((w, i) =>
          `${i + 1}. ${w.active ? "[АКТИВНО] " : (w.minimized ? "[СВЁРНУТО] " : "")}[${w.process}] «${w.title}» (hwnd=${w.hwnd}, pos=${w.x},${w.y} ${w.width}x${w.height})`
        );
        return {
          ok: true,
          type,
          count: wins.length,
          windows: wins,
          summaryText: wins.length ? `Открытые окна Windows (${wins.length}):\n${lines.join("\n")}` : "Видимых окон не найдено."
        };
      }

      if (type === "window_focus") {
        const q = String(action.query || action.title || action.hwnd || "").trim();
        if (!q) return { ok: false, type, error: "Укажите название окна, процесса или hwnd." };
        const b64 = Buffer.from(q, "utf8").toString("base64");
        const r = await runWinGuiAgent(["focus_window", b64]);
        if (!r || !r.ok) return { ok: false, type, error: (r && r.error) || `Окно не найдено: ${q}` };
        if (r.hwnd && !isIgnoredOverlayWindow({ title: r.title })) {
          agentProLastAppHwnd = Number(r.hwnd) || agentProLastAppHwnd;
          agentProLastAppTitle = String(r.title || agentProLastAppTitle);
        }
        return {
          ok: true,
          type,
          hwnd: r.hwnd,
          title: r.title,
          summaryText: `Окно выведено на передний план: «${r.title}» (pos=${r.x},${r.y} ${r.width}x${r.height}${r.wasHidden ? ", восстановлено из скрытого состояния" : ""}).`
        };
      }

      if (type === "ui_tree") {
        const winParam = String(action.window || action.hwnd || "").trim();
        const elemQuery = String(action.query || "").trim();

        if (elemQuery) {
          const winsRes = await runWinGuiAgent(["list_windows"]);
          const wins = (winsRes && winsRes.ok && Array.isArray(winsRes.windows)) ? winsRes.windows : [];
          const focusWin = pickBestAppWindow(wins, winParam);
          if (focusWin && focusWin.hwnd && !isIgnoredOverlayWindow(focusWin)) {
            agentProLastAppHwnd = Number(focusWin.hwnd) || agentProLastAppHwnd;
          }
          const winTarget = focusWin ? String(focusWin.hwnd) : winParam;
          const winB64 = Buffer.from(winTarget, "utf8").toString("base64");
          const qB64 = Buffer.from(elemQuery, "utf8").toString("base64");
          const r = await runWinGuiAgent(["find_ui", winB64, qB64], 4500);
          if (!r || !r.ok) {
            return { ok: false, type, error: (r && r.error) || `Не удалось найти UI-элементы по запросу «${elemQuery}».` };
          }
          const matches = Array.isArray(r.matches) ? r.matches : (Array.isArray(r.elements) ? r.elements : []);
          const winTitle = String(r.title || (focusWin && focusWin.title) || "").trim();
          const lines = matches.slice(0, 40).map((m, i) => {
            const lbl = m.text || m.name || "";
            const sz = (m.w && m.h) ? ` [${m.w}x${m.h}]` : "";
            return `#${i + 1} [${m.type || "UI"}] "${lbl}" → центр (${m.cx}, ${m.cy})${sz}`;
          });
          return {
            ok: true,
            type,
            title: winTitle,
            query: elemQuery,
            count: matches.length,
            summaryText: `Глубокий поиск UI-элементов «${elemQuery}» в окне «${winTitle || "?"}» (найдено ${matches.length} шт.):\n${lines.length ? lines.join("\n") : "(совпадений в UIA-дереве не найдено — попробуй другое слово, click_text или screen_observe)"}`
          };
        }

        const args = winParam ? ["ui_tree", Buffer.from(winParam, "utf8").toString("base64")] : ["ui_tree"];
        const r = await runWinGuiAgent(args);
        if (!r || !r.ok) return { ok: false, type, error: (r && r.error) || "Не удалось прочитать UI-дерево окна." };
        const els = Array.isArray(r.elements) ? r.elements : [];
        const lines = els.map((e) => `#${e.id} [${e.type}] "${e.name}" → центр (${e.cx}, ${e.cy}) [${e.w}x${e.h}]`);
        return {
          ok: true,
          type,
          title: r.title || "",
          count: els.length,
          summaryText: `UI-элементы окна «${r.title || "?"}» (${els.length} шт.):\n${lines.length ? lines.join("\n") : "(интерактивных UIA-элементов не найдено — используй screen_observe и координаты с сетки)"}`
        };
      }

      if (type === "screen_observe") {
        const target = String(action.target || "active").trim();
        const winsRes = await runWinGuiAgent(["list_windows"]);
        const wins = (winsRes && winsRes.ok && Array.isArray(winsRes.windows)) ? winsRes.windows : [];
        const focusWin = pickBestAppWindow(wins, target);
        if (focusWin && focusWin.hwnd && !isIgnoredOverlayWindow(focusWin)) {
          agentProLastAppHwnd = Number(focusWin.hwnd) || agentProLastAppHwnd;
        }

        let { capX, capY, capW, capH } = getActiveMonitorPhysBounds(focusWin);
        let isCrop = false;
        if (action.crop && typeof action.crop === "object") {
          const cx0 = Math.round(Number(action.crop.x));
          const cy0 = Math.round(Number(action.crop.y));
          const cw0 = Math.round(Number(action.crop.w || action.crop.width || 600));
          const ch0 = Math.round(Number(action.crop.h || action.crop.height || 400));
          if (isFinite(cx0) && isFinite(cy0) && isFinite(cw0) && isFinite(ch0) && cw0 >= 120 && ch0 >= 80) {
            capX = cx0;
            capY = cy0;
            capW = Math.min(2560, Math.max(160, cw0));
            capH = Math.min(1440, Math.max(120, ch0));
            isCrop = true;
          }
        }

        const tmpJpg = path.join(os.tmpdir(), `vektor_obs_${Date.now()}_${Math.random().toString(36).slice(2, 6)}.jpg`);
        const outB64 = Buffer.from(tmpJpg, "utf8").toString("base64");
        const hudWasVis = Boolean(agentProHudWin && !agentProHudWin.isDestroyed() && agentProHudWin.isVisible());
        if (hudWasVis) {
          try { agentProHudWin.hide(); } catch (_) {}
          await new Promise((r) => setTimeout(r, 35));
        }
        const jobs = [runWinGuiAgent(["capture_grid", outB64, String(capX), String(capY), String(capW), String(capH), "1"], 8000)];
        if (!isCrop) {
          jobs.push(runWinGuiAgent(focusWin ? ["ui_tree", Buffer.from(String(focusWin.hwnd), "utf8").toString("base64")] : ["ui_tree"], 4500));
        }
        const [capRes, uiRes] = await Promise.all(jobs);
        if (agentProEscRegistered) updateAgentProHud({ text: isCrop ? "🔍 Приближаю область" : "👁 Анализирую экран" });

        let previewDataUrl = "";
        try {
          if (fs.existsSync(tmpJpg)) {
            const buf = fs.readFileSync(tmpJpg);
            try { fs.unlinkSync(tmpJpg); } catch (_) {}
            if (buf && buf.length > 200) {
              previewDataUrl = `data:image/jpeg;base64,${buf.toString("base64")}`;
            }
          }
        } catch (_) {}

        if (!previewDataUrl) {
          return { ok: false, type, error: (capRes && capRes.error) || "Не удалось сделать снимок экрана." };
        }

        const gridStep = capW <= 520 ? 25 : (capW <= 1050 ? 50 : 100);
        const els = (uiRes && uiRes.ok && Array.isArray(uiRes.elements)) ? uiRes.elements.slice(0, 50) : [];
        const uiLines = els.map((e) => `#${e.id} [${e.type}] "${e.name}" → (${e.cx}, ${e.cy})`);
        const winTitle = (uiRes && uiRes.title) || (focusWin && focusWin.title) || "Рабочий стол";

        // Умная подсказка для YouTube: если открыт плеер и видео уже просмотрено (>60с и >5%), предупреждаем агента!
        let ytWatchedAlert = "";
        if (/youtube/i.test(winTitle) && els.length) {
          const parseDurSec = (s) => {
            const h = (s.match(/(\d+)\s*(?:ч\.?|hours?|hr)/i) || [])[1];
            const m = (s.match(/(\d+)\s*(?:мин\.?|minutes?|min)/i) || [])[1];
            const sc = (s.match(/(\d+)\s*(?:сек\.?|seconds?|sec)/i) || [])[1];
            return (Number(h || 0) * 3600) + (Number(m || 0) * 60) + Number(sc || 0);
          };
          for (const el of els) {
            const nm = String(el.name || "");
            const mRu = nm.match(/^(.+?)\s*\(общая длительность\s+(.+?)\)/i);
            const mEn = !mRu ? nm.match(/^(.+?)\s+of\s+(.+?)$/i) : null;
            const mPair = mRu || mEn;
            if (mPair) {
              const curS = parseDurSec(mPair[1]);
              const totS = parseDurSec(mPair[2]);
              if (totS >= 120 && curS >= 60 && (curS / totS) >= 0.05) {
                const pct = Math.min(100, Math.round((curS / totS) * 100));
                ytWatchedAlert = `⚠️ ВНИМАНИЕ: это видео YouTube уже просмотрено примерно на ${pct}% (${nm})! Если пользователь просил НЕПРОСМОТРЕННОЕ видео — НЕ разворачивай его на весь экран, а перейди на вкладку «Видео» этого канала и выбери ролик БЕЗ красной полосы прогресса внизу обложки!`;
                break;
              }
            }
          }
        }

        const summaryText = [
          `${isCrop ? "🔍 Увеличенный фрагмент экрана" : "📸 Снимок экрана"} (область: x=${capX}..${capX + capW}, y=${capY}..${capY + capH}; голубая сетка каждые ${gridStep}px = ТОЧНЫЕ реальные координаты экрана; КРАСНЫЙ ПРИЦЕЛ ⊕ (x,y) = текущая позиция курсора!).`,
          `Активное окно: «${winTitle}»`,
          ytWatchedAlert,
          isCrop
            ? "Для клика по текстовой кнопке используй click_text; для наведения на точку графика используй координаты с крупной сетки выше."
            : (uiLines.length ? `Интерактивные элементы UIA (${uiLines.length}):\n${uiLines.join("\n")}` : "UIA-элементы не обнаружены — используй click_text для клика по кнопкам с текстом или координаты с сетки.")
        ].filter(Boolean).join("\n");

        return {
          ok: true,
          type,
          title: winTitle,
          previewDataUrl,
          summaryText
        };
      }

      if (type === "click_text" || type === "find_text") {
        const query = String(action.text || action.query || "").trim();
        if (!query) return { ok: false, type, error: "Не указан текст элемента (параметр text)." };
        const btn = ["left", "right", "double", "move"].includes(String(action.button || action.action || "").toLowerCase())
          ? String(action.button || action.action).toLowerCase()
          : "left";
        const nearX = isFinite(Number(action.nearX)) ? Number(action.nearX) : null;
        const nearY = isFinite(Number(action.nearY)) ? Number(action.nearY) : null;
        const wantIdx = Math.max(0, Math.round(Number(action.index || 0)));

        const winsRes = await runWinGuiAgent(["list_windows"]);
        const wins = (winsRes && winsRes.ok && Array.isArray(winsRes.windows)) ? winsRes.windows : [];
        const winQ = String(action.window || "").trim();
        const focusWin = pickBestAppWindow(wins, winQ);
        if (focusWin && focusWin.hwnd && !isIgnoredOverlayWindow(focusWin)) {
          agentProLastAppHwnd = Number(focusWin.hwnd) || agentProLastAppHwnd;
        }

        if (agentProEscRegistered) {
          updateAgentProHud({ text: `🔎 Ищу на экране «${query.slice(0, 22)}»` });
        }

        // Проход 1: глубокий UIA-поиск (включая DOM веб-страницы внутри Edge/Chrome!)
        let matches = [];
        let source = "UIA";
        const winB64 = Buffer.from(focusWin ? String(focusWin.hwnd) : "", "utf8").toString("base64");
        const qB64 = Buffer.from(query, "utf8").toString("base64");
        const uiaRes = await runWinGuiAgent(["find_ui", winB64, qB64], 4500);
        if (uiaRes && uiaRes.ok && Array.isArray(uiaRes.matches) && uiaRes.matches.length > 0) {
          matches = uiaRes.matches;
        }

        // Проход 2: если UIA не нашёл (например, Canvas / ленивый DOM браузера / игра) — нативный Windows OCR по 1:1 скриншоту!
        if (matches.length === 0) {
          source = "OCR";
          const { capX, capY, capW, capH } = getActiveMonitorPhysBounds(focusWin);
          const tmpPng = path.join(os.tmpdir(), `vektor_loc_${Date.now()}_${Math.random().toString(36).slice(2, 6)}.png`);
          const outB64 = Buffer.from(tmpPng, "utf8").toString("base64");
          const hudWasVis = Boolean(agentProHudWin && !agentProHudWin.isDestroyed() && agentProHudWin.isVisible());
          if (hudWasVis) {
            try { agentProHudWin.hide(); } catch (_) {}
            await new Promise((r) => setTimeout(r, 35));
          }
          const capRaw = await runWinGuiAgent(["capture_raw", outB64, String(capX), String(capY), String(capW), String(capH)], 6000);
          if (capRaw && capRaw.ok && fs.existsSync(tmpPng)) {
            const ocrRes = await runWinOcrLocate(tmpPng, query, capX, capY, 6500);
            try { fs.unlinkSync(tmpPng); } catch (_) {}
            if (ocrRes && ocrRes.ok && Array.isArray(ocrRes.matches) && ocrRes.matches.length > 0) {
              matches = ocrRes.matches;
            }
          } else {
            try { if (fs.existsSync(tmpPng)) fs.unlinkSync(tmpPng); } catch (_) {}
          }
        }

        if (matches.length === 0) {
          return {
            ok: false,
            type,
            text: query,
            error: `Текст «${query}» не найден на экране (проверены UIA и OCR).`,
            summaryText: `❌ Текст «${query}» не найден на экране (ни в UIA, ни через OCR). Проверь точное написание на скриншоте, прокрути страницу (mouse_scroll) или используй screen_observe с crop.`
          };
        }

        // Сортируем совпадения с учётом nearX / nearY, если переданы
        const ranked = matches.slice();
        if (nearX !== null || nearY !== null) {
          ranked.sort((a, b) => {
            const da = Math.hypot((nearX !== null ? a.cx - nearX : 0), (nearY !== null ? a.cy - nearY : 0));
            const db = Math.hypot((nearX !== null ? b.cx - nearX : 0), (nearY !== null ? b.cy - nearY : 0));
            // Учитываем и качество совпадения, и близость к указанной зоне
            return (da - (a.score || 0) * 1.5) - (db - (b.score || 0) * 1.5);
          });
        }

        const listLines = ranked.slice(0, 6).map((m, i) => `[${i}] "${m.text}" (${m.type || source}) → (${m.cx}, ${m.cy})`);
        if (type === "find_text") {
          return {
            ok: true,
            type,
            text: query,
            source,
            matches: ranked.slice(0, 6),
            summaryText: `🔎 Найдено «${query}» (${source}, совпадений: ${ranked.length}):\n${listLines.join("\n")}`
          };
        }

        const pick = ranked[Math.min(wantIdx, ranked.length - 1)];
        // 🛡️ ЗАЩИТА ОКОН: не позволяем кликать по кнопкам заголовка окна «Закрыть / Свернуть / Закрыть вкладку»
        if (btn !== "move") {
          const dangerLblRe = /^(закрыть|свернуть|развернуть|восстановить|закрыть\s+вкладку|закрыть\s+окно|close|minimize|maximize|restore|close\s+tab|close\s+window)$/i;
          const qIsDanger = dangerLblRe.test(query.trim()) || dangerLblRe.test(String(pick.text || "").trim());
          if (qIsDanger) {
            const hitWin = wins.find((w) =>
              !isIgnoredOverlayWindow(w) && !w.minimized &&
              pick.cx >= w.x && pick.cx <= w.x + w.width &&
              pick.cy >= w.y && pick.cy <= w.y + 56
            );
            if (hitWin) {
              return {
                ok: false,
                type,
                text: query,
                error: `⛔ Заблокировано защитой окон: клик по кнопке «${pick.text || query}» в заголовке окна «${hitWin.title}» запрещён — ассистент не имеет права закрывать или сворачивать окна и вкладки пользователя!`
              };
            }
          }
        }
        const moveMs = getAgentProMouseMoveMs();
        if (btn === "move") {
          if (agentProEscRegistered) {
            updateAgentProHud({ text: `🎯 Навожу на «${query.slice(0, 20)}» → (${pick.cx}, ${pick.cy})`, keys: [`🎯 «${query.slice(0, 14)}»`], keyKind: "mouse" });
          }
          const mr = await runWinGuiAgent(["mouse_move", String(pick.cx), String(pick.cy), String(moveMs)]);
          if (!mr || !mr.ok) return { ok: false, type, error: (mr && mr.error) || "Ошибка наведения." };
          return {
            ok: true,
            type,
            text: query,
            x: pick.cx,
            y: pick.cy,
            source,
            summaryText: `🎯 Найдено «${pick.text}» (${source}) и курсор наведён точно в (${pick.cx}, ${pick.cy}).${ranked.length > 1 ? `\nДругие совпадения:\n${listLines.join("\n")}` : ""}`
          };
        }

        const btnLbl = btn === "right" ? "🖱 ПКМ" : (btn === "double" ? "🖱 2×ЛКМ" : "🖱 ЛКМ");
        if (agentProEscRegistered) {
          updateAgentProHud({ text: `${btnLbl} «${query.slice(0, 20)}» → (${pick.cx}, ${pick.cy})`, keys: [`${btnLbl} «${query.slice(0, 14)}»`], keyKind: "mouse" });
        }
        const cr = await runWinGuiAgent(["mouse_click", String(pick.cx), String(pick.cy), btn, String(moveMs)]);
        if (!cr || !cr.ok) return { ok: false, type, error: (cr && cr.error) || "Ошибка клика по тексту." };
        return {
          ok: true,
          type,
          text: query,
          x: pick.cx,
          y: pick.cy,
          button: btn,
          source,
          summaryText: `✅ Найдено «${pick.text}» (${source}) и выполнен клик (${btn}) точно в (${pick.cx}, ${pick.cy}).${ranked.length > 1 ? `\nВсе найденные совпадения (можно выбрать через index или nearY):\n${listLines.join("\n")}` : ""}`
        };
      }

      if (type === "mouse_move") {
        const x = Math.round(Number(action.x));
        const y = Math.round(Number(action.y));
        if (!isFinite(x) || !isFinite(y)) return { ok: false, type, error: "Некорректные координаты x, y." };
        const moveMs = getAgentProMouseMoveMs();
        if (agentProEscRegistered) {
          updateAgentProHud({ text: `🎯 Навожу курсор → (${x}, ${y})`, keys: [`🎯 Курсор (${x}, ${y})`], keyKind: "mouse" });
        }
        const r = await runWinGuiAgent(["mouse_move", String(x), String(y), String(moveMs)]);
        if (!r || !r.ok) return { ok: false, type, error: (r && r.error) || "Ошибка перемещения мыши." };
        return { ok: true, type, x, y, summaryText: `Курсор наведён в точку (${x}, ${y}).` };
      }

      if (type === "mouse_click") {
        const x = Math.round(Number(action.x));
        const y = Math.round(Number(action.y));
        const btn = ["left", "right", "double"].includes(String(action.button || "").toLowerCase())
          ? String(action.button).toLowerCase()
          : "left";
        if (!isFinite(x) || !isFinite(y)) return { ok: false, type, error: "Некорректные координаты x, y." };
        // 🛡️ ЗАЩИТА ОКОН: блокируем клик по правым верхним кнопкам заголовка (Свернуть / Развернуть / Закрыть) активного окна пользователя
        try {
          const lw = await runWinGuiAgent(["list_windows"], 2500);
          const wList = (lw && lw.ok && Array.isArray(lw.windows)) ? lw.windows : [];
          const activeUserWin = wList.find((w) => w.active && !w.minimized && !isIgnoredOverlayWindow(w));
          if (
            activeUserWin &&
            activeUserWin.width >= 300 &&
            activeUserWin.height >= 200 &&
            x >= activeUserWin.x + activeUserWin.width - 155 &&
            x <= activeUserWin.x + activeUserWin.width + 4 &&
            y >= activeUserWin.y - 4 &&
            y <= activeUserWin.y + 44
          ) {
            return {
              ok: false,
              type,
              x,
              y,
              error: `⛔ Заблокировано защитой окон: клик в угол управления окном («Свернуть / ×») окна «${activeUserWin.title}» (${x}, ${y}) запрещён — ассистент не имеет права закрывать или прятать окна пользователя!`
            };
          }
        } catch (_) {}
        const moveMs = getAgentProMouseMoveMs();
        const btnLbl = btn === "right" ? "🖱 ПКМ" : (btn === "double" ? "🖱 2×ЛКМ" : "🖱 ЛКМ");
        if (agentProEscRegistered) {
          updateAgentProHud({ text: `${btnLbl} → (${x}, ${y})`, keys: [`${btnLbl} (${x}, ${y})`], keyKind: "mouse" });
        }
        const r = await runWinGuiAgent(["mouse_click", String(x), String(y), btn, String(moveMs)]);
        if (!r || !r.ok) return { ok: false, type, error: (r && r.error) || "Ошибка клика." };
        return { ok: true, type, x, y, button: btn, summaryText: `Клик (${btn}) по координатам (${x}, ${y}).` };
      }

      if (type === "mouse_scroll") {
        const x = Math.round(Number(action.x || 640));
        const y = Math.round(Number(action.y || 400));
        const dirRaw = String(action.direction || "").trim().toLowerCase();
        let delta;
        if (dirRaw === "down" || dirRaw === "up") {
          const amt = Math.max(120, Math.min(3600, Math.round(Math.abs(Number(action.amount) || 600))));
          delta = dirRaw === "up" ? amt : -amt;
        } else {
          const rawDelta = Number(action.delta);
          delta = (isFinite(rawDelta) && rawDelta !== 0) ? Math.round(rawDelta) : -600;
        }
        const dirLabel = delta < 0 ? "вниз" : "вверх";
        const moveMs = Math.min(90, getAgentProMouseMoveMs());
        agentProLastActionType = "mouse_scroll";
        if (agentProEscRegistered) {
          updateAgentProHud({ text: `↕️ Прокрутка ${dirLabel} (${Math.abs(delta)})`, keys: [delta < 0 ? "🖱 Скролл ↓" : "🖱 Скролл ↑"], keyKind: "mouse" });
        }
        const r = await runWinGuiAgent(["mouse_scroll", String(x), String(y), String(delta), String(moveMs)]);
        if (!r || !r.ok) return { ok: false, type, error: (r && r.error) || "Ошибка прокрутки." };
        return {
          ok: true,
          type,
          direction: delta < 0 ? "down" : "up",
          amount: Math.abs(delta),
          delta,
          summaryText: `Прокрутка колеса ${dirLabel} (amount=${Math.abs(delta)}, delta=${delta}) в точке (${x}, ${y}).`
        };
      }

      if (type === "type_text") {
        const txt = String(action.text !== undefined ? action.text : "");
        if (!txt) return { ok: false, type, error: "Пустой текст для ввода." };
        const wantWin = String(action.window || action.targetWindow || "").trim();

        // ПЕРЕПРОВЕРКА АКТИВНОГО ОКНА ПЕРЕД ВВОДОМ — чтобы агент НИКОГДА не печатал в чужой чат/IDE!
        const checkActiveWin = async () => {
          const lw = await runWinGuiAgent(["list_windows"], 3500);
          const list = (lw && lw.ok && Array.isArray(lw.windows)) ? lw.windows : [];
          return { list, active: list.find((w) => w.active) || null };
        };
        const matchesWinQuery = (w, q) => {
          if (!w || !q) return false;
          const ql = q.toLowerCase().replace(/[\u200B-\u200D\uFEFF]/g, "");
          const tl = String(w.title || "").toLowerCase().replace(/[\u200B-\u200D\uFEFF]/g, "");
          const pl = String(w.process || "").toLowerCase();
          const queries = [ql];
          if (ql.includes("блокнот")) queries.push("notepad");
          else if (ql.includes("notepad")) queries.push("блокнот");
          if (ql.includes("калькулятор")) queries.push("calc");
          else if (ql.includes("calc")) queries.push("калькулятор");
          if (ql.includes("проводник")) queries.push("explorer");
          return queries.some((x) => tl.includes(x) || pl.includes(x));
        };

        let { list: curWins, active: actWin } = await checkActiveWin();
        if (wantWin) {
          if (!matchesWinQuery(actWin, wantWin)) {
            let fr = await runWinGuiAgent(["focus_window", Buffer.from(wantWin, "utf8").toString("base64")], 3000);
            if ((!fr || !fr.ok) && agentProLastAppHwnd > 0) {
              const lastMatch = curWins.find((w) => Number(w.hwnd) === Number(agentProLastAppHwnd) && matchesWinQuery(w, wantWin));
              if (lastMatch) {
                fr = await runWinGuiAgent(["focus_window", Buffer.from(String(lastMatch.hwnd), "utf8").toString("base64")], 3000);
              }
            }
            await new Promise((res) => setTimeout(res, 110));
            ({ list: curWins, active: actWin } = await checkActiveWin());
            if (!matchesWinQuery(actWin, wantWin) && fr && fr.ok && fr.hwnd) {
              // Windows 10 Foreground Lock может не отдавать фокус без реального клика по полю ввода — фокусируем Edit/Document через UIA + клик!
              await runWinGuiAgent(["focus_edit", Buffer.from(String(fr.hwnd), "utf8").toString("base64")], 3500);
              await new Promise((res) => setTimeout(res, 110));
              ({ list: curWins, active: actWin } = await checkActiveWin());
            }
            if (!matchesWinQuery(actWin, wantWin)) {
              return {
                ok: false,
                type,
                error: `Ввод отменён: активное окно сейчас «${(actWin && actWin.title) || "неизвестно"}», а ожидалось «${wantWin}».`
              };
            }
          }
        } else if (agentProEscRegistered) {
          // Если агент ранее открывал/фокусировал конкретное окно (например Блокнот/Edge),
          // а фокус внезапно оказался в Vektor AI или постороннем окне вроде Antigravity — возвращаем фокус в целевое окно!
          const actProc = String((actWin && actWin.process) || "");
          const isWrongSafeGuard = !actWin
            || isIgnoredOverlayWindow(actWin)
            || (/antigravity/i.test(actProc) && agentProLastAppHwnd > 0 && Number(actWin.hwnd) !== Number(agentProLastAppHwnd));
          if (isWrongSafeGuard && agentProLastAppHwnd > 0 && curWins.some((w) => Number(w.hwnd) === Number(agentProLastAppHwnd))) {
            const hwndB64 = Buffer.from(String(agentProLastAppHwnd), "utf8").toString("base64");
            await runWinGuiAgent(["focus_window", hwndB64], 3000);
            await new Promise((res) => setTimeout(res, 110));
            ({ list: curWins, active: actWin } = await checkActiveWin());
            if (!actWin || isIgnoredOverlayWindow(actWin) || Number(actWin.hwnd) !== Number(agentProLastAppHwnd)) {
              await runWinGuiAgent(["focus_edit", hwndB64], 3500);
              await new Promise((res) => setTimeout(res, 110));
              ({ list: curWins, active: actWin } = await checkActiveWin());
            }
          }
          if (!actWin || isIgnoredOverlayWindow(actWin)) {
            return {
              ok: false,
              type,
              error: `Ввод отменён в целях безопасности: активное окно «${(actWin && actWin.title) || "нет"}» не подходит для ввода. Сначала вызови window_focus на нужное окно.`
            };
          }
        }

        const targetWinTitle = (actWin && actWin.title) || wantWin || "активное окно";
        if (agentProEscRegistered) {
          const shortTxt = txt.replace(/\s+/g, " ").trim();
          const clipShort = shortTxt.length > 26 ? shortTxt.slice(0, 25) + "…" : shortTxt;
          const kChips = [`⌨️ ${clipShort}`];
          if (action.pressEnter) kChips.push("⏎ Enter");
          updateAgentProHud({ text: `⌨️ Ввожу в «${targetWinTitle.slice(0, 22)}»`, keys: kChips, keyKind: "text" });
        }

        // Для нативных Win32-редакторов (Блокнот Windows 10/11, WordPad и т.д.) вставляем текст НАПРЯМУЮ в Edit-контрол через EM_REPLACESEL:
        // мгновенно, с полной поддержкой русского/₽/CRLF, без зависимости от раскладки и с мгновенной проверкой WM_GETTEXTLENGTH!
        const crlfTxt = txt.replace(/\r?\n/g, "\r\n") + (action.pressEnter === true ? "\r\n" : "");
        if (actWin && actWin.hwnd) {
          const hwndB64 = Buffer.from(String(actWin.hwnd), "utf8").toString("base64");
          const txtB64 = Buffer.from(crlfTxt, "utf8").toString("base64");
          const ir = await runWinGuiAgent(["insert_edit_text", hwndB64, txtB64], 4000);
          if (ir && ir.ok && Number(ir.charsInEdit || 0) > 0) {
            return {
              ok: true,
              type,
              summaryText: `Текст вставлен напрямую в редактор «${ir.title || targetWinTitle}» (${txt.length} симв., подтверждено в поле: ${ir.charsInEdit} симв.).`
            };
          }
        }

        // Длинный или многострочный текст (> 40 символов или с переносами строк) вставляем мгновенно через буфер обмена + Ctrl+V
        // (быстро, без таймаута 8с и без риска смены фокуса во время печати!), с восстановлением буфера пользователя!
        const useClipboardPaste = txt.length > 40 || /[\r\n]/.test(txt);
        if (useClipboardPaste) {
          let prevClip = "";
          try { prevClip = clipboard.readText(); } catch (_) {}
          try {
            clipboard.writeText(txt.replace(/\r?\n/g, "\r\n"));
            await new Promise((res) => setTimeout(res, 45));
            const pr = await runWinGuiAgent(["hotkey", "Ctrl+V"], 4000);
            if (!pr || !pr.ok) return { ok: false, type, error: (pr && pr.error) || "Ошибка вставки текста (Ctrl+V)." };
            if (action.pressEnter === true) {
              await new Promise((res) => setTimeout(res, 50));
              await runWinGuiAgent(["hotkey", "Enter"], 3000);
            }
          } finally {
            setTimeout(() => {
              try { if (typeof prevClip === "string") clipboard.writeText(prevClip); } catch (_) {}
            }, 220);
          }
          return {
            ok: true,
            type,
            summaryText: `Вставлен текст (${txt.length} симв.) в окно «${targetWinTitle}»${action.pressEnter ? " + нажата Enter" : ""}.`
          };
        }

        const b64 = Buffer.from(txt, "utf8").toString("base64");
        const pressEnter = action.pressEnter === true ? "1" : "0";
        const r = await runWinGuiAgent(["type_text", b64, pressEnter], 8000);
        if (!r || !r.ok) return { ok: false, type, error: (r && r.error) || "Ошибка ввода текста." };
        return {
          ok: true,
          type,
          summaryText: `Введён текст «${txt.slice(0, 80)}» в окно «${targetWinTitle}»${action.pressEnter ? " + нажата Enter" : ""}.`
        };
      }

      if (type === "hotkey") {
        const combo = String(action.combo || action.keys || "").trim();
        if (!combo) return { ok: false, type, error: "Не указана комбинация клавиш." };
        // 🛡️ ЗАЩИТА ОКОН: жёсткий запрет на комбинации, закрывающие или прячущие окна/вкладки пользователя
        const normTokens = combo
          .toLowerCase()
          .replace(/\s+/g, "")
          .split("+")
          .filter(Boolean)
          .map((t) => (t === "control" ? "ctrl" : (t === "lwin" || t === "rwin" || t === "meta" || t === "super" ? "win" : t)));
        const hasTok = (k) => normTokens.includes(k);
        const isForbiddenWinCombo =
          (hasTok("alt") && hasTok("f4")) ||
          (hasTok("win") && (hasTok("d") || hasTok("m") || hasTok("down") || hasTok("home"))) ||
          (hasTok("ctrl") && (hasTok("w") || hasTok("q"))) ||
          (hasTok("alt") && (hasTok("space") || hasTok("esc") || hasTok("escape")));
        if (isForbiddenWinCombo) {
          return {
            ok: false,
            type,
            combo,
            error: `⛔ Заблокировано защитой окон: комбинация «${combo}» запрещена, так как она закрывает, сворачивает или прячет окна/вкладки пользователя! Никогда не закрывай и не сворачивай чужие окна — если мешает окно входа, остановись и попроси пользователя.`
          };
        }
        if (agentProEscRegistered) {
          const parts = combo.split("+").map((p) => p.trim()).filter(Boolean);
          updateAgentProHud({ text: `⌘ Нажимаю ${combo}`, keys: parts.length ? parts : [combo], keyKind: "combo" });
        }
        // Если сам агент нажимает Esc (например, чтобы закрыть попап браузера), на миг снимаем глобальный Esc-перехват, чтобы агент не остановил сам себя!
        const sendsEsc = /(^|\+)\s*esc(ape)?\s*(\+|$)/i.test(combo);
        const restoreEsc = Boolean(sendsEsc && agentProEscRegistered);
        if (restoreEsc) {
          setAgentProGlobalEsc(false);
        }
        let r;
        try {
          r = await runWinGuiAgent(["hotkey", combo]);
        } finally {
          if (restoreEsc && !agentProGlobalAbort) {
            await new Promise((res) => setTimeout(res, 70));
            setAgentProGlobalEsc(true);
          }
        }
        if (!r || !r.ok) return { ok: false, type, error: (r && r.error) || `Не удалось нажать ${combo}` };
        return { ok: true, type, combo, summaryText: `Нажата комбинация: ${combo}` };
      }

      if (type === "edit_file") {
        const fullPath = resolvePath(action.path);
        if (isProtectedSystemPath(fullPath)) {
          return { ok: false, type, error: `Запрещено изменять системный файл: ${fullPath}` };
        }
        if (!fs.existsSync(fullPath)) {
          return { ok: false, type, path: fullPath, error: `Файл не найден: ${fullPath}`, hint: "Проверь путь через list_dir или find_files." };
        }
        const rawEdits = Array.isArray(action.edits) && action.edits.length > 0
          ? action.edits
          : [{ target: action.target, replacement: action.replacement }];

        for (let vi = 0; vi < rawEdits.length; vi++) {
          const it = rawEdits[vi];
          if (!it || typeof it !== "object" || typeof it.target !== "string" || !it.target.length) {
            return { ok: false, type, path: fullPath, error: `Пустой или неверный target в правке #${vi + 1}.` };
          }
          if (typeof it.replacement !== "string") {
            return {
              ok: false,
              type,
              path: fullPath,
              error: `Не передано поле replacement (правка #${vi + 1}).`,
              hint: "Передай replacement строкой (для удаления фрагмента передай пустую строку \"\")."
            };
          }
        }

        const prevBuf = fs.readFileSync(fullPath);
        const decoded = decodeTextBuffer(prevBuf, 8192);
        if (!decoded.ok) {
          return {
            ok: false,
            type,
            path: fullPath,
            error: `Файл ${path.basename(fullPath)} является бинарным (${formatBytesHuman(prevBuf.length)}) и не поддерживает текстовую правку edit_file.`,
            hint: "Для пересоздания Office-документов (.docx/.xlsx/.pptx/.rtf) используй write_file."
          };
        }
        const prevContent = decoded.text;
        const hadCrlf = prevContent.includes("\r\n");
        const normPrev = prevContent.replace(/\r\n/g, "\n");

        // Атомарная проверка уникальности и позиций всех правок до изменения файла
        const located = [];
        for (let ei = 0; ei < rawEdits.length; ei++) {
          const item = rawEdits[ei] || {};
          const normTarget = String(item.target || "").replace(/\r\n/g, "\n");
          const normRepl = String(item.replacement ?? "").replace(/\r\n/g, "\n");
          if (!normTarget) {
            return { ok: false, type, path: fullPath, error: `Пустой target в правке #${ei + 1}.` };
          }
          const matchOffsets = [];
          let searchFrom = 0;
          while (searchFrom <= normPrev.length) {
            const idx = normPrev.indexOf(normTarget, searchFrom);
            if (idx === -1) break;
            matchOffsets.push(idx);
            searchFrom = idx + Math.max(1, normTarget.length);
          }
          if (matchOffsets.length === 0) {
            return {
              ok: false,
              type,
              path: fullPath,
              error: `Фрагмент target (правка #${ei + 1}) не найден в ${path.basename(fullPath)}.`,
              hint: "Прочитай актуальный файл через read_file (с номерами строк) и передай точный фрагмент target."
            };
          }
          if (matchOffsets.length > 1) {
            const matchLines = matchOffsets.slice(0, 10).map((off) => normPrev.slice(0, off).split("\n").length);
            return {
              ok: false,
              type,
              path: fullPath,
              matchLines,
              error: `Неоднозначная правка #${ei + 1}: найдено ${matchOffsets.length} совпадений target на строках ${matchLines.join(", ")}.`,
              hint: "Добавь 2–3 соседние строки контекста вокруг target, чтобы совпадение стало единственным."
            };
          }
          located.push({
            start: matchOffsets[0],
            end: matchOffsets[0] + normTarget.length,
            replacement: normRepl
          });
        }

        // Проверка перекрывающихся диапазонов при пакетной правке edits[]
        located.sort((a, b) => a.start - b.start);
        for (let k = 1; k < located.length; k++) {
          if (located[k].start < located[k - 1].end) {
            return {
              ok: false,
              type,
              path: fullPath,
              error: "Правки в массиве edits[] перекрываются друг с другом.",
              hint: "Объедини соседние правки в один элемент target/replacement."
            };
          }
        }

        // Применяем от конца файла к началу, чтобы не сдвигать индексы
        let nextContent = normPrev;
        for (let k = located.length - 1; k >= 0; k--) {
          const seg = located[k];
          nextContent = nextContent.slice(0, seg.start) + seg.replacement + nextContent.slice(seg.end);
        }
        if (hadCrlf) nextContent = nextContent.replace(/\n/g, "\r\n");
        const outBuf = encodeTextBufferWithMeta(nextContent, decoded, fullPath);
        fs.writeFileSync(fullPath, outBuf);
        const diffPreview = buildCompactEditDiff(located, normPrev);
        const undoId = `pcu_${++pcUndoSeq}_${Date.now()}`;
        pcAgentUndoMap.set(undoId, { kind: "write", path: fullPath, existed: true, prevBuf });
        return {
          ok: true,
          type,
          path: fullPath,
          name: path.basename(fullPath),
          editsApplied: located.length,
          undoId,
          diffLines: diffPreview.diffLines,
          diffStats: diffPreview.diffStats,
          summaryText: `Файл ${path.basename(fullPath)} успешно обновлён (применено правок: ${located.length}).`
        };
      }

      if (type === "check_runtime") {
        const target = String(action.target || "all").trim().toLowerCase();
        const lines = [];
        const runQuick = (exe, args, timeoutMs = 4000) =>
          new Promise((resolve) => {
            execFile(exe, args, { windowsHide: true, timeout: timeoutMs }, (err, stdout, stderr) => {
              if (err) resolve({ ok: false, out: String(stderr || err.message || "").trim() });
              else resolve({ ok: true, out: String(stdout || stderr || "").trim() });
            });
          });

        let pyExe = "";
        if (target === "all" || target === "python" || (target !== "node" && target !== "git")) {
          for (const cand of ["python", "py"]) {
            const r = await runQuick(cand, ["--version"]);
            if (r.ok && /python\s+\d/i.test(r.out)) {
              pyExe = cand;
              lines.push(`Python (${cand}): ${r.out}`);
              break;
            }
          }
          if (!pyExe) lines.push("Python: не установлен");
        }
        if (target === "all" || target === "node") {
          const r = await runQuick("node", ["--version"]);
          lines.push(r.ok ? `Node.js: ${r.out}` : "Node.js: не установлен");
        }
        if (pyExe && target && !["all", "python", "node", "git"].includes(target) && /^[a-z0-9_.-]{1,40}$/i.test(target)) {
          const pkg = target.replace(/[^a-z0-9_]/gi, "");
          const r = await runQuick(pyExe, ["-c", `import ${pkg}; print(getattr(${pkg}, '__version__', 'installed'))`]);
          lines.push(r.ok ? `Python-пакет ${pkg}: установлен (${r.out || "OK"})` : `Python-пакет ${pkg}: НЕ установлен`);
        }
        return {
          ok: true,
          type,
          summaryText: `Проверка окружения на ПК:\n${lines.join("\n")}`
        };
      }

      if (type === "verify_code") {
        const fullPath = resolvePath(action.path);
        if (!fs.existsSync(fullPath)) {
          return { ok: false, type, path: fullPath, error: `Файл для проверки не найден: ${fullPath}`, summaryText: `Ошибка verify_code: файл не найден (${fullPath})` };
        }
        const ext = path.extname(fullPath).toLowerCase();
        const name = path.basename(fullPath);

        if (ext === ".html" || ext === ".htm") {
          const report = await verifyHtmlFileInSandbox(fullPath);
          return {
            ok: report.ok,
            type,
            path: fullPath,
            name,
            errors: report.errors,
            warnings: report.warnings,
            canvasInfo: report.canvasInfo,
            canvasChangedPct: report.canvasChangedPct,
            previewDataUrl: report.previewDataUrl || "",
            summaryText: report.summaryText,
            error: report.ok ? "" : (report.errors[0] || "Найдены ошибки при проверке HTML")
          };
        }

        if (ext === ".js" || ext === ".mjs" || ext === ".cjs") {
          const rawBuf = fs.readFileSync(fullPath);
          const dec = decodeTextBuffer(rawBuf, 8192);
          const code = dec.ok ? dec.text : rawBuf.toString("utf8");
          try {
            const vm = require("vm");
            new vm.Script(code, { filename: name });
            return {
              ok: true,
              type,
              path: fullPath,
              name,
              summaryText: `✅ Синтаксис JS (${name}) проверен через V8: 0 ошибок.`
            };
          } catch (synErr) {
            const msg = String((synErr && synErr.message) || synErr);
            if (/Cannot use import statement outside a module|Unexpected token ['"]?export['"]?/i.test(msg)) {
              const nodeChk = await new Promise((resolve) => {
                execFile(
                  process.execPath,
                  ["--check", fullPath],
                  { windowsHide: true, timeout: 8000, env: { ...process.env, ELECTRON_RUN_AS_NODE: "1" } },
                  (err, stdout, stderr) => {
                    resolve({ ok: !err, out: String(stderr || stdout || (err && err.message) || "").trim() });
                  }
                );
              });
              if (nodeChk.ok) {
                return {
                  ok: true,
                  type,
                  path: fullPath,
                  name,
                  summaryText: `✅ Синтаксис ES-модуля JS (${name}) проверен через Node --check: 0 ошибок.`
                };
              }
              return {
                ok: false,
                type,
                path: fullPath,
                name,
                error: nodeChk.out || msg,
                summaryText: `❌ Синтаксическая ошибка в ES-модуле ${name}:\n${nodeChk.out || msg}\nИсправь через edit_file и проверь снова через verify_code.`
              };
            }
            return {
              ok: false,
              type,
              path: fullPath,
              name,
              error: msg,
              summaryText: `❌ Синтаксическая ошибка в ${name}:\n${msg}\nИсправь через edit_file и проверь снова через verify_code.`
            };
          }
        }

        if (ext === ".json") {
          try {
            const rawBuf = fs.readFileSync(fullPath);
            const dec = decodeTextBuffer(rawBuf, 8192);
            if (!dec.ok) throw new Error("Файл является бинарным, а не JSON.");
            const cleanJson = dec.text.replace(/^\uFEFF/, "");
            JSON.parse(cleanJson);
            return { ok: true, type, path: fullPath, name, summaryText: `✅ JSON (${name}) валиден.` };
          } catch (jErr) {
            const msg = String((jErr && jErr.message) || jErr);
            return { ok: false, type, path: fullPath, name, error: msg, summaryText: `❌ Невалидный JSON в ${name}: ${msg}` };
          }
        }

        if (ext === ".py") {
          const pyDir = path.dirname(fullPath);
          const runQuick = (exe, args, opts = {}) =>
            new Promise((resolve) => {
              execFile(exe, args, { windowsHide: true, timeout: 8000, cwd: pyDir, ...opts }, (err, stdout, stderr) => {
                resolve({ ok: !err, stdout: String(stdout || "").trim(), stderr: String(stderr || "").trim(), err });
              });
            });
          let pyExe = "";
          for (const cand of ["python", "py"]) {
            const v = await runQuick(cand, ["--version"]);
            if (v.ok && /python\s+\d/i.test(v.stdout || v.stderr)) {
              pyExe = cand;
              break;
            }
          }
          if (!pyExe) {
            return {
              ok: false,
              type,
              path: fullPath,
              name,
              error: "Python не установлен на этом ПК.",
              summaryText: `⚠️ Python не найден на ПК — невозможно проверить ${name}. Предложи пользователю либо HTML5-версию (работает без Python), либо установку Python через winget.`
            };
          }
          const comp = await runQuick(pyExe, ["-m", "py_compile", fullPath]);
          if (!comp.ok) {
            const errOut = comp.stderr || comp.stdout || "SyntaxError";
            return {
              ok: false,
              type,
              path: fullPath,
              name,
              error: errOut,
              summaryText: `❌ Ошибка синтаксиса Python в ${name}:\n${errOut}\nИсправь через edit_file и проверь снова.`
            };
          }
          // Проверяем импортируемые модули с учётом папки самого файла в sys.path (локальные модули рядом с файлом!)
          const rawBuf = fs.readFileSync(fullPath);
          const dec = decodeTextBuffer(rawBuf, 8192);
          const src = dec.ok ? dec.text : rawBuf.toString("utf8");
          const mods = new Set();
          for (const m of src.matchAll(/^\s*(?:import|from)\s+([a-zA-Z0-9_]+)/gm)) {
            mods.add(m[1]);
          }
          const missing = [];
          for (const mod of Array.from(mods).slice(0, 12)) {
            const chk = await runQuick(pyExe, [
              "-c",
              `import importlib.util, sys; sys.path.insert(0, ${JSON.stringify(pyDir)}); sys.exit(0 if importlib.util.find_spec(${JSON.stringify(mod)}) else 1)`
            ]);
            if (!chk.ok) missing.push(mod);
          }
          if (missing.length) {
            return {
              ok: false,
              type,
              path: fullPath,
              name,
              error: `Отсутствуют пакеты: ${missing.join(", ")}`,
              summaryText: `⚠️ Синтаксис ${name} корректен, но на ПК не установлены Python-модули: ${missing.join(", ")}. Предложи установить их (pip install ${missing.join(" ")}) или сделай самодостаточную версию без сторонних библиотек / HTML5.`
            };
          }
          return {
            ok: true,
            type,
            path: fullPath,
            name,
            summaryText: `✅ Python-файл ${name} прошёл проверку: синтаксис OK (py_compile), все импортируемые модули доступны.`
          };
        }

        if (ext === ".ps1" || ext === ".psm1" || ext === ".psd1") {
          const escPsPath = fullPath.replace(/'/g, "''");
          const astCmd = `[Console]::OutputEncoding=[System.Text.Encoding]::UTF8; $errs=$null; [void][System.Management.Automation.Language.Parser]::ParseFile('${escPsPath}', [ref]$null, [ref]$errs); if ($errs -and $errs.Count -gt 0) { $errs | ForEach-Object { Write-Output ($_.Extent.StartLineNumber.ToString() + ':' + $_.Extent.StartColumnNumber.ToString() + ' ' + $_.Message) }; exit 1 }`;
          const psChk = await new Promise((resolve) => {
            execFile("powershell.exe", ["-NoProfile", "-ExecutionPolicy", "Bypass", "-Command", astCmd], { windowsHide: true, timeout: 10000 }, (err, stdout, stderr) => {
              resolve({ ok: !err, out: String(stdout || stderr || (err && err.message) || "").trim() });
            });
          });
          if (!psChk.ok) {
            return {
              ok: false,
              type,
              path: fullPath,
              name,
              error: psChk.out || "Ошибка синтаксиса PowerShell",
              summaryText: `❌ Синтаксическая ошибка PowerShell в ${name}:\n${psChk.out}\nИсправь через edit_file и проверь снова через verify_code.`
            };
          }
          return {
            ok: true,
            type,
            path: fullPath,
            name,
            summaryText: `✅ Синтаксис PowerShell (${name}) проверен через AST Parser: 0 ошибок.`
          };
        }

        return {
          ok: true,
          type,
          path: fullPath,
          name,
          summaryText: `Файл ${name} существует (${formatBytesHuman(fs.statSync(fullPath).size)}).`
        };
      }

      if (type === "show_in_folder") {
        const fullPath = resolvePath(action.path);
        if (!fs.existsSync(fullPath)) {
          return { ok: false, path: fullPath, error: `Файл не найден: ${fullPath}` };
        }
        shell.showItemInFolder(fullPath);
        return { ok: true, type, path: fullPath, name: path.basename(fullPath) };
      }

      if (type === "delete_to_trash") {
        const fullPath = resolvePath(action.path);
        if (isProtectedSystemPath(fullPath)) {
          return { ok: false, type, path: fullPath, error: `Запрещено удалять системный путь: ${fullPath}` };
        }
        if (isProtectedUserRootPath(fullPath)) {
          return { ok: false, type, path: fullPath, error: `Запрещено удалять корневую папку пользователя целиком: ${fullPath} (можно удалять только конкретные файлы или подпапки внутри неё).` };
        }
        const isTurbo = Boolean(getAppConfig() && getAppConfig().agentPermissionMode === "turbo");
        if (action.confirmed !== true && !isTurbo) {
          return { ok: false, needsConfirm: true, error: "Требуется подтверждение пользователя." };
        }
        if (!fs.existsSync(fullPath)) {
          return { ok: false, path: fullPath, error: `Файл не найден: ${fullPath}` };
        }
        await shell.trashItem(fullPath);
        return { ok: true, type, path: fullPath, name: path.basename(fullPath) };
      }

  function isDangerousDestructiveCommand(cmd) {
    const s = String(cmd || "");
    if (!s.trim()) return "";
    if (/\b(?:format(?:\.com)?\s+[a-z]:|diskpart\b|cipher\s+\/w:|bcdedit\s+\/delete)/i.test(s)) {
      return "Опасная системная команда форматирования/очистки диска запрещена.";
    }
    const hasDeleteOp = /(?:\bRemove-Item\b|\bri\s+|\brm\s+|\bdel\s+|\berase\s+|\brd\s+|\brmdir\s+|\bClear-Content\b|DeleteDirectory|DeleteFile|::Delete\s*\(|trashItem|MoveHere\s*\()/i.test(s);
    if (!hasDeleteOp) return "";

    const low = s.toLowerCase();
    if (/(?:^|[\s"'=([\\])(?:[a-z]:\\windows\b|[a-z]:\\program\s*files(?:\s*\(x86\))?\b|[a-z]:\\recovery\b|[a-z]:\\\$recycle\.bin\b|[a-z]:\\(?:["'\s*]|$))/i.test(low)) {
      return "Запрещено удалять системные файлы или корень диска через run_command даже в режиме Турбо.";
    }
    const userRootRe = /(?:(?:\$env:userprofile|%userprofile%|c:\\users\\[^\\/\s"']+|~|\\users\\[^\\/\s"']+)(?:[\\/]+(?:desktop|documents|downloads|pictures|music|videos|appdata|localappdata))?|\b(?:desktop|documents|downloads|pictures|music|videos|appdata)\b|getfolderpath\(\s*['"](?:desktop|mydocuments|mypictures|mymusic|myvideos)['"]\s*\))/i;
    if (userRootRe.test(s)) {
      const isBulkOrRoot =
        /(?:get-childitem|\bgci\b|\bdir\b|\bls\b|\bforeach\b|foreach-object|\|\s*(?:remove-item|ri|rm|del|%)|-recurse|\/s\b|\*["'\s;)]|(?:desktop|documents|downloads|pictures|music|videos|appdata|userprofile)["'\s;)]|getfolderpath\()/i.test(s);
      if (isBulkOrRoot) {
        return "Запрещено удалять или массово очищать корневые папки пользователя (Desktop, Documents, Downloads, Профиль и т.д.) через run_command даже в режиме Турбо.";
      }
    }
    return "";
  }

      if (type === "run_command") {
        const isTurbo = Boolean(getAppConfig() && getAppConfig().agentPermissionMode === "turbo");
        if (action.confirmed !== true && !isTurbo) {
          return { ok: false, needsConfirm: true, error: "Требуется подтверждение пользователя." };
        }
        const cmd = String(action.command || "").trim();
        if (!cmd) return { ok: false, type, error: "Пустая команда." };
        const dangerErr = isDangerousDestructiveCommand(cmd);
        if (dangerErr) {
          return {
            ok: false,
            type,
            command: cmd,
            error: dangerErr,
            hint: "Удаляй только конкретные файлы через delete_to_trash; массовая очистка Desktop/Documents/Downloads/Профиля и системных папок запрещена."
          };
        }

        // Явный выбор оболочки: powershell (по умолчанию) или cmd — без скрытого переключения по регулярке!
        const shellKind = String(action.shell || "powershell").trim().toLowerCase() === "cmd" ? "cmd" : "powershell";
        const useCmd = shellKind === "cmd";

        const explicitCwd = String(action.cwd || "").trim();
        const cwd = explicitCwd ? resolvePath(explicitCwd) : resolvePath("");
        if (explicitCwd && (!fs.existsSync(cwd) || !fs.statSync(cwd).isDirectory())) {
          return {
            ok: false,
            type,
            shell: shellKind,
            cwd,
            command: cmd,
            exit_code: -1,
            stdout: "",
            stderr: "",
            error: `Рабочая папка cwd не найдена: ${cwd}`
          };
        }
        const safeCwd = (fs.existsSync(cwd) && fs.statSync(cwd).isDirectory()) ? cwd : os.homedir();

        const shellExe = useCmd ? "cmd.exe" : "powershell.exe";
        const shellArgs = useCmd
          ? ["/d", "/s", "/c", `"chcp 65001>nul & ${cmd}"`]
          : [
              "-NoProfile",
              "-ExecutionPolicy",
              "Bypass",
              "-Command",
              `[Console]::OutputEncoding=[System.Text.Encoding]::UTF8; $OutputEncoding=[System.Text.Encoding]::UTF8; ${cmd}`
            ];

        // Фоновый запуск долгих задач без блокировки и polling-цикла
        if (action.background === true) {
          try {
            const bgArgs = useCmd
              ? ["/k", `chcp 65001>nul & ${cmd}`]
              : ["-NoProfile", "-ExecutionPolicy", "Bypass", "-NoExit", "-Command", cmd];
            const bgChild = spawn(shellExe, bgArgs, {
              cwd: safeCwd,
              detached: true,
              stdio: "ignore",
              windowsHide: false
            });
            bgChild.on("error", () => {});
            bgChild.unref();
            return {
              ok: true,
              type,
              shell: shellKind,
              cwd: safeCwd,
              command: cmd,
              background: true,
              pid: bgChild.pid || 0,
              exit_code: 0,
              stdout: "",
              stderr: "",
              summaryText: `Запущено в фоне в отдельном окне ${shellKind} (PID ${bgChild.pid || "?"}).`
            };
          } catch (bgErr) {
            return {
              ok: false,
              type,
              shell: shellKind,
              cwd: safeCwd,
              command: cmd,
              exit_code: -1,
              stdout: "",
              stderr: String((bgErr && bgErr.message) || ""),
              error: (bgErr && bgErr.message) || "Не удалось запустить фоновый процесс"
            };
          }
        }

        const rawTimeout = action.timeout_sec !== undefined ? Number(action.timeout_sec) : Number(action.timeout);
        const cmdTimeoutMs = (isFinite(rawTimeout) && rawTimeout > 0)
          ? Math.max(2000, Math.min(120000, rawTimeout > 500 ? rawTimeout : rawTimeout * 1000))
          : 45000;

        const killProcessTree = (ch) => {
          if (ch && ch.pid && process.platform === "win32") {
            try {
              execFile("taskkill", ["/PID", String(ch.pid), "/T", "/F"], { windowsHide: true, timeout: 5000 }, () => {});
            } catch (_) {}
          }
          try { if (ch) ch.kill(); } catch (_) {}
        };

        return await new Promise((resolve) => {
          const outBuf = createHeadTailBuffer(4096, 16384);
          const errBuf = createHeadTailBuffer(2048, 8192);
          const outDec = createWinConsoleDecoder();
          const errDec = createWinConsoleDecoder();
          let settled = false;
          let lastLiveEmit = 0;
          const child = spawn(shellExe, shellArgs, {
            cwd: safeCwd,
            windowsHide: true,
            windowsVerbatimArguments: useCmd
          });

          const emitLiveLine = (chunk) => {
            const lines = String(chunk || "").split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
            if (!lines.length) return;
            const lastLine = lines[lines.length - 1].slice(0, 120);
            const now = Date.now();
            if (now - lastLiveEmit < 250) return;
            lastLiveEmit = now;
            if (getAgentWin() && !getAgentWin().isDestroyed()) {
              try { getAgentWin().webContents.send("pc-cmd-live", { line: lastLine }); } catch (_) {}
            }
            if (agentProEscRegistered) {
              updateAgentProHud({ state: "running", text: `📺 ${lastLine.slice(0, 44)}` });
            }
          };

          if (child.stdout) {
            child.stdout.on("data", (d) => {
              const s = outDec.write(d);
              if (s) {
                outBuf.append(s);
                emitLiveLine(s);
              }
            });
          }
          if (child.stderr) {
            child.stderr.on("data", (d) => {
              const s = errDec.write(d);
              if (s) {
                errBuf.append(s);
                emitLiveLine(s);
              }
            });
          }

          const finish = (ok, exitCode, errMsg = "") => {
            if (settled) return;
            settled = true;
            clearTimeout(tm);
            clearInterval(abortPoll);
            const tailOut = outDec.end();
            if (tailOut) outBuf.append(tailOut);
            const tailErr = errDec.end();
            if (tailErr) errBuf.append(tailErr);
            const cleanOut = outBuf.toString(6000);
            const cleanErr = errBuf.toString(3000);
            const psChainHint = (!ok && !useCmd && /(?:The token ['"]?(?:&&|\|\|)['"]?|Лексема\s+["']?(?:&&|\|\|)["']?)/i.test(cleanErr + "\n" + cleanOut))
              ? "Windows PowerShell 5.1 не поддерживает && и ||. Используй ';' для разделения команд или вызови run_command с shell='cmd'."
              : "";
            resolve({
              ok,
              type,
              shell: shellKind,
              cwd: safeCwd,
              command: cmd,
              exit_code: typeof exitCode === "number" ? exitCode : (ok ? 0 : -1),
              stdout: cleanOut,
              stderr: cleanErr,
              ...(psChainHint ? { hint: psChainHint } : {}),
              error: ok ? "" : (errMsg || cleanErr.slice(0, 1200) || "Ошибка команды")
            });
          };

          const tm = setTimeout(() => {
            killProcessTree(child);
            finish(false, -1, `Таймаут команды (${Math.round(cmdTimeoutMs / 1000)}с). Если задача долгая, запусти с background=true.`);
          }, cmdTimeoutMs);

          const abortPoll = setInterval(() => {
            if (agentProGlobalAbort) {
              killProcessTree(child);
              finish(false, -1, "Остановлено пользователем (Esc).");
            }
          }, 180);

          child.on("error", (err) => finish(false, -1, (err && err.message) || "Не удалось запустить команду"));
          child.on("close", (code) => finish(code === 0, typeof code === "number" ? code : -1, code === 0 ? "" : `Команда завершилась с кодом ${code}`));
        });
      }

      if (type === "web_search") {
        const q = String(action.query || action.q || "").trim();
        if (!q) return { ok: false, error: "Пустой поисковый запрос." };
        const headers = {
          "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
          "Accept-Language": "ru-RU,ru;q=0.9,en-US;q=0.8,en;q=0.7"
        };
        const decodeHtml = (s) =>
          String(s || "")
            .replace(/<[^>]+>/g, " ")
            .replace(/&amp;/g, "&")
            .replace(/&quot;/g, '"')
            .replace(/&#x27;|&#39;|&apos;/g, "'")
            .replace(/&lt;/g, "<")
            .replace(/&gt;/g, ">")
            .replace(/&nbsp;/g, " ")
            .replace(/\s+/g, " ")
            .trim();

        let results = [];
        // 1. DuckDuckGo HTML (без VPN и без API-ключа)
        try {
          const resp = await fetch(`https://html.duckduckgo.com/html/?q=${encodeURIComponent(q)}`, {
            headers,
            signal: AbortSignal.timeout(10000)
          });
          if (resp.ok) {
            const html = await resp.text();
            const parts = html.split(/class="result\s+results_links/i).slice(1);
            for (const chunk of parts) {
              if (results.length >= 6) break;
              const aM = chunk.match(/<a[^>]+class="result__a"[^>]+href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/i);
              if (!aM) continue;
              let url = aM[1] || "";
              const ud = url.match(/uddg=([^&]+)/);
              if (ud) {
                try { url = decodeURIComponent(ud[1]); } catch (_) {}
              }
              if (!/^https?:\/\//i.test(url)) continue;
              const snM = chunk.match(/class="result__snippet"[^>]*>([\s\S]*?)<\/(?:a|div|span)>/i);
              results.push({
                title: decodeHtml(aM[2]),
                url,
                snippet: decodeHtml(snM ? snM[1] : "").slice(0, 260)
              });
            }
          }
        } catch (_) {}

        // 2. Резерв: Bing HTML (cc=RU&setlang=ru-RU — чистая выдача без мусора Bing RSS!)
        if (!results.length) {
          try {
            const resp = await fetch(`https://www.bing.com/search?q=${encodeURIComponent(q)}&cc=RU&setlang=ru-RU`, {
              headers,
              signal: AbortSignal.timeout(10000)
            });
            if (resp.ok) {
              const html = await resp.text();
              const parts = html.split(/<li\s+class="b_algo"/i).slice(1);
              for (const ch of parts) {
                if (results.length >= 6) break;
                const h2 = ch.match(/<h2[^>]*>([\s\S]*?)<\/h2>/i);
                if (!h2) continue;
                const aM = h2[1].match(/<a[^>]+href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/i);
                if (!aM) continue;
                let url = String(aM[1] || "").replace(/&amp;/g, "&");
                const uM = url.match(/[?&]u=a1([A-Za-z0-9_-]+)/);
                if (uM) {
                  try {
                    const b64 = uM[1].replace(/-/g, "+").replace(/_/g, "/");
                    const dec = Buffer.from(b64, "base64").toString("utf8");
                    if (/^https?:\/\//i.test(dec)) url = dec;
                  } catch (_) {}
                }
                if (!/^https?:\/\//i.test(url)) continue;
                const snM = ch.match(/<div\s+class="b_caption"[^>]*>([\s\S]*?)<\/div>/i) || ch.match(/<p[^>]*>([\s\S]*?)<\/p>/i);
                results.push({
                  title: decodeHtml(aM[2]),
                  url,
                  snippet: decodeHtml(snM ? snM[1] : "").slice(0, 260)
                });
              }
            }
          } catch (_) {}
        }

        if (!results.length) {
          return { ok: false, type, query: q, error: "Не удалось получить результаты поиска (проверьте интернет)." };
        }

        const summaryText = `Результаты поиска «${q}» (${results.length}):\n` +
          results.map((r, i) => `${i + 1}. ${r.title}\n   URL: ${r.url}${r.snippet ? `\n   ${r.snippet}` : ""}`).join("\n");
        return {
          ok: true,
          type,
          query: q,
          count: results.length,
          results,
          stdout: results.slice(0, 4).map((r, i) => `${i + 1}. ${r.title} — ${r.url}`).join("\n"),
          summaryText
        };
      }

      if (type === "fetch_url") {
        const rawUrl = String(action.url || "").trim();
        let parsedUrl;
        try { parsedUrl = new URL(rawUrl); } catch (_) {
          return { ok: false, error: "Некорректный URL." };
        }
        if (!/^https?:$/i.test(parsedUrl.protocol)) {
          return { ok: false, error: "Разрешены только http/https ссылки." };
        }
        const hostLow = parsedUrl.hostname.toLowerCase();
        if (hostLow === "localhost" || /^(127\.|10\.|192\.168\.|169\.254\.|0\.)/.test(hostLow)) {
          return { ok: false, error: "Доступ к локальным адресам запрещён." };
        }

        const resp = await fetch(parsedUrl.toString(), {
          headers: {
            "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
            "Accept-Language": "ru-RU,ru;q=0.9,en;q=0.8"
          },
          redirect: "follow",
          signal: AbortSignal.timeout(12000)
        });
        if (!resp.ok) {
          return { ok: false, url: rawUrl, error: `Сайт вернул HTTP ${resp.status}` };
        }
        const ctype = String(resp.headers.get("content-type") || "").toLowerCase();
        if (/octet-stream|zip|exe|msi|pdf|image\/|video\/|audio\//i.test(ctype)) {
          return { ok: false, url: rawUrl, error: `Это бинарный файл (${ctype}). Используйте download_file, чтобы скачать его.` };
        }
        const rawBuf = Buffer.from(await resp.arrayBuffer()).subarray(0, 320000);
        const headerCsM = ctype.match(/charset\s*=\s*["']?([a-z0-9_-]+)/i);
        const headAscii = rawBuf.subarray(0, 2048).toString("latin1");
        const metaCsM = headAscii.match(/<meta[^>]+charset\s*=\s*["']?\s*([a-z0-9_-]+)/i);
        const detectedCs = String((headerCsM && headerCsM[1]) || (metaCsM && metaCsM[1]) || "").toLowerCase();
        let rawText = "";
        if (/^(?:windows-?1251|cp1251|win-?1251)$/i.test(detectedCs)) {
          rawText = new TextDecoder("windows-1251").decode(rawBuf).slice(0, 260000);
        } else {
          try {
            rawText = new TextDecoder("utf-8", { fatal: true }).decode(rawBuf).slice(0, 260000);
          } catch (_) {
            rawText = new TextDecoder("windows-1251").decode(rawBuf).slice(0, 260000);
          }
        }
        const isPlainOrJson = /(?:application\/json|\+json|text\/plain)/i.test(ctype) && !ctype.includes("html");
        const dlLinks = [];
        const baseHref = resp.url || parsedUrl.toString();
        if (!isPlainOrJson && (ctype.includes("html") || /<html|<body/i.test(rawText.slice(0, 500)))) {
          for (const lm of rawText.matchAll(/href=["']([^"'#\s]+)["']/gi)) {
            if (dlLinks.length >= 12) break;
            const rawHref = String(lm[1] || "").trim();
            if (!rawHref || /^(?:javascript:|mailto:|tel:|data:)/i.test(rawHref)) continue;
            if (!/(?:\.exe|\.msi|\.zip|\.7z|\.tar\.gz|\.dmg|\/releases\/download\/|\/releases\/tag\/|\/downloads?\/[^"']+\.(?:zip|exe|msi|7z))/i.test(rawHref)) continue;
            try {
              const absUrl = new URL(rawHref, baseHref).toString();
              if (/^https?:$/i.test(new URL(absUrl).protocol) && !dlLinks.includes(absUrl)) {
                dlLinks.push(absUrl);
              }
            } catch (_) {}
          }
        }
        // Вырезаем навигацию, боковые меню, шапки и подвалы ДО обрезки текста,
        // чтобы документация (например esphome.io) отдавала суть и примеры кода с первого запроса!
        const stripChrome = (htmlStr) =>
          String(htmlStr || "")
            .replace(/<script[\s\S]*?<\/script>/gi, " ")
            .replace(/<script\b[\s\S]*$/i, " ")
            .replace(/<style[\s\S]*?<\/style>/gi, " ")
            .replace(/<style\b[\s\S]*$/i, " ")
            .replace(/<svg[\s\S]*?<\/svg>/gi, " ")
            .replace(/<noscript[\s\S]*?<\/noscript>/gi, " ")
            .replace(/<nav\b[\s\S]*?<\/nav>/gi, " ")
            .replace(/<aside\b[\s\S]*?<\/aside>/gi, " ")
            .replace(/<header\b[\s\S]*?<\/header>/gi, " ")
            .replace(/<footer\b[\s\S]*?<\/footer>/gi, " ");
        const htmlToPlain = (htmlStr) =>
          stripChrome(htmlStr)
            .replace(/<[^>]+>/g, " ")
            .replace(/&amp;/g, "&")
            .replace(/&quot;/g, '"')
            .replace(/&#x27;|&#39;|&apos;/g, "'")
            .replace(/&lt;/g, "<")
            .replace(/&gt;/g, ">")
            .replace(/&nbsp;/g, " ")
            .replace(/\s+/g, " ")
            .trim();

        const isHtmlDoc = !isPlainOrJson && (ctype.includes("html") || /<!doctype\s+html|<html\b|<body\b|<script\b|<div\b/i.test(rawText.slice(0, 1200)));
        let cleanText = "";
        if (isPlainOrJson) {
          cleanText = rawText.trim();
        } else {
          if (isHtmlDoc) {
            const mainM = rawText.match(/<main\b[^>]*>([\s\S]*?)<\/main>/i) || rawText.match(/<article\b[^>]*>([\s\S]*?)<\/article>/i);
            if (mainM) {
              const mainClean = htmlToPlain(mainM[1]);
              if (mainClean.length >= 350) cleanText = mainClean;
            }
          }
          if (!cleanText) cleanText = htmlToPlain(rawText);
        }
        if ((isHtmlDoc || cleanText.length === 0) && cleanText.length < 80 && dlLinks.length === 0) {
          return {
            ok: false,
            type,
            url: resp.url || rawUrl,
            error: "Страница пуста (требуется JS/браузер). Открой её через open_url или используй web_search."
          };
        }
        const maxLen = 11000;
        const truncated = cleanText.length > maxLen;
        const content = cleanText.slice(0, maxLen);
        const linksNote = dlLinks.length ? `\n\nСсылки на скачивание со страницы:\n${dlLinks.join("\n")}` : "";
        return {
          ok: true,
          type,
          url: resp.url || rawUrl,
          sizeText: formatBytesHuman(Buffer.byteLength(content, "utf8")),
          truncated,
          content,
          summaryText: `Страница ${resp.url || rawUrl}${truncated ? " (сокращено)" : ""}:\n${content}${linksNote}`
        };
      }

      if (type === "search_program") {
        const q = String(action.query || action.name || "").trim();
        if (!q) return { ok: false, error: "Укажите название программы." };
        const stripAnsi = (s) => String(s || "").replace(/\x1B\[[0-9;?]*[A-Za-z]/g, "").replace(/\x1B\][^\x07]*\x07/g, "");
        return await new Promise((resolve) => {
          execFile(
            "winget",
            ["search", q, "--accept-source-agreements", "--disable-interactivity"],
            { windowsHide: true, timeout: 25000, maxBuffer: 512 * 1024 },
            (err, stdout, stderr) => {
              if (err && err.code === "ENOENT") {
                resolve({
                  ok: false,
                  type,
                  query: q,
                  error: "Менеджер пакетов winget не найден на этом ПК.",
                  hint: "Используй web_search + download_file с официального сайта программы или установи App Installer из Microsoft Store."
                });
                return;
              }
              const raw = stripAnsi(stdout).replace(/\r/g, "\n");
              const lines = raw
                .split("\n")
                .map((l) => l.trim())
                .filter((l) => l && !/^[-\\|/\s]+$/.test(l) && !/^\d+%/.test(l));
              const cleaned = lines.slice(0, 14).join("\n").slice(0, 2600);
              if (!cleaned) {
                resolve({ ok: false, type, query: q, error: stripAnsi(stderr) || (err && err.message) || "Ничего не найдено в winget" });
                return;
              }
              resolve({
                ok: true,
                type,
                query: q,
                stdout: cleaned.slice(0, 1200),
                summaryText: `Результаты winget search "${q}":\n${cleaned}`
              });
            }
          );
        });
      }

      if (type === "install_program") {
        const isTurbo = Boolean(getAppConfig() && getAppConfig().agentPermissionMode === "turbo");
        if (action.confirmed !== true && !isTurbo) {
          return { ok: false, needsConfirm: true, error: "Требуется подтверждение пользователя." };
        }
        const wingetId = String(action.wingetId || action.id || "").trim();
        if (!/^[A-Za-z0-9._+-]{2,140}$/.test(wingetId)) {
          return { ok: false, error: `Некорректный идентификатор пакета winget: ${wingetId}` };
        }
        return await new Promise((resolve) => {
          execFile(
            "winget",
            ["install", "--id", wingetId, "-e", "--accept-package-agreements", "--accept-source-agreements"],
            { windowsHide: true, timeout: 300000, maxBuffer: 1024 * 1024 },
            (err, stdout, stderr) => {
              const out = String(stdout || "").replace(/\r/g, "\n").split("\n").map((l) => l.trim()).filter((l) => l && !/^[-\\|/\s]+$/.test(l)).slice(-12).join("\n");
              const errTxt = String(stderr || "").trim().slice(0, 1500);
              const alreadyInstalled = /уже установлен|already installed|no applicable upgrade/i.test(out + " " + errTxt);
              resolve({
                ok: !err || alreadyInstalled,
                type,
                wingetId,
                name: action.name || wingetId,
                stdout: out.slice(0, 2400),
                stderr: errTxt,
                error: (!err || alreadyInstalled) ? "" : (errTxt || out || (err && err.message) || "Ошибка установки winget")
              });
            }
          );
        });
      }

      if (type === "download_file") {
        const isTurbo = Boolean(getAppConfig() && getAppConfig().agentPermissionMode === "turbo");
        if (action.confirmed !== true && !isTurbo) {
          return { ok: false, needsConfirm: true, error: "Требуется подтверждение пользователя." };
        }
        const rawUrl = String(action.url || "").trim();
        let parsedUrl;
        try { parsedUrl = new URL(rawUrl); } catch (_) {
          return { ok: false, error: "Некорректная ссылка на скачивание." };
        }
        if (!/^https?:$/i.test(parsedUrl.protocol)) {
          return { ok: false, error: "Разрешены только http/https ссылки." };
        }
        const hostLow = parsedUrl.hostname.toLowerCase();
        if (hostLow === "localhost" || /^(127\.|10\.|192\.168\.|169\.254\.|0\.)/.test(hostLow)) {
          return { ok: false, error: "Скачивание с локальных адресов запрещено." };
        }

        const resp = await fetch(parsedUrl.toString(), {
          headers: { "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/131.0.0.0 Safari/537.36" },
          redirect: "follow",
          signal: AbortSignal.timeout(180000)
        });
        if (!resp.ok || !resp.body) {
          return { ok: false, error: `Не удалось скачать файл (HTTP ${resp.status})` };
        }

        let fname = String(action.filename || "").trim();
        if (!fname) {
          const cd = String(resp.headers.get("content-disposition") || "");
          const m = cd.match(/filename\*?=(?:UTF-8'')?["']?([^"';\r\n]+)/i);
          if (m) {
            try { fname = decodeURIComponent(m[1]); } catch (_) { fname = m[1]; }
          }
        }
        if (!fname) {
          fname = path.basename(new URL(resp.url || rawUrl).pathname) || "downloaded_file.bin";
        }
        fname = fname.replace(/[<>:"/\\|?*\x00-\x1F]/g, "_").slice(0, 120) || "downloaded_file.bin";

        const targetDir = resolvePath(action.folder || "Downloads");
        if (isProtectedSystemPath(targetDir)) {
          return { ok: false, error: "Запрещено сохранять в системную папку." };
        }
        fs.mkdirSync(targetDir, { recursive: true });
        const destPath = path.join(targetDir, fname);

        const MAX_DL_BYTES = 500 * 1024 * 1024;
        let totalBytes = 0;
        const ws = fs.createWriteStream(destPath);
        const reader = resp.body.getReader();
        try {
          while (true) {
            const { done, value } = await reader.read();
            if (done) break;
            totalBytes += value.byteLength;
            if (totalBytes > MAX_DL_BYTES) {
              reader.cancel();
              ws.destroy();
              try { fs.unlinkSync(destPath); } catch (_) {}
              return { ok: false, error: "Файл превышает лимит 500 МБ." };
            }
            ws.write(Buffer.from(value));
          }
          await new Promise((res, rej) => { ws.end(); ws.on("finish", res); ws.on("error", rej); });
        } catch (dlErr) {
          ws.destroy();
          try { fs.unlinkSync(destPath); } catch (_) {}
          throw dlErr;
        }

        const undoId = `pcu_${++pcUndoSeq}_${Date.now()}`;
        pcAgentUndoMap.set(undoId, { kind: "write", path: destPath, existed: false, prevBuf: null });
        return {
          ok: true,
          type,
          path: destPath,
          name: fname,
          bytes: totalBytes,
          sizeText: formatBytesHuman(totalBytes),
          undoId
        };
      }

      if (type === "manage_automation") {
        return await handleManageAutomationTool(action);
      }

      return { ok: false, error: `Неизвестное действие: ${type}` };
    } catch (err) {
      return { ok: false, error: (err && err.message) || String(err || "Ошибка файловой операции") };
    }
  }

  const agentProState = {
    get escRegistered() { return agentProEscRegistered; },
    set escRegistered(v) { agentProEscRegistered = v; },
    get runStartBal() { return agentProRunStartBal; },
    set runStartBal(v) { agentProRunStartBal = v; },
    get hudWin() { return agentProHudWin; },
    set hudWin(v) { agentProHudWin = v; },
    get currentStep() { return agentProCurrentStep; },
    set currentStep(v) { agentProCurrentStep = v; },
    get hudInteractive() { return agentProHudInteractive; },
    set hudInteractive(v) { agentProHudInteractive = v; },
    get lastAppHwnd() { return agentProLastAppHwnd; },
    set lastAppHwnd(v) { agentProLastAppHwnd = v; },
    get quietFinish() { return agentProQuietFinish; },
    set quietFinish(v) { agentProQuietFinish = v; }
  };

  return {
    pcAgentUndoMap,
    visionSidecarCache,
    agentProState,
    resolvePcAgentPath,
    isProtectedSystemPath,
    isProtectedUserRootPath,
    formatBytesHuman,
    getAgentProConfigNormalized,
    getShortModelDisplayName,
    getModelCapabilities,
    selectAgentProOrchestratorRoute,
    makeVisionSidecarCacheKey,
    describeImagesWithVisionSidecar,
    isAgentChatCoveredOrHidden,
    positionAgentProHudWindow,
    setAgentProHudInteractive,
    updateAgentProHud,
    hideAgentProHudNow,
    setAgentProGlobalEsc,
    runWinGuiAgent,
    executePcAgentAction
  };
}

module.exports = { createPcAgent };
