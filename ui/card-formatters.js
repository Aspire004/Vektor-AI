(() => {
  "use strict";

  window.createVektorCardFormatters = function createVektorCardFormatters(deps = {}) {
    const { vIcon, COPY_SVG, bodyArea, esc } = deps;

  function formatInline(s) {
    const codeSlots = [];
    const linkSlots = [];
    const unescAmp = (u) => String(u || "").replace(/&amp;/g, "&");
    const makeLink = (rawUrl, labelHtml) => {
      const cleanUrl = unescAmp(rawUrl).trim();
      if (!/^https?:\/\//i.test(cleanUrl)) return labelHtml;
      const safeAttr = esc(cleanUrl);
      const idx = linkSlots.length;
      linkSlots.push(`<a class="md-link" href="#" data-md-url="${safeAttr}" title="Открыть в браузере: ${safeAttr}">${labelHtml}</a>`);
      return `\u0000LNK${idx}\u0000`;
    };

    // 1. Прячем инлайн-код, чтобы ссылки и звёздочки внутри `...` не парсились
    let out = String(s || "").replace(/`([^`]+)`/g, (_m, code) => {
      const idx = codeSlots.length;
      codeSlots.push(`<code>${code}</code>`);
      return `\u0000COD${idx}\u0000`;
    });

    // 2. Markdown-ссылки [текст](https://...) (включая круглые скобки в URL, как в Википедии)
    out = out.replace(/\[([^\]]+)\]\((https?:\/\/[^\s<()>]+(?:\([^\s<()>]*\)[^\s<()>]*)*)\)/g, (_m, label, url) => {
      let lbl = label.replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>").replace(/\*([^*]+)\*/g, "<em>$1</em>");
      return makeLink(url, lbl);
    });

    // 3. Обычные (голые) URL https://... / http://... с отсечением финальной пунктуации
    out = out.replace(/(^|[\s(>«„"'])((?:https?:\/\/)[^\s<>"]+)/g, (_m, lead, rawUrl) => {
      let url = rawUrl;
      let trail = "";
      while (url.length > 0) {
        const last = url[url.length - 1];
        if (/[.,;:!?»"'’]/.test(last)) {
          trail = last + trail;
          url = url.slice(0, -1);
          continue;
        }
        if (last === ")" || last === "]") {
          const open = last === ")" ? "(" : "[";
          const opens = (url.match(new RegExp("\\" + open, "g")) || []).length;
          const closes = (url.match(new RegExp("\\" + last, "g")) || []).length;
          if (closes > opens) {
            trail = last + trail;
            url = url.slice(0, -1);
            continue;
          }
        }
        break;
      }
      if (!/^https?:\/\/\S+/.test(url)) return lead + rawUrl;
      return lead + makeLink(url, url) + trail;
    });

    // 4. Жирный и курсив
    out = out.replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>");
    out = out.replace(/\*([^*]+)\*/g, "<em>$1</em>");

    // 5. Возвращаем ссылки и инлайн-код на место
    if (linkSlots.length) out = out.replace(/\u0000LNK(\d+)\u0000/g, (_m, i) => linkSlots[Number(i)] || "");
    if (codeSlots.length) out = out.replace(/\u0000COD(\d+)\u0000/g, (_m, i) => codeSlots[Number(i)] || "");
    return out;
  }

  function langFromPath(filePath) {
    const ext = String(filePath || "").split(".").pop().toLowerCase();
    const map = {
      py: "python", js: "javascript", mjs: "javascript", cjs: "javascript",
      ts: "typescript", tsx: "tsx", jsx: "jsx", html: "html", htm: "html",
      css: "css", scss: "scss", json: "json", yaml: "yaml", yml: "yaml",
      ino: "cpp", cpp: "cpp", cc: "cpp", h: "cpp", hpp: "cpp", c: "c",
      cs: "csharp", java: "java", go: "go", rs: "rust", php: "php",
      rb: "ruby", sql: "sql", sh: "bash", bat: "bat", cmd: "cmd",
      ps1: "powershell", xml: "xml", md: "markdown", lua: "lua", txt: "text"
    };
    return map[ext] || ext || "code";
  }

  function highlightCodeSafe(rawCode, lang) {
    // Простая безопасная подсветка: сначала экранируем HTML, затем подсвечиваем токены в один проход (без порчи HTML-сущностей)
    const src = String(rawCode || "");
    const l = String(lang || "").toLowerCase();
    if (l === "text" || l === "txt" || src.length > 50000) return esc(src);
    const tokenRe = /(\/\/[^\n]*|\/\*[\s\S]*?\*\/|#[^\n]*)|(&quot;(?:\\.|[^&]|&(?!quot;))*?&quot;|&#39;(?:\\.|[^&]|&(?!#39;))*?&#39;|`[^`]*`)|(\b(?:def|class|import|from|return|if|elif|else|for|while|try|except|finally|with|as|pass|break|continue|lambda|async|await|yield|True|False|None|function|const|let|var|new|switch|case|default|public|private|protected|static|void|int|float|double|bool|char|string|String|struct|enum|unsigned|long|const|auto|include|define|namespace|using|true|false|null|nullptr|undefined|SELECT|FROM|WHERE|INSERT|UPDATE|DELETE|CREATE|TABLE)\b)|(\b\d+(?:\.\d+)?\b)|(\b[A-Za-z_][A-Za-z0-9_]*(?=\s*\())/g;
    const escaped = esc(src).replace(/"/g, "&quot;").replace(/'/g, "&#39;");
    return escaped.replace(tokenRe, (m, com, str, kw, num, fn) => {
      if (com) return `<span class="tok-com">${com}</span>`;
      if (str) return `<span class="tok-str">${str}</span>`;
      if (kw) return `<span class="tok-kw">${kw}</span>`;
      if (num) return `<span class="tok-num">${num}</span>`;
      if (fn) return `<span class="tok-fn">${fn}</span>`;
      return m;
    });
  }

  function buildCodeBlockHtml(rawCode, lang, opts = {}) {
    const codeStr = String(rawCode || "");
    const linesCount = codeStr ? codeStr.split(/\r?\n/).length : 0;
    const langLbl = String(lang || "code").trim() || "code";
    const fileLabel = opts.fileName ? ` · ${opts.fileName}` : "";
    const linesWord = (n) => (n % 10 === 1 && n % 100 !== 11 ? "строка" : (n % 10 >= 2 && n % 10 <= 4 && (n % 100 < 12 || n % 100 > 14)) ? "строки" : "строк");
    const metaLbl = linesCount > 1 ? `<span class="code-block-meta">${linesCount} ${linesWord(linesCount)}</span>` : "";
    const collapsible = !opts.streaming && linesCount > 12;
    const startCollapsed = collapsible && opts.startCollapsed !== false;
    const cls = `code-block-wrap${opts.streaming ? " is-streaming" : ""}${collapsible ? " is-collapsible" : ""}${startCollapsed ? " is-collapsed" : ""}`;
    const expandBtn = collapsible
      ? `<button type="button" class="code-expand-btn" data-lines="${linesCount}">${startCollapsed ? "⤢ Развернуть" : "⤡ Свернуть"}</button>`
      : "";
    const dlBtn = opts.showDownload
      ? `<button type="button" class="code-dl-btn" data-lang="${esc(langLbl)}" data-fname="${esc(opts.fileName || "")}">⬇ Скачать</button>`
      : "";
    const canPreview = !opts.streaming && Boolean(codeStr.trim()) && /^(?:html?|svg|mermaid|mmd)$/i.test(langLbl);
    const previewBtn = canPreview
      ? `<button type="button" class="code-preview-btn" data-lang="${esc(langLbl)}" data-fname="${esc(opts.fileName || "")}" title="Открыть живой предпросмотр в Live Canvas">${vIcon("play", 11)} Предпросмотр</button>`
      : "";
    const expandBar = collapsible
      ? `<button type="button" class="code-expand-bar" data-lines="${linesCount}">${startCollapsed ? `⤢ Развернуть весь код (${linesCount} строк)` : "⤡ Свернуть код"}</button>`
      : "";
    const highlighted = opts.streaming ? esc(codeStr) : highlightCodeSafe(codeStr, langLbl);
    return `<div class="${cls}"><div class="code-block-head"><span class="code-block-lang" title="${esc(langLbl + fileLabel)}">${esc(langLbl)}${esc(fileLabel)}${metaLbl}</span><div class="code-head-actions">${previewBtn}${expandBtn}<button type="button" class="code-copy-btn">📋 Копировать</button>${dlBtn}</div></div><div class="code-body"><pre><code>${highlighted}</code></pre></div>${expandBar}</div>`;
  }

  function formatMd(raw, streaming) {
    // Если модель выплюнула сырой многострочный <svg>...</svg> без ``` — оборачиваем в сворачиваемый код-блок
    let prepared = String(raw || "").trim();
    if (prepared.includes("<svg")) {
      const parts = prepared.split(/(```[\s\S]*?```)/g);
      prepared = parts.map((seg, idx) => {
        if (idx % 2 === 1) return seg;
        return seg.replace(/<svg\b[^>]*>[\s\S]*?(?:<\/svg>|$)/gi, (svgBlock) => {
          if (svgBlock.split(/\r?\n/).length <= 4 && svgBlock.length < 300) return svgBlock;
          return `\n\`\`\`svg\n${svgBlock.trim()}\n\`\`\`\n`;
        });
      }).join("");
    }
    const rawLines = prepared.split(/\r?\n/);
    let html = "", inCode = false, codeLang = "", codeBuf = [], list = null;
    const closeList = () => { if (list) { html += `</${list}>`; list = null; } };
    const flushCode = (isOpenAtEnd = false) => {
      html += buildCodeBlockHtml(codeBuf.join("\n"), codeLang || "code", {
        streaming: Boolean(streaming && isOpenAtEnd),
        showDownload: true,
        startCollapsed: true
      });
    };
    const splitTableRow = (lineStr) => {
      let s = String(lineStr || "").trim();
      if (s.startsWith("|")) s = s.slice(1);
      if (s.endsWith("|")) s = s.slice(0, -1);
      return s.split("|").map((c) => c.trim());
    };
    const isTableSep = (lineStr) => {
      const s = String(lineStr || "").trim();
      if (!s.includes("|") || !s.includes("-")) return false;
      const cells = splitTableRow(s);
      return cells.length >= 2 && cells.every((c) => /^:?-{2,}:?$/.test(c));
    };

    for (let i = 0; i < rawLines.length; i++) {
      const rawLine = rawLines[i];
      const tRaw = rawLine.trim();
      if (tRaw.startsWith("```")) {
        closeList();
        if (!inCode) {
          inCode = true;
          codeLang = tRaw.slice(3).trim().replace(/[^a-zA-Z0-9_+#.-]/g, "").slice(0, 20);
          codeBuf = [];
        } else {
          flushCode(false);
          inCode = false;
          codeLang = "";
        }
        continue;
      }
      if (inCode) { codeBuf.push(rawLine); continue; }

      // Распознаём Markdown-таблицы: строка заголовка + разделитель |---|---| (+ 0..N строк данных)
      if (tRaw.includes("|") && i + 1 < rawLines.length && isTableSep(rawLines[i + 1])) {
        closeList();
        const headCells = splitTableRow(tRaw);
        const sepCells = splitTableRow(rawLines[i + 1]);
        const aligns = sepCells.map((c) => {
          if (c.startsWith(":") && c.endsWith(":")) return "center";
          if (c.endsWith(":")) return "right";
          return "left";
        });
        const colCount = Math.max(headCells.length, sepCells.length);
        let tHtml = `<div class="md-table-wrap"><table class="md-table"><thead><tr>`;
        for (let c = 0; c < colCount; c++) {
          const al = aligns[c] || "left";
          tHtml += `<th style="text-align:${al};">${formatInline(esc(headCells[c] || ""))}</th>`;
        }
        tHtml += `</tr></thead><tbody>`;
        i += 2;
        while (i < rawLines.length) {
          const rowRaw = rawLines[i].trim();
          if (!rowRaw || !rowRaw.includes("|") || rowRaw.startsWith("```")) {
            i--;
            break;
          }
          const rCells = splitTableRow(rowRaw);
          tHtml += `<tr>`;
          for (let c = 0; c < colCount; c++) {
            const al = aligns[c] || "left";
            tHtml += `<td style="text-align:${al};">${formatInline(esc(rCells[c] || ""))}</td>`;
          }
          tHtml += `</tr>`;
          i++;
        }
        tHtml += `</tbody></table></div>`;
        html += tHtml;
        continue;
      }

      const t = esc(tRaw);
      if (/^[-*•]\s+/.test(t)) {
        if (list !== "ul") { closeList(); html += "<ul>"; list = "ul"; }
        html += `<li>${formatInline(t.replace(/^[-*•]\s+/, ""))}</li>`;
        continue;
      }
      if (/^\d+\.\s+/.test(t)) {
        if (list !== "ol") { closeList(); html += "<ol>"; list = "ol"; }
        html += `<li>${formatInline(t.replace(/^\d+\.\s+/, ""))}</li>`;
        continue;
      }
      closeList();
      if (/^#{1,3}\s+/.test(t)) {
        html += `<h4 class="md-h">${formatInline(t.replace(/^#{1,3}\s+/, ""))}</h4>`;
      } else if (t) {
        html += `<p>${formatInline(t.replace(/^#{1,4}\s+/, ""))}</p>`;
      }
    }
    if (inCode) flushCode(true);
    closeList();
    if (streaming) html += `<span class="stream-cursor"></span>`;
    return html || (streaming ? `<span class="stream-cursor"></span>` : "");
  }

  bodyArea.addEventListener("click", async (ev) => {
    const mdLink = ev.target && ev.target.closest && ev.target.closest("a.md-link[data-md-url]");
    if (mdLink) {
      ev.preventDefault();
      const href = mdLink.getAttribute("data-md-url") || "";
      if (/^https?:\/\//i.test(href)) {
        window.desktopAI.openExternal(href);
      }
      return;
    }
    const copyBtn = ev.target && ev.target.closest && ev.target.closest(".code-copy-btn");
    if (copyBtn) {
      const wrap = copyBtn.closest(".code-block-wrap");
      const codeEl = wrap && wrap.querySelector("pre code");
      if (!codeEl) return;
      window.desktopAI.copyText(codeEl.textContent || "");
      copyBtn.classList.add("is-copied");
      copyBtn.textContent = "✓ Скопировано";
      setTimeout(() => {
        copyBtn.classList.remove("is-copied");
        copyBtn.textContent = "📋 Копировать";
      }, 1300);
      return;
    }

    const expTrigger = ev.target && ev.target.closest && ev.target.closest(".code-expand-btn, .code-expand-bar");
    if (expTrigger) {
      const wrap = expTrigger.closest(".code-block-wrap");
      if (!wrap) return;
      const collapsedNow = wrap.classList.toggle("is-collapsed");
      const lines = expTrigger.dataset.lines || "";
      const headBtn = wrap.querySelector(".code-expand-btn");
      const barBtn = wrap.querySelector(".code-expand-bar");
      if (headBtn) headBtn.textContent = collapsedNow ? "⤢ Развернуть" : "⤡ Свернуть";
      if (barBtn) barBtn.textContent = collapsedNow ? `⤢ Развернуть весь код (${lines} строк)` : "⤡ Свернуть код";
      return;
    }

    const prevBtn = ev.target && ev.target.closest && ev.target.closest(".code-preview-btn");
    if (prevBtn && typeof window.__vektorOpenCodeInCanvas === "function") {
      const wrap = prevBtn.closest(".code-block-wrap");
      const codeEl = wrap && wrap.querySelector("pre code");
      if (!codeEl) return;
      const lang = prevBtn.dataset.lang || "html";
      const fname = prevBtn.dataset.fname || "";
      window.__vektorOpenCodeInCanvas({
        content: codeEl.textContent || "",
        lang,
        title: fname || (lang.toLowerCase() === "mermaid" || lang.toLowerCase() === "mmd" ? "Диаграмма Mermaid" : (lang.toLowerCase() === "svg" ? "SVG-графика" : "HTML-предпросмотр"))
      });
      return;
    }

    const dlBtn = ev.target && ev.target.closest && ev.target.closest(".code-dl-btn");
    if (dlBtn && window.desktopAI.saveCodeSnippet) {
      const wrap = dlBtn.closest(".code-block-wrap");
      const codeEl = wrap && wrap.querySelector("pre code");
      if (!codeEl) return;
      const res = await window.desktopAI.saveCodeSnippet({
        code: codeEl.textContent || "",
        lang: dlBtn.dataset.lang || "",
        suggestedName: dlBtn.dataset.fname || ""
      });
      if (res && res.ok) {
        dlBtn.classList.add("is-copied");
        dlBtn.textContent = "✓ Сохранено";
        setTimeout(() => {
          dlBtn.classList.remove("is-copied");
          dlBtn.textContent = "⬇ Скачать";
        }, 1600);
      }
    }
  });

  function parseOcrBlocks(raw) {
    if (!/\[TEXT\]|\[TRANSLATION\]/i.test(raw)) return null;
    const tFull = raw.match(/\[TEXT\]\s*([\s\S]*?)\s*\[\/TEXT\]/i) || raw.match(/\[TEXT\]\s*([\s\S]*?)(?=\[TRANSLATION\]|$)/i);
    const trFull = raw.match(/\[TRANSLATION\]\s*([\s\S]*?)\s*\[\/TRANSLATION\]/i) || raw.match(/\[TRANSLATION\]\s*([\s\S]*)$/i);
    let tr = trFull ? trFull[1].trim() : "";
    if (/^(пусто|нет|-|—)$/i.test(tr)) tr = "";
    return { text: tFull ? tFull[1].trim() : "", tr };
  }

  function renderFriendlyErrorHtml(errMsg, errorCode = "") {
    const raw = String(errMsg || "Ошибка ИИ").trim();
    const code = String(errorCode || "").toUpperCase();
    const looksAuth =
      code === "ROUTERAI_KEY_MISSING" ||
      code === "ROUTERAI_KEY_INVALID" ||
      /(^|\b)401(\b|$)|unauthori[zs]ed|api-?ключ\s+routerai/i.test(raw);
    const looksBalance = code === "ROUTERAI_LOW_BALANCE";

    if (code === "OLLAMA_NOT_RUNNING") {
      return `
        <div class="ollama-offline-box">
          <div class="ollama-offline-title">🦙 Ollama не запущена</div>
          <div class="ollama-offline-desc">${esc(raw)}</div>
          <div class="ollama-offline-actions">
            <button type="button" class="ollama-offline-btn" data-start-ollama-inline="1">▶ Запустить Ollama и повторить</button>
            <button type="button" class="ollama-offline-btn is-sec" data-retry-last-inline="1">↻ Повторить запрос</button>
            <button type="button" class="ollama-offline-btn is-sec" data-open-ollama-lib-inline="1">📚 Модели Ollama</button>
          </div>
        </div>
      `;
    }

    if (looksAuth || looksBalance) {
      const title = looksBalance
        ? "💰 Недостаточно средств на балансе RouterAI"
        : code === "ROUTERAI_KEY_INVALID"
          ? "🔑 API-ключ RouterAI недействителен"
          : "🔑 Подключите API-ключ RouterAI";
      const desc = looksBalance
        ? (raw || "Пополните баланс в личном кабинете RouterAI (от 50 ₽ хватит на тысячи запросов).")
        : (code === "ROUTERAI_KEY_INVALID"
            ? "Текущий ключ не подошёл (401). Проверьте его или создайте новый по пошаговой инструкции."
            : "Для работы ИИ-функций (объяснение, чат F8, ИИ-перевод, F2-анализ) нужно один раз привязать ключ RouterAI — работает в РФ без VPN, ~0,01–0,03 ₽ за запрос.");
      return `
        <div class="router-auth-box">
          <div class="router-auth-title">${title}</div>
          <div class="router-auth-desc">${esc(desc)}</div>
          <div class="router-auth-actions">
            <button type="button" class="router-auth-btn" data-open-onboarding="router">🔑 RouterAI (инструкция)</button>
            <button type="button" class="router-auth-btn is-sec" data-open-onboarding="free">🆓 Что работает бесплатно</button>
          </div>
        </div>
      `;
    }
    return `<div class="error-text">${esc(raw)}</div>`;
  }

  document.addEventListener("click", async (ev) => {
    const startOl = ev.target && ev.target.closest ? ev.target.closest("[data-start-ollama-inline]") : null;
    if (startOl) {
      ev.preventDefault();
      ev.stopPropagation();
      if (!window.desktopAI || !window.desktopAI.startOllama || startOl.disabled) return;
      startOl.disabled = true;
      startOl.textContent = "⏳ Запускаю Ollama...";
      try {
        const res = await window.desktopAI.startOllama();
        if (res && res.ok) {
          const errBubble = startOl.closest(".msg-bubble");
          if (typeof window.__vektorRetryLastFailedTurn === "function") {
            const retried = window.__vektorRetryLastFailedTurn(errBubble);
            if (retried) return;
          }
          startOl.textContent = "✓ Ollama запущена — повторите запрос";
        } else {
          startOl.disabled = false;
          startOl.textContent = "▶ Запустить Ollama и повторить";
          const box = startOl.closest(".ollama-offline-box, .router-auth-box");
          const desc = box && box.querySelector(".ollama-offline-desc, .router-auth-desc");
          if (desc && res && res.error) desc.textContent = res.error;
        }
      } catch (e) {
        startOl.disabled = false;
        startOl.textContent = "▶ Запустить Ollama и повторить";
      }
      return;
    }
    const retryLastBtn = ev.target && ev.target.closest ? ev.target.closest("[data-retry-last-inline]") : null;
    if (retryLastBtn) {
      ev.preventDefault();
      ev.stopPropagation();
      if (typeof window.__vektorRetryLastFailedTurn === "function") {
        window.__vektorRetryLastFailedTurn(retryLastBtn.closest(".msg-bubble"));
      }
      return;
    }
    const openOlLib = ev.target && ev.target.closest ? ev.target.closest("[data-open-ollama-lib-inline]") : null;
    if (openOlLib) {
      ev.preventDefault();
      ev.stopPropagation();
      if (window.desktopAI && window.desktopAI.openOllamaLibrary) window.desktopAI.openOllamaLibrary();
      return;
    }
    const btn = ev.target && ev.target.closest ? ev.target.closest("[data-open-onboarding]") : null;
    if (!btn) return;
    ev.preventDefault();
    ev.stopPropagation();
    const tab = btn.getAttribute("data-open-onboarding") || "router";
    if (window.desktopAI && window.desktopAI.openOnboarding) {
      window.desktopAI.openOnboarding(tab);
    }
  });

  const TR_ENGINE_META = {
    google: { btn: "Google", badge: "Google" },
    yandex: { btn: "Яндекс", badge: "Яндекс" },
    ai: { btn: "ИИ-перевод", badge: "ИИ-перевод" }
  };
  const TR_ENGINE_ORDER = ["google", "yandex", "ai"];

  function mountTranslationVariantsWidget({ containerEl, sourceText, initialAi = "", onUpdate = null }) {
    const cache = { google: null, yandex: null, ai: initialAi ? String(initialAi).trim() : null };
    const langs = { google: "auto", yandex: "auto", ai: "ai" };
    let activeEngine = "google";
    let loadingEngine = "";

    containerEl.innerHTML = `
      <div class="tr-variants-bar">
        <span class="tr-variants-lbl">Варианты перевода:</span>
        <div class="tr-variants-btns" style="display:flex;gap:6px;flex-wrap:wrap;"></div>
      </div>
      <div class="tr-variants-body"></div>
    `;
    const btnsWrap = containerEl.querySelector(".tr-variants-btns");
    const bodyOut = containerEl.querySelector(".tr-variants-body");

    function renderBar() {
      const others = TR_ENGINE_ORDER.filter((k) => k !== activeEngine);
      btnsWrap.innerHTML = others.map((k) => {
        const cached = Boolean(cache[k]);
        const busy = loadingEngine === k;
        return `<button type="button" class="tr-var-btn${cached ? " is-cached" : ""}" data-eng="${k}" ${loadingEngine ? "disabled" : ""} title="${cached ? "Уже загружено (переключение мгновенно, 0 ₽)" : (k === "ai" ? "Перевести с помощью ИИ" : "Перевести бесплатно (0 ₽)")}">${busy ? "⏳ " : (cached ? "✓ " : "")}${TR_ENGINE_META[k].btn}</button>`;
      }).join("");
      btnsWrap.querySelectorAll("[data-eng]").forEach((btn) => {
        btn.addEventListener("click", () => selectEngine(btn.dataset.eng));
      });
    }

    async function selectEngine(eng) {
      if (!TR_ENGINE_META[eng] || loadingEngine) return;
      if (cache[eng]) {
        activeEngine = eng;
        bodyOut.innerHTML = esc(cache[eng]).replace(/\n/g, "<br>");
        renderBar();
        if (onUpdate) onUpdate({ engine: eng, text: cache[eng], detectedLang: langs[eng] || "auto" });
        return;
      }
      loadingEngine = eng;
      renderBar();
      bodyOut.innerHTML = `<div class="loading-row"><div class="spinner"></div><span>Перевожу (${TR_ENGINE_META[eng].badge})...</span></div>`;
      try {
        const res = await window.desktopAI.translate(sourceText, eng);
        if (res && res.success && res.translation) {
          cache[eng] = res.translation;
          langs[eng] = res.detectedLang || "auto";
          activeEngine = eng;
          bodyOut.innerHTML = esc(res.translation).replace(/\n/g, "<br>");
          if (onUpdate) onUpdate({ engine: eng, text: res.translation, detectedLang: langs[eng] });
        } else {
          const errMsg = (res && res.error) || "Ошибка перевода";
          const errCode = (res && res.errorCode) || "";
          const errHtml = renderFriendlyErrorHtml(errMsg, errCode);
          if (cache[activeEngine]) {
            bodyOut.innerHTML = `${esc(cache[activeEngine]).replace(/\n/g, "<br>")}<div style="margin-top:8px;">${errHtml}</div>`;
          } else {
            bodyOut.innerHTML = errHtml;
          }
        }
      } catch (e) {
        bodyOut.innerHTML = `<div class="error-text">${esc((e && e.message) || "Ошибка перевода")}</div>`;
      } finally {
        loadingEngine = "";
        renderBar();
      }
    }

    renderBar();
    selectEngine("google");
    return {
      getCurrentText: () => cache[activeEngine] || "",
      getActiveEngine: () => activeEngine
    };
  }

  function parseTableRowsFromAi(raw) {
    const cleaned = String(raw || "")
      .replace(/^```[a-z]*\s*/i, "")
      .replace(/```\s*$/i, "")
      .trim();
    const lines = cleaned.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
    const rows = [];
    for (const line of lines) {
      if (/^\|?[\s:-]+\|[\s|:-]*$/.test(line)) continue; // markdown divider row
      if (line.includes("\t")) {
        rows.push(line.split("\t").map((c) => c.trim()));
      } else if (line.includes("|")) {
        const parts = line.replace(/^\|/, "").replace(/\|$/, "").split("|").map((c) => c.trim());
        if (parts.some(Boolean)) rows.push(parts);
      } else if (line.includes(";")) {
        rows.push(line.split(";").map((c) => c.trim()));
      } else {
        rows.push([line]);
      }
    }
    return rows;
  }

  function renderOcrExcel(el, raw, streaming) {
    if (!el) return;
    if (streaming) {
      el.innerHTML = `<div class="loading-row"><div class="spinner"></div><span>📊 Распознаю структуру таблицы / чека...</span></div>`;
      return;
    }
    const rows = parseTableRowsFromAi(raw);
    if (!rows.length) {
      el.innerHTML = `<div class="error-text">⚠️ Не удалось найти таблицу или чек на изображении.</div>`;
      return;
    }
    const tsv = rows.map((r) => r.map((c) => String(c || "").replace(/\t|\r|\n/g, " ")).join("\t")).join("\n");
    const maxCols = Math.max(...rows.map((r) => r.length));
    const headRow = rows[0] || [];
    const bodyRows = rows.slice(1);
    const thHtml = Array.from({ length: maxCols }, (_, i) => `<th>${esc(headRow[i] || "")}</th>`).join("");
    const trHtml = bodyRows.map((r) => `<tr>${Array.from({ length: maxCols }, (_, i) => `<td>${esc(r[i] || "")}</td>`).join("")}</tr>`).join("");

    el.innerHTML = `
      <div class="ocr-excel-wrap">
        <div style="font-size:11.5px;color:var(--v-muted);">📊 Распознано строк: <b>${rows.length}</b> · столбцов: <b>${maxCols}</b></div>
        <div class="ocr-excel-scroll">
          <table class="ocr-excel-table">
            <thead><tr>${thHtml}</tr></thead>
            <tbody>${trHtml}</tbody>
          </table>
        </div>
        <div class="ocr-excel-acts">
          <button type="button" class="tr-var-btn is-active" data-excel-copy="1">📋 Копировать для Excel (Ctrl+V)</button>
          <button type="button" class="tr-var-btn" data-excel-save="1">📥 Сохранить .xlsx</button>
        </div>
      </div>
    `;
    const copyBtn = el.querySelector("[data-excel-copy]");
    if (copyBtn) {
      copyBtn.addEventListener("click", () => {
        window.desktopAI.copyText(tsv);
        copyBtn.textContent = "✓ Скопировано — жмите Ctrl+V в Excel!";
        setTimeout(() => { copyBtn.textContent = "📋 Копировать для Excel (Ctrl+V)"; }, 2200);
      });
    }
    const saveBtn = el.querySelector("[data-excel-save]");
    if (saveBtn && window.desktopAI.saveTableXlsx) {
      saveBtn.addEventListener("click", async () => {
        saveBtn.disabled = true;
        saveBtn.textContent = "⏳ Сохраняю...";
        try {
          const r = await window.desktopAI.saveTableXlsx({ tsvText: tsv });
          if (r && r.ok) saveBtn.textContent = "✓ Файл .xlsx сохранён";
          else if (r && r.canceled) saveBtn.textContent = "📥 Сохранить .xlsx";
          else saveBtn.textContent = "⚠️ Ошибка сохранения";
        } catch (_) {
          saveBtn.textContent = "⚠️ Ошибка";
        } finally {
          setTimeout(() => { saveBtn.disabled = false; saveBtn.textContent = "📥 Сохранить .xlsx"; }, 2200);
        }
      });
    }
  }

  function renderOcrTranslate(el, raw, streaming, opts = {}) {
    const p = parseOcrBlocks(raw);
    const srcText = p ? p.text : (!streaming && !/не найден/i.test(String(raw || "")) ? String(raw || "").trim() : "");
    if (!srcText) {
      if (streaming) {
        el.innerHTML = `<div class="loading-row"><div class="spinner"></div><span>Распознаю текст со скриншота...</span></div>`;
      } else if (opts.isFreeWinOcr && typeof opts.onUseAi === "function") {
        el.innerHTML = `
          <div class="ocr-block">
            <div class="ocr-head">
              <span class="ocr-label">🆓 Windows OCR · 0 ₽</span>
              <button type="button" class="ocr-chip-btn" id="ocrUseAiBtn" style="border-color:var(--v-accent-border);color:var(--v-accent-text);">✨ Задействовать ИИ</button>
            </div>
            <div style="opacity:.85;">Встроенный Windows OCR не смог распознать текст на этом фрагменте. Нажмите <b>«✨ Задействовать ИИ»</b>, чтобы распознать через нейросеть.</div>
          </div>`;
        const aiBtn = el.querySelector("#ocrUseAiBtn");
        if (aiBtn) aiBtn.addEventListener("click", () => opts.onUseAi());
      } else {
        el.innerHTML = formatMd(raw, false);
      }
      return;
    }

    if (streaming) {
      el.innerHTML = `
        <div class="ocr-block">
          <div class="ocr-head"><span class="ocr-label">Текст</span></div>
          <div>${esc(srcText).replace(/\n/g, "<br>")}<span class="stream-cursor"></span></div>
        </div>
      `;
      return;
    }

    let currentTranslation = "";
    const ocrHeadLabel = opts.isFreeWinOcr ? "Текст · Windows OCR (0 ₽)" : "Текст · ИИ";
    const aiFallbackBtnHtml = (opts.isFreeWinOcr && typeof opts.onUseAi === "function")
      ? `<button type="button" class="ocr-chip-btn" id="ocrUseAiBtn" title="Неточно распозналось? Перераспознать этот фрагмент через ИИ" style="border-color:var(--v-accent-border);color:var(--v-accent-text);">✨ Задействовать ИИ</button>`
      : "";
    el.innerHTML = `
      <div class="ocr-block">
        <div class="ocr-head">
          <span class="ocr-label">${ocrHeadLabel}</span>
          <div style="display:flex;align-items:center;gap:5px;">
            ${aiFallbackBtnHtml}
            <button class="ocr-chip-btn" id="ocrCopySrcBtn">${COPY_SVG}<span>Копировать</span></button>
          </div>
        </div>
        <div>${esc(srcText).replace(/\n/g, "<br>")}</div>
      </div>
      <div class="ocr-block is-translation">
        <div class="ocr-head">
          <span class="ocr-label" id="ocrTrLabel">Перевод · Google</span>
          <button class="ocr-chip-btn" id="ocrCopyTrBtn">${COPY_SVG}<span>Копировать</span></button>
        </div>
        <div id="ocrTrMount"></div>
      </div>
    `;

    const aiFallbackBtn = el.querySelector("#ocrUseAiBtn");
    if (aiFallbackBtn && typeof opts.onUseAi === "function") {
      aiFallbackBtn.addEventListener("click", () => opts.onUseAi());
    }

    const bindCp = (btn, getter) => {
      if (!btn) return;
      btn.addEventListener("click", () => {
        const v = getter();
        if (!v) return;
        window.desktopAI.copyText(v);
        btn.classList.add("is-copied");
        btn.textContent = "✓ Скопировано";
        setTimeout(() => { btn.classList.remove("is-copied"); btn.innerHTML = `${COPY_SVG}<span>Копировать</span>`; }, 1100);
      });
    };
    bindCp(el.querySelector("#ocrCopySrcBtn"), () => srcText);
    bindCp(el.querySelector("#ocrCopyTrBtn"), () => currentTranslation);

    const trLabelEl = el.querySelector("#ocrTrLabel");
    const trMount = el.querySelector("#ocrTrMount");
    mountTranslationVariantsWidget({
      containerEl: trMount,
      sourceText: srcText,
      initialAi: (p && p.tr && p.tr.toLowerCase() !== srcText.toLowerCase()) ? p.tr : "",
      onUpdate: ({ engine, text }) => {
        currentTranslation = text || "";
        if (trLabelEl) trLabelEl.textContent = `Перевод · ${TR_ENGINE_META[engine].badge}`;
      }
    });
  }

  function extractUrlsFromOcrText(raw) {
    const src = String(raw || "");
    if (!src.trim()) return [];
    // Склеиваем случайные переносы строк внутри длинной ссылки (например, в чате/адресной строке)
    const rawLines = src.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
    const joinedLines = [];
    for (let i = 0; i < rawLines.length; i++) {
      const ln = rawLines[i];
      if (
        joinedLines.length &&
        (/(?:https?:\/\/|www\.|[a-z0-9-]+\.[a-z]{2,}\/)/i.test(joinedLines[joinedLines.length - 1])) &&
        (/[\/\-_?&=.:]$/.test(joinedLines[joinedLines.length - 1]) || /^[\/\-_?&=]/.test(ln))
      ) {
        joinedLines[joinedLines.length - 1] += ln;
      } else {
        joinedLines.push(ln);
      }
    }
    const candidates = [];
    const seen = new Set();
    const addUrl = (val) => {
      let clean = String(val || "")
        .replace(/^[\s`"'«<(\[]+|[\s`"'»>)\],.;!?]+$/g, "")
        .trim();
      if (!clean || clean.length < 4) return;
      const isFull = /^(https?:\/\/|tg:\/\/|mailto:)/i.test(clean);
      const href = isFull ? clean : ("https://" + clean);
      const key = href.toLowerCase();
      if (seen.has(key)) return;
      seen.add(key);
      candidates.push({ display: clean, href, isUrl: true });
    };

    for (const line of joinedLines) {
      // Чиним частые пробелы OCR вокруг :// и . и / внутри URL
      const norm = line
        .replace(/\b(https?)\s*:\s*\/\s*\/\s*/gi, "$1://")
        .replace(/\b(www)\s*\.\s*/gi, "www.")
        .replace(/([a-zA-Z0-9-])\s*\.\s*(ru|com|org|net|io|me|tv|gg|su|by|kz|ua|uk|de|fr|ai|dev|app|info|site|store|shop|online|pro|xyz|rf|рф)\b/gi, "$1.$2")
        .replace(/(\.(?:ru|com|org|net|io|me|tv|gg|su|by|kz|ua|uk|de|fr|ai|dev|app|info|site|store|shop|online|pro|xyz|rf|рф))\s*\/\s*/gi, "$1/");

      const urlRe = /(?:https?:\/\/|tg:\/\/|mailto:)[^\s<>"'«»]+|\b(?:www\.)?[a-zA-Zа-яА-ЯёЁ0-9](?:[a-zA-Zа-яА-ЯёЁ0-9-]*[a-zA-Zа-яА-ЯёЁ0-9])?(?:\.[a-zA-Zа-яА-ЯёЁ0-9-]+)+(?:\/[^\s<>"'«»]*)?/gi;
      let m;
      while ((m = urlRe.exec(norm)) !== null) {
        const hit = m[0];
        // Отсеиваем обычные десятичные числа вроде 3.14 или версии v5.0.1
        if (!/^(https?:\/\/|tg:\/\/|mailto:|www\.)/i.test(hit)) {
          if (/^\d+(?:\.\d+)+$/.test(hit)) continue;
          if (/^v?\d+\.\d+/i.test(hit)) continue;
          const parts = hit.split("/")[0].split(".");
          const tld = (parts[parts.length - 1] || "").toLowerCase();
          if (tld.length < 2 || /^\d+$/.test(tld)) continue;
        }
        addUrl(hit);
      }
    }
    return candidates;
  }

  function toggleInlineQrBox(hostBlock, textToEncode) {
    if (!hostBlock || !textToEncode || !window.VektorQR) return;
    const existing = hostBlock.querySelector(".qr-inline-box");
    if (existing) {
      existing.remove();
      return;
    }
    const box = document.createElement("div");
    box.className = "qr-inline-box";
    box.innerHTML = `
      <div class="qr-canvas-frame"><canvas></canvas></div>
      <div class="qr-actions">
        <button type="button" class="ocr-chip-btn" data-iqr-cp="1">📋 Копировать QR</button>
        <button type="button" class="ocr-chip-btn" data-iqr-sv="1">💾 Сохранить PNG</button>
      </div>
    `;
    const cv = box.querySelector("canvas");
    try {
      window.VektorQR.drawToCanvas(cv, textToEncode, { size: 220, quiet: 4 });
    } catch (err) {
      box.innerHTML = `<div class="muted-text" style="font-size:11.5px;">${esc((err && err.message) || "Не удалось создать QR-код")}</div>`;
      hostBlock.appendChild(box);
      return;
    }
    const cpBtn = box.querySelector("[data-iqr-cp]");
    const svBtn = box.querySelector("[data-iqr-sv]");
    if (cpBtn) {
      cpBtn.addEventListener("click", async () => {
        const png = window.VektorQR.toDataUrl(textToEncode, { size: 520, quiet: 4 });
        if (png && window.desktopAI.copyImageDataUrl) {
          await window.desktopAI.copyImageDataUrl(png);
          cpBtn.classList.add("is-copied");
          cpBtn.textContent = "✓ QR скопирован";
          setTimeout(() => { cpBtn.classList.remove("is-copied"); cpBtn.textContent = "📋 Копировать QR"; }, 1200);
        }
      });
    }
    if (svBtn) {
      svBtn.addEventListener("click", async () => {
        const png = window.VektorQR.toDataUrl(textToEncode, { size: 520, quiet: 4 });
        if (png && window.desktopAI.saveScreenshotFile) {
          const r = await window.desktopAI.saveScreenshotFile(png);
          svBtn.classList.add("is-copied");
          svBtn.textContent = (r && r.ok) ? "✓ Сохранено" : "⚠️ Ошибка";
          setTimeout(() => { svBtn.classList.remove("is-copied"); svBtn.textContent = "💾 Сохранить PNG"; }, 1400);
        }
      });
    }
    hostBlock.appendChild(box);
  }

  function renderOcrLinks(el, linesOrText, isQr = false) {
    const lines = Array.isArray(linesOrText) ? linesOrText : String(linesOrText || "").split(/\r?\n/);
    const items = [];
    for (const ln of lines) {
      const c = String(ln || "").replace(/^[-*•\d.)\s`"'«<(\[]+|[`"'»>)\],.;\s]+$/g, "").trim();
      if (!c || /не найден/i.test(c)) continue;
      const isFull = /^(https?:\/\/|tg:\/\/|mailto:)/i.test(c);
      const isDom = /^(?:www\.)?[a-zA-Zа-яА-Я0-9-]+(?:\.[a-zA-Zа-яА-Я0-9-]+)+(?:\/[^\s]*)?$/.test(c);
      items.push({ display: c, href: isFull ? c : (isDom ? "https://" + c : ""), isUrl: isFull || isDom });
    }
    if (!items.length) {
      el.innerHTML = `<div class="muted-text">Ссылка или QR-код не найдены.</div>`;
      return;
    }
    el.innerHTML = items.map((it, i) => `
      <div class="ocr-block is-link" data-ocr-link-card="${i}">
        <div class="ocr-head">
          <span class="ocr-label">${isQr ? "QR-код" : (it.isUrl ? "Ссылка" : "Текст")}</span>
          <div style="display:flex;gap:5px;flex-wrap:wrap;">
            <button class="ocr-chip-btn" data-lqr="${i}" title="Создать QR-код из этой ссылки">📱 QR</button>
            <button class="ocr-chip-btn" data-lc="${i}">${COPY_SVG}<span>Копировать</span></button>
            ${it.isUrl ? `<button class="ocr-chip-btn ocr-open-btn" data-lo="${i}">↗ Перейти</button>` : ""}
          </div>
        </div>
        ${it.isUrl
          ? `<a class="ocr-link-a" data-lo="${i}">${esc(it.display)}</a>`
          : `<div>${esc(it.display)}</div>`}
      </div>
    `).join("");
    el.querySelectorAll("[data-lqr]").forEach((b) => b.addEventListener("click", () => {
      const idx = Number(b.dataset.lqr);
      const it = items[idx];
      const card = el.querySelector(`[data-ocr-link-card="${idx}"]`);
      if (it && card) toggleInlineQrBox(card, it.href || it.display);
    }));
    el.querySelectorAll("[data-lc]").forEach((b) => b.addEventListener("click", () => {
      const it = items[Number(b.dataset.lc)];
      window.desktopAI.copyText(it.href || it.display);
      b.classList.add("is-copied"); b.textContent = "✓ Скопировано";
      setTimeout(() => { b.classList.remove("is-copied"); b.innerHTML = `${COPY_SVG}<span>Копировать</span>`; }, 1100);
    }));
    el.querySelectorAll("[data-lo]").forEach((b) => b.addEventListener("click", () => {
      const it = items[Number(b.dataset.lo)];
      if (it && it.href) window.desktopAI.openExternal(it.href);
    }));
  }

    return {
      formatInline,
      langFromPath,
      highlightCodeSafe,
      buildCodeBlockHtml,
      formatMd,
      parseOcrBlocks,
      renderFriendlyErrorHtml,
      TR_ENGINE_META,
      TR_ENGINE_ORDER,
      mountTranslationVariantsWidget,
      parseTableRowsFromAi,
      renderOcrExcel,
      renderOcrTranslate,
      extractUrlsFromOcrText,
      toggleInlineQrBox,
      renderOcrLinks
    };
  };
})();
