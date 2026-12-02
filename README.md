<p align="center">
  <img src="docs/assets/logo.svg" width="72" height="72" alt="">
</p>

<h1 align="center">Mailcubby</h1>

<p align="center">
  <strong>Catch every email your app sends, and share the inbox with your whole team.</strong><br>
  A self-hosted email testing server with projects, logins and roles, in one ~9&nbsp;MB Docker image.
</p>

<p align="center">
  <a href="https://github.com/mailcubby/mailcubby/releases"><img alt="Latest release" src="https://img.shields.io/github/v/release/mailcubby/mailcubby?sort=semver"></a>
  <a href="https://github.com/mailcubby/mailcubby/pkgs/container/mailcubby"><img alt="Docker image about 9 MB" src="https://img.shields.io/badge/docker%20image-~9%20MB-2496ED?logo=docker&amp;logoColor=white"></a>
  <a href="https://github.com/mailcubby/mailcubby/actions/workflows/ci.yml"><img alt="CI" src="https://github.com/mailcubby/mailcubby/actions/workflows/ci.yml/badge.svg?branch=main"></a>
  <a href="LICENSE"><img alt="License: PolyForm Shield 1.0.0" src="https://img.shields.io/badge/license-PolyForm%20Shield%201.0.0-0f766e"></a>
</p>

<p align="center">
  <a href="https://mailcubby.dev">Website</a> ·
  <a href="#quick-start">Quick start</a> ·
  <a href="#features">Features</a> ·
  <a href="docs/install.md">Install</a> ·
  <a href="docs/server-mode.md">Team setup</a> ·
  <a href="docs/mcp.md">AI agents (MCP)</a> ·
  <a href="CHANGELOG.md">Changelog</a>
</p>

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/assets/screenshots/inbox-dark.webp">
  <img alt="The Mailcubby inbox: a project's message list next to an order confirmation email shown in the sandboxed HTML preview" src="docs/assets/screenshots/inbox-light.webp">
</picture>

Point your app's SMTP settings at Mailcubby and every email it sends lands in a fast web inbox instead of a real mailbox. Check the HTML, the links, the attachments and the headers, search everything, and wait for messages from your tests. Nothing is ever delivered.

Use it alone on your laptop with zero configuration, or run one shared instance for your whole team and your clients, each project with its own inbox and SMTP credentials.

> **Early release (0.x).** Mailcubby is new, so expect rough edges. Until 1.0.0, configuration, the REST API and the data format may change between minor versions; the [CHANGELOG](CHANGELOG.md) explains each change and how to upgrade. Back up your data before upgrading.

## Quick start

**1. Start Mailcubby** (Docker; ports bound to localhost because local mode has no login):

```sh
docker run --rm \
  -p 127.0.0.1:8025:8025 \
  -p 127.0.0.1:1025:1025 \
  -v mailcubby-data:/data \
  ghcr.io/mailcubby/mailcubby:latest
```

On macOS or Linux you can use Homebrew instead: `brew install mailcubby/tap/mailcubby && brew services start mailcubby`. On Windows, use WinGet (`winget install -e --id Mailcubby.Mailcubby`), Scoop (`scoop bucket add mailcubby https://github.com/mailcubby/scoop-bucket && scoop install mailcubby`) or the `.zip` archive from Releases. See the [install guide](docs/install.md) for loopback-only and background service options.

**2. Send a test email** (any SMTP client works; this one uses `curl`):

```sh
printf 'From: app@example.com\r\nTo: you@example.com\r\nSubject: Hello from Mailcubby\r\n\r\nIt works!\r\n' | curl -sS smtp://localhost:1025 --mail-from app@example.com --mail-rcpt you@example.com -T -
```

**3. Open http://localhost:8025** and there it is.

Now point your app at `localhost:1025`. Any username and password work, and the username becomes the project, so `shop-staging` gets its own inbox automatically. For example, in Laravel's `.env`:

```env
MAIL_MAILER=smtp
MAIL_SCHEME=smtp            # Laravel 10 and older: MAIL_ENCRYPTION=null
MAIL_HOST=localhost
MAIL_PORT=1025
MAIL_USERNAME=shop-staging
MAIL_PASSWORD=dev
```

The app shows copy-paste snippets for Symfony, Node.js, Django, Rails, WordPress, `swaks` and PHP `sendmail_path` too; the common ones are also in [docs/local-mode.md](docs/local-mode.md). Other ways to install (binaries, services, Docker Compose, building from source) are in [docs/install.md](docs/install.md).

