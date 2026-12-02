import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Copy, Eye, EyeOff, KeyRound, Pencil, Plus, Power, RefreshCw, Trash2 } from "lucide-react";
import { type FormEvent, useEffect, useId, useMemo, useRef, useState } from "react";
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
import { IntegrationSnippetsPanel } from "@/features/settings/IntegrationSnippetsPanel";
import { ProjectSettingsLayout } from "@/features/settings/ProjectSettingsLayout";
import {
  ApiError,
  api,
  getApiErrorMessage,
  handleApiError,
  type ProjectDetail,
  type SMTPCredential,
  unwrap,
  unwrapVoid,
} from "@/lib/api";
import { copyToClipboard } from "@/lib/clipboard";
import { formatExactTimestamp, formatRelativeTime } from "@/lib/format";
import { type TranslationKey, useI18n } from "@/lib/i18n";
import { useClock24hPreference } from "@/lib/preferences";
import { metaQueryOptions, projectSMTPCredentialsQueryOptions } from "@/lib/queries";
import { queryKeys } from "@/lib/queryKeys";
import { cn } from "@/lib/utils";

const REVEAL_TTL_MS = 30_000;

function formatTLSLabel(
  tlsMode: "starttls" | "tls" | "none",
  t: (key: TranslationKey) => string,
): string {
  if (tlsMode === "starttls") return "STARTTLS";
  if (tlsMode === "tls") return t("settings.smtp.tlsImplicit");
  return t("settings.smtp.tlsNone");
}

const LAST_FIELD_SPAN: Record<number, string> = { 2: "sm:col-span-2", 3: "sm:col-span-3" };

interface ConnectionField {
  label: string;
  /** Undefined while loading. */
  value: string | undefined;
  copyValue?: string | undefined;
}

/** ConnectionFields is the grid of copyable SMTP connection values in the connection card. */
function ConnectionFields({ items, columns }: { items: ConnectionField[]; columns: 2 | 3 }) {
  const { t } = useI18n();
  return (
    <dl
      className={cn(
        "grid grid-cols-1 gap-px border-t border-border bg-border",
        columns === 3 ? "sm:grid-cols-3" : "sm:grid-cols-2",
      )}
    >
      {items.map((item, index) => (
        <div
          key={item.label}
          className={cn(
            "flex min-w-0 flex-col gap-0.5 bg-surface px-5 py-3",
            // The last field fills the rest of its row, so no empty grid cell shows.
            index === items.length - 1 &&
              LAST_FIELD_SPAN[columns - (items.length % columns || columns) + 1],
          )}
        >
          <dt className="text-xs text-muted-foreground">{item.label}</dt>
          <dd className="flex min-w-0 items-center justify-between gap-2 font-mono text-[13px] font-medium text-foreground">
            <span className="truncate" title={item.value}>
              {item.value ?? "…"}
            </span>
            {item.value !== undefined ? (
              <Button
                type="button"
                variant="ghost"
                size="icon"
                aria-label={t("settings.smtp.copyField", { label: item.label })}
                title={t("settings.smtp.copyField", { label: item.label.toLowerCase() })}
                onClick={() =>
                  void copyToClipboard(item.copyValue ?? item.value ?? "", item.label.toLowerCase())
                }
                className="size-7 shrink-0"
              >
                <Copy className="size-3.5" aria-hidden="true" />
              </Button>
            ) : null}
          </dd>
        </div>
      ))}
    </dl>
  );
}

