# Security Policy

## Supported Versions

| Version | Supported          |
| ------- | ------------------ |
| 0.1.x   | :white_check_mark: |

Only the latest minor release receives security fixes.

## Reporting a Vulnerability

**Do not open a public issue for security vulnerabilities.**

Report privately via [GitHub Security Advisories](https://github.com/Taiizor/labrats/security/advisories/new)
(preferred, private by default), or a direct message to the maintainer.

Include a description, the affected component (CLI, daemon, a driver, the report, `labrats auto`, the
GitHub Action), steps to reproduce or a proof of concept, and the potential impact.

You can expect an initial response within 7 days. Once a fix is available, we will publish a GitHub Security
Advisory and credit the reporter (unless anonymity is requested).

## What labrats does to stay safe

- **Daemon:** listens on `127.0.0.1` only, refuses requests that carry an `Origin` header (web pages), and
  requires a random per-run token stored in `.labrats/daemon.json`, which only your account can read (mode
  0600; on Windows an access list with your account alone). Login files from `auth save` are kept the same way.
- **Navigation allowlist:** rats only navigate to the run's host, `localhost` and hosts passed with
  `--allow-host`.
- **Submissions:** with the default driver, POST/PUT/PATCH/DELETE requests to non-local hosts are blocked
  unless the run was started with `--allow-submit`. The browser-mcp driver cannot block them and refuses
  non-local sites without `--allow-submit`.
- **browser-mcp bridge:** labrats authenticates with the mutual HMAC handshake and sends nothing to a
  process that cannot prove it holds the bridge token.
- **Local data:** runs, screenshots, traces and login files stay in `.labrats/`, which labrats keeps out of
  git (`runs/`, `auth/`, daemon files).

## Things to know as a user

- `--storage-state` / `auth save` files contain session cookies. Use a test account and keep them private.
- Screenshots and traces record what the rats saw and typed. Review them before sharing a report.
- `labrats auto` sends page text and screenshots to the Claude API.
- On a real site, rats click and type for real. Prefer staging, and never `--allow-submit` on production
  without meaning it.
