import { createReadStream } from "node:fs";
import { Readable } from "node:stream";
import { NextRequest, NextResponse } from "next/server";
import { getCurrentUser } from "@/lib/auth";
import { publicImageCacheHeaders } from "@/lib/cdnCache";
import { getPhotoMediaMetadata } from "@/lib/publicMediaCache";

// Without a Cache-Control header Cloudflare keeps a 404 for three minutes, so a
// photo would stay "not found" for that long after it was published.
function notFound() {
  return new NextResponse("Not found", {
    status: 404,
    headers: { "Cache-Control": "private, no-store" }
  });
}

const FILE_PATTERN = /^([a-z0-9]+)-(thumb|med|full|xl|orig)\.(webp|jpg|jpeg|png|tif|tiff)$/;
const CONTENT_TYPES: Record<string, string> = {
  webp: "image/webp",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  png: "image/png",
  tif: "image/tiff",
  tiff: "image/tiff"
};

export async function GET(
  req: NextRequest,
  { params }: { params: Promise<{ eventId: string; file: string }> }
) {
  const { eventId, file } = await params;
  const match = FILE_PATTERN.exec(file);
  if (!match || !/^[a-z0-9]+$/.test(eventId)) {
    return notFound();
  }
  const [, photoId, variant, ext] = match;
  const photo = await getPhotoMediaMetadata(eventId, photoId, file);
  if (!photo || !photo.ownerActive) {
    return notFound();
  }

  if (photo.pending || photo.moderationHeld) {
    if (photo.pending && variant !== "thumb") {
      return notFound();
    }
    const user = await getCurrentUser();
    if (!user || (user.id !== photo.ownerId && user.role !== "admin")) {
      return notFound();
    }
  }

  if (
    !photo.pending &&
    !photo.moderationHeld &&
    (variant === "orig" || !photo.published)
  ) {
    const user = await getCurrentUser();
    if (!user || (user.id !== photo.ownerId && user.role !== "admin")) {
      return notFound();
    }
  }

  const isPublic =
    !photo.pending &&
    !photo.moderationHeld &&
    variant !== "orig" &&
    photo.published;
  const headers = {
    "Content-Type": CONTENT_TYPES[ext] ?? "application/octet-stream",
    "Content-Length": String(photo.size),
    ...(isPublic
      ? publicImageCacheHeaders()
      : { "Cache-Control": "private, no-store" }),
    ...(isPublic
      ? { ETag: photo.etag }
      : { Vary: "Cookie", "Cross-Origin-Resource-Policy": "same-origin" }),
    "X-Content-Type-Options": "nosniff"
  };
  if (
    isPublic &&
    req.headers.get("if-none-match")?.split(/\s*,\s*/).includes(photo.etag)
  ) {
    return new NextResponse(null, { status: 304, headers });
  }
  return new NextResponse(
    Readable.toWeb(createReadStream(photo.filePath)) as ReadableStream<Uint8Array>,
    { headers }
  );
}
