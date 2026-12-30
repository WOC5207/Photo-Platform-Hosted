"use client";

import { useEffect, useState } from "react";
import { useTranslations } from "next-intl";

/** Share only the public photo address, excluding searches and other query parameters. */
export default function SharePhotoButton({
  photoId, getUrl, className, compact
}: {
  photoId: string;
  getUrl: () => string;
  className: string;
  compact?: boolean;
}) {
  const t = useTranslations("album3d");
  const [copied, setCopied] = useState<string | null>(null);
  const done = copied === photoId;
  useEffect(() => {
    if (!copied) return;
    const timer = window.setTimeout(() => setCopied(null), 2200);
    return () => window.clearTimeout(timer);
  }, [copied]);

  async function share() {
    const url = getUrl();
    try {
      if (navigator.share && window.matchMedia("(pointer: coarse)").matches) {
        await navigator.share({ url });
        return;
      }
      await navigator.clipboard.writeText(url);
      setCopied(photoId);
    } catch (error) {
      if (error instanceof DOMException && error.name === "AbortError") return;
      window.prompt(t("studyShareManual"), url);
    }
  }

  return (
    <button type="button" className={className} onClick={(event) => {
      event.stopPropagation();
      void share();
    }}>
      <span aria-live="polite" className={compact ? "sr-only" : undefined}>
        {done ? t("studyShared") : t("studyShare")}
      </span>
      <span aria-hidden="true">{done ? "✓" : "↗"}</span>
    </button>
  );
}
