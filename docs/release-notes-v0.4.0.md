# Mailcubby v0.4.0

**Mailcubby v0.4.0** makes the web UI available in **English, Portuguese (Portugal and Brazil), Spanish, French and German**, and adds a **dynamic unread count badge to the browser favicon**. The UI follows your browser language by default, and you can pick another language from Preferences, the header menu, the command palette or the sign-in page. This release also fixes the server-mode MCP setup snippets for Cursor and Antigravity.

This release ships with **zero new Go or npm dependencies** and **zero SQLite schema migrations**: existing `v0.3.0` data directories upgrade directly without migration steps. Back up your data directory before upgrading (see [Upgrading](#upgrading)).

Mailcubby is source-available under the [PolyForm Shield License 1.0.0](https://polyformproject.org/licenses/shield/1.0.0): free to use, including commercially, but not to build a competing product.

## Highlights

### Multi-language web UI

- **Six languages** (FR-126, [ADR 0012](https://github.com/mailcubby/mailcubby/blob/v0.4.0/docs/decisions/0012-ui-i18n-without-library.md), [#40](https://github.com/mailcubby/mailcubby/pull/40)): English (`en`), Portuguese (`pt-PT`, `pt-BR`), Spanish (`es`), French (`fr`) and German (`de`).
- **Automatic by default**: `Auto` matches your browser languages (`navigator.languages`) and falls back to English.
- **Switch anywhere**: Account > Preferences, the header menu, the command palette (`Cmd/Ctrl+K`), and the sign-in, setup, invite and reset pages. The choice applies immediately, syncs across tabs and is saved in your browser (`mailcubby:locale` in `localStorage`), like the theme.
- **Locale-aware formatting**: dates, relative times, numbers, percentages, durations, byte units and plurals follow the selected language through the browser's `Intl` APIs.
- **Reviewed translations**: every catalog was reviewed for consistent terminology, form of address and typography per language (for example French guillemets and no-break spaces, German „quotes“, separate pt-PT and pt-BR vocabulary).
- **Small and safe**: no i18n library; non-English catalogs are lazy-loaded, and translations are rendered only as React text, never as HTML. If a language file fails to load, the UI stays in English and shows a notice.
- **Not translated**: captured email content, server API error messages, HTTP status phrases in the link checker and protocol terms (MAIL FROM, Message-ID) stay as they are.

### Dynamic unread count favicon badge

- **Live tab indicator** ([#41](https://github.com/mailcubby/mailcubby/pull/41)): updates `/favicon.svg` to match the Studio brand mark and overlays a high-contrast unread count pill (capped at `99+`) in real time as messages arrive or are marked read — showing the current project's unread count in the inbox and the total unread count across projects on Projects home, and restoring `/favicon.svg` at zero or on other screens.
- **Cross-browser and CSP-safe**: renders a 64×64 HiDPI PNG data URL via `<canvas>` (with inline SVG data URL fallback), compatible with Chromium, Firefox, Safari and the existing CSP.

### Fixes

- **MCP setup snippets for Cursor and Antigravity** ([#38](https://github.com/mailcubby/mailcubby/pull/38)): the Cursor server-mode snippet now uses `${env:MAILCUBBY_TOKEN}`, and the Antigravity snippet uses a `YOUR_READ_TOKEN` placeholder (Antigravity does not expand environment variables) with the documented `serverUrl` key. Both previously sent the token reference literally and got `401`.

### Included Pull Requests

- [#38](https://github.com/mailcubby/mailcubby/pull/38) — per-client token syntax in the MCP setup snippets
- [#39](https://github.com/mailcubby/mailcubby/pull/39) — README product page, community health files, issue and pull request templates, `mailcubby.dev`
- [#40](https://github.com/mailcubby/mailcubby/pull/40) — multi-language web UI (en, pt-PT, pt-BR, es, fr, de)
- [#41](https://github.com/mailcubby/mailcubby/pull/41) — dynamic unread count badge on the browser favicon

## Upgrading

1. Back up your data directory first (online via `mailcubby backup --out <path|->` plus `blobs/`, or offline while stopped).
2. Pull the new container image (`ghcr.io/mailcubby/mailcubby:0.4.0` or `:latest`), upgrade via Homebrew (`brew upgrade mailcubby && brew services restart mailcubby`), or replace the standalone binary.
3. Restart Mailcubby. Direct upgrade from `v0.3.0` requires no schema migrations or configuration changes.
4. Reload open browser tabs after upgrading so they pick up the new UI. The language follows your browser automatically; change it in Account > Preferences if you prefer another one.

## Quick Start

### Local mode (Docker)

Local mode has no authentication, so bind its ports to `127.0.0.1`:

```sh
docker run --rm \
  -p 127.0.0.1:8025:8025 \
  -p 127.0.0.1:1025:1025 \
  -v mailcubby-data:/data \
  ghcr.io/mailcubby/mailcubby:0.4.0
```

Open `http://localhost:8025` and point your app's SMTP host to `localhost:1025`.

### Server mode (Docker Compose + Caddy)

Point a DNS record for your hostname (e.g. `mail.example.com`) to the server and open TCP ports `80`, `443` and `587`. Then get the compose files:

```sh
git clone --depth 1 --branch v0.4.0 https://github.com/mailcubby/mailcubby
cd mailcubby
```

Generate an application encryption key:

```sh
docker run --rm ghcr.io/mailcubby/mailcubby:0.4.0 keygen
```

Create `deploy/.env`:

```sh
MAILCUBBY_DOMAIN=mail.example.com
MAILCUBBY_APP_KEY=<output-from-keygen>
# Optional: enables recipient routing (*@<project>.inbox.example.com)
# MAILCUBBY_INBOX_DOMAIN=inbox.example.com
# Optional: pin the image version (default: latest)
# MAILCUBBY_VERSION=0.4.0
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

See [server mode](https://github.com/mailcubby/mailcubby/blob/v0.4.0/docs/server-mode.md) for reverse-proxy setup (Caddy, Traefik, nginx), [MCP](https://github.com/mailcubby/mailcubby/blob/v0.4.0/docs/mcp.md) for AI client configuration, [operations](https://github.com/mailcubby/mailcubby/blob/v0.4.0/docs/operations.md) for backups, and [migrating from Mailpit](https://github.com/mailcubby/mailcubby/blob/v0.4.0/docs/migrating-from-mailpit.md).

## Downloads & Checksums

- **Homebrew** (macOS and Linux, local mode): `brew install mailcubby/tap/mailcubby && brew services start mailcubby`
- **Container images**: `ghcr.io/mailcubby/mailcubby:0.4.0`, `:0.4`, `:latest` (`linux/amd64`, `linux/arm64`)
- **Binaries**: `linux`, `darwin`, and `windows` (`amd64` and `arm64`) archives plus `checksums.txt` attached to this release.

## Verification

- 72/72 functional requirements in `docs/SPEC.md` covered by automated Go, Vitest, and Playwright tests ([`docs/SPEC.md`](https://github.com/mailcubby/mailcubby/blob/v0.4.0/docs/SPEC.md)).
- Translation catalogs checked in CI: every language has exactly the keys and `{{placeholders}}` of English, and every key is used by the app.
- Playwright covers browser-language detection, overriding and persisting the language, and switching from the header menu and command palette; WCAG 2.1 AA axe checks stay green in light and dark themes.
- Initial JS bundle ~174 KB gzip (budget: 250 KB gzip), with non-English catalogs loaded on demand.
- Zero new Go or npm dependencies and zero SQLite schema migrations compared to `v0.3.0`.

**Full Changelog**: https://github.com/mailcubby/mailcubby/compare/v0.3.0...v0.4.0
