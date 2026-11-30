import assert from "node:assert/strict";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import sharp from "sharp";
import {
  compressPendingMaster,
  deletePhotoAssetFile,
  deletePhotoFiles,
  eventDir,
  finalizePendingMaster,
  pendingSourceFailure,
  replacePendingCandidate,
  rerenderPhoto,
  resolveUploadExtension,
  storePendingSource,
  type CandidatePreset,
  type StoragePreset
} from "../src/lib/images";

async function exists(file: string): Promise<boolean> {
  return fs.stat(file).then(() => true).catch(() => false);
}

// The upload pipeline is split in two: storePendingSource writes the source and
// thumbnail synchronously, then the background worker calls compressPendingMaster
// for the remaining renditions and the compressed master. This helper runs both
// (as the worker does) and returns the combined pending layout the finalize
// assertions expect.
async function storeAndCompressPending(
  ownerId: string,
  eventId: string,
  photoId: string,
  input: Buffer | string,
  ext: string,
  storagePreset: StoragePreset
) {
  const source = await storePendingSource(ownerId, eventId, photoId, input, ext);
  const candidatePreset: CandidatePreset =
    storagePreset === "original" ? "balanced" : storagePreset;
  const compressed = await compressPendingMaster(
    ownerId,
    eventId,
    photoId,
    source.sourceFilename,
    candidatePreset
  );
  return {
    width: source.width,
    height: source.height,
    sourceFilename: source.sourceFilename,
    thumbBytes: source.thumbBytes,
    origFilename: compressed.origFilename,
    candidatePreset: compressed.candidatePreset,
    candidateBytes: compressed.candidateBytes,
    renditionBytes: compressed.renditionBytes,
    sourceBytes: compressed.sourceBytes,
    placeholder: compressed.placeholder,
    bytes:
      compressed.sourceBytes +
      compressed.candidateBytes +
      compressed.renditionBytes,
    storagePreset
  };
}

