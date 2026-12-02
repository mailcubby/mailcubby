import { createElement, isValidElement } from "react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  formatDecimal,
  formatPercentage,
  formatRelativeTime,
  formatRetentionAge,
  formatUptime,
} from "@/lib/format";
import {
  getLocale,
  getLocalePreference,
  interpolateNodes,
  LOCALE_STORAGE_KEY,
  matchBrowserLocale,
  readStoredLocale,
  resetI18nForTest,
  SUPPORTED_LOCALES,
  setLocalePreference,
  t,
  tp,
  writeStoredLocale,
} from "@/lib/i18n";
import de from "@/lib/i18n/locales/de.json";
import en from "@/lib/i18n/locales/en.json";
import es from "@/lib/i18n/locales/es.json";
import fr from "@/lib/i18n/locales/fr.json";
import ptBR from "@/lib/i18n/locales/pt-BR.json";
import ptPT from "@/lib/i18n/locales/pt-PT.json";

const CATALOGS: Record<(typeof SUPPORTED_LOCALES)[number], Record<string, string>> = {
  en,
  "pt-PT": ptPT,
  "pt-BR": ptBR,
  es,
  fr,
  de,
};

function extractPlaceholders(text: string): string[] {
  const matches = new Set<string>();
  for (const match of text.matchAll(/\{\{(\w+)\}\}/g)) {
    const name = match[1];
    if (name) {
      matches.add(name);
    }
  }
  return Array.from(matches).sort();
}

describe("matchBrowserLocale", () => {
  it("matches exact and regional BCP 47 tags in preference order", () => {
    expect(matchBrowserLocale(["pt-PT"])).toBe("pt-PT");
    expect(matchBrowserLocale(["pt-BR"])).toBe("pt-BR");
    expect(matchBrowserLocale(["pt_BR"])).toBe("pt-BR");
    expect(matchBrowserLocale(["pt"])).toBe("pt-PT");
    expect(matchBrowserLocale(["pt-AO"])).toBe("pt-PT");
    expect(matchBrowserLocale(["es-MX", "en-US"])).toBe("es");
    expect(matchBrowserLocale(["fr-CA"])).toBe("fr");
    expect(matchBrowserLocale(["de-AT"])).toBe("de");
    expect(matchBrowserLocale(["en-GB"])).toBe("en");
  });

  it("skips unsupported languages and falls back to English", () => {
    expect(matchBrowserLocale(["ja", "ko", "pt-BR"])).toBe("pt-BR");
    expect(matchBrowserLocale(["ja", "ko"])).toBe("en");
    expect(matchBrowserLocale([])).toBe("en");
  });
});

// FR-126
describe("locale preference storage and runtime switching", () => {
  beforeEach(() => {
    window.localStorage.clear();
    resetI18nForTest();
  });

  afterEach(async () => {
    window.localStorage.clear();
    await setLocalePreference("auto");
    resetI18nForTest();
  });

  it("defaults to auto and removes the storage key when returning to auto", () => {
    expect(readStoredLocale()).toBe("auto");
    writeStoredLocale("pt-PT");
    expect(readStoredLocale()).toBe("pt-PT");
    expect(window.localStorage.getItem(LOCALE_STORAGE_KEY)).toBe('"pt-PT"');

    writeStoredLocale("auto");
    expect(readStoredLocale()).toBe("auto");
    expect(window.localStorage.getItem(LOCALE_STORAGE_KEY)).toBeNull();
  });

  it("ignores invalid localStorage values safely", () => {
    window.localStorage.setItem(LOCALE_STORAGE_KEY, '"xx-INVALID"');
    expect(readStoredLocale()).toBe("auto");
    window.localStorage.setItem(LOCALE_STORAGE_KEY, "{broken-json");
    expect(readStoredLocale()).toBe("auto");
  });

  it("switches locale, updates document.documentElement.lang, and translates strings", async () => {
    await setLocalePreference("pt-PT");
    expect(getLocalePreference()).toBe("pt-PT");
    expect(getLocale()).toBe("pt-PT");
    expect(document.documentElement.lang).toBe("pt-PT");
    expect(t("preferences.title")).toBe(ptPT["preferences.title"]);
    expect(tp("format.day", 1)).toBe(ptPT["format.day_one"].replace("{{count}}", "1"));
    expect(tp("format.day", 3)).toBe(ptPT["format.day_other"].replace("{{count}}", "3"));

    // Locale-aware formatting in format.ts follows active locale.
    const now = new Date(2026, 10, 23, 15, 30, 0);
    expect(formatRelativeTime(new Date(now.getTime() - 5_000), now)).toBe(ptPT["format.now"]);
    expect(formatRetentionAge(0)).toBe(ptPT["format.unlimited"]);
  });

  it("respects French Intl.PluralRules where 0 uses _one and 2 uses _other", async () => {
    await setLocalePreference("fr");
    expect(tp("format.day", 0)).toBe(fr["format.day_one"].replace("{{count}}", "0"));
    expect(tp("format.day", 1)).toBe(fr["format.day_one"].replace("{{count}}", "1"));
    expect(tp("format.day", 2)).toBe(fr["format.day_other"].replace("{{count}}", "2"));
  });

  it("formats decimals, percentages and uptime in the active locale, not the browser's", async () => {
    const normalize = (s: string) => s.replace(/\s/g, " ");
    expect(formatPercentage(87.5)).toBe("87.5%");
    expect(formatDecimal(1.25)).toBe("1.3");
    expect(formatUptime(90_060)).toBe("1d 1h 1m");

    await setLocalePreference("fr");
    expect(normalize(formatPercentage(87.5))).toBe("87,5 %");
    expect(formatDecimal(1.25)).toBe("1,3");

    await setLocalePreference("de");
    expect(normalize(formatUptime(90_060))).toBe("1 T 1h 1 Min.");
  });
});

