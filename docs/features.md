# Feature reference

The complete Mailcubby feature list with technical details: SMTP, projects, roles, inbox UI, safe previews, search, API, MCP and retention.

Back to the [README](../README.md).

Mailcubby ships as a single static Go binary (with the React web UI embedded) and a multi-arch Docker image (~9 MB compressed). It runs in two modes:

- **Local mode** (`MAILCUBBY_MODE=local`, default): zero configuration, no login. A drop-in replacement for Mailpit on a developer machine.
- **Server mode** (`MAILCUBBY_MODE=server`): multi-tenant. Projects, per-project SMTP credentials, users, roles (owner, member, viewer), invites and API tokens, so one instance can serve a whole team and its clients without anyone seeing another project's mail.

Typical use case: an agency runs one Mailcubby instance for the staging environments of all its client websites. Each client site gets its own project and SMTP credentials. Developers see every project they belong to; a client gets a read-only login to their own project only, with optional hiding of raw/header technical views.

## Features

- **SMTP server**: PLAIN and LOGIN auth, STARTTLS (`:1025` / `:587`) and optional implicit TLS (`MAILCUBBY_SMTPS_ADDR=:1465`) with automatic certificate hot-reload every 30 s, configurable message size up to 100 MiB (25 MiB default), connection and brute-force limits.
- **Local mode**: any SMTP credentials accepted; the SMTP username auto-creates and selects a project.
- **Server mode**: projects, per-project encrypted SMTP credentials (copy, reveal, rotate, disable), users, invites, roles (`owner`, `member`, `viewer`), audit log, instance admin.
- **Recipient routing**: `anything@<project>.<inbox-domain>` and `<project>+tag@<inbox-domain>`.
- **Fast inbox UI**: three resizable panes, virtualised message list, keyboard-first shortcuts, command palette (`Cmd/Ctrl+K`), realtime updates via SSE, dark and light themes.
- **Multi-language UI**: English (`en`), Portuguese (`pt-PT`, `pt-BR`), Spanish (`es`), French (`fr`) and German (`de`). Matches the browser language by default (`navigator.languages`) with a per-browser override (`mailcubby:locale` in `localStorage`) switchable from Preferences, the header menu, the command palette and public auth pages. Dates, numbers and plurals follow the active locale via `Intl`, and non-English catalogs are lazy-loaded.
- **Safe message views**: strictly sandboxed HTML preview (mobile/tablet/desktop, rotation, zoom, dark mode, opt-in remote images), plain text, syntax-highlighted HTML source and headers, raw source, attachments with inline PDF preview, `.eml` download, envelope/TLS tech details, offline HTML/CSS email-client compatibility reports (`caniemail.com`), and link inspection (always-on offline extraction + opt-in SSRF-hardened active link checking).
- **Full-text search (FTS5)**: diacritic-insensitive search with operators (`from:`, `to:`, `subject:`, `has:attachment`, `has:html`, `has:text`, `before:`, `after:`, `is:unread`, `is:read`, `tag:`, `credential:`, `-` negation).
- **Tags**: manual tags plus automatic tags from the `X-Tags` header (Mailpit compatible) and plus-addressing (`local+tag@domain`).
- **REST API v1 (OpenAPI 3.1)**: personal API tokens (`read`/`write`, optional project scope) and a blocking `/messages/wait` endpoint for automated tests.
- **Built-in MCP server (AI agents)**: stateless, strictly read-only Model Context Protocol (MCP) Streamable HTTP endpoint (`POST /mcp`) with 8 inspection tools (`list_projects`, `list_messages`, `get_message`, `wait_for_message`, `get_message_links`, `get_message_html_check`, `get_message_headers`, `get_message_html`) and copy-paste client snippets for Antigravity, Claude Code, Cursor, and Codex.
- **Retention & quotas**: age, count and size policies per project and globally, instance byte cap, per-project ingest rate limit, automatic orphan blob GC and incremental SQLite vacuum.
- **Integration snippets**: Laravel, Symfony, Node.js (Nodemailer), WordPress (WP Mail SMTP), Django, Rails, `swaks`, and PHP `sendmail_path`.

Planned for later releases: outbound release/relay, spam scoring, webhooks, OIDC/SSO, PostgreSQL, S3 blob storage, POP3, chaos mode, Prometheus metrics. See [What Mailcubby does not do](faq.md#what-mailcubby-does-not-do).