> **Warning:** local mode has no authentication. Never expose it to the internet; use [server mode](#local-mode-and-team-mode) for anything shared.

## Why Mailcubby

Mail catchers like Mailpit are excellent for one developer, but they stop at one shared inbox. Mailcubby is built for the day you need more than that:

- **Made for teams and agencies.** One instance, many projects. Each project gets its own SMTP credentials, and users, invites and roles (owner, member, viewer) decide who sees what. A client can get a read-only login to their own project and nothing else.
- **Tiny and easy to run.** A single static binary with the web UI built in, a ~9 MB Docker image, and SQLite storage. No external database, no queue, no Node.js at runtime.
- **Find anything fast.** Full-text search with operators like `from:`, `subject:`, `has:attachment` and `tag:`, plus live updates as mail arrives.
- **Ready for AI agents.** A built-in, read-only [MCP server](docs/mcp.md) lets Claude Code, Cursor, Codex or Antigravity read your test emails while they work.
- **Easy switch from Mailpit.** Same ports, the same `X-Tags` header and a `sendmail` command. See [Migrating from Mailpit](docs/migrating-from-mailpit.md).

| | Mailpit | smtp4dev | Mailtrap (SaaS) | Mailcubby |
|---|---|---|---|---|
| Self-hosted, public source code | Yes (MIT) | Yes | No | Yes (PolyForm Shield) |
| Multiple isolated projects / inboxes | No (tags only) | Mailboxes | Yes | Yes |
| SMTP credentials per project | No | Yes (SMTP users routed to mailboxes) | Yes | Yes |
| Multiple users with logins | Yes, but no separate inboxes per login, no roles | Yes (one users list for SMTP, IMAP and web) | Yes (Team plan+) | Yes |
| Per-project roles (owner / member / viewer) | No | No | Yes | Yes |
| Client-safe read-only view | No | No | Partly | Yes |

Competitor cells verified on 2026-12-02 against [Mailpit passwords](https://mailpit.axllent.org/docs/configuration/passwords/), Mailpit issues [#86](https://github.com/axllent/mailpit/issues/86), [#115](https://github.com/axllent/mailpit/issues/115) and [#128](https://github.com/axllent/mailpit/issues/128), and the [smtp4dev README and configuration](https://github.com/rnwood/smtp4dev).

## A closer look

<table>
  <tr>
    <td width="50%" valign="top">
      <picture>
        <source media="(prefers-color-scheme: dark)" srcset="docs/assets/screenshots/projects-dark.webp">
        <img alt="Projects overview with one card per project, showing message counts and activity" src="docs/assets/screenshots/projects-light.webp">
      </picture>
      <p align="center"><b>One inbox per project</b><br>Each app or client gets its own inbox and SMTP credentials.</p>
    </td>
    <td width="50%" valign="top">
      <picture>
        <source media="(prefers-color-scheme: dark)" srcset="docs/assets/screenshots/html-check-dark.webp">
        <img alt="HTML check tab showing an 84% compatibility score across 18 email clients and the features that need attention" src="docs/assets/screenshots/html-check-light.webp">
      </picture>
      <p align="center"><b>HTML check</b><br>See which email clients support your HTML and CSS, offline.</p>
    </td>
  </tr>
</table>

## Features

- **Safe previews.** HTML is shown in a strictly sandboxed frame, with desktop, tablet and mobile sizes, zoom, an email dark mode and opt-in remote images.
- **Every detail of a message.** Plain text, highlighted HTML source, headers, raw source, attachments with inline PDF preview, `.eml` download, and envelope and TLS details.
- **HTML and link checks.** An offline email-client compatibility report (from caniemail.com data) and a link inspector, with optional live link checking.
- **Search and tags.** Full-text search with operators, manual tags, and automatic tags from `X-Tags` headers and plus-addressing (`orders+urgent@…`).
- **Keyboard first.** Shortcuts for everything, a command palette (`Cmd/Ctrl+K`), live updates, and light and dark themes.
- **Multi-language UI.** Available in English, Portuguese (Portugal & Brazil), Spanish, French and German — follows your browser language by default, with an override saved in your browser from Preferences, the header menu, the command palette and sign-in pages.
- **Teams.** Projects, per-project SMTP credentials (copy, reveal, rotate), users, invites, roles, a client-friendly viewer role, an audit log and instance admin.
- **For your tests.** A REST API with personal API tokens and an endpoint that waits for a matching email, so tests don't need to poll.
- **AI agents.** A read-only MCP endpoint with 8 tools to list, search, wait for and inspect messages.
- **Housekeeping.** Retention by age, count and size, per-project quotas and rate limits.
- **Runs anywhere.** Docker (`amd64` and `arm64`), Homebrew, WinGet, Scoop, or a single binary for Linux, macOS and Windows.

The [feature reference](docs/features.md) lists everything in detail, including recipient routing, SMTP and TLS options and search operators.

## Use it in your tests

Wait for an email instead of polling. This call blocks until a matching message arrives (or the timeout passes) and returns it as JSON:

```sh
curl -sS "http://localhost:8025/api/v1/projects/default/messages/wait?query=subject:hello&timeout=30s"
```

Start it, then send the quick-start email again. A few details:

- **Project:** use the one your app sends to (`default` when it sends without a username, `shop-staging` in the example above). The project must already exist.
- **Timeout:** if nothing matches in time you get `204 No Content`.
- **Earlier mail:** only messages that arrive after the call count. Pass `since=` with an RFC 3339 time or a message ID so a fast email is not missed.
- **Server mode:** add `-H "Authorization: Bearer $MAILCUBBY_TOKEN"` with a personal API token.

The full API is described by the OpenAPI document served at `/api/v1/openapi.yaml`.

## Local mode and team mode

**Local mode** is the default. No login and no setup: run it, send mail, open the browser. The SMTP username picks (and creates) the project, so several apps on one laptop stay separate. It's the mode you get with the quick start above. Details: [docs/local-mode.md](docs/local-mode.md).

**Team (server) mode:** set `MAILCUBBY_MODE=server` to share one instance with your team and clients. You get sign-in, projects with their own SMTP credentials, invites, roles and an audit log, with SMTP over TLS and HTTPS through a reverse proxy. A ready-made Docker Compose setup with Caddy and automatic certificates is in `deploy/`. Step-by-step guide: [docs/server-mode.md](docs/server-mode.md).

## AI agents (MCP)

Mailcubby includes a read-only [Model Context Protocol](https://modelcontextprotocol.io/) server at `/mcp`, so a coding agent can check the emails your app just sent. In local mode it's on by default. For Claude Code, add this to `.mcp.json`:

```json
{
  "mcpServers": {
    "mailcubby": {
      "type": "http",
      "url": "http://localhost:8025/mcp"
    }
  }
}
```

Configurations for Cursor, Codex and Antigravity, and for server mode with an API token, are in [docs/mcp.md](docs/mcp.md) and in the app under **Project settings > API**.

## Documentation

| Guide | What's inside |
|---|---|
| [Getting started](docs/getting-started.md) | Run Mailcubby, send a first email and point your app at it in five minutes |
| [Feature reference](docs/features.md) | Everything Mailcubby does, in detail |
| [Install](docs/install.md) | Homebrew, Docker, binaries, running as a service, building from source |
| [Local mode](docs/local-mode.md) | Framework snippets, reaching Mailcubby from containers, waiting for emails in tests |
| [Server mode](docs/server-mode.md) | Team setup with Docker Compose and Caddy, reverse proxies (Caddy, Traefik, nginx) |
| [Projects, users and roles](docs/projects-and-users.md) | Projects, owner/member/viewer roles, invites, the client view, audit log and instance admin |
| [SMTP settings](docs/smtp-settings.md) | Ports, TLS, AUTH, routing rules, limits, error replies and framework snippets |
| [Configuration and CLI](docs/configuration.md) | Environment variables and `mailcubby` subcommands |
| [Backups and upgrades](docs/operations.md) | Online backups, restore, the app key, upgrades |
| [MCP server](docs/mcp.md) | Setup for Claude Code, Cursor, Codex and Antigravity |
| [Migrating from Mailpit](docs/migrating-from-mailpit.md) | What maps to what |
| [FAQ](docs/faq.md) | Licence, security of previews, storage, languages and what Mailcubby does not do |

Deeper material: [specification](docs/SPEC.md), [architecture](docs/ARCHITECTURE.md), [UI design](docs/UI.md), [implementation plan](docs/PLAN.md) and [decision records](docs/decisions/).

Planned for later releases: outbound release/relay, spam scoring, webhooks, OIDC/SSO, PostgreSQL, S3 blob storage, POP3, chaos mode and Prometheus metrics.

## Contributing

Bug reports, ideas and pull requests are welcome. Start with [CONTRIBUTING.md](CONTRIBUTING.md); for anything larger than a small fix, please open an issue first. Found a security problem? Please report it privately, as described in [SECURITY.md](SECURITY.md).

## Credits

Mailcubby is designed and developed by [Fábio Ferreira](https://x.com/fabiomlferreira) at [NOOP](https://noop.pt).

## License

PolyForm Shield 1.0.0. Copyright (c) 2026 NOOP. See [LICENSE](LICENSE).

Mailcubby is source-available, not OSI open source. You may use it for free, including commercially (for example to test your clients' or your company's email), run it for your team or clients, read and modify the code, and fork it. You may not use the code to offer a product or service that competes with Mailcubby, such as reselling it or a modified version as an email testing product or hosted service. For other uses, contact NOOP at [info@mailcubby.dev](mailto:info@mailcubby.dev).
