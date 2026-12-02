# Mailcubby: Architecture

This document describes how Mailcubby is built. Requirements live in `docs/SPEC.md` (referenced as SPEC x.y / FR-xxx). Pinned dependency versions live in `AGENTS.md`.

## 1. Principles

1. **One process, one binary.** `CGO_ENABLED=0` static Go binary containing SMTP server, HTTP server, workers and the compiled web UI (`go:embed`). No external services.
2. **SQLite is the database; files are the blobs.** Metadata and search in SQLite (WAL, FTS5); raw messages as zstd files on disk.
3. **Stdlib first.** `net/http` routing (Go 1.22+ patterns), `log/slog`, `crypto/*`, `database/sql`. Third-party libraries only where they remove real risk or effort (SMTP protocol, MIME parsing, SQLite driver, zstd, argon2).
4. **Tenant isolation by construction.** Every tenant-scoped store method takes a `projectID`. Authorisation is resolved once per request in middleware.
5. **Explicit dependencies, no globals.** Components receive their dependencies through constructors; `internal/app` wires them.
6. **Boring and observable.** Structured logs with request/session IDs, health endpoints, clear startup errors.

## 2. Overview diagram

```
                     SMTP clients (apps, swaks, sendmail)
                                  |
                       :1025 (STARTTLS) / :1465 (TLS)
                                  |
                             [conn limits]
                                  v
+--------------------------------------------------------------------------+
| mailcubby (single process)                                                |
|                                                                          |
|  internal/smtpd  ---- session: AUTH, MAIL, RCPT, DATA ----+              |
|   (emersion/go-smtp, go-sasl)    | routing via store      |              |
|                                  v                        v              |
|                          internal/ingest  ---------> internal/blob       |
|                          (enmime v2 parse,          (zstd files under    |
|                           tags, FTS text)            /data/blobs)        |
|                                  |                                        |
|                                  v                                        |
|                          internal/store  <------ internal/search          |
|                          (modernc sqlite,        (query parser -> SQL)    |
|                           sqlc, goose)                                    |
|                             ^       |                                     |
|                             |       v                                     |
|  internal/retention ---------+   internal/events (in-process bus)         |
|  (sweeper, orphan GC,                 |                                   |
|   vacuum, housekeeping)               v                                   |
|                          internal/api (net/http)  -- SSE /api/v1/events   |
|                          internal/auth            -- REST /api/v1/...     |
|                          internal/mcp             -- POST /mcp (JSON-RPC) |
|                          internal/render          -- /render/{p}/{id}     |
|                          internal/web (embed SPA) -- /, /assets/...       |
+--------------------------------------------------------------------------+
                                  ^
                          :8025 HTTP (behind Caddy / Traefik / nginx)
                                  |
                              Browsers, API clients, CI tests
```

## 3. Components

### 3.1 `cmd/mailcubby` and `internal/app`

- `cmd/mailcubby/main.go` parses the subcommand (SPEC FR-115) with the stdlib `flag` package (one `FlagSet` per subcommand) and calls into `internal/app` or `internal/cli`.
- `internal/app.Run(ctx, cfg)` opens the store, runs migrations, builds every component, and runs them under `errgroup.Group` (`golang.org/x/sync/errgroup`). `signal.NotifyContext` handles SIGINT/SIGTERM.
- Graceful shutdown order: stop accepting SMTP and HTTP connections; wait up to 30 s for in-flight SMTP DATA and HTTP requests (SSE streams are closed immediately); stop workers; close event bus; close DB (checkpoint WAL).

### 3.2 `internal/config`

- `config.Load(env func(string) (string, bool)) (Config, error)`: reads `MAILCUBBY_*` variables (SPEC section 9), applies mode-dependent defaults, supports `_FILE` for secrets, parses durations with `d`, sizes, rates. Returns all validation errors joined (`errors.Join`), each naming the variable.
- No package-level state; `Config` is a plain struct passed down. Tests call `Load` with a map-backed lookup.

### 3.3 `internal/smtpd`

- Wraps `github.com/emersion/go-smtp`. `Backend.NewSession(c *smtp.Conn)` returns a `session` struct holding: remote IP, TLS state, resolved auth (credential or local username), accepted recipients with resolved project IDs and plus tags.
- Implements `smtp.AuthSession`: `AuthMechanisms()` returns `PLAIN` and `LOGIN`; `Auth(mech)` returns `smtp.ErrAuthUnknownMechanism` (504) for anything else. go-smtp itself hides AUTH and replies `523 5.7.10` when the connection is not TLS and `Server.AllowInsecureAuth` is false, so no extra check is needed. PLAIN uses `go-sasl`'s `NewPlainServer`. `go-sasl` (pinned pseudo-version) has no LOGIN server, so `internal/smtpd/saslogin.go` implements `sasl.Server` (about 50 lines: optional initial response as username, challenges `Username:` / `Password:`, which go-smtp base64-encodes). Authenticator callbacks return `smtp.ErrAuthFailed` (`535 5.7.8`) or a `454 4.7.0` `*smtp.SMTPError` for lockout; go-smtp writes a bare `*smtp.SMTPError` as is and anything else as `454`.
- **Error contract**: go-smtp maps session errors with a type assertion (`err.(*smtp.SMTPError)`), not `errors.As`. Every `Session` method (`Mail`, `Rcpt`, `Data`) and SASL callback therefore returns a bare `*smtp.SMTPError` value: internal errors are logged at the boundary and mapped with `errors.Is/As` to the SPEC 7.4 replies (`smtp.ErrDataTooLarge` from the DATA reader is returned unchanged). A unit test asserts each SPEC 7.4 reply code end to end.
- Routing (SPEC section 7) is implemented in `internal/smtpd/routing.go` as a pure function `Resolve(mode, authResult, rcpt, inboxDomain, lookup) (Target, *smtp.SMTPError)` where `lookup` is a small interface backed by the store. Table-driven tests cover SPEC 7.2.
- Brute-force limiter (`internal/ratelimit`) consulted before credential lookup.
- Limits: `smtp.Server` fields `MaxMessageBytes`, `MaxRecipients`, `MaxLineLength` (2000), `ReadTimeout`, `WriteTimeout`, `AllowInsecureAuth`, `Domain`, `EnableSMTPUTF8: true`. `Backend.NewSession` is called at HELO/EHLO (not at connect). Connection limits are enforced by a `net.Listener` wrapper (`limitListener`) that tracks total and per-IP counts and writes `421 4.7.0 Too many connections\r\n` before closing excess connections. `limitListener` runs its own accept goroutine: each raw connection is admitted in a short per-connection goroutine (checking total and per-IP limits) and only admitted connections are handed to go-smtp's `Accept` through a channel, so one slow client can never stall the accept loop. Temporary accept errors (e.g. `EMFILE`) are retried with backoff (5 ms doubling to 1 s), never forwarded to go-smtp. The decrement happens in the wrapped `Conn.Close` (idempotent).
- Shutdown (3.1): go-smtp's `Shutdown` waits for every connection, including idle pooled ones, and its `Close` is a no-op after `Shutdown`. So `limitListener` tracks admitted connections and marks one busy from `Session.Data` until `Session.Reset` (which go-smtp calls after writing the DATA reply). `Server.Shutdown` closes non-busy connections at once, closes busy ones right after their reply, force-closes the rest when the grace period expires, and returns only after every session has logged out, so the store is closed after the last session.
- TLS: `tls.Config{GetCertificate: reloader.Get, MinVersion: tls.VersionTLS12}` where `internal/tlsutil.Reloader` re-reads cert/key when their mtime, size, or inode changes (polled every 30 s) and serves both STARTTLS (`Serve`) and implicit TLS (`ServeTLS`, FR-002). Transient reload errors keep the previous valid certificate active.
- AUTH failure delay and lockout windows use the injected `clock.Clock`; tests use the fake clock.
- `Data(r io.Reader)` hands the reader to `ingest.Ingest` with the session's envelope and targets, maps errors to SMTP replies (SPEC 7.4).

### 3.4 `internal/ingest`

`Ingest(ctx, env Envelope, targets []Target, r io.Reader) ([]MessageRef, error)`:

