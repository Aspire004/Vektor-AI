(() => {
  "use strict";

  // Интерактивный 4-шаговый туториал «Быстрый старт» для окна знакомства Vektor AI.
  function mount(opts = {}) {
    const rootEl = opts.rootEl;
    if (!rootEl) return null;

    const vIcon = typeof opts.vIcon === "function" ? opts.vIcon : () => "";
    const showToast = typeof opts.showToast === "function" ? opts.showToast : () => {};
    const onJumpToKeys = typeof opts.onJumpToKeys === "function" ? opts.onJumpToKeys : () => {};
    const onOpenFeatures = typeof opts.onOpenFeatures === "function" ? opts.onOpenFeatures : () => {};
    const onOpenSettings = typeof opts.onOpenSettings === "function" ? opts.onOpenSettings : () => {};
    const onFinish = typeof opts.onFinish === "function" ? opts.onFinish : () => {};

    const STEP_LABELS = ["Знакомство", "Попробуй 0 ₽", "Подключение", "Шпаргалка"];
    const TOTAL_STEPS = STEP_LABELS.length;
    let currentStep = 0;
    const tried = new Set();
    let connState = { connected: false, label: "" };

    function escHtml(s) {
      return String(s || "")
        .replace(/&/g, "&amp;")
        .replace(/</g, "&lt;")
        .replace(/>/g, "&gt;")
        .replace(/"/g, "&quot;");
    }

    function renderStep0() {
      return `
        <div class="tour-hero">
          <div class="tour-hero-icon">${vIcon("bot", 22)}</div>
          <div>
            <div class="tour-hero-title">Добро пожаловать в Vektor AI</div>
            <div class="tour-hero-sub">
              Программа тихо живёт в системном трее возле часов (значок <code>^</code>) и вызывается горячими клавишами в любой программе, браузере или игре.
            </div>
          </div>
        </div>

        <div class="tour-cards">
          <div class="tour-card">
            <div class="tour-card-ico is-ok">${vIcon("sparkles", 15)}</div>
            <div class="tour-card-body">
              <div class="tour-card-title">Бесплатно сразу (0 ₽)</div>
              <div class="tour-card-desc">Скриншоты экрана <code>F2</code>, умный буфер обмена <code>Alt+V</code>, быстрый перевод и озвучка текста <code>Alt+Q</code>, проверка орфографии — работают без ключей и подписок.</div>
            </div>
          </div>

          <div class="tour-card">
            <div class="tour-card-ico">${vIcon("messageSquare", 15)}</div>
            <div class="tour-card-body">
              <div class="tour-card-title">Умный чат и ПК-агент <code>F8</code></div>
              <div class="tour-card-desc">Отвечает на вопросы, работает с файлами, создаёт Word/Excel/PowerPoint и показывает живой предпросмотр веб-страниц и кода.</div>
            </div>
          </div>

          <div class="tour-card">
            <div class="tour-card-ico">${vIcon("gamepad", 15)}</div>
            <div class="tour-card-body">
              <div class="tour-card-title">Игровой ИИ-штурман <code>Alt+Shift+X</code></div>
              <div class="tour-card-desc">Видит ваш экран прямо поверх игры или программы без Alt+Tab и подсвечивает нужные кнопки и предметы неоновой линией.</div>
            </div>
          </div>
        </div>
      `;
    }

    function renderTryCard(id, iconName, title, badge, desc, btnLabel) {
      const done = tried.has(id);
      return `
        <div class="tour-try-card ${done ? "is-done" : ""}">
          <div class="tour-try-top">
            <div class="tour-try-head">
              <span class="tour-try-ico">${vIcon(iconName, 14)}</span>
              <span class="tour-try-title">${escHtml(title)}</span>
              <span class="tour-try-kbd">${escHtml(badge)}</span>
            </div>
            <button type="button" class="tour-try-btn ${done ? "is-done" : ""}" data-tour-try="${id}">
              ${done ? `${vIcon("check", 12)} Проверено` : `${vIcon("zap", 12)} ${escHtml(btnLabel)}`}
            </button>
          </div>
          <div class="tour-try-desc">${escHtml(desc)}</div>
        </div>
      `;
    }

    function renderStep1() {
      const doneCount = tried.size;
      const allDone = doneCount === 3;
      return `
        <div class="tour-step-head">
          <div>
            <div class="tour-step-title">Попробуйте 3 главные фичи прямо сейчас</div>
            <div class="tour-step-sub">Это безопасно и бесплатно (0 ₽) — реальные окна и подсказки появятся прямо поверх экрана.</div>
          </div>
          <span class="tour-progress-pill ${allDone ? "is-done" : ""}">
            ${allDone ? `${vIcon("check", 12)} Всё проверено (3 из 3)` : `Проверено ${doneCount} из 3`}
          </span>
        </div>

        <div class="tour-try-list">
          ${renderTryCard(
            "copilot-card",
            "gamepad",
            "Карточка ИИ-штурмана поверх экрана",
            "Alt+Shift+X",
            "Покажет компактный полупрозрачный HUD внизу экрана — так штурман отвечает в играх и программах без сворачивания.",
            "Попробовать"
          )}
          ${renderTryCard(
            "copilot-marker",
            "eye",
            "Неоновая AR-обводка цели",
            "0 ₽ тест",
            "Нарисует аккуратный светящийся контур поверх экрана — так штурман показывает, куда нажать или где находится объект.",
            "Попробовать"
          )}
          ${renderTryCard(
            "f8-chat",
            "messageSquare",
            "Главный ИИ-чат F8",
            "F8",
            "Откроет окно чата и вставит готовый пример вопроса (ничего не отправляя, пока вы сами не нажмёте Enter).",
            "Открыть F8"
          )}
        </div>
      `;
    }

    function renderStep2() {
      const statusHtml = connState.connected
        ? `<div class="tour-conn-banner is-ok">${vIcon("shieldCheck", 15)}<span><b>ИИ уже подключён</b> (${escHtml(connState.label)}) — можно сразу пользоваться чатом <code>F8</code> и штурманом!</span></div>`
        : `<div class="tour-conn-banner">${vIcon("info", 15)}<span>Базовые инструменты уже работают за <b>0 ₽</b>. Для чата <code>F8</code> и штурмана выберите удобный способ подключения:</span></div>`;

      return `
        <div class="tour-step-head">
          <div>
            <div class="tour-step-title">Как подключить ИИ (1 из 3 способов)</div>
            <div class="tour-step-sub">Нажмите на подходящий вариант — откроется пошаговая настройка ключа.</div>
          </div>
        </div>

        ${statusHtml}

        <div class="tour-mode-list">
          <button type="button" class="tour-mode-btn" data-tour-mode="routerai">
            <div class="tour-mode-ico">${vIcon("key", 15)}</div>
            <div class="tour-mode-info">
              <div class="tour-mode-top">
                <span class="tour-mode-name">Агрегаторы ИИ (RouterAI · Polza.ai · AITunnel)</span>
                <span class="tour-mode-badge is-rec">Рекомендуем RouterAI</span>
              </div>
              <div class="tour-mode-desc">Работают в РФ без VPN · оплата рублями · сравнение вариантов и резервный ключ внутри.</div>
            </div>
            <span class="tour-mode-arr">${vIcon("chevronRight", 14)}</span>
          </button>

          <button type="button" class="tour-mode-btn" data-tour-mode="ollama">
            <div class="tour-mode-ico">${vIcon("hardDrive", 15)}</div>
            <div class="tour-mode-info">
              <div class="tour-mode-top">
                <span class="tour-mode-name">Ollama — локально на вашем ПК</span>
                <span class="tour-mode-badge is-ok">0 ₽ · офлайн</span>
              </div>
              <div class="tour-mode-desc">Полностью бесплатно и без интернета на вашей видеокарте или процессоре.</div>
            </div>
            <span class="tour-mode-arr">${vIcon("chevronRight", 14)}</span>
          </button>

          <button type="button" class="tour-mode-btn" data-tour-mode="thirdparty">
            <div class="tour-mode-ico">${vIcon("globe", 15)}</div>
            <div class="tour-mode-info">
              <div class="tour-mode-top">
                <span class="tour-mode-name">Сторонние API — свой ключ</span>
                <span class="tour-mode-badge">Google · Groq · OpenRouter</span>
              </div>
              <div class="tour-mode-desc">Подключите свой ключ Google Gemini (есть бесплатный тариф), Groq, DeepSeek или OpenRouter.</div>
            </div>
            <span class="tour-mode-arr">${vIcon("chevronRight", 14)}</span>
          </button>
        </div>
      `;
    }

    function renderStep3() {
      return `
        <div class="tour-step-head">
          <div>
            <div class="tour-step-title">Готово! 4 главные клавиши на каждый день</div>
            <div class="tour-step-sub">Запоминать всё сразу не нужно — достаточно этих четырёх. Остальные 9 клавиш всегда доступны в <b>Настройки → Клавиши</b>.</div>
          </div>
        </div>

        <div class="tour-kbd-grid">
          <div class="tour-kbd-card">
            <kbd>F8</kbd>
            <div>
              <div class="tour-kbd-name">Чат и ПК-агент</div>
              <div class="tour-kbd-desc">Вопросы, файлы, документы, код</div>
            </div>
          </div>
          <div class="tour-kbd-card">
            <kbd>F2</kbd>
            <div>
              <div class="tour-kbd-name">Скриншот экрана</div>
              <div class="tour-kbd-desc">Выделить область и разобрать с ИИ</div>
            </div>
          </div>
          <div class="tour-kbd-card">
            <kbd>Alt+Q</kbd>
            <div>
              <div class="tour-kbd-name">Выделенный текст</div>
              <div class="tour-kbd-desc">Перевод, озвучка 0 ₽ и шаблоны</div>
            </div>
          </div>
          <div class="tour-kbd-card">
            <kbd>Alt+Shift+X</kbd>
            <div>
              <div class="tour-kbd-name">ИИ-штурман</div>
              <div class="tour-kbd-desc">Подсказки и обводка поверх игр</div>
            </div>
          </div>
        </div>

        <div class="tour-finish-links">
          <button type="button" class="tour-link-btn" id="tourOpenFeaturesBtn">${vIcon("bookOpen", 13)} Все возможности</button>
          <button type="button" class="tour-link-btn" id="tourOpenSettingsBtn">${vIcon("settings", 13)} Настройки</button>
          <button type="button" class="tour-link-btn" id="tourResetBtn">${vIcon("refreshCw", 13)} Пройти заново</button>
        </div>
      `;
    }

    async function handleTryAction(id) {
      const api = window.desktopAI || {};
      if (id === "copilot-card") {
        if (typeof api.gameCopilotTestCard === "function") await api.gameCopilotTestCard();
        tried.add(id);
        showToast("Карточка штурмана показана поверх экрана ✓");
      } else if (id === "copilot-marker") {
        if (typeof api.gameCopilotTestMarker === "function") await api.gameCopilotTestMarker();
        tried.add(id);
        showToast("Неоновая обводка показана на экране ✓");
      } else if (id === "f8-chat") {
        if (typeof api.openAgentWithPrompt === "function") {
          api.openAgentWithPrompt({
            text: "Привет! Расскажи кратко, чем ты можешь помочь на этом ПК.",
            autoSend: false
          });
        }
        tried.add(id);
        showToast("Чат F8 открыт с примером вопроса ✓");
      }
      render();
    }

    function render() {
      const stepsHtml = STEP_LABELS.map((lbl, idx) => {
        const cls = idx === currentStep ? "is-active" : (idx < currentStep ? "is-done" : "");
        return `
          <button type="button" class="tour-step-pill ${cls}" data-tour-step="${idx}">
            <span class="tour-step-num">${idx < currentStep ? vIcon("check", 11) : idx + 1}</span>
            <span>${escHtml(lbl)}</span>
          </button>
        `;
      }).join("");

      let bodyHtml = "";
      if (currentStep === 0) bodyHtml = renderStep0();
      else if (currentStep === 1) bodyHtml = renderStep1();
      else if (currentStep === 2) bodyHtml = renderStep2();
      else bodyHtml = renderStep3();

      const isFirst = currentStep === 0;
      const isLast = currentStep === TOTAL_STEPS - 1;

      rootEl.innerHTML = `
        <div class="tour-wrap">
          <div class="tour-stepper">${stepsHtml}</div>
          <div class="tour-stage">${bodyHtml}</div>
          <div class="tour-nav">
            <button type="button" class="tour-nav-btn" id="tourPrevBtn" ${isFirst ? "disabled" : ""}>
              ${vIcon("chevronLeft", 13)} Назад
            </button>
            <div class="tour-dots">
              ${STEP_LABELS.map((_, i) => `<span class="tour-dot ${i === currentStep ? "is-active" : ""}"></span>`).join("")}
            </div>
            ${isLast
              ? `<button type="button" class="tour-nav-btn is-primary" id="tourDoneBtn">${vIcon("messageSquare", 13)} Открыть чат F8</button>`
              : `<button type="button" class="tour-nav-btn is-primary" id="tourNextBtn">Далее ${vIcon("chevronRight", 13)}</button>`}
          </div>
        </div>
      `;

      rootEl.querySelectorAll("[data-tour-step]").forEach((btn) => {
        btn.addEventListener("click", () => {
          const idx = Number(btn.dataset.tourStep);
          if (Number.isFinite(idx) && idx >= 0 && idx < TOTAL_STEPS) {
            currentStep = idx;
            render();
          }
        });
      });

      rootEl.querySelectorAll("[data-tour-try]").forEach((btn) => {
        btn.addEventListener("click", () => handleTryAction(btn.dataset.tourTry));
      });

      rootEl.querySelectorAll("[data-tour-mode]").forEach((btn) => {
        btn.addEventListener("click", () => onJumpToKeys(btn.dataset.tourMode));
      });

      const prevBtn = rootEl.querySelector("#tourPrevBtn");
      if (prevBtn) prevBtn.addEventListener("click", () => { if (currentStep > 0) { currentStep -= 1; render(); } });

      const nextBtn = rootEl.querySelector("#tourNextBtn");
      if (nextBtn) nextBtn.addEventListener("click", () => { if (currentStep < TOTAL_STEPS - 1) { currentStep += 1; render(); } });

      const doneBtn = rootEl.querySelector("#tourDoneBtn");
      if (doneBtn) doneBtn.addEventListener("click", () => onFinish());

      const featBtn = rootEl.querySelector("#tourOpenFeaturesBtn");
      if (featBtn) featBtn.addEventListener("click", () => onOpenFeatures());

      const setBtn = rootEl.querySelector("#tourOpenSettingsBtn");
      if (setBtn) setBtn.addEventListener("click", () => onOpenSettings());

      const resetBtn = rootEl.querySelector("#tourResetBtn");
      if (resetBtn) {
        resetBtn.addEventListener("click", () => {
          tried.clear();
          currentStep = 0;
          render();
        });
      }
    }

    render();

    return {
      goToStep(idx) {
        const n = Math.max(0, Math.min(TOTAL_STEPS - 1, Number(idx) || 0));
        currentStep = n;
        render();
      },
      setConnectionStatus(next) {
        connState = {
          connected: Boolean(next && next.connected),
          label: String((next && next.label) || "")
        };
        if (currentStep === 2) render();
      },
      reset() {
        tried.clear();
        currentStep = 0;
        render();
      }
    };
  }

  window.VektorOnboardingTour = { mount };
})();
