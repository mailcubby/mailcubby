# SMTP settings

Ports, authentication, TLS, limits, routing rules and error replies of the Mailcubby SMTP server, with ready-to-copy settings for common frameworks.

## Ports and listeners

| Listener | Variable | Default | Notes |
|---|---|---|---|
| SMTP (plain, STARTTLS when a certificate is set) | `MAILCUBBY_SMTP_ADDR` | `:1025` | The only listener in local mode. |
| SMTPS (implicit TLS) | `MAILCUBBY_SMTPS_ADDR` | (empty, off) | For example `:1465`. Needs `MAILCUBBY_SMTP_TLS_CERT` and `MAILCUBBY_SMTP_TLS_KEY`. |

Port mappings in the ready-made Compose files:

- **Local** (`deploy/compose.local.yml`): `127.0.0.1:1025 -> 1025` (SMTP) and `127.0.0.1:8025 -> 8025` (web UI and API).
- **Server** (`deploy/compose.server.yml`): host `587 -> 1025` (SMTP with STARTTLS). For implicit TLS on `465`, uncomment `MAILCUBBY_SMTPS_ADDR: :1465` and the `"465:1465"` port mapping. SMTP is exposed directly by Mailcubby, not through the HTTP reverse proxy.

`MAILCUBBY_SMTP_HOSTNAME` (default `mailcubby`) is the name in the SMTP greeting.

### Connection info shown in the app

The SMTP settings page, the setup wizard and the empty-inbox guide show the host, port and TLS mode your apps should use:

| Variable | Default |
|---|---|
| `MAILCUBBY_SMTP_PUBLIC_HOST` | Host of `MAILCUBBY_BASE_URL`, else `localhost` |
| `MAILCUBBY_SMTP_PUBLIC_PORT` | `587` in server mode; in local mode, the port `MAILCUBBY_SMTP_ADDR` actually bound (so `MAILCUBBY_SMTP_ADDR=:2525` announces `2525`) |

In local mode, set `MAILCUBBY_SMTP_PUBLIC_PORT` only when clients reach SMTP on a different port (for example through a Docker port mapping). The TLS mode is `none` without a certificate, `starttls` with one, and `tls` when `MAILCUBBY_SMTPS_ADDR` listens on the announced public port.

## Protocol support

The server advertises `PIPELINING`, `8BITMIME`, `ENHANCEDSTATUSCODES`, `CHUNKING`, `SMTPUTF8`, `SIZE <max>`, `LIMITS RCPTMAX=<n>`, `AUTH PLAIN LOGIN` (when AUTH is allowed on the connection) and `STARTTLS` (when a certificate is configured). With the defaults, EHLO shows `SIZE 26214400`.

Mailcubby stores the message bytes exactly as received and never adds or changes headers. Envelope data (MAIL FROM, RCPT TO, remote IP, HELO, TLS, AUTH username) is stored separately and shown in the message's Tech tab. Malformed MIME is never rejected: it is stored, and parser warnings appear in the Tech tab.

## Authentication

