(() => {
  const VALID_THEMES = ["aurora", "windows", "emerald", "crimson", "oled", "cyber", "paper", "frosted"];
  function applyTheme(t, sq) {
    let raw = t;
    let square = sq;
    if (raw === "sharp") {
      raw = "aurora";
      square = true;
    }
    if (typeof raw === "string") {
      const valid = VALID_THEMES.includes(raw) ? raw : "aurora";
      document.documentElement.setAttribute("data-theme", valid);
    }
    if (typeof square === "boolean") {
      if (square) document.documentElement.setAttribute("data-corners", "square");
      else document.documentElement.removeAttribute("data-corners");
    }
  }
  window.__applyVektorTheme = applyTheme;
  if (window.desktopAI && window.desktopAI.getConfig) {
    window.desktopAI.getConfig().then((cfg) => {
      if (cfg) applyTheme(cfg.theme || "aurora", Boolean(cfg.squareFrames || cfg.theme === "sharp"));
    }).catch(() => {});
  }
  if (window.desktopAI && window.desktopAI.onConfigUpdated) {
    window.desktopAI.onConfigUpdated((d) => {
      if (!d) return;
      const hasT = typeof d.theme === "string";
      const hasS = typeof d.squareFrames === "boolean";
      if (hasT || hasS) {
        applyTheme(hasT ? d.theme : undefined, hasS ? d.squareFrames : (d.theme === "sharp" ? true : undefined));
      }
    });
  }

  // Единая логика кнопки «Закрепить поверх окон» (#pinBtn)
  const pinBtn = document.getElementById("pinBtn");
  if (pinBtn && window.desktopAI && window.desktopAI.togglePinCurrentWindow) {
    const syncPinUi = (pinned) => {
      pinBtn.classList.toggle("is-pinned", Boolean(pinned));
      pinBtn.title = pinned ? "Закреплено поверх окон (нажмите, чтобы открепить)" : "Закрепить поверх всех окон";
    };
    if (window.desktopAI.getPinCurrentWindow) {
      window.desktopAI.getPinCurrentWindow().then(syncPinUi).catch(() => {});
    }
    pinBtn.addEventListener("click", async () => {
      try {
        const pinned = await window.desktopAI.togglePinCurrentWindow();
        syncPinUi(pinned);
      } catch (_) {}
    });
  }
})();
