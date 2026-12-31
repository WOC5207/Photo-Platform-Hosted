import "server-only";
import { setTimeout as sleep } from "timers/promises";
import { config } from "./config";

/**
 * Cloudflare edge caching for public photo renditions.
 *
 * Visitors reach the site through a Cloudflare Tunnel, so every photo
 * Cloudflare does not hold travels over the server's home internet upload.
 * Public renditions therefore tell Cloudflare (and only Cloudflare, through
 * Cloudflare-CDN-Cache-Control) to keep them for a while, while browsers still
 * check back after a minute.
 *
 * The cost is that a photo which stops being public (unpublished, deleted,
 * held by moderation, owner suspended) stays at Cloudflare until it expires.
 * With CLOUDFLARE_ZONE_ID and CLOUDFLARE_API_TOKEN set, every change that
 * already clears the app's own media cache (invalidatePublicMedia) also purges
 * the photos from Cloudflare, so they can be kept for 30 days. Without them
 * they are kept for an hour.
 */

const HOUR = 60 * 60;
const DEFAULT_EDGE_TTL_WITH_PURGE = 30 * 24 * HOUR;
const DEFAULT_EDGE_TTL_WITHOUT_PURGE = HOUR;

function purgeCredentials(): { zone: string; token: string } | null {
  const zone = process.env.CLOUDFLARE_ZONE_ID?.trim() ?? "";
  const token = process.env.CLOUDFLARE_API_TOKEN?.trim() ?? "";
  return zone && token ? { zone, token } : null;
}

/** Whether changes purge Cloudflare's copies (both credentials are set). */
export function cdnPurgeConfigured(): boolean {
  return purgeCredentials() !== null;
}

/**
 * How long Cloudflare keeps a public rendition, in seconds. 0 turns edge
 * caching off (PUBLIC_IMAGE_EDGE_TTL_SECONDS="0").
 */
export function publicImageEdgeTtl(): number {
  const raw = process.env.PUBLIC_IMAGE_EDGE_TTL_SECONDS?.trim();
  if (raw) {
    const value = Number.parseInt(raw, 10);
    if (Number.isFinite(value) && value >= 0) return value;
  }
  return cdnPurgeConfigured() ? DEFAULT_EDGE_TTL_WITH_PURGE : DEFAULT_EDGE_TTL_WITHOUT_PURGE;
}

/** Headers for a public rendition: a short browser lifetime, a longer one at Cloudflare. */
export function publicImageCacheHeaders(): Record<string, string> {
  const edge = publicImageEdgeTtl();
  return {
    // Browsers revalidate (a 304 from Cloudflare) after a minute, so an
    // unpublished photo leaves their screens soon after Cloudflare's copy.
    "Cache-Control": "public, max-age=60, must-revalidate",
    ...(edge > 0 ? { "Cloudflare-CDN-Cache-Control": `public, max-age=${edge}` } : {})
  };
}

// Cloudflare allows a Free zone 5 prefix purges a minute (a burst of 25), so
// changes made close together share one purge.
let purgeDebounceMs = 15_000;
let purgeRetryMs = 60_000;
const PURGE_ATTEMPTS = 3;

let purgeTimer: ReturnType<typeof setTimeout> | null = null;
let purging = false;
let purgeAgain = false;

function imagePrefix(): string | null {
  try {
    // A prefix is host and path, without the scheme.
    const url = new URL(config.appBaseUrl());
    return `${url.host}/api/images/`;
  } catch {
    return null;
  }
}

async function purgeOnce(zone: string, token: string, prefix: string): Promise<boolean> {
  const response = await fetch(`https://api.cloudflare.com/client/v4/zones/${encodeURIComponent(zone)}/purge_cache`, {
    method: "POST",
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
    body: JSON.stringify({ prefixes: [prefix] }),
    signal: AbortSignal.timeout(15_000)
  });
  if (response.ok) return true;
  const detail = await response.text().catch(() => "");
  console.error(`Cloudflare purge failed (HTTP ${response.status}): ${detail.slice(0, 300)}`);
  // 429 (rate limit) and 5xx are worth another try; a bad token or zone is not.
  return !(response.status === 429 || response.status >= 500);
}

async function runPurge(): Promise<void> {
  const credentials = purgeCredentials();
  const prefix = imagePrefix();
  if (!credentials || !prefix) return;
  purging = true;
  try {
    do {
      purgeAgain = false;
      for (let attempt = 1; attempt <= PURGE_ATTEMPTS; attempt++) {
        const done = await purgeOnce(credentials.zone, credentials.token, prefix).catch((error: unknown) => {
          console.error("Cloudflare purge failed:", error);
          return false;
        });
        if (done) break;
        if (attempt < PURGE_ATTEMPTS) await sleep(purgeRetryMs);
      }
    } while (purgeAgain);
  } finally {
    purging = false;
  }
}

/**
 * Ask Cloudflare to drop every photo rendition it holds for this site.
 * Fire-and-forget and debounced: a burst of edits makes one request, and a
 * change during a purge queues one more after it. A no-op unless the
 * Cloudflare credentials are set.
 */
export function requestImagePurge(): void {
  if (!cdnPurgeConfigured()) return;
  if (purging) {
    purgeAgain = true;
    return;
  }
  if (purgeTimer) return;
  purgeTimer = setTimeout(() => {
    purgeTimer = null;
    void runPurge();
  }, purgeDebounceMs);
  purgeTimer.unref?.();
}

/** For scripts/test-cdn-cache.ts: shorter waits. */
export function setPurgeTimingForTests(debounceMs: number, retryMs: number): void {
  purgeDebounceMs = debounceMs;
  purgeRetryMs = retryMs;
}
