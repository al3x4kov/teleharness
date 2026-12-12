/* Interactive client-side behavior for Teleharness User Guide (/docs/, /ru/docs/) */
(function () {
  const root = document.documentElement;
  const body = document.body;

  // 1. Theme toggle synced with main landing site (th_site_theme)
  const themeBtn = document.querySelector("[data-theme-toggle]");
  function syncThemeBtn() {
    if (!themeBtn) return;
    const isDark = root.getAttribute("data-theme") === "dark";
    themeBtn.setAttribute("aria-pressed", String(isDark));
    themeBtn.textContent = isDark ? (body.dataset.lightLabel || "Light") : (body.dataset.darkLabel || "Dark");
  }
  syncThemeBtn();
  if (themeBtn) {
    themeBtn.addEventListener("click", () => {
      const nextDark = root.getAttribute("data-theme") !== "dark";
      if (nextDark) root.setAttribute("data-theme", "dark");
      else root.removeAttribute("data-theme");
      try {
        localStorage.setItem("th_site_theme", nextDark ? "dark" : "light");
      } catch (e) {}
      syncThemeBtn();
    });
  }

  // 2. Mobile drawer
  const sidebar = document.getElementById("docs-sidebar");
  const openBtn = document.querySelector("[data-docs-drawer-open]");
  const closeBtn = document.querySelector("[data-docs-drawer-close]");
  const scrim = document.querySelector("[data-docs-scrim]");

  function setDrawer(open) {
    if (!sidebar) return;
    sidebar.classList.toggle("is-open", open);
    if (scrim) scrim.hidden = !open;
    if (openBtn) openBtn.setAttribute("aria-expanded", String(open));
    if (open && closeBtn) closeBtn.focus();
  }
  if (openBtn) openBtn.addEventListener("click", () => setDrawer(true));
  if (closeBtn) closeBtn.addEventListener("click", () => setDrawer(false));
  if (scrim) scrim.addEventListener("click", () => setDrawer(false));
  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape") setDrawer(false);
  });

  // 3. Copy code buttons
  const copyLabel = body.dataset.copyLabel || "Copy";
  const copiedLabel = body.dataset.copiedLabel || "Copied";
  for (const btn of document.querySelectorAll("[data-copy-code]")) {
    btn.addEventListener("click", async () => {
      const code = btn.closest(".code-block")?.querySelector("pre code")?.textContent || "";
      try {
        await navigator.clipboard.writeText(code);
        btn.textContent = copiedLabel;
        setTimeout(() => {
          btn.textContent = copyLabel;
        }, 1400);
      } catch (e) {}
    });
  }

  // 4. Instant client-side search backed by index.json
  const input = document.querySelector("[data-docs-search]");
  const resultsEl = document.querySelector("[data-docs-search-results]");
  const indexUrl = body.dataset.docsIndex;
  const docsBase = body.dataset.docsBase || "./";
  const emptyMsg = body.dataset.searchEmpty || "No matching guide pages.";
  let indexPromise = null;

  function loadIndex() {
    if (!indexPromise && indexUrl) {
      indexPromise = fetch(indexUrl)
        .then((r) => (r.ok ? r.json() : null))
        .catch(() => null);
    }
    return indexPromise;
  }

  function normSearch(str) {
    return String(str || "")
      .toLowerCase()
      .replace(/ё/g, "е");
  }

  function isWordChar(ch) {
    return /[\p{L}\p{N}_]/u.test(ch);
  }

  function matchField(haystack, term, fullWeight) {
    if (!haystack || !term) return 0;
    let idx = haystack.indexOf(term);
    if (idx !== -1) {
      let best = 0;
      while (idx !== -1) {
        const prev = idx === 0 ? "" : haystack[idx - 1];
        const next = idx + term.length >= haystack.length ? "" : haystack[idx + term.length];
        const startOk = !prev || !isWordChar(prev);
        const endOk = !next || !isWordChar(next);
        if (startOk && endOk) return fullWeight * 1.25;
        if (startOk) best = Math.max(best, fullWeight);
        else best = Math.max(best, Math.min(1, fullWeight * 0.15));
        idx = haystack.indexOf(term, idx + 1);
      }
      return best;
    }
    if (term.length >= 6) {
      for (const trim of [1, 2]) {
        const stem = term.slice(0, -trim);
        if (stem.length < 4) break;
        let sIdx = haystack.indexOf(stem);
        while (sIdx !== -1) {
          const prev = sIdx === 0 ? "" : haystack[sIdx - 1];
          if (!prev || !isWordChar(prev)) return fullWeight * 0.5;
          sIdx = haystack.indexOf(stem, sIdx + 1);
        }
      }
    }
    return 0;
  }

  function scorePage(page, terms) {
    const title = normSearch(page.title);
    const nav = normSearch(page.nav);
    const summary = normSearch(page.summary);
    const keywords = normSearch((page.keywords || []).join(" "));
    const headings = normSearch((page.headings || []).map((h) => h.text).join(" "));
    const bodyText = normSearch(page.searchText || page.excerpt);
    let score = 0;
    for (const term of terms) {
      const hit =
        matchField(title, term, 12) +
        matchField(nav, term, 10) +
        matchField(keywords, term, 8) +
        matchField(headings, term, 6) +
        matchField(summary, term, 5) +
        matchField(bodyText, term, 3);
      if (hit === 0) return 0;
      score += hit;
    }
    return score;
  }

  function renderResults(items) {
    if (!resultsEl) return;
    resultsEl.textContent = "";
    if (items.length === 0) {
      const div = document.createElement("div");
      div.className = "docs-search-empty";
      div.textContent = emptyMsg;
      resultsEl.appendChild(div);
      resultsEl.hidden = false;
      return;
    }
    for (const item of items.slice(0, 7)) {
      const a = document.createElement("a");
      a.className = "docs-search-item";
      a.href = `${docsBase}${encodeURIComponent(item.slug)}/`;
      const strong = document.createElement("strong");
      strong.textContent = item.title;
      const span = document.createElement("span");
      span.textContent = item.summary;
      a.appendChild(strong);
      a.appendChild(span);
      resultsEl.appendChild(a);
    }
    resultsEl.hidden = false;
  }

  if (input && resultsEl) {
    input.addEventListener("focus", () => {
      loadIndex();
    });
    input.addEventListener("input", async () => {
      const q = normSearch(input.value).trim();
      if (!q) {
        resultsEl.hidden = true;
        resultsEl.textContent = "";
        return;
      }
      const data = await loadIndex();
      if (!data || !Array.isArray(data.pages)) return;
      const terms = q.split(/\s+/).filter(Boolean);
      const matches = data.pages
        .map((p) => ({ page: p, score: scorePage(p, terms) }))
        .filter((x) => x.score > 0)
        .sort((a, b) => b.score - a.score)
        .map((x) => x.page);
      renderResults(matches);
    });
    document.addEventListener("keydown", (e) => {
      if (e.key === "/" && !e.ctrlKey && !e.metaKey && !e.altKey) {
        const tag = document.activeElement?.tagName;
        if (tag !== "INPUT" && tag !== "TEXTAREA") {
          e.preventDefault();
          input.focus();
        }
      }
    });
  }
})();
