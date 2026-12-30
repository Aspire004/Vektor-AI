// Самодостаточный модуль быстрого выбора и поиска моделей для F8 (mMenu) и F11 (fsQuickPop)
// - Мгновенный поиск по имени, ID и провайдеру (автофокус при открытии)
// - Навигация клавиатурой: ↑/↓ + Enter + Esc
// - Умный фильтр «🛠 С инструментами / Все» (в Агенте/Pro включён по умолчанию)
// - Чистые бейджи (🛠, 👁, 💭) + цена в ₽ + шорткаты Ctrl+1..5 рядом со звёздочками ★
// - Глобальное переключение Ctrl+1..5 строго по e.code === "Digit1".."Digit5" (работает и на RU-раскладке)
(() => {
  function create(deps) {
    const {
      mMenu,
      mTrig,
      fsQuickPop,
      fsModelWrap,
      fsActiveModelCard,
      getState,
      prettyModelLabel,
      resolveMenuItemById,
      pickDynamicPopularRouterModels,
      cardStarTooltip,
      isFavCardModel,
      esc,
      onSelectModel,
      onToggleStar,
      onOpenCatalog,
      onOpenOnboarding,
      onRefreshGoogleModels,
      onToggleGoogleKeyBox,
      onSaveGoogleKey,
      onEnsureCatalog,
      onFlashModelHint
    } = deps;

    const headerState = {
      open: false,
      query: "",
      filterTools: null, // null -> auto by pcAgentEnabled
      kbdIdx: -1
    };

    const fsState = {
      open: false,
      query: "",
      filterTools: null,
      kbdIdx: -1
    };

    function getEffectiveFilterTools(panelState, st) {
      if (typeof panelState.filterTools === "boolean") return panelState.filterTools;
      return Boolean(st.pcAgentEnabled);
    }

    function hasVision(it) {
      if (!it) return false;
      if (it.supportsVision === true) return true;
      return Array.isArray(it.modalities) && it.modalities.includes("image");
    }

    function hasReasoning(it) {
      if (!it) return false;
      if (it.supportsReasoning === true) return true;
      const raw = String(it.rawId || it.id || "").toLowerCase();
      return /\br1\b|reason|think|qwq|o[134](?:\b|-)|deepseek-v4|claude-.*sonnet-4|claude-.*opus-4|gemini-2\.5|gemini-3|gemini-4/i.test(raw);
    }

    function hasTools(it) {
      if (!it) return false;
      if (it.supportsTools === false) return false;
      if (it.supportsTools === true) return true;
      return true;
    }

    function shortPrice(it) {
      const p = String((it && it.price) || "").trim();
      if (!p || p === "Загрузка цены…") return "";
      return p;
    }

    function fmtRubTip(v) {
      if (typeof v !== "number" || !isFinite(v) || v <= 0) return "0 ₽";
      if (v < 0.01) return "<0,01 ₽";
      if (v < 10) return `~${v.toLocaleString("ru-RU", { minimumFractionDigits: 2, maximumFractionDigits: 2 })} ₽`;
      return `~${Math.round(v).toLocaleString("ru-RU")} ₽`;
    }

    function fmtPer1MTip(v) {
      if (typeof v !== "number" || !isFinite(v) || v <= 0) return "0 ₽";
      if (v < 1) return `${v.toLocaleString("ru-RU", { minimumFractionDigits: 2, maximumFractionDigits: 2 })} ₽`;
      if (v < 100) return `${v.toLocaleString("ru-RU", { minimumFractionDigits: 1, maximumFractionDigits: 1 })} ₽`;
      return `${Math.round(v).toLocaleString("ru-RU")} ₽`;
    }

    function buildPriceTitle(it) {
      const pIn = Number(it && it.priceIn) || 0;
      const pOut = Number(it && it.priceOut) || 0;
      if (pIn <= 0 && pOut <= 0) return "";
      const chatHello = pIn * 300 + pOut * 30;
      const chatNormal = pIn * 1500 + pOut * 600;
      const agentHello = pIn * 4800 + pOut * 50;
      const agentNormal = pIn * 5500 + pOut * 600;
      const agentComplex = pIn * 50000 + pOut * 6000;
      const lines = hasTools(it)
        ? [
            `💬 Чат — «Привет»: ${fmtRubTip(chatHello)} · вопрос: ${fmtRubTip(chatNormal)}`,
            `🛠 Агент — «Привет»: ${fmtRubTip(agentHello)} · вопрос: ${fmtRubTip(agentNormal)}`,
            `💻 Сложная программа (5–8 шагов): ${fmtRubTip(agentComplex)}`,
            `Тариф RouterAI: ${fmtPer1MTip(pIn * 1e6)} / 1M вх. · ${fmtPer1MTip(pOut * 1e6)} / 1M вых.`
          ]
        : [
            `💬 Чат — «Привет»: ${fmtRubTip(chatHello)} · вопрос: ${fmtRubTip(chatNormal)}`,
            `💻 Большая задача: ${fmtRubTip(pIn * 8000 + pOut * 3000)}`,
            `Тариф RouterAI: ${fmtPer1MTip(pIn * 1e6)} / 1M вх. · ${fmtPer1MTip(pOut * 1e6)} / 1M вых.`
          ];
      lines.push(`Факт на RouterAI может отличаться (провайдер${hasReasoning(it) ? ", размышления" : ""}).`);
      return lines.join("\n");
    }

    function buildSearchPool(st, favSet) {
      const seen = new Set();
      const pool = [];
      const addItem = (it, priority = 0) => {
        if (!it || !it.id || seen.has(it.id)) return;
        if (!st.hasGoogleKey && !String(it.id).startsWith("routerai:") && !String(it.id).startsWith("custom:")) return;
        seen.add(it.id);
        pool.push({
          ...it,
          _fav: favSet.has(it.id),
          _prio: priority
        });
      };

      // 1. Избранные
      for (const fid of (st.favoriteModels || [])) {
        addItem(resolveMenuItemById(fid), 300);
      }
      // 2. Свои провайдеры (Ollama / Custom API)
      for (const cp of (st.customProviders || [])) {
        if (!cp || !cp.id) continue;
        const cid = `custom:${cp.id}`;
        const isLocal = /127\.0\.0\.1:11434|localhost:11434/i.test(String(cp.apiUrl || ""));
        const mStr = String(cp.model || "");
        const tools = isLocal
          ? (typeof cp.supportsTools === "boolean"
              ? cp.supportsTools
              : /qwen2\.5|qwen3|llama3\.1|llama3\.2|llama3\.3|mistral|gemma4|deepseek-r1|gpt-oss/i.test(mStr))
          : true;
        const vis = typeof cp.supportsVision === "boolean"
          ? cp.supportsVision
          : /vl\b|vision|llava|minicpm|pixtral|moondream|gemma3|gemma4|qwen3\.5|qwen3\.6|qwen3\.8|llama3\.2-vision/i.test(mStr);
        const think = typeof cp.supportsThinking === "boolean"
          ? cp.supportsThinking
          : /\br1\b|qwen3|qwq|gemma4|gpt-oss|think|reason|o[134]/i.test(mStr);
        addItem({
          id: cid,
          label: cp.name ? `${cp.name} · ${cp.model || ""}`.trim() : (cp.model || "Свой ИИ"),
          rawId: String(cp.model || cp.name || cid),
          provider: isLocal ? "ollama" : String(cp.name || "custom").toLowerCase(),
          price: isLocal ? "0 ₽" : "Свой API",
          tier: "custom",
          tierLabel: isLocal ? "Локально" : "Свой API",
          dot: "google",
          isLocal,
          supportsTools: tools,
          supportsVision: vis,
          supportsReasoning: think,
          modalities: vis ? ["text", "image"] : ["text"]
        }, 220);
      }
      // 3. Google AI Studio модели (если ключ подключён)
      if (st.hasGoogleKey) {
        for (const gm of (st.googleModels || [])) {
          addItem({
            ...gm,
            rawId: String(gm.id || ""),
            provider: "google",
            supportsTools: !/gemma/i.test(String(gm.id || "")),
            supportsVision: !/gemma-2/i.test(String(gm.id || "")),
            supportsReasoning: /2\.5|3\.|4\.|thinking/i.test(String(gm.id || ""))
          }, 160);
        }
      }
      // 4. Полный каталог RouterAI (или TOP_ROUTER_MODELS фоллбэк)
      const catalog = (Array.isArray(st.routerCatalogItems) && st.routerCatalogItems.length)
        ? st.routerCatalogItems
        : (st.topRouterModels || []);
      for (const rm of catalog) {
        addItem(rm, rm.isDefault ? 250 : 100);
      }
      return pool;
    }

    function filterAndRankSearch(pool, rawQuery, onlyTools) {
      const q = String(rawQuery || "").trim().toLowerCase();
      if (!q) return { items: [], totalAll: 0 };
      const tokens = q.split(/\s+/).filter(Boolean);
      const allMatches = [];

      for (const it of pool) {
        const labelLow = String(it.label || "").toLowerCase();
        const rawLow = String(it.rawId || it.id || "").toLowerCase();
        const provLow = String(it.provider || "").toLowerCase();
        const hay = `${labelLow} ${rawLow} ${provLow}`;
        let ok = true;
        for (const tk of tokens) {
          if (!hay.includes(tk)) { ok = false; break; }
        }
        if (!ok) continue;

        let score = it._prio || 0;
        if (labelLow === q || rawLow === q) score += 200;
        else if (labelLow.startsWith(q)) score += 120;
        else if (provLow.startsWith(q)) score += 90;
        else if (rawLow.includes(q)) score += 50;
        if (hasTools(it)) score += 30;
        if (hasVision(it)) score += 10;
        if (it.avgRub > 0 && it.avgRub < 0.08) score += 8;
        allMatches.push({ it, score });
      }

      allMatches.sort((a, b) => b.score - a.score || (b.it.created || 0) - (a.it.created || 0));
      const filtered = onlyTools ? allMatches.filter((x) => x.it.isLocal || hasTools(x.it)) : allMatches;
      return {
        items: filtered.slice(0, 40).map((x) => x.it),
        totalAll: allMatches.length
      };
    }

    function renderModelRow(it, { st, favIndex = -1, compact = false }) {
      const sel = it.id === st.activeModel;
      const fav = isFavCardModel(it.id);
      const toolsOk = hasTools(it);
      const visOk = hasVision(it);
      const reasonOk = hasReasoning(it);
      const priceStr = shortPrice(it);
      const priceTip = priceStr ? buildPriceTitle(it) : "";

      const badges = [];
      if (toolsOk) {
        const tTip = it.isLocal
          ? "Локальный ИИ-агент: файлы, документы, код, терминал (0 ₽)"
          : "Поддерживает ИИ-агента (инструменты ПК)";
        badges.push(`<span class="mp-badge is-tools" title="${tTip}">🛠</span>`);
      } else {
        badges.push(`<span class="mp-badge is-notools" title="Модель не способна обеспечить работоспособность ИИ-агента — доступна только переписка">только чат</span>`);
      }
      if (visOk) {
        badges.push(`<span class="mp-badge is-vision" title="Понимает изображения и скриншоты">👁</span>`);
      }
      if (reasonOk) {
        badges.push(`<span class="mp-badge is-reason" title="Режим размышлений (Reasoning)">💭</span>`);
      }

      const kbdHtml = favIndex >= 0 && favIndex < 5
        ? `<kbd class="fav-kbd" title="Быстрое переключение: Ctrl+${favIndex + 1}">Ctrl+${favIndex + 1}</kbd>`
        : "";

      const subParts = [];
      if (it.provider && it.provider !== "routerai") subParts.push(it.provider);
      else if (it.tierLabel && compact) subParts.push(it.tierLabel);
      if (it.isDefault) subParts.push("стандарт");
      else if (it.altNote) subParts.push(it.altNote);

      return `
        <div class="mp-row ${sel ? "selected" : ""} ${!toolsOk && !it.isLocal && st.pcAgentEnabled ? "is-dim-tools" : ""}" role="option" tabindex="-1" data-mp-mid="${esc(it.id)}">
          <span class="model-dot ${esc(it.dot || "router")}"></span>
          <span class="mp-row-main">
            <span class="mp-row-top">
              <b class="mp-row-name">${esc(it.label || prettyModelLabel(it.id).fullLabel)}</b>
              ${priceStr ? `<span class="mp-price t-${esc(it.tier || "cheap")}"${priceTip ? ` title="${esc(priceTip)}"` : ""}>${esc(priceStr)}</span>` : ""}
            </span>
            <span class="mp-row-sub">
              ${badges.length ? `<span class="mp-badges">${badges.join("")}</span>` : ""}
              ${subParts.length ? `<span class="mp-sub-txt">${esc(subParts.join(" · "))}</span>` : ""}
            </span>
          </span>
          ${kbdHtml}
          <button type="button" class="menu-star-btn ${fav ? "is-fav" : ""}" data-mp-star="${esc(it.id)}" title="${esc(cardStarTooltip(it.id))}">${fav ? "★" : "☆"}</button>
        </div>
      `;
    }

    function renderPanelList(container, panelState, isFs) {
      if (!container) return;
      const listHost = container.querySelector("[data-mp-list]");
      if (!listHost) return;

      const st = getState();
      const onlyTools = getEffectiveFilterTools(panelState, st);
      const visibleFavIds = (st.favoriteModels || []).filter(
        (id) => st.hasGoogleKey || String(id).startsWith("routerai:") || String(id).startsWith("custom:")
      );
      const favSet = new Set(visibleFavIds);

      // Обновляем кнопки фильтра 🛠 / Все
      const fToolsBtn = container.querySelector("[data-mp-filter='tools']");
      const fAllBtn = container.querySelector("[data-mp-filter='all']");
      if (fToolsBtn) fToolsBtn.classList.toggle("active", onlyTools);
      if (fAllBtn) fAllBtn.classList.toggle("active", !onlyTools);

      const q = String(panelState.query || "").trim();
      let html = "";

      if (!st.hasRouterKey && !q) {
        html += `
          <div class="mp-auth-warn">
            <div><b>🔑 API-ключ RouterAI не подключён</b></div>
            <div class="mp-auth-sub">Привяжите ключ (~0,01–0,03 ₽/запрос, без VPN) или выберите бесплатный вариант.</div>
            <div style="display:flex;gap:5px;flex-wrap:wrap;margin-top:5px;">
              <button type="button" class="router-auth-btn" style="padding:3px 8px;font-size:10.8px;" data-open-onboarding="router">🔑 RouterAI</button>
              <button type="button" class="router-auth-btn is-sec" style="padding:3px 8px;font-size:10.8px;" data-open-onboarding="free">🆓 Бесплатно (0 ₽)</button>
            </div>
          </div>
        `;
      }

      if (st.favLimitHint) {
        html += `<div class="menu-fav-warn">${esc(st.favLimitHint)}</div>`;
      }

      if (q) {
        const pool = buildSearchPool(st, favSet);
        const { items, totalAll } = filterAndRankSearch(pool, q, onlyTools);
        if (items.length) {
          html += `<div class="menu-group">Найдено (${items.length}${items.length === 40 ? "+" : ""})${onlyTools ? " · с 🛠" : ""}</div>`;
          html += items.map((it) => {
            const fIdx = visibleFavIds.indexOf(it.id);
            return renderModelRow(it, { st, favIndex: fIdx, compact: isFs });
          }).join("");
        } else if (onlyTools && totalAll > 0) {
          html += `
            <div class="mp-empty">
              <div>Нет моделей с 🛠 по запросу «${esc(q)}»</div>
              <button type="button" class="mp-show-all-btn" data-mp-clear-tools="1">Показать все совпадения (${totalAll})</button>
            </div>
          `;
        } else {
          html += `<div class="mp-empty">По запросу «${esc(q)}» ничего не найдено</div>`;
        }
      } else {
        // Избранные ★ (с Ctrl+1..5)
        html += `<div class="menu-group menu-group-fav"><span>★ Быстрый доступ</span><span class="menu-fav-cnt">${visibleFavIds.length}/5</span></div>`;
        if (visibleFavIds.length) {
          html += visibleFavIds.map((id, idx) => renderModelRow(resolveMenuItemById(id), { st, favIndex: idx, compact: isFs })).join("");
        } else {
          html += `<div class="menu-fav-empty">Нажмите ☆ рядом с моделью ниже, чтобы закрепить до 5 моделей (Ctrl+1..5)</div>`;
        }

        // Свои провайдеры (не в избранном)
        const restCustom = (st.customProviders || [])
          .filter((cp) => cp && cp.id && !favSet.has(`custom:${cp.id}`))
          .map((cp) => {
            const isLocal = /127\.0\.0\.1:11434|localhost:11434/i.test(String(cp.apiUrl || ""));
            const mStr = String(cp.model || "");
            const tools = isLocal
              ? (typeof cp.supportsTools === "boolean"
                  ? cp.supportsTools
                  : /qwen2\.5|qwen3|llama3\.1|llama3\.2|llama3\.3|mistral|gemma4|deepseek-r1|gpt-oss/i.test(mStr))
              : true;
            const vis = typeof cp.supportsVision === "boolean"
              ? cp.supportsVision
              : /vl\b|vision|llava|minicpm|pixtral|moondream|gemma3|gemma4|qwen3\.5|qwen3\.6|qwen3\.8|llama3\.2-vision/i.test(mStr);
            const think = typeof cp.supportsThinking === "boolean"
              ? cp.supportsThinking
              : /\br1\b|qwen3|qwq|gemma4|gpt-oss|think|reason|o[134]/i.test(mStr);
            return {
              id: `custom:${cp.id}`,
              label: cp.name ? `${cp.name} · ${cp.model || ""}`.trim() : (cp.model || "Свой ИИ"),
              rawId: String(cp.model || cp.name || ""),
              provider: isLocal ? "ollama" : "custom",
              price: isLocal ? "0 ₽" : "Свой API",
              tier: "custom",
              tierLabel: isLocal ? "Локально" : "Свой API",
              dot: "google",
              isLocal,
              supportsTools: tools,
              supportsVision: vis,
              supportsReasoning: think,
              modalities: vis ? ["text", "image"] : ["text"]
            };
          })
          .filter((it) => it.isLocal || !onlyTools || hasTools(it));

        if (restCustom.length) {
          html += `<div class="menu-group">Свои модели / Локальные</div>`;
          html += restCustom.map((it) => renderModelRow(it, { st, compact: isFs })).join("");
        }

        // Популярные RouterAI
        let restRouter = pickDynamicPopularRouterModels(favSet) || [];
        if (onlyTools) restRouter = restRouter.filter(hasTools);
        if (restRouter.length) {
          html += `<div class="menu-group">Популярные (RouterAI${onlyTools ? " · 🛠" : ""})</div>`;
          html += restRouter.map((it) => renderModelRow(it, { st, compact: isFs })).join("");
        }

        // Google AI Studio (если ключ подключён)
        if (st.hasGoogleKey) {
          const restGoogle = (st.googleModels || []).filter((m) => !favSet.has(m.id));
          html += `<div class="menu-group">Google AI Studio</div>`;
          if (restGoogle.length) {
            html += restGoogle.slice(0, 8).map((m) => renderModelRow({
              ...m,
              provider: "google",
              supportsTools: !/gemma/i.test(String(m.id || "")),
              supportsVision: !/gemma-2/i.test(String(m.id || "")),
              supportsReasoning: /2\.5|3\.|4\.|thinking/i.test(String(m.id || ""))
            }, { st, compact: isFs })).join("");
          } else {
            html += `<button type="button" class="menu-action-btn is-google" data-mp-refresh-google="1" style="margin:3px 4px 5px;width:calc(100% - 8px);">🔄 Загрузить модели Google</button>`;
          }
        }
      }

      listHost.innerHTML = html;

      // Клик по строке модели / звёздочке / кнопкам внутри списка
      listHost.querySelectorAll("[data-mp-star]").forEach((btn) => {
        btn.addEventListener("click", (ev) => onToggleStar(btn.dataset.mpStar, ev));
      });
      listHost.querySelectorAll("[data-mp-mid]").forEach((row) => {
        row.addEventListener("click", (ev) => {
          if (ev.target && ev.target.closest && ev.target.closest("[data-mp-star]")) return;
          const mid = row.dataset.mpMid;
          if (!mid) return;
          onSelectModel(mid);
          if (isFs) closeFs();
          else closeHeader();
        });
      });
      listHost.querySelectorAll("[data-open-onboarding]").forEach((btn) => {
        btn.addEventListener("click", (ev) => {
          ev.stopPropagation();
          if (isFs) closeFs();
          else closeHeader();
          if (onOpenOnboarding) onOpenOnboarding(btn.dataset.openOnboarding);
        });
      });
      const clearToolsBtn = listHost.querySelector("[data-mp-clear-tools]");
      if (clearToolsBtn) {
        clearToolsBtn.addEventListener("click", (ev) => {
          ev.stopPropagation();
          panelState.filterTools = false;
          panelState.kbdIdx = 0;
          renderPanelList(container, panelState, isFs);
          const inp = container.querySelector("[data-mp-search]");
          if (inp) inp.focus();
        });
      }
      const refGBtn = listHost.querySelector("[data-mp-refresh-google]");
      if (refGBtn && onRefreshGoogleModels) {
        refGBtn.addEventListener("click", (ev) => {
          ev.stopPropagation();
          onRefreshGoogleModels(refGBtn);
        });
      }

      // Подсветка клавиатурного фокуса
      const rows = Array.from(listHost.querySelectorAll("[data-mp-mid]"));
      if (q && rows.length > 0 && (panelState.kbdIdx < 0 || panelState.kbdIdx >= rows.length)) {
        panelState.kbdIdx = 0;
      } else if (!q && panelState.kbdIdx >= rows.length) {
        panelState.kbdIdx = rows.length - 1;
      }
      applyKbdHighlight(container, panelState);
    }

    function applyKbdHighlight(container, panelState) {
      if (!container) return;
      const rows = Array.from(container.querySelectorAll("[data-mp-mid]"));
      rows.forEach((r, idx) => {
        const on = idx === panelState.kbdIdx;
        r.classList.toggle("is-kbd-focus", on);
        if (on) {
          try { r.scrollIntoView({ block: "nearest" }); } catch (_) {}
        }
      });
    }

    function mountPanelShell(container, panelState, isFs) {
      if (!container) return;
      const st = getState();
      const showGoogleBtn = !isFs && !st.hasGoogleKey;
      const showGKeyBox = showGoogleBtn && st.googleKeyInputOpen;

      container.innerHTML = `
        <div class="mp-top-bar">
          <div class="mp-search-wrap">
            <span class="mp-search-ico">⌕</span>
            <input type="text" class="mp-search-inp" data-mp-search="1" placeholder="Поиск модели или провайдера…" value="${esc(panelState.query)}" autocomplete="off" spellcheck="false" />
            <button type="button" class="mp-search-clr" data-mp-clr="1" title="Очистить" style="display:${panelState.query ? "inline-flex" : "none"};">&times;</button>
          </div>
          <div class="mp-filter-row">
            <div class="mp-filter-seg" role="group" aria-label="Фильтр инструментов">
              <button type="button" class="mp-filter-btn" data-mp-filter="tools" title="Показать модели с поддержкой инструментов ПК">🛠 Инструменты</button>
              <button type="button" class="mp-filter-btn" data-mp-filter="all" title="Показать все модели (включая текстовые)">Все</button>
            </div>
            <span class="mp-kbd-hint">↑↓ · Enter</span>
          </div>
        </div>
        <div class="mp-list" data-mp-list="1"></div>
        <div class="mp-foot">
          <button type="button" class="menu-action-btn" data-mp-catalog="1">Все модели и API-ключи…</button>
          ${showGoogleBtn ? `<button type="button" class="menu-action-btn is-google" data-mp-gkey-toggle="1">🔑 Вставить API-key Google…</button>` : ""}
          ${showGKeyBox ? `
            <div class="menu-gkey-box" data-mp-gkey-box="1">
              <div style="font-size:10.6px;color:#93c5fd;line-height:1.35;">🌍 Нужен VPN · <a href="#" data-mp-gkey-link="1" style="color:#38bdf8;font-weight:700;text-decoration:underline;">Получить ключ ↗</a></div>
              <input type="password" class="menu-gkey-inp" data-mp-gkey-inp="1" placeholder="Google API-ключ (AIza... / AQ...)" autocomplete="off" />
              <div style="display:flex;gap:5px;">
                <button type="button" class="menu-action-btn is-google" data-mp-gkey-save="1" style="flex:1;text-align:center;">Сохранить</button>
                <button type="button" class="menu-action-btn" data-mp-gkey-cancel="1" style="text-align:center;">Отмена</button>
              </div>
            </div>
          ` : ""}
        </div>
      `;

      const inp = container.querySelector("[data-mp-search]");
      const clrBtn = container.querySelector("[data-mp-clr]");
      if (inp) {
        inp.addEventListener("input", () => {
          panelState.query = inp.value;
          panelState.kbdIdx = inp.value.trim() ? 0 : -1;
          if (clrBtn) clrBtn.style.display = inp.value ? "inline-flex" : "none";
          renderPanelList(container, panelState, isFs);
        });
        inp.addEventListener("keydown", (ev) => {
          const rows = Array.from(container.querySelectorAll("[data-mp-mid]"));
          if (ev.key === "ArrowDown") {
            ev.preventDefault();
            ev.stopPropagation();
            if (rows.length) {
              panelState.kbdIdx = (panelState.kbdIdx + 1) % rows.length;
              applyKbdHighlight(container, panelState);
            }
          } else if (ev.key === "ArrowUp") {
            ev.preventDefault();
            ev.stopPropagation();
            if (rows.length) {
              panelState.kbdIdx = panelState.kbdIdx <= 0 ? rows.length - 1 : panelState.kbdIdx - 1;
              applyKbdHighlight(container, panelState);
            }
          } else if (ev.key === "Enter") {
            ev.preventDefault();
            ev.stopPropagation();
            const target = (panelState.kbdIdx >= 0 && rows[panelState.kbdIdx]) ? rows[panelState.kbdIdx] : rows[0];
            if (target && target.dataset.mpMid) {
              onSelectModel(target.dataset.mpMid);
              if (isFs) closeFs();
              else closeHeader();
            }
          } else if (ev.key === "Escape") {
            ev.preventDefault();
            ev.stopPropagation();
            if (panelState.query) {
              panelState.query = "";
              panelState.kbdIdx = -1;
              inp.value = "";
              if (clrBtn) clrBtn.style.display = "none";
              renderPanelList(container, panelState, isFs);
            } else {
              if (isFs) closeFs();
              else closeHeader();
            }
          }
        });
      }
      if (clrBtn && inp) {
        clrBtn.addEventListener("click", (ev) => {
          ev.stopPropagation();
          panelState.query = "";
          panelState.kbdIdx = -1;
          inp.value = "";
          clrBtn.style.display = "none";
          renderPanelList(container, panelState, isFs);
          inp.focus();
        });
      }

      container.querySelectorAll("[data-mp-filter]").forEach((btn) => {
        btn.addEventListener("click", (ev) => {
          ev.stopPropagation();
          panelState.filterTools = btn.dataset.mpFilter === "tools";
          panelState.kbdIdx = panelState.query.trim() ? 0 : -1;
          renderPanelList(container, panelState, isFs);
          if (inp) inp.focus();
        });
      });

      const catBtn = container.querySelector("[data-mp-catalog]");
      if (catBtn) {
        catBtn.addEventListener("click", (ev) => {
          ev.stopPropagation();
          if (isFs) closeFs();
          else closeHeader();
          if (onOpenCatalog) onOpenCatalog();
        });
      }

      const gToggle = container.querySelector("[data-mp-gkey-toggle]");
      if (gToggle && onToggleGoogleKeyBox) {
        gToggle.addEventListener("click", (ev) => {
          ev.stopPropagation();
          onToggleGoogleKeyBox(!st.googleKeyInputOpen);
          mountPanelShell(container, panelState, isFs);
          const gInp = container.querySelector("[data-mp-gkey-inp]");
          if (gInp) gInp.focus();
        });
      }
      const gBox = container.querySelector("[data-mp-gkey-box]");
      if (gBox) {
        gBox.addEventListener("click", (ev) => ev.stopPropagation());
        const gLink = gBox.querySelector("[data-mp-gkey-link]");
        if (gLink) {
          gLink.addEventListener("click", (ev) => {
            ev.preventDefault();
            ev.stopPropagation();
            if (window.desktopAI && window.desktopAI.openExternal) {
              window.desktopAI.openExternal("https://aistudio.google.com/app/apikey");
            }
          });
        }
        const gInp = gBox.querySelector("[data-mp-gkey-inp]");
        const gSave = gBox.querySelector("[data-mp-gkey-save]");
        const gCancel = gBox.querySelector("[data-mp-gkey-cancel]");
        const doSave = async () => {
          const val = (gInp && gInp.value || "").trim();
          if (!val || !onSaveGoogleKey) return;
          await onSaveGoogleKey(val);
        };
        if (gSave) gSave.addEventListener("click", doSave);
        if (gInp) {
          gInp.addEventListener("keydown", (ev) => {
            ev.stopPropagation();
            if (ev.key === "Enter") { ev.preventDefault(); doSave(); }
            else if (ev.key === "Escape") {
              ev.preventDefault();
              if (onToggleGoogleKeyBox) onToggleGoogleKeyBox(false);
              mountPanelShell(container, panelState, isFs);
            }
          });
        }
        if (gCancel) {
          gCancel.addEventListener("click", () => {
            if (onToggleGoogleKeyBox) onToggleGoogleKeyBox(false);
            mountPanelShell(container, panelState, isFs);
          });
        }
      }

      renderPanelList(container, panelState, isFs);
    }

    function positionHeaderMenu() {
      if (!mMenu || !mTrig) return;
      const r = mTrig.getBoundingClientRect();
      const menuW = Math.min(340, window.innerWidth - 24);
      const left = Math.max(12, Math.min(r.left, window.innerWidth - menuW - 12));
      const top = Math.min(r.bottom + 6, Math.max(14, window.innerHeight - 240));
      const maxH = Math.max(210, Math.min(480, window.innerHeight - top - 14));
      mMenu.style.width = `${Math.round(menuW)}px`;
      mMenu.style.left = `${Math.round(left)}px`;
      mMenu.style.top = `${Math.round(top)}px`;
      mMenu.style.maxHeight = `${Math.round(maxH)}px`;
    }

    function openHeader(opts = {}) {
      if (!mMenu) return;
      if (onEnsureCatalog) onEnsureCatalog();
      headerState.open = true;
      headerState.query = "";
      headerState.kbdIdx = -1;
      headerState.filterTools = typeof opts.filterTools === "boolean" ? opts.filterTools : null;
      mountPanelShell(mMenu, headerState, false);
      positionHeaderMenu();
      mMenu.style.display = "flex";
      positionHeaderMenu();
      requestAnimationFrame(() => {
        const inp = mMenu.querySelector("[data-mp-search]");
        if (inp) { inp.focus(); inp.select(); }
      });
    }

    function closeHeader() {
      headerState.open = false;
      headerState.query = "";
      headerState.kbdIdx = -1;
      if (onToggleGoogleKeyBox) onToggleGoogleKeyBox(false);
      if (mMenu) mMenu.style.display = "none";
    }

    function openFs(opts = {}) {
      if (!fsQuickPop) return;
      if (onEnsureCatalog) onEnsureCatalog();
      fsState.open = true;
      fsState.query = "";
      fsState.kbdIdx = -1;
      fsState.filterTools = typeof opts.filterTools === "boolean" ? opts.filterTools : null;
      mountPanelShell(fsQuickPop, fsState, true);
      fsQuickPop.style.display = "flex";
      if (fsActiveModelCard) fsActiveModelCard.classList.add("is-open");
      requestAnimationFrame(() => {
        const inp = fsQuickPop.querySelector("[data-mp-search]");
        if (inp) { inp.focus(); inp.select(); }
      });
    }

    function closeFs() {
      fsState.open = false;
      fsState.query = "";
      fsState.kbdIdx = -1;
      if (fsQuickPop) fsQuickPop.style.display = "none";
      if (fsActiveModelCard) fsActiveModelCard.classList.remove("is-open");
    }

    function renderIfOpen() {
      if (headerState.open && mMenu && mMenu.style.display !== "none") {
        if (mMenu.querySelector("[data-mp-list]")) renderPanelList(mMenu, headerState, false);
        else mountPanelShell(mMenu, headerState, false);
      }
      if (fsState.open && fsQuickPop && fsQuickPop.style.display !== "none") {
        if (fsQuickPop.querySelector("[data-mp-list]")) renderPanelList(fsQuickPop, fsState, true);
        else mountPanelShell(fsQuickPop, fsState, true);
      }
    }

    // Привязка триггеров
    if (mTrig && mMenu) {
      mTrig.addEventListener("click", (e) => {
        e.stopPropagation();
        if (headerState.open && mMenu.style.display !== "none") closeHeader();
        else openHeader();
      });
      mMenu.addEventListener("click", (e) => e.stopPropagation());
      window.addEventListener("resize", () => {
        if (headerState.open && mMenu.style.display !== "none") positionHeaderMenu();
      });
    }

    if (fsActiveModelCard && fsQuickPop) {
      fsActiveModelCard.addEventListener("click", (e) => {
        e.stopPropagation();
        if (fsState.open && fsQuickPop.style.display !== "none") closeFs();
        else openFs();
      });
      fsQuickPop.addEventListener("click", (e) => e.stopPropagation());
    }

    document.addEventListener("click", (ev) => {
      if (headerState.open && mMenu && !mMenu.contains(ev.target) && (!mTrig || !mTrig.contains(ev.target))) {
        closeHeader();
      }
      if (fsState.open && fsModelWrap && !fsModelWrap.contains(ev.target)) {
        closeFs();
      }
    });

    // Глобальный Ctrl+1..5 (строго по e.code === "Digit1".."Digit5" — работает и на RU-раскладке!)
    window.addEventListener("keydown", (e) => {
      if (!(e.ctrlKey || e.metaKey) || e.altKey || e.shiftKey) return;
      const m = /^Digit([1-5])$/.exec(String(e.code || ""));
      if (!m) return;
      const idx = Number(m[1]) - 1;
      const st = getState();
      const visibleFavIds = (st.favoriteModels || []).filter(
        (id) => st.hasGoogleKey || String(id).startsWith("routerai:") || String(id).startsWith("custom:")
      );
      const targetId = visibleFavIds[idx];
      if (!targetId) return;
      e.preventDefault();
      e.stopPropagation();
      onSelectModel(targetId);
      closeHeader();
      closeFs();
      if (typeof onFlashModelHint === "function") {
        const info = prettyModelLabel(targetId);
        onFlashModelHint(`★ Ctrl+${idx + 1} · ${info.fullLabel || info.label}`);
      }
    });

    return {
      openHeader,
      closeHeader,
      openFs,
      closeFs,
      renderIfOpen,
      isOpen: () => Boolean(headerState.open || fsState.open),
      closeAll: () => {
        const was = Boolean(headerState.open || fsState.open);
        closeHeader();
        closeFs();
        return was;
      }
    };
  }

  window.VektorModelPicker = { create };
})();
