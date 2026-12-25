#!/bin/sh
# Pass 11, 4.8: backup.sh writes its status file through the api container at the end of every
# run. A fake docker records what is written; fake age and rclone stand in for the real tools.
set -eu
script_dir=$(CDPATH='' cd -- "$(dirname -- "$0")" && pwd)
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT HUP INT TERM
mkdir -p "$work/bin" "$work/backups"

cat > "$work/bin/docker" <<'SH'
#!/bin/sh
# docker compose -f <file> exec -T <service> <command...>
shift 3
[ "$1" = exec ] && shift 2
service=$1; shift
case "$service $*" in
  "postgres pg_dump"*) [ -n "${FAIL_DUMP:-}" ] && exit 3; printf 'dump' ;;
  "api tar"*) printf 'files' ;;
  "api sh -c"*) cat > "$STATUS_OUT" ;;
  *) echo "unexpected: $service $*" >&2; exit 9 ;;
esac
SH
cat > "$work/bin/age" <<'SH'
#!/bin/sh
out=
while [ $# -gt 0 ]; do [ "$1" = -o ] && out=$2; shift; done
cat > "$out"
SH
cat > "$work/bin/rclone" <<'SH'
#!/bin/sh
[ -n "${FAIL_RCLONE:-}" ] && exit 5
exit 0
SH
chmod +x "$work/bin/docker" "$work/bin/age" "$work/bin/rclone"

run() {
  # Each run starts on an empty folder: two runs in one second share a folder name.
  rm -rf "$work/backups" && mkdir "$work/backups"
  PATH="$work/bin:$PATH" ENV_FILE="$work/none.env" AGE_RECIPIENT=age1fictionalrecipientkey BACKUP_DIR="$work/backups" \
    STATUS_OUT="$work/status.json" bash "$script_dir/backup.sh" > "$work/log" 2>&1
}

# A success, copied off the server.
BACKUP_REMOTE=fictional-remote:bucket run
grep -Eq '^\{"finishedAt":"[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9:]{8}Z","ok":true,"sizeBytes":[0-9]+,"offsite":"copied"\}$' "$work/status.json"

# A success with no off-site copy set.
BACKUP_REMOTE='' run
grep -q '"ok":true,"sizeBytes":[0-9]*,"offsite":"not_set"}' "$work/status.json"

# rclone fails: the local backup is saved, the run still fails, and the file says so.
if BACKUP_REMOTE=fictional-remote:bucket FAIL_RCLONE=1 run; then echo 'FAIL: an rclone failure exited 0' >&2; exit 1; fi
grep -q '"ok":true,"sizeBytes":[0-9]*,"offsite":"failed"}' "$work/status.json"

# The dump fails: ok is false and the step is named.
if BACKUP_REMOTE=fictional-remote:bucket FAIL_DUMP=1 run; then echo 'FAIL: a dump failure exited 0' >&2; exit 1; fi
grep -Eq '^\{"finishedAt":"[^"]+","ok":false,"step":"database","offsite":"not_set"\}$' "$work/status.json"

# The file never names the remote, the recipient or a path.
for secret in fictional-remote age1fictionalrecipientkey "$work" /backups; do
  if grep -q "$secret" "$work/status.json"; then echo "FAIL: the status file names $secret" >&2; exit 1; fi
done
echo 'backup-status: ok'
