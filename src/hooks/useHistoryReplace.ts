"use client";

import { useCallback, useEffect, useRef } from "react";

// WebKit limits history writes. Keep input and photo changes synchronous,
// but merge a burst of URL changes into one replace after the last input.
const PAUSE_MS = 300;

export function useHistoryReplace({ leading = false } = {}) {
  const timer = useRef<number | undefined>(undefined);
  const lastWrite = useRef(-Infinity);
  const queued = useRef<(() => void) | null>(null);

  const cancel = useCallback(() => {
    window.clearTimeout(timer.current);
    queued.current = null;
  }, []);

  const flush = useCallback(() => {
    const write = queued.current;
    cancel();
    write?.();
  }, [cancel]);

  const replace = useCallback((url: URL, state: object | null = null) => {
    const from = location.href;
    const immediate = leading && !queued.current && performance.now() - lastWrite.current > PAUSE_MS;
    cancel();
    if (url.href === from) return;
    queued.current = () => {
      if (location.href !== from) return;
      history.replaceState(state, "", url);
      lastWrite.current = performance.now();
    };
    if (immediate) flush();
    else timer.current = window.setTimeout(flush, PAUSE_MS);
  }, [cancel, flush, leading]);

  useEffect(() => {
    window.addEventListener("popstate", cancel);
    return () => {
      window.removeEventListener("popstate", cancel);
      cancel();
    };
  }, [cancel]);

  return { replace, flush };
}
