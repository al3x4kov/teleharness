// FEAT-21.4: zero-dep ANSI SGR/CSI + URL-linkifier buffer for Mobile Web Terminal.
// Handles standard 16/256/truecolor SGR, \r, \b, \t, CSI K/J/C/D/G/H, and strips OSC/DEC private sequences.

const ANSI_16 = [
  "#181817", "#e06c75", "#7ec699", "#e5c07b", "#61afef", "#c678dd", "#56b6c2", "#dcdfe4",
  "#6e737b", "#f08a92", "#98e0b0", "#f2d398", "#80c4ff", "#da99f0", "#76d1dd", "#ffffff",
];

function color256(n) {
  const idx = Number(n);
  if (!Number.isInteger(idx) || idx < 0 || idx > 255) return null;
  if (idx < 16) return ANSI_16[idx];
  if (idx < 232) {
    const v = idx - 16;
    const r = Math.floor(v / 36);
    const g = Math.floor((v % 36) / 6);
    const b = v % 6;
    const lv = (c) => (c === 0 ? 0 : 55 + c * 40);
    return `rgb(${lv(r)},${lv(g)},${lv(b)})`;
  }
  const gray = 8 + (idx - 232) * 10;
  return `rgb(${gray},${gray},${gray})`;
}

const DEFAULT_ATTR = Object.freeze({
  fg: null,
  bg: null,
  bold: false,
  dim: false,
  italic: false,
  underline: false,
  inverse: false,
});

function attrKey(a) {
  return `${a.fg || ""}|${a.bg || ""}|${a.bold ? 1 : 0}${a.dim ? 1 : 0}${a.italic ? 1 : 0}${a.underline ? 1 : 0}${a.inverse ? 1 : 0}`;
}

function applySgr(cur, params) {
  const next = { ...cur };
  const list = params.length ? params : [0];
  for (let i = 0; i < list.length; i += 1) {
    const p = list[i];
    if (p === 0) {
      Object.assign(next, DEFAULT_ATTR);
    } else if (p === 1) next.bold = true;
    else if (p === 2) next.dim = true;
    else if (p === 3) next.italic = true;
    else if (p === 4) next.underline = true;
    else if (p === 7) next.inverse = true;
    else if (p === 22) { next.bold = false; next.dim = false; }
    else if (p === 23) next.italic = false;
    else if (p === 24) next.underline = false;
    else if (p === 27) next.inverse = false;
    else if (p >= 30 && p <= 37) next.fg = ANSI_16[p - 30];
    else if (p === 39) next.fg = null;
    else if (p >= 90 && p <= 97) next.fg = ANSI_16[p - 90 + 8];
    else if (p >= 40 && p <= 47) next.bg = ANSI_16[p - 40];
    else if (p === 49) next.bg = null;
    else if (p >= 100 && p <= 107) next.bg = ANSI_16[p - 100 + 8];
    else if (p === 38 || p === 48) {
      const target = p === 38 ? "fg" : "bg";
      const mode = list[i + 1];
      if (mode === 5 && i + 2 < list.length) {
        next[target] = color256(list[i + 2]);
        i += 2;
      } else if (mode === 2 && i + 4 < list.length) {
        const r = Math.max(0, Math.min(255, list[i + 2] | 0));
        const g = Math.max(0, Math.min(255, list[i + 3] | 0));
        const b = Math.max(0, Math.min(255, list[i + 4] | 0));
        next[target] = `rgb(${r},${g},${b})`;
        i += 4;
      }
    }
  }
  return next;
}

export function attrToStyle(attr) {
  if (!attr) return undefined;
  const fg = attr.inverse ? (attr.bg || "#181817") : attr.fg;
  const bg = attr.inverse ? (attr.fg || "#ECEAE4") : attr.bg;
  const parts = [];
  if (fg) parts.push(`color:${fg}`);
  if (bg) parts.push(`background-color:${bg}`);
  if (attr.bold) parts.push("font-weight:600");
  if (attr.dim) parts.push("opacity:0.65");
  if (attr.italic) parts.push("font-style:italic");
  if (attr.underline) parts.push("text-decoration:underline");
  return parts.length ? parts.join(";") : undefined;
}

const URL_RE = /https?:\/\/[^\s<>"'`\x00-\x1f]+/g;

export function splitUrls(text) {
  if (!text || !text.includes("http")) return [{ type: "text", value: text }];
  const out = [];
  let last = 0;
  URL_RE.lastIndex = 0;
  let m;
  while ((m = URL_RE.exec(text)) !== null) {
    let raw = m[0];
    let trail = "";
    while (raw.length > 8 && /[.,;:!?)}\]]$/.test(raw)) {
      const ch = raw[raw.length - 1];
      if (ch === ")" && (raw.match(/\(/g)?.length ?? 0) >= (raw.match(/\)/g)?.length ?? 0)) break;
      trail = ch + trail;
      raw = raw.slice(0, -1);
    }
    if (m.index > last) out.push({ type: "text", value: text.slice(last, m.index) });
    out.push({ type: "url", value: raw, href: raw });
    if (trail) out.push({ type: "text", value: trail });
    last = m.index + m[0].length;
  }
  if (last < text.length) out.push({ type: "text", value: text.slice(last) });
  return out;
}

