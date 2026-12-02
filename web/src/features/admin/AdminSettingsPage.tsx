import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { RotateCcw } from "lucide-react";
import { type FormEvent, useEffect, useId, useState } from "react";
import { toast } from "sonner";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardFooter } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { NativeSelect } from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { AdminLayout } from "@/features/admin/AdminLayout";
import {
  type AdminSettingsResponse,
  type AdminUpdateSettingsRequest,
  ApiError,
  api,
  getApiErrorMessage,
  handleApiError,
  type SettingSource,
  unwrap,
} from "@/lib/api";
import { useI18n } from "@/lib/i18n";
import { adminSettingsQueryOptions, authMeQueryOptions, metaQueryOptions } from "@/lib/queries";
import { queryKeys } from "@/lib/queryKeys";
import {
  type AgeUnit,
  combineAgeSeconds,
  combineStorageBytes,
  parseNonNegativeInt,
  type SizeUnit,
  splitAgeSeconds,
  splitStorageBytes,
} from "@/lib/retentionUnits";

function SourceBadge({ source }: { source: SettingSource }) {
  const { t } = useI18n();
  return source === "override" ? (
    <Badge variant="accent">{t("admin.settings.sourceOverridden")}</Badge>
  ) : (
    <Badge variant="outline">{t("admin.settings.sourceFromEnv")}</Badge>
  );
}

