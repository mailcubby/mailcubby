import { Children, type ReactNode, useCallback, useSyncExternalStore } from "react";
import { toast } from "sonner";
import en from "./locales/en.json";

export const SUPPORTED_LOCALES = ["en", "pt-PT", "pt-BR", "es", "fr", "de"] as const;
export type SupportedLocale = (typeof SUPPORTED_LOCALES)[number];
export type LocalePreference = "auto" | SupportedLocale;

export const LOCALE_STORAGE_KEY = "mailcubby:locale";

/** Native endonyms so any user can recognise their language regardless of the active locale. */
export const LOCALE_LABELS: Record<SupportedLocale, string> = {
  en: "English",
  "pt-PT": "Português (Portugal)",
  "pt-BR": "Português (Brasil)",
  es: "Español",
  fr: "Français",
  de: "Deutsch",
};

export type TranslationKey = keyof typeof en;
export type PluralKey = {
  [K in TranslationKey]: K extends `${infer Base}_one`
    ? `${Base}_other` extends TranslationKey
      ? Base
      : never
    : never;
}[TranslationKey];
export type TranslationParams = Record<string, string | number>;

type Catalog = Record<TranslationKey, string>;
type PartialCatalog = Partial<Record<TranslationKey, string>>;

const baseCatalog: Catalog = en;
const loadedCatalogs = new Map<SupportedLocale, PartialCatalog>([["en", baseCatalog]]);
const inflightLoads = new Map<SupportedLocale, Promise<void>>();
const pluralRulesCache = new Map<SupportedLocale, Intl.PluralRules>();

const PLACEHOLDER_RE = /\{\{(\w+)\}\}/g;

export function isSupportedLocale(value: unknown): value is SupportedLocale {
  return typeof value === "string" && (SUPPORTED_LOCALES as readonly string[]).includes(value);
}

export function isLocalePreference(value: unknown): value is LocalePreference {
  return value === "auto" || isSupportedLocale(value);
}

/**
 * Maps an ordered list of BCP 47 browser language tags to the closest supported
 * Mailcubby locale, falling back to English ("en").
 */
export function matchBrowserLocale(languages: readonly string[]): SupportedLocale {
  for (const raw of languages) {
    const normalized = raw.trim().toLowerCase().replace(/_/g, "-");
    if (!normalized) {
      continue;
    }
    if (normalized === "en" || normalized.startsWith("en-")) {
      return "en";
    }
    if (normalized === "pt-br" || normalized.startsWith("pt-br-")) {
      return "pt-BR";
    }
    if (normalized === "pt-pt" || normalized === "pt" || normalized.startsWith("pt-")) {
      return "pt-PT";
    }
    if (normalized === "es" || normalized.startsWith("es-")) {
      return "es";
    }
    if (normalized === "fr" || normalized.startsWith("fr-")) {
      return "fr";
    }
    if (normalized === "de" || normalized.startsWith("de-")) {
      return "de";
    }
  }
  return "en";
}

export function detectBrowserLocale(): SupportedLocale {
  if (typeof navigator === "undefined") {
    return "en";
  }
  const langs: string[] = [];
  if (Array.isArray(navigator.languages) && navigator.languages.length > 0) {
    langs.push(...navigator.languages);
  }
  if (typeof navigator.language === "string" && navigator.language) {
    langs.push(navigator.language);
  }
  return matchBrowserLocale(langs);
}

export function readStoredLocale(): LocalePreference {
  if (typeof window === "undefined") {
    return "auto";
  }
  try {
    const raw = window.localStorage.getItem(LOCALE_STORAGE_KEY);
    if (!raw) {
      return "auto";
    }
    try {
      const parsed: unknown = JSON.parse(raw);
      if (isLocalePreference(parsed)) {
        return parsed;
      }
    } catch {
      if (isLocalePreference(raw)) {
        return raw;
      }
    }
  } catch {
    // Ignore storage errors (e.g. blocked site data).
  }
  return "auto";
}

export function writeStoredLocale(pref: LocalePreference): void {
  if (typeof window === "undefined") {
    return;
  }
  try {
    if (pref === "auto") {
      window.localStorage.removeItem(LOCALE_STORAGE_KEY);
    } else {
      window.localStorage.setItem(LOCALE_STORAGE_KEY, JSON.stringify(pref));
    }
  } catch {
    // Ignore storage errors while still applying the locale in memory.
  }
}

export function resolveLocale(
  pref: LocalePreference,
  browserLocale: SupportedLocale = detectBrowserLocale(),
): SupportedLocale {
  return pref === "auto" ? browserLocale : pref;
}

