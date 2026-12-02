# Server mode (team / agency)

Server mode is multi-tenant: projects, per-project SMTP credentials, users, roles and invites, behind HTTPS with SMTP over TLS.

Back to the [README](../README.md).

Server mode requires HTTPS (terminated by a reverse proxy), a 32-byte `MAILCUBBY_APP_KEY`, and a TLS certificate for SMTP STARTTLS. The steps below use Docker Compose with Caddy; to run the standalone Linux binary with systemd instead, see [Server mode (Linux systemd system unit)](install.md#server-mode-linux-systemd-system-unit).

## 1. Configure DNS and firewall

- Point an `A`/`AAAA` record for your instance hostname (e.g. `mail.example.com`) to your server.
- Optional (for recipient routing): point `inbox.example.com` and `*.inbox.example.com` to the server.
- Open TCP ports `80` and `443` (HTTPS reverse proxy) and `587` (SMTP STARTTLS; plus `465` if enabling implicit TLS).

## 2. Get the compose files and create `deploy/.env`

```sh
git clone --depth 1 --branch v0.4.0 https://github.com/mailcubby/mailcubby
cd mailcubby
```

Generate an application encryption key:

```sh
docker run --rm ghcr.io/mailcubby/mailcubby:latest keygen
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

## 3. Start Caddy and Mailcubby

```sh
# 1. Start Caddy first so it obtains the Let's Encrypt certificate for MAILCUBBY_DOMAIN
docker compose -f deploy/compose.server.yml up -d caddy

# 2. Wait a few seconds for certificate issuance, then start Mailcubby
docker compose -f deploy/compose.server.yml up -d mailcubby
```

**Why `caddy-init` and `user: "65532:65532"` exist in `deploy/compose.server.yml`:**
Mailcubby runs inside a distroless container as non-root UID `65532`, and Caddy writes ACME private keys with mode `0600`. In `deploy/compose.server.yml`, a one-shot `caddy-init` container prepares `caddy-data` and `caddy-config` owned by `65532:65532`, and Caddy runs as `65532:65532` (listening internally on `8080`/`8443` mapped from host `80`/`443`). Mailcubby mounts `caddy-data` read-only at `/caddy`, so it can read the `0600` key directly and hot-reload renewals every 30 s without restarts or relaxed permissions.

`deploy/Caddyfile` pins `acme_ca https://acme-v02.api.letsencrypt.org/directory` so the certificate path under `/caddy/caddy/certificates/acme-v02.api.letsencrypt.org-directory/` is deterministic. If you switch ACME issuers (for example ZeroSSL, which uses `acme.zerossl.com-v2-dv90`), update `MAILCUBBY_SMTP_TLS_CERT` and `MAILCUBBY_SMTP_TLS_KEY` accordingly.

## 4. Complete first-run setup

Read the one-time setup token from the logs (a new token is printed on every start and only the latest one works, hence `tail -1`):

```sh
docker compose -f deploy/compose.server.yml logs mailcubby | grep "setup token" | tail -1
```

Open `https://mail.example.com/setup`, paste the setup token, create the first admin account, and create your first project + SMTP credential in the wizard.

To bootstrap an admin headlessly instead of using the setup wizard, set `MAILCUBBY_ADMIN_EMAIL` and `MAILCUBBY_ADMIN_PASSWORD` on first start (with Compose, add them to `deploy/.env`; outside Compose, `MAILCUBBY_ADMIN_PASSWORD_FILE` also works). Once users exist these variables are ignored (the startup log says so). To regain access to an account, print a one-time password reset link:

```sh
docker compose -f deploy/compose.server.yml exec mailcubby /mailcubby admin reset-password --email admin@example.com
```

> **Security note (API tokens):** Completing a password reset revokes all active browser sessions and closes open SSE streams (changing a password in Account settings revokes all other sessions), but intentionally does **not** revoke the user's personal API tokens so CI and test integrations keep running. If an account may be compromised, revoke its API tokens separately (Account → API tokens, or `DELETE /api/v1/tokens/{id}`), or disable the user in Admin → Users to immediately revoke both sessions and all API tokens.

## 5. Verify STARTTLS on port 587

Using a credential created in your project's SMTP settings:

```sh
swaks --to test@example.test \
  --from app@example.test \
  --server mail.example.com:587 \
  --tls \
  --auth-user "<smtp-username>" \
  --auth-password "<smtp-password>"
```

To also accept **implicit TLS (SMTPS)** on port 465, uncomment `MAILCUBBY_SMTPS_ADDR: :1465` and the `"465:1465"` port mapping in `deploy/compose.server.yml` (the same certificate reloader serves both STARTTLS and implicit TLS).

## Reverse proxy notes

Mailcubby terminates plain HTTP on `MAILCUBBY_HTTP_ADDR` (default `:8025`). Put Caddy, Traefik, or nginx in front of it for HTTPS, and set `MAILCUBBY_TRUSTED_PROXIES` to the CIDR(s) of your proxy so client IPs from `X-Forwarded-For` are recorded accurately in rate limits and audit logs.

In `deploy/compose.server.yml`, `MAILCUBBY_TRUSTED_PROXIES` defaults to the RFC 1918 private ranges (`172.16.0.0/12,10.0.0.0/8,192.168.0.0/16`) so Docker's dynamically assigned bridge subnets are trusted automatically. This is safe in that Compose setup because Mailcubby's HTTP port (`:8025`) is not published on the host and is reachable only on the internal Docker bridge behind Caddy (which overwrites untrusted client `X-Forwarded-For` headers). If you publish `:8025` or otherwise make Mailcubby's HTTP port directly reachable from other hosts on a private network (or shared container network), narrow `MAILCUBBY_TRUSTED_PROXIES` to the specific reverse proxy subnet or IP so other hosts cannot spoof `X-Forwarded-For`.

SMTP (`:1025` / `:587` and optional `:1465` / `:465`) is exposed directly by Mailcubby, not proxied through HTTP.

### Caddy

See `deploy/Caddyfile`. For a standalone Caddy instance running directly on the host:

```caddyfile
mail.example.com {
	reverse_proxy 127.0.0.1:8025 {
		flush_interval -1
	}
}
```

### Traefik

Add Docker labels to the `mailcubby` service (ensure Mailcubby shares the Traefik network and `MAILCUBBY_TRUSTED_PROXIES` includes that network's CIDR):

```yaml
labels:
  - "traefik.enable=true"
  - "traefik.http.routers.mailcubby.rule=Host(`mail.example.com`)"
  - "traefik.http.routers.mailcubby.entrypoints=websecure"
  - "traefik.http.routers.mailcubby.tls.certresolver=letsencrypt"
  - "traefik.http.services.mailcubby.loadbalancer.server.port=8025"
  # Disable response buffering for SSE streams:
  - "traefik.http.services.mailcubby.loadbalancer.responseforwarding.flushinterval=1ms"
```

Traefik stores certificates inside `acme.json` rather than separate PEM files; to share that certificate with Mailcubby's SMTP STARTTLS listener, export PEM files with a sidecar (e.g. `traefik-certs-dumper`) into a volume readable by UID `65532` and point `MAILCUBBY_SMTP_TLS_CERT`/`_KEY` at them. Mailcubby picks up updates automatically every 30 s.

### nginx

SSE (`/api/v1/events`) and `/messages/wait` require **proxy buffering disabled** and a long read timeout:

```nginx
server {
    listen 443 ssl http2;
    server_name mail.example.com;

    ssl_certificate     /etc/letsencrypt/live/mail.example.com/fullchain.pem;
    ssl_certificate_key /etc/letsencrypt/live/mail.example.com/privkey.pem;

    client_max_body_size 2m;

    location / {
        proxy_pass http://127.0.0.1:8025;
        proxy_http_version 1.1;
        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;
        proxy_set_header Connection "";

        # Required for Server-Sent Events (/api/v1/events) and /messages/wait:
        proxy_buffering off;
        proxy_cache off;
        proxy_read_timeout 3600s;
    }
}
```

Set `MAILCUBBY_TRUSTED_PROXIES=127.0.0.1/32` (or the nginx container's CIDR). Mailcubby also emits `X-Accel-Buffering: no` on SSE responses, and does not enable HTTP response compression.
