"use strict";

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
 * Подготавливает изображение для визуального поиска: ограничивает максимальную сторону 1600px
 * и сжимает крупные фрагменты в JPEG, оставляя небольшие PNG без потерь.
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
        if (maxSide > 1600) {
          const scale = 1600 / maxSide;
          const nw = Math.max(1, Math.round(width * scale));
          const nh = Math.max(1, Math.round(height * scale));
          img = img.resize({ width: nw, height: nh, quality: "good" });
          sz = img.getSize();
          width = sz.width || nw;
          height = sz.height || nh;
        }
        const needJpeg = mime !== "image/png" || maxSide > 1200 || buffer.length > 220 * 1024;
        if (needJpeg) {
          const jpg = img.toJPEG(88);
          if (jpg && jpg.length) {
            buffer = jpg;
            mime = "image/jpeg";
          }
        } else {
          const png = img.toPNG();
          if (png && png.length) {
            buffer = png;
            mime = "image/png";
          }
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
 * Собирает multipart/form-data тело запроса для Google Lens.
 */
function buildLensMultipartBody(buffer, { mime = "image/png", filename = "vektor-search.png", width = 0, height = 0, boundary } = {}) {
  const b = boundary || `----VektorLens${Date.now()}${Math.random().toString(36).slice(2, 8)}`;
  const parts = [
    Buffer.from(
      `--${b}\r\n` +
      `Content-Disposition: form-data; name="encoded_image"; filename="${filename}"\r\n` +
      `Content-Type: ${mime}\r\n\r\n`,
      "utf8"
    ),
    buffer
  ];
  if (width > 0 && height > 0) {
    parts.push(
      Buffer.from(
        `\r\n--${b}\r\n` +
        `Content-Disposition: form-data; name="processed_image_dimensions"\r\n\r\n` +
        `${Math.round(width)},${Math.round(height)}`,
        "utf8"
      )
    );
  }
  parts.push(Buffer.from(`\r\n--${b}--\r\n`, "utf8"));
  return {
    boundary: b,
    body: Buffer.concat(parts)
  };
}

/**
 * Загружает выделенный фрагмент в Google Lens и возвращает прямую ссылку на результаты поиска.
 */
async function searchByImageGoogleLens(dataUrl, { nativeImage = null, fetchImpl = fetch, timeoutMs = 12000 } = {}) {
  const prepared = prepareImageForVisualSearch(dataUrl, nativeImage);
  if (!prepared) {
    return { ok: false, error: "Некорректное изображение", status: 0 };
  }

  const { boundary, body } = buildLensMultipartBody(prepared.buffer, prepared);
  const endpoint = `https://lens.google.com/v3/upload?hl=ru&re=df&st=${Date.now()}&ep=subb`;

  const ac = new AbortController();
  const timer = setTimeout(() => {
    try { ac.abort(); } catch (_) {}
  }, timeoutMs);

  try {
    const resp = await fetchImpl(endpoint, {
      method: "POST",
      redirect: "manual",
      signal: ac.signal,
      headers: {
        "Content-Type": `multipart/form-data; boundary=${boundary}`,
        "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36"
      },
      body
    });

    const loc = resp.headers && typeof resp.headers.get === "function" ? resp.headers.get("location") : "";
    if (resp.status >= 300 && resp.status < 400 && loc) {
      let parsedUrl = null;
      try { parsedUrl = new URL(loc); } catch (_) {}
      const host = parsedUrl ? parsedUrl.hostname.toLowerCase() : "";
      const isAllowedGoogleHost =
        parsedUrl &&
        parsedUrl.protocol === "https:" &&
        (host === "google.com" || host.endsWith(".google.com"));
      if (isAllowedGoogleHost) {
        return { ok: true, url: parsedUrl.toString(), engine: "google_lens" };
      }
      return { ok: false, error: "Недопустимый URL редиректа", status: resp.status };
    }

    return { ok: false, error: `HTTP ${resp.status || 0}`, status: resp.status || 0 };
  } catch (err) {
    return {
      ok: false,
      error: (err && err.message) ? err.message : "Ошибка сети",
      status: 0
    };
  } finally {
    clearTimeout(timer);
  }
}

module.exports = {
  parseImageDataUrl,
  prepareImageForVisualSearch,
  buildLensMultipartBody,
  searchByImageGoogleLens
};
