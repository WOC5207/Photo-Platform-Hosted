"use client";

import { useEffect, useId, useRef, useState } from "react";
import { Link, useRouter } from "@/i18n/navigation";
import { pickText } from "@/lib/content";
import type { CreditSearchResult } from "@/app/api/search/credits/route";

export interface HomeSearchLabels {
  placeholder: string;
  searching: string;
  noResults: string;
  error: string;
  retry: string;
}

/**
 * Search-as-you-type over the credited-person/character info admins enter
 * per photo. Lives in the hero (next to the title) rather than inside the
 * highlights panel, so it needs its own client component rather than
 * being one more piece of HomeHighlightsPanel.
 */
export default function HomeSearchBox({
  owner,
  locale,
  labels,
  className
}: {
  /** Whose site is being searched — the API has no path to infer it from. */
  owner: string;
  locale: string;
  labels: HomeSearchLabels;
  className?: string;
}) {
  const [query, setQuery] = useState("");
  const [results, setResults] = useState<CreditSearchResult[] | null>(null);
  const [searching, setSearching] = useState(false);
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [expanded, setExpanded] = useState(false);
  const [activeIndex, setActiveIndex] = useState(-1);
  const searchRef = useRef<HTMLDivElement>(null);
  const requestSequenceRef = useRef(0);
  const inputId = useId();
  const listboxId = useId();
  const statusId = useId();
  const router = useRouter();

  const trimmedQuery = query.trim();

  useEffect(() => {
    const requestSequence = ++requestSequenceRef.current;
    const controller = new AbortController();
    setFailed(false);

    if (trimmedQuery.length === 0) {
      setResults(null);
      setSearching(false);
      setActiveIndex(-1);
      return;
    }

    setSearching(true);
    setActiveIndex(-1);
    const handle = setTimeout(async () => {
      try {
        const response = await fetch(
          `/api/search/credits?owner=${encodeURIComponent(owner)}&q=${encodeURIComponent(trimmedQuery)}`,
          { signal: controller.signal }
        );
        if (!response.ok) {
          throw new Error(`Credit search failed with status ${response.status}`);
        }
        const data = (await response.json()) as {
          results?: CreditSearchResult[];
        };
        if (requestSequence === requestSequenceRef.current) {
          setResults(data.results ?? []);
          setActiveIndex(-1);
        }
      } catch {
        if (!controller.signal.aborted && requestSequence === requestSequenceRef.current) {
          setFailed(true);
          setResults(null);
          setActiveIndex(-1);
        }
      } finally {
        if (requestSequence === requestSequenceRef.current) {
          setSearching(false);
        }
      }
    }, 200);

    return () => {
      clearTimeout(handle);
      controller.abort();
    };
  }, [trimmedQuery, owner, attempt]);

  useEffect(() => {
    if (trimmedQuery.length === 0) return;
    function onClickAway(e: MouseEvent) {
      if (searchRef.current && !e.composedPath().includes(searchRef.current)) {
        setExpanded(false);
      }
    }
    function onKey(e: KeyboardEvent) {
      if (e.key === "Escape" && expanded && !e.isComposing) {
        e.preventDefault();
        setExpanded(false);
      }
    }
    document.addEventListener("click", onClickAway);
    window.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("click", onClickAway);
      window.removeEventListener("keydown", onKey);
    };
  }, [trimmedQuery, expanded]);

  useEffect(() => {
    if (activeIndex < 0 || !expanded) return;
    const option = document.getElementById(`${listboxId}-option-${activeIndex}`);
    const popup = option?.closest<HTMLElement>("[data-search-popup]");
    if (!option || !popup) return;
    const bounds = option.getBoundingClientRect();
    const container = popup.getBoundingClientRect();
    if (bounds.top < container.top) popup.scrollTop += bounds.top - container.top;
    else if (bounds.bottom > container.bottom) popup.scrollTop += bounds.bottom - container.bottom;
  }, [activeIndex, listboxId, expanded]);

  const showDropdown = expanded && trimmedQuery.length > 0;
  const listboxOpen = showDropdown && !searching && Boolean(results?.length);
  const activeResult =
    activeIndex >= 0 && results ? results[activeIndex] : undefined;

  function resultHref(result: CreditSearchResult) {
    return `/u/${owner}/gallery/${result.eventSlug}?photo=${encodeURIComponent(result.photoId)}`;
  }

  return (
    <div
      ref={searchRef}
      className={`relative z-20 ${className ?? ""}`}
      onBlur={(event) => {
        if (event.relatedTarget && !event.currentTarget.contains(event.relatedTarget)) setExpanded(false);
      }}
    >
      <label
        htmlFor={inputId}
        className="sr-only"
      >
        {labels.placeholder}
      </label>
      <svg
        aria-hidden="true"
        viewBox="0 0 24 24"
        className="pointer-events-none absolute bottom-3.5 left-4 h-4 w-4 text-fg-faint"
        fill="none"
        stroke="currentColor"
        strokeWidth="2"
      >
        <circle cx="11" cy="11" r="7" />
        <path strokeLinecap="round" d="M21 21l-4.3-4.3" />
      </svg>
      <input
        id={inputId}
        type="search"
        role="combobox"
        aria-autocomplete="list"
        aria-expanded={listboxOpen}
        aria-controls={listboxOpen ? listboxId : undefined}
        autoComplete="off"
        onFocus={() => setExpanded(true)}
        onClick={() => setExpanded(true)}
        aria-activedescendant={
          listboxOpen && activeIndex >= 0
            ? `${listboxId}-option-${activeIndex}`
            : undefined
        }
        aria-describedby={statusId}
        value={query}
        onChange={(e) => {
          setExpanded(true);
          setQuery(e.target.value);
          setActiveIndex(-1);
        }}
        onKeyDown={(e) => {
          if (e.nativeEvent.isComposing) return;
          if (!expanded && e.key === "ArrowDown") {
            setExpanded(true);
            e.preventDefault();
            return;
          }
          if (!listboxOpen || !results?.length) return;
          if (e.key === "ArrowDown") {
            e.preventDefault();
            setActiveIndex((i) => (i + 1) % results.length);
          } else if (e.key === "ArrowUp") {
            e.preventDefault();
            setActiveIndex((i) => (i <= 0 ? results.length - 1 : i - 1));
          } else if (e.key === "Enter") {
            e.preventDefault();
            setQuery("");
            router.push(resultHref(activeResult ?? results[0]));
          }
        }}
        placeholder={labels.placeholder}
        className="min-h-12 w-full rounded-lg border border-border-strong bg-control py-3 pl-11 pr-4 text-sm text-fg outline-none transition-[border-color,background-color,box-shadow] placeholder:text-fg-subtle hover:border-fg-faint focus-visible:border-accent/60 focus-visible:bg-raised focus-visible:ring-2 focus-visible:ring-accent/20"
      />
      <span id={statusId} role="status" aria-live="polite" className="sr-only">
        {searching
          ? labels.searching
          : failed ? labels.error
          : results
            ? results.length > 0
              ? `${results.length}`
              : labels.noResults
            : ""}
      </span>
      {showDropdown && (
        <div
          data-search-popup
          className="absolute inset-x-0 top-full z-20 mt-2 max-h-[min(20rem,44dvh)] overflow-y-auto overscroll-contain rounded-xl border border-border-strong bg-raised shadow-[0_18px_48px_rgb(0_0_0/0.16)]"
        >
          {searching ? (
            <p className="p-3 text-sm text-fg-subtle">{labels.searching}</p>
          ) : failed ? (
            <div className="flex items-center justify-between gap-2 px-3 py-1 text-sm text-fg-muted">
              <span>{labels.error}</span>
              <button
                className="min-h-11 shrink-0 font-semibold text-accent-text underline underline-offset-4"
                type="button"
                onMouseDown={(event) => event.preventDefault()}
                onClick={(event) => {
                  event.stopPropagation();
                  setExpanded(true);
                  setAttempt((value) => value + 1);
                  document.getElementById(inputId)?.focus({ preventScroll: true });
                }}
              >{labels.retry}</button>
            </div>
          ) : results && results.length > 0 ? (
            <ul
              id={listboxId}
              role="listbox"
              aria-label={labels.placeholder}
              className="flex flex-col divide-y divide-fg/5"
            >
              {results.map((r, index) => {
                const eventTitle = pickText(locale, r.eventTitleEn, r.eventTitleZh);
                // Lead with the credit; fall back to the comment (the match may
                // be on the note alone), then the album title.
                const primary = r.credit || r.comment || eventTitle;
                const secondary = primary === eventTitle ? "" : eventTitle;
                return (
                  <li
                    key={r.photoId}
                    role="none"
                  >
                    <Link
                      id={`${listboxId}-option-${index}`}
                      role="option"
                      aria-selected={index === activeIndex}
                      tabIndex={-1}
                      href={resultHref(r)}
                      prefetch={false}
                      onClick={() => setQuery("")}
                      onMouseEnter={() => setActiveIndex(index)}
                      className={`flex items-center gap-3 p-2 transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent/40 ${
                        index === activeIndex
                          ? "bg-accent-surface"
                          : "hover:bg-accent-surface"
                      }`}
                    >
                      {/* eslint-disable-next-line @next/next/no-img-element */}
                      <img
                        src={r.thumbUrl}
                        loading="lazy"
                        decoding="async"
                        alt=""
                        className="ui-image-frame h-12 w-12 shrink-0 rounded-md object-cover"
                      />
                      <div className="min-w-0">
                        <p className="truncate text-sm font-medium text-fg">
                          {primary}
                        </p>
                        {secondary && (
                          <p className="truncate text-xs text-fg-subtle">
                            {secondary}
                          </p>
                        )}
                      </div>
                    </Link>
                  </li>
                );
              })}
            </ul>
          ) : (
            <p className="p-3 text-sm text-fg-subtle">{labels.noResults}</p>
          )}
        </div>
      )}
    </div>
  );
}
