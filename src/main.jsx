// teleharness entry: mount the app shell. Permission/question requests render INLINE
// above the composer (DialogBar in ChatView) — a blocking modal was removed on
// purpose: nothing in this UI may gray out the screen or trap taps.
// app.css is imported here along with all component stylesheets so esbuild
// emits ONE complete public/app.css even with ESM code-splitting (FEAT-09.32)
// — browser dynamic import() does not load split CSS chunks automatically.
import "./app.css";
import "./components/views.css";
import "./components/chat.css";
import "./components/dialogs.css";
import "./components/voice.css";
import "./components/agents.css";
import "./components/context-meter.css";
import "./components/relay.css";
import "./components/turn-actions.css";
import "./components/worktree.css";
import "./components/costs.css";
import "./components/board.css";
import "./components/review.css";
import "./components/specs.css";
import "./components/right-panel.css";
import "./components/git/git.css";
import "./components/project-picker.css";
import "./components/dev-services.css";
import "./components/acp.css";
import "./components/settings/mcp-control.css";
import "./components/views/security.css";
import "./components/views/systemd.css";
import "./components/views/telegram.css";
import "./components/views/terminal.css";
import "./components/chat/browser-stream.css";
import "./temporal.css";
import { render } from "preact";
import { applyStoredTheme } from "./lib/theme.js";
import { initLang } from "./lib/i18n.js";
import AppShell from "./components/AppShell.jsx";
import { listenServiceWorker, pushSupport, registerServiceWorker, startPresence } from "./lib/push.js";
// FEAT-09.20: слой стиля приложения Claude — ПОСЛЕДНИМ, чтобы перекрыть
// токены и вид компонентов из app/views/chat/dialogs css.
import "./claude-look.css";

// Restore the stored theme BEFORE the first render: index.html's head script
// already covers pre-paint; this keeps the attribute authoritative for the
// SPA lifetime no matter which route the tab boots on.
applyStoredTheme();
void initLang();

render(
  <AppShell />,
  document.getElementById("root"),
);

// FEAT-07.20: service worker (scope /teleharness/) for Web Push + notification taps;
// presence tells the server which chat is in front (no push for it).
if (pushSupport().ok) {
  listenServiceWorker();
  registerServiceWorker().then(() => startPresence());
}
