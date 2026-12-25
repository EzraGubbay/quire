#!/bin/bash
# Nightly: pg_dump to /backups, prune local copies older than 14 days, sync dumps + files to B2, and make sure the
# bucket deletes old versions about a year after the data was created. See infra/README.md (Backup retention).
# Never echo connection settings or credentials, and never turn on `set -x`.
set -euo pipefail
local_days=14    # dumps kept on the Pi
offsite_days=365 # total age a dump reaches on B2 before it is deleted for good

# Sync only hides deleted or replaced files on B2; without a lifecycle rule those versions are kept for ever. A dump
# is hidden when it is pruned here, so hidden versions have offsite_days - local_days left. rclone can only replace
# all of a bucket's rules, so a rule is written only when there is none. Never fails the backup.
apply_b2_retention() {
  local days=$((offsite_days - local_days)) rules
  if rules=$(rclone backend lifecycle "b2:${B2_BUCKET}" 2>/dev/null | tr -d ' \t\n'); then
    if [[ "$rules" == "[]" ]]; then
      rules=$(rclone backend lifecycle "b2:${B2_BUCKET}" -o "daysFromHidingToDeleting=${days}" 2>/dev/null |
        tr -d ' \t\n') || rules=""
    fi
    # Match on the one setting that matters, not on rclone's exact JSON layout.
    if [[ "$rules" == \[\{*\}\] && "$rules" != *'},{'* && "$rules" == *"\"daysFromHidingToDeleting\":${days}"[,}]* &&
      "$rules" == *'"fileNamePrefix":""'* && "$rules" != *'"daysFromUploadingToHiding":'[0-9]* ]]; then
      echo "[backup] b2 retention: old versions are deleted ${days} days after they are hidden"
      return 0
    fi
    if [[ -n "$rules" && "$rules" != "[]" ]]; then
      echo "[backup] WARNING: the bucket has a different lifecycle rule; left unchanged, so off-site retention may not be ${offsite_days} days: ${rules}" >&2
      return 0
    fi
  fi
  echo "[backup] WARNING: could not set the B2 lifecycle rule, so old versions are kept for ever. The application key needs the listBuckets and writeBuckets capabilities." >&2
}

ts=$(date -u +%Y%m%dT%H%M%SZ)
mkdir -p /backups/db
pg_dump --format=custom --compress=6 --file="/backups/db/quire-${ts}.dump"
find /backups/db -name 'quire-*.dump' -mtime +"$local_days" -delete
echo "[backup] dumped quire-${ts}.dump"
if [[ -n "${B2_ACCOUNT_ID:-}" && -n "${B2_APPLICATION_KEY:-}" ]]; then
  export RCLONE_CONFIG_B2_TYPE=b2 RCLONE_CONFIG_B2_ACCOUNT="$B2_ACCOUNT_ID" RCLONE_CONFIG_B2_KEY="$B2_APPLICATION_KEY"
  rclone sync /backups/db "b2:${B2_BUCKET}/db" --fast-list --transfers 4
  rclone sync /data/files "b2:${B2_BUCKET}/files" --fast-list --transfers 4
  echo "[backup] synced to b2:${B2_BUCKET}"
  apply_b2_retention
else
  echo "[backup] B2 credentials not set; local dump only"
fi
