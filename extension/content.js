(() => {
  // При переинжекции после обновления расширения аккуратно снимаем старые обработчики
  if (typeof window.__edgeTranslateCleanup === "function") {
    try { window.__edgeTranslateCleanup(); } catch (_) {}
  }

  function isExtensionContextValid() {
    try {
      return typeof chrome !== "undefined" && Boolean(chrome.runtime && chrome.runtime.id);
    } catch (_) {
      return false;
    }
  }

  const MAX_CARDS = 10;
  const openCards = [];
  let topZIndex = 2147483000;

  let toolbar = null;
  let screenSelectOverlay = null;
  let selectedText = "";
  let lastSelectionRect = null;
  let lastEditableSelection = null;
  let cachedExchangeRates = null;
  let cachedExchangeRatesAt = 0;
  let cachedRouterBalance = null;
  const routerBalanceListeners = new Set();

  function formatRouterBalance(value) {
    if (typeof value !== "number" || !isFinite(value)) return "";
    return `${value.toLocaleString("ru-RU", { minimumFractionDigits: 2, maximumFractionDigits: 2 })} ₽`;
  }

  function formatRouterBalanceDelta(diff) {
    if (typeof diff !== "number" || !isFinite(diff) || Math.abs(diff) < 0.00005) return "";
    const abs = Math.abs(diff);
    const sign = diff < 0 ? "−" : "+";
    const frac = abs >= 0.01 ? 2 : abs >= 0.001 ? 3 : 4;
    return `${sign}${abs.toLocaleString("ru-RU", { minimumFractionDigits: frac, maximumFractionDigits: frac })} ₽`;
  }

  function getRouterBalanceAsync(callback, force = false) {
    if (!isExtensionContextValid()) {
      if (callback) callback(cachedRouterBalance);
      return;
    }
    try {
      chrome.runtime.sendMessage({ action: "getRouterBalance", force }, (res) => {
        if (chrome.runtime.lastError) {
          if (callback) callback(cachedRouterBalance);
          return;
        }
        if (res && res.success && typeof res.balance === "number") {
          const prev = cachedRouterBalance;
          cachedRouterBalance = res.balance;
          routerBalanceListeners.forEach((fn) => {
            try { fn(cachedRouterBalance, prev); } catch (_) {}
          });
        }
        if (callback) callback(cachedRouterBalance);
      });
    } catch (_) {
      if (callback) callback(cachedRouterBalance);
    }
  }

  // Подключение живой плашки баланса RouterAI к любому окну DeepSeek (Объяснить / F2)
  function attachLiveBalanceToCard(cardCtx) {
    if (!cardCtx || !cardCtx.el || !cardCtx.chat) return;
    const pillEl = cardCtx.el.querySelector(".edge-explain-balance-pill");
    const valEl = pillEl ? pillEl.querySelector(".edge-gem-balance-val") : null;
    const deltaEl = pillEl ? pillEl.querySelector(".edge-gem-balance-delta") : null;
    if (!pillEl || !valEl) return;

    const chat = cardCtx.chat;
    let lastShown = null;

    const renderBalance = (val, prevVal = null) => {
      if (!cardCtx.el || !pillEl.isConnected) return;
      if (typeof val !== "number" || !isFinite(val)) return;

      const formatted = formatRouterBalance(val);
      valEl.textContent = `Баланс: ${formatted}`;
      pillEl.style.display = "inline-flex";
      pillEl.classList.toggle("is-low", val < 10);

      const compareBase = typeof prevVal === "number" ? prevVal : lastShown;
      const diff = typeof compareBase === "number" ? val - compareBase : 0;
      lastShown = val;

      const deltaText = formatRouterBalanceDelta(diff);
      if (deltaText) {
        pillEl.title = `Баланс RouterAI: ${formatted} (изменение: ${deltaText}) · клик для обновления`;
        if (deltaEl) {
          deltaEl.textContent = deltaText;
          deltaEl.className = `edge-gem-balance-delta ${diff < 0 ? "is-spend" : "is-topup"}`;
          deltaEl.style.display = "inline";
        }
        pillEl.classList.remove("is-updated");
        void pillEl.offsetWidth;
        pillEl.classList.add("is-updated");

        if (chat.balanceDeltaTimer) clearTimeout(chat.balanceDeltaTimer);
        chat.balanceDeltaTimer = setTimeout(() => {
          if (deltaEl) deltaEl.style.display = "none";
          if (pillEl) pillEl.classList.remove("is-updated");
        }, 4500);
      } else {
        pillEl.title = `Баланс RouterAI: ${formatted} · нажмите, чтобы обновить`;
      }
    };

    chat.scheduleBalanceRefresh = (delayMs = 2200, retryIfUnchanged = true) => {
      if (chat.balanceTimer) {
        clearTimeout(chat.balanceTimer);
        chat.balanceTimer = null;
      }
      const baseline = cachedRouterBalance;
      chat.balanceTimer = setTimeout(() => {
        chat.balanceTimer = null;
        if (!cardCtx.el) return;
        getRouterBalanceAsync((newVal) => {
          if (!cardCtx.el) return;
          if (retryIfUnchanged && typeof baseline === "number" && newVal === baseline) {
            chat.scheduleBalanceRefresh(3000, false);
          }
        }, true);
      }, delayMs);
    };

    chat.onBalanceUpdate = (val, prev) => renderBalance(val, prev);
    routerBalanceListeners.add(chat.onBalanceUpdate);

    pillEl.addEventListener("click", (ev) => {
      ev.stopPropagation();
      pillEl.classList.add("is-refreshing");
      getRouterBalanceAsync(() => {
        if (pillEl) pillEl.classList.remove("is-refreshing");
      }, true);
    });

    if (cachedRouterBalance !== null) {
      renderBalance(cachedRouterBalance, null);
    }
    getRouterBalanceAsync(null, false);
  }

  function getMountRoot() {
    return document.fullscreenElement || document.body || document.documentElement;
  }

  const COPY_ICON_SVG = `
    <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
      <rect x="9" y="9" width="13" height="13" rx="2" ry="2"></rect>
      <path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"></path>
    </svg>
  `;

  const PIN_ICON_SVG = `
    <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
      <path d="M12 17v5"></path>
      <path d="M9 10.76a2 2 0 0 1-1.11 1.79l-1.78.9A2 2 0 0 0 5 15.24V16a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1v-.76a2 2 0 0 0-1.11-1.79l-1.78-.9A2 2 0 0 1 15 10.76V7a1 1 0 0 1 1-1 2 2 0 0 0 0-4H8a2 2 0 0 0 0 4 1 1 0 0 1 1 1z"></path>
    </svg>
  `;

  const SEND_ICON_SVG = `
    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round">
      <line x1="12" y1="19" x2="12" y2="5"></line>
      <polyline points="5 12 12 5 19 12"></polyline>
    </svg>
  `;

  const STOP_ICON_SVG = `
    <svg width="12" height="12" viewBox="0 0 24 24" fill="currentColor">
      <rect x="5" y="5" width="14" height="14" rx="2"></rect>
    </svg>
  `;

  const GEMINI_SVG = `
    <svg class="edge-gemini-icon" width="15" height="15" viewBox="0 0 24 24" fill="none">
      <path d="M12 2C12.4 7.2 16.8 11.6 22 12C16.8 12.4 12.4 16.8 12 22C11.6 16.8 7.2 12.4 2 12C7.2 11.6 11.6 7.2 12 2Z" fill="url(#edgeGemGrad)"/>
      <defs>
        <linearGradient id="edgeGemGrad" x1="2" y1="2" x2="22" y2="22" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stop-color="#60a5fa"/>
          <stop offset="50%" stop-color="#a78bfa"/>
          <stop offset="100%" stop-color="#f472b6"/>
        </linearGradient>
      </defs>
    </svg>
  `;

  const KEY_ICON_SVG = `
    <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
      <circle cx="7.5" cy="15.5" r="4.5"></circle>
      <path d="m21 2-9.6 9.6"></path>
      <path d="m15.5 7.5 3 3L22 7l-3-3"></path>
    </svg>
  `;

  const CAMERA_ICON_SVG = `
    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
      <path d="M23 19a2 2 0 0 1-2 2H3a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h4l2-3h6l2 3h4a2 2 0 0 1 2 2z"></path>
      <circle cx="12" cy="13" r="4"></circle>
    </svg>
  `;

  const IMAGE_ICON_SVG = `
    <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
      <rect x="3" y="3" width="18" height="18" rx="2" ry="2"></rect>
      <circle cx="8.5" cy="8.5" r="1.5"></circle>
      <polyline points="21 15 16 10 5 21"></polyline>
    </svg>
  `;

  // Иконка DeepSeek (официальный кит) в формате SVG
  const DEEPSEEK_SVG = `
    <svg class="edge-deepseek-icon" width="15" height="15" viewBox="0 0 24 24" fill="#4D6BFE">
      <path d="M23.748 4.482c-.254-.124-.364.113-.512.234-.051.039-.094.09-.137.136-.372.397-.806.657-1.373.626-.829-.046-1.537.214-2.163.848-.133-.782-.575-1.248-1.247-1.548-.352-.156-.708-.311-.955-.65-.172-.241-.219-.51-.305-.774-.055-.16-.11-.323-.293-.35-.2-.031-.278.136-.356.276-.313.572-.434 1.202-.422 1.84.027 1.436.633 2.58 1.838 3.393.137.093.172.187.129.323-.082.28-.18.552-.266.833-.055.179-.137.217-.329.14a5.526 5.526 0 01-1.736-1.18c-.857-.828-1.631-1.742-2.597-2.458a11.365 11.365 0 00-.689-.471c-.985-.957.13-1.743.388-1.836.27-.098.093-.432-.779-.428-.872.004-1.67.295-2.687.684a3.055 3.055 0 01-.465.137 9.597 9.597 0 00-2.883-.102c-1.885.21-3.39 1.102-4.497 2.623C.082 8.606-.231 10.684.152 12.85c.403 2.284 1.569 4.175 3.36 5.653 1.858 1.533 3.997 2.284 6.438 2.14 1.482-.085 3.133-.284 4.994-1.86.47.234.962.327 1.78.397.63.059 1.236-.03 1.705-.128.735-.156.684-.837.419-.961-2.155-1.004-1.682-.595-2.113-.926 1.096-1.296 2.746-2.642 3.392-7.003.05-.347.007-.565 0-.845-.004-.17.035-.237.23-.256a4.173 4.173 0 001.545-.475c1.396-.763 1.96-2.015 2.093-3.517.02-.23-.004-.467-.247-.588zM11.581 18c-2.089-1.642-3.102-2.183-3.52-2.16-.392.024-.321.471-.235.763.09.288.207.486.371.739.114.167.192.416-.113.603-.673.416-1.842-.14-1.897-.167-1.361-.802-2.5-1.86-3.301-3.307-.774-1.393-1.224-2.887-1.298-4.482-.02-.386.093-.522.477-.592a4.696 4.696 0 011.529-.039c2.132.312 3.946 1.265 5.468 2.774.868.86 1.525 1.887 2.202 2.891.72 1.066 1.494 2.082 2.48 2.914.348.292.625.514.891.677-.802.09-2.14.11-3.054-.614zm1-6.44a.306.306 0 01.415-.287.302.302 0 01.2.288.306.306 0 01-.31.307.303.303 0 01-.304-.308zm3.11 1.596c-.2.081-.399.151-.59.16a1.245 1.245 0 01-.798-.254c-.274-.23-.47-.358-.552-.758a1.73 1.73 0 01.016-.588c.07-.327-.008-.537-.239-.727-.187-.156-.426-.199-.688-.199a.559.559 0 01-.254-.078c-.11-.054-.2-.19-.114-.358.028-.054.16-.186.192-.21.356-.202.767-.136 1.146.016.352.144.618.408 1.001.782.391.451.462.576.685.914.176.265.336.537.445.848.067.195-.019.354-.25.452z"/>
    </svg>
  `;

  function removeToolbarOnly() {
    if (toolbar) {
      if (typeof toolbar._proximityCleanup === "function") {
        toolbar._proximityCleanup();
        toolbar._proximityCleanup = null;
      }
      if (toolbar._linkedFrame) {
        toolbar._linkedFrame.remove();
        toolbar._linkedFrame = null;
      }
      toolbar.remove();
      toolbar = null;
    }
  }

  // Плавное затухание при удалении курсора и плавное возвращение при подведении обратно
  function attachToolbarProximityFade(menuEl, originX, originY, options = {}) {
    if (!menuEl) return;
    const requireSelection = Boolean(options.requireSelection);

    const getDistToRect = (mx, my, r) => {
      const dx = Math.max(r.left - mx, 0, mx - r.right);
      const dy = Math.max(r.top - my, 0, my - r.bottom);
      return Math.hypot(dx, dy);
    };

    const createdAt = Date.now();
    const initRect = menuEl.getBoundingClientRect();
    const initialDist =
      typeof originX === "number" && typeof originY === "number"
        ? getDistToRect(originX, originY, initRect)
        : 0;

    let fadeStart = Math.max(90, Math.min(initialDist + 40, 260));
    const fadeSpan = Math.max(240, Math.min(Math.round(Math.min(window.innerWidth, window.innerHeight) * 0.36), 340));
    let dismissDist = fadeStart + fadeSpan;

    const onMouseMove = (ev) => {
      if (toolbar !== menuEl || !menuEl.isConnected) {
        window.removeEventListener("mousemove", onMouseMove, true);
        return;
      }
      if (Date.now() - createdAt < 140) return;

      // Если выделение текста уже сняли (например, клавишей) — окончательно убираем меню
      if (requireSelection) {
        const sel = window.getSelection();
        if (!sel || !sel.toString().trim()) {
          removeToolbarOnly();
          return;
        }
      }

      const r = menuEl.getBoundingClientRect();
      const dist = getDistToRect(ev.clientX, ev.clientY, r);

      if (dist < fadeStart - 25 && fadeStart > 90) {
        fadeStart = Math.max(90, dist + 25);
        dismissDist = fadeStart + fadeSpan;
      }

      if (dist <= fadeStart) {
        menuEl.style.opacity = "1";
        menuEl.style.pointerEvents = "auto";
        if (menuEl._linkedFrame) menuEl._linkedFrame.style.opacity = "1";
        return;
      }

      if (dist >= dismissDist) {
        // Прячем полностью и отключаем перехват кликов, но сохраняем в памяти,
        // чтобы при возвращении курсора меню плавно проявилось обратно
        menuEl.style.opacity = "0";
        menuEl.style.pointerEvents = "none";
        if (menuEl._linkedFrame) menuEl._linkedFrame.style.opacity = "0";
        return;
      }

      const ratio = (dist - fadeStart) / (dismissDist - fadeStart);
      const opacityNum = Math.max(0, 1 - ratio);
      const opacity = opacityNum.toFixed(3);
      menuEl.style.opacity = opacity;
      menuEl.style.pointerEvents = opacityNum > 0.12 ? "auto" : "none";
      if (menuEl._linkedFrame) menuEl._linkedFrame.style.opacity = opacity;
    };

    window.addEventListener("mousemove", onMouseMove, true);
    menuEl._proximityCleanup = () => {
      window.removeEventListener("mousemove", onMouseMove, true);
    };
  }

  function isInsideAnyCard(target) {
    return openCards.some((c) => c.el && c.el.contains(target));
  }

  function bringCardToFront(cardCtx) {
    if (!cardCtx || !cardCtx.el) return;
    topZIndex += 1;
    cardCtx.el.style.zIndex = String(topZIndex);
  }

  function cleanupCardChat(chat) {
    if (!chat) return;
    if (Array.isArray(chat.tabs)) {
      chat.tabs.forEach((t) => cleanupCardChat(t));
      chat.tabs = [];
    }
    if (chat.safetyTimer) {
      clearTimeout(chat.safetyTimer);
      chat.safetyTimer = null;
    }
    if (chat.balanceTimer) {
      clearTimeout(chat.balanceTimer);
      chat.balanceTimer = null;
    }
    if (chat.balanceDeltaTimer) {
      clearTimeout(chat.balanceDeltaTimer);
      chat.balanceDeltaTimer = null;
    }
    if (chat.onBalanceUpdate) {
      routerBalanceListeners.delete(chat.onBalanceUpdate);
      chat.onBalanceUpdate = null;
    }
    if (chat.port) {
      try { chat.port.disconnect(); } catch (_) {}
      chat.port = null;
    }
  }

  // Мягкая приостановка чата при закрытии окна (сохраняет историю и DOM для мгновенного «Вернуть»)
  function suspendCardChat(chat) {
    if (!chat) return;
    if (Array.isArray(chat.tabs)) {
      chat.tabs.forEach((t) => suspendCardChat(t));
    }
    if (chat.safetyTimer) {
      clearTimeout(chat.safetyTimer);
      chat.safetyTimer = null;
    }
    if (chat.balanceTimer) {
      clearTimeout(chat.balanceTimer);
      chat.balanceTimer = null;
    }
    if (chat.balanceDeltaTimer) {
      clearTimeout(chat.balanceDeltaTimer);
      chat.balanceDeltaTimer = null;
    }
    if (chat.onBalanceUpdate) {
      routerBalanceListeners.delete(chat.onBalanceUpdate);
    }
    if (chat.port) {
      if (chat.isStreaming) {
        try { chat.port.postMessage({ action: "abort" }); } catch (_) {}
      }
      try { chat.port.disconnect(); } catch (_) {}
      chat.port = null;
    }
    if (chat.isStreaming) {
      chat.isStreaming = false;
      chat.activeBubble = null;
      chat.activeRawText = "";
      if (chat.chatInput) {
        chat.chatInput.disabled = false;
        chat.chatInput.placeholder = "Уточнить вопрос...";
      }
      if (chat.sendBtn) {
        chat.sendBtn.innerHTML = SEND_ICON_SVG;
        chat.sendBtn.classList.remove("is-stop");
      }
      if (chat.chipsContainer) {
        chat.chipsContainer.querySelectorAll(".edge-chat-chip[data-prompt]").forEach((c) => {
          c.disabled = false;
        });
      }
    }
  }

  let activeUndoOrb = null;

  function isCardReferencedByOpenGallery(cardCtx) {
    if (!cardCtx) return false;
    // Окно «Объяснить» удерживается открытой галереей картинок
    if (cardCtx.linkedGalleries && cardCtx.linkedGalleries.size > 0) {
      for (const gCtx of cardCtx.linkedGalleries) {
        if (openCards.includes(gCtx)) return true;
      }
    }
    // Окно картинок удерживается открытым окном «Объяснить» (кнопка «Вернуть картинки»)
    if (cardCtx.linkedExplainCard && openCards.includes(cardCtx.linkedExplainCard)) {
      return true;
    }
    return false;
  }

  function syncLinkedGalleries(cardCtx) {
    if (!cardCtx) return;
    // Если изменился статус окна «Объяснить» — обновляем кнопку возврата в связанных галереях
    if (cardCtx.linkedGalleries) {
      const isClosed = !openCards.includes(cardCtx);
      cardCtx.linkedGalleries.forEach((gCtx) => {
        if (typeof gCtx.updateRestoreExplainBtn === "function") {
          gCtx.updateRestoreExplainBtn(isClosed);
        }
      });
    }
    // Если изменился статус окна картинок — обновляем кнопку «Показать изображения / Изображения открыты / Вернуть картинки»
    if (cardCtx.linkedExplainCard && typeof cardCtx.linkedExplainCard.updateImagesBtnState === "function") {
      cardCtx.linkedExplainCard.updateImagesBtnState(cardCtx._destroyed ? null : cardCtx);
    }
  }

  function destroyCardPermanently(cardCtx) {
    if (!cardCtx || cardCtx._destroyed) return;
    cardCtx._destroyed = true;
    cardCtx._stashed = false;

    if (cardCtx.linkedExplainCard) {
      const parentExplain = cardCtx.linkedExplainCard;
      cardCtx.linkedExplainCard = null;
      if (parentExplain.linkedGalleries) {
        parentExplain.linkedGalleries.delete(cardCtx);
      }
      if (typeof parentExplain.updateImagesBtnState === "function") {
        parentExplain.updateImagesBtnState(null);
      }
      // Если окно «Объяснить» уже было закрыто и больше не удерживается галереями или таймером «Вернуть»
      if (
        parentExplain._stashed &&
        !isCardReferencedByOpenGallery(parentExplain) &&
        (!activeUndoOrb || activeUndoOrb.cardCtx !== parentExplain)
      ) {
        destroyCardPermanently(parentExplain);
      }
    }

    if (cardCtx.linkedGalleries && cardCtx.linkedGalleries.size > 0) {
      const galleries = Array.from(cardCtx.linkedGalleries);
      cardCtx.linkedGalleries.clear();
      galleries.forEach((gCtx) => {
        gCtx.linkedExplainCard = null;
        if (typeof gCtx.updateRestoreExplainBtn === "function") {
          gCtx.updateRestoreExplainBtn(false);
        }
        if (
          gCtx._stashed &&
          !isCardReferencedByOpenGallery(gCtx) &&
          (!activeUndoOrb || activeUndoOrb.cardCtx !== gCtx)
        ) {
          destroyCardPermanently(gCtx);
        }
      });
    }

    cleanupCardChat(cardCtx.chat);
    cardCtx.chat = null;

    if (cardCtx.dragCleanup) {
      cardCtx.dragCleanup();
      cardCtx.dragCleanup = null;
    }
    if (cardCtx.el) {
      cardCtx.el.remove();
      cardCtx.el = null;
    }
  }

  function dismissUndoOrb(finalizeStashed = true) {
    if (!activeUndoOrb) return;
    const orb = activeUndoOrb;
    activeUndoOrb = null;
    if (orb.timer) {
      clearTimeout(orb.timer);
      orb.timer = null;
    }
    if (orb.el) {
      orb.el.remove();
      orb.el = null;
    }
    if (finalizeStashed && orb.cardCtx && orb.cardCtx._stashed && !isCardReferencedByOpenGallery(orb.cardCtx)) {
      destroyCardPermanently(orb.cardCtx);
    }
  }

  function showUndoCloseOrb(cardCtx, closeRect) {
    dismissUndoOrb(true);

    const DURATION_MS = 2800;
    const orbEl = document.createElement("button");
    orbEl.type = "button";
    orbEl.className = "edge-undo-close-orb";
    orbEl.title = "Случайно закрыли? Нажмите, чтобы вернуть окно";
    orbEl.innerHTML = `
      <svg class="edge-undo-ring" viewBox="0 0 64 64" aria-hidden="true">
        <defs>
          <linearGradient id="edgeUndoGrad" x1="0%" y1="0%" x2="100%" y2="100%">
            <stop offset="0%" stop-color="#60cdff"/>
            <stop offset="55%" stop-color="#4D6BFE"/>
            <stop offset="100%" stop-color="#a78bfa"/>
          </linearGradient>
        </defs>
        <circle class="edge-undo-ring-track" cx="32" cy="32" r="29"></circle>
        <circle class="edge-undo-ring-progress" cx="32" cy="32" r="29" style="animation-duration:${DURATION_MS}ms;"></circle>
      </svg>
      <span class="edge-undo-orb-inner">
        ${DEEPSEEK_SVG}
        <span class="edge-undo-orb-text">Вернуть</span>
      </span>
    `;

    // Размещаем кружок прямо у правого верхнего угла закрытого окна (рядом с курсором)
    const orbSize = 62;
    const topPx = closeRect
      ? Math.max(14, Math.min(closeRect.top + 4, window.innerHeight - orbSize - 14))
      : window.innerHeight - orbSize - 22;
    const leftPx = closeRect
      ? Math.max(14, Math.min(closeRect.right - orbSize, window.innerWidth - orbSize - 14))
      : window.innerWidth - orbSize - 22;

    orbEl.style.top = `${topPx}px`;
    orbEl.style.left = `${leftPx}px`;

    const state = {
      el: orbEl,
      cardCtx,
      timer: null,
      remainingMs: DURATION_MS,
      startedAt: Date.now()
    };

    const startCountdown = () => {
      state.startedAt = Date.now();
      state.timer = setTimeout(() => {
        if (activeUndoOrb !== state) return;
        orbEl.classList.add("is-fading");
        setTimeout(() => {
          if (activeUndoOrb === state) dismissUndoOrb(true);
        }, 160);
      }, Math.max(80, state.remainingMs));
    };

    const progressCircle = orbEl.querySelector(".edge-undo-ring-progress");
    orbEl.addEventListener("mouseenter", () => {
      if (state.timer) {
        clearTimeout(state.timer);
        state.timer = null;
        state.remainingMs = Math.max(200, state.remainingMs - (Date.now() - state.startedAt));
      }
      if (progressCircle) progressCircle.style.animationPlayState = "paused";
    });

    orbEl.addEventListener("mouseleave", () => {
      if (activeUndoOrb !== state) return;
      if (progressCircle) progressCircle.style.animationPlayState = "running";
      startCountdown();
    });

    orbEl.addEventListener("mousedown", (ev) => ev.stopPropagation());
    orbEl.addEventListener("mouseup", (ev) => ev.stopPropagation());
    orbEl.addEventListener("click", (ev) => {
      ev.stopPropagation();
      const target = state.cardCtx;
      dismissUndoOrb(false);
      restoreClosedCard(target);
    });

    activeUndoOrb = state;
    getMountRoot().appendChild(orbEl);
    startCountdown();
  }

  function restoreClosedCard(cardCtx) {
    if (!cardCtx || cardCtx._destroyed || !cardCtx.el) return;
    if (openCards.includes(cardCtx)) {
      bringCardToFront(cardCtx);
      return;
    }

    if (activeUndoOrb && activeUndoOrb.cardCtx === cardCtx) {
      dismissUndoOrb(false);
    }

    enforceCardLimit();
    cardCtx._stashed = false;
    getMountRoot().appendChild(cardCtx.el);
    openCards.push(cardCtx);
    bringCardToFront(cardCtx);

    // Восстанавливаем позиции прокрутки
    if (Array.isArray(cardCtx._savedScrolls)) {
      cardCtx._savedScrolls.forEach(({ el, top }) => {
        if (el && el.isConnected) el.scrollTop = top;
      });
      cardCtx._savedScrolls = null;
    }

    // Возвращаем подписку на живой баланс
    if (cardCtx.chat && cardCtx.chat.onBalanceUpdate) {
      routerBalanceListeners.add(cardCtx.chat.onBalanceUpdate);
      if (cachedRouterBalance !== null) {
        try { cardCtx.chat.onBalanceUpdate(cachedRouterBalance, null); } catch (_) {}
      }
    }

    // Если это было окно «Объяснить» — скрываем кнопку возврата в связанных галереях
    syncLinkedGalleries(cardCtx);
  }

  function closeCard(cardCtx, options = {}) {
    if (!cardCtx || cardCtx._destroyed) return;
    const allowUndo = options.allowUndo !== false;

    const idx = openCards.indexOf(cardCtx);
    if (idx !== -1) openCards.splice(idx, 1);

    if (!allowUndo) {
      if (activeUndoOrb && activeUndoOrb.cardCtx === cardCtx) {
        dismissUndoOrb(false);
      }
      destroyCardPermanently(cardCtx);
      syncLinkedGalleries(cardCtx);
      return;
    }

    // Сохраняем координаты закрытого окна и позиции скролла для мгновенного восстановления
    const closeRect = cardCtx.el && cardCtx.el.isConnected ? cardCtx.el.getBoundingClientRect() : null;
    if (cardCtx.el) {
      const scrollables = cardCtx.el.querySelectorAll(".edge-chat-messages, .edge-images-body, .edge-gem-tab-pane");
      cardCtx._savedScrolls = Array.from(scrollables).map((el) => ({ el, top: el.scrollTop }));
      cardCtx.el.remove();
    }

    suspendCardChat(cardCtx.chat);
    cardCtx._stashed = true;

    // Если закрыли окно «Объяснить», а его галерея осталась открытой — показываем в ней кнопку возврата
    // и не дублируем её всплывающим кружком «Вернуть»
    syncLinkedGalleries(cardCtx);

    if (!isCardReferencedByOpenGallery(cardCtx)) {
      showUndoCloseOrb(cardCtx, closeRect);
    }
  }

  function enforceCardLimit() {
    while (openCards.length >= MAX_CARDS) {
      // При достижении лимита 10 окон закрываем самое старое незакреплённое (или самое старое)
      const victim = openCards.find((c) => !c.pinned) || openCards[0];
      if (!victim) break;
      closeCard(victim, { allowUndo: false });
    }
  }

  function findNonOverlappingPosition(baseTop, baseLeft, cardWidth) {
    let top = baseTop;
    let left = baseLeft;
    for (let step = 0; step < MAX_CARDS; step++) {
      const collides = openCards.some((c) => {
        if (!c.el) return false;
        const r = c.el.getBoundingClientRect();
        const cTop = r.top + window.scrollY;
        const cLeft = r.left + window.scrollX;
        return Math.abs(cTop - top) < 18 && Math.abs(cLeft - left) < 18;
      });
      if (!collides) break;
      top += 24;
      left = Math.max(10, Math.min(left + 24, window.scrollX + window.innerWidth - Math.min(cardWidth, 260)));
    }
    return { top, left };
  }

  // Умное позиционирование меню/карточки в пределах видимого экрана:
  // если снизу не хватает места — автоматически открывается НАД выделением и не уходит за края
  function placePopupSmart(el, anchorRect, opts = {}) {
    if (!el || !anchorRect) return;
    const isFixed = Boolean(opts.isFixed);
    const gap = opts.gap !== undefined ? opts.gap : 6;
    const pad = opts.pad !== undefined ? opts.pad : 10;

    const measured = el.isConnected ? el.getBoundingClientRect() : null;
    const w = Math.max(measured && measured.width ? measured.width : 0, opts.estWidth || 0) || 220;
    const h = Math.max(measured && measured.height ? measured.height : 0, opts.estHeight || 0) || 140;

    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const aTop = typeof anchorRect.top === "number"
      ? anchorRect.top
      : Math.max(0, (anchorRect.bottom || 0) - (anchorRect.height || 20));
    const aBottom = typeof anchorRect.bottom === "number"
      ? anchorRect.bottom
      : aTop + (anchorRect.height || 20);
    const aLeft = typeof anchorRect.left === "number" ? anchorRect.left : 16;

    let vpTop;
    if (aBottom + gap + h <= vh - pad) {
      vpTop = aBottom + gap;
    } else if (aTop - gap - h >= pad) {
      vpTop = aTop - gap - h;
    } else {
      vpTop = Math.max(pad, Math.min(vh - h - pad, aBottom + gap));
    }

    const vpLeft = Math.max(pad, Math.min(aLeft, vw - w - pad));

    if (isFixed) {
      el.style.top = `${Math.round(vpTop)}px`;
      el.style.left = `${Math.round(vpLeft)}px`;
    } else {
      let docTop = window.scrollY + vpTop;
      let docLeft = window.scrollX + vpLeft;
      if (opts.avoidOverlap) {
        const pos = findNonOverlappingPosition(docTop, docLeft, w);
        const maxDocTop = window.scrollY + Math.max(pad, vh - h - pad);
        docTop = Math.min(pos.top, maxDocTop);
        docLeft = Math.max(window.scrollX + pad, Math.min(pos.left, window.scrollX + vw - w - pad));
      }
      el.style.top = `${Math.round(docTop)}px`;
      el.style.left = `${Math.round(docLeft)}px`;
    }
  }

  // Закрепление (📌), перетаскивание за шапку и масштабирование за края/углы для конкретного окна
  function attachCardWindowControls(cardCtx) {
    const card = cardCtx.el;
    const header = card.querySelector(".edge-qt-header");
    const pinBtn = card.querySelector(".edge-qt-pin-btn");

    // Поднимаем окно на передний план при любом клике по нему
    card.addEventListener("mousedown", () => {
      bringCardToFront(cardCtx);
    });

    if (pinBtn) {
      pinBtn.addEventListener("click", (ev) => {
        ev.stopPropagation();
        const rect = card.getBoundingClientRect();
        cardCtx.pinned = !cardCtx.pinned;

        if (cardCtx.pinned) {
          card.style.position = "fixed";
          card.style.top = `${Math.max(8, Math.min(rect.top, window.innerHeight - 60))}px`;
          card.style.left = `${Math.max(8, Math.min(rect.left, window.innerWidth - Math.min(rect.width, 200)))}px`;
          card.classList.add("is-pinned");
          pinBtn.classList.add("active");
          pinBtn.title = "Открепить (будет прокручиваться со страницей)";
        } else {
          card.style.position = "absolute";
          card.style.top = `${rect.top + window.scrollY}px`;
          card.style.left = `${rect.left + window.scrollX}px`;
          card.classList.remove("is-pinned");
          pinBtn.classList.remove("active");
          pinBtn.title = "Закрепить поверх прокрутки";
        }
        bringCardToFront(cardCtx);
      });
    }

    if (header) {
      header.addEventListener("mousedown", (ev) => {
        if (ev.button !== 0) return;
        if (ev.target.closest("button, a, input, select, .edge-gem-model-picker")) return;

        ev.preventDefault();
        ev.stopPropagation();
        bringCardToFront(cardCtx);

        const startX = ev.clientX;
        const startY = ev.clientY;
        const startRect = card.getBoundingClientRect();

        card.classList.add("is-dragging");

        function onMouseMove(moveEv) {
          if (!(moveEv.buttons & 1)) {
            onMouseUp();
            return;
          }

          const dx = moveEv.clientX - startX;
          const dy = moveEv.clientY - startY;

          const cardW = card.offsetWidth || startRect.width || 300;
          const minVisible = 80;
          const clampedLeft = Math.max(8 - cardW + minVisible, Math.min(startRect.left + dx, window.innerWidth - minVisible));
          const clampedTop = Math.max(8, Math.min(startRect.top + dy, window.innerHeight - 44));

          if (cardCtx.pinned) {
            card.style.left = `${clampedLeft}px`;
            card.style.top = `${clampedTop}px`;
          } else {
            card.style.left = `${clampedLeft + window.scrollX}px`;
            card.style.top = `${clampedTop + window.scrollY}px`;
          }
        }

        function onMouseUp() {
          card.classList.remove("is-dragging");
          window.removeEventListener("mousemove", onMouseMove, true);
          window.removeEventListener("mouseup", onMouseUp, true);
          window.removeEventListener("blur", onMouseUp);
          if (cardCtx.dragCleanup === onMouseUp) cardCtx.dragCleanup = null;
        }

        if (cardCtx.dragCleanup) cardCtx.dragCleanup();
        cardCtx.dragCleanup = onMouseUp;

        window.addEventListener("mousemove", onMouseMove, true);
        window.addEventListener("mouseup", onMouseUp, true);
        window.addEventListener("blur", onMouseUp);
      });
    }

    // Масштабирование (ресайз) карточки при перетаскивании за любой край или угол
    const directions = ["n", "s", "e", "w", "ne", "nw", "se", "sw"];
    const isExplain = card.classList.contains("edge-explain-card");
    const minW = isExplain ? 300 : 220;
    const minH = isExplain ? 200 : 88;

    directions.forEach((dir) => {
      const handle = document.createElement("div");
      handle.className = `edge-resize-handle edge-resize-${dir}`;
      handle.dataset.dir = dir;
      if (dir === "se") {
        handle.title = "Потяните, чтобы изменить размер";
      }

      handle.addEventListener("mousedown", (ev) => {
        if (ev.button !== 0) return;
        ev.preventDefault();
        ev.stopPropagation();
        bringCardToFront(cardCtx);

        const startX = ev.clientX;
        const startY = ev.clientY;
        const startRect = card.getBoundingClientRect();

        card.style.width = `${startRect.width}px`;
        card.style.height = `${startRect.height}px`;
        card.style.maxWidth = "none";
        card.style.maxHeight = "none";
        card.classList.add("is-resizing");

        function onResizeMove(moveEv) {
          if (!(moveEv.buttons & 1)) {
            onResizeEnd();
            return;
          }

          const dx = moveEv.clientX - startX;
          const dy = moveEv.clientY - startY;
          const maxW = window.innerWidth - 16;
          const maxH = window.innerHeight - 16;

          let newW = startRect.width;
          let newH = startRect.height;
          let newLeft = startRect.left;
          let newTop = startRect.top;

          if (dir.includes("e")) {
            newW = Math.max(minW, Math.min(startRect.width + dx, maxW - startRect.left));
          }
          if (dir.includes("s")) {
            newH = Math.max(minH, Math.min(startRect.height + dy, maxH - startRect.top));
          }
          if (dir.includes("w")) {
            const rawW = startRect.width - dx;
            const maxLeftGrow = startRect.left + startRect.width - 8;
            newW = Math.max(minW, Math.min(rawW, maxW, maxLeftGrow));
            newLeft = startRect.left + (startRect.width - newW);
          }
          if (dir.includes("n")) {
            const rawH = startRect.height - dy;
            const maxTopGrow = startRect.top + startRect.height - 8;
            newH = Math.max(minH, Math.min(rawH, maxH, maxTopGrow));
            newTop = startRect.top + (startRect.height - newH);
          }

          card.style.width = `${Math.round(newW)}px`;
          card.style.height = `${Math.round(newH)}px`;

          if (dir.includes("w")) {
            card.style.left = `${Math.round(cardCtx.pinned ? newLeft : newLeft + window.scrollX)}px`;
          }
          if (dir.includes("n")) {
            card.style.top = `${Math.round(cardCtx.pinned ? newTop : newTop + window.scrollY)}px`;
          }
        }

        function onResizeEnd() {
          card.classList.remove("is-resizing");
          window.removeEventListener("mousemove", onResizeMove, true);
          window.removeEventListener("mouseup", onResizeEnd, true);
          window.removeEventListener("blur", onResizeEnd);
          if (cardCtx.dragCleanup === onResizeEnd) cardCtx.dragCleanup = null;
        }

        if (cardCtx.dragCleanup) cardCtx.dragCleanup();
        cardCtx.dragCleanup = onResizeEnd;

        window.addEventListener("mousemove", onResizeMove, true);
        window.addEventListener("mouseup", onResizeEnd, true);
        window.addEventListener("blur", onResizeEnd);
      });

      card.appendChild(handle);
    });
  }

  // ==================== АВТО-ПОДСКАЗКИ (ЦВЕТА, ВРЕМЯ, ЕДИНИЦЫ, ВАЛЮТЫ) ====================

  function formatRuNum(val, maxFrac = 2) {
    if (!Number.isFinite(val)) return "";
    const abs = Math.abs(val);
    let frac = maxFrac;
    if (abs >= 1000) frac = 0;
    else if (abs >= 100) frac = Math.min(maxFrac, 1);
    else if (abs < 1 && abs > 0) frac = Math.max(maxFrac, 2);
    return val.toLocaleString("ru-RU", {
      minimumFractionDigits: 0,
      maximumFractionDigits: frac
    });
  }

  function parseSmartNumber(rawStr, multiplierStr = "") {
    let s = String(rawStr || "").trim().replace(/[\u00A0\s_]/g, "");
    if (!s) return NaN;

    const hasComma = s.includes(",");
    const hasDot = s.includes(".");

    if (hasComma && hasDot) {
      if (s.lastIndexOf(",") > s.lastIndexOf(".")) {
        // 1.250,50 -> 1250.50
        s = s.replace(/\./g, "").replace(",", ".");
      } else {
        // 1,250.50 -> 1250.50
        s = s.replace(/,/g, "");
      }
    } else if (hasComma) {
      const parts = s.split(",");
      if (parts.length > 2) {
        // 1,250,000
        s = parts.join("");
      } else if (parts[1].length === 3 && parts[0].replace("-", "").length >= 1 && parts[0] !== "0" && parts[0] !== "-0") {
        // 1,500 -> 1500
        s = parts.join("");
      } else {
        // 82,51 -> 82.51
        s = s.replace(",", ".");
      }
    } else if (hasDot) {
      const parts = s.split(".");
      if (parts.length > 2) {
        s = parts.join("");
      }
    }

    let num = parseFloat(s);
    if (!Number.isFinite(num)) return NaN;

    const mult = (multiplierStr || "").trim().toLowerCase();
    if (mult === "k" || mult === "к" || mult === "тыс") num *= 1e3;
    else if (mult === "m" || mult === "м" || mult === "млн") num *= 1e6;
    else if (mult === "b" || mult === "bn" || mult === "млрд") num *= 1e9;

    return num;
  }

  // 1. Определение цвета (#HEX, rgb/rgba, hsl/hsla)
  function parseColorHint(raw) {
    const s = raw.trim();

    // HEX: #RGB, #RRGGBB, #RRGGBBAA
    const hexMatch = s.match(/^#([0-9a-fA-F]{3}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})$/);
    if (hexMatch) {
      let hex = hexMatch[1];
      let r, g, b, a = null;
      if (hex.length === 3) {
        r = parseInt(hex[0] + hex[0], 16);
        g = parseInt(hex[1] + hex[1], 16);
        b = parseInt(hex[2] + hex[2], 16);
      } else {
        r = parseInt(hex.slice(0, 2), 16);
        g = parseInt(hex.slice(2, 4), 16);
        b = parseInt(hex.slice(4, 6), 16);
        if (hex.length === 8) {
          a = +(parseInt(hex.slice(6, 8), 16) / 255).toFixed(2);
        }
      }
      const rgbText = a !== null ? `rgba(${r}, ${g}, ${b}, ${a})` : `rgb(${r}, ${g}, ${b})`;
      return {
        kind: "color",
        colorCss: s,
        primary: s.toUpperCase(),
        secondary: rgbText,
        copyValue: rgbText
      };
    }

    // rgb(...) / rgba(...)
    const rgbMatch = s.match(/^rgba?\(\s*(\d{1,3})\s*[,\s]\s*(\d{1,3})\s*[,\s]\s*(\d{1,3})(?:\s*[,/]\s*([\d.]+%?))?\s*\)$/i);
    if (rgbMatch) {
      const r = Number(rgbMatch[1]);
      const g = Number(rgbMatch[2]);
      const b = Number(rgbMatch[3]);
      if (r <= 255 && g <= 255 && b <= 255) {
        const toHex = (n) => n.toString(16).padStart(2, "0").toUpperCase();
        const hexStr = `#${toHex(r)}${toHex(g)}${toHex(b)}`;
        return {
          kind: "color",
          colorCss: s,
          primary: hexStr,
          secondary: s,
          copyValue: hexStr
        };
      }
    }

    // hsl(...) / hsla(...)
    const hslMatch = s.match(/^hsla?\(\s*(\d{1,3}(?:\.\d+)?)\s*[,\s]\s*(\d{1,3}(?:\.\d+)?)%\s*[,\s]\s*(\d{1,3}(?:\.\d+)?)%(?:\s*[,/]\s*([\d.]+%?))?\s*\)$/i);
    if (hslMatch) {
      const h = Number(hslMatch[1]) % 360;
      const sat = Number(hslMatch[2]) / 100;
      const lig = Number(hslMatch[3]) / 100;
      if (sat <= 1 && lig <= 1) {
        const c = (1 - Math.abs(2 * lig - 1)) * sat;
        const x = c * (1 - Math.abs(((h / 60) % 2) - 1));
        const m = lig - c / 2;
        let r1 = 0, g1 = 0, b1 = 0;
        if (h < 60) [r1, g1, b1] = [c, x, 0];
        else if (h < 120) [r1, g1, b1] = [x, c, 0];
        else if (h < 180) [r1, g1, b1] = [0, c, x];
        else if (h < 240) [r1, g1, b1] = [0, x, c];
        else if (h < 300) [r1, g1, b1] = [x, 0, c];
        else [r1, g1, b1] = [c, 0, x];
        const r = Math.round((r1 + m) * 255);
        const g = Math.round((g1 + m) * 255);
        const b = Math.round((b1 + m) * 255);
        const toHex = (n) => n.toString(16).padStart(2, "0").toUpperCase();
        const hexStr = `#${toHex(r)}${toHex(g)}${toHex(b)}`;
        return {
          kind: "color",
          colorCss: s,
          primary: hexStr,
          secondary: `rgb(${r}, ${g}, ${b})`,
          copyValue: hexStr
        };
      }
    }

    return null;
  }

  // 2. Определение времени и перевод в локальный часовой пояс
  const TZ_OFFSETS_MIN = {
    UTC: 0, GMT: 0, Z: 0, WET: 0,
    BST: 60, WEST: 60, CET: 60, WAT: 60,
    CEST: 120, EET: 120, SAST: 120, CAT: 120,
    EEST: 180, MSK: 180, TRT: 180, EAT: 180, AST: -240,
    GST: 240, SAMT: 240,
    YEKT: 300, PKT: 300, UZT: 300,
    IST: 330,
    OMST: 360, ALMT: 360,
    KRAT: 420, ICT: 420, WIB: 420,
    CST_ASIA: 480, SGT: 480, HKT: 480, AWST: 480, IRKT: 480,
    JST: 540, KST: 540, YAKT: 540,
    AEST: 600, VLAT: 600,
    AEDT: 660,
    NZST: 720, NZDT: 780,
    EST: -300, EDT: -240, ET: -300,
    CST: -360, CDT: -300, CT: -360,
    MST: -420, MDT: -360, MT: -420,
    PST: -480, PDT: -420, PT: -480,
    AKST: -540, AKDT: -480,
    HST: -600,
    BRT: -180, ART: -180, NST: -210, NDT: -150
  };

  function parseTimeHint(raw) {
    const s = raw.trim();
    // Пример: 3:00 PM EST, 3pm PST, 18:00 UTC, 14:30 GMT+3, 09:15 UTC-5, 19:00 MSK
    const m = s.match(/^(\d{1,2})(?::(\d{2}))?\s*(AM|PM)?(?:\s+(UTC|GMT)([+-]\d{1,2}(?::\d{2})?)|\s+([A-Za-z]{1,5}))?$/i);
    if (!m) return null;

    let hours = parseInt(m[1], 10);
    const minutes = m[2] !== undefined ? parseInt(m[2], 10) : 0;
    const ampm = m[3] ? m[3].toUpperCase() : null;
    const utcBase = m[4] ? m[4].toUpperCase() : null;
    const utcOffsetStr = m[5] || null;
    const tzAbbr = m[6] ? m[6].toUpperCase() : null;

    // Если нет ни AM/PM, ни часового пояса — это просто число/время без конвертации
    if (!ampm && !utcBase && !tzAbbr) return null;
    // Если нет двоеточия и нет AM/PM (например "10 MS"), не путаем со временем
    if (m[2] === undefined && !ampm) return null;
    if (minutes < 0 || minutes > 59) return null;

    if (ampm) {
      if (hours < 1 || hours > 12) return null;
      if (ampm === "PM" && hours !== 12) hours += 12;
      if (ampm === "AM" && hours === 12) hours = 0;
    } else {
      if (hours < 0 || hours > 23) return null;
    }

    // Только AM/PM без пояса -> 24-часовой формат
    if (!utcBase && !tzAbbr) {
      const formatted24 = `${String(hours).padStart(2, "0")}:${String(minutes).padStart(2, "0")}`;
      return {
        kind: "time",
        icon: "🕒",
        primary: formatted24,
        secondary: "24-ч формат",
        copyValue: formatted24
      };
    }

    let sourceOffsetMin = null;
    if (utcBase && utcOffsetStr) {
      const sign = utcOffsetStr.startsWith("-") ? -1 : 1;
      const parts = utcOffsetStr.slice(1).split(":");
      const oh = parseInt(parts[0], 10);
      const om = parts[1] ? parseInt(parts[1], 10) : 0;
      if (oh > 14 || om > 59) return null;
      sourceOffsetMin = sign * (oh * 60 + om);
    } else if (tzAbbr && Object.prototype.hasOwnProperty.call(TZ_OFFSETS_MIN, tzAbbr)) {
      sourceOffsetMin = TZ_OFFSETS_MIN[tzAbbr];
    } else {
      return null;
    }

    const localOffsetMin = -new Date().getTimezoneOffset();
    const totalLocalMin = hours * 60 + minutes - sourceOffsetMin + localOffsetMin;
    const dayShift = Math.floor(totalLocalMin / 1440);
    const wrappedMin = ((totalLocalMin % 1440) + 1440) % 1440;
    const localH = Math.floor(wrappedMin / 60);
    const localM = wrappedMin % 60;

    const timeStr = `${String(localH).padStart(2, "0")}:${String(localM).padStart(2, "0")}`;
    const shiftLabel = dayShift > 0 ? " (+1 д.)" : dayShift < 0 ? " (-1 д.)" : "";
    const localSign = localOffsetMin >= 0 ? "+" : "-";
    const absLocal = Math.abs(localOffsetMin);
    const localTzLabel = `UTC${localSign}${Math.floor(absLocal / 60)}${absLocal % 60 ? ":" + String(absLocal % 60).padStart(2, "0") : ""}`;

    return {
      kind: "time",
      icon: "🕒",
      primary: `${timeStr}${shiftLabel}`,
      secondary: `местное (${localTzLabel})`,
      copyValue: `${timeStr}${shiftLabel}`
    };
  }

  // 3. Определение и конвертация единиц измерения (имперские -> метрические)
  function parseUnitHint(raw) {
    const s = raw.trim();

    // Рост/длина вида 5'11" или 5 ft 11 in
    const ftInMatch = s.match(/^(\d{1,2})\s*(?:'|′|ft\.?|feet)\s*(\d{1,2}(?:[.,]\d+)?)\s*(?:"|″|in\.?|inch(?:es)?)?$/i);
    if (ftInMatch) {
      const ft = parseInt(ftInMatch[1], 10);
      const inches = parseSmartNumber(ftInMatch[2]);
      if (Number.isFinite(inches) && inches < 12) {
        const cm = (ft * 12 + inches) * 2.54;
        const result = cm >= 100 ? `${formatRuNum(cm, 0)} см (${formatRuNum(cm / 100, 2)} м)` : `${formatRuNum(cm, 1)} см`;
        return {
          kind: "unit",
          icon: "📏",
          primary: result,
          secondary: `${ft}'${ftInMatch[2]}"`,
          copyValue: result
        };
      }
    }

    // Температура: 72°F, 72 F, -40°F, 300 K
    const tempMatch = s.match(/^(-?\d+(?:[.,]\d+)?)\s*(?:°\s*([FK])|deg(?:rees?)?\s*([FK])|(fahrenheit|kelvin))$/i);
    if (tempMatch) {
      const val = parseSmartNumber(tempMatch[1]);
      const u = (tempMatch[2] || tempMatch[3] || tempMatch[4] || "").toLowerCase();
      if (Number.isFinite(val)) {
        if (u === "f" || u === "fahrenheit") {
          const c = (val - 32) * (5 / 9);
          const str = `${formatRuNum(c, 1)} °C`;
          return { kind: "unit", icon: "🌡️", primary: str, secondary: `${formatRuNum(val, 1)} °F`, copyValue: str };
        }
        if (u === "k" || u === "kelvin") {
          const c = val - 273.15;
          const str = `${formatRuNum(c, 1)} °C`;
          return { kind: "unit", icon: "🌡️", primary: str, secondary: `${formatRuNum(val, 1)} K`, copyValue: str };
        }
      }
    }

    // Общий шаблон: число + единица
    const unitMatch = s.match(/^(-?\d[\d\s\u00A0.,]*)\s*(fl\.?\s*oz\.?|sq\.?\s*ft\.?|sq\.?\s*mi\.?|ft[²2]|mi[²2]|miles?|mi\.?|feet|foot|ft\.?|inches|inch|in\.?|yards?|yd\.?|nmi|pounds?|lbs?\.?|ounces?|oz\.?|stones?|st\.?|gallons?|gal\.?|pints?|pt\.?|quarts?|qt\.?|mph|knots?|kt|acres?|hp)\b\.?$/i);
    if (!unitMatch) return null;

    const val = parseSmartNumber(unitMatch[1]);
    if (!Number.isFinite(val)) return null;
    const rawUnit = unitMatch[2].toLowerCase().replace(/\./g, "").replace(/\s+/g, " ");

    const conversions = [
      { keys: ["mile", "miles", "mi"], icon: "📏", fn: (v) => `${formatRuNum(v * 1.60934, 2)} км` },
      { keys: ["nmi"], icon: "📏", fn: (v) => `${formatRuNum(v * 1.852, 2)} км` },
      { keys: ["ft", "feet", "foot"], icon: "📏", fn: (v) => (Math.abs(v * 0.3048) < 1 ? `${formatRuNum(v * 30.48, 1)} см` : `${formatRuNum(v * 0.3048, 2)} м`) },
      { keys: ["in", "inch", "inches"], icon: "📏", fn: (v) => `${formatRuNum(v * 2.54, 1)} см` },
      { keys: ["yd", "yard", "yards"], icon: "📏", fn: (v) => `${formatRuNum(v * 0.9144, 2)} м` },
      { keys: ["lb", "lbs", "pound", "pounds"], icon: "⚖️", fn: (v) => `${formatRuNum(v * 0.453592, 2)} кг` },
      { keys: ["oz", "ounce", "ounces"], icon: "⚖️", fn: (v) => (Math.abs(v * 28.3495) >= 1000 ? `${formatRuNum(v * 0.0283495, 2)} кг` : `${formatRuNum(v * 28.3495, 1)} г`) },
      { keys: ["st", "stone", "stones"], icon: "⚖️", fn: (v) => `${formatRuNum(v * 6.35029, 1)} кг` },
      { keys: ["fl oz"], icon: "🧪", fn: (v) => (Math.abs(v * 29.5735) >= 1000 ? `${formatRuNum(v * 0.0295735, 2)} л` : `${formatRuNum(v * 29.5735, 0)} мл`) },
      { keys: ["gal", "gallon", "gallons"], icon: "🧪", fn: (v) => `${formatRuNum(v * 3.78541, 2)} л` },
      { keys: ["pt", "pint", "pints"], icon: "🧪", fn: (v) => `${formatRuNum(v * 0.473176, 2)} л` },
      { keys: ["qt", "quart", "quarts"], icon: "🧪", fn: (v) => `${formatRuNum(v * 0.946353, 2)} л` },
      { keys: ["mph"], icon: "🚗", fn: (v) => `${formatRuNum(v * 1.60934, 1)} км/ч` },
      { keys: ["knot", "knots", "kt"], icon: "⛵", fn: (v) => `${formatRuNum(v * 1.852, 1)} км/ч` },
      { keys: ["sq ft", "ft²", "ft2"], icon: "📐", fn: (v) => `${formatRuNum(v * 0.092903, 2)} м²` },
      { keys: ["sq mi", "mi²"], icon: "📐", fn: (v) => `${formatRuNum(v * 2.58999, 2)} км²` },
      { keys: ["acre", "acres"], icon: "📐", fn: (v) => `${formatRuNum(v * 0.404686, 2)} га` },
      { keys: ["hp"], icon: "⚡", fn: (v) => `${formatRuNum(v * 0.7457, 1)} кВт` }
    ];

    for (const conv of conversions) {
      if (conv.keys.includes(rawUnit)) {
        const res = conv.fn(val);
        return { kind: "unit", icon: conv.icon, primary: res, secondary: s, copyValue: res };
      }
    }

    return null;
  }

  // 4. Определение валют ($49, €15, £20, USD 82,51, 100 EUR, 5000 ₽ и др.)
  const CURRENCY_SYMBOLS = {
    "$": "USD", "US$": "USD", "USD$": "USD",
    "CA$": "CAD", "C$": "CAD",
    "A$": "AUD", "AU$": "AUD",
    "€": "EUR",
    "£": "GBP",
    "¥": "JPY", "￥": "JPY",
    "₽": "RUB",
    "₴": "UAH",
    "₸": "KZT",
    "₺": "TRY",
    "₹": "INR",
    "₩": "KRW"
  };

  const CURRENCY_CODES = new Set([
    "USD", "USDT", "EUR", "GBP", "CNY", "JPY", "KZT", "UAH", "TRY", "BYN",
    "CHF", "CAD", "AUD", "PLN", "AED", "THB", "INR", "KRW", "BRL", "CZK",
    "SEK", "NOK", "SGD", "HKD", "RUB", "RUR"
  ]);

  function parseCurrencyHint(raw) {
    const s = raw.trim();
    if (s.length > 36) return null;

    let code = null;
    let numStr = null;
    let multStr = "";

    // Вариант А: Символ перед числом ($49, €15.99, US$1.5k)
    const symBefore = s.match(/^(US\$|USD\$|CA\$|AU\$|C\$|A\$|[$€£¥￥₽₴₸₺₹₩])\s*(\d[\d\s\u00A0.,]*)\s*(k|m|b|bn|к|м|тыс|млн|млрд)?$/i);
    if (symBefore) {
      code = CURRENCY_SYMBOLS[symBefore[1].toUpperCase()] || CURRENCY_SYMBOLS[symBefore[1]];
      numStr = symBefore[2];
      multStr = symBefore[3] || "";
    }

    // Вариант Б: Число + символ (49$, 15 €, 5000 ₽)
    if (!code) {
      const symAfter = s.match(/^(\d[\d\s\u00A0.,]*)\s*(k|m|b|bn|к|м|тыс|млн|млрд)?\s*(US\$|CA\$|AU\$|[$€£¥￥₽₴₸₺₹₩])$/i);
      if (symAfter) {
        code = CURRENCY_SYMBOLS[symAfter[3].toUpperCase()] || CURRENCY_SYMBOLS[symAfter[3]];
        numStr = symAfter[1];
        multStr = symAfter[2] || "";
      }
    }

    // Вариант В: ISO-код перед числом (USD 82,51, EUR 15)
    if (!code) {
      const codeBefore = s.match(/^([A-Z]{3,4})\s+(\d[\d\s\u00A0.,]*)\s*(k|m|b|bn|к|м|тыс|млн|млрд)?$/i);
      if (codeBefore && CURRENCY_CODES.has(codeBefore[1].toUpperCase())) {
        code = codeBefore[1].toUpperCase();
        numStr = codeBefore[2];
        multStr = codeBefore[3] || "";
      }
    }

    // Вариант Г: Число + ISO-код (82.51 USD, 100 EUR, 5000 RUB, 500 руб)
    if (!code) {
      const codeAfter = s.match(/^(\d[\d\s\u00A0.,]*)\s*(k|m|b|bn|к|м|тыс|млн|млрд)?\s*([A-Za-z]{3,4}|руб\.?|долл\.?|евро)$/i);
      if (codeAfter) {
        const rawCode = codeAfter[3].toLowerCase().replace(".", "");
        if (rawCode === "руб") code = "RUB";
        else if (rawCode === "долл") code = "USD";
        else if (rawCode === "евро") code = "EUR";
        else if (CURRENCY_CODES.has(rawCode.toUpperCase())) code = rawCode.toUpperCase();
        numStr = codeAfter[1];
        multStr = codeAfter[2] || "";
      }
    }

    if (!code || !numStr) return null;
    if (code === "USDT") code = "USD";
    if (code === "RUR") code = "RUB";

    const amount = parseSmartNumber(numStr, multStr);
    if (!Number.isFinite(amount) || amount <= 0) return null;

    return { kind: "currency", code, amount };
  }

  function detectSmartHint(text) {
    if (!text || text.length > 64) return null;
    return (
      parseColorHint(text) ||
      parseTimeHint(text) ||
      parseUnitHint(text) ||
      parseCurrencyHint(text)
    );
  }

  function getExchangeRatesAsync(callback) {
    const MEMORY_TTL = 30 * 60 * 1000;
    if (cachedExchangeRates && Date.now() - cachedExchangeRatesAt < MEMORY_TTL) {
      callback(cachedExchangeRates);
      return;
    }
    if (!isExtensionContextValid()) {
      callback(null);
      return;
    }
    try {
      chrome.runtime.sendMessage({ action: "getExchangeRates" }, (res) => {
        if (chrome.runtime.lastError || !res || !res.success || !res.rates) {
          callback(null);
          return;
        }
        cachedExchangeRates = res.rates;
        cachedExchangeRatesAt = Date.now();
        callback(res.rates);
      });
    } catch (_) {
      callback(null);
    }
  }

  function buildSmartHintElement(hint) {
    const banner = document.createElement("button");
    banner.type = "button";
    banner.className = `edge-qt-smart-hint edge-hint-${hint.kind}`;
    banner.title = "Нажмите, чтобы скопировать результат";

    function bindCopy(valueToCopy) {
      banner.dataset.copyValue = valueToCopy;
    }

    banner.addEventListener("click", (ev) => {
      ev.stopPropagation();
      const val = banner.dataset.copyValue;
      if (!val) return;
      copyTextToClipboard(val, null);
      const valEl = banner.querySelector(".edge-hint-primary");
      if (valEl) {
        const prev = valEl.textContent;
        valEl.textContent = "Скопировано ✓";
        banner.classList.add("edge-hint-copied");
        setTimeout(() => {
          banner.classList.remove("edge-hint-copied");
          if (valEl) valEl.textContent = prev;
        }, 850);
      }
    });

    if (hint.kind === "color") {
      banner.innerHTML = `
        <span class="edge-color-swatch" style="background-color: ${escapeHtml(hint.colorCss)};"></span>
        <span class="edge-hint-texts">
          <span class="edge-hint-primary">${escapeHtml(hint.primary)}</span>
          <span class="edge-hint-secondary">${escapeHtml(hint.secondary)}</span>
        </span>
      `;
      bindCopy(hint.copyValue);
      return banner;
    }

    if (hint.kind === "time" || hint.kind === "unit") {
      banner.innerHTML = `
        <span class="edge-hint-icon">${hint.icon}</span>
        <span class="edge-hint-texts">
          <span class="edge-hint-primary">${escapeHtml(hint.primary)}</span>
          <span class="edge-hint-secondary">${escapeHtml(hint.secondary)}</span>
        </span>
      `;
      bindCopy(hint.copyValue);
      return banner;
    }

    if (hint.kind === "currency") {
      banner.innerHTML = `
        <span class="edge-hint-icon">💱</span>
        <span class="edge-hint-texts">
          <span class="edge-hint-primary">Загрузка курса...</span>
          <span class="edge-hint-secondary">${escapeHtml(formatRuNum(hint.amount, 2))} ${escapeHtml(hint.code)}</span>
        </span>
      `;

      getExchangeRatesAsync((rates) => {
        if (!banner.isConnected) return;
        const primaryEl = banner.querySelector(".edge-hint-primary");
        const secondaryEl = banner.querySelector(".edge-hint-secondary");

        if (!rates) {
          banner.remove();
          return;
        }

        if (hint.code === "RUB") {
          const usdRate = rates.USD;
          const eurRate = rates.EUR;
          if (!usdRate) {
            banner.remove();
            return;
          }
          const usdVal = formatRuNum(hint.amount / usdRate, 2);
          const eurPart = eurRate ? ` · €${formatRuNum(hint.amount / eurRate, 2)}` : "";
          const resultStr = `≈ $${usdVal}${eurPart}`;
          primaryEl.textContent = resultStr;
          secondaryEl.textContent = `1 $ ≈ ${formatRuNum(usdRate, 2)} ₽`;
          bindCopy(`$${usdVal}`);
          return;
        }

        const rateToRub = rates[hint.code];
        if (!rateToRub) {
          banner.remove();
          return;
        }

        const rubTotal = hint.amount * rateToRub;
        const rubStr = `${formatRuNum(rubTotal, 2)} ₽`;
        primaryEl.textContent = `≈ ${rubStr}`;
        secondaryEl.textContent = `1 ${hint.code} ≈ ${formatRuNum(rateToRub, 2)} ₽`;
        bindCopy(rubStr);
      });

      return banner;
    }

    return null;
  }

  // Скрытие только плавающего меню при клике вне его (открытые окна остаются до нажатия × или Esc)
  function onDocMouseDown(e) {
    if (!isExtensionContextValid()) {
      if (typeof window.__edgeTranslateCleanup === "function") window.__edgeTranslateCleanup();
      return;
    }
    if (toolbar && !toolbar.contains(e.target)) {
      removeToolbarOnly();
    }
  }
  document.addEventListener("mousedown", onDocMouseDown);

  // ==================== НАСТРОЙКИ ТУЛБАРА, ЧЁРНЫЙ СПИСОК САЙТОВ, TTS, ОРФОГРАФИЯ И ПЕРЕПИСЫВАНИЕ ====================
  const DEFAULT_TOOLBAR_BUTTONS = {
    explain: true,
    translate: true,
    spellcheck: true,
    rewrite: true,
    tts: true,
    copy: true,
    search: true
  };
  let toolbarButtonsConfig = { ...DEFAULT_TOOLBAR_BUTTONS };
  let disabledToolbarHosts = [];

  function loadToolbarPrefs() {
    if (!isExtensionContextValid()) return;
    try {
      chrome.storage.local.get(["toolbarButtons", "disabledToolbarHosts"], (res) => {
        if (chrome.runtime.lastError || !res) return;
        if (res.toolbarButtons && typeof res.toolbarButtons === "object") {
          toolbarButtonsConfig = { ...DEFAULT_TOOLBAR_BUTTONS, ...res.toolbarButtons };
        }
        if (Array.isArray(res.disabledToolbarHosts)) {
          disabledToolbarHosts = res.disabledToolbarHosts;
        }
      });
    } catch (_) {}
  }
  loadToolbarPrefs();

  if (isExtensionContextValid() && chrome.storage && chrome.storage.onChanged) {
    chrome.storage.onChanged.addListener((changes, area) => {
      if (area !== "local") return;
      if (changes.toolbarButtons && changes.toolbarButtons.newValue) {
        toolbarButtonsConfig = { ...DEFAULT_TOOLBAR_BUTTONS, ...changes.toolbarButtons.newValue };
        removeToolbarOnly();
      }
      if (changes.disabledToolbarHosts && Array.isArray(changes.disabledToolbarHosts.newValue)) {
        disabledToolbarHosts = changes.disabledToolbarHosts.newValue;
        if (disabledToolbarHosts.includes(location.hostname)) removeToolbarOnly();
      }
    });
  }

  let activeToastTimer = null;
  function showVektorToast(msg, durationMs = 2600) {
    let el = document.querySelector(".edge-vektor-toast");
    if (!el) {
      el = document.createElement("div");
      el.className = "edge-vektor-toast";
      document.body.appendChild(el);
    }
    el.textContent = String(msg || "");
    requestAnimationFrame(() => el.classList.add("show"));
    clearTimeout(activeToastTimer);
    activeToastTimer = setTimeout(() => {
      el.classList.remove("show");
    }, durationMs);
  }

  // Бесплатная озвучка TTS (0 ₽) с автоопределением языка и разбиением на предложения
  let activeTtsBtn = null;
  let activeTtsSession = 0;

  function stopVektorTts() {
    activeTtsSession += 1;
    try {
      if (window.speechSynthesis) window.speechSynthesis.cancel();
    } catch (_) {}
    if (activeTtsBtn) {
      activeTtsBtn.classList.remove("is-speaking");
      if (activeTtsBtn.dataset.ttsDefaultLabel) {
        activeTtsBtn.innerHTML = activeTtsBtn.dataset.ttsDefaultLabel;
      }
      activeTtsBtn = null;
    }
  }

  function cleanTextForTts(raw) {
    return String(raw || "")
      .replace(/```[\s\S]*?```/g, " код ")
      .replace(/`([^`]+)`/g, "$1")
      .replace(/!\[[^\]]*\]\([^)]+\)/g, "")
      .replace(/\[([^\]]+)\]\([^)]+\)/g, "$1")
      .replace(/https?:\/\/\S+/g, "")
      .replace(/[*_~#>]/g, " ")
      .replace(/\s+/g, " ")
      .trim();
  }

  function splitTtsChunks(text, maxLen = 210) {
    const out = [];
    const sentences = text.split(/(?<=[.!?…\n])\s+/);
    let cur = "";
    for (const s of sentences) {
      if (!s) continue;
      if ((cur + " " + s).trim().length <= maxLen) {
        cur = (cur ? cur + " " : "") + s;
      } else {
        if (cur) out.push(cur);
        if (s.length <= maxLen) {
          cur = s;
        } else {
          for (let i = 0; i < s.length; i += maxLen) {
            out.push(s.slice(i, i + maxLen));
          }
          cur = "";
        }
      }
    }
    if (cur) out.push(cur);
    return out;
  }

  function toggleVektorTts(rawText, btnEl, speakingLabelHtml) {
    if (!window.speechSynthesis) {
      showVektorToast("Озвучка недоступна в этом браузере");
      return;
    }
    const wasSame = activeTtsBtn && activeTtsBtn === btnEl;
    stopVektorTts();
    if (wasSame) return;

    const clean = cleanTextForTts(rawText);
    if (!clean) return;

    const chunks = splitTtsChunks(clean);
    if (!chunks.length) return;

    const isRu = /[а-яА-ЯёЁ]/.test(clean);
    const langPrefix = isRu ? "ru" : "en";
    const voices = window.speechSynthesis.getVoices ? window.speechSynthesis.getVoices() : [];
    const voice =
      voices.find((v) => v.lang && v.lang.toLowerCase().startsWith(langPrefix) && /irina|pavel|svetlana|dmitry|google|microsoft|natural/i.test(v.name || "")) ||
      voices.find((v) => v.lang && v.lang.toLowerCase().startsWith(langPrefix)) ||
      null;

    const mySession = ++activeTtsSession;
    if (btnEl) {
      if (!btnEl.dataset.ttsDefaultLabel) {
        btnEl.dataset.ttsDefaultLabel = btnEl.innerHTML;
      }
      activeTtsBtn = btnEl;
      btnEl.classList.add("is-speaking");
      if (speakingLabelHtml) btnEl.innerHTML = speakingLabelHtml;
    }

    let idx = 0;
    const speakNext = () => {
      if (mySession !== activeTtsSession) return;
      if (idx >= chunks.length) {
        stopVektorTts();
        return;
      }
      const utter = new SpeechSynthesisUtterance(chunks[idx++]);
      utter.lang = isRu ? "ru-RU" : "en-US";
      if (voice) utter.voice = voice;
      utter.rate = 1.04;
      utter.onend = speakNext;
      utter.onerror = () => stopVektorTts();
      try {
        window.speechSynthesis.speak(utter);
      } catch (_) {
        stopVektorTts();
      }
    };
    speakNext();
  }

  function attachTtsBarToBubble(bubbleEl, rawText) {
    if (!bubbleEl || !rawText || !String(rawText).trim()) return;
    if (bubbleEl.querySelector(".edge-msg-actions-bar")) return;
    const bar = document.createElement("div");
    bar.className = "edge-msg-actions-bar";
    bar.innerHTML = `
      <button type="button" class="edge-msg-act-btn edge-msg-tts-btn" title="Озвучить ответ (0 ₽)">🔊 Озвучить</button>
      <button type="button" class="edge-msg-act-btn edge-msg-copy-btn" title="Копировать ответ">📋 Копировать</button>
    `;
    const ttsBtn = bar.querySelector(".edge-msg-tts-btn");
    const copyBtn = bar.querySelector(".edge-msg-copy-btn");
    ttsBtn.addEventListener("click", (ev) => {
      ev.stopPropagation();
      toggleVektorTts(rawText, ttsBtn, "⏹ Стоп");
    });
    copyBtn.addEventListener("click", (ev) => {
      ev.stopPropagation();
      navigator.clipboard.writeText(String(rawText)).catch(() => {});
      copyBtn.textContent = "✓ Скопировано";
      setTimeout(() => { copyBtn.textContent = "📋 Копировать"; }, 1200);
    });
    bubbleEl.appendChild(bar);
  }

  // Захват выделения в редактируемых полях (<input>, <textarea>, contenteditable) и замена текста на месте
  function captureEditableSelection(targetEl) {
    const active = document.activeElement;
    const el = (active && (active.tagName === "TEXTAREA" || active.tagName === "INPUT"))
      ? active
      : (targetEl && (targetEl.tagName === "TEXTAREA" || targetEl.tagName === "INPUT") ? targetEl : null);

    if (el && !el.readOnly && !el.disabled) {
      const type = String(el.type || "text").toLowerCase();
      if (el.tagName === "TEXTAREA" || ["text", "search", "email", "url", "tel"].includes(type)) {
        const start = typeof el.selectionStart === "number" ? el.selectionStart : 0;
        const end = typeof el.selectionEnd === "number" ? el.selectionEnd : 0;
        if (end > start) {
          return {
            type: "input",
            el,
            start,
            end,
            text: String(el.value || "").slice(start, end)
          };
        }
      }
    }

    const sel = window.getSelection();
    if (sel && sel.rangeCount > 0 && !sel.isCollapsed) {
      const range = sel.getRangeAt(0);
      let node = range.commonAncestorContainer;
      if (node && node.nodeType === 3) node = node.parentElement;
      const editableHost = node && node.closest ? node.closest('[contenteditable=""], [contenteditable="true"], [contenteditable="plaintext-only"]') : null;
      if (editableHost && editableHost.isContentEditable) {
        return {
          type: "contenteditable",
          el: editableHost,
          range: range.cloneRange(),
          text: sel.toString()
        };
      }
    }
    return null;
  }

  function replaceEditableSelection(editInfo, newText) {
    if (!editInfo || !editInfo.el || !editInfo.el.isConnected) return false;
    try {
      if (editInfo.type === "input") {
        const el = editInfo.el;
        el.focus();
        el.setSelectionRange(editInfo.start, editInfo.end);
        let replaced = false;
        try {
          replaced = document.execCommand("insertText", false, newText);
        } catch (_) {}
        if (!replaced) {
          const val = String(el.value || "");
          const next = val.slice(0, editInfo.start) + newText + val.slice(editInfo.end);
          const proto = el.tagName === "TEXTAREA" ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
          const setter = Object.getOwnPropertyDescriptor(proto, "value")?.set;
          if (setter) setter.call(el, next);
          else el.value = next;
          el.setSelectionRange(editInfo.start, editInfo.start + newText.length);
          el.dispatchEvent(new Event("input", { bubbles: true }));
          el.dispatchEvent(new Event("change", { bubbles: true }));
        }
        return true;
      }

      if (editInfo.type === "contenteditable" && editInfo.range) {
        editInfo.el.focus();
        const sel = window.getSelection();
        sel.removeAllRanges();
        sel.addRange(editInfo.range);
        let replaced = false;
        try {
          replaced = document.execCommand("insertText", false, newText);
        } catch (_) {}
        if (!replaced) {
          editInfo.range.deleteContents();
          editInfo.range.insertNode(document.createTextNode(newText));
          editInfo.el.dispatchEvent(new Event("input", { bubbles: true }));
        }
        return true;
      }
    } catch (_) {}
    return false;
  }

  // Быстрая проверка орфографии (0 ₽) — в полях ввода исправляет прямо на месте
  function runInstantSpellcheck(text, rect, editInfo) {
    if (!isExtensionContextValid()) return;
    removeToolbarOnly();
    if (editInfo) {
      showVektorToast("✍️ Проверяю орфографию (0 ₽)...", 2000);
      chrome.runtime.sendMessage({ action: "spellcheckText", text }, (res) => {
        if (chrome.runtime.lastError || !res || !res.success) {
          showVektorToast("⚠️ Не удалось проверить орфографию");
          return;
        }
        if (res.fixesCount > 0 && res.corrected && res.corrected !== text) {
          const ok = replaceEditableSelection(editInfo, res.corrected);
          if (ok) {
            showVektorToast(`✓ Исправлено ошибок: ${res.fixesCount} (0 ₽)`);
          } else {
            openRewriteCard(text, rect, editInfo, "spellcheck", res.corrected);
          }
        } else {
          showVektorToast("✓ Ошибок не найдено (0 ₽)");
        }
      });
    } else {
      openRewriteCard(text, rect, null, "spellcheck");
    }
  }

  // Плавающее окно переписывания / орфографии (с заменой прямо в поле ввода)
  function openRewriteCard(sourceText, originalRect, editInfo, initialMode = "improve", prefilledResult = null) {
    if (!isExtensionContextValid()) return;
    removeToolbarOnly();
    enforceCardLimit();

    const cardEl = document.createElement("div");
    cardEl.className = "edge-quick-translate-card edge-rewrite-card";
    const canReplace = Boolean(editInfo && editInfo.el && editInfo.el.isConnected);

    cardEl.innerHTML = `
      <div class="edge-qt-header" title="Перетащите окно">
        <span class="edge-qt-badge">✍️ Vektor AI · Редактор текста</span>
        <div class="edge-qt-header-actions">
          <button class="edge-qt-icon-btn edge-qt-pin-btn" title="Закрепить поверх прокрутки">${PIN_ICON_SVG}</button>
          <button class="edge-qt-close" title="Закрыть">&times;</button>
        </div>
      </div>
      <div class="edge-rewrite-modes">
        <button type="button" class="edge-rewrite-mode-btn" data-mode="spellcheck">✍️ Орфография (0 ₽)</button>
        <button type="button" class="edge-rewrite-mode-btn" data-mode="improve">✨ Улучшить</button>
        <button type="button" class="edge-rewrite-mode-btn" data-mode="polite">🎩 Вежливее</button>
        <button type="button" class="edge-rewrite-mode-btn" data-mode="shorter">✂️ Короче</button>
        <button type="button" class="edge-rewrite-mode-btn" data-mode="formal">📝 Официально</button>
      </div>
      <div class="edge-rewrite-body">
        <textarea class="edge-rewrite-textarea" placeholder="Обрабатываю текст..."></textarea>
        <div class="edge-rewrite-status"></div>
      </div>
      <div class="edge-rewrite-footer">
        <button type="button" class="edge-rewrite-btn-secondary edge-rw-tts">🔊 Озвучить</button>
        <button type="button" class="edge-rewrite-btn-secondary edge-rw-copy">📋 Копировать</button>
        ${canReplace ? `<button type="button" class="edge-rewrite-btn-primary edge-rw-replace">↩ Заменить в поле</button>` : ""}
      </div>
    `;

    const cardCtx = { el: cardEl, pinned: false, dragCleanup: null, chat: null };
    cardEl.addEventListener("mousedown", (ev) => ev.stopPropagation());
    cardEl.addEventListener("mouseup", (ev) => ev.stopPropagation());
    cardEl.addEventListener("click", (ev) => ev.stopPropagation());
    ["keydown", "keyup", "keypress"].forEach((evtName) => {
      cardEl.addEventListener(evtName, (ev) => {
        if (evtName === "keydown" && ev.key === "Escape") closeCard(cardCtx);
        ev.stopPropagation();
      });
    });

    placePopupSmart(cardEl, originalRect, {
      isFixed: false,
      gap: 8,
      pad: 12,
      estWidth: 390,
      estHeight: 260,
      avoidOverlap: true
    });
    openCards.push(cardCtx);
    bringCardToFront(cardCtx);

    const ta = cardEl.querySelector(".edge-rewrite-textarea");
    const statusEl = cardEl.querySelector(".edge-rewrite-status");
    const modeBtns = Array.from(cardEl.querySelectorAll(".edge-rewrite-mode-btn"));
    const copyBtn = cardEl.querySelector(".edge-rw-copy");
    const ttsBtn = cardEl.querySelector(".edge-rw-tts");
    const replaceBtn = cardEl.querySelector(".edge-rw-replace");

    cardEl.querySelector(".edge-qt-close").addEventListener("click", () => closeCard(cardCtx));
    attachCardWindowControls(cardCtx);

    let reqSeq = 0;
    function runMode(mode) {
      const mySeq = ++reqSeq;
      modeBtns.forEach((b) => b.classList.toggle("active", b.dataset.mode === mode));
      ta.value = "";
      if (replaceBtn) replaceBtn.disabled = true;

      if (mode === "spellcheck") {
        statusEl.textContent = "Проверяю орфографию (бесплатно, 0 ₽)...";
        chrome.runtime.sendMessage({ action: "spellcheckText", text: sourceText }, (res) => {
          if (mySeq !== reqSeq) return;
          if (chrome.runtime.lastError || !res || !res.success) {
            statusEl.textContent = "Ошибка проверки: " + ((res && res.error) || "нет связи");
            ta.value = sourceText;
            return;
          }
          ta.value = res.corrected || sourceText;
          statusEl.textContent = res.fixesCount > 0
            ? `✓ Исправлено ошибок: ${res.fixesCount} (0 ₽)`
            : "✓ Ошибок не найдено (0 ₽)";
          if (replaceBtn) replaceBtn.disabled = false;
        });
      } else {
        statusEl.textContent = "Vektor AI переписывает текст...";
        chrome.runtime.sendMessage({ action: "rewriteText", text: sourceText, mode }, (res) => {
          if (mySeq !== reqSeq) return;
          if (chrome.runtime.lastError || !res || !res.success) {
            statusEl.textContent = "Ошибка ИИ: " + ((res && res.error) || "нет связи");
            ta.value = sourceText;
            return;
          }
          ta.value = res.result || sourceText;
          statusEl.textContent = "✓ Готово — можно отредактировать перед вставкой";
          if (replaceBtn) replaceBtn.disabled = false;
        });
      }
    }

    modeBtns.forEach((b) => {
      b.addEventListener("click", () => runMode(b.dataset.mode));
    });

    copyBtn.addEventListener("click", () => {
      const val = ta.value.trim();
      if (!val) return;
      navigator.clipboard.writeText(val).catch(() => {});
      copyBtn.textContent = "✓ Скопировано";
      setTimeout(() => { copyBtn.textContent = "📋 Копировать"; }, 1200);
    });

    ttsBtn.addEventListener("click", () => {
      const val = ta.value.trim() || sourceText;
      toggleVektorTts(val, ttsBtn, "⏹ Стоп");
    });

    if (replaceBtn) {
      replaceBtn.addEventListener("click", () => {
        const val = ta.value;
        if (!val) return;
        const ok = replaceEditableSelection(editInfo, val);
        if (ok) {
          showVektorToast("✓ Текст заменён в поле ввода");
          closeCard(cardCtx);
        } else {
          navigator.clipboard.writeText(val).catch(() => {});
          showVektorToast("Поле потеряло фокус — результат скопирован в буфер");
        }
      });
    }

    if (prefilledResult !== null) {
      modeBtns.forEach((b) => b.classList.toggle("active", b.dataset.mode === initialMode));
      ta.value = prefilledResult;
      statusEl.textContent = "✓ Готово (0 ₽)";
      if (replaceBtn) replaceBtn.disabled = false;
    } else {
      runMode(initialMode);
    }
  }

  // Отслеживание выделения левой кнопкой мыши
  function onDocMouseUp(e) {
    if (!isExtensionContextValid()) {
      if (typeof window.__edgeTranslateCleanup === "function") window.__edgeTranslateCleanup();
      return;
    }
    if (screenSelectOverlay) return;
    if (toolbar && toolbar.contains(e.target)) return;
    if (isInsideAnyCard(e.target)) return;
    if (disabledToolbarHosts.includes(location.hostname)) return;

    setTimeout(() => {
      const editInfo = captureEditableSelection(e.target);
      const selection = window.getSelection();
      const text = editInfo
        ? String(editInfo.text || "").trim()
        : (selection ? selection.toString().trim() : "");

      if (!text || text.length < 1 || !/[a-zA-Zа-яА-Я0-9#€£¥₽₴₸₺₹₩$]/.test(text)) {
        removeToolbarOnly();
        return;
      }

      if (text === selectedText && toolbar) {
        return;
      }

      const cfg = toolbarButtonsConfig || DEFAULT_TOOLBAR_BUTTONS;
      const anyBtnEnabled = Object.keys(DEFAULT_TOOLBAR_BUTTONS).some((k) => cfg[k] !== false);
      const smartHint = detectSmartHint(text);
      if (!anyBtnEnabled && !smartHint) {
        removeToolbarOnly();
        return;
      }

      selectedText = text;
      lastEditableSelection = editInfo;
      removeToolbarOnly();

      let rect = null;
      if (selection && selection.rangeCount > 0) {
        try {
          const r = selection.getRangeAt(0).getBoundingClientRect();
          if (r && (r.width > 0 || r.height > 0)) rect = r;
        } catch (_) {}
      }
      if (!rect && editInfo && editInfo.el) {
        // Для <input>/<textarea> getRangeAt часто возвращает пустой rect — привязываемся к курсору мыши
        rect = {
          left: Math.max(12, e.clientX - 40),
          right: e.clientX + 40,
          top: Math.max(12, e.clientY - 14),
          bottom: e.clientY + 14,
          width: 80,
          height: 28
        };
      }
      if (!rect) return;

      lastSelectionRect = rect;

      // Создаем плавающее меню только с включёнными пользователем кнопками
      toolbar = document.createElement("div");
      toolbar.className = "edge-quick-toolbar";

      const parts = [];
      parts.push(`
        <div class="edge-qt-bal-bar" style="display:none;" title="Текущий баланс RouterAI">
          <span class="edge-qt-bal-dot"></span>
          <span class="edge-qt-bal-txt"></span>
        </div>
      `);
      if (cfg.explain !== false) {
        parts.push(`
          <button class="edge-qt-action-btn edge-qt-explain-btn" title="Объяснить значение через Vektor AI">
            ${DEEPSEEK_SVG}
            <span class="edge-btn-text">Объяснить</span>
          </button>
        `);
      }
      if (cfg.translate !== false) {
        parts.push(`
          <button class="edge-qt-action-btn edge-qt-translate-btn" title="Перевести на русский">
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
              <circle cx="12" cy="12" r="10"></circle>
              <line x1="2" y1="12" x2="22" y2="12"></line>
              <path d="M12 2a15.3 15.3 0 0 1 4 10 15.3 15.3 0 0 1-4 10 15.3 15.3 0 0 1-4-10 15.3 15.3 0 0 1 4-10z"></path>
            </svg>
            <span class="edge-btn-text">Перевести</span>
          </button>
        `);
      }
      if (cfg.spellcheck !== false) {
        parts.push(`
          <button class="edge-qt-action-btn edge-qt-spell-btn" title="${editInfo ? "Исправить орфографию прямо в поле (0 ₽)" : "Проверить орфографию (0 ₽)"}">
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
              <path d="M20 6L9 17l-5-5"></path>
            </svg>
            <span class="edge-btn-text">${editInfo ? "Исправить (0 ₽)" : "Орфография"}</span>
          </button>
        `);
      }
      if (cfg.rewrite !== false) {
        parts.push(`
          <button class="edge-qt-action-btn edge-qt-rewrite-btn" title="${editInfo ? "Переписать текст прямо в поле (ИИ)" : "Переписать или улучшить текст (ИИ)"}">
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
              <path d="M12 20h9"></path>
              <path d="M16.5 3.5a2.121 2.121 0 0 1 3 3L7 19l-4 1 1-4L16.5 3.5z"></path>
            </svg>
            <span class="edge-btn-text">Переписать</span>
          </button>
        `);
      }
      if (cfg.tts !== false) {
        parts.push(`
          <button class="edge-qt-action-btn edge-qt-tts-btn" title="Озвучить выделенный текст (0 ₽)">
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
              <polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5"></polygon>
              <path d="M15.54 8.46a5 5 0 0 1 0 7.07"></path>
              <path d="M19.07 4.93a10 10 0 0 1 0 14.14"></path>
            </svg>
            <span class="edge-btn-text">Озвучить</span>
          </button>
        `);
      }
      if (cfg.copy !== false) {
        parts.push(`
          <button class="edge-qt-action-btn edge-qt-copy-btn" title="Копировать выделенный текст">
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
              <rect x="9" y="9" width="13" height="13" rx="2" ry="2"></rect>
              <path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"></path>
            </svg>
            <span class="edge-btn-text">Копировать</span>
          </button>
        `);
      }
      if (cfg.search !== false) {
        parts.push(`
          <button class="edge-qt-action-btn edge-qt-search-btn" title="Искать в Яндексе">
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
              <circle cx="11" cy="11" r="8"></circle>
              <line x1="21" y1="21" x2="16.65" y2="16.65"></line>
            </svg>
            <span class="edge-btn-text">Поиск в Яндексе</span>
          </button>
        `);
      }

      toolbar.innerHTML = parts.join("");

      // Вставляем умную авто-подсказку в самый верх меню, если выделены валюта/время/единицы/цвет
      if (smartHint) {
        const hintEl = buildSmartHintElement(smartHint);
        if (hintEl) {
          toolbar.prepend(hintEl);
        }
      }

      toolbar.addEventListener("mousedown", (ev) => {
        ev.preventDefault();
        ev.stopPropagation();
      });

      const currentToolbar = toolbar;
      const explainBtn = toolbar.querySelector(".edge-qt-explain-btn");
      const balBar = toolbar.querySelector(".edge-qt-bal-bar");
      const balTxt = balBar ? balBar.querySelector(".edge-qt-bal-txt") : null;
      const applyBalance = (val) => {
        if (!balBar || !balTxt || toolbar !== currentToolbar) return;
        if (typeof val !== "number" || !isFinite(val)) return;
        const formatted = formatRouterBalance(val);
        balTxt.textContent = `Баланс: ${formatted}`;
        balBar.style.display = "flex";
        balBar.title = `Баланс RouterAI: ${formatted}`;
        balBar.classList.toggle("is-low", val < 10);
        if (toolbar.isConnected) {
          placePopupSmart(toolbar, rect, { isFixed: false, gap: 6, pad: 10 });
        }
      };
      if (cachedRouterBalance !== null) applyBalance(cachedRouterBalance);
      getRouterBalanceAsync((val) => applyBalance(val));
      if (explainBtn) {
        explainBtn.addEventListener("click", (ev) => {
          ev.stopPropagation();
          fetchAndShowExplanation(selectedText, rect);
        });
      }

      const translateBtn = toolbar.querySelector(".edge-qt-translate-btn");
      if (translateBtn) {
        translateBtn.addEventListener("click", (ev) => {
          ev.stopPropagation();
          translateBtn.querySelector(".edge-btn-text").textContent = "Перевожу...";
          fetchAndShowTranslation(selectedText, rect);
        });
      }

      const spellBtn = toolbar.querySelector(".edge-qt-spell-btn");
      if (spellBtn) {
        spellBtn.addEventListener("click", (ev) => {
          ev.stopPropagation();
          runInstantSpellcheck(selectedText, rect, lastEditableSelection);
        });
      }

      const rewriteBtn = toolbar.querySelector(".edge-qt-rewrite-btn");
      if (rewriteBtn) {
        rewriteBtn.addEventListener("click", (ev) => {
          ev.stopPropagation();
          openRewriteCard(selectedText, rect, lastEditableSelection, "improve");
        });
      }

      const ttsBtn = toolbar.querySelector(".edge-qt-tts-btn");
      if (ttsBtn) {
        ttsBtn.addEventListener("click", (ev) => {
          ev.stopPropagation();
          toggleVektorTts(selectedText, ttsBtn, `<span class="edge-btn-text">⏹ Стоп</span>`);
        });
      }

      const copyBtn = toolbar.querySelector(".edge-qt-copy-btn");
      if (copyBtn) {
        copyBtn.addEventListener("click", (ev) => {
          ev.stopPropagation();
          copyTextToClipboard(selectedText, copyBtn);
        });
      }

      const searchBtn = toolbar.querySelector(".edge-qt-search-btn");
      if (searchBtn) {
        searchBtn.addEventListener("click", (ev) => {
          ev.stopPropagation();
          const searchUrl = `https://ya.ru/search/?text=${encodeURIComponent(selectedText)}`;
          chrome.runtime.sendMessage({ action: "openTab", url: searchUrl });
          removeToolbarOnly();
        });
      }

      document.body.appendChild(toolbar);
      placePopupSmart(toolbar, rect, { isFixed: false, gap: 6, pad: 10 });
      attachToolbarProximityFade(toolbar, e.clientX, e.clientY, { requireSelection: true });
    }, 15);
  }
  document.addEventListener("mouseup", onDocMouseUp);

  // ==================== ВЫДЕЛЕНИЕ ОБЛАСТИ ЭКРАНА ПО F2 (OCR + ПЕРЕВОД) ====================

  function closeScreenSelectOverlay() {
    if (screenSelectOverlay) {
      if (typeof screenSelectOverlay._cleanup === "function") {
        try { screenSelectOverlay._cleanup(); } catch (_) {}
      }
      screenSelectOverlay.remove();
      screenSelectOverlay = null;
    }
  }

  function cropImageDataUrl(fullDataUrl, rect) {
    return new Promise((resolve, reject) => {
      const img = new Image();
      img.onload = () => {
        try {
          const scaleX = img.naturalWidth / window.innerWidth;
          const scaleY = img.naturalHeight / window.innerHeight;

          const sx = Math.max(0, Math.round(rect.left * scaleX));
          const sy = Math.max(0, Math.round(rect.top * scaleY));
          const sw = Math.min(img.naturalWidth - sx, Math.max(1, Math.round(rect.width * scaleX)));
          const sh = Math.min(img.naturalHeight - sy, Math.max(1, Math.round(rect.height * scaleY)));

          // Ограничиваем максимальную сторону до 1600px для быстрой отправки
          const maxDim = 1600;
          let outW = sw;
          let outH = sh;
          if (outW > maxDim || outH > maxDim) {
            const ratio = Math.min(maxDim / outW, maxDim / outH);
            outW = Math.max(1, Math.round(outW * ratio));
            outH = Math.max(1, Math.round(outH * ratio));
          }

          const canvas = document.createElement("canvas");
          canvas.width = outW;
          canvas.height = outH;
          const ctx = canvas.getContext("2d");
          ctx.imageSmoothingEnabled = true;
          ctx.imageSmoothingQuality = "high";
          ctx.drawImage(img, sx, sy, sw, sh, 0, 0, outW, outH);

          resolve(canvas.toDataURL("image/png"));
        } catch (err) {
          reject(err);
        }
      };
      img.onerror = () => reject(new Error("Не удалось декодировать снимок экрана."));
      img.src = fullDataUrl;
    });
  }

  function startScreenRegionSelect() {
    if (screenSelectOverlay) {
      closeScreenSelectOverlay();
      return;
    }
    removeToolbarOnly();

    const overlay = document.createElement("div");
    overlay.className = "edge-ocr-overlay";
    overlay.innerHTML = `
      <div class="edge-ocr-hint-bar">
        <span class="edge-ocr-hint-badge">F2</span>
        <span>Выделите область экрана</span>
        <span class="edge-ocr-hint-sep">·</span>
        <span class="edge-ocr-hint-esc">Esc — отмена</span>
      </div>
      <div class="edge-ocr-rect" style="display:none;">
        <span class="edge-ocr-size-label"></span>
      </div>
    `;

    const rectEl = overlay.querySelector(".edge-ocr-rect");
    const sizeLabel = overlay.querySelector(".edge-ocr-size-label");
    const hintBar = overlay.querySelector(".edge-ocr-hint-bar");

    let isDragging = false;
    let startX = 0;
    let startY = 0;
    let curRect = null;

    function updateBox(x1, y1, x2, y2) {
      const left = Math.min(x1, x2);
      const top = Math.min(y1, y2);
      const width = Math.abs(x2 - x1);
      const height = Math.abs(y2 - y1);
      curRect = { left, top, width, height, right: left + width, bottom: top + height };

      rectEl.style.display = "block";
      rectEl.style.left = `${left}px`;
      rectEl.style.top = `${top}px`;
      rectEl.style.width = `${width}px`;
      rectEl.style.height = `${height}px`;
      sizeLabel.textContent = `${Math.round(width)} × ${Math.round(height)}`;
    }

    function onMove(ev) {
      if (!isDragging) return;
      if (!(ev.buttons & 1)) {
        onUp(ev);
        return;
      }
      ev.preventDefault();
      ev.stopPropagation();
      updateBox(startX, startY, ev.clientX, ev.clientY);
    }

    function onUp(ev) {
      if (!isDragging) return;
      isDragging = false;
      ev.preventDefault();
      ev.stopPropagation();

      const finalRect = curRect;
      const releasePoint = { x: ev.clientX, y: ev.clientY };
      closeScreenSelectOverlay();

      // Слишком маленькая область (случайный клик) — просто отменяем
      if (!finalRect || finalRect.width < 12 || finalRect.height < 12) {
        return;
      }

      // Ждём 2 кадра, чтобы браузер полностью убрал оверлей перед снимком
      requestAnimationFrame(() => {
        requestAnimationFrame(() => {
          setTimeout(() => {
            captureAndTranslateRegion(finalRect, releasePoint);
          }, 40);
        });
      });
    }

    overlay.addEventListener("mousedown", (ev) => {
      if (ev.button !== 0) {
        ev.preventDefault();
        ev.stopPropagation();
        closeScreenSelectOverlay();
        return;
      }
      ev.preventDefault();
      ev.stopPropagation();
      isDragging = true;
      startX = ev.clientX;
      startY = ev.clientY;
      overlay.classList.add("is-selecting");
      if (hintBar) hintBar.style.opacity = "0";
      updateBox(startX, startY, startX, startY);
    });

    overlay.addEventListener("contextmenu", (ev) => {
      ev.preventDefault();
      ev.stopPropagation();
      closeScreenSelectOverlay();
    });

    window.addEventListener("mousemove", onMove, true);
    window.addEventListener("mouseup", onUp, true);

    overlay._cleanup = () => {
      window.removeEventListener("mousemove", onMove, true);
      window.removeEventListener("mouseup", onUp, true);
    };

    screenSelectOverlay = overlay;
    getMountRoot().appendChild(overlay);
  }

  // Мгновенное локальное декодирование QR-кода (если браузер поддерживает BarcodeDetector — бесплатно и за 0мс)
  async function detectQrCodeLocally(dataUrl) {
    if (!dataUrl || typeof window.BarcodeDetector !== "function") return [];
    try {
      const detector = new window.BarcodeDetector({ formats: ["qr_code"] });
      const img = await new Promise((resolve, reject) => {
        const el = new Image();
        el.onload = () => resolve(el);
        el.onerror = () => reject(new Error("img load fail"));
        el.src = dataUrl;
      });
      const codes = await detector.detect(img);
      return codes
        .map((c) => String(c && c.rawValue || "").trim())
        .filter(Boolean);
    } catch (_) {
      return [];
    }
  }

  // Парсер тегов [TEXT]...[/TEXT] и [TRANSLATION]...[/TRANSLATION] для F2 «Перевести / В текст»
  function parseOcrTextAndTranslation(rawText) {
    const src = String(rawText || "");
    const hasTags = /\[TEXT\]|\[TRANSLATION\]/i.test(src);
    if (!hasTags) return null;

    let originalText = "";
    let translatedText = "";

    const textFull = src.match(/\[TEXT\]\s*([\s\S]*?)\s*\[\/TEXT\]/i);
    if (textFull) {
      originalText = textFull[1].trim();
    } else {
      const textOpen = src.match(/\[TEXT\]\s*([\s\S]*?)(?=\[TRANSLATION\]|$)/i);
      if (textOpen) originalText = textOpen[1].trim();
    }

    const trFull = src.match(/\[TRANSLATION\]\s*([\s\S]*?)\s*\[\/TRANSLATION\]/i);
    if (trFull) {
      translatedText = trFull[1].trim();
    } else {
      const trOpen = src.match(/\[TRANSLATION\]\s*([\s\S]*)$/i);
      if (trOpen) translatedText = trOpen[1].trim();
    }

    if (/^(пусто|нет|-|—|\(пусто\))$/i.test(translatedText)) {
      translatedText = "";
    }
    return { originalText, translatedText };
  }

  function bindSmallCopyBtn(btn, textToCopy) {
    if (!btn) return;
    btn.addEventListener("click", (ev) => {
      ev.stopPropagation();
      const origHtml = btn.innerHTML;
      const done = () => {
        btn.classList.add("is-copied");
        btn.textContent = "✓ Скопировано";
        setTimeout(() => {
          btn.classList.remove("is-copied");
          btn.innerHTML = origHtml;
        }, 1200);
      };
      if (navigator.clipboard && navigator.clipboard.writeText) {
        navigator.clipboard.writeText(textToCopy).then(done).catch(() => {
          copyTextToClipboard(textToCopy, null);
          done();
        });
      } else {
        copyTextToClipboard(textToCopy, null);
        done();
      }
    });
  }

  const EXT_TR_META = {
    google: { btn: "Google", badge: "Google" },
    yandex: { btn: "Яндекс", badge: "Яндекс" },
    ai: { btn: "ИИ-перевод", badge: "ИИ-перевод" }
  };
  const EXT_TR_ORDER = ["google", "yandex", "ai"];

  function mountExtTranslationVariants({ containerEl, sourceText, initialGoogle = "", initialGoogleLang = "auto", initialAi = "", onUpdate = null }) {
    const cache = {
      google: initialGoogle ? String(initialGoogle).trim() : null,
      yandex: null,
      ai: initialAi ? String(initialAi).trim() : null
    };
    const langs = { google: initialGoogleLang || "auto", yandex: "auto", ai: "ai" };
    let activeEngine = "google";
    let loadingEngine = "";

    containerEl.innerHTML = `
      <div class="edge-tr-variants-bar">
        <span class="edge-tr-variants-lbl">Варианты перевода:</span>
        <div class="edge-tr-variants-btns"></div>
      </div>
      <div class="edge-tr-variants-body"></div>
    `;
    const btnsWrap = containerEl.querySelector(".edge-tr-variants-btns");
    const bodyOut = containerEl.querySelector(".edge-tr-variants-body");

    function renderBar() {
      const others = EXT_TR_ORDER.filter((k) => k !== activeEngine);
      btnsWrap.innerHTML = others.map((k) => {
        const cached = Boolean(cache[k]);
        const busy = loadingEngine === k;
        return `<button type="button" class="edge-tr-var-btn${cached ? " is-cached" : ""}" data-eng="${k}" ${loadingEngine ? "disabled" : ""} title="${cached ? "Уже загружено (переключение мгновенно, 0 ₽)" : (k === "ai" ? "Перевести с помощью ИИ" : "Перевести бесплатно (0 ₽)")}">${busy ? "⏳ " : (cached ? "✓ " : "")}${EXT_TR_META[k].btn}</button>`;
      }).join("");
      btnsWrap.querySelectorAll("[data-eng]").forEach((btn) => {
        btn.addEventListener("click", (ev) => {
          ev.stopPropagation();
          selectEngine(btn.dataset.eng);
        });
      });
    }

    function selectEngine(eng) {
      if (!EXT_TR_META[eng] || loadingEngine) return;
      if (cache[eng]) {
        activeEngine = eng;
        bodyOut.innerHTML = escapeHtml(cache[eng]).replace(/\n/g, "<br>");
        renderBar();
        if (onUpdate) onUpdate({ engine: eng, text: cache[eng], detectedLang: langs[eng] || "auto" });
        return;
      }
      if (!isExtensionContextValid()) {
        bodyOut.innerHTML = `<div class="error-text">Обновите вкладку для работы расширения.</div>`;
        return;
      }
      loadingEngine = eng;
      renderBar();
      bodyOut.innerHTML = `<div class="edge-chat-muted">Перевожу (${EXT_TR_META[eng].badge})...</div>`;
      chrome.runtime.sendMessage({ action: "translate", text: sourceText, provider: eng }, (res) => {
        loadingEngine = "";
        if (res && res.success && res.translation) {
          cache[eng] = res.translation;
          langs[eng] = res.detectedLang || "auto";
          activeEngine = eng;
          bodyOut.innerHTML = escapeHtml(res.translation).replace(/\n/g, "<br>");
          if (onUpdate) onUpdate({ engine: eng, text: res.translation, detectedLang: langs[eng] });
        } else {
          const errMsg = (res && res.error) || "Ошибка перевода";
          if (cache[activeEngine]) {
            bodyOut.innerHTML = `${escapeHtml(cache[activeEngine]).replace(/\n/g, "<br>")}<div class="error-text" style="margin-top:6px;font-size:11.5px;">${escapeHtml(errMsg)}</div>`;
          } else {
            bodyOut.innerHTML = `<div class="error-text">${escapeHtml(errMsg)}</div>`;
          }
        }
        renderBar();
      });
    }

    renderBar();
    selectEngine("google");
    return {
      getCurrentText: () => cache[activeEngine] || "",
      getActiveEngine: () => activeEngine
    };
  }

  function renderOcrTranslateBlocks(bubbleEl, rawText, isStreaming) {
    const parsed = parseOcrTextAndTranslation(rawText);
    const originalText = parsed ? parsed.originalText : (!isStreaming && !/не найден/i.test(String(rawText || "")) ? String(rawText || "").trim() : "");
    const aiPreTranslated = parsed ? parsed.translatedText : "";

    if (!originalText) {
      bubbleEl.innerHTML = isStreaming
        ? `<div class="edge-chat-muted">Распознаю текст<span class="edge-stream-cursor"></span></div>`
        : formatMarkdown(rawText, false);
      return true;
    }

    if (isStreaming) {
      bubbleEl.innerHTML = `
        <div class="edge-ocr-result-block">
          <div class="edge-ocr-result-head"><span class="edge-ocr-result-label">Текст</span></div>
          <div class="edge-ocr-result-text">${escapeHtml(originalText).replace(/\n/g, "<br>")}<span class="edge-stream-cursor"></span></div>
        </div>
      `;
      return true;
    }

    let currentTranslation = "";
    bubbleEl.innerHTML = `
      <div class="edge-ocr-result-block">
        <div class="edge-ocr-result-head">
          <span class="edge-ocr-result-label">Текст</span>
          <button type="button" class="edge-ocr-copy-chip js-ocr-cp-src">${COPY_ICON_SVG}<span>Копировать</span></button>
        </div>
        <div class="edge-ocr-result-text">${escapeHtml(originalText).replace(/\n/g, "<br>")}</div>
      </div>
      <div class="edge-ocr-result-block is-translation">
        <div class="edge-ocr-result-head">
          <span class="edge-ocr-result-label js-ocr-tr-lbl">Перевод · Google</span>
          <button type="button" class="edge-ocr-copy-chip js-ocr-cp-tr">${COPY_ICON_SVG}<span>Копировать</span></button>
        </div>
        <div class="edge-ocr-result-text js-ocr-tr-mount"></div>
      </div>
    `;

    const srcBtn = bubbleEl.querySelector(".js-ocr-cp-src");
    const trBtn = bubbleEl.querySelector(".js-ocr-cp-tr");
    const trLbl = bubbleEl.querySelector(".js-ocr-tr-lbl");
    const trMount = bubbleEl.querySelector(".js-ocr-tr-mount");
    if (srcBtn) bindSmallCopyBtn(srcBtn, originalText);
    if (trBtn) {
      trBtn.addEventListener("click", (ev) => {
        ev.stopPropagation();
        if (!currentTranslation) return;
        navigator.clipboard.writeText(currentTranslation);
        trBtn.classList.add("is-copied");
        trBtn.innerHTML = `<span>✓ Скопировано</span>`;
        setTimeout(() => {
          trBtn.classList.remove("is-copied");
          trBtn.innerHTML = `${COPY_ICON_SVG}<span>Копировать</span>`;
        }, 1100);
      });
    }

    mountExtTranslationVariants({
      containerEl: trMount,
      sourceText: originalText,
      initialAi: (aiPreTranslated && aiPreTranslated.toLowerCase() !== originalText.toLowerCase()) ? aiPreTranslated : "",
      onUpdate: ({ engine, text }) => {
        currentTranslation = text || "";
        if (trLbl) trLbl.textContent = `Перевод · ${EXT_TR_META[engine].badge}`;
      }
    });
    return true;
  }

  function normalizeExtractedLink(rawLine) {
    const cleaned = String(rawLine || "")
      .replace(/^[-*•\d.)\s]+/, "")
      .replace(/^[`"'«<(\[]+|[`"'»>)\],.;]+$/g, "")
      .trim();
    if (!cleaned) return null;

    // Если строка содержит markdown-ссылку [text](url)
    const mdMatch = cleaned.match(/\((https?:\/\/[^\s)]+)\)/i);
    const candidate = mdMatch ? mdMatch[1] : cleaned;

    if (/^(https?:\/\/|tg:\/\/|mailto:)/i.test(candidate)) {
      return { display: candidate, href: candidate, isUrl: true };
    }

    // Домен вида example.com/path, t.me/user, youtu.be/xxx, www.site.ru
    const domainRe = /^(?:www\.)?[a-zA-Zа-яА-Я0-9-]+(?:\.[a-zA-Zа-яА-Я0-9-]+)+(?:\/[^\s]*)?$/;
    if (domainRe.test(candidate) && !/\s/.test(candidate)) {
      return { display: candidate, href: `https://${candidate}`, isUrl: true };
    }

    return { display: candidate, href: "", isUrl: false };
  }

  function renderOcrLinkBlocks(bubbleEl, rawLinesOrText, isLocalQr = false) {
    const rawLines = Array.isArray(rawLinesOrText)
      ? rawLinesOrText
      : String(rawLinesOrText || "").split(/\r?\n/);

    const items = [];
    const seen = new Set();
    for (const line of rawLines) {
      const trimmed = String(line || "").trim();
      if (!trimmed || /не найден/i.test(trimmed)) continue;
      const norm = normalizeExtractedLink(trimmed);
      if (!norm || seen.has(norm.display)) continue;
      seen.add(norm.display);
      items.push(norm);
    }

    if (items.length === 0) {
      const msg = Array.isArray(rawLinesOrText)
        ? "Ссылка или QR-код не найдены."
        : (String(rawLinesOrText || "").trim() || "Ссылка или QR-код не найдены.");
      bubbleEl.innerHTML = `<div class="edge-chat-muted">${escapeHtml(msg)}</div>`;
      return;
    }

    bubbleEl.innerHTML = items
      .map((item, idx) => `
        <div class="edge-ocr-result-block edge-ocr-link-block">
          <div class="edge-ocr-result-head">
            <span class="edge-ocr-result-label">${isLocalQr ? "QR-код" : (item.isUrl ? "Ссылка" : "Текст")}</span>
            <div class="edge-ocr-link-actions">
              <button type="button" class="edge-ocr-copy-chip" data-link-copy="${idx}">${COPY_ICON_SVG}<span>Копировать</span></button>
              ${item.isUrl ? `<button type="button" class="edge-ocr-open-chip" data-link-open="${idx}">↗ Перейти</button>` : ""}
            </div>
          </div>
          ${item.isUrl
            ? `<a class="edge-ocr-link-anchor" href="${escapeHtml(item.href)}" data-link-open="${idx}" title="Открыть в новой вкладке">${escapeHtml(item.display)}</a>`
            : `<div class="edge-ocr-result-text">${escapeHtml(item.display).replace(/\n/g, "<br>")}</div>`
          }
        </div>
      `)
      .join("");

    bubbleEl.querySelectorAll("[data-link-copy]").forEach((btn) => {
      const item = items[Number(btn.dataset.linkCopy)];
      if (item) bindSmallCopyBtn(btn, item.href || item.display);
    });

    bubbleEl.querySelectorAll("[data-link-open]").forEach((el) => {
      el.addEventListener("click", (ev) => {
        ev.preventDefault();
        ev.stopPropagation();
        const item = items[Number(el.dataset.linkOpen)];
        if (!item || !item.href) return;
        if (isExtensionContextValid()) {
          chrome.runtime.sendMessage({ action: "openTab", url: item.href });
        } else {
          window.open(item.href, "_blank", "noopener");
        }
      });
    });
  }

  function captureAndTranslateRegion(selectionRect, releasePoint = null) {
    if (!isExtensionContextValid()) {
      fetchAndShowScreenAction("ocr_translate", null, selectionRect, "Расширение было обновлено — обновите эту страницу (F5), чтобы продолжить.", true);
      return;
    }

    chrome.runtime.sendMessage({ action: "captureVisibleTab" }, async (res) => {
      if (chrome.runtime.lastError || !res || !res.success || !res.dataUrl) {
        const errText = (chrome.runtime.lastError && chrome.runtime.lastError.message) ||
                        (res && res.error) ||
                        "Не удалось сделать снимок области экрана.";
        fetchAndShowScreenAction("ocr_translate", null, selectionRect, errText, false);
        return;
      }

      try {
        const croppedDataUrl = await cropImageDataUrl(res.dataUrl, selectionRect);
        showScreenRegionMenu(croppedDataUrl, selectionRect, releasePoint);
      } catch (err) {
        fetchAndShowScreenAction("ocr_translate", null, selectionRect, "Ошибка обработки изображения: " + (err.message || String(err)), false);
      }
    });
  }

  // Всплывающее меню выбора действия после выделения области экрана по F2 (всегда возле курсора)
  function showScreenRegionMenu(croppedDataUrl, selectionRect, releasePoint = null) {
    removeToolbarOnly();

    const inFullscreen = Boolean(document.fullscreenElement);
    const cx = releasePoint && typeof releasePoint.x === "number" ? releasePoint.x : selectionRect.right;
    const cy = releasePoint && typeof releasePoint.y === "number" ? releasePoint.y : selectionRect.bottom;
    const cursorAnchor = { left: cx, top: cy, right: cx, bottom: cy, width: 0, height: 0 };

    const menu = document.createElement("div");
    menu.className = "edge-quick-toolbar edge-ocr-action-menu";
    menu.innerHTML = `
      <div class="edge-qt-bal-bar" style="display:none;" title="Текущий баланс RouterAI">
        <span class="edge-qt-bal-dot"></span>
        <span class="edge-qt-bal-txt"></span>
      </div>
      <button class="edge-qt-action-btn edge-qt-explain-btn edge-f2-explain-btn" title="Объяснить выделенный фрагмент в чате DeepSeek">
        ${DEEPSEEK_SVG}
        <span class="edge-btn-text">Объяснить</span>
      </button>
      <button class="edge-qt-action-btn edge-qt-translate-btn edge-f2-translate-btn" title="Распознать текст и перевести с копированием">
        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
          <circle cx="12" cy="12" r="10"></circle>
          <line x1="2" y1="12" x2="22" y2="12"></line>
          <path d="M12 2a15.3 15.3 0 0 1 4 10 15.3 15.3 0 0 1-4 10 15.3 15.3 0 0 1-4-10 15.3 15.3 0 0 1 4-10z"></path>
        </svg>
        <span class="edge-btn-text">Перевести / В текст</span>
      </button>
      <button class="edge-qt-action-btn edge-f2-link-btn" title="Распознать ссылку или QR-код для перехода">
        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
          <path d="M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71"></path>
          <path d="M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71"></path>
        </svg>
        <span class="edge-btn-text">Перейти <span style="opacity:.65;font-size:11px;font-weight:400;">(ссылка / QR-код)</span></span>
      </button>
      <button class="edge-qt-action-btn edge-f2-details-btn" title="Показать все кнопки и ссылки сайта в выделенной области (бесплатно, без ИИ)">
        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
          <circle cx="12" cy="12" r="9"></circle>
          <circle cx="12" cy="12" r="3"></circle>
          <line x1="12" y1="2" x2="12" y2="5"></line>
          <line x1="12" y1="19" x2="12" y2="22"></line>
          <line x1="2" y1="12" x2="5" y2="12"></line>
          <line x1="19" y1="12" x2="22" y2="12"></line>
        </svg>
        <span class="edge-btn-text">Детали кнопки</span>
      </button>
    `;

    menu.addEventListener("mousedown", (ev) => {
      ev.preventDefault();
      ev.stopPropagation();
    });

    if (inFullscreen) {
      menu.style.position = "fixed";
    }

    toolbar = menu;
    const currentMenu = menu;

    const balBar = menu.querySelector(".edge-qt-bal-bar");
    const balTxt = balBar ? balBar.querySelector(".edge-qt-bal-txt") : null;
    const applyBalance = (val) => {
      if (!balBar || !balTxt || toolbar !== currentMenu) return;
      if (typeof val !== "number" || !isFinite(val)) return;
      const formatted = formatRouterBalance(val);
      balTxt.textContent = `Баланс: ${formatted}`;
      balBar.style.display = "flex";
      balBar.classList.toggle("is-low", val < 10);
      if (menu.isConnected) {
        placePopupSmart(menu, cursorAnchor, { isFixed: inFullscreen, gap: 10, pad: 10 });
      }
    };
    if (cachedRouterBalance !== null) applyBalance(cachedRouterBalance);
    getRouterBalanceAsync((val) => applyBalance(val));

    menu.querySelector(".edge-f2-explain-btn").addEventListener("click", (ev) => {
      ev.stopPropagation();
      fetchAndShowScreenAction("ocr_explain", croppedDataUrl, cursorAnchor, null, false);
    });

    menu.querySelector(".edge-f2-translate-btn").addEventListener("click", (ev) => {
      ev.stopPropagation();
      fetchAndShowScreenAction("ocr_translate", croppedDataUrl, cursorAnchor, null, false);
    });

    menu.querySelector(".edge-f2-link-btn").addEventListener("click", async (ev) => {
      ev.stopPropagation();
      removeToolbarOnly();
      const localQrValues = await detectQrCodeLocally(croppedDataUrl);
      if (localQrValues.length > 0) {
        fetchAndShowScreenAction("ocr_link", croppedDataUrl, cursorAnchor, null, false, localQrValues);
        return;
      }

      // Проверяем до ИИ-поиска, есть ли под рамкой кнопки/ссылки на сайте
      const domBundle = findAllClickableElementsInRect(selectionRect);
      if (domBundle && domBundle.found) {
        showF2ElementsPickerCard(domBundle, croppedDataUrl, cursorAnchor, "ocr_link");
        return;
      }

      fetchAndShowScreenAction("ocr_link", croppedDataUrl, cursorAnchor, null, false, null);
    });

    menu.querySelector(".edge-f2-details-btn").addEventListener("click", (ev) => {
      ev.stopPropagation();
      removeToolbarOnly();
      const domBundle = findAllClickableElementsInRect(selectionRect);
      showF2ElementsPickerCard(domBundle || { found: false, links: [], buttons: [], textUrls: [], totalCount: 0 }, croppedDataUrl, cursorAnchor, "ocr_elements");
    });

    // Показываем рамку выделенной области экрана, пока меню выбора открыто
    const frameEl = document.createElement("div");
    frameEl.className = "edge-ocr-pinned-frame";
    frameEl.style.width = `${Math.round(selectionRect.width)}px`;
    frameEl.style.height = `${Math.round(selectionRect.height)}px`;
    if (inFullscreen) {
      frameEl.style.position = "fixed";
      frameEl.style.top = `${Math.round(selectionRect.top)}px`;
      frameEl.style.left = `${Math.round(selectionRect.left)}px`;
    } else {
      frameEl.style.position = "absolute";
      frameEl.style.top = `${Math.round(window.scrollY + selectionRect.top)}px`;
      frameEl.style.left = `${Math.round(window.scrollX + selectionRect.left)}px`;
    }
    menu._linkedFrame = frameEl;

    const mountRoot = getMountRoot();
    mountRoot.appendChild(frameEl);
    mountRoot.appendChild(menu);
    placePopupSmart(menu, cursorAnchor, { isFixed: inFullscreen, gap: 10, pad: 10 });
    attachToolbarProximityFade(menu, cx, cy);
  }

  function fetchAndShowScreenAction(actionMode, croppedDataUrl, selectionRect, immediateError, needReload, preDecodedLinks = null) {
    removeToolbarOnly();
    enforceCardLimit();

    const modeMeta = {
      ocr_explain: {
        title: "DeepSeek · Объяснение с экрана",
        badgeTitle: "Объяснение выделенной области экрана (F2)",
        chips: [
          { label: "Объясни проще", prompt: "Объясни это ещё проще и понятнее" },
          { label: "Приведи пример", prompt: "Приведи простой и наглядный пример" },
          { label: "Только текст", prompt: "Выпиши только исходный текст с этого изображения без комментариев" }
        ],
        prompt: "Объясни простыми словами, что изображено или написано на этом фрагменте экрана.",
        showFooter: true
      },
      ocr_translate: {
        title: "Vektor AI · Текст и перевод",
        badgeTitle: "Распознавание и перевод выделенной области (F2)",
        chips: [
          { label: "Объясни смысл", prompt: "Объясни смысл этого текста подробнее и с контекстом" },
          { label: "Переведи дословно", prompt: "Сделай более буквальный перевод с разбором ключевых слов" }
        ],
        prompt: "Распознай весь текст на этом изображении строго в формате [TEXT]...[/TEXT] без перевода.",
        showFooter: true
      },
      ocr_link: {
        title: "Ссылка / QR-код",
        badgeTitle: "Распознавание ссылки или QR-кода (F2)",
        chips: [],
        prompt: "Извлеки все URL-ссылки, домены или содержимое QR-кода с этого изображения.",
        showFooter: false
      }
    }[actionMode] || {
      title: "DeepSeek · Перевод с экрана",
      badgeTitle: "Перевод выделенной области экрана (F2)",
      chips: [],
      prompt: "Распознай текст на этом изображении и переведи его на русский язык.",
      showFooter: true
    };

    const inFullscreen = Boolean(document.fullscreenElement);
    const cardEl = document.createElement("div");
    cardEl.className = "edge-quick-translate-card edge-explain-card";

    const chipsHtml = (actionMode === "ocr_explain"
      ? `<button type="button" class="edge-chat-chip edge-chat-chip-images" disabled title="Появится сразу после распознавания">${IMAGE_ICON_SVG}<span class="edge-chip-images-label">Показать изображения</span></button>`
      : "") + modeMeta.chips
      .map((c) => `<button type="button" class="edge-chat-chip" data-prompt="${escapeHtml(c.prompt)}">${escapeHtml(c.label)}</button>`)
      .join("");

    cardEl.innerHTML = `
      <div class="edge-qt-header" title="Перетащите, чтобы переместить карточку">
        <span class="edge-qt-badge deepseek" title="${escapeHtml(modeMeta.badgeTitle)}">
          <a class="edge-deepseek-link" href="https://chat.deepseek.com/" target="_blank" rel="noopener" title="Открыть chat.deepseek.com">
            ${DEEPSEEK_SVG}
          </a>
          <span class="edge-qt-badge-label">${escapeHtml(modeMeta.title)}</span>
        </span>
        <div class="edge-qt-header-actions">
          <button type="button" class="edge-gem-balance-pill edge-explain-balance-pill" style="display:none;" title="Баланс RouterAI · нажмите, чтобы обновить">
            <span class="edge-gem-balance-dot"></span>
            <span class="edge-gem-balance-val"></span>
            <span class="edge-gem-balance-delta" style="display:none;"></span>
          </button>
          <button class="edge-qt-icon-btn edge-qt-copy-result-btn" title="Копировать последний ответ" style="display:none;">
            ${COPY_ICON_SVG}
          </button>
          <button class="edge-qt-icon-btn edge-qt-pin-btn" title="Закрепить поверх прокрутки">
            ${PIN_ICON_SVG}
          </button>
          <button class="edge-qt-close" title="Закрыть">&times;</button>
        </div>
      </div>
      <div class="edge-chat-messages"></div>
      ${modeMeta.showFooter ? `
      <div class="edge-chat-footer">
        ${chipsHtml ? `<div class="edge-chat-chips">${chipsHtml}</div>` : ""}
        <div class="edge-chat-input-row">
          <input type="text" class="edge-chat-input" placeholder="Уточнить вопрос..." autocomplete="off" />
          <button type="button" class="edge-chat-send-btn" title="Отправить (Enter)">${SEND_ICON_SVG}</button>
        </div>
      </div>
      ` : ""}
    `;

    const cardCtx = {
      el: cardEl,
      pinned: inFullscreen,
      dragCleanup: null,
      chat: null
    };

    cardEl.addEventListener("mousedown", (ev) => ev.stopPropagation());
    cardEl.addEventListener("mouseup", (ev) => ev.stopPropagation());
    cardEl.addEventListener("click", (ev) => ev.stopPropagation());
    ["keydown", "keyup", "keypress"].forEach((evtName) => {
      cardEl.addEventListener(evtName, (ev) => {
        if (evtName === "keydown" && ev.key === "Escape") {
          closeCard(cardCtx);
        }
        ev.stopPropagation();
      });
    });

    const cardWidth = Math.min(430, window.innerWidth - 24);
    if (inFullscreen) {
      cardEl.style.position = "fixed";
      cardEl.classList.add("is-pinned");
      const pinBtn = cardEl.querySelector(".edge-qt-pin-btn");
      if (pinBtn) {
        pinBtn.classList.add("active");
        pinBtn.title = "Открепить (будет прокручиваться со страницей)";
      }
    }
    placePopupSmart(cardEl, selectionRect, {
      isFixed: inFullscreen,
      gap: 8,
      pad: 12,
      estWidth: cardWidth,
      estHeight: actionMode === "ocr_link" ? 210 : 340,
      avoidOverlap: !inFullscreen
    });

    const messagesEl = cardEl.querySelector(".edge-chat-messages");
    const copyBtn = cardEl.querySelector(".edge-qt-copy-result-btn");
    const closeBtn = cardEl.querySelector(".edge-qt-close");
    const chipsContainer = cardEl.querySelector(".edge-chat-chips");
    const chatInput = cardEl.querySelector(".edge-chat-input");
    const sendBtn = cardEl.querySelector(".edge-chat-send-btn");

    // Компактное превью захваченного фрагмента (клик увеличивает/уменьшает)
    if (croppedDataUrl) {
      const previewWrap = document.createElement("div");
      previewWrap.className = "edge-ocr-preview-wrap";
      previewWrap.title = "Нажмите, чтобы увеличить или свернуть превью";
      const previewImg = document.createElement("img");
      previewImg.className = "edge-ocr-preview-img";
      previewImg.src = croppedDataUrl;
      previewImg.alt = "Выделенный фрагмент";
      previewWrap.appendChild(previewImg);
      previewWrap.addEventListener("click", () => {
        previewWrap.classList.toggle("is-expanded");
      });
      messagesEl.appendChild(previewWrap);
    }

    cardCtx.chat = {
      originalText: "Фрагмент экрана",
      originalRect: selectionRect,
      mode: "api",
      streamMode: actionMode,
      messages: [],
      port: null,
      isStreaming: false,
      requestSeq: 0,
      activeRequestId: 0,
      activeBubble: null,
      activeRawText: "",
      lastAssistantText: "",
      safetyTimer: null,
      messagesEl,
      copyBtn,
      chipsContainer,
      chatInput,
      sendBtn
    };

    openCards.push(cardCtx);
    bringCardToFront(cardCtx);

    closeBtn.addEventListener("click", () => closeCard(cardCtx));
    attachCardWindowControls(cardCtx);
    attachLiveBalanceToCard(cardCtx);

    const deepseekLink = cardEl.querySelector(".edge-deepseek-link");
    if (deepseekLink) {
      deepseekLink.addEventListener("click", (ev) => {
        if (!ev.ctrlKey && !ev.metaKey && !ev.shiftKey && ev.button === 0) {
          ev.preventDefault();
          ev.stopPropagation();
          if (isExtensionContextValid()) {
            chrome.runtime.sendMessage({ action: "openTab", url: "https://chat.deepseek.com/" });
          } else {
            window.open("https://chat.deepseek.com/", "_blank", "noopener");
          }
        }
      });
    }

    copyBtn.addEventListener("click", () => {
      if (!cardCtx.chat || !cardCtx.chat.lastAssistantText) return;
      navigator.clipboard.writeText(cardCtx.chat.lastAssistantText).catch(() => {});
      copyBtn.innerHTML = "✓";
      setTimeout(() => {
        if (copyBtn) copyBtn.innerHTML = COPY_ICON_SVG;
      }, 1000);
    });

    if (chipsContainer) {
      const showImagesBtn = chipsContainer.querySelector(".edge-chat-chip-images");
      const showImagesLabel = showImagesBtn ? showImagesBtn.querySelector(".edge-chip-images-label") : null;
      if (showImagesBtn && showImagesLabel) {
        cardCtx.updateImagesBtnState = (galleryCtx) => {
          cardCtx.linkedGallery = galleryCtx || null;
          showImagesBtn.classList.remove("is-images-open", "is-images-restore");
          if (galleryCtx && openCards.includes(galleryCtx)) {
            showImagesLabel.textContent = "Изображения открыты";
            showImagesBtn.classList.add("is-images-open");
          } else if (galleryCtx && !galleryCtx._destroyed && galleryCtx.el) {
            showImagesLabel.textContent = "Вернуть картинки";
            showImagesBtn.classList.add("is-images-restore");
          } else {
            showImagesLabel.textContent = "Показать изображения";
          }
        };
        cardCtx.setDerivedImageQuery = (q) => {
          const clean = String(q || "").trim();
          if (!clean) return;
          cardCtx.derivedImageQuery = clean;
          showImagesBtn.disabled = false;
          showImagesBtn.title = `Показать изображения: ${clean}`;
        };
        showImagesBtn.addEventListener("click", (ev) => {
          ev.stopPropagation();
          const linked = cardCtx.linkedGallery;
          if (linked && openCards.includes(linked)) {
            bringCardToFront(linked);
            return;
          }
          if (linked && !linked._destroyed && linked.el) {
            restoreClosedCard(linked);
            return;
          }
          const q = cardCtx.derivedImageQuery || "";
          if (!q) return;
          openImageGalleryWindow(q, cardEl, selectionRect, cardCtx);
        });
      }

      chipsContainer.querySelectorAll(".edge-chat-chip[data-prompt]").forEach((chip) => {
        chip.addEventListener("click", () => {
          if (!cardCtx.chat || cardCtx.chat.isStreaming) return;
          const promptText = chip.dataset.prompt;
          const displayLabel = chip.textContent.trim();
          chip.remove();
          if (chipsContainer.children.length === 0) {
            chipsContainer.style.display = "none";
          }
          sendFollowUpMessage(cardCtx, promptText, displayLabel);
        });
      });
    }

    function handleInputSubmit() {
      if (!cardCtx.chat || !chatInput) return;
      if (cardCtx.chat.isStreaming) {
        abortActiveStream(cardCtx);
        return;
      }
      const q = chatInput.value.trim();
      if (!q) return;
      chatInput.value = "";
      sendFollowUpMessage(cardCtx, q, q);
    }

    if (sendBtn && chatInput) {
      sendBtn.addEventListener("click", handleInputSubmit);
      chatInput.addEventListener("keydown", (ev) => {
        if (ev.key === "Enter" && !ev.shiftKey) {
          ev.preventDefault();
          handleInputSubmit();
        }
      });
    }

    getMountRoot().appendChild(cardEl);

    if (immediateError || !croppedDataUrl) {
      const errBubble = document.createElement("div");
      errBubble.className = "edge-chat-msg edge-chat-msg-assistant edge-explain-body";
      messagesEl.appendChild(errBubble);
      cardCtx.chat.activeBubble = errBubble;
      handleTurnError(cardCtx, immediateError || "Не удалось получить изображение.", false, false, !!needReload);
      return;
    }

    // Если локальный QR-декодер уже мгновенно распознал ссылку — показываем сразу без траты баланса!
    if (actionMode === "ocr_link" && Array.isArray(preDecodedLinks) && preDecodedLinks.length > 0) {
      const qrBubble = document.createElement("div");
      qrBubble.className = "edge-chat-msg edge-chat-msg-assistant edge-explain-body";
      renderOcrLinkBlocks(qrBubble, preDecodedLinks, true);
      messagesEl.appendChild(qrBubble);
      cardCtx.chat.lastAssistantText = preDecodedLinks.join("\n");
      copyBtn.style.display = "flex";
      return;
    }

    const multimodalPrompt = [
      {
        type: "text",
        text: modeMeta.prompt
      },
      {
        type: "image_url",
        image_url: { url: croppedDataUrl }
      }
    ];
    runChatTurn(cardCtx, multimodalPrompt, null);
  }

  // ==================== GEMINI PAGE AGENT ПО F8 (ВЗАИМОДЕЙСТВИЕ С САЙТОМ) ====================

  const agentHiddenElements = [];
  const agentInjectedStyles = [];

  function revertAgentPageMods() {
    let reverted = 0;
    while (agentHiddenElements.length > 0) {
      const item = agentHiddenElements.pop();
      if (item && item.el && item.el.isConnected) {
        item.el.style.display = item.prevDisplay;
        reverted++;
      }
    }
    while (agentInjectedStyles.length > 0) {
      const st = agentInjectedStyles.pop();
      if (st && st.isConnected) {
        st.remove();
        reverted++;
      }
    }
    return reverted;
  }

  function isOwnExtensionNode(el) {
    if (!el || el.nodeType !== 1) return false;
    return Boolean(el.closest(
      ".edge-quick-translate-card, .edge-quick-toolbar, .edge-ocr-overlay, .edge-ambient-dock, .edge-undo-close-orb, .edge-inspect-banner, .edge-inspect-hover-box"
    ));
  }

  // Извлечение URL назначения и ключевых данных из DOM-элемента (включая родительские <a>/<form>, data-*, onclick)
  function extractElementInspectData(el) {
    if (!el || el.nodeType !== 1) return null;
    const tag = el.tagName.toLowerCase();
    const idAttr = (el.id || "").trim();
    const classList = typeof el.className === "string"
      ? el.className.trim().split(/\s+/).filter((c) => c && !c.startsWith("edge-")).slice(0, 3)
      : [];
    const selector = tag + (idAttr ? `#${idAttr}` : "") + (classList.length ? `.${classList.join(".")}` : "");

    const resolveUrl = (raw) => {
      const s = String(raw || "").trim();
      if (!s || s === "#" || /^javascript:/i.test(s)) return "";
      try {
        return new URL(s, window.location.href).href;
      } catch (_) {
        return s;
      }
    };

    let targetUrl = "";
    const closestLink = el.closest("a[href]");
    const closestForm = el.closest("form[action]");
    const onclickAttr = el.getAttribute("onclick") || (el.closest("[onclick]") ? el.closest("[onclick]").getAttribute("onclick") : "") || "";
    const onclickUrlMatch = onclickAttr.match(/(?:https?:\/\/|\/[a-zA-Z0-9_\-./?=&%#]+)[^\s'"`)]*/i);

    const urlCandidates = [
      el.getAttribute("href"),
      closestLink ? closestLink.getAttribute("href") : "",
      el.getAttribute("formaction"),
      el.getAttribute("data-href"),
      el.getAttribute("data-url"),
      el.getAttribute("data-link"),
      el.getAttribute("data-redirect"),
      el.getAttribute("src"),
      closestForm ? closestForm.getAttribute("action") : "",
      onclickUrlMatch ? onclickUrlMatch[0] : ""
    ];
    for (const c of urlCandidates) {
      const resolved = resolveUrl(c);
      if (resolved) {
        targetUrl = resolved;
        break;
      }
    }

    const rawVal =
      (typeof el.value === "string" && el.value.trim()) ||
      (el.innerText || el.textContent || "").replace(/\s+/g, " ").trim() ||
      (el.getAttribute("aria-label") || "").trim() ||
      (el.getAttribute("alt") || "").trim() ||
      (el.getAttribute("title") || "").trim() ||
      (el.getAttribute("placeholder") || "").trim();

    let outerHtml = "";
    try {
      outerHtml = (el.outerHTML || "").replace(/\s+/g, " ").trim();
      if (outerHtml.length > 1200) outerHtml = outerHtml.slice(0, 1199) + "…";
    } catch (_) {}

    return {
      tag,
      selector,
      targetUrl,
      valueText: rawVal.slice(0, 600),
      onclickAttr: onclickAttr.trim().slice(0, 260),
      outerHtml
    };
  }

  // ==================== ИНСПЕКТОР ЭЛЕМЕНТОВ САЙТА (ДО 3 ОКОН FIFO) ====================
  const MAX_INSPECTOR_CARDS = 3;
  const inspectorCards = [];
  let inspectorActive = false;
  let inspectorBannerEl = null;
  let inspectorHoverBoxEl = null;
  let inspectorHoverLabelEl = null;
  let lastInspectorClickAt = 0;

  function syncInspectorButtons() {
    document.querySelectorAll(".edge-gem-inspect-btn").forEach((btn) => {
      btn.classList.toggle("active", inspectorActive);
      btn.title = inspectorActive
        ? "Выключить режим анализа элементов (Esc)"
        : "Анализ элемента на сайте (клик по любому элементу покажет ссылку, значение и HTML)";
    });
  }

  function stopElementInspector() {
    if (!inspectorActive) return;
    inspectorActive = false;
    window.removeEventListener("mousemove", onInspectorMouseMove, true);
    window.removeEventListener("mousedown", onInspectorBlockEvent, true);
    window.removeEventListener("pointerdown", onInspectorBlockEvent, true);
    window.removeEventListener("click", onInspectorClick, true);
    if (inspectorBannerEl) { inspectorBannerEl.remove(); inspectorBannerEl = null; }
    if (inspectorHoverBoxEl) { inspectorHoverBoxEl.remove(); inspectorHoverBoxEl = null; inspectorHoverLabelEl = null; }
    document.documentElement.classList.remove("edge-inspector-cursor");
    syncInspectorButtons();
  }

  function onInspectorMouseMove(ev) {
    if (!inspectorActive || !inspectorHoverBoxEl) return;
    const target = document.elementFromPoint(ev.clientX, ev.clientY);
    if (!target || isOwnExtensionNode(target) || target === document.documentElement || target === document.body) {
      inspectorHoverBoxEl.style.display = "none";
      return;
    }
    const r = target.getBoundingClientRect();
    if (r.width < 2 || r.height < 2) {
      inspectorHoverBoxEl.style.display = "none";
      return;
    }
    inspectorHoverBoxEl.style.display = "block";
    inspectorHoverBoxEl.style.top = `${Math.round(r.top)}px`;
    inspectorHoverBoxEl.style.left = `${Math.round(r.left)}px`;
    inspectorHoverBoxEl.style.width = `${Math.round(r.width)}px`;
    inspectorHoverBoxEl.style.height = `${Math.round(r.height)}px`;

    if (inspectorHoverLabelEl) {
      const info = extractElementInspectData(target);
      const shortUrl = info && info.targetUrl ? ` → ${info.targetUrl.slice(0, 48)}` : "";
      inspectorHoverLabelEl.textContent = info ? `${info.selector}${shortUrl}` : target.tagName.toLowerCase();
      inspectorHoverLabelEl.style.top = r.top < 26 ? `${Math.round(r.height + 4)}px` : "-24px";
    }
  }

  function onInspectorBlockEvent(ev) {
    if (!inspectorActive) return;
    if (isOwnExtensionNode(ev.target)) return;
    ev.preventDefault();
    ev.stopPropagation();
  }

  function onInspectorClick(ev) {
    if (!inspectorActive) return;
    if (isOwnExtensionNode(ev.target)) return;
    ev.preventDefault();
    ev.stopPropagation();

    // Защита от автокликера: минимум 80мс между окнами + строгий FIFO лимит в 3 окна
    const now = Date.now();
    if (now - lastInspectorClickAt < 80) return;
    lastInspectorClickAt = now;

    const target = document.elementFromPoint(ev.clientX, ev.clientY) || ev.target;
    if (!target || isOwnExtensionNode(target)) return;
    // Отжимаем кнопку «🎯 Элемент» сразу после выбора элемента на сайте
    stopElementInspector();
    openElementInspectorCard(target, { x: ev.clientX, y: ev.clientY });
  }

  function startElementInspector() {
    if (inspectorActive) return;
    removeToolbarOnly();
    inspectorActive = true;

    const banner = document.createElement("div");
    banner.className = "edge-inspect-banner";
    banner.innerHTML = `
      <span class="edge-ocr-hint-badge">🎯 Анализ</span>
      <span>Нажмите на любой элемент сайта</span>
      <button type="button" class="edge-inspect-exit-btn">✕ Выйти</button>
    `;
    banner.querySelector(".edge-inspect-exit-btn").addEventListener("click", (ev) => {
      ev.stopPropagation();
      stopElementInspector();
    });

    const hoverBox = document.createElement("div");
    hoverBox.className = "edge-inspect-hover-box";
    hoverBox.style.display = "none";
    const hoverLbl = document.createElement("span");
    hoverLbl.className = "edge-inspect-hover-label";
    hoverBox.appendChild(hoverLbl);

    inspectorBannerEl = banner;
    inspectorHoverBoxEl = hoverBox;
    inspectorHoverLabelEl = hoverLbl;

    const root = getMountRoot();
    root.appendChild(hoverBox);
    root.appendChild(banner);
    document.documentElement.classList.add("edge-inspector-cursor");

    window.addEventListener("mousemove", onInspectorMouseMove, true);
    window.addEventListener("mousedown", onInspectorBlockEvent, true);
    window.addEventListener("pointerdown", onInspectorBlockEvent, true);
    window.addEventListener("click", onInspectorClick, true);
    syncInspectorButtons();
  }

  function toggleElementInspector() {
    if (inspectorActive) stopElementInspector();
    else startElementInspector();
  }

  // Постоянное хранилище изначального состояния элементов сайта (до любых правок пользователя в этой вкладке)
  const pageElementOriginals = new Map(); // origId -> { outerHtml, isForm, value, linkAttr, linkVal, downloadAttr }
  let pageOrigSeq = 0;

  function ensureOriginalElementSnapshot(el) {
    if (!el || el.nodeType !== 1) return null;
    let origId = el.getAttribute("data-edge-orig-id") || "";
    if (origId && pageElementOriginals.has(origId)) {
      return { origId, snap: pageElementOriginals.get(origId) };
    }
    origId = `orig_${++pageOrigSeq}_${Math.random().toString(36).slice(2, 6)}`;
    const isForm = el.tagName === "INPUT" || el.tagName === "TEXTAREA";
    const holder = findEditableLinkHolder(el);
    const snap = {
      outerHtml: cleanOuterHtmlForDisplay(el),
      isForm,
      value: isForm ? String(el.value || "") : null,
      linkAttr: holder ? holder.attr : "",
      linkVal: holder ? holder.val : "",
      downloadAttr: holder && holder.el && holder.el.hasAttribute("download") ? holder.el.getAttribute("download") : null
    };
    try { el.setAttribute("data-edge-orig-id", origId); } catch (_) {}
    pageElementOriginals.set(origId, snap);
    return { origId, snap };
  }

  function restoreElementToSiteOriginal(el) {
    if (!el || !el.isConnected) return el;
    const origId = el.getAttribute("data-edge-orig-id") || "";
    const snap = origId ? pageElementOriginals.get(origId) : null;
    if (!snap || !snap.outerHtml) return el;

    const clickId = el.getAttribute("data-edge-f2-click-id") || "";
    const tpl = document.createElement("template");
    tpl.innerHTML = snap.outerHtml.trim();
    const restored = tpl.content.firstElementChild;
    if (!restored) return el;

    if (origId) restored.setAttribute("data-edge-orig-id", origId);
    if (clickId) restored.setAttribute("data-edge-f2-click-id", clickId);
    el.replaceWith(restored);

    if (snap.isForm && snap.value !== null) {
      restored.value = snap.value;
      restored.dispatchEvent(new Event("input", { bubbles: true }));
      restored.dispatchEvent(new Event("change", { bubbles: true }));
    }
    return restored;
  }

  function applyElementTextLive(el, newText) {
    if (!el) return;
    if (el.tagName === "INPUT" || el.tagName === "TEXTAREA") {
      el.value = newText;
      el.dispatchEvent(new Event("input", { bubbles: true }));
      el.dispatchEvent(new Event("change", { bubbles: true }));
      return;
    }
    const textNodes = [];
    const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT, null);
    let n;
    while ((n = walker.nextNode())) {
      if (n.nodeValue && n.nodeValue.trim()) textNodes.push(n);
    }
    if (textNodes.length === 1) {
      textNodes[0].nodeValue = newText;
    } else if (textNodes.length > 1 && el.querySelector("svg, img, i")) {
      textNodes[0].nodeValue = newText;
      for (let i = 1; i < textNodes.length; i++) textNodes[i].nodeValue = "";
    } else {
      el.textContent = newText;
    }
  }

  function findEditableLinkHolder(el) {
    if (!el) return null;
    const attrs = ["href", "src", "data", "download", "formaction", "data-href", "data-url", "data-link"];
    for (const a of attrs) {
      if (el.hasAttribute && el.hasAttribute(a)) return { el, attr: a, val: el.getAttribute(a) || "" };
    }
    const anc = el.closest ? el.closest("a[href], [data-href], [data-url], [formaction]") : null;
    if (anc) {
      for (const a of ["href", "formaction", "data-href", "data-url"]) {
        if (anc.hasAttribute(a)) return { el: anc, attr: a, val: anc.getAttribute(a) || "" };
      }
    }
    return null;
  }

  function cleanOuterHtmlForDisplay(el) {
    if (!el) return "";
    try {
      const clone = el.cloneNode(true);
      if (clone.removeAttribute) {
        clone.removeAttribute("data-edge-f2-click-id");
        clone.removeAttribute("data-edge-orig-id");
      }
      if (clone.querySelectorAll) {
        clone.querySelectorAll("[data-edge-f2-click-id]").forEach((n) => n.removeAttribute("data-edge-f2-click-id"));
        clone.querySelectorAll("[data-edge-orig-id]").forEach((n) => n.removeAttribute("data-edge-orig-id"));
      }
      const s = (clone.outerHTML || "").replace(/\s+/g, " ").trim();
      return s.length > 1200 ? s.slice(0, 1199) + "…" : s;
    } catch (_) {
      return "";
    }
  }

  function editF2InspectedElement({ clickId, mode = "fields", text, linkVal, html }) {
    if (!clickId) return { ok: false, error: "Не указан элемент" };
    let el = null;
    try {
      el = document.querySelector(`[data-edge-f2-click-id="${CSS.escape(String(clickId))}"]`);
    } catch (_) {}
    if (!el || !el.isConnected) {
      return { ok: false, error: "Элемент больше не найден на странице (возможно, вкладка обновилась)." };
    }

    const origMeta = ensureOriginalElementSnapshot(el);
    const origId = origMeta ? origMeta.origId : "";

    let activeEl = el;
    if (mode === "reset") {
      activeEl = restoreElementToSiteOriginal(el);
    } else if (mode === "html" && typeof html === "string" && html.trim()) {
      const tpl = document.createElement("template");
      tpl.innerHTML = html.trim();
      const nextEl = tpl.content.firstElementChild;
      if (!nextEl) return { ok: false, error: "Некорректный HTML-код элемента." };
      nextEl.setAttribute("data-edge-f2-click-id", clickId);
      if (origId) nextEl.setAttribute("data-edge-orig-id", origId);
      el.replaceWith(nextEl);
      activeEl = nextEl;
    } else {
      if (typeof text === "string") {
        applyElementTextLive(activeEl, text);
      }
      if (typeof linkVal === "string") {
        const holder = findEditableLinkHolder(activeEl);
        const trimmed = linkVal.trim();
        if (holder && holder.el) {
          holder.el.setAttribute(holder.attr, trimmed);
          if (holder.attr === "href" && holder.el.hasAttribute("download") && trimmed) {
            const fname = trimmed.split(/[\\/]/).pop().split("?")[0];
            if (fname) holder.el.setAttribute("download", fname);
          }
        } else if (trimmed && activeEl.tagName === "A") {
          activeEl.setAttribute("href", trimmed);
        }
      }
    }

    const updatedInfo = extractElementInspectData(activeEl) || {};
    const updatedHolder = findEditableLinkHolder(activeEl);
    return {
      ok: true,
      label: (updatedInfo.valueText || activeEl.getAttribute("aria-label") || activeEl.getAttribute("title") || updatedInfo.tag || "").trim().slice(0, 90),
      url: updatedInfo.targetUrl || "",
      rawLinkVal: updatedHolder ? updatedHolder.val : "",
      linkAttr: updatedHolder ? updatedHolder.attr : "",
      selector: updatedInfo.selector || "",
      outerHtml: cleanOuterHtmlForDisplay(activeEl)
    };
  }

  // Поиск ВСЕХ кликабельных ссылок, кнопок и текстовых URL в выделенной области F2 (с разделением по типам)
  function findAllClickableElementsInRect(selRect) {
    if (!selRect || selRect.width < 4 || selRect.height < 4) {
      return { found: false, links: [], buttons: [], textUrls: [], totalCount: 0 };
    }
    const selRight = selRect.left + selRect.width;
    const selBottom = selRect.top + selRect.height;

    const clickableSelector =
      'a[href], button, [role="button"], [role="link"], input[type="button"], input[type="submit"], area[href], [onclick], [data-href], [data-url], [data-link], [formaction]';

    const candidates = new Set();

    // 1. Сетка 3x3 через elementsFromPoint
    const fracs = [0.2, 0.5, 0.8];
    for (const fx of fracs) {
      for (const fy of fracs) {
        const px = selRect.left + selRect.width * fx;
        const py = selRect.top + selRect.height * fy;
        if (px < 0 || py < 0 || px > window.innerWidth || py > window.innerHeight) continue;
        let els = [];
        try { els = document.elementsFromPoint(px, py) || []; } catch (_) {}
        for (const rawEl of els) {
          if (!rawEl || isOwnExtensionNode(rawEl)) continue;
          const c = rawEl.closest ? rawEl.closest(clickableSelector) : null;
          if (c && !isOwnExtensionNode(c)) candidates.add(c);
        }
      }
    }

    // 2. Все видимые ссылки/кнопки, пересекающиеся с рамкой F2
    try {
      const all = document.querySelectorAll(clickableSelector);
      for (let i = 0; i < all.length; i++) {
        const el = all[i];
        if (!el || isOwnExtensionNode(el)) continue;
        const r = el.getBoundingClientRect();
        if (r.width < 2 || r.height < 2) continue;
        if (r.right < selRect.left || r.left > selRight || r.bottom < selRect.top || r.top > selBottom) continue;
        candidates.add(el);
      }
    } catch (_) {}

    const rawItems = [];
    const seenKeys = new Set();

    for (const candidate of candidates) {
      const r = candidate.getBoundingClientRect();
      if (r.width < 2 || r.height < 2) continue;
      if (r.width > window.innerWidth * 0.85 && r.height > window.innerHeight * 0.6) continue;
      try {
        const cs = window.getComputedStyle(candidate);
        if (cs.visibility === "hidden" || cs.display === "none" || parseFloat(cs.opacity) === 0) continue;
      } catch (_) {}

      const ix = Math.max(0, Math.min(r.right, selRight) - Math.max(r.left, selRect.left));
      const iy = Math.max(0, Math.min(r.bottom, selBottom) - Math.max(r.top, selRect.top));
      const interArea = ix * iy;
      const elArea = Math.max(1, r.width * r.height);
      // Отсекаем случайные касания соседних кнопок краем рамки
      if (interArea < 16 && interArea / elArea < 0.22) continue;
      if (interArea / elArea < 0.14 && interArea < 120) continue;

      const info = extractElementInspectData(candidate);
      if (!info) continue;
      const label = (
        info.valueText ||
        candidate.getAttribute("aria-label") ||
        candidate.getAttribute("title") ||
        info.tag
      ).replace(/\s+/g, " ").trim().slice(0, 90);
      const url = info.targetUrl || "";
      const dedupKey = `${url}|${label.toLowerCase()}`;
      if (seenKeys.has(dedupKey)) continue;
      seenKeys.add(dedupKey);

      let clickId = "";
      const cleanHtml = cleanOuterHtmlForDisplay(candidate);
      const linkHolder = findEditableLinkHolder(candidate);
      try {
        ensureOriginalElementSnapshot(candidate);
        clickId = candidate.getAttribute("data-edge-f2-click-id") || `f2c_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
        candidate.setAttribute("data-edge-f2-click-id", clickId);
      } catch (_) {}

      rawItems.push({
        el: candidate,
        label,
        url,
        rawLinkVal: linkHolder ? linkHolder.val : "",
        linkAttr: linkHolder ? linkHolder.attr : "",
        tag: info.tag,
        selector: info.selector,
        outerHtml: cleanHtml.slice(0, 700),
        clickId,
        kind: url ? "link" : "button",
        top: Math.round(r.top),
        left: Math.round(r.left)
      });
    }

    // Сортируем в естественном порядке чтения: сверху вниз, слева направо
    const readingSort = (a, b) => (Math.abs(a.top - b.top) > 10 ? a.top - b.top : a.left - b.left);
    const links = rawItems.filter((x) => x.kind === "link").sort(readingSort).slice(0, 50);
    const buttons = rawItems.filter((x) => x.kind === "button").sort(readingSort).slice(0, 50);

    // 3. Отдельно ищем явные текстовые ссылки (https://..., t.me/..., www....), если они написаны текстом в рамке
    const linkUrlSet = new Set(links.map((l) => l.url));
    const textUrls = [];
    const seenTextUrls = new Set();
    try {
      const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT, null);
      let tn;
      let checked = 0;
      while ((tn = walker.nextNode()) && checked < 2500) {
        const val = tn.nodeValue;
        if (!val || val.length < 7 || (!val.includes(".") && !val.includes("://"))) continue;
        const parent = tn.parentElement;
        if (!parent || isOwnExtensionNode(parent)) continue;
        checked++;
        const pr = parent.getBoundingClientRect();
        if (pr.width < 2 || pr.height < 2) continue;
        if (pr.right < selRect.left || pr.left > selRight || pr.bottom < selRect.top || pr.top > selBottom) continue;
        const matches = val.match(/(?:https?:\/\/|www\.|t\.me\/)[^\s"'<>)\]]+/gi) || [];
        for (const rawU of matches) {
          const clean = rawU.replace(/[.,;:!?]+$/, "");
          const full = /^https?:\/\//i.test(clean) ? clean : `https://${clean}`;
          if (linkUrlSet.has(full) || seenTextUrls.has(full)) continue;
          seenTextUrls.add(full);
          textUrls.push({ url: full, display: clean });
          if (textUrls.length >= 20) break;
        }
        if (textUrls.length >= 20) break;
      }
    } catch (_) {}

    const totalCount = links.length + buttons.length + textUrls.length;
    const primary = links[0] || buttons[0] || null;
    return {
      found: totalCount > 0,
      links,
      buttons,
      textUrls,
      totalCount,
      label: primary ? primary.label : "",
      url: primary ? primary.url : (textUrls[0] ? textUrls[0].url : ""),
      clickId: primary ? primary.clickId : ""
    };
  }

  // Преобразование экранных DIP-координат Desktop F2 в координаты вьюпорта активной вкладки браузера
  function inspectScreenRectFromDesktop(screenRect, osScale = 1) {
    if (!screenRect || screenRect.width < 4 || screenRect.height < 4) return { found: false };
    if (document.visibilityState !== "visible") return { found: false };

    const safeOsScale = (typeof osScale === "number" && osScale > 0.2 && osScale < 6) ? osScale : 1;
    const dpr = window.devicePixelRatio || 1;
    const pageZoom = Math.max(0.25, Math.min(5, dpr / safeOsScale));

    const innerWDip = window.innerWidth * pageZoom;
    const innerHDip = window.innerHeight * pageZoom;
    const rawSideBorder = Math.round((window.outerWidth - innerWDip) / 2);
    const frameBorderDip = rawSideBorder >= 0 && rawSideBorder <= 16 ? rawSideBorder : 0;

    const vpLeftDip = window.screenX + frameBorderDip;
    const vpTopDip = window.screenY + Math.max(0, window.outerHeight - innerHDip - frameBorderDip);

    const selRect = {
      left: (screenRect.x - vpLeftDip) / pageZoom,
      top: (screenRect.y - vpTopDip) / pageZoom,
      width: screenRect.width / pageZoom,
      height: screenRect.height / pageZoom
    };

    if (
      selRect.left + selRect.width < 0 ||
      selRect.top + selRect.height < 0 ||
      selRect.left > window.innerWidth ||
      selRect.top > window.innerHeight
    ) {
      return { found: false };
    }

    const bundle = findAllClickableElementsInRect(selRect);
    if (!bundle || !bundle.found) return { found: false, links: [], buttons: [], textUrls: [], totalCount: 0 };

    // Сериализуем без DOM-ссылок el для передачи по JSON через мост
    const stripEl = ({ el, ...rest }) => rest;
    return {
      found: true,
      links: bundle.links.map(stripEl),
      buttons: bundle.buttons.map(stripEl),
      textUrls: bundle.textUrls,
      totalCount: bundle.totalCount,
      label: bundle.label,
      url: bundle.url,
      clickId: bundle.clickId,
      pageUrl: window.location.href
    };
  }

  function showF2ElementsPickerCard(bundle, croppedDataUrl, cursorAnchor, mode = "ocr_elements") {
    enforceCardLimit();
    const cardEl = document.createElement("div");
    cardEl.className = "edge-quick-translate-card edge-explain-card edge-inspector-card";
    cardEl.tabIndex = -1;

    const links = Array.isArray(bundle && bundle.links) ? bundle.links : [];
    const buttons = Array.isArray(bundle && bundle.buttons) ? bundle.buttons : [];
    const textUrls = Array.isArray(bundle && bundle.textUrls) ? bundle.textUrls : [];
    const total = links.length + buttons.length + textUrls.length;
    const isLinkAskMode = mode === "ocr_link";

    const renderListRows = (filterText = "") => {
      const q = filterText.trim().toLowerCase();
      const match = (s) => !q || String(s || "").toLowerCase().includes(q);
      const fLinks = links.filter((x) => match(x.label) || match(x.url));
      const fBtns = buttons.filter((x) => match(x.label) || match(x.selector));
      const fTextUrls = textUrls.filter((x) => match(x.url) || match(x.display));
      let html = "";

      if (fTextUrls.length) {
        html += `<div class="edge-ocr-result-block edge-ocr-link-block">
          <div class="edge-ocr-result-head"><span class="edge-ocr-result-label">🌐 Ссылки в тексте (${fTextUrls.length})</span></div>
          <div style="display:flex;flex-direction:column;gap:5px;">
            ${fTextUrls.map((u, i) => `
              <div style="display:flex;align-items:center;gap:6px;justify-content:space-between;padding:4px 6px;border-radius:7px;background:rgba(16,185,129,0.08);border:1px solid rgba(52,211,153,0.22);">
                <a class="edge-ocr-link-anchor" data-tu-go="${i}" href="${escapeHtml(u.url)}" style="font-size:11.5px;flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${escapeHtml(u.display)}</a>
                <button type="button" class="edge-ocr-copy-chip" data-tu-cp="${i}" style="white-space:nowrap;flex-shrink:0;">Копировать</button>
              </div>
            `).join("")}
          </div>
        </div>`;
      }

      if (fLinks.length) {
        html += `<div class="edge-ocr-result-block edge-ocr-link-block">
          <div class="edge-ocr-result-head"><span class="edge-ocr-result-label">🔗 Ссылки / кнопки с переходом (${fLinks.length})</span></div>
          <div style="display:flex;flex-direction:column;gap:6px;">
            ${fLinks.map((it, i) => `
              <div style="padding:6px 8px;border-radius:8px;background:rgba(255,255,255,0.04);border:1px solid rgba(255,255,255,0.09);display:flex;flex-direction:column;gap:4px;">
                <div style="display:flex;align-items:center;justify-content:space-between;gap:6px;">
                  <span style="font-size:12.5px;font-weight:600;color:#f1f5f9;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;" title="${escapeHtml(it.label)}">${escapeHtml(it.label || it.selector)}</span>
                  <div style="display:flex;gap:4px;flex-shrink:0;">
                    <button type="button" class="edge-ocr-copy-chip" data-lk-cp="${i}" style="white-space:nowrap;">Копировать</button>
                    <button type="button" class="edge-ocr-open-chip" data-lk-go="${i}" style="white-space:nowrap;">↗ Перейти</button>
                  </div>
                </div>
                <a class="edge-ocr-link-anchor" data-lk-go="${i}" href="${escapeHtml(it.url)}" style="font-size:11px;opacity:.9;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${escapeHtml(it.url)}</a>
              </div>
            `).join("")}
          </div>
        </div>`;
      }

      if (fBtns.length) {
        html += `<div class="edge-ocr-result-block">
          <div class="edge-ocr-result-head"><span class="edge-ocr-result-label">🖱 Кнопки без ссылки (${fBtns.length})</span></div>
          <div style="display:flex;flex-direction:column;gap:5px;">
            ${fBtns.map((it, i) => `
              <div style="padding:6px 8px;border-radius:8px;background:rgba(255,255,255,0.04);border:1px solid rgba(255,255,255,0.09);display:flex;align-items:center;justify-content:space-between;gap:6px;">
                <span style="font-size:12px;color:#e2e8f0;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;" title="${escapeHtml(it.selector)}">${escapeHtml(it.label || it.selector)}</span>
                <button type="button" class="edge-insp-apply-btn" data-bt-click="${i}" style="white-space:nowrap;flex-shrink:0;padding:3px 9px;font-size:11px;">🖱 Нажать</button>
              </div>
            `).join("")}
          </div>
        </div>`;
      }

      if (!html) {
        html = `<div class="edge-ocr-result-block"><div class="edge-ocr-result-text">Кнопок или ссылок сайта в выделенной области не найдено.</div></div>`;
      }
      return { html, fLinks, fBtns, fTextUrls };
    };

    cardEl.innerHTML = `
      <div class="edge-qt-header" title="Перетащите, чтобы переместить окно">
        <span class="edge-qt-badge images">
          <span>${isLinkAskMode ? "🔗" : "🎯"}</span>
          <span class="edge-qt-badge-label">${isLinkAskMode ? `Выбор до ИИ-поиска (${total})` : `Детали кнопок (${total})`}</span>
        </span>
        <div class="edge-qt-header-actions">
          <button type="button" class="edge-qt-close" title="Закрыть">&times;</button>
        </div>
      </div>
      ${isLinkAskMode && total > 0 ? `
        <div style="font-size:11.5px;color:#cbd5e1;margin-bottom:6px;line-height:1.38;">
          До запуска ИИ-поиска найдены элементы сайта (${total}). Выберите нужный ниже или запустите поиск QR/ссылки по фото:
        </div>
      ` : ""}
      ${total > 6 ? `<input type="text" class="edge-insp-edit-input edge-f2el-search" placeholder="🔎 Фильтр по названию или ссылке..." style="margin-bottom:6px;" />` : ""}
      <div class="edge-inspector-body edge-f2el-list"></div>
      <div class="edge-inspector-footer" style="flex-wrap:wrap;justify-content:flex-start;">
        <button type="button" class="edge-insp-reset-btn edge-f2btn-ocr">🔍 Искать ссылку / QR на фото (ИИ)</button>
      </div>
    `;

    const cardCtx = { el: cardEl, pinned: true, dragCleanup: null, chat: null };
    cardEl.classList.add("is-pinned");
    cardEl.style.position = "fixed";
    const cardW = Math.min(430, window.innerWidth - 24);
    cardEl.style.width = `${cardW}px`;
    placePopupSmart(cardEl, cursorAnchor, { isFixed: true, gap: 10, pad: 12, estWidth: cardW, estHeight: 320 });

    cardEl.addEventListener("mousedown", (e) => e.stopPropagation());
    cardEl.addEventListener("mouseup", (e) => e.stopPropagation());
    cardEl.addEventListener("click", (e) => e.stopPropagation());

    const listHost = cardEl.querySelector(".edge-f2el-list");
    const paint = (flt = "") => {
      const res = renderListRows(flt);
      listHost.innerHTML = res.html;
      listHost.querySelectorAll("[data-lk-cp]").forEach((btn) => {
        const it = res.fLinks[Number(btn.dataset.lkCp)];
        if (it) bindSmallCopyBtn(btn, it.url);
      });
      listHost.querySelectorAll("[data-lk-go]").forEach((el) => {
        el.addEventListener("click", (e) => {
          e.preventDefault();
          const it = res.fLinks[Number(el.dataset.lkGo)];
          if (it && it.url && isExtensionContextValid()) {
            chrome.runtime.sendMessage({ action: "openTab", url: it.url });
          }
          closeCard(cardCtx, { allowUndo: false });
        });
      });
      listHost.querySelectorAll("[data-tu-cp]").forEach((btn) => {
        const it = res.fTextUrls[Number(btn.dataset.tuCp)];
        if (it) bindSmallCopyBtn(btn, it.url);
      });
      listHost.querySelectorAll("[data-tu-go]").forEach((el) => {
        el.addEventListener("click", (e) => {
          e.preventDefault();
          const it = res.fTextUrls[Number(el.dataset.tuGo)];
          if (it && it.url && isExtensionContextValid()) {
            chrome.runtime.sendMessage({ action: "openTab", url: it.url });
          }
          closeCard(cardCtx, { allowUndo: false });
        });
      });
      listHost.querySelectorAll("[data-bt-click]").forEach((btn) => {
        btn.addEventListener("click", () => {
          const it = res.fBtns[Number(btn.dataset.btClick)];
          closeCard(cardCtx, { allowUndo: false });
          try { if (it && it.el) it.el.click(); } catch (_) {}
        });
      });
    };
    paint("");

    const searchInp = cardEl.querySelector(".edge-f2el-search");
    if (searchInp) {
      searchInp.addEventListener("input", () => paint(searchInp.value));
      searchInp.addEventListener("keydown", (e) => e.stopPropagation());
    }

    const ocrBtn = cardEl.querySelector(".edge-f2btn-ocr");
    if (ocrBtn) {
      ocrBtn.addEventListener("click", (e) => {
        e.stopPropagation();
        closeCard(cardCtx, { allowUndo: false });
        fetchAndShowScreenAction("ocr_link", croppedDataUrl, cursorAnchor, null, false, null);
      });
    }

    openCards.push(cardCtx);
    bringCardToFront(cardCtx);
    cardEl.querySelector(".edge-qt-close").addEventListener("click", () => closeCard(cardCtx));
    attachCardWindowControls(cardCtx);
    getMountRoot().appendChild(cardEl);
  }

  // Показываем рамку выделенной области экрана, пока меню выбора открыто — хелпер выше
  function openElementInspectorCard(targetEl, clickPt) {
    const info = extractElementInspectData(targetEl);
    if (!info) return;

    // Убираем уже закрытые из очереди FIFO
    for (let i = inspectorCards.length - 1; i >= 0; i--) {
      if (!openCards.includes(inspectorCards[i])) {
        inspectorCards.splice(i, 1);
      }
    }
    // Строгий лимит: максимум 3 окна анализа за раз — при открытии 4-го закрываем 1-е по очереди (без кружка «Вернуть»)
    while (inspectorCards.length >= MAX_INSPECTOR_CARDS) {
      const oldest = inspectorCards.shift();
      if (oldest) closeCard(oldest, { allowUndo: false });
    }

    enforceCardLimit();

    // Сохраняем истинный изначальный снапшот сайта (если элемент ещё не был сохранён ранее)
    let activeTargetEl = targetEl;
    const origMeta = ensureOriginalElementSnapshot(activeTargetEl);
    const origId = origMeta ? origMeta.origId : "";
    let linkHolder = findEditableLinkHolder(activeTargetEl);

    const isFormValueEl = activeTargetEl.tagName === "INPUT" || activeTargetEl.tagName === "TEXTAREA";
    const curTextValue = isFormValueEl
      ? String(activeTargetEl.value || "")
      : String(activeTargetEl.innerText || activeTargetEl.textContent || "").trim();
    const curLinkVal = linkHolder ? linkHolder.val : "";
    const curCleanHtml = cleanOuterHtmlForDisplay(activeTargetEl);

    const cardEl = document.createElement("div");
    cardEl.className = "edge-quick-translate-card edge-explain-card edge-inspector-card";
    cardEl.tabIndex = -1;

    const shortSel = info.selector.length > 28 ? info.selector.slice(0, 27) + "…" : info.selector;
    const primaryCopyText = info.targetUrl || info.valueText || curCleanHtml || info.selector;

    cardEl.innerHTML = `
      <div class="edge-qt-header" title="Перетащите, чтобы переместить окно">
        <span class="edge-qt-badge images" title="${escapeHtml(info.selector)}">
          <span>🎯</span>
          <span class="edge-qt-badge-label">Выбранный элемент</span>
        </span>
        <div class="edge-qt-header-actions">
          <button type="button" class="edge-qt-icon-btn edge-qt-pin-btn active" title="Открепить (будет прокручиваться со страницей)">
            ${PIN_ICON_SVG}
          </button>
          <button type="button" class="edge-qt-close" title="Закрыть">&times;</button>
        </div>
      </div>
      <div class="edge-inspector-body">
        <div class="edge-insp-edit-box" data-edit-dirty="fields">
          <div class="edge-insp-edit-label">✏️ Изменить элемент на странице</div>
          ${curTextValue !== "" || isFormValueEl ? `
            <input type="text" class="edge-insp-edit-input edge-insp-edit-text" value="${escapeHtml(curTextValue)}" placeholder="Новый текст (например: Яблоко)" />
          ` : ""}
          ${linkHolder ? `
            <input type="text" class="edge-insp-edit-input is-mono edge-insp-edit-link" value="${escapeHtml(curLinkVal)}" placeholder="Ссылка или файл (например: .swf → .zip)" title="Атрибут ${escapeHtml(linkHolder.attr)}" />
          ` : ""}
          <textarea class="edge-insp-edit-input is-mono edge-insp-edit-html" rows="3" spellcheck="false" placeholder="HTML-код элемента">${escapeHtml(curCleanHtml)}</textarea>
          <div class="edge-insp-edit-actions">
            <button type="button" class="edge-insp-apply-btn">Изменить</button>
            <button type="button" class="edge-insp-reset-btn" title="Вернуть исходное состояние сайта (до всех изменений)">↩ Сбросить</button>
            <span class="edge-insp-edit-status"></span>
          </div>
        </div>
        ${info.targetUrl ? `
          <div class="edge-ocr-result-block edge-ocr-link-block">
            <div class="edge-ocr-result-head">
              <span class="edge-ocr-result-label">Куда ведёт (URL)</span>
              <div class="edge-ocr-link-actions">
                <button type="button" class="edge-ocr-copy-chip" data-insp-copy="url">${COPY_ICON_SVG}<span>Копировать</span></button>
                <button type="button" class="edge-ocr-open-chip" data-insp-open="url">↗ Перейти</button>
              </div>
            </div>
            <a class="edge-ocr-link-anchor edge-insp-url-display" href="${escapeHtml(info.targetUrl)}" data-insp-open="url">${escapeHtml(info.targetUrl)}</a>
          </div>
        ` : ""}
        ${info.valueText ? `
          <div class="edge-ocr-result-block">
            <div class="edge-ocr-result-head">
              <span class="edge-ocr-result-label">Значение / Текст</span>
              <button type="button" class="edge-ocr-copy-chip" data-insp-copy="val">${COPY_ICON_SVG}<span>Копировать</span></button>
            </div>
            <div class="edge-ocr-result-text edge-insp-val-display">${escapeHtml(info.valueText)}</div>
          </div>
        ` : ""}
        ${info.onclickAttr ? `
          <div class="edge-ocr-result-block">
            <div class="edge-ocr-result-head">
              <span class="edge-ocr-result-label">Обработчик onclick</span>
              <button type="button" class="edge-ocr-copy-chip" data-insp-copy="onclick">${COPY_ICON_SVG}<span>Копировать</span></button>
            </div>
            <div class="edge-inspector-code">${escapeHtml(info.onclickAttr)}</div>
          </div>
        ` : ""}
        <div class="edge-ocr-result-block">
          <div class="edge-ocr-result-head">
            <span class="edge-ocr-result-label">Код элемента (HTML)</span>
            <button type="button" class="edge-ocr-copy-chip" data-insp-copy="html">${COPY_ICON_SVG}<span>Копировать HTML</span></button>
          </div>
          <div class="edge-inspector-code edge-insp-html-display">${escapeHtml(info.outerHtml || info.selector)}</div>
        </div>
      </div>
      <div class="edge-inspector-footer">
        <button type="button" class="edge-chat-chip edge-insp-ask-f8">✨ Спросить об элементе в F8</button>
      </div>
    `;

    const cardCtx = {
      el: cardEl,
      pinned: true,
      dragCleanup: null,
      chat: null,
      isInspectorCard: true
    };

    cardEl.classList.add("is-pinned");
    cardEl.style.position = "fixed";
    const cardW = Math.min(400, window.innerWidth - 24);
    cardEl.style.width = `${cardW}px`;

    // Смещаем новые карточки каскадом, чтобы все 3 было удобно видеть рядом
    const cascade = inspectorCards.length * 24;
    const anchor = {
      left: (clickPt ? clickPt.x : 120) + 12 + cascade,
      top: (clickPt ? clickPt.y : 120) + 12 + cascade,
      bottom: (clickPt ? clickPt.y : 120) + 12 + cascade,
      height: 0
    };
    placePopupSmart(cardEl, anchor, { isFixed: true, gap: 6, pad: 12, estWidth: cardW, estHeight: 340 });

    cardEl.addEventListener("mousedown", (ev) => ev.stopPropagation());
    cardEl.addEventListener("mouseup", (ev) => ev.stopPropagation());
    cardEl.addEventListener("click", (ev) => ev.stopPropagation());
    ["keydown", "keyup", "keypress"].forEach((evtName) => {
      cardEl.addEventListener(evtName, (ev) => {
        if (evtName === "keydown" && ev.key === "Escape") {
          closeCard(cardCtx);
        }
        ev.stopPropagation();
      });
    });

    // Редактирование текста, ссылки/файла и HTML-кода прямо на сайте + истинный сброс до исходного состояния сайта
    const editBoxEl = cardEl.querySelector(".edge-insp-edit-box");
    const editTextInp = cardEl.querySelector(".edge-insp-edit-text");
    const editLinkInp = cardEl.querySelector(".edge-insp-edit-link");
    const editHtmlTa = cardEl.querySelector(".edge-insp-edit-html");
    const applyBtn = cardEl.querySelector(".edge-insp-apply-btn");
    const resetBtn = cardEl.querySelector(".edge-insp-reset-btn");
    const editStatusEl = cardEl.querySelector(".edge-insp-edit-status");
    const urlDisplayEl = cardEl.querySelector(".edge-insp-url-display");
    const valDisplayEl = cardEl.querySelector(".edge-insp-val-display");
    const htmlDisplayEl = cardEl.querySelector(".edge-insp-html-display");

    let liveUrl = info.targetUrl || "";
    let liveVal = info.valueText || "";
    let liveHtml = curCleanHtml || primaryCopyText;

    if (editTextInp) editTextInp.addEventListener("input", () => { if (editBoxEl) editBoxEl.dataset.editDirty = "fields"; });
    if (editLinkInp) editLinkInp.addEventListener("input", () => { if (editBoxEl) editBoxEl.dataset.editDirty = "fields"; });
    if (editHtmlTa) editHtmlTa.addEventListener("input", () => { if (editBoxEl) editBoxEl.dataset.editDirty = "html"; });

    function refreshInspectorLivePreview() {
      if (!activeTargetEl || !activeTargetEl.isConnected) return;
      linkHolder = findEditableLinkHolder(activeTargetEl);
      const updated = extractElementInspectData(activeTargetEl);
      const clean = cleanOuterHtmlForDisplay(activeTargetEl);
      if (!updated) return;
      liveUrl = updated.targetUrl || "";
      liveVal = updated.valueText || "";
      liveHtml = clean || updated.outerHtml || liveHtml;
      if (urlDisplayEl && liveUrl) {
        urlDisplayEl.textContent = liveUrl;
        urlDisplayEl.setAttribute("href", liveUrl);
      }
      if (valDisplayEl) valDisplayEl.textContent = liveVal;
      if (htmlDisplayEl) htmlDisplayEl.textContent = liveHtml;
      if (editTextInp) {
        editTextInp.value = (activeTargetEl.tagName === "INPUT" || activeTargetEl.tagName === "TEXTAREA")
          ? String(activeTargetEl.value || "")
          : String(activeTargetEl.innerText || activeTargetEl.textContent || "").trim();
      }
      if (editLinkInp && linkHolder) editLinkInp.value = linkHolder.val;
      if (editHtmlTa) editHtmlTa.value = liveHtml;
      if (editBoxEl) editBoxEl.dataset.editDirty = "fields";
    }

    function applyChanges(forceMode = null) {
      if (!activeTargetEl || !activeTargetEl.isConnected) return;
      const modeToUse = forceMode || (editBoxEl && editBoxEl.dataset.editDirty) || "fields";
      if (modeToUse === "html" && editHtmlTa && editHtmlTa.value.trim()) {
        const tpl = document.createElement("template");
        tpl.innerHTML = editHtmlTa.value.trim();
        const nextEl = tpl.content.firstElementChild;
        if (nextEl) {
          const prevClickId = activeTargetEl.getAttribute("data-edge-f2-click-id") || "";
          if (origId) nextEl.setAttribute("data-edge-orig-id", origId);
          if (prevClickId) nextEl.setAttribute("data-edge-f2-click-id", prevClickId);
          activeTargetEl.replaceWith(nextEl);
          activeTargetEl = nextEl;
        }
      } else {
        if (editTextInp) {
          applyElementTextLive(activeTargetEl, editTextInp.value);
        }
        linkHolder = findEditableLinkHolder(activeTargetEl);
        if (editLinkInp && linkHolder && linkHolder.el) {
          const nextLink = editLinkInp.value.trim();
          linkHolder.el.setAttribute(linkHolder.attr, nextLink);
          if (linkHolder.attr === "href" && linkHolder.el.hasAttribute("download") && nextLink) {
            const fname = nextLink.split(/[\\/]/).pop().split("?")[0];
            if (fname) linkHolder.el.setAttribute("download", fname);
          }
        }
      }
      refreshInspectorLivePreview();
      if (editStatusEl) {
        editStatusEl.textContent = "✓ Изменено!";
        setTimeout(() => { if (editStatusEl) editStatusEl.textContent = ""; }, 2200);
      }
    }

    if (applyBtn) applyBtn.addEventListener("click", () => applyChanges(null));
    [editTextInp, editLinkInp].forEach((inp) => {
      if (inp) {
        inp.addEventListener("keydown", (ev) => {
          if (ev.key === "Enter") {
            ev.preventDefault();
            applyChanges("fields");
          }
        });
      }
    });
    if (editHtmlTa) {
      editHtmlTa.addEventListener("keydown", (ev) => {
        if (ev.key === "Enter" && (ev.ctrlKey || ev.metaKey)) {
          ev.preventDefault();
          applyChanges("html");
        }
      });
    }
    if (resetBtn) {
      resetBtn.addEventListener("click", () => {
        activeTargetEl = restoreElementToSiteOriginal(activeTargetEl);
        refreshInspectorLivePreview();
        if (editStatusEl) {
          editStatusEl.textContent = "↩ Сброшено к исходному";
          setTimeout(() => { if (editStatusEl) editStatusEl.textContent = ""; }, 2200);
        }
      });
    }

    const bindDynamicCopy = (btn, getter) => {
      if (!btn) return;
      btn.addEventListener("click", (ev) => {
        ev.stopPropagation();
        copyTextToClipboard(getter(), btn);
      });
    };
    bindDynamicCopy(cardEl.querySelector('[data-insp-copy="url"]'), () => liveUrl);
    bindDynamicCopy(cardEl.querySelector('[data-insp-copy="val"]'), () => liveVal);
    bindSmallCopyBtn(cardEl.querySelector('[data-insp-copy="onclick"]'), info.onclickAttr);
    bindDynamicCopy(cardEl.querySelector('[data-insp-copy="html"]'), () => liveHtml);

    cardEl.querySelectorAll('[data-insp-open="url"]').forEach((el) => {
      el.addEventListener("click", (ev) => {
        ev.preventDefault();
        ev.stopPropagation();
        if (liveUrl && isExtensionContextValid()) {
          chrome.runtime.sendMessage({ action: "openTab", url: liveUrl });
        }
      });
    });

    const askBtn = cardEl.querySelector(".edge-insp-ask-f8");
    if (askBtn) {
      askBtn.addEventListener("click", (ev) => {
        ev.stopPropagation();
        stopElementInspector();
        openGeminiAgentWindow();
        const agentCard = openCards.find((c) => c.chat && c.chat.isGeminiAgent && c.el);
        const inp = agentCard && agentCard.el.querySelector(".edge-chat-input");
        if (inp) {
          const summary = `Разбери этот элемент на странице (${info.selector}${liveUrl ? `, URL: ${liveUrl}` : ""}): ${liveHtml.slice(0, 420)}`;
          inp.value = summary;
          inp.focus();
        }
      });
    }

    openCards.push(cardCtx);
    inspectorCards.push(cardCtx);
    bringCardToFront(cardCtx);
    cardEl.querySelector(".edge-qt-close").addEventListener("click", () => closeCard(cardCtx));
    attachCardWindowControls(cardCtx);
    getMountRoot().appendChild(cardEl);
  }

  function isElementVisibleOnPage(el) {
    if (!el || isOwnExtensionNode(el)) return false;
    const style = window.getComputedStyle(el);
    if (style.display === "none" || style.visibility === "hidden" || style.opacity === "0") return false;
    const rect = el.getBoundingClientRect();
    return rect.width > 1 && rect.height > 1;
  }

  // Сбор компактного снимка текущей страницы (текст + пронумерованные интерактивные элементы)
  function collectPageSnapshot() {
    document.querySelectorAll("[data-edge-agent-id]").forEach((el) => {
      el.removeAttribute("data-edge-agent-id");
    });

    const interactiveSelector =
      'a[href], button, input:not([type="hidden"]), textarea, select, [role="button"], [role="link"], [role="tab"], [contenteditable="true"]';
    const rawEls = Array.from(document.querySelectorAll(interactiveSelector)).filter(isElementVisibleOnPage);

    // Сортируем: сначала видимые в текущем экране, затем остальные
    const vh = window.innerHeight;
    const vw = window.innerWidth;
    rawEls.sort((a, b) => {
      const ra = a.getBoundingClientRect();
      const rb = b.getBoundingClientRect();
      const inA = ra.bottom > 0 && ra.top < vh && ra.right > 0 && ra.left < vw ? 0 : 1;
      const inB = rb.bottom > 0 && rb.top < vh && rb.right > 0 && rb.left < vw ? 0 : 1;
      return inA - inB;
    });

    const elementLines = [];
    let nextId = 1;
    for (const el of rawEls) {
      if (nextId > 85) break;
      const tag = el.tagName.toLowerCase();
      const aria = (el.getAttribute("aria-label") || "").trim();
      const placeholder = (el.getAttribute("placeholder") || "").trim();
      const title = (el.getAttribute("title") || "").trim();
      const text = (el.innerText || el.value || "").replace(/\s+/g, " ").trim().slice(0, 60);
      const label = text || aria || placeholder || title;
      if (!label && tag !== "input" && tag !== "textarea" && tag !== "select") continue;

      const id = nextId++;
      el.setAttribute("data-edge-agent-id", String(id));

      let desc = `[id=${id}] <${tag}`;
      if (el.id) desc += ` id="${el.id.slice(0, 32)}"`;
      if (tag === "input" && el.type) desc += ` type="${el.type}"`;
      if (placeholder) desc += ` placeholder="${placeholder.slice(0, 40)}"`;
      desc += ">";
      if (label) desc += ` "${label}"`;
      const insp = extractElementInspectData(el);
      if (insp && insp.targetUrl) {
        desc += ` -> ${insp.targetUrl.slice(0, 110)}`;
      }
      if (insp && insp.onclickAttr) {
        desc += ` onclick="${insp.onclickAttr.slice(0, 70)}"`;
      }
      elementLines.push(desc);
    }

    // Собираем читаемый текст страницы (исключая наши карточки и скрипты)
    let pageText = "";
    try {
      const walker = document.createTreeWalker(document.body || document.documentElement, NodeFilter.SHOW_TEXT, {
        acceptNode(node) {
          const p = node.parentElement;
          if (!p) return NodeFilter.FILTER_REJECT;
          const t = p.tagName;
          if (t === "SCRIPT" || t === "STYLE" || t === "NOSCRIPT" || t === "SVG") return NodeFilter.FILTER_REJECT;
          if (isOwnExtensionNode(p)) return NodeFilter.FILTER_REJECT;
          return node.nodeValue && node.nodeValue.trim() ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_SKIP;
        }
      });
      const chunks = [];
      let total = 0;
      let node;
      while ((node = walker.nextNode())) {
        const txt = node.nodeValue.replace(/\s+/g, " ").trim();
        if (!txt) continue;
        chunks.push(txt);
        total += txt.length + 1;
        if (total >= 11000) break;
      }
      pageText = chunks.join(" ").slice(0, 11000);
    } catch (_) {
      pageText = (document.body ? document.body.innerText : "").slice(0, 10000);
    }

    const sel = window.getSelection ? window.getSelection().toString().trim().slice(0, 500) : "";

    return [
      `=== ТЕКУЩАЯ СТРАНИЦА ===`,
      `URL: ${window.location.href}`,
      `Заголовок: ${document.title}`,
      sel ? `Выделенный текст: "${sel}"` : "",
      `\n--- Интерактивные элементы ---`,
      elementLines.length ? elementLines.join("\n") : "(не найдено)",
      `\n--- Текст страницы (фрагмент) ---`,
      pageText || "(пусто)"
    ].filter(Boolean).join("\n");
  }

  function flashAgentHighlight(el) {
    if (!el || isOwnExtensionNode(el)) return;
    try {
      el.scrollIntoView({ behavior: "smooth", block: "center", inline: "nearest" });
    } catch (_) {}
    el.classList.add("edge-agent-highlight");
    setTimeout(() => {
      if (el && el.classList) el.classList.remove("edge-agent-highlight");
    }, 3000);
  }

  function findAgentTarget(action) {
    if (action && action.id !== undefined && action.id !== null) {
      const byId = document.querySelector(`[data-edge-agent-id="${String(action.id)}"]`);
      if (byId && !isOwnExtensionNode(byId)) return byId;
    }
    if (action && action.selector) {
      try {
        const bySel = document.querySelector(action.selector);
        if (bySel && !isOwnExtensionNode(bySel)) return bySel;
      } catch (_) {}
    }
    return null;
  }

  function setInputReactSafe(el, value) {
    el.focus();
    const tag = el.tagName.toLowerCase();
    if (el.isContentEditable) {
      el.textContent = value;
      el.dispatchEvent(new Event("input", { bubbles: true }));
      return;
    }
    const proto = tag === "textarea"
      ? window.HTMLTextAreaElement.prototype
      : tag === "select"
        ? window.HTMLSelectElement.prototype
        : window.HTMLInputElement.prototype;
    const setter = Object.getOwnPropertyDescriptor(proto, "value")?.set;
    if (setter) setter.call(el, value);
    else el.value = value;
    el.dispatchEvent(new Event("input", { bubbles: true }));
    el.dispatchEvent(new Event("change", { bubbles: true }));
  }

  function findElementByText(needle) {
    const q = String(needle || "").trim().toLowerCase();
    if (!q) return null;
    const walker = document.createTreeWalker(document.body || document.documentElement, NodeFilter.SHOW_TEXT, {
      acceptNode(node) {
        const p = node.parentElement;
        if (!p || isOwnExtensionNode(p)) return NodeFilter.FILTER_REJECT;
        if (p.tagName === "SCRIPT" || p.tagName === "STYLE") return NodeFilter.FILTER_REJECT;
        return node.nodeValue && node.nodeValue.toLowerCase().includes(q)
          ? NodeFilter.FILTER_ACCEPT
          : NodeFilter.FILTER_SKIP;
      }
    });
    const found = walker.nextNode();
    return found ? found.parentElement : null;
  }

  function executeSingleAgentAction(action) {
    if (!action || typeof action !== "object") {
      return { ok: false, note: "Некорректное действие" };
    }
    const type = String(action.type || "").toLowerCase();

    if (type === "click") {
      const el = findAgentTarget(action);
      if (!el) return { ok: false, note: "Элемент не найден на странице" };
      flashAgentHighlight(el);
      setTimeout(() => {
        try { el.click(); } catch (_) {}
      }, 120);
      return { ok: true, note: "Выполнено" };
    }

    if (type === "fill") {
      const el = findAgentTarget(action);
      if (!el) return { ok: false, note: "Поле ввода не найдено" };
      flashAgentHighlight(el);
      setInputReactSafe(el, String(action.value ?? ""));
      if (action.submit) {
        setTimeout(() => {
          const form = el.closest("form");
          const evInit = { key: "Enter", code: "Enter", keyCode: 13, which: 13, bubbles: true, cancelable: true };
          el.dispatchEvent(new KeyboardEvent("keydown", evInit));
          el.dispatchEvent(new KeyboardEvent("keypress", evInit));
          el.dispatchEvent(new KeyboardEvent("keyup", evInit));
          if (form && typeof form.requestSubmit === "function") {
            try { form.requestSubmit(); } catch (_) {}
          }
        }, 120);
      }
      return { ok: true, note: "Текст введён" };
    }

    if (type === "scroll_to" || type === "highlight") {
      const el = findAgentTarget(action) || (action.text ? findElementByText(action.text) : null);
      if (!el) return { ok: false, note: "Фрагмент не найден" };
      flashAgentHighlight(el);
      return { ok: true, note: "Подсвечено" };
    }

    if (type === "hide") {
      const targets = [];
      if (action.id !== undefined && action.id !== null) {
        const el = findAgentTarget(action);
        if (el) targets.push(el);
      } else if (action.selector) {
        try {
          document.querySelectorAll(action.selector).forEach((el) => {
            if (!isOwnExtensionNode(el)) targets.push(el);
          });
        } catch (_) {}
      }
      if (targets.length === 0) return { ok: false, note: "Элемент не найден" };
      targets.forEach((el) => {
        agentHiddenElements.push({ el, prevDisplay: el.style.display });
        el.style.display = "none";
      });
      return { ok: true, note: `Скрыто (${targets.length})`, reversible: true };
    }

    if (type === "css") {
      const code = String(action.code || "").trim();
      if (!code) return { ok: false, note: "Пустой CSS" };
      const styleEl = document.createElement("style");
      styleEl.className = "edge-agent-custom-style";
      styleEl.textContent = code;
      (document.head || document.documentElement).appendChild(styleEl);
      agentInjectedStyles.push(styleEl);
      return { ok: true, note: "Стили применены", reversible: true };
    }

    if (type === "open_url") {
      const url = String(action.url || "").trim();
      if (!/^https?:\/\//i.test(url)) return { ok: false, note: "Недопустимая ссылка" };
      if (isExtensionContextValid()) {
        chrome.runtime.sendMessage({ action: "openTab", url });
      } else {
        window.open(url, "_blank", "noopener");
      }
      return { ok: true, note: "Открыто в новой вкладке" };
    }

    if (type === "copy") {
      const txt = String(action.text || "");
      copyTextToClipboard(txt, null);
      return { ok: true, note: "Скопировано" };
    }

    return { ok: false, note: `Неизвестное действие: ${type}` };
  }

  // Отделяем текстовый ответ от JSON-блока ```agent-actions ... ```
  function splitAgentResponse(rawText) {
    const text = String(rawText || "");
    const completeRe = /```agent-actions\s*([\s\S]*?)```/i;
    const m = text.match(completeRe);
    if (m) {
      let actions = [];
      try {
        const parsed = JSON.parse(m[1].trim());
        if (Array.isArray(parsed)) actions = parsed;
      } catch (_) {}
      const cleanText = text.replace(completeRe, "").trim();
      return { cleanText, actions, pendingActionsBlock: false };
    }

    // Если во время стриминга блок ```agent-actions уже открыт, но ещё не закрыт
    const openIdx = text.search(/```agent-actions/i);
    if (openIdx !== -1) {
      return {
        cleanText: text.slice(0, openIdx).trim(),
        actions: [],
        pendingActionsBlock: true
      };
    }

    return { cleanText: text, actions: [], pendingActionsBlock: false };
  }

  function getActionEmoji(type) {
    const map = {
      click: "🖱",
      fill: "⌨️",
      scroll_to: "🔎",
      highlight: "✨",
      hide: "🙈",
      css: "🎨",
      open_url: "🔗",
      copy: "📋"
    };
    return map[String(type || "").toLowerCase()] || "⚡";
  }

  const GEMINI_AGENT_MODELS = [
    { group: "RouterAI (без VPN · рекомендуется)", id: "routerai:deepseek/deepseek-v4.1-flash-1017", label: "DeepSeek V4.1", meta: "супердешёвая · без VPN", dot: "router" },
    { group: "RouterAI (без VPN · рекомендуется)", id: "routerai:google/gemini-3.8-flash", label: "Gemini 3.8 Flash", meta: "RouterAI · без VPN", dot: "router" },
    { group: "RouterAI (без VPN · рекомендуется)", id: "routerai:google/gemini-3.1-flash-lite", label: "Gemini 3.1 Lite", meta: "RouterAI · без VPN", dot: "router" },
    { group: "RouterAI (без VPN · рекомендуется)", id: "routerai:google/gemini-4-neon", label: "Gemini 4 Neon", meta: "флагман · без VPN", dot: "router" },
    { group: "Google Gemini API (опционально · нужен VPN)", id: "gemini-flash-latest", label: "Flash Latest", meta: "свой ключ Google · VPN", dot: "google" },
    { group: "Google Gemini API (опционально · нужен VPN)", id: "gemini-3.8-flash", label: "Gemini 3.8 Flash", meta: "быстрая · VPN", dot: "google" },
    { group: "Google Gemini API (опционально · нужен VPN)", id: "gemini-3.1-flash-lite", label: "Gemini 3.1 Lite", meta: "лёгкая · VPN", dot: "google" },
    { group: "Google Gemini API (опционально · нужен VPN)", id: "gemini-3.1-pro-preview", label: "Gemini 3.1 Pro", meta: "умная · VPN", dot: "google" }
  ];

  function getAgentModelBrand(modelId) {
    const id = String(modelId || "").toLowerCase();
    if (id.includes("deepseek")) {
      return {
        title: "DeepSeek Агент",
        shortName: "DeepSeek",
        iconSvg: DEEPSEEK_SVG,
        isDeepseek: true
      };
    }
    if (id.includes("gemini")) {
      return {
        title: "Gemini Агент",
        shortName: "Gemini",
        iconSvg: GEMINI_SVG,
        isDeepseek: false
      };
    }
    return {
      title: "ИИ Агент",
      shortName: "ИИ",
      iconSvg: GEMINI_SVG,
      isDeepseek: false
    };
  }

  function openGeminiAgentWindow() {
    removeToolbarOnly();

    // Убираем любые «зомби»-окна агента от предыдущих перезагрузок расширения
    document.querySelectorAll(".edge-gemini-card").forEach((el) => {
      const owned = openCards.some((c) => c.el === el);
      if (!owned) el.remove();
    });

    // Если окно Gemini Agent уже открыто — просто поднимаем его и ставим фокус в поле ввода
    const existing = openCards.find((c) => c.chat && c.chat.isGeminiAgent && c.el && c.el.isConnected);
    if (existing) {
      bringCardToFront(existing);
      const inp = existing.el.querySelector(".edge-chat-input");
      if (inp && !inp.disabled) inp.focus();
      return;
    }

    enforceCardLimit();

    const cardEl = document.createElement("div");
    cardEl.className = "edge-quick-translate-card edge-explain-card edge-gemini-card";

    cardEl.innerHTML = `
      <div class="edge-qt-header edge-gem-header" title="Перетащите, чтобы переместить окно">
        <span class="edge-qt-badge gemini">
          <span class="edge-gem-badge-orb is-deepseek">${DEEPSEEK_SVG}</span>
          <span class="edge-qt-badge-label">DeepSeek Агент</span>
        </span>
        <div class="edge-qt-header-actions">
          <div class="edge-gem-model-picker">
            <button type="button" class="edge-gem-model-trigger" title="Выбрать модель">
              <span class="edge-gem-model-dot dot-router"></span>
              <span class="edge-gem-model-name">DeepSeek V4.1</span>
              <svg class="edge-gem-chevron" width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round">
                <polyline points="6 9 12 15 18 9"></polyline>
              </svg>
            </button>
            <div class="edge-gem-model-menu" style="display:none;"></div>
          </div>
          <button type="button" class="edge-qt-icon-btn edge-gem-key-btn" title="Необязательно: свой прямой ключ Google Gemini API">
            ${KEY_ICON_SVG}
          </button>
          <button type="button" class="edge-qt-icon-btn edge-qt-pin-btn active" title="Открепить (будет прокручиваться со страницей)">
            ${PIN_ICON_SVG}
          </button>
          <button type="button" class="edge-qt-close" title="Закрыть">&times;</button>
        </div>
      </div>

      <div class="edge-gem-tabs-bar">
        <div class="edge-gem-tabs-list"></div>
        <button type="button" class="edge-gem-tab-add" title="Новый чат (до 10 вкладок)">+</button>
      </div>

      <div class="edge-gem-key-panel" style="display:none;">
        <div class="edge-gem-key-title">Прямой ключ Google Gemini API (необязательно)</div>
        <div class="edge-gem-key-row">
          <input type="password" class="edge-gem-key-input" placeholder="AIza... или AQ..." autocomplete="off" />
          <button type="button" class="edge-gem-key-save-btn">Сохранить</button>
        </div>
        <div class="edge-gem-key-hint">
          Этот ключ нужен <b>только</b> для прямых моделей Google (требуют VPN). Для работы через <b>RouterAI (DeepSeek V4.1)</b> ничего вводить не нужно — ключ подтягивается из Desktop автоматически.
        </div>
      </div>

      <div class="edge-gem-files-panel" style="display:none;">
        <div class="edge-gem-files-head">
          <span class="edge-gem-files-title">📥 Файлы на странице <small class="edge-gem-files-cnt"></small></span>
          <div class="edge-gem-files-head-btns">
            <button type="button" class="edge-gem-files-act" data-f-refresh="1" title="Пересканировать страницу">↻</button>
            <button type="button" class="edge-gem-files-act" data-f-close="1" title="Закрыть список">&times;</button>
          </div>
        </div>
        <div class="edge-gem-files-cats">
          <button type="button" class="edge-gem-fcat active" data-fcat="all">Все</button>
          <button type="button" class="edge-gem-fcat" data-fcat="audio">🎵 Музыка</button>
          <button type="button" class="edge-gem-fcat" data-fcat="video">🎬 Видео</button>
          <button type="button" class="edge-gem-fcat" data-fcat="doc">📄 PDF / Док</button>
          <button type="button" class="edge-gem-fcat" data-fcat="archive">📦 Архивы</button>
        </div>
        <input type="text" class="edge-gem-files-search" placeholder="Фильтр по названию или расширению..." autocomplete="off" />
        <div class="edge-gem-files-list"></div>
      </div>

      <div class="edge-gem-panes-host"></div>

      <div class="edge-chat-footer edge-gem-footer">
        <div class="edge-gem-toolbar-row">
          <div class="edge-gem-toolbar-left">
            <label class="edge-gem-switch-wrap" title="Автоматически выполнять предложенные действия на странице">
              <input type="checkbox" class="edge-gem-auto-check" checked />
              <span class="edge-gem-switch"></span>
              <span class="edge-gem-switch-label">⚡ Авто</span>
            </label>
            <button type="button" class="edge-gem-inspect-btn" title="Анализ элемента на сайте (клик по любому элементу покажет ссылку, значение и HTML)">
              <span>🎯 Элемент</span>
            </button>
            <button type="button" class="edge-gem-files-btn" title="Найти все файлы на странице для скачивания (музыка, видео, PDF, документы, архивы)">
              <span>📥 Файлы</span>
            </button>
          </div>
          <div class="edge-gem-toolbar-right">
            <button type="button" class="edge-gem-undo-btn" style="display:none;" title="Отменить скрытие элементов и стили">↩ Откатить вид</button>
            <button type="button" class="edge-gem-balance-pill" style="display:none;" title="Баланс RouterAI · нажмите, чтобы обновить">
              <span class="edge-gem-balance-dot"></span>
              <span class="edge-gem-balance-val"></span>
              <span class="edge-gem-balance-delta" style="display:none;"></span>
            </button>
          </div>
        </div>
        <div class="edge-gem-composer">
          <button type="button" class="edge-gem-cam-btn" title="Прикрепить скриншот экрана к следующему сообщению">
            ${CAMERA_ICON_SVG}
          </button>
          <input type="text" class="edge-chat-input edge-gem-input" placeholder="Спросите или дайте команду для сайта..." autocomplete="off" />
          <button type="button" class="edge-chat-send-btn edge-gem-send-btn" title="Отправить (Enter)">${SEND_ICON_SVG}</button>
        </div>
      </div>
    `;

    const cardCtx = {
      el: cardEl,
      pinned: true,
      dragCleanup: null,
      chat: null
    };

    cardEl.classList.add("is-pinned");
    cardEl.style.position = "fixed";
    const cardW = 440;
    const cardH = 515;
    cardEl.style.width = `${cardW}px`;
    cardEl.style.height = `${Math.min(cardH, window.innerHeight - 36)}px`;
    cardEl.style.right = "auto";
    cardEl.style.left = `${Math.max(12, window.innerWidth - cardW - 22)}px`;
    cardEl.style.top = `${Math.max(16, window.innerHeight - Math.min(cardH, window.innerHeight - 36) - 22)}px`;

    cardEl.addEventListener("mousedown", (ev) => ev.stopPropagation());
    cardEl.addEventListener("mouseup", (ev) => ev.stopPropagation());
    cardEl.addEventListener("click", (ev) => ev.stopPropagation());
    ["keydown", "keyup", "keypress"].forEach((evtName) => {
      cardEl.addEventListener(evtName, (ev) => {
        if (evtName === "keydown" && ev.key === "Escape") {
          const menu = cardEl.querySelector(".edge-gem-model-menu");
          if (menu && menu.style.display !== "none") {
            menu.style.display = "none";
            modelTrigger.classList.remove("open");
          } else {
            closeCard(cardCtx);
          }
        }
        ev.stopPropagation();
      });
    });

    const badgeOrbEl = cardEl.querySelector(".edge-gem-badge-orb");
    const badgeLabelEl = cardEl.querySelector(".edge-qt-badge-label");
    const panesHost = cardEl.querySelector(".edge-gem-panes-host");
    const tabsListEl = cardEl.querySelector(".edge-gem-tabs-list");
    const tabAddBtn = cardEl.querySelector(".edge-gem-tab-add");
    const modelPicker = cardEl.querySelector(".edge-gem-model-picker");
    const modelTrigger = cardEl.querySelector(".edge-gem-model-trigger");
    const modelDot = cardEl.querySelector(".edge-gem-model-dot");
    const modelNameEl = cardEl.querySelector(".edge-gem-model-name");
    const modelMenu = cardEl.querySelector(".edge-gem-model-menu");
    const keyBtn = cardEl.querySelector(".edge-gem-key-btn");
    const keyPanel = cardEl.querySelector(".edge-gem-key-panel");
    const keyInput = cardEl.querySelector(".edge-gem-key-input");
    const keySaveBtn = cardEl.querySelector(".edge-gem-key-save-btn");
    const closeBtn = cardEl.querySelector(".edge-qt-close");
    const autoCheck = cardEl.querySelector(".edge-gem-auto-check");
    const inspectBtn = cardEl.querySelector(".edge-gem-inspect-btn");
    const filesBtn = cardEl.querySelector(".edge-gem-files-btn");
    const filesPanel = cardEl.querySelector(".edge-gem-files-panel");
    const filesCntEl = cardEl.querySelector(".edge-gem-files-cnt");
    const filesSearchInp = cardEl.querySelector(".edge-gem-files-search");
    const filesListEl = cardEl.querySelector(".edge-gem-files-list");
    const undoBtn = cardEl.querySelector(".edge-gem-undo-btn");
    const balancePillEl = cardEl.querySelector(".edge-gem-balance-pill");
    const balanceValEl = cardEl.querySelector(".edge-gem-balance-val");
    const balanceDeltaEl = cardEl.querySelector(".edge-gem-balance-delta");
    const camBtn = cardEl.querySelector(".edge-gem-cam-btn");
    const chatInput = cardEl.querySelector(".edge-chat-input");
    const sendBtn = cardEl.querySelector(".edge-chat-send-btn");

    const MAX_AGENT_TABS = 10;
    let tabSeq = 0;

    const agentChat = {
      isGeminiAgent: true,
      model: "routerai:deepseek/deepseek-v4.1-flash-1017",
      autoExec: true,
      attachScreen: false,
      tabs: [],
      activeTabId: null,
      balanceTimer: null,
      balanceDeltaTimer: null,
      onBalanceUpdate: null
    };
    cardCtx.chat = agentChat;

    let lastDisplayedBalance = null;

    function updateAgentBalanceUI(val, prevVal = null) {
      if (!cardCtx.el || !balancePillEl || !balanceValEl) return;
      if (typeof val !== "number" || !isFinite(val)) return;

      const formatted = formatRouterBalance(val);
      balanceValEl.textContent = `Баланс: ${formatted}`;
      balancePillEl.style.display = "inline-flex";
      balancePillEl.classList.toggle("is-low", val < 10);

      const compareBase = typeof prevVal === "number" ? prevVal : lastDisplayedBalance;
      const diff = typeof compareBase === "number" ? val - compareBase : 0;
      lastDisplayedBalance = val;

      const deltaText = formatRouterBalanceDelta(diff);
      if (deltaText) {
        balancePillEl.title = `Баланс RouterAI: ${formatted} (изменение: ${deltaText}) · нажмите для обновления`;
        if (balanceDeltaEl) {
          balanceDeltaEl.textContent = deltaText;
          balanceDeltaEl.className = `edge-gem-balance-delta ${diff < 0 ? "is-spend" : "is-topup"}`;
          balanceDeltaEl.style.display = "inline";
        }
        balancePillEl.classList.remove("is-updated");
        void balancePillEl.offsetWidth;
        balancePillEl.classList.add("is-updated");

        if (agentChat.balanceDeltaTimer) clearTimeout(agentChat.balanceDeltaTimer);
        agentChat.balanceDeltaTimer = setTimeout(() => {
          if (balanceDeltaEl) balanceDeltaEl.style.display = "none";
          if (balancePillEl) balancePillEl.classList.remove("is-updated");
        }, 4500);
      } else {
        balancePillEl.title = `Баланс RouterAI: ${formatted} · нажмите, чтобы обновить`;
      }

      if (modelMenu && modelMenu.style.display !== "none") {
        renderModelMenu();
      }
    }

    function scheduleAgentBalanceRefresh(delayMs = 2200, retryIfUnchanged = true) {
      if (agentChat.balanceTimer) {
        clearTimeout(agentChat.balanceTimer);
        agentChat.balanceTimer = null;
      }
      const baseline = cachedRouterBalance;
      const isRouterModel = String(agentChat.model || "").startsWith("routerai:");

      agentChat.balanceTimer = setTimeout(() => {
        agentChat.balanceTimer = null;
        if (!cardCtx.el) return;
        getRouterBalanceAsync((newVal) => {
          if (!cardCtx.el) return;
          // Если биллинг RouterAI ещё не успел списать — делаем одну повторную проверку через 3с
          if (retryIfUnchanged && isRouterModel && typeof baseline === "number" && newVal === baseline) {
            scheduleAgentBalanceRefresh(3000, false);
          }
        }, true);
      }, delayMs);
    }

    agentChat.onBalanceUpdate = (val, prev) => {
      updateAgentBalanceUI(val, prev);
    };
    routerBalanceListeners.add(agentChat.onBalanceUpdate);

    if (balancePillEl) {
      balancePillEl.addEventListener("click", () => {
        balancePillEl.classList.add("is-refreshing");
        getRouterBalanceAsync(() => {
          if (balancePillEl) balancePillEl.classList.remove("is-refreshing");
        }, true);
      });
    }

    if (cachedRouterBalance !== null) {
      updateAgentBalanceUI(cachedRouterBalance, null);
    }
    getRouterBalanceAsync(null, true);

    function getActiveTab() {
      return agentChat.tabs.find((t) => t.id === agentChat.activeTabId) || agentChat.tabs[0] || null;
    }

    function syncInputForActiveTab() {
      const tab = getActiveTab();
      const streaming = !!(tab && tab.isStreaming);
      if (streaming) {
        sendBtn.innerHTML = STOP_ICON_SVG;
        sendBtn.classList.add("is-stop");
        sendBtn.title = "Остановить генерацию";
        chatInput.disabled = true;
        chatInput.placeholder = `${getAgentModelBrand(agentChat.model).shortName} работает...`;
      } else {
        sendBtn.innerHTML = SEND_ICON_SVG;
        sendBtn.classList.remove("is-stop");
        sendBtn.title = "Отправить (Enter)";
        chatInput.disabled = false;
        chatInput.placeholder = "Спросите или дайте команду для сайта...";
      }
    }

    function renderTabsBar() {
      tabsListEl.innerHTML = "";
      agentChat.tabs.forEach((tab) => {
        const isActive = tab.id === agentChat.activeTabId;
        const pill = document.createElement("div");
        pill.className = `edge-gem-tab ${isActive ? "active" : ""} ${tab.isStreaming ? "streaming" : ""}`;
        pill.title = tab.title;
        pill.innerHTML = `
          ${tab.isStreaming ? `<span class="edge-gem-tab-pulse"></span>` : ""}
          <span class="edge-gem-tab-title">${escapeHtml(tab.title)}</span>
          ${agentChat.tabs.length > 1 ? `<button type="button" class="edge-gem-tab-close" title="Закрыть вкладку">&times;</button>` : ""}
        `;

        pill.addEventListener("click", (ev) => {
          if (ev.target.closest(".edge-gem-tab-close")) return;
          switchToTab(tab.id);
        });

        const tabClose = pill.querySelector(".edge-gem-tab-close");
        if (tabClose) {
          tabClose.addEventListener("click", (ev) => {
            ev.stopPropagation();
            closeAgentTab(tab.id);
          });
        }

        tabsListEl.appendChild(pill);
      });

      tabAddBtn.disabled = agentChat.tabs.length >= MAX_AGENT_TABS;
      tabAddBtn.title = agentChat.tabs.length >= MAX_AGENT_TABS
        ? `Максимум ${MAX_AGENT_TABS} вкладок`
        : "Новый чат (до 10 вкладок)";
    }

    function switchToTab(tabId) {
      agentChat.activeTabId = tabId;
      agentChat.tabs.forEach((t) => {
        t.paneEl.style.display = t.id === tabId ? "flex" : "none";
      });
      renderTabsBar();
      syncInputForActiveTab();
      const active = getActiveTab();
      if (active) scrollToBottom(active.paneEl);
      if (!chatInput.disabled) chatInput.focus();
    }

    function closeAgentTab(tabId) {
      const idx = agentChat.tabs.findIndex((t) => t.id === tabId);
      if (idx === -1) return;
      const [removed] = agentChat.tabs.splice(idx, 1);
      cleanupCardChat(removed);
      if (removed.paneEl) removed.paneEl.remove();

      if (agentChat.tabs.length === 0) {
        createAgentTab();
        return;
      }
      if (agentChat.activeTabId === tabId) {
        const nextTab = agentChat.tabs[Math.min(idx, agentChat.tabs.length - 1)];
        switchToTab(nextTab.id);
      } else {
        renderTabsBar();
      }
    }

    function createAgentTab() {
      if (agentChat.tabs.length >= MAX_AGENT_TABS) return null;
      tabSeq += 1;
      const paneEl = document.createElement("div");
      paneEl.className = "edge-chat-messages edge-gem-tab-pane";
      const brand = getAgentModelBrand(agentChat.model);
      paneEl.innerHTML = `
        <div class="edge-gem-hero">
          <div class="edge-gem-hero-icon ${brand.isDeepseek ? "is-deepseek" : ""}">${brand.iconSvg}</div>
          <div class="edge-gem-hero-title">Чем помочь на этой странице?</div>
          <div class="edge-gem-hero-sub">Вижу текст, кнопки, формы и могу действовать прямо на сайте</div>
          <div class="edge-gem-starter-grid">
            <button type="button" class="edge-gem-starter" data-prompt="Кратко перескажи эту страницу в 4–5 главных пунктах">
              <span class="edge-gem-starter-ico">📄</span>
              <span class="edge-gem-starter-txt"><b>Перескажи</b><small>главное в 5 пунктах</small></span>
            </button>
            <button type="button" class="edge-gem-starter" data-prompt="Найди самое важное и ключевые цифры/факты на этой странице">
              <span class="edge-gem-starter-ico">🔍</span>
              <span class="edge-gem-starter-txt"><b>Найди суть</b><small>факты и цифры</small></span>
            </button>
            <button type="button" class="edge-gem-starter" data-prompt="Сделай эту страницу удобнее для чтения: увеличь шрифт и убери лишний визуальный шум">
              <span class="edge-gem-starter-ico">🎨</span>
              <span class="edge-gem-starter-txt"><b>Удобнее читать</b><small>шрифт и чистота</small></span>
            </button>
            <button type="button" class="edge-gem-starter" data-prompt="Посмотри на экран и объясни, что здесь происходит" data-screen="1">
              <span class="edge-gem-starter-ico">📷</span>
              <span class="edge-gem-starter-txt"><b>Что на экране?</b><small>анализ скриншота</small></span>
            </button>
          </div>
        </div>
      `;

      const usedNums = new Set(agentChat.tabs.map((t) => t.num));
      let chatNum = 1;
      while (usedNums.has(chatNum)) chatNum += 1;

      const tab = {
        id: tabSeq,
        num: chatNum,
        title: `Чат ${chatNum}`,
        hasCustomTitle: false,
        paneEl,
        messages: [],
        port: null,
        isStreaming: false,
        requestSeq: 0,
        activeRequestId: 0,
        activeBubble: null,
        activeRawText: "",
        safetyTimer: null
      };

      paneEl.querySelectorAll(".edge-gem-starter").forEach((chip) => {
        chip.addEventListener("click", () => {
          if (tab.isStreaming) return;
          const p = chip.dataset.prompt;
          const withScreen = chip.dataset.screen === "1";
          sendAgentMessage(tab, p, withScreen);
        });
      });

      panesHost.appendChild(paneEl);
      agentChat.tabs.push(tab);
      switchToTab(tab.id);
      return tab;
    }

    tabAddBtn.addEventListener("click", () => {
      createAgentTab();
    });

    // Кастомный красивый селектор моделей + динамический брендинг окна
    function setActiveModel(modelId, persist = false) {
      const found = GEMINI_AGENT_MODELS.find((m) => m.id === modelId) || GEMINI_AGENT_MODELS[0];
      agentChat.model = found.id;
      modelNameEl.textContent = found.label;
      modelDot.className = `edge-gem-model-dot dot-${found.dot}`;
      modelTrigger.title = `${found.label} (${found.meta})`;

      const brand = getAgentModelBrand(found.id);
      cardEl.classList.toggle("is-deepseek-theme", brand.isDeepseek);
      if (badgeOrbEl) {
        badgeOrbEl.innerHTML = brand.iconSvg;
        badgeOrbEl.classList.toggle("is-deepseek", brand.isDeepseek);
      }
      if (badgeLabelEl) {
        badgeLabelEl.textContent = brand.title;
      }
      panesHost.querySelectorAll(".edge-gem-hero-icon").forEach((heroIconEl) => {
        heroIconEl.innerHTML = brand.iconSvg;
        heroIconEl.classList.toggle("is-deepseek", brand.isDeepseek);
      });
      syncInputForActiveTab();

      renderModelMenu();
      if (persist && isExtensionContextValid()) {
        chrome.runtime.sendMessage({ action: "saveGeminiSettings", model: found.id });
      }
    }

    function renderModelMenu() {
      const groups = {};
      for (const m of GEMINI_AGENT_MODELS) {
        if (!groups[m.group]) groups[m.group] = [];
        groups[m.group].push(m);
      }
      let html = "";
      for (const [groupName, items] of Object.entries(groups)) {
        const displayGroup =
          groupName.includes("RouterAI") && cachedRouterBalance !== null
            ? `${groupName} · ${formatRouterBalance(cachedRouterBalance)}`
            : groupName;
        html += `<div class="edge-gem-menu-group">${escapeHtml(displayGroup)}</div>`;
        for (const item of items) {
          const isSelected = item.id === agentChat.model;
          html += `
            <button type="button" class="edge-gem-menu-item ${isSelected ? "selected" : ""}" data-model-id="${escapeHtml(item.id)}">
              <span class="edge-gem-model-dot dot-${item.dot}"></span>
              <span class="edge-gem-menu-info">
                <span class="edge-gem-menu-title">${escapeHtml(item.label)}</span>
                <span class="edge-gem-menu-meta">${escapeHtml(item.meta)}</span>
              </span>
              <span class="edge-gem-menu-check">${isSelected ? "✓" : ""}</span>
            </button>
          `;
        }
      }
      modelMenu.innerHTML = html;
      modelMenu.querySelectorAll(".edge-gem-menu-item").forEach((btn) => {
        btn.addEventListener("click", (ev) => {
          ev.stopPropagation();
          setActiveModel(btn.dataset.modelId, true);
          modelMenu.style.display = "none";
          modelTrigger.classList.remove("open");
        });
      });
    }

    renderModelMenu();

    modelTrigger.addEventListener("click", (ev) => {
      ev.stopPropagation();
      const isOpen = modelMenu.style.display !== "none";
      modelMenu.style.display = isOpen ? "none" : "block";
      modelTrigger.classList.toggle("open", !isOpen);
      if (!isOpen) {
        getRouterBalanceAsync(() => {
          if (cardCtx.el && modelMenu.style.display !== "none") renderModelMenu();
        });
      }
    });

    cardEl.addEventListener("mousedown", (ev) => {
      if (modelMenu.style.display !== "none" && !modelPicker.contains(ev.target)) {
        modelMenu.style.display = "none";
        modelTrigger.classList.remove("open");
      }
    });

    openCards.push(cardCtx);
    bringCardToFront(cardCtx);
    syncLinkedGalleries(cardCtx);
    closeBtn.addEventListener("click", () => closeCard(cardCtx));
    attachCardWindowControls(cardCtx);

    function refreshUndoVisibility() {
      undoBtn.style.display = (agentHiddenElements.length > 0 || agentInjectedStyles.length > 0) ? "inline-flex" : "none";
    }
    refreshUndoVisibility();

    undoBtn.addEventListener("click", () => {
      revertAgentPageMods();
      refreshUndoVisibility();
    });

    keyBtn.addEventListener("click", () => {
      const visible = keyPanel.style.display !== "none";
      keyPanel.style.display = visible ? "none" : "block";
      keyBtn.classList.toggle("active", !visible);
      if (!visible) keyInput.focus();
    });

    keySaveBtn.addEventListener("click", () => {
      const val = keyInput.value.trim();
      if (!val) {
        keyInput.focus();
        return;
      }
      keySaveBtn.textContent = "Сохраняем...";
      if (isExtensionContextValid()) {
        chrome.runtime.sendMessage({ action: "saveGeminiSettings", apiKey: val }, () => {
          keySaveBtn.textContent = "Готово ✓";
          setTimeout(() => {
            keySaveBtn.textContent = "Сохранить";
            keyPanel.style.display = "none";
            keyBtn.classList.remove("active");
            chatInput.focus();
          }, 450);
        });
      }
    });

    keyInput.addEventListener("keydown", (ev) => {
      if (ev.key === "Enter") {
        ev.preventDefault();
        keySaveBtn.click();
      }
    });

    autoCheck.addEventListener("change", () => {
      agentChat.autoExec = autoCheck.checked;
      if (isExtensionContextValid()) {
        chrome.runtime.sendMessage({ action: "saveGeminiSettings", autoExec: agentChat.autoExec });
      }
    });

    if (inspectBtn) {
      inspectBtn.addEventListener("click", (ev) => {
        ev.stopPropagation();
        toggleElementInspector();
      });
      syncInspectorButtons();
    }

    // ==================== СКАНЕР ФАЙЛОВ НА СТРАНИЦЕ (0 ₽) ====================
    let scannedPageFiles = [];
    let activeFilesCat = "all";
    let fileHlBoxEl = null;
    let fileHlStickyTimer = null;

    function clearFileHighlight(force = false) {
      if (force && fileHlStickyTimer) {
        clearTimeout(fileHlStickyTimer);
        fileHlStickyTimer = null;
      }
      if (!force && fileHlStickyTimer) return;
      if (fileHlBoxEl) {
        fileHlBoxEl.remove();
        fileHlBoxEl = null;
      }
    }

    function resolveFileTargetElement(item) {
      if (!item) return null;
      if (item.elRef && document.contains(item.elRef)) return item.elRef;
      const url = String(item.url || "");
      const urlNoQ = url.split("?")[0];
      const host = String(item.host || "");

      // 1. Точное совпадение среди ссылок / видео / аудио / iframe
      const candidates = document.querySelectorAll("video, audio, iframe, a[href], embed[src], object[data]");
      for (const el of candidates) {
        const src = el.currentSrc || el.getAttribute("src") || el.getAttribute("href") || el.getAttribute("data") || "";
        if (!src) continue;
        let abs = src;
        try { abs = new URL(src, location.href).href; } catch (_) {}
        if (abs === url || abs.split("?")[0] === urlNoQ) return el;
        if (el.tagName === "VIDEO" || el.tagName === "AUDIO") {
          const sources = el.querySelectorAll("source[src]");
          for (const s of sources) {
            let sAbs = s.getAttribute("src") || "";
            try { sAbs = new URL(sAbs, location.href).href; } catch (_) {}
            if (sAbs === url || sAbs.split("?")[0] === urlNoQ) return el;
          }
        }
      }

      // 2. Для видео/аудио потоков (включая HLS из webRequest или встроенного плеера) — находим видимый плеер на странице
      if (item.cat === "video") {
        const vids = Array.from(document.querySelectorAll("video")).filter((v) => {
          const r = v.getBoundingClientRect();
          return r.width > 40 && r.height > 40;
        });
        if (vids.length) return vids[0];
        const iframes = Array.from(document.querySelectorAll("iframe")).filter((f) => {
          const r = f.getBoundingClientRect();
          if (r.width < 120 || r.height < 80) return false;
          const s = (f.getAttribute("src") || "").toLowerCase();
          return (host && s.includes(host)) || /video|player|embed|youtube|vk|rutube|vimeo|steam|stream|kinescope|kodik/i.test(s);
        });
        if (iframes.length) return iframes[0];
      }
      if (item.cat === "audio") {
        const auds = Array.from(document.querySelectorAll("audio"));
        if (auds.length) return auds[0];
      }
      return null;
    }

    function showFileHighlight(item, sticky = false) {
      const targetEl = resolveFileTargetElement(item);
      if (!targetEl) return false;
      if (sticky) {
        try { targetEl.scrollIntoView({ behavior: "smooth", block: "center" }); } catch (_) {}
      }
      const placeBox = () => {
        if (!document.contains(targetEl)) return;
        const r = targetEl.getBoundingClientRect();
        if (r.width < 4 || r.height < 4) return;
        if (!fileHlBoxEl) {
          fileHlBoxEl = document.createElement("div");
          fileHlBoxEl.className = "edge-file-hl-box";
          document.documentElement.appendChild(fileHlBoxEl);
        }
        fileHlBoxEl.classList.toggle("is-pulse", Boolean(sticky));
        fileHlBoxEl.style.left = `${Math.max(2, Math.round(r.left - 3))}px`;
        fileHlBoxEl.style.top = `${Math.max(2, Math.round(r.top - 3))}px`;
        fileHlBoxEl.style.width = `${Math.round(r.width + 6)}px`;
        fileHlBoxEl.style.height = `${Math.round(r.height + 6)}px`;
        fileHlBoxEl.setAttribute("data-label", (item && item.name) ? item.name.slice(0, 48) : "Элемент");
      };
      placeBox();
      if (sticky) {
        setTimeout(placeBox, 320);
        if (fileHlStickyTimer) clearTimeout(fileHlStickyTimer);
        fileHlStickyTimer = setTimeout(() => {
          fileHlStickyTimer = null;
          clearFileHighlight(true);
        }, 3200);
      }
      return true;
    }

    function dedupeAndCollapsePageFiles(list) {
      const byNorm = new Map();
      for (const it of list || []) {
        if (!it || !it.url) continue;
        let normKey = it.url.split("#")[0];
        try {
          const u = new URL(it.url);
          // Игнорируем мелкие cache-bust параметры (t, _, v) при сравнении одинаковых файлов
          normKey = `${u.origin}${u.pathname}`;
          if (!/\.[a-z0-9]{2,7}$/i.test(u.pathname)) normKey = it.url.split("#")[0];
        } catch (_) {}
        const prev = byNorm.get(normKey);
        if (!prev || (!prev.sizeText && it.sizeText) || (!prev.elRef && it.elRef)) {
          byNorm.set(normKey, prev ? { ...prev, ...it, elRef: prev.elRef || it.elRef, sizeText: it.sizeText || prev.sizeText } : it);
        }
      }

      const items = Array.from(byNorm.values());
      // Склеиваем дочерние HLS sub-плейлисты (*_audio.m3u8, *_video.m3u8, chunklist*.m3u8) если есть master.m3u8 в той же папке
      const masterDirs = new Set();
      for (const it of items) {
        if (it.ext === "M3U8" && /master|index|playlist/i.test(it.name || it.url)) {
          try {
            const u = new URL(it.url);
            const dir = u.origin + u.pathname.replace(/\/[^/]*$/, "/");
            masterDirs.add(dir);
          } catch (_) {}
        }
      }

      const cleaned = items.filter((it) => {
        if (it.ext === "M3U8" && !/master|index|playlist/i.test(it.name || it.url)) {
          try {
            const u = new URL(it.url);
            const dir = u.origin + u.pathname.replace(/\/[^/]*$/, "/");
            if (masterDirs.has(dir)) return false;
            if (/_audio\.m3u8$/i.test(u.pathname)) return false;
          } catch (_) {}
        }
        return true;
      });

      const order = { video: 0, audio: 1, doc: 2, archive: 3 };
      cleaned.sort((a, b) => {
        const aIf = a.ext === "IFRAME" ? 1 : 0;
        const bIf = b.ext === "IFRAME" ? 1 : 0;
        return aIf - bIf || (order[a.cat] ?? 9) - (order[b.cat] ?? 9) || a.name.localeCompare(b.name, "ru");
      });
      return cleaned.slice(0, 150);
    }

    function classifyDownloadExt(ext) {
      const e = String(ext || "").toLowerCase();
      if (["mp3", "wav", "ogg", "flac", "m4a", "aac", "opus", "weba", "wma"].includes(e)) return "audio";
      if (["mp4", "webm", "mkv", "mov", "m4v", "avi", "ogv", "flv", "m3u8", "mpd"].includes(e)) return "video";
      if (["pdf", "doc", "docx", "xls", "xlsx", "ppt", "pptx", "txt", "csv", "rtf", "odt", "ods", "epub", "fb2", "djvu", "md"].includes(e)) return "doc";
      if (["zip", "rar", "7z", "tar", "gz", "tgz", "bz2", "xz", "exe", "msi", "apk", "dmg", "iso", "torrent"].includes(e)) return "archive";
      return "";
    }

    function scanDownloadablePageFiles() {
      const out = [];
      const addCandidate = (rawUrl, hintName = "", forcedCat = "", explicitDownload = false, elRef = null) => {
        if (!rawUrl || typeof rawUrl !== "string") return;
        const cleanRaw = rawUrl.trim();
        if (!cleanRaw || /^(javascript:|mailto:|tel:|data:|#)/i.test(cleanRaw)) return;
        let absUrl = cleanRaw;
        try { absUrl = new URL(cleanRaw, location.href).href; } catch (_) { return; }
        if (!/^https?:\/\//i.test(absUrl)) return;

        let pathname = "";
        let host = "";
        try {
          const u = new URL(absUrl);
          pathname = decodeURIComponent(u.pathname || "");
          host = u.hostname;
        } catch (_) {}
        const baseName = pathname.split("/").filter(Boolean).pop() || "";
        const extM = baseName.match(/\.([a-zA-Z0-9]{2,7})$/);
        const ext = extM ? extM[1].toLowerCase() : "";
        let cat = classifyDownloadExt(ext) || forcedCat;
        if (!cat && explicitDownload) cat = "doc";
        if (!cat) return;

        const prettyName = (hintName && hintName.trim().length >= 2 && hintName.trim().length <= 90)
          ? hintName.trim()
          : (baseName || `${cat.toUpperCase()}-файл (${host})`);
        const dlName = baseName && ext ? baseName : (ext ? `${prettyName}.${ext}` : "");
        out.push({
          url: absUrl,
          name: prettyName,
          filename: dlName,
          ext: ext ? ext.toUpperCase() : (cat === "audio" ? "AUDIO" : cat === "video" ? "VIDEO" : "FILE"),
          cat,
          host,
          elRef
        });
      };

      // 1. Аудио и видео плееры
      document.querySelectorAll("audio, video").forEach((el) => {
        const cat = el.tagName === "AUDIO" ? "audio" : "video";
        const label = el.getAttribute("title") || el.getAttribute("aria-label") || "";
        if (el.currentSrc) addCandidate(el.currentSrc, label, cat, false, el);
        if (el.getAttribute("src")) addCandidate(el.getAttribute("src"), label, cat, false, el);
        el.querySelectorAll("source").forEach((s) => {
          if (s.getAttribute("src")) addCandidate(s.getAttribute("src"), label, cat, false, el);
        });
      });

      // 2. Ссылки <a> с файлами или атрибутом download
      document.querySelectorAll("a[href]").forEach((a) => {
        const href = a.getAttribute("href");
        const isDl = a.hasAttribute("download");
        const dlAttr = a.getAttribute("download") || "";
        const txt = (a.innerText || a.getAttribute("title") || a.getAttribute("aria-label") || "").replace(/\s+/g, " ").trim();
        addCandidate(href, dlAttr || txt, "", isDl, a);
      });

      // 3. Встроенные PDF/документы (<embed>, <object>, <iframe>)
      document.querySelectorAll("embed[src], object[data], iframe[src]").forEach((el) => {
        const src = el.getAttribute("src") || el.getAttribute("data") || "";
        addCandidate(src, el.getAttribute("title") || "", "", false, el);
      });

      // 4. Атрибуты data-src / data-audio / data-video / data-file / data-url
      document.querySelectorAll("[data-src],[data-audio],[data-video],[data-file],[data-url],[data-href]").forEach((el) => {
        for (const attr of ["data-src", "data-audio", "data-video", "data-file", "data-url", "data-href"]) {
          const v = el.getAttribute(attr);
          if (v) {
            const fc = attr === "data-audio" ? "audio" : (attr === "data-video" ? "video" : "");
            addCandidate(v, (el.getAttribute("title") || el.innerText || "").slice(0, 70), fc, false, el);
          }
        }
      });

      // 5. Подгруженные сетевые медиа/документы из PerformanceResourceTiming
      try {
        const entries = performance.getEntriesByType("resource") || [];
        for (const ent of entries) {
          if (ent && ent.name) addCandidate(ent.name, "", "", false, null);
        }
      } catch (_) {}

      return dedupeAndCollapsePageFiles(out);
    }

    function renderPageFilesList() {
      if (!filesListEl || !filesCntEl) return;
      const q = ((filesSearchInp && filesSearchInp.value) || "").trim().toLowerCase();
      const filtered = scannedPageFiles.filter((f) => {
        if (activeFilesCat !== "all" && f.cat !== activeFilesCat) return false;
        if (q && !(f.name.toLowerCase().includes(q) || f.ext.toLowerCase().includes(q) || f.url.toLowerCase().includes(q))) return false;
        return true;
      });
      filesCntEl.textContent = `(${filtered.length}${filtered.length !== scannedPageFiles.length ? ` из ${scannedPageFiles.length}` : ""})`;

      if (!filtered.length) {
        const isProtectedStreamSite = /(^|\.)(youtube\.com|youtu\.be|twitch\.tv|rutube\.ru|vk\.com|vkvideo\.ru|kinopoisk\.ru|netflix\.com)$/i.test(location.hostname);
        filesListEl.innerHTML = isProtectedStreamSite
          ? `<div class="edge-gem-files-empty">На <b>${escapeHtml(location.hostname)}</b> видео передаётся защищёнными потоковыми сегментами и не отдаётся браузеру как один прямой файл.<br><small>Прямые файлы для скачивания (PDF, архивы, MP3, MP4) появятся здесь, если они есть на странице.</small></div>`
          : `<div class="edge-gem-files-empty">Прямых файлов для скачивания не найдено.<br><small>Если аудио/видео запускается по кнопке Play — включите его на секунду и нажмите ↻.</small></div>`;
        return;
      }

      const icoMap = { audio: "🎵", video: "🎬", doc: "📄", archive: "📦" };
      filesListEl.innerHTML = filtered.map((f, i) => {
        const isStreamOnly = f.ext === "IFRAME" || f.ext === "M3U8" || f.ext === "MPD";
        const extLabel = f.ext === "M3U8" || f.ext === "MPD" ? `${f.ext} поток` : f.ext;
        return `
        <div class="edge-gem-file-row" data-frow="${i}">
          <div class="edge-gem-file-info" data-finfo="${i}">
            <div class="edge-gem-file-name" title="${escapeHtml(f.name)} (наведите, чтобы подсветить на сайте)">
              <span>${icoMap[f.cat] || "📄"}</span>
              <b>${escapeHtml(f.name)}</b>
              <span class="edge-gem-file-ext">${escapeHtml(extLabel)}</span>
              ${f.sizeText ? `<span class="edge-gem-file-size">${escapeHtml(f.sizeText)}</span>` : ""}
            </div>
            <div class="edge-gem-file-url" title="${escapeHtml(f.url)}">${escapeHtml(f.host)} · ${escapeHtml(f.url.slice(0, 80))}</div>
          </div>
          <div class="edge-gem-file-btns">
            <button type="button" class="edge-gem-fbtn" data-fhl="${i}" title="Подсветить и показать элемент на странице">👁</button>
            ${isStreamOnly
              ? `<button type="button" class="edge-gem-fbtn" data-fcp="${i}" title="Скопировать ссылку потока (для VLC / yt-dlp)">📋 Поток</button>`
              : `<button type="button" class="edge-gem-fbtn is-dl" data-fdl="${i}" title="Скачать файл напрямую">⬇ Скачать</button>`}
            ${isStreamOnly ? "" : `<button type="button" class="edge-gem-fbtn" data-fcp="${i}" title="Скопировать прямую ссылку">📋</button>`}
            <button type="button" class="edge-gem-fbtn" data-fop="${i}" title="Открыть в новой вкладке">↗</button>
          </div>
        </div>
      `;
      }).join("");

      filesListEl.querySelectorAll("[data-frow]").forEach((row) => {
        const f = filtered[Number(row.dataset.frow)];
        if (!f) return;
        row.addEventListener("mouseenter", () => showFileHighlight(f, false));
        row.addEventListener("mouseleave", () => clearFileHighlight(false));
      });

      filesListEl.querySelectorAll("[data-fhl]").forEach((btn) => {
        btn.addEventListener("click", (ev) => {
          ev.stopPropagation();
          const f = filtered[Number(btn.dataset.fhl)];
          if (!f) return;
          const ok = showFileHighlight(f, true);
          btn.textContent = ok ? "✓" : "—";
          setTimeout(() => { btn.textContent = "👁"; }, 1300);
        });
      });

      filesListEl.querySelectorAll("[data-fdl]").forEach((btn) => {
        btn.addEventListener("click", (ev) => {
          ev.stopPropagation();
          const f = filtered[Number(btn.dataset.fdl)];
          if (!f) return;
          btn.textContent = "⏳...";
          chrome.runtime.sendMessage({ action: "downloadFile", url: f.url, filename: f.filename }, (res) => {
            if (res && res.success) {
              btn.textContent = "✓ Скач.";
              setTimeout(() => { btn.textContent = "⬇ Скачать"; }, 1800);
            } else {
              // Фолбэк через браузерную ссылку
              const a = document.createElement("a");
              a.href = f.url;
              a.download = f.filename || "";
              a.target = "_blank";
              a.rel = "noopener";
              document.body.appendChild(a);
              a.click();
              a.remove();
              btn.textContent = "↗ Откр.";
              setTimeout(() => { btn.textContent = "⬇ Скачать"; }, 1800);
            }
          });
        });
      });

      filesListEl.querySelectorAll("[data-fcp]").forEach((btn) => {
        btn.addEventListener("click", (ev) => {
          ev.stopPropagation();
          const f = filtered[Number(btn.dataset.fcp)];
          if (!f) return;
          navigator.clipboard.writeText(f.url).catch(() => {});
          btn.textContent = "✓";
          setTimeout(() => { btn.textContent = "📋"; }, 1200);
        });
      });

      filesListEl.querySelectorAll("[data-fop]").forEach((btn) => {
        btn.addEventListener("click", (ev) => {
          ev.stopPropagation();
          const f = filtered[Number(btn.dataset.fop)];
          if (!f) return;
          chrome.runtime.sendMessage({ action: "openTab", url: f.url });
        });
      });
    }

    if (filesBtn && filesPanel) {
      const openOrToggleFiles = (forceOpen = null) => {
        const isOpen = filesPanel.style.display !== "none";
        const next = forceOpen === null ? !isOpen : forceOpen;
        if (next) {
          scannedPageFiles = scanDownloadablePageFiles();
          renderPageFilesList();
          filesPanel.style.display = "flex";
          filesBtn.classList.add("active");
          // Дополнительно сканируем все iframe-плееры и перехваченные webRequest медиа-потоки вкладки
          try {
            chrome.runtime.sendMessage({ action: "scanTabMedia" }, (res) => {
              if (!res || !res.success || !Array.isArray(res.items) || !res.items.length) return;
              scannedPageFiles = dedupeAndCollapsePageFiles([...scannedPageFiles, ...res.items]);
              renderPageFilesList();
            });
          } catch (_) {}
        } else {
          filesPanel.style.display = "none";
          filesBtn.classList.remove("active");
          clearFileHighlight(true);
        }
      };
      filesBtn.addEventListener("click", (ev) => {
        ev.stopPropagation();
        openOrToggleFiles(null);
      });
      const rBtn = filesPanel.querySelector("[data-f-refresh]");
      const cBtn = filesPanel.querySelector("[data-f-close]");
      if (rBtn) rBtn.addEventListener("click", (ev) => { ev.stopPropagation(); openOrToggleFiles(true); });
      if (cBtn) cBtn.addEventListener("click", (ev) => { ev.stopPropagation(); openOrToggleFiles(false); });
      filesPanel.querySelectorAll("[data-fcat]").forEach((cb) => {
        cb.addEventListener("click", (ev) => {
          ev.stopPropagation();
          activeFilesCat = cb.dataset.fcat || "all";
          filesPanel.querySelectorAll("[data-fcat]").forEach((x) => x.classList.toggle("active", x === cb));
          renderPageFilesList();
        });
      });
      if (filesSearchInp) {
        filesSearchInp.addEventListener("input", renderPageFilesList);
      }
    }

    camBtn.addEventListener("click", () => {
      agentChat.attachScreen = !agentChat.attachScreen;
      camBtn.classList.toggle("active", agentChat.attachScreen);
      camBtn.title = agentChat.attachScreen
        ? "Скриншот экрана будет прикреплён (нажмите, чтобы отключить)"
        : "Прикрепить скриншот экрана к следующему сообщению";
    });

    // Загружаем сохранённые настройки модели и (если есть) опциональный ключ Google — НИКОГДА не навязываем ввод ключа при открытии F8
    if (isExtensionContextValid()) {
      chrome.runtime.sendMessage({ action: "getGeminiSettings" }, (res) => {
        if (!cardCtx.el || !res) return;
        setActiveModel(res.model || "routerai:deepseek/deepseek-v4.1-flash-1017", false);
        agentChat.autoExec = res.autoExec !== undefined ? !!res.autoExec : true;
        autoCheck.checked = agentChat.autoExec;
        if (res.apiKey) {
          keyInput.value = res.apiKey;
        }
        // Не открываем keyPanel автоматически — сразу даём пользователю печатать в чат
        if (chatInput && !chatInput.disabled) {
          setTimeout(() => { try { chatInput.focus(); } catch (_) {} }, 20);
        }
      });
    }

    function setTabStreaming(tab, streaming) {
      tab.isStreaming = streaming;
      renderTabsBar();
      if (tab.id === agentChat.activeTabId) {
        syncInputForActiveTab();
      }
    }

    function renderActionsBox(container, actions) {
      if (!actions || actions.length === 0) return;

      const box = document.createElement("div");
      box.className = "edge-agent-actions-box";

      const listHtml = actions.map((act, i) => `
        <div class="edge-agent-action-item" data-idx="${i}">
          <span class="edge-agent-action-icon">${getActionEmoji(act.type)}</span>
          <span class="edge-agent-action-label">${escapeHtml(act.label || act.type)}</span>
          <span class="edge-agent-action-status"></span>
        </div>
      `).join("");

      box.innerHTML = `
        <div class="edge-agent-actions-list">${listHtml}</div>
        <div class="edge-agent-actions-controls">
          <button type="button" class="edge-agent-run-btn">${agentChat.autoExec ? "↺ Повторить" : "▶ Выполнить"}</button>
        </div>
      `;

      function runAll() {
        actions.forEach((act, i) => {
          const itemEl = box.querySelector(`.edge-agent-action-item[data-idx="${i}"]`);
          const statusEl = itemEl ? itemEl.querySelector(".edge-agent-action-status") : null;
          const res = executeSingleAgentAction(act);
          if (statusEl) {
            statusEl.textContent = res.ok ? `✓ ${res.note}` : `✕ ${res.note}`;
            statusEl.className = `edge-agent-action-status ${res.ok ? "ok" : "err"}`;
          }
        });
        refreshUndoVisibility();
      }

      const runBtn = box.querySelector(".edge-agent-run-btn");
      runBtn.addEventListener("click", () => {
        runAll();
        runBtn.textContent = "↺ Повторить";
      });

      container.appendChild(box);
      if (agentChat.autoExec) {
        runAll();
      }
    }

    function ensureTabPort(tab) {
      if (tab.port) return tab.port;
      const port = chrome.runtime.connect({ name: "geminiAgent" });
      tab.port = port;

      port.onDisconnect.addListener(() => {
        if (tab.port === port) {
          tab.port = null;
          if (tab.isStreaming) {
            handleTabError(tab, "Соединение с расширением прервано.", false);
          }
        }
      });

      port.onMessage.addListener((msg) => {
        if (!cardCtx.el || !msg || msg.requestId !== tab.activeRequestId) return;

        if (msg.type === "thinking") {
          if (tab.activeBubble && !tab.activeRawText) {
            const lbl = tab.activeBubble.querySelector(".edge-loading-text");
            if (lbl) lbl.textContent = `${getAgentModelBrand(agentChat.model).shortName} думает...`;
          }
          return;
        }

        if (msg.type === "chunk" && msg.delta) {
          if (tab.safetyTimer) {
            clearTimeout(tab.safetyTimer);
            tab.safetyTimer = null;
          }
          const shouldScroll = isNearBottom(tab.paneEl);
          tab.activeRawText += msg.delta;
          const { cleanText, pendingActionsBlock } = splitAgentResponse(tab.activeRawText);
          if (tab.activeBubble) {
            let html = cleanText ? formatMarkdown(cleanText, !pendingActionsBlock) : "";
            if (pendingActionsBlock) {
              html += `<div class="edge-agent-preparing">⚙ Подготавливаю действия на странице...</div>`;
            }
            tab.activeBubble.innerHTML = html;
          }
          if (shouldScroll) scrollToBottom(tab.paneEl);
          return;
        }

        if (msg.type === "done") {
          if (tab.safetyTimer) {
            clearTimeout(tab.safetyTimer);
            tab.safetyTimer = null;
          }
          const finalRaw = (msg.fullText || tab.activeRawText || "").trim();
          const { cleanText, actions } = splitAgentResponse(finalRaw);
          const shouldScroll = isNearBottom(tab.paneEl);

          if (tab.activeBubble) {
            tab.activeBubble.innerHTML = cleanText
              ? formatMarkdown(cleanText, false)
              : (actions.length ? "" : `<div class="edge-chat-muted">Готово.</div>`);
            renderActionsBox(tab.activeBubble, actions);
            if (cleanText) attachTtsBarToBubble(tab.activeBubble, cleanText);
          }
          if (finalRaw) {
            tab.messages.push({ role: "model", text: finalRaw });
          }
          tab.activeBubble = null;
          tab.activeRawText = "";
          setTabStreaming(tab, false);
          scheduleAgentBalanceRefresh(2200, true);
          if (shouldScroll) scrollToBottom(tab.paneEl);
          if (tab.id === agentChat.activeTabId) chatInput.focus();
          return;
        }

        if (msg.type === "aborted") {
          if (tab.safetyTimer) {
            clearTimeout(tab.safetyTimer);
            tab.safetyTimer = null;
          }
          const partial = splitAgentResponse(tab.activeRawText).cleanText;
          if (tab.activeBubble) {
            tab.activeBubble.innerHTML = partial
              ? formatMarkdown(partial, false)
              : `<div class="edge-chat-muted">Генерация остановлена.</div>`;
          }
          if (partial) {
            tab.messages.push({ role: "model", text: partial });
          } else if (tab.messages.length && tab.messages[tab.messages.length - 1].role === "user") {
            tab.messages.pop();
          }
          tab.activeBubble = null;
          tab.activeRawText = "";
          setTabStreaming(tab, false);
          scheduleAgentBalanceRefresh(2200, true);
          return;
        }

        if (msg.type === "error") {
          handleTabError(tab, msg.error || "Ошибка Gemini API.", !!msg.needKey);
        }
      });

      return port;
    }

    function handleTabError(tab, errorMsg, needKey) {
      if (tab.safetyTimer) {
        clearTimeout(tab.safetyTimer);
        tab.safetyTimer = null;
      }
      if (tab.messages.length && tab.messages[tab.messages.length - 1].role === "user") {
        tab.messages.pop();
      }
      const target = tab.activeBubble;
      tab.activeBubble = null;
      tab.activeRawText = "";
      setTabStreaming(tab, false);

      if (target) {
        target.innerHTML = `<div class="edge-qt-body error-text">${escapeHtml(errorMsg)}</div>`;
      }
      if (needKey) {
        keyPanel.style.display = "block";
        keyBtn.classList.add("active");
        keyInput.focus();
      }
      scrollToBottom(tab.paneEl);
    }

    async function sendAgentMessage(tab, promptText, forceScreen = false) {
      if (!tab || tab.isStreaming) return;
      const text = String(promptText || "").trim();
      if (!text) return;

      const hero = tab.paneEl.querySelector(".edge-gem-hero");
      if (hero) hero.remove();

      if (!tab.hasCustomTitle) {
        tab.hasCustomTitle = true;
        tab.title = text.length > 18 ? text.slice(0, 17) + "…" : text;
        renderTabsBar();
      }

      const includeScreen = forceScreen || agentChat.attachScreen;
      if (agentChat.attachScreen) {
        agentChat.attachScreen = false;
        camBtn.classList.remove("active");
      }

      const userBubble = document.createElement("div");
      userBubble.className = "edge-chat-msg edge-chat-msg-user";
      userBubble.textContent = includeScreen ? `📷 ${text}` : text;
      tab.paneEl.appendChild(userBubble);

      const assistantBubble = document.createElement("div");
      assistantBubble.className = "edge-chat-msg edge-chat-msg-assistant edge-explain-body";
      assistantBubble.innerHTML = `
        <div class="edge-qt-loading">
          <div class="edge-spinner"></div>
          <span class="edge-loading-text">${includeScreen ? "Делаю снимок экрана..." : "Читаю страницу..."}</span>
        </div>
      `;
      tab.paneEl.appendChild(assistantBubble);
      scrollToBottom(tab.paneEl);

      setTabStreaming(tab, true);

      let screenshotDataUrl = null;
      if (includeScreen && isExtensionContextValid()) {
        const prevVis = cardEl.style.visibility;
        cardEl.style.visibility = "hidden";
        await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(r, 35))));
        screenshotDataUrl = await new Promise((resolve) => {
          chrome.runtime.sendMessage({ action: "captureVisibleTab" }, (res) => {
            if (chrome.runtime.lastError || !res || !res.success) resolve(null);
            else resolve(res.dataUrl || null);
          });
        });
        cardEl.style.visibility = prevVis;
        const lbl = assistantBubble.querySelector(".edge-loading-text");
        if (lbl) lbl.textContent = `${getAgentModelBrand(agentChat.model).shortName} анализирует экран...`;
      }

      const pageContext = collectPageSnapshot();
      tab.messages.push({
        role: "user",
        text,
        imageDataUrl: screenshotDataUrl || undefined
      });
      tab.requestSeq += 1;
      const requestId = tab.requestSeq;
      tab.activeRequestId = requestId;
      tab.activeBubble = assistantBubble;
      tab.activeRawText = "";

      if (!isExtensionContextValid()) {
        handleTabError(tab, "Расширение было обновлено — обновите страницу (F5).", false);
        return;
      }

      tab.safetyTimer = setTimeout(() => {
        if (tab.isStreaming && tab.activeRequestId === requestId && !tab.activeRawText) {
          if (tab.port) {
            try { tab.port.postMessage({ action: "abort" }); } catch (_) {}
          }
          handleTabError(tab, `${getAgentModelBrand(agentChat.model).shortName} не ответил вовремя (таймаут 45с). Попробуйте снова.`, false);
        }
      }, 45000);

      try {
        const port = ensureTabPort(tab);
        port.postMessage({
          action: "chat",
          requestId,
          model: agentChat.model,
          pageContext,
          messages: tab.messages
        });
      } catch (err) {
        handleTabError(tab, "Ошибка подключения: " + (err.message || String(err)), false);
      }
    }

    function submitAgentInput() {
      const tab = getActiveTab();
      if (!tab) return;
      if (tab.isStreaming) {
        if (tab.port) {
          try { tab.port.postMessage({ action: "abort" }); } catch (_) {}
        }
        return;
      }
      const q = chatInput.value.trim();
      if (!q) return;
      chatInput.value = "";
      sendAgentMessage(tab, q, false);
    }

    sendBtn.addEventListener("click", submitAgentInput);
    chatInput.addEventListener("keydown", (ev) => {
      if (ev.key === "Enter" && !ev.shiftKey) {
        ev.preventDefault();
        submitAgentInput();
      }
    });

    // Создаём первую вкладку по умолчанию
    createAgentTab();

    getMountRoot().appendChild(cardEl);
    chatInput.focus();
  }

  // Глобальный перехват клавиш: F2 (перевод области экрана), F8 (мини-чат Gemini Agent) и Esc
  function onWindowKeyDown(ev) {
    if (!isExtensionContextValid()) {
      if (typeof window.__edgeTranslateCleanup === "function") window.__edgeTranslateCleanup();
      return;
    }
    if (window.top !== window.self) return;
    if (ev.repeat) return;

    if (ev.key === "Escape" && inspectorActive) {
      ev.preventDefault();
      ev.stopPropagation();
      stopElementInspector();
      return;
    }
    if (ev.key === "Escape" && screenSelectOverlay) {
      ev.preventDefault();
      ev.stopPropagation();
      closeScreenSelectOverlay();
      return;
    }
    if (ev.key === "Escape" && toolbar) {
      ev.preventDefault();
      ev.stopPropagation();
      removeToolbarOnly();
      return;
    }
    if (ev.key === "F2" && !ev.ctrlKey && !ev.altKey && !ev.metaKey && !ev.shiftKey) {
      ev.preventDefault();
      ev.stopPropagation();
      startScreenRegionSelect();
      return;
    }
    if (ev.key === "F8" && !ev.ctrlKey && !ev.altKey && !ev.metaKey && !ev.shiftKey) {
      ev.preventDefault();
      ev.stopPropagation();
      openGeminiAgentWindow();
    }
  }
  window.addEventListener("keydown", onWindowKeyDown, true);

  // Регистрируем очистку на случай обновления/переинжекции расширения
  window.__edgeTranslateCleanup = () => {
    document.removeEventListener("mousedown", onDocMouseDown);
    document.removeEventListener("mouseup", onDocMouseUp);
    window.removeEventListener("keydown", onWindowKeyDown, true);
    window.removeEventListener("error", onOwnExtError);
    window.removeEventListener("unhandledrejection", onOwnExtRejection);
    stopElementInspector();
    closeScreenSelectOverlay();
    removeToolbarOnly();
    dismissUndoOrb(true);
    stopVektorTts();
    while (openCards.length > 0) {
      closeCard(openCards[0], { allowUndo: false });
    }
  };

  // Быстрое копирование в буфер обмена
  async function copyTextToClipboard(text, btnElement) {
    let success = false;
    try {
      if (navigator.clipboard && navigator.clipboard.writeText) {
        await navigator.clipboard.writeText(text);
        success = true;
      }
    } catch (e) {
      success = false;
    }

    if (!success) {
      const ta = document.createElement("textarea");
      ta.value = text;
      ta.style.position = "fixed";
      ta.style.opacity = "0";
      document.body.appendChild(ta);
      ta.select();
      success = document.execCommand("copy");
      ta.remove();
    }

    if (btnElement) {
      const textSpan = btnElement.querySelector(".edge-btn-text");
      btnElement.classList.add("edge-copied");
      textSpan.textContent = "Скопировано! ✓";

      setTimeout(() => {
        removeToolbarOnly();
      }, 700);
    }
  }

  // Вспомогательная проверка: находится ли контейнер близко к низу прокрутки
  function isNearBottom(el, threshold = 48) {
    if (!el) return true;
    return el.scrollHeight - el.scrollTop - el.clientHeight <= threshold;
  }

  // Плавная автопрокрутка вниз
  function scrollToBottom(el) {
    if (!el) return;
    el.scrollTop = el.scrollHeight;
  }

  // Вспомогательная загрузка картинки с резервным прокси через background.js (для сайтов со строгим CSP)
  function setImageSrcWithCspFallback(imgEl, primaryUrl, fallbackUrl, onFinalFail) {
    let stage = 0;
    imgEl.referrerPolicy = "no-referrer";
    imgEl.onerror = () => {
      stage += 1;
      if (stage === 1 && fallbackUrl && fallbackUrl !== primaryUrl) {
        imgEl.src = fallbackUrl;
        return;
      }
      if (stage <= 2 && isExtensionContextValid()) {
        const proxyTarget = stage === 2 && fallbackUrl ? fallbackUrl : primaryUrl;
        chrome.runtime.sendMessage({ action: "fetchImageDataUrl", url: proxyTarget }, (res) => {
          if (chrome.runtime.lastError || !res || !res.success || !res.dataUrl) {
            if (stage === 1 && fallbackUrl && fallbackUrl !== primaryUrl) {
              stage = 2;
              chrome.runtime.sendMessage({ action: "fetchImageDataUrl", url: fallbackUrl }, (res2) => {
                if (chrome.runtime.lastError || !res2 || !res2.success || !res2.dataUrl) {
                  if (onFinalFail) onFinalFail();
                } else {
                  imgEl.onerror = null;
                  imgEl.src = res2.dataUrl;
                }
              });
            } else if (onFinalFail) {
              onFinalFail();
            }
            return;
          }
          imgEl.onerror = null;
          imgEl.src = res.dataUrl;
        });
        return;
      }
      if (onFinalFail) onFinalFail();
    };
    imgEl.src = primaryUrl;
  }

  // Отдельное окно-галерея только с картинками по теме (перетаскивание, ресайз, закрепление, зум)
  function openImageGalleryWindow(queryText, anchorEl, fallbackRect, sourceExplainCardCtx = null) {
    const cleanQuery = String(queryText || "").replace(/\s+/g, " ").trim();
    if (!cleanQuery) return;
    const searchQuery = cleanQuery.length > 90 ? cleanQuery.slice(0, 90).trim() : cleanQuery;
    const shortQuery = searchQuery.length > 26 ? searchQuery.slice(0, 25) + "…" : searchQuery;

    // Если галерея для этого же запроса уже открыта — просто поднимаем её наверх
    const existing = openCards.find(
      (c) => c.imageGalleryQuery === searchQuery.toLowerCase() && c.el && c.el.isConnected
    );
    if (existing) {
      if (sourceExplainCardCtx && !existing.linkedExplainCard) {
        existing.linkedExplainCard = sourceExplainCardCtx;
        if (!sourceExplainCardCtx.linkedGalleries) sourceExplainCardCtx.linkedGalleries = new Set();
        sourceExplainCardCtx.linkedGalleries.add(existing);
      }
      syncLinkedGalleries(existing);
      bringCardToFront(existing);
      return;
    }

    enforceCardLimit();

    const cardEl = document.createElement("div");
    cardEl.className = "edge-quick-translate-card edge-explain-card edge-images-card";
    cardEl.tabIndex = -1;
    cardEl.innerHTML = `
      <div class="edge-qt-header" title="Перетащите, чтобы переместить окно">
        <span class="edge-qt-badge images" title="${escapeHtml(searchQuery)}">
          ${IMAGE_ICON_SVG}
          <span class="edge-qt-badge-label">Картинки · ${escapeHtml(shortQuery)}</span>
        </span>
        <div class="edge-qt-header-actions">
          <button type="button" class="edge-qt-icon-btn edge-img-more-btn" title="Загрузить ещё картинки" style="display:none;">+</button>
          <button type="button" class="edge-qt-icon-btn edge-qt-pin-btn" title="Закрепить поверх прокрутки">
            ${PIN_ICON_SVG}
          </button>
          <button type="button" class="edge-qt-close" title="Закрыть">&times;</button>
        </div>
      </div>
      <div class="edge-images-restore-bar" style="display:none;">
        <button type="button" class="edge-images-restore-btn" title="Вернуть закрытое окно «Объяснить»">
          ${DEEPSEEK_SVG}
          <span>Вернуть окно «Объяснить»</span>
        </button>
      </div>
      <div class="edge-images-body">
        <div class="edge-qt-loading edge-images-loading">
          <div class="edge-spinner"></div>
          <span class="edge-loading-text">Ищу картинки...</span>
        </div>
        <div class="edge-images-grid" style="display:none;"></div>
      </div>
      <div class="edge-images-lightbox" style="display:none;"></div>
    `;

    const anchorPinned = Boolean(anchorEl && anchorEl.isConnected && getComputedStyle(anchorEl).position === "fixed");
    const restoreBarEl = cardEl.querySelector(".edge-images-restore-bar");
    const restoreBtnEl = cardEl.querySelector(".edge-images-restore-btn");

    const cardCtx = {
      el: cardEl,
      pinned: anchorPinned,
      dragCleanup: null,
      chat: null,
      imageGalleryQuery: searchQuery.toLowerCase(),
      linkedExplainCard: sourceExplainCardCtx || null,
      updateRestoreExplainBtn: (show) => {
        if (!restoreBarEl) return;
        const canRestore = Boolean(show && cardCtx.linkedExplainCard && !cardCtx.linkedExplainCard._destroyed && cardCtx.linkedExplainCard.el);
        restoreBarEl.style.display = canRestore ? "flex" : "none";
      }
    };

    if (sourceExplainCardCtx) {
      if (!sourceExplainCardCtx.linkedGalleries) sourceExplainCardCtx.linkedGalleries = new Set();
      sourceExplainCardCtx.linkedGalleries.add(cardCtx);
    }

    if (restoreBtnEl) {
      restoreBtnEl.addEventListener("click", (ev) => {
        ev.stopPropagation();
        if (cardCtx.linkedExplainCard && !cardCtx.linkedExplainCard._destroyed) {
          restoreClosedCard(cardCtx.linkedExplainCard);
        }
      });
    }

    const cardWidth = Math.min(430, Math.max(280, window.innerWidth - 28));
    const cardHeight = Math.min(450, Math.max(260, window.innerHeight - 36));
    cardEl.style.width = `${cardWidth}px`;
    cardEl.style.height = `${cardHeight}px`;

    const pinBtn = cardEl.querySelector(".edge-qt-pin-btn");
    if (anchorPinned) {
      cardEl.style.position = "fixed";
      cardEl.classList.add("is-pinned");
      if (pinBtn) {
        pinBtn.classList.add("active");
        pinBtn.title = "Открепить (будет прокручиваться со страницей)";
      }
    }

    // Ставим окно с картинками рядом с окном «Объяснить» (справа или слева, чтобы оба были видны)
    if (anchorEl && anchorEl.isConnected) {
      const aRect = anchorEl.getBoundingClientRect();
      const canPlaceRight = aRect.right + 12 + cardWidth <= window.innerWidth - 10;
      const canPlaceLeft = aRect.left - 12 - cardWidth >= 10;
      const viewportLeft = canPlaceRight
        ? aRect.right + 12
        : canPlaceLeft
          ? aRect.left - cardWidth - 12
          : Math.max(10, Math.min(aRect.left + 26, window.innerWidth - cardWidth - 12));
      const viewportTop = Math.max(10, Math.min(aRect.top, window.innerHeight - cardHeight - 12));

      if (anchorPinned) {
        cardEl.style.top = `${viewportTop}px`;
        cardEl.style.left = `${viewportLeft}px`;
      } else {
        cardEl.style.top = `${window.scrollY + viewportTop}px`;
        cardEl.style.left = `${window.scrollX + viewportLeft}px`;
      }
    } else if (fallbackRect) {
      const baseTop = window.scrollY + fallbackRect.bottom + 8;
      const baseLeft = Math.max(10, Math.min(window.scrollX + fallbackRect.left + 24, window.scrollX + window.innerWidth - cardWidth - 14));
      const pos = findNonOverlappingPosition(baseTop, baseLeft, cardWidth);
      cardEl.style.top = `${pos.top}px`;
      cardEl.style.left = `${pos.left}px`;
    } else {
      cardEl.style.top = `${window.scrollY + 60}px`;
      cardEl.style.left = `${window.scrollX + Math.max(12, window.innerWidth - cardWidth - 24)}px`;
    }

    const bodyEl = cardEl.querySelector(".edge-images-body");
    const loadingEl = cardEl.querySelector(".edge-images-loading");
    const gridEl = cardEl.querySelector(".edge-images-grid");
    const lightboxEl = cardEl.querySelector(".edge-images-lightbox");
    const moreBtn = cardEl.querySelector(".edge-img-more-btn");
    const closeBtn = cardEl.querySelector(".edge-qt-close");

    function closeLightbox() {
      lightboxEl.style.display = "none";
      lightboxEl.innerHTML = "";
    }

    function openLightbox(item) {
      lightboxEl.innerHTML = `
        <div class="edge-lightbox-bar">
          <button type="button" class="edge-lightbox-btn edge-lightbox-back" title="Вернуться к галерее">← Назад</button>
          <button type="button" class="edge-lightbox-btn edge-lightbox-open" title="Открыть оригинал в новой вкладке">↗ Оригинал</button>
        </div>
        <div class="edge-lightbox-stage">
          <img class="edge-lightbox-img" alt="" />
        </div>
      `;
      const img = lightboxEl.querySelector(".edge-lightbox-img");
      setImageSrcWithCspFallback(img, item.full || item.thumb, item.thumb, null);

      lightboxEl.querySelector(".edge-lightbox-back").addEventListener("click", (ev) => {
        ev.stopPropagation();
        closeLightbox();
      });
      lightboxEl.querySelector(".edge-lightbox-open").addEventListener("click", (ev) => {
        ev.stopPropagation();
        const url = item.full || item.thumb;
        if (url && isExtensionContextValid()) {
          chrome.runtime.sendMessage({ action: "openTab", url });
        }
      });
      lightboxEl.querySelector(".edge-lightbox-stage").addEventListener("click", () => {
        closeLightbox();
      });
      lightboxEl.style.display = "flex";
    }

    cardEl.addEventListener("mousedown", (ev) => ev.stopPropagation());
    cardEl.addEventListener("mouseup", (ev) => ev.stopPropagation());
    cardEl.addEventListener("click", (ev) => ev.stopPropagation());
    ["keydown", "keyup", "keypress"].forEach((evtName) => {
      cardEl.addEventListener(evtName, (ev) => {
        if (evtName === "keydown" && ev.key === "Escape") {
          if (lightboxEl.style.display !== "none") {
            closeLightbox();
          } else {
            closeCard(cardCtx);
          }
        }
        ev.stopPropagation();
      });
    });

    openCards.push(cardCtx);
    bringCardToFront(cardCtx);
    syncLinkedGalleries(cardCtx);
    closeBtn.addEventListener("click", () => closeCard(cardCtx));
    attachCardWindowControls(cardCtx);

    const seenUrls = new Set();
    let nextFirst = 1;
    let isLoading = false;
    let hasMore = true;

    function loadMoreImages() {
      if (isLoading || !hasMore || !cardCtx.el) return;
      if (!isExtensionContextValid()) {
        loadingEl.innerHTML = `<div class="edge-qt-body error-text">Расширение обновлено — обновите страницу (F5).</div>`;
        return;
      }
      isLoading = true;
      if (moreBtn) moreBtn.disabled = true;

      chrome.runtime.sendMessage(
        { action: "searchImages", query: searchQuery, first: nextFirst, count: 24 },
        (res) => {
          isLoading = false;
          if (!cardCtx.el) return;
          if (moreBtn) moreBtn.disabled = false;

          if (chrome.runtime.lastError || !res || !res.success) {
            if (gridEl.children.length === 0) {
              loadingEl.innerHTML = `<div class="edge-qt-body error-text">${escapeHtml((res && res.error) || "Не удалось загрузить картинки.")}</div>`;
            }
            return;
          }

          const batch = Array.isArray(res.images) ? res.images : [];
          let added = 0;

          for (const item of batch) {
            const key = item.full || item.thumb;
            if (!key || seenUrls.has(key)) continue;
            seenUrls.add(key);

            const tile = document.createElement("button");
            tile.type = "button";
            tile.className = "edge-image-tile";
            tile.title = item.title || searchQuery;

            const img = document.createElement("img");
            img.className = "edge-image-thumb";
            img.loading = "lazy";
            img.decoding = "async";
            img.alt = "";
            setImageSrcWithCspFallback(img, item.thumb || item.full, item.full, () => {
              tile.remove();
            });

            tile.appendChild(img);
            tile.addEventListener("click", () => openLightbox(item));
            gridEl.appendChild(tile);
            added += 1;
          }

          if (gridEl.children.length > 0) {
            loadingEl.style.display = "none";
            gridEl.style.display = "grid";
          } else {
            loadingEl.innerHTML = `<div class="edge-chat-muted">Картинки по запросу не найдены.</div>`;
          }

          nextFirst += Math.max(batch.length, 24);
          hasMore = Boolean(res.hasMore) && added > 0;
          if (moreBtn) {
            moreBtn.style.display = hasMore ? "inline-flex" : "none";
          }
        }
      );
    }

    if (moreBtn) {
      moreBtn.addEventListener("click", (ev) => {
        ev.stopPropagation();
        loadMoreImages();
      });
    }

    // Автоподгрузка при прокрутке до низа галереи
    bodyEl.addEventListener("scroll", () => {
      if (hasMore && !isLoading && isNearBottom(bodyEl, 120)) {
        loadMoreImages();
      }
    });

    getMountRoot().appendChild(cardEl);
    loadMoreImages();
  }

  // Запрос и показ объяснения через DeepSeek (поддержка до 10 независимых окон со стримингом)
  function fetchAndShowExplanation(text, originalRect) {
    removeToolbarOnly();
    enforceCardLimit();

    const cardEl = document.createElement("div");
    cardEl.className = "edge-quick-translate-card edge-explain-card";

    const cleanSnippet = text.trim().replace(/\s+/g, " ");
    const shortSnippet = cleanSnippet.length > 24 ? cleanSnippet.slice(0, 23) + "…" : cleanSnippet;

    cardEl.innerHTML = `
      <div class="edge-qt-header" title="Перетащите, чтобы переместить карточку">
        <span class="edge-qt-badge deepseek" title="${escapeHtml(cleanSnippet)}">
          ${DEEPSEEK_SVG}
          <span class="edge-qt-badge-label">Vektor AI · ${escapeHtml(shortSnippet)}</span>
        </span>
        <div class="edge-qt-header-actions">
          <button type="button" class="edge-gem-balance-pill edge-explain-balance-pill" style="display:none;" title="Баланс RouterAI · нажмите, чтобы обновить">
            <span class="edge-gem-balance-dot"></span>
            <span class="edge-gem-balance-val"></span>
            <span class="edge-gem-balance-delta" style="display:none;"></span>
          </button>
          <button class="edge-qt-icon-btn edge-qt-copy-result-btn" title="Копировать последний ответ" style="display:none;">
            ${COPY_ICON_SVG}
          </button>
          <button class="edge-qt-icon-btn edge-qt-pin-btn" title="Закрепить поверх прокрутки">
            ${PIN_ICON_SVG}
          </button>
          <button class="edge-qt-close" title="Закрыть">&times;</button>
        </div>
      </div>
      <div class="edge-chat-messages"></div>
      <div class="edge-chat-footer">
        <div class="edge-chat-chips">
          <button type="button" class="edge-chat-chip edge-chat-chip-images" title="Показать картинки по теме в отдельном окне">
            ${IMAGE_ICON_SVG}
            <span class="edge-chip-images-label">Показать изображения</span>
          </button>
          <button type="button" class="edge-chat-chip" data-prompt="Приведи простой и наглядный пример">Приведи пример</button>
          <button type="button" class="edge-chat-chip" data-prompt="Объясни ещё проще, как ребёнку">Объясни проще</button>
          <button type="button" class="edge-chat-chip" data-prompt="Как это использовать на практике?">Как использовать?</button>
        </div>
        <div class="edge-chat-input-row">
          <input type="text" class="edge-chat-input" placeholder="Уточнить вопрос..." autocomplete="off" />
          <button type="button" class="edge-chat-send-btn" title="Отправить (Enter)">${SEND_ICON_SVG}</button>
        </div>
      </div>
    `;

    const cardCtx = {
      el: cardEl,
      pinned: false,
      dragCleanup: null,
      chat: null
    };

    // Изоляция событий мыши и клавиатуры от хост-сайта
    cardEl.addEventListener("mousedown", (ev) => ev.stopPropagation());
    cardEl.addEventListener("mouseup", (ev) => ev.stopPropagation());
    cardEl.addEventListener("click", (ev) => ev.stopPropagation());
    ["keydown", "keyup", "keypress"].forEach((evtName) => {
      cardEl.addEventListener(evtName, (ev) => {
        if (evtName === "keydown" && ev.key === "Escape") {
          closeCard(cardCtx);
        }
        ev.stopPropagation();
      });
    });

    const cardWidth = Math.min(430, window.innerWidth - 24);
    placePopupSmart(cardEl, originalRect, {
      isFixed: false,
      gap: 8,
      pad: 12,
      estWidth: cardWidth,
      estHeight: 360,
      avoidOverlap: true
    });

    const messagesEl = cardEl.querySelector(".edge-chat-messages");
    const copyBtn = cardEl.querySelector(".edge-qt-copy-result-btn");
    const closeBtn = cardEl.querySelector(".edge-qt-close");
    const chipsContainer = cardEl.querySelector(".edge-chat-chips");
    const chatInput = cardEl.querySelector(".edge-chat-input");
    const sendBtn = cardEl.querySelector(".edge-chat-send-btn");

    cardCtx.chat = {
      originalText: text,
      originalRect: originalRect,
      mode: "api",
      messages: [],
      port: null,
      isStreaming: false,
      requestSeq: 0,
      activeRequestId: 0,
      activeBubble: null,
      activeRawText: "",
      lastAssistantText: "",
      safetyTimer: null,
      messagesEl,
      copyBtn,
      chipsContainer,
      chatInput,
      sendBtn
    };

    openCards.push(cardCtx);
    bringCardToFront(cardCtx);

    closeBtn.addEventListener("click", () => closeCard(cardCtx));
    attachCardWindowControls(cardCtx);
    attachLiveBalanceToCard(cardCtx);

    copyBtn.addEventListener("click", () => {
      if (!cardCtx.chat || !cardCtx.chat.lastAssistantText) return;
      navigator.clipboard.writeText(cardCtx.chat.lastAssistantText).catch(() => {});
      copyBtn.innerHTML = "✓";
      setTimeout(() => {
        if (copyBtn) copyBtn.innerHTML = COPY_ICON_SVG;
      }, 1000);
    });

    // Кнопка открытия/возврата отдельного окна с картинками по теме
    const showImagesBtn = chipsContainer.querySelector(".edge-chat-chip-images");
    const showImagesLabel = showImagesBtn ? showImagesBtn.querySelector(".edge-chip-images-label") : null;

    cardCtx.updateImagesBtnState = (galleryCtx) => {
      cardCtx.linkedGallery = galleryCtx || null;
      if (!showImagesBtn || !showImagesLabel) return;
      showImagesBtn.classList.remove("is-images-open", "is-images-restore");

      if (galleryCtx && openCards.includes(galleryCtx)) {
        showImagesLabel.textContent = "Изображения открыты";
        showImagesBtn.classList.add("is-images-open");
        showImagesBtn.title = "Окно с изображениями открыто · нажмите, чтобы вывести на передний план";
      } else if (galleryCtx && !galleryCtx._destroyed && galleryCtx.el) {
        showImagesLabel.textContent = "Вернуть картинки";
        showImagesBtn.classList.add("is-images-restore");
        showImagesBtn.title = "Вернуть закрытое окно с картинками";
      } else {
        showImagesLabel.textContent = "Показать изображения";
        showImagesBtn.title = "Показать картинки по теме в отдельном окне";
      }
    };

    if (showImagesBtn) {
      showImagesBtn.addEventListener("click", (ev) => {
        ev.stopPropagation();
        const linked = cardCtx.linkedGallery;
        if (linked && openCards.includes(linked)) {
          bringCardToFront(linked);
          return;
        }
        if (linked && !linked._destroyed && linked.el) {
          restoreClosedCard(linked);
          return;
        }
        openImageGalleryWindow(text, cardEl, originalRect, cardCtx);
      });
    }

    // Быстрые подсказки для продолжения диалога
    chipsContainer.querySelectorAll(".edge-chat-chip[data-prompt]").forEach((chip) => {
      chip.addEventListener("click", () => {
        if (!cardCtx.chat || cardCtx.chat.isStreaming) return;
        const promptText = chip.dataset.prompt;
        const displayLabel = chip.textContent.trim();
        chip.remove();
        if (chipsContainer.children.length === 0) {
          chipsContainer.style.display = "none";
        }
        sendFollowUpMessage(cardCtx, promptText, displayLabel);
      });
    });

    // Отправка уточняющего вопроса или остановка генерации
    function handleInputSubmit() {
      if (!cardCtx.chat) return;
      if (cardCtx.chat.isStreaming) {
        abortActiveStream(cardCtx);
        return;
      }
      const q = chatInput.value.trim();
      if (!q) return;
      chatInput.value = "";
      sendFollowUpMessage(cardCtx, q, q);
    }

    sendBtn.addEventListener("click", handleInputSubmit);
    chatInput.addEventListener("keydown", (ev) => {
      if (ev.key === "Enter" && !ev.shiftKey) {
        ev.preventDefault();
        handleInputSubmit();
      }
    });

    document.body.appendChild(cardEl);

    // Сразу запускаем потоковый запрос через API
    const initialPrompt = `Объясни, что это значит:\n\n"${text.trim()}"`;
    runChatTurn(cardCtx, initialPrompt, null);
  }

  // Обновление состояния кнопок и поля ввода при старте/окончании стрима
  function setStreamingUI(cardCtx, streaming) {
    const chat = cardCtx && cardCtx.chat;
    if (!chat) return;
    chat.isStreaming = streaming;

    const { sendBtn, chatInput, chipsContainer } = chat;
    if (sendBtn) {
      if (streaming) {
        sendBtn.innerHTML = STOP_ICON_SVG;
        sendBtn.classList.add("is-stop");
        sendBtn.title = "Остановить генерацию";
      } else {
        sendBtn.innerHTML = SEND_ICON_SVG;
        sendBtn.classList.remove("is-stop");
        sendBtn.title = "Отправить (Enter)";
      }
    }
    if (chatInput) {
      chatInput.disabled = streaming;
      chatInput.placeholder = streaming ? "Vektor AI отвечает..." : "Уточнить вопрос...";
    }
    if (chipsContainer) {
      chipsContainer.querySelectorAll(".edge-chat-chip[data-prompt]").forEach((c) => {
        c.disabled = streaming;
      });
    }
  }

  // Остановка текущей генерации для конкретного окна
  function abortActiveStream(cardCtx) {
    const chat = cardCtx && cardCtx.chat;
    if (!chat || !chat.isStreaming) return;
    if (chat.port) {
      try {
        chat.port.postMessage({ action: "abort" });
      } catch (_) {}
    } else {
      finalizeAbortedTurn(cardCtx);
    }
  }

  function finalizeAbortedTurn(cardCtx) {
    const chat = cardCtx && cardCtx.chat;
    if (!chat) return;
    if (chat.safetyTimer) {
      clearTimeout(chat.safetyTimer);
      chat.safetyTimer = null;
    }
    const partial = (chat.activeRawText || "").trim();
    if (chat.activeBubble) {
      if (partial) {
        chat.activeBubble.innerHTML = formatMarkdown(partial, false);
        chat.messages.push({ role: "assistant", content: partial });
        chat.lastAssistantText = partial;
        if (chat.copyBtn) chat.copyBtn.style.display = "flex";
      } else {
        chat.activeBubble.innerHTML = `<div class="edge-chat-muted">Генерация остановлена.</div>`;
        if (chat.messages.length > 0 && chat.messages[chat.messages.length - 1].role === "user") {
          chat.messages.pop();
        }
      }
    }
    chat.activeBubble = null;
    chat.activeRawText = "";
    setStreamingUI(cardCtx, false);
    if (typeof chat.scheduleBalanceRefresh === "function") {
      chat.scheduleBalanceRefresh(2200, true);
    }
  }

  // Отправка уточняющего вопроса пользователя в том же окне
  function sendFollowUpMessage(cardCtx, promptText, displayLabel) {
    const chat = cardCtx && cardCtx.chat;
    if (!chat || chat.isStreaming) return;
    runChatTurn(cardCtx, promptText, displayLabel || promptText);
  }

  // Обеспечить открытый порт стриминга с background.js для конкретного окна
  function ensureStreamPort(cardCtx) {
    const chat = cardCtx && cardCtx.chat;
    if (!chat) return null;
    if (chat.port) return chat.port;

    const port = chrome.runtime.connect({ name: "explainStream" });
    chat.port = port;

    port.onDisconnect.addListener(() => {
      if (cardCtx.chat && cardCtx.chat.port === port) {
        cardCtx.chat.port = null;
        if (cardCtx.chat.isStreaming) {
          const errMsg = chrome.runtime.lastError
            ? "Соединение прервано: " + chrome.runtime.lastError.message
            : "Соединение с расширением прервано.";
          handleTurnError(cardCtx, errMsg, false, false);
        }
      }
    });

    port.onMessage.addListener((msg) => {
      const c = cardCtx.chat;
      if (!c || !cardCtx.el || !msg) return;
      if (msg.requestId !== c.activeRequestId) return;

      if (msg.type === "thinking") {
        if (c.activeBubble && !c.activeRawText) {
          const label = c.activeBubble.querySelector(".edge-loading-text");
          if (label) label.textContent = "Vektor AI думает...";
        }
        return;
      }

      if (msg.type === "chunk" && msg.delta) {
        if (c.safetyTimer) {
          clearTimeout(c.safetyTimer);
          c.safetyTimer = null;
        }
        const shouldScroll = isNearBottom(c.messagesEl);
        c.activeRawText += msg.delta;
        c.lastAssistantText = c.activeRawText;
        if (c.copyBtn) c.copyBtn.style.display = "flex";

        if (c.activeBubble) {
          if (c.streamMode === "ocr_translate") {
            renderOcrTranslateBlocks(c.activeBubble, c.activeRawText, true);
          } else if (c.streamMode === "ocr_explain") {
            const cleaned = c.activeRawText.replace(/\[IMG_QUERY:\s*[^\]]*\]?/gi, "").trim();
            c.activeBubble.innerHTML = formatMarkdown(cleaned, true);
            if (typeof cardCtx.setDerivedImageQuery === "function" && !cardCtx.derivedImageQuery) {
              const mTag = c.activeRawText.match(/\[IMG_QUERY:\s*([^\]]+)\]/i);
              const mBold = cleaned.match(/\*\*([^*]{2,48})\*\*/);
              const mQuot = cleaned.match(/[«"]([^»"]{2,48})[»"]/);
              const cand = (mTag && mTag[1]) || (mBold && mBold[1]) || (mQuot && mQuot[1]) || "";
              if (cand) cardCtx.setDerivedImageQuery(cand);
            }
          } else {
            c.activeBubble.innerHTML = formatMarkdown(c.activeRawText, true);
          }
        }
        if (shouldScroll) {
          scrollToBottom(c.messagesEl);
        }
        return;
      }

      if (msg.type === "done") {
        if (c.safetyTimer) {
          clearTimeout(c.safetyTimer);
          c.safetyTimer = null;
        }
        let finalText = (msg.fullText || c.activeRawText || "").trim();
        const shouldScroll = isNearBottom(c.messagesEl);

        if (c.streamMode === "ocr_explain") {
          const mTag = finalText.match(/\[IMG_QUERY:\s*([^\]]+)\]/i);
          finalText = finalText.replace(/\[IMG_QUERY:\s*[^\]]+\]/gi, "").trim();
          if (typeof cardCtx.setDerivedImageQuery === "function") {
            const mBold = finalText.match(/\*\*([^*]{2,48})\*\*/);
            const mQuot = finalText.match(/[«"]([^»"]{2,48})[»"]/);
            const fallbackWords = finalText.replace(/[#*_`().,:;!?]/g, " ").trim().split(/\s+/).slice(0, 4).join(" ");
            const bestQ = (mTag && mTag[1]) || (mBold && mBold[1]) || (mQuot && mQuot[1]) || fallbackWords;
            if (bestQ) cardCtx.setDerivedImageQuery(bestQ);
          }
        }

        if (c.activeBubble) {
          if (c.streamMode === "ocr_translate") {
            renderOcrTranslateBlocks(c.activeBubble, finalText, false);
          } else if (c.streamMode === "ocr_link") {
            renderOcrLinkBlocks(c.activeBubble, finalText, false);
          } else {
            c.activeBubble.innerHTML = formatMarkdown(finalText, false);
          }
          if (finalText) attachTtsBarToBubble(c.activeBubble, finalText);
        }
        if (finalText) {
          c.messages.push({ role: "assistant", content: finalText });
          const parsedOcr = c.streamMode === "ocr_translate" ? parseOcrTextAndTranslation(finalText) : null;
          c.lastAssistantText = parsedOcr
            ? [parsedOcr.originalText, parsedOcr.translatedText].filter(Boolean).join("\n\n")
            : finalText;
          if (c.copyBtn) c.copyBtn.style.display = "flex";
        }
        c.activeBubble = null;
        c.activeRawText = "";
        setStreamingUI(cardCtx, false);
        if (typeof c.scheduleBalanceRefresh === "function") {
          c.scheduleBalanceRefresh(2200, true);
        } else {
          setTimeout(() => getRouterBalanceAsync(null, true), 2200);
        }
        if (shouldScroll) {
          scrollToBottom(c.messagesEl);
        }
        return;
      }

      if (msg.type === "aborted") {
        finalizeAbortedTurn(cardCtx);
        return;
      }

      if (msg.type === "error") {
        handleTurnError(cardCtx, msg.error || "Не удалось получить объяснение.", !!msg.needKey, false);
      }
    });

    return port;
  }

  // Запуск очередного хода диалога (первого или уточняющего) в конкретном окне
  function runChatTurn(cardCtx, userPrompt, visibleUserText) {
    const chat = cardCtx && cardCtx.chat;
    if (!chat || !cardCtx.el) return;

    const { messagesEl } = chat;

    if (visibleUserText) {
      const userBubble = document.createElement("div");
      userBubble.className = "edge-chat-msg edge-chat-msg-user";
      userBubble.textContent = visibleUserText;
      messagesEl.appendChild(userBubble);
    }

    const loadingLabel = visibleUserText
      ? "Vektor AI печатает..."
      : (chat.streamMode === "ocr_translate" ? "Распознаю и перевожу..." : "Vektor AI анализирует текст...");

    const assistantBubble = document.createElement("div");
    assistantBubble.className = "edge-chat-msg edge-chat-msg-assistant edge-explain-body";
    assistantBubble.innerHTML = `
      <div class="edge-qt-loading">
        <div class="edge-spinner"></div>
        <span class="edge-loading-text">${loadingLabel}</span>
      </div>
    `;
    messagesEl.appendChild(assistantBubble);
    scrollToBottom(messagesEl);

    chat.messages.push({ role: "user", content: userPrompt });
    chat.requestSeq += 1;
    const requestId = chat.requestSeq;
    chat.activeRequestId = requestId;
    chat.activeBubble = assistantBubble;
    chat.activeRawText = "";
    chat.lastRetryPrompt = userPrompt;
    chat.lastRetryVisible = visibleUserText;

    setStreamingUI(cardCtx, true);

    chat.safetyTimer = setTimeout(() => {
      if (cardCtx.chat && cardCtx.chat.isStreaming && cardCtx.chat.activeRequestId === requestId && !cardCtx.chat.activeRawText) {
        abortActiveStream(cardCtx);
        handleTurnError(cardCtx, "Запрос занял слишком много времени — сервер не ответил. Попробуйте снова.", false, false);
      }
    }, 35000);

    if (!isExtensionContextValid()) {
      handleTurnError(
        cardCtx,
        "Расширение было обновлено — обновите эту страницу (F5), чтобы продолжить.",
        false,
        false,
        true
      );
      return;
    }

    try {
      const port = ensureStreamPort(cardCtx);
      if (!port) {
        throw new Error("Не удалось открыть канал связи.");
      }
      port.postMessage({
        action: "chat",
        mode: chat.streamMode || "explain",
        requestId,
        messages: chat.messages
      });
    } catch (err) {
      const msg = err && err.message ? err.message : String(err);
      const isInvalidated = /invalidated|undefined|connect/i.test(msg);
      handleTurnError(
        cardCtx,
        isInvalidated
          ? "Расширение было обновлено — обновите эту страницу (F5), чтобы продолжить."
          : "Ошибка подключения: " + msg,
        false,
        false,
        isInvalidated
      );
    }
  }

  // Отрисовка ошибки прямо в текущем сообщении диалога (не теряя историю)
  function handleTurnError(cardCtx, errorMsg, showKeyPrompt, needLogin, needReload = false) {
    const chat = cardCtx && cardCtx.chat;
    if (!chat || !cardCtx.el) return;

    if (chat.safetyTimer) {
      clearTimeout(chat.safetyTimer);
      chat.safetyTimer = null;
    }

    if (chat.messages.length > 0 && chat.messages[chat.messages.length - 1].role === "user") {
      chat.messages.pop();
    }

    const retryPrompt = chat.lastRetryPrompt;
    const retryVisible = chat.lastRetryVisible;
    const targetBubble = chat.activeBubble;

    chat.activeBubble = null;
    chat.activeRawText = "";
    setStreamingUI(cardCtx, false);

    if (targetBubble) {
      targetBubble.innerHTML = `
        <div class="edge-qt-body error-text">${escapeHtml(errorMsg)}</div>
        <div class="edge-login-actions">
          ${needReload ? `<button type="button" class="edge-login-btn edge-reload-page-btn">🔄 Обновить страницу</button>` : ""}
          ${!needReload ? `<button type="button" class="edge-retry-btn">↺ Повторить</button>` : ""}
        </div>
      `;

      const reloadBtn = targetBubble.querySelector(".edge-reload-page-btn");
      if (reloadBtn) {
        reloadBtn.addEventListener("click", () => {
          window.location.reload();
        });
      }

      const retryBtn = targetBubble.querySelector(".edge-retry-btn");
      if (retryBtn) {
        retryBtn.addEventListener("click", () => {
          const prev = targetBubble.previousElementSibling;
          if (retryVisible && prev && prev.classList.contains("edge-chat-msg-user")) {
            prev.remove();
          }
          targetBubble.remove();
          runChatTurn(cardCtx, retryPrompt, retryVisible);
        });
      }
    }

    scrollToBottom(chat.messagesEl);
  }

  // Получение и отображение перевода (также поддерживает несколько окон до 10)
  function fetchAndShowTranslation(text, originalRect) {
    if (!isExtensionContextValid()) {
      window.location.reload();
      return;
    }
    chrome.runtime.sendMessage({ action: "translate", text: text, provider: "google" }, (response) => {
      removeToolbarOnly();
      enforceCardLimit();

      const cardEl = document.createElement("div");
      cardEl.className = "edge-quick-translate-card";
      let currentText = (response && response.success && response.translation) ? response.translation : "";

      cardEl.innerHTML = `
        <div class="edge-qt-header" title="Перетащите, чтобы переместить карточку">
          <span class="edge-qt-badge">Google (${((response && response.detectedLang) || "auto").toUpperCase()} → RU)</span>
          <div class="edge-qt-header-actions">
            <button class="edge-qt-icon-btn edge-qt-tts-result-btn" title="Озвучить перевод (0 ₽)">🔊</button>
            <button class="edge-qt-icon-btn edge-qt-copy-result-btn" title="Копировать перевод">
              ${COPY_ICON_SVG}
            </button>
            <button class="edge-qt-icon-btn edge-qt-pin-btn" title="Закрепить поверх прокрутки">
              ${PIN_ICON_SVG}
            </button>
            <button class="edge-qt-close" title="Закрыть">&times;</button>
          </div>
        </div>
        <div class="edge-qt-body js-qt-tr-mount"></div>
      `;

      const badgeSpan = cardEl.querySelector(".edge-qt-badge");
      const mountEl = cardEl.querySelector(".js-qt-tr-mount");
      mountExtTranslationVariants({
        containerEl: mountEl,
        sourceText: text,
        initialGoogle: currentText,
        initialGoogleLang: (response && response.detectedLang) || "auto",
        onUpdate: ({ engine, text: trTxt, detectedLang }) => {
          currentText = trTxt || "";
          if (badgeSpan) {
            badgeSpan.textContent = engine === "ai"
              ? "ИИ-перевод"
              : `${EXT_TR_META[engine].badge} (${(detectedLang || "auto").toUpperCase()} → RU)`;
          }
        }
      });

      const ttsResultBtn = cardEl.querySelector(".edge-qt-tts-result-btn");
      ttsResultBtn.addEventListener("click", () => {
        if (currentText) toggleVektorTts(currentText, ttsResultBtn, "⏹");
      });
      const copyResultBtn = cardEl.querySelector(".edge-qt-copy-result-btn");
      copyResultBtn.addEventListener("click", () => {
        if (!currentText) return;
        navigator.clipboard.writeText(currentText);
        copyResultBtn.innerHTML = `✓`;
        setTimeout(() => {
          copyResultBtn.innerHTML = COPY_ICON_SVG;
        }, 1000);
      });

      const cardCtx = {
        el: cardEl,
        pinned: false,
        dragCleanup: null,
        chat: null
      };

      cardEl.addEventListener("mousedown", (ev) => ev.stopPropagation());
      cardEl.addEventListener("mouseup", (ev) => ev.stopPropagation());
      cardEl.addEventListener("keydown", (ev) => {
        if (ev.key === "Escape") closeCard(cardCtx);
        ev.stopPropagation();
      });

      openCards.push(cardCtx);
      bringCardToFront(cardCtx);

      cardEl.querySelector(".edge-qt-close").addEventListener("click", () => {
        closeCard(cardCtx);
      });
      attachCardWindowControls(cardCtx);

      document.body.appendChild(cardEl);
      placePopupSmart(cardEl, originalRect, {
        isFixed: false,
        gap: 6,
        pad: 10,
        estWidth: 330,
        estHeight: 110,
        avoidOverlap: true
      });
    });
  }

  // Слушатель сообщений от контекстного меню (ПКМ) и Desktop-моста
  if (isExtensionContextValid() && chrome.runtime.onMessage) {
    chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
      if (!msg) return;
      if (msg.action === "openGeminiAgent") {
        openGeminiAgentWindow();
        return;
      }
      if (msg.action === "inspectScreenRect") {
        try {
          const result = inspectScreenRectFromDesktop(msg.rect, msg.osScale);
          sendResponse(result);
        } catch (_) {
          sendResponse({ found: false });
        }
        return true;
      }
      if (msg.action === "clickInspectedElement" && msg.clickId) {
        try {
          const el = document.querySelector(`[data-edge-f2-click-id="${CSS.escape(String(msg.clickId))}"]`);
          if (el) {
            el.click();
            sendResponse({ ok: true });
            return true;
          }
        } catch (_) {}
        sendResponse({ ok: false });
        return true;
      }
      if (msg.action === "editInspectedElement") {
        try {
          const res = editF2InspectedElement(msg);
          sendResponse(res);
        } catch (err) {
          sendResponse({ ok: false, error: (err && err.message) || "Ошибка редактирования" });
        }
        return true;
      }
      if (msg.action === "triggerExplainFromContext") {
        const rect = lastSelectionRect || {
          bottom: window.innerHeight / 3,
          left: window.innerWidth / 3,
          width: 100,
          height: 20
        };
        fetchAndShowExplanation(msg.text, rect);
      }
      if (msg.action === "triggerF2FromPopup") {
        if (window.top === window.self) startScreenRegionSelect();
      }
      if (msg.action === "toggleInspectorFromPopup") {
        if (window.top === window.self) toggleElementInspector();
      }
    });
  }

  // Экранирование HTML
  function escapeHtml(str) {
    if (!str) return "";
    const div = document.createElement("div");
    div.textContent = str;
    return div.innerHTML;
  }

  // Безопасное форматирование inline-разметки
  function formatInlineMarkdown(str) {
    let out = str;
    // Inline-код `code` (защищаем от последующих замен)
    const codeTokens = [];
    out = out.replace(/`([^`]+)`/g, (_, code) => {
      const idx = codeTokens.length;
      codeTokens.push(`<code class='edge-inline-code'>${code}</code>`);
      return `\u0000CODE${idx}\u0000`;
    });
    // Жирный **text**
    out = out.replace(/\*\*(.+?)\*\*/g, "<strong>$1</strong>");
    // Курсив *text*
    out = out.replace(/(^|[^*])\*([^*\n]+)\*/g, "$1<em>$2</em>");
    // Возвращаем inline-код
    out = out.replace(/\u0000CODE(\d+)\u0000/g, (_, idx) => codeTokens[Number(idx)]);
    return out;
  }

  // Простое и безопасное форматирование разметки ответа ИИ (с поддержкой стриминга)
  function formatMarkdown(text, isStreaming = false) {
    if (!text) return isStreaming ? `<span class="edge-stream-cursor"></span>` : "";
    const safe = escapeHtml(text);
    const lines = safe.split("\n");

    let html = "";
    let listType = null; // "ul" | "ol" | null
    let inCodeBlock = false;
    let codeLines = [];

    function closeList() {
      if (listType) {
        html += `</${listType}>`;
        listType = null;
      }
    }

    for (let i = 0; i < lines.length; i++) {
      const rawLine = lines[i];
      const trimmed = rawLine.trim();

      // Блок кода ```
      if (trimmed.startsWith("```")) {
        if (!inCodeBlock) {
          closeList();
          inCodeBlock = true;
          codeLines = [];
        } else {
          html += `<pre class="edge-code-block"><code>${codeLines.join("\n")}</code></pre>`;
          inCodeBlock = false;
          codeLines = [];
        }
        continue;
      }

      if (inCodeBlock) {
        codeLines.push(rawLine);
        continue;
      }

      // Заголовки ### / ## / #
      const headingMatch = trimmed.match(/^#{1,4}\s+(.+)$/);
      if (headingMatch) {
        closeList();
        html += `<div class="edge-explain-heading">${formatInlineMarkdown(headingMatch[1])}</div>`;
        continue;
      }

      // Маркированный список
      if (/^[-*•]\s+/.test(trimmed)) {
        if (listType !== "ul") {
          closeList();
          html += "<ul class='edge-explain-list'>";
          listType = "ul";
        }
        html += `<li>${formatInlineMarkdown(trimmed.replace(/^[-*•]\s+/, ""))}</li>`;
        continue;
      }

      // Нумерованный список
      if (/^\d+\.\s+/.test(trimmed)) {
        if (listType !== "ol") {
          closeList();
          html += "<ol class='edge-explain-list edge-explain-olist'>";
          listType = "ol";
        }
        html += `<li>${formatInlineMarkdown(trimmed.replace(/^\d+\.\s+/, ""))}</li>`;
        continue;
      }

      closeList();
      if (trimmed) {
        html += `<p class='edge-explain-p'>${formatInlineMarkdown(trimmed)}</p>`;
      }
    }

    if (inCodeBlock) {
      html += `<pre class="edge-code-block"><code>${codeLines.join("\n")}</code></pre>`;
    }
    closeList();

    if (!html) {
      html = `<p class='edge-explain-p'>${formatInlineMarkdown(safe)}</p>`;
    }

    if (isStreaming) {
      // Вставляем мигающий курсор в конец последнего текстового блока
      const cursor = `<span class="edge-stream-cursor"></span>`;
      if (html.endsWith("</p>")) {
        html = html.slice(0, -4) + cursor + "</p>";
      } else if (html.endsWith("</li></ul>")) {
        html = html.slice(0, -10) + cursor + "</li></ul>";
      } else if (html.endsWith("</li></ol>")) {
        html = html.slice(0, -10) + cursor + "</li></ol>";
      } else if (html.endsWith("</code></pre>")) {
        html = html.slice(0, -13) + cursor + "</code></pre>";
      } else {
        html += cursor;
      }
    }

    return html;
  }

  // Логгирование ошибок самого расширения (сторонние ошибки сайтов игнорируем)
  function isOwnExtensionError(filename, stack) {
    const extId = isExtensionContextValid() ? chrome.runtime.id : "";
    const f = String(filename || "");
    const s = String(stack || "");
    if (extId && (f.includes(extId) || s.includes(extId))) return true;
    return f.startsWith("chrome-extension://") || s.includes("chrome-extension://");
  }

  function onOwnExtError(ev) {
    if (!isExtensionContextValid()) return;
    const stack = (ev && ev.error && ev.error.stack) || "";
    const filename = (ev && ev.filename) || "";
    if (!isOwnExtensionError(filename, stack)) return;
    try {
      chrome.runtime.sendMessage({
        action: "reportExtensionError",
        context: "content:error",
        message: (ev && ev.message) || "Content error",
        stack: stack || `${filename}:${(ev && ev.lineno) || 0}:${(ev && ev.colno) || 0}`,
        url: location.href
      }).catch(() => {});
    } catch (_) {}
  }

  function onOwnExtRejection(ev) {
    if (!isExtensionContextValid()) return;
    const r = ev && ev.reason;
    const stack = (r && r.stack) || "";
    if (!isOwnExtensionError("", stack)) return;
    try {
      chrome.runtime.sendMessage({
        action: "reportExtensionError",
        context: "content:unhandledrejection",
        message: (r && r.message) || String(r || "Unhandled rejection"),
        stack,
        url: location.href
      }).catch(() => {});
    } catch (_) {}
  }

  window.addEventListener("error", onOwnExtError);
  window.addEventListener("unhandledrejection", onOwnExtRejection);
})();
