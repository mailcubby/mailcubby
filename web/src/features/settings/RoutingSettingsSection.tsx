import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { AlertTriangle, Copy } from "lucide-react";
import { useEffect, useId } from "react";
import { toast } from "sonner";
import { Card } from "@/components/ui/card";
import { Switch } from "@/components/ui/switch";
import { ProjectSettingsLayout } from "@/features/settings/ProjectSettingsLayout";
import { api, handleApiError, type ProjectDetail, type ProjectSettings, unwrap } from "@/lib/api";
import { copyToClipboard } from "@/lib/clipboard";
import { useI18n } from "@/lib/i18n";
import { metaQueryOptions } from "@/lib/queries";
import { queryKeys } from "@/lib/queryKeys";

function isOwnerSettings(settings: ProjectDetail["settings"]): settings is ProjectSettings {
  return "recipient_routing_enabled" in settings && "members_can_reveal_smtp" in settings;
}

function RoutingSettingsForm({ project }: { project: ProjectDetail }) {
  const { t } = useI18n();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const { data: meta } = useQuery(metaQueryOptions());
  const isServer = meta?.mode === "server";

  const recipientRoutingId = useId();
  const recipientRoutingDescId = useId();
  const recipientRoutingLabelId = useId();
  const plusTagsId = useId();
  const plusTagsDescId = useId();
  const hideTechId = useId();
  const hideTechDescId = useId();
  const membersRevealId = useId();
  const membersRevealDescId = useId();

  useEffect(() => {
    if (project.role !== "owner") {
      void navigate({
        to: "/p/$project/settings/smtp",
        params: { project: project.slug },
        replace: true,
      });
    }
  }, [project.role, project.slug, navigate]);

  const toggleMutation = useMutation({
    mutationFn: async (
      patch: Partial<{
        recipient_routing_enabled: boolean;
        plus_address_tags: boolean;
        viewer_hide_technical: boolean;
        members_can_reveal_smtp: boolean;
      }>,
    ) =>
      unwrap(
        await api.PATCH("/api/v1/projects/{project}", {
          params: { path: { project: project.slug } },
          body: { settings: patch },
        }),
      ),
    onMutate: async (patch) => {
      await queryClient.cancelQueries({ queryKey: queryKeys.project(project.slug) });
      const previous = queryClient.getQueryData<ProjectDetail>(queryKeys.project(project.slug));
      if (previous) {
        queryClient.setQueryData<ProjectDetail>(queryKeys.project(project.slug), {
          ...previous,
          settings: {
            ...previous.settings,
            ...patch,
          },
        });
      }
      return { previous };
    },
    onSuccess: (updated) => {
      queryClient.setQueryData(queryKeys.project(project.slug), updated);
      toast.success(t("settings.routing.savedToast"));
    },
    onError: (err, _patch, context) => {
      if (context?.previous) {
        queryClient.setQueryData(queryKeys.project(project.slug), context.previous);
      }
      handleApiError(err, t("settings.routing.updateError"));
    },
  });

  if (project.role !== "owner" || !isOwnerSettings(project.settings)) {
    return null;
  }

  const settings = project.settings;
  const inboxDomain = meta?.inbox_domain;

  return (
    <>
      {isServer ? (
        <Card aria-labelledby={recipientRoutingLabelId} className="p-5">
          <div className="flex items-start justify-between gap-4">
            <div>
              <label
                id={recipientRoutingLabelId}
                htmlFor={recipientRoutingId}
                className="text-[15px] leading-[22px] font-semibold text-foreground"
              >
                {t("settings.routing.recipientRoutingTitle")}
              </label>
              <p id={recipientRoutingDescId} className="mt-0.5 text-[13px] text-muted-foreground">
                {t("settings.routing.recipientRoutingDescription")}
              </p>
            </div>
            <Switch
              id={recipientRoutingId}
              aria-describedby={recipientRoutingDescId}
              checked={settings.recipient_routing_enabled === true}
              disabled={toggleMutation.isPending}
              onChange={(e) =>
                toggleMutation.mutate({ recipient_routing_enabled: e.target.checked })
              }
              className="mt-1"
            />
          </div>

          <div
            role="note"
            className="mt-3 flex items-start gap-2 rounded-md border border-warning/30 bg-warning-subtle px-3 py-2 text-xs text-warning-foreground"
          >
            <AlertTriangle className="mt-0.5 size-3.5 shrink-0" aria-hidden="true" />
            <span>{t("settings.routing.recipientRoutingWarning")}</span>
          </div>

          {inboxDomain ? (
            <div className="mt-4">
              <div className="text-xs font-medium text-muted-foreground">
                {t("settings.routing.resultingAddresses")}
              </div>
              <div className="mt-2 flex flex-wrap gap-2 font-mono text-xs">
                {[
                  `*@${project.slug}.${inboxDomain}`,
                  `${project.slug}@${inboxDomain}`,
                  `${project.slug}+tag@${inboxDomain}`,
                ].map((addr) => (
                  <button
                    key={addr}
                    type="button"
                    onClick={() =>
                      void copyToClipboard(addr, t("settings.routing.copyAddressLabel"))
                    }
                    title={t("settings.routing.copyAddressTitle")}
                    className="inline-flex h-7 cursor-pointer items-center gap-1.5 rounded-md border border-input bg-surface px-2.5 text-foreground transition-colors hover:bg-muted"
                  >
                    <span>{addr}</span>
                    <Copy className="size-3 text-muted-foreground" aria-hidden="true" />
                  </button>
                ))}
              </div>
            </div>
          ) : (
            <p className="mt-3 text-[13px] text-muted-foreground">
              {t("settings.routing.noInboxDomainPrefix")}{" "}
              <code className="font-mono text-foreground">MAILCUBBY_INBOX_DOMAIN</code>{" "}
              {t("settings.routing.noInboxDomainSuffix")}
            </p>
          )}
        </Card>
      ) : null}

      <Card
        aria-label={t("settings.routing.tagsAndClientViewAria")}
        className="flex flex-col divide-y divide-border"
      >
        <div className="flex items-start justify-between gap-4 p-5">
          <div>
            <label
              htmlFor={plusTagsId}
              className="text-[15px] leading-[22px] font-semibold text-foreground"
            >
              {t("settings.routing.plusTagsTitle")}
            </label>
            <p id={plusTagsDescId} className="mt-0.5 text-[13px] text-muted-foreground">
              {t("settings.routing.plusTagsDescriptionPrefix")}{" "}
              <code className="font-mono text-foreground">local+tag@domain</code>.
            </p>
          </div>
          <Switch
            id={plusTagsId}
            aria-describedby={plusTagsDescId}
            checked={settings.plus_address_tags}
            disabled={toggleMutation.isPending}
            onChange={(e) => toggleMutation.mutate({ plus_address_tags: e.target.checked })}
            className="mt-1"
          />
        </div>

        {isServer ? (
          <>
            <div className="flex items-start justify-between gap-4 p-5">
              <div>
                <label
                  htmlFor={hideTechId}
                  className="text-[15px] leading-[22px] font-semibold text-foreground"
                >
                  {t("settings.routing.hideTechnicalTitle")}
                </label>
                <p id={hideTechDescId} className="mt-0.5 text-[13px] text-muted-foreground">
                  {t("settings.routing.hideTechnicalDescriptionPrefix")}{" "}
                  <code className="font-mono">.eml</code>{" "}
                  {t("settings.routing.hideTechnicalDescriptionSuffix")}
                </p>
              </div>
              <Switch
                id={hideTechId}
                aria-describedby={hideTechDescId}
                checked={settings.viewer_hide_technical}
                disabled={toggleMutation.isPending}
                onChange={(e) => toggleMutation.mutate({ viewer_hide_technical: e.target.checked })}
                className="mt-1"
              />
            </div>

            <div className="flex items-start justify-between gap-4 p-5">
              <div>
                <label
                  htmlFor={membersRevealId}
                  className="text-[15px] leading-[22px] font-semibold text-foreground"
                >
                  {t("settings.routing.membersRevealTitle")}
                </label>
                <p id={membersRevealDescId} className="mt-0.5 text-[13px] text-muted-foreground">
                  {t("settings.routing.membersRevealDescription")}
                </p>
              </div>
              <Switch
                id={membersRevealId}
                aria-describedby={membersRevealDescId}
                checked={settings.members_can_reveal_smtp === true}
                disabled={toggleMutation.isPending}
                onChange={(e) =>
                  toggleMutation.mutate({ members_can_reveal_smtp: e.target.checked })
                }
                className="mt-1"
              />
            </div>
          </>
        ) : null}
      </Card>
    </>
  );
}

export function RoutingSettingsSection({ projectSlug }: { projectSlug: string }) {
  const { t } = useI18n();
  return (
    <ProjectSettingsLayout
      projectSlug={projectSlug}
      section="routing"
      title={t("settings.nav.routing")}
      description={t("settings.routing.pageDescription")}
    >
      {(project) => <RoutingSettingsForm project={project} />}
    </ProjectSettingsLayout>
  );
}