- Only `PLAIN` and `LOGIN` are supported. `LOGIN` accepts an initial response (`AUTH LOGIN <base64 username>`). Other mechanisms, such as `CRAM-MD5`, are not advertised and get `504 5.7.4`.
- **Local mode:** AUTH is optional, works without TLS, and accepts any username and password. The username selects the project (see [Routing rules](#routing-rules)).
- **Server mode:** AUTH uses a project SMTP credential (username `<project-slug>-<8 random characters>`, 24-character password), created by a project owner in **Project settings > SMTP**. AUTH is only advertised and accepted after TLS; a plaintext attempt gets `523 5.7.10`. Server mode refuses to start without a TLS certificate unless `MAILCUBBY_SMTP_ALLOW_INSECURE_AUTH=true` (default `false` in server mode, `true` in local mode), which logs a warning at startup.

## TLS

- **STARTTLS** on `MAILCUBBY_SMTP_ADDR` when `MAILCUBBY_SMTP_TLS_CERT` and `MAILCUBBY_SMTP_TLS_KEY` (PEM files) are set.
- **Implicit TLS** (SMTPS) on `MAILCUBBY_SMTPS_ADDR`, with the same certificate.
- Certificates are re-read when their modification time changes (checked every 30 s), so renewals need no restart. The Docker Compose server setup reads the certificate Caddy obtains from Let's Encrypt; see [Server mode](server-mode.md).
- Built-in ACME certificates for SMTP are not supported: use certificate files.

## Limits

| Variable | Default | Effect when exceeded |
|---|---|---|
| `MAILCUBBY_SMTP_MAX_MESSAGE_BYTES` | `25MiB` (at most `100MiB`) | `552 5.3.4` |
| `MAILCUBBY_SMTP_MAX_RECIPIENTS` | `100` per message | `452 4.5.3` |
| `MAILCUBBY_SMTP_MAX_CONNECTIONS` | `200` concurrent in total | `421 4.7.0`, connection closed |
| `MAILCUBBY_SMTP_MAX_CONNECTIONS_PER_IP` | `20` concurrent per client IP | `421 4.7.0`, connection closed |
| `MAILCUBBY_SMTP_TIMEOUT` | `60s` read and write timeout | connection closed |
| Maximum line length | 2000 bytes (fixed) | go-smtp error reply |
| `MAILCUBBY_SMTP_RATE_LIMIT` | `600/m` messages per project (`0` disables) | `450 4.7.1` |
| `MAILCUBBY_INSTANCE_MAX_BYTES` | `0` (unlimited) total stored raw bytes | `452 4.3.1` until retention frees space |

The project rate limit is applied at `MAIL FROM` for authenticated sessions, or at the end of `DATA` otherwise. Sizes accept `KB`, `MB`, `GB` (powers of 1000) or `KiB`, `MiB`, `GiB` (powers of 1024); rates are `<n>/<window>`, for example `600/m`.

## Routing rules

Every accepted message goes to the project or projects resolved below, in priority order.

| # | Condition | Local mode | Server mode |
|---|---|---|---|
| 1 | AUTH succeeded | Project = the username turned into a slug, created if missing. All recipients accepted. | The credential's project. All recipients accepted. |
| 2 | No AUTH, a recipient matches the inbox domain for project `s` | Recipient accepted; project `s` created if missing. | Accepted only if project `s` exists and has recipient routing enabled; otherwise `550 5.1.1` for that recipient. |
| 3 | No AUTH, a recipient does not match the inbox domain | Accepted into the default project. | `550 5.1.1` for that recipient. |
| 4 | No AUTH and `MAILCUBBY_INBOX_DOMAIN` empty | Default project. | `530 5.7.0 Authentication required` at `MAIL FROM`. |

- Authentication always wins: an authenticated message goes only to the credential's (or username's) project, whatever the recipients.
- Without AUTH, one message can go to several projects: it is stored once per project. In local mode, a message with some routed and some non-routed recipients goes to each routed project plus the default project.
- If no recipient was accepted, `DATA` gets `554 5.5.1 No valid recipients`.
- The default project is `MAILCUBBY_DEFAULT_PROJECT` (default `default`), created at startup in local mode.

### How a username becomes a project (local mode)

The username is lowercased, common Latin accents become ASCII (`ç` to `c`, `ã` to `a`), every other character outside `a-z`, `0-9` and `-` becomes `-`, repeats collapse, leading and trailing `-` are trimmed, and the result is cut to 63 characters. So `Shop Staging` routes to `shop-staging`. An empty result uses the default project. Reserved slugs (`api`, `admin`, `assets`, `render`, `mcp`, `setup`, `login`, `logout`, `invite`, `reset`, `settings`, `events`, `healthz`, `readyz`, `static`, `new`) get `-1` appended.

### Recipient routing (`MAILCUBBY_INBOX_DOMAIN`)

Set `MAILCUBBY_INBOX_DOMAIN` (for example `inbox.example.com`) to route mail without SMTP AUTH by recipient address. A recipient routes to project `shop` when it matches either form (domains compared case-insensitively):

- **Subdomain form:** `anything@shop.inbox.example.com`
- **Local-part form:** `shop@inbox.example.com` or `shop+tag@inbox.example.com`

In server mode, recipient routing is off for every project until an owner turns on **Project settings > Routing & client view > Recipient routing (unauthenticated SMTP)**. Anyone who can reach the SMTP port can then deliver into that project without credentials, so firewall the port if it is reachable beyond your own network. For the subdomain form, point DNS for `inbox.example.com` and `*.inbox.example.com` at the server (see [Server mode](server-mode.md)). The routing settings page lists the resulting addresses for the project.

Renaming a project's slug changes its routing addresses; old slugs are not reserved.

## Automatic tags

- **`X-Tags` header** (comma-separated, Mailpit compatible): each value becomes a tag. `X-Tags: invoice, Staging` gives `invoice` and `Staging`.
- **Plus-addressing:** for every envelope recipient `local+tag@domain`, `tag` becomes a tag. Turn it off per project in **Project settings > Routing & client view > Plus-addressing tags** (on by default).

Tags are created on first use.

## Brute-force lockout (server mode)

- After `MAILCUBBY_SMTP_AUTH_MAX_FAILURES` (default `5`) failed AUTH attempts for the same client IP and username within `MAILCUBBY_SMTP_AUTH_LOCKOUT` (default `15m`), further attempts for that pair get `454 4.7.0` without checking the password until the window passes.
- A client IP is locked for all usernames after 5 times that many failures (25 by default).
- There is no lockout per username alone, so one client with a stale password does not lock out others.
- Each failure delays the reply by 1 second.
- Clients that try `PLAIN` and then `LOGIN`, such as Python `smtplib`, count one wrong login as two failures.
- Lockouts live in memory: restarting Mailcubby clears them.
- Each lockout writes one `smtp.auth_lockout` entry in the audit log.
- Server-side failures (for example a wrong `MAILCUBBY_APP_KEY`, see [Backups and upgrades](operations.md)) also return `454 4.7.0` but do not count towards the lockout.

## SMTP error replies

| Situation | Reply |
|---|---|
| Bad or disabled credential | `535 5.7.8 Authentication credentials invalid` |
| AUTH temporarily locked (brute force) | `454 4.7.0 Temporary authentication failure` |
| Server-side AUTH failure (lookup error, password cannot be decrypted with `MAILCUBBY_APP_KEY`) | `454 4.7.0 Temporary authentication failure` |
| AUTH without TLS in server mode | `523 5.7.10` |
| Unsupported AUTH mechanism | `504 5.7.4` |
| AUTH required but missing (server mode, no inbox domain) | `530 5.7.0 Authentication required` |
| Recipient not routable (server mode) | `550 5.1.1 Mailbox unavailable` |
| No valid recipients at `DATA` | `554 5.5.1 No valid recipients` |
| Too many recipients | `452 4.5.3` |
| Message too large | `552 5.3.4` |
| Project rate limit | `450 4.7.1 Rate limit exceeded, try again later` |
| Instance storage quota | `452 4.3.1 Insufficient system storage` |
| Internal storage error | `451 4.3.0 Temporary failure, try again later` |
| Too many connections | `421 4.7.0 Too many connections` |

Replies generated by the underlying SMTP library (insecure AUTH, too many recipients, message too large, line too long) keep that library's wording; rely on the codes, not the text.

## Framework settings

The app shows these snippets, filled in for your project, in **Project settings > SMTP**, the setup wizard and the empty-inbox guide. The examples below use:

- **Local mode:** host `localhost`, port `1025`, no TLS, username = project slug (`shop`), password `dev` (any value works).
- **Server mode:** host `mail.example.com`, port `587` with STARTTLS, and a project SMTP credential (`<username>` and `<password>`).

For implicit TLS (SMTPS, usually port `465`), the app changes the settings as noted under each framework.

### Laravel (`.env`)

Local mode:

```env
MAIL_MAILER=smtp
MAIL_SCHEME=smtp            # Laravel 10 and older: MAIL_ENCRYPTION=null
MAIL_HOST=localhost
MAIL_PORT=1025
MAIL_USERNAME=shop
MAIL_PASSWORD=dev
```

Server mode (STARTTLS):

```env
MAIL_MAILER=smtp
MAIL_SCHEME=smtp            # Laravel 10 and older: MAIL_ENCRYPTION=tls
MAIL_HOST=mail.example.com
MAIL_PORT=587
MAIL_USERNAME=<username>
MAIL_PASSWORD=<password>
```

Implicit TLS: `MAIL_SCHEME=smtps` (Laravel 10 and older: `MAIL_ENCRYPTION=ssl`).

### Symfony (`.env`)

Local mode:

```env
MAILER_DSN=smtp://shop:dev@localhost:1025
```

Server mode (STARTTLS):

```env
MAILER_DSN=smtp://<username>:<password>@mail.example.com:587
```

URL-encode the username and password in the DSN (the app does this for you). Implicit TLS: use the `smtps://` scheme.

### Node.js (Nodemailer)

Local mode:

```js
nodemailer.createTransport({
  host: "localhost",
  port: 1025,
  secure: false,
  auth: {
    user: "shop",
    pass: "dev",
  },
})
```

Server mode (STARTTLS):

```js
nodemailer.createTransport({
  host: "mail.example.com",
  port: 587,
  secure: false,
  requireTLS: true,
  auth: {
    user: "<username>",
    pass: "<password>",
  },
})
```

Implicit TLS: `secure: true` and no `requireTLS`.

### WordPress (WP Mail SMTP plugin)

In the plugin settings (server mode, STARTTLS):

| Setting | Value |
|---|---|
| Mailer | Other SMTP |
| SMTP Host | `mail.example.com` |
| Encryption | TLS |
| SMTP Port | `587` |
| Auto TLS | On |
| Authentication | On |
| SMTP Username | `<username>` |
| SMTP Password | `<password>` |

Or as constants in `wp-config.php`:

```php
// wp-config.php (WP Mail SMTP plugin)
define('WPMS_ON', true);
define('WPMS_MAILER', 'smtp');
define('WPMS_SMTP_HOST', "mail.example.com");
define('WPMS_SMTP_PORT', 587);
define('WPMS_SSL', "tls");
define('WPMS_SMTP_AUTH', true);
define('WPMS_SMTP_USER', "<username>");
define('WPMS_SMTP_PASS', "<password>");
define('WPMS_SMTP_AUTOTLS', true);
```

Local mode: host `localhost`, port `1025`, Encryption None (`WPMS_SSL` empty, `""`), Auto TLS Off (`WPMS_SMTP_AUTOTLS` `false`), username `shop`, password `dev`. Implicit TLS: Encryption SSL (`WPMS_SSL` `"ssl"`), Auto TLS Off.

### Django (`settings.py`)

Local mode:

```python
EMAIL_BACKEND = "django.core.mail.backends.smtp.EmailBackend"
EMAIL_HOST = "localhost"
EMAIL_PORT = 1025
EMAIL_HOST_USER = "shop"
EMAIL_HOST_PASSWORD = "dev"
EMAIL_USE_TLS = False
```

Server mode (STARTTLS):

```python
EMAIL_BACKEND = "django.core.mail.backends.smtp.EmailBackend"
EMAIL_HOST = "mail.example.com"
EMAIL_PORT = 587
EMAIL_HOST_USER = "<username>"
EMAIL_HOST_PASSWORD = "<password>"
EMAIL_USE_TLS = True
```

Implicit TLS: `EMAIL_USE_SSL = True` instead of `EMAIL_USE_TLS`.

### Rails (`config/environments/*.rb`)

Local mode:

```ruby
config.action_mailer.delivery_method = :smtp
config.action_mailer.smtp_settings = {
  address: "localhost",
  port: 1025,
  user_name: "shop",
  password: "dev",
  authentication: :plain,
  enable_starttls_auto: false,
}
```

Server mode (STARTTLS):

```ruby
config.action_mailer.delivery_method = :smtp
config.action_mailer.smtp_settings = {
  address: "mail.example.com",
  port: 587,
  user_name: "<username>",
  password: "<password>",
  authentication: :plain,
  enable_starttls_auto: true,
}
```

Implicit TLS: `tls: true` instead of `enable_starttls_auto`.

### swaks (command line)

Local mode:

```sh
swaks --to test@example.com --server localhost:1025 --auth PLAIN --auth-user shop --auth-password 'dev'
```

Server mode (STARTTLS):

```sh
swaks --to test@example.com --server mail.example.com:587 --tls --auth PLAIN --auth-user <username> --auth-password '<password>'
```

Implicit TLS: `--tls-on-connect` instead of `--tls`.

### PHP `sendmail_path` (local mode only)

Mailcubby's `sendmail` subcommand replaces the system sendmail for PHP's `mail()`:

```ini
sendmail_path = "/usr/local/bin/mailcubby sendmail -t --smtp localhost:1025 --user shop --password dev"
```

It reads the message on stdin, takes recipients from the headers with `-t`, and accepts and ignores the usual sendmail flags (`-i`, `-oi`, `-odi`, `-bm`, `-F name`). Adjust the binary path to where you installed `mailcubby`. Without `--smtp` it uses `MAILCUBBY_SENDMAIL_SMTP` (default `localhost:1025`). The app shows this snippet in local mode only.

## Reaching Mailcubby from Docker containers

When your app runs in a container and Mailcubby runs on the host, use `host.docker.internal:1025` instead of `localhost:1025`, and make sure Mailcubby listens on all interfaces. On Linux, add `host.docker.internal:host-gateway` as an extra host. Details in [Local mode](local-mode.md#reaching-mailcubby-from-docker-containers).
