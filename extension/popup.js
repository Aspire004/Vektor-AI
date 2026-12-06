(() => {
  const DEFAULT_TOOLBAR_BUTTONS = {
    explain: true,
    translate: true,
    spellcheck: true,
    rewrite: true,
    tts: true,
    copy: true,
    search: true
  };

  const TOOLBAR_ITEMS = [
    { key: "explain", icon: "✨", label: "Объяснить" },
    { key: "translate", icon: "🌐", label: "Перевести" },
    { key: "spellcheck", icon: "✍️", label: "Орфография" },
    { key: "rewrite", icon: "🪄", label: "Переписать" },
    { key: "tts", icon: "🔊", label: "Озвучить" },
    { key: "copy", icon: "📋", label: "Копировать" },
    { key: "search", icon: "🔎", label: "Яндекс" }
  ];

  const verText = document.getElementById("verText");
  const savedCountBadge = document.getElementById("savedCountBadge");
  const openSavedBtn = document.getElementById("openSavedBtn");
  const openSavedInlineBtn = document.getElementById("openSavedInlineBtn");
  const openF8Btn = document.getElementById("openF8Btn");
  const openF2Btn = document.getElementById("openF2Btn");
  const inspectorBtn = document.getElementById("inspectorBtn");
  const savePageBtn = document.getElementById("savePageBtn");

  const savePanel = document.getElementById("savePanel");
  const saveMsg = document.getElementById("saveMsg");
  const saveMsgText = document.getElementById("saveMsgText");
  const siblingsWrap = document.getElementById("siblingsWrap");
  const siblingsHeadText = document.getElementById("siblingsHeadText");
  const siblingsList = document.getElementById("siblingsList");
  const sibSelectAllBtn = document.getElementById("sibSelectAllBtn");
  const sibClearAllBtn = document.getElementById("sibClearAllBtn");
  const startSiblingsBtn = document.getElementById("startSiblingsBtn");

  const queueBox = document.getElementById("queueBox");
  const queueTitle = document.getElementById("queueTitle");
  const queueBarFill = document.getElementById("queueBarFill");
  const queueCurText = document.getElementById("queueCurText");
  const queueCounter = document.getElementById("queueCounter");
  const stopQueueBtn = document.getElementById("stopQueueBtn");

  const toolbarButtonsGrid = document.getElementById("toolbarButtonsGrid");
  const resetToolbarBtn = document.getElementById("resetToolbarBtn");
  const siteDisableRow = document.getElementById("siteDisableRow");
  const siteHostText = document.getElementById("siteHostText");
  const siteDisableCheck = document.getElementById("siteDisableCheck");

  let toolbarCfg = { ...DEFAULT_TOOLBAR_BUTTONS };
  let disabledHosts = [];
  let activeTab = null;
  let activeHost = "";
  let lastBatchId = null;
  let lastBatchTitle = "";
  let currentSiblings = [];

  try {
    const v = chrome.runtime.getManifest().version;
    if (v) verText.textContent = `v${v} · автообновление`;
  } catch (_) {}

  function refreshSavedCount() {
    chrome.runtime.sendMessage({ action: "getSavedPagesCount" }, (res) => {
      if (chrome.runtime.lastError || !res) return;
      savedCountBadge.textContent = String(res.count || 0);
    });
  }

  function renderToolbarEditor() {
    toolbarButtonsGrid.innerHTML = "";
    for (const item of TOOLBAR_ITEMS) {
      const enabled = toolbarCfg[item.key] !== false;
      const lbl = document.createElement("label");
      lbl.className = `tb-chip ${enabled ? "is-on" : "is-off"}`;
      lbl.innerHTML = `
        <span class="tb-chip-lbl"><span>${item.icon}</span><span>${item.label}</span></span>
        <input type="checkbox" ${enabled ? "checked" : ""} data-key="${item.key}" />
      `;
      const cb = lbl.querySelector("input");
      cb.addEventListener("change", () => {
        toolbarCfg[item.key] = cb.checked;
        lbl.classList.toggle("is-on", cb.checked);
        lbl.classList.toggle("is-off", !cb.checked);
        chrome.storage.local.set({ toolbarButtons: { ...toolbarCfg } });
      });
      toolbarButtonsGrid.appendChild(lbl);
    }
  }

  function updateSiblingsButtonState() {
    const checked = siblingsList.querySelectorAll('input[type="checkbox"]:checked').length;
    startSiblingsBtn.disabled = checked === 0;
    startSiblingsBtn.textContent = checked > 0
      ? `▶ Сохранить выбранные (${checked} шт., по 1 в фоне)`
      : "Выберите страницы выше";
  }

  function renderSiblings(siblings) {
    currentSiblings = siblings || [];
    siblingsList.innerHTML = "";
    if (!currentSiblings.length) {
      siblingsWrap.style.display = "none";
      return;
    }
    siblingsWrap.style.display = "block";
    siblingsHeadText.textContent = `Соседние страницы (${currentSiblings.length}) · по 1 в фоне:`;

    let autoChecked = 0;
    currentSiblings.forEach((sib, idx) => {
      const row = document.createElement("label");
      row.className = "sib-row";
      const precheck = !sib.alreadySaved && sib.sameSection && autoChecked < 5;
      if (precheck) autoChecked += 1;

      const cb = document.createElement("input");
      cb.type = "checkbox";
      cb.checked = precheck;
      cb.dataset.idx = String(idx);
      cb.addEventListener("change", updateSiblingsButtonState);

      const titleSpan = document.createElement("span");
      titleSpan.className = "sib-title";
      titleSpan.textContent = sib.title || sib.url;
      titleSpan.title = sib.url;

      row.appendChild(cb);
      row.appendChild(titleSpan);
      if (sib.alreadySaved) {
        const tag = document.createElement("span");
        tag.className = "sib-tag";
        tag.textContent = "уже есть";
        row.appendChild(tag);
      }
      siblingsList.appendChild(row);
    });
    updateSiblingsButtonState();
  }

  function renderQueueState(state) {
    if (!state || (!state.running && state.total === 0)) {
      queueBox.classList.remove("show");
      return;
    }
    const done = (state.savedCount || 0) + (state.errorCount || 0);
    const total = Math.max(1, state.total || 1);
    const pct = Math.min(100, Math.round((done / total) * 100));

    if (state.running) {
      queueBox.classList.add("show");
      queueTitle.textContent = "Фоновое сохранение (по 1 вкладке)...";
      queueBarFill.style.width = `${pct}%`;
      queueCounter.textContent = `${done}/${total}`;
      queueCurText.textContent = state.currentItem
        ? `Читаю: ${state.currentItem.title || state.currentItem.url}`
        : "Подготовка...";
      stopQueueBtn.style.display = "inline-block";
    } else {
      queueBox.classList.add("show");
      queueTitle.textContent = state.cancelled
        ? `Остановлено (сохранено ${state.savedCount} из ${total})`
        : `✓ Готово: сохранено ${state.savedCount} из ${total}`;
      queueBarFill.style.width = "100%";
      queueCounter.textContent = `${done}/${total}`;
      queueCurText.textContent = state.errorCount > 0 ? `Пропущено с ошибкой: ${state.errorCount}` : "Все страницы в менеджере";
      stopQueueBtn.style.display = "none";
      refreshSavedCount();
    }
  }

  // Загрузка настроек и активной вкладки
  chrome.storage.local.get(["toolbarButtons", "disabledToolbarHosts"], (res) => {
    if (res && res.toolbarButtons) {
      toolbarCfg = { ...DEFAULT_TOOLBAR_BUTTONS, ...res.toolbarButtons };
    }
    if (res && Array.isArray(res.disabledToolbarHosts)) {
      disabledHosts = res.disabledToolbarHosts;
    }
    renderToolbarEditor();

    chrome.tabs.query({ active: true, currentWindow: true }, (tabs) => {
      activeTab = tabs && tabs[0];
      if (activeTab && /^https?:\/\//i.test(activeTab.url || "")) {
        try {
          activeHost = new URL(activeTab.url).hostname;
          siteHostText.textContent = activeHost;
          siteDisableCheck.checked = disabledHosts.includes(activeHost);
          siteDisableRow.style.display = "flex";
        } catch (_) {}
      }
    });
  });

  refreshSavedCount();
  chrome.runtime.sendMessage({ action: "getSiblingSaveQueue" }, (res) => {
    if (!chrome.runtime.lastError && res && res.state && res.state.running) {
      renderQueueState(res.state);
    }
  });

  chrome.runtime.onMessage.addListener((msg) => {
    if (!msg) return;
    if (msg.action === "siblingQueueProgress" && msg.state) {
      renderQueueState(msg.state);
    }
    if (msg.action === "savedPagesUpdated") {
      if (typeof msg.count === "number") savedCountBadge.textContent = String(msg.count);
      else refreshSavedCount();
    }
  });

  // Кнопки управления вкладкой
  openF8Btn.addEventListener("click", () => {
    chrome.runtime.sendMessage({ action: "openF8FromPopup" }, () => window.close());
  });

  openF2Btn.addEventListener("click", () => {
    chrome.runtime.sendMessage({ action: "openF2FromPopup" }, () => window.close());
  });

  inspectorBtn.addEventListener("click", () => {
    chrome.runtime.sendMessage({ action: "toggleInspectorFromPopup" }, () => window.close());
  });

  const openManager = () => {
    chrome.runtime.sendMessage({ action: "openSavedPagesManager" }, () => window.close());
  };
  openSavedBtn.addEventListener("click", openManager);
  openSavedInlineBtn.addEventListener("click", openManager);

  // Сохранить текущую страницу + предложить соседние
  savePageBtn.addEventListener("click", () => {
    savePageBtn.disabled = true;
    savePageBtn.textContent = "⏳ Сохраняю...";
    savePanel.classList.remove("show");

    chrome.runtime.sendMessage({ action: "saveActivePageFromPopup", tabId: activeTab ? activeTab.id : null }, (res) => {
      savePageBtn.disabled = false;
      savePageBtn.textContent = "💾 Сохранить стр.";

      if (chrome.runtime.lastError || !res || !res.success) {
        savePanel.classList.add("show");
        saveMsg.classList.add("err");
        saveMsgText.textContent = "⚠️ " + ((res && res.error) || "Не удалось сохранить страницу");
        siblingsWrap.style.display = "none";
        return;
      }

      savePanel.classList.add("show");
      saveMsg.classList.remove("err");
      const kb = Math.max(1, Math.round((res.saved.sizeBytes || 0) / 1024));
      saveMsgText.textContent = res.saved.updatedExisting
        ? `✓ Обновлено (${kb} КБ)`
        : `✓ Сохранено (${kb} КБ)`;
      if (typeof res.totalCount === "number") {
        savedCountBadge.textContent = String(res.totalCount);
      }
      lastBatchId = res.batchId;
      lastBatchTitle = res.batchTitle;
      renderSiblings(res.siblings || []);
    });
  });

  sibSelectAllBtn.addEventListener("click", () => {
    siblingsList.querySelectorAll('input[type="checkbox"]').forEach((cb) => { cb.checked = true; });
    updateSiblingsButtonState();
  });

  sibClearAllBtn.addEventListener("click", () => {
    siblingsList.querySelectorAll('input[type="checkbox"]').forEach((cb) => { cb.checked = false; });
    updateSiblingsButtonState();
  });

  startSiblingsBtn.addEventListener("click", () => {
    const selected = [];
    siblingsList.querySelectorAll('input[type="checkbox"]:checked').forEach((cb) => {
      const idx = Number(cb.dataset.idx);
      if (currentSiblings[idx]) selected.push(currentSiblings[idx]);
    });
    if (!selected.length) return;
    chrome.runtime.sendMessage({
      action: "startSiblingSaveQueue",
      items: selected,
      batchId: lastBatchId,
      batchTitle: lastBatchTitle
    }, (res) => {
      if (res && res.state) {
        siblingsWrap.style.display = "none";
        renderQueueState(res.state);
      }
    });
  });

  stopQueueBtn.addEventListener("click", () => {
    chrome.runtime.sendMessage({ action: "stopSiblingSaveQueue" }, (res) => {
      if (res && res.state) renderQueueState(res.state);
    });
  });

  resetToolbarBtn.addEventListener("click", () => {
    toolbarCfg = { ...DEFAULT_TOOLBAR_BUTTONS };
    chrome.storage.local.set({ toolbarButtons: { ...toolbarCfg } });
    renderToolbarEditor();
  });

  siteDisableCheck.addEventListener("change", () => {
    if (!activeHost) return;
    const set = new Set(disabledHosts);
    if (siteDisableCheck.checked) set.add(activeHost);
    else set.delete(activeHost);
    disabledHosts = Array.from(set);
    chrome.storage.local.set({ disabledToolbarHosts: disabledHosts });
  });
})();
