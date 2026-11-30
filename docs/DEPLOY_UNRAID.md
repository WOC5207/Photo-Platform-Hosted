# Running Photo Platform on Unraid

How the platform runs on an Unraid server, day to day from the web UI and
Windows Explorer, plus how a live site was moved there from another Docker
host. It is the same prebuilt image and the same containers as on the Synology;
only the folders and the way traffic gets in differ.

Traffic reaches the server through a **Cloudflare Tunnel**: a small
`cloudflared` container dials out to Cloudflare, so the router needs no port
forwarding and Unraid needs no reverse proxy or certificates.

---

## Contents

1. [Everyday use (no command line)](#1-everyday-use-no-command-line)
2. [Where everything lives](#2-where-everything-lives)
3. [Updating the app](#3-updating-the-app)
4. [Backups](#4-backups)
5. [Setting up a new server](#5-setting-up-a-new-server)
6. [Moving a live site onto it](#6-moving-a-live-site-onto-it)
7. [Rolling back to the old host](#7-rolling-back-to-the-old-host)

---

## 1. Everyday use (no command line)

**Start, stop, restart.** In the Unraid web UI, open the **Docker** tab. The
**Compose** section lists the `pinhaoshe` stack with **Compose Up** (create
and start everything), **Compose Down** (stop and remove the containers; the
data stays) and **Update Stack** (pull the newest image and restart). The
three containers (`photo-platform`, `photo-platform-db`,
`photo-platform-tunnel`) also appear in the normal container list, where
clicking one gives **Start**, **Stop**, **Restart** and **Logs**.

**Change a setting.** Open `\\SERVER\pinhaoshe-web` in Windows Explorer, edit
`.env` (or `docker-compose.yml`) in Notepad and save. Then press
**Compose Up** in the Docker tab: Compose recreates whichever containers the
change affects. The same files can also be edited in the browser from the
stack's **Edit Stack** menu.

**Look at the photos.** `\\SERVER\pinhaoshe-photobase` is the photo library
(`u/<account-id>/...` and `platform/`). Browse and copy freely, but don't
rename, move or delete files there: the database refers to them by name.

**See what's wrong.** Click a container in the Docker tab → **Logs**. The app
logs `Starting server...` once it's up; the tunnel logs
`Registered tunnel connection` once visitors can reach it.

## 2. Where everything lives

| Share | Storage | Holds |
| --- | --- | --- |
| `pinhaoshe-web` | `internal-ssds` pool (mirrored SSDs), secondary storage **None** | `docker-compose.yml`, `.env`, `pg/` (the database) |
| `pinhaoshe-photobase` | cache first, mover → array | every photo and site image |

- The database must stay on a share whose secondary storage is **None**: the
  mover must never shift a running database's files. `pg/` is owned by the
  database container and is not readable over SMB, which is intended.
- Photos may move from cache to array overnight; the app sees one folder
  either way. When the array fills, adding a disk grows it with no change to
  the site.
- Both shares are SMB **Private**; only the Unraid users given access can open
  them. `.env` holds the database password, session secret, admin password and
  tunnel token.
- `docker-compose.yml` on the server is
  [`docker-compose.unraid.yml`](../docker-compose.unraid.yml) from this
  repository. Its volume lines name the two shares; change them there if the
  shares are ever renamed.
- Compose Manager keeps only its own small settings for the stack on the USB
  flash drive (`/boot/config/plugins/compose.manager/projects/pinhaoshe`),
  pointing at the `pinhaoshe-web` share ("indirect" stack).

## 3. Updating the app

Every merge to `main` publishes
`ghcr.io/woc5207/photo-platform-hosted:stable` (and an immutable
`sha-<commit>` tag). To update, press **Update Stack** on the `pinhaoshe`
stack. Database migrations run automatically when the app starts.

To pin or roll back a release, set `PHOTO_PLATFORM_IMAGE` in `.env` to a
`ghcr.io/woc5207/photo-platform-hosted:sha-<commit>` tag and press
**Compose Up**. If the release you are leaving included a database migration,
restore the database backup taken before the update first (section 4).

Use the stack's buttons, not the "apply update" link on the individual
containers, so the compose settings stay in charge.

## 4. Backups

The site is the database and the photos together: back up both. A database
dump is consistent while the site is live. With the **User Scripts** plugin,
add a script scheduled daily:

```sh
#!/bin/bash
mkdir -p /mnt/user/pinhaoshe-web/backups
docker exec photo-platform-db pg_dump -U photo -d photo -Fc \
  > "/mnt/user/pinhaoshe-web/backups/photo-$(date +%F).dump"
find /mnt/user/pinhaoshe-web/backups -name 'photo-*.dump' -mtime +30 -delete
```

Then copy `pinhaoshe-web/backups/` and `pinhaoshe-photobase/` off the server
(another machine, a USB disk or cloud storage). The parity disk protects
against a disk failing, not against deletion or a bad update.

To restore a dump: **Compose Down**, start just the database
(click `photo-platform-db` → **Start**), then from an SSH session
`docker exec -i photo-platform-db pg_restore -U photo -d photo --clean --if-exists --no-owner < /mnt/user/pinhaoshe-web/backups/photo-<date>.dump`,
then **Compose Up**.

## 5. Setting up a new server

Done once, mostly in the web UI:

1. **Settings → Docker**: *Enable Docker* → **Yes**.
2. **Apps**: install **Docker Compose Manager**.
3. **Shares → Add Share**, twice, as in [section 2](#2-where-everything-lives).
   For each, under SMB: *Export* **Yes**, *Security* **Private**, and give the
   people who manage the site **Read/Write**.
4. Copy [`docker-compose.unraid.yml`](../docker-compose.unraid.yml) into the
   `pinhaoshe-web` share as `docker-compose.yml`, and put the `.env` next to
   it. Moving an existing site, copy its `.env` unchanged: the database
   password, `SESSION_SECRET` and admin login must stay the same. Starting
   fresh, begin from [`.env.example`](../.env.example). Add
   `TUNNEL_TOKEN="..."` from **Cloudflare Zero Trust → Networks → Tunnels →
   your tunnel**; the tunnel's public hostname points at `http://app:3000`.
5. **Docker → Compose → Add New Stack**: name `pinhaoshe`, and under the
   advanced options set the stack path to `/mnt/user/pinhaoshe-web`.
6. Memory: the server has plenty, so use the larger profile from
   `.env.example` (`APP_MEMORY_LIMIT="4g"`, `DB_MEMORY_LIMIT="2g"`, and so on)
   and `IMAGE_PROCESSING_CONCURRENCY="2"`.

The `tunnel` service in `docker-compose.yml` carries a
`profiles: ["until-cutover"]` line, which keeps it from starting. For a
brand-new site, delete that line, press **Compose Up**, and you are done. For
a site that is live somewhere else, leave it until the switch (section 6).

## 6. Moving a live site onto it

The database moves as a `pg_dump`, never as a copy of its folder (a copy of a
running database may not open). Photos move as plain files with `rsync`.
These steps use an SSH session as `root` on the server; add an SSH key under
**Users → root → SSH authorized keys** to avoid typing the password.

Only one place may run the tunnel connector at a time, or Cloudflare splits
visitors between the two hosts. The `until-cutover` line guarantees the copy on
Unraid stays off the internet while you rehearse.

### 6.1 Rehearse (old site keeps running)

1. Dump the database on the old host, from its compose folder. On Windows, run
   this in Git Bash or `cmd`, not PowerShell 5.1, whose `>` re-encodes binary
   output and breaks the dump:

   ```sh
   docker compose exec -T db pg_dump -U photo -d photo -Fc > photo.dump
   scp photo.dump root@SERVER:/mnt/user/pinhaoshe-web/photo.dump
   ```

2. On Unraid, start only the database (click `photo-platform-db` → **Start**,
   or **Compose Up** then stop `photo-platform`), and restore:

   ```sh
   docker exec -i photo-platform-db pg_restore -U photo -d photo --clean --if-exists --no-owner < /mnt/user/pinhaoshe-web/photo.dump
   ```

   Both sides must run Postgres 17; the compose files pin it.

3. Copy the photos. From a Synology or another Linux host, on Unraid:

   ```sh
   rsync -a --delete admin@NAS:/volume1/docker/pinhaoshe/data/photos/ /mnt/user/pinhaoshe-photobase/
   ```

   From a Windows host, with Docker Desktop running and `KEY` the private key
   Unraid accepts:

   ```powershell
   docker run --rm -v C:\path\to\data\photos:/src:ro -v KEY:/key:ro alpine:3.22 sh -c "apk add -q rsync openssh-client && cp /key /k && chmod 600 /k && rsync -a --delete -e 'ssh -i /k -o StrictHostKeyChecking=accept-new' /src/ root@SERVER:/mnt/user/pinhaoshe-photobase/"
   ```

   Then give the files to the app's user (uid 1000):
   `chown -R 1000:100 /mnt/user/pinhaoshe-photobase`.

4. Start the app (`photo-platform` → **Start**) and check it on the server:
   `curl -fsS http://127.0.0.1:3000/api/health/ready`. Compare a page and a
   few images with the old host, then **stop `photo-platform` again**: a
   running copy would also run the background jobs (moderation, emails) that
   the live site is already running.

### 6.2 Switch (about five minutes of downtime)

1. **Freeze the old site:** stop its app and tunnel
   (`docker compose stop app tunnel`, or stop the project in the GUI). From
   here the site is down and nothing new can be uploaded or booked.
2. **Final copy:** repeat steps 1 to 3 of the rehearsal. rsync only sends what
   changed.
3. **Go live on Unraid:** in `docker-compose.yml`, delete the
   `profiles: ["until-cutover"]` line under `tunnel`, save, and press
   **Compose Up**. The tunnel's logs should show
   `Registered tunnel connection`.
4. If the site was not behind this tunnel before, add the public hostnames in
   the tunnel's **Public Hostname** tab (that replaces the old DNS records).
   Moving from a host that already used the tunnel needs no DNS change.
5. Turn on **Autostart** for the stack in the Compose section, so it comes
   back by itself after a reboot.
6. Check the site from a phone on mobile data: home page, an album, a login.

Leave the old host's data untouched for a week or two as the fallback.

## 7. Rolling back to the old host

Until new uploads or bookings happen on Unraid, rolling back is the reverse
switch: **Compose Down** on Unraid (or stop `photo-platform` and
`photo-platform-tunnel`), then start the old host's app and tunnel again.
After that point, copy the newer data back first, the same way as section 6
in the other direction.
