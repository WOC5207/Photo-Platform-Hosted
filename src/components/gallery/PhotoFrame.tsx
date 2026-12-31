"use client";

import { useEffect, useState } from "react";
import { useTranslations } from "next-intl";
import { largeSrcSet, placeholderUrl } from "@/lib/photoSources";
import type { AlbumPhoto } from "@/lib/photoUrls";

type Sources = Pick<AlbumPhoto, "thumb" | "med" | "full" | "xl">;

// Keep only in-flight work. The image routes control cache lifetime and access.
const decoding = new Map<string, Promise<void>>();

export function decodePhoto(photo: Sources, sizes = "100vw", speculative = false) {
  const srcSet = largeSrcSet(photo);
  const key = `${srcSet}:${sizes}`;
  const pending = decoding.get(key);
  if (pending) return pending;
  const image = new Image();
  image.fetchPriority = speculative ? "low" : "auto";
  image.sizes = sizes;
  image.srcset = srcSet;
  image.src = photo.med;
  const ready = image.decode().catch(() => undefined).finally(() => decoding.delete(key));
  decoding.set(key, ready);
  return ready;
}

// Wait for a pause in browsing. Don't start downloads for every intermediate
// photo when someone holds an arrow key or swipes through the album.
export function useWarmPhotos(photos: Sources[], index: number, sizes: string, enabled = true) {
  useEffect(() => {
    const { connection } = navigator as Navigator & { connection?: { saveData?: boolean; effectiveType?: string } };
    if (!enabled || connection?.saveData || /2g/.test(connection?.effectiveType ?? "")) return;
    const timer = window.setTimeout(() => {
      if (document.hidden || decoding.size >= 4) return;
      for (const next of [index + 1, index - 1]) {
        if (photos[next]) void decodePhoto(photos[next], sizes, true);
      }
    }, 350);
    return () => window.clearTimeout(timer);
  }, [photos, index, sizes, enabled]);
}

/** A new print gets its own preview. The old photo can never show through
 * the letterbox around a differently shaped print. Key by photo id. */
export default function PhotoFrame({ photo, sizes, alt }: { photo: AlbumPhoto; sizes: string; alt: string }) {
  const t = useTranslations("album3d");
  const [state, setState] = useState<"loading" | "ready" | "error">("loading");
  const [fallback, setFallback] = useState<"full" | "med" | null>(null);
  const [attempt, setAttempt] = useState(0);
  const preview = state !== "ready" && placeholderUrl(photo.placeholder, photo.width, photo.height);

  return (
    <>
      {state !== "ready" && (
        // eslint-disable-next-line @next/next/no-img-element
        <img
          src={photo.thumb}
          alt=""
          decoding="async"
          style={preview ? { background: `center / contain no-repeat url("${preview}")` } : undefined}
          onLoad={(event) => event.currentTarget.style.removeProperty("background")}
          className="pointer-events-none absolute inset-0 h-full w-full object-contain"
        />
      )}
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img
        key={`${attempt}-${fallback ?? "auto"}`}
        src={fallback ? photo[fallback] : photo.med}
        srcSet={fallback ? undefined : largeSrcSet(photo)}
        sizes={sizes}
        alt={alt}
        decoding="async"
        fetchPriority="high"
        aria-busy={state === "loading"}
        onLoad={() => setState("ready")}
        onError={(event) => {
          // A failed srcset candidate does not make the browser try a smaller one.
          const failed = event.currentTarget.currentSrc;
          if (!fallback && photo.xl && failed.endsWith(photo.xl)) setFallback("full");
          else if (fallback === "full" || (!fallback && failed.endsWith(photo.full))) setFallback("med");
          else setState("error");
        }}
        onClick={(event) => event.stopPropagation()}
        className={`relative max-h-full max-w-full object-contain ${state === "ready" ? "" : "opacity-0"}`}
      />
      {state === "error" && (
        <div role="status" className="pointer-events-auto absolute inset-x-0 bottom-3 z-10 mx-auto flex w-fit max-w-full flex-wrap items-center justify-center gap-x-3 bg-page px-3 text-center text-sm text-fg shadow-md">
          {t("loadFailed")}
          <button
            type="button"
            className="min-h-11 font-semibold text-accent-text underline underline-offset-4"
            onClick={(event) => {
              event.stopPropagation();
              setState("loading");
              setFallback(null);
              setAttempt((value) => value + 1);
            }}
          >
            {t("retryPhoto")}
          </button>
        </div>
      )}
    </>
  );
}