async function main() {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "photo-compression-"));
  process.env.PHOTOS_DIR = root;
  const ownerId = "compression-owner";
  const eventId = "compression-event";

  try {
    const jpeg = await sharp({
      create: {
        width: 5000,
        height: 3300,
        channels: 3,
        background: { r: 68, g: 112, b: 176 }
      }
    })
      .jpeg({ quality: 96 })
      .withMetadata({ orientation: 1 })
      .toBuffer();
    const dir = eventDir(ownerId, eventId);

    // storePendingSource alone must yield the source and thumbnail only — the
    // heavier renditions belong to the background compression step.
    const sourceOnly = await storePendingSource(
      ownerId,
      eventId,
      "a".repeat(32),
      jpeg,
      "jpg"
    );
    assert.equal(
      await exists(path.join(dir, `${"a".repeat(32)}-thumb.webp`)),
      true,
      "the thumbnail must exist immediately after storing the source"
    );
    for (const suffix of ["med", "full"]) {
      assert.equal(
        await exists(path.join(dir, `${"a".repeat(32)}-${suffix}.webp`)),
        false,
        "larger renditions are deferred to the background worker"
      );
    }
    assert.ok(sourceOnly.thumbBytes > 0);
    // Thumbnails are sized by their short side, so a landscape one is as
    // sharp in a cropped tile as a portrait one.
    const landscapeThumb = await sharp(path.join(dir, `${"a".repeat(32)}-thumb.webp`)).metadata();
    assert.equal(landscapeThumb.height, 480);
    assert.equal(landscapeThumb.width, 727);

    const thumbOf = async (photoId: string, width: number, height: number, orientation: number) => {
      const source = await sharp({ create: { width, height, channels: 3, background: { r: 90, g: 90, b: 90 } } })
        .jpeg()
        .withMetadata({ orientation })
        .toBuffer();
      await storePendingSource(ownerId, eventId, photoId, source, "jpg");
      return sharp(path.join(dir, `${photoId}-thumb.webp`)).metadata();
    };
    // A panorama's long side is capped; an EXIF-rotated photo is sized upright.
    const panorama = await thumbOf("p".repeat(32), 9000, 1500, 1);
    assert.deepEqual([panorama.width, panorama.height], [1440, 240]);
    const rotated = await thumbOf("r".repeat(32), 3000, 2000, 6);
    assert.deepEqual([rotated.width, rotated.height], [480, 720]);
    const small = await thumbOf("s".repeat(32), 300, 200, 1);
    assert.deepEqual([small.width, small.height], [300, 200]);
    for (const photoId of ["p", "r", "s"].map((c) => c.repeat(32))) {
      await deletePhotoFiles(ownerId, eventId, photoId, `${photoId}-source.jpg`);
    }

    // Compress it (as the worker would) and continue with the full layout.
    const original = await storeAndCompressPending(
      ownerId,
      eventId,
      "a".repeat(32),
      jpeg,
      "jpg",
      "original"
    );
    for (const suffix of ["thumb", "med", "full", "xl"]) {
      assert.equal(
        await exists(path.join(dir, `${"a".repeat(32)}-${suffix}.webp`)),
        true,
        "compression must produce the full rendition set"
      );
    }
    // A 5000 px wide photo gets the 3840 px size for 4K/Retina screens.
    const xlMeta = await sharp(path.join(dir, `${"a".repeat(32)}-xl.webp`)).metadata();
    assert.deepEqual([xlMeta.width, xlMeta.height], [3840, 2534]);
    assert.equal(
      (await fs.readdir(dir)).some((name) => name.endsWith(".tmp")),
      false,
      "renditions are renamed into place, leaving no temporary files"
    );
    // The blurred stand-in: a tiny WebP, 20 px on its long side.
    assert.ok(original.placeholder, "compression must produce a placeholder");
    assert.ok(original.placeholder.length < 1000, "the placeholder must stay tiny");
    const placeholderMeta = await sharp(Buffer.from(original.placeholder, "base64")).metadata();
    assert.equal(placeholderMeta.format, "webp");
    assert.deepEqual([placeholderMeta.width, placeholderMeta.height], [20, 13]);
    assert.deepEqual(
      await fs.readFile(path.join(dir, original.sourceFilename)),
      jpeg,
      "the pending source must remain byte-identical"
    );
    const candidateMeta = await sharp(
      path.join(dir, original.origFilename)
    ).metadata();
    assert.equal(candidateMeta.format, "jpeg");
    assert.equal(Math.max(candidateMeta.width ?? 0, candidateMeta.height ?? 0), 4096);
    assert.equal(candidateMeta.exif, undefined, "optimized masters must strip EXIF");
    assert.ok(candidateMeta.icc, "optimized masters should carry an sRGB profile");
    assert.equal(
      original.bytes,
      original.sourceBytes + original.candidateBytes + original.renditionBytes
    );

    const finalizedOriginal = await finalizePendingMaster(
      ownerId,
      eventId,
      "a".repeat(32),
      {
        filename: original.origFilename,
        bytes: original.bytes,
        storagePreset: "original",
        sourceFilename: original.sourceFilename,
        sourceBytes: original.sourceBytes,
        candidateBytes: original.candidateBytes,
        renditionBytes: original.renditionBytes
      }
    );
    assert.equal(finalizedOriginal.filename, `${"a".repeat(32)}-orig.jpg`);
    assert.deepEqual(await fs.readFile(path.join(dir, finalizedOriginal.filename)), jpeg);
    assert.equal(
      finalizedOriginal.bytes,
      original.sourceBytes + original.renditionBytes
    );

    // The sweep that upgrades older photos redoes the renditions from the
    // stored master: simulate a photo from before -xl and the placeholder.
    await fs.rm(path.join(dir, `${"a".repeat(32)}-xl.webp`));
    const redone = await rerenderPhoto(ownerId, eventId, "a".repeat(32), finalizedOriginal.filename);
    assert.ok(redone.after > redone.before, "redoing must add the -xl rendition's bytes");
    assert.equal(await exists(path.join(dir, `${"a".repeat(32)}-xl.webp`)), true);
    assert.ok(redone.placeholder);
    await assert.rejects(
      rerenderPhoto(ownerId, eventId, "a".repeat(32), "../escape.jpg"),
      /Invalid photo filename/
    );

    const transparent = await sharp({
      create: {
        width: 5000,
        height: 3000,
        channels: 4,
        background: { r: 180, g: 45, b: 120, alpha: 0.45 }
      }
    })
      .png()
      .toBuffer();
    const archive = await storeAndCompressPending(
      ownerId,
      eventId,
      "b".repeat(32),
      transparent,
      "png",
      "archive"
    );
    const archiveMeta = await sharp(path.join(dir, archive.origFilename)).metadata();
    assert.equal(archiveMeta.format, "webp");
    assert.equal(archiveMeta.hasAlpha, true);
    assert.equal(Math.max(archiveMeta.width ?? 0, archiveMeta.height ?? 0), 5000);

    const balanced = await replacePendingCandidate(
      ownerId,
      eventId,
      "b".repeat(32),
      archive.sourceFilename,
      "balanced"
    );
    const balancedMeta = await sharp(path.join(dir, balanced.filename)).metadata();
    assert.equal(balancedMeta.format, "webp");
    assert.equal(balancedMeta.hasAlpha, true);
    assert.equal(Math.max(balancedMeta.width ?? 0, balancedMeta.height ?? 0), 4096);
    await deletePhotoAssetFile(ownerId, eventId, archive.origFilename);

    const finalizedBalanced = await finalizePendingMaster(
      ownerId,
      eventId,
      "b".repeat(32),
      {
        filename: balanced.filename,
        bytes: archive.sourceBytes + balanced.bytes + archive.renditionBytes,
        storagePreset: "balanced",
        sourceFilename: archive.sourceFilename,
        sourceBytes: archive.sourceBytes,
        candidateBytes: balanced.bytes,
        renditionBytes: archive.renditionBytes
      }
    );
    assert.match(finalizedBalanced.filename, /-orig\.webp$/);
    assert.equal(await exists(path.join(dir, archive.sourceFilename)), false);
    assert.equal(
      finalizedBalanced.bytes,
      balanced.bytes + archive.renditionBytes
    );

    assert.equal(
      resolveUploadExtension({ type: "image/tiff", name: "photo.tiff" }),
      "tif"
    );
    assert.equal(
      resolveUploadExtension({ type: "image/x-tiff", name: "photo.tif" }),
      "tif"
    );
    assert.equal(
      resolveUploadExtension({ type: "application/octet-stream", name: "photo.tiff" }),
      "tif"
    );
    assert.equal(
      resolveUploadExtension({ type: "application/octet-stream", name: "photo.jpg" }),
      null
    );

    const tiff = await sharp({
      create: {
        width: 1200,
        height: 800,
        channels: 3,
        background: { r: 40, g: 130, b: 90 }
      }
    })
      .tiff({ compression: "lzw" })
      .toBuffer();
    const tiffId = "c".repeat(32);
    const pendingTiff = await storeAndCompressPending(
      ownerId,
      eventId,
      tiffId,
      tiff,
      "tif",
      "original"
    );
    assert.deepEqual(
      await fs.readFile(path.join(dir, pendingTiff.sourceFilename)),
      tiff,
      "an Original TIFF source must remain byte-identical"
    );
    assert.equal(
      (await sharp(path.join(dir, pendingTiff.origFilename)).metadata()).format,
      "jpeg",
      "the TIFF comparison candidate should use the normal opaque JPEG master"
    );
    for (const suffix of ["thumb", "med", "full"]) {
      assert.equal(await exists(path.join(dir, `${tiffId}-${suffix}.webp`)), true);
    }
    assert.equal(
      await exists(path.join(dir, `${tiffId}-xl.webp`)),
      false,
      "a photo no wider than 2560 px gets no -xl, which would only repeat -full"
    );
    const finalizedTiff = await finalizePendingMaster(
      ownerId,
      eventId,
      tiffId,
      {
        filename: pendingTiff.origFilename,
        bytes: pendingTiff.bytes,
        storagePreset: "original",
        sourceFilename: pendingTiff.sourceFilename,
        sourceBytes: pendingTiff.sourceBytes,
        candidateBytes: pendingTiff.candidateBytes,
        renditionBytes: pendingTiff.renditionBytes
      }
    );
    assert.equal(finalizedTiff.filename, `${tiffId}-orig.tif`);
    assert.deepEqual(await fs.readFile(path.join(dir, finalizedTiff.filename)), tiff);

    const pathInputId = "d".repeat(32);
    const pathInput = path.join(root, "camera-original.jpg");
    await fs.writeFile(pathInput, jpeg);
    const pendingFromPath = await storeAndCompressPending(
      ownerId,
      eventId,
      pathInputId,
      pathInput,
      "jpg",
      "original"
    );
    const finalizedFromPath = await finalizePendingMaster(
      ownerId,
      eventId,
      pathInputId,
      {
        filename: pendingFromPath.origFilename,
        bytes: pendingFromPath.bytes,
        storagePreset: "original",
        sourceFilename: pendingFromPath.sourceFilename,
        sourceBytes: pendingFromPath.sourceBytes,
        candidateBytes: pendingFromPath.candidateBytes,
        renditionBytes: pendingFromPath.renditionBytes
      }
    );
    assert.deepEqual(
      await fs.readFile(path.join(dir, finalizedFromPath.filename)),
      jpeg,
      "streamed file-path input must preserve Original bytes exactly"
    );

    const pixelBomb = await sharp({
      create: {
        width: 20,
        height: 20,
        channels: 3,
        background: { r: 1, g: 2, b: 3 }
      }
    }).png().toBuffer();
    process.env.IMAGE_MAX_PIXELS = "100";
    await assert.rejects(
      storeAndCompressPending(
        ownerId,
        eventId,
        "e".repeat(32),
        pixelBomb,
        "png",
        "balanced"
      ),
      (error: unknown) => {
        assert.match(String(error), /pixel|limit|input/i);
        // The uploader is told the image is too big, not that it is broken.
        assert.equal(pendingSourceFailure(error), "tooManyPixels");
        return true;
      },
      "decoded images above IMAGE_MAX_PIXELS must be rejected"
    );
    delete process.env.IMAGE_MAX_PIXELS;

    // A full or unwritable photo folder is the server's fault, not the file's.
    const fsError = (code: string) => Object.assign(new Error(code), { code });
    assert.equal(pendingSourceFailure(fsError("ENOSPC")), "diskFull");
    assert.equal(pendingSourceFailure(fsError("EDQUOT")), "diskFull");
    assert.equal(pendingSourceFailure(fsError("EACCES")), "storageUnavailable");
    assert.equal(pendingSourceFailure(fsError("EROFS")), "storageUnavailable");
    assert.equal(pendingSourceFailure(new Error("Unreadable image")), "invalidImage");

    await deletePhotoFiles(
      ownerId,
      eventId,
      "a".repeat(32),
      finalizedOriginal.filename
    );
    await deletePhotoFiles(
      ownerId,
      eventId,
      "b".repeat(32),
      finalizedBalanced.filename
    );
    await deletePhotoFiles(ownerId, eventId, tiffId, finalizedTiff.filename);
    await deletePhotoFiles(ownerId, eventId, pathInputId, finalizedFromPath.filename);
    console.log("✓ pending image compression, comparison and finalization");
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
