// Контекстное меню по правому клику (ПКМ), авто-обновление и офлайн-сохранение страниц
importScripts("saved-db.js");
const EXT_BUILD_ID = "2.53-462e06f9db";
const DESKTOP_BRIDGE_URL = "http://127.0.0.1:38472/extension-status";
const DESKTOP_LISTEN_URL = "http://127.0.0.1:38472/extension-listen";
const DESKTOP_LOG_URL = "http://127.0.0.1:38472/log-error";
const DESKTOP_BALANCE_URL = "http://127.0.0.1:38472/log-balance";

// Пассивный трекер реальных медиа/файлов по Content-Type для каждой вкладки (включая cross-origin iframe)
const tabCapturedMedia = new Map(); // tabId -> Map<urlKey, item>

function formatMediaBytes(n) {
  const num = Number(n) || 0;
  if (num <= 0) return "";
  if (num < 1024 * 1024) return `${Math.round(num / 1024)} КБ`;
  return `${(num / (1024 * 1024)).toFixed(1)} МБ`;
}

if (chrome.webRequest && chrome.webRequest.onHeadersReceived) {
  chrome.webRequest.onHeadersReceived.addListener(
    (details) => {
      try {
        if (!details || typeof details.tabId !== "number" || details.tabId < 0) return;
        const url = String(details.url || "");
        if (!/^https?:\/\//i.test(url)) return;
        if (url.startsWith("http://127.0.0.1")) return;

        let ct = "";
        let cl = 0;
        let cdName = "";
        for (const h of details.responseHeaders || []) {
          const hn = String(h.name || "").toLowerCase();
          if (hn === "content-type") ct = String(h.value || "").toLowerCase();
          else if (hn === "content-length") cl = Number(h.value) || 0;
          else if (hn === "content-disposition") {
            const m = String(h.value || "").match(/filename\*?=(?:UTF-8'')?["']?([^"';\r\n]+)/i);
            if (m) {
              try { cdName = decodeURIComponent(m[1]); } catch (_) { cdName = m[1]; }
            }
          }
        }

        let uObj;
        try { uObj = new URL(url); } catch (_) { return; }
        const hostLow = uObj.hostname.toLowerCase();
        const pathname = decodeURIComponent(uObj.pathname || "");
        const baseName = pathname.split("/").filter(Boolean).pop() || "";
        // Отсекаем MSE/DASH сегменты, которые нельзя скачать как готовый файл (YouTube videoplayback, range-чанки, .ts/.m4s)
        if (
          hostLow.includes("googlevideo.com") ||
          /\/videoplayback\b/i.test(pathname) ||
          /[?&](range|bytestart|byteend|ump|sq|rbuf)=/i.test(uObj.search || "") ||
          /\.(ts|m4s|vtt|srt)$/i.test(pathname) ||
          /\/seg-\d+|chunk_\d+|fragment/i.test(pathname)
        ) {
          return;
        }
        // Пропускаем слишком мелкие медиа-ответы (< 35 КБ), если это не плейлист и не документ
        if ((ct.startsWith("video/") || ct.startsWith("audio/")) && cl > 0 && cl < 35 * 1024) return;

        let cat = "";
        let ext = "";
        if (ct.startsWith("video/") || /\.(mp4|webm|mkv|mov|m4v|avi)(?:$|\?)/i.test(pathname)) {
          cat = "video";
          const m = ct.match(/^video\/([a-z0-9.+-]+)/);
          ext = (baseName.match(/\.([a-z0-9]{2,6})$/i)?.[1] || (m ? m[1].replace("quicktime", "mov").replace("x-matroska", "mkv") : "mp4")).toUpperCase();
        } else if (/mpegurl|dash\+xml/i.test(ct) || /\.(m3u8|mpd)(?:$|\?)/i.test(pathname)) {
          cat = "video";
          ext = pathname.toLowerCase().includes(".mpd") ? "MPD" : "M3U8";
        } else if (ct.startsWith("audio/") || /\.(mp3|wav|ogg|flac|m4a|aac|opus)(?:$|\?)/i.test(pathname)) {
          cat = "audio";
          const m = ct.match(/^audio\/([a-z0-9.+-]+)/);
          ext = (baseName.match(/\.([a-z0-9]{2,6})$/i)?.[1] || (m ? m[1].replace("mpeg", "mp3") : "mp3")).toUpperCase();
        } else if (ct.includes("application/pdf") || /\.pdf$/i.test(pathname)) {
          cat = "doc";
          ext = "PDF";
        } else if (/zip|rar|7z|x-tar|gzip|x-msdownload/i.test(ct) || /\.(zip|rar|7z|exe|msi|apk|torrent)$/i.test(pathname)) {
          cat = "archive";
          ext = (baseName.match(/\.([a-z0-9]{2,7})$/i)?.[1] || "ZIP").toUpperCase();
        } else if (ct.includes("octet-stream") && cl >= 150 * 1024) {
          cat = /\.(mp4|webm|mkv)/i.test(cdName || baseName) ? "video" : "archive";
          ext = (cdName.match(/\.([a-z0-9]{2,7})$/i)?.[1] || baseName.match(/\.([a-z0-9]{2,7})$/i)?.[1] || "FILE").toUpperCase();
        }
        if (!cat) return;

        let map = tabCapturedMedia.get(details.tabId);
        if (!map) {
          map = new Map();
          tabCapturedMedia.set(details.tabId, map);
        }
        const key = url.split("#")[0];
        const name = cdName || (baseName && baseName.length > 2 ? baseName : `${cat === "video" ? "Видео" : (cat === "audio" ? "Аудио" : "Файл")} (${uObj.hostname})`);
        const dlName = cdName || (baseName && /\.[a-z0-9]{2,7}$/i.test(baseName) ? baseName : `${name.replace(/[^a-zA-Zа-яА-Я0-9._ -]/g, "").slice(0, 48) || "media"}.${ext.toLowerCase()}`);
        map.set(key, {
          url,
          name,
          filename: dlName,
          ext: ext.slice(0, 8),
          cat,
          host: uObj.hostname,
          sizeText: formatMediaBytes(cl)
        });
        if (map.size > 45) {
          const oldest = map.keys().next().value;
          map.delete(oldest);
        }
      } catch (_) {}
    },
    { urls: ["http://*/*", "https://*/*"] },
    ["responseHeaders"]
  );
}

chrome.tabs.onRemoved.addListener((tabId) => {
  tabCapturedMedia.delete(tabId);
});
chrome.tabs.onUpdated.addListener((tabId, changeInfo) => {
  if (changeInfo.status === "loading" && changeInfo.url) {
    tabCapturedMedia.delete(tabId);
  }
});

function reinjectAllOpenTabs() {
  // Автоматически переинжектируем content.js во все уже открытые веб-вкладки,
  // чтобы расширение сразу работало без перезагрузки вкладок (YouTube и др.)
  chrome.tabs.query({ url: ["http://*/*", "https://*/*"] }, (tabs) => {
    if (!tabs) return;
    for (const tab of tabs) {
      if (!tab.id || !tab.url) continue;
      chrome.scripting.insertCSS({ target: { tabId: tab.id }, files: ["content.css"] }).catch(() => {});
      chrome.scripting.executeScript({ target: { tabId: tab.id }, files: ["content.js"] }).catch(() => {});
    }
  });
}

chrome.runtime.onInstalled.addListener(() => {
  chrome.contextMenus.removeAll(() => {
    chrome.contextMenus.create({
      id: "explain-vektor",
      title: "💡 Объяснить смысл (Vektor AI)",
      contexts: ["selection"]
    });
    chrome.contextMenus.create({
      id: "translate-google-ru",
      title: "Перевести на русский (Google)",
      contexts: ["selection"]
    });
    chrome.contextMenus.create({
      id: "translate-yandex-ru",
      title: "Перевести на русский (Яндекс)",
      contexts: ["selection"]
    });
    chrome.contextMenus.create({
      id: "search-yandex",
      title: "Искать в Яндексе",
      contexts: ["selection"]
    });
  });

  chrome.storage.local.set({ lastInjectedBuildId: EXT_BUILD_ID });
  reinjectAllOpenTabs();
});

// Обработка клика по контекстному меню
chrome.contextMenus.onClicked.addListener((info, tab) => {
  if (!info.selectionText) return;
  const rawText = info.selectionText.trim();
  const query = encodeURIComponent(rawText);

  if (info.menuItemId === "explain-vektor" || info.menuItemId === "explain-deepseek") {
    if (tab && tab.id) {
      chrome.tabs.sendMessage(tab.id, {
        action: "triggerExplainFromContext",
        text: rawText
      }).catch(async () => {
        try {
          await chrome.scripting.insertCSS({ target: { tabId: tab.id }, files: ["content.css"] });
          await chrome.scripting.executeScript({ target: { tabId: tab.id }, files: ["content.js"] });
          setTimeout(() => {
            chrome.tabs.sendMessage(tab.id, { action: "triggerExplainFromContext", text: rawText }).catch(() => {});
          }, 150);
        } catch (_) {}
      });
    }
    return;
  }

  let url = "";
  if (info.menuItemId === "translate-google-ru") {
    url = `https://translate.google.com/?sl=auto&tl=ru&text=${query}&op=translate`;
  } else if (info.menuItemId === "translate-yandex-ru") {
    url = `https://translate.yandex.ru/?source_lang=auto&target_lang=ru&text=${query}`;
  } else if (info.menuItemId === "search-yandex") {
    url = `https://ya.ru/search/?text=${query}`;
  }

  if (url) {
    chrome.tabs.create({
      url: url,
      index: tab && typeof tab.index === "number" ? tab.index + 1 : undefined
    });
  }
});

// Настройки API по умолчанию (RouterAI / DeepSeek — мгновенно и без вкладок)
const DEFAULT_DEEPSEEK_KEY = "";
const DEFAULT_DEEPSEEK_URL = "https://routerai.ru/api/v1/chat/completions";
const DEFAULT_DEEPSEEK_MODEL = "deepseek/deepseek-v4.1-flash-1017";

let routerBalanceCache = { value: null, updatedAt: 0 };

async function fetchRouterAiBalance(force = false) {
  const TTL = 60 * 1000; // 1 минута кэша; сбрасывается сразу после каждого запроса к ИИ
  if (!force && routerBalanceCache.value !== null && Date.now() - routerBalanceCache.updatedAt < TTL) {
    return { success: true, balance: routerBalanceCache.value };
  }

  const storage = await new Promise((resolve) =>
    chrome.storage.local.get(["deepseekApiKey", "deepseekApiUrl"], resolve)
  );
  const apiKey = (storage.deepseekApiKey && storage.deepseekApiKey.trim()) || DEFAULT_DEEPSEEK_KEY;
  const apiUrl = (storage.deepseekApiUrl && storage.deepseekApiUrl.trim()) || DEFAULT_DEEPSEEK_URL;

  if (!apiKey || !apiUrl.includes("routerai.ru")) {
    return { success: false };
  }

  try {
    const resp = await fetch("https://routerai.ru/api/v1/credits", {
      headers: { "Authorization": `Bearer ${apiKey}` }
    });
    if (!resp.ok) {
      return routerBalanceCache.value !== null
        ? { success: true, balance: routerBalanceCache.value }
        : { success: false };
    }
    const json = await resp.json();
    const credits = json && json.data && typeof json.data.credits === "number" ? json.data.credits : null;
    if (credits !== null) {
      routerBalanceCache = { value: credits, updatedAt: Date.now() };
      return { success: true, balance: credits };
    }
  } catch (_) {}

  return routerBalanceCache.value !== null
    ? { success: true, balance: routerBalanceCache.value }
    : { success: false };
}

const EXPLAIN_SYSTEM_PROMPT =
  "Ты эрудированный, дружелюбный и лаконичный ИИ-помощник. Объясняй на русском языке простыми и понятными словами суть, определение или контекст выделенного фрагмента (слова, фразы, термина, сокращения или концепции), а также чётко и по делу отвечай на уточняющие вопросы пользователя. Не пиши шаблонных приветствий и лишней воды, сразу переходи к сути. Если уместно, приводи краткий пример.";

const OCR_TRANSLATE_SYSTEM_PROMPT =
  "Ты точный OCR-распознаватель текста с изображений и скриншотов (субтитров, заголовков, интерфейсов, надписей). Распознай ВЕСЬ текст с изображения максимально точно, сохраняя структуру строк и оригинальный язык. НЕ переводи текст — перевод выполнится отдельно. На первый запрос с изображением выведи ответ СТРОГО в формате:\n[TEXT]\n<исходный распознанный текст как на картинке>\n[/TEXT]\nЕсли текста на фрагменте нет — напиши просто: Текст на выделенной области не найден. На последующие уточняющие вопросы пользователя отвечай обычным текстом кратко и по делу.";

const OCR_EXPLAIN_SYSTEM_PROMPT =
  "Ты эрудированный, дружелюбный и лаконичный ИИ-помощник. Пользователь выделил фрагмент экрана (текст, термин, сообщение об ошибке, фрагмент интерфейса, мем, формулу или объект). Понятно и по делу объясни на русском языке суть, значение и контекст того, что изображено на выделенном фрагменте. Если там иностранный текст — коротко передай его смысл и объясни. Не пиши шаблонных вступлений вроде «На изображении показано:», сразу переходи к сути. Если уместно, приведи краткий пример. В самой последней строке ответа добавь короткий поисковый запрос (2–5 слов) для поиска картинок по этому объекту строго в формате: [IMG_QUERY: запрос]";

const OCR_LINK_SYSTEM_PROMPT =
  "Ты точный распознаватель ссылок, доменов и QR-кодов на изображениях. Извлеки все URL-ссылки, домены (например example.com/path, t.me/..., youtu.be/...) или текстовое содержимое QR-кода, которые видны на изображении. Выведи каждую найденную ссылку или строку QR-кода на отдельной строке БЕЗ пояснений, кавычек и лишнего текста. Если на фрагменте нет ни ссылки, ни QR-кода, напиши только: Ссылка или QR-код не найдены.";

const DEFAULT_GEMINI_KEY = "";
const DEFAULT_GEMINI_MODEL = "routerai:deepseek/deepseek-v4.1-flash-1017";

const GEMINI_AGENT_SYSTEM_PROMPT = `Ты встроенный в браузер умный ИИ-помощник (агент страницы) на базе Gemini. Отвечай на русском языке кратко, чётко и дружелюбно.

Ты видишь содержимое текущей веб-страницы: URL, заголовок, текст и пронумерованный список интерактивных элементов [id=N] (кнопки, ссылки, поля ввода). Иногда пользователь прикрепляет скриншот экрана.

Если пользователь просит что-то проанализировать, пересказать, найти информацию или ответить на вопрос — просто ответь текстом.

Если пользователь просит ВЗАИМОДЕЙСТВОВАТЬ со страницей (нажать кнопку, заполнить поле, прокрутить и подсветить, скрыть баннер/блок, изменить шрифт/тему/CSS, открыть ссылку или скопировать текст), добавь в самом конце ответа JSON-блок строго в таком формате:
\`\`\`agent-actions
[
  { "type": "click", "id": 12, "label": "Нажать кнопку «Поиск»" }
]
\`\`\`

Доступные типы действий:
- { "type": "click", "id": 12, "label": "..." } — кликнуть по элементу с [id=12] (или использовать "selector": "CSS-селектор")
- { "type": "fill", "id": 15, "value": "текст", "submit": true, "label": "..." } — ввести текст в поле [id=15] (submit: true чтобы сразу нажать Enter)
- { "type": "scroll_to", "id": 12, "label": "..." } или { "type": "scroll_to", "text": "фрагмент текста", "label": "..." } — прокрутить страницу к элементу/тексту и подсветить его
- { "type": "highlight", "id": 12, "label": "..." } или { "type": "highlight", "selector": "...", "label": "..." } — подсветить элемент на странице
- { "type": "hide", "id": 12, "label": "..." } или { "type": "hide", "selector": "...", "label": "..." } — скрыть мешающий элемент/баннер
- { "type": "css", "code": "body { font-size: 18px !important; }", "label": "..." } — применить CSS к странице (например, тёмная тема, крупный шрифт, убрать лишние колонки)
- { "type": "open_url", "url": "https://...", "label": "..." } — открыть ссылку в новой вкладке
- { "type": "copy", "text": "...", "label": "..." } — скопировать текст в буфер обмена

Правила:
1. Используй блок \`\`\`agent-actions ТОЛЬКО когда пользователь просит выполнить действие или изменить страницу.
2. Всегда бери реальные id из переданного списка элементов. Не выдумывай несуществующие id.
3. Не выполняй опасных действий вроде удаления аккаунта, оплаты или подтверждения покупок без явного прямого приказа пользователя.
4. Всегда добавляй короткое понятное поле "label" на русском для каждого действия.`;

// Потоковый канал для Gemini Page Agent (F8) через официальный Google Gemini API
chrome.runtime.onConnect.addListener((port) => {
  if (port.name !== "geminiAgent") return;

  let currentController = null;
  let disconnected = false;

  function safePost(payload) {
    if (disconnected) return;
    try {
      port.postMessage(payload);
    } catch (_) {
      disconnected = true;
    }
  }

  port.onDisconnect.addListener(() => {
    disconnected = true;
    if (currentController) {
      currentController.abort();
      currentController = null;
    }
  });

  port.onMessage.addListener((msg) => {
    if (!msg) return;

    if (msg.action === "abort") {
      if (currentController) {
        currentController.abort();
        currentController = null;
      }
      return;
    }

    if (msg.action !== "chat") return;

    if (currentController) {
      currentController.abort();
    }
    const controller = new AbortController();
    currentController = controller;
    const requestId = msg.requestId;

    chrome.storage.local.get(["geminiApiKey", "geminiModel", "deepseekApiKey", "deepseekApiUrl"], async (storage) => {
      if (disconnected || controller.signal.aborted) return;

      const model = (msg.model || storage.geminiModel || DEFAULT_GEMINI_MODEL).trim();
      const rawMessages = Array.isArray(msg.messages) ? msg.messages : [];
      if (rawMessages.length === 0) {
        safePost({ type: "error", requestId, error: "Пустой запрос." });
        return;
      }

      // Вариант 1: Модель через RouterAI (работает без VPN) — префикс "routerai:"
      if (model.startsWith("routerai:")) {
        const routerBeforeBal = routerBalanceCache.value;
        const routerModel = model.slice("routerai:".length);
        let routerKey = (storage.deepseekApiKey && storage.deepseekApiKey.trim()) || DEFAULT_DEEPSEEK_KEY;
        let routerUrl = (storage.deepseekApiUrl && storage.deepseekApiUrl.trim()) || DEFAULT_DEEPSEEK_URL;

        if (!routerKey) {
          // Пробуем мгновенно подхватить ключ из запущенного Desktop-приложения по localhost
          await syncKeysFromDesktopOnce();
          const fresh = await chrome.storage.local.get(["deepseekApiKey", "deepseekApiUrl"]);
          routerKey = (fresh.deepseekApiKey && fresh.deepseekApiKey.trim()) || DEFAULT_DEEPSEEK_KEY;
          routerUrl = (fresh.deepseekApiUrl && fresh.deepseekApiUrl.trim()) || DEFAULT_DEEPSEEK_URL;
        }
        if (!routerKey) {
          safePost({
            type: "error",
            requestId,
            error: "API-ключ RouterAI не задан. Введите ключ в Desktop-приложении (Настройки → Модели и ключи) — он подхватится в браузере автоматически.",
            needKey: false
          });
          return;
        }

        const openAiMessages = [
          { role: "system", content: GEMINI_AGENT_SYSTEM_PROMPT },
          ...rawMessages.map((m, idx) => {
            const isLastUser = idx === rawMessages.length - 1 && m.role === "user";
            const textContent = isLastUser && msg.pageContext
              ? `${msg.pageContext}\n\nЗапрос пользователя:\n${m.text || ""}`
              : (m.text || "");
            const role = m.role === "model" ? "assistant" : "user";
            if (m.imageDataUrl) {
              return {
                role,
                content: [
                  { type: "text", text: textContent },
                  { type: "image_url", image_url: { url: m.imageDataUrl } }
                ]
              };
            }
            return { role, content: textContent };
          })
        ];

        try {
          const response = await fetch(routerUrl, {
            method: "POST",
            signal: controller.signal,
            headers: {
              "Content-Type": "application/json",
              "Accept": "text/event-stream",
              "Authorization": `Bearer ${routerKey}`
            },
            body: JSON.stringify({
              model: routerModel,
              stream: true,
              messages: openAiMessages,
              temperature: 0.4,
              max_tokens: 3000,
              ...(/deepseek/i.test(routerModel) ? { reasoning: { enabled: false } } : {})
            })
          });

          if (!response.ok) {
            const errData = await response.json().catch(() => null);
            const errMsg = (errData && errData.error && (errData.error.message || errData.error)) || `Ошибка RouterAI (${response.status})`;
            safePost({ type: "error", requestId, error: typeof errMsg === "string" ? errMsg : JSON.stringify(errMsg) });
            return;
          }

          const reader = response.body.getReader();
          const decoder = new TextDecoder("utf-8");
          let buffer = "";
          let fullText = "";
          let notifiedThinking = false;
          let receivedAnyContent = false;

          while (true) {
            const { done, value } = await reader.read();
            if (done) break;
            if (disconnected || controller.signal.aborted) break;
            buffer += decoder.decode(value, { stream: true });
            const lines = buffer.split(/\r?\n/);
            buffer = lines.pop() || "";
            for (const rawLine of lines) {
              const line = rawLine.trim();
              if (!line || line.startsWith(":") || !line.startsWith("data:")) continue;
              const payloadStr = line.slice(5).trim();
              if (!payloadStr || payloadStr === "[DONE]") continue;
              try {
                const parsed = JSON.parse(payloadStr);
                const d = parsed?.choices?.[0]?.delta;
                if (d) {
                  if ((d.reasoning || d.reasoning_content) && !receivedAnyContent && !notifiedThinking) {
                    notifiedThinking = true;
                    safePost({ type: "thinking", requestId });
                  }
                  if (d.content) {
                    receivedAnyContent = true;
                    fullText += d.content;
                    safePost({ type: "chunk", requestId, delta: d.content });
                  }
                }
              } catch (_) {}
            }
          }

          if (controller.signal.aborted) {
            safePost({ type: "aborted", requestId, fullText: fullText.trim() });
          } else if (fullText.trim()) {
            safePost({ type: "done", requestId, fullText: fullText.trim() });
            const lastU = rawMessages.filter((m) => m && m.role === "user").pop();
            trackBrowserRouterAiSpend(
              routerBeforeBal,
              "Агент в браузере (F8)",
              routerModel,
              lastU ? String(lastU.text || lastU.content || "") : ""
            );
          } else {
            safePost({ type: "error", requestId, error: "Получен пустой ответ от ИИ." });
          }
        } catch (err) {
          if (err && err.name === "AbortError") {
            safePost({ type: "aborted", requestId });
          } else {
            safePost({ type: "error", requestId, error: "Ошибка соединения с RouterAI: " + (err.message || "Ошибка сети") });
          }
        } finally {
          if (currentController === controller) currentController = null;
        }
        return;
      }

      // Вариант 2: Прямой Google Gemini API (через X-goog-api-key)
      const apiKey = (storage.geminiApiKey && storage.geminiApiKey.trim()) || DEFAULT_GEMINI_KEY;

      if (!apiKey) {
        safePost({
          type: "error",
          requestId,
          error: "Введите ваш Gemini API-ключ, чтобы общаться с сайтом.",
          needKey: true
        });
        return;
      }

      // Преобразуем историю в формат Gemini contents
      const contents = rawMessages.map((m, idx) => {
        const isLastUser = idx === rawMessages.length - 1 && m.role === "user";
        const parts = [];

        let textContent = m.text || "";
        if (isLastUser && msg.pageContext) {
          textContent = `${msg.pageContext}\n\nЗапрос пользователя:\n${textContent}`;
        }
        if (textContent) {
          parts.push({ text: textContent });
        }

        if (m.imageDataUrl && typeof m.imageDataUrl === "string") {
          const match = m.imageDataUrl.match(/^data:(image\/[a-zA-Z0-9.+-]+);base64,(.+)$/);
          if (match) {
            parts.push({
              inline_data: {
                mime_type: match[1],
                data: match[2]
              }
            });
          }
        }

        return {
          role: m.role === "model" ? "model" : "user",
          parts
        };
      });

      const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:streamGenerateContent?alt=sse`;

      try {
        const response = await fetch(endpoint, {
          method: "POST",
          signal: controller.signal,
          headers: {
            "Content-Type": "application/json",
            "Accept": "text/event-stream",
            "X-goog-api-key": apiKey
          },
          body: JSON.stringify({
            system_instruction: {
              parts: [{ text: GEMINI_AGENT_SYSTEM_PROMPT }]
            },
            contents,
            generationConfig: {
              temperature: 0.4,
              maxOutputTokens: 3000
            }
          })
        });

        if (!response.ok) {
          const errData = await response.json().catch(() => null);
          let errMsg =
            (errData && errData.error && errData.error.message) ||
            `Ошибка Gemini API (${response.status})`;
          let needKey = false;

          if (/location is not supported/i.test(errMsg)) {
            errMsg = "Google Gemini API недоступен из вашего региона без VPN. Включите VPN или выберите в шапке модель «RouterAI» (работает без VPN).";
          } else if (response.status === 400 && /API key not valid/i.test(errMsg)) {
            errMsg = "Неверный Gemini API-ключ. Проверьте ключ в Google AI Studio.";
            needKey = true;
          } else if (response.status === 401 || response.status === 403) {
            errMsg = "Доступ запрещён — проверьте Gemini API-ключ.";
            needKey = true;
          } else if (response.status === 429) {
            errMsg = "Превышен лимит запросов Gemini API. Подождите немного или переключитесь на другую модель в шапке.";
          } else if (response.status === 404) {
            errMsg = `Модель «${model}» недоступна. Выберите «Flash Latest» или другую модель в шапке.`;
          }

          safePost({ type: "error", requestId, error: errMsg, needKey });
          return;
        }

        const reader = response.body.getReader();
        const decoder = new TextDecoder("utf-8");
        let buffer = "";
        let fullText = "";
        let notifiedThinking = false;
        let receivedAnyContent = false;

        function handleSseData(payloadStr) {
          if (!payloadStr || payloadStr === "[DONE]") return;
          try {
            const parsed = JSON.parse(payloadStr);
            const parts = parsed?.candidates?.[0]?.content?.parts;
            if (!Array.isArray(parts)) return;
            for (const part of parts) {
              if (!part) continue;
              if (part.thought) {
                if (!receivedAnyContent && !notifiedThinking) {
                  notifiedThinking = true;
                  safePost({ type: "thinking", requestId });
                }
                continue;
              }
              if (typeof part.text === "string" && part.text.length > 0) {
                receivedAnyContent = true;
                fullText += part.text;
                safePost({ type: "chunk", requestId, delta: part.text });
              }
            }
          } catch (_) {}
        }

        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          if (disconnected || controller.signal.aborted) break;

          buffer += decoder.decode(value, { stream: true });
          const lines = buffer.split(/\r?\n/);
          buffer = lines.pop() || "";

          for (const rawLine of lines) {
            const line = rawLine.trim();
            if (!line || !line.startsWith("data:")) continue;
            handleSseData(line.slice(5).trim());
          }
        }

        if (!disconnected && !controller.signal.aborted && buffer.trim().startsWith("data:")) {
          handleSseData(buffer.trim().slice(5).trim());
        }

        if (controller.signal.aborted) {
          safePost({ type: "aborted", requestId, fullText: fullText.trim() });
          return;
        }

        if (fullText.trim()) {
          safePost({ type: "done", requestId, fullText: fullText.trim() });
        } else {
          safePost({ type: "error", requestId, error: "Gemini вернул пустой ответ." });
        }
      } catch (err) {
        if (err && err.name === "AbortError") {
          safePost({ type: "aborted", requestId });
          return;
        }
        safePost({
          type: "error",
          requestId,
          error: "Не удалось связаться с Gemini API: " + (err.message || "Ошибка сети")
        });
      } finally {
        if (currentController === controller) {
          currentController = null;
        }
      }
    });
  });
});

// Потоковый (streaming) канал для объяснения и диалога в карточке
chrome.runtime.onConnect.addListener((port) => {
  if (port.name !== "explainStream") return;

  let currentController = null;
  let disconnected = false;

  function safePost(payload) {
    if (disconnected) return;
    try {
      port.postMessage(payload);
    } catch (_) {
      disconnected = true;
    }
  }

  port.onDisconnect.addListener(() => {
    disconnected = true;
    if (currentController) {
      currentController.abort();
      currentController = null;
    }
  });

  port.onMessage.addListener(async (msg) => {
    if (!msg) return;

    if (msg.action === "abort") {
      if (currentController) {
        currentController.abort();
        currentController = null;
      }
      return;
    }

    if (msg.action !== "chat") return;

    // Отменяем предыдущий незавершённый запрос на этом порту
    if (currentController) {
      currentController.abort();
    }
    const controller = new AbortController();
    currentController = controller;
    const requestId = msg.requestId;

    const history = Array.isArray(msg.messages) ? msg.messages : [];
    if (history.length === 0) {
      safePost({ type: "error", requestId, error: "Пустой запрос." });
      return;
    }

    chrome.storage.local.get(["deepseekApiKey", "deepseekApiUrl", "deepseekModel"], async (storage) => {
      if (disconnected || controller.signal.aborted) return;

      const apiKey = (storage.deepseekApiKey && storage.deepseekApiKey.trim()) || DEFAULT_DEEPSEEK_KEY;
      const apiUrl = (storage.deepseekApiUrl && storage.deepseekApiUrl.trim()) || DEFAULT_DEEPSEEK_URL;
      const model = (storage.deepseekModel && storage.deepseekModel.trim()) || DEFAULT_DEEPSEEK_MODEL;
      const dsBeforeBal = routerBalanceCache.value;

      if (!apiKey) {
        safePost({
          type: "error",
          requestId,
          error: "API ключ не настроен.",
          needKey: true
        });
        return;
      }

      try {
        const response = await fetch(apiUrl, {
          method: "POST",
          signal: controller.signal,
          headers: {
            "Content-Type": "application/json",
            "Accept": "text/event-stream",
            "Authorization": `Bearer ${apiKey}`
          },
          body: JSON.stringify({
            model: model,
            stream: true,
            messages: [
              {
                role: "system",
                content:
                  msg.mode === "ocr_translate"
                    ? OCR_TRANSLATE_SYSTEM_PROMPT
                    : msg.mode === "ocr_explain"
                      ? OCR_EXPLAIN_SYSTEM_PROMPT
                      : msg.mode === "ocr_link"
                        ? OCR_LINK_SYSTEM_PROMPT
                        : EXPLAIN_SYSTEM_PROMPT
              },
              ...history
            ],
            temperature: (msg.mode === "ocr_translate" || msg.mode === "ocr_link") ? 0.2 : 0.6,
            max_tokens: 3000,
            ...(apiUrl.includes("routerai.ru") && /deepseek/i.test(model) ? { reasoning: { enabled: false } } : {})
          })
        });

        if (!response.ok) {
          const errData = await response.json().catch(() => null);
          let errorMsg =
            (errData && errData.error && (errData.error.message || errData.error)) ||
            `Ошибка сервера (${response.status})`;
          if (typeof errorMsg !== "string") {
            errorMsg = JSON.stringify(errorMsg);
          }
          safePost({
            type: "error",
            requestId,
            error: errorMsg,
            needKey: response.status === 401
          });
          return;
        }

        // Если сервер вдруг вернул обычный JSON вместо стрима
        const contentType = response.headers.get("content-type") || "";
        if (!contentType.includes("text/event-stream") && !response.body) {
          const data = await response.json().catch(() => null);
          const text = data?.choices?.[0]?.message?.content?.trim() || "";
          if (text) {
            safePost({ type: "chunk", requestId, delta: text });
            safePost({ type: "done", requestId, fullText: text });
          } else {
            safePost({ type: "error", requestId, error: "Получен пустой ответ от ИИ." });
          }
          return;
        }

        const reader = response.body.getReader();
        const decoder = new TextDecoder("utf-8");
        let buffer = "";
        let fullText = "";
        let notifiedThinking = false;
        let receivedAnyContent = false;

        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          if (disconnected || controller.signal.aborted) break;

          buffer += decoder.decode(value, { stream: true });
          const lines = buffer.split(/\r?\n/);
          buffer = lines.pop() || "";

          for (const rawLine of lines) {
            const line = rawLine.trim();
            if (!line || line.startsWith(":")) continue;
            if (!line.startsWith("data:")) continue;

            const payloadStr = line.slice(5).trim();
            if (!payloadStr || payloadStr === "[DONE]") continue;

            try {
              const parsed = JSON.parse(payloadStr);
              const choice = parsed?.choices?.[0];
              const deltaObj = choice?.delta;

              if (deltaObj) {
                const reasoning = deltaObj.reasoning || deltaObj.reasoning_content || "";
                const content = deltaObj.content || "";

                if (reasoning && !receivedAnyContent && !notifiedThinking) {
                  notifiedThinking = true;
                  safePost({ type: "thinking", requestId });
                }

                if (content) {
                  receivedAnyContent = true;
                  fullText += content;
                  safePost({ type: "chunk", requestId, delta: content });
                }
              } else if (choice?.message?.content) {
                // Фоллбэк на не-стримовый JSON внутри data:
                const content = choice.message.content;
                receivedAnyContent = true;
                fullText += content;
                safePost({ type: "chunk", requestId, delta: content });
              }
            } catch (_) {
              // Игнорируем неполные или служебные JSON-строки
            }
          }
        }

        // Дочитываем остаток буфера, если сервер не прислал перевод строки в конце
        if (!disconnected && !controller.signal.aborted && buffer.trim().startsWith("data:")) {
          const payloadStr = buffer.trim().slice(5).trim();
          if (payloadStr && payloadStr !== "[DONE]") {
            try {
              const parsed = JSON.parse(payloadStr);
              const content = parsed?.choices?.[0]?.delta?.content || parsed?.choices?.[0]?.message?.content || "";
              if (content) {
                fullText += content;
                safePost({ type: "chunk", requestId, delta: content });
              }
            } catch (_) {}
          }
        }

        if (controller.signal.aborted) {
          safePost({ type: "aborted", requestId, fullText: fullText.trim() });
          return;
        }

        if (fullText.trim()) {
          safePost({ type: "done", requestId, fullText: fullText.trim() });
          const modeName =
            msg.mode === "ocr_explain" ? "Объяснение экрана в браузере (F2)"
              : msg.mode === "ocr_translate" ? "Перевод экрана в браузере (F2)"
                : msg.mode === "ocr_link" ? "Ссылка / QR в браузере (F2)"
                  : "Объяснение текста в браузере";
          const ms = Array.isArray(msg.messages) ? msg.messages : [];
          const lastU = ms.filter((m) => m && m.role === "user").pop();
          const detailText = lastU
            ? String(typeof lastU.content === "string" ? lastU.content : (lastU.text || ""))
            : String(msg.text || "");
          trackBrowserRouterAiSpend(dsBeforeBal, modeName, model, detailText);
        } else {
          safePost({ type: "error", requestId, error: "Получен пустой ответ от ИИ." });
        }
      } catch (err) {
        if (err && err.name === "AbortError") {
          safePost({ type: "aborted", requestId });
          return;
        }
        safePost({
          type: "error",
          requestId,
          error: "Не удалось связаться с API: " + (err.message || "Ошибка сети")
        });
      } finally {
        if (currentController === controller) {
          currentController = null;
        }
      }
    });
  });
});

// Обработка сообщений от страниц
chrome.runtime.onMessage.addListener((request, sender, sendResponse) => {
  // 1. Объяснение через API (мгновенно, в фоне, без открытия вкладок)
  if (request.action === "explain") {
    const text = request.text;
    if (!text || !text.trim()) {
      sendResponse({ success: false, error: "Выделен пустой текст." });
      return true;
    }

    chrome.storage.local.get(["deepseekApiKey", "deepseekApiUrl", "deepseekModel"], async (storage) => {
      const apiKey = (storage.deepseekApiKey && storage.deepseekApiKey.trim()) || DEFAULT_DEEPSEEK_KEY;
      const apiUrl = (storage.deepseekApiUrl && storage.deepseekApiUrl.trim()) || DEFAULT_DEEPSEEK_URL;
      const model = (storage.deepseekModel && storage.deepseekModel.trim()) || DEFAULT_DEEPSEEK_MODEL;
      const dsBeforeBal = routerBalanceCache.value;

      if (!apiKey) {
        sendResponse({
          success: false,
          error: "API ключ не настроен.",
          needKey: true
        });
        return;
      }

      try {
        const response = await fetch(apiUrl, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "Authorization": `Bearer ${apiKey}`
          },
          body: JSON.stringify({
            model: model,
            messages: [
              {
                role: "system",
                content: "Ты эрудированный, дружелюбный и лаконичный ИИ-помощник. Объясни на русском языке простыми и понятными словами суть, определение или контекст выделенного фрагмента (слова, фразы, термина, сокращения или концепции). Не пиши шаблонных приветствий и лишней воды, сразу переходи к сути. Если уместно, приведи краткий пример."
              },
              {
                role: "user",
                content: `Объясни, что это значит:\n\n"${text.trim()}"`
              }
            ],
            temperature: 0.6,
            max_tokens: 3000
          })
        });

        const data = await response.json().catch(() => null);

        if (!response.ok) {
          let errorMsg = (data && data.error && (data.error.message || data.error)) || `Ошибка сервера (${response.status})`;
          sendResponse({
            success: false,
            error: errorMsg,
            needKey: response.status === 401
          });
          return;
        }

        if (data && data.choices && data.choices[0] && data.choices[0].message) {
          const content = data.choices[0].message.content.trim();
          sendResponse({ success: true, explanation: content });
        } else {
          sendResponse({ success: false, error: "Получен пустой ответ от ИИ." });
        }
      } catch (err) {
        sendResponse({
          success: false,
          error: "Не удалось связаться с API: " + (err.message || "Ошибка сети")
        });
      }
    });

    return true;
  }

  // 3. Получение и сохранение настроек
  if (request.action === "getSettings") {
    chrome.storage.local.get(["deepseekApiKey", "deepseekApiUrl", "deepseekModel", "explainMode"], (res) => {
      sendResponse({
        apiKey: res.deepseekApiKey || DEFAULT_DEEPSEEK_KEY,
        apiUrl: res.deepseekApiUrl || DEFAULT_DEEPSEEK_URL,
        model: res.deepseekModel || DEFAULT_DEEPSEEK_MODEL,
        explainMode: res.explainMode || "api" // По умолчанию быстрый API без вкладок
      });
    });
    return true;
  }

  if (request.action === "saveSettings") {
    const dataToSave = {};
    if (request.apiKey !== undefined) dataToSave.deepseekApiKey = (request.apiKey || "").trim();
    if (request.apiUrl !== undefined) dataToSave.deepseekApiUrl = (request.apiUrl || "").trim();
    if (request.model !== undefined) dataToSave.deepseekModel = (request.model || "").trim();
    if (request.explainMode !== undefined) dataToSave.explainMode = request.explainMode;

    chrome.storage.local.set(dataToSave, () => {
      sendResponse({ success: true });
    });
    return true;
  }

  // 3b. Настройки Gemini/RouterAI Page Agent (F8)
  if (request.action === "getGeminiSettings") {
    chrome.storage.local.get(["geminiApiKey", "geminiModel", "geminiAutoExec", "deepseekApiKey"], (res) => {
      const apiKey = (res.geminiApiKey && res.geminiApiKey.trim()) || DEFAULT_GEMINI_KEY;
      const routerKey = (res.deepseekApiKey && res.deepseekApiKey.trim()) || DEFAULT_DEEPSEEK_KEY;
      let model = (res.geminiModel && res.geminiModel.trim()) || DEFAULT_GEMINI_MODEL;
      // Если выбрана прямая модель Google Gemini, но Google-ключа нет — автоматически используем RouterAI (без навязывания ключа)
      if (!apiKey && !model.startsWith("routerai:")) {
        model = DEFAULT_GEMINI_MODEL;
      }
      sendResponse({
        apiKey,
        hasGoogleKey: Boolean(apiKey),
        hasRouterKey: Boolean(routerKey),
        model,
        autoExec: res.geminiAutoExec !== undefined ? !!res.geminiAutoExec : true
      });
    });
    return true;
  }

  if (request.action === "saveGeminiSettings") {
    const dataToSave = {};
    if (request.apiKey !== undefined) dataToSave.geminiApiKey = (request.apiKey || "").trim();
    if (request.model !== undefined) dataToSave.geminiModel = (request.model || "").trim() || DEFAULT_GEMINI_MODEL;
    if (request.autoExec !== undefined) dataToSave.geminiAutoExec = !!request.autoExec;

    chrome.storage.local.set(dataToSave, () => {
      sendResponse({ success: true });
    });
    return true;
  }

  // 3c. Получение актуального баланса RouterAI
  if (request.action === "getRouterBalance") {
    fetchRouterAiBalance(!!request.force).then((res) => sendResponse(res));
    return true;
  }

  // 3d. Поиск картинок в интернете (Bing Images + резерв Wikimedia Commons)
  if (request.action === "searchImages") {
    const rawQuery = String(request.query || "").replace(/\s+/g, " ").trim();
    if (!rawQuery) {
      sendResponse({ success: false, error: "Пустой запрос" });
      return true;
    }
    const cleanQuery = rawQuery.length > 90 ? rawQuery.slice(0, 90).trim() : rawQuery;
    const first = Math.max(1, Number(request.first) || 1);
    const count = Math.min(35, Math.max(8, Number(request.count) || 24));

    (async () => {
      const decodeHtml = (s) =>
        String(s || "")
          .replace(/&quot;/g, '"')
          .replace(/&amp;/g, "&")
          .replace(/&#39;/g, "'")
          .replace(/&lt;/g, "<")
          .replace(/&gt;/g, ">");

      const images = [];
      const seen = new Set();

      // Основной источник: Bing Images Async (быстро, работает без VPN и ключа)
      try {
        const bingUrl = `https://www.bing.com/images/async?q=${encodeURIComponent(cleanQuery)}&first=${first}&count=${count}&adlt=moderate`;
        const resp = await fetch(bingUrl, {
          headers: {
            "Accept": "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
            "Accept-Language": "ru-RU,ru;q=0.9,en-US;q=0.8,en;q=0.7"
          }
        });
        if (resp.ok) {
          const html = await resp.text();
          const re = /m="([^"]+)"/g;
          let match;
          while ((match = re.exec(html)) !== null) {
            try {
              const obj = JSON.parse(decodeHtml(match[1]));
              const thumb = obj && (obj.turl || obj.murl);
              const full = obj && (obj.murl || obj.turl);
              if (!thumb || !/^https?:\/\//i.test(thumb)) continue;
              const key = full || thumb;
              if (seen.has(key)) continue;
              seen.add(key);
              images.push({
                thumb,
                full,
                pageUrl: (obj && obj.purl) || "",
                title: (obj && obj.t) || cleanQuery
              });
              if (images.length >= count) break;
            } catch (_) {}
          }
        }
      } catch (_) {}

      // Резервный источник: Wikimedia Commons (если Bing ничего не вернул на первой странице)
      if (images.length === 0 && first === 1) {
        try {
          const wikiUrl =
            `https://commons.wikimedia.org/w/api.php?action=query&generator=search` +
            `&gsrsearch=${encodeURIComponent(cleanQuery)}&gsrnamespace=6&gsrlimit=18` +
            `&prop=imageinfo&iiprop=url&iiurlwidth=480&format=json`;
          const resp = await fetch(wikiUrl);
          if (resp.ok) {
            const json = await resp.json();
            const pages = json && json.query && json.query.pages ? Object.values(json.query.pages) : [];
            for (const p of pages) {
              const info = p && p.imageinfo && p.imageinfo[0];
              if (!info) continue;
              const thumb = info.thumburl || info.url;
              const full = info.url || info.thumburl;
              if (!thumb || /\.(svg|pdf|ogg|ogv|webm|djvu|tif|tiff)$/i.test(full || "")) continue;
              if (seen.has(full)) continue;
              seen.add(full);
              images.push({
                thumb,
                full,
                pageUrl: info.descriptionurl || "",
                title: (p.title || "").replace(/^File:/i, "")
              });
            }
          }
        } catch (_) {}
      }

      sendResponse({
        success: true,
        images,
        hasMore: images.length >= 10
      });
    })().catch((err) => {
      sendResponse({ success: false, error: err.message || "Не удалось загрузить картинки" });
    });

    return true;
  }

  // 3e. Проксирование картинки в Data URL (резерв для сайтов со строгим CSP img-src)
  if (request.action === "fetchImageDataUrl") {
    const url = String(request.url || "");
    if (!/^https?:\/\//i.test(url)) {
      sendResponse({ success: false });
      return true;
    }
    (async () => {
      const resp = await fetch(url, { referrerPolicy: "no-referrer" });
      if (!resp.ok) {
        sendResponse({ success: false });
        return;
      }
      const contentType = resp.headers.get("content-type") || "image/jpeg";
      if (!contentType.startsWith("image/")) {
        sendResponse({ success: false });
        return;
      }
      const buf = await resp.arrayBuffer();
      if (buf.byteLength > 4 * 1024 * 1024) {
        sendResponse({ success: false });
        return;
      }
      const bytes = new Uint8Array(buf);
      let binary = "";
      const chunkSize = 0x8000;
      for (let i = 0; i < bytes.length; i += chunkSize) {
        binary += String.fromCharCode.apply(null, bytes.subarray(i, i + chunkSize));
      }
      sendResponse({
        success: true,
        dataUrl: `data:${contentType.split(";")[0]};base64,${btoa(binary)}`
      });
    })().catch(() => sendResponse({ success: false }));

    return true;
  }

  // 4. Скриптованный перевод текста с выбором движка: google (0 ₽ по умолчанию) | yandex (0 ₽) | ai (ИИ-перевод)
  if (request.action === "translate") {
    const text = request.text;
    if (!text || !text.trim()) {
      sendResponse({ error: "Empty text" });
      return true;
    }
    const provider = ["google", "yandex", "ai"].includes(String(request.provider || "").toLowerCase())
      ? String(request.provider).toLowerCase()
      : "google";

    let processedText = text.trim();
    let fileExt = "";

    const looksLikeCompound = !/\s/.test(processedText) && /[-_.]/.test(processedText);
    if (looksLikeCompound) {
      const extMatch = processedText.match(/\.\w{1,10}$/);
      if (extMatch) {
        fileExt = extMatch[0];
        processedText = processedText.slice(0, -fileExt.length);
      }
      processedText = processedText.replace(/[-_.]+/g, " ").replace(/\s+/g, " ").trim();
    }

    (async () => {
      const safeJson = (txt) => {
        const s = String(txt || "").trim();
        if (!s || s.startsWith("<")) return null;
        try { return JSON.parse(s); } catch (_) { return null; }
      };
      const finish = (translatedText, detectedLang = "auto") => {
        const out = fileExt ? translatedText.trimEnd() + fileExt : translatedText;
        sendResponse({ success: true, translation: out, detectedLang, provider });
      };

      if (provider === "google") {
        // 1. Google Translate GTX (POST — 0 ₽)
        try {
          const res = await fetch("https://translate.googleapis.com/translate_a/single?client=gtx&sl=auto&tl=ru&dt=t", {
            method: "POST",
            headers: { "Content-Type": "application/x-www-form-urlencoded;charset=UTF-8" },
            body: "q=" + encodeURIComponent(processedText)
          });
          if (res.ok) {
            const data = safeJson(await res.text());
            if (Array.isArray(data) && Array.isArray(data[0])) {
              const tr = data[0].map((seg) => (Array.isArray(seg) ? seg[0] : "")).join("").trim();
              if (tr) return finish(tr, (typeof data[2] === "string" && data[2]) || "auto");
            }
          }
        } catch (_) {}

        // 2. Резерв: Google clients5 (0 ₽)
        try {
          const res = await fetch("https://clients5.google.com/translate_a/t?client=dict-chrome-ex&sl=auto&tl=ru", {
            method: "POST",
            headers: { "Content-Type": "application/x-www-form-urlencoded;charset=UTF-8" },
            body: "q=" + encodeURIComponent(processedText)
          });
          if (res.ok) {
            const data = safeJson(await res.text());
            if (Array.isArray(data) && data.length) {
              const tr = Array.isArray(data[0])
                ? data.map((row) => (Array.isArray(row) ? row[0] : String(row || ""))).join("").trim()
                : data.join("").trim();
              const lang = Array.isArray(data[0]) && typeof data[0][1] === "string" ? data[0][1] : "auto";
              if (tr) return finish(tr, lang);
            }
          }
        } catch (_) {}

        sendResponse({ error: "Google Переводчик временно недоступен. Попробуйте Яндекс или ИИ-перевод." });
        return;
      }

      if (provider === "yandex") {
        try {
          const res = await fetch("https://translate.yandex.net/api/v1/tr.json/translate?srv=browser_video_translation&lang=ru", {
            method: "POST",
            headers: { "Content-Type": "application/x-www-form-urlencoded;charset=UTF-8" },
            body: "text=" + encodeURIComponent(processedText.slice(0, 8000))
          });
          if (res.ok) {
            const data = safeJson(await res.text());
            if (data && Array.isArray(data.text) && data.text.length) {
              const tr = data.text.join("\n").trim();
              const lp = String(data.lang || "");
              const lang = lp.includes("-") ? lp.split("-")[0] : "auto";
              if (tr) return finish(tr, lang);
            }
          }
        } catch (_) {}
        sendResponse({ error: "Яндекс Переводчик временно недоступен. Попробуйте Google или ИИ-перевод." });
        return;
      }

      // provider === "ai" (ИИ-перевод через RouterAI)
      try {
        const stored = await chrome.storage.local.get(["deepseekApiKey", "deepseekApiUrl", "deepseekModel"]);
        const apiKey = (stored.deepseekApiKey && stored.deepseekApiKey.trim()) || DEFAULT_DEEPSEEK_KEY;
        const apiUrl = (stored.deepseekApiUrl && stored.deepseekApiUrl.trim()) || DEFAULT_DEEPSEEK_URL;
        const modelId = (stored.deepseekModel && stored.deepseekModel.trim()) || DEFAULT_DEEPSEEK_MODEL;
        if (!apiKey) {
          sendResponse({ error: "Для ИИ-перевода укажите API-ключ в Vektor AI (Google и Яндекс работают за 0 ₽)." });
          return;
        }
        const res = await fetch(apiUrl, {
          method: "POST",
          headers: { "Content-Type": "application/json", "Authorization": `Bearer ${apiKey}` },
          body: JSON.stringify({
            model: modelId,
            messages: [
              { role: "system", content: "Переведи текст пользователя на естественный, грамотный русский язык, сохраняя смысл, стиль и переносы строк. Выведи ТОЛЬКО перевод, без пояснений и кавычек." },
              { role: "user", content: processedText.slice(0, 4500) }
            ],
            temperature: 0.25,
            max_tokens: 1800,
            reasoning: { enabled: false }
          })
        });
        if (res.ok) {
          const data = safeJson(await res.text());
          const content = data && data.choices && data.choices[0] && data.choices[0].message && String(data.choices[0].message.content || "").trim();
          if (content) return finish(content, "ai");
        }
        sendResponse({ error: `ИИ-перевод вернул ошибку (HTTP ${res.status}).` });
      } catch (_) {
        sendResponse({ error: "Не удалось выполнить ИИ-перевод. Проверьте соединение или ключ." });
      }
    })();

    return true;
  }

  // 5. Открытие новой вкладки (поиск в Яндексе и др.)
  if (request.action === "openTab") {
    chrome.tabs.create({
      url: request.url,
      index: sender.tab && typeof sender.tab.index === "number" ? sender.tab.index + 1 : undefined
    });
    sendResponse({ success: true });
    return true;
  }

  // 5a. Прямое скачивание файла со страницы (F8 -> Файлы на странице)
  if (request.action === "downloadFile") {
    const url = String(request.url || "").trim();
    if (!/^https?:\/\//i.test(url)) {
      sendResponse({ success: false, error: "Некорректная ссылка" });
      return true;
    }
    if (chrome.downloads && typeof chrome.downloads.download === "function") {
      const opts = { url, saveAs: false };
      const fn = String(request.filename || "").replace(/[<>:"/\\|?*\x00-\x1F]/g, "_").trim();
      if (fn && fn.length <= 120) opts.filename = fn;
      chrome.downloads.download(opts, (dlId) => {
        if (chrome.runtime.lastError || !dlId) {
          sendResponse({ success: false, error: (chrome.runtime.lastError && chrome.runtime.lastError.message) || "Ошибка скачивания" });
        } else {
          sendResponse({ success: true, downloadId: dlId });
        }
      });
    } else {
      sendResponse({ success: false, error: "downloads API недоступен" });
    }
    return true;
  }

  // 5a-2. Глубокое сканирование медиа и файлов во ВСЕХ фреймах вкладки + webRequest кэш
  if (request.action === "scanTabMedia") {
    const tabId = sender.tab && sender.tab.id;
    if (!tabId) {
      sendResponse({ success: false, items: [] });
      return true;
    }
    (async () => {
      const merged = [];
      const seen = new Set();
      const pushItem = (it) => {
        if (!it || !it.url || !/^https?:\/\//i.test(it.url)) return;
        const key = it.url.split("#")[0];
        if (seen.has(key)) return;
        seen.add(key);
        merged.push(it);
      };

      // 1. Все реальные видео/аудио/PDF/архивы, пойманные webRequest на этой вкладке (включая cross-origin iframe!)
      const netMap = tabCapturedMedia.get(tabId);
      if (netMap) {
        for (const it of netMap.values()) pushItem(it);
      }

      // 2. Проходим по ВСЕМ фреймам вкладки (включая встроенные видеоплееры внутри iframe)
      try {
        const frameResults = await chrome.scripting.executeScript({
          target: { tabId, allFrames: true },
          func: () => {
            const out = [];
            const seenLocal = new Set();
            const add = (rawUrl, hintName, forcedCat, extHint) => {
              if (!rawUrl || typeof rawUrl !== "string") return;
              const s = rawUrl.trim();
              if (!s || /^(javascript:|mailto:|tel:|data:|blob:|#)/i.test(s)) return;
              let abs = s;
              try { abs = new URL(s, location.href).href; } catch (_) { return; }
              if (!/^https?:\/\//i.test(abs)) return;
              const k = abs.split("#")[0];
              if (seenLocal.has(k)) return;

              let pathname = "", host = "";
              try {
                const u = new URL(abs);
                pathname = decodeURIComponent(u.pathname || "");
                host = u.hostname;
              } catch (_) {}
              const baseName = pathname.split("/").filter(Boolean).pop() || "";
              const extM = baseName.match(/\.([a-zA-Z0-9]{2,7})$/);
              const ext = (extM ? extM[1].toLowerCase() : "") || (extHint || "");

              let cat = forcedCat || "";
              if (!cat) {
                if (["mp3", "wav", "ogg", "flac", "m4a", "aac", "opus", "weba"].includes(ext)) cat = "audio";
                else if (["mp4", "webm", "mkv", "mov", "m4v", "avi", "m3u8", "mpd"].includes(ext)) cat = "video";
                else if (["pdf", "doc", "docx", "xls", "xlsx", "ppt", "pptx", "txt", "csv", "epub", "fb2"].includes(ext)) cat = "doc";
                else if (["zip", "rar", "7z", "tar", "gz", "exe", "msi", "apk", "torrent"].includes(ext)) cat = "archive";
              }
              if (!cat) return;
              if (/\.(ts|m4s|vtt|srt)$/i.test(pathname)) return;
              seenLocal.add(k);

              const cleanName = (hintName && hintName.trim().length >= 2 && hintName.trim().length <= 90)
                ? hintName.trim()
                : (baseName || (document.title ? `${document.title.slice(0, 55)}` : `${cat.toUpperCase()} (${host})`));
              out.push({
                url: abs,
                name: cleanName,
                filename: baseName && ext ? baseName : "",
                ext: ext ? ext.toUpperCase() : (cat === "video" ? "VIDEO" : cat === "audio" ? "AUDIO" : "FILE"),
                cat,
                host
              });
            };

            document.querySelectorAll("video, audio").forEach((el) => {
              const cat = el.tagName === "AUDIO" ? "audio" : "video";
              const title = el.getAttribute("title") || el.getAttribute("aria-label") || document.title || "";
              if (el.currentSrc) add(el.currentSrc, title, cat);
              if (el.getAttribute("src")) add(el.getAttribute("src"), title, cat);
              el.querySelectorAll("source").forEach((src) => {
                if (src.getAttribute("src")) add(src.getAttribute("src"), title, cat);
              });
            });

            document.querySelectorAll("iframe[src]").forEach((fr) => {
              const src = fr.getAttribute("src") || "";
              if (/video|player|embed|rutube|vk\.com\/video|vkvideo|youtube|youtu\.be|vimeo|coub|stream|kinescope|kodik|alloha|bazon|sibnet|ok\.ru\/video|dzen\.ru\/embed|twitch|cdn.*movie/i.test(src)) {
                add(src, fr.getAttribute("title") || "Встроенный видеоплеер", "video", "IFRAME");
              }
            });

            try {
              const perf = performance.getEntriesByType("resource") || [];
              for (const ent of perf) {
                if (!ent || !ent.name) continue;
                if (/googlevideo\.com|\/videoplayback\b|[?&](range|bytestart|byteend|ump|sq|rbuf)=|\.(ts|m4s|vtt|srt)(?:[?#]|$)/i.test(ent.name)) continue;
                const isMediaInit = ent.initiatorType === "video" || ent.initiatorType === "audio" || ent.initiatorType === "media";
                const looksMedia = /\.(mp4|webm|m3u8|mpd|mp3|wav|ogg|m4a|flac|pdf|zip|rar|7z|torrent)(?:[?#]|$)/i.test(ent.name);
                if (isMediaInit || looksMedia) {
                  const fc = ent.initiatorType === "audio" ? "audio" : (isMediaInit || /m3u8|mpd|mp4|webm/i.test(ent.name) ? "video" : "");
                  add(ent.name, "", fc);
                }
              }
            } catch (_) {}

            return out;
          }
        });
        for (const r of frameResults || []) {
          if (r && Array.isArray(r.result)) {
            for (const it of r.result) pushItem(it);
          }
        }
      } catch (_) {}

      sendResponse({ success: true, items: merged.slice(0, 120) });
    })();
    return true;
  }

  // 5b. Снимок видимой области активной вкладки для перевода текста с экрана (F2)
  if (request.action === "captureVisibleTab") {
    const windowId = sender.tab ? sender.tab.windowId : undefined;
    chrome.tabs.captureVisibleTab(windowId, { format: "png" }, (dataUrl) => {
      if (chrome.runtime.lastError || !dataUrl) {
        sendResponse({
          success: false,
          error: (chrome.runtime.lastError && chrome.runtime.lastError.message) || "Не удалось сделать снимок области экрана."
        });
        return;
      }
      sendResponse({ success: true, dataUrl });
    });
    return true;
  }

  // 6. Актуальные курсы валют к рублю (кэш на 6 часов)
  if (request.action === "getExchangeRates") {
    const CACHE_TTL = 6 * 60 * 60 * 1000;

    chrome.storage.local.get(["exchangeRatesCache"], async (res) => {
      const cached = res && res.exchangeRatesCache;
      if (cached && cached.rates && Date.now() - cached.updatedAt < CACHE_TTL) {
        sendResponse({ success: true, rates: cached.rates, source: cached.source || "cache" });
        return;
      }

      const rates = { RUB: 1 };
      let source = "";

      // Источник 1: ЦБ РФ (официальный курс рубля)
      try {
        const cbrRes = await fetch("https://www.cbr-xml-daily.ru/daily_json.js");
        if (cbrRes.ok) {
          const cbrData = await cbrRes.json();
          if (cbrData && cbrData.Valute) {
            for (const key of Object.keys(cbrData.Valute)) {
              const v = cbrData.Valute[key];
              if (v && v.CharCode && v.Value && v.Nominal) {
                rates[v.CharCode.toUpperCase()] = v.Value / v.Nominal;
              }
            }
            source = "ЦБ РФ";
          }
        }
      } catch (_) {}

      // Источник 2 (резервный / расширенный): open.er-api.com
      if (!rates.USD) {
        try {
          const erRes = await fetch("https://open.er-api.com/v6/latest/RUB");
          if (erRes.ok) {
            const erData = await erRes.json();
            if (erData && erData.rates) {
              for (const [code, perRub] of Object.entries(erData.rates)) {
                if (typeof perRub === "number" && perRub > 0 && !rates[code]) {
                  rates[code.toUpperCase()] = 1 / perRub;
                }
              }
              source = source || "ExchangeRate";
            }
          }
        } catch (_) {}
      }

      if (rates.USD) {
        chrome.storage.local.set({
          exchangeRatesCache: { updatedAt: Date.now(), rates, source }
        });
        sendResponse({ success: true, rates, source });
      } else if (cached && cached.rates) {
        sendResponse({ success: true, rates: cached.rates, source: "cache" });
      } else {
        sendResponse({ success: false, error: "Не удалось загрузить курсы валют" });
      }
    });

    return true;
  }

  // 7. Открытие F8-агента, F2 и инспектора из popup расширения
  if (request.action === "openF8FromPopup") {
    openBrowserF8InActiveTab().then(() => sendResponse({ ok: true }));
    return true;
  }

  if (request.action === "openF2FromPopup") {
    sendActionToActiveTab("triggerF2FromPopup").then((ok) => sendResponse({ ok }));
    return true;
  }

  if (request.action === "toggleInspectorFromPopup") {
    sendActionToActiveTab("toggleInspectorFromPopup").then((ok) => sendResponse({ ok }));
    return true;
  }

  // 7b. Бесплатная проверка орфографии (0 ₽) через Яндекс.Спеллер
  if (request.action === "spellcheckText") {
    spellcheckViaYandex(String(request.text || ""))
      .then((res) => sendResponse(res))
      .catch((err) => sendResponse({ success: false, error: err.message || String(err) }));
    return true;
  }

  // 7c. Переписывание текста через ИИ (вежливее / короче / официально / улучшить)
  if (request.action === "rewriteText") {
    rewriteTextViaApi(String(request.text || ""), String(request.mode || "improve"))
      .then((res) => sendResponse(res))
      .catch((err) => sendResponse({ success: false, error: err.message || String(err) }));
    return true;
  }

  // 7d. Сохранение текущей страницы + поиск соседних страниц для фонового сохранения
  if (request.action === "saveActivePageFromPopup") {
    saveActivePageAndFindSiblings(request.tabId || null)
      .then((res) => sendResponse(res))
      .catch((err) => sendResponse({ success: false, error: err.message || String(err) }));
    return true;
  }

  if (request.action === "startSiblingSaveQueue") {
    const res = startSiblingSaveQueue(request.items || [], request.batchId || null, request.batchTitle || "");
    sendResponse(res);
    return true;
  }

  if (request.action === "stopSiblingSaveQueue") {
    stopSiblingSaveQueue();
    sendResponse({ ok: true, state: getPublicQueueState() });
    return true;
  }

  if (request.action === "getSiblingSaveQueue") {
    sendResponse({ ok: true, state: getPublicQueueState() });
    return true;
  }

  if (request.action === "getSavedPagesCount") {
    VektorSavedDB.getCount()
      .then((count) => sendResponse({ ok: true, count }))
      .catch(() => sendResponse({ ok: true, count: 0 }));
    return true;
  }

  if (request.action === "openSavedPagesManager") {
    const managerUrl = chrome.runtime.getURL("saved-pages.html");
    chrome.tabs.query({ url: managerUrl }, (tabs) => {
      if (tabs && tabs.length > 0) {
        chrome.tabs.update(tabs[0].id, { active: true });
        if (tabs[0].windowId) chrome.windows.update(tabs[0].windowId, { focused: true });
      } else {
        chrome.tabs.create({ url: managerUrl });
      }
      sendResponse({ ok: true });
    });
    return true;
  }

  // 8. Приём ошибок от content.js для записи в единую папку логов
  if (request.action === "reportExtensionError") {
    reportBrowserError({
      context: request.context || "content",
      message: request.message || "Content script error",
      stack: request.stack || "",
      url: (sender && sender.tab && sender.tab.url) || request.url || "",
      extra: request.extra || null
    });
    sendResponse({ ok: true });
    return true;
  }
});

// ==================== ПОМОЩНИК ОТПРАВКИ КОМАНД В АКТИВНУЮ ВКЛАДКУ ====================
async function sendActionToActiveTab(actionName) {
  try {
    const tabs = await chrome.tabs.query({ active: true, currentWindow: true });
    const tab = tabs && tabs[0];
    if (!tab || !tab.id || !/^https?:\/\//i.test(tab.url || "")) return false;
    try {
      await chrome.tabs.sendMessage(tab.id, { action: actionName });
      return true;
    } catch (_) {
      await chrome.scripting.insertCSS({ target: { tabId: tab.id }, files: ["content.css"] }).catch(() => {});
      await chrome.scripting.executeScript({ target: { tabId: tab.id }, files: ["content.js"] }).catch(() => {});
      await new Promise((r) => setTimeout(r, 140));
      await chrome.tabs.sendMessage(tab.id, { action: actionName }).catch(() => {});
      return true;
    }
  } catch (_) {
    return false;
  }
}

// ==================== БЕСПЛАТНАЯ ОРФОГРАФИЯ (0 ₽, ЯНДЕКС.СПЕЛЛЕР) И ПЕРЕПИСЫВАНИЕ (ИИ) ====================
async function spellcheckViaYandex(rawText) {
  const text = String(rawText || "");
  if (!text.trim()) return { success: true, corrected: text, fixesCount: 0 };

  const MAX_CHUNK = 7500;
  const chunks = [];
  let offset = 0;
  while (offset < text.length) {
    let end = Math.min(text.length, offset + MAX_CHUNK);
    if (end < text.length) {
      const sp = text.lastIndexOf(" ", end);
      if (sp > offset + 2000) end = sp + 1;
    }
    chunks.push(text.slice(offset, end));
    offset = end;
  }

  let totalFixes = 0;
  const fixedChunks = [];
  for (const chunk of chunks) {
    const body = new URLSearchParams();
    body.set("text", chunk);
    body.set("lang", "ru,en,uk");
    body.set("options", "518");
    const resp = await fetch("https://speller.yandex.net/services/spellservice.json/checkText", {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded; charset=UTF-8" },
      body: body.toString()
    });
    if (!resp.ok) throw new Error(`Сервис орфографии вернул ${resp.status}`);
    const errs = await resp.json();
    if (!Array.isArray(errs) || errs.length === 0) {
      fixedChunks.push(chunk);
      continue;
    }
    errs.sort((a, b) => (b.pos || 0) - (a.pos || 0));
    let out = chunk;
    for (const item of errs) {
      const repl = Array.isArray(item.s) && item.s[0] ? String(item.s[0]) : "";
      if (!repl) continue;
      const pos = Number(item.pos);
      const len = Number(item.len);
      if (!Number.isFinite(pos) || !Number.isFinite(len) || pos < 0 || pos + len > out.length) continue;
      out = out.slice(0, pos) + repl + out.slice(pos + len);
      totalFixes += 1;
    }
    fixedChunks.push(out);
  }

  return { success: true, corrected: fixedChunks.join(""), fixesCount: totalFixes };
}

async function rewriteTextViaApi(rawText, mode) {
  const text = String(rawText || "").trim();
  if (!text) return { success: false, error: "Пустой текст" };

  const storage = await chrome.storage.local.get(["deepseekApiKey", "deepseekApiUrl", "deepseekModel"]);
  const apiKey = (storage.deepseekApiKey && storage.deepseekApiKey.trim()) || DEFAULT_DEEPSEEK_KEY;
  const apiUrl = (storage.deepseekApiUrl && storage.deepseekApiUrl.trim()) || DEFAULT_DEEPSEEK_URL;
  const model = (storage.deepseekModel && storage.deepseekModel.trim()) || DEFAULT_DEEPSEEK_MODEL;

  if (!apiKey) {
    return { success: false, error: "API-ключ не настроен. Укажите ключ в Vektor AI." };
  }

  const prompts = {
    polite: "Перепиши текст вежливее, мягче и доброжелательнее, сохранив смысл и язык оригинала. Верни ТОЛЬКО итоговый текст без кавычек и пояснений.",
    shorter: "Сократи текст, оставив только главную суть и сохранив язык оригинала. Верни ТОЛЬКО итоговый текст без кавычек и пояснений.",
    formal: "Перепиши текст в грамотном официальном деловом стиле на языке оригинала. Верни ТОЛЬКО итоговый текст без кавычек и пояснений.",
    improve: "Исправь ошибки и улучши стиль, ясность и читаемость текста, сохранив исходный смысл и язык. Верни ТОЛЬКО итоговый текст без кавычек и пояснений."
  };
  const sysPrompt = prompts[mode] || prompts.improve;

  const resp = await fetch(apiUrl, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "Authorization": `Bearer ${apiKey}`
    },
    body: JSON.stringify({
      model,
      messages: [
        { role: "system", content: sysPrompt },
        { role: "user", content: text }
      ],
      temperature: 0.4,
      max_tokens: 2400,
      ...(apiUrl.includes("routerai.ru") && /deepseek/i.test(model) ? { reasoning: { enabled: false } } : {})
    })
  });

  const data = await resp.json().catch(() => null);
  if (!resp.ok) {
    const errMsg = (data && data.error && (data.error.message || data.error)) || `Ошибка API (${resp.status})`;
    return { success: false, error: errMsg };
  }
  const result = data && data.choices && data.choices[0] && data.choices[0].message && data.choices[0].message.content
    ? String(data.choices[0].message.content).trim()
    : "";
  if (!result) return { success: false, error: "Пустой ответ от ИИ." };
  return { success: true, result };
}

// ==================== СОХРАНЕНИЕ СТРАНИЦ И ОЧЕРЕДЬ СОСЕДНИХ СТРАНИЦ (ПО ОДНОЙ) ====================
function extractPageSnapshotInPage(includeSiblings) {
  try {
    const pageUrl = location.href;
    const baseOrigin = location.origin;
    const title = (document.title || location.hostname || "Страница").trim();
    const domain = location.hostname || "";

    // Favicon
    let favicon = "";
    const iconLink = document.querySelector('link[rel~="icon"], link[rel="shortcut icon"]');
    if (iconLink && iconLink.href) favicon = iconLink.href;
    else favicon = `${baseOrigin}/favicon.ico`;

    // 1. Полный визуальный снимок HTML (без скриптов и без UI Vektor AI)
    const clone = document.documentElement.cloneNode(true);
    clone.querySelectorAll(
      "script, noscript, .edge-quick-toolbar, .edge-quick-translate-card, .edge-vektor-toast, .edge-ocr-overlay, .edge-inspect-hover-box, .edge-inspect-banner, .edge-undo-orb"
    ).forEach((el) => el.remove());

    // Делаем ссылки и картинки абсолютными, чтобы снимок открывался локально
    clone.querySelectorAll("a[href]").forEach((a) => {
      try { a.setAttribute("href", new URL(a.getAttribute("href"), pageUrl).href); } catch (_) {}
    });
    clone.querySelectorAll("img[src]").forEach((img) => {
      try { img.setAttribute("src", new URL(img.getAttribute("src"), pageUrl).href); } catch (_) {}
    });
    clone.querySelectorAll("link[href]").forEach((lnk) => {
      try { lnk.setAttribute("href", new URL(lnk.getAttribute("href"), pageUrl).href); } catch (_) {}
    });

    // Встраиваем доступные same-origin CSS стили внутрь <head> для офлайн-просмотра
    let inlinedCss = "";
    const MAX_CSS_LEN = 450000;
    try {
      for (const sheet of Array.from(document.styleSheets || [])) {
        if (inlinedCss.length >= MAX_CSS_LEN) break;
        try {
          const rules = sheet.cssRules;
          if (!rules) continue;
          let buf = "";
          for (let i = 0; i < rules.length; i++) {
            buf += rules[i].cssText + "\n";
            if (inlinedCss.length + buf.length >= MAX_CSS_LEN) break;
          }
          inlinedCss += buf;
        } catch (_) {
          // Cross-origin stylesheet — останется через абсолютный <link href="...">
        }
      }
    } catch (_) {}

    let head = clone.querySelector("head");
    if (!head) {
      head = document.createElement("head");
      clone.insertBefore(head, clone.firstChild);
    }
    if (!head.querySelector("base")) {
      const baseEl = document.createElement("base");
      baseEl.setAttribute("href", pageUrl);
      head.insertBefore(baseEl, head.firstChild);
    }
    if (inlinedCss) {
      const styleEl = document.createElement("style");
      styleEl.setAttribute("data-vektor-inlined", "1");
      styleEl.textContent = inlinedCss;
      head.appendChild(styleEl);
    }

    let fullHtml = "<!DOCTYPE html>\n" + clone.outerHTML;
    if (fullHtml.length > 3600000) {
      fullHtml = fullHtml.slice(0, 3600000) + "\n<!-- truncated by Vektor AI -->";
    }

    // 2. Чистый текст и Режим чтения
    const mainRoot =
      document.querySelector("article") ||
      document.querySelector("main") ||
      document.querySelector('[role="main"]') ||
      document.body;

    const readerClone = mainRoot ? mainRoot.cloneNode(true) : document.createElement("div");
    readerClone.querySelectorAll(
      "script, style, noscript, nav, footer, aside, iframe, svg, form, button, input, .edge-quick-toolbar, .edge-quick-translate-card, .edge-vektor-toast"
    ).forEach((el) => el.remove());

    readerClone.querySelectorAll("*").forEach((el) => {
      for (const attr of Array.from(el.attributes || [])) {
        const name = attr.name.toLowerCase();
        if (name.startsWith("on") || name === "style" || name === "class" || name === "id") {
          el.removeAttribute(attr.name);
        }
      }
      if (el.tagName === "A" && el.getAttribute("href")) {
        try {
          el.setAttribute("href", new URL(el.getAttribute("href"), pageUrl).href);
          el.setAttribute("target", "_blank");
          el.setAttribute("rel", "noopener");
        } catch (_) {}
      }
      if (el.tagName === "IMG" && el.getAttribute("src")) {
        try { el.setAttribute("src", new URL(el.getAttribute("src"), pageUrl).href); } catch (_) {}
      }
    });

    const plainText = String((mainRoot && mainRoot.innerText) || document.body.innerText || "")
      .replace(/[ \t]+/g, " ")
      .replace(/\n{3,}/g, "\n\n")
      .trim()
      .slice(0, 250000);

    const excerpt = plainText.replace(/\s+/g, " ").slice(0, 280);
    const wordCount = plainText ? plainText.split(/\s+/).filter(Boolean).length : 0;
    const readerHtml = readerClone.innerHTML.slice(0, 800000);

    // 3. Поиск соседних страниц на этом же сайте
    const siblings = [];
    if (includeSiblings) {
      const currentNoHash = pageUrl.split("#")[0];
      const curUrlObj = new URL(pageUrl);
      const curParts = curUrlObj.pathname.split("/").filter(Boolean);
      const parentPrefix = curParts.length > 1 ? "/" + curParts.slice(0, -1).join("/") + "/" : "/";

      const badPathRe = /(\/login|\/logout|\/signin|\/signup|\/register|\/auth|\/cart|\/checkout|\/privacy|\/terms|\/cookie|\/account|\/settings|\/search)/i;
      const badExtRe = /\.(zip|rar|7z|exe|msi|dmg|iso|pdf|mp4|webm|mp3|wav|jpg|jpeg|png|gif|webp|svg|ico|css|js|xml|json)$/i;
      const nextPrevRe = /(следующ|предыдущ|далее|назад|глава|часть|урок|шаг|страница|next|prev|chapter|part|lesson|page\s*\d+)/i;

      const seen = new Set([currentNoHash]);
      const candidates = [];

      document.querySelectorAll("a[href]").forEach((a) => {
        try {
          const rawHref = (a.getAttribute("href") || "").trim();
          if (!rawHref || rawHref.startsWith("#") || rawHref.startsWith("javascript:") || rawHref.startsWith("mailto:") || rawHref.startsWith("tel:")) return;
          const u = new URL(rawHref, pageUrl);
          if (u.origin !== baseOrigin) return;
          if (!/^https?:$/i.test(u.protocol)) return;
          u.hash = "";
          const norm = u.toString();
          if (seen.has(norm)) return;
          if (badPathRe.test(u.pathname) || badExtRe.test(u.pathname)) return;

          const text = (a.textContent || a.getAttribute("title") || a.getAttribute("aria-label") || "")
            .replace(/\s+/g, " ")
            .trim();
          if (!text || text.length < 2) return;

          seen.add(norm);

          let score = 0;
          const rel = (a.getAttribute("rel") || "").toLowerCase();
          if (rel.includes("next") || rel.includes("prev")) score += 60;
          if (nextPrevRe.test(text)) score += 45;
          const sameSection = parentPrefix !== "/" && u.pathname.startsWith(parentPrefix);
          if (sameSection) score += 35;
          if (a.closest("nav, aside, [class*='sidebar' i], [class*='toc' i], [class*='paginat' i], [class*='pager' i], [class*='menu' i]")) score += 25;
          if (a.closest("article, main, [role='main']")) score += 18;
          if (text.length >= 4 && text.length <= 90) score += 12;
          if (u.pathname === "/" || u.pathname === "") score -= 25;

          candidates.push({
            url: norm,
            title: text.slice(0, 110),
            sameSection,
            score
          });
        } catch (_) {}
      });

      candidates.sort((a, b) => b.score - a.score);
      for (const c of candidates.slice(0, 20)) {
        siblings.push({ url: c.url, title: c.title, sameSection: c.sameSection });
      }
    }

    return {
      ok: true,
      snapshot: {
        url: pageUrl,
        title,
        domain,
        favicon,
        excerpt,
        plainText,
        wordCount,
        readerHtml,
        html: fullHtml
      },
      siblings
    };
  } catch (err) {
    return { ok: false, error: err && err.message ? err.message : String(err) };
  }
}

async function captureSnapshotFromTabId(tabId, includeSiblings = false) {
  const results = await chrome.scripting.executeScript({
    target: { tabId },
    func: extractPageSnapshotInPage,
    args: [Boolean(includeSiblings)]
  });
  const first = results && results[0] && results[0].result;
  if (!first || !first.ok || !first.snapshot) {
    throw new Error((first && first.error) || "Не удалось прочитать содержимое страницы");
  }
  return first;
}

async function saveActivePageAndFindSiblings(preferredTabId) {
  let tab = null;
  if (preferredTabId) {
    tab = await chrome.tabs.get(preferredTabId).catch(() => null);
  }
  if (!tab) {
    const tabs = await chrome.tabs.query({ active: true, currentWindow: true });
    tab = tabs && tabs[0];
  }
  if (!tab || !tab.id || !/^https?:\/\//i.test(tab.url || "")) {
    return { success: false, error: "Эту системную вкладку нельзя сохранить. Откройте обычный сайт (http/https)." };
  }

  const captured = await captureSnapshotFromTabId(tab.id, true);
  const batchId = `batch_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
  const saved = await VektorSavedDB.putPage({
    ...captured.snapshot,
    batchId,
    batchTitle: captured.snapshot.title,
    isSibling: false
  });

  // Отмечаем, какие соседние страницы уже сохранены
  const existingSet = await VektorSavedDB.getAllUrlSet();
  const siblings = (captured.siblings || []).map((s) => ({
    ...s,
    alreadySaved: existingSet.has(VektorSavedDB.normalizeUrlKey(s.url))
  }));

  const totalCount = await VektorSavedDB.getCount();
  broadcastSavedPagesUpdated();

  return {
    success: true,
    saved,
    batchId,
    batchTitle: saved.title,
    siblings,
    totalCount
  };
}

const siblingQueue = {
  running: false,
  cancelled: false,
  batchId: null,
  batchTitle: "",
  items: [],
  currentIndex: 0,
  savedCount: 0,
  errorCount: 0,
  activeBgTabId: null
};

function getPublicQueueState() {
  return {
    running: siblingQueue.running,
    cancelled: siblingQueue.cancelled,
    batchId: siblingQueue.batchId,
    batchTitle: siblingQueue.batchTitle,
    total: siblingQueue.items.length,
    currentIndex: siblingQueue.currentIndex,
    savedCount: siblingQueue.savedCount,
    errorCount: siblingQueue.errorCount,
    currentItem: siblingQueue.items[siblingQueue.currentIndex] || null,
    items: siblingQueue.items.map((it) => ({
      url: it.url,
      title: it.title,
      status: it.status,
      error: it.error || ""
    }))
  };
}

function broadcastQueueProgress() {
  const state = getPublicQueueState();
  chrome.runtime.sendMessage({ action: "siblingQueueProgress", state }).catch(() => {});
}

function broadcastSavedPagesUpdated() {
  VektorSavedDB.getCount().then((count) => {
    chrome.runtime.sendMessage({ action: "savedPagesUpdated", count }).catch(() => {});
  }).catch(() => {});
}

function updateQueueBadge(text, color) {
  try {
    chrome.action.setBadgeText({ text: String(text || "") });
    if (color) chrome.action.setBadgeBackgroundColor({ color });
  } catch (_) {}
}

function waitForBgTabLoad(tabId, timeoutMs = 18000) {
  return new Promise((resolve) => {
    let done = false;
    const finish = () => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      chrome.tabs.onUpdated.removeListener(onUpdated);
      chrome.tabs.onRemoved.removeListener(onRemoved);
      resolve();
    };
    const timer = setTimeout(finish, timeoutMs);
    const onUpdated = (id, changeInfo) => {
      if (id === tabId && changeInfo.status === "complete") {
        // Небольшая пауза на дорендер JS
        setTimeout(finish, 750);
      }
    };
    const onRemoved = (id) => {
      if (id === tabId) finish();
    };
    chrome.tabs.onUpdated.addListener(onUpdated);
    chrome.tabs.onRemoved.addListener(onRemoved);
  });
}

function stopSiblingSaveQueue() {
  siblingQueue.cancelled = true;
  if (siblingQueue.activeBgTabId) {
    const tid = siblingQueue.activeBgTabId;
    siblingQueue.activeBgTabId = null;
    chrome.tabs.remove(tid).catch(() => {});
  }
  broadcastQueueProgress();
}

function startSiblingSaveQueue(items, batchId, batchTitle) {
  if (siblingQueue.running) {
    return { ok: false, error: "Фоновое сохранение уже идёт", state: getPublicQueueState() };
  }
  const clean = (Array.isArray(items) ? items : [])
    .filter((it) => it && /^https?:\/\//i.test(String(it.url || "")))
    .slice(0, 25)
    .map((it) => ({
      url: String(it.url),
      title: String(it.title || it.url),
      status: "pending",
      error: ""
    }));

  if (clean.length === 0) {
    return { ok: false, error: "Не выбрано ни одной страницы", state: getPublicQueueState() };
  }

  siblingQueue.running = true;
  siblingQueue.cancelled = false;
  siblingQueue.batchId = batchId || `batch_${Date.now()}`;
  siblingQueue.batchTitle = batchTitle || "Соседние страницы";
  siblingQueue.items = clean;
  siblingQueue.currentIndex = 0;
  siblingQueue.savedCount = 0;
  siblingQueue.errorCount = 0;
  siblingQueue.activeBgTabId = null;

  runSiblingQueueWorker();
  return { ok: true, state: getPublicQueueState() };
}

async function runSiblingQueueWorker() {
  updateQueueBadge(`0/${siblingQueue.items.length}`, "#6366f1");
  broadcastQueueProgress();

  try {
    for (let i = 0; i < siblingQueue.items.length; i++) {
      if (siblingQueue.cancelled) break;
      siblingQueue.currentIndex = i;
      const item = siblingQueue.items[i];
      item.status = "saving";
      updateQueueBadge(`${i + 1}/${siblingQueue.items.length}`, "#6366f1");
      broadcastQueueProgress();

      let bgTab = null;
      try {
        // Строго 1 неактивная вкладка за раз, чтобы не нагружать ПК
        bgTab = await chrome.tabs.create({ url: item.url, active: false });
        siblingQueue.activeBgTabId = bgTab.id;
        await waitForBgTabLoad(bgTab.id, 18000);
        if (siblingQueue.cancelled) break;

        const captured = await captureSnapshotFromTabId(bgTab.id, false);
        await VektorSavedDB.putPage({
          ...captured.snapshot,
          batchId: siblingQueue.batchId,
          batchTitle: siblingQueue.batchTitle,
          isSibling: true
        });
        item.status = "done";
        siblingQueue.savedCount += 1;
        broadcastSavedPagesUpdated();
      } catch (err) {
        item.status = "error";
        item.error = err && err.message ? err.message : "Ошибка загрузки";
        siblingQueue.errorCount += 1;
      } finally {
        if (bgTab && bgTab.id) {
          siblingQueue.activeBgTabId = null;
          await chrome.tabs.remove(bgTab.id).catch(() => {});
        }
      }

      broadcastQueueProgress();
      // Щадящая пауза между страницами, чтобы ПК не нагружался
      if (!siblingQueue.cancelled && i < siblingQueue.items.length - 1) {
        await new Promise((r) => setTimeout(r, 900));
      }
    }
  } finally {
    siblingQueue.running = false;
    siblingQueue.activeBgTabId = null;
    if (siblingQueue.cancelled) {
      updateQueueBadge("", "#6366f1");
    } else {
      updateQueueBadge("✓", "#10b981");
      setTimeout(() => updateQueueBadge("", "#6366f1"), 2600);
    }
    broadcastQueueProgress();
  }
}

// ==================== АВТО-ОБНОВЛЕНИЕ (SELF-RELOAD) РАСШИРЕНИЯ ====================
let autoReloadChecking = false;
let lastAutoReloadCheckAt = 0;

function detectCurrentBrowserId() {
  try {
    const brands = (navigator.userAgentData && Array.isArray(navigator.userAgentData.brands))
      ? navigator.userAgentData.brands.map((b) => String(b.brand || "").toLowerCase()).join(" ")
      : "";
    const ua = String(navigator.userAgent || "").toLowerCase();
    const all = `${brands} ${ua}`;
    if (all.includes("yabrowser") || all.includes("yandex")) return "yandex";
    if (all.includes("edg/") || all.includes("microsoft edge")) return "edge";
    if (all.includes("opr/") || all.includes("opera")) return "opera";
    if (all.includes("vivaldi")) return "vivaldi";
    if (all.includes("brave")) return "brave";
    if (all.includes("arc")) return "arc";
    if (all.includes("centbrowser")) return "cent";
    if (all.includes("thorium")) return "thorium";
    if (all.includes("atom")) return "atom";
    if (all.includes("google chrome") || all.includes("chrome/")) return "chrome";
    if (all.includes("chromium")) return "chromium";
  } catch (_) {}
  return "chromium";
}

async function triggerSafeSelfReload(targetKey) {
  try {
    const stored = await chrome.storage.local.get(["lastAutoReloadAttempt"]);
    const prev = stored && stored.lastAutoReloadAttempt;
    if (prev && prev.key === targetKey && Date.now() - Number(prev.at || 0) < 60000) {
      return false;
    }
    await chrome.storage.local.set({
      lastAutoReloadAttempt: { key: targetKey, at: Date.now() }
    });
    chrome.runtime.reload();
    return true;
  } catch (_) {
    return false;
  }
}

async function applySyncedDesktopKeys(syncedKeys) {
  try {
    if (!syncedKeys || typeof syncedKeys !== "object") return;
    const dsKey = String(syncedKeys.deepseekApiKey || "").trim();
    const dsUrl = String(syncedKeys.deepseekApiUrl || "").trim();
    const gemKey = String(syncedKeys.geminiApiKey || "").trim();
    const cur = await chrome.storage.local.get(["deepseekApiKey", "deepseekApiUrl", "geminiApiKey"]);
    const patch = {};
    if (dsKey && dsKey !== String(cur.deepseekApiKey || "").trim()) patch.deepseekApiKey = dsKey;
    if (dsUrl && dsUrl !== String(cur.deepseekApiUrl || "").trim()) patch.deepseekApiUrl = dsUrl;
    if (gemKey && gemKey !== String(cur.geminiApiKey || "").trim()) patch.geminiApiKey = gemKey;
    if (Object.keys(patch).length > 0) {
      await chrome.storage.local.set(patch);
      if (patch.deepseekApiKey) routerBalanceCache = { value: null, updatedAt: 0 };
    }
  } catch (_) {}
}

async function syncKeysFromDesktopOnce() {
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), 900);
  try {
    const resp = await fetch(`${DESKTOP_BRIDGE_URL}?sync=1&t=${Date.now()}`, { cache: "no-store", signal: ctrl.signal });
    if (resp.ok) {
      const info = await resp.json();
      if (info && info.syncedKeys) await applySyncedDesktopKeys(info.syncedKeys);
    }
  } catch (_) {
  } finally {
    clearTimeout(t);
  }
}

async function checkForExtensionSelfUpdate(force = false) {
  const now = Date.now();
  if (autoReloadChecking) return;
  if (!force && now - lastAutoReloadCheckAt < 2800) return;
  autoReloadChecking = true;
  lastAutoReloadCheckAt = now;

  try {
    const manifestVer = chrome.runtime.getManifest().version || "";
    const browserId = detectCurrentBrowserId();
    const extId = chrome.runtime.id || "";

    // 1. Проверяем локальный ext-meta.json прямо с диска (работает даже без запущенного Desktop-приложения)
    try {
      const metaUrl = chrome.runtime.getURL("ext-meta.json") + "?t=" + now;
      const metaResp = await fetch(metaUrl, { cache: "no-store" });
      if (metaResp.ok) {
        const diskMeta = await metaResp.json();
        const diskBuild = String(diskMeta && diskMeta.buildId || "").trim();
        const diskVer = String(diskMeta && diskMeta.version || "").trim();
        if ((diskBuild && diskBuild !== EXT_BUILD_ID) || (diskVer && manifestVer && diskVer !== manifestVer)) {
          const reloaded = await triggerSafeSelfReload(`disk:${diskBuild || diskVer}`);
          if (reloaded) return;
        }
      }
    } catch (_) {}

    // 2. Пингуем локальный мост Desktop-приложения (статус «Подключено», автообновление и удаление в 1 клик)
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 1400);
    try {
      const pingUrl =
        `${DESKTOP_BRIDGE_URL}?version=${encodeURIComponent(manifestVer)}` +
        `&buildId=${encodeURIComponent(EXT_BUILD_ID)}` +
        `&browserId=${encodeURIComponent(browserId)}` +
        `&extId=${encodeURIComponent(extId)}&t=${now}`;
      const resp = await fetch(pingUrl, { cache: "no-store", signal: ctrl.signal });
      if (resp.ok) {
        const info = await resp.json();

        // Автоматическая синхронизация API-ключей с Desktop-приложением по localhost
        if (info && info.syncedKeys) {
          applySyncedDesktopKeys(info.syncedKeys);
        }

        // Обрабатываем мгновенные команды от Desktop-приложения (open-f8, uninstall, reload)
        if (info && info.action) {
          const handled = await handleDesktopBridgeAction(info.action, info);
          if (handled) return;
        }

        const remoteBuild = String(info && info.buildId || "").trim();
        const reloadNonce = Number(info && info.reloadNonce || 0);
        if (remoteBuild && remoteBuild !== EXT_BUILD_ID) {
          const reloaded = await triggerSafeSelfReload(`desktop:${remoteBuild}`);
          if (reloaded) return;
        }
        if (reloadNonce > 0) {
          const st = await chrome.storage.local.get(["lastHandledReloadNonce"]);
          const handled = Number(st && st.lastHandledReloadNonce || 0);
          if (reloadNonce > handled) {
            await chrome.storage.local.set({ lastHandledReloadNonce: reloadNonce });
            const reloaded = await triggerSafeSelfReload(`nonce:${reloadNonce}`);
            if (reloaded) return;
          }
        }
      }
    } catch (_) {
      // Desktop-приложение может быть не запущено — это нормально
    } finally {
      clearTimeout(timer);
    }
  } finally {
    autoReloadChecking = false;
  }
}

async function queryActiveHttpTab() {
  let tabs = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
  if (!tabs || !tabs.length) {
    tabs = await chrome.tabs.query({ active: true });
  }
  const tab = (tabs || []).find((t) => t && t.id && /^https?:\/\//i.test(t.url || "")) || (tabs && tabs[0]);
  if (!tab || !tab.id || !/^https?:\/\//i.test(tab.url || "")) return null;
  return tab;
}

async function sendToActiveTabWithAutoInject(message) {
  const tab = await queryActiveHttpTab();
  if (!tab) return null;
  try {
    return await chrome.tabs.sendMessage(tab.id, message);
  } catch (_) {
    try {
      await chrome.scripting.insertCSS({ target: { tabId: tab.id }, files: ["content.css"] });
      await chrome.scripting.executeScript({ target: { tabId: tab.id }, files: ["content.js"] });
      return await chrome.tabs.sendMessage(tab.id, message);
    } catch (_) {
      return null;
    }
  }
}

async function openBrowserF8InActiveTab() {
  try {
    await sendToActiveTabWithAutoInject({ action: "openGeminiAgent" });
  } catch (_) {}
}

async function handleDesktopBridgeAction(action, info) {
  addExtBreadcrumb("bridge:cmd", action);
  if (action === "open-f8") {
    await openBrowserF8InActiveTab();
    return true;
  }
  if (action === "inspect-screen-rect") {
    const requestId = (info && info.requestId) || "";
    let result = { found: false };
    try {
      const resp = await sendToActiveTabWithAutoInject({
        action: "inspectScreenRect",
        rect: info && info.rect,
        osScale: (info && info.osScale) || 1
      });
      if (resp && typeof resp === "object") result = resp;
    } catch (_) {}
    if (requestId) {
      try {
        await fetch("http://127.0.0.1:38472/bridge-reply", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ requestId, result })
        });
      } catch (_) {}
    }
    return true;
  }
  if (action === "click-inspected-element") {
    try {
      await sendToActiveTabWithAutoInject({
        action: "clickInspectedElement",
        clickId: info && info.clickId
      });
    } catch (_) {}
    return true;
  }
  if (action === "edit-inspected-element") {
    const requestId = (info && info.requestId) || "";
    let result = { ok: false, error: "Не удалось связаться со страницей" };
    try {
      const resp = await sendToActiveTabWithAutoInject({
        action: "editInspectedElement",
        clickId: info && info.clickId,
        mode: (info && info.mode) || "fields",
        text: info && info.text,
        linkVal: info && info.linkVal,
        html: info && info.html
      });
      if (resp && typeof resp === "object") result = resp;
    } catch (_) {}
    if (requestId) {
      try {
        await fetch("http://127.0.0.1:38472/bridge-reply", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ requestId, result })
        });
      } catch (_) {}
    }
    return true;
  }
  if (action === "uninstall") {
    try {
      if (chrome.management && typeof chrome.management.uninstallSelf === "function") {
        await chrome.management.uninstallSelf({ showConfirmDialog: false });
        return true;
      }
    } catch (err) {
      reportBrowserError({
        context: "uninstallSelf",
        message: (err && err.message) || String(err || "uninstallSelf failed"),
        stack: (err && err.stack) || ""
      });
    }
    // Если самоудаление недоступно — открываем сразу карточку расширения
    try {
      const id = chrome.runtime.id || "";
      chrome.tabs.create({ url: id ? `chrome://extensions/?id=${id}` : "chrome://extensions" }).catch(() => {});
    } catch (_) {}
    return true;
  }
  if (action === "reload") {
    const key = `cmd:${(info && info.nonce) || Date.now()}`;
    return await triggerSafeSelfReload(key);
  }
  return false;
}

// Мгновенный long-poll канал для команд от Desktop (открытие F8, удаление, перезагрузка за <5 мс)
let desktopListenRunning = false;
async function startDesktopCommandListener() {
  if (desktopListenRunning) return;
  desktopListenRunning = true;
  try {
    while (true) {
      const ctrl = new AbortController();
      const timeout = setTimeout(() => ctrl.abort(), 22000);
      try {
        const manifestVer = chrome.runtime.getManifest().version || "";
        const browserId = detectCurrentBrowserId();
        const extId = chrome.runtime.id || "";
        const url =
          `${DESKTOP_LISTEN_URL}?version=${encodeURIComponent(manifestVer)}` +
          `&buildId=${encodeURIComponent(EXT_BUILD_ID)}` +
          `&browserId=${encodeURIComponent(browserId)}` +
          `&extId=${encodeURIComponent(extId)}&t=${Date.now()}`;
        const resp = await fetch(url, { cache: "no-store", signal: ctrl.signal });
        clearTimeout(timeout);
        if (resp.ok) {
          const data = await resp.json();
          if (data && data.action) {
            await handleDesktopBridgeAction(data.action, data);
          }
          continue;
        }
      } catch (_) {
        clearTimeout(timeout);
      }
      // Если Desktop не запущен или соединение оборвалось — мягкая пауза 4с
      await new Promise((r) => setTimeout(r, 4000));
    }
  } finally {
    desktopListenRunning = false;
  }
}

// Если расширение только что перезагрузилось на новый buildId, переинжектируем вкладки без F5
chrome.storage.local.get(["lastInjectedBuildId"], (res) => {
  if (!res || res.lastInjectedBuildId !== EXT_BUILD_ID) {
    chrome.storage.local.set({ lastInjectedBuildId: EXT_BUILD_ID });
    reinjectAllOpenTabs();
  }
});

// Будильник MV3 + быстрый поллинг, пока сервис-воркер активен
try {
  if (chrome.alarms) {
    chrome.alarms.create("deepseek-ext-autoupdate", { periodInMinutes: 0.5 });
    chrome.alarms.onAlarm.addListener((alarm) => {
      if (alarm && alarm.name === "deepseek-ext-autoupdate") {
        checkForExtensionSelfUpdate(true);
      }
    });
  }
} catch (_) {}

chrome.tabs.onActivated.addListener(() => {
  checkForExtensionSelfUpdate(false);
});

if (chrome.windows && chrome.windows.onFocusChanged) {
  chrome.windows.onFocusChanged.addListener((winId) => {
    if (winId !== chrome.windows.WINDOW_ID_NONE) {
      checkForExtensionSelfUpdate(false);
    }
  });
}

// ==================== ЕДИНОЕ ЛОГГИРОВАНИЕ ОШИБОК БРАУЗЕРНОЙ ВЕРСИИ ====================
let flushingErrorLogs = false;
const extBreadcrumbs = [];

function addExtBreadcrumb(event, detail = "") {
  try {
    const d = new Date();
    const pad = (n) => String(n).padStart(2, "0");
    const t = `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
    extBreadcrumbs.push(`[${t}] ${event}${detail ? `: ${String(detail).slice(0, 100)}` : ""}`);
    while (extBreadcrumbs.length > 12) extBreadcrumbs.shift();
  } catch (_) {}
}

async function flushPendingBrowserErrors() {
  if (flushingErrorLogs) return;
  flushingErrorLogs = true;
  try {
    const stored = await chrome.storage.local.get(["pendingBrowserErrorLogs"]);
    const queue = Array.isArray(stored && stored.pendingBrowserErrorLogs) ? stored.pendingBrowserErrorLogs : [];
    if (!queue.length) return;

    const ctrl = new AbortController();
    const t = setTimeout(() => ctrl.abort(), 1600);
    try {
      const resp = await fetch(DESKTOP_LOG_URL, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ entries: queue }),
        signal: ctrl.signal
      });
      clearTimeout(t);
      if (resp.ok) {
        await chrome.storage.local.set({ pendingBrowserErrorLogs: [] });
      }
    } catch (_) {
      clearTimeout(t);
    }
  } catch (_) {
  } finally {
    flushingErrorLogs = false;
  }
}

async function reportBrowserError({ context = "background", message = "", stack = "", url = "", extra = null } = {}) {
  const entry = {
    version: (chrome.runtime.getManifest && chrome.runtime.getManifest().version) || "",
    browserId: detectCurrentBrowserId(),
    context: String(context || "background"),
    message: String(message || "Unknown error").slice(0, 1200),
    stack: String(stack || "").slice(0, 4000),
    url: String(url || "").slice(0, 400),
    extra: {
      extId: (chrome.runtime && chrome.runtime.id) || "",
      buildId: EXT_BUILD_ID,
      userAgent: String((typeof navigator !== "undefined" && navigator.userAgent) || "").slice(0, 180),
      recentEvents: extBreadcrumbs.slice(-12),
      ...(extra && typeof extra === "object" ? extra : {})
    },
    timestamp: new Date().toISOString()
  };

  // Пробуем отправить сразу в Desktop-мост; если Desktop закрыт — буферизуем в storage.local до запуска
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), 1500);
  try {
    const resp = await fetch(DESKTOP_LOG_URL, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(entry),
      signal: ctrl.signal
    });
    clearTimeout(t);
    if (resp.ok) {
      flushPendingBrowserErrors();
      return;
    }
  } catch (_) {
    clearTimeout(t);
  }

  try {
    const stored = await chrome.storage.local.get(["pendingBrowserErrorLogs"]);
    const queue = Array.isArray(stored && stored.pendingBrowserErrorLogs) ? stored.pendingBrowserErrorLogs : [];
    queue.push(entry);
    while (queue.length > 25) queue.shift();
    await chrome.storage.local.set({ pendingBrowserErrorLogs: queue });
  } catch (_) {}
}

self.addEventListener("error", (ev) => {
  reportBrowserError({
    context: "background:error",
    message: (ev && ev.message) || "Service worker error",
    stack: (ev && ev.error && ev.error.stack) || `${(ev && ev.filename) || ""}:${(ev && ev.lineno) || 0}`
  });
});

self.addEventListener("unhandledrejection", (ev) => {
  const r = ev && ev.reason;
  reportBrowserError({
    context: "background:unhandledrejection",
    message: (r && r.message) || String(r || "Unhandled rejection"),
    stack: (r && r.stack) || ""
  });
});

// ==================== ОТПРАВКА ТРАТ БРАУЗЕРА В ИСТОРИЮ БАЛАНСА ====================
let flushingBalanceLogs = false;

async function flushPendingBrowserBalances() {
  if (flushingBalanceLogs) return;
  flushingBalanceLogs = true;
  try {
    const stored = await chrome.storage.local.get(["pendingBrowserBalanceLogs"]);
    const queue = Array.isArray(stored && stored.pendingBrowserBalanceLogs) ? stored.pendingBrowserBalanceLogs : [];
    if (!queue.length) return;
    const ctrl = new AbortController();
    const t = setTimeout(() => ctrl.abort(), 1600);
    try {
      const resp = await fetch(DESKTOP_BALANCE_URL, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ entries: queue }),
        signal: ctrl.signal
      });
      clearTimeout(t);
      if (resp.ok) {
        await chrome.storage.local.set({ pendingBrowserBalanceLogs: [] });
      }
    } catch (_) {
      clearTimeout(t);
    }
  } catch (_) {
  } finally {
    flushingBalanceLogs = false;
  }
}

async function reportBrowserBalanceEntry(entry) {
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), 1500);
  try {
    const resp = await fetch(DESKTOP_BALANCE_URL, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(entry),
      signal: ctrl.signal
    });
    clearTimeout(t);
    if (resp.ok) {
      flushPendingBrowserBalances();
      return;
    }
  } catch (_) {
    clearTimeout(t);
  }
  try {
    const stored = await chrome.storage.local.get(["pendingBrowserBalanceLogs"]);
    const queue = Array.isArray(stored && stored.pendingBrowserBalanceLogs) ? stored.pendingBrowserBalanceLogs : [];
    queue.push(entry);
    while (queue.length > 50) queue.shift();
    await chrome.storage.local.set({ pendingBrowserBalanceLogs: queue });
  } catch (_) {}
}

function trackBrowserRouterAiSpend(beforeVal, action, model, detail) {
  const cleanDetail = String(detail || "").replace(/\s+/g, " ").trim().slice(0, 140);
  setTimeout(async () => {
    const r = await fetchRouterAiBalance(true);
    const spent1 = r.success && typeof beforeVal === "number" ? Math.max(0, beforeVal - r.balance) : 0;
    if (spent1 > 0.00005) {
      reportBrowserBalanceEntry({
        type: "spend",
        amount: spent1,
        balanceAfter: r.balance,
        action,
        model,
        detail: cleanDetail,
        timestamp: new Date().toISOString()
      });
    } else {
      setTimeout(async () => {
        const r2 = await fetchRouterAiBalance(true);
        const spent2 = r2.success && typeof beforeVal === "number" ? Math.max(0, beforeVal - r2.balance) : 0;
        if (spent2 > 0.00005) {
          reportBrowserBalanceEntry({
            type: "spend",
            amount: spent2,
            balanceAfter: r2.balance,
            action,
            model,
            detail: cleanDetail,
            timestamp: new Date().toISOString()
          });
        }
      }, 3000);
    }
  }, 2200);
}

setInterval(() => {
  checkForExtensionSelfUpdate(false);
  startDesktopCommandListener();
  flushPendingBrowserErrors();
  flushPendingBrowserBalances();
}, 3000);

checkForExtensionSelfUpdate(true);
startDesktopCommandListener();
flushPendingBrowserErrors();
flushPendingBrowserBalances();
