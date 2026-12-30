import { getTranslations, getLocale } from "next-intl/server";
import { requireUser } from "@/lib/auth";
import { Link } from "@/i18n/navigation";
import { getSiteSettings, resolveCreditTerm } from "@/lib/settings";
import { prisma } from "@/lib/db";
import { photoUrls } from "@/lib/photoUrls";
import { pickText } from "@/lib/content";
import { buttonClasses } from "@/components/ui/Button";
import PageHeader from "@/components/ui/PageHeader";
import { restartOnboardingTour } from "./tourActions";

export default async function AdminDashboardPage() {
  const t = await getTranslations("admin");
  const tc = await getTranslations("common");
  const tt = await getTranslations("tour");
  const tw = await getTranslations("eventWorkspace");
  const locale = await getLocale();
  const user = await requireUser(locale);
  const ta = await getTranslations("adminEvents");
  const select = {
    id: true, titleEn: true, titleZh: true, published: true,
    coverPhoto: { where: { pendingBatchId: null }, select: { id: true } }
  } as const;
  // Unfinished uploads take precedence over the most recently edited event.
  // Scope both queries to the current photographer, including for admins.
  const pending = { pendingBatchId: { not: null } };
  const [settings, latest, unfinished] = await Promise.all([
    getSiteSettings(user.id),
    prisma.event.findFirst({
      where: { ownerId: user.id },
      orderBy: [{ updatedAt: "desc" }, { id: "desc" }],
      select
    }),
    prisma.event.findFirst({
      where: { ownerId: user.id, photos: { some: pending } },
      orderBy: [{ updatedAt: "desc" }, { id: "desc" }],
      select: { ...select, _count: { select: { photos: { where: pending } } } }
    })
  ]);
  const event = unfinished ?? latest;
  const creditTerm = resolveCreditTerm(settings, locale, tc("creditTerm"));
  const destinations = [
    {
      href: "/dashboard/events",
      title: tw("listTitle"),
      hint: tw("listDescription")
    },
    {
      href: "/dashboard/equipment",
      title: t("equipment"),
      hint: t("equipmentCardHint")
    },
    {
      href: "/dashboard/sharing-posters",
      title: t("sharingPosters"),
      hint: t("sharingPostersCardHint")
    },
    ...(settings.creditProfilesEnabled
      ? [
          {
            href: "/dashboard/credits",
            title: t("credits", { term: creditTerm }),
            hint: t("creditsCardHint")
          }
        ]
      : []),
    {
      href: "/dashboard/settings",
      title: t("site"),
      hint: t("siteCardHint")
    },
    {
      href: "/dashboard/storage",
      title: t("myStorage"),
      hint: t("resourceMonitorCardHint")
    }
  ];

  return (
    <div className="flex flex-col gap-5 sm:gap-7">
      <PageHeader
        title={t("dashboard")}
        description={t("welcome")}
        action={
          <>
            <Link href="/dashboard/events/new" className={buttonClasses({ variant: "primary" })}>+ {tw("newEvent")}</Link>
            <Link href="/dashboard/preparation/slots" className={buttonClasses()}>{tw("allSlots")}</Link>
          </>
        }
      />
      {event && (
        <section aria-labelledby="recent-event" className="flex flex-wrap items-center gap-3 border-y border-border bg-control/60 p-4 sm:gap-4">
          {event.coverPhoto && (
            // eslint-disable-next-line @next/next/no-img-element
            <img src={photoUrls(event.id, event.coverPhoto.id).thumb} alt="" width={64} height={64} className="h-16 w-16 rounded-md object-cover" />
          )}
          <div className="min-w-0 flex-1 basis-36">
            <h2 id="recent-event" className="font-meta text-[0.6875rem] uppercase tracking-widest text-fg-muted">
              {tw(unfinished ? "pendingUpload" : "recentEvent")} · {tw(event.published ? "published" : "draft")}
            </h2>
            <Link href={`/dashboard/events/${event.id}`} className="font-display mt-1 block text-xl font-semibold underline-offset-4 [overflow-wrap:anywhere] hover:underline">
              {pickText(locale, event.titleEn, event.titleZh)}
            </Link>
          </div>
          <Link
            href={`/dashboard/events/${event.id}/photos`}
            className={buttonClasses({ variant: unfinished ? "primary" : "secondary", className: "max-sm:w-full" })}
          >
            {unfinished ? ta("resumePhotos", { count: unfinished._count.photos }) : ta("addPhotos")}
            <span aria-hidden="true">→</span>
          </Link>
        </section>
      )}
      <ol className="grid gap-3 md:grid-cols-2">
        {destinations.map((destination, index) => (
          <li
            key={destination.href}
            className={index === 0 ? "md:col-span-2" : ""}
          >
          <Link
            href={destination.href}
            data-tour={destination.href === "/dashboard/events" ? "events-card" : undefined}
            className={`group flex h-full items-start justify-between gap-4 rounded-xl border border-border bg-surface p-4 sm:p-5 transition-[border-color,background-color,transform] duration-150 hover:border-accent/30 hover:bg-raised focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/40 ${
              index === 0 ? "sm:min-h-32" : "sm:min-h-28"
            }`}
          >
            <div className="flex min-w-0 gap-4">
              <span className="font-meta mt-1 text-[0.6875rem] font-semibold tracking-[0.14em] text-accent-text">
                {String(index + 1).padStart(2, "0")}
              </span>
              <div>
                <h2
                  className={
                    index === 0
                      ? "font-display text-2xl font-semibold tracking-[-0.025em] sm:text-3xl"
                      : "text-base font-semibold"
                  }
                >
                  {destination.title}
                </h2>
                <p className="ui-pretty mt-1 max-w-2xl text-sm leading-5 sm:mt-2 sm:leading-6 text-fg-subtle">
                  {destination.hint}
                </p>
              </div>
            </div>
            <span
              aria-hidden="true"
              className="mt-0.5 text-xl text-fg-faint transition-transform motion-safe:group-hover:translate-x-1 group-hover:text-accent"
            >
              →
            </span>
          </Link>
          </li>
        ))}
      </ol>
      {user.tourCompletedAt !== null && (
        <form action={restartOnboardingTour}>
          <button
            type="submit"
            className="inline-flex min-h-11 items-center text-xs text-fg-subtle underline underline-offset-4 hover:text-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/40"
          >
            {tt("replay")}
          </button>
        </form>
      )}
    </div>
  );
}
