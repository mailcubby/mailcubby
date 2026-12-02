import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { Monitor, Trash2 } from "lucide-react";
import { type FormEvent, useEffect, useState } from "react";
import { toast } from "sonner";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardFooter, CardHeader } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import { AccountLayout } from "@/features/account/AccountLayout";
import { PasswordInput } from "@/features/auth/PasswordInput";
import {
  ApiError,
  api,
  handleApiError,
  type SessionSummary,
  setCsrfToken,
  unwrap,
  unwrapVoid,
} from "@/lib/api";
import { formatExactTimestamp, formatRelativeTime } from "@/lib/format";
import { useI18n } from "@/lib/i18n";
import { useClock24hPreference } from "@/lib/preferences";
import { authSessionsQueryOptions, metaQueryOptions } from "@/lib/queries";
import { queryKeys } from "@/lib/queryKeys";

export function SecurityPage() {
  const { t } = useI18n();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const { data: meta } = useQuery(metaQueryOptions());
  const { data: sessions, isLoading: sessionsLoading } = useQuery({
    ...authSessionsQueryOptions(),
    enabled: meta?.mode === "server",
  });
  const [clock24h] = useClock24hPreference();

  const [currentPassword, setCurrentPassword] = useState("");
  const [newPassword, setNewPassword] = useState("");
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});

  useEffect(() => {
    if (meta && meta.mode !== "server") {
      void navigate({ to: "/account/preferences", replace: true });
    }
  }, [meta, navigate]);

  useEffect(() => {
    document.title = t("account.security.pageTitle", {
      instance: meta?.instance_name || "Mailcubby",
    });
  }, [meta?.instance_name, t]);

  const changePasswordMutation = useMutation({
    mutationFn: async (vars: { current_password: string; new_password: string }) =>
      unwrap(
        await api.PATCH("/api/v1/auth/me", {
          body: vars,
        }),
      ),
    onSuccess: async () => {
      setCurrentPassword("");
      setNewPassword("");
      setFieldErrors({});
      await queryClient.invalidateQueries({ queryKey: queryKeys.authSessions() });
      toast.success(t("account.security.passwordUpdatedToast"));
    },
    onError: (err) => {
      if (err instanceof ApiError && err.status === 422 && err.details) {
        setFieldErrors(err.details);
        return;
      }
      handleApiError(err, t("account.security.changePasswordFailed"));
    },
  });

  const revokeSessionMutation = useMutation({
    mutationFn: async (session: SessionSummary) => {
      unwrapVoid(
        await api.DELETE("/api/v1/auth/sessions/{id}", {
          params: { path: { id: session.id } },
        }),
      );
      return session;
    },
    onSuccess: async (revoked) => {
      if (revoked.current) {
        setCsrfToken("");
        queryClient.clear();
        await navigate({ to: "/login", search: { returnTo: undefined } });
        return;
      }
      await queryClient.invalidateQueries({ queryKey: queryKeys.authSessions() });
      toast.success(t("account.security.sessionRevokedToast"));
    },
    onError: (err) => {
      handleApiError(err, t("account.security.revokeSessionFailed"));
    },
  });

  const handlePasswordSubmit = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const errs: Record<string, string> = {};
    if (!currentPassword) {
      errs.current_password = t("account.security.currentPasswordRequired");
    }
    if (newPassword.length < 10 || newPassword.length > 256) {
      errs.new_password = t("account.security.newPasswordLengthError");
    }
    if (Object.keys(errs).length > 0) {
      setFieldErrors(errs);
      return;
    }
    setFieldErrors({});
    changePasswordMutation.mutate({
      current_password: currentPassword,
      new_password: newPassword,
    });
  };

  return (
    <AccountLayout
      section="security"
      title={t("account.security.title")}
      description={t("account.security.description")}
    >
      <div className="flex flex-col gap-4">
        <Card aria-labelledby="change-password-heading">
          <CardHeader
            title={t("account.security.changePasswordTitle")}
            titleId="change-password-heading"
            description={t("account.security.changePasswordDescription")}
          />

          <form
            onSubmit={handlePasswordSubmit}
            method="post"
            aria-labelledby="change-password-heading"
            noValidate
          >
            <CardContent className="flex flex-col gap-4">
              <div className="flex flex-col gap-1.5">
                <label htmlFor="current-password" className="text-xs font-medium text-foreground">
                  {t("account.security.currentPasswordLabel")}
                </label>
                <PasswordInput
                  id="current-password"
                  name="current-password"
                  autoComplete="current-password"
                  enterKeyHint="next"
                  required
                  value={currentPassword}
                  onChange={(e) => {
                    setCurrentPassword(e.target.value);
                    if (fieldErrors.current_password) {
                      setFieldErrors((prev) => {
                        const next = { ...prev };
                        delete next.current_password;
                        return next;
                      });
                    }
                  }}
                  aria-invalid={fieldErrors.current_password ? "true" : undefined}
                  aria-describedby={
                    fieldErrors.current_password ? "current-password-error" : undefined
                  }
                />
                {fieldErrors.current_password ? (
                  <p id="current-password-error" className="text-xs text-destructive">
                    {fieldErrors.current_password}
                  </p>
                ) : null}
              </div>

              <div className="flex flex-col gap-1.5">
                <label htmlFor="new-password" className="text-xs font-medium text-foreground">
                  {t("account.security.newPasswordLabel")}
                </label>
                <PasswordInput
                  id="new-password"
                  name="new-password"
                  autoComplete="new-password"
                  enterKeyHint="done"
                  minLength={10}
                  maxLength={256}
                  required
                  value={newPassword}
                  onChange={(e) => {
                    setNewPassword(e.target.value);
                    if (fieldErrors.new_password) {
                      setFieldErrors((prev) => {
                        const next = { ...prev };
                        delete next.new_password;
                        return next;
                      });
                    }
                  }}
                  aria-invalid={fieldErrors.new_password ? "true" : undefined}
                  aria-describedby="new-password-hint"
                />
                <p
                  id="new-password-hint"
                  className={
                    fieldErrors.new_password
                      ? "text-xs text-destructive"
                      : "text-xs text-muted-foreground"
                  }
                >
                  {fieldErrors.new_password ?? t("auth.passwordMinHint")}
                </p>
              </div>
            </CardContent>

            <CardFooter>
              <Button
                type="submit"
                variant="primary"
                size="sm"
                disabled={changePasswordMutation.isPending}
              >
                {changePasswordMutation.isPending
                  ? t("account.security.updating")
                  : t("account.security.updatePassword")}
              </Button>
            </CardFooter>
          </form>
        </Card>

        <Card aria-labelledby="active-sessions-heading">
          <CardHeader
            title={t("account.security.sessionsTitle")}
            titleId="active-sessions-heading"
            description={t("account.security.sessionsDescription")}
          />

          <CardContent>
            {sessionsLoading ? (
              <div className="flex flex-col gap-2">
                <Skeleton className="h-14 w-full" />
                <Skeleton className="h-14 w-full" />
              </div>
            ) : sessions && sessions.length > 0 ? (
              <ul className="flex flex-col divide-y divide-border rounded-md border border-border bg-background">
                {sessions.map((sess) => {
                  const lastSeen = formatRelativeTime(sess.last_seen_at, new Date(), clock24h);
                  const lastSeenExact = formatExactTimestamp(sess.last_seen_at, clock24h);
                  const createdExact = formatExactTimestamp(sess.created_at, clock24h);
                  return (
                    <li
                      key={sess.id}
                      className="flex flex-wrap items-center justify-between gap-3 px-3.5 py-3"
                    >
                      <div className="flex min-w-0 flex-1 basis-64 items-start gap-2.5">
                        <Monitor
                          className="mt-0.5 size-4 shrink-0 text-muted-foreground"
                          aria-hidden="true"
                        />
                        <div className="min-w-0 flex-1">
                          <div className="flex min-w-0 items-center gap-2">
                            <span
                              className="min-w-0 truncate text-[13px] font-medium text-foreground"
                              title={sess.user_agent || undefined}
                            >
                              {sess.user_agent || t("account.security.unknownBrowser")}
                            </span>
                            {sess.current ? (
                              <Badge variant="accent">{t("account.security.currentBadge")}</Badge>
                            ) : null}
                          </div>
                          <div className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-muted-foreground tabular-nums">
                            <span>
                              {t("account.security.ipLabel", {
                                ip: sess.ip || t("account.security.unknownIp"),
                              })}
                            </span>
                            <span>·</span>
                            <span title={lastSeenExact.combined}>
                              {t("account.security.lastActive", { time: lastSeen })}
                            </span>
                            <span>·</span>
                            <span title={createdExact.combined}>
                              {t("account.security.started", { time: createdExact.local })}
                            </span>
                          </div>
                        </div>
                      </div>

                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        disabled={revokeSessionMutation.isPending}
                        onClick={() => revokeSessionMutation.mutate(sess)}
                      >
                        <Trash2 className="size-3.5" aria-hidden="true" />
                        <span>
                          {sess.current ? t("header.signOut") : t("account.security.revoke")}
                        </span>
                      </Button>
                    </li>
                  );
                })}
              </ul>
            ) : (
              <p className="text-xs text-muted-foreground">{t("account.security.noSessions")}</p>
            )}
          </CardContent>
        </Card>
      </div>
    </AccountLayout>
  );
}
