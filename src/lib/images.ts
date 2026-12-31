import "server-only";
import path from "path";
import { randomUUID } from "crypto";
import { promises as fs } from "fs";
import sharp from "sharp";
import exifReader from "exif-reader";
import { config } from "./config";
import { requestImagePurge } from "./cdnCache";
import {
  SUBJECT_DETECTION_VERSION,
  detectSubjectFromFile,
  type SubjectDetectionResult
} from "./subjectDetection";

// Keep each libvips operation modest; the application-level semaphore below
// limits how many independent uploads can invoke Sharp at once.
sharp.concurrency(1);
sharp.cache(false);

type ImageInput = Buffer | string;

function imagePipeline(input: ImageInput) {
  return sharp(input, {
    failOn: "warning",
    limitInputPixels: config.imageMaxPixels(),
    pages: 1
  });
}

export class ProcessingQueueFullError extends Error {}

export type PendingSourceFailure = "diskFull" | "storageUnavailable" | "tooManyPixels" | "invalidImage";

/**
 * Why storePendingSource refused a file, for the uploader to show: the photo
 * folder being full or unwritable is the server's problem, not the image's.
 */
export function pendingSourceFailure(error: unknown): PendingSourceFailure {
  const code = (error as NodeJS.ErrnoException | null)?.code;
  if (code === "ENOSPC" || code === "EDQUOT") return "diskFull";
  if (code === "EACCES" || code === "EPERM" || code === "EROFS") return "storageUnavailable";
  if (error instanceof Error && /pixel limit/i.test(error.message)) return "tooManyPixels";
  return "invalidImage";
}

function createProcessingSlot(limit: () => number, maxWaiting = Infinity) {
  let active = 0;
  const waiters: Array<() => void> = [];
  return async function withSlot<T>(work: () => Promise<T>): Promise<T> {
    if (active >= limit()) {
      if (waiters.length >= maxWaiting) throw new ProcessingQueueFullError();
      await new Promise<void>((resolve) => waiters.push(resolve));
    }
    active += 1;
    try {
      return await work();
    } finally {
      active -= 1;
      waiters.shift()?.();
    }
  };
}

/** Sharp work for signed-in tenants' uploads. */
export const withImageProcessingSlot = createProcessingSlot(() =>
  config.imageProcessingConcurrency()
);

/**
 * Sharp work that anonymous visitors can trigger (the Cosplan character image
 * proxy). Kept apart so a flood of public requests can never queue in front of
 * tenants' uploads, and bounded so the backlog fails fast instead of growing.
 */
export const withPublicImageImportSlot = createProcessingSlot(() => 1, 8);

export const ALLOWED_UPLOAD_TYPES: Record<string, string> = {
  "image/jpeg": "jpg",
  "image/png": "png",
  "image/webp": "webp",
  "image/tiff": "tif",
  "image/x-tiff": "tif"
};

export function resolveUploadExtension(file: {
  type: string;
  name: string;
}): string | null {
  const mimeExtension = ALLOWED_UPLOAD_TYPES[file.type.toLowerCase()];
  if (mimeExtension) return mimeExtension;

  // Some Windows/browser combinations do not provide a TIFF MIME type. Only
  // use the filename fallback for an absent/generic MIME; Sharp still parses
  // the bytes before anything is published.
  const mime = file.type.toLowerCase();
  const filenameExtension = path.extname(file.name).toLowerCase();
  if (
    (mime === "" || mime === "application/octet-stream") &&
    (filenameExtension === ".tif" || filenameExtension === ".tiff")
  ) {
    return "tif";
  }
  return null;
}

// Generated web sizes. sharp strips ALL metadata (EXIF/GPS/etc.) by default
// on output, which is exactly what we want for displayed images.
//
// The thumbnail is sized by its short side, not its width. At 480 px wide a
// 3:2 landscape thumbnail was only 320 px tall and a 3:1 panorama 160 px, so
// wherever a thumbnail fills a square, 4:3 or row-height tile (the upload
// wizard's album preview, the light table, the photo pickers) wide photos
// were stretched on 3x phone screens while portrait ones stayed sharp. Its
// long side is capped so a panorama's thumbnail stays a thumbnail.
//
// The -xl size is for 4K and Retina screens, where a full-screen photo at
// 2560 px was being stretched. It is only written for photos wider than
// 2560 px; anything narrower would just be a second copy of -full.
const SIZES = [
  { suffix: "thumb", width: 480, shortEdge: 480, maxEdge: 1440, quality: 70 },
  { suffix: "med", width: 1280, quality: 80 },
  { suffix: "full", width: 2560, quality: 85 },
  { suffix: "xl", width: 3840, quality: 82, minSourceWidth: 2561 }
] as const;

