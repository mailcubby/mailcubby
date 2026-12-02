import { useInfiniteQuery, useIsFetching, useQuery, useQueryClient } from "@tanstack/react-query";
import { Lock, RefreshCw } from "lucide-react";
import { useState } from "react";
import { AuditLogTable, PROJECT_AUDIT_ACTIONS } from "@/components/AuditLogTable";
import { EmptyState } from "@/components/EmptyState";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { NativeSelect } from "@/components/ui/select";
import { ProjectSettingsLayout } from "@/features/settings/ProjectSettingsLayout";
import { api, getApiErrorMessage, type ProjectDetail, unwrap } from "@/lib/api";
import { useI18n } from "@/lib/i18n";
import { metaQueryOptions } from "@/lib/queries";
import { queryKeys } from "@/lib/queryKeys";

export interface AuditSettingsSectionProps {
  projectSlug: string;
}

export function AuditSettingsSection({ projectSlug }: AuditSettingsSectionProps) {
  const { t } = useI18n();
  const { data: meta } = useQuery(metaQueryOptions());
  return (
    <ProjectSettingsLayout
      projectSlug={projectSlug}
      section="audit"
      title={t("settings.nav.audit")}
      description={t("settings.audit.pageDescription")}
      actions={(project) =>
        meta?.mode === "server" && project.role === "owner" ? (
          <AuditRefreshButton projectSlug={project.slug} />
        ) : null
      }
    >
      {(project) => <AuditSettingsContent project={project} />}
    </ProjectSettingsLayout>
  );
}

/** AuditRefreshButton sits in the page header, like Refresh on Admin > Audit log and Stats. */
function AuditRefreshButton({ projectSlug }: { projectSlug: string }) {
  const { t } = useI18n();
  const queryClient = useQueryClient();
  // Every action filter of this project's audit log shares this key prefix.
  const auditKey = queryKeys.projectAudit(projectSlug).slice(0, 3);
  const fetching = useIsFetching({ queryKey: auditKey }) > 0;
  return (
    <Button
      type="button"
      variant="outline"
      size="sm"
      disabled={fetching}
      onClick={() => void queryClient.refetchQueries({ queryKey: auditKey, type: "active" })}
    >
      <RefreshCw className="size-3.5" aria-hidden="true" />
      <span>{t("settings.common.refresh")}</span>
    </Button>
  );
}

function AuditSettingsContent({ project }: { project: ProjectDetail }) {
  const { t } = useI18n();
  const { data: meta } = useQuery(metaQueryOptions());
  const isServer = meta?.mode === "server";
  const isOwner = project.role === "owner";

  const [actionFilter, setActionFilter] = useState("");

  const queryParams = actionFilter ? { action: actionFilter } : undefined;
  const auditQuery = useInfiniteQuery({
    queryKey: queryKeys.projectAudit(project.slug, queryParams),
    queryFn: async ({ pageParam }) => {
      const q: { cursor?: string; limit: number; action?: string } = { limit: 50 };
      if (pageParam) {
        q.cursor = pageParam;
      }
      if (actionFilter) {
        q.action = actionFilter;
      }
      return unwrap(
        await api.GET("/api/v1/projects/{project}/audit", {
          params: { path: { project: project.slug }, query: q },
        }),
      );
    },
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (lastPage) => lastPage.next_cursor ?? undefined,
    enabled: isServer && isOwner,
  });

  if (!isServer || !isOwner) {
    return (
      <Card>
        <EmptyState
          icon={Lock}
          title={t("settings.audit.unavailableTitle")}
          description={
            isServer
              ? t("settings.audit.unavailableOwnerOnly")
              : t("settings.audit.unavailableServerMode")
          }
        />
      </Card>
    );
  }

  const entries = auditQuery.data?.pages.flatMap((p) => p.items) ?? [];

  return (
    <section className="space-y-4">
      <div className="flex flex-wrap items-end gap-3 rounded-lg border border-border bg-surface px-5 py-4 shadow-xs">
        <div className="space-y-1">
          <label
            htmlFor="project-audit-action"
            className="block text-xs font-medium text-muted-foreground"
          >
            {t("audit.action")}
          </label>
          <NativeSelect
            id="project-audit-action"
            value={actionFilter}
            onChange={(e) => setActionFilter(e.target.value)}
          >
            <option value="">{t("settings.audit.allActions")}</option>
            {PROJECT_AUDIT_ACTIONS.map((action) => (
              <option key={action} value={action}>
                {action}
              </option>
            ))}
          </NativeSelect>
        </div>

        {actionFilter ? (
          <Button type="button" variant="ghost" size="sm" onClick={() => setActionFilter("")}>
            {t("settings.audit.clearFilter")}
          </Button>
        ) : null}
      </div>

      {auditQuery.error ? (
        <div
          role="alert"
          className="rounded-lg border border-destructive/30 bg-destructive-subtle px-5 py-3 text-[13px] text-destructive"
        >
          {getApiErrorMessage(auditQuery.error, t("settings.audit.loadError"))}
        </div>
      ) : (
        <AuditLogTable
          entries={entries}
          isPending={auditQuery.isPending}
          hasNextPage={auditQuery.hasNextPage}
          isFetchingNextPage={auditQuery.isFetchingNextPage}
          onLoadMore={() => void auditQuery.fetchNextPage()}
        />
      )}
    </section>
  );
}
