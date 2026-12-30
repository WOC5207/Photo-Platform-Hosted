import { getLocale, getTranslations } from "next-intl/server";
import { prisma } from "@/lib/db";
import { ownerBasePath, resolveOwner } from "@/lib/owner";
import { pickText } from "@/lib/content";
import { formatDateRange } from "@/lib/datetime";
import { publicPhotoWhere } from "@/lib/photoVisibility";
import GalleryAlbums from "@/components/gallery/GalleryAlbums";

export const dynamic = "force-dynamic";

export default async function GalleryPage({
  params
}: {
  params: Promise<{ username: string }>;
}) {
  const { username } = await params;
  const locale = await getLocale();
  const t = await getTranslations("gallery");

  const owner = await resolveOwner(username);
  const base = ownerBasePath(owner.username);
  const rendition = { id: true, width: true, height: true } as const;
  const events = await prisma.event.findMany({
    where: { ownerId: owner.id, published: true },
    orderBy: [{ dateStart: "desc" }, { createdAt: "desc" }],
    select: {
      id: true, titleEn: true, titleZh: true, slug: true, dateStart: true, dateEnd: true, location: true,
      coverPhoto: { where: publicPhotoWhere, select: rendition },
      photos: {
        select: rendition,
        where: publicPhotoWhere,
        orderBy: { sortOrder: "asc" },
        take: 1
      },
      _count: {
        select: { photos: { where: publicPhotoWhere } }
      }
    }
  });

  return (
    <div className="flex flex-col gap-4 rounded-xl border border-border bg-surface/92 p-3 sm:gap-6 sm:p-8">
      <div className="flex items-baseline gap-4">
        <span aria-hidden="true" className="font-meta mb-1 text-[0.6875rem] font-semibold tracking-[0.18em] text-accent-text">
          01
        </span>
        <h1 className="font-display text-4xl font-semibold tracking-[-0.04em]">
          {t("title")}
        </h1>
      </div>

      {events.length === 0 ? (
        <p className="py-16 text-center text-fg-subtle">{t("empty")}</p>
      ) : (
        <GalleryAlbums
          base={base}
          albums={events.map((event) => ({
            id: event.id,
            slug: event.slug,
            title: pickText(locale, event.titleEn, event.titleZh),
            alternate: (locale === "zh" ? event.titleEn : event.titleZh) ?? "",
            date: formatDateRange(event.dateStart, event.dateEnd) || "",
            location: event.location || "",
            count: event._count.photos,
            cover: event.coverPhoto ?? event.photos[0] ?? null
          }))}
        />
      )}
    </div>
  );
}
