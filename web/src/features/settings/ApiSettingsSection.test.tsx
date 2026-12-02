import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ApiSettingsContent } from "@/features/settings/ApiSettingsSection";
import { api, type MetaResponse, type ProjectDetail } from "@/lib/api";
import * as clipboard from "@/lib/clipboard";

vi.mock("@tanstack/react-router", () => ({
  Link: ({ to, className, children }: { to: string; className?: string; children: ReactNode }) => (
    <a href={to} className={className}>
      {children}
    </a>
  ),
}));

function makeProject(): ProjectDetail {
  return {
    id: 1,
    slug: "shop",
    name: "Shop",
    color: "teal",
    role: "owner",
    message_count: 3,
    unread_count: 1,
    size_bytes: 4096,
    last_message_at: "2026-11-29T10:00:00.000Z",
    created_at: "2026-11-29T09:00:00.000Z",
    updated_at: "2026-11-29T09:00:00.000Z",
    settings: {
      retention_max_age: null,
      retention_max_messages: null,
      retention_max_bytes: null,
      recipient_routing_enabled: false,
      plus_address_tags: true,
      viewer_hide_technical: true,
      members_can_reveal_smtp: false,
    },
  };
}

function makeMeta(overrides?: Partial<MetaResponse>): MetaResponse {
  return {
    mode: "local",
    version: "0.3.0-dev",
    instance_name: "Mailcubby",
    setup_required: false,
    base_url: "http://localhost:8025",
    features: {
      remote_images: "opt-in",
      recipient_routing: false,
      inline_pdf: true,
      link_check: true,
      mcp: true,
    },
    inbox_domain: "",
    smtp: {
      host: "localhost",
      port: 1025,
      tls_mode: "none",
    },
    ...overrides,
  };
}

function renderApiSettings(meta: MetaResponse | "pending", project = makeProject()) {
  if (meta === "pending") {
    vi.spyOn(api, "GET").mockReturnValue(
      new Promise(() => {
        // intentionally pending
      }) as ReturnType<typeof api.GET>,
    );
  } else {
    vi.spyOn(api, "GET").mockResolvedValue({
      data: meta,
      response: new Response(JSON.stringify(meta), { status: 200 }),
    } as Awaited<ReturnType<typeof api.GET>>);
  }

  const client = new QueryClient({
    defaultOptions: {
      queries: { retry: false },
    },
  });

  return render(
    <QueryClientProvider client={client}>
      <ApiSettingsContent project={project} />
    </QueryClientProvider>,
  );
}

