# Photo Platform

A self-hosted, bilingual (简体中文 / English) photography **platform**: many
photographers, each with their own site, gallery and booking system, all running
from one Synology NAS (or any Docker host).

Forked from a single-photographer portfolio. The deployment story is inverted:
instead of every photographer running their own NAS, one person runs this and
invites the rest — they get a site without ever touching Docker.

> **Deploying to a Synology NAS?** The
> [step-by-step guide below](#deploying-on-a-synology-nas-dsm-72-container-manager)
> covers the basics; **[docs/DEPLOY_SYNOLOGY.md](docs/DEPLOY_SYNOLOGY.md)**
> goes further, including connecting a custom domain with HTTPS end to end.

> **Running on Unraid, or moving a live site there?** See
> **[docs/DEPLOY_UNRAID.md](docs/DEPLOY_UNRAID.md)**: run it from the web UI and
> Windows Explorer, a Cloudflare Tunnel instead of port forwarding, and a
> step-by-step cut-over.

> **WeChat Mini Program backend:** the versioned visitor API is documented in
> `openapi/miniapp-v1.yaml`; deployment gates, server-only configuration and
> rollback are in **[docs/WECHAT_MINIAPP.md](docs/WECHAT_MINIAPP.md)**.

## How it is organised

| URL | What it is |
|---|---|
| `/` | Directory of every photographer hosted here |
| `/cosplan` | Public, browser-local Cosplan poster creator using platform backgrounds |
| `/u/<username>` | One photographer's public site — home, gallery, albums, booking |
| `/dashboard` | "My site" — every account manages their own content here |
| `/admin` | Platform administration: accounts, invites, storage plans and platform health. Admin only. |
| `/book/<token>` | A shareable booking link. The token identifies the event *and* its owner, so these carry no username and keep working forever. |
| `/api/v1/miniapp` | Versioned JSON API for the separately distributed visitor Mini Program. Disabled by default. |

The admin's own photography lives at `/u/<their-username>` like everyone else's;
there is no privileged site.

## Features

- **Invite-only registration.** There is no public signup form. The admin issues
  a link from **Platform admin → Invites**; only someone holding one can create an
  account. Each invite works exactly once. Administrators can place a bilingual
  notification or EULA before the account form and choose a 0–300 second delay
  before visitors may continue.
- **Guided first login.** After the setup wizard, a step-by-step on-screen
  tutorial walks a new account from the dashboard through creating an event
  and adding photos, highlighting the real controls. It can be skipped and
  replayed from the Overview page; see `docs/ONBOARDING_TOUR.md`.
- **Per-account storage plans.** The admin assigns the default tier, a named
  tier or a custom limit under **Platform admin → Accounts → Storage plan**.
  Named tiers live under **Storage plans**, while **Platform health** is reserved
  for disk and database monitoring. Photographers see their own usage under
  **My storage**; uploads are refused once the limit is reached, and deleting
  frees it again.
- **Photo gallery** grouped by event/album: bulk upload, reordering,
  per-language captions, cover selection, publish/unpublish. Thumbnails are
  pre-generated at upload time with `sharp`; **all EXIF (including GPS) is
  stripped** from every displayed image. Each picker selection can keep the
  exact original or use a 6000px Archive / 4096px Balanced optimized master,
  with exact source, compressed and final-storage sizes shown before Create.
  Selecting files starts a private pending upload immediately, so the picker
  can be opened repeatedly to build one batch. The queue shows total byte
  progress and an owner-only thumbnail for every photo, and expands with the
  page instead of using a nested scrollbar. **Create** removes the unselected
  master and applies the shared credits to every ready photo. Credited people's
  social links are remembered across photos, per account.
- **Booking system**: bookable events with configurable time slots (length,
  count, capacity). Each gets an unguessable shareable link — no visitor account
  needed. Double-booking is prevented with row-locked capacity checks. Visitors
  get a private link to view/cancel. New events start as closed drafts and need
  at least one time slot before they can open publicly. Optional per-event prize
  draw. Turning Booking or Lottery off
  publicly does not hide existing management data from its owner.
- **Bilingual everywhere**: locale-prefixed URLs (`/zh/...`, `/en/...`),
  language switcher, per-language content fields with fallback.
- **Public Cosplan poster creator**: administrators publish platform-owned
  backgrounds; visitors combine character images and text in a browser-local
  canvas and export a full-resolution PNG. See **[docs/COSPLAN.md](docs/COSPLAN.md)**.
- **Every account brands its own site**, no code changes: title, homepage
  headline/subtitle, background, logo, and the vocabulary used for photo credits
  (e.g. "Credit"/"Subject" vs "Cosplayer"/"Character") are all per account, from
  **My site → Site settings**.
- **Role-aware management shell.** Personal-site controls and platform-wide
  administration remain separate, with a persistent desktop sidebar and a
  compact navigation drawer on mobile and tablet layouts.
- **Accounts are isolated.** Content is owned; one photographer cannot see or
  touch another's albums, bookings, originals or unpublished work. Suspending an
  account takes its public site down and ends its session on the next request.

## Stack

Next.js 15 (App Router, TypeScript) · **PostgreSQL** + Prisma · sharp ·
Tailwind CSS 4 · next-intl · iron-session

Two containers: the app, and Postgres. Everything persistent lives in `./data`.

---

## Deploying on a Synology NAS (DSM 7.2+, Container Manager)

Tested target: DS920+ (x86-64). Everything below happens in DSM. The same
`docker-compose.yml` works on any Docker host — adjust paths accordingly.

> **Bandwidth, not disk, is the real limit.** Every visitor to every
> photographer's gallery pulls full-size images through your home upload link.
> That — not the database — is what will bite first if the platform gets busy.
> Invite-only registration is what keeps it predictable.

### 1. Copy the project to the NAS

1. In **File Station**, create a folder for the app, e.g.
   `docker/photo-platform` (i.e. `/volume1/docker/photo-platform`).
2. Upload the entire project folder there (everything in this repo —
   `node_modules`, `.next` and `data` are **not** needed; they are ignored by
   the Docker build).

### 2. Create your `.env`

1. Copy `.env.example` to `.env` in the same folder.
2. Edit it (File Station → right-click → *Open with Text Editor*):

| Variable | What to set |
|---|---|
| `POSTGRES_PASSWORD` | A long random password for the database container. **Set this before the first start** — see the warning below. |
| `PHOTOS_DIR` | Leave as-is (`/data/photos`) |
| `ADMIN_USERNAME` | Your admin login name |
| `ADMIN_PASSWORD` | A long, unique password (stored only as a hash) |
| `SESSION_SECRET` | 32+ random characters — see below |
| `APP_BASE_URL` | Your public HTTPS address, e.g. `https://photos.example.com` (used to build shareable booking and invite links) |
| `STRIP_ORIGINAL_EXIF` | `false` allows photographers to choose an exact Original; `true` hides that option so every new stored master is optimized with EXIF/GPS removed |
| `UPLOAD_MAX_MB` | Max size per uploaded photo (default 100) |
| `IMAGE_MAX_PIXELS` | Maximum decoded pixels per image; leave at `100000000` for a NAS-safe 100 MP ceiling |
| `IMAGE_PROCESSING_CONCURRENCY` | Simultaneous Sharp jobs; leave at `1` on Synology |
| `OPENAI_API_KEY` | Optional server-only key for post-publish photo moderation. Leave unset when moderation is disabled |
| `MODERATION_CONCURRENCY` | Simultaneous moderation requests (default `2`) |
| `MODERATION_CLAIM_STALE_MS` | Time before an abandoned processing claim is recovered (default `300000`) |
| `MODERATION_MAX_ATTEMPTS` | Attempts before screening fails closed and remains private (default `4`) |
| `TRUSTED_PROXY_HOPS` | Trusted proxies in the forwarded-IP chain: `1` for DSM alone, `2` for Cloudflare plus DSM |

Uploads are streamed to a bounded temporary file and rejected as soon as they
cross `UPLOAD_MAX_MB`; the server does not buffer the complete multipart body.
Compression is server-side and sequential for predictable NAS memory use.
Balanced (4096px) is the default; Archive (6000px) uses more CPU and storage.
`IMAGE_MAX_PIXELS` also rejects compressed TIFF files whose decoded dimensions
would be unsafe even though the original file is below 100 MB.
While a photo is pending, its exact source, one comparison candidate and the
three gallery renditions count toward a separate pending-disk cap
(`PENDING_MAX_MB`), not the account quota. **Publish** charges the final files
to the account quota and refuses the batch if it would go over the allowance.

Photo moderation is off by default. When enabled by a platform administrator,
the first moderation request is made only after **Publish** commits. New photos
stay private while a metadata-free 1280px WebP rendition is sent to OpenAI for
automated risk screening; originals, EXIF, storage paths, and public image URLs
are not sent. Safe photos become public automatically and flagged photos wait
for manual review. Existing photos are not scanned retroactively. Include this
third-party processing in your public privacy notice and retention policy.

`DATABASE_URL` is **not** in `.env` — `docker-compose.yml` sets it for you, to
point at the database container.

To generate good secrets, use `openssl rand -base64 32` for `SESSION_SECRET`
and `openssl rand -hex 32` for `POSTGRES_PASSWORD`. Hex avoids URL-reserved
characters in the database connection string.

> **`POSTGRES_PASSWORD` is only read the first time the database starts.**
> Postgres bakes it in when it initialises `./data/pg`. Changing it in `.env`
> afterwards silently does nothing — the old password still works and the new
> one does not. To genuinely change it, either use `ALTER USER` inside the
> database container, or delete `./data/pg` and start over (which erases
> everything).

> The admin credentials are written into the database on the **first login
> attempt**. After that, changing `ADMIN_PASSWORD` in `.env` has no effect —
> the DB copy wins. Replace the placeholder password from **Account → Profile
> & security** immediately after the first login.

### 3. Pull and start with Container Manager

1. Open **Container Manager** → **Project** → **Create**.
2. Project name: `photo-platform`. Path: the folder from step 1
   (`/volume1/docker/photo-platform`). It will detect `docker-compose.yml`.
3. Confirm `PHOTO_PLATFORM_IMAGE` in `.env`. Use `stable` for the latest
   verified release or pin `sha-<commit>` for reproducible deployment.
4. Click through and **Run/Build**. Container Manager pulls the prebuilt
   `linux/amd64` image; it does not compile Next.js on the NAS.
5. Two containers start: `photo-platform-db` (Postgres) and `photo-platform`
   (the app, on **port 3000**). The app waits for the database to report
   healthy, then applies migrations automatically before serving.

Your persistent data is two folders next to the compose file:

- `data/photos` — selected masters, pending comparisons and generated web sizes, per account
- `data/pg` — the database

Both are created on first start. The containers themselves are disposable.

> **Never put a file in `data/pg` by hand** (not even `.gitkeep`). Postgres
> refuses to initialise into a directory that is not empty, and the error it
> gives does not point at the cause.

For local development or a private PC-built image, opt into source building:

```
docker compose -f docker-compose.yml -f docker-compose.build.yml up -d --build
docker save photo-platform:local -o photo-platform.tar
```

Upload `photo-platform.tar` via Container Manager → **Image** → **Add → From
file**, set `PHOTO_PLATFORM_IMAGE=photo-platform:local`, and recreate the
project. The main Compose file never needs to be edited.

### 4. First run

1. Complete the HTTPS reverse-proxy setup in [step 6](#6-https-via-dsm-reverse-proxy),
   then visit `https://<your-domain>/en/login` (or `/zh/login`). Production
   session cookies require HTTPS; a plain `http://<NAS-IP>:3000` login cannot
   keep you signed in and the app port is intentionally bound to NAS loopback.
2. Log in with `ADMIN_USERNAME` / `ADMIN_PASSWORD` — this first login creates
   your account.
3. You land directly in the dashboard. Open the profile menu and choose
   **Account → Profile & security** to replace the placeholder password, then
   configure branding and public features under **My site → Site settings**.
   Invited photographers still complete the guided setup wizard.
4. Create an album, upload photos, publish. Your site is at
   `/u/<your-username>`, and it now appears in the directory at `/`.

### 5. Inviting photographers

1. **Platform admin → Invites → Create invite**. Add a note so you remember who
   it was for. The same page also configures the optional bilingual registration
   notice, EULA text and countdown shown before every usable invitation. Choose
   **Information only** for a warning, or **Require agreement** to show a required
   checkbox and store the notice version, content hash, language and acceptance
   time with the redeemed invitation.
2. Copy the link and send it to them. It works once.
3. They pick their own username (their site becomes `/u/<username>`), display
   name and password, then land in their own setup wizard.
4. Open **Platform admin → Accounts**, choose the account, then use its
   **Storage plan** card to assign the default tier, a named tier or a custom
   limit. Named tiers are managed under **Storage plans**. Lowering a limit below
   current usage does not delete anything — the account simply cannot upload
   more until it frees space.

**Platform admin → Accounts** lists everyone. *Suspend* takes an account's public site
down — its pages and its photos, including image links already shared — and ends
its session immediately. It is reversible: nothing is deleted, so setting the
account back to active brings the site back as it was. *Delete* removes the
account, its content and its files permanently. You cannot suspend or delete
yourself.

### 6. HTTPS via DSM reverse proxy

DSM handles the domain, certificate and HTTPS; the app just needs to know its
public URL (`APP_BASE_URL`).

1. **Control Panel → Login Portal → Advanced → Reverse Proxy → Create**:
   - Source: HTTPS, your hostname (e.g. `photos.example.com`), port 443
   - Destination: HTTP, `localhost`, port 3000
2. Make sure the hostname has a valid certificate
   (**Control Panel → Security → Certificate**).
3. Set `APP_BASE_URL` in `.env` to `https://photos.example.com`, then in
   recreate the app container so the new value is picked up. Over SSH, run
   `docker compose up -d --force-recreate app` from the project folder.

Only port 3000 is published on NAS loopback for DSM's reverse proxy, and only
the app publishes it — the database is reachable only from the app, over the
compose network. **Never forward port
3000 from your router**; DSM's reverse proxy is the front door.

Don't have a domain pointed at the NAS yet, or unsure how DDNS, port
forwarding and Let's Encrypt fit together? See
**[docs/DEPLOY_SYNOLOGY.md](docs/DEPLOY_SYNOLOGY.md)** for the full
walkthrough.

### 7. Backups (do this!)

Everything that matters lives in two folders next to the compose file:

- `data/photos` — every account's selected masters, pending comparisons and generated sizes
- `data/pg` — the database (accounts, albums, captions, bookings, settings)

**Both, or neither.** Photos without the database are unattributed files; the
database without the photos is a site full of broken images.

Use **Hyper Backup** to back both up on a schedule (nightly is plenty).

> Copying `data/pg` while Postgres is running can capture it mid-write, and such
> a copy may not restore. For a backup you can rely on, either stop the project
> first, or dump the database instead:
>
> ```
> docker compose exec db pg_dump -U photo photo > backup.sql
> ```
>
> A dump is consistent by design and safe to take while the site is live.

Restoring = putting both folders back and starting the project (or restoring
`data/photos` and replaying the dump into a fresh database).

### 8. Updating the app

Update the Compose files (keep `.env` and `data/`), pin the desired image tag,
then run `docker compose pull app` followed by `docker compose up -d app`.
Database migrations run automatically at container startup; no NAS compilation
is required.

---

## Local development

Requirements: Node.js 26+, and Docker for the database.

```
npm install

# A disposable Postgres for development:
docker run -d --name photo-dev-pg -p 5432:5432 \
  -e POSTGRES_USER=photo -e POSTGRES_PASSWORD=photo -e POSTGRES_DB=photo \
  postgres:17-alpine

# Point .env at it (see .env.example), then:
npx prisma migrate deploy
npm run dev              # http://localhost:3000
```

### Tests

Database-focused scripts and mutation-enabled end-to-end tests need disposable
data. **Never set `E2E_ALLOW_MUTATIONS=1` against a production database.**

| Command | What it proves |
|---|---|
| `npm run test:concurrency` | Booking capacity and lottery prize stock hold under simultaneous requests |
| `npm run test:isolation` | The ownership helpers refuse another account's ids; invites redeem once; usernames are reserved |
| `npm run test:quota` | The storage cap holds under concurrent uploads; reconcile recovers drift |
| `npm run test:security` | Streaming limits and cleanup, proxy trust, path containment, and recoverable quarantine |
| `npm run test:security:db` | Versioned registration consent and locked public-lottery availability checks |
| `npm run test:images` | Master compression, exact Original preservation, TIFF support, metadata removal, and pixel limits |
| `npm run test:http` | Cross-tenant pen pass plus pending-photo privacy over real HTTP (needs `npm run dev` running) |
| `npm run test:e2e` | Role-aware navigation, responsive layouts, settings, pending photo uploads and booking workflows, English/Chinese themes, and axe accessibility checks |
| `npm run test:e2e:ui` | The same Playwright suite in its interactive runner |

Pull requests to `main` run these checks with migrations and a disposable
PostgreSQL service in GitHub Actions. Keep auto-merge disabled until the
**Security and UX verification** job succeeds.

> These suites are worth their weight only because each has been checked to
> **fail** when the protection it covers is removed. If you change one, verify
> it still fails against a deliberately broken implementation — a test that
> cannot fail proves nothing. The reasons each is shaped the way it is are in
> the file headers; `test-concurrency.ts` in particular explains why a "fire N
> concurrent requests" test can pass against code with no lock at all.

#### End-to-end tests

Playwright checks the management UI at 320, 375, 768 and 1280 pixels. It uses
the installed Chrome channel by default; set `PLAYWRIGHT_CHANNEL` to override
it. `PLAYWRIGHT_BASE_URL` defaults to `http://127.0.0.1:3000`.

For the full workflow suite, use the isolated Compose stack on port 3001 and
provide `E2E_ADMIN_USERNAME`, `E2E_ADMIN_PASSWORD` and `E2E_SESSION_SECRET`
with values matching its `.env`. Set `E2E_ALLOW_MUTATIONS=1` only for this
disposable stack. Optional `E2E_USER_USERNAME` and `E2E_USER_PASSWORD` values
exercise the regular-account role directly; otherwise the suite can derive a
read-only regular-user session when a second account exists.

Mutation mode is intentionally fixed to `http://127.0.0.1:3001` and a
loopback PostgreSQL database named `photo_e2e`. Before the suite starts, it
creates a one-time marker in that database and requires the target app to
render it, then deletes it. This app/database handshake prevents a disposable
runner database from being paired accidentally with another local or remote
site.

```sh
docker compose -p photo-platform-e2e -f docker-compose.e2e.yml up -d --build

PLAYWRIGHT_BASE_URL=http://127.0.0.1:3001 \
E2E_ADMIN_USERNAME=admin \
E2E_ADMIN_PASSWORD='replace-with-the-disposable-admin-password' \
E2E_SESSION_SECRET='replace-with-the-disposable-session-secret' \
E2E_ALLOW_MUTATIONS=1 \
E2E_DATABASE_URL='postgresql://photo:photo-e2e-only@127.0.0.1:5433/photo_e2e?schema=public&connection_limit=10' \
npm run test:e2e

docker compose -p photo-platform-e2e -f docker-compose.e2e.yml down -v
rm -rf -- ./data/e2e-photos
```

The final two commands remove the isolated database volume and test-only photo
folder. They do not touch `data/photos` or `data/pg`.

### Migrations

**Migrations are additive.** Add one with `npx prisma migrate dev --name
what_changed`; never edit or regenerate one that has been applied. See the note
at the top of [prisma/schema.prisma](prisma/schema.prisma).

## Adding email confirmations later

The booking flow already calls `notifyBookingCreated()` /
`notifyBookingCancelled()` in [src/lib/notify.ts](src/lib/notify.ts) with
everything an email needs (visitor contact, event, slot times, and the
visitor's manage/cancel link). To enable email: `npm install nodemailer`,
implement those two functions with SMTP credentials from new `SMTP_*` env
vars, and rebuild. Nothing else has to change.

## Notes & limits

- Uploads: JPEG, PNG, WebP, TIFF (`.tif` and `.tiff`). HEIC is not supported — export/convert first. TIFF processing is more CPU- and memory-intensive on NAS hardware, and the same per-file upload limit applies.
- Pending uploads are fully processed, private and recoverable after a page
  reload. The exact source and one compressed candidate both count toward the
  photographer's storage temporarily; **Create** keeps the chosen master,
  removes the other copy and releases that space. A per-photo preset can be
  changed before Create without uploading the source again.
- Unpublished albums are fully hidden (404) from everyone but their owner, and
  their images are blocked too. Original files are only ever served to the
  photo's owner.
- The storage cap is enforced again after compression, once the exact source,
  candidate and rendition sizes are known. If the complete pending comparison
  would exceed the allowance, it is cleaned up and the upload is refused.
- Slot times are stored and shown exactly as typed (no timezone conversion),
  which is the sane behaviour when photographer and clients are in the same
  city.
- Rate limits: 10 login attempts / 15 min, 10 registrations / 15 min, 8
  bookings / hour per IP. These are in-memory, which assumes a single app
  container — the last such assumption in the codebase, and the first thing to
  revisit if the app is ever run as more than one replica.

This project is licensed under the terms in [LICENSE](LICENSE).
