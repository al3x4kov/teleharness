// FEAT-20.5: Tenant sandbox network policy, domain validation, and internal-IP blocking.
// Zero external dependencies.
import { isIP } from "node:net";

export const NETWORK_MODES = ["none", "registries", "custom", "internet"];

export const DEFAULT_NETWORK_MODE = "registries";

// Preset «Реестры пакетов и GitHub» (Q2 = a, 2026-11-20)
export const REGISTRIES_DOMAINS = Object.freeze([
  "registry.npmjs.org",
  "*.npmjs.org",
  "registry.yarnpkg.com",
  "pypi.org",
  "files.pythonhosted.org",
  "*.pythonhosted.org",
  "github.com",
  "api.github.com",
  "raw.githubusercontent.com",
  "codeload.github.com",
  "objects.githubusercontent.com",
  "release-assets.githubusercontent.com",
  "*.githubusercontent.com",
]);

const INTERNAL_HOST_SUFFIXES = [".localhost", ".local", ".internal", ".lan", ".home.arpa", ".localdomain"];
const INTERNAL_HOST_EXACT = new Set(["localhost", "localhost.localdomain", "ip6-localhost", "ip6-loopback", "metadata.google.internal", "metadata"]);

// Common public-suffix 2nd-level domains where `*.co.uk` etc. would still be overly broad
const MULTI_PART_TLDS = new Set([
  "co.uk", "org.uk", "ac.uk", "gov.uk",
  "com.au", "net.au", "org.au",
  "co.jp", "ne.jp", "or.jp",
  "com.br", "com.cn", "com.ua", "com.ru", "org.ru", "net.ru", "msk.ru", "spb.ru",
  "co.in", "co.nz", "co.za", "com.tr", "com.mx", "com.sg", "com.hk", "com.tw",
]);

const LABEL_RE = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;

export function defaultNetworkPolicy() {
  return { mode: DEFAULT_NETWORK_MODE, domains: [] };
}

export function normalizeNetworkPolicy(raw) {
  if (!raw || typeof raw !== "object") return defaultNetworkPolicy();
  const mode = NETWORK_MODES.includes(raw.mode) ? raw.mode : DEFAULT_NETWORK_MODE;
  const seen = new Set();
  const domains = [];
  if (Array.isArray(raw.domains)) {
    for (const item of raw.domains) {
      const v = validateDomainPattern(item);
      if (v.ok && !seen.has(v.normalized)) {
        seen.add(v.normalized);
        domains.push(v.normalized);
      }
    }
  }
  return { mode, domains };
}

export function isInternalHostname(rawHost) {
  const h = String(rawHost ?? "").trim().toLowerCase().replace(/\.$/, "");
  if (!h) return true;
  if (INTERNAL_HOST_EXACT.has(h)) return true;
  if (!h.includes(".")) return true; // single-label host (intranet / docker service name)
  for (const sfx of INTERNAL_HOST_SUFFIXES) {
    if (h.endsWith(sfx)) return true;
  }
  return false;
}

function ipv4ToInt(ip) {
  const parts = ip.split(".");
  if (parts.length !== 4) return null;
  let n = 0;
  for (const p of parts) {
    if (!/^\d{1,3}$/.test(p)) return null;
    const v = Number(p);
    if (v < 0 || v > 255) return null;
    n = (n * 256) + v;
  }
  return n >>> 0;
}

function inCidr4(ipInt, baseInt, bits) {
  const mask = bits === 0 ? 0 : (0xffffffff << (32 - bits)) >>> 0;
  return (ipInt & mask) === (baseInt & mask);
}

const BLOCKED_V4_CIDRS = [
  ["0.0.0.0", 8],         // "this" network
  ["10.0.0.0", 8],        // RFC 1918
  ["100.64.0.0", 10],     // CGNAT / Tailscale
  ["127.0.0.0", 8],       // loopback
  ["169.254.0.0", 16],    // link-local + cloud metadata 169.254.169.254
  ["172.16.0.0", 12],     // RFC 1918 + Docker bridges
  ["192.0.0.0", 24],      // IETF protocol assignments
  ["192.0.2.0", 24],      // TEST-NET-1
  ["192.168.0.0", 16],    // RFC 1918
  ["198.18.0.0", 15],     // benchmark
  ["198.51.100.0", 24],   // TEST-NET-2
  ["203.0.113.0", 24],    // TEST-NET-3
  ["224.0.0.0", 4],       // multicast
  ["240.0.0.0", 4],       // reserved / broadcast
].map(([b, bits]) => [ipv4ToInt(b), bits]);

