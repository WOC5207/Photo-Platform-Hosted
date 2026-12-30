import { getTranslations, getLocale } from "next-intl/server";
import { prisma } from "@/lib/db";
import { ownerBasePath, resolveOwner } from "@/lib/owner";
import { pickText, formatCredits } from "@/lib/content";
import { photoUrls, siteImageUrl } from "@/lib/images";
import { formatDate, formatDateRange } from "@/lib/datetime";
import { Link } from "@/i18n/navigation";
import {
  getPublicSiteSettings,
  getPublicAnnouncements,
  getPublicPersonalLinks,
  resolveHomeTitle,
  resolveHomeSubtitle,
  resolveCreditTerm,
  resolveSubjectTerm,
  resolveHomeCreditsLabel
} from "@/lib/settings";
import EventPhotoStream from "@/components/EventPhotoStream";
import HomeHighlightsPanel, {
  type HighlightEventGroup,
  type HighlightAnnouncement
} from "@/components/HomeHighlightsPanel";
import HomeSearchBox from "@/components/HomeSearchBox";
import BookingCalendar, {
  type CalendarSession
} from "@/components/BookingCalendar";
import QuickStats from "@/components/QuickStats";
import PersonalLinksList, {
  type PersonalLinkItem
} from "@/components/PersonalLinksList";
import { wallClockNow } from "@/lib/timeZone";
import { publicPhotoWhere } from "@/lib/photoVisibility";
import { getPublicHomePhotoStreamPage } from "@/lib/homePhotoStream";
import { resolveHomeStreamLayout } from "@/lib/homePhotoStreamTypes";
import { getCurrentUser } from "@/lib/auth";
import EmptyState from "@/components/ui/EmptyState";
import { buttonClasses } from "@/components/ui/Button";

// Reads site settings + published events from the DB at request time (the
// DB isn't available during the Docker build), like the other public pages.
export const dynamic = "force-dynamic";

