import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, useNavigate } from "@tanstack/react-router";
import {
  AlertCircle,
  AlertTriangle,
  LogIn,
  LogOut,
  MailCheck,
  MailX,
  UserPlus,
} from "lucide-react";
import { type FormEvent, useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { EmptyState } from "@/components/EmptyState";
import { PublicFooter } from "@/components/MadeBy";
import { RoleBadge } from "@/components/RoleBadge";
import { Button, buttonClassName } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { PasswordInput } from "@/features/auth/PasswordInput";
import {
  type AcceptInviteRequest,
  ApiError,
  api,
  handleApiError,
  setCsrfToken,
  unwrap,
  unwrapVoid,
} from "@/lib/api";
import { formatExactTimestamp } from "@/lib/format";
import { useI18n } from "@/lib/i18n";
import { authMeQueryOptions, invitePreviewQueryOptions, metaQueryOptions } from "@/lib/queries";
import { queryKeys } from "@/lib/queryKeys";
import { useSingleProjectSlug } from "@/lib/useSingleProjectSlug";

export interface InviteAcceptPageProps {
  token: string;
}

function getRateLimitMinutes(retryAfterSeconds: number | undefined): number {
  return retryAfterSeconds ? Math.max(1, Math.ceil(retryAfterSeconds / 60)) : 15;
}

function emailsMatch(a: string, b: string): boolean {
  return a.trim().toLowerCase() === b.trim().toLowerCase();
}

export function InviteAcceptPage({ token }: InviteAcceptPageProps) {
  const { t, tp } = useI18n();
  const navigate = useNavigate();
  const queryClient = useQueryClient();

  const { data: meta, isPending: metaPending } = useQuery(metaQueryOptions());
  const isServer = meta?.mode === "server";

  const previewQuery = useQuery({
    ...invitePreviewQueryOptions(token),
    enabled: isServer,
  });

  // Check whether the browser already has an active session (401 is expected when logged out).
  const authQuery = useQuery({
    ...authMeQueryOptions(),
    enabled: isServer,
  });

  const [name, setName] = useState("");
  const [password, setPassword] = useState("");
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [loginRequired, setLoginRequired] = useState(false);

  const nameRef = useRef<HTMLInputElement>(null);
  const passwordRef = useRef<HTMLInputElement>(null);

  const instanceName = meta?.instance_name || "Mailcubby";
  const preview = previewQuery.data;
  const currentUser = authQuery.data?.user;
  // Audit V1: `/` sends a single-project user straight to that inbox, so the
  // links out of this page name the inbox and open it directly.
  const singleProjectSlug = useSingleProjectSlug();

  useEffect(() => {
    document.title = preview?.project
      ? t("auth.invite.pageTitleProject", { project: preview.project.name, instance: instanceName })
      : t("auth.invite.pageTitle", { instance: instanceName });
  }, [preview?.project, instanceName, t]);

  const logoutMutation = useMutation({
    mutationFn: async () => {
      unwrapVoid(await api.POST("/api/v1/auth/logout"));
    },
    onSuccess: async () => {
      setCsrfToken("");
      queryClient.clear();
      setErrorMessage(null);
      setLoginRequired(false);
      await Promise.all([
        queryClient.refetchQueries({ queryKey: queryKeys.meta() }),
        queryClient.refetchQueries({ queryKey: queryKeys.invitePreview(token) }),
        authQuery.refetch(),
      ]);
    },
    onError: (err) => {
      handleApiError(err, t("header.failedToSignOut"));
    },
  });

  const acceptMutation = useMutation({
    mutationFn: async (body: AcceptInviteRequest) =>
      unwrap(
        await api.POST("/api/v1/invites/{token}/accept", {
          params: { path: { token } },
          body,
        }),
      ),
    onSuccess: async (res) => {
      setErrorMessage(null);
      setLoginRequired(false);
      await queryClient.fetchQuery(authMeQueryOptions());
      await queryClient.invalidateQueries({ queryKey: queryKeys.projects() });

      if (res.project) {
        toast.success(t("auth.invite.joinedToast", { project: res.project.name }));
        await navigate({
          to: "/p/$project",
          params: { project: res.project.slug },
          replace: true,
        });
      } else {
        toast.success(t("auth.invite.accountSetupCompleteToast"));
        await navigate({ to: "/", replace: true });
      }
    },
    onError: (err) => {
      if (err instanceof ApiError) {
        if (err.status === 409 && err.code === "login_required") {
          setLoginRequired(true);
          // FR-056: also returned for admin-created accounts without a password,
          // which must finish setup via their account invite before signing in.
          setErrorMessage(t("auth.invite.loginRequiredError"));
          return;
        }
        if (err.status === 410) {
          setErrorMessage(t("auth.invite.expiredError"));
          return;
        }
        if (err.status === 429) {
          setErrorMessage(
            tp("auth.rateLimitedSentence", getRateLimitMinutes(err.retryAfterSeconds)),
          );
          return;
        }
        if (err.details) {
          const first = err.details.password ?? err.details.name ?? Object.values(err.details)[0];
          if (first) {
            setErrorMessage(first);
            return;
          }
        }
        setErrorMessage(err.message);
        return;
      }
      setErrorMessage(t("auth.invite.unableToAccept"));
    },
  });

  const loginReturnTo = `/invite/${encodeURIComponent(token)}`;

  const handleUnauthSubmit = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const isInstanceInvite = !preview?.project;
    const trimmedName = name.trim();

    if (!isInstanceInvite && !trimmedName) {
      setErrorMessage(t("auth.invite.fullNameRequired"));
      nameRef.current?.focus();
      return;
    }
    if (trimmedName.length > 80) {
      setErrorMessage(t("auth.invite.nameMaxLength"));
      nameRef.current?.focus();
      return;
    }
    if (password.length < 10 || password.length > 256) {
      setErrorMessage(t("auth.passwordLengthError"));
      passwordRef.current?.focus();
      return;
    }

    setErrorMessage(null);
    setLoginRequired(false);
    const body: AcceptInviteRequest = {
      password,
      ...(trimmedName ? { name: trimmedName } : {}),
    };
    acceptMutation.mutate(body);
  };

  if (metaPending || (isServer && (previewQuery.isPending || authQuery.isPending))) {
    return (
      <main className="flex min-h-full flex-col items-center justify-center gap-4 px-4 py-10">
        <div className="flex w-full max-w-sm flex-col gap-4 rounded-lg border border-border bg-surface p-6 shadow-xs">
          <Skeleton className="mx-auto size-9 rounded-md" />
          <Skeleton className="mx-auto h-5 w-44" />
          <Skeleton className="h-16 w-full" />
          <Skeleton className="h-9 w-full" />
        </div>
        <PublicFooter />
      </main>
    );
  }

  if (!isServer) {
    return (
      <main className="flex min-h-full flex-col items-center justify-center gap-4 px-4 py-10">
        <div className="w-full max-w-sm rounded-lg border border-border bg-surface shadow-xs">
          <EmptyState
            icon={MailX}
            headingLevel={1}
            title={t("auth.invite.unavailableLocalTitle")}
            description={t("auth.invite.unavailableLocalDescription")}
            action={
              <Link to="/" className={buttonClassName({ variant: "primary" })}>
                {t("auth.invite.goToProjects")}
              </Link>
            }
          />
        </div>
        <PublicFooter />
      </main>
    );
  }

  if (previewQuery.error || !preview) {
    const err = previewQuery.error;
    const isRateLimited = err instanceof ApiError && err.status === 429;
    const errText = isRateLimited
      ? tp("auth.rateLimitedSentence", getRateLimitMinutes(err.retryAfterSeconds))
      : t("auth.invite.unavailableDescription");

    return (
      <main className="flex min-h-full flex-col items-center justify-center gap-4 px-4 py-10">
        <div className="w-full max-w-sm rounded-lg border border-border bg-surface shadow-xs">
          <EmptyState
            icon={isRateLimited ? AlertCircle : MailX}
            headingLevel={1}
            title={
              isRateLimited
                ? t("auth.invite.tooManyRequestsTitle")
                : t("auth.invite.unavailableTitle")
            }
            description={<span role="alert">{errText}</span>}
            action={
              currentUser ? (
                singleProjectSlug ? (
                  <Link
                    to="/p/$project"
                    params={{ project: singleProjectSlug }}
                    className={buttonClassName({ variant: "primary" })}
                  >
                    {t("auth.invite.goToInbox")}
                  </Link>
                ) : (
                  <Link to="/" className={buttonClassName({ variant: "primary" })}>
                    {t("auth.invite.goToProjects")}
                  </Link>
                )
              ) : (
                <Link
                  to="/login"
                  search={{ returnTo: undefined }}
                  className={buttonClassName({ variant: "primary" })}
                >
                  {t("auth.signIn")}
                </Link>
              )
            }
          />
        </div>
        <PublicFooter />
      </main>
    );
  }

  const isInstanceInvite = !preview.project;
  const expiresLocal = formatExactTimestamp(preview.expires_at).local;
  const emailMismatch = Boolean(
    !isInstanceInvite && currentUser && !emailsMatch(currentUser.email, preview.email),
  );

  return (
    <main className="flex min-h-full flex-col items-center justify-center gap-4 px-4 py-10">
      <div className="w-full max-w-sm rounded-lg border border-border bg-surface p-6 shadow-xs">
        <div className="mb-5 flex flex-col items-center gap-2 text-center">
          <span className="flex size-9 items-center justify-center rounded-md bg-sidebar text-sidebar-accent">
            {isInstanceInvite ? (
              <UserPlus className="size-4" aria-hidden="true" />
            ) : (
              <MailCheck className="size-4" aria-hidden="true" />
            )}
          </span>
          <div>
            <h1 className="text-base font-semibold tracking-tight text-foreground">
              {isInstanceInvite
                ? t("auth.invite.setupAccountHeading", { instance: instanceName })
                : t("auth.invite.joinProjectHeading", { project: preview.project?.name ?? "" })}
            </h1>
            <p className="mt-0.5 text-xs text-muted-foreground">
              {preview.invited_by
                ? t("auth.invite.invitedBy", { inviter: preview.invited_by })
                : isInstanceInvite
                  ? t("auth.invite.activateAccountSubtitle")
                  : t("auth.invite.invitedToInstance", { instance: instanceName })}
            </p>
          </div>
        </div>

        <dl className="mb-5 flex flex-col gap-1.5 rounded-md border border-border bg-background/60 p-3 text-xs">
          <div className="flex items-center justify-between gap-2">
            <dt className="text-muted-foreground">{t("auth.emailLabel")}</dt>
            <dd className="truncate font-mono text-foreground">{preview.email}</dd>
          </div>
          {preview.project ? (
            <div className="flex items-center justify-between gap-2">
              <dt className="text-muted-foreground">{t("auth.invite.projectLabel")}</dt>
              <dd className="truncate font-medium text-foreground">{preview.project.name}</dd>
            </div>
          ) : null}
          {preview.role ? (
            <div className="flex items-center justify-between gap-2">
              <dt className="text-muted-foreground">{t("auth.invite.roleLabel")}</dt>
              <dd>
                <RoleBadge role={preview.role} />
              </dd>
            </div>
          ) : null}
          {expiresLocal ? (
            <div className="flex items-center justify-between gap-2">
              <dt className="text-muted-foreground">{t("auth.invite.expiresLabel")}</dt>
              <dd className="text-muted-foreground tabular-nums">{expiresLocal}</dd>
            </div>
          ) : null}
        </dl>

        {currentUser ? (
          isInstanceInvite ? (
            <div className="flex flex-col gap-3">
              <div
                role="alert"
                className="flex items-start gap-2 rounded-md border border-warning/30 bg-warning-subtle px-3 py-2.5 text-xs text-foreground"
              >
                <AlertCircle className="mt-0.5 size-3.5 shrink-0 text-warning" aria-hidden="true" />
                <span>
                  {t("auth.invite.signedInInstancePrefix")}{" "}
                  <strong className="font-medium">{currentUser.email}</strong>
                  {t("auth.invite.signedInInstanceSuffix")}
                </span>
              </div>
              <Button
                type="button"
                variant="primary"
                className="w-full"
                disabled={logoutMutation.isPending}
                onClick={() => logoutMutation.mutate()}
              >
                <LogOut className="size-3.5" aria-hidden="true" />
                <span>
                  {logoutMutation.isPending
                    ? t("header.signingOut")
                    : t("auth.invite.signOutToAccept")}
                </span>
              </Button>
              {singleProjectSlug ? (
                <Link
                  to="/p/$project"
                  params={{ project: singleProjectSlug }}
                  className={buttonClassName({ variant: "outline", className: "w-full" })}
                >
                  {t("pages.backToInbox")}
                </Link>
              ) : (
                <Link
                  to="/"
                  className={buttonClassName({ variant: "outline", className: "w-full" })}
                >
                  {t("pages.backToProjects")}
                </Link>
              )}
            </div>
          ) : (
            <div className="flex flex-col gap-3">
              {emailMismatch ? (
                <div
                  role="alert"
                  className="flex items-start gap-2 rounded-md border border-warning/30 bg-warning-subtle px-3 py-2.5 text-xs text-warning-foreground"
                >
                  <AlertTriangle
                    className="mt-0.5 size-3.5 shrink-0 text-warning"
                    aria-hidden="true"
                  />
                  <div className="min-w-0">
                    <p className="font-medium">{t("auth.invite.differentEmailTitle")}</p>
                    <p className="mt-0.5 break-words">
                      {t("auth.invite.differentEmailPart1")}{" "}
                      <strong className="font-mono font-medium">{preview.email}</strong>
                      {t("auth.invite.differentEmailPart2")}{" "}
                      <strong className="font-mono font-medium">{currentUser.email}</strong>
                      {t("auth.invite.differentEmailPart3")}{" "}
                      <strong className="font-mono font-medium">{currentUser.email}</strong>{" "}
                      {t("auth.invite.differentEmailPart4")}
                    </p>
                  </div>
                </div>
              ) : (
                <div className="rounded-md border border-border bg-background px-3 py-2 text-xs text-muted-foreground">
                  {t("auth.invite.signedInAsPrefix")}{" "}
                  <strong className="font-medium text-foreground">{currentUser.name}</strong> (
                  <span className="font-mono">{currentUser.email}</span>
                  {t("auth.invite.signedInAsSuffix")}
                </div>
              )}

              {errorMessage ? (
                <div
                  role="alert"
                  className="flex items-start gap-2 rounded-md border border-destructive/30 bg-destructive-subtle px-3 py-2 text-xs text-destructive"
                >
                  <AlertCircle className="mt-0.5 size-3.5 shrink-0" aria-hidden="true" />
                  <span>{errorMessage}</span>
                </div>
              ) : null}

              <Button
                type="button"
                variant="primary"
                className="w-full"
                disabled={acceptMutation.isPending}
                onClick={() => acceptMutation.mutate({})}
              >
                {acceptMutation.isPending ? t("auth.invite.joining") : t("auth.invite.accept")}
              </Button>

              <Button
                type="button"
                variant="outline"
                size="sm"
                className="w-full"
                disabled={logoutMutation.isPending}
                onClick={() => logoutMutation.mutate()}
              >
                <LogOut className="size-3.5" aria-hidden="true" />
                <span>{t("auth.invite.signOutDifferentAccount")}</span>
              </Button>
            </div>
          )
        ) : (
          <form
            onSubmit={handleUnauthSubmit}
            method="post"
            className="flex flex-col gap-4"
            noValidate
          >
            <div className="flex flex-col gap-1.5">
              <label htmlFor="invite-name" className="text-xs font-medium text-foreground">
                {isInstanceInvite ? (
                  <>
                    {t("auth.invite.displayNameLabel")}{" "}
                    <span className="font-normal text-muted-foreground">
                      {t("auth.invite.optional")}
                    </span>
                  </>
                ) : (
                  t("auth.invite.fullNameLabel")
                )}
              </label>
              <Input
                ref={nameRef}
                id="invite-name"
                name="name"
                autoComplete="name"
                maxLength={80}
                required={!isInstanceInvite}
                autoFocus={!isInstanceInvite}
                placeholder={
                  isInstanceInvite
                    ? t("auth.invite.displayNamePlaceholder")
                    : t("auth.invite.fullNamePlaceholder")
                }
                value={name}
                onChange={(e) => {
                  setName(e.target.value);
                  if (errorMessage) {
                    setErrorMessage(null);
                  }
                }}
              />
            </div>

            <div className="flex flex-col gap-1.5">
              <label htmlFor="invite-password" className="text-xs font-medium text-foreground">
                {t("auth.passwordLabel")}
              </label>
              <PasswordInput
                ref={passwordRef}
                id="invite-password"
                name="password"
                autoComplete="new-password"
                enterKeyHint="done"
                minLength={10}
                maxLength={256}
                required
                autoFocus={isInstanceInvite}
                value={password}
                onChange={(e) => {
                  setPassword(e.target.value);
                  if (errorMessage) {
                    setErrorMessage(null);
                  }
                }}
                aria-describedby="invite-password-hint"
                aria-invalid={errorMessage ? "true" : undefined}
              />
              <p id="invite-password-hint" className="text-[11px] text-muted-foreground">
                {t("auth.passwordMinHint")}
              </p>
            </div>

            {errorMessage ? (
              <div
                role="alert"
                className="flex flex-col gap-2 rounded-md border border-destructive/30 bg-destructive-subtle px-3 py-2 text-xs text-destructive"
              >
                <div className="flex items-start gap-2">
                  <AlertCircle className="mt-0.5 size-3.5 shrink-0" aria-hidden="true" />
                  <span>{errorMessage}</span>
                </div>
                {loginRequired ? (
                  <Link
                    to="/login"
                    search={{ returnTo: loginReturnTo }}
                    className={buttonClassName({ variant: "primary", size: "xs" })}
                  >
                    <LogIn className="size-3.5" aria-hidden="true" />
                    <span>{t("auth.invite.signInToAccept")}</span>
                  </Link>
                ) : null}
              </div>
            ) : null}

            <Button
              type="submit"
              variant="primary"
              disabled={acceptMutation.isPending}
              className="w-full"
            >
              {acceptMutation.isPending
                ? t("auth.invite.settingUpAccount")
                : isInstanceInvite
                  ? t("auth.invite.setPasswordAndSignIn")
                  : t("auth.invite.createAccountAndJoin")}
            </Button>

            {!isInstanceInvite ? (
              <p className="text-center text-xs text-muted-foreground">
                {t("auth.invite.alreadyHaveAccount")}{" "}
                <Link
                  to="/login"
                  search={{ returnTo: loginReturnTo }}
                  className="font-medium text-accent hover:underline"
                >
                  {t("auth.invite.signInToAccept")}
                </Link>
              </p>
            ) : null}
          </form>
        )}
      </div>
      <PublicFooter />
    </main>
  );
}
