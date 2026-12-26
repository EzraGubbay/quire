# Quire updater

Every merge to `main` reaches the Pi by itself. GitHub builds and signs a release, and the Pi fetches it. GitHub has no
access to the Pi, and the Pi installs nothing that GitHub's `deploy.yml` on `main` did not sign.

1. `deploy.yml` builds the three images, writes `release.json` (image digests, Compose file, version), signs it with
   [cosign](https://docs.sigstore.dev/) and publishes both files as the tiny image `ghcr.io/ezragubbayinc/quire:release`.
   There is no signing key to keep: the certificate names the workflow file, the branch and the repository.
2. Cron on the Pi runs `quire_update.py run` every two minutes. For a new release it checks the signature, that the
   release is newer than everything before it, and that the Compose file stays within `baseline.json`.
3. It downloads the images, dumps the database if migrations changed, and switches. If the new version is not healthy
   within four minutes, it puts the previous one back.
4. The `confirm` job in GitHub turns red if the Pi does not run the new version.

| File | Purpose |
|---|---|
| `quire_update.py` | The updater: fetch, check, install, go back |
| `registry.py`, `release.py`, `compose_guard.py` | Its parts: download, `release.json`, limits on the Compose file |
| `baseline.json` | The Compose file this Pi accepts. Only the parts listed in `compose_guard.py` may differ |
| `install.sh`, `get-cosign.sh` | Installs or updates all of this on the Pi |
| `set_credential.py` | Changes one credential in `/srv/quire/.env` without showing it |
| `make_release.py` | Runs on GitHub and writes `release.json` |

## Install or update it

A release never changes the updater, so do this by hand after changing one of these files, `../prune-images.sh` or
`../../backup/predeploy-dump.sh`:

```bash
git archive HEAD:infra pi backup | ssh researchpi 'd=$(mktemp -d); trap "rm -rf $d" EXIT; tar -C "$d" -xf - && "$d/pi/updater/install.sh"'
```

The first install starts paused: it checks releases and says what it would do. To start it, set the repository variable
`DEPLOY_MODE` to `pull` (`gh variable set DEPLOY_MODE --body pull`), wait until no Deploy run is active and the newest one
is green (if its `release` job failed, use "Re-run failed jobs" first), then remove `/srv/quire/updater/PAUSED`. Without
the variable, the old runner job still deploys every merge and pauses the updater again. To go back to the runner, delete
the variable. A merge arrived through the updater only if `journalctl -t quire-update` says `INSTALLED` with its version.

**Changing `infra/compose.yml`:** settings of `app` and `backup` (as quoted plain text, `LIMIT: "5"`) and new volumes for
`app` need nothing special. For anything else (a new service, a port, another database image) CI fails until
`baseline.json` matches: `yq -o=json infra/compose.yml > infra/pi/updater/baseline.json`. Read what you allow, then
install the updater from the branch **before** merging. The Pi refuses the release otherwise.

**Moving the repository** to another owner: the signature names the owner, so the Pi installs nothing until it knows the
new one. In one pull request, change `OWNER` in `release.py`, the three image addresses in `infra/compose.yml`, and
`baseline.json` as above. CI fails until all of them match. After the merge, make the three new packages public (the Pi
downloads without a login), install the updater from `main`, and use "Re-run all jobs" on the Deploy run.

## Day to day

On the Pi, with `u=/srv/quire/updater`:

- What happened: `journalctl -t quire-update`
- What is installed, refused or waiting: `python3 $u/quire_update.py status`
- Check a release without installing it: `python3 $u/quire_update.py check [tag]`. Each one is also kept as
  `release-<run id>.<attempt>`.
- Pause: `touch $u/PAUSED`. Continue: `rm $u/PAUSED`.
- Why a version did not start: `$u/failed-app.log` and `$u/docker.log`. Both can hold private data.
- Roll back a version that starts but misbehaves: revert it on `main`. Faster, on the Pi, to the last other version
  that worked:

  ```bash
  touch $u/PAUSED && flock -w 900 $u/lock cp $u/rollback-compose.yml /srv/quire/compose.yml &&
    rm -f $u/pending.json && cd /srv/quire && docker compose up -d
  ```

  Right after a switch from the runner that file does not exist yet. Then put the image named in
  `/srv/quire/.previous_image` into the `image` line of `app` in `/srv/quire/compose.yml` instead.
  Remove `PAUSED` once the revert is merged. The database is not rolled back; see `infra/README.md` for that.
- Try a failed deploy again: "Re-run all jobs" in GitHub, which makes a newer release.
- Deploy a fix after a failed release: the fix waits until the failed run ends (up to 18 minutes). Once only the
  `confirm` job is still running, cancel that run to let the fix through.
- Change a credential: copy the new value on the Mac, then run

  ```bash
  pbpaste | ssh researchpi 'python3 /srv/quire/updater/set_credential.py QUIRE_RESEARCH_API_KEY && cd /srv/quire && docker compose up -d'
  ```

  Without a name, the command lists the ones it can change. This is for `DEPLOY_MODE` = `pull`, where the Actions
  secrets no longer reach the Pi. Keep a copy of each credential in your password manager.
- Forget everything it knows (after repairing something by hand): remove `$u/state.json` and `$u/pending.json`. It then
  accepts any signed release once, older ones too.

## Test it

`python -m pytest infra/pi/updater/tests` runs the updater against a local registry and a stand-in `docker`. To test the
Pi itself, run the Deploy workflow by hand with `drill`. `altered` and `unsigned` show up in the journal as RETRY LATER
with "the signature was not confirmed", `extra_rights` as REFUSED; none of them may be installed. `broken_start` must
bring the previous version back. Run a normal deploy afterwards.