function ServerSmtpSettings({ project }: { project: ProjectDetail }) {
  const { t } = useI18n();
  const queryClient = useQueryClient();
  const [clock24h] = useClock24hPreference();
  const isOwner = project.role === "owner";

  const { data, isPending, error, refetch } = useQuery(
    projectSMTPCredentialsQueryOptions(project.slug),
  );

  const [selectedCredId, setSelectedCredId] = useState<number | null>(null);
  const [revealedPasswords, setRevealedPasswords] = useState<Record<number, string>>({});
  const [revealingId, setRevealingId] = useState<number | null>(null);
  const [copyingId, setCopyingId] = useState<number | null>(null);
  const timersRef = useRef<Map<number, ReturnType<typeof setTimeout>>>(new Map());

  const [createOpen, setCreateOpen] = useState(false);
  const [createLabel, setCreateLabel] = useState("");
  const [createError, setCreateError] = useState<string | null>(null);
  const [createdSecret, setCreatedSecret] = useState<{
    title: string;
    credential: SMTPCredential;
    password: string;
  } | null>(null);

  const [editingCred, setEditingCred] = useState<SMTPCredential | null>(null);
  const [editLabel, setEditLabel] = useState("");
  const [editError, setEditError] = useState<string | null>(null);

  const [rotatingCred, setRotatingCred] = useState<SMTPCredential | null>(null);
  const [deletingCred, setDeletingCred] = useState<SMTPCredential | null>(null);

  const createLabelId = useId();
  const editLabelId = useId();
  const snippetCredSelectId = useId();

  useEffect(() => {
    const timers = timersRef.current;
    return () => {
      for (const timer of timers.values()) {
        clearTimeout(timer);
      }
      timers.clear();
    };
  }, []);

  const items = data?.items ?? [];

  useEffect(() => {
    if (items.length === 0) {
      setSelectedCredId(null);
      return;
    }
    if (selectedCredId === null || !items.some((c) => c.id === selectedCredId)) {
      const firstActive = items.find((c) => !c.disabled) ?? items[0];
      setSelectedCredId(firstActive ? firstActive.id : null);
    }
  }, [items, selectedCredId]);

  const clearRevealed = (id: number) => {
    const existing = timersRef.current.get(id);
    if (existing) {
      clearTimeout(existing);
      timersRef.current.delete(id);
    }
    setRevealedPasswords((prev) => {
      if (!(id in prev)) {
        return prev;
      }
      const next = { ...prev };
      delete next[id];
      return next;
    });
  };

  const rememberRevealed = (id: number, password: string) => {
    const existing = timersRef.current.get(id);
    if (existing) {
      clearTimeout(existing);
    }
    setRevealedPasswords((prev) => ({ ...prev, [id]: password }));
    const timer = setTimeout(() => {
      timersRef.current.delete(id);
      setRevealedPasswords((prev) => {
        if (!(id in prev)) {
          return prev;
        }
        const next = { ...prev };
        delete next[id];
        return next;
      });
    }, REVEAL_TTL_MS);
    timersRef.current.set(id, timer);
  };

  const revealPasswordRequest = async (id: number): Promise<string> => {
    const res = unwrap(
      await api.POST("/api/v1/projects/{project}/smtp-credentials/{id}/reveal", {
        params: { path: { project: project.slug, id } },
      }),
    );
    return res.password;
  };

  const handleToggleReveal = async (cred: SMTPCredential) => {
    if (cred.id in revealedPasswords) {
      clearRevealed(cred.id);
      return;
    }
    setRevealingId(cred.id);
    try {
      const password = await revealPasswordRequest(cred.id);
      rememberRevealed(cred.id, password);
    } catch (err) {
      if (err instanceof ApiError && err.status === 403) {
        toast.error(t("settings.smtp.revealOwnerOnlyError"));
      } else {
        handleApiError(err, t("settings.smtp.revealError"));
      }
    } finally {
      setRevealingId(null);
    }
  };

  const handleCopyPassword = async (cred: SMTPCredential) => {
    const cached = revealedPasswords[cred.id];
    if (cached) {
      await copyToClipboard(cached, t("settings.smtp.copyPasswordLabel"));
      return;
    }
    setCopyingId(cred.id);
    try {
      const password = await revealPasswordRequest(cred.id);
      await copyToClipboard(password, t("settings.smtp.copyPasswordLabel"));
    } catch (err) {
      if (err instanceof ApiError && err.status === 403) {
        toast.error(t("settings.smtp.revealOwnerOnlyError"));
      } else {
        handleApiError(err, t("settings.smtp.copyPasswordError"));
      }
    } finally {
      setCopyingId(null);
    }
  };

  const createMutation = useMutation({
    mutationFn: async (label: string) =>
      unwrap(
        await api.POST("/api/v1/projects/{project}/smtp-credentials", {
          params: { path: { project: project.slug } },
          body: { label },
        }),
      ),
    onSuccess: async (created) => {
      setCreateOpen(false);
      setCreateLabel("");
      setCreateError(null);
      setSelectedCredId(created.credential.id);
      rememberRevealed(created.credential.id, created.password);
      setCreatedSecret({
        title: t("settings.smtp.createdDialogTitle"),
        credential: created.credential,
        password: created.password,
      });
      await queryClient.invalidateQueries({
        queryKey: queryKeys.smtpCredentials(project.slug),
      });
      toast.success(t("settings.smtp.createdToast", { label: created.credential.label }));
    },
    onError: (err) => {
      if (err instanceof ApiError && err.details?.label) {
        setCreateError(err.details.label);
        return;
      }
      setCreateError(getApiErrorMessage(err, t("settings.smtp.createError")));
    },
  });

  const updateMutation = useMutation({
    mutationFn: async (vars: { id: number; label?: string; disabled?: boolean }) =>
      unwrap(
        await api.PATCH("/api/v1/projects/{project}/smtp-credentials/{id}", {
          params: { path: { project: project.slug, id: vars.id } },
          body: {
            ...(vars.label !== undefined ? { label: vars.label } : {}),
            ...(vars.disabled !== undefined ? { disabled: vars.disabled } : {}),
          },
        }),
      ),
    onSuccess: async (updated, vars) => {
      if (vars.label !== undefined) {
        setEditingCred(null);
        setEditError(null);
        toast.success(t("settings.smtp.renamedToast", { label: updated.label }));
      } else if (vars.disabled !== undefined) {
        toast.success(
          updated.disabled
            ? t("settings.smtp.disabledToast", { label: updated.label })
            : t("settings.smtp.enabledToast", { label: updated.label }),
        );
      }
      await queryClient.invalidateQueries({
        queryKey: queryKeys.smtpCredentials(project.slug),
      });
    },
    onError: (err, vars) => {
      if (vars.label !== undefined) {
        setEditError(getApiErrorMessage(err, t("settings.smtp.renameError")));
        return;
      }
      handleApiError(err, t("settings.smtp.updateError"));
    },
  });

  const rotateMutation = useMutation({
    mutationFn: async (cred: SMTPCredential) =>
      unwrap(
        await api.POST("/api/v1/projects/{project}/smtp-credentials/{id}/rotate", {
          params: { path: { project: project.slug, id: cred.id } },
        }),
      ),
    onSuccess: async (rotated) => {
      setRotatingCred(null);
      rememberRevealed(rotated.credential.id, rotated.password);
      setCreatedSecret({
        title: t("settings.smtp.rotatedDialogTitle"),
        credential: rotated.credential,
        password: rotated.password,
      });
      await queryClient.invalidateQueries({
        queryKey: queryKeys.smtpCredentials(project.slug),
      });
      toast.success(t("settings.smtp.rotatedToast", { label: rotated.credential.label }));
    },
    onError: (err) => {
      handleApiError(err, t("settings.smtp.rotateError"));
    },
  });

  const deleteMutation = useMutation({
    mutationFn: async (cred: SMTPCredential) => {
      unwrapVoid(
        await api.DELETE("/api/v1/projects/{project}/smtp-credentials/{id}", {
          params: { path: { project: project.slug, id: cred.id } },
        }),
      );
      return cred;
    },
    onSuccess: async (deleted) => {
      clearRevealed(deleted.id);
      setDeletingCred(null);
      await queryClient.invalidateQueries({
        queryKey: queryKeys.smtpCredentials(project.slug),
      });
      toast.success(t("settings.smtp.deletedToast", { label: deleted.label }));
    },
    onError: (err) => {
      handleApiError(err, t("settings.smtp.deleteError"));
    },
  });

  const handleCreateSubmit = (e: FormEvent) => {
    e.preventDefault();
    const trimmed = createLabel.trim();
    if (!trimmed) {
      setCreateError(t("settings.smtp.labelRequired"));
      return;
    }
    setCreateError(null);
    createMutation.mutate(trimmed);
  };

  const handleEditSubmit = (e: FormEvent) => {
    e.preventDefault();
    if (!editingCred) return;
    const trimmed = editLabel.trim();
    if (!trimmed) {
      setEditError(t("settings.smtp.labelRequired"));
      return;
    }
    setEditError(null);
    updateMutation.mutate({ id: editingCred.id, label: trimmed });
  };

  const selectedCred = useMemo(
    () => items.find((c) => c.id === selectedCredId) ?? items[0] ?? null,
    [items, selectedCredId],
  );

  const connection = data?.connection;
  const revealedSelectedPassword = selectedCred ? revealedPasswords[selectedCred.id] : undefined;

  if (error) {
    return (
      <Card role="alert">
        <CardHeader
          title={t("settings.smtp.loadErrorTitle")}
          description={getApiErrorMessage(error)}
          actions={
            <Button variant="outline" size="sm" onClick={() => void refetch()}>
              {t("common.retry")}
            </Button>
          }
        />
      </Card>
    );
  }

  const openCreate = (label: string) => {
    setCreateLabel(label);
    setCreateError(null);
    setCreateOpen(true);
  };

  return (
    <>
      <Card aria-labelledby="smtp-connection-heading">
        <CardHeader
          titleId="smtp-connection-heading"
          title={t("settings.smtp.connectionTitle")}
          description={t("settings.smtp.connectionDescription")}
        />
        <ConnectionFields
          columns={3}
          items={[
            { label: t("settings.smtp.fieldHost"), value: connection?.host },
            {
              label: t("settings.smtp.fieldPort"),
              value: connection ? String(connection.port) : undefined,
            },
            {
              label: t("settings.smtp.fieldTlsMode"),
              value: connection ? formatTLSLabel(connection.tls_mode, t) : undefined,
              copyValue: connection?.tls_mode,
            },
          ]}
        />
      </Card>

      <Card aria-labelledby="smtp-credentials-heading">
        <CardHeader
          titleId="smtp-credentials-heading"
          title={t("settings.smtp.credentialsTitle")}
          description={t("settings.smtp.credentialsDescription")}
          actions={
            isOwner ? (
              // One primary per screen: the empty state's "Create first credential" is primary.
              <Button
                variant={!isPending && items.length === 0 ? "outline" : "primary"}
                size="sm"
                disabled={items.length >= 20}
                onClick={() => openCreate("")}
              >
                <Plus className="size-3.5" aria-hidden="true" />
                <span>{t("settings.smtp.newCredential")}</span>
              </Button>
            ) : null
          }
        />

        {isPending ? (
          <div className="flex flex-col gap-2 border-t border-border p-5">
            <Skeleton className="h-9 w-full" />
            <Skeleton className="h-9 w-full" />
          </div>
        ) : items.length === 0 ? (
          <EmptyState
            icon={KeyRound}
            headingLevel={3}
            title={t("settings.smtp.emptyTitle")}
            description={
              isOwner
                ? t("settings.smtp.emptyDescriptionOwner")
                : t("settings.smtp.emptyDescriptionMember")
            }
            action={
              isOwner ? (
                <Button variant="primary" size="sm" onClick={() => openCreate("staging")}>
                  <Plus className="size-3.5" aria-hidden="true" />
                  <span>{t("settings.smtp.createFirstCredential")}</span>
                </Button>
              ) : undefined
            }
            className="border-t border-border"
          />
        ) : (
          <div className="overflow-x-auto">
            <Table className="min-w-[600px] table-fixed">
              <colgroup>
                <col className="w-[20%]" />
                <col />
                <col className="w-[136px]" />
                <col className="w-[116px]" />
                {isOwner ? <col className="w-[152px]" /> : null}
              </colgroup>
              <TableHeader>
                <TableRow>
                  <TableHead>{t("settings.smtp.colLabel")}</TableHead>
                  <TableHead>{t("settings.smtp.colUsername")}</TableHead>
                  <TableHead>{t("settings.smtp.colPassword")}</TableHead>
                  <TableHead>{t("settings.smtp.colStatus")}</TableHead>
                  {isOwner ? (
                    <TableHead className="text-right">
                      <span className="sr-only">{t("settings.common.actions")}</span>
                    </TableHead>
                  ) : null}
                </TableRow>
              </TableHeader>
              <TableBody>
                {items.map((cred) => {
                  const revealed = revealedPasswords[cred.id];
                  const isRevealing = revealingId === cred.id;
                  const isCopying = copyingId === cred.id;
                  return (
                    <TableRow key={cred.id}>
                      <TableCell>
                        <div className="truncate font-medium text-foreground" title={cred.label}>
                          {cred.label}
                        </div>
                        <div
                          className="truncate text-xs text-muted-foreground"
                          title={formatExactTimestamp(cred.created_at, clock24h).combined}
                        >
                          {t("settings.smtp.createdRelative", {
                            time: formatRelativeTime(cred.created_at, new Date(), clock24h),
                          })}
                        </div>
                      </TableCell>

                      <TableCell>
                        <div className="flex min-w-0 items-center gap-0.5 font-mono text-xs text-foreground">
                          <span className="min-w-0 truncate" title={cred.username}>
                            {cred.username}
                          </span>
                          <Button
                            type="button"
                            variant="ghost"
                            size="icon"
                            aria-label={t("settings.smtp.copyUsernameAria", { label: cred.label })}
                            title={t("settings.smtp.copyUsernameTitle")}
                            onClick={() =>
                              void copyToClipboard(
                                cred.username,
                                t("settings.smtp.copyUsernameLabel"),
                              )
                            }
                            className="size-6 shrink-0"
                          >
                            <Copy className="size-3" aria-hidden="true" />
                          </Button>
                        </div>
                      </TableCell>

                      <TableCell>
                        <div className="flex min-w-0 items-center gap-0.5 font-mono text-xs">
                          <span
                            className="min-w-0 truncate text-foreground"
                            title={
                              revealed
                                ? t("settings.smtp.passwordAutoHideTitle")
                                : t("settings.smtp.passwordHiddenTitle")
                            }
                          >
                            {revealed ?? "••••••••"}
                          </span>
                          <Button
                            type="button"
                            variant="ghost"
                            size="icon"
                            aria-label={
                              revealed
                                ? t("settings.smtp.hidePasswordAria", { label: cred.label })
                                : t("settings.smtp.revealPasswordAria", { label: cred.label })
                            }
                            title={
                              revealed
                                ? t("settings.smtp.hidePasswordTitle")
                                : t("settings.smtp.revealPasswordTitle")
                            }
                            disabled={isRevealing}
                            onClick={() => void handleToggleReveal(cred)}
                            className="size-6 shrink-0"
                          >
                            {revealed ? (
                              <EyeOff className="size-3" aria-hidden="true" />
                            ) : (
                              <Eye className="size-3" aria-hidden="true" />
                            )}
                          </Button>
                          <Button
                            type="button"
                            variant="ghost"
                            size="icon"
                            aria-label={t("settings.smtp.copyPasswordAria", { label: cred.label })}
                            title={t("settings.smtp.copyPasswordTitle")}
                            disabled={isCopying}
                            onClick={() => void handleCopyPassword(cred)}
                            className="size-6 shrink-0"
                          >
                            <Copy className="size-3" aria-hidden="true" />
                          </Button>
                        </div>
                      </TableCell>

                      <TableCell>
                        <Badge variant={cred.disabled ? "neutral" : "success"} dot>
                          {cred.disabled
                            ? t("settings.common.disabled")
                            : t("settings.common.active")}
                        </Badge>
                        <div
                          className="mt-1 truncate text-xs text-muted-foreground tabular-nums"
                          title={
                            cred.last_used_at
                              ? formatExactTimestamp(cred.last_used_at, clock24h).combined
                              : undefined
                          }
                        >
                          {cred.last_used_at
                            ? t("settings.smtp.usedRelative", {
                                time: formatRelativeTime(cred.last_used_at, new Date(), clock24h),
                              })
                            : t("settings.smtp.neverUsed")}
                        </div>
                      </TableCell>

                      {isOwner ? (
                        <TableCell className="text-right">
                          <div className="inline-flex items-center justify-end gap-0.5">
                            <Button
                              type="button"
                              variant="ghost"
                              size="icon"
                              aria-label={t("settings.smtp.renameAria", { label: cred.label })}
                              title={t("settings.smtp.renameTitle")}
                              onClick={() => {
                                setEditingCred(cred);
                                setEditLabel(cred.label);
                                setEditError(null);
                              }}
                              className="size-7"
                            >
                              <Pencil className="size-3.5" aria-hidden="true" />
                            </Button>
                            <Button
                              type="button"
                              variant="ghost"
                              size="icon"
                              aria-label={t("settings.smtp.rotateAria", { label: cred.label })}
                              title={t("settings.smtp.rotateTitle")}
                              onClick={() => setRotatingCred(cred)}
                              className="size-7"
                            >
                              <RefreshCw className="size-3.5" aria-hidden="true" />
                            </Button>
                            <Button
                              type="button"
                              variant="ghost"
                              size="icon"
                              aria-label={
                                cred.disabled
                                  ? t("settings.smtp.enableAria", { label: cred.label })
                                  : t("settings.smtp.disableAria", { label: cred.label })
                              }
                              title={
                                cred.disabled
                                  ? t("settings.smtp.enableTitle")
                                  : t("settings.smtp.disableTitle")
                              }
                              disabled={updateMutation.isPending}
                              onClick={() =>
                                updateMutation.mutate({ id: cred.id, disabled: !cred.disabled })
                              }
                              className="size-7"
                            >
                              <Power className="size-3.5" aria-hidden="true" />
                            </Button>
                            <Button
                              type="button"
                              variant="ghost"
                              size="icon"
                              aria-label={t("settings.smtp.deleteAria", { label: cred.label })}
                              title={t("settings.smtp.deleteTitle")}
                              onClick={() => setDeletingCred(cred)}
                              className="size-7 text-destructive hover:bg-destructive-subtle hover:text-destructive"
                            >
                              <Trash2 className="size-3.5" aria-hidden="true" />
                            </Button>
                          </div>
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

      {connection ? (
        <section aria-labelledby="smtp-snippets-heading" className="flex flex-col gap-3 pt-2">
          <div className="flex flex-wrap items-end justify-between gap-3">
            <div>
              <h2
                id="smtp-snippets-heading"
                className="text-[15px] leading-[22px] font-semibold text-foreground"
              >
                {t("settings.smtp.snippetsTitle")}
              </h2>
              <p className="mt-0.5 text-[13px] text-muted-foreground">
                {t("settings.smtp.snippetsDescriptionServer")}
              </p>
            </div>
            {items.length > 1 ? (
              <div className="flex items-center gap-2">
                <label
                  htmlFor={snippetCredSelectId}
                  className="text-xs font-medium text-foreground"
                >
                  {t("settings.smtp.credentialSelectLabel")}
                </label>
                <NativeSelect
                  id={snippetCredSelectId}
                  value={selectedCred ? String(selectedCred.id) : ""}
                  onChange={(e) => setSelectedCredId(Number(e.target.value))}
                  wrapperClassName="max-w-64"
                >
                  {items.map((cred) => (
                    <option key={cred.id} value={String(cred.id)}>
                      {cred.label} ({cred.username})
                    </option>
                  ))}
                </NativeSelect>
              </div>
            ) : null}
          </div>

          <IntegrationSnippetsPanel
            input={{
              mode: "server",
              host: connection.host,
              port: connection.port,
              tlsMode: connection.tls_mode,
              username: selectedCred?.username ?? `${project.slug}-<credential>`,
              password: revealedSelectedPassword ?? "********",
            }}
            passwordRevealed={Boolean(revealedSelectedPassword)}
            canRevealPassword={Boolean(selectedCred)}
            revealingPassword={selectedCred !== null && revealingId === selectedCred.id}
            onToggleRevealPassword={
              selectedCred ? () => void handleToggleReveal(selectedCred) : undefined
            }
          />
        </section>
      ) : null}

      <Dialog
        open={createOpen}
        onOpenChange={setCreateOpen}
        title={t("settings.smtp.createDialogTitle")}
        description={t("settings.smtp.createDialogDescription")}
      >
        <form onSubmit={handleCreateSubmit} className="flex flex-col gap-4" noValidate>
          <div className="flex flex-col gap-1.5">
            <label htmlFor={createLabelId} className="text-xs font-medium text-foreground">
              {t("settings.smtp.colLabel")}
            </label>
            <Input
              id={createLabelId}
              autoFocus
              required
              maxLength={80}
              placeholder={t("settings.smtp.labelPlaceholder")}
              value={createLabel}
              onChange={(e) => {
                setCreateLabel(e.target.value);
                if (createError) setCreateError(null);
              }}
              aria-invalid={createError ? "true" : undefined}
            />
            {createError ? <p className="text-xs text-destructive">{createError}</p> : null}
          </div>
          <div className="flex justify-end gap-2">
            <Button type="button" variant="outline" size="sm" onClick={() => setCreateOpen(false)}>
              {t("common.cancel")}
            </Button>
            <Button type="submit" variant="primary" size="sm" disabled={createMutation.isPending}>
              {createMutation.isPending
                ? t("settings.common.creating")
                : t("settings.smtp.createSubmit")}
            </Button>
          </div>
        </form>
      </Dialog>

      <Dialog
        open={createdSecret !== null}
        onOpenChange={(open) => {
          if (!open) setCreatedSecret(null);
        }}
        title={createdSecret?.title ?? t("settings.smtp.secretDialogFallbackTitle")}
        description={t("settings.smtp.secretDialogDescription")}
      >
        {createdSecret ? (
          <div className="flex flex-col gap-3 text-xs">
            <div className="flex flex-col gap-1">
              <span className="font-medium text-muted-foreground">
                {t("settings.smtp.colUsername")}
              </span>
              <div className="flex items-center justify-between gap-2 rounded-md border border-border bg-background px-3 py-2 font-mono text-foreground">
                <span className="truncate">{createdSecret.credential.username}</span>
                <Button
                  type="button"
                  variant="ghost"
                  size="xs"
                  onClick={() =>
                    void copyToClipboard(
                      createdSecret.credential.username,
                      t("settings.smtp.copyUsernameLabel"),
                    )
                  }
                >
                  <Copy className="size-3" aria-hidden="true" />
                  <span>{t("settings.common.copy")}</span>
                </Button>
              </div>
            </div>
            <div className="flex flex-col gap-1">
              <span className="font-medium text-muted-foreground">
                {t("settings.smtp.colPassword")}
              </span>
              <div className="flex items-center justify-between gap-2 rounded-md border border-border bg-background px-3 py-2 font-mono text-foreground">
                <span className="break-all">{createdSecret.password}</span>
                <Button
                  type="button"
                  variant="ghost"
                  size="xs"
                  onClick={() =>
                    void copyToClipboard(
                      createdSecret.password,
                      t("settings.smtp.copyPasswordLabel"),
                    )
                  }
                >
                  <Copy className="size-3" aria-hidden="true" />
                  <span>{t("settings.common.copy")}</span>
                </Button>
              </div>
            </div>
            <div className="flex justify-end pt-1">
              <Button
                type="button"
                variant="primary"
                size="sm"
                onClick={() => setCreatedSecret(null)}
              >
                {t("settings.common.done")}
              </Button>
            </div>
          </div>
        ) : null}
      </Dialog>

      <Dialog
        open={editingCred !== null}
        onOpenChange={(open) => {
          if (!open) setEditingCred(null);
        }}
        title={t("settings.smtp.renameDialogTitle")}
        description={t("settings.smtp.renameDialogDescription")}
      >
        <form onSubmit={handleEditSubmit} className="flex flex-col gap-4" noValidate>
          <div className="flex flex-col gap-1.5">
            <label htmlFor={editLabelId} className="text-xs font-medium text-foreground">
              {t("settings.smtp.colLabel")}
            </label>
            <Input
              id={editLabelId}
              autoFocus
              required
              maxLength={80}
              value={editLabel}
              onChange={(e) => {
                setEditLabel(e.target.value);
                if (editError) setEditError(null);
              }}
              aria-invalid={editError ? "true" : undefined}
            />
            {editError ? <p className="text-xs text-destructive">{editError}</p> : null}
          </div>
          <div className="flex justify-end gap-2">
            <Button type="button" variant="outline" size="sm" onClick={() => setEditingCred(null)}>
              {t("common.cancel")}
            </Button>
            <Button type="submit" variant="primary" size="sm" disabled={updateMutation.isPending}>
              {updateMutation.isPending
                ? t("settings.common.saving")
                : t("settings.smtp.saveLabel")}
            </Button>
          </div>
        </form>
      </Dialog>

      <ConfirmDialog
        open={rotatingCred !== null}
        onOpenChange={(open) => {
          if (!open) setRotatingCred(null);
        }}
        title={
          rotatingCred
            ? t("settings.smtp.rotateDialogTitle", { label: rotatingCred.label })
            : t("settings.smtp.rotateDialogTitleFallback")
        }
        description={t("settings.smtp.rotateDialogDescription")}
        confirmLabel={t("settings.smtp.rotateTitle")}
        destructive
        pending={rotateMutation.isPending}
        onConfirm={() => {
          if (rotatingCred) rotateMutation.mutate(rotatingCred);
        }}
      />

      <ConfirmDialog
        open={deletingCred !== null}
        onOpenChange={(open) => {
          if (!open) setDeletingCred(null);
        }}
        title={
          deletingCred
            ? t("settings.smtp.deleteDialogTitle", { label: deletingCred.label })
            : t("settings.smtp.deleteDialogTitleFallback")
        }
        description={t("settings.smtp.deleteDialogDescription")}
        confirmLabel={t("settings.smtp.deleteTitle")}
        destructive
        pending={deleteMutation.isPending}
        onConfirm={() => {
          if (deletingCred) deleteMutation.mutate(deletingCred);
        }}
      />
    </>
  );
}

function LocalSmtpSettings({ project }: { project: ProjectDetail }) {
  const { t } = useI18n();
  const { data: meta } = useQuery(metaQueryOptions());
  const host = meta?.smtp.host ?? "localhost";
  const port = meta?.smtp.port ?? 1025;
  const tlsMode = meta?.smtp.tls_mode ?? "none";

  return (
    <>
      <Card aria-labelledby="smtp-local-connection-heading">
        <CardHeader
          titleId="smtp-local-connection-heading"
          title={t("settings.smtp.localConnectionTitle")}
          description={t("settings.smtp.localConnectionDescription")}
        />
        <ConnectionFields
          columns={3}
          items={[
            { label: t("settings.smtp.fieldHost"), value: host },
            { label: t("settings.smtp.fieldPort"), value: String(port) },
            { label: "TLS", value: formatTLSLabel(tlsMode, t), copyValue: tlsMode },
            { label: t("settings.smtp.colUsername"), value: project.slug },
            {
              label: t("settings.smtp.colPassword"),
              value: t("settings.smtp.localPasswordValue"),
              copyValue: "dev",
            },
          ]}
        />
      </Card>

      <section aria-labelledby="smtp-snippets-heading" className="flex flex-col gap-3 pt-2">
        <div>
          <h2
            id="smtp-snippets-heading"
            className="text-[15px] leading-[22px] font-semibold text-foreground"
          >
            {t("settings.smtp.snippetsTitle")}
          </h2>
          <p className="mt-0.5 text-[13px] text-muted-foreground">
            {t("settings.smtp.snippetsDescriptionLocal")}
          </p>
        </div>
        <IntegrationSnippetsPanel
          input={{
            mode: "local",
            host,
            port,
            tlsMode,
            username: project.slug,
            password: "dev",
          }}
        />
      </section>
    </>
  );
}

export function SmtpSettingsSection({ projectSlug }: { projectSlug: string }) {
  const { t } = useI18n();
  const { data: meta } = useQuery(metaQueryOptions());
  const isServer = meta?.mode === "server";

  return (
    <ProjectSettingsLayout
      projectSlug={projectSlug}
      section="smtp"
      title={t("settings.smtp.pageTitle")}
      description={
        isServer
          ? t("settings.smtp.pageDescriptionServer")
          : t("settings.smtp.pageDescriptionLocal")
      }
    >
      {(project) =>
        isServer ? (
          <ServerSmtpSettings project={project} />
        ) : (
          <LocalSmtpSettings project={project} />
        )
      }
    </ProjectSettingsLayout>
  );
}
