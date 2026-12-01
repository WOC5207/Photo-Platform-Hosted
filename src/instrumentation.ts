/**
 * Next.js runs register() once when the server process boots. We use it to
 * resume any pending-photo compression that a previous process left unfinished
 * (rows stuck in "processing" whose worker died mid-encode).
 *
 * Node runtime only — the Edge runtime cannot touch Prisma, Sharp or the disk.
 */
export async function register() {
  // Next.js replaces NEXT_RUNTIME at build time and removes branches for the
  // other runtime. Keep the Node-only import inside a positive runtime check;
  // an early-return guard still leaves Sharp and filesystem modules reachable
  // while webpack compiles the Edge instrumentation bundle.
  if (process.env.NEXT_RUNTIME === "nodejs") {
    const { sweepPendingCompression } = await import("./lib/compressionWorker");
    const { sweepPendingModeration } = await import("./lib/moderationWorker");
    const { sweepPhotoSubjects } = await import("./lib/subjectDetectionWorker");
    const { sweepRenditions } = await import("./lib/renditionWorker");
    const { sweepUploadTemp } = await import("./lib/multipartUpload");
    const { sweepDownloadCopies } = await import("./lib/images");
    // Temp upload directories orphaned by a crash (an OOM kill skips the
    // per-request cleanup) would otherwise sit on the photos volume forever.
    void sweepUploadTemp().catch((err) =>
      console.error("Upload temp sweep failed:", err)
    );
    // Download copies the old download route left beside masters, outside quota.
    void sweepDownloadCopies().catch((err) =>
      console.error("Download copy sweep failed:", err)
    );
    // Don't block startup on the sweep; let it run in the background.
    void sweepPendingCompression().catch((err) =>
      console.error("Pending compression sweep failed:", err)
    );
    void sweepPendingModeration().catch((err) =>
      console.error("Pending moderation sweep failed:", err)
    );
    // Backfills subject positions for photos that predate detection; it waits
    // for the compression burst to pass and works one photo at a time.
    void sweepPhotoSubjects().catch((err) =>
      console.error("Subject detection sweep failed:", err)
    );
    // Redoes older photos' web sizes (the 3840 px size, blurred placeholder
    // and sharper colour); it takes at most half the image-processing slots.
    void sweepRenditions().catch((err) =>
      console.error("Rendition sweep failed:", err)
    );
  }
}
