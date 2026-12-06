(() => {
  function applyTheme(t) {
    const valid = ["aurora", "sharp", "windows", "emerald", "crimson", "oled"].includes(t) ? t : "aurora";
    document.documentElement.setAttribute("data-theme", valid);
  }
  if (window.desktopAI && window.desktopAI.getConfig) {
    window.desktopAI.getConfig().then((cfg) => {
      if (cfg && cfg.theme) applyTheme(cfg.theme);
    }).catch(() => {});
  }
  if (window.desktopAI && window.desktopAI.onConfigUpdated) {
    window.desktopAI.onConfigUpdated((d) => {
      if (d && d.theme) applyTheme(d.theme);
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
