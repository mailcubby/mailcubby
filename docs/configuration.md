# Configuration and CLI

Every `MAILCUBBY_*` environment variable with its default, and every `mailcubby` subcommand: modes, HTTP, SMTP, retention, features and the CLI.

Back to the [README](../README.md).

All configuration is via `MAILCUBBY_*` environment variables; there is no config file. [`.env.example`](https://github.com/mailcubby/mailcubby/blob/main/.env.example) is a commented template. An invalid value stops startup with an error naming the variable.

Value syntax:

- **Durations:** Go syntax (`90s`, `15m`, `24h`) plus `d` for days (`30d`).
- **Sizes:** bytes, or a number with `KB`, `MB`, `GB` (powers of 1000) or `KiB`, `MiB`, `GiB` (powers of 1024).
- **Rates:** `<n>/<window>`, where the window is `s`, `m`, `h` or a duration (`600/m`, `10/15m`). `0` disables a rate limit where stated.
- **Booleans:** `true`/`false`/`1`/`0`.
- **Secrets:** `MAILCUBBY_APP_KEY` and `MAILCUBBY_ADMIN_PASSWORD` also accept `<NAME>_FILE`, a path to a file whose trimmed content is the value.

The web UI language (English, Portuguese for Portugal and Brazil, Spanish, French, German) is a per-browser preference chosen in the UI, not a server variable.

## General

| Variable | Default | Description |
|---|---|---|
| `MAILCUBBY_MODE` | `local` | `local` (no login) or `server` (multi-tenant with login). A data directory that has users (used in server mode) refuses to start unless `MAILCUBBY_MODE` is set explicitly. |
| `MAILCUBBY_DATA_DIR` | `/data` (Docker), `./data` (binary) | SQLite database (`app.db`), blobs, local `app.key`. |
| `MAILCUBBY_BASE_URL` | (empty) | Public URL of the web UI, e.g. `https://mail.example.com`. Required in server mode. Used for invite links, the cookie `Secure` flag and Origin checks. |
| `MAILCUBBY_APP_KEY` | (empty) | 32-byte base64 key encrypting SMTP secrets (`_FILE` supported). Required in server mode; local mode generates `app.key` in the data directory. Create one with `mailcubby keygen`. |
| `MAILCUBBY_INSTANCE_NAME` | `Mailcubby` | Shown in the UI title. |
| `MAILCUBBY_DEFAULT_PROJECT` | `default` | Local mode: project for mail sent without SMTP AUTH that does not match recipient routing. |
| `MAILCUBBY_INBOX_DOMAIN` | (empty) | Enables recipient routing, e.g. `inbox.example.com`. |
| `MAILCUBBY_LOG_LEVEL` | `info` | `debug`, `info`, `warn` or `error`. |
| `MAILCUBBY_LOG_FORMAT` | `text` | `text` or `json`. |
| `MAILCUBBY_ADMIN_EMAIL` | (empty) | Server mode: creates the first admin at startup instead of the setup wizard. Ignored once users exist. |
| `MAILCUBBY_ADMIN_PASSWORD` | (empty) | Password for that admin (`_FILE` supported). Set together with `MAILCUBBY_ADMIN_EMAIL`. |
| `MAILCUBBY_SENDMAIL_SMTP` | `localhost:1025` | SMTP address used by the `mailcubby sendmail` client subcommand only. |

## HTTP

| Variable | Default | Description |
|---|---|---|
| `MAILCUBBY_HTTP_ADDR` | `:8025` | Web UI and REST API listen address. |
| `MAILCUBBY_TRUSTED_PROXIES` | (empty) | Comma-separated proxy CIDRs trusted for `X-Forwarded-For` / `X-Forwarded-Proto`. Restrict it to your reverse proxy's IP or subnet. |
| `MAILCUBBY_SESSION_TTL` | `30d` | Absolute session lifetime (server mode). |
| `MAILCUBBY_SESSION_IDLE_TIMEOUT` | `7d` | Session idle timeout (server mode). |
| `MAILCUBBY_INVITE_TTL` | `7d` | Invite link expiry. |
| `MAILCUBBY_HSTS` | `true` | Send HSTS when `MAILCUBBY_BASE_URL` is `https`. |
| `MAILCUBBY_LOGIN_RATE_LIMIT` | `10/15m` | Failed sign-ins per IP and email before `429`. |
| `MAILCUBBY_API_RATE_LIMIT` | `1200/m` | Requests per API token or session (server mode only; covers `/api/v1/*` and `/mcp`). |
| `MAILCUBBY_API_WAIT_MAX_TIMEOUT` | `120s` | Maximum `timeout` for `GET /messages/wait`. |
| `MAILCUBBY_SSE_MAX_CONNECTIONS_PER_USER` | `10` | Concurrent live-update (SSE) streams per user or token; the oldest is closed when exceeded. |

## SMTP

| Variable | Default | Description |
|---|---|---|
| `MAILCUBBY_SMTP_ADDR` | `:1025` | SMTP listen address (STARTTLS if a certificate is configured). |
| `MAILCUBBY_SMTPS_ADDR` | (empty) | Optional implicit TLS listen address (e.g. `:1465`). Requires TLS cert and key. |
| `MAILCUBBY_SMTP_TLS_CERT` / `_KEY` | (empty) | PEM files for STARTTLS and SMTPS; reloaded within 30 s when they change. Server mode requires them unless `MAILCUBBY_SMTP_ALLOW_INSECURE_AUTH=true`. |
| `MAILCUBBY_SMTP_ALLOW_INSECURE_AUTH` | `true` (local), `false` (server) | Allow SMTP AUTH over plaintext connections. |
| `MAILCUBBY_SMTP_HOSTNAME` | `mailcubby` | Name in the SMTP greeting. |
| `MAILCUBBY_SMTP_PUBLIC_HOST` | host of `MAILCUBBY_BASE_URL`, else `localhost` | SMTP host shown in connection info and snippets. |
| `MAILCUBBY_SMTP_PUBLIC_PORT` | `587` (server), the port of `MAILCUBBY_SMTP_ADDR` (local) | SMTP port shown in connection info and snippets. Set it in local mode only when clients reach SMTP on another port (for example a Docker port mapping). |
| `MAILCUBBY_SMTP_MAX_MESSAGE_BYTES` | `25MiB` | Max accepted message size (up to `100MiB`). |
| `MAILCUBBY_SMTP_MAX_RECIPIENTS` | `100` | Recipients per message. |
| `MAILCUBBY_SMTP_MAX_CONNECTIONS` | `200` | Total concurrent SMTP connections. |
| `MAILCUBBY_SMTP_MAX_CONNECTIONS_PER_IP` | `20` | Concurrent SMTP connections per client IP. |
| `MAILCUBBY_SMTP_TIMEOUT` | `60s` | SMTP read and write timeout. |
| `MAILCUBBY_SMTP_AUTH_MAX_FAILURES` | `5` | Server mode: failed AUTH attempts per (client IP, username) within `MAILCUBBY_SMTP_AUTH_LOCKOUT` before that pair gets `454` until the window passes; an IP is locked for all usernames after 5x this many. Restarting clears lockouts. |
| `MAILCUBBY_SMTP_AUTH_LOCKOUT` | `15m` | Lockout window and duration. |
| `MAILCUBBY_SMTP_RATE_LIMIT` | `600/m` | Messages per project (`0` disables). |

## Retention and storage

| Variable | Default | Description |
|---|---|---|
| `MAILCUBBY_RETENTION_MAX_AGE` | `30d` | Default per-project age retention (`0` disables). |
| `MAILCUBBY_RETENTION_MAX_MESSAGES` | `5000` | Default per-project message cap (`0` disables). |
| `MAILCUBBY_RETENTION_MAX_BYTES` | `1GiB` | Default per-project raw size cap (`0` disables). |
| `MAILCUBBY_RETENTION_INTERVAL` | `5m` | How often the retention sweeper runs. |
| `MAILCUBBY_INSTANCE_MAX_BYTES` | `0` | Hard cap for all stored raw bytes; SMTP replies `452` above it (`0` is unlimited). |
| `MAILCUBBY_AUDIT_RETENTION` | `180d` | Audit log entries older than this are deleted. |
| `MAILCUBBY_ZSTD_LEVEL` | `3` | Blob compression level, `1` (fastest) to `19`. |

## Features

| Variable | Default | Description |
|---|---|---|
| `MAILCUBBY_RENDER_REMOTE_IMAGES` | `opt-in` | `opt-in` (remote images blocked, with a per-message toggle) or `off` (no toggle). |
| `MAILCUBBY_RENDER_INLINE_PDF` | `true` | Enable inline PDF preview via `/render/{project}/{id}/attachments/{attachment_id}` (`false` falls back to download-only). |
| `MAILCUBBY_LINK_CHECK_ENABLED` | `true` (local), `false` (server) | Enable opt-in SSRF-hardened active link checking (`POST .../links/check`). Offline link extraction (`GET .../links`) is always enabled. |
| `MAILCUBBY_LINK_CHECK_TIMEOUT` | `5s` | Per-URL timeout for active link checks (max `30s`). |
| `MAILCUBBY_LINK_CHECK_MAX_LINKS` | `50` | Maximum unique URLs checked per request (`1`–`200`). |
| `MAILCUBBY_LINK_CHECK_ALLOWED_PORTS` | `80,443` | Comma-separated TCP ports allowed for active link checks. |
| `MAILCUBBY_LINK_CHECK_ALLOW_CIDRS` | (empty) | Comma-separated CIDRs exempted from the link checker's private/local IP denylist (for explicit staging subnets). |
| `MAILCUBBY_MCP_ENABLED` | `true` (local), `false` (server) | Enable the read-only MCP Streamable HTTP endpoint at `POST /mcp` for AI coding agents. |

## CLI subcommands

| Command | Description |
|---|---|
| `mailcubby serve` | Run SMTP, HTTP and background workers (default subcommand). `serve --help` lists the common variables. |
| `mailcubby version` | Print version, commit and build date. |
| `mailcubby keygen` | Generate a new 32-byte base64 `MAILCUBBY_APP_KEY`. |
| `mailcubby healthcheck [--url]` | Exit 0 if `/readyz` returns 200 within 2 s (used by Docker `HEALTHCHECK`). |
| `mailcubby migrate status` | Display applied and pending database migrations. Migrations run automatically on `serve`. |
| `mailcubby backup --out <path\|-> [--data-dir path] [--overwrite]` | Create a consistent online SQLite backup of `app.db` (file or stdout). |
| `mailcubby admin create-user --email --name [--admin]` | Create a user and print a one-time invite link. |
| `mailcubby admin list-users` | List all users (ID, email, name, flags, project count, status). |
| `mailcubby admin enable-user --email` | Re-enable a disabled user. |
| `mailcubby admin reset-password --email` | Print a one-time 1-hour password reset link. |
| `mailcubby sendmail [-t] [-f from] [--smtp host:port] [--user u --password p] [to...]` | Submit an email from stdin over SMTP. |