1. **Spool**: stream DATA into `tmp/<ulid>.tmp` through a zstd encoder (`klauspost/compress/zstd`, level from config) while counting bytes and computing SHA-256. One write pass.
2. **Quota check**: instance quota and per-project rate limit (SPEC FR-096, FR-097).
3. **Parse** (bounded concurrency: semaphore of `2 x GOMAXPROCS`): reopen the spool through a zstd decoder, parse with `enmime` v2 (`enmime.NewParser(...)`.`ReadEnvelope`). Extract metadata (FR-008), text (FR-009), attachment list, `X-Tags`, parse warnings (`envelope.Errors`).
4. **Build index text**: subject, from, to/cc/bcc, body (first 256 KiB), attachment names.
5. **Place blob(s)**: `fsync` spool, then for each target project `os.Link` (fallback: copy) to `blobs/<project_id>/<yyyy>/<mm>/<ulid>.eml.zst`, `fsync` dir; remove spool. Each target gets its own ULID.
6. **Commit**: one write transaction per target: insert `messages`, `attachments`, tags (`INSERT ... ON CONFLICT DO NOTHING`), `message_tags`, FTS row (`internal/search.IndexTx`, added in Phase 2 so every stored message is indexed), update project counters and `last_message_at`. On error: remove that blob, return `451`. FTS rows are removed by the `messages_fts_delete` trigger (SPEC 10), never by application code.
7. **Publish**: `events.Bus.Publish(MessageCreated{ProjectID, Summary})` after commit.
8. **Retention nudge**: if the project exceeds count/bytes limits by more than 10%, signal the sweeper (debounced).

Memory: the raw message is never fully buffered by Mailcubby itself; enmime holds the decoded parts of one message. The parse semaphore bounds peak memory.

`internal/ingest/sample.go` embeds the built-in test message (FR-077) from `internal/ingest/assets/sample.eml` via `go:embed` (not `testdata/`, which is reserved for test inputs). The sample is hand-written: multipart/related HTML + text, one small inline PNG referenced by `cid:`, a minimal valid PDF attachment (under 2 KB), and one `https://` link. `send-test` gives it a fresh `Date` and `Message-ID`.

### 3.5 `internal/store`

- Driver: `modernc.org/sqlite` (pure Go, registered as `sqlite`).
- Two `*sql.DB` handles on the same file:
  - **writer**: `SetMaxOpenConns(1)`, DSN `file:<path>?_auto_vacuum=INCREMENTAL&_pragma=busy_timeout(5000)&_pragma=journal_mode(WAL)&_pragma=synchronous(NORMAL)&_pragma=foreign_keys(1)&_pragma=temp_store(MEMORY)&_txlock=immediate`. The `_auto_vacuum` DSN key (modernc v1.63.0) is applied before `journal_mode`, which matters because switching a new file to WAL writes page 1 and freezes the auto-vacuum mode; on an existing database it is a no-op.
  - **reader**: `SetMaxOpenConns(max(4, GOMAXPROCS))`, DSN `file:<path>?_pragma=busy_timeout(5000)&_pragma=foreign_keys(1)&_pragma=temp_store(MEMORY)&_pragma=query_only(1)` (no `journal_mode`: WAL is persistent in the file).
- Open order: writer, run migrations, then reader. `store.Open` returns an error if `PRAGMA journal_mode` is not `wal` or `PRAGMA auto_vacuum` is not `2` after migrations on a database it created.
- Migrations: `github.com/pressly/goose/v3` with SQL files in `migrations/`, embedded via `migrations/embed.go` (`//go:embed *.sql`), applied at startup with the goose Provider API. Migrations are forward-only in production; each file still has a `-- +goose Down` section for development.
- Queries: `sqlc` (`engine: sqlite`, `database/sql`) generates code into `internal/store/sqlc/` from `internal/store/queries/*.sql`. sqlc understands goose files (it ignores `-- +goose Down` sections). `sqlc.yaml` lists migration files explicitly as schema; `00002_fts.sql` (FTS5 virtual table and trigger) is excluded because sqlc's SQLite parser cannot handle it, and all FTS statements are hand-written in `internal/search`. Every new migration is added to the `sqlc.yaml` schema list unless it only contains statements sqlc cannot parse. If sqlc rejects a statement (for example a virtual table, trigger or unusual constraint syntax), move that statement into an excluded migration and record it under Open questions in `docs/PLAN.md`; never hand-edit generated code.
- Public API: `store.Store` with repository-style methods grouped by file (`projects.go`, `messages.go`, `members.go`, ...). Tenant-scoped methods take `projectID int64` explicitly, e.g. `GetMessage(ctx, projectID int64, id ulid.ULID)`. Write methods take or open a transaction via `store.WithTx(ctx, func(tx *store.Tx) error)`.
- Errors: `store.ErrNotFound`, `store.ErrConflict` (unique violation), wrapped with `%w`; API maps them to `404`/`409`.

### 3.6 `internal/blob`

- `blob.Store` with `Create(ctx) (*Spool, error)`, `Place(spool, projectID, id) (relPath, error)`, `Open(relPath) (io.ReadCloser, error)` (decompressing), `Remove(relPath)`, `Walk(fn)` for GC, `RemoveProject(projectID)`.
- zstd: one shared `*zstd.Encoder` configuration per store (level from `MAILCUBBY_ZSTD_LEVEL` via `zstd.EncoderLevelFromZstd`); streaming decoders created with `zstd.WithDecoderConcurrency(1)` and reused via a `sync.Pool` (`Reset` per use). `DecodeAll` is not used, so a 25 MiB message is never fully buffered.
- Paths are built only from integer project IDs and ULIDs; any other input is rejected (no path traversal possible).

### 3.7 `internal/search`

- `Parse(q string) (Query, error)`: tokenizer for terms, quoted phrases, `-` negation, operators (SPEC FR-081). Fuzz-tested.
- `Build(projectID, Query, filters, cursor, limit) (sql string, args []any)`: composes fixed SQL fragments; user text only in args. FTS terms are emitted as quoted FTS5 strings (`"` doubled), joined with column filters (`subject : "..."`).
- `IndexTx(ctx, tx, pk, doc)` inserts the `messages_fts` row (Phase 2). Deletes are handled by the SQL trigger, so there is no `DeleteTx`.
- Search SQL joins `messages_fts` to `messages` on `rowid = pk` and always filters `messages.project_id = ?`.

### 3.8 `internal/events`

- `Bus` with `Publish(Event)` and `Subscribe(filter Filter) (*Subscription, func())`. Each subscription has a buffered channel (256). Publish never blocks: if a buffer is full the subscription is closed with reason `slow_consumer`.
- `Filter` is a function `func(projectID int64) bool` backed by an `atomic.Pointer` to the subscriber's current project set; `membership.changed` events trigger a refresh from the store. The SSE handler subscribes before loading the initial set, always queues `project.deleted`, and on it removes that project ID from the set (closing streams scoped to it), so a later project reusing the ID is never matched.
- Used by: SSE handler, `wait` endpoint, retention nudges, counters cache invalidation.

### 3.9 `internal/auth`

- `password.go`: argon2id hash/verify/needsRehash (`golang.org/x/crypto/argon2`), PHC encoding, semaphore of 2.
- `session.go`: create, lookup (SHA-256 of cookie), touch (rate-limited `last_seen_at` update), revoke.
- `token.go`: API token generation/parse (`mailcubby_` prefix), lookup by prefix, constant-time hash compare.
- `csrf.go`: CSRF token check + Origin check.
- `permissions.go`: `type Role`, `type Action`, and the single source-of-truth table of SPEC FR-050: `func Allowed(role Role, a Action, p ProjectSettings) bool`.
- `principal.go`: `Principal{Kind: Local|User|Token, UserID, IsAdmin, TokenScope, TokenProjectID}` stored in request context.
- `internal/secrets`: APP_KEY loading/generation, HKDF subkeys (`crypto/hkdf`), AES-256-GCM seal/open for SMTP credentials.

### 3.10 `internal/api`

