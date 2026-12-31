"use client";

import { useEffect, useRef, useState } from "react";
import { lessMotion } from "@/lib/motion";
import { useTranslations } from "next-intl";
import {
  usePendingUploadQueue,
  type AssignedCredit,
  type CreditProfile,
  type PendingPhotoValue
} from "./usePendingUploadQueue";
import WizardStepper from "./WizardStepper";
import UploadStep from "./UploadStep";
import CompressionStep from "./CompressionStep";
import CreditsStep from "./CreditsStep";
import ConfirmStep, { buildCreditGroups, type PublishPhase } from "./ConfirmStep";
import { btnCls, formatBytes, primaryBtnCls } from "./ui";
import { publishEvent } from "@/app/[locale]/dashboard/(protected)/events/actions";
import { useUnsavedChanges } from "@/hooks/useUnsavedChanges";
import { useConfirm } from "@/components/ui/ConfirmDialog";

export default function PhotoWizard({
  eventId,
  initialPendingPhotos,
  allowOriginal,
  uploadMaxBytes,
  creditProfiles,
  creditTerm,
  subjectTerm,
  moderationEnabled,
  albumPublished = true,
  onPublished
}: {
  eventId: string;
  initialPendingPhotos: PendingPhotoValue[];
  allowOriginal: boolean;
  uploadMaxBytes: number;
  creditProfiles: CreditProfile[];
  creditTerm: string;
  subjectTerm: string;
  moderationEnabled: boolean;
  /** False when the target album is still a hidden draft. */
  albumPublished?: boolean;
  /** Where to go once published; the classic event page when not given. */
  onPublished?: () => void;
}) {
  const t = useTranslations("adminEvents");
  const tw = useTranslations("photoWizard");
  const tc = useTranslations("common");

  const { confirm, dialog: confirmDialog } = useConfirm();
  const queue = usePendingUploadQueue({
    eventId,
    initialPendingPhotos,
    uploadMaxBytes,
    confirmRemoveReady: (name) =>
      confirm({ message: t("removePendingFileConfirm", { name }) }),
    confirmClear: (count, totalBytes) =>
      confirm({
        message: t("clearPendingQueueConfirm", {
          count,
          size: formatBytes(totalBytes)
        })
      })
  });

  const [stepIndex, setStepIndex] = useState(0);
  const [creditsByPhoto, setCreditsByPhoto] = useState<
    Record<string, AssignedCredit[]>
  >({});
  const [commentByPhoto, setCommentByPhoto] = useState<Record<string, string>>(
    {}
  );
  const [ackUncredited, setAckUncredited] = useState(false);
  const [publishAlbum, setPublishAlbum] = useState(false);
  const [publishPhase, setPublishPhase] = useState<PublishPhase>("idle");
  const [publishedCount, setPublishedCount] = useState(0);
  const guidanceTimer = useRef<number | null>(null);
  const navigationStarted = useRef(false);
  const stepContentRef = useRef<HTMLElement>(null);
  const previousStep = useRef(stepIndex);
  const hasDraft =
    publishPhase !== "success" &&
    (queue.files.length > 0 ||
      Object.keys(creditsByPhoto).length > 0 ||
      Object.keys(commentByPhoto).length > 0);
  useUnsavedChanges(hasDraft, tc("unsavedNavigationConfirm"));

  useEffect(() => {
    if (publishPhase !== "success" || navigationStarted.current) return;
    navigationStarted.current = true;

    // Wait until the successful render has cleared the unsaved-change guard
    // before leaving the wizard. Navigating in publish() itself races React's
    // effect cleanup and causes browsers to show a misleading leave-site
    // warning after every successful publish.
    if (onPublished) {
      onPublished();
      return;
    }
    const eventManagerUrl = new URL(window.location.href);
    eventManagerUrl.pathname = eventManagerUrl.pathname.replace(
      /\/photos\/?$/,
      ""
    );
    eventManagerUrl.search = "";
    eventManagerUrl.hash = "photos";
    window.location.replace(eventManagerUrl);
  }, [publishPhase, onPublished]);

  const steps = [
    { key: "upload", label: tw("stepUpload") },
    { key: "compress", label: tw("stepCompress") },
    { key: "credits", label: creditTerm },
    { key: "confirm", label: tw("stepConfirm") }
  ];

  useEffect(() => {
    if (previousStep.current === stepIndex) return;
    previousStep.current = stepIndex;
    const section = stepContentRef.current;
    if (!section) return;
    section.focus({ preventScroll: true });
    section.scrollIntoView({ block: "start", behavior: "instant" });
  }, [stepIndex]);

  useEffect(() => () => {
    if (guidanceTimer.current !== null) window.clearTimeout(guidanceTimer.current);
  }, []);

  // Transfers must finish before advancing, but background compression need
  // not: compressing photos are browsable and get credited while the server
  // finishes them; only Publish waits for compression to complete.
  const failedCount = queue.files.filter((item) => item.state === "failed").length;
  const uploadsSettled =
    queue.browsableFiles.length > 0 &&
    failedCount === 0 &&
    !queue.transferWorking &&
    !queue.clearing;
  const publishing = publishPhase === "publishing";
  // Photos still lacking a credit once the credits step is reached. The
  // no-credit warning and its acknowledgement now live on that step, so the
  // acknowledgement is what gates advancing to Confirm.
  const uncreditedCount = queue.browsableFiles.filter(
    (item) => (creditsByPhoto[item.photoId] ?? []).length === 0
  ).length;
  // Advancing past the compression step requires every photo to have a size
  // chosen (none left awaiting) — that choice is what starts compression. The
  // encode itself may still be running: it finishes in the background while the
  // user credits, and only Publish waits for it.
  const canContinue =
    stepIndex === 0
      ? uploadsSettled
      : stepIndex === 1
        ? queue.browsableFiles.length > 0 &&
          failedCount === 0 &&
          !queue.transferWorking &&
          queue.awaitingCount === 0
        : stepIndex === 2
          ? failedCount === 0 &&
            (uncreditedCount === 0 || ackUncredited)
          : true;
  const canPublish =
    queue.browsableFiles.length > 0 &&
    failedCount === 0 &&
    !publishing &&
    !queue.queueWorking;
  const continueHint =
    failedCount > 0
      ? tw("resolveFailedFiles", { count: failedCount })
      : stepIndex === 0 && queue.files.length > 0 && !uploadsSettled
      ? tw("waitUploads")
      : stepIndex === 1 && queue.awaitingCount > 0
        ? tw("chooseSizeToContinue", { count: queue.awaitingCount })
        : stepIndex === 2 && uncreditedCount > 0 && !ackUncredited
          ? tw("ackCreditsToContinue")
          : stepIndex === 3 && queue.queueWorking
            ? tw("finishingCompression")
          : null;
  const forwardLabel =
    stepIndex === 0
      ? tw("continueToCompression")
      : stepIndex === 1
        ? tw("continueToCredits", { term: creditTerm })
        : stepIndex === 2
          ? tw("continueToReview")
          : publishing
            ? tw("publishing")
            : tw("publish", { count: queue.browsableFiles.length });
  const hasGuidanceTarget =
    failedCount > 0 ||
    (stepIndex === 0 &&
      queue.files.length === 0 &&
      !queue.clearing) ||
    (stepIndex === 1 && queue.awaitingCount > 0) ||
    (stepIndex === 2 &&
      uncreditedCount > 0 &&
      !ackUncredited);
  const emptyUpload = stepIndex === 0 && queue.files.length === 0;
  const forwardDisabled =
    publishing ||
    (stepIndex < steps.length - 1
      ? !canContinue && !hasGuidanceTarget
      : !canPublish);

  function guideToElement(id: string) {
    const target = document.getElementById(id);
    if (!target) return;

    document
      .querySelectorAll<HTMLElement>("[data-guidance-active='true']")
      .forEach((element) => delete element.dataset.guidanceActive);
    if (guidanceTimer.current !== null) {
      window.clearTimeout(guidanceTimer.current);
    }
    target.dataset.guidanceActive = "true";
    target.scrollIntoView({
      behavior: lessMotion() ? "instant" : "smooth",
      block: "center"
    });
    target.focus({ preventScroll: true });
    guidanceTimer.current = window.setTimeout(() => {
      delete target.dataset.guidanceActive;
      guidanceTimer.current = null;
    }, 1800);
  }

  function guideToRequiredAction() {
    if (failedCount > 0) {
      if (stepIndex !== 0) {
        setStepIndex(0);
        window.setTimeout(() => guideToElement("wizard-upload-status"), 0);
      } else {
        guideToElement("wizard-upload-status");
      }
      return;
    }
    if (stepIndex === 0 && queue.files.length === 0) {
      guideToElement("wizard-upload-action");
      return;
    }
    if (stepIndex === 1 && queue.awaitingCount > 0) {
      guideToElement("wizard-compression-actions");
      return;
    }
    if (stepIndex === 2 && uncreditedCount > 0 && !ackUncredited) {
      guideToElement("wizard-uncredited-action");
    }
  }

  function handleForward() {
    if (stepIndex < steps.length - 1 && !canContinue) {
      guideToRequiredAction();
      return;
    }
    if (stepIndex < steps.length - 1) {
      setStepIndex((current) =>
        Math.min(steps.length - 1, current + 1)
      );
      return;
    }
    void publish();
  }

  function assignCredits(photoIds: string[], credits: AssignedCredit[]) {
    setCreditsByPhoto((current) => {
      const next = { ...current };
      for (const photoId of photoIds) {
        if (credits.length === 0) delete next[photoId];
        else next[photoId] = credits;
      }
      return next;
    });
    // A changed credit assignment invalidates a previous "publish without
    // credit" acknowledgement.
    setAckUncredited(false);
  }

  function assignComment(photoIds: string[], comment: string) {
    setCommentByPhoto((current) => {
      const next = { ...current };
      const trimmed = comment.trim();
      for (const photoId of photoIds) {
        if (trimmed.length === 0) delete next[photoId];
        else next[photoId] = trimmed;
      }
      return next;
    });
  }

  async function publish() {
    if (publishing || queue.locked) return;
    const groups = buildCreditGroups(queue.readyFiles, creditsByPhoto);
    if (groups.length === 0) return;
    setPublishPhase("publishing");
    queue.setLocked(true);
    let published = publishedCount;
    let failed: false | "error" | "quotaError" = false;
    try {
      // Sequential, one PATCH per credit group: each call is idempotent for
      // its exact id set, so a retry after a mid-sequence failure simply
      // resumes with the groups that are still pending.
      for (const group of groups) {
        const ok = await queue.finalizeBatch(
          group.items,
          group.credits,
          commentByPhoto
        );
        if (ok !== true) {
          failed = ok === "quotaExceeded" ? "quotaError" : "error";
          break;
        }
        published += group.items.length;
      }
    } finally {
      queue.setLocked(false);
    }
    setPublishedCount(published);
    if (failed) {
      setPublishPhase(failed);
      return;
    }
    if (!albumPublished && publishAlbum) {
      const form = new FormData();
      form.set("id", eventId);
      await publishEvent(form).catch(() => undefined);
    }
    setPublishPhase("success");
    // The edit route was visited immediately before this wizard and may still
    // exist in Next's client router cache. A document-level replace guarantees
    // that the newly finalized photos are read from the server, while keeping
    // the current locale/base path and preventing Back from reopening an empty
    // completed wizard. The success effect performs that navigation after the
    // unsaved-change guard has been removed.
  }

  return (
    <div className="@container/wizard flex min-w-0 flex-col gap-4 sm:gap-6">
      <datalist id="known-credits">
        {creditProfiles.map((profile) => (
          <option key={profile.creditName} value={profile.creditName} />
        ))}
      </datalist>

      <WizardStepper
        steps={steps}
        currentIndex={stepIndex}
        onStepClick={(index) => {
          if (!publishing && index < stepIndex) setStepIndex(index);
        }}
        stepAriaLabel={(index, label) =>
          tw("stepAria", { current: index + 1, total: steps.length, name: label })
        }
      />

      <section
        ref={stepContentRef}
        tabIndex={-1}
        aria-label={tw("stepAria", {
          current: stepIndex + 1,
          total: steps.length,
          name: steps[stepIndex].label
        })}
        className="scroll-mt-[11rem] outline-none focus-visible:ring-2 focus-visible:ring-accent/30 sm:scroll-mt-32"
      >
        {stepIndex === 0 && (
          <UploadStep queue={queue} uploadMaxBytes={uploadMaxBytes} />
        )}
        {stepIndex === 1 && (
          <CompressionStep queue={queue} allowOriginal={allowOriginal} />
        )}
        {stepIndex === 2 && (
          <CreditsStep
            queue={queue}
            creditsByPhoto={creditsByPhoto}
            onAssign={assignCredits}
            commentByPhoto={commentByPhoto}
            onAssignComment={assignComment}
            creditProfiles={creditProfiles}
            creditTerm={creditTerm}
            subjectTerm={subjectTerm}
            ackUncredited={ackUncredited}
            onAckUncredited={setAckUncredited}
          />
        )}
        {stepIndex === 3 && (
          <ConfirmStep
            queue={queue}
            creditsByPhoto={creditsByPhoto}
            failedCount={failedCount}
            publishPhase={publishPhase}
            publishedCount={publishedCount}
            moderationEnabled={moderationEnabled}
            albumPublished={albumPublished}
            publishAlbum={publishAlbum}
            onPublishAlbumChange={setPublishAlbum}
          />
        )}
      </section>

      {/* Until a photo is queued the bar has nothing to move on to, so it
          stays below the picker instead of floating over it on a phone. */}
      <div className={`flex items-center justify-between gap-2 sm:gap-3 ${
        emptyUpload
          ? "border-t border-border pt-3"
          : "sticky bottom-[max(12px,env(safe-area-inset-bottom))] z-20 rounded-xl border border-accent/30 bg-raised p-2 shadow-[0_8px_28px_-14px_rgb(0_0_0/0.25)] sm:p-3"
      }`}>
        <button
          type="button"
          disabled={stepIndex === 0 || publishing}
          onClick={() => setStepIndex((current) => Math.max(0, current - 1))}
          className={`${btnCls} shrink-0 ${stepIndex === 0 ? "max-sm:hidden" : ""}`}
        >
          ← {tw("back")}
        </button>
        <div className="flex min-w-0 flex-1 items-center justify-end gap-2 max-sm:flex-col max-sm:items-stretch sm:gap-3">
          {continueHint && (
            <span
              id="wizard-forward-hint"
              role="status"
              className="max-w-md rounded-lg border border-accent/20 bg-accent-surface px-3 py-2 text-xs font-medium text-fg-muted"
            >
              {continueHint}
            </span>
          )}
          <button
            type="button"
            disabled={forwardDisabled}
            aria-describedby={continueHint ? "wizard-forward-hint" : undefined}
            data-tour="wizard-forward"
            onClick={handleForward}
            className={`${emptyUpload ? btnCls : primaryBtnCls} min-h-12 text-center max-sm:w-full max-sm:px-2! sm:px-6`}
          >
            {forwardLabel}
            {!publishing && stepIndex < steps.length - 1 ? " →" : ""}
          </button>
        </div>
      </div>
      {confirmDialog}
    </div>
  );
}