type RenditionSize = (typeof SIZES)[number];

/**
 * The generation of renditions written by this code, stored on Photo as
 * renditionVersion. 2: the -xl size, the blurred placeholder, and WebP's
 * sharper chroma subsampling, which keeps saturated edges (red costumes,
 * neon, hair colour) crisp instead of smearing them. Older photos are redone
 * by the boot-time sweep in renditionWorker.ts.
 */
export const RENDITION_VERSION = 2;

/** The widest rendition below -xl; a photo wider than this gets an -xl. */
const FULL_WIDTH = 2560;

/** Whether a photo has an -xl rendition, from its row. */
export function hasXlRendition(photo: { width: number; renditionVersion?: number | null }): boolean {
  return (photo.renditionVersion ?? 1) >= 2 && photo.width > FULL_WIDTH;
}

// libvips' "smart" (sharp YUV) chroma subsampling: about half again the
// encoding time of the default, which the server now has to spare.
const RENDITION_WEBP = { smartSubsample: true } as const;

/** The width a rendition is resized to, for a source of this (upright) size. */
function renditionWidth(size: RenditionSize, width: number, height: number): number {
  if (!("shortEdge" in size) || width <= 0 || height <= 0) return size.width;
  const scale = Math.min(
    size.shortEdge / Math.min(width, height),
    size.maxEdge / Math.max(width, height)
  );
  return Math.max(1, Math.round(width * scale));
}
// The thumbnail is generated synchronously at upload so the wizard has an
// instant preview; the background compression worker (re)generates the full
// rendition set — thumbnail included, so a thumbnail lost to a crash between
// the source write and the worker is always restored.
const THUMB_SIZE: RenditionSize = SIZES[0];

export type StoragePreset = "original" | "archive" | "balanced";
export type CandidatePreset = Exclude<StoragePreset, "original">;

export const STORAGE_PRESETS: readonly StoragePreset[] = [
  "original",
  "archive",
  "balanced"
];

const CANDIDATE_OPTIONS: Record<
  CandidatePreset,
  { maxEdge: number; quality: number }
> = {
  archive: { maxEdge: 6000, quality: 92 },
  balanced: { maxEdge: 4096, quality: 88 }
};

export function isStoragePreset(value: unknown): value is StoragePreset {
  return typeof value === "string" && STORAGE_PRESETS.includes(value as StoragePreset);
}

/**
 * Storage is keyed by owner id, never username: usernames are renameable, and a
 * rename must not mean moving files or rewriting URLs.
 *
 * Note the served URLs deliberately do NOT carry the owner — the serving routes
 * look it up from the row instead. That keeps URLs stable across a rename and
 * removes any chance of the path's owner disagreeing with the record's.
 */
export function userDir(ownerId: string): string {
  if (!ownerId || ownerId === "." || ownerId === ".." || /[\\/]/.test(ownerId)) {
    throw new Error("Invalid storage owner id");
  }
  const root = path.resolve(config.photosDir(), "u");
  const target = path.resolve(root, ownerId);
  if (target === root || !target.startsWith(`${root}${path.sep}`)) {
    throw new Error("Storage path escaped the owner root");
  }
  return target;
}

export function eventDir(ownerId: string, eventId: string): string {
  return path.join(userDir(ownerId), eventId);
}

export interface ProcessedUpload {
  width: number;
  height: number;
  origFilename: string;
  exif: PhotoExif;
  /** Total bytes written: the original plus every rendition. */
  bytes: number;
}

export interface PhotoExif {
  focalLengthMm: number | null;
  aperture: number | null;
  exposureTime: number | null;
  iso: number | null;
  takenAt: Date | null;
  cameraModel: string | null;
  lensModel: string | null;
}