- Routing with `http.ServeMux` method patterns (`GET /api/v1/projects/{project}/messages/{id}`). No router dependency.
- Routes are declared in one table (`routes.go`): `{Method, Pattern, Need: Permission, Handler}`. `Need` is one of `Public`, `Session`, `User`, `Admin`, or a project `Action`. The authorisation matrix test (SPEC FR-050) iterates this table.
- Middleware chain (outer to inner): recover, request ID, real IP (trusted proxies), security headers, access log (`slog`, redacted), body size limit, rate limit, authenticate (session cookie / bearer token / local principal), CSRF (server mode: cookie + unsafe method; local mode: `http.CrossOriginProtection` on unsafe methods), then per-route: resolve `{project}` slug to project ID and role (`404` if no access), check `Need`, put `ProjectContext{ID, Slug, Role, Settings}` into the request context.
- Handlers decode JSON with `DisallowUnknownFields`, validate, call store/services, encode with a shared `writeJSON` / `writeError` helper. Handlers never read `{project}` themselves.
- `openapi.yaml` is embedded and served; `routes_test.go` checks every route has a matching OpenAPI path+method and vice versa.
- SSE (`events.go`): sets `Content-Type: text/event-stream`, `Cache-Control: no-store`, `X-Accel-Buffering: no`; writes `retry: 3000` and flushes immediately (so proxies forward the headers at once); uses `http.NewResponseController(w).SetWriteDeadline(time.Time{})` to lift the server write timeout; writes events and 25 s heartbeats (`: ping`) through the injected clock's ticker; ends on client disconnect, server shutdown or slow-consumer close. `http.Server.Shutdown` waits for active handlers, so SSE and `wait` handlers also select on an app-level shutdown channel that `internal/app` closes before calling `Shutdown`. No response compression middleware exists (it would buffer SSE).
- HTTP server timeouts: `ReadHeaderTimeout 10s`, `ReadTimeout 60s`, `WriteTimeout 60s` (lifted per request for SSE, `wait`, downloads), `IdleTimeout 120s`, `MaxHeaderBytes 64 KiB`.

### 3.11 `internal/render`

- `Render(ctx, projectID, msgID, opts) (Result, error)`: loads the blob, finds the HTML part and inline parts via enmime, rewrites with the `golang.org/x/net/html` tokenizer (SPEC 12.1: inject referrer meta and `<base target>`, drop `<base>`, `<meta http-equiv=refresh>` and prefetch-style `<link>`, inline `cid:` parts in image and CSS `url()` contexts only, since the CSP blocks every other `src` load), counts remote resources (`http:`/`https:` in `src`, `srcset`, `background`, CSS `url()`), returns `Result{HTML []byte, RemoteResourceCount int, ReferencedCIDs}` where `ReferencedCIDs` holds the normalised Content-IDs actually inlined (image and CSS contexts the preview can display, within the inline byte budget). The message detail handler uses the same function (cached) to fill `remote_resource_count` and each attachment's `referenced_by_html` (via `Result.ReferencesCID`, FR-072).
- The HTTP handler (`GET /render/{project}/{id}`) is registered in `internal/api` but uses its own header set (SPEC 12.1) instead of the app CSP.
- Inline PDF previews are served by a dedicated handler `GET /render/{project}/{id}/attachments/{attachment_id}` (`internal/api`, `PermViewer`, ADR 0009), keeping `/api/v1/.../attachments/{attachment_id}` download-only with its sandbox CSP. When `MAILCUBBY_RENDER_INLINE_PDF=false` the endpoint returns `404`. Otherwise it verifies that the attachment's coerced media type is `application/pdf` and its decoded bytes begin with `%PDF-` at offset 0 (rejecting non-PDFs and forged/polyglot payloads with `415 Unsupported Media Type`), and responds with `Content-Type: application/pdf`, `Content-Disposition: inline`, `X-Content-Type-Options: nosniff`, the ADR 0009 / SPEC 12.2 PDF CSP (`default-src 'none'; object-src 'self'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'; frame-ancestors 'self'`), `Referrer-Policy: no-referrer`, `Cache-Control: private, no-store`, `Cross-Origin-Resource-Policy: same-origin`, `X-DNS-Prefetch-Control: off`, and no `X-Frame-Options`.
- Small LRU cache (32 entries, keyed by project, message ID and options) because the UI re-requests when switching device sizes.

### 3.12 `internal/retention` (workers)

- `Sweeper`: runs every `MAILCUBBY_RETENTION_INTERVAL` and on nudges; per project computes effective limits (project override, instance setting, env default) and deletes oldest messages in batches of 500 (one transaction each), then removes blobs and publishes `message.deleted`.
- `OrphanGC`: hourly; walks `blobs/`, deletes files older than 1 h with no row, removes directories of deleted projects; cleans `tmp/` entries older than 1 h.
- `Vacuum`: after GC, `PRAGMA incremental_vacuum(1000)` while `freelist_count / page_count > 0.1`.
- `Housekeeping`: daily; expired sessions, invites, resets, old audit entries.
- All workers take a `clock.Clock` interface for testability and stop on context cancel.

### 3.13 `internal/web`

- `//go:embed all:dist` of the Vite build (copied from `web/dist` by `make web`; `dist/.gitkeep` keeps the embed valid before the first build).
- Serves `/assets/*` with `Cache-Control: public, max-age=31536000, immutable`; `index.html` with `no-cache`; other root files (`/theme.js`, `/favicon.svg`) with `no-cache`; SPA fallback to `index.html` for any GET not under `/api/`, `/render/`, `/assets/`, `/healthz`, `/readyz` (a missing `/assets/x.js` is a `404`, never `index.html`, so a stale chunk fails loudly).
- The Vite build uses absolute asset URLs (`base: '/'`). Relative URLs (`base: './'`) would break deep links such as `/p/shop/m/01J...` after a reload, because the browser would resolve `./assets/...` against the nested path. A Go test requests a deep link and asserts the returned HTML references `/assets/`.
- If `dist/index.html` is missing (Go-only dev build), serves a plain page "UI not built: run `make web`".

### 3.14 `internal/compat`

- Offline email HTML/CSS compatibility analyzer backed by a compacted, zstd-compressed snapshot of `caniemail.com/api/data.json` (MIT license, attribution in `internal/compat/data/NOTICE`) embedded via `//go:embed data/caniemail.json.zst` (~19 KB compressed, 18 curated email clients distinguishing Outlook Classic on Windows from Outlook.com / New Outlook). Refreshed manually via `scripts/update-caniemail` (`go run ./internal/compat/cmd/gen`).
- `Checker` (no mutable globals) holds the decompressed immutable `*Dataset` and a 64-entry LRU cache keyed by `{projectID, msgID}`. `Check(ctx, projectID, msgID, blobPath)` parses the message blob with `enmime`, returns `ErrNoHTML` when no HTML part exists, and delegates to `AnalyzeHTMLWithCIDs`.
- HTML walking uses `golang.org/x/net/html` under strict caps (`MaxHTMLBytes` 2 MiB, `MaxHTMLNodes` 50,000), ignoring MSO conditional comments (`<!--[if mso]>...<![endif]-->` and downlevel-revealed wrappers). CSS in `<style>` blocks and inline `style=""` attributes is parsed by a linear-time O(N), zero-regex hand-written scanner (`MaxCSSBytes` 512 KiB, `MaxCSSRules` 5,000, `MaxCSSDeclarations` 20,000, `MaxCSSDepth` 32).
- Declarative rule registries (`rules.go`) map HTML elements/attributes, image formats (URLs, `data:` URIs, `cid:` inline parts), and CSS at-rules/media features/selectors/properties/values/functions/units to `caniemail` slugs (every slug verified against the embedded dataset in unit tests). Scoring weights clients by tier and reports deterministic `score`, `supported_pct`/`partial_pct`/`unsupported_pct`, and per-client support with resolved notes.

### 3.15 `internal/linkcheck`