export default async function HomePage({
  params
}: {
  params: Promise<{ username: string }>;
}) {
  const { username } = await params;
  const t = await getTranslations("home");
  const tc = await getTranslations("common");
  const tg = await getTranslations("gallery");
  const tn = await getTranslations("nav");
  const locale = await getLocale();
  const owner = await resolveOwner(username);
  const viewer = await getCurrentUser();
  const base = ownerBasePath(owner.username);
  const settings = await getPublicSiteSettings(owner.id);

  const heroTitle = resolveHomeTitle(settings, locale, t("title"));
  const heroSubtitle = resolveHomeSubtitle(settings, locale, t("subtitle"));
  const creditTerm = resolveCreditTerm(settings, locale, tc("creditTerm"));
  const subjectTerm = resolveSubjectTerm(settings, locale, tc("subjectTerm"));
  const defaultCreditsLabel = locale === "zh" ? creditTerm : `${creditTerm}s`;
  const creditsLabel = resolveHomeCreditsLabel(settings, locale, defaultCreditsLabel);

  const today = wallClockNow(settings.timeZone);
  today.setUTCHours(0, 0, 0, 0);
  const bookingNow = wallClockNow(settings.timeZone);

  const [
    streamPage,
    highlightSourceEvents,
    bookingEvents,
    personalLinks,
    announcements,
    siteStatsRow
  ] = await Promise.all([
    getPublicHomePhotoStreamPage({ ownerId: owner.id, locale }),
    prisma.event.findMany({
      where: {
        ownerId: owner.id,
        published: true,
        photos: { some: { ...publicPhotoWhere, homeHighlight: true } }
      },
      orderBy: [{ dateStart: "desc" }, { createdAt: "desc" }],
      take: 6,
      include: {
        photos: {
          where: { ...publicPhotoWhere, homeHighlight: true },
          orderBy: [{ sortOrder: "asc" }, { createdAt: "asc" }],
          take: 8,
          include: { credits: { orderBy: { sortOrder: "asc" } } }
        }
      }
    }),
    settings.bookingEnabled
      ? prisma.bookingEvent.findMany({
          where: {
            ownerId: owner.id,
            open: true,
            days: { some: { date: { gte: today } } }
          },
          orderBy: [{ date: "asc" }, { createdAt: "asc" }],
          include: {
            days: {
              where: {
                date: { gte: today },
                slots: { some: { startTime: { gt: bookingNow } } }
              },
              orderBy: { date: "asc" },
              include: {
                slots: {
                  where: { startTime: { gt: bookingNow } },
                  include: {
                    _count: {
                      select: { bookings: { where: { status: "confirmed" } } }
                    }
                  }
                }
              }
            }
          }
        })
      : Promise.resolve([]),
    getPublicPersonalLinks(owner.id),
    getPublicAnnouncements(owner.id),
    prisma.$queryRaw<
      { photoCount: bigint; albumCount: bigint; creditCount: bigint }[]
    >`
      SELECT
        (SELECT COUNT(*) FROM "Photo" p
          INNER JOIN "Event" e ON e."id" = p."eventId"
          WHERE e."ownerId" = ${owner.id} AND e."published" = true
            AND p."pendingBatchId" IS NULL AND p."uploadState" = 'ready'
            AND p."moderationStatus" IN ('not_required', 'approved')) AS "photoCount",
        (SELECT COUNT(*) FROM "Event" e
          WHERE e."ownerId" = ${owner.id} AND e."published" = true) AS "albumCount",
        (SELECT COUNT(DISTINCT pc."creditName") FROM "PhotoCredit" pc
          INNER JOIN "Photo" p ON p."id" = pc."photoId"
          INNER JOIN "Event" e ON e."id" = p."eventId"
          WHERE e."ownerId" = ${owner.id} AND e."published" = true
            AND pc."creditName" <> '' AND p."pendingBatchId" IS NULL
            AND p."uploadState" = 'ready'
            AND p."moderationStatus" IN ('not_required', 'approved')) AS "creditCount"
    `
  ]);

  // Counts remain complete while the photo stream transports large portfolios
  // in bounded pages instead of making the initial homepage response unbounded.
  const siteStats = {
    photoCount: Number(siteStatsRow[0]?.photoCount ?? 0),
    albumCount: Number(siteStatsRow[0]?.albumCount ?? 0),
    creditCount: Number(siteStatsRow[0]?.creditCount ?? 0)
  };

  // One calendar entry per future day of each open event, so a multi-day event
  // shows up on every day it runs.
  const calendarSessions: CalendarSession[] = bookingEvents.flatMap((e) =>
    e.days.map((day) => ({
      date: formatDate(day.date),
      title: pickText(locale, e.titleEn, e.titleZh),
      token: e.token,
      remaining: day.slots.reduce(
        (n, s) => n + Math.max(0, s.capacity - s._count.bookings),
        0
      )
    }))
  );

  const personalLinkItems: PersonalLinkItem[] = personalLinks.map((l) => ({
    id: l.id,
    label: pickText(locale, l.labelEn, l.labelZh) || l.url,
    url: l.url
  }));

  const streamEvents = streamPage.events;

  // The highlights panel only shows events that have at least one photo the
  // admin explicitly marked for it (Photo.homeHighlight, toggled per photo
  // in the event editor) — distinct from both the cover photo (gallery
  // listing thumbnail) and the full per-event stream shown below in
  // "Recent work". An event with none marked simply doesn't get a tab yet.
  const highlightEvents: HighlightEventGroup[] = highlightSourceEvents
    .flatMap((e) => {
      if (e.photos.length === 0) return [];
      return [
        {
          slug: e.slug,
          title: pickText(locale, e.titleEn, e.titleZh),
          dateLabel: formatDateRange(e.dateStart, e.dateEnd) || null,
          photos: e.photos.map((p) => ({
            id: p.id,
            url: photoUrls(e.id, p.id).med,
            caption: formatCredits(p.credits),
            width: p.width,
            height: p.height
          }))
        }
      ];
    });

  const announcementItems: HighlightAnnouncement[] = announcements.map((a) => ({
    id: a.id,
    title: pickText(locale, a.titleEn, a.titleZh),
    body: pickText(locale, a.bodyEn, a.bodyZh),
    imageUrl: siteImageUrl(a.image)
  }));
  const hasHighlights = highlightEvents.length > 0 || announcementItems.length > 0;
  const hasStats = siteStats.photoCount > 0 || siteStats.albumCount > 0 || siteStats.creditCount > 0;
  const hasSidebar = calendarSessions.length > 0 || hasStats || personalLinkItems.length > 0;
  const isEmpty = streamEvents.length === 0 && !hasHighlights && !hasSidebar;

  return (
    <div className="flex flex-col gap-5 sm:gap-8 lg:gap-12">
      <div className="flex flex-col gap-4 border-b border-border pb-5 sm:gap-6 sm:pb-8 lg:flex-row lg:items-end lg:justify-between lg:gap-10">
        <div className="flex w-full min-w-0 max-w-4xl flex-col items-start">
          <div className="mb-1 flex w-full items-center justify-between gap-2 sm:mb-3">
            <span aria-hidden="true" className="font-meta text-[0.6875rem] font-semibold tracking-[0.18em] text-accent-text">
              {t("portfolioKicker")}
            </span>
            <Link href="/" className="inline-flex min-h-11 items-center gap-2 text-sm text-fg-muted transition-colors hover:text-accent-text lg:hidden">
              <span aria-hidden="true">←</span>
              {tn("directory")}
            </Link>
          </div>
          <h1 className="font-display ui-balance text-[2.5rem] font-semibold [overflow-wrap:anywhere] leading-[0.98] tracking-[-0.045em] sm:text-6xl lg:text-7xl">
            {heroTitle}
          </h1>
          <p className="ui-pretty mt-3 max-w-2xl text-base leading-6 text-fg-muted [overflow-wrap:anywhere] sm:mt-5 sm:text-lg">
            {heroSubtitle}
          </p>
          <div className="mt-5 grid w-full auto-cols-fr grid-flow-col gap-2 sm:mt-7 sm:flex sm:flex-wrap sm:items-center sm:gap-3">
            <Link
              href={`${base}/gallery`}
              className={buttonClasses({ variant: "primary", className: "text-center max-sm:px-2! max-[359px]:text-xs! sm:px-5" })}
            >
              {t("browseGallery")}
            </Link>
            {settings.bookingEnabled && (
              <Link
                href={`${base}/booking`}
                className={buttonClasses({ variant: "secondary", className: "text-center max-sm:px-2! max-[359px]:text-xs! sm:px-5" })}
              >
                {t("bookingButton")}
              </Link>
            )}
            <Link href="/" className={buttonClasses({ variant: "ghost", className: "max-lg:hidden!" })}>
              <span aria-hidden="true">←</span>
              {tn("directory")}
            </Link>
          </div>
        </div>

        <HomeSearchBox
          owner={owner.username}
          locale={locale}
          className="w-full lg:w-[27rem] lg:shrink-0 lg:pb-1"
          labels={{
            placeholder: t("searchPlaceholder", { creditTerm, subjectTerm }),
            searching: t("searching"),
            error: t("searchError"),
            retry: t("retrySearch"),
            noResults: t("noSearchResults")
          }}
        />
      </div>

      {hasHighlights && <HomeHighlightsPanel
        basePath={base}
        events={highlightEvents}
        announcements={announcementItems}
        announcementsEnabled={settings.announcementsEnabled}
        labels={{
          announcementsTab: t("announcementsTab"),
          noAnnouncements: t("noAnnouncements"),
          viewGallery: t("viewGallery")
        }}
      />}

      {isEmpty && (
        <EmptyState
          title={t("emptyPortfolioTitle")}
          description={viewer?.id === owner.id ? t("emptyPortfolioOwnerHint") : t("emptyPortfolioVisitorHint")}
          action={viewer?.id === owner.id ? <Link href="/dashboard/events" className={buttonClasses({ variant: "primary" })}>{t("emptyPortfolioAction")}</Link> : undefined}
        />
      )}

      {!isEmpty && <div className={`grid gap-8 ${hasSidebar ? "lg:grid-cols-[minmax(0,1fr)_21rem]" : ""} lg:items-start`}>
        {streamEvents.length > 0 && (
          <section className="flex min-w-0 flex-col gap-4 rounded-xl border border-border bg-surface/92 p-3 sm:gap-7 sm:p-7">
            <div className="flex items-center gap-3">
              <span aria-hidden="true" className="font-meta text-[0.6875rem] font-semibold tracking-[0.16em] text-accent">
                02
              </span>
              <h2 className="font-display text-2xl font-semibold tracking-[-0.025em]">
                {t("recentWork")}
              </h2>
            </div>
            <EventPhotoStream
              basePath={base}
              ownerUsername={owner.username}
              locale={locale}
              events={streamEvents}
              nextCursor={streamPage.nextCursor}
              layout={resolveHomeStreamLayout(settings.homeStreamLayout)}
              labels={{
                openPhoto: tg("openPhoto"),
                loadMore: t("streamLoadMore"),
                loading: t("streamLoading"),
                loadError: t("streamLoadError"),
                retry: t("streamRetry"),
                end: t("streamEnd"),
                loaded: t("streamLoaded", { count: "{count}" })
              }}
            />
          </section>
        )}

        <aside
          className={`flex flex-col gap-6 ${streamEvents.length === 0 ? "lg:col-span-2 lg:grid lg:grid-cols-3" : ""}`}
        >
          {settings.bookingEnabled && calendarSessions.length > 0 && (
            <BookingCalendar
              basePath={base}
              sessions={calendarSessions}
              timeZone={settings.timeZone}
            />
          )}
          {hasStats && <QuickStats
            stats={siteStats}
            title={t("quickStatsTitle")}
            photosLabel={t("quickStatsPhotos")}
            albumsLabel={t("quickStatsAlbums")}
            creditsLabel={creditsLabel}
          />}
          {personalLinkItems.length > 0 && <PersonalLinksList
            items={personalLinkItems}
            title={t("personalLinksTitle")}
          />}
        </aside>
      </div>}
    </div>
  );
}
