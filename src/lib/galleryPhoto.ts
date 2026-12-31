import type { Prisma } from "@prisma/client";
import { creditSocialLinks, formatCredits } from "@/lib/content";
import { formatPhotoExif } from "@/lib/exif";

/** Shared by the classic viewer and the light table, after publicPhotoWhere. */
export const galleryPhotoSelect = {
  id: true, width: true, height: true, comment: true,
  renditionVersion: true, placeholder: true,
  exifCameraModel: true, exifLensModel: true, exifFocalLengthMm: true,
  exifAperture: true, exifExposureTime: true, exifIso: true, exifTakenAt: true,
  credits: {
    orderBy: { sortOrder: "asc" },
    select: {
      creditName: true, subject: true,
      socialLinks: { orderBy: { sortOrder: "asc" }, select: { platform: true, url: true } }
    }
  }
} satisfies Prisma.PhotoSelect;

export function galleryPhoto(photo: Prisma.PhotoGetPayload<{ select: typeof galleryPhotoSelect }>) {
  return {
    id: photo.id,
    width: photo.width,
    height: photo.height,
    renditionVersion: photo.renditionVersion,
    placeholder: photo.placeholder,
    caption: formatCredits(photo.credits),
    comment: photo.comment,
    socialLinks: creditSocialLinks(photo.credits),
    exif: formatPhotoExif(photo)
  };
}

export type GalleryPhotoData = ReturnType<typeof galleryPhoto>;