- Offline link extractor and SSRF-hardened active HTTP link checker implementing FR-120 and ADR 0010 with zero additional dependencies.
- `ExtractFromBlob` / `Extract` parses HTML (`<a href>`, `<area href>` via bounded `golang.org/x/net/html` tokenization), genuine `text/plain` bodies (excluding HTML-derived text), and RFC 2369 `List-Unsubscribe` headers, deduplicates URLs in deterministic order, and attaches static warnings (`javascript_url`, `data_url`, `credentials_in_url`, `http_insecure`, `missing_href`).
- `Checker` (no mutable globals) enforces all ADR 0010 SSRF and DNS-rebinding defenses: `http.Transport{Proxy: nil, DisableKeepAlives: true, TLSClientConfig: {MinVersion: TLS12, InsecureSkipVerify: false}}`, a custom `DialContext` that resolves via `Resolver.LookupNetIP` inside the dial step, normalizes trailing dots, rejects IPv6 zone IDs (`ip.Zone() != ""`), unmaps IPv4-mapped IPv6 (`ip.Unmap()`), validates **every** resolved IP against the full private/loopback/link-local/IMDS/site-local/ULA/CGNAT/multicast/broadcast/reserved/documentation/benchmark/NAT64/6to4/Teredo/IPv4-compatible/translated denylist (with explicit `MAILCUBBY_LINK_CHECK_ALLOW_CIDRS` override), and dials the validated literal IP directly so `net/http` preserves the original `Host` header and TLS SNI.
- Active checks follow at most 5 redirects (re-validating every hop, stripping `Referer`, `Jar: nil`), issue `HEAD` with `User-Agent: Mailcubby-LinkChecker/<version>` and fall back to `GET` with `Range: bytes=0-0` on `405`/`501`, discard at most 1 KiB of response body, cap concurrency via `errgroup.SetLimit(5)` and a global `semaphore.NewWeighted(16)`, cache results in a tenant-scoped 64-entry 5-minute TTL LRU keyed by `{projectID, msgID}` driven by `clock.Clock`, and never log checked URLs or raw `*url.Error` strings.

### 3.16 `internal/mcp`

- Stateless, strictly read-only Model Context Protocol (MCP) Streamable HTTP handler mounted at `POST /mcp` (SPEC FR-125, ADR 0011), implemented using only the Go standard library (`net/http`, `encoding/json`) with zero third-party SDK dependencies.
- **Transport & framing (`handler.go`, `protocol.go`, `security.go`)**: supports protocol revisions `2025-11-25`, `2025-06-18`, and `2025-03-26`; enforces `Content-Type: application/json` (`415`), JSON-compatible `Accept` (`406`), `MCP-Protocol-Version` validation (`400`), 64 KiB max request body (`413`), rejection of JSON-RPC batch arrays (`-32600`), `202 Accepted` for notifications, `Cache-Control: private, no-store`, and a strict 256 KiB total JSON-RPC response cap (automatically shrinking bounded text/HTML/links payloads on UTF-8/item boundaries with `truncated: true` when double-encoding overhead pushes near the limit). Enforces mode-aware transport defenses: strict loopback/`MAILCUBBY_BASE_URL` `Host`, `Origin`, and `Sec-Fetch-Site` validation in local mode (anti-DNS-rebinding), and `PermMCP` Bearer-only API token authentication (rejecting browser cookies and foreign/`null` origins with `403`) plus `MAILCUBBY_API_RATE_LIMIT` in server mode.
- **Tools (`tools.go`, `tools_wait.go`, `tools_inspect.go`)**: exposes 8 read-only tools (`list_projects`, `list_messages`, `get_message`, `wait_for_message`, `get_message_links`, `get_message_html_check`, `get_message_headers`, `get_message_html`), all advertising `readOnlyHint: true`, `destructiveHint: false`, `openWorldHint: false` (`idempotentHint: false` for `wait_for_message`). Every project-scoped tool resolves access through one shared `resolveMCPProject` helper enforcing membership, `TokenProjectID`, `project.admin_access` audit logging, `CanReadTechnical()` (`viewer_hide_technical`), omission of `envelope.auth_user` for all API tokens, and generic `"project not found"` non-disclosure.
- **Structural safety boundaries**: `LinkExtractor` is a narrow consumer interface exposing only `Extract(ctx, blobPath)` so `internal/mcp` cannot invoke `linkcheck.Checker.Check` at compile time. `wait_for_message` reuses the FR-078 `events.Bus` subscription-before-query pattern, lifts the HTTP write deadline via `http.ResponseController`, stops on `ctx.Done()` or `shutdownCh`, and bounds concurrency with an in-memory `waitLimiter` (4 per principal, 16 global). Every email-derived tool response carries `untrusted_content: true` and an anti-prompt-injection `notice`; structured logs omit all secrets, tool arguments, queries, headers, bodies, and URLs.

## 4. Request flows

### 4.1 SMTP ingest (server mode, authenticated)

```
App            limitListener         smtpd.session         ratelimit   store        ingest/blob          events    SSE clients
 |-- TCP connect --->|                    |                    |          |              |                  |           |
 |                   |-- accept, count -->|                    |          |              |                  |           |
 |<----------------------- 220 greeting --|                    |          |              |                  |           |
 |-- EHLO ---------------------------------->| 250 STARTTLS ... |          |              |                  |           |
 |-- STARTTLS / TLS handshake ---------------->|                |          |              |                  |           |
 |-- AUTH PLAIN <b64> ------------------------>|-- locked? ---->|          |              |                  |           |
 |                                             |-- credential by username ->|            |                  |           |
 |                                             |   decrypt + constant-time compare        |                  |           |
 |<-------------------------- 235 Auth OK -----|                |          |              |                  |           |
 |-- MAIL FROM / RCPT TO ---------------------->| rate limit, recipient count            |                  |           |
 |-- DATA + body + . -------------------------->|-- Ingest(env, targets, r) ------------>|                  |           |
 |                                             |                |          |  spool zstd, parse, link blob      |           |
 |                                             |                |          |<- tx insert -|                  |           |
 |                                             |                |          |              |-- Publish ------>|-- filter ->|
 |<-------------------------- 250 OK <id> -----|                |          |              |                  |  event    |
```

The `250` reply is sent only after the transaction commits (FR-010).

### 4.2 Login (server mode)

1. `POST /api/v1/auth/login` with JSON; middleware checks Origin and login rate limit.
2. Lookup user by email (reader). If missing or disabled, verify against a dummy hash (constant time) and return `401`.
3. Verify argon2id; on success rehash if parameters changed; create session (random token, store SHA-256, CSRF token); set cookie; audit `auth.login`; return user.
4. SPA calls `GET /api/v1/auth/me` to obtain `csrf_token` and memberships, stores CSRF token in memory (not localStorage), sends it as `X-CSRF-Token` on unsafe requests.

### 4.3 SSE

1. Browser opens `EventSource('/api/v1/events')` (cookie sent automatically; GET so no CSRF needed).
2. Middleware authenticates; handler loads the principal's project set, subscribes to the bus with a filter, flushes headers.
3. Ingest publishes `message.created`; the bus delivers only to subscribers whose filter accepts the project; the handler writes `event: message.created\ndata: {...}\n\n` and flushes.
4. The SPA updates TanStack Query caches (prepends to the inbox list, bumps counters) without refetching.
5. On `membership.changed` for the user, the handler refreshes the project set; on removal from all projects, the stream stays open with no events.
6. On disconnect, `EventSource` reconnects (retry 3 s, sent via `retry:` field) and the SPA invalidates queries.

### 4.4 Wait for message

1. Handler subscribes to the bus (filter: this project) **before** querying.
2. Queries the store for the newest message matching `query` with ID greater than `since`; if found, returns it.
3. Otherwise, for each `message.created` event in the project, re-runs the query restricted to that message ID; first match returns `200`.
4. Timeout returns `204`; client disconnect cancels.

### 4.5 Render

1. UI sets `<iframe sandbox="allow-popups allow-popups-to-escape-sandbox" src="/render/<slug>/<id>">` (`?images=1` when the user loads remote images).
2. Middleware authenticates by cookie (same-site), resolves project, checks `read` permission.
3. `render.Render` rewrites HTML; handler sets the render CSP and headers; returns.

## 5. Repository and Go package layout

