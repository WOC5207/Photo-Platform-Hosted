import { getTranslations } from "next-intl/server";
import { getCurrentUser } from "@/lib/auth";
import { prisma } from "@/lib/db";
import { ownerName } from "@/lib/owner";
import { siteImageUrl } from "@/lib/images";
import { Link } from "@/i18n/navigation";
import LanguageSwitcher from "@/components/LanguageSwitcher";
import ThemeToggle from "@/components/ThemeToggle";
import SiteModeSwitch from "@/components/SiteModeSwitch";
import DirectorySearch from "@/components/DirectorySearch";
import EmptyState from "@/components/ui/EmptyState";
import { buttonClasses } from "@/components/ui/Button";

// Lists live accounts — never prerender.
export const dynamic = "force-dynamic";

/**
 * The root of the platform: every photographer hosted here.
 *
 * This is what pinhaoshe.ca serves now; the admin's own site is just another
 * /u/<username> with no special case. Suspended accounts are excluded, which
 * is the same rule resolveOwner applies to their site directly.
 */
export default async function DirectoryPage() {
  const [t, tc, nav, archive] = await Promise.all([
    getTranslations("directory"), getTranslations("common"), getTranslations("nav"), getTranslations("album3d")
  ]);

  type DirectoryRow = {
    id: string;
    username: string;
    displayName: string;
    logo: string | null;
    albumCount: bigint;
    photoCount: bigint;
    thumbEventId: string | null;
    thumbPhotoId: string | null;
  };
  const [viewer, owners] = await Promise.all([getCurrentUser(), prisma.$queryRaw<DirectoryRow[]>`
    SELECT
      u."id",
      u."username",
      u."displayName",
      s."logo",
      (SELECT COUNT(*) FROM "Event" e
        WHERE e."ownerId" = u."id" AND e."published" = true) AS "albumCount",
      (SELECT COUNT(*) FROM "Photo" p
        INNER JOIN "Event" e ON e."id" = p."eventId"
        WHERE e."ownerId" = u."id" AND e."published" = true
          AND p."pendingBatchId" IS NULL AND p."uploadState" = 'ready'
          AND p."moderationStatus" IN ('not_required', 'approved')) AS "photoCount",
      thumb."eventId" AS "thumbEventId",
      thumb."photoId" AS "thumbPhotoId"
    FROM "User" u
    LEFT JOIN "SiteSettings" s ON s."ownerId" = u."id"
    LEFT JOIN LATERAL (
      SELECT e."id" AS "eventId", p."id" AS "photoId"
      FROM "Event" e
      INNER JOIN LATERAL (
        SELECT candidate."id"
        FROM "Photo" candidate
        WHERE candidate."eventId" = e."id"
          AND candidate."pendingBatchId" IS NULL
          AND candidate."uploadState" = 'ready'
          AND candidate."moderationStatus" IN ('not_required', 'approved')
        ORDER BY (candidate."id" = e."coverPhotoId") DESC,
          candidate."sortOrder" ASC, candidate."createdAt" ASC
        LIMIT 1
      ) p ON true
      WHERE e."ownerId" = u."id" AND e."published" = true
      ORDER BY e."dateStart" DESC NULLS LAST, e."createdAt" DESC
      LIMIT 1
    ) thumb ON true
    WHERE u."status" = 'active' AND thumb."photoId" IS NOT NULL
    ORDER BY u."createdAt" ASC
  `]);
  const accountHref = viewer ? "/dashboard" : "/login";
  const accountLabel = viewer ? nav("profileManagement") : t("login");

  const cards = owners.map((owner) => ({
    username: owner.username,
    name: ownerName(owner),
    logoUrl: siteImageUrl(owner.logo ?? ""),
    cover: owner.thumbEventId && owner.thumbPhotoId
      ? { eventId: owner.thumbEventId, photoId: owner.thumbPhotoId }
      : null,
    albumCount: Number(owner.albumCount),
    photoCount: Number(owner.photoCount)
  }));

  return (
    <main id="main-content" tabIndex={-1} className="ui-page-enter mx-auto flex min-h-dvh w-full max-w-7xl flex-col gap-4 px-4 pb-12 sm:gap-6 sm:px-7">
      <header className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1 border-b border-border py-2 sm:py-4">
        <span className="text-sm font-extrabold uppercase tracking-tight max-[380px]:text-xs max-[359px]:sr-only sm:text-2xl">
          {archive("brandTop")}
        </span>
        <nav aria-label={t("tools")} className="order-last grid w-full grid-cols-2 gap-2 sm:flex sm:justify-end lg:order-none lg:w-auto lg:flex-1">
          {(["cosplan", "sharingPoster"] as const).map((tool) => (
            <Link
              key={tool}
              href={tool === "cosplan" ? "/cosplan" : "/sharing-poster"}
              aria-label={t(tool)}
              className="inline-flex min-h-11 items-center justify-center gap-2 rounded-lg border border-border px-2 text-sm font-medium text-fg-muted transition-colors hover:border-accent hover:text-fg sm:px-4"
            >
              <span className="sm:hidden">{t(`${tool}Short`)}</span>
              <span className="hidden sm:block">{t(tool)}</span>
              <span aria-hidden="true" className="text-lg">↗</span>
            </Link>
          ))}
        </nav>
        <div className="flex items-center gap-2 max-[380px]:gap-1 max-[359px]:w-full max-[359px]:justify-between sm:gap-3">
          <SiteModeSwitch current="classic" compact caption="whitespace-nowrap text-[0.6875rem] sm:text-sm" />
          <LanguageSwitcher compact />
          <ThemeToggle label={tc("toggleTheme")} compact />
          <Link href={accountHref} className="inline-flex min-h-11 items-center rounded-lg bg-fg px-3 text-sm font-semibold text-page transition-colors hover:bg-accent-text">
            {accountLabel}
          </Link>
        </div>
      </header>
      <div className="flex items-baseline gap-3 pt-1 sm:pt-4">
        <span aria-hidden="true" className="font-meta text-[0.6875rem] font-semibold tracking-[0.18em] text-accent-text">01</span>
        <div>
          <h1 className="font-display ui-balance text-[2rem] font-semibold leading-tight tracking-[-0.04em] sm:text-5xl">{t("title")}</h1>
          <p className="ui-pretty mt-1 hidden text-sm leading-6 text-fg-muted sm:block">{t("subtitle")}</p>
        </div>
      </div>

      {cards.length === 0 ? (
        <EmptyState title={t("empty")} description={t("emptyHint")}
          action={<Link href={accountHref} className={buttonClasses({ variant: "secondary" })}>{accountLabel}</Link>}
        />
      ) : (
        <DirectorySearch owners={cards} />
      )}
    </main>
  );
}