export function createAnsiScreen({ maxLines = 2000 } = {}) {
  let lines = [[]]; // array of lines; each line is array of { ch, attr, key }
  let row = 0;
  let col = 0;
  let attr = { ...DEFAULT_ATTR };
  let curKey = attrKey(attr);
  let carry = "";

  const ensureRow = (r) => {
    while (lines.length <= r) lines.push([]);
  };

  const trim = () => {
    if (lines.length > maxLines) {
      const excess = lines.length - maxLines;
      lines.splice(0, excess);
      row = Math.max(0, row - excess);
    }
  };

  const putChar = (ch) => {
    ensureRow(row);
    const line = lines[row];
    while (line.length < col) line.push({ ch: " ", attr: DEFAULT_ATTR, key: attrKey(DEFAULT_ATTR) });
    line[col] = { ch, attr, key: curKey };
    col += 1;
  };

  const write = (chunk) => {
    if (!chunk) return;
    const str = carry + String(chunk);
    carry = "";
    let i = 0;
    const len = str.length;
    while (i < len) {
      const code = str.charCodeAt(i);
      if (code === 0x1b) {
        if (i + 1 >= len) {
          carry = str.slice(i);
          break;
        }
        const next = str[i + 1];
        if (next === "[") {
          // CSI sequence: \x1b[ <params> <final 0x40..0x7E>
          let j = i + 2;
          while (j < len && str.charCodeAt(j) < 0x40) j += 1;
          if (j >= len) {
            carry = str.slice(i);
            break;
          }
          const rawParams = str.slice(i + 2, j);
          const final = str[j];
          i = j + 1;
          if (rawParams.startsWith("?") || rawParams.startsWith(">") || rawParams.startsWith("=")) {
            // Private DEC/mode sequence — ignore safely
            continue;
          }
          const nums = rawParams
            ? rawParams.split(";").map((s) => (s === "" ? 0 : parseInt(s, 10) || 0))
            : [];
          if (final === "m") {
            attr = applySgr(attr, nums);
            curKey = attrKey(attr);
          } else if (final === "K") {
            ensureRow(row);
            const mode = nums[0] || 0;
            if (mode === 0) lines[row].length = Math.min(lines[row].length, col);
            else if (mode === 1) {
              for (let k = 0; k < Math.min(col, lines[row].length); k += 1) {
                lines[row][k] = { ch: " ", attr: DEFAULT_ATTR, key: attrKey(DEFAULT_ATTR) };
              }
            } else if (mode === 2) {
              lines[row] = [];
            }
          } else if (final === "J") {
            const mode = nums[0] || 0;
            if (mode === 2 || mode === 3) {
              lines = [[]];
              row = 0;
              col = 0;
            } else if (mode === 0) {
              ensureRow(row);
              lines[row].length = Math.min(lines[row].length, col);
              lines.length = row + 1;
            }
          } else if (final === "G") {
            col = Math.max(0, (nums[0] || 1) - 1);
          } else if (final === "C") {
            col += Math.max(1, nums[0] || 1);
          } else if (final === "D") {
            col = Math.max(0, col - Math.max(1, nums[0] || 1));
          } else if (final === "A") {
            row = Math.max(0, row - Math.max(1, nums[0] || 1));
          } else if (final === "B") {
            row += Math.max(1, nums[0] || 1);
            ensureRow(row);
            trim();
          } else if (final === "H" || final === "f") {
            const targetRow = (nums[0] || 1) - 1;
            const targetCol = (nums[1] || 1) - 1;
            if (targetRow === 0 && targetCol === 0 && lines.length <= 2) {
              row = 0;
              col = 0;
            } else {
              col = Math.max(0, targetCol);
            }
          }
          continue;
        }
        if (next === "]") {
          // OSC sequence: ends with BEL (\x07) or ST (\x1b\\)
          let j = i + 2;
          let found = false;
          while (j < len) {
            if (str.charCodeAt(j) === 0x07) {
              j += 1;
              found = true;
              break;
            }
            if (str.charCodeAt(j) === 0x1b && j + 1 < len && str[j + 1] === "\\") {
              j += 2;
              found = true;
              break;
            }
            j += 1;
          }
          if (!found) {
            if (len - i < 512) carry = str.slice(i);
            break;
          }
          i = j;
          continue;
        }
        if (next === "(" || next === ")") {
          i += 3;
          continue;
        }
        i += 2;
        continue;
      }
      if (code === 0x0d) {
        col = 0;
        i += 1;
        continue;
      }
      if (code === 0x0a) {
        row += 1;
        col = 0;
        ensureRow(row);
        trim();
        i += 1;
        continue;
      }
      if (code === 0x08) {
        col = Math.max(0, col - 1);
        i += 1;
        continue;
      }
      if (code === 0x09) {
        const spaces = 8 - (col % 8);
        for (let s = 0; s < spaces; s += 1) putChar(" ");
        i += 1;
        continue;
      }
      if (code === 0x07 || code < 0x20) {
        i += 1;
        continue;
      }
      putChar(str[i]);
      i += 1;
    }
  };

  const reset = () => {
    lines = [[]];
    row = 0;
    col = 0;
    attr = { ...DEFAULT_ATTR };
    curKey = attrKey(attr);
    carry = "";
  };

  const toLines = () =>
    lines.map((cells) => {
      if (!cells.length) return [];
      const spans = [];
      let curStyleKey = cells[0].key;
      let curAttr = cells[0].attr;
      let buf = cells[0].ch;
      for (let i = 1; i < cells.length; i += 1) {
        if (cells[i].key === curStyleKey) {
          buf += cells[i].ch;
        } else {
          spans.push({ text: buf, style: attrToStyle(curAttr) });
          curStyleKey = cells[i].key;
          curAttr = cells[i].attr;
          buf = cells[i].ch;
        }
      }
      spans.push({ text: buf, style: attrToStyle(curAttr) });
      return spans;
    });

  const toPlainText = () => lines.map((cells) => cells.map((c) => c.ch).join("")).join("\n");

  return { write, reset, toLines, toPlainText };
}

export function parseAnsi(text) {
  const scr = createAnsiScreen();
  scr.write(text);
  return scr.toLines();
}
