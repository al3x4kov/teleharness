/* Teleharness public one-pager interactions */
(function () {
  "use strict";

  var html = document.documentElement;
  var lang = (html.lang || "en").toLowerCase().startsWith("ru") ? "ru" : "en";
  var reduced = window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches;

  /* ------------------------------------------------------------------------
     1. Theme toggle (synced with /docs/ via th_site_theme)
     ------------------------------------------------------------------------ */
  var themeBtn = document.querySelector("[data-theme-toggle]");
  try {
    var savedTheme = localStorage.getItem("th_site_theme");
    if (savedTheme === "dark") html.setAttribute("data-theme", "dark");
  } catch (e) {}

  function syncThemeLabel() {
    if (!themeBtn) return;
    var isDark = html.getAttribute("data-theme") === "dark";
    themeBtn.textContent = isDark
      ? (lang === "ru" ? "Светлая" : "Light")
      : (lang === "ru" ? "Тёмная" : "Dark");
    themeBtn.setAttribute("aria-pressed", String(isDark));
  }
  syncThemeLabel();

  if (themeBtn) {
    themeBtn.addEventListener("click", function () {
      var next = html.getAttribute("data-theme") === "dark" ? "light" : "dark";
      if (next === "dark") html.setAttribute("data-theme", "dark");
      else html.removeAttribute("data-theme");
      try { localStorage.setItem("th_site_theme", next); } catch (e) {}
      syncThemeLabel();
    });
  }

  /* ------------------------------------------------------------------------
     2. Scroll reveals (progressive enhancement; never leaves elements hidden)
     ------------------------------------------------------------------------ */
  var revealEls = Array.prototype.slice.call(document.querySelectorAll("[data-reveal]"));
  if (!reduced && revealEls.length) {
    function sweepVisible() {
      var vh = window.innerHeight || 900;
      var nearEnd = (window.scrollY + vh) >= (document.documentElement.scrollHeight - 240);
      revealEls.forEach(function (el) {
        if (el.classList.contains("is-in")) return;
        var rect = el.getBoundingClientRect();
        if (nearEnd || rect.top <= vh + 140) {
          el.classList.add("is-in");
        }
      });
    }

    if ("IntersectionObserver" in window) {
      var io = new IntersectionObserver(function (entries) {
        entries.forEach(function (entry) {
          if (entry.isIntersecting) {
            entry.target.classList.add("is-in");
            io.unobserve(entry.target);
          }
        });
      }, { threshold: 0, rootMargin: "140px 0px 140px 0px" });

      revealEls.forEach(function (el) { io.observe(el); });
      window.addEventListener("scroll", sweepVisible, { passive: true });
      sweepVisible();
    } else {
      revealEls.forEach(function (el) { el.classList.add("is-in"); });
    }
  } else {
    revealEls.forEach(function (el) { el.classList.add("is-in"); });
  }

  /* ------------------------------------------------------------------------
     3. One-click clipboard copy for CLI commands
     ------------------------------------------------------------------------ */
  function copyText(text, btn) {
    var copiedLabel = lang === "ru" ? "Скопировано" : "Copied";
    var original = btn.getAttribute("data-label") || btn.textContent;
    btn.setAttribute("data-label", original);

    function finish() {
      btn.textContent = copiedLabel;
      window.setTimeout(function () {
        btn.textContent = original;
      }, 1500);
    }

    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(text).then(finish, fallback);
    } else {
      fallback();
    }

    function fallback() {
      var ta = document.createElement("textarea");
      ta.value = text;
      ta.setAttribute("readonly", "");
      ta.style.position = "fixed";
      ta.style.opacity = "0";
      document.body.appendChild(ta);
      ta.select();
      try { document.execCommand("copy"); } catch (e) {}
      document.body.removeChild(ta);
      finish();
    }
  }

  document.querySelectorAll("[data-copy]").forEach(function (btn) {
    btn.addEventListener("click", function () {
      var text = btn.getAttribute("data-copy");
      if (text) copyText(text, btn);
    });
  });

  /* ------------------------------------------------------------------------
     4. Interactive Screen Explorer (strictly allowlisted static asset paths)
     ------------------------------------------------------------------------ */
  var inspTabs = Array.prototype.slice.call(document.querySelectorAll("[data-insp-tab]"));
  var inspImg = document.querySelector("[data-insp-img]");
  var inspTitle = document.querySelector("[data-insp-title]");
  var inspDesc = document.querySelector("[data-insp-desc]");
  var inspDocLink = document.querySelector("[data-insp-doc]");

  var ALLOWED_INSP_SRCS = [
    "assets/desktop-light-board.png",
    "assets/desktop-light-review.png",
    "assets/desktop-light-worktrees.png",
    "assets/desktop-light-relay.png",
    "assets/desktop-light-terminal.png",
    "assets/desktop-light-telegram.png",
    "assets/desktop-light-security.png",
    "../assets/ru/desktop-light-board.png",
    "../assets/ru/desktop-light-review.png",
    "../assets/ru/desktop-light-worktrees.png",
    "../assets/ru/desktop-light-relay.png",
    "../assets/ru/desktop-light-terminal.png",
    "../assets/ru/desktop-light-telegram.png",
    "../assets/ru/desktop-light-security.png"
  ];

  function resolveInspectorSrc(raw) {
    if (typeof raw !== "string") return "";
    var idx = ALLOWED_INSP_SRCS.indexOf(raw);
    return idx >= 0 ? ALLOWED_INSP_SRCS[idx] : "";
  }

  var ALLOWED_GUIDE_SLUGS = [
    "attention-board",
    "diff-review-and-verify",
    "git-and-worktrees",
    "cross-cli-relay",
    "web-terminal",
    "telegram-and-notifications",
    "security-and-firewall"
  ];

  function resolveGuideHref(slug) {
    if (typeof slug !== "string") return "";
    var idx = ALLOWED_GUIDE_SLUGS.indexOf(slug);
    return idx >= 0 ? ("docs/" + ALLOWED_GUIDE_SLUGS[idx] + "/") : "";
  }

  function selectInspector(index) {
    var tab = inspTabs[index];
    if (!tab || !inspImg) return;
    inspTabs.forEach(function (t, i) {
      t.setAttribute("aria-selected", String(i === index));
      t.setAttribute("tabindex", i === index ? "0" : "-1");
    });

    var nextSrc = resolveInspectorSrc(tab.getAttribute("data-src"));
    var nextAlt = tab.getAttribute("data-alt") || "";
    var nextTitle = tab.getAttribute("data-title") || "";
    var nextDesc = tab.getAttribute("data-desc") || "";
    var nextDoc = resolveGuideHref(tab.getAttribute("data-doc"));

    inspImg.classList.add("is-switching");
    window.setTimeout(function () {
      if (nextSrc) inspImg.src = nextSrc;
      inspImg.alt = nextAlt;
      if (inspTitle) inspTitle.textContent = nextTitle;
      if (inspDesc) inspDesc.textContent = nextDesc;
      if (inspDocLink && nextDoc) inspDocLink.setAttribute("href", nextDoc);
      inspImg.classList.remove("is-switching");
    }, reduced ? 0 : 110);
  }

  inspTabs.forEach(function (tab, i) {
    tab.addEventListener("click", function () { selectInspector(i); });
    tab.addEventListener("keydown", function (ev) {
      if (ev.key === "ArrowRight") {
        ev.preventDefault();
        var next = (i + 1) % inspTabs.length;
        selectInspector(next);
        inspTabs[next].focus();
      } else if (ev.key === "ArrowLeft") {
        ev.preventDefault();
        var prev = (i - 1 + inspTabs.length) % inspTabs.length;
        selectInspector(prev);
        inspTabs[prev].focus();
      }
    });
  });
})();
