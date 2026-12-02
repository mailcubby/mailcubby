import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { CheckCircle2, Copy, Eye, LogOut, MailPlus, Trash2, UserMinus } from "lucide-react";
import { type FormEvent, useEffect, useId, useState } from "react";
import { toast } from "sonner";
import { useAppCommands } from "@/components/AppCommandContext";
import { RoleBadge } from "@/components/RoleBadge";
import { Badge, type BadgeVariant } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardHeader } from "@/components/ui/card";
import { ConfirmDialog, Dialog } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { NativeSelect } from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { ProjectSettingsLayout } from "@/features/settings/ProjectSettingsLayout";
import {
  ApiError,
  api,
  type CreateProjectInviteResponse,
  getApiErrorMessage,
  handleApiError,
  type InviteStatus,
  type ProjectDetail,
  type ProjectInvite,
  type ProjectMember,
  type ProjectRole,
  unwrap,
  unwrapVoid,
} from "@/lib/api";
import { copyToClipboard } from "@/lib/clipboard";
import { formatExactTimestamp, formatRelativeTime } from "@/lib/format";
import { type TranslationKey, useI18n } from "@/lib/i18n";
import { useClock24hPreference } from "@/lib/preferences";
import {
  authMeQueryOptions,
  metaQueryOptions,
  projectInvitesQueryOptions,
  projectMembersQueryOptions,
} from "@/lib/queries";
import { queryKeys } from "@/lib/queryKeys";

const ROLE_OPTIONS: ReadonlyArray<{
  value: ProjectRole;
  labelKey: TranslationKey;
  descriptionKey: TranslationKey;
}> = [
  {
    value: "viewer",
    labelKey: "settings.members.roleViewerLabel",
    descriptionKey: "settings.members.roleViewerDescription",
  },
  {
    value: "member",
    labelKey: "settings.members.roleMemberLabel",
    descriptionKey: "settings.members.roleMemberDescription",
  },
  {
    value: "owner",
    labelKey: "settings.members.roleOwnerLabel",
    descriptionKey: "settings.members.roleOwnerDescription",
  },
];

const ROLE_KEY: Record<ProjectRole, TranslationKey> = {
  owner: "roles.owner",
  member: "roles.member",
  viewer: "roles.viewer",
};

const INVITE_STATUS_KEY: Record<InviteStatus, TranslationKey> = {
  pending: "settings.members.inviteStatusPending",
  accepted: "settings.members.inviteStatusAccepted",
  revoked: "settings.members.inviteStatusRevoked",
  expired: "settings.members.inviteStatusExpired",
};

function inviteStatusBadgeVariant(status: InviteStatus): BadgeVariant {
  switch (status) {
    case "pending":
      return "warning";
    case "accepted":
      return "success";
    case "revoked":
    case "expired":
      return "neutral";
  }
}

interface MembersSettingsContentProps {
  project: ProjectDetail;
  /** The invite dialog is opened from the page header ("Invite people", audit M7). */
  inviteOpen: boolean;
  onInviteOpenChange: (open: boolean) => void;
}

