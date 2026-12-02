# Migrating from Mailpit

What maps to what when you switch from Mailpit to Mailcubby: ports, X-Tags, projects, PHP sendmail_path, team access and the REST API.

Back to the [README](../README.md).

Mailcubby's local mode is designed as a drop-in replacement for Mailpit with multi-project support:

| Area | Mailpit | Mailcubby |
|---|---|---|
| **Default ports** | SMTP `1025`, HTTP `8025` | Identical: SMTP `1025`, HTTP `8025`. |
| **Tags (`X-Tags`)** | Comma-separated `X-Tags` header | Supported identically, plus automatic plus-addressing tags (`orders+urgent@domain`). |
| **Multiple projects** | Single inbox (tags only) | In local mode, pass any SMTP username (`MAIL_USERNAME=shop-staging`) to route into an isolated, auto-created project. Mail without AUTH goes to `default`. |
| **PHP `sendmail_path`** | `mailpit sendmail -S localhost:1025` | `mailcubby sendmail -t --smtp localhost:1025` (or set `MAILCUBBY_SENDMAIL_SMTP`). Accepts and ignores standard sendmail flags (`-i`, `-oi`, `-odi`, `-bm`, `-F`). |
| **Team / client staging** | Multiple logins share one mailbox, no roles | Switch to `MAILCUBBY_MODE=server` for isolated projects, per-project SMTP credentials, users, invites, and read-only client viewers. |
| **REST API** | Mailpit `/api/v1/*` | Mailcubby's own OpenAPI 3.1 API (`/api/v1/openapi.yaml`), including `GET /api/v1/projects/{project}/messages/wait` for tests. |

Example PHP `php.ini` migration:

```ini
; Before (Mailpit):
; sendmail_path = "/usr/local/bin/mailpit sendmail -S localhost:1025"

; After (Mailcubby, routing to project "shop-staging" in local mode):
sendmail_path = "/usr/local/bin/mailcubby sendmail -t --smtp localhost:1025 --user shop-staging --password local"
```
