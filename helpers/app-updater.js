"use strict";

// helpers/app-updater.js — Автообновление из GitHub Releases / зеркала Yandex Cloud,
// тихие хотфиксы и окно уведомления об обновлении.
const fs = require("fs");
const path = require("path");
const os = require("os");
const { execFile } = require("child_process");
const { app, BrowserWindow, screen, shell, Notification } = require("electron");

function createAppUpdater(ctx) {
  const {
    appDir,
    GITHUB_RELEASES_REPO,
    IS_DEV_LOG_RECEIVER,
    RU_MIRROR_BASE_URL,
    getAppConfig,
    getTray,
    bumpExtReloadNonce,
    dispatchBridgeCommand,
    getInstalledExtensionDir,
    readExtMeta,
    addBreadcrumb,
    flushPendingDiskWritesSync,
    getAssetPath,
    getLogsDir,
    getRealExePath,
    saveConfigSync,
    stripNativeWindowFrame,
    bringWindowAboveEverything,
    updateTrayMenu,
    writeErrorLog
  } = ctx;

  let updateWin = null;
  let latestAvailableUpdate = null;
  let updateCheckRunning = false;
  let updateDownloadRunning = false;
  let lastDownloadedUpdatePath = "";
  let updateDismissedVersion = "";

  function compareSemver(a, b) {
    const pa = String(a || "0").replace(/^v/i, "").split(".").map((x) => parseInt(x, 10) || 0);
    const pb = String(b || "0").replace(/^v/i, "").split(".").map((x) => parseInt(x, 10) || 0);
    const len = Math.max(pa.length, pb.length, 3);
    for (let i = 0; i < len; i++) {
      const da = pa[i] || 0;
      const db = pb[i] || 0;
      if (da > db) return 1;
      if (da < db) return -1;
    }
    return 0;
  }

  function openUpdateWindow(info) {
    const data = info || latestAvailableUpdate;
    if (!data) return null;
    if (updateWin && !updateWin.isDestroyed()) {
      bringWindowAboveEverything(updateWin, true);
      return updateWin;
    }
    const cursor = screen.getCursorScreenPoint();
    const wa = screen.getDisplayNearestPoint(cursor).workArea;
    const w = 540;
    const h = Math.min(580, Math.max(460, wa.height - 48));
    updateWin = new BrowserWindow({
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
      alwaysOnTop: true,
      hasShadow: false,
      show: false,
      icon: getAssetPath("icon.png"),
      webPreferences: {
        preload: path.join(appDir, "preload.js"),
        contextIsolation: true,
        nodeIntegration: false
      }
    });
    updateWin.setAlwaysOnTop(true, "screen-saver", 1);
    stripNativeWindowFrame(updateWin);
    updateWin.loadFile(path.join(appDir, "ui", "update-available.html"));
    updateWin.webContents.once("did-finish-load", () => {
      if (updateWin && !updateWin.isDestroyed()) {
        updateWin.webContents.send("init-payload", {
          ...data,
          currentVersion: app.getVersion(),
          theme: getAppConfig().theme || "aurora"
        });
        bringWindowAboveEverything(updateWin, true);
      }
    });
    updateWin.on("closed", () => {
      updateDismissedVersion = data.version || "";
      updateWin = null;
    });
    return updateWin;
  }

  function sameMajorMinor(a, b) {
    const pa = String(a || "0.0.0").replace(/^v/i, "").split(".").map((n) => parseInt(n, 10) || 0);
    const pb = String(b || "0.0.0").replace(/^v/i, "").split(".").map((n) => parseInt(n, 10) || 0);
    return pa[0] === pb[0] && pa[1] === pb[1];
  }

  let silentHotfixStagedVersion = "";
  let silentHotfixDownloading = false;

  async function downloadAndStageSilentHotfix(remoteVer, downloadUrl) {
    if (!downloadUrl || silentHotfixDownloading) return { ok: false };
    if (silentHotfixStagedVersion === remoteVer) return { ok: true, alreadyStaged: true };
    silentHotfixDownloading = true;
    const hotfixRoot = path.join(app.getPath("userData"), "hotfix");
    const stagingDir = path.join(hotfixRoot, "staging");
    const tmpDir = path.join(hotfixRoot, `tmp_${Date.now()}`);
    const zipPath = path.join(hotfixRoot, `patch_${remoteVer}.zip`);
    try {
      // Проверяем, не подготовлена ли уже эта версия в staging
      try {
        const existingSt = JSON.parse(fs.readFileSync(path.join(stagingDir, "manifest.json"), "utf8").replace(/^\uFEFF/, ""));
        if (existingSt && existingSt.version === remoteVer && fs.existsSync(path.join(stagingDir, "main.js"))) {
          silentHotfixStagedVersion = remoteVer;
          return { ok: true, alreadyStaged: true };
        }
      } catch (_) {}

      fs.mkdirSync(hotfixRoot, { recursive: true });
      const hotfixUrls = [];
      if (RU_MIRROR_BASE_URL) {
        hotfixUrls.push({
          label: "ru-mirror",
          url: `${RU_MIRROR_BASE_URL.replace(/\/+$/, "")}/vektor-hotfix-v${remoteVer}.zip`,
          timeoutMs: 15000
        });
      }
      hotfixUrls.push({ label: "github", url: downloadUrl, timeoutMs: 35000 });

      let buf = null;
      let lastHfErr = null;
      for (const src of hotfixUrls) {
        const ctrl = new AbortController();
        const tm = setTimeout(() => ctrl.abort(), src.timeoutMs);
        try {
          const resp = await fetch(src.url, {
            headers: { "User-Agent": `VektorAI/${app.getVersion()}` },
            redirect: "follow",
            signal: ctrl.signal
          });
          if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
          const arrBuf = await resp.arrayBuffer();
          const candidate = Buffer.from(arrBuf);
          if (candidate.length < 4096 || candidate[0] !== 0x50 || candidate[1] !== 0x4b) {
            throw new Error("Invalid hotfix ZIP header");
          }
          buf = candidate;
          break;
        } catch (e) {
          lastHfErr = e;
        } finally {
          clearTimeout(tm);
        }
      }
      if (!buf) {
        throw lastHfErr || new Error("Hotfix download failed");
      }
      fs.writeFileSync(zipPath, buf);

      fs.rmSync(tmpDir, { recursive: true, force: true });
      fs.mkdirSync(tmpDir, { recursive: true });

      const escPs = (s) => String(s).replace(/'/g, "''");
      await new Promise((resolve, reject) => {
        execFile(
          "powershell.exe",
          [
            "-NoProfile",
            "-ExecutionPolicy",
            "Bypass",
            "-Command",
            `Add-Type -AssemblyName System.IO.Compression.FileSystem; [System.IO.Compression.ZipFile]::ExtractToDirectory('${escPs(zipPath)}', '${escPs(tmpDir)}')`
          ],
          { windowsHide: true, timeout: 30000 },
          (err) => (err ? reject(err) : resolve())
        );
      });

      const manifestPath = path.join(tmpDir, "manifest.json");
      const mainPath = path.join(tmpDir, "main.js");
      const preloadPath = path.join(tmpDir, "preload.js");
      if (!fs.existsSync(manifestPath) || !fs.existsSync(mainPath) || !fs.existsSync(preloadPath)) {
        throw new Error("Incomplete hotfix archive");
      }
      const manifest = JSON.parse(fs.readFileSync(manifestPath, "utf8"));
      if (!manifest || String(manifest.version || "").trim() !== remoteVer) {
        throw new Error("Hotfix version mismatch");
      }

      fs.rmSync(stagingDir, { recursive: true, force: true });
      fs.renameSync(tmpDir, stagingDir);
      silentHotfixStagedVersion = remoteVer;
      addBreadcrumb("hotfix:staged", `v${remoteVer} (${Math.round(buf.length / 1024)} KB)`);

      // Если в хотфиксе обновилось браузерное расширение — сразу синхронизируем его локально
      const stagedExt = path.join(stagingDir, "bundled-extension");
      if (fs.existsSync(path.join(stagedExt, "manifest.json"))) {
        try {
          const destExt = getInstalledExtensionDir();
          const srcMeta = readExtMeta(stagedExt);
          const dstMeta = readExtMeta(destExt);
          if (srcMeta.buildId && srcMeta.buildId !== dstMeta.buildId) {
            fs.mkdirSync(destExt, { recursive: true });
            const copyRec = (from, to) => {
              for (const ent of fs.readdirSync(from, { withFileTypes: true })) {
                const s = path.join(from, ent.name);
                const d = path.join(to, ent.name);
                if (ent.isDirectory()) { fs.mkdirSync(d, { recursive: true }); copyRec(s, d); }
                else fs.copyFileSync(s, d);
              }
            };
            copyRec(stagedExt, destExt);
            dispatchBridgeCommand("*", "reload", { nonce: bumpExtReloadNonce() });
          }
        } catch (_) {}
      }

      return { ok: true, version: remoteVer, sizeKb: Math.round(buf.length / 1024) };
    } catch (err) {
      addBreadcrumb("hotfix:error", err && err.message ? err.message : String(err));
      try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch (_) {}
      return { ok: false, error: err && err.message ? err.message : String(err) };
    } finally {
      try { if (fs.existsSync(zipPath)) fs.unlinkSync(zipPath); } catch (_) {}
      silentHotfixDownloading = false;
    }
  }

  async function checkForAppUpdates({ manual = false } = {}) {
    if (IS_DEV_LOG_RECEIVER && !manual) {
      return { ok: true, hasUpdate: false, currentVersion: app.getVersion() };
    }
    if (updateCheckRunning || !GITHUB_RELEASES_REPO) {
      return { ok: false, hasUpdate: Boolean(latestAvailableUpdate), update: latestAvailableUpdate };
    }
    updateCheckRunning = true;
    try {
      const ctrl = new AbortController();
      const tm = setTimeout(() => ctrl.abort(), 8000);
      const resp = await fetch(`https://api.github.com/repos/${GITHUB_RELEASES_REPO}/releases/latest`, {
        headers: {
          "User-Agent": `VektorAI/${app.getVersion()}`,
          "Accept": "application/vnd.github+json"
        },
        signal: ctrl.signal
      });
      clearTimeout(tm);

      if (resp.status === 404) {
        return { ok: true, hasUpdate: false, currentVersion: app.getVersion(), message: "Релизы пока не опубликованы — у вас актуальная версия." };
      }
      if (!resp.ok) {
        return { ok: false, hasUpdate: false, error: `GitHub ответил ${resp.status}` };
      }

      const rel = await resp.json().catch(() => null);
      if (!rel || !rel.tag_name) return { ok: false, hasUpdate: false };

      const remoteVer = String(rel.tag_name).replace(/^v/i, "").trim();
      const curVer = app.getVersion();
      const assets = Array.isArray(rel.assets) ? rel.assets : [];
      const exeAsset = assets.find((a) => a && /\.exe$/i.test(String(a.name || ""))) || null;
      const hotfixAsset = assets.find((a) => a && /^vektor-hotfix\.zip$/i.test(String(a.name || ""))) || null;

      if (compareSemver(remoteVer, curVer) > 0) {
        // Тихий нативный хотфикс для минорных патчей той же ветки (например 3.1.3 -> 3.1.4):
        // качаем ~350 КБ полностью незаметно без уведомлений и без установщика!
        const baseVer = global.__VEKTOR_BASE_VERSION || curVer;
        // В дев-сборке разработчика публичный хотфикс не ставим поверх себя (чтобы не сбросить режим разработчика)
        if (!IS_DEV_LOG_RECEIVER && app.isPackaged && hotfixAsset && hotfixAsset.browser_download_url && sameMajorMinor(remoteVer, baseVer)) {
          const hfRes = await downloadAndStageSilentHotfix(remoteVer, hotfixAsset.browser_download_url);
          if (hfRes && hfRes.ok) {
            latestAvailableUpdate = null;
            updateTrayMenu();
            if (manual && getTray() && typeof getTray().displayBalloon === "function") {
              getTray().displayBalloon({
                iconType: "info",
                title: `✓ Установлен быстрый фикс v${remoteVer}`,
                content: "Исправления уже загружены в фоне и применятся автоматически при следующем запуске."
              });
            }
            return {
              ok: true,
              hasUpdate: false,
              silentHotfix: true,
              currentVersion: curVer,
              stagedVersion: remoteVer,
              message: `Быстрый фикс v${remoteVer} уже загружен в фоне и применится при следующем запуске.`
            };
          }
        }

        latestAvailableUpdate = {
          version: remoteVer,
          tag: rel.tag_name,
          notes: String(rel.body || "").trim(),
          htmlUrl: rel.html_url || `https://github.com/${GITHUB_RELEASES_REPO}/releases/latest`,
          downloadUrl: exeAsset ? exeAsset.browser_download_url : "",
          assetName: exeAsset ? exeAsset.name : "Vektor-AI-Setup.exe",
          assetSize: exeAsset ? Number(exeAsset.size || 0) : 0
        };
        updateTrayMenu();
        if (manual) {
          openUpdateWindow(latestAvailableUpdate);
        } else if (updateDismissedVersion !== remoteVer) {
          updateDismissedVersion = remoteVer;
          if (Notification.isSupported()) {
            try {
              const n = new Notification({
                title: `🚀 Доступно обновление Vektor AI v${remoteVer}`,
                body: "Нажмите здесь или выберите «Обновить приложение» в меню трея.",
                icon: getAssetPath("icon.png")
              });
              n.on("click", () => openUpdateWindow(latestAvailableUpdate));
              n.show();
            } catch (_) {}
          } else if (getTray() && typeof getTray().displayBalloon === "function") {
            getTray().displayBalloon({
              iconType: "info",
              title: `🚀 Доступно обновление Vektor AI v${remoteVer}`,
              content: "Выберите «Обновить приложение» в меню трея (ПКМ по иконке)."
            });
          }
        }
        return { ok: true, hasUpdate: true, update: latestAvailableUpdate, currentVersion: curVer };
      }

      latestAvailableUpdate = null;
      updateTrayMenu();
      if (manual && getTray() && typeof getTray().displayBalloon === "function") {
        getTray().displayBalloon({
          iconType: "info",
          title: `Vektor AI v${curVer}`,
          content: "У вас установлена самая свежая версия."
        });
      }
      return { ok: true, hasUpdate: false, currentVersion: curVer, message: `У вас самая свежая версия v${curVer}.` };
    } catch (err) {
      return { ok: false, hasUpdate: false, error: (err && err.message) || "Не удалось проверить обновления" };
    } finally {
      updateCheckRunning = false;
    }
  }

  async function downloadUpdateFileFast(sources, partExe, expectedSize, sendProg) {
    const ua = `VektorAI/${app.getVersion()}`;
    const CONCURRENCY = 6;
    const CHUNK_SIZE = 4 * 1024 * 1024; // 4 МБ на чанк (~27 чанков на 108 МБ)

    const makeSpeedTracker = (totalBytes, label, threads) => {
      const samples = [];
      let lastEmit = 0;
      return (downloadedBytes, force = false) => {
        const now = Date.now();
        samples.push({ t: now, b: downloadedBytes });
        while (samples.length > 2 && now - samples[0].t > 2600) samples.shift();
        if (!force && now - lastEmit < 160) return;
        lastEmit = now;
        let speedBps = 0;
        if (samples.length >= 2) {
          const dt = (samples[samples.length - 1].t - samples[0].t) / 1000;
          const db = samples[samples.length - 1].b - samples[0].b;
          if (dt > 0.12 && db >= 0) speedBps = db / dt;
        }
        const remBytes = totalBytes > 0 ? Math.max(0, totalBytes - downloadedBytes) : 0;
        const etaSec = speedBps > 8192 && remBytes > 0 ? Math.ceil(remBytes / speedBps) : 0;
        sendProg({
          phase: "downloading",
          percent: totalBytes > 0 ? Math.min(99, (downloadedBytes / totalBytes) * 100) : 0,
          downloadedMb: downloadedBytes / (1024 * 1024),
          totalMb: totalBytes > 0 ? totalBytes / (1024 * 1024) : 0,
          speedMbps: speedBps / (1024 * 1024),
          etaSec,
          source: label,
          threads
        });
      };
    };

    const downloadSingleStream = async (url, totalBytesHint, label) => {
      try { if (fs.existsSync(partExe)) fs.unlinkSync(partExe); } catch (_) {}
      const ctrl = new AbortController();
      let stallTm = setTimeout(() => ctrl.abort(new Error("Таймаут подключения")), 20000);
      const bumpStall = () => {
        clearTimeout(stallTm);
        stallTm = setTimeout(() => ctrl.abort(new Error("Соединение зависло")), 25000);
      };
      const ws = fs.createWriteStream(partExe);
      try {
        const resp = await fetch(url, { headers: { "User-Agent": ua }, redirect: "follow", signal: ctrl.signal });
        if (!resp.ok || !resp.body) throw new Error(`HTTP ${resp.status}`);
        const totalBytes = Number(resp.headers.get("content-length") || totalBytesHint || 0);
        const emit = makeSpeedTracker(totalBytes, label, 1);
        const reader = resp.body.getReader();
        let downloadedBytes = 0;
        while (true) {
          bumpStall();
          const { done, value } = await reader.read();
          if (done) break;
          if (value && value.length) {
            const okWrite = ws.write(Buffer.from(value.buffer, value.byteOffset, value.byteLength));
            if (!okWrite) await new Promise((res) => ws.once("drain", res));
            downloadedBytes += value.length;
            emit(downloadedBytes);
          }
        }
        emit(downloadedBytes, true);
        await new Promise((resolve, reject) => {
          ws.on("finish", resolve);
          ws.on("error", reject);
          ws.end();
        });
      } catch (e) {
        try { ws.destroy(); } catch (_) {}
        throw e;
      } finally {
        clearTimeout(stallTm);
      }
    };

    const downloadMultiRange = async (finalUrl, totalBytes, label) => {
      try { if (fs.existsSync(partExe)) fs.unlinkSync(partExe); } catch (_) {}
      const chunks = [];
      for (let start = 0; start < totalBytes; start += CHUNK_SIZE) {
        const end = Math.min(totalBytes - 1, start + CHUNK_SIZE - 1);
        chunks.push({ idx: chunks.length, start, end, doneBytes: 0 });
      }
      const workersCount = Math.min(CONCURRENCY, chunks.length);
      const emit = makeSpeedTracker(totalBytes, label, workersCount);
      let totalDownloaded = 0;
      let nextChunkIdx = 0;
      let fatalError = null;

      const fh = await fs.promises.open(partExe, "w");
      try {
        await fh.truncate(totalBytes);

        const fetchChunk = async (chunk) => {
          const expectedLen = chunk.end - chunk.start + 1;
          let lastErr = null;
          for (let attempt = 0; attempt < 3; attempt++) {
            if (fatalError) return;
            const ctrl = new AbortController();
            let stallTm = setTimeout(() => ctrl.abort(new Error("Таймаут чанка")), 15000);
            const bumpStall = () => {
              clearTimeout(stallTm);
              stallTm = setTimeout(() => ctrl.abort(new Error("Чанк завис")), 15000);
            };
            let written = 0;
            try {
              const resp = await fetch(finalUrl, {
                headers: {
                  "User-Agent": ua,
                  "Range": `bytes=${chunk.start}-${chunk.end}`
                },
                redirect: "follow",
                signal: ctrl.signal
              });
              if (resp.status !== 206 || !resp.body) {
                throw new Error(`Range HTTP ${resp.status}`);
              }
              const reader = resp.body.getReader();
              let writePos = chunk.start;
              while (true) {
                if (fatalError) {
                  try { await reader.cancel(); } catch (_) {}
                  return;
                }
                bumpStall();
                const { done, value } = await reader.read();
                if (done) break;
                if (value && value.length) {
                  const buf = Buffer.from(value.buffer, value.byteOffset, value.byteLength);
                  await fh.write(buf, 0, buf.length, writePos);
                  writePos += buf.length;
                  written += buf.length;
                  if (written > chunk.doneBytes) {
                    totalDownloaded += written - chunk.doneBytes;
                    chunk.doneBytes = written;
                    emit(totalDownloaded);
                  }
                }
              }
              if (written !== expectedLen) {
                throw new Error(`Неполный чанк (${written}/${expectedLen})`);
              }
              return;
            } catch (e) {
              lastErr = e;
              if (attempt < 2) {
                await new Promise((r) => setTimeout(r, 400 * (attempt + 1)));
              }
            } finally {
              clearTimeout(stallTm);
            }
          }
          throw lastErr || new Error("Ошибка загрузки фрагмента");
        };

        const worker = async () => {
          while (!fatalError) {
            const i = nextChunkIdx++;
            if (i >= chunks.length) return;
            try {
              await fetchChunk(chunks[i]);
            } catch (e) {
              fatalError = e;
              return;
            }
          }
        };

        await Promise.all(Array.from({ length: workersCount }, () => worker()));
        if (fatalError) throw fatalError;
        emit(totalBytes, true);
      } finally {
        try { await fh.close(); } catch (_) {}
      }
    };

    let lastError = null;
    for (const src of sources) {
      if (!src || !src.url) continue;
      try {
        const headCtrl = new AbortController();
        const headTm = setTimeout(() => headCtrl.abort(), src.isMirror ? 7000 : 12000);
        let headResp = null;
        try {
          headResp = await fetch(src.url, {
            method: "HEAD",
            headers: { "User-Agent": ua },
            redirect: "follow",
            signal: headCtrl.signal
          });
        } finally {
          clearTimeout(headTm);
        }

        if (!headResp || !headResp.ok) {
          throw new Error(`${src.label}: HTTP ${headResp ? headResp.status : "network"}`);
        }
        const finalUrl = headResp.url || src.url;
        const totalBytes = Number(headResp.headers.get("content-length") || (src.isMirror ? 0 : expectedSize) || 0);
        const acceptsRanges = /bytes/i.test(String(headResp.headers.get("accept-ranges") || ""));

        // Для РФ-зеркала строго проверяем, что файл нужной версии и совпадает по размеру с релизом
        if (src.isMirror) {
          if (totalBytes < 20 * 1024 * 1024) throw new Error("РФ-зеркало: файл отсутствует");
          if (expectedSize > 0 && Math.abs(totalBytes - expectedSize) > Math.max(512 * 1024, expectedSize * 0.05)) {
            throw new Error("РФ-зеркало: несоответствие размера версии");
          }
        }

        if (acceptsRanges && totalBytes >= 8 * 1024 * 1024) {
          try {
            await downloadMultiRange(finalUrl, totalBytes, src.label);
            return { ok: true, source: src.label };
          } catch (multiErr) {
            addBreadcrumb("update:multi-fallback", `${src.label}: ${multiErr && multiErr.message ? multiErr.message : String(multiErr)}`);
            // Если многопоточная загрузка дала сбой на этом источнике — пробуем 1 поток перед сменой источника
            await downloadSingleStream(finalUrl, totalBytes, src.label);
            return { ok: true, source: src.label };
          }
        } else {
          await downloadSingleStream(finalUrl, totalBytes || expectedSize, src.label);
          return { ok: true, source: src.label };
        }
      } catch (err) {
        lastError = err;
        addBreadcrumb("update:src-fail", `${src.label}: ${err && err.message ? err.message : String(err)}`);
      }
    }
    throw lastError || new Error("Не удалось скачать обновление ни с одного источника.");
  }

  async function downloadAndInstallAppUpdate() {
    if (updateDownloadRunning) return { ok: false, error: "Обновление уже скачивается..." };
    if (!latestAvailableUpdate || !latestAvailableUpdate.downloadUrl) {
      return { ok: false, error: "В релизе не найден файл .exe для автоустановки." };
    }
    updateDownloadRunning = true;
    const sendProg = (payload) => {
      try {
        if (updateWin && !updateWin.isDestroyed()) updateWin.webContents.send("update-progress", payload);
      } catch (_) {}
    };

    try {
      const targetExe = getRealExePath();
      const targetDir = path.dirname(targetExe);
      const isInstallerAsset = /setup|install/i.test(String(latestAvailableUpdate.assetName || "")) || !process.env.PORTABLE_EXECUTABLE_FILE;
      let tempExe = "";
      if (isInstallerAsset) {
        let downloadsDir = "";
        try { downloadsDir = app.getPath("downloads"); } catch (_) {}
        if (!downloadsDir || !fs.existsSync(downloadsDir)) downloadsDir = path.join(os.homedir(), "Downloads");
        try {
          fs.mkdirSync(downloadsDir, { recursive: true });
          fs.accessSync(downloadsDir, fs.constants.W_OK);
          tempExe = path.join(downloadsDir, `Vektor-AI-Setup-v${latestAvailableUpdate.version}.exe`);
        } catch (_) {
          tempExe = path.join(os.tmpdir(), `Vektor-AI-Setup-v${latestAvailableUpdate.version}.exe`);
        }
      } else {
        tempExe = path.join(targetDir, `Vektor-AI-v${latestAvailableUpdate.version}.new.exe`);
        try {
          fs.accessSync(targetDir, fs.constants.W_OK);
        } catch (_) {
          tempExe = path.join(os.tmpdir(), `Vektor-AI-v${latestAvailableUpdate.version}.new.exe`);
        }
      }

      const partExe = `${tempExe}.part`;
      const downloadSources = [];
      if (RU_MIRROR_BASE_URL && isInstallerAsset && latestAvailableUpdate.version) {
        downloadSources.push({
          label: "РФ-зеркало",
          url: `${RU_MIRROR_BASE_URL.replace(/\/+$/, "")}/Vektor-AI-Setup-v${latestAvailableUpdate.version}.exe`,
          isMirror: true
        });
      }
      downloadSources.push({
        label: "GitHub",
        url: latestAvailableUpdate.downloadUrl,
        isMirror: false
      });

      await downloadUpdateFileFast(downloadSources, partExe, Number(latestAvailableUpdate.assetSize || 0), sendProg);

      const st = fs.statSync(partExe);
      // Проверяем размер и PE-заголовок MZ, чтобы никогда не запускать битый файл
      let isValidPe = false;
      try {
        const fd = fs.openSync(partExe, "r");
        const hdr = Buffer.alloc(2);
        fs.readSync(fd, hdr, 0, 2, 0);
        fs.closeSync(fd);
        isValidPe = hdr[0] === 0x4D && hdr[1] === 0x5A;
      } catch (_) {}
      if (st.size < 20 * 1024 * 1024 || !isValidPe) {
        try { fs.unlinkSync(partExe); } catch (_) {}
        throw new Error("Скачанный файл повреждён или не является установщиком.");
      }
      try { if (fs.existsSync(tempExe)) fs.unlinkSync(tempExe); } catch (_) {}
      fs.renameSync(partExe, tempExe);

      sendProg({ phase: "installing", percent: 100, installerPath: tempExe });

      // Сохраняем путь к скачанному установщику для кнопок «Запустить установку» / «Показать в Загрузках»
      lastDownloadedUpdatePath = tempExe;

      // Помечаем, что идёт обновление — после установки новая версия автоматически откроет вкладку «Что нового»
      try {
        getAppConfig().justUpdatedFrom = app.getVersion();
        saveConfigSync();
        flushPendingDiskWritesSync();
      } catch (_) {}

      // Удаляем старые копии установщика в «Загрузках», чтобы не копился мусор
      try {
        const dlDir = path.dirname(tempExe);
        const curBase = path.basename(tempExe).toLowerCase();
        for (const f of fs.readdirSync(dlDir)) {
          if (/^(?:Vektor-AI|DeepSeek-Assistant)-Setup.*\.exe$/i.test(f) && f.toLowerCase() !== curBase) {
            try { fs.unlinkSync(path.join(dlDir, f)); } catch (_) {}
          }
        }
      } catch (_) {}

      // Открываем красивый графический установщик напрямую через родной ShellExecute Windows (без скрытых скриптов!)
      // Окно обновления при этом остаётся открытым с кнопками «Запустить установку» и «Показать в Загрузках»,
      // а сам установщик корректно закроет старую версию в момент нажатия «Установить».
      let autoLaunched = false;
      try {
        const openErr = await shell.openPath(tempExe);
        autoLaunched = !openErr;
      } catch (_) {
        autoLaunched = false;
      }

      sendProg({ phase: "ready", percent: 100, installerPath: tempExe, autoLaunched });
      return { ok: true, installerPath: tempExe, autoLaunched };
    } catch (err) {
      return { ok: false, error: (err && err.message) || "Ошибка скачивания обновления" };
    } finally {
      updateDownloadRunning = false;
    }
  }

  function openLogsFolder() {
    try {
      const dir = getLogsDir();
      fs.mkdirSync(dir, { recursive: true });
      shell.openPath(dir);
    } catch (_) {}
  }

  return {
    compareSemver,
    openUpdateWindow,
    sameMajorMinor,
    checkForAppUpdates,
    downloadAndInstallAppUpdate,
    openLogsFolder,
    getLatestAvailableUpdate: () => latestAvailableUpdate,
    getLastDownloadedUpdatePath: () => lastDownloadedUpdatePath
  };
}

module.exports = { createAppUpdater };
