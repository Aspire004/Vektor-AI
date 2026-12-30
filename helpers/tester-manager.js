"use strict";

// helpers/tester-manager.js — Менеджер версий тестеров, синхронизация с релеем/GitHub
// и прямой чат «Разработчик <-> Тестер».
const path = require("path");
const os = require("os");
const crypto = require("crypto");
const { app, BrowserWindow, screen, net } = require("electron");

function createTesterManager(ctx) {
  const {
    appDir,
    GITHUB_LOGS_REPO,
    GITHUB_RELEASES_REPO,
    IS_DEV_LOG_RECEIVER,
    getAppConfig,
    getTray,
    getExtPingsByBrowser,
    setLastWorkingRelay,
    compareSemver,
    getAssetPath,
    getGitHubLogsToken,
    getRelayApiUrl,
    getRelayApiUrls,
    getTesterMachineTag,
    redactSecrets,
    saveConfig,
    stripNativeWindowFrame,
    bringWindowAboveEverything,
    updateTrayMenu
  } = ctx;

  let testerManagerWin = null;
  let devChatWin = null;
  let latestPublishedReleaseCache = { version: "", updatedAt: 0 };
  let devUnreadCountTotal = 0;
  let devNotifiedMsgIds = new Set();
  let testerUnreadCount = 0;
  let testerNotifiedMsgIds = new Set();

  function getStableTesterId() {
    if (getAppConfig().testerId && typeof getAppConfig().testerId === "string" && /^user_[a-f0-9]{8,24}$/i.test(getAppConfig().testerId.trim())) {
      return getAppConfig().testerId.trim();
    }
    const tag = getTesterMachineTag();
    getAppConfig().testerId = tag;
    saveConfig();
    return tag;
  }

  function getStableTesterSecret() {
    if (getAppConfig().testerChatSecret && typeof getAppConfig().testerChatSecret === "string" && getAppConfig().testerChatSecret.trim().length >= 32) {
      return getAppConfig().testerChatSecret.trim();
    }
    const sec = crypto.randomBytes(24).toString("hex");
    getAppConfig().testerChatSecret = sec;
    saveConfig();
    return sec;
  }

  function buildRelayRequestUrl(base, endpoint) {
    const cleanBase = String(base || "").trim().replace(/\/+$/, "");
    const ep = String(endpoint || "/");
    // Yandex Cloud Functions прямой Invoke URL (https://functions.yandexcloud.net/<id>) не принимает суффикс пути — передаём route в query
    if (/functions\.yandexcloud\.net/i.test(cleanBase)) {
      const qIdx = ep.indexOf("?");
      const routePath = qIdx >= 0 ? ep.slice(0, qIdx) : ep;
      const extraQs = qIdx >= 0 ? ep.slice(qIdx + 1) : "";
      const sep = cleanBase.includes("?") ? "&" : "?";
      return `${cleanBase}${sep}route=${encodeURIComponent(routePath)}${extraQs ? `&${extraQs}` : ""}`;
    }
    return `${cleanBase}${ep}`;
  }

  async function relayFetchJson(endpoint, { method = "GET", body = null, timeoutMs = 15000 } = {}) {
    const urls = getRelayApiUrls();
    if (!urls.length) return { ok: false, error: "Сервер связи не настроен" };

    const bodyStr = body !== null ? JSON.stringify(body) : null;
    const useNetFetch = typeof net !== "undefined" && net && typeof net.fetch === "function";

    const attemptSingle = async (base, viaNetFetch) => {
      const ctrl = new AbortController();
      const tm = setTimeout(() => ctrl.abort(), timeoutMs);
      try {
        const headers = {
          "User-Agent": `VektorAI/${app.getVersion()}`,
          "X-User-Secret": getStableTesterSecret()
        };
        const opts = { method, cache: "no-store", headers, signal: ctrl.signal };
        if (bodyStr !== null) {
          headers["Content-Type"] = "application/json";
          opts.body = bodyStr;
        }
        const fn = viaNetFetch ? net.fetch.bind(net) : fetch;
        const r = await fn(buildRelayRequestUrl(base, endpoint), opts);
        clearTimeout(tm);
        const j = await r.json().catch(() => null);
        return { ok: true, status: r.status, responseOk: r.ok, json: j };
      } catch (err) {
        clearTimeout(tm);
        const causeCode = (err && err.cause && err.cause.code) ? String(err.cause.code) : "";
        const rawMsg = (err && err.name === "AbortError")
          ? "Таймаут соединения"
          : ((err && err.message) || "Ошибка сети");
        return {
          ok: false,
          error: causeCode ? `${rawMsg} (${causeCode})` : rawMsg,
          isAbort: Boolean(err && err.name === "AbortError")
        };
      }
    };

    let lastErr = { ok: false, error: "Ошибка сети" };
    let primaryHttpErr = null;

    for (let i = 0; i < urls.length; i++) {
      const base = urls[i];
      // Сначала пробуем через Electron net.fetch (HTTP/2, системный прокси Windows, стабильная передача больших POST),
      // при сетевом обрыве делаем повтор через стандартный Node fetch
      const transports = useNetFetch ? [true, false] : [false, false];
      for (let tIdx = 0; tIdx < transports.length; tIdx++) {
        if (tIdx > 0) await new Promise((r) => setTimeout(r, 450));
        const res = await attemptSingle(base, transports[tIdx]);
        if (res.ok) {
          if (res.status >= 500) {
            const errObj = (res.json && typeof res.json === "object")
              ? { ...res.json, status: res.status }
              : { ok: false, status: res.status, error: `Ошибка сервера (HTTP ${res.status})` };
            if (i === 0 && !primaryHttpErr) primaryHttpErr = errObj;
            lastErr = errObj;
            break; // переходим к резервному релею
          }
          setLastWorkingRelay(base, Date.now());
          if (res.json && typeof res.json === "object") return res.json;
          return { ok: res.responseOk, status: res.status, error: `HTTP ${res.status}` };
        } else {
          lastErr = { ok: false, error: res.error || "Ошибка сети" };
          if (res.isAbort) break;
        }
      }
    }
    // Не затираем осмысленную ошибку основного РФ-релея на "fetch failed" от заблокированного резервного релея
    if (primaryHttpErr && /fetch failed/i.test(String(lastErr.error || ""))) {
      return primaryHttpErr;
    }
    return lastErr;
  }

  function getDefaultTesterDisplayName() {
    return getStableTesterId();
  }

  async function ghReadJsonFile(remotePath) {
    const token = getGitHubLogsToken();
    if (!token || !GITHUB_LOGS_REPO) return { exists: false, data: null, sha: "" };
    const encPath = remotePath.split("/").map(encodeURIComponent).join("/");
    const url = `https://api.github.com/repos/${GITHUB_LOGS_REPO}/contents/${encPath}?t=${Date.now()}`;
    const ctrl = new AbortController();
    const tm = setTimeout(() => ctrl.abort(), 9000);
    try {
      const r = await fetch(url, {
        cache: "no-store",
        headers: {
          "User-Agent": `VektorAI/${app.getVersion()}`,
          "Accept": "application/vnd.github+json",
          "Authorization": `Bearer ${token}`
        },
        signal: ctrl.signal
      });
      clearTimeout(tm);
      if (r.status === 404) return { exists: false, data: null, sha: "" };
      if (!r.ok) return { exists: false, data: null, sha: "", error: `HTTP ${r.status}` };
      const j = await r.json().catch(() => null);
      if (!j || !j.content) return { exists: false, data: null, sha: (j && j.sha) || "" };
      const raw = Buffer.from(String(j.content).replace(/\s+/g, ""), "base64").toString("utf8");
      const parsed = JSON.parse(raw);
      return { exists: true, data: parsed, sha: j.sha || "" };
    } catch (err) {
      clearTimeout(tm);
      return { exists: false, data: null, sha: "", error: (err && err.message) || "network" };
    }
  }

  async function ghWriteJsonFile(remotePath, dataObj, commitMessage, knownSha = "") {
    const token = getGitHubLogsToken();
    if (!token || !GITHUB_LOGS_REPO) return { ok: false, error: "Нет токена" };
    const encPath = remotePath.split("/").map(encodeURIComponent).join("/");
    const url = `https://api.github.com/repos/${GITHUB_LOGS_REPO}/contents/${encPath}`;
    const headers = {
      "User-Agent": `VektorAI/${app.getVersion()}`,
      "Accept": "application/vnd.github+json",
      "Authorization": `Bearer ${token}`,
      "Content-Type": "application/json"
    };

    let sha = knownSha;
    if (!sha) {
      const existing = await ghReadJsonFile(remotePath);
      if (existing && existing.sha) sha = existing.sha;
    }

    const body = {
      message: commitMessage || `update ${remotePath}`,
      content: Buffer.from(JSON.stringify(dataObj, null, 2), "utf8").toString("base64")
    };
    if (sha) body.sha = sha;

    const ctrl = new AbortController();
    const tm = setTimeout(() => ctrl.abort(), 11000);
    try {
      const r = await fetch(url, { method: "PUT", headers, body: JSON.stringify(body), signal: ctrl.signal });
      clearTimeout(tm);
      if (r.ok) {
        const j = await r.json().catch(() => null);
        return { ok: true, sha: (j && j.content && j.content.sha) || "" };
      }
      return { ok: false, status: r.status, error: `HTTP ${r.status}` };
    } catch (err) {
      clearTimeout(tm);
      return { ok: false, error: (err && err.message) || "network" };
    }
  }

  async function ghDeleteFile(remotePath, commitMessage, knownSha = "") {
    const token = getGitHubLogsToken();
    if (!token || !GITHUB_LOGS_REPO) return { ok: false, error: "Нет токена" };
    const encPath = remotePath.split("/").map(encodeURIComponent).join("/");
    const url = `https://api.github.com/repos/${GITHUB_LOGS_REPO}/contents/${encPath}`;
    const headers = {
      "User-Agent": `VektorAI/${app.getVersion()}`,
      "Accept": "application/vnd.github+json",
      "Authorization": `Bearer ${token}`,
      "Content-Type": "application/json"
    };

    let sha = knownSha;
    if (!sha) {
      const existing = await ghReadJsonFile(remotePath);
      if (!existing || !existing.sha) return { ok: true, skipped: true };
      sha = existing.sha;
    }

    const ctrl = new AbortController();
    const tm = setTimeout(() => ctrl.abort(), 11000);
    try {
      const r = await fetch(url, {
        method: "DELETE",
        headers,
        body: JSON.stringify({ message: commitMessage || `delete ${remotePath}`, sha }),
        signal: ctrl.signal
      });
      clearTimeout(tm);
      if (r.ok || r.status === 404) return { ok: true };
      return { ok: false, status: r.status, error: `HTTP ${r.status}` };
    } catch (err) {
      clearTimeout(tm);
      return { ok: false, error: (err && err.message) || "network" };
    }
  }

  async function ghWriteBinaryFile(remotePath, base64Content, commitMessage) {
    const token = getGitHubLogsToken();
    if (!token || !GITHUB_LOGS_REPO) return { ok: false, error: "Нет токена" };
    const encPath = remotePath.split("/").map(encodeURIComponent).join("/");
    const url = `https://api.github.com/repos/${GITHUB_LOGS_REPO}/contents/${encPath}`;
    const ctrl = new AbortController();
    const tm = setTimeout(() => ctrl.abort(), 20000);
    try {
      const r = await fetch(url, {
        method: "PUT",
        headers: {
          "User-Agent": `VektorAI/${app.getVersion()}`,
          "Accept": "application/vnd.github+json",
          "Authorization": `Bearer ${token}`,
          "Content-Type": "application/json"
        },
        body: JSON.stringify({
          message: commitMessage || `upload ${remotePath}`,
          content: String(base64Content || "").replace(/\s+/g, "")
        }),
        signal: ctrl.signal
      });
      clearTimeout(tm);
      if (r.ok) {
        const j = await r.json().catch(() => null);
        return { ok: true, sha: (j && j.content && j.content.sha) || "" };
      }
      return { ok: false, status: r.status, error: `HTTP ${r.status}` };
    } catch (err) {
      clearTimeout(tm);
      return { ok: false, error: (err && err.message) || "network" };
    }
  }

  async function ghReadBinaryFile(remotePath) {
    const token = getGitHubLogsToken();
    if (!token || !GITHUB_LOGS_REPO) return { ok: false, error: "Нет токена" };
    if (!/^testers\/[a-zA-Z0-9_-]+\/files\/[a-zA-Z0-9._-]+$/.test(String(remotePath || ""))) {
      return { ok: false, error: "Некорректный путь вложения" };
    }
    const encPath = remotePath.split("/").map(encodeURIComponent).join("/");
    const url = `https://api.github.com/repos/${GITHUB_LOGS_REPO}/contents/${encPath}`;
    const headers = {
      "User-Agent": `VektorAI/${app.getVersion()}`,
      "Accept": "application/vnd.github+json",
      "Authorization": `Bearer ${token}`
    };
    const ctrl = new AbortController();
    const tm = setTimeout(() => ctrl.abort(), 15000);
    try {
      const r = await fetch(url, { cache: "no-store", headers, signal: ctrl.signal });
      clearTimeout(tm);
      if (!r.ok) return { ok: false, error: `HTTP ${r.status}` };
      const j = await r.json().catch(() => null);
      if (j && j.content) {
        return { ok: true, base64: String(j.content).replace(/\s+/g, "") };
      }
      if (j && j.sha) {
        const rb = await fetch(`https://api.github.com/repos/${GITHUB_LOGS_REPO}/git/blobs/${j.sha}`, {
          cache: "no-store",
          headers,
          signal: AbortSignal.timeout(15000)
        });
        if (rb.ok) {
          const bj = await rb.json().catch(() => null);
          if (bj && bj.content) return { ok: true, base64: String(bj.content).replace(/\s+/g, "") };
        }
      }
      return { ok: false, error: "Пустой файл" };
    } catch (err) {
      clearTimeout(tm);
      return { ok: false, error: (err && err.message) || "network" };
    }
  }

  async function deleteTesterFromRemote(testerId) {
    if (!IS_DEV_LOG_RECEIVER) return { ok: false, error: "Доступно только разработчику" };
    const tid = String(testerId || "").trim();
    if (!tid || /[\\/]|\.\./.test(tid)) return { ok: false, error: "Некорректный ID тестера" };

    let deletedFiles = 0;
    const targets = [`testers/${tid}/status.json`, `testers/${tid}/chat.json`];

    // Также удаляем загруженные вложения пользователя из testers/<tid>/files/
    try {
      const token = getGitHubLogsToken();
      const encDir = `testers/${tid}/files`.split("/").map(encodeURIComponent).join("/");
      const rDir = await fetch(`https://api.github.com/repos/${GITHUB_LOGS_REPO}/contents/${encDir}`, {
        cache: "no-store",
        headers: {
          "User-Agent": `VektorAI/${app.getVersion()}`,
          "Accept": "application/vnd.github+json",
          "Authorization": `Bearer ${token}`
        },
        signal: AbortSignal.timeout(7000)
      });
      if (rDir.ok) {
        const list = await rDir.json().catch(() => null);
        if (Array.isArray(list)) {
          for (const f of list) {
            if (f && f.path && f.sha) {
              await ghDeleteFile(f.path, `remove attachment ${tid}`, f.sha);
              deletedFiles += 1;
            }
          }
        }
      }
    } catch (_) {}

    for (const remotePath of targets) {
      const res = await ghDeleteFile(remotePath, `remove tester ${tid}`);
      if (!res.ok) return { ok: false, error: res.error || `Не удалось удалить ${remotePath}` };
      if (!res.skipped) deletedFiles += 1;
    }

    try {
      const curNicks = await ghReadJsonFile("testers/_nicknames.json");
      if (curNicks.exists && curNicks.data && typeof curNicks.data === "object" && Object.prototype.hasOwnProperty.call(curNicks.data, tid)) {
        const nextMap = { ...curNicks.data };
        delete nextMap[tid];
        await ghWriteJsonFile("testers/_nicknames.json", nextMap, `remove nickname for ${tid}`, curNicks.sha || "");
      }
    } catch (_) {}

    if (getAppConfig().testerNicknames && Object.prototype.hasOwnProperty.call(getAppConfig().testerNicknames, tid)) {
      delete getAppConfig().testerNicknames[tid];
    }
    if (getAppConfig().devChatReadIds && Object.prototype.hasOwnProperty.call(getAppConfig().devChatReadIds, tid)) {
      delete getAppConfig().devChatReadIds[tid];
    }
    saveConfig();
    return { ok: true, deletedFiles };
  }

  async function getLatestPublishedVersion(force = false) {
    const TTL = 5 * 60 * 1000;
    if (!force && latestPublishedReleaseCache.version && Date.now() - latestPublishedReleaseCache.updatedAt < TTL) {
      return latestPublishedReleaseCache.version;
    }
    try {
      const ctrl = new AbortController();
      const tm = setTimeout(() => ctrl.abort(), 7000);
      const resp = await fetch(`https://api.github.com/repos/${GITHUB_RELEASES_REPO}/releases/latest`, {
        cache: "no-store",
        headers: { "User-Agent": `VektorAI/${app.getVersion()}`, "Accept": "application/vnd.github+json" },
        signal: ctrl.signal
      });
      clearTimeout(tm);
      if (resp.ok) {
        const rel = await resp.json().catch(() => null);
        if (rel && rel.tag_name) {
          const v = String(rel.tag_name).replace(/^v/i, "").trim();
          latestPublishedReleaseCache = { version: v, updatedAt: Date.now(), fromGithub: true };
          return v;
        }
      }
    } catch (_) {}
    return latestPublishedReleaseCache.version || app.getVersion();
  }

  const CHAT_FIRST_MSG_MAX_LEN = 200;
  const CHAT_ALLOWED_MSG_MAX_LEN = 2000;
  const CHAT_MAX_ATTACHMENT_BYTES = 1024 * 1024; // 1 МБ
  const CHAT_MAX_VIDEO_SEC = 20;
  const CHAT_MAX_ATTACHMENTS_PER_USER = 25;
  const CHAT_MIN_SEND_INTERVAL_MS = 4000;
  const CHAT_BLOCKED_EXT_RE = /\.(?:exe|bat|cmd|com|msi|msp|ps1|psm1|vbs|vbe|js|jse|wsf|wsh|scr|pif|cpl|hta|reg|lnk|dll|sys|jar)$/i;
  let lastTesterChatSendAt = 0;

  function normalizeChatStatus(raw) {
    const s = String(raw || "").trim().toLowerCase();
    if (s === "allowed" || s === "muted" || s === "blocked") return s;
    return "pending";
  }

  let heartbeatRetryTimer = null;
  let heartbeatRetryAttempt = 0;

  function scheduleHeartbeatRetry(force = false) {
    if (IS_DEV_LOG_RECEIVER) return;
    if (!force && getAppConfig().autoSendErrorLogs === false) return;
    if (heartbeatRetryTimer) return;
    // Быстрые повторы при сбое: 30с -> 30с -> 30с -> 60с -> 120с (вместо ожидания 10 минут)
    const delays = [30000, 30000, 30000, 60000, 120000];
    if (heartbeatRetryAttempt >= delays.length) return;
    const delayMs = delays[heartbeatRetryAttempt++];
    heartbeatRetryTimer = setTimeout(() => {
      heartbeatRetryTimer = null;
      pushTesterHeartbeat(force);
    }, delayMs);
  }

  async function pushTesterHeartbeat(force = false, { resetRetry = false } = {}) {
    if (IS_DEV_LOG_RECEIVER) return false;
    if (!force && getAppConfig().autoSendErrorLogs === false) return false;
    if (resetRetry) {
      heartbeatRetryAttempt = 0;
      if (heartbeatRetryTimer) { clearTimeout(heartbeatRetryTimer); heartbeatRetryTimer = null; }
    }
    try {
      const testerId = getStableTesterId();
      const now = Date.now();
      const connectedBrowsers = [];
      for (const [bid, p] of getExtPingsByBrowser().entries()) {
        if (p && now - p.at < 60000) connectedBrowsers.push(`${bid}@v${p.version || "?"}`);
      }
      const statusObj = {
        testerId,
        defaultName: getDefaultTesterDisplayName(),
        version: app.getVersion(),
        prevVersion: String(getAppConfig().versionUpdatedFrom || ""),
        updatedAt: String(getAppConfig().versionUpdatedAt || new Date().toISOString()),
        lastSeenAt: new Date().toISOString(),
        os: `${os.platform()} ${os.release()} (${os.arch()})`,
        theme: getAppConfig().theme || "aurora",
        gpuSafeMode: Boolean(getAppConfig().disableHardwareAcceleration),
        extBrowsers: connectedBrowsers
      };
      let ok = false;
      if (getRelayApiUrl()) {
        const res = await relayFetchJson("/v1/heartbeat", { method: "POST", body: statusObj, timeoutMs: 15000 });
        ok = Boolean(res && res.ok);
      } else {
        const res = await ghWriteJsonFile(`testers/${testerId}/status.json`, statusObj, `status: ${testerId} v${app.getVersion()}`);
        ok = Boolean(res && res.ok);
      }
      if (ok) {
        heartbeatRetryAttempt = 0;
        if (heartbeatRetryTimer) { clearTimeout(heartbeatRetryTimer); heartbeatRetryTimer = null; }
        return true;
      }
      scheduleHeartbeatRetry(force);
      return false;
    } catch (_) {
      scheduleHeartbeatRetry(force);
      return false;
    }
  }

  async function setTesterChatStatus(testerId, nextStatus) {
    if (!IS_DEV_LOG_RECEIVER) return { ok: false, error: "Доступно только разработчику" };
    const tid = String(testerId || "").trim();
    const status = normalizeChatStatus(nextStatus);
    if (!tid || /[\\/]|\.\./.test(tid)) return { ok: false, error: "Некорректный ID" };
    const remotePath = `testers/${tid}/chat.json`;
    for (let attempt = 0; attempt < 2; attempt++) {
      const cur = await ghReadJsonFile(remotePath);
      const list = cur.exists && Array.isArray(cur.data && cur.data.messages) ? cur.data.messages.slice() : [];
      const payload = {
        testerId: tid,
        secretHash: (cur.data && cur.data.secretHash) || undefined,
        status,
        updatedAt: new Date().toISOString(),
        messages: list
      };
      const wr = await ghWriteJsonFile(remotePath, payload, `chat-status(${status}): ${tid}`, cur.sha || "");
      if (wr.ok) {
        if ((status === "muted" || status === "blocked") && list.length) {
          getAppConfig().devChatReadIds = getAppConfig().devChatReadIds || {};
          getAppConfig().devChatReadIds[tid] = list[list.length - 1].id;
          saveConfig();
        }
        return { ok: true, status, messages: list };
      }
      if (wr.status !== 409) return { ok: false, error: wr.error || "Ошибка обновления статуса" };
    }
    return { ok: false, error: "Конфликт записи, повторите" };
  }

  async function appendChatMessage(testerId, fromRole, text, attachment = null) {
    const isDev = fromRole === "dev";
    if (isDev && !IS_DEV_LOG_RECEIVER) return { ok: false, error: "Доступно только разработчику" };
    if (!testerId) return { ok: false, error: "Не указан ID чата" };

    if (!isDev) {
      const nowMs = Date.now();
      if (nowMs - lastTesterChatSendAt < CHAT_MIN_SEND_INTERVAL_MS) {
        return { ok: false, error: "Слишком частая отправка — подождите пару секунд." };
      }
      if (getRelayApiUrl()) {
        const r = await relayFetchJson("/v1/chat/send", {
          method: "POST",
          body: {
            testerId,
            text: redactSecrets(String(text || "").trim()),
            attachment: attachment && attachment.base64 && attachment.name ? attachment : null
          },
          timeoutMs: 35000
        });
        if (r && r.ok && r.message && r.message.id) {
          lastTesterChatSendAt = Date.now();
          getAppConfig().testerChatReadId = r.message.id;
          saveConfig();
        }
        return r || { ok: false, error: "Ошибка отправки" };
      }
    }

    let cleanText = redactSecrets(String(text || "").trim());
    const hasAtt = Boolean(attachment && attachment.base64 && attachment.name);
    if (!cleanText && !hasAtt) return { ok: false, error: "Пустое сообщение" };

    const remotePath = `testers/${testerId}/chat.json`;
    const msgId = `m_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;

    for (let attempt = 0; attempt < 2; attempt++) {
      const cur = await ghReadJsonFile(remotePath);
      const list = cur.exists && Array.isArray(cur.data && cur.data.messages) ? cur.data.messages.slice() : [];
      const chatStatus = normalizeChatStatus(cur.data && cur.data.status);

      if (!isDev) {
        if (chatStatus === "blocked") {
          return { ok: false, chatStatus, error: "Разработчик запретил отправку сообщений в этом чате." };
        }
        const testerMsgCount = list.filter((m) => m && m.from === "tester").length;
        if (chatStatus !== "allowed") {
          if (testerMsgCount >= 1) {
            return {
              ok: false,
              chatStatus,
              error: "Первое сообщение уже отправлено. Дальнейшая переписка откроется, если разработчик одобрит диалог."
            };
          }
          if (hasAtt) {
            return {
              ok: false,
              chatStatus,
              error: "Отправка файлов и медиа доступна только после одобрения диалога разработчиком."
            };
          }
          if (cleanText.length > CHAT_FIRST_MSG_MAX_LEN) {
            return {
              ok: false,
              chatStatus,
              error: `Первое сообщение не может превышать ${CHAT_FIRST_MSG_MAX_LEN} символов.`
            };
          }
        } else {
          cleanText = cleanText.slice(0, CHAT_ALLOWED_MSG_MAX_LEN);
        }
      } else {
        cleanText = cleanText.slice(0, 3500);
      }

      let uploadedAtt = null;
      if (hasAtt && !isDev) {
        const attCount = list.filter((m) => m && m.attachment).length;
        if (attCount >= CHAT_MAX_ATTACHMENTS_PER_USER) {
          return { ok: false, chatStatus, error: `Достигнут лимит вложений в этом чате (${CHAT_MAX_ATTACHMENTS_PER_USER}).` };
        }
        const rawName = path.basename(String(attachment.name || "file")).replace(/[^a-zA-Z0-9._-]/g, "_").slice(0, 64) || "file.bin";
        if (CHAT_BLOCKED_EXT_RE.test(rawName)) {
          return { ok: false, chatStatus, error: "Исполняемые файлы (.exe, .bat, .ps1, .js и др.) запрещены из соображений безопасности." };
        }
        const b64Clean = String(attachment.base64 || "").replace(/^data:[^;]+;base64,/, "").replace(/\s+/g, "");
        const byteSize = Math.floor((b64Clean.length * 3) / 4);
        if (byteSize <= 0 || byteSize > CHAT_MAX_ATTACHMENT_BYTES) {
          return { ok: false, chatStatus, error: "Размер файла превышает лимит 1 МБ." };
        }
        const mime = String(attachment.mime || "application/octet-stream").slice(0, 80);
        const kind = mime.startsWith("image/") ? "image" : (mime.startsWith("video/") ? "video" : "file");
        const dur = Number(attachment.durationSec || 0);
        if (kind === "video" && (!Number.isFinite(dur) || dur <= 0 || dur > CHAT_MAX_VIDEO_SEC + 0.5)) {
          return { ok: false, chatStatus, error: `Видео должно быть не длиннее ${CHAT_MAX_VIDEO_SEC} секунд (и до 1 МБ).` };
        }
        const attRemotePath = `testers/${testerId}/files/${msgId}_${rawName}`;
        const up = await ghWriteBinaryFile(attRemotePath, b64Clean, `chat-file: ${testerId}`);
        if (!up.ok) return { ok: false, chatStatus, error: up.error || "Не удалось загрузить файл" };
        uploadedAtt = {
          name: rawName,
          mime,
          size: byteSize,
          kind,
          durationSec: kind === "video" ? Math.round(dur) : 0,
          remotePath: attRemotePath
        };
      }

      const msg = {
        id: msgId,
        from: isDev ? "dev" : "tester",
        text: cleanText,
        at: new Date().toISOString()
      };
      if (uploadedAtt) msg.attachment = uploadedAtt;

      if (!list.some((x) => x && x.id === msg.id)) list.push(msg);
      const trimmed = list.slice(-150);
      const payload = {
        testerId,
        secretHash: (cur.data && cur.data.secretHash) || undefined,
        status: chatStatus,
        updatedAt: msg.at,
        messages: trimmed
      };
      const wr = await ghWriteJsonFile(remotePath, payload, `chat(${msg.from}): ${testerId}`, cur.sha || "");
      if (wr.ok) {
        if (isDev) {
          getAppConfig().devChatReadIds = getAppConfig().devChatReadIds || {};
          getAppConfig().devChatReadIds[testerId] = msg.id;
          saveConfig();
        } else {
          lastTesterChatSendAt = Date.now();
          getAppConfig().testerChatReadId = msg.id;
          saveConfig();
        }
        return { ok: true, chatStatus, message: msg, messages: trimmed };
      }
      if (wr.status !== 409) return { ok: false, chatStatus, error: wr.error || "Не удалось отправить сообщение" };
    }
    return { ok: false, error: "Конфликт записи, попробуйте ещё раз" };
  }

  async function fetchAllTestersOverview(forceRelease = false) {
    const token = getGitHubLogsToken();
    if (!token || !GITHUB_LOGS_REPO) return { ok: false, testers: [], latestRelease: app.getVersion() };
    try {
      const [latestRelease, nickRes] = await Promise.all([
        getLatestPublishedVersion(forceRelease),
        ghReadJsonFile("testers/_nicknames.json")
      ]);
      const remoteNicks = (nickRes.exists && nickRes.data && typeof nickRes.data === "object") ? nickRes.data : {};
      const mergedNicks = { ...(getAppConfig().testerNicknames || {}), ...remoteNicks };
      getAppConfig().testerNicknames = mergedNicks;

      const headers = {
        "User-Agent": `VektorAI/${app.getVersion()}`,
        "Accept": "application/vnd.github+json",
        "Authorization": `Bearer ${token}`
      };
      const ctrl = new AbortController();
      const tm = setTimeout(() => ctrl.abort(), 9000);
      const rTree = await fetch(`https://api.github.com/repos/${GITHUB_LOGS_REPO}/git/trees/main?recursive=1&t=${Date.now()}`, {
        cache: "no-store",
        headers,
        signal: ctrl.signal
      });
      clearTimeout(tm);
      if (!rTree.ok) return { ok: false, testers: [], latestRelease };
      const treeData = await rTree.json().catch(() => null);
      const items = (treeData && Array.isArray(treeData.tree)) ? treeData.tree : [];

      const byTester = new Map();
      for (const it of items) {
        if (!it || it.type !== "blob") continue;
        const m = String(it.path || "").match(/^testers\/([^/]+)\/(status|chat)\.json$/);
        if (!m) continue;
        const tid = m[1];
        if (!byTester.has(tid)) byTester.set(tid, { testerId: tid, statusSha: "", chatSha: "" });
        if (m[2] === "status") byTester.get(tid).statusSha = it.sha;
        else if (m[2] === "chat") byTester.get(tid).chatSha = it.sha;
      }

      const fetchBlobJson = async (sha) => {
        if (!sha) return null;
        const c = new AbortController();
        const t = setTimeout(() => c.abort(), 9000);
        try {
          const rb = await fetch(`https://api.github.com/repos/${GITHUB_LOGS_REPO}/git/blobs/${sha}`, {
            cache: "no-store",
            headers,
            signal: c.signal
          });
          clearTimeout(t);
          if (!rb.ok) return null;
          const bj = await rb.json().catch(() => null);
          if (!bj || !bj.content) return null;
          return JSON.parse(Buffer.from(String(bj.content).replace(/\s+/g, ""), "base64").toString("utf8"));
        } catch (_) {
          clearTimeout(t);
          return null;
        }
      };

      const readMap = getAppConfig().devChatReadIds || {};
      const testers = [];
      let totalUnread = 0;

      for (const entry of byTester.values()) {
        const [st, ch] = await Promise.all([fetchBlobJson(entry.statusSha), fetchBlobJson(entry.chatSha)]);
        const messages = (ch && Array.isArray(ch.messages)) ? ch.messages : [];
        const chatStatus = normalizeChatStatus(ch && ch.status);
        const isMutedOrBlocked = chatStatus === "muted" || chatStatus === "blocked";
        const lastReadId = readMap[entry.testerId] || "";
        let unread = 0;
        let newestTesterMsg = null;
        const lastReadIdx = lastReadId ? messages.findIndex((x) => x && x.id === lastReadId) : -1;
        for (let i = lastReadIdx + 1; i < messages.length; i++) {
          if (messages[i] && messages[i].from === "tester") {
            unread += 1;
            newestTesterMsg = messages[i];
          }
        }
        if (isMutedOrBlocked) unread = 0;
        totalUnread += unread;

        const ver = (st && st.version) || "?";
        const targetLatest = latestRelease || app.getVersion();
        const isUpToDate = ver !== "?" && compareSemver(ver, targetLatest) >= 0;
        const customName = String(mergedNicks[entry.testerId] || "").trim();
        const defaultName = (st && st.defaultName) || entry.testerId;

        testers.push({
          testerId: entry.testerId,
          customName,
          defaultName,
          displayName: customName || defaultName,
          version: ver,
          prevVersion: (st && st.prevVersion) || "",
          updatedAt: (st && st.updatedAt) || "",
          lastSeenAt: (st && st.lastSeenAt) || "",
          os: (st && st.os) || "",
          theme: (st && st.theme) || "",
          gpuSafeMode: Boolean(st && st.gpuSafeMode),
          extBrowsers: (st && Array.isArray(st.extBrowsers)) ? st.extBrowsers : [],
          isUpToDate,
          chatStatus,
          unread,
          messages,
          lastMessage: messages.length ? messages[messages.length - 1] : null
        });

        if (!isMutedOrBlocked && newestTesterMsg && !devNotifiedMsgIds.has(newestTesterMsg.id)) {
          devNotifiedMsgIds.add(newestTesterMsg.id);
          const isWinFocused = testerManagerWin && !testerManagerWin.isDestroyed() && testerManagerWin.isFocused();
          const tray = getTray(); if (!isWinFocused && tray && typeof tray.displayBalloon === "function") {
            try {
              const preview = (newestTesterMsg.text || (newestTesterMsg.attachment ? `📎 ${newestTesterMsg.attachment.name}` : "")).slice(0, 140);
              tray.displayBalloon({
                iconType: "info",
                title: `💬 Сообщение от ${customName || defaultName}`,
                content: preview
              });
            } catch (_) {}
          }
        }
      }

      testers.sort((a, b) => (b.unread - a.unread) || String(b.lastSeenAt || "").localeCompare(String(a.lastSeenAt || "")));
      const prevUnread = devUnreadCountTotal;
      devUnreadCountTotal = totalUnread;
      if (prevUnread !== totalUnread) updateTrayMenu();

      return {
        ok: true,
        latestRelease: latestRelease || app.getVersion(),
        publishedRelease: latestRelease,
        githubReleaseOk: Boolean(latestPublishedReleaseCache && latestPublishedReleaseCache.fromGithub),
        devVersion: app.getVersion(),
        totalUnread,
        testers
      };
    } catch (err) {
      return { ok: false, testers: [], latestRelease: app.getVersion(), error: (err && err.message) || "Ошибка загрузки" };
    }
  }

  async function loadTesterChatState() {
    const testerId = getStableTesterId();
    if (!IS_DEV_LOG_RECEIVER && getRelayApiUrl()) {
      const r = await relayFetchJson(`/v1/chat?testerId=${encodeURIComponent(testerId)}`, { method: "GET", timeoutMs: 10000 });
      if (!r || !r.ok) return { ok: false, testerId, chatStatus: "pending", messages: [], error: (r && r.error) || "Ошибка загрузки" };
      return {
        ok: true,
        testerId,
        chatStatus: normalizeChatStatus(r.chatStatus),
        messages: Array.isArray(r.messages) ? r.messages : []
      };
    }
    const res = await ghReadJsonFile(`testers/${testerId}/chat.json`);
    const messages = (res.exists && Array.isArray(res.data && res.data.messages)) ? res.data.messages : [];
    const chatStatus = normalizeChatStatus(res.data && res.data.status);
    return { ok: true, testerId, chatStatus, messages };
  }

  async function pollDevChatForTester() {
    if (IS_DEV_LOG_RECEIVER) return { ok: false, messages: [], chatStatus: "pending" };
    try {
      const loaded = await loadTesterChatState();
      if (!loaded.ok) return { ok: false, messages: [], chatStatus: "pending", error: loaded.error };
      const { testerId, messages, chatStatus } = loaded;
      const lastReadId = getAppConfig().testerChatReadId || "";
      const lastReadIdx = lastReadId ? messages.findIndex((x) => x && x.id === lastReadId) : -1;
      let unread = 0;
      let newestDevMsg = null;
      for (let i = lastReadIdx + 1; i < messages.length; i++) {
        if (messages[i] && messages[i].from === "dev") {
          unread += 1;
          newestDevMsg = messages[i];
        }
      }
      const prevU = testerUnreadCount;
      testerUnreadCount = unread;
      if (prevU !== unread) updateTrayMenu();

      if (newestDevMsg && !testerNotifiedMsgIds.has(newestDevMsg.id)) {
        testerNotifiedMsgIds.add(newestDevMsg.id);
      }
      if (devChatWin && !devChatWin.isDestroyed()) {
        try { devChatWin.webContents.send("dev-chat-updated", { messages, unread, chatStatus }); } catch (_) {}
      }
      return { ok: true, testerId, chatStatus, messages, unread };
    } catch (err) {
      return { ok: false, messages: [], chatStatus: "pending", error: (err && err.message) || "Ошибка" };
    }
  }

  function openTesterManagerWindow() {
    if (!IS_DEV_LOG_RECEIVER) return null;
    if (testerManagerWin && !testerManagerWin.isDestroyed()) {
      bringWindowAboveEverything(testerManagerWin, true);
      return testerManagerWin;
    }
    const cursor = screen.getCursorScreenPoint();
    const wa = screen.getDisplayNearestPoint(cursor).workArea;
    const w = Math.min(920, wa.width - 40);
    const h = Math.min(640, wa.height - 48);
    testerManagerWin = new BrowserWindow({
      x: Math.round(wa.x + (wa.width - w) / 2),
      y: Math.round(wa.y + (wa.height - h) / 2),
      width: w,
      height: h,
      title: "Менеджер тестеров и чат",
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
    stripNativeWindowFrame(testerManagerWin);
    testerManagerWin.loadFile(path.join(appDir, "ui", "tester-manager.html"));
    testerManagerWin.webContents.once("did-finish-load", () => {
      if (testerManagerWin && !testerManagerWin.isDestroyed()) {
        testerManagerWin.webContents.send("init-payload", {
          theme: getAppConfig().theme || "aurora",
          squareFrames: Boolean(getAppConfig().squareFrames),
          appVersion: app.getVersion()
        });
        bringWindowAboveEverything(testerManagerWin, false);
      }
    });
    testerManagerWin.on("closed", () => {
      testerManagerWin = null;
    });
    return testerManagerWin;
  }

  function openDevChatWindow() {
    if (devChatWin && !devChatWin.isDestroyed()) {
      bringWindowAboveEverything(devChatWin, true);
      return devChatWin;
    }
    const cursor = screen.getCursorScreenPoint();
    const wa = screen.getDisplayNearestPoint(cursor).workArea;
    const w = 460;
    const h = Math.min(560, wa.height - 48);
    devChatWin = new BrowserWindow({
      x: Math.round(wa.x + (wa.width - w) / 2),
      y: Math.round(wa.y + (wa.height - h) / 2),
      width: w,
      height: h,
      title: "Чат с разработчиком",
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
    stripNativeWindowFrame(devChatWin);
    devChatWin.loadFile(path.join(appDir, "ui", "dev-chat.html"));
    devChatWin.webContents.once("did-finish-load", () => {
      if (devChatWin && !devChatWin.isDestroyed()) {
        devChatWin.webContents.send("init-payload", {
          theme: getAppConfig().theme || "aurora",
          squareFrames: Boolean(getAppConfig().squareFrames),
          appVersion: app.getVersion(),
          testerId: getStableTesterId()
        });
        bringWindowAboveEverything(devChatWin, false);
      }
    });
    devChatWin.on("closed", () => {
      devChatWin = null;
    });
    return devChatWin;
  }

  return {
    getStableTesterId,
    relayFetchJson,
    ghReadJsonFile,
    ghWriteJsonFile,
    ghReadBinaryFile,
    deleteTesterFromRemote,
    pushTesterHeartbeat,
    setTesterChatStatus,
    appendChatMessage,
    fetchAllTestersOverview,
    loadTesterChatState,
    pollDevChatForTester,
    openTesterManagerWindow,
    openDevChatWindow,
    getTesterManagerWin: () => testerManagerWin,
    getDevUnreadCountTotal: () => devUnreadCountTotal,
    getTesterUnreadCount: () => testerUnreadCount,
    clearTesterUnreadCount: () => { testerUnreadCount = 0; }
  };
}

module.exports = { createTesterManager };
