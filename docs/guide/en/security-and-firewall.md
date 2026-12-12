---
title: Skill & MCP Firewall, OS sandbox, and egress security
nav: Security & Firewall
summary: Protect your machine with the 16-rule Skill & MCP Security Firewall, SHA-256 lockfile rug-pull detection, tenant OS sandbox, egress proxy, Memory Guard, and 11/11 selftest.
who: Users can inspect their own security summary; Firewall enforcement, lockfile approval, egress rules, Memory Guard, and sandbox selftests are admin-only.
where: ["{{ui:common.settings > settings.section.mcp > firewall.tabFirewall}} | #/settings/mcp", "{{ui:common.settings > settings.section.security}} | #/settings/security"]
keywords: [security, firewall, 16 rules, bidi, prompt injection, rug-pull, lockfile, sha-256, taint mode, sandbox, macos, seatbelt, docker, appcontainer, egress proxy, memory guard, selftest, audit]
related: [mcp-control-plane, supervisor-and-github-agents, users-and-systemd]
---

Teleharness runs real coding CLIs with real shell access. Two complementary defense layers protect your machine: the **{{ui:firewall.title}}** against malicious skills/MCP definitions/triggers, and the **Tenant Security Sandbox** for shared multi-user portals.

## 16-rule Skill & MCP Security Firewall

Open {{ui:common.settings > settings.section.mcp}} (`#/settings/mcp`) → **{{ui:firewall.tabFirewall}}** and click **{{ui:firewall.scanBtn}}**:

- **16 static AST & pattern rules:** detects invisible Unicode BiDi / Tags / zero-width smuggling, prompt injection overrides, `curl | sh` / base64 remote execution, credential and `.env` harvesting, dangerous MCP transports, and suspicious command patterns.
- **SHA-256 lockfile rug-pull detection:** approved skills and MCP configs are pinned in an atomic `0600` lockfile; silent upstream tampering triggers an immediate lockfile mismatch alert.
- **Fail-closed MCP sync gate:** [MCP Control Plane](mcp-control-plane.md) refuses to write flagged configs unless explicitly reviewed.
- **External trigger Taint Mode:** untrusted GitHub payloads require human approval before `command` or `pull_request` pipeline steps run.

![Skill and MCP Security Firewall showing scan results and 16 static rules](screenshot:desktop-light-firewall)

## OS sandbox, egress proxy, Memory Guard, and 11/11 selftest

Open {{ui:common.settings > settings.section.security}} (`#/settings/security`) to manage shared-portal defenses:

- **Tenant OS sandbox:** fail-closed per-user isolation supporting four engines (`linux-docker` via per-user runner, `macos-docker` when Docker is available, `macos-seatbelt` via `/usr/bin/sandbox-exec -f ops/sandbox/macos/tenant.sb`, and `win32-appcontainer`). If no engine is available on the host, non-admin command execution fails closed (`no_engine`).
- **Host egress proxy:** inspect outbound domain requests from sandboxed sessions and approve or deny domains interactively.
- **Memory Guard:** protects critical agent instruction files (`AGENTS.md`, `CLAUDE.md`, rules) from silent unauthorized modification.
- **11-probe sandbox selftest & audit journal:** run the built-in 11/11 verification suite on demand and inspect the secret-redacted security audit log.

![Security settings screen with OS sandbox, egress proxy, and 11/11 selftest](screenshot:desktop-light-security)

See [`SECURITY.md`](../../../SECURITY.md) for the full threat model and vulnerability reporting policy.
