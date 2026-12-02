import { createProjectViaAPI, expect, sendFixture, sendRawMail, test, uniqueSlug } from "./helpers";

test.describe("Phase 4b realtime, keyboard shortcuts, command palette, and focus", () => {
  test("incoming sendmail message appears live without reload and updates document title and favicon badge", async ({
    page,
  }) => {
    const project = await createProjectViaAPI("Realtime Shop", uniqueSlug("e2e-realtime"));
    await page.goto(`/p/${project.slug}`);

    await expect(page.getByText("Live connected")).toBeVisible();
    await expect(page).toHaveTitle(/Realtime Shop/);

    const favicon = page.locator('link[rel="icon"]');
    await expect(favicon).toHaveAttribute("href", "/favicon.svg");
    await expect(favicon).not.toHaveAttribute("data-unread-badge");

    await sendFixture("01_plain_text.eml", { user: project.slug });

    // Appears automatically via SSE without reloading.
    await expect(page.getByRole("option", { name: /Plain text greeting/ })).toBeVisible();
    await expect(page).toHaveTitle(/^\(1\) Realtime Shop/);
    await expect(favicon).toHaveAttribute("data-unread-badge", "1");
    await expect(favicon).toHaveAttribute("type", "image/png");
    const badgeOneHref = await favicon.getAttribute("href");
    expect(badgeOneHref).toMatch(/^data:image\/png;base64,/);

    await sendFixture("02_multipart_alternative.eml", { user: project.slug });
    await expect(page.getByRole("option", { name: /Order #1042 confirmed/ })).toBeVisible();
    await expect(page).toHaveTitle(/^\(2\) Realtime Shop/);
    await expect(favicon).toHaveAttribute("data-unread-badge", "2");
    const badgeTwoHref = await favicon.getAttribute("href");
    expect(badgeTwoHref).toMatch(/^data:image\/png;base64,/);
    expect(badgeTwoHref).not.toBe(badgeOneHref);

    // Opening a message marks it read and decrements the favicon badge.
    await page.getByRole("option", { name: /Order #1042 confirmed/ }).click();
    await expect(page).toHaveTitle(/^\(1\) Realtime Shop/);
    await expect(favicon).toHaveAttribute("data-unread-badge", "1");

    // Client-side SPA navigation (g p) hands off to Projects home with the aggregate unread badge.
    await page.keyboard.press("g");
    await page.keyboard.press("p");
    await expect(page).toHaveURL(/\/$/);
    await expect(page.getByRole("heading", { name: "Projects" })).toBeVisible();
    await expect(favicon).toHaveAttribute("data-unread-badge", /^(?:[1-9]\d*|99\+)$/);

    // Client-side SPA navigation (g a) to Preferences unmounts the badge hook and restores /favicon.svg.
    await page.keyboard.press("g");
    await page.keyboard.press("a");
    await expect(page).toHaveURL(/\/account\/preferences$/);
    await expect(page.getByRole("heading", { name: "Preferences" })).toBeVisible();
    await expect(favicon).toHaveAttribute("href", "/favicon.svg");
    await expect(favicon).toHaveAttribute("type", "image/svg+xml");
    await expect(favicon).not.toHaveAttribute("data-unread-badge");

    // Returning via SPA navigation and reading the remaining unread message restores /favicon.svg live (1 -> 0).
    await page.goBack();
    await expect(page).toHaveURL(/\/$/);
    await page.getByRole("link", { name: new RegExp(project.slug) }).click();
    await expect(page).toHaveURL(new RegExp(`/p/${project.slug}$`));
    await expect(favicon).toHaveAttribute("data-unread-badge", "1");
    await page.getByRole("option", { name: /Plain text greeting/ }).click();
    await expect(page).toHaveTitle(/^Realtime Shop/);
    await expect(favicon).toHaveAttribute("href", "/favicon.svg");
    await expect(favicon).toHaveAttribute("type", "image/svg+xml");
    await expect(favicon).not.toHaveAttribute("data-unread-badge");
  });

  test("burst of live SSE arrivals preserves virtualized row heights without overlap", async ({
    page,
  }) => {
    const project = await createProjectViaAPI("Burst Layout", uniqueSlug("e2e-burst-layout"));
    await page.goto(`/p/${project.slug}`);

    await expect(page.getByText("Live connected")).toBeVisible();

    // Alternate messages with and without body snippets so rows have distinct real heights
    // as each new SSE arrival prepends at index 0.
    const count = 6;
    for (let i = 1; i <= count; i += 1) {
      const body =
        i % 2 === 1
          ? `Snippet line for burst message #${i} with extra text to populate the preview row.\r\n`
          : "";
      const raw = [
        `From: Sender ${i} <sender${i}@example.test>`,
        "To: recipient@example.test",
        `Subject: Burst message #${i}`,
        "MIME-Version: 1.0",
        "Content-Type: text/plain; charset=utf-8",
        "",
        body,
      ].join("\r\n");
      await sendRawMail(raw, { user: project.slug });
      await expect(
        page.getByRole("option", { name: new RegExp(`Burst message #${i}`) }),
      ).toBeVisible();
    }

    const rows = page.getByRole("option");
    await expect(rows).toHaveCount(count);

    // Wait for virtualizer measurements to settle, then verify consecutive rows are flush
    // (no overlap and no mis-keyed height gaps).
    await expect
      .poll(async () => {
        const rects = await rows.evaluateAll((elements) =>
          elements
            .map((el) => {
              const rect = el.getBoundingClientRect();
              return {
                index: Number(el.getAttribute("data-index")),
                top: rect.top,
                bottom: rect.bottom,
                height: rect.height,
              };
            })
            .sort((a, b) => a.index - b.index),
        );
        if (rects.length !== count) {
          return false;
        }
        for (let i = 0; i < rects.length; i += 1) {
          const curr = rects[i];
          if (!curr || curr.height <= 0) {
            return false;
          }
          if (i > 0) {
            const prev = rects[i - 1];
            if (!prev || Math.abs(curr.top - prev.bottom) > 1.5) {
              return false;
            }
          }
        }
        return true;
      })
      .toBe(true);
  });

  test("j/k navigation, 1-7 tab switching, e delete with undo, Cmd/Ctrl+K palette, and ? help", async ({
    page,
  }) => {
    const mainProject = await createProjectViaAPI("Keyboard Main", uniqueSlug("e2e-kb-main"));
    const otherProject = await createProjectViaAPI("Palette Target", uniqueSlug("e2e-kb-target"));

    // Send 3 messages; 04_multipart_related_cid is sent last so it sits at index 0 (newest).
    await sendFixture("01_plain_text.eml", { user: mainProject.slug });
    await sendFixture("02_multipart_alternative.eml", { user: mainProject.slug });
    await sendFixture("04_multipart_related_cid.eml", { user: mainProject.slug });

    await page.goto(`/p/${mainProject.slug}`);
    await expect(page.getByRole("option", { name: /Inline CID logo preview/ })).toBeVisible();
    await expect(page.getByRole("option", { name: /Order #1042 confirmed/ })).toBeVisible();

    // j selects and opens first message; j again moves to second; k moves back to first.
    await page.keyboard.press("j");
    await expect(page.getByRole("heading", { name: "Inline CID logo preview" })).toBeVisible();

    await page.keyboard.press("j");
    await expect(page.getByRole("heading", { name: "Order #1042 confirmed" })).toBeVisible();

    await page.keyboard.press("k");
    await expect(page.getByRole("heading", { name: "Inline CID logo preview" })).toBeVisible();

    // 1 to 7 switch message tabs.
    const tabExpectations: ReadonlyArray<[string, string]> = [
      ["2", "Text"],
      ["3", "HTML source"],
      ["4", "Headers"],
      ["5", "Raw"],
      ["6", "Attachments"],
      ["7", "Tech"],
      ["1", "Preview"],
    ];
    for (const [key, tabLabel] of tabExpectations) {
      await page.keyboard.press(key);
      await expect(page.getByRole("tab", { name: new RegExp(`^${tabLabel}`) })).toHaveAttribute(
        "aria-selected",
        "true",
      );
    }

    // e deletes optimistically and the Undo toast restores the row.
    await page.keyboard.press("e");
    await expect(page.getByRole("option", { name: /Inline CID logo preview/ })).toHaveCount(0);
    const undoButton = page.getByRole("button", { name: "Undo" });
    await expect(undoButton).toBeVisible();
    await undoButton.click();
    await expect(page.getByRole("option", { name: /Inline CID logo preview/ })).toBeVisible();

    // ? opens keyboard shortcuts help overlay; Escape closes it.
    await page.keyboard.press("?");
    const helpDialog = page.locator("dialog[open]");
    await expect(helpDialog).toBeVisible();
    await expect(helpDialog.getByRole("heading", { name: "Keyboard shortcuts" })).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(helpDialog).toHaveCount(0);

    // Cmd/Ctrl+K opens command palette and navigates to another project.
    await page.keyboard.press("Control+k");
    const paletteInput = page.getByRole("combobox", {
      name: "Search projects, messages, and actions",
    });
    await expect(paletteInput).toBeVisible();
    await paletteInput.fill(otherProject.slug);
    await page.keyboard.press("Enter");
    await expect(page).toHaveURL(new RegExp(`/p/${otherProject.slug}$`));

    // g a navigates to /account/preferences where single-key shortcuts can be toggled.
    await page.keyboard.press("g");
    await page.keyboard.press("a");
    await expect(page).toHaveURL(/\/account\/preferences$/);
    await expect(page.getByRole("heading", { name: "Preferences" })).toBeVisible();
  });

  test("keyboard-only walkthrough reaches inbox controls with visible focus indicators", async ({
    page,
  }) => {
    const project = await createProjectViaAPI("Focus Walkthrough", uniqueSlug("e2e-focus"));
    await sendFixture("04_multipart_related_cid.eml", { user: project.slug });

    await page.goto(`/p/${project.slug}`);
    const row = page.getByRole("option", { name: /Inline CID logo preview/ });
    await expect(row).toBeVisible();
    await row.click();
    await expect(page.getByRole("heading", { name: "Inline CID logo preview" })).toBeVisible();

    // Start from the first interactive control in the header and Tab across all inbox regions.
    await page.locator("header a").first().focus();

    const visitedLabels: string[] = [];
    const seenRegions = new Set<string>();

    for (let step = 0; step < 45; step += 1) {
      await page.keyboard.press("Tab");
      const info = await page.evaluate(() => {
        const el = document.activeElement as HTMLElement | null;
        if (!el || el === document.body) {
          return null;
        }
        const style = window.getComputedStyle(el);
        const outlineVisible =
          style.outlineStyle !== "none" && Number.parseFloat(style.outlineWidth || "0") > 0;
        const shadowVisible = style.boxShadow !== "none" && style.boxShadow !== "";
        const label =
          el.getAttribute("aria-label") ||
          el.textContent?.trim().slice(0, 40) ||
          el.tagName.toLowerCase();
        const region = el.closest('article[aria-label="Message viewer"]')
          ? "viewer"
          : el.closest('section[aria-label="Message list"]')
            ? "list"
            : el.closest("aside")
              ? "sidebar"
              : el.closest("header")
                ? "header"
                : "other";
        return {
          tag: el.tagName.toLowerCase(),
          label,
          region,
          outlineStyle: style.outlineStyle,
          outlineWidth: style.outlineWidth,
          boxShadow: style.boxShadow,
          hasIndicator: outlineVisible || shadowVisible,
        };
      });

      if (!info) {
        continue;
      }

      // Skip iframes themselves (browser-managed frame focus), assert indicator on every app control.
      if (info.tag !== "iframe") {
        expect(
          info.hasIndicator,
          `Focused <${info.tag}> (${info.label}) lacks visible focus indicator (outlineStyle=${info.outlineStyle}, boxShadow=${info.boxShadow})`,
        ).toBe(true);
      }

      visitedLabels.push(info.label);
      seenRegions.add(info.region);
    }

    expect(seenRegions.has("header")).toBe(true);
    expect(seenRegions.has("sidebar")).toBe(true);
    expect(seenRegions.has("list")).toBe(true);
    expect(seenRegions.has("viewer")).toBe(true);

    // Shift+Tab moves focus backward and retains visible focus indicator.
    await page.keyboard.press("Shift+Tab");
    const backInfo = await page.evaluate(() => {
      const el = document.activeElement as HTMLElement | null;
      if (!el || el === document.body) {
        return null;
      }
      const style = window.getComputedStyle(el);
      return {
        outlineStyle: style.outlineStyle,
        boxShadow: style.boxShadow,
      };
    });
    expect(backInfo).not.toBeNull();
    expect(backInfo?.outlineStyle !== "none" || backInfo?.boxShadow !== "none").toBe(true);

    // Activate Keyboard shortcuts button via keyboard Enter, then dismiss with Escape.
    const shortcutsBtn = page.getByRole("button", { name: "Keyboard shortcuts" });
    await shortcutsBtn.focus();
    await page.keyboard.press("Enter");
    await expect(page.locator("dialog[open]")).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(page.locator("dialog[open]")).toHaveCount(0);
    await expect(shortcutsBtn).toBeFocused();
  });
});
