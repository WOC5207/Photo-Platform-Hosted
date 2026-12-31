import assert from "node:assert/strict";
import { setTimeout as sleep } from "node:timers/promises";
import {
  cdnPurgeConfigured,
  publicImageCacheHeaders,
  publicImageEdgeTtl,
  requestImagePurge,
  setPurgeTimingForTests
} from "../src/lib/cdnCache";

// Cloudflare edge caching of public renditions (src/lib/cdnCache.ts): the
// headers each setup sends, and that purges are debounced, retried on rate
// limits and aimed at the photo URLs only.
async function main() {
  process.env.APP_BASE_URL = "https://photos.example.test";
  delete process.env.CLOUDFLARE_ZONE_ID;
  delete process.env.CLOUDFLARE_API_TOKEN;
  delete process.env.PUBLIC_IMAGE_EDGE_TTL_SECONDS;

  const calls: { url: string; init: RequestInit }[] = [];
  const replies: number[] = [];
  globalThis.fetch = (async (url: string | URL, init?: RequestInit) => {
    calls.push({ url: String(url), init: init ?? {} });
    const status = replies.shift() ?? 200;
    return new Response(status === 200 ? '{"success":true}' : '{"success":false}', { status });
  }) as typeof fetch;
  setPurgeTimingForTests(30, 30);

  // Without credentials: an hour at Cloudflare, and nothing is ever purged.
  assert.equal(cdnPurgeConfigured(), false);
  assert.equal(publicImageEdgeTtl(), 3600);
  assert.deepEqual(publicImageCacheHeaders(), {
    "Cache-Control": "public, max-age=60, must-revalidate",
    "Cloudflare-CDN-Cache-Control": "public, max-age=3600"
  });
  requestImagePurge();
  await sleep(80);
  assert.equal(calls.length, 0, "no purge without credentials");

  // An explicit 0 turns edge caching off.
  process.env.PUBLIC_IMAGE_EDGE_TTL_SECONDS = "0";
  assert.deepEqual(publicImageCacheHeaders(), {
    "Cache-Control": "public, max-age=60, must-revalidate"
  });
  delete process.env.PUBLIC_IMAGE_EDGE_TTL_SECONDS;

  // With credentials: 30 days, and a burst of changes makes one purge.
  process.env.CLOUDFLARE_ZONE_ID = "zone123";
  process.env.CLOUDFLARE_API_TOKEN = "token456";
  assert.equal(cdnPurgeConfigured(), true);
  assert.equal(publicImageEdgeTtl(), 30 * 24 * 3600);
  requestImagePurge();
  requestImagePurge();
  requestImagePurge();
  await sleep(120);
  assert.equal(calls.length, 1, "a burst of changes shares one purge");
  assert.equal(calls[0].url, "https://api.cloudflare.com/client/v4/zones/zone123/purge_cache");
  assert.equal(calls[0].init.method, "POST");
  assert.equal((calls[0].init.headers as Record<string, string>).Authorization, "Bearer token456");
  assert.deepEqual(JSON.parse(String(calls[0].init.body)), {
    prefixes: ["photos.example.test/api/images/"]
  });

  // A rate limit is retried; a refused token is not.
  calls.length = 0;
  replies.push(429, 200);
  requestImagePurge();
  await sleep(200);
  assert.equal(calls.length, 2, "a 429 is retried");
  calls.length = 0;
  replies.push(403);
  requestImagePurge();
  await sleep(200);
  assert.equal(calls.length, 1, "a 403 is not retried");

  console.log("✓ Cloudflare edge caching headers and purges");
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
