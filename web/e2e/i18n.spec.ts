import de from "../src/lib/i18n/locales/de.json" with { type: "json" };
import es from "../src/lib/i18n/locales/es.json" with { type: "json" };
import fr from "../src/lib/i18n/locales/fr.json" with { type: "json" };
import ptPT from "../src/lib/i18n/locales/pt-PT.json" with { type: "json" };
import { expect, getE2EConfig, test } from "./helpers";

// FR-126
test.describe("Internationalisation (i18n)", () => {
  test("auto-detects browser language (pt-PT) by default on first load", async ({ browser }) => {
    const context = await browser.newContext({
      baseURL: getE2EConfig().httpURL,
      locale: "pt-PT",
    });
    const page = await context.newPage();

    try {
      await page.goto("/");
      await expect(page.locator("html")).toHaveAttribute("lang", "pt-PT");
      await expect(page.getByRole("heading", { name: ptPT["projects.home.title"] })).toBeVisible();

      await page.goto("/account/preferences");
      await expect(page.getByRole("heading", { name: ptPT["preferences.title"] })).toBeVisible();

      const languageSelect = page.getByLabel(ptPT["language.selectAria"]);
      await expect(languageSelect).toHaveValue("auto");
    } finally {
      await context.close();
    }
  });

  test("allows overriding language in Preferences, persists across reload, and resets to Auto", async ({
    page,
  }) => {
    await page.goto("/account/preferences");
    await expect(page.locator("html")).toHaveAttribute("lang", "en");

    // Switch to Spanish in Preferences
    const languageSelect = page.getByLabel("Interface language");
    await languageSelect.selectOption("es");

    await expect(page.locator("html")).toHaveAttribute("lang", "es");
    await expect(page.getByRole("heading", { name: es["preferences.title"] })).toBeVisible();

    const stored = await page.evaluate(() => window.localStorage.getItem("mailcubby:locale"));
    expect(stored).toBe('"es"');

    // Reload and verify Spanish persists without flash
    await page.reload();
    await expect(page.locator("html")).toHaveAttribute("lang", "es");
    await expect(page.getByRole("heading", { name: es["preferences.title"] })).toBeVisible();
    await expect(page.getByLabel(es["language.selectAria"])).toHaveValue("es");

    // Switch back to Auto (Browser)
    await page.getByLabel(es["language.selectAria"]).selectOption("auto");
    await expect(page.locator("html")).toHaveAttribute("lang", "en");
    const cleared = await page.evaluate(() => window.localStorage.getItem("mailcubby:locale"));
    expect(cleared).toBeNull();
  });

  test("switches language from the header menu and command palette", async ({ page }) => {
    await page.goto("/");

    // Open local-mode preferences menu in the header and switch to French
    const trigger = page.getByRole("button", { name: /Preferences menu/ });
    await trigger.click();
    await page.getByRole("menuitem", { name: /Language/ }).click();
    await page.getByRole("menuitemradio", { name: "Français" }).click();

    await expect(page.locator("html")).toHaveAttribute("lang", "fr");
    await expect(page.getByRole("heading", { name: fr["projects.home.title"] })).toBeVisible();

    // Switch to German via Command Palette (Mod+K)
    await page.keyboard.press("ControlOrMeta+k");
    const combobox = page.getByRole("combobox");
    await expect(combobox).toBeVisible();
    await combobox.fill("Deutsch");
    await page.getByRole("option", { name: /Deutsch/ }).click();

    await expect(page.locator("html")).toHaveAttribute("lang", "de");
    await expect(page.getByRole("heading", { name: de["projects.home.title"] })).toBeVisible();
  });
});
