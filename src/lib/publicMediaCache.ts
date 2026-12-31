import "server-only";

import { promises as fs } from "node:fs";
import path from "node:path";
import { revalidateTag } from "next/cache";
import { createBoundedCache, invalidateBoundedCaches } from "@/lib/boundedCache";
import { requestImagePurge } from "@/lib/cdnCache";
import { prisma } from "@/lib/db";
import { eventDir, siteDir } from "@/lib/images";
import { moderationAllowsPublicPhoto } from "@/lib/photoVisibility";

const MEDIA_REVALIDATE_SECONDS = Math.max(
  1,
  Number.parseInt(process.env.PUBLIC_MEDIA_METADATA_TTL_SECONDS ?? "20", 10) || 20
);

const MEDIA_CACHE_MAX_ENTRIES = 5_000;

type MediaMetadata = { filePath: string; size: number; etag: string };
type PhotoMediaMetadata = MediaMetadata & {
  ownerId: string;
  ownerActive: boolean;
  published: boolean;
  pending: boolean;
  moderationHeld: boolean;
};

const photoMediaCache = createBoundedCache<PhotoMediaMetadata | null>({
  maxEntries: MEDIA_CACHE_MAX_ENTRIES,
  ttlMs: MEDIA_REVALIDATE_SECONDS * 1000
});
const siteMediaCache = createBoundedCache<MediaMetadata | null>({
  maxEntries: MEDIA_CACHE_MAX_ENTRIES,
  ttlMs: MEDIA_REVALIDATE_SECONDS * 1000
});
const equipmentMediaCache = createBoundedCache<MediaMetadata | null>({
  maxEntries: MEDIA_CACHE_MAX_ENTRIES,
  ttlMs: MEDIA_REVALIDATE_SECONDS * 1000
});

function buildEtag(size: number, mtimeMs: number) {
  return `"${size.toString(16)}-${Math.trunc(mtimeMs).toString(16)}"`;
}

export async function getPhotoMediaMetadata(eventId: string, photoId: string, file: string) {
  return photoMediaCache(
    ["public-photo-media", eventId, photoId, file],
    ["public-media", `event:${eventId}`, `photo:${photoId}`],
    async () => {
      const photo = await prisma.photo.findFirst({
        where: { id: photoId },
        select: {
          pendingBatchId: true,
          moderationStatus: true,
          event: { select: { id: true, published: true, ownerId: true, owner: { select: { status: true } } } }
        }
      });
      if (!photo || photo.event.id !== eventId) return null;
      const filePath = path.join(eventDir(photo.event.ownerId, eventId), file);
      try {
        const stat = await fs.stat(filePath);
        return {
          filePath,
          size: stat.size,
          etag: buildEtag(stat.size, stat.mtimeMs),
          ownerId: photo.event.ownerId,
          ownerActive: photo.event.owner.status === "active",
          published: photo.event.published,
          pending: photo.pendingBatchId !== null,
          moderationHeld: !moderationAllowsPublicPhoto(photo.moderationStatus)
        };
      } catch {
        return null;
      }
    }
  );
}

export async function getSiteMediaMetadata(token: string, file: string) {
  return siteMediaCache(
    ["public-site-media", token, file],
    ["public-media", `site-image:${token}`],
    async () => {
      const image = await prisma.siteImage.findFirst({
        where: { token, purpose: { in: ["bg", "logo", "qren", "qrzh", "announcement"] } },
        select: { ownerId: true, owner: { select: { status: true } } }
      });
      if (!image || image.owner.status !== "active") return null;
      const filePath = path.join(siteDir(image.ownerId), file);
      try {
        const stat = await fs.stat(filePath);
        return { filePath, size: stat.size, etag: buildEtag(stat.size, stat.mtimeMs) };
      } catch {
        return null;
      }
    }
  );
}

export async function getEquipmentMediaMetadata(qrToken: string) {
  return equipmentMediaCache(
    ["public-equipment-media", qrToken],
    ["public-media", `equipment:${qrToken}`],
    async () => {
      const item = await prisma.equipmentItem.findFirst({
        where: { qrToken, owner: { status: "active" } },
        select: { ownerId: true, photoToken: true }
      });
      if (!item || !/^equipment[a-z0-9]+$/.test(item.photoToken)) return null;
      const image = await prisma.siteImage.findFirst({
        where: { token: item.photoToken, ownerId: item.ownerId, purpose: "equipment" },
        select: { id: true }
      });
      if (!image) return null;
      const filePath = path.join(siteDir(item.ownerId), `${item.photoToken}.webp`);
      try {
        const stat = await fs.stat(filePath);
        return { filePath, size: stat.size, etag: buildEtag(stat.size, stat.mtimeMs) };
      } catch {
        return null;
      }
    }
  );
}

export function invalidatePublicMedia(tags: string[] = []) {
  invalidateBoundedCaches(["public-media", "public-content", ...tags]);
  // Whatever changed may have taken a photo out of public view, so drop
  // Cloudflare's copies too (when it is set up to; see cdnCache.ts).
  requestImagePurge();
  revalidateTag("public-media");
  revalidateTag("public-content");
  for (const tag of tags) revalidateTag(tag);
}
