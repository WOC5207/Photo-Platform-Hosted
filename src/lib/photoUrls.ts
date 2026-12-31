import type { GalleryPhotoData } from "./galleryPhoto";

type Rendition = { width: number; renditionVersion?: number | null };

/** Only wide photos processed since version 2 have a 3840 px rendition. */
export function hasXlRendition(photo: Rendition): boolean {
  return (photo.renditionVersion ?? 1) >= 2 && photo.width > 2560;
}

/** Browser-safe paths. Authorization and cache policy stay in the image routes. */
export function photoUrls(eventId: string, photoId: string, rendition?: Rendition) {
  const base = `/api/images/${eventId}/${photoId}`;
  return {
    thumb: `${base}-thumb.webp`,
    med: `${base}-med.webp`,
    full: `${base}-full.webp`,
    xl: rendition && hasXlRendition(rendition) ? `${base}-xl.webp` : "",
    /** The full-resolution master, metadata stripped, for downloading. */
    download: `/api/images/${eventId}/download/${photoId}`
  };
}

// Build these in the viewer. Repeating both ids in each rendition URL adds
// tens of kilobytes to the serialized data for a large light table.
export function albumPhotos(eventId: string, photos: GalleryPhotoData[]) {
  return photos.map((photo) => {
    const { thumb, med, full, xl } = photoUrls(eventId, photo.id, photo);
    return { ...photo, thumb, med, full, xl };
  });
}

export type AlbumPhoto = ReturnType<typeof albumPhotos>[number];
