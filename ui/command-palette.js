// Самодостаточная палитра команд Vektor AI (Ctrl+K, работает на RU/EN через e.code === "KeyK")
// Использует токены ui/design-system.css и иконки ui/icons.js (без backdrop-filter).
(() => {
  const THEME_LIST = [
    { id: "aurora", name: "Аврора (тёмная)", kw: "aurora dark тема тёмная стандарт" },
    { id: "windows", name: "Windows Классика (светлая)", kw: "windows light fluent светлая тема" },
    { id: "emerald", name: "Изумруд (Emerald)", kw: "emerald green зелёная изумруд тема" },
    { id: "crimson", name: "Рубин (Crimson)", kw: "crimson red ruby красная рубин тема" },
    { id: "oled", name: "OLED Чёрный", kw: "oled black чёрная амoлед тема" },
    { id: "cyber", name: "Cyber Terminal", kw: "cyber cyan neon терминал кибер тема" },
    { id: "paper", name: "Бумага (Paper Editorial)", kw: "paper light warm бумага светлая тема" },
    { id: "frosted", name: "Frosted Aurora", kw: "frosted glass северное сияние тема" }
  ];

  function create(deps) {
    const icon = (name, sz = 14) => (window.VektorIcons ? window.VektorIcons.svg(name, sz) : "");
    const esc = (s) => {
      const d = document.createElement("div");
      d.textContent = String(s || "");
      return d.innerHTML;
    };

    const backdrop = document.createElement("div");
    backdrop.className = "v-cmd-backdrop";
    backdrop.id = "vektorCmdBackdrop";
    backdrop.setAttribute("role", "dialog");
    backdrop.setAttribute("aria-modal", "true");
    backdrop.setAttribute("aria-label", "Палитра команд Vektor AI");
    backdrop.innerHTML = `
      <div class="v-cmd-dialog">
        <div class="v-cmd-head">
          <span class="v-cmd-head-ico">${icon("search", 15)}</span>
          <input type="text" class="v-cmd-input" id="vektorCmdInput" placeholder="Найти команду, режим, модель, чат или тему…" autocomplete="off" spellcheck="false" />
          <kbd class="v-kbd">Esc</kbd>
        </div>
        <div class="v-cmd-list v-scroll" id="vektorCmdList"></div>
        <div class="v-cmd-foot">
          <div class="v-cmd-foot-hints">
            <span><kbd class="v-kbd">↑↓</kbd> выбор</span>
            <span><kbd class="v-kbd">Enter</kbd> выполнить</span>
          </div>
          <span>Vektor AI</span>
        </div>
      </div>
    `;
    document.body.appendChild(backdrop);

    const inputEl = backdrop.querySelector("#vektorCmdInput");
    const listEl = backdrop.querySelector("#vektorCmdList");

    let isOpenFlag = false;
    let filteredItems = [];
    let activeIdx = 0;

    function buildCommands() {
      const st = (deps && typeof deps.getState === "function") ? (deps.getState() || {}) : {};
      const items = [];
      const add = (group, id, title, opts = {}) => {
        items.push({
          group,
          id,
          title,
          sub: opts.sub || "",
          ico: opts.ico || "command",
          kbd: opts.kbd || "",
          badge: opts.badge || "",
          kw: `${title} ${opts.sub || ""} ${opts.kw || ""} ${group}`.toLowerCase(),
          run: opts.run
        });
      };

      // 1. Быстрые действия чата
      add("Чат и окно", "new-chat", "Новый чат", {
        ico: "plus",
        kw: "новый создать диалог tab new chat",
        run: () => deps.onNewChat && deps.onNewChat()
      });
      add("Чат и окно", "toggle-fs", st.isFullscreen ? "Свернуть в компактное окно F8" : "Открыть на весь экран", {
        ico: st.isFullscreen ? "minimize" : "maximize",
        kbd: "F11",
        kw: "экран fullscreen compact полный",
        run: () => deps.onToggleFullscreen && deps.onToggleFullscreen()
      });
      add("Чат и окно", "pick-model", "Выбрать / найти модель ИИ", {
        ico: "cpu",
        sub: st.activeModelLabel ? `Сейчас: ${st.activeModelLabel}` : "",
        kw: "модель нейросеть model picker deepseek gpt claude gemini qwen",
        run: () => deps.onOpenModelPicker && deps.onOpenModelPicker()
      });
      if (st.previousModelLabel) {
        add("Чат и окно", "swap-model", `Вернуться к прошлой модели: ${st.previousModelLabel}`, {
          ico: "repeat",
          kbd: "⇄",
          kw: "свап прошлая модель swap back",
          run: () => deps.onSwapModel && deps.onSwapModel()
        });
      }
      add("Чат и окно", "copy-chat", "Скопировать весь текущий чат", {
        ico: "copy",
        kw: "копировать переписку copy chat",
        run: () => deps.onCopyChat && deps.onCopyChat()
      });
      add("Чат и окно", "transfer-chat", "Сохранить / перенести чат в другой ИИ", {
        ico: "save",
        kw: "блокнот экспорт перенос export transfer",
        run: () => deps.onTransferChat && deps.onTransferChat()
      });
      add("Чат и окно", "save-log", "Сохранить подробный лог чата", {
        ico: "fileText",
        kw: "лог отладка debug log",
        run: () => deps.onSaveChatLog && deps.onSaveChatLog()
      });
      add("Чат и окно", "open-logs", "Открыть папку сохранённых логов", {
        ico: "folderOpen",
        kw: "папка логи logs folder",
        run: () => deps.onOpenLogsFolder && deps.onOpenLogsFolder()
      });

      // 2. Режим работы и права
      add("Режим и права", "mode-chat", "Режим «Чат» (без инструментов ПК)", {
        ico: "messageSquare",
        badge: st.modeKey === "chat" ? "Активно" : "",
        kw: "чат режим chat mode",
        run: () => deps.onSetMode && deps.onSetMode("chat")
      });
      add("Режим и права", "mode-agent", "Режим «Агент» (файлы, поиск, терминал, интернет)", {
        ico: "wrench",
        badge: st.modeKey === "agent" ? "Активно" : "",
        kw: "агент пк инструменты agent pc mode",
        run: () => deps.onSetMode && deps.onSetMode("agent")
      });
      add("Режим и права", "mode-pro", "Режим «Pro» (песочница кода и управление GUI)", {
        ico: "zap",
        badge: st.modeKey === "pro" ? "Активно" : "",
        kw: "про агент песочница gui pro mode",
        run: () => deps.onSetMode && deps.onSetMode("pro")
      });
      add("Режим и права", "perm-standard", "Права: Спрашивать (без прав админа)", {
        ico: "shield",
        badge: st.agentPermissionMode !== "turbo" ? "Активно" : "",
        kw: "права спрашивать стандарт standard safe",
        run: () => deps.onSetPermission && deps.onSetPermission("standard")
      });
      add("Режим и права", "perm-turbo", "Права: Турбо (Администратор без подтверждений)", {
        ico: "zap",
        badge: st.agentPermissionMode === "turbo" ? "Активно" : "",
        kw: "турбо админ uac turbo admin",
        run: () => deps.onSetPermission && deps.onSetPermission("turbo")
      });

      // 3. Рабочая папка и вложения
      add("Рабочая папка и вложения", "ws-pick", "Выбрать рабочую папку для этого чата…", {
        ico: "folder",
        sub: st.workspaceDir || "Desktop (по умолчанию)",
        kw: "папка проект workspace dir folder",
        run: () => deps.onPickWorkspace && deps.onPickWorkspace()
      });
      if (st.workspaceDir) {
        add("Рабочая папка и вложения", "ws-reset", "Сбросить рабочую папку на Desktop", {
          ico: "monitor",
          kw: "сброс desktop рабочий стол workspace reset",
          run: () => deps.onResetWorkspace && deps.onResetWorkspace()
        });
      }
      add("Рабочая папка и вложения", "ws-open", "Открыть рабочую папку в Проводнике", {
        ico: "externalLink",
        kw: "проводник explorer open folder",
        run: () => deps.onOpenWorkspace && deps.onOpenWorkspace()
      });
      add("Рабочая папка и вложения", "attach-file", "Прикрепить файл или картинку", {
        ico: "paperclip",
        kw: "файл фото вложение attach image",
        run: () => deps.onAttachFile && deps.onAttachFile()
      });
      add("Рабочая папка и вложения", "attach-rag", "Подключить папку в базу знаний (RAG)", {
        ico: "database",
        kw: "база знаний rag папка документы",
        run: () => deps.onAttachRagFolder && deps.onAttachRagFolder()
      });
      add("Рабочая папка и вложения", "cap-region", "Прикрепить скриншот области экрана", {
        ico: "crop",
        kw: "скриншот область screenshot region",
        run: () => deps.onCaptureRegion && deps.onCaptureRegion()
      });
      add("Рабочая папка и вложения", "cap-full", "Прикрепить скриншот всего экрана", {
        ico: "monitor",
        kw: "скриншот экран full screen",
        run: () => deps.onCaptureFull && deps.onCaptureFull()
      });

      // 4. Голос и переключатели
      add("Инструменты и голос", "voice-dict", "Голосовой ввод (диктовка в поле)", {
        ico: "mic",
        kw: "голос микрофон диктовка voice mic",
        run: () => deps.onVoiceInput && deps.onVoiceInput()
      });
      add("Инструменты и голос", "voice-comp", st.voiceCompanionActive ? "Остановить режим «Собеседник»" : "Запустить живой диалог «Собеседник»", {
        ico: "audioLines",
        badge: st.voiceCompanionActive ? "Вкл" : "",
        kw: "собеседник диалог голос hands-free companion",
        run: () => deps.onToggleCompanion && deps.onToggleCompanion()
      });
      add("Инструменты и голос", "tgl-scripts", `${st.localScriptsEnabled ? "Выключить" : "Включить"} скрипты (0 ₽)`, {
        ico: "terminal",
        badge: st.localScriptsEnabled ? "Вкл" : "Выкл",
        kw: "скрипты бесплатно локальные scripts",
        run: () => deps.onToggleScripts && deps.onToggleScripts()
      });
      add("Инструменты и голос", "tgl-spell", `${st.spellCheckEnabled ? "Выключить" : "Включить"} проверку орфографии (0 ₽)`, {
        ico: "penLine",
        badge: st.spellCheckEnabled ? "Вкл" : "Выкл",
        kw: "орфография ошибки текст spell",
        run: () => deps.onToggleSpell && deps.onToggleSpell()
      });
      add("Инструменты и голос", "tgl-autoopen", `${st.autoOpenCreatedFiles ? "Выключить" : "Включить"} автооткрытие созданных файлов`, {
        ico: "folderOpen",
        badge: st.autoOpenCreatedFiles ? "Вкл" : "Выкл",
        kw: "автооткрытие файлы auto open",
        run: () => deps.onToggleAutoOpen && deps.onToggleAutoOpen()
      });

      // 5. Избранные модели ★ (Ctrl+1..5)
      const favs = Array.isArray(st.favoriteModels) ? st.favoriteModels : [];
      favs.slice(0, 5).forEach((fm, idx) => {
        if (!fm || !fm.id) return;
        add("Избранные модели", `fav-${idx}`, fm.label || fm.id, {
          ico: "star",
          sub: fm.rawId || "",
          kbd: `Ctrl+${idx + 1}`,
          badge: fm.id === st.activeModel ? "Активно" : "",
          kw: `модель избранное star favorite ${fm.id} ${fm.label || ""}`,
          run: () => deps.onSelectModel && deps.onSelectModel(fm.id)
        });
      });

      // 6. Переключение между открытыми чатами
      const openTabs = Array.isArray(st.tabs) ? st.tabs : [];
      if (openTabs.length > 1) {
        openTabs.forEach((t) => {
          if (!t) return;
          add("Открытые чаты", `tab-${t.id}`, t.title || `Чат ${t.num || ""}`, {
            ico: "messageSquare",
            sub: t.workspaceDir ? `Папка: ${t.workspaceDir}` : "",
            badge: t.id === st.activeTabId ? "Текущий" : "",
            kw: `чат диалог tab switch ${t.title || ""}`,
            run: () => deps.onSwitchTab && deps.onSwitchTab(t.id)
          });
        });
      }

      // 7. Окна Vektor AI
      add("Окна Vektor AI", "win-settings", "Настройки Vektor AI", {
        ico: "settings",
        kw: "настройки параметры settings config",
        run: () => deps.onOpenSettings && deps.onOpenSettings("general")
      });
      add("Окна Vektor AI", "win-catalog", "Все модели и API-ключи", {
        ico: "layers",
        kw: "каталог модели ключи api routerai google catalog",
        run: () => deps.onOpenCatalog && deps.onOpenCatalog()
      });
      add("Окна Vektor AI", "win-balance", "История расходов и баланс", {
        ico: "wallet",
        kw: "баланс расходы история рубли balance history",
        run: () => deps.onOpenBalance && deps.onOpenBalance()
      });
      add("Окна Vektor AI", "win-features", "Возможности и новинки", {
        ico: "sparkles",
        kw: "возможности справка новинки onboarding features",
        run: () => deps.onOpenFeatures && deps.onOpenFeatures()
      });
      add("Окна Vektor AI", "win-ollama", "Локальные модели (Ollama · 0 ₽)", {
        ico: "cpu",
        kw: "ollama локальные бесплатно local",
        run: () => deps.onOpenOllama && deps.onOpenOllama()
      });

      // 8. Быстрая смена темы оформления
      for (const th of THEME_LIST) {
        add("Оформление", `theme-${th.id}`, `Тема: ${th.name}`, {
          ico: "palette",
          badge: st.theme === th.id ? "Активно" : "",
          kw: th.kw,
          run: () => deps.onSetTheme && deps.onSetTheme(th.id)
        });
      }
      add("Оформление", "theme-square", st.squareFrames ? "Скруглённые углы окон" : "Квадратные рамки окон", {
        ico: "sliders",
        badge: st.squareFrames ? "Квадрат" : "Скруглённые",
        kw: "квадратные углы рамки скругление square sharp corners",
        run: () => deps.onToggleSquare && deps.onToggleSquare()
      });

      return items;
    }

    function filterCommands(all, rawQuery) {
      const q = String(rawQuery || "").trim().toLowerCase();
      if (!q) return all;
      const tokens = q.split(/\s+/).filter(Boolean);
      return all.filter((it) => tokens.every((tk) => it.kw.includes(tk)));
    }

    function render() {
      const all = buildCommands();
      filteredItems = filterCommands(all, inputEl.value);
      if (activeIdx >= filteredItems.length) activeIdx = Math.max(0, filteredItems.length - 1);
      if (activeIdx < 0) activeIdx = 0;

      if (!filteredItems.length) {
        listEl.innerHTML = `<div class="v-cmd-empty">Ничего не найдено по запросу «${esc(inputEl.value)}»</div>`;
        return;
      }

      let html = "";
      let lastGroup = "";
      filteredItems.forEach((it, idx) => {
        if (it.group !== lastGroup) {
          lastGroup = it.group;
          html += `<div class="v-cmd-group">${esc(it.group)}</div>`;
        }
        const badgeHtml = it.badge ? `<span class="v-badge is-accent">${esc(it.badge)}</span>` : "";
        const kbdHtml = it.kbd ? `<kbd class="v-kbd">${esc(it.kbd)}</kbd>` : "";
        html += `
          <button type="button" class="v-cmd-item ${idx === activeIdx ? "is-active" : ""}" data-cmd-idx="${idx}">
            <span class="v-cmd-item-left">
              <span class="v-cmd-item-ico">${icon(it.ico, 14)}</span>
              <span class="v-cmd-item-txt">
                <span class="v-cmd-item-title">${esc(it.title)}</span>
                ${it.sub ? `<span class="v-cmd-item-sub">${esc(it.sub)}</span>` : ""}
              </span>
            </span>
            <span class="v-cmd-item-right">${badgeHtml}${kbdHtml}</span>
          </button>
        `;
      });
      listEl.innerHTML = html;

      listEl.querySelectorAll(".v-cmd-item").forEach((btn) => {
        btn.addEventListener("mouseenter", () => {
          const i = Number(btn.dataset.cmdIdx);
          if (!Number.isNaN(i) && i !== activeIdx) {
            activeIdx = i;
            syncActiveRow(false);
          }
        });
        btn.addEventListener("click", () => {
          const i = Number(btn.dataset.cmdIdx);
          executeIndex(i);
        });
      });
    }

    function syncActiveRow(scrollIntoView = true) {
      const rows = listEl.querySelectorAll(".v-cmd-item");
      rows.forEach((row) => {
        const isAct = Number(row.dataset.cmdIdx) === activeIdx;
        row.classList.toggle("is-active", isAct);
        if (isAct && scrollIntoView && typeof row.scrollIntoView === "function") {
          row.scrollIntoView({ block: "nearest" });
        }
      });
    }

    function executeIndex(idx) {
      const it = filteredItems[idx];
      if (!it) return;
      close(false);
      if (typeof it.run === "function") {
        try { it.run(); } catch (_) {}
      }
    }

    function open() {
      if (isOpenFlag) return;
      isOpenFlag = true;
      inputEl.value = "";
      activeIdx = 0;
      render();
      backdrop.classList.add("open");
      setTimeout(() => {
        try { inputEl.focus(); } catch (_) {}
      }, 0);
    }

    function close(restoreFocus = true) {
      if (!isOpenFlag) return false;
      isOpenFlag = false;
      backdrop.classList.remove("open");
      if (restoreFocus && deps && typeof deps.onCloseFocus === "function") {
        setTimeout(() => {
          try { deps.onCloseFocus(); } catch (_) {}
        }, 0);
      }
      return true;
    }

    function toggle() {
      if (isOpenFlag) close(true);
      else open();
    }

    inputEl.addEventListener("input", () => {
      activeIdx = 0;
      render();
    });

    inputEl.addEventListener("keydown", (e) => {
      if (e.key === "ArrowDown") {
        e.preventDefault();
        if (filteredItems.length) {
          activeIdx = (activeIdx + 1) % filteredItems.length;
          syncActiveRow(true);
        }
      } else if (e.key === "ArrowUp") {
        e.preventDefault();
        if (filteredItems.length) {
          activeIdx = (activeIdx - 1 + filteredItems.length) % filteredItems.length;
          syncActiveRow(true);
        }
      } else if (e.key === "Enter") {
        e.preventDefault();
        executeIndex(activeIdx);
      } else if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        close(true);
      }
    });

    backdrop.addEventListener("click", (e) => {
      if (e.target === backdrop) close(true);
    });

    // Глобальный Ctrl+K / Cmd+K по физическому e.code === "KeyK" (работает на RU и EN раскладке)
    window.addEventListener("keydown", (e) => {
      if ((e.ctrlKey || e.metaKey) && !e.altKey && !e.shiftKey && e.code === "KeyK") {
        if (deps && typeof deps.canOpen === "function" && !deps.canOpen()) return;
        e.preventDefault();
        toggle();
      }
    });

    return {
      open,
      close,
      toggle,
      isOpen: () => isOpenFlag
    };
  }

  window.VektorCommandPalette = { create };
})();
