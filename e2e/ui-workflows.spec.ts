import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Dialog, type Page } from "@playwright/test";
import { randomUUID } from "crypto";
import { sealData } from "iron-session";
import sharp from "sharp";
import { prisma } from "@/lib/db";

/** Answers the app's own confirmation dialog, which replaced window.confirm(). */
async function answerConfirm(page: Page, accept: boolean) {
  const dialog = page.getByRole("dialog").last();
  await expect(dialog).toBeVisible();
  await (accept
    ? dialog.getByRole("button").last()
    : dialog.getByRole("button", { name: "Cancel", exact: true })
  ).click();
  await expect(dialog).toBeHidden();
}

const adminUsername = process.env.E2E_ADMIN_USERNAME ?? process.env.ADMIN_USERNAME;
const adminPassword = process.env.E2E_ADMIN_PASSWORD ?? process.env.ADMIN_PASSWORD;
const userUsername = process.env.E2E_USER_USERNAME;
const userPassword = process.env.E2E_USER_PASSWORD;
const sessionSecret = process.env.E2E_SESSION_SECRET ?? process.env.SESSION_SECRET;
const allowMutations = process.env.E2E_ALLOW_MUTATIONS === "1";

async function signIn(page: Page, username: string, password: string) {
  // Callers may have cleared cookies; stay on the classic site these tests cover.
  await page.context().addCookies([
    { name: "site_mode", value: "classic", url: process.env.PLAYWRIGHT_BASE_URL ?? "http://127.0.0.1:3000" }
  ]);
  await page.goto("/en/login");
  await page.getByLabel("Username").fill(username);
  await page.getByLabel("Password").fill(password);
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page).toHaveURL(/\/en\/(dashboard|admin)(?:\/|$)/);
}

test("entry pages open the new site unless the visitor chose classic @desktop-only", async ({ browser, baseURL }) => {
  const fresh = await browser.newContext({ baseURL, storageState: { cookies: [], origins: [] } });
  try {
    for (const [path, target] of [["/en", "/en/3d"], ["/en/login", "/en/3d/login"], ["/en/dashboard", "/en/3d/studio"]]) {
      const response = await fresh.request.get(path, { maxRedirects: 0 });
      expect(response.status(), path).toBe(307);
      expect(new URL(response.headers().location!, baseURL).pathname, path).toBe(target);
    }
    // Crawlers keep the canonical classic pages.
    expect((await fresh.request.get("/en", { maxRedirects: 0, headers: { "user-agent": "Googlebot/2.1" } })).status()).toBe(200);
    await fresh.addCookies([{ name: "site_mode", value: "classic", url: baseURL! }]);
    expect((await fresh.request.get("/en", { maxRedirects: 0 })).status()).toBe(200);
  } finally {
    await fresh.close();
  }
});

async function openAdminDashboard(page: Page) {
  await page.goto("/en/dashboard");
  if (new URL(page.url()).pathname.endsWith("/login")) {
    await signIn(page, adminUsername!, adminPassword!);
  }
}

async function createPublishedGallery(page: Page, title: string, slug: string) {
  await page.goto("/en/dashboard/events/new");
  await page.getByLabel("Title (English)").fill(title);
  const next = new Date();
  next.setMonth(next.getMonth() + 1, 15);
  const day = `${next.getFullYear()}-${String(next.getMonth() + 1).padStart(2, "0")}-15`;
  await page.getByRole("button", { name: "Next month" }).click();
  await page.getByRole("button", { name: day, exact: true }).click();
  await page.getByRole("button", { name: "Create", exact: true }).click();
  await page.waitForURL(/\/dashboard\/bookings\/(?!new$)[^/]+$/);
  const bookingId = new URL(page.url()).pathname.split("/").at(-1)!;
  await page.getByRole("link", { name: "Gallery", exact: true }).click();
  await page.waitForURL(/\/dashboard\/events\/(?!new$)[^/]+$/);
  await expect(page.getByRole("checkbox", { name: /Published/ })).not.toBeChecked();
  await page.getByLabel("URL slug").fill(slug);
  await page.getByRole("checkbox", { name: /Published/ }).check();
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect(page.getByRole("link", { name: "View public page" })).toHaveAttribute("href", new RegExp(`/gallery/${slug}$`));
  return bookingId;
}

async function expectNoSeriousAccessibilityViolations(page: Page) {
  const results = await new AxeBuilder({ page })
    .withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"])
    .analyze();
  const serious = results.violations.filter(
    (violation) => violation.impact === "critical" || violation.impact === "serious"
  );
  expect(serious, JSON.stringify(serious, null, 2)).toEqual([]);
}

test.describe("role-aware management shell", () => {
  test.skip(!adminUsername || !adminPassword, "Set E2E_ADMIN_USERNAME and E2E_ADMIN_PASSWORD.");

  test("administrator can switch workspaces and sees route-aware navigation", async ({ page }, testInfo) => {
    test.skip(testInfo.project.name !== "desktop-1280", "Desktop navigation assertion.");
    await openAdminDashboard(page);
    await expect(page.getByRole("link", { name: "Overview", exact: true })).toHaveAttribute(
      "aria-current",
      "page"
    );
    await expect(page.getByRole("link", { name: "My storage", exact: true })).toBeVisible();

    await page.getByRole("link", { name: "Platform admin", exact: true }).click();
    await expect(page).toHaveURL(/\/en\/admin$/);
    await expect(page.getByRole("link", { name: "Accounts", exact: true })).toHaveAttribute(
      "aria-current",
      "page"
    );
    await expect(page.getByRole("link", { name: "Storage plans", exact: true })).toBeVisible();
    await expect(page.getByRole("link", { name: "Platform health", exact: true })).toBeVisible();
    await expectNoSeriousAccessibilityViolations(page);
  });

  test("mobile shell uses a drawer and profile menu", async ({ page }, testInfo) => {
    test.skip(testInfo.project.name === "desktop-1280", "Compact-shell assertion.");
    await openAdminDashboard(page);
    await page.getByRole("button", { name: "Menu" }).click();
    const drawer = page.getByRole("dialog", { name: "Menu" });
    await expect(drawer).toBeVisible();
    await expect(drawer.getByRole("link", { name: "Events", exact: true })).toBeVisible();
    await expect(drawer.getByRole("link", { name: "Events", exact: true })).toHaveAttribute("href", "/en/dashboard/events");
    await drawer.getByRole("button", { name: "Close" }).click();

    await page.getByRole("button", { name: "Account" }).click();
    const profileMenu = page.getByRole("dialog", { name: "Account" });
    await expect(profileMenu.getByRole("link", { name: "View site" })).toBeVisible();
    await expect(profileMenu.getByText("Language", { exact: true })).toBeVisible();
    await expect(profileMenu.getByRole("button", { name: "Log out" })).toBeVisible();

    await page.goto("/en/admin");
    await expect(page.locator("main table")).toBeHidden();
    await expect(page.locator("main ul > li").first()).toBeVisible();

    await page.goto("/en/admin/tiers");
    const firstTier = page.locator("tbody tr").first();
    await expect(firstTier.getByLabel("Tier name")).toBeVisible();
    await expect(firstTier.getByLabel("Storage limit")).toBeVisible();
    const saveTier = firstTier.getByRole("button", { name: "Save", exact: true });
    await expect(saveTier).toBeVisible();
    const bounds = await saveTier.boundingBox();
    expect(bounds!.x + bounds!.width).toBeLessThanOrEqual(page.viewportSize()!.width);
  });

  test("regular user sees only their site workspace", async ({ page, context }, testInfo) => {
    test.skip(testInfo.project.name !== "desktop-1280", "Desktop role assertion.");
    if (userUsername && userPassword) {
      await context.clearCookies();
      await signIn(page, userUsername, userPassword);
    } else {
      test.skip(!sessionSecret, "Set user credentials or E2E_SESSION_SECRET for a read-only session fixture.");
      await openAdminDashboard(page);
      await page.goto("/en/admin");
      const accountLinks = page.locator('main a[href*="/admin/accounts/"]');
      const accountHrefs = Array.from(
        new Set((await accountLinks.evaluateAll((links) => links.map((link) => link.getAttribute("href")))).filter(Boolean))
      );
      test.skip(accountHrefs.length < 2, "A regular-user account fixture is required.");
      const href = accountHrefs[1];
      const userId = href?.split("/").pop();
      test.skip(!userId, "Could not resolve a regular-user account fixture.");
      const session = await sealData(
        { userId },
        { password: sessionSecret!, ttl: 60 * 60 }
      );
      const origin = new URL(page.url()).origin;
      await context.clearCookies();
      await context.addCookies([
        { name: "site_mode", value: "classic", url: origin },
        {
          name: "session",
          value: session,
          url: origin,
          httpOnly: true,
          sameSite: "Lax"
        }
      ]);
      await page.goto("/en/dashboard");
      await expect(page).toHaveURL(/\/en\/dashboard$/);
    }
    await expect(page.getByRole("link", { name: "Overview", exact: true })).toBeVisible();
    await expect(page.getByRole("link", { name: "Platform admin", exact: true })).toHaveCount(0);
    await expect(page.getByRole("link", { name: "My storage", exact: true })).toBeVisible();
  });
});

