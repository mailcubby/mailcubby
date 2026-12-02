import { useQuery } from "@tanstack/react-query";
import { Monitor, Moon, Sun } from "lucide-react";
import { useEffect, useId } from "react";
import { MadeBy, SOURCE_URL } from "@/components/MadeBy";
import { Card } from "@/components/ui/card";
import { NativeSelect } from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import { AccountLayout } from "@/features/account/AccountLayout";
import {
  isLocalePreference,
  LOCALE_LABELS,
  SUPPORTED_LOCALES,
  type TranslationKey,
  useI18n,
} from "@/lib/i18n";
import {
  type DensityPreference,
  type MarkReadDelayPreference,
  useClock24hPreference,
  useDensityPreference,
  useMarkReadDelayPreference,
  useSingleKeyShortcutsPreference,
} from "@/lib/preferences";
import { metaQueryOptions } from "@/lib/queries";
import { type ThemePreference, useTheme } from "@/lib/theme";
import { cn } from "@/lib/utils";

const THEME_OPTIONS: ReadonlyArray<{
  value: ThemePreference;
  labelKey: TranslationKey;
  Icon: typeof Sun;
}> = [
  { value: "light", labelKey: "theme.light", Icon: Sun },
  { value: "dark", labelKey: "theme.dark", Icon: Moon },
  { value: "system", labelKey: "theme.system", Icon: Monitor },
];

const DENSITY_OPTIONS: ReadonlyArray<{
  value: DensityPreference;
  labelKey: TranslationKey;
  descriptionKey: TranslationKey;
}> = [
  {
    value: "compact",
    labelKey: "preferences.density.compact",
    descriptionKey: "preferences.density.compactDescription",
  },
  {
    value: "comfortable",
    labelKey: "preferences.density.comfortable",
    descriptionKey: "preferences.density.comfortableDescription",
  },
];

const MARK_READ_OPTIONS: ReadonlyArray<{
  value: MarkReadDelayPreference;
  labelKey: TranslationKey;
}> = [
  { value: 0, labelKey: "preferences.markRead.immediate" },
  { value: 1000, labelKey: "preferences.markRead.after1s" },
  { value: 3000, labelKey: "preferences.markRead.after3s" },
  { value: "never", labelKey: "preferences.markRead.never" },
];

