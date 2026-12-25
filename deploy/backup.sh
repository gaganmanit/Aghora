#!/usr/bin/env bash
# Nightly backup of the Aghora ERP: database (pg_dump -Fc) and uploaded files (tar), each
# encrypted with age to $BACKUP_DIR/<yyyymmdd-hhmmss>/, kept $BACKUP_KEEP_DAYS days (14), then
# copied off-site with rclone if BACKUP_REMOTE is set. Nothing unencrypted touches the disk.
#
# Runs on the server (host), next to the running compose stack. Cron, 02:00 India time
# (see RUNBOOK.md):
#   CRON_TZ=Asia/Kolkata
#   0 2 * * * /opt/aghora/deploy/backup.sh >> /var/log/aghora-backup.log 2>&1
#
# Settings come from the environment, else deploy/.env: AGE_RECIPIENT (required; one or more
# age public keys separated by spaces), BACKUP_DIR, BACKUP_KEEP_DAYS, BACKUP_REMOTE.
# Needs: docker (compose v2), age, and rclone if BACKUP_REMOTE is set.
#
# Pass 11, 4.8: every run ends by writing a status file through the api container, to
# /data/files/_system/backup-status.json on the files volume, which Settings shows the owner:
#   {"finishedAt":"<ISO>","ok":true,"sizeBytes":<n>,"offsite":"copied"|"failed"|"not_set"}
# A failed step writes {"finishedAt":"<ISO>","ok":false,"step":"<step>","offsite":"not_set"}.
# The file never holds a remote name, a key, a recipient or a path.
set -euo pipefail
umask 077

DEPLOY_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ENV_FILE="${ENV_FILE:-$DEPLOY_DIR/.env}"

log() { echo "$(date '+%Y-%m-%d %H:%M:%S') backup: $*"; }
die() { log "ERROR: $*"; exit 1; }

# The value of NAME from the environment, else from deploy/.env, else empty.
setting() {
  local name=$1 line
  if [[ -n "${!name:-}" ]]; then printf '%s' "${!name}"; return; fi
  [[ -f "$ENV_FILE" ]] || return 0
  line=$(grep -E "^${name}=" "$ENV_FILE" | tail -n 1 || true)
  line=${line#*=}
  line=${line%\"}; line=${line#\"}; line=${line%\'}; line=${line#\'}
  printf '%s' "$line"
}

AGE_RECIPIENT=$(setting AGE_RECIPIENT)
BACKUP_DIR=$(setting BACKUP_DIR); BACKUP_DIR=${BACKUP_DIR:-/backups}
KEEP_DAYS=$(setting BACKUP_KEEP_DAYS); KEEP_DAYS=${KEEP_DAYS:-14}
BACKUP_REMOTE=$(setting BACKUP_REMOTE)

[[ -n "$AGE_RECIPIENT" ]] || die "AGE_RECIPIENT is not set (deploy/.env)"
[[ "$KEEP_DAYS" =~ ^[0-9]+$ ]] || die "BACKUP_KEEP_DAYS must be a number of days"
command -v age >/dev/null || die "age is not installed (apt install age)"
if [[ -n "$BACKUP_REMOTE" ]]; then command -v rclone >/dev/null || die "rclone is not installed"; fi

compose() { docker compose -f "$DEPLOY_DIR/docker-compose.yml" "$@"; }

# The step running now, named in the status file if it fails.
step=start
# Writes the status file (one JSON line on stdin) to the files volume. A failure to write it is
# logged and changes nothing else.
write_status() {
  compose exec -T api sh -c 'mkdir -p /data/files/_system && cat > /data/files/_system/backup-status.json' \
    || log "could not write the backup status file"
}
now_iso() { date -u '+%Y-%m-%dT%H:%M:%SZ'; }

recipients=()
for r in $AGE_RECIPIENT; do recipients+=(-r "$r"); done

stamp=$(date +%Y%m%d-%H%M%S)
dest="$BACKUP_DIR/$stamp"
work="$dest.partial"
mkdir -p "$work"
on_exit() {
  local status=$?
  rm -rf "$work"
  if [[ $status -ne 0 ]]; then
    log "FAILED (exit $status); no backup was saved"
    printf '{"finishedAt":"%s","ok":false,"step":"%s","offsite":"not_set"}\n' "$(now_iso)" "$step" | write_status
  fi
}
trap on_exit EXIT

step=database
log "dumping the database"
compose exec -T postgres pg_dump -U aghora -d aghora -Fc | age "${recipients[@]}" -o "$work/db.dump.age"

step=files
log "archiving uploaded files"
# /data/files is the fixed path of the files volume inside the api container (docker-compose.yml).
# The status file in _system/ is left out: it says how the last run went, not what to restore.
compose exec -T api tar -C /data/files --exclude=./_system -cf - . | age "${recipients[@]}" -o "$work/files.tar.age"

step=check
[[ -s "$work/db.dump.age" && -s "$work/files.tar.age" ]] || die "a backup file is empty"
step=save
mv "$work" "$dest"
trap - EXIT
log "saved $dest ($(du -sh "$dest" | cut -f1))"
size_bytes=$(du -sb "$dest" | cut -f1)

# Keep KEEP_DAYS days: remove backup folders (and failed partial ones) older than that.
find "$BACKUP_DIR" -mindepth 1 -maxdepth 1 -type d -name '20*' -mmin +$((KEEP_DAYS * 24 * 60)) -print -exec rm -rf {} + \
  | sed 's/^/removed old backup /' || true

offsite=not_set
if [[ -n "$BACKUP_REMOTE" ]]; then
  log "copying to $BACKUP_REMOTE/$stamp"
  # The local backup is already saved; a failed off-site copy must still say FAILED (RUNBOOK).
  rclone copy "$dest" "$BACKUP_REMOTE/$stamp" || {
    status=$?
    log "FAILED (rclone exit $status): the off-site copy to $BACKUP_REMOTE was not made; the local backup $dest was saved"
    printf '{"finishedAt":"%s","ok":true,"sizeBytes":%s,"offsite":"failed"}\n' "$(now_iso)" "$size_bytes" | write_status
    exit "$status"
  }
  offsite=copied
fi
printf '{"finishedAt":"%s","ok":true,"sizeBytes":%s,"offsite":"%s"}\n' "$(now_iso)" "$size_bytes" "$offsite" | write_status
log "done"
