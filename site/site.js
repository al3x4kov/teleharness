/* Teleharness public landing interactions */
(function () {
  "use strict";

  var html = document.documentElement;
  var lang = (html.lang || "en").toLowerCase().startsWith("ru") ? "ru" : "en";
  var reduced = window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches;

  /* ------------------------------------------------------------------------
     1. Theme toggle (dealt light palette by default; optional dark room)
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
     2. Masked headline & scroll reveals (never hides content if reduced motion)
     ------------------------------------------------------------------------ */
  if (!reduced) {
    requestAnimationFrame(function () {
      requestAnimationFrame(function () {
        html.classList.add("is-ready");
      });
    });

    var revealEls = Array.prototype.slice.call(document.querySelectorAll("[data-reveal]"));
    function sweepVisible() {
      var vh = window.innerHeight || 900;
      var nearEnd = (window.scrollY + vh) >= (document.documentElement.scrollHeight - 260);
      revealEls.forEach(function (el) {
        if (el.classList.contains("is-in")) return;
        var rect = el.getBoundingClientRect();
        if (nearEnd || rect.top <= vh + 160) {
          el.classList.add("is-in");
        }
      });
    }

    if ("IntersectionObserver" in window && revealEls.length) {
      var io = new IntersectionObserver(function (entries) {
        entries.forEach(function (entry) {
          if (entry.isIntersecting) {
            entry.target.classList.add("is-in");
            io.unobserve(entry.target);
          }
        });
      }, { threshold: 0, rootMargin: "160px 0px 160px 0px" });

      revealEls.forEach(function (el) { io.observe(el); });
      window.addEventListener("scroll", sweepVisible, { passive: true });
      sweepVisible();
    } else {
      revealEls.forEach(function (el) { el.classList.add("is-in"); });
    }
  } else {
    html.classList.add("is-ready");
    document.querySelectorAll("[data-reveal]").forEach(function (el) {
      el.classList.add("is-in");
    });
  }

  /* ------------------------------------------------------------------------
     3. Clipboard copy helper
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
     4. Hero live product controls (Engine switcher, Firewall, Auto-Relay)
     ------------------------------------------------------------------------ */
  var engineBtns = document.querySelectorAll("[data-engine-btn]");
  var telemetryEngine = document.querySelector("[data-telemetry-engine]");
  var telemetryRoute = document.querySelector("[data-telemetry-route]");
  var telemetryDot = document.querySelector("[data-telemetry-dot]");
  var engineReadout = document.querySelector("[data-engine-readout]");

  var ENGINES = {
    claude: {
      dot: "is-coral",
      en: { label: "Claude Code · Max subscription", route: "Worktree feat/auth-refresh · 42% context · $0 API" },
      ru: { label: "Claude Code · подписка Max", route: "Worktree feat/auth-refresh · 42% контекста · $0 API" }
    },
    codex: {
      dot: "is-green",
      en: { label: "OpenAI Codex · ChatGPT Plus/Pro", route: "Cross-model Verify Gate · 14/14 checks PASS" },
      ru: { label: "OpenAI Codex · ChatGPT Plus/Pro", route: "Кросс-модельная проверка · 14/14 проверок PASS" }
    },
    gemini: {
      dot: "is-blue",
      en: { label: "Gemini ACP · Google account", route: "ACP streaming active · 1M context window ready" },
      ru: { label: "Gemini ACP · аккаунт Google", route: "Поток ACP активен · окно 1M контекста готово" }
    },
    opencode: {
      dot: "is-amber",
      en: { label: "OpenCode 2.2.6 · Local / BYOK", route: "Server healthy · 75+ providers & Ollama local" },
      ru: { label: "OpenCode 2.2.6 · Локально / BYOK", route: "Сервер активен · 75+ провайдеров и Ollama" }
    }
  };

  engineBtns.forEach(function (btn) {
    btn.addEventListener("click", function () {
      var key = btn.getAttribute("data-engine-btn");
      var info = ENGINES[key];
      if (!info) return;
      engineBtns.forEach(function (b) {
        b.setAttribute("aria-pressed", String(b === btn));
      });
      var copy = info[lang];
      if (telemetryEngine) telemetryEngine.textContent = copy.label;
      if (telemetryRoute) telemetryRoute.textContent = copy.route;
      if (engineReadout) engineReadout.textContent = btn.textContent.trim();
      if (telemetryDot) {
        telemetryDot.className = "ui-dot " + info.dot;
      }
    });
  });

  var fwBtn = document.querySelector("[data-fw-toggle]");
  var fwReadout = document.querySelector("[data-fw-readout]");
  var fwLabel = document.querySelector("[data-fw-label]");
  var telemetryFw = document.querySelector("[data-telemetry-fw]");
  var fwEnforce = true;

  if (fwBtn) {
    fwBtn.addEventListener("click", function () {
      fwEnforce = !fwEnforce;
      fwBtn.setAttribute("aria-pressed", String(fwEnforce));
      if (fwReadout) fwReadout.textContent = fwEnforce ? (lang === "ru" ? "Блок" : "Enforce") : (lang === "ru" ? "Аудит" : "Audit");
      if (fwLabel) {
        fwLabel.textContent = fwEnforce
          ? (lang === "ru" ? "16 правил + Taint включены" : "16 rules + Taint enforced")
          : (lang === "ru" ? "Режим журнала (только запись)" : "Audit log mode (non-blocking)");
      }
      if (telemetryFw) {
        telemetryFw.textContent = fwEnforce
          ? (lang === "ru" ? "Файрвол 16/16 · Taint ON" : "Firewall 16/16 · Taint ON")
          : (lang === "ru" ? "Файрвол · только аудит" : "Firewall · Audit only");
      }
    });
  }

  var relayBtn = document.querySelector("[data-relay-trigger]");
  var relayReadout = document.querySelector("[data-relay-readout]");
  var relayLabel = document.querySelector("[data-relay-label]");
  var relayStep = 0;

  if (relayBtn) {
    relayBtn.addEventListener("click", function () {
      relayStep = (relayStep + 1) % 3;
      var states = lang === "ru"
        ? [
            { tag: "Готов", text: "Claude → Codex проверка" },
            { tag: "Передача", text: "Контекст 85% → Codex" },
            { tag: "PASS", text: "Codex подтвердил дифф" }
          ]
        : [
            { tag: "Ready", text: "Claude to Codex verify" },
            { tag: "Relaying", text: "85% context to Codex" },
            { tag: "PASS", text: "Codex verified diff" }
          ];
      var st = states[relayStep];
      if (relayReadout) relayReadout.textContent = st.tag;
      if (relayLabel) relayLabel.textContent = st.text;
    });
  }

  /* ------------------------------------------------------------------------
     5. Showcase: One row, three states (live Approve / Relay / Reset)
     ------------------------------------------------------------------------ */
  var liveRow = document.querySelector("[data-live-row]");
  if (liveRow) {
    var liveStatus = liveRow.querySelector("[data-live-status]");
    var liveMeta = liveRow.querySelector("[data-live-meta]");
    var liveDot = liveRow.querySelector("[data-live-dot]");
    var approveBtn = liveRow.querySelector("[data-live-approve]");
    var relayRowBtn = liveRow.querySelector("[data-live-relay]");
    var resetBtn = liveRow.querySelector("[data-live-reset]");
    var stateLabel = document.querySelector("[data-live-state-label]");

    var initialMeta = liveMeta ? liveMeta.textContent : "";
    var initialStatus = liveStatus ? liveStatus.textContent : "";
    var initialStateLabel = stateLabel ? stateLabel.textContent : "";

    function setVerified(mode) {
      liveRow.classList.remove("is-interactive");
      liveRow.classList.add("is-verified");
      if (liveDot) liveDot.className = "ui-dot";
      if (liveStatus) {
        liveStatus.textContent = mode === "relay"
          ? (lang === "ru" ? "Передано Codex · PASS" : "Relayed to Codex · PASS")
          : (lang === "ru" ? "Одобрено и проверено" : "Approved & Verified");
      }
      if (liveMeta) {
        liveMeta.textContent = mode === "relay"
          ? (lang === "ru"
            ? "Codex проверил 3 файла, 14/14 тестов пройдено, worktree чист · $0 API"
            : "Codex verified 3 files, 14/14 tests passed, worktree clean · $0 API")
          : (lang === "ru"
            ? "Firewall 16/16 чист · git push выполнен · уведомление отправлено в PWA"
            : "Firewall 16/16 clean · git push completed · PWA push sent");
      }
      if (stateLabel) stateLabel.textContent = lang === "ru" ? "Выполнено" : "Done";
      if (approveBtn) approveBtn.hidden = true;
      if (relayRowBtn) relayRowBtn.hidden = true;
      if (resetBtn) resetBtn.hidden = false;
    }

    function resetRow() {
      liveRow.classList.add("is-interactive");
      liveRow.classList.remove("is-verified");
      if (liveDot) liveDot.className = "ui-dot is-amber";
      if (liveStatus) liveStatus.textContent = initialStatus;
      if (liveMeta) liveMeta.textContent = initialMeta;
      if (stateLabel) stateLabel.textContent = initialStateLabel;
      if (approveBtn) approveBtn.hidden = false;
      if (relayRowBtn) relayRowBtn.hidden = false;
      if (resetBtn) resetBtn.hidden = true;
    }

    if (approveBtn) approveBtn.addEventListener("click", function () { setVerified("approve"); });
    if (relayRowBtn) relayRowBtn.addEventListener("click", function () { setVerified("relay"); });
    if (resetBtn) resetBtn.addEventListener("click", resetRow);
  }

  /* ------------------------------------------------------------------------
     6. Subsystem Inspector (interactive screen switcher)
     ------------------------------------------------------------------------ */
  var inspTabs = document.querySelectorAll("[data-insp-tab]");
  var inspThumbs = document.querySelectorAll("[data-insp-thumb]");
  var inspImg = document.querySelector("[data-insp-img]");
  var inspTitle = document.querySelector("[data-insp-title]");
  var inspDesc = document.querySelector("[data-insp-desc]");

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

  function selectInspector(index) {
    var tab = inspTabs[index];
    if (!tab || !inspImg) return;
    inspTabs.forEach(function (t, i) {
      t.setAttribute("aria-selected", String(i === index));
    });
    var nextSrc = resolveInspectorSrc(tab.getAttribute("data-src"));
    var nextAlt = tab.getAttribute("data-alt") || "";
    var nextTitle = tab.getAttribute("data-title") || "";
    var nextDesc = tab.getAttribute("data-desc") || "";

    inspImg.classList.add("is-switching");
    window.setTimeout(function () {
      if (nextSrc) inspImg.src = nextSrc;
      inspImg.alt = nextAlt;
      if (inspTitle) inspTitle.textContent = nextTitle;
      if (inspDesc) inspDesc.textContent = nextDesc;
      inspImg.classList.remove("is-switching");
    }, reduced ? 0 : 110);
  }

  inspTabs.forEach(function (tab, i) {
    tab.addEventListener("click", function () { selectInspector(i); });
  });

  inspThumbs.forEach(function (thumb) {
    thumb.addEventListener("click", function () {
      var idx = parseInt(thumb.getAttribute("data-insp-thumb"), 10);
      if (!isNaN(idx)) selectInspector(idx);
    });
  });

  /* ------------------------------------------------------------------------
     7. FAQ: Question index + sticky answer pane (desktop) / accordion (mobile)
     ------------------------------------------------------------------------ */
  var faqItems = document.querySelectorAll("[data-faq-item]");
  var faqAnswerEl = document.querySelector("[data-faq-answer]");
  var activeFaq = 0;

  function selectFaq(idx, toggleMobile) {
    var item = faqItems[idx];
    if (!item) return;
    var isSame = idx === activeFaq;
    activeFaq = idx;

    faqItems.forEach(function (el, i) {
      var btn = el.querySelector("[data-faq-btn]");
      var open = i === idx && !(toggleMobile && isSame && el.classList.contains("is-open"));
      el.classList.toggle("is-open", open);
      if (btn) btn.setAttribute("aria-expanded", String(open));
    });

    if (faqAnswerEl) {
      var textEl = item.querySelector(".faq-mobile-answer");
      if (!textEl) return;
      if (reduced) {
        faqAnswerEl.textContent = textEl.textContent;
      } else {
        faqAnswerEl.classList.add("is-fading");
        window.setTimeout(function () {
          faqAnswerEl.textContent = textEl.textContent;
          faqAnswerEl.classList.remove("is-fading");
        }, 120);
      }
    }
  }

  faqItems.forEach(function (item, idx) {
    var btn = item.querySelector("[data-faq-btn]");
    if (!btn) return;
    btn.addEventListener("click", function () {
      var isMobile = window.matchMedia && window.matchMedia("(max-width: 980px)").matches;
      selectFaq(idx, isMobile);
    });
    btn.addEventListener("mouseenter", function () {
      if (window.matchMedia && window.matchMedia("(min-width: 981px)").matches) {
        selectFaq(idx, false);
      }
    });
    btn.addEventListener("focus", function () {
      if (window.matchMedia && window.matchMedia("(min-width: 981px)").matches) {
        selectFaq(idx, false);
      }
    });
  });

  /* ------------------------------------------------------------------------
     8. Closing CTA: Live "Start a session" dialog
     ------------------------------------------------------------------------ */
  var ctaDialog = document.querySelector("[data-cta-dialog]");
  if (ctaDialog) {
    var pathInput = ctaDialog.querySelector("[data-cta-path]");
    var modeBtns = ctaDialog.querySelectorAll("[data-cta-mode]");
    var cmdCode = ctaDialog.querySelector("[data-cta-cmd]");
    var submitLink = ctaDialog.querySelector("[data-cta-submit]");
    var demoHref = submitLink ? submitLink.getAttribute("href") : "demo/?lang=en";
    var ctaMode = "demo";

    function updateDialog() {
      var dir = (pathInput && pathInput.value.trim()) || "~/projects/my-app";
      if (ctaMode === "demo") {
        if (cmdCode) cmdCode.textContent = "npx teleharness --demo";
        if (submitLink) {
          submitLink.setAttribute("href", demoHref);
          submitLink.textContent = lang === "ru" ? "Открыть живое демо в браузере" : "Open Live Demo in browser";
          submitLink.removeAttribute("data-copy-mode");
        }
      } else if (ctaMode === "npm") {
        var npmCmd = "npx teleharness --dir " + dir;
        if (cmdCode) cmdCode.textContent = npmCmd;
        if (submitLink) {
          submitLink.setAttribute("href", "#install");
          submitLink.textContent = lang === "ru" ? "Скопировать команду npx" : "Copy npx command";
          submitLink.setAttribute("data-copy-mode", npmCmd);
        }
      } else {
        var dockerCmd = "docker run --rm -p 4180:4180 al3x4kov/teleharness";
        if (cmdCode) cmdCode.textContent = dockerCmd;
        if (submitLink) {
          submitLink.setAttribute("href", "#install");
          submitLink.textContent = lang === "ru" ? "Скопировать команду Docker" : "Copy Docker command";
          submitLink.setAttribute("data-copy-mode", dockerCmd);
        }
      }
    }

    modeBtns.forEach(function (btn) {
      btn.addEventListener("click", function () {
        ctaMode = btn.getAttribute("data-cta-mode") || "demo";
        modeBtns.forEach(function (b) {
          b.setAttribute("aria-pressed", String(b === btn));
        });
        updateDialog();
      });
    });

    if (pathInput) {
      pathInput.addEventListener("input", updateDialog);
    }

    if (submitLink) {
      submitLink.addEventListener("click", function (ev) {
        var cmd = submitLink.getAttribute("data-copy-mode");
        if (cmd) {
          ev.preventDefault();
          copyText(cmd, submitLink);
        }
      });
    }

    updateDialog();
  }
})();
