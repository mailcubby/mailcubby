# ADR 0011: Built-in read-only MCP Streamable HTTP endpoint (stdlib, zero dependencies)

- Status: Accepted
- Date: 2026-11-28

## Context

Developers increasingly use AI coding agents (Google Antigravity, Claude Code, Cursor, OpenAI Codex) to build and verify transactional email flows—checking verification codes, password-reset templates, headers, links, and HTML client compatibility during local development and staging tests (SPEC 14.5). Today, agents must shell out to `curl` against the REST API or ask the developer to copy details from the web UI.

Adding native Model Context Protocol (MCP) support to Mailcubby raises five architectural and security decisions:

1. **Dependencies and binary footprint**: Official or third-party Go MCP SDKs add new module dependencies, JSON Schema reflection packages, and protocol abstractions for features Mailcubby does not need (resources, prompts, sampling, elicitation, OAuth 2.1 dynamic client registration). Mailcubby's core principles are "Stdlib first" (ARCHITECTURE 1.3), zero unnecessary dependencies, and a ~9 MB compressed static image.
2. **Transport and endpoint path**: Modern MCP clients standardize on the **Streamable HTTP** transport (MCP spec `2025-03-26`, `2025-06-18`, `2025-11-25`) over HTTP `POST`, while legacy clients sometimes use `stdio` subprocesses. We must decide between `/mcp` and `/api/v1/mcp`, and whether to also ship a `mailcubby mcp` stdio subcommand in v1.
3. **DNS rebinding and cross-origin attacks in local mode**: Unlike ordinary REST endpoints protected by `http.CrossOriginProtection` (FR-045), a local unauthenticated MCP endpoint is a high-value target for DNS rebinding (where an attacker-controlled domain resolves to `127.0.0.1` so `Origin` and `Host` both match `evil.example:8025`, bypassing `Origin == Host` checks). The MCP transport specification explicitly mandates `Origin` validation and host/loopback protections.
4. **Multi-tenant authentication and defaults in server mode**: In `MAILCUBBY_MODE=server`, a single instance serves many agencies and client projects. Allowing ambient browser session cookies on `/mcp` would introduce unnecessary CSRF exposure, and enabling an AI-agent endpoint by default without operator consent would widen the attack surface of existing deployments.
5. **AI-agent-specific threats (indirect prompt injection and context flooding)**: Captured emails are attacker-controlled untrusted input. An email body, subject, link, or header may contain indirect prompt-injection instructions attempting to exfiltrate data, delete messages, or trigger outbound HTTP requests (such as consuming single-use password-reset links via active link checking). Huge email bodies or raw MIME dumps can also exhaust an agent's context window or server memory.

## Decision

Implement a built-in, stateless, **100% read-only** MCP Streamable HTTP endpoint directly in the single `mailcubby` binary using only the Go standard library (`net/http`, `encoding/json`)—requiring **zero new Go/npm dependencies** and **zero SQLite schema migrations**.

### 1. Zero-dependency stdlib implementation (`internal/mcp`)

- Implement the required JSON-RPC 2.0 + MCP Streamable HTTP protocol subset in a dedicated `internal/mcp` package (~350–500 lines for framing, version negotiation, transport security checks, static JSON Schema definitions, and tool dispatch) with zero third-party SDKs.
- Supported JSON-RPC 2.0 methods:
  - `initialize`: negotiates protocol version (`2025-11-25`, `2025-06-18`, `2025-03-26`), advertises `capabilities: { tools: { listChanged: false } }`, `serverInfo: { name: "mailcubby", version }`, and concise security `instructions` stating that all email fields are untrusted data.
  - `notifications/initialized` (and `notifications/cancelled` / other notifications without `id`): returns HTTP `202 Accepted` with an empty body.
  - `ping`: returns `{}`.
  - `tools/list`: returns static tool definitions with JSON Schema `inputSchema` and MCP `annotations` (`readOnlyHint: true`, `destructiveHint: false`, `openWorldHint: false`, plus per-tool `idempotentHint`).
  - `tools/call`: dispatches to the registered read-only tools and returns both `content: [{ type: "text", text: "<json>" }]` (for `2025-03-26` compatibility) and `structuredContent: { ... }` (for `2025-06-18+` clients).
