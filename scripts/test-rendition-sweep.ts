/**
 * The boot-time sweep that brings older photos' renditions up to date
 * (src/lib/renditionWorker.ts): it must add the 3840 px size and the blurred
 * placeholder, charge the extra bytes to the right storage counter, leave
 * narrow photos without an -xl, and not run twice.
 *
 * Run against a disposable database:
 *   npm run test:rendition-sweep
 */
import { randomUUID } from "crypto";
import { promises as fs } from "fs";
import os from "os";
import path from "path";
import sharp from "sharp";
import { PrismaClient } from "@prisma/client";

const prisma = new PrismaClient();
let failures = 0;

function report(name: string, ok: boolean, detail: string) {
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}\n      ${detail}`);
  if (!ok) failures++;
}

const exists = (file: string) => fs.stat(file).then(() => true, () => false);

async function main() {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "rendition-sweep-"));
  process.env.PHOTOS_DIR = root;
  // Imported after PHOTOS_DIR is set, as the app reads it at call time anyway.
  const { RENDITION_VERSION, eventDir, photoUrls } = await import("../src/lib/images");
  const { refreshStaleRenditions } = await import("../src/lib/renditionWorker");
  const { galleryPhoto, galleryPhotoSelect } = await import("../src/lib/galleryPhoto");
  const { albumPhotos } = await import("../src/lib/photoUrls");

  const owner = await prisma.user.create({
    data: {
      username: `sweep-${randomUUID().slice(0, 8)}`,
      passwordHash: "not-a-real-hash-this-account-cannot-log-in",
      role: "user",
      usedBytes: BigInt(1_000_000)
    }
  });
  try {
    const event = await prisma.event.create({
      data: { ownerId: owner.id, slug: "sweep", titleEn: "Sweep", titleZh: "Sweep", published: true }
    });
    const dir = eventDir(owner.id, event.id);
    await fs.mkdir(dir, { recursive: true });

    // An old-style photo: a master and the three original renditions.
    const makePhoto = async (width: number, height: number) => {
      const photo = await prisma.photo.create({
        data: {
          eventId: event.id,
          filename: "placeholder",
          originalName: "x.jpg",
          width,
          height,
          bytes: 0
        }
      });
      const master = `${photo.id}-orig.jpg`;
      const image = await sharp({
        create: { width, height, channels: 3, background: { r: 200, g: 40, b: 60 } }
      }).jpeg().toBuffer();
      await fs.writeFile(path.join(dir, master), image);
      let bytes = image.length;
      for (const [suffix, w] of [["thumb", 480], ["med", 1280], ["full", 2560]] as const) {
        const out = await sharp(image).resize({ width: w, withoutEnlargement: true }).webp().toFile(path.join(dir, `${photo.id}-${suffix}.webp`));
        bytes += out.size;
      }
      return prisma.photo.update({ where: { id: photo.id }, data: { filename: master, bytes } });
    };
    const wide = await makePhoto(5000, 3000);
    const narrow = await makePhoto(1600, 1200);
    report(
      "setup: photos start at the old rendition version without an -xl or placeholder",
      wide.renditionVersion === 1 && wide.placeholder === null && photoUrls(event.id, wide.id, wide).xl === "",
      `version ${wide.renditionVersion}, xl "${photoUrls(event.id, wide.id, wide).xl}"`
    );

    const redone = await refreshStaleRenditions();
    const [wideAfter, narrowAfter, ownerAfter] = await Promise.all([
      prisma.photo.findUniqueOrThrow({ where: { id: wide.id } }),
      prisma.photo.findUniqueOrThrow({ where: { id: narrow.id } }),
      prisma.user.findUniqueOrThrow({ where: { id: owner.id } })
    ]);

    const xlMeta = await sharp(path.join(dir, `${wide.id}-xl.webp`)).metadata().catch(() => null);
    report(
      "a wide photo gains the 3840 px size, the placeholder and the new version",
      redone >= 2 &&
        xlMeta?.width === 3840 &&
        wideAfter.renditionVersion === RENDITION_VERSION &&
        Boolean(wideAfter.placeholder) &&
        photoUrls(event.id, wide.id, wideAfter).xl.endsWith(`${wide.id}-xl.webp`),
      `redone=${redone}, xl width=${xlMeta?.width}, version=${wideAfter.renditionVersion}, placeholder=${wideAfter.placeholder?.length ?? 0} chars`
    );
    report(
      "a photo no wider than 2560 px is upgraded without an -xl",
      narrowAfter.renditionVersion === RENDITION_VERSION &&
        Boolean(narrowAfter.placeholder) &&
        !(await exists(path.join(dir, `${narrow.id}-xl.webp`))) &&
        photoUrls(event.id, narrow.id, narrowAfter).xl === "",
      `version=${narrowAfter.renditionVersion}`
    );
    // Exercise the same compact data and URL expansion used by both viewers.
    const rows = await prisma.photo.findMany({ where: { eventId: event.id }, select: galleryPhotoSelect });
    const feed = rows.map(galleryPhoto);
    const photos = albumPhotos(event.id, feed);
    const large = photos.find((photo) => photo.id === wide.id);
    report(
      "the gallery feed carries previews and recreates only available sizes in the browser",
      large?.xl === photoUrls(event.id, wide.id, wideAfter).xl &&
        large.placeholder === wideAfter.placeholder &&
        photos.find((photo) => photo.id === narrow.id)?.xl === "" &&
        !JSON.stringify(feed).includes("/api/images/"),
      `${photos.length} photos, ${photos.filter((photo) => photo.xl).length} with xl`
    );

    const added = wideAfter.bytes - wide.bytes + (narrowAfter.bytes - narrow.bytes);
    report(
      "the extra bytes are charged to the photo and the owner's storage",
      wideAfter.bytes > wide.bytes && ownerAfter.usedBytes === BigInt(1_000_000 + added),
      `photo ${wide.bytes} -> ${wideAfter.bytes}, owner +${Number(ownerAfter.usedBytes) - 1_000_000} (want +${added})`
    );
    const leftovers = (await fs.readdir(dir)).filter((name) => name.endsWith(".tmp"));
    report("no temporary files are left behind", leftovers.length === 0, leftovers.join(", ") || "none");
    report(
      "a second sweep finds nothing to do",
      (await refreshStaleRenditions()) === 0,
      "idempotent"
    );
  } finally {
    await prisma.user.delete({ where: { id: owner.id } }).catch(() => undefined);
    await fs.rm(root, { recursive: true, force: true });
    await prisma.$disconnect();
  }
  if (failures) {
    console.error(`${failures} check(s) failed`);
    process.exit(1);
  }
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
