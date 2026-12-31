"use strict";

const http = require("http");
const crypto = require("crypto");

/**
 * Разбирает data:image/...;base64,... в бинарный буфер и MIME-тип.
 */
function parseImageDataUrl(dataUrl) {
  const m = String(dataUrl || "").match(/^data:(image\/(?:png|jpeg|jpg|webp));base64,([A-Za-z0-9+/=]+)$/i);
  if (!m) return null;
  const rawMime = m[1].toLowerCase();
  const mime = rawMime === "image/jpg" ? "image/jpeg" : rawMime;
  const buffer = Buffer.from(m[2], "base64");
  if (!buffer.length) return null;
  return { buffer, mime };
}

/**
 * Подготавливает изображение для визуального поиска: ограничивает длинную сторону 1400px
 * и кодирует в JPEG (q85) через nativeImage, чтобы форма быстро отправлялась из браузера.
 */
function prepareImageForVisualSearch(dataUrl, nativeImageModule = null) {
  const parsed = parseImageDataUrl(dataUrl);
  if (!parsed) return null;

  let buffer = parsed.buffer;
  let mime = parsed.mime;
  let width = 0;
  let height = 0;

  if (nativeImageModule && typeof nativeImageModule.createFromDataURL === "function") {
    try {
      let img = nativeImageModule.createFromDataURL(dataUrl);
      if (img && !img.isEmpty()) {
        let sz = img.getSize();
        width = sz.width || 0;
        height = sz.height || 0;
        const maxSide = Math.max(width, height);
        if (maxSide > 1400) {
          const scale = 1400 / maxSide;
          const nw = Math.max(1, Math.round(width * scale));
          const nh = Math.max(1, Math.round(height * scale));
          img = img.resize({ width: nw, height: nh, quality: "good" });
          sz = img.getSize();
          width = sz.width || nw;
          height = sz.height || nh;
        }
        const jpg = img.toJPEG(85);
        if (jpg && jpg.length) {
          buffer = jpg;
          mime = "image/jpeg";
        }
      }
    } catch (_) {}
  }

  const ext = mime === "image/png" ? "png" : (mime === "image/webp" ? "webp" : "jpg");
  return {
    buffer,
    mime,
    filename: `vektor-search.${ext}`,
    width,
    height
  };
}

/**
 * Формирует одноразовую HTML-страницу, которая из родной сессии браузера
 * отправляет POST-форму с base64-картинкой в Bing Visual Search.
 */
function buildBingVisualSearchHtml(base64Image, filename = "vektor-search.jpg") {
  const cleanB64 = String(base64Image || "").replace(/[^A-Za-z0-9+/=]/g, "");
  const safeFile = String(filename || "vektor-search.jpg").replace(/[^a-zA-Z0-9._-]/g, "_");
  const actionUrl = `https://www.bing.com/images/search?view=detailv2&iss=sbiupload&FORM=SBIHMP&sbifnm=${encodeURIComponent(safeFile)}`;

  return `<!DOCTYPE html>
<html lang="ru">
<head>
  <meta charset="UTF-8" />
  <meta name="referrer" content="no-referrer" />
  <title>Поиск по изображению — Vektor AI</title>
  <style>
    html, body {
      margin: 0; padding: 0; width: 100%; height: 100%;
      background: #0f172a; color: #e2e8f0;
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
      display: flex; align-items: center; justify-content: center;
    }
    .box { text-align: center; padding: 24px; }
    .ttl { font-size: 15px; font-weight: 600; margin-bottom: 12px; }
    .btn {
      padding: 8px 16px; border-radius: 8px; border: 1px solid #38bdf8;
      background: rgba(56, 189, 248, 0.16); color: #bae6fd;
      font-size: 13px; cursor: pointer;
    }
  </style>
</head>
<body>
  <div class="box">
    <div class="ttl">Открываю поиск по изображению…</div>
    <form id="f" method="POST" enctype="multipart/form-data" action="${actionUrl}">
      <input type="hidden" name="imageBin" value="${cleanB64}" />
      <button type="submit" class="btn">Перейти к поиску</button>
    </form>
  </div>
  <script>
    (function () {
      try { document.getElementById("f").submit(); } catch (_) {}
    })();
  </script>
</body>
</html>`;
}

/**
 * Запускает одноразовый локальный HTTP-мост на 127.0.0.1 для отправки формы
 * визуального поиска напрямую из браузера пользователя.
 */
async function startVisualSearchBridge(dataUrl, { nativeImage = null, ttlMs = 25000 } = {}) {
  const prepared = prepareImageForVisualSearch(dataUrl, nativeImage);
  if (!prepared) {
    return { ok: false, error: "Некорректное изображение" };
  }

  const token = crypto.randomBytes(16).toString("hex");
  const expectedPath = `/s/${token}`;
  let htmlPayload = buildBingVisualSearchHtml(prepared.buffer.toString("base64"), prepared.filename);
  prepared.buffer = null;

  let closed = false;
  let ttlTimer = null;
  let postServeTimer = null;

  return new Promise((resolve) => {
    const server = http.createServer((req, res) => {
      const reqPath = String((req && req.url) || "").split("?")[0];
      if (req.method === "GET" && reqPath === expectedPath && htmlPayload) {
        const body = htmlPayload;
        htmlPayload = "";
        res.writeHead(200, {
          "Content-Type": "text/html; charset=utf-8",
          "Cache-Control": "no-store, no-cache, must-revalidate",
          "Pragma": "no-cache"
        });
        res.end(body);
        postServeTimer = setTimeout(() => close(), 1500);
        if (postServeTimer.unref) postServeTimer.unref();
        return;
      }
      res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
      res.end("Not found");
    });

    const close = () => {
      if (closed) return;
      closed = true;
      htmlPayload = "";
      if (ttlTimer) { clearTimeout(ttlTimer); ttlTimer = null; }
      if (postServeTimer) { clearTimeout(postServeTimer); postServeTimer = null; }
      try { server.close(); } catch (_) {}
    };

    server.on("error", (err) => {
      close();
      resolve({ ok: false, error: (err && err.message) || "Bridge error" });
    });

    server.listen(0, "127.0.0.1", () => {
      const addr = server.address();
      const port = addr && typeof addr === "object" ? addr.port : 0;
      if (!port) {
        close();
        resolve({ ok: false, error: "Port bind failed" });
        return;
      }
      ttlTimer = setTimeout(() => close(), Math.max(1000, Number(ttlMs) || 25000));
      if (ttlTimer.unref) ttlTimer.unref();
      resolve({
        ok: true,
        url: `http://127.0.0.1:${port}${expectedPath}`,
        engine: "bing_visual",
        close
      });
    });
  });
}

module.exports = {
  parseImageDataUrl,
  prepareImageForVisualSearch,
  buildBingVisualSearchHtml,
  startVisualSearchBridge
};
