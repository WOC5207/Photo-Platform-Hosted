"use client";

import { useEffect, useRef, useState, type ReactNode } from "react";
import { useTranslations } from "next-intl";
import { useSearchParams } from "next/navigation";
import { Input } from "@/components/ui/Field";
import Button from "@/components/ui/Button";
import { useHistoryReplace } from "@/hooks/useHistoryReplace";

/** A local filter with a shareable query. Keep one history entry per page. */
export default function CollectionFilter<T>({
  items, text, placeholder, status, empty, children
}: {
  items: T[];
  text: (item: T) => string;
  placeholder: string;
  status: (count: number) => string;
  empty: string;
  children: (matches: T[], query: string) => ReactNode;
}) {
  const t = useTranslations("directory");
  const params = useSearchParams();
  const { replace, flush } = useHistoryReplace();
  const input = useRef<HTMLInputElement>(null);
  const [query, setQuery] = useState(() => params.get("q") ?? "");
  useEffect(() => {
    const restore = () => setQuery(new URL(location.href).searchParams.get("q") ?? "");
    window.addEventListener("popstate", restore);
    return () => window.removeEventListener("popstate", restore);
  }, []);

  function search(value: string) {
    setQuery(value);
    const url = new URL(location.href);
    if (value) url.searchParams.set("q", value);
    else url.searchParams.delete("q");
    replace(url);
  }
  function clear() {
    search("");
    input.current?.focus({ preventScroll: true });
  }

  const words = query.normalize("NFKC").trim().toLowerCase().split(/\s+/);
  const matches = !words[0] ? items : items.filter((item) => {
    const value = text(item).normalize("NFKC").toLowerCase();
    return words.every((word) => value.includes(word));
  });

  return (
    <div
      className="flex flex-col gap-3 sm:gap-5"
      onClickCapture={(event) => {
        // A result can be opened before the typing pause. Store the filter
        // on this page's history entry before Next navigates to the result.
        if (event.target instanceof Element && event.target.closest("a")) flush();
      }}
    >
      <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
        <div className="relative flex w-full max-w-lg items-center">
          <svg aria-hidden="true" viewBox="0 0 20 20" className="pointer-events-none absolute left-3 h-5 w-5 text-fg-muted" fill="none" stroke="currentColor" strokeWidth="1.5">
            <circle cx="8.5" cy="8.5" r="5.5" /><path d="m12.5 12.5 4.5 4.5" />
          </svg>
          <Input
            ref={input}
            type="search"
            aria-label={placeholder}
            value={query}
            onChange={(e) => search(e.target.value)}
            placeholder={placeholder}
            className="pl-10! pr-11! placeholder:text-fg-muted! [&::-webkit-search-cancel-button]:appearance-none"
          />
          {query && <button type="button" onClick={clear} aria-label={t("clearSearch")} className="absolute right-0 grid h-11 w-11 place-items-center text-xl text-fg-muted hover:text-accent-text">×</button>}
        </div>
        <p role="status" aria-atomic="true" className="text-sm text-fg-muted">{status(matches.length)}</p>
      </div>

      {matches.length === 0 ? (
        <div className="ui-panel flex flex-col items-center gap-4 px-6 py-12 text-center">
          <p className="text-fg-muted">{empty}</p>
          <Button onClick={clear}>{t("clearSearch")}</Button>
        </div>
      ) : (
        children(matches, query)
      )}
    </div>
  );
}
