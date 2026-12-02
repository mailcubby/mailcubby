import { afterEach, describe, expect, it, vi } from "vitest";

const toastError = vi.hoisted(() => vi.fn());
vi.mock("sonner", () => ({ toast: { error: toastError } }));
vi.mock("@/lib/i18n/locales/de.json", () => {
  throw new Error("chunk failed to load");
});

import { getLocale, resetI18nForTest, setLocalePreference, t } from "@/lib/i18n";
import en from "@/lib/i18n/locales/en.json";

// FR-126
describe("locale catalog load failure", () => {
  afterEach(async () => {
    window.localStorage.clear();
    await setLocalePreference("auto");
    resetI18nForTest();
  });

  it("keeps <html lang> on English, renders English and reports the failure", async () => {
    await setLocalePreference("de");

    expect(getLocale()).toBe("de");
    expect(document.documentElement.lang).toBe("en");
    expect(t("preferences.title")).toBe(en["preferences.title"]);
    expect(toastError).toHaveBeenCalledWith(
      en["language.loadFailed"].replace("{{language}}", "Deutsch"),
    );
  });
});