```
.
|-- AGENTS.md, README.md, CONTRIBUTING.md, SECURITY.md, CODE_OF_CONDUCT.md, LICENSE
|-- .agents/skills/next-phase/SKILL.md   Antigravity skill: run the next PLAN phase (defers to AGENTS.md)
|-- Makefile
|-- go.mod, go.sum
|-- .golangci.yml
|-- .goreleaser.yaml
|-- sqlc.yaml
|-- .github/                  ISSUE_TEMPLATE/, pull_request_template.md, workflows/ (ci.yml, release.yml)
|-- cmd/mailcubby/             main.go, subcommands
|-- internal/
|   |-- app/                  wiring, lifecycle, errgroup
|   |-- cli/                  admin/backup/keygen/healthcheck/migrate/sendmail subcommands
|   |-- config/               env parsing, validation
|   |-- smtpd/                go-smtp backend, session, routing, LOGIN sasl, limitListener
|   |-- ingest/               spool, parse (enmime), metadata, tags, sample message
|   |-- blob/                 zstd blob files, spool, GC walk
|   |-- store/                Store, Tx, repositories
|   |   |-- queries/          *.sql for sqlc
|   |   `-- sqlc/             generated (do not edit)
|   |-- search/               query parser, SQL builder, FTS index maintenance
|   |-- auth/                 passwords, sessions, tokens, csrf, permissions, principal
|   |-- secrets/              APP_KEY, HKDF, AES-GCM
|   |-- ratelimit/            sliding window and token bucket limiters
|   |-- api/                  routes, middleware, handlers, SSE, openapi.yaml
|   |-- mcp/                  stateless read-only MCP Streamable HTTP handler & 8 tools (ADR 0011)
|   |-- events/               in-process bus
|   |-- render/               HTML rewrite for sandboxed preview
|   |-- compat/               offline caniemail HTML/CSS compatibility checker + embedded data/
|   |-- linkcheck/            offline link extractor and ADR 0010 SSRF-hardened link checker
|   |-- retention/            sweeper, orphan GC, vacuum, housekeeping
|   |-- tlsutil/              certificate reloader
|   |-- clock/                Clock interface + fake
|   |-- web/                  go:embed of built SPA (dist/)
|   `-- testutil/             StartServer, SMTP helpers, seeded stores, golden helpers
|-- migrations/               goose SQL files + embed.go
|-- testdata/mime/            *.eml fixtures and *.golden.json
|-- testdata/hostile/         hostile HTML emails for render tests (Phase 11)
|-- web/                      Vite + React app (see docs/UI.md)
|   |-- package.json, pnpm-lock.yaml, vite.config.ts, tsconfig.json, biome.json, components.json, playwright.config.ts
|   |-- e2e/                Playwright specs and helpers (from Phase 4a)
|   `-- src/
|       |-- main.tsx
|       |-- routes/           TanStack Router file routes
|       |-- features/         inbox/, message/, projects/, settings/, admin/, auth/, account/, setup/
|       |-- components/ui/    shadcn/ui components (generated, then owned)
|       |-- components/       shared app components
|       |-- lib/              api client, sse, query client, shortcuts, format, i18n/ (lazy-loaded locale catalogs)
|       |-- api/schema.d.ts   generated from internal/api/openapi.yaml
|       `-- styles/           globals.css (Tailwind v4, theme tokens)
|-- deploy/
|   |-- Dockerfile            multi-stage (node build, go build, distroless)
|   |-- Dockerfile.goreleaser runtime-only image for GoReleaser
|   |-- compose.local.yml
|   |-- compose.server.yml    with Caddy
|   |-- Caddyfile
|   |-- launchd/              dev.mailcubby.plist (macOS LaunchAgent for the Releases binary)
|   `-- systemd/              mailcubby.service (local user unit), mailcubby-server.service (server system unit)
`-- docs/                     SPEC, ARCHITECTURE, UI, PLAN, decisions/, user guides (install, local-mode, server-mode, mcp, configuration, operations, features, migrating-from-mailpit), assets/ (logo, README screenshots)
```

Dependency direction (enforced by review, optionally by `depguard`): `cmd -> app -> {smtpd, api, retention} -> {mcp, ingest, search, auth, render, compat, linkcheck, events} -> {store, blob, secrets} -> stdlib/sqlc` (with `api -> mcp -> {ingest, search, auth, compat, linkcheck, events}`). `store` never imports `api` or `mcp`; `api` and `mcp` never touch `*sql.DB` directly.

## 6. Data and storage

See SPEC sections 10 and 11. Additional implementation notes:

- ULIDs via `github.com/oklog/ulid/v2` with a monotonic entropy source guarded by a mutex (one generator in `internal/ingest`).
- Message list query: `SELECT ... FROM messages WHERE project_id = ? AND id < ? ORDER BY id DESC LIMIT ?` uses index `(project_id, id DESC)`.
- Counters are updated with `UPDATE projects SET message_count = message_count + 1, ...` inside the ingest/delete/seen transactions.
- Sparkline: `SELECT (received_at / 3600000) AS h, COUNT(*) FROM messages WHERE project_id = ? AND received_at >= ? GROUP BY h`, cached 30 s per project, invalidated on `message.created`.

## 7. Tenant isolation strategy

