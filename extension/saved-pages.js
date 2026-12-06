(() => {
  const statsText = document.getElementById("statsText");
  const searchInput = document.getElementById("searchInput");
  const domainSelect = document.getElementById("domainSelect");
  const clearAllBtn = document.getElementById("clearAllBtn");
  const pagesList = document.getElementById("pagesList");

  const queueBanner = document.getElementById("queueBanner");
  const qTitle = document.getElementById("qTitle");
  const qFill = document.getElementById("qFill");
  const qDetail = document.getElementById("qDetail");
  const qStopBtn = document.getElementById("qStopBtn");

  const viewerBar = document.getElementById("viewerBar");
  const modeReaderBtn = document.getElementById("modeReaderBtn");
  const modeSnapshotBtn = document.getElementById("modeSnapshotBtn");
  const ttsPageBtn = document.getElementById("ttsPageBtn");
  const openLiveBtn = document.getElementById("openLiveBtn");
  const openOfflineTabBtn = document.getElementById("openOfflineTabBtn");
  const downloadHtmlBtn = document.getElementById("downloadHtmlBtn");
  const deletePageBtn = document.getElementById("deletePageBtn");

  const emptyState = document.getElementById("emptyState");
  const readerPane = document.getElementById("readerPane");
  const readerTitle = document.getElementById("readerTitle");
  const readerUrl = document.getElementById("readerUrl");
  const readerMeta = document.getElementById("readerMeta");
  const readerBody = document.getElementById("readerBody");
  const snapshotFrame = document.getElementById("snapshotFrame");

  let allPages = [];
  let selectedId = null;
  let selectedRecord = null;
  let viewMode = "reader"; // "reader" | "snapshot"
  let ttsActive = false;
  let ttsSession = 0;

  function formatBytes(bytes) {
    const n = Number(bytes) || 0;
    if (n < 1024) return `${n} Б`;
    if (n < 1024 * 1024) return `${Math.round(n / 1024)} КБ`;
    return `${(n / (1024 * 1024)).toFixed(2)} МБ`;
  }

  function formatDate(ts) {
    try {
      return new Date(ts).toLocaleString("ru-RU", {
        day: "2-digit",
        month: "2-digit",
        year: "numeric",
        hour: "2-digit",
        minute: "2-digit"
      });
    } catch (_) {
      return "";
    }
  }

  function pluralPages(n) {
    const a = Math.abs(n) % 100;
    const b = a % 10;
    if (a > 10 && a < 20) return `${n} страниц`;
    if (b > 1 && b < 5) return `${n} страницы`;
    if (b === 1) return `${n} страница`;
    return `${n} страниц`;
  }

  function stopTts() {
    ttsSession += 1;
    ttsActive = false;
    try { window.speechSynthesis.cancel(); } catch (_) {}
    ttsPageBtn.textContent = "🔊 Озвучить";
    ttsPageBtn.classList.remove("active");
  }

  function startOrStopTts() {
    if (ttsActive) {
      stopTts();
      return;
    }
    if (!selectedRecord || !selectedRecord.plainText || !window.speechSynthesis) return;
    const text = selectedRecord.plainText.replace(/\s+/g, " ").trim();
    if (!text) return;

    const sentences = text.split(/(?<=[.!?…\n])\s+/);
    const chunks = [];
    let cur = "";
    for (const s of sentences) {
      if ((cur + " " + s).trim().length <= 220) cur = (cur ? cur + " " : "") + s;
      else {
        if (cur) chunks.push(cur);
        cur = s.slice(0, 220);
      }
    }
    if (cur) chunks.push(cur);

    const isRu = /[а-яА-ЯёЁ]/.test(text);
    const mySession = ++ttsSession;
    ttsActive = true;
    ttsPageBtn.textContent = "⏹ Стоп";
    ttsPageBtn.classList.add("active");

    let idx = 0;
    const next = () => {
      if (mySession !== ttsSession) return;
      if (idx >= chunks.length) { stopTts(); return; }
      const u = new SpeechSynthesisUtterance(chunks[idx++]);
      u.lang = isRu ? "ru-RU" : "en-US";
      u.rate = 1.04;
      u.onend = next;
      u.onerror = () => stopTts();
      window.speechSynthesis.speak(u);
    };
    next();
  }

  function updateDomainFilterOptions() {
    const prev = domainSelect.value;
    const domains = Array.from(new Set(allPages.map((p) => p.domain).filter(Boolean))).sort();
    domainSelect.innerHTML = `<option value="">Все сайты (${domains.length})</option>`;
    for (const d of domains) {
      const opt = document.createElement("option");
      opt.value = d;
      opt.textContent = d;
      domainSelect.appendChild(opt);
    }
    if (domains.includes(prev)) domainSelect.value = prev;
  }

  function getFilteredPages() {
    const q = searchInput.value.trim().toLowerCase();
    const dom = domainSelect.value;
    return allPages.filter((p) => {
      if (dom && p.domain !== dom) return false;
      if (!q) return true;
      return (
        (p.title || "").toLowerCase().includes(q) ||
        (p.url || "").toLowerCase().includes(q) ||
        (p.domain || "").toLowerCase().includes(q) ||
        (p.searchPreview || p.excerpt || "").toLowerCase().includes(q)
      );
    });
  }

  function renderList() {
    const totalBytes = allPages.reduce((acc, p) => acc + (p.sizeBytes || 0), 0);
    statsText.textContent = `${pluralPages(allPages.length)} · ${formatBytes(totalBytes)} в локальном хранилище`;

    const filtered = getFilteredPages();
    pagesList.innerHTML = "";

    if (!filtered.length) {
      pagesList.innerHTML = `<div style="padding:20px 10px;text-align:center;color:#94a3b8;font-size:12.5px;">${
        allPages.length ? "Ничего не найдено по фильтру" : "Пока нет сохранённых страниц"
      }</div>`;
      return;
    }

    for (const p of filtered) {
      const el = document.createElement("div");
      el.className = `page-item${p.id === selectedId ? " selected" : ""}`;
      el.dataset.id = p.id;

      const top = document.createElement("div");
      top.className = "pi-top";
      if (p.favicon) {
        const img = document.createElement("img");
        img.className = "pi-fav";
        img.src = p.favicon;
        img.alt = "";
        img.addEventListener("error", () => { img.style.display = "none"; });
        top.appendChild(img);
      }
      const title = document.createElement("div");
      title.className = "pi-title";
      title.textContent = p.title || p.url;
      top.appendChild(title);

      const meta = document.createElement("div");
      meta.className = "pi-meta";
      meta.innerHTML = `<span>${p.domain || "сайт"}</span><span>·</span><span>${formatDate(p.savedAt)}</span><span>·</span><span>${formatBytes(p.sizeBytes)}</span>`;
      if (p.isSibling) {
        const b = document.createElement("span");
        b.className = "pi-badge";
        b.textContent = "Соседняя";
        meta.appendChild(b);
      }

      const ex = document.createElement("div");
      ex.className = "pi-excerpt";
      ex.textContent = p.excerpt || p.url;

      el.appendChild(top);
      el.appendChild(meta);
      el.appendChild(ex);
      el.addEventListener("click", () => selectPage(p.id));
      pagesList.appendChild(el);
    }
  }

  async function selectPage(id) {
    stopTts();
    selectedId = id;
    renderList();
    const rec = await VektorSavedDB.getPage(id);
    selectedRecord = rec;

    if (!rec) {
      viewerBar.classList.remove("show");
      readerPane.classList.remove("show");
      snapshotFrame.classList.remove("show");
      emptyState.style.display = "flex";
      return;
    }

    emptyState.style.display = "none";
    viewerBar.classList.add("show");
    readerTitle.textContent = rec.title || rec.url;
    readerUrl.textContent = rec.url;
    readerUrl.href = rec.url;
    readerMeta.textContent = `Сохранено: ${formatDate(rec.savedAt)} · ${rec.wordCount || 0} слов · ${formatBytes(rec.sizeBytes)}`;
    readerBody.innerHTML = rec.readerHtml || `<p>${(rec.plainText || "").replace(/</g, "&lt;")}</p>`;
    snapshotFrame.srcdoc = rec.html || "<html><body>Пустой снимок</body></html>";

    applyViewMode();
  }

  function applyViewMode() {
    modeReaderBtn.classList.toggle("active", viewMode === "reader");
    modeSnapshotBtn.classList.toggle("active", viewMode === "snapshot");
    readerPane.classList.toggle("show", viewMode === "reader");
    snapshotFrame.classList.toggle("show", viewMode === "snapshot");
  }

  async function reloadAll(keepSelection = true) {
    allPages = await VektorSavedDB.listPagesMeta();
    updateDomainFilterOptions();
    if (keepSelection && selectedId && allPages.some((p) => p.id === selectedId)) {
      renderList();
    } else if (allPages.length > 0) {
      await selectPage(allPages[0].id);
    } else {
      selectedId = null;
      selectedRecord = null;
      renderList();
      viewerBar.classList.remove("show");
      readerPane.classList.remove("show");
      snapshotFrame.classList.remove("show");
      emptyState.style.display = "flex";
    }
  }

  function renderQueueBanner(state) {
    if (!state || !state.running) {
      queueBanner.classList.remove("show");
      return;
    }
    const done = (state.savedCount || 0) + (state.errorCount || 0);
    const total = Math.max(1, state.total || 1);
    const pct = Math.min(100, Math.round((done / total) * 100));
    queueBanner.classList.add("show");
    qTitle.textContent = `Фоновое сохранение (${done}/${total})`;
    qFill.style.width = `${pct}%`;
    qDetail.textContent = state.currentItem ? `Сейчас: ${state.currentItem.title || state.currentItem.url}` : "";
  }

  modeReaderBtn.addEventListener("click", () => { viewMode = "reader"; applyViewMode(); });
  modeSnapshotBtn.addEventListener("click", () => { viewMode = "snapshot"; applyViewMode(); });
  ttsPageBtn.addEventListener("click", startOrStopTts);

  openLiveBtn.addEventListener("click", () => {
    if (selectedRecord && selectedRecord.url) window.open(selectedRecord.url, "_blank", "noopener");
  });

  openOfflineTabBtn.addEventListener("click", () => {
    if (!selectedRecord || !selectedRecord.html) return;
    const blob = new Blob([selectedRecord.html], { type: "text/html;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    window.open(url, "_blank");
  });

  downloadHtmlBtn.addEventListener("click", () => {
    if (!selectedRecord || !selectedRecord.html) return;
    const safeName = (selectedRecord.title || "page")
      .replace(/[<>:"/\\|?*]+/g, "_")
      .trim()
      .slice(0, 80) || "saved-page";
    const blob = new Blob([selectedRecord.html], { type: "text/html;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `${safeName}.html`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 4000);
  });

  deletePageBtn.addEventListener("click", async () => {
    if (!selectedId) return;
    stopTts();
    await VektorSavedDB.deletePage(selectedId);
    selectedId = null;
    await reloadAll(false);
  });

  clearAllBtn.addEventListener("click", async () => {
    if (!allPages.length) return;
    if (!confirm(`Удалить все сохранённые страницы (${allPages.length} шт.)?`)) return;
    stopTts();
    await VektorSavedDB.clearAll();
    selectedId = null;
    await reloadAll(false);
  });

  qStopBtn.addEventListener("click", () => {
    chrome.runtime.sendMessage({ action: "stopSiblingSaveQueue" });
  });

  searchInput.addEventListener("input", renderList);
  domainSelect.addEventListener("change", renderList);

  chrome.runtime.onMessage.addListener((msg) => {
    if (!msg) return;
    if (msg.action === "siblingQueueProgress" && msg.state) {
      renderQueueBanner(msg.state);
      if (!msg.state.running) reloadAll(true);
    }
    if (msg.action === "savedPagesUpdated") {
      reloadAll(true);
    }
  });

  chrome.runtime.sendMessage({ action: "getSiblingSaveQueue" }, (res) => {
    if (!chrome.runtime.lastError && res && res.state) renderQueueBanner(res.state);
  });

  reloadAll(false);
})();