// sharp already decodes the container and hands back the raw EXIF payload, so
// the common formats need no second read of the file. exif-reader parses that
// payload. It replaced exifr, which was last published in 2022, returned
// nothing at all for WebP, and leaked the file handle it opened when given a
// path — which Node 26 treats as a fatal error during garbage collection.
//
// libvips exposes no EXIF payload for TIFF, so that one format still needs the
// bytes read here. A TIFF file and an EXIF payload share the same header, so
// the same parser reads a TIFF directly. That read is bounded because an
// original may be 100 MB and this runs on NAS hardware; metadata sitting past
// the cap simply yields the all-null result the contract below already allows.
const EXIF_SCAN_BYTES = 4 * 1024 * 1024;

async function readExifScanBuffer(input: ImageInput): Promise<Buffer> {
  if (typeof input !== "string") return input;
  const handle = await fs.open(input, "r");
  try {
    const { size } = await handle.stat();
    const length = Math.min(size, EXIF_SCAN_BYTES);
    const buffer = Buffer.allocUnsafe(length);
    const { bytesRead } = await handle.read(buffer, 0, length, 0);
    return bytesRead === length ? buffer : buffer.subarray(0, bytesRead);
  } finally {
    await handle.close();
  }
}

function emptyExif(): PhotoExif {
  return {
    focalLengthMm: null,
    aperture: null,
    exposureTime: null,
    iso: null,
    takenAt: null,
    cameraModel: null,
    lensModel: null
  };
}

/** Some writers store a single-valued tag as a one-element array. */
function finiteNumber(value: unknown): number | null {
  const candidate = Array.isArray(value) ? value[0] : value;
  return typeof candidate === "number" && Number.isFinite(candidate)
    ? candidate
    : null;
}

