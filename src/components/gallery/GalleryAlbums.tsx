"use client";

import { useTranslations } from "next-intl";
import { Link } from "@/i18n/navigation";
import { photoUrls } from "@/lib/photoUrls";
import PublicImage from "@/components/ui/PublicImage";
import CollectionFilter from "@/components/ui/CollectionFilter";

interface Album {
  id: string;
  slug: string;
  title: string;
  alternate: string;
  date: string;
  location: string;
  count: number;
  cover: { id: string; width: number; height: number } | null;
}

export default function GalleryAlbums({ base, albums }: { base: string; albums: Album[] }) {
  const t = useTranslations("gallery");
  return (
    <CollectionFilter
      items={albums}
      text={(album) => [album.title, album.alternate, album.date, album.location].join(" ")}
      placeholder={t("filter")}
      status={(count) => t("results", { count })}
      empty={t("noMatches")}
    >
      {(matches, query) => (
        <ul className="grid gap-5 sm:grid-cols-2 lg:grid-cols-3">
          {matches.map((album, index) => {
            const { cover } = album;
            const urls = cover && photoUrls(album.id, cover.id);
            const suffix = query ? `?q=${encodeURIComponent(query)}` : "";
            return (
              <li key={album.id} className="min-w-0">
                <Link
                  href={`${base}/gallery/${album.slug}${suffix}`}
                  prefetch={false}
                  className="group flex h-full flex-col gap-3"
                >
                  <div className="aspect-[4/3] w-full overflow-hidden rounded-lg bg-control">
                    {cover && urls ? (
                      <PublicImage
                        src={urls.thumb}
                        srcSet={`${urls.thumb} 480w, ${urls.med} 1280w`}
                        sizes="(max-width: 639px) calc(100vw - 58px), (max-width: 1023px) 45vw, (max-width: 1600px) 30vw, 480px"
                        priority={index === 0}
                        alt=""
                        width={cover.width}
                        height={cover.height}
                        className="ui-image-frame h-full w-full object-cover transition-transform duration-200 motion-safe:group-hover:scale-[1.025]"
                      />
                    ) : <span aria-hidden="true" className="grid h-full place-items-center text-4xl text-fg-faint">✦</span>}
                  </div>
                  <div className="flex gap-3 px-1">
                    <span aria-hidden="true" className="font-meta mt-1 text-[0.6875rem] font-semibold tracking-widest text-accent-text">
                      {String(index + 1).padStart(2, "0")}
                    </span>
                    <div className="min-w-0">
                      <h2 className="font-display text-xl font-semibold tracking-tight [overflow-wrap:anywhere] group-hover:text-accent-text">
                        {album.title}
                      </h2>
                      <p className="font-meta mt-1 text-xs text-fg-muted [overflow-wrap:anywhere]">
                        {[album.date, album.location, t("photosCount", { count: album.count })].filter(Boolean).join(" · ")}
                      </p>
                    </div>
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
