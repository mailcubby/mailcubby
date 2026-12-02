import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { type FormEvent, useEffect, useState } from "react";
import { toast } from "sonner";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardFooter, CardHeader } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { AccountLayout } from "@/features/account/AccountLayout";
import { ApiError, api, handleApiError, unwrap } from "@/lib/api";
import { useI18n } from "@/lib/i18n";
import { authMeQueryOptions, metaQueryOptions } from "@/lib/queries";
import { queryKeys } from "@/lib/queryKeys";

export function ProfilePage() {
  const { t } = useI18n();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const { data: meta } = useQuery(metaQueryOptions());
  const { data: me } = useQuery(authMeQueryOptions());

  const [name, setName] = useState("");
  const [nameError, setNameError] = useState<string | null>(null);

  useEffect(() => {
    if (meta && meta.mode !== "server") {
      void navigate({ to: "/account/preferences", replace: true });
    }
  }, [meta, navigate]);

  useEffect(() => {
    if (me?.user.name !== undefined) {
      setName(me.user.name);
    }
  }, [me?.user.name]);

  useEffect(() => {
    document.title = t("account.profile.pageTitle", {
      instance: meta?.instance_name || "Mailcubby",
    });
  }, [meta?.instance_name, t]);

  const updateMutation = useMutation({
    mutationFn: async (nextName: string) =>
      unwrap(
        await api.PATCH("/api/v1/auth/me", {
          body: { name: nextName },
        }),
      ),
    onSuccess: (updatedUser) => {
      setNameError(null);
      queryClient.setQueryData(queryKeys.authMe(), (prev: typeof me) =>
        prev ? { ...prev, user: updatedUser } : prev,
      );
      toast.success(t("account.profile.updatedToast"));
    },
    onError: (err) => {
      if (err instanceof ApiError && err.status === 422 && err.details?.name) {
        setNameError(err.details.name);
        return;
      }
      handleApiError(err, t("account.profile.updateFailed"));
    },
  });

  const handleSubmit = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const trimmed = name.trim();
    if (trimmed.length < 1 || trimmed.length > 80) {
      setNameError(t("account.profile.nameLengthError"));
      return;
    }
    setNameError(null);
    updateMutation.mutate(trimmed);
  };

  return (
    <AccountLayout
      section="profile"
      title={t("account.profile.title")}
      description={t("account.profile.description")}
    >
      <Card aria-labelledby="profile-heading">
        <CardHeader
          title={t("account.profile.detailsTitle")}
          titleId="profile-heading"
          description={t("account.profile.detailsDescription")}
        />
        <form onSubmit={handleSubmit} method="post" noValidate>
          <CardContent className="flex flex-col gap-4">
            <div className="flex flex-col gap-1.5">
              <label htmlFor="profile-email" className="text-xs font-medium text-foreground">
                {t("account.profile.emailLabel")}
              </label>
              <div className="flex items-center gap-2">
                <Input
                  id="profile-email"
                  type="email"
                  value={me?.user.email ?? ""}
                  readOnly
                  disabled
                  className="bg-muted/40 text-muted-foreground"
                />
                {me?.user.is_admin ? (
                  <Badge variant="accent">{t("account.profile.adminBadge")}</Badge>
                ) : null}
              </div>
              <p className="text-xs text-muted-foreground">
                {t("account.profile.emailManagedHint")}
              </p>
            </div>

            <div className="flex flex-col gap-1.5">
              <label htmlFor="profile-name" className="text-xs font-medium text-foreground">
                {t("account.profile.displayNameLabel")}
              </label>
              <Input
                id="profile-name"
                name="name"
                type="text"
                autoComplete="name"
                maxLength={80}
                required
                value={name}
                onChange={(e) => {
                  setName(e.target.value);
                  if (nameError) {
                    setNameError(null);
                  }
                }}
                aria-invalid={nameError ? "true" : undefined}
                aria-describedby={nameError ? "profile-name-error" : undefined}
              />
              {nameError ? (
                <p id="profile-name-error" className="text-xs text-destructive">
                  {nameError}
                </p>
              ) : null}
            </div>
          </CardContent>
          <CardFooter>
            <Button type="submit" variant="primary" size="sm" disabled={updateMutation.isPending}>
              {updateMutation.isPending ? t("account.profile.saving") : t("account.profile.save")}
            </Button>
          </CardFooter>
        </form>
      </Card>
    </AccountLayout>
  );
}
