# FAQ

Answers to common questions about Mailcubby: licence, Mailpit differences, HTML preview security, languages, storage, backups and what it does not do.

## Licence and cost

### Is Mailcubby open source?

No. Mailcubby is **source-available** under the [PolyForm Shield License 1.0.0](https://github.com/mailcubby/mailcubby/blob/main/LICENSE) (Copyright (c) 2026 NOOP). The code is public, but the licence is not OSI-approved and it never converts to another licence.

You may:

- use it for free, including commercially (for example to test your company's or your clients' email);
- run it for your team and your clients;
- read, modify and fork the code.

You may not:

- use the code to offer a product or service that competes with Mailcubby, such as reselling it, or a modified version, as an email testing product or hosted service.

For other uses, contact NOOP at [info@mailcubby.dev](mailto:info@mailcubby.dev).

### Is it free?

Yes. There is no paid edition, seat limit or message quota beyond the limits you configure yourself.

## Mailcubby and Mailpit

### How is Mailcubby different from Mailpit?

Mailpit is a mature, widely used mail catcher under the MIT licence. It supports multiple SMTP and web logins, but they all share one mailbox, separated by tags. It also has features Mailcubby does not have yet: spam checks (SpamAssassin, Rspamd), release and relay to a real SMTP server, webhooks, POP3 and chaos testing.

Mailcubby is built for sharing one instance between several apps, a team and its clients:

- **Isolated projects**, each with its own inbox. In local mode the SMTP username picks the project.
- **SMTP credentials per project** in server mode, so each app or environment sends with its own credentials.
- **Users, invites and roles** (owner, member, viewer) per project, an audit log and an instance admin.
- **A client-friendly viewer role** that can hide the technical views (raw source, headers, HTML source).

Both use ports 1025 and 8025, the `X-Tags` header and a `sendmail` command, so switching is quick. If you work alone and need relay, spam scores or POP3, Mailpit is the better fit today. See [Migrating from Mailpit](migrating-from-mailpit.md).

### Can I use my Mailpit setup unchanged?

Mostly. Point the app at the same host and ports. PHP `sendmail_path` changes from `mailpit sendmail` to `mailcubby sendmail -t`. Mailcubby has its own REST API, so scripts that call Mailpit's `/api/v1/*` need updating. Details in [Migrating from Mailpit](migrating-from-mailpit.md).

## Email and security

### Does Mailcubby ever deliver email?

No. Every message it accepts over SMTP is stored and shown in the web UI; nothing is forwarded to real recipients.

### Is it safe to open untrusted HTML emails?

The HTML preview is isolated from the app:

- Email HTML is served only from a separate render endpoint, inside an `<iframe>` sandbox without `allow-scripts` and without `allow-same-origin`. Scripts in an email stay inert and cannot reach the app or your session.
- A strict Content-Security-Policy blocks every remote load. Remote images are blocked by default; you can load them per message with a toggle (an operator can remove the toggle with `MAILCUBBY_RENDER_REMOTE_IMAGES=off`).
- The app never inserts email HTML into its own page.
- Attachments download with `Content-Disposition: attachment`, except a few raster image types shown inline. PDFs open in the browser's PDF viewer through a dedicated, restricted endpoint (can be turned off with `MAILCUBBY_RENDER_INLINE_PDF=false`).

### Does Mailcubby make outbound network requests?

Only when you ask it to. The server sends HTTP requests only for an **active link check**, which you start per message (on by default in local mode, off in server mode; `MAILCUBBY_LINK_CHECK_ENABLED`). It blocks private and local addresses. Remote images are loaded by your browser, and only when you turn them on for a message. Mailcubby has no update check or usage reporting.

### Can I expose local mode to the internet?

No. Local mode has no authentication. Bind it to `127.0.0.1` or keep it inside a private network, and use [server mode](server-mode.md) for anything shared.

## Using Mailcubby

### Which languages does the web UI support?

English, Portuguese (Portugal and Brazil), Spanish, French and German. By default the UI follows your browser language and falls back to English. You can choose another language in Account > Preferences, the header menu, the command palette or the sign-in pages. The choice is saved in your browser, not on the server. Captured emails, API error messages and CLI output are not translated.

### How do I separate mail from several apps?

Use one project per app or client. In local mode, set a different SMTP username in each app; the project is created on the first message. In server mode, create a project and an SMTP credential for each app. See [Projects and users](projects-and-users.md).

### Can my tests wait for an email?

Yes. `GET /api/v1/projects/{project}/messages/wait` blocks until a matching message arrives and returns it. See [Local mode](local-mode.md#waiting-for-an-email-in-tests). AI coding agents can do the same through the read-only [MCP server](mcp.md).

## Storage and operations

### Where is my data stored?

Everything lives in the data directory (`MAILCUBBY_DATA_DIR`: `/data` in Docker, `./data` for the binary):

- `app.db`: a SQLite database with users, projects, message metadata, the full-text search index, encrypted SMTP credentials and the audit log.
- `blobs/`: each message's original bytes, unchanged and compressed with zstd (`.eml.zst`).
- `app.key`: the encryption key, generated in local mode only when no `MAILCUBBY_APP_KEY` is set.

No external database or queue is needed. Old messages are removed by retention policies (by default 30 days, 5,000 messages or 1 GiB per project).

### How do I back up Mailcubby?

Run `mailcubby backup --out <path>` for a consistent copy of the database while Mailcubby is running, copy `blobs/`, and keep `MAILCUBBY_APP_KEY` safe separately: without it, existing SMTP credentials cannot be decrypted after a restore. Or stop Mailcubby and archive the whole data directory. Step by step: [Backups and upgrades](operations.md).

### How do I upgrade?

Back up first, then pull the new image or replace the binary and restart. Database migrations run automatically. Mailcubby is in early release (0.x): configuration, the API and the data format may change between minor versions, and downgrades across schema versions are not supported. See [Backups and upgrades](operations.md#upgrades).

## What Mailcubby does not do

### Which features are not supported?

Not yet supported, and planned for later releases:

- release or relay of captured mail to a real SMTP server;
- spam scoring (SpamAssassin, Rspamd);
- webhooks;
- SSO (OIDC);
- POP3 or IMAP access;
- PostgreSQL or S3-compatible storage;
- chaos mode (simulated SMTP failures);
- Prometheus metrics.

Invite and password reset links are not emailed: the owner or admin copies the link and sends it themselves.
