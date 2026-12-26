# Quire infrastructure

| File | Purpose |
|---|---|
| `Dockerfile` | Multi-stage build of the Next.js app (standalone output), arm64 + amd64 |
| `compose.yml` | Production stack on the Pi: `db` (Postgres 17 + pgvector), `app`, `cloudflared`, `backup` |
| `compose.dev.yml` | Local Postgres for development |
| `.env.example` | Variables the production stack needs; copy to `/srv/quire/.env` |
| `pi/bootstrap.sh` | One-time OS setup on a fresh Raspberry Pi OS Lite (Docker, firewall, upgrades) |
| `pi/install-runner.sh` | Registers the GitHub Actions self-hosted runner as a service |
| `pi/updater/` | Fetches signed releases and installs them on the Pi, instead of the runner |
| `cloudflared/README.md` | Tunnel setup and how to read its token from the CLI |
| `backup/` | Nightly `pg_dump` + `rclone` sync of dumps and files to Backblaze B2, plus `restore.sh` |

## First deployment, in order

1. `scp infra/pi/*.sh researchpi:~/` then `ssh -t researchpi 'sudo ./bootstrap.sh'` (asks for your sudo password; piping the script over stdin would stop sudo from prompting), then reconnect.
2. Follow `cloudflared/README.md` for the tunnel token; create a GitHub OAuth app (callback `https://quire.ezragubbay.com/api/auth/callback/github`); fill `/srv/quire/.env` from `.env.example`.
3. Register the runner: `ssh -t researchpi "RUNNER_TOKEN=$(gh api -X POST repos/EzraGubbayInc/quire/actions/runners/registration-token -q .token) ./install-runner.sh"` (sudo prompts once for the service install).
4. Push to `main`. The `deploy` workflow builds the image, and the runner on the Pi pulls it, runs migrations, and starts the stack.

## Day-to-day