function parseIpv6Groups(ip) {
  const clean = ip.split("%")[0].toLowerCase();
  // Handle IPv4-embedded suffix like ::ffff:127.0.0.1 or ::192.168.1.1
  const lastColon = clean.lastIndexOf(":");
  let headStr = clean;
  let embeddedV4 = null;
  if (lastColon !== -1 && clean.slice(lastColon + 1).includes(".")) {
    embeddedV4 = ipv4ToInt(clean.slice(lastColon + 1));
    if (embeddedV4 === null) return null;
    headStr = clean.slice(0, lastColon);
  }
  const targetGroups = embeddedV4 !== null ? 6 : 8;
  const halves = headStr.split("::");
  if (halves.length > 2) return null;
  const left = halves[0] ? halves[0].split(":") : [];
  const right = halves.length === 2 && halves[1] ? halves[1].split(":") : [];
  if (halves.length === 1 && left.length !== targetGroups) return null;
  if (halves.length === 2 && left.length + right.length > targetGroups) return null;
  const missing = halves.length === 2 ? targetGroups - left.length - right.length : 0;
  const strs = [...left, ...Array(missing).fill("0"), ...right];
  const groups = [];
  for (const s of strs) {
    if (!/^[0-9a-f]{1,4}$/.test(s)) return null;
    groups.push(parseInt(s, 16));
  }
  if (embeddedV4 !== null) {
    groups.push((embeddedV4 >>> 16) & 0xffff, embeddedV4 & 0xffff);
  }
  return groups.length === 8 ? groups : null;
}

/**
 * Returns true if `ip` is loopback, RFC1918, link-local, metadata, CGNAT, ULA,
 * multicast, unspecified, IPv4-mapped internal, or unparseable (fail-closed).
 */
export function isInternalIp(rawIp) {
  const ip = String(rawIp ?? "").trim().replace(/^\[|\]$/g, "");
  const clean = ip.split("%")[0];
  const family = isIP(clean);
  if (family === 4) {
    const n = ipv4ToInt(clean);
    if (n === null) return true;
    return BLOCKED_V4_CIDRS.some(([base, bits]) => inCidr4(n, base, bits));
  }
  if (family === 6) {
    const g = parseIpv6Groups(clean);
    if (!g) return true;
    // :: (unspecified) or ::1 (loopback)
    const zero5 = g[0] === 0 && g[1] === 0 && g[2] === 0 && g[3] === 0 && g[4] === 0;
    const zero6 = zero5 && g[5] === 0;
    if (zero6 && g[6] === 0 && (g[7] === 0 || g[7] === 1)) return true;
    // IPv4-mapped ::ffff:a.b.c.d or IPv4-compatible ::a.b.c.d or NAT64 64:ff9b::a.b.c.d
    const isMapped = zero5 && g[5] === 0xffff;
    const isCompat = zero6 && (g[6] !== 0 || g[7] > 1);
    const isNat64 = g[0] === 0x0064 && g[1] === 0xff9b && g[2] === 0 && g[3] === 0 && g[4] === 0 && g[5] === 0;
    if (isMapped || isCompat || isNat64) {
      const v4 = ((g[6] << 16) | g[7]) >>> 0;
      return BLOCKED_V4_CIDRS.some(([base, bits]) => inCidr4(v4, base, bits));
    }
    // 6to4 2002::/16 embeds IPv4 in g[1], g[2]
    if (g[0] === 0x2002) {
      const v4 = ((g[1] << 16) | g[2]) >>> 0;
      if (BLOCKED_V4_CIDRS.some(([base, bits]) => inCidr4(v4, base, bits))) return true;
    }
    // fc00::/7 (ULA)
    if ((g[0] & 0xfe00) === 0xfc00) return true;
    // fe80::/10 (link-local)
    if ((g[0] & 0xffc0) === 0xfe80) return true;
    // fec0::/10 (deprecated site-local)
    if ((g[0] & 0xffc0) === 0xfec0) return true;
    // ff00::/8 (multicast)
    if ((g[0] & 0xff00) === 0xff00) return true;
    // 2001:db8::/32 (documentation)
    if (g[0] === 0x2001 && g[1] === 0x0db8) return true;
    // 100::/64 (discard-only)
    if (g[0] === 0x0100 && g[1] === 0 && g[2] === 0 && g[3] === 0) return true;
    return false;
  }
  return true; // fail-closed on non-IP
}

/**
 * Validates a domain pattern entered by admin or requested by tenant.
 * Rejects schemes, paths, ports, IP literals, `*`, bare TLDs, `*.com`,
 * multi-wildcards, and internal hostnames.
 */
