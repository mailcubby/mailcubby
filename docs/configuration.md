# Configuration and CLI

Back to the [README](../README.md).

All configuration is via `MAILCUBBY_*` environment variables (see `.env.example` for a commented template and [SPEC section 9](SPEC.md#9-configuration) for the full reference). Secret variables also accept `<NAME>_FILE`.

| Variable | Default | Description |
|---|---|---|
| `MAILCUBBY_MODE` | `local` | `local` (no login) or `server` (multi-tenant with login). A data directory that has users (used in server mode) refuses to start unless `MAILCUBBY_MODE` is set explicitly. |
| `MAILCUBBY_DATA_DIR` | `/data` (Docker), `./data` (binary) | SQLite database (`app.db`), blobs, local `app.key`. |
| `MAILCUBBY_BASE_URL` | (empty) | Public URL of the web UI. Required in server mode. |
| `MAILCUBBY_APP_KEY` | (empty) | 32-byte base64 key encrypting SMTP secrets (`_FILE` supported). Required in server mode. |
| `MAILCUBBY_HTTP_ADDR` | `:8025` | Web UI and REST API listen address. |
| `MAILCUBBY_SMTP_ADDR` | `:1025` | SMTP listen address (STARTTLS if cert configured). In local mode the UI snippets and `/api/v1/meta` announce this port. |
| `MAILCUBBY_SMTPS_ADDR` | (empty) | Optional implicit TLS listen address (e.g. `:1465`). Requires TLS cert and key. |
| `MAILCUBBY_SMTP_TLS_CERT` / `_KEY` | (empty) | PEM files for STARTTLS and SMTPS; hot-reloaded every 30 s when modified. |
| `MAILCUBBY_INBOX_DOMAIN` | (empty) | Enables recipient routing, e.g. `inbox.example.com`. |
| `MAILCUBBY_TRUSTED_PROXIES` | (empty) | Comma-separated proxy CIDRs trusted for `X-Forwarded-For`. |
| `MAILCUBBY_SMTP_MAX_MESSAGE_BYTES` | `25MiB` | Max accepted message size (up to `100MiB`). |
| `MAILCUBBY_SMTP_AUTH_MAX_FAILURES` | `5` | Server mode: failed AUTH attempts per (client IP, username) within `MAILCUBBY_SMTP_AUTH_LOCKOUT` before that pair gets `454` until the window passes; an IP is locked for all usernames after 5x this many. Restarting clears lockouts. |
| `MAILCUBBY_SMTP_AUTH_LOCKOUT` | `15m` | Lockout window and duration. |
| `MAILCUBBY_RETENTION_MAX_AGE` | `30d` | Default per-project age retention (`0` disables). |
| `MAILCUBBY_RETENTION_MAX_MESSAGES` | `5000` | Default per-project message cap (`0` disables). |
| `MAILCUBBY_RETENTION_MAX_BYTES` | `1GiB` | Default per-project raw size cap (`0` disables). |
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
| `mailcubby serve` | Run SMTP, HTTP and background workers (default subcommand). |
| `mailcubby version` | Print version, commit and build date. |
| `mailcubby keygen` | Generate a new 32-byte base64 `MAILCUBBY_APP_KEY`. |
| `mailcubby healthcheck [--url]` | Exit 0 if `/readyz` returns 200 within 2 s (used by Docker `HEALTHCHECK`). |
| `mailcubby migrate status` | Display applied and pending database migrations. |
| `mailcubby backup --out <path\|-> [--data-dir path] [--overwrite]` | Create a consistent online SQLite backup of `app.db` (file or stdout). |
| `mailcubby admin create-user --email --name [--admin]` | Create a user and print a one-time invite link. |
| `mailcubby admin reset-password --email` | Print a one-time 1-hour password reset link. |
| `mailcubby sendmail [-t] [-f from] [--smtp host:port] [--user u --password p] [to...]` | Submit an email from stdin over SMTP. |