function AdminSettingsForm({ data }: { data: AdminSettingsResponse }) {
  const { t, tRich } = useI18n();
  const queryClient = useQueryClient();

  const nameId = useId();
  const ageId = useId();
  const ageUnitId = useId();
  const messagesId = useId();
  const bytesId = useId();
  const bytesUnitId = useId();

  const initialAge = splitAgeSeconds(data.effective.retention_max_age);
  const initialSize = splitStorageBytes(data.effective.retention_max_bytes);

  const [instanceName, setInstanceName] = useState(data.effective.instance_name);
  const [ageValue, setAgeValue] = useState(initialAge.value);
  const [ageUnit, setAgeUnit] = useState<AgeUnit>(initialAge.unit);
  const [maxMessages, setMaxMessages] = useState(String(data.effective.retention_max_messages));
  const [sizeValue, setSizeValue] = useState(initialSize.value);
  const [sizeUnit, setSizeUnit] = useState<SizeUnit>(initialSize.unit);
  const [formError, setFormError] = useState<string | null>(null);

  useEffect(() => {
    const nextAge = splitAgeSeconds(data.effective.retention_max_age);
    const nextSize = splitStorageBytes(data.effective.retention_max_bytes);
    setInstanceName(data.effective.instance_name);
    setAgeValue(nextAge.value);
    setAgeUnit(nextAge.unit);
    setMaxMessages(String(data.effective.retention_max_messages));
    setSizeValue(nextSize.value);
    setSizeUnit(nextSize.unit);
    setFormError(null);
  }, [data]);

  const updateMutation = useMutation({
    mutationFn: async (body: AdminUpdateSettingsRequest) =>
      unwrap(await api.PATCH("/api/v1/admin/settings", { body })),
    onSuccess: async (updated) => {
      setFormError(null);
      queryClient.setQueryData(queryKeys.adminSettings(), updated);
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: queryKeys.meta() }),
        queryClient.invalidateQueries({ queryKey: queryKeys.projects() }),
      ]);
      toast.success(t("admin.settings.savedToast"));
    },
    onError: (err) => {
      if (err instanceof ApiError && err.details) {
        const first = Object.values(err.details)[0];
        if (first) {
          setFormError(first);
          return;
        }
      }
      const msg = getApiErrorMessage(err, t("admin.settings.updateError"));
      setFormError(msg);
      handleApiError(err, t("admin.settings.updateError"));
    },
  });

  const parsedAge = combineAgeSeconds(ageValue, ageUnit);
  const parsedMessages = parseNonNegativeInt(maxMessages);
  const parsedBytes = combineStorageBytes(sizeValue, sizeUnit);
  const trimmedName = instanceName.trim();

  const nameChanged = trimmedName !== data.effective.instance_name;
  const ageChanged = parsedAge !== null && parsedAge !== data.effective.retention_max_age;
  const messagesChanged =
    parsedMessages !== null && parsedMessages !== data.effective.retention_max_messages;
  const bytesChanged = parsedBytes !== null && parsedBytes !== data.effective.retention_max_bytes;
  const hasChanges = nameChanged || ageChanged || messagesChanged || bytesChanged;

  const handleSubmit = (e: FormEvent) => {
    e.preventDefault();
    if (!trimmedName || trimmedName.length > 80) {
      setFormError(t("admin.settings.instanceNameError"));
      return;
    }
    if (parsedAge === null) {
      setFormError(t("admin.settings.maxAgeError"));
      return;
    }
    if (parsedMessages === null) {
      setFormError(t("admin.settings.maxMessagesError"));
      return;
    }
    if (parsedBytes === null) {
      setFormError(t("admin.settings.maxBytesError"));
      return;
    }

    const body: AdminUpdateSettingsRequest = {};
    if (nameChanged) {
      body.instance_name = trimmedName;
    }
    if (ageChanged) {
      body.retention_max_age = parsedAge;
    }
    if (messagesChanged) {
      body.retention_max_messages = parsedMessages;
    }
    if (bytesChanged) {
      body.retention_max_bytes = parsedBytes;
    }
    if (Object.keys(body).length === 0) {
      return;
    }
    setFormError(null);
    updateMutation.mutate(body);
  };

  const resetFieldToEnv = (field: keyof AdminUpdateSettingsRequest) => {
    setFormError(null);
    updateMutation.mutate({ [field]: null });
  };

  return (
    <form onSubmit={handleSubmit} className="flex flex-col gap-4">
      <Card className="p-5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 className="text-[15px] leading-[22px] font-semibold text-foreground">
              {t("admin.settings.identityTitle")}
            </h2>
            <p className="mt-0.5 text-[13px] text-muted-foreground">
              {tRich("admin.settings.identityDescription", {
                env: <code className="font-mono text-foreground">MAILCUBBY_INSTANCE_NAME</code>,
              })}
            </p>
          </div>
          <div className="flex items-center gap-2">
            <SourceBadge source={data.source.instance_name} />
            {data.source.instance_name === "override" ? (
              <Button
                type="button"
                variant="ghost"
                size="xs"
                disabled={updateMutation.isPending}
                onClick={() => resetFieldToEnv("instance_name")}
              >
                <RotateCcw className="size-3" aria-hidden="true" />
                <span>{t("admin.settings.resetToEnv")}</span>
              </Button>
            ) : null}
          </div>
        </div>

        <div className="mt-4 max-w-md">
          <label htmlFor={nameId} className="block text-xs font-medium text-foreground">
            {t("admin.settings.instanceNameLabel")}
          </label>
          <Input
            id={nameId}
            required
            maxLength={80}
            value={instanceName}
            onChange={(e) => {
              setInstanceName(e.target.value);
              if (formError) {
                setFormError(null);
              }
            }}
            className="mt-1.5"
          />
        </div>
      </Card>

      <Card className="p-5">
        <div>
          <h2 className="text-[15px] leading-[22px] font-semibold text-foreground">
            {t("admin.settings.retentionTitle")}
          </h2>
          <p className="mt-0.5 text-[13px] text-muted-foreground">
            {tRich("admin.settings.retentionDescription", {
              zero: <code className="font-mono text-foreground">0</code>,
            })}
          </p>
        </div>

        <div className="mt-5 flex flex-col divide-y divide-border">
          <div className="flex flex-col gap-3 pb-4 sm:flex-row sm:items-start sm:justify-between">
            <div className="min-w-0">
              <div className="flex items-center gap-2">
                <label htmlFor={ageId} className="text-xs font-medium text-foreground">
                  {t("admin.settings.maxAgeLabel")}
                </label>
                <SourceBadge source={data.source.retention_max_age} />
              </div>
              <p className="mt-1 text-xs text-muted-foreground">
                {tRich("admin.settings.maxAgeDescription", {
                  env: <code className="font-mono">MAILCUBBY_RETENTION_MAX_AGE</code>,
                })}
              </p>
            </div>
            <div className="flex shrink-0 items-center gap-2">
              <Input
                id={ageId}
                type="number"
                min={0}
                step="any"
                value={ageValue}
                onChange={(e) => {
                  setAgeValue(e.target.value);
                  if (formError) {
                    setFormError(null);
                  }
                }}
                className="w-24 tabular-nums"
              />
              <label htmlFor={ageUnitId} className="sr-only">
                {t("admin.settings.maxAgeUnitAria")}
              </label>
              <NativeSelect
                id={ageUnitId}
                value={ageUnit}
                onChange={(e) => setAgeUnit(e.target.value as AgeUnit)}
              >
                <option value="days">{t("settings.retention.unitDays")}</option>
                <option value="hours">{t("settings.retention.unitHours")}</option>
              </NativeSelect>
              {data.source.retention_max_age === "override" ? (
                <Button
                  type="button"
                  variant="ghost"
                  size="xs"
                  aria-label={t("admin.settings.resetMaxAgeAria")}
                  title={t("admin.settings.resetMaxAgeAria")}
                  disabled={updateMutation.isPending}
                  onClick={() => resetFieldToEnv("retention_max_age")}
                >
                  <RotateCcw className="size-3" aria-hidden="true" />
                  <span className="sr-only sm:not-sr-only">{t("settings.common.reset")}</span>
                </Button>
              ) : null}
            </div>
          </div>

          <div className="flex flex-col gap-3 py-4 sm:flex-row sm:items-start sm:justify-between">
            <div className="min-w-0">
              <div className="flex items-center gap-2">
                <label htmlFor={messagesId} className="text-xs font-medium text-foreground">
                  {t("admin.settings.maxMessagesLabel")}
                </label>
                <SourceBadge source={data.source.retention_max_messages} />
              </div>
              <p className="mt-1 text-xs text-muted-foreground">
                {tRich("admin.settings.maxMessagesDescription", {
                  env: <code className="font-mono">MAILCUBBY_RETENTION_MAX_MESSAGES</code>,
                })}
              </p>
            </div>
            <div className="flex shrink-0 items-center gap-2">
              <Input
                id={messagesId}
                type="number"
                min={0}
                step={1}
                value={maxMessages}
                onChange={(e) => {
                  setMaxMessages(e.target.value);
                  if (formError) {
                    setFormError(null);
                  }
                }}
                className="w-28 tabular-nums"
              />
              {data.source.retention_max_messages === "override" ? (
                <Button
                  type="button"
                  variant="ghost"
                  size="xs"
                  aria-label={t("admin.settings.resetMaxMessagesAria")}
                  title={t("admin.settings.resetMaxMessagesAria")}
                  disabled={updateMutation.isPending}
                  onClick={() => resetFieldToEnv("retention_max_messages")}
                >
                  <RotateCcw className="size-3" aria-hidden="true" />
                  <span className="sr-only sm:not-sr-only">{t("settings.common.reset")}</span>
                </Button>
              ) : null}
            </div>
          </div>

          <div className="flex flex-col gap-3 pt-4 sm:flex-row sm:items-start sm:justify-between">
            <div className="min-w-0">
              <div className="flex items-center gap-2">
                <label htmlFor={bytesId} className="text-xs font-medium text-foreground">
                  {t("admin.settings.maxStorageLabel")}
                </label>
                <SourceBadge source={data.source.retention_max_bytes} />
              </div>
              <p className="mt-1 text-xs text-muted-foreground">
                {tRich("admin.settings.maxStorageDescription", {
                  env: <code className="font-mono">MAILCUBBY_RETENTION_MAX_BYTES</code>,
                })}
              </p>
            </div>
            <div className="flex shrink-0 items-center gap-2">
              <Input
                id={bytesId}
                type="number"
                min={0}
                step="any"
                value={sizeValue}
                onChange={(e) => {
                  setSizeValue(e.target.value);
                  if (formError) {
                    setFormError(null);
                  }
                }}
                className="w-24 tabular-nums"
              />
              <label htmlFor={bytesUnitId} className="sr-only">
                {t("admin.settings.maxStorageUnitAria")}
              </label>
              <NativeSelect
                id={bytesUnitId}
                value={sizeUnit}
                onChange={(e) => setSizeUnit(e.target.value as SizeUnit)}
              >
                <option value="KB">{t("format.byteUnit.kb")}</option>
                <option value="MB">{t("format.byteUnit.mb")}</option>
                <option value="GB">{t("format.byteUnit.gb")}</option>
              </NativeSelect>
              {data.source.retention_max_bytes === "override" ? (
                <Button
                  type="button"
                  variant="ghost"
                  size="xs"
                  aria-label={t("admin.settings.resetMaxSizeAria")}
                  title={t("admin.settings.resetMaxSizeAria")}
                  disabled={updateMutation.isPending}
                  onClick={() => resetFieldToEnv("retention_max_bytes")}
                >
                  <RotateCcw className="size-3" aria-hidden="true" />
                  <span className="sr-only sm:not-sr-only">{t("settings.common.reset")}</span>
                </Button>
              ) : null}
            </div>
          </div>
        </div>

        {formError ? (
          <p role="alert" className="mt-4 text-xs font-medium text-destructive">
            {formError}
          </p>
        ) : null}

        <CardFooter className="-mx-5 mt-5 -mb-5">
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={!hasChanges || updateMutation.isPending}
            onClick={() => {
              const resetAge = splitAgeSeconds(data.effective.retention_max_age);
              const resetSize = splitStorageBytes(data.effective.retention_max_bytes);
              setInstanceName(data.effective.instance_name);
              setAgeValue(resetAge.value);
              setAgeUnit(resetAge.unit);
              setMaxMessages(String(data.effective.retention_max_messages));
              setSizeValue(resetSize.value);
              setSizeUnit(resetSize.unit);
              setFormError(null);
            }}
          >
            {t("settings.common.reset")}
          </Button>
          <Button
            type="submit"
            variant="primary"
            size="sm"
            disabled={!hasChanges || updateMutation.isPending}
          >
            {updateMutation.isPending
              ? t("settings.common.saving")
              : t("admin.settings.saveSettings")}
          </Button>
        </CardFooter>
      </Card>
    </form>
  );
}

export function AdminSettingsPage() {
  const { t } = useI18n();
  const { data: meta } = useQuery(metaQueryOptions());
  const { data: me } = useQuery(authMeQueryOptions());
  const isAdmin = Boolean(meta?.mode === "server" && me?.user.is_admin);

  const settingsQuery = useQuery({
    ...adminSettingsQueryOptions(),
    enabled: isAdmin,
  });

  return (
    <AdminLayout
      section="settings"
      title={t("admin.settings.pageTitle")}
      description={t("admin.settings.pageDescription")}
    >
      {settingsQuery.isPending ? (
        <div className="flex flex-col gap-4">
          <Skeleton className="h-36 w-full" />
          <Skeleton className="h-64 w-full" />
        </div>
      ) : settingsQuery.error ? (
        <div
          role="alert"
          className="rounded-lg border border-destructive/30 bg-destructive-subtle p-5 text-[13px] text-destructive"
        >
          {t("admin.settings.loadError", { message: getApiErrorMessage(settingsQuery.error) })}
        </div>
      ) : (
        <AdminSettingsForm data={settingsQuery.data} />
      )}
    </AdminLayout>
  );
}
