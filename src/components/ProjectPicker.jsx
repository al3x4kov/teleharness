// FEAT-23.1: Единый searchable combobox выбора проекта с авто-дизамбигуацией
// одинаковых имён папок, метаданными (git-ветка, OpenSpec, стек) и навигацией с клавиатуры.
import { useEffect, useId, useMemo, useRef, useState } from "preact/hooks";
import { t } from "../lib/i18n.js";
import { projectDisplayName } from "../lib/normalize.js";
import "./project-picker.css";

function splitSegs(dir) {
  return String(dir ?? "").trim().replace(/[\\/]+$/, "").split(/[\\/]+/).filter(Boolean);
}

/**
 * Клиентский фолбэк дизамбигуации на случай, если список пришёл без поля displayLabel
 * (например, из мока или старых тестов).
 */
function isHomeDirectory(dir) {
  return /[\\/](?:users|home)[\\/]+[^\\/]+$/i.test(String(dir ?? "").trim().replace(/[\\/]+$/, ""));
}

function normPickerDir(dir) {
  const s = String(dir ?? "").trim().replace(/[\\/]+$/, "").replace(/\\/g, "/");
  return /^[a-zA-Z]:/.test(s) ? s.toLowerCase() : s;
}

export function normalizePickerProjects(projects) {
  const list = Array.isArray(projects) ? projects : [];
  const raw = list.map((p) => {
    const directory = String(p?.directory ?? "");
    const segs = splitSegs(directory);
    const home = Boolean(p?.isHome) || isHomeDirectory(directory);
    const base = home ? t("project.home") : (p?.name || projectDisplayName(directory) || directory);
    const parents = segs.slice(0, -1);
    return { p, directory, base, parents, home };
  });

  const byBase = new Map();
  for (const r of raw) {
    const k = r.base.toLowerCase();
    if (!byBase.has(k)) byBase.set(k, []);
    byBase.get(k).push(r);
  }

  for (const group of byBase.values()) {
    if (group.length <= 1) {
      const r = group[0];
      r.displayLabel = r.home ? r.base : (r.p.displayLabel || r.base);
      r.duplicateName = Boolean(r.p.duplicateName);
      continue;
    }
    const maxLen = Math.max(...group.map((g) => g.parents.length), 1);
    for (const r of group) {
      if (r.p.displayLabel && r.p.duplicateName) {
        r.displayLabel = r.p.displayLabel;
        r.duplicateName = true;
        continue;
      }
      let chosen = "";
      for (let k = 1; k <= maxLen; k++) {
        const suffix = r.parents.slice(-k).join("/");
        const key = suffix.toLowerCase();
        const collides = group.some(
          (other) => other !== r && other.parents.slice(-k).join("/").toLowerCase() === key,
        );
        chosen = suffix;
        if (!collides) break;
      }
      r.displayLabel = chosen ? `${chosen} / ${r.base}` : r.base;
      r.duplicateName = true;
    }
  }

  return raw.map((r) => ({
    ...r.p,
    directory: r.directory,
    name: r.base,
    displayLabel: r.displayLabel,
    duplicateName: r.duplicateName,
    pathHint: r.p.pathHint ?? r.directory,
  }));
}

export function filterPickerProjects(items, query) {
  const tokens = String(query ?? "").trim().toLowerCase().split(/\s+/).filter(Boolean);
  if (!tokens.length) return items;
  return items.filter((it) => {
    const hay = [
      it.displayLabel,
      it.name,
      it.directory,
      it.pathHint,
      it.branch,
      ...(Array.isArray(it.stacks) ? it.stacks : []),
      it.hasOpenspec ? "openspec" : "",
      it.isGit ? "git" : "",
      it.pinned ? "pinned закреплён" : "",
    ]
      .filter(Boolean)
      .join(" ")
      .toLowerCase();
    return tokens.every((tok) => hay.includes(tok));
  });
}

const STACK_LABELS = {
  rust: "Rust",
  node: "Node",
  python: "Python",
  go: "Go",
  java: "Java",
  dotnet: ".NET",
  docker: "Docker",
};

export function ProjectMetaBadges({ project, compact = false }) {
  if (!project) return null;
  const stacks = Array.isArray(project.stacks) ? project.stacks : [];
  return (
    <span class="pp-badges">
      {project.pinned && <span class="pp-badge" title={t("projectPicker.pinned")}>★</span>}
      {project.branch && (
        <span
          class="pp-badge is-git"
          title={
            project.isWorktree
              ? t("projectPicker.worktreeTitle", { branch: project.branch })
              : t("projectPicker.branchTitle", { branch: project.branch })
          }
        >
          ⎇ {project.branch}
        </span>
      )}
      {!compact && project.hasOpenspec && (
        <span class="pp-badge is-spec" title={t("projectPicker.openspecTitle", { count: project.openspecChanges ?? 0 })}>
          OpenSpec{project.openspecChanges > 0 ? ` ${project.openspecChanges}` : ""}
        </span>
      )}
      {!compact && stacks.slice(0, 2).map((st) => (
        <span key={st} class={"pp-badge" + (st === "rust" ? " is-rust" : "")}>
          {STACK_LABELS[st] ?? st}
        </span>
      ))}
    </span>
  );
}

