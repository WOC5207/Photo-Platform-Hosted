import { expect, test as base, type Page } from "@playwright/test";
import { randomUUID } from "node:crypto";
import { sealData } from "iron-session";
import sharp from "sharp";
import { prisma } from "@/lib/db";

async function makeOwner() {
  return prisma.user.create({
    data: {
      username: `visitor-${randomUUID().slice(0, 8)}`,
      displayName: "Test photographer",
      passwordHash: "test-only-password-hash",
      tourCompletedAt: new Date(),
      settings: { create: { setupCompleted: true, bookingEnabled: true } }
    },
    select: { id: true, username: true }
  });
}

const test = base.extend<{ owner: Awaited<ReturnType<typeof makeOwner>> }>({
  owner: async ({ baseURL, context }, use) => {
    await context.addCookies([{ name: "site_mode", value: "classic", url: baseURL! }]);
    const owner = await makeOwner();
    try {
      await use(owner);
    } finally {
      await prisma.user.delete({ where: { id: owner.id } });
    }
  }
});

// No shared uploads or session. The disposable database and app binding are
// checked by global-setup before any of these fixtures run.
test.use({ storageState: { cookies: [], origins: [] }, contextOptions: { reducedMotion: "reduce" } });
test.skip(process.env.E2E_ALLOW_MUTATIONS !== "1", "Needs a disposable E2E database.");

// Keep the native share sheet and the system clipboard out of the test.
async function captureLinks(page: Page) {
  await page.addInitScript(() => {
    const capture = async (url: string) => { document.body.dataset.shared = url; };
    Object.defineProperty(navigator, "clipboard", { value: { writeText: capture } });
    Object.defineProperty(navigator, "share", { value: ({ url }: { url: string }) => capture(url) });
  });
}

async function disableWebGL(page: Page) {
  await page.addInitScript(() => {
    const getContext = HTMLCanvasElement.prototype.getContext;
    HTMLCanvasElement.prototype.getContext = function (this: HTMLCanvasElement, type: string, ...rest: unknown[]) {
      return /webgl/.test(type) ? null : getContext.call(this, type as "2d", ...(rest as []));
    } as typeof getContext;
  });
}

async function makeAlbum(page: Page, ownerId: string, count: number) {
  const image = await sharp({
    create: { width: 720, height: 480, channels: 3, background: "#a75831" }
  }).webp().toBuffer();
  const album = await prisma.event.create({
    data: {
      ownerId, slug: "summer", titleEn: "Late summer", titleZh: "夏末微光", published: true,
      location: "Toronto",
      photos: {
        create: Array.from({ length: count }, (_, sortOrder) => ({
          filename: `${randomUUID()}-orig.webp`, originalName: "frame.webp",
          width: 720, height: 480, bytes: image.length, sortOrder
        }))
      }
    },
    include: { photos: { select: { id: true }, orderBy: { sortOrder: "asc" } } }
  });
  await page.route(`**/api/images/${album.id}/**`, (route) =>
    route.fulfill({ body: image, contentType: "image/webp" })
  );
  return album;
}

