"use client";

import CollectionFilter from "@/components/ui/CollectionFilter";
import { photoUrls } from "@/lib/photoUrls";
import { useTranslations } from "next-intl";
import { Link } from "@/i18n/navigation";
import PublicImage from "@/components/ui/PublicImage";

export interface DirectoryOwner {
  username: string;
  name: string;
  logoUrl: string;
  cover: { eventId: string; photoId: string } | null;
  albumCount: number;
  photoCount: number;
}

/**
 * The photographer grid, filtered as you type.
 *
 * Filtered on the client because the directory is the whole (small) list of
 * accounts on one NAS — a round-trip per keystroke would buy nothing. If this
 * ever outgrows that, it becomes a search endpoint like the credit search.
 */
export default function DirectorySearch({ owners }: { owners: DirectoryOwner[] }) {
  const t = useTranslations("directory");
  return (
    <CollectionFilter
      items={owners}
      text={(o) => `${o.name} @${o.username}`}
      placeholder={t("searchPlaceholder")}
      status={(count) => t("searchResults", { count })}
      empty={t("noMatches")}
    >
      {(matches) => (
        <ul className="grid grid-cols-1 gap-5 sm:grid-cols-2 lg:grid-cols-3">
          {matches.map((o, index) => {
            const cover = o.cover && photoUrls(o.cover.eventId, o.cover.photoId);
            return (
              <li key={o.username} className="min-w-0">
                <Link
                  href={`/u/${o.username}`}
                  className="group flex h-full flex-col overflow-hidden rounded-xl border border-border bg-surface transition-[border-color,background-color,translate] motion-safe:hover:-translate-y-0.5 hover:border-accent/30 hover:bg-raised focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/40"
                >
                  <div className="aspect-[3/2] w-full overflow-hidden bg-fg/5">
                    {cover && (
                      <PublicImage
                        src={cover.thumb}
                        srcSet={`${cover.thumb} 480w, ${cover.med} 1280w`}
                        sizes="(max-width: 639px) calc(100vw - 32px), (max-width: 1023px) 46vw, (max-width: 1280px) 31vw, 400px"
                        alt=""
                        priority={index === 0}
                        className="ui-image-frame h-full w-full object-cover transition-transform duration-200 ease-out motion-safe:group-hover:scale-[1.025]"
                      />
                    )}
                  </div>
                  <div className="flex flex-1 items-center gap-3 p-4">
                    <span className="font-meta text-[0.625rem] font-semibold tracking-[0.14em] text-accent-text">
                      {String(index + 1).padStart(2, "0")}
                    </span>
                    {o.logoUrl && (
                      <PublicImage
                        src={o.logoUrl}
                        alt=""
                        width={36}
                        height={36}
                        className="ui-image-frame h-9 w-9 shrink-0 rounded-md object-cover"
                      />
                    )}
                    <div className="flex min-w-0 flex-1 flex-col gap-0.5">
                      <div className="flex flex-wrap items-baseline gap-x-2 [overflow-wrap:anywhere]">
                        <span className="font-semibold">{o.name}</span>
                        {o.name !== o.username && <span className="font-meta text-xs text-fg-subtle">@{o.username}</span>}
                      </div>
                      <span className="text-xs text-fg-subtle">
                        {t("albums", { count: o.albumCount })} ·{" "}
                        {t("photos", { count: o.photoCount })}
                      </span>
                    </div>
                    <span aria-hidden="true" className="text-lg text-fg-muted transition-transform motion-safe:group-hover:translate-x-1">→</span>
                  </div>
                </Link>
              </li>
            );
          })}
        </ul>
      )}
    </CollectionFilter>
  );
}
