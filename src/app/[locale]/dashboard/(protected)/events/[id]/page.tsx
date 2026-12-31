import EventWorkspaceHeader from "@/components/events/EventWorkspaceHeader";
import { pickText } from "@/lib/content";
import { notFound } from "next/navigation";
import { getTranslations, getLocale } from "next-intl/server";
import { prisma } from "@/lib/db";
import { requireUser } from "@/lib/auth";
import { ownerBasePath } from "@/lib/owner";
import {
  getCreditProfiles,
  getSiteSettings,
  resolveCreditTerm,
  resolveSubjectTerm
} from "@/lib/settings";
import { Link } from "@/i18n/navigation";
import EventForm from "@/components/admin/EventForm";
import PhotoManager, { type AdminPhoto } from "@/components/admin/PhotoManager";
import ConfirmSubmit from "@/components/admin/ConfirmSubmit";
import { deleteEvent, publishEvent, updateEvent } from "../actions";
import { getAdminPhotoPage } from "@/lib/adminPhotoPage";

export default async function EditEventPage({
  params
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;
  const t = await getTranslations("adminEvents");
  const tc = await getTranslations("common");
  const tw = await getTranslations("eventWorkspace");
  const locale = await getLocale();
  const user = await requireUser(locale);
  const settings = await getSiteSettings(user.id);
  const creditTerm = resolveCreditTerm(settings, locale, tc("creditTerm"));
  const subjectTerm = resolveSubjectTerm(settings, locale, tc("subjectTerm"));

  const event = await prisma.event.findFirst({
    where: { id, ownerId: user.id },
    include: {
      bookingEvent: { where: { ownerId: user.id }, select: { id: true } },
      _count: { select: { photos: { where: { pendingBatchId: { not: null } } } } }
    }
  });
  if (!event) notFound();

  const [profiles, photoPage] = await Promise.all([
    getCreditProfiles(user.id),
    getAdminPhotoPage({ eventId: event.id, ownerId: user.id })
  ]);
  const creditProfiles = profiles.map((c) => ({
    creditName: c.creditName,
    socialLinks: c.socialLinks.map((s) => ({ platform: s.platform, url: s.url }))
  }));

  const pendingCount = event._count.photos;
  const photos: AdminPhoto[] = photoPage?.items ?? [];

  return (
    <div className="flex flex-col gap-4 sm:gap-7">
      <EventWorkspaceHeader
        title={pickText(locale, event.titleEn, event.titleZh)}
        galleryId={event.id}
        bookingId={event.bookingEvent?.id}
        active="gallery"
        preview={event.published && (
          <Link
            href={ownerBasePath(user.username) + "/gallery/" + event.slug}
            className="inline-flex min-h-11 items-center text-sm font-semibold text-accent underline underline-offset-4"
          >
            {t("viewPublic")}
          </Link>
        )}
      />

      {!event.published && (
        <div className="flex flex-wrap items-center justify-between gap-4 rounded-xl border border-accent/35 bg-accent-surface px-4 py-3.5">
          <div className="min-w-0 flex-1">
            <p className="text-sm font-semibold text-fg">{t("draftBannerTitle")}</p>
            <p className="mt-0.5 text-xs text-fg-muted">{t("draftBannerHint")}</p>
          </div>
          <form
            action={async (fd: FormData) => {
              "use server";
              await publishEvent(fd);
            }}
          >
            <input type="hidden" name="id" value={event.id} />
            <button
              type="submit"
              className="inline-flex min-h-10 items-center justify-center rounded-lg bg-fg px-4 py-2 text-sm font-semibold text-page transition hover:opacity-85 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-fg/40"
            >
              {t("publishAlbumNow")}
            </button>
          </form>
        </div>
      )}

      <section
        id="photos"
        className="scroll-mt-6 flex flex-col gap-4"
      >
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h2 className="flex items-baseline gap-2 text-lg font-semibold">
            {t("photos")}
            <span className="font-meta text-sm font-normal text-fg-muted">{photoPage?.total ?? 0}</span>
          </h2>
          <Link
            href={`/dashboard/events/${event.id}/photos`}
            data-tour="add-photos"
            className="inline-flex min-h-11 items-center justify-center rounded-lg bg-fg px-4 py-2 text-sm font-semibold text-page transition hover:opacity-85 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-fg/40"
          >
            {pendingCount > 0
              ? t("resumePhotos", { count: pendingCount })
              : `+ ${t("addPhotos")}`}
          </Link>
        </div>
        <PhotoManager
          photos={photos}
          eventId={event.id}
          nextCursor={photoPage?.nextCursor}
          creditProfiles={creditProfiles}
          creditTerm={creditTerm}
          subjectTerm={subjectTerm}
        />
      </section>

      <section className="border-t border-border pt-6">
        <h2 className="mb-4 text-lg font-semibold">{t("editEvent")}</h2>
        <EventForm
          action={updateEvent}
          submitLabel={tc("save")}
          cancelHref="/dashboard/events"
          initial={{
            id: event.id,
            titleEn: event.titleEn,
            titleZh: event.titleZh,
            slug: event.slug,
            dateStart: event.dateStart ? event.dateStart.toISOString().slice(0, 10) : "",
            dateEnd: event.dateEnd ? event.dateEnd.toISOString().slice(0, 10) : "",
            location: event.location,
            descriptionEn: event.descriptionEn,
            descriptionZh: event.descriptionZh,
            published: event.published
          }}
        />
      </section>

      <section className="rounded-xl border border-danger-border bg-danger-surface/40 p-5">
        <h2 className="text-lg font-semibold text-danger-strong">{tc("dangerZone")}</h2>
        <p className="mt-1 text-sm text-fg-subtle">{t("confirmDeleteEvent")}</p>
        {event.bookingEvent && <p className="mt-2 text-sm text-fg-muted">{tw("galleryDeleteHint")}</p>}
        <div className="mt-4">
          <DeleteEventButton
            id={event.id}
            label={t("deleteEvent")}
            confirmText={t("confirmDeleteEvent")}
          />
        </div>
      </section>
    </div>
  );
}

function DeleteEventButton({
  id,
  label,
  confirmText
}: {
  id: string;
  label: string;
  confirmText: string;
}) {
  return (
    <form action={deleteEvent}>
      <input type="hidden" name="id" value={id} />
      <ConfirmSubmit label={label} confirmText={confirmText} />
    </form>
  );
}