export function validateDomainPattern(raw, { allowWildcard = true } = {}) {
  const s = String(raw ?? "").trim().toLowerCase();
  if (!s) return { ok: false, code: "empty", error: "Укажите домен" };
  if (/\s/.test(s)) return { ok: false, code: "whitespace", error: "Пробелы в домене недопустимы" };
  if (s.includes("://")) return { ok: false, code: "scheme", error: "Укажите только домен, без http:// или https://" };
  if (s.includes("/") || s.includes("?") || s.includes("#") || s.includes("@")) {
    return { ok: false, code: "path", error: "Укажите только домен, без пути и параметров" };
  }
  if (s.includes(":")) return { ok: false, code: "port_or_ip", error: "IP-адреса и порты недопустимы — укажите домен" };
  const stripped = s.replace(/\.$/, "");
  if (!stripped || stripped.length > 253) return { ok: false, code: "length", error: "Некорректная длина домена" };
  if (isIP(stripped)) return { ok: false, code: "ip_literal", error: "IP-адреса недопустимы — укажите домен" };

  if (stripped === "*" || stripped === "*.") {
    return { ok: false, code: "too_broad", error: "Слишком широкая маска — укажите конкретный домен" };
  }

  let wildcard = false;
  let base = stripped;
  if (stripped.startsWith("*.")) {
    if (!allowWildcard) {
      return { ok: false, code: "wildcard_not_allowed", error: "Запросить можно только конкретный домен без «*»" };
    }
    wildcard = true;
    base = stripped.slice(2);
  }
  if (base.includes("*")) {
    return { ok: false, code: "invalid_wildcard", error: "Звёздочка допустима только в начале вида *.example.com" };
  }

  const labels = base.split(".");
  if (labels.some((l) => !l || !LABEL_RE.test(l))) {
    return { ok: false, code: "invalid_label", error: "Некорректное имя домена" };
  }
  if (isInternalHostname(base)) {
    return { ok: false, code: "internal_host", error: "Внутренние и локальные имена запрещены" };
  }
  // TLD must not be all-numeric (prevents obfuscated IPv4)
  if (/^\d+$/.test(labels[labels.length - 1])) {
    return { ok: false, code: "ip_literal", error: "IP-адреса недопустимы — укажите домен" };
  }
  if (labels.length < 2) {
    return { ok: false, code: "tld_only", error: "Укажите полный домен (например, api.example.com)" };
  }
  if (wildcard) {
    // Reject `*.com` (base has 1 label — already rejected above) and `*.co.uk` (multi-part TLD)
    if (labels.length === 2 && MULTI_PART_TLDS.has(base)) {
      return { ok: false, code: "too_broad", error: "Слишком широкая маска — укажите конкретный домен" };
    }
  }
  return { ok: true, normalized: wildcard ? `*.${base}` : base, wildcard };
}

/**
 * Matches a concrete lowercase hostname against a normalized pattern.
 * `*.example.com` matches `a.example.com` and `a.b.example.com`, NOT `example.com`.
 */
export function hostMatchesPattern(host, pattern) {
  const h = String(host ?? "").trim().toLowerCase().replace(/\.$/, "");
  const p = String(pattern ?? "").trim().toLowerCase().replace(/\.$/, "");
  if (!h || !p) return false;
  if (p.startsWith("*.")) {
    const suffix = p.slice(1); // `.example.com`
    return h.length > suffix.length && h.endsWith(suffix);
  }
  return h === p;
}

export function effectiveAllowlist(policy, grants = []) {
  const p = normalizeNetworkPolicy(policy);
  const out = [];
  const seen = new Set();
  const add = (d) => {
    const k = String(d).toLowerCase();
    if (!seen.has(k)) { seen.add(k); out.push(k); }
  };
  if (p.mode === "registries") {
    for (const d of REGISTRIES_DOMAINS) add(d);
    for (const d of p.domains) add(d);
  } else if (p.mode === "custom") {
    for (const d of p.domains) add(d);
  }
  for (const g of grants ?? []) {
    if (g && typeof g === "string") add(g);
    else if (g && typeof g.domain === "string") add(g.domain);
  }
  return out;
}

/**
 * Evaluates a target host against a resolved command policy (before DNS resolution).
 * Returns `{ allowed: true }` or `{ allowed: false, reason, host }`.
 */
export function evaluateHostPolicy(rawHost, policy) {
  const host = String(rawHost ?? "").trim().toLowerCase().replace(/^\[|\]$/g, "").replace(/\.$/, "");
  if (!host) return { allowed: false, reason: "invalid-host", host: "" };
  const ipFamily = isIP(host.split("%")[0]);
  if (ipFamily) {
    if (isInternalIp(host)) return { allowed: false, reason: "internal", host };
    return { allowed: false, reason: "ip-literal", host };
  }
  if (isInternalHostname(host)) {
    return { allowed: false, reason: "internal", host };
  }
  const mode = policy?.mode ?? DEFAULT_NETWORK_MODE;
  if (mode === "internet") return { allowed: true, host };
  const list = Array.isArray(policy?.allowlist) ? policy.allowlist : effectiveAllowlist(policy);
  for (const pat of list) {
    if (hostMatchesPattern(host, pat)) return { allowed: true, host };
  }
  if (mode === "none" && list.length === 0) {
    return { allowed: false, reason: "network-off", host };
  }
  return { allowed: false, reason: "not-in-list", host };
}
