import type { GalleryPhotoData } from "./galleryPhoto";

/** Browser-safe paths. Authorization and cache policy stay in the image routes. */
export function photoUrls(eventId: string, photoId: string) {
  const base = `/api/images/${eventId}/${photoId}`;
  return {
    thumb: `${base}-thumb.webp`,
    med: `${base}-med.webp`,
    full: `${base}-full.webp`,
    /** The full-resolution master, metadata stripped, for downloading. */
    download: `/api/images/${eventId}/download/${photoId}`
  };
}

// Build these in the viewer. Repeating both ids three times per photo adds
// tens of kilobytes to the serialized data for a large light table.
export function albumPhotos(eventId: string, photos: GalleryPhotoData[]) {
  return photos.map((photo) => {
    const { thumb, med, full } = photoUrls(eventId, photo.id);
    return { ...photo, thumb, med, full };
  });
}

export type AlbumPhoto = ReturnType<typeof albumPhotos>[number];