- **Stateless transport (no `Mcp-Session-Id`)**: Per the MCP Streamable HTTP specification, server-issued session IDs are optional. Omitting stateful sessions prevents in-memory session exhaustion, survives server restarts cleanly, and guarantees that API token revocation, user disabling, or membership removal takes effect immediately on the very next request.
- **No JSON-RPC batching**: Reject JSON array batches with JSON-RPC `-32600 Invalid Request` (aligned with MCP `2025-06-18+` and preventing rate-limit amplification where one HTTP request bundles hundreds of tool calls).
- If future releases require stateful MCP subscriptions, resources, or OAuth 2.1 DCR, introducing an SDK can be re-evaluated in a separate ADR.

### 2. Route choice (`POST /mcp`) and deferral of `mailcubby mcp` stdio

- **Mount at `/mcp` (not `/api/v1/mcp`)**:
  - Matches the canonical path expected across the MCP ecosystem (`http://localhost:8025/mcp`, `https://mail.example.com/mcp`).
  - Keeps MCP protocol versioning (`MCP-Protocol-Version`) decoupled from Mailcubby's REST API `/api/v1` contract.
  - Clearly separates JSON-RPC 2.0 semantics from the REST API's resource/envelope conventions while still registering `POST /mcp` in the single route table (`internal/api/routes.go`) and `internal/api/openapi.yaml` (preserving 1:1 parity in `TestRoutesMatchOpenAPISpec` and full coverage in `TestAuthorizationMatrix`).
- **HTTP method and header contract**:
  - `POST /mcp`: requires `Content-Type: application/json` (otherwise `415 Unsupported Media Type`), accepts `Accept` matching `application/json` or `*/*` (otherwise `406 Not Acceptable`), validates `MCP-Protocol-Version` when present against supported versions (otherwise `400 Bad Request`; omitted defaults to `2025-03-26`), and caps the JSON-RPC request body at **64 KiB** (within the global 1 MiB limit). Responses carry `Content-Type: application/json; charset=utf-8`, `Cache-Control: private, no-store`, and the standard app security headers (SPEC 12.3).
  - `GET /mcp` and `DELETE /mcp` (and other unsupported methods on `/mcp`): return `405 Method Not Allowed` with `Allow: POST` (per the Streamable HTTP spec for stateless servers without server-initiated SSE streams). Unknown subpaths under `/mcp/*` return JSON `404`.
  - Reserve `/mcp` in `internal/web/handler.go` (`isReservedPrefix`) so it never falls back to the SPA `index.html`, proxy `/mcp` in `web/vite.config.ts` for `make dev`, and add `mcp` to `reservedSlugs` (SPEC 7.3) for consistency with `api`, `render`, `events`, `healthz`, and `readyz`.
- **Defer `mailcubby mcp` stdio subcommand**:
  - All target modern clients (Antigravity, Claude Code, Cursor, Codex) support Streamable HTTP natively.
  - A direct-SQLite stdio command would bypass server-mode auth/RBAC/rate-limits/audit and lose access to the live in-process `events.Bus` needed by `wait_for_message`; a thin stdio-to-HTTP bridge adds extra CLI surface for minimal benefit when Docker/Homebrew users can point directly at `http://localhost:8025/mcp`. A stdio bridge remains a clean future option if demand arises.

### 3. Modes, feature toggle, authentication, and transport security

- **Configuration toggle `MAILCUBBY_MCP_ENABLED`** (boolean):
  - Default **`true` in `local` mode** (zero-config developer ergonomics, matching `MAILCUBBY_LINK_CHECK_ENABLED` in ADR 0010).
  - Default **`false` in `server` mode** (explicit instance-level opt-in for multi-tenant deployments, matching ADR 0010).
  - Exposed in `GET /api/v1/meta` as `features.mcp` (boolean).
  - When disabled, `POST /mcp` returns HTTP `403 Forbidden` with `code: "feature_disabled"` (after transport/auth checks so unauthenticated callers in server mode still receive `401`).
- **Local mode (`MAILCUBBY_MODE=local`) transport defenses**:
  - Zero-config access at `http://localhost:8025/mcp` acting as the implicit local operator.
  - **Strict `Host` validation (anti-DNS-rebinding)**: reject with `403 Forbidden` unless the request `Host` hostname is loopback (`localhost`, `127.0.0.1`, `::1`, with or without port) or matches the configured `MAILCUBBY_BASE_URL` host.
  - **Strict `Origin` and `Sec-Fetch-Site` validation**: if `Sec-Fetch-Site` is present and is not `same-origin` or `none`, reject with `403`. If `Origin` is present, it MUST NOT be `"null"` and MUST be a loopback origin (`http(s)://localhost[:port]`, `http(s)://127.0.0.1[:port]`, `http(s)://[::1][:port]`) or match `MAILCUBBY_BASE_URL`; otherwise reject with `403`. Native CLI/IDE clients that omit `Origin` succeed as long as `Host` is valid.