function trimmedString(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

/**
 * Read the shooting EXIF from the as-uploaded image, before any of our own
 * processing strips it. `embedded` is the EXIF payload sharp already returned
 * from the metadata() call each caller makes. Best-effort: missing or
 * unparseable EXIF just means every field comes back null (e.g. screenshots,
 * graphics, edited exports).
 */
async function extractExif(
  input: ImageInput,
  embedded: Buffer | undefined
): Promise<PhotoExif> {
  const payload =
    embedded ?? (await readExifScanBuffer(input).catch(() => undefined));
  if (!payload) return emptyExif();

  let tags;
  try {
    tags = exifReader(payload);
  } catch {
    return emptyExif();
  }
  const image = tags.Image ?? {};
  const photo = tags.Photo ?? {};

  const make = trimmedString(image.Make);
  const model = trimmedString(image.Model);
  // Many bodies repeat the make as a prefix of the model (e.g. "Canon" /
  // "Canon EOS R5"); avoid showing it twice.
  const cameraModel =
    model && (!make || model.toLowerCase().startsWith(make.toLowerCase()))
      ? model || null
      : [make, model].filter(Boolean).join(" ") || null;

  // ISOSpeedRatings is the EXIF 2.2 name; 2.3 renamed it to
  // PhotographicSensitivity, and files in the wild use either.
  const iso = finiteNumber(
    photo.ISOSpeedRatings ?? photo.PhotographicSensitivity
  );
  const lensModel = trimmedString(photo.LensModel);

  return {
    focalLengthMm: finiteNumber(photo.FocalLength),
    aperture: finiteNumber(photo.FNumber),
    exposureTime: finiteNumber(photo.ExposureTime),
    // The column is an integer; ISO is whole in practice but not by format.
    iso: iso === null ? null : Math.round(iso),
    takenAt:
      photo.DateTimeOriginal instanceof Date ? photo.DateTimeOriginal : null,
    cameraModel,
    lensModel: lensModel || null
  };
}

async function writeRenditionSizes(
  input: ImageInput,
  dir: string,
  photoId: string,
  sizes: readonly RenditionSize[]
): Promise<number> {
  let bytes = 0;
  // Upright dimensions, as .rotate() below turns the image before resizing.
  const meta = await imagePipeline(input).metadata();
  const swapped = (meta.orientation ?? 1) >= 5;
  const width = (swapped ? meta.height : meta.width) ?? 0;
  const height = (swapped ? meta.width : meta.height) ?? 0;
  // Sequential processing keeps peak memory predictable on NAS hardware.
  for (const size of sizes) {
    const file = path.join(dir, `${photoId}-${size.suffix}.webp`);
    if ("minSourceWidth" in size && width < size.minSourceWidth) {
      // Too narrow for this size; drop one a wider earlier master left.
      await fs.rm(file, { force: true });
      continue;
    }
    // Written beside the live file and renamed over it, so a visitor never
    // receives a half-written image while a photo is being redone.
    const temp = `${file}.${randomUUID().slice(0, 8)}.tmp`;
    try {
      const out = await imagePipeline(input)
        .rotate()
        .resize({ width: renditionWidth(size, width, height), withoutEnlargement: true })
        .webp({ quality: size.quality, ...RENDITION_WEBP })
        .toFile(temp);
      await fs.rename(temp, file);
      bytes += out.size;
    } catch (error) {
      await fs.rm(temp, { force: true }).catch(() => undefined);
      throw error;
    }
  }
  return bytes;
}

/**
 * The blurred stand-in shown while a photo loads: the -med rendition shrunk
 * to 20 px on its long side, as base64 WebP (typically 150 to 300 characters).
 * Best-effort; a photo without one simply loads as before.
 */
async function makePlaceholder(dir: string, photoId: string): Promise<string | null> {
  try {
    const tiny = await imagePipeline(path.join(dir, `${photoId}-med.webp`))
      .resize(20, 20, { fit: "inside" })
      .webp({ quality: 50 })
      .toBuffer();
    return tiny.toString("base64");
  } catch (error) {
    console.error("Placeholder generation failed:", error);
    return null;
  }
}

async function writeRenditions(
  input: ImageInput,
  dir: string,
  photoId: string
): Promise<{ bytes: number; placeholder: string | null }> {
  const bytes = await writeRenditionSizes(input, dir, photoId, SIZES);
  return { bytes, placeholder: await makePlaceholder(dir, photoId) };
}

/**
 * Redo a finished photo's renditions from its stored master, for the sweep
 * that brings older photos up to RENDITION_VERSION. Returns the renditions'
 * total bytes before and after, for the storage counters.
 */
export async function rerenderPhoto(
  ownerId: string,
  eventId: string,
  photoId: string,
  masterFilename: string
): Promise<{ before: number; after: number; placeholder: string | null }> {
  if (!masterFilename || path.basename(masterFilename) !== masterFilename) {
    throw new Error("Invalid photo filename");
  }
  const dir = eventDir(ownerId, eventId);
  const before = await sumRenditionBytes(dir, photoId);
  const { placeholder } = await writeRenditions(path.join(dir, masterFilename), dir, photoId);
  const after = await sumRenditionBytes(dir, photoId);
  return { before, after, placeholder };
}

async function sumRenditionBytes(dir: string, photoId: string): Promise<number> {
  const sizes = await Promise.all(
    SIZES.map((size) =>
      fs
        .stat(path.join(dir, `${photoId}-${size.suffix}.webp`))
        .then((st) => st.size)
        .catch(() => 0)
    )
  );
  return sizes.reduce((sum, n) => sum + n, 0);
}

async function writeCandidate(
  input: ImageInput,
  dir: string,
  photoId: string,
  preset: CandidatePreset
): Promise<{ filename: string; bytes: number }> {
  const meta = await imagePipeline(input).metadata();
  if (!meta.width || !meta.height) throw new Error("Unreadable image");

  const { maxEdge, quality } = CANDIDATE_OPTIONS[preset];
  const ext = meta.hasAlpha ? "webp" : "jpg";
  const token = randomUUID().replace(/-/g, "");
  const filename = `${photoId}-candidate-${token}.${ext}`;
  const output = path.join(dir, filename);
  const pipeline = imagePipeline(input)
    .rotate()
    .resize({
      width: maxEdge,
      height: maxEdge,
      fit: "inside",
      withoutEnlargement: true
    })
    // Optimized masters retain predictable colour but not EXIF/GPS metadata.
    .withIccProfile("srgb");

  try {
    const out = meta.hasAlpha
      ? await pipeline
          .webp({
            quality,
            alphaQuality: 100,
            effort: 4,
            preset: "photo",
            smartSubsample: true
          })
          .toFile(output)
      : await pipeline
          .jpeg({ quality, progressive: true, mozjpeg: true })
          .toFile(output);
    return { filename, bytes: out.size };
  } catch (error) {
    await fs.rm(output, { force: true }).catch(() => undefined);
    throw error;
  }
}

export async function replacePendingCandidate(
  ownerId: string,
  eventId: string,
  photoId: string,
  sourceFilename: string,
  preset: CandidatePreset
): Promise<{ filename: string; bytes: number }> {
  return writeCandidate(
    path.join(eventDir(ownerId, eventId), sourceFilename),
    eventDir(ownerId, eventId),
    photoId,
    preset
  );
}

export interface StoredPendingSource {
  width: number;
  height: number;
  exif: PhotoExif;
  sourceFilename: string;
  sourceBytes: number;
  thumbBytes: number;
}

/**
 * The fast half of a pending upload: store the exact source and generate only
 * the thumbnail, so the wizard has an instant preview. The heavier renditions
 * and the compressed master are produced later by compressPendingMaster in a
 * background worker. Neither master receives the stable -orig name until
 * finalize, so pending files stay unaddressable through the image API.
 */
export async function storePendingSource(
  ownerId: string,
  eventId: string,
  photoId: string,
  input: ImageInput,
  ext: string
): Promise<StoredPendingSource> {
  const dir = eventDir(ownerId, eventId);
  await fs.mkdir(dir, { recursive: true });

  const meta = await imagePipeline(input).metadata();
  if (!meta.width || !meta.height) throw new Error("Unreadable image");
  const swapped = (meta.orientation ?? 1) >= 5;
  const width = swapped ? meta.height : meta.width;
  const height = swapped ? meta.width : meta.height;
  const exif = await extractExif(input, meta.exif);
  const sourceFilename = `${photoId}-source.${ext}`;
  const sourcePath = path.join(dir, sourceFilename);

  try {
    if (typeof input === "string") await fs.copyFile(input, sourcePath);
    else await fs.writeFile(sourcePath, input);
    const thumbBytes = await writeRenditionSizes(sourcePath, dir, photoId, [
      THUMB_SIZE
    ]);
    const sourceBytes = (await fs.stat(sourcePath)).size;
    return { width, height, exif, sourceFilename, sourceBytes, thumbBytes };
  } catch (error) {
    await deletePhotoFiles(ownerId, eventId, photoId, sourceFilename).catch(
      () => undefined
    );
    throw error;
  }
}

export interface CompressedPendingMaster {
  /** The active compressed candidate filename (stored as Photo.filename). */
  origFilename: string;
  candidatePreset: CandidatePreset;
  candidateBytes: number;
  /** Total bytes of every rendition (thumb, med, full and, when wide enough, xl). */
  renditionBytes: number;
  sourceBytes: number;
  /** Where the subject is, read from the fresh -med rendition. */
  subject: SubjectDetectionResult;
  /** The blurred stand-in (base64 WebP), or null if it could not be made. */
  placeholder: string | null;
}

/**
 * The deferred half of a pending upload: generate the remaining renditions and
 * the compressed master from the retained source. Idempotent and re-runnable —
 * renditions are overwritten in place and stale candidate versions are removed,
 * so the startup sweep or a quality change can safely call it again.
 */
export async function compressPendingMaster(
  ownerId: string,
  eventId: string,
  photoId: string,
  sourceFilename: string,
  candidatePreset: CandidatePreset
): Promise<CompressedPendingMaster> {
  const dir = eventDir(ownerId, eventId);
  const sourcePath = path.join(dir, sourceFilename);

  const { placeholder } = await writeRenditions(sourcePath, dir, photoId);
  // The -med rendition is what detection reads, so this runs once the file
  // exists and inside the caller's processing slot. A failure must not fail
  // the upload: it is stored as an attempt with no subject.
  const subject = await detectSubjectFromFile(path.join(dir, `${photoId}-med.webp`)).catch(
    (error: unknown) => {
      console.error("Subject detection failed during compression:", error);
      return { version: SUBJECT_DETECTION_VERSION, subject: null } satisfies SubjectDetectionResult;
    }
  );
  const candidate = await writeCandidate(
    sourcePath,
    dir,
    photoId,
    candidatePreset
  );

  // Drop any earlier candidate versions left by a previous preset.
  const siblings = await fs.readdir(dir).catch(() => [] as string[]);
  await Promise.all(
    siblings
      .filter(
        (name) =>
          name.startsWith(`${photoId}-candidate-`) && name !== candidate.filename
      )
      .map((name) => fs.rm(path.join(dir, name), { force: true }))
  );

  const renditionBytes = await sumRenditionBytes(dir, photoId);
  const sourceBytes = (await fs.stat(sourcePath)).size;
  return {
    origFilename: candidate.filename,
    candidatePreset,
    candidateBytes: candidate.bytes,
    renditionBytes,
    sourceBytes,
    subject,
    placeholder
  };
}

export async function deletePhotoAssetFile(
  ownerId: string,
  eventId: string,
  filename: string
): Promise<void> {
  if (!filename || path.basename(filename) !== filename) {
    throw new Error("Invalid photo filename");
  }
  await fs.rm(path.join(eventDir(ownerId, eventId), filename), { force: true });
}

export async function finalizePendingMaster(
  ownerId: string,
  eventId: string,
  photoId: string,
  input: {
    filename: string;
    bytes: number;
    storagePreset: StoragePreset;
    sourceFilename: string | null;
    sourceBytes: number | null;
    candidateBytes: number | null;
    renditionBytes: number | null;
  }
): Promise<{ filename: string; bytes: number }> {
  // A pre-migration pending upload already owns its stable original and can be
  // finalized exactly as before without touching its files.
  if (
    !input.sourceFilename ||
    input.sourceBytes == null ||
    input.candidateBytes == null ||
    input.renditionBytes == null
  ) {
    return { filename: input.filename, bytes: input.bytes };
  }

  const dir = eventDir(ownerId, eventId);
  const chosen =
    input.storagePreset === "original" ? input.sourceFilename : input.filename;
  const discarded =
    input.storagePreset === "original" ? input.filename : input.sourceFilename;
  const finalFilename = `${photoId}-orig${path.extname(chosen)}`;
  const chosenPath = path.join(dir, chosen);
  const finalPath = path.join(dir, finalFilename);

  // A retry after the rename is harmless: the stable file is the durable sign
  // that the filesystem phase completed even if the database response was lost.
  const finalExists = await fs.stat(finalPath).then(() => true).catch(() => false);
  if (!finalExists && chosen !== finalFilename) {
    await fs.rename(chosenPath, finalPath);
  }
  if (discarded !== finalFilename) {
    await fs.rm(path.join(dir, discarded), { force: true });
  }
  const siblings = await fs.readdir(dir).catch(() => [] as string[]);
  await Promise.all(
    siblings
      .filter(
        (name) =>
          name !== finalFilename &&
          (name.startsWith(`${photoId}-candidate-`) ||
            name.startsWith(`${photoId}-source.`))
      )
      .map((name) => fs.rm(path.join(dir, name), { force: true }))
  );

  return {
    filename: finalFilename,
    bytes:
      (input.storagePreset === "original"
        ? input.sourceBytes
        : input.candidateBytes) + input.renditionBytes
  };
}

/**
 * Writes the original plus the webp renditions for a photo.
 * Returns the display dimensions (after EXIF orientation is applied) and the
 * shooting EXIF read from the original before it's stripped.
 */
export async function processAndStorePhoto(
  ownerId: string,
  eventId: string,
  photoId: string,
  input: ImageInput,
  ext: string
): Promise<ProcessedUpload> {
  const dir = eventDir(ownerId, eventId);
  await fs.mkdir(dir, { recursive: true });

  const meta = await imagePipeline(input).metadata();
  if (!meta.width || !meta.height) throw new Error("Unreadable image");
  const swapped = (meta.orientation ?? 1) >= 5;
  const width = swapped ? meta.height : meta.width;
  const height = swapped ? meta.width : meta.height;
  const exif = await extractExif(input, meta.exif);

  await writeRenditions(input, dir, photoId);

  const origFilename = `${photoId}-orig.${ext}`;
  const origPath = path.join(dir, origFilename);
  if (config.stripOriginalExif()) {
    // Re-encode (high quality) to drop EXIF from the stored original too.
    const pipeline = imagePipeline(input).rotate();
    if (ext === "png") await pipeline.png().toFile(origPath);
    else if (ext === "webp")
      await pipeline.webp({ quality: 95 }).toFile(origPath);
    else if (ext === "tif" || ext === "tiff")
      await pipeline.tiff({ compression: "lzw" }).toFile(origPath);
    else await pipeline.jpeg({ quality: 95, mozjpeg: true }).toFile(origPath);
  } else {
    if (typeof input === "string") await fs.copyFile(input, origPath);
    else await fs.writeFile(origPath, input);
  }

  // Measured rather than estimated, and measured here because this is the only
  // place that knows what was actually written — webp compression means the
  // renditions bear no fixed relation to the upload's size.
  const written = [
    origPath,
    ...SIZES.map((size) => path.join(dir, `${photoId}-${size.suffix}.webp`))
  ];
  const sizes = await Promise.all(
    written.map((f) => fs.stat(f).then((st) => st.size).catch(() => 0))
  );
  const bytes = sizes.reduce((sum, n) => sum + n, 0);

  return { width, height, origFilename, exif, bytes };
}

export async function deletePhotoFiles(
  ownerId: string,
  eventId: string,
  photoId: string,
  origFilename: string
): Promise<void> {
  const dir = eventDir(ownerId, eventId);
  // Include versioned candidates and temporary sources left by interrupted
  // pending operations. The exact photo-id prefix keeps cleanup tenant/event
  // scoped and cannot match a neighbouring photo.
  const siblings = await fs.readdir(dir).catch(() => [] as string[]);
  const files = Array.from(
    new Set([
      origFilename,
      ...SIZES.map((s) => `${photoId}-${s.suffix}.webp`),
      ...siblings.filter((name) => name.startsWith(`${photoId}-`))
    ])
  );
  await Promise.all(
    files.map((f) => fs.rm(path.join(dir, f), { force: true }))
  );
  // Cloudflare may still hold the photo's renditions (see cdnCache.ts).
  requestImagePurge();
}

export async function deleteEventFiles(
  ownerId: string,
  eventId: string
): Promise<void> {
  await fs.rm(eventDir(ownerId, eventId), { recursive: true, force: true });
  requestImagePurge();
}

/**
 * Everything one account has on disk. For account deletion, which must remove
 * the files BEFORE the row: the row is how the paths are found, so deleting it
 * first orphans the files permanently.
 */
export async function deleteUserFiles(ownerId: string): Promise<void> {
  await fs.rm(userDir(ownerId), { recursive: true, force: true });
  requestImagePurge();
}

export async function quarantineUserFiles(ownerId: string): Promise<string | null> {
  const source = userDir(ownerId);
  const root = path.resolve(config.photosDir(), "u");
  const trash = path.resolve(root, ".trash");
  await fs.mkdir(trash, { recursive: true });
  const destination = path.resolve(trash, `${ownerId}-${randomUUID()}`);
  if (!destination.startsWith(`${trash}${path.sep}`)) {
    throw new Error("Quarantine path escaped its root");
  }
  try {
    await fs.rename(source, destination);
    requestImagePurge();
    return destination;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  }
}

export async function restoreQuarantinedUserFiles(
  ownerId: string,
  quarantinePath: string | null
): Promise<void> {
  if (!quarantinePath) return;
  const trash = path.resolve(config.photosDir(), "u", ".trash");
  const resolved = path.resolve(quarantinePath);
  if (!resolved.startsWith(`${trash}${path.sep}`)) {
    throw new Error("Invalid quarantine restore path");
  }
  await fs.rename(resolved, userDir(ownerId));
}

export async function removeQuarantinedUserFiles(
  quarantinePath: string | null
): Promise<void> {
  if (!quarantinePath) return;
  const trash = path.resolve(config.photosDir(), "u", ".trash");
  const resolved = path.resolve(quarantinePath);
  if (!resolved.startsWith(`${trash}${path.sep}`)) {
    throw new Error("Invalid quarantine deletion path");
  }
  await fs.rm(resolved, { recursive: true, force: true });
}

/**
 * Original-file downloads that anonymous visitors trigger and that need a
 * re-encode (see originalDownload.ts), bounded like the public import slot.
 */
export const withPublicDownloadSlot = createProcessingSlot(() => 1, 8);

/**
 * Before downloads were stripped on the fly, the first download of a master
 * with camera metadata left a re-encoded `<photo>-dl.<ext>` copy beside it,
 * outside the owner's quota. This removes any that remain, once.
 */
export async function sweepDownloadCopies(): Promise<void> {
  const root = path.join(config.photosDir(), "u");
  const marker = path.join(root, ".download-copies-swept");
  if (await fs.stat(marker).then(() => true, () => false)) return;
  const copy = /^[a-z0-9]+-dl\.(jpg|jpeg|png|webp|tif|tiff)(\.\d+\.tmp)?$/;
  const owners = await fs.readdir(root, { withFileTypes: true }).catch(() => []);
  for (const owner of owners) {
    if (!owner.isDirectory() || owner.name.startsWith(".")) continue;
    const ownerPath = path.join(root, owner.name);
    const events = await fs.readdir(ownerPath, { withFileTypes: true }).catch(() => []);
    for (const event of events) {
      if (!event.isDirectory()) continue;
      const dir = path.join(ownerPath, event.name);
      const names = await fs.readdir(dir).catch(() => [] as string[]);
      await Promise.all(
        names.filter((name) => copy.test(name)).map((name) => fs.rm(path.join(dir, name), { force: true }))
      );
    }
  }
  await fs.mkdir(root, { recursive: true });
  await fs.writeFile(marker, "");
}

/**
 * A photo's public URLs. Pass the row's width and renditionVersion to learn
 * whether it has an -xl rendition; without them, or when it has none, xl is "".
 */
export function photoUrls(
  eventId: string,
  photoId: string,
  rendition?: { width: number; renditionVersion?: number | null }
) {
  const base = `/api/images/${eventId}/${photoId}`;
  return {
    thumb: `${base}-thumb.webp`,
    med: `${base}-med.webp`,
    full: `${base}-full.webp`,
    xl: rendition && hasXlRendition(rendition) ? `${base}-xl.webp` : "",
    /** The full-resolution master, metadata stripped, for downloading. */
    download: `/api/images/${eventId}/download/${photoId}`
  };
}

// --- Site-level images (background, logo) -------------------------------
// Not tied to a gallery event; they live under a per-owner "_site" folder (the
// leading underscore keeps them out of the event-image route, whose eventId
// must match /^[a-z0-9]+$/).

export function siteDir(ownerId: string): string {
  return path.join(userDir(ownerId), "_site");
}

export interface SiteImageOptions {
  // Filename prefix (also part of the served URL token), e.g. "bg" or "logo".
  prefix: string;
  maxWidth: number;
  maxHeight: number;
  quality: number;
}

/**
 * Store an uploaded site image (background, logo, …) as a single webp with all
 * metadata stripped. Returns a fresh token; the file is
 * <PHOTOS_DIR>/_site/<token>.webp. A new token per upload lets the served URL
 * be cached immutably.
 */
export async function processAndStoreSiteImage(
  ownerId: string,
  input: ImageInput,
  opts: SiteImageOptions
): Promise<{ token: string; bytes: number }> {
  const dir = siteDir(ownerId);
  await fs.mkdir(dir, { recursive: true });

  const meta = await imagePipeline(input).metadata();
  if (!meta.width || !meta.height) throw new Error("Unreadable image");

  const token = `${opts.prefix}${randomUUID().replace(/-/g, "")}`;
  const file = path.join(dir, `${token}.webp`);
  const out = await imagePipeline(input)
    .rotate()
    .resize({
      width: opts.maxWidth,
      height: opts.maxHeight,
      fit: "inside",
      withoutEnlargement: true
    })
    .webp({ quality: opts.quality })
    .toFile(file);
  return { token, bytes: out.size };
}

export async function deleteSiteImageFile(
  ownerId: string,
  token: string
): Promise<void> {
  if (!token) return;
  await fs.rm(path.join(siteDir(ownerId), `${token}.webp`), { force: true });
}

export function siteImageUrl(token: string): string {
  return token ? `/api/site/${token}.webp` : "";
}
