import { Check, ChevronDown, ChevronRight, Globe } from "lucide-react";
import { useId, useState } from "react";
import {
  isLocalePreference,
  LOCALE_LABELS,
  type LocalePreference,
  SUPPORTED_LOCALES,
  useI18n,
} from "@/lib/i18n";
import { cn } from "@/lib/utils";

/**
 * LanguageSelect is the compact language picker on public pages (sign-in, setup,
 * invite, reset) where there is no account menu.
 */
export function LanguageSelect({ className }: { className?: string }) {
  const { preference, browserLocale, setPreference, t } = useI18n();
  const id = useId();
  const autoLabel = t("language.autoWithLocale", { language: LOCALE_LABELS[browserLocale] });

  return (
    <div
      className={cn(
        "relative inline-flex h-7 items-center rounded-md border border-border bg-background text-muted-foreground transition-colors focus-within:border-ring focus-within:text-foreground hover:text-foreground",
        className,
      )}
    >
      <Globe className="pointer-events-none ml-2 size-3.5 shrink-0" aria-hidden="true" />
      <label htmlFor={id} className="sr-only">
        {t("language.selectAria")}
      </label>
      <select
        id={id}
        aria-label={t("language.selectAria")}
        value={preference}
        onChange={(e) => {
          const next: unknown = e.target.value;
          if (isLocalePreference(next)) {
            setPreference(next);
          }
        }}
        className="h-full cursor-pointer appearance-none bg-transparent pr-6 pl-1.5 text-xs font-medium text-foreground focus-visible:outline-none"
      >
        <option value="auto">{autoLabel}</option>
        {SUPPORTED_LOCALES.map((code) => (
          <option key={code} value={code}>
            {LOCALE_LABELS[code]}
          </option>
        ))}
      </select>
      <span
        aria-hidden="true"
        className="pointer-events-none absolute right-2 text-[10px] text-muted-foreground"
      >
        ▾
      </span>
    </div>
  );
}

/**
 * LanguageMenuGroup is the language choice inside the header dropdown menu,
 * placed directly below ThemeMenuGroup so every user (including viewers and
 * local-mode users) can change language while keeping strict ARIA menu roles
 * (`menuitem` / `menuitemradio`).
 */
export function LanguageMenuGroup({ onSelect }: { onSelect: () => void }) {
  const { preference, locale, browserLocale, setPreference, t } = useI18n();
  const [expanded, setExpanded] = useState(false);

  const autoLabel = t("language.autoWithLocale", { language: LOCALE_LABELS[browserLocale] });
  const currentSummary = preference === "auto" ? autoLabel : LOCALE_LABELS[locale];

  const choose = (next: LocalePreference) => {
    setPreference(next);
    setExpanded(false);
    onSelect();
  };

  return (
    <div className="border-t border-border py-1">
      <button
        type="button"
        role="menuitem"
        aria-expanded={expanded}
        onClick={() => setExpanded((prev) => !prev)}
        className="flex w-full cursor-pointer items-center justify-between gap-2 rounded-sm px-2.5 py-1.5 text-left text-xs text-foreground hover:bg-muted"
      >
        <span className="flex items-center gap-2">
          <Globe className="size-3.5 text-muted-foreground" aria-hidden="true" />
          <span>{t("language.label")}</span>
        </span>
        <span className="flex items-center gap-1 text-[11px] text-muted-foreground">
          <span>{currentSummary}</span>
          {expanded ? (
            <ChevronDown className="size-3" aria-hidden="true" />
          ) : (
            <ChevronRight className="size-3" aria-hidden="true" />
          )}
        </span>
      </button>

      {expanded ? (
        <div className="mt-0.5 flex flex-col gap-0.5 px-1">
          <button
            type="button"
            role="menuitemradio"
            aria-checked={preference === "auto"}
            onClick={() => choose("auto")}
            className={cn(
              "flex w-full cursor-pointer items-center justify-between gap-2 rounded-sm px-2 py-1 text-left text-xs transition-colors",
              preference === "auto"
                ? "bg-accent-subtle font-medium text-accent-subtle-foreground"
                : "text-foreground hover:bg-muted",
            )}
          >
            <span className="truncate">{autoLabel}</span>
            {preference === "auto" ? (
              <Check className="size-3.5 shrink-0" aria-hidden="true" />
            ) : null}
          </button>
          {SUPPORTED_LOCALES.map((code) => {
            const active = preference === code;
            return (
              <button
                key={code}
                type="button"
                role="menuitemradio"
                aria-checked={active}
                onClick={() => choose(code)}
                className={cn(
                  "flex w-full cursor-pointer items-center justify-between gap-2 rounded-sm px-2 py-1 text-left text-xs transition-colors",
                  active
                    ? "bg-accent-subtle font-medium text-accent-subtle-foreground"
                    : "text-foreground hover:bg-muted",
                )}
              >
                <span className="truncate">{LOCALE_LABELS[code]}</span>
                {active ? <Check className="size-3.5 shrink-0" aria-hidden="true" /> : null}
              </button>
            );
          })}
        </div>
      ) : null}
    </div>
  );
}
