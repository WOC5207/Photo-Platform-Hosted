"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { useTranslations } from "next-intl";
import Dialog from "@/components/ui/Dialog";
import { type ArchiveColumn, type ArchiveFile } from "./types";

/**
 * The archive's search overlay: filter by photographer, match album titles in
 * either language or photographer names.
 */
export default function ArchiveIndex({
  open,
  onClose,
  files,
  columns,
  onOpen
}: {
  open: boolean;
  onClose: () => void;
  files: ArchiveFile[];
  columns: ArchiveColumn[];
  onOpen: (index: number) => void;
}) {
  const t = useTranslations("album3d");
  const [query, setQuery] = useState("");
  const [owner, setOwner] = useState("");
  const searchRef = useRef<HTMLInputElement>(null);
  const results = useRef<HTMLUListElement>(null);
  const panel = useRef<HTMLDivElement>(null);

  // On mobile the visual viewport shrinks with the keyboard, but 100dvh can
  // still refer to the full screen. Keep the list and the Close button reachable.
  useEffect(() => {
    const viewport = window.visualViewport;
    const overlay = panel.current?.closest<HTMLElement>(".dialog-overlay");
    if (!open || !viewport || !overlay) return;
    const fit = () => {
      if (viewport.scale !== 1) return;
      overlay.style.top = `${viewport.offsetTop}px`;
      overlay.style.height = `${viewport.height}px`;
    };
    fit();
    viewport.addEventListener("resize", fit);
    viewport.addEventListener("scroll", fit);
    return () => {
      viewport.removeEventListener("resize", fit);
      viewport.removeEventListener("scroll", fit);
    };
  }, [open]);

  const entries = useMemo(() => files.map((file, index) => {
    const photographer = columns[file.column];
    const search = [file.title, file.altTitle, photographer.name, `@${photographer.username}`]
      .join(" ").normalize("NFKC").toLowerCase();
    return { file, index, photographer, search };
  }), [files, columns]);

  const matches = useMemo(() => {
    const words = query.normalize("NFKC").trim().toLowerCase().split(/\s+/);
    return entries.filter(({ photographer, search }) =>
      (!owner || photographer.username === owner) && words.every((word) => search.includes(word))
    );
  }, [entries, query, owner]);

  useEffect(() => {
    if (results.current) results.current.scrollTop = 0;
  }, [matches]);

  function clear(resetOwner = false) {
    setQuery("");
    if (resetOwner) setOwner("");
    searchRef.current?.focus({ preventScroll: true });
  }

  return (
    <Dialog
      open={open}
      onClose={onClose}
      label={t("index")}
      overlayClassName="bg-page/65! backdrop-blur-sm max-sm:p-2!"
      panelClassName="flex h-full max-h-[min(42rem,100%)]! max-w-3xl flex-col overflow-hidden! rounded-none! border-border! bg-surface! px-4 sm:px-8"
    >
      <div ref={panel} className="flex shrink-0 items-center justify-between gap-3 pt-2 sm:pt-4 [@media(max-height:460px)]:pt-0">
        <div>
          <p className="mb-2 hidden font-meta text-xs uppercase tracking-[0.12em] text-fg-subtle sm:block [@media(max-height:540px)]:hidden">{t("indexDirectory")}</p>
          <h2 className="text-xl font-extrabold uppercase tracking-tight sm:text-3xl [@media(max-height:460px)]:text-lg">{t("index")}</h2>
        </div>
        <button type="button" onClick={onClose} className="inline-flex min-h-11 items-center gap-2 text-xs uppercase tracking-[0.1em] hover:text-accent-text">
          {t("close")} <span aria-hidden="true" className="text-xl">×</span>
        </button>
      </div>
      <div className="mt-2 flex shrink-0 items-center gap-2 border-b-2 border-fg focus-within:border-accent sm:mt-4 [@media(max-height:460px)]:mt-0">
        <svg aria-hidden="true" viewBox="0 0 16 16" className="h-4 w-4 shrink-0" fill="none" stroke="currentColor" strokeWidth="1.6">
          <circle cx="9.5" cy="6.5" r="4.5" />
          <path d="m6.2 9.8-4.7 4.7" />
        </svg>
        <input
          ref={searchRef}
          data-initial-focus
          aria-label={t("search")}
          type="search"
          enterKeyHint="go"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          onKeyDown={(e) => {
            if (e.nativeEvent.isComposing) return;
            if (e.key === "ArrowDown") {
              e.preventDefault();
              results.current?.querySelector("button")?.focus();
            } else if (e.key === "Enter" && matches.length) {
              e.preventDefault();
              onOpen(matches[0].index);
            }
          }}
          placeholder={t("search")}
          className="min-h-11 min-w-0 flex-1 bg-transparent text-base placeholder:text-fg-subtle focus-visible:outline-none! [&::-webkit-search-cancel-button]:appearance-none"
        />
        {query && (
          <button type="button" onClick={() => clear()} aria-label={t("clear")} className="grid h-11 w-11 place-items-center text-xl text-accent-text">
            ×
          </button>
        )}
        <kbd aria-hidden="true" className="font-meta hidden border border-border-strong px-1.5 py-0.5 text-xs text-fg-subtle md:inline">ESC</kbd>
      </div>

      <div className="flex shrink-0 items-center justify-between gap-3 border-b border-border py-1 sm:py-2 [@media(max-height:460px)]:py-0">
        <select
          aria-label={t("colPhotographer")}
          className="min-h-11 min-w-0 truncate bg-surface pr-1 text-sm font-semibold text-fg"
          value={owner}
          onChange={(e) => setOwner(e.target.value)}
        >
          <option value="">{t("allPhotographers")}</option>
          {columns.map((c) => <option key={c.username} value={c.username}>{c.name} (@{c.username})</option>)}
        </select>
        <p role="status" className="shrink-0 font-meta text-[0.6875rem] uppercase tracking-[0.06em] text-fg-subtle">
          <span className="max-[360px]:sr-only">{t("records", { count: matches.length })}</span>
          <span aria-hidden="true" className="min-[361px]:hidden">{matches.length} / {entries.length}</span>
        </p>
      </div>

      <ul
        ref={results}
        aria-label={t("colAlbum")}
        className="min-h-0 flex-1 overflow-y-auto overscroll-contain pb-3"
        onKeyDown={(e) => {
          if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return;
          const row = (e.target as HTMLElement).closest("li");
          if (!row) return;
          e.preventDefault();
          const next = e.key === "ArrowDown" ? row.nextElementSibling : row.previousElementSibling;
          if (next) next.querySelector("button")?.focus();
          else if (e.key === "ArrowUp") searchRef.current?.focus();
        }}
      >
        {matches.length === 0 ? (
          <li className="py-4 text-center text-sm text-fg-muted">
            {t("noRecords")}
            <button type="button" onClick={() => clear(true)} className="mx-auto block min-h-11 font-semibold text-accent-text underline underline-offset-4">{t("resetFilters")}</button>
          </li>
        ) : matches.map(({ file, index, photographer }) => (
          <li key={file.id} className="border-b border-border">
            <button
              type="button"
              onClick={() => onOpen(index)}
              className="group flex min-h-16 w-full items-center gap-3 py-2 pr-1 text-left transition-colors hover:bg-fg/5 focus-visible:-outline-offset-2 sm:gap-4 sm:py-3"
            >
              <span className="h-12 w-12 shrink-0 overflow-hidden bg-control sm:h-14 sm:w-16">
                {file.prints[0] && (
                  // eslint-disable-next-line @next/next/no-img-element
                  <img loading="lazy" decoding="async" src={file.prints[0].thumb} alt="" className="h-full w-full object-cover" />
                )}
              </span>
              <span className="min-w-0 flex-1">
                <span className="block truncate text-sm font-bold sm:text-base">{file.title}</span>
                {file.altTitle && file.altTitle !== file.title && (
                  <span className="block truncate text-xs text-fg-muted">{file.altTitle}</span>
                )}
                <span className="block truncate text-xs text-fg-subtle sm:hidden">
                  {photographer.name} · {t("photos", { count: file.photoCount })}
                </span>
              </span>
              <span className="hidden w-36 truncate text-sm text-fg-muted sm:block">{photographer.name}</span>
              <span className="font-meta hidden w-24 text-xs text-fg-subtle sm:block">{t("photos", { count: file.photoCount })}</span>
              <span aria-hidden="true" className="text-lg transition-transform motion-safe:group-hover:translate-x-0.5">→</span>
            </button>
          </li>
        ))}
      </ul>
    </Dialog>
  );
}
