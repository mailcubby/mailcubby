import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { AlertCircle, AlertTriangle, Copy, KeyRound, Plus, Trash2 } from "lucide-react";
import { type FormEvent, useEffect, useId, useState } from "react";
import { toast } from "sonner";
import { EmptyState } from "@/components/EmptyState";
import { Badge } from "@/components/ui/badge";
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
import { AccountLayout } from "@/features/account/AccountLayout";
import {
  type APITokenInfo,
  type APITokenScope,
  ApiError,
  api,
  type CreateAPITokenRequest,
  getApiErrorMessage,
  handleApiError,
  unwrap,
  unwrapVoid,
} from "@/lib/api";
import { copyToClipboard } from "@/lib/clipboard";
import { formatExactTimestamp, formatRelativeTime } from "@/lib/format";
import { useI18n } from "@/lib/i18n";
import { useClock24hPreference } from "@/lib/preferences";
import { apiTokensQueryOptions, metaQueryOptions, projectsQueryOptions } from "@/lib/queries";
import { queryKeys } from "@/lib/queryKeys";

const EXPIRY_PRESETS = [
  { value: "", labelKey: "account.tokens.expiry.never" },
  { value: "7", labelKey: "account.tokens.expiry.7d" },
  { value: "30", labelKey: "account.tokens.expiry.30d" },
  { value: "90", labelKey: "account.tokens.expiry.90d" },
  { value: "365", labelKey: "account.tokens.expiry.1y" },
  { value: "custom", labelKey: "account.tokens.expiry.custom" },
] as const;

export interface ApiTokensPageProps {
  initialProjectSlug?: string | undefined;
}