describe("ApiSettingsSection MCP server card (FR-125)", () => {
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it("renders enabled MCP card in local mode with all 4 client tabs, keyboard switching, and copy actions", async () => {
    const copySpy = vi.spyOn(clipboard, "copyToClipboard").mockResolvedValue(true);

    renderApiSettings(makeMeta({ mode: "local", base_url: "http://localhost:8025" }));

    const mcpRegion = screen.getByRole("region", { name: "MCP server (AI agents)" });
    await waitFor(() => {
      expect(within(mcpRegion).getByText("Enabled")).toBeTruthy();
    });

    expect(within(mcpRegion).getByText("http://localhost:8025/mcp")).toBeTruthy();
    expect(within(mcpRegion).queryByRole("status")).toBeNull();

    // Default tab is Antigravity with zero authentication.
    const tablist = within(mcpRegion).getByRole("tablist", { name: "MCP clients" });
    const antigravityTab = within(tablist).getByRole("tab", { name: "Antigravity" });
    const claudeTab = within(tablist).getByRole("tab", { name: "Claude Code" });
    const cursorTab = within(tablist).getByRole("tab", { name: "Cursor" });
    const codexTab = within(tablist).getByRole("tab", { name: "Codex" });

    expect(antigravityTab.getAttribute("aria-selected")).toBe("true");
    expect(within(mcpRegion).getByText("~/.gemini/config/mcp_config.json")).toBeTruthy();

    const panel = within(mcpRegion).getByRole("tabpanel");
    const pre = panel.querySelector("pre");
    expect(pre?.getAttribute("tabindex")).toBe("0");
    expect(pre?.textContent).toContain('"serverUrl": "http://localhost:8025/mcp"');
    expect(pre?.textContent).not.toContain("Authorization");

    // Copy endpoint URL and Antigravity snippet.
    fireEvent.click(within(mcpRegion).getByRole("button", { name: "Copy MCP endpoint URL" }));
    expect(copySpy).toHaveBeenCalledWith("http://localhost:8025/mcp", "MCP endpoint URL");

    fireEvent.click(within(mcpRegion).getByRole("button", { name: "Copy config for Antigravity" }));
    expect(copySpy).toHaveBeenCalledWith(
      expect.stringContaining('"mcpServers"'),
      "Antigravity MCP config",
    );

    // Switch through Claude Code, Cursor, and Codex tabs.
    fireEvent.click(claudeTab);
    expect(claudeTab.getAttribute("aria-selected")).toBe("true");
    expect(within(mcpRegion).getByText(".mcp.json")).toBeTruthy();
    expect(within(mcpRegion).getByRole("tabpanel").textContent).toContain('"type": "http"');

    fireEvent.click(cursorTab);
    expect(cursorTab.getAttribute("aria-selected")).toBe("true");
    expect(within(mcpRegion).getByText(".cursor/mcp.json")).toBeTruthy();

    fireEvent.click(codexTab);
    expect(codexTab.getAttribute("aria-selected")).toBe("true");
    expect(within(mcpRegion).getByText("~/.codex/config.toml")).toBeTruthy();
    expect(within(mcpRegion).getByRole("tabpanel").textContent).toContain(
      "[mcp_servers.mailcubby]",
    );
    expect(within(mcpRegion).getByRole("tabpanel").textContent).not.toContain(
      "bearer_token_env_var",
    );

    // Keyboard navigation wraps from Codex -> Antigravity on ArrowRight and back on End/Home.
    fireEvent.keyDown(codexTab, { key: "ArrowRight" });
    expect(antigravityTab.getAttribute("aria-selected")).toBe("true");
    fireEvent.keyDown(antigravityTab, { key: "End" });
    expect(codexTab.getAttribute("aria-selected")).toBe("true");
    fireEvent.keyDown(codexTab, { key: "ArrowLeft" });
    expect(cursorTab.getAttribute("aria-selected")).toBe("true");
    fireEvent.keyDown(cursorTab, { key: "Home" });
    expect(antigravityTab.getAttribute("aria-selected")).toBe("true");

    expect(within(mcpRegion).getByText(/strictly read-only/i)).toBeTruthy();
    expect(within(mcpRegion).getByText(/no authentication/i)).toBeTruthy();
  });

  it("renders disabled badge and quiet MAILCUBBY_MCP_ENABLED=true banner in default server mode", async () => {
    renderApiSettings(
      makeMeta({
        mode: "server",
        base_url: "https://mail.example.com",
        features: {
          remote_images: "opt-in",
          recipient_routing: false,
          inline_pdf: true,
          link_check: false,
          mcp: false,
        },
      }),
    );

    const mcpRegion = screen.getByRole("region", { name: "MCP server (AI agents)" });
    await waitFor(() => {
      expect(within(mcpRegion).getByText("Disabled")).toBeTruthy();
    });

    expect(within(mcpRegion).getByText("https://mail.example.com/mcp")).toBeTruthy();
    const banner = within(mcpRegion).getByRole("status");
    expect(banner.textContent).toContain("The MCP server is disabled on this server.");
    expect(banner.textContent).toContain("MAILCUBBY_MCP_ENABLED=true");

    expect(within(mcpRegion).queryByRole("tablist")).toBeNull();
    expect(within(mcpRegion).queryByRole("tabpanel")).toBeNull();
  });

  it("renders enabled server-mode MCP snippets with env-var token references and read-token guidance", async () => {
    renderApiSettings(
      makeMeta({
        mode: "server",
        base_url: "https://mail.example.com",
        features: {
          remote_images: "opt-in",
          recipient_routing: false,
          inline_pdf: true,
          link_check: false,
          mcp: true,
        },
      }),
    );

    const mcpRegion = screen.getByRole("region", { name: "MCP server (AI agents)" });
    await waitFor(() => {
      expect(within(mcpRegion).getByText("Enabled")).toBeTruthy();
    });

    expect(within(mcpRegion).getByText("https://mail.example.com/mcp")).toBeTruthy();
    expect(within(mcpRegion).queryByRole("status")).toBeNull();

    const panel = within(mcpRegion).getByRole("tabpanel");
    // Antigravity (default tab) does not expand env vars: placeholder plus caveat.
    expect(panel.textContent).toContain("Authorization");
    expect(panel.textContent).toContain("Bearer YOUR_READ_TOKEN");
    expect(panel.textContent).toContain("does not expand environment variables");
    expect(panel.textContent).not.toMatch(/mailcubby_[0-9A-Za-z]+/);

    fireEvent.click(within(mcpRegion).getByRole("tab", { name: "Claude Code" }));
    const claudePanel = within(mcpRegion).getByRole("tabpanel");
    expect(claudePanel.textContent).toContain(`Bearer \${MAILCUBBY_TOKEN}`);
    expect(claudePanel.textContent).not.toContain("does not expand environment variables");

    fireEvent.click(within(mcpRegion).getByRole("tab", { name: "Cursor" }));
    const cursorPanel = within(mcpRegion).getByRole("tabpanel");
    expect(cursorPanel.textContent).toContain(`Bearer \${env:MAILCUBBY_TOKEN}`);

    fireEvent.click(within(mcpRegion).getByRole("tab", { name: "Codex" }));
    const codexPanel = within(mcpRegion).getByRole("tabpanel");
    expect(codexPanel.textContent).toContain('bearer_token_env_var = "MAILCUBBY_TOKEN"');
    expect(codexPanel.textContent).not.toMatch(/mailcubby_[0-9A-Za-z]+/);

    expect(within(mcpRegion).getByText(/Create token for this project/i)).toBeTruthy();
    // Ensure there is still a single link with the exact shortcut name.
    expect(screen.getAllByRole("link", { name: "Create token for this project" })).toHaveLength(1);
  });

  it("shows local-mode disabled banner when MAILCUBBY_MCP_ENABLED=false locally", async () => {
    renderApiSettings(
      makeMeta({
        mode: "local",
        base_url: "http://localhost:8025",
        features: {
          remote_images: "opt-in",
          recipient_routing: false,
          inline_pdf: true,
          link_check: true,
          mcp: false,
        },
      }),
    );

    const mcpRegion = screen.getByRole("region", { name: "MCP server (AI agents)" });
    await waitFor(() => {
      expect(within(mcpRegion).getByText("Disabled")).toBeTruthy();
    });

    const banner = within(mcpRegion).getByRole("status");
    expect(banner.textContent).toContain("MAILCUBBY_MCP_ENABLED=false");
    expect(banner.textContent).toContain("MAILCUBBY_MCP_ENABLED=true");
  });

  it("fails closed without flashing status badge, snippets, or disabled banner while meta is loading", () => {
    renderApiSettings("pending");

    const mcpRegion = screen.getByRole("region", { name: "MCP server (AI agents)" });
    expect(within(mcpRegion).queryByText("Enabled")).toBeNull();
    expect(within(mcpRegion).queryByText("Disabled")).toBeNull();
    expect(within(mcpRegion).queryByRole("tablist")).toBeNull();
    expect(within(mcpRegion).queryByRole("status")).toBeNull();
  });
});
