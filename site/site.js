(() => {
  const root = document.documentElement;
  const saved = (() => {
    try {
      return localStorage.getItem("teleharness.site.theme");
    } catch {
      return null;
    }
  })();

  if (saved === "light" || saved === "dark") {
    root.setAttribute("data-theme", saved);
  }

  const themeBtn = document.querySelector("[data-theme-toggle]");
  const isDark = () => {
    const explicit = root.getAttribute("data-theme");
    if (explicit) return explicit === "dark";
    return window.matchMedia && window.matchMedia("(prefers-color-scheme: dark)").matches;
  };

  const syncThemeBtn = () => {
    if (!themeBtn) return;
    const dark = isDark();
    themeBtn.textContent = dark ? themeBtn.dataset.lightLabel : themeBtn.dataset.darkLabel;
    themeBtn.setAttribute("aria-pressed", String(dark));
  };

  if (themeBtn) {
    syncThemeBtn();
    themeBtn.addEventListener("click", () => {
      const next = isDark() ? "light" : "dark";
      root.setAttribute("data-theme", next);
      try {
        localStorage.setItem("teleharness.site.theme", next);
      } catch {}
      syncThemeBtn();
    });
  }

  document.querySelectorAll("[data-copy]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const text = btn.getAttribute("data-copy") || "";
      const orig = btn.textContent;
      const done = btn.getAttribute("data-copied-label") || "Copied";
      try {
        await navigator.clipboard.writeText(text);
        btn.textContent = done;
        btn.setAttribute("data-copied", "1");
        setTimeout(() => {
          btn.textContent = orig;
          btn.removeAttribute("data-copied");
        }, 1600);
      } catch {
        const range = document.createRange();
        const prev = btn.previousElementSibling;
        if (prev) {
          range.selectNodeContents(prev);
          const sel = window.getSelection();
          sel?.removeAllRanges();
          sel?.addRange(range);
        }
      }
    });
  });
})();