/**
 * Sets `<html lang>` to the language the UI is actually rendered in: the selected
 * locale once its catalog has loaded, English (the fallback catalog) until then.
 */
function applyDocumentLang(locale: SupportedLocale): void {
  if (typeof document !== "undefined") {
    document.documentElement.lang = loadedCatalogs.has(locale) ? locale : "en";
  }
}

async function importLocaleCatalog(locale: SupportedLocale): Promise<PartialCatalog> {
  switch (locale) {
    case "en":
      return baseCatalog;
    case "pt-PT":
      return (await import("./locales/pt-PT.json")).default as PartialCatalog;
    case "pt-BR":
      return (await import("./locales/pt-BR.json")).default as PartialCatalog;
    case "es":
      return (await import("./locales/es.json")).default as PartialCatalog;
    case "fr":
      return (await import("./locales/fr.json")).default as PartialCatalog;
    case "de":
      return (await import("./locales/de.json")).default as PartialCatalog;
  }
}

interface I18nSnapshot {
  preference: LocalePreference;
  browserLocale: SupportedLocale;
  locale: SupportedLocale;
  revision: number;
}

function createInitialSnapshot(): I18nSnapshot {
  const preference = readStoredLocale();
  const browserLocale = detectBrowserLocale();
  const locale = resolveLocale(preference, browserLocale);
  applyDocumentLang(locale);
  return { preference, browserLocale, locale, revision: 0 };
}

let currentSnapshot: I18nSnapshot = createInitialSnapshot();
const listeners = new Set<() => void>();
let windowListenersAttached = false;

function emitChange(): void {
  for (const listener of listeners) {
    listener();
  }
}

function updateSnapshot(next: Partial<Omit<I18nSnapshot, "revision">>): void {
  const preference = next.preference ?? currentSnapshot.preference;
  const browserLocale = next.browserLocale ?? currentSnapshot.browserLocale;
  const locale = next.locale ?? resolveLocale(preference, browserLocale);
  applyDocumentLang(locale);
  currentSnapshot = {
    preference,
    browserLocale,
    locale,
    revision: currentSnapshot.revision + 1,
  };
  emitChange();
}

export async function preloadLocale(locale: SupportedLocale): Promise<void> {
  if (loadedCatalogs.has(locale)) {
    return;
  }
  const existing = inflightLoads.get(locale);
  if (existing) {
    return existing;
  }
  const promise = importLocaleCatalog(locale)
    .then((catalog) => {
      loadedCatalogs.set(locale, catalog);
      inflightLoads.delete(locale);
      if (currentSnapshot.locale === locale) {
        updateSnapshot({});
      }
    })
    .catch(() => {
      // The UI keeps rendering English (and `<html lang>` stays "en"); the next
      // selection or page load retries the import.
      inflightLoads.delete(locale);
      if (currentSnapshot.locale === locale) {
        toast.error(t("language.loadFailed", { language: LOCALE_LABELS[locale] }));
      }
    });
  inflightLoads.set(locale, promise);
  return promise;
}

export function setLocalePreference(pref: LocalePreference): Promise<void> {
  writeStoredLocale(pref);
  const browserLocale = detectBrowserLocale();
  const locale = resolveLocale(pref, browserLocale);
  updateSnapshot({ preference: pref, browserLocale, locale });
  return preloadLocale(locale);
}

export function getLocale(): SupportedLocale {
  return currentSnapshot.locale;
}

export function getLocalePreference(): LocalePreference {
  return currentSnapshot.preference;
}

function handleStorageEvent(event: StorageEvent): void {
  if (event.key === LOCALE_STORAGE_KEY || event.key === null) {
    const preference = readStoredLocale();
    const browserLocale = detectBrowserLocale();
    const locale = resolveLocale(preference, browserLocale);
    updateSnapshot({ preference, browserLocale, locale });
    void preloadLocale(locale);
  }
}

function handleLanguageChange(): void {
  const browserLocale = detectBrowserLocale();
  const locale = resolveLocale(currentSnapshot.preference, browserLocale);
  updateSnapshot({ browserLocale, locale });
  void preloadLocale(locale);
}

function attachWindowListeners(): void {
  if (windowListenersAttached || typeof window === "undefined") {
    return;
  }
  windowListenersAttached = true;
  window.addEventListener("storage", handleStorageEvent);
  window.addEventListener("languagechange", handleLanguageChange);
}