export function ApiTokensPage({ initialProjectSlug }: ApiTokensPageProps) {
  const { locale, t } = useI18n();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const [clock24h] = useClock24hPreference();

  const { data: meta } = useQuery(metaQueryOptions());
  const isServer = meta?.mode === "server";

  const {
    data: tokens,
    isPending,
    error,
    refetch,
  } = useQuery({
    ...apiTokensQueryOptions(),
    enabled: isServer,
  });
  const { data: projects } = useQuery({
    ...projectsQueryOptions(),
    enabled: isServer,
  });

  const [createOpen, setCreateOpen] = useState(Boolean(initialProjectSlug));
  const [name, setName] = useState("");
  const [scope, setScope] = useState<APITokenScope>("read");
  const [projectSlug, setProjectSlug] = useState(initialProjectSlug ?? "");
  const [expiryPreset, setExpiryPreset] = useState("");
  const [customDays, setCustomDays] = useState("30");
  const [formError, setFormError] = useState<string | null>(null);

  const [createdToken, setCreatedToken] = useState<{
    info: APITokenInfo;
    raw: string;
  } | null>(null);
  const [revokingToken, setRevokingToken] = useState<APITokenInfo | null>(null);

  const nameId = useId();
  const scopeId = useId();
  const projectId = useId();
  const expiryId = useId();
  const customDaysId = useId();

  useEffect(() => {
    const instanceName = meta?.instance_name || "Mailcubby";
    document.title = t("account.tokens.pageTitle", { instance: instanceName });
  }, [meta?.instance_name, t]);

  useEffect(() => {
    if (meta && meta.mode !== "server") {
      void navigate({ to: "/account/preferences", replace: true });
    }
  }, [meta, navigate]);

  useEffect(() => {
    if (initialProjectSlug) {
      setProjectSlug(initialProjectSlug);
      setCreateOpen(true);
    }
  }, [initialProjectSlug]);

  const createMutation = useMutation({
    mutationFn: async (body: CreateAPITokenRequest) =>
      unwrap(
        await api.POST("/api/v1/tokens", {
          body,
        }),
      ),
    onSuccess: async (res) => {
      setCreateOpen(false);
      setName("");
      setScope("read");
      setProjectSlug("");
      setExpiryPreset("");
      setFormError(null);
      setCreatedToken({ info: res.token_info, raw: res.token });
      await queryClient.invalidateQueries({ queryKey: queryKeys.apiTokens() });
      toast.success(t("account.tokens.createdToast", { name: res.token_info.name }));
    },
    onError: (err) => {
      if (err instanceof ApiError && err.details) {
        const first = Object.values(err.details)[0];
        if (first) {
          setFormError(first);
          return;
        }
      }
      setFormError(getApiErrorMessage(err, t("account.tokens.createFailed")));
    },
  });

  const revokeMutation = useMutation({
    mutationFn: async (tok: APITokenInfo) => {
      unwrapVoid(
        await api.DELETE("/api/v1/tokens/{id}", {
          params: { path: { id: tok.id } },
        }),
      );
      return tok;
    },
    onSuccess: async (revoked) => {
      setRevokingToken(null);
      await queryClient.invalidateQueries({ queryKey: queryKeys.apiTokens() });
      toast.success(t("account.tokens.revokedToast", { name: revoked.name }));
    },
    onError: (err) => {
      handleApiError(err, t("account.tokens.revokeFailed"));
    },
  });

  const handleCreateSubmit = (e: FormEvent) => {
    e.preventDefault();
    const trimmedName = name.trim();
    if (!trimmedName) {
      setFormError(t("account.tokens.nameRequired"));
      return;
    }

    let expiresInDays: number | undefined;
    if (expiryPreset === "custom") {
      const parsed = Number.parseInt(customDays.trim(), 10);
      if (!Number.isFinite(parsed) || parsed < 1 || parsed > 3650) {
        setFormError(t("account.tokens.customExpiryRange"));
        return;
      }
      expiresInDays = parsed;
    } else if (expiryPreset !== "") {
      expiresInDays = Number.parseInt(expiryPreset, 10);
    }

    setFormError(null);
    createMutation.mutate({
      name: trimmedName,
      scope,
      ...(projectSlug ? { project: projectSlug } : {}),
      ...(expiresInDays !== undefined ? { expires_in_days: expiresInDays } : {}),
    });
  };

  const nowMs = Date.now();

  return (
    <AccountLayout
      section="tokens"
      title={t("account.tokens.title")}
      description={t("account.tokens.description")}
    >
      <div className="flex flex-col gap-4">
        <Card aria-labelledby="api-tokens-heading">
          <CardHeader
            title={t("account.tokens.cardTitle")}
            titleId="api-tokens-heading"
            description={t("account.tokens.cardDescription")}
            actions={
              <Button
                // One primary per screen: the empty state's "Create first token" is primary.
                variant={tokens && tokens.length === 0 ? "outline" : "primary"}
                size="sm"
                onClick={() => {
                  setFormError(null);
                  setCreateOpen(true);
                }}
              >
                <Plus className="size-3.5" aria-hidden="true" />
                <span>{t("account.tokens.newToken")}</span>
              </Button>
            }
          />

          {error ? (
            <div role="alert" className="border-t border-border">
              <EmptyState
                icon={AlertCircle}
                headingLevel={3}
                title={t("account.tokens.loadErrorTitle")}
                description={getApiErrorMessage(error)}
                action={
                  <Button variant="outline" size="sm" onClick={() => void refetch()}>
                    {t("common.retry")}
                  </Button>
                }
              />
            </div>
          ) : isPending ? (
            <div className="flex flex-col gap-2 border-t border-border p-5">
              <Skeleton className="h-9 w-full" />
              <Skeleton className="h-9 w-full" />
            </div>
          ) : !tokens || tokens.length === 0 ? (
            <EmptyState
              icon={KeyRound}
              headingLevel={3}
              title={t("account.tokens.emptyTitle")}
              description={
                <>
                  {t("account.tokens.emptyDescriptionPrefix")}{" "}
                  <code className="font-mono text-foreground">
                    Authorization: Bearer mailcubby_…
                  </code>
                  .
                </>
              }
              action={
                <Button
                  variant="primary"
                  size="sm"
                  onClick={() => {
                    setFormError(null);
                    setCreateOpen(true);
                  }}
                >
                  <Plus className="size-3.5" aria-hidden="true" />
                  <span>{t("account.tokens.createFirstToken")}</span>
                </Button>
              }
              className="border-t border-border"
            />
          ) : (
            <div className="overflow-x-auto">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>{t("account.tokens.table.name")}</TableHead>
                    <TableHead>{t("account.tokens.table.prefix")}</TableHead>
                    <TableHead>{t("account.tokens.table.scope")}</TableHead>
                    <TableHead>{t("account.tokens.table.project")}</TableHead>
                    <TableHead>{t("account.tokens.table.lastUsed")}</TableHead>
                    <TableHead>{t("account.tokens.table.expires")}</TableHead>
                    <TableHead className="text-right">
                      {t("account.tokens.table.actions")}
                    </TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {tokens.map((tok) => {
                    const isExpired =
                      tok.expires_at !== null && new Date(tok.expires_at).getTime() <= nowMs;
                    return (
                      <TableRow key={tok.id}>
                        <TableCell className="align-middle">
                          <div className="font-medium text-foreground">{tok.name}</div>
                          <div
                            className="text-[11px] text-muted-foreground"
                            title={formatExactTimestamp(tok.created_at, clock24h).combined}
                          >
                            {t("account.tokens.createdAt", {
                              time: formatRelativeTime(tok.created_at, new Date(), clock24h),
                            })}
                          </div>
                        </TableCell>
                        <TableCell className="align-middle font-mono text-foreground">
                          mailcubby_{tok.prefix}…
                        </TableCell>
                        <TableCell className="align-middle">
                          <Badge variant={tok.scope === "write" ? "accent" : "outline"}>
                            {tok.scope === "write"
                              ? t("account.tokens.scopeWrite")
                              : t("account.tokens.scopeRead")}
                          </Badge>
                        </TableCell>
                        <TableCell className="align-middle">
                          {tok.project ? (
                            <code className="rounded-xs border border-border bg-background px-1.5 py-0.5 font-mono text-[11px] text-foreground">
                              {tok.project}
                            </code>
                          ) : (
                            <span className="text-muted-foreground">
                              {t("account.tokens.allProjects")}
                            </span>
                          )}
                        </TableCell>
                        <TableCell
                          className="align-middle tabular-nums text-muted-foreground"
                          title={
                            tok.last_used_at
                              ? formatExactTimestamp(tok.last_used_at, clock24h).combined
                              : undefined
                          }
                        >
                          {tok.last_used_at
                            ? formatRelativeTime(tok.last_used_at, new Date(), clock24h)
                            : t("account.tokens.never")}
                        </TableCell>
                        <TableCell className="align-middle tabular-nums">
                          {tok.expires_at ? (
                            isExpired ? (
                              <Badge variant="neutral" dot>
                                {t("account.tokens.expiredBadge")}
                              </Badge>
                            ) : (
                              <span
                                className="text-muted-foreground"
                                title={formatExactTimestamp(tok.expires_at, clock24h).combined}
                              >
                                {new Intl.DateTimeFormat(locale === "en" ? undefined : locale, {
                                  dateStyle: "medium",
                                }).format(new Date(tok.expires_at))}
                              </span>
                            )
                          ) : (
                            <span className="text-muted-foreground">
                              {t("account.tokens.never")}
                            </span>
                          )}
                        </TableCell>
                        <TableCell className="align-middle text-right">
                          <Button
                            type="button"
                            variant="ghost"
                            size="xs"
                            aria-label={t("account.tokens.revokeAria", { name: tok.name })}
                            onClick={() => setRevokingToken(tok)}
                            className="text-destructive hover:bg-destructive/10 hover:text-destructive"
                          >
                            <Trash2 className="size-3" aria-hidden="true" />
                            <span>{t("account.tokens.revoke")}</span>
                          </Button>
                        </TableCell>
                      </TableRow>
                    );
                  })}
                </TableBody>
              </Table>
            </div>
          )}
        </Card>
      </div>

      <Dialog
        open={createOpen}
        onOpenChange={setCreateOpen}
        title={t("account.tokens.newToken")}
        description={t("account.tokens.createDialogDescription")}
      >
        <form onSubmit={handleCreateSubmit} className="flex flex-col gap-4" noValidate>
          <div className="flex flex-col gap-1.5">
            <label htmlFor={nameId} className="text-xs font-medium text-foreground">
              {t("account.tokens.form.nameLabel")}
            </label>
            <Input
              id={nameId}
              autoFocus
              required
              maxLength={80}
              placeholder={t("account.tokens.form.namePlaceholder")}
              value={name}
              onChange={(e) => {
                setName(e.target.value);
                if (formError) setFormError(null);
              }}
            />
          </div>

          <div className="flex flex-col gap-1.5">
            <label htmlFor={scopeId} className="text-xs font-medium text-foreground">
              {t("account.tokens.form.scopeLabel")}
            </label>
            <NativeSelect
              id={scopeId}
              value={scope}
              onChange={(e) => setScope(e.target.value as APITokenScope)}
            >
              <option value="read">{t("account.tokens.form.scopeReadOption")}</option>
              <option value="write">{t("account.tokens.form.scopeWriteOption")}</option>
            </NativeSelect>
          </div>

          <div className="flex flex-col gap-1.5">
            <label htmlFor={projectId} className="text-xs font-medium text-foreground">
              {t("account.tokens.form.projectLabel")}
            </label>
            <NativeSelect
              id={projectId}
              value={projectSlug}
              onChange={(e) => setProjectSlug(e.target.value)}
            >
              <option value="">{t("account.tokens.form.allAccessibleProjects")}</option>
              {projects?.map((proj) => (
                <option key={proj.id} value={proj.slug}>
                  {proj.name} ({proj.slug})
                </option>
              ))}
            </NativeSelect>
          </div>

          <div className="flex flex-col gap-1.5">
            <label htmlFor={expiryId} className="text-xs font-medium text-foreground">
              {t("account.tokens.form.expirationLabel")}
            </label>
            <NativeSelect
              id={expiryId}
              value={expiryPreset}
              onChange={(e) => setExpiryPreset(e.target.value)}
            >
              {EXPIRY_PRESETS.map((opt) => (
                <option key={opt.value} value={opt.value}>
                  {t(opt.labelKey)}
                </option>
              ))}
            </NativeSelect>
          </div>

          {expiryPreset === "custom" ? (
            <div className="flex flex-col gap-1.5">
              <label htmlFor={customDaysId} className="text-xs font-medium text-foreground">
                {t("account.tokens.form.customDaysLabel")}
              </label>
              <Input
                id={customDaysId}
                type="number"
                min={1}
                max={3650}
                value={customDays}
                onChange={(e) => setCustomDays(e.target.value)}
              />
            </div>
          ) : null}

          {formError ? <p className="text-xs text-destructive">{formError}</p> : null}

          <div className="flex justify-end gap-2 pt-1">
            <Button type="button" variant="outline" size="sm" onClick={() => setCreateOpen(false)}>
              {t("common.cancel")}
            </Button>
            <Button type="submit" variant="primary" size="sm" disabled={createMutation.isPending}>
              {createMutation.isPending
                ? t("account.tokens.form.creating")
                : t("account.tokens.form.submit")}
            </Button>
          </div>
        </form>
      </Dialog>

      <Dialog
        open={createdToken !== null}
        onOpenChange={(open) => {
          if (!open) setCreatedToken(null);
        }}
        title={t("account.tokens.createdDialogTitle")}
        description={t("account.tokens.createdDialogDescription")}
        closeOnBackdropClick={false}
      >
        {createdToken ? (
          <div className="flex flex-col gap-4 text-xs">
            <div className="flex items-start gap-2 rounded-md border border-warning/30 bg-warning-subtle px-3 py-2 text-warning-foreground">
              <AlertTriangle className="mt-0.5 size-3.5 shrink-0" aria-hidden="true" />
              <span>{t("account.tokens.createdDialogWarning")}</span>
            </div>

            <div className="flex items-center justify-between gap-2 rounded-md border border-border bg-background px-3 py-2.5 font-mono text-foreground">
              <span className="break-all" data-testid="created-api-token">
                {createdToken.raw}
              </span>
              <Button
                type="button"
                variant="outline"
                size="xs"
                onClick={() =>
                  void copyToClipboard(createdToken.raw, t("account.tokens.clipboardLabel"))
                }
              >
                <Copy className="size-3" aria-hidden="true" />
                <span>{t("account.tokens.copy")}</span>
              </Button>
            </div>

            <div className="flex justify-end">
              <Button type="button" size="sm" onClick={() => setCreatedToken(null)}>
                {t("account.tokens.done")}
              </Button>
            </div>
          </div>
        ) : null}
      </Dialog>

      <ConfirmDialog
        open={revokingToken !== null}
        onOpenChange={(open) => {
          if (!open) setRevokingToken(null);
        }}
        title={
          revokingToken
            ? t("account.tokens.revokeDialogTitle", { name: revokingToken.name })
            : t("account.tokens.revokeDialogTitleFallback")
        }
        description={t("account.tokens.revokeDialogDescription")}
        confirmLabel={t("account.tokens.revokeConfirm")}
        destructive
        pending={revokeMutation.isPending}
        onConfirm={() => {
          if (revokingToken) revokeMutation.mutate(revokingToken);
        }}
      />
    </AccountLayout>
  );
}
