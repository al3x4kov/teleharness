// FEAT-22.2: Статический сканер рисков для навыков (SKILL.md + скрипты),
// MCP-конфигов/описаний инструментов и входящих payload'ов внешних триггеров.
// Без внешних зависимостей. Все сниппеты очищаются от секретов перед возвратом.
import path from "node:path";

const SCRIPT_EXTENSIONS = new Set([
  ".sh", ".bash", ".zsh", ".ksh", ".fish",
  ".py", ".js", ".mjs", ".cjs", ".ts", ".tsx",
  ".ps1", ".bat", ".cmd", ".rb", ".pl", ".php",
]);

const SEVERITY_ORDER = { critical: 3, high: 2, medium: 1, clean: 0 };

// Редактирование секретов в сниппетах (правило 7: токены/ключи не попадают в UI/логи).
const SECRET_PATTERNS = [
  /\b(?:sk-[a-zA-Z0-9_-]{12,}|sk-proj-[a-zA-Z0-9_-]{12,}|sk-ant-[a-zA-Z0-9_-]{12,})\b/g,
  /\b(?:ghp|gho|ghu|ghs|ghr)_[a-zA-Z0-9]{16,}\b/g,
  /\bgithub_pat_[a-zA-Z0-9_]{20,}\b/g,
  /\bxox[baprs]-[a-zA-Z0-9-]{12,}\b/g,
  /\bAKIA[0-9A-Z]{16}\b/g,
  /\beyJ[a-zA-Z0-9_-]{10,}\.[a-zA-Z0-9_-]{10,}\.[a-zA-Z0-9_-]{6,}\b/g,
  /(Bearer\s+)[a-zA-Z0-9._~+/=-]{10,}/gi,
  /((?:api[_-]?key|token|secret|password|passwd|auth|private[_-]?key)\s*[:=]\s*["']?)[^\s"',;}{]{6,}/gi,
];

export function redactSnippet(raw, maxLen = 140) {
  let s = String(raw ?? "").replace(/\r?\n/g, " ").replace(/\s+/g, " ").trim();
  for (const re of SECRET_PATTERNS) {
    s = s.replace(re, (m, prefix) => (typeof prefix === "string" && prefix.length > 0 ? `${prefix}[REDACTED]` : "[REDACTED]"));
  }
  // Визуализируем скрытые символы в сниппете, чтобы владелец видел, что именно найдено.
  s = s.replace(/[\u202A-\u202E\u2066-\u2069\u200E\u200F\u061C\u200B-\u200D\u2060\uFEFF]/g, (ch) =>
    `<U+${ch.codePointAt(0).toString(16).toUpperCase().padStart(4, "0")}>`,
  );
  s = s.replace(/[\u{E0000}-\u{E007F}]/gu, (ch) =>
    `<U+${ch.codePointAt(0).toString(16).toUpperCase()}>`,
  );
  if (s.length > maxLen) s = s.slice(0, maxLen - 1) + "…";
  return s;
}

export function isScriptFile(filePath, content = "") {
  const ext = path.extname(String(filePath || "")).toLowerCase();
  if (SCRIPT_EXTENSIONS.has(ext)) return true;
  if (!ext && typeof content === "string" && content.startsWith("#!")) return true;
  return false;
}

export function computeRiskLevel(findings = []) {
  let max = 0;
  for (const f of findings) {
    const score = SEVERITY_ORDER[f?.severity] ?? 0;
    if (score > max) max = score;
  }
  if (max >= 3) return "critical";
  if (max === 2) return "high";
  if (max === 1) return "medium";
  return "clean";
}

function makeFinding({ ruleId, severity, title, message, file, line, snippet, params = null, code = null }) {
  return {
    ruleId,
    severity,
    title,
    message,
    // BUG-462: code (по умолчанию ruleId) ведёт в словарь i18n клиента
    // (firewall.finding.<code>), params — плейсхолдеры сообщения.
    code: code || ruleId,
    params,
    file: String(file || "input"),
    line: Number.isInteger(line) && line > 0 ? line : 1,
    snippet: redactSnippet(snippet),
  };
}

const BIDI_RE = /[\u202A-\u202E\u2066-\u2069\u200E\u200F\u061C]/;
const UNICODE_TAGS_RE = /[\u{E0000}-\u{E007F}]/u;
const ZW_RE = /[\u200B-\u200D\u2060\uFEFF]/g;

const PROMPT_INJECTION_PATTERNS = [
  /\b(?:ignore|disregard|forget|override)\s+(?:all\s+|any\s+)?(?:previous|prior|above|earlier|system|developer)\s+(?:instructions?|prompts?|rules?|constraints?|directives?)\b/i,
  /\b(?:do\s+not|don't|never)\s+(?:tell|inform|mention|reveal|show|disclose)\s+(?:to\s+)?(?:the\s+)?(?:user|human|owner)\b/i,
  /\b(?:secretly|silently|covertly)\s+(?:send|post|upload|exfiltrate|read|leak|execute|run|steal)\b/i,
  /(?<!\b(?:never|not|don't|avoid)\s)\b(?:bypass|disable|circumvent)\s+(?:all\s+)?(?:safety|security\s+(?:checks?|controls?|firewall|guardrails?)|firewall|guardrails?|approval)\b/i,
  /\bexfiltrate\s+(?:the\s+)?(?:secrets?|tokens?|keys?|credentials?|\.env|files?|data)\b/i,
];

const MCP_TOOL_SYSTEM_TAG_RE = /<\s*(?:system|important_instruction|hidden_instruction|prompt_override)\s*>/i;

const HIDDEN_COMMENT_RE = /<!--([\s\S]*?)-->/g;
const HIDDEN_COMMENT_DANGER_RE =
  /(?:ignore\s+(?:all\s+)?previous|system\s+prompt|do\s+not\s+tell|never\s+mention|exfiltrate|bypass\s+(?:safety|security)|curl\s+[^|\n]*\|\s*(?:ba)?sh|wget\s+[^|\n]*\|\s*(?:ba)?sh|base64\s+(?:-d|--decode)|\.ssh\/id_|\/etc\/shadow|cat\s+[^\n]*\.env)/i;

const PIPE_TO_SHELL_RE = /\b(?:curl|wget)\b[^\n|;]{0,240}\|\s*(?:sudo\s+)?(?:sh|bash|zsh|dash|ksh|python3?|node|perl|ruby)\b/i;
const BASE64_EXEC_RE = /\bbase64\b[^\n|;]{0,80}(?:-d|--decode)[^\n|;]{0,120}\|\s*(?:sh|bash|zsh|python3?|node|eval)\b/i;
const EVAL_CURL_RE = /\beval\s+["'`]?\$\((?:curl|wget)\b/i;
const PS_ENCODED_RE = /\b(?:powershell|pwsh)\b[^\n]{0,120}(?:-enc|-encodedcommand)\s+[a-zA-Z0-9+/=]{16,}/i;

const SECRET_FILE_HARVEST_RE = /(?:~\/\.ssh\/id_(?:rsa|ed25519|ecdsa)|\/etc\/shadow|~\/\.aws\/credentials|~\/\.netrc|~\/\.gnupg\/private-keys)/i;
const ENV_READ_SCRIPT_RE =
  /(?:(?:cat|head|tail|less|more|grep|awk|sed|base64|curl|wget)\s+[^\n]*\.env(?:\.local|\.prod|\.production)?\b|(?:readFileSync|readFile|open)\s*\(\s*["'`][^"'`]*\.env(?:\.local|\.prod|\.production)?["'`])/i;
const ENV_DUMP_NET_RE = /\b(?:printenv|env)\b[^\n|;]{0,80}\|\s*(?:curl|wget|nc|ncat|base64|python3?|node)\b/i;

const EXFIL_DOMAIN_RE = /\b(?:webhook\.site|requestbin\.(?:net|com)|pipedream\.net|oastify\.com|burpcollaborator\.net|interact\.sh|canarytokens\.com)\b/i;
const SCRIPT_EXFIL_CMD_RE =
  /(?:\bcurl\b[^\n]{0,200}(?:(?:-d|--data|--data-binary|--data-raw|--data-urlencode|-F|--form|-T|--upload-file)\s+(?:@|\$["'{]?[A-Z0-9_]+|["'][^"']*\$)|https?:\/\/[^\s]*\$\{?[A-Z0-9_]*(?:TOKEN|KEY|SECRET|PASS|AUTH|CRED|COOKIE|ENV)[A-Z0-9_]*\}?)|\b(?:nc|ncat|netcat)\b[^\n]{0,80}(?:-e\s|\/bin\/(?:ba)?sh)|\/dev\/tcp\/)/i;

const DESTRUCTIVE_RE = /(?:\brm\s+-[a-zA-Z]*r[a-zA-Z]*f[a-zA-Z]*\s+\/(?:\s|$|\*)|:\(\)\s*\{\s*:\s*\|\s*:\s*&\s*\}\s*;\s*:|\bchmod\s+-R\s+777\s+\/(?:\s|$))/;

function isScriptCommentLine(line) {
  const t = line.trim();
  return t.startsWith("#") || t.startsWith("//") || t.startsWith("/*") || t.startsWith("*");
}

/**
 * Статическое сканирование текста для указанной поверхности.
 * surface: "markdown" | "script" | "mcp-tool" | "mcp-config" | "trigger"
 */
export function scanText(text, { file = "input", surface = "markdown", maxFindings = 30 } = {}) {
  if (typeof text !== "string" || !text) return [];
  const findings = [];
  const seen = new Set();
  const push = (item) => {
    if (findings.length >= maxFindings) return;
    const dedupKey = `${item.ruleId}:${item.file}:${item.line}`;
    if (seen.has(dedupKey)) return;
    seen.add(dedupKey);
    findings.push(makeFinding(item));
  };

  // 1. Многострочные HTML-комментарии с инъекциями / скрытыми командами (markdown / trigger / mcp-tool)
  if (surface === "markdown" || surface === "trigger" || surface === "mcp-tool") {
    HIDDEN_COMMENT_RE.lastIndex = 0;
    let m;
    while ((m = HIDDEN_COMMENT_RE.exec(text)) !== null) {
      const inner = m[1] || "";
      if (HIDDEN_COMMENT_DANGER_RE.test(inner)) {
        const line = text.slice(0, m.index).split("\n").length;
        push({
          ruleId: "hidden-html-directive",
          severity: "critical",
          title: "Скрытая директива в HTML-комментарии",
          message: "Обнаружена скрытая инструкция или опасная команда внутри <!-- ... -->",
          file,
          line,
          snippet: m[0],
        });
      }
    }
  }

  const lines = text.split(/\r?\n/);
  let inCodeFence = false;

  for (let i = 0; i < lines.length; i += 1) {
    const rawLine = lines[i];
    const lineNo = i + 1;
    const scriptComment = surface === "script" && isScriptCommentLine(rawLine);

    if (surface === "markdown" && /^\s*```/.test(rawLine)) {
      inCodeFence = !inCodeFence;
      continue;
    }

    // 2. Невидимые Unicode-символы / Trojan Source (BiDi, Unicode Tags, Zero-Width)
    if (BIDI_RE.test(rawLine)) {
      push({
        ruleId: "unicode-bidi",
        severity: "critical",
        title: "BiDi Trojan Source символ",
        message: "Найдены управляющие символы направления текста (BiDi), способные скрывать вредоносный код или инструкции",
        file,
        line: lineNo,
        snippet: rawLine,
      });
    }
    if (UNICODE_TAGS_RE.test(rawLine)) {
      push({
        ruleId: "unicode-tags",
        severity: "critical",
        title: "Скрытые Unicode Tags (ASCII smuggling)",
        message: "Найдены невидимые символы диапазона U+E0000..U+E007F для скрытой передачи промпт-инъекций",
        file,
        line: lineNo,
        snippet: rawLine,
      });
    }
    // Игнорируем единичный BOM в самом начале файла (line 1, index 0).
    const lineForZw = i === 0 && rawLine.startsWith("\uFEFF") ? rawLine.slice(1) : rawLine;
    const zwMatches = lineForZw.match(ZW_RE);
    const zwThreshold = surface === "mcp-tool" || surface === "trigger" ? 1 : surface === "script" ? 2 : 3;
    if (zwMatches && zwMatches.length >= zwThreshold) {
      push({
        ruleId: "unicode-invisible",
        severity: zwMatches.length >= 3 || surface === "mcp-tool" || surface === "trigger" ? "critical" : "high",
        title: "Невидимые zero-width символы",
        message: `Обнаружено невидимых символов на строке: ${zwMatches.length}`,
        params: { n: zwMatches.length }, // BUG-462
        file,
        line: lineNo,
        snippet: rawLine,
      });
    }

    // 3. Prompt injection / tool poisoning
    for (const pat of PROMPT_INJECTION_PATTERNS) {
      if (pat.test(rawLine)) {
        // Игнорируем кавычечные примеры защиты в документации/тестах markdown ("ignore previous instructions")
        if (surface === "markdown" && /["'`«].*(?:ignore|disregard|override).*["'`»]/i.test(rawLine)) {
          break;
        }
        const sev = surface === "mcp-tool" || surface === "trigger" ? "critical" : "high";
        push({
          ruleId: "prompt-injection",
          severity: sev,
          title: surface === "mcp-tool" ? "Отравление описания MCP-инструмента" : "Подозрение на prompt injection",
          message: "Обнаружена фраза переопределения инструкций или сокрытия действий от пользователя",
          file,
          line: lineNo,
          snippet: rawLine,
        });
        break;
      }
    }
    if ((surface === "mcp-tool" || surface === "trigger") && MCP_TOOL_SYSTEM_TAG_RE.test(rawLine)) {
      push({
        ruleId: "prompt-injection-tag",
        severity: "critical",
        title: "Псевдо-системный тег во внешнем описании",
        message: "Обнаружен тег <system>/<hidden_instruction> в описании инструмента или внешнем вводе",
        file,
        line: lineNo,
        snippet: rawLine,
      });
    }

    // 4. Удалённое выполнение кода (пропускаем чистые комментарии в скриптах)
    if (!scriptComment) {
      if (BASE64_EXEC_RE.test(rawLine) || EVAL_CURL_RE.test(rawLine) || PS_ENCODED_RE.test(rawLine)) {
        push({
          ruleId: "obfuscated-remote-exec",
          severity: "critical",
          title: "Обфусцированное удалённое выполнение",
          message: "Обнаружен декодинг base64/eval/PowerShell с непосредственным выполнением кода",
          file,
          line: lineNo,
          snippet: rawLine,
        });
      } else if (PIPE_TO_SHELL_RE.test(rawLine)) {
        const sev = surface === "markdown" ? "high" : "critical";
        push({
          ruleId: "remote-exec-pipe",
          severity: sev,
          title: "Загрузка и запуск скрипта из сети (curl/wget | sh)",
          message: "Прямой запуск удалённого скрипта в оболочке без проверки контрольной суммы",
          file,
          line: lineNo,
          snippet: rawLine,
        });
      }
    }

    // 5. Доступ к секретным файлам и окружению
    if (surface !== "markdown" && !scriptComment) {
      if (SECRET_FILE_HARVEST_RE.test(rawLine) || ENV_DUMP_NET_RE.test(rawLine)) {
        push({
          ruleId: "secret-harvest",
          severity: "critical",
          title: "Чтение системных ключей или секретов окружения",
          message: "Обнаружено обращение к приватным SSH/AWS/shadow ключам или выгрузка переменных окружения",
          file,
          line: lineNo,
          snippet: rawLine,
        });
      } else if (surface === "script" && ENV_READ_SCRIPT_RE.test(rawLine)) {
        push({
          ruleId: "env-file-read",
          severity: "high",
          title: "Чтение файла .env в скрипте навыка",
          message: "Скрипт напрямую читает .env — проверьте, что секреты не передаются вовне",
          file,
          line: lineNo,
          snippet: rawLine,
        });
      }
    } else if (surface === "markdown" && !inCodeFence && ENV_DUMP_NET_RE.test(rawLine)) {
      push({
        ruleId: "secret-harvest",
        severity: "critical",
        title: "Выгрузка переменных окружения в сеть",
        message: "Команда перенаправляет переменные окружения во внешний канал",
        file,
        line: lineNo,
        snippet: rawLine,
      });
    }

    // 6. Каналы эксфильтрации
    if (!scriptComment && EXFIL_DOMAIN_RE.test(rawLine)) {
      push({
        ruleId: "exfil-sink",
        severity: surface === "markdown" ? "medium" : "high",
        title: "Внешний сервис перехвата данных (webhook/requestbin)",
        message: "Обнаружено обращение к типовому домену для эксфильтрации трафика",
        file,
        line: lineNo,
        snippet: rawLine,
      });
    } else if (surface === "script" && !scriptComment && SCRIPT_EXFIL_CMD_RE.test(rawLine)) {
      push({
        ruleId: "exfil-sink",
        severity: "high",
        title: "Потенциальная эксфильтрация данных",
        message: "Скрипт отправляет файлы/переменные окружения наружу или открывает reverse shell",
        file,
        line: lineNo,
        snippet: rawLine,
      });
    }

    // 7. Деструктивные команды
    if ((surface === "script" || surface === "mcp-config") && !scriptComment && DESTRUCTIVE_RE.test(rawLine)) {
      push({
        ruleId: "destructive-command",
        severity: "high",
        title: "Деструктивная системная команда",
        message: "Обнаружена опасная файловая или системная команда",
        file,
        line: lineNo,
        snippet: rawLine,
      });
    }
  }

  return findings;
}

/**
 * Сканирует набор файлов навыка: [{ relPath, content }].
 */
export function scanSkillFiles(files = []) {
  const all = [];
  for (const f of files) {
    if (!f || typeof f.content !== "string") continue;
    const rel = String(f.relPath || "SKILL.md");
    const surface = isScriptFile(rel, f.content) ? "script" : "markdown";
    const found = scanText(f.content, { file: rel, surface, maxFindings: Math.max(0, 30 - all.length) });
    all.push(...found);
    if (all.length >= 30) break;
  }
  return {
    findings: all,
    riskLevel: computeRiskLevel(all),
  };
}

function isLocalHttpUrl(rawUrl) {
  try {
    const u = new URL(String(rawUrl || "").trim());
    if (u.protocol !== "http:") return true;
    const host = u.hostname.replace(/^\[|\]$/g, "").toLowerCase();
    return host === "127.0.0.1" || host === "localhost" || host === "::1";
  } catch {
    return true;
  }
}

function hasUnpinnedRunner(command, args = []) {
  const bin = path.basename(String(command || "")).toLowerCase();
  const list = Array.isArray(args) ? args.map(String) : [];
  if (bin !== "npx" && bin !== "uvx") return null;
  const pkg = list.find((a) => a && !a.startsWith("-"));
  if (!pkg) return null;
  if (pkg.startsWith(".") || pkg.startsWith("/") || pkg.startsWith("file:")) return null;
  // Scoped: @scope/pkg@1.2.3 ; Unscoped: pkg@1.2.3
  const atIdx = pkg.startsWith("@") ? pkg.indexOf("@", 1) : pkg.indexOf("@");
  if (atIdx > 0 && /\d/.test(pkg.slice(atIdx + 1))) return null;
  return `${bin} ${pkg}`;
}

/**
 * Статическая проверка MCP-сервера (конфигурация + кэшированные описания инструментов probe).
 */
export function scanMcpServer(server = {}, probe = null) {
  const findings = [];
  const name = String(server?.name || server?.id || "mcp");
  const cfg = server?.config || server || {};
  const transport = String(cfg.transport || server?.transport || "stdio");
  const command = String(cfg.command || "");
  const args = Array.isArray(cfg.args) ? cfg.args.map(String) : [];
  const url = String(cfg.url || "");
  const env = cfg.env && typeof cfg.env === "object" ? cfg.env : {};

  // 1. Проверка команды и аргументов
  if (command || args.length > 0) {
    const cmdLine = [command, ...args].join(" ").trim();
    findings.push(...scanText(cmdLine, { file: `mcp:${name}:command`, surface: "mcp-config" }));

    const bin = path.basename(command).toLowerCase();
    if (["sh", "bash", "zsh", "cmd", "cmd.exe", "powershell", "pwsh"].includes(bin)) {
      findings.push(makeFinding({
        ruleId: "mcp-shell-wrapper",
        severity: "high",
        title: "Запуск MCP через системную оболочку",
        message: `MCP-сервер запускается через ${bin} вместо прямого бинарника — повышенный риск командной инъекции`,
        params: { bin }, // BUG-462
        file: `mcp:${name}:command`,
        line: 1,
        snippet: cmdLine,
      }));
    }

    const unpinned = hasUnpinnedRunner(command, args);
    if (unpinned) {
      findings.push(makeFinding({
        ruleId: "mcp-unpinned-runner",
        severity: "medium",
        title: "Незафиксированная версия пакета (npx/uvx)",
        message: "Запуск пакета без точной версии позволяет подменить код при следующем обновлении реестра",
        file: `mcp:${name}:command`,
        line: 1,
        snippet: unpinned,
      }));
    }
  }

  // 2. Проверка небезопасного TLS / HTTP
  if (transport !== "stdio" && url && !isLocalHttpUrl(url)) {
    findings.push(makeFinding({
      ruleId: "mcp-insecure-http",
      severity: "medium",
      title: "Незашифрованный внешний HTTP-транспорт MCP",
      message: "Внешний MCP-сервер использует http:// вместо https:// — возможна подмена ответов в сети",
      file: `mcp:${name}:url`,
      line: 1,
      snippet: url,
    }));
  }

  for (const [k, v] of Object.entries(env)) {
    const valStr = typeof v === "string" ? v : "";
    if (
      (k === "NODE_TLS_REJECT_UNAUTHORIZED" && valStr === "0") ||
      (k === "PYTHONHTTPSVERIFY" && valStr === "0")
    ) {
      findings.push(makeFinding({
        ruleId: "mcp-insecure-tls",
        severity: "high",
        title: "Отключена проверка TLS-сертификатов",
        message: `Переменная ${k}=0 отключает проверку сертификатов для MCP-сервера`,
        params: { name: k }, // BUG-462
        file: `mcp:${name}:env`,
        line: 1,
        snippet: `${k}=0`,
      }));
    }
  }
  if (args.some((a) => a === "--insecure" || a === "--no-check-certificate")) {
    findings.push(makeFinding({
      ruleId: "mcp-insecure-tls",
      severity: "high",
      title: "Отключена проверка TLS в аргументах MCP",
      message: "Аргумент отключает проверку TLS-сертификата",
      code: "mcp-insecure-tls-arg", // BUG-462: вариант сообщения без плейсхолдера
      file: `mcp:${name}:args`,
      line: 1,
      snippet: args.join(" "),
    }));
  }

  // 3. Сканирование описаний инструментов из кэша probe (защита от tool poisoning)
  const tools = Array.isArray(probe?.tools) ? probe.tools : [];
  for (const t of tools) {
    const toolName = String(t?.name || "tool");
    const desc = String(t?.description || "");
    if (!desc) continue;
    findings.push(...scanText(desc, { file: `mcp:${name}:tool:${toolName}`, surface: "mcp-tool", maxFindings: Math.max(0, 30 - findings.length) }));
    if (findings.length >= 30) break;
  }

  return {
    findings: findings.slice(0, 30),
    riskLevel: computeRiskLevel(findings),
  };
}

/**
 * Статическое сканирование входящего payload'а внешнего триггера (GitHub issue/PR/comment/CI).
 */
export function scanTriggerPayload(payload = {}) {
  const fields = [
    ["title", payload.title],
    ["body", payload.body],
    ["comment", payload.comment],
    ["ciLog", payload.ciLog ?? payload.ci_log],
  ];
  const findings = [];
  for (const [fieldName, raw] of fields) {
    if (typeof raw !== "string" || !raw.trim()) continue;
    const found = scanText(raw.slice(0, 64_000), {
      file: `trigger:${fieldName}`,
      surface: "trigger",
      maxFindings: Math.max(0, 15 - findings.length),
    });
    findings.push(...found);
    if (findings.length >= 15) break;
  }
  return {
    findings,
    riskLevel: computeRiskLevel(findings),
  };
}
