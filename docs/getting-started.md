# Getting started

Run Mailcubby with Docker or Homebrew, send a first test email and point your app at port 1025, all in about five minutes.

Mailcubby starts in **local mode**: no login, no setup, one developer on one machine. For a shared instance with logins and roles, see [Server mode](server-mode.md) once you have tried it locally.

## 1. Start Mailcubby

### Docker

Local mode has no authentication, so bind the ports to `127.0.0.1`:

```sh
docker run --rm \
  -p 127.0.0.1:8025:8025 \
  -p 127.0.0.1:1025:1025 \
  -v mailcubby-data:/data \
  ghcr.io/mailcubby/mailcubby:latest
```

The web UI is on port `8025` and SMTP on port `1025`, the same ports as Mailpit. Messages are kept in the `mailcubby-data` volume.

### Homebrew (macOS and Linux)

```sh
brew install mailcubby/tap/mailcubby
brew services start mailcubby
```

The service starts again at login and keeps its data in `$(brew --prefix)/var/mailcubby`. Stop Mailpit or anything else on ports 1025 and 8025 first. The service listens on all interfaces so containers can reach it; [Install](install.md#homebrew-macos-and-linux-local-mode) shows how to keep it on localhost.

Other options (prebuilt binaries, running as a service, building from source) are in [Install](install.md).

## 2. Send a first email

Any SMTP client works. With `curl`:

```sh
printf 'From: app@example.com\r\nTo: you@example.com\r\nSubject: Hello from Mailcubby\r\n\r\nIt works!\r\n' | curl -sS smtp://localhost:1025 --mail-from app@example.com --mail-rcpt you@example.com -T -
```

If you installed the binary (Homebrew or a release archive), the built-in `sendmail` client does the same. `-t` reads the recipients from the headers:

```sh
printf 'From: app@example.com\nTo: you@example.com\nSubject: Hello again\n\nStill works.\n' | mailcubby sendmail -t
```

Nothing is ever delivered: Mailcubby only stores what it receives.

## 3. Open the inbox

Open http://localhost:8025. The message is in the `default` project, which receives mail sent without an SMTP username. New mail appears live, without reloading.

The UI follows your browser language (English, Portuguese for Portugal and Brazil, Spanish, French or German). You can change it in Preferences, the header menu or the command palette (`Cmd/Ctrl+K`).

## 4. Point your app at Mailcubby

Set your app's SMTP host to `localhost` and port to `1025`, without TLS. In local mode any username and password are accepted, and **the username becomes the project**: it is created on the first message, so each app gets its own inbox. For example, Laravel's `.env`:

```env
MAIL_MAILER=smtp
MAIL_SCHEME=smtp            # Laravel 10 and older: MAIL_ENCRYPTION=null
MAIL_HOST=localhost
MAIL_PORT=1025
MAIL_USERNAME=shop-staging
MAIL_PASSWORD=dev
```

Mail from this app lands in the project `shop-staging`. Each project's **Settings > SMTP** page shows the same snippet for Symfony, Node.js, WordPress, Django, Rails, `swaks` and PHP `sendmail_path`; they are also in [SMTP settings](smtp-settings.md).

If your app runs in a Docker container and Mailcubby runs on the host, use `host.docker.internal:1025` as the SMTP address (see [Local mode](local-mode.md#reaching-mailcubby-from-docker-containers)).

## 5. Wait for an email in your tests

Instead of polling, tests can call an endpoint that blocks until a matching message arrives and returns it as JSON (or `204 No Content` when the timeout passes):

```sh
curl -sS "http://localhost:8025/api/v1/projects/shop-staging/messages/wait?query=subject:welcome&timeout=30s"
```

Only messages that arrive after the call count unless you pass `since=` with a message ID or an RFC 3339 time. Details are in [Local mode](local-mode.md#waiting-for-an-email-in-tests).

> **Warning:** local mode has no authentication. Never expose it to the internet; use [server mode](server-mode.md) for anything shared.

## Next steps

- [Local mode](local-mode.md): framework snippets, containers, tests.
- [SMTP settings](smtp-settings.md): ports, TLS, authentication, routing rules and limits.
- [Server mode](server-mode.md): one shared instance for your team and clients, with HTTPS and SMTP over TLS.
- [Projects and users](projects-and-users.md): roles, invites and the client-friendly viewer.
- [MCP server](mcp.md): let AI coding agents read your test emails.
- [Migrating from Mailpit](migrating-from-mailpit.md): what maps to what.
- [Configuration and CLI](configuration.md): every `MAILCUBBY_*` variable and subcommand.