test.describe("locale and theme compatibility", () => {
  test.skip(!adminUsername || !adminPassword, "Set E2E_ADMIN_USERNAME and E2E_ADMIN_PASSWORD.");

  test("English and Chinese settings render in light and dark themes", async ({ page }, testInfo) => {
    test.skip(testInfo.project.name !== "desktop-1280", "Run the locale/theme matrix once.");
    await openAdminDashboard(page);
    for (const theme of ["light", "dark"] as const) {
      await page.evaluate((value) => localStorage.setItem("theme", value), theme);
      await page.goto("/en/dashboard/settings?section=appearance");
      await expect(page.locator("html")).toHaveClass(new RegExp(theme));
      await expect(page.getByRole("heading", { name: "Site settings" })).toBeVisible();

      await page.locator("aside").getByRole("link", { name: "中文" }).click();
      await expect(page).toHaveURL(/\/zh\/dashboard\/settings\?section=appearance$/);
      await expect(page.locator("html")).toHaveClass(new RegExp(theme));
      await expect(page.getByRole("heading", { name: "网站设置" })).toBeVisible();
      await expect.poll(() => page.evaluate(() => localStorage.getItem("theme"))).toBe(theme);

      await page.locator("aside").getByRole("link", { name: "English" }).click();
      await expect(page).toHaveURL(/\/en\/dashboard\/settings\?section=appearance$/);
      await expect(page.locator("html")).toHaveClass(new RegExp(theme));
      await expect(page.getByRole("heading", { name: "Site settings" })).toBeVisible();
    }

    await page.goto("/en/dashboard/settings?section=features#lottery");
    await page
      .locator("aside")
      .getByRole("link", { name: "中文" })
      .click();
    await expect(page).toHaveURL(
      /\/zh\/dashboard\/settings\?section=features#lottery$/
    );
  });

  test("site background previews immediately and confirms when saved", async ({
    page
  }, testInfo) => {
    test.skip(testInfo.project.name !== "desktop-1280", "Run the upload-state assertion once.");
    await openAdminDashboard(page);
    await page.goto("/en/dashboard/settings?section=appearance");

    let releaseUpload!: () => void;
    const uploadGate = new Promise<void>((resolve) => {
      releaseUpload = resolve;
    });
    await page.route("**/api/admin/site-image", async (route) => {
      await uploadGate;
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          token: "bge2etest",
          url: "/api/site/bge2etest.webp"
        })
      });
    });

    const backgroundSection = page
      .getByRole("heading", { name: "Background image", exact: true })
      .locator("xpath=ancestor::details[1]");
    const image = await sharp({
      create: {
        width: 24,
        height: 16,
        channels: 3,
        background: { r: 118, g: 83, b: 61 }
      }
    })
      .png()
      .toBuffer();

    await backgroundSection.locator('input[type="file"]').setInputFiles({
      name: "background.png",
      mimeType: "image/png",
      buffer: image
    });
    await expect(
      backgroundSection.getByText("Processing and saving image…", {
        exact: true
      })
    ).toBeVisible();
    await expect(backgroundSection.locator("img")).toHaveAttribute(
      "src",
      /^blob:/
    );

    releaseUpload();
    await expect(
      backgroundSection.getByRole("status").filter({
        hasText: "Image uploaded and saved."
      })
    ).toBeVisible();
    await expect(backgroundSection.locator("img")).toHaveAttribute(
      "src",
      "/api/site/bge2etest.webp"
    );
  });

  test("generated light and dark site palettes remain accessible and can be undone", async ({
    page
  }, testInfo) => {
    test.skip(testInfo.project.name !== "desktop-1280", "Run the palette assertion once.");
    await openAdminDashboard(page);
    await page.goto("/en/dashboard/settings?section=appearance");

    const paletteMode = page.getByRole("group", {
      name: "Choose palette mode"
    });
    for (const mode of ["Light", "Dark"]) {
      await paletteMode.getByRole("button", { name: mode, exact: true }).click();
      const fields = [
        page.getByLabel("Background color hex value"),
        page.getByLabel("Panel background hex value"),
        page.getByLabel("Field background hex value"),
        page.getByLabel("Text color hex value"),
        page.getByLabel("Theme accent hex value")
      ];
      const originalValues = await Promise.all(
        fields.map((field) => field.inputValue())
      );

      await page.getByRole("button", { name: "Generate palette" }).click();
      for (const field of fields) {
        await expect(field).toHaveValue(/^#[0-9a-f]{6}$/);
      }
      const contrast = page.getByText(/^Minimum text contrast /);
      await expect(contrast).toBeVisible();
      const ratio = Number.parseFloat(
        (await contrast.innerText()).match(/[\d.]+/)?.[0] ?? "0"
      );
      expect(ratio).toBeGreaterThanOrEqual(7);
      await expect(
        page.getByText("Excellent contrast", { exact: true })
      ).toBeVisible();
      await expect(
        page.getByRole("button", { name: "Save", exact: true })
      ).toBeEnabled();

      await page
        .getByRole("button", { name: "Undo generated palette", exact: true })
        .click();
      for (let index = 0; index < fields.length; index += 1) {
        await expect(fields[index]).toHaveValue(originalValues[index]);
      }
      await expect(
        page.getByRole("button", {
          name: "Undo generated palette",
          exact: true
        })
      ).toHaveCount(0);
      await expect(
        page.getByRole("button", { name: "Save", exact: true })
      ).toHaveCount(0);
    }
  });
});

