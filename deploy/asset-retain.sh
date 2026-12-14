#!/bin/sh
# Keep only content-hashed public assets for seven days after they leave the active build.
set -eu
source_dir=${1:-/opt/aghora-public-assets}
volume_dir=${2:-/var/lib/aghora-web}
fail() { printf '%s\n' "asset-retain: $*" >&2; exit 1; }
valid_name() {
  case "$1" in ''|*[!A-Za-z0-9._-]*) return 1 ;; esac
  printf '%s\n' "$1" | grep -Eq '^[A-Za-z0-9][A-Za-z0-9._-]*-[A-Za-z0-9_-]{6,}\.(js|css|woff2?|ttf|otf|png|svg|webp|jpe?g|gif|ico|avif)$'
}
[ -d "$source_dir" ] && [ ! -L "$source_dir" ] || fail 'invalid source directory'
[ ! -L "$volume_dir" ] || fail 'storage must be a real directory'
mkdir -p "$volume_dir"
asset_dir=$volume_dir/assets
[ ! -L "$asset_dir" ] || fail 'assets must be a real directory'
mkdir -p "$asset_dir"
[ ! -L "$volume_dir/.active-assets" ] || fail 'invalid active asset manifest'
manifest=$(mktemp "$volume_dir/.active-assets.XXXXXX")
copy_tmp=
trap 'rm -f "$manifest"; if [ -n "$copy_tmp" ]; then rm -f "$copy_tmp"; fi' EXIT HUP INT TERM
for source_file in "$source_dir"/*; do
  [ -f "$source_file" ] && [ ! -L "$source_file" ] || continue
  name=${source_file##*/}
  valid_name "$name" || continue
  destination=$asset_dir/$name
  [ ! -L "$destination" ] || fail 'asset destination is a symlink'
  if [ -e "$destination" ]; then
    [ -f "$destination" ] || fail "asset destination $name is not a regular file"
    if ! cmp -s "$source_file" "$destination"; then
      # Never replace a hashed name that open tabs may already use. Keep going: a stop
      # here would keep the web server, and so the whole ERP, from starting.
      printf '%s\n' "asset-retain: WARNING: this build changed the content of $name; kept the retained $name unchanged" >&2
    fi
    touch "$destination"
  else
    copy_tmp=$(mktemp "$asset_dir/.copy.XXXXXX")
    cp "$source_file" "$copy_tmp"
    chmod 644 "$copy_tmp"
    mv "$copy_tmp" "$destination"
    copy_tmp=
  fi
  printf '%s\n' "$name" >> "$manifest"
done
[ -s "$manifest" ] || fail 'the build contains no public content-hashed assets'
# Retirement begins at the handoff, even if the old build ran for more than a week.
if [ -f "$volume_dir/.active-assets" ]; then
  while IFS= read -r name; do
    valid_name "$name" || continue
    if ! grep -Fqx -- "$name" "$manifest" && [ -f "$asset_dir/$name" ] && [ ! -L "$asset_dir/$name" ]; then
      touch "$asset_dir/$name"
    fi
  done < "$volume_dir/.active-assets"
fi
# find's integer day rounding makes +6 mean seven complete days, including on BusyBox.
find "$asset_dir" -maxdepth 1 -type f -mtime +6 -print | while IFS= read -r old_file; do
  name=${old_file##*/}
  valid_name "$name" || continue
  if ! grep -Fqx -- "$name" "$manifest"; then rm -f "$old_file"; fi
done
mv "$manifest" "$volume_dir/.active-assets"
printf 'asset-retain: current build installed; earlier assets retained for seven days after retirement\n'