function MembersSettingsContent({
  project,
  inviteOpen,
  onInviteOpenChange,
}: MembersSettingsContentProps) {
  const { t } = useI18n();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const { setPreviewAsViewer } = useAppCommands();
  const [clock24h] = useClock24hPreference();

  const { data: meta } = useQuery(metaQueryOptions());
  const { data: me } = useQuery(authMeQueryOptions());

  const isServer = meta?.mode === "server";
  const isOwner = project.role === "owner";

  useEffect(() => {
    if (meta && meta.mode !== "server") {
      void navigate({
        to: "/p/$project/settings/general",
        params: { project: project.slug },
        replace: true,
      });
    }
  }, [meta, navigate, project.slug]);

  const membersQuery = useQuery({
    ...projectMembersQueryOptions(project.slug),
    enabled: isServer,
  });

  const invitesQuery = useQuery({
    ...projectInvitesQueryOptions(project.slug),
    enabled: isServer && isOwner,
  });

  const [inviteEmail, setInviteEmail] = useState("");
  const [inviteRole, setInviteRole] = useState<ProjectRole>("viewer");
  const [inviteError, setInviteError] = useState<string | null>(null);
  const [createdInvite, setCreatedInvite] = useState<CreateProjectInviteResponse | null>(null);

  const [removingMember, setRemovingMember] = useState<ProjectMember | null>(null);
  const [revokingInvite, setRevokingInvite] = useState<ProjectInvite | null>(null);
  const [leaveOpen, setLeaveOpen] = useState(false);
  const [showAccepted, setShowAccepted] = useState(false);
  const [pendingRoleChange, setPendingRoleChange] = useState<{
    member: ProjectMember;
    role: ProjectRole;
  } | null>(null);

  const emailId = useId();
  const roleId = useId();
  const showAcceptedId = useId();

  const updateRoleMutation = useMutation({
    mutationFn: async ({ userId, role }: { userId: number; role: ProjectRole }) =>
      unwrap(
        await api.PATCH("/api/v1/projects/{project}/members/{user_id}", {
          params: { path: { project: project.slug, user_id: userId } },
          body: { role },
        }),
      ),
    onSuccess: async (updated) => {
      setPendingRoleChange(null);
      toast.success(
        t("settings.members.roleUpdatedToast", {
          name: updated.user.name,
          role: t(ROLE_KEY[updated.role]),
        }),
      );
      const isSelfViewerDemotion =
        updated.user.id === me?.user.id && updated.role === "viewer" && !me?.user.is_admin;
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: queryKeys.projectMembers(project.slug) }),
        queryClient.invalidateQueries({ queryKey: queryKeys.project(project.slug) }),
        queryClient.invalidateQueries({ queryKey: queryKeys.authMe() }),
      ]);
      if (isSelfViewerDemotion) {
        await navigate({ to: "/p/$project", params: { project: project.slug }, replace: true });
      }
    },
    onError: (err) => {
      setPendingRoleChange(null);
      handleApiError(err, t("settings.members.updateRoleError"));
    },
  });

  const removeMemberMutation = useMutation({
    mutationFn: async (member: ProjectMember) =>
      unwrapVoid(
        await api.DELETE("/api/v1/projects/{project}/members/{user_id}", {
          params: { path: { project: project.slug, user_id: member.user.id } },
        }),
      ),
    onSuccess: async (_data, member) => {
      setRemovingMember(null);
      const removedSelfWithoutAccess = member.user.id === me?.user.id && !me?.user.is_admin;
      if (removedSelfWithoutAccess) {
        queryClient.removeQueries({ queryKey: queryKeys.project(project.slug) });
        await Promise.all([
          queryClient.invalidateQueries({ queryKey: queryKeys.projects() }),
          queryClient.invalidateQueries({ queryKey: queryKeys.authMe() }),
        ]);
        toast.success(t("settings.members.removedSelfToast", { project: project.name }));
        await navigate({ to: "/", replace: true });
        return;
      }
      toast.success(
        t("settings.members.removedMemberToast", {
          name: member.user.name,
          project: project.name,
        }),
      );
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: queryKeys.projectMembers(project.slug) }),
        queryClient.invalidateQueries({ queryKey: queryKeys.projects() }),
        queryClient.invalidateQueries({ queryKey: queryKeys.authMe() }),
      ]);
    },
    onError: (err) => {
      setRemovingMember(null);
      handleApiError(err, t("settings.members.removeError"));
    },
  });

  const leaveMutation = useMutation({
    mutationFn: async () =>
      unwrapVoid(
        await api.POST("/api/v1/projects/{project}/leave", {
          params: { path: { project: project.slug } },
        }),
      ),
    onSuccess: async () => {
      setLeaveOpen(false);
      queryClient.removeQueries({ queryKey: queryKeys.project(project.slug) });
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: queryKeys.projects() }),
        queryClient.invalidateQueries({ queryKey: queryKeys.authMe() }),
      ]);
      toast.success(t("settings.members.leftToast", { project: project.name }));
      await navigate({ to: "/", replace: true });
    },
    onError: (err) => {
      setLeaveOpen(false);
      handleApiError(err, t("settings.members.leaveError"));
    },
  });

  const createInviteMutation = useMutation({
    mutationFn: async (vars: { email: string; role: ProjectRole }) =>
      unwrap(
        await api.POST("/api/v1/projects/{project}/invites", {
          params: { path: { project: project.slug } },
          body: vars,
        }),
      ),
    onSuccess: async (res) => {
      setInviteError(null);
      setCreatedInvite(res);
      await queryClient.invalidateQueries({ queryKey: queryKeys.projectInvites(project.slug) });
      toast.success(t("settings.members.inviteCreatedToast", { email: res.invite.email }));
    },
    onError: (err) => {
      if (err instanceof ApiError && err.details) {
        const first = Object.values(err.details)[0];
        if (first) {
          setInviteError(first);
          return;
        }
      }
      setInviteError(getApiErrorMessage(err, t("settings.members.inviteCreateError")));
    },
  });

  const revokeInviteMutation = useMutation({
    mutationFn: async (invite: ProjectInvite) =>
      unwrapVoid(
        await api.DELETE("/api/v1/projects/{project}/invites/{id}", {
          params: { path: { project: project.slug, id: invite.id } },
        }),
      ),
    onSuccess: async (_data, invite) => {
      setRevokingInvite(null);
      toast.success(t("settings.members.inviteRevokedToast", { email: invite.email }));
      await queryClient.invalidateQueries({ queryKey: queryKeys.projectInvites(project.slug) });
    },
    onError: (err) => {
      setRevokingInvite(null);
      handleApiError(err, t("settings.members.inviteRevokeError"));
    },
  });

  if (!isServer) {
    return null;
  }

  const members = membersQuery.data ?? [];
  const invites = invitesQuery.data ?? [];
  // Audit M4: accepted invites duplicate the members table, so only pending
  // invites show by default; "Show accepted" reveals the full history.
  const hasInviteHistory = invites.some((inv) => inv.status !== "pending");
  const visibleInvites = showAccepted ? invites : invites.filter((inv) => inv.status === "pending");
  const isExplicitMember = members.some((m) => m.user.id === me?.user.id);
  const now = new Date();

  const handleInviteOpenChange = (open: boolean) => {
    onInviteOpenChange(open);
    if (!open) {
      // Reset on close so the next "Invite people" starts from a clean form.
      setInviteEmail("");
      setInviteRole("viewer");
      setInviteError(null);
      setCreatedInvite(null);
    }
  };

  const closeInvite = () => handleInviteOpenChange(false);

  const handleInviteSubmit = (e: FormEvent) => {
    e.preventDefault();
    const trimmed = inviteEmail.trim();
    if (!trimmed) {
      setInviteError(t("settings.members.emailRequired"));
      return;
    }
    setInviteError(null);
    createInviteMutation.mutate({ email: trimmed, role: inviteRole });
  };

  const selectedRoleOption = ROLE_OPTIONS.find((opt) => opt.value === inviteRole);

  return (
    <>
      <Card aria-labelledby="members-heading">
        <CardHeader
          titleId="members-heading"
          title={t("settings.members.membersTitle")}
          description={t("settings.members.membersDescription", { project: project.name })}
          actions={
            isExplicitMember ? (
              <Button variant="outline" size="sm" onClick={() => setLeaveOpen(true)}>
                <LogOut className="size-3.5" aria-hidden="true" />
                <span>{t("settings.members.leaveProject")}</span>
              </Button>
            ) : null
          }
        />

        {membersQuery.isPending ? (
          <div className="flex flex-col gap-2 border-t border-border p-5">
            <Skeleton className="h-9 w-full" />
            <Skeleton className="h-9 w-full" />
          </div>
        ) : membersQuery.error ? (
          <div role="alert" className="border-t border-border p-5 text-[13px] text-destructive">
            {t("settings.members.loadMembersError", {
              message: getApiErrorMessage(membersQuery.error),
            })}
          </div>
        ) : members.length === 0 ? (
          <div className="border-t border-border p-5 text-[13px] text-muted-foreground">
            {t("settings.members.emptyMembers")}
          </div>
        ) : (
          <div className="overflow-x-auto">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>{t("settings.members.colMember")}</TableHead>
                  <TableHead className="w-36">{t("settings.members.colRole")}</TableHead>
                  <TableHead className="w-28">{t("settings.members.colJoined")}</TableHead>
                  {isOwner ? (
                    <TableHead className="w-28 text-right">
                      <span className="sr-only">{t("settings.common.actions")}</span>
                    </TableHead>
                  ) : null}
                </TableRow>
              </TableHeader>
              <TableBody>
                {members.map((member) => {
                  const isSelf = member.user.id === me?.user.id;
                  const joinedRel = formatRelativeTime(member.created_at, now, clock24h);
                  const joinedExact = formatExactTimestamp(member.created_at, clock24h).combined;
                  return (
                    <TableRow key={member.user.id}>
                      <TableCell>
                        <div className="flex items-center gap-2">
                          <span className="font-medium text-foreground">{member.user.name}</span>
                          {isSelf ? (
                            <Badge variant="neutral">{t("settings.common.you")}</Badge>
                          ) : null}
                        </div>
                        <div className="font-mono text-xs text-muted-foreground">
                          {member.user.email}
                        </div>
                      </TableCell>
                      <TableCell>
                        {isOwner ? (
                          <NativeSelect
                            controlSize="sm"
                            aria-label={t("settings.members.roleSelectAria", {
                              email: member.user.email,
                            })}
                            value={member.role}
                            disabled={updateRoleMutation.isPending}
                            onChange={(e) => {
                              const nextRole = e.target.value as ProjectRole;
                              const isDemotingOwner =
                                member.role === "owner" && nextRole !== "owner";
                              if (isSelf && isDemotingOwner) {
                                setPendingRoleChange({ member, role: nextRole });
                                return;
                              }
                              updateRoleMutation.mutate({
                                userId: member.user.id,
                                role: nextRole,
                              });
                            }}
                            wrapperClassName="w-28"
                          >
                            <option value="owner">{t("roles.owner")}</option>
                            <option value="member">{t("roles.member")}</option>
                            <option value="viewer">{t("roles.viewer")}</option>
                          </NativeSelect>
                        ) : (
                          <RoleBadge role={member.role} />
                        )}
                      </TableCell>
                      <TableCell
                        className="text-xs text-muted-foreground tabular-nums"
                        title={joinedExact}
                      >
                        {joinedRel}
                      </TableCell>
                      {isOwner ? (
                        <TableCell className="text-right">
                          <Button
                            variant="ghost"
                            size="xs"
                            aria-label={t("settings.members.removeAria", {
                              email: member.user.email,
                            })}
                            className="hover:bg-destructive-subtle hover:text-destructive"
                            onClick={() => setRemovingMember(member)}
                          >
                            <UserMinus className="size-3.5" aria-hidden="true" />
                            <span>{t("settings.members.removeButton")}</span>
                          </Button>
                        </TableCell>
                      ) : null}
                    </TableRow>
                  );
                })}
              </TableBody>
            </Table>
          </div>
        )}
      </Card>

      {isOwner ? (
        <Card aria-labelledby="invites-heading">
          <CardHeader
            titleId="invites-heading"
            title={t("settings.members.invitesTitle")}
            description={t("settings.members.invitesDescription")}
            actions={
              hasInviteHistory ? (
                <label
                  htmlFor={showAcceptedId}
                  className="inline-flex h-8 cursor-pointer items-center gap-2 text-[13px] font-medium text-foreground"
                >
                  <input
                    id={showAcceptedId}
                    type="checkbox"
                    checked={showAccepted}
                    onChange={(e) => setShowAccepted(e.target.checked)}
                    className="size-3.5 accent-accent"
                  />
                  {t("settings.members.showAccepted")}
                </label>
              ) : null
            }
          />

          {invitesQuery.isPending ? (
            <div className="flex flex-col gap-2 border-t border-border p-5">
              <Skeleton className="h-8 w-full" />
            </div>
          ) : invitesQuery.error ? (
            <div role="alert" className="border-t border-border p-5 text-[13px] text-destructive">
              {t("settings.members.loadInvitesError", {
                message: getApiErrorMessage(invitesQuery.error),
              })}
            </div>
          ) : visibleInvites.length === 0 ? (
            <div className="border-t border-border p-5 text-[13px] text-muted-foreground">
              {invites.length === 0
                ? t("settings.members.emptyInvitesNone")
                : t("settings.members.emptyInvitesNoPending")}
            </div>
          ) : (
            <div className="overflow-x-auto">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>{t("settings.members.colEmail")}</TableHead>
                    <TableHead className="w-28">{t("settings.members.colRole")}</TableHead>
                    <TableHead className="w-28">{t("settings.members.colStatus")}</TableHead>
                    <TableHead className="w-36">{t("settings.members.colExpires")}</TableHead>
                    <TableHead className="w-28 text-right">
                      <span className="sr-only">{t("settings.common.actions")}</span>
                    </TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {visibleInvites.map((inv) => {
                    const expExact = formatExactTimestamp(inv.expires_at, clock24h).combined;
                    return (
                      <TableRow key={inv.id}>
                        <TableCell>
                          <div className="font-mono text-xs text-foreground">{inv.email}</div>
                          {inv.created_by ? (
                            <div className="text-xs text-muted-foreground">
                              {t("settings.members.invitedBy", { name: inv.created_by })}
                            </div>
                          ) : null}
                        </TableCell>
                        <TableCell>
                          <RoleBadge role={inv.role} />
                        </TableCell>
                        <TableCell>
                          <Badge variant={inviteStatusBadgeVariant(inv.status)} dot>
                            {t(INVITE_STATUS_KEY[inv.status])}
                          </Badge>
                        </TableCell>
                        <TableCell
                          className="text-xs whitespace-nowrap text-muted-foreground tabular-nums"
                          title={expExact}
                        >
                          {formatExactTimestamp(inv.expires_at, clock24h).local}
                        </TableCell>
                        <TableCell className="text-right">
                          {inv.status === "pending" ? (
                            <Button
                              variant="ghost"
                              size="xs"
                              aria-label={t("settings.members.revokeAria", { email: inv.email })}
                              className="hover:bg-destructive-subtle hover:text-destructive"
                              onClick={() => setRevokingInvite(inv)}
                            >
                              <Trash2 className="size-3.5" aria-hidden="true" />
                              <span>{t("settings.members.revokeButton")}</span>
                            </Button>
                          ) : (
                            <span className="text-xs text-muted-foreground">—</span>
                          )}
                        </TableCell>
                      </TableRow>
                    );
                  })}
                </TableBody>
              </Table>
            </div>
          )}
        </Card>
      ) : null}

      <Card aria-labelledby="client-view-heading">
        <CardHeader
          titleId="client-view-heading"
          title={t("settings.members.clientViewTitle")}
          description={
            <>
              {t("settings.members.clientViewDescriptionBase")}{" "}
              {project.settings.viewer_hide_technical
                ? t("settings.members.clientViewTechnicalHidden")
                : t("settings.members.clientViewTechnicalVisible")}
            </>
          }
          actions={
            isOwner ? (
              <Button
                variant="outline"
                size="sm"
                onClick={() => {
                  setPreviewAsViewer(true);
                  void navigate({ to: "/p/$project", params: { project: project.slug } });
                }}
              >
                <Eye className="size-3.5" aria-hidden="true" />
                <span>{t("header.previewAsViewer")}</span>
              </Button>
            ) : null
          }
        />
      </Card>

      <Dialog
        open={inviteOpen}
        onOpenChange={handleInviteOpenChange}
        title={
          createdInvite
            ? t("settings.members.inviteReadyTitle")
            : t("settings.members.inviteDialogTitle", { project: project.name })
        }
        description={
          createdInvite
            ? t("settings.members.inviteReadyDescription")
            : t("settings.members.inviteDialogDescription")
        }
      >
        {createdInvite ? (
          <div className="flex flex-col gap-4">
            <div className="flex items-start gap-2 rounded-md border border-success/30 bg-success-subtle px-3 py-2.5 text-xs text-success-foreground">
              <CheckCircle2 className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
              <div>
                {t("settings.members.inviteReadyBannerPrefix")}{" "}
                <strong className="font-medium">{createdInvite.invite.email}</strong>{" "}
                {t("settings.members.inviteReadyBannerAs")}{" "}
                <strong className="font-medium">{t(ROLE_KEY[createdInvite.invite.role])}</strong>
                {t("settings.members.inviteReadyBannerSuffix")}
              </div>
            </div>

            <div className="flex flex-col gap-1.5">
              <label htmlFor="created-invite-url" className="text-xs font-medium text-foreground">
                {t("settings.members.inviteLinkLabel")}
              </label>
              <div className="flex items-center gap-2">
                <Input
                  id="created-invite-url"
                  readOnly
                  value={createdInvite.url}
                  className="font-mono text-xs"
                  onFocus={(e) => e.currentTarget.select()}
                />
                <Button
                  type="button"
                  variant="primary"
                  size="sm"
                  onClick={() =>
                    void copyToClipboard(
                      createdInvite.url,
                      t("settings.members.inviteLinkCopyLabel"),
                    )
                  }
                >
                  <Copy className="size-3.5" aria-hidden="true" />
                  <span>{t("settings.common.copy")}</span>
                </Button>
              </div>
            </div>

            <div className="flex justify-end">
              <Button variant="outline" size="sm" onClick={closeInvite}>
                {t("settings.common.done")}
              </Button>
            </div>
          </div>
        ) : (
          <form onSubmit={handleInviteSubmit} className="flex flex-col gap-4">
            <div className="flex flex-col gap-1.5">
              <label htmlFor={emailId} className="text-xs font-medium text-foreground">
                {t("settings.members.emailAddressLabel")}
              </label>
              <Input
                id={emailId}
                type="email"
                autoFocus
                required
                placeholder={t("settings.members.emailPlaceholder")}
                value={inviteEmail}
                onChange={(e) => {
                  setInviteEmail(e.target.value);
                  if (inviteError) {
                    setInviteError(null);
                  }
                }}
              />
            </div>

            <div className="flex flex-col gap-1.5">
              <label htmlFor={roleId} className="text-xs font-medium text-foreground">
                {t("settings.members.colRole")}
              </label>
              <NativeSelect
                id={roleId}
                value={inviteRole}
                onChange={(e) => setInviteRole(e.target.value as ProjectRole)}
                wrapperClassName="w-full"
              >
                {ROLE_OPTIONS.map((opt) => (
                  <option key={opt.value} value={opt.value}>
                    {t(opt.labelKey)}
                  </option>
                ))}
              </NativeSelect>
              <p className="text-xs text-muted-foreground">
                {selectedRoleOption ? t(selectedRoleOption.descriptionKey) : null}
              </p>
            </div>

            {inviteError ? (
              <p role="alert" className="text-xs font-medium text-destructive">
                {inviteError}
              </p>
            ) : null}

            <div className="flex items-center justify-end gap-2 pt-1">
              <Button type="button" variant="outline" size="sm" onClick={closeInvite}>
                {t("common.cancel")}
              </Button>
              <Button
                type="submit"
                variant="primary"
                size="sm"
                disabled={createInviteMutation.isPending}
              >
                {createInviteMutation.isPending
                  ? t("settings.common.creating")
                  : t("settings.members.createInviteSubmit")}
              </Button>
            </div>
          </form>
        )}
      </Dialog>

      <ConfirmDialog
        open={Boolean(pendingRoleChange)}
        onOpenChange={(open) => {
          if (!open) {
            setPendingRoleChange(null);
          }
        }}
        title={
          pendingRoleChange
            ? t("settings.members.demoteSelfTitle", { role: t(ROLE_KEY[pendingRoleChange.role]) })
            : t("settings.members.demoteSelfTitleFallback")
        }
        description={
          pendingRoleChange
            ? pendingRoleChange.role === "viewer"
              ? t("settings.members.demoteSelfViewerDescription", { project: project.name })
              : t("settings.members.demoteSelfMemberDescription", { project: project.name })
            : ""
        }
        confirmLabel={t("settings.members.changeRoleConfirm")}
        destructive
        pending={updateRoleMutation.isPending}
        onConfirm={() => {
          if (pendingRoleChange) {
            updateRoleMutation.mutate({
              userId: pendingRoleChange.member.user.id,
              role: pendingRoleChange.role,
            });
          }
        }}
      />

      <ConfirmDialog
        open={Boolean(removingMember)}
        onOpenChange={(open) => {
          if (!open) {
            setRemovingMember(null);
          }
        }}
        title={
          removingMember
            ? t("settings.members.removeDialogTitle", { name: removingMember.user.name })
            : t("settings.members.removeDialogTitleFallback")
        }
        description={
          removingMember
            ? t("settings.members.removeDialogDescription", {
                email: removingMember.user.email,
                project: project.name,
              })
            : ""
        }
        confirmLabel={t("settings.members.removeDialogConfirm")}
        destructive
        pending={removeMemberMutation.isPending}
        onConfirm={() => {
          if (removingMember) {
            removeMemberMutation.mutate(removingMember);
          }
        }}
      />

      <ConfirmDialog
        open={Boolean(revokingInvite)}
        onOpenChange={(open) => {
          if (!open) {
            setRevokingInvite(null);
          }
        }}
        title={
          revokingInvite
            ? t("settings.members.revokeDialogTitle", { email: revokingInvite.email })
            : t("settings.members.revokeDialogTitleFallback")
        }
        description={t("settings.members.revokeDialogDescription")}
        confirmLabel={t("settings.members.revokeDialogConfirm")}
        destructive
        pending={revokeInviteMutation.isPending}
        onConfirm={() => {
          if (revokingInvite) {
            revokeInviteMutation.mutate(revokingInvite);
          }
        }}
      />

      <ConfirmDialog
        open={leaveOpen}
        onOpenChange={setLeaveOpen}
        title={t("settings.members.leaveDialogTitle", { project: project.name })}
        description={t("settings.members.leaveDialogDescription")}
        confirmLabel={t("settings.members.leaveProject")}
        destructive
        pending={leaveMutation.isPending}
        onConfirm={() => leaveMutation.mutate()}
      />
    </>
  );
}

export function MembersSettingsPage({ projectSlug }: { projectSlug: string }) {
  const { t } = useI18n();
  const { data: meta } = useQuery(metaQueryOptions());
  const [inviteOpen, setInviteOpen] = useState(false);
  const isServer = meta?.mode === "server";

  return (
    <ProjectSettingsLayout
      projectSlug={projectSlug}
      section="members"
      title={t("settings.nav.members")}
      // Audit M5: only owners can invite or change roles, so other roles get a plain subtitle.
      description={(project) =>
        project.role === "owner"
          ? t("settings.members.pageDescriptionOwner")
          : t("settings.members.pageDescriptionMember", { project: project.name })
      }
      actions={(project) =>
        isServer && project.role === "owner" ? (
          <Button variant="primary" size="sm" onClick={() => setInviteOpen(true)}>
            <MailPlus className="size-3.5" aria-hidden="true" />
            <span>{t("settings.members.invitePeople")}</span>
          </Button>
        ) : null
      }
    >
      {(project) => (
        <MembersSettingsContent
          project={project}
          inviteOpen={inviteOpen}
          onInviteOpenChange={setInviteOpen}
        />
      )}
    </ProjectSettingsLayout>
  );
}
