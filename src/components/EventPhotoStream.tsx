"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { Link } from "@/i18n/navigation";
import PhotoCreditOverlay from "@/components/PhotoCreditOverlay";
import PublicImage from "@/components/ui/PublicImage";
import { placeholderStyle } from "@/lib/photoSources";
import { homePhotoWeightScale } from "@/lib/homePhotoWeight";
import type {
  HomePhotoStreamPage,
  HomeStreamLayout,
  StreamEvent
} from "@/lib/homePhotoStreamTypes";
import { mergeStreamEvents } from "@/lib/homePhotoStreamMerge";

export type { StreamEvent, StreamPhoto } from "@/lib/homePhotoStreamTypes";

type StreamStatus = "idle" | "loading" | "error";

/**
 * The homepage's complete, progressively loaded photo archive. The first page
 * is server-rendered; an intersection sentinel then fetches bounded batches.
 * Album continuations are merged so a pagination boundary never creates a
 * duplicate heading or photograph.
 */
export default function EventPhotoStream({
  basePath,
  ownerUsername,
  locale,
  events: initialEvents,
  nextCursor: initialCursor,
  layout = "GRID",
  labels
}: {
  /** Root of the owner's site, e.g. "/u/alice" — locale is added by Link. */
  basePath: string;
  ownerUsername: string;
  locale: string;
  events: StreamEvent[];
  nextCursor: string | null;
  /** The photographer's homepage setting; see HOME_STREAM_LAYOUTS. */
  layout?: HomeStreamLayout;
  labels: {
    openPhoto: string;
    loadMore: string;
    loading: string;
    loadError: string;
    retry: string;
    end: string;
    loaded: string;
  };
}) {
  const [events, setEvents] = useState(initialEvents);
  const [cursor, setCursor] = useState(initialCursor);
  const [status, setStatus] = useState<StreamStatus>("idle");
  const [announcement, setAnnouncement] = useState("");
  const sentinelRef = useRef<HTMLDivElement>(null);
  const loadingRef = useRef(false);
  const requestRef = useRef<AbortController | null>(null);

  const loadMore = useCallback(async () => {
    if (!cursor || loadingRef.current) return;

    loadingRef.current = true;
    setStatus("loading");
    setAnnouncement("");
    const controller = new AbortController();
    requestRef.current = controller;

    try {
      const query = new URLSearchParams({
        owner: ownerUsername,
        locale,
        cursor
      });
      const response = await fetch(`/api/public/home-stream?${query}`, {
        cache: "no-store",
        signal: controller.signal
      });
      if (!response.ok) throw new Error(`Photo stream request failed: ${response.status}`);

      const page = (await response.json()) as HomePhotoStreamPage;
      if (!Array.isArray(page.events)) throw new Error("Invalid photo stream response");

      const loadedCount = page.events.reduce(
        (count, event) => count + event.photos.length,
        0
      );
      setEvents((current) => mergeStreamEvents(current, page.events));
      setCursor(page.nextCursor);
      setAnnouncement(labels.loaded.replace("{count}", String(loadedCount)));
      setStatus("idle");
    } catch (error) {
      if (error instanceof DOMException && error.name === "AbortError") return;
      setStatus("error");
    } finally {
      if (requestRef.current === controller) requestRef.current = null;
      loadingRef.current = false;
    }
  }, [cursor, labels, locale, ownerUsername]);

  useEffect(() => () => requestRef.current?.abort(), []);

  useEffect(() => {
    const sentinel = sentinelRef.current;
    if (!sentinel || !cursor || status === "error") return;

    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) void loadMore();
      },
      { rootMargin: "600px 0px" }
    );
    observer.observe(sentinel);
    return () => observer.disconnect();
  }, [cursor, loadMore, status]);

  if (events.length === 0) return null;

  const collage = layout === "COLLAGE";

  return (
    <div className="flex flex-col gap-10" aria-busy={status === "loading"}>
      {events.map((event, eventIndex) => (
        <section key={event.slug} className="flex flex-col gap-3">
          <Link
            href={`${basePath}/gallery/${event.slug}`}
            className="group flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1 [overflow-wrap:anywhere]"
          >
            <h3 className="text-xl font-semibold group-hover:underline">
              {event.title}
            </h3>
            <span className="text-sm text-fg-subtle">
              {[event.date, event.location || null].filter(Boolean).join(" · ")}
            </span>
          </Link>
          {/*
            Grid: justified contact sheet. Aspect ratio and the photographer's
            1–5 display weight determine each frame's share of the row, and
            frames stretched to the row's height crop their photo.

            Collage: justified rows of uncropped photos. Every frame grows in
            proportion to its own aspect ratio, so all frames in a row resolve
            to the same height and keep the photo's true shape. The display
            weight is not applied here — scaling one frame would make it taller
            than its neighbours and break the row. A frame may grow to at most
            twice the target row height, so a short row (one beside a
            panorama that wrapped) stays readable, and a zero-basis spacer
            absorbs the last row's slack instead of blowing it up.
          */}
          <ul
            data-layout={collage ? "collage" : "grid"}
            className={`flex flex-wrap gap-1 [--row-h:clamp(76px,calc((100vw_-_72px)/3.25),140px)] sm:[--row-h:190px] lg:[--row-h:230px] ${
              collage
                ? "items-start after:grow-[999] after:content-['']"
                : ""
            }`}
          >
            {event.photos.map((photo, index) => {
              const ar =
                photo.width > 0 && photo.height > 0
                  ? photo.width / photo.height
                  : 1;
              const weightScale = collage
                ? 1
                : homePhotoWeightScale(photo.homeWeight);
              const fallbackLabel = `${event.title} — ${labels.openPhoto} ${index + 1}`;
              const linkLabel = photo.alt
                ? `${labels.openPhoto}: ${photo.alt}`
                : fallbackLabel;
              return (
                <li
                  key={photo.id}
                  data-home-weight={photo.homeWeight}
                  className="min-w-0 overflow-hidden rounded-md bg-control"
                  style={{
                    // Grow factors below 1 leave a strip of unused space in
                    // rows with a single portrait. Preserve the relative weights.
                    flexGrow: ar * weightScale * 10,
                    aspectRatio: String(ar),
                    flexBasis: `calc(${ar * weightScale} * var(--row-h))`,
                    ...(collage
                      ? {
                          maxWidth: `calc(${ar * 2} * var(--row-h))`
                        }
                      : null)
                  }}
                >
                  <Link
                    href={`${basePath}/gallery/${event.slug}?photo=${encodeURIComponent(photo.id)}`}
                    aria-label={linkLabel}
                    prefetch={false}
                    className="group relative block h-full focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent"
                  >
                    <PublicImage
                      src={photo.url}
                      alt={photo.alt || fallbackLabel}
                      priority={eventIndex === 0 && index === 0}
                      width={photo.width}
                      height={photo.height}
                      style={placeholderStyle(photo.placeholder, photo.width, photo.height)}
                      className={`block h-full w-full ${
                        collage ? "object-contain" : "object-cover"
                      } transition-opacity duration-150 group-hover:opacity-90`}
                    />
                    <PhotoCreditOverlay credit={photo.alt} />
                  </Link>
                </li>
              );
            })}
          </ul>
        </section>
      ))}

      <div
        ref={sentinelRef}
        className="flex min-h-16 items-center justify-center border-t border-border pt-5"
      >
        {status === "loading" ? (
          <div className="flex flex-wrap items-center justify-center gap-3 text-sm text-fg-subtle">
            <span className="font-meta text-[0.6875rem] font-semibold tracking-[0.16em] text-accent">
              LOADING / ARCHIVE
            </span>
            <span>{labels.loading}</span>
          </div>
        ) : status === "error" ? (
          <div className="flex flex-wrap items-center justify-center gap-3 text-sm">
            <span className="text-fg-muted">{labels.loadError}</span>
            <button
              type="button"
              onClick={() => void loadMore()}
              className="inline-flex min-h-11 items-center rounded-lg border border-border-strong bg-raised px-4 py-2 font-semibold text-accent transition-[border-color,background-color,transform] hover:border-accent/35 hover:bg-accent-surface focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/40 motion-safe:active:scale-[0.97]"
            >
              {labels.retry}
            </button>
          </div>
        ) : cursor ? (
          <button
            type="button"
            onClick={() => void loadMore()}
            className="inline-flex min-h-11 items-center rounded-lg border border-border-strong bg-raised px-4 py-2 text-sm font-semibold text-fg-muted transition-[border-color,color,transform] hover:border-accent/35 hover:text-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/40 motion-safe:active:scale-[0.97]"
          >
            {labels.loadMore}
          </button>
        ) : (
          <div className="flex w-full flex-col items-center gap-2 text-center text-fg-subtle sm:flex-row sm:gap-3 sm:text-left">
            <span className="hidden h-px flex-1 bg-border sm:block" aria-hidden="true" />
            <span className="font-meta text-[0.6875rem] font-semibold tracking-[0.16em]">
              END / ARCHIVE
            </span>
            <span className="text-sm">{labels.end}</span>
            <span className="hidden h-px flex-1 bg-border sm:block" aria-hidden="true" />
          </div>
        )}
      </div>
      <p className="sr-only" aria-live="polite">
        {announcement}
      </p>
    </div>
  );
}
