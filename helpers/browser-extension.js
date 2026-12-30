"use strict";

// helpers/browser-extension.js — Встроенное расширение браузера, авто-обновление,
// детектор Chromium-браузеров и локальный HTTP-мост (127.0.0.1:38472).
const fs = require("fs");
const path = require("path");
const http = require("http");
const { spawn } = require("child_process");
const { app, clipboard, shell } = require("electron");

function createBrowserExtensionBridge(ctx) {
  const {
    appDir,
    DEFAULT_DEEPSEEK_URL,
    extPingsByBrowser,
    pendingUninstalls,
    getAppConfig,
    getRouterBalanceCache,
    getExtBridgeServer,
    setExtBridgeServer,
    setLastExtPing,
    getExtReloadNonce,
    getExtInstallerWin,
    addBalanceHistoryEntry,
    friendlyModelName,
    writeErrorLog
  } = ctx;

  const pendingBridgeActions = new Map(); // browserId -> { action, nonce, extra, expiresAt }
  const pendingBridgeReplies = new Map(); // requestId -> { resolve, timer }
  const bridgeListeners = new Map(); // browserId -> Set<{ res, timer, extId }>
  const browserIconCache = new Map(); // exePath -> dataUrl

  function getBundledExtensionDir() {
    const candidates = [];
    if (global.__VEKTOR_HOTFIX_DIR) {
      candidates.push(path.join(global.__VEKTOR_HOTFIX_DIR, "bundled-extension"));
    }
    if (app.isPackaged) {
      candidates.push(path.join(process.resourcesPath, "browser-extension"));
    }
    candidates.push(path.join(appDir, "bundled-extension"));
    candidates.push(path.resolve(appDir, "..", "edge-translate-extension"));
    for (const dir of candidates) {
      if (fs.existsSync(path.join(dir, "manifest.json"))) return dir;
    }
    return "";
  }

  function getInstalledExtensionDir() {
    const base = process.env.LOCALAPPDATA || app.getPath("userData");
    return path.join(base, "DeepSeekAssistant", "browser-extension");
  }

  function readExtMeta(dir) {
    let version = "";
    let buildId = "";
    try {
      const mp = path.join(dir, "manifest.json");
      if (fs.existsSync(mp)) {
        const m = JSON.parse(fs.readFileSync(mp, "utf8"));
        version = String(m.version || "").trim();
      }
    } catch (_) {}
    try {
      const ep = path.join(dir, "ext-meta.json");
      if (fs.existsSync(ep)) {
        const e = JSON.parse(fs.readFileSync(ep, "utf8"));
        if (e.version) version = String(e.version).trim();
        if (e.buildId) buildId = String(e.buildId).trim();
      }
    } catch (_) {}
    return { version, buildId };
  }

  function copyDirContents(src, dst) {
    fs.mkdirSync(dst, { recursive: true });
    for (const ent of fs.readdirSync(src, { withFileTypes: true })) {
      if (ent.name === ".git" || ent.name === "node_modules") continue;
      const s = path.join(src, ent.name);
      const d = path.join(dst, ent.name);
      if (ent.isDirectory()) {
        copyDirContents(s, d);
      } else {
        fs.copyFileSync(s, d);
      }
    }
  }

  function syncBundledExtensionToLocal(force = false) {
    const src = getBundledExtensionDir();
    const dst = getInstalledExtensionDir();
    if (!src) {
      const dstMeta = readExtMeta(dst);
      return { ok: Boolean(dstMeta.version), extDir: dst, version: dstMeta.version, buildId: dstMeta.buildId, updated: false };
    }

    const srcMeta = readExtMeta(src);
    const dstMeta = readExtMeta(dst);
    const needsCopy =
      force ||
      !fs.existsSync(path.join(dst, "manifest.json")) ||
      !fs.existsSync(path.join(dst, "background.js")) ||
      !fs.existsSync(path.join(dst, "content.js")) ||
      (srcMeta.buildId && srcMeta.buildId !== dstMeta.buildId) ||
      (srcMeta.version && srcMeta.version !== dstMeta.version);

    let updated = false;
    if (needsCopy) {
      try {
        copyDirContents(src, dst);
        updated = true;
      } catch (_) {}
    }

    const finalMeta = readExtMeta(dst);
    return {
      ok: fs.existsSync(path.join(dst, "manifest.json")),
      extDir: dst,
      version: finalMeta.version || srcMeta.version || "2.27",
      buildId: finalMeta.buildId || srcMeta.buildId || "",
      updated
    };
  }

  function getKnownBrowserDefs() {
    const pf = process.env.ProgramFiles || "C:\\Program Files";
    const pf86 = process.env["ProgramFiles(x86)"] || "C:\\Program Files (x86)";
    const la = process.env.LOCALAPPDATA || "";
    const ad = process.env.APPDATA || "";

    return [
      {
        id: "edge",
        pingKey: "edge",
        name: "Microsoft Edge",
        extUrl: "edge://extensions",
        userDataDirs: [path.join(la, "Microsoft", "Edge", "User Data")],
        paths: [
          path.join(pf86, "Microsoft", "Edge", "Application", "msedge.exe"),
          path.join(pf, "Microsoft", "Edge", "Application", "msedge.exe"),
          path.join(la, "Microsoft", "Edge", "Application", "msedge.exe")
        ]
      },
      {
        id: "chrome",
        pingKey: "chrome",
        name: "Google Chrome",
        extUrl: "chrome://extensions",
        userDataDirs: [path.join(la, "Google", "Chrome", "User Data")],
        paths: [
          path.join(pf, "Google", "Chrome", "Application", "chrome.exe"),
          path.join(pf86, "Google", "Chrome", "Application", "chrome.exe"),
          path.join(la, "Google", "Chrome", "Application", "chrome.exe")
        ]
      },
      {
        id: "yandex",
        pingKey: "yandex",
        name: "Яндекс Браузер",
        extUrl: "browser://extensions",
        userDataDirs: [path.join(la, "Yandex", "YandexBrowser", "User Data")],
        paths: [
          path.join(la, "Yandex", "YandexBrowser", "Application", "browser.exe"),
          path.join(pf86, "Yandex", "YandexBrowser", "Application", "browser.exe"),
          path.join(pf, "Yandex", "YandexBrowser", "Application", "browser.exe")
        ]
      },
      {
        id: "opera_gx",
        pingKey: "opera",
        name: "Opera GX",
        extUrl: "opera://extensions",
        userDataDirs: [path.join(ad, "Opera Software", "Opera GX Stable")],
        paths: [
          path.join(la, "Programs", "Opera GX", "opera.exe"),
          path.join(la, "Programs", "Opera GX", "launcher.exe"),
          path.join(pf, "Opera GX", "opera.exe")
        ]
      },
      {
        id: "opera",
        pingKey: "opera",
        name: "Opera",
        extUrl: "opera://extensions",
        userDataDirs: [path.join(ad, "Opera Software", "Opera Stable")],
        paths: [
          path.join(la, "Programs", "Opera", "opera.exe"),
          path.join(la, "Programs", "Opera", "launcher.exe"),
          path.join(pf, "Opera", "opera.exe"),
          path.join(pf86, "Opera", "opera.exe")
        ]
      },
      {
        id: "brave",
        pingKey: "brave",
        name: "Brave",
        extUrl: "brave://extensions",
        userDataDirs: [path.join(la, "BraveSoftware", "Brave-Browser", "User Data")],
        paths: [
          path.join(pf, "BraveSoftware", "Brave-Browser", "Application", "brave.exe"),
          path.join(pf86, "BraveSoftware", "Brave-Browser", "Application", "brave.exe"),
          path.join(la, "BraveSoftware", "Brave-Browser", "Application", "brave.exe")
        ]
      },
      {
        id: "vivaldi",
        pingKey: "vivaldi",
        name: "Vivaldi",
        extUrl: "vivaldi://extensions",
        userDataDirs: [path.join(la, "Vivaldi", "User Data")],
        paths: [
          path.join(la, "Vivaldi", "Application", "vivaldi.exe"),
          path.join(pf, "Vivaldi", "Application", "vivaldi.exe"),
          path.join(pf86, "Vivaldi", "Application", "vivaldi.exe")
        ]
      },
      {
        id: "arc",
        pingKey: "arc",
        name: "Arc",
        extUrl: "arc://extensions",
        userDataDirs: [path.join(la, "Arc", "User Data")],
        paths: [
          path.join(la, "Programs", "Arc", "Arc.exe"),
          path.join(pf, "Arc", "Arc.exe")
        ]
      },
      {
        id: "cent",
        pingKey: "cent",
        name: "Cent Browser",
        extUrl: "chrome://extensions",
        userDataDirs: [path.join(la, "CentBrowser", "User Data")],
        paths: [
          path.join(la, "CentBrowser", "Application", "chrome.exe"),
          path.join(pf, "CentBrowser", "Application", "chrome.exe"),
          path.join(pf86, "CentBrowser", "Application", "chrome.exe")
        ]
      },
      {
        id: "thorium",
        pingKey: "thorium",
        name: "Thorium",
        extUrl: "chrome://extensions",
        userDataDirs: [path.join(la, "Thorium", "User Data")],
        paths: [
          path.join(la, "Thorium", "Application", "thorium.exe"),
          path.join(pf, "Thorium", "Application", "thorium.exe")
        ]
      },
      {
        id: "chromium",
        pingKey: "chromium",
        name: "Chromium",
        extUrl: "chrome://extensions",
        userDataDirs: [path.join(la, "Chromium", "User Data")],
        paths: [
          path.join(la, "Chromium", "Application", "chrome.exe"),
          path.join(pf, "Chromium", "Application", "chrome.exe"),
          path.join(pf86, "Chromium", "Application", "chrome.exe")
        ]
      },
      {
        id: "atom",
        pingKey: "atom",
        name: "Atom (VK)",
        extUrl: "atom://extensions",
        userDataDirs: [path.join(la, "Mail.Ru", "Atom", "User Data")],
        paths: [
          path.join(la, "Mail.Ru", "Atom", "Application", "atom.exe"),
          path.join(pf, "Mail.Ru", "Atom", "Application", "atom.exe")
        ]
      },
      {
        id: "dragon",
        pingKey: "chrome",
        name: "Comodo Dragon",
        extUrl: "chrome://extensions",
        userDataDirs: [path.join(la, "Comodo", "Dragon", "User Data")],
        paths: [
          path.join(pf, "Comodo", "Dragon", "dragon.exe"),
          path.join(pf86, "Comodo", "Dragon", "dragon.exe")
        ]
      },
      {
        id: "iron",
        pingKey: "chromium",
        name: "SRWare Iron",
        extUrl: "chrome://extensions",
        userDataDirs: [path.join(la, "Chromium", "User Data")],
        paths: [
          path.join(pf, "SRWare Iron (64-Bit)", "chrome.exe"),
          path.join(pf86, "SRWare Iron", "chrome.exe")
        ]
      }
    ];
  }

  function checkChromiumEngine(exePath) {
    try {
      if (!exePath || !fs.existsSync(exePath) || !/\.exe$/i.test(exePath)) {
        return { ok: false, engine: "Нет файла", reason: "Указанный .exe файл не найден." };
      }
      const baseName = path.basename(exePath).toLowerCase();
      const dir = path.dirname(exePath);

      // Собираем имена файлов в папке exe и на 1 уровень глубже (папки версий Chromium, например 131.0.xxxx.xx)
      const names = new Set();
      try {
        for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
          names.add(ent.name.toLowerCase());
          if (ent.isDirectory()) {
            try {
              for (const sub of fs.readdirSync(path.join(dir, ent.name))) {
                names.add(sub.toLowerCase());
              }
            } catch (_) {}
          }
        }
      } catch (_) {}

      const geckoMarkers = ["xul.dll", "mozglue.dll", "firefox.exe", "waterfox.exe", "librewolf.exe", "zen.exe", "palemoon.exe"];
      if (geckoMarkers.includes(baseName) || names.has("xul.dll") || names.has("mozglue.dll")) {
        return {
          ok: false,
          engine: "Gecko (Firefox)",
          reason: "Обнаружен движок Gecko (Firefox). Он не совместим с Chromium-расширениями."
        };
      }

      const strongChromium = [
        "chrome.dll",
        "msedge.dll",
        "opera_browser.dll",
        "vivaldi.dll",
        "browser.dll",
        "chrome_elf.dll",
        "msedge_elf.dll",
        "brave_resources.pak",
        "thorium_100_percent.pak"
      ];
      const softChromium = [
        "icudtl.dat",
        "v8_context_snapshot.bin",
        "snapshot_blob.bin",
        "resources.pak",
        "chrome_100_percent.pak",
        "msedge_100_percent.pak",
        "opera.pak",
        "vivaldi_100_percent.pak",
        "libglesv2.dll",
        "libegl.dll"
      ];

      const hasStrong = strongChromium.some((m) => names.has(m));
      const softHits = softChromium.filter((m) => names.has(m)).length;

      if (hasStrong || softHits >= 2) {
        return { ok: true, engine: "Chromium" };
      }

      return {
        ok: false,
        engine: "Неизвестный",
        reason: "Движок Chromium в папке этого файла не найден. Выберите главный .exe файл браузера на базе Chromium."
      };
    } catch (e) {
      return { ok: false, engine: "Ошибка", reason: e.message || "Не удалось проверить файл." };
    }
  }

  function guessUserDataDirForExe(exePath) {
    try {
      const dir = path.dirname(exePath);
      const parent = path.dirname(dir);
      const candidates = [
        path.join(dir, "User Data"),
        path.join(parent, "User Data")
      ];
      for (const c of candidates) {
        if (fs.existsSync(c)) return c;
      }
    } catch (_) {}
    return "";
  }

  function checkExtensionInstalledInUserData(userDataDirs) {
    const dirs = Array.isArray(userDataDirs) ? userDataDirs : (userDataDirs ? [userDataDirs] : []);
    for (const rootDir of dirs) {
      if (!rootDir || !fs.existsSync(rootDir)) continue;
      const profileDirs = [rootDir];
      try {
        for (const ent of fs.readdirSync(rootDir, { withFileTypes: true })) {
          if (ent.isDirectory() && (ent.name === "Default" || /^Profile \d+$/i.test(ent.name))) {
            profileDirs.push(path.join(rootDir, ent.name));
          }
        }
      } catch (_) {}

      for (const pDir of profileDirs) {
        for (const fn of ["Secure Preferences", "Preferences"]) {
          const fp = path.join(pDir, fn);
          if (!fs.existsSync(fp)) continue;
          try {
            const raw = fs.readFileSync(fp, "utf8");
            if (
              !raw.includes("edge-translate-extension") &&
              !raw.includes("DeepSeekAssistant") &&
              !raw.includes("Быстрый перевод и объяснение")
            ) {
              continue;
            }
            const json = JSON.parse(raw);
            const settings = json && json.extensions && json.extensions.settings;
            if (!settings || typeof settings !== "object") continue;
            for (const [extId, info] of Object.entries(settings)) {
              if (!info || typeof info !== "object") continue;
              const ep = String(info.path || "");
              const mName = String((info.manifest && info.manifest.name) || "");
              if (
                /edge-translate-extension|DeepSeekAssistant[\\/]+browser-extension/i.test(ep) ||
                mName.includes("Быстрый перевод и объяснение")
              ) {
                const swVer = String(
                  (info.service_worker_registration_info && info.service_worker_registration_info.version) ||
                  (info.manifest && info.manifest.version) ||
                  ""
                ).trim();
                const disabled = Boolean(
                  info.state === 0 ||
                  (Array.isArray(info.disable_reasons) && info.disable_reasons.length > 0)
                );
                const isOutdated = Boolean(swVer && !versionSupportsAutoUninstall(swVer));
                return {
                  installed: true,
                  extId,
                  installedPath: ep,
                  installedVersion: swVer,
                  disabled,
                  isOutdated,
                  profile: path.basename(pDir)
                };
              }
            }
          } catch (_) {}
        }
      }
    }
    return { installed: false, extId: "", installedPath: "", installedVersion: "", disabled: false, isOutdated: false, profile: "" };
  }

  async function getBrowserIconDataUrl(exePath) {
    if (!exePath || !fs.existsSync(exePath)) return "";
    const key = exePath.toLowerCase();
    if (browserIconCache.has(key)) return browserIconCache.get(key);
    try {
      const img = await app.getFileIcon(exePath, { size: "normal" });
      if (img && !img.isEmpty()) {
        const url = img.toDataURL();
        browserIconCache.set(key, url);
        return url;
      }
    } catch (_) {}
    return "";
  }

  async function detectInstalledBrowsersFull() {
    const defs = getKnownBrowserDefs();
    const list = [];
    const seenExe = new Set();

    for (const d of defs) {
      const exe = d.paths.find((p) => p && fs.existsSync(p));
      if (!exe) continue;
      seenExe.add(exe.toLowerCase());
      list.push({
        id: d.id,
        pingKey: d.pingKey || d.id,
        name: d.name,
        extUrl: d.extUrl,
        exe,
        userDataDirs: d.userDataDirs,
        isCustom: false
      });
    }

    for (const cb of getAppConfig().customBrowsers || []) {
      if (!cb || !cb.exe || !fs.existsSync(cb.exe)) continue;
      if (seenExe.has(cb.exe.toLowerCase())) continue;
      seenExe.add(cb.exe.toLowerCase());
      list.push({
        id: cb.id,
        pingKey: cb.id,
        name: cb.name || path.basename(cb.exe, ".exe"),
        extUrl: cb.extUrl || "chrome://extensions",
        exe: cb.exe,
        userDataDirs: cb.userDataDir ? [cb.userDataDir] : [],
        isCustom: true
      });
    }

    const now = Date.now();
    const enriched = await Promise.all(
      list.map(async (b) => {
        const diskState = checkExtensionInstalledInUserData(b.userDataDirs);
        const ping = extPingsByBrowser.get(b.pingKey) || extPingsByBrowser.get(b.id) || null;
        const connected = Boolean(ping && now - ping.at < 25000);
        const installed = Boolean(diskState.installed || connected);
        const isOutdated = Boolean(!connected && diskState.installed && diskState.isOutdated);
        const disabled = Boolean(!connected && diskState.installed && diskState.disabled);
        const iconDataUrl = await getBrowserIconDataUrl(b.exe);
        return {
          id: b.id,
          pingKey: b.pingKey,
          name: b.name,
          extUrl: b.extUrl,
          exe: b.exe,
          isCustom: b.isCustom,
          installed,
          isOutdated,
          disabled,
          installedVersion: (connected && ping && ping.version) || diskState.installedVersion || "",
          connected,
          connectedVersion: connected && ping ? ping.version : "",
          extId: diskState.extId || (ping && ping.extId) || "",
          iconDataUrl
        };
      })
    );

    // Сначала установленные/подключённые, затем остальные
    enriched.sort((a, b) => Number(b.installed) - Number(a.installed) || Number(b.connected) - Number(a.connected));
    return enriched;
  }

  function processNameToBrowserId(procName) {
    const p = String(procName || "").toLowerCase();
    if (p === "msedge") return "edge";
    if (p === "chrome") return "chrome";
    if (p === "browser" || p === "yandex") return "yandex";
    if (p === "opera" || p === "opera_gx") return "opera";
    if (p === "brave") return "brave";
    if (p === "vivaldi") return "vivaldi";
    if (p === "arc") return "arc";
    if (p === "thorium") return "thorium";
    if (p === "atom") return "atom";
    return p || "chromium";
  }

  function dispatchBridgeCommand(browserId, action, extra = {}) {
    const payload = JSON.stringify({ ok: true, action, ...extra });
    let delivered = false;

    const targetKeys = browserId === "*" ? Array.from(bridgeListeners.keys()) : [browserId];
    for (const key of targetKeys) {
      const set = bridgeListeners.get(key);
      if (set && set.size > 0) {
        for (const item of Array.from(set)) {
          set.delete(item);
          clearTimeout(item.timer);
          try {
            if (!item.res.writableEnded) {
              item.res.writeHead(200);
              item.res.end(payload);
              delivered = true;
            }
          } catch (_) {}
        }
        if (set.size === 0) bridgeListeners.delete(key);
      }
    }

    // На случай, если сервис-воркер в браузере проснётся через 1–2с — также сохраняем короткую очередь
    if (!delivered && !extra.skipQueue && browserId && browserId !== "*" && action !== "reload") {
      pendingBridgeActions.set(browserId, {
        action,
        nonce: extra.nonce || Date.now(),
        extra,
        expiresAt: Date.now() + 8000
      });
    }
    return delivered;
  }

  function findAnyConnectedBrowserId() {
    const now = Date.now();
    for (const [bid, set] of bridgeListeners.entries()) {
      if (set && set.size > 0) return bid;
    }
    for (const [bid, p] of extPingsByBrowser.entries()) {
      if (p && now - p.at < 25000) return bid;
    }
    return "";
  }

  function requestBrowserBridgeRpc(browserId, action, payload = {}, timeoutMs = 750) {
    return new Promise((resolve) => {
      if (!browserId) {
        resolve(null);
        return;
      }
      const requestId = `rpc_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
      const timer = setTimeout(() => {
        pendingBridgeReplies.delete(requestId);
        resolve(null);
      }, timeoutMs);
      pendingBridgeReplies.set(requestId, { resolve, timer });
      const delivered = dispatchBridgeCommand(browserId, action, { ...payload, requestId });
      if (!delivered) {
        // Если long-poll прямо сейчас переподключается — даём короткое окно (pendingBridgeActions доставит при подключении)
        const ping = extPingsByBrowser.get(browserId);
        if (!ping || Date.now() - ping.at > 25000) {
          clearTimeout(timer);
          pendingBridgeReplies.delete(requestId);
          resolve(null);
        }
      }
    });
  }

  function versionSupportsAutoUninstall(verStr) {
    const parts = String(verStr || "").split(".").map((n) => parseInt(n, 10) || 0);
    const major = parts[0] || 0;
    const minor = parts[1] || 0;
    return major > 2 || (major === 2 && minor >= 28);
  }

  function renderBrowserInstallGuideHtml({ browserName, extUrl, browserId, mode, version }) {
    const escH = (s) =>
      String(s || "")
        .replace(/&/g, "&amp;")
        .replace(/</g, "&lt;")
        .replace(/>/g, "&gt;")
        .replace(/"/g, "&quot;");
    const isUpdate = mode === "update";
    const isUninstall = mode === "uninstall";
    const safeName = escH(browserName || "браузер");
    const safeUrl = escH(extUrl || "chrome://extensions");
    const safeId = escH(browserId || "chromium");
    const safeVer = escH(version || "2.37");
    const titleWord = isUninstall ? "Удаление" : (isUpdate ? "Обновление" : "Установка");

    return `<!DOCTYPE html>
  <html lang="ru">
  <head>
    <meta charset="UTF-8" />
    <title>${titleWord} расширения · Vektor AI</title>
    <style>
      * { box-sizing: border-box; margin: 0; padding: 0; }
      body {
        min-height: 100vh;
        font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Helvetica, Arial, sans-serif;
        color: #f1f5f9;
        background:
          radial-gradient(ellipse 75% 55% at 15% 10%, rgba(59, 130, 246, 0.25), transparent 60%),
          radial-gradient(ellipse 70% 55% at 85% 90%, rgba(139, 92, 246, 0.24), transparent 60%),
          #0b0e19;
        display: flex;
        flex-direction: column;
        align-items: center;
        padding: 18px 20px 36px;
      }
      @keyframes bob { 0%,100%{transform:translateY(0)} 50%{transform:translateY(-6px)} }
      .top-arrow {
        display: flex;
        flex-direction: column;
        align-items: center;
        gap: 4px;
        margin-bottom: 18px;
        color: #7dd3fc;
        font-size: 13.5px;
        font-weight: 700;
      }
      .arrow-ico {
        font-size: 24px;
        line-height: 1;
        animation: bob 1.3s ease-in-out infinite;
      }
      .card {
        width: 100%;
        max-width: 620px;
        border-radius: 22px;
        padding: 26px 28px;
        background: linear-gradient(160deg, rgba(20, 24, 42, 0.96), rgba(12, 15, 28, 0.98));
        border: 1px solid rgba(135, 165, 255, 0.32);
        box-shadow: 0 24px 60px rgba(0, 0, 0, 0.55);
        display: flex;
        flex-direction: column;
        gap: 18px;
      }
      .head {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 12px;
      }
      .title { font-size: 21px; font-weight: 800; color: #fff; }
      .badge {
        font-size: 12px;
        font-weight: 700;
        padding: 4px 11px;
        border-radius: 999px;
        background: rgba(59, 130, 246, 0.2);
        border: 1px solid rgba(125, 211, 252, 0.4);
        color: #bae6fd;
      }
      .step {
        display: flex;
        align-items: flex-start;
        gap: 14px;
        padding: 15px 16px;
        border-radius: 15px;
        background: rgba(255, 255, 255, 0.045);
        border: 1px solid rgba(255, 255, 255, 0.1);
      }
      .num {
        width: 32px;
        height: 32px;
        border-radius: 999px;
        background: linear-gradient(135deg, #3b82f6, #6366f1);
        color: #fff;
        font-size: 15px;
        font-weight: 800;
        display: inline-flex;
        align-items: center;
        justify-content: center;
        flex-shrink: 0;
      }
      .step-body { flex: 1; display: flex; flex-direction: column; gap: 9px; }
      .step-title { font-size: 15.5px; font-weight: 700; color: #f8fafc; line-height: 1.35; }
      .step-sub { font-size: 13.2px; color: #cbd5e1; line-height: 1.45; }
      kbd {
        display: inline-block;
        padding: 2px 7px;
        border-radius: 6px;
        background: rgba(255, 255, 255, 0.12);
        border: 1px solid rgba(255, 255, 255, 0.24);
        color: #fff;
        font-family: Consolas, monospace;
        font-size: 12.5px;
        font-weight: 700;
      }
      .btn-row { display: flex; flex-wrap: wrap; gap: 8px; }
      .btn {
        border: 1px solid rgba(125, 211, 252, 0.5);
        border-radius: 11px;
        padding: 10px 16px;
        background: linear-gradient(135deg, #3b82f6, #6366f1);
        color: #fff;
        font-family: inherit;
        font-size: 13.5px;
        font-weight: 700;
        cursor: pointer;
        transition: filter 0.14s, transform 0.1s;
      }
      .btn:hover { filter: brightness(1.1); }
      .btn:active { transform: scale(0.97); }
      .btn-sec {
        background: rgba(255, 255, 255, 0.07);
        border-color: rgba(255, 255, 255, 0.18);
        color: #e2e8f0;
      }
      .btn-sec:hover { background: rgba(255, 255, 255, 0.14); filter: none; }
      .url-code {
        display: inline-block;
        padding: 3px 9px;
        border-radius: 7px;
        background: rgba(56, 189, 248, 0.15);
        border: 1px solid rgba(125, 211, 252, 0.35);
        color: #7dd3fc;
        font-family: Consolas, monospace;
        font-size: 13px;
        font-weight: 700;
      }
      .mock-toggle {
        display: inline-flex;
        align-items: center;
        gap: 7px;
        padding: 4px 10px;
        border-radius: 999px;
        background: rgba(59, 130, 246, 0.16);
        border: 1px solid rgba(96, 165, 250, 0.4);
        font-size: 12px;
        font-weight: 700;
        color: #bae6fd;
        vertical-align: middle;
      }
      .pill-dot {
        width: 22px; height: 12px; border-radius: 999px;
        background: #3b82f6; position: relative; display: inline-block;
      }
      .pill-dot::after {
        content: ""; position: absolute; right: 2px; top: 2px;
        width: 8px; height: 8px; border-radius: 999px; background: #fff;
      }
      .done-banner {
        display: none;
        padding: 18px;
        border-radius: 15px;
        background: rgba(16, 185, 129, 0.16);
        border: 1px solid rgba(52, 211, 153, 0.55);
        text-align: center;
        color: #d1fae5;
        font-size: 15px;
        font-weight: 700;
        line-height: 1.5;
      }
      .done-banner.show { display: block; }
    </style>
  </head>
  <body>
    <div class="top-arrow">
      <div class="arrow-ico">⬆️</div>
      <div>Адрес <span class="url-code">${safeUrl}</span> уже скопирован — вставьте его в адресную строку выше!</div>
    </div>

    <div class="card">
      <div class="head">
        <div class="title">🧩 ${titleWord} в ${safeName}</div>
        <div class="badge">v${safeVer}</div>
      </div>

      <div class="done-banner" id="doneBanner">
        ${isUninstall
          ? `✅ Расширение удалено из ${safeName}! Эту вкладку можно закрыть.`
          : `✅ Готово! Расширение v${safeVer} успешно подключилось к ${safeName}!<br>Дальше оно будет обновляться само — эту вкладку можно закрыть.`}
      </div>

      ${!isUninstall ? `
      <div style="padding:10px 13px;border-radius:12px;background:rgba(56,189,248,0.1);border:1px solid rgba(125,211,252,0.28);font-size:12.6px;line-height:1.45;color:#bae6fd;">
        💡 <b>Это займёт 15 секунд:</b> браузеры из соображений безопасности не разрешают программам ставить расширения втихую. Сделайте 3 простых клика ниже — а все будущие обновления установятся сами!
      </div>
      ` : ""}

      <div class="step">
        <div class="num">1</div>
        <div class="step-body">
          <div class="step-title">Откройте страницу расширений</div>
          <div class="step-sub">
            Адрес <span class="url-code">${safeUrl}</span> уже скопирован. Кликните в адресную строку сверху, нажмите <kbd>Ctrl</kbd> + <kbd>V</kbd> и <kbd>Enter</kbd>.
          </div>
          <div class="btn-row">
            <button class="btn" id="copyUrlBtn">📋 Скопировать ${safeUrl}</button>
          </div>
        </div>
      </div>

      ${isUninstall ? `
      <div class="step">
        <div class="num">2</div>
        <div class="step-body">
          <div class="step-title">Удалите карточку «Быстрый перевод и объяснение»</div>
          <div class="step-sub">
            Найдите на странице карточку <b>«Быстрый перевод и объяснение при выделении»</b> и нажмите на ней кнопку <b>«Удалить»</b>.<br>
            <span style="opacity:.78;">(Автоудаление работает автоматически только в открытом браузере с версией расширения ≥ 2.28.)</span>
          </div>
        </div>
      </div>
      ` : isUpdate ? `
      <div class="step">
        <div class="num">2</div>
        <div class="step-body">
          <div class="step-title">Обновите карточку «Быстрый перевод и объяснение»</div>
          <div class="step-sub">
            Нажмите на карточке значок <b>🔄</b> (обновить) и проверьте, что переключатель в правом нижнем углу карточки <b>включён</b> <span class="mock-toggle"><span class="pill-dot"></span> Вкл</span>.<br>
            Если карточки нет — скопируйте путь к папке ниже и нажмите «Загрузить распакованное».
          </div>
          <div class="btn-row">
            <button class="btn" id="copyPathBtn">📋 Скопировать путь к папке</button>
            <button class="btn btn-sec" id="openDirBtn">📁 Открыть папку</button>
          </div>
        </div>
      </div>
      ` : `
      <div class="step">
        <div class="num">2</div>
        <div class="step-body">
          <div class="step-title">Включите «Режим разработчика»</div>
          <div class="step-sub">
            В углу страницы расширений переключите тумблер <span class="mock-toggle"><span class="pill-dot"></span> Режим разработчика</span> — сверху появится кнопка <b>«Загрузить распакованное»</b>.
          </div>
        </div>
      </div>

      <div class="step">
        <div class="num">3</div>
        <div class="step-body">
          <div class="step-title">Нажмите «Загрузить распакованное» и вставьте путь к папке</div>
          <div class="step-sub">
            Нажмите синюю кнопку ниже (путь скопируется), затем на странице расширений нажмите <b>«Загрузить распакованное»</b> → в открывшемся окне вставьте путь (<kbd>Ctrl</kbd> + <kbd>V</kbd> → <kbd>Enter</kbd>) → <b>«Выбор папки»</b>.
          </div>
          <div class="btn-row">
            <button class="btn" id="copyPathBtn">📋 Скопировать путь к папке расширения</button>
            <button class="btn btn-sec" id="openDirBtn">📁 Или открыть папку (перетащить мышкой)</button>
          </div>
        </div>
      </div>
      `}
    </div>

  <script>
  (() => {
    const urlToCopy = ${JSON.stringify(extUrl || "chrome://extensions")};
    const extDirToCopy = ${JSON.stringify(getInstalledExtensionDir())};
    const targetBrowserId = ${JSON.stringify(browserId || "chromium")};
    const copyBtn = document.getElementById("copyUrlBtn");
    const copyPathBtn = document.getElementById("copyPathBtn");
    const openDirBtn = document.getElementById("openDirBtn");
    const doneBanner = document.getElementById("doneBanner");

    copyBtn.addEventListener("click", async () => {
      try { await navigator.clipboard.writeText(urlToCopy); } catch (_) {}
      copyBtn.textContent = "✓ Скопировано! Вставьте Ctrl+V в адресную строку сверху";
      setTimeout(() => { copyBtn.textContent = "📋 Скопировать " + urlToCopy; }, 3500);
    });

    if (copyPathBtn) {
      copyPathBtn.addEventListener("click", async () => {
        try { await navigator.clipboard.writeText(extDirToCopy); } catch (_) {}
        copyPathBtn.textContent = "✓ Путь скопирован! Вставьте в «Загрузить распакованное» (Ctrl+V)";
        setTimeout(() => { copyPathBtn.textContent = "📋 Скопировать путь к папке расширения"; }, 4000);
      });
    }

    if (openDirBtn) {
      openDirBtn.addEventListener("click", () => {
        fetch("/open-folder").catch(() => {});
        openDirBtn.textContent = "📁 Папка открыта — перетащите browser-extension в браузер";
        setTimeout(() => { openDirBtn.textContent = "📁 Или открыть папку (перетащить мышкой)"; }, 3500);
      });
    }

    // Проверяем, подключилось ли расширение в этом браузере
    async function checkDone() {
      try {
        const r = await fetch("/is-browser-connected?browserId=" + encodeURIComponent(targetBrowserId), { cache: "no-store" });
        if (r.ok) {
          const j = await r.json();
          if (j && j.connected) {
            doneBanner.classList.add("show");
            return;
          }
        }
      } catch (_) {}
      setTimeout(checkDone, 2000);
    }
    setTimeout(checkDone, 2500);
  })();
  </script>
  </body>
  </html>`;
  }

  function startExtensionBridgeServer() {
    if (getExtBridgeServer()) return;
    try {
      const srv = http.createServer((req, res) => {
        res.setHeader("Access-Control-Allow-Origin", "*");
        res.setHeader("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
        res.setHeader("Access-Control-Allow-Headers", "Content-Type");
        res.setHeader("Cache-Control", "no-store");
        res.setHeader("Content-Type", "application/json; charset=utf-8");

        if (req.method === "OPTIONS") {
          res.writeHead(204);
          res.end();
          return;
        }

        const parsedUrl = new URL(req.url || "/", "http://127.0.0.1:38472");

        // Понятная визуальная страница-инструкция, открываемая прямо в браузере
        if (parsedUrl.pathname === "/install" && req.method === "GET") {
          const html = renderBrowserInstallGuideHtml({
            browserName: parsedUrl.searchParams.get("browser") || "браузер",
            extUrl: parsedUrl.searchParams.get("extUrl") || "chrome://extensions",
            browserId: parsedUrl.searchParams.get("browserId") || "chromium",
            mode: parsedUrl.searchParams.get("mode") || "install",
            version: parsedUrl.searchParams.get("ver") || "2.37"
          });
          res.setHeader("Content-Type", "text/html; charset=utf-8");
          res.writeHead(200);
          res.end(html);
          return;
        }

        if (parsedUrl.pathname === "/open-folder" && req.method === "GET") {
          const synced = syncBundledExtensionToLocal(false);
          if (synced.extDir && fs.existsSync(synced.extDir)) {
            try {
              const exp = spawn("explorer.exe", [`/select,${synced.extDir}`], { detached: true, stdio: "ignore" });
              exp.unref();
            } catch (_) {
              shell.openPath(synced.extDir);
            }
          }
          res.writeHead(200);
          res.end(JSON.stringify({ ok: true }));
          return;
        }

        if (parsedUrl.pathname === "/is-browser-connected" && req.method === "GET") {
          const bid = (parsedUrl.searchParams.get("browserId") || "chromium").toLowerCase();
          const ping = extPingsByBrowser.get(bid);
          const connected = Boolean(ping && Date.now() - ping.at < 25000);
          res.writeHead(200);
          res.end(JSON.stringify({ ok: true, connected, version: connected ? ping.version : "" }));
          return;
        }

        // Приём ответа от браузерного расширения на RPC-запрос Desktop (например, DOM-инспекция области F2)
        if (parsedUrl.pathname === "/bridge-reply" && req.method === "POST") {
          let body = "";
          req.on("data", (chunk) => {
            body += chunk;
            if (body.length > 64 * 1024) body = body.slice(0, 64 * 1024);
          });
          req.on("end", () => {
            try {
              const parsed = JSON.parse(body || "{}");
              const reqId = parsed && parsed.requestId;
              if (reqId && pendingBridgeReplies.has(reqId)) {
                const entry = pendingBridgeReplies.get(reqId);
                pendingBridgeReplies.delete(reqId);
                clearTimeout(entry.timer);
                entry.resolve(parsed.result || null);
              }
            } catch (_) {}
            res.writeHead(200);
            res.end(JSON.stringify({ ok: true }));
          });
          return;
        }

        // Приём записей трат от браузерного расширения в общую историю баланса
        if (parsedUrl.pathname === "/log-balance" && req.method === "POST") {
          let body = "";
          let overLimit = false;
          req.on("data", (chunk) => {
            body += chunk;
            if (body.length > 128 * 1024) overLimit = true;
          });
          req.on("end", () => {
            if (!overLimit && body) {
              try {
                const parsed = JSON.parse(body);
                const entries = Array.isArray(parsed && parsed.entries) ? parsed.entries : [parsed];
                for (const e of entries) {
                  if (!e || typeof e !== "object") continue;
                  addBalanceHistoryEntry({
                    type: e.type === "topup" ? "topup" : "spend",
                    amount: Number(e.amount),
                    balanceAfter: typeof e.balanceAfter === "number" ? e.balanceAfter : getRouterBalanceCache().value,
                    source: "browser",
                    action: e.action || "Запрос в браузере",
                    model: e.model ? friendlyModelName(e.model) : "DeepSeek V4.1",
                    detail: e.detail || "",
                    timestamp: e.timestamp || null
                  });
                }
              } catch (_) {}
            }
            res.writeHead(200);
            res.end(JSON.stringify({ ok: true }));
          });
          return;
        }

        // Приём логов ошибок от браузерного расширения (в ту же папку с суффиксом _browser.log)
        if (parsedUrl.pathname === "/log-error" && req.method === "POST") {
          let body = "";
          let overLimit = false;
          req.on("data", (chunk) => {
            body += chunk;
            if (body.length > 128 * 1024) overLimit = true;
          });
          req.on("end", () => {
            if (!overLimit && body) {
              try {
                const parsed = JSON.parse(body);
                const entries = Array.isArray(parsed && parsed.entries) ? parsed.entries : [parsed];
                for (const e of entries) {
                  if (!e || typeof e !== "object") continue;
                  writeErrorLog({
                    source: "browser",
                    version: e.version || "",
                    context: e.context || "extension",
                    message: e.message || "Browser extension error",
                    stack: e.stack || "",
                    timestamp: e.timestamp || null,
                    extra: {
                      browserId: e.browserId || "",
                      url: e.url || "",
                      ...(e.extra && typeof e.extra === "object" ? e.extra : {})
                    }
                  });
                }
              } catch (_) {}
            }
            res.writeHead(200);
            res.end(JSON.stringify({ ok: true }));
          });
          return;
        }
        const qVer = parsedUrl.searchParams.get("version") || "";
        const qBuild = parsedUrl.searchParams.get("buildId") || "";
        const qBrowser = (parsedUrl.searchParams.get("browserId") || "chromium").toLowerCase();
        const qExtId = parsedUrl.searchParams.get("extId") || "";
        const now = Date.now();

        const recordPing = () => {
          if (qVer || qBuild) {
            setLastExtPing({ version: qVer, buildId: qBuild, browserId: qBrowser, extId: qExtId, at: now });
            extPingsByBrowser.set(qBrowser, { version: qVer, buildId: qBuild, extId: qExtId, at: now });
            const instWin = getExtInstallerWin();
            if (instWin && !instWin.isDestroyed()) {
              try {
                instWin.webContents.send("extension-ping-updated", {
                  connected: true,
                  browserId: qBrowser,
                  connectedVersion: qVer,
                  connectedBuildId: qBuild,
                  extId: qExtId,
                  lastPingAt: now
                });
              } catch (_) {}
            }
          }
        };

        const consumeQueuedAction = () => {
          const pendingUn = pendingUninstalls.get(qBrowser);
          if (pendingUn) {
            if (now > pendingUn.expiresAt) {
              pendingUninstalls.delete(qBrowser);
            } else if (versionSupportsAutoUninstall(qVer) && (!pendingUn.extId || !qExtId || pendingUn.extId === qExtId)) {
              pendingUninstalls.delete(qBrowser);
              extPingsByBrowser.delete(qBrowser);
              setTimeout(() => {
                const instWin = getExtInstallerWin();
                if (instWin && !instWin.isDestroyed()) {
                  try { instWin.webContents.send("extension-ping-updated", { forceRefresh: true }); } catch (_) {}
                }
              }, 1800);
              return { action: "uninstall" };
            }
          }
          const pendingAct = pendingBridgeActions.get(qBrowser);
          if (pendingAct) {
            pendingBridgeActions.delete(qBrowser);
            if (now <= pendingAct.expiresAt) {
              return { ...(pendingAct.extra || {}), action: pendingAct.action, nonce: pendingAct.nonce };
            }
          }
          return null;
        };

        // Мгновенный long-poll канал (открывает F8 в браузере за <5 мс без имитации клавиатуры)
        if (parsedUrl.pathname === "/extension-listen") {
          recordPing();
          const queued = consumeQueuedAction();
          if (queued) {
            res.writeHead(200);
            res.end(JSON.stringify({ ok: true, ...queued }));
            return;
          }
          let set = bridgeListeners.get(qBrowser);
          if (!set) {
            set = new Set();
            bridgeListeners.set(qBrowser, set);
          }
          const entry = { res, extId: qExtId, timer: null };
          const cleanup = () => {
            clearTimeout(entry.timer);
            const s = bridgeListeners.get(qBrowser);
            if (s) {
              s.delete(entry);
              if (s.size === 0) bridgeListeners.delete(qBrowser);
            }
          };
          entry.timer = setTimeout(() => {
            cleanup();
            try {
              if (!res.writableEnded) {
                res.writeHead(200);
                res.end(JSON.stringify({ ok: true, action: "" }));
              }
            } catch (_) {}
          }, 18000);
          set.add(entry);
          req.on("close", cleanup);
          return;
        }

        if (parsedUrl.pathname === "/extension-status") {
          recordPing();
          const queued = consumeQueuedAction();
          const extDir = getInstalledExtensionDir();
          const meta = readExtMeta(extDir);
          res.writeHead(200);
          res.end(JSON.stringify({
            ok: true,
            appVersion: app.getVersion(),
            version: meta.version,
            buildId: meta.buildId,
            extDir,
            reloadNonce: getExtReloadNonce(),
            action: queued ? queued.action : "",
            nonce: queued ? queued.nonce : 0,
            syncedKeys: {
              deepseekApiKey: String(getAppConfig().deepseekApiKey || "").trim(),
              deepseekApiUrl: String(getAppConfig().deepseekApiUrl || DEFAULT_DEEPSEEK_URL).trim(),
              geminiApiKey: String(getAppConfig().geminiApiKey || "").trim()
            }
          }));
          return;
        }

        res.writeHead(404);
        res.end(JSON.stringify({ ok: false }));
      });
      srv.on("error", () => {
        setExtBridgeServer(null);
      });
      srv.listen(38472, "127.0.0.1");
      setExtBridgeServer(srv);
    } catch (_) {
      setExtBridgeServer(null);
    }
  }

  return {
    getBundledExtensionDir,
    getInstalledExtensionDir,
    readExtMeta,
    syncBundledExtensionToLocal,
    checkChromiumEngine,
    guessUserDataDirForExe,
    detectInstalledBrowsersFull,
    processNameToBrowserId,
    dispatchBridgeCommand,
    findAnyConnectedBrowserId,
    requestBrowserBridgeRpc,
    startExtensionBridgeServer
  };
}

module.exports = { createBrowserExtensionBridge };