function detachWindowListeners(): void {
  if (!windowListenersAttached || typeof window === "undefined") {
    return;
  }
  windowListenersAttached = false;
  window.removeEventListener("storage", handleStorageEvent);
  window.removeEventListener("languagechange", handleLanguageChange);
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  attachWindowListeners();
  if (!loadedCatalogs.has(currentSnapshot.locale)) {
    void preloadLocale(currentSnapshot.locale);
  }
  return () => {
    listeners.delete(listener);
    if (listeners.size === 0) {
      detachWindowListeners();
    }
  };
}

function getSnapshot(): I18nSnapshot {
  return currentSnapshot;
}

function interpolate(template: string, params?: TranslationParams): string {
  if (!params) {
    return template;
  }
  return template.replace(PLACEHOLDER_RE, (match, name: string) => {
    const value = params[name];
    return value === undefined ? match : String(value);
  });
}

/**
 * Splits a template on `{{name}}` placeholders and inserts the given React nodes,
 * so a whole translated sentence can contain links, code or values without HTML.
 * Unknown placeholders are left as written.
 */
export function interpolateNodes(template: string, nodes: Record<string, ReactNode>): ReactNode[] {
  const parts: ReactNode[] = [];
  let last = 0;
  for (const match of template.matchAll(PLACEHOLDER_RE)) {
    const index = match.index;
    if (index > last) {
      parts.push(template.slice(last, index));
    }
    const name = match[1];
    parts.push(name !== undefined && Object.hasOwn(nodes, name) ? nodes[name] : match[0]);
    last = index + match[0].length;
  }
  if (last < template.length) {
    parts.push(template.slice(last));
  }
  return Children.toArray(parts);
}

function getPluralRules(locale: SupportedLocale): Intl.PluralRules {
  let rules = pluralRulesCache.get(locale);
  if (!rules) {
    rules = new Intl.PluralRules(locale);
    pluralRulesCache.set(locale, rules);
  }
  return rules;
}

function lookupMessage(locale: SupportedLocale, key: TranslationKey): string {
  const catalog = loadedCatalogs.get(locale);
  const localized = catalog?.[key];
  if (typeof localized === "string" && localized.length > 0) {
    return localized;
  }
  return baseCatalog[key];
}

export function t(key: TranslationKey, params?: TranslationParams): string {
  return interpolate(lookupMessage(currentSnapshot.locale, key), params);
}

export function tp(key: PluralKey, count: number, params?: TranslationParams): string {
  const locale = currentSnapshot.locale;
  const category = getPluralRules(locale).select(count);
  const candidateKey = `${key}_${category}` as TranslationKey;
  const fallbackKey = `${key}_other` as TranslationKey;
  const resolvedKey = candidateKey in baseCatalog ? candidateKey : fallbackKey;
  return interpolate(lookupMessage(locale, resolvedKey), { count, ...params });
}

export function useI18n() {
  const snapshot = useSyncExternalStore(subscribe, getSnapshot, getSnapshot);

  const translate = useCallback(
    (key: TranslationKey, params?: TranslationParams): string => {
      void snapshot.revision;
      return interpolate(lookupMessage(snapshot.locale, key), params);
    },
    [snapshot.locale, snapshot.revision],
  );

  const translatePlural = useCallback(
    (key: PluralKey, count: number, params?: TranslationParams): string => {
      void snapshot.revision;
      const category = getPluralRules(snapshot.locale).select(count);
      const candidateKey = `${key}_${category}` as TranslationKey;
      const fallbackKey = `${key}_other` as TranslationKey;
      const resolvedKey = candidateKey in baseCatalog ? candidateKey : fallbackKey;
      return interpolate(lookupMessage(snapshot.locale, resolvedKey), { count, ...params });
    },
    [snapshot.locale, snapshot.revision],
  );

  const translateRich = useCallback(
    (key: TranslationKey, nodes: Record<string, ReactNode>): ReactNode[] => {
      void snapshot.revision;
      return interpolateNodes(lookupMessage(snapshot.locale, key), nodes);
    },
    [snapshot.locale, snapshot.revision],
  );

  const setPreference = useCallback((next: LocalePreference) => {
    void setLocalePreference(next);
  }, []);

  return {
    locale: snapshot.locale,
    preference: snapshot.preference,
    browserLocale: snapshot.browserLocale,
    setPreference,
    t: translate,
    tp: translatePlural,
    tRich: translateRich,
  };
}

/**
 * Resets in-memory locale state from current localStorage and navigator.languages.
 * Intended for unit tests.
 */
export function resetI18nForTest(): void {
  currentSnapshot = createInitialSnapshot();
  emitChange();
}
