#!/bin/sh
# Start the web server. Asset retention must never stop the ERP from starting:
# Caddy also proxies /api, so a web container that does not start takes the whole
# ERP down. A retention failure is logged loudly and the server starts anyway.
#
# Usage: web-start <server command...>
set -u
image_assets=${AGHORA_IMAGE_ASSETS:-/opt/aghora-public-assets}
volume_dir=${AGHORA_ASSET_VOLUME:-/var/lib/aghora-web}
link=${AGHORA_ASSET_LINK:-/opt/aghora-web-run/assets}
retain=${AGHORA_ASSET_RETAIN:-asset-retain}

loud() {
  printf '%s\n' \
    '********************************************************************' \
    "ASSET RETENTION FAILED: $*" \
    'The ERP is starting anyway. Fix the web_assets volume (see RUNBOOK.md,' \
    '"Keeping open tabs usable during web updates") before the next deploy.' \
    '********************************************************************' >&2
}

# The volume is usable only as a real directory that holds every file of this build.
holds_build() {
  [ -d "$1" ] && [ ! -L "$1" ] || return 1
  for file in "$image_assets"/*; do
    [ -f "$file" ] || continue
    [ -f "$1/${file##*/}" ] || return 1
  done
  return 0
}

target=$volume_dir/assets
if "$retain" "$image_assets" "$volume_dir"; then
  :
else
  status=$?
  loud "the helper exited with status $status."
  if ! holds_build "$target"; then
    printf '%s\n' 'asset-retain: serving this build only, from the image. Tabs opened before this release may need a reload.' >&2
    target=$image_assets
  fi
fi
if ! holds_build "$target"; then
  loud "the asset volume is missing files of this build; serving them from the image."
  target=$image_assets
fi
if ! ln -sfn "$target" "$link"; then
  loud "could not point $link at $target."
fi
exec "$@"