- **Server mode (`MAILCUBBY_MODE=server`) authentication and authorization**:
  - **Bearer API tokens only (`PermMCP`)**: `POST /mcp` accepts **exclusively** `Authorization: Bearer mailcubby_...` personal API tokens.
    - Unauthenticated / invalid / expired / revoked tokens / disabled users receive `401 Unauthorized` with `WWW-Authenticate: Bearer realm="mailcubby"`.
    - Cookie-authenticated browser sessions (`PrincipalUser`) receive `403 Forbidden` ("MCP endpoint requires a personal API token"), eliminating browser cookie/CSRF exposure on `/mcp`.
    - In `csrfMiddleware`, `POST /mcp` does not require an `Origin` header when absent (so missing-token CLI clients receive `401`, not `403`), but **if `Origin` is present**, it MUST match `MAILCUBBY_BASE_URL` (rejecting foreign origins and `"null"` with `403`).
  - **Full FR-066 and multi-tenant isolation parity**:
    - Both `read` and `write` tokens are accepted (all v1 tools are read-only; documentation and UI snippets recommend `read` tokens scoped to a single project).
    - Project-scoped tokens (`TokenProjectID != nil`) see only their pinned project in `list_projects` and receive a generic `"project not found"` tool error for any other project slug (matching REST `404` non-disclosure).
    - Every project-scoped tool resolves access through one shared helper (`resolveMCPProject`) enforcing membership, `TokenProjectID`, `project.admin_access` audit entries for implicit admin access, and `auth.CanReadTechnical(effectiveRole, userRole, settings)` (`viewer_hide_technical` applies whenever the token owner's own project role is `viewer`).
    - `envelope.auth_user` (SMTP username) is omitted for all API token callers (`ActionReadSMTP` is denied to tokens under FR-050/FR-066).
    - Every store call passes the resolved `projectID` explicitly; zero SQL changes or global bypasses are introduced.
  - **Rate limiting**: `apiRateLimitMiddleware` covers `/mcp` in server mode, enforcing `MAILCUBBY_API_RATE_LIMIT` per API token (`429` with `Retry-After`).

### 4. Read-only v1 tool catalog (8 tools)

All v1 tools are strictly read-only, perform zero mutations, and make zero outbound network requests (`readOnlyHint: true`, `destructiveHint: false`, `openWorldHint: false`):

| Tool | `idempotentHint` | Technical gate (`CanReadTechnical`) | Purpose & bounds |
|---|---|---|---|
| `list_projects` | `true` | No | Lists accessible projects (`slug`, `name`, `role`, counters, `last_message_at`). |
| `list_messages` | `true` | No | Lists or searches messages in a project (newest first), reusing `internal/search` FTS5 + operator syntax (`query`, `tag`, `limit` default 20 / max 50, `cursor`). Unified single tool instead of separate `list_messages`/`search_messages` to avoid LLM tool-selection ambiguity while matching `GET /api/v1/projects/{project}/messages`. |
| `get_message` | `true` | Partial (`envelope`, `parse_warnings`) | Returns message metadata, bounded text body (`max_text_bytes` default 32 KiB, min 1 KiB, max 128 KiB, UTF-8 safe truncation with `text_truncated`), attachment metadata (never binary bytes), and optional `envelope` (without `auth_user` for tokens) and `parse_warnings` when `CanReadTechnical()` holds. Never marks the message seen; never returns raw HTML by default. |
| `wait_for_message` | `false` | No | Reuses the FR-078 `events.Bus` + `internal/search` wait pattern (`project`, optional `query`, optional `since` ULID/RFC 3339/`now`, `timeout_seconds` default 30 / max `min(60, MAILCUBBY_API_WAIT_MAX_TIMEOUT)`). Lifts HTTP write deadline via `http.ResponseController`, stops cleanly on `ctx.Done()` or `shutdownCh`, enforces an internal MCP concurrent-wait cap (4 per principal, 16 global), and returns `{ timed_out: true, message: null }` on timeout. |
| `get_message_links` | `true` | Yes | **Offline-only** link extraction via `internal/linkcheck.Extract` (FR-120). **Never** triggers active HTTP link checking (`linkcheck.Check`). Capped at 200 links with `truncated` flag; includes caution that extracted links are untrusted and may be single-use tokens. |
| `get_message_html_check` | `true` | Yes | Offline `caniemail.com` compatibility report via `internal/compat.Check` (FR-079). Supports `only_issues` (default `true` to minimize token usage) and `client_family` (`all`, `gmail`, `outlook`, `apple-mail`, `yahoo`, `other`). Returns a tool error (`isError: true`) when the message has no HTML part. |
| `get_message_headers` | `true` | Yes | Returns ordered RFC 5322 headers (`[{ name, value }]`) with optional case-insensitive `filter` substring on header name, capped at 64 KiB total with `truncated` flag. Kept separate from `get_message` to avoid flooding context with DKIM/ARC headers. |
| `get_message_html` | `true` | Yes | Returns the raw HTML part as plain text (`max_bytes` default 64 KiB, min 1 KiB, max 128 KiB, UTF-8 safe truncation with `truncated` flag) so an agent debugging a `get_message_html_check` failure can inspect the template markup. Never rendered or executed. |

- **No write tools in v1 (`send_test_email`, delete, tags excluded)**: Keeping MCP 100% read-only guarantees that indirect prompt injection in a captured email cannot mutate or wipe an inbox through Mailcubby's MCP server, and lets documentation and UI snippets recommend least-privilege `read`-scope API tokens. Write operations remain available via SMTP (`mailcubby sendmail`) and the REST API.

### 5. AI-agent security controls, logging, and UX

- **Prompt-injection containment**:
  - `initialize.instructions` explicitly instructs clients that captured email content is untrusted data.
  - Every tool response carrying email-derived data wraps results with `"untrusted_content": true` and a concise `"notice"` warning not to follow instructions embedded in subjects, bodies, headers, links, or filenames.
  - Strict byte/item caps per tool plus a 256 KiB total JSON-RPC response cap prevent context-window and memory exhaustion.
  - Structural containment: zero write tools, zero active outbound HTTP calls, zero SMTP password or token disclosure.
- **Log redaction**: Structured logs record only `request_id`, `mcp_method`, `mcp_tool`, `project_id`, `duration_ms`, `is_error`, and `principal`—never `Authorization` headers, JSON-RPC `arguments`, search queries, email bodies, or extracted URLs (verified by `TestIntegrationLogRedactionNoSecrets`).
- **Developer UX**: Project settings > **API** adds an **MCP server (AI agents)** section showing endpoint URL, enabled/disabled status, and copy-paste configuration snippets for **Antigravity**, **Claude Code**, **Cursor**, and **Codex** (local mode without auth; server mode referencing `$MAILCUBBY_TOKEN` / `bearer_token_env_var` with a `read` token recommendation).

## Consequences

- **Zero new dependencies and zero database migrations**: Binary size (~9 MB compressed), build speed, and `govulncheck` surface remain unchanged.
- **Safe defaults in both modes**: Local developers get immediate zero-config MCP access (`http://localhost:8025/mcp`) hardened against DNS rebinding and cross-origin attacks; multi-tenant server deployments keep MCP disabled until explicitly enabled (`MAILCUBBY_MCP_ENABLED=true`) and require personal Bearer API tokens honoring full RBAC and tenant isolation.
- **Full verification alignment**: `POST /mcp` participates in `TestAuthorizationMatrix`, `TestRoutesMatchOpenAPISpec`, `TestRouteClassSecurityHeaders`, `TestTwoTenantIsolation`, `TestIntegrationLogRedactionNoSecrets`, and `scripts/check-spec-frs.sh` (`FR-125`).
- **Residual risks (to be recorded in `docs/ARCHITECTURE.md` section 10.4)**:
  - Prompt injection cannot mutate Mailcubby state through MCP, but a poorly sandboxed AI agent that also has browser/shell tools could still act on malicious instructions or visit single-use links read from an email; the `initialize` instructions, `untrusted_content` notice, and `get_message_links` warning mitigate this at the data boundary.
  - Like `/messages/wait`, `wait_for_message` holds an HTTP connection and event-bus subscription while waiting; the 60 s cap and internal concurrent-wait cap (4 per principal / 16 global) bound resource usage.
  - `MAILCUBBY_MODE=local` remains unauthenticated for local loopback clients (including any local process on the developer's machine); developers who want no MCP listener locally can set `MAILCUBBY_MCP_ENABLED=false`.
