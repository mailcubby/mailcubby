import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import {
  Ban,
  CheckCircle2,
  Copy,
  KeyRound,
  Search,
  Trash2,
  UserCheck,
  UserPlus,
} from "lucide-react";
import { type FormEvent, useEffect, useId, useMemo, useState } from "react";
import { toast } from "sonner";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { ConfirmDialog, Dialog } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { Switch } from "@/components/ui/switch";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { AdminLayout } from "@/features/admin/AdminLayout";
import {
  type AdminCreateUserResponse,
  type AdminPasswordResetResponse,
  type AdminUpdateUserRequest,
  type AdminUser,
  ApiError,
  api,
  getApiErrorMessage,
  handleApiError,
  unwrap,
  unwrapVoid,
} from "@/lib/api";
import { copyToClipboard } from "@/lib/clipboard";
import { formatCount, formatExactTimestamp, formatRelativeTime } from "@/lib/format";
import { useI18n } from "@/lib/i18n";
import { useClock24hPreference } from "@/lib/preferences";
import { authMeQueryOptions, metaQueryOptions } from "@/lib/queries";
import { queryKeys } from "@/lib/queryKeys";

export function AdminUsersPage() {
  const { t, tp } = useI18n();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const [clock24h] = useClock24hPreference();
  const { data: meta } = useQuery(metaQueryOptions());
  const { data: me } = useQuery(authMeQueryOptions());

  const isAdmin = Boolean(meta?.mode === "server" && me?.user.is_admin);

  const [searchInput, setSearchInput] = useState("");
  const [debouncedQuery, setDebouncedQuery] = useState("");
  const [createOpen, setCreateOpen] = useState(false);
  const [newName, setNewName] = useState("");
  const [newEmail, setNewEmail] = useState("");
  const [newIsAdmin, setNewIsAdmin] = useState(false);
  const [newCanCreate, setNewCanCreate] = useState(false);
  const [createError, setCreateError] = useState<string | null>(null);
  const [createdUserResult, setCreatedUserResult] = useState<AdminCreateUserResponse | null>(null);

  const [resetResult, setResetResult] = useState<{
    user: AdminUser;
    data: AdminPasswordResetResponse;
  } | null>(null);
  const [disablingUser, setDisablingUser] = useState<AdminUser | null>(null);
  const [deletingUser, setDeletingUser] = useState<AdminUser | null>(null);
  const [demotingAdmin, setDemotingAdmin] = useState<AdminUser | null>(null);

  const searchId = useId();
  const nameId = useId();
  const emailId = useId();
  const isAdminId = useId();
  const canCreateId = useId();

  useEffect(() => {
    const timer = window.setTimeout(() => setDebouncedQuery(searchInput.trim()), 200);
    return () => window.clearTimeout(timer);
  }, [searchInput]);

  const usersQuery = useInfiniteQuery({
    queryKey: queryKeys.adminUsers(debouncedQuery ? { q: debouncedQuery } : undefined),
    initialPageParam: undefined as string | undefined,
    enabled: isAdmin,
    queryFn: async ({ pageParam }) =>
      unwrap(
        await api.GET("/api/v1/admin/users", {
          params: {
            query: {
              limit: 50,
              ...(pageParam ? { cursor: pageParam } : {}),
              ...(debouncedQuery ? { q: debouncedQuery } : {}),
            },
          },
        }),
      ),
    getNextPageParam: (lastPage) => lastPage.next_cursor ?? undefined,
  });

  const users = useMemo(
    () => usersQuery.data?.pages.flatMap((page) => page.items) ?? [],
    [usersQuery.data],
  );

  const invalidateUsers = async () => {
    await queryClient.invalidateQueries({ queryKey: ["admin", "users"] });
  };

  const createUserMutation = useMutation({
    mutationFn: async (vars: {
      name: string;
      email: string;
      is_admin: boolean;
      can_create_projects: boolean;
    }) =>
      unwrap(
        await api.POST("/api/v1/admin/users", {
          body: vars,
        }),
      ),
    onSuccess: async (res) => {
      setCreateError(null);
      setCreatedUserResult(res);
      await invalidateUsers();
      toast.success(t("admin.users.createdToast", { email: res.user.email }));
    },
    onError: (err) => {
      if (err instanceof ApiError && err.details) {
        const first = Object.values(err.details)[0];
        if (first) {
          setCreateError(first);
          return;
        }
      }
      setCreateError(getApiErrorMessage(err, t("admin.users.createError")));
    },
  });

  const updateUserMutation = useMutation({
    mutationFn: async ({ id, body }: { id: number; body: AdminUpdateUserRequest }) =>
      unwrap(
        await api.PATCH("/api/v1/admin/users/{id}", {
          params: { path: { id } },
          body,
        }),
      ),
    onSuccess: async (updated, vars) => {
      setDisablingUser(null);
      setDemotingAdmin(null);
      await invalidateUsers();
      const isSelfDemotion = updated.id === me?.user.id && vars.body.is_admin === false;
      if (updated.id === me?.user.id) {
        await queryClient.invalidateQueries({ queryKey: queryKeys.authMe() });
      }
      if (vars.body.disabled === true) {
        toast.success(t("admin.users.disabledToast", { email: updated.email }));
      } else if (vars.body.disabled === false) {
        toast.success(t("admin.users.enabledToast", { email: updated.email }));
      } else {
        toast.success(t("admin.users.updatedToast", { email: updated.email }));
      }
      if (isSelfDemotion) {
        await navigate({ to: "/", replace: true });
      }
    },
    onError: (err) => {
      setDisablingUser(null);
      setDemotingAdmin(null);
      handleApiError(err, t("admin.users.updateError"));
    },
  });

  const deleteUserMutation = useMutation({
    mutationFn: async (user: AdminUser) =>
      unwrapVoid(
        await api.DELETE("/api/v1/admin/users/{id}", {
          params: { path: { id: user.id } },
        }),
      ),
    onSuccess: async (_data, user) => {
      setDeletingUser(null);
      await invalidateUsers();
      toast.success(t("admin.users.deletedToast", { email: user.email }));
    },
    onError: (err) => {
      setDeletingUser(null);
      handleApiError(err, t("admin.users.deleteError"));
    },
  });

  const passwordResetMutation = useMutation({
    mutationFn: async (user: AdminUser) => ({
      user,
      data: unwrap(
        await api.POST("/api/v1/admin/users/{id}/password-reset", {
          params: { path: { id: user.id } },
        }),
      ),
    }),
    onSuccess: (res) => {
      setResetResult(res);
      toast.success(t("admin.users.resetLinkToast", { email: res.user.email }));
    },
    onError: (err) => {
      handleApiError(err, t("admin.users.resetLinkError"));
    },
  });

  const handleCreateSubmit = (e: FormEvent) => {
    e.preventDefault();
    const trimmedName = newName.trim();
    const trimmedEmail = newEmail.trim();
    if (!trimmedName) {
      setCreateError(t("admin.users.fullNameRequired"));
      return;
    }
    if (!trimmedEmail) {
      setCreateError(t("admin.users.emailRequired"));
      return;
    }
    setCreateError(null);
    createUserMutation.mutate({
      name: trimmedName,
      email: trimmedEmail,
      is_admin: newIsAdmin,
      can_create_projects: newCanCreate,
    });
  };

  const now = new Date();

  return (
    <AdminLayout
      section="users"
      title={t("admin.nav.users")}
      description={t("admin.users.pageDescription")}
      actions={
        <Button
          variant="primary"
          size="sm"
          onClick={() => {
            setNewName("");
            setNewEmail("");
            setNewIsAdmin(false);
            setNewCanCreate(false);
            setCreateError(null);
            setCreatedUserResult(null);
            setCreateOpen(true);
          }}
        >
          <UserPlus className="size-3.5" aria-hidden="true" />
          <span>{t("admin.users.inviteUser")}</span>
        </Button>
      }
    >
      <div className="flex flex-col gap-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="relative w-full max-w-xs">
            <label htmlFor={searchId} className="sr-only">
              {t("admin.users.searchLabel")}
            </label>
            <Search
              className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-muted-foreground"
              aria-hidden="true"
            />
            <Input
              id={searchId}
              type="search"
              placeholder={t("admin.users.searchPlaceholder")}
              value={searchInput}
              onChange={(e) => setSearchInput(e.target.value)}
              className="pl-8"
            />
          </div>
          <span className="text-xs text-muted-foreground tabular-nums">
            {tp("admin.users.count", users.length, { count: formatCount(users.length) })}
            {usersQuery.hasNextPage ? "+" : ""}
          </span>
        </div>

        <Card>
          {usersQuery.isPending ? (
            <div className="flex flex-col gap-2 p-5">
              <Skeleton className="h-10 w-full" />
              <Skeleton className="h-10 w-full" />
              <Skeleton className="h-10 w-full" />
            </div>
          ) : usersQuery.error ? (
            <div role="alert" className="p-5 text-xs text-destructive">
              {t("admin.users.loadError", { message: getApiErrorMessage(usersQuery.error) })}
            </div>
          ) : users.length === 0 ? (
            <div className="p-6 text-center text-xs text-muted-foreground">
              {debouncedQuery
                ? t("admin.users.emptyNoMatch", { query: debouncedQuery })
                : t("admin.users.emptyNone")}
            </div>
          ) : (
            <div className="overflow-x-auto">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>{t("admin.users.colUser")}</TableHead>
                    <TableHead>{t("header.admin")}</TableHead>
                    <TableHead>{t("admin.users.colCreateProjects")}</TableHead>
                    <TableHead className="text-right">{t("admin.nav.projects")}</TableHead>
                    <TableHead>{t("admin.users.colLastLogin")}</TableHead>
                    <TableHead className="text-right">{t("admin.common.actions")}</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {users.map((user) => {
                    const isSelf = user.id === me?.user.id;
                    const isDisabled = user.disabled_at !== null;
                    const lastLoginRel = user.last_login_at
                      ? formatRelativeTime(user.last_login_at, now, clock24h)
                      : null;
                    const lastLoginExact = user.last_login_at
                      ? formatExactTimestamp(user.last_login_at, clock24h).combined
                      : undefined;

                    return (
                      <TableRow key={user.id}>
                        <TableCell>
                          <div className="flex flex-wrap items-center gap-1.5">
                            <span className="font-medium text-foreground">{user.name}</span>
                            {isSelf ? (
                              <Badge variant="neutral">{t("settings.common.you")}</Badge>
                            ) : null}
                            {!user.has_password ? (
                              <Badge variant="warning" dot>
                                {t("admin.users.badgePendingInvite")}
                              </Badge>
                            ) : null}
                            {isDisabled ? (
                              <Badge variant="neutral" dot>
                                {t("settings.common.disabled")}
                              </Badge>
                            ) : null}
                          </div>
                          <div className="font-mono text-xs text-muted-foreground">
                            {user.email}
                          </div>
                        </TableCell>

                        <TableCell>
                          <Switch
                            aria-label={t("admin.users.adminSwitchAria", { email: user.email })}
                            checked={user.is_admin}
                            disabled={updateUserMutation.isPending}
                            onChange={(e) => {
                              if (!e.target.checked) {
                                setDemotingAdmin(user);
                                return;
                              }
                              updateUserMutation.mutate({
                                id: user.id,
                                body: { is_admin: true },
                              });
                            }}
                          />
                        </TableCell>

                        <TableCell>
                          <Switch
                            aria-label={t("admin.users.createProjectsSwitchAria", {
                              email: user.email,
                            })}
                            checked={user.can_create_projects}
                            disabled={updateUserMutation.isPending}
                            onChange={(e) =>
                              updateUserMutation.mutate({
                                id: user.id,
                                body: { can_create_projects: e.target.checked },
                              })
                            }
                          />
                        </TableCell>

                        <TableCell className="text-right text-xs text-muted-foreground tabular-nums">
                          {formatCount(user.project_count)}
                        </TableCell>

                        <TableCell
                          className="text-xs text-muted-foreground tabular-nums"
                          title={lastLoginExact}
                        >
                          {lastLoginRel ?? t("admin.users.neverLoggedIn")}
                        </TableCell>

                        <TableCell className="text-right">
                          <div className="inline-flex items-center gap-1">
                            <Button
                              variant="ghost"
                              size="xs"
                              title={t("admin.users.resetLinkTitle")}
                              aria-label={t("admin.users.resetLinkAria", { email: user.email })}
                              disabled={passwordResetMutation.isPending}
                              onClick={() => passwordResetMutation.mutate(user)}
                            >
                              <KeyRound className="size-3.5" aria-hidden="true" />
                              <span className="hidden lg:inline">
                                {t("admin.users.resetLinkButton")}
                              </span>
                            </Button>

                            {isDisabled ? (
                              <Button
                                variant="ghost"
                                size="xs"
                                aria-label={t("admin.users.enableAria", { email: user.email })}
                                disabled={updateUserMutation.isPending}
                                onClick={() =>
                                  updateUserMutation.mutate({
                                    id: user.id,
                                    body: { disabled: false },
                                  })
                                }
                              >
                                <UserCheck className="size-3.5" aria-hidden="true" />
                                <span className="hidden lg:inline">
                                  {t("admin.users.enableButton")}
                                </span>
                              </Button>
                            ) : (
                              <Button
                                variant="ghost"
                                size="xs"
                                aria-label={t("admin.users.disableAria", { email: user.email })}
                                className="text-muted-foreground hover:text-destructive"
                                onClick={() => setDisablingUser(user)}
                              >
                                <Ban className="size-3.5" aria-hidden="true" />
                                <span className="hidden lg:inline">
                                  {t("admin.users.disableButton")}
                                </span>
                              </Button>
                            )}

                            <Button
                              variant="ghost"
                              size="icon"
                              aria-label={t("admin.users.deleteAria", { email: user.email })}
                              title={t("admin.users.deleteAria", { email: user.email })}
                              className="size-7 text-muted-foreground hover:text-destructive"
                              onClick={() => setDeletingUser(user)}
                            >
                              <Trash2 className="size-3.5" aria-hidden="true" />
                            </Button>
                          </div>
                        </TableCell>
                      </TableRow>
                    );
                  })}
                </TableBody>
              </Table>
            </div>
          )}

          {usersQuery.hasNextPage ? (
            <div className="border-t border-border p-3 text-center">
              <Button
                variant="outline"
                size="xs"
                disabled={usersQuery.isFetchingNextPage}
                onClick={() => void usersQuery.fetchNextPage()}
              >
                {usersQuery.isFetchingNextPage
                  ? t("admin.users.loadingMore")
                  : t("admin.users.loadMore")}
              </Button>
            </div>
          ) : null}
        </Card>
      </div>

      <Dialog
        open={createOpen}
        onOpenChange={(open) => {
          setCreateOpen(open);
          if (!open) {
            setCreatedUserResult(null);
            setCreateError(null);
          }
        }}
        title={createdUserResult ? t("admin.users.inviteReadyTitle") : t("admin.users.inviteUser")}
        description={
          createdUserResult
            ? t("admin.users.inviteReadyDescription")
            : t("admin.users.inviteDialogDescription")
        }
      >
        {createdUserResult ? (
          <div className="flex flex-col gap-4">
            <div className="flex items-start gap-2 rounded-md border border-success/30 bg-success-subtle px-3 py-2.5 text-xs text-success-foreground">
              <CheckCircle2 className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
              <div>
                {t("admin.users.createdBannerPrefix")}{" "}
                <strong className="font-medium">{createdUserResult.user.name}</strong> (
                <span className="font-mono">{createdUserResult.user.email}</span>
                {t("admin.users.createdBannerSuffix")}
              </div>
            </div>

            <div className="flex flex-col gap-1.5">
              <label
                htmlFor="created-user-invite-url"
                className="text-xs font-medium text-foreground"
              >
                {t("settings.members.inviteLinkLabel")}
              </label>
              <div className="flex items-center gap-2">
                <Input
                  id="created-user-invite-url"
                  readOnly
                  value={createdUserResult.invite_url}
                  className="font-mono text-xs"
                  onFocus={(e) => e.currentTarget.select()}
                />
                <Button
                  type="button"
                  variant="primary"
                  size="sm"
                  onClick={() =>
                    void copyToClipboard(
                      createdUserResult.invite_url,
                      t("admin.users.inviteLinkCopyLabel"),
                    )
                  }
                >
                  <Copy className="size-3.5" aria-hidden="true" />
                  <span>{t("settings.common.copy")}</span>
                </Button>
              </div>
            </div>

            <div className="flex justify-end">
              <Button variant="outline" size="sm" onClick={() => setCreateOpen(false)}>
                {t("settings.common.done")}
              </Button>
            </div>
          </div>
        ) : (
          <form onSubmit={handleCreateSubmit} className="flex flex-col gap-4">
            <div className="flex flex-col gap-1.5">
              <label htmlFor={nameId} className="text-xs font-medium text-foreground">
                {t("admin.users.fullNameLabel")}
              </label>
              <Input
                id={nameId}
                autoFocus
                required
                maxLength={80}
                placeholder={t("admin.users.fullNamePlaceholder")}
                value={newName}
                onChange={(e) => {
                  setNewName(e.target.value);
                  if (createError) {
                    setCreateError(null);
                  }
                }}
              />
            </div>

            <div className="flex flex-col gap-1.5">
              <label htmlFor={emailId} className="text-xs font-medium text-foreground">
                {t("settings.members.emailAddressLabel")}
              </label>
              <Input
                id={emailId}
                type="email"
                required
                placeholder={t("admin.users.emailPlaceholder")}
                value={newEmail}
                onChange={(e) => {
                  setNewEmail(e.target.value);
                  if (createError) {
                    setCreateError(null);
                  }
                }}
              />
            </div>

            <div className="flex flex-col gap-2.5 rounded-md border border-border bg-background/60 p-3">
              <label
                htmlFor={canCreateId}
                className="flex cursor-pointer items-start gap-2.5 text-xs"
              >
                <input
                  id={canCreateId}
                  type="checkbox"
                  checked={newCanCreate}
                  onChange={(e) => setNewCanCreate(e.target.checked)}
                  className="mt-0.5 size-3.5 accent-accent"
                />
                <span>
                  <span className="font-medium text-foreground">
                    {t("admin.users.canCreateProjectsLabel")}
                  </span>
                  <span className="block text-muted-foreground">
                    {t("admin.users.canCreateProjectsDescription")}
                  </span>
                </span>
              </label>

              <label
                htmlFor={isAdminId}
                className="flex cursor-pointer items-start gap-2.5 text-xs"
              >
                <input
                  id={isAdminId}
                  type="checkbox"
                  checked={newIsAdmin}
                  onChange={(e) => setNewIsAdmin(e.target.checked)}
                  className="mt-0.5 size-3.5 accent-accent"
                />
                <span>
                  <span className="font-medium text-foreground">
                    {t("admin.users.instanceAdminLabel")}
                  </span>
                  <span className="block text-muted-foreground">
                    {t("admin.users.instanceAdminDescription")}
                  </span>
                </span>
              </label>
            </div>

            {createError ? (
              <p role="alert" className="text-xs font-medium text-destructive">
                {createError}
              </p>
            ) : null}

            <div className="flex items-center justify-end gap-2 pt-1">
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => setCreateOpen(false)}
              >
                {t("common.cancel")}
              </Button>
              <Button
                type="submit"
                variant="primary"
                size="sm"
                disabled={createUserMutation.isPending}
              >
                {createUserMutation.isPending
                  ? t("settings.common.creating")
                  : t("admin.users.createSubmit")}
              </Button>
            </div>
          </form>
        )}
      </Dialog>

      <Dialog
        open={Boolean(resetResult)}
        onOpenChange={(open) => {
          if (!open) {
            setResetResult(null);
          }
        }}
        title={t("admin.users.resetDialogTitle")}
        description={
          resetResult
            ? t("admin.users.resetDialogDescription", { email: resetResult.user.email })
            : ""
        }
      >
        {resetResult ? (
          <div className="flex flex-col gap-4">
            <div className="flex flex-col gap-1.5">
              <label htmlFor="reset-link-url" className="text-xs font-medium text-foreground">
                {t("admin.users.resetUrlLabel")}
              </label>
              <div className="flex items-center gap-2">
                <Input
                  id="reset-link-url"
                  readOnly
                  value={resetResult.data.url}
                  className="font-mono text-xs"
                  onFocus={(e) => e.currentTarget.select()}
                />
                <Button
                  type="button"
                  variant="primary"
                  size="sm"
                  onClick={() =>
                    void copyToClipboard(resetResult.data.url, t("admin.users.resetLinkCopyLabel"))
                  }
                >
                  <Copy className="size-3.5" aria-hidden="true" />
                  <span>{t("settings.common.copy")}</span>
                </Button>
              </div>
              <p className="text-[11px] text-muted-foreground">
                {t("admin.users.resetExpiresAt", {
                  time: formatExactTimestamp(resetResult.data.expires_at, clock24h).local,
                })}
              </p>
            </div>
            <div className="flex justify-end">
              <Button variant="outline" size="sm" onClick={() => setResetResult(null)}>
                {t("settings.common.done")}
              </Button>
            </div>
          </div>
        ) : null}
      </Dialog>

      <ConfirmDialog
        open={Boolean(demotingAdmin)}
        onOpenChange={(open) => {
          if (!open) {
            setDemotingAdmin(null);
          }
        }}
        title={
          demotingAdmin
            ? demotingAdmin.id === me?.user.id
              ? t("admin.users.demoteSelfTitle")
              : t("admin.users.demoteOtherTitle", { name: demotingAdmin.name })
            : t("admin.users.demoteFallbackTitle")
        }
        description={
          demotingAdmin
            ? demotingAdmin.id === me?.user.id
              ? t("admin.users.demoteSelfDescription")
              : t("admin.users.demoteOtherDescription", { email: demotingAdmin.email })
            : ""
        }
        confirmLabel={t("admin.users.demoteConfirm")}
        destructive
        pending={updateUserMutation.isPending}
        onConfirm={() => {
          if (demotingAdmin) {
            updateUserMutation.mutate({ id: demotingAdmin.id, body: { is_admin: false } });
          }
        }}
      />

      <ConfirmDialog
        open={Boolean(disablingUser)}
        onOpenChange={(open) => {
          if (!open) {
            setDisablingUser(null);
          }
        }}
        title={
          disablingUser
            ? t("admin.users.disableDialogTitle", { name: disablingUser.name })
            : t("admin.users.disableDialogTitleFallback")
        }
        description={
          disablingUser
            ? t("admin.users.disableDialogDescription", { email: disablingUser.email })
            : ""
        }
        confirmLabel={t("admin.users.disableDialogConfirm")}
        destructive
        pending={updateUserMutation.isPending}
        onConfirm={() => {
          if (disablingUser) {
            updateUserMutation.mutate({ id: disablingUser.id, body: { disabled: true } });
          }
        }}
      />

      <ConfirmDialog
        open={Boolean(deletingUser)}
        onOpenChange={(open) => {
          if (!open) {
            setDeletingUser(null);
          }
        }}
        title={
          deletingUser
            ? t("admin.users.deleteDialogTitle", { name: deletingUser.name })
            : t("admin.users.deleteDialogTitleFallback")
        }
        description={
          deletingUser
            ? t("admin.users.deleteDialogDescription", { email: deletingUser.email })
            : ""
        }
        confirmLabel={t("admin.users.deleteDialogConfirm")}
        destructive
        pending={deleteUserMutation.isPending}
        onConfirm={() => {
          if (deletingUser) {
            deleteUserMutation.mutate(deletingUser);
          }
        }}
      />
    </AdminLayout>
  );
}