test.describe("Portfolio navigation @desktop-only", () => {
  test("slow navigation keeps the current archive visible until the destination is ready", async ({ page, owner }) => {
    await makeAlbum(page, owner.id, 1);
    // Keep the real panel transitions enabled, independent of a CI runner's
    // ability to draw the animated WebGL background in software.
    await disableWebGL(page);
    await page.emulateMedia({ reducedMotion: "no-preference" });
    await page.goto("/en/3d");
    const archive = page.locator(".album3d");
    const panel = page.locator("#main-content");
    const photographers = panel.locator('[data-menu-item="0"]');
    await expect(archive).toHaveAttribute("data-flat", "true");
    await expect(page.locator("html")).toHaveAttribute("data-motion", "full");
    await expect(panel.getByRole("heading", { level: 1 })).toBeVisible();

    const destination = "/en/3d/photographers";
    let release!: () => void;
    const pending = new Promise<void>((resolve) => { release = resolve; });
    await page.route((url) => url.pathname === destination, async (route) => {
      await pending;
      await route.continue();
    });

    // Playwright can wait for navigation to finish as part of click().
    // Check the pending screen and unblock the response independently.
    const checkPending = page.waitForRequest((req) => new URL(req.url()).pathname === destination)
      .then(async () => {
        await expect(archive).toHaveAttribute("aria-busy", "true");
        await expect(panel).toHaveCSS("opacity", "1");
        await expect(photographers).toBeVisible();
      })
      .finally(release);
    await Promise.all([checkPending, photographers.click()]);

    await expect(page).toHaveURL(destination);
    await expect(archive).not.toHaveAttribute("aria-busy", "true");
    await expect(page.locator("#main-content h1")).toBeVisible();
  });

  test("filters, history and a deep link beyond the first gallery page", async ({ page, owner }) => {
    await captureLinks(page);
    const album = await makeAlbum(page, owner.id, 50);
    const gallery = `/en/u/${owner.username}/gallery`;
    const input = page.getByRole("main").getByRole("searchbox");
    await page.goto("/en");
    await input.fill(`@${owner.username}`);
    await page.getByRole("main").getByRole("link").filter({ hasText: owner.username }).first().click();
    await expect(page).toHaveURL(`/en/u/${owner.username}`);
    await page.goBack();
    await expect(input).toHaveValue(`@${owner.username}`);

    await page.goto(gallery);
    await input.fill("Toronto 夏末");
    await page.getByRole("link", { name: /Late summer/ }).click();
    const dialog = page.getByRole("dialog");
    await page.locator('[data-frame="11"]').click();
    await expect(dialog).toBeVisible();
    await page.keyboard.press("ArrowRight");
    await expect(page).toHaveURL(new RegExp(`photo=${album.photos[12].id}$`));
    await dialog.getByRole("button", { name: "Share link" }).click();
    const publicUrl = new URL(`${gallery}/summer?photo=${album.photos[12].id}`, page.url());
    await expect(page.locator("body")).toHaveAttribute("data-shared", publicUrl.href);
    await page.goBack();
    await expect(dialog).toHaveCount(0);
    await expect(page.locator('[data-frame="12"]')).toBeFocused();
    await page.goForward();
    await expect(dialog).toBeVisible();
    await page.keyboard.press("Escape");
    await page.getByRole("link", { name: /Back to gallery/ }).click();
    await expect(input).toHaveValue("Toronto 夏末");

    await page.goto(`${gallery}/summer?photo=${album.photos[49].id}`);
    await expect(dialog).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(page).toHaveURL(`${gallery}/summer?page=2`);
    await expect(page.locator('[data-frame="1"]')).toBeFocused();
  });

  test("sustained typing and photo stepping limit history writes without skipping photos", async ({ page, owner }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.addInitScript(() => {
      const replace = history.replaceState.bind(history);
      history.replaceState = (...args) => {
        const previous = location.href;
        replace(...args);
        if (location.href !== previous) {
          const root = document.documentElement;
          root.dataset.replacements = String(Number(root.dataset.replacements ?? 0) + 1);
        }
      };
    });
    const writes = () => page.evaluate(() => Number(document.documentElement.dataset.replacements ?? 0));
    const album = await makeAlbum(page, owner.id, 40);
    const base = `/en/u/${owner.username}/gallery`;
    await page.goto(base);
    const filter = page.getByRole("searchbox");
    await filter.pressSequentially("Toronto", { delay: 20 });
    await expect(page).toHaveURL(`${base}?q=Toronto`);
    expect(await writes()).toBeLessThan(4);

    for (const classic of [true, false]) {
      const grid = classic ? `${base}/summer` : `/en/3d/u/${owner.username}/albums/summer/photos`;
      await page.goto(grid);
      const selector = classic ? "data-frame" : "data-print";
      await page.locator(`[${selector}="0"]`).click();
      const photoUrl = (n: number) => grid + (classic ? "?photo=" : "/") + album.photos[n].id;
      await expect(page).toHaveURL(photoUrl(0));
      await expect(page.getByRole("button", { name: classic ? "Next" : "Next photo", exact: true })).toBeVisible();
      const initial = await writes();
      for (const [key, count] of [["ArrowRight", 35], ["ArrowLeft", 30], ["ArrowRight", 22]] as const) {
        for (let i = 0; i < count; i++) await page.keyboard.press(key, { delay: 20 });
      }
      await expect(page).toHaveURL(photoUrl(27));
      expect((await writes()) - initial).toBeLessThan(20);
      await page.goBack();
      await expect(page.locator(`[${selector}="27"]`)).toBeFocused();
      await page.goForward();
      await expect(page).toHaveURL(photoUrl(27));
    }
  });

  test.describe("High-density screens", () => {
    test.use({ deviceScaleFactor: 3, viewport: { width: 1080, height: 1200 } });

    test("both viewers use XL when available and recover from a missing rendition", async ({ page, owner }) => {
      await disableWebGL(page);
      const album = await makeAlbum(page, owner.id, 2);
      const [wide, original] = album.photos;
      await prisma.photo.update({
        where: { id: wide.id },
        data: { width: 4200, height: 2800, renditionVersion: 2 }
      });
      const image = page.locator('img[aria-busy="false"]');
      const base = `/api/images/${album.id}/`;
      const gallery = `/en/u/${owner.username}/gallery/summer`;
      await page.goto(`${gallery}?photo=${wide.id}`);
      await expect(image).toHaveJSProperty("currentSrc", new URL(`${base}${wide.id}-xl.webp`, page.url()).href);
      await page.keyboard.press("ArrowRight");
      await expect(image).toHaveAttribute("src", `${base}${original.id}-med.webp`);
      await expect(image).not.toHaveAttribute("srcset", /3840w/);

      let triedXL = false;
      await page.route(`**/${wide.id}-xl.webp`, (route) => {
        triedXL = true;
        return route.fulfill({ status: 404 });
      });
      await page.goto(`/en/3d/u/${owner.username}/albums/summer/photos/${wide.id}`);
      await expect(image).toHaveAttribute("src", `${base}${wide.id}-full.webp`);
      expect(triedXL).toBe(true);
    });
  });

  test("keyboard search, a failed image and the mobile light table without WebGL", async ({ page, owner }) => {
    await page.setViewportSize({ width: 375, height: 812 });
    await disableWebGL(page);
    await captureLinks(page);
    const album = await makeAlbum(page, owner.id, 16);
    const table = `/en/3d/u/${owner.username}/albums/summer/photos`;
    await page.goto("/en/3d");
    await expect(page.locator(".album3d[data-flat]")).toBeVisible();
    await page.keyboard.press("/");
    const dialog = page.getByRole("dialog");
    const query = dialog.getByRole("searchbox");
    await expect(query).toBeFocused();
    await query.fill("no-such-album");
    await dialog.getByRole("button", { name: "Reset filters" }).click();
    await expect(query).toBeFocused();
    await query.fill(`@${owner.username} 夏末`);
    await expect(dialog.getByRole("listitem")).toHaveCount(1);
    await query.press("ArrowDown");
    await page.keyboard.press("Enter");
    await page.getByRole("link", { name: /Open light table/i }).first().click();
    await expect(page).toHaveURL(table);

    await page.getByRole("button", { name: "1 col", exact: true }).click();
    const photoRequests: string[] = [];
    page.on("request", (request) => {
      if (new URL(request.url()).pathname.startsWith(`${table}/`)) photoRequests.push(request.url());
    });
    await page.locator('[data-print="11"]').click();
    await page.getByRole("button", { name: "Next photo" }).click();
    await expect(page).toHaveURL(`${table}/${album.photos[12].id}`);
    const details = page.getByRole("button", { name: /Details/ });
    await details.click();
    await expect(dialog).toBeVisible();
    await dialog.getByRole("button", { name: "Share link" }).click();
    await expect(page.locator("body")).toHaveAttribute("data-shared", page.url());
    await page.keyboard.press("Escape");
    await expect(details).toBeFocused();
    await page.locator("header").getByRole("button", { name: "Back", exact: true }).click();
    await expect(page).toHaveURL(table);
    await expect(page.locator('[data-print="12"]')).toBeInViewport({ ratio: 0.7 });
    await expect(page.locator('[data-print="12"]')).toHaveAttribute("aria-current", "true");
    await expect(page.getByRole("button", { name: "1 col", exact: true })).toHaveAttribute("aria-pressed", "true");

    await expect(page.locator('[data-print="12"]')).toBeFocused();
    await page.goForward();
    await expect(page).toHaveURL(`${table}/${album.photos[12].id}`);
    await expect(details).toBeVisible();
    await page.goBack();
    await expect(page).toHaveURL(table);
    expect(photoRequests).toEqual([]);

    const photoId = album.photos[7].id;
    const medium = `**/${photoId}-med.webp`;
    await page.route(medium, (route) => route.abort());
    await page.goto(`${table}/${photoId}`);
    const retry = page.getByRole("button", { name: "Try again" });
    await expect(retry).toBeVisible();
    await page.unroute(medium);
    await retry.click();
    await expect(page.locator('main img[aria-busy="false"]')).toBeVisible();
  });

  for (const mode of ["classic", "3d"]) {
    test(`${mode} booking keeps contact details when the last slot is removed`, async ({ page, owner }) => {
      await page.setViewportSize({ width: 320, height: 700 });
      const date = new Date(Date.UTC(new Date().getUTCFullYear() + 1, 5, 15));
      const booking = await prisma.bookingEvent.create({
        data: {
          ownerId: owner.id, token: randomUUID().replaceAll("-", ""), date,
          titleEn: "Summer portraits", titleZh: "夏日写真", open: true, slotsInitialized: true
        }
      });
      for (let i = 0; i < 2; i++) {
        const day = await prisma.bookingDay.create({
          data: { bookingEventId: booking.id, date: new Date(+date + i * 86400000) }
        });
        await prisma.timeSlot.create({
          data: {
            bookingEventId: booking.id, bookingDayId: day.id, capacity: 1,
            startTime: new Date(+day.date + 36000000), endTime: new Date(+day.date + 39600000)
          }
        });
      }
      const immersive = mode === "3d";
      const prefix = immersive ? `/en/3d/u/${owner.username}` : "/en";
      await page.goto(`${prefix}/book/${booking.token}`);
      const slots = page.locator(immersive ? "[data-booking-step=slots]" : "fieldset[aria-labelledby=booking-choose-slots]");
      const time = slots.locator("li button[aria-pressed]");
      await time.click();
      const days = immersive ? slots.locator("[role=group] button") : slots.getByRole("tab");
      await days.nth(1).click();
      await time.click();
      const review = page.locator("[data-booking-step=review]");
      const proceed = page.getByRole("button", { name: /Review \d+ slot/i }).first();
      await expect(proceed).toContainText("2");
      await proceed.click();
      const name = review.locator("input[name=name]");
      await name.fill("Taylor");
      const remove = review.getByRole("button", { name: "Remove", exact: true });
      await remove.first().click();
      await remove.click();
      await expect(review).toHaveCount(0);
      await time.click();
      await proceed.click();
      await expect(name).toHaveValue("Taylor");
      await expect(remove).toHaveCount(1);
    });
  }

  test("the dashboard prioritizes only this photographer's pending photos", async ({ baseURL, page, owner }) => {
    const secret = process.env.E2E_SESSION_SECRET ?? process.env.SESSION_SECRET;
    test.skip(!secret, "Needs a test session secret.");
    const session = await sealData({ userId: owner.id }, { password: secret!, ttl: 3600 });
    await page.context().addCookies([{ name: "session", value: session, url: baseURL!, httpOnly: true }]);
    const other = await makeOwner();
    try {
      const pending = (ownerId: string) => prisma.event.create({
        data: {
          ownerId, slug: "unfinished", titleEn: "Waiting", titleZh: "未完成",
          photos: { create: {
            originalName: "pending.webp", filename: `${randomUUID()}.webp`, width: 720, height: 480,
            pendingBatchId: randomUUID(), uploadState: "pending"
          } }
        }
      });
      const unfinished = await pending(owner.id);
      const recent = await prisma.event.create({
        data: { ownerId: owner.id, slug: "latest", titleEn: "Latest", titleZh: "最新" }
      });
      await pending(other.id);
      const resume = page.getByRole("link", { name: /Continue adding photos/ });
      await page.goto("/en/dashboard");
      await expect(resume).toHaveAttribute("href", `/en/dashboard/events/${unfinished.id}/photos`);
      await prisma.event.delete({ where: { id: unfinished.id } });
      await page.reload();
      await expect(resume).toHaveCount(0);
      await expect(page.getByRole("link", { name: "Latest" })).toHaveAttribute("href", `/en/dashboard/events/${recent.id}`);
    } finally {
      await prisma.user.delete({ where: { id: other.id } });
    }
  });
});
