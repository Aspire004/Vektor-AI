(() => {
  "use strict";

  window.createVektorCardModes = function createVektorCardModes(deps = {}) {
    const {
      vIcon, VEKTOR_SVG, IMAGE_SVG, COPY_SVG, SEND_SVG, STOP_SVG,
      headerEl, badgeEl, headerActions, restoreBar, restoreExplainBtn,
      bodyArea, footer, lightbox, esc,
      recordSpendStart, recordSpendCost, createBalancePill, addStandardWindowButtons,
      formatters
    } = deps;
    const {
      formatMd,
      renderFriendlyErrorHtml,
      TR_ENGINE_META,
      mountTranslationVariantsWidget,
      renderOcrExcel,
      renderOcrTranslate,
      extractUrlsFromOcrText,
      toggleInlineQrBox,
      renderOcrLinks
    } = formatters || {};

  // ==================== РЕЖИМ: СОЗДАТЬ QR-КОД ИЗ ССЫЛКИ (F2, 0 ₽) ====================
  async function initMakeQr(p) {
    badgeEl.innerHTML = `<span style="font-size:13px;">📱</span><span class="badge-label">QR-код из ссылки · 0 ₽</span>`;
    let activeUrl = "";
    addStandardWindowButtons(() => {
      if (activeUrl) window.desktopAI.copyText(activeUrl);
    });

    if (p.croppedDataUrl) {
      const pw = document.createElement("div");
      pw.className = "ocr-preview-wrap";
      pw.innerHTML = `<img class="ocr-preview-img" src="${p.croppedDataUrl}" />`;
      pw.addEventListener("click", () => pw.classList.toggle("expanded"));
      bodyArea.appendChild(pw);
    }

    const b = document.createElement("div");
    b.className = "msg-bubble msg-assistant";
    b.innerHTML = `<div class="muted-text" style="padding:14px 4px;text-align:center;">🔎 Распознаю ссылку (0 ₽)...</div>`;
    bodyArea.appendChild(b);

    // 1. Собираем ссылки из DOM браузера (если выделено на открытой странице с расширением)
    const found = [];
    const seen = new Set();
    const pushLink = (url, label = "") => {
      const clean = String(url || "").trim();
      if (!clean) return;
      const isFull = /^(https?:\/\/|tg:\/\/|mailto:)/i.test(clean);
      const href = isFull ? clean : ("https://" + clean);
      const key = href.toLowerCase();
      if (seen.has(key)) return;
      seen.add(key);
      found.push({ url: href, label: String(label || clean).trim() });
    };

    const fb = p.preFoundButton && p.preFoundButton.found ? p.preFoundButton : null;
    if (fb) {
      if (Array.isArray(fb.textUrls)) fb.textUrls.forEach((u) => pushLink(u.url, u.display || u.url));
      if (Array.isArray(fb.links)) fb.links.forEach((l) => pushLink(l.url, l.label || l.url));
      if (fb.url) pushLink(fb.url, fb.label || fb.url);
    }

    // 2. Бесплатный локальный Windows OCR по выделенному скриншоту (0 ₽)
    let rawOcrText = "";
    if (p.croppedDataUrl && window.desktopAI.runWindowsOcr) {
      try {
        const ocrRes = await window.desktopAI.runWindowsOcr(p.croppedDataUrl);
        if (ocrRes && ocrRes.ok && ocrRes.text) {
          rawOcrText = String(ocrRes.text || "").trim();
          const ocrLinks = extractUrlsFromOcrText(rawOcrText);
          ocrLinks.forEach((it) => pushLink(it.href, it.display));
        }
      } catch (_) {}
    }

    const fallbackRaw = (!found.length && rawOcrText && rawOcrText.length <= 280) ? rawOcrText.replace(/\r?\n+/g, " ").trim() : "";
    activeUrl = found.length ? found[0].url : fallbackRaw;

    const renderQrWorkspace = () => {
      b.innerHTML = `
        <div class="qr-card-wrap">
          ${found.length > 1 ? `<div class="qr-chips-row" id="qrChipsRow"></div>` : ""}
          <div class="qr-canvas-frame" id="qrFrame"><canvas id="qrMainCanvas"></canvas></div>
          <div class="qr-hint" id="qrHint">${found.length ? "Наведите камеру телефона на экран или скопируйте QR-код" : (fallbackRaw ? "Ссылка не определена — закодирован распознанный текст. Можно поправить ниже:" : "Ссылка не распозналась автоматически — введите вручную или нажмите ИИ-поиск:")}</div>
          <div class="qr-url-row">
            <input type="text" class="qr-url-inp" id="qrUrlInp" value="${esc(activeUrl)}" placeholder="https://example.com..." />
          </div>
          <div class="qr-actions">
            <button type="button" class="ocr-chip-btn ocr-open-btn" id="qrCopyImgBtn">📋 Копировать QR</button>
            <button type="button" class="ocr-chip-btn" id="qrSaveImgBtn">💾 Сохранить PNG</button>
            <button type="button" class="ocr-chip-btn" id="qrCopyUrlBtn">${COPY_SVG}<span>Ссылка</span></button>
            <button type="button" class="ocr-chip-btn" id="qrOpenUrlBtn">↗ Открыть</button>
          </div>
          ${p.croppedDataUrl ? `<div class="qr-actions"><button type="button" class="ocr-chip-btn" id="qrAiFallbackBtn" title="Если на скрине сложный шрифт или ссылка не считалась локально">🔍 Распознать ссылку через ИИ</button></div>` : ""}
        </div>
      `;

      const cv = b.querySelector("#qrMainCanvas");
      const frame = b.querySelector("#qrFrame");
      const hintEl = b.querySelector("#qrHint");
      const inp = b.querySelector("#qrUrlInp");
      const chipsRow = b.querySelector("#qrChipsRow");
      const copyImgBtn = b.querySelector("#qrCopyImgBtn");
      const saveImgBtn = b.querySelector("#qrSaveImgBtn");
      const copyUrlBtn = b.querySelector("#qrCopyUrlBtn");
      const openUrlBtn = b.querySelector("#qrOpenUrlBtn");
      const aiBtn = b.querySelector("#qrAiFallbackBtn");

      const redrawQr = (val) => {
        activeUrl = String(val || "").trim();
        const isUrlLike = /^(https?:\/\/|tg:\/\/|mailto:)/i.test(activeUrl);
        if (openUrlBtn) openUrlBtn.style.display = isUrlLike ? "" : "none";
        if (!activeUrl) {
          frame.style.display = "none";
          copyImgBtn.disabled = true;
          saveImgBtn.disabled = true;
          return;
        }
        try {
          frame.style.display = "inline-flex";
          window.VektorQR.drawToCanvas(cv, activeUrl, { size: 240, quiet: 4 });
          copyImgBtn.disabled = false;
          saveImgBtn.disabled = false;
        } catch (err) {
          frame.style.display = "none";
          copyImgBtn.disabled = true;
          saveImgBtn.disabled = true;
          if (hintEl) hintEl.textContent = "⚠️ " + ((err && err.message) || "Слишком длинный текст для QR-кода");
        }
      };

      if (chipsRow && found.length > 1) {
        found.slice(0, 8).forEach((item, idx) => {
          const chip = document.createElement("button");
          chip.type = "button";
          chip.className = "qr-link-chip" + (idx === 0 ? " active" : "");
          chip.textContent = item.label.length > 36 ? item.label.slice(0, 35) + "…" : item.label;
          chip.title = item.url;
          chip.addEventListener("click", () => {
            chipsRow.querySelectorAll(".qr-link-chip").forEach((x) => x.classList.remove("active"));
            chip.classList.add("active");
            inp.value = item.url;
            redrawQr(item.url);
          });
          chipsRow.appendChild(chip);
        });
      }

      inp.addEventListener("input", () => redrawQr(inp.value));

      copyImgBtn.addEventListener("click", async () => {
        if (!activeUrl || !window.VektorQR) return;
        const png = window.VektorQR.toDataUrl(activeUrl, { size: 520, quiet: 4 });
        if (png && window.desktopAI.copyImageDataUrl) {
          await window.desktopAI.copyImageDataUrl(png);
          const prev = copyImgBtn.textContent;
          copyImgBtn.classList.add("is-copied");
          copyImgBtn.textContent = "✓ QR скопирован!";
          setTimeout(() => { copyImgBtn.classList.remove("is-copied"); copyImgBtn.textContent = prev; }, 1300);
        }
      });

      saveImgBtn.addEventListener("click", async () => {
        if (!activeUrl || !window.VektorQR) return;
        const png = window.VektorQR.toDataUrl(activeUrl, { size: 520, quiet: 4 });
        if (png && window.desktopAI.saveScreenshotFile) {
          const r = await window.desktopAI.saveScreenshotFile(png);
          const prev = saveImgBtn.textContent;
          saveImgBtn.classList.add("is-copied");
          saveImgBtn.textContent = (r && r.ok) ? "✓ Сохранено!" : "⚠️ Ошибка";
          setTimeout(() => { saveImgBtn.classList.remove("is-copied"); saveImgBtn.textContent = prev; }, 1500);
        }
      });

      copyUrlBtn.addEventListener("click", () => {
        if (!activeUrl) return;
        window.desktopAI.copyText(activeUrl);
        copyUrlBtn.classList.add("is-copied");
        copyUrlBtn.textContent = "✓ Скопировано";
        setTimeout(() => { copyUrlBtn.classList.remove("is-copied"); copyUrlBtn.innerHTML = `${COPY_SVG}<span>Ссылка</span>`; }, 1100);
      });

      openUrlBtn.addEventListener("click", () => {
        if (!activeUrl) return;
        const href = /^(https?:\/\/|tg:\/\/|mailto:)/i.test(activeUrl) ? activeUrl : ("https://" + activeUrl);
        window.desktopAI.openExternal(href);
      });

      if (aiBtn) {
        aiBtn.addEventListener("click", async () => {
          if (!window.desktopAI || !window.desktopAI.startStream || !window.desktopAI.onStreamEvent) return;
          aiBtn.disabled = true;
          aiBtn.textContent = "⏳ Распознаю через ИИ...";
          let aiBuf = "";
          let settled = false;
          const rid = `qr_ai_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
          const finish = (offFn, ev) => {
            if (settled) return;
            settled = true;
            try { if (typeof offFn === "function") offFn(); } catch (_) {}
            const raw = String((ev && (ev.fullText || ev.text)) || aiBuf || "").trim();
            const extracted = extractUrlsFromOcrText(raw);
            if (extracted.length) {
              extracted.forEach((it) => pushLink(it.href, it.display));
              activeUrl = extracted[0].href;
              renderQrWorkspace();
            } else {
              aiBtn.disabled = false;
              aiBtn.textContent = (ev && ev.type === "error") ? "⚠️ Ошибка ИИ — повторить" : "🔍 Ссылка на фото не найдена";
            }
          };
          const off = window.desktopAI.onStreamEvent((ev) => {
            if (!ev || ev.streamId !== rid) return;
            if (ev.type === "chunk" && ev.delta) aiBuf += ev.delta;
            else if (ev.type === "done" || ev.type === "error" || ev.type === "aborted") {
              finish(off, ev);
            }
          });
          window.addEventListener("beforeunload", () => {
            if (!settled) {
              settled = true;
              try { off(); } catch (_) {}
              try { if (window.desktopAI.abortStream) window.desktopAI.abortStream(rid); } catch (_) {}
            }
          }, { once: true });
          window.desktopAI.startStream({
            streamId: rid,
            mode: "ocr_link",
            messages: [{ role: "user", text: "Извлеки все URL-ссылки или домены с этого изображения.", imageDataUrl: p.croppedDataUrl }]
          });
        });
      }

      redrawQr(activeUrl);
    };

    renderQrWorkspace();
  }

  // ==================== РЕЖИМ 1: ПЕРЕВОД ====================
  async function initTranslate(p) {
    badgeEl.innerHTML = `<span class="badge-label">Перевод · Google</span>`;
    let translated = "";
    addStandardWindowButtons(() => window.desktopAI.copyText(translated));
    bodyArea.innerHTML = `<div class="msg-bubble" id="trCardMount"></div>`;
    const mount = document.getElementById("trCardMount");
    mountTranslationVariantsWidget({
      containerEl: mount,
      sourceText: p.text || "",
      onUpdate: ({ engine, text, detectedLang }) => {
        translated = text || "";
        const langPart = engine === "ai" ? "ИИ-перевод" : `${TR_ENGINE_META[engine].badge} · ${(detectedLang || "auto").toUpperCase()} → RU`;
        badgeEl.innerHTML = `<span class="badge-label">Перевод (${esc(langPart)})</span>`;
        requestAnimationFrame(() => {
          try {
            const curW = Math.max(415, window.outerWidth || 440);
            const neededH = (headerEl ? headerEl.offsetHeight : 44) + (bodyArea ? bodyArea.scrollHeight : 180) + 22;
            const targetH = Math.max(210, Math.min(580, Math.ceil(neededH)));
            if (Math.abs(targetH - (window.outerHeight || 0)) > 14) {
              window.desktopAI.resizeCurrentWindow(curW, targetH, false);
            }
          } catch (_) {}
        });
      }
    });
  }

  // ==================== РЕЖИМ 2: ГАЛЕРЕЯ КАРТИНОК ====================
  function initImages(p) {
    const query = String(p.text || "").trim();
    const shortQ = query.length > 26 ? query.slice(0, 25) + "…" : query;
    badgeEl.className = "card-badge theme-images";
    badgeEl.innerHTML = `${IMAGE_SVG}<span class="badge-label">Картинки · ${esc(shortQ)}</span>`;
    addStandardWindowButtons(null);

    restoreExplainBtn.innerHTML = `${VEKTOR_SVG}<span>Вернуть окно «Объяснить»</span>`;
    restoreExplainBtn.addEventListener("click", () => window.desktopAI.linkNotify({ action: "restore-explain" }));
    window.desktopAI.onLinkEvent((ev) => {
      if (ev && ev.kind === "explain-state") {
        restoreBar.style.display = ev.canRestore ? "block" : "none";
      }
    });

    bodyArea.innerHTML = `<div class="loading-row" id="imgLoad"><div class="spinner"></div><span>Ищу картинки...</span></div><div class="images-grid" id="grid" style="display:none;"></div>`;
    const imgLoad = document.getElementById("imgLoad");
    const grid = document.getElementById("grid");

    let nextFirst = 1, loading = false, hasMore = true;
    const seen = new Set();

    function openLb(item) {
      lightbox.innerHTML = `
        <div class="lightbox-bar">
          <button class="ocr-chip-btn" id="lbBack">← Назад</button>
          <button class="ocr-chip-btn" id="lbOpen">↗ Оригинал</button>
        </div>
        <div class="lightbox-stage" id="lbStage"><img src="${esc(item.full || item.thumb)}" referrerpolicy="no-referrer" /></div>
      `;
      lightbox.style.display = "flex";
      const close = () => { lightbox.style.display = "none"; lightbox.innerHTML = ""; };
      document.getElementById("lbBack").addEventListener("click", close);
      document.getElementById("lbStage").addEventListener("click", close);
      document.getElementById("lbOpen").addEventListener("click", () => window.desktopAI.openExternal(item.full || item.thumb));
    }

    async function loadMore() {
      if (loading || !hasMore) return;
      loading = true;
      const res = await window.desktopAI.searchImages(query, nextFirst, 24);
      loading = false;
      const batch = (res && res.images) || [];
      let added = 0;
      for (const it of batch) {
        const k = it.full || it.thumb;
        if (!k || seen.has(k)) continue;
        seen.add(k);
        const tile = document.createElement("button");
        tile.className = "img-tile";
        tile.title = it.title || query;
        const img = document.createElement("img");
        img.src = it.thumb || it.full;
        img.referrerPolicy = "no-referrer";
        img.loading = "lazy";
        img.onerror = () => tile.remove();
        tile.appendChild(img);
        tile.addEventListener("click", () => openLb(it));
        grid.appendChild(tile);
        added += 1;
      }
      if (grid.children.length > 0) {
        imgLoad.style.display = "none";
        grid.style.display = "grid";
      } else {
        imgLoad.innerHTML = `<span class="muted-text">Картинки не найдены.</span>`;
      }
      nextFirst += Math.max(batch.length, 24);
      hasMore = Boolean(res && res.hasMore) && added > 0;
    }

    bodyArea.addEventListener("scroll", () => {
      if (bodyArea.scrollHeight - bodyArea.scrollTop - bodyArea.clientHeight < 120) loadMore();
    });
    loadMore();
  }

  function splitImgQueryTag(raw) {
    const src = String(raw || "");
    const full = src.match(/\[IMG_QUERY:\s*([^\]]+)\]/i);
    if (full) {
      return {
        clean: src.replace(/\[IMG_QUERY:\s*[^\]]+\]/gi, "").trim(),
        query: full[1].trim()
      };
    }
    // Прячем незакрытый тег в конце стрима
    const partialIdx = src.search(/\[IMG_QUERY:?/i);
    if (partialIdx !== -1) {
      return { clean: src.slice(0, partialIdx).trim(), query: "" };
    }
    return { clean: src, query: "" };
  }

  function inferFallbackImageQuery(cleanText) {
    const txt = String(cleanText || "");
    const bold = txt.match(/\*\*([^*]{2,48})\*\*/);
    if (bold) return bold[1].trim();
    const quoted = txt.match(/[«"]([^»"]{2,48})[»"]/);
    if (quoted) return quoted[1].trim();
    const words = txt.replace(/[#*_`().,:;!?]/g, " ").trim().split(/\s+/).slice(0, 4).join(" ");
    return words.trim();
  }

  // ==================== РЕЖИМ 3: ОБЪЯСНИТЬ + F2 (OCR) ====================
  function initExplainOrOcr(p) {
    const mode = p.type;
    const isExplain = mode === "explain";
    const hasCustomPrompt = isExplain && Boolean(String(p.customPrompt || "").trim());
    const customTitle = String(p.customTitle || "").trim();
    const supportsImages = isExplain || mode === "ocr_explain";
    const snippet = String(p.text || "").trim().replace(/\s+/g, " ");
    const shortS = snippet.length > 22 ? snippet.slice(0, 21) + "…" : snippet;

    const titleMap = {
      explain: hasCustomPrompt ? `Vektor AI · ${customTitle || shortS || "Быстрый промпт"}` : `Vektor AI · ${shortS}`,
      ocr_explain: "Vektor AI · Объяснение с экрана",
      ocr_ask: "Vektor AI · Вопрос по области",
      ocr_translate: "Vektor AI · Текст и перевод",
      ocr_excel: "Vektor AI · Таблица / чек в Excel",
      ocr_link: "Ссылка / QR-код",
      ocr_elements: "Детали кнопок на сайте"
    };
    badgeEl.innerHTML = mode === "ocr_elements"
      ? `${vIcon("crosshair", 14)}<span class="badge-label">${esc(titleMap[mode])}</span>`
      : `${VEKTOR_SVG}<span class="badge-label">${esc(titleMap[mode] || "Vektor AI")}</span>`;
    headerActions.appendChild(createBalancePill());

    let lastReply = "";
    let derivedImageQuery = isExplain ? String(p.text || "").trim() : "";
    addStandardWindowButtons(() => window.desktopAI.copyText(lastReply));

    if (p.croppedDataUrl) {
      const pw = document.createElement("div");
      pw.className = "ocr-preview-wrap";
      pw.innerHTML = `<img class="ocr-preview-img" src="${p.croppedDataUrl}" />`;
      pw.addEventListener("click", () => pw.classList.toggle("expanded"));
      bodyArea.appendChild(pw);
    }

    // Если локальный QR-декодер уже расшифровал код — показываем мгновенно
    if (mode === "ocr_link" && Array.isArray(p.preDecodedLinks) && p.preDecodedLinks.length) {
      const b = document.createElement("div");
      b.className = "msg-bubble msg-assistant";
      renderOcrLinks(b, p.preDecodedLinks, true);
      bodyArea.appendChild(b);
      lastReply = p.preDecodedLinks.join("\n");
      return;
    }

    const showFooter = mode !== "ocr_link" && mode !== "ocr_elements";
    let chatInput = null, sendBtn = null, chipsRow = null, imgChip = null, imgLabel = null;
    let galleryState = { open: false, canRestore: false };

    if (showFooter) {
      footer.style.display = "flex";
      const chipsHtml = isExplain
        ? `
          <button class="chip-btn chip-images" id="imgChip">${IMAGE_SVG}<span id="imgChipLbl">Показать изображения</span></button>
          <button class="chip-btn" data-p="Приведи простой и наглядный пример">Приведи пример</button>
          <button class="chip-btn" data-p="Объясни ещё проще">Объясни проще</button>
        `
        : mode === "ocr_explain"
          ? `
            <button class="chip-btn chip-images" id="imgChip" disabled title="Появится сразу после распознавания">${IMAGE_SVG}<span id="imgChipLbl">Показать изображения</span></button>
            <button class="chip-btn" data-p="Объясни ещё проще">Объясни проще</button>
            <button class="chip-btn" data-p="Выпиши только текст с картинки">Только текст</button>
          `
          : mode === "ocr_ask"
            ? `
              <button class="chip-btn" data-p="Объясни подробнее по шагам">Подробнее</button>
              <button class="chip-btn" data-p="Приведи короткий пример">Приведи пример</button>
            `
            : `<button class="chip-btn" data-p="Объясни смысл этого текста подробнее">Объясни смысл</button>`;

      footer.innerHTML = `
        <div class="chips-row" id="chipsRow">${chipsHtml}</div>
        <div class="composer-row">
          <input class="chat-input" id="chatInput" placeholder="Уточнить вопрос..." />
          <button class="send-btn" id="sendBtn">${SEND_SVG}</button>
        </div>
      `;
      chipsRow = document.getElementById("chipsRow");
      chatInput = document.getElementById("chatInput");
      sendBtn = document.getElementById("sendBtn");
      imgChip = document.getElementById("imgChip");
      imgLabel = document.getElementById("imgChipLbl");

      if (imgChip && supportsImages) {
        imgChip.addEventListener("click", () => {
          if (galleryState.canRestore) {
            window.desktopAI.linkNotify({ action: "restore-gallery" });
            return;
          }
          const q = (derivedImageQuery || inferFallbackImageQuery(lastReply)).trim();
          if (!q) return;
          window.desktopAI.openCard({ type: "images", text: q });
        });
        window.desktopAI.onLinkEvent((ev) => {
          if (ev && ev.kind === "gallery-state") {
            galleryState = ev;
            imgChip.classList.remove("is-open", "is-restore");
            if (ev.open) { imgLabel.textContent = "Изображения открыты"; imgChip.classList.add("is-open"); }
            else if (ev.canRestore) { imgLabel.textContent = "Вернуть картинки"; imgChip.classList.add("is-restore"); }
            else { imgLabel.textContent = "Показать изображения"; }
          }
        });
      }
    }

    const messages = [];
    let streaming = false, activeStreamId = null, activeBubble = null, activeRaw = "";

    function setStreaming(on) {
      streaming = on;
      if (sendBtn) {
        sendBtn.innerHTML = on ? STOP_SVG : SEND_SVG;
        sendBtn.classList.toggle("is-stop", on);
      }
      if (chatInput) chatInput.disabled = on;
    }

    let activeTurnMode = mode;

    function sendTurn(userPayload, visibleText, actionLabel = null, overrideMode = null) {
      if (streaming) return;
      activeTurnMode = overrideMode || mode;
      if (visibleText) {
        const u = document.createElement("div");
        u.className = "msg-bubble msg-user";
        u.textContent = visibleText;
        bodyArea.appendChild(u);
      }
      const a = document.createElement("div");
      a.className = "msg-bubble msg-assistant";
      a.innerHTML = `<div class="loading-row"><div class="spinner"></div><span>Vektor AI отвечает...</span></div>`;
      bodyArea.appendChild(a);
      bodyArea.scrollTop = bodyArea.scrollHeight;

      messages.push({ role: "user", ...userPayload });
      activeBubble = a;
      activeRaw = "";
      activeStreamId = "s_" + Date.now() + "_" + Math.random().toString(36).slice(2);
      const label = actionLabel || (visibleText ? `«${visibleText}»` : "Запрос к Vektor AI");
      recordSpendStart(activeStreamId, label);
      setStreaming(true);

      window.desktopAI.startStream({
        streamId: activeStreamId,
        mode: activeTurnMode,
        messages
      });
    }

    window.desktopAI.onStreamEvent((ev) => {
      if (!ev) return;
      if (ev.type === "cost") {
        recordSpendCost(ev.streamId, ev.cost, ev.provider || "");
        return;
      }
      if (ev.streamId !== activeStreamId) return;
      if (ev.type === "thinking") {
        if (activeBubble && !activeRaw) {
          const sp = activeBubble.querySelector(".loading-row span");
          if (sp) sp.textContent = `💭 Модель рассуждает (~${ev.estTokens || 1} ток.)...`;
        }
        return;
      }
      if (ev.type === "chunk" && ev.delta) {
        activeRaw += ev.delta;
        if (activeBubble) {
          if (activeTurnMode === "ocr_translate") {
            renderOcrTranslate(activeBubble, activeRaw, true);
          } else if (activeTurnMode === "ocr_excel") {
            renderOcrExcel(activeBubble, activeRaw, true);
          } else if (activeTurnMode === "ocr_explain") {
            const sp = splitImgQueryTag(activeRaw);
            activeBubble.innerHTML = formatMd(sp.clean, true);
            if (!derivedImageQuery && (sp.query || sp.clean.length > 18)) {
              const cand = sp.query || inferFallbackImageQuery(sp.clean);
              if (cand && imgChip) {
                derivedImageQuery = cand;
                imgChip.disabled = false;
                imgChip.title = `Показать изображения: ${cand}`;
              }
            }
          } else {
            activeBubble.innerHTML = formatMd(activeRaw, true);
          }
        }
        bodyArea.scrollTop = bodyArea.scrollHeight;
      } else if (ev.type === "done" || ev.type === "aborted") {
        let finalTxt = (ev.fullText || activeRaw || "").trim();
        if (activeTurnMode === "ocr_explain") {
          const sp = splitImgQueryTag(finalTxt);
          finalTxt = sp.clean;
          if (sp.query) derivedImageQuery = sp.query;
          else if (!derivedImageQuery) derivedImageQuery = inferFallbackImageQuery(finalTxt);
          if (imgChip && derivedImageQuery) {
            imgChip.disabled = false;
            imgChip.title = `Показать изображения: ${derivedImageQuery}`;
          }
        }
        if (activeBubble) {
          if (activeTurnMode === "ocr_translate") renderOcrTranslate(activeBubble, finalTxt, false);
          else if (activeTurnMode === "ocr_excel") renderOcrExcel(activeBubble, finalTxt, false);
          else if (activeTurnMode === "ocr_link") renderOcrLinks(activeBubble, finalTxt, false);
          else activeBubble.innerHTML = formatMd(finalTxt || "Готово.", false);
        }
        if (finalTxt) {
          messages.push({ role: "assistant", text: finalTxt });
          lastReply = finalTxt;
        }
        activeBubble = null;
        setStreaming(false);
        bodyArea.scrollTop = bodyArea.scrollHeight;
        if (chatInput) chatInput.focus();
      } else if (ev.type === "error") {
        if (activeBubble) activeBubble.innerHTML = renderFriendlyErrorHtml(ev.error || "Ошибка ИИ", ev.errorCode || "");
        recordSpendCost(ev.streamId, 0, "ошибка");
        messages.pop();
        activeBubble = null;
        setStreaming(false);
      }
    });

    if (chipsRow) {
      chipsRow.querySelectorAll("[data-p]").forEach((c) => {
        c.addEventListener("click", () => {
          const pr = c.dataset.p;
          const lbl = c.textContent;
          c.remove();
          sendTurn({ text: pr }, lbl);
        });
      });
    }
    if (sendBtn && chatInput) {
      const submit = () => {
        if (streaming) { window.desktopAI.abortStream(activeStreamId); return; }
        const q = chatInput.value.trim();
        if (!q) return;
        chatInput.value = "";
        sendTurn({ text: q }, q);
      };
      sendBtn.addEventListener("click", submit);
      chatInput.addEventListener("keydown", (e) => { if (e.key === "Enter") { e.preventDefault(); submit(); } });
    }

    // Первый автозапрос
    if (isExplain) {
      if (hasCustomPrompt) {
        const promptInstr = String(p.customPrompt || "").trim();
        const bodyTxt = String(p.text || "").trim();
        const fullMsg = bodyTxt ? `${promptInstr}\n\nТекст:\n${bodyTxt}` : promptInstr;
        sendTurn({ text: fullMsg }, null, customTitle || `Промпт «${shortS}»`);
      } else {
        sendTurn({ text: `Объясни значение или суть: "${p.text}"` }, null, `Объяснить «${shortS}»`);
      }
    } else if (mode === "ocr_translate") {
      const runAiOcr = () => {
        sendTurn({ text: "Распознай весь текст на изображении строго в формате [TEXT]...[/TEXT] без перевода.", imageDataUrl: p.croppedDataUrl }, null, "Текст и перевод (ИИ)");
      };
      if (window.desktopAI.runWindowsOcr && p.croppedDataUrl) {
        const freeBubble = document.createElement("div");
        freeBubble.className = "msg-bubble msg-assistant";
        freeBubble.innerHTML = `<div class="loading-row"><div class="spinner"></div><span>🆓 Распознаю текст через Windows OCR (0 ₽)...</span></div>`;
        bodyArea.appendChild(freeBubble);
        window.desktopAI.runWindowsOcr(p.croppedDataUrl).then((res) => {
          const ocrTxt = (res && res.ok && res.text) ? String(res.text).trim() : "";
          renderOcrTranslate(
            freeBubble,
            ocrTxt ? `[TEXT]\n${ocrTxt}\n[/TEXT]` : "",
            false,
            {
              isFreeWinOcr: true,
              onUseAi: () => {
                try { freeBubble.remove(); } catch (_) {}
                runAiOcr();
              }
            }
          );
        }).catch(() => {
          renderOcrTranslate(freeBubble, "", false, {
            isFreeWinOcr: true,
            onUseAi: () => {
              try { freeBubble.remove(); } catch (_) {}
              runAiOcr();
            }
          });
        });
      } else {
        runAiOcr();
      }
    } else if (mode === "ocr_excel") {
      sendTurn({
        text: "Извлеки ВСЕ строки и столбцы таблицы или чека с изображения. Верни ТОЛЬКО чистую таблицу в формате TSV (разделитель столбцов — символ табуляции \\t, каждая строка с новой строки, первая строка — заголовки столбцов). Без markdown-рамок, без пояснений и без лишнего текста до или после таблицы.",
        imageDataUrl: p.croppedDataUrl
      }, null, "Таблица / чек в Excel (F2)");
    } else if (mode === "ocr_explain") {
      sendTurn({ text: "Объясни простыми словами, что показано или написано на этом фрагменте экрана.", imageDataUrl: p.croppedDataUrl }, null, "Объяснение с экрана (F2)");
    } else if (mode === "ocr_ask") {
      const userQ = String(p.question || "").trim() || "Ответь, что показано на этом фрагменте экрана.";
      sendTurn({ text: userQ, imageDataUrl: p.croppedDataUrl }, userQ, `Вопрос по области: ${userQ.slice(0, 42)}`, "ocr_ask");
    } else if (mode === "ocr_link" || mode === "ocr_elements") {
      const fb = p.preFoundButton && p.preFoundButton.found ? p.preFoundButton : null;
      const links = fb && Array.isArray(fb.links) ? fb.links : (fb && fb.url ? [{ label: fb.label || "", url: fb.url, selector: fb.selector || "", outerHtml: fb.outerHtml || "", clickId: fb.clickId || "" }] : []);
      const buttons = fb && Array.isArray(fb.buttons) ? fb.buttons : (fb && !fb.url && fb.found ? [{ label: fb.label || "", url: "", selector: fb.selector || "", outerHtml: fb.outerHtml || "", clickId: fb.clickId || "" }] : []);
      const textUrls = fb && Array.isArray(fb.textUrls) ? fb.textUrls : [];
      const total = links.length + buttons.length + textUrls.length;
      const browserId = (fb && fb.browserId) || "";

      const runOcrLinkAi = () => {
        sendTurn({ text: "Извлеки все URL-ссылки, домены или содержимое QR-кода с этого изображения.", imageDataUrl: p.croppedDataUrl }, null, "Поиск ссылки / QR (F2)", "ocr_link");
      };
      const runOcrExplainAi = () => {
        sendTurn({ text: "Объясни простыми словами, что показано или написано на этом фрагменте экрана.", imageDataUrl: p.croppedDataUrl }, null, "Объяснение с экрана (F2)", "ocr_explain");
      };

      if (total > 0) {
        const b = document.createElement("div");
        b.className = "msg-bubble msg-assistant";
        lastReply = [...textUrls.map((u) => u.url), ...links.map((l) => l.url)].filter(Boolean).join("\n") || buttons.map((x) => x.label).join("\n");

        const isAskBeforeAi = mode === "ocr_link";
        const autoExpandCode = mode === "ocr_elements" && total === 1;

        const bannerHtml = isAskBeforeAi
          ? `<div class="dom-ask-banner">
              <b>До запуска ИИ-поиска:</b> под рамкой найдено элементов сайта: <b>${total}</b>${links.length && buttons.length ? ` (ссылок: ${links.length}, кнопок: ${buttons.length})` : ""}.<br>
              Выберите нужный вариант ниже или нажмите поиск по картинке.
            </div>`
          : (total > 1
            ? `<div class="dom-ask-banner">В выделенной области найдено <b>${total}</b> эл. — выберите, на какую кнопку перейти или нажать:</div>`
            : "");

        b.innerHTML = `
          ${bannerHtml}
          ${total > 6 ? `<input type="text" class="dom-filter-inp" id="domFilterInp" placeholder="🔎 Фильтр по названию или ссылке..." />` : ""}
          <div id="domListHost"></div>
          <div style="margin-top:9px;display:flex;gap:6px;flex-wrap:wrap;">
            <button class="ocr-chip-btn" id="fbOcrFallback">🔍 Искать ссылку / QR на фото (ИИ)</button>
            ${mode === "ocr_elements" ? `<button class="ocr-chip-btn" id="fbExplainFallback">✨ Объяснить через ИИ</button>` : ""}
          </div>
        `;
        bodyArea.appendChild(b);

        const listHost = b.querySelector("#domListHost");
        const wireCopy = (btn, text) => {
          btn.addEventListener("click", (ev) => {
            ev.stopPropagation();
            window.desktopAI.copyText(text);
            const prevHtml = btn.innerHTML;
            btn.classList.add("is-copied");
            btn.textContent = "✓";
            setTimeout(() => { btn.classList.remove("is-copied"); btn.innerHTML = prevHtml; }, 1000);
          });
        };

        const renderDomGroups = (filter = "") => {
          const q = filter.trim().toLowerCase();
          const ok = (s) => !q || String(s || "").toLowerCase().includes(q);
          const fTextUrls = textUrls.filter((x) => ok(x.url) || ok(x.display));
          const fLinks = links.filter((x) => ok(x.label) || ok(x.url) || ok(x.selector));
          const fBtns = buttons.filter((x) => ok(x.label) || ok(x.selector));
          let html = "";

          // 1. Отдельный блок: явные текстовые ссылки, если нашлись рядом с кнопками
          if (fTextUrls.length) {
            html += `<div class="dom-sec">
              <div class="dom-sec-head is-link"><span>🌐 Ссылки в тексте (${fTextUrls.length})</span></div>
              ${fTextUrls.map((u, i) => `
                <div class="dom-item is-link" id="tuCard_${i}">
                  <div class="dom-item-top">
                    <a class="dom-item-url" data-tu-go="${i}" style="flex:1;min-width:0;">${esc(u.display)}</a>
                    <div class="dom-item-actions">
                      <button class="ocr-chip-btn" data-tu-qr="${i}" title="Создать QR-код из ссылки">📱 QR</button>
                      <button class="ocr-chip-btn" data-tu-cp="${i}" title="Копировать ссылку">${COPY_SVG}<span>Копировать</span></button>
                      <button class="ocr-chip-btn ocr-open-btn" data-tu-go="${i}">↗ Перейти</button>
                    </div>
                  </div>
                </div>
              `).join("")}
            </div>`;
          }

          const renderEditorBox = (prefix, idx, it, isLinkItem) => {
            if (!it.outerHtml && !it.clickId) return "";
            const linkInit = it.rawLinkVal || it.url || "";
            return `<div class="dom-item-code ${autoExpandCode ? "open" : ""}" id="${prefix}Code_${idx}" data-edit-dirty="fields">
              <div class="dom-edit-lbl">Текст кнопки / элемента</div>
              <input type="text" class="dom-edit-inp" id="${prefix}Txt_${idx}" value="${esc(it.label || "")}" placeholder="Новый текст (например: Яблоко)" />
              ${isLinkItem || linkInit ? `
                <div class="dom-edit-lbl">Ссылка / файл (${esc(it.linkAttr || "href")})</div>
                <input type="text" class="dom-edit-inp is-mono" id="${prefix}Lnk_${idx}" value="${esc(linkInit)}" placeholder="Например: /file.zip" />
              ` : ""}
              <div class="dom-edit-lbl">HTML-код элемента (можно править напрямую)</div>
              <textarea class="dom-edit-ta" id="${prefix}Html_${idx}" spellcheck="false">${esc(it.outerHtml || "")}</textarea>
              <div class="dom-edit-row">
                <button class="ocr-chip-btn ocr-click-btn" data-ed-apply="${prefix}:${idx}">✓ Применить на сайте</button>
                <button class="ocr-chip-btn" data-ed-reset="${prefix}:${idx}" title="Вернуть исходный элемент">↩ Сбросить</button>
                <span class="dom-edit-status" id="${prefix}St_${idx}"></span>
              </div>
            </div>`;
          };

          // 2. Отдельный блок: ссылки / кнопки с переходом на URL
          if (fLinks.length) {
            html += `<div class="dom-sec">
              <div class="dom-sec-head is-link"><span>🔗 Ссылки на сайте (${fLinks.length})</span></div>
              ${fLinks.map((it, i) => `
                <div class="dom-item is-link" id="lkCard_${i}">
                  <div class="dom-item-top">
                    <span class="dom-item-title" id="lkTitle_${i}" title="${esc(it.label || it.selector)}">${esc(it.label || it.selector || "Ссылка")}</span>
                    <div class="dom-item-actions">
                      ${it.outerHtml || it.clickId ? `<button class="ocr-chip-btn" data-lk-code="${i}" title="Показать и редактировать код элемента">&lt;/&gt;</button>` : ""}
                      <button class="ocr-chip-btn" data-lk-qr="${i}" title="Создать QR-код из этой ссылки">📱 QR</button>
                      <button class="ocr-chip-btn" data-lk-cp="${i}" title="Копировать ссылку">${COPY_SVG}<span>Копировать</span></button>
                      <button class="ocr-chip-btn ocr-open-btn" data-lk-go="${i}">↗ Перейти</button>
                    </div>
                  </div>
                  <a class="dom-item-url" id="lkUrl_${i}" data-lk-go="${i}">${esc(it.url)}</a>
                  ${renderEditorBox("lk", i, it, true)}
                </div>
              `).join("")}
            </div>`;
          }

          // 3. Отдельный блок: обычные кнопки без ссылки (работают через JS сайта)
          if (fBtns.length) {
            html += `<div class="dom-sec">
              <div class="dom-sec-head is-btn"><span>🖱 Кнопки без ссылки (${fBtns.length})</span></div>
              ${fBtns.map((it, i) => `
                <div class="dom-item" id="btCard_${i}">
                  <div class="dom-item-top">
                    <span class="dom-item-title" id="btTitle_${i}" title="${esc(it.label || it.selector)}">${esc(it.label || it.selector || "Кнопка")}</span>
                    <div class="dom-item-actions">
                      ${it.outerHtml || it.clickId ? `<button class="ocr-chip-btn" data-bt-code="${i}" title="Показать и редактировать код элемента">&lt;/&gt;</button>` : ""}
                      <button class="ocr-chip-btn" data-bt-cp="${i}" title="Копировать название">${COPY_SVG}</button>
                      ${it.clickId ? `<button class="ocr-chip-btn ocr-click-btn" data-bt-go="${i}">🖱 Нажать</button>` : ""}
                    </div>
                  </div>
                  ${it.selector ? `<div style="font-size:10.5px;color:var(--v-muted);font-family:Consolas,monospace;">${esc(it.selector)}</div>` : ""}
                  ${renderEditorBox("bt", i, it, false)}
                </div>
              `).join("")}
            </div>`;
          }

          if (!html) {
            html = `<div class="muted-text">По фильтру ничего не найдено.</div>`;
          }
          listHost.innerHTML = html;

          listHost.querySelectorAll("[data-tu-qr]").forEach((btn) => btn.addEventListener("click", (ev) => {
            ev.stopPropagation();
            const idx = Number(btn.dataset.tuQr);
            const it = fTextUrls[idx];
            const card = listHost.querySelector(`#tuCard_${idx}`);
            if (it && it.url && card) toggleInlineQrBox(card, it.url);
          }));
          listHost.querySelectorAll("[data-tu-cp]").forEach((btn) => wireCopy(btn, fTextUrls[Number(btn.dataset.tuCp)].url));
          listHost.querySelectorAll("[data-tu-go]").forEach((el) => el.addEventListener("click", () => {
            const it = fTextUrls[Number(el.dataset.tuGo)];
            if (it && it.url) { window.desktopAI.openExternal(it.url); window.desktopAI.closeCurrentWindow(); }
          }));

          listHost.querySelectorAll("[data-lk-qr]").forEach((btn) => btn.addEventListener("click", (ev) => {
            ev.stopPropagation();
            const idx = Number(btn.dataset.lkQr);
            const it = fLinks[idx];
            const card = listHost.querySelector(`#lkCard_${idx}`);
            if (it && it.url && card) toggleInlineQrBox(card, it.url);
          }));
          listHost.querySelectorAll("[data-lk-cp]").forEach((btn) => {
            btn.addEventListener("click", (ev) => {
              ev.stopPropagation();
              const it = fLinks[Number(btn.dataset.lkCp)];
              window.desktopAI.copyText((it && it.url) || "");
              const prevHtml = btn.innerHTML;
              btn.classList.add("is-copied");
              btn.textContent = "✓";
              setTimeout(() => { btn.classList.remove("is-copied"); btn.innerHTML = prevHtml; }, 1000);
            });
          });
          listHost.querySelectorAll("[data-lk-go]").forEach((el) => el.addEventListener("click", () => {
            const it = fLinks[Number(el.dataset.lkGo)];
            if (it && it.url) { window.desktopAI.openExternal(it.url); window.desktopAI.closeCurrentWindow(); }
          }));
          listHost.querySelectorAll("[data-lk-code]").forEach((btn) => btn.addEventListener("click", () => {
            const box = listHost.querySelector(`#lkCode_${btn.dataset.lkCode}`);
            if (box) box.classList.toggle("open");
          }));

          listHost.querySelectorAll("[data-bt-cp]").forEach((btn) => {
            btn.addEventListener("click", (ev) => {
              ev.stopPropagation();
              const it = fBtns[Number(btn.dataset.btCp)];
              window.desktopAI.copyText((it && (it.label || it.selector)) || "");
              const prevHtml = btn.innerHTML;
              btn.classList.add("is-copied");
              btn.textContent = "✓";
              setTimeout(() => { btn.classList.remove("is-copied"); btn.innerHTML = prevHtml; }, 1000);
            });
          });
          listHost.querySelectorAll("[data-bt-go]").forEach((btn) => btn.addEventListener("click", () => {
            const it = fBtns[Number(btn.dataset.btGo)];
            if (it && it.clickId) {
              window.desktopAI.clickBrowserElement({ browserId, clickId: it.clickId });
              window.desktopAI.closeCurrentWindow();
            }
          }));
          listHost.querySelectorAll("[data-bt-code]").forEach((btn) => btn.addEventListener("click", () => {
            const box = listHost.querySelector(`#btCode_${btn.dataset.btCode}`);
            if (box) box.classList.toggle("open");
          }));

          // Живое редактирование текста, ссылки и HTML-кода прямо из карточки на открытый сайт
          const bindEditor = (prefix, idx, it) => {
            const box = listHost.querySelector(`#${prefix}Code_${idx}`);
            if (!box || !it) return;
            const txtInp = listHost.querySelector(`#${prefix}Txt_${idx}`);
            const lnkInp = listHost.querySelector(`#${prefix}Lnk_${idx}`);
            const htmlTa = listHost.querySelector(`#${prefix}Html_${idx}`);
            const stEl = listHost.querySelector(`#${prefix}St_${idx}`);
            const titleEl = listHost.querySelector(`#${prefix}Title_${idx}`);
            const urlEl = listHost.querySelector(`#${prefix}Url_${idx}`);

            if (txtInp) txtInp.addEventListener("input", () => { box.dataset.editDirty = "fields"; });
            if (lnkInp) lnkInp.addEventListener("input", () => { box.dataset.editDirty = "fields"; });
            if (htmlTa) htmlTa.addEventListener("input", () => { box.dataset.editDirty = "html"; });

            const showSt = (msg, isErr = false) => {
              if (!stEl) return;
              stEl.textContent = msg;
              stEl.classList.toggle("is-err", isErr);
              if (!isErr) setTimeout(() => { if (stEl.textContent === msg) stEl.textContent = ""; }, 2400);
            };

            const applyEdit = async (editMode) => {
              if (!it.clickId) { showSt("Нет связи с элементом", true); return; }
              const modeToUse = editMode || box.dataset.editDirty || "fields";
              const payload = { browserId, clickId: it.clickId, mode: modeToUse };
              if (modeToUse === "html") {
                payload.html = htmlTa ? htmlTa.value : "";
              } else if (modeToUse === "fields") {
                if (txtInp) payload.text = txtInp.value;
                if (lnkInp) payload.linkVal = lnkInp.value;
              }
              showSt("Применяю...");
              const res = await window.desktopAI.editBrowserElement(payload);
              if (!res || !res.ok) {
                showSt((res && res.error) || "Не удалось применить", true);
                return;
              }
              if (typeof res.label === "string") it.label = res.label;
              if (typeof res.url === "string") it.url = res.url;
              if (typeof res.rawLinkVal === "string") it.rawLinkVal = res.rawLinkVal;
              if (typeof res.outerHtml === "string") it.outerHtml = res.outerHtml;
              if (titleEl) titleEl.textContent = it.label || it.selector || "Элемент";
              if (urlEl && it.url) urlEl.textContent = it.url;
              if (txtInp) txtInp.value = it.label || "";
              if (lnkInp) lnkInp.value = it.rawLinkVal || it.url || "";
              if (htmlTa) htmlTa.value = it.outerHtml || "";
              box.dataset.editDirty = "fields";
              showSt(modeToUse === "reset" ? "↩ Сброшено" : "✓ Применено на сайте!");
            };

            const applyBtn = listHost.querySelector(`[data-ed-apply="${prefix}:${idx}"]`);
            const resetBtn = listHost.querySelector(`[data-ed-reset="${prefix}:${idx}"]`);
            if (applyBtn) applyBtn.addEventListener("click", () => applyEdit(null));
            if (resetBtn) resetBtn.addEventListener("click", () => applyEdit("reset"));
            [txtInp, lnkInp].forEach((inp) => {
              if (inp) inp.addEventListener("keydown", (ev) => {
                if (ev.key === "Enter") { ev.preventDefault(); applyEdit("fields"); }
              });
            });
            if (htmlTa) htmlTa.addEventListener("keydown", (ev) => {
              if (ev.key === "Enter" && (ev.ctrlKey || ev.metaKey)) { ev.preventDefault(); applyEdit("html"); }
            });
          };

          fLinks.forEach((it, i) => bindEditor("lk", i, it));
          fBtns.forEach((it, i) => bindEditor("bt", i, it));
        };

        renderDomGroups("");
        const fltInp = b.querySelector("#domFilterInp");
        if (fltInp) fltInp.addEventListener("input", () => renderDomGroups(fltInp.value));

        const ocrBtn = b.querySelector("#fbOcrFallback");
        if (ocrBtn) ocrBtn.addEventListener("click", () => { ocrBtn.remove(); runOcrLinkAi(); });
        const expBtn = b.querySelector("#fbExplainFallback");
        if (expBtn) expBtn.addEventListener("click", () => { expBtn.remove(); runOcrExplainAi(); });
      } else if (mode === "ocr_elements") {
        const b = document.createElement("div");
        b.className = "msg-bubble msg-assistant";
        b.innerHTML = `
          <div class="ocr-block">
            <div class="ocr-head"><span class="ocr-label">Элементы сайта не обнаружены</span></div>
            <div style="font-size:12px;color:var(--v-text);line-height:1.45;">
              В выделенной области нет кнопок/ссылок открытой веб-страницы (или выделена область вне браузера). Что сделать вместо этого?
            </div>
          </div>
          <div style="margin-top:8px;display:flex;gap:6px;flex-wrap:wrap;">
            <button class="ocr-chip-btn ocr-open-btn" id="elFallbackLink">🔍 Искать ссылку / QR (ИИ)</button>
            <button class="ocr-chip-btn" id="elFallbackExp">✨ Объяснить через ИИ</button>
          </div>
        `;
        bodyArea.appendChild(b);
        b.querySelector("#elFallbackLink").addEventListener("click", () => { b.remove(); runOcrLinkAi(); });
        b.querySelector("#elFallbackExp").addEventListener("click", () => { b.remove(); runOcrExplainAi(); });
      } else {
        runOcrLinkAi();
      }
    }
  }

    return {
      initMakeQr,
      initTranslate,
      initImages,
      initExplainOrOcr
    };
  };
})();
