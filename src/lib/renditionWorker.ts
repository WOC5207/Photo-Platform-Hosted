import "server-only";
import { setTimeout as sleep } from "timers/promises";
import { prisma } from "./db";
import { config } from "./config";
import { invalidateBoundedCaches } from "./boundedCache";
import { requestImagePurge } from "./cdnCache";
import {
  RENDITION_VERSION,
  deletePhotoFiles,
  rerenderPhoto,
  withImageProcessingSlot
} from "./images";

/**
 * Boot-time sweep that redoes the web renditions of photos made by older code
 * (Photo.renditionVersion below RENDITION_VERSION): the 3840 px -xl size, the
 * blurred placeholder and the sharper colour encoding.
 *
 * Every photo is decoded from its stored master inside the shared
 * image-processing slot, so uploads keep their share of the CPU: the sweep
 * takes at most half the slots (IMAGE_PROCESSING_CONCURRENCY), and one when
 * there is only one. Files are swapped in by rename, so visitors keep seeing
 * the old renditions until the new ones are complete. A photo deleted while it
 * was being redone has the files written for it removed again.
 *
 * Writes are conditional (renditionVersion still old, the photo still in the
 * same event with the same master), so the sweep is safe to interrupt and to
 * run twice; anything it skips is retried on the next boot.
 */

const SWEEP_START_DELAY_MS = 45_000;
const SWEEP_PAUSE_MS = 100;

interface StalePhoto {
  id: string;
  eventId: string;
  ownerId: string;
  filename: string;
}

async function refreshPhoto(photo: StalePhoto): Promise<boolean> {
  const result = await withImageProcessingSlot(() =>
    rerenderPhoto(photo.ownerId, photo.eventId, photo.id, photo.filename)
  );
  const delta = result.after - result.before;

  const outcome = await prisma.$transaction(async (tx) => {
    // The same lock order as every other storage-counter change.
    await tx.$queryRaw`SELECT id FROM "User" WHERE id = ${photo.ownerId} FOR UPDATE`;
    const rows = await tx.$queryRaw<
      { eventId: string; filename: string; pendingBatchId: string | null; renditionVersion: number }[]
    >`
      SELECT "eventId", filename, "pendingBatchId", "renditionVersion"
        FROM "Photo" WHERE id = ${photo.id} FOR UPDATE
    `;
    const row = rows[0];
    if (!row) return "gone" as const;
    if (row.eventId !== photo.eventId || row.filename !== photo.filename) return "moved" as const;
    if (row.renditionVersion >= RENDITION_VERSION) return "done" as const;
    await tx.$executeRaw`
      UPDATE "Photo"
         SET bytes = GREATEST(0, bytes + ${delta}),
             "renditionBytes" = CASE WHEN "renditionBytes" IS NULL THEN NULL
                                     ELSE GREATEST(0, "renditionBytes" + ${delta}) END,
             placeholder = ${result.placeholder},
             "renditionVersion" = ${RENDITION_VERSION}
       WHERE id = ${photo.id}
    `;
    if (delta !== 0) {
      // Published photos count toward the storage quota, pending ones toward
      // pendingBytes. Like adjustReservation, not re-checked against the
      // quota: the bytes are already on disk.
      if (row.pendingBatchId === null) {
        await tx.$executeRaw`
          UPDATE "User" SET "usedBytes" = GREATEST(0, "usedBytes" + ${BigInt(delta)})
           WHERE id = ${photo.ownerId}
        `;
      } else {
        await tx.$executeRaw`
          UPDATE "User" SET "pendingBytes" = GREATEST(0, "pendingBytes" + ${BigInt(delta)})
           WHERE id = ${photo.ownerId}
        `;
      }
    }
    return "updated" as const;
  });

  if (outcome === "gone") {
    // Deleted while being redone: its files went with it except the ones just
    // written, which nothing would ever remove.
    await deletePhotoFiles(photo.ownerId, photo.eventId, photo.id, photo.filename).catch(() => undefined);
    return false;
  }
  // The served size and ETag changed; drop the cached ones at once rather
  // than after their TTL.
  invalidateBoundedCaches([`photo:${photo.id}`]);
  return outcome === "updated";
}

/** Boot-time entry point: waits for the startup burst to pass, then runs. */
export async function sweepRenditions(): Promise<void> {
  if (!config.renditionSweep()) return;
  await sleep(SWEEP_START_DELAY_MS);
  await refreshStaleRenditions();
}

/** Brings every finished photo with older renditions up to date; returns how many it redid. */
export async function refreshStaleRenditions(): Promise<number> {
  let rows: StalePhoto[] = [];
  try {
    rows = await prisma.$queryRaw<StalePhoto[]>`
      SELECT p.id, p."eventId", e."ownerId", p.filename
        FROM "Photo" AS p
        JOIN "Event" AS e ON e.id = p."eventId"
       WHERE p."uploadState" = 'ready'
         AND p."renditionVersion" < ${RENDITION_VERSION}
       ORDER BY p."createdAt" DESC
    `;
  } catch (error) {
    console.error("Failed to list photos for the rendition sweep:", error);
    return 0;
  }
  if (rows.length === 0) return 0;
  console.log(`Redoing the web sizes of ${rows.length} photos in the background...`);

  const workers = Math.max(1, Math.floor(config.imageProcessingConcurrency() / 2));
  let next = 0;
  let updated = 0;
  let failed = 0;
  await Promise.all(
    Array.from({ length: workers }, async () => {
      while (next < rows.length) {
        const photo = rows[next++];
        try {
          if (await refreshPhoto(photo)) updated += 1;
        } catch (error) {
          failed += 1;
          console.error(`Rendition sweep failed for photo ${photo.id}:`, error);
        }
        await sleep(SWEEP_PAUSE_MS);
      }
    })
  );
  console.log(`Rendition sweep finished: ${updated} redone, ${failed} failed.`);
  // Cloudflare still holds the old renditions under the same URLs.
  if (updated > 0) requestImagePurge();
  return updated;
}
