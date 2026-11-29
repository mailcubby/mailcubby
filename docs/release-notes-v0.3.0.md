# Mailcubby v0.3.0

**Mailcubby v0.3.0** adds a built-in, stateless, **strictly read-only Model Context Protocol (MCP) Streamable HTTP endpoint** (`POST /mcp`) so AI coding agents can inspect captured emails, wait for deliveries live, extract links offline, check HTML/CSS email-client compatibility, and debug headers or raw HTML templates directly from Mailcubby — alongside copy-paste MCP client setup snippets in **Project settings > API** for **Antigravity**, **Claude Code**, **Cursor**, and **Codex**.

This release ships with **zero new Go or npm dependencies** and **zero SQLite schema migrations**: existing `v0.2.0` data directories upgrade directly without migration steps. Back up your data directory before upgrading (see [Upgrading](#upgrading)).

Mailcubby is source-available under the [PolyForm Shield License 1.0.0](https://polyformproject.org/licenses/shield/1.0.0): free to use, including commercially, but not to build a competing product.

## Highlights

### MCP Server for AI Agents

- **Built-in read-only MCP Streamable HTTP endpoint ([ADR 0011](https://github.com/mailcubby/mailcubby/blob/v0.3.0/docs/decisions/0011-mcp-streamable-http.md), FR-125, [#34](https://github.com/mailcubby/mailcubby/pull/34), [#35](https://github.com/mailcubby/mailcubby/pull/35))**:
  - Stateless JSON-RPC 2.0 server at `POST /mcp` implemented exclusively with the Go standard library (`net/http`, `encoding/json`), supporting MCP protocol revisions `2025-11-25`, `2025-06-18`, and `2025-03-26`.
  - Enforces strict transport validation (`Content-Type: application/json`, `Accept`, `MCP-Protocol-Version`, `64 KiB` request body cap, `256 KiB` response cap, JSON-RPC batching rejection, `405 Method Not Allowed` with `Allow: POST` on `GET`/`DELETE`, `Cache-Control: private, no-store`) and exposes `features.mcp` in `GET /api/v1/meta`.
- **8 read-only MCP tools ([#34](https://github.com/mailcubby/mailcubby/pull/34), [#35](https://github.com/mailcubby/mailcubby/pull/35))**:
  - `list_projects` — list accessible projects, roles, and message counters (respecting membership and project-scoped tokens).
  - `list_messages` — list or search messages with Mailcubby's full FTS5 query and operator syntax (`query`, `tag`, `limit`, `cursor`).
  - `get_message` — read message metadata, bounded UTF-8-safe plain-text body, and attachment metadata (never marks messages seen, never returns raw HTML by default, omits `envelope.auth_user` for API tokens, and respects `viewer_hide_technical`).
  - `wait_for_message` — wait live on the event bus for a matching email without polling (up to `min(60s, MAILCUBBY_API_WAIT_MAX_TIMEOUT)`, 4-per-principal / 16-global concurrency cap, and immediate clean exit on shutdown).
  - `get_message_links` — strictly offline link extraction (never triggers active HTTP link checks, even when `MAILCUBBY_LINK_CHECK_ENABLED=true`, capped at 200 links).
  - `get_message_html_check` — offline `caniemail.com` HTML/CSS email-client compatibility report with `only_issues` and `client_family` filters.
  - `get_message_headers` — ordered RFC 5322 headers with optional case-insensitive header name filter (capped at 64 KiB).
  - `get_message_html` — bounded raw HTML part returned as plain text for template debugging (never rendered or executed).
- **Mode-aware toggle & security (`MAILCUBBY_MCP_ENABLED`, [#34](https://github.com/mailcubby/mailcubby/pull/34), [#35](https://github.com/mailcubby/mailcubby/pull/35))**:
  - **Local mode**: enabled by default (`MAILCUBBY_MCP_ENABLED=true`) for zero-config access at `http://localhost:8025/mcp`, hardened with strict loopback/`MAILCUBBY_BASE_URL` `Host`, `Origin`, and `Sec-Fetch-Site` anti-DNS-rebinding defenses (`403` on violations).
  - **Server mode**: disabled by default (`MAILCUBBY_MCP_ENABLED=false`) as an explicit opt-in; accepts **Bearer personal API tokens only** (`PermMCP`, rejecting browser session cookies with `403` and unauthenticated callers with `401` + `WWW-Authenticate: Bearer realm="mailcubby"`), enforcing full FR-050/FR-066 RBAC, `viewer_hide_technical`, tenant isolation (`404`-equivalent non-disclosure), and `MAILCUBBY_API_RATE_LIMIT`.
  - **Prompt-injection & logging defenses**: `initialize` security `instructions`, `"untrusted_content": true` and `"notice"` wrappers on email-derived tool outputs, strict size/item caps, zero write tools, zero outbound network calls, and zero tokens, search queries, or email bodies in structured logs.
- **MCP setup snippets UI & documentation ([#36](https://github.com/mailcubby/mailcubby/pull/36))**:
  - New **MCP server (AI agents)** card under **Project settings > API** showing the `/mcp` endpoint URL with copy button, `Enabled`/`Disabled` status badge, a quiet `MAILCUBBY_MCP_ENABLED=true` info banner when disabled, and copy-paste client configurations for **Antigravity**, **Claude Code**, **Cursor**, and **Codex** (local and server modes, referencing `$MAILCUBBY_TOKEN` / `bearer_token_env_var` without hardcoded secrets and recommending a `read`-scope token), mirrored in the [README](https://github.com/mailcubby/mailcubby/blob/v0.3.0/README.md#mcp-server-ai-agents).

### Included Pull Requests

- [#34](https://github.com/mailcubby/mailcubby/pull/34) — MCP Streamable HTTP transport, `MAILCUBBY_MCP_ENABLED`, DNS-rebinding/Origin/Bearer RBAC security, and core tools (`list_projects`, `list_messages`, `get_message`)
- [#35](https://github.com/mailcubby/mailcubby/pull/35) — `wait_for_message` and offline inspection tools (`get_message_links`, `get_message_html_check`, `get_message_headers`, `get_message_html`), security hardening, FR-125, and threat model docs
- [#36](https://github.com/mailcubby/mailcubby/pull/36) — MCP setup snippets UI card in Project settings > API (Antigravity, Claude Code, Cursor, Codex), README docs, and Playwright/axe E2E coverage

## Upgrading

1. Back up your data directory first (online via `mailcubby backup --out <path|->` plus `blobs/`, or offline while stopped).
2. Pull the new container image (`ghcr.io/mailcubby/mailcubby:0.3.0` or `:latest`), upgrade via Homebrew (`brew upgrade mailcubby && brew services restart mailcubby`), or replace the standalone binary.
3. Restart Mailcubby. Direct upgrade from `v0.2.0` requires no schema migrations or configuration changes.
4. In **local mode**, the read-only MCP endpoint at `http://localhost:8025/mcp` is enabled automatically (set `MAILCUBBY_MCP_ENABLED=false` to disable it). In **server mode**, MCP is disabled by default; set `MAILCUBBY_MCP_ENABLED=true` to opt in and create a `read`-scope personal API token under **Account > API tokens**.

## Quick Start

### Local mode (Docker)

Local mode has no authentication, so bind its ports to `127.0.0.1`:

```sh
docker run --rm \
  -p 127.0.0.1:8025:8025 \
  -p 127.0.0.1:1025:1025 \
  -v mailcubby-data:/data \
  ghcr.io/mailcubby/mailcubby:0.3.0
```

Open `http://localhost:8025` and point your app's SMTP host to `localhost:1025`.

### Server mode (Docker Compose + Caddy)

Point a DNS record for your hostname (e.g. `mail.example.com`) to the server and open TCP ports `80`, `443` and `587`. Then get the compose files:

```sh
git clone --depth 1 --branch v0.3.0 https://github.com/mailcubby/mailcubby
cd mailcubby
```

Generate an application encryption key:

```sh
docker run --rm ghcr.io/mailcubby/mailcubby:0.3.0 keygen
```

Create `deploy/.env`:

```sh
MAILCUBBY_DOMAIN=mail.example.com
MAILCUBBY_APP_KEY=<output-from-keygen>
# Optional: enables recipient routing (*@<project>.inbox.example.com)
# MAILCUBBY_INBOX_DOMAIN=inbox.example.com
# Optional: pin the image version (default: latest)
# MAILCUBBY_VERSION=0.3.0
```

Start Caddy and Mailcubby:

```sh
# 1. Start Caddy first so it obtains the Let's Encrypt certificate for MAILCUBBY_DOMAIN
docker compose -f deploy/compose.server.yml up -d caddy

# 2. Wait a few seconds for certificate issuance, then start Mailcubby
docker compose -f deploy/compose.server.yml up -d mailcubby
```

Read the one-time setup token from the logs (a new token is printed on every start and only the latest one works, hence `tail -1`):

```sh
docker compose -f deploy/compose.server.yml logs mailcubby | grep "setup token" | tail -1
```

Open `https://mail.example.com/setup`, paste the setup token, create the first admin account, and create your first project + SMTP credential in the wizard.

See the [README](https://github.com/mailcubby/mailcubby/blob/v0.3.0/README.md#quick-start) for reverse-proxy setup (Caddy, Traefik, nginx), MCP client configurations, online backups, `systemd` deployment, and Mailpit migration notes.

## Downloads & Checksums

- **Homebrew** (macOS and Linux, local mode): `brew install mailcubby/tap/mailcubby && brew services start mailcubby`
- **Container images**: `ghcr.io/mailcubby/mailcubby:0.3.0`, `:0.3`, `:latest` (`linux/amd64`, `linux/arm64`)
- **Binaries**: `linux`, `darwin`, and `windows` (`amd64` and `arm64`) archives plus `checksums.txt` attached to this release.

## Verification

- 71/71 functional requirements in `docs/SPEC.md` covered by automated Go, Vitest, and Playwright tests ([`docs/SPEC.md`](https://github.com/mailcubby/mailcubby/blob/v0.3.0/docs/SPEC.md)).
- WCAG 2.1 AA accessibility verified across all local-mode and server-mode screens (including Project settings > API MCP card) in Light and Dark themes via `@axe-core/playwright` (zero serious or critical violations).
- Initial JS bundle kept at ~149.4 KB gzip (budget: 250 KB gzip), with the Project settings > API route chunk lazy-loaded.
- Zero new Go or npm dependencies and zero SQLite schema migrations compared to `v0.2.0`.

**Full Changelog**: https://github.com/mailcubby/mailcubby/compare/v0.2.0...v0.3.0