1. **Store signatures**: every method touching `messages`, `attachments`, `tags`, `message_tags`, `smtp_credentials`, `invites`, `project_members` takes `projectID` and filters by it. Joins through `messages` always include `messages.project_id = ?`.
2. **Single resolution point**: `{project}` is resolved to an ID and role only in middleware. Handlers read `ProjectContext` from context.
3. **Query lint test**: `internal/store/isolation_test.go` parses every file in `internal/store/queries/` and fails if a query on a tenant table lacks `project_id`, unless the query carries the annotation `-- isolation: global (<reason>)` (allowed for admin listings, retention, GC, credential lookup by username).
4. **Two-tenant integration test**: seeds projects A and B with messages, tags, attachments, credentials, members and invites; as a user of A only, calls every route with B's IDs substituted into A's paths (and B's slug) and asserts `404`, and asserts no B data appears in list responses or SSE.
5. **Authorisation matrix test**: route table x principal kinds (SPEC FR-050).
6. **SMTP**: credential lookup returns the project ID; nothing in the SMTP session accepts a project from client input except recipient routing, which checks `recipient_routing_enabled` in server mode.

## 8. Testing strategy

| Level | Tooling | Scope |
|---|---|---|
| Unit | `go test`, table-driven, `t.Parallel()` | config parsing, slugify, routing table, search parser (plus `go test -fuzz`), HTML/CSS compatibility analyzer (plus `FuzzAnalyzeHTML`), link extractor & SSRF policy (plus `FuzzExtractLinks`), permissions, render rewriting, token formats, ratelimit |
| Store | real SQLite in `t.TempDir()` via `testutil.NewStore(t)` | every query, counters, cascades, migrations up from empty |
| Golden MIME | `testdata/mime/*.eml` -> `*.golden.json` | ingest metadata; `go test ./internal/ingest -update` regenerates; diffs reviewed |
| Integration | `testutil.StartServer(t, cfg)` (random ports on 127.0.0.1) + `net/smtp` client (PLAIN AUTH, STARTTLS with a runtime-generated self-signed cert) + `net/http` client | end-to-end ingest, routing in both modes, API, SSE, wait, isolation, authz matrix |
| Benchmarks | `go test -bench` | NFR-001, NFR-003, NFR-004 |
| Frontend unit | Vitest + Testing Library | hooks (shortcuts, SSE cache updates), query parser helpers, components with logic |
| E2E (from Phase 4a) | Playwright (Chromium only) via `make e2e` | every UI phase adds specs for its screens; Phase 11 adds hostile-email checks; Phase 13 adds `@axe-core/playwright` on every screen and cross-checks the whole suite |

Rules: no sleeping in tests (use fake clocks and event channels); no network beyond loopback; tests must pass with `-race` (`make test-race`, CGO enabled in CI only for the race job). Latency targets (NFR-002) are measured in benchmarks (`make bench`); functional tests wait with generous timeouts (2 s) so they do not flake on slow CI.

**E2E harness** (`web/e2e/`, Phase 4a): `make e2e` builds the binary with the UI (`make build-all`), and Playwright's `globalSetup` starts `bin/mailcubby serve` on free ports with a fresh temp data dir (local mode, plus a server-mode instance with `MAILCUBBY_ADMIN_EMAIL`/`_PASSWORD` and `MAILCUBBY_SMTP_ALLOW_INSECURE_AUTH=true` and `MAILCUBBY_BASE_URL` equal to its own `http://127.0.0.1:<port>` so Origin checks pass, from Phase 6). Specs create mail through `POST /send-test` or by running `bin/mailcubby sendmail` on files from `testdata/mime/` (`child_process.execFile`), and wait on UI state with Playwright's auto-waiting assertions, never fixed sleeps. Chromium is installed by `make deps` (`pnpm --dir web exec playwright install chromium`).

**Seeding a dev instance**: `make seed` sends every `testdata/mime/*.eml` to a running instance via `bin/mailcubby sendmail` (`SMTP=localhost:1025`, `USER=<project>`, `COUNT=<n>` repeats the set, useful for 1,000-message UI checks). Benchmarks seed their own databases through the store, not SMTP.

**Fixtures** are small, hand-written `.eml` files (no real personal data, example.com/example.test addresses, each under 50 KB except the size-limit tests, which generate large bodies in code). Binary parts (PNG, PDF) are minimal valid files encoded in the fixture. Golden JSON files are produced with `-update` and then reviewed for plausibility before committing.

Golden fixture set (minimum): plain text; multipart/alternative; HTML-only; multipart/related with CID images; attachments (PDF, ZIP, filename with UTF-8 and RFC 2231 encoding); nested `message/rfc822`; ISO-8859-1 and Windows-1252; RFC 2047 encoded subject; very long header lines; missing Date and From; malformed boundary; 8-bit body without charset; calendar invite (`text/calendar`); `X-Tags` header.

## 9. Deployment

### 9.1 Dockerfile (`deploy/Dockerfile`)

```dockerfile
# Stage 1: web
FROM node:26-alpine AS web
WORKDIR /src/web
RUN npm install -g pnpm@12.21.0
COPY web/package.json web/pnpm-lock.yaml ./
RUN pnpm install --frozen-lockfile
COPY web/ ./
RUN pnpm build

# Stage 2: go
FROM golang:1.27.4-alpine AS build
WORKDIR /src
COPY go.mod go.sum ./
RUN go mod download
COPY . .
COPY --from=web /src/web/dist/ internal/web/dist/
ARG VERSION=dev
ARG COMMIT=none
ARG DATE=unknown
RUN CGO_ENABLED=0 go build -trimpath -ldflags "-s -w -X main.version=${VERSION} -X main.commit=${COMMIT} -X main.date=${DATE}" -o /out/mailcubby ./cmd/mailcubby \
 && mkdir -p /out/data

# Stage 3: runtime
FROM gcr.io/distroless/static-debian13:nonroot
COPY --from=build /out/mailcubby /mailcubby
COPY --from=build --chown=65532:65532 /out/data /data
ENV MAILCUBBY_DATA_DIR=/data
VOLUME /data
EXPOSE 1025 8025
ARG VERSION=dev
ARG COMMIT=none
ARG DATE=unknown
LABEL org.opencontainers.image.title="mailcubby" \
      org.opencontainers.image.description="Self-hosted multi-tenant email testing server" \
      org.opencontainers.image.source="https://github.com/mailcubby/mailcubby" \
      org.opencontainers.image.url="https://mailcubby.dev" \
      org.opencontainers.image.version="${VERSION}" \
      org.opencontainers.image.revision="${COMMIT}" \
      org.opencontainers.image.created="${DATE}" \
      org.opencontainers.image.licenses="LicenseRef-PolyForm-Shield-1.0.0"
HEALTHCHECK --interval=30s --timeout=3s --start-period=10s CMD ["/mailcubby", "healthcheck"]
ENTRYPOINT ["/mailcubby"]
CMD ["serve"]
```

distroless `static` (not `scratch`) is used because it ships CA certificates, `/etc/passwd` with the `nonroot` user, and tzdata, at about 2 MB. It has no shell, so `HEALTHCHECK` uses the exec form and the binary's own `healthcheck` subcommand (never `curl` or `wget`). The `golang` tag matches the `toolchain` line in `go.mod` so the build does not download another toolchain. `.dockerignore` excludes `node_modules`, `web/dist`, `bin`, `data*` and `.git`.

### 9.2 Releases

- GoReleaser v2 (`.goreleaser.yaml`): `before.hooks: [make web]`; builds `linux/darwin/windows` x `amd64/arm64` with `CGO_ENABLED=0`; archives + checksums; multi-arch images `ghcr.io/mailcubby/mailcubby:{{ .Version }}`, `:{{ .Major }}.{{ .Minor }}`, `:latest` from `deploy/Dockerfile.goreleaser` (runtime stage only, copies the prebuilt binary). Use the multi-platform Docker configuration documented for the pinned GoReleaser version. SBOMs via syft and keyless cosign signing are optional.
- Homebrew formula `mailcubby` (GoReleaser `brews`, ADR 0008) pushed to `mailcubby/homebrew-tap` with `HOMEBREW_TAP_GITHUB_TOKEN`; skipped for pre-releases. Its `service` block runs local mode with data in `$(brew --prefix)/var/mailcubby` (`brew services start mailcubby`). The archives also include `deploy/launchd/dev.mailcubby.plist`, `deploy/systemd/mailcubby.service` (local user unit), and `deploy/systemd/mailcubby-server.service` (server system unit) for running the binary as a service without Homebrew.
- Triggered by `release.yml` on tags `v*`.

### 9.3 Running

Local:

```sh
docker run --rm -p 127.0.0.1:8025:8025 -p 127.0.0.1:1025:1025 -v mailcubby-data:/data ghcr.io/mailcubby/mailcubby:latest
```

Local mode has no authentication and listens on all interfaces inside the container, so examples publish its ports on `127.0.0.1` only.

Server: `deploy/compose.server.yml` (see `docs/server-mode.md`). Topology:

```
Internet --443--> Caddy (auto HTTPS) --http--> mailcubby:8025
Internet --587--> mailcubby:1025 (STARTTLS, cert files from Caddy's volume, read-only)
```

- SMTP is exposed directly (not through Caddy). The certificate obtained by Caddy for the UI host is reused by mounting Caddy's data volume read-only and pointing `MAILCUBBY_SMTP_TLS_CERT/KEY` at the files; `internal/tlsutil.Reloader` picks up renewals every 30 s. Because Caddy writes key files `0600` owned by its own user and Mailcubby runs as UID 65532, `deploy/compose.server.yml` runs a one-shot `caddy-init` container to `chown 65532:65532` the Caddy volumes and runs Caddy as `user: "65532:65532"` (listening internally on `http_port 8080` / `https_port 8443` mapped from host `80`/`443`), while `deploy/Caddyfile` pins `acme_ca` to Let's Encrypt so the issuer directory (`acme-v02.api.letsencrypt.org-directory`) is deterministic.
- If the configured certificate files cannot be read at startup, Mailcubby exits with an error naming the variable and the file (never starts silently without STARTTLS).
- `MAILCUBBY_TRUSTED_PROXIES` must include the Docker network so client IPs are correct for rate limiting and audit.

### 9.4 Operations

- Logs: `log/slog` to stdout, `text` or `json`. Each HTTP request logs method, route pattern, status, duration, request ID, principal kind; each SMTP session logs remote IP, auth user, recipients count, result code, message IDs.
- Backups: documented in `docs/operations.md` (`mailcubby backup --out <path|->` online SQLite `VACUUM INTO` + `blobs/` copy, or stop and copy the volume).
- Upgrades: migrations run automatically; downgrades are not supported (restore from backup).

## 10. Threat model

Mailcubby is designed to capture untrusted email from staging/development applications and serve it safely to multi-tenant teams and external client viewers. This section summarizes the security assets, actors, primary threats, implemented mitigations, and residual risks.

### 10.1 Assets

| Asset | Sensitivity | Storage |
|---|---|---|
| Captured messages & attachments | High (often contain PII, password-reset links, magic links, invoices) | SQLite metadata + zstd `.eml` blobs (`0600`) |
| User passwords & sessions | Critical | Argon2id PHC hashes; session tokens stored as SHA-256 only |
| Invite & password-reset tokens | Critical | SHA-256 hashes only; single-use with expiry |
| Personal API tokens | High | SHA-256 hashes only (`mailcubby_` + 40 base62 chars) |
| Project SMTP credentials | High | AES-256-GCM encrypted under HKDF subkey of `MAILCUBBY_APP_KEY` with username AAD |
| `MAILCUBBY_APP_KEY` | Critical | Env var / `_FILE` (server mode) or `$DATA_DIR/app.key` (`0600`, local mode) |
| Audit trail (`audit_log`) | Medium | SQLite (retention `MAILCUBBY_AUDIT_RETENTION`, never holds secrets) |

### 10.2 Actors and trust boundaries

1. **Unauthenticated network attacker**: can reach public HTTP endpoints (`/healthz`, `/readyz`, `/api/v1/meta`, `/setup`, `/auth/login`, `/invites/{token}`, `/password-reset/{token}`) and the SMTP listener (`:1025` / `:1465`).
2. **Untrusted email sender / hostile email payload**: controls raw RFC 5322 bytes, HTML, CSS, headers (`X-Tags`, `Subject`, `From`), and attachment filenames/MIME types.
3. **Client viewer**: authenticated lowest-privilege tenant user scoped to assigned project(s); must be read-only, isolated from other projects, prevented from seeing SMTP usernames/credentials, and blocked from technical views when `viewer_hide_technical` is enabled.
4. **Project member / owner**: authenticated tenant user; members can manage messages/tags and read SMTP info (revealing passwords only if `members_can_reveal_smtp` is enabled); owners manage project settings, members, invites, credentials, and project audit log; neither can access other projects or admin routes.
5. **API token bearer**: automated CI/test client restricted to `read` or `write` scope (never owner/admin/management endpoints) and optionally pinned to one project.
6. **AI coding agent / MCP client**: connects to `POST /mcp` (loopback unauthenticated in local mode; Bearer API token only in server mode) to inspect captured emails, and may also possess external browser/shell tools outside Mailcubby's control, making it susceptible to indirect prompt injection embedded in untrusted emails.
7. **Instance administrator**: trusted for user/instance management; implicit access to non-member projects is audited (`project.admin_access`).

### 10.3 Threats and mitigations

| Threat | Mitigation | Verification |
|---|---|---|
| **XSS / script execution / origin escape via email HTML** | Email HTML is never inserted into the app DOM (`noDangerouslySetInnerHtml` Biome error). Served exclusively from `GET /render/{project}/{id}` inside `<iframe sandbox="allow-popups allow-popups-to-escape-sandbox">` with SPEC 12.1 CSP (`sandbox` without `allow-scripts`/`allow-same-origin`/`allow-forms`, `default-src 'none'`, `form-action 'none'`, `base-uri 'none'`). `internal/render` rewrites via `golang.org/x/net/html` (injects `no-referrer` + `<base target="_blank">`, drops `<base>`, `<meta http-equiv="refresh">`, prefetch/preload `<link>`, and recursively rewrites `<noscript>`, `<svg>`/`<math>` raw-text elements, and `iframe srcdoc`). | `internal/render/render_test.go`, `testdata/hostile/` corpus, `web/e2e/hostile-render.spec.ts` |
| **Remote tracking pixel / CSS exfiltration** | Render CSP defaults to `img-src data: cid:` (blocking external images, fonts, stylesheets, frames, objects). Remote image loading is per-message opt-in (`?images=1`, disabled when `MAILCUBBY_RENDER_REMOTE_IMAGES=off`). `Referrer-Policy: no-referrer` and `X-DNS-Prefetch-Control: off` prevent referrer and DNS leaks. | `internal/api/headers_test.go`, `web/e2e/hostile-render.spec.ts` |
| **Active content execution via downloads / attachments** | Attachments and `.eml` downloads on `/api/v1/.../attachments/{attachment_id}` force `Content-Disposition: attachment` (inline only for raster PNG/JPEG/GIF/WebP with `?inline=1`), `X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY`, `Content-Security-Policy: sandbox; default-src 'none'`, and coerce HTML/XHTML/SVG/XML/JS/multipart to `application/octet-stream`. Raw/HTML sources are served as `text/plain; charset=utf-8` with `nosniff` and attachment CSP. Inline PDF previews live in a separate trust zone at `GET /render/{project}/{id}/attachments/{attachment_id}` (ADR 0009) gated by `MAILCUBBY_RENDER_INLINE_PDF` (`404` when `false`): it enforces coerced `application/pdf` plus byte-0 `%PDF-` magic validation (`415` on forged HTML/SVG/polyglots), `X-Content-Type-Options: nosniff`, and a non-sandbox PDF CSP (`default-src 'none'`, no `script-src`, `frame-ancestors 'self'`). | `internal/api/headers_test.go`, `internal/api/api_test.go`, `internal/api/render_pdf_test.go`, `testdata/hostile/13-forged-pdf-html.eml`, `web/e2e/pdf-preview.spec.ts` |
| **Cross-tenant data leakage** | Every tenant store method takes `projectID` explicitly and filters every referenced tenant table (`isolation_test.go` SQL lint). Middleware resolves `{project}` once per request and returns `404` on inaccessible projects. `projects.id` is `AUTOINCREMENT` (migration 00003) so deleted IDs are never reused. SSE filters by live membership set, drops deleted project IDs immediately, and closes streams on logout/revocation/disable/delete. Viewers never see `envelope.auth_user`. | `internal/store/isolation_test.go`, `internal/api/isolation_test.go`, `internal/api/project_id_reuse_test.go`, `internal/api/viewer_test.go` |
| **Privilege escalation & broken access control** | Single route table (`internal/api/routes.go`) mapped to `internal/auth/permissions.go` (`Allowed`, `EffectiveTokenRole`, `CanReadTechnical`). Last active admin (with password) and sole project owner cannot be removed/deleted (`409`). Project invites cannot set passwords on existing accounts (`409 login_required`). | `internal/api/authz_matrix_test.go`, `internal/api/members_invites_test.go`, `internal/api/log_redaction_test.go` |
| **CSRF & session hijacking** | `HttpOnly`, `SameSite=Lax`, `Secure` (on `https://`) session cookies; idle and absolute expiry enforced; unsafe cookie requests require both matching `Origin`/`Referer` and `X-CSRF-Token` (kept in memory, never `localStorage`). Local mode (no cookies) rejects cross-origin unsafe browser requests with stdlib `http.CrossOriginProtection` (`Sec-Fetch-Site`, else `Origin` vs `Host`), so a web page cannot create or delete data on a developer's instance; DNS rebinding is out of scope, as in Mailpit (bind to `127.0.0.1`). Password change/reset revokes other/all sessions, outstanding reset tokens, and open SSE streams (leaving personal API tokens active; disabling a user revokes both sessions and all API tokens). Post-login `returnTo` rejects external origins, backslashes, control chars, and protocol-relative paths. | `internal/api/auth_test.go`, `internal/api/cross_origin_test.go`, `internal/api/log_redaction_test.go`, `web/src/features/auth/auth.test.tsx` |
| **Credential brute force & enumeration** | Argon2id (`m=19456, t=2, p=1`, semaphore of 2) with dummy-hash verification for unknown/disabled/passwordless users. Atomic `Reserve`/`Cancel` rate limits on HTTP login (`MAILCUBBY_LOGIN_RATE_LIMIT` per IP+email and 5x per IP) and SMTP AUTH (`MAILCUBBY_SMTP_AUTH_MAX_FAILURES` per (IP, username) and 5x per IP, 1 s failure delay, `smtp.auth_lockout` audit). `20/15m` per-IP limits on invite and password-reset endpoints; `MAILCUBBY_API_RATE_LIMIT` token bucket per session/token in server mode. Server-mode SMTP requires TLS before AUTH unless `MAILCUBBY_SMTP_ALLOW_INSECURE_AUTH=true`. | `internal/ratelimit/*_test.go`, `internal/api/rate_limit_test.go`, `internal/smtpd/server_mode_test.go`, `internal/smtpd/auth_lockout_test.go` |
| **Resource exhaustion / DoS** | SMTP total and per-IP connection limits (`limitListener`), `MaxMessageBytes` (25 MiB default, max 100 MiB), `MaxRecipients` (100), bounded parse semaphore (`2 * GOMAXPROCS`), 50 auto-tag cap per message, 10 MiB `cid:` inline render cap, per-project SMTP rate limit (`450`), instance storage quota (`452`), retention sweeper and orphan blob GC, 1 MiB JSON request body cap, HTTP server timeouts, SSE per-user connection cap (10) and slow-consumer disconnect (256 buffer), `/messages/wait` timeout cap (`MAILCUBBY_API_WAIT_MAX_TIMEOUT`, default `120s`), server-mode per-request `MAILCUBBY_API_RATE_LIMIT`, and 256-event bus buffer (no separate per-user concurrent wait cap). | `internal/smtpd/limit_listener_test.go`, `internal/ingest/ingest_test.go`, `internal/app/retention_quota_test.go`, `internal/retention/*_test.go` |
| **SQL injection & path traversal** | All SQL is sqlc-generated parameterized queries or `internal/search` fixed fragments + bind parameters (fuzz-tested). Blob paths are built solely from integer project IDs and ULIDs with strict validation (`internal/blob`). | `internal/search/search_test.go` (fuzz), `internal/blob/blob_test.go` |
| **Secret leakage in logs or storage** | Access and panic logs never log query strings, redact `Authorization`/`Cookie`/`Set-Cookie`/`X-CSRF-Token`, and replace token segments in `/api/v1/invites/*`, `/api/v1/password-reset/*`, `/invite/*`, `/reset/*` with `[REDACTED]`. Decrypted SMTP passwords are never logged or stored in plaintext. Active link checks never log checked URLs or raw `*url.Error` strings (only `project_id`, `message_id`, counts, classified error codes, and duration). `app.key` is created atomically with `0600`. Static analysis (`gosec`) and CI vulnerability scanning (`govulncheck`). | `internal/api/log_redaction_test.go`, `internal/linkcheck/checker_test.go`, `internal/secrets/secrets_test.go`, `.github/workflows/ci.yml` |
| **SSRF & DNS rebinding via active link checking** | Active checking (`POST .../links/check`) is opt-in in server mode (`MAILCUBBY_LINK_CHECK_ENABLED=false` default), restricted to `PermMember`, rate-limited to `10/m` per session/token, and restricted to URLs extracted from the target message (`400` on arbitrary URLs). `internal/linkcheck` enforces `Proxy: nil`, `Jar: nil`, `InsecureSkipVerify: false`, custom `DialContext` resolving via `LookupNetIP` without TOCTOU, trailing-dot normalization, IPv6 zone-ID rejection, `ip.Unmap()`, full private/loopback/IMDS/ULA/CGNAT/NAT64/6to4/Teredo/IPv4-compatible/translated denylist, direct literal IP dialing preserving `Host`/SNI, max 5 validated redirects, 1 KiB discard cap, bounded concurrency (`5` per request, `16` global), and tenant-scoped LRU caching (`{projectID, msgID}`). | `internal/linkcheck/ssrf_test.go`, `internal/linkcheck/checker_test.go`, `internal/api/link_check_test.go`, `internal/api/authz_matrix_test.go`, `internal/api/isolation_test.go` |
| **DNS rebinding & cross-origin abuse on `/mcp`** | Local mode validates `Host` strictly against loopback (`localhost`, `127.0.0.1`, `::1`) or `MAILCUBBY_BASE_URL`, rejects cross-site `Sec-Fetch-Site`, and rejects foreign or `"null"` `Origin` headers (`403`). Server mode keeps MCP disabled by default (`MAILCUBBY_MCP_ENABLED=false`), rejects ambient browser cookies (`403`), requires `Authorization: Bearer` personal API tokens (`PermMCP`, `401` + `WWW-Authenticate` on failure), validates any present `Origin` against `MAILCUBBY_BASE_URL`, rejects JSON-RPC batch arrays (`-32600`), and enforces `MAILCUBBY_API_RATE_LIMIT` per token. | `internal/mcp/security_test.go`, `internal/mcp/protocol_test.go`, `internal/api/mcp_test.go`, `internal/api/authz_matrix_test.go` |
| **Indirect prompt injection & context flooding via MCP** | MCP is 100% read-only (zero write/delete/tag/send tools) and makes zero outbound network requests (`LinkExtractor` exposes only offline `Extract`, never `Check`). `initialize.instructions` and every email-derived tool response (`untrusted_content: true` + `notice`, including single-use link warnings) mark email data untrusted. Per-tool caps (`limit` 50, `max_text_bytes`/`max_bytes` 128 KiB, 200 links, 64 KiB headers), 64 KiB request cap, 256 KiB total JSON-RPC response cap, and `wait_for_message` 60 s / 4-per-principal / 16-global caps prevent memory and context exhaustion. | `internal/mcp/tools_test.go`, `internal/api/mcp_test.go`, `internal/api/mcp_tools_test.go`, `internal/api/isolation_test.go`, `internal/api/log_redaction_test.go` |

### 10.4 Residual risks and operator responsibilities

- **Local mode has no authentication**: `MAILCUBBY_MODE=local` is strictly for local development and must never be exposed to untrusted networks.
- **In-memory rate limiting**: sliding-window and token-bucket counters live in process memory and reset on restart.
- **Personal API tokens survive password changes and resets**: changing a password (`PATCH /api/v1/auth/me`) or completing a password reset (`POST /api/v1/password-reset/{token}`) deletes sessions and closes open SSE streams, but intentionally leaves the user's personal API tokens active so routine password resets do not disrupt CI/test automation. If account compromise is suspected, revoke API tokens separately (`DELETE /api/v1/tokens/{id}` or the Account UI), or have an admin disable the user (`PATCH /api/v1/admin/users/{id}` with `disabled: true`) to immediately revoke both sessions and all API tokens.
- **Long-poll `/messages/wait` concurrency**: each waiting request lifts the HTTP write deadline, holds one HTTP connection and one project-scoped event bus subscription (256-event buffer, returning `503` if the buffer overflows or on shutdown) for up to `MAILCUBBY_API_WAIT_MAX_TIMEOUT` (default `120s`), and consumes one token from `MAILCUBBY_API_RATE_LIMIT` in server mode. Unlike SSE (`MAILCUBBY_SSE_MAX_CONNECTIONS_PER_USER`), Mailcubby does not enforce a separate per-user or per-token concurrent wait cap; concurrent waits are bounded by `MAILCUBBY_API_WAIT_MAX_TIMEOUT`, `MAILCUBBY_API_RATE_LIMIT`, HTTP server/OS resources, and reverse-proxy limits. Operators serving untrusted tenants should keep `MAILCUBBY_API_WAIT_MAX_TIMEOUT` conservative and apply connection limits at the reverse proxy.
- **Reverse proxy configuration**: operators running behind Caddy/Traefik/nginx must set `MAILCUBBY_TRUSTED_PROXIES` accurately so client IP extraction for rate limiting and audit logs cannot be spoofed via `X-Forwarded-For`, and must terminate HTTPS with `MAILCUBBY_BASE_URL=https://...` so `Secure` cookies and HSTS apply. `deploy/compose.server.yml` defaults `MAILCUBBY_TRUSTED_PROXIES` to RFC 1918 private ranges (`172.16.0.0/12,10.0.0.0/8,192.168.0.0/16`) because `:8025` is only reachable on the internal Docker bridge behind Caddy (which overwrites client `X-Forwarded-For`); narrow it to the specific proxy subnet or IP if Mailcubby's HTTP port is directly reachable from other private-network hosts.
- **Server-mode recipient routing**: enabling `recipient_routing_enabled` on a project permits unauthenticated SMTP delivery to routed addresses; operators enabling it should firewall SMTP access to trusted networks.
- **Database host security**: compromise of both `MAILCUBBY_APP_KEY` and `app.db` allows decrypting stored SMTP credentials; keep `MAILCUBBY_APP_KEY` outside backups or in a secret manager.
- **Active link checker egress & stateful URLs (ADR 0010)**: when `MAILCUBBY_LINK_CHECK_ENABLED=true`, checking external links reveals the Mailcubby server's egress IP to target hosts and may consume or trigger stateful single-use URLs (password resets, magic links, one-click unsubscribe) if a member triggers a check on them; internal services hosted on public IP addresses behind IP allowlists remain reachable unless restricted by egress firewall rules.
- **AI-agent prompt injection outside Mailcubby & MCP wait resources (ADR 0011)**: captured emails cannot mutate Mailcubby state or trigger outbound requests through Mailcubby's read-only MCP endpoint, but a poorly sandboxed AI agent that also has browser or shell tools could still act on malicious instructions or visit single-use links read from an email; the `initialize` instructions, `untrusted_content` notices, and `get_message_links` warning mitigate this at the data boundary. `wait_for_message` holds an HTTP connection and event-bus subscription while waiting, bounded by `min(60s, MAILCUBBY_API_WAIT_MAX_TIMEOUT)` and an internal concurrent cap of 4 per principal / 16 global. In `MAILCUBBY_MODE=local`, any local process able to send loopback `Host` requests can access `/mcp` without authentication; set `MAILCUBBY_MCP_ENABLED=false` to disable it locally.
