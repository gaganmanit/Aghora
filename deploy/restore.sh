#!/usr/bin/env bash
# Restore a backup made by backup.sh.
#
#   deploy/restore.sh <backup-folder> <age-key-file> --drill
#       Safe test: restores the database into a scratch database (aghora_drill) and lists the
#       files, prints what it found, then deletes the scratch copy. The live system is untouched.
#
#   deploy/restore.sh <backup-folder> <age-key-file>
#       Real restore: REPLACES the live database and uploaded files with the backup.
#       Stops the api while it works, then starts it again. Asks you to type RESTORE first.
#
# <backup-folder> holds db.dump.age and files.tar.age (e.g. /backups/20261211-020000).
# <age-key-file> is the private key (AGE-SECRET-KEY-...) matching AGE_RECIPIENT.
set -euo pipefail
umask 077

DEPLOY_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
log() { echo "$(date '+%Y-%m-%d %H:%M:%S') restore: $*"; }
die() { log "ERROR: $*"; exit 1; }
compose() { docker compose -f "$DEPLOY_DIR/docker-compose.yml" "$@"; }

[[ $# -ge 2 ]] || { sed -n '2,15p' "$0"; exit 1; }
SRC=$1
KEY=$2
MODE=${3:-live}
DB=aghora

[[ -s "$SRC/db.dump.age" && -s "$SRC/files.tar.age" ]] || die "$SRC must contain db.dump.age and files.tar.age"
[[ -r "$KEY" ]] || die "cannot read the key file $KEY"
command -v age >/dev/null || die "age is not installed (apt install age)"

decrypt() { age -d -i "$KEY" "$1"; }
psql_q() { compose exec -T postgres psql -U aghora -d "$1" -Atc "$2"; }

log "checking the backup decrypts and reads"
decrypt "$SRC/db.dump.age" | compose exec -T postgres pg_restore --list >/dev/null \
  || die "the database dump could not be decrypted or read"
file_count=$(decrypt "$SRC/files.tar.age" | tar -tf - | grep -vc '/$' || true)
log "backup is readable; it holds $file_count uploaded file(s)"

restore_db_into() {
  local target=$1
  compose exec -T postgres dropdb -U aghora --if-exists --force "$target"
  compose exec -T postgres createdb -U aghora -O aghora "$target"
  decrypt "$SRC/db.dump.age" | compose exec -T postgres pg_restore -U aghora -d "$target" --no-owner --exit-on-error
}

if [[ "$MODE" == "--drill" ]]; then
  target=aghora_drill
  log "restoring the database into the scratch database $target"
  restore_db_into "$target"
  log "users: $(psql_q "$target" 'select count(*) from users')"
  log "posted journal entries: $(psql_q "$target" 'select count(*) from journal_entries')"
  log "attachments recorded: $(psql_q "$target" 'select count(*) from attachments')"
  log "latest audit entry: $(psql_q "$target" 'select max(at) from audit_log')"
  compose exec -T postgres dropdb -U aghora --force "$target"
  log "drill passed; scratch database removed. The live system was not touched."
  exit 0
fi
[[ "$MODE" == "live" ]] || die "unknown option $MODE (use --drill or nothing)"

echo "This REPLACES the live database and all uploaded files with the backup in $SRC."
read -r -p "Type RESTORE to continue: " answer
[[ "$answer" == "RESTORE" ]] || die "cancelled"

log "stopping the api"
compose stop api

log "restoring the database"
restore_db_into "$DB"

log "restoring uploaded files"
# $FILES_DIR is expanded inside the api container (single quotes are intended).
# shellcheck disable=SC2016
compose run --rm --no-deps -T --entrypoint sh api -c 'find "$FILES_DIR" -mindepth 1 -delete'
# shellcheck disable=SC2016
decrypt "$SRC/files.tar.age" | compose run --rm --no-deps -T --entrypoint sh api -c 'tar -C "$FILES_DIR" -xf -'

log "starting the api (pending migrations run on start)"
compose up -d api
log "done. Check the app, then check the logs with: docker compose -f deploy/docker-compose.yml logs api"