test.describe.serial("management workflows", () => {
  test.skip(!adminUsername || !adminPassword, "Set E2E_ADMIN_USERNAME and E2E_ADMIN_PASSWORD.");
  test.skip(!allowMutations, "Set E2E_ALLOW_MUTATIONS=1 and use a disposable database.");

  test.beforeEach(async ({ page }) => {
    await openAdminDashboard(page);
  });

  test.beforeEach(async ({}, testInfo) => {
    test.skip(testInfo.project.name !== "desktop-1280", "Mutating workflows run once.");
  });

  test("settings section saves and profile display name remains editable", async ({ page }) => {
    await page.goto("/en/dashboard/settings?section=appearance");
    const title = page.getByLabel("Site title (English)");
    const originalTitle = await title.inputValue();
    const temporaryTitle = `E2E ${Date.now()}`;
    await title.fill(temporaryTitle);
    await expect(page.getByText("Unsaved changes")).toBeVisible();
    page.once("dialog", (dialog) => dialog.dismiss());
    await page.getByRole("link", { name: "Homepage", exact: true }).click();
    await expect(page).toHaveURL(/section=appearance/);
    await page.getByRole("button", { name: "Save", exact: true }).click();
    await expect(page.getByRole("status").filter({ hasText: /^Saved$/ })).toBeVisible();
    await expect(page).toHaveTitle(temporaryTitle);
    await title.fill(originalTitle);
    await page.getByRole("button", { name: "Save", exact: true }).click();
    await expect(page).toHaveTitle(
      originalTitle || "Pinhaoshe Photographer Platform"
    );

    await page.getByRole("link", { name: "Profile & security" }).click();
    await expect(page).toHaveURL(/section=profile/);
    await expect(page.getByLabel("Username")).toHaveAttribute("readonly", "");
    const displayName = page.getByLabel("Display name");
    const originalDisplayName = await displayName.inputValue();
    await displayName.fill(`${originalDisplayName || adminUsername} E2E`);
    await page.getByRole("button", { name: "Save", exact: true }).click();
    await expect(page.getByRole("status").filter({ hasText: /^Saved$/ })).toBeVisible();
    await displayName.fill(originalDisplayName);
    await page.getByRole("button", { name: "Save", exact: true }).click();
  });

  test("dashboard appearance can match the public palette without theming platform admin", async ({ page }) => {
    await page.evaluate(() => localStorage.setItem("theme", "light"));
    await page.goto("/en/dashboard/settings?section=appearance");

    const platformMode = page.getByRole("radio", {
      name: /Platform default/
    });
    const matchMode = page.getByRole("radio", {
      name: /Match public site/
    });
    const originalMode = (await matchMode.isChecked())
      ? "MATCH_SITE"
      : "PLATFORM";

    const save = async () => {
      await page.getByRole("button", { name: "Save", exact: true }).click();
      await expect(
        page.getByRole("status").filter({ hasText: /^Saved$/ })
      ).toBeVisible();
    };

    try {
      // Matching is the default, so start from the platform look to see it switch.
      if (originalMode === "MATCH_SITE") {
        await platformMode.check();
        await save();
      }
      await matchMode.check();
      await save();
      const dashboardShell = page.locator(".site-dual-theme").first();
      await expect(dashboardShell).toBeVisible();
      await expect
        .poll(() =>
          dashboardShell.evaluate((element) =>
            getComputedStyle(element).getPropertyValue("--color-accent").trim()
          )
        )
        .not.toBe("");

      await page.goto("/en/admin");
      await expect(page.locator(".site-dual-theme")).toHaveCount(0);
    } finally {
      await page.goto("/en/dashboard/settings?section=appearance");
      // Save shows only with unsaved changes, so restore only on a change.
      const original = originalMode === "PLATFORM" ? platformMode : matchMode;
      if (!(await original.isChecked())) {
        await original.check();
        await save();
      }
    }
  });

  test("equipment QR labels and packing checklists work together", async ({ page, browser }) => {
    const suffix = Date.now();
    const categoryName = `E2E Cameras ${suffix}`;
    const brand = "E2E";
    const model = `Camera ${suffix}`;
    const equipmentName = `${brand} ${model}`;
    const checklistName = `E2E Shoot ${suffix}`;
    await page.goto("/en/dashboard/equipment");
    await page
      .getByRole("link", { name: "Equipment categories", exact: true })
      .click();
    await expect(page).toHaveURL(/\/dashboard\/equipment\/manage$/);

    const categoryPanel = page
      .getByRole("heading", { name: "Inventory categories", exact: true })
      .locator("..");
    await categoryPanel.getByLabel("Category name").fill(categoryName);
    await categoryPanel.getByRole("button", { name: "Create", exact: true }).click();
    const categoryRow = categoryPanel.locator("li").filter({ hasText: categoryName });
    await expect(categoryRow).toBeVisible();

    await page.getByRole("link", { name: "Add equipment", exact: true }).click();
    await expect(page).toHaveURL(/\/dashboard\/equipment\/new$/);
    const equipmentForm = page
      .getByRole("heading", { name: "Equipment details", exact: true })
      .locator("xpath=ancestor::section");
    await equipmentForm.getByLabel("Brand").fill(brand);
    await equipmentForm.getByLabel("Model").fill(model);
    await equipmentForm.getByLabel("Category").selectOption({ label: categoryName });
    await equipmentForm.locator('select[name="status"]').selectOption("MAINTENANCE");
    await equipmentForm.getByLabel("Status note").fill("Sensor inspection");
    await equipmentForm.getByLabel("Serial number or asset ID").fill(`ASSET-${suffix}`);
    await equipmentForm.getByLabel("Notes").fill("Disposable E2E inventory record");
    await equipmentForm.getByLabel("Photo (optional)").setInputFiles({
      name: "equipment.png",
      mimeType: "image/png",
      buffer: Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=", "base64")
    });
    await equipmentForm.getByRole("button", { name: "Add to inventory" }).click();
    await expect(page.getByRole("status").filter({ hasText: "Equipment added to inventory." })).toBeVisible();

    await page.getByRole("link", { name: /Back to equipment/ }).click();
    const categoryLink = page.getByRole("link").filter({ hasText: categoryName });
    await expect(categoryLink).toBeVisible();
    await categoryLink.click();
    await expect(page).toHaveURL(/category=/);
    await expect(page.locator("[data-equipment-grid] > li")).toHaveCount(1);
    const inventoryCard = page.locator("li").filter({
      has: page.getByRole("heading", { name: equipmentName, exact: true })
    });
    await expect(inventoryCard).toContainText(`ASSET-${suffix}`);
    await expect(inventoryCard).toContainText("Maintenance");
    await expect(inventoryCard).toContainText("Sensor inspection");
    const equipmentPhoto = inventoryCard.getByRole("img", { name: `Reference photo of ${equipmentName}` });
    await expect(equipmentPhoto).toBeVisible();
    await expect.poll(() => equipmentPhoto.evaluate((image) => (image as HTMLImageElement).naturalWidth)).toBeGreaterThan(0);
    const photoUrl = await equipmentPhoto.getAttribute("src");
    expect(photoUrl).toBeTruthy();
    const anonymousContext = await browser.newContext({ baseURL: new URL(page.url()).origin });
    try {
      const anonymousPhoto = await anonymousContext.request.get(photoUrl!);
      expect(anonymousPhoto.status()).toBe(404);
      const token = photoUrl!.split("/").at(-1)!;
      const publicSiteImage = await anonymousContext.request.get(`/api/site/${token}`);
      expect(publicSiteImage.status()).toBe(404);
    } finally {
      await anonymousContext.close();
    }
    await inventoryCard.getByRole("link", { name: "Edit", exact: true }).click();
    await expect(page).toHaveURL(/\/dashboard\/equipment\/[^/]+$/);
    await expect(page.getByRole("heading", { name: equipmentName, exact: true })).toBeVisible();
    await expect(page.locator('select[name="status"]')).toHaveValue("MAINTENANCE");
    await page.getByRole("link", { name: "Back to equipment", exact: true }).click();
    await page.getByRole("link", { name: /All equipment/ }).click();
    await inventoryCard.getByText("Show QR label", { exact: true }).click();
    await expect(
      inventoryCard.getByRole("img", {
        name: `Scannable QR code for ${equipmentName}`
      })
    ).toHaveAttribute("src", /^data:image\/png;base64,/);

    await expect(page.getByRole("heading", { name: "Create a checklist", exact: true })).toHaveCount(0);
    await page.goto("/en/dashboard/preparation/equipment");
    await page.getByText("Create a separate packing list", { exact: true }).click();
    const checklistForm = page
      .getByRole("heading", { name: "Create a checklist", exact: true })
      .locator("..");
    await checklistForm.getByLabel("Checklist name").fill(checklistName);
    await checklistForm.getByLabel("Notes").fill("E2E packing checklist");
    await checklistForm.getByRole("button", { name: "Create checklist" }).click();

    await expect(page).toHaveURL(/\/dashboard\/preparation\/equipment\/[^/]+$/);
    await expect(page.getByRole("heading", { name: checklistName, exact: true })).toBeVisible();
    await page.getByLabel("Filter by category").selectOption({ label: categoryName });
    await page.getByRole("checkbox", { name: new RegExp(`^${equipmentName}`) }).check();
    await page.getByRole("button", { name: "Add selected (1)", exact: true }).click();
    await page.getByRole("button", { name: "Broken", exact: true }).click();
    await expect(page.getByText("Event status: Broken", { exact: true })).toBeVisible();
    const checklistItem = page.locator('[data-equipment-status="BROKEN"]');
    await expect(checklistItem).toHaveAttribute("data-equipment-event-state", "BROKEN");
    await expect(checklistItem).toContainText(equipmentName);
    await expect(checklistItem).toHaveClass(/bg-danger-surface/);
    await expect(
      checklistItem.getByRole("checkbox", { name: new RegExp(`^${equipmentName}`) })
    ).toHaveCount(0);

    await page.getByRole("button", { name: "Delete checklist" }).click();
    await answerConfirm(page, true);
    await expect(page).toHaveURL(/\/dashboard\/preparation\/equipment$/);
    await expect(page.getByRole("heading", { name: checklistName, exact: true })).toHaveCount(0);
    await page.goto("/en/dashboard/equipment");
    await expect(inventoryCard).toContainText("Broken");
    await inventoryCard.getByRole("button", { name: "Delete", exact: true }).click();
    await answerConfirm(page, true);
    await expect(page.getByRole("heading", { name: equipmentName, exact: true })).toHaveCount(0);
    await page
      .getByRole("link", { name: "Equipment categories", exact: true })
      .click();
    await categoryRow.getByRole("button", { name: "Delete", exact: true }).click();
    await answerConfirm(page, true);
    await expect(categoryRow).toHaveCount(0);
  });

  test("disabled booking feature stays manageable and is clearly marked", async ({ page }) => {
    await page.goto("/en/dashboard/settings?section=features");
    const booking = page.getByRole("checkbox", { name: "Event booking" });
    const originallyEnabled = await booking.isChecked();
    if (!originallyEnabled) {
      await booking.check();
      await page.getByRole("button", { name: "Save", exact: true }).click();
    }
    await booking.uncheck();
    await page.getByRole("button", { name: "Save", exact: true }).click();
    await expect(
      page.getByRole("status").filter({ hasText: /^Saved$/ })
    ).toBeVisible();
    await page.goto("/en/dashboard/bookings");
    await expect(page.getByRole("status")).toContainText("Off hides the Booking nav link");
    await expect(page.getByRole("link", { name: "Events", exact: true })).toBeVisible();

    if (originallyEnabled) {
      await page.goto("/en/dashboard/settings?section=features");
      await page.getByRole("checkbox", { name: "Event booking" }).check();
      await page.getByRole("button", { name: "Save", exact: true }).click();
      await expect(
        page.getByRole("status").filter({ hasText: /^Saved$/ })
      ).toBeVisible();
    }
  });

  test("published album preview uses the owner gallery route", async ({ page }) => {
    const slug = `e2e-preview-${Date.now()}`;
    const bookingId = await createPublishedGallery(page, "E2E preview album", slug);
    const editUrl = page.url();
    const preview = page.getByRole("link", { name: "View public page" });
    await expect(preview).toHaveAttribute("href", new RegExp(`/u/[^/]+/gallery/${slug}$`));
    await preview.click();
    await expect(page).toHaveURL(new RegExp(`/en/u/[^/]+/gallery/${slug}$`));

    await page.goto(editUrl);
    await page.getByRole("button", { name: "Delete event" }).click();
    await answerConfirm(page, true);
    await expect(page).toHaveURL(/\/en\/dashboard\/events$/);
    await prisma.bookingEvent.delete({ where: { id: bookingId } });
  });

  test("registration notice delays a usable invite before showing the account form", async ({
    page,
    browser
  }) => {
    await page.goto("/en/admin/invites");

    const registrationNotice = page.locator("section").filter({
      has: page.getByRole("heading", {
        name: "Registration notice",
        exact: true
      })
    });
    const enabled = registrationNotice.getByRole("checkbox", {
      name: "Show this notice before registration"
    });
    const delay = registrationNotice.getByLabel("Continue delay (seconds)");
    const mode = registrationNotice.getByLabel("Notice behavior");
    const titleEn = registrationNotice.getByLabel("Notice title (English)");
    const titleZh = registrationNotice.getByLabel("Notice title (Chinese)");
    const bodyEn = registrationNotice.getByLabel("Notice or EULA (English)");
    const bodyZh = registrationNotice.getByLabel("Notice or EULA (Chinese)");
    const original = {
      enabled: await enabled.isChecked(),
      delay: await delay.inputValue(),
      mode: await mode.inputValue(),
      titleEn: await titleEn.inputValue(),
      titleZh: await titleZh.inputValue(),
      bodyEn: await bodyEn.inputValue(),
      bodyZh: await bodyZh.inputValue()
    };
    const inviteCode = randomUUID().replace(/-/g, "") + randomUUID().replace(/-/g, "");
    let guestContext: Awaited<ReturnType<typeof browser.newContext>> | null = null;

    try {
      await enabled.setChecked(true);
      await delay.fill("1");
      await mode.selectOption("consent");
      await titleEn.fill("E2E terms before registration");
      await bodyEn.fill("Please read this test notice before continuing.");
      await registrationNotice
        .getByRole("button", { name: "Save", exact: true })
        .click();
      await expect(
        registrationNotice.getByRole("status").filter({ hasText: /^Saved$/ })
      ).toBeVisible();

      const admin = await prisma.user.findUniqueOrThrow({
        where: { username: adminUsername! },
        select: { id: true }
      });
      await prisma.invite.create({
        data: {
          code: inviteCode,
          issuedById: admin.id,
          note: "E2E registration notice"
        }
      });
      const localInviteUrl = `${new URL(page.url()).origin}/en/register/${inviteCode}`;

      guestContext = await browser.newContext({
        storageState: { cookies: [], origins: [] }
      });
      const guest = await guestContext.newPage();
      await guest.goto(`${new URL(page.url()).origin}/en/register/not-a-real-invite`);
      await expect(
        guest.getByRole("heading", { name: "This invite link is not valid." })
      ).toBeVisible();
      await expect(guest.getByText("E2E terms before registration")).toHaveCount(0);

      await guest.goto(localInviteUrl);
      await expect(
        guest.getByRole("heading", { name: "E2E terms before registration" })
      ).toBeVisible();
      await expect(
        guest.getByText("Please read this test notice before continuing.")
      ).toBeVisible();
      const usernameInput = guest.locator('input[name="username"]');
      await expect(usernameInput).toHaveCount(0);
      const continueButton = guest.getByRole("button", {
        name: "Continue to registration"
      });
      await expect(continueButton).toBeDisabled();
      await expect(continueButton).toBeEnabled({ timeout: 3_000 });
      await continueButton.click();
      await expect(usernameInput).toBeVisible();
      await expect(usernameInput).toBeFocused();
      await expect(
        guest.getByRole("checkbox", {
          name: /I have read and agree to the registration notice/
        })
      ).toBeVisible();
    } finally {
      await guestContext?.close();
      await prisma.invite.deleteMany({ where: { code: inviteCode } });
      await page.goto("/en/admin/invites");
      await registrationNotice
        .getByRole("checkbox", { name: "Show this notice before registration" })
        .setChecked(original.enabled);
      await registrationNotice
        .getByLabel("Continue delay (seconds)")
        .fill(original.delay);
      await registrationNotice
        .getByLabel("Notice behavior")
        .selectOption(original.mode);
      await registrationNotice
        .getByLabel("Notice title (English)")
        .fill(original.titleEn);
      await registrationNotice
        .getByLabel("Notice title (Chinese)")
        .fill(original.titleZh);
      await registrationNotice
        .getByLabel("Notice or EULA (English)")
        .fill(original.bodyEn);
      await registrationNotice
        .getByLabel("Notice or EULA (Chinese)")
        .fill(original.bodyZh);
      await registrationNotice
        .getByRole("button", { name: "Save", exact: true })
        .click();
      await expect(
        registrationNotice.getByRole("status").filter({ hasText: /^Saved$/ })
      ).toBeVisible();
    }
  });

  test("photo wizard uploads, compresses, credits and publishes step by step", async ({ page }) => {
    const slug = `e2e-pending-photos-${Date.now()}`;
    const bookingId = await createPublishedGallery(page, "E2E pending photo queue", slug);
    const editUrl = page.url();

    // The edit page no longer hosts the uploader; the guided wizard does.
    await page.getByRole("link", { name: "Add photos" }).click();
    await page.waitForURL(/\/dashboard\/events\/[^/]+\/photos$/);

    const picker = page.locator('input[type="file"][accept*="image/jpeg"]');
    // The upload step no longer carries its own storage-quality selector; that
    // choice lives solely on the compression step now.
    await expect(page.getByLabel("Storage quality for the next selection")).toHaveCount(0);
    await expect(page.getByText("Maximum size per photo: 100 MB.")).toBeVisible();
    let forwardButton = page.getByRole("button", { name: "Choose photo size" });
    await expect(forwardButton).toBeEnabled();
    await forwardButton.click();
    await expect(page.locator("#wizard-upload-action")).toBeFocused();
    await expect(page.locator("#wizard-upload-action")).toHaveAttribute(
      "data-guidance-active",
      "true"
    );

    // The native picker can select any size, so the app must reject an
    // oversized file before it is added to the queue or sent to the server.
    await picker.evaluate((element) => {
      const oversized = new File(["not really large"], "oversized.jpg", {
        type: "image/jpeg"
      });
      Object.defineProperty(oversized, "size", {
        value: 100 * 1024 * 1024 + 1
      });
      const transfer = new DataTransfer();
      transfer.items.add(oversized);
      (element as HTMLInputElement).files = transfer.files;
      element.dispatchEvent(new Event("change", { bubbles: true }));
    });
    await expect(
      page.getByRole("alert").filter({
        hasText: "1 photo was not added because each photo must be 100 MB or smaller."
      })
    ).toBeVisible();
    await expect(page.getByText("No photos in the pending queue.")).toBeVisible();

    const png = Buffer.from(
      "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
      "base64"
    );

    await picker.setInputFiles({ name: "first.png", mimeType: "image/png", buffer: png });
    await expect(page.getByText("1 photo queued")).toBeVisible();
    // The upload settles fast (source + thumbnail) and compression is deferred
    // to the next step, so the file reads "Uploaded" as soon as the transfer
    // finishes — no waiting on Sharp — and the forward action unlocks immediately.
    await expect(page.getByText("Uploaded", { exact: true })).toHaveCount(1, { timeout: 15_000 });
    await expect(forwardButton).toBeEnabled();
    await expect(page.getByRole("progressbar", { name: "Total upload progress" })).toHaveAttribute(
      "aria-valuenow",
      "100"
    );
    await expect(page.getByRole("img", { name: "first.png" })).toBeVisible();

    // Opening the native picker again replaces its own FileList. The app queue
    // must retain the first server-backed pending photo and append this one.
    await picker.setInputFiles({ name: "second.png", mimeType: "image/png", buffer: png });
    await expect(page.getByText("2 photos queued")).toBeVisible();
    await expect(page.getByText("Uploaded", { exact: true })).toHaveCount(2, { timeout: 15_000 });
    await expect(page.getByRole("img", { name: "second.png" })).toBeVisible();
    await expect(page.getByRole("progressbar", { name: "Total upload progress" })).toHaveAttribute(
      "aria-valuenow",
      "100"
    );
    await expect(page.getByTestId("pending-photo-list")).toHaveCSS("overflow-y", "visible");

    // Windows may report TIFF as a generic binary file. The filename fallback
    // must still admit .tif/.tiff while Sharp validates the actual bytes.
    const tiff = await sharp({
      create: {
        width: 2,
        height: 2,
        channels: 3,
        background: { r: 30, g: 120, b: 70 }
      }
    })
      .tiff({ compression: "lzw" })
      .toBuffer();
    await picker.setInputFiles({
      name: "third.tiff",
      mimeType: "application/octet-stream",
      buffer: tiff
    });
    await expect(page.getByText("3 photos queued")).toBeVisible();
    await expect(page.getByText("Uploaded", { exact: true })).toHaveCount(3, { timeout: 15_000 });
    await expect(page.getByRole("img", { name: "third.tiff" })).toBeVisible();

    await page.reload();
    await expect(page.getByRole("img", { name: "first.png" })).toBeVisible();
    await expect(page.getByRole("img", { name: "second.png" })).toBeVisible();
    await expect(page.getByRole("img", { name: "third.tiff" })).toBeVisible();
    await expect(page.getByRole("progressbar", { name: "Total upload progress" })).toHaveAttribute(
      "aria-valuenow",
      "100"
    );

    await page
      .getByRole("button", { name: "Remove first.png from the pending upload queue" })
      .click();
    await answerConfirm(page, false);
    await expect(page.getByText("3 photos queued")).toBeVisible();
    await page
      .getByRole("button", { name: "Remove first.png from the pending upload queue" })
      .click();
    await answerConfirm(page, true);
    await expect(page.getByText("2 photos queued")).toBeVisible();
    await picker.setInputFiles({ name: "first.png", mimeType: "image/png", buffer: png });
    await expect(page.getByText("3 photos queued")).toBeVisible();
    await expect(page.getByText("Uploaded", { exact: true })).toHaveCount(3, { timeout: 15_000 });

    // Step 2 — compression: nothing is compressed until the user starts it.
    await expect(forwardButton).toBeEnabled();
    await forwardButton.click();
    forwardButton = page.getByRole("button", { name: "Continue to Credit" });
    const grid = page.getByTestId("wizard-photo-grid");
    await expect(grid.getByRole("button")).toHaveCount(3);

    // On entry every photo awaits a size. Clicking the forward action from the
    // bottom of a long batch must guide the user back to the required controls.
    await expect(grid.getByText("Awaiting size")).toHaveCount(3);
    await expect(page.getByText(/^Estimated total after publishing:/)).toBeVisible();
    await expect(forwardButton).toBeEnabled();
    await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight));
    await forwardButton.click();
    await expect(page.locator("#wizard-compression-actions")).toBeFocused();
    await expect(page.locator("#wizard-compression-actions")).toHaveAttribute(
      "data-guidance-active",
      "true"
    );

    // Advancing from the previous step selects every photo by default; compress
    // them all at Balanced (4096px) first, which starts the deferred encode.
    await expect(page.getByText("3 selected")).toBeVisible();
    await page.getByLabel("Compression size", { exact: true }).selectOption("balanced");
    await page.getByRole("button", { name: "Apply size to all (3)" }).click();
    await expect(grid.getByText(/^Balanced/)).toHaveCount(3, { timeout: 20_000 });
    await expect(page.getByText(/^Total size after publishing:/)).toBeVisible();

    // Then give the first photo a different size (Archive · 6000px) to prove
    // per-photo overrides still work after the initial compression.
    await page.getByRole("button", { name: "Clear selection" }).click();
    await grid.getByRole("button", { name: "Select first.png" }).click();
    await expect(page.getByText("1 selected")).toBeVisible();
    await page.getByLabel("Compression size", { exact: true }).selectOption("archive");
    await page.getByRole("button", { name: "Compress selected (1)" }).click();
    await expect(grid.getByText(/^Archive/)).toBeVisible({ timeout: 20_000 });
    await expect(grid.getByText(/^Balanced/)).toHaveCount(2);

    // Step 3 — credits: only the first photo gets one; the rest stay
    // uncredited on purpose. All photos start selected on entry.
    await forwardButton.click();
    forwardButton = page.getByRole("button", { name: "Review and publish" });
    await expect(page.getByText("3 selected")).toBeVisible();
    await page.getByRole("button", { name: "Clear selection" }).click();
    await page.getByRole("button", { name: "Select first.png" }).click();
    await page.locator('input[list="known-credits"]').fill("E2E credit");
    await page.getByRole("button", { name: "Apply to selected (1)" }).click();
    await expect(grid.getByText("E2E credit")).toBeVisible();
    await expect(grid.getByText("No credit")).toHaveCount(2);

    // Attach a searchable comment to the still-selected credited photo. The
    // note text deliberately shares no substring with the credit, so a search
    // that finds it proves the comment itself is indexed.
    await page.getByText("Optional comments", { exact: true }).click();
    await page.getByLabel("Comment (optional)").fill("E2E note about the shoot");
    await page
      .getByRole("button", { name: "Apply comment to selected (1)" })
      .click();
    await expect(grid.getByText("E2E note about the shoot")).toBeVisible();

    // The no-credit warning now appears on the credits step and must be
    // acknowledged before advancing to Confirm.
    await expect(
      page.getByText("2 photos have no credit and will be published without attribution.")
    ).toBeVisible();
    await expect(forwardButton).toBeEnabled();
    await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight));
    await forwardButton.click();
    await expect(page.locator("#wizard-uncredited-action")).toBeFocused();
    await expect(page.locator("#wizard-uncredited-action")).toHaveAttribute(
      "data-guidance-active",
      "true"
    );
    await page
      .getByRole("checkbox", { name: "Publish these photos without a credit" })
      .check();
    await expect(forwardButton).toBeEnabled();

    // Step 4 — confirm: album preview, totals and publish. The acknowledgement
    // was already given on the credits step, so publishing is ready.
    await forwardButton.click();
    await expect(page.getByText("Photos to publish")).toBeVisible();
    await expect(page.getByText("Total size after publishing")).toBeVisible();
    await expect(page.getByText("E2E credit — 1 photo")).toBeVisible();
    await expect(page.getByText("2 photos without credit")).toBeVisible();
    const publishButton = page.getByRole("button", { name: "Add 3 photos to album" });
    await expect(publishButton).toBeEnabled();
    const publishDialogTypes: string[] = [];
    const handlePublishDialog = async (dialog: Dialog) => {
      publishDialogTypes.push(dialog.type());
      await dialog.accept();
    };
    page.on("dialog", handlePublishDialog);
    try {
      await publishButton.click();

      // Publishing finalizes one PATCH per credit group (credited + uncredited)
      // and returns to the event's photo section.
      await page.waitForURL(/\/dashboard\/events\/[^/]+#photos$/);
    } finally {
      page.off("dialog", handlePublishDialog);
    }
    expect(publishDialogTypes).toEqual([]);
    await expect(
      page.getByRole("checkbox", { name: "Select", exact: true })
    ).toHaveCount(3);

    const firstPhotoCard = page
      .locator("#photos li")
      .filter({
        has: page.getByRole("checkbox", { name: "Select", exact: true })
      })
      .first();
    const attribution = firstPhotoCard.locator("details").first();
    const caption = attribution.locator('textarea[name="comment"]');
    const toggleAttribution = attribution.locator("summary");
    await expect(caption).toHaveCount(0);
    await toggleAttribution.click();
    const savedCaption = await caption.inputValue();
    await caption.fill("Unfinished caption");
    await toggleAttribution.click();
    await expect(caption).toBeHidden();
    await toggleAttribution.click();
    await expect(caption).toHaveValue("Unfinished caption");
    await caption.fill(savedCaption);
    await toggleAttribution.click();

    const displaySection = firstPhotoCard.locator("details").filter({
      has: page.getByText("Homepage & order", { exact: true })
    });
    await displaySection.locator("summary").click();
    const weightSelect = displaySection.getByLabel("Homepage photo size");
    const saveWeight = displaySection.getByRole("button", {
      name: "Save homepage size"
    });
    const initialWeight = await weightSelect.inputValue();
    const updatedWeight = initialWeight === "5" ? "4" : "5";
    await expect(saveWeight).toBeDisabled();
    await weightSelect.selectOption(updatedWeight);
    await expect(saveWeight).toBeEnabled();
    await expect(saveWeight).toHaveAttribute("data-dirty", "true");
    await expect(saveWeight).toHaveClass(/\bbg-accent\b/);
    await saveWeight.click();
    await expect(weightSelect).toHaveValue(updatedWeight);
    await expect(saveWeight).toBeDisabled();
    await expect(displaySection.getByRole("status")).toHaveText("Saved");

    await page.reload();
    const refreshedDisplaySection = page
      .locator("#photos li")
      .filter({
        has: page.getByRole("checkbox", { name: "Select", exact: true })
      })
      .first()
      .locator("details")
      .filter({ has: page.getByText("Homepage & order", { exact: true }) });
    await refreshedDisplaySection.locator("summary").click();
    await expect(
      refreshedDisplaySection.getByLabel("Homepage photo size")
    ).toHaveValue(updatedWeight);

    // Mark two photos as featured so the public homepage can verify that a
    // short row leaves unused space rather than repeating either photo.
    const managedPhotoCards = page
      .locator("#photos li")
      .filter({
        has: page.getByRole("checkbox", { name: "Select", exact: true })
      });
    for (let index = 0; index < 2; index += 1) {
      const display = managedPhotoCards
        .nth(index)
        .locator("details")
        .filter({ has: page.getByText("Homepage & order", { exact: true }) });
      if ((await display.getAttribute("open")) === null) {
        await display.locator("summary").click();
      }
      await display
        .getByRole("button", { name: "Show on homepage", exact: true })
        .click();
      await expect(
        display.getByRole("button", {
          name: "Remove from homepage",
          exact: true
        })
      ).toBeVisible();
    }

    // All three photos — including the two uncredited ones — reach the
    // public album.
    await page.getByRole("link", { name: "View public page" }).click();
    await expect(page).toHaveURL(new RegExp(`/en/u/[^/]+/gallery/${slug}$`));
    await expect(page.getByText("3 photos")).toBeVisible();
    await expect(page.getByText("E2E credit")).toBeAttached();

    // The comment shows under the credit on the enlarged photo …
    const ownerUsername = page.url().match(/\/u\/([^/]+)\/gallery\//)![1];
    await page.getByRole("img", { name: "E2E credit" }).click();
    await expect(page.getByText("E2E note about the shoot")).toBeVisible();
    await page.keyboard.press("Escape");

    // … and it is searchable from the homepage, even though the query matches
    // only the comment and not the credit.
    await page.goto(`/en/u/${ownerUsername}`);

    // The featured set is a static, uncropped horizontal row. Each selected
    // photo appears exactly once and the page itself never overflows.
    await page
      .getByRole("tab", { name: "E2E pending photo queue", exact: true })
      .click();
    const featuredStream = page.getByTestId("featured-photo-stream");
    await expect(featuredStream.getByTestId("featured-photo")).toHaveCount(2);
    await expect(featuredStream.getByTestId("featured-photo-image")).toHaveCount(
      2
    );
    await expect(featuredStream.locator("img")).toHaveCount(2);
    expect(
      await featuredStream.getByTestId("featured-photo-image").evaluateAll(
        (images) =>
          images.every(
            (image) => getComputedStyle(image).objectFit === "contain"
          )
      )
    ).toBe(true);
    expect(
      await featuredStream.evaluate(
        (stream) => getComputedStyle(stream).overflowX
      )
    ).toBe("auto");
    expect(
      await featuredStream.evaluate(
        (stream) => stream.scrollWidth === stream.clientWidth
      )
    ).toBe(true);
    expect(
      await page.evaluate(
        () =>
          document.documentElement.scrollWidth <=
          document.documentElement.clientWidth
      )
    ).toBe(true);
    for (const viewport of [
      { width: 768, height: 900 },
      { width: 375, height: 812 },
      { width: 320, height: 700 }
    ]) {
      await page.setViewportSize(viewport);
      expect(
        await page.evaluate(
          () =>
            document.documentElement.scrollWidth <=
            document.documentElement.clientWidth
        )
      ).toBe(true);
      await expect(featuredStream).toBeVisible();
    }
    await page.setViewportSize({ width: 1280, height: 800 });

    await page.getByRole("combobox").fill("E2E note about the shoot");
    await expect(
      page.getByRole("option").filter({ hasText: "E2E credit" })
    ).toBeVisible({ timeout: 10_000 });

    await page.goto(editUrl);
    await page.getByRole("button", { name: "Delete event" }).click();
    await answerConfirm(page, true);
    await expect(page).toHaveURL(/\/en\/dashboard\/events$/);
    await prisma.bookingEvent.delete({ where: { id: bookingId } });
  });

  test("first-login tutorial walks from the overview to the photo upload", async ({ page }) => {
    const title = `E2E tutorial event ${Date.now()}`;
    const tour = page.getByRole("dialog", { name: "Getting started tutorial" });

    // The seeded admin skipped the tour during global setup; bring it back.
    await page.getByRole("button", { name: "Show the getting-started tutorial again" }).click();
    await expect(tour).toBeVisible();
    await expect(tour).toContainText("Step 1 of 9");
    await expect(tour).toContainText("Welcome to your dashboard");
    await expect(tour).toBeFocused();
    await expect(page.locator('[data-tour-frame="overview"]')).toBeVisible();
    await expectNoSeriousAccessibilityViolations(page);

    try {
      // Next on a link step follows the highlighted link.
      await tour.getByRole("button", { name: "Next" }).click();
      await page.waitForURL(/\/en\/dashboard\/events$/);
      await expect(tour).toContainText("Step 2 of 9");
      await tour.getByRole("button", { name: "Next" }).click();
      await page.waitForURL(/\/en\/dashboard\/events\/new$/);
      await expect(tour).toContainText("Name the event");
      await expect(tour.getByRole("button", { name: "Back" })).toHaveCount(0);

      // An empty form cannot be walked past: Next waits for the title.
      await expect(tour.getByRole("button", { name: "Next" })).toBeDisabled();
      await expect(tour).toContainText("Enter a title in at least one language to continue.");
      await page.getByLabel("Title (English)").fill(title);
      await expect(tour.getByRole("button", { name: "Next" })).toBeEnabled();

      // Same-page steps advance without navigating and can go back.
      await tour.getByRole("button", { name: "Next" }).click();
      await expect(tour).toContainText("Pick the shoot days");
      await expect(tour.getByRole("button", { name: "Next" })).toBeDisabled();
      await expect(tour).toContainText("Select at least one day to continue.");
      await tour.getByRole("button", { name: "Back" }).click();
      await expect(tour).toContainText("Name the event");
      await expect(page.getByLabel("Title (English)")).toHaveValue(title);
      await expect(tour.getByRole("button", { name: "Next" })).toBeEnabled();
      await tour.getByRole("button", { name: "Next" }).click();
      const next = new Date();
      next.setMonth(next.getMonth() + 1, 15);
      const day = `${next.getFullYear()}-${String(next.getMonth() + 1).padStart(2, "0")}-15`;
      await page.getByRole("button", { name: "Next month" }).click();
      await page.getByRole("button", { name: day, exact: true }).click();
      await expect(tour.getByRole("button", { name: "Next" })).toBeEnabled();
      await tour.getByRole("button", { name: "Next" }).click();

      // The submit step cannot be pressed by the tour; only the form advances it.
      await expect(tour).toContainText("Step 5 of 9");
      await expect(tour).toContainText("Use the highlighted button to continue.");
      await expect(tour.getByRole("button", { name: "Next" })).toHaveCount(0);
      await page.getByRole("button", { name: "Create", exact: true }).click();
      await page.waitForURL(/\/dashboard\/bookings\/(?!new$)[^/]+$/);
      await expect(tour).toContainText("Your event is ready");

      await tour.getByRole("button", { name: "Next" }).click();
      await page.waitForURL(/\/dashboard\/events\/(?!new$)[^/]+$/);
      await expect(tour).toContainText("Step 7 of 9");
      await tour.getByRole("button", { name: "Next" }).click();
      await page.waitForURL(/\/dashboard\/events\/[^/]+\/photos$/);
      await expect(tour).toContainText("Choose your photos");
      await expect(page.locator('[data-tour-frame="upload"]')).toBeVisible();

      // Leaving the path hides the tour; coming back resumes at the same step.
      await page.goto("/en/dashboard/settings");
      await expect(tour).toHaveCount(0);
      await page.goBack();
      await page.waitForURL(/\/photos$/);
      await expect(tour).toContainText("Choose your photos");

      await tour.getByRole("button", { name: "Next" }).click();
      await expect(tour).toContainText("Step 9 of 9");
      await tour.getByRole("button", { name: "Finish tutorial" }).click();
      await expect(tour).toBeHidden();

      // Completion is stored on the account: a fresh document does not show it.
      await page.goto("/en/dashboard");
      await expect(tour).toHaveCount(0);
      await expect(
        page.getByRole("button", { name: "Show the getting-started tutorial again" })
      ).toBeVisible();
    } finally {
      await prisma.bookingEvent.deleteMany({ where: { titleEn: title } });
      await prisma.event.deleteMany({ where: { titleEn: title } });
    }
  });

  test("platform notification shows on the dashboard until dismissed", async ({ page }) => {
    const title = `E2E notice ${Date.now()}`;

    // Compose to all accounts (the default audience).
    await page.goto("/en/admin/notifications");
    await page.getByLabel("Title (English)").fill(title);
    await page.getByLabel("Message (English)").fill("E2E notification body");
    const emailChoice = page.getByRole("checkbox", {
      name: "Also send by email"
    });
    await expect(emailChoice).toBeChecked();
    await emailChoice.uncheck();
    await page.getByRole("button", { name: "Send notification" }).click();
    await expect(
      page.getByRole("status").filter({ hasText: "Notification sent." })
    ).toBeVisible();
    const sentItem = page.locator("li").filter({ hasText: title });
    await expect(sentItem.getByText("In-app only", { exact: true })).toBeVisible();
    await expect(emailChoice).toBeChecked();
    await expect(sentItem.getByTestId("dismissed-count")).toHaveText(
      /Dismissed by 0 of \d+/
    );

    // The banner greets the recipient in their management area.
    await page.goto("/en/dashboard");
    const notice = page
      .locator('[data-testid="platform-notices"] section')
      .filter({ hasText: title });
    await expect(notice).toBeVisible();
    await expect(notice.getByText("E2E notification body")).toBeVisible();

    // Dismissing is per user and durable across reloads.
    await notice.getByRole("button", { name: "Dismiss" }).click();
    await expect(notice).toHaveCount(0);
    await page.reload();
    await expect(
      page.locator('[data-testid="platform-notices"] section').filter({ hasText: title })
    ).toHaveCount(0);

    // The admin list reflects the dismissal, and deleting retracts the
    // notification everywhere.
    await page.goto("/en/admin/notifications");
    await expect(sentItem.getByTestId("dismissed-count")).toHaveText(
      /Dismissed by 1 of \d+/
    );
    await sentItem.getByRole("button", { name: "Delete" }).click();
    await answerConfirm(page, true);
    await expect(sentItem).toHaveCount(0);
  });

  test("new booking event can enable price display after accepting the responsibility agreement", async ({
    page
  }) => {
    const admin = await prisma.user.findUniqueOrThrow({
      where: { username: adminUsername! },
      include: { settings: true }
    });
    const platform = await prisma.platformSettings.findUniqueOrThrow({
      where: { id: "platform" }
    });
    const title = `E2E priced event ${Date.now()}`;
    const noticeVersion = platform.bookingPriceNoticeVersion + 1;
    const nextMonth = new Date();
    nextMonth.setUTCMonth(nextMonth.getUTCMonth() + 1, 1);
    const eventDay = `${nextMonth.getUTCFullYear()}-${String(
      nextMonth.getUTCMonth() + 1
    ).padStart(2, "0")}-15`;

    await prisma.platformSettings.update({
      where: { id: "platform" },
      data: {
        bookingPriceNoticeTitleEn: "E2E price responsibility agreement",
        bookingPriceNoticeBodyEn:
          "Prices are informational. The platform does not collect or process payment.",
        bookingPriceNoticeVersion: noticeVersion
      }
    });
    await prisma.siteSettings.upsert({
      where: { ownerId: admin.id },
      create: { ownerId: admin.id, bookingPriceEnabled: false },
      update: { bookingPriceEnabled: false }
    });

    try {
      await page.goto("/en/dashboard/bookings/new");
      const enable = page.getByRole("button", { name: "Enable price display" });
      await expect(enable).toBeEnabled();
      await enable.click();
      await expect(
        page.getByRole("heading", {
          name: "E2E price responsibility agreement"
        })
      ).toBeVisible();

      const accept = page.getByRole("button", { name: "Accept and enable" });
      await expect(accept).toBeDisabled();
      await page
        .getByRole("checkbox", {
          name: "I have read and understand this agreement."
        })
        .check();
      await accept.click();
      await expect(page.getByText("Ready to enable")).toBeVisible();

      await page.getByLabel("Title (English)").fill(title);
      await page.getByRole("button", { name: "Next month" }).click();
      await page.getByRole("button", { name: eventDay, exact: true }).click();
      await page.getByRole("button", { name: "Create", exact: true }).click();
      await page.waitForURL(/\/dashboard\/bookings\/(?!new$)[^/]+$/);

      const eventId = new URL(page.url()).pathname.split("/").at(-1)!;
      const workspace = await prisma.bookingEvent.findUniqueOrThrow({
        where: { id: eventId }, include: { galleryEvent: true }
      });
      expect(workspace.galleryEvent).not.toBeNull();
      expect(workspace.galleryEvent!.published).toBe(false);
      expect(workspace.open).toBe(false);
      await page.getByRole("link", { name: "Equipment checklist", exact: true }).click();
      await expect(page).toHaveURL(new RegExp(`/preparation/equipment\\?event=${eventId}$`));
      const dailyCard = page.getByRole("listitem").filter({
        has: page.getByRole("link", { name: "Open checklist", exact: true })
      });
      await expect(dailyCard).toHaveCount(1);
      await dailyCard.getByRole("link", { name: "Open checklist", exact: true }).click();
      await expect(page).toHaveURL(/\/preparation\/equipment\/[^/]+$/);
      const reminder = `E2E batteries ${Date.now()}`;
      const reminderInput = page.getByPlaceholder("Custom reminder");
      await reminderInput.fill(reminder);
      await reminderInput
        .locator("xpath=ancestor::form")
        .getByRole("button", { name: "Add", exact: true })
        .click();
      await expect(page.getByText(reminder, { exact: true })).toBeVisible();
      await expect(page.getByRole("checkbox", { name: reminder })).toHaveCount(0);

      const linkedChecklist = await prisma.equipmentChecklist.findFirst({
        where: { bookingDay: { bookingEventId: eventId } }
      });
      expect(linkedChecklist?.bookingDayId).toBeTruthy();

      const settings = await prisma.siteSettings.findUniqueOrThrow({
        where: { ownerId: admin.id }
      });
      expect(settings.bookingPriceEnabled).toBe(true);
      expect(settings.bookingPriceNoticeAcceptedVersion).toBe(noticeVersion);
      expect(settings.bookingPriceNoticeAcceptedLocale).toBe("en");
      expect(settings.bookingPriceNoticeAcceptedAt).not.toBeNull();
    } finally {
      await prisma.bookingEvent.deleteMany({
        where: { ownerId: admin.id, titleEn: title }
      });
      await prisma.event.deleteMany({ where: { ownerId: admin.id, titleEn: title } });
      await prisma.platformSettings.update({
        where: { id: "platform" },
        data: {
          bookingPriceNoticeTitleEn: platform.bookingPriceNoticeTitleEn,
          bookingPriceNoticeTitleZh: platform.bookingPriceNoticeTitleZh,
          bookingPriceNoticeBodyEn: platform.bookingPriceNoticeBodyEn,
          bookingPriceNoticeBodyZh: platform.bookingPriceNoticeBodyZh,
          bookingPriceNoticeVersion: platform.bookingPriceNoticeVersion
        }
      });
      await prisma.siteSettings.update({
        where: { ownerId: admin.id },
        data: {
          bookingPriceEnabled: admin.settings?.bookingPriceEnabled ?? false,
          bookingPriceNoticeAcceptedVersion:
            admin.settings?.bookingPriceNoticeAcceptedVersion ?? null,
          bookingPriceNoticeAcceptedLocale:
            admin.settings?.bookingPriceNoticeAcceptedLocale ?? null,
          bookingPriceNoticeAcceptedAt:
            admin.settings?.bookingPriceNoticeAcceptedAt ?? null
        }
      });
    }
  });

  test("multi-day booking: calendar day-picker, per-day availability tabs, public day tabs", async ({ page }) => {
    const title = `E2E multiday ${Date.now()}`;
    // Two specific days in next month, so the calendar cells always exist (day
    // 10 and 12 are present in every month) and are safely in the future.
    const now = new Date();
    const next = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1));
    const isoDay = (day: number) =>
      `${next.getUTCFullYear()}-${String(next.getUTCMonth() + 1).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
    const day1 = isoDay(10);
    const day2 = isoDay(12);

    await page.goto("/en/dashboard/bookings/new");
    await expect(
      page.getByText(
        "Enter every date and time in the event's local time. The platform does not convert time zones."
      )
    ).toBeVisible();
    await page.getByLabel("Title (English)").fill(title);

    // Calendar day-picker: advance to next month, then pick two specific days.
    await page.getByRole("button", { name: "Next month" }).click();
    await page.getByRole("button", { name: day1, exact: true }).click();
    await page.getByRole("button", { name: day2, exact: true }).click();
    await expect(page.getByText("2 days selected")).toBeVisible();
    await page.getByRole("button", { name: "Create", exact: true }).click();
    await page.waitForURL(/\/dashboard\/bookings\/(?!new$)[^/]+$/);

    // Opening for public booking is still blocked until there are slots.
    const managementTabs = page.getByRole("navigation", {
      name: "Booking management sections"
    });
    await managementTabs.getByRole("link", { name: "Overview" }).click();
    await page.getByRole("checkbox", { name: "Open for public booking" }).check();
    await page.getByRole("button", { name: "Save", exact: true }).click();
    await expect(page.getByRole("alert").filter({ hasText: "No time slots yet" })).toBeVisible();

    page.once("dialog", (dialog) => dialog.accept());
    await managementTabs.getByRole("link", { name: "Schedule" }).click();
    await page.waitForURL(/section=schedule/);
    // The availability section is tabbed — one tab per selected day.
    const dayTabs = page.getByRole("tablist").getByRole("tab");
    await expect(dayTabs).toHaveCount(2);

    // Add a slot under each day tab. Only the active day's adder is mounted.
    await page.getByLabel("First slot time").fill("10:00");
    await page.getByLabel("Number of consecutive slots").fill("2");
    const bufferToggle = page.getByRole("checkbox", { name: "Add a buffer between slots" });
    const minutes = page.getByLabel("Buffer (minutes)");
    await expect(minutes).toBeHidden();
    await bufferToggle.check();
    await minutes.fill("15");
    await bufferToggle.uncheck();
    await expect(minutes).toBeHidden();
    await expect(minutes).toBeDisabled();
    await bufferToggle.check();
    await expect(minutes).toHaveValue("15");
    await minutes.fill("10");
    await page.getByRole("button", { name: "Add slots" }).click();
    await expect(page.getByText(/10:00/).first()).toBeVisible();
    await expect(page.getByText(/10:30/).first()).toBeVisible();

    await dayTabs.nth(1).click();
    await page.getByLabel("First slot time").fill("14:00");
    await page.getByRole("button", { name: "Add slots" }).click();
    await expect(page.getByText(/14:00/).first()).toBeVisible();

    const event = await prisma.bookingEvent.findFirstOrThrow({
      where: { titleEn: title },
      orderBy: { createdAt: "desc" }
    });

    try {
      // Reload so the just-added slots render from settled server state — the
      // open toggle is an uncontrolled checkbox, and racing it against the
      // slot-add revalidation can submit a stale (unchecked) value.
      await page.reload();
      await page
        .getByRole("navigation", { name: "Booking management sections" })
        .getByRole("link", { name: "Overview" })
        .click();
      const openCheckbox = page.getByRole("checkbox", {
        name: "Open for public booking"
      });
      await openCheckbox.check();
      await expect(openCheckbox).toBeChecked();
      await page.getByRole("button", { name: "Save", exact: true }).click();
      await expect(page.getByRole("status").filter({ hasText: "Saved" })).toBeVisible();
      // Confirm the open state actually persisted before hitting the public page.
      await expect
        .poll(() =>
          prisma.bookingEvent
            .findUnique({ where: { id: event.id }, select: { open: true } })
            .then((e) => e?.open)
        )
        .toBe(true);

      // Public page: add a slot from each day without losing the first
      // selection, then enter shared details once on the review step.
      await page.goto(`/en/book/${event.token}`);
      await expect(
        page.getByText(
          "All dates and times shown here follow the event's local time. They are not converted to your device's time zone."
        )
      ).toBeVisible();
      const publicDayTabs = page
        .getByRole("tablist", { name: "Choose a day" })
        .getByRole("tab");
      await expect(publicDayTabs).toHaveCount(2);
      await page.getByRole("button", { name: "Add to cart" }).first().click();
      await publicDayTabs.nth(1).click();
      await page.getByRole("button", { name: "Add to cart" }).first().click();
      await expect(page.getByText("2 time slots selected")).toBeVisible();
      await page.getByRole("button", { name: "Review 2 slots" }).click();
      await expect(page.getByRole("heading", { name: "Booking summary" })).toBeVisible();
      const subjects = page.locator('input[name="subjects"]');
      await expect(subjects).toHaveCount(2);
      await subjects.nth(0).fill("Character A");
      await subjects.nth(1).fill("Character B");
      await page.getByLabel("Name").fill("E2E Visitor");
      await page.getByLabel("Contact info").fill("visitor@example.com");
      await page.getByRole("button", { name: "Confirm 2 bookings" }).click();
      await expect(
        page.getByRole("heading", { name: "Your bookings are confirmed" })
      ).toBeVisible();
      await expect(page.getByRole("link", { name: "View or manage" })).toHaveCount(2);

      // Both bookings landed on their respective days and share the details
      // entered once at checkout.
      const bookings = await prisma.booking.findMany({
        where: { name: "E2E Visitor", timeSlot: { bookingEventId: event.id } },
        include: { timeSlot: { include: { bookingDay: true } } },
        orderBy: { timeSlot: { startTime: "asc" } }
      });
      expect(bookings).toHaveLength(2);
      expect(
        bookings.map((booking) =>
          booking.timeSlot.bookingDay.date.toISOString().slice(0, 10)
        )
      ).toEqual([day1, day2]);
      expect(bookings.every((booking) => booking.contactValue === "visitor@example.com")).toBe(true);
      expect(bookings.map((booking) => booking.subject)).toEqual([
        "Character A",
        "Character B"
      ]);
    } finally {
      await prisma.bookingEvent.delete({ where: { id: event.id } }).catch(() => {});
    }
  });

  test("photographer cutoff allows a visitor to update time and details", async ({ page }) => {
    const admin = await prisma.user.findUniqueOrThrow({
      where: { username: adminUsername! }
    });
    const day = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000);
    day.setUTCHours(0, 0, 0, 0);
    const firstStart = new Date(day.getTime() + 12 * 60 * 60 * 1000);
    const secondStart = new Date(day.getTime() + 13 * 60 * 60 * 1000);
    const token = randomUUID().replace(/-/g, "");
    const cancelToken = randomUUID().replace(/-/g, "");
    const event = await prisma.bookingEvent.create({
      data: {
        ownerId: admin.id,
        token,
        titleEn: "E2E visitor booking edit",
        titleZh: "E2E 访客修改预约",
        date: day,
        open: true,
        days: { create: { date: day } }
      },
      include: { days: true }
    });
    const [firstSlot, secondSlot] = await Promise.all([
      prisma.timeSlot.create({
        data: {
          bookingEventId: event.id,
          bookingDayId: event.days[0].id,
          startTime: firstStart,
          endTime: new Date(firstStart.getTime() + 30 * 60 * 1000),
          capacity: 1
        }
      }),
      prisma.timeSlot.create({
        data: {
          bookingEventId: event.id,
          bookingDayId: event.days[0].id,
          startTime: secondStart,
          endTime: new Date(secondStart.getTime() + 30 * 60 * 1000),
          capacity: 1
        }
      })
    ]);
    await prisma.booking.create({
      data: {
        timeSlotId: firstSlot.id,
        name: "Original visitor",
        subject: "Original subject",
        contactValue: "original-contact",
        email: "",
        notes: "Original notes",
        locale: "en",
        cancelToken
      }
    });

    try {
      await page.goto(`/en/dashboard/bookings/${event.id}`);
      await page
        .getByRole("navigation", { name: "Booking management sections" })
        .getByRole("link", { name: "Advanced" })
        .click();
      await page.waitForURL(/section=advanced/);
      await page
        .getByRole("checkbox", { name: "Allow visitors to edit their booking" })
        .check();
      await page
        .getByLabel("Close visitor editing this long before the booking")
        .fill("24");
      await page.getByRole("button", { name: "Save", exact: true }).click();
      await expect(page.getByRole("status").filter({ hasText: "Saved" })).toBeVisible();

      await page.goto(`/en/my-booking/${cancelToken}`);
      await expect(page.getByText("Changes are still available")).toBeVisible();
      await page.getByText("Edit time or details", { exact: true }).click();
      await page.getByLabel("Time").selectOption(secondSlot.id);
      await page.getByLabel("Name").fill("Updated visitor");
      await page.getByLabel("Subject (optional)").fill("Updated subject");
      await page.getByLabel("Contact info").fill("updated-contact");
      await page.getByRole("button", { name: "Save booking changes" }).click();
      await expect(page.getByText("Your booking changes are saved.")).toBeVisible();

      await expect
        .poll(() =>
          prisma.booking.findUnique({
            where: { cancelToken },
            select: { timeSlotId: true, name: true, subject: true, contactValue: true }
          })
        )
        .toEqual({
          timeSlotId: secondSlot.id,
          name: "Updated visitor",
          subject: "Updated subject",
          contactValue: "updated-contact"
        });

      // The 3D twin shows the same booking from its token alone and cancels
      // it through the same action. Without WebGL its panel still works.
      await page.addInitScript(() => {
        const getContext = HTMLCanvasElement.prototype.getContext;
        HTMLCanvasElement.prototype.getContext = function (this: HTMLCanvasElement, type: string, ...rest: unknown[]) {
          return /webgl/.test(type) ? null : getContext.call(this, type as "2d", ...(rest as []));
        } as typeof getContext;
      });
      await page.goto(`/en/3d/my-booking/${cancelToken}`);
      await expect(page).toHaveURL(new RegExp(`/en/3d/u/${adminUsername}/my-booking/${cancelToken}$`));
      await expect(page.getByRole("heading", { name: "Your booking" })).toBeVisible();
      await expect(page.getByText("Updated visitor")).toBeVisible();
      await expect(page.getByText("Changes are still available")).toBeVisible();
      await page.getByRole("button", { name: "Cancel this booking" }).click();
      await answerConfirm(page, true);
      await expect(page.getByText("This booking has been cancelled.")).toBeVisible();
      await expect(page.getByRole("button", { name: "Cancel this booking" })).toHaveCount(0);
      await expect
        .poll(() => prisma.booking.findUnique({ where: { cancelToken }, select: { status: true } }))
        .toEqual({ status: "cancelled" });
    } finally {
      await prisma.bookingEvent.delete({ where: { id: event.id } }).catch(() => {});
    }
  });

  test(
    "lottery identity and recovery survive a locale switch",
    { tag: "@desktop-only" },
    async ({ page, context }) => {
      const admin = await prisma.user.findUniqueOrThrow({
        where: { username: adminUsername! },
        include: { settings: true }
      });
      const originalLotteryEnabled = admin.settings?.lotteryEnabled ?? false;
      let lotterySettingChanged = false;
      let eventId: string | null = null;
      let drawId: string | null = null;
      let drawToken: string | null = null;

      try {
        await prisma.siteSettings.update({
          where: { ownerId: admin.id },
          data: { lotteryEnabled: true }
        });
        lotterySettingChanged = true;

        const event = await prisma.bookingEvent.create({
          data: {
            ownerId: admin.id,
            token: randomUUID().replace(/-/g, ""),
            titleEn: "E2E locale lottery",
            titleZh: "E2E 多语言抽奖",
            date: new Date(Date.now() + 86_400_000),
            open: false,
            lotteryEnabled: true
          }
        });
        eventId = event.id;

        const draw = await prisma.lotteryDraw.create({
          data: {
            bookingEventId: event.id,
            token: randomUUID().replace(/-/g, ""),
            prizes: {
              create: { name: "E2E prize", quantity: 2, weight: 1 }
            }
          }
        });
        drawId = draw.id;
        drawToken = draw.token;

        await page.goto(`/en/draw/${drawToken}`);
        const entryForm = page.locator("form").first();
        await entryForm.locator('input[name="name"]').fill("Locale Visitor");
        await entryForm
          .locator('input[name="contactValue"]')
          .fill("visitor@example.com");
        await entryForm.getByRole("button", { name: "Enter the draw" }).click();

        const token = await page
          .getByRole("textbox", { name: "Your entry token" })
          .inputValue();
        expect(token).toMatch(/^[A-Z0-9]{5,12}$/);
        const storedEntry = await prisma.lotteryEntry.findFirstOrThrow({
          where: { drawId, token }
        });
        expect(storedEntry.contactValue).toBe("visitor@example.com");

        // Simulate returning without the authorization cookie, then switch
        // locale. Identity is now name + contact value alone; it must still
        // block a duplicate and recover the original entry across the switch.
        await context.clearCookies({ name: "visitor-session" });
        await page.goto(`/zh/draw/${drawToken}`);
        const duplicateForm = page.locator("form").first();
        await duplicateForm.locator('input[name="name"]').fill("Locale Visitor");
        await duplicateForm
          .locator('input[name="contactValue"]')
          .fill("visitor@example.com");
        await duplicateForm.locator('button[type="submit"]').click();
        await expect(duplicateForm.getByRole("alert")).toBeVisible();
        await expect
          .poll(() => prisma.lotteryEntry.count({ where: { drawId: draw.id } }))
          .toBe(1);

        await page.locator("details > summary").click();
        const recoveryForm = page.locator("details form");
        await recoveryForm.locator('input[name="entryToken"]').fill(token);
        await recoveryForm.locator('input[name="name"]').fill("Locale Visitor");
        await recoveryForm
          .locator('input[name="contactValue"]')
          .fill("visitor@example.com");
        await recoveryForm.locator('button[type="submit"]').click();
        await expect(page.locator(`input[readonly][value="${token}"]`)).toBeVisible();
      } finally {
        if (drawId) {
          await prisma.lotteryDraw.deleteMany({ where: { id: drawId } }).catch(() => {});
        }
        if (eventId) {
          await prisma.bookingEvent.deleteMany({ where: { id: eventId } }).catch(() => {});
        }
        if (lotterySettingChanged) {
          await prisma.siteSettings
            .update({
              where: { ownerId: admin.id },
              data: { lotteryEnabled: originalLotteryEnabled }
            })
            .catch(() => {});
        }
      }
    }
  );

  test("booking events can be merged under one link and split back apart", async ({ page }) => {
    const tag = Date.now();
    const now = new Date();
    const next = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1));
    const isoDay = (day: number) =>
      `${next.getUTCFullYear()}-${String(next.getUTCMonth() + 1).padStart(2, "0")}-${String(day).padStart(2, "0")}`;

    async function createOneDayEvent(title: string, day: number): Promise<string> {
      await page.goto("/en/dashboard/bookings/new");
      await page.getByLabel("Title (English)").fill(title);
      await page.getByRole("button", { name: "Next month" }).click();
      await page.getByRole("button", { name: isoDay(day), exact: true }).click();
      await page.getByRole("button", { name: "Create", exact: true }).click();
      await page.waitForURL(/\/dashboard\/bookings\/(?!new$)[^/]+$/);
      return page.url().match(/bookings\/([^/?#]+)/)![1];
    }

    const titleA = `E2E merge A ${tag}`;
    const titleB = `E2E merge B ${tag}`;
    const eventAId = await createOneDayEvent(titleA, 10);
    await createOneDayEvent(titleB, 12);

    try {
      // Merge both events into A (keeps A's link).
      await page.goto("/en/dashboard/bookings");
      await page.getByRole("checkbox", { name: `Select ${titleA}` }).check();
      await page.getByRole("checkbox", { name: `Select ${titleB}` }).check();
      await page
        .getByRole("radio", { name: new RegExp(titleA) })
        .check();
      await page.getByRole("button", { name: /Merge into/ }).click();
      await answerConfirm(page, true);

      // Redirected to A's page, now spanning both days (two tabs); B is gone.
      await page.waitForURL(new RegExp(`/dashboard/bookings/${eventAId}$`));
      await expect(page.getByRole("tablist").getByRole("tab")).toHaveCount(2);
      expect(
        await prisma.bookingEvent.count({ where: { titleEn: titleB } })
      ).toBe(0);
      expect(
        await prisma.bookingDay.count({ where: { bookingEventId: eventAId } })
      ).toBe(2);

      // Split the second day back out into a new event with its own link. The
      // day toggle is a visually-hidden checkbox behind a styled pill label, so
      // force the check past the label's pointer interception.
      await page
        .getByRole("navigation", { name: "Booking management sections" })
        .getByRole("link", { name: "Advanced" })
        .click();
      await page.waitForURL(/section=advanced/);
      await page.getByRole("checkbox", { name: /12/ }).check({ force: true });
      await page.getByRole("button", { name: /Split off/ }).click();
      await answerConfirm(page, true);
      // Split redirects to the *new* event; wait for an id different from A's
      // (A's page already matches a generic booking-URL pattern).
      await page.waitForURL((url) => {
        const match = url.pathname.match(/\/dashboard\/bookings\/([^/]+)$/);
        return !!match && match[1] !== "new" && match[1] !== eventAId;
      });
      const newEventId = page.url().match(/bookings\/([^/?#]+)/)![1];

      expect(newEventId).not.toBe(eventAId);
      expect(
        await prisma.bookingDay.count({ where: { bookingEventId: eventAId } })
      ).toBe(1);
      expect(
        await prisma.bookingDay.count({ where: { bookingEventId: newEventId } })
      ).toBe(1);
    } finally {
      await prisma.bookingEvent
        .deleteMany({ where: { titleEn: { in: [titleA, titleB] } } })
        .catch(() => {});
    }
  });
});
