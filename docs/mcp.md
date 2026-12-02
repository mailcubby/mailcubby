# MCP server (AI agents)

Connect Claude Code, Cursor, Codex or Antigravity to Mailcubby's built-in, read-only MCP server so AI agents can read your test emails.

Back to the [README](../README.md).

Mailcubby ships with a built-in, stateless, **strictly read-only** [Model Context Protocol (MCP)](https://modelcontextprotocol.io/) Streamable HTTP endpoint at `POST /mcp` (protocol revisions `2025-11-25`, `2025-06-18`, and `2025-03-26`).

It exposes 8 read-only tools with zero write operations and zero outbound network calls:

- `list_projects` — list accessible projects and counters
- `list_messages` — list or search messages using Mailcubby's FTS5 query syntax
- `get_message` — read message metadata, bounded plain-text body, and attachment metadata
- `wait_for_message` — wait live for a matching email without polling
- `get_message_links` — offline-only link extraction (never performs active HTTP link checks)
- `get_message_html_check` — offline `caniemail.com` HTML/CSS email-client compatibility report
- `get_message_headers` — ordered RFC 5322 headers with optional name filter
- `get_message_html` — bounded raw HTML part as plain text for template debugging

Copy-paste configurations are also shown in the web UI under **Project settings > API**.

## Local mode (enabled by default, no authentication)

In `MAILCUBBY_MODE=local`, `MAILCUBBY_MCP_ENABLED` defaults to `true` and accepts loopback requests at `http://localhost:8025/mcp` (hardened with strict `Host`, `Origin`, and `Sec-Fetch-Site` anti-DNS-rebinding checks). Set `MAILCUBBY_MCP_ENABLED=false` to disable it locally.

**Antigravity** (`~/.gemini/config/mcp_config.json`)

```json
{
  "mcpServers": {
    "mailcubby": {
      "serverUrl": "http://localhost:8025/mcp"
    }
  }
}
```

**Claude Code** (`.mcp.json`)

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

**Cursor** (`.cursor/mcp.json`)

```json
{
  "mcpServers": {
    "mailcubby": {
      "url": "http://localhost:8025/mcp"
    }
  }
}
```

**Codex** (`~/.codex/config.toml`)

```toml
[mcp_servers.mailcubby]
url = "http://localhost:8025/mcp"
```

## Server mode (opt-in, Bearer API token required)

In `MAILCUBBY_MODE=server`, `MAILCUBBY_MCP_ENABLED` defaults to `false`. Enable it explicitly with `MAILCUBBY_MCP_ENABLED=true`, then create a **`read`-scope** personal API token in **Account > API tokens** (optionally restricted to a single project) and export it as `MAILCUBBY_TOKEN` (Claude Code, Cursor and Codex read it from the environment; Antigravity needs the token pasted into its config). Browser session cookies are rejected on `/mcp`; full RBAC, `viewer_hide_technical`, tenant isolation, and `MAILCUBBY_API_RATE_LIMIT` apply.

**Antigravity** (`~/.gemini/config/mcp_config.json`)

Antigravity does not expand environment variables in `headers`, so replace `YOUR_READ_TOKEN` with the token itself. This is a global file outside your repository; never commit the token.

```json
{
  "mcpServers": {
    "mailcubby": {
      "serverUrl": "https://mail.example.com/mcp",
      "headers": {
        "Authorization": "Bearer YOUR_READ_TOKEN"
      }
    }
  }
}
```

**Claude Code** (`.mcp.json`)

```json
{
  "mcpServers": {
    "mailcubby": {
      "type": "http",
      "url": "https://mail.example.com/mcp",
      "headers": {
        "Authorization": "Bearer ${MAILCUBBY_TOKEN}"
      }
    }
  }
}
```

**Cursor** (`.cursor/mcp.json`; Cursor only expands the `${env:NAME}` form)

```json
{
  "mcpServers": {
    "mailcubby": {
      "url": "https://mail.example.com/mcp",
      "headers": {
        "Authorization": "Bearer ${env:MAILCUBBY_TOKEN}"
      }
    }
  }
}
```

**Codex** (`~/.codex/config.toml`)

```toml
[mcp_servers.mailcubby]
url = "https://mail.example.com/mcp"
bearer_token_env_var = "MAILCUBBY_TOKEN"
```
