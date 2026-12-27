"use strict";

// helpers/canvas-export.js — Безопасный рендер HTML в PDF/PNG через скрытый изолированный BrowserWindow
// Строго БЕЗ preload, sandbox: true, contextIsolation: true, nodeIntegration: false, блокировка навигации,
// загрузка через временный .html файл (не data: URL!), общий таймаут 8с и гарантированная очистка окна и файла.

const fs = require("fs");
const path = require("path");
const os = require("os");

const EXPORT_TIMEOUT_MS = 8000;

function writeTempHtml(html) {
  const dir = path.join(os.tmpdir(), "vektor-canvas-export");
  fs.mkdirSync(dir, { recursive: true });
  const filePath = path.join(dir, `export_${Date.now()}_${Math.random().toString(36).slice(2, 8)}.html`);
  fs.writeFileSync(filePath, String(html || ""), "utf8");
  return filePath;
}

async function runInHiddenIsolatedWindow(BrowserWindowCtor, html, { width = 1024, height = 768, settleMs = 260 } = {}, actionFn) {
  if (typeof BrowserWindowCtor !== "function") {
    throw new Error("BrowserWindow constructor is required");
  }
  const safeW = Math.max(320, Math.min(1920, Math.round(Number(width) || 1024)));
  const safeH = Math.max(240, Math.min(1600, Math.round(Number(height) || 768)));
  const tmpFile = writeTempHtml(html);

  let win = null;
  let timer = null;
  try {
    win = new BrowserWindowCtor({
      width: safeW,
      height: safeH,
      show: false,
      frame: false,
      transparent: false,
      paintWhenInitiallyHidden: true,
      backgroundColor: "#ffffff",
      webPreferences: {
        nodeIntegration: false,
        contextIsolation: true,
        sandbox: true
      }
    });

    win.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
    win.webContents.on("will-navigate", (ev, url) => {
      if (!String(url || "").startsWith("file://")) {
        ev.preventDefault();
      }
    });

    const workPromise = (async () => {
      await win.loadFile(tmpFile);
      await new Promise((r) => setTimeout(r, Math.max(80, Number(settleMs) || 260)));
      return await actionFn(win);
    })();

    const timeoutPromise = new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error("Таймаут экспорта Live Canvas (8 с)")), EXPORT_TIMEOUT_MS);
    });

    return await Promise.race([workPromise, timeoutPromise]);
  } finally {
    if (timer) {
      clearTimeout(timer);
      timer = null;
    }
    if (win) {
      try {
        if (!win.isDestroyed()) win.destroy();
      } catch (_) {}
      win = null;
    }
    try {
      if (tmpFile && fs.existsSync(tmpFile)) fs.unlinkSync(tmpFile);
    } catch (_) {}
  }
}

async function renderCanvasPdfBuffer(BrowserWindowCtor, html, opts = {}) {
  return await runInHiddenIsolatedWindow(
    BrowserWindowCtor,
    html,
    { width: opts.width || 1024, height: opts.height || 768, settleMs: opts.settleMs || 260 },
    async (win) => {
      return await win.webContents.printToPDF({
        printBackground: true,
        pageSize: "A4"
      });
    }
  );
}

async function renderCanvasPngBuffer(BrowserWindowCtor, html, opts = {}) {
  return await runInHiddenIsolatedWindow(
    BrowserWindowCtor,
    html,
    { width: opts.width || 960, height: opts.height || 700, settleMs: opts.settleMs || 260 },
    async (win) => {
      const img = await win.webContents.capturePage();
      return img.toPNG();
    }
  );
}

module.exports = {
  EXPORT_TIMEOUT_MS,
  renderCanvasPdfBuffer,
  renderCanvasPngBuffer
};
