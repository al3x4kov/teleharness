// Отображение активной сессии браузера в компактном режиме ленты
// («Детализация выполнения» выключена, режим по умолчанию).
// Обычные шаги инструментов остаются скрыты под прелоадером, но пока ИИ работает
// с браузером в этом чате, пользователь-админ видит стандартный свёрнутый шаг
// ToolCard с бейджем Live, может раскрыть встроенный стрим и открыть полный экран.
// Если пользователь уже раскрыл шаг и сессия завершилась, шаг остаётся на экране
// со статусом завершения до сворачивания или смены чата.
import { useEffect, useState } from "preact/hooks";
import { browserSessions, me } from "../../lib/store.js";
import ToolCard from "./ToolCard.jsx";

function syntheticPart(session, chatSessionId) {
  const isActive = session.status === "active";
  const url = typeof session.url === "string" && session.url && session.url !== "about:blank" ? session.url : "";
  const label = url || session.title || session.label || "browser";
  return {
    id: `compact-browser-${session.id}`,
    sessionID: chatSessionId || session.chatSessionId || null,
    type: "tool",
    tool: "playwright_browser_navigate",
    state: {
      status: isActive ? "running" : "completed",
      title: label,
      input: url ? { url } : {},
      metadata: { browserSessionId: session.id },
      time: {
        start: session.createdAt || Date.now(),
        ...(session.endedAt ? { end: session.endedAt } : {}),
      },
    },
  };
}

export default function CompactBrowserSteps({ sessionId = null, busy = false }) {
  const [keptIds, setKeptIds] = useState(() => new Set());

  useEffect(() => {
    setKeptIds(new Set());
  }, [sessionId]);

  if (me.value?.role !== "admin") return null;

  const map = browserSessions.value || {};
  const list = Object.values(map)
    .filter((s) => {
      if (!s?.id) return false;
      const matchesChat = sessionId
        ? s.chatSessionId === sessionId || (!s.chatSessionId && busy)
        : Boolean(busy);
      if (s.status === "active") return matchesChat;
      return keptIds.has(s.id);
    })
    .sort((a, b) => (a.createdAt || 0) - (b.createdAt || 0));

  if (list.length === 0) return null;

  const onCardToggle = (sid, isOpen, status) => {
    setKeptIds((prev) => {
      const has = prev.has(sid);
      if (isOpen && !has) {
        const next = new Set(prev);
        next.add(sid);
        return next;
      }
      if (!isOpen && status !== "active" && has) {
        const next = new Set(prev);
        next.delete(sid);
        return next;
      }
      return prev;
    });
  };

  return (
    <div class="msg msg-assistant msg-browser-compact" data-compact-browser-steps>
      {list.map((s) => (
        <ToolCard
          key={s.id}
          part={syntheticPart(s, sessionId)}
          onToggle={(isOpen) => onCardToggle(s.id, isOpen, s.status)}
        />
      ))}
    </div>
  );
}
