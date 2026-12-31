import type { CSSProperties } from "react";

/**
 * Client-safe helpers for showing a photo's renditions. The server decides
 * which renditions exist (photoUrls in images.ts); these turn them into
 * srcset strings and the blurred loading preview.
 */

/**
 * The srcset for a photo shown large: -med, -full and, for photos wider than
 * 2560 px made by the current code, the 3840 px -xl that keeps a full-screen
 * photo sharp on 4K and Retina screens.
 */
export function largeSrcSet(photo: { med: string; full: string; xl?: string }): string {
  return `${photo.med} 1280w, ${photo.full} 2560w${photo.xl ? `, ${photo.xl} 3840w` : ""}`;
}

/**
 * A data: URL of the photo's tiny placeholder, blurred. The blur is an SVG
 * filter around the 20 px WebP, so the browser draws a smooth wash of the
 * photo's colours rather than enlarged pixels; the alpha step keeps its edges
 * from fading to transparent. The 200 px wide viewBox at the photo's aspect
 * sets the blur's strength relative to the photo, whatever size it is drawn.
 */
export function placeholderUrl(placeholder: string | null | undefined, width = 3, height = 2): string | null {
  if (!placeholder) return null;
  const w = 200;
  const h = Math.max(1, Math.round((w * height) / Math.max(1, width)));
  const svg =
    `<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 ${w} ${h}' preserveAspectRatio='none'>` +
    `<filter id='b' color-interpolation-filters='sRGB'><feGaussianBlur stdDeviation='12'/>` +
    `<feComponentTransfer><feFuncA type='discrete' tableValues='1 1'/></feComponentTransfer></filter>` +
    `<image filter='url(#b)' x='0' y='0' width='100%' height='100%' preserveAspectRatio='none' ` +
    `href='data:image/webp;base64,${placeholder}'/></svg>`;
  return `data:image/svg+xml,${encodeURIComponent(svg)}`;
}

/**
 * Background styles that show the placeholder behind an <img> until the
 * image covers it. Only for images that fill their box (object-cover, or a
 * box at the photo's own aspect ratio); a letterboxed image would leave it
 * showing around the photo.
 */
export function placeholderStyle(
  placeholder: string | null | undefined,
  width?: number,
  height?: number
): CSSProperties | undefined {
  const url = placeholderUrl(placeholder, width, height);
  if (!url) return undefined;
  return {
    backgroundImage: `url("${url}")`,
    backgroundSize: "cover",
    backgroundPosition: "center"
  };
}