export function PreferencesPage() {
  const { data: meta } = useQuery(metaQueryOptions());
  const { theme, setTheme } = useTheme();
  const {
    preference: localePreference,
    browserLocale,
    setPreference: setLocale,
    t,
    tRich,
  } = useI18n();
  const [density, setDensity] = useDensityPreference();
  const [markReadDelay, setMarkReadDelay] = useMarkReadDelayPreference();
  const [singleKeyShortcuts, setSingleKeyShortcuts] = useSingleKeyShortcutsPreference();
  const [clock24h, setClock24h] = useClock24hPreference();

  const languageId = useId();
  const readDelayId = useId();
  const shortcutsId = useId();
  const shortcutsDescId = useId();
  const clockId = useId();
  const clockDescId = useId();
  const aboutId = useId();

  useEffect(() => {
    const instanceName = meta?.instance_name || "Mailcubby";
    document.title = t("preferences.pageTitle", { instance: instanceName });
  }, [meta?.instance_name, t]);

  return (
    <AccountLayout
      section="preferences"
      title={t("preferences.title")}
      description={t("preferences.description")}
    >
      <Card className="flex flex-col divide-y divide-border">
        <section aria-label={t("preferences.appearanceAria")} className="flex flex-col gap-3 p-5">
          <div>
            <h2 className="text-[15px] leading-[22px] font-semibold text-foreground">
              {t("preferences.theme.title")}
            </h2>
            <p className="mt-0.5 text-[13px] text-muted-foreground">
              {t("preferences.theme.description")}
            </p>
          </div>
          <fieldset aria-label={t("preferences.theme.title")} className="grid grid-cols-3 gap-2">
            <legend className="sr-only">{t("preferences.theme.title")}</legend>
            {THEME_OPTIONS.map(({ value, labelKey, Icon }) => {
              const active = theme === value;
              return (
                <button
                  key={value}
                  type="button"
                  aria-pressed={active}
                  onClick={() => setTheme(value)}
                  className={cn(
                    "flex cursor-pointer items-center justify-center gap-2 rounded-md border px-3 py-2 text-[13px] font-medium transition-colors",
                    active
                      ? "border-accent bg-accent-subtle text-accent-subtle-foreground"
                      : "border-input bg-surface text-foreground hover:bg-muted",
                  )}
                >
                  <Icon className="size-4" aria-hidden="true" />
                  <span>{t(labelKey)}</span>
                </button>
              );
            })}
          </fieldset>
        </section>

        <section aria-label={t("language.label")} className="flex flex-col gap-3 p-5">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <label
                htmlFor={languageId}
                className="text-[15px] leading-[22px] font-semibold text-foreground"
              >
                {t("language.label")}
              </label>
              <p className="mt-0.5 text-[13px] text-muted-foreground">
                {t("language.description")}
              </p>
            </div>
            <NativeSelect
              id={languageId}
              aria-label={t("language.selectAria")}
              value={localePreference}
              onChange={(e) => {
                const raw: unknown = e.target.value;
                if (isLocalePreference(raw)) {
                  setLocale(raw);
                }
              }}
            >
              <option value="auto">
                {t("language.autoWithLocale", { language: LOCALE_LABELS[browserLocale] })}
              </option>
              {SUPPORTED_LOCALES.map((code) => (
                <option key={code} value={code}>
                  {LOCALE_LABELS[code]}
                </option>
              ))}
            </NativeSelect>
          </div>
        </section>

        <section aria-label={t("preferences.density.title")} className="flex flex-col gap-3 p-5">
          <div>
            <h2 className="text-[15px] leading-[22px] font-semibold text-foreground">
              {t("preferences.density.title")}
            </h2>
            <p className="mt-0.5 text-[13px] text-muted-foreground">
              {t("preferences.density.description")}
            </p>
          </div>
          <fieldset
            aria-label={t("preferences.density.title")}
            className="grid gap-2 sm:grid-cols-2"
          >
            <legend className="sr-only">{t("preferences.density.title")}</legend>
            {DENSITY_OPTIONS.map((opt) => {
              const active = density === opt.value;
              return (
                <button
                  key={opt.value}
                  type="button"
                  aria-pressed={active}
                  onClick={() => setDensity(opt.value)}
                  className={cn(
                    "flex cursor-pointer flex-col items-start gap-0.5 rounded-md border px-3.5 py-2.5 text-left transition-colors",
                    active
                      ? "border-accent bg-accent-subtle text-accent-subtle-foreground"
                      : "border-input bg-surface text-foreground hover:bg-muted",
                  )}
                >
                  <span className="text-[13px] font-medium">{t(opt.labelKey)}</span>
                  <span
                    className={cn(
                      "text-xs",
                      active ? "text-accent-subtle-foreground" : "text-muted-foreground",
                    )}
                  >
                    {t(opt.descriptionKey)}
                  </span>
                </button>
              );
            })}
          </fieldset>
        </section>

        <section
          aria-label={t("preferences.readingBehaviourAria")}
          className="flex flex-col gap-3 p-5"
        >
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <label
                htmlFor={readDelayId}
                className="text-[15px] leading-[22px] font-semibold text-foreground"
              >
                {t("preferences.markRead.title")}
              </label>
              <p className="mt-0.5 text-[13px] text-muted-foreground">
                {t("preferences.markRead.description")}
              </p>
            </div>
            <NativeSelect
              id={readDelayId}
              value={String(markReadDelay)}
              onChange={(e) => {
                const raw = e.target.value;
                if (raw === "never") {
                  setMarkReadDelay("never");
                } else {
                  const num = Number(raw);
                  if (num === 0 || num === 1000 || num === 3000) {
                    setMarkReadDelay(num);
                  }
                }
              }}
            >
              {MARK_READ_OPTIONS.map((opt) => (
                <option key={String(opt.value)} value={String(opt.value)}>
                  {t(opt.labelKey)}
                </option>
              ))}
            </NativeSelect>
          </div>
        </section>

        <section
          aria-label={t("preferences.shortcuts.sectionAria")}
          className="flex flex-col gap-4 p-5"
        >
          <div className="flex items-start justify-between gap-4">
            <div>
              <label
                htmlFor={shortcutsId}
                className="text-[15px] leading-[22px] font-semibold text-foreground"
              >
                {t("preferences.shortcuts.title")}
              </label>
              <p id={shortcutsDescId} className="mt-0.5 text-[13px] text-muted-foreground">
                {t("preferences.shortcuts.description")}
              </p>
            </div>
            <Switch
              id={shortcutsId}
              aria-describedby={shortcutsDescId}
              checked={singleKeyShortcuts}
              onChange={(e) => setSingleKeyShortcuts(e.target.checked)}
              className="mt-1"
            />
          </div>

          <div className="flex items-start justify-between gap-4 border-t border-border/70 pt-4">
            <div>
              <label
                htmlFor={clockId}
                className="text-[15px] leading-[22px] font-semibold text-foreground"
              >
                {t("preferences.clock24h.label")}
              </label>
              <p id={clockDescId} className="mt-0.5 text-[13px] text-muted-foreground">
                {t("preferences.clock24h.description")}
              </p>
            </div>
            <Switch
              id={clockId}
              aria-describedby={clockDescId}
              checked={clock24h}
              onChange={(e) => setClock24h(e.target.checked)}
              className="mt-1"
            />
          </div>
        </section>
      </Card>

      <Card>
        <section aria-labelledby={aboutId} className="flex flex-col gap-2 p-5">
          <h2 id={aboutId} className="text-[15px] leading-[22px] font-semibold text-foreground">
            {t("preferences.about.title")}
          </h2>
          <p className="text-[13px] text-muted-foreground">
            {meta?.version ? (
              <>{t("preferences.about.version", { version: meta.version })} </>
            ) : null}
            <MadeBy />.{" "}
            {tRich("preferences.about.sourceAvailable", {
              license: (
                <a
                  href={`${SOURCE_URL}/blob/main/LICENSE`}
                  target="_blank"
                  rel="noopener"
                  className="underline underline-offset-2 hover:text-foreground"
                >
                  {t("preferences.about.license")}
                </a>
              ),
            })}
          </p>
        </section>
      </Card>
    </AccountLayout>
  );
}
