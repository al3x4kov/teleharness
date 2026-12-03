// Markdown: marked -> DOMPurify -> lazy highlight.js (subset).
// Two renderer pipelines: MD_FULL highlights code on the completed pass once
// hljs-loader.js has resolved; MD_FAST escapes only while streaming or before
// hljs loads. Updates are coalesced to one render per animation frame while streaming.
import { useEffect, useMemo, useRef, useState } from "preact/hooks";
import { Marked } from "marked";
import DOMPurify from "dompurify";
import { SANITIZE_CONFIG } from "../../lib/sanitize-config.js";
import { copyText } from "../../lib/clipboard.js";
import { lang, t } from "../../lib/i18n.js";

let hljsReady = null;
let hljsPromise = null;

export function isHljsLoaded() {
  return Boolean(hljsReady);
}

function loadHljs() {
  if (hljsReady) return Promise.resolve(hljsReady);
  if (!hljsPromise) {
    hljsPromise = import("../../lib/hljs-loader.js")
      .then((m) => {
        hljsReady = m?.default ?? null;
        return hljsReady;
      })
      .catch(() => {
        hljsPromise = null;
        return null;
      });
  }
  return hljsPromise;
}

const ESC = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ESC[c]);

function makeParser(highlight) {
  return new Marked({
    gfm: true,
    breaks: true,
    renderer: {
      code({ text, lang }) {
        const base = String(lang ?? "").trim().split(/\s+/)[0].toLowerCase();
        const hl = highlight ? hljsReady : null;
        const language = hl && hl.getLanguage(base) ? base : "";
        const body =
          hl && language
            ? hl.highlight(text ?? "", { language, ignoreIllegals: true }).value
            : esc(text);
        const label = esc(base || "code");
        // Visible label + icon, 32px tall with a 44px hit zone (R-17). The
        // copy button is injected AFTER DOMPurify.sanitize() so untrusted
        // markdown HTML can never emit <button> or data-* attributes.
        return (
          `<div class="md-code"><div class="md-code-head"><span>${label}</span></div>` +
          `<pre><code class="hljs">${body}</code></pre></div>`
        );
      },
      checkbox({ checked }) {
        return `<span class="md-chk${checked ? " is-checked" : ""}" role="img" aria-label="${esc(checked ? t("markdown.checkDone") : t("markdown.checkTodo"))}">${checked ? "☑" : "☐"}</span> `;
      },
      link({ href, title, tokens }) {
        const t = title ? ` title="${esc(title)}"` : "";
        return `<a href="${esc(href)}"${t} target="_blank" rel="noopener noreferrer">${this.parser.parseInline(tokens)}</a>`;
      },
    },
  });
}

const MD_FULL = makeParser(true);
const MD_FAST = makeParser(false);

const CODE_HEAD_RE = /(<div class="md-code"><div class="md-code-head"><span>[^<]*<\/span>)(<\/div><pre><code\b)/g;
const CODE_FENCE_RE = /```|~~~/;

function render(text, streaming) {
  let html;
  try {
    html = (streaming ? MD_FAST : MD_FULL).parse(text ?? "");
  } catch {
    html = `<p>${esc(text)}</p>`;
  }
  const clean = DOMPurify.sanitize(html, SANITIZE_CONFIG);
  return clean.replace(
    CODE_HEAD_RE,
    `$1<button type="button" class="md-copy"><span class="md-copy-label">${esc(t("common.copy"))}</span></button>$2`,
  );
}

// Relative src/href rewrite (FV-19, FileViewer only): DOMPurify output keeps
// attributes double-quoted, so a targeted attribute pass is enough.
const UNESC = { "&amp;": "&", "&lt;": "<", "&gt;": ">", "&quot;": '"', "&#39;": "'" };
function rewriteUrls(html, resolveUrl) {
  return html.replace(/\s(src|href)="([^"]*)"/g, (m, attr, val) => {
    const raw = val.replace(/&(amp|lt|gt|quot|#39);/g, (e) => UNESC[e] ?? e);
    const next = resolveUrl(raw);
    return next ? ` ${attr}="${esc(next)}"` : m;
  });
}

function onCopyClick(e) {
  const btn = e.target?.closest?.(".md-copy");
  if (!btn) return;
  const raw = btn.closest(".md-code")?.querySelector("pre code")?.textContent ?? "";
  const label = btn.querySelector(".md-copy-label");
  copyText(raw).then((ok) => {
    if (!label) return;
    label.textContent = ok ? t("common.copied") : t("markdown.copyFailed");
    btn.classList.toggle("is-done", ok);
    setTimeout(() => {
      if (!btn.isConnected) return;
      label.textContent = t("common.copy");
      btn.classList.remove("is-done");
    }, 1400);
  });
}

export default function Markdown({ text = "", streaming = false, caret = false, resolveUrl }) {
  const [shown, setShown] = useState(text);
  const [hljsTick, setHljsTick] = useState(0);
  const raf = useRef(0);

  useEffect(() => {
    if (!streaming) {
      setShown(text); // completed pass: full render with highlighting
      return;
    }
    if (text === shown) return;
    cancelAnimationFrame(raf.current);
    raf.current = requestAnimationFrame(() => setShown(text));
    return () => cancelAnimationFrame(raf.current);
  }, [text, streaming]);

  // FEAT-09.32: load highlight.js lazily only when a non-streaming block has fenced code.
  const needsHljs = !streaming && !hljsReady && typeof shown === "string" && CODE_FENCE_RE.test(shown);
  useEffect(() => {
    if (!needsHljs) return undefined;
    let alive = true;
    loadHljs().then((h) => {
      if (alive && h) setHljsTick((n) => n + 1);
    });
    return () => {
      alive = false;
    };
  }, [needsHljs]);

  const html = useMemo(
    () => {
      const base = render(shown, streaming);
      return (resolveUrl ? rewriteUrls(base, resolveUrl) : base) + (caret && streaming ? '<span class="md-caret"></span>' : "");
    },
    [shown, streaming, caret, resolveUrl, lang.value, hljsTick],
  );

  return <div class="md" onClick={onCopyClick} dangerouslySetInnerHTML={{ __html: html }} />;
}
