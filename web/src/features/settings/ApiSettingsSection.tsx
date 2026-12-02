import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { Copy, Info, KeyRound } from "lucide-react";
import { type KeyboardEvent, useId, useMemo, useRef, useState } from "react";
import { Badge } from "@/components/ui/badge";
import { Button, buttonClassName } from "@/components/ui/button";
import { Card, CardContent, CardHeader } from "@/components/ui/card";
import { ProjectSettingsLayout } from "@/features/settings/ProjectSettingsLayout";
import {
  formatMcpEndpointUrl,
  generateApiCurlExamples,
  generateMcpClientSnippets,
  type McpClientId,
} from "@/features/settings/snippets";
import type { ProjectDetail } from "@/lib/api";
import { copyToClipboard } from "@/lib/clipboard";
import { metaQueryOptions } from "@/lib/queries";
import { cn } from "@/lib/utils";

export function ApiSettingsContent({ project }: { project: ProjectDetail }) {
  const { data: meta } = useQuery(metaQueryOptions());
  const mode = meta?.mode ?? "local";
  const mcpEnabled = meta?.features.mcp;
  const baseUrl =
    meta?.base_url ||
    (typeof window !== "undefined" ? window.location.origin : "http://localhost:8025");

  const mcpEndpoint = useMemo(() => formatMcpEndpointUrl(baseUrl), [baseUrl]);
  const mcpSnippets = useMemo(
    () =>
      generateMcpClientSnippets({
        mode,
        baseUrl,
      }),
    [mode, baseUrl],
  );
  const [activeMcpClient, setActiveMcpClient] = useState<McpClientId>("antigravity");
  const mcpTabsId = useId();
  const mcpTabRefs = useRef<Partial<Record<McpClientId, HTMLButtonElement | null>>>({});

  const activeMcpSnippet =
    mcpSnippets.find((snippet) => snippet.id === activeMcpClient) ?? mcpSnippets[0];

  const handleMcpTabKeyDown = (event: KeyboardEvent<HTMLButtonElement>, index: number) => {
    let nextIndex: number | null = null;
    if (event.key === "ArrowRight") {
      nextIndex = (index + 1) % mcpSnippets.length;
    } else if (event.key === "ArrowLeft") {
      nextIndex = (index - 1 + mcpSnippets.length) % mcpSnippets.length;
    } else if (event.key === "Home") {
      nextIndex = 0;
    } else if (event.key === "End") {
      nextIndex = mcpSnippets.length - 1;
    }
    if (nextIndex === null) {
      return;
    }
    const target = mcpSnippets[nextIndex];
    if (!target) {
      return;
    }
    event.preventDefault();
    setActiveMcpClient(target.id);
    mcpTabRefs.current[target.id]?.focus();
  };

  const examples = useMemo(
    () =>
      generateApiCurlExamples({
        mode,
        baseUrl,
        projectSlug: project.slug,
      }),
    [mode, baseUrl, project.slug],
  );

  return (
    <>
      <Card aria-labelledby="api-access-heading">
        <CardHeader
          titleId="api-access-heading"
          title="REST API access"
          description={
            mode === "server" ? (
              <>
                Automate end-to-end tests and scripts with personal API tokens. Tokens are created
                under <span className="font-medium text-foreground">Account &gt; API tokens</span>{" "}
                and can be restricted to this project with{" "}
                <code className="font-mono text-foreground">read</code> or{" "}
                <code className="font-mono text-foreground">write</code> scope.
              </>
            ) : (
              <>
                Local mode has no authentication — call the REST API endpoints directly without an{" "}
                <code className="font-mono text-foreground">Authorization</code> header.
              </>
            )
          }
          actions={
            mode === "server" ? (
              <Link
                to="/account/tokens"
                search={{ project: project.slug }}
                className={buttonClassName({ variant: "primary" })}
              >
                <KeyRound className="size-3.5" aria-hidden="true" />
                <span>Create token for this project</span>
              </Link>
            ) : null
          }
        />
      </Card>

      <Card aria-labelledby="mcp-server-heading">
        <CardHeader
          titleId="mcp-server-heading"
          title="MCP server (AI agents)"
          description="Connect AI coding agents over Streamable HTTP to inspect captured messages, wait for emails, extract links, and run HTML compatibility checks."
          actions={
            mcpEnabled === true ? (
              <Badge variant="success" dot>
                Enabled
              </Badge>
            ) : mcpEnabled === false ? (
              <Badge variant="neutral" dot>
                Disabled
              </Badge>
            ) : null
          }
        />

        <CardContent className="flex flex-col gap-4">
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-border bg-muted px-3.5 py-2.5">
            <div className="flex min-w-0 flex-wrap items-baseline gap-x-2.5 gap-y-1">
              <span className="text-xs font-medium text-muted-foreground">Endpoint</span>
              <code className="break-all font-mono text-xs text-foreground">{mcpEndpoint}</code>
            </div>
            <Button
              type="button"
              variant="outline"
              size="xs"
              aria-label="Copy MCP endpoint URL"
              onClick={() => void copyToClipboard(mcpEndpoint, "MCP endpoint URL")}
            >
              <Copy className="size-3" aria-hidden="true" />
              <span>Copy</span>
            </Button>
          </div>

          {mcpEnabled === false ? (
            <div
              role="status"
              className="flex items-start gap-2.5 rounded-lg border border-info/25 bg-info-subtle px-3.5 py-2.5 text-xs text-info-foreground"
            >
              <Info className="mt-0.5 size-4 shrink-0 text-info" aria-hidden="true" />
              <p>
                {mode === "server" ? (
                  <>
                    The MCP server is disabled on this server. Set{" "}
                    <code className="font-mono font-medium">MAILCUBBY_MCP_ENABLED=true</code> to
                    enable read-only MCP access for AI agents.
                  </>
                ) : (
                  <>
                    The MCP server is disabled by configuration (
                    <code className="font-mono font-medium">MAILCUBBY_MCP_ENABLED=false</code>). Set{" "}
                    <code className="font-mono font-medium">MAILCUBBY_MCP_ENABLED=true</code> to
                    enable read-only MCP access.
                  </>
                )}
              </p>
            </div>
          ) : null}

          {mcpEnabled === true && activeMcpSnippet ? (
            <>
              <div className="overflow-hidden rounded-lg border border-border bg-surface">
                <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border px-3 py-2">
                  <div
                    role="tablist"
                    aria-label="MCP clients"
                    className="flex flex-wrap items-center gap-1"
                  >
                    {mcpSnippets.map((snippet, index) => {
                      const selected = snippet.id === activeMcpSnippet.id;
                      return (
                        <button
                          key={snippet.id}
                          ref={(node) => {
                            mcpTabRefs.current[snippet.id] = node;
                          }}
                          id={`${mcpTabsId}-tab-${snippet.id}`}
                          type="button"
                          role="tab"
                          tabIndex={selected ? 0 : -1}
                          aria-selected={selected}
                          aria-controls={`${mcpTabsId}-panel-${snippet.id}`}
                          onClick={() => setActiveMcpClient(snippet.id)}
                          onKeyDown={(event) => handleMcpTabKeyDown(event, index)}
                          className={cn(
                            "cursor-pointer rounded-sm px-2.5 py-1 text-xs font-medium transition-colors",
                            selected
                              ? "bg-accent-subtle text-accent-subtle-foreground"
                              : "text-muted-foreground hover:bg-muted hover:text-foreground",
                          )}
                        >
                          {snippet.label}
                        </button>
                      );
                    })}
                  </div>

                  <Button
                    type="button"
                    variant="outline"
                    size="xs"
                    aria-label={`Copy config for ${activeMcpSnippet.label}`}
                    onClick={() =>
                      void copyToClipboard(
                        activeMcpSnippet.code,
                        `${activeMcpSnippet.label} MCP config`,
                      )
                    }
                  >
                    <Copy className="size-3" aria-hidden="true" />
                    <span>Copy config</span>
                  </Button>
                </div>

                <div
                  id={`${mcpTabsId}-panel-${activeMcpSnippet.id}`}
                  role="tabpanel"
                  aria-labelledby={`${mcpTabsId}-tab-${activeMcpSnippet.id}`}
                >
                  <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border bg-muted px-4 py-2 text-xs text-muted-foreground">
                    <span>
                      Config file:{" "}
                      <code className="font-mono text-foreground">
                        {activeMcpSnippet.configPath}
                      </code>
                    </span>
                  </div>

                  <pre
                    // biome-ignore lint/a11y/noNoninteractiveTabindex: scrollable code region needs keyboard focus (WCAG 2.1.1).
                    tabIndex={0}
                    className="overflow-x-auto px-4 py-3.5 font-mono text-xs leading-5 text-foreground"
                  >
                    <code>{activeMcpSnippet.code}</code>
                  </pre>
                  {activeMcpSnippet.caveat ? (
                    <p className="border-t border-border px-4 py-2 text-xs leading-5 text-muted-foreground">
                      {activeMcpSnippet.caveat}
                    </p>
                  ) : null}
                </div>
              </div>

              <p className="text-xs leading-5 text-muted-foreground">
                {mode === "server" ? (
                  <>
                    The MCP server is strictly read-only (zero write tools and zero outbound network
                    requests) and authenticates with personal Bearer API tokens only. Create a{" "}
                    <code className="font-mono text-foreground">read</code> token—optionally
                    restricted to this project—using{" "}
                    <span className="font-medium text-foreground">
                      Create token for this project
                    </span>{" "}
                    above, then export{" "}
                    <code className="font-mono text-foreground">MAILCUBBY_TOKEN</code> in your
                    environment.
                  </>
                ) : (
                  <>
                    The MCP server is strictly read-only (zero write tools and zero outbound network
                    requests). Local mode requires no authentication from loopback clients.
                  </>
                )}
              </p>
            </>
          ) : null}
        </CardContent>
      </Card>

      <section aria-labelledby="api-curl-heading" className="flex flex-col gap-3 pt-2">
        <div>
          <h2
            id="api-curl-heading"
            className="text-[15px] leading-[22px] font-semibold text-foreground"
          >
            cURL examples
          </h2>
          <p className="mt-0.5 text-[13px] text-muted-foreground">
            Common endpoints for <code className="font-mono text-foreground">{project.slug}</code>.
            Full schema available at{" "}
            <a
              href="/api/v1/openapi.yaml"
              target="_blank"
              rel="noopener noreferrer"
              className="font-mono text-accent underline underline-offset-2"
            >
              /api/v1/openapi.yaml
            </a>
            .
          </p>
        </div>

        {examples.map((ex) => (
          <div
            key={ex.id}
            className="overflow-hidden rounded-lg border border-border bg-surface shadow-xs"
          >
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border px-5 py-3">
              <div>
                <h3 className="text-[13px] font-semibold text-foreground">{ex.title}</h3>
                <p className="text-xs text-muted-foreground">{ex.description}</p>
              </div>
              <Button
                type="button"
                variant="outline"
                size="xs"
                onClick={() => void copyToClipboard(ex.code, `${ex.title} command`)}
              >
                <Copy className="size-3" aria-hidden="true" />
                <span>Copy</span>
              </Button>
            </div>
            <pre
              // biome-ignore lint/a11y/noNoninteractiveTabindex: scrollable code region needs keyboard focus (WCAG 2.1.1).
              tabIndex={0}
              className="overflow-x-auto px-5 py-4 font-mono text-xs leading-5 text-foreground"
            >
              <code>{ex.code}</code>
            </pre>
          </div>
        ))}
      </section>
    </>
  );
}

export function ApiSettingsSection({ projectSlug }: { projectSlug: string }) {
  return (
    <ProjectSettingsLayout
      projectSlug={projectSlug}
      section="api"
      title="API"
      description="Automate message inspection and assertions using the REST API or the built-in MCP server."
    >
      {(project) => <ApiSettingsContent project={project} />}
    </ProjectSettingsLayout>
  );
}
