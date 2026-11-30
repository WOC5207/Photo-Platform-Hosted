# Running Photo Platform on Unraid

How to run the platform on an Unraid server, and how to move a live site onto
it from another Docker host (a Synology NAS or a Windows PC) with a few
minutes of downtime. The app itself is the same prebuilt image the Synology
guide uses; only the folders and the way traffic gets in differ.

Traffic reaches the server through a **Cloudflare Tunnel**: a small
`cloudflared` container dials out to Cloudflare, so the router needs no port
forwarding and Unraid needs no reverse proxy or certificates.

---

## Contents

1. [What you need](#1-what-you-need)
2. [Folder layout](#2-folder-layout)
3. [Put the files on the server](#3-put-the-files-on-the-server)
4. [Start it without the tunnel](#4-start-it-without-the-tunnel)
5. [Move the data from the old host](#5-move-the-data-from-the-old-host)
6. [Cut over](#6-cut-over)
7. [Rolling back](#7-rolling-back)
8. [Updating the app](#8-updating-the-app)
9. [Backups](#9-backups)

---

## 1. What you need

- Unraid 6.12 or later with the array started and Docker enabled
  (**Settings → Docker**).
- The `docker compose` command. Unraid does not ship it; install the
  **Docker Compose Manager** plugin from **Apps**, which adds it.
- SSH access as `root` (**Settings → Management Access → Use SSH**). Adding
  a public key under **Users → root → SSH authorized keys** avoids typing the
  password for every copy below.
- An x86-64 CPU. The image is built for `linux/amd64` only.
- A Cloudflare Tunnel whose public hostname (e.g. `pinhaoshe.ca`) points at
  `http://app:3000`, and its token (**Zero Trust → Networks → Tunnels →
  your tunnel → Configure**). An existing tunnel is reused as it is.

## 2. Folder layout

Everything lives in one appdata folder, laid out like the Synology project
folder so the same `.env` works unchanged:

```
/mnt/user/appdata/pinhaoshe/
├── docker-compose.yml           # from the repository, unchanged
├── docker-compose.override.yml  # docker-compose.unraid.yml, renamed
├── .env                         # secrets and tuning; never commit it
└── data/
    ├── pg/                      # the database
    └── photos/                  # every photo and site image
```

Keep the `appdata` share on the cache pool (its default). Postgres does many
small synced writes, which a spinning-disk array with parity handles slowly.
To keep the data somewhere else, set `UNRAID_DATA_DIR` in `.env` to the folder
that should contain `pg/` and `photos/`.

## 3. Put the files on the server

From a checkout of the repository:

```sh
ssh root@UNRAID "mkdir -p /mnt/user/appdata/pinhaoshe/data/pg /mnt/user/appdata/pinhaoshe/data/photos"
scp docker-compose.yml root@UNRAID:/mnt/user/appdata/pinhaoshe/docker-compose.yml
scp docker-compose.unraid.yml root@UNRAID:/mnt/user/appdata/pinhaoshe/docker-compose.override.yml
```

Then the `.env`. Moving an existing site, copy its `.env` as it is: the
database password, `SESSION_SECRET` and admin login must stay the same.
Starting fresh, begin from `.env.example`. Either way, make sure it contains:

```sh
TUNNEL_TOKEN="<token from the Cloudflare dashboard>"
# Leave COMPOSE_PROFILES out until the cut-over in step 6.
```

Size the memory limits to the server. The larger-NAS profile in
`.env.example` (about 6 GB in total) suits a server with 16 GB or more; with
plenty of cores, `IMAGE_PROCESSING_CONCURRENCY="2"` speeds up uploads.

`chmod 600 /mnt/user/appdata/pinhaoshe/.env` keeps the secrets readable by
root only.

## 4. Start it without the tunnel

```sh
cd /mnt/user/appdata/pinhaoshe
docker compose pull
docker compose up -d db          # just the database for now
```

Without `COMPOSE_PROFILES=tunnel` in `.env` the tunnel does not start, so
nothing you do on Unraid is visible from the internet yet. For a brand-new
site, run `docker compose up -d` now, and continue at [step 6](#6-cut-over).
Moving a site, restore the data first (step 5), and only then start the app:
its first start runs the database migrations.

## 5. Move the data from the old host

The database moves as a `pg_dump`, never as a copy of its folder (a copy of a
running database may not open, and the folder's file ownership differs between
hosts). Photos move as plain files.

Do a **rehearsal** first while the old site keeps running, check the copy on
Unraid, then repeat the same commands for real during the cut-over.

### 5.1 Database

On the old host, from its compose folder:

```sh
docker compose exec -T db pg_dump -U photo -d photo -Fc > photo.dump
scp photo.dump root@UNRAID:/mnt/user/appdata/pinhaoshe/photo.dump
```

On a Windows host, run those in `cmd`, not PowerShell 5.1: PowerShell's `>`
re-encodes the binary dump and breaks it.

On Unraid:

```sh
cd /mnt/user/appdata/pinhaoshe
docker compose stop app                    # if it is running
docker compose exec -T db pg_restore -U photo -d photo --clean --if-exists --no-owner < photo.dump
```

Both sides must run the same Postgres major version (17); the compose file
pins it.

### 5.2 Photos

From a **Synology** (or any Linux host), pull them onto Unraid with rsync
(DSM: enable **Control Panel → Terminal & SNMP → SSH**):

```sh
rsync -a --delete admin@NAS:/volume1/docker/pinhaoshe/data/photos/ /mnt/user/appdata/pinhaoshe/data/photos/
```

From a **Windows** host, run rsync in a throwaway container so deletions are
mirrored too (Docker Desktop must be running; `KEY` is the private key that
Unraid accepts):

```powershell
docker run --rm -v C:\path\to\data\photos:/src:ro -v KEY:/key:ro alpine sh -c "apk add -q rsync openssh-client && cp /key /k && chmod 600 /k && rsync -a --delete -e 'ssh -i /k -o StrictHostKeyChecking=accept-new' /src/ root@UNRAID:/mnt/user/appdata/pinhaoshe/data/photos/"
```

Then, on Unraid, hand the files to the app's user. The container fixes this
itself only when the top folder's owner is wrong, so do it explicitly:

```sh
chown -R 1000:1000 /mnt/user/appdata/pinhaoshe/data/photos
```

### 5.3 Check the copy

```sh
cd /mnt/user/appdata/pinhaoshe
docker compose up -d
docker compose logs -f app       # wait for "Starting server..."
curl -fsS http://127.0.0.1:3000/api/health/ready && echo ready
```

To click around before going live, forward the port to your computer with
`ssh -L 3000:127.0.0.1:3000 root@UNRAID` and open `http://localhost:3000`.
Signing in may not work there, since the app expects to be reached at
`APP_BASE_URL`, but public pages and images show whether the photos arrived.
Anything you change on this copy is overwritten by the real move.

## 6. Cut over

Plan for about five minutes of downtime. Only one place may run the tunnel
connector at a time, or Cloudflare splits visitors between the two hosts.

1. **Freeze the old site.** On the old host:
   `docker compose stop app tunnel` (on a Synology behind DSM's reverse proxy,
   just stop the project). From now on the site is down and nothing new can
   be uploaded or booked.
2. **Final copy.** Repeat [5.1](#51-database) and [5.2](#52-photos) exactly.
   The photo pass only sends what changed since the rehearsal.
3. **Go live on Unraid.** Add `COMPOSE_PROFILES=tunnel` to `.env`, then:

   ```sh
   cd /mnt/user/appdata/pinhaoshe
   docker compose up -d
   docker compose logs tunnel       # look for "Registered tunnel connection"
   ```

4. **Point Cloudflare at the tunnel** if the site was not already behind it:
   in DNS, replace the old `pinhaoshe.ca` / `www` records with the tunnel's
   public hostnames (adding them in the tunnel's **Public Hostname** tab
   creates the DNS records). Moving from a host that already used this tunnel
   needs no DNS change at all.
5. **Check** the site from a phone on mobile data: home page, an album, a
   login. Uploads and bookings made from now on live on Unraid.

Leave the old host's data untouched for a week or two as the fallback.

## 7. Rolling back

Until new uploads or bookings happen on Unraid, rolling back is just the
reverse switch: `docker compose stop app tunnel` on Unraid, then start the old
host again (`docker compose up -d`, with `--profile tunnel` on a host that ran
the tunnel). After that point, copy the newer data back first, the same way as
step 5 in the other direction.

## 8. Updating the app

Every merge to `main` publishes `ghcr.io/woc5207/photo-platform-hosted:stable`
(and an immutable `sha-<commit>` tag). To update:

```sh
cd /mnt/user/appdata/pinhaoshe
docker compose exec -T db pg_dump -U photo -d photo -Fc > backup-$(date +%F).dump
docker compose pull app
docker compose up -d
```

Migrations run automatically when the app starts. To roll back code, set
`PHOTO_PLATFORM_IMAGE` in `.env` to the previous `sha-<commit>` tag and run
`docker compose up -d`, restoring the dump first if the release included a
migration.

Unraid's own Docker tab shows these containers, but update them with
`docker compose`, not its "apply update" button, so the compose settings stay
in charge.

## 9. Backups

As on any host, the site is the database and the photos together: back up
both. A nightly dump is consistent while the site is live. With the **User
Scripts** plugin, schedule a daily script such as:

```sh
#!/bin/bash
cd /mnt/user/appdata/pinhaoshe || exit 1
mkdir -p backups
docker compose exec -T db pg_dump -U photo -d photo -Fc > "backups/photo-$(date +%F).dump"
find backups -name 'photo-*.dump' -mtime +30 -delete
```

and copy `backups/` and `data/photos/` off the server (another machine, a USB
disk or cloud storage). The **Appdata Backup** plugin also works: it stops the
containers while it copies, so its copy of `data/pg` is safe to restore.
