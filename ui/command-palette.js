// Самодостаточная палитра команд Vektor AI (Ctrl+K, работает на RU/EN через e.code === "KeyK")
// Глобальный поиск: команды + полнотекстовый поиск по чатам Vektor AI + локальные файлы ПК (Spotlight / Raycast).
// Использует токены ui/design-system.css и монохромные SVG-иконки ui/icons.js (без backdrop-filter).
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

  const CODE_EXTS = new Set([".js", ".ts", ".jsx", ".tsx", ".py", ".html", ".htm", ".css", ".scss", ".json", ".xml", ".yml", ".yaml", ".sql", ".sh", ".ps1", ".bat", ".cmd", ".c", ".cpp", ".h", ".cs", ".java", ".go", ".rs", ".php", ".rb"]);
  const DOC_EXTS = new Set([".txt", ".md", ".doc", ".docx", ".pdf", ".rtf", ".odt", ".csv", ".xls", ".xlsx", ".ppt", ".pptx", ".log", ".ini", ".cfg", ".conf"]);
  const IMG_EXTS = new Set([".png", ".jpg", ".jpeg", ".webp", ".gif", ".bmp", ".svg", ".ico"]);
  const AUDIO_EXTS = new Set([".mp3", ".wav", ".ogg", ".oga", ".opus", ".m4a", ".flac", ".aac"]);
  const VIDEO_EXTS = new Set([".mp4", ".webm", ".mkv", ".avi", ".mov"]);
  const ARCH_EXTS = new Set([".zip", ".rar", ".7z", ".tar", ".gz", ".exe", ".msi"]);

  function fileIconForExt(ext) {
    const e = String(ext || "").toLowerCase();
    if (CODE_EXTS.has(e)) return "fileCode";
    if (DOC_EXTS.has(e)) return "fileText";
    if (IMG_EXTS.has(e)) return "image";
    if (AUDIO_EXTS.has(e)) return "music";
    if (VIDEO_EXTS.has(e)) return "film";
    if (ARCH_EXTS.has(e)) return "package";
    return "file";
  }

  function formatSizeFallback(bytes) {
    const b = Math.max(0, Number(bytes) || 0);
    if (b < 1024) return `${b} Б`;
    if (b < 1024 * 1024) return `${(b / 1024).toFixed(b < 10 * 1024 ? 1 : 0)} КБ`;
    return `${(b / (1024 * 1024)).toFixed(1)} МБ`;
  }

  function tsVal(v) {
    const n = Date.parse(v || "");
    return Number.isFinite(n) ? n : 0;
  }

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
    backdrop.setAttribute("aria-label", "Палитра команд и поиска Vektor AI");
    backdrop.innerHTML = `
      <div class="v-cmd-dialog">
        <div class="v-cmd-head">
          <span class="v-cmd-head-ico">${icon("search", 15)}</span>
          <input type="text" class="v-cmd-input" id="vektorCmdInput" placeholder="Команды, чаты, файлы на ПК, модели или темы…" autocomplete="off" spellcheck="false" />
          <kbd class="v-kbd">Esc</kbd>
        </div>
        <div class="v-cmd-list v-scroll" id="vektorCmdList"></div>
        <div class="v-cmd-foot">
          <div class="v-cmd-foot-hints">
            <span><kbd class="v-kbd">↑↓</kbd> выбор</span>
            <span><kbd class="v-kbd">Enter</kbd> открыть</span>
            <span><kbd class="v-kbd">Shift+Enter</kbd> спросить ИИ</span>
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
    let fileSearchTimer = null;
    let searchReqId = 0;
    let fileResults = [];
    let fileSearchQuery = "";
    let fileSearchLoading = false;
    let cachedAutomations = [];
    let cachedQuickPrompts = [];

    function buildCommands(st) {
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
      add("Чат и окно", "pin-active-chat", st.activeTabPinned ? "Открепить текущий чат" : "Закрепить текущий чат", {
        ico: st.activeTabPinned ? "pinOff" : "pin",
        badge: st.activeTabPinned ? "Закреплён" : "",
        kw: "закрепить открепить пин pin unpin чат текущий",
        run: () => deps.onTogglePinActiveTab && deps.onTogglePinActiveTab()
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
      add("Инструменты и голос", "game-copilot", "Игровой ИИ-штурман (подсказки без Alt+Tab)", {
        ico: "gamepad",
        kbd: st.gameCopilotHotkey || "Alt+Shift+X",
        kw: "игра штурман гейминг game copilot оверлей подсказка экран голос",
        run: () => deps.onTriggerGameCopilot && deps.onTriggerGameCopilot()
      });
      add("Инструменты и голос", "game-copilot-to-chat", "Продолжить последний ответ ИИ-штурмана в чате F8", {
        ico: "messageSquare",
        kbd: "Alt+Shift+F",
        kw: "штурман продолжить перенести чат f8 скриншот copilot",
        run: () => deps.onContinueCopilotChat && deps.onContinueCopilotChat()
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

      // 5.5. Быстрые промпты (шаблоны команд)
      if (Array.isArray(cachedQuickPrompts) && cachedQuickPrompts.length) {
        for (const qp of cachedQuickPrompts) {
          if (!qp || !qp.id || !qp.title) continue;
          add("Быстрые промпты", `qp-${qp.id}`, qp.title, {
            ico: qp.icon || "sparkles",
            sub: String(qp.prompt || "").slice(0, 72),
            badge: qp.mode === "chat" ? "В чат" : "Шаблон",
            kw: `быстрый промпт шаблон prompt ${qp.title} ${qp.prompt || ""}`,
            run: () => deps.onApplyQuickPrompt && deps.onApplyQuickPrompt(qp)
          });
        }
      }
      add("Быстрые промпты", "qp-manage", "Настроить быстрые промпты…", {
        ico: "edit",
        kw: "настроить добавить промпт шаблон меню выделения",
        run: () => deps.onOpenSettings && deps.onOpenSettings("popup-menu")
      });

      // 6. Окна Vektor AI
      add("Окна Vektor AI", "win-settings", "Настройки Vektor AI", {
        ico: "settings",
        kw: "настройки параметры settings config",
        run: () => deps.onOpenSettings && deps.onOpenSettings("general")
      });
      add("Окна Vektor AI", "win-settings-copilot", "Настройки ИИ-штурмана", {
        ico: "gamepad",
        kw: "настройки штурман игровой game copilot оверлей ar подсветка settings",
        run: () => deps.onOpenSettings && deps.onOpenSettings("game-copilot")
      });
      add("Окна Vektor AI", "win-settings-automations", "Автоматизации и напоминания", {
        ico: "clock",
        sub: cachedAutomations.length ? `Правил: ${cachedAutomations.length}` : "Таймеры 0 ₽, разбор Загрузок и ИИ-сводки",
        kw: "автоматизации напоминания таймеры разбор загрузок сводка расписание дежурные clock automations",
        run: () => deps.onOpenSettings && deps.onOpenSettings("automations")
      });
      if (Array.isArray(cachedAutomations) && cachedAutomations.length) {
        const sortedRules = cachedAutomations
          .slice()
          .sort((a, b) => Number(Boolean(b.enabled)) - Number(Boolean(a.enabled)))
          .slice(0, 6);
        for (const r of sortedRules) {
          if (!r || !r.id) continue;
          const rIco = r.kind === "folder_sort" ? "folder" : (r.kind === "ai_briefing" ? "sun" : "timer");
          const rBadge = !r.enabled ? "Выкл" : (r.kind === "ai_briefing" ? "Запустить · ИИ" : "Запустить · 0 ₽");
          add("Автоматизации", `auto-run-${r.id}`, `Запустить: ${r.name || "правило"}`, {
            ico: rIco,
            sub: r.kind === "folder_sort" ? ((r.config && r.config.folderPath) || "Разбор папки") : ((r.config && r.config.message) || (r.kind === "ai_briefing" ? "ИИ-сводка" : "Напоминание")),
            badge: rBadge,
            kw: `автоматизация запустить правило ${r.name || ""} ${r.kind || ""}`,
            run: () => deps.onRunAutomation && deps.onRunAutomation(r.id)
          });
        }
      }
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

      // 7. Быстрая смена темы оформления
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

    function buildQuickChatsSection(st) {
      const openTabs = Array.isArray(st.tabs) ? st.tabs.slice() : [];
      if (!openTabs.length) return [];
      const pinned = openTabs
        .filter((t) => t && t.pinned)
        .sort((a, b) => tsVal(b.pinnedAt || b.updatedAt) - tsVal(a.pinnedAt || a.updatedAt));
      const regular = openTabs
        .filter((t) => t && !t.pinned)
        .sort((a, b) => tsVal(b.updatedAt) - tsVal(a.updatedAt));
      return pinned.concat(regular).slice(0, 4).map((t) => ({
        group: "Чаты",
        id: `qchat-${t.id}`,
        title: t.title || `Чат ${t.num || ""}`,
        sub: t.workspaceDir ? `Папка: ${t.workspaceDir}` : "",
        ico: t.pinned ? "pin" : "messageSquare",
        badge: t.pinned ? "Закреплён" : (t.id === st.activeTabId ? "Текущий" : ""),
        kw: `чат ${t.title || ""}`.toLowerCase(),
        run: () => deps.onSwitchTab && deps.onSwitchTab(t.id)
      }));
    }

    function filterCommands(all, rawQuery) {
      const q = String(rawQuery || "").trim().toLowerCase();
      if (!q) return all;
      const tokens = q.split(/\s+/).filter(Boolean);
      return all.filter((it) => tokens.every((tk) => it.kw.includes(tk)));
    }

    function scheduleFileSearch(rawQuery) {
      if (fileSearchTimer) {
        clearTimeout(fileSearchTimer);
        fileSearchTimer = null;
      }
      const q = String(rawQuery || "").trim();
      if (q.length < 2 || !deps || typeof deps.searchLocalFiles !== "function") {
        searchReqId++;
        fileResults = [];
        fileSearchQuery = "";
        fileSearchLoading = false;
        return;
      }
      if (q === fileSearchQuery && !fileSearchLoading) {
        return;
      }
      const reqId = ++searchReqId;
      fileSearchQuery = q;
      fileSearchLoading = true;
      fileSearchTimer = setTimeout(async () => {
        fileSearchTimer = null;
        try {
          const res = await deps.searchLocalFiles(q);
          if (!isOpenFlag || reqId !== searchReqId) return;
          fileResults = (res && Array.isArray(res.items)) ? res.items : [];
          fileSearchLoading = false;
          render();
        } catch (_) {
          if (!isOpenFlag || reqId !== searchReqId) return;
          fileResults = [];
          fileSearchLoading = false;
          render();
        }
      }, 110);
    }

    function render() {
      const st = (deps && typeof deps.getState === "function") ? (deps.getState() || {}) : {};
      const rawQ = String(inputEl.value || "");
      const q = rawQ.trim();
      const allCmds = buildCommands(st);

      const combined = [];
      if (!q) {
        // Пустая строка: компактная секция «Чаты» (до 4: сначала закреплённые, затем последние) + команды
        const quickChats = buildQuickChatsSection(st);
        const firstGroupEnd = allCmds.findIndex((c) => c.group !== "Чат и окно");
        if (firstGroupEnd > 0) {
          combined.push(...allCmds.slice(0, firstGroupEnd), ...quickChats, ...allCmds.slice(firstGroupEnd));
        } else {
          combined.push(...quickChats, ...allCmds);
        }
      } else if (q.length < 2) {
        const matchedCmds = filterCommands(allCmds, q);
        const matchedChats = buildQuickChatsSection(st).filter((c) => c.kw.includes(q.toLowerCase()));
        combined.push(...matchedCmds, ...matchedChats);
      } else {
        // >= 2 символов: 1) Команды и режимы  2) Чаты Vektor AI  3) Файлы на ПК
        const matchedCmds = filterCommands(allCmds, q).map((c) => ({ ...c, group: "Команды и режимы" }));
        combined.push(...matchedCmds);

        if (deps && typeof deps.searchChats === "function") {
          const chatHits = deps.searchChats(q) || [];
          chatHits.slice(0, 8).forEach((hit, idx) => {
            combined.push({
              group: "Чаты Vektor AI",
              id: `chathit-${hit.tabId}-${idx}`,
              kind: "chat",
              title: hit.title || "Чат",
              sub: hit.snippet || "",
              ico: hit.pinned ? "pin" : "messageSquare",
              badge: hit.pinned ? "Закреплён" : "",
              run: () => {
                if (deps.onJumpToChat) deps.onJumpToChat(hit.tabId, hit);
                else if (deps.onSwitchTab) deps.onSwitchTab(hit.tabId);
              }
            });
          });
        }

        if (q === fileSearchQuery && fileResults.length) {
          fileResults.forEach((f, idx) => {
            const sz = f.sizeText || formatSizeFallback(f.size);
            combined.push({
              group: "Файлы на ПК",
              id: `file-${idx}`,
              kind: "file",
              fileItem: f,
              title: f.name || f.path,
              sub: `${f.folderLabel || "ПК"} · ${sz}`,
              tooltip: f.path || "",
              ico: fileIconForExt(f.ext),
              run: () => deps.onOpenLocalFile && deps.onOpenLocalFile(f.path),
              runShift: () => deps.onAskAiAboutFile && deps.onAskAiAboutFile(f)
            });
          });
        }
      }

      filteredItems = combined;
      if (activeIdx >= filteredItems.length) activeIdx = Math.max(0, filteredItems.length - 1);
      if (activeIdx < 0) activeIdx = 0;

      if (!filteredItems.length && !fileSearchLoading) {
        listEl.innerHTML = `<div class="v-cmd-empty">Ничего не найдено по запросу «${esc(rawQ)}»</div>`;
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
        const fileActsHtml = it.kind === "file"
          ? `<span class="v-cmd-file-acts">
               <button type="button" class="v-cmd-act-btn is-ai" data-cmd-ask="${idx}" title="Прикрепить и спросить ИИ (Shift+Enter)">${icon("sparkles", 11)}<span>Спросить ИИ</span></button>
               <button type="button" class="v-cmd-act-btn" data-cmd-dir="${idx}" title="Показать файл в папке">${icon("folderOpen", 12)}</button>
             </span>`
          : "";
        const subCls = it.kind === "chat" ? "v-cmd-item-sub is-snippet" : "v-cmd-item-sub";
        const tipAttr = it.tooltip ? ` title="${esc(it.tooltip)}"` : "";
        html += `
          <div role="button" tabindex="-1" class="v-cmd-item ${idx === activeIdx ? "is-active" : ""}${it.kind === "file" ? " is-file" : ""}" data-cmd-idx="${idx}"${tipAttr}>
            <span class="v-cmd-item-left">
              <span class="v-cmd-item-ico">${icon(it.ico, 14)}</span>
              <span class="v-cmd-item-txt">
                <span class="v-cmd-item-title">${esc(it.title)}</span>
                ${it.sub ? `<span class="${subCls}">${esc(it.sub)}</span>` : ""}
              </span>
            </span>
            <span class="v-cmd-item-right">${fileActsHtml}${badgeHtml}${kbdHtml}</span>
          </div>
        `;
      });

      if (q.length >= 2 && fileSearchLoading) {
        if (lastGroup !== "Файлы на ПК") {
          html += `<div class="v-cmd-group">Файлы на ПК</div>`;
        }
        html += `<div class="v-cmd-loading">Ищу файлы на ПК…</div>`;
      }

      listEl.innerHTML = html;

      listEl.querySelectorAll(".v-cmd-item").forEach((row) => {
        row.addEventListener("mouseenter", () => {
          const i = Number(row.dataset.cmdIdx);
          if (!Number.isNaN(i) && i !== activeIdx) {
            activeIdx = i;
            syncActiveRow(false);
          }
        });
        row.addEventListener("click", (e) => {
          if (e.target && e.target.closest && e.target.closest("[data-cmd-ask], [data-cmd-dir]")) return;
          const i = Number(row.dataset.cmdIdx);
          executeIndex(i, e.shiftKey);
        });
      });

      listEl.querySelectorAll("[data-cmd-ask]").forEach((btn) => {
        btn.addEventListener("click", (e) => {
          e.stopPropagation();
          const it = filteredItems[Number(btn.dataset.cmdAsk)];
          if (!it || !it.fileItem) return;
          close(false);
          if (deps && deps.onAskAiAboutFile) deps.onAskAiAboutFile(it.fileItem);
        });
      });

      listEl.querySelectorAll("[data-cmd-dir]").forEach((btn) => {
        btn.addEventListener("click", (e) => {
          e.stopPropagation();
          const it = filteredItems[Number(btn.dataset.cmdDir)];
          if (!it || !it.fileItem) return;
          close(false);
          if (deps && deps.onShowLocalFileInFolder) deps.onShowLocalFileInFolder(it.fileItem.path);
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

    function executeIndex(idx, isShift = false) {
      const it = filteredItems[idx];
      if (!it) return;
      close(false);
      if (isShift && typeof it.runShift === "function") {
        try { it.runShift(); } catch (_) {}
        return;
      }
      if (typeof it.run === "function") {
        try { it.run(); } catch (_) {}
      }
    }

    function open() {
      if (isOpenFlag) return;
      isOpenFlag = true;
      inputEl.value = "";
      activeIdx = 0;
      if (deps && typeof deps.loadQuickPrompts === "function") {
        Promise.resolve(deps.loadQuickPrompts())
          .then((res) => {
            if (!isOpenFlag) return;
            cachedQuickPrompts = (res && Array.isArray(res.items)) ? res.items : [];
            render();
          })
          .catch(() => {});
      }
      if (deps && typeof deps.loadAutomations === "function") {
        Promise.resolve(deps.loadAutomations())
          .then((snap) => {
            if (!isOpenFlag) return;
            cachedAutomations = (snap && Array.isArray(snap.rules)) ? snap.rules : [];
            render();
          })
          .catch(() => {});
      }
      searchReqId++;
      if (fileSearchTimer) { clearTimeout(fileSearchTimer); fileSearchTimer = null; }
      fileResults = [];
      fileSearchQuery = "";
      fileSearchLoading = false;
      render();
      backdrop.classList.add("open");
      setTimeout(() => {
        try { inputEl.focus(); } catch (_) {}
      }, 0);
    }

    function close(restoreFocus = true) {
      if (!isOpenFlag) return false;
      isOpenFlag = false;
      searchReqId++;
      if (fileSearchTimer) { clearTimeout(fileSearchTimer); fileSearchTimer = null; }
      fileSearchLoading = false;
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
      scheduleFileSearch(inputEl.value);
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
        executeIndex(activeIdx, Boolean(e.shiftKey));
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