describe("translation catalog integrity", () => {
  const enKeys = Object.keys(en).sort();

  it("has matching _one and _other plural pairs in en.json", () => {
    const enKeySet = new Set(enKeys);
    for (const key of enKeys) {
      if (key.endsWith("_one")) {
        expect(enKeySet.has(`${key.slice(0, -4)}_other`)).toBe(true);
      }
      if (key.endsWith("_other")) {
        expect(enKeySet.has(`${key.slice(0, -6)}_one`)).toBe(true);
      }
    }
  });

  for (const locale of SUPPORTED_LOCALES) {
    it(`${locale}.json matches all keys, non-empty strings, and placeholders in en.json`, () => {
      const catalog = CATALOGS[locale];
      const keys = Object.keys(catalog).sort();
      expect(keys).toEqual(enKeys);

      for (const key of enKeys) {
        const value = catalog[key];
        expect(typeof value, `${locale}:${key}`).toBe("string");
        expect(value?.trim().length ?? 0, `${locale}:${key} must not be empty`).toBeGreaterThan(0);

        const enPlaceholders = extractPlaceholders(en[key as keyof typeof en]);
        const localePlaceholders = extractPlaceholders(value ?? "");
        expect(localePlaceholders, `${locale}:${key} placeholders`).toEqual(enPlaceholders);
      }
    });
  }
});

describe("interpolateNodes", () => {
  it("inserts React nodes at placeholders, keeps text around them and leaves unknown names", () => {
    const code = createElement("code", null, "MAILCUBBY_TOKEN");
    const parts = interpolateNodes("Export {{tokenVar}} then {{tokenVar}} ({{missing}}).", {
      tokenVar: code,
    });
    expect(parts).toHaveLength(7);
    expect(parts[0]).toBe("Export ");
    expect(isValidElement(parts[1]) && parts[1].type).toBe("code");
    expect(parts[2]).toBe(" then ");
    expect(isValidElement(parts[3]) && parts[3].key).not.toBe(
      isValidElement(parts[1]) && parts[1].key,
    );
    expect(parts.slice(4).join("")).toBe(" ({{missing}}).");
  });

  it("accepts plain values and templates without placeholders", () => {
    expect(interpolateNodes("Dataset ({{license}})", { license: "MIT" })).toEqual([
      "Dataset (",
      "MIT",
      ")",
    ]);
    expect(interpolateNodes("No placeholders", {})).toEqual(["No placeholders"]);
  });
});

describe("catalog keys are used", () => {
  // FR-126: every en.json key must be referenced by the app (plural keys by their base),
  // so merged or removed strings do not linger in the catalogs.
  const sources = import.meta.glob<string>(["/src/**/*.{ts,tsx}", "!/src/**/*.test.{ts,tsx}"], {
    query: "?raw",
    import: "default",
    eager: true,
  });
  const code = Object.values(sources).join("\n");

  it("has no orphan keys in en.json", () => {
    const unused = Object.keys(en).filter((key) => {
      const base = key.replace(/_(zero|one|two|few|many|other)$/, "");
      return !code.includes(`"${key}"`) && !code.includes(`"${base}"`);
    });
    expect(unused).toEqual([]);
  });
});
