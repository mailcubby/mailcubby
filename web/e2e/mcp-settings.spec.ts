import { type ChildProcess, spawn } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer as createNetServer } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import AxeBuilder from "@axe-core/playwright";
import type { Page } from "@playwright/test";
import {
  chooseTheme,
  createProjectViaAPI,
  expect,
  getE2EConfig,
  test,
  uniqueSlug,
} from "./helpers";

const DEV_APP_KEY = "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=";
const ADMIN_EMAIL = "admin@mcp-e2e.test";
const ADMIN_PASSWORD = "admin-super-secret-123";
const MCP_PROTOCOL_VERSION = "2025-11-25";

const EXPECTED_MCP_TOOLS = [
  "list_projects",
  "list_messages",
  "get_message",
  "wait_for_message",
  "get_message_links",
  "get_message_html_check",
  "get_message_headers",
  "get_message_html",
] as const;

function getFreePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = createNetServer();
    server.unref();
    server.on("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const addr = server.address();
      if (!addr || typeof addr === "string") {
        server.close(() => reject(new Error("failed to allocate port")));
        return;
      }
      const { port } = addr;
      server.close((err) => {
        if (err) {
          reject(err);
          return;
        }
        resolve(port);
      });
    });
  });
}

async function waitForReady(url: string, child: ChildProcess, logs: string[]): Promise<void> {
  const deadline = Date.now() + 15_000;
  let lastError = "server did not respond";

  while (Date.now() < deadline) {
    if (child.exitCode !== null) {
      throw new Error(`server-mode mailcubby exited early (${child.exitCode}):\n${logs.join("")}`);
    }
    try {
      const res = await fetch(`${url}/readyz`);
      if (res.ok) {
        return;
      }
      lastError = `HTTP ${res.status}`;
    } catch (err) {
      lastError = err instanceof Error ? err.message : String(err);
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }

  throw new Error(`server-mode mailcubby did not become ready (${lastError}):\n${logs.join("")}`);
}

async function startBootstrappedServer(extraEnv?: Record<string, string>): Promise<{
  httpURL: string;
  stop: () => Promise<void>;
}> {
  const { binaryPath, repoRoot } = getE2EConfig();
  const httpPort = await getFreePort();
  const smtpPort = await getFreePort();
  const dataDir = mkdtempSync(path.join(tmpdir(), "mailcubby-e2e-17c-"));
  const httpURL = `http://127.0.0.1:${httpPort}`;
  const logs: string[] = [];

  const child = spawn(binaryPath, ["serve"], {
    cwd: repoRoot,
    env: {
      ...process.env,
      MAILCUBBY_MODE: "server",
      MAILCUBBY_DATA_DIR: dataDir,
      MAILCUBBY_BASE_URL: httpURL,
      MAILCUBBY_APP_KEY: DEV_APP_KEY,
      MAILCUBBY_ADMIN_EMAIL: ADMIN_EMAIL,
      MAILCUBBY_ADMIN_PASSWORD: ADMIN_PASSWORD,
      MAILCUBBY_SMTP_ALLOW_INSECURE_AUTH: "true",
      MAILCUBBY_HTTP_ADDR: `127.0.0.1:${httpPort}`,
      MAILCUBBY_SMTP_ADDR: `127.0.0.1:${smtpPort}`,
      MAILCUBBY_SMTP_PUBLIC_HOST: "127.0.0.1",
      MAILCUBBY_SMTP_PUBLIC_PORT: String(smtpPort),
      MAILCUBBY_LOG_LEVEL: "warn",
      ...extraEnv,
    },
    stdio: ["ignore", "pipe", "pipe"],
  });

  child.stdout?.on("data", (chunk: Buffer) => logs.push(chunk.toString()));
  child.stderr?.on("data", (chunk: Buffer) => logs.push(chunk.toString()));

  try {
    await waitForReady(httpURL, child, logs);
    return {
      httpURL,
      stop: async () => {
        if (child.exitCode === null) {
          await new Promise<void>((resolve) => {
            const timer = setTimeout(() => {
              child.kill("SIGKILL");
              resolve();
            }, 5_000);
            child.once("exit", () => {
              clearTimeout(timer);
              resolve();
            });
            child.kill("SIGTERM");
          });
        }
        rmSync(dataDir, { recursive: true, force: true });
      },
    };
  } catch (err) {
    child.kill("SIGKILL");
    rmSync(dataDir, { recursive: true, force: true });
    throw err;
  }
}

async function assertAccessible(page: Page, screenName: string): Promise<void> {
  await page.evaluate(() =>
    Promise.allSettled(
      document
        .getAnimations()
        .filter((a) => a instanceof CSSTransition)
        .map((a) => a.finished),
    ),
  );
  const results = await new AxeBuilder({ page })
    .withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"])
    .exclude('iframe[title^="Email preview:"]')
    .analyze();
  const blocking = results.violations.filter(
    (v) => v.impact === "serious" || v.impact === "critical",
  );
  expect(
    blocking.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(" ")).join(", ")}`),
    `WCAG 2.1 AA violations on "${screenName}"`,
  ).toEqual([]);
}

async function postMCP(
  baseURL: string,
  payload: Record<string, unknown>,
  options?: { token?: string; protocolVersion?: string },
): Promise<Response> {
  const headers: Record<string, string> = {
    "Content-Type": "application/json",
    Accept: "application/json",
  };
  if (options?.protocolVersion) {
    headers["MCP-Protocol-Version"] = options.protocolVersion;
  }
  if (options?.token) {
    headers.Authorization = `Bearer ${options.token}`;
  }
  return fetch(`${baseURL}/mcp`, {
    method: "POST",
    headers,
    body: JSON.stringify(payload),
  });
}

async function runLiveMCPSmokeTest(
  baseURL: string,
  projectSlug: string,
  options?: { token?: string; expectSingleProject?: boolean },
): Promise<void> {
  const auth = options?.token ? { token: options.token } : {};

  // 1. initialize
  const initRes = await postMCP(
    baseURL,
    {
      jsonrpc: "2.0",
      id: 1,
      method: "initialize",
      params: {
        protocolVersion: MCP_PROTOCOL_VERSION,
        capabilities: {},
        clientInfo: { name: "playwright-e2e", version: "1.0.0" },
      },
    },
    auth,
  );
  expect(initRes.status).toBe(200);
  const initBody = (await initRes.json()) as {
    result: {
      protocolVersion: string;
      serverInfo: { name: string };
      instructions: string;
    };
  };
  expect(initBody.result.protocolVersion).toBe(MCP_PROTOCOL_VERSION);
  expect(initBody.result.serverInfo.name).toBe("mailcubby");
  expect(initBody.result.instructions).toContain("untrusted");

  // 2. notifications/initialized -> 202 Accepted
  const notifRes = await postMCP(
    baseURL,
    { jsonrpc: "2.0", method: "notifications/initialized" },
    { ...auth, protocolVersion: MCP_PROTOCOL_VERSION },
  );
  expect(notifRes.status).toBe(202);

  // 3. tools/list -> all 8 read-only tools
  const listToolsRes = await postMCP(
    baseURL,
    { jsonrpc: "2.0", id: 2, method: "tools/list" },
    { ...auth, protocolVersion: MCP_PROTOCOL_VERSION },
  );
  expect(listToolsRes.status).toBe(200);
  const listToolsBody = (await listToolsRes.json()) as {
    result: {
      tools: Array<{
        name: string;
        annotations: { readOnlyHint: boolean; destructiveHint: boolean; openWorldHint: boolean };
      }>;
    };
  };
  expect(listToolsBody.result.tools.map((t) => t.name)).toEqual([...EXPECTED_MCP_TOOLS]);
  for (const tool of listToolsBody.result.tools) {
    expect(tool.annotations.readOnlyHint).toBe(true);
    expect(tool.annotations.destructiveHint).toBe(false);
    expect(tool.annotations.openWorldHint).toBe(false);
  }

  // 4. tools/call -> list_projects
  const projectsRes = await postMCP(
    baseURL,
    {
      jsonrpc: "2.0",
      id: 3,
      method: "tools/call",
      params: { name: "list_projects", arguments: {} },
    },
    { ...auth, protocolVersion: MCP_PROTOCOL_VERSION },
  );
  expect(projectsRes.status).toBe(200);
  const projectsBody = (await projectsRes.json()) as {
    result: {
      isError?: boolean;
      structuredContent: { projects: Array<{ slug: string }> };
    };
  };
  expect(projectsBody.result.isError).toBeFalsy();
  const returnedSlugs = projectsBody.result.structuredContent.projects.map((p) => p.slug);
  expect(returnedSlugs).toContain(projectSlug);
  if (options?.expectSingleProject) {
    expect(returnedSlugs).toEqual([projectSlug]);
  }

  // 5. tools/call -> list_messages + get_message
  const msgsRes = await postMCP(
    baseURL,
    {
      jsonrpc: "2.0",
      id: 4,
      method: "tools/call",
      params: { name: "list_messages", arguments: { project: projectSlug, limit: 10 } },
    },
    { ...auth, protocolVersion: MCP_PROTOCOL_VERSION },
  );
  expect(msgsRes.status).toBe(200);
  const msgsBody = (await msgsRes.json()) as {
    result: {
      isError?: boolean;
      structuredContent: {
        untrusted_content: boolean;
        items: Array<{ id: string; subject: string }>;
      };
    };
  };
  expect(msgsBody.result.isError).toBeFalsy();
  expect(msgsBody.result.structuredContent.untrusted_content).toBe(true);
  const firstMessage = msgsBody.result.structuredContent.items[0];
  expect(firstMessage).toBeDefined();

  const detailRes = await postMCP(
    baseURL,
    {
      jsonrpc: "2.0",
      id: 5,
      method: "tools/call",
      params: {
        name: "get_message",
        arguments: { project: projectSlug, id: firstMessage?.id },
      },
    },
    { ...auth, protocolVersion: MCP_PROTOCOL_VERSION },
  );
  expect(detailRes.status).toBe(200);
  const detailBody = (await detailRes.json()) as {
    result: {
      isError?: boolean;
      structuredContent: {
        untrusted_content: boolean;
        message: { id: string; subject: string };
      };
    };
  };
  expect(detailBody.result.isError).toBeFalsy();
  expect(detailBody.result.structuredContent.untrusted_content).toBe(true);
  expect(detailBody.result.structuredContent.message.subject).toContain("Welcome to Mailcubby");
}

test.describe("Phase 17c: MCP setup snippets UI, live JSON-RPC, and WCAG 2.1 AA (FR-125)", () => {
  test("local mode: shows enabled MCP card, client tabs, passes live /mcp smoke test, and passes axe in light and dark", async ({
    page,
  }) => {
    await page.emulateMedia({ reducedMotion: "reduce" });
    const { httpURL } = getE2EConfig();
    const slug = uniqueSlug("mcp-local");
    await createProjectViaAPI("MCP Local", slug);

    const sendRes = await fetch(`${httpURL}/api/v1/projects/${slug}/send-test`, {
      method: "POST",
    });
    expect(sendRes.status).toBe(201);

    await page.goto(`/p/${slug}/settings/api`);

    const mcpCard = page.getByRole("region", { name: "MCP server (AI agents)" });
    await expect(mcpCard).toBeVisible();
    await expect(mcpCard.getByText("Enabled", { exact: true })).toBeVisible();
    await expect(mcpCard.getByText(`${httpURL}/mcp`, { exact: true })).toBeVisible();
    await expect(mcpCard.getByRole("button", { name: "Copy MCP endpoint URL" })).toBeVisible();

    // Verify all 4 client tabs, config file paths, and local-mode zero-auth snippets.
    const tablist = mcpCard.getByRole("tablist", { name: "MCP clients" });
    await expect(tablist.getByRole("tab", { name: "Antigravity" })).toHaveAttribute(
      "aria-selected",
      "true",
    );
    await expect(mcpCard.getByText("~/.gemini/config/mcp_config.json")).toBeVisible();
    const panel = mcpCard.getByRole("tabpanel");
    await expect(panel.locator("pre[tabindex='0']")).toContainText(`"serverUrl": "${httpURL}/mcp"`);
    await expect(panel.locator("pre[tabindex='0']")).not.toContainText("Authorization");

    await tablist.getByRole("tab", { name: "Claude Code" }).click();
    await expect(mcpCard.getByText(".mcp.json")).toBeVisible();
    await expect(panel.locator("pre[tabindex='0']")).toContainText('"type": "http"');

    await tablist.getByRole("tab", { name: "Cursor" }).click();
    await expect(mcpCard.getByText(".cursor/mcp.json")).toBeVisible();
    await expect(panel.locator("pre[tabindex='0']")).toContainText(`"url": "${httpURL}/mcp"`);

    await tablist.getByRole("tab", { name: "Codex" }).click();
    await expect(mcpCard.getByText("~/.codex/config.toml")).toBeVisible();
    await expect(panel.locator("pre[tabindex='0']")).toContainText("[mcp_servers.mailcubby]");
    await expect(panel.locator("pre[tabindex='0']")).toContainText(`url = "${httpURL}/mcp"`);
    await expect(panel.locator("pre[tabindex='0']")).not.toContainText("bearer_token_env_var");

    await expect(mcpCard.getByText(/strictly read-only/i)).toBeVisible();

    // Live JSON-RPC smoke test against /mcp in local mode.
    await runLiveMCPSmokeTest(httpURL, slug);

    // WCAG 2.1 AA audit in Light and Dark themes.
    await assertAccessible(page, "Project settings > API with MCP enabled in local mode (Light)");
    await chooseTheme(page, "Dark");
    await assertAccessible(page, "Project settings > API with MCP enabled in local mode (Dark)");
    await chooseTheme(page, "Light");
  });

  test("server mode default: shows disabled badge and MAILCUBBY_MCP_ENABLED=true banner, enforces 401/403, and passes axe in light and dark", async ({
    browser,
  }) => {
    const srv = await startBootstrappedServer();
    const context = await browser.newContext();
    const page = await context.newPage();
    const slug = uniqueSlug("mcp-srv-disabled");

    try {
      await page.emulateMedia({ reducedMotion: "reduce" });
      await page.goto(`${srv.httpURL}/login`);
      await page.getByLabel("Email").fill(ADMIN_EMAIL);
      await page.getByLabel("Password", { exact: true }).fill(ADMIN_PASSWORD);
      await page.getByRole("button", { name: "Sign in" }).click();
      await expect(page).toHaveURL(`${srv.httpURL}/`);

      const meRes = await page.request.get(`${srv.httpURL}/api/v1/auth/me`);
      const me = (await meRes.json()) as { csrf_token: string };
      const headers = { "X-CSRF-Token": me.csrf_token, Origin: srv.httpURL };

      const created = await page.request.post(`${srv.httpURL}/api/v1/projects`, {
        headers,
        data: { name: "MCP Server Disabled", slug },
      });
      expect(created.status()).toBe(201);

      const tokenRes = await page.request.post(`${srv.httpURL}/api/v1/tokens`, {
        headers,
        data: { name: "MCP Disabled Test Token", scope: "read", project: slug },
      });
      expect(tokenRes.status()).toBe(201);
      const { token } = (await tokenRes.json()) as { token: string };

      await page.goto(`${srv.httpURL}/p/${slug}/settings/api`);

      const mcpCard = page.getByRole("region", { name: "MCP server (AI agents)" });
      await expect(mcpCard).toBeVisible();
      await expect(mcpCard.getByText("Disabled", { exact: true })).toBeVisible();
      await expect(mcpCard.getByText(`${srv.httpURL}/mcp`, { exact: true })).toBeVisible();
      await expect(mcpCard.getByRole("status")).toContainText(
        "The MCP server is disabled on this server",
      );
      await expect(mcpCard.getByRole("status")).toContainText("MAILCUBBY_MCP_ENABLED=true");
      await expect(mcpCard.getByRole("tablist")).toHaveCount(0);

      // Anonymous -> 401; Bearer token while disabled -> 403 feature_disabled.
      const anonRes = await postMCP(srv.httpURL, {
        jsonrpc: "2.0",
        id: 1,
        method: "initialize",
        params: { protocolVersion: MCP_PROTOCOL_VERSION },
      });
      expect(anonRes.status).toBe(401);

      const disabledRes = await postMCP(
        srv.httpURL,
        {
          jsonrpc: "2.0",
          id: 1,
          method: "initialize",
          params: { protocolVersion: MCP_PROTOCOL_VERSION },
        },
        { token },
      );
      expect(disabledRes.status).toBe(403);
      const disabledBody = (await disabledRes.json()) as { error: { code: string } };
      expect(disabledBody.error.code).toBe("feature_disabled");

      // WCAG 2.1 AA audit in Light and Dark themes on disabled state.
      await assertAccessible(
        page,
        "Project settings > API with MCP disabled in server mode (Light)",
      );
      await chooseTheme(page, "Dark");
      await assertAccessible(
        page,
        "Project settings > API with MCP disabled in server mode (Dark)",
      );
      await chooseTheme(page, "Light");
    } finally {
      await context.close();
      await srv.stop();
    }
  });

  test("server mode enabled: shows server snippets without hardcoded secrets, authenticates live /mcp with a read token, and passes axe in light and dark", async ({
    browser,
  }) => {
    const srv = await startBootstrappedServer({
      MAILCUBBY_MCP_ENABLED: "true",
    });
    const context = await browser.newContext();
    const page = await context.newPage();
    const slug = uniqueSlug("mcp-srv-enabled");
    const otherSlug = uniqueSlug("mcp-srv-other");

    try {
      await page.emulateMedia({ reducedMotion: "reduce" });
      await page.goto(`${srv.httpURL}/login`);
      await page.getByLabel("Email").fill(ADMIN_EMAIL);
      await page.getByLabel("Password", { exact: true }).fill(ADMIN_PASSWORD);
      await page.getByRole("button", { name: "Sign in" }).click();
      await expect(page).toHaveURL(`${srv.httpURL}/`);

      const meRes = await page.request.get(`${srv.httpURL}/api/v1/auth/me`);
      const me = (await meRes.json()) as { csrf_token: string };
      const headers = { "X-CSRF-Token": me.csrf_token, Origin: srv.httpURL };

      for (const item of [
        { name: "MCP Server Enabled", slug },
        { name: "MCP Other Project", slug: otherSlug },
      ]) {
        const res = await page.request.post(`${srv.httpURL}/api/v1/projects`, {
          headers,
          data: item,
        });
        expect(res.status()).toBe(201);
      }

      const sendRes = await page.request.post(`${srv.httpURL}/api/v1/projects/${slug}/send-test`, {
        headers,
      });
      expect(sendRes.status()).toBe(201);

      await page.goto(`${srv.httpURL}/p/${slug}/settings/api`);

      const mcpCard = page.getByRole("region", { name: "MCP server (AI agents)" });
      await expect(mcpCard).toBeVisible();
      await expect(mcpCard.getByText("Enabled", { exact: true })).toBeVisible();
      await expect(mcpCard.getByText(`${srv.httpURL}/mcp`, { exact: true })).toBeVisible();
      await expect(mcpCard.getByRole("status")).toHaveCount(0);

      const tablist = mcpCard.getByRole("tablist", { name: "MCP clients" });
      const panel = mcpCard.getByRole("tabpanel");

      // Each JSON client uses its own token syntax (Antigravity: placeholder,
      // Claude Code: ${VAR}, Cursor: ${env:VAR}), never hardcoded secrets.
      await expect(panel.locator("pre[tabindex='0']")).toContainText('"serverUrl"');
      await expect(panel.locator("pre[tabindex='0']")).toContainText("Bearer YOUR_READ_TOKEN");
      await expect(panel).toContainText("does not expand environment variables");
      await expect(panel.locator("pre[tabindex='0']")).not.toContainText("mailcubby_");

      await tablist.getByRole("tab", { name: "Claude Code" }).click();
      await expect(panel.locator("pre[tabindex='0']")).toContainText('"type": "http"');
      await expect(panel.locator("pre[tabindex='0']")).toContainText(`Bearer \${MAILCUBBY_TOKEN}`);

      await tablist.getByRole("tab", { name: "Cursor" }).click();
      await expect(panel.locator("pre[tabindex='0']")).toContainText(
        `Bearer \${env:MAILCUBBY_TOKEN}`,
      );

      await tablist.getByRole("tab", { name: "Codex" }).click();
      await expect(panel.locator("pre[tabindex='0']")).toContainText(
        'bearer_token_env_var = "MAILCUBBY_TOKEN"',
      );
      await expect(panel.locator("pre[tabindex='0']")).not.toContainText("mailcubby_");

      // WCAG 2.1 AA audit in Light and Dark themes on server-mode enabled state.
      await assertAccessible(
        page,
        "Project settings > API with MCP enabled in server mode (Light)",
      );
      await chooseTheme(page, "Dark");
      await assertAccessible(page, "Project settings > API with MCP enabled in server mode (Dark)");
      await chooseTheme(page, "Light");

      // Follow the existing "Create token for this project" shortcut to mint a project-scoped read token.
      await page.getByRole("link", { name: "Create token for this project" }).click();
      await expect(page).toHaveURL(`${srv.httpURL}/account/tokens?project=${slug}`);
      await page.getByLabel("Name").fill("MCP Read Token");
      await page.getByRole("button", { name: "Create token" }).click();
      const readToken = (await page.getByTestId("created-api-token").textContent())?.trim() ?? "";
      expect(readToken).toMatch(/^mailcubby_[0-9A-Za-z]{40}$/);
      await page.getByRole("button", { name: "Done" }).click();

      // Anonymous call is rejected with 401 + WWW-Authenticate.
      const anonRes = await postMCP(srv.httpURL, {
        jsonrpc: "2.0",
        id: 1,
        method: "initialize",
        params: { protocolVersion: MCP_PROTOCOL_VERSION },
      });
      expect(anonRes.status).toBe(401);
      expect(anonRes.headers.get("www-authenticate")).toContain("Bearer");

      // Live Bearer-authenticated JSON-RPC smoke test scoped strictly to `slug`.
      await runLiveMCPSmokeTest(srv.httpURL, slug, {
        token: readToken,
        expectSingleProject: true,
      });
    } finally {
      await context.close();
      await srv.stop();
    }
  });
});
