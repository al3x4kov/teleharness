import test from "node:test";
import assert from "node:assert/strict";
import {
  DEFAULT_NETWORK_MODE,
  REGISTRIES_DOMAINS,
  defaultNetworkPolicy,
  effectiveAllowlist,
  evaluateHostPolicy,
  hostMatchesPattern,
  isInternalHostname,
  isInternalIp,
  validateDomainPattern,
} from "../lib/security/network-policy.js";

test("FEAT-20.5: default network policy is registries (npm, PyPI, GitHub)", () => {
  const p = defaultNetworkPolicy();
  assert.equal(p.mode, DEFAULT_NETWORK_MODE);
  assert.equal(p.mode, "registries");
  assert.ok(REGISTRIES_DOMAINS.includes("pypi.org"));
  assert.ok(REGISTRIES_DOMAINS.includes("registry.npmjs.org"));
  assert.ok(REGISTRIES_DOMAINS.includes("github.com"));
});

test("FEAT-20.5: validateDomainPattern rejects invalid/broad/internal/IP inputs", () => {
  const bad = [
    ["", "empty"],
    ["   ", "empty"],
    ["https://github.com/x", "scheme"],
    ["http://example.com", "scheme"],
    ["example.com/path", "path"],
    ["example.com:443", "port_or_ip"],
    ["192.168.1.36", "ip_literal"],
    ["8.8.8.8", "ip_literal"],
    ["::1", "port_or_ip"],
    ["*", "too_broad"],
    ["*.", "too_broad"],
    ["*.com", "internal_host"], // single-label base after stripping *.
    ["*.co.uk", "too_broad"],
    ["*.org.ru", "too_broad"],
    ["foo.*.example.com", "invalid_wildcard"],
    ["localhost", "internal_host"],
    ["api.localhost", "internal_host"],
    ["printer.local", "internal_host"],
    ["svc.internal", "internal_host"],
    ["intranet", "internal_host"],
    ["1.2.3.4", "ip_literal"],
  ];
  for (const [input] of bad) {
    const r = validateDomainPattern(input);
    assert.equal(r.ok, false, `expected reject for ${JSON.stringify(input)}, got ${JSON.stringify(r)}`);
    assert.ok(r.error && r.error.length > 0);
  }
  // Wildcard disallowed for tenant requests
  assert.equal(validateDomainPattern("*.example.com", { allowWildcard: false }).ok, false);
  // Valid inputs
  assert.deepEqual(validateDomainPattern("API.Example.COM.").normalized, "api.example.com");
  assert.deepEqual(validateDomainPattern("*.GitHubUserContent.com").normalized, "*.githubusercontent.com");
  assert.deepEqual(validateDomainPattern("huggingface.co").normalized, "huggingface.co");
});

test("FEAT-20.5: wildcard *.example.com matches subdomains but NOT example.com itself", () => {
  assert.equal(hostMatchesPattern("a.example.com", "*.example.com"), true);
  assert.equal(hostMatchesPattern("a.b.example.com", "*.example.com"), true);
  assert.equal(hostMatchesPattern("example.com", "*.example.com"), false);
  assert.equal(hostMatchesPattern("badexample.com", "*.example.com"), false);
  assert.equal(hostMatchesPattern("example.com", "example.com"), true);
});

test("FEAT-20.5: isInternalIp blocks loopback, RFC1918, CGNAT, metadata, IPv6 ULA/LL/mapped", () => {
  const internal = [
    "127.0.0.1", "127.1.2.3", "0.0.0.0",
    "10.0.0.1", "10.255.255.254",
    "172.16.0.1", "172.31.255.254",
    "192.168.0.1", "192.168.1.36",
    "100.64.0.1", "100.127.255.254",
    "169.254.169.254", "169.254.0.1",
    "224.0.0.1", "255.255.255.255",
    "::", "::1", "fc00::1", "fd12:3456::1", "fe80::1", "ff02::1",
    "::ffff:127.0.0.1", "::ffff:10.0.0.5", "::ffff:169.254.169.254", "::ffff:192.168.1.1",
    "64:ff9b::10.0.0.1",
    "not-an-ip",
  ];
  for (const ip of internal) {
    assert.equal(isInternalIp(ip), true, `expected internal: ${ip}`);
  }
  const pub = ["8.8.8.8", "1.1.1.1", "140.82.121.4", "151.101.0.223", "2606:4700:4700::1111", "::ffff:8.8.8.8"];
  for (const ip of pub) {
    assert.equal(isInternalIp(ip), false, `expected public: ${ip}`);
  }
  assert.equal(isInternalHostname("localhost"), true);
  assert.equal(isInternalHostname("foo.local"), true);
  assert.equal(isInternalHostname("pypi.org"), false);
});

test("FEAT-20.5: evaluateHostPolicy enforces modes, registries, custom, internet, and internal blocks", () => {
  const reg = { mode: "registries", allowlist: effectiveAllowlist({ mode: "registries", domains: [] }) };
  assert.equal(evaluateHostPolicy("pypi.org", reg).allowed, true);
  assert.equal(evaluateHostPolicy("raw.githubusercontent.com", reg).allowed, true);
  assert.deepEqual(evaluateHostPolicy("example.com", reg), { allowed: false, reason: "not-in-list", host: "example.com" });
  assert.deepEqual(evaluateHostPolicy("127.0.0.1", reg), { allowed: false, reason: "internal", host: "127.0.0.1" });
  assert.deepEqual(evaluateHostPolicy("8.8.8.8", reg), { allowed: false, reason: "ip-literal", host: "8.8.8.8" });

  const off = { mode: "none", allowlist: [] };
  assert.deepEqual(evaluateHostPolicy("pypi.org", off), { allowed: false, reason: "network-off", host: "pypi.org" });

  const net = { mode: "internet", allowlist: [] };
  assert.equal(evaluateHostPolicy("example.com", net).allowed, true);
  assert.equal(evaluateHostPolicy("localhost", net).allowed, false);
  assert.equal(evaluateHostPolicy("169.254.169.254", net).allowed, false);
});