export default function ProjectPicker({
  projects = [],
  value = "",
  onChange,
  loading = false,
  disabled = false,
  invalid = false,
  compact = false,
  placeholder = t("projectPicker.placeholder"),
  searchPlaceholder = t("projectPicker.searchPlaceholder"),
  ariaLabel = t("projectPicker.aria"),
  showPath = true,
  onRefresh = null,
  refreshing = false,
}) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [activeIdx, setActiveIdx] = useState(0);
  const wrapRef = useRef(null);
  const inputRef = useRef(null);
  const listId = useId();

  const items = useMemo(() => normalizePickerProjects(projects), [projects]);
  const selected = useMemo(() => {
    const want = normPickerDir(value);
    if (!want) return null;
    return (
      items.find(
        (it) =>
          normPickerDir(it.directory) === want ||
          (Array.isArray(it.aliases) && it.aliases.some((a) => normPickerDir(a) === want)),
      ) ?? null
    );
  }, [items, value]);
  const filtered = useMemo(() => filterPickerProjects(items, query), [items, query]);

  useEffect(() => {
    if (!open) return;
    setActiveIdx(0);
    const tm = setTimeout(() => inputRef.current?.focus(), 0);
    const onDocDown = (e) => {
      if (wrapRef.current && !wrapRef.current.contains(e.target)) {
        setOpen(false);
      }
    };
    document.addEventListener("mousedown", onDocDown);
    return () => {
      clearTimeout(tm);
      document.removeEventListener("mousedown", onDocDown);
    };
  }, [open]);

  useEffect(() => {
    if (activeIdx >= filtered.length) setActiveIdx(Math.max(0, filtered.length - 1));
  }, [filtered.length, activeIdx]);

  const pick = (dir) => {
    setOpen(false);
    setQuery("");
    onChange?.(dir);
  };

  const onSearchKeyDown = (e) => {
    if (e.key === "ArrowDown") {
      e.preventDefault();
      setActiveIdx((i) => Math.min(filtered.length - 1, i + 1));
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      setActiveIdx((i) => Math.max(0, i - 1));
    } else if (e.key === "Enter") {
      e.preventDefault();
      const target = filtered[activeIdx];
      if (target) pick(target.directory);
    } else if (e.key === "Escape") {
      e.preventDefault();
      setOpen(false);
    }
  };

  const displayTitle = loading
    ? t("projectPicker.loading")
    : selected
      ? selected.displayLabel
      : value
        ? projectDisplayName(value)
        : placeholder;

  const displaySub = !loading && showPath
    ? (selected?.pathHint || value || "")
    : "";

  return (
    <div ref={wrapRef} class={"pp-wrap" + (compact ? " is-compact" : "")} data-project-picker="">
      <button
        type="button"
        class={"pp-trigger" + (invalid ? " is-bad" : "")}
        role="combobox"
        aria-label={ariaLabel}
        aria-expanded={open ? "true" : "false"}
        aria-controls={open ? listId : undefined}
        aria-haspopup="listbox"
        disabled={disabled || loading}
        onClick={() => setOpen((v) => !v)}
      >
        <span class="pp-trigger-main">
          <span class="pp-trigger-line">
            <span class={"pp-trigger-title" + (!selected && !value ? " is-placeholder" : "")}>
              {displayTitle}
            </span>
            {selected && <ProjectMetaBadges project={selected} compact={compact} />}
          </span>
          {displaySub && (
            <span class="pp-trigger-path" title={displaySub}>{displaySub}</span>
          )}
        </span>
        <span class="pp-caret" aria-hidden="true">{open ? "▴" : "▾"}</span>
      </button>

      {open && (
        <div class="pp-popover">
          <div class="pp-search-bar">
            <input
              ref={inputRef}
              type="search"
              class="pp-search"
              value={query}
              placeholder={searchPlaceholder}
              aria-label={t("projectPicker.searchAria")}
              onInput={(e) => {
                setQuery(e.currentTarget.value);
                setActiveIdx(0);
              }}
              onKeyDown={onSearchKeyDown}
            />
            {onRefresh && (
              <button
                type="button"
                class="pp-icon-btn"
                title={t("projectPicker.refreshTitle")}
                aria-label={t("projectPicker.refreshTitle")}
                disabled={refreshing}
                onClick={() => onRefresh()}
              >
                {refreshing ? "…" : "↻"}
              </button>
            )}
          </div>
          <ul id={listId} class="pp-list" role="listbox" aria-label={ariaLabel}>
            {filtered.length === 0 ? (
              <li class="pp-empty">
                {items.length === 0
                  ? t("projectPicker.empty")
                  : t("projectPicker.noMatch", { query: query.trim() })}
              </li>
            ) : (
              filtered.map((it, idx) => {
                const isSelected = it.directory === value;
                const isActive = idx === activeIdx;
                return (
                  <li key={it.directory} role="presentation">
                    <button
                      type="button"
                      role="option"
                      aria-selected={isSelected ? "true" : "false"}
                      class={"pp-option" + (isSelected ? " is-selected" : "") + (isActive ? " is-active" : "")}
                      onMouseEnter={() => setActiveIdx(idx)}
                      onClick={() => pick(it.directory)}
                    >
                      <span class="pp-opt-top">
                        <span class="pp-opt-label" title={it.displayLabel}>
                          {it.displayLabel}
                        </span>
                        <ProjectMetaBadges project={it} />
                      </span>
                      {showPath && it.pathHint && (
                        <span class="pp-opt-path" title={it.pathHint}>{it.pathHint}</span>
                      )}
                    </button>
                  </li>
                );
              })
            )}
          </ul>
        </div>
      )}
    </div>
  );
}