- Logs: `ssh researchpi 'cd /srv/quire && docker compose logs -f app'`
- Manual backup: `docker compose exec backup backup.sh`
- Restore: `docker compose exec backup restore.sh`
- Pre-deploy dumps: when a deploy changes `apps/web/drizzle/`, the deploy workflow first writes `/backups/predeploy/quire-predeploy-*.dump` (newest 5, local only). Restore one with `docker compose exec backup restore.sh /backups/predeploy/<file>`; this discards writes made after the dump. A plain `restore.sh` only replaces objects that are in the dump, so tables a bad migration created afterwards stay (it prints a warning naming them); for that case follow [Restore after a bad migration](#restore-after-a-bad-migration).
- Deploys: the Pi fetches signed releases itself; see [`pi/updater/README.md`](pi/updater/README.md).
- Roll back: see "Day to day" in [`pi/updater/README.md`](pi/updater/README.md). `QUIRE_IMAGE` in `.env` counts only for
  versions that the old runner job deployed; the updater writes the exact images into `compose.yml`. The Pi keeps the newest five versions (`infra/pi/prune-images.sh`), or only the running one when less than 3 GiB is free before a deploy; older ones are pulled from GHCR again.

## Backup retention

| Where | What | Kept |
|---|---|---|
| Pi, `/backups/db` | Nightly database dumps | 14 days |
| B2, `db/` | The same dumps | about one year |
| B2, `files/` | Files that were deleted or replaced | about one year after that |
| B2, `files/` | Current files | as long as they exist on the Pi |

The pre-deploy dumps are separate (newest 5, on the Pi only).

`rclone sync` only hides files on B2 (no `--b2-hard-delete`). After each sync, `backup.sh` makes sure the bucket has a
lifecycle rule that deletes hidden versions 351 days (365 minus the 14 local days) after they are hidden. It writes
the rule only when the bucket has none; a different rule is left alone and logged as a warning. The application key
needs the `listBuckets` and `writeBuckets` capabilities on top of the read, write and delete file capabilities that
sync uses. Without them the backup still runs, but it logs a warning and old versions are kept for ever. Check the log
after changing the key.

### Restore a dump older than 14 days

The dump is a hidden version on B2, which `--b2-versions` makes visible. Its name gets a `-v<date>-<time>` suffix.
Run these in the backup container (`docker compose exec backup bash`; the key also needs `listFiles` and `readFiles`):

```bash
export RCLONE_CONFIG_B2_TYPE=b2 RCLONE_CONFIG_B2_ACCOUNT="$B2_ACCOUNT_ID" RCLONE_CONFIG_B2_KEY="$B2_APPLICATION_KEY"
rclone lsf --b2-versions "b2:${B2_BUCKET}/db"
rclone copy --b2-versions --include "<name from the list>" "b2:${B2_BUCKET}/db" /backups/restore
restore.sh "/backups/restore/<name from the list>"
```

Delete `/backups/restore` afterwards. Do not copy the dump into `/backups/db`: the next sync would upload it again, and
a plain `restore.sh` could pick it up as the newest dump. This restores the database only; old versions of files are
under `files/` in the bucket. Data that a user has deleted comes back with an old dump, so delete it again after
restoring.

## Restore after a bad migration

A migration that ran after the pre-deploy dump leaves its new tables, indexes and types behind when you restore with a
plain `restore.sh` (it only replaces what is in the dump), and the next boot of the new image would then fail
re-running the migration with "already exists". The migration journal table is part of the dump, so it is reset to the
dump's rows; the leftover objects are what break the next boot. Use a fresh restore instead:

1. Find the dump: `docker compose exec backup ls -1t /backups/predeploy/`. Of the files that end in
   `-to-<first 12 characters of the bad version>.dump`, take the oldest: a later one can already contain the bad migration.
2. Pause the updater:
   `touch updater/PAUSED && flock -w 900 updater/lock true` (in `/srv/quire`). Run
   `docker compose stop app`. Then make sure `compose.yml` names a version from before the bad migration:
   - If `python3 updater/quire_update.py status` shows the bad version as installed, copy `updater/rollback-compose.yml`
     over `compose.yml`. If the updater already went back by itself, leave `compose.yml` as it is.
   - If there is no `rollback-compose.yml` yet, put the image named in `.previous_image` into the `image` line of `app`.
     For any other version, take a tag from `docker image ls ghcr.io/ezragubbayinc/quire`.

   Do not start the new image: it re-runs the bad migration at boot.
3. Restore into a fresh database: `docker compose exec backup restore.sh --fresh --confirm quire /backups/predeploy/<file>`.
   It refuses if `--confirm` differs from the database name, the dump is unreadable, or another session is still
   connected; it drops and recreates the database only after those checks pass.
4. `rm -f updater/pending.json && docker compose up -d app`. Otherwise the updater puts back the version it still remembers.
5. Fix forward on main with a **new** migration file before the next deploy; never edit the migration that already ran.
   Remove `/srv/quire/updater/PAUSED` once the fix is merged.

Writes made after the dump are lost. The files volume is not touched. Avoid 03:15 UTC (the nightly backup).

## Change feed kill switch

Migration `0023_change_log` adds commit-time triggers on `projects`, `sessions`, `documents` and `notes` that record
changes for the mobile change feed (`GET /api/mobile/v1/changes`). Rolling back the image does not remove them. If the
feed misbehaves in production:

1. Stop capturing: in `docker compose exec db psql -U <user> -d <db>`, run
   `ALTER TABLE <t> DISABLE TRIGGER change_log_<t>;` for each of `projects`, `sessions`, `documents` and `notes`.
   Writes then stop serializing on the feed's advisory lock.
2. To turn it back on, run `ALTER TABLE <t> ENABLE TRIGGER change_log_<t>;` for the same four tables, then
   `TRUNCATE change_log;` (without `RESTART IDENTITY`). Changes made while the triggers were off were never recorded;
   emptying the table makes every client's cursor either ahead of the head or below the oldest row, so each client
   gets `reset` and does a full refresh instead of silently missing that gap.
