# dev-services Specification

## Purpose

TBD - created by archiving change dev-services-and-debugger-radar. Update Purpose after archive.

## Requirements

### Requirement: Local Dev Services and Debugger Radar (Admin-Only)
The portal SHALL discover listening local dev services, Docker Compose containers, and declarative `.teleharness/services.json` manifests, classify debugger endpoints (including Rust `codelldb`, `lldb-dap`, `lldb-server`, `gdbserver`, `target/debug/*`, and `tokio-console`), redact secrets from process command lines, and expose results exclusively to administrators.

#### Scenario: Admin discovers Rust debugger and live project services without secret leakage
- **GIVEN** an administrator queries `GET /teleharness/api/dev-services?directory=<rust-project>` while a Rust debug binary or `codelldb`/`tokio-console` listener and a `.teleharness/services.json` entry are present
- **WHEN** the server collects listening ports and project manifests
- **THEN** the response returns classified services and debuggers mapped to `<rust-project>` with `ssh -L` and IDE attach snippets, and any tokens/passwords in `cmdline` are redacted

#### Scenario: Tenant receives 403 on Dev Services endpoints
- **GIVEN** a non-admin tenant user calls `GET /teleharness/api/dev-services` or `GET /teleharness/api/dev-services/context`
- **WHEN** the server checks RBAC scope
- **THEN** both requests return HTTP `403` without inspecting host processes
