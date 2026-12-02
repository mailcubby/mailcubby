import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  AlertCircle,
  AlertTriangle,
  Copy,
  ExternalLink,
  Info,
  Link2,
  Loader2,
  RefreshCw,
} from "lucide-react";
import { useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import { EmptyState } from "@/components/EmptyState";
import { Badge } from "@/components/ui/badge";
import { Button, buttonClassName } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import {
  canOpenLinkInNewTab,
  formatCheckAnnouncement,
  formatDurationMs,
  getLinkCheckStatusMeta,
  getLinkSourceLabel,
  getLinkWarningMeta,
  summarizeCheckResults,
} from "@/features/message/links";
import {
  ApiError,
  api,
  getApiErrorMessage,
  handleApiError,
  type LinkCheckResult,
  type MetaResponse,
  type ProjectRole,
  unwrap,
} from "@/lib/api";
import { copyToClipboard } from "@/lib/clipboard";
import { formatCount } from "@/lib/format";
import { useI18n } from "@/lib/i18n";
import { messageLinksQueryOptions } from "@/lib/queries";
import { queryKeys } from "@/lib/queryKeys";

export interface LinksTabProps {
  projectSlug: string;
  messageId: string;
  effectiveRole: ProjectRole;
  linkCheckEnabled: boolean | undefined;
  mode: MetaResponse["mode"] | undefined;
}

export function LinksTab({
  projectSlug,
  messageId,
  effectiveRole,
  linkCheckEnabled,
  mode,
}: LinksTabProps) {
  const { t, tp } = useI18n();
  const queryClient = useQueryClient();
  const idPrefix = useId();
  const headingId = `${idPrefix}-heading`;

  const [resultsByUrl, setResultsByUrl] = useState<ReadonlyMap<string, LinkCheckResult>>(
    () => new Map(),
  );
  const [checkingAll, setCheckingAll] = useState(false);
  const [checkingUrls, setCheckingUrls] = useState<ReadonlySet<string>>(() => new Set());
  const [liveAnnouncement, setLiveAnnouncement] = useState("");

  const mountedRef = useRef(true);
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const { data, isPending, error, refetch } = useQuery(
    messageLinksQueryOptions(projectSlug, messageId),
  );

  // ADR 0010 / FR-050: viewers can inspect offline links (when viewer_hide_technical=false)
  // but can never trigger active HTTP link checks. While meta is undefined, fail closed
  // without flashing the disabled-by-config banner.
  const canActiveCheck = linkCheckEnabled === true && effectiveRole !== "viewer";
  const showDisabledBanner = linkCheckEnabled === false && effectiveRole !== "viewer";

  const checkedResults = useMemo(() => {
    if (!data) {
      return [];
    }
    const list: LinkCheckResult[] = [];
    for (const link of data.links) {
      if (link.url) {
        const res = resultsByUrl.get(link.url);
        if (res) {
          list.push(res);
        }
      }
    }
    return list;
  }, [data, resultsByUrl]);

  const summary = useMemo(() => summarizeCheckResults(checkedResults), [checkedResults]);

  const runActiveCheck = useCallback(
    async (urls?: string[]) => {
      if (!canActiveCheck) {
        return;
      }
      const isSingle = Boolean(urls && urls.length > 0);
      if (isSingle && urls) {
        setCheckingUrls((prev) => {
          const next = new Set(prev);
          for (const u of urls) {
            next.add(u);
          }
          return next;
        });
        setLiveAnnouncement(t("message.links.announceCheckingSingle"));
      } else {
        setCheckingAll(true);
        setLiveAnnouncement(t("message.links.announceCheckingAll"));
      }

      try {
        const response = unwrap(
          await api.POST("/api/v1/projects/{project}/messages/{id}/links/check", {
            params: { path: { project: projectSlug, id: messageId } },
            ...(urls && urls.length > 0 ? { body: { urls } } : {}),
          }),
        );
        if (!mountedRef.current) {
          return;
        }
        setResultsByUrl((prev) => {
          const next = new Map(prev);
          for (const item of response.results) {
            next.set(item.url, item);
          }
          return next;
        });
        setLiveAnnouncement(formatCheckAnnouncement(response.results, isSingle ? "single" : "all"));
      } catch (err) {
        if (!mountedRef.current) {
          return;
        }
        if (err instanceof ApiError && err.code === "feature_disabled") {
          void queryClient.invalidateQueries({ queryKey: queryKeys.meta() });
        }
        handleApiError(err, t("message.links.checkErrorFallback"));
        setLiveAnnouncement(
          t("message.links.announceCheckFailed", { error: getApiErrorMessage(err) }),
        );
      } finally {
        if (mountedRef.current) {
          if (isSingle && urls) {
            setCheckingUrls((prev) => {
              const next = new Set(prev);
              for (const u of urls) {
                next.delete(u);
              }
              return next;
            });
          } else {
            setCheckingAll(false);
          }
        }
      }
    },
    [canActiveCheck, projectSlug, messageId, queryClient, t],
  );

  if (isPending) {
    return (
      <div aria-busy="true" className="h-full overflow-auto bg-background p-4">
        <div className="mx-auto flex max-w-4xl flex-col gap-4">
          <Skeleton className="h-24 w-full rounded-lg" />
          <Skeleton className="h-52 w-full rounded-lg" />
        </div>
      </div>
    );
  }

  if (error || !data) {
    return (
      <div className="flex h-full items-center justify-center bg-background">
        <EmptyState
          icon={AlertCircle}
          headingLevel={3}
          title={t("message.links.loadErrorTitle")}
          description={getApiErrorMessage(error)}
          action={
            <Button variant="outline" size="xs" onClick={() => void refetch()}>
              {t("common.retry")}
            </Button>
          }
        />
      </div>
    );
  }

  const isAnyCheckRunning = checkingAll || checkingUrls.size > 0;
  const showCheckedSummary = effectiveRole !== "viewer" && checkedResults.length > 0;
  const showStatusColumn = canActiveCheck || showCheckedSummary;

  return (
    <div className="h-full overflow-auto bg-background p-4">
      <div className="mx-auto flex max-w-4xl flex-col gap-4">
        <p className="sr-only" aria-live="polite">
          {liveAnnouncement}
        </p>

        {data.truncated ? (
          <div
            role="status"
            className="flex items-start gap-2.5 rounded-lg border border-warning/30 bg-warning-subtle px-3.5 py-2.5 text-xs text-warning-foreground"
          >
            <AlertTriangle className="mt-0.5 size-4 shrink-0 text-warning" aria-hidden="true" />
            <p>{t("message.links.truncatedNotice", { count: formatCount(data.links.length) })}</p>
          </div>
        ) : null}

        {showDisabledBanner ? (
          <div
            role="status"
            className="flex items-start gap-2.5 rounded-lg border border-info/25 bg-info-subtle px-3.5 py-2.5 text-xs text-info-foreground"
          >
            <Info className="mt-0.5 size-4 shrink-0 text-info" aria-hidden="true" />
            <p>
              {mode === "server"
                ? t("message.links.disabledServer")
                : t("message.links.disabledLocal")}
            </p>
          </div>
        ) : null}

        {data.links.length === 0 ? (
          <section className="rounded-lg border border-border bg-surface">
            <EmptyState
              icon={Link2}
              headingLevel={3}
              title={t("message.links.emptyTitle")}
              description={t("message.links.emptyDescription")}
            />
          </section>
        ) : (
          <>
            <section
              aria-labelledby={headingId}
              className="flex flex-col gap-3 rounded-lg border border-border bg-surface p-4"
            >
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="flex flex-wrap items-baseline gap-2.5">
                  <h3
                    id={headingId}
                    className="text-xs font-semibold uppercase tracking-wider text-muted-foreground"
                  >
                    {t("message.links.extractedHeading")}
                  </h3>
                  <span className="text-xs text-muted-foreground tabular-nums">
                    {tp("message.links.countCheckable", data.total, {
                      count: formatCount(data.total),
                      checkable: formatCount(data.checkable_count),
                    })}
                  </span>
                </div>

                {canActiveCheck ? (
                  <Button
                    variant="primary"
                    size="sm"
                    disabled={data.checkable_count === 0 || isAnyCheckRunning}
                    onClick={() => void runActiveCheck()}
                  >
                    {checkingAll ? (
                      <Loader2 className="size-3.5 animate-spin" aria-hidden="true" />
                    ) : (
                      <RefreshCw className="size-3.5" aria-hidden="true" />
                    )}
                    <span>
                      {checkingAll ? t("message.links.checking") : t("message.links.checkAll")}
                    </span>
                  </Button>
                ) : null}
              </div>

              {canActiveCheck ? (
                <div className="flex items-start gap-2 rounded-md border border-border bg-muted px-3 py-2 text-xs text-muted-foreground">
                  <AlertTriangle
                    className="mt-0.5 size-3.5 shrink-0 text-warning"
                    aria-hidden="true"
                  />
                  <p>{t("message.links.activeCheckWarning")}</p>
                </div>
              ) : null}

              {showCheckedSummary ? (
                <div className="flex flex-wrap items-center gap-2 border-t border-border pt-3">
                  <span className="text-xs text-muted-foreground tabular-nums">
                    {t("message.links.checkedLabel", { count: formatCount(summary.total) })}
                  </span>
                  {summary.ok > 0 ? (
                    <Badge variant="success" dot>
                      {t("message.links.summaryOk", { count: formatCount(summary.ok) })}
                    </Badge>
                  ) : null}
                  {summary.redirect > 0 ? (
                    <Badge variant="info" dot>
                      {tp("message.links.summaryRedirect", summary.redirect, {
                        count: formatCount(summary.redirect),
                      })}
                    </Badge>
                  ) : null}
                  {summary.broken > 0 ? (
                    <Badge variant="destructive" dot>
                      {tp("message.links.summaryBroken", summary.broken, {
                        count: formatCount(summary.broken),
                      })}
                    </Badge>
                  ) : null}
                  {summary.blocked > 0 ? (
                    <Badge variant="warning" dot>
                      {tp("message.links.summaryBlocked", summary.blocked, {
                        count: formatCount(summary.blocked),
                      })}
                    </Badge>
                  ) : null}
                  {summary.error > 0 ? (
                    <Badge variant="destructive" dot>
                      {tp("message.links.summaryError", summary.error, {
                        count: formatCount(summary.error),
                      })}
                    </Badge>
                  ) : null}
                  {summary.skipped > 0 ? (
                    <Badge variant="neutral" dot>
                      {tp("message.links.summarySkipped", summary.skipped, {
                        count: formatCount(summary.skipped),
                      })}
                    </Badge>
                  ) : null}
                </div>
              ) : null}
            </section>

            <div className="overflow-x-auto rounded-lg border border-border bg-surface">
              <Table>
                <caption className="sr-only">{t("message.links.tableCaption")}</caption>
                <TableHeader>
                  <TableRow>
                    <TableHead className="border-t-0">{t("message.links.colLink")}</TableHead>
                    <TableHead className="w-32 border-t-0">
                      {t("message.links.colSource")}
                    </TableHead>
                    <TableHead className="w-20 border-t-0 text-right">
                      {t("message.links.colCount")}
                    </TableHead>
                    {showStatusColumn ? (
                      <TableHead className="w-52 border-t-0">
                        {t("message.links.colStatus")}
                      </TableHead>
                    ) : null}
                    <TableHead className="w-36 border-t-0 text-right">
                      {t("message.links.colActions")}
                    </TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {data.links.map((link, index) => {
                    const rowKey = link.url ? `url:${link.url}` : `missing:${index}`;
                    const canOpen = canOpenLinkInNewTab(link);
                    const hasCredentialsWarning = link.warnings.includes("credentials_in_url");
                    const result = link.url ? resultsByUrl.get(link.url) : undefined;
                    const isRowChecking =
                      (checkingAll && link.checkable) ||
                      (link.url !== "" && checkingUrls.has(link.url));
                    const statusMeta = result ? getLinkCheckStatusMeta(result) : null;

                    return (
                      <TableRow key={rowKey}>
                        <TableCell className="max-w-md align-top">
                          <div className="flex min-w-0 flex-col gap-1">
                            {link.url ? (
                              <span className="break-all font-mono text-xs text-foreground">
                                {link.url}
                              </span>
                            ) : (
                              <span className="text-xs italic text-muted-foreground">
                                {t("message.links.missingHref")}
                              </span>
                            )}
                            {link.text ? (
                              <span
                                className="truncate text-xs text-muted-foreground"
                                title={link.text}
                              >
                                {link.text}
                              </span>
                            ) : null}
                            {link.warnings.length > 0 ? (
                              <div className="mt-0.5 flex flex-wrap items-center gap-1.5">
                                {link.warnings.map((warning) => {
                                  const meta = getLinkWarningMeta(warning);
                                  return (
                                    <Badge
                                      key={warning}
                                      variant={meta.variant}
                                      dot
                                      title={meta.description}
                                    >
                                      {meta.label}
                                    </Badge>
                                  );
                                })}
                              </div>
                            ) : null}
                          </div>
                        </TableCell>

                        <TableCell className="align-top">
                          <div className="flex flex-wrap items-center gap-1">
                            {link.sources.map((source) => (
                              <Badge key={source} variant="outline">
                                {getLinkSourceLabel(source)}
                              </Badge>
                            ))}
                          </div>
                        </TableCell>

                        <TableCell className="align-top text-right text-xs text-muted-foreground tabular-nums">
                          {formatCount(link.count)}×
                          <span className="sr-only">
                            {" "}
                            {tp("message.occurrenceWord", link.count)}
                          </span>
                        </TableCell>

                        {showStatusColumn ? (
                          <TableCell className="align-top">
                            {isRowChecking ? (
                              <Badge variant="neutral" dot>
                                {t("message.links.checking")}
                              </Badge>
                            ) : statusMeta && result ? (
                              <div className="flex flex-col items-start gap-1">
                                <Badge variant={statusMeta.variant} dot>
                                  {statusMeta.label}
                                </Badge>
                                {statusMeta.detail ? (
                                  <span
                                    className="max-w-[14rem] break-all font-mono text-[11px] text-muted-foreground"
                                    title={statusMeta.detail}
                                  >
                                    {result.status === "redirect" ||
                                    result.status === "client_error" ||
                                    result.status === "server_error"
                                      ? `→ ${statusMeta.detail}`
                                      : statusMeta.detail}
                                  </span>
                                ) : null}
                                {result.duration_ms > 0 || result.cached ? (
                                  <span className="text-[11px] text-muted-foreground tabular-nums">
                                    {result.cached
                                      ? t("message.links.durationCached", {
                                          duration: formatDurationMs(result.duration_ms),
                                        })
                                      : formatDurationMs(result.duration_ms)}
                                  </span>
                                ) : null}
                              </div>
                            ) : link.checkable ? (
                              <span className="text-xs text-muted-foreground">
                                {t("message.links.notChecked")}
                              </span>
                            ) : (
                              <Badge variant="outline">{t("message.links.notCheckable")}</Badge>
                            )}
                          </TableCell>
                        ) : null}

                        <TableCell className="align-top text-right">
                          <div className="inline-flex items-center justify-end gap-1">
                            {canActiveCheck && link.checkable && link.url ? (
                              <Button
                                variant="outline"
                                size="xs"
                                disabled={isAnyCheckRunning}
                                aria-label={
                                  result
                                    ? t("message.links.recheckUrlAria", { url: link.url })
                                    : t("message.links.checkUrlAria", { url: link.url })
                                }
                                onClick={() => void runActiveCheck([link.url])}
                              >
                                {isRowChecking ? (
                                  <Loader2 className="size-3 animate-spin" aria-hidden="true" />
                                ) : null}
                                <span>
                                  {result ? t("message.links.recheck") : t("message.links.check")}
                                </span>
                              </Button>
                            ) : null}

                            <Button
                              variant="ghost"
                              size="icon"
                              disabled={!link.url}
                              aria-label={
                                link.url
                                  ? t("message.links.copyUrlAria", { url: link.url })
                                  : t("message.links.copyUrlUnavailableAria")
                              }
                              title={
                                link.url
                                  ? t("message.links.copyUrl")
                                  : t("message.links.noUrlToCopy")
                              }
                              onClick={() => {
                                if (link.url) {
                                  void copyToClipboard(link.url, t("message.links.copyUrlLabel"));
                                }
                              }}
                              className="size-7"
                            >
                              <Copy className="size-3.5" aria-hidden="true" />
                            </Button>

                            {canOpen ? (
                              <a
                                href={link.url}
                                target="_blank"
                                rel="noopener noreferrer"
                                aria-label={t("message.links.openNewTabAria", { url: link.url })}
                                title={t("message.openInNewTab")}
                                className={buttonClassName({
                                  variant: "ghost",
                                  size: "icon",
                                  className: "size-7",
                                })}
                              >
                                <ExternalLink className="size-3.5" aria-hidden="true" />
                              </a>
                            ) : (
                              <Button
                                variant="ghost"
                                size="icon"
                                disabled
                                aria-label={
                                  hasCredentialsWarning
                                    ? t("message.links.openUnavailableCredentialsAria")
                                    : t("message.links.openUnavailableSchemeAria", {
                                        scheme: link.scheme || t("message.links.missingScheme"),
                                      })
                                }
                                title={
                                  hasCredentialsWarning
                                    ? t("message.links.openUnavailableCredentialsTitle")
                                    : t("message.links.openUnavailableSchemeTitle")
                                }
                                className="size-7"
                              >
                                <ExternalLink className="size-3.5" aria-hidden="true" />
                              </Button>
                            )}
                          </div>
                        </TableCell>
                      </TableRow>
                    );
                  })}
                </TableBody>
              </Table>
            </div>
          </>
        )}
      </div>
    </div>
  );
}
